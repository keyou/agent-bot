import { turnUsageFields, formatNumber, formatTokenCount, type TurnUsageField } from "../presentation/TurnUsage.js";
import { approvalActivityId } from "../presentation/TurnStateReducer.js";
import { isSettledTurnStatus, modelQueueLabel } from "../presentation/turnStatus.js";
import { enableDiagramFences } from "./Diagram.js";
import MarkdownIt from "markdown-it";
import { highlightPreviewCode } from "./Syntax.js";
import type { ApprovalRequest, ToolState } from "../runtime/types.js";
import type { FileSummary, TurnActivity, TurnReasoningItem, TurnViewState, TurnViewStatus } from "../presentation/turnViewTypes.js";
import { isReplTool, normalizeToolOutput, previewToolHeading, renderableToolCommand } from "../local-files/ToolCommandDisplay.js";
import { turnReasoningItems } from "../presentation/turnReasoning.js";
import { visibleTurnActivities } from "../presentation/visibleTurnActivities.js";
import { formatModelQueueDuration, liveModelQueueActivity, systemActivityQuote, USER_ACTIVITY_ICON } from "../presentation/turnActivity.js";
import { displayRuntimeError } from "../runtime/responseErrors.js";
import { toolTimestamp } from "../utils/toolTimestamp.js";
import { turnAnswerFilename } from "../local-files/MarkdownExport.js";

import type { TurnPreviewResources, TurnPreviewDocument } from "../protocol/TurnPreviewDocument.js";
import { renderMarkdownDocument } from "./Markdown.js";
type PreviewFileUrl = TurnPreviewResources;
const toolStatusIcon = (status: ToolState["status"]) => status === "failed" ? "❌" : status === "running" ? "⏳" : "✅";
function fileUrl(resources: PreviewFileUrl | undefined, file: string, options?: {diff?: boolean}): string | undefined {
  const record = resources?.files[file]; return options?.diff ? record?.diff : record?.url;
}
const base64 = (value: string) => btoa(Array.from(new TextEncoder().encode(value), byte => String.fromCharCode(byte)).join(""));

const MARKDOWN = new MarkdownIt({
  breaks: true,
  html: false,
  linkify: true,
  typographer: false,
  highlight: highlightPreviewCode,
});
enableDiagramFences(MARKDOWN);
const validateLink = MARKDOWN.validateLink.bind(MARKDOWN);
MARKDOWN.validateLink = (url) => /^file:/iu.test(url) || validateLink(url);
const defaultLinkOpen = MARKDOWN.renderer.rules.link_open
  ?? ((tokens, index, options, _environment, renderer) => renderer.renderToken(tokens, index, options));
MARKDOWN.renderer.rules.link_open = (tokens, index, options, environment, renderer) => {
  tokens[index]?.attrSet("target", "_blank");
  tokens[index]?.attrSet("rel", "noreferrer noopener");
  return defaultLinkOpen(tokens, index, options, environment, renderer);
};

export type TurnPreviewLanguage = "zh" | "en";

const PREVIEW_LABELS = {
  zh: {
    live: "实时更新",
    waitingForUpdates: "等待更新",
    unavailable: "暂时不可用",
    reconnecting: "正在重连",
    elapsed: "耗时 ",
    unknown: "未知",
    plan: "计划",
    error: "错误",
    reasoning: "思考",
    finalAnswer: "最终回答",
    downloadMarkdown: "下载 Markdown",
    copyMarkdown: "复制 Markdown",
    generating: "回答生成中",
    command: "命令",
    result: "结果",
    output: "输出",
    resultError: "结果 / 错误",
    files: "文件",
    startingTime: "开始时间",
    noToolDetails: "没有可显示的工具详情。",
    fileChanges: "文件变更",
    model: "模型",
    modelCalls: "模型调用",
    modelCallsDescription: "本轮有效 Token 用量更新次数",
    contextTokens: "上下文",
    tools: "个工具",
    turnTokens: "本轮",
    totalTokens: "总计",
    nonCachedTokens: "非缓存",
    characters: "字符",
    truncated: "较早的活动已被运行时截断；本页展示 Agent Bot 当前保存的完整快照。",
    statuses: {
      starting: "正在启动",
      running: "正在处理",
      tool_running: "正在处理",
      waiting_for_approval: "等待确认",
      unknown: "待核实",
      completed: "已完成",
      cancelled: "已停止",
      failed: "执行失败",
    },
    toolStatuses: { completed: "成功", failed: "失败", running: "进行中" },
    toolImage: "工具图片",
  },
  en: {
    live: "Live updates",
    waitingForUpdates: "Waiting for updates",
    unavailable: "Temporarily unavailable",
    reconnecting: "Reconnecting",
    elapsed: "Duration ",
    unknown: "Unknown",
    plan: "Plan",
    error: "Error",
    reasoning: "Reasoning",
    finalAnswer: "Final answer",
    downloadMarkdown: "Download Markdown",
    copyMarkdown: "Copy Markdown",
    generating: "Generating answer",
    command: "Command",
    result: "Result",
    output: "Output",
    resultError: "Result / error",
    files: "Files",
    startingTime: "Start time",
    noToolDetails: "No tool details available.",
    fileChanges: "File changes",
    model: "Model",
    modelCalls: "Model calls",
    modelCallsDescription: "Effective token usage updates in this turn",
    contextTokens: "Context",
    tools: "tools",
    turnTokens: "Turn",
    totalTokens: "Total",
    nonCachedTokens: "Non-cached",
    characters: "characters",
    truncated: "Earlier activities were truncated by the runtime; this page shows the complete snapshot currently saved by Agent Bot.",
    statuses: {
      starting: "Starting",
      running: "Processing",
      tool_running: "Processing",
      waiting_for_approval: "Waiting for approval",
      unknown: "Unverified",
      completed: "Completed",
      cancelled: "Stopped",
      failed: "Failed",
    },
    toolStatuses: { completed: "Success", failed: "Failed", running: "In progress" },
    toolImage: "Tool image",
  },
} as const;

