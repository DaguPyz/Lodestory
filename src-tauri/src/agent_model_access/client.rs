use super::*;
use futures_util::StreamExt;
use genai::{
    adapter::AdapterKind,
    chat::{ChatOptions, ChatRequest, ChatStreamEvent, StopReason, StreamEnd},
    resolver::{AuthData, Endpoint},
    Client, ModelIden, ServiceTarget,
};
use lodestory_agent_core::{Failure, ModelClient};
use serde_json::json;

pub(super) struct Model {
    client: Client,
    target: ServiceTarget,
    auth: Option<HeaderValue>,
}

impl Model {
    pub(super) async fn new(input: ModelTest) -> Result<Self, ModelRequestError> {
        let url = parse_base_url(&input.endpoint.base_url)?;
        let model_id = input.model_id.trim();
        let kind = match input.endpoint.protocol.as_deref() {
            Some("responses") => AdapterKind::OpenAIResp,
            Some("chat-completions") => AdapterKind::OpenAI,
            Some("anthropic") => AdapterKind::Anthropic,
            Some("gemini") => AdapterKind::Gemini,
            _ => return Err(ModelAccessError::InvalidRequest.into()),
        };
        if model_id.is_empty() || kind == AdapterKind::Gemini && model_id.contains(['/', '?', '#'])
        {
            return Err(ModelAccessError::InvalidRequest.into());
        }
        let auth = request_authorization(&input.endpoint, &url).await?;
        let target = ServiceTarget {
            model: ModelIden::new(kind, model_id.to_owned()),
            endpoint: Endpoint::from_owned(format!("{}/", canonical_base(&url))),
            auth: AuthData::from_single(request_api_key(auth.as_ref()).unwrap_or_default()),
        };
        let http = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_secs(10))
            .read_timeout(Duration::from_secs(90))
            .build()
            .map_err(request_error)?;
        let client = Client::builder()
            .with_reqwest(http)
            .build()
            .map_err(|_| ModelAccessError::ProviderError)?;
        Ok(Self {
            client,
            target,
            auth,
        })
    }

    fn error(&self, error: genai::Error) -> ModelRequestError {
        use genai::{webc, Error};
        match error {
            Error::WebModelCall {
                webc_error: webc::Error::ResponseFailedStatus { status, body, .. },
                ..
            }
            | Error::HttpError { status, body, .. } => {
                let parsed = serde_json::from_str::<Value>(&body).ok();
                provider_failure(
                    status,
                    parsed.as_ref().map(|p| p.get("error").unwrap_or(p)),
                    self.auth.as_ref(),
                )
            }
            Error::WebModelCall {
                webc_error: webc::Error::Reqwest(e),
                ..
            } => request_error(e).into(),
            Error::ChatResponse { body, .. } => {
                provider_failure(StatusCode::OK, body.get("error"), self.auth.as_ref())
            }
            Error::WebStream { error, .. } => {
                if let Some(e) = error.downcast_ref::<genai::Error>() {
                    if let Some(status) = e.status() {
                        return provider_failure(status, None, self.auth.as_ref());
                    }
                }
                ModelAccessError::Network.into()
            }
            Error::AdapterNotSupported { .. } => ModelAccessError::InvalidRequest.into(),
            _ => ModelAccessError::InvalidResponse.into(),
        }
    }

    pub(super) async fn complete(
        &self,
        prompt: &str,
        test: bool,
    ) -> Result<String, ModelRequestError> {
        let mut options = ChatOptions::default().with_capture_raw_body(true);
        if test {
            options = options.with_max_tokens(32);
        }
        let request = ChatRequest::from_user(prompt).with_store(false);
        let response = self
            .client
            .exec_chat(self.target.clone(), request, Some(&options))
            .await
            .map_err(|e| self.error(e))?;
        if let Some(body) = response.captured_raw_body.as_ref() {
            if matches!(body["status"].as_str(), Some("failed" | "cancelled"))
                || !body["error"].is_null()
            {
                return Err(provider_failure(
                    StatusCode::OK,
                    body.get("error"),
                    self.auth.as_ref(),
                ));
            }
        }
        let text = response.texts().join("");
        if !test
            && (text.is_empty()
                || matches!(
                    response.stop_reason,
                    Some(StopReason::MaxTokens(_) | StopReason::ContentFilter(_))
                ))
        {
            return Err(ModelAccessError::InvalidResponse.into());
        }
        Ok(text)
    }

    async fn stream(
        &self,
        request: ChatRequest,
        delta: impl Fn(String) -> bool,
    ) -> Result<StreamEnd, ModelRequestError> {
        let options = ChatOptions::default()
            .with_capture_usage(true)
            .with_capture_content(true)
            .with_capture_tool_calls(true)
            .with_capture_reasoning_content(request.tools.is_some());
        let mut response = self
            .client
            .exec_chat_stream(self.target.clone(), request, Some(&options))
            .await
            .map_err(|e| self.error(e))?;
        while let Some(event) = response.stream.next().await {
            match event.map_err(|e| self.error(e))? {
                ChatStreamEvent::Chunk(chunk) => {
                    if !delta(chunk.content) {
                        return Err(ModelAccessError::Cancelled.into());
                    }
                }
                ChatStreamEvent::End(end) => {
                    // Some adapters also emit End on EOF. Never commit partial content.
                    match &end.captured_stop_reason {
                        None => return Err(ModelAccessError::Network.into()),
                        Some(
                            StopReason::MaxTokens(_)
                            | StopReason::ContentFilter(_)
                            | StopReason::Other(_),
                        ) => return Err(ModelAccessError::InvalidResponse.into()),
                        _ => {}
                    }
                    if end.captured_tool_calls().unwrap_or_default().is_empty()
                        && end.captured_texts().unwrap_or_default().join("").is_empty()
                    {
                        return Err(ModelAccessError::InvalidResponse.into());
                    }
                    return Ok(end);
                }
                _ => {}
            }
        }
        Err(ModelAccessError::Network.into())
    }
}

