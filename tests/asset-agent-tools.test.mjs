import assert from "node:assert/strict";
import test from "node:test";
import {byteStorageFixture} from "./helpers/byteStorageFixture.mjs";

const scope = {projectSessionId: "book", sessionId: "chat"};
const accept = async () => true;
const value = (fieldId, value) => ({fieldId, value});
const actions = ["queryAssetTemplates", "createAssetTemplate", "updateAssetTemplate", "deleteAssetTemplate",
  "createAssetTemplateFields", "updateAssetTemplateFields", "deleteAssetTemplateFields",
  "queryAssets", "createAssets", "updateAssets", "deleteAssets"];

async function fixture(t, options) {
  const files = byteStorageFixture(options);
  const {loadModule} = files.f;
  const tools = loadModule("plugins/agent-tools/agentToolsPlugin.ts").createAgentTools().service;
  const {createAssetSchemaStore} = loadModule("plugins/asset-management/assetSchemaStore.ts");
  const open = async () => {
    const store = createAssetSchemaStore(files.files().service);
    assert.ok(await store.load(), store.getSnapshot().error);
    t.after(() => store.dispose());
    return store;
  };
  const store = await open();
  const resource = {store, editing: new Set()};
  const removers = [];
  loadModule("plugins/asset-management/agentActions.ts").registerAgentActions(
    {get: () => tools, track: x => x}, {registerObjectAction: () => () => {}},
    id => id === scope.projectSessionId ? resource : undefined, removers);
  t.after(async () => {
    for (const remove of removers.reverse()) await remove();
    assert.equal(tools.listTools(scope).length, 0);
  });
  const invoke = (name, args, authorize, signal = new AbortController().signal) => tools.invokeTool({
    ...scope, ...tools.listTools(scope).find(tool => tool.name === name), args, turnId: "t", callId: crypto.randomUUID(), authorize, signal,
  });
  const run = async (name, args, authorize = accept) => {
    const result = await invoke(name, args, authorize);
    assert.equal(result.ok, true, name + " " + result.error);
    return JSON.parse(JSON.stringify(result.value));
  };
  const create = async name => (await run("createAssetTemplate", {name})).templateId;
  const read = path => JSON.parse(Buffer.from(files.disk.get("/book/.lodestory/assets/" + path)));
  return {...files, store, open, tools, invoke, run, create, resource, read};
}

test("asset template lifecycle includes field definitions, option IDs, defaults and dependency checks", async t => {
  const {tools, run, create, invoke, read, open} = await fixture(t);
  const list = tools.listTools(scope);
  assert.deepEqual(Array.from(list, t => t.name).sort(), [...actions].sort());
  assert.equal(list.filter(t => !t.modifiesProject).length, 2);
  assert.equal(tools.listTools({...scope, projectSessionId: "other"}).length, 0);
  const templateId = await create("角色");
  const targetTypeId = await create("势力");
  await run("updateAssetTemplate", {templateId, name: "人物", color: "#ABcDEF", description: "人物设定"});
  await run("updateAssetTemplate", {templateId, color: null});
  const query = async () => (await run("queryAssetTemplates", {keyword: "人物"})).templates[0];
  const {fieldIds} = await run("createAssetTemplateFields", {templateId, fields: [
    {title: "性别", valueType: "singleSelect", options: [{title: "男"}, {title: "女"}], defaultValue: "女"},
    {title: "年龄", valueType: "number", defaultValue: 18},
    {title: "性格", valueType: "multiSelect", options: [{title: "果断"}, {title: "沉稳"}], defaultValue: ["沉稳"]},
    {title: "所属势力", valueType: "reference", targetTypeId},
    {title: "昵称", valueType: "text"},
  ]});
  const template = await query();
  assert.equal(template.id, templateId);
  assert.equal(template.description, "人物设定");
  assert.equal(template.color, undefined);
  assert.deepEqual(template.fields.map(field => field.id), fieldIds);
  const [male, female] = template.fields[0].config.options;
  assert.equal(template.fields[0].defaultValue, female.id);
  assert.equal(template.fields[2].defaultValue[0], template.fields[2].config.options[1].id);
  assert.match((await invoke("deleteAssetTemplate", {templateId: targetTypeId}, accept)).error, /所属势力/);
  await run("updateAssetTemplateFields", {templateId, fields: [
    {id: fieldIds[0], title: "性别标记", options: [male, {...female, title: "女性"}]},
    {id: fieldIds[1], defaultValue: 20},
    {id: fieldIds[4], valueType: "number"},
  ]});
  const next = await query();
  assert.equal(next.fields[0].title, "性别标记");
  assert.equal(next.fields[0].config.options[1].id, female.id);
  assert.equal(next.fields[1].defaultValue, 20);
  assert.equal(next.fields[4].valueType, "number");
  await run("deleteAssetTemplateFields", {templateId, fieldIds: [fieldIds[3], fieldIds[4]]});
  assert.equal((await query()).fields.length, 3);
  await run("deleteAssetTemplate", {templateId: targetTypeId});
  await run("deleteAssetTemplate", {templateId}, async change => {
    assert.match(change.content, /3 个模板字段/);
    return true;
  });
  assert.deepEqual(read("templates.json"), []);
  assert.equal((await open()).getSnapshot().fields.length, 0);
});

