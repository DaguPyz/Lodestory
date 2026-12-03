import {useLayoutEffect, useRef, useState, useSyncExternalStore} from "react";
import type {Plugin, PluginAsyncContribution, PluginContribution} from "@lodestory/sdk";
import {assetCatalogKey, type AssetCatalog} from "@lodestory/sdk/asset-catalog";
import {assetEditorKey} from "@lodestory/sdk/asset-editor";
import {assetRelationsKey, type AssetGraphFocus, type AssetGraphOrigin, type AssetRelationGraphView, type AssetRelationNetwork} from "@lodestory/sdk/asset-relations";
import {canvasKey} from "@lodestory/sdk/canvas";
import {i18nKey, type Translate} from "@lodestory/sdk/i18n";
import {layoutKey} from "@lodestory/sdk/layout";
import {workbenchKey} from "@lodestory/sdk/workbench";
import {workbenchTabsKey} from "@lodestory/sdk/workbench-tabs";
import {Button, Icon, SearchableSelect} from "@lodestory/ui";
import {useTranslation} from "../../utils/useTranslation";
import {AssetRelationGraph} from "./AssetRelationGraph";
import "./asset-relation-workspace.css";

const pluginId = "asset-relation-graph";
const mainId = "asset-relation-graph.main";
const tabId = "graph";
const title = "资产关系网";
const emptySubscribe = () => () => {};
const emptyCatalog = () => null;

function createGraphSession() {
  let snapshot: Readonly<{focusedAsset: AssetGraphFocus | null; origin: AssetGraphOrigin | null}> = Object.freeze({focusedAsset: null, origin: null});
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    navigate(focusedAsset: AssetGraphFocus | null, origin: AssetGraphOrigin | null = null) {
      if (snapshot.focusedAsset === focusedAsset && snapshot.origin === origin) return;
      snapshot = Object.freeze({focusedAsset, origin});
      for (const listener of [...listeners]) listener();
    },
    dispose() { listeners.clear(); },
  };
}

function GraphWorkspace({t, active, catalog, network, session, View, openAsset}: {
  t: Translate;
  active: boolean;
  catalog: AssetCatalog | null;
  network: AssetRelationNetwork | null;
  session: ReturnType<typeof createGraphSession>;
  View: AssetRelationGraphView;
  openAsset(assetId: string): boolean;
}) {
  const {focusedAsset, origin} = useSyncExternalStore(session.subscribe, session.getSnapshot, session.getSnapshot);
  const catalogSnapshot = useSyncExternalStore(catalog?.subscribe ?? emptySubscribe, catalog?.getSnapshot ?? emptyCatalog, emptyCatalog);
  const frame = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({width: 0, height: 0});

  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    function measure() {
      if (!node) return;
      const {clientWidth: width, clientHeight: height} = node;
      if (width && height) setSize(previous => previous.width === width && previous.height === height ? previous : {width, height});
    }
    measure();
    if (typeof ResizeObserver === "undefined") {
      window.addEventListener("resize", measure);
      return () => { window.removeEventListener("resize", measure); };
    }
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [active]);

  const assets = catalogSnapshot?.assets ?? [];
  const catalogReady = catalogSnapshot?.loaded && !catalogSnapshot.loading && !catalogSnapshot.blocked && !catalogSnapshot.error;
  return <div ref={frame} className="asset-relation-graph-frame" onKeyDown={event => {
    if (event.key !== "Escape" || event.defaultPrevented || event.nativeEvent.isComposing || !active || !focusedAsset?.previous) return;
    event.preventDefault();
    event.stopPropagation();
    session.navigate(focusedAsset.previous);
  }}>
    {focusedAsset ? size.width > 0 && <View active={active} size={size} catalog={catalog} network={network}
      focusedAsset={focusedAsset} origin={origin} onFocusAsset={(id, position) => session.navigate({id, previous: focusedAsset}, position)}
      onNavigate={target => session.navigate(target)}/>
      : <div className="asset-relation-graph-picker">
        <h2>{t("选择起点资产")}</h2>
        {catalogReady && assets.length > 0 ? <SearchableSelect value={null} disabled={!active}
          aria-label={t("选择起点资产")} placeholder={t("选择资产")} searchLabel={t("搜索资产")}
          options={assets.map(asset => ({value: asset.id, label: asset.name, searchText: `${asset.name} ${asset.description}`}))}
          onValueChange={openAsset}/>
          : <p role="status">{t(catalogSnapshot?.loading ? "正在读取资产…" : catalogReady ? "暂无资产，请先在资产管理中创建。" : "资产目录暂不可用")}</p>}
        {catalogSnapshot?.error && catalog && <Button variant="ghost" disabled={!active || catalogSnapshot.loading}
          onClick={() => void catalog.retry()}>{t("重试")}</Button>}
      </div>}
  </div>;
}

