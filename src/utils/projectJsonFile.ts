import type {ProjectFiles} from "@lodestory/sdk/project-storage";

/** Read and save a plugin-owned JSON file through the project's shared file service. */
export function projectJsonFile<T>(files: ProjectFiles, path: string, parse: (value: unknown) => T, serialize: (value: T) => unknown) {
  const separator = path.lastIndexOf("/");
  const directory = path.slice(0, separator);
  const name = path.slice(separator + 1);
  let exists = false;

  function failure(message: string) {
    return new Error(files.getSnapshot().files.find(file => file.path === path)?.saveError ?? files.getSnapshot().error ?? message);
  }

  return {
    async load(): Promise<T | undefined> {
      const listing = await files.list(directory);
      if (!listing) throw failure("无法读取数据目录。");
      const issue = listing.issues.find(item => item.path === path || item.path === name);
      if (issue) throw new Error(issue.message);
      const entry = listing.entries.find(item => item.name === name || item.path === path);
      if (!entry) { exists = false; return undefined; }
      if (entry.kind !== "file" || entry.path !== path) throw new Error("数据路径必须是普通文件。");
      const file = await files.read(path);
      if (!file) throw failure("无法读取数据文件。");
      let value: unknown;
      try { value = JSON.parse(new TextDecoder("utf-8", {fatal: true}).decode(Uint8Array.from(file.bytes))); }
      catch { throw new Error("数据文件不是有效的 UTF-8 JSON，原文件已保留。"); }
      const parsed = parse(value);
      exists = true;
      return parsed;
    },
    async save(value: T): Promise<void> {
      const bytes = new TextEncoder().encode(`${JSON.stringify(serialize(value), null, 2)}\n`);
      const saved = exists
        ? files.write(path, bytes) && await files.save(path)
        : await files.create(path, bytes, {createParents: true, acceptIdentical: true});
      if (!saved) throw failure("无法保存数据文件。");
      exists = true;
    },
  };
}
