import type {Translate} from "@lodestory/sdk/i18n";
import {sourceText} from "../../utils/sourceText";
import {Component, useCallback, useEffect, useMemo, useRef, useState, type ComponentType, type ErrorInfo, type ReactNode} from "react";
import { Button, Icon } from "@lodestory/ui";
import type {OpenDocument} from "@lodestory/sdk/documents";
import type {EditorDefinition, EditorFormat, EditorHandle, EditorProps} from "@lodestory/sdk/body-editor";
import {ContextMenuRegion, type MenuEntry} from "../context-menu";
import {createEditorCallbackGuard, type EditorCallbackGuard} from "./editorCallbackGuard";

type ManuscriptMenuContext = Readonly<{documentId: string; target: Element | null}>;

export function Manuscript({t = sourceText, document, visible, active, readOnly = false, format, definition, connectSources, floatingLayer, onChange, onSave, onEditorReady}: {
  t?: Translate;
  document: OpenDocument;
  visible: boolean;
  active: boolean;
  readOnly?: boolean;
  format?: EditorFormat;
  definition?: Readonly<EditorDefinition>;
  connectSources?: (format: EditorFormat) => Pick<EditorProps, "completion" | "highlights">;
  floatingLayer?: HTMLElement;
  onChange: (content: string) => void;
  onSave: () => unknown | Promise<unknown>;
  onEditorReady: (documentId: string, handle: EditorHandle | null) => void;
}) {
  const handleRef = useRef<EditorHandle | null>(null);
  const [editorHandle, setEditorHandle] = useState<EditorHandle | null>(null);
  const handleGeneration = useRef(0);
  const latest = useRef({
    documentId: document.id, visible, active, readOnly, saveState: document.saveState,
    handle: handleRef.current, generation: handleGeneration.current, onSave,
  });
  latest.current = {
    documentId: document.id, visible, active, readOnly, saveState: document.saveState,
    handle: handleRef.current, generation: handleGeneration.current, onSave,
  };
  const ready = useCallback((handle: EditorHandle | null) => {
    if (handleRef.current !== handle) handleGeneration.current += 1;
    handleRef.current = handle;
    latest.current = {
      ...latest.current, handle, generation: handleGeneration.current,
    };
    setEditorHandle(handle);
    onEditorReady(document.id, handle);
  }, [document.id, onEditorReady]);
  const editorActive = active && visible;
  const sources = useMemo(() => format && connectSources?.(format), [connectSources, format]);
  const [, refreshMenu] = useState(0);
  useEffect(() => {
    if (editorActive && sources) return sources.highlights?.subscribe(() => refreshMenu(version => version + 1));
  }, [editorActive, sources]);

  const menuItems = ({documentId: contextDocumentId, target}: ManuscriptMenuContext): readonly MenuEntry<ManuscriptMenuContext>[] => {
    const current = latest.current;
    if (contextDocumentId !== current.documentId) return [];
    const actions = current.handle?.getContextMenuActions?.(target) ?? [];
    // Selections can change without a React render. Check actions when the menu is requested.
    if (!actions.length && target?.closest("input, textarea, [contenteditable='true']")) return [];
    const generation = current.generation;
    const handle = current.handle;
    const entries: MenuEntry<ManuscriptMenuContext>[] = [{
      id: "save", label: t("保存"),
      disabled: current.readOnly || current.saveState === "saving",
      onSelect: ({documentId: id}) => {
        const now = latest.current;
        if (id !== contextDocumentId || now.documentId !== contextDocumentId
          || !now.visible || !now.active || now.readOnly || now.saveState === "saving") return;
        return now.onSave();
      },
    }];
    if (actions.length) entries.push({id: "editor-actions-separator", type: "separator"});
    for (const action of actions) {
      entries.push({
        id: `editor:${generation}:${action.id}`,
        label: action.label,
        icon: action.icon,
        shortcut: action.shortcut,
        restoreFocus: action.restoreFocus,
        disabled: !current.visible || !current.active || current.readOnly || action.disabled,
        onSelect: ({documentId: id}) => {
          const now = latest.current;
          if (id !== contextDocumentId || now.documentId !== contextDocumentId
            || !now.visible || !now.active || now.readOnly
            || now.handle !== handle || now.generation !== generation) return;
          const liveAction = now.handle?.getContextMenuActions?.(target).find(candidate => candidate.id === action.id);
          if (!liveAction || liveAction.disabled) return;
          return liveAction.run();
        },
      });
    }
    return entries;
  };

  return (
    <ContextMenuRegion resolveContext={target => ({documentId: document.id, target})}
      label={t("{fileName}文稿操作", {values: {fileName: document.fileName}})}
      mode={editorHandle?.getContextMenuActions ? "custom" : undefined} items={menuItems}>
    <section
      className="editor-document"
      data-editor-scroll={definition?.scrollMode ?? "document"}
      id={"editor-document-" + document.id}
      hidden={!visible}
      aria-label={document.fileName}
      tabIndex={-1}
    >
      <article className="manuscript">
        {document.saveError && <div className="document-save-error" role="alert">
          <p className="project-error">{document.saveError}</p>
          <Button variant="ghost" disabled={readOnly || document.saveState === "saving"} onClick={onSave}>{t("重试保存")}</Button>
        </div>}
        {definition && format
          ? <EditorRuntime t={t} key={format + ":" + definition.id} definition={definition} documentId={document.id} format={format}
              persistentId={document.persistentId} floatingLayer={floatingLayer}
              content={document.content} readOnly={readOnly || !visible} active={editorActive}
              {...sources} onChange={onChange} onReady={ready}/>
          : <p className="editor-document-feedback" role="status">
              {format ? t("当前没有可用的编辑器实现。") : t("暂不支持该文档格式。")}
            </p>}
      </article>
    </section>
    </ContextMenuRegion>
  );
}

