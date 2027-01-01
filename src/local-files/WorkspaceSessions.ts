import { modelContextOption, modelWithContext } from "../runtime/ModelContext.js";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { remoteWorkspacePrincipal } from "../connection/RemoteRequestRegistry.js";
import type { DeviceConnection } from "../connection/DeviceConnection.js";
import { WISH_BODY_LIMIT, wishRequestSchema } from "../protocol/WorkspaceWishes.js";
import { WORKSPACE_API_VERSION, WORKSPACE_DEVICE_CAPABILITIES, WORKSPACE_API_HEADER, WORKSPACE_NATIVE_AGENT } from "../protocol/WorkspaceContract.js";
import { ATTACHMENT_LIMIT_MESSAGE, MAX_ATTACHMENT_BYTES, MAX_OPERATION_BYTES } from "../protocol/WorkspaceAttachments.js";
import { readPackageVersion } from "../cli/packageVersion.js";
import { PetError } from "../pet/Companion.js";
import type { PetContext } from "../pet/World.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { closeSync, mkdtempSync, openSync, readSync, realpathSync, statSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import type { Duplex } from "node:stream";
import path from "node:path";
import MarkdownIt from "markdown-it";
import { decodeMarkdownTextEntities } from "../presentation/MarkdownText.js";
import type { MarkdownDocument } from "../protocol/WorkspaceContent.js";
import { enableVisualizations } from "../rendering/Visualization.js";
import { serveWorkspaceVisualization } from "./WorkspaceVisualization.js";
import { z } from "zod";
import { detectProjectlessWorkspace } from "../codex/ProjectlessWorkspace.js";
import { AppServerRequestError } from "../codex/AppServerConnection.js";
import { baseChatContextKey } from "../feishu/contextKey.js";
import type { Logger } from "pino";
import type { ProxySessionController } from "../proxy/ProxySessionController.js";
import { listTaskDirectories, readAdditionalProjects, saveAdditionalProjects, TASK_DIRECTORY_KIND, taskDirectoryId } from "../proxy/TaskMetadata.js";
import { displayRuntimeError } from "../runtime/responseErrors.js";
import { ThreadOccupiedError, TurnNotSubmittedError } from "../runtime/submissionErrors.js";
import { scheduleDisplayPrompt, scheduleInputSchema, type ScheduledJob, type ScheduledPromptAttachments } from "../scheduling/types.js";
import type { ToolState } from "../runtime/types.js";
import { skillReferenceSchema, skillReferencesSchema } from "../runtime/skills.js";
import { matchWorkspaceMessage, type DraftFeature, type QueuedPromptRecord, type SessionRecord, type StateStore, type WorkspaceMessageMatch } from "../state/StateStore.js";
import type { FileSummary, TurnViewState } from "../presentation/turnViewTypes.js";
import { liveModelQueueActivity } from "../presentation/turnActivity.js";
import { isTerminalTurnStatus } from "../presentation/turnStatus.js";
import { isTemporaryWorkspaceTask, isWorkspaceContextKey, TEMPORARY_TASK_PREFIX } from "../presentation/WorkspaceContext.js";
import { toolTextFields } from "../state/TurnToolText.js";
import type { SafeRestartStatus } from "../supervision/SafeRestartScheduler.js";
import { formatPreviewToolCommand, normalizeToolOutput } from "./ToolCommandDisplay.js";
import { recordedWorkspaceTimeline, workspaceTimeline, type WorkspaceActivity, type WorkspaceReasoning } from "./WorkspaceTimeline.js";
import { WorkspaceAppServerSessions, type WorkspaceAppServer, type ExternalSession } from "./WorkspaceAppServerSessions.js";
import { searchableConversation, WorkspaceConversationIndex } from "./WorkspaceConversationIndex.js";
import { predictionHistory, SUGGESTION_MAX_LENGTH, SuggestionThreads, WorkspaceSuggestions, type SuggestionRuntime } from "./WorkspaceSuggestions.js";
import type { DraftResult, RecordDraft } from "./WorkspaceDraftStats.js";
import { predictionInput, WorkspaceInputPredictions, type PredictionInput } from "./WorkspaceInputPredictions.js";
import { responsesApiChange, ResponsesApiStore } from "../config/ResponsesApiStore.js";
import { agentBotHome } from "../config/paths.js";
import { allowFromInput, type SettingsStore } from "../config/SettingsStore.js";
import { displaySettings, predictionSettings, suggestionSettings, type WorkspaceSettings } from "../config/schema.js";
import { deviceNameSchema } from "../protocol/DeviceStatusProtocol.js";
import { AgentBotAgent } from "../runtime/AgentBotAgent.js";
import { WORKSPACE_PNG_HEADER_BYTES, workspaceImageExtension, workspacePngDisplaySize } from "./WorkspaceImages.js";
import type { LocalFileViewerServer, LocalFileViewerService, MountedViewerService } from "./LocalFileViewerServer.js";
import { imageEntry, workspaceToolImagePaths } from "./WorkspaceToolImages.js";
import { workspaceFindPattern } from "./WorkspaceFindPattern.js";
import { isFileUrl, rewriteMarkdownFileLinks } from "./MarkdownFileLinks.js";
import { WORKSPACE_INSTANCE, WORKSPACE_INSTANCE_HEADER, WORKSPACE_REVISION, WORKSPACE_REVISION_HEADER } from "./WorkspacePage.js";
import { listProjectDirectories, resolveWorkspaceDirectoryAddress, resolveWorkspacePath, WorkspaceError } from "./WorkspaceFiles.js";
import { revealWorkspaceEntry, workspaceFileManager, type WorkspaceFileManager } from "./WorkspaceFileManager.js";
import { directWorkspaceOrigin, isDirectWorkspaceRequest } from "./WorkspaceOrigin.js";
import type { DailyUpdateMonitor } from "../updates/DailyUpdateMonitor.js";
import { workspaceTailEdit } from "./WorkspaceTail.js";
import { sendWorkspaceText } from "./WorkspaceTransfer.js";
import { turnAnswerFilename } from "./MarkdownExport.js";
import { turnUsageFields } from "../presentation/TurnUsage.js";
import { toolTimestamp } from "../utils/toolTimestamp.js";
import { formatStorageSize } from "../utils/formatStorageSize.js";
import { defaultResourcePromptFromCounts, queuedPromptContent } from "../utils/promptAttachments.js";
import { PROMPT_ANNOTATION_INSTRUCTION, PROMPT_QUOTE_TEXT_LIMIT, promptQuoteInstruction, promptQuoteTextLength, promptQuotesSchema, type PromptQuote } from "../utils/promptQuotes.js";
import type { TerminalWorkspaceAccess } from "../terminal/TerminalServer.js";

const TTL = 8 * 60 * 60_000;
const MAX_HISTORY = 20;
const INITIAL_HISTORY = 4;

function workspaceTurnTiming(row: {
  status: string; startedAt?: number | null; completedAt?: number | null; durationMs?: number | null;
}) {
  const startedAt = toolTimestamp(row.startedAt);
  const terminal = isTerminalTurnStatus(row.status);
  const recordedDuration = terminal && row.durationMs != null && Number.isFinite(row.durationMs) && row.durationMs >= 0
    ? row.durationMs : undefined;
  const completedAt = terminal ? toolTimestamp(row.completedAt)
    ?? (startedAt !== undefined && recordedDuration !== undefined ? startedAt + recordedDuration : undefined) : undefined;
  const durationMs = recordedDuration ?? (startedAt !== undefined && completedAt !== undefined && completedAt >= startedAt
    ? completedAt - startedAt : undefined);
  return { startedAt, terminal, completedAt, durationMs };
}

const TASK_PAGE_SIZE = 20;
const INITIAL_TASK_PAGE_SIZE = 5;
const INITIAL_RECENT_TASK_COUNT = 5;
const RECENT_TASK_WINDOW_MS = 7 * 24 * 60 * 60_000;
const HISTORY_BYTES = 512 * 1024;
const LIVE_TAIL_BATCH_MS = 100;
const MAX_EXECUTION_CHARS = 32_000;
const MAX_TOOL_FILE_ENTRIES = 200;
const attachmentData = z.string();
const attachmentKind = "workspace-prompt-files";
const workspacePromptKind = "workspace-prompt";
const id = z.string().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/u);
const toolPatchId = (file: Pick<NonNullable<ToolState["files"]>[number], "path" | "moveTo">) =>
  hash(JSON.stringify([file.path, file.moveTo])).slice(0, 32);
const key = z.uuid();
const networkChange = z.object({
  revision: z.string().length(64), host: z.string().min(1).max(1000), allowFrom: z.string().min(1).max(6400),
}).strict();
const suggestionInput = z.object({ task: id, turn: id, dismiss: z.boolean().optional() }).strict();
const suggestionRevision = 2;
const savedSuggestion = z.object({
  key: z.string(), text: z.string().max(SUGGESTION_MAX_LENGTH).nullable(), revision: z.number().optional(),
  receipt: z.string().uuid().optional(),
});
const suggestionKind = "workspace-draft-suggestion";
const savedWorkspacePrompt = z.object({
  action: z.enum(["send", "steer", "queue"]),
  text: z.string(),
  turn: id.optional(),
  quotes: promptQuotesSchema.optional(),
  skills: skillReferencesSchema.optional(),
  attachments: z.object({
    images: z.array(z.string()),
    files: z.array(z.object({ fileName: z.string(), filePath: z.string() })),
  }),
});
function displaySubmittedPrompt(text: string | null, saved?: z.output<typeof savedWorkspacePrompt>, imported = false) {
  if (imported && text && !saved) return decodeMarkdownTextEntities(text);
  if (saved?.quotes?.length && !saved.text) {
    if (saved.quotes.some(quote => quote.kind === "annotation")) return text || PROMPT_ANNOTATION_INSTRUCTION;
    if (text === promptQuoteInstruction(saved.quotes)) return "";
  }
  return text ?? saved?.text;
}
function editablePromptText(text: string | null, hasImages: boolean): string | undefined {
  if (text !== null && text.length <= 24_000) return text;
  return text === null && hasImages ? "" : undefined;
}
const directoryPanelKind = "workspace-directory-panel";
const directoryPanelKey = "state";
const maxDirectoryTabs = 24;
const directoryFingerprint = (root: string) => process.platform === "win32" ? root.toLowerCase() : root;
const directoryKey = (root: string) => hash(directoryFingerprint(root)).slice(0, 32);
const directoryPanelState = z.object({
  roots: z.record(taskDirectoryId, imageEntry),
  tabs: z.array(taskDirectoryId),
  active: taskDirectoryId.nullable(),
}).refine(({ active, roots, tabs }) => tabs.every((directory) => Object.hasOwn(roots, directory)) && (!active || tabs.includes(active)));
const directoryPanelCommand = z.discriminatedUnion("action", [
  z.object({ task: id, action: z.literal("open-path"), address: imageEntry }).strict(),
  z.object({ task: id, action: z.literal("open-recorded"), directory: taskDirectoryId }).strict(),
  z.object({ task: id, action: z.literal("activate"), directory: taskDirectoryId.nullable() }).strict(),
  z.object({ task: id, action: z.literal("close"), directory: taskDirectoryId }).strict(),
]);
const imageQuery = z.object({ task: id.optional(), entry: imageEntry, proof: z.string().regex(/^[A-Za-z0-9_-]{43}$/u) });
const selection = z.object({ page: key, task: id.optional(), generation: z.int().nonnegative(), anchor: id.optional(), initial: z.boolean().optional() }).strict();
const newTask = z.object({ request: key, title: z.string().trim().max(200).optional(), directoryPrompt: z.string().trim().max(200).optional(), agent: id,
  stashIds: z.array(key).optional(),
  ephemeral: z.boolean().optional(), sourceTask: id.optional(), directory: imageEntry.optional(), additionalDirectories: z.array(imageEntry).optional(),
  provider: id.optional(), model: id.optional(), thinking: id.optional(), context: id.optional(), permissions: z.enum(["auto", "confirm"]).optional() }).strict().refine((task) => !task.additionalDirectories?.length || !!task.directory);
const taskSetting = z.object({
  task: id, setting: z.enum(["provider", "model", "thinking", "context", "permissions"]), value: id,
  selection: z.object({ model: id, context: id.optional(), thinking: id.optional() }).strict().optional(),
}).strict().refine(input => !input.selection || input.setting === "provider"
  || (input.setting === "model" && input.selection.model === input.value));
const taskClone = z.object({ task: id, request: key, agent: id, provider: id.optional(), model: id.optional(), thinking: id.optional(), context: id.optional() }).strict();
const turnAction = z.object({ task: id, turn: id, action: z.enum(["reset", "fork"]) }).strict();
const chatAction = z.discriminatedUnion("action", [
  z.object({ task: id, action: z.literal("fork") }).strict(),
  z.object({ task: id, action: z.literal("release"), thread: id }).strict(),
  z.object({ task: id, action: z.literal("end-writer"), revision: z.string().regex(/^[a-f0-9]{64}$/u) }).strict(),
]);
const queueRevision = z.string().regex(/^[a-f0-9]{64}$/u);
const queueCancel = z.object({ task: id, prompt: id, request: key, revision: queueRevision.optional() }).strict();
const queueSend = z.object({ task: id, prompt: id, request: key, revision: queueRevision }).strict();
const queueEdit = z.object({ task: id, prompt: id, revision: queueRevision, text: z.string().trim().max(24_000) }).strict();
const attachmentEntry = z.object({ name: z.string().min(1).max(255), entry: imageEntry });
const uploadFields = {
  images: z.array(attachmentData.min(1)).optional(),
  files: z.array(z.object({ name: attachmentEntry.shape.name, data: attachmentData }).strict()).optional(),
  quotes: promptQuotesSchema.optional(), skills: skillReferencesSchema.optional() };
const stashScope = (owner: string, task?: string, draft = false) => JSON.stringify([owner, draft ? "draft" : "task", task]);
const stashAttachment = z.union([
  z.object({ skill: skillReferenceSchema }).strict(),
  z.object({ name: attachmentEntry.shape.name, type: z.string().max(255), preview: z.boolean(), data: attachmentData }).strict(),
  z.object({ quote: promptQuotesSchema.element, anchor: z.record(z.string(), z.unknown()).optional() }).strict(),
]);
const stashAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("save"), id: key, text: z.string().max(24_000), files: z.string().max(128),
    attachments: z.array(stashAttachment) }).strict(),
  z.object({ action: z.literal("remove"), id: key }).strict(),
]);
const attachmentIndices = z.array(z.int().nonnegative()).refine(indices => new Set(indices).size === indices.length);
const promptEdit = z.object({
  task: id, turn: id, message: id.optional(), head: id, request: key, text: z.string().trim().max(24_000),
  attachments: z.object({ keepImages: attachmentIndices, keepFiles: attachmentIndices, ...uploadFields }).strict().optional(),
}).strict();
function retainedAttachments<T>(items: T[], indices: number[]): T[] {
  return indices.map(index => {
    if (index >= items.length) throw new RequestError(409, "原消息的附件已变化，请重新编辑。");
    return items[index]!;
  });
}
function promptImagePaths(paths: unknown): string[] {
  return Array.isArray(paths) ? [...new Set(paths.filter((file): file is string => typeof file === "string" && !!file))] : [];
}
const hasPromptAttachments = (input: { images?: unknown[]; files?: unknown[]; quotes?: unknown[]; skills?: unknown[] }) =>
  Boolean(input.images?.length || input.files?.length || input.quotes?.length || input.skills?.length);
function assertPromptQuoteTextLimit(quotes: PromptQuote[] = []): void {
  const length = quotes.reduce((total, quote) => total + promptQuoteTextLength(quote), 0);
  if (length > PROMPT_QUOTE_TEXT_LIMIT) throw new RequestError(413, "文字附件合计不能超过 20,000 字符。");
}
const workspaceSchedule = scheduleInputSchema.transform(spec => ({ ...spec, name: Array.from(spec.name).slice(0, 20).join("") }));
const scheduleCreate = z.object({ task: id, request: key, schedule: workspaceSchedule, ...uploadFields }).strict()
  .refine(input => Boolean(input.schedule.prompt || hasPromptAttachments(input)), "请输入 Prompt 或添加附件。");
const scheduleActionFields = { task: id, job: id, revision: z.int().positive() };
const scheduleAction = z.discriminatedUnion("action", [
  z.object({ ...scheduleActionFields, action: z.literal("edit"), schedule: workspaceSchedule }).strict(),
  z.object({ ...scheduleActionFields, action: z.enum(["pause", "resume", "delete", "run"]) }).strict(),
]);
const scheduleRunPageSize = 10;
const scheduleRunsViewed = z.object({ task: id, job: id, runs: z.array(id).min(1).max(scheduleRunPageSize) }).strict();
const promptFields = { task: id, request: key, text: z.string().trim().max(24_000), ...uploadFields };
const instruction = z.discriminatedUnion("action", [
  z.object({ action: z.enum(["send", "queue"]), ...promptFields }).strict(),
  z.object({ action: z.literal("steer"), turn: id, ...promptFields }).strict(),
  z.object({ action: z.literal("stop"), task: id, request: key, turn: id }).strict(),
]).refine((input) => input.action === "stop" || Boolean(input.text || hasPromptAttachments(input)));
const markdown = new MarkdownIt({ html: false, breaks: true, linkify: true });
enableVisualizations(markdown);
const validLink = markdown.validateLink.bind(markdown);
markdown.validateLink = (value) => isFileUrl(value) || /^\/?[a-z]:[\\/]/iu.test(value) || validLink(value);
const plainAnswerLimit = 48_000;
// Match displayed words across inline formatting, not link targets or Markdown delimiters.
function searchableAnswer(text: string) {
  if (text.length > plainAnswerLimit) return text;
  return markdown.parse(text, {}).flatMap(token => {
    if (token.type === "inline") return [(token.children ?? []).map(item => {
      if (item.type === "softbreak" || item.type === "hardbreak") return "\n";
      return item.type === "image" ? "" : item.content;
    }).join("")];
    return token.type === "fence" || token.type === "code_block" ? [token.content] : [];
  }).join("\n");
}
const token = () => randomBytes(32).toString("base64url");
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
const activeTaskStatuses = new Set(["starting", "running", "tool_running", "waiting_for_approval"]);
const isExecuting = (task: SessionRecord) => activeTaskStatuses.has(task.status) || activeTaskStatuses.has(task.lastTurnStatus ?? "");

function workspacePromptPreview(prompt: string | null | undefined): string | null {
  const text = prompt?.replace(/\s+/gu, " ").trim();
  if (!text) return null;
  const start = /^.{1,48}/u.exec(text)![0];
  return start === text ? text : `${start.trimEnd()}…`;
}

function queuePromptRevision(prompt: QueuedPromptRecord): string {
  return hash(JSON.stringify([prompt.text, prompt.displayPrompt]));
}

function workspaceFileSummary(state: TurnViewState, cwd: string): NonNullable<ToolState["files"]> {
  const key = (file: string) => {
    const resolved = path.resolve(cwd, file);
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  };
  const summaries = new Map((state.fileSummary ?? []).map((file) => [key(file.path), file]));
  if (state.activitiesTruncated) return [...summaries.values()];
  const edits = new Map<string, FileSummary & { moveTo?: string }>();
  for (const activity of state.activities ?? []) {
    if (activity.kind !== "tool") continue;
    for (const { path: name, additions, deletions, moveTo } of activity.tool.files ?? []) {
      const id = key(name), previous = edits.get(id) ?? { path: name };
      edits.set(id, { path: name, moveTo: moveTo ?? previous.moveTo,
        additions: additions === undefined ? previous.additions : (previous.additions ?? 0) + additions,
        deletions: deletions === undefined ? previous.deletions : (previous.deletions ?? 0) + deletions });
    }
  }
  return [...summaries].map(([id, file]) => edits.get(id) ?? file);
}

function formatWorkspaceToolPage<T extends { command: string; output: string; error: string; remaining: readonly string[]; outputIsError?: boolean }>(
  page: T, offset: number, toolKind?: string,
) {
  if (offset !== 0) return page;
  // Formatting needs the whole command; page offsets always refer to the original text.
  const command = toolKind === "command" && page.command && !page.remaining.includes("command")
    ? formatPreviewToolCommand(page.command) : undefined;
  const sameError = page.output && page.error && !page.remaining.includes("output") && !page.remaining.includes("error")
    && normalizeToolOutput(page.output) === normalizeToolOutput(page.error);
  return { ...page, ...(command && command !== page.command ? { displayCommand: command } : {}),
    ...(sameError ? { error: "", outputIsError: true } : {}) };
}

interface Credentials { owner: string }
type WorkspaceAccess =
  | { mode: "automatic"; credentials: Credentials; hint?: never }
  | { mode: "disabled"; credentials?: never; status: 403 | 503; hint: string };
interface Grant extends TerminalWorkspaceAccess {
  remote?: boolean;
  remoteAccountId?: string;
  origin: string; csrf: string; abort: AbortController;
  directories: Map<string, string>;
}
interface Stream {
  deviceAccount?: DeviceConnection["loginState"]["account"];
  delta: boolean; tailVersion?: number; external?: boolean;
  grant: Grant; response: ServerResponse; version: number; generation: number;
  task?: string; tail?: string; queue?: string; catalogue: number; heartbeat: number; safeRestart: string;
}
function isExternal(task: SessionRecord): task is ExternalSession {
  return "external" in task && task.external === true;
}

function displayTaskTitle(task: SessionRecord) {
  return isExternal(task) && task.title ? decodeMarkdownTextEntities(task.title) : task.title;
}
interface WorkspaceSessionOptions {
  updates?: Pick<DailyUpdateMonitor, "snapshot" | "act" | "configure" | "requestCheck">;
  settings?: SettingsStore;
  restartForNetworkSettings?(): void;
  profilePath?: string;
  deviceConnection?: Pick<DeviceConnection, "loginState" | "beginLogin" | "logout"> & Partial<Pick<DeviceConnection, "cancelLogin" | "wishes" | "accountId" | "online" | "workspaceUrl" | "deviceName" | "deviceNumber" | "syncDeviceName">>;
  appServers?: ReadonlyMap<string, WorkspaceAppServer & SuggestionRuntime>;
  searchIndexPath?: string;
  isAcp?(agentName: string): boolean;
  capabilities?(task: SessionRecord): Readonly<import("../runtime/AgentCapabilities.js").AgentCapabilities> | undefined;
  fileManager?: WorkspaceFileManager;
  pet?: { request(input: unknown, context?: PetContext): Promise<unknown>; chatStarted(): void; close(): void };
  store: StateStore;
  temporary?: {
    store: StateStore;
    controller: WorkspaceSessionOptions["controller"] & Pick<ProxySessionController, "controlTemporaryTaskEnded">;
  };
  inboundImageDirectory: string;
  owner(): string | undefined;
  controller: Pick<ProxySessionController, "controlSendTaskPrompt" | "controlQueueTaskPrompt" | "controlStopTask"
    | "controlAttachWorkspaceChat" | "controlWorkspaceChatAccess" | "controlEndWorkspaceChatWriter" | "controlReleaseWorkspaceChatWriter" | "controlForkWorkspaceChat"
    | "controlWorkspaceSkills" | "controlValidateWorkspaceSkills"
    | "controlWorkspaceAgents" | "controlWorkspaceDraftSettings" | "controlCreateWorkspaceTask" | "controlCloneWorkspaceTask" | "controlTaskSettings" | "controlSetTaskTitle"
    | "controlWorkspaceFeishuContext" | "controlCreateWorkspaceTaskGroup" | "controlWorkspaceQuota" | "controlArchiveTask"
    | "controlResetTaskToTurn" | "controlForkWorkspaceTask" | "controlCancelWorkspaceQueue" | "controlEditWorkspaceQueue" | "controlSendWorkspaceQueuedPrompt" | "controlCreateWorkspaceSchedule"
    | "controlEditWorkspaceSchedule" | "controlWorkspaceScheduleAction">;
  loadTurnDetails?: ProxySessionController["loadTurnDetails"];
  resolveApproval?: ProxySessionController["controlResolveApproval"];
  canSubmit(): boolean; // Closed during startup or the final shutdown handoff, not while waiting for a safe restart.
  isAppServer?(agentName: string): boolean;
  sessionStorageBytes?(task: SessionRecord): number | undefined;
  safeRestartStatus?(): SafeRestartStatus | undefined;
  safeRestartControls?: {
    pause(scheduleId: number, task: string, turnId: string | null): Promise<boolean>;
    force(scheduleId: number): Promise<boolean>;
  };
  getFeishuGroupName?(chatId: string): Promise<string | undefined>;
  logger: Pick<Logger, "warn">;
}
type ConversationMetrics = Omit<ReturnType<StateStore["refreshTaskMetrics"]>, "storageBytes"> & { storageSize?: string };
class RequestError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) { super(message); }
}

