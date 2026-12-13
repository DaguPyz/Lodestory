import type {PluginContext} from "@lodestory/sdk";
import {agentToolsKey, type AgentScope, type AgentToolExecution} from "@lodestory/sdk/agent-tools";
import {agentWorkbenchKey} from "@lodestory/sdk/agent-workbench";
import type {AssetEditorService} from "@lodestory/sdk/asset-editor";
import type {AssetSessionResources} from "./assetManagementPlugin";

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
  remove.push(context.track(tools.registerTool({
    name: "lookupAsset", description: "根据名称查询当前作品的人物、世界观等资产设定。返回 ID、简介和属性。",
    parameters: {type: "object", properties: {name: {type: "string", minLength: 1}}, required: ["name"], additionalProperties: false},
    isAvailable: available,
    async execute({name}, {projectSessionId}) {
      if (typeof name !== "string" || !name.trim()) throw new Error("请提供名称。");
      return get(projectSessionId)?.catalog.getSnapshot().assets.filter(a => a.name.includes(name.trim()))
        .slice(0, 10).map(a => details(projectSessionId, a.id));
    },
  })));

  const previews = new WeakMap<AgentToolExecution, ReturnType<typeof details>>();
  remove.push(context.track(tools.registerTool({
    name: "updateAssetDescription", description: "仅在作者要求修改时，使用查询到的 ID 替换该对象的简介。需作者确认。",
    parameters: {type: "object", properties: {id: {type: "string"}, description: {type: "string", maxLength: 200}},
      required: ["id", "description"], additionalProperties: false},
    modifiesProject: true, isAvailable: available,
    preview({id, description}, execution) {
      const item = details(execution.projectSessionId, String(id));
      previews.set(execution, item);
      return {target: item.title, content: "原简介\n" + item.description + "\n\n修改为\n" + description};
    },
    async execute({id, description}, execution) {
      const resource = get(execution.projectSessionId);
      const before = previews.get(execution);
      const now = details(execution.projectSessionId, String(id));
      if (!resource || resource.editing.size || !before || before.title !== now.title || before.description !== now.description
        || typeof description !== "string" || execution.signal.aborted) throw new Error("对象已变化或正在编辑，请重新确认。");
      if (!await resource.store.updateAsset(now.id, {description})) throw new Error("资产简介保存失败。");
      return {updated: now.title};
    },
  })));
}
