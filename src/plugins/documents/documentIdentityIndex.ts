import type {ProjectFiles, ProjectPathRename} from "@lodestory/sdk/project-storage";
import {projectJsonFile} from "../../utils/projectJsonFile";

const path = ".lodestory/documents/index.json";
const format = "lodestory.document-index";
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
type Ids = Map<string, string>;
type Change = (ids: Ids) => boolean;

function parse(value: unknown): Ids {
  const file = value as {format?: unknown; schemaVersion?: unknown; documents?: unknown} | null;
  if (file?.format !== format || file.schemaVersion !== 1 || !file.documents
    || typeof file.documents !== "object" || Array.isArray(file.documents)) {
    throw new Error("文档索引的格式或版本不受支持，原文件已保留。");
  }
  const ids: Ids = new Map();
  for (const [id, name] of Object.entries(file.documents)) {
    if (!uuid.test(id) || typeof name !== "string" || !/\.txt$/i.test(name)
      || /[\\:\u0000-\u001f]/.test(name) || name.split("/").some(part => !part || part === "." || part === "..") || ids.has(name)) {
      throw new Error("文档索引包含无效或重复的记录，原文件已保留。");
    }
    ids.set(name, id);
  }
  return ids;
}

export function createDocumentIdentityIndex(files: ProjectFiles) {
  const file = projectJsonFile(files, path, parse, ids => ({format, schemaVersion: 1,
    documents: Object.fromEntries([...ids].map(([name, id]) => [id, name]))}));
  let current: Ids | undefined;
  let saved: Ids | undefined;
  let savedIds = new Set<string>();
  const queued: Change[] = [];
  const allocating = new Set<string>();
  let pending: Promise<void> | undefined;
  let deferredSave = false;
  let error: string | null = null;

  function apply(change: Change) {
    if (!current) { queued.push(change); return; }
    const next = new Map(current);
    if (change(next)) current = next;
  }

  function flush() {
    if (pending) return pending;
    if (current && current === saved && !error && !deferredSave) return Promise.resolve();
    const operation = Promise.resolve().then(async () => {
      try {
        if (!current) {
          saved = current = await file.load() ?? new Map();
          savedIds = new Set(saved.values());
          for (const change of queued.splice(0)) apply(change);
        }
        while (current !== saved) {
          if (files.getSnapshot().blocked) { deferredSave = true; return; }
          deferredSave = false;
          const next: Ids = current!;
          await file.save(next);
          saved = next;
          savedIds = new Set(next.values());
        }
        deferredSave = false;
        error = null;
      } catch (cause) {
        const detail = cause instanceof Error ? cause.message : "文档索引读写失败。";
        error = `无法保存文档 ID。${detail}重新打开文档可重试。`;
      }
    }).finally(() => { pending = undefined; });
    pending = operation;
    return operation;
  }

  return {
    get(path: string) {
      const id = current?.get(path);
      return id && savedIds.has(id) ? id : undefined;
    },
    get error() { return error; },
    get pathChangePending() {
      return deferredSave && Boolean(saved && [...saved].some(([path, id]) => current?.get(path) !== id));
    },
    resumeSave() { return deferredSave && !files.getSnapshot().blocked ? flush() : undefined; },
    clearError() { error = null; },
    ensure(path: string, created = false) {
      if (created || !allocating.has(path) && !current?.has(path)) {
        allocating.add(path);
        apply(ids => {
          allocating.delete(path);
          if (!created && ids.has(path)) return false;
          ids.set(path, crypto.randomUUID());
          return true;
        });
      }
      return flush();
    },
    rename({fromPath, toPath}: ProjectPathRename) {
      for (const path of allocating) {
        if (path === fromPath || path.startsWith(`${fromPath}/`)) allocating.delete(path);
      }
      apply(ids => {
        const moved = [...ids].filter(([path]) => path === fromPath || path.startsWith(`${fromPath}/`));
        let changed = false;
        for (const path of ids.keys()) {
          if (path === toPath || path.startsWith(`${toPath}/`)) changed = ids.delete(path) || changed;
        }
        for (const [path, id] of moved) {
          ids.delete(path);
          ids.set(toPath + path.slice(fromPath.length), id);
        }
        return changed || moved.length > 0;
      });
      return flush();
    },
    remove(path: string) {
      allocating.delete(path);
      apply(ids => ids.delete(path));
      return flush();
    },
  };
}
