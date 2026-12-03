import type {Translate} from "@lodestory/sdk/i18n";
import {useTranslation} from "../../utils/useTranslation";
import {useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore, type FormEvent} from "react";
import {Button, Dialog, DialogActions, Icon, IconButton, SearchField, Textarea, TextField} from "@lodestory/ui";
import type {AssetEditorPanel, AssetEditorService, AssetObjectAction} from "@lodestory/sdk/asset-editor";
import type {ContextMenuService, MenuEntry} from "@lodestory/sdk/context-menu";
import type {AssetSessionResources} from "./assetManagementPlugin";
import {useAssetProject, type AssetViewProps} from "./AssetManagementView";
import {AssetSchemaForm, type AssetSchemaDraft} from "./AssetSchemaForm";
import {AssetValueFields} from "./AssetValueFields";
import {observeAssetCardMasonry} from "./assetCardMasonry";
import {AssetColorPicker} from "./AssetColorPicker";
import {assetCardColorStyle, isAssetColor} from "./assetCardColor";
import {displayedValue, orderedFields} from "./assetDisplayValue";
import type {AssetFieldDefinition, AssetPropertyValue, AssetRecord} from "./assetSchemaStore";

const emptyObjectActions: readonly AssetObjectAction[] = Object.freeze([]);
const getEmptyObjectActions = () => emptyObjectActions;

type AssetDraft = {
  kind: "create" | "edit";
  id: string;
  name: string;
  description: string;
  color: string | null;
  typeId: string | null;
  values: Record<string, AssetPropertyValue>;
};

type DeleteTarget =
  | {kind: "asset"; id: string; name: string}
  | {kind: "field"; id: string; title: string; assetId: string; assetName: string};

function clonePropertyValue(value: AssetPropertyValue): AssetPropertyValue {
  return Array.isArray(value) ? [...value] : value;
}

function EditingPanel({panel, sessionId, assetId, active, onEditingChange}: {
  panel: AssetEditorPanel;
  sessionId: string;
  assetId: string;
  active: boolean;
  onEditingChange(id: string, editing: boolean): void;
}) {
  const updateEditing = useCallback((editing: boolean) => onEditingChange(panel.id, editing), [onEditingChange, panel.id]);
  useLayoutEffect(() => () => updateEditing(false), [updateEditing]);
  return <panel.View sessionId={sessionId} assetId={assetId} active={active} onEditingChange={updateEditing}/>;
}

