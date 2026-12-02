import {PluginStopCancelledError, type Plugin} from "@lodestory/sdk";
import {workbenchKey} from "@lodestory/sdk/workbench";
import {uiKey} from "@lodestory/sdk/ui";
import {layoutKey} from "@lodestory/sdk/layout";
import {themeKey} from "@lodestory/sdk/theme";
import {errorUiKey} from "@lodestory/sdk/error";
import {windowShellKey} from "@lodestory/sdk/window-shell";
import {shortcutsKey, shortcutScopeIds} from "@lodestory/sdk/shortcuts";
import {Icon} from "@lodestory/ui";
import {flushSync} from "react-dom";
import {appPages} from "../../app/pages";
import "../../styles.css";
import {WorkbenchPage} from "./WorkbenchPage";
import {WorkbenchLoadingStatus} from "./WorkbenchLoadingStatus";
import {createWorkbenchStore} from "./workbenchStore";

/** 编辑页面的项目协调器；不导入文档、文件树或正文编辑实现。 */
export function createWorkbenchPlugin(): Plugin {
  let cleanup: (() => Promise<void>) | undefined;
  return {
    id: "workbench",
    version: "0.1.0",
    requires: [uiKey, layoutKey, themeKey, errorUiKey, windowShellKey, shortcutsKey],
    provides: [workbenchKey],
    activate(context) {
      const ui = context.get(uiKey);
      const layout = context.get(layoutKey);
      const WindowShell = context.get(windowShellKey).View;
      const {ErrorBoundary} = context.get(errorUiKey);
      let removePage: (() => void) | undefined;
      let removeGuard: (() => void) | undefined;
      let removeWrapper: (() => void) | undefined;
      let removeStatus: (() => void) | undefined;
      let removeShortcutScope: (() => void) | undefined;
      let alive = true;
      let ready = false;
      const store = createWorkbenchStore(ui, {
        editorPage: appPages.editor, welcomePage: appPages.welcome,
        stopView: () => flushSync(() => ui.stopForApplication()),
        flushView: update => flushSync(update),
      });
      context.onStop({
        // Save and detach the project before any other contribution withdraws.
        withdrawOrder: -1000,
        async withdraw(scope) {
          if (scope === "application" && ready && !await store.shutdown()) {
            throw new PluginStopCancelledError();
          }
        },
      });
      cleanup = async () => {
        alive = false;
        const errors: unknown[] = [];
        for (const remove of [removePage, removeShortcutScope, removeStatus, removeGuard, removeWrapper]) {
          try { remove?.(); } catch (error) { errors.push(error); }
        }
        try { await store.dispose(); } catch (error) { errors.push(error); }
        if (errors.length) throw Object.assign(new Error("Workbench failed to stop."), {errors});
      };
      context.provide(workbenchKey, store.service);
      removeShortcutScope = context.get(shortcutsKey).registerScope({
        id: shortcutScopeIds.workbench, parentId: shortcutScopeIds.application,
        active() {
          const state = store.service.getSnapshot();
          return alive && !!state.session && state.active && !state.busy && !state.loading;
        },
      });
      removeStatus = context.track(layout.registerContent({
        id: "workbench.loading", title: "项目加载进度", role: "status", order: 100,
        icon: <Icon name="progress"/>,
        render: () => <WorkbenchLoadingStatus workbench={store.service}/>,
      }));
      removeGuard = context.track(ui.registerNavigationGuard({id: "workbench", prepare: store.prepareNavigation}));
      removePage = context.track(ui.registerPage({
        id: appPages.editor,
        render: ({active}) => <ErrorBoundary><WindowShell showBrowserTitlebar={false}>
          <WorkbenchPage workbench={store.service} layout={layout} active={active}/>
        </WindowShell></ErrorBoundary>,
      }));
      removeWrapper = context.track(ui.addWrapper({
        id: "workbench", order: 40, wrap: children => children,
        async prepare() {
          store.start();
          ready = true;
        },
      }));
    },
    async deactivate() {
      const stop = cleanup;
      cleanup = undefined;
      await stop?.();
    },
  };
}
