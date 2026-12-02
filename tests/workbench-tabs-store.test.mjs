import assert from "node:assert/strict";
import test from "node:test";
import {createMainFixture} from "./helpers/mainStartupFixture.mjs";

function setup() {
  const fixture = createMainFixture();
  const {createWorkbenchTabsStore} = fixture.loadModule("plugins/workbench-tabs/workbenchTabsStore.ts");
  let shownIds = [];
  let workbenchState = {session: {id: "first"}, active: true, busy: false};
  const layoutListeners = new Set();
  const workbenchListeners = new Set();
  const layout = {
    getSnapshot: () => ({shownIds, contents: shownIds.map(id => ({id, role: "main"}))}),
    subscribe(listener) { layoutListeners.add(listener); return () => layoutListeners.delete(listener); },
    show(id) { shownIds = [id]; for (const listener of layoutListeners) listener(); },
    hide(id) { shownIds = shownIds.filter(value => value !== id); for (const listener of layoutListeners) listener(); },
  };
  const workbench = {
    getSnapshot: () => workbenchState,
    subscribe(listener) { workbenchListeners.add(listener); return () => workbenchListeners.delete(listener); },
    show(id, busy = false) {
      workbenchState = {session: id === null ? null : {id}, active: id !== null, busy};
      for (const listener of workbenchListeners) listener();
    },
  };
  const store = createWorkbenchTabsStore(workbench, layout, remove => remove());
  const disposeFirst = store.startSession("first");
  return {store, workbench, layout, disposeFirst};
}

test("mixed tabs keep open order, follow the visible main, and wait for close approval", async () => {
  const {store, layout} = setup();
  const selected = new Map();
  const source = id => store.service.registerSource({
    id, mainId: id + ".main", getActiveId: () => selected.get(id) ?? null,
  });
  const documents = source("documents");
  const timeline = source("timeline");
  let allowClose = false;
  let title = "故事.txt";
  const documentTab = {
    id: "same", getDetails: () => ({title, dirty: !allowClose}),
    onActivate() { selected.set("documents", "same"); layout.show("documents.main"); return true; },
    async onClose() {
      if (allowClose) {
        selected.delete("documents");
        layout.hide("documents.main");
      }
      return allowClose;
    },
  };
  const timelineTab = {
    id: "same", getDetails: () => ({title: "时间线"}),
    onActivate() { selected.set("timeline", "same"); layout.show("timeline.main"); return true; },
    onClose() { selected.delete("timeline"); return true; },
  };
  documents.open("first", documentTab);
  timeline.open("first", timelineTab);
  documents.open("first", documentTab);
  const [doc, line] = store.getSnapshot().tabs;
  assert.equal(store.getSnapshot().tabs.length, 2);
  assert.notEqual(doc.key, line.key);
  assert.equal(await store.activate(doc.key), true);
  assert.equal(store.getSnapshot().activeKey, doc.key);
  assert.equal(await store.activate(line.key), true);
  assert.equal(store.getSnapshot().activeKey, line.key);
  layout.show("asset-list.main");
  assert.equal(store.getSnapshot().activeKey, null);
  assert.equal(store.getSnapshot().tabs.length, 2);
  title = "改名后的故事.txt";
  documents.refresh("first");
  assert.equal(store.getSnapshot().tabs[0].key, doc.key);
  assert.equal(store.getSnapshot().tabs[0].title, title);
  assert.equal(await store.close([doc.key, line.key]), false);
  assert.equal(store.getSnapshot().tabs.length, 2);
  assert.equal(store.getSnapshot().failure.title, title);
  allowClose = true;
  await store.activate(doc.key);
  assert.equal(await store.close([doc.key]), true);
  assert.equal(store.getSnapshot().activeKey, line.key);
  timeline.withdraw("plugin");
  assert.equal(store.getSnapshot().tabs.length, 0);
  store.dispose();
});

test("failed project switches retain the prior session's tabs until that session ends", () => {
  const {store, workbench, disposeFirst} = setup();
  const source = store.service.registerSource({id: "example", mainId: "example.main", getActiveId: () => null});
  const open = sessionId => source.open(sessionId, {
    id: "same", getDetails: () => ({title: sessionId}), onActivate: () => true, onClose: () => true,
  });
  open("first");
  workbench.show("candidate", true);
  const disposeCandidate = store.startSession("candidate");
  open("candidate");
  assert.equal(store.getSnapshot().tabs[0].title, "candidate");
  workbench.show("first");
  disposeCandidate();
  assert.equal(store.getSnapshot().tabs[0].title, "first");
  disposeFirst();
  assert.equal(store.getSnapshot().tabs.length, 0);
  store.dispose();
});
