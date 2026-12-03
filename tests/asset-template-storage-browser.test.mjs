import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {spawn} from "node:child_process";
import {tmpdir} from "node:os";
import path from "node:path";
import test from "node:test";
import {setTimeout as delay} from "node:timers/promises";
import {createServer} from "vite";

function browserPath() {
  return process.env.LODESTORY_CHROME_PATH ?? process.env.CHROME_EXECUTABLE_PATH
    ?? process.env.CHROME_PATH ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
}

async function waitFor(action, message, timeoutMs = 20000) {
  const until = Date.now() + timeoutMs;
  let error;
  while (Date.now() < until) {
    try {
      const value = await action();
      if (value) return value;
    } catch (cause) { error = cause; }
    await new Promise(resolve => setTimeout(resolve, 40));
  }
  throw error ?? new Error(message);
}

function sendCdpCommand(socket, pending, method, params = {}, sessionId) {
  const id = pending.nextId++;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pending.commands.delete(id);
      reject(new Error(`CDP command '${method}' timed out.`));
    }, 10000);
    pending.commands.set(id, {resolve, reject, timer});
    socket.send(JSON.stringify({id, method, params, ...(sessionId ? {sessionId} : {})}));
  });
}

async function withProjectPage(t, scenario, action) {
  const executablePath = browserPath();
  if (!existsSync(executablePath)) {
    if (process.env.LODESTORY_CHROME_PATH || process.env.CHROME_EXECUTABLE_PATH || process.env.CHROME_PATH) {
      throw new Error(`Configured Chrome executable does not exist: ${executablePath}`);
    }
    t.skip(`Chrome is not installed at ${executablePath}; browser-level template-storage checks were not run.`);
    return;
  }

  const profile = await mkdtemp(path.join(tmpdir(), "lodestory-template-storage-"));
  let chrome;
  let socket;
  let server;
  try {
    chrome = spawn(executablePath, ["--headless=new", "--disable-gpu", "--no-first-run",
      "--no-default-browser-check", "--remote-debugging-port=0", "--remote-allow-origins=*",
      `--user-data-dir=${profile}`, "about:blank"], {stdio: "ignore"});
    let launchError;
    chrome.on("error", error => { launchError = error; });
    const activePortFile = path.join(profile, "DevToolsActivePort");
    const browserWs = await waitFor(async () => {
      if (launchError) throw launchError;
      if (chrome.exitCode !== null) throw new Error(`Chrome exited before startup (code ${chrome.exitCode}).`);
      const lines = (await readFile(activePortFile, "utf8")).trim().split("\n");
      return lines[0] && lines[1] ? `ws://127.0.0.1:${lines[0]}${lines[1]}` : null;
    }, "Chrome did not open its local debugging endpoint.");
    socket = new WebSocket(browserWs);
    await new Promise((resolve, reject) => {
      socket.addEventListener("open", resolve, {once: true});
      socket.addEventListener("error", reject, {once: true});
    });

    const pending = {nextId: 1, commands: new Map()};
    const pageErrors = [];
    socket.addEventListener("message", event => {
      const message = JSON.parse(event.data);
      if (!message.id) {
        if (message.method === "Runtime.exceptionThrown") pageErrors.push(message.params.exceptionDetails.text);
        return;
      }
      const command = pending.commands.get(message.id);
      if (!command) return;
      pending.commands.delete(message.id);
      clearTimeout(command.timer);
      if (message.error) command.reject(new Error(message.error.message));
      else command.resolve(message.result);
    });

    server = await createServer({
      cacheDir: path.join(profile, "vite-cache"),
      server: {host: "127.0.0.1", port: 0, strictPort: false, hmr: false},
      logLevel: "error",
    });
    await server.listen();
    const address = server.httpServer.address();
    assert.ok(address && typeof address !== "string");
    const target = await sendCdpCommand(socket, pending, "Target.createTarget", {url: "about:blank"});
    const attachment = await sendCdpCommand(socket, pending, "Target.attachToTarget", {targetId: target.targetId, flatten: true});
    const sessionId = attachment.sessionId;
    const send = (method, params = {}) => sendCdpCommand(socket, pending, method, params, sessionId);
    await send("Page.enable");
    await send("Runtime.enable");
    await send("Emulation.setDeviceMetricsOverride", {width: 1440, height: 900, deviceScaleFactor: 1, mobile: false});
    await send("Page.navigate", {url: `http://127.0.0.1:${address.port}/tests/fixtures/project-index.html?scenario=${scenario}`});

    const evaluate = async expression => {
      const result = await send("Runtime.evaluate", {expression, returnByValue: true, awaitPromise: true});
      if (result.exceptionDetails) throw new Error(result.exceptionDetails.text);
      return result.result.value;
    };
    await waitFor(() => evaluate(`document.readyState === "complete" && Boolean(document.querySelector('button[aria-label="打开项目 测试故事"]'))`),
      "The project fixture did not finish loading.");
    await action({send, evaluate, pageErrors});
  } finally {
    socket?.close();
    if (chrome && chrome.exitCode === null) {
      const exited = new Promise(resolve => {
        if (chrome.exitCode !== null) resolve();
        else chrome.once("exit", resolve);
      });
      chrome.kill("SIGTERM");
      await exited;
    }
    await server?.close();
    await rm(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 100});
  }
}

async function clickButton(evaluate, name) {
  const selector = JSON.stringify(name);
  await waitFor(() => evaluate(`(() => {
    const button = [...document.querySelectorAll("button:enabled")].find(item => item.getAttribute("aria-label") === ${selector}
      && !item.closest("[hidden], [inert]") && item.getClientRects().length > 0);
    if (!button) return false;
    button.click();
    return true;
  })()`), `Button '${name}' should be present and clickable.`);
}

async function pointOnTemplate(evaluate, name, height = 0.5) {
  const label = JSON.stringify(name);
  return waitFor(() => evaluate(`(() => {
    const button = [...document.querySelectorAll(".asset-type-list button:enabled")]
      .find(item => item.querySelector('.asset-type-name')?.textContent === ${label});
    if (!button) return null;
    const rect = button.getBoundingClientRect();
    const x = rect.left + rect.width / 2, y = rect.top + rect.height * ${height};
    return button.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
  })()`), `The template '${name}' did not become available for pointer input.`);
}

