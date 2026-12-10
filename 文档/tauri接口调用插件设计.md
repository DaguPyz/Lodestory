# Tauri接口调用插件

## 名词定义

- tauri-invoke：Tauri接口调用插件名称（简称TI）

## 功能设定

TI 提供调用 Tauri 后端命令的统一服务。

具体的接口名、参数列表后端tauri程序定义好后由业务逻辑处根据接口文档直接调用，TI不对方法做二次封装。

## 调用规则

1. **调用范围。** 当前项目中，前端所有直接通过 `invoke` 调用 Tauri 后端命令的地方，都统一改为通过 TI 调用。
2. **转发规则。** 命令名和参数以后端 Tauri 定义为准。调用方按定义传入命令名和参数，TI 原样转发。
3. **浏览器环境。** TI 在浏览器环境中直接报错，提示当前环境不支持使用 TI。`localStorage` 的读写由专门的插件负责。
4. **插件约束。** 所有插件都只能通过 TI 调用 Tauri 后端命令，内置插件同样遵守这条规则。

## 数据结构设计

### 公开接口

类型和能力标识定义在 `@lodestory/sdk/tauri-invoke`。TI 通过 `provides` 提供 `tauriInvokeKey`。调用方在 `requires` 声明该能力，激活时通过 `context.get(tauriInvokeKey)` 获取服务。

```ts
import {createServiceKey} from "./ServiceKey.js";

export type TauriInvokeArgs = Record<string, unknown> | number[] | ArrayBuffer | Uint8Array;

export interface TauriInvokeOptions {
  headers: HeadersInit;
}

export interface TauriInvokeService {
  invoke<TResult = unknown>(
    command: string,
    args?: TauriInvokeArgs,
    options?: TauriInvokeOptions,
  ): Promise<TResult>;
}

export const tauriInvokeKey = createServiceKey<TauriInvokeService>("app/tauri-invoke");
```

### 调用过程

| 部分 | 类型约定 |
| --- | --- |
| `command` | 使用后端注册的原命令名，例如 `read_app_settings`。命令名单由后端定义。 |
| `args` | 无参命令可以省略。普通参数用对象，项目文件等二进制调用可以直接传字节。对象中的 Tauri 消息通道实例随参数一同转发。 |
| `options` | 可选的 Tauri 请求选项，目前用于传请求头。 |
| `TResult` | 调用方根据后端定义声明预期返回类型，默认是 `unknown`。这个类型只在 TypeScript 检查时生效，运行时需要校验的数据由调用方检查。 |

在桌面端，TI 将三个实参交给 Tauri 的 `invoke`。成功时返回 Tauri 原值，失败时保留 Tauri 给出的错误。具体命令的参数和返回类型由调用方维护。

```ts
const ti = context.get(tauriInvokeKey);
const snapshot = await ti.invoke<SettingsSnapshot>("read_app_settings");
const commit = await ti.invoke<SettingsCommit>("commit_app_settings", {document});
await ti.invoke<void>("save_project_file_binary", frame);
```

上面的 `SettingsSnapshot` 和 `SettingsCommit` 由配置读写方定义，`frame` 是项目存储生成的 `Uint8Array`。

### 失败约定

在浏览器环境中调用 TI 时，返回的 `Promise` 以 `TauriInvokeUnavailableError` 拒绝，错误消息为「当前环境不支持 Tauri 接口调用。」调用方可以根据稳定的 `code` 判断这类错误。

```ts
export interface TauriInvokeUnavailableError extends Error {
  readonly code: "TAURI_INVOKE_UNAVAILABLE";
}
```

`Promise<TResult>` 只描述成功结果。调用方处理失败时以 `unknown` 接收，再按错误码或具体后端命令的错误约定判断。


### 后端接口统一错误格式

Rust 后端命令失败时，统一通过 `Err(...)` 返回下列结构的错误对象。TI 将错误对象原样转发，调用方在 `catch` 中接收。

```ts
export type TauriCommandError = {
  code: string;
  message: string;
  details?: Record<string, unknown>;
};
```

- **`code` 必填。** 后端按模块定义稳定的错误码，调用方按错误码决定怎样处理。
- **`message` 必填。** 提供可展示的错误提示。前端可以按错误码选择对应文案，缺少对应文案时显示这个值。
- **`details` 可选。** 放置可序列化为 JSON 的补充信息，例如模型接口限流时的 `{httpStatus: 429}`。

以 `read_app_settings` 为例，`settings.json` 格式无效时的错误对象如下。

```json
{
  "code": "SETTINGS_INVALID_FORMAT",
  "message": "settings.json 格式无效。"
}
```