function previewLabels(language: TurnPreviewLanguage) {
  return PREVIEW_LABELS[language];
}

export function detectTurnPreviewLanguage(
  acceptLanguage: string | string[] | undefined,
): TurnPreviewLanguage {
  const value = Array.isArray(acceptLanguage) ? acceptLanguage.join(",") : acceptLanguage;
  if (!value?.trim()) return "zh";
  const candidates = value.split(",")
    .map((item, index) => {
      const [tag, ...parameters] = item.trim().split(";");
      const quality = Number(parameters.find((parameter) => parameter.trim().startsWith("q="))?.trim().slice(2) ?? "1");
      return { tag: tag?.trim() ?? "", quality: Number.isFinite(quality) ? quality : 0, index };
    })
    .filter((item) => item.tag && item.quality > 0)
    .sort((left, right) => right.quality - left.quality || left.index - right.index);
  return /^zh(?:[-_]|$)/iu.test(candidates[0]?.tag ?? "") ? "zh" : "en";
}

export interface TurnPreviewSnapshot {
  content: string;
  metadata: string;
  status: TurnViewStatus;
  statusLabel: string;
  terminal: boolean;
}

export function isTurnPreviewState(value: unknown): value is TurnViewState {
  if (!value || typeof value !== "object") return false;
  const state = value as Partial<TurnViewState>;
  return typeof state.sessionId === "string"
    && typeof state.turnId === "string"
    && typeof state.startedAt === "number"
    && typeof state.status === "string"
    && Array.isArray(state.plan)
    && Array.isArray(state.completedTools)
    && Array.isArray(state.failedTools)
    && Array.isArray(state.fileSummary);
}

export function renderTurnPreviewBody(input: TurnPreviewDocument): string {
  const language = input.language;
  const snapshot = renderTurnPreviewSnapshot(input.state, input.resources, language, { deferDetails: true });
  return `  <header class="page-header">
    <div class="header-inner">
      <div class="header-top">
        <h1 title="Turn ${escapeAttribute(input.state.turnId)}">Turn Preview</h1>
        <span id="turn-status" class="status ${snapshot.status}" role="status">${escapeHtml(snapshot.statusLabel)}</span>
        <span id="turn-live" class="live ${snapshot.terminal ? "terminal" : "connected"}" role="status">${snapshot.terminal ? "" : escapeHtml(previewLabels(language).live)}</span>
      </div>
      <div id="turn-metadata" class="metadata">${snapshot.metadata}</div>
    </div>
  </header>
  <main id="turn-content">${snapshot.content}</main>`;
}

export function renderTurnPreviewPatch(
  state: TurnViewState, changed: Set<string>, removed: Set<string>,
  localFileUrl: PreviewFileUrl, language: TurnPreviewLanguage,
): TurnPreviewSnapshot & { removed: string[]; before: Record<string, string> } {
  const visible = visibleTurnActivities(state);
  const visibleIds = new Set(visible.map((activity) => activity.id));
  const suppressed = state.activities.filter((activity) => !visibleIds.has(activity.id)).map((activity) => activity.id);
  const partial = { ...state,
    activities: visible.filter((a) => changed.has(a.id)),
    reasoningItems: state.reasoningItems?.filter((r) => changed.has(`reasoning:${r.itemId}`)),
  };
  const order = [
    ...(state.reasoningItems ?? []).filter((r) => !r.afterActivityId).map((r) => `reasoning:${r.itemId}`),
    ...visible.flatMap((a) => [a.id, ...(state.reasoningItems ?? []).filter((r) => r.afterActivityId === a.id).map((r) => `reasoning:${r.itemId}`)]),
  ];
  const before = Object.fromEntries(order.flatMap((id, i) => changed.has(id) && order[i + 1] ? [[id, order[i + 1]]] : []));
  return { ...renderTurnPreviewSnapshot(partial, localFileUrl, language, { deferDetails: true }), removed: [...new Set([...removed, ...suppressed])], before };
}

