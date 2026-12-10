import {invoke, isTauri} from "@tauri-apps/api/core";
import type {Plugin} from "@lodestory/sdk";
import {tauriInvokeKey, type TauriInvokeService, type TauriInvokeUnavailableError} from "@lodestory/sdk/tauri-invoke";

export function createTauriInvokePlugin(): Plugin {
  return {
    id: "tauri-invoke", version: "0.1.0", requires: [], provides: [tauriInvokeKey],
    activate(context) {
      const service: TauriInvokeService = {
        invoke(command, args, options) {
          if (isTauri()) return invoke(command, args, options);
          const error: TauriInvokeUnavailableError = Object.assign(
            new Error("当前环境不支持 Tauri 接口调用。"),
            {code: "TAURI_INVOKE_UNAVAILABLE"} as const,
          );
          return Promise.reject(error);
        },
      };
      context.provide(tauriInvokeKey, Object.freeze(service));
    },
  };
}
