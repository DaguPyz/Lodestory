import assert from "node:assert/strict";
import test from "node:test";
import {createMainFixture} from "./helpers/mainStartupFixture.mjs";

test("plain text editor registers only TXT and loads its own component on demand", async () => {
  function PlainTextStub() {}
  const fixture = createMainFixture({moduleMocks: {
    "plugins/plain-text-editor/PlainTextEditor.tsx": {default: PlainTextStub},
  }});
  const {agentWorkbenchKey} = fixture.requireSdk("@lodestory/sdk/agent-workbench");
  const {documentsKey} = fixture.requireSdk("@lodestory/sdk/documents");
  const {bodyEditorKey} = fixture.requireSdk("@lodestory/sdk/body-editor");
  const {i18nKey} = fixture.requireSdk("@lodestory/sdk/i18n");
  const {workbenchKey} = fixture.requireSdk("@lodestory/sdk/workbench");
  const {floatingCardsKey} = fixture.requireSdk("@lodestory/sdk/floating-cards");
  const {EngineCore} = fixture.loadModule("plugin-core/EngineCore.ts");
  const core = new EngineCore();
  const i18n = {};
  const floatingCards = {Layer: () => null, open: () => false, openAssets: () => false};
  const {createPlainTextEditorPlugin} = fixture.loadModule("plugins/plain-text-editor/plainTextEditorPlugin.ts");

  const definitions = new Map();
  const removed = [];
  const service = {registerEditor(definition) {
    definitions.set(definition.id, definition);
    const remove = () => {
      if (definitions.delete(definition.id)) removed.push(definition.id);
    };
    return Object.assign(remove, {associate() {}, check() {}, withdraw: remove});
  }};
  const plugin = createPlainTextEditorPlugin();
  assert.equal(plugin.id, "plain-text-editor");
  assert.deepEqual(Array.from(plugin.requires), [bodyEditorKey, i18nKey, floatingCardsKey, workbenchKey, agentWorkbenchKey, documentsKey]);
  const editorServices = {
    id: "test-editor-services", version: "0.1.0", requires: [], provides: [bodyEditorKey, i18nKey, workbenchKey, agentWorkbenchKey, documentsKey],
    activate(context) {
      context.provide(agentWorkbenchKey, {});
      context.provide(documentsKey, {getWorkspace: () => null});
      context.provide(bodyEditorKey, service);
      context.provide(i18nKey, i18n);
      context.provide(workbenchKey, {getSnapshot: () => ({session: {id: "session"}})});
    },
  };
  const cardProvider = {
    id: "test-floating-cards", version: "0.1.0", requires: [], provides: [floatingCardsKey],
    activate(context) { context.provide(floatingCardsKey, floatingCards); },
  };
  await assert.rejects(core.mountAll([plugin, editorServices]),
    error => error.message.includes(`requires service '${floatingCardsKey}', which has no provider`));
  assert.equal(definitions.size, 0, "the editor cannot register without its card provider");
  await core.start([plugin, editorServices, cardProvider]);

  const definition = definitions.get("plain-text");
  assert.ok(definition);
  assert.deepEqual(Array.from(definition.formats), ["plain-text"]);
  assert.equal(definition.getText("\uFEFFa\r\nb", "plain-text"), "\uFEFFa\r\nb");
  assert.equal(fixture.moduleImports.some(({specifier}) => specifier === "./PlainTextEditor"), false,
    "registering TXT support does not load the editor component");
  const loaded = await definition.load();
  const localized = loaded.default({content: "sample"});
  assert.strictEqual(localized.type, PlainTextStub);
  assert.strictEqual(localized.props.i18n, i18n);
  assert.equal(localized.props.sessionId, "session");
  assert.strictEqual(localized.props.floatingCards, floatingCards);
  assert.equal(localized.props.content, "sample");

  await assert.rejects(core.unmount(cardProvider.id), /required by plugins: 'plain-text-editor'/);
  await core.unmountAll();
  await plugin.deactivate();
  assert.deepEqual(removed, ["plain-text"]);
});
