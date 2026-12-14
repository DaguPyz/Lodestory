import type {PluginContext} from "@lodestory/sdk";
import {agentToolsKey, type AgentScope, type AgentTool, type AgentToolExecution} from "@lodestory/sdk/agent-tools";
import {agentWorkbenchKey} from "@lodestory/sdk/agent-workbench";
import type {AssetEditorService} from "@lodestory/sdk/asset-editor";
import type {AssetSessionResources} from "./assetManagementPlugin";

import type {AssetSchemaStore} from "./assetSchemaStore";
import {queryAssets, queryTemplates} from "./agentQueries";
import {assetChange, assetValues, fieldChange, templateChange, type Edit, type TemplatePatch, type FieldPatch, type AssetInput} from "./agentEdits";

const id = {type: "string", pattern: "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$"};
const title = {type: "string", pattern: "\\S", maxLength: 60};
const text = {type: "string"};
const basic = {name: title, description: {type: "string", maxLength: 200},
  color: {type: ["string", "null"], pattern: "^#[0-9a-fA-F]{6}$", description: "Pass null to clear the color."}};
const value = {type: ["string", "number", "array", "null"], items: text, uniqueItems: true};
const paging = {keyword: text, start: {type: "integer", minimum: 0}, limit: {type: "integer", minimum: 1, maximum: 100}};
const ids = {type: "array", items: id, minItems: 1, uniqueItems: true};

function object(properties: Record<string, unknown>, required: string[] = [], minProperties = required.length) {
  return {type: "object", properties, required, minProperties, additionalProperties: false};
}

function list(items: Record<string, unknown>) {
  return {type: "array", items, minItems: 1};
}

const asset = {...basic, values: {...list(object({fieldId: id, value}, ["fieldId", "value"])),
  description: "Set values by field ID. Use an option ID for singleSelect, an array of option IDs for multiSelect, and an asset ID for reference. Pass null to clear a value."}};
const field = {title, valueType: {type: "string", enum: ["text", "number", "singleSelect", "multiSelect", "reference"]},
  options: {...list(object({title, id}, ["title"])), maxItems: 100, description: "Full option list for singleSelect or multiSelect. Keep IDs when renaming options. Supply only a title for new options."},
  targetTypeId: {...id, type: ["string", "null"], description: "Target template ID for a reference field. Pass null to allow any template."},
  defaultValue: {...value, description: "Select fields accept option titles or IDs. Pass null to clear the default. Reference fields have no default."}};

