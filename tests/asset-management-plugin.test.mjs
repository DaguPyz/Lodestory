import assert from "node:assert/strict";
import test from "node:test";
import {createMainFixture, deferred, flushStartup} from "./helpers/mainStartupFixture.mjs";
import {byteStorageFixture} from "./helpers/byteStorageFixture.mjs";
import {uiPluginFixture} from "./helpers/uiPluginFixture.mjs";

function fixture() {
  const stores = [];
  const controls = {load: "success", retry: true, save: true, retryWait: null, retryStarted: null};
  function createAssetSchemaStore(files) {
    const snapshot = {
      types: [], assets: [], fields: [], selectedTypeId: null, selectedAssetId: null, loaded: false, loading: true, saving: false,
      dirty: false, blocked: false, error: null, saveState: "saved",
    };
    const record = {files, snapshot, retryCalls: 0, createAssetCalls: [], updateAssetCalls: [], disposed: false};
    async function persistMutation() {
      snapshot.dirty = !controls.save;
      snapshot.saving = false;
      snapshot.saveState = controls.save ? "saved" : "error";
      snapshot.error = controls.save ? null : "资产数据保存失败";
      return controls.save;
    }
    const store = {
      getSnapshot() { return snapshot; },
      subscribe() { return () => {}; },
      async load() {
        if (controls.load === "throw") throw new Error("schema load rejected");
        snapshot.loading = false;
        if (controls.load === "fail") {
          snapshot.error = "schema cannot be read";
          return false;
        }
        snapshot.loaded = true;
        return true;
      },
      async retry() {
        record.retryCalls++;
        if (controls.retryWait) {
          controls.retryStarted?.resolve();
          await controls.retryWait.promise;
          controls.retryWait = null;
          controls.retryStarted = null;
        }
        if (!controls.retry) return false;
        snapshot.dirty = false;
        snapshot.error = null;
        snapshot.saveState = "saved";
        return true;
      },
      selectAsset(id) {
        if (id !== null && !snapshot.assets.some(asset => asset.id === id)) return false;
        snapshot.selectedAssetId = id;
        return true;
      },
      async createAsset(input) {
        record.createAssetCalls.push(input);
        const asset = {...input, values: {...(input.values ?? {})}};
        snapshot.assets = [...snapshot.assets, asset];
        snapshot.selectedAssetId = asset.id;
        snapshot.dirty = true;
        return persistMutation();
      },
      async updateAsset(id, patch) {
        record.updateAssetCalls.push({id, patch});
        snapshot.assets = snapshot.assets.map(asset => asset.id === id ? {
          ...asset,
          ...patch,
          ...(patch.values ? {values: {...asset.values, ...patch.values}} : {}),
        } : asset);
        snapshot.dirty = true;
        return persistMutation();
      },
      dispose() { record.disposed = true; },
    };
    record.store = store;
    stores.push(record);
    return store;
  }

  const AssetTypeNavigation = function AssetTypeNavigation() {};
  const AssetTypeEditor = function AssetTypeEditor() {};
  const AssetRecordsEditor = function AssetRecordsEditor() {};
  const f = createMainFixture({moduleMocks: {
    "plugins/asset-management/assetSchemaStore.ts": {createAssetSchemaStore},
    "plugins/asset-management/AssetManagementView.tsx": {AssetTypeNavigation, AssetTypeEditor},
    "./AssetRecordsView": {AssetRecordsEditor},
  }});
  return {f, stores, controls};
}

const project = {id: "book", name: "故事", path: "/projects/book"};

async function waitForStartup(workbench) {
  for (let attempt = 0; attempt < 1000; attempt += 1) {
    const snapshot = workbench.getSnapshot();
    if (!snapshot.busy || snapshot.loading?.error) return snapshot;
    await new Promise(resolve => setImmediate(resolve));
  }
  assert.fail("workbench startup did not settle");
}

async function openReadyProject(workbench, target) {
  assert.equal(await workbench.openProject(target), true);
  const snapshot = await waitForStartup(workbench);
  assert.equal(snapshot.loading?.error ?? null, null, snapshot.loading?.error?.message ?? "project startup failed");
  assert.equal(snapshot.busy, false);
  return snapshot;
}

test("asset schema sessions own their stores, guard project leave, and release resources after the views stop", async () => {
  const {f, stores, controls} = fixture();
  f.start(); await flushStartup();

  const layout = f.getService(f.requireSdk("@lodestory/sdk/layout").layoutKey);
  const workbench = f.getService(f.requireSdk("@lodestory/sdk/workbench").workbenchKey);
  const contextMenuKey = f.requireSdk("@lodestory/sdk/context-menu").contextMenuKey;
  const contextMenus = f.getService(contextMenuKey);
  const navigation = layout.getSnapshot().contents.find(({id}) => id === "asset-management.navigation");
  const main = layout.getSnapshot().contents.find(({id}) => id === "asset-management.types");
  const assets = layout.getSnapshot().contents.find(({id}) => id === "asset-management.assets");
  const plugin = f.loadModule("plugins/asset-management/assetManagementPlugin.tsx").createAssetManagementPlugin();
  assert.ok(plugin.requires.includes(f.requireSdk("@lodestory/sdk/layout").layoutKey));
  assert.ok(plugin.requires.includes(f.requireSdk("@lodestory/sdk/workbench").workbenchKey));
  assert.ok(plugin.requires.includes(f.requireSdk("@lodestory/sdk/project-storage").projectStorageKey));
  assert.ok(plugin.requires.includes(contextMenuKey), "asset management declares its context-menu service dependency");
  assert.deepEqual(Array.from(plugin.provides), ["app/asset-catalog", "app/asset-editor"]);
  assert.equal(navigation.order, 20);
  assert.equal(navigation.title, "资产管理");
  assert.equal(main.role, "main");
  assert.equal(main.order, 20);
  assert.equal(main.title, "模板设置");
  assert.equal(assets.role, "main");
  assert.equal(assets.order, 21);
  assert.equal(assets.title, "对象管理");
  assert.equal(typeof contextMenus.Region, "function");
  const initialNavigationProps = navigation.render({active: true}).props;
  assert.strictEqual(initialNavigationProps.contextMenus, contextMenus,
    "the navigation view receives the shared context-menu service through its declared capability");
  initialNavigationProps.onOpenTypes();
  assert.ok(layout.getSnapshot().shownIds.includes(main.id));
  const opened = await openReadyProject(workbench, project);
  const session = opened.session;
  assert.equal(initialNavigationProps.onOpenAssetList(session.id, null), true);
  assert.ok(layout.getSnapshot().shownIds.includes(assets.id));
  const mainProps = main.render({active: true}).props;
  assert.strictEqual(mainProps.contextMenus, contextMenus,
    "the template editor receives the same context-menu service instance");
  layout.show(main.id);
  assert.equal(mainProps.onOpenAssetList(session.id, null), true, "template settings can return to the scoped object list");
  assert.ok(layout.getSnapshot().shownIds.includes(assets.id));
  const tabs = layout.getSnapshot().contents.find(({id}) => id === "workbench-tabs.tabs").render({active: true}).props.store;
  assert.deepEqual(Array.from(tabs.getSnapshot().tabs, tab => tab.title), ["未分类对象"]);
  assert.equal(await tabs.close([tabs.getSnapshot().activeKey]), true);
  assert.ok(!layout.getSnapshot().shownIds.includes(assets.id), "closing the only list tab hides its main content");
  const assetsProps = assets.render({active: true}).props;
  assert.strictEqual(assetsProps.contextMenus, contextMenus,
    "the object editor receives the same context-menu service instance");

  const navProps = navigation.render({active: true}).props;
  const resource = navProps.sessions.get(session.id);
  assert.ok(resource);
  assert.strictEqual(resource.store, stores[0].store);
  assert.equal(resource.store.getSnapshot().loaded, true);

  const form = Symbol("unfinished type form");
  resource.editing.add(form);
  assert.equal(await workbench.closeProject(), false, "an unfinished form prevents project leave");
  assert.strictEqual(workbench.getSnapshot().session, session);
  resource.editing.delete(form);

  resource.store.getSnapshot().dirty = true;
  controls.retry = false;
  assert.equal(await workbench.closeProject(), false, "a failed schema retry preserves the current session");
  assert.strictEqual(workbench.getSnapshot().session, session);
  assert.equal(resource.store.getSnapshot().dirty, true);
  assert.equal(stores[0].retryCalls, 1);

  controls.retry = true;
  controls.retryStarted = deferred();
  controls.retryWait = deferred();
  const closing = workbench.closeProject();
  await controls.retryStarted.promise;
  assert.strictEqual(workbench.getSnapshot().session, session, "leave waits while a reorder save retry is pending");
  controls.retryWait.resolve();
  assert.equal(await closing, true);
  assert.equal(stores[0].retryCalls, 2);
  assert.equal(stores[0].disposed, true);
  assert.equal(navProps.sessions.has(session.id), false);

  controls.load = "fail";
  assert.equal(await workbench.openProject(project), true, "the editor route commits before schema initialization settles");
  const failed = await waitForStartup(workbench);
  assert.equal(failed.session, null, "failed initialization does not expose a partially loaded project session");
  assert.equal(failed.loading.error.participantId, "asset-management");
  assert.match(failed.loading.error.message, /schema cannot be read/);
  assert.equal(stores[1].disposed, true, "failed schema initialization releases its temporary store");
  assert.equal(navProps.sessions.has(session.id), false, "failed initialization leaves no session resource behind");

  controls.load = "success";
  assert.equal(await workbench.retryProject(), true);
  const retried = await waitForStartup(workbench);
  const nextSession = retried.session;
  assert.ok(nextSession);
  const nextResource = navigation.render({active: true}).props.sessions.get(nextSession.id);
  assert.notStrictEqual(nextResource.store, resource.store, "a reopened project gets a fresh session store");
  assert.equal(nextResource.store.getSnapshot().loaded, true, "retry exposes the fully loaded schema");
  assert.equal(await workbench.closeProject(), true);
  assert.equal(stores[2].disposed, true);

  await f.createdCores.at(-1).unmountAll();
});

