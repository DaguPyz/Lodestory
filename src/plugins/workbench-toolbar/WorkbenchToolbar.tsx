import {useEffect, useId, useRef, useState, useSyncExternalStore} from "react";
import {Menu} from "@base-ui/react/menu";
import type {LayoutService} from "@lodestory/sdk/layout";
import type {I18nService} from "@lodestory/sdk/i18n";
import type {WorkbenchService} from "@lodestory/sdk/workbench";
import {shortcutCommandIds, type ShortcutsService} from "@lodestory/sdk/shortcuts";
import {BrandLogo, Button, IconButton, Icon, useInteractionRef} from "@lodestory/ui";
import {useContextMenus} from "../context-menu";
import type {ToolbarSnapshot, WorkbenchToolbarModel} from "./workbenchToolbarModel";
import {workbenchToolbarId} from "./workbenchToolbarIds";
import "./workbench-toolbar.css";

type ToolbarServices = {
  workbench: WorkbenchService;
  layout: LayoutService;
  models: ReadonlyMap<string, WorkbenchToolbarModel>;
  i18n: I18nService;
};

type MenuCloseReason = "dismiss" | "switch" | "action" | "lifecycle";

const pendingSnapshot: ToolbarSnapshot = Object.freeze({focusMode: false, restoreIds: Object.freeze([])});
const getPendingSnapshot = () => pendingSnapshot;
const subscribePending = () => () => {};

export function WorkbenchToolbar({workbench, layout, models, i18n, onSearch, active, shortcuts}: ToolbarServices & {active: boolean; onSearch(sessionId: string): void; shortcuts: ShortcutsService}) {
  const state = useSyncExternalStore(workbench.subscribe, workbench.getSnapshot, workbench.getSnapshot);
  useSyncExternalStore(shortcuts.subscribe, shortcuts.getSnapshot, shortcuts.getSnapshot);
  const session = state.session;
  const model = session ? models.get(session.id) : undefined;
  // Project identity is available before this plugin's session participant starts.
  // Keep the same toolbar visible throughout loading; only enable a ready session's actions.
  return session ? <ToolbarView key={session.id} model={model} layout={layout} i18n={i18n}
    projectName={session.project.name} onSearch={() => onSearch(session.id)} searchShortcut={shortcuts.getShortcut(shortcutCommandIds.projectSearch)}
    enabled={Boolean(model) && active && state.active && !state.busy && !state.loading}/> : null;
}

