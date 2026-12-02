import type {LayoutService} from "@lodestory/sdk/layout";
import type {WorkbenchService} from "@lodestory/sdk/workbench";
import type {
    WorkbenchTab,
    WorkbenchTabDetails,
    WorkbenchTabSource,
    WorkbenchTabsService
} from "@lodestory/sdk/workbench-tabs";

type TabView = WorkbenchTabDetails & Readonly<{
    key: string;
    icon: WorkbenchTab["icon"];
}>;
type Entry = { source: WorkbenchTabSource; tab: WorkbenchTab; view: TabView };
type TabAction = "activate" | "close";
type Failure = Readonly<{ action: TabAction; title: string }>;
type Snapshot = Readonly<{
    tabs: readonly TabView[];
    activeKey: string | null;
    disabled: boolean;
    failure: Failure | null;
}>;

export function createWorkbenchTabsStore(workbench: WorkbenchService, layout: LayoutService, commitRemoval: (remove: () => void) => void) {
    const sources = new Map<string, WorkbenchTabSource>();
    const sessions = new Map<string, Map<string, Entry>>();
    const emptyEntries = new Map<string, Entry>();
    const listeners = new Set<() => void>();
    let sessionId: string | null = null;
    let entries = emptyEntries;
    let operation: object | null = null;
    let failure: Failure | null = null;
    let alive = true;
    let snapshot: Snapshot = Object.freeze({tabs: Object.freeze([]), activeKey: null, disabled: true, failure: null});

    const keyFor = (source: WorkbenchTabSource, id: string) => JSON.stringify([source.id, id]);
    const visibleSources = () => {
        const {shownIds} = layout.getSnapshot();
        return [...sources.values()].filter(source => shownIds.includes(source.mainId));
    };

    function publish() {
        if (!alive) return;
        const state = workbench.getSnapshot();
        const currentSession = state.session?.id ?? null;
        const currentEntries = currentSession === null ? emptyEntries : sessions.get(currentSession) ?? emptyEntries;
        if (sessionId !== currentSession || entries !== currentEntries) {
            sessionId = currentSession;
            entries = currentEntries;
            operation = null;
            failure = null;
        }
        let activeKey: string | null = null;
        if (sessionId !== null && entries.size) {
            for (const source of visibleSources()) {
                const id = source.getActiveId(sessionId);
                if (id === null) continue;
                const key = keyFor(source, id);
                if (!entries.has(key)) continue;
                activeKey = key;
                break;
            }
        }
        const views = [...entries.values()].map(entry => entry.view);
        const tabs = views.length === snapshot.tabs.length && views.every((tab, index) => tab === snapshot.tabs[index])
            ? snapshot.tabs : Object.freeze(views);
        const disabled = entries === emptyEntries || !state.active || state.busy || operation !== null;
        if (tabs === snapshot.tabs && activeKey === snapshot.activeKey
            && disabled === snapshot.disabled && failure === snapshot.failure) return;
        snapshot = Object.freeze({tabs, activeKey, disabled, failure});
        for (const listener of [...listeners]) {
            try {
                listener();
            } catch (error) {
                console.error("Workbench tab subscriber failed.", error);
            }
        }
    }

    function refreshEntry(entry: Entry, rows: Map<string, Entry>) {
        const details = entry.tab.getDetails();
        const {view} = entry;
        if (!details) rows.delete(view.key);
        else if (details.title !== view.title || details.dirty !== view.dirty || details.disabled !== view.disabled) {
            entry.view = Object.freeze({...details, key: view.key, icon: view.icon});
        }
    }

    const service: WorkbenchTabsService = Object.freeze({
        registerSource(definition: WorkbenchTabSource) {
            if (!alive) throw new Error("Workbench tabs are no longer active.");
            if (!definition.id.trim() || !definition.mainId.trim() || typeof definition.getActiveId !== "function") {
                throw new TypeError("A workbench tab source requires an ID, a main content ID, and a selection reader.");
            }
            if (sources.has(definition.id)) throw new Error("Workbench tab source is already registered: " + definition.id);
            const source = Object.freeze({...definition});
            sources.set(source.id, source);
            const rowsFor = (id: string) => sources.get(source.id) === source ? sessions.get(id) : undefined;
            const remove = () => {
                if (sources.get(source.id) !== source) return;
                commitRemoval(() => {
                    sources.delete(source.id);
                    for (const rows of sessions.values()) {
                        for (const [key, entry] of rows) if (entry.source === source) rows.delete(key);
                    }
                    publish();
                });
            };
            return Object.assign(remove, {
                associate() {
                },
                check() {
                },
                withdraw(scope: "plugin" | "application") {
                    if (scope === "plugin") remove();
                },
                open(id: string, tab: WorkbenchTab) {
                    const rows = rowsFor(id);
                    if (!rows) return;
                    if (!tab.id.trim() || typeof tab.getDetails !== "function"
                        || typeof tab.onActivate !== "function" || typeof tab.onClose !== "function") {
                        throw new TypeError("A workbench tab requires an ID, details, and activation and close callbacks.");
                    }
                    const key = keyFor(source, tab.id);
                    const existing = rows.get(key);
                    if (existing) refreshEntry(existing, rows);
                    else {
                        const details = tab.getDetails();
                        if (details) {
                            const view = Object.freeze({...details, key, icon: tab.icon});
                            rows.set(key, {source, tab: Object.freeze({...tab}), view});
                        }
                    }
                    if (rows === entries) {
                        failure = null;
                        publish();
                    }
                },
                refresh(id: string) {
                    const rows = rowsFor(id);
                    if (!rows) return;
                    for (const entry of rows.values()) if (entry.source === source) refreshEntry(entry, rows);
                    if (rows === entries) publish();
                },
            });
        },
    });

    async function invoke(entry: Entry, action: TabAction) {
        try {
            return await (action === "activate" ? entry.tab.onActivate() : entry.tab.onClose());
        } catch (error) {
            console.error("Workbench tab action failed.", error);
            return false;
        }
    }

    async function run(action: (isCurrent: () => boolean) => Promise<boolean>) {
        if (!alive || snapshot.disabled) return false;
        const token = {};
        operation = token;
        failure = null;
        const isCurrent = () => {
            const state = workbench.getSnapshot();
            return alive && operation === token && state.active && !state.busy;
        };
        publish();
        try {
            return await action(isCurrent);
        } finally {
            if (operation === token) {
                operation = null;
                publish();
            }
        }
    }

    const unsubscribeWorkbench = workbench.subscribe(publish);
    let unsubscribeLayout: (() => void) | undefined;
    try {
        unsubscribeLayout = layout.subscribe(publish);
        publish();
    } catch (error) {
        unsubscribeLayout?.();
        unsubscribeWorkbench();
        throw error;
    }
    return {
        service,
        startSession(id: string) {
            if (!alive || sessions.has(id)) throw new Error("Workbench tabs cannot start session " + id);
            const rows = new Map<string, Entry>();
            sessions.set(id, rows);
            publish();
            return () => {
                if (sessions.get(id) !== rows) return;
                sessions.delete(id);
                rows.clear();
                publish();
            };
        },
        getSnapshot: () => snapshot,
        subscribe(listener: () => void) {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
            };
        },
        getBarMenuItems() {
            const id = sessionId;
            if (id === null || snapshot.disabled) return [];
            return visibleSources().flatMap(source => source.getMenuItems?.(id) ?? []);
        },
        getTabMenuItems(key: string) {
            return entries.get(key)?.tab.getMenuItems?.() ?? [];
        },
        getCloseShortcut(key: string) {
            return key === snapshot.activeKey ? entries.get(key)?.source.getCloseShortcut?.() : undefined;
        },
        activate(key: string) {
            const entry = entries.get(key);
            if (!entry || entry.view.disabled) return Promise.resolve(false);
            return run(async isCurrent => {
                const accepted = await invoke(entry, "activate");
                if (!isCurrent() || entries.get(key) !== entry) return false;
                if (!accepted) failure = {action: "activate", title: entry.view.title};
                return accepted;
            });
        },
        close(keys: readonly string[]) {
            const targets = [...new Set(keys)].flatMap(key => entries.get(key) ?? []);
            if (!targets.length) return Promise.resolve(false);
            return run(async isCurrent => {
                const previous = [...entries.values()];
                const formerActive = snapshot.activeKey ? entries.get(snapshot.activeKey) : undefined;
                let success = true;
                for (const entry of targets) {
                    if (!isCurrent()) return false;
                    if (entries.get(entry.view.key) !== entry) continue;
                    if (entry.view.disabled || !await invoke(entry, "close")) {
                        if (isCurrent()) failure = {action: "close", title: entry.view.title};
                        success = false;
                        break;
                    }
                    if (!isCurrent()) return false;
                    if (entries.get(entry.view.key) === entry) entries.delete(entry.view.key);
                    publish();
                }
                const displayed = layout.getSnapshot();
                const currentMain = displayed.contents.find(content => content.role === "main" && displayed.shownIds.includes(content.id));
                if (success && formerActive && !entries.has(formerActive.view.key) && snapshot.activeKey === null
                    && (!currentMain || currentMain.id === formerActive.source.mainId)) {
                    const index = previous.indexOf(formerActive);
                    const next = [...previous.slice(index + 1), ...previous.slice(0, index).reverse()]
                        .find(entry => entries.get(entry.view.key) === entry && !entry.view.disabled);
                    if (next) await invoke(next, "activate");
                }
                return success && isCurrent();
            });
        },
        dispose() {
            alive = false;
            unsubscribeWorkbench();
            unsubscribeLayout?.();
            sources.clear();
            sessions.clear();
            entries = emptyEntries;
            listeners.clear();
            operation = null;
            snapshot = Object.freeze({tabs: Object.freeze([]), activeKey: null, disabled: true, failure: null});
        },
    };
}

export type WorkbenchTabsStore = ReturnType<typeof createWorkbenchTabsStore>;
