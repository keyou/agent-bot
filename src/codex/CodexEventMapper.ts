import { z } from "zod";
import type { ModelQueueStatus, PlanStep, ToolState } from "../runtime/types.js";
import type { TraeTaskPlanStep } from "./TraeTaskPlan.js";
import { toolTimestamp } from "../utils/toolTimestamp.js";
import { collaborationTool, type Collaboration } from "./SubagentTracker.js";
import { redactProviderRoute } from "./ProviderSwitch.js";
import { readTaskNotification, readTaskNotifications, type TaskNotificationActivity } from "./TraeTaskNotification.js";

// Optional TraeX extension; ordinary Codex notifications need no queue fields.
const modelQueueStatus = z.object({
  state: z.enum(["queued", "waiting", "ready"]),
  position: z.number().int().min(0).max(4_294_967_295).nullish(),
  message: z.string().nullish(),
  operation: z.enum(["contextCompaction"]).nullish(),
});

const modeChangeRequest = z.object({
  requestId: z.string().min(1),
  targetMode: z.enum(["plan", "default"]),
  sourceToolCallId: z.string().min(1).nullish(),
  reason: z.string(),
  allowedPrompts: z.array(z.object({ tool: z.string(), prompt: z.string() })).optional(),
});
const modeChangeResolution = z.object({
  requestId: z.string().min(1),
  targetMode: z.enum(["plan", "default"]),
  decision: z.enum(["approved", "rejected", "cancelled"]),
});

export type MappedCodexNotification =
  | { kind: "turn_started"; threadId: string; turnId: string; startedAt?: number }
  | { kind: "model_queue"; threadId: string; turnId: string; queue: ModelQueueStatus }
  | { kind: "runtime_error"; threadId: string; turnId: string; message: string; willRetry: boolean }
  | {
      kind: "token_usage";
      threadId: string;
      turnId: string;
      lastTokens: number;
      cumulativeTokens: number;
      lastTotalTokens?: number;
      cumulativeTotalTokens?: number;
      lastCachedTokens?: number;
      cumulativeCachedTokens?: number;
      lastOutputTokens?: number;
      cumulativeOutputTokens?: number;
      contextTokens?: number;
    }
  | {
      kind: "context_compaction";
      threadId: string;
      turnId: string;
      phase: "started" | "completed";
      compactionId?: string;
      timestampMs?: number;
    }
  | { kind: "agent_delta"; threadId: string; turnId: string; itemId: string; text: string }
  | {
      kind: "agent_message_phase";
      threadId: string;
      turnId: string;
      itemId: string;
      phase: "commentary" | "final_answer";
    }
  | {
      kind: "progress";
      threadId: string;
      turnId: string;
      activityId: string;
      text: string;
      append: boolean;
      reasoning?: { itemId: string; summaryIndex: number };
    }
  | { kind: "reasoning_delta"; threadId: string; turnId: string; itemId: string; contentIndex: number; text: string }
  | { kind: "reasoning_completed"; threadId: string; turnId: string; itemId: string; summary: string[]; content: string[] }
  | ({ kind: "mode_change_requested"; threadId: string; turnId: string } & z.infer<typeof modeChangeRequest>)
  | ({ kind: "mode_change_resolved"; threadId: string; turnId: string } & z.infer<typeof modeChangeResolution>)
  | { kind: "plan"; threadId: string; turnId: string; steps: TraeTaskPlanStep[]; source?: "taskV2" }
  | { kind: "tool"; phase: "started" | "updated"; threadId: string; turnId: string; tool: ToolState; collaboration?: Collaboration }
  | { kind: "subagent_activity"; threadId: string; turnId: string; agentThreadId: string; activity: string; eventId?: string }
  | { kind: "tool_output_delta"; threadId: string; turnId: string; toolId: string; delta: string }
  | {
      kind: "terminal";
      threadId: string;
      turnId: string;
      status: "completed" | "cancelled" | "failed";
      durationMs?: number;
      error?: string;
      taskNotifications?: TaskNotificationActivity[];
      taskNotificationFinalResponse?: string;
    };