export function registerAgentActions(context: PluginContext, editor: AssetEditorService,
  get: (id: string) => AssetSessionResources | undefined, remove: (() => void | Promise<void>)[]) {
  const tools = context.get(agentToolsKey);
  const available = ({projectSessionId}: AgentScope) => {
    const state = get(projectSessionId)?.store.getSnapshot();
    return !!state?.loaded && !state.blocked && !state.loading;
  };
  function details(sessionId: string, id: string) {
    const catalog = get(sessionId)?.catalog;
    const data = catalog?.getSnapshot();
    const asset = data?.assets.find(a => a.id === id);
    if (!asset) throw new Error("对象已不可用。");
    const fields = catalog?.details?.getSnapshot(id);
    const type = data?.types.find(t => t.id === asset.typeId)?.name ?? "资产";
    return {id, title: type + " · " + asset.name, description: asset.description,
      fields: [...fields?.templateFields ?? [], ...fields?.customFields ?? []].map(f => f.label + "：" + f.value)};
  }
  remove.push(context.track(editor.registerObjectAction!({
    id: "asset-management.reference", label: "添加到 AI 会话", restoreFocus: false,
    async onSelect({sessionId, assetId}) {
      const asset = details(sessionId, assetId);
      await context.get(agentWorkbenchKey).addReference({projectSessionId: sessionId, sourceId: assetId, title: asset.title,
        text: [asset.title, asset.description, ...asset.fields].filter(Boolean).join("\n")});
    },
  })));

  function register(tool: AgentTool) {
    remove.push(context.track(tools.registerTool({...tool, isAvailable: available})));
  }

  function session(execution: AgentToolExecution, write = false) {
    const resource = get(execution.projectSessionId);
    if (!resource || execution.signal.aborted) throw new Error("作品会话已不可用。");
    const state = resource.store.getSnapshot();
    if (state.dirty || state.saving || state.pendingTypeRemoval || state.orderBlocked || write && resource.editing.size) {
      throw new Error("资产正在编辑或尚未保存，请完成后重试。");
    }
    return {store: resource.store, state};
  }

  // Keep the validated edit and generated IDs private to this one approval.
  function mutation<T>(name: string, description: string, parameters: Record<string, unknown>,
    prepare: (store: AssetSchemaStore, args: T) => Edit) {
    const plans = new WeakMap<AgentToolExecution, () => Promise<unknown>>();
    register({
      name, description, parameters, modifiesProject: true,
      preview(args, execution) {
        const {store, state} = session(execution, true);
        const edit = prepare(store, args as T);
        plans.set(execution, async () => {
          const current = session(execution, true);
          if (current.store !== store || current.state.types !== state.types ||
            current.state.fields !== state.fields || current.state.assets !== state.assets) {
            throw new Error("确认期间资产或模板已变化，请重新查询并确认。");
          }
          if (!await edit.save()) throw new Error(store.getSnapshot().error ?? "保存失败，请检查资产管理中的待保存内容。");
          return edit.result;
        });
        return {target: edit.target, content: edit.content};
      },
      async execute(_, execution) {
        const commit = plans.get(execution);
        plans.delete(execution);
        if (!commit) throw new Error("缺少本次操作的预览。");
        return commit();
      },
    });
  }

  register({
    name: "queryAssetTemplates", description: "Find asset templates in the current project by template ID or keyword. Returns field definitions, field and option IDs, defaults, reference targets, and asset counts. Pass nextStart as start for the next page.",
    parameters: object({...paging, templateId: id}),
    async execute(args, execution) { return queryTemplates(session(execution).state, args); },
  });
  register({
    name: "queryAssets", description: "Find characters, places, and other assets. Prefer filtering by templateId. Set templateId to null for uncategorized assets. "
      + "Lists return only id, name, and templateId by default. Supply assetId or set details=true for full details and field values. "
      + "A keyword matches names, descriptions, field titles, and displayed values. Use referenceId to find assets that reference a specific asset. "
      + "All filters must match. Use numbers for numeric comparisons. Pass nextStart as start for the next page.",
    parameters: object({...paging, templateId: {...id, type: ["string", "null"]}, assetId: id, details: {type: "boolean"}, referenceId: id,
      name: text, description: text, filters: list({
        ...object({fieldId: id, title, op: {type: "string", enum: ["eq", "contains", "gt", "gte", "lt", "lte"]},
          value: {type: ["string", "number", "null"]}}, ["op", "value"]),
        oneOf: [{required: ["fieldId"]}, {required: ["title"]}],
      })}),
    async execute(args, execution) { return queryAssets(session(execution).state, args); },
  });

  mutation<TemplatePatch>("createAssetTemplate", "Create an asset template and return its templateId. Add fields with createAssetTemplateFields.",
    object(basic, ["name"]), (store, args) => templateChange(store, "create", args));
  mutation<TemplatePatch & {templateId: string}>("updateAssetTemplate", "Update a template's name, description, or color by ID. Other settings stay unchanged.",
    object({templateId: id, ...basic}, ["templateId"], 2),
    (store, {templateId, ...patch}) => templateChange(store, "update", patch, templateId));
  mutation<{templateId: string}>("deleteAssetTemplate", "Delete an empty template and its fields only on explicit request. Deletion is blocked if assets use the template or external reference fields target it.",
    object({templateId: id}, ["templateId"]), (store, {templateId}) => templateChange(store, "delete", {}, templateId));

  mutation<{templateId: string; fields: (FieldPatch & Required<Pick<FieldPatch, "title" | "valueType">>)[]}>(
    "createAssetTemplateFields", "Add fields to one template in a batch. Select fields require options. Defaults apply only to new assets.",
    object({templateId: id, fields: list(object(field, ["title", "valueType"]))}, ["templateId", "fields"]),
    (store, {templateId, fields}) => fieldChange(store, templateId, {kind: "create", fields}));
  mutation<{templateId: string; fields: (FieldPatch & {id: string})[]}>(
    "updateAssetTemplateFields", "Update field titles, types, options, reference targets, or defaults by field ID within one template. "
      + "Fields with existing values cannot change type. Options and reference targets must remain compatible with existing values.",
    object({templateId: id, fields: list(object({id, ...field}, ["id"], 2))}, ["templateId", "fields"]),
    (store, {templateId, fields}) => fieldChange(store, templateId, {kind: "update", fields}));
  mutation<{templateId: string; fieldIds: string[]}>("deleteAssetTemplateFields",
    "Delete template fields only on explicit request. This clears their values on every asset using the template. Use updateAssets to clear individual values.",
    object({templateId: id, fieldIds: ids}, ["templateId", "fieldIds"]),
    (store, {templateId, fieldIds}) => fieldChange(store, templateId, {kind: "delete", fieldIds}));

  mutation<{templateId: string; assets: (AssetInput & {name: string})[]}>("createAssets",
    "Create a batch of assets under one active template. First look up the template fields and check for assets with the same names. "
      + "Omitted fields use template defaults. Returns assetIds in input order.",
    object({templateId: id, assets: list(object(asset, ["name"]))}, ["templateId", "assets"]),
    (store, {templateId, assets}) => assetChange(store, {kind: "create", typeId: templateId,
      items: assets.map(({name, description, color, values}) =>
        ({id: crypto.randomUUID(), name, description: description ?? "", color, values: assetValues(values)}))}));
  mutation<{assets: (AssetInput & {id: string})[]}>("updateAssets", "Update names, descriptions, colors, and field values by asset ID within one template. Omitted fields stay unchanged. Assets cannot switch templates.",
    object({assets: list(object({id, ...asset}, ["id"], 2))}, ["assets"]),
    (store, {assets}) => assetChange(store, {kind: "update",
      items: assets.map(({values, ...patch}) => ({...patch, values: assetValues(values)}))}));
  mutation<{assetIds: string[]}>("deleteAssets",
    "Only on explicit request, delete assets by ID along with their custom fields. All assets must share a template. Remove references from other assets first.",
    object({assetIds: ids}, ["assetIds"]), (store, {assetIds}) => assetChange(store, {kind: "delete", ids: assetIds}));
}
