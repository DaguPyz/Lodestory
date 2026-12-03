import {useSyncExternalStore} from "react";
import type {Plugin} from "@lodestory/sdk";
import {floatingCardsKey} from "@lodestory/sdk/floating-cards";
import {layoutKey, type LayoutContentContext} from "@lodestory/sdk/layout";
import {workbenchKey} from "@lodestory/sdk/workbench";

export const floatingCardsProbeId = "test-floating-cards-probe";

export function createFloatingCardsProbe(): Plugin {
  let remove: (() => void) | undefined;
  return {
    id: floatingCardsProbeId,
    version: "0.1.0",
    requires: [floatingCardsKey, layoutKey, workbenchKey],
    provides: [],
    activate(context) {
      const cards = context.get(floatingCardsKey);
      const workbench = context.get(workbenchKey);
      const scope = {id: floatingCardsProbeId};
      function Probe({active, floatingLayer}: LayoutContentContext) {
        const state = useSyncExternalStore(workbench.subscribe, workbench.getSnapshot, workbench.getSnapshot);
        const sessionId = state.session?.id;
        if (!sessionId) return null;
        return <>
          <button type="button" aria-label="从工作台预览林舟" disabled={!active || state.busy} onClick={event => {
            const {left, top, bottom} = event.currentTarget.getBoundingClientRect();
            cards.openAssets(sessionId, scope, ["40000000-0000-4000-8000-000000000001"], {left, top, bottom});
          }}>预览林舟</button>
          <cards.Layer sessionId={sessionId} scope={scope} active={active} floatingLayer={floatingLayer}/>
        </>;
      }
      remove = context.track(context.get(layoutKey).registerContent({
        id: scope.id, title: "卡片验证", role: "actions", render: props => <Probe {...props}/>,
      }));
    },
    deactivate() { remove?.(); remove = undefined; },
  };
}