export function createAssetRelationGraphPlugin(): Plugin {
  const sessions = new Map<string, ReturnType<typeof createGraphSession>>();
  const contributions: PluginContribution[] = [];
  let removeParticipant: PluginAsyncContribution | undefined;
  let unsubscribeLocale: (() => void) | undefined;
  return {
    id: pluginId,
    version: "0.1.0",
    requires: [assetCatalogKey, assetEditorKey, assetRelationsKey, canvasKey, i18nKey, layoutKey, workbenchKey, workbenchTabsKey],
    provides: [],
    activate(context) {
      const catalogs = context.get(assetCatalogKey);
      const editor = context.get(assetEditorKey);
      const relations = context.get(assetRelationsKey);
      const canvas = context.get(canvasKey);
      const i18n = context.get(i18nKey);
      const layout = context.get(layoutKey);
      const workbench = context.get(workbenchKey);
      const View: AssetRelationGraphView = props => <AssetRelationGraph {...props} t={useTranslation(i18n)} canvas={canvas}/>;
      const icon = <Icon name="network"/>;
      const tabs = context.track(context.get(workbenchTabsKey).registerSource({
        id: pluginId, mainId,
        getActiveId: sessionId => sessions.get(sessionId)?.getSnapshot().focusedAsset ? tabId : null,
      }));
      contributions.push(tabs);
      unsubscribeLocale = i18n.subscribe(() => {
        const sessionId = workbench.getSnapshot().session?.id;
        if (sessionId) tabs.refresh(sessionId);
      });

      function canUseSession(sessionId: string) {
        const state = workbench.getSnapshot();
        return state.session?.id === sessionId && state.active && !state.busy && !state.loading;
      }

      function openAsset(sessionId: string, assetId: string) {
        const browse = sessions.get(sessionId);
        if (!browse || !canUseSession(sessionId)) return false;
        const catalog = catalogs.getCatalog(sessionId)?.getSnapshot();
        if (!catalog?.loaded || catalog.loading || catalog.blocked || catalog.error || !catalog.assets.some(asset => asset.id === assetId)) return false;
        layout.show(mainId);
        if (browse.getSnapshot().focusedAsset?.id !== assetId) browse.navigate({id: assetId, previous: null});
        tabs.open(sessionId, {
          id: tabId, icon,
          getDetails: () => browse.getSnapshot().focusedAsset ? {title: i18n.getSnapshot().t(title)} : null,
          onActivate() {
            if (!canUseSession(sessionId) || !browse.getSnapshot().focusedAsset) return false;
            layout.show(mainId);
            return true;
          },
          onClose() {
            if (!canUseSession(sessionId)) return false;
            if (layout.getSnapshot().shownIds.includes(mainId)) layout.hide(mainId);
            browse.navigate(null);
            return true;
          },
        });
        return true;
      }

      function GraphMain({active}: {active: boolean}) {
        const state = useSyncExternalStore(workbench.subscribe, workbench.getSnapshot, workbench.getSnapshot);
        const t = useTranslation(i18n);
        const sessionId = state.session?.id;
        const session = sessionId && sessions.get(sessionId);
        return sessionId && session ? <GraphWorkspace key={sessionId} t={t} View={View} session={session}
          active={active && state.active && !state.busy && !state.loading} catalog={catalogs.getCatalog(sessionId)}
          network={relations.getNetwork(sessionId)} openAsset={assetId => openAsset(sessionId, assetId)}/> : null;
      }

      removeParticipant = context.track(workbench.registerParticipant({
        id: pluginId,
        start({id}) {
          const session = createGraphSession();
          sessions.set(id, session);
          return {dispose() { sessions.delete(id); session.dispose(); }};
        },
      }));
      contributions.push(context.track(layout.registerContent({id: mainId, title, role: "main", order: 30, icon,
        render: ({active}) => <GraphMain active={active}/>,
      })));
      if (relations.graphView) contributions.push(context.track(relations.graphView.register(View)));
      if (editor.registerObjectAction) contributions.push(context.track(editor.registerObjectAction({
        id: pluginId, label: "查看关系网", icon, restoreFocus: false,
        onSelect: ({sessionId, assetId}) => openAsset(sessionId, assetId),
      })));
    },
    async deactivate() {
      const errors: unknown[] = [];
      try { unsubscribeLocale?.(); } catch (error) { errors.push(error); }
      unsubscribeLocale = undefined;
      for (const remove of contributions.splice(0).reverse()) {
        try { remove(); } catch (error) { errors.push(error); }
      }
      const unregister = removeParticipant;
      removeParticipant = undefined;
      try { await unregister?.(); } catch (error) { errors.push(error); }
      if (errors.length) throw Object.assign(new Error("Asset relation graph failed to stop."), {errors});
    },
  };
}
