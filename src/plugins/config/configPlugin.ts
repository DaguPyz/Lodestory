import {tauriInvokeKey} from "@lodestory/sdk/tauri-invoke";
import {isTauri} from "@tauri-apps/api/core";
import type {Plugin} from "@lodestory/sdk";
import {configKey} from "@lodestory/sdk/config";
import {pluginsReady} from "../../plugin-core";
import {createBrowserConfigPersistence, createDesktopConfigPersistence, type SettingsOverrides} from "./configPersistence";
import {createConfigStore, equalValue} from "./configStore";
import applicationConfig from "./config.json";

/** 独立提供配置数据，不依赖 UI 或让 app 传入业务配置。 */
export function createConfigPlugin(): Plugin {
    let cleanup: (() => Promise<void>) | undefined;
    return {
        id: "config", version: "0.1.0", requires: [tauriInvokeKey], provides: [configKey],
        async activate(context) {
            const desktop = isTauri();
            const persistence = desktop ? createDesktopConfigPersistence(context.get(tauriInvokeKey)) : createBrowserConfigPersistence();
            let saved: SettingsOverrides = {};
            try {
                saved = await persistence.read();
            } catch (error) {
                console.warn("Could not load saved configuration; using application defaults.", error);
            }
            const store = createConfigStore({
                baseValues: applicationConfig,
                userValues: saved,
                async persist(_values, {id, previous, value}) {
                    await persistence.update(savedOverrides => {
                        const current = Object.prototype.hasOwnProperty.call(savedOverrides, id) ? savedOverrides[id] : undefined;
                        if (equalValue(current, value)) return savedOverrides;
                        if (desktop && !equalValue(current, previous)) throw new Error("该设置已在另一个窗口更改，请重新启动应用后再保存。");
                        const overrides = {...savedOverrides};
                        if (value === undefined) delete overrides[id];
                        else overrides[id] = value;
                        return overrides;
                    });
                },
            });
            cleanup = store.dispose;
            context.provide(configKey, store.service);
            context.on(pluginsReady, store.seal);
        },
        async deactivate() {
            const stop = cleanup;
            cleanup = undefined;
            await stop?.();
        },
    };
}