export function mapCodexNotification(method: string, params: unknown): MappedCodexNotification | undefined {
  if (!isRecord(params)) return undefined;
  const threadId = stringValue(params.threadId);
  const turnId = stringValue(params.turnId) ?? (isRecord(params.turn) ? stringValue(params.turn.id) : undefined);
  if (!threadId || !turnId) return undefined;

  if (method === "queue/status") {
    const parsed = modelQueueStatus.safeParse(params);
    if (!parsed.success) return undefined;
    const { state, position, message, operation } = parsed.data;
    return { kind: "model_queue", threadId, turnId, queue: {
      state,
      ...(position == null ? {} : { position }),
      ...(message == null ? {} : { message: message.slice(0, 1_000) }),
      ...(operation == null ? {} : { operation }),
    } };
  }

  if (method === "error" && isRecord(params.error)) {
    const message = formatCodexError(params.error);
    if (!message || typeof params.willRetry !== "boolean") return undefined;
    return { kind: "runtime_error", threadId, turnId, message, willRetry: params.willRetry };
  }

  if (method === "mode/changeRequested") {
    const parsed = modeChangeRequest.safeParse(params);
    return parsed.success ? { kind: "mode_change_requested", threadId, turnId, ...parsed.data } : undefined;
  }
  if (method === "mode/changeResolved") {
    const parsed = modeChangeResolution.safeParse(params);
    return parsed.success ? { kind: "mode_change_resolved", threadId, turnId, ...parsed.data } : undefined;
  }
  if (method === "item/plan/delta") {
    const text = stringValue(params.delta);
    const itemId = stringValue(params.itemId);
    return text === undefined || !itemId ? undefined : {
      kind: "progress", threadId, turnId, activityId: `commentary:plan:${itemId}`, text, append: true,
    };
  }

  if (method === "turn/started") {
    return {
      kind: "turn_started",
      threadId,
      turnId,
      startedAt: isRecord(params.turn) ? secondsToMilliseconds(numberValue(params.turn.startedAt)) : undefined,
    };
  }

  if (
    method === "thread/tokenUsage/updated"
    && isRecord(params.tokenUsage)
    && isRecord(params.tokenUsage.last)
    && isRecord(params.tokenUsage.total)
  ) {
    const lastTokens = effectiveTokenCount(params.tokenUsage.last);
    const cumulativeTokens = effectiveTokenCount(params.tokenUsage.total);
    if (lastTokens === undefined || cumulativeTokens === undefined) return undefined;
    return {
      kind: "token_usage",
      threadId,
      turnId,
      lastTokens,
      cumulativeTokens,
      lastTotalTokens: totalTokenCount(params.tokenUsage.last),
      cumulativeTotalTokens: totalTokenCount(params.tokenUsage.total),
      lastCachedTokens: reportedTokenCount(params.tokenUsage.last.cachedInputTokens),
      cumulativeCachedTokens: reportedTokenCount(params.tokenUsage.total.cachedInputTokens),
      lastOutputTokens: reportedTokenCount(params.tokenUsage.last.outputTokens),
      cumulativeOutputTokens: reportedTokenCount(params.tokenUsage.total.outputTokens),
      contextTokens: numberValue(params.tokenUsage.last.totalTokens),
    };
  }

  if (method === "thread/compacted") {
    return { kind: "context_compaction", threadId, turnId, phase: "completed" };
  }

  if (method === "item/agentMessage/delta") {
    const text = stringValue(params.delta);
    const itemId = stringValue(params.itemId);
    return text === undefined || !itemId ? undefined : { kind: "agent_delta", threadId, turnId, itemId, text };
  }
  if (method === "item/commandExecution/outputDelta") {
    const delta = stringValue(params.delta);
    const toolId = stringValue(params.itemId);
    return delta === undefined || !toolId
      ? undefined
      : { kind: "tool_output_delta", threadId, turnId, toolId, delta };
  }
  if (method === "item/reasoning/summaryTextDelta") {
    const text = stringValue(params.delta);
    const itemId = stringValue(params.itemId);
    const summaryIndex = numberValue(params.summaryIndex);
    if (text === undefined || !itemId || !isReasoningIndex(summaryIndex)) return undefined;
    return {
      kind: "progress",
      threadId,
      turnId,
      activityId: `reasoning:${itemId}:${summaryIndex}`,
      reasoning: { itemId, summaryIndex },
      text,
      append: true,
    };
  }
  if (method === "item/reasoning/textDelta") {
    const text = stringValue(params.delta);
    const itemId = stringValue(params.itemId);
    const contentIndex = numberValue(params.contentIndex);
    if (text === undefined || !itemId || !isReasoningIndex(contentIndex)) return undefined;
    return { kind: "reasoning_delta", threadId, turnId, itemId, contentIndex, text };
  }
  if (method === "turn/plan/updated" && Array.isArray(params.plan)) {
    const source = params.source === "taskV2" ? "taskV2" : undefined;
    const steps = params.plan.flatMap((value): TraeTaskPlanStep[] => {
      if (!isRecord(value) || typeof value.step !== "string") return [];
      const taskId = source ? stringValue(value.taskId) : undefined;
      return [{ text: value.step, status: mapPlanStatus(value.status), ...(taskId ? { taskId } : {}) }];
    });
    return { kind: "plan", threadId, turnId, steps, ...(source ? { source } : {}) };
  }
  if ((method === "item/started" || method === "item/completed") && isRecord(params.item)) {
    if (params.item.type === "taskNotification") {
      const activity = method === "item/completed" ? readTaskNotification(params.item) : undefined;
      return activity && { kind: "progress", threadId, turnId, ...activity, append: false };
    }
    if (params.item.type === "reasoning") {
      if (method !== "item/completed") return undefined;
      const itemId = stringValue(params.item.id);
      const summary = reasoningSections(params.item.summary);
      const content = reasoningSections(params.item.content);
      if (!itemId || !summary || !content) return undefined;
      return { kind: "reasoning_completed", threadId, turnId, itemId, summary, content };
    }
    if (params.item.type === "plan") {
      const itemId = stringValue(params.item.id);
      const text = stringValue(params.item.text);
      if (method !== "item/completed" || !itemId || text === undefined) return undefined;
      return { kind: "progress", threadId, turnId, activityId: `commentary:plan:${itemId}`, text, append: false };
    }
    if (params.item.type === "contextCompaction") {
      return {
        kind: "context_compaction",
        threadId,
        turnId,
        phase: method === "item/started" ? "started" : "completed",
        compactionId: stringValue(params.item.id),
        timestampMs: numberValue(method === "item/started" ? params.startedAtMs : params.completedAtMs),
      };
    }
    if (params.item.type === "agentMessage") {
      const itemId = stringValue(params.item.id);
      const phase = messagePhase(params.item.phase);
      if (!itemId || !phase) return undefined;
      return { kind: "agent_message_phase", threadId, turnId, itemId, phase };
    }
    const phase = method === "item/started" ? "started" : "updated";
    if (params.item.type === "collabAgentToolCall") {
      const mapped = collaborationTool(params.item, threadId, phase === "started",
        toolTimestamp(params.startedAtMs), toolTimestamp(params.completedAtMs));
      return mapped && { kind: "tool", phase, threadId, turnId, ...mapped };
    }
    if (params.item.type === "subAgentActivity") {
      const agentThreadId = nonEmptyString(params.item.agentThreadId);
      const activity = stringValue(params.item.kind);
      if (!agentThreadId || agentThreadId === threadId || !activity || activity === "interacted") return;
      return { kind: "subagent_activity", threadId, turnId, agentThreadId, activity, eventId: nonEmptyString(params.item.id) };
    }
    const tool = mapTool(params.item, phase, toolTimestamp(params.startedAtMs), toolTimestamp(params.completedAtMs));
    if (!tool) return undefined;
    return {
      kind: "tool",
      phase,
      threadId,
      turnId,
      tool,
    };
  }
  if (method === "turn/completed" && isRecord(params.turn)) {
    const status = params.turn.status;
    const mappedStatus = status === "interrupted" ? "cancelled" : status === "failed" ? "failed" : "completed";
    const error = formatCodexError(params.turn.error);
    const taskNotifications = readTaskNotifications(params.turn.items);
    const taskNotificationFinalResponse = taskNotifications.length && Array.isArray(params.turn.items)
      ? params.turn.items.flatMap((item) => {
          if (!isRecord(item) || item.type !== "agentMessage" || item.phase !== "final_answer") return [];
          const text = nonEmptyString(item.text);
          return text ? [text] : [];
        }).join("\n\n")
      : undefined;
    return {
      kind: "terminal",
      threadId,
      turnId,
      status: mappedStatus,
      durationMs: numberValue(params.turn.durationMs),
      error,
      ...(taskNotifications.length ? { taskNotifications } : {}),
      ...(taskNotificationFinalResponse ? { taskNotificationFinalResponse } : {}),
    };
  }
  return undefined;
}

