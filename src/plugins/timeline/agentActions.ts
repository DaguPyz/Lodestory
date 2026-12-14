import type {PluginContext} from "@lodestory/sdk";
import {agentToolsKey, type AgentChange, type AgentTool, type AgentToolExecution} from "@lodestory/sdk/agent-tools";
import type {AssetCatalogService} from "@lodestory/sdk/asset-catalog";
import type {TimelineSessionResources} from "./timelinePlugin";
import {timelineValueAtOffset} from "./timelineAxisGeometry";
import {validateTimelineAxisSettings, type TimelineAxisSettings} from "./timelineAxisStore";
import type {TimelineEvent, TimelineEventBatch} from "./timelineEventStore";

type Session = Pick<TimelineSessionResources, "sessionId" | "snapshot" | "editing" | "model" | "axes" | "events">;
type Change = AgentChange & { commit(): Promise<unknown> };
type Query = { timelineId?: string; keyword?: string; start?: number; limit?: number };
type EventQuery = Query & {
    eventId?: string;
    fromOffset?: number;
    toOffset?: number;
    important?: boolean;
    assetId?: string
};

const id = {type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"};
const title = {type: "string", minLength: 1, maxLength: 60, pattern: "\\S"};
const summary = {type: "string", maxLength: 200};
const position = {type: "number", minimum: -1e9, maximum: 1e9};
const queryFields = {
    timelineId: id, keyword: {type: "string"}, start: {type: "integer", minimum: 0},
    limit: {type: "integer", minimum: 1, maximum: 100},
};
const color = {type: "string", pattern: "^#[0-9a-fA-F]{6}$"};
const eventFields = {
    title, summary, offset: {...position, description: "Offset from the start of the story. May be negative."},
    placement: {type: "string", enum: ["above", "below"]}, important: {type: "boolean"},
    assetIds: {
        type: "array",
        items: id,
        uniqueItems: true,
        description: "Full list of linked asset IDs. Look up IDs with queryAssets."
    },
    color,
};

function object(properties: Record<string, unknown>, required: string[] = [], minProperties = required.length) {
    return {type: "object", properties, required, minProperties, additionalProperties: false};
}

function page<T>(items: T[], {start = 0, limit = 50}: Query) {
    const end = start + limit;
    return {items: items.slice(start, end), total: items.length, nextStart: end < items.length ? end : null};
}

function matches(item: { title: string; summary: string }, keyword = "") {
    const text = keyword.trim().toLowerCase();
    return !text || item.title.toLowerCase().includes(text) || item.summary.toLowerCase().includes(text);
}

function queryTimelines(session: Session, args: Query) {
    const {entries, selectedId, issues, error} = session.snapshot;
    const result = page(entries.filter(entry => (!args.timelineId || entry.id === args.timelineId) && matches(entry, args.keyword)), args);
    const timelines = result.items.map(({id, title, summary, eventCount, period, saveError}) => {
        const axis = session.axes.get(id)?.getSnapshot();
        const events = session.events.get(id)?.getSnapshot();
        const ready = axis?.loaded && events?.loaded && !axis.blocked && !events.blocked;
        return {
            id, title, summary, eventCount: ready ? eventCount : null, period: ready ? period : null,
            axis: axis?.loaded && !axis.blocked ? axis.settings : null,
            error: saveError ?? axis?.error ?? events?.error ?? (ready ? null : "时间线数据尚未就绪。")
        };
    });
    return {timelines, total: result.total, nextStart: result.nextStart, selectedId, issues, error};
}

function queryEvents(session: Session, args: EventQuery) {
    const {fromOffset = -Infinity, toOffset = Infinity, assetId, important, eventId, timelineId, keyword} = args;
    if (fromOffset > toOffset) throw new Error("起始位置不能晚于结束位置。");
    const list = session.snapshot.entries.filter(entry => !timelineId || entry.id === timelineId);
    if (timelineId && !list.length) throw new Error("未找到该时间线，请重新查询。");
    const found: { timelineId: string; event: TimelineEvent; axis: TimelineAxisSettings }[] = [];
    const issues = session.snapshot.issues.map(issue => issue.message);
    if (session.snapshot.error) issues.push(session.snapshot.error);
    for (const entry of list) {
        const events = session.events.get(entry.id)?.getSnapshot();
        const axis = session.axes.get(entry.id)?.getSnapshot();
        const problem = entry.saveError ?? events?.error ?? axis?.error;
        if (problem || !events?.loaded || !axis?.loaded || events.blocked || axis.blocked) {
            issues.push(entry.title + "：" + (problem ?? "时间线数据尚未就绪。"));
            continue;
        }
        for (const event of events.events) {
            if (eventId && event.id !== eventId || event.offset < fromOffset || event.offset > toOffset
                || important !== undefined && important !== event.important || assetId && !event.assetIds.includes(assetId)
                || !matches(event, keyword)) continue;
            found.push({timelineId: entry.id, event, axis: axis.settings});
        }
    }
    found.sort((a, b) => a.event.offset - b.event.offset);
    const result = page(found, args);
    const events = result.items.map(({timelineId, event, axis}) => ({
        timelineId, ...event, value: timelineValueAtOffset(event.offset, axis), unit: axis.unit,
    }));
    return {events, total: result.total, nextStart: result.nextStart, issues};
}

function writable(session: Session) {
    if (session.snapshot.busy || session.snapshot.createDraft || session.editing.size) {
        throw new Error("正在编辑或保存时间线，请完成后再操作。");
    }
}

function target(session: Session, timelineId: string) {
    const entry = session.snapshot.entries.find(item => item.id === timelineId);
    const axis = session.axes.get(timelineId);
    const events = session.events.get(timelineId);
    if (!entry || !axis || !events) throw new Error("时间线已不可用，请重新查询。");
    const axisState = axis.getSnapshot();
    const eventState = events.getSnapshot();
    if (entry.saveState !== "saved" || [axisState, eventState].some(state =>
        !state.loaded || state.loading || state.blocked || state.saving || state.dirty || state.error)) {
        throw new Error("时间线尚未就绪或存在未保存的修改，请检查后重试。");
    }
    return {entry, axis, events, axisState, eventState};
}

function axisText(settings: TimelineAxisSettings) {
    return "故事起点 " + settings.origin + "，刻度间隔 " + settings.step + "，单位 " + settings.unit;
}

function eventText(event: TimelineEvent, axis: TimelineAxisSettings, names: Map<string, string>) {
    const value = timelineValueAtOffset(event.offset, axis);
    return [
        "「" + event.title + "」 " + value + " " + axis.unit + "（距故事起点 " + event.offset + "）",
        [event.placement === "above" ? "轴线上方" : "轴线下方", event.important ? "关键事件" : "普通事件", event.color ?? "默认色"].join(" · "),
        event.summary && "说明：" + event.summary,
        event.assetIds.length && "关联：" + event.assetIds.map(id => names.get(id) ?? "不可用 · " + id).join("、"),
    ].filter(Boolean).join("\n");
}

function eventChange(session: Session, timelineId: string, batch: TimelineEventBatch, catalog: AssetCatalogService): Change {
    const {entry, axisState, events} = target(session, timelineId);
    const prepared = events.prepareBatch(batch);
    const assetIds = new Set<string>();
    const added = new Set<string>();
    for (const {before, after} of prepared.changes) {
        for (const id of before?.assetIds ?? []) assetIds.add(id);
        for (const id of after?.assetIds ?? []) {
            assetIds.add(id);
            if (!before?.assetIds.includes(id)) added.add(id);
        }
    }

    function linkedNames() {
        const result = new Map<string, string>();
        if (!assetIds.size) return result;
        const current = catalog.getCatalog(session.sessionId)?.getSnapshot();
        if (current?.loaded && !current.loading && !current.blocked && !current.error) {
            for (const asset of current.assets) if (assetIds.has(asset.id)) result.set(asset.id, asset.name);
        }
        for (const id of added) if (!result.has(id)) throw new Error("关联资产不可用，请重新查询资产。");
        return result;
    }

    const names = linkedNames();
    const describe = (event: TimelineEvent) => eventText(event, axisState.settings, names);
    const action = {create: "新增", update: "修改", delete: "删除"}[batch.kind];
    const content = prepared.changes.map(({before, after}, index) => {
        const text = before && after ? "原事件：" + describe(before) + "\n修改为：" + describe(after) : describe((before ?? after)!);
        return index + 1 + ". " + text;
    }).join("\n\n");
    return {
        target: "「" + entry.title + "」" + action + " " + prepared.changes.length + " 个事件", content,
        async commit() {
            const current = linkedNames();
            for (const id of assetIds) if (current.get(id) !== names.get(id)) throw new Error("关联资产已变化，请重新确认。");
            if (!await prepared.save()) throw new Error(events.getSnapshot().error ?? "事件保存失败，请检查时间线。");
            return {timelineId, eventIds: prepared.changes.map(({before, after}) => (before ?? after)!.id)};
        },
    };
}

export function registerTimelineTools(context: PluginContext, activeSession: (id: string) => Session | undefined,
                                      catalog: AssetCatalogService, remove: (() => Promise<void>)[]) {
    const tools = context.get(agentToolsKey);

    function register(tool: AgentTool) {
        remove.push(context.track(tools.registerTool({
            ...tool, isAvailable({projectSessionId}) {
                const session = activeSession(projectSessionId);
                return !!session?.snapshot.loaded && !session.snapshot.loading;
            }
        })));
    }

    function sessionFor(execution: AgentToolExecution) {
        const session = activeSession(execution.projectSessionId);
        if (!session || execution.signal.aborted) throw new Error("作品会话已不可用。");
        return session;
    }

    // The registry validates the schema before preview and supplies the same execution object after approval.
    function mutation<T>(name: string, description: string, parameters: Record<string, unknown>,
                         prepare: (session: Session, args: T) => Change) {
        const pending = new WeakMap<AgentToolExecution, Change["commit"]>();
        register({
            name, description, parameters, modifiesProject: true,
            preview(args, execution) {
                const session = sessionFor(execution);
                writable(session);
                const timelineId = args.timelineId as string | undefined;
                const original = timelineId ? target(session, timelineId) : undefined;
                const entries = session.snapshot.entries;
                const change = prepare(session, args as T);
                pending.set(execution, () => {
                    const current = sessionFor(execution);
                    writable(current);
                    const latest = timelineId ? target(current, timelineId) : undefined;
                    if (current !== session || (original
                        ? original.entry !== latest?.entry || original.axisState !== latest.axisState || original.eventState !== latest.eventState
                        : entries !== current.snapshot.entries)) {
                        throw new Error("确认期间时间线已变化，请重新查询并确认。");
                    }
                    return change.commit();
                });
                return {target: change.target, content: change.content};
            },
            async execute(_, execution) {
                const commit = pending.get(execution);
                pending.delete(execution);
                if (!commit) throw new Error("本次操作没有对应的预览。");
                return commit();
            },
        });
    }

    register({
        name: "queryTimelines",
        description: "Find timelines in the current project by ID or by keyword in the title or summary. "
            + "Returns axis settings, event counts, and time ranges. Pass nextStart as start for the next page.",
        parameters: object(queryFields),
        async execute(args, execution) {
            return queryTimelines(sessionFor(execution), args);
        },
    });
    register({
        name: "queryTimelineEvents",
        description: "Find events in the current project by timeline, event ID, keyword in the title or summary, linked asset, or importance. "
            + "fromOffset and toOffset are inclusive bounds relative to the start of the story. Results are sorted by offset. "
            + "The value field shows the position on the axis. Pass nextStart as start for the next page.",
        parameters: object({
            ...queryFields,
            eventId: id,
            assetId: id,
            important: {type: "boolean"},
            fromOffset: position,
            toOffset: position
        }),
        async execute(args, execution) {
            return queryEvents(sessionFor(execution), args);
        },
    });

    mutation<{
        title: string;
        summary?: string
    }>("createTimeline", "Create a timeline with a title and an optional story summary. Returns timelineId.",
        object({title, summary}, ["title"]), (session, args) => {
            const title = args.title.trim();
            const summary = args.summary?.trim() ?? "";
            return {
                target: "新建时间线「" + title + "」", content: "故事梗概：" + (summary || "无"),
                async commit() {
                    const timelineId = await session.model.createEntry(title, summary);
                    if (!timelineId) throw new Error(session.snapshot.error ?? "创建时间线失败。");
                    // Wait for the normal initialization so the next tool can add events immediately.
                    const stores = [session.axes.get(timelineId), session.events.get(timelineId)];
                    await Promise.all(stores.map(store => store?.getSnapshot().loading ? store.load() : undefined));
                    return {timelineId, title};
                },
            };
        });

    mutation<{
        timelineId: string;
        title?: string;
        summary?: string
    }>("updateTimeline", "Update a timeline's title or story summary by ID. Omitted fields stay unchanged.",
        object({timelineId: id, title, summary}, ["timelineId"], 2), (session, args) => {
            const {entry} = target(session, args.timelineId);
            const title = args.title?.trim() ?? entry.title;
            const summary = args.summary ?? entry.summary;
            return {
                target: "修改时间线「" + entry.title + "」",
                content: "原名称：" + entry.title + "\n原梗概：" + entry.summary + "\n\n新名称：" + title + "\n新梗概：" + summary,
                async commit() {
                    if (!await session.model.updateEntry(entry.id, title, summary)) throw new Error(session.snapshot.error ?? "修改时间线失败。");
                    return {timelineId: entry.id, title, summary};
                },
            };
        });

    mutation<{
        timelineId: string
    }>("deleteTimeline", "Use only when the author explicitly requests deletion of an entire timeline. "
        + "Removes it from the project list by ID and keeps the event and axis settings files.",
        object({timelineId: id}, ["timelineId"]), (session, {timelineId}) => {
            const {entry} = target(session, timelineId);
            return {
                target: "删除时间线「" + entry.title + "」",
                content: "故事梗概：" + (entry.summary || "无") + "\n这条时间线及其 " + entry.eventCount + " 个事件将从作品中移除。保留事件和时间轴设置文件。",
                async commit() {
                    if (!await session.model.remove(timelineId)) throw new Error(session.snapshot.error ?? "删除时间线失败。");
                    return {timelineId, removed: true};
                },
            };
        });

    mutation<{ timelineId: string } & Partial<TimelineAxisSettings>>("updateTimelineAxis",
        "Update the story start (origin), tick interval (step), or axis unit (unit). Event offsets stay unchanged. Units are not converted automatically.",
        object({
            timelineId: id, origin: position, step: {type: "number", minimum: 1e-6, maximum: 1e9},
            unit: {type: "string", minLength: 1, maxLength: 20}
        }, ["timelineId"], 2),
        (session, {timelineId, ...patch}) => {
            const {entry, axis, axisState} = target(session, timelineId);
            const {settings, error} = validateTimelineAxisSettings({...axisState.settings, ...patch});
            if (!settings) throw new Error(error ?? "时间轴设置无效。");
            return {
                target: "修改「" + entry.title + "」的时间轴",
                content: "原设置：" + axisText(axisState.settings) + "\n修改为：" + axisText(settings)
                    + "\n" + entry.eventCount + " 个事件距故事起点的数值不变，不换算单位。",
                async commit() {
                    if (!await axis.update(settings)) throw new Error(axis.getSnapshot().error ?? "时间轴设置保存失败。");
                    return {timelineId, axis: settings};
                },
            };
        });

    type NewEvent = Pick<TimelineEvent, "title" | "offset"> & Partial<Omit<TimelineEvent, "id">>;
    mutation<{
        timelineId: string;
        events: NewEvent[]
    }>("createTimelineEvents", "Add events to one timeline. Pass an array even for one event. Each offset is relative to the start of the story. "
        + "Events default to placement above the axis, important=false, and no linked assets.",
        object({
            timelineId: id,
            events: {type: "array", minItems: 1, items: object(eventFields, ["title", "offset"])}
        }, ["timelineId", "events"]),
        (session, {timelineId, events}) => eventChange(session, timelineId, {
            kind: "create",
            events: events.map(event => ({summary: "", placement: "above", important: false, assetIds: [], ...event})),
        }, catalog));

    type Updates = Extract<TimelineEventBatch, { kind: "update" }>["events"];
    mutation<{
        timelineId: string;
        events: Updates
    }>("updateTimelineEvents", "Update events by ID in one timeline. Omitted fields stay unchanged. Set color to null to clear it or assetIds to [] to remove all links.",
        object({
            timelineId: id, events: {
                type: "array", minItems: 1, items: object({
                    ...eventFields, id, color: {...color, type: ["string", "null"]},
                }, ["id"], 2)
            }
        }, ["timelineId", "events"]),
        (session, {timelineId, events}) => eventChange(session, timelineId, {kind: "update", events}, catalog));

    mutation<{
        timelineId: string;
        eventIds: string[]
    }>("deleteTimelineEvents", "Delete one or more events from one timeline using an array of event IDs. Linked assets are preserved.",
        object({
            timelineId: id,
            eventIds: {type: "array", items: id, uniqueItems: true, minItems: 1}
        }, ["timelineId", "eventIds"]),
        (session, {timelineId, eventIds}) => eventChange(session, timelineId, {
            kind: "delete",
            ids: eventIds
        }, catalog));
}
