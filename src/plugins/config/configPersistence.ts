import type {ConfigValue} from "@lodestory/sdk/config";
import type {TauriInvokeService} from "@lodestory/sdk/tauri-invoke";

export type SettingsOverrides = Readonly<Record<string, ConfigValue>>;
type SettingsDocument = Readonly<{schemaVersion: 1; revision: number; overrides: SettingsOverrides}>;
type SettingsSnapshot = Readonly<{exists: boolean; document: SettingsDocument}>;
type SettingsCommit = SettingsSnapshot & Readonly<{committed: boolean}>;

type Transform = (overrides: SettingsOverrides) => SettingsOverrides;

export function createDesktopConfigPersistence(ti: TauriInvokeService) {
  return {
    read: async () => (await ti.invoke<SettingsSnapshot>("read_app_settings")).document.overrides,
    async update(transform: Transform): Promise<void> {
      let {document} = await ti.invoke<SettingsSnapshot>("read_app_settings");
      for (let attempt = 0; attempt < 8; attempt++) {
        const overrides = transform(document.overrides);
        if (overrides === document.overrides) return;
        const result = await ti.invoke<SettingsCommit>("commit_app_settings", {document: {...document, overrides}});
        if (result.committed) return;
        document = result.document;
      }
      throw new Error("设置正被其他窗口更新，请重试。");
    },
  };
}