async function openObjectContextMenu(send, evaluate, selector) {
  const point = await waitFor(() => evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(selector)});
    if (!button || button.disabled) return null;
    const rect = button.getBoundingClientRect();
    return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
  })()`), `The object '${selector}' did not appear.`);
  await send("Input.dispatchMouseEvent", {...point, type: "mousePressed", button: "right", clickCount: 1});
  await send("Input.dispatchMouseEvent", {...point, type: "mouseReleased", button: "right", clickCount: 1});
  const edit = `[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === "编辑对象")`;
  await waitFor(() => evaluate(`Boolean(${edit})`), "The object menu did not offer Edit.");
  return edit;
}

test("template rows and cards open the clicked object for editing", async t => {
  await withProjectPage(t, "asset-template-workspace", async ({send, evaluate, pageErrors}) => {
    await clickButton(evaluate, "打开项目 测试故事");
    await waitFor(() => evaluate(`Boolean(document.querySelector('.layout-activitybar button[aria-label="资产管理"]'))`),
      "Asset management navigation did not appear.");
    await clickButton(evaluate, "资产管理");
    const people = `document.querySelector('.asset-type-list button:enabled[aria-label^="人物"]')`;
    await waitFor(() => evaluate(`Boolean(${people})`), "The people template did not load.");
    await evaluate(`${people}.click()`);

    const peopleTab = '.workbench-tab-select[title="人物列表"]';
    const recordButton = '.asset-object-table button[aria-label="查看对象“林舟”"]';
    await waitFor(() => evaluate(`document.querySelector('${peopleTab}')?.getAttribute("aria-current") === "page"`),
      "The people list did not open its tab.");
    await evaluate(`document.querySelector('${recordButton}').click()`);
    const returnButton = ".asset-record-editor .asset-editor-back button";
    await waitFor(() => evaluate(`Boolean(document.querySelector("${returnButton}:enabled"))`),
      "The object did not offer an enabled return button.");
    await evaluate(`document.querySelector("${returnButton}").click()`);
    await waitFor(() => evaluate(`document.querySelector('${peopleTab}')?.getAttribute("aria-current") === "page"`),
      "Returning to the list did not activate its tab.");
    assert.equal(await evaluate(`document.querySelectorAll('${peopleTab}').length`), 1);

    const openEditor = async (selector, name) => {
      const edit = await openObjectContextMenu(send, evaluate, selector);
      assert.deepEqual(await evaluate(`[...(${edit}).closest('[role="menu"]').querySelectorAll('[role="menuitem"]')]
        .filter(item => item.querySelector('.context-menu-icon svg[aria-hidden="true"]'))
        .map(item => item.textContent.trim())`), ["新建对象", "模板设置", "编辑对象", "查看关系网", "删除对象"]);
      await evaluate(`${edit}.click()`);
      await waitFor(() => evaluate(`document.querySelector('.asset-record-form input[aria-label="对象名称"]')?.value === ${JSON.stringify(name)}`),
        "The form did not load the right-clicked object.");
    };

    await openEditor('.asset-object-table button[aria-label="查看对象“林舟”"]', "林舟");
    await evaluate(`[...document.querySelectorAll('.asset-record-form-actions button')].find(button => button.textContent === "取消").click()`);
    await waitFor(() => evaluate(`Boolean(document.querySelector(".asset-object-table"))`), "Cancel did not return to the table.");

    await clickButton(evaluate, "卡片视图");
    await openEditor('.asset-object-card button[aria-label="查看对象“沈青萝”"]', "沈青萝");
    await evaluate(`(() => {
      const input = document.querySelector('.asset-record-form input[aria-label="对象名称"]');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "沈青萝（已编辑）");
      input.dispatchEvent(new Event("input", {bubbles: true}));
    })()`);
    await evaluate(`document.querySelector('.asset-record-form-actions button[type="submit"]').click()`);
    await waitFor(() => evaluate(`Boolean(document.querySelector('.asset-object-card button[aria-label="查看对象“沈青萝（已编辑）”"]'))`),
      "Saving did not return to the cards with the edited object.");
    assert.deepEqual(pageErrors, []);
  });
});

test("asset relation panel searches both dropdowns, preserves drafts, and edits relations from either object", async t => {
  await withProjectPage(t, "asset-template-workspace-relation-once", async ({send, evaluate, pageErrors}) => {
    const panel = ".asset-relations-panel";
    const path = ".lodestory/asset-relations/relations.json";
    const savedRelations = `window.__projectFixture.readJson(${JSON.stringify(path)})?.relations ?? []`;
    const label = `${panel} .asset-relations-fields input`;
    const searchPopup = ".ui-select-popup--searchable[data-open]";
    const tagsPopup = ".asset-relations-tags-popup";
    const tags = `${tagsPopup} input`;
    const objectSave = ".asset-record-form-actions button[type=submit]";

    const clickText = async (selector, title) => {
      const item = `[...document.querySelectorAll(${JSON.stringify(selector)})].find(node => node.textContent.trim() === ${JSON.stringify(title)} && !node.disabled)`;
      await waitFor(() => evaluate(`Boolean(${item})`), `Missing action: ${title}`);
      await evaluate(`${item}.click()`);
    };
    const typeIn = (selector, value) => evaluate(`(() => {
      const input = document.querySelector(${JSON.stringify(selector)});
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, ${JSON.stringify(value)});
      input.dispatchEvent(new Event("input", {bubbles: true}));
    })()`);
    const dropdown = position => `${panel} .asset-relations-fields > :nth-child(${position}) button[role=combobox]`;
    const pressKey = async (key, windowsVirtualKeyCode) => {
      const event = {key, code: key, windowsVirtualKeyCode};
      await send("Input.dispatchKeyEvent", {type: "keyDown", ...event, ...(key === "Enter" ? {text: "\r"} : {})});
      await send("Input.dispatchKeyEvent", {type: "keyUp", ...event});
    };
    const openDropdown = async (position, searchLabel) => {
      const selector = dropdown(position);
      const point = await evaluate(`(() => {
        const button = document.querySelector(${JSON.stringify(selector)});
        const rect = button.getBoundingClientRect();
        return {x: rect.x + rect.width / 2, y: rect.y + rect.height / 2};
      })()`);
      await send("Input.dispatchMouseEvent", {...point, type: "mousePressed", button: "left", clickCount: 1});
      await send("Input.dispatchMouseEvent", {...point, type: "mouseReleased", button: "left", clickCount: 1});
      await waitFor(() => evaluate(`document.activeElement.matches('${searchPopup} input[aria-label="${searchLabel}"]')`),
        `Search input '${searchLabel}' did not receive focus.`, 2500);
    };
    const results = () => evaluate(`Array.from(document.querySelectorAll('${searchPopup} [role=option]'), option => option.textContent.trim())`);
    const search = text => send("Input.insertText", {text});
    const openEditor = async (category, name) => {
      const categorySelector = `.asset-type-list button[aria-label^="${category}"]`;
      await waitFor(() => evaluate(`Boolean(document.querySelector('${categorySelector}'))`), `Missing category: ${category}`);
      await evaluate(`document.querySelector('${categorySelector}').click()`);
      const edit = await openObjectContextMenu(send, evaluate, `.asset-object-table button[aria-label="查看对象“${name}”"]`);
      await evaluate(`${edit}.click()`);
      await waitFor(() => evaluate(`Boolean(document.querySelector('${label}'))`), "The relation panel did not mount.");
    };
    const row = () => evaluate(`[...document.querySelectorAll('${panel} .asset-relations-row > *')].map(node => node.textContent)`);
    const relationFormBounds = () => evaluate(`Array.from(document.querySelectorAll(
      '.asset-relations-fields input, .asset-relations-fields [role=combobox], .asset-relations-actions button'), control => {
      const {x, y, width, height} = control.getBoundingClientRect();
      return [x, y, width, height];
    })`);
    const openTags = async name => {
      await clickText(`${panel} .asset-relations-options button`, name);
      await waitFor(() => evaluate(`Boolean(document.querySelector('${tags}'))`), "The optional tag editor did not open.");
    };
    const closeTags = async () => {
      await clickText(`${tagsPopup} button`, "完成");
      await waitFor(() => evaluate(`!document.querySelector('${tagsPopup}')`), "The optional tag editor did not close.");
    };

    await clickButton(evaluate, "打开项目 测试故事");
    await waitFor(() => evaluate(`Boolean(document.querySelector('.layout-activitybar button[aria-label="资产管理"]'))`), "Asset navigation not available.");
    await clickButton(evaluate, "资产管理");
    await openEditor("人物", "林舟");
    await send("Emulation.setDeviceMetricsOverride", {width: 1920, height: 900, deviceScaleFactor: 1, mobile: false});
    const layout = () => evaluate(`(() => {
      const bounds = selector => document.querySelector(selector).getBoundingClientRect();
      const form = document.querySelector('.asset-record-form');
      const {left, right, top, width, bottom} = form.getBoundingClientRect();
      const sidebar = bounds('.asset-record-edit-panels');
      const footer = bounds('.asset-record-form-actions');
      return {even: Math.abs(right - sidebar.left) < 1 && Math.abs(top - sidebar.top) < 1
        && Math.abs(width - sidebar.width) < 1 && Math.abs(bounds('.asset-record-basics').width - bounds('${panel}').width) < 1,
        scrollTop: form.scrollTop, fieldTop: bounds('.asset-record-basics').top,
        panelTop: bounds('${panel}').top, titleTop: bounds('.asset-record-editor h1').top,
        footerTop: footer.top, footerVisible: footer.top >= bottom && footer.bottom <= window.innerHeight,
        scrollPoint: {x: left + width / 2, y: top + (bottom - top) / 2}};
    })()`);
    const beforeScroll = await layout();
    assert.equal(beforeScroll.even, true, "the object form and relation panel split the editor evenly at desktop width");
    assert.equal(beforeScroll.footerVisible, true, "the save bar is visible before scrolling the form");
    await send("Input.dispatchMouseEvent", {type: "mouseWheel", ...beforeScroll.scrollPoint, deltaX: 0, deltaY: 640});
    const afterScroll = await waitFor(async () => {
      const current = await layout();
      return current.scrollTop > beforeScroll.scrollTop && current;
    }, "The form content did not scroll.");
    assert.ok(afterScroll.fieldTop < beforeScroll.fieldTop);
    assert.equal(afterScroll.titleTop, beforeScroll.titleTop);
    assert.equal(afterScroll.footerTop, beforeScroll.footerTop);
    assert.equal(afterScroll.panelTop, beforeScroll.panelTop);

    const emptyForm = await relationFormBounds();
    assert.equal(await evaluate(`document.querySelector('${dropdown(3)}').disabled`), true);
    await openDropdown(2, "搜索分类");
    assert.deepEqual(await relationFormBounds(), emptyForm, "opening search does not reflow the form");
    await search("不存在的分类");
    await waitFor(() => evaluate(`document.querySelector('${searchPopup} [role=status]')?.textContent === '没有匹配的选项'`),
      "Empty filter results should be announced.");
    assert.deepEqual(await results(), []);
    await pressKey("Escape", 27);
    await waitFor(() => evaluate(`document.activeElement.matches('${dropdown(2)}')`), "Escape should return focus to the category dropdown.");

    await pressKey("Enter", 13);
    await waitFor(() => evaluate(`document.activeElement.matches('${searchPopup} input')`), "Keyboard should reopen the category search.", 2500);
    assert.equal(await evaluate("document.activeElement.value"), "", "search terms reset between openings");
    await search("人");
    assert.deepEqual(await results(), ["人物"], "categories filter by partial name");
    await pressKey("Enter", 13);
    await openDropdown(3, "搜索对象");
    assert.deepEqual(await results(), ["沈青萝", "顾长风"], "only other objects in the selected category are shown");
    await search("书铺");
    assert.deepEqual(await results(), ["沈青萝"], "objects can also be found by description");
    await clickText(`${searchPopup} [role=option]`, "沈青萝");

    await typeIn(label, "林舟修习御风诀");
    await openDropdown(2, "搜索分类");
    await search("功");
    await clickText(`${searchPopup} [role=option]`, "功法");
    assert.equal(await evaluate(`document.querySelector('${dropdown(3)}').textContent.trim()`), "选对象");
    await openDropdown(3, "搜索对象");
    await search("风诀");
    await pressKey("Enter", 13);
    assert.deepEqual(await relationFormBounds(), emptyForm, "choosing an asset keeps the required fields and add button in place");
    assert.equal(await evaluate(`document.querySelector('${tagsPopup}')`), null);
    await openTags("添加标签");
    assert.deepEqual(await relationFormBounds(), emptyForm, "opening the optional tags does not reflow the form");
    await typeIn(tags, "修习者");
    await typeIn(`${tagsPopup} label:nth-of-type(2) input`, "功法");
    await pressKey("Escape", 27);
    await waitFor(() => evaluate(`!document.querySelector('${tagsPopup}')`), "Escape did not close the optional tag editor.");
    assert.deepEqual(await relationFormBounds(), emptyForm, "closing the optional tags keeps the main controls in place");
    await openTags("标签（2）");
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('${tags}'), input => input.value)`), ["修习者", "功法"]);
    await closeTags();
    assert.equal(await evaluate(`document.querySelector('${objectSave}').disabled`), true);
    await evaluate(`document.querySelector('[data-toolbar-project-trigger]').click()`);
    await clickText('[data-toolbar-menu-item]', "返回欢迎页");
    await waitFor(() => evaluate(`document.querySelector('${label}')?.value === '林舟修习御风诀' && !document.querySelector('${label}').disabled`),
      "A rejected project change must preserve the relation draft.");

    await clickText(`${panel} button`, "添加关系");
    await waitFor(() => evaluate(`document.querySelector('${panel} [role=alert]')?.textContent.includes('模拟首次创建失败')`), "The save error was not reported.");
    assert.equal(await evaluate(`document.querySelector('${label}').value`), "林舟修习御风诀");
    assert.deepEqual(await evaluate(savedRelations), []);
    await clickText(`${panel} button`, "重试保存关系");
    await waitFor(() => evaluate(`(${savedRelations}).length === 1`), "Retry did not save the relation.");
    assert.deepEqual(await row(), ["林舟（修习者）", "林舟修习御风诀", "御风诀（功法）"]);
    assert.deepEqual(await evaluate(savedRelations), [{label: "林舟修习御风诀", assets: [
      {assetsId: "40000000-0000-4000-8000-000000000001", tag: "修习者"},
      {assetsId: "40000000-0000-4000-8000-000000000004", tag: "功法"},
    ]}]);

    await clickText(".asset-record-form-actions button", "取消");
    await openEditor("功法", "御风诀");
    assert.deepEqual(await row(), ["御风诀（功法）", "林舟修习御风诀", "林舟（修习者）"]);
    await clickButton(evaluate, "编辑与林舟的关系「林舟修习御风诀」");
    await openTags("标签（2）");
    await typeIn(tags, "入门功法");
    await closeTags();
    await clickText(`${panel} button`, "保存关系");
    await waitFor(async () => (await row()).join("").includes("入门功法"), "Editing from the other endpoint did not update its tag.");
    assert.equal((await evaluate(savedRelations)).length, 1);

    await send("Emulation.setDeviceMetricsOverride", {width: 768, height: 900, deviceScaleFactor: 1, mobile: false});
    await waitFor(() => evaluate(`(() => {
      const form = document.querySelector('.asset-record-form').getBoundingClientRect();
      const panel = document.querySelector('${panel}').getBoundingClientRect();
      return panel.top >= form.bottom && panel.right <= window.innerWidth;
    })()`), "The panel should stack without horizontal overflow at narrow widths.");
    await clickButton(evaluate, "收起资产管理");
    await clickText(".asset-editor-panels-jump button", "查看资产关系");
    await waitFor(() => evaluate(`!document.querySelector('.layout-navigation[data-open="true"]')`), "Asset navigation did not close.");
    await send("Emulation.setDeviceMetricsOverride", {width: 390, height: 844, deviceScaleFactor: 1, mobile: false});
    const narrowChrome = () => evaluate(`['.asset-record-editor h1', '.asset-record-form-actions'].map(selector =>
      document.querySelector(selector).getBoundingClientRect().top)`);
    const beforeJump = await narrowChrome();
    await clickText(".asset-editor-panels-jump button", "查看资产关系");
    assert.equal(await evaluate(`document.activeElement === document.querySelector('.asset-record-edit-panels')`), true);
    assert.deepEqual(await narrowChrome(), beforeJump, "jumping to the relation panel keeps the title and save bar in place");
    await evaluate(`document.querySelector('${dropdown(2)}').scrollIntoView({block: 'center', behavior: 'instant'})`);
    await openDropdown(2, "搜索分类");
    await waitFor(() => evaluate(`(() => {
      const {left, right, top, bottom} = document.querySelector('${searchPopup}').getBoundingClientRect();
      return left >= 0 && right <= innerWidth && top >= 0 && bottom <= innerHeight;
    })()`), "Search popup should stay within the narrow viewport.");
    await pressKey("Escape", 27);
    await clickButton(evaluate, "删除与林舟的关系「林舟修习御风诀」");
    await clickText('[role=dialog] button', "删除关系");
    await waitFor(() => evaluate(`Boolean(document.querySelector('${panel} .asset-relations-empty'))`), "The relation was not removed.");
    assert.deepEqual(await evaluate(savedRelations), []);
    assert.deepEqual(pageErrors, []);
  });
});

test("object menus open and reuse a standalone relationship graph tab", async t => {
  await withProjectPage(t, "asset-template-workspace-timeline-relations", async ({send, evaluate, pageErrors}) => {
    const relationPath = ".lodestory/asset-relations/relations.json";
    const savedRelations = `window.__projectFixture.readJson(${JSON.stringify(relationPath)})`;
    await clickButton(evaluate, "打开项目 测试故事");
    await clickButton(evaluate, "资产管理");
    const people = `document.querySelector('.asset-type-list button:enabled[aria-label^="人物"]')`;
    await waitFor(() => evaluate(`Boolean(${people})`), "The people template did not load.");
    await evaluate(`${people}.click()`);
    await send("Emulation.setEmulatedMedia", {features: [{name: "prefers-reduced-motion", value: "reduce"}]});
    const before = await evaluate(savedRelations);
    const graphTab = `document.querySelectorAll('.workbench-tab-select[title="资产关系网"]')`;
    const center = "document.querySelector('.asset-relation-graph-frame .timeline-focus-relation-name')?.textContent";
    async function openGraph(name) {
      const record = `.asset-object-table button[aria-label="查看对象“${name}”"]`;
      await openObjectContextMenu(send, evaluate, record);
      const action = `[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === "查看关系网")`;
      assert.equal(await evaluate(`Boolean(${action})`), true);
      await evaluate(`${action}.click()`);
      await waitFor(() => evaluate(`${center} === ${JSON.stringify(name)}`), "The graph did not center on the selected object.");
    }
    await openGraph("林舟");
    assert.equal(await evaluate(`${graphTab}[0]?.getAttribute('aria-current')`), "page");
    if (process.env.LODESTORY_UI_SCREENSHOTS) {
      await mkdir(process.env.LODESTORY_UI_SCREENSHOTS, {recursive: true});
      const screenshot = await send("Page.captureScreenshot", {format: "png"});
      await writeFile(path.join(process.env.LODESTORY_UI_SCREENSHOTS, "asset-relation-graph.png"), Buffer.from(screenshot.data, "base64"));
    }
    const peer = '.asset-relation-graph-frame button[aria-label="查看「顾长风」的资产关系"]';
    await evaluate(`document.querySelector(${JSON.stringify(peer)}).click()`);
    await waitFor(() => evaluate(`${center} === "顾长风"`), "The graph did not navigate to the connected object.");
    await evaluate(`document.querySelector('.workbench-tab-select[title="人物列表"]').click()`);
    await openGraph("林舟");
    assert.equal(await evaluate(`${graphTab}.length`), 1);
    await clickButton(evaluate, "关闭 资产关系网");
    await waitFor(() => evaluate(`${graphTab}.length === 0`), "Closing the graph did not remove its tab.");
    assert.deepEqual(await evaluate(savedRelations), before);
    assert.deepEqual(pageErrors, []);
  });
});

