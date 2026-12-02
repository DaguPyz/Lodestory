import assert from "node:assert/strict";
import test from "node:test";
import {createMainFixture} from "./helpers/mainStartupFixture.mjs";

function createFiles(initialPaths, {openGate} = {}) {
  const listeners = new Set();
  const pathListeners = new Set();
  const files = initialPaths.map(path => ({
    path, fileName: path.split("/").at(-1), content: `原文:${path}`,
    dirty: false, saveState: "saved", saveError: null,
  }));
  const renameStarted = {};
  renameStarted.promise = new Promise(resolve => { renameStarted.resolve = resolve; });
  let pendingRename;
  const calls = [];
  const notify = () => { for (const listener of [...listeners]) listener(); };
  const service = {
    getSnapshot: () => ({files, blocked: false, error: null}),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    subscribePathChanges(listener) { pathListeners.add(listener); return () => pathListeners.delete(listener); },
    async open(path) {
      if (openGate) await openGate.promise;
      return files.find(file => file.path === path) ?? null;
    },
    update(path, content) {
      const index = files.findIndex(file => file.path === path);
      if (index < 0) return false;
      files[index] = {...files[index], content, dirty: true, saveState: "pending"};
      calls.push(["write", path, content]);
      notify();
      return true;
    },
    async save(path) {
      calls.push(["save", path]);
      const index = files.findIndex(file => file.path === path);
      if (index < 0) return false;
      files[index] = {...files[index], dirty: false, saveState: "saved"};
      notify();
      return true;
    },
    renamePath(fromPath, toPath) {
      calls.push(["rename", fromPath, toPath]);
      renameStarted.resolve();
      return new Promise(resolve => {
        pendingRename = success => {
          if (success) {
            for (const listener of [...pathListeners]) listener({fromPath, toPath});
            for (let index = 0; index < files.length; index += 1) {
              const file = files[index];
              const nextPath = file.path === fromPath ? toPath
                : file.path.startsWith(`${fromPath}/`) ? `${toPath}${file.path.slice(fromPath.length)}` : null;
              if (nextPath) files[index] = {...file, path: nextPath, fileName: nextPath.split("/").at(-1)};
            }
            notify();
          }
          resolve(success);
        };
      });
    },
  };
  return {service, files, calls, renameStarted, finishRename: success => pendingRename(success)};
}

function createWorkspace(files) {
  const fixture = createMainFixture();
  return fixture.loadModule("plugins/documents/createDocumentWorkspace.ts").createDocumentWorkspace(files.service);
}

test("folder rename preserves open descendant tabs, selection, and edits queued during the native rename", async () => {
  const files = createFiles(["notes/one.txt", "notes/sub/two.txt", "elsewhere.txt"]);
  const workspace = createWorkspace(files);
  await workspace.service.open("elsewhere.txt");
  await workspace.service.open("notes/one.txt");
  await workspace.service.open("notes/sub/two.txt");
  const openedIds = Array.from(workspace.service.getSnapshot().documents, document => document.openId);
  assert.equal(new Set(openedIds).size, 3);
  const activeBefore = workspace.service.getSnapshot().activeId;
  let liveEditorText = "原文:notes/sub/two.txt";
  const oldActiveId = activeBefore;
  workspace.service.registerContentReader(oldActiveId, () => liveEditorText);

  const rename = workspace.service.renamePath("notes", "archive");
  await files.renameStarted.promise;
  assert.equal(workspace.service.getSnapshot().renamingPath, "notes");
  assert.equal(workspace.service.getSnapshot().blocked, true);

  liveEditorText = "重命名期间的最新输入";
  assert.equal(workspace.service.update(oldActiveId, liveEditorText), true);
  const unrelatedId = encodeURIComponent("elsewhere.txt");
  assert.equal(workspace.service.update(unrelatedId, "其他文档仍可编辑"), true);
  files.finishRename(true);
  assert.equal(await rename, true);

  const snapshot = workspace.service.getSnapshot();
  assert.deepEqual(Array.from(snapshot.documents, ({path}) => path), ["elsewhere.txt", "archive/one.txt", "archive/sub/two.txt"]);
  assert.deepEqual(Array.from(snapshot.documents, document => document.openId), openedIds);
  assert.equal(snapshot.activeId, encodeURIComponent("archive/sub/two.txt"));
  assert.equal(snapshot.documents[2].content, "重命名期间的最新输入");
  assert.equal(files.files.find(file => file.path === "archive/sub/two.txt").content, "重命名期间的最新输入");
  assert.equal(files.files.find(file => file.path === "elsewhere.txt").content, "其他文档仍可编辑");
  await workspace.dispose();
});

test("a failed destination rename keeps queued editor input on the original path", async () => {
  const files = createFiles(["notes/one.txt"]);
  const workspace = createWorkspace(files);
  await workspace.service.open("notes/one.txt");
  const id = encodeURIComponent("notes/one.txt");
  let liveEditorText = "原文:notes/one.txt";
  workspace.service.registerContentReader(id, () => liveEditorText);

  const rename = workspace.service.renamePath("notes", "archive");
  await files.renameStarted.promise;
  liveEditorText = "保留在原路径的输入";
  assert.equal(workspace.service.update(id, liveEditorText), true);
  files.finishRename(false);
  assert.equal(await rename, false);

  const snapshot = workspace.service.getSnapshot();
  assert.equal(snapshot.documents[0].path, "notes/one.txt");
  assert.equal(snapshot.documents[0].content, "保留在原路径的输入");
  assert.equal(files.files[0].content, "保留在原路径的输入");
  assert.equal(snapshot.renamingPath, null);
  await workspace.dispose();
});

test("rename waits for a pending open and keeps the opened document at its new path", async () => {
  let release;
  const openGate = {promise: new Promise(resolve => { release = resolve; })};
  const files = createFiles(["notes/one.txt"], {openGate});
  const workspace = createWorkspace(files);
  const opening = workspace.service.open("notes/one.txt");
  const rename = workspace.service.renamePath("notes/one.txt", "notes/final.txt");
  await Promise.resolve();
  assert.equal(files.calls.some(([operation]) => operation === "rename"), false, "the file is not moved while its read is pending");
  release();
  assert.equal(await opening, true);
  await files.renameStarted.promise;
  files.finishRename(true);
  assert.equal(await rename, true);
  const snapshot = workspace.service.getSnapshot();
  assert.equal(snapshot.documents[0].path, "notes/final.txt");
  assert.equal(snapshot.documents[0].content, "原文:notes/one.txt");
  await workspace.dispose();
});