test("an unexpected schema load rejection disposes the failed session and can be retried", async () => {
  const {f, stores, controls} = fixture();
  controls.load = "throw";
  f.start(); await flushStartup();

  const layout = f.getService(f.requireSdk("@lodestory/sdk/layout").layoutKey);
  const workbench = f.getService(f.requireSdk("@lodestory/sdk/workbench").workbenchKey);
  const navigation = layout.getSnapshot().contents.find(({id}) => id === "asset-management.navigation");
  const sessions = navigation.render({active: true}).props.sessions;
  assert.equal(await workbench.openProject(project), true, "the route commits before the asynchronous load failure is reported");
  const failed = await waitForStartup(workbench);
  assert.equal(failed.session, null);
  assert.equal(failed.loading.error.participantId, "asset-management");
  assert.match(failed.loading.error.message, /schema load rejected/);
  assert.equal(stores[0].disposed, true);
  assert.equal(sessions.size, 0, "failed start removes the resource from the session map");

  controls.load = "success";
  assert.equal(await workbench.retryProject(), true, "the failed participant can be restarted from the recovery screen");
  const retried = await waitForStartup(workbench);
  assert.equal(retried.loading, null);
  assert.equal(retried.busy, false);
  assert.ok(retried.session);
  assert.equal(sessions.size, 1, "retry publishes only the successfully initialized store");
  assert.equal(stores[1].disposed, false);
  assert.equal(await workbench.closeProject(), true);
  assert.equal(stores[1].disposed, true, "the successful retry is released when its session closes");
  await f.createdCores.at(-1).unmountAll();
});

test("asset creation and value edits retain the session draft when saving fails", async () => {
  const {f, stores, controls} = fixture();
  f.start(); await flushStartup();

  const layout = f.getService(f.requireSdk("@lodestory/sdk/layout").layoutKey);
  const workbench = f.getService(f.requireSdk("@lodestory/sdk/workbench").workbenchKey);
  const navigation = layout.getSnapshot().contents.find(({id}) => id === "asset-management.navigation");
  const sessions = navigation.render({active: true}).props.sessions;
  await openReadyProject(workbench, project);
  const session = workbench.getSnapshot().session;
  const resource = sessions.get(session.id);
  const assetId = "50000000-0000-4000-8000-000000000001";
  const templateFieldId = "50000000-0000-4000-8000-000000000002";
  const customFieldId = "50000000-0000-4000-8000-000000000003";

  controls.save = false;
  assert.equal(await resource.store.createAsset({
    id: assetId, name: "青霜剑", description: "主角的佩剑", typeId: null, values: {},
  }), false);
  assert.equal(await resource.store.updateAsset(assetId, {
    values: {[templateFieldId]: "玄阶", [customFieldId]: "剑身有一道裂纹"},
  }), false);
  assert.equal(stores[0].createAssetCalls.length, 1);
  assert.equal(stores[0].updateAssetCalls.length, 1);
  assert.deepEqual(resource.store.getSnapshot().assets[0].values, {
    [templateFieldId]: "玄阶",
    [customFieldId]: "剑身有一道裂纹",
  });
  assert.equal(resource.store.getSnapshot().dirty, true);

  const editingForm = Symbol("asset property edit");
  resource.editing.add(editingForm);
  assert.equal(await workbench.closeProject(), false, "an open asset editor prevents project leave");
  assert.strictEqual(workbench.getSnapshot().session, session);
  resource.editing.delete(editingForm);

  controls.retry = false;
  assert.equal(await workbench.closeProject(), false, "a failed save retry preserves edited asset values");
  assert.strictEqual(workbench.getSnapshot().session, session);
  assert.deepEqual(resource.store.getSnapshot().assets[0].values, {
    [templateFieldId]: "玄阶",
    [customFieldId]: "剑身有一道裂纹",
  });
  assert.equal(resource.store.getSnapshot().dirty, true);
  assert.equal(stores[0].retryCalls, 1);

  controls.retry = true;
  assert.equal(await workbench.closeProject(), true);
  assert.equal(stores[0].retryCalls, 2);
  assert.equal(stores[0].disposed, true);
  assert.equal(sessions.has(session.id), false);
  await f.createdCores.at(-1).unmountAll();
});