export class WorkspaceSessions implements LocalFileViewerService {
  private readonly suggestions = new WorkspaceSuggestions<DraftResult>();
  private readonly suggestionThreads = new SuggestionThreads(id => [...this.streams.values()].some(stream => stream.task === id));
  private readonly predictions = new WorkspaceInputPredictions();
  private readonly native: AgentBotAgent;
  private mount!: MountedViewerService;
  private base!: URL;
  private readonly grants = new Map<string, Grant>();
  private readonly streams = new Map<string, Stream>();
  private readonly directoryStreams = new Map<ServerResponse, { grant: Grant; task?: string; directory: string; root: string }>();
  private readonly running = new Set<string>();
  private temporaryAttachments?: string;
  private readonly turnActions = new Set<string>();
  private readonly imageSecret = randomBytes(32);
  private readonly rendered = new Map<string, { document: MarkdownDocument; fileOrigin?: string }>();
  private readonly attachmentSizes = new Map<string, [number, number] | null>();
  private readonly metricsCache = new Map<string, { head?: string; remoteSessionId?: string; expires: number; value: ConversationMetrics }>();
  private readonly groupNameLoads = new Map<string, Promise<void>>();
  private catalogue = 0;
  private catalogueHash = "";
  private nextCatalogue = 0;
  private timer?: NodeJS.Timeout;
  private liveTailTimer?: NodeJS.Timeout;
  private removePreviewListener?: () => void;
  private readonly pendingLiveTasks = new Set<string>();
  private polling = false;
  private nextPrune = 0;
  private operationBodies = 0;
  private lastSubmissionAt: number | undefined;
  private get cookieName(): string { return "agentbot_workspace_" + hash(`services:${this.base.href}`).slice(0, 16); }

  private readonly fileManager?: WorkspaceFileManager;
  private readonly external: WorkspaceAppServerSessions;
  private searchIndex?: WorkspaceConversationIndex;
  private readonly attaching = new Map<string, Promise<SessionRecord>>();
  constructor(private readonly viewer: LocalFileViewerServer, private readonly options: WorkspaceSessionOptions) {
    this.native = new AgentBotAgent(new ResponsesApiStore(options.profilePath ?? agentBotHome()));
    this.fileManager = options.fileManager ?? workspaceFileManager();
    this.external = new WorkspaceAppServerSessions(options.appServers ?? new Map(), options.logger, () => this.catalogue++);
  }
  private suggestionPreferences() {
    const { suggestion, prediction } = this.options.settings?.workspace ?? {};
    return { enabled: true, ...suggestion, prediction: prediction ?? { enabled: true } };
  }
  private workspacePreferences() {
    const { showSubtitles = true, theme, previewFontSize, previewWrap } = this.options.settings?.workspace ?? {};
    return { taskListSettings: { showSubtitles }, displaySettings: this.options.settings && { theme, previewFontSize, previewWrap } };
  }
  private savePreferences(patch: WorkspaceSettings, onlyMissing = false) {
    if (!this.options.settings) throw new RequestError(503, "当前设备未提供工作台设置。");
    try { this.options.settings.saveWorkspace(patch, onlyMissing); }
    catch { throw new RequestError(409, "工作台设置未保存，请检查 config.yaml 及写入权限后重试。"); }
    this.options.deviceConnection?.syncDeviceName?.();
  }
  private deviceName() {
    return this.options.settings?.workspace.deviceName ?? (this.options.deviceConnection?.deviceName?.trim() || hostname().slice(0, 100));
  }

