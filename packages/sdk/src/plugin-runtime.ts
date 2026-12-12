import {createServiceKey} from "./ServiceKey.js";
import type {Plugin} from "./Plugin.js";

/** Generic host lifecycle operations for plugins discovered after startup. */
export type PluginRuntimeService = {
  mount(plugin: Plugin): Promise<void>;
  /** Mount interdependent plugins together, without firing pluginsReady again. */
  mountAll(plugins: readonly Plugin[]): Promise<void>;
  unmount(id: string): Promise<void>;
  /** Only the explicitly listed plugins may stop. Outside dependents block the whole group. */
  unmountGroup(ids: readonly string[]): Promise<void>;
  /** The version recorded when the plugin mounted. */
  getPluginVersion(id: string): string | undefined;
};
export const pluginRuntimeKey = createServiceKey<PluginRuntimeService>("app/plugin-runtime");
