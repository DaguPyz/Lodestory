import {useLayoutEffect, useSyncExternalStore} from "react";
import {createPortal} from "react-dom";
import type {FloatingCardAnchor, FloatingCardInspection, FloatingCardLayerProps, FloatingCardPreview, FloatingCardScope, FloatingCardsService} from "@lodestory/sdk/floating-cards";
import type {I18nService} from "@lodestory/sdk/i18n";
import {Button} from "@lodestory/ui";
import {useTranslation} from "../../utils/useTranslation";
import {FloatingCard} from "./FloatingCard";
import type {FloatingCardStore} from "./floatingCardStore";
import "./floating-cards.css";

export type FloatingCardSession = Readonly<{
  store: FloatingCardStore;
  previewAssets?(assetIds: readonly string[]): FloatingCardPreview;
}>;

function CardLayer({session, scope, active, source, floatingLayer, onClose, i18n}: Omit<FloatingCardLayerProps, "sessionId"> & {
  session: FloatingCardSession;
  i18n?: I18nService;
}) {
  const t = useTranslation(i18n);
  const {store, previewAssets} = session;
  const key = store.key(scope);
  const cards = useSyncExternalStore(store.subscribe, () => store.get(key));
  const error = useSyncExternalStore(store.subscribe, store.getError);

  useLayoutEffect(() => {
    if (scope.persistentId) store.assign(scope.id, scope.persistentId);
  }, [store, scope.id, scope.persistentId]);

  if (!active) return null;
  const layer = cards.length > 0 ? <div className="asset-floating-cards">
    {cards.map((card, index) => <FloatingCard key={card.key} t={t} data={card} source={source} restoreAssets={previewAssets}
      front={index === cards.length - 1} onRaise={() => store.raise(key, card.key)}
      onMove={point => store.move(key, card.key, point)} onClose={() => {
        store.close(key, card.key);
        onClose?.();
      }}/>)}
  </div> : null;
  return <>
    {scope.persistentId && error && <div className="asset-floating-card-error" role="alert">
      <span>{t("无法保存或恢复卡片位置。")} {error}</span>
      <Button variant="ghost" onClick={() => void store.load()}>{t("重试")}</Button>
    </div>}
    {layer && (floatingLayer ? createPortal(layer, floatingLayer) : layer)}
  </>;
}

export function createFloatingCardsService(getSession: (sessionId: string) => FloatingCardSession | undefined,
  canOpen: (sessionId: string) => boolean, i18n?: I18nService): FloatingCardsService {
  function open(sessionId: string, scope: FloatingCardScope, inspection: FloatingCardInspection) {
    if (!scope.id.trim() || !canOpen(sessionId)) return false;
    const store = getSession(sessionId)?.store;
    if (!store || !inspection.preview.getSnapshot().length) return false;
    store.open(store.key(scope), inspection);
    return true;
  }

  return Object.freeze({
    Layer(props: FloatingCardLayerProps) {
      const session = getSession(props.sessionId);
      return session ? <CardLayer key={props.sessionId} {...props} session={session} i18n={i18n}/> : null;
    },
    open,
    openAssets(sessionId: string, scope: FloatingCardScope, assetIds: readonly string[], anchor?: FloatingCardAnchor) {
      const preview = getSession(sessionId)?.previewAssets?.([...new Set(assetIds)].sort());
      return preview ? open(sessionId, scope, {preview, anchor}) : false;
    },
  });
}