function persistentFixture() {
  const controls = {failAssetDataSave: false, failTemplatesSave: false};
  const storageFixture = byteStorageFixture({onInvoke(command, args) {
    if (controls.failAssetDataSave && command === "save_project_file"
      && (args.path.startsWith(".lodestory/assets/objects/")
        || args.path.startsWith(".lodestory/assets/templates/"))) {
      throw new Error("模拟资产资料保存失败");
    }
    if (controls.failTemplatesSave && command === "save_project_file" && args.path === ".lodestory/assets/templates.json") {
      throw new Error("模拟资产模板保存失败");
    }
  }});
  let appFixture;
  function createProjectStoragePlugin() {
    const {projectStorageKey} = appFixture.requireSdk("@lodestory/sdk/project-storage");
    const {workbenchKey} = appFixture.requireSdk("@lodestory/sdk/workbench");
    let unregister;
    return {
      id: "project-storage",
      version: "0.1.0",
      requires: [workbenchKey],
      provides: [projectStorageKey],
      activate(context) {
        const workbench = context.get(workbenchKey);
        const filesBySession = new Map();
        context.provide(projectStorageKey, Object.freeze({
          getFiles(sessionId) { return filesBySession.get(sessionId)?.service ?? null; },
        }));
        unregister = workbench.registerParticipant({
          id: "project-storage",
          start(session) {
            const files = storageFixture.files(session.project.path);
            filesBySession.set(session.id, files);
            return {
              async beforeLeave() {
                try { return await files.beginLeave(); }
                finally { files.endLeave(); }
              },
              async dispose() {
                try { await files.dispose(); }
                finally { if (filesBySession.get(session.id) === files) filesBySession.delete(session.id); }
              },
            };
          },
        });
      },
      async deactivate() { await unregister?.(); },
    };
  }
  appFixture = createMainFixture({moduleMocks: {
    "plugins/project-storage/projectStoragePlugin.ts": {createProjectStoragePlugin},
  }});
  return {f: appFixture, storage: storageFixture, controls};
}

test("asset type and field definitions persist by stable IDs and stay isolated by project", async () => {
  const {f, storage} = persistentFixture();
  f.start(); await flushStartup();

  const layout = f.getService(f.requireSdk("@lodestory/sdk/layout").layoutKey);
  const workbench = f.getService(f.requireSdk("@lodestory/sdk/workbench").workbenchKey);
  const navigation = layout.getSnapshot().contents.find(({id}) => id === "asset-management.navigation");
  const sessions = navigation.render({active: true}).props.sessions;
  const originalProject = {id: "book-one", name: "第一本", path: "/stories/first"};
  const otherProject = {id: "book-two", name: "第二本", path: "/stories/second"};
  const typeId = "40000000-0000-4000-8000-000000000001";
  const firstFieldId = "40000000-0000-4000-8000-000000000002";
  const secondFieldId = "40000000-0000-4000-8000-000000000003";
  const templatesPath = ".lodestory/assets/templates.json";

  await openReadyProject(workbench, originalProject);
  let originalSessionId = workbench.getSnapshot().session.id;
  let originalStore = sessions.get(originalSessionId).store;
  assert.equal(originalStore.getSnapshot().loaded, true);
  assert.equal(await originalStore.createType({id: typeId, name: "功法", description: "修炼与施展的方法"}), true);
  const initialTemplateBytes = storage.disk.get(storage.key(originalProject.path, templatesPath));
  assert.ok(initialTemplateBytes, "template creation writes the standalone template list");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(new Uint8Array(initialTemplateBytes))), [
    {id: typeId, name: "功法", description: "修炼与施展的方法", order: 0, status: "active"},
  ], "the template file is a top-level array of complete records");
  assert.equal(storage.disk.has(storage.key(originalProject.path, ".lodestory/assets/schema.json")), false,
    "a project containing only templates does not need an asset schema file");

  assert.equal(await workbench.closeProject(), true);
  assert.equal(sessions.has(originalSessionId), false);
  await openReadyProject(workbench, originalProject);
  originalSessionId = workbench.getSnapshot().session.id;
  originalStore = sessions.get(originalSessionId).store;
  assert.deepEqual(Array.from(originalStore.getSnapshot().types, ({id, name, order}) => [id, name, order]), [
    [typeId, "功法", 0],
  ], "template records load without a schema file");
  assert.deepEqual(Array.from(originalStore.getSnapshot().assets), []);
  assert.deepEqual(Array.from(originalStore.getSnapshot().fields), []);

  assert.equal(await originalStore.createField({id: firstFieldId, owner: {kind: "type", id: typeId},
    title: "品阶", valueType: "text", config: {}}), true);
  assert.equal(await originalStore.createField({id: secondFieldId, owner: {kind: "type", id: typeId},
    title: "效果", valueType: "text", config: {}}), true);
  assert.equal(await originalStore.renameField(firstFieldId, "境界"), true);
  assert.equal(await originalStore.moveField(secondFieldId, -1), true);
  assert.deepEqual(Array.from(originalStore.getSnapshot().fields).sort((left, right) => left.order - right.order)
    .map(({id, title, order}) => [id, title, order]), [
    [secondFieldId, "效果", 0], [firstFieldId, "境界", 1],
  ]);
  assert.equal(storage.disk.has(storage.key(originalProject.path, ".lodestory/assets/schema.json")), false);
  const templateFieldsPath = `.lodestory/assets/templates/${typeId}.json`;
  const savedTemplateFields = JSON.parse(new TextDecoder().decode(new Uint8Array(
    storage.disk.get(storage.key(originalProject.path, templateFieldsPath)))));
  assert.deepEqual(savedTemplateFields.fields.map(field => field.owner.id), [typeId, typeId],
    "shared template fields are stored in the template's field file");
  assert.equal(storage.disk.has(storage.key(originalProject.path, `.lodestory/assets/objects/${typeId}.json`)), false,
    "adding template fields alone does not create an object file");

  assert.equal(await workbench.closeProject(), true);
  assert.equal(sessions.has(originalSessionId), false);
  await openReadyProject(workbench, otherProject);
  const otherSessionId = workbench.getSnapshot().session.id;
  const otherStore = sessions.get(otherSessionId).store;
  assert.notStrictEqual(otherStore, originalStore);
  assert.deepEqual(Array.from(otherStore.getSnapshot().types), [], "a different project starts with an empty schema");
  assert.deepEqual(Array.from(otherStore.getSnapshot().fields), []);
  assert.equal(storage.disk.has(storage.key(otherProject.path, ".lodestory/assets/schema.json")), false);
  assert.equal(storage.disk.has(storage.key(otherProject.path, templatesPath)), false);

  assert.equal(await workbench.closeProject(), true);
  await openReadyProject(workbench, originalProject);
  const restoredSessionId = workbench.getSnapshot().session.id;
  const restoredStore = sessions.get(restoredSessionId).store;
  assert.notStrictEqual(restoredStore, originalStore, "reopening creates a new store for the new workbench session");
  assert.equal(restoredStore.getSnapshot().loaded, true);
  assert.deepEqual(Array.from(restoredStore.getSnapshot().types, ({id, name, order}) => [id, name, order]), [
    [typeId, "功法", 0],
  ]);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(new Uint8Array(storage.disk.get(storage.key(originalProject.path, templatesPath))))), [
    {id: typeId, name: "功法", description: "修炼与施展的方法", order: 0, status: "active"},
  ], "the template metadata restores from its own file");
  assert.deepEqual(Array.from(restoredStore.getSnapshot().fields).sort((left, right) => left.order - right.order)
    .map(({id, title, order}) => [id, title, order]), [
    [secondFieldId, "效果", 0], [firstFieldId, "境界", 1],
  ], "field IDs, renamed titles, and order restore from project storage");

  assert.equal(await workbench.closeProject(), true);
  await f.createdCores.at(-1).unmountAll();
});

