import {
  AgentModelAccessError, type AgentModelAccess, type AgentModelAccessErrorCode, type AgentModelConnection,
  type AgentModelEndpoint, type AgentModelErrorDetails, type AgentModelProvider, type AgentModelSelection, type AgentModelSettings,
} from "@lodestory/sdk/agent-models";
import {isProviderBaseUrl, normalizeBaseUrl, providerPresets, type AgentModelSettingsService, type AgentModelProtocol} from "@lodestory/sdk/agent-models";

export type ConnectionDraft = Readonly<Omit<AgentModelConnection, "credentialRef"> & {
  apiKey: string;
  editKey: boolean;
  customBaseUrl: string;
}>;

export type Notice = Readonly<{tone: "info" | "success" | "error"; text: string; modelId?: string; details?: AgentModelErrorDetails}>;
export type ModelCatalog = Readonly<{status: "loading"} | {status: "ready"; source: "preset" | "remote"; modelIds: readonly string[]}
  | {status: "error"; notice: Notice}>;
type EditorSnapshot = Readonly<{
  connections: readonly ConnectionDraft[];
  selectedId: string | null;
  configuring: boolean;
  defaultModel: AgentModelSelection | null;
  dirty: boolean;
  saving: boolean;
  testingModelId: string | null;
  testResults: ReadonlyMap<string, Notice>;
  catalog: ModelCatalog | null;
  notice: Notice | null;
}>;

const accessMessages: Record<AgentModelAccessErrorCode, string> = {
  unavailable: "请在桌面客户端保存 API Key 或测试连接。",
  "invalid-address": "请填写有效的 HTTP 或 HTTPS API 基础地址。",
  "invalid-key": "API Key 包含无效字符。",
  "missing-key": "未找到此连接的 API Key，请重新填写。",
  "credential-unavailable": "无法访问系统凭据库，请检查系统权限后重试。",
  authentication: "认证失败，请检查服务商和 API Key。",
  "permission-denied": "服务商拒绝访问，请检查 API Key 的权限。",
  "not-found": "未找到请求的资源，请核对接口地址和模型 ID。",
  "model-unavailable": "模型「{model}」不存在，或当前 API Key 无权使用。",
  "invalid-request": "服务商拒绝了请求参数。",
  "rate-limit": "服务商限制了请求，请稍后重试。",
  "quota-exceeded": "API 额度不足，请检查服务商的用量和账单。",
  network: "无法连接模型服务，请检查地址和网络。",
  timeout: "连接测试超时，请稍后重试。",
  "invalid-response": "服务返回的内容不符合所选协议格式。",
  "provider-error": "模型服务未能完成请求。",
  cancelled: "已取消连接测试。",
};

function errorNotice(cause: unknown, fallback: string, modelId?: string): Notice {
  if (!(cause instanceof AgentModelAccessError)) return {tone: "error", text: fallback};
  return {tone: "error", text: accessMessages[cause.code], modelId, details: cause.details};
}

function catalogErrorNotice(cause: unknown): Notice {
  const notice = errorNotice(cause, "获取型号失败，请重试或手动添加。");
  const status = notice.details?.httpStatus;
  if (status === 404 || status === 405) return {...notice, text: "此厂商地址未提供型号列表，可手动添加。"};
  if (cause instanceof AgentModelAccessError && cause.code === "invalid-response") {
    return {...notice, text: "厂商返回的型号列表格式不兼容，可手动添加。"};
  }
  if (cause instanceof AgentModelAccessError && cause.code === "timeout") {
    return {...notice, text: "获取型号超时，请重试或手动添加。"};
  }
  return notice;
}

function modelConfig(modelId: string) {
  return {id: "mdl_" + crypto.randomUUID(), modelId};
}

function readEditor(settings: AgentModelSettings, selectedId?: string | null): EditorSnapshot {
  return {
    connections: settings.connections.map(({id, name, provider, baseUrl, protocol, models}) => ({
      id, name, provider, baseUrl, protocol, models, apiKey: "", editKey: false,
      customBaseUrl: provider === "custom" ? baseUrl : "",
    })),
    selectedId: selectedId === null ? null : settings.connections.find(connection => connection.id === selectedId)?.id
      ?? settings.defaultModel?.connectionId ?? settings.connections[0]?.id ?? null,
    configuring: false,
    defaultModel: settings.defaultModel,
    dirty: false,
    saving: false,
    testingModelId: null,
    testResults: new Map(),
    catalog: null,
    notice: null,
  };
}

