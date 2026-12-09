import {commitAppSettings, readAppSettings, readBrowserSettings, writeBrowserSettings, type SettingsOverrides} from "../../platform/appSettings";

type Transform = (overrides: SettingsOverrides) => SettingsOverrides;

export function createDesktopConfigPersistence() {
  return {
    read: async () => (await readAppSettings()).document.overrides,
    async update(transform: Transform): Promise<void> {
      let {document} = await readAppSettings();
      for (let attempt = 0; attempt < 8; attempt++) {
        const overrides = transform(document.overrides);
        if (overrides === document.overrides) return;
        const result = await commitAppSettings({...document, overrides});
        if (result.committed) return;
        document = result.document;
      }
      throw new Error("设置正被其他窗口更新，请重试。");
    },
  };
}

/** Browser previews still run without access to the desktop configuration directory. */
export function createBrowserConfigPersistence() {
  const read = () => typeof window === "undefined" ? {} : readBrowserSettings(window.localStorage);
  return {
    read,
    async update(transform: Transform): Promise<void> {
      const current = read();
      const next = transform(current);
      if (next === current) return;
      if (typeof window === "undefined") throw new Error("Configuration persistence is unavailable.");
      writeBrowserSettings(window.localStorage, next);
    },
  };
}
