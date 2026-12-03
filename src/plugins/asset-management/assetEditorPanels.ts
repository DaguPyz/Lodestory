import type {AssetEditorPanel, AssetEditorService, AssetObjectAction} from "@lodestory/sdk/asset-editor";

export function createAssetEditorPanels(commitRemoval: (remove: () => void) => void) {
  const listeners = new Set<() => void>();
  let panels: readonly AssetEditorPanel[] = Object.freeze([]);
  let objectActions: readonly AssetObjectAction[] = Object.freeze([]);
  let alive = true;

  function publish() {
    for (const listener of [...listeners]) {
      try { listener(); }
      catch (error) { console.error("Asset editor contribution subscriber failed.", {error}); }
    }
  }

  const service: AssetEditorService = Object.freeze({
    getPanels: () => panels,
    getObjectActions: () => objectActions,
    subscribe(listener: () => void) {
      if (!alive) return () => {};
      const subscription = () => listener();
      listeners.add(subscription);
      return () => { listeners.delete(subscription); };
    },
    registerPanel(panel: AssetEditorPanel) {
      if (!alive) throw new Error("Asset editor is no longer active.");
      const {id, title, order = 0, View} = panel;
      if (typeof id !== "string" || !id.trim() || typeof title !== "string" || !title.trim()
        || !Number.isFinite(order) || typeof View !== "function") {
        throw new TypeError("Asset editor panel requires an ID, a title, a finite order, and a view.");
      }
      if (panels.some(entry => entry.id === id)) throw new Error(`Asset editor panel '${id}' is already registered.`);
      const entry = Object.freeze({id, title, order, View});
      panels = Object.freeze([...panels, entry].sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || a.id.localeCompare(b.id)));
      publish();
      const remove = () => {
        if (!panels.includes(entry)) return;
        commitRemoval(() => { panels = Object.freeze(panels.filter(item => item !== entry)); publish(); });
      };
      return Object.assign(remove, {associate() {}, check() {}, withdraw: remove});
    },
    registerObjectAction(action: AssetObjectAction) {
      if (!alive) throw new Error("Asset editor is no longer active.");
      if (typeof action.id !== "string" || !action.id.trim() || typeof action.label !== "string" || !action.label.trim()
        || typeof action.onSelect !== "function") throw new TypeError("Asset object action requires an ID, a label, and a handler.");
      if (objectActions.some(entry => entry.id === action.id)) throw new Error(`Asset object action '${action.id}' is already registered.`);
      const entry = Object.freeze({...action});
      objectActions = Object.freeze([...objectActions, entry]);
      publish();
      const remove = () => {
        if (!objectActions.includes(entry)) return;
        commitRemoval(() => { objectActions = Object.freeze(objectActions.filter(item => item !== entry)); publish(); });
      };
      return Object.assign(remove, {associate() {}, check() {}, withdraw: remove});
    },
  });

  return {service, dispose() {
    alive = false;
    panels = Object.freeze([]);
    objectActions = Object.freeze([]);
    listeners.clear();
  }};
}
