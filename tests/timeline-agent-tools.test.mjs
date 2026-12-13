import assert from "node:assert/strict";
import test from "node:test";
import {byteStorageFixture} from "./helpers/byteStorageFixture.mjs";

const scope = {projectSessionId: "book", sessionId: "chat"};
const assetId = "00000000-0000-4000-8000-000000000010";
const accept = async () => true;
const names = ["queryTimelines", "queryTimelineEvents", "createTimeline", "updateTimeline", "deleteTimeline",
  "createTimelineEvents", "updateTimelineEvents", "deleteTimelineEvents", "updateTimelineAxis"];

async function fixture(t, options) {
  const storage = byteStorageFixture(options);
  const {loadModule} = storage.f;
  const tools = loadModule("plugins/agent-tools/agentToolsPlugin.ts").createAgentTools().service;
  const plugin = loadModule("plugins/timeline/timelinePlugin.tsx").createTimelinePlugin();
  const workbench = {session: {id: scope.projectSessionId}, active: true, busy: false};
  const assets = [{id: assetId, name: "林舟"}];
  let participant, sessions, search, running;
  const files = storage.files();
  const services = {
    "app/workbench": {getSnapshot: () => workbench, registerParticipant(value) {
      participant = value;
      return async () => running?.dispose();
    }},
    "app/agent-tools": tools,
    "app/workbench-tabs": {registerSource: () => Object.assign(() => {}, {refresh() {}})},
    "app/asset-catalog": {getCatalog: () => ({getSnapshot: () => ({loaded: true, assets})})},
    "app/project-storage": {getFiles: () => files.service},
    "app/project-search": {registerSource(_id, _name, source) {search = source; return () => {};}},
    "lodestory/layout@0": {registerContent(entry) {sessions = entry.render({active: true}).props.sessions; return () => {};}},
  };
  plugin.activate({get: key => services[key], track: entry => entry, provide() {}});
  assert.equal(tools.listTools(scope).length, 0);
  running = await participant.start(workbench.session);
  const session = sessions.get(scope.projectSessionId);
  const invoke = (name, args, authorize, signal = new AbortController().signal) => tools.invokeTool({
    ...scope, ...tools.listTools(scope).find(tool => tool.name === name), turnId: "turn", callId: crypto.randomUUID(),
    args, authorize, signal,
  });
  const run = async (name, args, authorize = accept) => {
    const result = await invoke(name, args, authorize);
    assert.equal(result.ok, true, result.error);
    return JSON.parse(JSON.stringify(result.value));
  };
  const stop = async () => {
    await plugin.deactivate();
    assert.equal(tools.listTools(scope).length, 0);
  };
  t.after(stop);
  const read = path => JSON.parse(Buffer.from(storage.disk.get("/book/.lodestory/" + path)));
  return {...storage, tools, session, run, invoke, workbench, assets, read, search, stop};
}

test("timeline registers nine session tools and persists the exact approved list and axis changes", async t => {
  const {tools, session, run, workbench, read, search} = await fixture(t);
  const list = tools.listTools(scope);
  assert.deepEqual(Array.from(list, tool => tool.name).sort(), [...names].sort());
  assert.deepEqual(Array.from(list.filter(tool => !tool.modifiesProject), tool => tool.name).sort(), names.slice(0, 2).sort());
  assert.equal(tools.listTools({...scope, projectSessionId: "elsewhere"}).length, 0);
  workbench.busy = true;
  assert.equal(tools.listTools(scope).length, 0);
  workbench.busy = false;
  assert.equal((await run("queryTimelines", {})).total, 0);
  const {timelineId} = await run("createTimeline", {title: " 主线 ", summary: "回乡"});
  assert.equal(session.snapshot.selectedId, null);
  const file = "outline-design/timelines/" + timelineId + ".json";
  const before = read(file);
  await run("updateTimeline", {timelineId, title: "归途"}, async change => {
    assert.match(change.content, /主线[\s\S]*归途/);
    assert.equal(read(file).title, "主线");
    return true;
  });
  const after = read(file);
  assert.deepEqual(after, {...before, title: "归途", updatedAt: after.updatedAt});
  assert.equal(search.getSnapshot().records[0].title, "归途");
  await run("updateTimelineAxis", {timelineId, origin: 100, unit: "年", step: 2});
  await run("updateTimelineAxis", {timelineId, step: 10});
  const data = await run("queryTimelines", {keyword: "回乡"});
  assert.deepEqual(data.timelines[0].axis, {origin: 100, step: 10, unit: "年"});
  await run("createTimelineEvents", {timelineId, events: [{title: "离家", offset: -5}]});
  const updated = await run("queryTimelines", {timelineId});
  assert.equal(updated.timelines[0].period, "95 年");
  assert.equal(updated.timelines[0].eventCount, 1);
  await run("deleteTimeline", {timelineId}, async change => {
    assert.match(change.target, /归途/);
    assert.match(change.content, /1 个事件/);
    return true;
  });
  assert.equal((await run("queryTimelines", {})).total, 0);
  assert.equal(read("timeline/events/" + timelineId + ".json").events.length, 1);
  assert.equal(read("timeline/axes/" + timelineId + ".json").origin, 100);
  assert.equal(search.getSnapshot().records.length, 0);
});