test("asset deletion survives a failed leave retry and persists after reopening the project", async () => {
  const {f, storage, controls} = persistentFixture();
  f.start(); await flushStartup();

  const layout = f.getService(f.requireSdk("@lodestory/sdk/layout").layoutKey);
  const workbench = f.getService(f.requireSdk("@lodestory/sdk/workbench").workbenchKey);
  const navigation = layout.getSnapshot().contents.find(({id}) => id === "asset-management.navigation");
  const sessions = navigation.render({active: true}).props.sessions;
  const target = {id: "delete-book", name: "待删除资产项目", path: "/stories/delete-book"};
  const typeId = "60000000-0000-4000-8000-000000000001";
  const templateFieldId = "60000000-0000-4000-8000-000000000002";
  const assetId = "60000000-0000-4000-8000-000000000003";
  const otherAssetId = "60000000-0000-4000-8000-000000000004";
  const customFieldId = "60000000-0000-4000-8000-000000000005";
  const templatesPath = ".lodestory/assets/templates.json";

  await openReadyProject(workbench, target);
  const sessionId = workbench.getSnapshot().session.id;
  const store = sessions.get(sessionId).store;
  assert.equal(await store.createType({id: typeId, name: "人物", description: "故事中的人物"}), true);
  assert.equal(await store.createField({id: templateFieldId, owner: {kind: "type", id: typeId},
    title: "身份", valueType: "text", config: {}}), true);
  assert.equal(await store.createAsset({id: assetId, name: "林舟", description: "待删除", typeId,
    values: {[templateFieldId]: "旅人"}}), true);
  assert.equal(await store.createField({id: customFieldId, owner: {kind: "asset", id: assetId},
    title: "秘密", valueType: "text", config: {}, defaultValue: "持有旧地图"}), true);
  assert.equal(await store.createAsset({id: otherAssetId, name: "沈遥", description: "保留", typeId, values: {}}), true);
  assert.equal(store.getSnapshot().assets.length, 2);
  assert.ok(store.getSnapshot().fields.some(field => field.id === customFieldId));
  assert.ok(storage.disk.has(storage.key(target.path, templatesPath)), "the template persists independently from the asset schema");

  controls.failAssetDataSave = true;
  assert.equal(await store.removeAsset(assetId), false, "a failed write retains the deletion as a dirty candidate");
  assert.deepEqual(Array.from(store.getSnapshot().assets, asset => asset.id), [otherAssetId]);
  assert.deepEqual(Array.from(store.getSnapshot().fields, field => field.id), [templateFieldId], "deleting the asset removes its own fields only");
  assert.equal(store.getSnapshot().dirty, true);
  assert.equal(await workbench.closeProject(), false, "a failed leave retry keeps the project session open");
  assert.strictEqual(workbench.getSnapshot().session.id, sessionId);
  assert.deepEqual(Array.from(store.getSnapshot().assets, asset => asset.id), [otherAssetId], "retry failure preserves the pending deletion");
  assert.equal(store.getSnapshot().dirty, true);

  controls.failAssetDataSave = false;
  assert.equal(await workbench.closeProject(), true, "leave retries and persists the deletion");
  assert.equal(sessions.has(sessionId), false);
  await openReadyProject(workbench, target);
  const reopenedId = workbench.getSnapshot().session.id;
  const reopenedStore = sessions.get(reopenedId).store;
  assert.deepEqual(Array.from(reopenedStore.getSnapshot().assets, asset => asset.id), [otherAssetId]);
  assert.deepEqual(Array.from(reopenedStore.getSnapshot().fields, field => field.id), [templateFieldId]);
  assert.equal(reopenedStore.getSnapshot().types[0].id, typeId, "the type template remains after asset deletion");

  assert.equal(await workbench.closeProject(), true);
  await f.createdCores.at(-1).unmountAll();
});

test("template deletion survives a failed save retry and preserves unrelated fields and objects", async () => {
  const {f, storage, controls} = persistentFixture();
  f.start(); await flushStartup();

  const layout = f.getService(f.requireSdk("@lodestory/sdk/layout").layoutKey);
  const workbench = f.getService(f.requireSdk("@lodestory/sdk/workbench").workbenchKey);
  const navigation = layout.getSnapshot().contents.find(({id}) => id === "asset-management.navigation");
  const sessions = navigation.render({active: true}).props.sessions;
  const target = {id: "delete-type-book", name: "类型删除项目", path: "/stories/delete-type-book"};
  const removedTypeId = "70000000-0000-4000-8000-000000000001";
  const retainedTypeId = "70000000-0000-4000-8000-000000000002";
  const removedFieldId = "70000000-0000-4000-8000-000000000003";
  const retainedFieldId = "70000000-0000-4000-8000-000000000004";
  const assetId = "70000000-0000-4000-8000-000000000005";
  const assetFieldId = "70000000-0000-4000-8000-000000000006";
  const templatesPath = ".lodestory/assets/templates.json";
  const removedFieldsPath = `.lodestory/assets/templates/${removedTypeId}.json`;
  const retainedFieldsPath = `.lodestory/assets/templates/${retainedTypeId}.json`;
  const retainedGroupPath = `.lodestory/assets/objects/${retainedTypeId}.json`;
  const unclassifiedGroupPath = ".lodestory/assets/objects/unclassified.json";

  await openReadyProject(workbench, target);
  const sessionId = workbench.getSnapshot().session.id;
  const store = sessions.get(sessionId).store;
  assert.equal(await store.createType({id: removedTypeId, name: "待删除类型", description: "待移除"}), true);
  assert.equal(await store.createType({id: retainedTypeId, name: "物品", description: "保留"}), true);
  assert.equal(await store.createField({id: removedFieldId, owner: {kind: "type", id: removedTypeId},
    title: "待移除字段", valueType: "text", config: {}}), true);
  assert.equal(await store.createField({id: retainedFieldId, owner: {kind: "type", id: retainedTypeId},
    title: "材质", valueType: "text", config: {}}), true);
  assert.equal(await store.createAsset({id: assetId, name: "旧地图", description: "未分类资产", typeId: null, values: {}}), true);
  assert.equal(await store.createField({id: assetFieldId, owner: {kind: "asset", id: assetId},
    title: "来源", valueType: "text", config: {}, defaultValue: "古书"}), true);

  controls.failAssetDataSave = true;
  assert.equal(await store.removeType(removedTypeId), false, "a failed field cleanup keeps the type deletion pending");
  assert.deepEqual(Array.from(store.getSnapshot().types, type => type.id), [removedTypeId, retainedTypeId],
    "the template remains visible until its field cleanup is saved");
  assert.deepEqual(Array.from(store.getSnapshot().fields, field => field.id).sort(), [retainedFieldId, assetFieldId].sort(),
    "deleting a type removes its fields while preserving asset-owned fields");
  assert.deepEqual(Array.from(store.getSnapshot().assets, asset => asset.id), [assetId]);
  assert.equal(store.getSnapshot().dirty, true);
  const diskBeforeRetry = JSON.parse(new TextDecoder().decode(new Uint8Array(storage.disk.get(storage.key(target.path, removedFieldsPath)))));
  assert.ok(diskBeforeRetry.fields.some(field => field.id === removedFieldId), "failed field cleanup leaves the previous template fields intact");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(new Uint8Array(storage.disk.get(storage.key(target.path, templatesPath))))).map(type => type.id),
    [removedTypeId, retainedTypeId], "failed deletion keeps the standalone template record list intact");

  assert.equal(await workbench.closeProject(), false, "a failed leave retry keeps the type-deletion session open");
  assert.strictEqual(workbench.getSnapshot().session.id, sessionId);
  assert.deepEqual(Array.from(store.getSnapshot().types, type => type.id), [removedTypeId, retainedTypeId],
    "the template still remains visible while the retry cannot persist field cleanup");
  assert.equal(store.getSnapshot().dirty, true);
  controls.failAssetDataSave = false;
  assert.equal(await workbench.closeProject(), true, "leave retries and persists the type deletion");

  await openReadyProject(workbench, target);
  const reopenedStore = sessions.get(workbench.getSnapshot().session.id).store;
  assert.deepEqual(Array.from(reopenedStore.getSnapshot().types, type => type.id), [retainedTypeId]);
  assert.deepEqual(Array.from(reopenedStore.getSnapshot().fields, field => field.id).sort(), [retainedFieldId, assetFieldId].sort());
  assert.deepEqual(Array.from(reopenedStore.getSnapshot().assets, asset => asset.id), [assetId]);
  assert.equal(reopenedStore.getSnapshot().assets[0].values[assetFieldId], "古书");
  assert.equal(storage.disk.has(storage.key(target.path, `.lodestory/assets/objects/${removedTypeId}.json`)), false,
    "deleting a template does not create an empty object group");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(new Uint8Array(
    storage.disk.get(storage.key(target.path, removedFieldsPath))))), {fields: []},
  "deleting a template clears its shared fields in the template field file");
  const unclassifiedGroup = JSON.parse(new TextDecoder().decode(new Uint8Array(
    storage.disk.get(storage.key(target.path, unclassifiedGroupPath)))));
  assert.deepEqual(unclassifiedGroup.fields.map(field => field.id), [assetFieldId],
    "unclassified custom fields remain with unclassified objects");
  assert.equal(storage.disk.has(storage.key(target.path, retainedGroupPath)), false,
    "template fields alone do not create an object group");
  assert.deepEqual(JSON.parse(new TextDecoder().decode(new Uint8Array(
    storage.disk.get(storage.key(target.path, retainedFieldsPath))))).fields.map(field => field.id), [retainedFieldId]);
  assert.deepEqual(JSON.parse(new TextDecoder().decode(new Uint8Array(storage.disk.get(storage.key(target.path, templatesPath))))).map(type => type.id),
    [retainedTypeId], "the confirmed template deletion updates only the template list after field cleanup succeeds");

  assert.equal(await workbench.closeProject(), true);
  await f.createdCores.at(-1).unmountAll();
});

