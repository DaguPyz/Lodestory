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
  color: {type: ["string", "null"], pattern: "^#[0-9a-fA-F]{6}$", description: "传 null 清除颜色。"}};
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
  description: "按字段 ID 赋值。单选用选项 ID，多选用选项 ID 数组，关联用资产 ID，null 清空值。"}};
const field = {title, valueType: {type: "string", enum: ["text", "number", "singleSelect", "multiSelect", "reference"]},
  options: {...list(object({title, id}, ["title"])), maxItems: 100, description: "单选或多选的完整选项列表。重命名保留原 ID，新选项只填标题。"},
  targetTypeId: {...id, type: ["string", "null"], description: "关联字段的目标模板 ID，null 表示不限。"},
  defaultValue: {...value, description: "选择类可填选项标题或 ID，null 清空默认值。关联字段无默认值。"}};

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
    name: "queryAssetTemplates", description: "按模板 ID 或关键词查询当前作品的模板和字段定义，含字段和选项 ID、默认值、关联目标模板及对象数。用 nextStart 翻页。",
    parameters: object({...paging, templateId: id}),
    async execute(args, execution) { return queryTemplates(session(execution).state, args); },
  });
  register({
    name: "queryAssets", description: "查询人物、地点等资产。优先按 templateId 筛选。列表默认只返回 ID、名称和模板 ID。按 assetId 查询或传 details=true 获取详情和属性。关键词匹配名称、简介、属性名和展示值。referenceId 匹配关联属性指向的对象，templateId 为 null 查未分类。多个 filters 同时生效，数值比较用数字。用 nextStart 翻页。",
    parameters: object({...paging, templateId: {...id, type: ["string", "null"]}, assetId: id, details: {type: "boolean"}, referenceId: id,
      name: text, description: text, filters: list({
        ...object({fieldId: id, title, op: {type: "string", enum: ["eq", "contains", "gt", "gte", "lt", "lte"]},
          value: {type: ["string", "number", "null"]}}, ["op", "value"]),
        oneOf: [{required: ["fieldId"]}, {required: ["title"]}],
      })}),
    async execute(args, execution) { return queryAssets(session(execution).state, args); },
  });

  mutation<TemplatePatch>("createAssetTemplate", "新建资产模板，返回 templateId。用 createAssetTemplateFields 为它添加字段。",
    object(basic, ["name"]), (store, args) => templateChange(store, "create", args));
  mutation<TemplatePatch & {templateId: string}>("updateAssetTemplate", "按 ID 修改资产模板名称、说明或颜色，保留其他设置。",
    object({templateId: id, ...basic}, ["templateId"], 2),
    (store, {templateId, ...patch}) => templateChange(store, "update", patch, templateId));
  mutation<{templateId: string}>("deleteAssetTemplate", "明确要求时删除空模板及其字段。仍有对象或外部关联字段使用时禁止删除。",
    object({templateId: id}, ["templateId"]), (store, {templateId}) => templateChange(store, "delete", {}, templateId));

  mutation<{templateId: string; fields: (FieldPatch & Required<Pick<FieldPatch, "title" | "valueType">>)[]}>(
    "createAssetTemplateFields", "批量新增同一模板的字段。选择类需提供选项。默认值只用于新建对象。",
    object({templateId: id, fields: list(object(field, ["title", "valueType"]))}, ["templateId", "fields"]),
    (store, {templateId, fields}) => fieldChange(store, templateId, {kind: "create", fields}));
  mutation<{templateId: string; fields: (FieldPatch & {id: string})[]}>(
    "updateAssetTemplateFields", "按字段 ID 修改同一模板的标题、类型、选项、关联目标或默认值。已有属性值时不能更换字段类型，选项及关联目标须与已有值兼容。",
    object({templateId: id, fields: list(object({id, ...field}, ["id"], 2))}, ["templateId", "fields"]),
    (store, {templateId, fields}) => fieldChange(store, templateId, {kind: "update", fields}));
  mutation<{templateId: string; fieldIds: string[]}>("deleteAssetTemplateFields", "明确要求时删除模板字段，并清除该模板所有对象的相应值。仅清空个别值请用 updateAssets。",
    object({templateId: id, fieldIds: ids}, ["templateId", "fieldIds"]),
    (store, {templateId, fieldIds}) => fieldChange(store, templateId, {kind: "delete", fieldIds}));

  mutation<{templateId: string; assets: (AssetInput & {name: string})[]}>("createAssets",
    "在一个启用的模板下批量新建对象。先查询模板字段和同名资产，缺省属性使用模板默认值。返回顺序对应的 assetIds。",
    object({templateId: id, assets: list(object(asset, ["name"]))}, ["templateId", "assets"]),
    (store, {templateId, assets}) => assetChange(store, {kind: "create", typeId: templateId,
      items: assets.map(({name, description, color, values}) =>
        ({id: crypto.randomUUID(), name, description: description ?? "", color, values: assetValues(values)}))}));
  mutation<{assets: (AssetInput & {id: string})[]}>("updateAssets", "按对象 ID 批量修改同一模板下的名称、简介、颜色和属性值。未指定字段保持不变，不能变更所属模板。",
    object({assets: list(object({id, ...asset}, ["id"], 2))}, ["assets"]),
    (store, {assets}) => assetChange(store, {kind: "update",
      items: assets.map(({values, ...patch}) => ({...patch, values: assetValues(values)}))}));
  mutation<{assetIds: string[]}>("deleteAssets", "明确要求时按 ID 删除同一模板的对象及专属属性。被其他对象关联属性引用时需先解除关联。",
    object({assetIds: ids}, ["assetIds"]), (store, {assetIds}) => assetChange(store, {kind: "delete", ids: assetIds}));
}