test("one approval and one storage operation for each event batch, with relative positions, filtering and partial edits", async t => {
  const {run, calls, read} = await fixture(t);
  const {timelineId} = await run("createTimeline", {title: "人物线"});
  await run("updateTimelineAxis", {timelineId, origin: 100});
  const path = "timeline/events/" + timelineId + ".json";
  const writes = () => calls.filter(c => c.args.path === ".lodestory/" + path &&
    ["create_project_file", "save_project_file"].includes(c.command)).length;
  let approvals = 0;
  const events = Array.from({length: 20}, (_, n) => ({title: "旅程" + n, offset: 10 - n}));
  Object.assign(events[0], {summary: "启程", placement: "below", important: true, assetIds: [assetId], color: "#ABCDEF"});
  const {eventIds} = await run("createTimelineEvents", {timelineId, events}, async change => {
    approvals++;
    assert.match(change.target, /20 个事件/);
    assert.match(change.content, /林舟/);
    assert.match(change.content, /旅程19/);
    assert.equal(writes(), 0);
    return true;
  });
  assert.equal(approvals, 1);
  assert.equal(writes(), 1);
  assert.equal(read(path).events.length, 20);
  const first = await run("queryTimelineEvents", {timelineId, limit: 3});
  assert.equal(first.total, 20);
  assert.equal(first.nextStart, 3);
  assert.deepEqual(first.events.map(e => e.offset), [-9, -8, -7]);
  assert.equal((await run("queryTimelineEvents", {start: first.nextStart})).events[0].offset, -6);
  const filtered = await run("queryTimelineEvents", {assetId, keyword: "启程", important: true, fromOffset: 10, toOffset: 10});
  assert.equal(filtered.total, 1);
  assert.equal(filtered.events[0].value, 110);
  assert.equal(filtered.events[0].id, eventIds[0]);
  await run("updateTimelineEvents", {timelineId, events: [{id: eventIds[0], title: "归来"}, {id: eventIds[1], offset: -100}]});
  assert.equal(writes(), 2);
  assert.deepEqual(read(path).events[0], {...events[0], id: eventIds[0], title: "归来", color: "#abcdef"});
  await run("updateTimelineEvents", {timelineId, events: [{id: eventIds[0], important: false, color: null, assetIds: []}]});
  assert.equal(read(path).events[0].color, undefined);
  assert.deepEqual(read(path).events[0].assetIds, []);
  await run("deleteTimelineEvents", {timelineId, eventIds: eventIds.slice(0, 2)});
  assert.equal(writes(), 4);
  assert.equal(read(path).events.length, 18);
  assert.equal((await run("queryTimelineEvents", {timelineId, eventId: eventIds[1]})).total, 0);
});

test("invalid batches, user rejection, cancellation and open drafts do not modify a timeline", async t => {
  const {session, invoke, run, disk} = await fixture(t);
  const {timelineId} = await run("createTimeline", {title: "主线"});
  const {eventIds: [id]} = await run("createTimelineEvents", {timelineId, events: [{title: "守城", offset: 2}]});
  const before = structuredClone(disk);
  const unknown = crypto.randomUUID();
  let approvals = 0;
  const reject = async () => { approvals++; return false; };
  for (const [name, values] of [
    ["createTimelineEvents", {events: [{title: "有效", offset: 0}, {title: "  ", offset: 5}]}],
    ["createTimelineEvents", {events: [{title: "无效关联", offset: 1, assetIds: [unknown]}]}],
    ["updateTimelineEvents", {events: [{id, title: "改名"}, {id, offset: 8}]}],
    ["updateTimelineEvents", {events: [{id, offset: 42}, {id: unknown, title: "别的时间线"}]}],
    ["updateTimelineEvents", {events: [{id, color: "red"}]}],
    ["updateTimelineEvents", {events: [{id}]}],
    ["deleteTimelineEvents", {eventIds: [id, unknown]}],
    ["deleteTimelineEvents", {eventIds: []}],
    ["updateTimelineAxis", {step: 0}],
    ["updateTimelineAxis", {unit: " 天 "}],
    ["updateTimeline", {summary: "字".repeat(201)}],
    ["updateTimeline", {sessionId: "伪造", title: "错误"}],
    ["queryTimelineEvents", {fromOffset: 10, toOffset: 1}],
  ]) assert.equal((await invoke(name, {timelineId, ...values}, reject)).ok, false, name);
  assert.equal(approvals, 0);
  const pending = session.publicModel.beginCreate();
  assert.ok(pending);
  assert.equal((await invoke("createTimeline", {title: "新建"}, accept)).ok, false);
  assert.equal(session.snapshot.createDraft, pending);
  session.publicModel.cancelCreate();
  session.editing.add(timelineId);
  assert.equal((await invoke("deleteTimeline", {timelineId}, reject)).ok, false);
  session.editing.clear();
  assert.equal(approvals, 0);
  assert.equal((await invoke("deleteTimeline", {timelineId}, reject)).ok, false);
  assert.equal(approvals, 1);
  const abort = new AbortController();
  const cancelled = await invoke("deleteTimelineEvents", {timelineId, eventIds: [id]}, async () => {
    abort.abort();
    return true;
  }, abort.signal);
  assert.equal(cancelled.ok, false);
  assert.equal((await run("queryTimelineEvents", {timelineId})).events[0].title, "守城");
  assert.deepEqual(disk, before);
});

