import assert from "node:assert/strict";
import test from "node:test";
import {createMainFixture, deferred} from "./helpers/mainStartupFixture.mjs";

function createEditorFixture() {
  const fixture = createMainFixture({sameRealm: true});
  const {agentModelSettingsConfig} = fixture.loadModule("plugins/ai-model-request/modelSettingsConfig.ts");
  const {createModelSettingsEditor} = fixture.loadModule("plugins/agent-model-settings/modelSettingsEditor.ts");
  let saved = agentModelSettingsConfig.defaultValue;
  let rejectSave = false;
  const credentials = new Map();
  const requests = [];
  let lastCredential = 0;
  const config = {
    getSnapshot: () => saved,
    async set(item, value) {
      assert.equal(item, agentModelSettingsConfig);
      if (rejectSave) throw new Error("Storage unavailable");
      assert.ok(item.validate(value));
      saved = value;
    },
  };
  const access = {
    available: true,
    saveSettings: value => config.set(agentModelSettingsConfig, value),
    async storeCredential(baseUrl, apiKey) {
      const reference = "stored_" + (++lastCredential);
      credentials.set(reference, {baseUrl, apiKey});
      return reference;
    },
    async removeCredential(reference) { credentials.delete(reference); },
    async listModels() { return []; },
    async testConnection(input, signal) { requests.push({input, signal}); },
  };
  const editor = createModelSettingsEditor(config, access);
  function addConnection(name, baseUrl, apiKey, modelId) {
    assert.equal(editor.addConnection(), true);
    editor.setField("name", name);
    editor.setField("baseUrl", baseUrl);
    editor.setField("apiKey", apiKey);
    assert.equal(editor.addModel(modelId), true);
    return editor.getSnapshot().connections.at(-1);
  }
  return {editor, access, config, credentials, requests, addConnection, createModelSettingsEditor, agentModelSettingsConfig,
    rejectSave: value => { rejectSave = value; }};
}

test("model settings save stable IDs and keep API keys in the credential store", async () => {
  const fixture = createEditorFixture();
  const {editor, config, access, credentials, requests} = fixture;
  const connection = fixture.addConnection("写作网关", "https://writer.test/v1/", "test-only-fixture", "writer-pro");
  editor.setDefault(connection.models[0].id);
  await editor.save();
  const saved = config.getSnapshot();
  assert.equal(JSON.stringify(saved).includes("test-only-fixture"), false);
  assert.deepEqual(saved.defaultModel, {connectionId: connection.id, modelConfigId: connection.models[0].id});
  assert.equal(saved.connections[0].baseUrl, "https://writer.test/v1");
  assert.equal(credentials.get(saved.connections[0].credentialRef).apiKey, "test-only-fixture");
  const reopened = fixture.createModelSettingsEditor(config, access);
  assert.equal(reopened.getSnapshot().connections[0].apiKey, "");
  await reopened.test(connection.models[0].id);
  assert.equal(requests[0].input.credentialRef, saved.connections[0].credentialRef);
  assert.equal(requests[0].input.apiKey, undefined);
  assert.equal(requests[0].input.modelId, "writer-pro");
  assert.equal(fixture.agentModelSettingsConfig.validate({...saved, connections: [
    {...saved.connections[0], apiKey: "this must not be saved"},
  ]}), false);
});

test("save failure preserves the active credential and clears only the staged credential", async () => {
  const fixture = createEditorFixture();
  const {editor, config, credentials} = fixture;
  fixture.addConnection("写作网关", "https://writer.test/v1", "original-key", "writer-pro");
  await editor.save();
  const saved = config.getSnapshot();
  editor.replaceKey();
  editor.setField("apiKey", "replacement-key");
  fixture.rejectSave(true);
  await editor.save();
  assert.equal(config.getSnapshot(), saved);
  assert.deepEqual([...credentials.keys()], [saved.connections[0].credentialRef]);
  assert.equal(editor.getSnapshot().connections[0].apiKey, "replacement-key");
  assert.equal(editor.getSnapshot().notice.tone, "error");
  fixture.rejectSave(false);
  await editor.save();
  assert.equal(editor.getSnapshot().connections[0].apiKey, "");
  assert.equal(credentials.has(saved.connections[0].credentialRef), false);
  assert.equal(credentials.size, 1);
});