test("template and object files stay isolated, including unclassified objects", async () => {
  const {f, storage} = persistentFixture();
  const target = {id: "template-scope-book", name: "模板范围项目", path: "/stories/template-scope"};
  const typeOneId = "80000000-0000-4000-8000-000000000001";
  const typeTwoId = "80000000-0000-4000-8000-000000000002";
  const fieldOneId = "80000000-0000-4000-8000-000000000003";
  const fieldTwoId = "80000000-0000-4000-8000-000000000004";
  const objectOneId = "80000000-0000-4000-8000-000000000005";
  const objectTwoId = "80000000-0000-4000-8000-000000000006";
  const unclassifiedObjectId = "80000000-0000-4000-8000-000000000007";
  const unclassifiedFieldId = "80000000-0000-4000-8000-000000000008";
  const templatesPath = ".lodestory/assets/templates.json";
  const groupPath = typeId => `.lodestory/assets/objects/${typeId ?? "unclassified"}.json`;
  const templateFieldsPath = typeId => `.lodestory/assets/templates/${typeId}.json`;
  const readJson = path => JSON.parse(new TextDecoder().decode(new Uint8Array(storage.disk.get(storage.key(target.path, path)))));
  const fieldOne = {id: fieldOneId, owner: {kind: "type", id: typeOneId}, title: "身份", valueType: "text", config: {}, order: 0, status: "active"};
  const fieldTwo = {id: fieldTwoId, owner: {kind: "type", id: typeTwoId}, title: "方位", valueType: "text", config: {}, order: 0, status: "active"};
  const unclassifiedField = {id: unclassifiedFieldId, owner: {kind: "asset", id: unclassifiedObjectId},
    title: "旧记载", valueType: "text", config: {}, order: 0, status: "active"};
  const objectOne = {id: objectOneId, name: "林舟", description: "人物记录", typeId: typeOneId, values: {[fieldOneId]: "旅人"}};
  const objectTwo = {id: objectTwoId, name: "霜城", description: "地点记录", typeId: typeTwoId, values: {[fieldTwoId]: "北境"}};
  const unclassifiedObject = {id: unclassifiedObjectId, name: "未分类记录", description: "尚未归入模板", typeId: null,
    values: {[unclassifiedFieldId]: "沿用旧稿"}};
  const files = new Map([
    [templatesPath, [
      {id: typeOneId, name: "人物", description: "角色", order: 0, status: "active"},
      {id: typeTwoId, name: "地点", description: "场景", order: 1, status: "active"},
    ]],
    [templateFieldsPath(typeOneId), {fields: [fieldOne]}],
    [templateFieldsPath(typeTwoId), {fields: [fieldTwo]}],
    [groupPath(typeOneId), {assets: [objectOne], fields: []}],
    [groupPath(typeTwoId), {assets: [objectTwo], fields: []}],
    [groupPath(null), {assets: [unclassifiedObject], fields: [unclassifiedField]}],
  ]);
  for (const [path, content] of files) {
    storage.disk.set(storage.key(target.path, path), Array.from(new TextEncoder().encode(JSON.stringify(content))));
  }
  storage.directories.add(storage.key(target.path, ".lodestory"));
  storage.directories.add(storage.key(target.path, ".lodestory/assets"));
  storage.directories.add(storage.key(target.path, ".lodestory/assets/objects"));
  storage.directories.add(storage.key(target.path, ".lodestory/assets/templates"));

  f.start(); await flushStartup();
  const layout = f.getService(f.requireSdk("@lodestory/sdk/layout").layoutKey);
  const workbench = f.getService(f.requireSdk("@lodestory/sdk/workbench").workbenchKey);
  const navigation = layout.getSnapshot().contents.find(({id}) => id === "asset-management.navigation");
  const sessions = navigation.render({active: true}).props.sessions;
  await openReadyProject(workbench, target);
  const store = sessions.get(workbench.getSnapshot().session.id).store;
  assert.deepEqual(Array.from(store.getSnapshot().assets, asset => [asset.id, asset.typeId]), [
    [objectOneId, typeOneId], [objectTwoId, typeTwoId], [unclassifiedObjectId, null],
  ]);
  assert.deepEqual(Array.from(store.getSnapshot().types, type => type.id), [typeOneId, typeTwoId]);
  assert.deepEqual(Array.from(store.getSnapshot().fields, field => field.id).sort(),
    [fieldOneId, fieldTwoId, unclassifiedFieldId].sort());

  const callsBeforeTemplateObjectEdit = storage.calls.length;
  assert.equal(store.selectType(typeTwoId), true);
  assert.equal(store.selectAsset(null), true);
  assert.equal(await store.updateAsset(objectTwoId, {values: {[fieldTwoId]: "北境·旧城区"}}), true);
  assert.equal(store.getSnapshot().selectedTypeId, typeTwoId);
  assert.equal(store.getSnapshot().selectedAssetId, null);
  assert.deepEqual(storage.calls.slice(callsBeforeTemplateObjectEdit)
    .filter(call => call.command === "save_project_file").map(call => call.args.path), [groupPath(typeTwoId)],
  "editing an object writes only its object's file");
  assert.deepEqual(readJson(templatesPath).map(({id}) => id), [typeOneId, typeTwoId]);
  assert.deepEqual(readJson(groupPath(typeOneId)), {
    assets: [objectOne],
    fields: [],
  });
  assert.deepEqual(readJson(templateFieldsPath(typeOneId)), {fields: [fieldOne]});
  assert.deepEqual(readJson(templateFieldsPath(typeTwoId)), {fields: [fieldTwo]});
  assert.deepEqual(readJson(groupPath(typeTwoId)).assets[0].values, {[fieldTwoId]: "北境·旧城区"});
  assert.deepEqual(readJson(groupPath(null)).assets, [unclassifiedObject]);
  assert.equal(readJson(groupPath(null)).fields[0].id, unclassifiedFieldId);

  const callsBeforeUnclassifiedEdit = storage.calls.length;
  assert.equal(store.selectType(null), true);
  assert.equal(store.selectAsset(null), true);
  assert.equal(await store.updateAsset(unclassifiedObjectId, {values: {[unclassifiedFieldId]: "沿用旧稿·已校订"}}), true);
  assert.equal(store.getSnapshot().selectedTypeId, null);
  assert.equal(store.getSnapshot().selectedAssetId, null);
  assert.equal(store.getSnapshot().assets.find(asset => asset.id === unclassifiedObjectId).typeId, null);
  const editWrites = storage.calls.slice(callsBeforeUnclassifiedEdit)
    .filter(call => call.command === "save_project_file").map(call => call.args.path);
  assert.deepEqual(editWrites, [groupPath(null)], "editing an unclassified object writes only its own group file");

  await workbench.closeProject();
  await openReadyProject(workbench, target);
  const reopened = sessions.get(workbench.getSnapshot().session.id).store;
  assert.equal(reopened.getSnapshot().assets.find(asset => asset.id === objectOneId).values[fieldOneId], "旅人");
  assert.equal(reopened.getSnapshot().assets.find(asset => asset.id === objectTwoId).values[fieldTwoId], "北境·旧城区");
  assert.equal(reopened.getSnapshot().assets.find(asset => asset.id === unclassifiedObjectId).values[unclassifiedFieldId], "沿用旧稿·已校订");
  assert.equal(readJson(groupPath(typeOneId)).assets.length, 1, "saving the unclassified group leaves the other groups intact");

  assert.equal(await workbench.closeProject(), true);
  await f.createdCores.at(-1).unmountAll();
});

