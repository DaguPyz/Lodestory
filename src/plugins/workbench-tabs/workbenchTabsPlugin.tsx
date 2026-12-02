import {flushSync} from "react-dom";
import type {Plugin} from "@lodestory/sdk";
import {contextMenuKey} from "@lodestory/sdk/context-menu";
import {i18nKey} from "@lodestory/sdk/i18n";
import {layoutKey} from "@lodestory/sdk/layout";
import {pluginPackagesKey} from "@lodestory/sdk/plugin-packages";
import {workbenchKey} from "@lodestory/sdk/workbench";
import {workbenchTabsExternalCapability, workbenchTabsKey} from "@lodestory/sdk/workbench-tabs";
import {Icon} from "@lodestory/ui";
import {createWorkbenchTabsStore, type WorkbenchTabsStore} from "./workbenchTabsStore";
import {WorkbenchTabs} from "./WorkbenchTabs";
import "./workbench-tabs.css";

export function createWorkbenchTabsPlugin(): Plugin {
  let store: WorkbenchTabsStore | undefined;
  let removeContent: (() => void) | undefined;
  let removeParticipant: (() => Promise<void>) | undefined;
  let removeCapability: (() => void) | undefined;
  return {
    id: "workbench-tabs",
    version: "0.1.0",
    requires: [workbenchKey, layoutKey, contextMenuKey, i18nKey, pluginPackagesKey],
    provides: [workbenchTabsKey],
    activate(context) {
      const workbench = context.get(workbenchKey);
      const layout = context.get(layoutKey);
      const contextMenus = context.get(contextMenuKey);
      const i18n = context.get(i18nKey);
      const packages = context.get(pluginPackagesKey);
      const tabs = createWorkbenchTabsStore(workbench, layout, remove => flushSync(remove));
      store = tabs;
      context.provide(workbenchTabsKey, tabs.service);
      removeParticipant = context.track(workbench.registerParticipant({
        id: "workbench-tabs",
        start: session => ({dispose: tabs.startSession(session.id)}),
      }));
      removeContent = context.track(layout.registerContent({
        id: "workbench-tabs.tabs",
        title: "工作台页签",
        role: "tabs",
        icon: <Icon name="tabs"/>,
        render: ({active}) => <WorkbenchTabs active={active} store={tabs} i18n={i18n} contextMenus={contextMenus}/>,
      }));
      removeCapability = packages.registerCapability(workbenchTabsExternalCapability);
    },
    async deactivate() {
      const remove = removeContent;
      removeContent = undefined;
      const unregister = removeParticipant;
      removeParticipant = undefined;
      try {
        try { remove?.(); }
        finally { await unregister?.(); }
      } finally {
        try { store?.dispose(); }
        finally {
          store = undefined;
          const unregisterCapability = removeCapability;
          removeCapability = undefined;
          unregisterCapability?.();
        }
      }
    },
  };
}