test("switching providers drops the credential and ignores a cancelled test", async () => {
  const fixture = createEditorFixture();
  const {editor, access, credentials, config} = fixture;
  const connection = fixture.addConnection("写作网关", "https://writer.test/v1", "custom-key", "writer-pro");
  await editor.save();
  const original = config.getSnapshot().connections[0].credentialRef;
  const pending = deferred();
  let signal;
  access.testConnection = (_, current) => { signal = current; return pending.promise; };
  const testRun = editor.test(connection.models[0].id);
  assert.equal(editor.getSnapshot().testingModelId, connection.models[0].id);
  editor.setProvider("openai");
  assert.equal(signal.aborted, true);
  pending.resolve();
  await testRun;
  const draft = editor.getSnapshot().connections[0];
  assert.equal(draft.baseUrl, "https://api.openai.com/v1");
  assert.equal(editor.hasStoredKey(draft), false);
  assert.equal(editor.getSnapshot().notice, null);
  await editor.save();
  assert.equal(config.getSnapshot().connections[0].credentialRef, original);
  assert.equal(editor.getSnapshot().notice.text, "请填写 OpenAI API Key。");
  editor.setField("apiKey", "openai-key");
  await editor.save();
  assert.equal(credentials.has(original), false);
  assert.equal(config.getSnapshot().connections[0].provider, "openai");
});

test("model discovery is scoped to the current provider and imports only selected new IDs", async () => {
  const fixture = createEditorFixture();
  const {editor, access, config} = fixture;
  const first = fixture.addConnection("写作网关", "https://writer.test/v1", "writer-key", "writer-pro");
  const second = fixture.addConnection("团队网关", "https://team.test/v1", "team-key", "team-pro");
  await editor.save();
  const saved = config.getSnapshot();
  const pending = deferred();
  const requests = [];
  access.listModels = (input, signal) => {
    requests.push({input, signal});
    return input.baseUrl.includes("writer.test") ? pending.promise : Promise.resolve(["team-pro", "team-fast", "team-long"]);
  };

  editor.select(first.id);
  const firstRequest = editor.fetchModels();
  assert.equal(editor.getSnapshot().catalog.status, "loading");
  editor.select(second.id);
  assert.equal(requests[0].signal.aborted, true);
  await editor.fetchModels();
  pending.resolve(["writer-ultra"]);
  await firstRequest;
  assert.deepEqual(requests[1].input, {
    protocol: "responses", baseUrl: "https://team.test/v1", credentialRef: saved.connections[1].credentialRef, apiKey: undefined,
  });
  assert.deepEqual(editor.getSnapshot().catalog.modelIds, ["team-pro", "team-fast", "team-long"]);
  assert.equal(config.getSnapshot(), saved);
  assert.equal(editor.addCatalogModels(["team-pro", "team-fast", "writer-ultra"]), true);
  assert.equal(editor.getSnapshot().catalog, null);
  assert.deepEqual(editor.getSnapshot().connections.map(item => item.models.map(model => model.modelId)), [
    ["writer-pro"], ["team-pro", "team-fast"],
  ]);
  assert.equal(config.getSnapshot(), saved);
  await editor.save();
  assert.deepEqual(config.getSnapshot().connections[1].models.map(model => model.modelId), ["team-pro", "team-fast"]);
  assert.equal(config.getSnapshot().connections[1].models[0].id, second.models[0].id);
});

