# Lodestory AI Agent设计

## 核心Agent引擎

Agent 核心插件（`agent-core`）的 Rust 后端命名为 `lodestory-agent-core`。核心 Loop 直接移植 OpenAI Codex 的
[`codex-core`][codex-core]，以 [`run_turn`][run-turn] 为入口，保留上游决定何时请求模型、调用工具、继续执行和结束回合的逻辑。

用户发出一条指令，直到 Agent 完成、失败或被取消，称为一个**回合**。一个回合内可以多次请求模型，这个重复执行的过程就是 Loop。

例如，用户选中一段正文，要求「统计字数，并给出精简建议」。编辑器直接传入选中的文字，整个过程无需打开或修改文件。

用户提交正文 ➔ 模型请求调用字数统计工具 ➔ Agent 核心调度工具 ➔ 工具返回字数 ➔ Agent 核心带着结果再次请求模型 ➔ 模型给出建议
➔ 回合结束。

### 直接移植的部分

| 模块                     | 保留的执行逻辑                                                            |
|------------------------|--------------------------------------------------------------------|
| [回合循环][run-turn]       | 组装本次输入，发起模型请求。若有工具结果需要回传或还有待处理的输入，继续执行。一次模型请求结束时，回合可能仍在进行。         |
| [模型响应处理][stream]       | 逐步接收文字和工具调用。文字增量交给界面展示，工具调用参数完整后再调度。                               |
| [工具调度与结果回填][tool-call] | 记录每次工具调用，用调用 ID 将结果与请求配对。一次请求包含多个工具调用时，按上游调度规则执行，收齐本次需要的结果后继续请求模型。 |
| [上下文管理][compact]       | 维护用户消息、模型回复、工具调用及其结果。上下文接近容量上限时，沿用 Codex 的自动压缩流程。                  |
| [重试与中断][retry]         | 处理可恢复的模型请求错误，保留流式重试和回合取消机制。                                        |

移植基准为 [`openai/codex@e783d554`][revision]。连同上述逻辑所需的依赖和测试一起移植，保留上游 [LICENSE][license]
和 [NOTICE][notice]，记录 Lodestory 的修改。

### 接入 Lodestory

**模型调用**。回合开始时确定本次使用的模型。组装 `lodestory-agent-core`
时，传入[统一请求插件的 Rust 模型客户端](AI模型统一请求插件设计.md#agent-如何调用模型)。
由该客户端通过 `genai` 请求厂商，并将文字增量、工具调用、完成和错误转换成 Loop 能处理的事件。每次模型请求都在 Rust 后端完成。
重试由 Loop 统一协调，模型客户端避免对同一次失败重复重试。

**工具调用**。前端 `agent-core` 插件通过 `agentToolsKey` 获取本回合可用的工具列表，启动回合时一并传给 Rust 后端。
后端通过 Codex 的[动态工具机制][dynamic]向模型声明这些工具。工具列表为空时仍可正常对话。

模型请求调用工具 ➔ Rust 后端通过 Tauri 消息通道把工具名、参数和调用 ID 发给 `agent-core` ➔ 工具插件核对调用权限并执行功能插件登记的回调
➔ `agent-core` 将结果或可恢复的错误按回合 ID 和调用 ID 送回 Rust 后端 ➔ Loop 带着结果继续请求模型。

**本期范围**。只向模型开放本回合获准的业务工具，使用 Codex 的 [`ToolPolicy`][policy] 限制工具的展示和执行。
暂不接入文件读写、目录操作和 `apply_patch`，也不开放可间接操作文件的通用命令及脚本执行工具。即使模型自行构造此类调用，调度时也要拒绝。

### 回合控制

在现有 [`agent-core` 插件](../../src/plugins/agent-core/agentCorePlugin.ts) 的 `requires` 中声明 `tauriInvokeKey`
和 `agentToolsKey`，
通过 Tauri 接口调用插件（TI）调用 Rust 后端命令。在 `provides` 中新增 `agentCoreKey`，向调用方提供以下接口。

| 接口           | 行为                                                  |
|--------------|-----------------------------------------------------|
| `startTurn`  | 接收会话 ID、用户输入和可选的模型选择，返回回合 ID。未指定模型时使用已保存的默认模型。      |
| `subscribe`  | 按会话 ID 和回合 ID 发送文字增量、工具开始与结束、回合完成、失败或取消事件。调用方可撤回订阅。 |
| `cancelTurn` | 按回合 ID 中断模型请求，通知执行中的工具取消，停止调度后续调用。                  |

每个回合只发送一次结束事件。回合结束后，迟到的模型输出或工具结果不得触发下一次请求。插件停用时停止接收新回合，取消正在运行的回合并释放资源。

### 验收

1. 工具列表为空时，模型直接回答。确认文字可以逐步显示，回合正常结束。
2. 注册一个只处理传入文本的字数统计工具。确认模型能在同一回合发起调用、收到对应结果并继续回答。再模拟一次工具报错，验证模型能收到错误并继续处理。
3. 分别在模型输出中和工具执行中取消回合。确认没有后续模型请求，其他会话不受影响。
4. 检查发给模型的工具列表，并模拟未经允许的文件和命令调用。确认列表中没有此类工具，调用也不会执行。
5. 在工具结果已回填后模拟模型响应中断。确认重试保留原调用与结果，同一调用 ID 对应的工具只执行一次。

[revision]: https://github.com/openai/codex/commit/e783d554bf5d22ceae0503ac223119072b65203e

[codex-core]: https://github.com/openai/codex/tree/e783d554bf5d22ceae0503ac223119072b65203e/codex-rs/core

[run-turn]: https://github.com/openai/codex/blob/e783d554bf5d22ceae0503ac223119072b65203e/codex-rs/core/src/session/turn.rs#L220-L241

[stream]: https://github.com/openai/codex/blob/e783d554bf5d22ceae0503ac223119072b65203e/codex-rs/core/src/session/turn.rs#L3352

[tool-call]: https://github.com/openai/codex/blob/e783d554bf5d22ceae0503ac223119072b65203e/codex-rs/core/src/stream_events_utils.rs#L365-L426

[compact]: https://github.com/openai/codex/blob/e783d554bf5d22ceae0503ac223119072b65203e/codex-rs/core/src/session/turn.rs#L2027

[retry]: https://github.com/openai/codex/blob/e783d554bf5d22ceae0503ac223119072b65203e/codex-rs/core/src/session/turn.rs#L2506-L2534

[dynamic]: https://github.com/openai/codex/blob/e783d554bf5d22ceae0503ac223119072b65203e/codex-rs/core/src/tools/handlers/dynamic.rs#L125-L165

[policy]: https://github.com/openai/codex/blob/e783d554bf5d22ceae0503ac223119072b65203e/codex-rs/ext/extension-api/src/tool_policy.rs#L26-L38

[license]: https://github.com/openai/codex/blob/e783d554bf5d22ceae0503ac223119072b65203e/LICENSE

[notice]: https://github.com/openai/codex/blob/e783d554bf5d22ceae0503ac223119072b65203e/NOTICE
