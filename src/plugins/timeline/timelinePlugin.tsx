import {i18nKey, type I18nService} from "@lodestory/sdk/i18n";
import {useTranslation} from "../../utils/useTranslation";
import {useSyncExternalStore} from "react";
import type {Plugin} from "@lodestory/sdk";
import {canvasKey, type CanvasService} from "@lodestory/sdk/canvas";
import {contextMenuKey, type ContextMenuService} from "@lodestory/sdk/context-menu";
import {assetCatalogKey, type AssetCatalogService} from "@lodestory/sdk/asset-catalog";
import {agentToolsKey} from "@lodestory/sdk/agent-tools";
import {layoutKey} from "@lodestory/sdk/layout";
import {workbenchKey, type WorkbenchService} from "@lodestory/sdk/workbench";
import {workbenchTabsKey} from "@lodestory/sdk/workbench-tabs";
import {projectStorageKey, type ProjectFiles} from "@lodestory/sdk/project-storage";
import {timelineKey, type TimelineListEntry, type TimelineListModel, type TimelineListSnapshot, type TimelineService} from "@lodestory/sdk/timeline";
import {projectSearchKey, type ProjectSearchRecord} from "@lodestory/sdk/project-search";
import {Icon} from "@lodestory/ui";
import {createTimelineListFiles} from "./timelineListFiles";
import {createTimelineListModel} from "./timelineListModel";
import {createTimelineAxisStore, type TimelineAxisSettings, type TimelineAxisStore} from "./timelineAxisStore";
import {createTimelineEventStore, type TimelineEvent, type TimelineEventStore} from "./timelineEventStore";
import {timelineValueAtOffset} from "./timelineAxisGeometry";
import {createTimelineCanvasView, TimelineCanvas} from "./TimelineCanvas";
import {registerTimelineTools} from "./agentActions";
import "./timeline.css";

const MAIN_CONTENT_ID = "timeline.main";

type TimelineEntrySummary = {
  events: readonly TimelineEvent[] | undefined;
  eventsLoaded: boolean;
  settings: TimelineAxisSettings | undefined;
  axisLoaded: boolean;
  entry: TimelineListEntry;
  result: TimelineListEntry;
};

type TimelineModel = ReturnType<typeof createTimelineListModel>;
type TimelineOpenState = Readonly<{
  generation: number;
  eventTarget: Readonly<{timelineId: string; eventId: string; located: boolean}> | null;
}>;
const INITIAL_OPEN_STATE: TimelineOpenState = Object.freeze({generation: 0, eventTarget: null});

export type TimelineSessionResources = {
  sessionId: string;
  model: TimelineModel;
  publicModel: TimelineListModel;
  views: Map<string, ReturnType<typeof createTimelineCanvasView>>;
  axes: Map<string, TimelineAxisStore>;
  events: Map<string, TimelineEventStore>;
  summaries: Map<string, TimelineEntrySummary>;
  axisUnsubscribes: Map<string, () => void>;
  eventUnsubscribes: Map<string, () => void>;
  editing: Set<string>;
  listeners: Set<() => void>;
  snapshot: TimelineListSnapshot;
  unsubscribe: () => void;
  selectedId: string | null;
  openState: TimelineOpenState;
  openedId: string | null;
  openListeners: Set<() => void>;
  searchListeners: Set<() => void>;
};

function publishOpenState(resource: TimelineSessionResources, state: TimelineOpenState) {
  resource.openState = state;
  for (const listener of [...resource.openListeners]) listener();
}

async function saveTimelineChanges(resource: TimelineSessionResources, id: string, canContinue: () => boolean) {
  const axis = resource.axes.get(id);
  const events = resource.events.get(id);
  if (axis?.getSnapshot().dirty) {
    if (!await axis.retry() || !canContinue() || axis.getSnapshot().dirty) return false;
  }
  if (events?.getSnapshot().dirty) {
    if (!await events.retry() || !canContinue() || events.getSnapshot().dirty) return false;
  }
  return canContinue() && !axis?.getSnapshot().dirty && !events?.getSnapshot().dirty;
}

