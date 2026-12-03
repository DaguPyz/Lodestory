import type {ProjectFiles} from "@lodestory/sdk/project-storage";
import type {FloatingCardInspection, FloatingCardScope} from "@lodestory/sdk/floating-cards";
import {projectJsonFile} from "../../utils/projectJsonFile";

export type Point = Readonly<{x: number; y: number}>;
export type FloatingCard = Readonly<{
  key: string;
  assetIds?: readonly string[];
  inspection?: FloatingCardInspection;
  position?: Point;
}>;

const empty: readonly FloatingCard[] = [];
// The existing document records remain readable by older application versions.
const format = "lodestory.plain-text-highlight-cards";
const path = ".lodestory/plain-text-editor/highlight-cards.json";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const sessionKey = (id: string) => `session:${id}`;
type Records = Map<string, readonly FloatingCard[]>;

function parse(value: unknown): Records {
  const file = value as {format?: unknown; schemaVersion?: unknown; documents?: unknown} | null;
  if (file?.format !== format || file.schemaVersion !== 1 || !file.documents
    || typeof file.documents !== "object" || Array.isArray(file.documents)) {
    throw new Error("卡片位置文件的格式或版本不受支持，原文件已保留。");
  }
  const documents: Records = new Map();
  for (const [id, cards] of Object.entries(file.documents)) {
    if (!uuid.test(id) || !Array.isArray(cards)) throw new Error("卡片位置文件包含无效的文档记录。");
    const keys = new Set<string>();
    documents.set(id, cards.map(value => {
      const {assetIds, x, y} = value ?? {};
      if (!Array.isArray(assetIds) || !assetIds.length || assetIds.some(id => typeof id !== "string" || !id)
        || !Number.isFinite(x) || !Number.isFinite(y)) throw new Error("卡片位置文件包含无效的卡片记录。");
      const key = JSON.stringify(assetIds);
      if (keys.has(key)) throw new Error("卡片位置文件包含重复卡片。");
      keys.add(key);
      return {key, assetIds, position: {x, y}};
    }));
  }
  return documents;
}

function serialize(documents: Records) {
  const records = [...documents].flatMap(([id, cards]) => {
    if (!uuid.test(id)) return [];
    const saved = cards.flatMap(({assetIds, position}) => assetIds?.length && position ? [{assetIds, ...position}] : []);
    return saved.length ? [[id, saved] as const] : [];
  });
  return {format, schemaVersion: 1, documents: Object.fromEntries(records)};
}

/** Project-session presentation state and the small, durable subset used to reopen cards. */
export function createFloatingCardStore(files?: ProjectFiles) {
  const file = files && projectJsonFile(files, path, parse, serialize);
  const documents: Records = new Map();
  const listeners = new Set<() => void>();
  const changed = new Set<string>();
  let loaded = false;
  let alive = true;
  let revision = 0;
  let savedRevision = 0;
  let deferredSave = false;
  let pending: Promise<void> | undefined;
  let error: string | null = null;

  const get = (key: string) => documents.get(key) ?? empty;
  function publish() { for (const listener of listeners) listener(); }

  function flush(load = false) {
    if (!alive || !file || !load && !loaded) return Promise.resolve();
    if (pending) return pending;
    const operation = Promise.resolve().then(async () => {
      try {
        if (!loaded) {
          const saved = await file.load();
          if (!alive) return;
          for (const [id, cards] of saved ?? []) if (!changed.has(id)) documents.set(id, cards);
          loaded = true;
        }
        while (alive && savedRevision !== revision) {
          if (files?.getSnapshot().blocked) {
            deferredSave = true;
            return;
          }
          deferredSave = false;
          const nextRevision = revision;
          await file.save(documents);
          savedRevision = nextRevision;
        }
        changed.clear();
        error = null;
      } catch (cause) {
        error = cause instanceof Error ? cause.message : "无法读写卡片位置。";
      }
    }).finally(() => { pending = undefined; if (alive) publish(); });
    pending = operation;
    return operation;
  }

  function set(key: string, cards: readonly FloatingCard[], persist: boolean) {
    if (!alive) return;
    if (cards.length) documents.set(key, cards);
    else documents.delete(key);
    if (file && persist && uuid.test(key)) {
      changed.add(key);
      revision++;
      void flush();
    }
    publish();
  }

  return {
    load: () => flush(true),
    async beforeLeave() { await pending; return !deferredSave; },
    resumeSave() { if (deferredSave && !files?.getSnapshot().blocked) void flush(); },
    getError: () => error,
    key(scope: FloatingCardScope) { return scope.persistentId ?? sessionKey(scope.id); },
    get,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    assign(scopeId: string, id: string) {
      const key = sessionKey(scopeId);
      const cards = documents.get(key);
      if (!cards) return;
      documents.delete(key);
      const opened = new Set(cards.map(card => card.key));
      set(id, [...get(id).filter(card => !opened.has(card.key)), ...cards], true);
    },
    open(documentKey: string, inspection: FloatingCardInspection) {
      const assetIds = inspection.preview.targetIds;
      const key = assetIds?.length ? JSON.stringify(assetIds) : inspection.preview.key;
      const cards = get(documentKey);
      const existing = cards.find(card => card.key === key);
      set(documentKey, [...cards.filter(card => card.key !== key), {...existing, key, assetIds, inspection}], false);
    },
    move(documentKey: string, key: string, position: Point) {
      const cards = get(documentKey);
      const card = cards.find(card => card.key === key);
      if (!card || card.position?.x === position.x && card.position.y === position.y) return;
      set(documentKey, cards.map(item => item === card ? {...card, position} : item), Boolean(card.assetIds?.length));
    },
    raise(documentKey: string, key: string) {
      const cards = get(documentKey);
      if (cards[cards.length - 1]?.key === key) return;
      const card = cards.find(card => card.key === key);
      if (card) set(documentKey, [...cards.filter(item => item !== card), card], false);
    },
    close(documentKey: string, key: string) {
      const cards = get(documentKey);
      const card = cards.find(card => card.key === key);
      if (card) set(documentKey, cards.filter(item => item !== card), Boolean(card.assetIds?.length && card.position));
    },
    dispose() { alive = false; listeners.clear(); documents.clear(); changed.clear(); },
  };
}

export type FloatingCardStore = ReturnType<typeof createFloatingCardStore>;
