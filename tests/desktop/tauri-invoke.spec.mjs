import assert from "node:assert/strict";

describe("Tauri 调用插件", () => {
  it("通过 TI 读取设置并接收原生层的统一错误", async () => {
    await browser.waitUntil(() => browser.execute(() => !!window.__lodestoryLifecycleTest), {timeout: 30_000});
    const result = await browser.execute(async () => {
      const {invokeBackend} = window.__lodestoryLifecycleTest;
      const snapshot = await invokeBackend("read_app_settings");
      let failure;
      try {
        await invokeBackend("commit_app_settings", {document: {...snapshot.document, schemaVersion: 0}});
      } catch (error) {
        failure = error;
      }
      return {snapshot, failure, after: await invokeBackend("read_app_settings")};
    });
    assert.equal(result.snapshot.document.schemaVersion, 1);
    assert.deepEqual(result.failure, {
      code: "SETTINGS_UNSUPPORTED_VERSION",
      message: "settings.json 的版本不受支持。",
    });
    assert.deepEqual(result.after, result.snapshot);
  });
});
