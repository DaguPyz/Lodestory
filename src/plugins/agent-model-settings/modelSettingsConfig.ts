import type {
  AgentModel, AgentModelConnection, AgentModelSelection, AgentModelSettings,
} from "@lodestory/sdk/agent-models";
import type {ConfigItem} from "@lodestory/sdk/config";

export const openAiBaseUrl = "https://api.openai.com/v1";

export function normalizeBaseUrl(input: string): string | null {
  const value = input.trim();
  if (!/^https?:\/\//i.test(value) || /[?#]/u.test(value)) return null;
  try {
    const url = new URL(value);
    return url.hostname && !url.username && !url.password ? url.href.replace(/\/+$/u, "") : null;
  } catch {
    return null;
  }
}

function hasFields(value: unknown, names: readonly string[]): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    && Object.keys(value).length === names.length && names.every(name => Object.prototype.hasOwnProperty.call(value, name));
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function isModel(value: unknown): value is AgentModel {
  return hasFields(value, ["id", "modelId"]) && isNonEmptyText(value.id) && isNonEmptyText(value.modelId);
}

function isConnection(value: unknown): value is AgentModelConnection {
  return hasFields(value, ["id", "name", "provider", "baseUrl", "protocol", "credentialRef", "models"])
    && isNonEmptyText(value.id) && isNonEmptyText(value.name) && isNonEmptyText(value.baseUrl)
    && value.protocol === "responses"
    && (value.provider === "openai" && value.baseUrl === openAiBaseUrl
      || value.provider === "custom" && normalizeBaseUrl(value.baseUrl) === value.baseUrl)
    && (value.credentialRef === null || isNonEmptyText(value.credentialRef))
    && Array.isArray(value.models) && value.models.every(isModel)
    && new Set(value.models.map(model => model.id)).size === value.models.length
    && new Set(value.models.map(model => model.modelId)).size === value.models.length;
}

function isSelection(value: unknown): value is AgentModelSelection {
  return hasFields(value, ["connectionId", "modelConfigId"])
    && isNonEmptyText(value.connectionId) && isNonEmptyText(value.modelConfigId);
}

export const agentModelSettingsConfig: ConfigItem<AgentModelSettings> = Object.freeze({
  id: "agent.modelSettings",
  defaultValue: Object.freeze({schemaVersion: 1, connections: Object.freeze([]), defaultModel: null}),
  effect: "live",
  validate(value: unknown): value is AgentModelSettings {
    if (!hasFields(value, ["schemaVersion", "connections", "defaultModel"]) || value.schemaVersion !== 1
      || !Array.isArray(value.connections) || !value.connections.every(isConnection)
      || new Set(value.connections.map(connection => connection.id)).size !== value.connections.length) return false;
    const credentials = value.connections.flatMap(connection => connection.credentialRef === null ? [] : [connection.credentialRef]);
    if (new Set(credentials).size !== credentials.length) return false;
    const selection = value.defaultModel;
    return selection === null || (isSelection(selection) && value.connections.some(connection =>
      connection.id === selection.connectionId && connection.models.some(model => model.id === selection.modelConfigId)));
  },
});
