// Adapted from openai/codex e783d554, core/src/session/turn.rs,
// stream_events_utils.rs, tools/handlers/dynamic.rs and compact.rs.
// See PORT.md for host substitutions and changes.
mod compact;
mod responses_retry;
#[cfg(test)]
mod tests;
mod tool_output;
pub mod tool_policy;
use genai::chat::{ChatMessage, ChatRequest, ContentPart, StreamEnd, Tool, ToolCall, ToolResponse};
use responses_retry::{handle_response_stream_error, ResponsesStreamRetryState};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{HashMap, VecDeque},
    future::Future,
};
use tool_policy::ToolPolicy;

#[derive(Deserialize)]
pub struct Declaration {
    name: String,
    description: String,
    parameters: Value,
}

#[derive(Deserialize)]
pub struct TurnInput {
    pub preferences: String,
    pub memory: Vec<String>,
    pub history: History,
    pub prompt: String,
    pub references: Option<String>,
    #[serde(rename = "previousUsage")]
    pub previous_usage: Option<usize>,
    pub tools: Vec<Declaration>,
    pub limit: usize,
}

#[derive(Deserialize)]
pub struct History {
    summary: Option<Summary>,
    turns: VecDeque<PastTurn>,
}

#[derive(Clone, Deserialize, Serialize)]
pub struct Summary {
    through: u64,
    #[serde(rename = "afterCallId", skip_serializing_if = "Option::is_none")]
    after_call_id: Option<String>,
    text: String,
}

#[derive(Deserialize)]
struct PastTurn {
    sequence: u64,
    prompt: String,
    messages: Vec<Message>,
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "camelCase")]
enum Message {
    Text {
        text: String,
    },
    Tool {
        name: String,
        args: Value,
        #[serde(rename = "callId")]
        call_id: String,
        result: Option<Value>,
    },
}

impl PastTurn {
    fn into_messages(self, limit: usize) -> Vec<ChatMessage> {
        let mut out = vec![ChatMessage::user(self.prompt)];
        for item in self.messages {
            match item {
                Message::Text { text } if !text.is_empty() => {
                    out.push(ChatMessage::assistant(text))
                }
                Message::Tool {
                    name,
                    args,
                    call_id,
                    result: Some(value),
                } => {
                    let call = ToolCall {
                        call_id,
                        fn_name: name,
                        fn_arguments: args,
                        thought_signatures: None,
                    };
                    let result =
                        ToolResponse::from_tool_call(&call, tool_output::for_model(&value, limit));
                    out.push(ChatMessage::from(vec![call]));
                    out.push(result.into());
                }
                _ => {}
            }
        }
        out
    }
}

#[derive(Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Event {
    Delta {
        delta: String,
    },
    Retry,
    Compacting {
        active: bool,
    },
    Summary {
        summary: Summary,
    },
    Usage {
        used: usize,
        limit: usize,
    },
    Rejected {
        #[serde(rename = "callId")]
        call_id: String,
        name: String,
        args: Value,
        error: String,
    },
    Tool {
        #[serde(rename = "callId")]
        call_id: String,
        name: String,
        args: Value,
    },
}

#[derive(Debug, PartialEq, Eq)]
pub enum FailureKind {
    Terminal,
    Transient,
    ContextOverflow,
}

#[derive(Debug)]
pub struct Failure {
    pub message: String,
    pub kind: FailureKind,
}
impl Failure {
    pub fn overflow() -> Self {
        Self {
            message: "模型上下文空间不足，请缩短本次要求或切换更大容量的模型。".into(),
            kind: FailureKind::ContextOverflow,
        }
    }

    pub fn terminal(message: impl Into<String>) -> Self {
        Self {
            message: message.into(),
            kind: FailureKind::Terminal,
        }
    }
}

pub trait Host: Sync {
    fn emit(&self, event: Event) -> Result<(), Failure>;
    fn request_dynamic_tool(
        &self,
        call: &ToolCall,
    ) -> impl Future<Output = Result<Value, Failure>> + Send;
}

pub trait ModelClient: Sync {
    fn sample(
        &self,
        request: ChatRequest,
        delta: impl Fn(String) -> Result<(), Failure> + Send + Sync,
    ) -> impl Future<Output = Result<StreamEnd, Failure>> + Send;
}

// Retry only the current sampling request. Already recorded tool pairs are immutable.
async fn run_sampling_request(
    client: &impl ModelClient,
    host: &impl Host,
    request: &ChatRequest,
    silent: bool,
) -> Result<StreamEnd, Failure> {
    let mut retry_state = ResponsesStreamRetryState::default();
    loop {
        let response = client
            .sample(request.clone(), |delta| {
                if silent {
                    Ok(())
                } else {
                    host.emit(Event::Delta { delta })
                }
            })
            .await;
        match response {
            Err(err) => handle_response_stream_error(&mut retry_state, err, host, silent).await?,
            Ok(end) => return Ok(end),
        }
    }
}

// The host supplies the startup ceiling. No shell, filesystem, script or built-in handler exists here.
fn business_tool(name: &str) -> bool {
    let key = name.to_ascii_lowercase().replace(['_', '-'], "");
    // Use the same reserved operations as the SDK-facing registry even when a
    // caller constructs a native request directly.
    let file_operation = [
        "read", "write", "list", "create", "move", "delete", "edit", "open", "remove", "search",
        "rename", "copy",
    ]
    .iter()
    .any(|verb| {
        key.strip_prefix(verb).is_some_and(|target| {
            matches!(
                target,
                "file"
                    | "files"
                    | "dir"
                    | "directory"
                    | "directories"
                    | "folder"
                    | "folders"
                    | "path"
            )
        })
    });
    !file_operation
        && !matches!(
            key.as_str(),
            "applypatch"
                | "shell"
                | "shellcommand"
                | "exec"
                | "execcommand"
                | "command"
                | "runcommand"
                | "executecommand"
                | "runscript"
                | "executescript"
                | "executecode"
                | "codeexecution"
                | "eval"
                | "bash"
                | "powershell"
                | "python"
                | "javascript"
                | "writestdin"
                | "terminal"
                | "script"
                | "localshell"
                | "runshell"
                | "executeshell"
                | "runcode"
                | "execscript"
                | "cmd"
                | "sh"
                | "zsh"
        )
}