test("manuscript menus use the right-clicked asset and update when the graph is withdrawn", async t => {
  await withProjectPage(t, "asset-template-workspace-manuscript-relations", async ({send, evaluate, pageErrors}) => {
    const menu = `document.querySelector('.context-menu-popup[data-open][aria-label="故事大纲.txt文稿操作"]')`;
    const entries = `Array.from(${menu}?.querySelectorAll('[role="menuitem"]') ?? [])`;
    const menuLabels = () => evaluate(`${entries}.map(item => item.textContent.trim())`);
    const center = ".asset-relation-graph-frame .timeline-focus-relation-center-node";
    const graphTabs = `document.querySelectorAll('.workbench-tab-select[title="资产关系网"]')`;
    const draftTab = `document.querySelector('.workbench-tab-select[title="故事大纲.txt"]')`;
    const {mouse, escape} = templatePointerInput(send);

    async function openMenu(name) {
      const target = name === undefined ? `editor?.querySelector('.plain-text-viewport')`
        : `Array.from(editor?.querySelectorAll('.plain-text-viewport [data-inspectable]') ?? [])
          .find(span => span.textContent === ${JSON.stringify(name)})`;
      const point = await waitFor(() => evaluate(`(() => {
        const editor = document.querySelector('.editor-document:not([hidden])');
        const node = ${target};
        const rect = node?.getBoundingClientRect();
        if (!rect?.width || !rect.height) return null;
        const x = rect.left + rect.width / 2, y = rect.top + rect.height / 2;
        return node.contains(document.elementFromPoint(x, y)) ? {x, y} : null;
      })()`), "The manuscript target did not appear.");
      await mouse("mousePressed", point, 2, "right");
      await mouse("mouseReleased", point, 0, "right");
      await waitFor(() => evaluate(`Boolean(${menu})`), "The manuscript context menu did not open.");
    }

    await clickButton(evaluate, "打开项目 测试故事");
    await send("Emulation.setEmulatedMedia", {features: [{name: "prefers-reduced-motion", value: "reduce"}]});
    const draft = `document.querySelector('.file-tree button[title="故事大纲.txt"]')`;
    await waitFor(() => evaluate(`Boolean(${draft})`), "The manuscript did not appear in the file tree.");
    await evaluate(`${draft}.click()`);
    await openMenu();
    assert.deepEqual(await menuLabels(), ["保存", "显示补全"]);
    await escape();

    await openMenu("林舟");
    assert.deepEqual(await menuLabels(), ["保存", "显示补全", "查看关系网"]);
    assert.equal(await evaluate(`Boolean(${entries}[2].querySelector('.context-menu-icon svg'))`), true);
    if (process.env.LODESTORY_UI_SCREENSHOTS) {
      await mkdir(process.env.LODESTORY_UI_SCREENSHOTS, {recursive: true});
      const screenshot = await send("Page.captureScreenshot", {format: "png"});
      await writeFile(path.join(process.env.LODESTORY_UI_SCREENSHOTS, "manuscript-asset-context-menu.png"), Buffer.from(screenshot.data, "base64"));
    }
    await evaluate(`${entries}[2].click()`);
    await waitFor(() => evaluate(`document.querySelector('${center} h2')?.textContent === "林舟"`), "The manuscript did not open its asset graph.");
    await evaluate(`${draftTab}.click()`);

    await openMenu("御风诀");
    assert.deepEqual(await menuLabels(), ["保存", "显示补全", "查看关系网 · 功法", "查看关系网 · 人物"]);
    await evaluate(`${entries}[2].click()`);
    await waitFor(() => evaluate(`document.querySelector('${center} .timeline-focus-asset-type')?.textContent === "功法"`),
      "The graph did not use the selected same-name asset.");
    assert.equal(await evaluate(`${graphTabs}.length`), 1);
    await evaluate(`${draftTab}.click()`);

    await openMenu("林舟");
    await evaluate("window.__projectFixture.removeRelationGraph()");
    await waitFor(() => menuLabels().then(labels => !labels.includes("查看关系网")), "The open menu retained the withdrawn graph action.");
    assert.equal(await evaluate(`${graphTabs}.length`), 0);
    await escape();
    await openMenu("林舟");
    assert.deepEqual(await menuLabels(), ["保存", "显示补全"]);
    assert.deepEqual(pageErrors, []);
  });
});

test("the assembled timeline displays stored asset relations without editing the project", async t => {
  await withProjectPage(t, "asset-template-workspace-timeline-relations", async ({send, evaluate, pageErrors}) => {
    const path = ".lodestory/asset-relations/relations.json";
    const savedRelations = `window.__projectFixture.readJson(${JSON.stringify(path)})`;
    await clickButton(evaluate, "打开项目 测试故事");
    await waitFor(() => evaluate(`Boolean(document.querySelector('button[aria-label="大纲设计"]'))`), "The outline did not become available.");
    await clickButton(evaluate, "大纲设计");
    await waitFor(() => evaluate(`document.querySelector('.outline-design-entry strong')?.textContent === '归乡之路'`), "The project timeline was not loaded.");
    await send("Emulation.setEmulatedMedia", {features: [{name: "prefers-reduced-motion", value: "reduce"}]});
    await evaluate(`document.querySelector('.outline-design-entry').click()`);
    const endpoint = '[data-timeline-event-id="bbbbbbbb-bbbb-4bbb-8bbb-000000000003"] .timeline-event-endpoint';
    await waitFor(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(endpoint)}))`), "The event did not appear.");
    await evaluate(`document.querySelector(${JSON.stringify(endpoint)}).focus()`);
    await send("Input.dispatchKeyEvent", {type: "keyDown", key: " ", code: "Space", windowsVirtualKeyCode: 32});
    await send("Input.dispatchKeyEvent", {type: "keyUp", key: " ", code: "Space", windowsVirtualKeyCode: 32});
    const asset = '.timeline-focus-asset-node[aria-label="查看「林舟」的资产关系"]';
    await waitFor(() => evaluate(`Boolean(document.querySelector(${JSON.stringify(asset)}))`), "The event asset has no relationship entry point.");
    const before = await evaluate(savedRelations);
    await evaluate(`document.querySelector(${JSON.stringify(asset)}).click()`);
    assert.equal(await evaluate(`document.querySelector('.timeline-focus-relation-name').textContent`), "林舟");
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.timeline-focus-relation-label'), node => node.textContent)`), ["师徒", "旧友"]);
    assert.deepEqual(await evaluate(`Array.from(document.querySelectorAll('.timeline-focus-asset-name'), node => node.textContent)`), ["顾长风", "沈青萝"]);
    assert.deepEqual(await evaluate(savedRelations), before);
    assert.deepEqual(pageErrors, []);
  });
});

function templatePointerInput(send) {
  const mouse = (type, point, buttons, button = type === "mouseMoved" && !buttons ? "none" : "left") =>
    send("Input.dispatchMouseEvent", {type, ...point, buttons, button, ...(type === "mouseMoved" ? {} : {clickCount: 1})});
  const touch = (type, ...touchPoints) => send("Input.dispatchTouchEvent", {type, touchPoints});
  const escape = async () => {
    await send("Input.dispatchKeyEvent", {type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27});
    await send("Input.dispatchKeyEvent", {type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27});
  };
  return {mouse, touch, escape};
}

async function withTemplateList(t, scenario, action) {
  await withProjectPage(t, scenario, async ({send, evaluate, pageErrors}) => {
    await clickButton(evaluate, "打开项目 测试故事");
    await clickButton(evaluate, "资产管理");
    const point = (name, height) => pointOnTemplate(evaluate, name, height);
    const arts = await point("功法");
    const state = () => evaluate(`({
      selected: document.querySelector('.asset-type-entry[aria-pressed=true] strong')?.textContent,
      heading: document.querySelector('.asset-records-heading h1')?.textContent,
      menu: [...document.querySelectorAll('[role=menu]')].some(menu => menu.getBoundingClientRect().width > 0),
      preview: Boolean(document.querySelector('.asset-type-list [data-drop-edge]')),
      before: document.querySelector('.asset-type-list [data-drop-edge="before"] strong')?.textContent,
      scroll: document.querySelector('.asset-navigation').scrollTop,
      order: [...document.querySelectorAll('.asset-type-list [data-template-id] strong')].map(row => row.textContent),
      saved: window.__projectFixture.readJson('.lodestory/assets/templates.json').map(type => type.name),
      writes: window.__projectFixture.calls().filter(call => call.command === 'save_project_file' && call.path === '.lodestory/assets/templates.json').length,
    })`);
    await action({send, evaluate, arts, point, state, ...templatePointerInput(send)});
    assert.deepEqual(pageErrors, []);
  });
}

function withTemplatePair(t, action) {
  return withTemplateList(t, "asset-template-workspace", async input =>
    action({...input, beforePeople: await input.point("人物", 0.2)}));
}

// Send on the input clock, even when Chrome's renderer is busy and hasn't acknowledged earlier samples.
async function moveFinger(touch, start, samples) {
  const origin = performance.now();
  await Promise.all(samples.map(async ([at, dx, dy]) => {
    await delay(Math.max(0, origin + at - performance.now()));
    await touch("touchMove", {x: start.x + dx, y: start.y + dy});
  }));
}

function stallOnTouchDown(evaluate, startAfter, duration) {
  return evaluate(`document.addEventListener('pointerdown', () => setTimeout(() => {
    const until = performance.now() + ${duration};
    while (performance.now() < until) {}
    window.stallFinished = true;
  }, ${startAfter}), {once: true})`);
}

function visibleMenus(evaluate) {
  return evaluate(`[...document.querySelectorAll('[role=menu]')]
    .filter(menu => menu.getBoundingClientRect().width > 0).map(menu => menu.getAttribute('aria-label'))`);
}

async function objectListPoint({point, mouse, evaluate}) {
  const people = await point("人物");
  await mouse("mousePressed", people, 1);
  await mouse("mouseReleased", people, 0);
  return waitFor(() => evaluate(`(() => {
    const rect = document.querySelector('.asset-records-heading h1')?.getBoundingClientRect();
    return rect && {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
  })()`), "Missing asset list heading");
}

function sidebarBlankPoint(evaluate) {
  return evaluate(`(() => {
    const rect = document.querySelector('.asset-navigation').getBoundingClientRect();
    return {x: rect.left + rect.width / 2, y: rect.bottom - 80};
  })()`);
}

for (const {speed, amplitude, spacing, period, stall} of [
  {speed: 0.006, amplitude: 1.4, spacing: 45, period: 115, stall: 0},
  {speed: 0.006, amplitude: 1.4, spacing: 45, period: 115, stall: 640},
  {speed: 0.006, amplitude: 0.6, spacing: 45, period: 190, stall: 0},
  {speed: 0.008, amplitude: 0.4, spacing: 45, period: 115, stall: 640},
  {speed: 0.002, amplitude: 1.2, spacing: 60, period: 115, stall: 0},
  {speed: 0.010, amplitude: -0.8, spacing: 60, period: 90, stall: 0},
]) {
  test(`continuous drift with periodic finger jitter only scrolls (${speed * 1000} px/s, ${period} ms period, ${stall} ms stall)`, async t => {
    await withTemplateList(t, "asset-template-workspace-gestures", async ({send, evaluate, point, state, touch}) => {
      await send("Emulation.setTouchEmulationEnabled", {enabled: true});
      if (stall) await stallOnTouchDown(evaluate, 55, stall);
      const contact = await point("模板8");
      const initial = await state();
      // The center moves throughout the gesture, even while the measured position reverses.
      const samples = Array.from({length: Math.ceil(930 / spacing)}, (_, index) => {
        const at = (index + 1) * spacing;
        const travel = speed * Math.min(at, 450) + 0.23 * Math.max(0, at - 450);
        return [at, 0, amplitude * Math.sin(at * 2 * Math.PI / period) - travel];
      });
      await touch("touchStart", contact);
      await moveFinger(touch, contact, samples);
      await touch("touchEnd");
      const result = await state();
      assert.equal(result.writes, 0);
      assert.deepEqual(result.saved, initial.saved);
      assert.deepEqual(result.order, initial.order);
      assert.equal(result.selected, initial.selected);
      assert.equal(result.menu, false);
      assert.ok(result.scroll > initial.scroll);
    });
  });
}

for (const {spacing, jitter} of [{spacing: 35, jitter: 0.7}, {spacing: 60, jitter: -0.95}]) {
  test(`a slow swipe with jitter (${spacing} ms samples) only scrolls the template list`, async t => {
    await withTemplateList(t, "asset-template-workspace-gestures", async ({send, point, state, touch}) => {
      await send("Emulation.setTouchEmulationEnabled", {enabled: true});
      const contact = await point("模板8");
      const initial = await state();
      // A steady upward trajectory whose samples alternate around the moving center.
      const samples = Array.from({length: Math.ceil(840 / spacing)}, (_, index) => {
        const at = (index + 1) * spacing;
        const distance = at < 450 ? at * 0.012 : 5.4 + (at - 450) * 0.23;
        return [at, 0, -distance + (index % 2 ? -jitter : jitter)];
      });
      await touch("touchStart", contact);
      await moveFinger(touch, contact, samples);
      await touch("touchEnd");
      const result = await state();
      assert.equal(result.writes, 0, "a swipe with alternating samples must not save a new order");
      assert.deepEqual(result.saved, initial.saved);
      assert.deepEqual(result.order, initial.order);
      assert.equal(result.selected, initial.selected);
      assert.equal(result.preview, false);
      assert.equal(result.menu, false);
      assert.ok(result.scroll > initial.scroll);
    });
  });
}

for (const {stall, releaseAt} of [{stall: 400}, {stall: 590}, {stall: 760, releaseAt: 480}]) {
  test(`a stationary hold followed by a drag survives a ${stall} ms renderer stall${releaseAt ? " with release queued" : ""}`, async t => {
    await withTemplateList(t, "asset-template-workspace-gestures", async ({send, evaluate, point, state, touch}) => {
      await send("Emulation.setTouchEmulationEnabled", {enabled: true});
      const contact = await point("模板8");
      const initial = await state();
      if (releaseAt) await evaluate(`document.addEventListener('pointerup', event => {
        window.touchReleaseDelay = performance.now() - event.timeStamp;
      }, {capture: true, once: true})`);
      await stallOnTouchDown(evaluate, 55, stall);
      await touch("touchStart", contact);
      const movement = moveFinger(touch, contact, [[325, 0, -6], [350, 0, -27], [380, 0, -60], [410, 0, -90], [455, 0, -124]]);
      if (releaseAt) {
        await Promise.all([movement, delay(releaseAt).then(() => touch("touchEnd"))]);
        assert.ok(await evaluate("window.touchReleaseDelay > 200"), "The release must have been sent while the renderer was blocked");
      } else {
        await movement;
        await touch("touchEnd");
      }
      assert.equal(await evaluate("window.stallFinished"), true);
      const result = await state();
      const expected = initial.order.filter(name => name !== "模板8");
      expected.splice(expected.indexOf("模板6"), 0, "模板8");
      assert.equal(result.writes, 1, "a real 325 ms hold before the first motion must still produce one drop");
      assert.deepEqual(result.saved, expected);
      assert.deepEqual(result.order, expected);
      assert.equal(result.scroll, initial.scroll);
      assert.equal(result.selected, initial.selected);
      assert.equal(result.menu, false);
    });
  });
}

