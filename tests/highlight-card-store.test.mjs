import assert from "node:assert/strict";
import test from "node:test";
import {byteStorageFixture} from "./helpers/byteStorageFixture.mjs";

const path = ".lodestory/plain-text-editor/highlight-cards.json";
const documentId = "b9088c74-691c-4611-8fd5-d2e05a968fcd";
const assetIds = ["fdb39da5-2ee5-447c-ab46-fce9afd9973b"];
const inspection = {anchor: {left: 420, top: 60, bottom: 84}, preview: {key: assetIds[0], targetIds: assetIds}};
const cardKey = JSON.stringify(assetIds);

test("a new card position queued during the first save survives an overlapping project leave", async () => {
  const {promise: releaseCreate, resolve: finishCreate} = Promise.withResolvers();
  const {promise: started, resolve: startCreate} = Promise.withResolvers();
  let writable = true;
  const fixture = byteStorageFixture({onInvoke(command, args) {
    if (command === "create_project_file" && args.path === path) {
      startCreate();
      return releaseCreate;
    }
  }});
  const project = fixture.files("/book", {canMutate: () => writable});
  const {createHighlightCardStore} = fixture.f.loadModule("plugins/plain-text-editor/highlightCardStore.ts");
  const store = createHighlightCardStore(project.service);
  const resume = project.service.subscribe(store.resumeSave);
  try {
    await store.load();
    store.open(documentId, inspection);
    store.move(documentId, cardKey, {x: 420, y: 92});
    await started;

    const lastPosition = {x: 24, y: 280};
    store.move(documentId, cardKey, lastPosition);
    writable = false;
    project.refreshBlocked();
    finishCreate();
    assert.equal(await store.beforeLeave(), false);

    writable = true;
    project.refreshBlocked();
    assert.equal(await store.beforeLeave(), true);
    const saved = JSON.parse(new TextDecoder().decode(Uint8Array.from(fixture.disk.get(`/book/${path}`))));
    assert.deepEqual(saved.documents[documentId], [{assetIds, ...lastPosition}]);

    const restored = createHighlightCardStore(project.service);
    try {
      await restored.load();
      assert.deepEqual({...restored.get(documentId)[0].position}, lastPosition);
      restored.close(documentId, cardKey);
      assert.equal(await restored.beforeLeave(), true);
      assert.equal(restored.get(documentId).length, 0);
    } finally {
      restored.dispose();
    }
  } finally {
    finishCreate();
    resume();
    store.dispose();
    await project.dispose();
  }
});
