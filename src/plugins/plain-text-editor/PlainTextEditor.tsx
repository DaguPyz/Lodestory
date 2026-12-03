import type {I18nService} from "@lodestory/sdk/i18n";
import {useTranslation} from "../../utils/useTranslation";
import {useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore} from "react";
import {createPortal} from "react-dom";
import {Button} from "@lodestory/ui";
import type {EditorProps} from "@lodestory/sdk/body-editor";
import {createPlainTextDriver, type PlainTextDriver, type SearchRequest} from "./plainTextDriver";
import {createHighlightCardStore, type HighlightCardStore} from "./highlightCardStore";
import {PlainTextHighlightCard} from "./PlainTextHighlightCard";
import {PlainTextSearchBar} from "./PlainTextSearchBar";
import "./plain-text-editor.css";

/** One document owns one input, viewport, text model and undo stack. */
export default function PlainTextEditor(props: EditorProps & {i18n?: I18nService; cardStore?: HighlightCardStore}) {
  const t = useTranslation(props.i18n);
  const translator = useRef(t);
  translator.current = t;
  const mount = useRef<HTMLDivElement>(null);
  const current = useRef(props);
  current.current = props;
  const driver = useRef<PlainTextDriver | undefined>(undefined);
  const accepted = useRef(props.content);
  const observedProp = useRef(props.content);
  const [search, setSearch] = useState<SearchRequest>();
  const [localCards] = useState(() => createHighlightCardStore());
  const cardStore = props.cardStore ?? localCards;
  const documentKey = cardStore.key(props.documentId, props.persistentId);
  const cards = useSyncExternalStore(cardStore.subscribe, () => cardStore.get(documentKey));
  const cardError = useSyncExternalStore(cardStore.subscribe, cardStore.getError);

  useLayoutEffect(() => {
    if (props.persistentId) cardStore.assign(props.documentId, props.persistentId);
  }, [cardStore, props.documentId, props.persistentId]);

  useLayoutEffect(() => {
    const instance = driver.current;
    if (!instance) return;
    instance.setReadOnly(props.readOnly || !props.active);
    instance.setCompletion(props.completion);
    instance.setHighlights(props.active ? props.highlights : undefined);
    if (!props.active) instance.clearSearchMatch();
    if (props.content !== observedProp.current) {
      observedProp.current = props.content;
      if (props.content !== accepted.current) {
        instance.replaceContent(props.content);
        accepted.current = props.content;
      }
    }
  }, [props.content, props.readOnly, props.active, props.completion, props.highlights]);

  useLayoutEffect(() => {
    driver.current?.setInputLabel(t("纯文本正文"));
  }, [t]);

  useEffect(() => {
    const root = mount.current;
    if (!root) return;
    let alive = true;
    let instance: PlainTextDriver | undefined;
    try {
      if (current.current.format !== "plain-text") throw new Error("纯文本编辑器仅支持 TXT 文档。");
      accepted.current = current.current.content;
      observedProp.current = current.current.content;
      instance = createPlainTextDriver(root, accepted.current, {
        onChange(content) {
          if (!alive || current.current.readOnly || !current.current.active) return;
          accepted.current = content;
          current.current.onChange(content);
        },
        onError(error) { if (alive) current.current.onError(error); },
        onOpenSearch(request) { if (alive && current.current.active) setSearch(request); },
        onInspect(inspection) {
          if (!alive || !current.current.active) return;
          const state = current.current;
          const store = state.cardStore ?? localCards;
          store.open(store.key(state.documentId, state.persistentId), inspection);
        },
      });
      driver.current = instance;
      instance.setReadOnly(current.current.readOnly || !current.current.active);
      instance.setInputLabel(translator.current("纯文本正文"));
      instance.setCompletion(current.current.completion);
      instance.setHighlights(current.current.active ? current.current.highlights : undefined);
      current.current.onReady({
        focus() { if (alive && current.current.active) instance?.focus(); },
        getContextMenuActions(target) {
          if (!alive || !instance || !current.current.active) return [];
          const preview = target && instance.getContextMenuPreview(target);
          const actions = preview ? preview.getContextMenuActions?.() ?? [] : [];
          if (!instance.canComplete()) return actions;
          return [{id: "show-completion", label: translator.current("显示补全"), restoreFocus: false, run: () => instance?.openCompletion()}, ...actions];
        },
        revealSearchRange(target) {
          if (!alive || !instance || !current.current.active || instance.getContent() !== target.text
            || target.start < 0 || target.end <= target.start || target.end > target.text.length) return false;
          instance.setSelection(target.start, target.end, true, "center");
          instance.focus();
          return true;
        },
        flushContent(currentContent?: string) {
          if (!alive || !instance) throw new Error("纯文本编辑器已关闭。");
          if (currentContent !== undefined && currentContent !== accepted.current) {
            instance.replaceContent(currentContent);
            accepted.current = currentContent;
          }
          return instance.flushContent();
        },
      });
    } catch (reason) {
      instance?.destroy();
      current.current.onError(reason instanceof Error ? reason : new Error(String(reason)));
    }
    return () => {
      alive = false;
      if (driver.current === instance) driver.current = undefined;
      current.current.onReady(null);
      instance?.destroy();
    };
  }, [localCards, props.documentId, props.format]);

  function closeSearch() {
    setSearch(undefined);
    driver.current?.clearSearchMatch();
    if (props.active) driver.current?.focus();
  }

  const cardLayer = props.active && cards.length > 0 ?
    <div className="plain-text-highlight-cards">
      {cards.map(data => <PlainTextHighlightCard t={t} key={data.key} data={data} highlights={props.highlights}
        front={cards[cards.length - 1].key === data.key}
        onRaise={() => cardStore.raise(documentKey, data.key)}
        onMove={position => cardStore.move(documentKey, data.key, position)} onClose={() => {
          cardStore.close(documentKey, data.key);
          driver.current?.focus();
        }} />)}
    </div> : null;

  return <div className="plain-text-editor" data-document-id={props.documentId} onKeyDown={event => {
    if (search && event.key === "Escape" && !event.defaultPrevented
      && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
      event.preventDefault();
      closeSearch();
    }
  }}>
    {props.active && props.persistentId && cardError && <div className="plain-text-card-error" role="alert">
      <span>{t("无法保存或恢复卡片位置。")} {cardError}</span>
      <Button variant="ghost" onClick={() => void cardStore.load()}>{t("重试")}</Button>
    </div>}
    <PlainTextSearchBar t={t} request={search} driver={driver} readOnly={props.readOnly || !props.active} onClose={closeSearch} />
    <div className="plain-text-work-area">
      <div className="plain-text-document" ref={mount} />
      {cardLayer && (props.floatingLayer ? createPortal(cardLayer, props.floatingLayer) : cardLayer)}
    </div>
  </div>;
}
