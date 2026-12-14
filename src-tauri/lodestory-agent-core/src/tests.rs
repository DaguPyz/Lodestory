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
        kind: FailureKind::Transient,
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
        events[1],
        json!({"type":"summary","summary":{"through":1,"text":"此前摘要"}})
    );
    assert_eq!(events[3], json!({"type":"delta","delta":"回答"}));
}

#[test]
fn tool_results_remain_valid_json_with_a_cursor_and_unicode() {
    let rows: Vec<_> = (0..50)
        .map(|id| json!({"id":id,"name":"中文".repeat(132)}))
        .collect();
    let value = json!({"ok":true,"value":{"assets":rows,"total":100,"nextStart":80}});
    let page = tool_output::for_model(&value, 32768);
    assert!(page.len().div_ceil(2) + 6 <= 32768 / 10);
    let page: Value = serde_json::from_str(&page).unwrap();
    let kept = page["value"]["assets"].as_array().unwrap().len();
    assert!((1..50).contains(&kept));
    assert_eq!(page["value"]["nextStart"], 30 + kept);
    assert_eq!(page["value"]["assets"][0], rows[0]);
    assert_eq!(page["truncated"], true);
    assert_eq!(value["value"]["assets"].as_array().unwrap().len(), 50);

    let text = json!({"ok":false,"error":"错\n\"😀".repeat(2000)});
    let preview = tool_output::for_model(&text, 2048);
    assert!(preview.len().div_ceil(2) + 6 <= 2048 / 10);
    let preview: Value = serde_json::from_str(&preview).unwrap();
    assert_eq!(preview["ok"], false);
    assert_eq!(preview["truncated"], true);
    assert!(!preview["preview"].as_str().unwrap().is_empty());
}

#[test]
fn text_page_keeps_its_revision_and_resumes_at_a_complete_utf16_boundary() {
    let text = "风🌙\r\n\"".repeat(180);
    let end = 17 + text.encode_utf16().count();
    let result = json!({"ok": true, "value": {
        "path": "第三章.txt", "revision": "draft", "text": text, "start": 17,
        "end": end, "rangeEnd": end, "total": end + 20, "nextStart": null
    }});
    for limit in [2048, 4096, 8192] {
        let page = tool_output::for_model(&result, limit);
        assert!(page.len().div_ceil(2) + 6 <= limit / 10);
        let page: Value = serde_json::from_str(&page).unwrap();
        let value = &page["value"];
        let kept = value["text"].as_str().unwrap();
        assert!(!kept.is_empty() && text.starts_with(kept) && !kept.ends_with('\r'));
        assert_eq!(value["revision"], "draft");
        assert_eq!(value["end"], 17 + kept.encode_utf16().count());
        assert_eq!(value["nextStart"], value["end"]);
        assert_eq!(value["rangeEnd"], end);
    }
    assert_eq!(result["value"]["text"], text);
}

#[tokio::test]
async fn previously_blocked_failed_turn_can_resume_without_replaying_its_writes() {
    let rows: Vec<_> = (0..50)
        .map(|n| json!({"name":n,"fields":"x".repeat(920)}))
        .collect();
    let history = json!([
        {"sequence":6,"prompt":"补齐字段再创建对象","messages":[
            {"type":"tool","name":"createAssetTemplateFields","callId":"saved","args":{"fields":[1,2,3,4,5,6,7]},
             "result":{"ok":true,"value":{"fieldIds":["stable-id"]}}},
            {"type":"tool","name":"queryAssets","callId":"lookup","args":{"limit":100},
             "result":{"ok":true,"value":{"assets":rows,"total":50,"nextStart":null}}}
        ]},
        {"sequence":7,"prompt":"继续","messages":[]}
    ]);
    let mut turn = input(history, &["queryAssets"], 32768);
    turn.history.summary = Some(Summary {
        through: 5,
        text: "前五回合".into(),
        after_call_id: None,
    });
    turn.tools[0].description = "x".repeat(15700);
    let script = Script::new(vec![text("继续执行")]);
    run_turn(&script, &script, turn).await.unwrap();
    let requests = script.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    let sent = requests[0].to_string();
    for part in [
        "前五回合",
        "stable-id",
        "nextStart",
        "truncated",
        "当前问题",
    ] {
        assert!(sent.contains(part));
    }
    assert!(sent.len() < 30000);
    assert!(script.calls.lock().unwrap().is_empty());
}

#[tokio::test]
async fn measured_limit_compacts_within_first_turn_and_keeps_tool_group_atomic() {
    let mut first = calls(&[("write-1", "write"), ("write-2", "write")]).unwrap();
    first.captured_usage = Some(genai::chat::Usage {
        total_tokens: Some(27000),
        ..Default::default()
    });
    let script = Script::new(vec![
        Ok(first),
        text("两次写入已成功"),
        calls(&[("write-1", "write")]),
        text("完成"),
    ]);
    run_turn(&script, &script, input(json!([]), &["write"], 32768))
        .await
        .unwrap();
    let requests = script.requests.lock().unwrap();
    assert_eq!(requests.len(), 4);
    assert!(requests[1].get("tools").is_none());
    for id in ["write-1", "write-2"] {
        assert_eq!(requests[1].to_string().matches(id).count(), 2);
        assert!(!requests[2].to_string().contains(id));
    }
    assert!(requests[2].to_string().contains("当前问题"));
    assert!(requests[2].to_string().contains("两次写入已成功"));
    assert_eq!(*script.calls.lock().unwrap(), vec!["write-1", "write-2"]);
    let events = script.events.lock().unwrap();
    assert!(events.contains(&json!({"type":"summary","summary":{"through":0,"afterCallId":"write-2","text":"两次写入已成功"}})));
    assert!(!events.iter().any(|e| e["delta"] == "两次写入已成功"));
}

