# Lodestory AI Agent设计

## 统一命名话术

- AC：AI Agent运行核心，负责Loop、请求大模型和工具调用的核心逻辑
- AS：Agent的配置页面
- AP：Agent的功能页面/功能入口
- AT：Agent工具插件，负责工具的登记、调用和撤回，向 AC 提供可调用的工具列表

## 核心Agent引擎

AC 是独立内置插件，由 `appPlugins.ts` 装配。AC 的 Rust 后端直接移植 OpenAI Codex 的 `codex-core` 及所需的上游依赖，保留
Codex
的执行逻辑。移植时固定上游提交，记录来源并保留许可证。 [Codex 核心源码](https://github.com/openai/codex/tree/main/codex-rs/core) · [上游许可证](https://github.com/openai/codex/blob/main/LICENSE)

### 移植功能

移植后的 Rust 核心命名为 `lodestory-agent-core`。

1. **Loop**。AC 收到一次用户请求后，由 Codex
   请求模型、处理工具调用，并带着工具结果继续请求模型，直到该轮结束。 [Loop 源码](https://github.com/openai/codex/blob/main/codex-rs/core/src/session/turn.rs#L553)
2. **模型调用**。移植 Codex 的 Responses API
   客户端和流式响应处理，沿用上游的请求重试、流式重试和流空闲超时。 [模型配置源码](https://github.com/openai/codex/blob/main/codex-rs/model-provider-info/src/lib.rs#L202-L233) · [流式请求源码](https://github.com/openai/codex/blob/main/codex-rs/core/src/session/turn.rs#L2140)
3. **工具调用**。移植 Codex 的工具声明、调用路由、结果回填和可回传的工具错误处理。AC 将从 AT 取得的工具描述交给 Codex，并通过上游
   `ToolPolicy` 限制模型可见和可执行的工具。 [工具路由源码](https://github.com/openai/codex/blob/main/codex-rs/core/src/tools/spec_plan.rs#L175-L216) · [工具策略源码](https://github.com/openai/codex/blob/main/codex-rs/ext/extension-api/src/tool_policy.rs#L6-L21) · [工具错误处理源码](https://github.com/openai/codex/blob/main/codex-rs/core/src/stream_events_utils.rs#L474-L507)
4. **运行时上下文**。移植 Codex
   的模型输入组装、对话消息和工具结果管理，以及自动压缩上下文的逻辑。 [自动压缩源码](https://github.com/openai/codex/blob/main/codex-rs/core/src/session/turn.rs#L1947)
5. **运行事件和取消**。移植文本增量、工具开始与结束事件，以及回合的完成、失败和取消状态。取消沿用 Codex
   的中断机制。 [Codex 回合协议](https://developers.openai.com/codex/app-server#interrupt-a-turn)

### AC接入与验收

AC 通过 SDK 提供启动回合、取消回合和订阅运行事件的接口。调用方传入模型配置。AC 声明对 AT 的必需依赖，从 AT 获取工具列表并发起调用，
再将结果回传给 Codex。停用 AC 时，先中断仍在运行的回合，再释放运行资源。

装配 AC、AT 和一个测试工具，验证模型发起调用、工具结果回到模型、模型完成回答。再验证工具错误能回传、回合能取消，以及模型只看到和调用
AT 中获准的工具。整轮总时限和固定工具调用次数上限按 Lodestory 的实际需求另定，首版沿用 Codex 的运行规则。

## 模型配置

AS 提供「添加厂商」。Agent 配置插件管理厂商配置及其下的模型型号和默认模型，通过 `settings.registerSection` 将 AS 登记到「设置 → Agent →
模型」。 [设置接口](../packages/sdk/src/settings.ts) · [OpenCode 自定义供应商](https://opencode.ai/docs/console/providers/#custom-providers)

- **配置厂商**。展开一条厂商配置后，通过「配置厂商」选择厂商类型，填写名称和 API Key。OpenAI 使用预设的 API 基础地址，自定义兼容接口由用户填写地址。服务无需鉴权时，API Key 可留空。
- **厂商标识**。列表按厂商预设或官方 API 域名显示品牌标识，其他自定义接口使用通用图标。标识归各厂商所有。[OpenAI 品牌素材](https://openai.com/brand/) · [DeepSeek 品牌素材](https://github.com/deepseek-ai/awesome-deepseek-integration/tree/main/docs/_logo%20svg)
- **配置型号**。型号列表显示在所属厂商的展开区。「从厂商获取」通过 AC 访问当前 API 基础地址下的 `GET /models`，支持 OpenAI 和提供兼容列表的自定义接口。用户从返回结果里勾选型号并加入当前厂商，也可手动填写模型 ID。获取失败时在该厂商下显示原因，已保存的型号保留。
- **测试连接**。AC 用当前厂商配置向所选型号发出简短的 Responses 请求。测试结果和设为默认的操作都在对应的型号行。获取到型号后可逐个测试调用协议和权限。
- **删除型号或厂商**。点击型号行末的垃圾桶可删除单个型号。在「配置厂商」中点击「删除厂商」会一并删除该厂商的全部型号。确认后点击「保存更改」才生效，直接关闭设置会放弃更改。若删除涉及默认模型，则清空默认选择。厂商删除保存成功后，清理本机保存的对应 API Key。

首版支持 Responses API，与 `lodestory-agent-core` 直接移植的模型客户端一致。接入只提供 Chat Completions 等其他协议的服务时，由
AC 增加对应的协议适配，AS 再开放该协议选项。 [Codex 模型协议](https://developers.openai.com/codex/config-reference)

厂商配置、型号和默认选择通过 `configKey` 保存为应用级配置，桌面端写入应用配置目录的 `settings.json`。API Key 由桌面端原生层写入系统凭据库，应用配置保存凭据引用，AC
发起请求时按引用取用密钥。保存后，AS 显示密钥的已配置状态。保存失败时保留原生效配置，允许重试。停用时撤回 AS
入口，取消进行中的连接测试，并保留已保存配置。

### 配置数据结构

配置项 ID 为 `agent.modelSettings`。以下是该配置项的 JSON 值。

```json
{
  "schemaVersion": 1,
  "connections": [
    {
      "id": "conn_01",
      "name": "写作服务",
      "provider": "custom",
      "baseUrl": "https://writer-gateway.test/v1",
      "protocol": "responses",
      "credentialRef": "cred_01",
      "models": [
        {"id": "mdl_01", "modelId": "writer-pro"},
        {"id": "mdl_02", "modelId": "writer-fast"}
      ]
    }
  ],
  "defaultModel": {"connectionId": "conn_01", "modelConfigId": "mdl_01"}
}
```

- `provider` 首版为 `openai` 或 `custom`。AC 按保存的 `baseUrl` 和 `protocol` 发起请求。
- `credentialRef` 指向系统凭据库里的 API Key，同一连接下的模型共用该凭据。`null` 表示该连接尚未保存 API Key。
- 连接的 `id` 和 `models[].id` 由 Lodestory 生成，供默认模型和会话引用。`models[].modelId` 是发送给服务端的模型 ID。
- 初始配置的 `connections` 为 `[]`，`defaultModel` 为 `null`。

AS 通过 `agentModelSettingsKey` 公开已保存的模型与默认选择。桌面版已接入用于连接测试的 Responses 请求，`lodestory-agent-core`
的回合执行按「核心Agent引擎」中的移植方案接入。 [Agent 模型接口](../packages/sdk/src/agent-models.ts)

验收时，用自填的地址和 API Key 获取型号，从返回结果中勾选要加入的项，并检查手动添加。切换厂商后，展开区显示对应型号。设为默认模型后重开设置，确认默认选择保留、已保存的密钥仍可用于获取型号和连接测试，并检查应用配置中保存的是凭据引用。

## Agent工作台

AP 由独立内置插件提供，通过 `layout.registerContent` 登记为辅助面板（`auxiliary`）。布局决定显示位置，工具栏按登记提供显隐入口。AP
声明对 AC、Agent
配置插件的模型配置能力，以及布局、工作台和项目存储的依赖。 [布局接口](../packages/sdk/src/layout.ts) · [工作台工具栏](../src/plugins/workbench-toolbar/WorkbenchToolbar.tsx)

- **选择模型**。Agent 配置插件通过 SDK 提供可用模型和默认模型，AP 读取并供用户选择。新会话使用 AS 设置的默认模型，用户可为每个会话改选。AP
  发起回合时将选定的模型配置交给 AC，改选从下一轮生效。模型列表为空时，提示用户前往 AS 新增连接。
- **新建和切换会话**。一个项目可以有多个 Agent 会话。AP
  管理会话列表、当前选择、每个会话的模型和对话历史。用户可以新建会话，也可以切回已有会话继续对话。收起面板或切换会话时，进行中的回合继续更新原会话。
- **流式回复**。AP 订阅 AC 的事件，按会话 ID 和回合 ID 把文本增量追加到对应回复，显示完成、失败或已取消状态。用户可以通过 AP
  停止当前回合。
- **工具调用过程**。AP 按事件顺序在对应回合中展示工具名称、输入摘要和执行状态，调用结束后展示结果摘要或错误信息。

### 会话保存与验收

AP 通过 `workbench.registerParticipant`
接入项目会话，经项目存储把模型选择、用户消息和已结束回合的记录保存到项目的 `.lodestory/agent/`。AC 生成并恢复续聊所需的模型上下文，AP
随会话保存。切换或关闭项目、停用 AP 时，取消相关回合并通过工作台离开流程保存已提交的记录，保存失败时保留内容并允许重试。停用
AP
时撤回入口并释放事件订阅。 [工作台接口](../packages/sdk/src/workbench.ts) · [项目存储接口](../packages/sdk/src/project-storage.ts)

验收时，新建两个会话并选择模型。在第一个会话生成回复和调用工具期间切到第二个，再切回来确认回复和工具记录跟随原会话。改选模型后检查新回合使用新模型。重开项目后确认历史可查看、会话可继续对话。撤下
AP 后，确认入口随之撤回，已保存的会话数据仍保留。

## Agent工具插件

AT 是独立内置插件，由 `appPlugins.ts` 装配。AT 通过 SDK 的 `agentToolsKey` 提供工具目录和调用入口。AC 和注册工具的插件都在
`requires` 中声明该能力，再通过 `context.get` 获取接口。工具的业务逻辑由对应的功能插件拥有。 [插件能力与生命周期接口](../packages/sdk/src/Plugin.ts)

### 注册工具

功能插件激活时通过 `registerTool` 提交工具的稳定 ID、名称、说明、参数定义（JSON Schema）、适用范围和执行回调。AT 校验定义，拒绝重复 ID，
并返回异步撤回句柄（`PluginAsyncContribution`）。注册方用 `context.track` 关联并保留句柄，激活失败时也用句柄清理已登记的工具。

需要独立于 Agent 装配的原有功能，可由该功能的工具贡献插件负责登记。贡献插件依赖 AT 和原功能的公开能力，调用时由原功能处理具体业务。

### 调用工具

AC 在回合开始时调用 `listTools`，获取当前会话可用的工具描述和登记标识，并把工具描述交给 Codex。模型发出工具请求后，AC 将本轮对应的
登记标识、模型给出的参数和 AC 提供的会话上下文交给 `invokeTool`。会话上下文包含项目会话、Agent 会话、回合标识和取消信号。

AT 每次调用前重新核对登记、会话范围和参数，校验通过后记录本次调用为执行中，再执行功能插件的回调。功能插件负责业务权限和操作，响应取消信号，
并返回结构化结果或可回传的错误。AC 把结果交给 Codex 继续 Loop。

Codex 在启动或恢复运行会话时接收 `ToolPolicy`。工具名单变动后，AC 在下一轮用新策略启动或恢复 Codex 会话，沿用原 Agent 会话的
上下文续聊。 [上游工具策略](https://github.com/openai/codex/blob/main/codex-rs/ext/extension-api/src/tool_policy.rs#L6-L21)

### 撤回工具

功能插件可以调用撤回句柄移除指定工具，停用时由 `context.track` 接入现有撤回流程。AT 先从可用列表收回工具并停止接受新调用，再请求取消进行中的调用，
等待回调退出后删除登记，功能插件再释放相关资源。未能确认调用退出时，工具保持暂停，登记和插件资源保留供重试。

新回合只获得当前有效的工具。旧回合若请求已撤回的登记，AT 返回工具不可用，即使同 ID 后来重新登记，旧请求仍对应原登记。已完成的工具记录随
AP 的会话历史保留。

验收时，注册两个测试工具，验证 AC 能列出并调用它们。撤回其中一个，检查其进行中的调用能取消、旧回合调用得到不可用结果，另一个工具仍可用。
AT 已装配且工具目录为空时，AC 仍可进行普通对话。缺少 AT 时，由现有依赖检查拒绝 AC 激活。
