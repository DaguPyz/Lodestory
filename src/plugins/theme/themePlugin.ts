import {createElement} from "react";
import type {Plugin} from "@lodestory/sdk";
import {configKey, type ConfigItem} from "@lodestory/sdk/config";
import {uiKey} from "@lodestory/sdk/ui";
import {ThemeProvider} from "./ThemeProvider";
import {themeKey, themePreferenceConfigId, type ThemeConfig, type ThemePreference, type ThemeService} from "@lodestory/sdk/theme";
import {isThemePreference} from "./themeManager";
import {createThemeStore} from "./themeStore";
import themeConfig from "./theme-config.json";

/** 主题管理插件：提供平级主题目录、选择与同步；配色由独立主题数据提供。 */
export function createThemePlugin(config: ThemeConfig = themeConfig): Plugin {
    let stopThemeSync: (() => Promise<void> | undefined) | undefined;
    let removeUiWrapper: (() => void) | undefined;
    let removePreference: (() => void) | undefined;

    return {
        id: "theme",
        version: "0.1.0",
        requires: [uiKey, configKey],
        provides: [themeKey],

        activate(context) {
            const preferences = context.get(configKey);
            const item: ConfigItem<ThemePreference> = {
                id: themePreferenceConfigId, defaultValue: {mode: "fixed", themeId: config.defaultThemeId},
                effect: "live", validate: isThemePreference,
            };
            removePreference = preferences.register(item);
            // 先保存清理函数，后续初始化失败时 Core 仍能调用 deactivate 清理。
            const store = createThemeStore(config, {
                get: () => preferences.getSnapshot(item),
                set: preference => preferences.set(item, preference),
                subscribe: listener => preferences.subscribe(item, listener),
            });
            stopThemeSync = store.dispose;

            const service: ThemeService = {
                getSnapshot: store.getThemeSnapshot,
                subscribe: store.subscribeTheme,
                registerTheme: store.registerTheme,
                setPreference: store.setThemePreference,
                retry: store.retryTheme,
            };
            context.provide(themeKey, service);
            removeUiWrapper = context.track(context.get(uiKey).addWrapper({
                id: "theme",
                order: 20,
                async prepare() {
                    store.startThemeSync();
                    await store.whenNativeThemeReady();
                },
                wrap: (children) => createElement(ThemeProvider, {service, children}),
            }));
        },

        async deactivate() {
            const removeWrapper = removeUiWrapper;
            removeUiWrapper = undefined;
            // 先清空记录，使重复清理不会再次调用停止函数。
            const stop = stopThemeSync;
            stopThemeSync = undefined;
            const unregister = removePreference;
            removePreference = undefined;
            try {
                removeWrapper?.();
            } finally {
                try { await stop?.(); }
                finally { unregister?.(); }
            }
        },
    };
}
