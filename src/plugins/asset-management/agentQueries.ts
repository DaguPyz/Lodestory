import {displayedValue} from "./assetDisplayValue";
import type {AssetFieldDefinition, AssetPropertyValue, AssetRecord, AssetSchemaSnapshot} from "./assetSchemaStore";

type Query = { keyword?: string; start?: number; limit?: number };
type Filter = {
    fieldId?: string; title?: string;
    op: "eq" | "contains" | "gt" | "gte" | "lt" | "lte";
    value: string | number | null;
};
type AssetQuery = Query & {
    assetId?: string;
    details?: boolean;
    templateId?: string | null;
    name?: string;
    description?: string;
    referenceId?: string;
    filters?: Filter[];
};

function page<T>(items: T[], {start = 0, limit = 50}: Query) {
    const end = start + limit;
    return {items: items.slice(start, end), total: items.length, nextStart: end < items.length ? end : null};
}

function includes(value: string, keyword?: string) {
    return !keyword || value.toLowerCase().includes(keyword.trim().toLowerCase());
}

export function queryTemplates(state: AssetSchemaSnapshot, args: Query & { templateId?: string }) {
    const counts = new Map<string | null, number>();
    for (const asset of state.assets) counts.set(asset.typeId, (counts.get(asset.typeId) ?? 0) + 1);
    const {items, ...paging} = page(state.types.filter(type =>
        (!args.templateId || type.id === args.templateId) &&
        (includes(type.name, args.keyword) || includes(type.description, args.keyword))), args);
    const templates = items.map(type => ({
        ...type, assetCount: counts.get(type.id) ?? 0,
        fields: state.fields.filter(f => f.owner.kind === "type" && f.owner.id === type.id).sort((a, b) => a.order - b.order),
    }));
    return {templates, ...paging};
}

function matches(value: AssetPropertyValue, display: string, filter: Filter) {
    const expected = filter.value;
    switch (filter.op) {
        case "eq":
            return value === expected || typeof expected === "string" && display === expected;
        case "contains":
            return typeof expected === "string" && (Array.isArray(value) && value.includes(expected) || includes(display, expected));
        case "gt":
            return typeof value === "number" && typeof expected === "number" && value > expected;
        case "gte":
            return typeof value === "number" && typeof expected === "number" && value >= expected;
        case "lt":
            return typeof value === "number" && typeof expected === "number" && value < expected;
        case "lte":
            return typeof value === "number" && typeof expected === "number" && value <= expected;
    }
}

export function queryAssets(state: AssetSchemaSnapshot, args: AssetQuery) {
    const types = new Map(state.types.map(type => [type.id, type]));
    const assets = new Map(state.assets.map(asset => [asset.id, asset]));
    const byOwner = new Map<string, AssetFieldDefinition[]>();
    for (const field of state.fields) {
        if (field.status !== "active") continue;
        const fields = byOwner.get(field.owner.id) ?? [];
        fields.push(field);
        byOwner.set(field.owner.id, fields);
    }
    for (const fields of byOwner.values()) fields.sort((a, b) => a.order - b.order);
    const fieldsOf = (asset: AssetRecord) => [...(byOwner.get(asset.typeId ?? "") ?? []), ...(byOwner.get(asset.id) ?? [])];
    const display = (asset: AssetRecord, field: AssetFieldDefinition) => displayedValue(field, asset, state.assets, assets);
    const found = state.assets.filter(asset => {
        if (args.assetId && asset.id !== args.assetId || !includes(asset.name, args.name) || !includes(asset.description, args.description)) return false;
        if (args.templateId === null && types.get(asset.typeId ?? "")?.status === "active") return false;
        if (args.templateId && args.templateId !== asset.typeId) return false;
        if (!args.referenceId && !args.keyword && !args.filters) return true;
        const fields = fieldsOf(asset);
        if (args.referenceId && !fields.some(f => f.valueType === "reference" && asset.values[f.id] === args.referenceId)) return false;
        if (!includes(asset.name, args.keyword) && !includes(asset.description, args.keyword)
            && !fields.some(f => includes(f.title, args.keyword) || includes(display(asset, f), args.keyword))) return false;
        return (args.filters ?? []).every(filter => fields.some(field =>
            (filter.fieldId ? field.id === filter.fieldId : field.title === filter.title)
            && matches(asset.values[field.id] ?? null, display(asset, field), filter)));
    });
    const {items, ...paging} = page(found, args);
    const details = args.details ?? !!args.assetId;
    return {
        assets: items.map(asset => {
            const row = {id: asset.id, name: asset.name, templateId: asset.typeId};
            if (!details) return row;
            return {
                ...row, description: asset.description, color: asset.color,
                templateName: types.get(asset.typeId ?? "")?.name ?? null,
                fields: fieldsOf(asset).map(f => ({
                    id: f.id,
                    title: f.title,
                    valueType: f.valueType,
                    owner: f.owner.kind,
                    value: asset.values[f.id] ?? null,
                    display: display(asset, f), ...(f.owner.kind === "asset" ? {config: f.config} : {}),
                })),
            };
        }), ...paging
    };
}
