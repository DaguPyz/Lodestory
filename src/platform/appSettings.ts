import {invoke} from "@tauri-apps/api/core";
import type {ConfigValue} from "@lodestory/sdk/config";

export type SettingsOverrides = Readonly<Record<string, ConfigValue>>;
type SettingsDocument = Readonly<{schemaVersion: 1; revision: number; overrides: SettingsOverrides}>;
type SettingsSnapshot = Readonly<{exists: boolean; document: SettingsDocument}>;
type SettingsCommit = SettingsSnapshot & Readonly<{committed: boolean}>;

export function readAppSettings() {
  return invoke<SettingsSnapshot>("read_app_settings");
}

export function commitAppSettings(document: SettingsDocument) {
  return invoke<SettingsCommit>("commit_app_settings", {document});
}

const browserSettingsKey = "lodestory.config-overrides";

export function readBrowserSettings(storage: Storage): SettingsOverrides {
  const raw = storage.getItem(browserSettingsKey);
  if (raw === null) return {};
  const parsed = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new TypeError("Saved configuration must be an object.");
  return parsed;
}

export function writeBrowserSettings(storage: Storage, overrides: SettingsOverrides): void {
  storage.setItem(browserSettingsKey, JSON.stringify(overrides));
}
