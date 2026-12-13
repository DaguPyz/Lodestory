use super::*;
use genai::chat::ToolCall;
use lodestory_agent_core::{run_turn, Event, Failure, Host, TurnInput};
use serde_json::json;

type Pending = HashMap<String, oneshot::Sender<Value>>;
struct Running {
    cancel: Option<oneshot::Sender<()>>,
    pending: Arc<Mutex<Pending>>,
}

#[derive(Default)]
pub struct Turns(Mutex<HashMap<Uuid, Running>>);

struct Bridge {
    channel: Channel<Value>,
    pending: Arc<Mutex<Pending>>,
}
impl Host for Bridge {
    fn emit(&self, event: Event) -> Result<(), Failure> {
        self.channel
            .send(json!(event))
            .map_err(|_| Failure::terminal("工作台已关闭。"))
    }
    async fn request_dynamic_tool(&self, call: &ToolCall) -> Result<Value, Failure> {
        let (sender, receiver) = oneshot::channel();
        self.pending
            .lock()
            .unwrap()
            .insert(call.call_id.clone(), sender);
        self.emit(Event::Tool {
            call_id: call.call_id.clone(),
            name: call.fn_name.clone(),
            args: call.fn_arguments.clone(),
        })?;
        receiver
            .await
            .map_err(|_| Failure::terminal("工具调用已中断。"))
    }
}

#[tauri::command]
pub fn start_agent_turn(
    state: State<'_, Arc<Turns>>,
    id: Uuid,
    target: ModelTest,
    input: TurnInput,
    result: Channel<Value>,
) -> Result<(), TauriCommandError> {
    let turns = Arc::clone(state.inner());
    let (sender, cancelled) = oneshot::channel();
    let pending = Arc::new(Mutex::new(HashMap::new()));
    {
        let mut active = turns.0.lock().unwrap();
        if active.contains_key(&id) {
            return Err(ModelAccessError::InvalidRequest.into());
        }
        active.insert(
            id,
            Running {
                cancel: Some(sender),
                pending: pending.clone(),
            },
        );
    }
    tauri::async_runtime::spawn(async move {
        let host = Bridge {
            channel: result.clone(),
            pending,
        };
        let outcome = tokio::select! {
            biased;
            _=cancelled=>json!({"type":"cancelled"}),
            reply=async {
                let model=client::Model::new(target).await.map_err(|e| Failure::terminal(TauriCommandError::from(e).message))?;
                run_turn(&model,&host,input).await
            }=>match reply {
                Ok(())=>json!({"type":"completed"}),
                Err(err)=>json!({"type":"failed","error":err.message}),
            }
        };
        turns.0.lock().unwrap().remove(&id);
        let _ = result.send(outcome);
    });
    Ok(())
}

#[tauri::command]
pub fn answer_agent_tool(state: State<'_, Arc<Turns>>, id: Uuid, call_id: String, value: Value) {
    if let Some(turn) = state.0.lock().unwrap().get(&id) {
        if let Some(sender) = turn.pending.lock().unwrap().remove(&call_id) {
            let _ = sender.send(value);
        }
    }
}

#[tauri::command]
pub fn cancel_agent_turn(state: State<'_, Arc<Turns>>, id: Uuid) {
    if let Some(sender) = state
        .0
        .lock()
        .unwrap()
        .get_mut(&id)
        .and_then(|turn| turn.cancel.take())
    {
        let _ = sender.send(());
    }
}