function ToolbarView({model, layout, i18n, projectName, enabled, onSearch, searchShortcut}: {
  model?: WorkbenchToolbarModel;
  layout: LayoutService;
  i18n: I18nService;
  projectName: string;
  enabled: boolean;
  onSearch(): void;
  searchShortcut?: string;
}) {
  const {focusMode} = useSyncExternalStore(model?.subscribe ?? subscribePending,
    model?.getSnapshot ?? getPendingSnapshot, model?.getSnapshot ?? getPendingSnapshot);
  const snapshot = useSyncExternalStore(layout.subscribe, layout.getSnapshot, layout.getSnapshot);
  const {t} = useSyncExternalStore(i18n.subscribe, i18n.getSnapshot, i18n.getSnapshot);
  const [openMenu, setOpenMenu] = useState<string | null>(null);
  const [customExpanded, setCustomExpanded] = useState(false);
  const [instantCloseOwners, setInstantCloseOwners] = useState<ReadonlySet<string>>(() => new Set());
  const [menuDensity, setMenuDensity] = useState("comfortable");
  const toolbar = useRef<HTMLDivElement>(null);
  const focusButton = useRef<HTMLButtonElement>(null);
  const menuOwner = useId();
  const projectOwner = `${menuOwner}.project`;
  const contentOwner = `${menuOwner}.contents`;
  const projectTriggerId = `${menuOwner}-project-trigger`;
  const contentTriggerId = `${menuOwner}-content-trigger`;
  const menus = useContextMenus();
  const shown = (id: string) => snapshot.shownIds.includes(id);
  const {left, right} = snapshot.sidebars ?? {};
  const hasPresets = Boolean(left || right);
  const preset = right && shown(right) ? "" : left && shown(left) ? "left" : "single";

  function setInstantClose(owner: string, immediate: boolean) {
    setInstantCloseOwners(current => {
      if (current.has(owner) === immediate) return current;
      const next = new Set(current);
      if (immediate) next.add(owner);
      else next.delete(owner);
      return next;
    });
  }

  function closeFromCoordinator(owner: string, reason: MenuCloseReason) {
    if (reason === "switch" || reason === "lifecycle") setInstantClose(owner, true);
    setOpenMenu(current => current === owner ? null : current);
  }

  function menuOpenChanged(owner: string, nextOpen: boolean, details: Menu.Root.ChangeEventDetails) {
    if (nextOpen) {
      if (!enabled) return;
      if (owner === contentOwner) setCustomExpanded(false);
      setInstantClose(owner, false);
      const densityRoot = toolbar.current?.closest<HTMLElement>("[data-ui-density]");
      setMenuDensity(densityRoot?.dataset.uiDensity ?? "comfortable");
      menus.activate(owner, reason => closeFromCoordinator(owner, reason));
      setOpenMenu(owner);
      return;
    }

    if (details.reason === "item-press" || details.reason === "close-press") {
      setInstantClose(owner, true);
      menus.release(owner);
    }
    setOpenMenu(current => current === owner ? null : current);
  }

  function menuCloseCompleted(owner: string, isOpen: boolean) {
    if (!isOpen && openMenu !== owner) {
      menus.release(owner);
      setInstantClose(owner, false);
    }
  }

  function perform(action: (() => unknown) | undefined) {
    if (!enabled || !action) return;
    try { void Promise.resolve(action()).catch(error => console.error("Workbench toolbar operation failed.", {error})); }
    catch (error) { console.error("Workbench toolbar operation failed.", {error}); }
  }

  useEffect(() => {
    if (enabled) return;
    setInstantClose(projectOwner, true);
    setInstantClose(contentOwner, true);
    setOpenMenu(null);
    menus.release(projectOwner);
    menus.release(contentOwner);
  }, [enabled, menus, projectOwner, contentOwner]);

  useEffect(() => () => {
    menus.release(projectOwner);
    menus.release(contentOwner);
  }, [menus, projectOwner, contentOwner]);

  useEffect(() => {
    if (!enabled || !focusMode) return;
    function keydown(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.isComposing || event.defaultPrevented || openMenu) return;
      event.preventDefault();
      try { if (model?.exitFocus()) focusButton.current?.focus(); }
      catch (error) { console.error("Could not exit focus mode.", {error}); }
    }
    document.addEventListener("keydown", keydown);
    return () => document.removeEventListener("keydown", keydown);
  }, [enabled, focusMode, openMenu, model]);

  const projectOpen = enabled && openMenu === projectOwner;
  const contentOpen = enabled && openMenu === contentOwner;
  const projectPopupRef = useInteractionRef(projectOpen, "menu");
  const contentPopupRef = useInteractionRef(contentOpen, "menu");
  const menuIsImmediate = (owner: string) => !enabled || instantCloseOwners.has(owner);

  return <div className="workbench-toolbar" role="toolbar" aria-label={t("工作台工具栏")} ref={toolbar}>
    <div className="toolbar-project-actions">
      <div className="toolbar-brand" aria-label="Lodestory"><BrandLogo size="large"/><span>Lodestory</span></div>
      <Menu.Root modal={false} disabled={!enabled} open={projectOpen}
        onOpenChange={(nextOpen, details) => menuOpenChanged(projectOwner, nextOpen, details)}
        onOpenChangeComplete={isOpen => menuCloseCompleted(projectOwner, isOpen)}>
        <Menu.Trigger id={projectTriggerId} render={<Button variant="ghost" data-toolbar-project-trigger aria-label={projectName} title={projectName}/>}>
          <span data-toolbar-project-name>{projectName}</span><Icon name="chevronDown" size="small"/>
        </Menu.Trigger>
        <Menu.Portal className="toolbar-menu-portal" data-ui-density={menuDensity}>
          <Menu.Positioner className="toolbar-menu-positioner" side="bottom" align="start" sideOffset={4} collisionPadding={8}>
            <Menu.Popup ref={projectPopupRef} className="toolbar-menu-popup"
              aria-label={t("{name}项目菜单", {values: {name: projectName}})}
              data-toolbar-menu-instant={menuIsImmediate(projectOwner) || undefined}>
              <Menu.Item nativeButton={true} render={<Button variant="ghost" data-toolbar-menu-item/>} disabled={!enabled}
                onClick={() => perform(model?.leaveProject)}>{t("返回欢迎页")}</Menu.Item>
              <Menu.Item nativeButton={true} render={<Button variant="ghost" data-toolbar-menu-item/>} disabled={!enabled}
                onClick={() => perform(model?.openSettings)}>{t("设置")}</Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      <div className="toolbar-common-actions">
        <IconButton label={t("搜索项目", {namespace: "workbench-toolbar"})}
          tooltip={searchShortcut ? t("搜索项目 ({shortcut})", {values: {shortcut: searchShortcut}}) : undefined}
          disabled={!enabled} onClick={() => perform(onSearch)}><Icon name="search"/></IconButton>
        <IconButton label={t("设置")} disabled={!enabled}
          onClick={() => perform(model?.openSettings)}><Icon name="settings"/></IconButton>
      </div>
    </div>
    <div className="toolbar-controls">
      {snapshot.contents.filter(entry => entry.role === "navigation").map(entry => <span className="toolbar-navigation-toggle" key={entry.id}>
        <IconButton label={t(entry.title)} disabled={!enabled} aria-pressed={shown(entry.id)}
          onClick={() => perform(() => model?.toggleContent(entry.id))}><Icon name="file"/></IconButton>
      </span>)}
      {snapshot.contents.filter(entry => entry.role === "auxiliary").map(entry => <span className="toolbar-auxiliary-toggle" key={entry.id}>
        <IconButton label={t(shown(entry.id) ? "收起{title}" : "显示{title}", {values: {title: t(entry.title)}})}
          disabled={!enabled} aria-pressed={shown(entry.id)}
          onClick={() => perform(() => model?.toggleContent(entry.id))}><Icon name="split"/></IconButton>
      </span>)}
      <Button variant="ghost" data-toolbar-focus-button ref={focusButton} disabled={!enabled}
        aria-label={t(focusMode ? "退出专注模式" : "专注模式")} aria-pressed={focusMode}
        onClick={() => perform(focusMode ? model?.exitFocus : model?.enterFocus)}>
        <Icon name="focus"/><span>{t(focusMode ? "退出专注" : "专注模式")}</span>
      </Button>
      <Menu.Root modal={false} disabled={!enabled} open={contentOpen}
        onOpenChange={(nextOpen, details) => menuOpenChanged(contentOwner, nextOpen, details)}
        onOpenChangeComplete={isOpen => menuCloseCompleted(contentOwner, isOpen)}>
        <Menu.Trigger id={contentTriggerId} render={<IconButton label={t("布局内容")} data-toolbar-content-trigger/>}>
          <Icon name="layoutLeft"/>
        </Menu.Trigger>
        <Menu.Portal className="toolbar-menu-portal" data-ui-density={menuDensity}>
          <Menu.Positioner className="toolbar-menu-positioner" side="bottom" align="end" sideOffset={4} collisionPadding={8}>
            <Menu.Popup ref={contentPopupRef} className="toolbar-menu-popup toolbar-layout-menu" aria-label={t("布局内容")}
              data-toolbar-menu-instant={menuIsImmediate(contentOwner) || undefined}>
              {hasPresets && <>
                <Menu.RadioGroup className="toolbar-layout-tiles toolbar-layout-presets" aria-label={t("布局预设")} value={preset}
                  onValueChange={value => perform(value === "single" ? model?.enterFocus : model?.showLeftSidebar)}>
                  <Menu.RadioItem value="single" nativeButton closeOnClick disabled={!enabled} render={<Button variant="ghost"/>}>
                    <Icon name="layoutSingle"/><span>{t("单栏")}</span>
                  </Menu.RadioItem>
                  {left && <Menu.RadioItem value="left" nativeButton closeOnClick disabled={!enabled} render={<Button variant="ghost"/>}>
                    <Icon name="layoutLeft"/><span>{t("左侧栏")}</span>
                  </Menu.RadioItem>}
                </Menu.RadioGroup>
                <Menu.Item nativeButton render={<Button variant="ghost" data-toolbar-menu-item data-toolbar-layout-disclosure/>}
                  disabled={!enabled} closeOnClick={false} aria-expanded={customExpanded} onClick={() => setCustomExpanded(value => !value)}>
                  <span>{t("自定义显示")}</span><Icon name={customExpanded ? "chevronUp" : "chevronDown"} size="small"/>
                </Menu.Item>
              </>}
              {(!hasPresets || customExpanded) && <Menu.Group className="toolbar-layout-tiles toolbar-layout-contents" aria-label={t("自定义显示")}>
                {snapshot.contents.filter(entry => entry.id !== workbenchToolbarId).map(entry => <Menu.CheckboxItem key={entry.id}
                  nativeButton render={<Button variant="ghost"/>} disabled={!enabled} closeOnClick={false}
                  checked={shown(entry.id)} onCheckedChange={() => perform(() => model?.toggleContent(entry.id))}>
                  <span className="toolbar-layout-content-icon" aria-hidden="true">{entry.icon ?? <Icon name="layoutSingle"/>}</span>
                  <span>{t(entry.title)}</span>
                </Menu.CheckboxItem>)}
              </Menu.Group>}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  </div>;
}

/** 独立于 actions 内容挂载，工具栏自身被隐藏后仍可恢复。 */
export function ToolbarRecovery({workbench, layout, models, i18n}: ToolbarServices) {
  const state = useSyncExternalStore(workbench.subscribe, workbench.getSnapshot, workbench.getSnapshot);
  const snapshot = useSyncExternalStore(layout.subscribe, layout.getSnapshot, layout.getSnapshot);
  const {t} = useSyncExternalStore(i18n.subscribe, i18n.getSnapshot, i18n.getSnapshot);
  const model = state.session && models.get(state.session.id);
  if (!model || !state.active || state.busy || snapshot.shownIds.includes(workbenchToolbarId)) return null;
  return <div className="toolbar-recovery">
    <Button variant="secondary" onClick={() => {
      try { model.showToolbar(); } catch (error) { console.error("Could not restore workbench toolbar.", {error}); }
    }}><Icon name="more"/>{t("显示工具栏")}</Button>
  </div>;
}
