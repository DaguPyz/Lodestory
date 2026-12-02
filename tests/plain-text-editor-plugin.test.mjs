import assert from "node:assert/strict";
import test from "node:test";
import {createMainFixture} from "./helpers/mainStartupFixture.mjs";

test("plain text editor registers only TXT and loads its own component on demand", async () => {
  function PlainTextStub() {}
  const fixture = createMainFixture({moduleMocks: {
    "plugins/plain-text-editor/PlainTextEditor.tsx": {default: PlainTextStub},
  }});
  const {bodyEditorKey} = fixture.requireSdk("@lodestory/sdk/body-editor");
  const {i18nKey} = fixture.requireSdk("@lodestory/sdk/i18n");
  const {workbenchKey} = fixture.requireSdk("@lodestory/sdk/workbench");
  const {projectStorageKey} = fixture.requireSdk("@lodestory/sdk/project-storage");
  const i18n = {};
  const {createPlainTextEditorPlugin} = fixture.loadModule("plugins/plain-text-editor/plainTextEditorPlugin.ts");

  const definitions = new Map();
  const removed = [];
  const service = {registerEditor(definition) {
    definitions.set(definition.id, definition);
    return () => { removed.push(definition.id); definitions.delete(definition.id); };
  }};
  const plugin = createPlainTextEditorPlugin();
  assert.equal(plugin.id, "plain-text-editor");
  assert.deepEqual(Array.from(plugin.requires), [bodyEditorKey, i18nKey, workbenchKey, projectStorageKey]);
  plugin.activate({track: value => value, get(key) {
    if (key === i18nKey) return i18n;
    if (key === workbenchKey) return {getSnapshot: () => ({session: null}), registerParticipant: value => {
      assert.equal(value.id, "plain-text-editor");
      return async () => { removed.push("participant"); };
    }};
    if (key === projectStorageKey) return {getFiles: () => null};
    assert.strictEqual(key, bodyEditorKey);
    return service;
  }});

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
  assert.equal(localized.props.content, "sample");

  await plugin.deactivate();
  await plugin.deactivate();
  assert.deepEqual(removed, ["plain-text", "participant"]);
});
