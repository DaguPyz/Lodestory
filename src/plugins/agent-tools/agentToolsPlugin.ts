import Ajv, {type ValidateFunction} from "ajv";
import type {Plugin} from "@lodestory/sdk";
import {agentToolsKey, type AgentScope, type AgentTool, type AgentToolResult, type AgentToolsService} from "@lodestory/sdk/agent-tools";

type Registration = {
  id: string;
  tool: AgentTool;
  validate: ValidateFunction;
  pending: Map<AbortController, Promise<AgentToolResult>>;
  remove(): Promise<void>;
};

const reserved = /^(?:applypatch|(?:read|write|list|create|move|delete|edit|open|remove|search|rename|copy)(?:files?|dir|directory|directories|folders?|path)|shell(?:command)?|localshell|exec(?:command|script)?|command|(?:execute|run)(?:command|shell|script|code)|codeexecution|script|eval|terminal|bash|sh|zsh|cmd|powershell|python|javascript|writestdin)$/i;
const failure = (error: string): AgentToolResult => ({ok: false, error});
const copy = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

export function createAgentTools() {
  const entries = new Map<string, Registration>();
  const schema = new Ajv({strict: false, ownProperties: true, addUsedSchema: false});
  let active = true;

  function available(entry: Registration, scope: AgentScope) {
    try {
      return active && !!scope.projectSessionId && !!scope.sessionId && (!entry.tool.isAvailable || entry.tool.isAvailable(scope))
        && entries.get(entry.tool.name) === entry;
    } catch { return false; }
  }

  const service: AgentToolsService = {
    registerTool(tool) {
      if (!active || !/^[a-zA-Z_][a-zA-Z0-9_-]{0,63}$/.test(tool.name) || reserved.test(tool.name.replace(/[_-]/g, ""))
        || !tool.description.trim() || tool.parameters?.type !== "object" || typeof tool.execute !== "function"
        || tool.modifiesProject && typeof tool.preview !== "function") throw new Error("工具声明无效或未获许可。");
      const {name} = tool;
      if (entries.has(name)) throw new Error("工具名称重复：" + name);
      const parameters = copy(tool.parameters);
      const validate = schema.compile(parameters);
      if (parameters.$async) throw new Error("工具参数需要同步校验。");
      const pending = new Map<AbortController, Promise<AgentToolResult>>();
      const remove = async () => {
        if (entries.get(name) === entry) entries.delete(name);
        for (const controller of pending.keys()) controller.abort();
        await Promise.allSettled(pending.values());
      };
      const entry: Registration = {id: crypto.randomUUID(), tool: {...tool, parameters}, validate, pending, remove};
      entries.set(name, entry);
      return Object.assign(remove, {associate() {}, check() {}, withdraw: remove});
    },
    listTools(scope) {
      return [...entries.values()].filter(entry => available(entry, scope)).map(({tool, id}) => ({
        name: tool.name, description: tool.description, parameters: copy(tool.parameters),
        modifiesProject: !!tool.modifiesProject, registrationId: id,
      }));
    },
    async invokeTool(call) {
      const entry = entries.get(call.name);
      const scope = Object.freeze({projectSessionId: call.projectSessionId, sessionId: call.sessionId});
      if (!entry || entry.id !== call.registrationId || !available(entry, scope)) return failure("工具已注销或当前不可用。");
      if (call.signal.aborted) return failure("调用已取消。");
      const controller = new AbortController();
      const {signal} = controller;
      const abort = () => controller.abort();
      call.signal.addEventListener("abort", abort, {once: true});
      const context = Object.freeze({...scope, turnId: call.turnId, callId: call.callId, signal});
      const run = Promise.resolve().then(async (): Promise<AgentToolResult> => {
        const args = copy(call.args);
        if (!entry.validate(args)) return failure("参数不符合声明：" + schema.errorsText(entry.validate.errors));
        if (signal.aborted || !available(entry, scope)) return failure("工具已不可用。");
        if (entry.tool.modifiesProject) {
          const change = await entry.tool.preview(copy(args), context);
          if (signal.aborted || !change.target || typeof change.content !== "string" || !call.authorize) return failure("修改未获授权。");
          const allowed = await Promise.race([call.authorize(copy(change)),
            new Promise<false>(resolve => signal.addEventListener("abort", () => resolve(false), {once: true}))]);
          if (!allowed) return failure("用户拒绝或已取消修改，禁止改用其他工具重试。");
        }
        if (signal.aborted || !available(entry, scope)) return failure("调用已取消或当前不可用。");
        const value = await entry.tool.execute(args, context);
        return signal.aborted ? failure("调用已取消。") : {ok: true, value: copy(value ?? null)};
      }).catch(error => failure(error instanceof Error ? error.message : "工具执行失败。"));
      entry.pending.set(controller, run);
      try { return await run; }
      finally {
        entry.pending.delete(controller);
        call.signal.removeEventListener("abort", abort);
      }
    },
  };
  return {service, async dispose() {
    active = false;
    await Promise.all([...entries.values()].map(entry => entry.remove()));
  }};
}

export function createAgentToolsPlugin(): Plugin {
  let tools: ReturnType<typeof createAgentTools>;
  return {
    id: "agent-tools", version: "0.1.0", requires: [], provides: [agentToolsKey],
    activate(context) {
      tools = createAgentTools();
      context.provide(agentToolsKey, tools.service);
    },
    deactivate: () => tools?.dispose(),
  };
}