test("removing a model affects only its draft row until saved and keeps the provider credential", async () => {
  const {editor, addConnection, config, credentials} = createEditorFixture();
  const connection = addConnection("写作网关", "https://writer.test/v1", "writer-key", "writer-pro");
  editor.addModel("writer-fast");
  const first = connection.models[0].id;
  editor.setDefault(first);
  await editor.save();
  const saved = config.getSnapshot();
  const second = saved.connections[0].models[1].id;
  await editor.test(first);
  await editor.test(second);
  editor.removeModel(second);
  assert.deepEqual([...editor.getSnapshot().testResults.keys()], [first]);
  assert.deepEqual(editor.getSnapshot().defaultModel, saved.defaultModel);
  assert.equal(editor.getSnapshot().dirty, true);
  assert.equal(config.getSnapshot(), saved);
  editor.close();
  assert.deepEqual(editor.getSnapshot().connections[0].models, saved.connections[0].models);
  assert.equal(editor.getSnapshot().dirty, false);

  editor.removeModel(first);
  assert.equal(editor.getSnapshot().defaultModel, null);
  editor.removeModel(second);
  await editor.save();
  assert.deepEqual(config.getSnapshot().connections, [{...saved.connections[0], models: []}]);
  assert.equal(config.getSnapshot().defaultModel, null);
  assert.deepEqual([...credentials.keys()], [saved.connections[0].credentialRef]);
});

test("provider removal clears its default and retires only its credential after a successful save", async () => {
  const {editor, addConnection, config, credentials, rejectSave} = createEditorFixture();
  const first = addConnection("写作网关", "https://writer.test/v1", "writer-key", "writer-pro");
  editor.setDefault(first.models[0].id);
  const second = addConnection("团队网关", "https://team.test/v1", "team-key", "writer-pro");
  await editor.save();
  const saved = config.getSnapshot();
  editor.removeConnection(second.id);
  assert.deepEqual(editor.getSnapshot().defaultModel, saved.defaultModel);
  editor.close();
  assert.equal(editor.getSnapshot().connections.length, 2);
  editor.removeConnection(first.id);
  assert.equal(editor.getSnapshot().defaultModel, null);
  assert.equal(editor.getSnapshot().selectedId, null);
  rejectSave(true);
  await editor.save();
  assert.equal(config.getSnapshot(), saved);
  assert.equal(credentials.size, 2);
  assert.equal(editor.getSnapshot().dirty, true);
  rejectSave(false);
  await editor.save();
  assert.deepEqual(config.getSnapshot().connections, [saved.connections[1]]);
  assert.equal(config.getSnapshot().defaultModel, null);
  assert.deepEqual([...credentials.keys()], [saved.connections[1].credentialRef]);
  editor.select(second.id);
  editor.removeConnection(second.id);
  await editor.save();
  assert.deepEqual(config.getSnapshot().connections, []);
  assert.equal(credentials.size, 0);
});

test("deleting a tested model or its provider ignores late results without cancelling unrelated work", async () => {
  const {editor, access, addConnection} = createEditorFixture();
  const connection = addConnection("写作网关", "https://writer.test/v1", "writer-key", "writer-pro");
  editor.addModel("writer-fast");
  const [first, second] = editor.getSnapshot().connections[0].models;
  const pending = deferred();
  let testSignal, catalogSignal;
  access.testConnection = (_, signal) => { testSignal = signal; return pending.promise; };
  access.listModels = (_, signal) => { catalogSignal = signal; return pending.promise; };
  const catalog = editor.fetchModels();
  const testRun = editor.test(first.id);
  editor.removeModel(second.id);
  assert.equal(testSignal.aborted, false);
  editor.removeModel(first.id);
  assert.equal(testSignal.aborted, true);
  assert.equal(editor.getSnapshot().testingModelId, null);
  assert.equal(catalogSignal.aborted, false);
  pending.resolve(["writer-pro"]);
  await Promise.all([catalog, testRun]);
  assert.equal(editor.getSnapshot().testResults.size, 0);
  assert.equal(editor.addCatalogModels(["writer-pro"]), true);

  const nextCatalog = editor.fetchModels();
  const nextTest = editor.test(editor.getSnapshot().connections[0].models[0].id);
  editor.removeConnection(connection.id);
  assert.equal(testSignal.aborted, true);
  assert.equal(catalogSignal.aborted, true);
  await Promise.all([nextCatalog, nextTest]);
  assert.equal(editor.getSnapshot().catalog, null);
  assert.equal(editor.getSnapshot().testResults.size, 0);
});

