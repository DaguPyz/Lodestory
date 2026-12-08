import {createServiceKey} from "./ServiceKey.js";

export type AgentModelProvider = "openai" | "custom";
export type AgentModelProtocol = "responses";

export type AgentModel = Readonly<{id: string; modelId: string}>;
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
  /** Provider model IDs returned by the endpoint's OpenAI-compatible models API. */
  listModels(input: AgentModelEndpoint, signal: AbortSignal): Promise<readonly string[]>;
  testConnection(input: AgentModelTest, signal: AbortSignal): Promise<void>;
}>;

export const agentModelSettingsKey = createServiceKey<AgentModelSettingsService>("app/agent-model-settings");
export const agentModelAccessKey = createServiceKey<AgentModelAccess>("app/agent-model-access");