function findReactElement(node, predicate) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findReactElement(child, predicate);
      if (found) return found;
    }
    return undefined;
  }
  if (!node || typeof node !== "object") return undefined;
  if (predicate(node)) return node;
  return findReactElement(node.props?.children, predicate);
}

test("template navigation renders saved colors while preserving selection", () => {
  const f = uiPluginFixture();
  f.React.useLayoutEffect = () => {};
  const {AssetTypeNavigation} = f.loadSource("plugins/asset-management/AssetManagementView.tsx");
  const session = {id: "color-session"};
  const snapshot = {types: [
    {id: "one", name: "人物", color: "#d8e5f2", order: 0, status: "active"},
    {id: "two", name: "物品", order: 1, status: "active"},
  ], assets: [], selectedTypeId: "one", loaded: true, loading: false, saving: false, blocked: false, dirty: false};
  const store = {getSnapshot: () => snapshot, subscribe: () => () => {}};
  const workbenchSnapshot = {session, active: true, busy: false};
  const props = {workbench: {getSnapshot: () => workbenchSnapshot, subscribe: () => () => {}},
    sessions: new Map([[session.id, {store, editing: new Set()}]]), active: true,
    contextMenus: {Region: function Region() {}}, onOpenTypes() {}, onOpenAssetList() {}};
  const outer = f.withHooks({}, () => AssetTypeNavigation(props));
  const tree = f.withHooks({}, () => outer.type(outer.props));
  const colored = findReactElement(tree, el => el.type === "button" && el.props["aria-label"] === "人物，0 个对象");
  const plain = findReactElement(tree, el => el.type === "button" && el.props["aria-label"] === "物品，0 个对象");
  assert.equal(colored.props.style["--asset-card-background"], "#d8e5f2");
  assert.equal(colored.props["aria-pressed"], true);
  assert.equal(plain.props.style, undefined);
});

test("template ordering stays enabled during its own save while other edits stay disabled", () => {
  const f = uiPluginFixture();
  f.React.useLayoutEffect = () => {};
  const {AssetTypeEditor} = f.loadSource("plugins/asset-management/AssetManagementView.tsx");
  const session = {id: "ordering-session"};
  const first = {id: "order-type-first", name: "功法", description: "", order: 0, status: "active"};
  const selected = {id: "order-type-selected", name: "兵器", description: "", order: 1, status: "active"};
  const last = {id: "order-type-last", name: "丹药", description: "", order: 2, status: "active"};
  const field = {id: "order-field", owner: {kind: "type", id: selected.id}, title: "品阶",
    valueType: "text", config: {}, order: 0, status: "active"};
  const snapshot = {types: [first, selected, last], assets: [], fields: [field], selectedTypeId: selected.id,
    selectedAssetId: null, typeCreationRequest: 0, loaded: true, loading: false, saving: true,
    reordering: true, dirty: true, blocked: false, error: null};
  const store = {getSnapshot: () => snapshot, subscribe: () => () => {}, selectAsset() { return true; }};
  const workbenchSnapshot = {session, active: true, busy: false};
  const props = {workbench: {getSnapshot: () => workbenchSnapshot, subscribe: () => () => {}},
    sessions: new Map([[session.id, {store, editing: new Set()}]]), active: true,
    contextMenus: {Region: function Region({children}) { return children; }}, onOpenTypes() {}, onOpenAssetList() {}};
  const outer = f.withHooks({}, () => AssetTypeEditor(props));
  const tree = f.withHooks({}, () => outer.type(outer.props));
  const orderButtons = findReactElement(tree, element => element.type?.name === "OrderButtons"
    && element.props.label === "模板“兵器”");
  const orderTree = f.withHooks({}, () => orderButtons.type(orderButtons.props));
  const button = label => findReactElement(orderTree, element => element.type?.name === "IconButton" && element.props.label === label);
  const rename = findReactElement(tree, element => element.type?.name === "Button"
    && element.props["aria-label"] === "修改“品阶”的字段名称");

  assert.equal(button("上移模板“兵器”")?.props.disabled, false);
  assert.equal(button("下移模板“兵器”")?.props.disabled, false);
  assert.equal(rename?.props.disabled, true, "field edits stay disabled while the schema is saving");
});

