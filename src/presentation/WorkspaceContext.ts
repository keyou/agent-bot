export const WORKSPACE_CONTEXT_PREFIX = "workspace:";

export function workspaceContextKey(sessionId: string): string {
  return WORKSPACE_CONTEXT_PREFIX + sessionId;
}

export function isWorkspaceContextKey(contextKey: string | undefined): boolean {
  return contextKey?.startsWith(WORKSPACE_CONTEXT_PREFIX) ?? false;
}
