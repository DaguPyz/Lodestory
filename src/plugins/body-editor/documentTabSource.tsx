import {isTauri} from "@tauri-apps/api/core";
import type {DocumentWorkspace, DocumentsService, OpenDocument} from "@lodestory/sdk/documents";
import type {I18nService} from "@lodestory/sdk/i18n";
import type {LayoutService} from "@lodestory/sdk/layout";
import {shortcutCommandIds, shortcutScopeIds, type ShortcutsService} from "@lodestory/sdk/shortcuts";
import type {WorkbenchService} from "@lodestory/sdk/workbench";
import type {WorkbenchTabRegistration, WorkbenchTabsService} from "@lodestory/sdk/workbench-tabs";
import {Icon} from "@lodestory/ui";
import {bodyEditorContentIds} from "./bodyEditorContentIds";

const tabId = (document: OpenDocument) => document.openId ?? document.id;

export function registerDocumentTabSource(
  tabs: WorkbenchTabsService, workbench: WorkbenchService, documents: DocumentsService,
  layout: LayoutService, i18n: I18nService, shortcuts: ShortcutsService,
) {
  const source = tabs.registerSource({
    id: "body-editor",
    mainId: bodyEditorContentIds.main,
    getActiveId(sessionId) {
      const snapshot = documents.getWorkspace(sessionId)?.getSnapshot();
      const document = snapshot?.documents.find(item => item.id === snapshot.activeId);
      return document ? tabId(document) : null;
    },
    getMenuItems(sessionId) {
      const snapshot = documents.getWorkspace(sessionId)?.getSnapshot();
      return [{
        id: "new-document", label: i18n.getSnapshot().t("新建文档"), icon: <Icon name="plus"/>,
        shortcut: shortcuts.getShortcut(shortcutCommandIds.newDocument),
        disabled: !isTauri() || !snapshot || snapshot.blocked || snapshot.creating,
        restoreFocus: false,
        onSelect: () => shortcuts.execute(shortcutCommandIds.newDocument, {sessionId}),
      }];
    },
    getCloseShortcut: () => shortcuts.getShortcut(shortcutCommandIds.closeDocument),
  });
  try {
    const removeScope = shortcuts.registerScope({
      id: shortcutScopeIds.document,
      parentId: shortcutScopeIds.workbench,
      active() {
        const {session, active, busy} = workbench.getSnapshot();
        const snapshot = session && documents.getWorkspace(session.id)?.getSnapshot();
        return active && !busy && layout.getSnapshot().shownIds.includes(bodyEditorContentIds.main)
          && !!snapshot && !snapshot.blocked && snapshot.activeId !== null;
      },
    });
    return {source, removeScope};
  } catch (error) {
    source();
    throw error;
  }
}

export function connectDocumentTabs(
  source: WorkbenchTabRegistration, sessionId: string, workspace: DocumentWorkspace, i18n: I18nService,
) {
  let previous: readonly OpenDocument[] | undefined;
  let documents = new Map<string, OpenDocument>();
  function sync() {
    const snapshot = workspace.getSnapshot();
    if (snapshot.documents !== previous) {
      previous = snapshot.documents;
      const before = documents;
      documents = new Map(snapshot.documents.map(document => [tabId(document), document]));
      for (const id of documents.keys()) {
        if (before.has(id)) continue;
        source.open(sessionId, {
          id, icon: <Icon name="file"/>,
          getDetails() {
            const document = documents.get(id);
            if (!document) return null;
            const current = workspace.getSnapshot();
            return {title: document.fileName, dirty: document.saveState !== "saved",
              disabled: current.blocked || current.deletingPath === document.path};
          },
          onActivate() {
            const document = documents.get(id);
            return !!document && workspace.select(document.id);
          },
          onClose() {
            const document = documents.get(id);
            return !!document && workspace.close(document.id);
          },
          getMenuItems() {
            const document = documents.get(id);
            return !document ? [] : [{
              id: "save", label: i18n.getSnapshot().t("保存"),
              disabled: workspace.getSnapshot().blocked || document.saveState === "saving",
              onSelect() {
                const current = documents.get(id);
                if (current && !workspace.getSnapshot().blocked) return workspace.save(current.id);
              },
            }];
          },
        });
      }
    }
    source.refresh(sessionId);
  }
  const unsubscribe = workspace.subscribe(sync);
  try { sync(); }
  catch (error) { unsubscribe(); throw error; }
  return unsubscribe;
}
