import {version as reactVersion} from "react";
import {isTauri} from "@tauri-apps/api/core";
import {tauriInvokeKey, type TauriInvokeService} from "@lodestory/sdk/tauri-invoke";
import type {Plugin} from "@lodestory/sdk";
import {pluginHostApiVersion, pluginPackagesKey, type DevelopmentBuildStatus, type DevelopmentPluginBuild, type ExternalCapability, type ImportedPluginPackage, type PluginPackagesService, type PreparedPluginPackage} from "@lodestory/sdk/plugin-packages";

type Compatibility = Readonly<{
  hostApi: string;
  react: string;
  capabilities: readonly ExternalCapability[];
}>;

export type PackageBridge = Readonly<{
  pick(): Promise<string | null>;
  pickDevelopmentFolder(): Promise<string | null>;
  list(): Promise<ImportedPluginPackage[]>;
  importPackage(path: string, compatibility: Compatibility): Promise<ImportedPluginPackage>;
  prepare(id: string, compatibility: Compatibility): Promise<PreparedPluginPackage>;
  setEnabled(id: string, enabled: boolean, explicitDisable?: boolean): Promise<void>;
  remove(id: string): Promise<void>;
  readDevelopmentStatus(folder: string): Promise<DevelopmentBuildStatus>;
  stageDevelopmentBuild(folder: string, revision: string, compatibility: Compatibility): Promise<DevelopmentPluginBuild>;
  prepareDevelopmentBuild(token: string, compatibility: Compatibility): Promise<PreparedPluginPackage>;
  releaseDevelopmentAssets(token: string): Promise<void>;
  discardDevelopmentBuild(token: string): Promise<void>;
  releaseAssets(id: string): Promise<void>;
}>;

function createDesktopBridge(ti: TauriInvokeService): PackageBridge {
  return {
    pick() {
      if (!isTauri()) return Promise.reject(new Error("请在 Lodestory 桌面应用中导入插件。"));
      return ti.invoke("pick_plugin_package");
    },
    pickDevelopmentFolder() {
      if (!isTauri()) return Promise.reject(new Error("插件开发模式只能在桌面应用中使用。"));
      return ti.invoke("pick_plugin_development_folder");
    },
    list() {
      if (!isTauri()) return Promise.reject(new Error("请在 Lodestory 桌面应用中查看插件。"));
      return ti.invoke("list_plugin_packages");
    },
    importPackage(path, compatibility) {return ti.invoke("import_plugin_package", {path, compatibility});},
    prepare(id, compatibility) {return ti.invoke("prepare_plugin_package", {id, compatibility});},
    setEnabled(id, enabled, explicitDisable = false) {return ti.invoke("set_plugin_enabled", {id, enabled, explicitDisable});},
    remove(id) {return ti.invoke("remove_plugin_package", {id});},
    readDevelopmentStatus(folder) {return ti.invoke("read_plugin_development_status", {folder});},
    stageDevelopmentBuild(folder, revision, compatibility) {return ti.invoke("stage_plugin_development_build", {folder, revision, compatibility});},
    prepareDevelopmentBuild(token, compatibility) {return ti.invoke("prepare_plugin_development_build", {token, compatibility});},
    releaseDevelopmentAssets(token) {return ti.invoke("release_plugin_development_assets", {token});},
    discardDevelopmentBuild(token) {return ti.invoke("discard_plugin_development_build", {token});},
    releaseAssets(id) {return ti.invoke("release_plugin_assets", {id});},
  };
}

