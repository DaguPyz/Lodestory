import type {Plugin, PluginAsyncContribution, PluginContribution} from "@lodestory/sdk";
import {flushSync} from "react-dom";
import {assetCatalogKey, type AssetCatalog} from "@lodestory/sdk/asset-catalog";
import {assetEditorKey} from "@lodestory/sdk/asset-editor";
import {assetRelationsKey, type AssetRelationGraphRegistration, type AssetRelationGraphView, type AssetRelationNetwork} from "@lodestory/sdk/asset-relations";
import {projectStorageKey} from "@lodestory/sdk/project-storage";
import {workbenchKey} from "@lodestory/sdk/workbench";
import {createAssetRelationStore, type AssetRelationStore} from "./assetRelationStore";
import {AssetRelationPanel} from "./AssetRelationPanel";
import "./asset-relations.css";

export type AssetRelationSession = Readonly<{
  catalog: AssetCatalog | null;
  store: AssetRelationStore;
  network: AssetRelationNetwork;
  editing: Set<symbol>;
}>;

function createGraphViewRegistration() {
  let View: AssetRelationGraphView | null = null;
  let alive = true;
  const listeners = new Set<() => void>();
  function publish(next: AssetRelationGraphView | null) {
    View = next;
    for (const listener of [...listeners]) {
      try { listener(); }
      catch (error) { console.error("Asset graph view subscriber failed.", {error}); }
    }
  }
  const registration: AssetRelationGraphRegistration = Object.freeze({
    register(view: AssetRelationGraphView) {
      if (!alive || View) throw new Error("The asset graph view slot is unavailable.");
      if (typeof view !== "function") throw new TypeError("An asset graph view must be a component.");
      publish(view);
      let registered = true;
      function remove() {
        if (!registered || View !== view) return;
        flushSync(() => publish(null));
        registered = false;
      }
      return Object.assign(remove, {associate() {}, check() {}, withdraw: remove});
    },
    getSnapshot: () => View,
    subscribe(listener: () => void) {
      if (!alive) return () => {};
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  });
  return {registration, dispose() { alive = false; View = null; listeners.clear(); }};
}

export function createAssetRelationsPlugin(): Plugin {
  const sessions = new Map<string, AssetRelationSession>();
  let removeParticipant: PluginAsyncContribution | undefined;
  let removePanel: PluginContribution | undefined;
  let removeRelationSource: PluginContribution | undefined;
  let disposeGraphViews: (() => void) | undefined;

  return {
    id: "asset-relations",
    version: "0.1.0",
    requires: [assetEditorKey, assetCatalogKey, workbenchKey, projectStorageKey],
    provides: [assetRelationsKey],
    activate(context) {
      const editor = context.get(assetEditorKey);
      const catalogs = context.get(assetCatalogKey);
      const workbench = context.get(workbenchKey);
      const storage = context.get(projectStorageKey);
      const graphViews = createGraphViewRegistration();
      disposeGraphViews = graphViews.dispose;
      const service = Object.freeze({
        getNetwork: (sessionId: string) => sessions.get(sessionId)?.network ?? null,
        graphView: graphViews.registration,
      });
      context.provide(assetRelationsKey, service);
      removeParticipant = context.track(workbench.registerParticipant({
        id: "asset-relations",
        label: "资产关系",
        async start({id}) {
          const files = storage.getFiles(id);
          if (!files) throw new Error(`Project storage for session '${id}' is unavailable.`);
          const catalog = catalogs.getCatalog(id);
          const store = createAssetRelationStore(files, catalog);
          const network: AssetRelationNetwork = Object.freeze({
            getSnapshot: store.getSnapshot, getRelations: store.getRelations, subscribe: store.subscribe,
            retryLoad: store.load,
          });
          const resource: AssetRelationSession = {store, catalog, network, editing: new Set()};
          await store.load();
          sessions.set(id, resource);
          return {
            beforeLeave() {
              const {saving, pending} = store.getSnapshot();
              return resource.editing.size === 0 && !saving && !pending;
            },
            dispose() {
              sessions.delete(id);
              resource.editing.clear();
              store.dispose();
            },
          };
        },
      }));
      removePanel = context.track(editor.registerPanel({
        id: "asset-relations.panel",
        title: "资产关系",
        View: props => <AssetRelationPanel {...props} resource={sessions.get(props.sessionId)}/>,
      }));
      if (catalogs.relationSource) removeRelationSource = context.track(catalogs.relationSource.register(service));
    },
    async deactivate() {
      try { removeRelationSource?.(); }
      finally {
        removeRelationSource = undefined;
        disposeGraphViews?.();
        disposeGraphViews = undefined;
        try { removePanel?.(); }
        finally {
          removePanel = undefined;
          const unregister = removeParticipant;
          removeParticipant = undefined;
          await unregister?.();
        }
      }
    },
  };
}
