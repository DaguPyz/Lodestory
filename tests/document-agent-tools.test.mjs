import assert from "node:assert/strict";
import test from "node:test";
import {byteStorageFixture} from "./helpers/byteStorageFixture.mjs";

const scope = {projectSessionId: "book", sessionId: "chat"};
const chapter = "上篇/第三章.txt";
const accept = async () => true;
const target = ({path, revision}) => ({path, revision});

function fixture(t, initial = "原文", options) {
  const storage = byteStorageFixture(options);
  const {loadModule} = storage.f;
  const put = (text, path = chapter) => storage.disk.set("/book/" + path, [...Buffer.from(text)]);
  const diskText = () => Buffer.from(storage.disk.get("/book/" + chapter)).toString();
  put(initial);
  const controller = storage.files();
  const files = loadModule("plugins/documents/documentFiles.ts").createDocumentFiles(controller.service);
  const workspace = loadModule("plugins/documents/createDocumentWorkspace.ts").createDocumentWorkspace(files);
  const {service} = workspace;
  const tools = loadModule("plugins/agent-tools/agentToolsPlugin.ts").createAgentTools().service;
  const removers = [];
  const entries = [{name: "上篇", path: "上篇", children: [{name: "第三章.txt", path: chapter}]}];
  const catalogs = {getCatalog: () => ({getSnapshot: () => ({entries})})};
  loadModule("plugins/documents/agentActions.ts").registerAgentActions({
    get: key => key === "app/agent-tools" ? tools : catalogs, track: x => x,
  }, id => id === scope.projectSessionId ? workspace : undefined, removers);
  t.after(async () => {
    for (const remove of removers.reverse()) await remove();
    assert.equal(tools.listTools(scope).length, 0);
    await workspace.dispose();
    await controller.dispose();
  });
  const invoke = (name, args, authorize, signal = new AbortController().signal) => tools.invokeTool({
    ...scope, ...tools.listTools(scope).find(item => item.name === name), args, authorize, signal,
    turnId: "turn", callId: crypto.randomUUID(),
  });
  async function run(name, args, authorize = accept) {
    const result = await invoke(name, args, authorize);
    assert.equal(result.ok, true, result.error);
    return result.value;
  }
  const read = (args = {}) => run("readDocument", args, () => assert.fail("Reads must not ask for approval"));
  function mount(selection = {start: 0, end: 0}) {
    const id = service.getSnapshot().activeId;
    const draft = {text: service.getSnapshot().documents.find(d => d.id === id).content, edits: 0};
    service.registerContentReader(id, () => draft.text);
    service.registerTextEditor(id, {
      getSelection: () => selection,
      applyTextEdit({content, start, end, text}) {
        assert.equal(content, draft.text);
        draft.text = content.slice(0, start) + text + content.slice(end);
        draft.edits++;
        return service.update(id, draft.text);
      },
    });
    return draft;
  }
  return {tools, workspace, service, invoke, read, run, mount, entries, put, diskText, calls: storage.calls};
}

test("manuscript tools stay scoped to visible project TXT chapters, read unopened ranges and resolve unique names", async t => {
  const {tools, service, entries, invoke, read, calls} = fixture(t, "第一行\r\n第二行");
  const list = tools.listTools(scope);
  assert.deepEqual(Array.from(list, item => item.name), ["readDocument", "insertDocumentText", "replaceDocumentText", "deleteDocumentText"]);
  assert.equal(list.filter(tool => tool.modifiesProject).length, 3);
  assert.doesNotMatch(JSON.stringify(list), /\p{Script=Han}/u);
  assert.equal(tools.listTools({...scope, projectSessionId: "other"}).length, 0);
  for (const path of ["../上篇/第三章.txt", ".lodestory/私密.txt", "/外部.txt", "上篇/.隐藏.txt", "文件.md", "不存在.txt", "C:\\外部.txt"]) {
    assert.equal((await invoke("readDocument", {path})).ok, false);
  }
  assert.equal(calls.length, 0);
  const page = await read({chapter: "第三章", start: 5});
  assert.equal(page.text, "第二行");
  assert.equal(page.path, chapter);
  assert.equal((await read({path: chapter, end: 3})).text, "第一行");
  assert.equal(service.getSnapshot().documents.length, 0);
  entries.push({name: "第三章.txt", path: "第三章.txt"});
  assert.match((await invoke("readDocument", {chapter: "第三章"})).error, /多篇/);
  assert.equal((await invoke("readDocument", {})).ok, false);
});

test("reads live input, resolves repeated passages by selection and saves localized edits preserving BOM and CRLF", async t => {
  const {service, invoke, run, read, diskText, mount} = fixture(t);
  await service.open(chapter);
  const draft = mount({start: 5, end: 7});
  draft.text = "\uFEFF晚风\r\n晚风";
  const selected = await read({selection: true});
  assert.equal(selected.text, "晚风");
  assert.equal(selected.start, 5);
  const edit = {...target(selected), original: selected.text, text: "晨风\n微凉"};
  assert.match((await invoke("replaceDocumentText", edit, accept)).error, /多次/);
  assert.match((await invoke("replaceDocumentText", {...edit, start: 3}, accept)).error, /不符/);
  await run("replaceDocumentText", {...edit, start: 5}, async change => {
    assert.match(change.target, /替换正文.*第三章.txt.*第 2 行/);
    assert.match(change.content, /修改前[\s\S]*【晚风】[\s\S]*修改后[\s\S]*【晨风\r\n微凉】/);
    return true;
  });
  assert.equal(diskText(), "\uFEFF晚风\r\n晨风\r\n微凉");
  const next = await read({find: "晨风"});
  assert.equal(next.start, 5);
  await run("insertDocumentText", {...target(next), start: next.end, text: "起"});
  assert.equal(diskText(), "\uFEFF晚风\r\n晨风起\r\n微凉");
  await run("deleteDocumentText", {...target(await read()), original: "起"});
  assert.equal(diskText(), "\uFEFF晚风\r\n晨风\r\n微凉");
  assert.equal(draft.edits, 3);
});

