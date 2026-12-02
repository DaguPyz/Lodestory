import {ScrollArea} from "@base-ui/react/scroll-area";
import {useLayoutEffect, useRef, useSyncExternalStore} from "react";
import {Icon, IconButton} from "@lodestory/ui";
import type {ContextMenuService} from "@lodestory/sdk/context-menu";
import type {I18nService} from "@lodestory/sdk/i18n";
import {useTranslation} from "../../utils/useTranslation";
import type {WorkbenchTabsStore} from "./workbenchTabsStore";

export function WorkbenchTabs({active, store, i18n, contextMenus}: {
  active: boolean;
  store: WorkbenchTabsStore;
  i18n: I18nService;
  contextMenus: ContextMenuService;
}) {
  const t = useTranslation(i18n);
  const {tabs, activeKey, disabled: blocked, failure} = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const selected = useRef<HTMLButtonElement>(null);
  const MenuRegion = contextMenus.Region;
  const disabled = blocked || !active;

  useLayoutEffect(() => {
    if (active) selected.current?.scrollIntoView({block: "nearest", inline: "nearest"});
  }, [active, activeKey, tabs.length]);

  if (!tabs.length) return null;
  const keys = tabs.map(tab => tab.key);
  return <>
    <MenuRegion label={t("页签栏操作")} disabled={disabled} items={store.getBarMenuItems}>
      <ScrollArea.Root className="workbench-tabs-shell">
        <ScrollArea.Viewport className="workbench-tabs" render={<nav aria-label={t("已打开的页签")}/>}
          style={{overflowX: "auto", overflowY: "hidden"}}>
          <ScrollArea.Content className="workbench-tabs-content">
            {tabs.map((tab, index) => {
              const current = tab.key === activeKey;
              const tabDisabled = disabled || tab.disabled;
              return <MenuRegion key={tab.key} label={t("{title}页签操作", {values: {title: tab.title}})} disabled={disabled} items={() => [
                ...store.getTabMenuItems(tab.key),
                {id: "close", label: t("关闭"), icon: <Icon name="close"/>, disabled: tabDisabled,
                  shortcut: store.getCloseShortcut(tab.key), restoreFocus: false, onSelect: () => store.close([tab.key])},
                {id: "batch-close-separator", type: "separator"},
                {id: "close-all", label: t("关闭全部"), restoreFocus: false, onSelect: () => store.close(keys)},
                {id: "close-others", label: t("关闭其他"), disabled: keys.length < 2, restoreFocus: false,
                  onSelect: () => store.close(keys.filter(key => key !== tab.key))},
                {id: "close-left", label: t("关闭左侧"), disabled: index === 0, restoreFocus: false,
                  onSelect: () => store.close(keys.slice(0, index))},
                {id: "close-right", label: t("关闭右侧"), disabled: index === keys.length - 1, restoreFocus: false,
                  onSelect: () => store.close(keys.slice(index + 1))},
              ]}>
                <div className="workbench-tab" data-active={current}>
                  <button className="workbench-tab-select" type="button" ref={current ? selected : undefined}
                    aria-current={current ? "page" : undefined} disabled={tabDisabled} title={tab.title}
                    onClick={() => void store.activate(tab.key)}>
                    {tab.icon ?? <Icon name="file"/>}
                    <span className="workbench-tab-label">{tab.title}</span>
                    {tab.dirty && <span className="workbench-tab-unsaved" aria-label={t("有未保存修改")}>●</span>}
                  </button>
                  <IconButton label={t("关闭 {title}", {values: {title: tab.title}})} disabled={tabDisabled}
                    onClick={() => void store.close([tab.key])}>
                    <Icon name="close" size="small"/>
                  </IconButton>
                </div>
              </MenuRegion>;
            })}
          </ScrollArea.Content>
          <ScrollArea.Scrollbar className="workbench-tabs-scrollbar" orientation="horizontal">
            <ScrollArea.Thumb className="workbench-tabs-scrollbar-thumb"/>
          </ScrollArea.Scrollbar>
        </ScrollArea.Viewport>
      </ScrollArea.Root>
    </MenuRegion>
    {failure && <p className="workbench-tab-feedback" role="status">
      {t(failure.action === "close" ? "未能关闭“{title}”页签。" : "未能切换到“{title}”页签。", {values: {title: failure.title}})}
    </p>}
  </>;
}
