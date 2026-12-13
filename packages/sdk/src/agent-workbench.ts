import {createServiceKey} from "./ServiceKey.js";
import type {AgentReference} from "./agent-context.js";
export interface AgentWorkbenchService {
  addReference(input: AgentReference & {projectSessionId: string}): Promise<void>;
}
export const agentWorkbenchKey = createServiceKey<AgentWorkbenchService>("app/agent-workbench");