/** Owns timeline metadata, project-session models, canvas viewports, and axis settings. */
export function createTimelinePlugin(): Plugin {
  let alive = true;
  let removeMain: (() => void) | undefined;
  let removeTabs: (() => void) | undefined;
  let removeParticipant: (() => Promise<void>) | undefined;
  const removeTools: (() => Promise<void>)[] = [];
  const sessions = new Map<string, TimelineSessionResources>();

  return {
    id: "timeline",
    version: "0.1.0",
    requires: [layoutKey, workbenchKey, projectStorageKey, canvasKey, contextMenuKey, assetCatalogKey, projectSearchKey, i18nKey, workbenchTabsKey, agentToolsKey],
    provides: [timelineKey],
    activate(context) {
      alive = true;
      const layout = context.get(layoutKey);
      const i18n = context.get(i18nKey);
      const workbench = context.get(workbenchKey);
      const storage = context.get(projectStorageKey);
      const canvas = context.get(canvasKey);
      const contextMenus = context.get(contextMenuKey);
      const assetCatalog = context.get(assetCatalogKey);
      const search = context.get(projectSearchKey);
      function activeSession(id: string) {
        const current = workbench.getSnapshot();
        return alive && current.session?.id === id && current.active && !current.busy ? sessions.get(id) : undefined;
      }
      const tabSource = context.track(context.get(workbenchTabsKey).registerSource({
        id: "timeline",
        mainId: MAIN_CONTENT_ID,
        getActiveId: sessionId => sessions.get(sessionId)?.model.getSnapshot().selectedId ?? null,
      }));
      removeTabs = tabSource;

      function createAxis(files: ProjectFiles, resource: TimelineSessionResources, timelineId: string): TimelineAxisStore {
        let axis = resource.axes.get(timelineId);
        if (!axis) {
          axis = createTimelineAxisStore(files, timelineId);
          resource.axes.set(timelineId, axis);
        }
        return axis;
      }

      function publishSession(resource: TimelineSessionResources) {
        tabSource.refresh(resource.sessionId);
        const base = resource.model.getSnapshot();
        const nextEntries = base.entries.map(entry => enrichEntry(entry, resource.events.get(entry.id), resource.axes.get(entry.id), resource.summaries));
        const previous = resource.snapshot;
        const entries = nextEntries.length === previous.entries.length && nextEntries.every((entry, index) => entry === previous.entries[index])
          ? previous.entries : Object.freeze(nextEntries);
        const next = Object.freeze({...base, entries});
        if (sameListSnapshot(previous, next)) return;
        resource.snapshot = next;
        for (const listener of [...resource.listeners]) listener();
      }

      function createEvents(files: ProjectFiles, resource: TimelineSessionResources, timelineId: string): TimelineEventStore {
        let events = resource.events.get(timelineId);
        if (!events) {
          events = createTimelineEventStore(files, timelineId);
          resource.events.set(timelineId, events);
          let previous = events.getSnapshot();
          resource.eventUnsubscribes.set(timelineId, events.subscribe(() => {
            publishSession(resource);
            const next = events!.getSnapshot();
            const target = resource.openState.eventTarget;
            if (next.events !== previous.events && target?.timelineId === timelineId && !next.events.some(event => event.id === target.eventId)) {
              publishOpenState(resource, {...resource.openState, eventTarget: null});
            }
            if (next.events !== previous.events || next.loading !== previous.loading || next.loaded !== previous.loaded || next.error !== previous.error)
              for (const listener of [...resource.searchListeners]) listener();
            previous = next;
          }));
          void events.load().catch(() => false);
        }
        return events;
      }

      function ensureView(resource: TimelineSessionResources, timelineId: string) {
        if (!resource.views.has(timelineId)) {
          resource.views.set(timelineId, createTimelineCanvasView(canvas.createViewport()));
        }
      }

      function syncResources(files: ProjectFiles, resource: TimelineSessionResources) {
        const snapshot = resource.model.getSnapshot();
        const present = new Set(snapshot.entries.map(entry => entry.id));
        for (const timelineId of resource.summaries.keys()) {
          if (!present.has(timelineId)) resource.summaries.delete(timelineId);
        }
        for (const [timelineId, view] of resource.views) {
          if (present.has(timelineId)) continue;
          resource.views.delete(timelineId);
          view.dispose();
        }
        for (const [timelineId, axis] of resource.axes) {
          if (present.has(timelineId)) continue;
          resource.axes.delete(timelineId);
          resource.editing.delete(timelineId);
          resource.axisUnsubscribes.get(timelineId)?.();
          resource.axisUnsubscribes.delete(timelineId);
          axis.dispose();
        }
        for (const [timelineId, events] of resource.events) {
          if (present.has(timelineId)) continue;
          resource.events.delete(timelineId);
          resource.eventUnsubscribes.get(timelineId)?.();
          resource.eventUnsubscribes.delete(timelineId);
          events.dispose();
        }
        for (const entry of snapshot.entries) {
          let axis = resource.axes.get(entry.id);
          if (!axis) {
            axis = createAxis(files, resource, entry.id);
            resource.axisUnsubscribes.set(entry.id, axis.subscribe(() => publishSession(resource)));
            void axis.load().catch(() => false);
          }
          createEvents(files, resource, entry.id);
        }

        const selectionChanged = resource.selectedId !== snapshot.selectedId;
        resource.selectedId = snapshot.selectedId;
        if (selectionChanged && resource.openState.eventTarget && resource.openState.eventTarget.timelineId !== snapshot.selectedId) {
          publishOpenState(resource, {...resource.openState, eventTarget: null});
        }
        if (snapshot.selectedId) {
          ensureView(resource, snapshot.selectedId);
          const axis = createAxis(files, resource, snapshot.selectedId);
          if (selectionChanged && !axis.getSnapshot().loaded && !axis.getSnapshot().loading) void axis.load().catch(() => false);
        }
        publishSession(resource);
        for (const listener of [...resource.searchListeners]) listener();
      }

      removeParticipant = context.track(workbench.registerParticipant({
        id: "timeline",
        label: "大纲时间线",
        async start(session) {
          if (!alive || sessions.has(session.id)) throw new Error(`Timeline session '${session.id}' cannot be started.`);
          const files = storage.getFiles(session.id);
          if (!files) throw new Error(`Project storage for session '${session.id}' is unavailable.`);
          const model = createTimelineListModel(createTimelineListFiles(files));
          const resource: TimelineSessionResources = {
            sessionId: session.id,
            model,
            publicModel: undefined as unknown as TimelineListModel,
            views: new Map(),
            axes: new Map(),
            events: new Map(),
            summaries: new Map(),
            axisUnsubscribes: new Map(),
            eventUnsubscribes: new Map(),
            editing: new Set(),
            listeners: new Set(),
            snapshot: model.getSnapshot(),
            unsubscribe: () => {},
            selectedId: null,
            openState: INITIAL_OPEN_STATE,
            openedId: null,
            openListeners: new Set(),
            searchListeners: new Set(),
          };
          let removeSearch: (() => void) | undefined;
          const canMutate = () => activeSession(session.id) === resource;
          resource.publicModel = Object.freeze({
            getSnapshot() { return resource.snapshot; },
            subscribe(listener: () => void) {
              resource.listeners.add(listener);
              return () => { resource.listeners.delete(listener); };
            },
            beginCreate() { return canMutate() && resource.editing.size === 0 ? model.beginCreate() : null; },
            updateCreateDraft(values) { if (canMutate() && resource.editing.size === 0) model.updateCreateDraft(values); },
            cancelCreate: model.cancelCreate,
            create() { return canMutate() && resource.editing.size === 0 ? model.create() : Promise.resolve(false); },
            async remove(id) {
              const canRemove = () => canMutate() && resource.editing.size === 0;
              return canRemove() && await saveTimelineChanges(resource, id, canRemove) && model.remove(id);
            },
            move(id, beforeId) { return canMutate() ? model.move(id, beforeId) : Promise.resolve(false); },
            save(id) { return canMutate() && resource.editing.size === 0 ? model.save(id) : Promise.resolve(false); },
            retry() { return canMutate() && resource.editing.size === 0 ? model.retry() : Promise.resolve(false); },
          });
          resource.unsubscribe = model.subscribe(() => syncResources(files, resource));
          try {
            const loaded = await model.load();
            if (!loaded) throw new Error(model.getSnapshot().error ?? "时间线数据加载失败。");
            if (!alive) throw new Error("Timeline stopped while the project was loading.");
            // The public model becomes visible only after its initial read settles.
            sessions.set(session.id, resource);
            removeSearch = search.registerSource(session.id, "timeline", {
              title: "时间线",
              getSnapshot() {
                const state = model.getSnapshot();
                const records: ProjectSearchRecord[] = [];
                const issues = [...state.issues.map(issue => `${issue.name}：${issue.message}`)];
                let loading = state.loading;
                for (const entry of state.entries) {
                  records.push({id: `timeline:${entry.id}`, kind: "时间线", title: entry.title, detail: entry.summary, text: ""});
                  const events = resource.events.get(entry.id)?.getSnapshot();
                  if (!events) { loading = true; continue; }
                  if (events.loading || (!events.loaded && !events.error)) loading = true;
                  if (events.error) issues.push(`${entry.title}：${events.error}`);
                  for (const event of events.events) records.push({id: `event:${entry.id}/${event.id}`, kind: "事件",
                    title: event.title, detail: [entry.title, event.summary].filter(Boolean).join(" · "), text: event.summary});
                }
                return {records, loading, error: state.error ?? (issues.length ? issues.join("；") : null)};
              },
              subscribe(listener) { resource.searchListeners.add(listener); return () => { resource.searchListeners.delete(listener); }; },
              open(id) {
                if (id.startsWith("event:")) {
                  const [timelineId, eventId] = id.slice("event:".length).split("/");
                  return Boolean(eventId) && openTimeline(session.id, timelineId, eventId);
                }
                return id.startsWith("timeline:") && openTimeline(session.id, id.slice("timeline:".length));
              },
            });
          } catch (error) {
            removeSearch?.();
            resource.unsubscribe();
            for (const view of resource.views.values()) view.dispose();
            for (const unsubscribe of resource.axisUnsubscribes.values()) unsubscribe();
            for (const axis of resource.axes.values()) axis.dispose();
            for (const unsubscribe of resource.eventUnsubscribes.values()) unsubscribe();
            for (const events of resource.events.values()) events.dispose();
            resource.summaries.clear();
            resource.listeners.clear();
            resource.openListeners.clear();
            resource.searchListeners.clear();
            model.dispose();
            if (sessions.get(session.id) === resource) sessions.delete(session.id);
            throw error;
          }
          return {
            async beforeLeave() {
              const canLeave = () => model.getSnapshot().createDraft === null && resource.editing.size === 0;
              if (!canLeave()) return false;
              for (const id of resource.axes.keys()) {
                if (!await saveTimelineChanges(resource, id, canLeave)) return false;
              }
              return canLeave()
                && [...resource.axes.values()].every(axis => !axis.getSnapshot().dirty)
                && [...resource.events.values()].every(events => !events.getSnapshot().dirty);
            },
            dispose() {
              try { removeSearch?.(); resource.unsubscribe(); }
              finally {
                try {
                  for (const view of resource.views.values()) view.dispose();
                  resource.views.clear();
                } finally {
                  try {
                    for (const unsubscribe of resource.axisUnsubscribes.values()) unsubscribe();
                    resource.axisUnsubscribes.clear();
                  } finally {
                    try {
                      for (const axis of resource.axes.values()) axis.dispose();
                      resource.axes.clear();
                    } finally {
                      try {
                        for (const unsubscribe of resource.eventUnsubscribes.values()) unsubscribe();
                        resource.eventUnsubscribes.clear();
                      } finally {
                        try {
                          for (const events of resource.events.values()) events.dispose();
                          resource.events.clear();
                          resource.summaries.clear();
                        } finally {
                          try { model.dispose(); }
                          finally {
                            resource.listeners.clear();
                            resource.openListeners.clear();
                            resource.searchListeners.clear();
                            if (sessions.get(session.id) === resource) sessions.delete(session.id);
                          }
                        }
                      }
                    }
                  }
                }
              }
            },
          };
        },
      }));

      registerTimelineTools(context, activeSession, assetCatalog, removeTools);

      function showTimeline(sessionId: string, timelineId: string, eventId?: string) {
        const current = workbench.getSnapshot();
        const resource = sessions.get(sessionId);
        const model = resource?.model;
        const snapshot = model?.getSnapshot();
        if (!alive || !resource || !model || !snapshot || current.session?.id !== sessionId
          || !current.active || current.busy || snapshot.busy || snapshot.createDraft
          || !snapshot.entries.some(entry => entry.id === timelineId)
          || resource.editing.size > 0 && (timelineId !== snapshot.selectedId || eventId !== undefined)) return false;
        if (eventId && !resource.events.get(timelineId)?.getSnapshot().events.some(event => event.id === eventId)) return false;
        const opening = resource.openedId !== timelineId || snapshot.selectedId !== timelineId
          || !layout.getSnapshot().shownIds.includes(MAIN_CONTENT_ID);
        model.select(timelineId);
        ensureView(resource, timelineId);
        layout.show(MAIN_CONTENT_ID);
        if (opening || eventId || resource.openState.eventTarget) {
          resource.openedId = timelineId;
          publishOpenState(resource, {
            generation: resource.openState.generation + (opening || eventId ? 1 : 0),
            eventTarget: eventId ? {timelineId, eventId, located: false} : null,
          });
        }
        return true;
      }

      function openTimeline(sessionId: string, timelineId: string, eventId?: string) {
        const resource = sessions.get(sessionId);
        if (!resource || !showTimeline(sessionId, timelineId, eventId)) return false;
        tabSource.open(sessionId, {
          id: timelineId,
          icon: <Icon name="outline"/>,
          getDetails() {
            const snapshot = resource.model.getSnapshot();
            const entry = snapshot.entries.find(item => item.id === timelineId);
            return entry ? {title: entry.title, disabled: snapshot.busy,
              dirty: Boolean(resource.axes.get(timelineId)?.getSnapshot().dirty || resource.events.get(timelineId)?.getSnapshot().dirty)} : null;
          },
          onActivate: () => showTimeline(sessionId, timelineId),
          async onClose() {
            const canClose = () => {
              const state = workbench.getSnapshot();
              const snapshot = resource.model.getSnapshot();
              return alive && state.session?.id === sessionId && state.active && !state.busy
                && !snapshot.busy && !snapshot.createDraft && !resource.editing.has(timelineId);
            };
            if (!canClose() || !await saveTimelineChanges(resource, timelineId, canClose)) return false;
            if (resource.model.getSnapshot().selectedId === timelineId) {
              resource.openedId = null;
              resource.model.select(null);
              publishOpenState(resource, {...resource.openState, eventTarget: null});
            }
            return true;
          },
        });
        return true;
      }

      const service: TimelineService = {
        getModel(sessionId) { return sessions.get(sessionId)?.publicModel ?? null; },
        open(sessionId, timelineId) { return openTimeline(sessionId, timelineId); },
      };
      context.provide(timelineKey, service);

      removeMain = context.track(layout.registerContent({
        id: MAIN_CONTENT_ID,
        title: "时间线画布",
        role: "main",
        order: 10,
        icon: <Icon name="timeline"/>,
        render: ({active}) => <TimelineMain i18n={i18n} workbench={workbench} canvas={canvas} contextMenus={contextMenus} assetCatalog={assetCatalog} sessions={sessions} active={active}
          onEditingChange={(sessionId, timelineId, editing) => {
            const resource = sessions.get(sessionId);
            if (!resource || !alive) return;
            if (editing) resource.editing.add(timelineId);
            else resource.editing.delete(timelineId);
          }}/>,
      }));
    },
    async deactivate() {
      alive = false;
      const errors: unknown[] = [];
      for (const remove of removeTools.splice(0).reverse()) {
        try { await remove(); } catch (error) { errors.push(error); }
      }
      const unregisterTabs = removeTabs;
      removeTabs = undefined;
      try { unregisterTabs?.(); } catch (error) { errors.push(error); }
      const remove = removeMain;
      removeMain = undefined;
      try { remove?.(); } catch (error) { errors.push(error); }
      const unregister = removeParticipant;
      removeParticipant = undefined;
      try { await unregister?.(); } catch (error) { errors.push(error); }
      if (errors.length) throw Object.assign(new Error("Timeline plugin failed to stop."), {errors});
    },
  };
}