fn tokens(messages: &[ChatMessage]) -> usize {
    // Conservative UTF-8 estimate before the first provider usage event.
    messages.iter().map(|m| m.size().div_ceil(2) + 6).sum()
}

fn initial_context(input: &TurnInput) -> ChatRequest {
    let mut request =
        ChatRequest::from_system(include_str!("../../../src/plugins/agent-core/system.md"))
            .with_store(false);
    if !input.preferences.is_empty() {
        request.messages.push(ChatMessage::user(format!(
            "Global writing preferences (defaults)\n{}",
            input.preferences
        )));
    }
    if !input.memory.is_empty() {
        request.messages.push(ChatMessage::user(format!(
            "Current project memory (for reference only)\n{}",
            json!(input.memory)
        )));
    }
    request
}

// core/src/compact.rs: use genai content parts, ignoring tools and non-text payloads.
fn content_items_to_text(content: &[ContentPart]) -> Option<String> {
    let mut pieces = Vec::new();
    for item in content {
        if let ContentPart::Text(text) = item {
            if !text.is_empty() {
                pieces.push(text.as_str());
            }
        }
    }
    if pieces.is_empty() {
        None
    } else {
        Some(pieces.join("\n"))
    }
}

pub async fn run_turn(
    client: &impl ModelClient,
    host: &impl Host,
    input: TurnInput,
) -> Result<(), Failure> {
    let base = initial_context(&input);
    let policy = ToolPolicy {
        allowed_tools: Some(
            input
                .tools
                .iter()
                .filter(|t| business_tool(&t.name))
                .map(|t| t.name.clone())
                .collect(),
        ),
        dynamic_tools_only: true,
        expose_additional_permissions: false,
        ..Default::default()
    };
    let tools: Vec<_> = input
        .tools
        .into_iter()
        .filter(|t| policy.allows(&t.name))
        .map(|t| {
            Tool::new(t.name)
                .with_description(t.description)
                .with_schema(t.parameters)
        })
        .collect();
    let mut window = compact::Window::new(
        base,
        tools,
        input.limit,
        input.history,
        input.references,
        input.prompt,
    );
    let mut completed = HashMap::new();
    let budget = input.limit.saturating_mul(4) / 5;
    let mut token_limit_reached = input.previous_usage.is_some_and(|used| used >= budget);
    loop {
        let (request, mut estimate) = window
            .prepare(client, host, token_limit_reached, false)
            .await?;
        let end = match run_sampling_request(client, host, &request, false).await {
            Err(err) if err.kind == FailureKind::ContextOverflow => {
                // One forced compaction per model step, distinct from reconnects.
                host.emit(Event::Retry)?;
                let (smaller, cost) = window.prepare(client, host, false, true).await?;
                estimate = cost;
                run_sampling_request(client, host, &smaller, false).await?
            }
            other => other?,
        };
        let used = end
            .captured_usage
            .as_ref()
            .and_then(|u| u.total_tokens)
            .and_then(|n| usize::try_from(n).ok())
            .unwrap_or(estimate);
        host.emit(Event::Usage {
            used,
            limit: input.limit,
        })?;
        token_limit_reached = used >= budget;

        // AfterCompleteResponse mode. Dynamic tools have no parallel-execution opt-in.
        let calls: Vec<_> = end
            .captured_tool_calls()
            .unwrap_or_default()
            .into_iter()
            .cloned()
            .collect();
        let Some(last_id) = calls.last().map(|c| c.call_id.clone()) else {
            return Ok(());
        };
        let assistant = end
            .into_assistant_message_for_tool_use()
            .ok_or_else(|| Failure::terminal("工具调用不完整。"))?;
        let mut pending_input = vec![];
        for call in calls {
            if call.call_id.trim().is_empty() {
                return Err(Failure::terminal("模型返回的工具调用缺少 ID。"));
            }
            let signature = (&call.fn_name, &call.fn_arguments);
            let result = if let Some((name, args, value)) = completed.get(&call.call_id) {
                if (name, args) != signature {
                    return Err(Failure::terminal("工具调用 ID 与参数冲突。"));
                }
                String::clone(value)
            } else {
                let value = if !policy.allows(&call.fn_name) || !call.fn_arguments.is_object() {
                    let error = "工具未经许可或参数格式错误。";
                    host.emit(Event::Rejected {
                        call_id: call.call_id.clone(),
                        name: call.fn_name.clone(),
                        args: call.fn_arguments.clone(),
                        error: error.to_owned(),
                    })?;
                    json!({"ok":false,"error":error})
                } else {
                    host.request_dynamic_tool(&call).await?
                };
                let value = tool_output::for_model(&value, input.limit);
                completed.insert(
                    call.call_id.clone(),
                    (
                        call.fn_name.clone(),
                        call.fn_arguments.clone(),
                        value.clone(),
                    ),
                );
                value
            };
            pending_input.push(ToolResponse::from_tool_call(&call, result));
        }
        window.finish_step(last_id, assistant, ChatMessage::from(pending_input));
    }
}