function EditorRuntime({t, definition, documentId, persistentId, floatingLayer, format, content, readOnly, active, completion, highlights, onChange, onReady}: {
  t: Translate;
  definition: Readonly<EditorDefinition>;
  documentId: string;
  persistentId?: string;
  floatingLayer?: HTMLElement;
  format: EditorFormat;
  content: string;
  readOnly: boolean;
  active: boolean;
  completion?: EditorProps["completion"];
  highlights?: EditorProps["highlights"];
  onChange: (content: string) => void;
  onReady: (handle: EditorHandle | null) => void;
}) {
  const [Editor, setEditor] = useState<ComponentType<EditorProps>>();
  const [error, setError] = useState<Error>();
  const [attempt, setAttempt] = useState(0);
  const callbacks = useRef({onChange, onReady});
  callbacks.current = {onChange, onReady};
  const activeToken = useRef<symbol | null>(null);
  const activeGuard = useRef<EditorCallbackGuard | null>(null);
  const loadEditor = definition.load;

  const invalidate = useCallback((token: symbol) => {
    if (activeToken.current !== token) return;
    const guard = activeGuard.current;
    if (guard?.token === token) guard.invalidate();
    activeToken.current = null;
    if (activeGuard.current === guard) activeGuard.current = null;
  }, []);

  const fail = useCallback((token: symbol, reason: Error) => {
    if (activeToken.current !== token) return;
    invalidate(token);
    setEditor(undefined);
    setError(reason);
  }, [invalidate]);

  useEffect(() => {
    const token = Symbol("body-editor-attempt");
    activeToken.current = token;
    const guard = createEditorCallbackGuard(token, candidate => activeToken.current === candidate, {
      onChange: content => callbacks.current.onChange(content),
      onReady: handle => callbacks.current.onReady(handle),
      onError: reason => fail(token, reason),
    });
    activeGuard.current = guard;
    setEditor(undefined);
    setError(undefined);
    void loadEditor().then(module => {
      if (activeToken.current === token) setEditor(() => module.default);
    }).catch(reason => {
      fail(token, asError(reason));
    });
    return () => invalidate(token);
  }, [loadEditor, attempt, fail, invalidate]);

  const retry = useCallback(() => {
    const token = activeToken.current;
    if (token) invalidate(token);
    setError(undefined);
    setEditor(undefined);
    setAttempt(value => value + 1);
  }, [invalidate]);
  if (error) return <div className="editor-document-feedback" role="alert">
    <p className="project-error">{t("编辑器加载或运行失败：{message}", {values: {message: t(error.message)}})}</p>
    <Button variant="ghost" onClick={retry}>{t("重试加载编辑器")}</Button>
  </div>;
  if (!Editor) return <p className="editor-document-feedback" role="status">{t("正在加载编辑器…")}</p>;

  const guard = activeGuard.current;
  if (!guard) return <p className="editor-document-feedback" role="status">{t("正在准备编辑器…")}</p>;
  const props: EditorProps = {
    documentId, format, content, readOnly, active, completion, highlights,
    ...(persistentId ? {persistentId} : {}),
    ...(floatingLayer ? {floatingLayer} : {}),
    onChange: guard.onChange,
    onReady: guard.onReady,
    onError: guard.onError,
  };
  return <EditorErrorBoundary t={t} key={attempt} onError={guard.onError}>
    <Editor {...props}/>
  </EditorErrorBoundary>;
}

class EditorErrorBoundary extends Component<{t: Translate; children: ReactNode; onError: (error: Error) => void}, {error?: Error}> {
  state: {error?: Error} = {};

  static getDerivedStateFromError(reason: unknown) {
    return {error: asError(reason)};
  }

  componentDidCatch(reason: Error, _info: ErrorInfo) {
    this.props.onError(asError(reason));
  }

  render() {
    if (this.state.error) {
      return <p className="editor-document-feedback" role="alert">{this.props.t("编辑器运行失败：{message}", {values: {message: this.props.t(this.state.error.message)}})}</p>;
    }
    return this.props.children;
  }
}

function asError(reason: unknown): Error {
  return reason instanceof Error ? reason : new Error(String(reason));
}

export function EmptyDocument({t, projectPath, onCreate, disabled}: {t: Translate; projectPath: string; onCreate: () => void; disabled: boolean}) {
  return (
    <ContextMenuRegion label={t("文稿工作区操作")} items={[
      {id: "new-document", label: t("新建文档"), icon: <Icon name="plus"/>, disabled, restoreFocus: false,
        onSelect: () => { if (!disabled) onCreate(); }},
    ]}>
    <section className="editor-empty" aria-labelledby="editor-empty-title" tabIndex={0}>
      <Icon name="book" size="brand"/>
      <h1 id="editor-empty-title" tabIndex={-1}>{t("作品已打开")}</h1>
      <p className="editor-project-path" title={projectPath}>{projectPath}</p>
      <p>{t("选择文档，或新建文档开始写作。")}</p>
      <Button variant="primary" onClick={onCreate} disabled={disabled}><Icon name="plus"/>{t("新建文档")}</Button>
    </section>
    </ContextMenuRegion>
  );
}
