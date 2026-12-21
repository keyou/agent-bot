import path from "node:path";
import { createHash } from "node:crypto";
import MarkdownIt from "markdown-it";
import { displayFilePath } from "../feishu/CardRenderer.js";
import { visibleTurnActivities } from "../presentation/visibleTurnActivities.js";
import { turnReasoningItems } from "../presentation/turnReasoning.js";
import type { TurnViewState } from "../presentation/turnViewTypes.js";
import type { ToolState } from "../runtime/types.js";
import type { TurnPreviewDocument, TurnPreviewResources } from "../protocol/TurnPreviewDocument.js";
import { rewriteMarkdownFileLinks } from "./MarkdownFileLinks.js";

export type PreviewFileUrl = (file: string, options?: {diff?: boolean}) => string | undefined;
const markdown = new MarkdownIt({html: false, breaks: true, linkify: true});
const validate = markdown.validateLink.bind(markdown);
markdown.validateLink = value => /^file:/iu.test(value) || validate(value);
const revision = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0, 24);

/** Authorization metadata accompanies raw content; this layer never produces browser markup. */
export function turnPreviewDocument(state: TurnViewState, localFileUrl?: PreviewFileUrl, language: "zh" | "en" = "zh",
  delta?: {changed: Set<string>; removed: Set<string>}, options: {details?: boolean} = {}): TurnPreviewDocument {
  let removed: string[] | undefined, before: Record<string, string> | undefined;
  if (delta) {
    const visible = visibleTurnActivities(state), ids = new Set(visible.map(activity => activity.id));
    removed = [...new Set([...delta.removed, ...state.activities.filter(activity => !ids.has(activity.id)).map(activity => activity.id)])];
    const order = [...(state.reasoningItems ?? []).filter(item => !item.afterActivityId).map(item => "reasoning:" + item.itemId),
      ...visible.flatMap(activity => [activity.id, ...(state.reasoningItems ?? []).filter(item => item.afterActivityId === activity.id).map(item => "reasoning:" + item.itemId)])];
    before = Object.fromEntries(order.flatMap((id, index) => delta.changed.has(id) && order[index + 1] ? [[id, order[index + 1]!]] : []));
    state = {...state, activities: visible.filter(activity => delta.changed.has(activity.id)),
      reasoningItems: state.reasoningItems?.filter(item => delta.changed.has("reasoning:" + item.itemId))};
  }
  const resources: TurnPreviewResources = { files: Object.create(null), references: {link: Object.create(null), image: Object.create(null)}, revisions: Object.create(null) };
  const file = (value: string) => {
    if (Object.hasOwn(resources.files, value)) return;
    const target = path.isAbsolute(value) || path.win32.isAbsolute(value) ? value : state.projectCwd ? path.resolve(state.projectCwd, value) : undefined;
    resources.files[value] = {label: displayFilePath(value, state.projectCwd), url: target ? localFileUrl?.(target) : undefined, diff: target ? localFileUrl?.(target, {diff: true}) : undefined};
  };
  const text = (value?: string) => {
    if (!value) return;
    const tokens = markdown.parse(value, {});
    const tracked: Array<{token: (typeof tokens)[number]; source: string; kind: "link" | "image"}> = [];
    const remember = (items: typeof tokens): void => { for (const token of items) {
      const kind = token.type === "link_open" ? "link" : token.type === "image" ? "image" : undefined;
      if (kind) tracked.push({token, kind, source: String(token.attrGet(kind === "link" ? "href" : "src") ?? "")});
      if (token.children) remember(token.children);
    }};
    remember(tokens);
    const authorizedImages = new Set<string>();
    rewriteMarkdownFileLinks(tokens, state.projectCwd ? path.join(state.projectCwd, "turn.md") : undefined, target => {
      const url = localFileUrl?.(target); return url ? new URL(url) : undefined;
    }, target => {
      const href = localFileUrl?.(target); if (!href) return;
      const url = new URL(href); url.searchParams.set("raw", "1"); authorizedImages.add(url.href); return url;
    });
    for (const {token, source, kind} of tracked) {
      const url = String(token.attrGet(kind === "link" ? "href" : "src") ?? "");
      const allowed = url && (kind === "link" || authorizedImages.has(url.split("#")[0]!) || /^data:image\/(?:gif|png|jpeg|webp);base64,/u.test(url));
      resources.references[kind][source] = allowed ? Object.fromEntries((token.attrs ?? []).map(([name, value]) => [name, String(value)])) : null;
    }
  };
  text(state.prompt); text(state.finalResponse); text(state.assistantText); text(state.approval?.reason);
  state.promptImagePaths?.forEach(file);
  if (options.details) state.fileSummary.forEach(item => file(item.path));
  resources.revisions.files = revision([state.fileSummary, state.projectCwd]);
  for (const item of turnReasoningItems(state)) {
    if (options.details) { item.summary.forEach(text); item.content.forEach(text); }
    resources.revisions["reasoning:" + item.itemId] = item.previewRevision === undefined ? revision([item.summary, item.content, state.projectCwd]) : String(item.previewRevision);
  }
  for (const activity of state.activities) {
    if (activity.kind === "tool") {
      const tool = activity.tool;
      if (options.details) { tool.files?.forEach(item => file(item.path)); if (tool.imagePath) file(tool.imagePath); }
      resources.revisions["tool:" + activity.id] = tool.previewRevision === undefined
        ? revision([tool, state.fullToolOutputs?.[tool.id], state.fullToolErrors?.[tool.id], state.projectCwd]) : String(tool.previewRevision);
    } else {
      text(activity.text); if (activity.kind === "user") activity.localImagePaths?.forEach(file);
    }
  }
  const documentState = { ...state, replyTarget: undefined, taskNotificationCard: undefined };
  if (!options.details) {
    const summary = (tool: ToolState): ToolState => ({ ...tool, output: undefined, error: undefined, files: undefined,
      command: tool.command?.slice(0, 6000) });
    documentState.fullToolOutputs = undefined; documentState.fullToolErrors = undefined;
    documentState.activeTool = state.activeTool ? summary(state.activeTool) : undefined;
    documentState.completedTools = state.completedTools.map(summary); documentState.failedTools = state.failedTools.map(summary);
    documentState.activities = state.activities.map(activity => activity.kind === "tool" ? {...activity, tool: summary(activity.tool)} : activity);
    documentState.reasoningItems = turnReasoningItems(state).map(item => ({...item,
      summary: item.summary.map(text => text.slice(0, 6000)), content: item.content.map(text => text.slice(0, 6000))}));
  }
  return {state: documentState, resources, language, terminal: ["completed", "cancelled", "failed"].includes(state.status),
    ...(delta ? {changed: [...delta.changed], removed, before} : {})};
}

