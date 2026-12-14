import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

export async function withAgentProject(handle, run, prepare) {
  const parent = await mkdtemp(path.join(tmpdir(), "lodestory-tools-"));
  const server = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    await handle(JSON.parse(body), response);
  });
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  let previous;
  try {
    await browser.waitUntil(() => browser.execute(() => !!window.__lodestoryLifecycleTest), {timeout: 30000});
    await browser.execute(() => window.__lodestoryLifecycleTest.focusWindow());
    previous = await browser.execute(port => window.__lodestoryLifecycleTest.replaceAgentModels({
      schemaVersion: 1, defaultModel: {connectionId: "fixture", modelConfigId: "test"},
      connections: [{id: "fixture", name: "本机测试", provider: "custom", protocol: "responses", credentialRef: null,
        baseUrl: "http://127.0.0.1:" + port + "/v1", models: [{id: "test", modelId: "local"}]}],
    }), server.address().port);
    if (prepare) {
      const {project} = await browser.execute(parentPath => window.__lodestoryLifecycleTest.invokeBackend(
        "create_project", {parentPath, name: "工具测试"}), parent);
      await prepare(project);
      assert.equal(await browser.execute(p => window.__lodestoryLifecycleTest.openPreparedProject(p), project), true);
    } else assert.equal(await browser.execute(p => window.__lodestoryLifecycleTest.openTemporaryProject(p), parent), true);
    const project = await browser.execute(() => window.__lodestoryLifecycleTest.snapshot().session.project);
    await $("button=Agent").waitForClickable({timeout: 10000});
    await $("button=Agent").click();
    await run(project);
  } finally {
    try {
      await browser.execute(() => window.__lodestoryLifecycleTest?.closeProject()).catch(() => {});
      if (previous) await browser.execute(value => window.__lodestoryLifecycleTest.replaceAgentModels(value), previous);
    } finally {
      server.closeAllConnections();
      await new Promise(resolve => server.close(resolve));
      await rm(parent, {recursive: true, force: true});
    }
  }
}

export async function runToolConversation({steps, prompt, previews, verify, prepare, beforeSend, beforeClose}) {
  const requests = [];
  const results = {};
  await withAgentProject((data, response) => {
    const index = requests.length;
    requests.push(data);
    response.writeHead(200, {"Content-Type": "text/event-stream"});
    const frame = data => response.write("data: " + JSON.stringify(data) + "\n\n");
    const output = [];
    const previous = data.input.find(item => item.type === "function_call_output" && item.call_id === "call_" + (index - 1));
    if (previous) {
      const result = JSON.parse(previous.output);
      results[steps[index - 1][0]] = result;
    }
    if (index < steps.length && (!index || results[steps[index - 1][0]]?.ok)) {
      const [name, args] = steps[index];
      output.push({type: "function_call", id: "fc_" + index, call_id: "call_" + index, name, arguments: JSON.stringify(args(results))});
    } else frame({type: "response.output_text.delta", delta: "操作结束"});
    frame({type: "response.completed", response: {status: "completed", id: "resp_" + index, model: "local", output}});
    response.end();
  }, async project => {
    await beforeSend?.(project);
    await $(".agent-window textarea").setValue(prompt);
    await $('.agent-controls button[aria-label="发送"]').click();
    for (const [title, reject, message, inspect] of previews) {
      await browser.waitUntil(() => browser.execute(text => document.querySelector(".agent-call > strong")?.textContent.includes(text), title),
        {timeout: 10000, timeoutMsg: "未看到授权预览 " + title + " " + JSON.stringify(results)});
      if (message) assert.match(await $(".agent-window").getText(), message);
      await inspect?.(project);
      await $(reject ? "button=拒绝" : "button=允许本次").click();
    }
    await $(".agent-answer").waitForDisplayed();
    for (const [name] of steps) assert.ok(requests[0].tools.some(tool => tool.name === name), name);
    await beforeClose?.(project, results, requests);
    assert.equal(await browser.execute(() => window.__lodestoryLifecycleTest.closeProject()), true);
    await verify(results, path.join(project.path, ".lodestory"));
  }, prepare);
}
