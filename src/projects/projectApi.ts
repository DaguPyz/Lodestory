import {isTauri} from "@tauri-apps/api/core";
import type {TauriInvokeService} from "@lodestory/sdk/tauri-invoke";

export type ProjectRecord = {
  id: string;
  name: string;
  path: string;
  lastOpenedAt: string;
};

export type RecentProject = ProjectRecord & { available: boolean };
export type OpenedProject = { project: ProjectRecord; projects: RecentProject[] };

function desktopCommand<T>(ti: TauriInvokeService, command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isTauri()) return Promise.reject(new Error("请在桌面应用中操作项目目录。"));
  return ti.invoke<T>(command, args);
}

export function listRecentProjects(ti: TauriInvokeService): Promise<RecentProject[]> {
  return isTauri() ? desktopCommand(ti, "list_recent_projects") : Promise.resolve([]);
}

export function openProject(ti: TauriInvokeService, path: string): Promise<OpenedProject> {
  return desktopCommand(ti, "open_project", { path });
}

export function createProject(ti: TauriInvokeService, parentPath: string, name: string): Promise<OpenedProject> {
  return desktopCommand(ti, "create_project", { parentPath, name });
}

export function relocateProject(ti: TauriInvokeService, id: string, path: string): Promise<OpenedProject> {
  return desktopCommand(ti, "relocate_project", { id, path });
}

export function removeRecentProject(ti: TauriInvokeService, id: string): Promise<RecentProject[]> {
  return desktopCommand(ti, "remove_recent_project", { id });
}

export function pickProjectDirectory(ti: TauriInvokeService, title: string): Promise<string | null> {
  return desktopCommand(ti, "pick_project_directory", { title });
}

export function projectErrorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "object" && error !== null && "message" in error && typeof error.message === "string") {
    return error.message;
  }
  return typeof error === "string" ? error : "项目操作失败，请重试。";
}

export function isUnavailableError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "project_unavailable";
}
