import {createServiceKey} from "./ServiceKey.js";
import type {AgentModelSelection} from "./agent-models.js";
import type {AgentScope} from "./agent-tools.js";
import type {AgentReference, AgentTurn} from "./agent-context.js";

export type AgentTurnEvent = AgentScope & {
  turnId: string;
  type: "started" | "compacting" | "compacted" | "delta" | "retry" | "tool" | "approval" | "result" | "usage" | "completed" | "failed" | "cancelled";
  turn: AgentTurn;
  delta?: string;
  callId?: string;
};
export interface AgentCoreService {
  startTurn(input: {sessionId: string; input: string; model?: AgentModelSelection; references?: readonly AgentReference[]}): Promise<string>;
  subscribe(listener: (event: AgentTurnEvent) => void): () => void;
  cancelTurn(turnId: string): Promise<void>;
  answerApproval(turnId: string, callId: string, allowed: boolean): void;
  clearSession(sessionId: string): Promise<void>;
}
export const agentCoreKey = createServiceKey<AgentCoreService>("app/agent-core");

export const agentPreferences: import("./config.js").ConfigItem<string> = Object.freeze({
  id: "agent.writingPreferences", effect: "live", defaultValue: "",
  validate: (value: unknown): value is string => typeof value === "string",
});