function TimelineMain({i18n, workbench, canvas, contextMenus, assetCatalog, sessions, active, onEditingChange}: {
  i18n: I18nService;
  workbench: WorkbenchService;
  canvas: CanvasService;
  contextMenus: ContextMenuService;
  assetCatalog: AssetCatalogService;
  sessions: ReadonlyMap<string, TimelineSessionResources>;
  active: boolean;
  onEditingChange(sessionId: string, timelineId: string, editing: boolean): void;
}) {
  const t = useTranslation(i18n);
  const workbenchSnapshot = useSyncExternalStore(workbench.subscribe, workbench.getSnapshot, workbench.getSnapshot);
  const relationSource = useSyncExternalStore(assetCatalog.relationSource?.subscribe ?? emptySubscribe,
    assetCatalog.relationSource?.getSnapshot ?? noRelations, noRelations);
  const getRelationGraph = relationSource?.graphView?.getSnapshot ?? noRelations;
  const RelationGraph = useSyncExternalStore(relationSource?.graphView?.subscribe ?? emptySubscribe, getRelationGraph, getRelationGraph);
  const session = workbenchSnapshot.session;
  const resource = session ? sessions.get(session.id) : undefined;
  const subscribe = resource?.publicModel.subscribe ?? emptySubscribe;
  const getSnapshot = resource?.publicModel.getSnapshot ?? emptySnapshot;
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const openState = useSyncExternalStore(
    listener => { resource?.openListeners.add(listener); return () => resource?.openListeners.delete(listener); },
    () => resource?.openState ?? INITIAL_OPEN_STATE,
    () => INITIAL_OPEN_STATE,
  );
  const entry = snapshot.entries.find(item => item.id === snapshot.selectedId);
  const canvasView = entry ? resource?.views.get(entry.id) : undefined;
  const axis = entry ? resource?.axes.get(entry.id) : undefined;
  const events = entry ? resource?.events.get(entry.id) : undefined;
  const current = Boolean(active && session && workbenchSnapshot.active && !workbenchSnapshot.busy
    && !snapshot.busy && !snapshot.createDraft && entry && canvasView && axis && events);
  if (!entry || !canvasView || !axis || !events || !session || !resource) {
    return <div className="timeline-canvas-empty" role="status">{t("选择或新建一条时间线以打开画布。")}</div>;
  }
  const eventTarget = openState.eventTarget?.timelineId === entry.id ? openState.eventTarget : null;
  return <TimelineCanvas t={t} canvas={canvas} contextMenus={contextMenus} assetCatalog={assetCatalog.getCatalog(session.id)}
    assetRelations={relationSource?.getNetwork(session.id) ?? null} RelationGraph={RelationGraph}
    canvasView={canvasView} active={current} title={entry.title} axis={axis} events={events}
    openToken={openState.generation ? `${session.id}:${openState.generation}` : null}
    searchEventId={eventTarget?.located === false ? eventTarget.eventId : undefined}
    highlightedEventId={eventTarget?.located ? eventTarget.eventId : undefined}
    onSearchEventHandled={located => {
      if (eventTarget?.located === false && resource.openState.eventTarget === eventTarget) {
        publishOpenState(resource, {...resource.openState, eventTarget: located ? {...eventTarget, located} : null});
      }
    }}
    onEditingChange={editing => onEditingChange(session.id, entry.id, editing)}/>;
}

