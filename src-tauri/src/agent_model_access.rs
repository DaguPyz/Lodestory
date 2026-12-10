use crate::command_error::TauriCommandError;
use reqwest::{header::HeaderValue, StatusCode, Url};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::{
    collections::{HashMap, HashSet},
    future::Future,
    sync::{Arc, Mutex},
    time::Duration,
};
use tauri::{ipc::Channel, State};
use tokio::sync::oneshot;
use uuid::Uuid;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ModelAccessError {
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    Unavailable,
    InvalidAddress,
    InvalidKey,
    MissingKey,
    CredentialUnavailable,
    Authentication,
    PermissionDenied,
    NotFound,
    ModelUnavailable,
    InvalidRequest,
    RateLimit,
    QuotaExceeded,
    Network,
    Timeout,
    InvalidResponse,
    ProviderError,
    Cancelled,
}

enum ModelRequestError {
    Local(ModelAccessError),
    Provider {
        code: ModelAccessError,
        http_status: u16,
        provider_code: Option<String>,
        provider_message: Option<String>,
    },
}

impl From<ModelAccessError> for ModelRequestError {
    fn from(error: ModelAccessError) -> Self {
        Self::Local(error)
    }
}

impl From<ModelAccessError> for TauriCommandError {
    fn from(error: ModelAccessError) -> Self {
        let (code, message) = match error {
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            ModelAccessError::Unavailable => ("unavailable", "当前环境不支持模型访问。"),
            ModelAccessError::InvalidAddress => ("invalid-address", "模型服务地址无效。"),
            ModelAccessError::InvalidKey => ("invalid-key", "模型服务密钥格式无效。"),
            ModelAccessError::MissingKey => ("missing-key", "找不到模型服务密钥。"),
            ModelAccessError::CredentialUnavailable => {
                ("credential-unavailable", "无法访问模型服务凭据。")
            }
            ModelAccessError::Authentication => ("authentication", "模型服务身份验证失败。"),
            ModelAccessError::PermissionDenied => ("permission-denied", "模型服务拒绝了访问。"),
            ModelAccessError::NotFound => ("not-found", "找不到请求的模型服务资源。"),
            ModelAccessError::ModelUnavailable => ("model-unavailable", "指定模型当前不可用。"),
            ModelAccessError::InvalidRequest => ("invalid-request", "模型服务拒绝了请求参数。"),
            ModelAccessError::RateLimit => ("rate-limit", "模型服务请求过于频繁。"),
            ModelAccessError::QuotaExceeded => ("quota-exceeded", "模型服务配额已用完。"),
            ModelAccessError::Network => ("network", "无法连接模型服务。"),
            ModelAccessError::Timeout => ("timeout", "模型服务响应超时。"),
            ModelAccessError::InvalidResponse => ("invalid-response", "模型服务返回了无效数据。"),
            ModelAccessError::ProviderError => ("provider-error", "模型服务请求失败。"),
            ModelAccessError::Cancelled => ("cancelled", "模型服务请求已取消。"),
        };
        Self::new(code, message)
    }
}

impl From<ModelRequestError> for TauriCommandError {
    fn from(error: ModelRequestError) -> Self {
        match error {
            ModelRequestError::Local(error) => error.into(),
            ModelRequestError::Provider {
                code,
                http_status,
                provider_code,
                provider_message,
            } => {
                let mut error = Self::from(code);
                let mut details =
                    Map::from_iter([("httpStatus".to_owned(), Value::from(http_status))]);
                if let Some(provider_code) = provider_code {
                    details.insert("providerCode".to_owned(), Value::from(provider_code));
                }
                if let Some(provider_message) = provider_message {
                    details.insert("providerMessage".to_owned(), Value::from(provider_message));
                }
                error.details = Some(details);
                error
            }
        }
    }
}

