import {createServiceKey} from "./ServiceKey.js";

export type TauriInvokeArgs = Record<string, unknown> | number[] | ArrayBuffer | Uint8Array;

export interface TauriInvokeOptions {
  headers: HeadersInit;
}

export interface TauriInvokeService {
  invoke<TResult = unknown>(command: string, args?: TauriInvokeArgs, options?: TauriInvokeOptions): Promise<TResult>;
}

export interface TauriInvokeUnavailableError extends Error {
  readonly code: "TAURI_INVOKE_UNAVAILABLE";
}

export type TauriCommandError = {
  code: string;
  message: string;
  details?: Record<string, unknown>;
};

export function getTauriErrorMessage(error: unknown): string | undefined {
  if (typeof error === "string") return error;
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") return error.message;
}

export const tauriInvokeKey = createServiceKey<TauriInvokeService>("app/tauri-invoke");