function RecordsEditor({t, resource, active, canInteract, onOpenTypes, onOpenAsset, onOpenAssetList, contextMenus, sessionId, assetEditor}: {
  t: Translate;
  resource: AssetSessionResources;
  active: boolean;
  canInteract(): boolean;
  onOpenTypes(): void;
  onOpenAsset(sessionId: string, id: string): boolean;
  onOpenAssetList: AssetViewProps["onOpenAssetList"];
  contextMenus: ContextMenuService;
  sessionId: string;
  assetEditor: AssetEditorService;
}) {
  const {store} = resource;
  const MenuRegion = contextMenus.Region;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const types = snapshot.types.filter(type => type.status === "active").slice().sort((a, b) => a.order - b.order);
  const activeTypeIds = new Set(types.map(type => type.id));
  const selectedType = types.find(type => type.id === snapshot.selectedTypeId) ?? null;
  const scopeAssets = snapshot.assets.filter(asset => selectedType
    ? asset.typeId === selectedType.id
    : asset.typeId === null || !activeTypeIds.has(asset.typeId));
  const selected = scopeAssets.find(asset => asset.id === snapshot.selectedAssetId) ?? null;
  const [draft, setDraft] = useState<AssetDraft | null>(null);
  const [fieldDraft, setFieldDraft] = useState<AssetSchemaDraft | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget | null>(null);
  const [pending, setPending] = useState(false);
  const [editingPanels, setEditingPanels] = useState<ReadonlySet<string>>(() => new Set());
  const panels = useSyncExternalStore(assetEditor.subscribe, assetEditor.getPanels, assetEditor.getPanels);
  const getObjectActions = assetEditor.getObjectActions ?? getEmptyObjectActions;
  const objectActions = useSyncExternalStore(assetEditor.subscribe, getObjectActions, getObjectActions);
  const panelContainer = useRef<HTMLElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"list" | "cards">("list");
  const [searchQuery, setSearchQuery] = useState("");
  const editor = useRef<HTMLDivElement>(null);
  const cardList = useRef<HTMLUListElement>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const fieldInput = useRef<HTMLInputElement>(null);
  const deleteCancel = useRef<HTMLButtonElement>(null);
  const token = useRef(Symbol("asset-record-editor"));
  const epoch = useRef(0);
  const activeRef = useRef(active);
  activeRef.current = active;
  const busy = pending || snapshot.saving;
  const panelEditing = editingPanels.size > 0;
  const updatePanelEditing = useCallback((id: string, editing: boolean) => {
    setEditingPanels(previous => {
      if (previous.has(id) === editing) return previous;
      const next = new Set(previous);
      if (editing) next.add(id); else next.delete(id);
      return next;
    });
  }, []);
  const disabled = !active || busy || !snapshot.loaded || snapshot.loading || snapshot.blocked || snapshot.dirty;
  const owner = draft ?? selected;
  const detailTemplateFields = orderedFields(snapshot.fields, "type", owner?.typeId ?? null);
  const customFields = orderedFields(snapshot.fields, "asset", owner?.id ?? null);
  const fields = [...detailTemplateFields, ...customFields];
  const scopeFields = selectedType ? orderedFields(snapshot.fields, "type", selectedType.id) : [];
  const templateFieldCounts = new Map<string, number>();
  const customFieldCounts = new Map<string, number>();
  for (const field of snapshot.fields) {
    if (field.status !== "active") continue;
    const counts = field.owner.kind === "type" ? templateFieldCounts : customFieldCounts;
    counts.set(field.owner.id, (counts.get(field.owner.id) ?? 0) + 1);
  }
  const normalizedSearchQuery = searchQuery.trim().toLowerCase();
  const visibleAssets = normalizedSearchQuery === "" ? scopeAssets : scopeAssets.filter(asset =>
    [asset.name, asset.description, ...scopeFields.map(field => displayedValue(field, asset, snapshot.assets))]
      .some(value => value.toLowerCase().includes(normalizedSearchQuery)));
  const searchActive = normalizedSearchQuery !== "";
  const objectListEmptyTitle = searchActive
    ? t("没有找到与“{value}”匹配的对象。", {values: {value: searchQuery.trim()}})
    : t("还没有“{value}”对象。", {values: {value: selectedType?.name ?? ""}});
  const objectListEmptyHint = searchActive
    ? t("可搜索对象名称、简介或字段值，请尝试其他关键词。")
    : t("在此处点击右键新建对象，字段和默认值会从模板带出。");
  const deleting = deleteTarget !== null;
  const deletionApplied = deleteTarget?.kind === "asset"
    ? !snapshot.assets.some(asset => asset.id === deleteTarget.id)
    : deleteTarget?.kind === "field" && !snapshot.fields.some(field => field.id === deleteTarget.id);
  const deletionPendingSave = deletionApplied && snapshot.dirty;
  const cardsVisible = snapshot.loaded && !snapshot.blocked && !draft && !selected
    && viewMode === "cards" && visibleAssets.length > 0;

  useLayoutEffect(() => {
    if (!cardsVisible || !cardList.current) return;
    return observeAssetCardMasonry(cardList.current);
  }, [cardsVisible]);
  useLayoutEffect(() => () => {
    epoch.current++;
    resource.editing.delete(token.current);
  }, [resource]);
  useLayoutEffect(() => {
    if (snapshot.selectedAssetId && !selected) store.selectAsset(null);
  }, [selected, snapshot.selectedAssetId, store]);
  useLayoutEffect(() => {
    if (draft && active) nameInput.current?.focus();
  }, [draft?.id, draft?.kind, active]);

  function begin(next: AssetDraft) {
    if (disabled || !canInteract() || resource.editing.size > 0) return;
    resource.editing.add(token.current);
    setDraft(next);
    setError(null);
  }
  function cancel() {
    if (busy || panelEditing) return;
    resource.editing.delete(token.current);
    setDraft(null);
    setFieldDraft(null);
    setDeleteTarget(null);
    setError(null);
  }
  async function run(operation: () => Promise<boolean>, finish = false, afterSuccess?: () => void) {
    if (!activeRef.current || !canInteract() || pending) return;
    if (resource.editing.size > 0 && !resource.editing.has(token.current)) return;
    const operationEpoch = epoch.current;
    setPending(true);
    setError(null);
    try {
      const accepted = await operation();
      if (operationEpoch !== epoch.current) return;
      if (accepted && finish) {
        resource.editing.delete(token.current);
        setDraft(null);
        setFieldDraft(null);
        setDeleteTarget(null);
        afterSuccess?.();
        editor.current?.focus();
      } else if (!accepted) setError(store.getSnapshot().error ?? t("未能保存，请检查内容后重试。"));
    } catch (cause) {
      if (operationEpoch === epoch.current) setError(cause instanceof Error ? cause.message : t("保存失败，请重试。"));
    } finally {
      if (operationEpoch === epoch.current) setPending(false);
    }
  }
  function newAsset() {
    if (!selectedType) return;
    const values: Record<string, AssetPropertyValue> = {};
    for (const field of scopeFields) {
      if (field.defaultValue !== undefined) values[field.id] = clonePropertyValue(field.defaultValue);
    }
    begin({kind: "create", id: crypto.randomUUID(), name: "", description: "", color: null, typeId: selectedType.id, values});
  }
  function editAsset(asset: AssetRecord | undefined) {
    if (asset) begin({...asset, color: asset.color ?? null, kind: "edit", values: {...asset.values}});
  }
  function showAsset(id: string) {
    if (disabled || !scopeAssets.some(asset => asset.id === id) || !canInteract() || resource.editing.size > 0) return;
    if (onOpenAsset(sessionId, id)) setError(null);
  }
  function returnToList(assetId: string | null) {
    if (assetFromMenu(assetId) && onOpenAssetList(sessionId, snapshot.selectedTypeId)) {
      editor.current?.focus({preventScroll: true});
    }
  }
  function openTypes(create = false) {
    if (disabled || draft || fieldDraft || deleting || !canInteract() || resource.editing.size > 0) return;
    if (create && !store.requestTypeCreation()) {
      setError(store.getSnapshot().error ?? t("暂时无法新建资产模板，请重试。"));
      return;
    }
    setError(null);
    onOpenTypes();
  }
  function canUseMenu() {
    const current = store.getSnapshot();
    return activeRef.current && canInteract() && resource.editing.size === 0 && !pending &&
      !current.saving && current.loaded && !current.loading && !current.blocked && !current.dirty &&
      !draft && !fieldDraft && !deleteTarget;
  }
  function assetFromMenu(assetId: string | null) {
    const current = store.getSnapshot();
    if (!canUseMenu() || !assetId || selected?.id !== assetId || current.selectedAssetId !== assetId ||
      current.selectedTypeId !== snapshot.selectedTypeId) return undefined;
    return current.assets.find(asset => asset.id === assetId);
  }
  function removeAssetFromMenu(assetId: string | null) {
    const asset = assetFromMenu(assetId);
    if (asset) confirmAssetRemoval(asset);
  }
  function assetFromListMenu(assetId: string | null) {
    const current = store.getSnapshot();
    if (!canUseMenu() || !assetId || selected || snapshot.selectedAssetId !== null ||
      current.selectedAssetId !== null || current.selectedTypeId !== snapshot.selectedTypeId) return undefined;
    const currentActiveTypeIds = new Set(current.types.filter(type => type.status === "active").map(type => type.id));
    const currentType = current.types.find(type => type.id === current.selectedTypeId && type.status === "active");
    const asset = current.assets.find(item => item.id === assetId);
    if (!asset) return undefined;
    return currentType
      ? asset.typeId === currentType.id ? asset : undefined
      : asset.typeId === null || !currentActiveTypeIds.has(asset.typeId) ? asset : undefined;
  }
  function removeAssetFromListMenu(assetId: string | null) {
    const asset = assetFromListMenu(assetId);
    if (asset) confirmAssetRemoval(asset);
  }
  function contributedObjectActions(resolveAsset: (assetId: string | null) => AssetRecord | undefined): MenuEntry<string | null>[] {
    return objectActions.map(action => ({
      id: action.id, label: t(action.label), icon: action.icon, shortcut: action.shortcut, restoreFocus: action.restoreFocus,
      visible: assetId => assetId !== null && (typeof action.visible === "function" ? action.visible({sessionId, assetId}) : action.visible !== false),
      disabled: assetId => !assetId || !resolveAsset(assetId)
        || (typeof action.disabled === "function" ? action.disabled({sessionId, assetId}) : action.disabled === true),
      onSelect: assetId => {
        if (assetId && resolveAsset(assetId) && getObjectActions().includes(action)) return action.onSelect({sessionId, assetId});
      },
    }));
  }
  function createObjectFromAssetMenu(assetId: string | null) {
    if (assetFromListMenu(assetId) && selectedType) newAsset();
  }
  function openTemplateSettingsFromAssetMenu(assetId: string | null) {
    if (assetFromListMenu(assetId) && selectedType) openTypes(false);
  }
  function createTemplateFromAssetMenu(assetId: string | null) {
    if (assetFromListMenu(assetId) && !selectedType) openTypes(true);
  }
  function openSelectedTemplateSettings(menuTypeId: string | null) {
    const current = store.getSnapshot();
    const validSelection = current.types.some(type => type.id === current.selectedTypeId && type.status === "active");
    if (!canUseMenu() || !validSelection || !menuTypeId || menuTypeId !== current.selectedTypeId ||
      !selectedType || selectedType.id !== current.selectedTypeId) return;
    openTypes(false);
  }
  function createObjectFromMenu(menuTypeId: string | null) {
    const current = store.getSnapshot();
    const validSelection = current.types.some(type => type.id === current.selectedTypeId && type.status === "active");
    if (!canUseMenu() || !validSelection || !menuTypeId || menuTypeId !== current.selectedTypeId ||
      !selectedType || selectedType.id !== current.selectedTypeId) return;
    newAsset();
  }
  function createTemplateFromMenu(menuTypeId: string | null) {
    const current = store.getSnapshot();
    const validSelection = current.types.some(type => type.id === current.selectedTypeId && type.status === "active");
    if (!canUseMenu() || menuTypeId !== current.selectedTypeId || validSelection || selectedType) return;
    openTypes(true);
  }
  function switchViewMode(next: "list" | "cards") {
    const current = store.getSnapshot();
    if (!activeRef.current || !canInteract() || pending || current.saving || resource.editing.size > 0) return;
    setViewMode(next);
  }
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!draft || busy || panelEditing || !active || !canInteract()) return;
    if (!event.currentTarget.reportValidity()) return;
    const name = draft.name.trim();
    if ([...name].length < 1 || [...name].length > 60) { setError(t("对象名称需要填写 1–60 个字符。")); nameInput.current?.focus(); return; }
    if ([...draft.description].length > 200) { setError(t("对象简介不能超过 200 个字符。")); return; }
    if (draft.color !== null && !isAssetColor(draft.color)) { setError(t("颜色值需要使用 #RRGGBB 格式，例如 #D8E5F2。")); return; }
    const values = Object.fromEntries(fields.filter(field => Object.prototype.hasOwnProperty.call(draft.values, field.id)).map(field => [field.id, draft.values[field.id]]));
    const input = {name, description: draft.description, color: draft.color, values};
    void run(async () => {
      if (store.getSnapshot().dirty && !await store.retry()) return false;
      return draft.kind === "create"
        ? store.createAsset({...input, id: draft.id, typeId: draft.typeId})
        : store.updateAsset(draft.id, input);
    }, true, draft.kind === "create" ? () => onOpenAsset(sessionId, draft.id) : undefined);
  }
  function openField(field?: AssetFieldDefinition) {
    if (!selected || disabled || !canInteract() || resource.editing.size > 0) return;
    resource.editing.add(token.current);
    setError(null);
    setFieldDraft({kind: field ? "renameField" : "newField", id: field?.id ?? crypto.randomUUID(),
      ownerKind: "asset", typeId: selected.id, title: field?.title ?? "", valueType: field?.valueType ?? "text",
      options: [], targetTypeId: null, defaultText: "", defaultOptions: []});
  }
  function confirmAssetRemoval(asset: AssetRecord) {
    if (disabled || !canInteract() || resource.editing.size > 0) return;
    resource.editing.add(token.current);
    setError(null);
    setDeleteTarget({kind: "asset", id: asset.id, name: asset.name});
  }
  function confirmFieldRemoval(field: AssetFieldDefinition) {
    if (!selected || disabled || !canInteract() || resource.editing.size > 0) return;
    if (field.owner.kind !== "asset" || field.owner.id !== selected.id) return;
    resource.editing.add(token.current);
    setError(null);
    setDeleteTarget({kind: "field", id: field.id, title: field.title, assetId: selected.id, assetName: selected.name});
  }
  function removeConfirmed() {
    if (!deleteTarget || busy || !active || !canInteract()) return;
    const target = deleteTarget;
    void run(() => deletionPendingSave ? store.retry()
      : target.kind === "asset" ? store.removeAsset(target.id) : store.removeAssetField(target.assetId, target.id), true);
  }
  function fieldSection(title: string, definitions: readonly AssetFieldDefinition[], custom = false) {
    return <section className="asset-properties-section" aria-label={title}>
      <div className="asset-fields-heading"><h2>{title}</h2>
        {custom && selected && !draft && <Button variant="ghost" disabled={disabled || fieldDraft !== null || deleting}
          onClick={() => openField()}><Icon name="plus" size="small"/>{t("添加专属属性")}</Button>}
      </div>
      {definitions.length > 0 ? draft
        ? <AssetValueFields t={t} fields={definitions} assets={snapshot.assets} values={draft.values} disabled={disabled}
          onChange={(id, value) => {setDraft({...draft, values: {...draft.values, [id]: value}}); setError(null);}}/>
        : selected && <dl className="asset-property-values">{definitions.map(field => <div key={field.id}>
          <dt>{custom ? <Button variant="ghost" disabled={disabled || fieldDraft !== null || deleting}
            aria-label={t("修改“{title}”的属性标题", {values: {title: field.title}})} onClick={() => openField(field)}>{field.title}</Button> : field.title}</dt>
          <dd className={custom ? "asset-property-content" : undefined}
            data-empty={selected.values[field.id] === undefined || selected.values[field.id] === null || selected.values[field.id] === "" || undefined}>
            <span>{displayedValue(field, selected, snapshot.assets, undefined, t)}</span>
            {custom && <Button variant="ghost" disabled={disabled || fieldDraft !== null || deleting}
              aria-label={t("删除“{title}”的专属属性", {values: {title: field.title}})} onClick={() => confirmFieldRemoval(field)}>{t("删除")}</Button>}
          </dd>
        </div>)}</dl>
        : <p className="asset-editor-message">{custom
          ? t("可以为这个对象补充属性，不影响模板和其他对象。")
          : owner?.typeId ? t("这个模板还没有字段。") : t("这份旧对象未使用模板，已有的专属属性会继续保留。")}</p>}
    </section>;
  }

  const displayType = snapshot.types.find(type => type.id === (draft?.typeId ?? selected?.typeId));
  const displayTypeName = displayType?.name ?? t("未分类");
  const isObjectList = !draft && !selected;
  const isObjectDetail = !draft && selected !== null;
  const formId = draft ? `asset-record-form-${sessionId}-${draft.id}` : undefined;
  const editorPanels = draft?.kind === "edit" && panels.length > 0 ? <aside className="asset-record-edit-panels" ref={panelContainer} tabIndex={-1}>
    {panels.map(panel => <EditingPanel key={panel.id} panel={panel} assetId={draft.id} sessionId={sessionId}
      active={active && !busy} onEditingChange={updatePanelEditing}/>)}
  </aside> : null;
  const headerClass = isObjectList ? "asset-records-header" : isObjectDetail ? "asset-record-detail-header" : "";
  const headingClass = isObjectList ? "asset-records-heading" : isObjectDetail ? "asset-editor-heading-with-back" : undefined;
  const listActionsDisabled = disabled || fieldDraft !== null || deleting || resource.editing.size > 0 || !canInteract();
  const viewSwitchDisabled = !active || !canInteract() || pending || snapshot.saving || resource.editing.size > 0;
  const listMenuItems: readonly MenuEntry<string | null>[] = selectedType ? [
    {id: "create-object", label: t("新建对象"), icon: <Icon name="plus"/>, disabled: listActionsDisabled,
      restoreFocus: false, onSelect: menuTypeId => createObjectFromMenu(menuTypeId)},
    {id: "edit-template", label: t("模板设置"), icon: <Icon name="settings"/>, disabled: listActionsDisabled,
      restoreFocus: false, onSelect: menuTypeId => openSelectedTemplateSettings(menuTypeId)},
  ] : [
    {id: "create-template", label: t("新建资产模板"), icon: <Icon name="plus"/>, disabled: listActionsDisabled,
      restoreFocus: false, onSelect: menuTypeId => createTemplateFromMenu(menuTypeId)},
  ];
  const detailMenuItems: readonly MenuEntry<string | null>[] = [
    {id: "return-to-list", label: t("返回对象列表"), disabled: assetId => !assetFromMenu(assetId),
      restoreFocus: false, onSelect: returnToList},
    {id: "edit-object", label: t("编辑对象"), disabled: assetId => !assetFromMenu(assetId),
      restoreFocus: false, onSelect: assetId => editAsset(assetFromMenu(assetId))},
    ...contributedObjectActions(assetFromMenu),
    {id: "delete-object", label: t("删除对象"), disabled: assetId => !assetFromMenu(assetId),
      restoreFocus: false, onSelect: removeAssetFromMenu},
  ];
  const objectMenuItems: readonly MenuEntry<string | null>[] = selectedType ? [
    {id: "create-object", label: t("新建对象"), icon: <Icon name="plus"/>, disabled: assetId => !assetFromListMenu(assetId),
      restoreFocus: false, onSelect: createObjectFromAssetMenu},
    {id: "edit-template", label: t("模板设置"), icon: <Icon name="settings"/>, disabled: assetId => !assetFromListMenu(assetId),
      restoreFocus: false, onSelect: openTemplateSettingsFromAssetMenu},
    {id: "edit-object", label: t("编辑对象"), icon: <Icon name="pencil"/>, disabled: assetId => !assetFromListMenu(assetId),
      restoreFocus: false, onSelect: assetId => editAsset(assetFromListMenu(assetId))},
    ...contributedObjectActions(assetFromListMenu),
    {id: "delete-object", label: t("删除对象"), icon: <Icon name="trash"/>, disabled: assetId => !assetFromListMenu(assetId),
      restoreFocus: false, onSelect: removeAssetFromListMenu},
  ] : [
    {id: "create-template", label: t("新建资产模板"), icon: <Icon name="plus"/>, disabled: assetId => !assetFromListMenu(assetId),
      restoreFocus: false, onSelect: createTemplateFromAssetMenu},
    ...contributedObjectActions(assetFromListMenu),
    {id: "delete-object", label: t("删除对象"), icon: <Icon name="trash"/>, disabled: assetId => !assetFromListMenu(assetId),
      restoreFocus: false, onSelect: removeAssetFromListMenu},
  ];

  const content = <div className="asset-type-editor asset-record-editor" data-editing={Boolean(draft) || undefined}
    ref={editor} tabIndex={!draft && active ? 0 : -1}>
    <header className={`asset-editor-header ${headerClass}`.trimEnd()}>
      <div className={headingClass}>
        <h1>{draft ? draft.kind === "create" ? t("新建对象") : t("编辑对象") : selected ? selected.name : selectedType?.name ?? (scopeAssets.length > 0 ? t("未分类对象") : t("对象管理"))}</h1>
        {editorPanels && <div className="asset-editor-panels-jump">
          <Button variant="ghost" disabled={!active} onClick={() => panelContainer.current?.focus()}>
            {panels.length === 1 ? t("查看{value}", {values: {value: panels[0].title}}) : t("查看编辑面板")}
          </Button>
        </div>}
        {isObjectDetail && <div className="asset-editor-back">
          <Button variant="ghost" disabled={listActionsDisabled} onClick={() => returnToList(selected.id)}>
            <Icon name="arrowLeft" size="small" />
            <span>{selectedType ? t("返回{name}列表", {values: {name: selectedType.name}}) : t("返回对象列表")}</span>
          </Button>
        </div>}
        {!draft && <p aria-live={isObjectList ? "polite" : undefined}>{selected
          ? `${displayTypeName}${selected.description ? ` · ${selected.description}` : ""}`
          : selectedType ? `${searchActive ? `${visibleAssets.length} / ` : ""}${t("{count} 个对象", {count: scopeAssets.length, values: {count: scopeAssets.length}})}${viewMode === "list" ? t(" · {count} 个字段", {count: scopeFields.length, values: {count: scopeFields.length}}) : ""}`
            : scopeAssets.length > 0 ? t("保留的旧对象可继续查看和编辑；新对象需要从模板创建。") : t("先定义资产模板，再基于模板创建具体对象。")}</p>}
      </div>
      {isObjectList && <div className="asset-records-tools">
        <SearchField label={t("搜索对象")} placeholder={t("搜索名称、简介或字段值")} value={searchQuery}
          aria-controls="asset-object-results" disabled={!active || !snapshot.loaded || snapshot.loading || snapshot.blocked}
          onChange={event => setSearchQuery(event.currentTarget.value)}/>
        <div className="asset-view-switch" role="group" aria-label={t("查看模式")}>
          <IconButton label={t("列表视图")} aria-pressed={viewMode === "list"} disabled={viewSwitchDisabled}
            onClick={() => switchViewMode("list")}><Icon name="list"/></IconButton>
          <IconButton label={t("卡片视图")} aria-pressed={viewMode === "cards"} disabled={viewSwitchDisabled}
            onClick={() => switchViewMode("cards")}><Icon name="grid"/></IconButton>
        </div>
      </div>}
    </header>
    {(error || snapshot.error) && !fieldDraft && !deleting && <div className="asset-feedback" role="alert">
      <span>{t(error ?? snapshot.error ?? "")}</span>{!draft && <Button variant="ghost" disabled={!active || busy} onClick={() => void run(store.retry)}>{t("重试")}</Button>}
    </div>}
    {snapshot.loading && <p className="asset-editor-message" role="status">{t("正在读取对象资料…")}</p>}
    {draft ? <div className="asset-record-edit" data-panels={editorPanels ? "true" : undefined}>
      <div className="asset-record-edit-content">
        <form id={formId} className="asset-record-form" onSubmit={submit} noValidate aria-busy={busy || undefined}>
          <div className="asset-record-basics">
            <label className="asset-form-field"><span>{t("对象名称")}</span><TextField ref={nameInput} value={draft.name} disabled={disabled} required
              autoComplete="off" aria-label={t("对象名称")} placeholder={t("例如：林舟、御风诀、青铜古剑")}
              onChange={event => {setDraft({...draft, name: event.currentTarget.value}); setError(null);}}/>
              <span className="asset-form-help">{[...draft.name.trim()].length}/60</span></label>
            <p className="asset-editor-message">{t("资产模板：{name}", {values: {name: displayTypeName}})}</p>
            <label className="asset-form-field"><span>{t("对象简介")}<span className="asset-optional">{t("选填")}</span></span>
              <Textarea value={draft.description} disabled={disabled} aria-label={t("对象简介")}
                onChange={event => {setDraft({...draft, description: event.currentTarget.value}); setError(null);}}/>
              <span className="asset-form-help">{[...draft.description].length}/200</span></label>
            <AssetColorPicker t={t} value={draft.color} disabled={disabled}
              onChange={color => {setDraft({...draft, color}); setError(null);}}/>
          </div>
          {fieldSection(t("模板字段"), detailTemplateFields)}
          {customFields.length > 0 && fieldSection(t("专属属性"), customFields, true)}
          {draft.kind === "create" && <p className="asset-form-help">{t("创建对象后，可以继续添加只属于这个对象的专属属性。")}</p>}
        </form>
        {editorPanels}
      </div>
      <div className="asset-record-form-actions">
        <span className="asset-form-help" role="status">{panelEditing ? t("请先保存或取消面板中的编辑。") : busy ? t("正在保存…") : snapshot.dirty ? t("保存失败，输入已保留，请重试。") : t("填写完成后保存。")}</span>
        <Button variant="secondary" type="button" disabled={busy || panelEditing} onClick={cancel}>{snapshot.dirty ? t("关闭编辑") : t("取消")}</Button>
        <Button variant="primary" type="submit" form={formId} disabled={!active || busy || panelEditing || snapshot.blocked}>{snapshot.dirty ? t("重试保存") : draft.kind === "create" ? t("创建对象") : t("保存对象")}</Button>
      </div>
    </div> : snapshot.loaded && !snapshot.blocked && (selected ? <>
      {fieldSection(t("模板字段"), detailTemplateFields)}
      {fieldSection(t("专属属性"), customFields, true)}
      <p className="asset-form-help" role="status">{snapshot.saving ? t("正在保存…") : snapshot.dirty ? t("尚未保存") : t("已保存")}</p>
    </> : <>
      {scopeAssets.length > 0 || selectedType ? viewMode === "cards"
        ? visibleAssets.length > 0 ? <>
          <div className="asset-object-card-legend" aria-label={t("字段数量图例")}>
            <span><Icon name="layers" size="small"/>{t("模板字段")}</span>
            <span><Icon name="slidersHorizontal" size="small"/>{t("专属字段")}</span>
          </div>
          <ul id="asset-object-results" className="asset-object-cards" ref={cardList} aria-label={t("{value}对象卡片", {values: {value: selectedType?.name ?? t("未分类")}})}>
          {visibleAssets.map(asset => {
            const templateCount = asset.typeId === null ? 0 : templateFieldCounts.get(asset.typeId) ?? 0;
            const customCount = customFieldCounts.get(asset.id) ?? 0;
            return <MenuRegion key={asset.id} context={asset.id} label={t("对象“{name}”操作", {values: {name: asset.name}})} items={objectMenuItems}
              disabled={listActionsDisabled} fallbackFocus={() => editor.current}>
            <li className="asset-object-card" data-colored={isAssetColor(asset.color) || undefined}
              style={assetCardColorStyle(asset.color)}>
            <header><h2><Button variant="ghost" disabled={disabled} title={asset.name}
              aria-label={t("查看对象“{name}”", {values: {name: asset.name}})} onClick={() => showAsset(asset.id)}>
              {asset.name}
            </Button></h2>
              <div className="asset-object-card-counts">
                <span className="asset-object-field-count" data-field-scope="template" role="img"
                  aria-label={t("模板字段 {templateCount} 个", {values: {templateCount}})} title={t("模板字段：{templateCount} 个", {values: {templateCount}})}>
                  <Icon name="layers" size="small"/><span aria-hidden="true">{templateCount}</span>
                </span>
                <span className="asset-object-field-count" data-field-scope="custom" role="img"
                  aria-label={t("专属字段 {customCount} 个", {values: {customCount}})} title={t("专属字段：{customCount} 个", {values: {customCount}})}>
                  <Icon name="slidersHorizontal" size="small"/><span aria-hidden="true">{customCount}</span>
                </span>
              </div>
            </header>
            {asset.description.trim() !== "" && <p className="asset-object-card-summary">{asset.description}</p>}
          </li></MenuRegion>;})}
        </ul></> : <div id="asset-object-results" className="asset-object-empty">
          <p>{objectListEmptyTitle}</p>
          <span>{objectListEmptyHint}</span>
        </div>
        : <div id="asset-object-results" className="asset-object-table-scroll asset-object-table-frame" data-ui-density="compact" tabIndex={0} role="region" aria-label={t("对象数据表，可横向滚动")}>
        <table className="asset-object-table" aria-label={t("{value}对象列表", {values: {value: selectedType?.name ?? t("未分类")}})}>
          <thead><tr>
            <th scope="col">{t("对象名称")}</th>
            {scopeFields.map(field => <th scope="col" key={field.id} data-value-type={field.valueType}>{field.title}</th>)}
            <th scope="col" aria-label={t("对象操作")}/>
          </tr></thead>
          <tbody>{visibleAssets.map(asset => <MenuRegion key={asset.id} context={asset.id} label={t("对象“{name}”操作", {values: {name: asset.name}})} items={objectMenuItems}
            disabled={listActionsDisabled} fallbackFocus={() => editor.current}><tr>
            <th scope="row"><div className="asset-object-name"><Button variant="ghost" disabled={disabled}
              title={asset.name} aria-label={t("查看对象“{name}”", {values: {name: asset.name}})} onClick={() => showAsset(asset.id)}>
              <strong className="asset-object-name-label">{asset.name}</strong>
              {asset.description.trim() !== "" && <span className="asset-object-name-summary" title={asset.description}>{asset.description}</span>}
            </Button></div></th>
            {scopeFields.map(field => {
              const value = displayedValue(field, asset, snapshot.assets);
              return <td className="asset-object-value" key={field.id} data-value-type={field.valueType}>
                <span className="asset-object-cell-value" title={value}>{value}</span>
              </td>;
            })}
            <td className="asset-object-actions">
              <IconButton label={t("删除对象“{name}”", {values: {name: asset.name}})} disabled={disabled || resource.editing.size > 0}
                onClick={() => confirmAssetRemoval(asset)}><Icon name="trash"/></IconButton>
            </td>
          </tr></MenuRegion>)}{visibleAssets.length === 0 && <tr><td colSpan={scopeFields.length + 2}>
          <div className="asset-object-empty"><p>{objectListEmptyTitle}</p><span>{objectListEmptyHint}</span></div>
          </td></tr>}</tbody>
        </table>
      </div> : <div className="asset-editor-empty">
        <p>{types.length === 0 ? t("还没有资产模板。") : t("这个范围里还没有未分类对象。")}</p>
        <span>{types.length === 0
          ? t("在此处点击右键新建资产模板，定义字段后再创建对象。")
          : t("请先在导航中选择资产模板，再在此处点击右键新建对象。")}</span>
      </div>}
    </>)}
    <Dialog open={fieldDraft !== null && active} onOpenChange={open => {if (!open) cancel();}}
      title={fieldDraft?.kind === "renameField" ? t("修改专属属性标题") : t("添加专属属性")}
      description={t("只属于“{value}”，不会改变资产模板。", {values: {value: selected?.name ?? t("当前对象")}})}
      size="regular" initialFocus={fieldInput} finalFocus={editor} busy={busy}>
      {fieldDraft && <AssetSchemaForm t={t} draft={fieldDraft} types={types} busy={busy} error={error ?? snapshot.error} inputRef={fieldInput}
        onChange={next => {setFieldDraft(next); setError(null);}} onCancel={cancel} store={store}
        onSubmit={operation => void run(snapshot.dirty ? store.retry : operation, true)}/>}
    </Dialog>
    <Dialog open={deleting && active} onOpenChange={open => {if (!open) cancel();}}
      title={deleteTarget?.kind === "field" ? t("删除专属属性") : t("删除对象")} size="narrow" busy={busy}
      initialFocus={deleteCancel} finalFocus={editor}
      description={deleteTarget?.kind === "field"
        ? t("确定删除“{assetName}”的专属属性“{title}”及其填写的值吗？此操作无法撤销，资产模板和其他对象保持不变。", {values: {assetName: deleteTarget.assetName, title: deleteTarget.title}})
        : deleteTarget ? t("确定删除对象“{name}”吗？它的属性值和专属属性也会删除，此操作无法撤销。", {values: {name: deleteTarget.name}}) : undefined}>
      {(error || snapshot.error) && <p className="asset-form-error asset-delete-feedback" role="alert">{t(error ?? snapshot.error ?? "")}</p>}
      {deletionPendingSave && <p className="asset-form-help asset-delete-feedback" role="status">{t("删除变更尚未保存，请重试保存。")}</p>}
      <DialogActions>
        <Button variant="secondary" ref={deleteCancel} disabled={busy} onClick={cancel}>{deletionPendingSave ? t("关闭") : t("取消")}</Button>
        <Button variant="danger" disabled={!active || busy} onClick={removeConfirmed}>
          {busy ? t("正在删除…") : deletionPendingSave ? t("重试保存") : t("确认删除")}
        </Button>
      </DialogActions>
    </Dialog>
  </div>;
  return <MenuRegion label={isObjectList ? t("对象列表操作") : t("对象详情操作")}
    context={isObjectList ? selectedType?.id ?? null : selected?.id ?? null}
    items={isObjectList ? listMenuItems : detailMenuItems} disabled={draft !== null || listActionsDisabled}
    fallbackFocus={() => editor.current}>{content}</MenuRegion>;
}

export function AssetRecordsEditor(props: AssetViewProps & {
  assetEditor: AssetEditorService;
  onOpenAsset(sessionId: string, id: string): boolean;
}) {
  const project = useAssetProject(props);
  const t = useTranslation(props.i18n);
  return project.resource && project.session
    ? <RecordsEditor t={t} key={project.session.id} sessionId={project.session.id} assetEditor={props.assetEditor}
      resource={project.resource} active={project.active} canInteract={project.canInteract}
      onOpenTypes={props.onOpenTypes} onOpenAsset={props.onOpenAsset} onOpenAssetList={props.onOpenAssetList} contextMenus={props.contextMenus}/>
    : <div className="asset-type-editor"><p className="asset-editor-message">{t("请先打开一个项目。")}</p></div>;
}