test("UTF-16 pages, BOM, newlines and non-BMP characters cannot be split by an edit", async t => {
  const body = "文".repeat(1499) + "🌔\r\n尾";
  const {read, invoke} = fixture(t, "\uFEFF" + body);
  const page = await read({path: chapter});
  assert.equal(page.nextStart, 1500);
  const next = await read({path: chapter, start: page.nextStart, end: page.rangeEnd});
  assert.equal(next.nextStart, null);
  assert.equal(page.text + next.text, body);
  for (const start of [0, 1501, 1503, 1506]) {
    assert.match((await invoke("insertDocumentText", {...target(page), start, text: "!"}, accept)).error, /范围无效/);
  }
  assert.match((await invoke("insertDocumentText", {...target(page), start: 1, text: "\ud800"}, accept)).error, /无效字符/);
});

test("missing authorization, denial, cancellation and stale unopened drafts never write", async t => {
  const {read, invoke, service, put, diskText, calls} = fixture(t);
  const args = {...target(await read({path: chapter})), original: "原文"};
  assert.match((await invoke("deleteDocumentText", args)).error, /授权/);
  assert.match((await invoke("deleteDocumentText", args, async () => false)).error, /拒绝/);
  const cancel = new AbortController();
  const aborted = await invoke("deleteDocumentText", args, async () => { cancel.abort(); return true; }, cancel.signal);
  assert.equal(aborted.ok, false);
  assert.equal(service.getSnapshot().documents.length, 0);
  assert.match((await invoke("deleteDocumentText", args, async () => { put("后来的内容"); return true; })).error, /已变化/);
  assert.equal(diskText(), "后来的内容");
  assert.equal(calls.some(c => c.command === "save_project_file" || c.command === "delete_project_file"), false);
});

test("rechecks the full source at preview, authorization and lazy editor mount, even if target passage is unchanged", async t => {
  const {service, invoke, read, mount} = fixture(t);
  await service.open(chapter);
  const draft = mount();
  const edit = {...target(await read()), start: 0, original: "原文", text: "改稿"};
  const result = await invoke("replaceDocumentText", edit, async () => { draft.text += "新字"; return true; });
  assert.match(result.error, /已变化/);
  assert.equal(draft.edits, 0);
  assert.equal(service.getSnapshot().documents[0].content, "原文新字");
  assert.match((await invoke("replaceDocumentText", edit, accept)).error, /已变化/);
  const fresh = {...edit, ...target(await read())};
  const reopen = await invoke("replaceDocumentText", fresh, async () => {
    await service.close(service.getSnapshot().activeId);
    await service.open(chapter);
    return true;
  });
  assert.match(reopen.error, /已变化/);
  const late = await invoke("replaceDocumentText", fresh, async () => {
    setTimeout(() => { mount().text = "编辑器载入后的修改"; }, 10);
    return true;
  });
  assert.match(late.error, /已变化/);
  assert.equal(service.getSnapshot().documents[0].content, "编辑器载入后的修改");
});

test("save failures keep a recoverable draft and report that the edit must not be repeated", async t => {
  let fail = true;
  const {service, invoke, read, mount, diskText} = fixture(t, "", {onInvoke(command) {
    if (fail && command === "save_project_file") throw new Error("磁盘写入失败");
  }});
  await service.open(chapter);
  const draft = mount();
  const args = {...target(await read()), start: 0, text: "起笔"};
  const result = await invoke("insertDocumentText", args, accept);
  fail = false;
  assert.match(result.error, /已修改但未能保存/);
  assert.equal(diskText(), "");
  assert.equal(service.getSnapshot().documents[0].content, "起笔");
  assert.match((await invoke("insertDocumentText", args, accept)).error, /已变化/);
  assert.equal(draft.edits, 1);
  assert.equal(await service.save(service.getSnapshot().activeId), true);
  assert.equal(diskText(), "起笔");
});

test("two approvals for one revision cannot both apply, and clearing all text leaves a saved empty file", async t => {
  const {service, invoke, read, mount, calls, diskText} = fixture(t);
  await service.open(chapter);
  const editor = mount();
  const page = await read();
  let resume;
  const waiting = new Promise(resolve => { resume = resolve; });
  let ready;
  const pending = new Promise(resolve => { ready = resolve; });
  const first = invoke("insertDocumentText", {...target(page), start: 0, text: "起笔"}, async () => {
    ready();
    return waiting;
  });
  await pending;
  const second = await invoke("deleteDocumentText", {...target(page), original: page.text}, accept);
  resume(true);
  assert.equal(second.ok, true);
  assert.match((await first).error, /已变化/);
  assert.equal(editor.edits, 1);
  assert.equal(diskText(), "");
  assert.equal(service.getSnapshot().documents.length, 1);
  assert.ok(!calls.some(c => c.command === "delete_project_file"));
});