test("object view and search stay local while filtering both list modes", () => {
  const f = uiPluginFixture();
  // This fixture drives hook state directly; effects only manage focus and cleanup.
  f.React.useLayoutEffect = () => {};
  const {AssetRecordsEditor} = f.loadSource("plugins/asset-management/AssetRecordsView.tsx");
  const {createAssetEditorPanels} = f.loadSource("plugins/asset-management/assetEditorPanels.ts");
  const typeOne = {id: "view-type-one", name: "人物", description: "", order: 0, status: "active"};
  const typeTwo = {id: "view-type-two", name: "物品", description: "", order: 1, status: "active"};
  const nameField = {id: "view-name", owner: {kind: "type", id: typeOne.id}, title: "名称",
    valueType: "text", config: {}, order: 0, status: "active"};
  const abilityField = {id: "view-ability", owner: {kind: "type", id: typeOne.id}, title: "能力",
    valueType: "text", config: {}, order: 1, status: "active"};
  const unfilledField = {...abilityField, id: "view-unfilled", title: "未填写的模板字段", order: 2};
  const archivedField = {...abilityField, id: "view-archived", title: "已归档字段", order: 3, status: "archived"};
  const person = {id: "view-person", name: "林舟", description: "旅人", typeId: typeOne.id, color: "#d8e5f2",
    values: {[nameField.id]: "林舟", [abilityField.id]: "御风", [archivedField.id]: "旧记录"}};
  const customField = {...abilityField, id: "view-custom", title: "未填写的专属字段",
    owner: {kind: "asset", id: person.id}, order: 0};
  const archivedCustomField = {...customField, id: "view-custom-archived", order: 1, status: "archived"};
  const alchemist = {id: "view-alchemist", name: "青檀", description: "炼药师", typeId: typeOne.id,
    values: {[nameField.id]: "青檀", [abilityField.id]: "青莲地心火"}};
  const item = {id: "view-item", name: "青霜剑", description: "古剑", typeId: typeTwo.id, values: {}};
  const writes = [];

  function createResource(selectedTypeId) {
    const snapshot = {
      types: [typeOne, typeTwo], assets: [person, alchemist, item],
      fields: [nameField, abilityField, unfilledField, archivedField, customField, archivedCustomField],
      selectedTypeId, selectedAssetId: null, loaded: true, loading: false, saving: false,
      dirty: false, blocked: false, error: null, saveState: "saved",
    };
    const store = {
      getSnapshot() { return snapshot; },
      subscribe() { return () => {}; },
      selectType(id) { snapshot.selectedTypeId = id; return true; },
      selectAsset(id) {
        if (id !== null && !snapshot.assets.some(asset => asset.id === id)) return false;
        snapshot.selectedAssetId = id;
        return true;
      },
      createAsset(...args) { writes.push(["createAsset", ...args]); },
      updateAsset(...args) { writes.push(["updateAsset", ...args]); },
    };
    return {store, editing: new Set()};
  }

  let currentSession = {id: "view-session-one"};
  const workbenchSnapshot = {session: currentSession, active: true, busy: false};
  const workbench = {getSnapshot() { return workbenchSnapshot; }, subscribe() { return () => {}; }};
  const resources = new Map([[currentSession.id, createResource(typeOne.id)]]);
  const props = {
    workbench, sessions: resources, active: true, onOpenTypes() {},
    onOpenAsset: (sessionId, id) => resources.get(sessionId).store.selectAsset(id),
    onOpenAssetList: (sessionId, typeId) => {
      const {store} = resources.get(sessionId);
      return store.selectType(typeId) && store.selectAsset(null);
    },
    contextMenus: {Region: function Region() {}},
    assetEditor: createAssetEditorPanels(remove => remove()).service,
  };
  const editorHooks = {};
  const recordHooks = new Map();
  function render() {
    const editor = f.withHooks(editorHooks, () => AssetRecordsEditor(props));
    let hooks = recordHooks.get(editor.key);
    if (!hooks) recordHooks.set(editor.key, hooks = {});
    return f.withHooks(hooks, () => editor.type(editor.props));
  }
  function modeButton(tree, label) {
    return findReactElement(tree, element =>
      (element.type?.name === "Button" && element.props["aria-label"] === label)
      || (element.type?.name === "IconButton" && element.props.label === label));
  }
  function objectButton(tree, name) {
    return findReactElement(tree, element => element.type?.name === "Button" && element.props.title === name);
  }
  function searchField(tree) {
    return findReactElement(tree, element => element.type?.name === "SearchField" && element.props.label === "搜索对象");
  }
  function card(tree, name) {
    return findReactElement(tree, element => element.type === "li"
      && element.props.className === "asset-object-card" && objectButton(element, name));
  }
  function badgeLabel(card, scope) {
    return findReactElement(card, element => element.props["data-field-scope"] === scope)?.props["aria-label"];
  }
  const store = resources.get(currentSession.id).store;

  let tree = render();
  assert.equal(modeButton(tree, "列表视图")?.props["aria-pressed"], true, "a new project session starts in list mode");
  assert.ok(findReactElement(tree, element => element.type === "table" && element.props.className === "asset-object-table"));

  modeButton(tree, "卡片视图").props.onClick();
  tree = render();
  assert.equal(modeButton(tree, "卡片视图")?.props["aria-pressed"], true);
  assert.ok(findReactElement(tree, element => element.type === "ul" && element.props.className === "asset-object-cards"));
  assert.equal(card(tree, person.name).props.style["--asset-card-background"], person.color,
    "the saved object color is rendered as the exact card background");
  assert.equal(card(tree, person.name).props["data-colored"], true);
  assert.equal(card(tree, alchemist.name).props.style, undefined,
    "objects without a color keep the theme's default card surface");
  assert.equal(badgeLabel(card(tree, person.name), "template"), "模板字段 3 个",
    "template counts include unfilled active definitions and exclude archived fields even with retained values");
  assert.equal(badgeLabel(card(tree, person.name), "custom"), "专属字段 1 个",
    "custom counts use only the object's active definitions, including unfilled fields");
  assert.equal(badgeLabel(card(tree, alchemist.name), "custom"), "专属字段 0 个",
    "zero counts remain visible and do not include another object's fields");
  assert.ok(findReactElement(card(tree, person.name), element => element.type === "p" && element.props.children === person.description));
  assert.equal(findReactElement(tree, element => element.type === "dl"), undefined,
    "cards show field counts instead of expanding field values");
  assert.equal(searchField(tree)?.props.value, "");

  searchField(tree).props.onChange({currentTarget: {value: "青莲"}});
  tree = render();
  assert.equal(searchField(tree)?.props.value, "青莲");
  assert.equal(objectButton(tree, person.name), undefined, "search hides objects that do not match");
  assert.ok(objectButton(tree, alchemist.name), "search includes displayed field values");
  assert.equal(findReactElement(tree, element => element.type === "p" && element.props["aria-live"] === "polite")?.props.children,
    "1 / 2 个对象", "search reports matching and total object counts without repeating the badges");

  modeButton(tree, "列表视图").props.onClick();
  tree = render();
  assert.equal(searchField(tree)?.props.value, "青莲", "changing view preserves the local search query");
  assert.ok(findReactElement(tree, element => element.type === "table" && element.props.className === "asset-object-table"));
  assert.equal(objectButton(tree, person.name), undefined);
  assert.ok(objectButton(tree, alchemist.name), "list and card views share the same filtered objects");
  assert.ok(findReactElement(tree, element => element.type === "th" && element.props.children === nameField.title),
    "list view retains all active template field columns, including a field named 名称");
  assert.ok(findReactElement(tree, element => element.type === "span"
    && element.props.className === "asset-object-cell-value" && element.props.children === alchemist.name),
    "list view retains field values even when they repeat the object title");

  searchField(tree).props.onChange({currentTarget: {value: ""}});
  modeButton(render(), "卡片视图").props.onClick();
  tree = render();
  assert.ok(objectButton(tree, person.name));
  assert.ok(objectButton(tree, alchemist.name));
  objectButton(tree, person.name).props.onClick();
  tree = render();
  assert.ok(findReactElement(tree, element => element.type === "dt" && element.props.children === nameField.title));
  assert.ok(findReactElement(tree, element => element.type === "dd"
    && findReactElement(element, child => child.type === "span" && child.props.children === person.name)),
    "opening the card still exposes all field values in detail");
  assert.ok(findReactElement(tree, element => element.type?.name === "Button"
    && element.props["aria-label"] === `修改“${customField.title}”的属性标题`),
    "the counted unfilled custom field is available in detail");
  store.selectAsset(null);

  store.selectType(typeTwo.id);
  store.selectAsset(null);
  tree = render();
  assert.equal(modeButton(tree, "卡片视图")?.props["aria-pressed"], true, "changing template scope preserves the view mode");
  assert.ok(findReactElement(tree, element => element.type?.name === "Button" && element.props.title === item.name),
    "the card list renders objects from the newly selected template");
  assert.equal(badgeLabel(card(tree, item.name), "template"), "模板字段 0 个");
  assert.equal(badgeLabel(card(tree, item.name), "custom"), "专属字段 0 个");

  store.selectAsset(item.id);
  tree = render();
  assert.equal(modeButton(tree, "卡片视图"), undefined, "view controls are hidden while an object detail is open");
  store.selectAsset(null);
  tree = render();
  assert.equal(modeButton(tree, "卡片视图")?.props["aria-pressed"], true, "returning from object detail preserves the view mode");

  currentSession = {id: "view-session-two"};
  workbenchSnapshot.session = currentSession;
  resources.set(currentSession.id, createResource(typeOne.id));
  tree = render();
  assert.equal(modeButton(tree, "列表视图")?.props["aria-pressed"], true, "a new workbench session resets to list mode");
  assert.equal(modeButton(tree, "卡片视图")?.props["aria-pressed"], false);
  assert.deepEqual(writes, [], "view preference changes do not write asset schema data");
});

