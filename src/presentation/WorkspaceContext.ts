export const WORKSPACE_CONTEXT_PREFIX = "workspace:";
export const TEMPORARY_TASK_PREFIX = "sess_tmp_";

export function isTemporaryWorkspaceTask(sessionId: string): boolean {
  return sessionId.startsWith(TEMPORARY_TASK_PREFIX);
}

export function workspaceContextKey(sessionId: string): string {
  return WORKSPACE_CONTEXT_PREFIX + sessionId;
}

export function isWorkspaceContextKey(contextKey: string | undefined): boolean {
  return contextKey?.startsWith(WORKSPACE_CONTEXT_PREFIX) ?? false;
}
