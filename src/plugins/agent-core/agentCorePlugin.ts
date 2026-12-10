import {Channel, isTauri} from "@tauri-apps/api/core";
import {tauriInvokeKey, type TauriInvokeService} from "@lodestory/sdk/tauri-invoke";
import type {Plugin} from "@lodestory/sdk";
import {
  AgentModelAccessError, agentModelAccessKey, type AgentModelAccess, type AgentModelAccessErrorCode, type AgentModelEndpoint,
} from "@lodestory/sdk/agent-models";

const errorCodes: ReadonlySet<unknown> = new Set<AgentModelAccessErrorCode>([
  "unavailable", "invalid-address", "invalid-key", "missing-key", "credential-unavailable",
  "authentication", "permission-denied", "not-found", "model-unavailable", "invalid-request", "rate-limit",
  "quota-exceeded", "network", "timeout", "invalid-response", "provider-error", "cancelled",
]);

function accessError(cause: unknown, fallback: AgentModelAccessErrorCode) {
  if (cause && typeof cause === "object") {
    const {code, details} = cause as Record<string, unknown>;
    const {httpStatus, providerCode, providerMessage} = details && typeof details === "object"
      ? details as Record<string, unknown>
      : {};
    if (errorCodes.has(code) && typeof httpStatus === "number" && Number.isInteger(httpStatus)
      && httpStatus >= 100 && httpStatus <= 599) {
      return new AgentModelAccessError(code as AgentModelAccessErrorCode, {
        httpStatus,
        providerCode: typeof providerCode === "string" ? providerCode : undefined,
        providerMessage: typeof providerMessage === "string" ? providerMessage : undefined,
      });
    }
    if (errorCodes.has(code)) return new AgentModelAccessError(code as AgentModelAccessErrorCode);
  }
  return new AgentModelAccessError(errorCodes.has(cause) ? cause as AgentModelAccessErrorCode : fallback);
}

function requestModel<T>(ti: TauriInvokeService, command: string, input: AgentModelEndpoint, signal: AbortSignal, readResult: (outcome: unknown) => T): Promise<T> {
  if (signal.aborted) return Promise.reject(new AgentModelAccessError("cancelled"));
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    let started = false;
    const cancelNative = () => { void ti.invoke("cancel_agent_model_request", {id}).catch(() => {}); };
    const abort = () => {
      if (started) cancelNative();
      reject(new AgentModelAccessError("cancelled"));
    };
    const result = new Channel<unknown>(outcome => {
      signal.removeEventListener("abort", abort);
      try { resolve(readResult(outcome)); }
      catch (error) { reject(error); }
    });
    signal.addEventListener("abort", abort, {once: true});
    void ti.invoke(command, {id, input, result}).then(() => {
      started = true;
      if (signal.aborted) cancelNative();
    }, error => {
      result.onmessage = () => {};
      signal.removeEventListener("abort", abort);
      reject(accessError(error, "provider-error"));
    });
  });
}

function createDesktopModelAccess(ti: TauriInvokeService): AgentModelAccess {
  const available = isTauri();
  async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
    if (!available) throw new AgentModelAccessError("unavailable");
    try { return await ti.invoke<T>(command, args); }
    catch (error) { throw accessError(error, "credential-unavailable"); }
  }
  return Object.freeze({
    available,
    storeCredential: (baseUrl, apiKey) => call<string>("store_agent_model_credential", {baseUrl, apiKey}),
    removeCredential: reference => call<void>("remove_agent_model_credential", {reference}),
    async listModels(input, signal) {
      if (!available) throw new AgentModelAccessError("unavailable");
      return requestModel(ti, "start_agent_model_list", input, signal, outcome => {
        if (Array.isArray(outcome) && outcome.every(id => typeof id === "string")) return outcome;
        throw accessError(outcome, "invalid-response");
      });
    },
    async testConnection(input, signal) {
      if (!available) throw new AgentModelAccessError("unavailable");
      return requestModel(ti, "start_agent_model_test", input, signal, outcome => {
        if (outcome !== null) throw accessError(outcome, "provider-error");
      });
    },
  });
}

/** The model transport can be used before the full Agent turn runtime is assembled. */
export function createAgentCorePlugin(): Plugin {
  return {
    id: "agent-core", version: "0.1.0", requires: [tauriInvokeKey], provides: [agentModelAccessKey],
    activate(context) { context.provide(agentModelAccessKey, createDesktopModelAccess(context.get(tauriInvokeKey))); },
  };
}
