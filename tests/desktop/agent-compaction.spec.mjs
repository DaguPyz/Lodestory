import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import path from "node:path";
import {withAgentProject} from "./toolConversation.mjs";

describe("Agent 回合内压缩", () => {
  it("在写入后收到模型超限错误，展示压缩状态并继续任务，重开会话后保留原文", async function () {
    this.timeout(90000);
    const requests = [];
    const summary = "已创建炼药师模板，继续后续任务。";
    let release;
    const gate = new Promise(resolve => {release = resolve;});
    await withAgentProject(async (data, response) => {
      const n = requests.push(data);
      if (n === 2) {
        response.writeHead(400, {"Content-Type": "application/json"});
        response.end(JSON.stringify({error: {code: "context_length_exceeded", message: "maximum context length exceeded"}}));
        return;
      }
      response.writeHead(200, {"Content-Type": "text/event-stream"});
      const frame = data => response.write("data: " + JSON.stringify(data) + "\n\n");
      const output = [];
      if (n === 1 || n === 4) {
        output.push({type: "function_call", id: "fc_" + n, call_id: "call_" + n, name: "createAssetTemplate",
          arguments: JSON.stringify({name: "炼药师"})});
      } else {
        if (n === 3) await gate;
        frame({type: "response.output_text.delta", delta: n === 3 ? summary : n === 5 ? "任务已完成" : "继续创作"});
      }
      frame({type: "response.completed", response: {status: "completed", id: "r_" + n, model: "local", output}});
      response.end();
    }, async project => {
      const send = async text => {
        await $(".agent-window textarea").setValue(text);
        await $('.agent-controls button[aria-label="发送"]').click();
      };
      const wait = text => browser.waitUntil(() => browser.execute(value =>
        document.querySelector(".agent-window")?.textContent.includes(value), text),
        {timeout: 15000, timeoutMsg: "未看到 " + text});
      await send("创建炼药师模板");
      await $("button=允许本次").waitForClickable({timeout: 12000});
      assert.equal(await $('.agent-turn [role="status"]').getText(), "等待确认");
      assert.equal(await $(".agent-turn .agent-loading").isExisting(), false);
      await $("button=允许本次").click();
      try {
        await wait("正在压缩上下文");
        const motion = await browser.execute(() => {
          const label = document.querySelector('.agent-turn [role="status"] .agent-loading');
          const root = document.documentElement;
          const previous = root.dataset.uiMotion;
          const animated = () => label.getAnimations().some(a => a.playState === "running");
          const enabled = previous !== "reduce" && matchMedia("(prefers-reduced-motion: no-preference) and (forced-colors: none)").matches;
          const running = animated();
          const [sweep] = label.getAnimations();
          const timing = sweep?.effect.getTiming();
          const positions = sweep && [0, 510, 1010, 2990, 3510].map(ms => {
            sweep.currentTime = ms;
            return getComputedStyle(label).backgroundPositionX;
          });
          try {
            root.dataset.uiMotion = "reduce";
            return {enabled, running, reduced: animated(), color: getComputedStyle(label).color,
              duration: timing?.duration, delay: timing?.delay, positions};
          } finally {
            if (previous === undefined) delete root.dataset.uiMotion;
            else root.dataset.uiMotion = previous;
          }
        });
        assert.equal(motion.running, motion.enabled);
        if (motion.enabled) {
          assert.equal(motion.duration, 3000);
          assert.equal(motion.delay, 0);
          assert.deepEqual(motion.positions, ["-100%", "75%", "250%", "250%", "75%"]);
        }
        assert.equal(motion.reduced, false);
        assert.notEqual(motion.color, "rgba(0, 0, 0, 0)");
        assert.equal(requests.length, 3);
        assert.ok(!requests[2].tools?.length);
        assert.match(JSON.stringify(requests[2].input), /call_1/);
      } finally {
        release();
      }
      await wait("任务已完成");
      await $(".agent-turn .agent-loading").waitForExist({reverse: true});
      assert.ok(!(await $(".agent-window").getText()).includes("正在压缩上下文"));
      assert.match(JSON.stringify(requests[3].input), /已创建炼药师模板/);
      assert.match(JSON.stringify(requests[4].input), /未重复写入/);
      assert.equal(await browser.execute(() => window.__lodestoryLifecycleTest.closeProject()), true);
      const read = async file => JSON.parse(await readFile(path.join(project.path, ".lodestory", file), "utf8"));
      const {selected} = await read("agent/index.json");
      const dir = "agent/sessions/" + selected + "/";
      assert.deepEqual(await read(dir + "summary.json"), {through: 0, afterCallId: "call_1", text: summary});
      const turn = await read(dir + "turns/001.json");
      assert.equal(turn.messages[0].result.ok, true);
      assert.equal(turn.messages.at(-1).text, "任务已完成");
      assert.equal((await read("assets/templates.json")).length, 1);
      assert.equal(await browser.execute(p => window.__lodestoryLifecycleTest.openPreparedProject(p), project), true);
      await $("button=Agent").click();
      await wait("任务已完成");
      await send("接着写");
      await wait("继续创作");
      assert.equal(requests.length, 6);
      const context = JSON.stringify(requests[5].input);
      assert.ok(context.includes(summary) && context.includes("任务已完成"));
      assert.ok(!context.includes("call_1") && context.includes("call_4"));
    });
  });
});
