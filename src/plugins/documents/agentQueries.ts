import type {ProjectDocumentEntry} from "@lodestory/sdk/documents";
import type {createDocumentWorkspace} from "./createDocumentWorkspace";

export type Workspace = ReturnType<typeof createDocumentWorkspace>;
export type ReadRequest = {
  path?: string; chapter?: string; selection?: boolean; start?: number; end?: number; find?: string;
};
export type Manuscript = {path: string; content: string; openId?: string; revision: string};

const pageSize = 1500;
const manuscriptPath = (path: string) => /\.txt$/i.test(path) && !/[\\:\u0000-\u001f]/.test(path)
  && path.split("/").every(part => part && !part.startsWith("."));

export function resolvePath(workspace: Workspace, {path, chapter}: ReadRequest, catalog: () => readonly ProjectDocumentEntry[]) {
  const {activeId, documents} = workspace.service.getSnapshot();
  if (path && chapter) throw new Error("请只指定文稿路径或章节名。");
  if (!path && !chapter) {
    path = documents.find(d => d.id === activeId)?.path;
    if (!path) throw new Error("当前没有打开的文稿，请指定章节名或文稿路径。");
  }
  if (path && !manuscriptPath(path)) throw new Error("只能访问当前作品内的 TXT 文稿。");
  if (path && documents.some(d => d.path === path)) return path;
  const matches = new Set<string>();
  function collect(entries: readonly ProjectDocumentEntry[]) {
    for (const entry of entries) {
      if (entry.children) collect(entry.children);
      else if (manuscriptPath(entry.path) && (chapter ? entry.name.includes(chapter) : entry.path === path)) matches.add(entry.path);
    }
  }
  collect(catalog());
  if (chapter) for (const doc of documents) {
    if (manuscriptPath(doc.path) && doc.fileName.includes(chapter)) matches.add(doc.path);
  }
  if (!matches.size) throw new Error("作品目录中未找到指定文稿，请核对章节名或路径。");
  if (matches.size > 1) throw new Error("匹配到多篇文稿，请指定完整相对路径：" + [...matches].slice(0, 10).join("、"));
  return [...matches][0];
}

export async function readManuscript(workspace: Workspace, path: string, signal: AbortSignal): Promise<Manuscript> {
  let document = workspace.liveDocument(path);
  let transient: string | null = null;
  if (!document) {
    transient = await workspace.service.readSearchText(path, signal);
    document = workspace.liveDocument(path);
  }
  const content = document?.content ?? transient;
  if (signal.aborted || content === null) throw new Error("文稿读取失败或已取消。");
  // Bind offsets to this path and the entire draft, including text outside the requested page.
  const bytes = new TextEncoder().encode(path + "\0" + content);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  const revision = Array.from(new Uint8Array(digest, 0, 12), n => n.toString(16).padStart(2, "0")).join("");
  return {path, openId: document?.openId, content, revision};
}

export function splitsCharacter(content: string, offset: number) {
  return offset > 0 && offset < content.length && (content[offset - 1] === "\r" && content[offset] === "\n"
    || /[\uD800-\uDBFF]/.test(content[offset - 1]) && /[\uDC00-\uDFFF]/.test(content[offset]));
}

export function checkRange(content: string, start: number, end: number) {
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)
    || start < (content.startsWith("\uFEFF") ? 1 : 0) || end < start || end > content.length
    || splitsCharacter(content, start) || splitsCharacter(content, end)) {
    throw new Error("正文范围无效，请使用 readDocument 返回的位置，保留文件头、完整字符和换行。");
  }
}

export function locate(content: string, original: string, start = 0, end = content.length) {
  const index = content.indexOf(original, start);
  if (index < 0 || index + original.length > end) throw new Error("未找到一致的原文，请重新读取文稿。");
  const second = content.indexOf(original, index + 1);
  if (second !== -1 && second + original.length <= end) {
    throw new Error("原文出现多次（起点 " + index + "、" + second + " 等），请核对上下文并指定位置。");
  }
  return index;
}

export function readPage(workspace: Workspace, source: Manuscript, request: ReadRequest) {
  const {path, revision, content} = source;
  let start = request.start ?? (content.startsWith("\uFEFF") ? 1 : 0);
  let end = request.end ?? content.length;
  if (request.selection) {
    if (request.start !== undefined || request.end !== undefined || request.find) throw new Error("读取选区时不能同时指定范围或查找原文。");
    const document = workspace.liveDocument(path);
    const range = document && document.openId === source.openId && document.content === content
      ? workspace.editorFor(document)?.getSelection() : undefined;
    if (!range || range.start === range.end) throw new Error("当前文稿中没有可读取的选区。");
    ({start, end} = range);
  }
  checkRange(content, start, end);
  if (request.find) {
    start = locate(content, request.find, start, end);
    end = start + request.find.length;
    checkRange(content, start, end);
  }
  const rangeEnd = end;
  end = Math.min(rangeEnd, start + pageSize);
  if (splitsCharacter(content, end)) end--;
  return {path, revision, start, end, rangeEnd, total: content.length, nextStart: end < rangeEnd ? end : null,
    text: content.slice(start, end)};
}
