import { isTauri } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { ResolvedTheme, ThemeConfig, ThemePreference, ThemeType } from "@lodestory/sdk/theme";
import { isThemeType } from "./resolveTheme";
import { createThemeManager, isThemePreference } from "./themeManager";

const CHANNEL_NAME = "lodestory.appearance.settings";
// 跨插件重挂载仍串行调用同一个原生窗口，避免旧请求晚完成后覆盖新外观。
let nativeQueue: Promise<void> = Promise.resolve();

type PreferencePersistence = Readonly<{
  get(): ThemePreference;
  set(preference: ThemePreference): Promise<void>;
  subscribe(listener: () => void): () => void;
}>;

/** 每次插件激活创建独立状态；配色全部通过 registerTheme 登记。 */
export function createThemeStore(config: ThemeConfig, persistence: PreferencePersistence) {
  let stopSync: (() => void) | undefined;
  const defaultPreference: ThemePreference = { mode: "fixed", themeId: config.defaultThemeId };
  let channel: BroadcastChannel | null = null;
  let syncGeneration = 0;
  let syncing = false;
  let disposed = false;
  let saving: Promise<void> | undefined;

  function readSystemTheme(): ThemeType {
    try {
      return window.matchMedia("(prefers-color-scheme: light)").matches ? "light" : "dark";
    } catch {
      return "dark";
    }
  }

  const manager = createThemeManager(config, persistence.get(), readSystemTheme());

  function applyDocumentTheme(theme: ResolvedTheme | null) {
    const root = document.documentElement;
    if (!theme) {
      for (const name of Object.keys(appliedTheme?.cssVariables ?? {})) root.style.removeProperty(name);
      delete root.dataset.uiTheme;
      delete root.dataset.uiThemeId;
      root.style.removeProperty("color-scheme");
      return;
    }
    root.dataset.uiTheme = theme.type;
    root.dataset.uiThemeId = theme.id;
    for (const [name, value] of Object.entries(theme.cssVariables)) root.style.setProperty(name, value);
    root.style.colorScheme = theme.type;
    root.style.removeProperty("background-color");
  }
  const getThemeSnapshot = manager.getSnapshot;
  const subscribeTheme = manager.subscribe;
  const registerTheme = manager.registerTheme;

  // Only the native appearance depends on light/dark; DOM colors always follow the theme ID.
  function nativeAppearance() {
    const { preference, theme } = manager.getSnapshot();
    return preference.mode === "system" ? null : theme?.type ?? null;
  }
  let appliedTheme: ResolvedTheme | null = null;
  let appliedNativeAppearance: ThemeType | null = null;
  function applySnapshot() {
    if (!syncing) return;
    const theme = getThemeSnapshot().theme;
    if (theme !== appliedTheme) {
      applyDocumentTheme(theme);
      appliedTheme = theme;
    }
    const appearance = nativeAppearance();
    if (appearance !== appliedNativeAppearance) {
      appliedNativeAppearance = appearance;
      syncWindowTheme();
    }
  }
  const unsubscribeDocument = manager.subscribe(applySnapshot);

  // Serialize native calls and invalidate obsolete completions, including after unmount.
  function syncWindowTheme() {
    if (!isTauri() || !syncing) return;
    const generation = ++syncGeneration;
    const appearance = nativeAppearance();
    nativeQueue = nativeQueue.then(async () => {
      if (!syncing || generation !== syncGeneration) return;
      try {
        const appWindow = getCurrentWindow();
        await appWindow.setTheme(appearance);
        if (!syncing || generation !== syncGeneration) return;
        if (appearance === null) {
          const actual = await appWindow.theme();
          if (!syncing || generation !== syncGeneration) return;
          manager.setSystemType(isThemeType(actual) ? actual : readSystemTheme());
        }
        manager.setErrors({ windowError: false });
      } catch {
        if (syncing && generation === syncGeneration) manager.setErrors({ windowError: true });
      }
    });
  }

  function receivePreference(preference: ThemePreference, persistenceError = false) {
    manager.setPreference(preference, { persistenceError });
  }
  function savePreference(preference: ThemePreference) {
    if (disposed) return;
    receivePreference(preference);
    const write = Promise.resolve().then(() => persistence.set(preference)).then(() => false, () => true).then(persistenceError => {
      if (saving !== write) return;
      saving = undefined;
      if (disposed) return;
      receivePreference(preference, persistenceError);
      try { channel?.postMessage({preference, persistenceError}); }
      catch { /* Configuration subscriptions also receive successful saves. */ }
    });
    saving = write;
  }
  function setThemePreference(preference: ThemePreference) {
    manager.checkPreference(preference, true);
    savePreference(preference);
  }
  function retryTheme() {
    // Preserve an unavailable choice until its contributing plugin registers again.
    savePreference(getThemeSnapshot().preference);
    syncWindowTheme();
  }
  function whenNativeThemeReady() {
    return nativeQueue;
  }

  function startThemeSync() {
    if (syncing) return stopSync!;
    // 此时初始贡献已全部登记，才能校验保存的系统槽位及启动配置。
    try {
      if (!saving && !getThemeSnapshot().persistenceError) receivePreference(persistence.get());
      manager.checkPreference(getThemeSnapshot().preference, false);
    }
    catch { manager.setPreference(defaultPreference); }
    manager.setSystemType(readSystemTheme());
    manager.start();
    let stopped = false;
    let removeMediaListener: (() => void) | undefined;
    let removePreferenceListener: (() => void) | undefined;
    let unlistenNative: (() => void) | undefined;
    let localChannel: BroadcastChannel | null = null;
    syncing = true;
    // 先登记清理函数，平台 API 在初始化中抛错时也能释放已取得的资源。
    stopSync = () => {
      if (stopped) return;
      stopped = true;
      syncing = false;
      ++syncGeneration;
      removeMediaListener?.();
      removePreferenceListener?.();
      unlistenNative?.();
      if (localChannel) localChannel.onmessage = null;
      localChannel?.close();
      if (channel === localChannel) channel = null;
    };

    function handleSystemChange() {
      manager.setSystemType(readSystemTheme());
    }
    try {
      const media = window.matchMedia("(prefers-color-scheme: light)");
      if (typeof media.addEventListener === "function") {
        media.addEventListener("change", handleSystemChange);
        removeMediaListener = () => media.removeEventListener("change", handleSystemChange);
      } else {
        media.addListener(handleSystemChange);
        removeMediaListener = () => media.removeListener(handleSystemChange);
      }
    } catch { /* A missing system appearance API uses the dark fallback. */ }
    removePreferenceListener = persistence.subscribe(() => {
      if (saving || getThemeSnapshot().persistenceError) return;
      try { receivePreference(persistence.get()); }
      catch { receivePreference(defaultPreference); }
    });
    try {
      localChannel = new BroadcastChannel(CHANNEL_NAME);
      channel = localChannel;
      localChannel.onmessage = (event: MessageEvent<unknown>) => {
        if (stopped || saving) return;
        const data = event.data;
        if (typeof data !== "object" || data === null) return;
        const message = data as { preference?: unknown; persistenceError?: unknown };
        if (!isThemePreference(message.preference)) return;
        try {
          manager.checkPreference(message.preference, false);
          receivePreference(message.preference, message.persistenceError === true);
        } catch { /* A malformed preference from another window is ignored. */ }
      };
    } catch { /* Configuration subscriptions work without BroadcastChannel. */ }
    if (isTauri()) {
      void getCurrentWindow().onThemeChanged(({ payload }) => {
        if (!stopped && getThemeSnapshot().preference.mode === "system" && isThemeType(payload)) manager.setSystemType(payload);
      }).then(unlisten => {
        if (stopped) unlisten();
        else unlistenNative = unlisten;
      }).catch(() => { /* The media query remains the system appearance fallback. */ });
    }
    applyDocumentTheme(getThemeSnapshot().theme);
    appliedTheme = getThemeSnapshot().theme;
    appliedNativeAppearance = nativeAppearance();
    syncWindowTheme();
    return stopSync;
  }

  return {
    getThemeSnapshot, subscribeTheme, registerTheme, setThemePreference, retryTheme,
    whenNativeThemeReady, startThemeSync,
    dispose() {
      disposed = true;
      try {
        stopSync?.();
      } finally {
        unsubscribeDocument();
      }
      return saving;
    },
  };
}