function isReasoningIndex(value: number | undefined): value is number {
  return value !== undefined && Number.isSafeInteger(value) && value >= 0 && value < 10_000;
}

function reasoningSections(value: unknown): string[] | undefined {
  if (value === undefined) return [];
  return Array.isArray(value) && value.every((section) => typeof section === "string") ? value : undefined;
}

export function formatCodexError(error: unknown): string | undefined {
  if (!isRecord(error)) return undefined;
  const message = redactProviderRoute(stringValue(error.message)?.trim() ?? "");
  const details = redactProviderRoute(stringValue(error.additionalDetails)?.trim() ?? "");
  if (!message) return details || undefined;
  if (!details || message.includes(details)) return message;
  return details.includes(message) ? details : `${message}\n\n${details}`;
}

function mapTool(
  item: Record<string, unknown>,
  phase: "started" | "updated",
  startedAt?: number,
  completedAt?: number,
): ToolState | undefined {
  const id = stringValue(item.id);
  const type = stringValue(item.type);
  if (!id || !type) return undefined;
  const status = mapToolStatus(item.status, phase);
  if (type === "commandExecution") {
    const command = commandWithTargets(item);
    return {
      id,
      title: command,
      kind: "command",
      status,
      command,
      output: stringValue(item.aggregatedOutput),
      exitCode: numberValue(item.exitCode),
      startedAt,
      completedAt,
      error: status === "failed" ? stringValue(item.aggregatedOutput) : undefined,
    };
  }
  if (type === "fileChange") {
    let patchBudget = 16_000;
    const files = Array.isArray(item.changes)
      ? item.changes.flatMap((change): NonNullable<ToolState["files"]> => {
          if (!isRecord(change) || typeof change.path !== "string") return [];
          const kind = isRecord(change.kind) ? change.kind : undefined;
          const file = { path: change.path, moveTo: stringValue(kind?.move_path) };
          const diff = stringValue(change.diff);
          if (diff === undefined) return [file];
          const limit = Math.min(patchBudget, 4_000);
          const patch = diff.slice(0, limit).replace(/[\uD800-\uDBFF]$/u, "");
          patchBudget -= patch.length;
          return [{ ...file, ...countDiff(diff, kind?.type), patch: patch || undefined,
            patchTruncated: diff.length > patch.length ? true : undefined }];
        })
      : [];
    return { id, title: `修改 ${files.length} 个文件`, kind: "file_change", status, files, startedAt, completedAt };
  }
  if (type === "mcpToolCall" || type === "dynamicToolCall") {
    const tool = stringValue(item.tool) ?? "tool";
    const server = stringValue(item.server);
    const title = server ? `${server}.${tool}` : tool;
    const error = isRecord(item.error) ? stringValue(item.error.message) : undefined;
    const argumentsText = formatJson(item.arguments);
    const output = formatJson(type === "mcpToolCall" ? item.result : item.contentItems);
    return {
      id,
      title,
      kind: type === "mcpToolCall" ? "mcp" : "tool",
      status,
      command: argumentsText ? `${title}\n${argumentsText}` : title,
      output,
      error,
      startedAt,
      completedAt,
    };
  }
  if (type === "webSearch") {
    return mapWebSearchTool(item, id, status, startedAt, completedAt);
  }
  if (type === "imageView") {
    const imagePath = stringValue(item.path) ?? "image";
    return {
      id,
      title: `查看图片 ${imagePath}`,
      kind: "image_view",
      status,
      command: `view_image ${imagePath}`,
      imagePath,
      startedAt,
      completedAt,
    };
  }
  if (type === "imageGeneration") {
    const imagePath = nonEmptyString(item.savedPath);
    return {
      id,
      title: "生成图片",
      kind: "image_generation",
      status,
      command: nonEmptyString(item.revisedPrompt),
      imagePath,
      startedAt,
      completedAt,
    };
  }
  return undefined;
}

