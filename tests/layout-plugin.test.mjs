import assert from "node:assert/strict";
import test from "node:test";
import {createMainFixture, flushStartup} from "./helpers/mainStartupFixture.mjs";

function registry() {
  const f = createMainFixture();
  let removals = 0;
  const store = f.loadModule("plugins/default-layout/layoutStore.ts").createLayoutStore(remove => { removals++; remove(); });
  return {f, store, removals: () => removals};
}

test("default layout registers its persisted navigation width with the configuration service", async () => {
  const f = createMainFixture({configOverrides: {"defaultLayout.navigationWidth": 480}});
  f.start();
  await flushStartup();

  const {configKey} = f.requireSdk("@lodestory/sdk/config");
  const {navigationWidthConfig} = f.loadModule("plugins/default-layout/navigationWidth.ts");
  const config = f.getService(configKey);
  assert.equal(config.getSnapshot(navigationWidthConfig), 480,
    "the default-layout plugin declares the saved preference through the configuration service");

  await f.createdCores.at(-1).unmountAll();
});
const content = (id, role = "main", order = 0) => ({id, title: id, role, order, render: ({active}) => ({id, active})});
const ids = store => Array.from(store.getSnapshot().shownIds);

test("layout descriptions are snapshotted, sorted independently of registration order, and never rendered on registration", () => {
  const {store} = registry();
  let renders = 0;
  const icon = Object.freeze({type: "layout-icon-probe"});
  const input = {...content("z", "navigation"), icon, render: () => { renders++; }};
  store.registerContent(input);
  store.registerContent(content("a", "navigation"));
  store.registerContent(content("first", "navigation", -1));
  store.registerContent(content("main"));
  input.id = "mutated";
  input.order = -100;
  input.icon = null;
  input.render = null;
  assert.equal(renders, 0);
  assert.deepEqual(ids(store), []);
  assert.deepEqual(Array.from(store.getSnapshot().contents, entry => entry.id), ["main", "first", "a", "z"]);
  assert.equal(typeof store.getSnapshot().contents[3].render, "function");
  assert.strictEqual(store.getSnapshot().contents[3].icon, icon, "optional icons survive the layout snapshot independently of the caller's descriptor");
  assert.ok(Object.isFrozen(store.getSnapshot()));
  assert.ok(Object.isFrozen(store.getSnapshot().contents));
  assert.ok(Object.isFrozen(store.getSnapshot().contents[0]));
  store.start();
  assert.deepEqual(ids(store), ["main", "first"]);
  assert.equal(renders, 0);
});

test("layout rejects malformed and duplicate registrations and accepts additions after ready", () => {
  const {store} = registry();
  store.registerContent(content("valid"));
  const snapshot = store.getSnapshot();
  for (const bad of [{id: ""}, {title: " "}, {role: "left"}, {order: NaN}, {order: Infinity}, {render: null}]) {
    assert.throws(() => store.registerContent({...content("invalid"), ...bad}));
    assert.equal(store.getSnapshot(), snapshot);
  }
  assert.throws(() => store.registerContent(content("valid")), /already registered/);
  assert.throws(() => store.show("valid"), /not ready/);
  store.start();
  const removeLate = store.registerContent(content("late"));
  assert.ok(store.getSnapshot().contents.some(entry => entry.id === "late"));
  removeLate();
  assert.throws(() => store.show("missing"), /not registered/);
  assert.throws(() => store.hide("missing"), /not registered/);
});

test("layout publishes a validated group once and rejects an invalid group without changes", () => {
  const {store} = registry();
  store.registerContent(content("existing"));
  store.start();
  let changes = 0;
  store.subscribe(() => changes++);
  assert.throws(() => store.registerContents([content("new"), content("existing")]), /already registered/);
  assert.equal(changes, 0);
  assert.equal(store.getSnapshot().contents.some(entry => entry.id === "new"), false);
  const handles = store.registerContents([content("first"), content("second")]);
  assert.equal(changes, 1);
  assert.equal(handles.length, 2);
  handles.forEach(remove => remove());
});

