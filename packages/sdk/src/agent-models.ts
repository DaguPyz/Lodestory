import {createServiceKey} from "./ServiceKey.js";

export type AgentModelProvider = "openai" | "deepseek" | "anthropic" | "gemini" | "custom";
export type AgentModelProtocol = "responses" | "chat-completions" | "anthropic" | "gemini";

export type AgentModel = Readonly<{id: string; modelId: string; contextWindow?: number}>;
export type AgentModelSelection = Readonly<{connectionId: string; modelConfigId: string}>;

export type AgentModelConnection = Readonly<{
  id: string;
  name: string;
  provider: AgentModelProvider;
  baseUrl: string;
  protocol: AgentModelProtocol;
  credentialRef: string | null;
  models: readonly AgentModel[];
}>;

export type AgentModelSettings = Readonly<{
  schemaVersion: 1;
  connections: readonly AgentModelConnection[];
  defaultModel: AgentModelSelection | null;
}>;

/** Saved application settings for choosing a model. Credential references remain opaque to consumers. */
export type AgentModelSettingsService = Readonly<{
  getSnapshot(): AgentModelSettings;
  subscribe(listener: () => void): () => void;
}>;

export type AgentModelAccessErrorCode = "unavailable" | "invalid-address" | "invalid-key" | "missing-key"
  | "credential-unavailable" | "authentication" | "permission-denied" | "not-found" | "model-unavailable"
  | "invalid-request" | "rate-limit" | "quota-exceeded" | "network" | "timeout"
  | "invalid-response" | "provider-error" | "cancelled";

export type AgentModelErrorDetails = Readonly<{
  httpStatus: number;
  providerCode?: string;
  /** Short provider message with the request credential redacted. */
  providerMessage?: string;
}>;

export class AgentModelAccessError extends Error {
  constructor(readonly code: AgentModelAccessErrorCode, readonly details?: AgentModelErrorDetails) {
    super(code);
    this.name = "AgentModelAccessError";
  }
}

export type AgentModelEndpoint = Readonly<{
  baseUrl: string;
  credentialRef: string | null;
  protocol?: AgentModelProtocol;
  /** A draft credential for this request only. */
  apiKey?: string;
}>;

export type AgentModelTest = AgentModelEndpoint & Readonly<{
  protocol: AgentModelProtocol;
  modelId: string;
}>;

/** Requests go through the model transport, which resolves saved credentials in the desktop host. */
export type AgentModelAccess = Readonly<{
  available: boolean;
  storeCredential(baseUrl: string, apiKey: string): Promise<string>;
  removeCredential(reference: string): Promise<void>;
  saveSettings(settings: AgentModelSettings): Promise<void>;
  listModels(input: AgentModelEndpoint, signal: AbortSignal): Promise<readonly string[]>;
  testConnection(input: AgentModelTest, signal: AbortSignal): Promise<void>;
}>;

export const agentModelSettingsKey = createServiceKey<AgentModelSettingsService>("app/agent-model-settings");
export const agentModelAccessKey = createServiceKey<AgentModelAccess>("app/agent-model-access");


export interface AiModelService {
  generateText(input: {
    prompt: string;
    model?: AgentModelSelection;
    onText?: (delta: string) => void;
    signal?: AbortSignal;
  }): Promise<{text: string}>;
}
export const aiModelKey = createServiceKey<AiModelService>("app/ai-model");

export const providerPresets = {
  openai: {name: "OpenAI", protocol: "responses", baseUrl: "https://api.openai.com/v1"},
  deepseek: {name: "DeepSeek", protocol: "chat-completions", baseUrl: "https://api.deepseek.com/v1"},
  anthropic: {name: "Claude", protocol: "anthropic", baseUrl: "https://api.anthropic.com/v1"},
  gemini: {name: "Gemini", protocol: "gemini", baseUrl: "https://generativelanguage.googleapis.com/v1beta"},
} as const;

export const modelProtocols = {
  responses: "Responses API", "chat-completions": "Chat Completions", anthropic: "Messages API", gemini: "GenerateContent",
} as const;

export function resolveAgentModel(settings: AgentModelSettings, model = settings.defaultModel) {
  const connection = settings.connections.find(c => c.id === model?.connectionId);
  const selected = connection?.models.find(m => m.id === model?.modelConfigId);
  if (!connection || !selected || !model) throw new AgentModelAccessError("model-unavailable");
  const {protocol, baseUrl, credentialRef} = connection;
  return {model, provider: connection.name, limit: selected.contextWindow ?? 32768, target: {modelId: selected.modelId, protocol, baseUrl, credentialRef}};
}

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