test("one confirmation and one save per object batch, with typed filters, custom values and cross-template links", async t => {
  const {run, create, invoke, calls, read, store, open} = await fixture(t);
  const group = await create("势力");
  const {assetIds: [sect]} = await run("createAssets", {templateId: group, assets: [{name: "天剑宗"}]});
  const templateId = await create("人物");
  const {fieldIds: [age, affiliation, traits]} = await run("createAssetTemplateFields", {templateId, fields: [
    {title: "年龄", valueType: "number", defaultValue: 18},
    {title: "门派", valueType: "reference", targetTypeId: group},
    {title: "性格", valueType: "multiSelect", options: [{title: "沉稳"}], defaultValue: ["沉稳"]},
  ]});
  const path = "objects/" + templateId + ".json";
  const writes = () => calls.filter(c => c.args.path === ".lodestory/assets/" + path &&
    ["create_project_file", "save_project_file"].includes(c.command)).length;
  let approvals = 0;
  const assets = Array.from({length: 20}, (_, i) => ({name: "角色" + i}));
  assets[0] = {name: "林舟", description: "守门人", color: "#ABCDEF", values: [value(age, 32), value(affiliation, sect)]};
  const {assetIds} = await run("createAssets", {templateId, assets}, async change => {
    approvals++;
    assert.match(change.target, /20 个资产/);
    assert.match(change.content, /林舟[\s\S]*天剑宗[\s\S]*沉稳[\s\S]*角色19/);
    assert.equal(writes(), 0);
    return true;
  });
  assert.equal(approvals, 1);
  assert.equal(writes(), 1);
  const brief = await run("queryAssets", {templateId});
  assert.deepEqual(brief.assets[0], {id: assetIds[0], name: "林舟", templateId});
  const found = await run("queryAssets", {templateId, details: true, filters: [
    {title: "年龄", op: "gt", value: 30}, {fieldId: affiliation, op: "eq", value: "天剑宗"},
  ]});
  assert.equal(found.total, 1);
  const id = assetIds[0];
  assert.equal(found.assets[0].id, id);
  assert.equal(found.assets[0].fields.find(f => f.id === traits).display, "沉稳");
  assert.equal((await run("queryAssets", {referenceId: sect})).assets[0].id, id);
  assert.equal((await run("queryAssets", {keyword: "天剑宗"})).total, 2);
  assert.equal((await run("queryAssets", {name: "舟", description: "守门"})).total, 1);
  assert.equal((await run("queryAssets", {templateId, limit: 4})).nextStart, 4);
  assert.equal((await run("queryAssets", {templateId, start: 4})).total, 20);
  assert.match((await invoke("deleteAssets", {assetIds: [sect]}, accept)).error, /林舟/);
  assert.match((await invoke("deleteAssetTemplate", {templateId}, accept)).error, /林舟/);
  await run("updateAssets", {assets: [{id, values: [value(age, 33)]}, {id: assetIds[1], name: "林川"}]});
  assert.equal(writes(), 2);
  assert.equal(read(path).assets[0].values[affiliation], sect);
  assert.equal(read(path).assets[0].color, "#abcdef");
  const custom = crypto.randomUUID();
  assert.ok(await store.createField({id: custom, title: "绰号", owner: {kind: "asset", id}, valueType: "text", config: {}}));
  await run("updateAssets", {assets: [{id, color: null, values: [value(custom, "老林"), value(affiliation, null)]}]});
  const detail = (await run("queryAssets", {assetId: id})).assets[0];
  assert.equal(detail.fields.find(f => f.id === custom).value, "老林");
  assert.equal(detail.color, undefined);
  await run("deleteAssets", {assetIds: [sect]});
  await run("deleteAssets", {assetIds: assetIds.slice(0, 2)}, async change => {
    assert.match(change.content, /绰号[\s\S]*林川[\s\S]*时间线/);
    return true;
  });
  const restored = (await open()).getSnapshot();
  assert.equal(restored.assets.length, 18);
  assert.equal(restored.assets[0].values[age], 18);
  assert.ok(!restored.fields.some(f => f.id === custom));
});

