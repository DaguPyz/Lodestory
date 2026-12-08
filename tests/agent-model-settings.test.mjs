import assert from "node:assert/strict";
import test from "node:test";
import {createMainFixture, deferred} from "./helpers/mainStartupFixture.mjs";

function createEditorFixture() {
  const fixture = createMainFixture({sameRealm: true});
  const {agentModelSettingsConfig} = fixture.loadModule("plugins/agent-model-settings/modelSettingsConfig.ts");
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
    baseUrl: "https://team.test/v1", credentialRef: saved.connections[1].credentialRef, apiKey: undefined,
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
