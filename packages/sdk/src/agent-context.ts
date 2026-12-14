import {createServiceKey} from "./ServiceKey.js";
import type {AgentModelSelection} from "./agent-models.js";
import type {AgentChange, AgentToolResult} from "./agent-tools.js";

export type AgentReference = Readonly<{
  sourceId: string; title: string; text: string;
  /** Location when the author attached a selection. Verify against live text before editing. */
  documentRange?: Readonly<{path: string; start: number; end: number}>;
}>;
export type AgentSession = Readonly<{
  id: string; title: string; model: AgentModelSelection | null;
  created: number; updated: number; count: number; deleting?: boolean;
}>;
/** Covers whole turns through this sequence and optionally a completed tool in the next turn. */
export type AgentSummary = Readonly<{through: number; afterCallId?: string; text: string}>;
export type AgentMessage =
  | {type: "text"; text: string}
  | {type: "tool"; name: string; args: Record<string, unknown>; callId: string; result?: AgentToolResult; change?: AgentChange};
export type AgentTurn = Readonly<{
  id: string; sequence: number; sessionId: string;
  model: AgentModelSelection; modelId: string; provider: string;
  input: string; references: readonly AgentReference[];
  messages: readonly AgentMessage[];
  status: "running" | "completed" | "failed" | "cancelled" | "interrupted";
  error?: string;
  usage?: {used: number; limit: number};
}>;
export type AgentHistory = {summary: AgentSummary | null; turns: readonly AgentTurn[]};
export type AgentSnapshot = Readonly<{
  sessions: readonly AgentSession[]; selected: string | null;
  memory: readonly string[]; turns: readonly AgentTurn[]; error: string | null;
}>;
export interface AgentProject {
  readonly projectSessionId: string;
  subscribe(listener: () => void): () => void;
  getSnapshot(): AgentSnapshot;
  create(model: AgentModelSelection | null): Promise<string>;
  select(id: string): Promise<void>;
  update(id: string, changes: Partial<Pick<AgentSession, "title" | "model">>): Promise<void>;
  setMemory(memory: readonly string[]): Promise<void>;
  loadEarlier(): Promise<void>;
  history(id: string): Promise<AgentHistory>;
  begin(turn: AgentTurn): Promise<void>;
  record(turn: AgentTurn, immediate: boolean): void;
  summarize(id: string, turnId: string, summary: AgentSummary): void;
  remove(id: string): Promise<void>;
  onStop(stop: (sessionId: string) => Promise<void>): () => void;
  flush(): Promise<void>;
}
export interface AgentContextService {
  getProject(projectSessionId?: string): AgentProject | null;
}
export const agentContextKey = createServiceKey<AgentContextService>("app/agent-context");
