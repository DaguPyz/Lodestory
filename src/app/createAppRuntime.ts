import type { Plugin, ServiceKey } from "@lodestory/sdk";
import { EngineCore, PluginBatchDeactivationError } from "../plugin-core";
import {pluginRuntimeKey} from "@lodestory/sdk/plugin-runtime";

/** 一次插件装配的运行实例；具体插件和能力由调用方选择。 */
export type AppRuntime = {
  /** 按共享标识查询插件已提供的能力。 */
  get<T>(key: ServiceKey<T>): T;
  /** 停用单个无依赖者的插件；检查或界面撤回失败时保留该插件。 */
  unmount(id: string): Promise<void>;
  /** 整组停用，组外仍有依赖者时拒绝。 */
  unmountGroup(ids: readonly string[]): Promise<void>;
  /** 卸载本次启动的插件；并发调用共享结果，准备失败后可重试。 */
  stop(): Promise<void>;
};

/** 创建内核并完成传入插件的初次启动；激活或启动通知失败时清理由内核负责。 */
export async function createAppRuntime(plugins: readonly Plugin[]): Promise<AppRuntime> {
  const core = new EngineCore();
  let stopping: Promise<void> | undefined;
  let started = false;
  const lifecycle: Plugin = {
    id: "app-plugin-runtime", version: "0.1.0", requires: [], provides: [pluginRuntimeKey],
    activate(context) {
      context.provide(pluginRuntimeKey, Object.freeze({
        mount(plugin: Plugin) {
          if (!started || stopping) return Promise.reject(new Error("Plugin runtime is not available."));
          return core.mount(plugin);
        },
        mountAll(plugins: readonly Plugin[]) {
          if (!started || stopping) return Promise.reject(new Error("Plugin runtime is not available."));
          return core.mountAll(plugins);
        },
        unmount(id: string) {
          if (!started || stopping) return Promise.reject(new Error("Plugin runtime is not available."));
          return core.unmount(id);
        },
        unmountGroup(ids: readonly string[]) {
          if (!started || stopping) return Promise.reject(new Error("Plugin runtime is not available."));
          return core.unmountGroup(ids);
        },
        getPluginVersion(id: string) {
          return core.getPluginVersion(id);
        },
      }));
    },
  };
  await core.start([lifecycle, ...plugins]);
  started = true;

  return {
    get<T>(key: ServiceKey<T>): T {
      return core.get(key);
    },
    unmount(id: string) {
      if (stopping) return Promise.reject(new Error("Application stopping or already stopped; plugin removal is unavailable."));
      return core.unmount(id);
    },
    unmountGroup(ids: readonly string[]) {
      if (stopping) return Promise.reject(new Error("Application stopping or already stopped; plugin removal is unavailable."));
      return core.unmountGroup(ids);
    },
    stop() {
      if (!stopping) {
        const attempt = Promise.resolve().then(() => core.unmountAll());
        stopping = attempt;
        void attempt.catch(error => {
          if (!(error instanceof PluginBatchDeactivationError) && stopping === attempt) stopping = undefined;
        });
      }
      return stopping;
    },
  };
}