function commandWithTargets(item: Record<string, unknown>): string {
  const command = stringValue(item.command) ?? "Command";
  if ((command !== "Read" && command !== "Grep") || !Array.isArray(item.commandActions)) return command;
  const commands = item.commandActions.flatMap((action: unknown) => {
    if (!isRecord(action)) return [];
    if (command === "Read" && action.type === "read") {
      const target = nonEmptyString(action.path) ?? nonEmptyString(action.name);
      return target ? [`${command} ${target}`] : [];
    }
    if (command === "Grep" && action.type === "search") {
      const query = stringValue(action.query);
      const target = nonEmptyString(action.path);
      const parts = [query === undefined ? undefined : JSON.stringify(query), target]
        .filter((part): part is string => part !== undefined);
      return parts.length ? [`${command} ${parts.join(" · ")}`] : [];
    }
    return [];
  });
  return commands.length ? commands.join("\n") : command;
}

function mapWebSearchTool(
  item: Record<string, unknown>,
  id: string,
  status: ToolState["status"],
  startedAt?: number,
  completedAt?: number,
): ToolState {
  const action = isRecord(item.action) ? item.action : undefined;
  const actionType = stringValue(action?.type);
  const itemQuery = nonEmptyString(item.query);

  if (actionType === "openPage" || actionType === "open_page") {
    const url = nonEmptyString(action?.url);
    const target = displayWebTarget(url);
    return {
      id,
      title: target ? `打开网页 · ${target}` : "打开网页",
      kind: "web_search",
      status,
      command: url ? `open_page ${url}` : "open_page",
      startedAt,
      completedAt,
    };
  }

  if (actionType === "findInPage" || actionType === "find_in_page") {
    const url = nonEmptyString(action?.url);
    const pattern = nonEmptyString(action?.pattern);
    const target = displayWebTarget(url);
    const summary = pattern ?? target;
    return {
      id,
      title: summary ? `页内查找 · ${summary}` : "页内查找",
      kind: "web_search",
      status,
      command: [
        pattern ? `find_in_page ${JSON.stringify(pattern)}` : "find_in_page",
        url,
      ].filter((part): part is string => part !== undefined).join("\n"),
      startedAt,
      completedAt,
    };
  }

  const actionQueries = stringArray(action?.queries);
  const actionQuery = nonEmptyString(action?.query);
  const queries = actionQueries.length > 0
    ? actionQueries
    : actionQuery
      ? [actionQuery]
      : itemQuery
        ? [itemQuery]
        : [];
  const summary = queries.join("；");
  return {
    id,
    title: summary ? `网页搜索 · ${summary}` : "网页搜索",
    kind: "web_search",
    status,
    command: queries.length > 1
      ? `web_search\n${queries.map((query) => `- ${query}`).join("\n")}`
      : queries[0]
        ? `web_search ${JSON.stringify(queries[0])}`
        : "web_search",
    startedAt,
    completedAt,
  };
}

