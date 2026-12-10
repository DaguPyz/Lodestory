import assert from "node:assert/strict";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

describe("Timeline outline ordering", () => {
  it("reorders by drag and menu while retaining the current timeline and saving for reopen", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "lodestory-timeline-order-"));
    try {
      await browser.waitUntil(() => browser.execute(() => !!window.__lodestoryLifecycleTest), {timeout: 15000});
      const project = await browser.execute(async parentPath => {
        const {project} = await window.__lodestoryLifecycleTest.invokeBackend("create_project", {parentPath, name: "大纲排序"});
        return project;
      }, parent);
      const directory = path.join(project.path, ".lodestory/outline-design/timelines");
      await mkdir(directory, {recursive: true});
      const titles = ["群山以北", "渡口以南", "远行归来"];
      const ids = titles.map((_, index) => `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`);
      const createdAt = "2026-10-23T12:00:00Z";
      for (const [index, id] of ids.entries()) {
        await writeFile(path.join(directory, `${id}.json`), JSON.stringify({
          format: "lodestory.timeline-list-entry", schemaVersion: 1, id, title: titles[index], summary: "",
          createdAt, updatedAt: createdAt,
        }));
      }

      async function showOutline() {
        assert.equal(await browser.execute(project => window.__lodestoryLifecycleTest.openPreparedProject(project), project), true);
        await browser.waitUntil(() => browser.execute(() => {
          const state = window.__lodestoryLifecycleTest.snapshot();
          return !!state.session && state.active && !state.busy && !state.loading;
        }), {timeout: 10000});
        await browser.execute(() => window.__lodestoryLifecycleTest.focusWindow());
        await browser.execute(() => window.__lodestoryLifecycleTest.showLayoutContent("outline-design.navigation"));
        await $(".outline-design-entry").waitForDisplayed({timeout: 5000});
      }
      const row = id => $(`.outline-design-list > li[data-timeline-id="${id}"] .outline-design-entry`);
      async function waitForOrder(expected) {
        await browser.waitUntil(async () => {
          const displayed = await browser.execute(() => Array.from(document.querySelectorAll(".outline-design-list > li"), row => row.dataset.timelineId));
          return displayed.join() === expected.join();
        }, {timeout: 5000});
      }

      await showOutline();
      await waitForOrder(ids);
      await (await row(ids[1])).click();
      const canvas = await $('.timeline-canvas-frame > .canvas-surface[aria-label="渡口以南时间轴"]');
      await canvas.waitForDisplayed({timeout: 5000});
      await $(".outline-design-entry[data-sortable]").waitForDisplayed({timeout: 5000});
      const point = (id, yPosition) => browser.execute((id, yPosition) => {
        const bounds = document.querySelector(`.outline-design-list > li[data-timeline-id="${id}"] button`).getBoundingClientRect();
        return {x: Math.round(bounds.left + bounds.width / 2), y: Math.round(bounds.top + bounds.height * yPosition)};
      }, id, yPosition);
      const start = await point(ids[2], 0.5);
      const destination = await point(ids[0], 0.25);
      const pointer = {type: "pointer", id: "timeline-order", parameters: {pointerType: "mouse"}};
      await browser.performActions([{...pointer, actions: [
        {type: "pointerMove", origin: "viewport", duration: 0, ...start}, {type: "pointerDown", button: 0},
        {type: "pointerMove", origin: "viewport", duration: 200, ...destination},
      ]}]);
      await $(`.outline-design-list > li[data-timeline-id="${ids[0]}"][data-drop-edge="before"]`).waitForExist({timeout: 5000});
      await browser.performActions([{...pointer, actions: [{type: "pointerUp", button: 0}]}]);
      await waitForOrder([ids[2], ids[0], ids[1]]);
      assert.equal(await (await row(ids[1])).getAttribute("aria-pressed"), "true");
      assert.equal(await canvas.isDisplayed(), true);

      await browser.execute(id => {
        const button = document.querySelector(`.outline-design-list > li[data-timeline-id="${id}"] button`);
        button.focus();
        button.dispatchEvent(new KeyboardEvent("keydown", {key: "F10", shiftKey: true, bubbles: true, cancelable: true}));
      }, ids[1]);
      const moveUp = await $('//*[@role="menuitem" and normalize-space(.)="上移"]');
      await moveUp.waitForDisplayed({timeout: 5000});
      await moveUp.click();
      const savedOrder = [ids[2], ids[1], ids[0]];
      await waitForOrder(savedOrder);
      assert.equal(await browser.execute(() => window.__lodestoryLifecycleTest.closeProject()), true);
      assert.deepEqual(JSON.parse(await readFile(path.join(directory, "order.json"), "utf8")), savedOrder);
      await showOutline();
      await waitForOrder(savedOrder);
    } finally {
      await browser.releaseActions().catch(() => {});
      await browser.execute(() => window.__lodestoryLifecycleTest?.closeProject()).catch(() => {});
      await rm(parent, {recursive: true, force: true});
    }
  });
});
