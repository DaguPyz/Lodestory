import test from "node:test";
import assert from "node:assert/strict";
import {setImmediate as tick} from "node:timers/promises";
import {byteStorageFixture} from "./helpers/byteStorageFixture.mjs";
import {createMainFixture} from "./helpers/mainStartupFixture.mjs";

const model = {connectionId: "a", modelConfigId: "one"};
const other = {...model, connectionId: "b"};
const settings = () => ({schemaVersion: 1, defaultModel: model, connections: ["a", "b"].map(id => ({
  id, name: id, provider: "custom", protocol: "responses", baseUrl: "https://" + id + ".example/v1",
  credentialRef: "credential-" + id, models: [{id: "one", modelId: "shared"}],
}))});
function pending(sessionId, sequence) {
  return {id: "turn-" + sequence, sessionId, sequence, status: "running", input: "问题" + sequence,
    model, provider: "a", modelId: "shared", references: [{sourceId: "c", title: "第一章", text: "风起"}], messages: []};
}
function projectFixture(options) {
  const fixture = byteStorageFixture(options);
  const {openAgentProject} = fixture.f.loadModule("plugins/agent-context/project.ts");
  return {...fixture, open: (id = "project", path = "/book") => openAgentProject(id, fixture.files(path).service)};
}
const dir = "/book/.lodestory/agent/";

test("agent history keeps complete turns, falls back from a corrupt summary and rebuilds the index", async () => {
  const {open, disk} = projectFixture();
  const first = await open();
  const project = first.service;
  const chat = await project.create(model);
  await project.setMemory(["第三人称"]);
  for (let n = 1; n <= 14; n++) {
    const turn = pending(chat, n);
    await project.begin(turn);
    if (n === 10) project.summarize(chat, turn.id, {through: 8, text: "摘要"});
    project.record({...turn, status: "completed", messages: [{type: "text", text: "回答"}]}, true);
    if (n === 10) assert.deepEqual(Array.from((await project.history(chat)).turns, t => t.sequence), [9, 10]);
  }
  await project.update(chat, {model: other});
  const second = await project.create(model);
  assert.equal((await project.history(second)).turns.length, 0);
  await project.select(chat);
  await first.stop();
  first.dispose();
  const reopened = await open("reopened");
  const snap = reopened.service.getSnapshot;
  assert.equal(snap().selected, chat);
  assert.equal(snap().sessions.find(s => s.id === chat).model.connectionId, "b");
  assert.equal(snap().turns.length, 12);
  await reopened.service.loadEarlier();
  assert.equal(snap().turns[0].model.connectionId, "a");
  assert.equal(snap().turns[0].references[0].text, "风起");
  assert.equal((await reopened.service.history(chat)).summary.through, 8);
  reopened.dispose();
  disk.delete(dir + "index.json");
  disk.set(dir + "sessions/" + chat + "/summary.json", [...Buffer.from("{")]);
  const recovered = await open("recovered");
  await recovered.ready();
  assert.equal(recovered.service.getSnapshot().sessions.length, 2);
  assert.equal((await recovered.service.history(chat)).turns.length, 14);
  assert.ok(disk.has(dir + "index.json"));
  assert.equal(recovered.service.getSnapshot().memory[0], "第三人称");
  const blank = (await open("other", "/elsewhere")).service.getSnapshot();
  assert.equal(blank.memory.length + blank.sessions.length, 0);
});

