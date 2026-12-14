import type {PluginContext} from "@lodestory/sdk";
import {agentToolsKey, type AgentTool, type AgentToolExecution} from "@lodestory/sdk/agent-tools";
import {projectDocumentCatalogKey} from "@lodestory/sdk/documents";
import {commitEdit, prepareEdit, type EditRequest} from "./agentEdits";
import {readManuscript, readPage, resolvePath, type ReadRequest, type Workspace} from "./agentQueries";

const path = {type: "string", minLength: 1, description: "Exact project-relative TXT manuscript path, including directories."};
const revision = {type: "string", minLength: 1, description: "Copy the latest revision returned by readDocument for this path."};
const start = {type: "integer", minimum: 0, description: "Zero-based UTF-16 offset in the original manuscript, including any BOM."};
const original = {type: "string", minLength: 1, description: "Exact original passage including spaces and line breaks. Supply start if it occurs more than once."};
const text = {type: "string", minLength: 1, description: "New manuscript text. Line breaks follow the document's existing convention."};
function parameters(properties: Record<string, unknown>, required: string[] = []) {
  return {type: "object", properties, required, additionalProperties: false};
}

export function registerAgentActions(context: PluginContext, get: (id: string) => Workspace | undefined,
  removers: (() => void | Promise<void>)[]) {
  const tools = context.get(agentToolsKey);
  function register(tool: AgentTool) {
    removers.push(context.track(tools.registerTool({...tool, isAvailable: ({projectSessionId}) => {
      const workspace = get(projectSessionId);
      return !!workspace && !workspace.service.getSnapshot().blocked;
    }})));
  }

  async function read(args: ReadRequest, {projectSessionId, signal}: AgentToolExecution) {
    const workspace = get(projectSessionId);
    if (!workspace || signal.aborted) throw new Error("作品会话已不可用。");
    const path = resolvePath(workspace, args, () => {
      const catalog = context.get(projectDocumentCatalogKey).getCatalog(projectSessionId)?.getSnapshot();
      if (!catalog || catalog.loading || catalog.error) throw new Error(catalog?.error ?? "作品目录尚未就绪。");
      return catalog.entries;
    });
    const source = await readManuscript(workspace, path, signal);
    if (signal.aborted || get(projectSessionId) !== workspace) throw new Error("作品会话已不可用。");
    return {workspace, source};
  }

  register({
    name: "readDocument",
    description: "Read the current manuscript, a specific TXT path or a uniquely matching chapter, including unsaved edits. "
      + "Read before every edit. For an attached selection, read its documentRange and compare text. Ask if it changed. "
      + "Returns path, revision, text and UTF-16 offsets. For long passages repeat with path, start=nextStart and end=rangeEnd until nextStart is null.",
    parameters: parameters({path, start,
      chapter: {type: "string", pattern: "\\S", description: "Unique part of a chapter filename, e.g. its title. Omit path when using this."},
      end: {type: "integer", minimum: 0, description: "Exclusive UTF-16 end offset. Defaults to the end of the manuscript."},
      selection: {type: "boolean", description: "Read only the current editor selection. Do not combine with start, end or find."},
      find: {type: "string", minLength: 1, description: "Locate an exact unique passage in the requested range and return its start and end."},
    }),
    async execute(args, execution) {
      const {workspace, source} = await read(args, execution);
      return readPage(workspace, source, args);
    },
  });

  function mutation(action: Parameters<typeof prepareEdit>[1], name: string, description: string, schema: Record<string, unknown>) {
    const plans = new WeakMap<AgentToolExecution, () => Promise<unknown>>();
    register({
      name, description, parameters: schema, modifiesProject: true,
      async preview(args, execution) {
        const request = args as EditRequest;
        const {workspace, source} = await read(request, execution);
        const {preview, edit} = prepareEdit(source, action, request);
        plans.set(execution, () => {
          if (get(execution.projectSessionId) !== workspace) throw new Error("作品会话已不可用。");
          return commitEdit(workspace, source, edit, execution.signal);
        });
        return preview;
      },
      async execute(_, execution) {
        const commit = plans.get(execution);
        plans.delete(execution);
        if (!commit) throw new Error("缺少本次正文修改预览。");
        return commit();
      },
    });
  }

  mutation("insert", "insertDocumentText",
    "Insert text at a verified position without replacing existing text. Use readDocument's total to append, or find a passage and use its start or end.",
    parameters({path, revision, start, text}, ["path", "revision", "start", "text"]));
  mutation("replace", "replaceDocumentText",
    "Replace one exact passage in a manuscript after reading it. Use the original passage and its start for a selected range.",
    parameters({path, revision, start, original, text}, ["path", "revision", "original", "text"]));
  mutation("delete", "deleteDocumentText",
    "Delete one exact passage only when explicitly requested by the author. This never deletes the manuscript file.",
    parameters({path, revision, start, original}, ["path", "revision", "original"]));
}
