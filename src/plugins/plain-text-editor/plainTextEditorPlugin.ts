import {createElement} from "react";
import type {EditorProps} from "@lodestory/sdk/body-editor";
import {i18nKey} from "@lodestory/sdk/i18n";
import type {Plugin} from "@lodestory/sdk";
import {bodyEditorKey} from "@lodestory/sdk/body-editor";
import {projectStorageKey} from "@lodestory/sdk/project-storage";
import {workbenchKey} from "@lodestory/sdk/workbench";
import {createHighlightCardStore, type HighlightCardStore} from "./highlightCardStore";

/** Registers the built-in editor dedicated to ordinary TXT documents. */
export function createPlainTextEditorPlugin(): Plugin {
  let removeEditor: (() => void) | undefined;
  let removeParticipant: (() => Promise<void>) | undefined;

  return {
    id: "plain-text-editor",
    version: "0.1.0",
    requires: [bodyEditorKey, i18nKey, workbenchKey, projectStorageKey],
    provides: [],
    activate(context) {
      const bodyEditor = context.get(bodyEditorKey);
      const i18n = context.get(i18nKey);
      const workbench = context.get(workbenchKey);
      const storage = context.get(projectStorageKey);
      const sessions = new Map<string, HighlightCardStore>();
      removeParticipant = context.track(workbench.registerParticipant({
        id: "plain-text-editor",
        async start(session) {
          const files = storage.getFiles(session.id);
          const cards = createHighlightCardStore(files ?? undefined);
          await cards.load();
          const unsubscribe = files?.subscribe(cards.resumeSave);
          sessions.set(session.id, cards);
          return {
            beforeLeave: cards.beforeLeave,
            dispose() { unsubscribe?.(); sessions.delete(session.id); cards.dispose(); },
          };
        },
      }));
      removeEditor = context.track(bodyEditor.registerEditor({
        id: "plain-text",
        formats: ["plain-text"],
        getText(content, format) {
          if (format !== "plain-text") throw new Error("TXT 编辑器无法读取此文档格式。");
          return content;
        },
        async load() {
          const {default: Editor} = await import("./PlainTextEditor");
          return {default: (props: EditorProps) => {
            const session = workbench.getSnapshot().session;
            return createElement(Editor, {...props, i18n, cardStore: session ? sessions.get(session.id) : undefined});
          }};
        },
      }));
    },
    async deactivate() {
      const remove = removeEditor;
      const stop = removeParticipant;
      removeEditor = undefined;
      removeParticipant = undefined;
      try { remove?.(); } finally { await stop?.(); }
    },
  };
}