test("without original samples an ambiguous stalled gesture scrolls and a later hold can reorder", async t => {
  await withTemplateList(t, "asset-template-workspace-gestures", async ({send, evaluate, point, state, touch}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await evaluate(`void Object.defineProperty(PointerEvent.prototype, 'getCoalescedEvents', {value: undefined})`);
    const initial = await state();
    const contact = await point("模板8");
    await stallOnTouchDown(evaluate, 55, 590);
    await touch("touchStart", contact);
    await moveFinger(touch, contact, [[325, 0, -6], [350, 0, -27], [380, 0, -60], [410, 0, -90], [455, 0, -124]]);
    await touch("touchEnd");
    await waitFor(async () => (await state()).scroll > initial.scroll, "The browser should scroll when the start of motion is unavailable");
    const scrolled = await state();
    assert.equal(await evaluate("window.stallFinished"), true);
    assert.equal(scrolled.writes, 0);
    assert.deepEqual(scrolled.saved, initial.saved);
    assert.equal(scrolled.selected, initial.selected);

    const newContact = await point("模板8");
    const target = await point("模板6", 0.2);
    await touch("touchStart", newContact);
    await delay(340);
    await touch("touchMove", target);
    await waitFor(async () => (await state()).before === "模板6", "A hold observed after the stall should show the insertion");
    await touch("touchEnd");
    await waitFor(async () => (await state()).writes === 1, "The observed hold should reorder with single events");
    const reordered = await state();
    const expected = initial.order.filter(name => name !== "模板8");
    expected.splice(expected.indexOf("模板6"), 0, "模板8");
    assert.deepEqual(reordered.saved, expected);
    assert.equal(reordered.menu, false);
  });
});

