import type {ReactNode} from "react";
import type {MenuEntry} from "./context-menu.js";
import type {PluginContribution} from "./Plugin.js";
import {createServiceKey} from "./ServiceKey.js";

export type WorkbenchTabDetails = Readonly<{
  title: string;
  dirty?: boolean;
  disabled?: boolean;
}>;

/** A view of one item owned by the contributing plugin. */
export type WorkbenchTab = Readonly<{
  /** Stable within this source and the current project session. */
  id: string;
  icon?: ReactNode;
  /** Return null after the item has closed or been deleted. */
  getDetails(): WorkbenchTabDetails | null;
  /** Select the item and show its main content. */
  onActivate(): boolean | Promise<boolean>;
  /** Resolve true after any required save and close have succeeded. */
  onClose(): boolean | Promise<boolean>;
  getMenuItems?(): readonly MenuEntry[];
}>;

export type WorkbenchTabSource = Readonly<{
  id: string;
  /** The source's registered main layout content. */
  mainId: string;
  getActiveId(sessionId: string): string | null;
  getMenuItems?(sessionId: string): readonly MenuEntry[];
  getCloseShortcut?(): string | undefined;
}>;

export type WorkbenchTabRegistration = PluginContribution & Readonly<{
  /** Record a successfully opened item. Repeated calls for the same ID reuse its tab. */
  open(sessionId: string, tab: WorkbenchTab): void;
  /** Refresh title, availability and selection after a change in the source. */
  refresh(sessionId: string): void;
}>;

export type WorkbenchTabsService = Readonly<{
  /** Give the registration to context.track so tabs withdraw before the source stops. */
  registerSource(source: WorkbenchTabSource): WorkbenchTabRegistration;
}>;

export const workbenchTabsExternalCapability = Object.freeze({id: "app/workbench-tabs", version: "0.1.0"});
export const workbenchTabsKey = createServiceKey<WorkbenchTabsService>(workbenchTabsExternalCapability.id);
