import assert from "node:assert/strict";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

describe("Workbench tabs", () => {
  it("switches between documents, timelines, asset lists, and asset details while protecting unsaved text", async () => {
    const parent = await mkdtemp(path.join(tmpdir(), "lodestory-workbench-tabs-"));
    let manuscriptPath;
    const manuscript = "故事从这里开始。";
    const edited = "这段修改必须保留。";
    let conflict = false;
    try {
      await browser.waitUntil(() => browser.execute(() => !!window.__lodestoryLifecycleTest), {timeout: 15000});
      const project = await browser.execute(async parentPath => {
        const {project} = await window.__lodestoryLifecycleTest.invokeBackend("create_project", {parentPath, name: "工作台页签"});
        return project;
      }, parent);
      manuscriptPath = path.join(project.path, "第一章.txt");
      await writeFile(manuscriptPath, manuscript);

      const timelineDir = path.join(project.path, ".lodestory/outline-design/timelines");
      await mkdir(timelineDir, {recursive: true});
      const timelines = ["北境往事", "渡口重逢"];
      const ids = timelines.map((_, index) => `00000000-0000-4000-8000-00000000000${index + 1}`);
      for (const [index, id] of ids.entries()) {
        const date = "2026-10-23T12:00:00Z";
        await writeFile(path.join(timelineDir, `${id}.json`), JSON.stringify({
          format: "lodestory.timeline-list-entry", schemaVersion: 1, id, title: timelines[index], summary: "",
          createdAt: date, updatedAt: date,
        }));
      }
      const objects = path.join(project.path, ".lodestory/assets/objects");
      await mkdir(objects, {recursive: true});
      const people = "00000000-0000-4000-8000-000000000010";
      const places = "00000000-0000-4000-8000-000000000020";
      const assets = ["林川", "林月"];
      await writeFile(path.join(objects, "..", "templates.json"), JSON.stringify([
        {id: people, order: 0, name: "人物", status: "active", description: ""},
        {id: places, order: 1, name: "地点", status: "active", description: ""},
      ]));
      await writeFile(path.join(objects, `${people}.json`), JSON.stringify({
        fields: [],
        assets: assets.map((name, index) => ({
          id: `00000000-0000-4000-8000-00000000001${index + 1}`, name, typeId: people, description: "", values: {},
        })),
      }));
      await writeFile(path.join(objects, "unclassified.json"), JSON.stringify({
        fields: [],
        assets: [{id: "00000000-0000-4000-8000-000000000021", name: "旧设定", typeId: null, description: "", values: {}}],
      }));
      assert.equal(await browser.execute(project => window.__lodestoryLifecycleTest.openPreparedProject(project), project), true);
      await browser.waitUntil(() => browser.execute(() => {
        const {session, active, busy, loading} = window.__lodestoryLifecycleTest.snapshot();
        if (loading?.error) throw new Error(loading.error.message);
        return !!session && active && !busy;
      }), {timeout: 15000});
      await browser.execute(() => window.__lodestoryLifecycleTest.focusWindow());

      const tab = title => $(`.workbench-tab-select[title="${title}"]`);
      const activeTab = title => $(`.workbench-tab-select[title="${title}"][aria-current="page"]`);
      const canvas = title => $(`.timeline-canvas-frame > .canvas-surface[aria-label="${title}时间轴"]`);
      const assetTitle = title => $(`//main//h1[normalize-space(.)="${title}"]`);
      const tabTitles = () => browser.execute(() => Array.from(document.querySelectorAll(".workbench-tab-select"), tab => tab.title));
      async function switchTo(title) {
        await (await tab(title)).click();
        await (await activeTab(title)).waitForDisplayed({timeout: 5000});
      }
      async function searchFor(title) {
        const toolbar = await $('button[aria-label="搜索项目"]');
        await toolbar.waitForClickable({timeout: 5000});
        await toolbar.click();
        const query = await $('input[aria-label="搜索项目资源"]');
        await query.waitForDisplayed({timeout: 5000});
        await query.setValue(title);
        const result = await $(`//button[span[contains(@class, "project-search-title") and normalize-space(.)="${title}"]]`);
        await result.waitForDisplayed({timeout: 5000});
        await result.click();
        await query.waitForExist({timeout: 5000, reverse: true});
      }

      assert.equal(await browser.execute(() => window.__lodestoryLifecycleTest.openDocument("第一章.txt")), true);
      await (await activeTab("第一章.txt")).waitForDisplayed({timeout: 5000});
      await browser.execute(() => window.__lodestoryLifecycleTest.showLayoutContent("outline-design.navigation"));
      const firstTimeline = await $(`.outline-design-list > li[data-timeline-id="${ids[0]}"] button`);
      await firstTimeline.click();
      await (await canvas(timelines[0])).waitForDisplayed({timeout: 5000});
      await $('button[aria-label="放大画布"]').click();
      await searchFor(timelines[1]);
      await (await canvas(timelines[1])).waitForDisplayed({timeout: 5000});

      await browser.execute(() => window.__lodestoryLifecycleTest.showLayoutContent("asset-management.navigation"));
      await $(`.asset-type-list [data-template-id="${people}"] .asset-type-entry`).click();
      await (await activeTab("人物列表")).waitForDisplayed({timeout: 5000});
      await $('button[aria-label="查看对象“林川”"]').click();
      await (await assetTitle(assets[0])).waitForDisplayed({timeout: 5000});
      const backToPeople = await $(".asset-record-editor .asset-editor-back button");
      await backToPeople.waitForClickable({timeout: 5000});
      await backToPeople.click();
      await (await assetTitle("人物")).waitForDisplayed({timeout: 5000});
      await (await activeTab("人物列表")).waitForDisplayed({timeout: 5000});
      await searchFor(assets[1]);
      await (await assetTitle(assets[1])).waitForDisplayed({timeout: 5000});
      await searchFor(assets[1]);
      await $(`.asset-type-list [data-template-id="${places}"] .asset-type-entry`).click();
      await (await activeTab("地点列表")).waitForDisplayed({timeout: 5000});
      await (await assetTitle("地点")).waitForDisplayed({timeout: 5000});
      await $('.asset-type-list .asset-type-entry[aria-label^="未分类对象"]').click();
      await (await activeTab("未分类对象")).waitForDisplayed({timeout: 5000});
      await $('button[aria-label="查看对象“旧设定”"]').waitForDisplayed({timeout: 5000});
      await switchTo("人物列表");
      await $('button[aria-label="查看对象“林川”"]').waitForDisplayed({timeout: 5000});
      assert.deepEqual(await tabTitles(), ["第一章.txt", ...timelines, "人物列表", ...assets, "地点列表", "未分类对象"]);
      if (process.env.LODESTORY_UI_SCREENSHOTS) {
        await mkdir(process.env.LODESTORY_UI_SCREENSHOTS, {recursive: true});
        await browser.saveScreenshot(path.join(process.env.LODESTORY_UI_SCREENSHOTS, "workbench-tabs.png"));
      }

      await switchTo(timelines[0]);
      assert.equal(await (await canvas(timelines[0])).getAttribute("data-canvas-zoom"), "1.25");
      await switchTo(assets[0]);
      await (await assetTitle(assets[0])).waitForDisplayed({timeout: 5000});
      await $('button[aria-label="关闭 林川"]').click();
      await (await tab(assets[0])).waitForExist({timeout: 5000, reverse: true});
      await (await activeTab("人物列表")).waitForDisplayed({timeout: 5000});
      await $('button[aria-label="关闭 人物列表"]').click();
      await (await tab("人物列表")).waitForExist({timeout: 5000, reverse: true});
      await (await activeTab(assets[1])).waitForDisplayed({timeout: 5000});

      await switchTo("第一章.txt");
      const editor = await $('textarea[aria-label="纯文本正文"]');
      await editor.waitForDisplayed({timeout: 5000});
      await writeFile(manuscriptPath, "应用外修改的内容。");
      conflict = true;
      await editor.setValue(edited);
      await $('button[aria-label="关闭 第一章.txt"]').click();
      await $(".workbench-tab-feedback").waitForDisplayed({timeout: 5000});
      assert.equal(await (await activeTab("第一章.txt")).isDisplayed(), true);
      assert.equal(await editor.getValue(), edited);
      assert.equal(await readFile(manuscriptPath, "utf8"), "应用外修改的内容。");
      await writeFile(manuscriptPath, manuscript);
      conflict = false;
      await $('button[aria-label="关闭 第一章.txt"]').click();
      await (await tab("第一章.txt")).waitForExist({timeout: 5000, reverse: true});
      assert.equal(await readFile(manuscriptPath, "utf8"), edited);
      assert.equal(await browser.execute(() => window.__lodestoryLifecycleTest.closeProject()), true);
      await $(".workbench-tabs").waitForExist({timeout: 5000, reverse: true});
    } catch (error) {
      if (process.env.LODESTORY_UI_SCREENSHOTS) {
        await browser.saveScreenshot(path.join(process.env.LODESTORY_UI_SCREENSHOTS, "workbench-tabs-failure.png")).catch(() => {});
      }
      throw error;
    } finally {
      if (conflict) await writeFile(manuscriptPath, manuscript);
      await browser.execute(() => window.__lodestoryLifecycleTest?.closeProject()).catch(() => {});
      await rm(parent, {recursive: true, force: true});
    }
  });
});