test("model provider presets and edited protocols only take effect after saving", async () => {
  const {editor, config, requests, addConnection, agentModelSettingsConfig} = createEditorFixture();
  const connection = addConnection("网关", "https://writer.test/v1", "test-key", "shared");
  const id = connection.models[0].id;
  editor.setDefault(id);
  await editor.save();
  const saved = config.getSnapshot();
  assert.ok(agentModelSettingsConfig.validate(saved));
  assert.equal(saved.connections[0].protocol, "responses");
  editor.setProtocol("chat-completions");
  editor.setWindow(id, 64000);
  await editor.test(id);
  assert.equal(requests.at(-1).input.protocol, "chat-completions");
  assert.equal(config.getSnapshot(), saved);
  await editor.save();
  const next = config.getSnapshot();
  assert.equal(next.connections[0].models[0].contextWindow, 64000);
  assert.equal(next.connections[0].protocol, "chat-completions");
  assert.equal(next.connections[0].credentialRef, saved.connections[0].credentialRef);
  assert.deepEqual(next.defaultModel, saved.defaultModel);
  for (const [provider, protocol] of [["deepseek", "chat-completions"], ["anthropic", "anthropic"], ["gemini", "gemini"], ["openai", "responses"]]) {
    editor.setProvider(provider);
    editor.setField("apiKey", "temporary");
    await editor.test(id);
    assert.equal(requests.at(-1).input.protocol, protocol);
    assert.equal(requests.at(-1).input.credentialRef, null);
    assert.equal(config.getSnapshot(), next);
  }
  await editor.dispose();
});