test("template navigation right-click deletion targets the chosen template and confirms before removal", async () => {
  const f = uiPluginFixture();
  f.React.useLayoutEffect = () => {};
  const {AssetTypeNavigation} = f.loadSource("plugins/asset-management/AssetManagementView.tsx");
  const session = {id: "delete-template-session"};
  const target = {id: "type-delete-me", name: "人物", description: "", order: 0, status: "active"};
  const other = {id: "type-keep", name: "地点", description: "", order: 1, status: "active"};
  const snapshot = {types: [target, other], assets: [], fields: [], selectedTypeId: null, selectedAssetId: null,
    loaded: true, loading: false, saving: false, dirty: false, blocked: false, error: null};
  const calls = [];
  const store = {
    getSnapshot: () => snapshot,
    subscribe: () => () => {},
    async removeType(id) {
      calls.push(id);
      snapshot.types = snapshot.types.filter(type => type.id !== id);
      return true;
    },
    async retry() { return true; },
  };
  const resource = {store, editing: new Set()};
  const workbenchSnapshot = {session, active: true, busy: false};
  const props = {workbench: {getSnapshot: () => workbenchSnapshot, subscribe: () => () => {}},
    sessions: new Map([[session.id, resource]]), active: true,
    contextMenus: {Region: function Region() {}}, onOpenTypes() {}, onOpenAssetList() {}};
  const outerHooks = {};
  const navigationHooks = {};
  function render() {
    const outer = f.withHooks(outerHooks, () => AssetTypeNavigation(props));
    return f.withHooks(navigationHooks, () => outer.type(outer.props));
  }

  let tree = render();
  const targetRegion = findReactElement(tree, element => element.type?.name === "Region"
    && element.props.context === target.id);
  const deleteEntry = targetRegion.props.items.find(entry => entry.id === "delete-template");
  assert.equal(typeof deleteEntry.onSelect, "function", "each template's right-click menu offers deletion");
  deleteEntry.onSelect(target.id);
  assert.equal(resource.editing.size, 1, "opening deletion confirmation marks this session as being edited");
  tree = render();
  const dialog = findReactElement(tree, element => element.type?.name === "Dialog" && element.props.title === "删除资产模板");
  assert.equal(dialog.props.open, true);
  assert.match(dialog.props.description, /人物/);
  assert.deepEqual(calls, [], "right-clicking opens confirmation without deleting immediately");

  const confirm = findReactElement(dialog, element => element.type?.name === "Button" && element.props.variant === "danger");
  await confirm.props.onClick();
  await new Promise(resolve => setImmediate(resolve));
  tree = render();
  assert.deepEqual(calls, [target.id], "confirmation deletes the template represented by the menu context");
  assert.deepEqual(snapshot.types.map(type => type.id), [other.id], "the other template remains unchanged");
  assert.equal(resource.editing.size, 0, "successful deletion releases the editing guard");
  assert.equal(findReactElement(tree, element => element.type?.name === "Dialog" && element.props.title === "删除资产模板")?.props.open, false);
});

test("object list right-click deletion targets objects in both list and card views", async () => {
  for (const mode of ["list", "cards"]) {
    const f = uiPluginFixture();
    f.React.useLayoutEffect = () => {};
    const {AssetRecordsEditor} = f.loadSource("plugins/asset-management/AssetRecordsView.tsx");
    const {createAssetEditorPanels} = f.loadSource("plugins/asset-management/assetEditorPanels.ts");
    const session = {id: `delete-object-${mode}`};
    const type = {id: "object-menu-type", name: "人物", description: "", order: 0, status: "active"};
    const asset = {id: `object-menu-${mode}`, name: "林舟", description: "旅人", typeId: type.id, values: {}};
    const snapshot = {types: [type], assets: [asset], fields: [], selectedTypeId: type.id, selectedAssetId: null,
      loaded: true, loading: false, saving: false, dirty: false, blocked: false, error: null};
    const calls = [];
    const store = {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
      selectAsset(id) { snapshot.selectedAssetId = id; return true; },
      async removeAsset(id) {
        calls.push(id);
        snapshot.assets = snapshot.assets.filter(item => item.id !== id);
        return true;
      },
      async retry() { return true; },
    };
    const resource = {store, editing: new Set()};
    const workbenchSnapshot = {session, active: true, busy: false};
    const props = {workbench: {getSnapshot: () => workbenchSnapshot, subscribe: () => () => {}},
      sessions: new Map([[session.id, resource]]), active: true, onOpenTypes() {},
      onOpenAsset: (_sessionId, id) => store.selectAsset(id),
      onOpenAssetList: () => store.selectAsset(null),
      contextMenus: {Region: function Region() {}}, assetEditor: createAssetEditorPanels(remove => remove()).service};
    const editorHooks = {};
    const recordHooks = {};
    function render() {
      const outer = f.withHooks(editorHooks, () => AssetRecordsEditor(props));
      return f.withHooks(recordHooks, () => outer.type(outer.props));
    }

    let tree = render();
    if (mode === "cards") {
      findReactElement(tree, element => element.type?.name === "IconButton" && element.props.label === "卡片视图").props.onClick();
      tree = render();
      assert.ok(findReactElement(tree, element => element.type === "ul" && element.props.className === "asset-object-cards"),
        "the card view renders the object-specific context-menu region");
    } else {
      assert.ok(findReactElement(tree, element => element.type === "table" && element.props.className === "asset-object-table"),
        "the list view renders the object-specific context-menu region");
    }

    const objectRegion = findReactElement(tree, element => element.type?.name === "Region" && element.props.context === asset.id);
    assert.ok(objectRegion, `${mode} view binds its right-click menu to the object ID`);
    const deleteEntry = objectRegion.props.items.find(entry => entry.id === "delete-object");
    assert.equal(deleteEntry.disabled(asset.id), false);
    deleteEntry.onSelect(asset.id);
    tree = render();
    const dialog = findReactElement(tree, element => element.type?.name === "Dialog" && element.props.title === "删除对象");
    assert.equal(dialog.props.open, true);
    assert.match(dialog.props.description, /林舟/);
    assert.deepEqual(calls, [], "the right-click action asks for confirmation first");

    findReactElement(dialog, element => element.type?.name === "Button" && element.props.variant === "danger").props.onClick();
    await new Promise(resolve => setImmediate(resolve));
    tree = render();
    assert.deepEqual(calls, [asset.id], `${mode} view removes the object associated with the menu region`);
    assert.equal(snapshot.assets.length, 0);
    assert.equal(findReactElement(tree, element => element.type?.name === "Dialog" && element.props.title === "删除对象")?.props.open, false);
    assert.equal(resource.editing.size, 0);
  }
});
