// The compact history tests below are adapted from openai/codex e783d554
// core/src/compact_tests.rs. The scripted client replaces Codex's test server.
use super::*;
use genai::chat::MessageContent;
use std::sync::Mutex;

#[test]
fn content_items_to_text_joins_non_empty_segments() {
    let items = vec![
        ContentPart::from_text("hello"),
        ContentPart::from_text(""),
        ContentPart::from_text("world"),
    ];
    let joined = content_items_to_text(&items);
    assert_eq!(Some("hello\nworld".to_string()), joined);
}

#[test]
fn content_items_to_text_ignores_image_only_content() {
    let items = vec![ContentPart::from_binary_url(
        "image/png",
        "file://image.png",
        None,
    )];
    let joined = content_items_to_text(&items);
    assert_eq!(None, joined);
}

#[derive(Default)]
struct Script {
    responses: Mutex<VecDeque<Result<StreamEnd, Failure>>>,
    requests: Mutex<Vec<Value>>,
    events: Mutex<Vec<Value>>,
    calls: Mutex<Vec<String>>,
}
impl Script {
    fn new(responses: Vec<Result<StreamEnd, Failure>>) -> Self {
        Self {
            responses: Mutex::new(responses.into()),
            ..Default::default()
        }
    }
}

impl ModelClient for Script {
    async fn sample(
        &self,
        request: ChatRequest,
        delta: impl Fn(String) -> Result<(), Failure> + Send + Sync,
    ) -> Result<StreamEnd, Failure> {
        self.requests.lock().unwrap().push(json!(request));
        let result = self
            .responses
            .lock()
            .unwrap()
            .pop_front()
            .expect("unexpected model request");
        if let Ok(end) = &result {
            for text in end.captured_texts().unwrap_or_default() {
                delta(text.to_owned())?;
            }
        } else {
            delta("partial".to_string())?;
        }
        result
    }
}
impl Host for Script {
    fn emit(&self, event: Event) -> Result<(), Failure> {
        self.events.lock().unwrap().push(json!(event));
        Ok(())
    }
    async fn request_dynamic_tool(&self, call: &ToolCall) -> Result<Value, Failure> {
        self.calls.lock().unwrap().push(call.call_id.clone());
        if call.call_id == "bad" {
            Ok(json!({"ok":false,"error":"invalid text"}))
        } else {
            Ok(json!({"ok":true,"value":{"count":5}}))
        }
    }
}
fn input(history: Value, names: &[&str], limit: usize) -> TurnInput {
    let tools: Vec<_> = names
        .iter()
        .map(|name| json!({"name":name,"description":"test","parameters":{"type":"object"}}))
        .collect();
    serde_json::from_value(json!({"preferences":"Window A","memory":["第三人称"],"history":{"turns":history},"prompt":"当前问题","limit":limit,"tools":tools})).unwrap()
}
fn text(value: &str) -> Result<StreamEnd, Failure> {
    Ok(StreamEnd {
        captured_content: Some(MessageContent::from_text(value)),
        ..Default::default()
    })
}
fn calls(items: &[(&str, &str)]) -> Result<StreamEnd, Failure> {
    let calls = items
        .iter()
        .map(|(id, name)| ToolCall {
            call_id: id.to_string(),
            fn_name: name.to_string(),
            fn_arguments: json!({"text":"春风 又绿。"}),
            thought_signatures: None,
        })
        .collect();
    Ok(StreamEnd {
        captured_content: Some(MessageContent::from_tool_calls(calls)),
        ..Default::default()
    })
}
fn disconnect() -> Result<StreamEnd, Failure> {
    Err(Failure {
        message: "disconnected".into(),
        retryable: true,
    })
}

#[tokio::test]
async fn no_tools_incomplete_history_and_ordinary_reply() {
    let script = Script::new(vec![text("回答")]);
    let history = json!([{"sequence":1,"prompt":"旧问题","messages":[{"type":"tool","callId":"not-finished","name":"unfinished","args":{}}]}]);
    run_turn(&script, &script, input(history, &[], 32768))
        .await
        .unwrap();
    let requests = script.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert!(requests[0].get("tools").is_none());
    assert!(!requests[0].to_string().contains("not-finished"));
    assert_eq!(
        script.events.lock().unwrap()[0],
        json!({"type":"delta","delta":"回答"})
    );
}

#[tokio::test]
async fn tools_finish_in_order_and_failed_calls_are_returned_without_dispatching_forbidden_calls() {
    let script = Script::new(vec![
        calls(&[
            ("bad", "countCharacters"),
            ("blocked", "shell"),
            ("ok", "countCharacters"),
        ]),
        text("结束"),
    ]);
    run_turn(
        &script,
        &script,
        input(
            json!([]),
            &["countCharacters", "read_file", "shell", "apply_patch"],
            32768,
        ),
    )
    .await
    .unwrap();
    assert_eq!(*script.calls.lock().unwrap(), vec!["bad", "ok"]);
    let requests = script.requests.lock().unwrap();
    assert_eq!(requests[0]["tools"].as_array().unwrap().len(), 1);
    assert!(requests[1].to_string().contains("invalid text"));
    assert!(requests[1].to_string().contains("工具未经许可"));
    assert!(requests[1].to_string().contains("count"));
}

#[tokio::test]
async fn stream_retry_preserves_call_and_result_without_repeating_the_action() {
    let tool = &[("unique", "update")];
    let script = Script::new(vec![calls(tool), disconnect(), calls(tool), text("好")]);
    run_turn(&script, &script, input(json!([]), &["update"], 32768))
        .await
        .unwrap();
    assert_eq!(*script.calls.lock().unwrap(), vec!["unique"]);
    let requests = script.requests.lock().unwrap();
    assert_eq!(requests[1], requests[2]);
    assert!(requests[2].to_string().contains("count"));
    assert!(script
        .events
        .lock()
        .unwrap()
        .contains(&json!({"type":"retry"})));
}

#[tokio::test]
async fn local_compaction_retries_preserve_instructions_and_tool_metadata() {
    let script = Script::new(vec![disconnect(), text("此前摘要"), text("回答")]);
    let history = json!([
        {"sequence":1,"prompt":"First turn","messages":[
            {"type":"tool","name":"update_plan","callId":"direct-0","args":{"step":"x".repeat(2100)},"result":{"ok":true,"value":"Plan updated"}}]},
        {"sequence":2,"prompt":"Rebuilt context","messages":[]}
    ]);
    run_turn(&script, &script, input(history, &[], 2700))
        .await
        .unwrap();
    let requests = script.requests.lock().unwrap();
    assert_eq!(requests[0], requests[1]);
    assert_eq!(requests[0]["system"], requests[2]["system"]);
    for value in ["Window A", "direct-0", "Plan updated"] {
        assert!(requests[0].to_string().contains(value));
    }
    let next = requests[2].to_string();
    assert!(
        next.contains("此前摘要") && next.contains("Rebuilt context") && next.contains("当前问题")
    );
    assert!(!next.contains("direct-0"));
    let events = script.events.lock().unwrap();
    assert_eq!(
        events[0],
        json!({"type":"summary","summary":{"through":1,"text":"此前摘要"}})
    );
    assert_eq!(events[1], json!({"type":"delta","delta":"回答"}));
}