test("a concurrent edit, axis change or asset removal invalidates a pending approval", async t => {
  const {session, invoke, run, assets} = await fixture(t);
  const {timelineId} = await run("createTimeline", {title: "回家"});
  const {eventIds: [id]} = await run("createTimelineEvents", {timelineId, events: [{title: "上路", offset: 1}]});
  const store = session.events.get(timelineId);
  const result = await invoke("updateTimelineEvents", {timelineId, events: [{id, offset: 42}]}, async change => {
    assert.match(change.content, /上路[\s\S]*42/);
    assert.ok(await store.upsert({...store.getSnapshot().events[0], title: "作者改名"}));
    return true;
  });
  assert.match(result.error, /已变化/);
  assert.equal(store.getSnapshot().events[0].title, "作者改名");
  assert.equal(store.getSnapshot().events[0].offset, 1);
  const stale = await invoke("deleteTimeline", {timelineId}, async () => {
    await run("updateTimelineAxis", {timelineId, origin: 101});
    return true;
  });
  assert.match(stale.error, /已变化/);
  const missing = await invoke("updateTimelineEvents", {timelineId, events: [{id, assetIds: [assetId]}]}, async () => {
    assets.pop();
    return true;
  });
  assert.match(missing.error, /关联资产不可用/);
  assert.equal(store.getSnapshot().events[0].assetIds.length, 0);
  const editing = await invoke("updateTimeline", {timelineId, title: "覆盖"}, async () => {
    session.editing.add(timelineId);
    return true;
  });
  assert.match(editing.error, /编辑/);
  assert.equal(session.snapshot.entries[0].title, "回家");
});

test("a failed batch save is never reported as success and remains available to the normal retry flow", async t => {
  let fail = false;
  const {session, run, invoke, read} = await fixture(t, {onInvoke(command) {
    if (fail && command === "save_project_file") throw new Error("磁盘写入失败");
  }});
  const {timelineId} = await run("createTimeline", {title: "主线"});
  await run("createTimelineEvents", {timelineId, events: [{title: "旧事件", offset: 0}]});
  const store = session.events.get(timelineId);
  fail = true;
  const result = await invoke("createTimelineEvents", {timelineId, events: [
    {title: "事件二", offset: 1}, {title: "事件三", offset: 2},
  ]}, accept);
  assert.equal(result.ok, false);
  assert.equal(store.getSnapshot().dirty, true);
  const path = "timeline/events/" + timelineId + ".json";
  assert.equal(read(path).events.length, 1);
  const query = await run("queryTimelineEvents", {timelineId});
  assert.equal(query.issues.length, 1);
  assert.equal(query.total, 0, "未保存的事件不能当成已保存的数据返回");
  assert.equal((await invoke("deleteTimeline", {timelineId}, accept)).ok, false);
  fail = false;
  assert.ok(await store.retry());
  assert.equal(read(path).events.length, 3);
  assert.equal(store.getSnapshot().dirty, false);
});

test("an external metadata edit during approval is preserved by project storage", async t => {
  const {run, invoke, disk, read} = await fixture(t);
  const {timelineId} = await run("createTimeline", {title: "原名"});
  const path = "outline-design/timelines/" + timelineId + ".json";
  const result = await invoke("updateTimeline", {timelineId, title: "AI 改名"}, async () => {
    const external = {...read(path), title: "外部改名"};
    disk.set("/book/.lodestory/" + path, [...Buffer.from(JSON.stringify(external))]);
    return true;
  });
  assert.equal(result.ok, false);
  assert.equal(read(path).title, "外部改名");
  assert.ok((await run("queryTimelines", {timelineId})).timelines[0].error);
});

test("stopping the timeline plugin cancels a pending confirmation and withdraws all nine tools", async t => {
  const {run, invoke, stop, disk} = await fixture(t);
  const {timelineId} = await run("createTimeline", {title: "保留"});
  const before = structuredClone(disk);
  let previewed;
  const waiting = new Promise(resolve => { previewed = resolve; });
  const pending = invoke("deleteTimeline", {timelineId}, async () => {
    previewed();
    return new Promise(() => {});
  });
  await waiting;
  await stop();
  assert.equal((await pending).ok, false);
  assert.deepEqual(disk, before);
});
