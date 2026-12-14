import {agentWorkbenchKey} from "@lodestory/sdk/agent-workbench";
import {documentsKey} from "@lodestory/sdk/documents";
import {createElement} from "react";
import type {EditorProps} from "@lodestory/sdk/body-editor";
import {i18nKey} from "@lodestory/sdk/i18n";
import type {Plugin} from "@lodestory/sdk";
import {bodyEditorKey} from "@lodestory/sdk/body-editor";
import {floatingCardsKey} from "@lodestory/sdk/floating-cards";
import {workbenchKey} from "@lodestory/sdk/workbench";

/** Registers the built-in editor dedicated to ordinary TXT documents. */
export function createPlainTextEditorPlugin(): Plugin {
  let removeEditor: (() => void) | undefined;

  return {
    id: "plain-text-editor",
    version: "0.1.0",
    requires: [bodyEditorKey, i18nKey, floatingCardsKey, workbenchKey, agentWorkbenchKey, documentsKey],
    provides: [],
    activate(context) {
      const bodyEditor = context.get(bodyEditorKey);
      const i18n = context.get(i18nKey);
      const floatingCards = context.get(floatingCardsKey);
      const agent = context.get(agentWorkbenchKey);
      const documents = context.get(documentsKey);
      const workbench = context.get(workbenchKey);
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
            const sessionId = workbench.getSnapshot().session?.id;
            const document = sessionId ? documents.getWorkspace(sessionId)?.getSnapshot().documents.find(d => d.id === props.documentId) : undefined;
            return createElement(Editor, {...props, i18n, floatingCards, sessionId, agent, fileName: document?.fileName, path: document?.path});
          }};
        },
      }));
    },
    deactivate() {
      const remove = removeEditor;
      removeEditor = undefined;
      remove?.();
    },
  };
}