function emptySubscribe() { return () => {}; }
function noRelations() { return null; }
const EMPTY_SNAPSHOT = Object.freeze({entries: Object.freeze([]), selectedId: null, createDraft: null, issues: Object.freeze([]),
  loaded: false, loading: false, creating: false, busy: true, canReorder: false, retryDisabled: true, error: null, retryLabel: "重试读取"});
function emptySnapshot() { return EMPTY_SNAPSHOT; }

function sameListSnapshot(left: TimelineListSnapshot, right: TimelineListSnapshot): boolean {
  return left.entries === right.entries && left.selectedId === right.selectedId && left.createDraft === right.createDraft
    && left.issues === right.issues && left.loaded === right.loaded && left.loading === right.loading
    && left.creating === right.creating && left.busy === right.busy && left.retryDisabled === right.retryDisabled
    && left.canReorder === right.canReorder
    && left.error === right.error && left.retryLabel === right.retryLabel;
}

function enrichEntry(entry: TimelineListEntry, eventStore: TimelineEventStore | undefined, axisStore: TimelineAxisStore | undefined,
  cache: Map<string, TimelineEntrySummary>): TimelineListEntry {
  const eventSnapshot = eventStore?.getSnapshot();
  const axisSnapshot = axisStore?.getSnapshot();
  const events = eventSnapshot?.events;
  const eventsLoaded = Boolean(eventSnapshot?.loaded);
  const settings = axisSnapshot?.settings;
  const axisLoaded = Boolean(axisSnapshot?.loaded);
  const previous = cache.get(entry.id);
  const sameInputs = previous && previous.events === events && previous.eventsLoaded === eventsLoaded
    && previous.settings === settings && previous.axisLoaded === axisLoaded;
  if (sameInputs && previous.entry === entry) return previous.result;
  let period = sameInputs ? previous.result.period : "";
  if (!sameInputs && eventsLoaded && axisLoaded && settings && events && events.length > 0) {
    let minimum = Number.POSITIVE_INFINITY;
    let maximum = Number.NEGATIVE_INFINITY;
    for (const event of events) {
      const value = timelineValueAtOffset(event.offset, settings);
      minimum = Math.min(minimum, value);
      maximum = Math.max(maximum, value);
    }
    const start = formatPeriodValue(minimum);
    const end = formatPeriodValue(maximum);
    period = minimum === maximum
      ? `${start} ${settings.unit}`
      : `${start}–${end} ${settings.unit}`;
  }
  const eventCount = events?.length ?? 0;
  const result = previous && previous.entry === entry && previous.result.eventCount === eventCount && previous.result.period === period
    ? previous.result : Object.freeze({...entry, eventCount, period});
  cache.set(entry.id, {events, eventsLoaded, settings, axisLoaded, entry, result});
  return result;
}

function formatPeriodValue(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return Object.is(value, -0) ? "0" : String(value);
}
