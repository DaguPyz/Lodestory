# Lodestory AI Agent可调用工具

## AI 工具插件

新增独立内置插件 `agent-tools`，统一管理 Agent 可调用的工具。**业务插件决定开放哪些能力，并负责具体实现。**
AI 工具插件负责登记、查询、调用和注销工具。[Agent 核心](Lodestory%20AI%20Agent设计.md#核心agent引擎)负责把工具说明交给模型，并将执行结果送回模型。

例如，写作状态插件已有[字数统计函数](../../src/plugins/writing-status/countDocumentCharacters.ts)。它可以把这个函数注册为
`countCharacters` 工具，模型只需知道工具名称、用途和参数。以后修改字数统计规则，只需要修改写作状态插件。

### 工具容器

`agent-tools` 在内存中维护一个 `Map`，以工具名为键。每个工具包含两部分。

| 部分   | 内容                                                        | 使用方             |
|------|-----------------------------------------------------------|-----------------|
| 工具声明 | `name` 名称、`description` 用途、`parameters` 参数说明（JSON Schema） | Agent 核心将声明交给模型 |
| 工具实现 | `execute` 执行函数，由业务插件提供                                    | AI 工具插件校验调用后执行  |

内置工具的用途和参数说明统一用英文编写，直接提供给模型。面向作者的变更预览单独提供。

AI 工具插件为每次注册生成独立的登记 ID，与工具声明和执行函数一起保存在容器中。工具注销后，即使其他插件注册了同名工具，旧回合也不能调用新的执行函数。

### 公开接口

在 `@lodestory/sdk/agent-tools` 定义 `agentToolsKey` 和以下接口。`agent-tools` 在 `provides` 中声明该能力。
注册工具的业务插件和 `agent-core` 在 `requires` 中声明该能力，通过 `context.get(agentToolsKey)` 获取服务。

| 接口                   | 调用方      | 行为                                               |
|----------------------|----------|--------------------------------------------------|
| `registerTool(tool)` | 业务插件     | 校验工具声明和执行函数，拒绝重复名称，返回可异步注销本次登记的函数。               |
| `listTools(scope)`   | Agent 核心 | 返回当前会话可用的工具声明和登记 ID。只返回列表副本，不暴露容器和执行函数。          |
| `invokeTool(call)`   | Agent 核心 | 按工具名和登记 ID 查找工具，校验调用范围和参数，执行对应回调，返回结果或可回传给模型的错误。 |

需要限制使用场景的工具，可在注册时提供 `isAvailable(scope)`。例如，查询人物的工具仅在当前项目的人物数据已加载时可用。
`listTools` 和 `invokeTool` 都要检查可用性。项目会话和 Agent 会话信息由 Agent 核心提供，模型只能指定工具名和业务参数。

### 文稿正文

[文稿插件](../../src/plugins/documents/agentActions.ts)提供四个工具。读取无需授权，修改按次确认。只处理当前作品中的 TXT 正文。

| 工具 | 用途 |
|---|---|
| `readDocument` | 默认读取当前文稿。可传 `path` 指定相对路径，或用 `chapter` 匹配唯一章节名。支持当前选区、指定范围和精确查找。 |
| `insertDocumentText` | 在 `start` 处插入 `text`。传入文稿总长度 `total` 即可追加。 |
| `replaceDocumentText` | 将一处 `original` 原文替换为 `text`。 |
| `deleteDocumentText` | 删除一处 `original` 原文。即使删除全部正文，也保留文稿文件。 |

例如「润色第三章第一段」➔ 读取第三章 ➔ 核对原文 ➔ 展示路径、行号与修改前后对照 ➔ 作者允许 ➔ 编辑器局部替换并保存。

- 读取已打开的文稿时，先同步编辑器最新输入。未打开的文稿只临时读取，获准修改时才打开。章节名有多个匹配时需要指定路径。
- 位置采用从零开始的 UTF-16 偏移量，包含文件头，`end` 指向范围之后。长文按 `nextStart` 续读至 `rangeEnd`，分页保留完整字符和换行。可用 `find` 定位原文，或传入 `selection: true` 读取当前选区。
- 修改必须带上读取结果的 `path` 和 `revision`。重复原文需指定 `start`。确认后再次核对整篇内容及已打开的文稿实例，发生变化时终止本次修改。每次修改独立撤销和重做。保存失败时保留草稿并提示重试保存。

### 资产和时间线

[资产管理插件](../../src/plugins/asset-management/README.md#agent-资产工具)登记 11 个工具，管理资产模板、模板字段和对象。模板查询同时返回字段定义，模型可以据此填写属性。对象列表默认返回稳定 ID、名称和模板 ID。按对象 ID 查询或指定 `details: true` 时返回完整属性。

例如作者要求“把年龄超过 30 岁、属于天剑宗的人物加入归途事件”，模型先调用 `queryAssets` 查找天剑宗，再按关联对象和年龄筛选人物，最后用 [时间线工具](../../src/plugins/timeline/README.md#agent-工具) 查出事件并提交关联变更。时间线插件保留原有关联时需要传入合并后的完整 ID 列表。写入前由作者确认。

### 业务插件注册示例

以下示例在[写作状态插件](../../src/plugins/writing-status/writingStatusPlugin.tsx)中注册字数统计工具。它只处理传入的文字，无需打开文件。

```ts
import type {PluginContext} from "@lodestory/sdk";
import {agentToolsKey} from "@lodestory/sdk/agent-tools";
import {countDocumentCharacters} from "./countDocumentCharacters";

function registerCharacterCount(context: PluginContext) {
    const tools = context.get(agentToolsKey);
    return context.track(tools.registerTool({
        name: "countCharacters",
        description: "Count characters in the supplied text, including punctuation and excluding whitespace.",
        parameters: {
            type: "object",
            properties: {text: {type: "string", description: "The passage to measure."}},
            required: ["text"],
            additionalProperties: false,
        },
        async execute({text}) {
            if (typeof text !== "string") throw new Error("请提供需要统计的正文。");
            return {count: countDocumentCharacters(text)};
        },
    }));
}
```

业务插件在 `activate(context)` 中调用 `registerCharacterCount(context)` 并保留返回的注销函数。
返回值采用 SDK 的 [`PluginAsyncContribution`](../../packages/sdk/src/Plugin.ts)，通过 `context.track` 交给内核在停用时撤回。
若激活中途失败，业务插件在 `deactivate()` 中调用并等待该函数完成。重复注销同一次登记应当安全。

### Agent 如何调用工具

以用户要求「统计字数，并给出精简建议」为例。

1. **获取列表**。回合开始时，Agent 核心将当前项目会话和 Agent 会话作为 `scope` 传给 `listTools`，保留本回合的工具名与登记
   ID 的对应关系，只把声明交给模型。
2. **模型选择工具**。模型请求调用 `countCharacters`，传入 `{"text":"春风 又绿。"}`。Rust 后端将工具名、参数和调用 ID
   发给前端 `agent-core`。
3. **执行工具**。Agent 核心确认工具在本回合的列表中，补上登记 ID、会话信息、回合 ID
   和取消信号，连同模型的请求交给 `invokeTool`。AI
   工具插件再次核对登记是否有效、当前是否允许调用、参数是否符合声明，再调用业务插件的 `execute(args, context)`。
4. **返回结果**。写作状态插件返回 `{"count":5}` ➔ AI 工具插件将结果交给 Agent 核心 ➔ Agent 核心按原调用 ID 把结果送回模型
   ➔ 模型继续给出精简建议。

登记 ID 标识哪一次注册，调用 ID 标识模型发起的哪一次工具调用。模型请求重试时，Agent 核心按回合 ID 和调用 ID
复用已完成的结果，避免重复执行。同一任务中，模型更换调用 ID 但提交相同工具和参数的成功写入时，核心提示先查询现有数据。重复发送相同输入和引用时，也会核对当前会话最近连续失败回合中已成功的写入。
工具已注销、调用被拒绝或参数不合法时，AI 工具插件不执行回调，返回具体原因。业务插件负责校验业务权限并响应取消信号。
回调执行失败时，AI 工具插件将错误整理为可回传的说明，由 Agent 核心交给模型继续处理。回合已取消时停止回传。

### 注销与验收

注销时，AI 工具插件先从列表移除该工具并停止接受新调用，再通知执行中的回调取消，等回调退出后完成注销。业务插件随后释放资源。
本期只开放获准的业务工具，暂不注册文件操作、通用命令或脚本执行工具。

1. 注册字数统计工具，确认模型只能看到声明，传入示例正文后得到 5 字。缺少 `text` 时，确认回调没有执行。
2. 同名工具重复注册应失败，原工具仍可调用。注销后再注册同名工具，旧回合不能调用新实现，新回合可以正常调用。
3. 工具执行中停用其所属插件，确认调用收到取消信号，回调退出后插件才释放资源。其他插件注册的工具仍可用。
