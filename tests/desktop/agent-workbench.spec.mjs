import assert from "node:assert/strict";
import {createServer} from "node:http";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

describe("Agent 工作台", () => {
  it("用临时作品完成一次流式工具回合并恢复记录", async function () {
    this.timeout(90000);
    const requests = [];
    let startStreaming;
    const thinking = new Promise(resolve => {startStreaming = resolve;});
    const wideTable = "尚未完成\n\n| 一 | 二 | 三 | 四 | 五 | 六 | 七 | 八 |\n" +
      "|---|---|---|---|---|---|---|---|\n| 甲 | 乙 | 丙 | 丁 | 戊 | 己 | 庚 | 辛 |";
    const server = createServer(async (request, response) => {
      let body = "";
      for await (const chunk of request) body += chunk;
      requests.push(JSON.parse(body));
      response.writeHead(200, {"Content-Type": "text/event-stream"});
      const frame = data => response.write("data: " + JSON.stringify(data) + "\n\n");
      const output = [];
      if (requests.length === 3) {
        await thinking;
        frame({type: "response.output_text.delta", delta: wideTable});
        return; // Hold the SSE connection until the project closes.
      }
      if (requests.length === 1) {
        output.push({type: "function_call", id: "fc_1", name: "countCharacters", call_id: "call_count",
          arguments: JSON.stringify({text: "春风 又绿。"})});
      } else {
        frame({type: "response.output_text.delta", delta: "共 "});
        frame({type: "response.output_text.delta", delta: "**5** 字。\n\n| 想写的感觉 | 成语 | 用法 |\n|---|:--"});
        frame({type: "response.output_text.delta", delta: "-:|---|\n| 场面宏伟壮阔 | **气势磅礴** | 常用于山河、阵势和建筑。 |\n"});
        frame({type: "response.output_text.delta", delta: "| 声音巨大 | **震天动地** | 适合写雷鸣、战鼓和呐喊。 |\n\n把~~声势很大~~换成更具体的描写。"});
      }
      frame({type: "response.completed", response: {status: "completed", id: "resp_" + requests.length, model: "local", output,
        usage: {input_tokens: 24500, output_tokens: 76, total_tokens: 24576}}});
      response.end();
    });
    const parent = await mkdtemp(path.join(tmpdir(), "lodestory-agent-"));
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
      const open = async () => {
        await $("button=Agent").waitForClickable({timeout: 10000});
        await $("button=Agent").click();
        await $(".agent-window").waitForDisplayed();
      };
      await open();
      const project = await browser.execute(() => window.__lodestoryLifecycleTest.snapshot().session.project);
      const send = () => $('.agent-controls button[aria-label="发送"]');
      const meter = () => $('.agent-controls [role="meter"]');
      assert.equal(await send().isEnabled(), false);
      assert.equal(await send().$("svg.icon").isDisplayed(), true);
      assert.equal(await meter().isExisting(), false);
      await $(".agent-window textarea").setValue("统计春风 又绿。");
      await send().click();
      try {
        await $(".agent-answer strong").waitForDisplayed({timeout: 15000});
      } catch (err) {
        throw new Error(JSON.stringify({window: await $(".agent-window").getText(), requests, error: err.message}));
      }
      assert.equal(await $(".agent-answer strong").getText(), "5");
      await $(".agent-answer del").waitForDisplayed();
      assert.equal(await $(".agent-answer del").getText(), "声势很大");
      assert.equal(await $(".agent-answer tbody td strong").getText(), "气势磅礴");
      assert.equal((await $$(".agent-answer tbody tr")).length, 2);
      assert.equal(requests.length, 2);
      assert.ok(requests[0].tools.some(t => t.name === "countCharacters"));
      assert.equal(requests[0].tools.some(t => t.name === "shell"), false);
      const result = requests[1].input.find(item => item.type === "function_call_output");
      assert.equal(result.call_id, "call_count");
      assert.equal(JSON.parse(result.output).value.count, 5);
      await meter().waitForDisplayed();
      await $(".agent-turn .agent-loading").waitForExist({reverse: true});
      assert.equal(await meter().getText(), "75%");
      assert.equal(await meter().getAttribute("aria-valuenow"), "75");
      assert.equal(await meter().$("circle[stroke-dasharray]").getAttribute("stroke-dasharray"), "75 100");
      assert.equal(await meter().$("svg rect").isExisting(), false);
      assert.ok((await meter().$("svg").getSize()).width < 24);
      assert.equal(await send().isEnabled(), false);
      const replyActions = await browser.execute(() => Array.from(
        document.querySelectorAll(".agent-answer .agent-row button"),
        button => ({
          label: button.getAttribute("aria-label"), title: button.title,
          iconOnly: !!button.querySelector("svg.icon") && !button.textContent.trim(),
        }),
      ));
      assert.deepEqual(replyActions.map(action => action.label), ["复制", "保存为作品记忆", "重新生成"]);
      assert.ok(replyActions.every(action => action.iconOnly && action.title === action.label));
      await $('.agent-answer button[aria-label="保存为作品记忆"]').click();
      const memory = await $(".ui-dialog textarea");
      await memory.waitForDisplayed();
      assert.ok((await memory.getValue()).includes("共 **5** 字。"));
      await $(".ui-dialog").$("button=取消").click();
      await $(".ui-dialog-backdrop").waitForExist({reverse: true});
      assert.equal(await browser.execute(() => window.__lodestoryLifecycleTest.closeProject()), true);
      const agent = path.join(project.path, ".lodestory", "agent");
      const index = JSON.parse(await readFile(path.join(agent, "index.json"), "utf8"));
      const turn = JSON.parse(await readFile(path.join(agent, "sessions", index.selected, "turns", "001.json"), "utf8"));
      assert.equal(turn.status, "completed");
      assert.equal(turn.messages[0].result.value.count, 5);
      assert.ok(turn.messages[1].text.includes("~~声势很大~~"));
      assert.equal(await browser.execute(p => window.__lodestoryLifecycleTest.openPreparedProject(p), project), true);
      await open();
      await $(".agent-answer table").waitForDisplayed();
      assert.equal(await meter().getText(), "75%");
      assert.equal(await $(".agent-answer del").getText(), "声势很大");
      assert.equal(requests.length, 2);
      const bounds = selector => browser.execute(selector => {
        const {x, y, width, height} = document.querySelector(selector).getBoundingClientRect();
        return {x, y, width, height};
      }, selector);
      const drag = async (selector, dx) => {
        const rect = await bounds(selector);
        const x = Math.round(rect.x + rect.width / 2);
        const y = Math.round(rect.y + rect.height / 2);
        const pointer = {type: "pointer", id: "agent", parameters: {pointerType: "mouse"}};
        await browser.performActions([{...pointer, actions: [
          {type: "pointerMove", origin: "viewport", duration: 0, x, y}, {type: "pointerDown", button: 0},
          {type: "pointerMove", origin: "viewport", duration: 200, x: x + dx, y}, {type: "pointerUp", button: 0},
        ]}]);
      };
      const before = await bounds(".agent-window");
      await drag(".agent-window > header strong", -Math.round(before.x) + 22);
      await browser.waitUntil(async () => (await bounds(".agent-window")).x < 60);
      await drag('.agent-edge[data-edge="e"]', 44);
      await browser.waitUntil(async () => (await bounds(".agent-window")).width > before.width);
      const resized = await bounds(".agent-window");
      await $('button[aria-label="最小化"]').click();
      await open();
      assert.deepEqual(await bounds(".agent-window"), resized);
      const longQuestion = "再写一句描写春天的句子，写出春风吹过江面时两岸的变化，让读者从景色里感受到人物归乡的喜悦。";
      await $(".agent-window textarea").setValue(longQuestion);
      await $('button[aria-label="新建会话"]').click();
      await browser.waitUntil(async () => (await $(".agent-window textarea").getValue()) === "");
      await $('button[aria-label="会话列表"]').click();
      await (await $(".agent-scroll")).$("button*=统计春风").click();
      await browser.waitUntil(async () => (await $(".agent-window textarea").getValue()) === longQuestion);
      const sendButton = await browser.execute(() => {
        const button = document.querySelector('.agent-controls button[aria-label="发送"]');
        const {width, height} = button.getBoundingClientRect();
        return {square: width === height, radius: getComputedStyle(button).borderRadius};
      });
      assert.deepEqual(sendButton, {square: true, radius: "50%"});
      if (process.env.LODESTORY_UI_SHOT) await browser.saveScreenshot(process.env.LODESTORY_UI_SHOT);
      await send().click();
      await $('.agent-controls button[aria-label="停止生成"] svg.icon').waitForDisplayed();
      const loading = '.agent-turn:last-child [role="status"] .agent-loading';
      try {
        await $(loading).waitForDisplayed();
        assert.equal(await $(loading).getText(), "思考中");
        const delay = await browser.execute(selector =>
          document.querySelector(selector).getAnimations()[0]?.effect.getTiming().delay ?? null, loading);
        if (delay !== null) assert.equal(delay, 600);
      } finally {
        startStreaming();
      }
      await browser.waitUntil(() => browser.execute(() => {
        const scroll = document.querySelector(".agent-window .agent-scroll");
        const table = scroll.querySelector(".agent-turn:last-child .agent-markdown-table");
        return table && table.scrollWidth > table.clientWidth && scroll.scrollWidth <= scroll.clientWidth;
      }), {timeout: 10000, timeoutMsg: "宽表格应在表格内滚动，不应撑宽会话。"});
      assert.equal(await $(loading).getText(), "生成中");
      const turnBox = await bounds(".agent-turn:last-child");
      const shortBox = await bounds(".agent-question");
      const longBox = await bounds(".agent-turn:last-child .agent-question");
      assert.ok(shortBox.width < longBox.width, "短消息气泡应随内容收窄");
      assert.ok(longBox.width < turnBox.width && longBox.height > shortBox.height, "长消息应限宽换行");
      for (const box of [shortBox, longBox]) {
        assert.ok(Math.abs(box.x + box.width - turnBox.x - turnBox.width) < 1, "用户消息应靠右对齐");
      }
      assert.equal(await browser.execute(() => window.__lodestoryLifecycleTest.closeProject()), true);
      const stopped = JSON.parse(await readFile(path.join(agent, "sessions", index.selected, "turns", "002.json"), "utf8"));
      assert.equal(stopped.status, "cancelled");
      assert.equal(stopped.messages[0].text, wideTable);
      assert.equal(requests.length, 3);
    } finally {
      // The desktop runner shares temporary application settings between spec files.
      try {
        if (previous) await browser.execute(value => window.__lodestoryLifecycleTest.replaceAgentModels(value), previous);
      } finally {
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(parent, {recursive: true, force: true});
      }
    }
  });
});
