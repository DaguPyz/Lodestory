import type {Plugin} from "@lodestory/sdk";
import {agentContextKey} from "@lodestory/sdk/agent-context";
import {projectStorageKey} from "@lodestory/sdk/project-storage";
import {workbenchKey} from "@lodestory/sdk/workbench";
import {openAgentProject} from "./project";

export function createAgentContextPlugin(): Plugin {
    let remove: (() => Promise<void>) | undefined;
    return {
        id: "agent-context", version: "0.1.0", requires: [workbenchKey, projectStorageKey], provides: [agentContextKey],
        activate(context) {
            const workbench = context.get(workbenchKey);
            const storage = context.get(projectStorageKey);
            const projects = new Map<string, Awaited<ReturnType<typeof openAgentProject>>>();
            context.provide(agentContextKey, {
                getProject(id = workbench.getSnapshot().session?.id) {
                    return id ? projects.get(id)?.service ?? null : null;
                },
            });
            remove = context.track(workbench.registerParticipant({
                id: "agent-context", label: "AI 会话",
                async start({id}) {
                    const files = storage.getFiles(id);
                    if (!files) throw new Error("项目存储尚未就绪。");
                    const project = await openAgentProject(id, files);
                    projects.set(id, project);
                    const unsubscribe = workbench.subscribe(() => {
                        const state = workbench.getSnapshot();
                        if (state.session?.id !== id || state.busy) return;
                        unsubscribe();
                        void project.ready().catch(() => {
                        });
                    });
                    return {
                        async beforeLeave(reason) {
                            if (reason === "suspend") return true;
                            try {
                                await project.stop();
                                return true;
                            } catch {
                                return false;
                            }
                        },
                        dispose() {
                            unsubscribe();
                            projects.delete(id);
                            project.dispose();
                        },
                    };
                },
            }));
        },
        deactivate: () => remove?.(),
    };
}
