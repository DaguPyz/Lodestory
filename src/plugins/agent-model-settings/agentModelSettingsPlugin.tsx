import type {Plugin} from "@lodestory/sdk";
import {agentModelAccessKey, agentModelSettingsKey} from "@lodestory/sdk/agent-models";
import {i18nKey} from "@lodestory/sdk/i18n";
import {settingsKey} from "@lodestory/sdk/settings";
import {AgentModelSettings, AgentModelSettingsFooter, AgentModelSettingsHeader} from "./AgentModelSettings";
import {createModelSettingsEditor} from "./modelSettingsEditor";

export function createAgentModelSettingsPlugin(): Plugin {
  let cleanup: (() => Promise<void>) | undefined;
  return {
    id: "agent-model-settings", version: "0.1.0",
    requires: [agentModelSettingsKey, i18nKey, settingsKey, agentModelAccessKey], provides: [],
    activate(context) {
      const models = context.get(agentModelSettingsKey);
      const access = context.get(agentModelAccessKey);
      const i18n = context.get(i18nKey);
      const settings = context.get(settingsKey);
      let removeSection: (() => void) | undefined;
      let editor: ReturnType<typeof createModelSettingsEditor> | undefined;
      cleanup = async () => {
        try { removeSection?.(); }
        finally {
          await editor?.dispose();
        }
      };
      const view = createModelSettingsEditor(models, access);
      editor = view;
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