export function renderTurnPreviewSnapshot(
  state: TurnViewState,
  localFileUrl?: PreviewFileUrl,
  language: TurnPreviewLanguage = "zh",
  options: { deferDetails?: boolean } = {},
): TurnPreviewSnapshot {
  const labels = previewLabels(language);
  const resolveFileUrl = localFileUrl;
  const renderText = (value: string): string => renderMarkdown(value, state.projectCwd, localFileUrl, language);
  const timeline = renderTimeline({ ...state, activities: visibleTurnActivities(state) }, renderText, resolveFileUrl, state.fullToolOutputs, state.fullToolErrors, language, state.projectCwd, options.deferDetails);
  const terminal = isTerminal(state.status);
  const waitingForProgress = !isSettledTurnStatus(state.status) && !state.finalResponse && !state.assistantText
    && !state.error && !state.approval && state.status !== "waiting_for_approval"
    && state.plan.length === 0 && state.fileSummary.length === 0;
  const timelineContent = timeline || (waitingForProgress
    ? `<div class="empty">${escapeHtml(language === "zh" ? "正在等待 Agent 返回进度…" : "Waiting for Agent progress…")}</div>`
    : "");
  const sections = [
    state.prompt || state.promptImagePaths?.length ? renderMessageActivity("prompt", state.prompt ?? "", "user prompt", renderText, renderMessageImages(state.promptImagePaths, resolveFileUrl, language)) : "",
    state.historyDetailError
      ? `<section class="notice" data-preview-key="history-detail"><h2>${language === "zh" ? "历史执行详情读取失败" : "Failed to load historical execution details"}</h2><pre>${escapeHtml(state.historyDetailError)}</pre><p>${language === "zh" ? "刷新页面重试；本轮执行状态未改变。" : "Refresh to retry; the Turn's execution status is unchanged."}</p></section>`
      : state.historyDetail === "summary"
        ? `<section class="notice" data-preview-key="history-detail">${language === "zh" ? "当前仅保存轮次摘要，尚未加载历史执行详情。" : "Only a Turn summary is saved; execution details have not been loaded."}</section>` : "",
    state.plan.length > 0 ? renderPlan(state, language) : "",
    state.activitiesTruncated
      ? `<div class="notice" data-preview-key="truncated">${escapeHtml(labels.truncated)}</div>`
      : "",
    `<section class="timeline" data-preview-key="timeline"${timelineContent ? "" : " hidden"}>${timelineContent}</section>`,
    state.fileSummary.length > 0 ? renderFileSummary(state, language, resolveFileUrl, options.deferDetails) : "",
    state.approval ? renderApprovalNotice(state.approval, renderText, language) : "",
    state.statusMessage ? `<section class="notice" data-preview-key="execution-status">${escapeHtml(state.statusMessage)}</section>` : "",
    state.error ? `<section class="result error-result" data-preview-key="error"><h2>${escapeHtml(labels.error)}</h2><pre>${escapeHtml(displayRuntimeError(state.error))}</pre></section>` : "",
    state.finalResponse
      ? renderFinalAnswer(state.finalResponse, state.turnId, renderText, language)
      : state.assistantText
        ? `<section class="result" data-preview-key="result"><h2>${escapeHtml(state.status === "unknown" ? labels.result : labels.generating)}</h2><div class="markdown">${renderText(state.assistantText)}</div></section>`
        : "",
  ].filter(Boolean).join("");
  return {
    content: sections,
    metadata: renderMetadata(state, language),
    status: state.status,
    statusLabel: modelQueueLabel(state, language) ?? statusLabel(state.status, language),
    terminal,
  };
}

function renderApprovalNotice(request: ApprovalRequest, renderText: (value: string) => string, language: TurnPreviewLanguage): string {
  const command = request.command?.trim();
  const commandApproval = command && request.kind !== "mode_change";
  const title = commandApproval ? language === "zh" ? "命令执行确认" : "Command approval" : request.title;
  const reason = commandApproval
    ? request.reason?.trim() || (request.title.trim() !== command ? request.title : "")
    : request.reason ?? "";
  const description = commandApproval
    ? `<p class="approval-reason">${escapeHtml(reason === command ? "" : reason)}</p>`
    : `<div class="markdown">${renderText(reason)}</div>`;
  const details = commandApproval
    ? `<details class="approval-details" data-activity-id="approval:${escapeAttribute(request.id)}"><summary>${language === "zh" ? "查看完整命令" : "View full command"}</summary><pre data-scroll-id="approval:${escapeAttribute(request.id)}:command">${escapeHtml(request.command!)}</pre></details>` : "";
  const instruction = request.automatic
    ? language === "zh" ? "自动执行模式：正在自动同意。" : "Auto mode: approving automatically."
    : language === "zh" ? "请在飞书任务卡片中确认或拒绝。" : "Approve or reject using the task card in Feishu.";
  return `<section class="notice" data-preview-key="approval"><h2>${escapeHtml(title)}</h2>${description}${details}<p>${instruction}</p></section>`;
}

