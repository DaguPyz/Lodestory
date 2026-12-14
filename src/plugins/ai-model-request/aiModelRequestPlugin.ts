import {configKey} from "@lodestory/sdk/config";
import {agentModelSettingsConfig} from "./modelSettingsConfig";
import {agentModelSettingsKey, aiModelKey, providerPresets, resolveAgentModel} from "@lodestory/sdk/agent-models";
import {Channel, isTauri} from "@tauri-apps/api/core";
import {tauriInvokeKey, type TauriInvokeService} from "@lodestory/sdk/tauri-invoke";
import type {Plugin} from "@lodestory/sdk";
import {
    AgentModelAccessError,
    agentModelAccessKey,
    type AgentModelAccess,
    type AgentModelAccessErrorCode,
    type AgentModelEndpoint,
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

function requestModel<T>(ti: TauriInvokeService, command: string, input: AgentModelEndpoint, signal: AbortSignal, readResult: (outcome: unknown) => T, onText?: (text: string) => void): Promise<T> {
    if (signal.aborted) return Promise.reject(new AgentModelAccessError("cancelled"));
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
        let started = false;
        const cancelNative = () => {
            void ti.invoke("cancel_agent_model_request", {id}).catch(() => {
            });
        };
        const abort = () => {
            result.onmessage = () => {
            };
            if (started) cancelNative();
            reject(new AgentModelAccessError("cancelled"));
        };
        const result = new Channel<unknown>(outcome => {
            if (signal.aborted) return;
            if (outcome && typeof outcome === "object" && "delta" in outcome && typeof outcome.delta === "string") {
                try {
                    onText?.(outcome.delta);
                } catch (error) {
                    result.onmessage = () => {
                    };
                    signal.removeEventListener("abort", abort);
                    cancelNative();
                    reject(error);
                }
                return;
            }
            result.onmessage = () => {
            };
            signal.removeEventListener("abort", abort);
            try {
                resolve(readResult(outcome));
            } catch (error) {
                reject(error);
            }
        });
        signal.addEventListener("abort", abort, {once: true});
        void ti.invoke(command, {id, input, result}).then(() => {
            started = true;
            if (signal.aborted) cancelNative();
        }, error => {
            result.onmessage = () => {
            };
            signal.removeEventListener("abort", abort);
            reject(accessError(error, "provider-error"));
        });
    });
}

function createDesktopModelAccess(ti: TauriInvokeService, saveSettings: AgentModelAccess["saveSettings"], signalFor: (signal: AbortSignal) => AbortSignal): AgentModelAccess {
    const available = isTauri();

    async function call<T>(command: string, args: Record<string, unknown>): Promise<T> {
        if (!available) throw new AgentModelAccessError("unavailable");
        try {
            return await ti.invoke<T>(command, args);
        } catch (error) {
            throw accessError(error, "credential-unavailable");
        }
    }

    return Object.freeze({
        available, saveSettings,
        storeCredential: (baseUrl, apiKey) => call<string>("store_agent_model_credential", {baseUrl, apiKey}),
        removeCredential: reference => call<void>("remove_agent_model_credential", {reference}),
        async listModels(input, signal) {
            if (!available) throw new AgentModelAccessError("unavailable");
            return requestModel(ti, "start_agent_model_list", input, signalFor(signal), outcome => {
                if (!Array.isArray(outcome) || !outcome.every(id => typeof id === "string")) {
                    throw accessError(outcome, "invalid-response");
                }
                // MiMo also lists speech-only models on the same /models endpoint.
                return input.baseUrl === providerPresets.mimo.baseUrl && input.protocol === providerPresets.mimo.protocol
                    ? outcome.filter(id => !/^mimo-.*-(?:asr|tts)(?:-|$)/iu.test(id)) : outcome;
            });
        },
        async testConnection(input, signal) {
            if (!available) throw new AgentModelAccessError("unavailable");
            return requestModel(ti, "start_agent_model_test", input, signalFor(signal), outcome => {
                if (outcome !== null) throw accessError(outcome, "provider-error");
            });
        },
    });
}

export function createAiModelRequestPlugin(): Plugin {
    let stop: (() => void) | undefined;
    return {
        id: "ai-model-request", version: "0.1.0", requires: [configKey, tauriInvokeKey],
        provides: [agentModelSettingsKey, agentModelAccessKey, aiModelKey],
        activate(context) {
            const config = context.get(configKey);
            const ti = context.get(tauriInvokeKey);
            const lifetime = new AbortController();
            const remove = config.register(agentModelSettingsConfig);
            stop = () => {
                lifetime.abort();
                remove();
            };
            const getSnapshot = () => config.getSnapshot(agentModelSettingsConfig);
            const signalFor = (signal?: AbortSignal) => signal
                ? AbortSignal.any([lifetime.signal, signal]) : lifetime.signal;
            const access = createDesktopModelAccess(ti, value => config.set(agentModelSettingsConfig, value), signalFor);
            context.provide(agentModelSettingsKey, {
                getSnapshot, subscribe: listener => config.subscribe(agentModelSettingsConfig, listener),
            });
            context.provide(agentModelAccessKey, access);
            context.provide(aiModelKey, {
                async generateText({prompt, model, signal, onText}) {
                    if (lifetime.signal.aborted || signal?.aborted) throw new AgentModelAccessError("cancelled");
                    if (!access.available) throw new AgentModelAccessError("unavailable");
                    const {target} = resolveAgentModel(getSnapshot(), model);
                    const input = {...target, prompt, stream: !!onText};
                    return requestModel(ti, "start_agent_model_generate", input, signalFor(signal), outcome => {
                        if (outcome && typeof outcome === "object" && "text" in outcome && typeof outcome.text === "string") {
                            return {text: outcome.text};
                        }
                        throw accessError(outcome, "invalid-response");
                    }, onText);
                },
            });
        },
        deactivate() {
            stop?.();
        },
    };
}
