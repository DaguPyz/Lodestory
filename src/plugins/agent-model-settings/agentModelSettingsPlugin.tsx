import type {Plugin} from "@lodestory/sdk";
import {agentModelAccessKey, agentModelSettingsKey} from "@lodestory/sdk/agent-models";
import {configKey} from "@lodestory/sdk/config";
import {i18nKey} from "@lodestory/sdk/i18n";
import {settingsKey} from "@lodestory/sdk/settings";
import {AgentModelSettings, AgentModelSettingsFooter, AgentModelSettingsHeader} from "./AgentModelSettings";
import {agentModelSettingsConfig} from "./modelSettingsConfig";
import {createModelSettingsEditor} from "./modelSettingsEditor";

export function createAgentModelSettingsPlugin(): Plugin {
  let cleanup: (() => Promise<void>) | undefined;
  return {
    id: "agent-model-settings", version: "0.1.0",
    requires: [configKey, i18nKey, settingsKey, agentModelAccessKey], provides: [agentModelSettingsKey],
    activate(context) {
      const config = context.get(configKey);
      const access = context.get(agentModelAccessKey);
      const i18n = context.get(i18nKey);
      const settings = context.get(settingsKey);
      const removeConfig = config.register(agentModelSettingsConfig);
      let removeSection: (() => void) | undefined;
      let editor: ReturnType<typeof createModelSettingsEditor> | undefined;
      cleanup = async () => {
        try { removeSection?.(); }
        finally {
          try { await editor?.dispose(); }
          finally { removeConfig(); }
        }
      };
      const view = createModelSettingsEditor(config, access);
      editor = view;
      context.provide(agentModelSettingsKey, Object.freeze({
        getSnapshot: () => config.getSnapshot(agentModelSettingsConfig),
        subscribe: (listener: () => void) => config.subscribe(agentModelSettingsConfig, listener),
      }));
      removeSection = settings.registerSection({
        id: "agent.models", group: "Agent", title: "模型", heading: "模型配置", order: 50,
        render: () => <AgentModelSettings editor={view} i18n={i18n}/>,
        renderHeaderActions: () => <AgentModelSettingsHeader editor={view} i18n={i18n}/>,
        renderFooter: close => <AgentModelSettingsFooter close={close} editor={view} i18n={i18n}/>,
      });
    },
    async deactivate() {
      const stop = cleanup;
      cleanup = undefined;
      await stop?.();
    },
  };
}