/** Detail responses contain only the requested block, never other tools' complete output. */
export function selectTurnPreviewDetail(state: TurnViewState, key: string): TurnViewState | undefined {
  const selected: TurnViewState = { sessionId: state.sessionId, turnId: state.turnId, startedAt: state.startedAt,
    projectCwd: state.projectCwd, status: state.status, assistantText: "", activities: [], reasoningItems: [],
    plan: [], fileSummary: [], completedTools: [], failedTools: [] };
  if (key === "files" && state.fileSummary.length) { selected.fileSummary = state.fileSummary; return selected; }
  if (key.startsWith("reasoning:")) {
    const item = turnReasoningItems(state).find(item => "reasoning:" + item.itemId === key);
    if (!item) return;
    selected.reasoningItems = [item]; return selected;
  }
  const activity = state.activities.find(activity => activity.kind === "tool" && "tool:" + activity.id === key);
  if (activity?.kind !== "tool") return;
  selected.activities = [activity];
  const output = state.fullToolOutputs?.[activity.tool.id], error = state.fullToolErrors?.[activity.tool.id];
  if (output !== undefined) selected.fullToolOutputs = { [activity.tool.id]: output };
  if (error !== undefined) selected.fullToolErrors = { [activity.tool.id]: error };
  return selected;
}