/** Package management owns the external capability catalog; providers register their own contracts. */
export function createPluginPackagesPlugin(customBridge?: PackageBridge): Plugin {
  let active = false;
  let stopping = false;
  const capabilities = new Map<string, ExternalCapability>();
  const listeners = new Set<() => void>();
  const pending = new Set<Promise<unknown>>();
  function run<T>(operation: () => Promise<T>): Promise<T> {
    if (!active || stopping) return Promise.reject(new Error("插件包服务正在停止。"));
    const work = Promise.resolve().then(operation);
    pending.add(work);
    void work.finally(() => pending.delete(work)).catch(() => {});
    return work;
  }
  return {
    id: "plugin-packages", version: "0.1.0", requires: customBridge ? [] : [tauriInvokeKey], provides: [pluginPackagesKey],
    activate(context) {
      const bridge = customBridge ?? createDesktopBridge(context.get(tauriInvokeKey));
      active = true;
      stopping = false;
      const compatibility = (): Compatibility => ({hostApi: pluginHostApiVersion, react: reactVersion, capabilities: [...capabilities.values()]});
      const notify = () => {
        for (const listener of [...listeners]) {
          try {listener();} catch (error) {console.error("插件包列表通知失败。", error);}
        }
      };
      const importPath = (path: string) => {
        if (!path.trim()) return Promise.reject(new Error("插件包路径不能为空。"));
        if (stopping || !active) return Promise.reject(new Error("插件包服务正在停止，未导入插件。"));
        return bridge.importPackage(path, compatibility()).then(result => {
          notify();
          return result;
        });
      };
      const service: PluginPackagesService = {
        registerCapability(capability) {
          if (!active || stopping) throw new Error("插件包服务正在停止。");
          if (!capability.id.trim() || !capability.version.trim() || capabilities.has(capability.id)) {
            throw new Error(`外部能力声明无效或重复：${capability.id}`);
          }
          const registered = Object.freeze({...capability});
          capabilities.set(registered.id, registered);
          return () => {if (capabilities.get(registered.id) === registered) capabilities.delete(registered.id);};
        },
        hasCapability(id) {return capabilities.has(id);},
        list() {return run(() => bridge.list());},
        subscribe(listener) {
          if (!active || stopping) return () => {};
          listeners.add(listener);
          return () => {listeners.delete(listener);};
        },
        importFromPath(path) {return run(() => importPath(path));},
        importFromFile() {
          return run(async () => {
            const path = await bridge.pick();
            if (path === null) return null;
            return importPath(path);
          });
        },
        prepare(id) {return run(() => bridge.prepare(id, compatibility()));},
        setEnabled(id, enabled, explicitDisable) {return run(() => bridge.setEnabled(id, enabled, explicitDisable).then(notify));},
        remove(id) {
          return run(async () => {
            try {await bridge.remove(id);}
            finally {notify();}
          });
        },
        pickDevelopmentFolder() {return run(() => bridge.pickDevelopmentFolder());},
        readDevelopmentStatus(folder) {
          if (!active) return Promise.reject(new Error("插件包服务已停止。"));
          return bridge.readDevelopmentStatus(folder);
        },
        stageDevelopmentBuild(folder, revision) {
          return run(() => bridge.stageDevelopmentBuild(folder, revision, compatibility()));
        },
        prepareDevelopmentBuild(token) {return run(() => bridge.prepareDevelopmentBuild(token, compatibility()));},
        releaseDevelopmentAssets(token) {
          if (!active) return Promise.reject(new Error("插件包服务已停止。"));
          return bridge.releaseDevelopmentAssets(token);
        },
        discardDevelopmentBuild(token) {
          if (!active) return Promise.reject(new Error("插件包服务已停止。"));
          return bridge.discardDevelopmentBuild(token);
        },
        // Loaded plugins release resources after stop preparation has begun.
        releaseAssets(id) {
          if (!active) return Promise.reject(new Error("插件包服务已停止。"));
          return bridge.releaseAssets(id);
        },
      };
      context.onStop({
        async prepare() {stopping = true; await Promise.allSettled([...pending]);},
        cancel() {stopping = false;},
      });
      context.provide(pluginPackagesKey, Object.freeze(service));
    },
    async deactivate() {
      stopping = true;
      await Promise.allSettled([...pending]);
      active = false;
      capabilities.clear();
      listeners.clear();
    },
  };
}