test("agent recovery never replays unfinished calls and deletion resumes after a failed cleanup", async () => {
  let fail = false;
  const {disk, open} = projectFixture({onInvoke(command) {
    if (fail && command === "delete_project_file") throw new Error("busy");
  }});
  const first = await open();
  await first.service.setMemory(["保留"]);
  const otherId = await first.service.create(model);
  const id = await first.service.create(model);
  const turn = {...pending(id, 1), messages: [{type: "tool", name: "change", args: {}, callId: "x"}]};
  await first.service.begin(turn);
  first.dispose();
  const recovered = await open("reopen");
  await recovered.ready();
  const project = recovered.service;
  assert.equal(project.getSnapshot().turns[0].status, "interrupted");
  assert.equal(project.getSnapshot().turns[0].messages[0].result, undefined);
  fail = true;
  await assert.rejects(project.remove(id));
  assert.ok(project.getSnapshot().error);
  assert.ok(JSON.parse(Buffer.from(disk.get(dir + "sessions/" + id + "/metadata.json"))).deleting);
  recovered.dispose();
  fail = false;
  const next = await open("retry");
  await next.ready();
  assert.equal(next.service.getSnapshot().selected, otherId);
  assert.equal(next.service.getSnapshot().memory[0], "保留");
  assert.equal([...disk.keys()].some(path => path.includes(id)), false);
});

function runtime() {
  const f = createMainFixture({sameRealm: true, moduleMocks: {"@tauri-apps/api/core": {
    isTauri: () => true, Channel: class {constructor(handler) { this.onmessage = handler; }},
  }}});
  const calls = [];
  const config = settings();
  const services = new Map([
    ["app/config", {register: () => () => {}, getSnapshot: item => item.id === "agent.writingPreferences" ? "含蓄" : config}],
    ["app/tauri-invoke", {async invoke(command, args) {calls.push({command, ...args});}}],
  ]);
  const activate = (path, name) => {
    const plugin = f.loadModule("plugins/" + path)[name]();
    plugin.activate({get: key => services.get(key), provide: (key, service) => services.set(key, service)});
    return plugin;
  };
  const transport = activate("ai-model-request/aiModelRequestPlugin.ts", "createAiModelRequestPlugin");
  const tools = f.loadModule("plugins/agent-tools/agentToolsPlugin.ts").createAgentTools();
  services.set("app/agent-tools", tools.service);
  return {calls, services, config, transport, tools: tools.service, activate};
}

test("MiMo discovery excludes speech-only IDs without restricting other compatible endpoints", async () => {
  const {calls, services, transport} = runtime();
  const access = services.get("app/agent-model-access");
  const all = ["mimo-v2.6-pro", "mimo-v2.5-tts", "mimo-v2.5-tts-voiceclone", "mimo-v2.5-asr", "mimo-future"];
  for (const [baseUrl, expected] of [
    ["https://api.xiaomimimo.com/v1", ["mimo-v2.6-pro", "mimo-future"]],
    ["https://gateway.test/v1", all],
  ]) {
    const result = access.listModels({protocol: "chat-completions", baseUrl, credentialRef: null}, new AbortController().signal);
    assert.equal(calls.at(-1).command, "start_agent_model_list");
    calls.at(-1).result.onmessage(all);
    assert.deepEqual(await result, expected);
  }
  await transport.deactivate();
});

test("generation pins the connection, isolates cancellations and never falls back after model deletion", async () => {
  const {calls, services, config, transport} = runtime();
  const api = services.get("app/ai-model");
  const chunks = [];
  const controller = new AbortController();
  const a = api.generateText({prompt: "1", onText: text => chunks.push(text), signal: controller.signal});
  config.defaultModel = other;
  const b = api.generateText({prompt: "2"});
  const c = api.generateText({prompt: "3", model, onText: text => chunks.push(text)});
  assert.deepEqual(calls.map(r => r.input.credentialRef), ["credential-a", "credential-b", "credential-a"]);
  calls[0].result.onmessage({delta: "一"});
  controller.abort();
  calls[0].result.onmessage({delta: "迟到"});
  calls[1].result.onmessage({text: "二"});
  calls[2].result.onmessage({delta: "三"});
  calls[2].result.onmessage({text: "三"});
  await assert.rejects(a, {code: "cancelled"});
  assert.equal((await b).text, "二");
  assert.equal((await c).text, "三");
  assert.deepEqual(chunks, ["一", "三"]);
  assert.equal(calls[3].id, calls[0].id);
  config.connections.shift();
  await assert.rejects(api.generateText({prompt: "4", model}), {code: "model-unavailable"});
  const d = api.generateText({prompt: "5"});
  await transport.deactivate();
  await assert.rejects(d, {code: "cancelled"});
  await assert.rejects(api.generateText({prompt: "6"}), {code: "cancelled"});
});

