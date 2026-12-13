import type {AgentChange} from "@lodestory/sdk/agent-tools";
import {displayedValue} from "./assetDisplayValue";
import type {
    AssetBatch, AssetFieldDefinition, AssetPatch, AssetPropertyValue, AssetRecord, AssetSchemaStore,
    AssetTypeTemplate, AssetValueType,
} from "./assetSchemaStore";

export type Edit = AgentChange & { save(): Promise<boolean>; result: unknown };
export type TemplatePatch = { name?: string; description?: string; color?: string | null };
export type FieldPatch = {
    title?: string; valueType?: AssetValueType; targetTypeId?: string | null;
    options?: { id?: string; title: string }[]; defaultValue?: AssetPropertyValue;
};
export type FieldBatch =
    | { kind: "create"; fields: (FieldPatch & { title: string; valueType: AssetValueType })[] }
    | { kind: "update"; fields: (FieldPatch & { id: string })[] }
    | { kind: "delete"; fieldIds: string[] };

function templateText(item: TemplatePatch) {
    return "名称：" + item.name + "\n说明：" + (item.description || "无") + "\n颜色：" + (item.color || "默认");
}

function activeTemplate(types: readonly AssetTypeTemplate[], id: string) {
    const type = types.find(type => type.id === id && type.status === "active");
    if (!type) throw new Error("未找到启用的模板，请重新查询。");
    return type;
}

export function templateChange(store: AssetSchemaStore, action: "create" | "update" | "delete",
                               patch: TemplatePatch, templateId?: string): Edit {
    const {types, fields} = store.getSnapshot();
    const before = templateId ? activeTemplate(types, templateId) : undefined;
    const id = before?.id ?? crypto.randomUUID();
    const name = patch.name?.trim() ?? before?.name;
    if (!name) throw new Error("请提供模板名称。");
    if (action === "delete") {
        const problem = store.typeRemovalProblem(id);
        if (problem) throw new Error(problem);
        const shared = fields.filter(field => field.owner.kind === "type" && field.owner.id === id);
        return {
            target: "删除资产模板「" + name + "」",
            content: "一并删除 " + shared.length + " 个模板字段：" + (shared.map(field => field.title).join("、") || "无") + "。此操作无法撤销。",
            save: () => store.removeType(id), result: {templateId: id, removed: true},
        };
    }
    if (types.some(type => type.id !== id && type.status === "active" && type.name.toLowerCase() === name.toLowerCase())) {
        throw new Error("已存在同名模板，请查询后使用已有模板。");
    }
    const next = {
        name, description: patch.description ?? before?.description ?? "",
        color: patch.color === undefined ? before?.color ?? null : patch.color?.toLowerCase() ?? null
    };
    return {
        target: before ? "修改资产模板「" + before.name + "」" : "新建资产模板「" + name + "」",
        content: before ? templateText(before) + "\n\n修改为\n" + templateText(next) : templateText(next),
        save: () => before ? store.updateType(id, next) : store.createType({id, ...next}, false),
        result: {templateId: id, ...next},
    };
}

function buildField(templateId: string, patch: FieldPatch, order: number, before?: AssetFieldDefinition): AssetFieldDefinition {
    const title = patch.title?.trim() ?? before?.title;
    const valueType = patch.valueType ?? before?.valueType;
    if (!title || !valueType) throw new Error("请提供字段标题和类型。");
    const sameType = before?.valueType === valueType;
    const oldOptions = before?.config.options ?? [];
    const options = patch.options?.map(option => {
        const optionTitle = option.title.trim();
        const previous = option.id ? oldOptions.find(o => o.id === option.id) : oldOptions.find(o => o.title === optionTitle);
        if (option.id && !previous) throw new Error("选项 ID 不属于字段「" + title + "」。");
        return {id: previous?.id ?? crypto.randomUUID(), title: optionTitle};
    }) ?? (sameType ? before.config.options : undefined);
    const targetTypeId = patch.targetTypeId === undefined && sameType ? before.config.targetTypeId : patch.targetTypeId;
    let value = patch.defaultValue === undefined && sameType ? before.defaultValue : patch.defaultValue;
    if (options && value != null && patch.defaultValue !== undefined) {
        const resolve = (key: string) => options.find(o => o.id === key)?.id ?? options.find(o => o.title === key)?.id ?? key;
        if (typeof value === "string") value = resolve(value);
        else if (Array.isArray(value)) value = value.map(resolve);
    }
    return {
        id: before?.id ?? crypto.randomUUID(),
        title,
        valueType,
        order,
        owner: {kind: "type", id: templateId},
        status: "active",
        config: {...(options ? {options} : {}), ...(targetTypeId !== undefined ? {targetTypeId} : {})},
        ...(value != null ? {defaultValue: value} : {})
    };
}

const kinds = {text: "文本", number: "数字", singleSelect: "单选", multiSelect: "多选", reference: "关联"};

function fieldText(field: AssetFieldDefinition, types: readonly AssetTypeTemplate[]) {
    const {options, targetTypeId} = field.config;
    const optionName = (value: string) => options?.find(item => item.id === value)?.title ?? value;
    const value = field.defaultValue;
    return [
        field.title + "（" + kinds[field.valueType] + "）",
        options && "选项：" + options.map(o => o.title).join("、"),
        field.valueType === "reference" && "关联类型：" + (types.find(t => t.id === targetTypeId)?.name ?? "不限"),
        value != null && "默认值：" + (Array.isArray(value) ? value.map(optionName).join("、") : optionName(String(value))),
    ].filter(Boolean).join(" · ");
}