test("invalid items, denied changes, draft editing, cancellation and stale approvals never write a partial batch", async t => {
  const {run, create, invoke, disk, store, resource} = await fixture(t);
  const templateId = await create("角色");
  const second = await create("势力");
  const {fieldIds: [age, role]} = await run("createAssetTemplateFields", {templateId, fields: [
    {title: "年龄", valueType: "number"}, {title: "角色", valueType: "singleSelect", options: [{title: "主角"}], defaultValue: "主角"},
  ]});
  const {assetIds: [id]} = await run("createAssets", {templateId, assets: [{name: "甲", values: [value(age, 20)]}]});
  const {assetIds: [other]} = await run("createAssets", {templateId: second, assets: [{name: "乙"}]});
  const before = structuredClone(disk);
  let approvals = 0;
  const deny = async () => {approvals++; return false;};
  for (const [name, args] of [
    ["createAssetTemplate", {name: "角色"}],
    ["updateAssetTemplate", {templateId, name: "势力"}],
    ["createAssetTemplateFields", {templateId, fields: [{title: "重复", valueType: "text"}, {title: "重复", valueType: "number"}]}],
    ["createAssetTemplateFields", {templateId, fields: [{title: "错误", valueType: "reference", targetTypeId: crypto.randomUUID()}]}],
    ["updateAssetTemplateFields", {templateId, fields: [{id: age, valueType: "text"}]}],
    ["updateAssetTemplateFields", {templateId, fields: [{id: role, valueType: "text"}]}],
    ["updateAssetTemplateFields", {templateId, fields: [{id: role, options: [{title: "配角"}], defaultValue: null}]}],
    ["deleteAssetTemplateFields", {templateId: second, fieldIds: [age]}],
    ["createAssets", {templateId, assets: [{name: "可用"}, {name: "非法", values: [value(age, "错误")]}]}],
    ["updateAssets", {assets: [{id, values: [value(age, 19), value(age, 22)]}]}],
    ["updateAssets", {assets: [{id, name: "甲乙"}, {id, description: "内容"}]}],
    ["updateAssets", {assets: [{id, description: "更新"}, {id: other, name: "另一个模板"}]}],
    ["deleteAssets", {assetIds: [id, crypto.randomUUID()]}],
    ["deleteAssets", {assetIds: [id], projectSessionId: "other"}],
  ]) assert.equal((await invoke(name, args, deny)).ok, false, name);
  assert.equal(approvals, 0);
  resource.editing.add("author");
  assert.equal((await invoke("deleteAssets", {assetIds: [id]}, accept)).ok, false);
  resource.editing.clear();
  assert.equal((await invoke("deleteAssets", {assetIds: [id]}, deny)).ok, false);
  assert.equal(approvals, 1);
  const controller = new AbortController();
  const cancelled = await invoke("createAssetTemplate", {name: "人物"}, async () => {
    controller.abort();
    return true;
  }, controller.signal);
  assert.equal(cancelled.ok, false);
  assert.deepEqual(disk, before);
  const stale = await invoke("deleteAssetTemplateFields", {templateId, fieldIds: [age]}, async change => {
    assert.match(change.content, /清除 1 个对象.*甲/);
    assert.ok(await store.updateAsset(id, {values: {[age]: 99}}));
    return true;
  });
  assert.match(stale.error, /已变化/);
  assert.equal(store.getSnapshot().assets.find(a => a.id === id).values[age], 99);
  const staleTemplate = await invoke("createAssets", {templateId, assets: [{name: "新对象"}]}, async () => {
    assert.ok(await store.renameField(age, "实际年龄"));
    return true;
  });
  assert.match(staleTemplate.error, /已变化/);
  assert.equal(store.getSnapshot().assets.length, 2);
});

test("field deletion saves dependent values first and resumes after a failed second write without invalidating the project", async t => {
  let failPath;
  const {run, invoke, create, store, open, calls, read} = await fixture(t, {onInvoke(command, args) {
    if (command === "save_project_file" && args.path === failPath) throw new Error("模拟写入失败");
  }});
  const templateId = await create("人物");
  const {fieldIds: [a, b]} = await run("createAssetTemplateFields", {templateId, fields: [
    {title: "年龄", valueType: "number", defaultValue: 18}, {title: "备注", valueType: "text", defaultValue: "保留"},
  ]});
  await run("createAssets", {templateId, assets: [{name: "林舟"}, {name: "林川"}]});
  const before = calls.length;
  const file = "templates/" + templateId + ".json";
  const objects = "objects/" + templateId + ".json";
  failPath = ".lodestory/assets/" + file;
  const result = await invoke("deleteAssetTemplateFields", {templateId, fieldIds: [a]}, accept);
  assert.equal(result.ok, false);
  assert.equal(store.getSnapshot().dirty, true);
  const saves = () => calls.slice(before).filter(c => c.command === "save_project_file").map(c => c.args.path);
  assert.deepEqual(saves(), [".lodestory/assets/" + objects, failPath]);
  assert.equal((await open()).getSnapshot().fields.length, 2);
  assert.equal(read(file).fields.length, 2);
  for (const asset of read(objects).assets) assert.deepEqual(asset.values, {[b]: "保留"});
  failPath = null;
  assert.ok(await store.retry());
  assert.equal(saves().length, 3);
  assert.deepEqual(read(file).fields.map(f => f.id), [b]);
  assert.equal((await open()).getSnapshot().fields.length, 1);
});