test("a short tap released during a renderer stall still opens the template", async t => {
  await withTemplatePair(t, async ({send, evaluate, touch, arts, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await evaluate(`document.addEventListener('pointerdown', event => {
      const start = event.timeStamp;
      document.addEventListener('pointerup', release => {
        window.tapTiming = {held: release.timeStamp - start, deliveryDelay: performance.now() - release.timeStamp};
      }, {once: true});
    }, {once: true})`);
    await stallOnTouchDown(evaluate, 55, 620);
    await touch("touchStart", arts);
    await delay(120);
    await touch("touchEnd");
    const timing = await evaluate("window.tapTiming");
    assert.ok(timing.held < 250 && timing.deliveryDelay > 400, "the finger must lift early while the renderer is blocked");
    await waitFor(async () => (await state()).heading === "功法", "The late menu request suppressed a short tap", 1500);
    const result = await state();
    assert.equal(result.menu, false);
    assert.equal(result.writes, 0);
  });
});

for (const space of ["sidebar blank space", "object list heading"]) {
  test(`a short tap on the ${space} during a stall cannot open its menu`, async t => {
    await withTemplatePair(t, async input => {
      const {send, evaluate, touch, state} = input;
      await send("Emulation.setTouchEmulationEnabled", {enabled: true});
      const heading = await objectListPoint(input);
      const contact = space === "sidebar blank space" ? await sidebarBlankPoint(evaluate) : heading;
      await evaluate(`new MutationObserver(() => {
        if (document.querySelector('[role=menu]')) window.menuAppeared = true;
      }).observe(document.body, {childList: true, subtree: true});`);
      await stallOnTouchDown(evaluate, 55, 750);
      await touch("touchStart", contact);
      await delay(140);
      await touch("touchEnd");
      await delay(100);
      assert.equal(await evaluate("window.stallFinished"), true);
      assert.equal(await evaluate("Boolean(window.menuAppeared)"), false);
      assert.deepEqual(await visibleMenus(evaluate), []);
      assert.equal((await state()).writes, 0);

      await touch("touchStart", contact);
      await waitFor(async () => (await visibleMenus(evaluate)).length, "A fresh long press should open its menu", 1500);
      await touch("touchEnd");
    });
  });
}

test("a mouse click on the same template survives a small independent touch scroll", async t => {
  await withTemplateList(t, "asset-template-workspace-gestures", async ({send, evaluate, point, mouse, touch, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    const source = await point("模板8");
    const finger = await point("模板12");
    const initial = await state();
    const rowUnderMouse = () => evaluate(
      `document.elementFromPoint(${source.x}, ${source.y})?.closest('.asset-type-entry')?.querySelector('strong').textContent`);
    await mouse("mousePressed", source, 1);
    await touch("touchStart", finger);
    await moveFinger(touch, finger, [[30, 0, -5], [65, 0, -11], [100, 0, -20], [140, 0, -22], [190, 0, -22]]);
    await touch("touchEnd");
    await waitFor(async () => (await state()).scroll > initial.scroll, "The touch did not scroll the list", 1500);
    assert.equal(await rowUnderMouse(), "模板8");
    await mouse("mouseReleased", source, 0);
    await waitFor(async () => (await state()).heading === "模板8", "The touch scroll swallowed the mouse click", 1500);
    assert.equal((await state()).writes, 0);
  });
});

test("a tap on the same template survives a small independent wheel scroll", async t => {
  await withTemplateList(t, "asset-template-workspace-gestures", async ({send, evaluate, point, touch, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    const contact = await point("模板8");
    const {scroll} = await state();
    await touch("touchStart", contact);
    await send("Input.dispatchMouseEvent", {type: "mouseWheel", ...contact, deltaX: 0, deltaY: 8});
    await waitFor(async () => (await state()).scroll > scroll, "The wheel did not scroll the list", 1500);
    const underFinger = await evaluate(
      `document.elementFromPoint(${contact.x}, ${contact.y})?.closest('.asset-type-entry')?.querySelector('strong').textContent`);
    assert.equal(underFinger, "模板8");
    await touch("touchEnd");
    await waitFor(async () => (await state()).heading === "模板8", "The wheel scroll swallowed the tap", 1500);
    assert.equal((await state()).writes, 0);
  });
});

for (const scenario of ["row", "Escape", "blank space", "native touch menu"]) {
  test(`a pending sidebar hold yields to the object list menu (${scenario})`, async t => {
    await withTemplatePair(t, async input => {
      const {send, evaluate, point, mouse, touch, escape, state} = input;
      const dismiss = scenario === "Escape";
      const native = scenario === "native touch menu";
      if (native) await send("Emulation.setDeviceMetricsOverride", {width: 1440, height: 900, deviceScaleFactor: 1, mobile: true});
      await send("Emulation.setTouchEmulationEnabled", {enabled: true});
      const heading = await objectListPoint(input);
      const openMenus = () => visibleMenus(evaluate);
      const arts = await point("功法");
      const contact = scenario === "blank space" ? await sidebarBlankPoint(evaluate) : arts;
      if (native) await evaluate(`
        document.addEventListener('touchstart', () => { window.sidebarTouchStarted = true; }, {once: true, capture: true});
        document.addEventListener('contextmenu', event => {
          if (event.isTrusted && event.pointerType === 'touch') window.nativeMenuRequested = true;
        }, {capture: true});
      `);
      const nativeHold = native ? send("Input.synthesizeTapGesture", {...contact, duration: 1150, gestureSourceType: "touch"}) : null;
      if (nativeHold) await waitFor(() => evaluate("window.sidebarTouchStarted"), "Missing browser touchstart");
      else await touch("touchStart", contact);
      await mouse("mousePressed", heading, 2, "right");
      await mouse("mouseReleased", heading, 0, "right");
      await waitFor(async () => (await openMenus()).includes("对象列表操作"), "The object list menu did not open", 1500);
      if (dismiss) {
        await escape();
        await waitFor(async () => (await openMenus()).length === 0, "The sidebar intercepted Escape from the menu", 2000);
      }
      if (nativeHold) await nativeHold;
      else await delay(650);
      assert.deepEqual(await openMenus(), dismiss ? [] : ["对象列表操作"]);
      if (!nativeHold) await touch("touchEnd");
      else assert.equal(await evaluate("window.nativeMenuRequested"), true, "the browser must send a native long-press request");
      assert.deepEqual(await openMenus(), dismiss ? [] : ["对象列表操作"]);
      const result = await state();
      assert.equal(result.selected, "人物");
      assert.equal(result.writes, 0);
      if (!dismiss) await escape();
      await waitFor(async () => (await openMenus()).length === 0, "The object menu should be closed");
      await touch("touchStart", arts);
      await touch("touchEnd");
      await waitFor(async () => (await state()).heading === "功法", "The next sidebar tap was suppressed");
    });
  });
}

test("a native sidebar hold started while saving cannot steal the object list menu", async t => {
  await withTemplatePair(t, async input => {
    const {send, evaluate, mouse, arts, beforePeople, state} = input;
    await send("Emulation.setDeviceMetricsOverride", {width: 1440, height: 900, deviceScaleFactor: 1, mobile: true});
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    const heading = await objectListPoint(input);
    const blank = await sidebarBlankPoint(evaluate);
    await evaluate(`(() => {
      const invoke = window.__TAURI_INTERNALS__.invoke;
      window.__TAURI_INTERNALS__.invoke = async function(command, ...args) {
        if (command === 'save_project_file_binary' || command === 'save_project_file') {
          await new Promise(resolve => { window.completeTemplateSave = resolve; });
        }
        return invoke.call(this, command, ...args);
      };
      document.addEventListener('touchstart', () => { window.sidebarTouchStarted = true; }, {capture: true, once: true});
      document.addEventListener('contextmenu', event => {
        if (event.isTrusted && event.pointerType === 'touch') window.nativeMenuRequested = true;
      }, {capture: true});
    })()`);
    await mouse("mousePressed", arts, 1);
    await mouse("mouseMoved", beforePeople, 1);
    await mouse("mouseReleased", beforePeople, 0);
    await waitFor(() => evaluate("Boolean(window.completeTemplateSave)"), "The template save should be held");

    const hold = send("Input.synthesizeTapGesture", {...blank, duration: 1150, gestureSourceType: "touch"});
    try {
      await waitFor(() => evaluate("window.sidebarTouchStarted"), "The browser did not dispatch touchstart");
      await evaluate("window.completeTemplateSave()");
      await waitFor(async () => (await state()).saved[0] === "功法", "The save should finish while the finger is still held");
      await mouse("mousePressed", heading, 2, "right");
      await mouse("mouseReleased", heading, 0, "right");
      await waitFor(async () => (await visibleMenus(evaluate)).includes("对象列表操作"), "The object list menu should open");
    } finally {
      await hold;
    }
    assert.equal(await evaluate("window.nativeMenuRequested"), true, "The browser must deliver the delayed contextmenu");
    assert.deepEqual(await visibleMenus(evaluate), ["对象列表操作"]);
    assert.equal((await state()).writes, 1);
  });
});

for (const cancelWith of ["Escape", "a second touch in the right pane", "a second touch in the sidebar"]) {
  test(`a pending menu is cancelled by ${cancelWith}`, async t => {
    await withTemplatePair(t, async input => {
      const {send, evaluate, touch, escape, arts, state} = input;
      await send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 2});
      const right = await objectListPoint(input);
      const blank = await sidebarBlankPoint(evaluate);
      const fromRight = cancelWith === "a second touch in the sidebar";
      const first = {...(fromRight ? right : blank), id: 1};
      await touch("touchStart", first);
      await delay(150);
      if (cancelWith === "Escape") await escape();
      else await touch("touchStart", first, {...(fromRight ? arts : right), id: 2});
      await delay(550);
      assert.deepEqual(await visibleMenus(evaluate), [], "the old touch must not open a menu while still held");
      await touch("touchEnd");
      assert.equal((await state()).selected, "人物");

      await touch("touchStart", arts);
      await waitFor(async () => (await visibleMenus(evaluate)).includes("功法资产模板操作"), "A fresh hold should open its menu", 1500);
      await touch("touchEnd");
    });
  });
}

test("lifting after a sidebar hold leaves its menu available for the next tap", async t => {
  await withTemplatePair(t, async input => {
    const {send, evaluate, touch, arts, state} = input;
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await objectListPoint(input);
    await touch("touchStart", arts);
    const menuLabel = "功法资产模板操作";
    await waitFor(async () => (await visibleMenus(evaluate)).includes(menuLabel), "The sidebar menu did not open");
    await touch("touchEnd");
    await delay(160);
    assert.deepEqual(await visibleMenus(evaluate), [menuLabel]);
    const settings = await evaluate(`(() => {
      const item = [...document.querySelectorAll('[role=menuitem]')].find(node => node.textContent === '模板设置');
      const rect = item.getBoundingClientRect();
      return {x: rect.left + rect.width / 2, y: rect.top + rect.height / 2};
    })()`);
    await touch("touchStart", settings);
    await touch("touchEnd");
    await waitFor(() => evaluate("document.querySelector('.asset-template-settings h1')?.textContent === '功法 · 模板设置'"),
      "The second tap did not activate the menu item", 1500);
    assert.equal((await state()).writes, 0);
  });
});

for (const sampleAPI of ["coalesced", "single"]) {
  test(`a continuous swipe across a renderer stall only scrolls the template list (${sampleAPI})`, async t => {
    await withTemplateList(t, "asset-template-workspace-gestures", async ({send, evaluate, point, state, touch}) => {
      await send("Emulation.setTouchEmulationEnabled", {enabled: true});
      const contact = await point("模板8");
      const initial = await state();
      await evaluate(`(() => {
        window.latestTouchDelivery = 0;
        const getSamples = PointerEvent.prototype.getCoalescedEvents;
        if (${sampleAPI === "single"}) Object.defineProperty(PointerEvent.prototype, 'getCoalescedEvents', {value: undefined});
        document.addEventListener('pointermove', event => {
          const batch = getSamples.call(event);
          const oldest = batch[0] ?? event;
          window.latestTouchDelivery = Math.max(window.latestTouchDelivery, performance.now() - oldest.timeStamp);
        }, {capture: true});
        window.sawInsertion = false;
        new MutationObserver(() => { window.sawInsertion = true; }).observe(document.querySelector('.asset-type-list'),
          {subtree: true, attributes: true, attributeFilter: ['data-drop-edge']});
      })()`);
      await stallOnTouchDown(evaluate, 60, sampleAPI === "single" ? 650 : 420);
      await touch("touchStart", contact);
      const samples = Array.from({length: 24}, (_, index) => {
        const at = (index + 1) * 40;
        const distance = at < 680 ? at * 0.021 : 14.3 + (at - 680) * 0.31;
        return [at, index % 2 ? -0.6 : 0.6, -distance];
      });
      await moveFinger(touch, contact, samples);
      await touch("touchEnd");
      assert.ok(await evaluate("window.stallFinished && window.latestTouchDelivery > 250"),
        "the renderer must have delayed real touch samples beyond the hold threshold");
      assert.equal(await evaluate("window.sawInsertion"), false);
      const result = await state();
      assert.equal(result.writes, 0);
      assert.deepEqual(result.saved, initial.saved);
      assert.deepEqual(result.order, initial.order);
      assert.equal(result.selected, initial.selected);
      assert.equal(result.menu, false);
      assert.ok(result.scroll > initial.scroll, "the finger should have scrolled the sidebar");
    });
  });
}

test("a small initial reversal followed by a continuous slow swipe still scrolls", async t => {
  await withTemplateList(t, "asset-template-workspace-gestures", async ({send, point, state, touch}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    const contact = await point("模板8");
    const initial = await state();
    await touch("touchStart", contact);
    await moveFinger(touch, contact, [[40, 0, 1], [80, 0, 0.5], [120, 0, 0], [160, 0, -0.5],
      [200, 0, -1], [240, 0, -1.5], [280, 0, -2], [320, 0, -3], [360, 0, -5], [400, 0, -8],
      [440, 0, -16], [480, 0, -36], [520, 0, -65], [560, 0, -95]]);
    await touch("touchEnd");
    const result = await state();
    assert.equal(result.writes, 0);
    assert.deepEqual(result.saved, initial.saved);
    assert.equal(result.selected, initial.selected);
    assert.equal(result.menu, false);
    assert.ok(result.scroll > initial.scroll);
  });
});

test("bounded finger jitter still allows a held template drag", async t => {
  await withTemplatePair(t, async ({send, touch, arts, beforePeople, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", arts);
    await moveFinger(touch, arts, [[55, .6, 0], [115, -.8, 0], [175, 1, 0], [235, -1.2, 0], [295, 1.4, 0],
      [380, beforePeople.x - arts.x, beforePeople.y - arts.y]]);
    await waitFor(async () => (await state()).before === "人物", "A held finger with sensor jitter lost its drag", 1500);
    await touch("touchEnd");
    await waitFor(async () => (await state()).saved[0] === "功法", "The jittered drag did not persist", 1500);
    const result = await state();
    assert.equal(result.writes, 1);
    assert.equal(result.selected, "人物");
    assert.equal(result.menu, false);
  });
});

for (const [axis, offsets, stall] of [
  ["x", [[60, 0.8], [120, -0.8], [180, 0.8], [240, -0.8]], 0],
  ["x", [[60, 0.8], [120, -0.8], [180, 0.8], [240, -0.8]], 620],
  ["x", [[235, 0.4]], 500],
  ["y", [[75, 0.7], [150, -0.7], [235, 0.7]], 620],
]) {
  test(`a held finger can sort after ${offsets.length} small ${axis} movements (${stall} ms stall)`, async t => {
    await withTemplatePair(t, async ({send, evaluate, touch, arts, beforePeople, state}) => {
      await send("Emulation.setTouchEmulationEnabled", {enabled: true});
      if (stall) await stallOnTouchDown(evaluate, 55, stall);
      await touch("touchStart", arts);
      const samples = offsets.map(([at, offset]) => [at, axis === "x" ? offset : 0, axis === "y" ? offset : 0]);
      samples.push([375, beforePeople.x - arts.x, beforePeople.y - arts.y]);
      await moveFinger(touch, arts, samples);
      await touch("touchEnd");
      const result = await state();
      assert.deepEqual(result.saved, ["功法", "人物"]);
      assert.equal(result.writes, 1);
      assert.equal(result.selected, "人物");
      assert.equal(result.menu, false);
    });
  });
}

test("a held finger with in-place jitter can build up to the drag threshold", async t => {
  await withTemplatePair(t, async ({send, touch, arts, beforePeople, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", arts);
    await moveFinger(touch, arts, [[55, 0, .6], [115, 0, -.8], [175, 0, 1], [235, 0, -1.2], [295, 0, 1.4],
      [365, 0, -2], [391, 0, -3], [420, 0, -5], [444, 0, beforePeople.y - arts.y]]);
    await touch("touchEnd");
    const result = await state();
    assert.deepEqual(result.saved, ["功法", "人物"]);
    assert.equal(result.writes, 1);
    assert.equal(result.selected, "人物");
    assert.equal(result.menu, false);
  });
});

test("a finger shaking in place on both axes can open the template menu", async t => {
  await withTemplatePair(t, async ({send, touch, arts, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", arts);
    const samples = Array.from({length: 12}, (_, index) => {
      const offset = (index % 2 ? -1 : 1) * (0.8 + index / 10);
      return [(index + 1) * 45, offset, -offset];
    });
    await moveFinger(touch, arts, samples);
    await waitFor(async () => (await state()).menu, "Diagonal jitter close to the press cancelled its menu", 1500);
    await touch("touchEnd");
    const result = await state();
    assert.equal(result.writes, 0);
    assert.equal(result.selected, "人物");
  });
});

test("a long press after slow initial drift still opens the source template menu", async t => {
  await withTemplatePair(t, async ({send, touch, arts, state, evaluate}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", arts);
    await moveFinger(touch, arts, [[100, 2, 0], [240, 4, 0], [385, 6, 0]]);
    await waitFor(async () => (await state()).menu, "The menu was never retried after the finger came to rest", 1500);
    assert.equal(await evaluate("document.querySelector('[role=menu]').getAttribute('aria-label')"), "功法资产模板操作");
    await delay(560);
    await touch("touchEnd");
    const result = await state();
    assert.equal(result.selected, "人物");
    assert.equal(result.writes, 0);
    assert.equal(result.menu, true, "the menu must remain available when the finger lifts");
    await evaluate("[...document.querySelectorAll('[role=menuitem]')].find(item => item.textContent === '模板设置').click()");
    await waitFor(() => evaluate("document.querySelector('.asset-template-settings h1')?.textContent === '功法 · 模板设置'"),
      "The deferred menu did not act on the held template", 1500);
  });
});

test("Escape during a deferred touch menu prevents both opening and clicking", async t => {
  await withTemplatePair(t, async ({send, touch, escape, arts, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", arts);
    await moveFinger(touch, arts, [[100, 2, 0], [240, 4, 0], [385, 6, 0]]);
    await delay(140);
    await escape();
    await delay(330);
    await touch("touchEnd");
    const cancelled = await state();
    assert.equal(cancelled.menu, false);
    assert.equal(cancelled.writes, 0);
    assert.equal(cancelled.selected, "人物");
    await touch("touchStart", arts);
    await touch("touchEnd");
    await waitFor(async () => (await state()).heading === "功法", "The next tap should open its row");
  });
});

test("a competing long press cannot turn into a click underneath a mouse drag", async t => {
  await withTemplatePair(t, async ({send, point, mouse, touch, arts, beforePeople, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await mouse("mousePressed", arts, 1);
    await mouse("mouseMoved", beforePeople, 1);
    await touch("touchStart", await point("未分类对象"));
    await delay(650);
    await touch("touchEnd");
    const pending = await state();
    assert.equal(pending.menu, false);
    assert.equal(pending.before, "人物");
    assert.equal(pending.selected, "人物", "lifting a rejected long press must not click the pinned row");
    await mouse("mouseReleased", beforePeople, 0);
    await waitFor(async () => (await state()).saved[0] === "功法", "The mouse did not retain its drop");
  });
});

test("a single template keeps its long-press menu after slight movement", async t => {
  await withTemplateList(t, "asset-records", async ({send, touch, arts, state, escape}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    assert.deepEqual((await state()).order, ["功法"]);
    await touch("touchStart", arts);
    await delay(310);
    await touch("touchMove", {...arts, x: arts.x + 5});
    await waitFor(async () => (await state()).menu, "Movement within a single row cancelled its menu", 1500);
    await touch("touchEnd");
    await escape();
    assert.equal((await state()).writes, 0);
  });
});

test("small mouse drift on a fixed template row still opens it", async t => {
  await withTemplatePair(t, async ({point, mouse, arts, state}) => {
    const pinned = await point("未分类对象");
    const release = {...pinned, x: pinned.x + 6};
    await mouse("mousePressed", pinned, 1);
    await mouse("mouseMoved", release, 1);
    await mouse("mouseReleased", release, 0);
    await waitFor(async () => (await state()).heading === "未分类对象", "Small movement on the fixed row lost its click", 1500);
    await mouse("mousePressed", pinned, 1);
    await mouse("mouseMoved", arts, 1);
    await mouse("mouseReleased", arts, 0);
    assert.equal((await state()).selected, "未分类对象");
    assert.equal((await state()).writes, 0);
  });
});

for (const owner of ["touch", "mouse"]) {
  test(`an independent click on an unmoved row survives a ${owner} drop`, async t => {
    await withTemplatePair(t, async ({send, point, mouse, touch, arts, beforePeople, state}) => {
      await send("Emulation.setTouchEmulationEnabled", {enabled: true});
      const mouseRow = {
        down: p => mouse("mousePressed", p, 1), move: p => mouse("mouseMoved", p, 1), up: p => mouse("mouseReleased", p, 0),
      };
      const touchRow = {
        down: p => touch("touchStart", p), move: p => touch("touchMove", p), up: () => touch("touchEnd"),
      };
      const [drag, tap] = owner === "touch" ? [touchRow, mouseRow] : [mouseRow, touchRow];
      async function startDrag(source, target, name) {
        await drag.down(source);
        if (owner === "touch") await delay(300);
        await drag.move(target);
        await waitFor(async () => (await state()).before === name, "Missing first device's drop target");
      }
      const pinned = await point("未分类对象");
      await startDrag(arts, beforePeople, "人物");
      await tap.down(pinned);
      await drag.up(beforePeople);
      await waitFor(async () => (await state()).saved[0] === "功法", "The first device did not save");
      assert.deepEqual(await point("未分类对象"), pinned);
      await tap.up(pinned);
      await waitFor(async () => (await state()).heading === "未分类对象", "The second device's click was lost", 1500);
      assert.equal((await state()).writes, 1);

      // Moving the originally pressed row away must not click the row now under that device.
      const beforeArts = await point("功法", 0.2);
      const onArts = await point("功法");
      await startDrag(await point("人物"), beforeArts, "功法");
      await tap.down(onArts);
      await drag.up(beforeArts);
      await waitFor(async () => (await state()).saved[0] === "人物", "The return drop did not save");
      assert.deepEqual(await point("人物"), onArts);
      await tap.up(onArts);
      assert.equal((await state()).selected, "未分类对象");
      await tap.down(onArts);
      await tap.up(onArts);
      await waitFor(async () => (await state()).heading === "人物", "A new tap on the moved row must work");
      assert.equal((await state()).writes, 2);
    });
  });
}

for (const finger of ["held drag", "ordinary swipe"]) {
  test(`a competing ${finger} preserves the mouse's chosen template insertion`, async t => {
    await withTemplateList(t, "asset-template-workspace-gestures", async ({send, point, mouse, touch, state}) => {
      await send("Emulation.setTouchEmulationEnabled", {enabled: true});
      const src = await point("模板4"), target = await point("模板8", .2), contact = await point("模板12");
      const initial = await state();
      await mouse("mousePressed", src, 1);
      await mouse("mouseMoved", target, 1);
      await waitFor(async () => (await state()).before === "模板8", "Missing the mouse's insertion mark");
      await touch("touchStart", contact);
      if (finger === "held drag") await delay(300);
      await moveFinger(touch, contact, [[20, 0, -6], [55, 0, -40], [90, 0, -85], [125, 0, -125]]);
      await touch("touchEnd");
      const pending = await state();
      assert.equal(pending.before, "模板8");
      assert.equal(pending.writes, 0);
      assert.equal(pending.scroll > initial.scroll, finger === "ordinary swipe", "only a free swipe should scroll");
      // The mouse never moved vertically or chose another target after the swipe.
      await mouse("mouseReleased", {...target, x: target.x + 1}, 0);
      const expected = initial.order.filter(name => name !== "模板4");
      expected.splice(expected.indexOf("模板8"), 0, "模板4");
      await waitFor(async () => (await state()).writes === 1, "Missing the mouse's drop", 1500);
      const result = await state();
      assert.deepEqual(result.saved, expected);
      assert.equal(result.selected, initial.selected);
    });
  });
}

test("opening the template touch menu releases the row without selecting or reordering it", async t => {
  await withTemplatePair(t, async ({send, touch, arts, beforePeople, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", arts);
    await waitFor(async () => (await state()).menu, "A stationary long press did not open the template menu");
    await touch("touchMove", beforePeople);
    await touch("touchEnd");
    const result = await state();
    assert.deepEqual(result.saved, ["人物", "功法"]);
    assert.equal(result.writes, 0, "lifting the finger outside the menu must not save an order");
    assert.equal(result.selected, "人物");
  });
});

test("an accepted template touch drag keeps priority over the long-press menu", async t => {
  await withTemplatePair(t, async ({send, touch, arts, beforePeople, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", arts);
    await new Promise(resolve => setTimeout(resolve, 300));
    await touch("touchMove", {...arts, y: arts.y - 6});
    await new Promise(resolve => setTimeout(resolve, 300));
    assert.equal((await state()).menu, false, "the menu must stay closed after the drag has started");
    await touch("touchMove", beforePeople);
    await waitFor(async () => (await state()).preview, "Missing touch insertion marker");
    await touch("touchEnd");
    await waitFor(async () => (await state()).saved[0] === "功法", "The held template did not move");
    assert.equal((await state()).selected, "人物");
  });
});

test("a second finger landing outside the template list immediately cancels a pending drop", async t => {
  await withTemplatePair(t, async ({send, evaluate, touch, arts, beforePeople, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 2});
    const target = {...beforePeople, id: 1};
    const outsideX = await evaluate("document.querySelector('.asset-navigation').getBoundingClientRect().right + 20");
    await touch("touchStart", {...arts, id: 1});
    await delay(300);
    await touch("touchMove", target);
    await waitFor(async () => (await state()).preview, "The first finger did not reach a valid drop target");
    await touch("touchStart", target, {x: outsideX, y: target.y, id: 2});
    const withBothDown = await state();
    await touch("touchEnd");
    const released = await state();
    assert.equal(released.writes, 0, "lifting both fingers without moving must not commit the drop");
    assert.deepEqual(released.saved, ["人物", "功法"]);
    assert.equal(released.selected, "人物");
    assert.equal(withBothDown.preview, false, "the marker must disappear as soon as the second finger lands");
  });
});

test("Escape during a held template drag also cancels that touch's pending menu", async t => {
  await withTemplatePair(t, async ({send, touch, escape, arts, beforePeople, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", arts);
    await delay(300);
    await touch("touchMove", {...arts, x: arts.x + 6});
    await escape();
    await delay(550);
    assert.equal((await state()).menu, false, "the cancelled touch must not open a menu while still held");
    await touch("touchEnd");
    const cancelled = await state();
    assert.equal(cancelled.menu, false);
    assert.equal(cancelled.selected, "人物");
    assert.equal(cancelled.writes, 0);

    await touch("touchStart", arts);
    await touch("touchEnd");
    await waitFor(async () => (await state()).heading === "功法", "A fresh tap did not open the template", 3000);
    await touch("touchStart", beforePeople);
    await waitFor(async () => (await state()).menu, "A fresh long press did not open its menu", 3000);
    await touch("touchEnd");
  });
});

test("Escape dismisses the browser-generated contextmenu for the same template long press", async t => {
  await withTemplatePair(t, async ({send, evaluate, escape, state}) => {
    await send("Emulation.setDeviceMetricsOverride", {width: 1440, height: 900, deviceScaleFactor: 1, mobile: true});
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    const arts = await pointOnTemplate(evaluate, "功法");
    await evaluate(`document.addEventListener('contextmenu', event => {
      if (event.isTrusted && event.pointerType === 'touch') window.sawNativeTouchMenu = true;
    }, {capture: true, once: true})`);
    await evaluate(`document.addEventListener('touchstart', () => { window.templateTouchStarted = true; }, {capture: true, once: true})`);
    const hold = () => send("Input.synthesizeTapGesture", {...arts, duration: 950, gestureSourceType: "touch"});
    const cancelWhileHeld = async () => {
      await waitFor(() => evaluate("window.templateTouchStarted"), "The touch did not start");
      await escape();
    };
    await Promise.all([hold(), cancelWhileHeld()]);
    assert.equal(await evaluate("window.sawNativeTouchMenu"), true, "exercise the browser's native long-press event");
    const cancelled = await state();
    assert.equal(cancelled.menu, false, "the native menu must not reopen after Escape");
    assert.equal(cancelled.selected, "人物");
    assert.equal(cancelled.writes, 0);
    await hold();
    await waitFor(async () => (await state()).menu, "A new long press must still open its menu");
  });
});

test("releasing the primary mouse button finishes template interaction even while the middle button is down", async t => {
  await withTemplatePair(t, async ({mouse, evaluate, arts, beforePeople, state}) => {
    await mouse("mousePressed", arts, 1);
    await mouse("mousePressed", arts, 5, "middle");
    await mouse("mouseReleased", arts, 4);
    assert.equal(await evaluate(`getComputedStyle(document.elementFromPoint(${arts.x}, ${arts.y})).cursor`), "pointer");
    await mouse("mouseMoved", beforePeople, 4, "middle");
    await mouse("mouseReleased", beforePeople, 0, "middle");
    const click = await state();
    assert.equal(click.selected, "功法", "the left-button click still opens the template");
    assert.equal(click.writes, 0, "moving the middle button alone must not reorder rows");

    await mouse("mousePressed", arts, 1);
    await mouse("mouseMoved", beforePeople, 1);
    await mouse("mousePressed", beforePeople, 5, "middle");
    await mouse("mouseReleased", beforePeople, 4);
    await waitFor(async () => (await state()).saved[0] === "功法", "The drop must commit when the left button is released");
    await mouse("mouseMoved", arts, 4, "middle");
    await mouse("mouseReleased", arts, 0, "middle");
    assert.equal((await state()).writes, 1, "the second release must not commit another drop");
  });
});

test("a fresh left press can click and drag templates while the middle button stays held", async t => {
  await withTemplatePair(t, async ({mouse, evaluate, arts, beforePeople, state}) => {
    await mouse("mousePressed", arts, 1);
    await mouse("mouseMoved", beforePeople, 1);
    await mouse("mousePressed", beforePeople, 5, "middle");
    await mouse("mouseReleased", beforePeople, 4);
    await waitFor(async () => (await state()).saved[0] === "功法", "The initial drop did not save");
    assert.equal((await state()).selected, "人物");

    const movedArts = await pointOnTemplate(evaluate, "功法");
    await mouse("mouseMoved", movedArts, 4, "middle");
    await mouse("mousePressed", movedArts, 5);
    await mouse("mouseReleased", movedArts, 4);
    await waitFor(async () => (await state()).heading === "功法", "The next left click did not open the template", 3000);
    assert.equal((await state()).writes, 1);

    const people = await pointOnTemplate(evaluate, "人物");
    const beforeArts = await pointOnTemplate(evaluate, "功法", 0.2);
    await mouse("mouseMoved", people, 4, "middle");
    await mouse("mousePressed", people, 5);
    await mouse("mouseMoved", beforeArts, 5);
    await mouse("mouseReleased", beforeArts, 4);
    await mouse("mouseReleased", beforeArts, 0, "middle");
    await waitFor(async () => (await state()).saved[0] === "人物", "The next left drag did not save", 3000);
    const result = await state();
    assert.equal(result.selected, "功法");
    assert.equal(result.writes, 2);
  });
});

test("a touch tap with slight drift still opens the template", async t => {
  await withTemplatePair(t, async ({send, touch, arts, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", arts);
    await touch("touchMove", {...arts, x: arts.x + 6});
    await touch("touchEnd");
    await waitFor(async () => (await state()).heading === "功法", "The browser-recognized tap did not open the template", 3000);
    const result = await state();
    assert.equal(result.selected, "功法");
    assert.equal(result.writes, 0);
  });
});

test("a template touch can drift slightly before holding and dragging", async t => {
  await withTemplatePair(t, async ({send, evaluate, touch, arts, beforePeople, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", arts);
    await touch("touchMove", {...arts, x: arts.x + 6});
    await delay(300);
    await touch("touchMove", beforePeople);
    await waitFor(async () => (await state()).preview, "Early finger jitter prevented the held drag", 3000);
    assert.equal((await state()).writes, 0);
    await touch("touchEnd");
    await waitFor(async () => (await state()).saved[0] === "功法", "The drop after jitter did not save");
    const dropped = await state();
    assert.equal(dropped.writes, 1);
    assert.equal(dropped.selected, "人物");
    assert.equal(dropped.menu, false);

    const movedArts = await pointOnTemplate(evaluate, "功法");
    await touch("touchStart", movedArts);
    await touch("touchMove", {...movedArts, x: movedArts.x + 6});
    await delay(300);
    await touch("touchEnd");
    await waitFor(async () => (await state()).heading === "功法", "Lifting without another move must still allow a tap", 3000);
    assert.equal((await state()).writes, 1);
  });
});

test("cancelled template presses stay cancelled when mouse and touchscreen input overlap", async t => {
  await withTemplatePair(t, async ({send, evaluate, mouse, touch, escape, arts, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 2});
    const pinned = await pointOnTemplate(evaluate, "未分类对象");
    await mouse("mousePressed", arts, 1);
    await mouse("mouseMoved", {...arts, x: arts.x + 6}, 1);
    await escape();
    await touch("touchStart", pinned);
    await mouse("mouseReleased", arts, 0);
    assert.equal((await state()).selected, "人物", "lifting the cancelled mouse must not open its template");
    await touch("touchMove", {...pinned, y: pinned.y - 40});
    await touch("touchEnd");

    await touch("touchStart", arts);
    await escape();
    await mouse("mousePressed", pinned, 1);
    await mouse("mouseReleased", pinned, 0);
    await waitFor(async () => (await state()).selected === "未分类对象", "The independent mouse click must still open its row");
    await touch("touchEnd");
    assert.equal((await state()).selected, "未分类对象", "lifting the cancelled finger must not take selection back");

    await mouse("mousePressed", arts, 1);
    await mouse("mouseReleased", arts, 0);
    await waitFor(async () => (await state()).heading === "功法", "A fresh mouse click was suppressed");
    await touch("touchStart", pinned);
    await touch("touchEnd");
    await waitFor(async () => (await state()).selected === "未分类对象", "A fresh touchscreen tap was suppressed");
    assert.equal((await state()).writes, 0);
  });
});

test("a continuous touch swipe scrolls the template list without reordering it", async t => {
  await withTemplateList(t, "asset-template-workspace-sort", async ({send, point, state, touch}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    // Move from the start, then accelerate past the browser's pan threshold.
    const path = [[35, 2], [75, 4], [115, 6], [155, 8], [195, 10], [230, 12], [270, 14], [305, 18], [340, 30], [375, 45], [410, 71]];
    for (const pace of [1, 1.5]) {
      const start = await point("模板8");
      const before = await state();
      await touch("touchStart", start);
      const started = performance.now();
      for (const [at, distance] of path) {
        await delay(Math.max(0, started + at * pace - performance.now()));
        await touch("touchMove", {...start, y: start.y - distance});
      }
      await touch("touchEnd");
      const result = await state();
      assert.equal(result.writes, before.writes, "a continuous swipe must never submit a template save");
      assert.deepEqual(result.order, before.order);
      assert.deepEqual(result.saved, before.saved);
      assert.equal(result.selected, before.selected);
      assert.equal(result.menu, false);
      assert.equal(result.preview, false);
      await waitFor(async () => (await state()).scroll > before.scroll, "The swipe did not scroll the list", 3000);
    }
  });
});

test("overlapping template presses distinguish a mouse drag and a held touch drag independently", async t => {
  await withTemplatePair(t, async ({send, point, mouse, touch, escape, arts, beforePeople, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    await touch("touchStart", beforePeople);
    await mouse("mousePressed", arts, 1);
    await mouse("mouseMoved", beforePeople, 1);
    await mouse("mouseMoved", arts, 1);
    await mouse("mouseReleased", arts, 0);
    assert.equal((await state()).selected, "人物", "dragging out and back must not click the source");
    await touch("touchEnd");
    assert.equal((await state()).writes, 0);

    await mouse("mousePressed", beforePeople, 1);
    await touch("touchStart", arts);
    await mouse("mouseReleased", beforePeople, 0);
    await delay(300);
    await touch("touchMove", beforePeople);
    await waitFor(async () => (await state()).preview, "The remaining finger could not start its drag", 3000);
    await touch("touchEnd");
    await waitFor(async () => (await state()).saved[0] === "功法", "The touch drop did not persist");
    const result = await state();
    assert.equal(result.writes, 1);
    assert.equal(result.selected, "人物");

    // A mouse context menu takes focus even if a finger is still on another row.
    await touch("touchStart", await point("功法"));
    const people = await point("人物");
    await mouse("mousePressed", people, 2, "right");
    await mouse("mouseReleased", people, 0, "right");
    await waitFor(async () => (await state()).menu, "The independent right-click did not open its menu");
    await escape();
    await waitFor(async () => !(await state()).menu, "A pending touch consumed Escape from the open menu", 3000);
    await delay(540);
    assert.equal((await state()).menu, false, "the older touch must not reopen the menu");
    await touch("touchEnd");
    assert.equal((await state()).selected, "人物");
  });
});

test("the first active template drag owns the preview and saves once across input devices", async t => {
  await withTemplatePair(t, async ({send, point, mouse, touch, arts, beforePeople, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    const pinned = await point("未分类对象");
    await mouse("mousePressed", pinned, 1);
    await mouse("mouseReleased", pinned, 0);
    await waitFor(async () => (await state()).selected === "未分类对象", "The pinned row did not open");

    await touch("touchStart", arts);
    await delay(300);
    await touch("touchMove", beforePeople);
    await waitFor(async () => (await state()).preview, "The touch drag did not reach its drop target");
    await mouse("mousePressed", beforePeople, 1);
    await mouse("mouseMoved", arts, 1);
    await mouse("mouseMoved", beforePeople, 1);
    await mouse("mouseReleased", beforePeople, 0);
    const pending = await state();
    assert.equal(pending.preview, true, "the second drag must leave the first insertion marker in place");
    assert.equal(pending.selected, "未分类对象");
    assert.equal(pending.writes, 0);
    await touch("touchEnd");
    await waitFor(async () => (await state()).saved[0] === "功法", "The original drag did not commit");
    const result = await state();
    assert.equal(result.writes, 1);
    assert.equal(result.selected, "未分类对象");
  });
});

test("a wheel scroll under a held finger does not open the template at release", async t => {
  await withTemplateList(t, "asset-template-workspace-sort", async ({send, evaluate, point, state, touch}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    const contact = await point("模板8");
    const before = await state();
    await touch("touchStart", contact);
    await send("Input.dispatchMouseEvent", {type: "mouseWheel", ...contact, deltaX: 0, deltaY: 280});
    const underFinger = await waitFor(async () => {
      const name = await evaluate(`document.elementFromPoint(${contact.x}, ${contact.y})?.closest('.asset-type-entry')?.querySelector('strong')?.textContent`);
      return name && name !== "模板8" && name;
    }, "The wheel did not move a different row under the finger");
    await touch("touchEnd");
    assert.equal((await state()).selected, before.selected, "lifting must not click the row moved under the finger");
    await touch("touchStart", contact);
    await touch("touchEnd");
    await waitFor(async () => (await state()).heading === underFinger, "A fresh tap must open the row under the finger");
    assert.equal((await state()).writes, 0);
  });
});

test("Escape cancels a pending long press with just one template", async t => {
  await withTemplateList(t, "asset-records", async ({send, touch, escape, arts, state}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    assert.deepEqual((await state()).order, ["功法"]);
    await touch("touchStart", arts);
    await delay(120);
    await escape();
    await delay(540);
    assert.equal((await state()).menu, false, "the cancelled long press must not open a menu while the finger stays down");
    await touch("touchEnd");
    await touch("touchStart", arts);
    await waitFor(async () => (await state()).menu, "A new long press on a single template must still open its menu", 3000);
    await touch("touchEnd");
    assert.equal((await state()).writes, 0);
  });
});

test("only a held mouse changes the template cursor when a touchscreen is in use", async t => {
  await withTemplatePair(t, async ({send, evaluate, mouse, touch, arts, beforePeople}) => {
    await send("Emulation.setTouchEmulationEnabled", {enabled: true});
    const cursor = () => evaluate(`getComputedStyle(document.elementFromPoint(${arts.x}, ${arts.y})).cursor`);
    await touch("touchStart", beforePeople);
    await mouse("mouseMoved", arts, 0);
    assert.equal(await cursor(), "pointer", "touch alone must leave the hovering mouse cursor alone");
    await mouse("mousePressed", arts, 1);
    assert.equal(await cursor(), "grabbing");
    await touch("touchEnd");
    assert.equal(await cursor(), "grabbing", "lifting the finger must preserve the held mouse cursor");
    await mouse("mouseReleased", arts, 0);
    assert.equal(await cursor(), "pointer");
  });
});

test("template drop targets stay local when the layout places the sidebar inside another list item", async t => {
  await withTemplatePair(t, async ({evaluate, mouse, arts, beforePeople, state}) => {
    await evaluate(`(() => {
      const root = document.getElementById('root');
      const list = document.createElement('ul'), item = document.createElement('li');
      list.style.display = item.style.display = 'contents';
      root.before(list);
      list.append(item);
      item.append(root);
    })()`);
    const pinned = await pointOnTemplate(evaluate, "未分类对象");
    await mouse("mousePressed", arts, 1);
    await mouse("mouseMoved", pinned, 1);
    await mouse("mouseReleased", pinned, 0);
    assert.equal((await state()).writes, 0, "the unclassified row is still pinned");
    await mouse("mousePressed", arts, 1);
    await mouse("mouseMoved", beforePeople, 1);
    await waitFor(async () => (await state()).preview, "Missing preview before the release");
    await mouse("mouseReleased", pinned, 0);
    assert.equal((await state()).writes, 0, "the pinned row must reject a release even after a valid preview");
    await mouse("mousePressed", arts, 1);
    await mouse("mouseMoved", beforePeople, 1);
    await mouse("mouseReleased", beforePeople, 0);
    await waitFor(async () => (await state()).saved[0] === "功法", "The outer list blocked a valid template drop", 3000);
    const result = await state();
    assert.equal(result.selected, "人物");
    assert.equal(result.writes, 1);
  });
});

test("whole template rows distinguish clicks from drags and persist the dropped order", async t => {
  await withProjectPage(t, "asset-template-workspace-sort", async ({send, evaluate, pageErrors}) => {
    const nav = "document.querySelector('.asset-navigation')";
    const names = "[...document.querySelectorAll('.asset-type-name')].map(el => el.textContent)";
    const disk = "window.__projectFixture.readJson('.lodestory/assets/templates.json').map(item => item.name)";
    const writes = "window.__projectFixture.calls().filter(call => call.command === 'save_project_file' && call.path === '.lodestory/assets/templates.json').length";
    const entry = ".asset-type-entry";
    const selected = `${nav}.querySelector('[aria-pressed=true] .asset-type-name')?.textContent`;
    const {mouse, touch} = templatePointerInput(send);
    const cursorAt = ({x, y}) => evaluate(`getComputedStyle(document.elementFromPoint(${x}, ${y})).cursor`);
    const pointAt = (name, selector = entry, height = 0.5, scroll = false) => evaluate(`(() => {
      const row = [...document.querySelectorAll('.asset-type-list li')].find(li => li.querySelector('.asset-type-name').textContent === ${JSON.stringify(name)});
      const target = row.querySelector(${JSON.stringify(selector)});
      if (${scroll}) target.scrollIntoView({block: "nearest"});
      const rect = target.getBoundingClientRect();
      return {x: rect.left + rect.width / 2, y: rect.top + rect.height * ${height}};
    })()`);
    async function begin(name, selector = entry) {
      const point = await pointAt(name, selector, 0.5, true);
      await mouse("mouseMoved", point, 0);
      await mouse("mousePressed", point, 1);
      return point;
    }
    async function openProject() {
      await clickButton(evaluate, "打开项目 测试故事");
      await waitFor(() => evaluate(`Boolean(document.querySelector('.layout-activitybar button[aria-label="资产管理"]'))`), "Missing sidebar");
      if (!await evaluate(`${nav}?.getBoundingClientRect().height > 0`)) await clickButton(evaluate, "资产管理");
      await waitFor(() => evaluate(`(${names}).length === 33 && ${nav}.getBoundingClientRect().height > 0`), "Missing templates");
    }

    await openProject();
    const original = await evaluate(disk);
    assert.equal(await evaluate(`${nav}.querySelector('li:last-child button').hasAttribute('data-sortable')`), false);
    assert.equal(await evaluate(`(() => {
      const row = ${nav}.querySelector('li');
      const title = ${nav}.closest('aside').querySelector('.ui-select-value');
      return row.children.length === 1 && row.firstElementChild.getBoundingClientRect().left === row.getBoundingClientRect().left
        && Math.abs(row.querySelector('.asset-type-name').getBoundingClientRect().left - title.getBoundingClientRect().left) <= 1;
    })()`), true, "the button fills its row and the template text aligns with the sidebar title");

    const click = await pointAt("功法", ".asset-type-count", 0.5, true);
    await mouse("mouseMoved", click, 0);
    assert.equal(await cursorAt(click), "pointer", "hovering a template uses the standard button pointer");
    await mouse("mousePressed", click, 1);
    assert.equal(await cursorAt(click), "grabbing", "the cursor changes as soon as the button is held");
    const jitter = {...click, x: click.x + 3};
    await mouse("mouseMoved", jitter, 1);
    assert.notEqual(await evaluate(selected), "功法", "pressing the row does not navigate");
    await mouse("mouseReleased", jitter, 0);
    assert.equal(await cursorAt(jitter), "pointer", "release restores the pointer");
    await waitFor(() => evaluate(`${selected} === '功法' && document.querySelector('.asset-records-heading h1')?.textContent === '功法'`),
      "A release below the drag threshold did not open the template");

    const namePoint = await begin("模板3", ".asset-type-name");
    await mouse("mouseMoved", {...namePoint, x: namePoint.x + 4}, 1);
    await mouse("mouseReleased", namePoint, 0);
    assert.equal(await evaluate(selected), "功法", "a four-pixel drag returning to its starting row must not click it");
    assert.equal(await evaluate(writes), 0);
    await send("Input.dispatchKeyEvent", {type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r"});
    await send("Input.dispatchKeyEvent", {type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13});
    await waitFor(() => evaluate(`${selected} === '模板3'`), "Enter did not open the focused row after a drag");
    const settings = await pointOnTemplate(evaluate, "人物");
    await send("Input.dispatchMouseEvent", {...settings, type: "mousePressed", button: "right", clickCount: 1});
    await send("Input.dispatchMouseEvent", {...settings, type: "mouseReleased", button: "right", clickCount: 1});
    const settingsAction = "[...document.querySelectorAll('[role=menuitem]')].find(el => el.textContent === '模板设置')";
    await waitFor(() => evaluate(`Boolean(${settingsAction})`), "Missing template settings action");
    await evaluate(`${settingsAction}.click()`);
    const first = await pointAt("人物", entry, 0.2);
    const marker = `${nav}.querySelector('[data-drop-edge]')`;
    const startAtFirst = async () => {
      await begin("模板4", ".asset-type-count");
      await mouse("mouseMoved", first, 1);
      await waitFor(() => evaluate(`${marker}?.querySelector('.asset-type-name').textContent === '人物'`), "Missing first-position marker");
    };
    await startAtFirst();
    assert.equal(await cursorAt(first), "grabbing", "dragging across other rows keeps the grabbing cursor");
    assert.equal(await evaluate(writes), 0, "previewing a drop does not write");
    if (process.env.LODESTORY_UI_SCREENSHOTS) {
      const shot = await send("Page.captureScreenshot", {format: "png"});
      await mkdir(process.env.LODESTORY_UI_SCREENSHOTS, {recursive: true});
      await writeFile(path.join(process.env.LODESTORY_UI_SCREENSHOTS, "asset-template-drag.png"), Buffer.from(shot.data, "base64"));
    }
    await send("Input.dispatchKeyEvent", {type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27});
    await send("Input.dispatchKeyEvent", {type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27});
    assert.equal(await cursorAt(first), "pointer", "cancelling the drag restores the pointer");
    await mouse("mouseReleased", await pointAt("模板4"), 0);
    assert.equal(await evaluate(`Boolean(${marker})`), false);
    assert.equal(await evaluate(selected), "人物", "releasing on the source after Escape must not navigate");
    await startAtFirst();
    await mouse("mouseReleased", {x: 900, y: first.y}, 0);
    assert.deepEqual(await evaluate(names), [...original, "未分类对象"]);
    assert.equal(await evaluate(writes), 0, "Escape and releasing outside both cancel");

    await startAtFirst();
    await mouse("mouseReleased", first, 0);
    const retry = `${nav}.querySelector('[role=alert] button')`;
    await waitFor(() => evaluate(`${retry}?.textContent === '重试' && !${retry}.disabled`), "Missing save retry");
    const moved = ["模板4", ...original.filter(name => name !== "模板4")];
    assert.deepEqual(await evaluate(names), [...moved, "未分类对象"]);
    assert.deepEqual(await evaluate(disk), original);
    await evaluate(`${retry}.click()`);
    await waitFor(() => evaluate(`(${disk})[0] === '模板4' && !${retry}`), "Retry did not persist the draft");
    assert.equal(await evaluate(writes), 2);

    await begin("模板4", ".asset-type-name");
    const bottom = await evaluate(`(() => { const r = ${nav}.getBoundingClientRect(); return {x: r.left + r.width / 2, y: r.bottom - 5}; })()`);
    await mouse("mouseMoved", bottom, 1);
    await waitFor(() => evaluate(`${nav}.scrollHeight - ${nav}.clientHeight - ${nav}.scrollTop <= 1`),
      "Holding near the edge did not scroll past the pinned row to the bottom");
    const last = await pointAt("模板32", entry, 0.8);
    await mouse("mouseMoved", last, 1);
    await waitFor(() => evaluate(`${marker}?.dataset.dropEdge === 'after' && ${marker}.querySelector('.asset-type-name').textContent === '模板32'`),
      "The final template did not show the end-of-list insertion marker");
    await mouse("mouseReleased", last, 0);
    const final = [...original.filter(name => name !== "模板4"), "模板4"];
    await waitFor(() => evaluate(`(${disk}).at(-1) === '模板4'`), "Missing end-of-list save");
    assert.deepEqual(await evaluate(names), [...final, "未分类对象"]);
    assert.equal(await evaluate("document.querySelector('.asset-template-settings h1').textContent"), "人物 · 模板设置");
    assert.equal(await evaluate(`${nav}.querySelector('[aria-pressed=true] .asset-type-name').textContent`), "人物");

    await begin("模板4");
    await mouse("mouseMoved", await pointAt("模板32", entry, 0.2), 1);
    await waitFor(() => evaluate(`Boolean(${marker})`), "Missing marker before leaving the project");
    await evaluate("document.querySelector('[data-toolbar-project-trigger]').click()");
    const leave = "[...document.querySelectorAll('[data-toolbar-menu-item]')].find(el => el.textContent === '返回欢迎页')";
    await waitFor(() => evaluate(`Boolean(${leave})`), "Missing project menu");
    await evaluate(`${leave}.click()`);
    await waitFor(() => evaluate(`Boolean(document.querySelector('button[aria-label="打开项目 测试故事"]'))`), "Could not leave mid-drag");
    await mouse("mouseReleased", last, 0);
    await openProject();
    assert.deepEqual(await evaluate(names), [...final, "未分类对象"]);
    assert.equal(await evaluate(writes), 3, "leaving mid-drag discards the preview");

    await send("Emulation.setTouchEmulationEnabled", {enabled: true, maxTouchPoints: 2});
    const tap = await pointAt("功法", ".asset-type-count", 0.5, true);
    await touch("touchStart", tap);
    await touch("touchEnd");
    await waitFor(() => evaluate(`${selected} === '功法'`), "Tapping the count did not open the template");

    const heldRow = await pointAt("模板6", entry, 0.5, true);
    const touchTarget = await pointAt("人物", entry, 0.2);
    await touch("touchStart", heldRow);
    await new Promise(resolve => setTimeout(resolve, 300));
    await touch("touchMove", touchTarget);
    await waitFor(() => evaluate(`${marker}?.querySelector('.asset-type-name').textContent === '人物'`), "A held touch did not start sorting");
    await touch("touchEnd");
    await waitFor(() => evaluate(`(${disk})[0] === '模板6'`), "Releasing the held row did not save the new order");
    assert.equal(await evaluate(selected), "功法");

    const swipe = await pointAt("模板8", entry, 0.5, true);
    const initialScroll = await evaluate(`${nav}.scrollTop`);
    await send("Input.synthesizeScrollGesture", {
      ...swipe, gestureSourceType: "touch", yDistance: -80, speed: 650, preventFling: true,
    });
    await waitFor(() => evaluate(`${nav}.scrollTop > ${initialScroll}`), "An immediate touch swipe did not scroll the sidebar");
    assert.equal(await evaluate(writes), 4);
    assert.equal(await evaluate(selected), "功法");
    assert.deepEqual(pageErrors, []);
  });
});

test("template reorder saves the standalone template list without rewriting asset data", async t => {
  await withProjectPage(t, "asset-template-workspace", async ({send, evaluate, pageErrors}) => {
    await clickButton(evaluate, "打开项目 测试故事");
    await waitFor(() => evaluate(`Boolean(document.querySelector('.layout-activitybar button[aria-label="资产管理"]'))`),
      "Asset management navigation did not appear.");
    await clickButton(evaluate, "资产管理");
    const templateStatus = await waitFor(() => evaluate(`(() => {
      const list = document.querySelector(".asset-type-list");
      if (list?.querySelector('[aria-label^="人物"]') && list?.querySelector('[aria-label^="功法"]')) return "ready";
      const alert = document.querySelector('.asset-navigation [role="alert"]');
      if (alert) return "error: " + alert.textContent;
      const message = document.querySelector('.asset-navigation [role="status"]');
      return message ? message.textContent : null;
    })()`), "Standalone template records did not load.");
    assert.equal(templateStatus, "ready", templateStatus);

    const schemaPath = ".lodestory/assets/schema.json";
    const templatesPath = ".lodestory/assets/templates.json";
    const peopleId = "10000000-0000-4000-8000-000000000001";
    const artsId = "10000000-0000-4000-8000-000000000002";
    const groupPaths = [peopleId, artsId, "unclassified"].map(id => `.lodestory/assets/objects/${id}.json`);
    const templateFieldPaths = [peopleId, artsId].map(id => `.lodestory/assets/templates/${id}.json`);
    const beforeSchema = await evaluate(`window.__projectFixture.readJson(${JSON.stringify(schemaPath)})`);
    const beforeTemplates = await evaluate(`window.__projectFixture.readJson(${JSON.stringify(templatesPath)})`);
    const beforeGroups = await evaluate(`[${groupPaths.map(path => `window.__projectFixture.readJson(${JSON.stringify(path)})`).join(",")}]`);
    const beforeTemplateFields = await evaluate(`[${templateFieldPaths.map(path => `window.__projectFixture.readJson(${JSON.stringify(path)})`).join(",")}]`);
    const beforeCalls = await evaluate("window.__projectFixture.calls()");
    assert.equal(beforeSchema, null, "a current project loads without a schema file");
    assert.ok(Array.isArray(beforeTemplates), "the browser fixture loads the standalone top-level template list");
    assert.ok(beforeGroups.every(group => group && Array.isArray(group.assets) && Array.isArray(group.fields)
      && group.fields.every(field => field.owner.kind === "asset")),
    "object files contain objects and only object-owned fields");
    assert.ok(beforeTemplateFields.every(file => file && Array.isArray(file.fields)
      && file.fields.every(field => field.owner.kind === "type")),
    "each template has a separate file for its shared fields");

    const backButton = `document.querySelector(".asset-record-editor .asset-editor-back button")`;
    await evaluate(`document.querySelector('.asset-type-list button[aria-label^="人物"]').click()`);
    await waitFor(() => evaluate(`Boolean(document.querySelector('.asset-record-editor button[aria-label="卡片视图"]'))`),
      "The current template's object list did not appear.");
    await clickButton(evaluate, "卡片视图");
    await waitFor(() => evaluate(`Boolean(document.querySelector('.asset-object-card button[aria-label="查看对象“林舟”"]'))`),
      "The current template's cards did not appear.");
    await clickButton(evaluate, "查看对象“林舟”");
    await waitFor(() => evaluate(`${backButton}?.textContent.trim() === "返回人物列表"`),
      "The object detail did not show its return button.");
    const detailLayout = () => evaluate(`(() => {
      const button = ${backButton}.getBoundingClientRect();
      const title = document.querySelector(".asset-record-editor .asset-editor-heading-with-back h1").getBoundingClientRect();
      const fields = document.querySelector(".asset-record-editor .asset-property-values").getBoundingClientRect();
      return {sameRow: button.top < title.bottom && title.top < button.bottom && button.left > title.left,
        aligned: Math.abs(button.right - fields.right) < 1};
    })()`);
    assert.deepEqual(await detailLayout(), {sameRow: true, aligned: true}, "the return button shares the title row and aligns with the fields");
    await send("Emulation.setDeviceMetricsOverride", {width: 390, height: 800, deviceScaleFactor: 1, mobile: false});
    await waitFor(async () => {
      const {sameRow, aligned} = await detailLayout();
      return !sameRow && aligned;
    }, "The button should wrap and stay aligned in a narrow pane.");
    await send("Emulation.setDeviceMetricsOverride", {width: 1440, height: 900, deviceScaleFactor: 1, mobile: false});
    await waitFor(() => evaluate(`document.querySelector('.layout-workspace')?.dataset.navigationDocked === 'true'`),
      "The navigation pane did not return to its desktop position.");
    assert.equal(await evaluate(`(() => {
      const button = ${backButton};
      button.focus();
      return document.activeElement === button && !button.disabled;
    })()`), true, "the return button is available to the keyboard");
    const space = {key: " ", code: "Space", windowsVirtualKeyCode: 32};
    await send("Input.dispatchKeyEvent", {type: "keyDown", ...space});
    await send("Input.dispatchKeyEvent", {type: "keyUp", ...space});
    await waitFor(() => evaluate(`document.querySelector(".asset-records-heading h1")?.textContent === "人物"
      && Boolean(document.querySelector(".asset-object-card"))`), "Return should preserve the selected template and card view.");
    assert.equal(await evaluate(`document.activeElement === document.querySelector(".asset-record-editor")`), true,
      "keyboard focus returns to the object list");

    const point = await pointOnTemplate(evaluate, "功法");
    assert.ok(point, "the target template row exists");
    await send("Input.dispatchMouseEvent", {...point, type: "mousePressed", button: "right", clickCount: 1});
    await send("Input.dispatchMouseEvent", {...point, type: "mouseReleased", button: "right", clickCount: 1});
    await waitFor(() => evaluate(`Boolean([...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === "模板设置"))`),
      "The template context menu did not open.");
    await evaluate(`[...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === "模板设置").click()`);
    await waitFor(() => evaluate(`Boolean(document.querySelector('.asset-template-settings button[aria-label="上移模板“功法”"]'))`),
      "The template order control did not appear.");
    await clickButton(evaluate, "上移模板“功法”");
    await waitFor(() => evaluate(`(() => {
      const templates = window.__projectFixture.readJson(${JSON.stringify(templatesPath)});
      return templates?.find(template => template.name === "功法")?.order === 0
        && templates?.find(template => template.name === "人物")?.order === 1;
    })()`), "The standalone template list was not reordered.");

    const afterSchema = await evaluate(`window.__projectFixture.readJson(${JSON.stringify(schemaPath)})`);
    const afterTemplates = await evaluate(`window.__projectFixture.readJson(${JSON.stringify(templatesPath)})`);
    const afterCalls = await evaluate("window.__projectFixture.calls()");
    const templateSaveCount = calls => calls.filter(call => call.command === "save_project_file" && call.path === templatesPath).length;
    assert.equal(afterSchema, null, "template reordering does not create a schema file");
    const afterGroups = await evaluate(`[${groupPaths.map(path => `window.__projectFixture.readJson(${JSON.stringify(path)})`).join(",")}]`);
    const afterTemplateFields = await evaluate(`[${templateFieldPaths.map(path => `window.__projectFixture.readJson(${JSON.stringify(path)})`).join(",")}]`);
    assert.deepEqual(afterGroups, beforeGroups, "template reordering leaves every object file unchanged");
    assert.deepEqual(afterTemplateFields, beforeTemplateFields, "template reordering leaves shared template fields unchanged");
    assert.deepEqual(afterTemplates.map(({id, name, description, order, status}) => [id, name, description, order, status]), [
      ["10000000-0000-4000-8000-000000000002", "功法", "修炼与施展的方法", 0, "active"],
      ["10000000-0000-4000-8000-000000000001", "人物", "故事中的角色", 1, "active"],
    ]);
    assert.equal(templateSaveCount(afterCalls), templateSaveCount(beforeCalls) + 1, "reordering saves templates.json once");

    const settingsBack = `document.querySelector(".asset-template-settings .asset-editor-back button")`;
    await waitFor(() => evaluate(`${settingsBack}?.textContent.trim() === "返回功法列表" && !${settingsBack}.disabled`),
      "The template settings should show its return button once saving finishes.");
    assert.equal(await evaluate(`(() => {
      const button = ${settingsBack}.getBoundingClientRect();
      const title = document.querySelector(".asset-template-settings h1").getBoundingClientRect();
      const fields = document.querySelector(".asset-template-settings .asset-fields-scroll").getBoundingClientRect();
      return button.left > title.right && button.top < title.bottom && title.top < button.bottom
        && Math.abs(button.right - fields.right) < 1;
    })()`), true, "the template return button shares the title row and aligns with the field area");
    await evaluate(`${settingsBack}.click()`);
    await waitFor(() => evaluate(`(() => {
      const list = document.querySelector(".asset-records-heading h1");
      return list?.textContent === "功法" && !list.closest("[hidden], [inert]");
    })()`), "Return should open the same template's object list.");
    assert.deepEqual(pageErrors, []);
  });
});

test("template deletion waits for field cleanup and retries the template-list write", async t => {
  await withProjectPage(t, "asset-types-delete-save-once", async ({send, evaluate, pageErrors}) => {
    await clickButton(evaluate, "打开项目 测试故事");
    await waitFor(() => evaluate(`Boolean(document.querySelector('.layout-activitybar button[aria-label="资产管理"]'))`),
      "Asset management navigation did not appear.");
    await clickButton(evaluate, "资产管理");
    await waitFor(() => evaluate(`Boolean([...document.querySelectorAll('.asset-type-list .asset-type-entry')].find(item => item.textContent.includes("兵器")))`),
      "The template records did not load.");
    const point = await pointOnTemplate(evaluate, "兵器");
    assert.ok(point, "the removable template exists");
    await send("Input.dispatchMouseEvent", {...point, type: "mousePressed", button: "right", clickCount: 1});
    await send("Input.dispatchMouseEvent", {...point, type: "mouseReleased", button: "right", clickCount: 1});
    await waitFor(() => evaluate(`Boolean([...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === "删除模板"))`),
      "The template context menu did not open.");
    await evaluate(`([...document.querySelectorAll('[role="menuitem"]')].find(item => item.textContent.trim() === "删除模板")).click()`);
    await waitFor(() => evaluate(`Boolean([...document.querySelectorAll('[role="dialog"]')].find(item => item.textContent.includes("删除资产模板")))`),
      "The deletion confirmation did not appear.");
    const confirm = `([...document.querySelectorAll('[role="dialog"] button')].find(button => button.textContent.trim() === "确认删除"))`;
    const templatesPath = ".lodestory/assets/templates.json";
    const targetId = "10000000-0000-4000-8000-000000000001";
    const targetFieldId = "20000000-0000-4000-8000-000000000001";
    const targetFieldPath = `.lodestory/assets/templates/${targetId}.json`;
    const originalTemplateFields = await evaluate(`window.__projectFixture.readJson(${JSON.stringify(targetFieldPath)})`);
    assert.ok(originalTemplateFields.fields.some(field => field.id === targetFieldId), "the template initially owns the field to be removed");
    assert.equal(await evaluate(`window.__projectFixture.readJson(${JSON.stringify(`.lodestory/assets/objects/${targetId}.json`)})`), null,
      "template fields alone do not create an object file");
    const callsBeforeDelete = await evaluate("window.__projectFixture.calls()");
    await evaluate(`${confirm}.click()`);
    const alert = await waitFor(() => evaluate(`document.querySelector('[role="dialog"] [role="alert"]')?.textContent?.trim()`),
      "The injected template-list write failure was not displayed.");
    assert.match(alert, /类型删除保存失败：模拟首次写入失败，请重试。/);

    const pendingTemplates = await evaluate(`window.__projectFixture.readJson(${JSON.stringify(templatesPath)})`);
    const cleanedTemplateFields = await evaluate(`window.__projectFixture.readJson(${JSON.stringify(targetFieldPath)})`);
    const failedCalls = (await evaluate("window.__projectFixture.calls()")).slice(callsBeforeDelete.length);
    assert.ok(pendingTemplates.some(template => template.id === targetId), "the template remains when the template-list save fails");
    assert.ok(!cleanedTemplateFields.fields.some(field => field.id === targetFieldId), "the shared field is saved before the template record is removed");
    assert.deepEqual(failedCalls.filter(call => call.command === "save_project_file").map(call => call.path),
      [targetFieldPath, templatesPath], "the shared fields are saved before the template-list save fails");

    const retry = `([...document.querySelectorAll('[role="dialog"] button')].find(button => /确认删除|重试保存/.test(button.textContent.trim())))`;
    await evaluate(`${retry}.click()`);
    await waitFor(() => evaluate(`!document.querySelector('[role="dialog"]')`), "The template deletion did not complete after retry.");
    const savedTemplates = await evaluate(`window.__projectFixture.readJson(${JSON.stringify(templatesPath)})`);
    const calls = await evaluate("window.__projectFixture.calls()");
    assert.ok(!savedTemplates.some(template => template.id === targetId), "retry completes the standalone list update");
    assert.equal(calls.filter(call => call.command === "save_project_file" && call.path === templatesPath).length, 2,
      "the failed template-list save is retried through the same file path");
    assert.deepEqual(pageErrors, []);
  });
});
