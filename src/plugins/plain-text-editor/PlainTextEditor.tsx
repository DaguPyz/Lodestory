import type {AgentWorkbenchService} from "@lodestory/sdk/agent-workbench";
import type {I18nService} from "@lodestory/sdk/i18n";
import type {FloatingCardScope, FloatingCardsService} from "@lodestory/sdk/floating-cards";
import {useTranslation} from "../../utils/useTranslation";
import {useEffect, useLayoutEffect, useRef, useState} from "react";
import type {EditorProps} from "@lodestory/sdk/body-editor";
import {createPlainTextDriver, type PlainTextDriver, type SearchRequest} from "./plainTextDriver";
import {PlainTextSearchBar} from "./PlainTextSearchBar";
import "./plain-text-editor.css";

const documentCardScope = (document: Pick<EditorProps, "documentId" | "persistentId">): FloatingCardScope =>
  ({id: `document:${document.documentId}`, persistentId: document.persistentId});

function selectedRange(driver: PlainTextDriver) {
  const {anchor, head} = driver.getSelection();
  const start = Math.min(anchor, head), end = Math.max(anchor, head);
  // Select All includes the file signature. Keep it outside the editable passage.
  return {start: start === 0 && end > 0 && driver.getContent().startsWith("\uFEFF") ? 1 : start, end};
}

/** One document owns one input, viewport, text model and undo stack. */
export default function PlainTextEditor(props: EditorProps & {
  i18n?: I18nService;
  floatingCards: FloatingCardsService;
  sessionId?: string;
  fileName?: string;
  path?: string;
  agent: AgentWorkbenchService;
}) {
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
  const CardLayer = props.floatingCards.Layer;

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
        canInspect() {
          const {active, sessionId} = current.current;
          return alive && active && Boolean(sessionId);
        },
        onInspect(inspection) {
          const state = current.current;
          if (alive && state.active && state.sessionId) {
            state.floatingCards.open(state.sessionId, documentCardScope(state), inspection);
          }
        },
      });
      driver.current = instance;
      instance.setReadOnly(current.current.readOnly || !current.current.active);
      instance.setInputLabel(translator.current("纯文本正文"));
      instance.setCompletion(current.current.completion);
      instance.setHighlights(current.current.active ? current.current.highlights : undefined);
      current.current.onReady({
        focus() { if (alive && current.current.active) instance?.focus(); },
        textEditor: {
          getSelection() {
            if (!alive || !instance) throw new Error("纯文本编辑器已关闭。");
            return selectedRange(instance);
          },
          applyTextEdit({content, start, end, text}) {
            return !!(alive && instance && current.current.active && !current.current.readOnly
              && instance.applyTextEdit(content, start, end, text));
          },
        },
        getContextMenuActions(target) {
          if (!alive || !instance || !current.current.active || target?.closest(".plain-text-search")) return [];
          const preview = target && instance.getContextMenuPreview(target);
          const actions = [...preview?.getContextMenuActions?.() ?? []];
          const {start, end} = selectedRange(instance);
          const {agent, sessionId, persistentId, documentId, fileName, path} = current.current;
          if (sessionId && start !== end) {
            const text = instance.getContent().slice(start, end);
            actions.push({id: "reference-selection", label: "添加到 AI 会话", restoreFocus: false,
              run: () => agent.addReference({projectSessionId: sessionId, sourceId: persistentId ?? documentId,
                title: (fileName || "正文") + " · 选中正文", text, documentRange: path ? {path, start, end} : undefined})});
          }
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
  }, [props.documentId, props.format]);

  function closeSearch() {
    setSearch(undefined);
    driver.current?.clearSearchMatch();
    if (props.active) driver.current?.focus();
  }

  return <div className="plain-text-editor" data-document-id={props.documentId} data-can-inspect={Boolean(props.sessionId) || undefined}
    onKeyDown={event => {
    if (search && event.key === "Escape" && !event.defaultPrevented
      && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) {
      event.preventDefault();
      closeSearch();
    }
  }}>
    <PlainTextSearchBar t={t} request={search} driver={driver} readOnly={props.readOnly || !props.active} onClose={closeSearch} />
    <div className="plain-text-work-area">
      {props.sessionId && <CardLayer sessionId={props.sessionId} scope={documentCardScope(props)} active={props.active}
        floatingLayer={props.floatingLayer} source={props.highlights} onClose={() => driver.current?.focus()}/>}
      <div className="plain-text-document" ref={mount} />
    </div>
  </div>;
}