const schema = {type: "object", properties: {text: {type: "string"}}, required: ["text"], additionalProperties: false};
test("agent approval is bound to the actual call, rejection and cancellation never execute, late data is ignored", async () => {
  const {calls, services, tools, activate} = runtime();
  const {open, disk} = projectFixture();
  const project = (await open()).service;
  services.set("app/agent-context", {getProject: () => project});
  const plugin = activate("agent-core/agentCorePlugin.ts", "createAgentCorePlugin");
  const core = services.get("app/agent-core");
  const events = [];
  const writes = [];
  core.subscribe(e => events.push(e));
  const tool = {name: "update", parameters: schema, description: "修改", modifiesProject: true,
    preview: ({text}) => ({target: "人物", content: text}), execute: ({text}) => writes.push(text)};
  for (const name of ["read_file", "shell", "apply_patch", "executeScript"]) assert.throws(() => tools.registerTool({...tool, name}));
  const remove = tools.registerTool(tool);
  assert.throws(() => tools.registerTool(tool));
  const sessionId = await project.create(model);
  const second = await project.create(other);
  const start = async (sid = sessionId) => {
    const id = await core.startTurn({sessionId: sid, input: "改名"});
    const request = calls.find(c => c.id === id);
    assert.equal(request.input.preferences, "含蓄");
    return {id, emit: event => request.result.onmessage(event)};
  };
  const a = await start();
  const b = await start(second);
  await assert.rejects(start(), /运行/);
  const change = async (task, callId) => {
    task.emit({type: "tool", callId, name: "update", args: {text: callId}});
    await tick();
  };
  await change(a, "1");
  assert.equal(events.at(-1).turn.messages[0].change.content, "1");
  core.answerApproval(a.id, "wrong", true);
  core.answerApproval(a.id, "1", false);
  await tick();
  assert.equal(calls.at(-1).value.ok, false);
  await change(a, "2");
  assert.equal(calls.at(-1).value.ok, false);
  a.emit({type: "completed"});
  const c = await start();
  await change(c, "3");
  core.answerApproval(c.id, "3", true);
  core.answerApproval(c.id, "3", true);
  await tick();
  assert.equal(calls.at(-1).value.ok, true);
  await change(c, "4");
  await project.remove(sessionId);
  core.answerApproval(c.id, "4", true);
  c.emit({type: "completed"});
  c.emit({type: "delta", delta: "过期"});
  b.emit({type: "delta", delta: "继续"});
  b.emit({type: "completed"});
  await project.flush();
  assert.deepEqual(writes, ["3"]);
  assert.equal(events.filter(e => e.turnId === c.id && e.turn.status !== "running").length, 1);
  assert.equal(project.getSnapshot().turns[0].messages[0].text, "继续");
  assert.equal([...disk.keys()].some(path => path.includes(sessionId)), false);
  await remove();
  await plugin.deactivate();
});

test("tool withdrawal aborts running work, waits for cleanup and invalidates the old registration", async () => {
  const {tools} = runtime();
  let stopped = false;
  const tool = {name: "lookup", parameters: schema, description: "查询", execute: (_, {signal}) => new Promise(resolve =>
    signal.addEventListener("abort", async () => {await tick(); stopped = true; resolve("late");}))};
  const remove = tools.registerTool(tool);
  const scope = {sessionId: "s", projectSessionId: "p"};
  const request = {...scope, ...tools.listTools(scope)[0], args: {text: "one"}, turnId: "t", callId: "c", signal: new AbortController().signal};
  const call = tools.invokeTool(request);
  await tick();
  await remove();
  assert.ok(stopped);
  assert.equal((await call).ok, false);
  tools.registerTool(tool);
  assert.equal((await tools.invokeTool(request)).ok, false);
});