test("built-in Chat Completions providers select local suggestions without a key and reopen with the saved target", async () => {
  const {editor, access, config, credentials, requests, createModelSettingsEditor, agentModelSettingsConfig} = createEditorFixture();
  const providers = [
    ["mimo", "MiMo", "https://api.xiaomimimo.com/v1", "mimo-v2.6-pro"],
    ["minimax", "MiniMax", "https://api.minimax.cn/v1", "MiniMax-M4"],
    ["glm", "GLM", "https://open.bigmodel.cn/api/paas/v4", "glm-5.4"],
    ["kimi", "Kimi", "https://api.moonshot.cn/v1", "kimi-k3.1-pro"],
    ["qwen", "Qwen", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-plus"],
  ];
  let fetches = 0;
  access.listModels = async () => { fetches++; return ["future-model"]; };
  for (const [provider, name, baseUrl, modelId] of providers) {
    editor.addConnection();
    editor.setProvider(provider);
    editor.showPresetModels();
    const {catalog} = editor.getSnapshot();
    assert.equal(catalog.source, "preset");
    assert.ok(catalog.modelIds.includes(modelId));
    assert.ok(catalog.modelIds.length >= 2);
    assert.equal(new Set(catalog.modelIds).size, catalog.modelIds.length);
    assert.equal(editor.addCatalogModels([modelId, modelId, "unknown"]), true);
    editor.showPresetModels();
    assert.equal(editor.addCatalogModels([modelId]), false);
    editor.dismissCatalog();
    assert.equal(editor.addModel("new-model"), true);
    const draft = editor.getSnapshot().connections.at(-1);
    assert.deepEqual([draft.name, draft.protocol, draft.baseUrl], [name, "chat-completions", baseUrl]);
    assert.deepEqual(draft.models.map(m => m.modelId), [modelId, "new-model"]);
    editor.setField("apiKey", provider + "-key");
    editor.setDefault(draft.models[0].id);
  }
  assert.equal(fetches, 0);
  assert.equal(config.getSnapshot().connections.length, 0);
  await editor.save();
  const saved = config.getSnapshot();
  assert.equal(saved.connections.length, providers.length);
  const reopened = createModelSettingsEditor(config, access);
  assert.equal(reopened.getSnapshot().selectedId, saved.connections.at(-1).id);
  for (const [index, item] of saved.connections.entries()) {
    const [provider, , baseUrl, modelId] = providers[index];
    assert.equal(item.provider, provider);
    assert.deepEqual(credentials.get(item.credentialRef), {baseUrl, apiKey: provider + "-key"});
    reopened.select(item.id);
    await reopened.test(item.models[0].id);
    assert.deepEqual(requests.at(-1).input, {protocol: "chat-completions", baseUrl, modelId,
      credentialRef: item.credentialRef, apiKey: undefined});
    await reopened.fetchModels();
    assert.equal(reopened.getSnapshot().catalog.source, "remote");
    assert.equal(reopened.addCatalogModels(["future-model"]), true);
    for (const change of [{protocol: "responses"}, {baseUrl: "https://unrelated.test/v1"}]) {
      assert.equal(agentModelSettingsConfig.validate({...saved, defaultModel: null, connections: [{...item, ...change}]}), false);
    }
  }
  assert.equal(fetches, providers.length);
});

test("switching from a pending remote list to suggestions cancels the request and isolates provider choices", async () => {
  const {editor, access} = createEditorFixture();
  const pending = deferred();
  let signal;
  access.listModels = (_, current) => { signal = current; return pending.promise; };
  editor.addConnection();
  editor.setProvider("kimi");
  editor.setField("apiKey", "draft-key");
  const request = editor.fetchModels();
  editor.showPresetModels();
  assert.ok(signal.aborted);
  pending.resolve(["late-model"]);
  await request;
  assert.equal(editor.getSnapshot().catalog.source, "preset");
  editor.setProvider("glm");
  assert.equal(editor.getSnapshot().catalog, null);
  editor.showPresetModels();
  assert.equal(editor.addCatalogModels(["kimi-k3", "late-model"]), false);
  assert.equal(editor.addCatalogModels(["glm-5.4"]), true);
  assert.equal(editor.getSnapshot().connections[0].apiKey, "");
});

test("Qwen workspace URLs are checked before discovery, test and save, and cannot reuse a different endpoint’s key", async () => {
  const {editor, access, config, credentials, requests, addConnection, agentModelSettingsConfig} = createEditorFixture();
  const draft = addConnection("阿里云", "https://proxy.test/v1", "custom-key", "qwen4-max");
  const id = draft.models[0].id;
  editor.setProvider("qwen");
  editor.setField("apiKey", "beijing-key");
  await editor.save();
  const saved = config.getSnapshot();
  const original = saved.connections[0];
  const workspace = "https://llm-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1";
  editor.setProvider("custom");
  assert.equal(editor.getSnapshot().connections[0].baseUrl, "");
  editor.setField("baseUrl", "https://proxy.test/v1");
  editor.setProvider("qwen");
  assert.ok(editor.hasStoredKey(editor.getSnapshot().connections[0]));
  const fetches = [];
  access.listModels = async input => { fetches.push(input); return []; };
  for (const baseUrl of [workspace.replace("https:", "http:"), workspace.replace(".com/", ".com.invalid/"),
    workspace.replace("cn-beijing", "invalid"), workspace + "/chat/completions", workspace + "?key=1"]) {
    editor.setField("baseUrl", baseUrl);
    editor.setField("apiKey", "test-key");
    await editor.test(id);
    await editor.fetchModels();
    await editor.save();
    assert.equal(editor.getSnapshot().notice.tone, "error");
    assert.equal(config.getSnapshot(), saved);
    assert.equal(agentModelSettingsConfig.validate({...saved, connections: [{...original, baseUrl}]}), false);
  }
  assert.equal(fetches.length + requests.length, 0);
  editor.setField("baseUrl", workspace + "/");
  assert.equal(editor.getSnapshot().connections[0].apiKey, "");
  assert.equal(editor.hasStoredKey(editor.getSnapshot().connections[0]), false);
  await editor.test(id);
  assert.equal(requests.length, 0);
  editor.setField("apiKey", "workspace-key");
  await editor.fetchModels();
  await editor.test(id);
  assert.deepEqual(fetches[0], {protocol: "chat-completions", baseUrl: workspace, apiKey: "workspace-key", credentialRef: null});
  assert.deepEqual(requests[0].input, {...fetches[0], modelId: "qwen4-max"});
  editor.setProvider("custom");
  assert.equal(editor.getSnapshot().connections[0].baseUrl, "https://proxy.test/v1");
  editor.setProvider("qwen");
  editor.setField("baseUrl", workspace);
  editor.setField("apiKey", "workspace-key");
  await editor.save();
  assert.equal(credentials.has(original.credentialRef), false);
  assert.equal(config.getSnapshot().connections[0].baseUrl, workspace);
  assert.equal(editor.hasStoredKey(editor.getSnapshot().connections[0]), true);
});