#[derive(Default)]
pub struct ModelRequests {
    pending: Mutex<HashMap<Uuid, Option<oneshot::Sender<()>>>>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelEndpoint {
    base_url: String,
    credential_ref: Option<String>,
    api_key: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ModelTest {
    #[serde(flatten)]
    endpoint: ModelEndpoint,
    protocol: String,
    model_id: String,
}

#[derive(Serialize, Deserialize)]
struct Credential {
    base_url: String,
    api_key: String,
}

fn parse_base_url(input: &str) -> Result<Url, ModelAccessError> {
    let url = Url::parse(input.trim()).map_err(|_| ModelAccessError::InvalidAddress)?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.has_host()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err(ModelAccessError::InvalidAddress);
    }
    Ok(url)
}

fn canonical_base(url: &Url) -> &str {
    url.as_str().trim_end_matches('/')
}

fn authorization(api_key: &str) -> Result<HeaderValue, ModelAccessError> {
    if api_key.is_empty() || api_key.chars().any(char::is_whitespace) {
        return Err(ModelAccessError::InvalidKey);
    }
    let mut value = HeaderValue::from_str(&format!("Bearer {api_key}"))
        .map_err(|_| ModelAccessError::InvalidKey)?;
    value.set_sensitive(true);
    Ok(value)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn credential_entry(reference: &str) -> Result<keyring::Entry, ModelAccessError> {
    let id = reference
        .strip_prefix("cred_")
        .and_then(|id| Uuid::parse_str(id).ok())
        .ok_or(ModelAccessError::MissingKey)?;
    keyring::Entry::new("com.lodestory.app.agent-models", &id.to_string())
        .map_err(|_| ModelAccessError::CredentialUnavailable)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn save_credential(credential: Credential) -> Result<String, ModelAccessError> {
    let reference = format!("cred_{}", Uuid::new_v4());
    let value =
        serde_json::to_string(&credential).map_err(|_| ModelAccessError::CredentialUnavailable)?;
    credential_entry(&reference)?
        .set_password(&value)
        .map_err(|_| ModelAccessError::CredentialUnavailable)?;
    Ok(reference)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn save_credential(_: Credential) -> Result<String, ModelAccessError> {
    Err(ModelAccessError::Unavailable)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn load_credential(reference: &str) -> Result<Credential, ModelAccessError> {
    let value = credential_entry(reference)?
        .get_password()
        .map_err(|error| match error {
            keyring::Error::NoEntry => ModelAccessError::MissingKey,
            _ => ModelAccessError::CredentialUnavailable,
        })?;
    serde_json::from_str(&value).map_err(|_| ModelAccessError::CredentialUnavailable)
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn load_credential(_: &str) -> Result<Credential, ModelAccessError> {
    Err(ModelAccessError::Unavailable)
}

#[cfg(any(target_os = "macos", target_os = "windows"))]
fn delete_credential(reference: &str) -> Result<(), ModelAccessError> {
    match credential_entry(reference)?.delete_credential() {
        Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
        Err(_) => Err(ModelAccessError::CredentialUnavailable),
    }
}

#[cfg(not(any(target_os = "macos", target_os = "windows")))]
fn delete_credential(_: &str) -> Result<(), ModelAccessError> {
    Err(ModelAccessError::Unavailable)
}

#[tauri::command]
pub async fn store_agent_model_credential(
    base_url: String,
    api_key: String,
) -> Result<String, TauriCommandError> {
    let url = parse_base_url(&base_url)?;
    let api_key = api_key.trim().to_owned();
    authorization(&api_key)?;
    tauri::async_runtime::spawn_blocking(move || {
        save_credential(Credential {
            api_key,
            base_url: canonical_base(&url).to_owned(),
        })
    })
    .await
    .map_err(|_| ModelAccessError::CredentialUnavailable)?
    .map_err(Into::into)
}

#[tauri::command]
pub async fn remove_agent_model_credential(reference: String) -> Result<(), TauriCommandError> {
    tauri::async_runtime::spawn_blocking(move || delete_credential(&reference))
        .await
        .map_err(|_| ModelAccessError::CredentialUnavailable)?
        .map_err(Into::into)
}

async fn request_authorization(
    input: &ModelEndpoint,
    url: &Url,
) -> Result<Option<HeaderValue>, ModelAccessError> {
    if let Some(key) = &input.api_key {
        return authorization(key.trim()).map(Some);
    }
    let Some(reference) = input.credential_ref.clone() else {
        return Ok(None);
    };
    let credential = tauri::async_runtime::spawn_blocking(move || load_credential(&reference))
        .await
        .map_err(|_| ModelAccessError::CredentialUnavailable)??;
    if credential.base_url != canonical_base(url) {
        return Err(ModelAccessError::MissingKey);
    }
    authorization(&credential.api_key).map(Some)
}

fn request_error(error: reqwest::Error) -> ModelAccessError {
    if error.is_timeout() {
        ModelAccessError::Timeout
    } else {
        ModelAccessError::Network
    }
}

fn status_error(status: StatusCode, provider_code: Option<&str>) -> ModelAccessError {
    match (status, provider_code) {
        (StatusCode::UNAUTHORIZED, _) => ModelAccessError::Authentication,
        (_, Some("model_not_found")) => ModelAccessError::ModelUnavailable,
        (StatusCode::FORBIDDEN, _) => ModelAccessError::PermissionDenied,
        (StatusCode::NOT_FOUND, _) => ModelAccessError::NotFound,
        (StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY, _) => {
            ModelAccessError::InvalidRequest
        }
        (
            StatusCode::TOO_MANY_REQUESTS,
            Some(
                "insufficient_quota"
                | "credit_balance_exhausted"
                | "organization_spend_limit_exceeded"
                | "project_spend_limit_exceeded"
                | "api_key_spend_limit_exceeded"
                | "organization_usage_limit_exceeded",
            ),
        ) => ModelAccessError::QuotaExceeded,
        (StatusCode::TOO_MANY_REQUESTS, _) => ModelAccessError::RateLimit,
        _ if status.is_redirection() => ModelAccessError::InvalidAddress,
        _ => ModelAccessError::ProviderError,
    }
}

fn safe_provider_message(message: &str, api_key: Option<&str>) -> Option<String> {
    let redacted = api_key.map(|key| message.replace(key, "[redacted]"));
    let compact = redacted
        .as_deref()
        .unwrap_or(message)
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    let mut chars = compact.chars().filter(|c| !c.is_control());
    let mut summary: String = chars.by_ref().take(240).collect();
    if chars.next().is_some() {
        summary.push('…');
    }
    (!summary.is_empty()).then_some(summary)
}

fn request_api_key(auth: Option<&HeaderValue>) -> Option<&str> {
    auth.and_then(|value| std::str::from_utf8(value.as_bytes()).ok())
        .and_then(|value| value.strip_prefix("Bearer "))
}

fn provider_failure(
    status: StatusCode,
    error: Option<&Value>,
    auth: Option<&HeaderValue>,
) -> ModelRequestError {
    let api_key = request_api_key(auth);
    let provider_code = error
        .and_then(|value| {
            value
                .get("code")
                .and_then(Value::as_str)
                .or_else(|| value.get("type").and_then(Value::as_str))
        })
        .filter(|code| {
            !code.is_empty()
                && code.len() <= 80
                && code
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
                && !api_key.is_some_and(|key| code.contains(key))
        });
    let code = status_error(status, provider_code);
    // Authentication failures may contain a partially masked credential.
    let provider_message = if matches!(status, StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN)
        || provider_code == Some("invalid_api_key")
    {
        None
    } else {
        error
            .and_then(|value| {
                value
                    .get("message")
                    .or_else(|| value.get("detail"))
                    .and_then(Value::as_str)
                    .or_else(|| value.as_str())
            })
            .and_then(|message| safe_provider_message(message, api_key))
    };
    ModelRequestError::Provider {
        code,
        http_status: status.as_u16(),
        provider_code: provider_code.map(str::to_owned),
        provider_message,
    }
}

#[derive(Deserialize)]
struct ModelTestResponse {
    object: String,
    status: String,
    #[serde(rename = "output")]
    _output: Vec<Value>,
    error: Option<Value>,
}

async fn read_response_body(
    response: &mut reqwest::Response,
    limit: usize,
) -> Result<Vec<u8>, ModelAccessError> {
    let mut body = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(request_error)? {
        if body.len() + chunk.len() > limit {
            return Err(ModelAccessError::InvalidResponse);
        }
        body.extend_from_slice(&chunk);
    }
    Ok(body)
}

fn provider_client() -> Result<reqwest::Client, ModelAccessError> {
    reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(8))
        .timeout(Duration::from_secs(20))
        .build()
        .map_err(request_error)
}

async fn provider_reply(
    mut request: reqwest::RequestBuilder,
    auth: Option<&HeaderValue>,
    limit: usize,
) -> Result<(StatusCode, Vec<u8>), ModelRequestError> {
    if let Some(value) = auth {
        request = request.header(reqwest::header::AUTHORIZATION, value);
    }
    let mut response = request.send().await.map_err(request_error)?;
    let status = response.status();
    if !status.is_success() {
        let payload: Option<Value> = read_response_body(&mut response, 128 * 1024)
            .await
            .ok()
            .and_then(|body| serde_json::from_slice(&body).ok());
        let error = payload
            .as_ref()
            .map(|value| value.get("error").unwrap_or(value));
        return Err(provider_failure(status, error, auth));
    }
    Ok((status, read_response_body(&mut response, limit).await?))
}

async fn test_connection(input: ModelTest) -> Result<(), ModelRequestError> {
    if input.protocol != "responses" || input.model_id.trim().is_empty() {
        return Err(ModelAccessError::InvalidResponse.into());
    }
    let base_url = parse_base_url(&input.endpoint.base_url)?;
    let auth = request_authorization(&input.endpoint, &base_url).await?;
    let endpoint = format!("{}/responses", canonical_base(&base_url));
    let request = provider_client()?.post(endpoint).json(&serde_json::json!({
        "model": input.model_id.trim(),
        "input": "Reply with OK.",
        "store": false,
        "max_output_tokens": 32
    }));
    let (status, body) = provider_reply(request, auth.as_ref(), 128 * 1024).await?;
    let result: ModelTestResponse =
        serde_json::from_slice(&body).map_err(|_| ModelAccessError::InvalidResponse)?;
    if result.object != "response" {
        return Err(ModelAccessError::InvalidResponse.into());
    }
    match result.status.as_str() {
        "completed" | "incomplete" => Ok(()),
        "failed" | "cancelled" => Err(provider_failure(
            status,
            result.error.as_ref(),
            auth.as_ref(),
        )),
        _ => Err(ModelAccessError::InvalidResponse.into()),
    }
}

#[derive(Deserialize)]
struct ProviderModel {
    id: String,
}

#[derive(Deserialize)]
struct ProviderModels {
    data: Vec<ProviderModel>,
}

async fn list_models(input: ModelEndpoint) -> Result<Vec<String>, ModelRequestError> {
    let base_url = parse_base_url(&input.base_url)?;
    let auth = request_authorization(&input, &base_url).await?;
    let endpoint = format!("{}/models", canonical_base(&base_url));
    let (_, body) = provider_reply(
        provider_client()?.get(endpoint),
        auth.as_ref(),
        2 * 1024 * 1024,
    )
    .await?;
    let response: ProviderModels =
        serde_json::from_slice(&body).map_err(|_| ModelAccessError::InvalidResponse)?;
    let api_key = request_api_key(auth.as_ref());
    let mut seen = HashSet::new();
    let ids = response
        .data
        .iter()
        .map(|model| model.id.trim())
        .filter(|id| {
            !id.is_empty()
                && !id.chars().any(char::is_control)
                && !api_key.is_some_and(|key| id.contains(key))
                && seen.insert(*id)
        })
        .map(str::to_owned)
        .collect();
    Ok(ids)
}

fn start_request<T: Send + 'static>(
    state: Arc<ModelRequests>,
    id: Uuid,
    request: impl Future<Output = Result<T, ModelRequestError>> + Send + 'static,
    deliver: impl FnOnce(Result<T, ModelRequestError>) + Send + 'static,
) -> Result<(), ModelAccessError> {
    let (cancel, cancelled) = oneshot::channel();
    {
        let mut pending = state
            .pending
            .lock()
            .map_err(|_| ModelAccessError::ProviderError)?;
        if pending.contains_key(&id) {
            return Err(ModelAccessError::ProviderError);
        }
        pending.insert(id, Some(cancel));
    }
    tauri::async_runtime::spawn(async move {
        let outcome = tokio::select! {
            biased;
            _ = cancelled => Err(ModelAccessError::Cancelled.into()),
            result = request => result,
        };
        if let Ok(mut pending) = state.pending.lock() {
            pending.remove(&id);
        }
        deliver(outcome);
    });
    Ok(())
}

#[tauri::command]
pub fn start_agent_model_test(
    state: State<'_, Arc<ModelRequests>>,
    id: Uuid,
    input: ModelTest,
    result: Channel<Option<TauriCommandError>>,
) -> Result<(), TauriCommandError> {
    start_request(
        Arc::clone(state.inner()),
        id,
        test_connection(input),
        move |outcome| {
            let _ = result.send(outcome.err().map(Into::into));
        },
    )
    .map_err(Into::into)
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum ModelListResult {
    Models(Vec<String>),
    Failure(TauriCommandError),
}

#[tauri::command]
pub fn start_agent_model_list(
    state: State<'_, Arc<ModelRequests>>,
    id: Uuid,
    input: ModelEndpoint,
    result: Channel<ModelListResult>,
) -> Result<(), TauriCommandError> {
    start_request(
        Arc::clone(state.inner()),
        id,
        list_models(input),
        move |outcome| {
            let _ = result.send(match outcome {
                Ok(models) => ModelListResult::Models(models),
                Err(error) => ModelListResult::Failure(error.into()),
            });
        },
    )
    .map_err(Into::into)
}

#[tauri::command]
pub fn cancel_agent_model_request(state: State<'_, Arc<ModelRequests>>, id: Uuid) {
    if let Ok(mut pending) = state.pending.lock() {
        if let Some(cancel) = pending.get_mut(&id).and_then(Option::take) {
            let _ = cancel.send(());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn provider_failures_preserve_metadata_in_command_error_details() {
        let error = TauriCommandError::from(ModelRequestError::Provider {
            code: ModelAccessError::RateLimit,
            http_status: 429,
            provider_code: Some("rate_limit_exceeded".into()),
            provider_message: None,
        });
        assert_eq!(
            serde_json::to_value(error).unwrap(),
            json!({
                "code": "rate-limit",
                "message": "模型服务请求过于频繁。",
                "details": {"httpStatus": 429, "providerCode": "rate_limit_exceeded"},
            })
        );
    }
}
