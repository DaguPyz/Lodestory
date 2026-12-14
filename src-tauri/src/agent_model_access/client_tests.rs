use super::*;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::TcpListener,
    sync::Mutex,
    thread,
};

fn fixture(protocol: &str) -> (&'static str, Value, String) {
    let frame = |event: Value| format!("data: {event}\n\n");
    match protocol {
        "responses" => {
            let reply = json!({"model":"shared","status":"completed","id":"r1","output":[
                {"type":"message","role":"assistant","content":[{"type":"output_text","text":"春风"}]}]});
            let stream = frame(json!({"type":"response.output_text.delta","delta":"春"}))
                + &frame(json!({"type":"response.output_text.delta","delta":"风"}))
                + &frame(json!({"type":"response.completed","response":reply}));
            ("/responses", reply, stream)
        }
        "chat-completions" => {
            let reply = json!({"model":"shared","id":"c1","choices":[{"index":0,"message":{"role":"assistant","reasoning_content":"private","content":"春风"},"finish_reason":"stop"}]});
            let stream = frame(
                json!({"choices":[{"index":0,"delta":{"reasoning_content":"private"}}]}),
            ) + &frame(json!({"choices":[{"index":0,"delta":{"content":"春"}}]}))
                + &frame(
                    json!({"choices":[{"index":0,"delta":{"content":"风"},"finish_reason":"stop"}]}),
                )
                + &frame(
                    json!({"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":2,"total_tokens":10}}),
                )
                + "data: [DONE]\n\n";
            ("/chat/completions", reply, stream)
        }
        "anthropic" => {
            let reply = json!({"id":"a1","type":"message","role":"assistant","model":"shared","stop_reason":"end_turn","content":[{"type":"text","text":"春风"}],"usage":{"input_tokens":1,"output_tokens":2}});
            let stream = [
                json!({"type":"message_start","message":{"id":"a1","role":"assistant","model":"shared","content":[],"usage":{"input_tokens":1,"output_tokens":0}}}),
                json!({"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}),
                json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"春"}}),
                json!({"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"风"}}),
                json!({"type":"content_block_stop","index":0}),
                json!({"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":2}}),
                json!({"type":"message_stop"}),
            ].iter().map(|v| format!("event: {}\ndata: {v}\n\n",v["type"].as_str().unwrap())).collect();
            ("/messages", reply, stream)
        }
        "gemini" => {
            let reply = json!({"modelVersion":"shared","candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"春风"}]},"finishReason":"STOP"}]});
            let stream = frame(
                json!({"candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"春"}]}}]}),
            ) + &frame(
                json!({"candidates":[{"index":0,"content":{"role":"model","parts":[{"text":"风"}]},"finishReason":"STOP"}]}),
            );
            ("/models/shared:", reply, stream)
        }
        _ => unreachable!(),
    }
}

fn read_request(listener: &TcpListener) -> (std::net::TcpStream, String, String) {
    let (socket, _) = listener.accept().unwrap();
    let mut input = BufReader::new(&socket);
    let mut headers = String::new();
    while !headers.ends_with("\r\n\r\n") {
        assert_ne!(input.read_line(&mut headers).unwrap(), 0);
    }
    let length: usize = headers
        .to_lowercase()
        .lines()
        .find_map(|l| l.strip_prefix("content-length: "))
        .unwrap()
        .parse()
        .unwrap();
    let mut body = vec![0; length];
    input.read_exact(&mut body).unwrap();
    let body = String::from_utf8(body).unwrap();
    (socket, headers, body)
}

async fn check_protocol(protocol: &'static str, base_path: &'static str, model_id: &'static str) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base_url = format!("http://{}{base_path}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        let (path, reply, stream) = fixture(protocol);
        for index in 0..4 {
            let (mut socket, headers, body) = read_request(&listener);
            assert!(
                headers.starts_with(&format!("POST {base_path}{path}")),
                "{protocol}: {headers}"
            );
            assert!(headers.contains("test-secret"));
            assert!(body.contains("润色"));
            assert!(!body.contains("test-secret"));
            if protocol == "chat-completions" {
                assert!(headers
                    .to_lowercase()
                    .contains("authorization: bearer test-secret"));
                let payload: Value = serde_json::from_str(&body).unwrap();
                assert_eq!(payload["model"], model_id);
                assert!(payload.get("reasoning_effort").is_none());
                assert_eq!(payload["stream"], index >= 2);
            }
            let (mime, data) = if index < 2 {
                ("application/json", reply.to_string())
            } else {
                ("text/event-stream", stream.clone())
            };
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",data.len()).unwrap();
        }
    });
    let model = Model::new(ModelTest {
        endpoint: ModelEndpoint {
            base_url,
            protocol: Some(protocol.to_owned()),
            api_key: Some("test-secret".into()),
            credential_ref: None,
        },
        model_id: model_id.into(),
    })
    .await
    .map_err(TauriCommandError::from)
    .unwrap();
    model
        .complete("润色", true)
        .await
        .map_err(TauriCommandError::from)
        .unwrap();
    let answer = model
        .complete("润色", false)
        .await
        .map_err(TauriCommandError::from)
        .unwrap();
    assert_eq!(answer, "春风");
    let chunks = Mutex::new(vec![]);
    let end = model
        .stream(ChatRequest::from_user("润色"), |s| {
            chunks.lock().unwrap().push(s);
            true
        })
        .await
        .map_err(TauriCommandError::from)
        .unwrap();
    assert_eq!(*chunks.lock().unwrap(), vec!["春", "风"]);
    assert_eq!(end.captured_texts().unwrap().join(""), "春风");
    let stopped = model
        .stream(ChatRequest::from_user("润色"), |_| false)
        .await
        .map_err(TauriCommandError::from)
        .unwrap_err();
    assert_eq!(stopped.code, "cancelled");
    server.join().unwrap();
}

#[tokio::test]
async fn responses() {
    check_protocol("responses", "/v1", "shared").await;
}
#[tokio::test]
async fn chat_completions() {
    check_protocol("chat-completions", "/v1", "shared").await;
}
#[tokio::test]
async fn anthropic() {
    check_protocol("anthropic", "/v1", "shared").await;
}
#[tokio::test]
async fn gemini() {
    check_protocol("gemini", "/v1", "shared").await;
}

const CHAT_PRESETS: &[(&str, &str)] = &[
    ("/v1", "mimo-v2.6-pro"),
    ("/v1", "MiniMax-M4"),
    ("/api/paas/v4", "glm-5.4"),
    ("/v1", "kimi-k3.1-pro"),
    ("/compatible-mode/v1", "qwen-plus"),
    ("/compatible-mode/v1", "qwen4-max"),
];

#[tokio::test]
async fn preset_chat_models_keep_paths_and_ids_for_test_generation_stream_and_cancel() {
    for &(path, id) in CHAT_PRESETS {
        check_protocol("chat-completions", path, id).await;
    }
}

#[tokio::test]
async fn chat_tool_stream_preserves_provider_continuation_but_never_displays_it() {
    check_tool_stream("/v1", "deepseek-chat").await;
    for &(path, id) in CHAT_PRESETS {
        check_tool_stream(path, id).await;
    }
}

async fn check_tool_stream(base_path: &'static str, model_id: &'static str) {
    use genai::chat::ToolCall;
    use lodestory_agent_core::{run_turn, Event, Host};
    struct ToolHost(Mutex<Vec<Value>>);
    impl Host for ToolHost {
        fn emit(&self, event: Event) -> Result<(), Failure> {
            self.0.lock().unwrap().push(json!(event));
            Ok(())
        }
        async fn request_dynamic_tool(&self, call: &ToolCall) -> Result<Value, Failure> {
            assert_eq!(call.call_id, "lookup-1");
            assert_eq!(call.fn_arguments, json!({"name":"林舟"}));
            Ok(json!({"ok":true,"value":"书生"}))
        }
    }
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let base_url = format!("http://{}{base_path}", listener.local_addr().unwrap());
    let server = thread::spawn(move || {
        let first = [
            json!({"choices":[{"index":0,"delta":{"role":"assistant","reasoning_content":"provider-only"}}]}),
            json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"lookup-1","type":"function","function":{"name":"queryAssets","arguments":"{\"name\":"}}]}}]}),
            json!({"choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\"林舟\"}"}}]},"finish_reason":"tool_calls"}]}),
        ].iter().map(|v|format!("data: {v}\n\n")).collect::<String>()+"data: [DONE]\n\n";
        let mut requests = Vec::new();
        for data in [first, fixture("chat-completions").2] {
            let (mut socket, headers, body) = read_request(&listener);
            assert!(headers.starts_with(&format!("POST {base_path}/chat/completions ")));
            let payload: Value = serde_json::from_str(&body).unwrap();
            assert_eq!(payload["model"], model_id);
            assert!(payload.get("reasoning_effort").is_none());
            requests.push(payload);
            write!(socket,"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{data}",data.len()).unwrap();
        }
        requests
    });
    let model = Model::new(ModelTest {
        endpoint: ModelEndpoint {
            base_url,
            protocol: Some("chat-completions".into()),
            api_key: Some("test-secret".into()),
            credential_ref: None,
        },
        model_id: model_id.into(),
    })
    .await
    .map_err(TauriCommandError::from)
    .unwrap();
    let host = ToolHost(Mutex::new(vec![]));
    let input = serde_json::from_value(json!({"preferences":"","memory":[],"history":{"turns":[]},"prompt":"查询林舟","limit":32768,
        "tools":[{"name":"queryAssets","description":"查找人物","parameters":{"type":"object","properties":{"name":{"type":"string"}}}}]})).unwrap();
    run_turn(&model, &host, input).await.unwrap();
    let requests = server.join().unwrap();
    let messages = requests[1]["messages"].as_array().unwrap();
    let assistant = messages.iter().find(|m| m["role"] == "assistant").unwrap();
    assert_eq!(assistant["reasoning_content"], "provider-only");
    let result = messages.last().unwrap();
    assert_eq!(result["role"], "tool");
    assert_eq!(result["tool_call_id"], "lookup-1");
    assert!(result["content"].to_string().contains("书生"));
    assert!(!json!(*host.0.lock().unwrap())
        .to_string()
        .contains("provider-only"));
}

#[test]
fn only_explicit_context_errors_trigger_compaction() {
    for (status, body, kind) in [
        (
            400,
            json!({"code":"context_length_exceeded"}),
            FailureKind::ContextOverflow,
        ),
        (
            200,
            json!({"message":"Your input exceeds the context window of this model."}),
            FailureKind::ContextOverflow,
        ),
        (
            400,
            json!({"message":"prompt is too long: 9000 tokens"}),
            FailureKind::ContextOverflow,
        ),
        (
            400,
            json!({"message":"The input token count (10000) exceeds the maximum number of tokens allowed (9000)."}),
            FailureKind::ContextOverflow,
        ),
        (
            400,
            json!({"code":"unsupported_parameter","message":"max_tokens is invalid"}),
            FailureKind::Terminal,
        ),
        (
            429,
            json!({"code":"rate_limit_exceeded"}),
            FailureKind::Transient,
        ),
        (
            401,
            json!({"message":"prompt is too long"}),
            FailureKind::Terminal,
        ),
    ] {
        let error = provider_failure(StatusCode::from_u16(status).unwrap(), Some(&body), None);
        assert_eq!(model_failure(error, true).kind, kind);
    }
}
