import {useEffect, useId, useRef, useState, useSyncExternalStore, type FormEvent, type ReactNode} from "react";
import type {AgentModel} from "@lodestory/sdk/agent-models";
import type {I18nService, Translate} from "@lodestory/sdk/i18n";
import {Button, Dialog, DialogActions, DialogClose, Icon, IconButton, SearchField, Select, TextField} from "@lodestory/ui";
import {normalizeBaseUrl, modelProtocols, providerPresets, type AgentModelProtocol, type AgentModelProvider} from "@lodestory/sdk/agent-models";
import type {ConnectionDraft, ModelSettingsEditor, Notice} from "./modelSettingsEditor";
import "./agent-model-settings.css";

type SettingsProps = {editor: ModelSettingsEditor; i18n: I18nService};
type ProviderProps = {connection: ConnectionDraft; editor: ModelSettingsEditor; t: Translate};
type EditorState = ReturnType<ModelSettingsEditor["getSnapshot"]>;

function useSettings({editor, i18n}: SettingsProps) {
  const state = useSyncExternalStore(editor.subscribe, editor.getSnapshot, editor.getSnapshot);
  const {t} = useSyncExternalStore(i18n.subscribe, i18n.getSnapshot, i18n.getSnapshot);
  return {state, t};
}

export function AgentModelSettingsHeader(props: SettingsProps) {
  const {state, t} = useSettings(props);
  return <div className="agent-model-settings-header-actions" data-ui-density="compact">
    <Button variant="ghost" disabled={state.saving} onClick={props.editor.addConnection}>
      <Icon name="plus" size="small"/>{t("添加厂商")}
    </Button>
  </div>;
}

function Feedback({notice, t}: {notice: Notice | null; t: Translate}) {
  const details = notice?.details;
  return <div className="agent-model-settings-notice" data-tone={notice?.tone}
    role={notice?.tone === "error" ? "alert" : "status"}>
    {notice?.tone === "success" && <Icon name="checkCircle" size="small"/>}
    {notice && <div>
      <div>{t(notice.text, {values: notice.modelId ? {model: notice.modelId} : undefined})}</div>
      {details && <div className="agent-model-settings-error-details">
        <code>HTTP {details.httpStatus}{details.providerCode && ` · ${details.providerCode}`}</code>
        {details.providerMessage && <div>{details.providerMessage}</div>}
      </div>}
    </div>}
  </div>;
}

export function AgentModelSettingsFooter({close, ...props}: SettingsProps & {close: ReactNode}) {
  const {state, t} = useSettings(props);
  return <div className="agent-model-settings-footer" data-ui-density="compact">
    <Feedback notice={state.notice} t={t}/>
    <div className="agent-model-settings-footer-actions">
      {close}
      <Button variant="primary" disabled={!state.dirty || state.saving} onClick={() => void props.editor.save()}>
        {t(state.saving ? "正在保存…" : "保存更改")}
      </Button>
    </div>
  </div>;
}

