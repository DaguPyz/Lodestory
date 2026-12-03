import type {Plugin, PluginAsyncContribution} from "@lodestory/sdk";
import {assetCatalogKey} from "@lodestory/sdk/asset-catalog";
import {floatingCardsExternalCapability, floatingCardsKey} from "@lodestory/sdk/floating-cards";
import {i18nKey} from "@lodestory/sdk/i18n";
import {pluginPackagesKey} from "@lodestory/sdk/plugin-packages";
import {projectStorageKey} from "@lodestory/sdk/project-storage";
import {workbenchKey} from "@lodestory/sdk/workbench";
import {createAssetPreviewFactory} from "../../utils/assetPreview";
import {createFloatingCardStore} from "./floatingCardStore";
import {createFloatingCardsService, type FloatingCardSession} from "./floatingCardsService";

export function createAssetFloatingCardsPlugin(): Plugin {
  const id = "asset-floating-cards";
  let removeParticipant: PluginAsyncContribution | undefined;
  let removeCapability: (() => void) | undefined;

  return {
    id,
    version: "0.1.0",
    requires: [assetCatalogKey, i18nKey, pluginPackagesKey, projectStorageKey, workbenchKey],
    provides: [floatingCardsKey],
    activate(context) {
      const catalogs = context.get(assetCatalogKey);
      const i18n = context.get(i18nKey);
      const storage = context.get(projectStorageKey);
      const workbench = context.get(workbenchKey);
      const sessions = new Map<string, FloatingCardSession>();

      const service = createFloatingCardsService(sessionId => sessions.get(sessionId), sessionId => {
        const snapshot = workbench.getSnapshot();
        return snapshot.session?.id === sessionId && snapshot.active && !snapshot.busy;
      }, i18n);
      removeParticipant = context.track(workbench.registerParticipant({
        id,
        async start(session) {
          const files = storage.getFiles(session.id);
          const store = createFloatingCardStore(files ?? undefined);
          try {
            await store.load();
            const catalog = catalogs.getCatalog(session.id);
            const previewAssets = catalog ? createAssetPreviewFactory(catalog) : undefined;
            const unsubscribe = files?.subscribe(store.resumeSave);
            sessions.set(session.id, {store, previewAssets});
            return {
              beforeLeave: store.beforeLeave,
              dispose() {
                sessions.delete(session.id);
                try { unsubscribe?.(); } finally { store.dispose(); }
              },
            };
          } catch (cause) {
            store.dispose();
            throw cause;
          }
        },
      }));
      removeCapability = context.get(pluginPackagesKey).registerCapability(floatingCardsExternalCapability);
      context.provide(floatingCardsKey, service);
    },
    async deactivate() {
      const stop = removeParticipant;
      const removeExternalCapability = removeCapability;
      removeParticipant = undefined;
      removeCapability = undefined;
      try { await stop?.(); } finally { removeExternalCapability?.(); }
    },
  };
}