function displayWebTarget(url: string | undefined): string | undefined {
  if (!url) return undefined;
  try {
    const parsed = new URL(url);
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return `${parsed.host}${path}`;
  } catch {
    return url;
  }
}

function nonEmptyString(value: unknown): string | undefined {
  const text = stringValue(value)?.trim();
  return text || undefined;
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.flatMap((item) => {
        const text = nonEmptyString(item);
        return text ? [text] : [];
      })
    : [];
}

function mapPlanStatus(value: unknown): PlanStep["status"] {
  if (value === "completed") return "completed";
  if (value === "inProgress" || value === "in_progress") return "in_progress";
  return "pending";
}

function mapToolStatus(value: unknown, phase: "started" | "updated"): ToolState["status"] {
  if (value === "completed") return "completed";
  if (value === "failed" || value === "declined") return "failed";
  return phase === "updated" ? "completed" : "running";
}

function countDiff(diff: string, kind: unknown): { additions: number; deletions: number } {
  const lines = diff.split("\n");
  if (kind === "add" || kind === "delete") {
    const length = diff ? lines.length - Number(diff.endsWith("\n")) : 0;
    return kind === "add" ? { additions: length, deletions: 0 } : { additions: 0, deletions: length };
  }
  let additions = 0, deletions = 0, hunk = false;
  for (const line of lines) {
    if (line.startsWith("@@ ")) hunk = true;
    else if (line[0] === "+" && (hunk || !line.startsWith("+++"))) additions++;
    else if (line[0] === "-" && (hunk || !line.startsWith("---"))) deletions++;
  }
  return { additions, deletions };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function numberValue(value: unknown): number | undefined {
  return typeof value === "number" ? value : undefined;
}

function effectiveTokenCount(usage: Record<string, unknown>): number | undefined {
  const inputTokens = numberValue(usage.inputTokens);
  const cachedInputTokens = numberValue(usage.cachedInputTokens) ?? 0;
  const outputTokens = numberValue(usage.outputTokens);
  if (inputTokens !== undefined || outputTokens !== undefined) {
    return Math.max(0, (inputTokens ?? 0) - cachedInputTokens) + Math.max(0, outputTokens ?? 0);
  }
  return numberValue(usage.totalTokens);
}

function reportedTokenCount(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : undefined;
}

function totalTokenCount(usage: Record<string, unknown>): number | undefined {
  const reported = reportedTokenCount(usage.totalTokens);
  if (reported !== undefined) return reported;
  const input = reportedTokenCount(usage.inputTokens);
  const output = reportedTokenCount(usage.outputTokens);
  return input === undefined || output === undefined ? undefined : input + output;
}

function secondsToMilliseconds(value: number | undefined): number | undefined {
  return value === undefined ? undefined : value * 1_000;
}

function messagePhase(value: unknown): "commentary" | "final_answer" | undefined {
  return value === "commentary" || value === "final_answer" ? value : undefined;
}

function formatJson(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === "string") return value;
  return JSON.stringify(value, null, 2);
}
