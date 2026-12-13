import type {PluginAsyncContribution} from "./Plugin.js";
import {createServiceKey} from "./ServiceKey.js";

export type AgentScope = Readonly<{projectSessionId: string; sessionId: string}>;
export type AgentToolDeclaration = Readonly<{
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}>;
export type AgentToolEntry = AgentToolDeclaration & Readonly<{registrationId: string; modifiesProject: boolean}>;
export type AgentToolExecution = AgentScope & Readonly<{turnId: string; callId: string; signal: AbortSignal}>;
export type AgentChange = Readonly<{target: string; content: string}>;
type Arguments = Record<string, unknown>;
export type AgentTool = AgentToolDeclaration & {
  isAvailable?(scope: AgentScope): boolean;
  execute(args: Arguments, context: AgentToolExecution): Promise<unknown>;
} & ({modifiesProject?: false} | {
  modifiesProject: true;
  preview(args: Arguments, context: AgentToolExecution): AgentChange | Promise<AgentChange>;
});
export type AgentToolCall = AgentToolExecution & {
  name: string;
  registrationId: string;
  args: Arguments;
  authorize?(change: AgentChange): Promise<boolean>;
};
export type AgentToolResult = {ok: true; value: unknown} | {ok: false; error: string};
export interface AgentToolsService {
  registerTool(tool: AgentTool): PluginAsyncContribution;
  listTools(scope: AgentScope): AgentToolEntry[];
  invokeTool(call: AgentToolCall): Promise<AgentToolResult>;
}
export const agentToolsKey = createServiceKey<AgentToolsService>("app/agent-tools");