test("show and hide select by ID across all roles without losing descriptors or notifying on no-ops", () => {
  const {store} = registry();
  for (const role of ["main", "navigation", "auxiliary", "actions", "status"]) {
    store.registerContent(content(`${role}.a`, role));
    store.registerContent(content(`${role}.b`, role));
  }
  store.start();
  let changes = 0;
  const stop = store.subscribe(() => changes++);
  const before = store.getSnapshot();
  store.show("main.a");
  assert.equal(store.getSnapshot(), before);
  assert.equal(changes, 0);
  store.show("main.b");
  assert.ok(!ids(store).includes("main.a"));
  store.hide("main.b");
  assert.equal(store.getSnapshot().contents.length, 10);
  for (const role of ["main", "navigation", "auxiliary", "actions", "status"]) {
    store.show(`${role}.b`);
    assert.ok(ids(store).includes(`${role}.b`));
    store.hide(`${role}.b`);
    assert.ok(!ids(store).includes(`${role}.b`));
    store.show(`${role}.b`);
  }
  stop(); stop();
  const previousChanges = changes;
  store.hide("status.b");
  assert.equal(changes, previousChanges);
});

test("responsive panels and main activation retain choices while preventing overlapping drawers", () => {
  const {store} = registry();
  for (const role of ["main", "navigation", "auxiliary", "actions", "status"]) store.registerContent(content(role, role));
  store.setViewport(400, 16);
  store.start();
  assert.deepEqual(ids(store), ["main", "actions", "status"]);
  store.show("navigation");
  assert.ok(ids(store).includes("navigation"));
  store.show("auxiliary");
  assert.ok(!ids(store).includes("navigation"));
  assert.ok(ids(store).includes("auxiliary"));
  store.show("main");
  assert.ok(!ids(store).includes("auxiliary"));
  store.setViewport(1400, 16);
  store.show("navigation");
  store.show("auxiliary");
  assert.ok(ids(store).includes("navigation") && ids(store).includes("auxiliary"));
  store.show("navigation");
  store.setViewport(600, 16);
  assert.ok(ids(store).includes("navigation"));
  assert.ok(!ids(store).includes("auxiliary"));
  store.hide("navigation");
  store.setViewport(1600, 16);
  assert.ok(!ids(store).includes("navigation"), "an explicit hide survives resizing");
});

test("disposers are idempotent and stale-safe, and stop rendering before revoking a live contribution", () => {
  const {store, removals} = registry();
  const old = store.registerContent(content("replace"));
  old();
  const fresh = store.registerContent(content("replace"));
  old();
  assert.equal(store.getSnapshot().contents.length, 1);
  assert.equal(removals(), 0);
  store.start();
  fresh(); fresh();
  assert.equal(removals(), 1);
  assert.equal(store.getSnapshot().contents.length, 0);
  store.dispose(); store.dispose(); old();
  assert.throws(() => store.getSnapshot(), /no longer active/);
  assert.throws(() => store.subscribe(() => {}), /no longer active/);
});

test("layout retains a descriptor when stopping its view fails", () => {
  const f = createMainFixture();
  const store = f.loadModule("plugins/default-layout/layoutStore.ts").createLayoutStore(() => { throw new Error("stop failed"); });
  const remove = store.registerContent(content("one"));
  store.start();
  assert.throws(remove, /stop failed/);
  assert.equal(store.getSnapshot().contents.length, 1);
});

