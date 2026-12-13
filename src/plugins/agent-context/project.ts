import type {AgentProject, AgentSession, AgentSnapshot, AgentSummary, AgentTurn} from "@lodestory/sdk/agent-context";
import type {ProjectFiles} from "@lodestory/sdk/project-storage";

const root = ".lodestory/agent";
const index = root + "/index.json";
const memory = root + "/memory.json";
const directory = (id: string) => root + "/sessions/" + id;
const meta = (id: string) => directory(id) + "/metadata.json";
const summary = (id: string) => directory(id) + "/summary.json";
const record = (id: string, n: number) => directory(id) + "/turns/" + String(n).padStart(3, "0") + ".json";
const safeId = (id: unknown): id is string => typeof id === "string" && /^[a-zA-Z0-9_-]{1,80}$/.test(id);
const page = 12;

function validSession(value: AgentSession) {
    return value && safeId(value.id) && typeof value.title === "string" && Number.isSafeInteger(value.count)
        && value.count >= 0 && Number.isFinite(value.updated);
}

export async function openAgentProject(projectSessionId: string, files: ProjectFiles) {
    let state: AgentSnapshot = {sessions: [], selected: null, memory: [], turns: [], error: null};
    const subscribers = new Set<() => void>();
    const stops = new Set<(id: string) => Promise<void>>();
    const running = new Map<string, string>();
    const deleting = new Set<string>();
    const removals = new Map<string, Promise<void>>();
    const pending = new Map<string, object>();
    const cache = new Map<string, AgentTurn>();
    const summaries = new Map<string, AgentSummary | null>();
    let live = true;
    let restored = false;
    let writing = Promise.resolve();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let selection = 0;

    function publish(changes: Partial<AgentSnapshot>) {
        if (!live) return;
        state = {...state, ...changes};
        for (const listener of subscribers) listener();
    }

    function editable() {
        if (!restored || !live || files.getSnapshot().blocked) throw new Error("作品正在切换或会话尚未恢复。");
    }

    function session(id: string) {
        const item = state.sessions.find(s => s.id === id);
        if (!live || !item || deleting.has(id)) throw new Error("会话已失效。");
        return item;
    }

    function dirtyIndex() {
        pending.set(index, {sessions: state.sessions, selected: state.selected});
    }

    function put(item: AgentSession) {
        pending.set(meta(item.id), item);
        publish({sessions: [item, ...state.sessions.filter(s => s.id !== item.id)].sort((a, b) => b.updated - a.updated)});
        dirtyIndex();
    }

    function failure() {
        return new Error(files.getSnapshot().error || "会话保存失败，请重试。");
    }

    async function list(path: string) {
        const listing = await files.list(path);
        if (!listing || listing.issues.length) throw new Error("无法读取会话目录。");
        return listing.entries;
    }

    async function read<T>(path: string): Promise<T> {
        const file = await files.read(path, {preferByteView: true});
        if (!file) throw new Error("无法读取会话记录。");
        return JSON.parse(new TextDecoder().decode(Uint8Array.from(file.bytes)));
    }

    async function flush() {
        clearTimeout(timer);
        timer = undefined;
        const task = writing.then(async () => {
            while (live && pending.size) {
                const [path, value] = pending.entries().next().value!;
                const data = new TextEncoder().encode(JSON.stringify(value));
                const snapshot = files.getSnapshot();
                const current = snapshot.files.find(f => f.path === path);
                if (current) {
                    if (snapshot.blocked) {
                        if (!await files.save(path, {expected: current, data})) throw failure();
                    } else if (!files.write(path, data, {preferByteView: true}) || !await files.save(path)) throw failure();
                } else if (!await files.create(path, data, {
                    createParents: true,
                    acceptIdentical: true,
                    preferByteView: true
                })) {
                    throw failure();
                }
                if (pending.get(path) === value) pending.delete(path);
            }
            if (state.error && restored && !deleting.size) publish({error: null});
        });
        writing = task.catch(error => publish({error: error.message}));
        await task;
    }

    function schedule(immediate: boolean) {
        const save = () => {
            void flush().catch(() => {
            });
        };
        if (immediate) save();
        else timer ??= setTimeout(save, 350);
    }

    async function load(id: string, from: number, to: number) {
        const turns: AgentTurn[] = [];
        for (let n = from; n <= to; n++) {
            const path = record(id, n);
            let turn = cache.get(path);
            if (!turn) {
                turn = await read<AgentTurn>(path);
                session(id);
                if (!turn || turn.sessionId !== id || turn.sequence !== n || !safeId(turn.id) || !Array.isArray(turn.messages)
                    || !Array.isArray(turn.references) || typeof turn.input !== "string" || !turn.model
                    || !["running", "completed", "failed", "cancelled", "interrupted"].includes(turn.status)
                    || turn.references.some(ref => !ref || typeof ref.text !== "string" || typeof ref.title !== "string")
                    || turn.messages.some(m => !m || (m.type === "text" ? typeof m.text !== "string"
                        : m.type !== "tool" || typeof m.name !== "string" || typeof m.callId !== "string"))) throw new Error("会话记录损坏。");
                if (turn.status === "running") {
                    turn = {...turn, status: "interrupted"};
                    pending.set(path, turn);
                }
                cache.set(path, turn);
            }
            turns.push(turn);
        }
        return turns;
    }

    async function loadSummary(item: AgentSession) {
        if (summaries.has(item.id)) return summaries.get(item.id) ?? null;
        let valid: AgentSummary | null = null;
        if ((await list(directory(item.id))).some(e => e.name === "summary.json" && e.kind === "file")) {
            try {
                const value = await read<AgentSummary>(summary(item.id));
                if (value && Number.isSafeInteger(value.through) && value.through >= 0 && value.through <= item.count
                    && typeof value.text === "string" && value.text.trim()
                    && (value.afterCallId === undefined ? value.through > 0
                        : typeof value.afterCallId === "string" && value.afterCallId.trim() && value.through < item.count)) {
                    valid = value;
                }
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
            }
        }
        session(item.id);
        summaries.set(item.id, valid);
        return valid;
    }

    async function select(id: string, save = true) {
        const version = ++selection;
        let item = session(id);
        // A crash may leave the accepted turn on disk just before metadata was saved.
        if (!running.has(id) && !summaries.has(id)) {
            const names = new Set((await list(directory(id) + "/turns")).filter(e => e.kind === "file").map(e => e.name));
            item = session(id);
            let count = item.count;
            while (names.has(String(count + 1).padStart(3, "0") + ".json")) count++;
            if (count > item.count) {
                item = {...item, count};
                put(item);
            }
        }
        await loadSummary(item);
        const turns = await load(id, Math.max(1, item.count - page + 1), item.count);
        if (version !== selection || !live || deleting.has(id)) return;
        if (session(id).count !== item.count) return select(id, save);
        publish({selected: id, turns: turns.map(t => cache.get(record(id, t.sequence))!)});
        if (save) {
            dirtyIndex();
            await flush();
        }
    }

    async function clean(id: string) {
        for (const entry of await list(directory(id) + "/turns")) {
            if (entry.kind === "file" && /^\d+\.json$/.test(entry.name)) {
                if (!await files.delete(directory(id) + "/turns/" + entry.name)) throw failure();
            }
        }
        if ((await list(directory(id))).some(e => e.name === "summary.json") && !await files.delete(summary(id))) throw failure();
        summaries.delete(id);
        for (const path of cache.keys()) if (path.startsWith(directory(id) + "/")) cache.delete(path);
        dirtyIndex();
        await flush();
        if (!await files.delete(meta(id))) throw failure();
        deleting.delete(id);
        if (!deleting.size) publish({error: null});
    }

    async function restore() {
        const entries = await list(root);
        const has = (name: string) => entries.some(e => e.name === name && e.kind === "file");
        if (has("memory.json")) {
            const value = await read<string[]>(memory);
            if (!Array.isArray(value) || !value.every(s => typeof s === "string")) throw new Error("作品记忆损坏。");
            publish({memory: value});
        }
        let saved: Pick<AgentSnapshot, "sessions" | "selected"> | undefined;
        if (has("index.json")) {
            try {
                saved = await read(index);
            } catch (error) {
                if (!(error instanceof SyntaxError)) throw error;
            }
        }
        const sessions: AgentSession[] = [];
        if (entries.some(e => e.name === "sessions")) {
            const directories = await list(root + "/sessions");
            for (const entry of directories) {
                if (entry.kind !== "directory" || !safeId(entry.name)) continue;
                const id = entry.name;
                if (!(await list(directory(id))).some(e => e.name === "metadata.json" && e.kind === "file")) continue;
                const item = await read<AgentSession>(meta(id));
                if (!validSession(item) || item.id !== id) continue;
                if (item.deleting) {
                    deleting.add(id);
                    continue;
                }
                sessions.push(item);
            }
        }
        sessions.sort((a, b) => b.updated - a.updated);
        publish({sessions});
        if (sessions.length) {
            await select(sessions.find(s => s.id === saved?.selected)?.id ?? sessions[0].id, false);
        }
        if ((sessions.length || has("index.json")) && (saved?.selected !== state.selected || JSON.stringify(saved?.sessions) !== JSON.stringify(state.sessions))) dirtyIndex();
    }

    const service: AgentProject = {
        projectSessionId, getSnapshot: () => state,
        subscribe(fn) {
            subscribers.add(fn);
            return () => subscribers.delete(fn);
        },
        onStop(stop) {
            stops.add(stop);
            return () => stops.delete(stop);
        },
        async create(model) {
            editable();
            const id = crypto.randomUUID();
            selection++;
            const now = Date.now();
            summaries.set(id, null);
            publish({selected: id, turns: []});
            put({id, title: "新会话", count: 0, model, created: now, updated: now});
            await flush();
            return id;
        },
        async select(id) {
            editable();
            await select(id);
        },
        async update(id, changes) {
            editable();
            const item = session(id);
            put({
                ...item,
                title: changes.title ?? item.title,
                model: changes.model === undefined ? item.model : changes.model,
                updated: Date.now()
            });
            await flush();
        },
        async setMemory(value) {
            editable();
            publish({memory: [...value]});
            pending.set(memory, state.memory);
            await flush();
        },
        async loadEarlier() {
            const id = state.selected;
            const first = state.turns[0]?.sequence ?? 1;
            if (!id || first <= 1) return;
            const earlier = await load(id, Math.max(1, first - page), first - 1);
            if (id === state.selected && state.turns[0]?.sequence === first) publish({turns: [...earlier, ...state.turns]});
        },
        async history(id) {
            const item = session(id);
            const saved = await loadSummary(item);
            const turns = await load(id, (saved?.through ?? 0) + 1, item.count);
            session(id);
            if (saved?.afterCallId) {
                const first = turns[0];
                const end = first?.messages.findIndex(m => m.type === "tool" && m.callId === saved.afterCallId && m.result);
                if (end === undefined || end < 0) {
                    // A partial checkpoint must refer to an actual, finished tool.
                    // If its turn was not saved before a crash, rebuild from originals.
                    summaries.set(id, null);
                    const originals = await load(id, 1, item.count);
                    session(id);
                    return {summary: null, turns: originals.filter(t => t.status !== "running")};
                }
                // Keep the author's request, the uncompressed tail and all UI records.
                turns[0] = {...first, messages: first.messages.slice(end + 1)};
            }
            return {summary: saved, turns: turns.filter(t => t.status !== "running")};
        },
        async begin(turn) {
            editable();
            const item = session(turn.sessionId);
            if (running.has(item.id) || turn.sequence !== item.count + 1) throw new Error("会话已有新回合。");
            running.set(item.id, turn.id);
            const path = record(item.id, turn.sequence);
            cache.set(path, turn);
            pending.set(path, turn);
            if (state.selected === item.id) publish({turns: [...state.turns, turn]});
            put({
                ...item, count: turn.sequence, title: item.count === 0 && item.title === "新会话"
                    ? Array.from(turn.input).slice(0, 24).join("") : item.title, updated: Date.now()
            });
            await flush();
        },
        record(turn, immediate) {
            const {sessionId: id, sequence} = turn;
            const path = record(id, sequence);
            if (!live || running.get(id) !== turn.id || cache.get(path)?.id !== turn.id) return;
            pending.set(path, turn);
            cache.set(path, turn);
            if (state.selected === id) publish({turns: state.turns.map(t => t.id === turn.id ? turn : t)});
            if (turn.status !== "running") {
                running.delete(id);
                if (!deleting.has(id)) put({...session(id), updated: Date.now()});
            }
            schedule(immediate);
        },
        summarize(id, turnId, value) {
            if (!live || running.get(id) !== turnId || deleting.has(id)) return;
            const count = session(id).count;
            if (value.through >= count || !value.text.trim() || value.through < 0
                || !Number.isSafeInteger(value.through)) return;
            summaries.set(id, value);
            pending.set(summary(id), value);
            schedule(true);
        },
        remove(id) {
            const running = removals.get(id);
            if (running) return running;
            const task = removeSession(id).finally(() => removals.delete(id));
            removals.set(id, task);
            return task;
        },
        async flush() {
            if (!restored) await recover();
            await flush();
            for (const id of deleting) await service.remove(id);
        },
    };

    async function removeSession(id: string) {
        editable();
        const item = state.sessions.find(s => s.id === id);
        if (!item && !deleting.has(id)) return;
        deleting.add(id);
        try {
            if (item) {
                await Promise.all([...stops].map(stop => stop(id)));
                await flush();
                pending.set(meta(id), {...item, deleting: true});
                await flush();
                const sessions = state.sessions.filter(s => s.id !== id);
                const selected = state.selected === id;
                if (selected) selection++;
                publish({sessions, ...(selected && {selected: null, turns: []})});
            }
            await clean(id);
            if (!state.selected && state.sessions.length) await select(state.sessions[0].id);
        } catch (error) {
            publish({error: "会话删除未完成，请重试。"});
            throw error;
        }
    }

    async function recover() {
        try {
            await restore();
            restored = true;
            publish({error: null});
        } catch (error) {
            // A damaged Agent file must not prevent the author from opening the manuscript.
            publish({error: "AI 会话读取失败，已保留原文件。请检查作品中的会话记录。"});
            throw error;
        }
    }

    await recover().catch(() => {
    });
    return {
        service,
        async ready() {
            if (restored && (pending.size || deleting.size)) await service.flush();
        },
        async stop() {
            if (!restored) return;
            await Promise.allSettled(removals.values());
            for (const item of state.sessions) await Promise.all([...stops].map(stop => stop(item.id)));
            await flush();
        },
        dispose() {
            live = false;
            clearTimeout(timer);
            subscribers.clear();
            stops.clear();
        },
    };
}