function renderFinalAnswer(markdown: string, turnId: string, renderText: (value: string) => string, language: TurnPreviewLanguage): string {
  const labels = previewLabels(language);
  const filename = turnAnswerFilename(turnId);
  const icon = (paths: string): string => `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">${paths}</svg>`;
  const button = (action: string, label: string, paths: string): string => `<button type="button" class="answer-action" data-answer-action="${action}" title="${escapeAttribute(label)}" aria-label="${escapeAttribute(label)}">${icon(paths)}</button>`;
  const actions = button("download", labels.downloadMarkdown, '<path d="M12 3v12m-5-5 5 5 5-5M5 16v5h14v-5"/>')
    + button("copy", labels.copyMarkdown, '<rect x="8" y="8" width="12" height="13" rx="2"/><path d="M16 8V5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v9a2 2 0 0 0 2 2h3"/>');
  return `<section class="result final-result" data-preview-key="result" data-answer-markdown="${base64(markdown)}" data-answer-filename="${filename}"><div class="result-heading"><h2>${escapeHtml(labels.finalAnswer)}</h2>${actions}<span class="answer-feedback" data-answer-feedback role="status" aria-live="polite"></span></div><div class="markdown">${renderText(markdown)}</div></section>`;
}

function renderPlan(state: TurnViewState, language: TurnPreviewLanguage): string {
  const labels = previewLabels(language);
  const completed = state.plan.filter((step) => step.status === "completed").length;
  const items = state.plan.map((step) => {
    const marker = step.status === "completed" ? "✓" : step.status === "in_progress" ? "↻" : "○";
    return `<li class="${step.status}"><span>${marker}</span><span>${escapeHtml(step.text)}</span></li>`;
  }).join("");
  return `<section class="plan" data-preview-key="plan"><h2>${escapeHtml(labels.plan)} <span>${completed}/${state.plan.length}</span></h2><ol>${items}</ol></section>`;
}

function renderTimeline(
  state: TurnViewState,
  renderText: (value: string) => string,
  localFileUrl?: PreviewFileUrl,
  fullToolOutputs?: Record<string, string>,
  fullToolErrors?: Record<string, string>,
  language: TurnPreviewLanguage = "zh",
  projectCwd?: string,
  deferDetails = false,
): string {
  const activities = state.approval
    ? state.activities.filter((a) => a.id !== approvalActivityId(state.turnId, state.approval!.id)) : state.activities ?? [];
  const positions = new Map(activities.map((activity, index) => [activity.id, index]));
  const reasoning = new Map<number, TurnReasoningItem[]>();
  for (const item of turnReasoningItems(state)) {
    const position = item.afterActivityId ? positions.get(item.afterActivityId) ?? -1 : -1;
    const items = reasoning.get(position) ?? [];
    items.push(item);
    reasoning.set(position, items);
  }
  const renderReasoning = (position: number): string => (reasoning.get(position) ?? [])
    .map((item) => renderReasoningItem(item, state.projectCwd, localFileUrl, language, deferDetails)).join("");
  const queue = liveModelQueueActivity(state);
  return renderReasoning(-1) + activities.map((activity, index) => {
    const visible = activity.kind === "reasoning"
      ? activity.id.startsWith("commentary:") ? { ...activity, kind: "assistant" as const } : undefined
      : activity;
    return (visible ? renderActivity(visible, renderText, localFileUrl, fullToolOutputs, fullToolErrors, language, projectCwd, deferDetails,
      visible.kind === "system" && visible.category === "model_queue" && visible.id === queue?.id ? queue : undefined) : "")
      + renderReasoning(index);
  }).join("");
}

function reasoningPresentation(item: TurnReasoningItem): {
  title?: string;
  sections: Array<{ field: "summary" | "content"; parts: Array<{ index: number; text: string }> }>;
} {
  let title: string | undefined;
  const sections = (["summary", "content"] as const).map((field) => ({
    field,
    parts: item[field].map((text, index) => {
      const heading = !title && text?.trim() ? leadingReasoningHeading(text) : undefined;
      if (heading) title = heading.title;
      return { index, text: heading?.body ?? text };
    }).filter((part) => part.text?.trim()),
  }));
  return { title, sections };
}