export function createModelSettingsEditor(settings: AgentModelSettingsService, access: AgentModelAccess) {
  const readSaved = () => settings.getSnapshot();
  const listeners = new Set<() => void>();
  let snapshot = readEditor(readSaved());
  let disposed = false;
  let testController: AbortController | undefined;
  let catalogController: AbortController | undefined;
  let saveTask: Promise<unknown> | undefined;

  function publish(update: Partial<EditorSnapshot>) {
    if (disposed) return;
    snapshot = {...snapshot, ...update};
    for (const listener of listeners) listener();
  }

  function cancelTest() {
    testController?.abort();
    testController = undefined;
  }

  function cancelCatalog() {
    catalogController?.abort();
    catalogController = undefined;
  }

  function clearRequests() {
    cancelTest();
    cancelCatalog();
    return {testingModelId: null, testResults: new Map<string, Notice>(), catalog: null};
  }

  function selected() {
    return snapshot.connections.find(connection => connection.id === snapshot.selectedId);
  }

  function edit(connection: ConnectionDraft, update: Partial<EditorSnapshot> = {}) {
    publish({connections: snapshot.connections.map(item => item.id === connection.id ? connection : item),
      dirty: true, notice: null, ...update});
  }

  function referenceFor(draft: ConnectionDraft, saved = readSaved()) {
    const connection = saved.connections.find(item => item.id === draft.id);
    return connection && connection.provider === draft.provider && connection.baseUrl === normalizeBaseUrl(draft.baseUrl)
      ? connection.credentialRef : null;
  }

  function prepare(draft: ConnectionDraft, saved: AgentModelSettings) {
    const name = draft.name.trim();
    const baseUrl = normalizeBaseUrl(draft.baseUrl);
    const apiKey = draft.apiKey.trim();
    const credentialRef = referenceFor(draft, saved);
    const text = !name ? "请填写厂商名称。"
      : !baseUrl || !isProviderBaseUrl(draft.provider, baseUrl)
        ? draft.provider === "qwen" ? "请使用百炼公共地址或业务空间专属的 OpenAI 兼容地址。" : accessMessages["invalid-address"]
      : /\s/u.test(apiKey) ? accessMessages["invalid-key"]
      : draft.provider !== "custom" && !apiKey && !credentialRef ? "请填写 " + providerPresets[draft.provider].name + " API Key。" : null;
    if (text !== null || baseUrl === null) {
      const next = draft.id === snapshot.selectedId ? {} : clearRequests();
      publish({...next, selectedId: draft.id, configuring: true, notice: {tone: "error", text: text ?? accessMessages["invalid-address"]}});
      return null;
    }
    const connection: AgentModelConnection = {id: draft.id, name, provider: draft.provider, baseUrl,
      protocol: draft.protocol, credentialRef, models: draft.models};
    return {connection, apiKey};
  }

  function requestEndpoint({connection, apiKey}: NonNullable<ReturnType<typeof prepare>>): AgentModelEndpoint {
    return {protocol: connection.protocol, baseUrl: connection.baseUrl, credentialRef: connection.credentialRef, apiKey: apiKey || undefined};
  }

  async function persist(
    prepared: readonly NonNullable<ReturnType<typeof prepare>>[],
    defaultModel: AgentModelSelection | null,
    previous: AgentModelSettings,
  ) {
    const created: string[] = [];
    const connections: AgentModelConnection[] = [];
    try {
      for (const {connection, apiKey} of prepared) {
        if (!apiKey) {
          connections.push(connection);
          continue;
        }
        const credentialRef = await access.storeCredential(connection.baseUrl, apiKey);
        created.push(credentialRef);
        connections.push({...connection, credentialRef});
      }
      await access.saveSettings({schemaVersion: 1, connections, defaultModel});
    } catch (error) {
      await Promise.allSettled(created.map(reference => access.removeCredential(reference)));
      throw error;
    }
    const current = new Set(connections.map(connection => connection.credentialRef));
    const obsolete = previous.connections.flatMap(connection => connection.credentialRef && !current.has(connection.credentialRef)
      ? [connection.credentialRef] : []);
    const cleanup = await Promise.allSettled(obsolete.map(reference => access.removeCredential(reference)));
    return cleanup.some(result => result.status === "rejected");
  }

  return {
    available: access.available,
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    hasStoredKey: (draft: ConnectionDraft) => referenceFor(draft) !== null,
    select(id: string | null) {
      if (disposed || snapshot.saving || id === snapshot.selectedId
        || (id !== null && !snapshot.connections.some(connection => connection.id === id))) return;
      publish({...clearRequests(), selectedId: id, configuring: false, notice: null});
    },
    toggleConfiguration() {
      if (selected() && !disposed && !snapshot.saving) publish({configuring: !snapshot.configuring});
    },
    addConnection() {
      if (disposed || snapshot.saving) return false;
      const connection: ConnectionDraft = {id: "conn_" + crypto.randomUUID(), name: "", provider: "custom",
        baseUrl: "", protocol: "responses", models: [], apiKey: "", editKey: false, customBaseUrl: ""};
      publish({...clearRequests(), connections: [...snapshot.connections, connection], selectedId: connection.id,
        configuring: true, dirty: true, notice: null});
      return true;
    },
    removeConnection(connectionId: string) {
      if (disposed || snapshot.saving || snapshot.selectedId !== connectionId) return;
      publish({...clearRequests(), connections: snapshot.connections.filter(item => item.id !== connectionId),
        selectedId: null, configuring: false, dirty: true, notice: null,
        defaultModel: snapshot.defaultModel?.connectionId === connectionId ? null : snapshot.defaultModel});
    },
    setField(field: "name" | "baseUrl" | "apiKey", value: string) {
      const connection = selected();
      if (!connection || disposed || snapshot.saving || connection[field] === value) return;
      if (field === "baseUrl") {
        if (connection.provider !== "custom" && connection.provider !== "qwen") return;
        const customBaseUrl = connection.provider === "custom" ? value : connection.customBaseUrl;
        edit({...connection, baseUrl: value, customBaseUrl, apiKey: "", editKey: false}, clearRequests());
      } else edit({...connection, [field]: value}, field === "apiKey" ? clearRequests() : undefined);
    },
    setProvider(provider: AgentModelProvider) {
      const connection = selected();
      if (!connection || disposed || snapshot.saving || provider === connection.provider) return;
      const preset = provider === "custom" ? null : providerPresets[provider];
      const name = !connection.name.trim() || Object.values(providerPresets).some(item => item.name === connection.name)
        ? preset?.name ?? "" : connection.name;
      edit({...connection, name, provider, baseUrl: preset?.baseUrl ?? connection.customBaseUrl,
        protocol: preset?.protocol ?? "responses", apiKey: "", editKey: false}, clearRequests());
    },
    setProtocol(protocol: AgentModelProtocol) {
      const connection = selected();
      if (connection?.provider === "custom" && !disposed && !snapshot.saving) edit({...connection, protocol}, clearRequests());
    },
    replaceKey() {
      const connection = selected();
      if (!connection || disposed || snapshot.saving || !access.available) return;
      edit({...connection, editKey: true}, {dirty: snapshot.dirty});
    },
    addModel(input: string) {
      const connection = selected();
      if (!connection || disposed || snapshot.saving) return false;
      const modelId = input.trim();
      if (!modelId || connection.models.some(model => model.modelId === modelId)) {
        publish({notice: {tone: "error", text: modelId ? "此厂商已配置该模型 ID。" : "请填写模型 ID。"}});
        return false;
      }
      edit({...connection, models: [...connection.models, modelConfig(modelId)]});
      return true;
    },
    setWindow(id: string, limit: number) {
      const connection = selected();
      if (!connection || disposed || snapshot.saving || !Number.isSafeInteger(limit) || limit < 1024) return;
      edit({...connection, models: connection.models.map(m => m.id === id ? {...m, contextWindow: limit} : m)});
    },
    removeModel(modelConfigId: string) {
      const connection = selected();
      if (!connection || disposed || snapshot.saving) return;
      const models = connection.models.filter(model => model.id !== modelConfigId);
      if (models.length === connection.models.length) return;
      const {defaultModel, testingModelId} = snapshot;
      const isDefault = defaultModel?.connectionId === connection.id && defaultModel.modelConfigId === modelConfigId;
      const testResults = new Map(snapshot.testResults);
      testResults.delete(modelConfigId);
      if (testingModelId === modelConfigId) cancelTest();
      edit({...connection, models}, {defaultModel: isDefault ? null : defaultModel,
        testingModelId: testingModelId === modelConfigId ? null : testingModelId, testResults});
    },
    showPresetModels() {
      const draft = selected();
      if (!draft || draft.provider === "custom" || disposed || snapshot.saving) return;
      const modelIds = providerPresets[draft.provider].modelIds;
      if (!modelIds.length) return;
      cancelCatalog();
      publish({catalog: {status: "ready", source: "preset", modelIds}, notice: null});
    },
    async fetchModels() {
      const draft = selected();
      if (!draft || disposed || snapshot.saving || !access.available) return;
      cancelCatalog();
      const prepared = prepare(draft, readSaved());
      if (!prepared) { publish({catalog: null}); return; }
      const controller = new AbortController();
      catalogController = controller;
      publish({catalog: {status: "loading"}, notice: null});
      try {
        const modelIds = await access.listModels(requestEndpoint(prepared), controller.signal);
        if (catalogController === controller) publish({catalog: {status: "ready", source: "remote", modelIds}});
      } catch (error) {
        if (catalogController === controller) publish({catalog: {status: "error", notice: catalogErrorNotice(error)}});
      } finally {
        if (catalogController === controller) catalogController = undefined;
      }
    },
    dismissCatalog() {
      if (snapshot.catalog === null) return;
      cancelCatalog();
      publish({catalog: null});
    },
    addCatalogModels(modelIds: readonly string[]) {
      const connection = selected();
      const catalog = snapshot.catalog;
      if (!connection || disposed || snapshot.saving || catalog?.status !== "ready") return false;
      const requested = new Set(modelIds);
      const configured = new Set(connection.models.map(model => model.modelId));
      const additions = catalog.modelIds.filter(id => requested.has(id) && !configured.has(id)).map(modelConfig);
      if (!additions.length) return false;
      edit({...connection, models: [...connection.models, ...additions]}, {catalog: null});
      return true;
    },
    setDefault(modelConfigId: string) {
      const connection = selected();
      if (!connection || disposed || snapshot.saving || !connection.models.some(model => model.id === modelConfigId)) return;
      publish({defaultModel: {connectionId: connection.id, modelConfigId}, dirty: true, notice: null});
    },
    async test(modelConfigId: string) {
      const draft = selected();
      const model = draft?.models.find(item => item.id === modelConfigId);
      if (!draft || !model || disposed || snapshot.saving || !access.available) return;
      cancelTest();
      publish({testingModelId: null});
      const prepared = prepare(draft, readSaved());
      if (!prepared) return;
      const controller = new AbortController();
      testController = controller;
      const results = new Map(snapshot.testResults);
      results.delete(model.id);
      publish({testingModelId: model.id, testResults: results, notice: null});
      try {
        await access.testConnection({...requestEndpoint(prepared), protocol: prepared.connection.protocol,
          modelId: model.modelId}, controller.signal);
        if (testController === controller) {
          publish({testResults: new Map(snapshot.testResults).set(model.id, {tone: "success", text: "测试通过"})});
        }
      } catch (error) {
        if (testController === controller) {
          const notice = errorNotice(error, "测试连接失败，请重试。", model.modelId);
          publish({testResults: new Map(snapshot.testResults).set(model.id, notice)});
        }
      } finally {
        if (testController === controller) {
          testController = undefined;
          publish({testingModelId: null});
        }
      }
    },
    async save() {
      if (disposed || !snapshot.dirty || snapshot.saving) return;
      cancelTest();
      cancelCatalog();
      publish({testingModelId: null, catalog: null});
      const previous = readSaved();
      const prepared: NonNullable<ReturnType<typeof prepare>>[] = [];
      for (const draft of snapshot.connections) {
        const value = prepare(draft, previous);
        if (!value) return;
        prepared.push(value);
      }
      const selectedId = snapshot.selectedId;
      publish({saving: true, notice: {tone: "info", text: "正在保存…"}});
      const task = persist(prepared, snapshot.defaultModel, previous);
      saveTask = task;
      try {
        const cleanupFailed = await task;
        publish({...readEditor(readSaved(), selectedId), notice: cleanupFailed
          ? {tone: "info", text: "已保存配置。旧凭据未能清理。"}
          : {tone: "success", text: "已保存模型配置。"}});
      } catch (error) {
        publish({saving: false, notice: errorNotice(error, "模型配置未能保存，请重试。")});
      } finally {
        saveTask = undefined;
      }
    },
    close() {
      cancelTest();
      cancelCatalog();
      if (!disposed) publish({...readEditor(readSaved()), saving: snapshot.saving});
    },
    async dispose() {
      disposed = true;
      cancelTest();
      cancelCatalog();
      listeners.clear();
      await saveTask?.catch(() => {});
      snapshot = readEditor(readSaved());
    },
  };
}

export type ModelSettingsEditor = ReturnType<typeof createModelSettingsEditor>;
