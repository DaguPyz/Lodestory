import {useState, useSyncExternalStore} from "react";
import type {Plugin} from "@lodestory/sdk";
import {agentCoreKey, agentPreferences} from "@lodestory/sdk/agent-core";
import {agentContextKey, type AgentReference} from "@lodestory/sdk/agent-context";
import {agentModelSettingsKey} from "@lodestory/sdk/agent-models";
import {agentWorkbenchKey} from "@lodestory/sdk/agent-workbench";
import {configKey, type ConfigService} from "@lodestory/sdk/config";
import {layoutKey} from "@lodestory/sdk/layout";
import {settingsKey} from "@lodestory/sdk/settings";
import {shortcutsKey, shortcutScopeIds} from "@lodestory/sdk/shortcuts";
import {workbenchKey} from "@lodestory/sdk/workbench";
import {Button, Textarea} from "@lodestory/ui";
import {AgentPanel, type PanelState} from "./AgentPanel";
import {windowConfig} from "./FloatingWindow";
import "./agent.css";

function Preferences({config}: {config: ConfigService}) {
  const [text, setText] = useState(() => config.getSnapshot(agentPreferences));
  const [notice, setNotice] = useState("");
  return <div className="agent-preferences">
    <p>适用于所有作品，从下一回合生效。单部作品的约定可以保存在工作台的「作品记忆」里。</p>
    <Textarea aria-label="创作偏好" rows={7} value={text} placeholder="例如，润色时保留人物称谓和原有叙事视角。"
      onChange={e => { setNotice(""); setText(e.target.value); }}/>
    <div><Button variant="primary" onClick={() => void config.set(agentPreferences, text)
      .then(() => setNotice("已保存"), () => setNotice("保存失败，请重试。"))}>保存更改</Button> <span role="status">{notice}</span></div>
  </div>;
}

export function createAgentWorkbenchPlugin(): Plugin {
  const removers: (() => void | Promise<void>)[] = [];
  return {
    id: "agent-workbench", version: "0.1.0",
    requires: [agentContextKey, agentCoreKey, agentModelSettingsKey, layoutKey, workbenchKey, settingsKey, shortcutsKey, configKey],
    provides: [agentWorkbenchKey],
    activate(context) {
      const layout = context.get(layoutKey);
      const workbench = context.get(workbenchKey);
      const projects = context.get(agentContextKey);
      const core = context.get(agentCoreKey);
      const models = context.get(agentModelSettingsKey);
      const settings = context.get(settingsKey);
      const shortcuts = context.get(shortcutsKey);
      const config = context.get(configKey);
      const entry = "agent-workbench.actions";
      const panels = new Map<string, PanelState>();
      const current = () => {
        const state = workbench.getSnapshot();
        return state.session && state.active && !state.busy ? panels.get(state.session.id) : undefined;
      };
      removers.push(config.register(windowConfig));
      removers.push(settings.registerSection({id: "agent.preferences", group: "Agent", title: "创作偏好", order: 51,
        render: () => <Preferences config={config}/>}));
      removers.push(context.track(workbench.registerParticipant({
        id: "agent-workbench",
        start({id}) {
          const project = projects.getProject(id);
          if (!project) throw new Error("会话尚未就绪。");
          const listeners = new Set<() => void>();
          let revision = 0;
          const panel: PanelState = {
            project, core, models, settings, config, view: "chat", visible: false, drafts: new Map(), pending: new Map(), unread: new Set(),
            subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
            revision: () => revision,
            refresh() { revision++; for (const fn of listeners) fn(); },
            show(open) {
              panel.visible = open;
              if (open) layout.show(entry);
              panel.refresh();
            },
          };
          panels.set(id, panel);
          const unsubscribe = core.subscribe(event => {
            if (event.projectSessionId !== id || panels.get(id) !== panel) return;
            const {sessionId, turn} = event;
            if (turn.status === "running") panel.pending.set(sessionId, event);
            else {
              panel.pending.delete(sessionId);
              if (!panel.visible || panel.view !== "chat" || project.getSnapshot().selected !== sessionId) panel.unread.add(sessionId);
            }
            panel.refresh();
          });
          return {dispose() { unsubscribe(); panels.delete(id); listeners.clear(); }};
        },
      })));
      const commandId = "agent-workbench.toggle";
      removers.push(shortcuts.registerCommand({id: commandId, title: "显示或收起 Agent", category: "工作台",
        enabled: () => !!current(), run: () => { const panel = current(); panel?.show(!panel.visible); }}));
      removers.push(shortcuts.registerBinding({id: commandId + ".default", commandId, scopeId: shortcutScopeIds.workbench,
        keys: "Mod+Shift+A", allowInInput: true}));
      context.provide(agentWorkbenchKey, {
        async addReference({projectSessionId, sourceId, title, text, documentRange}: AgentReference & {projectSessionId: string}) {
          const panel = current();
          if (!panel || panel.project.projectSessionId !== projectSessionId) throw new Error("引用不属于当前作品。");
          const selected = panel.project.getSnapshot().selected;
          const empty = selected ? undefined : panel.drafts.get("");
          const id = selected ?? await panel.project.create(empty?.selection ?? models.getSnapshot().defaultModel);
          if (panel !== current() || !panel.project.getSnapshot().sessions.some(s => s.id === id)) return;
          const draft = panel.drafts.get(id) ?? empty ?? {text: "", references: []};
          if (empty) panel.drafts.delete("");
          panel.view = "chat";
          panel.drafts.set(id, {...draft, references: [...draft.references, {sourceId, title, text, documentRange}]});
          panel.show(true);
        },
      });
      function Entry({active, layer}: {active: boolean; layer?: HTMLElement}) {
        const snapshot = useSyncExternalStore(workbench.subscribe, workbench.getSnapshot);
        const panel = snapshot.session && panels.get(snapshot.session.id);
        return panel ? <AgentPanel key={panel.project.projectSessionId} panel={panel} layer={layer} active={active && !snapshot.busy}/> : null;
      }
      removers.push(context.track(layout.registerContent({id: entry, title: "Agent", role: "actions", order: 100,
        render: ({active, floatingLayer}) => <Entry active={active} layer={floatingLayer}/>})));
    },
    async deactivate() {
      for (const remove of removers.splice(0).reverse()) await remove();
    },
  };
}