impl ModelClient for Model {
    async fn sample(
        &self,
        request: ChatRequest,
        delta: impl Fn(String) -> Result<(), Failure> + Send + Sync,
    ) -> Result<StreamEnd, Failure> {
        let tools = request.tools.is_some();
        self.stream(request, |s| delta(s).is_ok())
            .await
            .map_err(|err| {
                let error = TauriCommandError::from(err);
                let message = if tools && error.code == "invalid-request" {
                    "模型拒绝了请求，请检查型号是否支持工具调用。".to_owned()
                } else {
                    error.message
                };
                Failure {
                    message,
                    retryable: matches!(
                        error.code,
                        "network" | "timeout" | "rate-limit" | "provider-error"
                    ),
                }
            })
    }
}

#[derive(Deserialize)]
pub struct Generate {
    #[serde(flatten)]
    target: ModelTest,
    prompt: String,
    stream: bool,
}

#[tauri::command]
pub fn start_agent_model_generate(
    state: State<'_, Arc<ModelRequests>>,
    id: Uuid,
    input: Generate,
    result: Channel<Value>,
) -> Result<(), TauriCommandError> {
    let channel = result.clone();
    start_request(
        Arc::clone(state.inner()),
        id,
        async move {
            let model = Model::new(input.target).await?;
            if !input.stream {
                return model.complete(&input.prompt, false).await;
            }
            let end = model
                .stream(
                    ChatRequest::from_user(input.prompt).with_store(false),
                    |s| channel.send(json!({"delta":s})).is_ok(),
                )
                .await?;
            Ok(end.captured_texts().unwrap_or_default().join(""))
        },
        move |outcome| {
            let _ = result.send(match outcome {
                Ok(text) => json!({"text":text}),
                Err(err) => json!(TauriCommandError::from(err)),
            });
        },
    )
    .map_err(Into::into)
}

#[cfg(test)]
#[path = "client_tests.rs"]
mod tests;
