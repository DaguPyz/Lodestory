import assert from "node:assert/strict";
import {readFile, writeFile} from "node:fs/promises";
import path from "node:path";
import {runToolConversation} from "./toolConversation.mjs";

const chapter = "第三章 归来.txt";
const original = "雨落。风停。";
const prepare = project => writeFile(path.join(project.path, chapter), original);
const target = results => {
  const {path, revision} = results.readDocument.value;
  return {path, revision};
};
const read = ["readDocument", () => ({chapter: "第三章"})];

describe("Agent 正文工具", () => {
  it("读取未打开的文稿，逐次授权替换、插入和删除，正文可逐步撤销和重做", async function () {
    this.timeout(90000);
    const expected = "雪落。天亮。";
    await runToolConversation({
      prepare, prompt: "修改第三章的天气描写",
      steps: [
        read,
        ["replaceDocumentText", r => ({...target(r), original: "雨落", text: "雪落"})],
        ["readDocument", () => ({})],
        ["insertDocumentText", r => ({...target(r), start: r.readDocument.value.total, text: "天亮。"})],
        ["readDocument", () => ({find: "风停。"})],
        ["deleteDocumentText", r => ({...target(r), start: r.readDocument.value.start, original: r.readDocument.value.text})],
      ],
      previews: [
        ["替换正文", false, /【雨落】[\s\S]*【雪落】/, async project => {
          assert.equal(await $(".plain-text-input").isExisting(), false);
          assert.equal(await readFile(path.join(project.path, chapter), "utf8"), original);
        }],
        ["插入正文", false, /【天亮。】/],
        ["删除正文", false, /【风停。】/],
      ],
      async beforeClose(project, results) {
        assert.equal(results.deleteDocumentText.ok, true, JSON.stringify(results));
        assert.equal(await readFile(path.join(project.path, chapter), "utf8"), expected);
        const values = await browser.execute(() => {
          const input = document.querySelector(".editor-document:not([hidden]) .plain-text-input");
          input.focus();
          return [false, false, false, true, true, true].map(shiftKey => {
            input.dispatchEvent(new KeyboardEvent("keydown", {key: "z", metaKey: true, ctrlKey: true, shiftKey, bubbles: true, cancelable: true}));
            return input.value;
          });
        });
        assert.deepEqual(values, ["雪落。风停。天亮。", "雪落。风停。", original, "雪落。风停。", "雪落。风停。天亮。", expected]);
      },
      async verify(results, root) {
        assert.equal(await readFile(path.join(root, "..", chapter), "utf8"), expected);
        for (const result of Object.values(results)) assert.equal(result.ok, true);
      },
    });
  });

  it("引用重复句中的第二句，按选区改写并保留作者先前的撤销记录", async function () {
    this.timeout(90000);
    const repeated = "风停。风停。";
    await runToolConversation({
      prepare, prompt: "把选中的风停改成雪落",
      async beforeSend() {
        await $('.agent-window button[aria-label="最小化"]').click();
        assert.equal(await browser.execute(p => window.__lodestoryLifecycleTest.openDocument(p), chapter), true);
        await $(".plain-text-input").waitForExist();
        const selection = await browser.execute(text => {
          const input = document.querySelector(".plain-text-input");
          input.focus();
          input.value = text;
          input.setSelectionRange(text.length, text.length);
          input.dispatchEvent(new InputEvent("input", {bubbles: true, inputType: "insertText"}));
          for (const key of ["ArrowLeft", "ArrowLeft", "ArrowLeft", "F10"]) {
            input.dispatchEvent(new KeyboardEvent("keydown", {key, shiftKey: true, bubbles: true, cancelable: true}));
          }
          return [input.value, input.selectionStart, input.selectionEnd];
        }, repeated);
        assert.deepEqual(selection, [repeated, 3, 6]);
        const attach = await $('//*[@role="menuitem" and normalize-space(.)="添加到 AI 会话"]');
        await attach.waitForDisplayed();
        await browser.execute(item => item.click(), attach);
        await $(".agent-references").waitForDisplayed();
      },
      steps: [
        ["readDocument", () => ({selection: true})],
        ["replaceDocumentText", r => ({...target(r), start: r.readDocument.value.start, original: r.readDocument.value.text, text: "雪落。"})],
      ],
      previews: [["替换正文", false, /风停。【雪落。】/]],
      async beforeClose(project, results, requests) {
        assert.equal(results.readDocument.value.start, 3);
        assert.match(JSON.stringify(requests[0].input), /documentRange/);
        assert.equal(await readFile(path.join(project.path, chapter), "utf8"), "风停。雪落。");
        const values = await browser.execute(() => {
          const input = document.querySelector(".plain-text-input");
          input.focus();
          return [1, 2].map(() => {
            input.dispatchEvent(new KeyboardEvent("keydown", {key: "z", metaKey: true, ctrlKey: true, bubbles: true, cancelable: true}));
            return input.value;
          });
        });
        assert.deepEqual(values, [repeated, original]);
      },
      async verify(_, root) {
        assert.equal(await readFile(path.join(root, "..", chapter), "utf8"), original);
      },
    });
  });

  it("确认期间作者继续编辑时保留最新输入", async function () {
    this.timeout(90000);
    const draft = "雨落。风停。灯灭。";
    await runToolConversation({
      prepare, prompt: "删掉第三章的风停",
      steps: [read, ["deleteDocumentText", r => ({...target(r), original: "风停。"})]],
      previews: [["删除正文", false, /【风停。】/, async () => {
        assert.equal(await browser.execute(p => window.__lodestoryLifecycleTest.openDocument(p), chapter), true);
        await $(".plain-text-input").waitForExist();
        await browser.execute(text => {
          const input = document.querySelector(".plain-text-input");
          input.value = text;
          input.setSelectionRange(text.length, text.length);
          input.dispatchEvent(new InputEvent("input", {bubbles: true, inputType: "insertText"}));
        }, draft);
      }]],
      async verify(results, root) {
        assert.equal(results.deleteDocumentText.ok, false);
        assert.match(results.deleteDocumentText.error, /已变化/);
        assert.equal(await readFile(path.join(root, "..", chapter), "utf8"), draft);
      },
    });
  });
});
