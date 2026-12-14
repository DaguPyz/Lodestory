import type {AgentChange} from "@lodestory/sdk/agent-tools";
import {checkRange, locate, splitsCharacter, type Manuscript, type Workspace} from "./agentQueries";

export type EditRequest = {path: string; revision: string; start?: number; original?: string; text?: string};
type Action = "insert" | "replace" | "delete";
const labels = {insert: "插入正文", replace: "替换正文", delete: "删除正文"};
const changed = "文稿已变化，请重新读取原文并确认修改。";

export function prepareEdit(source: Manuscript, action: Action, request: EditRequest) {
  const {content, path} = source;
  if (request.revision !== source.revision) throw new Error(changed);
  const original = request.original ?? "";
  const start = request.start ?? locate(content, original);
  const end = start + original.length;
  checkRange(content, start, end);
  if (content.slice(start, end) !== original) throw new Error("指定位置与原文不符，请重新读取文稿。");
  const separator = content.match(/\r\n|\r|\n/)?.[0] ?? "\n";
  const text = (request.text ?? "").replace(/\r\n|\r|\n/g, separator);
  if (/[\uD800-\uDFFF]/u.test(text) || text.includes("\0")) throw new Error("新正文含有无效字符。");
  if (text === original) throw new Error("正文没有变化。");

  const left = Math.max(0, start - 40), right = end + 40;
  const before = content.slice(splitsCharacter(content, left) ? left - 1 : left, start);
  const after = content.slice(end, splitsCharacter(content, right) ? right + 1 : right);
  const line = (content.slice(0, start).match(/\r\n|\r|\n/g)?.length ?? 0) + 1;
  const preview: AgentChange = {
    target: labels[action] + " · " + path + " · 第 " + line + " 行",
    content: "修改前\n" + before + "【" + original + "】" + after + "\n\n修改后\n" + before + "【" + text + "】" + after,
  };
  return {preview, edit: {content, start, end, text}};
}

export async function commitEdit(workspace: Workspace, source: Manuscript, edit: ReturnType<typeof prepareEdit>["edit"],
  signal: AbortSignal) {
  const {path, openId, content} = source;
  const {service} = workspace;
  const current = workspace.liveDocument(path);
  if (signal.aborted || (openId !== undefined && current?.openId !== openId) || (current && current.content !== content)) {
    throw new Error(changed);
  }
  if (!current || !workspace.editorFor(current)) {
    if (!await service.open(path)) throw new Error(service.getSnapshot().error ?? "无法打开文稿。");
  }
  const document = workspace.liveDocument(path);
  if (!document || document.content !== content || (openId !== undefined && document.openId !== openId)) throw new Error(changed);
  const editor = await workspace.waitForEditor(document, signal);
  // Flush once more after lazy mounting. No asynchronous gap between verification and the undoable edit.
  const latest = workspace.liveDocument(path);
  if (signal.aborted || !latest || latest.openId !== document.openId || latest.content !== content
    || workspace.editorFor(latest) !== editor || !editor.applyTextEdit(edit)) throw new Error(changed);
  const expected = content.slice(0, edit.start) + edit.text + content.slice(edit.end);
  if (service.getSnapshot().documents.find(d => d.id === latest.id)?.content !== expected) {
    throw new Error("无法确认编辑结果，请检查文稿，勿重复写入。");
  }
  if (!await service.save(latest.id)) {
    const state = service.getSnapshot();
    throw new Error("正文已修改但未能保存，请检查文稿并重试保存，勿重复写入。" +
      (state.documents.find(d => d.id === latest.id)?.saveError ?? state.error ?? ""));
  }
  return {path, start: edit.start, end: edit.start + edit.text.length, saved: true};
}
