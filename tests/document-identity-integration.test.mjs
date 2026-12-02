import assert from "node:assert/strict";
import test from "node:test";
import {byteStorageFixture} from "./helpers/byteStorageFixture.mjs";

const indexPath = ".lodestory/documents/index.json";
const encode = text => [...new TextEncoder().encode(text)];
const readIndex = fixture => JSON.parse(new TextDecoder().decode(Uint8Array.from(fixture.disk.get(`/book/${indexPath}`))));

function openWorkspace(fixture) {
  const controller = fixture.files();
  const {createDocumentFiles} = fixture.f.loadModule("plugins/documents/documentFiles.ts");
  const {createDocumentWorkspace} = fixture.f.loadModule("plugins/documents/createDocumentWorkspace.ts");
  const {createDocumentIdentityIndex} = fixture.f.loadModule("plugins/documents/documentIdentityIndex.ts");
  const workspace = createDocumentWorkspace(createDocumentFiles(controller.service), {
    identities: createDocumentIdentityIndex(controller.service),
  });
  return {
    workspace,
    async dispose() { await workspace.dispose(); await controller.dispose(); },
  };
}

test("legacy TXT receives one durable identity, including across closed-document renames and sessions", async () => {
  const fixture = byteStorageFixture();
  fixture.directories.add("/book/章节");
  const bytes = encode("\uFEFF原稿\r\n\r\n");
  fixture.disk.set("/book/章节/旧稿.txt", bytes);
  let session = openWorkspace(fixture);
  const activeDocument = () => session.workspace.service.getSnapshot().documents.find(
    document => document.id === session.workspace.service.getSnapshot().activeId);
  try {
    assert.equal(fixture.disk.has(`/book/${indexPath}`), false);
    assert.equal(await session.workspace.service.open("章节/旧稿.txt"), true);
    assert.equal(await session.workspace.beforeLeave(), true);
    const original = activeDocument();
    assert.match(original.persistentId, /^[0-9a-f-]{36}$/);
    assert.equal(readIndex(fixture).documents[original.persistentId], "章节/旧稿.txt");
    assert.deepEqual(fixture.disk.get("/book/章节/旧稿.txt"), bytes);
    assert.equal(await session.workspace.service.close(original.id), true);
    assert.equal(await session.workspace.service.renamePath("章节", "新章节"), true);
    assert.equal(await session.workspace.service.renamePath("新章节/旧稿.txt", "新章节/新稿.txt"), true);
    assert.equal(await session.workspace.beforeLeave(), true);
    assert.deepEqual(readIndex(fixture).documents, {[original.persistentId]: "新章节/新稿.txt"});
    await session.dispose();

    session = openWorkspace(fixture);
    assert.equal(await session.workspace.service.open("新章节/新稿.txt"), true);
    assert.equal(await session.workspace.beforeLeave(), true);
    assert.equal(activeDocument().persistentId, original.persistentId);
    await session.workspace.service.saveAs(activeDocument().id, "副本.txt", "副本正文");
    assert.equal(await session.workspace.beforeLeave(), true);
    assert.ok(activeDocument().persistentId);
    assert.notEqual(activeDocument().persistentId, original.persistentId);
    assert.deepEqual(fixture.disk.get("/book/新章节/新稿.txt"), bytes);
  } finally {
    await session.dispose();
  }
});

test("an unreadable index preserves its bytes and a failed create can be retried without losing the TXT", async () => {
  let failCreate = true;
  const fixture = byteStorageFixture({onInvoke(command, args) {
    if (failCreate && command === "create_project_file" && args.path === indexPath) throw new Error("目录不可写");
  }});
  const bytes = encode("旧项目正文");
  const rejectedIndex = encode('{"format":"lodestory.document-index","schemaVersion":2,"documents":{}}');
  fixture.directories.add("/book/.lodestory/documents");
  fixture.disk.set(`/book/${indexPath}`, rejectedIndex);
  fixture.disk.set("/book/旧稿.txt", bytes);
  const {workspace, dispose} = openWorkspace(fixture);
  const document = () => workspace.service.getSnapshot().documents[0];
  try {
    assert.equal(await workspace.service.open("旧稿.txt"), true);
    await workspace.beforeLeave();
    assert.equal(document().persistentId, undefined);
    assert.match(workspace.service.getSnapshot().error, /格式或版本/);
    assert.deepEqual(fixture.disk.get(`/book/${indexPath}`), rejectedIndex);
    assert.equal(document().content, "旧项目正文");

    fixture.disk.delete(`/book/${indexPath}`);
    assert.equal(await workspace.service.open("旧稿.txt"), true);
    await workspace.beforeLeave();
    assert.equal(document().persistentId, undefined);
    assert.match(workspace.service.getSnapshot().error, /目录不可写/);
    assert.deepEqual(fixture.disk.get("/book/旧稿.txt"), bytes);

    failCreate = false;
    assert.equal(await workspace.service.open("旧稿.txt"), true);
    await workspace.beforeLeave();
    assert.equal(readIndex(fixture).documents[document().persistentId], "旧稿.txt");
    assert.equal(workspace.service.getSnapshot().error, null);
  } finally {
    await dispose();
  }
});