test("outline navigation switches independently while preserving editor contents and the workbench session", async () => {
  const f = createMainFixture();
  f.start(); await flushStartup();
  const layoutKey = f.requireSdk("@lodestory/sdk/layout").layoutKey;
  const workbenchKey = f.requireSdk("@lodestory/sdk/workbench").workbenchKey;
  const layout = f.getService(layoutKey);
  const workbench = f.getService(workbenchKey);
  assert.deepEqual(Array.from(layout.getSnapshot().contents, entry => entry.role), ["main", "main", "main", "main", "main", "tabs", "navigation", "navigation", "navigation", "actions", "status", "status"]);
  const loadingStatus = layout.getSnapshot().contents.find(({id}) => id === "workbench.loading");
  assert.ok(loadingStatus, "the workbench contributes project startup progress through the generic layout service");
  assert.equal(loadingStatus.role, "status");
  assert.equal(loadingStatus.order, 100, "startup progress follows the existing writing status contribution");
  assert.ok(layout.getSnapshot().contents.some(({id}) => id === "project-management.files"));
  const outline = layout.getSnapshot().contents.find(({id}) => id === "outline-design.navigation");
  assert.ok(outline, "the outline-design plugin contributes through the layout service");
  const assetManagement = layout.getSnapshot().contents.find(({id}) => id === "asset-management.navigation");
  assert.ok(assetManagement, "the asset-management plugin contributes through the layout service");
  assert.equal(assetManagement.title, "资产管理");
  assert.equal(assetManagement.role, "navigation");
  assert.equal(assetManagement.order, 20);
  assert.ok(assetManagement.icon, "the asset-management navigation contribution provides its own icon");
  const assetTypes = layout.getSnapshot().contents.find(({id}) => id === "asset-management.types");
  assert.ok(assetTypes, "asset management registers its type-template editor as main content");
  assert.equal(assetTypes.title, "模板设置");
  assert.equal(assetTypes.role, "main");
  assert.equal(assetTypes.order, 20);
  const navigationIds = Array.from(layout.getSnapshot().contents)
    .filter(({role}) => role === "navigation")
    .map(({id}) => id);
  assert.ok(navigationIds.indexOf(assetManagement.id) > navigationIds.indexOf(outline.id),
    "asset management is ordered after outline design in the activity bar");
  assert.ok(outline.icon, "the outline navigation contribution provides its own icon");
  const contextMenus = f.getService(f.requireSdk("@lodestory/sdk/context-menu").contextMenuKey);
  assert.equal(typeof contextMenus.Region, "function");
  assert.strictEqual(outline.render({active: true}).props.contextMenus, contextMenus,
    "outline receives the declared context-menu capability through its public key");
  assert.equal(outline.render({active: false}).props.active, false, "hidden outline menus receive the inactive state");
  assert.ok(layout.getSnapshot().shownIds.includes("project-management.files"), "project files remain the initially selected navigation contribution");
  assert.ok(!layout.getSnapshot().shownIds.includes(outline.id));
  assert.ok(!layout.getSnapshot().shownIds.includes(assetTypes.id), "type templates are not the default main content");
  const canvas = layout.getSnapshot().contents.find(({id}) => id === "timeline.main");
  assert.ok(canvas, "the timeline plugin contributes its canvas as main content");
  assert.equal(canvas.role, "main");
  assert.equal(canvas.order, 10);
  assert.ok(!layout.getSnapshot().shownIds.includes(canvas.id), "the body editor remains the default main content");
  assert.deepEqual(Array.from(layout.getSnapshot().contents, entry => entry.id).sort(), [
    "asset-management.assets", "asset-management.navigation", "asset-management.types", "asset-relation-graph.main", "body-editor.main", "outline-design.navigation", "project-management.files", "timeline.main", "workbench-tabs.tabs", "workbench-toolbar.main", "workbench.loading", "writing-status.status",
  ]);
  assert.ok(f.lifecycle.indexOf("activate:default-layout:complete") < f.lifecycle.indexOf("activate:body-editor:begin"));
  assert.ok(f.lifecycle.indexOf("activate:project-management:complete") < f.lifecycle.indexOf("activate:body-editor:begin"));
  assert.ok(f.lifecycle.indexOf("activate:body-editor:complete") < f.lifecycle.indexOf("activate:workbench-toolbar:begin"));
  const editorContentIds = ["workbench-tabs.tabs", "body-editor.main", "writing-status.status"];
  for (const hiddenId of editorContentIds) {
    layout.hide(hiddenId);
    const shownIds = new Set(layout.getSnapshot().shownIds);
    assert.equal(shownIds.has(hiddenId), false, `${hiddenId} should be hidden independently`);
    for (const otherId of editorContentIds) {
      if (otherId !== hiddenId) assert.equal(shownIds.has(otherId), true, `${otherId} should stay visible`);
    }
    layout.show(hiddenId);
  }
  const ui = f.getService(f.requireSdk("@lodestory/sdk/ui").uiKey);
  await ui.openPage("editor", {project: {id: "one", name: "one", path: "/one"}});
  const startupWorkbench = f.getService(f.requireSdk("@lodestory/sdk/workbench").workbenchKey);
  for (let attempt = 0; attempt < 1000 && startupWorkbench.getSnapshot().busy; attempt += 1) {
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.equal(startupWorkbench.getSnapshot().busy, false, "editor participants finish initialization before the layout lifecycle checks");
  const session = workbench.getSnapshot().session;
  assert.ok(session, "opening the editor establishes a workbench session");
  const core = f.createdCores.at(-1);
  let removeDynamic;
  await core.mount({
    id: "example.dynamic-layout", version: "0.1.0", requires: [layoutKey], provides: [],
    activate(context) {
      removeDynamic = context.get(layoutKey).registerContent(content("example.dynamic", "auxiliary", 99));
    },
    deactivate() { removeDynamic(); },
  });
  assert.ok(layout.getSnapshot().contents.some(entry => entry.id === "example.dynamic"));
  assert.strictEqual(workbench.getSnapshot().session, session);
  assert.equal(f.logs.filter(entry => entry === "root.unmount").length, 0);
  await core.unmount("example.dynamic-layout");
  assert.ok(!layout.getSnapshot().contents.some(entry => entry.id === "example.dynamic"));
  assert.strictEqual(workbench.getSnapshot().session, session);
  assert.equal(f.logs.filter(entry => entry === "root.unmount").length, 0,
    "removing the dynamic contribution keeps the existing UI root mounted");
  let removeFailed;
  await assert.rejects(core.mount({
    id: "example.failed-layout", version: "0.1.0", requires: [layoutKey], provides: [],
    activate(context) {
      removeFailed = context.get(layoutKey).registerContent(content("example.failed", "auxiliary", 99));
      throw new Error("activation failed");
    },
    deactivate() { removeFailed?.(); },
  }), /activation failed/);
  assert.ok(!layout.getSnapshot().contents.some(entry => entry.id === "example.failed"));
  assert.strictEqual(workbench.getSnapshot().session, session);
  assert.equal(f.logs.filter(entry => entry === "root.unmount").length, 0,
    "rolling back a failed contribution keeps the existing UI root mounted");
  const editorContents = ["body-editor.main", "workbench-tabs.tabs"];
  for (const id of editorContents) assert.ok(layout.getSnapshot().shownIds.includes(id), `${id} starts visible`);
  layout.show(outline.id);
  assert.ok(layout.getSnapshot().shownIds.includes(outline.id));
  assert.ok(!layout.getSnapshot().shownIds.includes("project-management.files"));
  for (const id of editorContents) assert.ok(layout.getSnapshot().shownIds.includes(id), `${id} stays visible when opening the outline`);
  assert.strictEqual(workbench.getSnapshot().session, session, "switching to the outline retains the same workbench session");
  layout.show(assetManagement.id);
  assert.ok(layout.getSnapshot().shownIds.includes(assetManagement.id));
  assert.ok(!layout.getSnapshot().shownIds.includes(outline.id), "switching to asset management hides the previous navigation panel");
  for (const id of editorContents) assert.ok(layout.getSnapshot().shownIds.includes(id), `${id} stays visible when opening asset management`);
  assert.strictEqual(workbench.getSnapshot().session, session, "switching to asset management retains the same workbench session");
  assetManagement.render({active: true}).props.onOpenTypes();
  assert.ok(layout.getSnapshot().shownIds.includes(assetTypes.id), "the navigation action opens the type-template main content");
  assert.ok(layout.getSnapshot().shownIds.includes(assetManagement.id), "opening type templates keeps the asset navigation selected");
  layout.show(canvas.id);
  assert.ok(layout.getSnapshot().shownIds.includes(canvas.id));
  assert.ok(!layout.getSnapshot().shownIds.includes("body-editor.main"), "main content selection is exclusive");
  assert.ok(layout.getSnapshot().shownIds.includes("workbench-tabs.tabs"), "the unified tabs stay visible when the main content changes");
  layout.show("body-editor.main");
  assert.ok(layout.getSnapshot().shownIds.includes("body-editor.main"));
  assert.ok(!layout.getSnapshot().shownIds.includes(canvas.id));
  layout.show("project-management.files");
  assert.ok(layout.getSnapshot().shownIds.includes("project-management.files"));
  assert.ok(!layout.getSnapshot().shownIds.includes(outline.id));
  for (const id of editorContents) assert.ok(layout.getSnapshot().shownIds.includes(id), `${id} stays visible when returning to project files`);
  assert.strictEqual(workbench.getSnapshot().session, session, "returning to project files retains the same workbench session");
  assert.equal(f.getService(f.requireSdk("@lodestory/sdk/settings").settingsKey).open(), true);
  assert.equal(ui.getSnapshot().current.id, "editor");
  assert.equal(layout.getSnapshot().shownIds.includes("project-management.files"), true, "opening settings does not reset layout selection");
  assert.equal(layout.getSnapshot().shownIds.includes(outline.id), false);
  assert.strictEqual(workbench.getSnapshot().session, session, "opening settings retains the current project session");
  await core.unmount("outline-design");
  assert.ok(!layout.getSnapshot().contents.some(({id}) => id === outline.id), "unmounting outline-design revokes its contribution");
  assert.ok(layout.getSnapshot().contents.some(({id}) => id === canvas.id), "unmounting outline-design leaves the timeline-owned canvas registered");
  assert.ok(layout.getSnapshot().contents.some(({id}) => id === "project-management.files"), "revoking the outline leaves the project-files contribution registered");
  await core.unmount("timeline");
  assert.ok(!layout.getSnapshot().contents.some(({id}) => id === canvas.id), "unmounting timeline revokes its main contribution");
  await assert.rejects(core.unmount("asset-management"), /required by plugins: 'asset-relations'/);
  await core.unmount("asset-relation-graph");
  await core.unmount("asset-relations");
  await core.unmount("asset-completion");
  await core.unmount("asset-management");
  assert.ok(!layout.getSnapshot().contents.some(({id}) => id === assetManagement.id), "unmounting asset-management revokes its contribution");
  assert.ok(!layout.getSnapshot().contents.some(({id}) => id === assetTypes.id), "unmounting asset-management revokes its main contribution");
  assert.ok(layout.getSnapshot().contents.some(({id}) => id === "body-editor.main"), "unmounting asset-management leaves the editor registered");
  assert.strictEqual(workbench.getSnapshot().session, session, "revoking an asset participant retains the current project session");
  await assert.rejects(core.unmount("workbench-toolbar"), error => error.phase === "check");
  assert.ok(layout.getSnapshot().contents.some(({id}) => id === "workbench.loading"),
    "unmounting the toolbar plugin leaves the workbench-owned loading contribution registered");
  assert.deepEqual(Array.from(layout.getSnapshot().contents, ({id}) => id).sort(), [
    "body-editor.main", "project-management.files", "workbench-tabs.tabs", "workbench-toolbar.main", "workbench.loading", "writing-status.status",
  ]);
  await f.createdCores.at(-1).unmount("writing-status");
  await assert.rejects(f.createdCores.at(-1).unmount("plain-text-editor"), error => error.phase === "check");
  await assert.rejects(f.createdCores.at(-1).unmount("project-management"), /required by plugins/);
  await assert.rejects(core.unmount("workbench-tabs"), /required by plugins/);
  assert.ok(layout.getSnapshot().contents.some(({id}) => id === "workbench.loading"));
  assert.equal(f.logs.filter(entry => entry === "root.unmount").length, 0);
  await f.createdCores.at(-1).unmountAll();
  assert.throws(() => layout.getSnapshot(), /no longer active/);
  assert.equal(f.logs.filter(entry => entry === "root.unmount").length, 1);
});

test("another provider of layoutKey receives the editor contributions and is injected into the editor page", async () => {
  const contributions = [];
  const removed = [];
  const listeners = new Set();
  let contents = [];
  let snapshot = Object.freeze({contents: Object.freeze([]), shownIds: Object.freeze([])});
  const publish = () => {
    snapshot = Object.freeze({contents: Object.freeze([...contents]), shownIds: snapshot.shownIds});
    for (const listener of [...listeners]) listener();
  };
  const service = {
    View: function OtherLayout() {},
    registerContent(entry) {
      contributions.push(entry);
      contents = [...contents, entry];
      publish();
      const remove = () => {
        removed.push(entry.id);
        contents = contents.filter(current => current !== entry);
        publish();
      };
      return Object.assign(remove, {associate() {}, check() {}, withdraw(scope) {if (scope === "plugin") remove();}});
    },
    show(id) {
      if (!contents.some(entry => entry.id === id)) throw new Error(`Layout content '${id}' is not registered.`);
      snapshot = Object.freeze({contents: Object.freeze([...contents]), shownIds: Object.freeze([...new Set([...snapshot.shownIds, id])])});
      for (const listener of [...listeners]) listener();
    },
    hide(id) {
      if (!contents.some(entry => entry.id === id)) throw new Error(`Layout content '${id}' is not registered.`);
      snapshot = Object.freeze({contents: Object.freeze([...contents]), shownIds: Object.freeze(snapshot.shownIds.filter(current => current !== id))});
      for (const listener of [...listeners]) listener();
    },
    getSnapshot() { return snapshot; },
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
  };
  const f = createMainFixture({layoutFactory: ({layoutKey}) => ({
    id: "other-layout", version: "0.1.0", requires: [], provides: [layoutKey],
    activate(context) { context.provide(layoutKey, service); },
  })});
  f.start(); await flushStartup();
  assert.equal(contributions.length, 12);
  const loadingStatus = contributions.find(({id}) => id === "workbench.loading");
  assert.ok(loadingStatus, "the workbench uses the supplied layout provider for startup progress");
  assert.equal(loadingStatus.role, "status");
  assert.equal(loadingStatus.order, 100);
  assert.deepEqual(contributions.map(({id}) => id).sort(), [
    "asset-management.assets", "asset-management.navigation", "asset-management.types", "asset-relation-graph.main", "body-editor.main", "outline-design.navigation", "project-management.files", "timeline.main", "workbench-tabs.tabs", "workbench-toolbar.main", "workbench.loading", "writing-status.status",
  ]);
  const ui = f.getService(f.requireSdk("@lodestory/sdk/ui").uiKey);
  await ui.openPage("editor", {project: {id: "test", name: "test", path: "/test"}});
  const page = ui.getSnapshot().pages.find(page => page.id === "editor");
  const boundary = page.render(page);
  const shell = boundary.props.children;
  const workbenchPage = shell.props.children;
  assert.equal(workbenchPage.type, f.components.WorkbenchPage);
  assert.equal(workbenchPage.props.layout, service);
  assert.equal(workbenchPage.props.layout.View, service.View);
  await f.createdCores.at(-1).unmountAll();
  assert.equal(new Set(removed).size, 12);
  assert.ok(removed.includes("workbench.loading"), "workbench teardown revokes the progress contribution from a replaceable layout");
});