function ConnectionFields({connection, editor, t, saving}: ProviderProps & {saving: boolean}) {
  const id = useId();
  const provider = useRef<HTMLButtonElement>(null);
  const key = useRef<HTMLInputElement>(null);
  const savedKey = editor.hasStoredKey(connection);
  useEffect(() => { provider.current?.focus(); }, []);
  const keyPrompt = savedKey && !connection.editKey ? t("已配置")
    : connection.provider === "custom" ? t("输入 API Key（可选）")
      : t("输入 {provider} API Key", {values: {provider: providerPresets[connection.provider].name}});
  const qwen = connection.provider === "qwen";
  return <div className="agent-model-settings-fields">
    <div className="agent-model-settings-field">
      <span id={id + "-provider"}>{t("厂商类型")}</span>
      <Select ref={provider} aria-labelledby={id + "-provider"} value={connection.provider} disabled={saving}
        options={[...Object.entries(providerPresets).map(([value, item]) => ({value, label: item.name})), {value: "custom", label: t("自定义兼容接口")}]}
        onValueChange={value => { if (value) editor.setProvider(value as AgentModelProvider); }}/>
    </div>
    <div className="agent-model-settings-field">
      <label htmlFor={id + "-name"}>{t("厂商名称")}</label>
      <TextField id={id + "-name"} value={connection.name} autoComplete="off" disabled={saving}
        onChange={event => editor.setField("name", event.target.value)}/>
    </div>
    <div className="agent-model-settings-field agent-model-settings-full agent-model-settings-address">
      <div className="agent-model-settings-label">
        <label htmlFor={id + "-url"}>{t("API 基础地址")} <span className="agent-model-settings-note">Base URL</span></label>
        <span id={id + "-protocol"} className="agent-model-settings-note">{connection.provider === "custom"
          ? <Select aria-label={t("请求协议")} value={connection.protocol} disabled={saving}
              options={Object.entries(modelProtocols).map(([value, label]) => ({value, label}))}
              onValueChange={value => { if (value) editor.setProtocol(value as AgentModelProtocol); }}/>
          : modelProtocols[connection.protocol]}</span>
      </div>
      <TextField id={id + "-url"} type="url" value={connection.baseUrl} autoComplete="off" spellCheck={false}
        aria-describedby={id + "-protocol" + (qwen ? " " + id + "-url-hint" : "")} placeholder={t("填写模型服务的 API 基础地址")}
        readOnly={connection.provider !== "custom" && !qwen} disabled={saving}
        onChange={event => editor.setField("baseUrl", event.target.value)}/>
      {qwen && <div className="agent-model-settings-label">
        <span id={id + "-url-hint"} className="agent-model-settings-note">
          {t("默认使用北京地域。可粘贴百炼业务空间的 OpenAI 兼容地址，API Key 需与地域一致。")}
        </span>
        {connection.baseUrl !== providerPresets.qwen.baseUrl &&
          <Button variant="ghost" disabled={saving} onClick={() => editor.setField("baseUrl", providerPresets.qwen.baseUrl)}>
            {t("恢复默认地址")}
          </Button>}
      </div>}
    </div>
    <div className="agent-model-settings-field agent-model-settings-full">
      <div className="agent-model-settings-label">
        <label htmlFor={id + "-key"}>API Key</label>
        <span id={id + "-key-hint"} className="agent-model-settings-note">
          {t(editor.available ? "保存到系统凭据库" : "密钥、型号获取和连接测试需要桌面客户端")}
        </span>
      </div>
      <div className="agent-model-settings-credential">
        <TextField id={id + "-key"} ref={key} aria-describedby={id + "-key-hint"} type="password" value={connection.apiKey}
          autoComplete="new-password" placeholder={keyPrompt} disabled={saving || !editor.available}
          readOnly={savedKey && !connection.editKey} onChange={event => editor.setField("apiKey", event.target.value)}/>
        {savedKey && !connection.editKey && <Button disabled={saving || !editor.available}
          onClick={() => { editor.replaceKey(); key.current?.focus(); }}>{t("更换")}</Button>}
      </div>
    </div>
  </div>;
}