function leadingReasoningHeading(text: string): { title: string; body: string } | undefined {
  const first = /^(?:[ \t]*\r?\n)*([^\r\n]*)(?:\r?\n|$)/u.exec(text);
  if (!first || !/^ {0,3}(?:#{1,6}[ \t]+|\*\*|__)/u.test(first[1])) return undefined;
  // Parse only a possible title line; collapsed panels must not render the full Markdown.
  const [block, inline] = MARKDOWN.parse(first[1], {});
  const tokens = inline?.children?.filter((token) => token.type !== "text" || token.content !== "") ?? [];
  const strongTitle = block?.type === "paragraph_open"
    && tokens[0]?.type === "strong_open" && tokens.at(-1)?.type === "strong_close"
    && tokens.slice(1, -1).every((token) => token.level > 0);
  if (block?.type !== "heading_open" && !strongTitle) return undefined;
  const title = tokens.map((token) => token.content).join("").trim();
  if (!title) return undefined;
  // Keep linked/image headings in the body so moving their text never discards an attachment or link.
  const keepHeading = tokens.some((token) => token.type === "link_open" || token.type === "image");
  return { title, body: keepHeading ? text : text.slice(first[0].length) };
}

function renderReasoningItem(
  item: TurnReasoningItem,
  cwd: string | undefined,
  localFileUrl: PreviewFileUrl | undefined,
  language: TurnPreviewLanguage,
  deferDetails: boolean,
): string {
  const presentation = reasoningPresentation(item);
  const hasBody = presentation.sections.some((section) => section.parts.length > 0);
  if (!presentation.title && !hasBody) return "";
  const title = presentation.title ?? previewLabels(language).reasoning;
  if (!hasBody) {
    return `<article class="reasoning-step" data-activity-id="reasoning:${escapeAttribute(item.itemId)}"><div class="reasoning-header" title="${escapeAttribute(title)}"><span class="reasoning-title">💭 ${escapeHtml(title)}</span></div></article>`;
  }
  const lazy = deferDetails ? lazyDetailAttributes(`reasoning:${item.itemId}`, (localFileUrl?.revisions["reasoning:" + item.itemId] ?? String(item.previewRevision ?? 0))) : "";
  const body = deferDetails ? lazyDetailBody() : renderReasoningBody(item, cwd, localFileUrl, language, presentation);
  return `<details class="reasoning-step" data-activity-id="reasoning:${escapeAttribute(item.itemId)}"${lazy}><summary class="reasoning-header" title="${escapeAttribute(title)}"><span class="reasoning-title">💭 ${escapeHtml(title)}</span></summary>${body}</details>`;
}

function renderReasoningBody(
  item: TurnReasoningItem,
  cwd: string | undefined,
  localFileUrl: PreviewFileUrl | undefined,
  language: TurnPreviewLanguage,
  presentation = reasoningPresentation(item),
): string {
  return presentation.sections.map(({ field, parts }) => {
    if (parts.length === 0) return "";
    const sections = parts.map(({ index, text }) => `<div class="markdown reasoning-part" data-reasoning-part="${index}">${renderMarkdown(text, cwd, localFileUrl, language)}</div>`).join("");
    return `<section class="reasoning-section" data-reasoning-field="${field}">${sections}</section>`;
  }).join("");
}

function renderActivity(
  activity: Exclude<TurnActivity, { kind: "reasoning" }>,
  renderText: (value: string) => string,
  localFileUrl?: PreviewFileUrl,
  fullToolOutputs?: Record<string, string>,
  fullToolErrors?: Record<string, string>,
  language: TurnPreviewLanguage = "zh",
  projectCwd?: string,
  deferDetails = false,
  queue?: ReturnType<typeof liveModelQueueActivity>,
): string {
  switch (activity.kind) {
    case "system":
      if (queue) {
        const timer = `<span data-live-queue-duration data-started-at="${queue.startedAt}">${formatModelQueueDuration(Date.now() - queue.startedAt)}</span>`;
        return `<article class="activity message system model_queue" data-activity="${escapeAttribute(activity.id)}"><div class="markdown"><blockquote><p>${escapeHtml(queue.label)} · ${language === "zh" ? "已等待" : "Waited"} ${timer}。</p></blockquote></div></article>`;
      }
      return renderMessageActivity(activity.id, systemActivityQuote(activity.text), `system ${activity.category}`, renderText);
    case "assistant":
      if (activity.id.startsWith("commentary:runtime-error:")) {
        return `<article class="activity message runtime-error" data-activity="${escapeAttribute(activity.id)}"><pre>${escapeHtml(displayRuntimeError(activity.text))}</pre></article>`;
      }
      return renderMessageActivity(activity.id, activity.text, "commentary", renderText);
    case "user":
      return renderMessageActivity(activity.id, activity.text, "user", renderText,
        renderMessageImages(activity.localImagePaths, localFileUrl, language), language === "zh" ? "用户补充" : "User message");
    case "tool":
      return renderToolActivity(activity.id, activity.tool, localFileUrl, fullToolOutputs, fullToolErrors, language, projectCwd, deferDetails);
  }
}

function renderMessageActivity(id: string, text: string, kind: string, renderText: (value: string) => string, images = "", userLabel?: string): string {
  const icon = userLabel ? `<span class="message-icon" role="img" aria-label="${escapeAttribute(userLabel)}">${USER_ACTIVITY_ICON}</span>` : "";
  return `<article class="activity message ${kind}${icon ? " with-icon" : ""}" data-activity="${escapeAttribute(id)}">${icon}<div class="markdown">${renderText(text)}${images}</div></article>`;
}

function renderMessageImages(paths: string[] | undefined, localFileUrl: PreviewFileUrl | undefined, language: TurnPreviewLanguage): string {
  if (!paths?.length) return "";
  return [...new Set(paths)].map((filePath, index) => {
    const label = language === "zh" ? `图片 ${index + 1}` : `Image ${index + 1}`;
    const unavailable = `<p class="muted">${escapeHtml(label)}${language === "zh" ? "不可用" : " unavailable"}</p>`;
    const url = fileUrl(localFileUrl, filePath);
    if (!url) return unavailable;
    try {
      const raw = new URL(url);
      if (raw.protocol !== "http:" && raw.protocol !== "https:") return unavailable;
      raw.searchParams.set("raw", "1");
      return `<p class="message-image"><img src="${escapeAttribute(raw.toString())}" alt="${escapeAttribute(label)}" loading="lazy"></p>`;
    } catch {
      return unavailable;
    }
  }).join("");
}

function renderToolActivity(
  activityId: string,
  tool: ToolState,
  localFileUrl?: PreviewFileUrl,
  fullToolOutputs?: Record<string, string>,
  fullToolErrors?: Record<string, string>,
  language: TurnPreviewLanguage = "zh",
  projectCwd?: string,
  deferDetails = false,
): string {
  const labels = previewLabels(language);
  const { title, command } = previewToolHeading(tool, labels.command);
  const titleMarkup = command
    ? `<code class="tool-command-title">${escapeHtml(title)}</code>`
    : `<span class="tool-title">${escapeHtml(title)}</span>`;
  const timing = renderToolTiming(tool, "header");
  const statusLabel = toolStatusLabel(tool.status, language);
  const icon = `<span class="tool-status-icon" role="img" aria-label="${escapeAttribute(statusLabel)}" title="${escapeAttribute(statusLabel)}">${toolStatusIcon(tool.status)}</span>`;
  const header = `<summary class="tool-header">${icon}<span class="tool-summary-content">${titleMarkup}</span><span class="tool-meta">${timing}</span></summary>`;
  const body = deferDetails
    ? lazyDetailBody()
    : renderToolBody(activityId, tool, localFileUrl, fullToolOutputs, fullToolErrors, language, projectCwd);
  const lazy = deferDetails ? lazyDetailAttributes(`tool:${activityId}`, (localFileUrl?.revisions["tool:" + activityId] ?? String(tool.previewRevision ?? 0))) : "";
  return `<article class="activity tool" data-activity="${escapeAttribute(activityId)}"><details class="tool-step" data-tool-status="${tool.status}" data-activity-id="${escapeAttribute(activityId)}"${lazy}>${header}${body}</details></article>`;
}

function renderToolBody(
  activityId: string,
  tool: ToolState,
  localFileUrl?: PreviewFileUrl,
  fullToolOutputs?: Record<string, string>,
  fullToolErrors?: Record<string, string>,
  language: TurnPreviewLanguage = "zh",
  projectCwd?: string,
): string {
  const labels = previewLabels(language);
  const repl = isReplTool(tool);
  const displayCommand = renderableToolCommand(tool.command, repl);
  const status = `<span class="tool-state ${tool.status}">${escapeHtml(toolStatusLabel(tool.status, language))}</span>`;
  const output = fullToolOutputs?.[tool.id] ?? tool.output;
  const error = fullToolErrors?.[tool.id] ?? tool.error;
  const sameError = Boolean(output && error && normalizeToolOutput(output) === normalizeToolOutput(error));
  const displayOutput = output && repl && !sameError ? formatReplOutput(output) : output;
  const displayError = sameError ? undefined : error;
  const detailParts = [
    displayCommand ? `<div class="tool-command"><span class="tool-command-prefix" aria-hidden="true">$</span><pre class="command-block${repl ? " repl-code" : ""}">${escapeHtml(displayCommand)}</pre></div>` : "",
    displayOutput
      ? renderToolOutput(sameError ? labels.resultError : repl ? labels.result : labels.output, displayOutput, sameError, repl)
      : "",
    displayError
      ? renderToolOutput(labels.error, displayError, true, repl)
      : "",
    renderToolImage(tool, localFileUrl, language),
    tool.files?.length
      ? `<ul class="files" aria-label="${escapeAttribute(labels.files)}">${tool.files.map((file) => renderFileEntry(file, localFileUrl, projectCwd)).join("")}</ul>`
      : "",
  ].filter(Boolean).join("");
  const footer = renderToolFooter(tool, (displayOutput?.length ?? 0) + (displayError?.length ?? 0), language);
  return `<div class="tool-body"><div class="tool-content" data-scroll-id="${escapeAttribute(`${activityId}:content`)}" tabindex="0">${detailParts || `<div class="muted">${escapeHtml(labels.noToolDetails)}</div>`}</div><div class="tool-footer">${footer}</div></div>`;
}

export function renderToolFooter(tool: ToolState, characterCount: number, language: TurnPreviewLanguage): string {
  const labels = previewLabels(language);
  const status = `<span class="tool-state ${tool.status}">${escapeHtml(toolStatusLabel(tool.status, language))}</span>`;
  const timestamp = toolTimestamp(tool.startedAt);
  const startedAt = timestamp === undefined ? undefined : new Date(timestamp);
  const startTime = startedAt
    ? `<time datetime="${startedAt.toISOString()}" title="${escapeAttribute(labels.startingTime)}">${new Intl.DateTimeFormat(language === "zh" ? "zh-CN" : "en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(startedAt)}</time>`
    : `<span title="${escapeAttribute(labels.startingTime)}">${escapeHtml(labels.unknown)}</span>`;
  return `${status}${startTime}${renderToolTiming(tool, "footer")}<span>${formatNumber(characterCount)} ${escapeHtml(labels.characters)}</span>`;
}

function formatReplOutput(value: string): string {
  const normalized = normalizeToolOutput(value);
  if (!normalized) return normalized;
  try {
    const parsed: unknown = JSON.parse(normalized);
    const text = extractReplOutputText(parsed);
    if (text) return text;
  } catch {
    // REPL providers may return plain text instead of JSON.
  }
  return normalizeReplText(normalized);
}

function extractReplOutputText(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  const content = record.content;
  if (!Array.isArray(content)) return undefined;
  const texts = content.flatMap((item): string[] => {
    if (!item || typeof item !== "object") return [];
    const text = (item as Record<string, unknown>).text;
    return typeof text === "string" && text.trim() ? [normalizeReplText(text)] : [];
  });
  return texts.length > 0 ? texts.join("\n\n") : undefined;
}

function normalizeReplText(value: string): string {
  return value
    .replaceAll("\\n", "\n")
    .replaceAll("\\r", "\r")
    .replace(/\r\n?/gu, "\n")
    .trim();
}

function renderToolOutput(
  label: string,
  value: string,
  error = false,
  repl = false,
): string {
  return `<pre class="tool-output${error ? " error-output" : ""}${repl ? " repl-result" : ""}" aria-label="${escapeAttribute(label)}">${escapeHtml(value)}</pre>`;
}

function renderToolTiming(tool: ToolState, placement: "header" | "footer"): string {
  const className = `tool-${placement}-timing`;
  const duration = toolDuration(tool);
  if (duration === undefined) {
    return `<span class="${className}">?</span>`;
  }
  const live = tool.status === "running" && toolTimestamp(tool.completedAt) === undefined;
  return `<span class="${className}"${live ? ` data-live-tool-duration data-started-at="${tool.startedAt}" data-short-duration="1"` : ""}>${formatShortDuration(duration)}</span>`;
}

function formatShortDuration(duration: string): string {
  const parts = duration.split(":").map(Number);
  const seconds = parts.at(-1) ?? 0;
  const minutes = parts.length > 2 ? (parts.at(-2) ?? 0) + (parts.at(-3) ?? 0) * 60 : parts.at(-2) ?? 0;
  return minutes > 0 ? `${minutes}:${String(seconds).padStart(2, "0")}` : seconds > 0 ? `${seconds}s` : "";
}

function renderToolImage(
  tool: ToolState,
  localFileUrl?: PreviewFileUrl,
  language: TurnPreviewLanguage = "zh",
): string {
  if (!tool.imagePath || !localFileUrl) return "";
  const viewerUrl = fileUrl(localFileUrl, tool.imagePath);
  if (!viewerUrl) return "";
  try {
    const rawUrl = new URL(viewerUrl);
    rawUrl.searchParams.set("raw", "1");
    return `<div class="tool-image"><img src="${escapeAttribute(rawUrl.toString())}" alt="${escapeAttribute(tool.title || previewLabels(language).toolImage)}"></div>`;
  } catch {
    return "";
  }
}

function renderFileSummary(
  state: TurnViewState,
  language: TurnPreviewLanguage,
  localFileUrl?: PreviewFileUrl,
  deferDetails = false,
): string {
  const labels = previewLabels(language);
  const body = deferDetails ? lazyDetailBody() : renderFileSummaryBody(state, localFileUrl);
  const lazy = deferDetails ? lazyDetailAttributes("files", (localFileUrl?.revisions.files ?? "0")) : "";
  return `<details class="files-summary" data-activity-id="turn:files-summary"${lazy}><summary><h2>${escapeHtml(labels.fileChanges)} <span>${state.fileSummary.length}</span></h2></summary>${body}</details>`;
}

function renderFileSummaryBody(state: TurnViewState, localFileUrl?: PreviewFileUrl): string {
  return `<ul class="files">${state.fileSummary.map((file) => renderFileEntry(file, localFileUrl, state.projectCwd)).join("")}</ul>`;
}

function lazyDetailAttributes(key: string, revision: string): string {
  return ` data-detail-key="${escapeAttribute(key)}" data-detail-revision="${revision}"`;
}

function lazyDetailBody(): string {
  return '<div data-detail-body><div class="detail-message" data-detail-message role="status"></div><div data-detail-content></div></div>';
}

export interface TurnPreviewDetail {
  key: string;
  revision: string;
  content: string;
  cursor?: number;
}

export function renderTurnPreviewDetail(
  state: TurnViewState,
  key: string,
  localFileUrl?: PreviewFileUrl,
  language: TurnPreviewLanguage = "zh",
): TurnPreviewDetail | undefined {
  const resolveFileUrl = localFileUrl;
  if (key === "files" && state.fileSummary.length > 0) {
    return { key, revision: (localFileUrl?.revisions.files ?? "0"), content: renderFileSummaryBody(state, resolveFileUrl) };
  }
  if (key.startsWith("reasoning:")) {
    const item = turnReasoningItems(state).find((item) => `reasoning:${item.itemId}` === key);
    if (!item) return undefined;
    const presentation = reasoningPresentation(item);
    if (!presentation.sections.some((section) => section.parts.length > 0)) return undefined;
    return { key, revision: (localFileUrl?.revisions["reasoning:" + item.itemId] ?? String(item.previewRevision ?? 0)),
      content: renderReasoningBody(item, state.projectCwd, localFileUrl, language, presentation) };
  }
  const activity = state.activities?.find((item) => item.kind === "tool" && `tool:${item.id}` === key);
  if (activity?.kind !== "tool") return undefined;
  return {
    key,
    revision: (localFileUrl?.revisions[key] ?? String(activity.tool.previewRevision ?? 0)),
    content: renderToolBody(activity.id, activity.tool, resolveFileUrl, state.fullToolOutputs, state.fullToolErrors, language, state.projectCwd),
  };
}

function renderFileEntry(file: FileSummary, localFileUrl?: PreviewFileUrl, projectCwd?: string): string {
  const label = `<code>${escapeHtml(localFileUrl?.files[file.path]?.label ?? file.path)}</code>`;
  const url = fileUrl(localFileUrl, file.path, { diff: true });
  const link = url
    ? `<a class="file-link" href="${escapeAttribute(url)}" target="_blank" rel="noreferrer noopener">${label}</a>`
    : label;
  return `<li>${link}${fileDelta(file)}</li>`;
}

function fileDelta(file: { additions?: number; deletions?: number }): string {
  const additions = file.additions ? `<span class="additions">+${file.additions}</span>` : "";
  const deletions = file.deletions ? `<span class="deletions">-${file.deletions}</span>` : "";
  return additions || deletions ? `<span class="file-delta">${additions}${deletions}</span>` : "";
}

function renderMetadata(state: TurnViewState, language: TurnPreviewLanguage): string {
  const labels = previewLabels(language);
  const usage = turnUsageFields(state, language);
  const renderField = ({ text, title }: TurnUsageField) =>
    `<span${title ? ` title="${escapeAttribute(title)}"` : ""}>${escapeHtml(text)}</span>`;
  const completedAt = state.completedAt ?? (isTerminal(state.status) && state.durationMs !== undefined
    ? state.startedAt + state.durationMs
    : undefined);
  const elapsed = `<span>${escapeHtml(labels.elapsed)}<strong${isSettledTurnStatus(state.status) ? "" : ` data-live-elapsed data-started-at="${state.startedAt}"`}>${completedAt === undefined && isSettledTurnStatus(state.status) ? escapeHtml(labels.unknown) : formatDuration((completedAt ?? Date.now()) - state.startedAt)}</strong></span>`;
  const fields = [
    elapsed,
    state.modelProvider?.trim() ? `<span title="Provider">${escapeHtml(state.modelProvider.trim())}</span>` : "",
    state.model?.trim() ? `<span title="${escapeAttribute(labels.model)}">${escapeHtml(state.model.trim())}</span>` : "",
    ...usage.tokens.map(renderField),
    state.latestContextTokens !== undefined && Number.isFinite(state.latestContextTokens) && state.latestContextTokens >= 0
      ? `<span title="${escapeAttribute(labels.contextTokens)}: ${formatNumber(state.latestContextTokens)} tokens">${escapeHtml(labels.contextTokens)} ${formatTokenCount(state.latestContextTokens)} tokens</span>` : "",
    ...usage.activity.map(renderField),
  ].filter(Boolean);
  return fields.join("");
}

function previewTitle(state: TurnViewState): string {
  const value = (state.prompt ?? state.taskTitle ?? "Turn Preview").replace(/\s+/gu, " ").trim();
  return value.length > 80 ? `${value.slice(0, 79)}…` : value;
}

function renderMarkdown(value: string, _cwd?: string, resources?: PreviewFileUrl, language?: TurnPreviewLanguage): string {
  return renderMarkdownDocument({kind: "markdown", text: value, references: resources?.references}, undefined, language);
}

function statusLabel(status: TurnViewStatus, language: TurnPreviewLanguage): string {
  return previewLabels(language).statuses[status];
}

function toolStatusLabel(status: ToolState["status"], language: TurnPreviewLanguage): string {
  return status === "completed"
    ? previewLabels(language).toolStatuses.completed
    : status === "failed"
      ? previewLabels(language).toolStatuses.failed
      : previewLabels(language).toolStatuses.running;
}

function toolDuration(tool: ToolState): string | undefined {
  const start = toolTimestamp(tool.startedAt);
  if (start === undefined) return undefined;
  const end = toolTimestamp(tool.completedAt) ?? (tool.status === "running" ? Date.now() : undefined);
  return end === undefined ? undefined : formatDuration(end - start);
}

function formatDuration(durationMs: number): string {
  const seconds = Math.max(0, Math.floor(durationMs / 1_000));
  const hours = Math.floor(seconds / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  const remainder = seconds % 60;
  return hours > 0
    ? `${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`
    : `${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
}

function isTerminal(status: TurnViewStatus): boolean {
  return status === "completed" || status === "cancelled" || status === "failed";
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

function escapeAttribute(value: string): string {
  return escapeHtml(value);
}
