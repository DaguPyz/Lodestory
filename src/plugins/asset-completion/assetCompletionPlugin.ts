import type {Plugin} from "@lodestory/sdk";
import {assetCatalogKey} from "@lodestory/sdk/asset-catalog";
import {assetEditorKey} from "@lodestory/sdk/asset-editor";
import {bodyEditorKey} from "@lodestory/sdk/body-editor";
import {i18nKey} from "@lodestory/sdk/i18n";
import {workbenchKey} from "@lodestory/sdk/workbench";

export function createAssetCompletionPlugin(): Plugin {
  let unregister: (() => Promise<void>) | undefined;
  return {
    id: "asset-completion",
    version: "0.1.0",
    requires: [assetCatalogKey, assetEditorKey, bodyEditorKey, i18nKey, workbenchKey],
    provides: [],
    activate(context) {
      const catalogs = context.get(assetCatalogKey);
      const assetEditor = context.get(assetEditorKey);
      const editor = context.get(bodyEditorKey);
      const i18n = context.get(i18nKey);
      const workbench = context.get(workbenchKey);
      unregister = context.track(workbench.registerParticipant({
        id: "asset-completion",
        label: "正文补全",
        async start(session) {
          const catalog = catalogs.getCatalog(session.id);
          if (!catalog || typeof Worker === "undefined") return {dispose() {}};
          try {
            const {createAssetCompletionSource} = await import("./assetCompletionSource");
            const source = createAssetCompletionSource(catalog, {
              editor: assetEditor, sessionId: session.id, t: label => i18n.getSnapshot().t(label),
            });
            let removeCompletion: (() => void) | undefined;
            try {
              removeCompletion = editor.registerCompletionSource(session.id, "plain-text", source);
              const removeHighlights = editor.registerHighlightSource(session.id, "plain-text", source.highlights);
              return {dispose() {
                try { removeHighlights(); }
                finally { try { removeCompletion?.(); } finally { source.dispose(); } }
              }};
            } catch (error) {
              try { removeCompletion?.(); } finally { source.dispose(); }
              throw error;
            }
          } catch (error) {
            console.warn("Asset completion is unavailable.", error);
            return {dispose() {}};
          }
        },
      }));
    },
    async deactivate() {
      const remove = unregister;
      unregister = undefined;
      await remove?.();
    },
  };
}
