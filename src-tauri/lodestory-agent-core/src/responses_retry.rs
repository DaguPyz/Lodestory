// Adapted from openai/codex e783d554 core/src/responses_retry.rs.
// genai is HTTP-only here. Sampling and required local compaction share the same
// bounded retry branch, without WebSocket fallback or post-turn remote compaction.
use super::{Event, Failure, Host};
use std::time::Duration;
use tokio::time::Instant;

#[derive(Default)]
pub(crate) struct ResponsesStreamRetryState {
    retries: u64,
}

pub(crate) async fn handle_response_stream_error(
    retry_state: &mut ResponsesStreamRetryState,
    err: Failure,
    host: &impl Host,
    silent: bool,
) -> Result<(), Failure> {
    let retry_count = retry_state.retries.saturating_add(1);
    if err.kind != super::FailureKind::Transient {
        return Err(err);
    }
    let max_retries = 2;
    if retry_state.retries < max_retries {
        let delay = Duration::from_millis(250 << retry_state.retries);
        retry_state.retries = retry_count;
        if !silent {
            host.emit(Event::Retry)?;
        }
        let retry_at = Instant::now() + delay;
        tokio::time::sleep_until(retry_at).await;
        return Ok(());
    }
    Err(err)
}