function ModelChooser({connection, editor, t, modelIds, preset, onClose}: ProviderProps & {
  modelIds: readonly string[]; preset: boolean; onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  const saved = new Set(connection.models.map(model => model.modelId));
  const choices = modelIds.filter(id => !saved.has(id));
  const visible = choices.filter(id => id.toLowerCase().includes(query.trim().toLowerCase()));
  const selected = choices.filter(id => checked.has(id));
  return <form className="agent-model-settings-catalog" onSubmit={event => {
    event.preventDefault();
    if (editor.addCatalogModels(selected)) onClose();
  }}>
    {choices.length > 0 ? <>
      {preset && <p className="agent-model-settings-note">{t("常用型号仅供选择，实际可用性取决于你的 API Key。")}</p>}
      <SearchField label={t("搜索型号")} value={query} onChange={event => setQuery(event.target.value)} autoFocus/>
      {visible.length > 0 ? <ul className="agent-model-settings-catalog-options" aria-label={t("可选型号")}>
        {visible.map(id => <li key={id}>
          <label>
            <input type="checkbox" checked={checked.has(id)} onChange={event => {
              const next = new Set(checked);
              if (event.target.checked) next.add(id); else next.delete(id);
              setChecked(next);
            }}/>
            <code>{id}</code>
          </label>
        </li>)}
      </ul> : <p className="agent-model-settings-note" role="status">{t("没有匹配的型号。")}</p>}
    </> : <p className="agent-model-settings-note" role="status">
      {t(preset ? "常用型号都已添加。" : modelIds.length ? "返回的型号都已添加。" : "厂商没有返回型号，可手动添加。")}
    </p>}
    <div className="agent-model-settings-catalog-actions">
      <Button variant="ghost" onClick={onClose}>{t("取消")}</Button>
      {choices.length > 0 && <Button type="submit" variant="primary" disabled={selected.length === 0}>
        {t("添加所选型号")}
      </Button>}
    </div>
  </form>;
}

function ModelList({connection, editor, t, state, onRemove}: ProviderProps & {
  state: EditorState; onRemove: (model: AgentModel) => void;
}) {
  const id = useId();
  const [adding, setAdding] = useState(false);
  const [modelId, setModelId] = useState("");
  const input = useRef<HTMLInputElement>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const presetButton = useRef<HTMLButtonElement>(null);
  const fetchButton = useRef<HTMLButtonElement>(null);
  const {defaultModel, saving, testingModelId, testResults, catalog} = state;
  const loading = catalog?.status === "loading";
  const hasPresets = connection.provider !== "custom" && providerPresets[connection.provider].modelIds.length > 0;
  const showingPresets = catalog?.status === "ready" && catalog.source === "preset";
  useEffect(() => { if (adding) input.current?.focus(); }, [adding]);
  const closeAdd = () => { setAdding(false); addButton.current?.focus(); };
  const closeCatalog = () => { editor.dismissCatalog(); (showingPresets ? presetButton : fetchButton).current?.focus(); };
  const add = (event: FormEvent) => {
    event.preventDefault();
    if (editor.addModel(modelId)) closeAdd(); else input.current?.focus();
  };
  return <section className="agent-model-settings-models" aria-labelledby={id + "-title"}>
    <div className="agent-model-settings-models-heading" data-ui-density="compact">
      <h4 id={id + "-title"}>{t("模型型号")}</h4>
      <div className="agent-model-settings-model-actions">
        {hasPresets && <Button ref={presetButton} variant="ghost" disabled={saving} aria-expanded={showingPresets}
          aria-controls={id + "-catalog"} onClick={() => {
            setAdding(false);
            if (showingPresets) closeCatalog(); else editor.showPresetModels();
          }}>
          <Icon name="layers" size="small"/>{t("常用型号")}
        </Button>}
        <IconButton ref={fetchButton} label={t(loading ? "获取中…" : "从厂商获取")}
          disabled={saving || loading || !editor.available} aria-busy={loading || undefined} aria-expanded={catalog !== null && !showingPresets}
          aria-controls={id + "-catalog"} onClick={() => {setAdding(false); void editor.fetchModels();}}>
          <Icon name="download" size="small"/>
        </IconButton>
        <IconButton ref={addButton} label={t("手动添加")} disabled={saving} aria-expanded={adding} aria-controls={id + "-manual"}
          onClick={() => {
            editor.dismissCatalog();
            if (!adding) setModelId("");
            setAdding(!adding);
          }}>
          <Icon name="plus" size="small"/>
        </IconButton>
      </div>
    </div>
    {connection.models.length === 0 && catalog === null && !adding && <p className="agent-model-settings-note agent-model-settings-models-empty">
      {t(hasPresets ? "选择常用型号、从厂商获取或手动填写模型 ID。"
        : editor.available ? "从厂商获取可选型号，或手动填写模型 ID。" : "填写服务端提供的模型 ID。")}
    </p>}
    <div id={id + "-catalog"} hidden={catalog === null}>
      {loading && <div className="agent-model-settings-catalog agent-model-settings-catalog-actions">
        <span className="agent-model-settings-note" role="status">{t("正在获取型号列表…")}</span>
        <Button variant="ghost" onClick={closeCatalog}>{t("取消")}</Button>
      </div>}
      {catalog?.status === "error" && <div className="agent-model-settings-catalog">
        <Feedback notice={catalog.notice} t={t}/>
      </div>}
      {catalog?.status === "ready" && <ModelChooser key={catalog.source} connection={connection} editor={editor} t={t}
        modelIds={catalog.modelIds} preset={showingPresets} onClose={closeCatalog}/>}
    </div>
    {connection.models.length > 0 && <ul className="agent-model-settings-model-rows">
      {connection.models.map(model => {
        const isDefault = defaultModel?.connectionId === connection.id && defaultModel.modelConfigId === model.id;
        const testing = testingModelId === model.id;
        const result = testResults.get(model.id);
        return <li key={model.id} className="agent-model-settings-model-row">
          <div className="agent-model-settings-model-line">
            <div className="agent-model-settings-model-identity">
              <code>{model.modelId}</code>
              {isDefault && <span className="agent-model-settings-default">{t("默认模型")}</span>}
            </div>
            <div className="agent-model-settings-model-actions" data-ui-density="compact">
              {testing ? <span className="agent-model-settings-note" role="status">{t("测试中…")}</span>
                : result?.tone === "success" && <Feedback notice={result} t={t}/>}
              {!isDefault && <IconButton label={t("将 {model} 设为默认", {values: {model: model.modelId}})}
                tooltip={t("设为默认")} disabled={saving} onClick={() => editor.setDefault(model.id)}>
                <Icon name="star" size="small"/>
              </IconButton>}
              <IconButton label={t("测试连接 {model}", {values: {model: model.modelId}})}
                tooltip={t(testing ? "测试中…" : "测试连接")} disabled={saving || !editor.available || testing}
                aria-busy={testing || undefined} onClick={() => void editor.test(model.id)}>
                <Icon name="activity" size="small"/>
              </IconButton>
              <IconButton label={t("删除型号 {model}", {values: {model: model.modelId}})}
                disabled={saving} onClick={() => onRemove(model)}><Icon name="trash" size="small"/></IconButton>
            </div>
          </div>
          <details className="agent-model-settings-note">
            <summary>{t("上下文容量")} · {model.contextWindow ?? 32768} tokens</summary>
            <TextField type="number" aria-label={t("上下文容量")} min={1024} defaultValue={model.contextWindow ?? 32768}
              disabled={saving} onBlur={e => {
                const limit = Number(e.currentTarget.value);
                if (Number.isSafeInteger(limit) && limit >= 1024) editor.setWindow(model.id, limit);
                else e.currentTarget.value = String(model.contextWindow ?? 32768);
              }}/>
          </details>
          {result?.tone === "error" && <Feedback notice={result} t={t}/>}
        </li>;
      })}
    </ul>}
    <div id={id + "-manual"} hidden={!adding}>
      {adding && <form className="agent-model-settings-add-model" onSubmit={add}>
        <div className="agent-model-settings-field">
          <label htmlFor={id + "-new-model"}>{t("模型 ID")}</label>
          <TextField ref={input} id={id + "-new-model"} value={modelId} autoComplete="off" spellCheck={false} disabled={saving}
            onChange={event => setModelId(event.target.value)}/>
        </div>
        <Button type="submit" disabled={saving}>{t("添加")}</Button>
        <Button variant="ghost" disabled={saving} onClick={closeAdd}>{t("取消")}</Button>
      </form>}
    </div>
  </section>;
}

const providerBrands = new Map(Object.entries(providerPresets).map(([brand, preset]) => [new URL(preset.baseUrl).hostname, brand]));

function providerBrand(connection: ConnectionDraft) {
  if (connection.provider !== "custom") return connection.provider;
  const baseUrl = normalizeBaseUrl(connection.baseUrl);
  return baseUrl ? providerBrands.get(new URL(baseUrl).hostname) : undefined;
}

function Provider({connection, editor, t, state}: ProviderProps & {state: EditorState}) {
  const id = useId();
  const [removing, setRemoving] = useState<AgentModel | "provider" | null>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const expanded = state.selectedId === connection.id;
  const configuring = expanded && state.configuring;
  const name = connection.name.trim() || t("未命名厂商");
  const deleteTitle = t(removing === "provider" ? "删除厂商" : "删除型号");
  const clearsDefault = state.defaultModel?.connectionId === connection.id
    && (removing === "provider" || removing?.id === state.defaultModel.modelConfigId);
  function confirmRemoval() {
    if (removing === "provider") editor.removeConnection(connection.id);
    else if (removing) editor.removeModel(removing.id);
    setRemoving(null);
  }
  const brand = providerBrand(connection);
  const haveKey = !!connection.apiKey.trim() || editor.hasStoredKey(connection);
  const keyStatus = t(haveKey ? "API Key 已配置" : "API Key 未配置");
  const collapsedSummary = connection.provider === "custom" ? t("自定义接口") : keyStatus;
  return <section className="agent-model-settings-provider" data-expanded={expanded || undefined} aria-labelledby={id + "-name"}>
    <div className="agent-model-settings-provider-header">
      <h3>
        <button type="button" className="agent-model-settings-provider-toggle" disabled={state.saving}
          aria-labelledby={id + "-name"} aria-describedby={id + "-meta"} aria-expanded={expanded}
          aria-controls={id + "-content"} onClick={() => editor.select(expanded ? null : connection.id)}>
          <Icon name={expanded ? "chevronDown" : "chevronRight"} size="small"/>
          <span className="agent-model-settings-provider-logo" data-brand={brand} aria-hidden="true">
            {!brand && <Icon name="network" size="small"/>}
          </span>
          <span className="agent-model-settings-provider-label">
            <span id={id + "-name"}>{name}</span>
            <span id={id + "-meta"} className="agent-model-settings-note">
              {expanded ? <>{keyStatus} · {modelProtocols[connection.protocol]}</> : collapsedSummary}
            </span>
          </span>
        </button>
      </h3>
      {configuring && <Button variant="ghost" disabled={state.saving} onClick={() => setRemoving("provider")}>
        <Icon name="trash" size="small"/>{t("删除厂商")}
      </Button>}
      {expanded && <Button variant="ghost" disabled={state.saving} aria-expanded={configuring}
        aria-controls={id + "-config"} onClick={editor.toggleConfiguration}>
        {t(configuring ? "收起配置" : "配置厂商")}
      </Button>}
    </div>
    <div id={id + "-content"} hidden={!expanded} className="agent-model-settings-provider-content">
      {expanded && <>
        <div id={id + "-config"} hidden={!configuring}>
          {configuring && <ConnectionFields connection={connection} editor={editor} t={t} saving={state.saving}/>}
        </div>
        <ModelList key={connection.provider} connection={connection} editor={editor} t={t} state={state} onRemove={setRemoving}/>
        <Dialog open={removing !== null} onOpenChange={open => { if (!open) setRemoving(null); }}
          title={deleteTitle} size="narrow" initialFocus={cancel}
          moveLabel={t("移动弹框：{title}", {values: {title: deleteTitle}})}
          moveHint={t("拖动标题移动；方向键移动，Shift 加速，Home 居中，拖动时按 Escape 取消。")}
          description={removing && <>
            {removing === "provider"
              ? t("保存更改后，将删除厂商「{name}」、旗下全部型号和本机保存的 API Key。", {values: {name}})
              : t("保存更改后，将从「{name}」删除型号「{model}」。", {values: {name, model: removing.modelId}})}
            {clearsDefault && <> {t("默认模型也将清空。")}</>}
          </>}>
          <DialogActions>
            <DialogClose ref={cancel}>{t("取消")}</DialogClose>
            <Button variant="danger" disabled={state.saving} onClick={confirmRemoval}>{t("确认删除")}</Button>
          </DialogActions>
        </Dialog>
      </>}
    </div>
  </section>;
}

export function AgentModelSettings(props: SettingsProps) {
  const {editor} = props;
  const {state, t} = useSettings(props);
  useEffect(() => () => editor.close(), [editor]);
  if (state.connections.length === 0) return <p className="agent-model-settings-note">{t("添加厂商后可配置它旗下的模型型号。")}</p>;
  return <div className="agent-model-settings" data-ui-density="compact">
    {state.connections.map(connection => <Provider key={connection.id} connection={connection} editor={editor} t={t} state={state}/>)}
  </div>;
}
