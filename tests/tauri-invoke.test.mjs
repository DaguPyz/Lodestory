import assert from "node:assert/strict";
import test from "node:test";
import {createMainFixture} from "./helpers/mainStartupFixture.mjs";

test("TI preserves command arguments, options, binary bodies and successful results", async () => {
  const calls = [];
  const response = new ArrayBuffer(3);
  const fixture = createMainFixture({invokeHandler(...args) {
    calls.push(args);
    return response;
  }});
  const ti = fixture.createTauriInvoke();
  const channel = {onmessage() {}};
  const args = {id: "request", result: channel};
  const options = {headers: {"x-test": "value"}};
  const bytes = new Uint8Array([0, 128, 255]);

  assert.strictEqual(await ti.invoke("start_agent_model_test", args, options), response);
  assert.strictEqual(await ti.invoke("save_project_file_binary", bytes), response);
  assert.equal(calls[0][0], "start_agent_model_test");
  assert.strictEqual(calls[0][1], args);
  assert.strictEqual(calls[0][2], options);
  assert.equal(calls[1][0], "save_project_file_binary");
  assert.strictEqual(calls[1][1], bytes);
});

test("TI rejects with the original native command error", async () => {
  const failure = {code: "rate-limit", message: "请求过于频繁。", details: {httpStatus: 429}};
  const fixture = createMainFixture({invokeHandler() {throw failure;}});
  await assert.rejects(fixture.createTauriInvoke().invoke("start_agent_model_test"), error => error === failure);
});

test("TI rejects a browser call without dispatching a native command", async () => {
  const fixture = createMainFixture({tauri: false, invokeHandler() {assert.fail("Unexpected native call");}});
  await assert.rejects(fixture.createTauriInvoke().invoke("read_app_settings"), {
    code: "TAURI_INVOKE_UNAVAILABLE",
    message: "当前环境不支持 Tauri 接口调用。",
  });
  assert.deepEqual(fixture.settingsCalls, []);
});
