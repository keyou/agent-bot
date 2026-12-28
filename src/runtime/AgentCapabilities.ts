import type { AgentRuntime } from "./types.js";

/** Implemented features, not the protocol's theoretical feature set. Reading these must never start an Agent. */
export interface AgentCapabilities {
  workspace: boolean;
  steer: boolean;
  fork: boolean;
  /** The agent copies the whole session and cannot address individual turns. */
  forkLatestOnly?: boolean;
  reset: boolean;
  skills: boolean;
  temporary: boolean;
  resumeSession: boolean;
  imageInput: boolean;
  modelSelection: boolean;
  reasoningEffort: boolean;
}

export const basicCapabilities: Readonly<AgentCapabilities> = {
  workspace: true, steer: false, fork: false, reset: false, skills: false, temporary: false,
  resumeSession: false, imageInput: false, modelSelection: false, reasoningEffort: false,
};

export const appServerCapabilities: Readonly<AgentCapabilities> = {
  workspace: true, steer: true, fork: true, reset: true, skills: true, temporary: true,
  resumeSession: true, imageInput: true, modelSelection: true, reasoningEffort: true,
};

export function agentCapabilities(runtime: AgentRuntime, sessionId?: string): Readonly<AgentCapabilities> {
  return runtime.capabilities?.(sessionId) ?? (runtime.kind === "codex" ? appServerCapabilities : basicCapabilities);
}
