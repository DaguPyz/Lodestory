# AI模型接口统一调用设计

当前项目支持多个模型厂商的AI模型接入

## 统一模型调用入口

新增独立内置插件 `ai-model-request`，在 Rust 后端使用 [genai](https://github.com/jeremychone/rust-genai) 对接不同厂商。业务插件只调用
Lodestory SDK 提供的方法。

以章节润色为例，编辑器插件在 `requires` 中声明 `aiModelKey`，激活时获取服务。用户把默认模型从 OpenAI 换成 DeepSeek
后，下面的代码保持不变。

```ts
const ai = context.get(aiModelKey);

async function polishChapter(content: string) {
    const result = await ai.generateText({
        prompt: `请润色以下正文，保留原意和人物称谓。\n${content}`,
    });
    return result.text;
}
```

编辑器负责组织提示词、展示润色结果，并在用户确认后替换正文。一次普通的文本请求无需启动 Agent。

### 公开接口

在 [`@lodestory/sdk/agent-models`](../../packages/sdk/src/agent-models.ts)
中新增以下接口，沿用已有的模型选择类型 `AgentModelSelection`。

```ts
export interface AiModelService {
    generateText(input: {
        prompt: string;
        model?: AgentModelSelection;
        onText?: (delta: string) => void;
        signal?: AbortSignal;
    }): Promise<{ text: string }>;
}

export const aiModelKey = createServiceKey<AiModelService>("app/ai-model");
```

- **选择模型**。省略 `model` 时使用已保存的默认模型，若未设置则提示用户选择模型。显式指定时，按 `connectionId`
  和 `modelConfigId` 查找对应连接和型号，无需设置默认模型。指定型号已删除时返回错误，不自动换用其他模型。
- **流式输出**。传入 `onText` 时，每次回调只交付新增文字，方便界面边生成边显示。请求成功后，`result.text` 始终是完整正文。
- **取消与失败**。调用方通过 `AbortSignal` 取消本次请求。插件中断对应的后端请求，停止回调并以 `cancelled`
  错误结束。认证失败、限流、超时等沿用 SDK 的统一错误码。中途失败时，已显示的片段不能作为成功结果提交。

## 请求过程

业务插件调用 `generateText` ➔ 统一请求插件按已保存的配置确定本次使用的模型 ➔ 通过 Tauri 接口调用插件（TI）向 Rust 后端发起请求
➔ 后端按需从系统凭据库读取密钥 ➔ `genai` 按选定协议请求厂商 ➔ 统一请求插件将结果或错误返回业务插件。

每次请求分配独立 ID，流式文字通过对应的 Tauri 消息通道返回。取消时按 ID 中断请求，其他并发请求继续执行。插件停用时停止接收新请求，取消未完成的请求并释放通道。

**厂商和协议分开配置。** 厂商决定向谁发请求，协议决定怎样发请求。同一家厂商可以提供多种协议。例如 OpenAI
可使用 [Responses](https://developers.openai.com/api/reference/resources/responses/methods/create)，DeepSeek
提供 [Chat Completions 兼容接口](https://api-docs.deepseek.com/)。仅更换 API 基础地址无法完成这两种协议之间的切换。

内置厂商预设协议和地址，自定义连接允许用户选择协议、填写地址和模型 ID。Rust 后端按连接配置明确指定 `genai`
的适配器、[请求地址、鉴权信息和模型 ID](https://docs.rs/genai/latest/genai/struct.ServiceTarget.html)，避免根据模型名称猜测厂商。业务插件不接触
API Key、厂商报文或 `genai` 类型。

「测试连接」使用当前编辑中的配置，走与正式生成相同的请求路径。测试成功也不会改变已保存的配置。「从厂商获取」按厂商支持的方式获取型号，未提供列表接口时保留手动添加。

## 插件分工

目前 [Agent 核心插件](../../src/plugins/agent-core/agentCorePlugin.ts)
提供凭据管理、获取型号和测试连接，[后端连接测试](../../src-tauri/src/agent_model_access.rs#L420) 只支持
Responses。以下是采用 `genai` 后的职责调整。

| 插件                            | 职责                                                                                                                                                      |
|-------------------------------|---------------------------------------------------------------------------------------------------------------------------------------------------------|
| 统一请求插件 `ai-model-request`     | 通过 `configKey` 管理已生效的 `agent.modelSettings`。通过 `aiModelKey` 提供文本生成，通过 `agentModelSettingsKey` 提供配置读取和订阅，通过 `agentModelAccessKey` 提供配置保存、凭据管理、获取型号和测试连接。 |
| 模型配置插件 `agent-model-settings` | 负责设置界面和编辑草稿。调用统一请求插件读取、测试和保存配置，用户点击「保存更改」后才更新生效配置。                                                                                                      |
| 业务插件                          | 只需生成文本时，仅依赖 `aiModelKey`。需要让用户选择模型时，再依赖 `agentModelSettingsKey` 读取可选型号。                                                                                 |
| Agent 核心插件 `agent-core`       | 负责对话上下文、多轮执行和工具调度。每次请求模型都复用统一请求插件的 Rust 客户端。                                                                                                            |

统一请求插件在 `requires` 中声明 `configKey` 和 `tauriInvokeKey`，在 `provides`
中声明上表的三个能力。配置项的注册和读写一起从模型配置插件移入统一请求插件，避免请求默认模型时反过来依赖设置界面。保留已有连接、型号
ID、默认选择和凭据引用。旧连接继续使用已保存的 `responses` 协议。

### Agent 如何调用模型

对照[原 Agent 设计](Lodestory%20AI%20Agent设计.md#核心agent引擎)，保留 Codex
的执行循环，调整其中请求模型的部分。组装 `lodestory-agent-core` 时传入统一的 Rust 模型客户端。Agent 在后端直接调用它，每轮请求无需绕回前端。

普通文本生成和 Agent 共用同一个客户端。Agent
还需要传递对话历史、工具声明和工具结果，并接收文字增量和工具调用请求。客户端负责转换这些数据，并保留厂商要求随下一次请求传回的信息。参见 `genai`
的[对话请求](https://docs.rs/genai/latest/genai/chat/struct.ChatRequest.html)
和[流式事件](https://docs.rs/genai/latest/genai/chat/enum.ChatStreamEvent.html)。

例如，用户要求「查找主角的设定并润色本章」时，Agent 核心请求模型 ➔ 模型提出查询人物的工具调用 ➔ Agent 核心通过工具插件执行查询
➔ 把查询结果交回模型 ➔ 模型生成正文。统一请求插件只负责传递工具声明、调用请求和结果，工具权限与执行仍由 Agent 核心和工具插件管理。

## 验收

1. 用同一段章节润色代码分别调用 OpenAI、DeepSeek、Claude 和 Gemini，验证普通生成、流式输出和取消。切换默认模型后，已发出的请求保持原选择，新请求使用新选择。
2. 配置两个模型 ID 相同、地址和密钥不同的连接，指定其中一个，确认请求只发往所选连接。删除指定型号后再次请求，应返回错误。
3. 用支持工具调用的模型完成一次「查询人物 ➔ 回传结果 ➔ 继续生成」，核对工具调用 ID 和续聊所需的厂商数据。模型不支持所需能力时明确报错。Codex
   与 `genai` 的这条调用链仍需实际联调验证。
