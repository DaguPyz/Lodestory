# Codex 移植记录

基准为 [openai/codex e783d554bf5d22ceae0503ac223119072b65203e](https://github.com/openai/codex/tree/e783d554bf5d22ceae0503ac223119072b65203e/codex-rs)。随附上游 LICENSE 和 NOTICE。

- 保留 ext/extension-api/src/tool_policy.rs 的策略和交集逻辑。工具名限默认命名空间，启动时锁定动态函数清单。
- 按 core/src/session/turn.rs 的 run_turn、run_sampling_request 和 core/src/stream_events_utils.rs 移植回合状态转换与请求重试。宿主只接收一个用户输入，待处理输入为工具结果。选择 AfterCompleteResponse 调度，动态工具均走 tools/parallel.rs 的非并行分支。由 Tauri 的取消信号丢弃整个回合 future。
- 按 tools/handlers/dynamic.rs 将调用交给宿主，调用 ID 缓存在回合内。客户端用 genai StreamEnd 保留本回合的签名等厂商数据，历史使用可移植的消息。
- 参考 compact.rs 与 session/turn.rs 实现请求前和回合内压缩。按完整回合及已完成的工具步骤保存进度，原始历史不变。摘要请求不携带工具，超长材料分段合并，服务端明确超限时缩减输入并有限重试。tool_output.rs 只限制模型可见的工具结果。首轮容量估算采用 UTF-8 长度，后续参考服务返回的用量。未引入 Codex CLI、文件工具、沙箱、音频、子代理、远端会话和认证逻辑。
- responses_retry.rs 使用上游 HTTP 有限重试分支。客户端没有传递服务端重试时间，当前使用 250、500 毫秒两次退避，取消通过宿主结束 future。
- tests.rs 从 core/src/compact_tests.rs 适配文本段合并、图片排除及压缩重试用例。使用脚本模型代替 Codex 测试服务器，另测无工具、拒绝执行、调用结果回填、重试去重。用 `cargo test --manifest-path src-tauri/Cargo.toml --workspace` 运行。