  publishUpdate() {
    const update = this.options.updates?.snapshot();
    if (!update) return;
    for (const stream of this.streams.values()) {
      if (this.valid(stream.grant)) this.event(stream, "software-update", update);
    }
  }
  private sessionInfo(url: URL, grant?: Grant) {
    const { csrf, owner } = grant ?? {};
    if (grant) {
      try { this.options.settings?.reloadWorkspace(); }
      catch { this.options.logger.warn("Cannot reload Workspace preferences; keeping last valid configuration."); }
      this.options.deviceConnection?.syncDeviceName?.();
    }
    const settings = csrf && owner ? this.suggestionPreferences() : undefined;
    const task = settings?.enabled && owner ? id.safeParse(url.searchParams.get("task")).data : undefined;
    let openingSuggestion;
    if (task && owner) {
      const store = isTemporaryWorkspaceTask(task) ? this.options.temporary?.store : this.options.store;
      const record = store?.getSession(task) ?? this.external.get(task);
      const turn = record && !isExecuting(record) ? this.suggestionHead(record) : undefined;
      const text = turn && this.suggestionContext(task, turn, owner, settings)?.text;
      if (record && turn && text && (isExternal(record) || store?.getTurnPromptSummary(turn)?.status === "completed")) {
        openingSuggestion = { task, turn, text };
      }
    }
    return { csrf, fileManager: csrf ? this.fileManager?.label : undefined, serverStashes: csrf ? true : undefined,
      ...(grant ? this.workspacePreferences() : {}),
      canManageNetwork: grant && this.options.restartForNetworkSettings ? true : undefined,
      softwareUpdate: grant && this.options.updates?.snapshot(),
      suggestionSettings: settings, openingSuggestion };
  }
  private get stores() {
    return this.options.temporary ? [this.options.store, this.options.temporary.store] : [this.options.store];
  }
  private backend(task: string | SessionRecord) {
    if (!isTemporaryWorkspaceTask(typeof task === "string" ? task : task.localSessionId)) return this.options;
    const temporary = this.options.temporary;
    if (!temporary?.store.inMemory) throw new RequestError(409, "当前服务不支持临时任务。");
    return temporary;
  }
  private sessions() {
    const sessions = this.options.store.listAllSessions();
    const temporary = this.options.temporary?.store.listAllSessions();
    if (!temporary?.length) return sessions;
    return sessions.concat(temporary).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt));
  }
  private persistentTask(key: string) {
    if (isTemporaryWorkspaceTask(key)) throw new RequestError(409, "临时任务不支持此操作。");
    return this.task(key);
  }
  private temporaryEnded(task: SessionRecord) {
    return task.status !== "closed" && isTemporaryWorkspaceTask(task.localSessionId) && this.options.temporary?.controller.controlTemporaryTaskEnded(task);
  }
  get preparingActions(): number { return this.operationBodies; }
  get latestInboundAt(): string | undefined {
    return this.lastSubmissionAt === undefined ? undefined : new Date(this.lastSubmissionAt).toISOString();
  }
  start(): string {
    this.mount = this.viewer.mountService("workspace", this);
    // Keep the cookie namespace and internal routes stable when the advertised address changes.
    this.base = new URL(this.mount.publicBaseUrl);
    if (this.options.searchIndexPath) {
      this.searchIndex = new WorkspaceConversationIndex(this.options.searchIndexPath, this.options.store, async () => {
        const { rows, syncing, failed } = await this.external.list(false);
        const { all, alias } = this.mergeTasks(rows, false, true);
        return { incomplete: syncing || failed.length > 0, tasks: [...all,...rows.filter(row => row.subagent)].map(task => ({
          task, external: isExternal(task), path: alias(task)?.rolloutPath, runtime: this.options.appServers?.get(task.agentName),
        })) };
      }, this.options.logger);
    }
    this.timer = setInterval(() => void this.poll(), 400);
    this.timer.unref();
    const removers = this.stores.map(store => store.previews.onEventRecorded(({ type, sessionId, turnId }) => {
      if (type === "turn_started") this.suggestions.cancel(sessionId);
      if (this.streams.size && (type === "turn_started" || type === "turn_completed" || type === "turn_failed"
        || type === "turn_cancelled" || type === "approval_requested" || type === "approval_resolved")) {
        // The journal writer must never depend on a browser connection.
        try {
          const task = store.getSession(sessionId);
          if (!task || task.status === "closed" || !this.eligible(task)) return;
          if (type === "turn_started") this.options.pet?.chatStarted();
          const activity = { eventId: token(), type, id: sessionId, title: task.title?.trim().slice(0, 120) };
          for (const stream of this.streams.values()) {
            if (stream.grant.signal.aborted || !this.valid(stream.grant)) continue;
            this.event(stream, "task-activity", type === "turn_completed" && stream.task === sessionId
              ? { ...activity, turnId } : activity);
          }
        } catch (error) { this.options.logger.warn({ error, turnId }, "Failed to notify Workspace of task activity."); }
        return;
      }
      if (type !== "agent_text_delta" && type !== "progress") return;
      for (const stream of this.streams.values()) if (stream.task === sessionId) {
        this.pendingLiveTasks.add(sessionId);
        this.scheduleLiveTail();
        break;
      }
    }));
    this.removePreviewListener = () => removers.forEach(remove => remove());
    return this.base.pathname;
  }
  async close(): Promise<void> {
    this.suggestions.cancel();
    this.suggestionThreads.close();
    this.predictions.close();
    this.searchIndex?.close();
    this.external.close();
    this.options.pet?.close();
    clearInterval(this.timer);
    this.timer = undefined;
    clearTimeout(this.liveTailTimer);
    this.liveTailTimer = undefined;
    this.removePreviewListener?.();
    this.removePreviewListener = undefined;
    this.pendingLiveTasks.clear();
    for (const stream of this.streams.values()) stream.response.end();
    this.streams.clear();
    for (const response of this.directoryStreams.keys()) response.end();
    this.directoryStreams.clear();
    for (const id of this.grants.keys()) this.revoke(id);
    this.rendered.clear(); this.metricsCache.clear();
    if (this.temporaryAttachments) await this.removePromptAttachments(this.temporaryAttachments);
    this.temporaryAttachments = undefined;
  }
  private workspaceGrant(request: IncomingMessage, origin: string): Grant | undefined {
    const site = request.headers["sec-fetch-site"];
    if (!this.base || (site && site !== "same-origin" && site !== "none") || (request.headers.origin && request.headers.origin !== origin)) return;
    return this.grant(request, origin);
  }
  terminalAccess(request: IncomingMessage, origin: string): TerminalWorkspaceAccess | undefined {
    return this.workspaceGrant(request, origin);
  }
  workspaceImageSigner(request: IncomingMessage, origin: string) {
    if (!this.workspaceGrant(request, origin)) return;
    return (file: string) => this.imageUrl(file, undefined, origin);
  }
  handleUpgrade(_request: IncomingMessage, socket: Duplex): void { socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n"); }
  handleRequest(request: IncomingMessage, response: ServerResponse): void {
    void this.serve(request, response).catch((error: unknown) => {
      if (response.destroyed || response.writableEnded) return;
      if (response.headersSent) { response.destroy(); return; }
      if (!(error instanceof RequestError)) this.options.logger.warn({ error }, "Workspace request failed.");
      this.json(response, error instanceof RequestError ? error.status : 500,
        error instanceof RequestError ? { error: error.message, code: error.code } : { error: "工作台暂时无法处理请求，请重试。" });
    });
  }

  private async serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? "/", this.base.origin);
    const route = url.pathname.slice(this.base.pathname.length);
    const origin = remoteWorkspacePrincipal(request)?.origin ?? (request.headers.host === this.base.host ? this.base.origin : directWorkspaceOrigin(request));
    if ((request.method === "GET" || request.method === "HEAD") && route === "") {
      this.viewer.serveWorkspaceAppPage(response, new URL(this.base.pathname, origin ?? this.base.origin), request.method === "HEAD"); return;
    }
    if (!origin || request.headers["sec-fetch-site"] === "cross-site") {
      throw new RequestError(403, "工作台请求来源不受信任。");
    }
    if (request.method === "POST" && (request.headers.origin !== origin
      || request.headers["content-type"]?.split(";")[0] !== "application/json")) throw new RequestError(403, "工作台请求来源或格式无效。");
    const imageRequest = route === "/image" && (request.method === "GET" || request.method === "HEAD");
    const directoryRequest = route === "/directory" && (request.method === "GET" || request.method === "HEAD");
    const attachmentRequest = route === "/attachment" && (request.method === "GET" || request.method === "HEAD");
    if (request.method !== "GET" && request.method !== "POST" && !imageRequest && !directoryRequest && !attachmentRequest) throw new RequestError(405, "工作台请求方法无效。");
    const grant = this.grant(request, origin);
    if (route === "/protocol" && request.method === "GET") {
      this.requireAccess(request);
      this.json(response, 200, { version: WORKSPACE_API_VERSION, capabilities: WORKSPACE_DEVICE_CAPABILITIES,
        host: { version: readPackageVersion(), instance: WORKSPACE_INSTANCE },
        basePath: this.base.pathname.slice(0, -"/workspace".length), resourceOrigin: this.mount.publicOrigin }); return;
    }
    if (request.headers[WORKSPACE_API_HEADER] !== undefined && request.headers[WORKSPACE_API_HEADER] !== String(WORKSPACE_API_VERSION)) {
      throw new RequestError(426, "工作台协议不兼容，请刷新公网页面或更新本机 AgentBot。");
    }
    if (route === "/session" && request.method === "GET") {
      const access = this.access(request);
      response.setHeader(WORKSPACE_REVISION_HEADER, WORKSPACE_REVISION);
      response.setHeader(WORKSPACE_INSTANCE_HEADER, WORKSPACE_INSTANCE);
      this.json(response, 200, { available: access.mode !== "disabled", auth: access.mode, hint: access.hint, ...this.sessionInfo(url, grant) }); return;
    }
    if (route === "/login" && request.method === "POST") {
      const body = await this.body(request);
      const access = this.requireAccess(request);
      const at = Date.now();
      parse(z.object({}).strict(), body);
      const existing = this.grant(request, origin);
      if (existing) { this.json(response, 200, { ...this.sessionInfo(url, existing), auth: access.mode }); return; }
      this.pruneGrants();
      const session = token(), csrf = token();
      // Keep idle browser tabs from exhausting the bounded grant pool.
      if (this.grants.size >= 64) {
        const connected = new Set([...this.streams.values()].map((stream) => stream.grant));
        const idle = [...this.grants].find(([, entry]) => !connected.has(entry));
        if (!idle) throw new RequestError(429, "已达到工作台会话上限，请稍后再试。");
        this.revoke(idle[0]);
      }
      const abort = new AbortController();
      const created = { ...access.credentials, origin, csrf, expires: at + TTL, abort, signal: abort.signal, directories: new Map<string, string>() };
      this.grants.set(session, created);
      response.setHeader("Set-Cookie", this.cookie(session, TTL / 1000, origin));
      this.json(response, 200, { ...this.sessionInfo(url, created), auth: access.mode }); return;
    }
    if (!grant) {
      response.setHeader(WORKSPACE_REVISION_HEADER, WORKSPACE_REVISION);
      response.setHeader(WORKSPACE_INSTANCE_HEADER, WORKSPACE_INSTANCE);
      throw new RequestError(401, "请登录工作台后继续。");
    }
    if (imageRequest) { this.serveImage(request, response, url.searchParams); return; }
    if (route === "/visualization" && request.method === "GET") {
      const { task: taskId, entry, proof } = parse(imageQuery.required(), Object.fromEntries(url.searchParams));
      const task = this.external.get(taskId) ?? this.task(taskId);
      const target = this.visualizationTarget(task, entry);
      if (!target || !timingSafeEqual(Buffer.from(proof), Buffer.from(target.proof))) {
        throw new RequestError(403, "图表链接无效。");
      }
      this.headers(response);
      await serveWorkspaceVisualization(response, target.root, target.relative);
      return;
    }
    if (attachmentRequest) { this.serveAttachment(request, response, url.searchParams); return; }
    if (directoryRequest) {
      const { directory, task, root, project } = await this.resolveDirectory(grant, url);
      if (url.searchParams.get("info") === "1" && request.method === "GET") {
        this.json(response, 200, this.describeDirectory(directory, root));
        return;
      }
      if (!url.searchParams.get("api")) throw new RequestError(404, "请在工作台文件区打开此目录。");
      const base = new URL(this.base.pathname + "/directory", origin);
      if (task) {
        base.searchParams.set("task", task);
        base.searchParams.set("directory", directory);
      } else base.searchParams.set("local", directory);
      const invalidate = () => response.end();
      if (request.method === "GET" && ["events", "search"].includes(url.searchParams.get("api") ?? "")) {
        this.directoryStreams.set(response, { grant, task, directory, root });
        grant.signal.addEventListener("abort", invalidate, { once: true });
        response.once("close", () => {
          grant.signal.removeEventListener("abort", invalidate);
          this.directoryStreams.delete(response);
        });
      }
      this.headers(response);
      await this.viewer.serveTaskDirectory(request, response, url, root, base, project);
      return;
    }
    if (request.method === "POST" && request.headers["x-workspace-csrf"] !== grant.csrf) throw new RequestError(403, "工作台会话已变更，请刷新页面。");
    if (route === "/updates" && (request.method === "GET" || request.method === "POST")) {
      const updates = this.options.updates;
      if (!updates) throw new RequestError(503, "当前设备未启用软件更新服务。");
      if (request.method === "POST") {
        const input = parse(z.discriminatedUnion("action", [
          z.object({ action: z.literal("check") }).strict(),
          z.object({ action: z.literal("configure"), field: z.enum(["enabled", "alpha"]), value: z.boolean() }).strict(),
          z.object({ action: z.enum(["install", "cancel"]), version: z.string().min(1).max(60) }).strict(),
        ]), await this.body(request, 1024));
        if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
        if (!this.options.canSubmit()) throw new RequestError(503, "服务正在重启，请稍后重试。");
        try {
          if (input.action === "configure") updates.configure(input.field, input.value);
          else if (input.action === "check") updates.requestCheck();
          else updates.act(input.action, input.version);
        } catch (error) {
          throw new RequestError(409, input.action === "configure" ? "无法保存设置，请检查配置文件是否可写。" :
            error instanceof Error ? error.message : "更新状态已变化，请重新检查。");
        }
      }
      this.json(response, 200, updates.snapshot()); return;
    }
    if (route === "/device-name" && request.method === "POST") {
      const input = z.object({ name: deviceNameSchema, previous: z.string().min(1).max(100) }).strict().safeParse(await this.body(request, 2048));
      if (!input.success) throw new RequestError(400, "设备名称需为 1 至 100 个字符，不能包含控制字符或环境变量。");
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      try { this.options.settings?.reloadWorkspace(); }
      catch { throw new RequestError(409, "无法读取 config.yaml，请检查配置后重试。"); }
      if (input.data.previous !== this.deviceName()) throw new RequestError(409, "设备名称已变化，请刷新后重试。");
      this.savePreferences({ deviceName: input.data.name });
      this.json(response, 200, { name: this.deviceName() }); return;
    }
    if (route === "/connection-mode" && request.method === "GET") {
      const device = this.options.deviceConnection;
      const display = { deviceName: this.deviceName(), deviceNumber: device?.deviceNumber };
      if (grant.remote) {
        const local = this.viewer.loopbackWorkspace();
        this.json(response, 200, local ? { ...display, local: local.href, instance: WORKSPACE_INSTANCE }
          : { ...display, reason: "这台设备的监听地址或直连设置不允许本机访问。" });
      } else {
        const reason = !device ? "这台设备未启用在线服务。"
          : device.loginState.pending ? "设备正在授权，请完成授权后再切换。"
          : !device.loginState.signedIn ? "请先在用户菜单中登录并授权这台设备。"
          : !device.online || !device.workspaceUrl ? "设备尚未连接到在线服务，请稍后重试。" : undefined;
        this.json(response, 200, reason ? { ...display, reason } : { ...display, online: device?.workspaceUrl });
      }
      return;
    }
    if (route === "/network-settings") {
      const { settings, restartForNetworkSettings } = this.options;
      if (!settings || !restartForNetworkSettings) throw new RequestError(503, "当前设备未提供直连设置。");
      const change = request.method === "POST" ? parse(networkChange, await this.body(request, 16384)) : undefined;
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      let view = settings.read("services");
      if (change) {
        if (!this.options.canSubmit()) throw new RequestError(503, "服务正在重启，请稍后重试。");
        if (change.revision !== view.revision) throw new RequestError(409, "配置已变化，请重新打开设置。");
        if (!["127.0.0.1", "0.0.0.0", view.values.host].includes(change.host)) throw new RequestError(400, "请选择监听地址。");
        if (!allowFromInput.safeParse(change.allowFrom).success) {
          throw new RequestError(400, "请填写有效的 IP 地址或 CIDR 网段，多个地址用逗号分隔。");
        }
        view = settings.save("services", undefined, change.revision, {
          ...view.values, host: change.host, allowFrom: change.allowFrom,
        });
        if (view.revision !== change.revision) restartForNetworkSettings();
      }
      this.json(response, 200, { revision: view.revision, host: view.values.host, allowFrom: view.values.allowFrom }); return;
    }
    if (route === "/wishes" && request.method === "POST") {
      const device = this.options.deviceConnection;
      if (!device?.wishes) throw new RequestError(503, "本机未启用云端连接。");
      const input = wishRequestSchema.safeParse(await this.body(request, WISH_BODY_LIMIT));
      if (!input.success) throw new RequestError(400, "请检查愿望内容，最多 3 张图片，合计不超过 5 MB。");
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      const result = await device.wishes(input.data, grant.signal, remoteWorkspacePrincipal(request)?.accountId)
        .catch(() => ({ status: 502, data: undefined }));
      const messages: Record<number,string> = {
        400:"请检查愿望内容或图片。", 403:"请确认登录状态和愿望是否仍可操作。", 404:"未找到愿望，请刷新或检查云端版本。",
        413:"图片合计不能超过 5 MB。", 429:"操作过于频繁，请稍后再试。",
      };
      const status = result.status === 401 ? 403 : result.status;
      if (status !== 200) throw new RequestError(messages[status] ? status : 502, messages[status] ?? "许愿墙暂时无法连接，请稍后重试。");
      this.json(response, 200, result.data); return;
    }
    if (route === "/device-login" && (request.method === "GET" || request.method === "POST")) {
      if (grant.remote || remoteWorkspacePrincipal(request) || !this.viewer.allowsDirectAccess(request)) {
        throw new RequestError(403, "只能通过本机直连工作台管理设备登录。");
      }
      const device = this.options.deviceConnection;
      if (request.method === "GET") {
        this.json(response, 200, { enabled: !!device, ...device?.loginState, accountId: device?.accountId }); return;
      }
      if (!device) throw new RequestError(403, "本机未启用云端连接。");
      const { action } = parse(z.object({ action: z.enum(["login", "logout", "cancel"]) }).strict(), await this.body(request, 1024));
      await this.controlAction(grant, async () => {
        const url = action === "login" ? await device.beginLogin(grant.signal) : undefined;
        if (action === "cancel") await device.cancelLogin?.(grant.signal);
        if (action === "logout") await device.logout();
        this.json(response, 200, { enabled: true, ...device.loginState, url });
      });
      return;
    }
    if (route === "/approval" && request.method === "POST") {
      const input = parse(z.object({ task: id, turn: id, request: id, decision: z.enum(["accept", "acceptForSession", "decline", "cancel"]) }).strict(), await this.body(request));
      const task = this.task(input.task);
      if (!this.options.resolveApproval) throw new RequestError(503, "确认服务暂不可用。");
      await this.controlAction(grant, () => this.options.resolveApproval!(task.localSessionId, input.turn, input.request, input.decision));
      this.json(response, 200, { status: "resolved" }); return;
    }
    if (route === "/pet" && request.method === "POST" && this.options.pet) {
      const input = await this.body(request, 16384);
      try {
        const hint = z.object({ city: id }).safeParse(input);
        const context: PetContext = {};
        const current = hint.success && this.options.store.getSession(hint.data.city);
        if (current && current.status !== "closed" && this.eligible(current)) context.city = current.localSessionId;
        this.json(response, 200, await this.options.pet.request(input,context));
      } catch (error) {
        if (error instanceof PetError) throw new RequestError(400, error.message);
        throw error;
      }
      return;
    }
    if (route === "/reveal" && request.method === "POST") {
      const manager = this.fileManager;
      if (!manager) throw new RequestError(404, "当前系统不支持在文件管理器中显示。");
      const { workspace, entry } = parse(z.object({
        workspace: z.string().startsWith("/").max(49_152), entry: imageEntry,
      }).strict(), await this.body(request, 65_536));
      await this.controlAction(grant, async () => {
        const source = new URL(workspace, origin);
        if (source.origin !== origin) throw new RequestError(403, "工作台来源无效。");
        const root = source.pathname === this.base.pathname + "/directory"
          ? (await this.resolveDirectory(grant, source)).root : this.viewer.resolveSignedWorkspaceRoot(source);
        if (!root) throw new RequestError(403, "工作台链接无效，项目签名校验失败。");
        this.json(response, 200, await revealWorkspaceEntry(manager, root, entry));
      });
      return;
    }
    if (route === "/project-directories" && request.method === "POST") {
      const { address, page, includeFiles, query } = parse(z.object({
        address: imageEntry, page: z.int().nonnegative().default(0),
        includeFiles: z.boolean().optional(), query: imageEntry.optional(),
      }).strict(),
        await this.body(request, 24_640));
      try {
        const result = await listProjectDirectories(address, page, { includeFiles, query });
        if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
        this.json(response, 200, result);
      } catch (error) {
        if (error instanceof WorkspaceError) throw new RequestError(error.status, error.message);
        throw error;
      }
      return;
    }
    if (route === "/directory-panel" && request.method === "POST") {
      const input = parse(directoryPanelCommand, await this.body(request, 24_640));
      this.json(response, 200, await this.updateDirectoryPanel(grant, input));
      return;
    }
    if (route === "/directory" && request.method === "POST") {
      const { address, task, locateDirectory } = parse(z.object({ address: imageEntry, task: id.optional(), locateDirectory: z.boolean().optional() }).strict(), await this.body(request, 24_640));
      if (task) await this.viewTask(task);
      let resolved: Awaited<ReturnType<typeof resolveWorkspaceDirectoryAddress>>;
      try { resolved = await resolveWorkspaceDirectoryAddress(address, { locateDirectory }); }
      catch (error) {
        if (error instanceof WorkspaceError) throw new RequestError(error.status, error.message);
        throw error;
      }
      const { root, entry } = resolved;
      if (grant.signal.aborted || !this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      const fingerprint = process.platform === "win32" ? root.toLowerCase() : root;
      if (task) {
        const state = this.readDirectoryPanel(task);
        const directory = hash(fingerprint).slice(0, 32);
        if (!state.roots[directory] && !this.backend(task).store.getTaskMetadata(task, TASK_DIRECTORY_KIND, directory)) {
          state.roots[directory] = root;
          this.backend(task).store.setTaskMetadata(task, directoryPanelKind, directoryPanelKey, JSON.stringify(state));
        }
        this.json(response, 200, { ...this.describeDirectory(directory, root), entry, hash: resolved.hash });
        return;
      }
      const directory = createHmac("sha256", grant.csrf).update(fingerprint).digest("hex").slice(0, 32);
      // Keep recently opened roots scoped to this login.
      grant.directories.delete(directory);
      grant.directories.set(directory, root);
      if (grant.directories.size > 128) grant.directories.delete(grant.directories.keys().next().value!);
      this.json(response, 200, { ...this.describeDirectory(directory, root), entry, hash: resolved.hash });
      return;
    }
    if (route === "/logout" && request.method === "POST") {
      this.revoke(this.sessionId(request));
      this.pruneGrants();
      response.setHeader("Set-Cookie", this.cookie("", 0, origin)); this.json(response, 200, {}); return;
    }
    if (route === "/events" && request.method === "GET") {
      this.connect(grant, parse(key, url.searchParams.get("page")), response, url.searchParams.get("delta") === "1"); return;
    }
    if (route === "/tasks" && request.method === "GET") {
      const stream = url.searchParams.get("stream") === "1";
      const publish = (data: object) => {
        if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
        if (!response.headersSent) {
          this.headers(response);
          response.setHeader("Content-Type", "application/x-ndjson; charset=utf-8");
          response.setHeader("X-Accel-Buffering", "no");
        }
        response.write(JSON.stringify(data) + "\n");
      };
      const result = await this.list(url.searchParams, grant.owner, () => response.destroyed || grant.signal.aborted,
        stream ? data => publish({type:"results",data}) : undefined);
      if (response.destroyed) return;
      if (stream) { publish({type:"done",data:result}); response.end(); return; }
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.json(response, 200, result); return;
    }
    if (route === "/home-stats" && request.method === "GET") {
      this.json(response, 200, this.homeStats()); return;
    }
    if (route === "/skills" && request.method === "GET") {
      const task = url.searchParams.has("task") ? await this.viewTask(parse(id, url.searchParams.get("task"))) : undefined;
      const agent = task?.agentName ?? parse(id, url.searchParams.get("agent"));
      const address = !task && parse(imageEntry.optional(), url.searchParams.get("directory") ?? undefined);
      const cwd = task?.cwd ?? (address ? (await resolveWorkspaceDirectoryAddress(address, { directoryOnly: true })).root : undefined);
      const controller = task ? this.backend(task).controller : this.options.controller;
      const result = await controller.controlWorkspaceSkills(agent, cwd, url.searchParams.get("refresh") === "1");
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      const entry = parse(imageEntry.optional(), url.searchParams.get("entry") ?? undefined);
      if (entry) {
        if (!result.skills.some(skill => skill.path === entry)) throw new RequestError(404, "技能不在当前 Agent 的可用目录中。");
        const preview = this.viewer.createFileUrl(entry);
        if (!preview) throw new RequestError(404, "技能文件已不可用。");
        this.json(response, 200, { url: preview });
      } else this.json(response, 200, { ...result, agent, cwd });
      return;
    }
    if (route === "/task-fork" && request.method === "POST") {
      const input = parse(z.object({ task: id }).strict(), await this.body(request));
      await this.controlAction(grant, async () => {
        const task = this.persistentTask(input.task);
        if (this.turnActions.has(input.task)) throw new RequestError(409, "该任务正在创建分支。");
        this.turnActions.add(input.task);
        try {
          const result = await this.backend(task).controller.controlForkWorkspaceChat(task);
          this.json(response, 201, { id: result.localSessionId });
        } finally { this.turnActions.delete(input.task); }
      });
      return;
    }
    if (route === "/task-agents" && request.method === "GET") {
      this.json(response, 200, this.options.controller.controlWorkspaceAgents()); return;
    }
    if (route === "/display-settings" && request.method === "POST") {
      const { preferences, initialize } = parse(z.object({
        preferences: displaySettings, initialize: z.boolean().optional(),
      }).strict(), await this.body(request, 1024));
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      if (initialize) {
        if (Object.keys(preferences).length) {
          this.options.store.runProfileMigration("browser-display-yaml-v1", () => this.savePreferences(preferences, true));
        }
      } else this.savePreferences(preferences);
      const saved = this.workspacePreferences().displaySettings ?? {};
      for (const stream of this.streams.values()) {
        if (this.valid(stream.grant)) this.event(stream, "display-settings", saved);
      }
      this.json(response, 200, saved); return;
    }
    if (route === "/task-list-settings" && request.method === "POST") {
      const settings = parse(z.object({ showSubtitles: z.boolean() }).strict(), await this.body(request, 1024));
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已变更，请刷新页面。");
      this.savePreferences(settings);
      for (const stream of this.streams.values()) {
        if (this.valid(stream.grant)) this.event(stream, "task-list-settings", settings);
      }
      this.json(response, 200, settings); return;
    }
    if (route === "/draft-responses" && (request.method === "GET" || request.method === "POST")) {
      const change = request.method === "POST" ? parse(responsesApiChange,await this.body(request,65536)) : undefined;
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      try {
        if (change?.action === "test") {
          const disconnected = new AbortController();
          response.once("close",() => disconnected.abort());
          if (response.destroyed) return;
          const result = await this.native.test(change.id,change.model,AbortSignal.any([grant.signal,disconnected.signal]));
          if (response.destroyed) return;
          if (!this.valid(grant)) throw new RequestError(401,"工作台会话已过期。");
          const api = this.native.providers.list().find(entry => entry.id === change.id);
          if (!api || !result) throw new RequestError(409,"接口或模型已变更，请重新打开设置。");
          this.json(response,200,{result,api});
          return;
        }
        if (change?.action === "refresh") {
          const refreshed = await this.native.providers.refresh(change.id);
          if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
          const api = this.native.providers.list().find(entry => entry.id === change.id);
          if (!api) throw new RequestError(404,"接口不存在，请重新打开设置。");
          this.json(response,200,{api,refreshed});
          return;
        }
        if (change) {
          const settings = this.suggestionPreferences();
          const affected = (entry: z.infer<typeof suggestionSettings>) =>
            entry.agent === WORKSPACE_NATIVE_AGENT && !!change.id && change.id === entry.provider;
          if ([settings,settings.prediction].some(entry => affected(entry) &&
              !this.native.providers.retains(change,entry.model ?? "")))
            throw new RequestError(409,"此接口或模型已被选用，请先在推荐或预测中切换模型。");
          const error = this.native.providers.change(change);
          if (error) throw new RequestError(400,error);
          if (affected(settings)) {
            this.suggestions.cancel();
            this.suggestionThreads.close();
          }
          if (affected(settings.prediction)) this.predictions.close();
        }
        this.json(response,200,{apis:this.native.providers.list()});
      } catch (error) {
        if (error instanceof RequestError) throw error;
        throw new RequestError(500,"无法访问接口设置，请检查配置后重试。");
      }
      return;
    }
    if (route === "/usage-statistics" && request.method === "GET") {
      const usage = await this.options.store.workspaceUsage();
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.json(response, 200, usage); return;
    }
    if (route === "/draft-statistics" && request.method === "GET") {
      this.json(response, 200, this.options.store.workspaceDraftStats(grant.owner)); return;
    }
    if (route === "/draft-statistics" && request.method === "POST") {
      const { receipt } = parse(z.object({ receipt: z.string().uuid() }).strict(), await this.body(request, 1024));
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.options.store.acceptWorkspaceDraft(grant.owner, receipt);
      this.json(response, 200, {ok:true}); return;
    }
    if (route === "/draft-suggestion-settings" && request.method === "POST") {
      const settings = parse(suggestionSettings, await this.body(request, 4096));
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.checkResponsesSelection(settings);
      this.savePreferences({ suggestion: settings });
      this.suggestions.cancel();
      for (const stream of this.streams.values()) {
        if (this.valid(stream.grant)) this.event(stream, "draft-suggestion-settings", settings);
      }
      this.suggestionThreads.close();
      this.json(response, 200, settings); return;
    }
    if (route === "/input-prediction-settings" && request.method === "POST") {
      const prediction = parse(predictionSettings, await this.body(request, 4096));
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.checkResponsesSelection(prediction);
      this.savePreferences({ prediction });
      this.predictions.close();
      for (const stream of this.streams.values()) {
        if (stream.grant.owner === grant.owner && this.valid(stream.grant)) this.event(stream,"input-prediction-settings",prediction);
      }
      this.json(response, 200, prediction); return;
    }
    if (route === "/input-prediction" && request.method === "POST") {
      const input = parse(predictionInput, await this.body(request, 2_400_000));
      const disconnected = new AbortController();
      response.once("close", () => disconnected.abort());
      const reader = AbortSignal.any([grant.signal,disconnected.signal]);
      if (response.destroyed || !this.valid(grant) || this.streams.get(input.page)?.grant !== grant)
        throw new RequestError(409, "实时连接尚未就绪。");
      const prediction = await this.predictInput(input,grant,reader);
      if (response.destroyed) return;
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.json(response,200,prediction ?? { text:null }); return;
    }
    if (route === "/draft-suggestion" && request.method === "POST") {
      const input = parse(suggestionInput, await this.body(request, 4096));
      const disconnected = new AbortController();
      response.once("close", () => disconnected.abort());
      const reader = AbortSignal.any([grant.signal, disconnected.signal]);
      const suggestion = !response.destroyed && await this.suggestDraft(input, grant, reader);
      if (response.destroyed) return;
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.json(response, 200, suggestion ? { suggestion:suggestion.text, receipt:suggestion.receipt } : {suggestion:null}); return;
    }
    if (route === "/agent-quota" && request.method === "GET") {
      const task = url.searchParams.has("task") ? await this.viewTask(parse(id, url.searchParams.get("task"))) : undefined;
      const agent = task?.agentName ?? parse(id, url.searchParams.get("agent"));
      const provider = task ? task.modelProvider : parse(id.optional(), url.searchParams.get("provider") ?? undefined);
      const quota = this.options.canSubmit()
        ? await this.options.controller.controlWorkspaceQuota(agent, task && !isExternal(task) ? task.localSessionId : undefined, provider).catch(() => undefined)
        : undefined;
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.json(response, 200, { quota: quota ?? null }); return;
    }
    if (route === "/draft-settings" && request.method === "GET") {
      const agent = parse(id, url.searchParams.get("agent"));
      const provider = parse(id.optional(), url.searchParams.get("provider") ?? undefined);
      await this.controlAction(grant, async () => {
        this.json(response, 200, await this.options.controller.controlWorkspaceDraftSettings(agent, provider));
      });
      return;
    }
    if (route === "/stashes") {
      const draft = url.searchParams.get("draft") === "1";
      const task = url.searchParams.get("task") ?? undefined;
      const target = draft ? (url.searchParams.get("ephemeral") === "1" ? TEMPORARY_TASK_PREFIX : "") : await this.viewTask(parse(id, task));
      const { store } = this.backend(target);
      const scope = stashScope(grant.owner, draft ? parse(id.optional(), task) : task, draft);
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      if (request.method === "GET") {
        const entry = parse(key.optional(), url.searchParams.get("id") ?? undefined);
        if (entry) {
          const content = store.workspaceStash(scope, entry);
          if (!content) throw new RequestError(404, "这条暂存草稿已被取回。");
          this.json(response, 200, JSON.parse(content));
        } else {
          this.json(response, 200, { entries: store.listWorkspaceStashes(scope).map(({ id, summary }) => ({ id, ...JSON.parse(summary) })) });
        }
        return;
      }
      await this.controlAction(grant, async () => {
        const input = parse(stashAction, await this.body(request, MAX_OPERATION_BYTES));
        if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
        if (input.action === "remove") {
          store.removeWorkspaceStash(scope, input.id);
        } else {
          if (!input.text.trim() && !input.attachments.length) throw new RequestError(400, "暂存草稿不能为空。");
          assertPromptQuoteTextLimit(input.attachments.flatMap(item => "quote" in item ? [item.quote] : []));
          this.decodeAttachments([], input.attachments.flatMap(item => "data" in item ? [item] : []));
          const summary = JSON.stringify({ text: input.text.trim().slice(0, 160), files: input.files });
          const content = JSON.stringify({ text: input.text, attachments: input.attachments });
          if (!store.saveWorkspaceStash(scope, input.id, summary, content)) throw new RequestError(409, "暂存草稿标识冲突。");
        }
        this.json(response, 200, { ok: true });
      });
      return;
    }
    if (route === "/task-creation" && request.method === "GET") {
      const suffix = parse(key, url.searchParams.get("request")).replaceAll("-", "");
      const localId = (url.searchParams.get("ephemeral") === "1" ? TEMPORARY_TASK_PREFIX : "sess_") + suffix;
      const {store} = this.backend(localId);
      const task = store.getSession(localId);
      const found = task && this.eligible(task) && store.getTaskMetadata(localId, "workspace-create", "request");
      this.json(response, 200, found ? { id:localId } : { id:null });
      return;
    }
    if (route === "/tasks" && request.method === "POST") {
      const { stashIds, ...input } = parse(newTask, await this.body(request));
      await this.controlAction(grant, async () => {
        const suffix = input.request.replaceAll("-", "");
        const localId = (input.ephemeral ? TEMPORARY_TASK_PREFIX : "sess_") + suffix;
        const fingerprint = hash(JSON.stringify([grant.owner, input]));
        const { store, controller } = this.backend(localId);
        const created = () => {
          if (stashIds?.length) store.moveWorkspaceStashes(stashScope(grant.owner, input.sourceTask, true), stashScope(grant.owner, localId), stashIds);
          this.json(response, 201, { id: localId });
        };
        const alreadyCreated = () => {
          if (input.ephemeral ? this.options.store.getSession("sess_" + suffix)
            : this.options.temporary?.store.getSession(TEMPORARY_TASK_PREFIX + suffix)) {
            throw new RequestError(409, "该请求标识已用于另一种任务。");
          }
          if (!store.getSession(localId)) return false;
          if (store.getTaskMetadata(localId, "workspace-create", "request") !== fingerprint) throw new RequestError(409, "该请求标识已用于另一个新任务。");
          created(); return true;
        };
        if (alreadyCreated()) return;
        const projects = new Map<string, string>();
        for (const address of input.directory ? [input.directory, ...(input.additionalDirectories ?? [])] : []) {
          const { root } = await resolveWorkspaceDirectoryAddress(address, { directoryOnly: true });
          projects.set(directoryFingerprint(root), root);
        }
        const [cwd, ...additional] = projects.values();
        const source = input.sourceTask ? this.backend(input.sourceTask).store.getSession(input.sourceTask) : undefined;
        const inherited = source && this.eligible(source) && source.agentName === input.agent ? source : undefined;
        let model = input.model, thinking = input.thinking, context = input.context;
        const sameSettings = inherited && input.provider === inherited.modelProvider && model === inherited.model && thinking === inherited.reasoningEffort && context === inherited.modelBackendVariant;
        if (!sameSettings && (input.provider || model || thinking || context)) {
          const settings = await this.options.controller.controlWorkspaceDraftSettings(input.agent, input.provider);
          if (input.provider && settings.provider !== input.provider) throw new RequestError(400, "当前 Agent 不支持选中的 Provider。");
          const catalogModel = settings.models.find((item) => item.id === (model ?? settings.model))
            ?? (!input.model ? settings.models.find((item) => item.isDefault) : undefined);
          if (context && !modelContextOption(catalogModel, context)) throw new RequestError(400, "当前模型不支持选中的上下文大小。");
          context ??= modelContextOption(catalogModel)?.modelBackendVariant;
          if (context) model ??= catalogModel?.id;
          const selected = catalogModel && modelWithContext(catalogModel, context);
          if ((model && !selected) || (thinking && !selected?.supportedReasoningEfforts.some((item) => item.value === thinking))) {
            throw new RequestError(400, "当前 Agent 不支持选中的模型或思考强度。");
          }
          if (input.provider) {
            model ??= selected?.id ?? settings.model;
            if (!model) throw new RequestError(400, "所选 Provider 暂时没有可用的模型。");
          }
          if (model && !thinking) thinking = selected?.supportedReasoningEfforts.some((item) => item.value === settings.thinking)
            ? settings.thinking : selected?.defaultReasoningEffort;
        }
        if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
        if (alreadyCreated()) return;
        const permissionMode = input.permissions ?? (inherited ? inherited.permissionMode ?? "auto" : undefined);
        controller.controlCreateWorkspaceTask(localId, grant.owner, input.title, input.agent, cwd, model, thinking, input.provider, permissionMode,
          input.directoryPrompt, context);
        saveAdditionalProjects(store, localId, additional);
        store.setTaskMetadata(localId, "workspace-create", "request", fingerprint);
        created();
      });
      return;
    }
    if (route === "/task-title" && request.method === "POST") {
      const input = parse(z.object({ task: id, title: z.string().trim().min(1).max(120) }).strict(), await this.body(request));
      const task = this.task(input.task);
      await this.controlAction(grant, async () => {
        const result = await this.backend(task).controller.controlSetTaskTitle(task.localSessionId, input.title, "workspace");
        this.json(response, 200, result);
      });
      return;
    }
    if (route === "/task-clone" && request.method === "POST") {
      const input = parse(taskClone, await this.body(request));
      await this.controlAction(grant, async () => this.json(response, 201, await this.cloneTask(input, grant)));
      return;
    }
    if (route === "/task-archive" && request.method === "POST") {
      const { task: key } = parse(z.object({ task: id }).strict(), await this.body(request));
      await this.controlAction(grant, async () => {
        const task = this.task(key);
        if (this.turnActions.has(key)) throw new RequestError(409, "该任务正在修改对话分支，请稍后再归档。");
        await this.backend(task).controller.controlArchiveTask(key, "workspace");
        this.json(response, 200, { status: "closed" });
      });
      return;
    }
    if (route === "/chat-access" && (request.method === "GET" || request.method === "POST")) {
      const input = request.method === "POST" ? parse(chatAction, await this.body(request)) : undefined;
      const key = input?.task ?? parse(id, url.searchParams.get("task"));
      const task = await this.viewTask(key);
      if (!this.canChat(task)) throw new RequestError(409, "当前会话不可用。");
      await this.controlAction(grant, async () => {
        if (!input) {
          this.json(response, 200, await this.options.controller.controlWorkspaceChatAccess(task));
          return;
        }
        if (this.turnActions.has(key) || this.attaching.has(key)) throw new RequestError(409, "该任务有操作正在进行，请稍后重试。");
        this.turnActions.add(key);
        try {
          if (input.action === "release") {
            if (isExternal(task) || !this.valid(grant) || input.thread !== this.describeRelease(task)?.releaseThread) {
              throw new RequestError(409, "会话已变化或任务尚未空闲，请刷新后重试。");
            }
            await this.options.controller.controlReleaseWorkspaceChatWriter(key, input.thread);
            this.catalogue++;
            this.json(response, 200, { released: true });
            return;
          }
          if (input.action === "end-writer") {
            const target = isExternal(task) ? await this.chatMetadata(task, true) : task;
            if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
            const access = await this.options.controller.controlEndWorkspaceChatWriter(target, input.revision);
            if (!access.occupied && isExternal(task)) {
              const attached = this.task(key);
              await this.external.importPage(this.options.store, attached);
              this.chatAttached(key);
            }
            this.json(response, 200, access);
            return;
          }
          const branch = await this.options.controller.controlForkWorkspaceChat(task);
          try {
            await this.external.importPage(this.options.store, branch);
          } catch (error) {
            this.options.logger.warn({ error, task: branch.localSessionId }, "Could not load the new branch's history.");
          }
          this.json(response, 201, { id: branch.localSessionId });
        } finally { this.turnActions.delete(key); }
      });
      return;
    }
    if (route === "/task-settings" && (request.method === "GET" || request.method === "POST")) {
      const input = request.method === "POST" ? parse(taskSetting, await this.body(request)) : undefined;
      const selectedTask = await this.viewTask(input?.task ?? parse(id, url.searchParams.get("task")));
      if (isExternal(selectedTask) && !this.canChat(selectedTask)) throw new RequestError(409, "外部会话只读。");
      if (input?.setting === "provider" && isTemporaryWorkspaceTask(selectedTask.localSessionId))
        throw new RequestError(409, "请在新建临时任务时选择 Provider。");
      if (selectedTask.status === "closed") throw new RequestError(409, "任务已归档。");
      await this.controlAction(grant, async () => {
        if (isExternal(selectedTask) && !input) {
          const controller = this.options.controller;
          const choices = await controller.controlWorkspaceDraftSettings(selectedTask.agentName, selectedTask.modelProvider);
          const model = selectedTask.model ?? choices.model;
          const selected = choices.models.find(item => item.id === model);
          this.json(response, 200, { ...choices, agent: selectedTask.agentName, agents: [{ name: selectedTask.agentName }],
            model, context: selectedTask.modelBackendVariant, thinking: selectedTask.reasoningEffort ?? choices.thinking,
            permissions: selectedTask.permissionMode ?? choices.permissions,
            reasoningOptions: selected ? modelWithContext(selected, selectedTask.modelBackendVariant).supportedReasoningEfforts : [] });
          return;
        }
        const task = isExternal(selectedTask) ? await this.attachChat(selectedTask, grant) : selectedTask;
        const controller = this.backend(task).controller;
        const settings = await controller.controlTaskSettings(task.localSessionId, input?.setting, input?.value,
          { quiet: true, ...(input?.selection ? { selection: input.selection } : {}) });
        const selected = settings.pendingProvider?.settings ?? settings.session;
        this.json(response, 200, { agent: task.agentName, agents: controller.controlWorkspaceAgents().agents,
          model: selected.model, context: selected.modelBackendVariant, provider: selected.modelProvider, thinking: selected.reasoningEffort,
          permissions: selected.permissionMode ?? "auto",
          providers: settings.providers, models: settings.models, reasoningOptions: settings.reasoningOptions, pending: Boolean(settings.pendingProvider) });
      });
      return;
    }
    if (route === "/task-reply/read" && request.method === "POST") {
      const input = parse(z.object({ task: id, turn: id }).strict(), await this.body(request, 4096));
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      const task = this.task(input.task), store = this.backend(task).store;
      const readReplyAt = store.markWorkspaceReplyRead(task.localSessionId, grant.owner, this.head(task), input.turn);
      if (readReplyAt === undefined) throw new RequestError(409, "这条回复不在当前任务分支，或尚未完成。");
      this.json(response, 200, { readReplyAt }); return;
    }
    if (route === "/task-prompts" && request.method === "GET") {
      const task = await this.conversationTask(parse(id, url.searchParams.get("task")));
      const before = parse(id.optional(), url.searchParams.get("before") ?? undefined);
      const find = parse(z.string().min(1).max(256).optional(), url.searchParams.get("find") ?? undefined);
      const page = await this.promptPage(task, before, () => response.destroyed, Boolean(find));
      if (!page || response.destroyed) return;
      if (find) {
        const pattern = workspaceFindPattern(find, {
          matchCase: url.searchParams.get("matchCase") === "1", wholeWord: url.searchParams.get("wholeWord") === "1",
        });
        const matches: { turn: string; row: string; count: number }[] = [];
        let deadline = performance.now() + 8;
        for (const turn of page.turns) {
          if (performance.now() >= deadline) {
            await new Promise<void>(resolve => setImmediate(resolve));
            if (response.destroyed) return;
            deadline = performance.now() + 8;
          }
          const check = (row: string, text?: string | null) => {
            let count = 0;
            if (text) while (pattern.test(text)) count++;
            if (count) matches.push({ turn: turn.id, row, count });
          };
          if (turn.answer) check("answer", searchableAnswer(turn.answer));
          for (const prompt of turn.prompts.reverse()) check(prompt.row, prompt.text);
        }
        if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
        this.json(response, 200, { matches, before: page.more ? page.turns.at(-1)?.id : undefined }); return;
      }
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.json(response, 200, page); return;
    }
    if (route === "/subagent" && request.method === "GET") {
      const child = await this.external.resolve(parse(id, url.searchParams.get("task")));
      if (!child?.subagent) throw new RequestError(404, "子代理记录已不可用。");
      const before = parse(id.optional(), url.searchParams.get("before") ?? undefined);
      const anchor = parse(id.optional(), url.searchParams.get("anchor") ?? undefined);
      const data = url.searchParams.get("summary") === "1"
        ? await this.options.appServers?.get(child.agentName)?.readSubagentProgress?.(child.remoteSessionId)
        : await this.externalTurns(child, before, anchor, () => response.destroyed);
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.json(response, 200, data ?? {});
      return;
    }
    if (route === "/task" && request.method === "GET") {
      const started = performance.now();
      const task = await this.conversationTask(parse(id, url.searchParams.get("task")));
      const before = parse(id.optional(), url.searchParams.get("before") ?? undefined);
      const anchor = parse(id.optional(), url.searchParams.get("anchor") ?? undefined);
      const after = parse(id.optional(), url.searchParams.get("after") ?? undefined);
      if (after && (before || anchor)) throw new RequestError(400, "对话分页参数冲突。");
      const stream = after ? this.streams.get(url.searchParams.get("page") ?? "") : undefined;
      const version = stream?.grant === grant && stream.task === task.localSessionId ? stream.version : undefined;
      const initial = url.searchParams.get("initial") === "1";
      const history = await this.history(task, origin, grant.owner, { before, anchor, after, initial }, () => response.destroyed);
      if (!history) return;
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.json(response, 200, { ...history, version, serverMs: initial ? Math.round(performance.now() - started) : undefined }); return;
    }
    if (request.method === "POST" && (route === "/safe-restart/pause" || route === "/safe-restart/force")) {
      const scheduleId = z.number().int().positive();
      const body = await this.body(request, 4096);
      const input = route === "/safe-restart/pause"
        ? { action: "pause" as const, ...parse(z.object({ scheduleId, task: id, turnId: id.nullable() }).strict(), body) }
        : { action: "force" as const, ...parse(z.object({ scheduleId }).strict(), body) };
      await this.controlAction(grant, async () => {
        const controls = this.options.safeRestartControls;
        const status = this.options.safeRestartStatus?.();
        if (!controls || !status || status.scheduleId !== input.scheduleId || status.phase === "restarting") {
          throw new RequestError(409, "安全重启状态已变化，请刷新后重试。");
        }
        if (input.action === "pause") {
          const blocker = this.backend(input.task).store.listSafeRestartBlockingTasks().find(task => task.id === input.task);
          if (!blocker || blocker.turnId !== input.turnId || !await controls.pause(input.scheduleId, input.task, input.turnId)) {
            throw new RequestError(409, "任务状态已变化，请重试。");
          }
        } else if (!await controls.force(input.scheduleId)) {
          throw new RequestError(409, "未能暂停所有任务或重启状态已变化，请稍后重试。");
        }
        this.json(response, 200, { status: this.describeSafeRestart() });
      });
      return;
    }
    if (route === "/safe-restart-prompt" && request.method === "GET") {
      const key = parse(id, url.searchParams.get("task"));
      const task = this.options.safeRestartStatus?.() && this.backend(key).store.getSession(key);
      this.json(response, 200, { prompt: task ? this.backend(key).store.getActiveTaskPrompt(task) : undefined });
      return;
    }
    if (route === "/task-feishu-group" && request.method === "GET") {
      const task = this.task(parse(id, url.searchParams.get("task")));
      const group = this.describeFeishuChat(task);
      if (group && group.chatType !== "p2p" && !group.name) await this.loadFeishuGroupName(group.id);
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      this.json(response, 200, { group: this.describeFeishuChat(this.task(task.localSessionId)) }); return;
    }
    if (route === "/task-feishu-group" && request.method === "POST") {
      const { task: key } = parse(z.object({ task: id }).strict(), await this.body(request));
      const task = this.persistentTask(key);
      await this.controlAction(grant, async () => {
        await this.options.controller.controlCreateWorkspaceTaskGroup(task.localSessionId, grant.owner);
        const group = this.describeFeishuChat(this.task(task.localSessionId));
        if (!group) throw new RequestError(409, "未能确认飞书群已绑定到此任务。");
        if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
        this.json(response, 200, { group });
      });
      return;
    }
    if (route === "/reset-history" && request.method === "GET") {
      const task = this.task(parse(id, url.searchParams.get("task")));
      const revision = parse(z.coerce.number().int().positive(), url.searchParams.get("revision"));
      const after = parse(id.optional(), url.searchParams.get("after") ?? undefined);
      const history = this.backend(task).store.workspaceRemovedTurns(task.localSessionId, this.head(task))
        .find(group => group.revision === revision);
      if (!history) throw new RequestError(409, "重置记录已变化，请重新加载对话。");
      const start = after ? history.ids.indexOf(after) + 1 : 0;
      if (after && !start) throw new RequestError(409, "重置记录已变化，请重新加载对话。");
      const { turns, consumed } = await this.historyTurns(task, history.ids.slice(start, start + MAX_HISTORY));
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      const end = start + consumed;
      this.json(response, 200, { turns: turns.map(turn => ({ ...turn, removed: true })),
        next: end < history.ids.length ? history.ids[end - 1] : undefined });
      return;
    }
    if (route === "/focus" && request.method === "POST") {
      const started = performance.now();
      const input = parse(selection, await this.body(request));
      const stream = this.streams.get(input.page);
      if (!stream || stream.grant !== grant) throw new RequestError(409, "实时连接尚未就绪。");
      if (input.generation < stream.generation) throw new RequestError(409, "所选任务已变更。");
      const task = input.task ? await this.conversationTask(input.task) : undefined;
      if (input.generation < stream.generation) throw new RequestError(409, "所选任务已变更。");
      stream.task = task?.localSessionId; stream.generation = input.generation; stream.tail = stream.queue = undefined;
      this.suggestionThreads.touch(stream.task);
      stream.external = task && (isExternal(task) || this.readOnlyHistory(task));
      const version = stream.version;
      const history = task && await this.history(task, origin, grant.owner, input,
        () => response.destroyed || stream.task !== input.task || stream.generation !== input.generation);
      if (response.destroyed) return;
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      if (stream.task !== input.task || stream.generation !== input.generation) throw new RequestError(409, "所选任务已变更。");
      this.json(response, 200, { ...history, version, generation: input.generation,
        serverMs: input.initial ? Math.round(performance.now() - started) : undefined }); return;
    }
    if (route === "/queue" && request.method === "GET") {
      const task = this.task(parse(id, url.searchParams.get("task")));
      const promptId = parse(id, url.searchParams.get("prompt"));
      const prompt = this.requireQueuedPrompt(task.localSessionId, promptId);
      const requestId = this.queuedPromptRequest(promptId);
      const files = this.attachmentLinks(task.localSessionId, requestId);
      const quotes = this.quotesForRequest(task.localSessionId, requestId);
      const text = quotes?.length || promptId.startsWith("schedule_run_") ? queuedPromptContent(prompt, quotes).text
        : files?.length ? prompt.displayPrompt ?? prompt.text : prompt.text;
      this.json(response, 200, { text,
        revision: queuePromptRevision(prompt), files, quotes, skills: this.skillsForRequest(task.localSessionId, requestId),
        images: this.attachments(task, prompt.localImagePaths) });
      return;
    }
    if (route === "/queue/edit" && request.method === "GET") {
      const task = this.task(parse(id, url.searchParams.get("task")));
      const prompt = this.requireQueuedPrompt(task.localSessionId, parse(id, url.searchParams.get("prompt")));
      const quotes = this.quotesForRequest(task.localSessionId, this.queuedPromptRequest(prompt.promptId));
      this.json(response, 200, { text: queuedPromptContent(prompt, quotes).text, revision: queuePromptRevision(prompt) });
      return;
    }
    if (route === "/queue/edit" && request.method === "POST") {
      const input = parse(queueEdit, await this.body(request));
      await this.controlAction(grant, async () => {
        this.task(input.task);
        const prompt = this.requireQueuedPrompt(input.task, input.prompt);
        const quotes = this.quotesForRequest(input.task, this.queuedPromptRequest(prompt.promptId));
        const content = queuedPromptContent(prompt, quotes);
        if (input.text === content.text) { this.json(response, 200, this.describeQueuedPrompt(prompt)); return; }
        if (input.revision !== queuePromptRevision(prompt)) throw new RequestError(409, "这条消息已被修改，请重新打开编辑。");
        const images = prompt.localImagePaths?.length ?? 0;
        if (!input.text && !images && !content.fileCount && !quotes?.length
          && !this.skillsForRequest(input.task, this.queuedPromptRequest(prompt.promptId))?.length) throw new RequestError(400, "请输入消息内容。");
        const text = input.text || promptQuoteInstruction(quotes) || (content.fileCount ? defaultResourcePromptFromCounts(images, content.fileCount) : "");
        const run = this.options.store.schedules.getRun(prompt.promptId);
        const job = run && this.options.store.schedules.get(run.jobId);
        const displayPrompt = job && run
          ? `[定时任务：${job.spec.name} · ${new Date(run.scheduledFor).toISOString()}]\n${scheduleDisplayPrompt(job, text)}`
          : prompt.displayPrompt !== undefined || content.suffix ? text : undefined;
        const updated = { text: text + content.suffix, displayPrompt };
        if (!(await this.backend(input.task).controller.controlEditWorkspaceQueue(prompt, updated))) {
          throw new RequestError(409, "这条消息已被修改或离开队列。");
        }
        this.json(response, 200, this.describeQueuedPrompt({ ...prompt, ...updated }));
      });
      return;
    }
    if (route === "/queue" && request.method === "POST") {
      const input = parse(queueCancel, await this.body(request));
      await this.controlAction(grant, async () => {
        this.task(input.task);
        if (input.revision && !this.backend(input.task).store.workspaceRequest(input.request)) {
          const prompt = this.requireQueuedPrompt(input.task, input.prompt);
          if (input.revision !== queuePromptRevision(prompt)) throw new RequestError(409, "这条消息已被修改，请重新恢复。");
        }
        const cancelled = await this.backend(input.task).controller.controlCancelWorkspaceQueue(input.task, input.prompt, input.request);
        this.json(response, 200, { cancelled });
      });
      return;
    }
    if (route === "/queue/send" && request.method === "POST") {
      const input = parse(queueSend, await this.body(request));
      await this.controlAction(grant, async () => this.json(response, 200, await this.sendQueuedPrompt(input)));
      return;
    }
    if (route === "/schedules" && request.method === "GET") {
      const task = this.task(parse(id, url.searchParams.get("task")));
      const offset = parse(z.coerce.number().int().min(0).max(1_000_000), url.searchParams.get("offset") ?? 0);
      const schedules = this.options.store.schedules;
      const jobs = schedules.listForSession(task.localSessionId, grant.owner, 21, offset);
      this.json(response, 200, {
        jobs: jobs.slice(0, 20).map(job => ({
          ...this.describeSchedule(job),
          unreadFailure: schedules.workspaceUnreadFailures(job.id) > 0 || undefined,
        })),
        more: jobs.length > 20,
        summary: schedules.workspaceSummary(task.localSessionId, grant.owner),
      });
      return;
    }
    if (route === "/schedules" && request.method === "POST") {
      await this.controlAction(grant, async () => {
        const input = parse(scheduleCreate, await this.body(request, MAX_OPERATION_BYTES));
        this.json(response, 201, this.describeSchedule(await this.createSchedule(input, grant)));
      });
      return;
    }
    if (route === "/schedules/runs" && request.method === "GET") {
      const task = this.task(parse(id, url.searchParams.get("task")));
      const job = this.scheduleForTask(task.localSessionId, parse(id, url.searchParams.get("job")), grant.owner);
      this.json(response, 200, this.options.store.schedules.workspaceRuns(job.id, scheduleRunPageSize));
      return;
    }
    if (route === "/schedules/runs/viewed" && request.method === "POST") {
      const input = parse(scheduleRunsViewed, await this.body(request));
      await this.controlAction(grant, async () => {
        const task = this.task(input.task);
        const job = this.scheduleForTask(task.localSessionId, input.job, grant.owner);
        const schedules = this.options.store.schedules;
        schedules.markWorkspaceFailuresViewed(job.id, input.runs);
        this.json(response, 200, {
          remaining: schedules.workspaceUnreadFailures(job.id),
          summary: schedules.workspaceSummary(task.localSessionId, grant.owner),
        });
      });
      return;
    }
    if (route === "/schedules/action" && request.method === "POST") {
      const input = parse(scheduleAction, await this.body(request));
      await this.controlAction(grant, async () => {
        const task = this.task(input.task);
        const job = this.scheduleForTask(task.localSessionId, input.job, grant.owner);
        if (job.revision !== input.revision) throw new RequestError(409, "计划已变化，请刷新后重试。");
        const controller = this.options.controller;
        if (input.action === "edit") controller.controlEditWorkspaceSchedule(job, input.schedule);
        else await controller.controlWorkspaceScheduleAction(job, input.action);
        this.json(response, 200, { ok: true });
      });
      return;
    }
    if (route === "/answer" && request.method === "GET") {
      const task = await this.viewTask(parse(id, url.searchParams.get("task")));
      const turn = parse(id, url.searchParams.get("turn"));
      if (!isExternal(task)) this.requireBranchTurn(task, turn, true);
      const markdown = isExternal(task) ? (await this.external.detail(task, turn))?.finalResponse
        : this.backend(task).store.workspaceTurnAnswer(turn);
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      if (!markdown) throw new RequestError(404, "该轮次没有最终回答。");
      this.json(response, 200, { markdown, filename: turnAnswerFilename(turn) });
      return;
    }
    if (route === "/turn-action" && request.method === "POST") {
      const input = parse(turnAction, await this.body(request));
      await this.controlAction(grant, async () => {
        const task = this.persistentTask(input.task);
        this.requireBranchTurn(task, input.turn);
        if (input.action === "reset") {
          if (task.status === "closed") throw new RequestError(409, "任务已归档。");
          if (activeTaskStatuses.has(this.describe(task).status))
            throw new RequestError(409, "当前任务仍在执行，请等待任务完成后再重置。");
        }
        if (this.options.store.getTurnPromptSummary(input.turn)?.status !== "completed")
          throw new RequestError(409, "只能从已完成的轮次继续。");
        if (this.turnActions.has(input.task)) throw new RequestError(409, "该任务正在重置或创建分支。");
        this.turnActions.add(input.task);
        try {
          const controller = this.options.controller;
          const result = input.action === "reset"
            ? await controller.controlResetTaskToTurn(input.task, input.turn, { quiet: true })
            : await controller.controlForkWorkspaceTask(input.task, input.turn);
          this.json(response, 200, { id: result.localSessionId });
        } finally { this.turnActions.delete(input.task); }
      });
      return;
    }
    if (route === "/prompt-edit" && request.method === "POST") {
      await this.controlAction(grant, async () => {
        const input = parse(promptEdit, await this.body(request, MAX_OPERATION_BYTES));
        if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
        this.json(response, 200, await this.submitPromptEdit(input));
      });
      return;
    }
    if ((route === "/detail" || route === "/tool") && request.method === "GET") {
      const task = await this.viewTask(parse(id, url.searchParams.get("task")));
      const turn = parse(id, url.searchParams.get("turn"));
      const head = isExternal(task) ? undefined : this.requireBranchTurn(task, turn, true);
      const state = isExternal(task) ? await this.external.detail(task, turn)
        : this.backend(task).store.getTurnSnapshot(turn) as TurnViewState | undefined;
      if (!state) throw new RequestError(404, "执行记录已不可用。");
      if (route === "/tool") {
        const toolId = parse(id, url.searchParams.get("tool"));
        const offset = parse(z.coerce.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - MAX_EXECUTION_CHARS), url.searchParams.get("offset") ?? 0);
        const revision = parse(z.string().max(64).optional(), url.searchParams.get("revision") ?? undefined);
        const patch = parse(z.string().regex(/^[a-f0-9]{32}$/u).optional(), url.searchParams.get("patch") ?? undefined);
        const page = await this.toolPage(task, state, toolId, offset, revision, patch);
        if (grant.signal.aborted || !this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
        if (!isExternal(task)) {
          const current = this.task(task.localSessionId);
          if (this.head(current) !== head) this.requireBranchTurn(current, turn, true);
        }
        this.json(response, 200, page);
        return;
      }
      const saved = isExternal(task) ? state : await this.recordedTurn(task, turn, state.previewTurnId, state.continuedToTurnId) ?? state;
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      if (!isExternal(task)) this.requireBranchTurn(this.task(task.localSessionId), turn, true);
      const cwd = saved.projectCwd ?? task.cwd;
      const changes = this.toolFiles(task, cwd, workspaceFileSummary(saved, cwd));
      this.json(response, 200, {
        plan: (saved.plan ?? []).slice(0, 30),
        changes: changes.files, changesTruncated: changes.filesTruncated,
      }); return;
    }
    if (route === "/operation" && request.method === "GET") {
      const requestId = parse(key, url.searchParams.get("request"));
      const record = this.options.temporary?.store.workspaceRequest(requestId) ?? this.options.store.workspaceRequest(requestId);
      if (!record) throw new RequestError(404, "未找到这次提交的记录。");
      this.task(record.localSessionId);
      this.json(response, 200, this.operation(requestId, record)); return;
    }
    if (route === "/operation" && request.method === "POST") {
      if (this.operationBodies >= 4) throw new RequestError(429, "当前请求较多，未提交此操作。");
      this.operationBodies++;
      try {
        const input = parse(instruction, await this.body(request, MAX_OPERATION_BYTES));
        if (grant.signal.aborted || !this.valid(grant)) throw new RequestError(401, "工作台会话已过期，未提交此操作。");
        if ((input.action === "send" || input.action === "queue") && input.task.startsWith("app_") && !this.options.store.getSession(input.task)) {
          const task = await this.viewTask(input.task);
          if (isExternal(task)) {
            if (!this.canChat(task)) throw new RequestError(409, "外部会话只读。");
            assertPromptQuoteTextLimit(input.quotes);
            try { await this.attachChat(task, grant); }
            catch (error) {
              if (error instanceof ThreadOccupiedError) {
                this.json(response, 200, { status: "failed", occupied: true, message: error.message }); return;
              }
              if (error instanceof RequestError) throw error;
              throw new RequestError(409, error instanceof Error ? error.message : "会话暂不可用。");
            }
          }
        }
        this.json(response, 200, await this.submit(input, url.searchParams.get("retry") === "1"));
      } finally { this.operationBodies--; }
      return;
    }
    throw new RequestError(404, "工作台接口不存在。");
  }

  private recordDraft(owner: string, feature: DraftFeature, task?: string): RecordDraft {
    return run => {
      try { this.options.store.recordWorkspaceDraft(owner, feature, run, task && hash(task)); }
      catch (err) { this.options.logger.warn({err,feature}, "Could not record draft statistics."); }
    };
  }

  private nativeModel(settings: z.infer<typeof suggestionSettings>) {
    if (settings.agent !== WORKSPACE_NATIVE_AGENT) return;
    try { return this.native.select(settings.provider,settings.model,settings.thinking); }
    catch { return undefined; } // Invalid YAML must not break task loading or leak key material in a parser error.
  }

  private checkResponsesSelection(settings: z.infer<typeof suggestionSettings>) {
    if (settings.agent === WORKSPACE_NATIVE_AGENT && settings.enabled && !this.nativeModel(settings))
      throw new RequestError(400,"Responses API 或模型不可用，请重新选择。");
  }

  private async predictInput(input: PredictionInput, grant: Grant, reader: AbortSignal) {
    const settings = this.suggestionPreferences().prediction;
    if (!settings.enabled) return;
    if (input.action === "focus" || input.action === "cancel")
      return this.predictions.request(input,grant.signal,reader);
    if (!this.options.canSubmit()) return;
    const task = input.task ? await this.viewTask(input.task) : undefined;
    if (task && (task.status === "closed" || this.temporaryEnded(task) || this.readOnlyHistory(task))) return;
    if (task && isExternal(task) && !this.canChat(task)) return;
    const native = this.nativeModel(settings);
    if (settings.agent === WORKSPACE_NATIVE_AGENT && !native) return;
    const agent = settings.agent ?? task?.agentName ?? input.draftTask?.agent;
    if (!agent || (!task && !input.draftTask)) return;
    const runtime = this.options.appServers?.get(agent);
    if (!native && !runtime?.openReadOnlyThread) return;
    const provider = settings.agent ? settings.provider : task?.modelProvider ?? input.draftTask?.provider;
    const model = settings.agent ? settings.model : task?.model ?? input.draftTask?.model;
    try {
      return await this.predictions.request(input,grant.signal,reader,{
        record:this.recordDraft(grant.owner,"prediction"),
        modelKey:JSON.stringify([agent,provider,model,settings.thinking,settings.images,native?.revision]),
        history:task ? (cursor,signal) => predictionHistory(this.draftMessages(task),task,cursor,signal) : undefined,
        open:native ? {model:native,vision:!!settings.images} : async (cwd,developerInstructions,signal) => {
          const selection = await this.suggestionModel(agent,provider,model,settings.thinking);
          if (!selection || signal.aborted || !this.valid(grant)) return;
          const { selected,effort,modelProvider } = selection;
          const thread = await runtime!.openReadOnlyThread!({cwd,developerInstructions,model:selected.id,modelProvider},
            {textOnly:true,effort,signal});
          return {thread,vision:!!settings.images && selected.inputModalities?.includes("image") === true};
        },
      });
    } catch (error) {
      if (reader.aborted) return;
      const reason = error instanceof AppServerRequestError ? error.method :
        error instanceof Error && ["Unexpected prediction tool","Prediction generation failed","Prediction thread disconnected",
          "Prediction thread closed","Prediction interrupt timed out","No prediction model"].includes(error.message)
          ? error.message : "Prediction request failed";
      this.options.logger.warn({agent,task:input.task,action:input.action,reason},"Input prediction unavailable.");
      return {text:null,retryable:reason !== "Unexpected prediction tool" && reason !== "No prediction model"};
    }
  }
  private async suggestionModel(agent: string, provider?: string, model?: string, thinking?: string) {
    const catalog = await this.options.controller.controlWorkspaceDraftSettings(agent, provider);
    if (provider && catalog.provider !== provider) return;
    const selected = catalog.models.find(entry => entry.id === (model ?? catalog.model))
      ?? (!model ? catalog.models.find(entry => entry.isDefault) : undefined);
    if (!selected) return;
    const levels = selected.supportedReasoningEfforts.map(option => option.value);
    if (thinking && !levels.includes(thinking)) return;
    const effort = thinking ?? ["none","minimal","low","medium","high","xhigh","max","ultra"].find(level => levels.includes(level)) ?? levels[0];
    return { selected, effort, modelProvider:catalog.provider };
  }
  private draftMessages(task: SessionRecord) {
    return isExternal(task) ? this.external : this.backend(task).store;
  }
  private suggestionHead(task: SessionRecord) {
    if (isExternal(task)) return this.canChat(task) ? this.external.completedHead(task) : undefined;
    return this.head(task);
  }
  private suggestionSource(task: string, turn: string) {
    const { store } = this.backend(task);
    const record = store.getSession(task) ?? this.external.get(task);
    return this.options.canSubmit() && record && this.eligible(record) && !this.readOnlyHistory(record)
      && !this.temporaryEnded(record) && record.status !== "closed" && !isExecuting(record) && this.suggestionHead(record) === turn
      && !store.listQueuedPrompts(task).length && !store.listQueuedPromptDispatches(task).length ? record : undefined;
  }
  private suggestionContext(task: string, turn: string, owner: string, settings = this.suggestionPreferences()) {
    if (!settings.enabled) return;
    const source = this.suggestionSource(task, turn);
    if (!source) return;
    const { store } = this.backend(task);
    const native = this.nativeModel(settings);
    if (settings.agent === WORKSPACE_NATIVE_AGENT && !native) return;
    const agent = settings.agent ?? source.agentName;
    const provider = settings.agent ? settings.provider : source.modelProvider;
    const model = settings.agent ? settings.model : source.model;
    const key = hash(JSON.stringify([owner, task, turn, agent, provider, model, settings.thinking,
      ...(native ? [native.revision] : [])]));
    const raw = store.getTaskMetadata(task, suggestionKind, owner);
    let text: string | null | undefined;
    let receipt: string | undefined;
    if (raw) {
      try {
        const cached = savedSuggestion.safeParse(JSON.parse(raw)).data;
        // Recompute earlier predictions, but keep the user's explicit dismissal for this turn.
        if (cached?.key === key && (cached.text === null || cached.revision === suggestionRevision)) {
          text = cached.text;
          receipt = cached.receipt;
        }
      } catch { /* A damaged suggestion must not prevent opening a task. */ }
    }
    return { store, source, agent, provider, model, settings, key, text, receipt, native };
  }
  private async suggestDraft(input: z.infer<typeof suggestionInput>, grant: Grant, reader: AbortSignal) {
    const { task, turn } = input;
    if (reader.aborted || !this.valid(grant) || !this.options.canSubmit()) return;
    const settings = this.suggestionPreferences();
    if (!settings.enabled) return;
    if (task.startsWith("app_") && !this.options.store.getSession(task)) {
      const external = await this.external.resolve(task);
      if (!external || !this.canChat(external) || isExecuting(external)) return;
      try { await this.external.prepareDraft(external); }
      catch {
        if (reader.aborted) return;
        throw new RequestError(503, "暂时无法读取推荐所需的对话记录。");
      }
      if (reader.aborted || !this.valid(grant)) return;
    }
    const context = this.suggestionContext(task, turn, grant.owner, settings);
    if (!context) return;
    const { store, source, agent, provider, model, key, native } = context;
    const current = () => this.valid(grant) && this.suggestionSource(task, turn);
    // One entry per task and owner. Temporary tasks use the memory-only backend.
    const save = (text: string | null, receipt?: string) => store.setTaskMetadata(task, suggestionKind, grant.owner,
      JSON.stringify({ key, text, receipt, revision: suggestionRevision }));
    try {
      if (input.dismiss) {
        if (context.text) save(null);
        return;
      }
      if (context.text !== undefined) return context.text ? {text:context.text, receipt:context.receipt} : undefined;
      const runtime = this.options.appServers?.get(agent);
      if (!native && !runtime?.openReadOnlyThread) return;
      const suggestion = await this.suggestions.request(task, key, reader, async signal => {
        if (!current()) return;
        const result = await this.suggestionThreads.generate({
          task:source, turn, store:this.draftMessages(source), record:this.recordDraft(grant.owner,"suggestion",task),
          modelKey:JSON.stringify([grant.owner,agent,provider,model,settings.thinking,native?.revision]),
          open:native ?? (async (cwd,developerInstructions,opening) => {
            const selection = await this.suggestionModel(agent,provider,model,settings.thinking);
            if (!selection || opening.aborted || !current()) return;
            const { selected, effort, modelProvider } = selection;
            return runtime!.openReadOnlyThread!({cwd,developerInstructions,model:selected.id,modelProvider},
              {textOnly:true,effort,signal:opening});
          }),
        },signal);
        if (signal.aborted || !current()) return;
        if (result) save(result.text, result.receipt);
        return result;
      });
      if (suggestion && !reader.aborted && current()) return suggestion;
    } catch {
      if (reader.aborted || !current()) return;
      this.options.logger.warn({ agent, task, turn }, "Draft suggestion unavailable.");
      throw new RequestError(503, "暂时无法生成推荐。");
    }
  }
  private describeDirectory(id: string, root: string) {
    return { id, name: path.basename(root) || root, path: root };
  }
  private async controlAction(grant: Grant, action: () => Promise<void>) {
    if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
    if (!this.options.canSubmit()) throw new RequestError(503, "服务正在启动或切换，请稍后重试。");
    if (this.operationBodies >= 4) throw new RequestError(429, "当前请求较多，请稍后重试。");
    this.operationBodies++;
    try { await action(); }
    catch (error) {
      if (error instanceof RequestError) throw error;
      throw new RequestError(error instanceof WorkspaceError ? error.status : 409,
        displayRuntimeError(error instanceof Error ? error.message.slice(0, 1200) : "操作未完成。"));
    } finally { this.operationBodies--; }
  }
  private async resolveDirectory(grant: Grant, url: URL) {
    const local = url.searchParams.get("local");
    const task = local === null ? parse(id, url.searchParams.get("task")) : undefined;
    const directory = parse(taskDirectoryId, local ?? url.searchParams.get("directory"));
    const project = task ? this.project(await this.viewTask(task)).root : undefined;
    if (grant.signal.aborted || !this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
    const root = this.directoryRoot(grant, directory, task);
    if (!root) throw new RequestError(404, task ? "该目录未登记在当前任务中。" : "此目录链接已失效，请在地址栏重新输入路径。");
    // A directory opened without a task is itself the authorized workspace.
    return { directory, task, root, project: task ? project : root };
  }
  private directoryRoot(grant: Grant, directory: string, task?: string): string | undefined {
    return task ? this.readDirectoryPanel(task).roots[directory] ??
      this.backend(task).store.getTaskMetadata(task, TASK_DIRECTORY_KIND, directory) : grant.directories.get(directory);
  }
  private readDirectoryPanel(task: string): z.infer<typeof directoryPanelState> {
    const saved = this.backend(task).store.getTaskMetadata(task, directoryPanelKind, directoryPanelKey);
    if (saved) {
      try {
        const result = directoryPanelState.safeParse(JSON.parse(saved));
        if (result.success) return result.data;
      } catch { /* Recover from invalid saved panel state. */ }
    }
    const additional = readAdditionalProjects(this.backend(task).store, task);
    const roots = Object.fromEntries(additional.map((root) => [directoryKey(root), root]));
    return { roots, tabs: Object.keys(roots).slice(0, maxDirectoryTabs), active: null };
  }
  private describeDirectoryPanel(task: string, state = this.readDirectoryPanel(task)) {
    return { tabs: state.tabs.map((id) => this.describeDirectory(id, state.roots[id]!)), active: state.active,
      directories: Object.entries(state.roots).map(([id, root]) => this.describeDirectory(id, root)) };
  }
  private async updateDirectoryPanel(grant: Grant, input: z.infer<typeof directoryPanelCommand>) {
    const task = await this.viewTask(input.task);
    let opened: { id: string; root: string } | undefined;
    let preview: { entry: string; source?: string; hash?: string } | undefined;
    if (input.action === "open-path" || input.action === "open-recorded") {
      const address = input.action === "open-path" ? input.address.trim() : this.directoryRoot(grant, input.directory, input.task);
      if (!address) throw new RequestError(404, "该目录未登记在当前任务中。");
      try {
        const { root, entry, hash } = await resolveWorkspaceDirectoryAddress(address,
          input.action === "open-path" ? { keepDirectory: true } : { directoryOnly: true });
        const primary = this.project(task).root;
        const canonicalPrimary = primary
          ? await resolveWorkspaceDirectoryAddress(primary, { directoryOnly: true }).then(({ root }) => root, () => primary) : undefined;
        if (!canonicalPrimary || directoryFingerprint(canonicalPrimary) !== directoryFingerprint(root)) {
          opened = { id: directoryKey(root), root };
        }
        if (entry) preview = { entry, source: opened?.id, hash };
      } catch (error) {
        if (error instanceof WorkspaceError) throw new RequestError(error.status, error.message);
        throw error;
      }
    }
    if (grant.signal.aborted || !this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
    const state = this.readDirectoryPanel(input.task);
    if (preview) {
      // Retain the preview scope across reloads without opening or switching a tree tab.
      if (opened) state.roots[opened.id] = opened.root;
    } else if (input.action === "activate") {
      if (input.directory && !state.tabs.includes(input.directory)) throw new RequestError(404, "该目录标签已关闭。");
      state.active = input.directory;
    } else if (input.action === "close") {
      const index = state.tabs.indexOf(input.directory);
      if (index >= 0) {
        state.tabs.splice(index, 1);
        if (state.active === input.directory) state.active = state.tabs[index] ?? state.tabs[index - 1] ?? null;
      }
    } else if (opened) {
      if (!state.tabs.includes(opened.id)) {
        if (state.tabs.length >= maxDirectoryTabs) throw new RequestError(400, "打开的目录标签已达上限，请先关闭一个标签。");
        state.tabs.push(opened.id);
      }
      state.roots[opened.id] = opened.root;
      state.active = opened.id;
    } else {
      state.active = null;
    }
    this.backend(input.task).store.setTaskMetadata(input.task, directoryPanelKind, directoryPanelKey, JSON.stringify(state));
    const panel = this.describeDirectoryPanel(input.task, state);
    return preview ? { ...panel, preview } : panel;
  }
  private eligible(task: SessionRecord): boolean {
    return this.options.capabilities?.(task)?.workspace
      ?? (task.runtimeKind === "codex" || (task.runtimeKind === undefined && this.options.isAppServer?.(task.agentName) === true));
  }
  private readOnlyHistory(task: SessionRecord): boolean {
    return task.status !== "closed" && !this.eligible(task) && this.options.isAcp?.(task.agentName) === true;
  }
  private async conversationTask(key: string) {
    const local = this.options.store.getSession(key);
    if (local && this.readOnlyHistory(local)) return local;
    const task = await this.viewTask(key);
    if (isExternal(task) && task.subagent) throw new RequestError(404, "请在父任务中查看子代理。");
    return task;
  }
  private async viewTask(key: string): Promise<SessionRecord> {
    if (key.startsWith("app_") && this.options.store.getSession(key)) return this.task(key);
    return await this.external.resolve(key) ?? this.task(key);
  }
  private canChat(task: SessionRecord) {
    return !this.readOnlyHistory(task) && !isTemporaryWorkspaceTask(task.localSessionId) && this.external.supportsChat(task);
  }
  private describeRelease(task: SessionRecord) {
    if (isExternal(task) || !task.remoteSessionId || !this.canChat(task)) return;
    const runtime = this.options.appServers?.get(task.agentName);
    if (runtime?.getAgentFamily?.() !== "codex" || !runtime.ownsThreadWriter?.(task.localSessionId, task.remoteSessionId)) return;
    if (isExecuting(task)) return { releaseBlocked: "busy" };
    return { releaseThread: task.remoteSessionId };
  }
  private async attachChat(task: ExternalSession, grant: Grant) {
    const key = task.localSessionId;
    if (this.turnActions.has(key)) throw new RequestError(409, "该任务有操作正在进行，请稍后重试。");
    const pending = this.attaching.get(key);
    if (pending) return pending;
    const attach = this.registerChat(task, grant);
    this.attaching.set(key, attach);
    try { return await attach; }
    finally { this.attaching.delete(key); }
  }
  private async chatMetadata(task: ExternalSession, takeover = false) {
    if (!this.options.canSubmit()) throw new RequestError(503, "服务正在切换，未提交此操作。");
    const remote = await this.options.appServers?.get(task.agentName)?.readRemoteSession?.(task.remoteSessionId, "metadata");
    if (!remote || remote.id !== task.remoteSessionId || !remote.cwd) throw new RequestError(409, "会话信息已变化，请刷新后重试。");
    if (!takeover && (remote.status === "active" || (await this.options.controller.controlWorkspaceChatAccess(task)).occupied)) throw new ThreadOccupiedError();
    return { ...task, cwd: remote.cwd, title: remote.title || task.title,
      model: remote.model ?? task.model, modelBackendVariant: remote.modelBackendVariant ?? task.modelBackendVariant, modelProvider: remote.modelProvider ?? task.modelProvider,
      reasoningEffort: remote.reasoningEffort ?? task.reasoningEffort, permissionMode: remote.permissionMode ?? task.permissionMode };
  }
  private async registerChat(task: ExternalSession, grant: Grant) {
    const target = await this.chatMetadata(task);
    await this.external.importPage(this.options.store, task, undefined, () => {
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      return this.options.controller.controlAttachWorkspaceChat(target);
    });
    this.chatAttached(task.localSessionId);
    return this.task(task.localSessionId);
  }
  private chatAttached(key: string) {
    for (const stream of this.streams.values()) if (stream.task === key) stream.external = false;
    this.catalogue++;
  }
  private task(key: string): SessionRecord {
    const task = this.backend(key).store.getSession(key);
    if (!task || !this.eligible(task)) throw new RequestError(404, "任务不存在或当前 Agent 不可用。");
    return task;
  }
  private async cloneTask(input: z.infer<typeof taskClone>, grant: Grant) {
    const { task, request, agent, provider, model, thinking } = input;
    const { store, controller } = this.options;
    const source = this.persistentTask(task);
    const target = "sess_" + hash("workspace-clone:" + request).slice(0, 32);
    const fingerprint = hash(JSON.stringify(["workspace-clone", grant.owner, input]));
    const previous = store.workspaceRequest(request);
    if (previous && previous.fingerprint !== fingerprint) throw new RequestError(409, "该请求标识已用于另一项操作。");
    if (this.running.has(request)) throw new RequestError(409, "正在创建新任务，请稍后重试。");
    if (store.getSession(target)) {
      if (!previous) throw new RequestError(409, "该请求标识已用于另一个新任务。");
      return { id: target, warning: previous.message ?? (previous.status === "accepted" ? undefined : "新任务已创建，请检查历史上下文读取状态。") };
    }
    if (previous?.status === "accepted") throw new RequestError(404, "已创建的任务不存在。");
    if (source.status === "closed") throw new RequestError(409, "任务已归档。");
    if (source.agentName === agent) throw new RequestError(409, "请选择不同于当前任务的 Agent。");
    if (previous) store.updateWorkspaceRequest(request, "pending");
    else store.beginWorkspaceRequest(request, task, fingerprint);
    this.running.add(request);
    this.lastSubmissionAt = Math.max(Date.now(), (this.lastSubmissionAt ?? 0) + 1);
    try {
      const settings = await controller.controlWorkspaceDraftSettings(agent, provider);
      if (provider && settings.provider !== provider) throw new RequestError(400, "当前 Agent 不支持选中的 Provider。");
      const catalogModel = settings.models.find(item => item.id === model);
      if (input.context && !modelContextOption(catalogModel, input.context)) throw new RequestError(400, "当前模型不支持选中的上下文大小。");
      const context = input.context ?? modelContextOption(catalogModel)?.modelBackendVariant;
      const selected = catalogModel && modelWithContext(catalogModel, context);
      const supported = (value?: string) => selected?.supportedReasoningEfforts.some(item => item.value === value);
      const useDefault = settings.useAgentDefault && !model && !thinking && !input.context && !provider;
      if ((!selected && !useDefault) || (thinking && !supported(thinking))) {
        throw new RequestError(400, "当前 Agent 不支持选中的模型或思考强度。");
      }
      const effort = thinking ?? (supported(settings.thinking) ? settings.thinking : selected?.defaultReasoningEffort);
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期。");
      await controller.controlCloneWorkspaceTask(task, target, grant.owner, agent,
        { modelProvider: settings.provider, model, modelBackendVariant: context, reasoningEffort: effort });
      store.updateWorkspaceRequest(request, "accepted");
      return { id: target };
    } catch (error) {
      if (store.getSession(target)) {
        const reason = error instanceof Error ? displayRuntimeError(error.message.slice(0, 1000)) : "请检查新任务的执行状态。";
        const warning = "新任务已创建，未能确认历史上下文开始读取。" + reason;
        store.updateWorkspaceRequest(request, "accepted", false, warning);
        return { id: target, warning };
      }
      store.updateWorkspaceRequest(request, "failed");
      throw error;
    } finally { this.running.delete(request); }
  }
  private project(task: SessionRecord) {
    const root = !task.cwd || detectProjectlessWorkspace(task.cwd) ? undefined : path.resolve(task.cwd);
    return { id: root ? (process.platform === "win32" ? root.toLowerCase() : root) : "", name: root ? path.basename(root) || root : "无项目", root };
  }
  private describeSchedule(job: ScheduledJob) {
    const { name, prompt, at, startsAt, endsAt, timeZone, cron, maxDelayMinutes, catchUpMinutes } = job.spec;
    return { id: job.id, revision: job.revision, name, prompt, at, startsAt, endsAt, timeZone, cron, maxDelayMinutes, catchUpMinutes,
      status: job.status, nextRunAt: job.nextRunAt, notice: job.notice,
      images: job.attachments?.images.length, files: job.attachments?.files.map(file => file.fileName), quotes: job.attachments?.quotes?.length,
      skills: job.attachments?.skills?.map(skill => skill.name) };
  }
  private scheduleForTask(task: string, id: string, owner: string): ScheduledJob {
    const job = this.options.store.schedules.get(id);
    if (!job || job.status === "deleted" || job.localSessionId !== task || job.ownerId !== owner) throw new RequestError(404, "找不到此定时任务。");
    return job;
  }
  private async createSchedule(input: z.infer<typeof scheduleCreate>, grant: Grant): Promise<ScheduledJob> {
    const task = this.persistentTask(input.task);
    const fingerprint = hash(JSON.stringify(input));
    const store = this.options.store.schedules;
    const create = (attachments?: ScheduledPromptAttachments) =>
      this.options.controller.controlCreateWorkspaceSchedule(task.localSessionId, input.schedule, input.request, { attachments, fingerprint });
    const previous = store.getByRequest(input.request);
    if (previous?.creationFingerprint) {
      if (previous.localSessionId !== task.localSessionId || previous.ownerId !== grant.owner || previous.creationFingerprint !== fingerprint) {
        throw new RequestError(409, "该请求标识已用于另一项计划。");
      }
      return previous;
    }
    assertPromptQuoteTextLimit(input.quotes);
    const { images, files } = this.decodeAttachments(input.images ?? [], input.files ?? []);
    const quotes = input.quotes?.length ? input.quotes : undefined;
    const skills = input.skills?.length ? input.skills : undefined;
    if (skills) await this.options.controller.controlValidateWorkspaceSkills(task.localSessionId, skills);
    if (!images.length && !files.length) return create(quotes || skills ? { images: [], files: [], quotes, skills } : undefined);
    if (previous) throw new RequestError(409, "该请求标识已用于另一项计划。");
    const { directory, attachments } = await this.writePromptAttachments(images, files);
    let keep = false;
    try {
      if (!this.valid(grant)) throw new RequestError(401, "工作台会话已过期，未创建计划。");
      const alreadyCreated = store.getByRequest(input.request);
      const job = create({ ...attachments, ...(quotes ? { quotes } : {}), ...(skills ? { skills } : {}) });
      keep = !alreadyCreated;
      return job;
    } finally {
      if (!keep) await this.removePromptAttachments(directory);
    }
  }

  private requireQueuedPrompt(task: string, promptId: string): QueuedPromptRecord {
    const prompt = this.backend(task).store.getQueuedPrompt(task, promptId);
    if (!prompt) throw new RequestError(404, "这条消息已离开队列。");
    return prompt;
  }
  private async sendQueuedPrompt(input: z.infer<typeof queueSend>) {
    const task = this.task(input.task), store = this.backend(input.task).store;
    const fingerprint = hash(JSON.stringify(["send-queued-prompt", input]));
    const previous = store.workspaceRequest(input.request);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new RequestError(409, "该请求标识已用于另一项操作。");
      return this.operation(input.request, previous);
    }
    if (task.status === "closed") throw new RequestError(409, "任务已归档，无法发送消息。");
    const prompt = this.requireQueuedPrompt(input.task, input.prompt);
    if (queuePromptRevision(prompt) !== input.revision) throw new RequestError(409, "排队消息已被修改，请重新发送。");
    store.beginWorkspaceRequest(input.request, input.task, fingerprint);
    this.lastSubmissionAt = Math.max(Date.now(), (this.lastSubmissionAt ?? 0) + 1);
    this.running.add(input.request);
    let submitting = false;
    try {
      await this.backend(input.task).controller.controlSendWorkspaceQueuedPrompt(prompt, {
        requestId: input.request, onSubmitting: () => { submitting = true; },
        onPosted: () => { store.markWorkspaceRequestPosted(input.request); },
      });
      store.updateWorkspaceRequest(input.request, "accepted");
    } catch (error) {
      const unknown = submitting && !(error instanceof TurnNotSubmittedError);
      store.updateWorkspaceRequest(input.request, unknown ? "unknown" : "failed", false,
        displayRuntimeError(error instanceof Error ? error.message.slice(0, 1200) : "发送排队消息失败。"));
    } finally { this.running.delete(input.request); }
    return this.operation(input.request, store.workspaceRequest(input.request)!);
  }
  private describeQueuedPrompt(prompt: QueuedPromptRecord) {
    const quotes = this.quotesForRequest(prompt.localSessionId, this.queuedPromptRequest(prompt.promptId));
    const skills = this.skillsForRequest(prompt.localSessionId, this.queuedPromptRequest(prompt.promptId));
    const { text, fileCount } = queuedPromptContent(prompt, quotes);
    const preview = (prompt.displayPrompt ?? text).slice(0, 180);
    return { id: prompt.promptId, text: preview, revision: queuePromptRevision(prompt),
      ...(text === preview ? {} : { editText: text }),
      ...(fileCount || prompt.localImagePaths?.length || quotes?.length || skills?.length ? { hasAttachments: true } : {}) };
  }
  private queuedPromptRequest(promptId: string) {
    const prefix = promptId.startsWith("workspace:") ? "workspace:" : "schedule_run_";
    if (promptId.startsWith(prefix)) return key.safeParse(promptId.slice(prefix.length)).data;
  }
  private describeQueue(task: string) {
    const store = this.backend(task).store, queued = store.listQueuedPrompts(task);
    const remaining = new Set(queued.map(prompt => prompt.promptId));
    const dispatching = store.listQueuedPromptDispatches(task).filter(prompt => !remaining.has(prompt.promptId));
    const queuedPrompts = [
      ...queued.map(prompt => ({ prompt, dispatching: false })),
      ...dispatching.map(prompt => ({ prompt, dispatching: true })),
    ].sort((a, b) => Date.parse(a.prompt.createdAt) - Date.parse(b.prompt.createdAt))
      .map(({ prompt, dispatching }) => ({ ...this.describeQueuedPrompt(prompt), dispatching: dispatching || undefined }));
    return { queued: queued.length, queuedPrompts };
  }
  private describeFeishuChat(task: SessionRecord) {
    if (isTemporaryWorkspaceTask(task.localSessionId)) return;
    const binding = this.options.controller.controlWorkspaceFeishuContext(task);
    if (!binding) return undefined;
    const contextKey = baseChatContextKey(binding);
    const chatId = /^chat_id:(oc_[a-z0-9_-]+)$/iu.exec(contextKey)?.[1];
    if (!chatId) return undefined;
    // Use the native URI that Feishu's AppLink landing page launches.
    const url = new URL("lark://applink.feishu.cn/client/chat/open");
    url.searchParams.set("openChatId", chatId);
    const chat = this.options.store.getChatContext(contextKey);
    return { id: chatId, name: chat?.name, url: url.href, chatType: chat?.chatType === "p2p" ? "p2p" as const : undefined };
  }

  private async loadFeishuGroupName(chatId: string): Promise<void> {
    if (!this.options.getFeishuGroupName) return;
    const existing = this.groupNameLoads.get(chatId);
    if (existing) return existing;
    const load = this.options.getFeishuGroupName(chatId).then(name => {
      const context = this.options.store.getChatContext(`chat_id:${chatId}`);
      if (name && context?.chatType === "group" && !context.name) this.options.store.recordChatContext(context.contextKey, "group", name);
    }).catch((error: unknown) => {
      this.options.logger.warn({ error, chatId }, "Failed to load the Feishu group name for Workspace.");
    }).finally(() => this.groupNameLoads.delete(chatId));
    this.groupNameLoads.set(chatId, load);
    return load;
  }

  private describe(task: SessionRecord, fileOrigin?: string) {
    const project = this.project(task);
    let lastTurnStatus = task.lastTurnStatus;
    if (!isExternal(task) && !isExecuting(task) && task.status !== "closed" && task.lastTurnId) {
      const store = this.backend(task).store;
      if (store.isWorkspaceNotificationTurn(task.lastTurnId)) {
        const head = this.head(task);
        lastTurnStatus = head ? store.getTurnPromptSummary(head)?.status : "ready";
      }
    }
    return { id: task.localSessionId, title: displayTaskTitle(task)?.trim().slice(0, 200) || null, agent: task.agentName,
      capabilities: this.options.capabilities?.(task),
      ...(isExternal(task) ? { external: true, remoteId: task.remoteSessionId } : this.readOnlyHistory(task) ? { external: true } : {}),
      ...(this.canChat(task) ? { codexChat: true } : {}),
      ...this.describeRelease(task),
      ...(isTemporaryWorkspaceTask(task.localSessionId) ? { ephemeral: true, ephemeralEnded: this.temporaryEnded(task) } : {}),
      provider: task.modelProvider, model: task.model, context: task.modelBackendVariant, thinking: task.reasoningEffort, permissions: task.permissionMode ?? "auto", project, updatedAt: task.updatedAt,
      status: task.status === "closed" ? "closed" : task.status === "running" || task.status === "starting"
        ? (task.lastTurnStatus === "waiting_for_approval" ? task.lastTurnStatus : task.status)
        : lastTurnStatus ?? task.status,
      ...(fileOrigin ? { workspace: project.root && this.viewer.createWorkspaceUrl(project.root, fileOrigin),
        feishuGroup: this.describeFeishuChat(task),
        directories: listTaskDirectories(this.backend(task).store, task.localSessionId),
        directoryPanel: this.describeDirectoryPanel(task.localSessionId),
        ...this.describeQueue(task.localSessionId) } : {}),
    };
  }
  private homeStats() {
    const store = this.options.store, counts = store.workspaceTurnCounts();
    const projects = new Set<string>(), agents = new Set<string>();
    let firstTaskAt: string | undefined, taskCount = 0, turnCount = 0;
    for (const task of store.listAllSessions()) {
      if (!this.eligible(task)) continue;
      if (!firstTaskAt || task.createdAt < firstTaskAt) firstTaskAt = task.createdAt;
      taskCount++;
      const turns = counts.get(task.localSessionId) ?? 0;
      turnCount += turns;
      if (turns) agents.add(task.agentName);
      const project = this.project(task);
      if (project.root) projects.add(project.id);
    }
    return { firstTaskAt, taskCount, turnCount, projectCount: projects.size, agentCount: agents.size };
  }
  private mergeTasks(rows: ExternalSession[], archived: boolean, searching = false) {
    const local = this.sessions().filter(task => this.eligible(task) || searching && this.readOnlyHistory(task));
    const threadKey = (task: Pick<SessionRecord, "agentName" | "remoteSessionId">) => JSON.stringify([task.agentName, task.remoteSessionId]);
    const remote = new Map(rows.map(row => [threadKey(row), row]));
    // Local tasks retain their own title, project, and archive state. A Codex
    // rename should still find that task when searching by its other title.
    const all: SessionRecord[] = [];
    const known = new Set(rows.length ? this.stores.flatMap(store => store.listReplacedResetThreads().map(threadKey)) : []);
    for (const task of local) {
      if (task.remoteSessionId) known.add(threadKey(task));
      if (remote.get(threadKey(task))?.subagent) continue;
      if ((task.status === "closed") !== archived) continue;
      const activity = searching ? remote.get(threadKey(task))?.updatedAt : undefined;
      all.push(activity && activity > task.updatedAt ? { ...task, updatedAt: activity } : task);
    }
    // A reset can move an adopted task to a new thread while its original
    // thread is still present in the catalogue under the same Workspace ID.
    const adopted = new Set(local.filter(task => task.localSessionId.startsWith("app_")).map(task => task.localSessionId));
    for (const [key, row] of remote) if (!row.subagent && !known.has(key) && !adopted.has(row.localSessionId)) all.push(row);
    if (rows.length) all.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.createdAt.localeCompare(a.createdAt));
    return { all, alias: (task: SessionRecord) => remote.get(threadKey(task)) };
  }
  private async list(params: URLSearchParams, owner: string, cancelled: () => boolean, progress?: (data: object) => void) {
    const search = (params.get("q") ?? "").slice(0, 160).trim().toLowerCase();
    const archived = params.get("archived") === "1";
    const prompts = params.get("prompts") === "1", answers = params.get("answers") === "1";
    const searchMessages = Boolean(search && (prompts || answers));
    const palette = params.get("view") === "search";
    const { rows, syncing, failed } = await this.external.list(archived);
    const { all, alias } = this.mergeTasks(rows, archived, Boolean(search) || palette);
    const project = params.get("project");
    const now = Date.now(), days = Number(params.get("days"));
    let since: number | undefined;
    if ((search || palette) && [1, 3, 7, 30].includes(days)) {
      const first = new Date(now);
      first.setDate(first.getDate() - days + 1);
      since = first.setHours(0, 0, 0, 0);
    }
    const candidates = (search || palette) && archived ? [] : all.filter(task =>
      (project === null || this.project(task).id === project) && (since === undefined || Date.parse(task.updatedAt) >= since));
    type SearchMatch = WorkspaceMessageMatch & { subagents?: string[]; parentTurn?: string };
    const messages = new Map<string, SearchMatch[]>();
    const metadata = new Set<string>();
    if (search) for (const task of candidates) {
      const alternate = alias(task);
      const names = [displayTaskTitle(task) || "未命名任务", this.project(task).name, alternate && displayTaskTitle(alternate)];
      if (names.some(value => value?.toLowerCase().includes(search))) metadata.add(task.localSessionId);
      if (prompts && searchableConversation(task, now) && isExternal(task) && !this.searchIndex) {
        const prompt = this.external.latestPrompt(task);
        const match = prompt && matchWorkspaceMessage(prompt, search, "prompt");
        if (match) messages.set(task.localSessionId, [match]);
      }
    }
    const matching = () => !search ? candidates : candidates.filter(task =>
      metadata.has(task.localSessionId) || messages.has(task.localSessionId));
    const status = () => search || palette ? { ...(searchMessages ? this.searchIndex?.status : undefined), syncing: syncing || undefined,
      unavailableAgents: failed.length ? failed : undefined } : {};
    const results = (task: SessionRecord) => {
      const hits = messages.get(task.localSessionId);
      return { match: hits?.[0], matches: hits && hits.length > 1 ? hits : undefined };
    };
    const searchRow = (task: SessionRecord) => ({ ...this.describe(task), ...results(task) });
    const palettePage = (matches: SessionRecord[]) => {
      const limit = 50, offset = Math.max(0, Number.parseInt(params.get("offset") ?? "", 10) || 0);
      const items: ReturnType<typeof searchRow>[] = [];
      let index = 0;
      for (const task of matches) {
        const hits = messages.get(task.localSessionId) ?? [undefined];
        for (const match of hits) {
          if (index++ < offset) continue;
          if (items.length === limit) return { items, more: true, ...status() };
          items.push({ ...this.describe(task), match, matches: undefined });
        }
      }
      return { items, more: false, ...status() };
    };
    const groupPage = (matches: SessionRecord[], inline: boolean) => {
      const groups = new Map<string, ReturnType<WorkspaceSessions["project"]> & { count: number; items?: ReturnType<typeof searchRow>[] }>();
      const cursor = params.get("after");
      let remaining = cursor ? 0 : 30;
      for (const task of matches) {
        const project = this.project(task);
        let group = groups.get(project.id);
        if (!group) {
          group = { ...project, count: 0, items: inline && remaining > 0 ? [] : undefined };
          remaining = project.id === cursor ? 30 : remaining - 1;
          groups.set(project.id, group);
        }
        group.count++;
        if (group.items && group.count <= TASK_PAGE_SIZE) group.items.push(searchRow(task));
      }
      const values = [...groups.values()];
      const index = cursor === null ? 0 : values.findIndex(group => group.id === cursor) + 1;
      return { groups: values.slice(index, index + 30), more: values.length > index + 30,
        taskCount: search ? matches.length : undefined, ...status() };
    };
    if (searchMessages) {
      let nextUpdate = 0;
      const update = () => {
        if (!progress || cancelled() || performance.now() < nextUpdate) return;
        const rows = matching();
        if (!rows.length) return;
        progress(palette ? palettePage(rows) : groupPage(rows, true));
        nextUpdate = performance.now() + 120;
      };
      update();
      const include = (row: string) => row === "answer" ? answers : prompts;
      const active = candidates.filter(task => searchableConversation(task, now));
      const children = new Map<string,{ root: SessionRecord; path: string[]; first: ExternalSession }>();
      if (this.searchIndex) {
        const parents = new Map(active.filter(task => task.remoteSessionId)
          .map(task => [JSON.stringify([task.agentName, task.remoteSessionId]), task]));
        for (const child of rows) {
          if (!child.subagent || !searchableConversation(child, now)) continue;
          let first = child;
          const path: string[] = [];
          while (first.subagent && !path.includes(first.localSessionId)) {
            path.unshift(first.localSessionId);
            const parentId = first.subagent.parentThreadId;
            const root = parents.get(JSON.stringify([child.agentName, parentId]));
            if (root) {
              children.set(child.localSessionId, { root, path, first });
              active.push(child);
              break;
            }
            const parent = this.external.getByRemoteId(child.agentName, parentId);
            if (!parent) break;
            first = parent;
          }
        }
      }
      const receive = (id: string, match: SearchMatch) => {
        if (!include(match.row)) return;
        const child = children.get(id);
        if (child) {
          id = child.root.localSessionId;
          match = { ...match, subagents: child.path, parentTurn: isExternal(child.root) ? undefined
            : this.backend(child.root).store.workspaceTurnAt(id, Date.parse(child.first.createdAt) + 999) };
        }
        let hits = messages.get(id);
        if (!hits) messages.set(id, hits = []);
        hits.push(match);
        update();
      };
      await this.searchIndex?.search(active, search, receive, cancelled, include);
      const localTasks = active.filter(task => !isExternal(task) && (!this.searchIndex || isTemporaryWorkspaceTask(task.localSessionId)));
      let index = 0;
      while (index < localTasks.length && !cancelled()) {
        const start = index, store = this.backend(localTasks[index++]!).store;
        while (index < localTasks.length && this.backend(localTasks[index]!).store === store) index++;
        await store.searchWorkspaceMessages(localTasks.slice(start, index), search, receive, cancelled);
      }
    }
    const matches = matching();
    if (palette) return palettePage(matches);
    const queued = new Set(this.stores.flatMap(store => store.listQueuedPromptSessionIds(true)));
    const describeRow = (task: SessionRecord) => ({ ...this.describeTaskRow(task),
      ...results(task),
      ...(isExternal(task) ? {} : this.describeReply(task, this.head(task), owner)),
      hasQueuedPrompts: queued.has(task.localSessionId) });
    const cursor = params.get("after");
    if (project !== null) {
      const index = cursor ? matches.findIndex((task) => task.localSessionId === cursor) + 1 : 0;
      const pageSize = cursor || search ? TASK_PAGE_SIZE : INITIAL_TASK_PAGE_SIZE;
      const end = index + pageSize;
      const page = matches.slice(index, end);
      await this.external.loadLatestPrompts(page.filter(isExternal));
      return { items: page.map(describeRow), more: matches.length > end };
    }
    // The merged catalogue is already newest first, with creation time breaking ties.
    const cutoff = new Date(Date.now() - RECENT_TASK_WINDOW_MS).toISOString();
    const recentTasks = search || archived ? [] : all.filter(task => task.updatedAt >= cutoff || isExecuting(task));
    const visible = params.get("recent") === "all" ? recentTasks
      : recentTasks.filter((task, index) => index < INITIAL_RECENT_TASK_COUNT || isExecuting(task));
    return { ...groupPage(matches, Boolean(search)), recent: visible.map(describeRow),
      ...(syncing ? { syncing } : {}), ...(failed.length ? { unavailableAgents: failed } : {}),
      recentMore: visible.length < recentTasks.length };
  }
  private head(task: SessionRecord): string | undefined {
    return this.backend(task).store.workspaceTurnHead(task);
  }

  private describeReply(task: SessionRecord, head: string | undefined, owner: string) {
    const store = this.backend(task).store;
    return { latestReply: store.workspaceLatestReply(task.localSessionId, head),
      readReplyAt: store.workspaceReadReplyAt(task.localSessionId, owner) };
  }
  private conversationMetrics(task: SessionRecord, head: string | undefined): ConversationMetrics {
    const session = task.localSessionId;
    const now = Date.now(), cached = this.metricsCache.get(session);
    if (cached && cached.head === head && cached.remoteSessionId === task.remoteSessionId && cached.expires > now) {
      return cached.value;
    }
    const { storageBytes, ...conversation } = this.backend(task).store.refreshTaskMetrics(task, head,
      isTemporaryWorkspaceTask(session) ? undefined : this.options.sessionStorageBytes?.(task));
    const value = { ...conversation, storageSize: storageBytes === undefined ? undefined : formatStorageSize(storageBytes) };
    this.metricsCache.delete(session);
    if (this.metricsCache.size >= 64) this.metricsCache.delete(this.metricsCache.keys().next().value!);
    this.metricsCache.set(session, { head, remoteSessionId: task.remoteSessionId, expires: now + 5_000, value });
    return value;
  }
  private requireBranchTurn(task: SessionRecord, turn: string, includeRemoved = false): string | undefined {
    const head = this.head(task), store = this.backend(task).store;
    if (turn === head || !store.workspaceTurnPage(task.localSessionId, head, turn, 1).beforeMissing
      || includeRemoved && store.workspaceRemovedTurns(task.localSessionId, head).some(group => group.ids.includes(turn))) return head;
    throw new RequestError(404, "当前对话分支中没有该轮次。");
  }
  private describeTaskRow(task: SessionRecord, row = this.describe(task)) {
    if (isExternal(task)) return { ...row, promptPreview: workspacePromptPreview(this.external.latestPrompt(task)), taskNotification: false };
    const store = this.backend(task).store;
    const executing = activeTaskStatuses.has(row.status);
    let head = executing ? task.lastTurnId : undefined;
    let summary = head ? store.getTurnPromptSummary(head) : undefined;
    if (!summary?.status || !activeTaskStatuses.has(summary.status)) {
      head = this.head(task);
      summary = head ? store.getTurnPromptSummary(head) : undefined;
    }
    const liveStatus = executing && summary?.status && activeTaskStatuses.has(summary.status) ? summary.status : undefined;
    const subtitleTurn = executing && !liveStatus && !summary?.taskNotification ? undefined : summary;
    return { ...row, status: liveStatus ?? row.status,
      ...this.describeTaskPrompt(task, head, subtitleTurn) };
  }
  private describeTaskPrompt(task: SessionRecord, head: string | undefined, turn?: { prompt?: string; taskNotification?: boolean }) {
    const taskNotification = Boolean(turn?.taskNotification);
    const prompt = taskNotification ? this.backend(task).store.workspacePromptBeforeNotifications(task.localSessionId, head) : turn?.prompt;
    const imported = prompt?.includes("&") && head && this.backend(task).store.hasWorkspaceImportedTurn(task.localSessionId, head);
    return { promptPreview: workspacePromptPreview(imported && prompt ? decodeMarkdownTextEntities(prompt) : prompt), taskNotification };
  }
  private async externalPage(task: ExternalSession, before?: string, anchor?: string, abandoned?: () => boolean) {
    const page = await this.external.history(task, before, anchor, abandoned).catch(error => {
      this.options.logger.warn({ error, agentName: task.agentName }, "Failed to read external Workspace history.");
      throw new RequestError(502, "暂时无法从 App Server 读取对话，请重试。");
    });
    if (!page) throw new RequestError(409, "历史分页已过期，请重新加载对话。");
    return page;
  }
  private async externalHistory(task: ExternalSession, origin: string, owner: string, before?: string, anchor?: string, abandoned?: () => boolean) {
    const history = await this.externalTurns(task, before, anchor, abandoned);
    const project = this.project(task);
    const suggestion = !before && history.head && history.headStatus === "completed"
      ? this.suggestionContext(task.localSessionId, history.head, owner) : undefined;
    return {
      task: { ...this.describeTaskRow(task), workspace: project.root && this.viewer.createWorkspaceUrl(project.root, origin),
        directories: [], directoryPanel: this.describeDirectoryPanel(task.localSessionId), queuedPrompts: [] },
      ...history,
      draftSuggestion: suggestion?.text, draftSuggestionReceipt: suggestion?.receipt,
    };
  }
  private async externalTurns(task: ExternalSession, before?: string, anchor?: string, abandoned?: () => boolean) {
    const page = await this.externalPage(task, before, anchor, abandoned);
    const head = page.turns[0];
    return {
      head: head?.turnId, headStatus: head?.status, plan: head?.plan ?? [], more: page.more,
      turns: await Promise.all(page.turns.reverse().map(async state => {
        const answer = state.finalResponse || state.assistantText;
        const { activities, reasoning } = recordedWorkspaceTimeline(state);
        const changes = workspaceFileSummary(state, task.cwd);
        return {
          id: state.turnId, status: state.status, startedAt: state.startedAt || undefined,
          completedAt: state.completedAt, durationMs: state.durationMs, prompt: state.prompt && decodeMarkdownTextEntities(state.prompt),
          promptImages: this.attachments(task, state.promptImagePaths),
          answer: answer ? this.render(task, answer) : undefined, final: Boolean(state.finalResponse),
          answerExport: Boolean(state.finalResponse), workspaceOnly: true, error: state.error,
          timeline: this.renderTimeline(task, workspaceTimeline(activities, reasoning, answer, false,
            await this.external.childrenFor(task, activities, true), state.startedAt, state.completedAt), task.localSessionId, false),
          hasDetails: Boolean(changes.length), fileChangeCount: changes.length || undefined,
        };
      })),
    };
  }
  private describeForkSource(task: SessionRecord) {
    const store = this.backend(task).store;
    const fork = store.getForkHistorySource(task.localSessionId);
    if (!fork) return;
    const source = fork.sourceLocalSessionId ? store.getSession(fork.sourceLocalSessionId)
      : fork.sourceRemoteSessionId ? store.findSessionByRemoteSessionId(fork.sourceRemoteSessionId, undefined, task.agentName)
        ?? this.external.getByRemoteId(task.agentName, fork.sourceRemoteSessionId) : undefined;
    if (source && source.localSessionId !== task.localSessionId && source.agentName === task.agentName && this.eligible(source)) {
      return { turn: fork.sourceTurnId, task: source.localSessionId, title: source.title?.trim().slice(0, 200) || source.localSessionId };
    }
    return { turn: fork.sourceTurnId, title: fork.sourceLocalSessionId ?? fork.sourceRemoteSessionId ?? "原会话" };
  }
  private async localHistorySource(task: SessionRecord, before?: string) {
    const store = this.backend(task).store;
    if (await this.external.repairHistory(store, task)) this.metricsCache.delete(task.localSessionId);
    task = store.getSession(task.localSessionId) ?? task;
    const head = this.head(task);
    if (before && task.localSessionId.startsWith("app_")
      && store.workspaceTurnPage(task.localSessionId, head, before, 1).beforeMissing) {
      await this.external.bridgeHistory(store, task, before);
    }
    if (before && this.external.hasMoreHistory(store, task, before)) {
      this.requireBranchTurn(task, before);
      await this.external.importPage(store, task, before);
    }
    return { store, task, head };
  }
  private async promptPage(task: SessionRecord, before: string | undefined, cancelled: () => boolean, fullAnswers = false) {
    if (isExternal(task)) {
      const { turns, more } = await this.externalPage(task, before, undefined, cancelled);
      return { more, turns: turns.map(turn => ({
        id: turn.turnId, startedAt: turn.startedAt, status: turn.status, completedAt: workspaceTurnTiming(turn).completedAt,
        answer: fullAnswers ? (turn.status === "completed" && !turn.continuedToTurnId ? turn.finalResponse || turn.assistantText : undefined)
          : (turn.finalResponse || turn.assistantText)?.slice(0, 240),
        prompts: [
          { row: "prompt", text: turn.prompt && decodeMarkdownTextEntities(turn.prompt), images: Boolean(turn.promptImagePaths?.length) },
          ...turn.activities.flatMap(item => item.kind === "user"
            ? [{ row: "activity:" + item.id, text: decodeMarkdownTextEntities(item.text), images: Boolean(item.localImagePaths?.length), startedAt: item.startedAt }] : []),
        ],
      })) };
    }
    const { store, head } = await this.localHistorySource(task, before);
    const page = await store.workspacePromptPage(task.localSessionId, head, before, cancelled, fullAnswers);
    if (!page) return;
    if (page.beforeMissing) throw new RequestError(409, "对话分支已有变更，请重新打开目录。");
    const turns = page.turns.map(turn => {
      const imported = turn.owner.startsWith("app_") && store.hasWorkspaceImportedTurn(turn.owner, turn.id);
      const prompt = (row: string, text: string | null, request?: string, images?: number | null, startedAt?: number) => {
        const saved = this.savedPrompt(turn.owner, request);
        const scheduled = !saved && request ? this.scheduledAttachments(turn.owner, request) : undefined;
        return { row, text: displaySubmittedPrompt(text, saved, imported), startedAt,
          images: Boolean(images || saved?.attachments.images.length || scheduled?.images?.length),
          files: Boolean(saved?.attachments.files.length || saved?.quotes?.length || scheduled?.files?.length || scheduled?.quotes?.length) };
      };
      const followups = JSON.parse(turn.followups ?? "[]") as { id: string; text: string; images?: number; startedAt?: number }[];
      return {
        id: turn.id, startedAt: turn.startedAt, status: turn.status, completedAt: workspaceTurnTiming(turn).completedAt,
        answer: turn.answer,
        prompts: [
          prompt("prompt", turn.prompt, turn.request ?? undefined, turn.images),
          ...followups.map(item => {
            const request = item.id.startsWith("steer:workspace:") ? item.id.slice("steer:workspace:".length) : undefined;
            return prompt(request ? "steer:" + request : "activity:" + item.id, item.text, request, item.images, item.startedAt);
          }),
        ],
      };
    });
    return { turns, more: page.more || Boolean(turns.length && this.external.hasMoreHistory(store, task, turns.at(-1)!.id)) };
  }
  private async history(task: SessionRecord, origin: string, owner: string,
    { before, anchor, after, initial }: { before?: string; anchor?: string; after?: string; initial?: boolean },
    abandoned: () => boolean) {
    if (isExternal(task)) return this.externalHistory(task, origin, owner, before, anchor, abandoned);
    const { store, head, task: current } = await this.localHistorySource(task, before);
    task = current;
    if (anchor && !before && head && anchor !== head && task.localSessionId.startsWith("app_")) {
      let tail = head;
      const seen = new Set<string>();
      while (!abandoned() && !seen.has(tail)) {
        seen.add(tail);
        const ids = store.workspaceTurnPage(task.localSessionId, tail, undefined, 20_000).ids;
        if (ids.includes(anchor)) break;
        const last = ids.at(-1);
        if (!last || !this.external.hasMoreHistory(store, task, last)) break;
        await this.external.importPage(store, task, last);
        tail = last;
      }
    }
    const describedTask = this.describe(task, origin);
    const anchored = Boolean(anchor && anchor !== head && !store.workspaceTurnPage(task.localSessionId, head, anchor, 1).beforeMissing);
    const limit = initial ? INITIAL_HISTORY : MAX_HISTORY;
    const page = after ? store.workspaceTurnsAfter(task.localSessionId, head, after, limit)
      : store.workspaceTurnPage(task.localSessionId, anchored ? anchor : head, before, limit);
    if ("cursorMissing" in page ? page.cursorMissing : page.beforeMissing) throw new RequestError(409, "对话分支已有变更，请重新加载历史。");
    const removed = before ? undefined : store.workspaceRemovedTurns(task.localSessionId, head);
    const { turns, consumed } = await this.historyTurns(task, page.ids, head, abandoned);
    if (abandoned()) return undefined;
    const summary = head ? store.getTurnPromptSummary(head) : undefined;
    const suggestion = !before && !after && head && summary?.status === "completed"
      ? this.suggestionContext(task.localSessionId, head, owner) : undefined;
    return { task: { ...describedTask, ...this.describeTaskPrompt(task, head, summary),
      ...this.describeReply(task, head, owner), forkSource: this.describeForkSource(task),
      scheduleSummary: store.schedules.workspaceSummary(task.localSessionId, owner),
      metrics: this.conversationMetrics(task, head) }, head, headStatus: summary?.status,
      draftSuggestion: suggestion?.text, draftSuggestionReceipt: suggestion?.receipt,
      execution: this.activeExecution(task, head, summary?.status),
      plan: head ? store.workspaceTurnPlan(head) : [],
      turns: after ? turns : turns.reverse(), more: page.more || consumed < page.ids.length
        || Boolean(!after && page.ids.length && this.external.hasMoreHistory(store, task, page.ids.at(-1)!)), anchored,
      removedHistory: removed?.map(({ revision, anchor, ids }) => ({ revision, anchor, count: ids.length })) };
  }
  private async historyTurns(task: SessionRecord, ids: string[], head?: string, abandoned?: () => boolean) {
    const turns: NonNullable<Awaited<ReturnType<WorkspaceSessions["turn"]>>>[] = [];
    let bytes = 0, consumed = 0;
    for (const turnId of ids) {
      if (abandoned?.()) break;
      const turn = await this.turn(task, turnId, turnId === head, true);
      if (turn) {
        const cost = Buffer.byteLength(JSON.stringify(turn));
        if (turns.length && bytes + cost > HISTORY_BYTES) break;
        turns.push(turn); bytes += cost;
      }
      consumed++;
    }
    return { turns, consumed };
  }
  private activeExecution(task: SessionRecord, turnId: string | undefined, status: string | undefined) {
    if (!turnId || !status || !activeTaskStatuses.has(status) || task.status === "closed") return undefined;
    const store = this.backend(task).store;
    const snapshot = store.workspaceTurnExecution(turnId);
    const submission = store.provenance.forTurn(turnId, task.localSessionId);
    const tokens = snapshot ? turnUsageFields(snapshot).tokens : [];
    return {
      startedAt: toolTimestamp(snapshot?.startedAt) ?? toolTimestamp(submission?.submittedAt),
      model: submission?.settings.model ?? snapshot?.model ?? undefined,
      thinking: submission?.settings.reasoningEffort ?? snapshot?.thinking ?? undefined,
      outputTokensPerSecond: snapshot?.outputTokensPerSecond ?? undefined,
      tokenUsage: tokens.length ? tokens.map(({ text }) => text).join(" · ") : undefined,
    };
  }
  private async recordedTurn(task: SessionRecord, turnId: string, journalId?: string | null, continuedToTurnId?: string | null) {
    const journal = this.backend(task).store.previews;
    journalId ??= turnId;
    if (!journal.has(journalId)) return undefined;
    try {
      const saved = await journal.loadAsync(journalId, false, continuedToTurnId ? turnId : undefined);
      return saved?.turnId === turnId ? saved : undefined;
    }
    catch (error) {
      this.options.logger.warn({ error, turnId: journalId }, "Failed to read the Workspace turn journal.");
      return undefined;
    }
  }
  private async turn(task: SessionRecord, turnId: string, current = false, hydrate = false) {
    const row = this.backend(task).store.workspaceTurnText(turnId);
    if (!row) return undefined;
    let recorded = await this.recordedTurn(task, turnId, row.journalId, row.continuedToTurnId);
    if (!isTemporaryWorkspaceTask(task.localSessionId) && !recorded && hydrate && row.detail === "summary") {
      try {
        const history = await this.options.loadTurnDetails?.(turnId);
        if (history?.historyDetail === "full") recorded = history;
      } catch (error) {
        this.options.logger.warn({ error, turnId }, "Failed to load the Workspace turn history.");
      }
    }
    const originalPrompt = this.savedPrompt(row.ownerTask, row.promptRequestId ?? undefined);
    const imported = row.ownerTask.startsWith("app_") && this.backend(task).store.hasWorkspaceImportedTurn(row.ownerTask, turnId);
    const scheduled = this.scheduledAttachments(row.ownerTask, row.promptRequestId ?? undefined);
    const { activities, reasoning } = recorded ? recordedWorkspaceTimeline(recorded) : {
      activities: JSON.parse(row.activities) as WorkspaceActivity[], reasoning: JSON.parse(row.reasoning) as WorkspaceReasoning[],
    };
    const finalAnswer = row.answer || recorded?.finalResponse;
    const answer = finalAnswer || recorded?.assistantText || row.live;
    const changes = recorded && workspaceFileSummary(recorded, recorded.projectCwd ?? task.cwd);
    const changeCount = changes?.length ?? row.changeCount;
    const changeSummary = changes ? JSON.stringify(changes) : row.changeSummary;
    const { startedAt, terminal, completedAt, durationMs } = workspaceTurnTiming(row);
    const editable = !row.taskNotification && (terminal || (current && activeTaskStatuses.has(row.status)));
    const usage = terminal ? turnUsageFields(row) : undefined;
    const workspaceOnly = isWorkspaceContextKey(this.backend(task).store.getTurnContextKey(turnId));
    const queueState = current && !terminal ? recorded ?? (activities.some(item => item.id.startsWith("model-queue:"))
      ? this.backend(task).store.getTurnSnapshot(turnId) as TurnViewState | undefined : undefined) : undefined;
    return { id: turnId, status: row.status, startedAt, completedAt, durationMs,
      modelQueue: queueState && liveModelQueueActivity(queueState),
      approval: current && row.status === "waiting_for_approval"
        ? (this.backend(task).store.getTurnSnapshot(turnId) as TurnViewState | undefined)?.approval : undefined,
      editText: editable && !scheduled
        ? editablePromptText(originalPrompt?.text ?? row.prompt, Boolean(row.promptImages)) : undefined,
      prompt: displaySubmittedPrompt(row.prompt, originalPrompt, imported)?.slice(0, 24_000),
      taskNotification: row.taskNotification ? true : undefined,
      usage: usage && (usage.tokens.length || usage.activity.length) ? [...usage.tokens, ...usage.activity] : undefined,
      promptRequestId: row.promptRequestId ?? undefined,
      promptQuotes: originalPrompt?.quotes ?? scheduled?.quotes,
      promptSkills: originalPrompt?.skills ?? scheduled?.skills,
      promptFiles: this.attachmentLinks(row.ownerTask, row.promptRequestId ?? undefined),
      promptImages: this.attachments(task, originalPrompt?.attachments.images.length ? originalPrompt.attachments.images
        : row.promptImages ? JSON.parse(row.promptImages) : undefined),
      answer: answer ? this.render(task, answer) : undefined, final: Boolean(answer && (finalAnswer || row.status === "completed")),
      answerExport: Boolean(finalAnswer), previewUrl: finalAnswer && !isTemporaryWorkspaceTask(task.localSessionId) ? this.viewer.createTurnPreviewUrl(turnId) : undefined,
      timeline: this.renderTimeline(task, workspaceTimeline(activities, reasoning, answer, current && activeTaskStatuses.has(row.status),
        await this.external.childrenFor(task, activities, hydrate), startedAt, completedAt),
        row.ownerTask, editable, imported),
      hasDetails: changeCount > 0, fileChangeCount: changeCount || undefined,
      detailRevision: changeSummary && changeCount ? hash(changeSummary) : undefined,
      compact: recorded ? Boolean(recorded.activitiesTruncated) : Boolean(row.compact),
      error: row.error || row.notice ? displayRuntimeError(row.error || row.notice!) : undefined, summary: !recorded && row.detail === "summary",
      workspaceOnly: workspaceOnly || undefined,
      delivered: row.status === "completed" && finalAnswer && !workspaceOnly
        ? Boolean(this.backend(task).store.getTurnDelivery(turnId)?.finalDelivered) : undefined,
    };
  }
  private renderTimeline(task: SessionRecord, timeline: ReturnType<typeof workspaceTimeline>, ownerTask: string, editable: boolean,
    imported = isExternal(task)) {
    return timeline.map((item) => {
      if (item.kind === "execution" || item.kind === "subagent") return item;
      if (item.kind === "reasoning") return { id: item.id, kind: item.kind, title: item.title,
        detail: item.detail ? this.render(task, item.detail, true) : undefined };
      const requestId = !isExternal(task) && item.kind === "user" && item.id.startsWith("steer:workspace:") ? item.id.slice("steer:workspace:".length) : undefined;
      const original = this.savedPrompt(ownerTask, requestId);
      const storedImages = original?.attachments.images;
      const images = item.kind === "user" ? this.attachments(task, storedImages?.length ? storedImages : item.images) : undefined;
      const rich = item.text && item.kind === "assistant" ? this.render(task, item.text, true) : undefined;
      return { id: item.id, kind: item.kind, text: rich ? undefined : displaySubmittedPrompt(item.text, original, imported && item.kind === "user"), images, rich, requestId,
        editText: item.kind === "user" && editable
          ? editablePromptText(original?.text ?? item.text, Boolean(images?.length)) : undefined,
        startedAt: item.kind === "user" ? toolTimestamp(item.startedAt) : undefined,
        files: this.attachmentLinks(ownerTask, requestId),
        quotes: original?.quotes, skills: original?.skills };
    });
  }
  private async toolPage(task: SessionRecord, state: TurnViewState, toolId: string, offset: number, revision?: string, patch?: string) {
    const journal = this.backend(task).store.previews;
    const read = (snapshot: TurnViewState) => journal.toolTextPage(snapshot.previewTurnId ?? snapshot.turnId, toolId,
      patch ? 0 : offset, patch ? 0 : MAX_EXECUTION_CHARS);
    let page = isExternal(task) ? undefined : await read(state);
    if (!isTemporaryWorkspaceTask(task.localSessionId) && !page && state.historyDetail === "summary" && this.options.loadTurnDetails && !journal.has(state.previewTurnId ?? state.turnId)) {
      state = await this.options.loadTurnDetails(state.turnId) ?? state;
      page = await read(state);
    }
    if (page && "busy" in page) throw new RequestError(429, "正在读取其他工具记录，请稍后重试。");
    const activity = state.activities?.find((item) => item.kind === "tool" && item.id === toolId);
    const tool = activity?.kind === "tool" ? activity.tool : undefined;
    const files = page?.files ?? tool?.files;
    if (patch) {
      const file = files?.slice(0, MAX_TOOL_FILE_ENTRIES).find((file) => file.patch && toolPatchId(file) === patch);
      if (!file?.patch) throw new RequestError(404, "此工具的文件补丁已不可用。");
      return { kind: "recorded-diff", patch: file.patch, path: file.moveTo || file.path, originalPath: file.path,
        additions: file.additions, deletions: file.deletions, truncated: file.patchTruncated };
    }
    const cwd = state.projectCwd ?? task.cwd;
    const fileDetails = offset === 0 && files?.length ? this.toolFiles(task, cwd, files) : {};
    if (page) {
      if (revision && revision !== page.revision) throw new RequestError(409, "工具日志已更新，请从开头重新读取。");
      const { toolKind, toolStatus, imagePath, files: _files, ...text } = page;
      const images = offset === 0 ? this.toolImages(task, cwd, {
        kind: toolKind, status: toolStatus, imagePath: imagePath ?? tool?.imagePath,
        command: page.remaining.includes("command") ? undefined : page.command,
      }) : {};
      return { ...formatWorkspaceToolPage(text, offset, toolKind), ...fileDetails, ...images, partial: false };
    }
    if (!tool) {
      throw new RequestError(404, state.historyDetailError ?? "未保存该工具的执行记录。");
    }
    const command = tool.command ?? "", output = state.fullToolOutputs?.[toolId] ?? tool.output ?? "";
    const error = state.fullToolErrors?.[toolId] ?? tool.error ?? "";
    const outputIsError = Boolean(output && error === output);
    const fields = { command, output, error: outputIsError ? "" : error };
    const end = offset + MAX_EXECUTION_CHARS, remaining = toolTextFields.filter((name) => fields[name].length > end);
    const partial = Boolean(state.previewJournal || state.historyDetail === "summary");
    const pageText = { command: fields.command.slice(offset, end), output: fields.output.slice(offset, end), error: fields.error.slice(offset, end),
      remaining, next: remaining.length ? end : undefined, outputIsError: outputIsError || undefined };
    const images = offset === 0 ? this.toolImages(task, cwd, tool) : {};
    return { ...formatWorkspaceToolPage(pageText, offset, tool.kind), ...fileDetails, ...images, partial, reason: partial ? state.historyDetailError : undefined };
  }
  private toolImages(task: SessionRecord, cwd: string, tool:
    Partial<Pick<ToolState, "kind" | "status" | "imagePath" | "command">>) {
    const images = workspaceToolImagePaths(tool).map(recorded => this.toolImage(task, cwd, recorded));
    if (tool.kind !== "command" && images.length) return { image: images[0] };
    return images.length ? { images } : {};
  }
  private toolImage(task: SessionRecord, cwd: string, recorded: string) {
    const file = path.resolve(cwd, recorded);
    const url = this.imageUrl(file, task);
    return { path: file, src: url ? url.pathname + url.search + url.hash : undefined };
  }
  private toolFiles(task: SessionRecord, cwd: string, files: NonNullable<ToolState["files"]>) {
    const primary = this.project(task).root;
    const roots = [...(primary ? [{ root: primary, source: undefined }] : []),
      ...Object.entries(this.readDirectoryPanel(task.localSessionId).roots).map(([source, root]) => ({ root, source }))];
    roots.sort((a, b) => b.root.length - a.root.length);
    const entries = files.slice(0, MAX_TOOL_FILE_ENTRIES).map(({ path: recordedPath, moveTo, additions, deletions, patch, patchTruncated }) => {
      const target = path.resolve(cwd, moveTo || recordedPath);
      const patchId = patch ? toolPatchId({ path: recordedPath, moveTo }) : undefined;
      const name = (primary && this.relativeWorkspaceEntry(primary, target)) || target;
      for (const { root, source } of roots) {
        const entry = this.projectFileEntry(root, target);
        if (entry) {
          const original = moveTo ? this.projectFileEntry(root, path.resolve(cwd, recordedPath)) : undefined;
          return { name, entry, source, original, additions, deletions, patch, patchPath: patch ? target : undefined, patchOriginalPath: patch ? recordedPath : undefined, patchTruncated, patchId };
        }
      }
      return { name, additions, deletions, patch, patchPath: patch ? target : undefined, patchOriginalPath: patch ? recordedPath : undefined, patchTruncated, patchId };
    });
    return { files: entries, filesTruncated: files.length > entries.length || undefined };
  }
  private fileEntry(task: SessionRecord, file: string): string | undefined {
    const { root } = this.project(task);
    if (root && (path.relative(root, file) === "" || this.relativeWorkspaceEntry(root, file))) {
      return this.projectFileEntry(root, file);
    }
    return imageEntry.safeParse(file).success ? file : undefined;
  }
  private projectFileEntry(root: string, file: string): string | undefined {
    const entry = this.relativeWorkspaceEntry(root, file);
    if (!entry) return;
    try { resolveWorkspacePath(root, entry, true); return entry; } catch { return; }
  }
  private relativeWorkspaceEntry(root: string, file: string): string | undefined {
    const relative = path.relative(root, file);
    if (!relative || path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) return;
    return relative.split(path.sep).join("/");
  }
  private imageLocation(entry: string, task?: SessionRecord) {
    if (path.isAbsolute(entry)) {
      const root = path.parse(entry).root;
      return { root, relative: path.relative(root, entry).split(path.sep).join("/") };
    }
    return { root: task ? path.resolve(task.cwd) : this.options.inboundImageDirectory, relative: entry };
  }
  private imageProof(root: string, entry: string, task?: SessionRecord): string {
    return createHmac("sha256", this.imageSecret).update(JSON.stringify([root, entry, task?.localSessionId])).digest("base64url");
  }
  private imageUrl(file: string, task?: SessionRecord, origin = this.base.origin): URL | undefined {
    if (!path.isAbsolute(file)) return;
    const base = task ? path.resolve(task.cwd) : this.options.inboundImageDirectory;
    const entry = this.relativeWorkspaceEntry(base, file) ?? file;
    if (!imageEntry.safeParse(entry).success || (process.platform === "win32" && /^[\\/]{2}/u.test(entry))) return;
    // Outside the task or upload directory, sign the exact local file, never its containing directory.
    const { root, relative } = this.imageLocation(entry, task);
    const url = new URL(this.base.pathname + "/image", origin);
    url.searchParams.set("entry", entry);
    if (task) url.searchParams.set("task", task.localSessionId);
    url.searchParams.set("proof", this.imageProof(root, relative, task));
    if (/\.png$/iu.test(file)) {
      const size = this.pngDisplaySize(root, relative);
      if (size) url.hash = `size=${size.join("x")}`;
    }
    return url;
  }
  private attachments(task: SessionRecord, paths: unknown): (string | null)[] | undefined {
    if (!Array.isArray(paths) || !paths.length) return;
    return promptImagePaths(paths).map((file) => {
      const cached = this.relativeWorkspaceEntry(this.options.inboundImageDirectory, file);
      const url = this.imageUrl(file, cached ? undefined : task);
      return url ? url.pathname + url.search + url.hash : null;
    });
  }
  private pngDisplaySize(root: string, entry: string) {
    let key = root + "\0" + entry;
    const inbound = root === this.options.inboundImageDirectory;
    if (inbound && this.attachmentSizes.has(key)) return this.attachmentSizes.get(key);
    let size: [number, number] | null = null;
    try {
      const file = resolveWorkspacePath(root, entry);
      const stat = statSync(file);
      if (!stat.isFile()) return;
      if (!inbound) {
        key += `\0${stat.mtimeMs}:${stat.size}`;
        if (this.attachmentSizes.has(key)) return this.attachmentSizes.get(key);
      }
      const fd = openSync(file, "r");
      try {
        const bytes = Buffer.alloc(Math.min(WORKSPACE_PNG_HEADER_BYTES, stat.size));
        const length = readSync(fd, bytes, 0, bytes.length, 0);
        size = workspacePngDisplaySize(new DataView(bytes.buffer, bytes.byteOffset, length)) ?? null;
      } finally { closeSync(fd); }
    } catch { return; }
    if (this.attachmentSizes.size >= 256) this.attachmentSizes.delete(this.attachmentSizes.keys().next().value!);
    this.attachmentSizes.set(key, size);
    return size;
  }
  private savedPrompt(task: string, request?: string) {
    if (!request) return;
    const record = this.backend(task).store.getTaskMetadata(task, workspacePromptKind, request);
    if (record) return savedWorkspacePrompt.parse(JSON.parse(record));
  }
  private attachmentEntries(task: string, request: string) {
    const saved = this.backend(task).store.getTaskMetadata(task, attachmentKind, request);
    if (saved) return z.array(attachmentEntry).parse(JSON.parse(saved));
    const files = this.scheduledAttachments(task, request)?.files;
    if (files?.length) return this.promptFileEntries(files);
  }
  private skillsForRequest(task: string, request?: string) {
    return this.savedPrompt(task, request)?.skills ?? this.scheduledAttachments(task, request)?.skills;
  }
  private quotesForRequest(task: string, request?: string) {
    return this.savedPrompt(task, request)?.quotes ?? this.scheduledAttachments(task, request)?.quotes;
  }
  private scheduledAttachments(task: string, request?: string) {
    if (!request) return;
    const run = this.backend(task).store.schedules.getRun(`schedule_run_${request}`);
    const job = run && this.backend(task).store.schedules.get(run.jobId);
    if (job?.localSessionId === task) return job.attachments;
  }
  private attachmentLinks(task: string, request?: string) {
    if (!request) return;
    return this.attachmentEntries(task, request)?.map(({ name }, index) => {
      const url = new URL(this.base); url.pathname += "/attachment";
      url.search = new URLSearchParams({ task, request, index: String(index) }).toString();
      return { name, url: url.pathname + url.search };
    });
  }
  private serveAttachment(http: IncomingMessage, response: ServerResponse, params: URLSearchParams) {
    const task = this.task(parse(id, params.get("task")));
    const request = parse(key, params.get("request"));
    const index = parse(z.string().regex(/^(?:0|[1-9]\d{0,9})$/u), params.get("index"));
    const attachment = this.attachmentEntries(task.localSessionId, request)?.[Number(index)];
    if (!attachment) throw new RequestError(404, "找不到此附件。");
    this.headers(response);
    try {
      this.viewer.serveWorkspaceAttachment(http, response, this.attachmentRoot(task.localSessionId), attachment, params.get("preview") === "1");
    } catch {
      throw new RequestError(404, "此附件已不可用。");
    }
  }
  private serveImage(request: IncomingMessage, response: ServerResponse, params: URLSearchParams): void {
    const { task: taskId, entry, proof } = parse(imageQuery, Object.fromEntries(params));
    const task = taskId ? this.backend(taskId).store.getSession(taskId) ?? this.external.get(taskId) ?? this.task(taskId) : undefined;
    const { root, relative } = this.imageLocation(entry, task);
    if (!timingSafeEqual(Buffer.from(proof), Buffer.from(this.imageProof(root, relative, task)))) {
      throw new RequestError(403, "聊天图片链接无效。");
    }
    this.headers(response);
    try { this.viewer.serveWorkspaceChatImage(request, response, root, relative); }
    catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (error instanceof WorkspaceError || code === "ENOENT" || code === "ENOTDIR" || code === "EACCES" || code === "EPERM") {
        throw new RequestError(error instanceof WorkspaceError ? error.status : code === "EACCES" || code === "EPERM" ? 403 : 404, "聊天图片无法读取。");
      }
      throw error;
    }
  }
  private visualizationTarget(task: SessionRecord, entry: string) {
    if (!imageEntry.safeParse(entry).success || !path.isAbsolute(entry) || /^[\\/]{2}/u.test(entry)
      || !/\.html?$/iu.test(entry) || entry.split(/[\\/]/u).includes("..")) return;
    const roots = [task.cwd, ...Object.values(this.readDirectoryPanel(task.localSessionId).roots)];
    for (const root of roots) {
      if (!root || !path.isAbsolute(root)) continue;
      const relative = this.relativeWorkspaceEntry(root, entry);
      if (!relative) continue;
      const proof = createHmac("sha256", this.imageSecret)
        .update(JSON.stringify(["visualize", task.localSessionId, root, entry])).digest("base64url");
      return { root, relative, proof };
    }
  }
  private render(task: SessionRecord, text: string, short = false): MarkdownDocument {
    const cacheKey = hash(`${task.localSessionId}\0${task.cwd}\0${short}\0${text}`), cached = this.rendered.get(cacheKey);
    if (cached && (!cached.fileOrigin || cached.fileOrigin === this.mount.publicOrigin)) return cached.document;
    if (text.length > plainAnswerLimit) return { kind: "markdown", text, plain: true };
    const env = {}, tokens = markdown.parse(text, env);
    const tracked: Array<{ token: (typeof tokens)[number]; source: string; kind: "link" | "image" }> = [];
    const remember = (items: typeof tokens): void => {
      for (const token of items) {
        const kind = token.type === "link_open" ? "link" : token.type === "image" ? "image" : undefined;
        if (kind) tracked.push({ token, kind, source: String(token.attrGet(kind === "link" ? "href" : "src") ?? "") });
        if (token.children) remember(token.children);
      }
    };
    remember(tokens);
    const imagePrefix = this.base.origin + this.base.pathname + "/image?";
    const fileLinks = new Map<string, string>();
    const visit = (items: typeof tokens): void => {
      for (const item of items) {
        if (item.type === "link_open") {
          item.attrSet("rel", "noreferrer noopener"); item.attrSet("target", "_blank");
          const href = item.attrGet("href");
          if (typeof href === "string") {
            const entry = fileLinks.get(href.split("#", 1)[0]!);
            if (entry) {
              const { hash } = new URL(href);
              item.attrSet("data-chat-file", entry);
              item.attrSet("data-tooltip", entry + hash.replace(/^#L(\d+)$/u, ":$1"));
            }
          }
        } else if (item.type === "image") {
          const src = item.attrGet("src");
          if (typeof src === "string" && src.startsWith(imagePrefix)) item.attrSet("src", src.slice(this.base.origin.length));
          else if (typeof src !== "string" || !/^data:image\/(?:gif|png|jpeg|webp);base64,/iu.test(src)) {
            item.type = "text"; item.content = item.content ? `[图片不可用：${item.content}]` : "[图片不可用]";
            continue;
          }
          item.attrSet("loading", "lazy"); item.attrSet("decoding", "async");
        }
        if (item.children) visit(item.children);
      }
    };
    rewriteMarkdownFileLinks(tokens, path.join(task.cwd, "reply.md"), (file) => {
      const entry = this.fileEntry(task, file);
      if (!entry) return;
      const preview = this.viewer.createFileUrl(file);
      if (!preview) return;
      const url = new URL(preview);
      fileLinks.set(url.href, entry);
      return url;
    }, (file) => this.imageUrl(file, task));
    visit(tokens);
    const attributes = (kind: "link" | "image") => Object.fromEntries(tracked.filter(item => item.kind === kind)
      .map(({ token, source }) => [source, token.type === "text" ? null : Object.fromEntries((token.attrs ?? []).map(([name, value]) => [name, String(value)]))]));
    const result: MarkdownDocument = { kind: "markdown", text, short, references: { link: attributes("link"), image: attributes("image") } };
    if (!short) for (const token of tokens) {
      if (token.type !== "visualize") continue;
      const entry = token.content;
      const target = this.visualizationTarget(task, entry);
      if (!target) continue;
      const params = new URLSearchParams({ task: task.localSessionId, entry, proof: target.proof });
      (result.visualizations ??= {})[entry] = this.base.pathname + "/visualization?" + params;
    }
    if (this.rendered.size >= 48) this.rendered.delete(this.rendered.keys().next().value!);
    this.rendered.set(cacheKey, { document: result, fileOrigin: fileLinks.size ? this.mount.publicOrigin : undefined });
    return result;
  }

  private describeSafeRestart() {
    const status = this.options.safeRestartStatus?.();
    if (!status) return null;
    const controls = this.options.safeRestartControls;
    return {
      ...(controls ? { scheduleId: status.scheduleId, pausedCount: this.stores.reduce((n, store) => n + store.listRestartPauses().length, 0) } : {}),
      phase: status.phase,
      reason: status.reason,
      tasks: this.stores.flatMap(store => store.listSafeRestartBlockingTasks().map(({ id, title, status, turnId }) => {
        const running = status === "running";
        const attempt = controls && running && turnId && store.findIncompleteTurnAttemptByTurnId(turnId);
        const noResume = isTemporaryWorkspaceTask(id) || (controls && running && (!attempt || store.schedules.getRun(attempt.attemptId)
          || this.options.isAppServer?.(store.getSession(id)!.agentName) === false));
        return { id, title, ...(running ? { running: true } : {}), ...(controls || running ? { turnId } : {}), ...(noResume ? { noResume: true } : {}) };
      })),
      activeTerminals: status.activity.activeTerminals ?? 0,
      pendingInboundMessages: status.activity.pendingInboundMessages ?? 0,
      remainingSeconds: status.remainingMs === undefined ? undefined : Math.ceil(status.remainingMs / 1000),
    };
  }

  private connect(grant: Grant, page: string, response: ServerResponse, delta: boolean): void {
    const current = this.streams.get(page);
    if (current && current.grant !== grant) throw new RequestError(409, "请重新打开工作台页面。");
    if (!current && this.streams.size >= 32) throw new RequestError(429, "实时连接已达到上限。");
    current?.response.end();
    this.headers(response);
    response.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    response.setHeader("X-Accel-Buffering", "no");
    response.flushHeaders();
    const safeRestart = this.describeSafeRestart();
    const stream: Stream = { grant, response, delta, version: 0, generation: 0, catalogue: this.catalogue,
      deviceAccount: grant.remote ? undefined : this.options.deviceConnection?.loginState.account,
      heartbeat: Date.now(), safeRestart: JSON.stringify(safeRestart) };
    this.streams.set(page, stream);
    this.predictions.reconnect(page,grant.signal,this.predictionScope(grant));
    response.once("close", () => {
      if (this.streams.get(page) !== stream) return;
      this.streams.delete(page);
      this.predictions.disconnected(page);
    });
    // Reconnects always reconcile with an authoritative snapshot; no per-token replay is needed.
    this.event(stream, "sync", { revision: WORKSPACE_REVISION, instance: WORKSPACE_INSTANCE, csrf: grant.csrf, safeRestart,
      softwareUpdate: this.options.updates?.snapshot(),
      predictionSettings:this.suggestionPreferences().prediction,
      suggestionSettings:this.suggestionPreferences(), ...this.workspacePreferences() });
  }
  private scheduleLiveTail(): void {
    if (!this.timer || this.polling || this.liveTailTimer || !this.pendingLiveTasks.size) return;
    this.liveTailTimer = setTimeout(() => {
      this.liveTailTimer = undefined;
      void this.poll(true);
    }, LIVE_TAIL_BATCH_MS);
    this.liveTailTimer.unref();
  }
  private async poll(liveOnly = false): Promise<void> {
    if (this.polling || (!this.streams.size && !this.grants.size)) return;
    const liveTasks = liveOnly ? new Set(this.pendingLiveTasks) : undefined;
    this.pendingLiveTasks.clear();
    clearTimeout(this.liveTailTimer);
    this.liveTailTimer = undefined;
    this.polling = true;
    try {
      const at = Date.now();
      if (at >= this.nextPrune) { this.nextPrune = at + 5_000; this.pruneGrants(); }
      for (const [response, { grant, task, directory, root }] of this.directoryStreams) {
        if (grant.signal.aborted || this.directoryRoot(grant, directory, task) !== root) response.end();
      }
      if (!this.streams.size) return;
      if (at >= this.nextCatalogue) {
        this.nextCatalogue = at + 2_000;
        this.external.refreshOpened();
        const queued = new Set(this.stores.flatMap(store => store.listQueuedPromptSessionIds(true)));
        const tasks = this.sessions().filter(task => this.eligible(task));
        const cutoff = new Date(at - RECENT_TASK_WINDOW_MS).toISOString();
        // A completed reply can be saved after the session row has already changed.
        const replyRevisions = this.stores.map(store => store.workspaceReplyRevision);
        const next = hash(JSON.stringify([replyRevisions, tasks.map(task => {
          const row = this.describe(task);
          const summary = activeTaskStatuses.has(row.status) ? this.describeTaskRow(task, row) : row;
          return { ...summary, hasQueuedPrompts: queued.has(task.localSessionId), recent: task.updatedAt >= cutoff };
        })]));
        if (this.catalogueHash !== next) { this.catalogueHash = next; this.catalogue++; }
      }
      const safeRestart = liveOnly ? undefined : this.describeSafeRestart(), restartKey = JSON.stringify(safeRestart);
      const deviceAccount = this.options.deviceConnection?.loginState.account;
      const tails = new Map<string, { value: object; queue: ReturnType<WorkspaceSessions["describeQueue"]>; queueKey: string } | null>();
      for (const stream of this.streams.values()) {
        const { task: taskId, generation } = stream;
        if (liveTasks && (!taskId || !liveTasks.has(taskId))) continue;
        // The device can finish loading its display profile after login. Keep the avatar off the event stream.
        if (!stream.grant.remote && stream.deviceAccount !== deviceAccount) {
          stream.deviceAccount = deviceAccount;
          this.event(stream, "device-login", {});
        }
        if (restartKey !== undefined && stream.safeRestart !== restartKey) {
          stream.safeRestart = restartKey; this.event(stream, "safe-restart", { status: safeRestart });
        }
        if (stream.catalogue !== this.catalogue) {
          stream.catalogue = this.catalogue; this.event(stream, "tasks", {});
        }
        if (taskId && !stream.external) {
          const owner = stream.grant.owner, tailKey = JSON.stringify([taskId, owner]);
          if (!tails.has(tailKey)) {
            const task = this.backend(taskId).store.getSession(taskId);
            if (task && this.eligible(task)) {
              const head = this.head(task);
              const queue = this.describeQueue(task.localSessionId);
              const queueKey = JSON.stringify(queue.queuedPrompts.map(({ id, revision, hasAttachments, dispatching }) => [id, revision, hasAttachments, dispatching]));
              const turn = head ? await this.turn(task, head, true) : null;
              if (!this.timer) return;
              const value = { task: { ...this.describe(task), ...this.describeTaskPrompt(task, head, turn ?? undefined),
                ...this.describeReply(task, head, owner),
                feishuGroup: this.describeFeishuChat(task) ?? null,
                scheduleSummary: this.backend(task).store.schedules.workspaceSummary(taskId, owner),
                metrics: this.conversationMetrics(task, head),
                directories: listTaskDirectories(this.backend(task).store, task.localSessionId) },
                turn,
                execution: this.activeExecution(task, head, turn?.status),
                plan: head ? this.backend(task).store.workspaceTurnPlan(head) : [],
                parent: head ? this.backend(task).store.getTurnParent(head, task.localSessionId) : undefined };
              tails.set(tailKey, { value, queue, queueKey });
            } else tails.set(tailKey, null);
          }
          if (stream.task !== taskId || stream.generation !== generation || stream.response.writableEnded || stream.grant.signal.aborted) continue;
          const tail = tails.get(tailKey);
          const next = JSON.stringify(tail?.value ?? null), queueChanged = tail?.queueKey !== stream.queue;
          if (next !== stream.tail || queueChanged) {
            const patch = stream.delta && stream.tail && !queueChanged && tail
              ? workspaceTailEdit(stream.tail, next) : undefined;
            const base = stream.tailVersion;
            stream.tail = next;
            stream.queue = tail?.queueKey;
            const value = tail ? (queueChanged ? { ...tail.value, ...tail.queue } : tail.value) : null;
            this.event(stream, "tail", patch ? { taskId, generation, base, patch } : { taskId, generation, value });
            stream.tailVersion = stream.version;
          }
        }
        if (at - stream.heartbeat > 15_000) {
          stream.heartbeat = at;
          this.event(stream, "heartbeat", {});
        }
      }
    } catch (error) { this.options.logger.warn({ error }, "Failed to refresh Workspace events."); }
    finally { this.polling = false; this.scheduleLiveTail(); }
  }
  private event(stream: Stream, kind: string, payload: object): void {
    if (stream.response.writableEnded) return;
    const packet = `id: ${++stream.version}\nevent: ${kind}\ndata: ${JSON.stringify(payload)}\n\n`;
    if (stream.response.writableLength > 256 * 1024) { stream.response.destroy(); return; }
    stream.response.write(packet);
  }
  private async submitPromptEdit(input: z.infer<typeof promptEdit>) {
    const task = this.persistentTask(input.task), store = this.backend(input.task).store;
    const fingerprint = hash(JSON.stringify(["prompt-edit", input]));
    const previous = store.workspaceRequest(input.request);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new RequestError(409, "该请求标识已用于另一项操作。");
      if (previous.status !== "failed") return this.operation(input.request, previous);
    }
    if (task.status === "closed" || task.status === "starting")
      throw new RequestError(409, "任务已归档或正在启动，暂时无法编辑重发。");
    if (this.turnActions.has(input.task)) throw new RequestError(409, "该任务正在修改对话分支。");
    this.turnActions.add(input.task);
    try {
      let saved = previous ? this.savedPrompt(input.task, input.request) : undefined;
      const added = saved ? undefined : input.attachments;
      if (!saved) {
        if (this.requireBranchTurn(task, input.turn) !== input.head) throw new RequestError(409, "任务的对话已变化，请刷新后重新编辑。");
        const row = store.workspaceTurnText(input.turn);
        if (!row || row.taskNotification || !(isTerminalTurnStatus(row.status)
          || (input.turn === input.head && activeTaskStatuses.has(row.status))))
          throw new RequestError(409, "这条消息无法编辑重发。");
        const recorded = input.message ? await this.recordedTurn(task, input.turn, row.journalId, row.continuedToTurnId) : undefined;
        const activity = input.message ? (recorded ? recordedWorkspaceTimeline(recorded).activities
          : JSON.parse(row.activities) as WorkspaceActivity[]).find(item => item.kind === "user" && item.id === input.message) : undefined;
        if (input.message && activity?.kind !== "user") throw new RequestError(404, "找不到该轮次中的用户消息。");
        const originalRequest = input.message ? input.message.startsWith("steer:workspace:")
          ? input.message.slice("steer:workspace:".length) : undefined : row.promptRequestId ?? undefined;
        if (this.scheduledAttachments(row.ownerTask, originalRequest) || (!input.message && row.prompt === null && !originalRequest && !row.promptImages))
          throw new RequestError(409, "这条消息无法编辑重发。");
        const original = this.savedPrompt(row.ownerTask, originalRequest);
        const paths: unknown = activity && activity.kind === "user" ? activity.images : row.promptImages && JSON.parse(row.promptImages);
        const images = promptImagePaths(original?.attachments.images.length ? original.attachments.images : paths);
        // Older queued messages can have file metadata without a saved prompt.
        const files = original?.attachments.files ?? (originalRequest ? this.attachmentEntries(row.ownerTask, originalRequest) ?? [] : [])
          .map(({ name, entry }) => {
            const root = this.attachmentRoot(row.ownerTask), filePath = path.resolve(root, entry);
            if (!this.relativeWorkspaceEntry(root, filePath)) throw new RequestError(409, "原附件路径无效。");
            return { fileName: name, filePath };
          });
        const changes = input.attachments;
        saved = { action: "send", text: input.text, attachments: changes ? {
          images: retainedAttachments(images, changes.keepImages), files: retainedAttachments(files, changes.keepFiles),
        } : { images, files }, quotes: changes ? changes.quotes : original?.quotes,
          skills: changes ? changes.skills : original?.skills };
      }
      const { images, files } = saved.attachments;
      const quotes = saved.quotes;
      if (saved.skills?.length) await this.backend(input.task).controller.controlValidateWorkspaceSkills(input.task, saved.skills);
      if (added) assertPromptQuoteTextLimit(quotes);
      const retained = await Promise.all([...images, ...files.map(file => file.filePath)].map(async file => {
        const info = path.isAbsolute(file) ? await stat(file).catch(() => undefined) : undefined;
        if (!info?.isFile())
          throw new RequestError(409, "原消息的附件已不可用，请检查附件后再重发。");
        return info.size;
      }));
      const uploads = added && this.decodeAttachments(added.images ?? [], added.files ?? [], retained.reduce((sum, size) => sum + size, 0));
      if (!input.text && !images.length && !files.length && !quotes?.length && !saved.skills?.length && !(uploads && (uploads.images.length || uploads.files.length)))
        throw new RequestError(400, "请输入消息内容或添加附件。");
      if (previous) store.updateWorkspaceRequest(input.request, "pending");
      else store.beginWorkspaceRequest(input.request, input.task, fingerprint);
      this.lastSubmissionAt = Math.max(Date.now(), (this.lastSubmissionAt ?? 0) + 1);
      this.running.add(input.request);
      let submitting = false, directory: string | undefined;
      try {
        if (uploads && (uploads.images.length || uploads.files.length)) {
          const written = await this.writePromptAttachments(uploads.images, uploads.files, input.task);
          directory = written.directory;
          images.push(...written.attachments.images);
          files.push(...written.attachments.files);
        }
        if (files.length) store.setTaskMetadata(input.task, attachmentKind, input.request, JSON.stringify(this.promptFileEntries(files)));
        store.setTaskMetadata(input.task, workspacePromptKind, input.request, JSON.stringify(saved));
        directory = undefined;
        await this.backend(input.task).controller.controlSendTaskPrompt(input.task, input.text, {
          edit: { turn: input.turn, head: input.head }, requestId: input.request, localImagePaths: images, files, quotes,
          onSubmitting: () => { submitting = true; }, onPosted: () => store.markWorkspaceRequestPosted(input.request),
        });
        store.updateWorkspaceRequest(input.request, "accepted");
      } catch (error) {
        if (directory) {
          store.removeTaskMetadata(input.task, attachmentKind, input.request);
          await this.removePromptAttachments(directory);
        }
        const unknown = submitting && !(error instanceof TurnNotSubmittedError);
        store.updateWorkspaceRequest(input.request, unknown ? "unknown" : "failed", false,
          displayRuntimeError(error instanceof Error ? error.message.slice(0, 1200) : "未能重发消息。"));
      } finally { this.running.delete(input.request); }
      const record = store.workspaceRequest(input.request)!;
      return { ...this.operation(input.request, record),
        reset: record.status === "failed" && Boolean(store.workspacePromptEditReset(input.task, input.request)) || undefined };
    } finally { this.turnActions.delete(input.task); }
  }

  private async submit(input: z.infer<typeof instruction>, retry: boolean) {
    const task = this.task(input.task);
    const store = this.backend(input.task).store;
    const fingerprint = hash(JSON.stringify(input));
    const previous = store.workspaceRequest(input.request);
    if (previous) {
      if (previous.fingerprint !== fingerprint) throw new RequestError(409, "该请求标识已用于另一项操作。");
      // Only an explicit retry of a proven unsubmitted operation may reopen its ID.
      if (!retry || previous.status !== "failed" || this.running.has(input.request)) return this.operation(input.request, previous);
    }
    if (task.status === "closed") throw new RequestError(409, "任务已归档，不能发送或停止。");
    if (this.temporaryEnded(task)) throw new RequestError(409, "临时对话已结束，请新建任务。");
    if (!this.options.canSubmit()) throw new RequestError(503, "服务正在启动或切换，未提交此操作，请稍后重试。");
    if (this.running.size >= 16) throw new RequestError(429, "当前请求较多，未提交此操作。");
    if (!previous && input.action !== "stop") assertPromptQuoteTextLimit(input.quotes);
    if (input.action !== "stop" && input.skills?.length) await this.backend(task).controller.controlValidateWorkspaceSkills(input.task, input.skills);
    const { images, files } = input.action === "stop" ? { images: [], files: [] } : this.decodeAttachments(input.images ?? [], input.files ?? []);
    if (previous) store.updateWorkspaceRequest(input.request, "pending");
    else store.beginWorkspaceRequest(input.request, task.localSessionId, fingerprint);
    this.lastSubmissionAt = Math.max(Date.now(), (this.lastSubmissionAt ?? 0) + 1);
    this.running.add(input.request);
    let ambiguous = input.action === "stop", directory: string | undefined, persisted = false;
    try {
      const existing = previous ? this.savedPrompt(task.localSessionId, input.request) : undefined;
      let attachments: ScheduledPromptAttachments = existing?.attachments ?? { images: [], files: [] };
      if (!existing && (images.length || files.length)) {
        const saved = await this.writePromptAttachments(images, files, input.task);
        directory = saved.directory;
        attachments = saved.attachments;
      }
      const localImagePaths = attachments.images.length ? attachments.images : undefined;
      const localFiles = attachments.files;
      if (localFiles.length && !existing) {
        store.setTaskMetadata(task.localSessionId, attachmentKind, input.request, JSON.stringify(this.promptFileEntries(localFiles, input.task)));
      }
      const quotes = input.action !== "stop" && input.quotes?.length ? input.quotes : undefined;
      if (input.action !== "stop" && (input.action !== "queue" || quotes?.length || input.skills?.length)) {
        if (!existing) {
          store.setTaskMetadata(task.localSessionId, workspacePromptKind, input.request, JSON.stringify({
            text: input.text, action: input.action, turn: input.action === "steer" ? input.turn : undefined, attachments, quotes, skills: input.skills,
          }));
        }
        persisted = true;
      }
      if (input.action === "stop") {
        const result = await this.backend(task).controller.controlStopTask(task.localSessionId, input.turn);
        store.updateWorkspaceRequest(input.request, result === "stale" ? "stale" : "accepted");
      } else if (input.action === "queue") {
        ambiguous = true;
        await this.backend(task).controller.controlQueueTaskPrompt(task.localSessionId, input.text, localImagePaths, input.request,
          localFiles.length ? localFiles : undefined, quotes);
        store.updateWorkspaceRequest(input.request, "accepted");
      } else {
        await this.backend(task).controller.controlSendTaskPrompt(task.localSessionId, input.text, {
          requestId: input.request, localImagePaths, ...(localFiles.length ? { files: localFiles } : {}),
          ...(quotes ? { quotes } : {}),
          ...(input.action === "steer" ? { expectedTurnId: input.turn } : {}),
          onSubmitting: () => { ambiguous = true; },
          onPosted: () => { store.markWorkspaceRequestPosted(input.request); },
        });
        store.updateWorkspaceRequest(input.request, "accepted");
      }
    } catch (error) {
      const message = displayRuntimeError(error instanceof Error ? error.message.slice(0, 1200) : "操作未完成。");
      const stale = input.action === "steer" && error instanceof TurnNotSubmittedError;
      const unknown = ambiguous && !(error instanceof TurnNotSubmittedError);
      store.updateWorkspaceRequest(input.request, stale ? "stale" : unknown ? "unknown" : "failed", false, message);
      if (directory && !persisted && (!unknown || stale)) {
        if (files.length) store.removeTaskMetadata(task.localSessionId, attachmentKind, input.request);
        await this.removePromptAttachments(directory);
      }
    } finally { this.running.delete(input.request); }
    return this.operation(input.request, store.workspaceRequest(input.request)!);
  }
  private attachmentRoot(task?: string) {
    if (!task || !isTemporaryWorkspaceTask(task)) return this.options.inboundImageDirectory;
    // App Server reads attachments by local path. Keep them out of the persistent inbound cache.
    return this.temporaryAttachments ??= mkdtempSync(path.join(realpathSync(tmpdir()), "agentbot-temporary-"));
  }
  private promptFileEntries(files: ScheduledPromptAttachments["files"], task?: string) {
    const root = this.attachmentRoot(task);
    return files.map(({ fileName, filePath }) => ({ name: fileName, entry: path.relative(root, filePath).split(path.sep).join("/") }));
  }
  private async writePromptAttachments(images: ReturnType<WorkspaceSessions["decodeAttachments"]>["images"],
    files: ReturnType<WorkspaceSessions["decodeAttachments"]>["files"], task?: string) {
    const root = path.resolve(this.attachmentRoot(task));
    await mkdir(root, { recursive: true, mode: 0o700 });
    const directory = await mkdtemp(path.join(root, "workspace-"));
    const attachments: ScheduledPromptAttachments = { images: [], files: [] };
    try {
      for (const [index, image] of images.entries()) {
        const filePath = path.join(directory, `${index + 1}${image.extension}`);
        await writeFile(filePath, image.bytes, { flag: "wx", mode: 0o600 });
        attachments.images.push(filePath);
      }
      for (const [index, file] of files.entries()) {
        const filePath = path.join(directory, `file-${index + 1}-${file.name}`);
        await writeFile(filePath, file.bytes, { flag: "wx", mode: 0o600 });
        attachments.files.push({ fileName: file.name, filePath });
      }
      return { directory, attachments };
    } catch (error) {
      await this.removePromptAttachments(directory);
      throw error;
    }
  }
  private async removePromptAttachments(directory: string) {
    await rm(directory, { recursive: true, force: true }).catch((error: unknown) => {
      this.options.logger.warn({ error }, "Failed to remove unused Workspace attachments.");
    });
  }
  private decodeAttachments(images: string[], files: Array<{ name: string; data: string }>, retainedBytes = 0) {
    let total = retainedBytes;
    const decode = (data: string) => {
      if (total + Buffer.byteLength(data, "base64") > MAX_ATTACHMENT_BYTES) throw new RequestError(413, ATTACHMENT_LIMIT_MESSAGE);
      const bytes = Buffer.from(data, "base64");
      total += bytes.length;
      // Check canonical Base64 in whole triplets without allocating a second full-size encoded string.
      if (data.length !== Math.ceil(bytes.length / 3) * 4) throw new RequestError(415, "附件编码无法读取。");
      const block = 48 * 1024;
      for (let offset = 0; offset < bytes.length; offset += block) {
        if (!data.startsWith(bytes.toString("base64", offset, offset + block), offset / 3 * 4))
          throw new RequestError(415, "附件编码无法读取。");
      }
      return bytes;
    };
    const decodedImages = images.map((image) => {
      const bytes = decode(image);
      const extension = workspaceImageExtension(bytes);
      if (!extension) throw new RequestError(415, "图片不可读，仅支持 PNG、JPEG、GIF 或 WebP。");
      return { bytes, extension };
    });
    const decodedFiles = files.map((file) => {
      const basename = path.win32.basename(file.name).replace(/[<>:"/\\|?*\x00-\x1f\x7f]/gu, "_")
        .trim().slice(0, 180).replace(/[\uD800-\uDFFF]/gu, "_").replace(/[. ]+$/u, "") || "file";
      const name = /^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/iu.test(basename) ? "_" + basename : basename;
      return { name, bytes: decode(file.data) };
    });
    return { images: decodedImages, files: decodedFiles };
  }
  private operation(request: string, record: NonNullable<ReturnType<StateStore["workspaceRequest"]>>) {
    return { status: record.status === "pending" && !this.running.has(request) ? "unknown" : record.status,
      posted: Boolean(record.posted), message: record.message ?? undefined,
      ...(record.status === "failed" && record.message === ThreadOccupiedError.message ? { occupied: true } : {}),
      queued: record.status === "accepted" && this.backend(record.localSessionId).store.hasQueuedPrompt(`workspace:${request}`) || undefined };
  }
  private requireAccess(request: IncomingMessage) {
    const access = this.access(request);
    if (access.mode === "disabled") {
      const denied = access.status === 403 && !remoteWorkspacePrincipal(request);
      throw new RequestError(access.status, access.hint, denied ? "direct_access_denied" : undefined);
    }
    return access;
  }
  private access(request: IncomingMessage): WorkspaceAccess {
    const owner = this.options.owner();
    if (!owner) return { mode: "disabled", status: 503, hint: "本机 Profile 尚未初始化。" };
    const remote = remoteWorkspacePrincipal(request);
    if (!this.viewer.allowsDirectAccess(request) && remote?.profileId !== owner) return { mode: "disabled", status: 403, hint: "当前地址不允许免登录直连，请通过服务器登录并授权设备。" };
    return { mode: "automatic", credentials: { owner } };
  }
  private valid(grant: Grant | undefined): grant is Grant {
    return !!grant && !grant.signal.aborted && grant.expires > Date.now() && grant.owner === this.options.owner();
  }
  private predictionScope(grant: Grant) {
    return JSON.stringify([grant.owner,grant.origin,grant.remote,grant.remoteAccountId]);
  }
  private revoke(id: string): void {
    const grant = this.grants.get(id);
    this.grants.delete(id);
    const expired = grant && grant.expires <= Date.now() && grant.owner === this.options.owner();
    if (expired) this.predictions.expire(grant.signal,this.predictionScope(grant));
    grant?.abort.abort();
    if (!this.grants.size && !expired) {
      this.suggestionThreads.close();
      this.predictions.close();
    }
  }
  private pruneGrants(): void {
    for (const [id, grant] of this.grants) if (!this.valid(grant)) this.revoke(id);
    for (const stream of this.streams.values()) if (stream.grant.signal.aborted) {
      this.event(stream, "expired", {}); stream.response.end();
    }
  }
  issueDesktopGrant() {
    const entry = this.viewer.loopbackWorkspace(), owner = this.options.owner();
    if (!this.base || !entry || !owner) return;
    this.pruneGrants();
    if (this.grants.size >= 64) return;
    const secret = token(), abort = new AbortController(), expires = Date.now() + TTL;
    this.grants.set("desktop:" + secret, { owner, origin:entry.origin, csrf:token(), expires, abort,
      signal:abort.signal, directories:new Map() });
    return { profileId:owner, workspaceUrl:entry.href, instance:WORKSPACE_INSTANCE, secret, expires };
  }

  private sessionId(request: IncomingMessage): string {
    const remote = remoteWorkspacePrincipal(request);
    if (remote) return "remote:" + remote.accountId + ":" + remote.sessionId;
    if (request.headers.authorization !== undefined) {
      const bearer = /^Bearer ([\w-]{43})$/u.exec(request.headers.authorization);
      return bearer && request.headers.cookie === undefined && request.headers["sec-fetch-site"] === undefined
        && isDirectWorkspaceRequest(request) ? "desktop:" + bearer[1] : "";
    }
    const cookie = request.headers.cookie?.split(/;\s*/u).find((part) => part.startsWith(`${this.cookieName}=`))?.slice(this.cookieName.length + 1);
    return cookie && /^[\w-]{43}$/u.test(cookie) ? cookie : "";
  }
  private grant(request: IncomingMessage, origin: string): Grant | undefined {
    const remote = remoteWorkspacePrincipal(request);
    if (remote && remote.origin === origin && remote.profileId === this.options.owner()) {
      const id = this.sessionId(request), existing = this.grants.get(id);
      if (this.valid(existing)) return existing;
      this.pruneGrants();
      if (this.grants.size >= 128) return;
      const abort = new AbortController();
      const grant: Grant = { remote: true, remoteAccountId: remote.accountId, owner: remote.profileId, origin, csrf: token(), expires: Math.min(remote.expiresAt, Date.now() + TTL),
        abort, signal: abort.signal, directories: new Map() };
      this.grants.set(id, grant);
      remote.signal.addEventListener("abort", () => this.revoke(id), { once: true, signal: abort.signal });
      return grant;
    }
    const grant = this.grants.get(this.sessionId(request));
    return this.viewer.allowsDirectAccess(request) && this.valid(grant) && !grant.remote && grant.origin === origin ? grant : undefined;
  }
  private cookie(value: string, age: number, origin: string): string {
    const servicePath = new URL(".", this.base).pathname;
    return `${this.cookieName}=${value}; Path=${servicePath}; HttpOnly; SameSite=Strict; Max-Age=${age}${origin.startsWith("https:") ? "; Secure" : ""}`;
  }
  private async body(request: IncomingMessage, limit = 150_000): Promise<unknown> {
    if (Number(request.headers["content-length"]) > limit) throw new RequestError(413, "请求内容过大。");
    const chunks: Buffer[] = [];
    let bytes = 0;
    for await (const chunk of request.iterator({ destroyOnReturn: false })) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array); bytes += buffer.length;
      if (bytes > limit) { request.resume(); throw new RequestError(413, "请求内容过大。"); }
      chunks.push(buffer);
    }
    try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
    catch { throw new RequestError(400, "请求内容不是有效的 JSON。"); }
  }
  private headers(response: ServerResponse): void {
    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  }
  private json(response: ServerResponse, status: number, body: unknown): void {
    this.headers(response); response.statusCode = status;
    response.setHeader("Content-Type", "application/json; charset=utf-8");
    sendWorkspaceText(response, Buffer.from(JSON.stringify(body)));
  }
}
function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new RequestError(400, "工作台参数无效，请检查输入。");
  return parsed.data;
}
