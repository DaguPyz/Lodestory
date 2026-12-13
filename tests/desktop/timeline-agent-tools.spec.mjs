import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

describe("Agent 时间线工具", () => {
  it("在真实会话中执行九个工具并验证批量授权与拒绝删除", async function () {
    this.timeout(90000);
    const parent = await mkdtemp(path.join(tmpdir(), "lodestory-timeline-agent-"));
    const requests = [];
    const results = {};
    let timelineId, eventIds;
    const steps = [
      ["createTimeline", () => ({title: "故乡"})],
      ["updateTimeline", () => ({timelineId, title: "归途"})],
      ["updateTimelineAxis", () => ({timelineId, origin: 100})],
      ["createTimelineEvents", () => ({timelineId, events: [{title: "离家", offset: -2}, {title: "返乡", offset: 3}]})],
      ["updateTimelineEvents", () => ({timelineId, events: [{id: eventIds[1], important: true}]})],
      ["queryTimelines", () => ({keyword: "归途"})],
      ["queryTimelineEvents", () => ({timelineId, important: true})],
      ["deleteTimelineEvents", () => ({timelineId, eventIds: [eventIds[0]]})],
      ["deleteTimeline", () => ({timelineId})],
    ];
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      const data = JSON.parse(body);
      const index = requests.length;
      requests.push(data);
      response.writeHead(200, {"Content-Type": "text/event-stream"});
      const frame = data => response.write("data: " + JSON.stringify(data) + "\n\n");
      const output = [];
      const previous = data.input.find(item => item.type === "function_call_output" && item.call_id === "call_" + (index - 1));
      if (previous) {
        const result = JSON.parse(previous.output);
        results[steps[index - 1][0]] = result;
        timelineId ??= result.value?.timelineId;
        eventIds ??= result.value?.eventIds;
      }
      if (index < steps.length && (!index || results[steps[index - 1][0]]?.ok)) {
        const [name, args] = steps[index];
        output.push({type: "function_call", id: "fc_" + index, call_id: "call_" + index, name, arguments: JSON.stringify(args())});
      } else frame({type: "response.output_text.delta", delta: "操作结束"});
      frame({type: "response.completed", response: {status: "completed", id: "resp_" + index, model: "local", output}});
      response.end();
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
      assert.equal(await browser.execute(p => window.__lodestoryLifecycleTest.openTemporaryProject(p), parent), true);
      const project = await browser.execute(() => window.__lodestoryLifecycleTest.snapshot().session.project);
      await $("button=Agent").waitForClickable({timeout: 10000});
      await $("button=Agent").click();
      await $(".agent-window textarea").setValue("创建时间线、整理事件并检查结果");
      await $("button=发送").click();
      for (const title of ["新建时间线", "修改时间线", "的时间轴", "新增 2 个事件", "修改 1 个事件", "删除 1 个事件", "删除时间线"]) {
        await browser.waitUntil(async () => (await $(".agent-window").getText()).includes(title),
          {timeout: 10000, timeoutMsg: "未看到授权预览 " + title + " " + JSON.stringify(results)});
        if (title === "删除时间线") {
          assert.match(await $(".agent-window").getText(), /1 个事件将从作品中移除/);
          await $("button=拒绝").click();
        } else await $("button=允许本次").click();
      }
      await $(".agent-answer").waitForDisplayed();
      for (const [name] of steps) {
        assert.ok(requests[0].tools.some(tool => tool.name === name), name);
        assert.equal(results[name].ok, name !== "deleteTimeline", name);
      }
      assert.equal(results.queryTimelines.value.timelines[0].eventCount, 2);
      assert.equal(results.queryTimelineEvents.value.events[0].value, 103);
      assert.equal(results.queryTimelineEvents.value.total, 1);
      assert.equal(await browser.execute(() => window.__lodestoryLifecycleTest.closeProject()), true);
      const read = async dir => JSON.parse(await readFile(path.join(project.path, ".lodestory", dir, timelineId + ".json"), "utf8"));
      assert.equal((await read("outline-design/timelines")).title, "归途");
      assert.equal((await read("timeline/axes")).origin, 100);
      assert.deepEqual((await read("timeline/events")).events.map(e => e.title), ["返乡"]);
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
  });
});