test("asset tool previews the exact change and refuses it if the author edits the asset during approval", async () => {
  const fixture = byteStorageFixture();
  const {loadModule} = fixture.f;
  const tools = loadModule("plugins/agent-tools/agentToolsPlugin.ts").createAgentTools();
  const store = loadModule("plugins/asset-management/assetSchemaStore.ts").createAssetSchemaStore(fixture.files().service);
  const catalog = loadModule("plugins/asset-management/assetCatalog.ts").createAssetCatalog(store);
  assert.ok(await store.load());
  const typeId = "10000000-0000-4000-8000-000000000001";
  const id = "20000000-0000-4000-8000-000000000002";
  assert.ok(await store.createType({id: typeId, name: "人物", description: ""}));
  assert.ok(await store.createAsset({id, name: "林舟", description: "旧简介", typeId}));
  const resource = {catalog: catalog.catalog, store, editing: new Set()};
  const removers = [];
  loadModule("plugins/asset-management/agentActions.ts").registerAgentActions(
    {get: () => tools.service, track: entry => entry}, {registerObjectAction: () => () => {}},
    sid => sid === "book" ? resource : undefined, removers);
  const scope = {projectSessionId: "book", sessionId: "chat"};
  const invoke = (name, args, authorize) => tools.service.invokeTool({...scope,
    ...tools.service.listTools(scope).find(t => t.name === name), args, turnId: "turn", callId: crypto.randomUUID(),
    signal: new AbortController().signal, authorize});
  const found = await invoke("queryAssets", {name: "林舟"});
  assert.equal(found.value.assets[0].id, id);
  assert.equal(tools.service.listTools({...scope, projectSessionId: "other"}).length, 0);
  const args = {assets: [{id, description: "新简介"}]};
  const stale = await invoke("updateAssets", args, async change => {
    assert.match(change.target, /人物.*修改 1 个资产/);
    assert.match(change.content, /林舟[\s\S]*旧简介[\s\S]*修改为[\s\S]*新简介/);
    assert.ok(await store.updateAsset(id, {description: "作者修改"}));
    return true;
  });
  assert.equal(stale.ok, false);
  assert.equal(store.getSnapshot().assets[0].description, "作者修改");
  assert.ok((await invoke("updateAssets", args, async () => true)).ok);
  assert.equal(store.getSnapshot().assets[0].description, "新简介");
  for (const remove of removers.reverse()) await remove();
  assert.equal(tools.service.listTools(scope).length, 0);
  catalog.dispose();
});

test("agent save failures are retryable, deletion can resume before marking, damaged memory never blocks the book", async () => {
  let locked = false;
  const {open, disk} = projectFixture({onInvoke(command, args) {
    if (locked && command === "save_project_file" && args.path.endsWith("metadata.json")) throw new Error("busy");
  }});
  const owner = await open();
  const id = await owner.service.create(model);
  await owner.service.setMemory(["作者约定"]);
  locked = true;
  await assert.rejects(owner.service.remove(id));
  assert.ok(owner.service.getSnapshot().error);
  locked = false;
  await owner.service.flush();
  assert.equal(owner.service.getSnapshot().sessions.length, 0);
  assert.equal(owner.service.getSnapshot().error, null);
  owner.dispose();
  disk.set(dir + "memory.json", [...Buffer.from("broken")]);
  const reloaded = await open("new");
  assert.ok(reloaded.service.getSnapshot().error);
  await assert.rejects(reloaded.service.setMemory([]));
  await reloaded.stop();
  assert.equal(Buffer.from(disk.get(dir + "memory.json")).toString(), "broken");
});

test("a final flush is only accepted for the current snapshot while leaving", async () => {
  const f = byteStorageFixture();
  let leaving = false;
  const control = f.files("/book", {canMutate: () => !leaving, canFinishWrite: () => leaving});
  const files = control.service;
  const path = "chat.json";
  const expected = await files.create(path, new Uint8Array([1]));
  const data = new Uint8Array([3]);
  assert.equal(await files.save(path, {expected, data}), false);
  assert.ok(files.write(path, new Uint8Array([2])));
  const current = files.getSnapshot().files.find(file => file.path === path);
  leaving = true;
  control.refreshBlocked();
  assert.equal(await files.save(path, {expected, data}), false);
  assert.equal(await files.save(path, {expected: current, data}), true);
  assert.deepEqual([...f.disk.get("/book/chat.json")], [3]);
  await control.dispose();
});