export function fieldChange(store: AssetSchemaStore, templateId: string, batch: FieldBatch): Edit {
    const {types, fields, assets} = store.getSnapshot();
    const type = activeTemplate(types, templateId);
    const shared = fields.filter(f => f.owner.kind === "type" && f.owner.id === templateId);
    const next = new Map(shared.map(f => [f.id, f]));
    const changed = new Set<string>();
    const lines: string[] = [];
    const describe = (field: AssetFieldDefinition) => fieldText(field, types);

    function existing(id: string) {
        if (changed.has(id)) throw new Error("不能重复操作同一字段。");
        const field = next.get(id);
        if (!field || field.status !== "active") throw new Error("当前模板没有该启用字段。");
        changed.add(id);
        return field;
    }

    if (batch.kind === "create") {
        let order = shared.reduce((max, f) => Math.max(max, f.order), -1);
        for (const input of batch.fields) {
            const field = buildField(templateId, input, ++order);
            changed.add(field.id);
            next.set(field.id, field);
            lines.push(describe(field));
        }
    } else if (batch.kind === "update") {
        for (const input of batch.fields) {
            const before = existing(input.id);
            const field = buildField(templateId, input, before.order, before);
            // Reference and option IDs must never turn into ordinary text on a type change.
            if (field.valueType !== before.valueType && assets.some(asset => asset.values[field.id] != null)) {
                throw new Error("字段「" + before.title + "」已有属性值，请先处理这些值再更换字段类型。");
            }
            next.set(field.id, field);
            lines.push(describe(before) + "\n改为 " + describe(field));
        }
    } else {
        for (const id of batch.fieldIds) {
            const field = existing(id);
            const affected = assets.filter(a => a.typeId === templateId && Object.prototype.hasOwnProperty.call(a.values, id));
            next.delete(id);
            lines.push(describe(field) + "\n将清除 " + affected.length + " 个对象的属性值" +
                (affected.length ? "（" + affected.map(a => a.name).join("、") + "）" : ""));
        }
    }
    const prepared = store.prepareBatch({kind: "fields", typeId: templateId, fields: [...next.values()]});
    const action = {create: "新增", update: "修改", delete: "删除"}[batch.kind];
    return {
        target: "「" + type.name + "」" + action + " " + changed.size + " 个模板字段",
        content: lines.join("\n\n") + (batch.kind === "delete" ? "\n此操作无法撤销。" : "\n默认值只用于新建对象。"),
        save: prepared.save, result: {templateId, fieldIds: [...changed]},
    };
}

export type AssetInput = Omit<AssetPatch, "values"> & { values?: { fieldId: string; value: AssetPropertyValue }[] };

export function assetValues(values: AssetInput["values"]) {
    const pairs = (values ?? []).map(item => [item.fieldId, item.value] as const);
    if (new Set(pairs.map(([id]) => id)).size !== pairs.length) throw new Error("同一资产不能重复填写同一字段。");
    return Object.fromEntries(pairs);
}

export function assetChange(store: AssetSchemaStore, batch: Exclude<AssetBatch, { kind: "fields" }>): Edit {
    const {assets, types, fields} = store.getSnapshot();
    const prepared = store.prepareBatch(batch);
    const ids = batch.kind === "delete" ? batch.ids : batch.items.map(item => item.id);
    const old = new Map(assets.map(a => [a.id, a]));
    const next = new Map(prepared.data.assets.map(a => [a.id, a]));
    const typeId = batch.kind === "create" ? batch.typeId : old.get(ids[0])?.typeId;
    const type = types.find(t => t.id === typeId)?.name ?? "未分类对象";
    const definitions = new Map(fields.map(f => [f.id, f]));

    function describe(asset: AssetRecord) {
        const lines = ["名称：" + asset.name, "简介：" + (asset.description || "无"), "颜色：" + (asset.color ?? "默认")];
        for (const id of Object.keys(asset.values)) {
            const field = definitions.get(id)!;
            lines.push(field.title + "：" + displayedValue(field, asset, assets, old));
        }
        if (batch.kind === "delete") {
            const own = fields.filter(f => f.owner.kind === "asset" && f.owner.id === asset.id);
            if (own.length) lines.push("一并删除专属属性：" + own.map(f => f.title).join("、"));
        }
        return lines.join("\n");
    }

    const names = new Set(assets.filter(a => a.typeId === typeId).map(a => a.name));
    const lines = ids.map(id => {
        if (batch.kind === "delete") return describe(old.get(id)!);
        const asset = next.get(id)!;
        if (batch.kind === "update") return describe(old.get(id)!) + "\n修改为\n" + describe(asset);
        const duplicate = names.has(asset.name);
        names.add(asset.name);
        return (duplicate ? "已有同名对象，将另建一条记录。\n" : "") + describe(asset);
    });
    const action = {create: "新增", update: "修改", delete: "删除"}[batch.kind];
    return {
        target: "「" + type + "」" + action + " " + ids.length + " 个资产",
        content: lines.join("\n\n") + (batch.kind === "delete" ? "\n此操作无法撤销。时间线和关系网中的引用将保留，可能显示对象缺失。" : ""),
        save: prepared.save, result: {templateId: typeId, assetIds: ids},
    };
}