#[tokio::test]
async fn summary_omits_tool_budget_and_splits_a_single_oversized_turn() {
    let history = json!([{"sequence":1,"prompt":"第一段".repeat(1550),"messages":[
        {"type":"tool","name":"write","callId":"result-1","args":{"text":"片段".repeat(1700)},"result":{"ok":true,"value":"stable-42"}},
        {"type":"text","text":"最后一段"}
    ]}]);
    let mut turn = input(history, &["write"], 4600);
    turn.tools[0].description = "declaration".repeat(350);
    let mut responses = vec![Err(Failure::overflow())];
    responses.extend((0..24).map(|_| text("累计摘要")));
    let script = Script::new(responses);
    run_turn(&script, &script, turn).await.unwrap();
    let requests = script.requests.lock().unwrap();
    let (last, summaries) = requests.split_last().unwrap();
    assert!(summaries.len() >= 4);
    assert!(summaries[0].to_string().len() > summaries[1].to_string().len());
    assert!(summaries[0].to_string().len() > 6000);
    assert!(summaries
        .iter()
        .all(|req| req.get("tools").is_none() && !req.to_string().contains("declaration")));
    assert!(summaries
        .iter()
        .any(|req| req.to_string().contains("stable-42")));
    assert!(summaries.last().unwrap().to_string().contains("最后一段"));
    assert!(last.to_string().contains("当前问题"));
    assert!(last.to_string().contains("累计摘要"));
    let events = script.events.lock().unwrap();
    assert_eq!(events.iter().filter(|e| e["type"] == "summary").count(), 1);
}

#[tokio::test]
async fn provider_overflow_retries_the_model_step_only_once() {
    let script = Script::new(vec![
        calls(&[("id", "update")]),
        Err(Failure::overflow()),
        text("任务进度"),
        Err(Failure::overflow()),
    ]);
    let failure = run_turn(&script, &script, input(json!([]), &["update"], 32768))
        .await
        .unwrap_err();
    assert_eq!(failure.kind, FailureKind::ContextOverflow);
    assert_eq!(*script.calls.lock().unwrap(), vec!["id"]);
    let events = script.events.lock().unwrap();
    assert_eq!(events.iter().filter(|e| e["type"] == "retry").count(), 1);
    assert_eq!(
        events.iter().filter(|e| e["type"] == "compacting").count(),
        2
    );
    let requests = script.requests.lock().unwrap();
    assert_eq!(requests.len(), 4);
    assert!(requests[3].to_string().contains("任务进度"));
}

#[tokio::test]
async fn failed_partial_summary_never_advances_the_cursor() {
    let script = Script::new(vec![
        text("未完成摘要"),
        Err(Failure::terminal("服务不可用")),
    ]);
    let turn = input(
        json!([{"sequence":1,"prompt":"中文".repeat(3000),"messages":[]}]),
        &[],
        4000,
    );
    let failure = run_turn(&script, &script, turn).await.unwrap_err();
    assert_eq!(failure.message, "服务不可用");
    let events = script.events.lock().unwrap();
    assert_eq!(
        *events,
        vec![
            json!({"type":"compacting","active":true}),
            json!({"type":"compacting","active":false})
        ]
    );
}

#[tokio::test]
async fn large_current_reference_does_not_hide_the_instruction_or_replace_history() {
    let script = Script::new((0..15).map(|_| text("引用要点")).collect());
    let mut turn = input(json!([]), &[], 5000);
    turn.references = Some("章节资料".repeat(2400));
    run_turn(&script, &script, turn).await.unwrap();
    let requests = script.requests.lock().unwrap();
    let last = requests.last().unwrap().to_string();
    assert!(last.contains("引用要点") && last.contains("当前问题"));
    assert!(!script
        .events
        .lock()
        .unwrap()
        .iter()
        .any(|e| e["type"] == "summary"));
}

#[tokio::test]
async fn a_completed_turn_at_eighty_percent_triggers_compaction_before_the_next_prompt() {
    let mut turn = input(
        json!([{"sequence":1,"prompt":"旧要求","messages":[{"type":"text","text":"已完成"}]}]),
        &[],
        10000,
    );
    turn.previous_usage = Some(8000);
    let script = Script::new(vec![text("进度"), text("回答")]);
    run_turn(&script, &script, turn).await.unwrap();
    let requests = script.requests.lock().unwrap();
    assert_eq!(requests.len(), 2);
    assert!(!requests[0].to_string().contains("当前问题"));
    assert!(requests[1].to_string().contains("当前问题"));
    assert!(!requests[1].to_string().contains("旧要求"));
}

#[tokio::test]
async fn fresh_summary_keeps_the_most_recent_tool_step_and_aims_for_forty_percent() {
    let mut turn = input(
        json!([{"sequence":1,"prompt":"较早资料".repeat(1150),"messages":[]},
        {"sequence":2,"prompt":"最近问题","messages":[{"type":"tool","name":"lookup","callId":"recent","args":{},"result":{"ok":true,"value":12}}]}]),
        &["lookup"],
        10000,
    );
    turn.prompt = "新的问题".to_owned();
    let script = Script::new(vec![text("较早摘要"), text("答案")]);
    run_turn(&script, &script, turn).await.unwrap();
    let requests = script.requests.lock().unwrap();
    assert!(!requests[0].to_string().contains("recent"));
    assert_eq!(requests[1].to_string().matches("recent").count(), 2);
    let events = script.events.lock().unwrap();
    assert!(events
        .iter()
        .any(|e| e["type"] == "usage" && e["used"].as_u64().unwrap() < 4000));
}