test("a mid-turn summary resumes after its last completed call, retaining the original transcript and later reply", async () => {
  const {open, disk} = projectFixture();
  const first = await open();
  const chat = await first.service.create(model);
  const tool = {type: "tool", name: "write", callId: "write-1", args: {}, result: {ok: true, value: {id: "created"}}};
  const turn = {...pending(chat, 1), messages: [tool]};
  await first.service.begin(turn);
  const checkpoint = {through: 0, afterCallId: "write-1", text: "已创建"};
  first.service.summarize(chat, turn.id, checkpoint);
  first.service.record({...turn, status: "completed", messages: [tool, {type: "text", text: "回复"}]}, true);
  await first.stop();
  first.dispose();
  const next = await open("reopen");
  await next.ready();
  const history = await next.service.history(chat);
  assert.equal(history.summary.afterCallId, "write-1");
  assert.equal(history.turns[0].input, turn.input);
  assert.equal(history.turns[0].messages.length, 1);
  assert.equal(history.turns[0].messages[0].text, "回复");
  assert.equal(next.service.getSnapshot().turns[0].messages.length, 2);
  assert.equal(next.service.getSnapshot().turns[0].messages[0].result.value.id, "created");
  next.dispose();
  disk.set(dir + "sessions/" + chat + "/summary.json",
    [...Buffer.from(JSON.stringify({...checkpoint, afterCallId: "missing"}))]);
  const last = await open("damaged");
  await last.ready();
  const recovered = await last.service.history(chat);
  assert.equal(recovered.summary, null);
  assert.equal(recovered.turns[0].messages.length, 2);
  last.dispose();
});

test("compaction status is transient and the same approved write is protected across retries with new call IDs", async () => {
  const {calls, services, tools, activate} = runtime();
  const {open} = projectFixture();
  const project = (await open()).service;
  services.set("app/agent-context", {getProject: () => project});
  const plugin = activate("agent-core/agentCorePlugin.ts", "createAgentCorePlugin");
  const core = services.get("app/agent-core");
  const events = [];
  core.subscribe(e => events.push(e));
  let writes = 0;
  const remove = tools.registerTool({name: "write", parameters: schema, description: "写入", modifiesProject: true,
    preview: () => ({target: "作者", content: "改名"}), execute: () => ++writes});
  const sessionId = await project.create(model);
  const start = async () => {
    const id = await core.startTurn({sessionId, input: "创建人物"});
    const request = calls.find(c => c.id === id);
    return event => request.result.onmessage(event);
  };
  const call = callId => ({type: "tool", callId, name: "write", args: {text: "林舟"}});
  const emit = await start();
  emit(call("c1"));
  await tick();
  core.answerApproval(events.at(-1).turnId, "c1", true);
  await tick();
  emit({type: "compacting", active: true});
  assert.equal(events.at(-1).type, "compacting");
  emit({type: "summary", summary: {through: 0, afterCallId: "c1", text: "已创建林舟"}});
  emit({type: "compacting", active: false});
  assert.equal(events.at(-1).type, "compacted");
  emit(call("c2"));
  await tick();
  assert.match(calls.at(-1).value.error, /未重复写入/);
  emit({type: "failed", error: "连接已断开"});
  const again = await start();
  again(call("c3"));
  await tick();
  assert.match(calls.at(-1).value.error, /未重复写入/);
  again({type: "completed"});
  assert.equal(writes, 1);
  assert.equal(events.filter(e => e.type === "approval").length, 1);
  const ordinary = await start();
  ordinary(call("c4"));
  await tick();
  assert.equal(events.at(-1).type, "approval");
  await core.cancelTurn(events.at(-1).turnId);
  await remove();
  await plugin.deactivate();
});
