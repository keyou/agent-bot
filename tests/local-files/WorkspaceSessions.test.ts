import { appServerCapabilities, basicCapabilities } from "../../src/runtime/AgentCapabilities.js";
import { renderFileDocument } from "../../src/rendering/FileDocument.js";
import { highlightRecordedPatch } from "../../src/rendering/Diff.js";
import { renderMarkdownDocument } from "../../src/rendering/Markdown.js";
import { renderRecordedDiff } from "../../src/rendering/Diff.js";
import type { MarkdownDocument, RecordedDiffDocument } from "../../src/protocol/WorkspaceContent.js";
import { randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { createServer, request } from "node:http";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseHTML } from "linkedom";
import pino from "pino";
import { WebSocket } from "ws";
import { afterEach, expect, test, vi } from "vitest";
import { createTurnViewState, reduceTurnEvent } from "../../src/presentation/TurnStateReducer.js";
import type { TurnViewState } from "../../src/presentation/turnViewTypes.js";
import { appendPromptQuotes, type PromptQuote } from "../../src/utils/promptQuotes.js";
import { TurnNotSubmittedError } from "../../src/runtime/submissionErrors.js";
import { TASK_NOTIFICATION_ACTIVITY_PREFIX } from "../../src/runtime/types.js";
import { StateStore, type SessionRecord } from "../../src/state/StateStore.js";
import { baseChatContextKey, threadContextKey } from "../../src/feishu/contextKey.js";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";
import { WORKSPACE_REVISION, WORKSPACE_REVISION_HEADER } from "../../src/local-files/WorkspacePage.js";
import { WorkspaceSessions } from "../../src/local-files/WorkspaceSessions.js";
import { applyWorkspaceTailEdit } from "../../src/local-files/WorkspaceTail.js";
import { renderTurnPreviewSnapshot } from "./TurnPresentation.js";
import { inboundImageDirectory } from "../../src/config/paths.js";
import { appConfigSchema } from "../../src/config/schema.js";
import { SettingsStore } from "../../src/config/SettingsStore.js";
import YAML from "yaml";
import Database from "better-sqlite3";
import { migrateWorkspaceSettings } from "../../src/startup/migrateWorkspaceSettings.js";
const DEFAULT_TERMINAL_PASSWORD = "123456";
import { TerminalServer } from "../../src/terminal/TerminalServer.js";
import { SafeRestartScheduler, type SafeRestartStatus } from "../../src/supervision/SafeRestartScheduler.js";

// Simulate a reverse proxy forwarding the published Host to the local listener.
function requestWithHost(url: string, method: string, headers: Record<string, string>, body?: string): Promise<Response> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method, headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.once("error", reject);
      res.once("end", () => {
        const responseHeaders = new Headers();
        for (const [name, value] of Object.entries(res.headers)) {
          for (const part of Array.isArray(value) ? value : value === undefined ? [] : [value]) responseHeaders.append(name, part);
        }
        resolve(new Response(Buffer.concat(chunks).toString("utf8"), { status: res.statusCode, headers: responseHeaders }));
      });
    });
    req.once("error", reject);
    req.end(body);
  });
}

function rendered(value: MarkdownDocument | RecordedDiffDocument): string {
  expect(value).not.toHaveProperty("html");
  return value.kind === "markdown" ? renderMarkdownDocument(value)
    : (value.truncated ? '<div class="workspace-notice">仅显示已保存的补丁开头。</div>' : '')
      + renderRecordedDiff(value.patch, value.path, value.originalPath, value.additions, value.deletions);
}

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((close) => close())); });
async function fixture(options: {
  index?: boolean;
  isAcp?: (agent: string) => boolean;
  capabilities?: ConstructorParameters<typeof WorkspaceSessions>[1]["capabilities"];
  deviceConnection?: ConstructorParameters<typeof WorkspaceSessions>[1]["deviceConnection"];
  appServers?: ConstructorParameters<typeof WorkspaceSessions>[1]["appServers"];
  temporary?: StateStore;
  pet?: ConstructorParameters<typeof WorkspaceSessions>[1]["pet"];
  host?: string;
  publicBaseUrl?: string;
  directAccess?: { allowFrom: string[] };
  networkRestart?: () => void;
  updates?: ConstructorParameters<typeof WorkspaceSessions>[1]["updates"];
  storageBytes?: number;
  safeRestartStatus?: () => SafeRestartStatus | undefined;
  safeRestartControls?: ConstructorParameters<typeof WorkspaceSessions>[1]["safeRestartControls"];
  fileManager?: ConstructorParameters<typeof WorkspaceSessions>[1]["fileManager"];
} = {}) {
  const root = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-workspace-sessions-")));
  const cwd = path.join(root, "project");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "file.txt"), "example");
  const sqlitePath = path.join(root, "store.sqlite");
  const images = inboundImageDirectory(sqlitePath);
  const store = new StateStore(sqlitePath);
  let terminal: TerminalServer | undefined;
  const viewer = new LocalFileViewerServer({ host: options.host ?? "127.0.0.1", port: 0, stateDirectory: root, publicBaseUrl: options.publicBaseUrl,
    directAccess: options.directAccess,
    getTurnSnapshot: id => store.getTurnSnapshot(id) as TurnViewState | undefined,
    createWorkspaceTerminalUrl: (cwd, instance, request) => terminal!.createWorkspaceUrl(cwd, instance, request),
  });
  const app = await viewer.start();
  const reasoningOptions = [{ value: "high" }];
  const models = [{ id: "model-a", isDefault: true, supportedReasoningEfforts: reasoningOptions }];
  const providers = [{ id: "local", isDefault: true }, { id: "cloud" }];
  const getFeishuGroupName = vi.fn(async (_chatId: string) => "项目讨论群");
  const skills = [{name:"review",path:path.join(cwd,"SKILL.md"),enabled:true,scope:"repo",description:"Review code"}];
  fs.writeFileSync(skills[0]!.path,"# Review\nRead the changes.");
  const controller = {
    controlWorkspaceSkills: vi.fn(async (_agent: string, _cwd?: string, _refresh?: boolean) => ({skills,errors:[]})),
    controlValidateWorkspaceSkills: vi.fn(async (_task: string, _skills?: Array<{name:string;path:string}>) => {}),
    controlWorkspaceQuota: vi.fn(async (_agent: string, _task?: string, _provider?: string) => ({
      plan: "plus", buckets: [{ windows: [{ remaining: 42 }] }],
    })),
    controlWorkspaceAgents: vi.fn(() => ({ agents: [{ name: "test-agent", title: "Test Agent", capabilities: appServerCapabilities }], defaultAgent: "test-agent" })),
    controlWorkspaceDraftSettings: vi.fn(async (_agent: string, provider?: string) => _agent === "antigravity"
      ? { useAgentDefault: true, provider: undefined, model: undefined, thinking: undefined, providers: [], models: [], permissions: "confirm" as const }
      : provider === "cloud"
      ? { model: "cloud-model", provider, providers, thinking: undefined, permissions:"auto" as const, models: [{ ...models[0]!, id: "cloud-model" }] }
      : { model: "model-a", provider: "local", providers, thinking: undefined, permissions:"auto" as const, models }),
    controlWorkspaceFeishuContext: (task: SessionRecord) => store.listSessionContextKeys(task.localSessionId)
      .find(key => store.getChatContext(baseChatContextKey(key))),
    controlCreateWorkspaceTaskGroup: vi.fn(async (task: string, _owner: string) => {
      const context = "chat_id:oc_created";
      store.recordChatContext(context, "group", "已创建的群"); store.attachSessionToContext(context, task);
    }),
    controlCreateWorkspaceTask: vi.fn((localSessionId: string, owner: string, title: string | undefined, agentName: string, directory?: string, model?: string,
      thinking?: string, provider?: string, permissionMode?: SessionRecord["permissionMode"], _directoryPrompt?: string, modelBackendVariant?: string) => {
      store.createSession({ localSessionId, contextKey: `open_id:${owner}`, agentName, cwd: directory ?? cwd, status: "ready" });
      store.updateRuntimeSession(localSessionId, { runtimeKind: "codex", title, modelProvider: provider, model, modelBackendVariant, reasoningEffort: thinking, permissionMode });
      return store.getSession(localSessionId)!;
    }),
    controlCloneWorkspaceTask: vi.fn(async (sourceId: string, localSessionId: string, _owner: string, agentName: string,
      settings: { modelProvider?: string; model?: string; reasoningEffort?: string }) => {
      const source = store.getSession(sourceId)!;
      store.createSession({localSessionId,contextKey:`workspace:${localSessionId}`,agentName,cwd:source.cwd,status:"ready"});
      store.updateRuntimeSession(localSessionId,{runtimeKind:"codex",...settings});
      return store.getSession(localSessionId)!;
    }),
    controlTaskSettings: vi.fn(async (task: string, setting?: string, value?: string, _options?: { quiet?: boolean }) => {
      if (setting === "provider") store.updateRuntimeSession(task, { modelProvider: value });
      if (setting === "model") store.updateRuntimeSession(task, { model: value });
      if (setting === "thinking") store.updateRuntimeSession(task, { reasoningEffort: value });
      return { session: store.getSession(task)!, models, reasoningOptions, providers, permissionModes: [] };
    }),
    controlSetTaskTitle: vi.fn(async (task: string, title: string) => {
      store.updateRuntimeSession(task, { title });
      return { title };
    }),
    controlArchiveTask: vi.fn(async (task: string) => {
      const target = store.getSession(task)!;
      store.archiveSession(task);
      return { localSessionId: task, remoteSessionId: target.remoteSessionId ?? "", title: target.title ?? task };
    }),
    controlStopTask: vi.fn(async (_task: string, _turn?: string) => "stale"),
    controlResetTaskToTurn: vi.fn(async (task: string, turn: string) => {
      store.updateRuntimeSession(task, { lastTurnId: turn, lastTurnStatus: "completed" });
      return store.getSession(task)!;
    }),
    controlForkWorkspaceTask: vi.fn(async (task: string, _turn: string) => ({ ...store.getSession(task)!, localSessionId: "branch" })),
    controlWorkspaceChatAccess: vi.fn(async (_task: SessionRecord) => ({ occupied: false })),
    controlEndWorkspaceChatWriter: vi.fn(async (_task: SessionRecord, _revision: string) => ({ occupied: false })),
    controlReleaseWorkspaceChatWriter: vi.fn(async (_task: string, _thread: string) => {}),
    controlAttachWorkspaceChat: vi.fn((task: SessionRecord) => {
      store.createSession({ ...task, contextKey: "workspace:" + task.localSessionId, status: "ready" });
      store.updateRuntimeSession(task.localSessionId, task);
      return store.getSession(task.localSessionId)!;
    }),
    controlForkWorkspaceChat: vi.fn(async (task: SessionRecord) => {
      store.createSession({ ...task, localSessionId: "branch", contextKey: "workspace:branch", status: "ready" });
      store.updateRuntimeSession("branch", { runtimeKind: "codex", remoteSessionId: "fork-thread" });
      return store.getSession("branch")!;
    }),
    controlQueueTaskPrompt: vi.fn(async (task: string, text: string, localImagePaths?: string[], request?: string,
      _files?: Array<{ fileName: string; filePath: string }>, quotes?: PromptQuote[]) => {
      const promptId = `workspace:${request}`;
      store.enqueuePrompt({ promptId, localSessionId: task, contextKey: "chat_id:private", text: appendPromptQuotes(text, quotes),
        displayPrompt: quotes?.length ? text : undefined, localImagePaths });
      return { promptId, queued: store.countQueuedPrompts(task) };
    }),
    controlCancelWorkspaceQueue: vi.fn(async (task: string, prompt: string, request: string) => store.cancelWorkspaceQueuedPrompt(prompt, task, request).cancelled),
    controlSendWorkspaceQueuedPrompt: vi.fn(async (prompt: Parameters<StateStore["claimQueuedPromptForImmediateSend"]>[0],
      hooks: { onSubmitting(): void }) => {
      if (!store.claimQueuedPromptForImmediateSend(prompt)) throw new Error("排队消息已被修改或离开队列。");
      hooks.onSubmitting();
    }),
    controlEditWorkspaceQueue: vi.fn(async (...args: Parameters<StateStore["updateQueuedPrompt"]>) => store.updateQueuedPrompt(...args)),
    controlCreateWorkspaceSchedule: vi.fn((task: string, input: import("../../src/scheduling/types.js").ScheduleInput, request: string,
      upload?: Parameters<typeof store.schedules.create>[4]) =>
      store.schedules.create(input, {localSessionId:task, contextKey:"chat_id:private", ownerId:"owner"}, undefined, request, upload)),
    controlEditWorkspaceSchedule: vi.fn((job: import("../../src/scheduling/types.js").ScheduledJob, input: import("../../src/scheduling/types.js").ScheduleInput) =>
      store.schedules.edit(job.id, job.revision, input)),
    controlWorkspaceScheduleAction: vi.fn(async (job: import("../../src/scheduling/types.js").ScheduledJob, action: "pause" | "resume" | "delete" | "run") =>
      action === "run" ? store.schedules.dispatch(job, Date.now(), Date.now(), { manual:true }) : store.schedules.change(job.id,job.revision,action)),
    controlSendTaskPrompt: vi.fn(async (_task: string, _text: string, hooks?: {
      localImagePaths?: string[]; files?: Array<{ fileName: string; filePath: string }>; quotes?: PromptQuote[]; onSubmitting(): void; onPosted(): void;
    }) => {
      hooks?.onSubmitting(); hooks?.onPosted(); return "accepted";
    }),
  };
  let owner: string | undefined = "owner";
  let password: string | undefined = "isolated-workspace-password";
  const browserPassword = () => password ?? DEFAULT_TERMINAL_PASSWORD;
  let acceptingInbound = true;
  const configFile = path.join(root, "config.yaml");
  const config = { agents: { codex: { title: "Codex", command: "codex" } }, feishu: { appSecret: "never-return" } };
  fs.writeFileSync(configFile, YAML.stringify(config));
  const service = new WorkspaceSessions(viewer, { store, controller, pet: options.pet, inboundImageDirectory: images, owner: () => owner,
    updates: options.updates,
    settings: new SettingsStore(configFile, appConfigSchema.parse(config)), restartForNetworkSettings: options.networkRestart,
    profilePath: root,
    deviceConnection: options.deviceConnection,
    appServers: options.appServers,
    searchIndexPath: options.index ? path.join(root, "search.sqlite") : undefined,
    isAcp: options.isAcp,
    capabilities: options.capabilities,
    fileManager: options.fileManager,
    temporary: options.temporary && { store: options.temporary, controller: {
      ...controller, controlTemporaryTaskEnded: () => false,
      controlCreateWorkspaceTask(localSessionId, _owner, title, agentName, directory) {
        const memory = options.temporary!;
        memory.createSession({ localSessionId, contextKey: "workspace:" + localSessionId, agentName, cwd: directory!, status: "ready" });
        memory.updateRuntimeSession(localSessionId, { runtimeKind: "codex", title });
        return memory.getSession(localSessionId)!;
      },
    } },
    logger: pino({ level: "silent" }), getFeishuGroupName, canSubmit: () => acceptingInbound, sessionStorageBytes: () => options.storageBytes,
    safeRestartStatus: options.safeRestartStatus, safeRestartControls: options.safeRestartControls });
  const basePath = service.start(); viewer.enableWorkspaceApp(basePath);
  const origin = new URL(app.publicBaseUrl).origin;
  const base = `http://127.0.0.1:${app.port}${basePath}`;
  const host = options.publicBaseUrl ? { Host: new URL(origin).host, "X-Forwarded-Proto": new URL(origin).protocol.slice(0, -1) } : undefined;
  cleanup.push(async () => {
    await viewer.close();
    options.temporary?.close();
    store.close();
    // On Windows the directory watcher may still be releasing its handle.
    await fs.promises.rm(root, { recursive: true, force: true, maxRetries: 5 });
  });
  for (const [id, kind] of [["task-a", "codex"], ["task-b", "codex"], ["hidden-acp", "acp"]] as const) {
    store.createSession({ localSessionId: id, contextKey: "chat_id:private", agentName: "test-agent", cwd, status: "ready" });
    store.updateRuntimeSession(id, { runtimeKind: kind, remoteSessionId: `${id}-remote`, title: id });
  }
  const turn = (task: string, id: string, parent?: string, status: "completed" | "failed" | "running" | "cancelled" = "completed", stamp = Date.now()) => {
    const state = createTurnViewState(task, id, stamp, undefined, undefined, cwd, `prompt-${id}`);
    state.status = status; state.finalResponse = status === "completed" ? "**answer** [file](file.txt#L1) <script>unsafe()</script> ![external](https://example.test/tracker)" : undefined;
    store.saveTurnSnapshot(id, task, state); store.saveTurnParent(id, task, parent);
    store.updateRuntimeSession(task, { lastTurnId: id, lastTurnStatus: status });
    return state;
  };
  let cookie = "", csrf = "";
  const send = (route: string, method: string, headers: Record<string, string>, body?: string) => host
    ? requestWithHost(base + route, method, { ...host, ...headers }, body)
    : fetch(base + route, { method, headers, body });
  const get = (route: string, authed = true, headers: Record<string, string> = {}) => send(route, "GET", {
    ...(authed && cookie ? { Cookie: cookie } : {}), ...headers,
  });
  const post = (route: string, body: object, headers: Record<string, string> = {}) => send(route, "POST", {
    Cookie: cookie, Origin: origin, "Content-Type": "application/json", "x-workspace-csrf": csrf, ...headers,
  }, JSON.stringify(body));
  const login = async (body: object = {}) => {
    const response = await post("/login", body, { Cookie: "" });
    expect(response.status).toBe(200);
    const sessionCookie = response.headers.get("set-cookie")!;
    expect(sessionCookie).toContain("HttpOnly; SameSite=Strict");
    cookie = sessionCookie.split(";")[0]!;
    const session = await response.json();
    csrf = session.csrf;
    return { session, sessionCookie };
  };
  async function mountTerminal(canStart?: () => boolean) {
    const requestApproval = vi.fn(async () => "terminal-card");
    const readJob = vi.fn(async () => ({ cwd, contextKey: "owner", cardMessageId: "command-card" }));
    let commandStatus: "idle" | "running" | "unknown" = "unknown";
    let exit: (() => void) | undefined;
    const pty = { kill: vi.fn(), write: vi.fn(), resize: vi.fn(),
      onExit: (listener: (value: { exitCode: number }) => void) => { exit = () => listener({ exitCode: 0 }); return { dispose() {} }; },
      onData: () => ({ dispose() {} }), commandState: () => ({ status: commandStatus }),
    };
    const spawn = vi.fn(async () => pty);
    terminal = new TerminalServer({
      stateDirectory: path.join(root, "terminal"), ownerId: () => owner,
      workspaceAccess: (request, requestOrigin) => service.terminalAccess(request, requestOrigin),
      logger: pino({ level: "silent" }), requestApproval, readJob, spawn, canStart,
    });
    const terminalUrl = new URL(await terminal.start(viewer));
    const connect = async (access: object, credentials = cookie) => {
      const ws = new WebSocket(`ws://127.0.0.1:${app.port}${terminalUrl.pathname}/socket`, {
        origin, headers: { ...host, Cookie: credentials },
      });
      const messages: Array<Record<string, unknown>> = [];
      ws.on("message", (data) => messages.push(JSON.parse(data.toString()) as Record<string, unknown>));
      await new Promise<void>((resolve, reject) => { ws.once("open", resolve); ws.once("error", reject); });
      ws.send(JSON.stringify({ ...access, type: "auth" }));
      return { ws, messages };
    };
    const requestPath = (url: URL, method: string, headers: Record<string, string> = {}, body?: object) => {
      const target = new URL(url.pathname + url.search, base), payload = body === undefined ? undefined : JSON.stringify(body);
      return requestWithHost(target.href, method, { ...host, Cookie: cookie, ...headers }, payload);
    };
    const signed = new URL(viewer.createWorkspaceUrl(cwd)!);
    signed.searchParams.set("api", "terminal"); signed.searchParams.set("instance", "0123456789abcdef");
    const locator = (headers?: Record<string, string>, instance?: string) => {
      const url = new URL(signed);
      if (instance) url.searchParams.set("instance",instance);
      return requestPath(url, "GET", headers);
    };
    const getPage = (url: URL, headers?: Record<string, string>) => requestPath(url, "GET", headers);
    const postTerminal = (route: string, body: object, headers?: Record<string, string>) => requestPath(new URL(terminalUrl.href + "/api/" + route), "POST", {
      Origin: origin, "Content-Type": "application/json", ...headers,
    }, body);
    return { terminal, spawn, pty, requestApproval, readJob, locator, getPage, postTerminal, connect,
      setCommandStatus: (status: typeof commandStatus) => { commandStatus = status; }, exit: () => exit?.() };
  }
  return { store, viewer, service, base, origin, cwd, turn, get, post, login, controller, root, images, mountTerminal, getFeishuGroupName,
    pauseInbound: () => { acceptingInbound = false; },
    setPassword: (value?: string) => { password = value; }, setOwner: (value?: string) => { owner = value; } };
}

test("lists device skills and only signs previews from the current catalog", async () => {
  const f = await fixture();
  expect((await f.get("/skills?task=task-a")).status).toBe(401);
  await f.login();
  const result = await (await f.get("/skills?task=task-a&refresh=1")).json();
  expect(result.skills).toEqual([{name:"review",path:path.join(f.cwd,"SKILL.md"),scope:"repo",enabled:true,description:"Review code"}]);
  expect(f.controller.controlWorkspaceSkills).toHaveBeenCalledWith("test-agent",f.cwd,true);
  expect((await f.get("/skills?agent=test-agent")).status).toBe(200);
  expect(f.controller.controlWorkspaceSkills).toHaveBeenLastCalledWith("test-agent",undefined,false);
  expect((await f.get("/skills?task=task-a&entry="+encodeURIComponent(path.join(f.cwd,"file.txt")))).status).toBe(404);
  expect(await (await f.get("/skills?task=task-a&entry="+encodeURIComponent(result.skills[0].path))).json()).toMatchObject({url:expect.any(String)});
});

test("preserves skill-only prompts in stashes, history, queues and edited messages", async () => {
  const f = await fixture(); await f.login();
  const task = "task-a", skills = [{name:"review",path:path.join(f.cwd,"SKILL.md")}], request = randomUUID();
  const stash = {action:"save",id:randomUUID(),text:"",files:"$review",attachments:skills.map(skill => ({skill}))};
  expect((await f.post("/stashes?task="+task,stash)).status).toBe(200);
  expect(await (await f.get(`/stashes?task=${task}&id=${stash.id}`)).json()).toMatchObject({attachments:stash.attachments});
  const input = {task,request,action:"send",text:"",skills};
  expect(await (await f.post("/operation",input)).json()).toMatchObject({status:"accepted"});
  expect(f.controller.controlValidateWorkspaceSkills).toHaveBeenCalledWith(task,skills);
  const original = f.turn(task,"skill-turn"); original.promptRequestId=request; f.store.saveTurnSnapshot(original.turnId,task,original);
  expect((await (await f.get("/task?task="+task)).json()).turns[0]).toMatchObject({promptSkills:skills});
  const edit = {task,turn:original.turnId,head:original.turnId,request:randomUUID(),text:"Use the same skill"};
  expect(await (await f.post("/prompt-edit",edit)).json()).toMatchObject({status:"accepted"});
  expect(JSON.parse(f.store.getTaskMetadata(task,"workspace-prompt",edit.request)!)).toMatchObject({skills});
  const queuedRequest = randomUUID();
  expect(await (await f.post("/operation",{...input,request:queuedRequest,action:"queue"})).json()).toMatchObject({status:"accepted"});
  const queued = await (await f.get(`/queue?task=${task}&prompt=workspace:${queuedRequest}`)).json();
  expect(queued).toMatchObject({text:"",skills});
  expect((await f.post("/operation",{...input,request:randomUUID(),skills:[...skills,...skills]})).status).toBe(400);
  f.controller.controlValidateWorkspaceSkills.mockRejectedValue(new Error("Skill unavailable"));
  const calls = f.controller.controlSendTaskPrompt.mock.calls.length;
  expect((await f.post("/prompt-edit",{...edit,request:randomUUID()})).status).toBeGreaterThanOrEqual(400);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledTimes(calls);
});

test.each(["", "Review code"])("restores skill references from scheduled queue items with prompt %s", async prompt => {
  const f = await fixture(); await f.login();
  const task = "task-a", skills = [{name:"review",path:path.join(f.cwd,"SKILL.md")}];
  const result = await f.post("/schedules",{task,request:randomUUID(),skills,
    schedule:{name:"Review",prompt,cron:"0 9 * * 1-5",timeZone:"Asia/Singapore"}});
  expect(result.status).toBe(201);
  const job = f.store.schedules.require((await result.json()).id);
  expect(job.attachments).toMatchObject({skills});
  const run = f.store.schedules.dispatch(job,Date.now(),Date.now(),{manual:true})!;
  expect(await (await f.get(`/queue?task=${task}&prompt=${run.id}`)).json()).toMatchObject({text:job.spec.prompt,skills});
});

test("Workspace advertises its API contract and rejects mismatched writes before executing them", async () => {
  const f = await fixture();
  const protocol = await (await f.get('/protocol', false)).json();
  expect(protocol).toMatchObject({ version: 1, capabilities: expect.arrayContaining(['tasks', 'events', 'terminal','draft-suggestion','input-prediction']),
    host: { version: expect.any(String), instance: expect.any(String) } });
  await f.login();
  const response = await f.post('/operation', {}, { 'x-workspace-protocol': '2' });
  expect(response.status).toBe(426);
  expect(await response.json()).toMatchObject({ error: expect.stringContaining('协议不兼容') });
  expect((await f.get('/session', true, { 'x-workspace-protocol': '1' })).status).toBe(200);
});

test("Workspace refreshes the resource origin and cached file links without invalidating a loopback session", async () => {
  const interfaces = vi.spyOn(os, "networkInterfaces").mockReturnValue({});
  try {
    const f = await fixture({ host: "0.0.0.0" });
    f.turn("task-a", "turn-a");
    await f.login();
    const fileUrl = async () => {
      const page = await (await f.get("/task?task=task-a")).json();
      const { document } = parseHTML(rendered(page.turns[0].answer));
      return document.querySelector("a[data-chat-file]")!.getAttribute("href")!;
    };
    const before = await fileUrl();
    expect(new URL(before).hostname).toBe("127.0.0.1");
    interfaces.mockReturnValue({ Ethernet: [{ address: "10.1.2.3", family: "IPv4", internal: false,
      mac: "00:11:22:33:44:55", netmask: "255.255.255.0", cidr: "10.1.2.3/24" }] });
    expect((await (await f.get("/protocol")).json()).resourceOrigin).toBe(f.origin.replace("127.0.0.1", "10.1.2.3"));
    expect(await fileUrl()).toBe(before.replace("127.0.0.1", "10.1.2.3"));
  } finally { interfaces.mockRestore(); }
});

test("Workspace entries use one published route and keep task identity independent of the directory", async () => {
  const f = await fixture({ publicBaseUrl: "https://workspace.example.test/custom" });
  const home = `${f.origin}/custom/workspace`;
  const projectless = path.join(f.root, "Documents", "Codex", "2026-12-08", "test-task");
  fs.mkdirSync(projectless, { recursive: true });
  expect(f.viewer.createWorkspaceEntryUrl()).toBe(home);
  expect(f.viewer.createWorkspaceEntryUrl(f.cwd)).toBe(home);
  const cloud = "https://cloud.example.test/workspace?device=dev1&profile=profile%3Atest";
  expect(f.viewer.createWorkspaceEntryUrl(f.cwd, undefined, cloud)).toBe(cloud);
  expect(f.viewer.createWorkspaceEntryUrl(f.cwd, "a+b&c", cloud)).toBe(cloud + "&task=a%2Bb%26c&pane=chat&list=changes");
  expect(f.viewer.createWorkspaceEntryUrl(projectless, "task-a", cloud)).toBe(cloud + "&task=task-a&pane=chat");
  expect(f.viewer.createWorkspaceEntryUrl(f.cwd, "task-a")).toBe(home + "?task=task-a&pane=chat&list=changes");
  for (const directory of [undefined, projectless, path.join(f.root, "missing"), f.cwd]) {
    const entry = new URL(f.viewer.createWorkspaceEntryUrl(directory, "task-a")!);
    expect(entry.origin + entry.pathname).toBe(home);
    expect(entry.searchParams.get("task")).toBe("task-a");
    expect(entry.searchParams.get("pane")).toBe("chat");
    expect(entry.searchParams.has("path")).toBe(false);
    expect(entry.searchParams.has("scope")).toBe(false);
  }
  expect((await f.get("", false)).status).toBe(200);
  const turnEntry = new URL(f.viewer.createWorkspaceEntryUrl(f.cwd, "task-a")!);
  expect(turnEntry.searchParams.get("list")).toBe("changes");
  const response = await requestWithHost(new URL(turnEntry.pathname + turnEntry.search, f.base).href, "GET", {
    Host: turnEntry.host, "X-Forwarded-Proto": "https",
  });
  expect(response.status).toBe(200);
});

test("legacy Workspace pages redirect under the same prefix without losing task or signed file access", async () => {
  const f = await fixture({ publicBaseUrl: "https://workspace.example.test/custom" });
  const scoped = new URL(f.viewer.createWorkspaceUrl(f.cwd)!);
  const token = scoped.searchParams.get("scope")!;
  const old = new URL(f.base + "/" + token);
  old.searchParams.set("path", f.cwd);
  const direct = new URL(f.base);
  const home = await fetch(f.base + "-app?task=task-a&pane=chat");
  expect(home.url).toBe(f.base + "?task=task-a&pane=chat");
  expect(home.status).toBe(200);
  const session = await fetch(f.base + "-app/session");
  expect(session.url).toBe(f.base + "/session");
  expect(session.headers.get(WORKSPACE_REVISION_HEADER)).toBe(WORKSPACE_REVISION);
  const task = await fetch(old.href + "&task=task-b");
  expect(task.url).toBe(f.base + "?task=task-b");
  const file = await fetch(old.href + "&entry=file.txt");
  expect(new URL(file.url).pathname).toBe(direct.pathname);
  expect(new URL(file.url).searchParams.get("entry")).toBe("file.txt");
  expect(f.viewer.resolveSignedWorkspaceRoot(new URL(file.url))).toBe(fs.realpathSync(f.cwd));
  expect((await fetch(old.href + "&api=tree")).status).toBe(200);
  old.searchParams.set("path", f.root);
  expect((await fetch(old.href + "&api=tree")).status).toBe(403);
});

test("Workspace merges all App Server pages by Agent and thread, opens external history without importing it", async () => {
  const remote = (id: string) => ({ id, title: "Title " + id, cwd: "/external", source: "vscode", status: "idle" as const, updatedAt: 123 });
  const listRemoteSessions = vi.fn(async ({ archived, cursor }: { archived?: boolean; cursor?: string } = {}) =>
    archived ? { sessions: [remote("closed")] } : cursor
      ? { sessions: [remote("duplicate"), remote("later")] }
      : { sessions: [remote("task-a-remote"), remote("duplicate")], nextCursor: "more" });
  const readRemoteHistoryPage = vi.fn(async (_id: string, {cursor}: { cursor?: string }) => ({
    turns: [{ turnId: cursor ? "old" : "new", status: "completed" as const, startedAt: 1234,
      items: [{ kind: "message" as const, role: "user" as const, text: "question", id: "msg" }], finalResponse: "**reply**" }],
    nextCursor: cursor ? undefined : "previous",
  }));
  const f = await fixture({ appServers: new Map([
    ["test-agent", { listRemoteSessions, readRemoteHistoryPage }],
    ["other", { listRemoteSessions: async () => ({ sessions: [remote("duplicate")] }), readRemoteHistoryPage }],
  ]) });
  expect((await f.get("/tasks")).status).toBe(401);
  expect(listRemoteSessions).not.toHaveBeenCalled();
  await f.login();
  const result = await (await f.get("/tasks")).json();
  expect(result.groups.map((group: {count: number}) => group.count)).toEqual([2,3]);
  expect(listRemoteSessions.mock.calls.map(([input]) => input?.cursor)).toEqual([undefined,"more"]);
  expect(readRemoteHistoryPage).not.toHaveBeenCalled();
  const project = encodeURIComponent(result.groups[1].id);
  const { items } = await (await f.get("/tasks?project=" + project)).json();
  expect(new Set(items.map((row: {id: string}) => row.id)).size).toBe(3);
  expect(items.map((row: {remoteId: string}) => row.remoteId)).toEqual(["duplicate","later","duplicate"]);
  const task = items[1].id;
  expect((await (await f.get("/tasks?project=" + project + "&q=later")).json()).items).toMatchObject([{id:task, external:true}]);
  expect((await (await f.get("/tasks?q=task-a-remote")).json()).groups).toMatchObject([{count:1}]);
  expect((await (await f.get("/tasks?q=Title%20task-a-remote")).json()).groups).toMatchObject([{id:result.groups[0].id,count:1}]);
  expect((await (await f.get("/tasks?archived=1&project=" + project)).json()).items[0]).toMatchObject({remoteId:"closed",status:"closed"});
  const data = await (await f.get("/task?task=" + task)).json();
  expect(data).toMatchObject({task:{id:task,external:true,agent:"test-agent"}, head:"new", more:true,
    turns:[{id:"new",prompt:"question",answer:{kind:"markdown",text:expect.stringContaining("**reply**")}}]});
  expect(await (await f.get("/task?task=" + task + "&before=new")).json()).toMatchObject({more:false,turns:[{id:"old"}]});
  expect(readRemoteHistoryPage).toHaveBeenLastCalledWith("later",{cursor:"previous",limit:4});
  expect((await f.post("/task-archive", {task})).status).toBe(404);
  expect(f.store.getSession(task)).toBeUndefined();
  expect(f.store.getTurnSnapshot("new")).toBeUndefined();
});

test("Workspace folds each child into the dispatch in its parent, loading child turns and tools only on demand", async () => {
  const start = Math.floor(Date.now()/1000)-100;
  const child = (id:string, parentThreadId:string, nickname:string) => ({
    id, subagent:{parentThreadId,nickname}, cwd:"/external", source:"subAgent", status:"active" as const, createdAt:start+2, updatedAt:start+70,
  });
  const listRemoteSessions = async () => ({ sessions: [child("second","task-a-remote","测试"),child("first","task-a-remote","检查"),
    child("nested","first","复核")] });
  const readRemoteHistoryPage = vi.fn(async () => ({ turns: [
    {turnId:"next", status:"completed" as const, startedAt:(start+60)*1000, finalResponse:"done", items:[]},
    {turnId:"first", status:"completed" as const, startedAt:(start+2)*1000, completedAt:(start+55)*1000, finalResponse:"",
      items:[{kind:"message" as const,role:"user" as const,id:"question",text:"details"},
        {kind:"tool" as const,tool:{id:"tool",kind:"command",title:"git status",status:"completed" as const,output:"clean"}}]},
  ] }));
  const f = await fixture({ appServers:new Map([["test-agent",{listRemoteSessions, readRemoteHistoryPage,
    readSubagentProgress:async () => ({status:"running" as const})}]]) });
  const state = f.turn("task-a","parent",undefined,"completed",start*1000);
  state.completedAt = (start+90)*1000;
  state.activities = [
    {id:"spawn",kind:"tool",tool:{id:"spawn",kind:"subagent",title:"派发子代理",status:"completed",spawnedThreads:["first"]}},
    {id:"other",kind:"tool",tool:{id:"other",kind:"subagent",title:"派发子代理 · 测试",status:"completed"}},
    {id:"subagents:parent",kind:"assistant",text:"已派发 2 个子代理"},
  ];
  f.store.saveTurnSnapshot("parent","task-a",state);
  await f.login();
  const data = await (await f.get("/task?task=task-a")).json();
  const rows = data.turns[0].timeline;
  expect(rows).toMatchObject([{kind:"subagent",title:"检查"},{kind:"subagent",title:"测试"}]);
  const childId = rows[0].id;
  expect(JSON.stringify(await (await f.get("/tasks?recent=all")).json())).not.toContain(childId);
  expect((await f.get("/task?task="+childId)).status).toBe(404);
  expect((await f.get("/chat-access?task="+childId)).status).toBe(409);
  expect((await f.get("/subagent?task=task-a")).status).toBe(404);
  expect(await (await f.get("/subagent?summary=1&task="+childId)).json()).toMatchObject({status:"running"});
  expect(readRemoteHistoryPage).not.toHaveBeenCalled();
  const page = await (await f.get("/subagent?task="+childId)).json();
  expect(page.turns).toMatchObject([{id:"first",prompt:"details",timeline:[{kind:"execution"},{kind:"subagent",title:"复核"}]},
    {id:"next",timeline:[]}]);
  expect(await (await f.get("/tool?task="+childId+"&turn=first&tool=tool")).json()).toMatchObject({output:"clean"});
  expect(f.store.getSession(childId)).toBeUndefined();
});

test("a newly dispatched child can appear between catalogue refreshes without re-enumerating threads", async () => {
  const listRemoteSessions = vi.fn(async () => ({sessions:[]}));
  const readRemoteSession = vi.fn(async (id:string) => ({id,source:"subAgent",cwd:"/demo",status:"active" as const,
    subagent:{parentThreadId:id === "child" ? "task-a-remote" : "different-parent",nickname:"运行测试"}}));
  const f = await fixture({appServers:new Map([["test-agent",{listRemoteSessions,readRemoteSession}]])});
  await f.login();
  await f.get("/tasks");
  const state = f.turn("task-a","active",undefined,"running");
  state.activities = [{id:"dispatch",kind:"tool",tool:{id:"dispatch",kind:"subagent",status:"completed",
    title:"派发子代理",spawnedThreads:["child","unrelated"]}}];
  f.store.saveTurnSnapshot("active","task-a",state);
  await vi.waitFor(async () => {
    const {turns} = await (await f.get("/task?task=task-a")).json();
    expect(turns[0].timeline).toMatchObject([{kind:"subagent",title:"运行测试",status:"running"}]);
  });
  expect(listRemoteSessions).toHaveBeenCalledTimes(1);
  expect(readRemoteSession.mock.calls).toEqual([["child","metadata"],["unrelated","metadata"]]);
});

test("external Codex answers open linked files outside the project without taking over the thread", async () => {
  const remote = { id: "desktop-links", cwd: "", source: "vscode", status: "active" as const };
  let answer = "";
  const f = await fixture({ appServers: new Map([["desktop-agent", {
    getAgentFamily: () => "codex" as const,
    listRemoteSessions: async () => ({ sessions: [remote] }),
    readRemoteHistoryPage: async () => ({
      turns: [{ turnId: "examples", status: "completed" as const, items: [], finalResponse: answer, startedAt: 1234 }],
    }),
  }]]) });
  remote.cwd = f.cwd;
  const file = path.join(f.root, "examples", "demo.txt");
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, "first\nexample\n");
  answer = "| Config | Guide |\n| --- | --- |\n| [local](file.txt) | [查看示例](" + pathToFileURL(file).pathname + ":2) |";
  await f.login();
  const { groups } = await (await f.get("/tasks?q=desktop-links")).json();
  const { items } = await (await f.get("/tasks?q=desktop-links&project=" + encodeURIComponent(groups[0].id))).json();
  const task = items[0].id;
  const history = async () => (await f.get("/task?task=" + task)).json();
  const links = parseHTML(rendered((await history()).turns[0].answer)).document.querySelectorAll("td a");
  expect(links[0]?.getAttribute("data-chat-file")).toBe("file.txt");
  const address = links[1]?.getAttribute("data-chat-file");
  expect(address).toBe(file);
  const fileUrl = new URL(links[1]!.getAttribute("href")!);
  expect(fileUrl.pathname).toMatch(/\/preview\/[A-Za-z0-9_-]+$/u);
  expect(path.resolve(fileUrl.searchParams.get("path")!)).toBe(file);
  expect(fileUrl.hash).toBe("#L2");
  const resolved = await f.post("/directory", { task, address });
  expect(resolved.status).toBe(200);
  const { id, entry } = await resolved.json();
  const route = "/directory?task=" + task + "&directory=" + id;
  const preview = await (await f.get(route + "&api=file&entry=" + entry)).json();
  expect(parseHTML(renderFileDocument(preview.document)).document.querySelector("#L2 .line-text")?.textContent).toBe("example");
  expect((await f.get(route.replace(task, "task-a") + "&info=1")).status).toBe(404);
  expect((await f.post("/directory", { task: "app_unknown", address })).status).toBe(404);
  expect((await f.post("/directory-panel", { task, action: "open-recorded", directory: id })).status).toBe(200);
  expect((await history()).task.directoryPanel).toMatchObject({ active: id, tabs: [{ id }] });
  expect(f.store.getSession(task)).toBeUndefined();
  expect(f.controller.controlAttachWorkspaceChat).not.toHaveBeenCalled();
  expect(f.controller.controlSendTaskPrompt).not.toHaveBeenCalled();
});

test("Workspace decodes external user text for display before and after attachment, never for storage or local input", async () => {
  const remote = {id:"desktop", title:"&#32;A&amp;B", cwd:"/external", source:"vscode", status:"idle" as const};
  const text = "&#x20;agentkaka.com &lt;test&gt; `&amp;`";
  const shown = "agentkaka.com <test> `&amp;`";
  const followup = "&nbsp;A&amp;B";
  const f = await fixture({appServers:new Map([["desktop-agent", {
    getAgentFamily: () => "codex" as const,
    listRemoteSessions: async () => ({sessions:[remote]}),
    readRemoteSession: async () => remote,
    readRemoteLatestUserPrompt: async () => followup,
    readRemoteHistoryPage: async () => ({turns:[{turnId:"remote-turn", status:"completed" as const, startedAt:1234,
      items:[text,followup].map((value,i) => ({id:String(i),kind:"message" as const,role:"user" as const,text:value})),
      finalResponse:"Answer"}]}),
  }]])});
  await f.login();
  const project = (await (await f.get("/tasks")).json()).groups.find((g:{name:string}) => g.name === "external").id;
  const [listed] = (await (await f.get("/tasks?project="+encodeURIComponent(project))).json()).items;
  expect(listed).toMatchObject({title:"A&B",promptPreview:"A&B"});
  const task = listed.id;
  const page = async () => (await f.get("/task?task="+task)).json();
  const checkHistory = async () => {
    expect((await page()).turns).toMatchObject([{prompt:shown,timeline:[{kind:"user",text:"A&B"}]}]);
    const directory = await (await f.get("/task-prompts?task="+task)).json();
    expect(directory.turns[0].prompts).toMatchObject([{text:shown},{text:"A&B"}]);
  };
  await checkHistory();
  expect(await (await f.post("/operation",{task,request:randomUUID(),action:"send",text:"继续"})).json()).toMatchObject({status:"accepted"});
  await checkHistory();
  expect(f.store.getTurnSnapshot("remote-turn")).toMatchObject({prompt:text});
  const local = f.turn(task,"local-turn","remote-turn");
  local.prompt = text;
  f.store.saveTurnSnapshot("local-turn",task,local);
  expect((await page()).turns.at(-1).prompt).toBe(text);
});

test.each(["codex", "traex"] as const)("Workspace continues an external %s thread and shows its latest user Prompt", async family => {
  const remote = { id: "desktop", title: "Desktop", cwd: "/external", source: "vscode", status: "idle" as const, model: "desktop-model", preview: "First draft" };
  const readRemoteLatestUserPrompt = vi.fn(async () => "Latest request");
  const f = await fixture({ appServers: new Map([["desktop-agent", {
    getAgentFamily: () => family,
    listRemoteSessions: async ({archived} = {}) => ({sessions: [archived ? {...remote,id:"closed"} : remote]}),
    readRemoteSession: async () => remote,
    readRemoteLatestUserPrompt,
    readRemoteHistoryPage: async (_id, {cursor}) => ({
      turns: [{turnId:cursor === "page3" ? "oldest" : cursor ? "older":"latest", status:cursor ? "completed" as const : "cancelled" as const,
        items:[{kind:"message" as const, role:"user" as const, id:"input", text:cursor ? "Older request" : "Latest request"}],
        finalResponse:"Prior answer", startedAt:1234}],
      nextCursor: cursor === "page3" ? undefined : cursor ? "page3" : "page2",
    }),
  }]]) });
  f.turn("task-a", "unrelated");
  f.turn("task-a", "older", "unrelated");
  f.turn("task-a", "latest", "unrelated", "cancelled");
  for (const turn of ["older", "latest"]) f.store.saveTurnRuntimeOrigin(turn, "task-a", "desktop-agent", remote.id);
  await f.login();
  const project = encodeURIComponent((await (await f.get("/tasks")).json()).groups.find((g:{name:string}) => g.name==="external").id);
  expect(readRemoteLatestUserPrompt).not.toHaveBeenCalled();
  const list = async (archived = 0) => (await (await f.get("/tasks?project="+project+"&archived="+archived)).json()).items;
  const [listed] = await list();
  const task = listed.id;
  expect(listed).toMatchObject({codexChat:true,external:true,promptPreview:"Latest request"});
  expect(await (await f.get("/task?task="+task)).json()).toMatchObject({task:{codexChat:true,external:true,promptPreview:"Latest request"}});
  expect(await (await f.get("/task?task="+task+"&before=latest")).json()).toMatchObject({more:true,turns:[{id:"older"}]});
  expect(await list()).toMatchObject([{promptPreview:"Latest request"}]);
  expect(readRemoteLatestUserPrompt).toHaveBeenCalledExactlyOnceWith("desktop");
  const revision = "a".repeat(64);
  const locked = { occupied: true, writers: [{ name: "codex.exe", pid: 9876 }], writerRevision: revision };
  f.controller.controlWorkspaceChatAccess.mockResolvedValue(locked);
  expect(await (await f.get("/chat-access?task="+task)).json()).toEqual(locked);
  const end = { task, action: "end-writer", revision };
  expect((await f.post("/chat-access", { ...end, pid: 123 })).status).toBe(400);
  expect((await f.post("/chat-access", { ...end, revision: "" })).status).toBe(400);
  expect(f.controller.controlEndWorkspaceChatWriter).not.toHaveBeenCalled();
  const body = {task,request:randomUUID(),action:"send",text:"Continue"};
  expect(await (await f.post("/operation",body)).json()).toMatchObject({occupied:true,status:"failed"});
  expect(f.controller.controlSendTaskPrompt).not.toHaveBeenCalled();
  expect(f.store.getSession(task)).toBeUndefined();
  expect((await f.post("/operation",{...body,task:(await list(1))[0].id})).status).toBe(409);
  f.controller.controlEndWorkspaceChatWriter.mockImplementationOnce(async target => {
    f.controller.controlAttachWorkspaceChat(target);
    return { occupied:false };
  });
  expect(await (await f.post("/chat-access", end)).json()).toEqual({ occupied: false });
  expect(f.controller.controlEndWorkspaceChatWriter).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({localSessionId:task}),revision);
  f.controller.controlWorkspaceChatAccess.mockResolvedValue({ occupied: false });
  expect(await (await f.get("/chat-access?task="+task)).json()).toEqual({occupied:false});
  expect(f.store.getSession(task)).toMatchObject({remoteSessionId:"desktop",lastTurnId:"latest",model:"desktop-model"});
  expect(f.controller.controlSendTaskPrompt).not.toHaveBeenCalled();
  const responses = await Promise.all([f.post("/operation",body),f.post("/operation",body)]);
  expect(await responses[0].json()).toMatchObject({status:"accepted"});
  expect(f.controller.controlAttachWorkspaceChat).toHaveBeenCalledTimes(1);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledExactlyOnceWith(task,"Continue",expect.anything());
  expect(f.store.getSession(task)).toMatchObject({remoteSessionId:"desktop",contextKey:"workspace:"+task,model:"desktop-model"});
  expect(await list()).toHaveLength(1);
  const chat = await (await f.get("/task?task="+task)).json();
  expect(chat.task.external).toBeUndefined();
  expect(chat).toMatchObject({head:"latest",more:true,turns:[{id:"latest"}]});
  expect(await (await f.get("/task?task="+task+"&before=older")).json()).toMatchObject({more:false,turns:[{id:"oldest"}]});
  expect(await (await f.get("/task?task="+task+"&before=latest")).json()).toMatchObject({more:false,turns:[{id:"oldest"},{id:"older"}]});
  expect(f.store.getTurnParent("latest", "task-a")).toBe("unrelated");
  expect(f.store.getTurnParent("older", "task-a")).toBe("unrelated");
  expect(await (await f.post("/chat-access",{task,action:"fork"})).json()).toEqual({id:"branch"});
});

test.each(["codex", "traex"] as const)("Workspace restores legacy %s continuation and pages the same thread", async family => {
  const remote = { id: "desktop", title: "Desktop", cwd: "/external", source: "vscode", status: "idle" as const };
  const readRemoteHistoryPage = vi.fn(async (_: string, { cursor }: { cursor?: string }) => ({
    turns: (cursor ? ["oldest"] : ["hello", "stopped", "older"]).map(turnId => ({ turnId,
      status: turnId === "stopped" ? "cancelled" as const : "completed" as const, startedAt: 1234, items: [], finalResponse: "" })),
    nextCursor: cursor ? undefined : "page2",
  }));
  const f = await fixture({ appServers: new Map([["test-agent", {
    getAgentFamily: () => family, listRemoteSessions: async () => ({sessions:[remote]}), readRemoteHistoryPage,
  }]]) });
  await f.login();
  const project = encodeURIComponent((await (await f.get("/tasks")).json()).groups.find((g:{name:string}) => g.name==="external").id);
  const [{id: task}] = (await (await f.get("/tasks?project="+project)).json()).items;
  f.turn("task-a", "older");
  f.turn("task-a", "stopped", "older", "cancelled");
  for (const turn of ["older", "stopped"]) f.store.saveTurnRuntimeOrigin(turn, "task-a", "test-agent", remote.id);
  f.controller.controlAttachWorkspaceChat({ ...f.store.getSession("task-a")!, localSessionId:task, remoteSessionId:remote.id });
  f.turn(task, "hello");
  f.store.saveTurnRuntimeOrigin("hello", task, "test-agent", remote.id);
  f.store.setTaskMetadata(task, "codex-history", "older", "legacy-cursor");
  expect(f.store.workspaceTurnPage(task, "hello").ids).toEqual(["hello"]);

  const history = async (query = "") => (await (await f.get("/task?task="+task+query)).json());
  expect(await history()).toMatchObject({head:"hello",more:true,turns:[{id:"older"},{id:"stopped",status:"cancelled"},{id:"hello"}]});
  expect(await history("&after=stopped")).toMatchObject({turns:[{id:"hello"}]});
  expect(readRemoteHistoryPage).toHaveBeenCalledTimes(1);
  expect(await history("&before=older")).toMatchObject({more:false,turns:[{id:"oldest"}]});
  expect(readRemoteHistoryPage).toHaveBeenLastCalledWith(remote.id, {cursor:"page2",limit:4});
  expect(f.store.workspaceTurnPage("task-a", "stopped").ids).toEqual(["stopped", "older"]);
  expect(f.store.getSession(task)?.remoteSessionId).toBe(remote.id);

  f.store.recordSessionReset(task, "workspace:"+task,
    { ...f.store.getSession(task)!, runtimeKind:"codex", remoteSessionId:"new-thread", permissionMode:"auto" },
    { previousRemoteSessionId:remote.id,sourceRemoteSessionId:remote.id,resetTurnId:null });
  expect(await history()).toMatchObject({more:false,turns:[]});
  expect(readRemoteHistoryPage).toHaveBeenCalledTimes(2);
});

test("Workspace hides every displaced Reset thread but preserves other tasks and original fork sources", async () => {
  const remote = (id: string) => ({ id, title: "Same title", cwd: "/external", source: "cli", status: "idle" as const });
  const f = await fixture({ appServers: new Map([
    ["test-agent", { listRemoteSessions: async () => ({ sessions: ["task-a-remote", "intermediate", "current", "source"].map(remote) }) }],
    ["other", { listRemoteSessions: async () => ({ sessions: [remote("intermediate")] }) }],
  ]) });
  await f.login();
  for (const remoteSessionId of ["intermediate", "current", "current"]) {
    const task = f.store.getSession("task-a")!;
    f.store.recordSessionReset("task-a", task.contextKey,
      { ...task, runtimeKind: "codex", remoteSessionId, permissionMode: "auto" },
      { previousRemoteSessionId: task.remoteSessionId!, sourceRemoteSessionId: "source", resetTurnId: null });
  }
  const groups = (await (await f.get("/tasks?q=Same%20title")).json()).groups;
  const external = groups.find((group: { name: string }) => group.name === "external");
  const entries = (await (await f.get("/tasks?project=" + encodeURIComponent(external.id))).json()).items;
  expect(entries).toHaveLength(2);
  expect(entries).toEqual(expect.arrayContaining([
    expect.objectContaining({ agent: "test-agent", remoteId: "source" }),
    expect.objectContaining({ agent: "other", remoteId: "intermediate" }),
  ]));
});

test("Workspace keeps local and partial external sessions when a server fails or repeats a cursor", async () => {
  const listRemoteSessions = vi.fn(async () => ({ sessions: [{id:"only",source:"cli",cwd:"",status:"idle" as const}], nextCursor:"again" }));
  const f = await fixture({appServers:new Map([
    ["loop", {listRemoteSessions}],
    ["down", {listRemoteSessions:async () => { throw new Error("offline"); }}],
  ])});
  await f.login();
  expect(await (await f.get("/tasks")).json()).toMatchObject({
    groups:[{count:2},{id:"",count:1}],unavailableAgents:["loop","down"],
  });
  expect(listRemoteSessions).toHaveBeenCalledTimes(2);
});

test("home stats count visible and archived tasks with shared turns counted only once", async () => {
  const f = await fixture();
  expect((await f.get("/home-stats",false)).status).toBe(401);
  const firstTaskAt = f.store.getSession("task-a")!.createdAt;
  f.turn("task-a","first");
  f.turn("task-b","branch","first");
  f.turn("hidden-acp","hidden");
  f.store.archiveSession("task-a");
  f.store.createSession({localSessionId:"other",agentName:"another-agent",contextKey:"chat_id:private",
    cwd:path.join(f.cwd,"Documents","Codex","2026-07-01","projectless"),status:"ready"});
  f.store.updateRuntimeSession("other",{runtimeKind:"codex"});
  await f.login();
  expect(await (await f.get("/home-stats")).json()).toEqual({
    firstTaskAt,taskCount:3,turnCount:2,projectCount:1,agentCount:1,
  });
  f.turn("other","another");
  expect(await (await f.get("/home-stats")).json()).toMatchObject({turnCount:3,agentCount:2});
});

test("signed file authority does not expose task metadata or allow mutations", async () => {
  const f = await fixture();
  const signed = new URL(f.viewer.createWorkspaceUrl(f.cwd)!); signed.searchParams.set("api", "tree");
  expect((await fetch(signed)).status).toBe(200);
  expect((await f.get("/tasks", false)).status).toBe(401);
  expect((await f.post("/login", { password: "wrong" }, { Origin: "https://elsewhere.invalid" })).status).toBe(403);
  await f.login();
  expect((await f.get("/task?task=hidden-acp")).status).toBe(404);
  const groups = await (await f.get("/tasks")).json(); expect(groups.groups[0].count).toBe(2);
  const response = await f.post("/operation", { request: randomUUID(), task: "task-a", action: "send", text: "hello" }, { "x-workspace-csrf": "bad" });
  expect(response.status).toBe(403); expect(f.controller.controlSendTaskPrompt).not.toHaveBeenCalled();
  f.setOwner("other-owner"); expect((await f.get("/tasks")).status).toBe(401);
});

test("exposes only the bound Feishu group and caches its name separately from the task title", async () => {
  const f = await fixture();
  const chatId = "oc_workspaceabc", groupContext = `chat_id:${chatId}`;
  f.store.recordChatContext(groupContext, "group");
  f.store.attachSessionToContext(threadContextKey(chatId, "omt_topic"), "task-a");
  f.store.recordChatContext("chat_id:private", "p2p");

  expect((await f.get("/task-feishu-group?task=task-a")).status).toBe(401);
  await f.login();
  const task = async (id: string) => (await (await f.get(`/task?task=${id}`)).json()).task;
  const group = { id: chatId, url: `lark://applink.feishu.cn/client/chat/open?openChatId=${chatId}` };
  expect(await task("task-a")).toMatchObject({ title: "task-a", feishuGroup: group });
  expect(await task("task-b")).not.toHaveProperty("feishuGroup");
  expect(f.getFeishuGroupName).not.toHaveBeenCalled();
  const lookup = await f.get("/task-feishu-group?task=task-a");
  expect(await lookup.json()).toEqual({ group: { ...group, name: "项目讨论群" } });
  f.store.recordChatContext(groupContext, "group");
  expect(await task("task-a")).toMatchObject({ title: "task-a", feishuGroup: { ...group, name: "项目讨论群" } });
  expect((await f.get("/task-feishu-group?task=task-b")).status).toBe(200);
  await f.get("/task-feishu-group?task=task-a");
  expect(f.getFeishuGroupName).toHaveBeenCalledExactlyOnceWith(chatId);
});

test("exposes an existing private chat link without looking up its group name", async () => {
  const f = await fixture();
  const id = "oc_private", context = `chat_id:${id}`;
  f.store.recordChatContext(context, "p2p");
  f.store.attachSessionToContext(context, "task-a");
  await f.login();
  const chat = { id, chatType: "p2p", url: `lark://applink.feishu.cn/client/chat/open?openChatId=${id}` };
  expect((await (await f.get("/task?task=task-a")).json()).task.feishuGroup).toEqual(chat);
  expect(await (await f.get("/task-feishu-group?task=task-a")).json()).toEqual({ group: chat });
  expect(f.getFeishuGroupName).not.toHaveBeenCalled();
});

test("creates a bound Feishu group using the authenticated Workspace owner", async () => {
  const f = await fixture();
  await f.login();
  expect((await f.post("/task-feishu-group", { task: "task-a" }, { "x-workspace-csrf": "bad" })).status).toBe(403);
  expect(f.controller.controlCreateWorkspaceTaskGroup).not.toHaveBeenCalled();
  const response = await f.post("/task-feishu-group", { task: "task-a" });
  expect(response.status).toBe(200);
  const group = { id: "oc_created", name: "已创建的群", url: "lark://applink.feishu.cn/client/chat/open?openChatId=oc_created" };
  expect(await response.json()).toEqual({ group });
  expect(f.controller.controlCreateWorkspaceTaskGroup).toHaveBeenCalledExactlyOnceWith("task-a", "owner");
  expect((await (await f.get("/task?task=task-a")).json()).task.feishuGroup).toEqual(group);
});

test("reveals only entries of a signed project or an authorized directory on the workspace host", async () => {
  const show = vi.fn(async () => {});
  const fileManager = { label: "在访达中显示", show };
  const f = await fixture({ fileManager });
  const url = new URL(f.viewer.createWorkspaceUrl(f.cwd)!);
  const body = { workspace: url.pathname + url.search, entry: "file.txt" };
  expect((await f.post("/reveal", body)).status).toBe(401);
  expect((await f.login()).session.fileManager).toBe(fileManager.label);
  expect(await (await f.get("/session")).json()).toMatchObject({ fileManager: fileManager.label });
  expect((await f.post("/reveal", body, { "x-workspace-csrf": "bad" })).status).toBe(403);
  url.searchParams.set("path", f.root);
  expect((await f.post("/reveal", { ...body, workspace: url.pathname + url.search })).status).toBe(403);
  for (const entry of ["../store.sqlite", ".git/config", f.root]) {
    expect((await f.post("/reveal", { ...body, entry })).status).toBe(403);
  }
  expect(show).not.toHaveBeenCalled();
  expect(await (await f.post("/reveal", body)).json()).toEqual({ fallback: false });
  expect(show).toHaveBeenLastCalledWith(path.join(f.cwd, "file.txt"), true);
  const folder = path.join(f.cwd, "子目录 & 1");
  fs.mkdirSync(folder);
  expect((await f.post("/reveal", { ...body, entry: path.basename(folder) })).status).toBe(200);
  expect(show).toHaveBeenLastCalledWith(folder, true);
  expect(await (await f.post("/reveal", { ...body, entry: "子目录 & 1/gone/deleted.txt" })).json()).toEqual({ fallback: true });
  expect(show).toHaveBeenLastCalledWith(folder, false);
  const extra = path.join(f.root, "other");
  fs.mkdirSync(extra);
  fs.writeFileSync(path.join(extra, body.entry), "different root");
  fs.symlinkSync(extra, path.join(f.cwd, "outside"), "junction");
  expect((await f.post("/reveal", { ...body, entry: "outside/file.txt" })).status).toBe(403);
  const local = await (await f.post("/directory", { address: extra })).json();
  const scoped = { ...body, workspace: "/workspace/directory?local=" + local.id };
  expect((await f.post("/reveal", scoped)).status).toBe(200);
  expect(show).toHaveBeenLastCalledWith(path.join(extra, body.entry), true);
  await f.login();
  expect((await f.post("/reveal", scoped)).status).toBe(404);
  const panel = await (await f.post("/directory-panel", { task: "task-a", action: "open-path", address: extra })).json();
  const fromTask = (task: string) => f.post("/reveal", {
    ...body, workspace: "/workspace/directory?task=" + task + "&directory=" + panel.active,
  });
  expect((await fromTask("task-b")).status).toBe(404);
  expect((await fromTask("task-a")).status).toBe(200);
  expect(show).toHaveBeenLastCalledWith(path.join(extra, body.entry), true);
  expect(show).toHaveBeenCalledTimes(5);
});

test("opens typed local paths at their Git root or ordinary directory within the current login", async () => {
  const f = await fixture();
  const repo = path.join(f.root, "separate-repo"), nested = path.join(repo, "src");
  const plain = path.join(f.root, "Documents", "notes"), file = path.join(plain, "note #1.txt");
  fs.mkdirSync(nested, { recursive: true });
  fs.mkdirSync(plain, { recursive: true });
  execFileSync("git", ["-C", repo, "init", "-q"]);
  fs.writeFileSync(path.join(plain, "..", "package.json"), "{}");
  const tracked = path.join(nested, "source.txt");
  fs.writeFileSync(tracked, "repo content");
  fs.writeFileSync(file, "private note");
  const open = (address: string) => f.post("/directory", { address });
  expect((await open(tracked)).status).toBe(401);
  await f.login();
  expect((await f.post("/directory", { address: tracked }, { "x-workspace-csrf": "invalid" })).status).toBe(403);
  const project = await (await open(tracked)).json();
  expect(project).toMatchObject({ name: "separate-repo", path: repo, entry: "src/source.txt" });
  expect(await (await open(nested)).json()).toEqual({ id: project.id, name: project.name, path: repo });
  const ordinary = await (await open(pathToFileURL(file).href)).json();
  expect(ordinary).toMatchObject({ name: "notes", path: plain, entry: "note #1.txt" });
  expect(await (await open(plain)).json()).toEqual({ id: ordinary.id, name: ordinary.name, path: plain });
  const locate = (address: string) => f.post("/directory", { address, locateDirectory: true });
  expect(await (await locate(nested)).json()).toMatchObject({ id: project.id, path: repo, entry: "src" });
  expect(await (await locate(pathToFileURL(plain).href)).json()).toMatchObject({ path: path.dirname(plain), entry: "notes" });
  expect((await locate(file)).status).toBe(400);
  expect((await open(path.join(repo, ".git", "config"))).status).toBe(403);
  expect((await open(path.join(plain, "missing.txt"))).status).toBe(404);
  const route = "/directory?local=" + ordinary.id;
  expect(await (await f.get(route + "&info=1")).json()).toEqual({ id: ordinary.id, name: ordinary.name, path: plain });
  expect((await f.get(route + "&api=tree", false)).status).toBe(401);
  expect((await (await f.get(route + "&api=tree")).json()).entries).toMatchObject([{ path: "note #1.txt" }]);
  expect((await f.get(route + "&api=file&entry=../../project/file.txt")).status).toBe(403);
  await f.login();
  expect((await f.get(route + "&api=tree")).status).toBe(404);
});

test("resolves home-relative and absolute file addresses on the authenticated host", async () => {
  const f = await fixture();
  const home = path.join(f.root, "mock user"), parent = path.join(home, ".agent-bot", "data");
  fs.mkdirSync(parent, { recursive: true });
  const file = path.join(parent, "device.json");
  fs.writeFileSync(file, '{"fixture":true}');
  const homedir = vi.spyOn(os, "homedir").mockReturnValue(home);
  try {
    const resolve = (address: string) => f.post("/directory", { address });
    const address = "~/.agent-bot/data/device.json";
    expect((await resolve(address)).status).toBe(401);
    await f.login();
    const absolute = await (await resolve(file)).json();
    expect(absolute).toMatchObject({ path: parent, entry: "device.json" });
    for (const shorthand of [address, address.replaceAll("/", "\\")]) {
      const response = await resolve(shorthand);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual(absolute);
    }
    const preview = await f.get(`/directory?local=${absolute.id}&api=file&entry=device.json`);
    expect(preview.status).toBe(200);
    expect((await preview.json()).document).toMatchObject({ kind: "source", text: '{"fixture":true}' });
    expect(await (await resolve(address + ":2")).json()).toEqual({ ...absolute, hash: "#L2" });
    expect(await (await resolve(file + "#L2")).json()).toEqual({ ...absolute, hash: "#L2" });
    fs.writeFileSync(file + "#L2", "literal");
    expect(await (await resolve(file + "#L2")).json()).toEqual({ ...absolute, entry: "device.json#L2" });
    const open = (address: string) => f.post("/directory-panel", { task: "task-a", action: "open-path", address });
    const fromHome = await (await open(address)).json();
    const directory = fromHome.preview.source;
    expect(fromHome).toMatchObject({ tabs: [], active: null, directories: [{ path: parent, id: directory }],
      preview: { entry: "device.json", source: directory } });
    expect(await (await open(file)).json()).toEqual(fromHome);
    const scoped = await f.get(`/directory?task=task-a&directory=${directory}&api=file&entry=device.json`);
    expect((await scoped.json()).document).toMatchObject({ kind: "source", text: '{"fixture":true}' });
    expect((await resolve("~/.agent-bot/data/missing.json")).status).toBe(404);
  } finally { homedir.mockRestore(); }
});

test("recorded directories use the file and Git preview APIs within the authenticated task scope", async () => {
  const f = await fixture();
  const directory = "a".repeat(32), root = path.join(f.root, "other-project");
  fs.mkdirSync(root);
  const git = (...args: string[]) => execFileSync("git", ["-C", root, "-c", "core.hooksPath=/dev/null", "-c", "core.autocrlf=false", ...args], {
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(root, "absent-global-config") },
  });
  git("init", "-q");
  const file = path.join(root, "code.txt");
  fs.writeFileSync(file, "old line\n");
  git("add", "code.txt");
  git("-c", "user.name=Test", "-c", "user.email=test@example.invalid", "commit", "-qm", "initial");
  fs.writeFileSync(file, "new line\n");
  f.store.setTaskMetadata("task-a", "directory", directory, root);
  const route = `/directory?task=task-a&directory=${directory}`;
  expect((await f.get(route + "&api=tree", false)).status).toBe(401);
  await f.login();
  expect((await f.get(route)).status).toBe(404);
  const task = await (await f.get("/task?task=task-a")).json();
  expect(task.task.directories).toEqual([{ id: directory, name: "other-project", path: root }]);
  const tree = await (await f.get(route + "&api=tree")).json();
  expect(tree.entries.map((entry: { path: string }) => entry.path)).toEqual(["code.txt"]);
  const changes = await (await f.get(route + "&api=changes")).json();
  expect(changes.entries).toMatchObject([{ path: "code.txt", worktree: "M" }]);
  const diff = await (await f.get(route + "&api=diff&entry=code.txt")).json();
  const { document } = parseHTML(renderFileDocument(diff.document));
  expect(document.querySelector(".diff-replacement .diff-text")?.textContent).toBe("new line");
  expect(document.querySelector(".diff-deletion .diff-inline-change")?.textContent).toBe("old");
  expect(document.querySelector(".diff-replacement .diff-inline-change")?.textContent).toBe("new");
  const { rawUrl } = await (await f.get(route + "&api=file&entry=code.txt")).json();
  expect(new URL(rawUrl).searchParams.get("directory")).toBe(directory);
  expect((await fetch(rawUrl)).status).toBe(401);
  expect((await f.get(route + "&api=file&entry=../project/file.txt")).status).toBe(403);
  expect((await f.get(route + "&api=terminal")).status).toBe(404);
  expect((await f.get(route.replace("task-a", "task-b") + "&api=tree")).status).toBe(404);
  f.store.removeTaskMetadata("task-a", "directory", directory);
  expect((await f.get(route + "&api=tree")).status).toBe(404);
}, 20_000);

test("subscription quota requires a grant, follows the stored task or draft and tolerates unavailable Agents", async () => {
  const f = await fixture();
  const get = "/agent-quota?task=task-a&agent=other&provider=other";
  expect((await f.get(get)).status).toBe(401);
  await f.login();
  expect((await f.get("/agent-quota?task=hidden-acp")).status).toBe(404);
  expect(f.controller.controlWorkspaceQuota).not.toHaveBeenCalled();
  f.store.updateRuntimeSession("task-a", { modelProvider: "cloud" });
  expect(await (await f.get(get)).json()).toMatchObject({ quota: { plan: "plus" } });
  expect(f.controller.controlWorkspaceQuota).toHaveBeenLastCalledWith("test-agent", "task-a", "cloud");
  f.controller.controlWorkspaceQuota.mockRejectedValueOnce(new Error("private details"));
  expect(await (await f.get("/agent-quota?agent=test-agent&provider=local")).json()).toEqual({ quota: null });
  expect(f.controller.controlWorkspaceQuota).toHaveBeenLastCalledWith("test-agent", undefined, "local");
});

test("stashes survive a fresh login and database reopen, expose summaries only and isolate task and owner", async () => {
  const f = await fixture(), route = "/stashes?task=task-a";
  const item = { action: "save", id: randomUUID(), text: "  first\nsecond  ", files: "test.bin、main.ts",
    attachments: [
      { name: "test.bin", type: "application/octet-stream", preview: false, data: "AP8=" },
      { quote: { kind: "annotation", source: { path: "main.ts", line: "4" }, quote: "run()", note: "why?" },
        anchor: { start: 2, text: "run()" } },
    ] };
  const detail = route + "&id=" + item.id;
  expect((await f.get(route)).status).toBe(401);
  expect((await f.login()).session.serverStashes).toBe(true);
  expect((await f.post(route, item, { "x-workspace-csrf": "expired" })).status).toBe(403);
  expect((await f.post("/stashes?task=hidden-acp", item)).status).toBe(404);
  expect((await f.post(route, { ...item, attachments: [{ ...item.attachments[0], data: "not-base64" }] })).status).toBe(415);
  expect((await f.post(route, item)).status).toBe(200);
  expect((await f.post(route, item)).status).toBe(200);
  expect((await f.post(route, { ...item, text: "conflict" })).status).toBe(409);
  const other = { ...item, id: randomUUID(), text: "", files: "a.png", attachments: [
    { name: "a.png", type: "image/png", data: "iVBORw0KGgo=", preview: true },
  ] };
  expect((await f.post(route, other)).status).toBe(200);
  const reopened = new StateStore(path.join(f.root, "store.sqlite"));
  try {
    expect(reopened.listWorkspaceStashes(JSON.stringify(["owner", "task", "task-a"])).map(row => row.id)).toEqual([other.id, item.id]);
  } finally { reopened.close(); }
  await f.login();
  expect(await (await f.get(route)).json()).toEqual({ entries: [
    { id: other.id, text: "", files: "a.png" }, { id: item.id, text: item.text.trim(), files: item.files },
  ] });
  expect(await (await f.get(detail)).json()).toEqual({ text: item.text, attachments: item.attachments });
  expect((await f.get(detail.replace("task-a", "task-b"))).status).toBe(404);
  expect((await f.post(route, { action: "remove", id: item.id })).status).toBe(200);
  expect((await f.get(detail)).status).toBe(404);
  expect((await (await f.get(route)).json()).entries).toHaveLength(1);
  f.setOwner("another-owner");
  await f.login();
  expect(await (await f.get(route)).json()).toEqual({ entries: [] });
});

test.each([false,true])("moves the selected stashes into a created task, ephemeral=%s", async ephemeral => {
  const temporary = new StateStore(":memory:"), f = await fixture({ temporary });
  await f.login();
  const draft = "/stashes?draft=1&task=task-a" + (ephemeral ? "&ephemeral=1" : "");
  const item = { action: "save", id: randomUUID(), text: "keep", files: "", attachments: [] };
  expect((await f.post(draft, item)).status).toBe(200);
  expect((await f.post(draft, { ...item, id: randomUUID() })).status).toBe(200);
  const input = { request: randomUUID(), agent: "test-agent", sourceTask: "task-a", directory: f.cwd, ephemeral, stashIds: [item.id] };
  const { id } = await (await f.post("/tasks", input)).json();
  expect(await (await f.post("/tasks", input)).json()).toEqual({ id });
  expect((await (await f.get(draft)).json()).entries).toHaveLength(1);
  expect(await (await f.get("/stashes?task=" + id + "&id=" + item.id)).json()).toEqual({ text: "keep", attachments: [] });
  expect(f.store.listWorkspaceStashes(JSON.stringify(["owner","task",id]))).toHaveLength(ephemeral ? 0 : 1);
});

test("temporary Workspace tasks and history are visible across requests but never reach the persistent store", async () => {
  const temporary = new StateStore(":memory:");
  const f = await fixture({ temporary });
  await f.login();
  const input = { request: randomUUID(), agent: "test-agent", title: "Temporary", directory: f.cwd, ephemeral: true };
  expect((await f.post("/tasks", { ...input, ephemeral: "true" })).status).toBe(400);
  const { id } = await (await f.post("/tasks", input)).json();
  expect(id).toMatch(/^sess_tmp_/);
  expect(await (await f.post("/tasks", input)).json()).toEqual({ id });
  expect((await f.post("/tasks", { ...input, ephemeral: false })).status).toBe(409);
  const request = randomUUID();
  // macOS commonly provides a temporary directory under /var, a link to /private/var.
  const alias = path.join(f.root, "linked-tmp");
  fs.symlinkSync(f.cwd, alias, process.platform === "win32" ? "junction" : "dir");
  vi.stubEnv(process.platform === "win32" ? "TEMP" : "TMPDIR", alias);
  const submitted = await f.post("/operation", { task: id, action: "send", request, text: "In memory",
    files: [{ name: "private.txt", data: "YWJj" }] }).finally(() => vi.unstubAllEnvs());
  expect(await submitted.json()).toMatchObject({ status: "accepted" });
  expect(f.store.getSession(id)).toBeUndefined();
  expect(f.store.workspaceRequest(request)).toBeUndefined();
  expect(temporary.workspaceRequest(request)?.status).toBe("accepted");
  const turn = createTurnViewState(id, "tmp-turn", Date.now(), undefined, undefined, f.cwd, "In memory");
  turn.status = "completed";
  turn.finalResponse = "Temporary answer";
  temporary.saveTurnSnapshot(turn.turnId, id, turn);
  temporary.updateRuntimeSession(id, { lastTurnId: turn.turnId, lastTurnStatus: "completed" });
  const page = await (await f.get("/task?task=" + id)).json();
  expect(page).toMatchObject({ task: { id, ephemeral: true }, turns: [{ prompt: "In memory" }] });
  expect(page.turns[0].previewUrl).toBeUndefined();
  const listing = await (await f.get("/tasks?project=" + encodeURIComponent(page.task.project.id))).json();
  expect(listing.items).toEqual(expect.arrayContaining([expect.objectContaining({ id, ephemeral: true }), expect.objectContaining({ id: "task-a" })]));
  expect((await f.post("/turn-action", { task: id, action: "fork", turn: turn.turnId })).status).toBe(409);
  const attachment = f.controller.controlSendTaskPrompt.mock.calls[0]![2]!.files![0]!.filePath;
  expect(attachment).not.toContain(f.images);
  expect(attachment).toBe(fs.realpathSync(attachment));
  expect(fs.readFileSync(attachment, "utf8")).toBe("abc");
  expect(await (await f.get(`/attachment?task=${id}&request=${request}&index=0`)).text()).toBe("abc");
  await f.service.close();
  expect(fs.existsSync(attachment)).toBe(false);
});

test("browses only direct project directories by absolute path, without opening a task or registering a root", async () => {
  const f = await fixture();
  const browse = (address: string, page = 0) => f.post("/project-directories", { address, page });
  const parent = path.join(f.cwd, "project picker");
  fs.mkdirSync(parent);
  for (let i = 0; i <= 100; i++) fs.mkdirSync(path.join(parent, "repo" + i));
  fs.mkdirSync(path.join(parent, ".git"));
  fs.writeFileSync(path.join(parent, "file.txt"), "not a directory");
  expect((await browse(parent)).status).toBe(401);
  await f.login();
  const result = await (await browse(parent)).json();
  expect(result).toMatchObject({ total: 101, totalPages: 2, page: 0 });
  expect(result.entries[2]).toEqual({ name: "repo2", directory: true, path: path.join(parent, "repo2") });
  expect((await (await browse(parent, 1)).json()).entries).toEqual([
    { name: "repo100", directory: true, path: path.join(parent, "repo100") },
  ]);
  expect((await (await browse(result.entries[0].path)).json()).entries).toEqual([]);
  expect((await browse(path.join(parent, ".git"))).status).toBe(403);
  expect((await browse(path.join(parent, "file.txt"))).status).toBe(400);
  expect((await browse("relative")).status).toBe(400);
  expect((await browse(parent, -1)).status).toBe(400);
  const match = async (query?: string) => (await f.post("/project-directories", {
    address: path.join(parent, "repo1") + path.sep + "..", includeFiles: true, query,
  })).json();
  expect((await match()).entries[0]).toEqual({ name: "..", directory: true, path: f.cwd });
  expect((await match("FILE")).entries).toEqual([{ name: "file.txt", directory: false, path: path.join(parent, "file.txt") }]);
  expect((await match("repo100")).entries).toEqual([{ name: "repo100", directory: true, path: path.join(parent, "repo100") }]);
  expect((await match(".git")).entries).toEqual([]);
  expect(f.controller.controlCreateWorkspaceTask).not.toHaveBeenCalled();
});

test("validates all selected projects before creation and opens additional roots separately from the primary", async () => {
  const f = await fixture();
  await f.login();
  const extra = path.join(f.root, "another-project"), last = path.join(f.root, "last-project");
  fs.mkdirSync(extra); fs.mkdirSync(last);
  const input = { request: randomUUID(), agent: "test-agent", directory: f.cwd,
    additionalDirectories: [extra, f.cwd, extra + path.sep, last] };
  expect((await f.post("/tasks", { ...input, directory: undefined })).status).toBe(400);
  expect((await f.post("/tasks", { ...input, additionalDirectories: [extra, "relative"] })).status).toBeGreaterThanOrEqual(400);
  expect(f.controller.controlCreateWorkspaceTask).not.toHaveBeenCalled();
  const response = await f.post("/tasks", input);
  expect(response.status).toBe(201);
  const { id } = await response.json();
  expect((await (await f.post("/tasks", input)).json()).id).toBe(id);
  expect(f.controller.controlCreateWorkspaceTask).toHaveBeenCalledTimes(1);
  expect(f.store.getSession(id)?.cwd).toBe(f.cwd);
  const panel = async () => (await (await f.get("/task?task=" + id)).json()).task.directoryPanel;
  const initial = await panel();
  expect(initial).toMatchObject({ active: null, tabs: [{ path: extra }, { path: last }] });
  expect((await f.post("/directory-panel", { task: id, action: "close", directory: initial.tabs[0].id })).status).toBe(200);
  expect((await panel()).tabs).toMatchObject([{ path: last }]);
  expect(f.store.getTaskMetadata(id, "workspace-create", "additional-projects")).toBe(JSON.stringify([extra, last]));
});

test("validates context variants and passes the selected or standard context to new tasks and clones", async () => {
  const f = await fixture(); await f.login();
  const models = [{ id: "extended", isDefault: true, supportedReasoningEfforts: [{ value: "high" }],
    contextOptions: [
      { id: "standard" as const, modelBackendVariant: "extended__std", contextWindow: 256000 },
      { id: "max" as const, modelBackendVariant: "extended__max", contextWindow: 1000000 },
    ] }];
  f.controller.controlWorkspaceDraftSettings.mockResolvedValue({ permissions:"auto", model: "extended", provider: "local", providers: [], models, thinking: undefined });
  for (const context of [undefined, "extended__max"]) {
    const response = await f.post("/tasks", { request: randomUUID(), agent: "test-agent", directory: f.cwd, model: "extended", context });
    expect(response.status).toBe(201);
    const { id } = await response.json();
    expect(f.store.getSession(id)?.modelBackendVariant).toBe(context ?? "extended__std");
    expect((await (await f.get("/task?task=" + id)).json()).task.context).toBe(context ?? "extended__std");
  }
  expect((await f.post("/tasks", { request: randomUUID(), agent: "test-agent", context: "foreign__max" })).status).toBe(400);
  const implicit = await f.post("/tasks", { request: randomUUID(), agent: "test-agent", context: "extended__max" });
  expect(implicit.status).toBe(201);
  expect(f.store.getSession((await implicit.json()).id)).toMatchObject({ model: "extended", modelBackendVariant: "extended__max" });
  f.controller.controlWorkspaceAgents.mockReturnValue({ agents: [{ name: "test-agent", title: "Test", capabilities: appServerCapabilities }, { name: "other", title: "Other", capabilities: appServerCapabilities }], defaultAgent: "test-agent" });
  const cloned = await f.post("/task-clone", { task: "task-a", request: randomUUID(), agent: "other", model: "extended", context: "extended__max" });
  expect(cloned.status).toBe(201);
  expect(f.controller.controlCloneWorkspaceTask).toHaveBeenCalledWith("task-a", expect.any(String), "owner", "other",
    expect.objectContaining({ modelBackendVariant: "extended__max" }));
});

test("reads draft Provider models and reserves the first Prompt's task once with the selected settings", async () => {
  const f = await fixture();
  await f.login();
  const settings = await f.get("/draft-settings?agent=test-agent");
  expect((await settings.json()).models).toMatchObject([{ id: "model-a" }]);
  const cloudSettings = await f.get("/draft-settings?agent=test-agent&provider=cloud");
  expect(await cloudSettings.json()).toMatchObject({ provider: "cloud", providers: [{ id:"local" }, { id:"cloud" }], models: [{ id:"cloud-model" }] });
  expect(f.controller.controlCreateWorkspaceTask).not.toHaveBeenCalled();
  const request = randomUUID(), input = { request, title: "New task", agent: "test-agent", directory: f.cwd, provider: "cloud", model: "cloud-model", thinking: "high" };
  expect((await f.post("/tasks", { ...input, provider: "unknown" })).status).toBe(400);
  expect((await f.post("/tasks", { ...input, model: "model-a" })).status).toBe(400);
  const created = await f.post("/tasks", input);
  expect(created.status).toBe(201);
  const { id } = await created.json();
  expect((await (await f.post("/tasks", input)).json()).id).toBe(id);
  expect(f.controller.controlCreateWorkspaceTask).toHaveBeenCalledExactlyOnceWith(id, "owner", "New task", "test-agent", f.cwd, "cloud-model", "high", "cloud", undefined, undefined, undefined);
  expect(f.store.getSession(id)?.modelProvider).toBe("cloud");
  expect(f.controller.controlSendTaskPrompt).not.toHaveBeenCalled();
  expect(await (await f.get("/task-settings?task=" + id)).json()).toMatchObject({ model: "cloud-model", thinking: "high", provider: "cloud" });
  expect((await f.post("/task-settings", { task: id, setting: "thinking", value: "high" })).status).toBe(200);
  expect(f.controller.controlTaskSettings).toHaveBeenLastCalledWith(id, "thinking", "high", { quiet: true });
});

test("switches a task's Provider in place and clones to a different Agent once with the requested settings", async () => {
  const f = await fixture();
  await f.login();
  const agents = [{ name: "test-agent", title: "Test Agent" }, { name: "other-agent", title: "Other Agent" }].map(agent => ({ ...agent, capabilities: appServerCapabilities }));
  f.controller.controlWorkspaceAgents.mockReturnValue({ agents, defaultAgent: "test-agent" });
  expect(await (await f.get("/task-settings?task=task-a")).json()).toMatchObject({
    agent: "test-agent", agents, providers: [{ id: "local" }, { id: "cloud" }],
  });
  expect((await f.post("/task-settings", { task: "task-a", setting: "provider", value: "cloud" })).status).toBe(200);
  expect(f.controller.controlTaskSettings).toHaveBeenLastCalledWith("task-a", "provider", "cloud", { quiet: true });
  const input = { task: "task-a", request: randomUUID(), agent: "other-agent", provider: "cloud", model: "cloud-model", thinking: "high" };
  expect((await f.post("/task-clone", { ...input, agent: "test-agent" })).status).toBe(409);
  expect((await f.post("/task-clone", { ...input, request: randomUUID(), provider: "unknown" })).status).toBe(400);
  expect((await f.post("/task-clone", { ...input, request: randomUUID(), model: "model-a" })).status).toBe(400);
  expect((await f.post("/task-clone", { ...input, request: randomUUID(), thinking: "unknown" })).status).toBe(400);
  expect(f.controller.controlCloneWorkspaceTask).not.toHaveBeenCalled();
  const response = await f.post("/task-clone", input);
  expect(response.status).toBe(201);
  const { id } = await response.json();
  expect(await (await f.post("/task-clone", input)).json()).toEqual({ id });
  expect((await f.post("/task-clone", { ...input, model: "model-a" })).status).toBe(409);
  expect(f.controller.controlCloneWorkspaceTask).toHaveBeenCalledExactlyOnceWith("task-a", id, "owner", "other-agent",
    { modelProvider: "cloud", model: "cloud-model", reasoningEffort: "high" });
  expect(f.store.getSession("task-a")?.agentName).toBe("test-agent");
});

test("creates a draft with recorded source settings without requiring a fresh catalog and retains its permission mode on overrides", async () => {
  const f = await fixture();
  await f.login();
  f.store.updateRuntimeSession("task-a", { modelProvider:"source-provider", model:"source-model", reasoningEffort:"high", permissionMode:"confirm" });
  const input = { sourceTask:"task-a", request:randomUUID(), agent:"test-agent", directory:f.cwd,
    provider:"source-provider", model:"source-model", thinking:"high" };
  const created = await f.post("/tasks", input);
  expect(created.status).toBe(201);
  const { id } = await created.json();
  expect(f.controller.controlWorkspaceDraftSettings).not.toHaveBeenCalled();
  expect(f.store.getSession(id)).toMatchObject({ cwd:f.cwd, agentName:"test-agent", modelProvider:"source-provider", model:"source-model",
    reasoningEffort:"high", permissionMode:"confirm" });
  expect(f.store.getSession(id)?.title).toBeUndefined();
  const changed = { ...input, request:randomUUID(), provider:"cloud", model:"cloud-model" };
  expect((await f.post("/tasks", { ...changed, model:"invalid" })).status).toBe(400);
  const override = await f.post("/tasks", changed);
  expect(override.status).toBe(201);
  expect(f.store.getSession((await override.json()).id)).toMatchObject({ modelProvider:"cloud", model:"cloud-model", permissionMode:"confirm" });
});

test("accepts a 50 MiB Workspace attachment and rejects a combined upload one byte larger", async () => {
  const f = await fixture();
  await f.login();
  const limit = 50 * 1024 * 1024;
  const file = { name: "large.bin", data: Buffer.alloc(limit, 0xab).toString("base64") };
  const prompt = { action: "send", task: "task-a", request: randomUUID(), text: "读取文件", files: [file] };
  const rejected = await f.post("/operation", { ...prompt, files: [file, { name: "extra.bin", data: "AQ==" }] });
  expect(rejected.status).toBe(413);
  expect(await rejected.text()).toContain("50 MiB");
  expect(f.controller.controlSendTaskPrompt).not.toHaveBeenCalled();
  const response = await f.post("/operation", prompt);
  expect(await response.json()).toMatchObject({ status: "accepted" });
  const saved = f.controller.controlSendTaskPrompt.mock.calls[0]![2]!.files![0]!;
  expect(fs.statSync(saved.filePath).size).toBe(limit);
  const original = f.turn(prompt.task, "large-attachment");
  original.promptRequestId = prompt.request;
  f.store.saveTurnSnapshot(original.turnId, prompt.task, original);
  const edit = await f.post("/prompt-edit", { task: prompt.task, turn: original.turnId, head: original.turnId,
    request: randomUUID(), text: "重发", attachments: {keepFiles:[0], keepImages:[], files:[{name:"extra.bin", data:"AQ=="}]} });
  expect(edit.status).toBe(413);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledOnce();
}, 30_000);

test("uploads arbitrary file bytes with a Prompt and exposes a task-scoped download in history", async () => {
  const f = await fixture();
  await f.login();
  const request = randomUUID(), contents = Buffer.from([0x00, 0xff, 0xa1, 0x23]);
  const operation = await f.post("/operation", { action: "send", task: "task-a", request, text: "",
    files: [{ name: "..\\sample.bin", data: contents.toString("base64") }] });
  expect(await operation.json()).toMatchObject({ status: "accepted" });
  const [file] = f.controller.controlSendTaskPrompt.mock.calls[0]![2]!.files!;
  expect(file?.fileName).toBe("sample.bin");
  expect(fs.readFileSync(file!.filePath)).toEqual(contents);
  const state = f.turn("task-a", "turn-attachment");
  state.promptRequestId = request;
  f.store.saveTurnSnapshot("turn-attachment", "task-a", state);
  const history = await (await f.get("/task?task=task-a")).json();
  const [attachment] = history.turns[0].promptFiles;
  expect(attachment.name).toBe("sample.bin");
  const route = new URL(attachment.url, f.base).search;
  expect((await f.get("/attachment" + route, false)).status).toBe(401);
  expect((await f.get("/attachment" + route.replace("task-a", "task-b"))).status).toBe(404);
  const download = await f.get("/attachment" + route);
  expect(download.headers.get("content-disposition")).toContain("attachment");
  expect(Buffer.from(await download.arrayBuffer())).toEqual(contents);
});

test("streams authenticated video previews beyond the fourth attachment while retaining original downloads", async () => {
  const f = await fixture();
  await f.login();
  const request = randomUUID(), data = Buffer.from("0123456789").toString("base64");
  const files = ["a.txt", "b.html", "c.bin", "d.jpg", "clip.WEBM"].map(name => ({ name, data }));
  const sent = await f.post("/operation", { action: "send", task: "task-a", request, text: "watch", files });
  expect(await sent.json()).toMatchObject({ status: "accepted" });
  const route = `/attachment?task=task-a&request=${request}&index=4`;
  const preview = route + "&preview=1";
  expect((await f.get(preview, false)).status).toBe(401);
  expect((await f.get(preview.replace("task-a", "task-b"))).status).toBe(404);
  const video = await f.get(preview, true, { Range: "bytes=-3" });
  expect(video.status).toBe(206);
  expect(video.headers.get("content-type")).toBe("video/webm");
  expect(video.headers.get("content-disposition")).toContain("inline");
  expect(video.headers.get("content-range")).toBe("bytes 7-9/10");
  expect(await video.text()).toBe("789");
  expect((await f.get(preview, true, { Range: "bytes=12-" })).status).toBe(416);
  expect((await f.get(preview.replace("index=4", "index=1"))).headers.get("content-disposition")).toContain("attachment");
  const original = await f.get(route);
  expect(original.headers.get("content-disposition")).toContain("attachment");
  expect(await original.text()).toBe("0123456789");
});

test("shows a completed Workspace-only turn without a Feishu delivery status", async () => {
  const f = await fixture();
  await f.login();
  const state = f.turn("task-a", "local-result");
  f.store.saveTurnSnapshot(state.turnId, "task-a", state, "workspace:task-a");
  const { turns } = await (await f.get("/task?task=task-a")).json();
  expect(turns).toHaveLength(1);
  expect(turns[0]).toMatchObject({ id: state.turnId, status: "completed", final: true, workspaceOnly: true });
  expect(turns[0]).not.toHaveProperty("delivered");
});

test("persists directory panel tabs per task across logins and keeps closed-tab file previews available", async () => {
  const f = await fixture();
  const parent = path.join(f.root, "other-project"), notes = path.join(parent, "notes");
  fs.mkdirSync(notes, { recursive: true });
  fs.writeFileSync(path.join(notes, "notes.txt"), "workspace notes");
  execFileSync("git", ["-C", parent, "init", "-q"]);
  f.store.setTaskMetadata("task-a", "directory", "a".repeat(32), parent);
  const change = (input: object, headers?: Record<string, string>) => f.post("/directory-panel", { task: "task-a", ...input }, headers);
  const panel = async (task: string) => (await (await f.get("/task?task=" + task)).json()).task.directoryPanel;
  expect((await change({ action: "open-path", address: notes })).status).toBe(401);
  await f.login();
  expect((await change({ action: "open-path", address: notes }, { "x-workspace-csrf": "invalid" })).status).toBe(403);
  expect((await change({ action: "open-path", address: path.join(parent, ".git") })).status).toBe(403);
  const registered = await (await change({ action: "open-recorded", directory: "a".repeat(32) })).json();
  expect(registered.tabs).toMatchObject([{ path: parent }]);
  const opened = await (await change({ action: "open-path", address: pathToFileURL(notes).href })).json();
  expect(opened.tabs.map((tab: { path: string }) => tab.path)).toEqual([parent, notes]);
  const directory: string = opened.active;
  expect(opened.tabs[1].id).toBe(directory);
  const filePanel = await (await change({ action: "open-path", address: path.join(notes, "notes.txt") + ":1" })).json();
  expect(filePanel).toEqual({ ...opened, preview: { entry: "notes/notes.txt", source: registered.active, hash: "#L1" } });
  expect(await panel("task-a")).toEqual(opened);
  expect(await (await change({ action: "open-path", address: notes })).json()).toEqual(opened);
  expect(await (await change({ action: "open-path", address: f.cwd })).json()).toEqual({ ...opened, active: null });
  expect(await (await change({ action: "activate", directory })).json()).toEqual(opened);
  await f.login();
  expect(await panel("task-a")).toEqual(opened);
  expect(await panel("task-b")).toEqual({ tabs: [], active: null, directories: [] });
  const changes = await (await f.get(`/directory?task=task-a&directory=${directory}&api=changes`)).json();
  expect(changes.entries).toMatchObject([{ path: "notes.txt", untracked: true }]);
  const preview = (task: string) => f.get(`/directory?task=${task}&directory=${directory}&api=file&entry=notes.txt`);
  expect(renderFileDocument((await (await preview("task-a")).json()).document)).toContain("workspace notes");
  expect((await preview("task-b")).status).toBe(404);
  const closed = await (await change({ action: "close", directory })).json();
  expect(closed.tabs).toEqual(registered.tabs);
  expect(closed.active).toBe(registered.active);
  expect(await panel("task-a")).toEqual(closed);
  expect((await preview("task-a")).status).toBe(200);
});

test("keeps rendered HTML inside the authenticated task directory", async () => {
  const f = await fixture();
  const directory = "b".repeat(32), source = "<h1>Task directory preview</h1>";
  const root = path.join(f.cwd, "docs");
  fs.mkdirSync(root);
  fs.writeFileSync(path.join(root, "page.html"), source);
  fs.writeFileSync(path.join(f.cwd, "outside.html"), "<h1>Outside the directory</h1>");
  f.store.setTaskMetadata("task-a", "directory", directory, root);
  await f.login();
  const response = await f.get(`/directory?task=task-a&directory=${directory}&api=file&entry=page.html`);
  expect(response.status).toBe(200);
  const { document: value } = await response.json();
  const frame = parseHTML(renderFileDocument(value)).document.querySelector("iframe")!;
  const target = new URL(frame.getAttribute("src")!, f.base);
  expect(target.pathname).toBe(new URL(f.base + "/directory").pathname);
  expect(target.searchParams.get("directory")).toBe(directory);
  expect(target.searchParams.get("task")).toBe("task-a");
  expect((await f.get("/directory" + target.search, false)).status).toBe(401);
  const rendered = await f.get("/directory" + target.search);
  expect(rendered.status).toBe(200);
  const body = await rendered.text();
  expect(body).toContain("agentbot-workspace-html-links");
  expect(body.endsWith(source)).toBe(true);
  target.searchParams.set("entry", "../outside.html");
  expect((await f.get("/directory" + target.search)).status).toBe(403);
});

test("ends a task directory live stream when its registration is removed", async () => {
  const f = await fixture();
  const directory = "b".repeat(32);
  f.store.setTaskMetadata("task-a", "directory", directory, f.cwd);
  const route = `/directory?task=task-a&directory=${directory}&api=events`;
  expect((await f.get(route, false)).status).toBe(401);
  const { sessionCookie } = await f.login();
  const stream = await fetch(f.base + route, { headers: { Cookie: sessionCookie.split(";")[0]! }, signal: AbortSignal.timeout(5000) });
  expect(stream.status).toBe(200);
  const reader = stream.body!.getReader();
  try {
    const decoder = new TextDecoder();
    let buffered = "";
    while (!buffered.includes("event: ready\n")) {
      const item = await reader.read();
      if (item.done) throw new Error("Task directory live stream ended before ready");
      buffered += decoder.decode(item.value, { stream: true });
    }
    f.store.removeTaskMetadata("task-a", "directory", directory);
    while (!(await reader.read()).done) { /* Allow an in-flight filesystem notification. */ }
    expect((await f.get(route)).status).toBe(404);
  } finally { await reader.cancel(); }
}, 10_000);

test("only saves validated local listener settings with a current session, CSRF token and revision", async () => {
  const restart = vi.fn(), f = await fixture({ networkRestart: restart });
  expect((await f.get("/network-settings")).status).toBe(401);
  expect((await f.login()).session.canManageNetwork).toBe(true);
  const settings = await (await f.get("/network-settings")).json();
  expect(settings).toEqual({ host: "127.0.0.1", allowFrom: "all", revision: expect.any(String) });
  const change = { ...settings, host: "0.0.0.0", allowFrom: "127.0.0.1, 192.168.0.0/24" };
  expect((await f.post("/network-settings", change, { "x-workspace-csrf": "" })).status).toBe(403);
  expect((await f.post("/network-settings", { ...change, logLevel: "debug" })).status).toBe(400);
  expect((await f.post("/network-settings", { ...change, allowFrom: "bad-ip" })).status).toBe(400);
  expect((await f.post("/network-settings", settings)).status).toBe(200);
  expect(restart).not.toHaveBeenCalled();
  expect((await f.post("/network-settings", change)).status).toBe(200);
  expect(await (await f.get("/network-settings")).json()).toMatchObject({ host: change.host, allowFrom: change.allowFrom });
  expect((await f.post("/network-settings", settings)).status).toBe(409);
  expect(restart).toHaveBeenCalledTimes(1);
});

test("an empty direct access policy disables unauthenticated Workspace even on loopback", async () => {
  const f = await fixture({ directAccess: { allowFrom: [] } });
  expect(f.viewer.createWorkspaceEntryUrl()).toBeUndefined();
  expect(f.viewer.createSharedWorkspaceEntryUrl()).toBeUndefined();
  const protocol = await f.get("/protocol");
  expect(protocol.status).toBe(403);
  expect(await protocol.json()).toMatchObject({ code: "direct_access_denied" });
  expect(await (await f.get("/session")).json()).toMatchObject({ available: false });
  expect((await f.post("/login", {})).status).toBe(403);
  expect((await f.get("/tasks")).status).toBe(401);
});

test.each([
  ["loopback", undefined, undefined],
])("logs in automatically through %s with no password while preserving CSRF and origin checks", async (_label, publicBaseUrl, password) => {
  const f = await fixture({ publicBaseUrl }); f.setPassword(password);
  const status = await f.get("/session");
  expect(status.headers.get(WORKSPACE_REVISION_HEADER)).toBe(WORKSPACE_REVISION);
  expect(await status.json()).toEqual({ available: true, auth: "automatic" });
  expect((await f.get("/tasks")).status).toBe(401);
  expect((await f.post("/login", {}, { Origin: "https://other.example.test" })).status).toBe(403);
  expect((await f.post("/login", {}, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  const { session, sessionCookie } = await f.login({});
  expect(session).toMatchObject({ csrf: expect.any(String), auth: "automatic" });
  expect(sessionCookie.includes("; Secure")).toBe(f.origin.startsWith("https:"));
  const renewed = await f.post("/login", {});
  expect(renewed.headers.has("set-cookie")).toBe(false);
  expect(await renewed.json()).toEqual(session);
  const data = await (await f.get("/task?task=task-a")).json();
  expect(new URL(data.task.workspace).origin).toBe(f.origin);
  const operation = { task: "task-a", request: randomUUID(), action: "send", text: "only with CSRF" };
  expect((await f.post("/operation", operation, { "x-workspace-csrf": "" })).status).toBe(403);
  expect(f.controller.controlSendTaskPrompt).not.toHaveBeenCalled();
  expect((await f.post("/logout", {})).status).toBe(200);
  expect((await f.get("/tasks")).status).toBe(401);
});

test("keeps direct listener access on its own origin when a public origin is configured", async () => {
  const f = await fixture({ publicBaseUrl: "https://workspace.example.test/custom" }); f.setPassword();
  const direct = new URL(f.base).origin;
  const r = await requestWithHost(f.base + "/login", "POST", { Origin: direct, "Content-Type": "application/json" }, "{}");
  expect(r.status).toBe(200);
  const cookie = r.headers.get("set-cookie")!.split(";")[0]!;
  expect(r.headers.get("set-cookie")).not.toContain("; Secure");
  const task = await (await requestWithHost(f.base + "/task?task=task-a", "GET", { Cookie: cookie })).json();
  const project = new URL(task.task.workspace);
  expect(project.origin).toBe(direct);
  expect(project.pathname).toBe("/custom/workspace");
  const page = parseHTML(await (await requestWithHost(project.href, "GET", {})).text()).document;
  expect(JSON.parse(page.getElementById("workspace-bootstrap")!.textContent!).workspaceUrl).toBe(project.href);
  expect((await f.get("/tasks", false, { Cookie: cookie })).status).toBe(401);
  expect((await requestWithHost(f.base + "/session", "GET", { Host: "unrecognized.example.test" })).status).toBe(403);
});

test.each([
  { label: "omitted", password: undefined },
  { label: "default", password: DEFAULT_TERMINAL_PASSWORD },
  { label: "custom", password: " 共有密码 " },
])("an embedded terminal uses only the Workspace session with a $label password", async ({ password }) => {
  const f = await fixture(); f.setPassword(password);
  const t = await f.mountTerminal();
  expect((await t.locator()).status).toBe(401);
  const { sessionCookie } = await f.login({});
  expect(sessionCookie).toContain("Path=/;");
  expect((await t.locator({ "Sec-Fetch-Site": "same-site" })).status).toBe(403);
  const link = await t.locator(); expect(link.status).toBe(200);
  const url = new URL((await link.json()).url);
  expect(url.origin).toBe(f.origin);
  expect((await t.getPage(url, { Cookie: "" })).status).toBe(401);
  const page = await t.getPage(url); expect(page.status).toBe(200);
  const document = parseHTML(await page.text()).document;
  // Check the first paint, before the deferred terminal script can change the DOM.
  expect(document.body.dataset.workspace).toBe("true");
  expect(document.querySelector("header, #welcome, button, input[type=password]")).toBeNull();
  expect(document.querySelector('#terminal[tabindex="0"]')?.getAttribute("aria-label")).toBe("终端");
  expect(JSON.parse(document.getElementById("terminal-bootstrap")!.textContent!)).toMatchObject({ workspace: true, directAccess: true });
  expect(page.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  const launch = url.pathname, browserKey = randomBytes(32).toString("hex");
  expect((await t.postTerminal("request", { launch, browserKey }, { Cookie: "" })).status).toBe(401);
  expect((await t.postTerminal("request", { launch, browserKey }, { Origin: "https://elsewhere.invalid" })).status).toBe(403);
  const standalone = new URL(t.terminal.createUrl("00000000-0000-4000-8000-000000000001")!).pathname;
  const commandPage = await t.getPage(new URL(standalone, f.origin));
  expect(commandPage.status).toBe(200);
  expect(parseHTML(await commandPage.text()).document.querySelector("#welcome-connect")?.textContent).toBe("连接");
  const response = await t.postTerminal("request", { launch, browserKey });
  expect(response.status).toBe(200);
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(t.requestApproval).not.toHaveBeenCalled(); expect(t.readJob).not.toHaveBeenCalled(); expect(t.spawn).not.toHaveBeenCalled();
  const access = { ...await response.json(), browserKey };
  expect((await t.postTerminal("status", access, { Cookie: "" })).status).toBe(401);
  const denied = await t.connect(access, "");
  await vi.waitFor(() => expect(denied.messages[0]?.type).toBe("error"));
  expect(t.spawn).not.toHaveBeenCalled();
  const connected = await t.connect(access);
  await vi.waitFor(() => expect(connected.messages[0]).toMatchObject({ type: "ready", cwd: f.cwd }));
  expect(t.spawn).toHaveBeenCalledOnce();
  const resumed = await t.connect(access);
  await vi.waitFor(() => expect(resumed.messages[0]).toMatchObject({ type: "ready", replay: true }));
  expect(t.spawn).toHaveBeenCalledOnce();
  const secondUrl = new URL((await (await t.locator(undefined,"fedcba9876543210")).json()).url);
  expect(secondUrl.pathname).not.toBe(launch);
  const secondKey = randomBytes(32).toString("hex");
  const second = await t.postTerminal("request",{launch:secondUrl.pathname,browserKey:secondKey});
  expect(second.status).toBe(200);
  const secondSocket = await t.connect({...await second.json(),browserKey:secondKey});
  await vi.waitFor(() => expect(secondSocket.messages[0]?.type).toBe("ready"));
  expect(t.spawn).toHaveBeenCalledTimes(2);
  const otherLogin = await f.post("/login", {}, { Cookie: "" });
  expect(otherLogin.status).toBe(200);
  const otherCookie = otherLogin.headers.get("set-cookie")!.split(";")[0]!;
  expect((await t.postTerminal("status", access, { Cookie: otherCookie })).status).toBe(401);
  expect((await f.post("/logout", {})).status).toBe(200);
  await vi.waitFor(() => expect(resumed.messages.at(-1)).toMatchObject({ type: "exit", clear: true }));
  await vi.waitFor(() => expect(secondSocket.messages.at(-1)).toMatchObject({type:"exit",clear:true}));
  expect(t.pty.kill).toHaveBeenCalledTimes(2);
  expect((await t.postTerminal("status", access)).status).toBe(401);
});

test("safe restart ignores idle shells and waits for Workspace terminal commands and shutdown", async () => {
  const f = await fixture();
  await f.login();
  let scheduler: SafeRestartScheduler;
  const t = await f.mountTerminal(() => !scheduler.restarting);
  const onReady = vi.fn();
  scheduler = new SafeRestartScheduler({
    readActivity: () => {
      const terminalBlockers = t.terminal.listRestartBlockers();
      return { runningSessions: 0, pendingFinalDeliveries: 0, activeTerminals: terminalBlockers.length, terminalBlockers };
    },
    onReady, quietPeriodMs: 60_000, pollIntervalMs: 20,
  });
  let finishSpawn: ((pty: typeof t.pty) => void) | undefined;
  try {
    scheduler.schedule("test restart");
    await vi.waitFor(() => expect(scheduler.status?.phase).toBe("countdown"));
    const link = await t.locator();
    expect(link.status).toBe(200);
    const launch = new URL((await link.json()).url).pathname;
    const browserKey = randomBytes(32).toString("hex");
    const access = await t.postTerminal("request", { launch, browserKey });
    expect(access.status).toBe(200);
    t.spawn.mockImplementationOnce(() => new Promise(resolve => { finishSpawn = resolve; }));
    const grant = { ...await access.json(), browserKey };
    const connection = await t.connect(grant);
    await vi.waitFor(() => expect(scheduler.status).toMatchObject({
      phase: "waiting_tasks", activity: { activeTerminals: 1, terminalBlockers: [{ state: "starting" }] },
    }));
    finishSpawn!(t.pty);
    await vi.waitFor(() => expect(connection.messages[0]).toMatchObject({ type: "ready", cwd: f.cwd }));
    await vi.waitFor(() => expect(scheduler.status).toMatchObject({
      phase: "waiting_tasks", activity: { activeTerminals: 1, terminalBlockers: [{ state: "running" }] },
    }));
    t.setCommandStatus("idle");
    expect(await (await t.postTerminal("status", grant)).json()).toMatchObject({state:"running", commandStatus:"idle"});
    connection.ws.send(JSON.stringify({ type: "visibility", foreground: true }));
    await vi.waitFor(() => expect(t.terminal.listActiveTerminals()[0]).toMatchObject({ foreground: true, command: { status: "idle" } }));
    await vi.waitFor(() => expect(scheduler.status).toMatchObject({ phase: "countdown", activity: { activeTerminals: 0 } }));
    connection.ws.send(JSON.stringify({ type: "input", data: "example\r" }));
    await vi.waitFor(() => expect(scheduler.status).toMatchObject({ phase: "waiting_tasks", activity: { activeTerminals: 1 } }));
    t.setCommandStatus("running");
    expect(await (await t.postTerminal("status", grant)).json()).toMatchObject({state:"running", commandStatus:"running"});
    const closed = await t.postTerminal("close", grant);
    expect(closed.status).toBe(200);
    expect(await closed.json()).toMatchObject({ state: "closed" });
    expect(t.pty.kill).toHaveBeenCalledOnce();
    await vi.waitFor(() => expect(scheduler.status).toMatchObject({
      phase: "waiting_tasks", activity: { activeTerminals: 1, terminalBlockers: [{ state: "closing" }] },
    }));
    t.exit();
    await vi.waitFor(() => expect(scheduler.status).toMatchObject({ phase: "countdown", activity: { activeTerminals: 0 } }));
    expect(onReady).not.toHaveBeenCalled();
  } finally {
    finishSpawn?.(t.pty);
    scheduler.cancel();
  }
});

test("a terminal locator cannot survive a changed owner or a replaced project root", async () => {
  const f = await fixture(); f.setPassword();
  const t = await f.mountTerminal(); await f.login({});
  const url = new URL((await (await t.locator()).json()).url);
  const launch = { launch: url.pathname, browserKey: randomBytes(32).toString("hex") };
  f.setOwner("new-owner");
  expect((await t.postTerminal("request", launch)).status).toBe(401);
  await f.login({});
  expect((await t.postTerminal("request", launch)).status).toBe(401);
  const newUrl = new URL((await (await t.locator()).json()).url);
  const moved = path.join(f.root, "moved"); fs.renameSync(f.cwd, moved);
  fs.symlinkSync(moved, f.cwd, process.platform === "win32" ? "junction" : "dir");
  const rejected = await t.postTerminal("request", { ...launch, launch: newUrl.pathname });
  expect(rejected.ok).toBe(false); expect(await rejected.text()).toContain("根目录已改变");
  expect(t.spawn).not.toHaveBeenCalled();
});

test("local trust is independent of legacy password configuration and fails closed without an owner", async () => {
  const f = await fixture(); await f.login();
  f.setPassword("custom-password");
  expect((await f.get("/tasks")).status).toBe(200);
  expect(await (await f.get("/session")).json()).toMatchObject({ available: true, auth: "automatic" });
  f.setOwner();
  expect((await f.get("/tasks")).status).toBe(401);
  expect(await (await f.get("/session")).json()).toMatchObject({ available: false, auth: "disabled" });
});

test.each(["http://192.168.4.20:1423/work", "https://workspace.example.test/work"])("requires cloud authentication for %s", async publicBaseUrl => {
  const f = await fixture({ publicBaseUrl });
  expect(await (await f.get("/session")).json()).toMatchObject({ available: false, auth: "disabled" });
  const login = await f.post("/login", {});
  expect(login.status).toBe(403);
  expect(await login.json()).toMatchObject({ code: "direct_access_denied" });
  expect((await f.get("/tasks")).status).toBe(401);
});

test("pages the prompt directory on the active branch without sending tool details", async () => {
  const f = await fixture();
  const first = f.turn("task-a","first");
  f.store.saveTurnSnapshot(first.turnId,"task-a",{...first,completedAt:undefined,durationMs:8500});
  f.turn("task-a","sibling","first");
  const turn = f.turn("task-a","latest","first");
  turn.completedAt = turn.startedAt + 90_000;
  turn.activities = [{ kind:"user", id:"followup", text:"more", localImagePaths:["secret.png"] }];
  turn.finalResponse = "a".repeat(300);
  f.store.saveTurnSnapshot(turn.turnId,"task-a",turn);
  f.turn("task-b","private");
  const route = "/task-prompts?task=task-a";
  expect((await f.get(route)).status).toBe(401);
  await f.login();
  const page = await (await f.get(route)).json();
  expect(page).toMatchObject({more:false,turns:[
    {id:"latest",status:"completed",completedAt:turn.completedAt,answer:"a".repeat(240),prompts:[
      {row:"prompt",text:"prompt-latest"},{row:"activity:followup",text:"more",images:true},
    ]},
    {id:"first",status:"completed",completedAt:first.startedAt + 8500},
  ]});
  expect(JSON.stringify(page)).not.toContain("secret.png");
  await f.store.visitWorkspaceMessages([f.store.getSession("task-a")!], () => {}, () => false);
  expect(await (await f.get(route)).json()).toEqual(page);
  f.store.saveTurnSnapshot(turn.turnId,"task-a",{...turn,finalResponse:"changed"});
  expect((await (await f.get(route)).json()).turns[0].answer).toBe("changed");
  expect((await (await f.get(route+"&before=latest")).json()).turns).toEqual([expect.objectContaining({id:"first"})]);
  expect((await f.get(route+"&before=private")).status).toBe(409);
});

test("finds full answers and follow-ups within the selected branch without returning conversation text", async () => {
  const f = await fixture();
  const root = f.turn("task-a","root");
  f.store.saveTurnSnapshot(root.turnId,"task-a",{...root,prompt:"Needle",finalResponse:"[link](https://example.org/needle)"});
  const sibling = f.turn("task-a","sibling","root");
  f.store.saveTurnSnapshot(sibling.turnId,"task-a",{...sibling,prompt:"needle"});
  const latest = f.turn("task-a","latest","root");
  f.store.saveTurnSnapshot(latest.turnId,"task-a",{...latest,
    activities:[{kind:"user",id:"steer:workspace:extra",text:"Needles"},{kind:"assistant",id:"note",text:"needle"}],
    finalResponse:"Long introduction. ".repeat(60)+"**Need**le and `needle`.",
  });
  const route = "/task-prompts?task=task-a&find=needle";
  expect((await f.get(route)).status).toBe(401);
  await f.login();
  const search = async (suffix = "") => (await f.get(route+suffix)).json();
  const matches = [
    {turn:"latest",row:"answer",count:2},{turn:"latest",row:"steer:extra",count:1},{turn:"root",row:"prompt",count:1},
  ];
  expect(await search()).toEqual({matches});
  await f.store.visitWorkspaceMessages([f.store.getSession("task-a")!], () => {}, () => false);
  expect(await search()).toEqual({matches});
  expect(await search("&matchCase=1")).toEqual({matches:[{turn:"latest",row:"answer",count:1}]});
  expect(await search("&wholeWord=1")).toEqual({matches:[matches[0],matches[2]]});
  expect(await search("&before=latest")).toEqual({matches:[matches[2]]});
  f.store.saveTurnSnapshot(latest.turnId,"task-a",{...latest,status:"running",assistantText:"needle",finalResponse:undefined});
  expect(await search()).toEqual({matches:[matches[2]]});
});

test("pages the current branch without including reset siblings and protects turn details", async () => {
  const f = await fixture({ storageBytes: 12 * 1024 * 1024 }); const time = Date.now();
  for (let i = 0; i < 24; i++) f.turn("task-a", `turn-${i}`, i ? `turn-${i-1}` : undefined, "completed", time+i);
  const previous = f.store.getTurnSnapshot("turn-23") as TurnViewState;
  f.store.saveTurnSnapshot(previous.turnId, "task-a", { ...previous, tokenUsageTotalCumulative: 1_250_000 });
  const abandoned = f.turn("task-a", "abandoned", "turn-23", "completed", time+25);
  f.store.saveTurnSnapshot(abandoned.turnId, "task-a", { ...abandoned, tokenUsageTotalCumulative: 16_000_000 });
  f.turn("task-a", "new-branch", "turn-23", "failed", time+26);
  f.turn("task-b", "private-other", undefined, "completed", time+27);
  await f.login();
  const data = await (await f.get("/task?task=task-a")).json();
  expect(data.turns).toHaveLength(20); expect(data.more).toBe(true);
  expect(data.task.metrics).toEqual({turnCount:25,totalTokens:1_250_000,storageSize:"12 MB"});
  expect(JSON.parse(f.store.getTaskMetadata("task-a", "task-metrics", "task-a-remote")!))
    .toEqual({head:"new-branch",turnCount:25,totalTokens:1_250_000,storageBytes:12 * 1024 * 1024});
  expect(data.turns.at(-1).id).toBe("new-branch");
  expect(data.turns.some((turn: { id: string }) => turn.id === "abandoned")).toBe(false);
  const html = rendered(data.turns.at(-2).answer) as string;
  expect(html).toContain('<strong>answer</strong>'); expect(html).toContain('data-chat-file="file.txt"');
  expect(html).toContain('data-tooltip="file.txt:1"');
  expect(html).not.toMatch(/<script>|<img/u);
  const older = await (await f.get(`/task?task=task-a&before=${data.turns[0].id}`)).json();
  expect(older.turns[0].id).toBe("turn-0"); expect(older.more).toBe(false);
  const nearby = await (await f.get("/task?task=task-a&after=turn-1&initial=1")).json();
  expect(nearby.turns.map((t: {id:string}) => t.id)).toEqual(["turn-2","turn-3","turn-4","turn-5"]);
  expect(nearby.more).toBe(true);
  expect(older.task.metrics).toEqual(data.task.metrics);
  expect((await f.get("/detail?task=task-a&turn=private-other")).status).toBe(404);
  expect((await f.get("/detail?task=task-a&turn=abandoned")).status).toBe(404);
});

test("HTML under a directory opened without a task can use that directory, never a client-selected project", async () => {
  const f = await fixture();
  fs.mkdirSync(path.join(f.cwd, "pages"));
  fs.writeFileSync(path.join(f.cwd, "pages", "a.html"), '<img src="../shared.png"><img src="../../private.png">');
  fs.writeFileSync(path.join(f.cwd, "shared.png"), "shared");
  fs.writeFileSync(path.join(f.root, "private.png"), "secret");
  await f.login();
  const { id } = await (await f.post("/directory", { address: f.cwd })).json();
  const route = "/directory?local=" + id + "&api=render-html&entry=pages/a.html&project=" + encodeURIComponent(f.root);
  const html = await (await f.get(route)).text();
  expect(html).toContain(Buffer.from("shared").toString("base64"));
  expect(html).not.toContain(Buffer.from("secret").toString("base64"));
});

test("task HTML outside the project loads only its own subtree and the task project", async () => {
  const f = await fixture();
  const outside = path.join(f.root, "other-worktree", "docs");
  fs.mkdirSync(path.join(outside, "images"), { recursive: true });
  const file = path.join(outside, "index.html");
  fs.writeFileSync(path.join(f.cwd, "app.png"), "project-image");
  fs.writeFileSync(path.join(outside, "images", "ok.png"), "child-image");
  fs.writeFileSync(path.join(outside, "..", "private.png"), "private-image");
  fs.writeFileSync(file, '<img src="/app.png"><img src="./images/ok.png"><img src="../private.png">');
  await f.login();
  const { id } = await (await f.post("/directory", { address: file, task: "task-a" })).json();
  const route = "/directory?task=task-a&directory=" + id + "&api=render-html&entry=index.html";
  const html = await (await f.get(route)).text();
  expect(html).toContain(Buffer.from("project-image").toString("base64"));
  expect(html).toContain(Buffer.from("child-image").toString("base64"));
  expect(html).not.toContain(Buffer.from("private-image").toString("base64"));
  expect((await f.get(route.replace("task-a", "task-b"))).status).toBe(404);
  const dynamic = route + "&htmlKind=image&htmlAsset=";
  expect((await f.get(dynamic + "images/ok.png")).status).toBe(200);
  expect((await f.get(dynamic + "../private.png")).status).toBe(404);
  expect((await f.get(dynamic.replace("task-a", "task-b") + "images/ok.png")).status).toBe(404);
});

test("renders sibling worktree file links with their source line for the workspace sidebar", async () => {
  const f = await fixture();
  const file = path.join(f.root, "other-worktree", "src", "runtime_limits.h");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "\n".repeat(5) + "constexpr int kRuntimeLimit = 42;\n");
  const state = f.turn("task-a", "external-file-answer");
  state.finalResponse = "[runtime_limits.h](" + pathToFileURL(file).pathname + ":6) [git internals](.git/config)";
  f.store.saveTurnSnapshot(state.turnId, "task-a", state);
  await f.login();
  const data = await (await f.get("/task?task=task-a")).json();
  const { document } = parseHTML(rendered(data.turns[0].answer));
  const links = document.querySelectorAll("a");
  expect(links[0]?.getAttribute("data-chat-file")).toBe(file);
  const fileUrl = new URL(links[0]!.getAttribute("href")!);
  expect(fileUrl.pathname).toMatch(/\/preview\/[A-Za-z0-9_-]+$/u);
  expect(path.resolve(fileUrl.searchParams.get("path")!)).toBe(file);
  expect(fileUrl.hash).toBe("#L6");
  expect(links[1]?.getAttribute("href")).toBeNull();

  const resolved = await f.post("/directory", { address: file, task: "task-a" });
  expect(resolved.status).toBe(200);
  const { id, entry } = await resolved.json();
  expect(entry).toBe("runtime_limits.h");
  await f.login();
  const route = "/directory?task=task-a&directory=" + id;
  const restored = await (await f.get("/task?task=task-a")).json();
  expect(restored.task.directoryPanel.directories).toContainEqual({ id, name: "src", path: path.dirname(file) });
  expect(restored.task.directoryPanel.tabs).toEqual([]);
  expect((await f.get(route.replace("task-a", "task-b") + "&api=file&entry=" + entry)).status).toBe(404);
  const preview = await (await f.get(route + "&api=file&entry=" + entry)).json();
  expect(parseHTML(renderFileDocument(preview.document)).document.querySelector("#L6 .line-text")?.textContent).toBe("constexpr int kRuntimeLimit = 42;");
});

test("identifies the exact fork source across history pages and later turns in either task", async () => {
  const f = await fixture();
  f.turn("task-a", "root");
  f.turn("task-a", "point", "root");
  f.store.audit("chat_id:private", "session_forked", {
    sourceLocalSessionId: "task-a", sourceRemoteSessionId: "task-a-remote", sourceTurnId: "point",
    sourceTurnPrompt: "not part of the source label", forkedLocalSessionId: "task-b",
  });
  f.store.updateRuntimeSession("task-b", { lastTurnId: "point", lastTurnStatus: "completed" });
  await f.login();
  const read = async (task: string) => (await f.get("/task?task=" + task)).json();
  expect((await read("task-a")).task.forkSource).toBeUndefined();
  const fresh = await read("task-b");
  expect(fresh.task.forkSource).toEqual({ turn: "point", task: "task-a", title: "task-a" });
  expect(fresh.turns.at(-1).id).toBe("point");
  f.turn("task-a", "source-next", "point");
  f.turn("task-b", "branch-next", "point");
  f.store.updateRuntimeSession("task-a", { title: "原会话" });
  const branch = await read("task-b");
  expect(branch.task.forkSource).toEqual({ turn: "point", task: "task-a", title: "原会话" });
  expect(branch.turns.map((turn: { id: string }) => turn.id)).toEqual(["root", "point", "branch-next"]);
  const older = await read("task-b&before=branch-next");
  expect(older.task.forkSource).toEqual(branch.task.forkSource);
  expect(older.turns.at(-1).id).toBe("point");
});

test("uses the external fork source from the catalogue without fetching a remote history or guessing a task", async () => {
  const remote = { id: "desktop", title: "Desktop chat", cwd: "/external", source: "vscode", status: "idle" as const };
  const readRemoteHistoryPage = vi.fn(async () => ({ turns: [] }));
  const f = await fixture({ appServers: new Map([["test-agent", {
    listRemoteSessions: async () => ({ sessions: [remote] }), readRemoteHistoryPage,
  }]]) });
  f.turn("task-b", "inherited");
  f.store.audit("chat_id:private", "session_forked", {
    sourceRemoteSessionId: remote.id, sourceTurnId: "inherited", forkedLocalSessionId: "task-b",
  });
  await f.login();
  const readSource = async () => (await (await f.get("/task?task=task-b")).json()).task.forkSource;
  expect(await readSource()).toEqual({ turn: "inherited", title: remote.id });
  await f.get("/tasks");
  expect(await readSource()).toEqual({ turn: "inherited", title: remote.title, task: expect.stringMatching(/^app_/) });
  expect(readRemoteHistoryPage).not.toHaveBeenCalled();
});

test("pages the removed turns from repeated resets separately from the current branch", async () => {
  const f = await fixture(), time = Date.now() - 60_000;
  f.turn("task-a", "root", undefined, "completed", time);
  for (let i = 0; i < 21; i++) {
    f.turn("task-a", `old-${i}`, i ? `old-${i - 1}` : "root", i === 20 ? "failed" : "completed", time + i + 1);
  }
  f.store.saveTurnRuntimeOrigin("old-20","task-a","test-agent","original");
  f.store.audit("chat_id:private", "session_reset_to_turn", {
    localSessionId:"task-a", resetTurnId:"root", previousRemoteSessionId:"original", forkedRemoteSessionId:"second",
  });
  f.turn("task-a", "kept", "root", "completed", time + 30);
  f.turn("task-a", "unrelated-failure", "root", "failed", time + 32);
  f.turn("task-a", "removed-again", "kept", "cancelled", time + 31);
  f.store.recordSessionReset("task-a", "chat_id:private", {
    localSessionId:"task-a",runtimeKind:"codex",remoteSessionId:"third",agentName:"test-agent",cwd:f.cwd,permissionMode:"auto",
  }, {previousRemoteSessionId:"second",sourceRemoteSessionId:"second",resetTurnId:"kept",workspaceEditRequest:"edit"});
  f.turn("task-a", "current", "kept", "completed");
  f.turn("task-b", "other-task", undefined, "completed", time + 32);
  await f.login();
  const { removedHistory, turns } = await (await f.get("/task?task=task-a")).json();
  expect(turns.map((item: { id: string }) => item.id)).toEqual(["root", "kept", "current"]);
  expect(removedHistory).toMatchObject([{anchor:"root",count:21},{anchor:"kept",count:1}]);
  const url = `/reset-history?task=task-a&revision=${removedHistory[0].revision}`;
  expect((await f.get(url, false)).status).toBe(401);
  const first = await (await f.get(url)).json();
  expect(first.turns).toHaveLength(20);
  expect(first.turns[0]).toMatchObject({ id: "old-0", removed: true });
  expect(first.next).toBe("old-19");
  const last = await (await f.get(`${url}&after=${first.next}`)).json();
  expect(last.turns).toMatchObject([{ id: "old-20", status: "failed", removed: true }]);
  expect(last.next).toBeUndefined();
  const latest = `/reset-history?task=task-a&revision=${removedHistory[1].revision}`;
  expect((await (await f.get(latest)).json()).turns).toMatchObject([{id:"removed-again",status:"cancelled",removed:true}]);
  expect((await f.get(latest+"&after=old-19")).status).toBe(409);
  expect((await f.get("/detail?task=task-a&turn=unrelated-failure")).status).toBe(404);
  expect((await f.get("/answer?task=task-a&turn=old-0")).status).toBe(200);
  expect((await f.get("/detail?task=task-a&turn=old-0")).status).toBe(200);
  expect((await f.get("/detail?task=task-a&turn=other-task")).status).toBe(404);
  expect((await f.post("/turn-action", { task: "task-a", turn: "old-0", action: "reset" })).status).toBe(404);
});

test("loads a short initial task page through both focus and HTTP and retains older history", async () => {
  const f = await fixture(), now = Date.now();
  const ids = Array.from({length: 12}, (_, index) => "entry-"+index);
  for (const [index, id] of ids.entries()) f.turn("task-a", id, ids[index-1], "completed", now+index);
  await f.login();
  const readTurn = vi.spyOn(f.store, "workspaceTurnText");
  const initial = await (await f.get("/task?task=task-a&initial=1")).json();
  expect(initial).toMatchObject({head: "entry-11", more: true});
  expect(initial.turns.map(({ id }: { id: string }) => id)).toEqual(ids.slice(-4));
  expect(readTurn).toHaveBeenCalledTimes(4);
  const older = await (await f.get("/task?task=task-a&before=entry-8")).json();
  expect(older.turns.map(({ id }: { id: string }) => id)).toEqual(ids.slice(0, -4));
  expect(older.more).toBe(false);
  const page = randomUUID(), reader = (await f.get(`/events?page=${page}`)).body!.getReader();
  try {
    await reader.read();
    const focused = await (await f.post("/focus", { page, task: "task-a", generation: 1, anchor: "entry-6", initial: true })).json();
    expect(focused).toMatchObject({head: "entry-11", anchored: true, more: true, generation: 1});
    expect(focused.turns.map(({ id }: { id: string }) => id)).toEqual(ids.slice(3, 7));
  } finally { await reader.cancel(); }
});

test("pages newer turns from the anchor in order through count and byte limits", async () => {
  const f = await fixture(), time = Date.now();
  const ids = Array.from({ length: 48 }, (_, index) => `turn-${index}`);
  for (const [index, id] of ids.entries()) {
    const turn = f.turn("task-a", id, ids[index-1], "completed", time+index);
    if (index >= 22 && index <= 37) {
      turn.finalResponse = "中".repeat(47_000);
      f.store.saveTurnSnapshot(id, "task-a", turn);
    }
  }
  f.turn("task-a", "unused-sibling", ids[20], "completed", time+48);
  f.store.updateRuntimeSession("task-a", { lastTurnId: ids.at(-1) });
  f.turn("task-b", "other-task");
  await f.login();
  const initial = await (await f.get("/task?task=task-a&anchor=turn-1")).json();
  expect(initial).toMatchObject({ head: "turn-47", anchored: true, more: false });
  expect(initial.turns.map((turn: { id: string }) => turn.id)).toEqual(ids.slice(0, 2));
  const loaded = initial.turns.map((turn: { id: string }) => turn.id) as string[];
  let sawByteLimit = false;
  for (let page = 0; page < 20 && loaded.at(-1) !== initial.head; page++) {
    const response = await f.get(`/task?task=task-a&after=${loaded.at(-1)}`);
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.turns.length).toBeGreaterThan(0);
    expect(data.turns.length).toBeLessThanOrEqual(20);
    if (data.more && data.turns.length < 20) sawByteLimit = true;
    loaded.push(...data.turns.map((turn: { id: string }) => turn.id));
    expect(data.more).toBe(loaded.at(-1) !== initial.head);
  }
  expect(loaded).toEqual(ids);
  expect(sawByteLimit).toBe(true);
  expect(await (await f.get("/task?task=task-a&after=turn-47")).json()).toMatchObject({ turns: [], more: false });
  expect((await f.get("/task?task=task-a&after=unused-sibling")).status).toBe(409);
  expect((await f.get("/task?task=task-a&after=other-task")).status).toBe(409);
  expect((await f.get("/task?task=task-a&after=turn-1&before=turn-2")).status).toBe(400);
});

test("visualize renders a signed standalone interactive fragment only inside the authenticated task sandbox", async () => {
  const f = await fixture();
  const turn = f.turn("task-a", "visualization");
  const entry = path.join(f.cwd, "图表 & data.html").replaceAll("\\", "/");
  fs.writeFileSync(entry, '<div id="sample"></div><script>document.getElementById("sample").textContent = "ready"</script>');
  const marker = "\uE200visualize\uE202" + JSON.stringify({ path: entry, title: 'Chart" onload="bad()', mode: "wide" }) + "\uE201";
  turn.finalResponse = ["Before", marker, "After"].join("\n");
  f.store.saveTurnSnapshot(turn.turnId, "task-a", turn);
  await f.login();
  const { answer } = (await (await f.get("/task?task=task-a")).json()).turns[0];
  const markup = rendered(answer);
  const { document } = parseHTML(markup);
  expect(markup).not.toContain("\uE200");
  expect(markup).not.toContain("<script");
  expect([...document.querySelectorAll("p")].map(p => p.textContent)).toEqual(["Before", "After"]);
  const frame = document.querySelector("iframe.workspace-visualization.wide")!;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.hasAttribute("onload")).toBe(false);
  const url = new URL(frame.getAttribute("src")!, f.base);
  expect(url.searchParams.get("entry")).toBe(entry);
  expect(renderMarkdownDocument(answer, url => "/device" + url)).toContain('src="/device/workspace/visualization?');
  expect((await f.get("/visualization" + url.search, false)).status).toBe(401);
  const response = await f.get("/visualization" + url.search);
  expect(response.status).toBe(200);
  const csp = response.headers.get("content-security-policy");
  expect(csp).toContain("sandbox allow-scripts");
  expect(csp).not.toContain("allow-same-origin");
  expect(csp).toContain("connect-src 'none'");
  const html = await response.text();
  expect(html).toContain('document.getElementById("sample")');
  expect(html).toContain("window.openai");
  expect(html).not.toContain(entry);
  for (const [key, value] of [["entry", path.join(f.cwd, "other.html")], ["task", "task-b"], ["proof", "x".repeat(43)]] as const) {
    const changed = new URL(url);
    changed.searchParams.set(key, value);
    expect((await f.get("/visualization" + changed.search)).status).toBe(403);
  }
  fs.writeFileSync(entry, Buffer.alloc(1024 * 1024 + 1, 65));
  expect((await f.get("/visualization" + url.search)).status).toBe(404);
  fs.unlinkSync(entry);
  expect(await (await f.get("/visualization" + url.search)).text()).toContain("图表暂时无法预览");
});

test("visualize keeps examples literal and refuses non-project, non-HTML and untrusted frame sources", async () => {
  const f = await fixture();
  const turn = f.turn("task-a", "viz-examples");
  const marker = (entry: string) => "\uE200visualize\uE202" + JSON.stringify({path: entry}) + "\uE201";
  const example = marker(path.join(f.cwd, "example.html"));
  turn.finalResponse = ["~~~text", example, "~~~", "", marker(path.resolve(f.cwd, "..", "outside.html")),
    marker(path.join(f.cwd, "file.txt")), marker("https://example.com/test.html"), marker("relative.html")].join("\n");
  f.store.saveTurnSnapshot(turn.turnId, "task-a", turn);
  await f.login();
  const { answer } = (await (await f.get("/task?task=task-a")).json()).turns[0];
  expect(answer.visualizations).toBeUndefined();
  const { document } = parseHTML(rendered(answer));
  expect(document.querySelector("pre")?.textContent).toContain(example);
  expect(document.querySelector("iframe")).toBeNull();
  expect(document.querySelectorAll(".visualization-unavailable")).toHaveLength(4);
  expect(renderMarkdownDocument({ kind:"markdown", text:example, context:"file" })).toContain("visualize");
  expect(renderMarkdownDocument({ kind:"markdown", text:marker("a"), visualizations:{a:"//example.com/workspace/visualization?t"} })).not.toContain("<iframe");
});

test("renders Mermaid fences in chat answers and progress without interpreting diagram source as HTML", async () => {
  const f = await fixture();
  const turn = f.turn("task-a", "diagrams");
  const flow = 'flowchart LR\nA["<script>unsafe()</script>"] --> B\n';
  turn.activities = [{ kind: "assistant", id: "progress", text: "```flowchart\ngraph TD\nX --> Y\n```" }];
  turn.finalResponse = "```mermaid\n" + flow + "```\n\n```js\nconst x = 3;\n```";
  f.store.saveTurnSnapshot(turn.turnId, "task-a", turn);
  await f.login();
  const data = (await (await f.get("/task?task=task-a")).json()).turns[0];
  const { document } = parseHTML(rendered(data.answer));
  expect(document.querySelectorAll("[data-diagram]")).toHaveLength(1);
  expect(document.querySelector(".diagram-source code")?.textContent).toBe(flow);
  expect(document.querySelector("script")).toBeNull();
  expect(document.querySelector("pre .hljs-keyword")?.textContent).toBe("const");
  expect(parseHTML(rendered(data.timeline[0].rich)).document.querySelector(".diagram-source code")?.textContent)
    .toBe("graph TD\nX --> Y\n");
});

test("renders each conversation table inside its own keyboard-accessible scroll region", async () => {
  const f = await fixture();
  const turn = f.turn("task-a", "tables");
  turn.finalResponse = [
    "| 信息 | 详情 |", "| :--- | ---: |", `| 滚动位置 | \`${"long-identifier-".repeat(40)}\` |`,
    "", "两张表之间的段落。", "", "| 文件 | 状态 |", "| --- | --- |", "| [打开文件](file.txt) | 已修改 |",
  ].join("\n");
  f.store.saveTurnSnapshot(turn.turnId, "task-a", turn);
  await f.login();
  const data = await (await f.get("/task?task=task-a")).json();
  const { document } = parseHTML(rendered(data.turns[0].answer));
  const regions = [...document.querySelectorAll('.markdown-table-scroll[role="region"][tabindex="0"]')];
  expect(regions).toHaveLength(2);
  expect(regions[0]!.querySelectorAll("table tr")).toHaveLength(2);
  expect(regions[0]!.querySelector("td code")?.textContent).toBe("long-identifier-".repeat(40));
  expect(regions[0]!.nextElementSibling?.textContent).toBe("两张表之间的段落。");
  expect(regions[1]!.querySelector('td a[data-chat-file="file.txt"]')?.textContent).toBe("打开文件");
});

test("renders local images across task directories in prompts, steering, commentary and answers", async () => {
  const f = await fixture();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC9sAAAAASUVORK5CYII=";
  const bytes = Buffer.from(png, "base64");
  const screenshot = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4AQAAAADkzUKKAAAACXBIWXMAABYlAAAWJQFJUiTwAAAAGklEQVR4nO3BMQEAAADCoPVPbQsvoAAAAOBnDogAARwZszIAAAAASUVORK5CYII=", "base64");
  const cached = path.join(f.images, "saved.png"), project = path.join(f.cwd, "示例 图.png");
  const outside = path.join(f.root, "private.png"), linked = path.join(f.cwd, "linked");
  fs.mkdirSync(f.images);
  fs.mkdirSync(path.join(f.cwd, ".git"));
  fs.writeFileSync(cached, screenshot);
  fs.writeFileSync(path.join(f.cwd, "retina.png"), screenshot);
  for (const file of [project, outside, path.join(f.cwd, ".git", "private.png")]) fs.writeFileSync(file, bytes);
  fs.symlinkSync(f.root, linked, process.platform === "win32" ? "junction" : "dir");
  const turn = f.turn("task-a", "images");
  turn.prompt = "";
  turn.promptImagePaths = [cached, cached, outside];
  turn.activities = [
    { kind: "user", id: "steer-image", text: "", localImagePaths: [project, outside] },
    { kind: "assistant", id: "comment-image", text: `![进度](${pathToFileURL(outside).href})` },
  ];
  turn.finalResponse = [
    "![相对路径](<示例 图.png>)", "![高清图](retina.png)", "![已删除](deleted.png)", "![跳转目录](linked/private.png)",
    "![Git 内部](.git/private.png)", "![非图片](file.txt)", "![项目外](../private.png)",
    `![生成图片 1](<${outside.split(path.sep).join("/")}>)`,
    "![远程](https://example.test/tracker.png)", `![内嵌](data:image/png;base64,${png})`, '<img src="https://example.test/raw">',
  ].join("\n\n");
  f.store.saveTurnSnapshot(turn.turnId, "task-a", turn);
  await f.login();
  const data = (await (await f.get("/task?task=task-a")).json()).turns[0];
  const route = (src: string) => src.slice(new URL(f.base).pathname.length);
  const { document } = parseHTML(rendered(data.answer));
  const image = (alt: string) => route(document.querySelector(`img[alt="${alt}"]`)!.getAttribute("src")!);
  expect(data.promptImages).toHaveLength(2);
  expect(data.timeline[0]).toMatchObject({ id: "steer-image", kind: "user", text: "", images: [expect.any(String), data.promptImages[1]] });
  expect(parseHTML(rendered(data.timeline[1].rich)).document.querySelector('img[alt="进度"]')?.getAttribute("src")).toBe(data.promptImages[1]);
  expect(rendered(data.answer)).not.toContain('src="https://example.test/');
  expect(document.querySelector('img[alt="内嵌"]')?.getAttribute("src")).toBe(`data:image/png;base64,${png}`);
  expect(image("项目外")).toBe(route(data.promptImages[1]));
  expect(image("生成图片 1")).toBe(image("项目外"));
  expect((await f.get(image("项目外"), false)).status).toBe(401);
  expect((await f.get(image("项目外").replace("private.png", "other.png"))).status).toBe(403);
  expect((await f.get(image("项目外").replace("task-a", "task-b"))).status).toBe(403);
  const attachment = route(data.promptImages[0]);
  expect(attachment).toMatch(/#size=160x80$/u);
  expect(image("高清图")).toMatch(/#size=160x80$/u);
  expect(data.timeline[0].images[0]).not.toContain("#size=");
  expect((await f.get(attachment, false)).status).toBe(401);
  expect((await f.get(attachment, true, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  for (const resource of [attachment, route(data.timeline[0].images[0]), image("相对路径"), image("生成图片 1")]) {
    const response = await f.get(resource);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-security-policy")).toMatch(/^sandbox;/u);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(resource === attachment ? screenshot : bytes);
  }
  expect((await f.get(image("跳转目录"))).status).toBe(403);
  expect((await f.get(image("Git 内部"))).status).toBe(403);
  expect((await f.get(image("非图片"))).status).toBe(404);
  expect((await f.get(image("已删除"))).status).toBe(404);
  expect((await f.get(attachment.replace("saved.png", "another.png"))).status).toBe(403);
  expect((await f.get(image("相对路径").replace("task-a", "task-b"))).status).toBe(403);
  await f.post("/logout", {});
  expect((await f.get(attachment)).status).toBe(401);
  expect((await f.get(image("项目外"))).status).toBe(401);
});

test("only an authenticated Workspace follows external local links in Markdown files", async () => {
  const f = await fixture();
  const png = path.join(f.root, "生成 图片.png"), text = path.join(f.root, "notes.txt");
  const bytes = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC9sAAAAASUVORK5CYII=", "base64");
  fs.writeFileSync(png, bytes);
  fs.writeFileSync(text, "one\ntwo");
  fs.writeFileSync(path.join(f.cwd, "doc.md"), `![生成图片](<../生成 图片.png>) [打开](${pathToFileURL(text).href}#L2)`);
  const doc = new URL(f.viewer.createWorkspaceUrl(f.cwd)!);
  doc.searchParams.set("api", "file");
  doc.searchParams.set("entry", "doc.md");
  const render = async (headers?: Record<string, string>) => parseHTML(renderFileDocument((await (await fetch(doc, { headers })).json()).document)).document;
  expect((await render()).querySelector("img[src],a[data-workspace-entry]")).toBeNull();
  const { sessionCookie } = await f.login();
  const Cookie = sessionCookie.split(";")[0]!;
  const document = await render({ Cookie });
  expect(document.querySelector("a")?.getAttribute("data-workspace-entry")).toBe(text);
  expect(document.querySelector("a")?.getAttribute("href")).toBe("#L2");
  const src = new URL(document.querySelector("img")!.getAttribute("src")!, doc);
  expect(src.searchParams.get("entry")).toBe(png);
  expect((await fetch(src)).status).toBe(401);
  expect(Buffer.from(await (await fetch(src, { headers: { Cookie } })).arrayBuffer())).toEqual(bytes);
  src.searchParams.set("entry", text);
  expect((await fetch(src, { headers: { Cookie } })).status).toBe(403);
  expect((await render({ Cookie, "Sec-Fetch-Site": "cross-site" })).querySelector("img[src],a[data-workspace-entry]")).toBeNull();
});

test("workspace usage aggregates unique finished turns across agents by local day", async () => {
  const f = await fixture();
  expect((await f.get("/usage-statistics", false)).status).toBe(401);
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  day.setDate(day.getDate() - 1);
  const midnight = day.getTime(), minute = 60_000;
  const first = { status: "completed", startedAt: midnight - minute, completedAt: midnight + 2 * minute,
    totalTokens: 45, totalTokensIncludingCache: 60, tokenUsageTotalCumulative: 9000 };
  f.store.saveTurnSnapshot("cross", "task-a", first);
  f.store.saveTurnSnapshot("cross", "task-a", first);
  f.store.saveTurnSnapshot("segment", "task-a", { ...first, continuedToTurnId: "cross" });
  f.store.saveTurnSnapshot("overlap", "hidden-acp", { status: "failed", startedAt: midnight + minute,
    durationMs: 4 * minute, totalTokens: 40, cachedInputTokens: 10 });
  f.store.saveTurnSnapshot("stop", "task-b", { status: "cancelled", startedAt: midnight + 2 * minute, durationMs: minute });
  f.store.saveTurnSnapshot("notify", "task-b", { ...first, taskNotificationCard: [{}] });
  f.store.saveTurnSnapshot("active", "task-b", { ...first, status: "running" });
  for (let i = 0; i < 33; i++) f.store.saveTurnSnapshot("old"+i, "task-b", { ...first, startedAt: 1, completedAt: 2 });
  f.store.saveTurnSnapshot("last", "task-b", { ...first, startedAt: midnight + 6 * minute, completedAt: midnight + 7 * minute });
  await f.login();
  const { days } = await (await f.get("/usage-statistics")).json();
  expect(days).toHaveLength(30);
  expect(days[0]).toMatchObject({ turns: 0, durationMs: 0, tokens: 0 });
  expect(days[1]).toMatchObject({ turns: 3, durationMs: 6 * minute, reported: 2, tokens: 110 });
  expect(days[2]).toMatchObject({ turns: 1, durationMs: minute, reported: 1, tokens: 60 });
});

test.each([false, true])("counts grouped tool images before opening details (journal: %s)", async journaled => {
  const f = await fixture(), turn = f.turn("task-a", "images");
  const tools = [
    { id: "view", kind: "image_view", imagePath: "private-file.png" },
    { id: "legacy", kind: "image_view", command: "view_image image.png" },
    { id: "read", kind: "command", command: "Read file.js\nRead one.PNG\nRead one.PNG\nRead two.jpg" },
    { id: "create", kind: "image_generation", imagePath: "output.png" },
    { id: "shell", kind: "command", command: "echo Read two.jpg" },
  ].map(tool => ({ title: tool.kind, status: "completed" as const, ...tool }));
  if (journaled) {
    f.store.previews.seed({ ...turn, status: "running" });
    for (const tool of tools) {
      f.store.previews.event({ sessionId: "task-a", turnId: turn.turnId, type: "tool_started", tool: { ...tool, status: "running" } });
      f.store.previews.event({ sessionId: "task-a", turnId: turn.turnId, type: "tool_updated", tool });
    }
    f.store.previews.flush(turn.turnId);
  } else turn.activities = tools.map(tool => ({ kind: "tool", id: tool.id, tool }));
  f.store.saveTurnSnapshot(turn.turnId, "task-a", { ...turn, previewJournal: journaled });
  await f.login();
  const { turns } = await (await f.get("/task?task=task-a")).json();
  const rows = turns[0].timeline[0].tools;
  expect(rows.map((tool: { imageCount?: number }) => tool.imageCount)).toEqual([1, 1, 2, 1, undefined]);
  expect(JSON.stringify(rows)).not.toContain("private-file.png");
});

test.each([false, true])("serves only the recorded view_image file through an authenticated link (journal: %s)", async (journaled) => {
  const f = await fixture(), turn = f.turn("task-a", "tool-image");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4AQAAAADkzUKKAAAACXBIWXMAABYlAAAWJQFJUiTwAAAAGklEQVR4nO3BMQEAAADCoPVPbQsvoAAAAOBnDogAARwZszIAAAAASUVORK5CYII=", "base64");
  const file = path.join(f.root, "old screenshot #1.png");
  const relative = path.relative(f.cwd, file);
  fs.writeFileSync(file, png);
  const tool = { id: "image", kind: "image_view", title: "Viewed image", status: "completed" as const };
  turn.activities = [
    { kind: "tool", id: tool.id, tool: journaled ? tool : { ...tool, imagePath: relative } },
    { kind: "tool", id: "legacy", tool: { ...tool, id: "legacy", command: `view_image ${file}` } },
  ];
  if (journaled) {
    f.store.previews.seed(turn);
    f.store.previews.event({ sessionId: "task-a", turnId: turn.turnId, type: "tool_updated", tool: { ...tool, imagePath: relative } });
    f.store.previews.flush(turn.turnId);
  }
  f.store.saveTurnSnapshot(turn.turnId, "task-a", { ...turn, previewJournal: journaled });
  await f.login();
  const route = "/tool?task=task-a&turn=tool-image&tool=";
  const { image } = await (await f.get(route + "image")).json();
  expect(image.path).toBe(file);
  const src = new URL(image.src, f.base);
  expect(src.hash).toBe("#size=160x80");
  const request = () => f.get(src.href.slice(f.base.length));
  expect((await f.get(src.href.slice(f.base.length), false)).status).toBe(401);
  const response = await request();
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  expect((await (await f.get(route + "legacy")).json()).image).toEqual(image);
  expect(await (await f.get(route + "image&offset=1")).json()).not.toHaveProperty("image");
  src.searchParams.set("task", "task-b");
  expect((await request()).status).toBe(403);
  src.searchParams.set("task", "task-a");
  src.searchParams.set("entry", path.join(f.root, "other.png"));
  expect((await request()).status).toBe(403);
  src.searchParams.set("entry", file);
  fs.unlinkSync(file);
  expect((await request()).status).toBe(404);
  expect((await (await f.get(route + "image")).json()).image.path).toBe(file);
});

test.each([false, true])("previews images from completed TraeX Read tools (journal: %s)", async (journaled) => {
  const f = await fixture(), turn = f.turn("task-a", "traex-read");
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4AQAAAADkzUKM1+", "base64");
  const image = path.join(f.root, "read screenshot #1.PNG");
  const secondImage = path.join(f.root, "another screenshot.png");
  fs.writeFileSync(image, png);
  fs.writeFileSync(secondImage, png);
  const command = [`Read ${image}`, "Read src/file.ts", `Read ${path.relative(f.cwd, secondImage)}`].join("\n");
  const tool = { id: "read", kind: "command", title: command, command, status: "completed" as const };
  turn.activities = [
    { kind: "tool", id: tool.id, tool },
    { kind: "tool", id: "failed", tool: { ...tool, id: "failed", status: "failed" } },
    { kind: "tool", id: "shell", tool: { ...tool, id: "shell", command: `Write-Output "Read ${image}"` } },
  ];
  if (journaled) {
    f.store.previews.seed({ ...turn, activities: turn.activities.slice(1) });
    f.store.previews.event({ sessionId: "task-a", turnId: turn.turnId, type: "tool_started", tool: { ...tool, status: "running" } });
    f.store.previews.event({ sessionId: "task-a", turnId: turn.turnId, type: "tool_updated", tool });
    f.store.previews.flush(turn.turnId);
  }
  f.store.saveTurnSnapshot(turn.turnId, "task-a", { ...turn,
    activities: journaled ? turn.activities.slice(1) : turn.activities, previewJournal: journaled });
  await f.login();
  const route = "/tool?task=task-a&turn=traex-read&tool=";
  const detail = await (await f.get(route + "read")).json();
  expect(detail.command).toBe(command);
  expect(detail.images.map((entry: { path: string }) => entry.path)).toEqual([image, secondImage]);
  const src = new URL(detail.images[0].src, f.base);
  const response = await f.get(src.href.slice(f.base.length));
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  for (const tool of ["read&offset=1", "failed", "shell"]) {
    expect(await (await f.get(route + tool)).json()).not.toHaveProperty("images");
  }
});

test("preserves message and execution order without sending reasoning bodies or tool output until requested", async () => {
  const f = await fixture();
  const state = f.turn("task-a", "with-tool");
  state.finalResponse = "Final result";
  state.plan = [{ text: "Check changes", status: "completed" }];
  state.fileSummary = [{ path: "file.txt" }];
  state.reasoningItems = [
    { itemId: "r1", afterActivityId: "commentary:a", summary: ["**Inspect the project**\n\nSummary detail."], content: ["Saved reasoning detail."], completed: true },
    { itemId: "r2", afterActivityId: "tool-a", summary: ["### Review the changes"], content: ["Another saved thought."], completed: true },
    { itemId: "r3", afterActivityId: "steer:1", summary: [], content: ["Reasoning without a summary."], completed: true },
    { itemId: "r4", afterActivityId: "commentary:final", summary: ["Do not show ungrouped reasoning"], content: [], completed: true },
  ];
  state.activities = [
    { kind: "assistant", id: "commentary:a", text: "First, inspect the project." },
    { kind: "tool", id: "tool-a", tool: { id: "tool-a", status: "completed", title: "Inspect", kind: "command", startedAt: 1_000, completedAt: 3_400, command: "git status", output: "x".repeat(40_000), error: "check details" } },
    { kind: "reasoning", id: "reasoning:r1:0", text: "**Inspect the project**\n\nSummary detail." },
    { kind: "tool", id: "tool-b", tool: { id: "tool-b", status: "failed", title: "Validate", kind: "command" } },
    { kind: "assistant", id: "commentary:b", text: "I found changes." },
    { kind: "user", id: "steer:1", text: "Continue, please." },
    { kind: "tool", id: "tool-c", tool: { id: "tool-c", status: "completed", title: "Continue", kind: "command" } },
    { kind: "assistant", id: "commentary:c", text: "Last check." },
    { kind: "tool", id: "tool-d", tool: { id: "tool-d", status: "completed", title: "Check", kind: "command" } },
    { kind: "assistant", id: "commentary:final", text: "Final result" },
  ];
  f.store.previews.seed(state);
  f.store.previews.flush(state.turnId);
  f.store.saveTurnSnapshot(state.turnId, "task-a", { ...state, previewJournal: true });
  await f.login();
  const root = "/task?task=task-a", params = "?task=task-a&turn=with-tool";
  const snapshot = await (await f.get(root)).text();
  for (const heavy of ["Saved reasoning detail", "Summary detail", "Reasoning without a summary", "Do not show ungrouped", "xxxxx", '"command":"git status"']) {
    expect(snapshot).not.toContain(heavy);
  }
  const turn = JSON.parse(snapshot).turns[0];
  expect(turn.timeline.map((item: { id: string }) => item.id)).toEqual([
    "commentary:a", "tools:tool-a", "commentary:b", "steer:1", "tools:tool-c", "commentary:c", "tools:tool-d",
  ]);
  expect(turn.timeline[1]).toMatchObject({ title: "Review the changes", tools: [{ id: "tool-a", title: "git status", status: "completed", startedAt: 1_000, completedAt: 3_400 }, { id: "tool-b", status: "failed" }] });
  expect(turn.timeline[4]).toMatchObject({ title: "工具执行", tools: [{ id: "tool-c" }] });
  expect(turn.timeline[6]).toMatchObject({ title: "工具执行", tools: [{ id: "tool-d" }] });
  expect(rendered(turn.answer)).toContain("Final result");
  expect(turn.hasDetails).toBe(true);
  const summary = await (await f.get("/detail" + params)).json();
  expect(summary).toMatchObject({ plan: state.plan, changes: [{ name: "file.txt", entry: "file.txt" }] });
  expect(summary.tools).toBeUndefined();
  const toolUrl = "/tool" + params + "&tool=tool-a";
  const tool = await (await f.get(toolUrl)).json();
  expect(tool).toMatchObject({ command: "git status", error: "check details", next: 32_000, partial: false });
  expect(tool.output).toHaveLength(32_000);
  const tail = await (await f.get(`${toolUrl}&offset=${tool.next}`)).json();
  expect(tail.next).toBeUndefined();
  expect(tool.output + tail.output).toBe("x".repeat(40_000));
  expect((await f.get(toolUrl + "&offset=-1")).status).toBe(400);
  expect((await f.get("/reasoning" + params + "&item=r1")).status).toBe(404);
  expect((await f.get("/tool?task=task-b&turn=with-tool&tool=tool-a")).status).toBe(404);
});

test.each([false, true])("keeps every activity in a long turn (journal: %s) and loads tools on demand", async (journaled) => {
  const f = await fixture(), row = f.turn("task-a", "long-timeline");
  const toolOutput = "Early tool output stays out of history.";
  row.activities = [
    { kind: "assistant", id: "commentary:first", text: `${"First progress ".repeat(400)}End of first commentary.` },
    { kind: "tool", id: "early-tool", tool: { id: "early-tool", kind: "command", title: "Read", command: "git status", status: "completed", output: toolOutput } },
    { kind: "user", id: "steer:early", text: "Early follow-up" },
    ...Array.from({ length: 82 }, (_, index) => {
      const id = `tool-${index}`;
      return { kind: "tool" as const, id, tool: { id, kind: "command", title: `Check ${index}`, status: "completed" as const } };
    }),
    { kind: "assistant", id: "commentary:last", text: "Finished the checks." },
  ];
  row.finalResponse = "All checks passed.\n".repeat(3_000) + "End of final answer.";
  if (journaled) {
    f.store.previews.seed(row);
    f.store.previews.handoff(row.turnId, "continued-turn", row.startedAt + 1_000);
    f.store.previews.user(row.turnId, "steer:later", "Follow-up in the continuation");
    row.continuedToTurnId = "continued-turn";
  }
  f.store.saveTurnSnapshot(row.turnId, "task-a", { ...row, previewJournal: journaled });
  const compact = f.store.getTurnSnapshot(row.turnId) as TurnViewState;
  expect(compact.activities.some(({ id }) => id === "early-tool")).toBe(!journaled);
  await f.login();
  const snapshot = await (await f.get("/task?task=task-a")).text();
  expect(snapshot).not.toContain(toolOutput);
  const [turn] = JSON.parse(snapshot).turns;
  expect(turn.compact).toBe(false);
  expect(turn.timeline.map(({ id }: { id: string }) => id)).toEqual([
    "commentary:first", "tools:early-tool", "steer:early", "tools:tool-0", "commentary:last",
  ]);
  expect(rendered(turn.timeline[0].rich)).toContain("End of first commentary.");
  expect(turn.timeline[3].tools).toHaveLength(82);
  expect(turn.timeline[3].tools.at(-1).id).toBe("tool-81");
  expect(rendered(turn.answer)).toContain("End of final answer.");
  const detail = await (await f.get(`/tool?task=task-a&turn=${row.turnId}&tool=early-tool`)).json();
  expect(detail).toMatchObject({ command: "git status", output: toolOutput, partial: false });
});

test("keeps earlier tool groups in live updates after the saved snapshot compacts", async () => {
  const f = await fixture(), row = f.turn("task-a", "live-long-timeline", undefined, "running");
  const journal = f.store.previews;
  journal.seed(row);
  const appendTool = (index: number) => {
    const tool = { id: `tool-${index}`, kind: "command", title: `Check ${index}`, status: "completed" as const, output: "Lazy output" };
    journal.event({ sessionId: "task-a", turnId: row.turnId, type: "tool_updated", tool });
    row.activities.push({ kind: "tool", id: tool.id, tool });
  };
  for (let index = 0; index < 80; index++) appendTool(index);
  f.store.saveTurnSnapshot(row.turnId,"task-a",{ ...row, previewJournal: true });
  await f.login();
  const page = randomUUID(), response = await f.get(`/events?page=${page}`);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  const until = async (needle: string) => {
    let text = "";
    while (!text.includes(needle)) {
      const packet = await reader.read();
      if (packet.done) throw new Error("Workspace stopped streaming before the expected update");
      text += decoder.decode(packet.value, { stream: true });
    }
    return text;
  };
  try {
    await until("event: sync");
    const initial = await (await f.post("/focus", { page, task: "task-a", generation: 1 })).json();
    expect(initial.turns[0].timeline[0].tools).toHaveLength(80);
    appendTool(80);
    f.store.saveTurnSnapshot(row.turnId,"task-a",{ ...row, previewJournal: true });
    const update = await until('"id":"tool-80"');
    expect(update).toContain('"id":"tools:tool-0"');
    expect(update).toContain('"compact":false');
    expect(update).not.toContain("Lazy output");
  } finally { await reader.cancel(); }
});

test("uses the latest native heading in each execution group as reasoning sections arrive", async () => {
  const f = await fixture();
  const row = f.turn("task-a", "headings");
  row.reasoningItems = [{ itemId:"thought", summary:["**Inspect**\n\nPrivate body", "### Validate", "**Continue**", "", "**Finish**"], content:[] }];
  const reasoning = (index: number, text: string) => ({ kind: "reasoning" as const, id: `reasoning:thought:${index}`, text });
  row.activities = [
    reasoning(0,"**Inspect**\n\nPrivate body"),
    { kind: "tool", id: "first", tool: { id: "first", title: "Read", kind: "command", status: "completed" } },
    reasoning(1,"### Validate"),
    { kind: "user", id: "steer:1", text: "Continue." },
    reasoning(2,"**Continue**"),
    { kind: "tool", id: "second", tool: { id: "second", title: "Edit", kind: "command", status: "completed" } },
    reasoning(4,"**Finish**"),
    reasoning(5,"**Streaming an unfinished title"),
  ];
  f.store.saveTurnSnapshot(row.turnId,"task-a",{...row,previewJournal:true});
  await f.login();
  const timeline = async () => (await (await f.get("/task?task=task-a")).json()).turns[0].timeline;
  const first = await timeline();
  expect(first).toEqual([
    expect.objectContaining({ id:"tools:first", title:"Validate" }),
    expect.objectContaining({ id:"steer:1", kind:"user" }),
    expect.objectContaining({ id:"tools:second", title:"Finish" }),
  ]);
  expect(JSON.stringify(first)).not.toContain("Private body");
  row.activities[7] = reasoning(5,"**Verify delivery**\n\nMore summary text");
  f.store.saveTurnSnapshot(row.turnId,"task-a",{...row,previewJournal:true});
  expect((await timeline())[2]).toMatchObject({ id:"tools:second", title:"Verify delivery" });
});

test("projects queue position and the original wait start from live Bridge events", async () => {
  const f = await fixture(), row = f.turn("task-a","live-queue",undefined,"running");
  const timestampMs = Date.now() - 85_000;
  f.store.previews.seed(row);
  for (const [offset,position] of [128,85].entries()) {
    f.store.previews.event({ type:"model_queue_updated",sessionId:"task-a",turnId:row.turnId,
      queue:{state:"waiting",position},timestampMs:timestampMs+offset*1000 });
  }
  f.store.previews.flush(row.turnId);
  f.store.saveTurnSnapshot(row.turnId,"task-a",{...row,previewJournal:true});
  await f.login();
  const latest = async () => (await (await f.get("/task?task=task-a")).json()).turns[0];
  expect((await latest()).modelQueue).toMatchObject({label:"模型排队中 · 第 85 位",startedAt:timestampMs});
  f.store.previews.event({type:"model_queue_updated",sessionId:"task-a",turnId:row.turnId,
    queue:{state:"ready"},timestampMs:timestampMs+85_000,reason:"output"});
  f.store.previews.flush(row.turnId);
  const done = await latest();
  expect(done.modelQueue).toBeUndefined();
  expect(done.timeline).toMatchObject([{kind:"system",text:"模型排队结束 · 耗时 01:25，继续处理。"}]);
});

test("streams the latest thinking title and its summary detail before the first tool starts", async () => {
  const f = await fixture(), row = f.turn("task-a","live-thinking",undefined,"running");
  const thinking = (text: string) => ({id:"reasoning:r:0",kind:"reasoning" as const,text});
  row.activities = [thinking("Inspect")];
  row.reasoningItems = [{itemId:"r",summary:[],content:["Raw reasoning remains private."]}];
  f.store.saveTurnSnapshot(row.turnId,"task-a",row);
  await f.login();
  const page = randomUUID(), response = await f.get(`/events?page=${page}`);
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  const next = async (text: string) => {
    let buffer = "";
    while (!buffer.includes(text)) {
      const packet = await reader.read();
      if (packet.done) throw new Error("Workspace stopped streaming before the expected update");
      buffer += decoder.decode(packet.value,{stream:true});
    }
    return buffer;
  };
  try {
    await next("event: sync");
    const focused = await (await f.post("/focus",{page,task:"task-a",generation:1})).json();
    expect(focused.turns[0].timeline).toEqual([{id:"workspace:thinking",kind:"reasoning",title:"Inspect"}]);
    row.activities = [thinking("**Inspect the project**\n\nCheck the existing fixture.")];
    f.store.saveTurnSnapshot(row.turnId,"task-a",row);
    const update = await next("Check the existing fixture.");
    expect(update).toContain('"id":"workspace:thinking"');
    expect(update).toContain('"title":"Inspect the project"');
    expect(update).not.toContain("Raw reasoning remains private.");

    row.activities.push({ id: "read", kind: "tool", tool: { id: "read", kind: "command", status: "running", title: "Read" } });
    f.store.saveTurnSnapshot(row.turnId,"task-a",row);
    expect(await next('"title":"Inspect the project"')).toContain('"id":"tools:read"');
  } finally { await reader.cancel(); }
});

test("serves live plans, normalized file stats, full Markdown and actions for the selected branch", async () => {
  const f = await fixture();
  const earlier = f.turn("task-a", "earlier");
  earlier.durationMs = 83_000;
  earlier.totalTokens = 1_234;
  earlier.cachedInputTokens = 8_766;
  earlier.totalTokensIncludingCache = 10_000;
  earlier.modelCallCount = 3;
  earlier.totalToolCount = 150;
  earlier.finalResponse = "\uFEFF# Earlier\r\n" + "a".repeat(52_000) + "\r\n";
  earlier.fileSummary = [
    { path: path.join(f.cwd, "file.txt"), additions: 4, deletions: 2 },
    { path: "../external/notes.txt", additions: 3 },
  ];
  earlier.activities = [{ kind: "tool", id: "edit", tool: { id: "edit", kind: "file_change", title: "Edit", status: "completed",
    files: [{ path: "file.txt", additions: 2, deletions: 1 }] } }];
  f.store.saveTurnSnapshot(earlier.turnId, "task-a", earlier);
  const latest = f.turn("task-a", "latest", earlier.turnId);
  latest.plan = [{ text: "Read", status: "completed" }, { text: "Edit", status: "in_progress" }];
  f.store.saveTurnSnapshot(latest.turnId, "task-a", latest);
  const params = "?task=task-a&turn=earlier";
  expect((await f.get("/answer" + params)).status).toBe(401);
  await f.login();
  const recent = await (await f.get("/task?task=task-a")).json();
  expect(recent.plan).toEqual(latest.plan);
  expect(recent.turns[1].hasDetails).toBe(false);
  expect(recent.turns[1]).not.toHaveProperty("usage");
  expect(recent.turns[0]).toMatchObject({ hasDetails: true, fileChangeCount: 2, answerExport: true, previewUrl: expect.stringContaining("/turn-preview/"),
    completedAt: earlier.startedAt + 83_000, durationMs: 83_000 });
  expect(recent.turns[0].usage).toEqual([
    { text: "非缓存 1.2K tokens", title: "非缓存: 1,234 tokens" },
    { text: "总计 10K tokens", title: "总计: 10,000 tokens" },
    { text: "模型调用 3 次", title: "本轮有效 Token 用量更新次数" },
    { text: "150 个工具" },
  ]);
  const detail = await (await f.get("/detail" + params)).json();
  expect(detail.changes).toEqual([
    { name: "file.txt", entry: "file.txt", additions: 2, deletions: 1 },
    { name: path.resolve(f.cwd, "../external/notes.txt"), additions: 3 },
  ]);
  expect(await (await f.get("/answer" + params)).json()).toEqual({ markdown: earlier.finalResponse, filename: "turn-earlier.md" });
  expect((await f.get("/answer" + params.replace("task-a","task-b"))).status).toBe(404);

  const action = (action: string, task = "task-a", turn = "earlier") => f.post("/turn-action", { task, turn, action });
  expect((await action("fork","task-b")).status).toBe(404);
  expect(await (await action("fork")).json()).toEqual({ id: "branch" });
  expect(f.controller.controlForkWorkspaceTask).toHaveBeenCalledExactlyOnceWith("task-a", "earlier");
  expect(f.store.getSession("task-a")?.lastTurnId).toBe("latest");
  expect(await (await action("reset")).json()).toEqual({ id: "task-a" });
  expect(f.controller.controlResetTaskToTurn).toHaveBeenCalledExactlyOnceWith("task-a", "earlier", { quiet: true });
  expect((await action("fork", "task-a", "latest")).status).toBe(404);
});

test.each(["running", "cancelled"] as const)("edits a saved prompt while the turn is %s", async (status) => {
  const f = await fixture(); await f.login();
  const task = "task-a", turn = "interrupted";
  const payload = {task,turn,head:turn,request:randomUUID(),text:"Edited"};
  f.turn(task,turn,undefined,status);
  expect((await f.post("/prompt-edit",{...payload,head:"stale"})).status).toBe(409);
  const history = await (await f.get("/task?task="+task)).json();
  expect(history.turns[0]).toMatchObject({id:turn,status,editText:"prompt-interrupted"});
  expect(await (await f.post("/prompt-edit",payload)).json()).toMatchObject({status:"accepted"});
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledExactlyOnceWith(task,payload.text,
    expect.objectContaining({edit:{turn,head:turn}}));
});

test("edits a saved prompt with its original attachments, deduplicates requests, and rejects stale history", async () => {
  const f = await fixture(); await f.login();
  const originalRequest = randomUUID();
  const quote = {kind:"reference",source:{label:"Conversation"},quote:"Original reference"};
  expect(await (await f.post("/operation",{action:"send",task:"task-a",request:originalRequest,text:"Original",
    files:[{name:"notes.txt",data:Buffer.from("notes").toString("base64")}],quotes:[quote]})).json()).toMatchObject({status:"accepted"});
  const original = f.turn("task-a","original");
  original.promptRequestId = originalRequest;
  f.store.saveTurnSnapshot(original.turnId,"task-a",original);
  f.turn("task-a","later",original.turnId);
  const history = await (await f.get("/task?task=task-a")).json();
  expect(history.turns[0]).toMatchObject({id:"original",editText:"Original"});
  const payload = {task:"task-a",turn:"original",head:"later",request:randomUUID(),text:"Edited"};
  expect((await f.post("/prompt-edit",{...payload,head:"original"})).status).toBe(409);
  expect((await f.post("/prompt-edit",{...payload,message:"missing"})).status).toBe(404);
  expect(await (await f.post("/prompt-edit",payload)).json()).toMatchObject({status:"accepted"});
  expect(await (await f.post("/prompt-edit",payload)).json()).toMatchObject({status:"accepted"});
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledTimes(2);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenLastCalledWith("task-a","Edited",expect.objectContaining({
    edit:{turn:"original",head:"later"},files:[{fileName:"notes.txt",filePath:expect.any(String)}],quotes:[quote],
  }));
  expect(await (await f.get("/attachment?task=task-a&request="+payload.request+"&index=0")).text()).toBe("notes");
});

test("resends only the selected original attachments, new uploads and edited quotes, including on retry", async () => {
  const f = await fixture(); await f.login();
  const task = "task-a", request = randomUUID(), png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC9sAAAAASUVORK5CYII=";
  const quote = {kind:"annotation",source:{label:"Chat"},quote:"Text",note:"Old"};
  const file = (name:string) => ({name,data:Buffer.from(name).toString("base64")});
  expect((await (await f.post("/operation",{action:"send",task,request,text:"Before",images:[png,png],
    files:[file("a.txt"),file("b.txt")],quotes:[quote]})).json()).status).toBe("accepted");
  const original = f.turn(task,"original");
  original.promptRequestId = request;
  f.store.saveTurnSnapshot(original.turnId,task,original);
  const previous = f.controller.controlSendTaskPrompt.mock.calls[0]![2]!;
  const base = {task,turn:original.turnId,head:original.turnId,request:randomUUID(),text:""};
  const clear = {keepImages:[],keepFiles:[]};
  expect((await f.post("/prompt-edit",{...base,attachments:clear})).status).toBe(400);
  expect((await f.post("/prompt-edit",{...base,attachments:{...clear,keepImages:[2]}})).status).toBe(409);
  expect((await f.post("/prompt-edit",{...base,attachments:{...clear,keepFiles:[0,0]}})).status).toBe(400);
  expect((await f.post("/prompt-edit",{...base,attachments:{...clear,images:["not-an-image"]}})).status).toBe(415);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledOnce();
  const quotes = [{...quote,note:"New"}];
  const payload = {...base,attachments:{keepImages:[1],keepFiles:[0],images:[png],quotes,
    files:[{name:"new.txt",data:Buffer.alloc(140_000,65).toString("base64")}]}};
  f.controller.controlSendTaskPrompt.mockRejectedValueOnce(new Error("Please retry"));
  expect((await (await f.post("/prompt-edit",payload)).json()).status).toBe("failed");
  expect((await (await f.post("/prompt-edit",payload)).json()).status).toBe("accepted");
  const edited = f.controller.controlSendTaskPrompt.mock.calls[2]![2]!;
  expect(edited).toMatchObject({localImagePaths:[previous.localImagePaths![1],expect.any(String)],
    files:[previous.files![0],{fileName:"new.txt"}],quotes});
  expect(edited.localImagePaths).toEqual(f.controller.controlSendTaskPrompt.mock.calls[1]![2]!.localImagePaths);
  expect(edited.files).toEqual(f.controller.controlSendTaskPrompt.mock.calls[1]![2]!.files);
  expect(fs.readFileSync(edited.files![1]!.filePath)).toHaveLength(140_000);
  expect(fs.readFileSync(previous.files![1]!.filePath,"utf8")).toBe("b.txt");
  expect(JSON.parse(f.store.getTaskMetadata(task,"workspace-prompt",request)!).quotes).toEqual([quote]);
  expect((await (await f.post("/prompt-edit",{...base,request:randomUUID(),text:"No attachments",attachments:clear})).json()).status).toBe("accepted");
  expect(f.controller.controlSendTaskPrompt.mock.calls.at(-1)![2]).toMatchObject({localImagePaths:[],files:[],quotes:undefined});
});

test.each([false, true])("returns a tool's own file paths and highlights available patches with journal=%s", async (journal) => {
  const f = await fixture(), row = f.turn("task-a", "file-change");
  const patch = '@@ -1 +1 @@\n-const message = "old";\n+const message = "<img src=x>";';
  const files = [
    { path: path.join(f.cwd, "file.ts"), additions: 1, deletions: 1, patch },
    { path: "deleted.txt", additions: 0, deletions: 3, patch: "one\ntwo\nthree", patchTruncated: true as const },
    { path: "previous.txt", moveTo: "renamed.txt", additions: 1, deletions: 1 },
    { path: "../outside.txt" },
  ];
  const edit = { id: "edit", kind: "file_change", title: "Edit", status: "completed" as const };
  row.fileSummary = [{ path: "changed-in-another-tool.txt" }];
  row.activities = [{ kind: "tool", id: edit.id, tool: journal ? edit : { ...edit, files } }];
  if (journal) {
    f.store.previews.seed(row);
    f.store.previews.event({ sessionId: "task-a", turnId: row.turnId, type: "tool_updated", tool: { ...edit, files } });
    f.store.previews.flush(row.turnId);
  }
  f.store.saveTurnSnapshot(row.turnId, "task-a", { ...row, previewJournal: journal });
  await f.login();
  const url = "/tool?task=task-a&turn=file-change&tool=edit";
  const response = await f.get(url);
  expect(response.status).toBe(200);
  const details = (await response.json()).files;
  expect(details).toEqual([
    { name: "file.ts", entry: "file.ts", additions: 1, deletions: 1, patch, patchPath: path.join(f.cwd, "file.ts"), patchOriginalPath: path.join(f.cwd, "file.ts"), patchId: expect.stringMatching(/^[a-f0-9]{32}$/u) },
    { name: "deleted.txt", entry: "deleted.txt", additions: 0, deletions: 3, patch: "one\ntwo\nthree", patchPath: path.join(f.cwd, "deleted.txt"), patchOriginalPath: "deleted.txt",
      patchTruncated: true, patchId: expect.stringMatching(/^[a-f0-9]{32}$/u) },
    { name: "renamed.txt", entry: "renamed.txt", original: "previous.txt", additions: 1, deletions: 1 },
    { name: path.resolve(f.cwd, "../outside.txt") },
  ]);
  const { document } = parseHTML(`<pre><code>${highlightRecordedPatch(details[0].patch, details[0].patchPath, details[0].patchOriginalPath)}</code></pre>`);
  expect(document.querySelector("code")?.textContent).toBe(patch);
  expect(document.querySelector(".hljs-meta")?.textContent).toBe("@@ -1 +1 @@");
  expect(document.querySelector(".hljs-deletion .hljs-keyword")?.textContent).toBe("const");
  expect(document.querySelector(".hljs-addition .hljs-string")?.textContent).toBe('"<img src=x>"');
  expect(document.querySelector("img")).toBeNull();
  expect(await (await f.get(url + "&offset=1")).json()).not.toHaveProperty("files");
  fs.writeFileSync(path.join(f.cwd, "file.ts"), "Both versions have been replaced");
  const preview = await (await f.get(url + "&patch=" + details[0].patchId)).json();
  const recorded = parseHTML(rendered(preview)).document;
  expect(recorded.querySelector("#D1 .diff-text")?.textContent).toBe('const message = "old";');
  expect(recorded.querySelector("#L1 .hljs-string")?.textContent).toBe('"<img src=x>"');
  expect(recorded.querySelector("img")).toBeNull();
  expect(rendered(preview)).not.toContain("Both versions have been replaced");
  const deletion = parseHTML(rendered(await (await f.get(url + "&patch=" + details[1].patchId)).json())).document;
  expect(deletion.querySelectorAll(".diff-deletion")).toHaveLength(3);
  expect(deletion.querySelector(".workspace-notice")?.textContent).toContain("补丁开头");
  expect((await f.get(url + "&patch=" + "0".repeat(32))).status).toBe(404);
  expect((await f.get(url.replace("task=task-a", "task=task-b") + "&patch=" + details[0].patchId)).status).toBe(404);
});

test.each([false, true])("matches Turn Preview's shell formatting and raw output with journal=%s", async (journal) => {
  const f = await fixture(), row = f.turn("task-a", "shell-display");
  const command = String.raw`pwsh -NoProfile -Command 'Get-Content D:\dev\release\report.txt | Select-String "a|b"; git status'`;
  const output = "First line\n\tunchanged  <literal> " + "long output ".repeat(100);
  const error = "First line\r\n" + output.split("\n")[1]!.trimEnd();
  const tool = { id: "shell", kind: "command", title: command, command, output, error, status: "failed" as const };
  const wrapped = '"C:\\Program Files\\PowerShell\\7\\pwsh.exe" -Command \'' + 'Get-Content report.txt; '.repeat(20) + "Get-ChildItem'";
  const largeTool = { id: "long", kind: "command", title: wrapped, command: wrapped, status: "completed" as const };
  const clippedTool = { id: "clipped", kind: "command", title: wrapped.slice(0, -1) + "…", status: "completed" as const };
  const repl = { id: "repl", kind: "mcp", title: "node.repl", command: 'node.repl\n{"code":"console.log(1);"}', status: "completed" as const };
  row.activities = [tool, { id: "other", kind: "mcp", title: "Other tool", command: "a | b", status: "completed" as const },largeTool,clippedTool,repl]
    .map(tool => ({kind:"tool",id:tool.id,tool}));
  const preview = parseHTML(renderTurnPreviewSnapshot(row).content).document;
  const expected = preview.querySelector(".command-block")!.textContent;
  expect(expected).toBe([String.raw`Get-Content D:\dev\release\report.txt |`, '  Select-String "a|b";', '  git status'].join(" \\\n"));
  if (journal) { f.store.previews.seed(row); f.store.previews.flush(row.turnId); }
  f.store.saveTurnSnapshot(row.turnId, "task-a", { ...row, previewJournal: journal });
  await f.login();
  const summary = await (await f.get("/task?task=task-a")).json();
  const headings = summary.turns[0].timeline[0].tools as Array<{title:string;kind:string;command?:true}>;
  expect(headings.map(heading => heading.title)).toEqual([...preview.querySelectorAll(".tool-command-title")].map(node => node.textContent));
  expect(headings[0]).toMatchObject({kind:"command",command:true});
  expect(headings[2]?.title).toMatch(/^Get-Content report\.txt/);
  expect(headings[2]?.title).not.toContain("pwsh.exe");
  expect(headings[3]?.title).toBe(headings[2]?.title);
  expect(headings[4]).toMatchObject({kind:"repl",command:true,title:"console.log(1);"});
  const base = `/tool?task=task-a&turn=${row.turnId}&tool=`;
  const shell = await (await f.get(base + tool.id)).json();
  expect(shell).toMatchObject({ command, displayCommand: expected, output, error: "", outputIsError: true });
  const other = await (await f.get(base + "other")).json();
  expect(other.command).toBe("a | b");
  expect(other).not.toHaveProperty("displayCommand");
});

test("serves complete tool pages from journals above the old size cutoff, with bounded reads and authorized scope", async () => {
  const f = await fixture();
  const row = f.turn("task-a", "large-log", undefined, "running");
  const journal = f.store.previews;
  const tool = { id:"large-tool", kind:"command", title:"Large output", status:"running" as const, command:"run report" };
  const identity = { sessionId:"task-a", turnId:row.turnId };
  journal.seed(row);
  journal.event({ ...identity, type:"tool_started", tool });
  const chunk = "结果：Report row with length and whitespace.\n".repeat(6_000), copies = 72;
  for (let i = 0; i < copies; i++) journal.event({ ...identity, type:"tool_output_delta", toolId:tool.id, delta:chunk });
  journal.event({ ...identity, type:"tool_output_delta", toolId:tool.id, delta:"END-OF-JOURNAL" });
  journal.flush(row.turnId);
  const end = copies * chunk.length;
  expect(end).toBeGreaterThan(16 * 1024 * 1024);
  expect(fs.statSync(journal.file(row.turnId)).size).toBeGreaterThan(16 * 1024 * 1024);
  row.activities = [{ kind:"tool", id:tool.id, tool:{...tool, output:"compact output"} }];
  f.store.saveTurnSnapshot(row.turnId, "task-a", { ...row, previewJournal:true });
  const url = "/tool?task=task-a&turn=large-log&tool=large-tool";
  expect((await f.get(url)).status).toBe(401);
  await f.login();
  const projection = vi.spyOn(journal,"loadAsync"), reads = vi.spyOn(journal,"read");
  try {
    const first = await (await f.get(url)).json();
    expect(first).toMatchObject({ command:"run report", output:chunk.slice(0,32_000), partial:false, next:32_000, remaining:["output"] });
    reads.mockClear();
    const tail = await (await f.get(`${url}&offset=${end-12}&revision=${first.revision}`)).json();
    expect(tail).toMatchObject({ output:chunk.slice(-12)+"END-OF-JOURNAL", partial:false, remaining:[] });
    expect(tail.next).toBeUndefined();
    expect(reads.mock.calls.every(([, offset]) => Number(offset) > 16 * 1024 * 1024)).toBe(true);
    expect(projection).not.toHaveBeenCalled();
    expect((await f.get(`${url}&offset=32000&revision=wrong`)).status).toBe(409);
    expect((await f.get(url.replace("task-a","task-b"))).status).toBe(404);
  } finally { projection.mockRestore(); reads.mockRestore(); }
}, 15_000);

test("does not reformat individual pages of an oversized shell command", async () => {
  const f = await fixture();
  const row = f.turn("task-a", "long-command");
  const command = `bash -lc 'echo ${"x".repeat(32_000)} | wc -c'`;
  const tool = { id:"long", kind:"command", title:"Long command", command, status:"completed" as const };
  row.activities = [{ kind:"tool", id:tool.id, tool }];
  f.store.previews.seed(row); f.store.previews.flush(row.turnId);
  f.store.saveTurnSnapshot(row.turnId, "task-a", { ...row, previewJournal:true });
  await f.login();
  const url = "/tool?task=task-a&turn=long-command&tool=long";
  const first = await (await f.get(url)).json();
  expect(first).toMatchObject({ next:32_000, remaining:["command"] });
  expect(first).not.toHaveProperty("displayCommand");
  const tail = await (await f.get(`${url}&offset=${first.next}&revision=${first.revision}`)).json();
  expect(tail).not.toHaveProperty("displayCommand");
  expect(first.command + tail.command).toBe(command);
  expect(tail.next).toBeUndefined();
});

test("distinguishes genuinely missing journal history from large logs", async () => {
  const f = await fixture();
  const row = f.turn("task-a", "missing-log");
  row.activities = [{ kind:"tool", id:"old-tool", tool:{ id:"old-tool", kind:"command", title:"Old tool", status:"completed", output:"Saved excerpt" } }];
  f.store.saveTurnSnapshot(row.turnId, "task-a", { ...row, previewJournal:true });
  await f.login();
  const data = await (await f.get("/tool?task=task-a&turn=missing-log&tool=old-tool")).json();
  expect(data).toMatchObject({ partial:true, output:"Saved excerpt" });
  expect(data).not.toHaveProperty("preview");
});

test("reconstructs older reasoning groups from their saved summary activities", async () => {
  const f = await fixture();
  const state = f.turn("task-a", "legacy-thought");
  state.activities = [
    { kind: "reasoning", id: "commentary:legacy", text: "Visible progress" },
    { kind: "reasoning", id: "reasoning:legacy:0", text: "### Explore\n\nLegacy detail" },
    { kind: "tool", id: "read", tool: { id: "read", status: "completed", title: "Read", kind: "command" } },
    { kind: "assistant", id: "model-queue:old", text: "Queue ended" },
  ];
  f.store.saveTurnSnapshot(state.turnId, "task-a", state);
  await f.login();
  const turn = (await (await f.get("/task?task=task-a")).json()).turns[0];
  expect(turn.timeline).toMatchObject([
    { id: "commentary:legacy", rich: { text: expect.stringContaining("Visible progress") } },
    { id: "tools:read", title: "Explore", tools: [{ id: "read" }] },
    { id: "model-queue:old", kind: "system", text: "Queue ended" },
  ]);
  expect(JSON.stringify(turn)).not.toContain("Legacy detail");
});

test("submits image-only and queued prompts from authenticated uploads without trusting names or paths", async () => {
  const f = await fixture();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lTUAAAAASUVORK5CYII=";
  const body = { request: randomUUID(), task: "task-a", action: "send", text: "", images: Array<string>(5).fill(png) };
  expect((await f.post("/operation", body)).status).toBe(401);
  await f.login();
  expect((await f.post("/operation", body, { "x-workspace-csrf": "bad" })).status).toBe(403);
  expect((await f.post("/operation", { ...body, images: [Buffer.from("<svg/>").toString("base64")] })).status).toBe(415);
  expect((await f.post("/operation", { ...body, images: ["../other.png"] })).status).toBe(415);
  expect(f.controller.controlSendTaskPrompt).not.toHaveBeenCalled();
  let posted!: () => void;
  f.controller.controlSendTaskPrompt.mockImplementationOnce(async (_task,_text,hooks) => {
    const saved = f.store.getTaskMetadata(body.task,"workspace-prompt",body.request);
    expect(JSON.parse(saved!)).toMatchObject({action:"send",text:"",attachments:{images:hooks!.localImagePaths}});
    expect(fs.readFileSync(hooks!.localImagePaths![0]!).toString("base64")).toBe(png);
    hooks!.onSubmitting(); posted = hooks!.onPosted;
    return "submitted";
  });
  const [first, retry] = await Promise.all([f.post("/operation", body), f.post("/operation", body)]);
  expect((await first.json()).status).toMatch(/accepted|pending/u);
  expect((await retry.json()).status).toMatch(/accepted|pending/u);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledTimes(1);
  const [task, text, hooks] = f.controller.controlSendTaskPrompt.mock.calls[0]!;
  expect(hooks!.localImagePaths).toHaveLength(5);
  const file = hooks!.localImagePaths![0]!;
  expect([task, text]).toEqual(["task-a", ""]);
  expect(path.relative(f.images, file)).toMatch(/^workspace-[\w-]+[/\\]1\.png$/u);
  expect(fs.readFileSync(file).toString("base64")).toBe(png);
  expect(await (await f.get(`/operation?request=${body.request}`)).json()).toMatchObject({status:"accepted",posted:false});
  posted();
  expect(await (await f.get(`/operation?request=${body.request}`)).json()).toMatchObject({status:"accepted",posted:true});
  const row = f.turn("task-a", "uploaded"); row.promptRequestId = body.request; row.promptImagePaths = [];
  f.store.saveTurnSnapshot(row.turnId, "task-a", row);
  const result = (await (await f.get("/task?task=task-a")).json()).turns[0];
  const image = new URL(result.promptImages[0], f.origin);
  const fetched = await f.get(image.pathname.slice(new URL(f.base).pathname.length) + image.search);
  expect(fetched.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await fetched.arrayBuffer()).toString("base64")).toBe(png);
  const queue = await f.post("/operation", { ...body, request: randomUUID(), action: "queue", text: "later" });
  expect((await queue.json()).status).toBe("accepted");
  const [queueTask, queueText, queueImages] = f.controller.controlQueueTaskPrompt.mock.calls[0]!;
  expect([queueTask, queueText]).toEqual(["task-a", "later"]);
  expect(fs.readFileSync(queueImages![0]!).toString("base64")).toBe(png);
});

test("restores a Workspace queued prompt idempotently within its task", async () => {
  const f = await fixture(); await f.login();
  f.store.enqueuePrompt({promptId:"queued-a",localSessionId:"task-a",contextKey:"chat_id:private",text:"Restore this message"});
  expect((await (await f.get("/task?task=task-a")).json()).task.queuedPrompts).toEqual([
    {id:"queued-a",text:"Restore this message",revision:expect.any(String)},
  ]);
  expect((await f.get("/queue?task=task-b&prompt=queued-a")).status).toBe(404);
  const preview = await (await f.get("/queue?task=task-a&prompt=queued-a")).json();
  expect(preview).toMatchObject({text:"Restore this message",revision:expect.any(String)});
  const cancel = {task:"task-a",prompt:"queued-a",request:randomUUID(),revision:preview.revision};
  expect(await (await f.post("/queue",cancel)).json()).toEqual({cancelled:true});
  expect(await (await f.post("/queue",cancel)).json()).toEqual({cancelled:true});
  expect(f.store.countQueuedPrompts("task-a")).toBe(0);
  expect((await f.post("/queue",{...cancel,task:"task-b"})).status).toBe(409);
});

test("edits queued messages in place while retaining files, images and the original order", async () => {
  const f = await fixture(); await f.login();
  const request = randomUUID(), prompt = `workspace:${request}`, localImagePaths = [path.join(f.images,"fixture.png")];
  const suffix = "\n\n参考文件（已下载到本地）：\n[文件 1：notes.txt] /test/notes.txt";
  const fullText = "Original prompt contents ".repeat(15).trimEnd() + "\nSecond line";
  const original = f.store.enqueuePrompt({ promptId: prompt, localSessionId: "task-a", contextKey: "chat_id:private",
    text: fullText + suffix, displayPrompt: fullText, localImagePaths, replyMessageId: "original-route" });
  f.store.setTaskMetadata("task-a", "workspace-prompt-files", request, JSON.stringify([{name:"notes.txt",entry:"notes.txt"}]));
  f.store.enqueuePrompt({ promptId: "following", localSessionId: "task-a", contextKey: "chat_id:private", text: "Following" });
  const pathForEdit = `/queue/edit?task=task-a&prompt=${prompt}`;
  expect((await f.get(`/queue/edit?task=task-b&prompt=${prompt}`)).status).toBe(404);
  const data = await (await f.get(pathForEdit)).json();
  expect(data.text).toBe(fullText);
  const initial = (await (await f.get("/task?task=task-a")).json()).task.queuedPrompts;
  expect(initial[0]).toEqual({ id:prompt, text:fullText.slice(0,180), revision:data.revision, editText:fullText, hasAttachments:true });
  const body = { task:"task-a", prompt, revision:data.revision, text:"Edited" };
  const edited = await f.post("/queue/edit", body);
  const updated = await edited.json();
  expect(updated).toEqual({id:prompt,text:"Edited",revision:expect.any(String),hasAttachments:true});
  expect(updated.revision).not.toBe(data.revision);
  expect(f.store.listQueuedPrompts("task-a")).toMatchObject([
    { ...original, text:"Edited"+suffix, displayPrompt:"Edited" }, { promptId:"following" },
  ]);
  expect((await f.post("/queue/edit", body)).status).toBe(200);
  expect((await f.post("/queue/edit", { ...body, text:"Stale edit" })).status).toBe(409);
  expect((await f.post("/queue", {task:"task-a",prompt,request:randomUUID(),revision:data.revision})).status).toBe(409);
  const queue = (await (await f.get("/task?task=task-a")).json()).task.queuedPrompts;
  expect(queue).toEqual([updated,{id:"following",text:"Following",revision:expect.any(String)}]);
  expect(await (await f.get(`/queue?task=task-a&prompt=${prompt}`)).json()).toMatchObject({text:"Edited",files:[{name:"notes.txt"}]});
  f.store.takeNextQueuedPrompt("task-a");
  expect((await f.post("/queue/edit", body)).status).toBe(404);
  expect(f.store.listQueuedPrompts("task-a").map(item => item.promptId)).toEqual(["following"]);
});

test("wish wall checks CSRF, content, image count and decoded total size before sending", async () => {
  const wishes = vi.fn(async () => ({ status:200, data:{} }));
  const f = await fixture({ deviceConnection: { loginState: { signedIn: true, pending: false },
    beginLogin: vi.fn(async () => ""), logout: vi.fn(async () => {}), wishes } });
  await f.login();
  const post = (images: string[], title = "许愿") => f.post("/wishes", { op:"create",title,body:"",images });
  const jpeg = (size: number) => {
    const bytes = Buffer.alloc(size);
    bytes.set([255,216,255]);
    return "data:image/jpeg;base64," + bytes.toString("base64");
  };
  const mb = 1024 * 1024, two = jpeg(2 * mb);
  expect((await f.post("/wishes", { text: "no", images: [] }, { "x-workspace-csrf": "wrong" })).status).toBe(403);
  expect((await post([], " ")).status).toBe(400);
  expect((await post(["data:image/png;base64,AAAA"])).status).toBe(400);
  expect((await post(Array(4).fill(jpeg(64)))).status).toBe(400);
  expect((await post([two, two, jpeg(mb + 1)])).status).toBe(400);
  expect(wishes).not.toHaveBeenCalled();
  expect((await post([two, two, jpeg(mb)])).status).toBe(200);
  expect((await post([jpeg(5*mb)])).status).toBe(200);
  expect((await post([], "text only")).status).toBe(200);
  expect(wishes).toHaveBeenCalledTimes(3);
});
test("a late device profile notifies the local Workspace without streaming account details", async () => {
  const deviceConnection = { loginState: { signedIn: true, pending: false, account: { name: "在线用户", origin: "https://example.com" } },
    beginLogin: vi.fn(async () => ""), logout: vi.fn(async () => {}) };
  const f = await fixture({ deviceConnection });
  await f.login();
  const reader = (await f.get(`/events?page=${randomUUID()}`)).body!.getReader(), decoder = new TextDecoder();
  const until = async (kind: string) => {
    let buffer = "";
    while (!buffer.includes("event: "+kind)) {
      const packet = await reader.read();
      if (packet.done) throw new Error("Workspace stopped streaming before "+kind);
      buffer += decoder.decode(packet.value,{stream:true});
    }
    return buffer;
  };
  try {
    await until("sync");
    const account = { ...deviceConnection.loginState.account, name: "New account", avatar: "profile-data" };
    deviceConnection.loginState.account = account;
    expect(await until("device-login")).not.toMatch(/New account|profile-data/);
    expect((await (await f.get("/device-login")).json()).account).toEqual(account);
  } finally { await reader.cancel(); }
});

test("mode switching reports the serving device and uses the local page instance without a CORS probe", async () => {
  const origin = "https://workspace.example", workspaceUrl = origin + "/workspace?device=test&profile=owner";
  const deviceName = "Office laptop";
  const deviceConnection = { deviceName, online: false, workspaceUrl, loginState: { signedIn: true, pending: false },
    beginLogin: vi.fn(async () => origin), logout: vi.fn(async () => {}) };
  const f = await fixture({ deviceConnection, directAccess: { allowFrom: ["127.0.0.1"] } });
  expect((await f.get("/connection-mode")).status).toBe(401);
  await f.login();
  expect(await (await f.get("/connection-mode")).json()).toEqual({ deviceName, reason: expect.stringContaining("尚未连接") });
  deviceConnection.online = true;
  expect(await (await f.get("/connection-mode")).json()).toEqual({ deviceName, online: workspaceUrl });
  const remote = { accountId: "test", profileId: "owner", sessionId: "test", origin,
    signal: new AbortController().signal, expiresAt: Date.now() + 60_000 };
  const relay = (viewer: LocalFileViewerServer) => ({ Origin: origin, "x-agentbot-relay-authorization": viewer.remoteRequests.issue(remote) });
  const mode = await (await f.get("/connection-mode", false, relay(f.viewer))).json();
  expect(mode).toEqual({ deviceName, local: f.base, instance: expect.stringMatching(/^[0-9a-f]{32}$/u) });
  const local = await fetch(mode.local, { headers: { "Sec-Fetch-Site": "cross-site" } });
  expect(local.headers.has("set-cookie")).toBe(false);
  const { document } = parseHTML(await local.text());
  expect(JSON.parse(document.getElementById("workspace-bootstrap")!.textContent!).instance).toBe(mode.instance);
  const probe = new URL("/.well-known/agentbot-workspace", f.base);
  for (const method of ["GET", "OPTIONS"]) {
    const blocked = await fetch(probe, { method, headers: { Origin: origin, "Sec-Fetch-Site": "cross-site" } });
    expect(blocked.ok).toBe(false);
    expect(blocked.headers.has("access-control-allow-origin")).toBe(false);
    expect(blocked.headers.has("access-control-allow-private-network")).toBe(false);
  }
  const closed = await fixture({ deviceConnection, directAccess: { allowFrom: [] } });
  expect(await (await closed.get("/connection-mode", false, relay(closed.viewer))).json()).toEqual({
    deviceName, reason: expect.stringContaining("不允许本机访问"),
  });
  const unbound = await fixture();
  await unbound.login();
  expect(await (await unbound.get("/connection-mode")).json()).toMatchObject({ deviceName: os.hostname() });
});

test.each(["direct", "online"])("a %s Workspace rename updates the Profile YAML and rejects stale or invalid changes", async mode => {
  const f = await fixture();
  const remote = { accountId: "authorized", profileId: "owner", sessionId: "test", origin: "https://example.com",
    signal: new AbortController().signal, expiresAt: Date.now() + 60_000 };
  const headers = (): Record<string, string> => mode === "online"
    ? { Origin: remote.origin, "x-agentbot-relay-authorization": f.viewer.remoteRequests.issue(remote) } : {};
  const session = mode === "direct" ? (await f.login()).session : await (await f.get("/session", false, headers())).json();
  const rename = (name: string, previous = os.hostname(), csrf = session.csrf) =>
    f.post("/device-name", { name, previous }, { ...headers(), "x-workspace-csrf": csrf });
  expect((await rename("Office", os.hostname(), "wrong")).status).toBe(403);
  for (const name of [" ", "a".repeat(101), "bad\nname", "${HOME}"]) {
    expect((await rename(name)).status).toBe(400);
  }
  expect(readWorkspaceYaml(f.root)).toBeUndefined();
  expect(await (await rename("  书房: PC #1  ")).json()).toEqual({ name: "书房: PC #1" });
  expect(readWorkspaceYaml(f.root)).toEqual({ deviceName: "书房: PC #1" });
  expect((await rename("Stale")).status).toBe(409);
  expect(await (await f.get("/connection-mode", true, headers())).json()).toMatchObject({ deviceName: "书房: PC #1" });
  const file = path.join(f.root, "config.yaml");
  fs.writeFileSync(file, fs.readFileSync(file, "utf8").replace("书房: PC #1", "Manual"));
  expect((await rename("Lost update", "书房: PC #1")).status).toBe(409);
  expect(readWorkspaceYaml(f.root)).toEqual({ deviceName: "Manual" });
  await f.login();
  expect(await (await f.get("/connection-mode")).json()).toMatchObject({ deviceName: "Manual" });
});

test.each(["direct", "online"])("a valid %s Workspace session can manage updates and receive progress", async mode => {
  const updates = {
    snapshot: () => ({ enabled: false, alpha: true, currentVersion: "1.0.0", status: "idle", serverTime: 1,
      checkedAt: undefined, version: undefined, notes: undefined, englishNotes: undefined, deadline: undefined,
      error: undefined, unsupported: undefined, progress: undefined }),
    configure: vi.fn(), requestCheck: vi.fn(), act: vi.fn(),
  };
  const f = await fixture({ updates });
  expect((await f.get("/updates", false)).status).toBe(401);
  expect((await f.post("/updates", { action: "check" })).status).toBe(401);
  expect(await (await f.get("/session", false)).json()).not.toHaveProperty("softwareUpdate");
  const remote = { accountId: "authorized", profileId: "owner", sessionId: "test", origin: "https://example.com",
    signal: new AbortController().signal, expiresAt: Date.now() + 60_000 };
  const headers = (): Record<string, string> => mode === "online"
    ? { Origin: remote.origin, "x-agentbot-relay-authorization": f.viewer.remoteRequests.issue(remote) } : {};
  const session = mode === "direct" ? (await f.login()).session : await (await f.get("/session", false, headers())).json();
  expect(session.softwareUpdate).toEqual(updates.snapshot());
  const get = (route: string) => f.get(route, true, headers());
  const post = (body: object, csrf = session.csrf) => f.post("/updates", body, { ...headers(), "x-workspace-csrf": csrf });
  expect(await (await get("/updates")).json()).toEqual(updates.snapshot());
  expect((await post({ action: "check" }, "invalid")).status).toBe(403);
  expect(updates.requestCheck).not.toHaveBeenCalled();
  expect((await post({ action: "check" })).status).toBe(200);
  expect(updates.requestCheck).toHaveBeenCalledOnce();
  expect((await post({ action: "configure", field: "alpha", value: false })).status).toBe(200);
  expect(updates.configure).toHaveBeenCalledWith("alpha", false);
  for (const action of ["install", "cancel"]) {
    expect((await post({ action, version: "1.0.1" })).status).toBe(200);
    expect(updates.act).toHaveBeenCalledWith(action, "1.0.1");
  }
  const reader = (await get("/events?page=" + randomUUID())).body!.getReader();
  try {
    const decoder = new TextDecoder();
    let data = "";
    f.service.publishUpdate();
    while (!data.includes("event: software-update\n")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("Missing Workspace update event");
      data += decoder.decode(chunk.value, { stream: true });
    }
    expect(data).toContain('"softwareUpdate":' + JSON.stringify(updates.snapshot()));
  } finally { await reader.cancel(); }
  f.setOwner("different-profile");
  expect((await post({ action: "check" })).status).toBe(401);
  expect(updates.requestCheck).toHaveBeenCalledOnce();
});

test("a cloud grant shares direct access settings but does not switch the host's device login", async () => {
  const deviceConnection = { loginState: { signedIn: false, pending: false },
    beginLogin: vi.fn(async () => "https://example.com/?login=test"), logout: vi.fn(async () => {}) };
  const f = await fixture({ deviceConnection, networkRestart: vi.fn() });
  const login = { action: "login" };
  expect((await f.get("/device-login")).status).toBe(401);
  await f.login();
  expect(await (await f.get("/device-login")).json()).toEqual({ enabled: true, signedIn: false, pending: false });
  expect((await f.post("/device-login", login, { "x-workspace-csrf": "wrong" })).status).toBe(403);
  expect((await f.post("/device-login", { ...login, server: "https://elsewhere.invalid" })).status).toBe(400);
  const remote = { accountId: "test", profileId: "owner", sessionId: "test", origin: "https://example.com",
    signal: new AbortController().signal, expiresAt: Date.now() + 60_000 };
  const relay = () => ({ Origin: remote.origin, "x-agentbot-relay-authorization": f.viewer.remoteRequests.issue(remote) });
  const session = await (await f.get("/session", false, relay())).json();
  expect(session.csrf).toBeTruthy();
  expect(session.canManageNetwork).toBe(true);
  const settings = await (await f.get("/network-settings", false, relay())).json();
  expect(settings).toEqual(await (await f.get("/network-settings")).json());
  expect((await f.post("/network-settings", settings, { ...relay(), "x-workspace-csrf": "bad" })).status).toBe(403);
  const saved = await f.post("/network-settings", { ...settings, allowFrom: "192.168.0.0/24" },
    { ...relay(), "x-workspace-csrf": session.csrf });
  expect(saved.status).toBe(200);
  expect(await (await f.get("/network-settings")).json()).toMatchObject({ allowFrom: "192.168.0.0/24" });
  expect((await f.get("/device-login", false, relay())).status).toBe(403);
  expect((await f.post("/device-login", { action: "logout" }, { ...relay(), "x-workspace-csrf": session.csrf })).status).toBe(403);
  expect(deviceConnection.beginLogin).not.toHaveBeenCalled();
  expect(deviceConnection.logout).not.toHaveBeenCalled();
  expect(await (await f.post("/device-login", login)).json()).toMatchObject({ url: "https://example.com/?login=test" });
  expect(deviceConnection.beginLogin).toHaveBeenCalledOnce();
});

test("Workspace pet access requires a valid origin, login and CSRF token", async () => {
  const pet = { request: vi.fn(async () => ({ status: "ready" })), chatStarted: vi.fn(), close: vi.fn() };
  const f = await fixture({ pet });
  const open = { op: "open" };
  expect((await f.post("/pet", open)).status).toBe(401);
  await f.login();
  expect((await f.post("/pet", open, { "x-workspace-csrf": "wrong" })).status).toBe(403);
  expect((await f.post("/pet", open, { Origin: "https://elsewhere.invalid" })).status).toBe(403);
  expect(pet.request).not.toHaveBeenCalled();
  expect(await (await f.post("/pet", open)).json()).toEqual({ status: "ready" });
  expect(pet.request).toHaveBeenCalledWith(open, {});
  const refresh = { op: "tick", city: "task-b", refresh: true, active: true };
  await f.post("/pet", refresh);
  expect(pet.request).toHaveBeenLastCalledWith(refresh, { city: "task-b" });
  expect(JSON.stringify(pet.request.mock.calls)).not.toContain("hidden-acp");
  const tick = { op: "tick", city: "hidden-acp", active: true };
  await f.post("/pet", tick);
  expect(pet.request).toHaveBeenLastCalledWith(tick, {});
});

const readWorkspaceYaml = (root: string) =>
  appConfigSchema.parse(YAML.parse(fs.readFileSync(path.join(root, "config.yaml"), "utf8"))).workspace;

test("task subtitles and display settings follow the profile across account changes and manual edits", async () => {
  const device = {accountId:"account-a" as string | undefined,loginState:{signedIn:true,pending:false},
    beginLogin:vi.fn(async () => ""),logout:vi.fn(async () => {})};
  const f = await fixture({deviceConnection:device});
  const settings = async () => (await (await f.get("/session")).json()).taskListSettings;
  const pathName = "/task-list-settings", hidden = {showSubtitles:false};
  expect(await settings()).toBeUndefined();
  await f.login();
  expect(await settings()).toEqual({showSubtitles:true});
  expect((await f.post(pathName,hidden,{"x-workspace-csrf":"invalid"})).status).toBe(403);
  expect((await f.post(pathName,{...hidden,accountId:"account-b"})).status).toBe(400);
  expect(await (await f.post(pathName,hidden)).json()).toEqual(hidden);
  expect(await settings()).toEqual(hidden);
  device.accountId = "account-b";
  expect(await settings()).toEqual(hidden);
  device.accountId = undefined;
  expect(await settings()).toEqual(hidden);
  device.accountId = "account-a";
  expect((await (await f.post("/login",{},{Cookie:""})).json()).taskListSettings).toEqual(hidden);
  expect((await f.post("/display-settings",{preferences:{previewFontSize:29}})).status).toBe(400);
  expect((await f.post("/display-settings",{preferences:{theme:"dark",previewFontSize:16}})).status).toBe(200);
  expect((await f.post("/display-settings",{initialize:true,preferences:{theme:"light",previewWrap:true}})).status).toBe(200);
  expect(readWorkspaceYaml(f.root)).toEqual({...hidden,theme:"dark",previewFontSize:16,previewWrap:true});
  const file = path.join(f.root,"config.yaml");
  fs.writeFileSync(file,fs.readFileSync(file,"utf8").replace("showSubtitles: false","showSubtitles: true").replace("previewWrap: true",""));
  expect(await settings()).toEqual({showSubtitles:true});
  expect((await f.post("/display-settings",{initialize:true,preferences:{previewWrap:true}})).status).toBe(200);
  expect(readWorkspaceYaml(f.root)).not.toHaveProperty("previewWrap");
});

test("upgrade imports old profile settings once, only after a successful YAML write", async () => {
  const f = await fixture(), owner = f.store.identity.profile.id;
  const file = path.join(f.root,"config.yaml"), original = fs.readFileSync(file,"utf8");
  const settings = new SettingsStore(file,appConfigSchema.parse(YAML.parse(original)));
  const db = new Database(path.join(f.root,"store.sqlite"));
  try {
    db.exec(`CREATE TABLE workspace_task_list_settings (owner_id TEXT, account_id TEXT, show_subtitles INTEGER);
      CREATE TABLE workspace_suggestion_settings (owner_id TEXT, value_json TEXT)`);
    db.prepare("INSERT INTO workspace_task_list_settings VALUES (?, 'a', 0), (?, '', 1), (?, 'b', 1)").run(owner,owner,owner);
    db.prepare("INSERT INTO workspace_suggestion_settings VALUES (?, ?)").run(owner,JSON.stringify({
      enabled:true, prediction:{enabled:false,model:"old-model"}
    }));
    fs.writeFileSync(file,"not: [valid");
    expect(() => migrateWorkspaceSettings(f.store,settings,"a")).toThrow();
    fs.writeFileSync(file,original+"# Keep me\nworkspace:\n  suggestion:\n    enabled: false\n");
    migrateWorkspaceSettings(f.store,settings,"a");
    expect(readWorkspaceYaml(f.root)).toEqual({showSubtitles:false,suggestion:{enabled:false},prediction:{enabled:false,model:"old-model"}});
    expect(fs.readFileSync(file,"utf8")).toContain("# Keep me");
    expect(db.prepare("SELECT count(*) FROM workspace_task_list_settings").pluck().get()).toBe(0);
    expect(db.prepare("SELECT count(*) FROM workspace_suggestion_settings").pluck().get()).toBe(0);
    fs.writeFileSync(file,original);
    db.prepare("INSERT INTO workspace_task_list_settings VALUES (?, 'a', 0)").run(owner);
    migrateWorkspaceSettings(f.store,settings,"a");
    expect(readWorkspaceYaml(f.root)).toBeUndefined();
  } finally { db.close(); }
});

test("model tests use a fixed prompt, distinguish transient failures and clear unavailable models on recovery", async () => {
  const calls:unknown[] = [];
  let status = 404;
  const endpoint = createServer(async (req,res) => {
    if (req.method === "GET") {
      res.end(JSON.stringify({data:[{id:"remote",available:false},{id:"limited",usage_limited:true}]}));
      return;
    }
    let text = "";
    for await (const chunk of req) text += chunk;
    calls.push(JSON.parse(text));
    res.writeHead(status);
    res.end(JSON.stringify(status === 200 ? {output_text:"OK"} : {error:"private upstream message"}));
  });
  await new Promise<void>(resolve => endpoint.listen(0,"127.0.0.1",resolve));
  try {
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("No test endpoint");
    const f = await fixture();
    await f.login();
    f.turn("task-a","one");
    const route = "/draft-responses";
    const config = {action:"save",name:"Local",models:["manual"],url:"http://127.0.0.1:"+address.port,apiKey:"secret"};
    const {id} = (await (await f.post(route,config)).json()).apis[0];
    const request = {action:"test",id,model:"manual"};
    const before = await (await f.get("/draft-statistics")).json();
    expect((await f.post(route,request,{"x-workspace-csrf":"bad"})).status).toBe(403);
    expect((await f.post(route,{...request,model:"other"})).status).toBe(409);
    expect((await f.post(route,{...request,text:"not allowed"})).status).toBe(400);
    expect(calls).toHaveLength(0);
    const list = async () => (await (await f.get(route)).json()).apis[0].unavailable;
    await f.post(route,{action:"refresh",id});
    expect(await list()).toEqual(["remote","limited"]);
    const check = async () => {
      const result = await (await f.post(route,request)).json();
      expect(JSON.stringify(result)).not.toMatch(/secret|private upstream message/);
      return result;
    };
    expect(await check()).toMatchObject({result:{ok:false,message:expect.stringContaining("404")}});
    expect(calls[0]).toMatchObject({model:"manual",store:false,tools:[],tool_choice:"none",
      input:[{role:"user",content:[{type:"input_text",text:"Hello"}]}]});
    expect(JSON.stringify(calls)).not.toContain("prompt-one");
    expect(await list()).toContain("manual");
    status = 200;
    expect(await check()).toMatchObject({result:{ok:true,elapsedMs:expect.any(Number)}});
    for (status of [401,429,503]) expect(await check()).toMatchObject({result:{ok:false}});
    expect(await list()).toEqual(["remote","limited"]);
    expect(await (await f.get("/draft-statistics")).json()).toEqual(before);
  } finally { endpoint.closeAllConnections(); endpoint.close(); }
});

test("direct Responses APIs use private profile YAML, separate models, bounded history and actual non-cached usage", async () => {
  const calls: {url?:string; auth?:string; body:Record<string,unknown>}[] = [];
  const endpoint = createServer(async (req,res) => {
    if (req.method === "GET" && req.url === "/v1/models" && req.headers.authorization === "Bearer test-secret") {
      res.end(JSON.stringify({data:[{id:"inline"},{id:"inline"}]})); return;
    }
    let text = "";
    for await (const chunk of req) text += chunk;
    calls.push({url:req.url,auth:req.headers.authorization,body:JSON.parse(text)});
    res.setHeader("Content-Type","application/json");
    res.end(JSON.stringify({status:"completed",output:[
      {type:"reasoning"},{type:"message",role:"assistant",content:[{type:"output_text",text:"验证边界条件"}]},
    ],usage:{input_tokens:100,input_tokens_details:{cached_tokens:96},output_tokens:8}}));
  });
  await new Promise<void>(resolve => endpoint.listen(0,"127.0.0.1",resolve));
  try {
    const address = endpoint.address();
    if (!address || typeof address === "string") throw new Error("No test endpoint");
    const url = "http://127.0.0.1:"+address.port+"/v1";
    const f = await fixture();
    await f.login();
    f.turn("task-a","one");
    const route = "/draft-responses";
    const config = {action:"save",name:"Local",models:["suggest"],url,apiKey:"test-secret"};
    expect((await f.post(route,config,{"x-workspace-csrf":"bad"})).status).toBe(403);
    expect((await f.post(route,{...config,url:"http://example.org"})).status).toBe(400);
    const response = await (await f.post(route,config)).json();
    expect(response.apis).toMatchObject([{id:expect.any(String),name:"Local",url:url+"/responses",models:config.models,hasKey:true,stale:true}]);
    const api = response.apis[0].id;
    const refresh = {action:"refresh",id:api};
    expect((await f.post(route,refresh,{"x-workspace-csrf":"bad"})).status).toBe(403);
    expect(await (await f.post(route,refresh)).json()).toMatchObject({
      refreshed:true,api:{manualModels:["suggest"],models:["suggest","inline"],stale:false},
    });
    expect(fs.readFileSync(path.join(f.root,"responses-apis.yaml"),"utf8")).toContain("test-secret");
    expect((await f.post(route,{...config,id:api,url:url+"/other",apiKey:""})).status).toBe(400);
    expect((await f.post(route,{...config,id:api,name:"Edited",apiKey:""})).status).toBe(200);
    expect(await (await f.get(route)).text()).not.toContain("test-secret");
    const native = {enabled:true,agent:"@agentbot",provider:api};
    expect((await f.post("/draft-suggestion-settings",{...native,model:"unknown"})).status).toBe(400);
    expect((await f.post("/draft-suggestion-settings",{...native,model:"suggest",thinking:"low"})).status).toBe(200);
    expect((await f.post("/input-prediction-settings",{...native,model:"inline"})).status).toBe(200);
    expect((await f.post(route,{...config,id:api,models:[]})).status).toBe(409);
    expect((await f.post(route,{...config,id:api,models:["suggest","extra"]})).status).toBe(200);
    expect(JSON.stringify(readWorkspaceYaml(f.root))).not.toContain("test-secret");
    expect(await (await f.post("/draft-suggestion",{task:"task-a",turn:"one"})).json()).toMatchObject({suggestion:"验证边界条件"});
    const page = randomUUID(), reader = (await f.get("/events?page="+page)).body!.getReader();
    try {
      for (const revision of [1,2]) {
        const result = await f.post("/input-prediction",{page,task:"task-a",revision,action:"predict",draft:"请帮我"+revision});
        expect(await result.json()).toMatchObject({text:"验证边界条件"});
      }
    } finally { await reader.cancel(); }
    expect(calls).toHaveLength(3);
    expect(calls[0]!.body).toMatchObject({model:"suggest",reasoning:{effort:"low"}});
    for (const call of calls) {
      expect(call).toMatchObject({url:"/v1/responses",auth:"Bearer test-secret",
        body:{tools:[],tool_choice:"none",store:false,stream:false}});
      expect(JSON.stringify(call.body.input)).toContain("prompt-one");
    }
    expect(calls[2]!.body.model).toBe("inline");
    expect(calls[2]!.body.reasoning).toBeUndefined();
    expect(JSON.stringify(calls[2]!.body.input)).not.toContain("请帮我1");
    expect(f.store.workspaceDraftStats("owner")).toMatchObject({
      suggestion:{tokens:12,reported:1,executions:1},prediction:{tokens:24,reported:2,executions:2}});
    f.turn("task-a","two","one");
    await f.post("/draft-suggestion",{task:"task-a",turn:"two"});
    const text = (i:number) => (calls[i]!.body.input as {content:{text:string}[]}[])[0]!.content[0]!.text;
    expect(text(3).startsWith(text(0)+"\n")).toBe(true);
    expect(text(3).slice(text(0).length)).toContain("prompt-two");
    expect(text(3).slice(text(0).length)).not.toContain("prompt-one");
    expect(calls[3]!.body.store).toBe(false);
    f.turn("task-a","other-branch","one");
    await f.post("/draft-suggestion",{task:"task-a",turn:"other-branch"});
    expect(text(4)).toContain("prompt-other-branch");
    expect(text(4)).not.toContain("prompt-two");
    expect((await f.post(route,{action:"remove",id:api})).status).toBe(409);
    await f.post("/draft-suggestion-settings",{enabled:true});
    await f.post("/input-prediction-settings",{enabled:true});
    expect(await (await f.post(route,{action:"remove",id:api})).json()).toEqual({apis:[]});
    expect(fs.readFileSync(path.join(f.root,"responses-apis.yaml"),"utf8")).not.toContain("test-secret");
  } finally { endpoint.closeAllConnections(); endpoint.close(); }
});

function suggestionAgent() {
  let notify: (method:string, data:unknown) => void = () => {};
  const thread = {
    signal:new AbortController().signal,
    onNotification(listener:typeof notify) { notify = listener; return () => { notify = () => {}; }; },
    start:vi.fn(async (_prompt:string) => "draft-turn"),
    interrupt:vi.fn(async () => {}),
    close:vi.fn(async () => {}),
  };
  const openReadOnlyThread = vi.fn(async () => thread);
  const complete = (text:string,id?:string) => notify("turn/completed",{turn:{id,status:"completed",items:[{type:"agentMessage",text}]}});
  const usage = (outputTokens:number, turnId = "draft-turn") => notify("thread/tokenUsage/updated",{
    turnId,tokenUsage:{last:{inputTokens:120,cachedInputTokens:100,outputTokens},total:{totalTokens:10000}},
  });
  return {thread, openReadOnlyThread, complete, usage, tool:() => notify("item/started",{item:{type:"commandExecution"}})};
}

test.each(["codex","traex"] as const)("draft helpers use a single external %s turn without attaching it", async family => {
  const {thread} = suggestionAgent();
  const sample = vi.fn(async (_prompt:string) => "哪些文件可以安全清理？");
  const openReadOnlyThread = vi.fn(async () => ({...thread,sample}));
  const remote = {id:"desktop",title:"磁盘空间",cwd:"/external",status:"idle" as const,source:"cli",model:"cloud-model",modelProvider:"cloud"};
  const readRemoteHistoryPage = vi.fn(async () => ({turns:[{turnId:"latest",status:"completed" as const,startedAt:1234,
    items:[{kind:"message" as const,role:"user" as const,id:"ask",text:"查一下 A&amp;B"},
      {kind:"message" as const,role:"assistant" as const,id:"note",text:"private progress"},
      {kind:"message" as const,role:"user" as const,id:"extra",text:"只分析"}],
    finalResponse:"缓存占用 10 GB"}]}));
  const f = await fixture({appServers:new Map([["test-agent",{getAgentFamily:()=>family,openReadOnlyThread,
    listRemoteSessions:async()=>({sessions:[remote]}),readRemoteHistoryPage}]])});
  await f.login();
  const project = (await (await f.get("/tasks")).json()).groups.find((g:{name:string})=>g.name==="external").id;
  const task = (await (await f.get("/tasks?project="+encodeURIComponent(project))).json()).items[0].id;
  const history = async () => (await f.get("/task?task="+task)).json();
  const ask = async (turn="latest",dismiss=false) => (await f.post("/draft-suggestion",{task,turn,dismiss})).json();
  expect(await history()).toMatchObject({task:{external:true,codexChat:true},head:"latest",headStatus:"completed"});
  expect(await ask("stale")).toEqual({suggestion:null});
  const result = await ask();
  expect(result).toMatchObject({suggestion:"哪些文件可以安全清理？",receipt:expect.any(String)});
  const context = {title:"磁盘空间",history:[{user:["查一下 A&B","只分析"],assistantReply:"缓存占用 10 GB"}]};
  expect(JSON.parse(sample.mock.calls[0]![0])).toEqual(context);
  expect(openReadOnlyThread).toHaveBeenCalledWith(expect.objectContaining({model:"cloud-model",modelProvider:"cloud"}),expect.anything());
  expect(await ask()).toEqual(result);
  expect(sample).toHaveBeenCalledTimes(1);
  expect(readRemoteHistoryPage).toHaveBeenCalledTimes(1);
  expect(await history()).toMatchObject({draftSuggestion:result.suggestion,draftSuggestionReceipt:result.receipt});
  expect(await (await f.get("/session?task="+task)).json()).toMatchObject({openingSuggestion:{task,turn:"latest",text:result.suggestion}});
  await ask("latest",true);
  expect(await history()).toMatchObject({draftSuggestion:null});
  expect(await ask()).toEqual({suggestion:null});
  expect(sample).toHaveBeenCalledTimes(1);
  const page = randomUUID(), reader = (await f.get("/events?page="+page)).body!.getReader();
  try {
    const response = await f.post("/input-prediction",{page,task,revision:1,action:"predict",draft:"请确认"});
    expect(await response.json()).toMatchObject({text:"哪些文件可以安全清理？"});
    expect(JSON.parse(sample.mock.calls[1]![0]).context).toEqual(context);
  } finally { await reader.cancel(); }
  const latest = await readRemoteHistoryPage();
  readRemoteHistoryPage.mockResolvedValueOnce({turns:[{...latest.turns[0]!,turnId:"new",
    items:[{kind:"message",role:"user",id:"second",text:"看一下日志"}],finalResponse:"日志占用 4 GB"},...latest.turns]});
  expect(await history()).toMatchObject({head:"new"});
  expect(await ask("new")).toMatchObject({suggestion:result.suggestion});
  expect(JSON.parse(sample.mock.calls[2]![0])).toEqual({history:[{user:["看一下日志"],assistantReply:"日志占用 4 GB"}]});
  expect(openReadOnlyThread).toHaveBeenCalledTimes(2); // One recommendation thread and one private draft thread.
  expect(f.controller.controlAttachWorkspaceChat).not.toHaveBeenCalled();
  expect(f.store.getSession(task)).toBeUndefined();
  expect(f.store.getTurnSnapshot("latest")).toBeUndefined();
});

test("external suggestions use the latest branch, stop at 20 turns and discard stale results", async () => {
  const {thread,openReadOnlyThread,complete} = suggestionAgent();
  let head = 21;
  const pages:number[] = [];
  const f = await fixture({appServers:new Map([["test-agent",{
    getAgentFamily:()=>"codex" as const,openReadOnlyThread,
    listRemoteSessions:async()=>({sessions:[{id:"desktop",cwd:"/external",status:"idle" as const,source:"cli"}]}),
    readRemoteHistoryPage:async (_id,{cursor,limit})=>{
      const first = cursor ? Number(cursor) : head;
      pages.push(first);
      return {turns:Array.from({length:Math.min(limit,first)},(_,index)=>{
        const n = first-index;
        return {turnId:"turn-"+n,status:"completed" as const,finalResponse:"answer-"+n,
          items:[{kind:"message" as const,role:"user" as const,id:"user",text:"question-"+n}]};
      }),nextCursor:first>limit?String(first-limit):undefined};
    },
  }]])});
  await f.login();
  const project = (await (await f.get("/tasks")).json()).groups.find((g:{name:string})=>g.name==="external").id;
  const task = (await (await f.get("/tasks?project="+encodeURIComponent(project))).json()).items[0].id;
  await f.get("/task?task="+task);
  const pending = f.post("/draft-suggestion",{task,turn:"turn-21"});
  await vi.waitFor(()=>expect(thread.start).toHaveBeenCalledOnce());
  expect(pages).toEqual([21,17,13,9,5]);
  const {history} = JSON.parse(thread.start.mock.calls[0]![0]);
  expect(history).toHaveLength(20);
  expect(history[0]).toEqual({user:["question-2"]});
  expect(history.at(-1)).toEqual({user:["question-21"],assistantReply:"answer-21"});
  head++;
  await f.get("/task?task="+task);
  complete("obsolete");
  expect(await (await pending).json()).toEqual({suggestion:null});
  expect(f.store.getTaskMetadata(task,"workspace-draft-suggestion","owner")).toBeUndefined();
});

test("draft helpers default on independently and keep saved opt-outs", async () => {
  const f = await fixture();
  const preferences = async () => (await (await f.get("/session")).json()).suggestionSettings;
  expect(await preferences()).toBeUndefined();
  await f.login();
  expect(await preferences()).toEqual({enabled:true,prediction:{enabled:true}});
  expect(readWorkspaceYaml(f.root)).toBeUndefined();
  await f.post("/input-prediction-settings",{enabled:false});
  expect(await preferences()).toEqual({enabled:true,prediction:{enabled:false}});
  await f.post("/draft-suggestion-settings",{enabled:false});
  expect(await preferences()).toEqual({enabled:false,prediction:{enabled:false}});
  const previous = {enabled:false,agent:"test-agent",model:"model-a"};
  const file = path.join(f.root,"config.yaml");
  fs.writeFileSync(file,YAML.stringify({...YAML.parse(fs.readFileSync(file,"utf8")),workspace:{suggestion:previous}}));
  expect(await preferences()).toEqual({...previous,prediction:{enabled:true}});
});

test("input prediction follows the selected task model and uses its lowest effort without changing the task", async () => {
  const {thread,openReadOnlyThread,complete} = suggestionAgent();
  const f = await fixture({appServers:new Map([["test-agent",{openReadOnlyThread}]])});
  await f.login();
  f.turn("task-a","one");
  const selected = {model:"selected",modelProvider:"cloud",reasoningEffort:"high"};
  f.store.updateRuntimeSession("task-a",selected);
  f.controller.controlWorkspaceDraftSettings.mockResolvedValue({ permissions:"auto",model:"other",provider:"cloud",providers:[],thinking:undefined,
    models:[{id:"other",isDefault:true,supportedReasoningEfforts:[{value:"high"}]},
      {id:"selected",isDefault:false,supportedReasoningEfforts:["high","low","minimal"].map(value => ({value}))}]});
  const page = randomUUID(), reader = (await f.get("/events?page="+page)).body!.getReader();
  try {
    const first = f.post("/input-prediction",{page,action:"predict",task:"task-a",revision:1,draft:"为什么"});
    await vi.waitFor(() => expect(thread.start).toHaveBeenCalledOnce());
    expect(f.controller.controlWorkspaceDraftSettings).toHaveBeenCalledWith("test-agent","cloud");
    expect(openReadOnlyThread).toHaveBeenCalledWith(expect.objectContaining({model:"selected",modelProvider:"cloud"}),
      expect.objectContaining({effort:"minimal",textOnly:true}));
    complete("没有显示？");
    const prediction = await (await first).json();
    expect(prediction).toMatchObject({text:"没有显示？",receipt:expect.any(String)});
    expect((await f.post("/draft-statistics",{receipt:prediction.receipt},{"x-workspace-csrf":"invalid"})).status).toBe(403);
    await f.post("/draft-statistics",{receipt:prediction.receipt});
    expect(await (await f.get("/draft-statistics")).json()).toEqual({prediction:{
      executions:1, completed:1, generated:1, accepted:1, tokens:0, reported:0, elapsedMs:expect.any(Number),
    }});
    expect(f.store.getSession("task-a")).toMatchObject(selected);
  } finally { await reader.cancel(); }
});

test("input prediction reuses the page thread during active turns, edits, removals and subsequent turns", async () => {
  const {thread,openReadOnlyThread,complete} = suggestionAgent();
  const f = await fixture({appServers:new Map([["predictor",{openReadOnlyThread}]])});
  await f.login();
  f.turn("task-a","one",undefined,"running");
  const page = randomUUID(), reader = (await f.get("/events?page="+page)).body!.getReader();
  const settings = {enabled:true,agent:"predictor",provider:"cloud",model:"cloud-model",thinking:"high"};
  const ask = (revision:number,draft:string,attachments:unknown[]=[]) =>
    f.post("/input-prediction",{page,action:"predict",task:"task-a",revision,draft,attachments});
  try {
    expect(await (await ask(1,"为什么")).json()).toEqual({text:null});
    await f.post("/input-prediction-settings",settings);
    await f.post("/draft-suggestion-settings",{enabled:false});
    expect(readWorkspaceYaml(f.root)).toEqual({suggestion:{enabled:false},prediction:settings});
    const file = {kind:"file",id:"attachment",name:"report.txt",size:42,type:"text/plain"};
    expect((await ask(2,"",[{...file,data:"must not reach the model"}])).status).toBe(400);
    const first = ask(3,"为什么",[file,{kind:"reference",id:"ref",title:"测试",quote:"message"}]);
    await vi.waitFor(() => expect(thread.start).toHaveBeenCalledOnce());
    expect(openReadOnlyThread).toHaveBeenCalledWith(expect.objectContaining({model:"cloud-model",modelProvider:"cloud"}),
      expect.objectContaining({effort:"high",textOnly:true}));
    expect(JSON.parse(thread.start.mock.calls[0]![0])).toMatchObject({
      draft:"为什么",attachments:[file,{quote:"message"}],context:{history:[{user:["prompt-one"]}]},
    });
    complete("没有显示？");
    expect(await (await first).json()).toMatchObject({text:"没有显示？"});
    const changed = ask(4,"检查一下");
    await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(2));
    expect(JSON.parse(thread.start.mock.calls[1]![0])).toEqual({
      draft:"检查一下",attachments:[],removed:["attachment","ref"],imageIds:[],
    });
    complete("状态"); await changed;
    const finished = f.turn("task-a","one");
    f.turn("task-a","two","one","running");
    const next = ask(5,"然后");
    await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(3));
    expect(JSON.parse(thread.start.mock.calls[2]![0])).toEqual({
      contextDelta:{history:[{user:[],assistantReply:finished.finalResponse},{user:["prompt-two"]}]},
      draft:"然后",attachments:[],removed:[],imageIds:[],
    });
    complete("NONE");
    expect(await (await next).json()).toMatchObject({text:null});
    expect(f.store.workspaceDraftStats("owner")).toMatchObject({prediction:{executions:3,completed:3,generated:2,accepted:0}});
    expect(openReadOnlyThread).toHaveBeenCalledOnce();
    expect(thread.close).not.toHaveBeenCalled();
    await f.post("/input-prediction-settings",{enabled:false});
    await vi.waitFor(() => expect(thread.close).toHaveBeenCalledOnce());
  } finally { await reader.cancel(); }
});

test("input prediction survives credential renewal on the same page but closes on logout", async () => {
  const {thread} = suggestionAgent();
  const sample = vi.fn(async (_prompt:string) => "哪些文件？");
  const openReadOnlyThread = vi.fn(async () => ({...thread,sample}));
  const f = await fixture({appServers:new Map([["test-agent",{openReadOnlyThread}]])});
  await f.login();
  f.turn("task-a","one");
  const page = randomUUID();
  const predict = (revision:number) => f.post("/input-prediction",{page,task:"task-a",revision,action:"predict",draft:"请检查"+revision});
  let reader = (await f.get("/events?page="+page)).body!.getReader();
  try {
    expect(await (await predict(1)).json()).toMatchObject({text:"哪些文件？"});
    await reader.cancel();
    vi.useFakeTimers({toFake:["Date"]});
    vi.setSystemTime(Date.now()+24*60*60_000);
    expect((await predict(2)).status).toBe(401);
    await f.login();
    reader = (await f.get("/events?page="+page)).body!.getReader();
    expect(await (await predict(3)).json()).toMatchObject({text:"哪些文件？"});
    expect(openReadOnlyThread).toHaveBeenCalledOnce();
    expect(sample.mock.calls[0]![0]).toContain("prompt-one");
    expect(sample.mock.calls[1]![0]).not.toContain("prompt-one");
    await f.post("/logout",{});
    await vi.waitFor(() => expect(thread.close).toHaveBeenCalledOnce());
  } finally {
    vi.useRealTimers();
    await reader.cancel();
  }
});

test("warm input prediction appends only new official rows, including same-turn steering, and rebases after reset", async () => {
  const {thread,openReadOnlyThread,complete} = suggestionAgent();
  const f = await fixture({appServers:new Map([["predictor",{openReadOnlyThread}]])});
  await f.login();
  await f.post("/input-prediction-settings",{enabled:true,agent:"predictor",provider:"cloud",model:"cloud-model",thinking:"high"});
  for (let i=1;i<=20;i++) f.turn("task-a","t"+i,i>1 ? "t"+(i-1) : undefined);
  const active = f.turn("task-a","current","t20","running");
  const page = randomUUID(), reader = (await f.get("/events?page="+page)).body!.getReader();
  thread.start.mockImplementation(async () => { queueMicrotask(() => complete("NONE")); return "draft-turn"; });
  let revision = 0;
  const predict = async () => {
    const response = await f.post("/input-prediction",{page,action:"predict",task:"task-a",revision:++revision,draft:"接着"+revision});
    expect(await response.json()).toMatchObject({text:null});
    return JSON.parse(thread.start.mock.calls[revision-1]![0]);
  };
  try {
    const first = await predict();
    expect(first.context.history).toHaveLength(20);
    expect(first.context.history[0]).toEqual({user:["prompt-t2"]});
    expect(first.context.history.filter((row:{assistantReply?:string}) => row.assistantReply)).toHaveLength(2);
    expect(first.context.history.at(-1)).toEqual({user:["prompt-current"]});
    for (const id of ["one","two"]) {
      active.activities.push({kind:"user",id:"steer:workspace:"+id,text:"补充"});
      f.store.saveTurnSnapshot("current","task-a",active);
      const request = await predict();
      expect(request.context).toBeUndefined();
      expect(request.contextDelta).toEqual({history:[{user:["补充"]}]});
    }
    f.store.updateRuntimeSession("task-a",{lastTurnStatus:"failed"});
    expect(await predict()).toEqual({draft:"接着4",attachments:[],removed:[],imageIds:[]});
    active.status = "completed";
    active.finalResponse = "最终回复";
    f.store.saveTurnSnapshot("current","task-a",active);
    f.store.updateRuntimeSession("task-a",{lastTurnStatus:"completed"});
    expect((await predict()).contextDelta).toEqual({history:[{user:[],assistantReply:"最终回复"}]});
    expect(await predict()).toEqual({draft:"接着6",attachments:[],removed:[],imageIds:[]});
    const pending = f.turn("task-a","pending_next","current","running");
    expect(await predict()).toEqual({draft:"接着7",attachments:[],removed:[],imageIds:[]});
    f.store.promotePendingTurn("pending_next","next","task-a",{...pending,turnId:"next"});
    f.store.saveTurnParent("next","task-a","current");
    f.store.updateRuntimeSession("task-a",{lastTurnId:"next"});
    expect((await predict()).contextDelta).toEqual({history:[{user:[pending.prompt]}]});
    f.store.updateRuntimeSession("task-a",{lastTurnId:"t2"});
    const reset = await predict();
    expect(reset.context.history.map((row:{user:string[]}) => row.user)).toEqual([["prompt-t1"],["prompt-t2"]]);
    expect(reset.contextDelta).toBeUndefined();
    expect(openReadOnlyThread).toHaveBeenCalledTimes(2);
    expect(thread.close).toHaveBeenCalledOnce();
  } finally { await reader.cancel(); }
});

test("draft suggestions use only recent public branch messages in one temporary thread shared across tabs", async () => {
  const {thread,openReadOnlyThread,complete,usage} = suggestionAgent();
  const f = await fixture({appServers:new Map([["predictor",{openReadOnlyThread}]])});
  await f.login();
  for (let i = 1; i <= 21; i++) f.turn("task-a","t"+i,i > 1 ? "t"+(i-1) : undefined);
  f.turn("task-a","removed","t21");
  const latest = f.turn("task-a","current","t21");
  latest.activities.push({kind:"user",id:"steer:workspace:test",text:"include followup"});
  latest.progressText = "private commentary";
  latest.finalResponse = "public answer";
  f.store.saveTurnSnapshot("current","task-a",latest);
  const settings = {enabled:true,agent:"predictor",provider:"cloud",model:"cloud-model",thinking:"high"};
  const input = {task:"task-a",turn:"current"};
  const ask = () => f.post("/draft-suggestion",input).then(r => r.json());
  expect(await ask()).toEqual({suggestion:null});
  expect((await f.post("/draft-suggestion-settings",settings,{"x-workspace-csrf":"invalid"})).status).toBe(403);
  expect(await (await f.post("/draft-suggestion-settings",settings)).json()).toEqual(settings);
  expect((await f.post("/draft-suggestion",input,{"x-workspace-csrf":"invalid"})).status).toBe(403);
  expect(await (await f.post("/draft-suggestion",{...input,turn:"removed"})).json()).toEqual({suggestion:null});
  const both = Promise.all([ask(),ask()]);
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(1));
  expect(openReadOnlyThread).toHaveBeenCalledWith(expect.objectContaining({model:"cloud-model",modelProvider:"cloud"}),
    expect.objectContaining({effort:"high",textOnly:true}));
  const prompt = thread.start.mock.calls[0]![0];
  const history = JSON.parse(prompt).history;
  expect(history).toHaveLength(20);
  expect(history.slice(0,18)).toEqual(Array.from({length:18},(_,i) => ({user:["prompt-t"+(i+3)]})));
  expect(history[18]).toEqual({user:["prompt-t21"],assistantReply:expect.stringContaining("**answer**")});
  expect(history[19]).toEqual({user:["prompt-current","include followup"],assistantReply:"public answer"});
  expect(prompt).not.toMatch(/private commentary|removed/);
  usage(1); usage(5); usage(700,"unrelated");
  complete("检查一下改动");
  const [first,second] = await both;
  expect(first).toEqual({suggestion:"检查一下改动",receipt:expect.any(String)});
  expect(second).toEqual(first);
  const {receipt} = first;
  expect((await (await f.get("/task?task=task-a&initial=1")).json()).draftSuggestionReceipt).toBe(receipt);
  f.store.acceptWorkspaceDraft("other",receipt);
  expect(f.store.workspaceDraftStats("other")).toEqual({});
  expect(f.store.workspaceDraftStats("owner")).toMatchObject({suggestion:{accepted:0}});
  await Promise.all([f.post("/draft-statistics",{receipt}),f.post("/draft-statistics",{receipt})]);
  const reopened = new StateStore(path.join(f.root,"store.sqlite"));
  try {
    expect(reopened.workspaceDraftStats("owner")).toEqual({suggestion:{
      executions:1,completed:1,generated:1,accepted:1,tokens:25,reported:1,elapsedMs:expect.any(Number),
    }});
    expect(readWorkspaceYaml(f.root)?.suggestion).toEqual(settings);
    expect(reopened.getTaskMetadata("task-a","workspace-draft-suggestion","owner")).toContain("检查一下改动");
    expect(reopened.getTaskMetadata("task-a","workspace-draft-suggestion","other")).toBeUndefined();
  } finally { reopened.close(); }
  expect(await (await f.get("/session")).json()).toMatchObject({suggestionSettings:settings});
  const openingSuggestion = {task:"task-a",turn:"current",text:"检查一下改动"};
  expect((await (await f.get("/session?task=task-a",false)).json()).openingSuggestion).toBeUndefined();
  expect((await (await f.get("/session?task=task-b")).json()).openingSuggestion).toBeUndefined();
  expect((await (await f.get("/session?task=task-a")).json()).openingSuggestion).toEqual(openingSuggestion);
  expect((await (await f.post("/login?task=task-a",{},{Cookie:""})).json()).openingSuggestion).toEqual(openingSuggestion);
  expect((await (await f.get("/task?task=task-a&initial=1")).json()).draftSuggestion).toBe("检查一下改动");
  await f.post("/draft-suggestion-settings",{...settings,thinking:"low"});
  expect((await (await f.get("/session?task=task-a")).json()).openingSuggestion).toBeUndefined();
  expect((await (await f.get("/task?task=task-a")).json()).draftSuggestion).toBeUndefined();
  await f.post("/draft-suggestion-settings",settings);
  expect(await ask()).toEqual(first);
  expect(f.store.workspaceDraftStats("owner")).toMatchObject({suggestion:{executions:1,accepted:1}});
  await f.post("/draft-suggestion",{...input,dismiss:true});
  expect((await (await f.get("/session?task=task-a")).json()).openingSuggestion).toBeUndefined();
  expect((await (await f.get("/task?task=task-a")).json()).draftSuggestion).toBeNull();
  expect(await ask()).toEqual({suggestion:null});
  expect(f.store.getTaskMetadata("task-a","workspace-draft-suggestion","owner")).not.toContain("检查一下改动");
  expect(thread.close).toHaveBeenCalledTimes(1);
  expect(thread.start).toHaveBeenCalledTimes(1);
  expect(f.store.getSession("task-a")?.lastTurnId).toBe("current");
});

test("draft suggestions reuse the task thread across NONE, skipped turns and new sends, rebuilding on reset", async () => {
  const {thread,openReadOnlyThread,complete} = suggestionAgent();
  const f = await fixture({appServers:new Map([["test-agent",{openReadOnlyThread}]])});
  await f.login();
  const ask = (turn:string) => f.post("/draft-suggestion",{task:"task-a",turn}).then(r => r.json());
  f.turn("task-a","one");
  const first = ask("one");
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledOnce());
  complete("NONE");
  expect(await first).toEqual({suggestion:null});
  const opened = f.controller.controlWorkspaceDraftSettings.mock.calls.length;
  f.store.previews.event({type:"turn_started",sessionId:"task-a",turnId:"two",startedAt:Date.now()});
  f.turn("task-a","two","one");
  const latest = f.turn("task-a","three","two");
  latest.activities.push({kind:"user",id:"steer:workspace:added",text:"再看这个边界"});
  f.store.saveTurnSnapshot("three","task-a",latest);
  thread.start.mockImplementationOnce(async () => {
    complete("上一轮迟到的结果","draft-turn");
    return "new-turn";
  });
  const next = ask("three");
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(2));
  expect(JSON.parse(thread.start.mock.calls[1]![0])).toEqual({history:[
    {user:["prompt-two"],assistantReply:latest.finalResponse},
    {user:["prompt-three","再看这个边界"],assistantReply:latest.finalResponse},
  ]});
  complete("验证边界","new-turn");
  expect(await next).toMatchObject({suggestion:"验证边界"});
  expect(openReadOnlyThread).toHaveBeenCalledOnce();
  expect(f.controller.controlWorkspaceDraftSettings.mock.calls).toHaveLength(opened);
  expect(thread.close).not.toHaveBeenCalled();

  f.turn("task-a","after-reset","one");
  const reset = ask("after-reset");
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(3));
  expect(thread.close).toHaveBeenCalledOnce();
  expect(openReadOnlyThread).toHaveBeenCalledTimes(2);
  const prompt = thread.start.mock.calls[2]![0];
  expect(prompt).toContain("prompt-one");
  expect(prompt).toContain("prompt-after-reset");
  expect(prompt).not.toMatch(/prompt-two|prompt-three/);
  complete("检查新分支");
  expect(await reset).toMatchObject({suggestion:"检查新分支"});
  await f.post("/draft-suggestion-settings",{enabled:false});
  await vi.waitFor(() => expect(thread.close).toHaveBeenCalledTimes(2));
});

test("draft suggestions survive credential expiry for the same owner but close on explicit logout", async () => {
  const {thread} = suggestionAgent();
  const sample = vi.fn(async (_prompt:string) => "检查一下");
  const openReadOnlyThread = vi.fn(async () => ({...thread,sample}));
  const f = await fixture({appServers:new Map([["test-agent",{openReadOnlyThread}]])});
  const ask = (turn:string) => f.post("/draft-suggestion",{task:"task-a",turn});
  await f.login();
  f.turn("task-a","one");
  expect(await (await ask("one")).json()).toMatchObject({suggestion:"检查一下"});
  vi.useFakeTimers({toFake:["Date"]});
  try {
    vi.setSystemTime(Date.now()+24*60*60_000);
    f.turn("task-a","two","one");
    expect((await ask("two")).status).toBe(401);
    await f.login();
    expect(await (await ask("two")).json()).toMatchObject({suggestion:"检查一下"});
    expect(openReadOnlyThread).toHaveBeenCalledOnce();
    expect(sample.mock.calls[1]![0]).not.toContain("prompt-one");
    expect((await f.post("/logout",{})).status).toBe(200);
    await vi.waitFor(() => expect(thread.close).toHaveBeenCalledOnce());
  } finally { vi.useRealTimers(); }
});

test("draft suggestions default to the lowest supported effort, bound escaped JSON and restore up to 120 characters", async () => {
  const {thread,openReadOnlyThread,complete} = suggestionAgent();
  const f = await fixture({appServers:new Map([["test-agent",{openReadOnlyThread}]])});
  await f.login();
  const levels = ["high","minimal","low","none"].map(value => ({value}));
  f.controller.controlWorkspaceDraftSettings.mockResolvedValue({ permissions:"auto", model:"model-a", provider:"local", providers:[],
    models:[{id:"model-a",isDefault:true,supportedReasoningEfforts:levels}],thinking:undefined });
  f.turn("task-a","first");
  const latest = f.turn("task-a","long","first");
  const long = '\n"\\'.repeat(6000);
  latest.prompt = "original request " + long + " end of request";
  for (let i = 1; i <= 5; i++) latest.activities.push({kind:"user",id:"steer:workspace:"+i,text:"correction "+i});
  latest.finalResponse = "answer " + long + " end of reply";
  f.store.saveTurnSnapshot("long","task-a",latest);
  const ask = (turn:string) => f.post("/draft-suggestion",{task:"task-a",turn}).then(r => r.json());
  const response = ask("long");
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledOnce());
  expect(openReadOnlyThread).toHaveBeenCalledWith(expect.objectContaining({
    developerInstructions:expect.stringContaining("assistantReply"),
  }),expect.objectContaining({effort:"none"}));
  const prompt = thread.start.mock.calls[0]![0];
  expect(prompt.length).toBeLessThanOrEqual(10_000);
  expect(JSON.parse(prompt).history[1]).toEqual({
    user:[expect.stringMatching(/^original request .*….* end of request$/s),
      "correction 1","correction 2","correction 3","correction 4","correction 5"],
    assistantReply:expect.stringMatching(/^answer .*….* end of reply$/s),
  });
  const text = "x".repeat(120);
  complete(text);
  expect(await response).toMatchObject({suggestion:text});
  expect((await (await f.get("/session?task=task-a")).json()).openingSuggestion?.text).toBe(text);
  expect(await ask("long")).toMatchObject({suggestion:text});
  const kind = "workspace-draft-suggestion";
  const {key} = JSON.parse(f.store.getTaskMetadata("task-a",kind,"owner")!);
  f.store.setTaskMetadata("task-a",kind,"owner",JSON.stringify({key,text:"old prediction"}));
  expect((await (await f.get("/task?task=task-a")).json()).draftSuggestion).toBeUndefined();
  f.store.setTaskMetadata("task-a",kind,"owner",JSON.stringify({key,text:null}));
  expect(await ask("long")).toEqual({suggestion:null});
  expect(thread.start).toHaveBeenCalledOnce();
  f.turn("task-a","next","long");
  const tooLong = ask("next");
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(2));
  complete(text+"x");
  expect(await tooLong).toEqual({suggestion:null});
});

test("draft suggestions skip active turns without an error and run before Feishu delivery", async () => {
  const {thread,openReadOnlyThread,complete} = suggestionAgent();
  const f = await fixture({appServers:new Map([["test-agent",{openReadOnlyThread}]])});
  await f.login();
  await f.post("/draft-suggestion-settings",{enabled:true});
  const ask = () => f.post("/draft-suggestion",{task:"task-a",turn:"one"});
  f.turn("task-a","one",undefined,"running");
  const active = await ask();
  expect(active.status).toBe(200);
  expect(await active.json()).toEqual({suggestion:null});
  expect(openReadOnlyThread).not.toHaveBeenCalled();

  f.turn("task-a","one");
  f.store.saveTurnDelivery("one",{progressMessageId:"thinking-card"});
  const prediction = ask();
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledOnce());
  complete("检查执行结果");
  expect(await (await prediction).json()).toMatchObject({suggestion:"检查执行结果"});
  expect(f.store.getTurnDelivery("one")?.finalDelivered).toBe(false);
});

test("draft suggestions use tool-free sampling when available and never fall back to a regular turn", async () => {
  const {thread} = suggestionAgent();
  const sample = vi.fn(async (_prompt:string,_images:readonly string[],_signal:AbortSignal) => "  能不能把日志也一起导出？  ");
  const openReadOnlyThread = vi.fn(async () => ({...thread,sample}));
  const f = await fixture({appServers:new Map([["test-agent",{openReadOnlyThread}]])});
  await f.login();
  await f.post("/draft-suggestion-settings",{enabled:true});
  f.turn("task-a","one");
  const ask = () => f.post("/draft-suggestion",{task:"task-a",turn:"one"});
  sample.mockRejectedValueOnce(new Error("sample unavailable"));
  expect((await ask()).status).toBe(503);
  sample.mockResolvedValueOnce("不能\n换行");
  expect(await (await ask()).json()).toEqual({suggestion:null});
  expect(await (await ask()).json()).toMatchObject({suggestion:"能不能把日志也一起导出？"});
  expect(await (await ask()).json()).toMatchObject({suggestion:"能不能把日志也一起导出？"});
  expect(sample).toHaveBeenCalledTimes(3);
  expect(sample).toHaveBeenCalledWith(expect.stringContaining("prompt-one"),[],expect.any(AbortSignal),expect.any(Object));
  expect(openReadOnlyThread).toHaveBeenCalledWith(expect.objectContaining({
    developerInstructions:expect.stringContaining("下一条消息"),
  }),expect.objectContaining({textOnly:true}));
  expect(thread.start).not.toHaveBeenCalled();
  expect(thread.close).toHaveBeenCalledTimes(2); // Failed and malformed samples only.
  f.turn("task-a","two","one");
  await f.post("/draft-suggestion",{task:"task-a",turn:"two"});
  expect(openReadOnlyThread).toHaveBeenCalledTimes(3);
  expect(sample.mock.calls[3]![0]).not.toContain("prompt-one");
});

test("draft suggestions retry a failed start but remember an explicit NONE", async () => {
  const {thread,openReadOnlyThread,complete} = suggestionAgent();
  const f = await fixture({appServers:new Map([["test-agent",{openReadOnlyThread}]])});
  await f.login();
  await f.post("/draft-suggestion-settings",{enabled:true});
  f.turn("task-a","one");
  const ask = () => f.post("/draft-suggestion",{task:"task-a",turn:"one"});
  thread.start.mockRejectedValueOnce(new Error("unavailable"));
  expect((await ask()).status).toBe(503);
  const retry = ask();
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(2));
  complete("NONE");
  expect(await (await retry).json()).toEqual({suggestion:null});
  expect(await (await ask()).json()).toEqual({suggestion:null});
  expect(thread.start).toHaveBeenCalledTimes(2);
});

test("draft suggestions drop stale responses and interrupt on a new turn or unexpected tool", async () => {
  const {thread,openReadOnlyThread,complete,tool} = suggestionAgent();
  const f = await fixture({appServers:new Map([["test-agent",{openReadOnlyThread}]])});
  await f.login();
  await f.post("/draft-suggestion-settings",{enabled:true});
  const ask = (turn:string) => f.post("/draft-suggestion",{task:"task-a",turn}).then(r => r.json());
  f.turn("task-a","one");
  const first = ask("one");
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(1));
  f.turn("task-a","two","one");
  complete("outdated");
  expect(await first).toEqual({suggestion:null});
  const second = ask("two");
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(2));
  tool();
  expect(await second).toEqual({suggestion:null});
  f.turn("task-a","three","two");
  let acknowledge!: (id: string) => void;
  thread.start.mockImplementationOnce(() => new Promise(resolve => { acknowledge = resolve; }));
  const third = ask("three");
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(3));
  f.store.previews.event({ type:"turn_started",sessionId:"task-a",turnId:"next",startedAt:Date.now() });
  expect(await third).toEqual({suggestion:null});
  expect(thread.close).toHaveBeenCalledOnce(); // Only the unexpected tool invalidated the thread.
  acknowledge("late-turn");
  await vi.waitFor(() => expect(thread.interrupt).toHaveBeenCalledTimes(2));
  f.turn("task-a","next","three");
  const retry = ask("next");
  complete("interrupted stale answer");
  await vi.waitFor(() => expect(thread.start).toHaveBeenCalledTimes(4));
  expect(openReadOnlyThread).toHaveBeenCalledTimes(2);
  expect(thread.start.mock.calls[3]![0]).not.toContain("prompt-three");
  complete("继续验证");
  expect(await retry).toMatchObject({suggestion:"继续验证"});
  expect(thread.interrupt).toHaveBeenLastCalledWith("late-turn");
});

test("Workspace pet receives only task activity summaries for accessible tasks without changing focus", async () => {
  const f = await fixture();
  await f.login();
  const response = await f.get("/events?page=" + randomUUID());
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  try {
    expect(decoder.decode((await reader.read()).value)).toContain("event: sync");
    for (const sessionId of ["hidden-acp", "task-b"]) {
      const turnId = sessionId + "-test";
      f.store.previews.event({ type:"turn_started", sessionId, turnId, startedAt:Date.now() });
      f.store.previews.event({ type:"turn_completed", sessionId, turnId, finalResponse:"private answer" });
    }
    let buffer = "";
    while (!buffer.includes("turn_completed")) {
      const packet = await reader.read();
      if (packet.done) throw new Error("Stream closed before the task finished");
      buffer += decoder.decode(packet.value, { stream: true });
    }
    const activity = buffer.split("\n\n").filter(packet => packet.includes("event: task-activity\n"))
      .map(packet => JSON.parse(packet.split("\ndata: ")[1]!));
    expect(activity).toEqual([
      { eventId:expect.stringMatching(/^[\w-]{43}$/u), type:"turn_started", id:"task-b", title:"task-b" },
      { eventId:expect.stringMatching(/^[\w-]{43}$/u), type:"turn_completed", id:"task-b", title:"task-b" },
    ]);
    expect(activity[0].eventId).not.toBe(activity[1].eventId);
  } finally { await reader.cancel(); }
});

test.each([false,true])("streams journal text in batches without waiting for the periodic Workspace poll (delta %s)", async delta => {
  vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    const f = await fixture();
    const running = f.turn("task-a", "live-text", undefined, "running");
    f.store.previews.seed(running);
    await f.login();
    const page = randomUUID(), response = await f.get(`/events?page=${page}` + (delta ? "&delta=1" : ""));
    reader = response.body!.getReader();
    expect((await f.post("/focus", { page, task: "task-a", generation: 1 })).status).toBe(200);
    const decoder = new TextDecoder();
    let buffer = "";
    const nextTail = async () => {
      for (;;) {
        const boundary = buffer.indexOf("\n\n");
        if (boundary < 0) {
          const packet = await reader!.read();
          if (packet.done) throw new Error("The Workspace stream closed before its text update.");
          buffer += decoder.decode(packet.value, { stream: true });
          continue;
        }
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (frame.includes("\nevent: tail\n")) return { version:Number(frame.split("\n")[0]!.slice(4)), ...JSON.parse(frame.split("\ndata: ")[1]!) };
      }
    };
    const append = (text: string) => f.store.previews.event({ type: "agent_text_delta", sessionId: "task-a", turnId: running.turnId, text });
    const prefix = "进展".repeat(4000);
    append(prefix);
    append(" of the reply");
    const first = await nextTail();
    expect(first).toMatchObject({ generation: 1, value: { turn: { answer: { text: prefix+" of the reply" } } } });
    append(" is ready.");
    const second = await nextTail();
    if (delta) {
      expect(second.base).toBe(first.version);
      expect(second.value).toBeUndefined();
      expect(JSON.stringify(second).length).toBeLessThan(500);
    }
    const result = delta ? applyWorkspaceTailEdit(first.value, second.patch) : second.value;
    expect(result).toMatchObject({ turn: { answer: { text: prefix+" of the reply is ready." } } });
    expect((await f.post("/focus", {page,task:"task-a",generation:2})).status).toBe(200);
    append(" Done.");
    expect(await nextTail()).toMatchObject({generation:2,value:{turn:{answer:{text:expect.stringContaining("Done.")}}}});
  } finally {
    await reader?.cancel();
    vi.useRealTimers();
  }
});

test("streams the shared task queue after local and Workspace enqueues and cancellation", async () => {
  const f = await fixture();
  await f.login();
  const page = randomUUID(), response = await f.get(`/events?page=${page}`);
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  const expectEvent = async (fragment: string) => {
    let buffer = "";
    while (!buffer.includes(fragment)) {
      const packet = await reader.read();
      if (packet.done) throw new Error("Workspace stopped streaming before the queue update");
      buffer += decoder.decode(packet.value, { stream: true });
    }
    return buffer;
  };
  try {
    await expectEvent("event: sync");
    expect((await f.post("/focus", { page, task: "task-a", generation: 1 })).status).toBe(200);
    const local = { id: "local-prompt", text: "From the Agent Bot queue ".repeat(12) + "end" };
    f.store.enqueuePrompt({ promptId: local.id, text: local.text, localSessionId: "task-a", contextKey: "chat_id:private" });
    expect(await expectEvent(`"editText":${JSON.stringify(local.text)}`)).toContain(`"text":${JSON.stringify(local.text.slice(0,180))}`);

    const running = f.turn("task-a", "running", undefined, "running");
    running.assistantText = "Streaming while the queue is unchanged";
    f.store.saveTurnSnapshot(running.turnId, "task-a", running);
    expect(await expectEvent(running.assistantText)).not.toContain('"queuedPrompts"');

    const request = randomUUID(), workspace = { id: `workspace:${request}`, text: "From the Workspace composer" };
    const queued = await f.post("/operation", { task: "task-a", request, action: "queue", text: workspace.text });
    expect(await queued.json()).toMatchObject({ status: "accepted", queued: true });
    expect(await expectEvent(`"id":${JSON.stringify(workspace.id)}`)).toContain(`"editText":${JSON.stringify(local.text)}`);
    expect(f.store.listQueuedPrompts("task-a").map(prompt => prompt.promptId)).toEqual([local.id, workspace.id]);

    const cancelled = await f.post("/queue", { task: "task-a", prompt: workspace.id, request: randomUUID() });
    expect(await cancelled.json()).toEqual({ cancelled: true });
    const afterCancel = await expectEvent(`"editText":${JSON.stringify(local.text)}`);
    expect(afterCancel).not.toContain(workspace.id);
    expect(f.store.listQueuedPrompts("task-a").map(prompt => prompt.promptId)).toEqual([local.id]);

    const claimed = f.store.takeNextQueuedPrompt("task-a")!;
    const finish = f.store.trackQueuedPromptDispatch(claimed);
    const dispatching = await expectEvent('"dispatching":true');
    expect(dispatching).toContain(`"id":${JSON.stringify(local.id)}`);
    expect((await f.get(`/queue?task=task-a&prompt=${local.id}`)).status).toBe(404);
    expect((await (await f.get("/task?task=task-a")).json()).task.queuedPrompts).toMatchObject([{id:local.id,dispatching:true}]);
    const started = f.turn("task-a","started-from-queue",running.turnId,"running");
    started.prompt = claimed.text;
    f.store.saveTurnSnapshot(started.turnId,"task-a",started);
    finish();
    expect(await expectEvent('"queuedPrompts":[]')).toContain(`"prompt":${JSON.stringify(local.text)}`);
  } finally { await reader.cancel(); }
});

test("enables and lists schedules scoped to the selected Workspace task", async () => {
  const f = await fixture(); await f.login();
  const at = new Date(Date.now()+3600_000).toISOString();
  const input = {task:"task-a",request:randomUUID(),schedule:{name:"Build check",prompt:"Check build",at,timeZone:"UTC"}};
  const response = await f.post("/schedules",input);
  expect(response.status).toBe(201);
  const job = await response.json();
  expect(job).toMatchObject({name:"Build check",prompt:"Check build",status:"enabled",nextRunAt:Date.parse(at)});
  expect(await (await f.post("/schedules",input)).json()).toEqual(job);
  expect(await (await f.get("/schedules?task=task-a")).json()).toEqual({jobs:[job],more:false,summary:{count:1,unreadFailure:false}});
  expect(await (await f.get("/schedules?task=task-b")).json()).toEqual({jobs:[],more:false,summary:{count:0,unreadFailure:false}});
  expect(f.store.schedules.get(job.id)).toMatchObject({localSessionId:"task-a",contextKey:"chat_id:private",ownerId:"owner"});
});

test("limits Workspace schedule names and counts only enabled schedules while preserving past failures", async () => {
  const f = await fixture(); await f.login();
  const task = "task-a", name = "检查".repeat(9)+"提醒", prompt = name+"，请输出完整的测试报告。";
  const at = new Date(Date.now()+3600_000).toISOString();
  const schedule = {name:prompt,prompt,at,timeZone:"UTC"};
  const job = await (await f.post("/schedules",{task,request:randomUUID(),schedule})).json();
  expect(job).toMatchObject({name,prompt});
  const action = {task,job:job.id};
  const edit = {...schedule,name:"😀".repeat(25)};
  expect((await f.post("/schedules/action",{...action,revision:job.revision,action:"edit",schedule:edit})).status).toBe(200);
  const store = f.store.schedules, updated = store.get(job.id)!;
  expect(updated.spec).toMatchObject({name:"😀".repeat(20),prompt});
  const summary = async () => (await (await f.get("/schedules?task=task-a")).json()).summary;
  const paused = store.change(job.id,updated.revision,"pause");
  expect(await summary()).toEqual({count:0,unreadFailure:false});
  const active = store.change(job.id,paused.revision,"resume");
  expect(await summary()).toEqual({count:1,unreadFailure:false});
  const run = store.dispatch(active,Date.parse(at),Date.parse(at))!;
  store.finish(run.id,"failed");
  expect(store.get(job.id)?.status).toBe("completed");
  expect(await summary()).toEqual({count:0,unreadFailure:true});
  store.markWorkspaceFailuresViewed(job.id,[run.id]);
  expect(await summary()).toEqual({count:0,unreadFailure:false});
});

test("streams schedule counts and preserves unread failures until their own runs are viewed", async () => {
  const f = await fixture(); await f.login();
  const schedules = f.store.schedules, task = "task-a";
  const spec = {name:"Build check",prompt:"Check build",cron:"0 9 * * *",timeZone:"UTC"};
  const target = {localSessionId:task,contextKey:"chat_id:private",ownerId:"owner"};
  const first = schedules.create(spec,target), second = schedules.create(spec,target);
  schedules.create(spec,{...target,ownerId:"another-owner"});
  const dispatch = (job: typeof first) => schedules.dispatch(job,Date.now(),Date.now(),{manual:true})!;
  const older = dispatch(first);
  for (let index = 0; index < 10; index++) schedules.finish(dispatch(first).id,"completed");
  const newer = dispatch(second);
  const page = randomUUID(), reader = (await f.get(`/events?page=${page}`)).body!.getReader(), decoder = new TextDecoder();
  const next = async (text: string) => {
    let buffer = "";
    while (!buffer.includes(text)) {
      const packet = await reader.read();
      if (packet.done) throw new Error("Workspace stopped streaming schedule updates");
      buffer += decoder.decode(packet.value,{stream:true});
    }
  };
  const getRuns = async (job: string) => (await f.get(`/schedules/runs?task=${task}&job=${job}`)).json();
  const view = (job: string, runs: string[], targetTask = task) => f.post("/schedules/runs/viewed",{task:targetTask,job,runs});
  try {
    await next("event: sync");
    const focused = await (await f.post("/focus",{page,task,generation:1})).json();
    expect(focused.task.scheduleSummary).toEqual({count:2,unreadFailure:false});
    schedules.finish(older.id,"failed","An older failure");
    schedules.finish(newer.id,"failed","A second failed plan");
    await next('"scheduleSummary":{"count":2,"unreadFailure":true}');
    const runs = await getRuns(first.id);
    expect(runs.runs[0]).toMatchObject({id:older.id,status:"failed"});
    expect(runs.unread).toEqual([older.id]);
    expect((await getRuns(first.id)).unread).toEqual([older.id]);
    expect((await view(first.id,[older.id],"task-b")).status).toBe(404);
    expect(await (await view(first.id,[newer.id])).json()).toEqual({remaining:1,summary:{count:2,unreadFailure:true}});
    expect(await (await view(first.id,[older.id])).json()).toEqual({remaining:0,summary:{count:2,unreadFailure:true}});
    expect(await (await view(second.id,[newer.id])).json()).toEqual({remaining:0,summary:{count:2,unreadFailure:false}});
    await next('"scheduleSummary":{"count":2,"unreadFailure":false}');
    const another = dispatch(first);
    schedules.finish(another.id,"failed");
    expect((await getRuns(first.id)).unread).toEqual([another.id]);
  } finally { await reader.cancel(); }
});

test("immediately sends the chosen queued message once using the server's saved prompt", async () => {
  const f = await fixture(); await f.login();
  const task = "task-a", draft = {localSessionId:task,contextKey:"chat_id:private"};
  f.store.enqueuePrompt({...draft,promptId:"before",text:"First queued message"});
  const chosen = f.store.enqueuePrompt({...draft,promptId:"chosen",text:"Saved prompt with attachment context",displayPrompt:"Send now"});
  const queued = await (await f.get(`/queue?task=${task}&prompt=chosen`)).json();
  const body = {task,prompt:"chosen",request:randomUUID(),revision:queued.revision};
  expect((await f.post("/queue/send",{...body,revision:"0".repeat(64)})).status).toBe(409);
  expect((await f.post("/queue/send",{...body,task:"task-b"})).status).toBe(404);
  expect(await (await f.post("/queue/send",body)).json()).toMatchObject({status:"accepted"});
  expect(await (await f.post("/queue/send",body)).json()).toMatchObject({status:"accepted"});
  expect(f.controller.controlSendWorkspaceQueuedPrompt).toHaveBeenCalledExactlyOnceWith(chosen,expect.objectContaining({requestId:body.request}));
  expect(f.store.listQueuedPrompts(task).map(prompt => prompt.promptId)).toEqual(["before"]);
});

test("renames Workspace tasks through the authenticated session controller", async () => {
  const f = await fixture();
  const rename = {task:"task-a",title:" Renamed task "};
  expect((await f.post("/task-title",rename)).status).toBe(401);
  await f.login();
  expect((await f.post("/task-title",rename,{"x-workspace-csrf":"wrong"})).status).toBe(403);
  expect((await f.post("/task-title",{...rename,task:"hidden-acp"})).status).toBe(404);
  expect((await f.post("/task-title",{...rename,title:"  "})).status).toBe(400);
  expect(f.controller.controlSetTaskTitle).not.toHaveBeenCalled();
  const response = await f.post("/task-title",rename);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({title:"Renamed task"});
  expect(f.controller.controlSetTaskTitle).toHaveBeenCalledWith("task-a","Renamed task","workspace");
  expect(f.store.getSession("task-a")?.title).toBe("Renamed task");
  f.store.recordChatContext("chat_id:oc_created", "group", "Old group");
  f.store.attachSessionToContext("chat_id:oc_created", "task-a");
  const lookup = vi.spyOn(f.controller, "controlWorkspaceFeishuContext");
  expect(await (await f.post("/task-title", { task: "task-a", title: "Another" })).json())
    .toEqual({ title: "Another" });
  expect(lookup).not.toHaveBeenCalled();
});

test("Workspace releases only an authenticated, matching and currently held Codex thread", async () => {
  let held = true;
  const f = await fixture({ appServers: new Map([["test-agent", {
    getAgentFamily: () => "codex", ownsThreadWriter: (id, thread) => held && id === "task-a" && thread === "task-a-remote",
  }]]) });
  const input = { task: "task-a", action: "release", thread: "task-a-remote" };
  expect((await f.post("/chat-access", input)).status).toBe(401);
  await f.login();
  const task = async () => (await (await f.get("/task?task=task-a")).json()).task;
  expect((await task()).releaseThread).toBe(input.thread);
  f.store.updateSession(input.task, {status:"running"});
  expect((await task()).releaseBlocked).toBe("busy");
  expect((await f.post("/chat-access", input)).status).toBe(409);
  f.store.updateSession(input.task, {status:"ready"});
  expect((await f.post("/chat-access", input, { "x-workspace-csrf": "wrong" })).status).toBe(403);
  expect((await f.post("/chat-access", { ...input, thread: "task-b-remote" })).status).toBe(409);
  expect((await f.post("/chat-access", { ...input, task: "task-b", thread: "task-b-remote" })).status).toBe(409);
  f.controller.controlReleaseWorkspaceChatWriter.mockImplementationOnce(async () => { held = false; });
  expect(await (await f.post("/chat-access", input)).json()).toEqual({ released: true });
  const after = await task();
  expect(after.releaseThread).toBeUndefined();
  expect(after.releaseBlocked).toBeUndefined();
  f.store.updateSession(input.task, {status:"running"});
  expect((await task()).releaseBlocked).toBeUndefined();
  expect((await f.post("/chat-access", input)).status).toBe(409);
  expect(f.controller.controlReleaseWorkspaceChatWriter).toHaveBeenCalledExactlyOnceWith(input.task, input.thread);
});

test("archives only the designated task through the authenticated Workspace action", async () => {
  const f = await fixture();
  const input = { task: "task-a" };
  expect((await f.post("/task-archive", input)).status).toBe(401);
  await f.login();
  expect((await f.post("/task-archive", input, { "x-workspace-csrf": "wrong" })).status).toBe(403);
  expect((await f.post("/task-archive", { task: "hidden-acp" })).status).toBe(404);
  expect(f.controller.controlArchiveTask).not.toHaveBeenCalled();
  f.controller.controlArchiveTask.mockRejectedValueOnce(new Error("任务正在执行，无法归档。"));
  expect((await f.post("/task-archive", input)).status).toBe(409);
  expect(f.store.getSession("task-a")?.status).toBe("ready");
  const response = await f.post("/task-archive", input);
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ status: "closed" });
  expect(f.controller.controlArchiveTask).toHaveBeenLastCalledWith("task-a", "workspace");
  expect(f.store.getSession("task-a")?.status).toBe("closed");
  expect(f.store.getSession("task-b")?.status).toBe("ready");
  const { groups: [project] } = await (await f.get("/tasks?archived=1")).json();
  expect((await (await f.get("/tasks?archived=1&project=" + project.id)).json()).items)
    .toMatchObject([{ id: "task-a", status: "closed" }]);
});

test("ignores legacy Workspace pins without removing tasks from projects or Recently used", async () => {
  const f = await fixture();
  await f.login();
  const savedPin = new Date().toISOString();
  f.store.setTaskMetadata("task-a", "workspace-task-pin", "pinned", savedPin);
  f.store.audit("chat_id:private", "task_prompt_sent", { localSessionId: "task-a", source: "cli" });
  const groups = async (query = "") => (await f.get(`/tasks${query}`)).json();
  const before = await groups();
  expect(before).not.toHaveProperty("pinned");
  expect(before.recent).toContainEqual(expect.objectContaining({ id: "task-a", title: "task-a" }));
  const project = encodeURIComponent(before.groups[0].id);
  const projectTasks = async (extra = "") => (await groups(`?project=${project}${extra}`)).items as { id: string }[];
  expect(await projectTasks()).toEqual(expect.arrayContaining([expect.objectContaining({ id: "task-a" })]));
  expect((await f.post("/task-pin", { task: "task-a", pinned: false })).status).toBe(404);
  expect(f.store.getTaskMetadata("task-a", "workspace-task-pin", "pinned")).toBe(savedPin);

  const assertHasQueuedPrompts = async (hasQueuedPrompts: boolean) => {
    expect((await groups()).recent).toContainEqual(expect.objectContaining({ id: "task-a", hasQueuedPrompts }));
    expect((await projectTasks()).find(task => task.id === "task-a")).toMatchObject({ hasQueuedPrompts });
  };
  f.store.enqueuePrompt({promptId:"list-queue",localSessionId:"task-a",contextKey:"chat_id:private",text:"Queued prompt"});
  await assertHasQueuedPrompts(true);
  const finish = f.store.trackQueuedPromptDispatch(f.store.takeNextQueuedPrompt("task-a")!);
  await assertHasQueuedPrompts(true);
  finish();
  await assertHasQueuedPrompts(false);

  f.store.archiveSession("task-a");
  expect((await groups()).recent).toMatchObject([{id:"task-b"}]);
  expect((await groups("?archived=1"))).not.toHaveProperty("pinned");
  expect((await projectTasks("&archived=1")).find(task => task.id === "task-a")).toMatchObject({ status: "closed" });
});

test("orders Recently used by task update time even with no prompts or frequent messages", async () => {
  const f = await fixture();
  await f.login();
  const catalog = async (query = "") => (await (await f.get(`/tasks${query}`)).json()) as {
    recent: { id: string; updatedAt: string }[]; recentMore: boolean;
  };
  const ids = async (query = "") => (await catalog(query)).recent.map(item => item.id);
  const now = Date.now(), day = 24 * 60 * 60_000;
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    for (const [index, id] of ["expired", "sixth", "fifth", "fourth", "third", "frequent"].entries()) {
      vi.setSystemTime(now - (index === 0 ? 8 : 7 - index) * day);
      f.store.createSession({ localSessionId: id, contextKey: "chat_id:private", agentName: "test-agent", cwd: path.join(f.root, "another"), status: "ready" });
      f.store.updateRuntimeSession(id, { runtimeKind: "codex", title: id });
    }
    vi.setSystemTime(now - day);
    f.store.updateRuntimeSession("task-a", { title: "Updated yesterday" });
    f.store.archiveSession("task-b");
    vi.setSystemTime(now);
    f.store.createSession({localSessionId:"new",contextKey:"workspace:new",agentName:"test-agent",cwd:f.cwd,status:"ready"});
    f.store.updateRuntimeSession("new", { runtimeKind: "codex" });
    for (let i = 0; i < 40; i++) f.store.audit("chat_id:private", "task_prompt_sent", { localSessionId: "frequent", source: "cli" });
    const activity = vi.spyOn(f.store, "listTaskMessageActivity");
    const initial = ["new", "task-a", "frequent", "third", "fourth"];
    expect(await ids()).toEqual(initial);
    expect((await catalog()).recentMore).toBe(true);
    expect(await ids("?recent=all")).toEqual([...initial, "fifth", "sixth"]);
    expect((await catalog("?recent=all")).recentMore).toBe(false);
    expect(await catalog("?recent=all&q=task-a")).toMatchObject({recent:[],recentMore:false});
    expect(await catalog("?recent=all&archived=1")).toMatchObject({recent:[],recentMore:false});
    expect(activity).not.toHaveBeenCalled();
    vi.setSystemTime(now + 1);
    f.store.updateRuntimeSession("sixth", { title: "Updated now" });
    expect(await ids()).toEqual(["sixth", ...initial.slice(0, 4)]);
    await f.post("/logout", {});
    await f.login();
    expect(await ids()).toEqual(["sixth", ...initial.slice(0, 4)]);
    vi.setSystemTime(now + 3 * day + 1);
    await f.login();
    expect(await ids()).toEqual(["sixth", "new", "task-a", "frequent", "third"]);
    expect((await catalog()).recentMore).toBe(false);
  } finally { vi.useRealTimers(); }
});

test("keeps running tasks visible in chronological order without displacing newer tasks", async () => {
  const f = await fixture();
  await f.login();
  const now = Date.now();
  const ids = async (query = "") => (await (await f.get("/tasks" + query)).json()).recent.map((row: {id:string}) => row.id);
  vi.useFakeTimers({toFake:["Date"]});
  try {
    vi.setSystemTime(now - 8 * 24 * 60 * 60_000);
    f.store.updateSession("task-a", {status:"running"});
    f.store.updateSession("hidden-acp", {status:"running"});
    vi.setSystemTime(now - 10_000);
    f.store.updateRuntimeSession("task-b", {lastTurnStatus:"waiting_for_approval"});
    const newest: string[] = [];
    for (let i = 0; i < 6; i++) {
      vi.setSystemTime(now - i * 1000);
      const id = "recent-" + i;
      newest.push(id);
      f.store.createSession({localSessionId:id,contextKey:"workspace:"+id,agentName:"test-agent",cwd:f.cwd,status:"ready"});
      f.store.updateRuntimeSession(id,{runtimeKind:"codex"});
    }
    vi.setSystemTime(now);
    expect(await ids()).toEqual([...newest.slice(0, 5), "task-b", "task-a"]);
    expect(await ids("?recent=all")).toEqual([...newest, "task-b", "task-a"]);
    vi.setSystemTime(now + 1);
    f.store.updateSession("task-a", {status:"ready"});
    expect(await ids()).toEqual(["task-a", ...newest.slice(0, 4), "task-b"]);
  } finally {vi.useRealTimers();}
});

test("merges external and local tasks in Recently used by update time without importing them", async () => {
  const now = Math.floor(Date.now()/1000);
  const f = await fixture({appServers:new Map([["desktop",{listRemoteSessions:async()=>({sessions:[
    {id:"active-external",cwd:"/external",source:"vscode",status:"active" as const,updatedAt:123},
    {id:"idle-external",cwd:"/external",source:"vscode",status:"idle" as const,updatedAt:now-60},
  ]})}]])});
  await f.login();
  const {recent,recentMore} = await (await f.get("/tasks")).json();
  expect(recent).toHaveLength(4);
  expect(recentMore).toBe(false);
  expect(recent.slice(2)).toMatchObject([{remoteId:"idle-external",external:true},{remoteId:"active-external",external:true,status:"running"}]);
  expect(f.store.getSession(recent[2].id)).toBeUndefined();
});

test("reports the latest reply on the current branch to the task list and chat", async () => {
  const f = await fixture();
  await f.login();
  const completedAt = Date.now() - 200;
  const answer = f.turn("task-a", "answer", undefined, "completed", completedAt - 100);
  f.store.saveTurnSnapshot(answer.turnId, "task-a", { ...answer, completedAt });
  f.turn("task-a", "unanswered", answer.turnId, "running", completedAt + 10);
  const current = async () => (await (await f.get("/task?task=task-a")).json()).task;
  const latestReply = { id: answer.turnId, completedAt };
  const project = (await current()).project.id;
  const list = async () => (await (await f.get("/tasks?project=" + encodeURIComponent(project))).json()).items;
  expect(await current()).toMatchObject({ latestReply });
  expect(await list()).toEqual(expect.arrayContaining([expect.objectContaining({ id: "task-a", latestReply })]));

  f.store.recordSessionReset("task-a", "chat_id:private", {
    localSessionId: "task-a", runtimeKind: "codex", remoteSessionId: "after-reset", agentName: "test-agent", cwd: f.cwd, permissionMode: "auto",
  }, {
    previousRemoteSessionId: "task-a-remote", sourceRemoteSessionId: "task-a-remote", resetTurnId: null,
  });
  expect(await current()).toMatchObject({ latestReply: null });
  expect(await list()).toEqual(expect.arrayContaining([expect.objectContaining({ id: "task-a", latestReply: null })]));
});

test("keeps Workspace read positions per owner and rejects stale branch or foreign replies", async () => {
  const f = await fixture();
  const stamp = Date.now() - 500;
  const older = f.turn("task-a", "older-reply", undefined, "completed", stamp);
  const later = f.turn("task-a", "later-reply", older.turnId, "completed", stamp + 100);
  for (const turn of [older, later]) f.store.saveTurnSnapshot(turn.turnId, "task-a", { ...turn, completedAt: turn.startedAt + 50 });
  const read = (turn: string, headers?: Record<string, string>) => f.post("/task-reply/read", { task: "task-a", turn }, headers);
  const current = async () => (await (await f.get("/task?task=task-a")).json()).task;
  expect((await read(later.turnId)).status).toBe(401);
  await f.login();
  expect((await read(later.turnId, { "x-workspace-csrf": "wrong" })).status).toBe(403);
  expect((await f.post("/task-reply/read", { task: "task-b", turn: later.turnId })).status).toBe(409);
  expect((await read(later.turnId)).status).toBe(200);
  expect(await (await read(older.turnId)).json()).toEqual({ readReplyAt: stamp + 150 });
  await f.post("/logout", {});
  await f.login();
  expect(await current()).toMatchObject({ readReplyAt: stamp + 150 });
  f.setOwner("other-owner");
  await f.login();
  expect(await current()).toMatchObject({ readReplyAt: 0 });

  f.store.recordSessionReset("task-a", "chat_id:private", {
    localSessionId: "task-a", runtimeKind: "codex", remoteSessionId: "reset-replies", agentName: "test-agent", cwd: f.cwd, permissionMode: "auto",
  }, {
    previousRemoteSessionId: "task-a-remote", sourceRemoteSessionId: "task-a-remote", resetTurnId: older.turnId, resetTurnStatus: "completed",
  });
  expect((await read(later.turnId)).status).toBe(409);
  expect(await (await read(older.turnId)).json()).toEqual({ readReplyAt: stamp + 50 });
});

test("refreshes Recently used after task updates, completed replies and read position changes", async () => {
  const f = await fixture(); await f.login();
  const response = await f.get(`/events?page=${randomUUID()}`);
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  const nextCatalogue = async () => {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (frame.includes("\nevent: tasks\n")) return;
      } else {
        const chunk = await reader.read();
        if (chunk.done) throw new Error("Workspace stream ended before its catalogue update");
        buffer += decoder.decode(chunk.value, { stream: true });
      }
    }
  };
  try {
    await nextCatalogue();
    f.store.updateRuntimeSession("task-b", { title: "Updated task" });
    const updatedAt = f.store.getSession("task-b")?.updatedAt;
    await nextCatalogue();
    const first = async () => (await (await f.get("/tasks")).json()).recent[0];
    expect(await first()).toMatchObject({ id: "task-b", updatedAt, title: "Updated task" });
    const completedAt = Date.now();
    const reply = createTurnViewState("task-b", "new-reply", completedAt - 100);
    f.store.saveTurnSnapshot(reply.turnId, "task-b", { ...reply, status: "completed", finalResponse: "Final answer", completedAt });
    await nextCatalogue();
    expect(await first()).toMatchObject({ id: "task-b", updatedAt, latestReply: { id: reply.turnId, completedAt } });
    expect((await f.post("/task-reply/read", { task: "task-b", turn: reply.turnId })).status).toBe(200);
    await nextCatalogue();
    expect(await first()).toMatchObject({ id: "task-b", updatedAt, readReplyAt: completedAt });
  } finally { await reader.cancel(); }
}, 12_000);

test("stores inline quotes for chat history, queue edits, and scheduled prompts without writing attachment files", async () => {
  const f = await fixture(); await f.login();
  const task = "task-a", quotes: PromptQuote[] = [
    {kind:"annotation",source:{path:"/project/file.txt",line:"1",wholeLines:true},quote:"old line",note:"Explain this line"},
    {kind:"annotation",source:{path:"/project/file.txt",line:"2",wholeLines:true},quote:"",note:"Keep this separator"},
    {kind:"annotation",source:{path:"/project/file.txt"},note:"Review this file"},
    {kind:"annotation",source:{path:"/project/src",directory:true},note:"Check this folder"},
    {kind:"annotation",source:{label:"Docs",url:"https://example.test/docs"},note:"Read this page"},
    {kind:"annotation",source:{sessionId:"task-b",title:"Related task"},note:"Compare this task"},
    {kind:"annotation",source:{commitId:"e".repeat(40),repository:"/project",title:"Baseline commit"},note:"Review this change"},
    {kind:"reference",source:{path:"/project/file.txt",line:"2",wholeLines:true}},
    {kind:"reference",source:{label:"Documentation",url:"https://example.test/docs"}},
    {kind:"reference",source:{path:"/project/src",directory:true}},
    {kind:"reference",source:{sessionId:"task-b",title:"Related task"}},
    {kind:"reference",source:{commitId:"e".repeat(40),repository:"/project",title:"Baseline commit",author:"Test Author",committedAt:"2026-12-09T00:00:00.000Z",refs:"main"}},
    {kind:"reference",source:{label:"Snippet"},quote:"additional excerpt"},
    {kind:"reference",source:{files:[{path:"/project/a.ts"},{path:"/project/b.ts"}]}},
    {kind:"annotation",source:{files:[{path:"/project/a.ts"},{path:"/project/b.ts",originalPath:"/project/old.ts"}]},note:"Review both files"},
  ];
  const request = randomUUID();
  const sent = await f.post("/operation",{task,request,action:"send",text:"Review this",quotes});
  expect(sent.status).toBe(200);
  const hooks = f.controller.controlSendTaskPrompt.mock.calls[0]?.[2];
  expect(hooks?.quotes).toEqual(quotes);
  expect(hooks).not.toHaveProperty("files");
  const row = f.turn(task,"with-quotes");
  row.prompt = "Review this";
  row.promptRequestId = request;
  f.store.saveTurnSnapshot(row.turnId,task,row);
  const history = await (await f.get(`/task?task=${task}`)).json();
  expect(history.turns.at(-1)).toMatchObject({prompt:"Review this",promptQuotes:quotes});
  expect(history.turns.at(-1)).not.toHaveProperty("promptFiles");

  const noteRequest = randomUUID(), annotations = quotes.filter(quote => quote.kind === "annotation");
  expect((await f.post("/operation",{task,request:noteRequest,action:"send",text:"",quotes:annotations})).status).toBe(200);
  const note = f.turn(task,"annotations-only",row.turnId);
  note.prompt = "请阅读所附批注，并处理其中提出的要求。";
  note.promptRequestId = noteRequest;
  f.store.saveTurnSnapshot(note.turnId,task,note);
  const withNote = await (await f.get(`/task?task=${task}`)).json();
  expect(withNote.turns.at(-1)).toMatchObject({prompt:note.prompt,promptQuotes:annotations});

  const queueRequest = randomUUID(), queuedId = `workspace:${queueRequest}`;
  expect((await f.post("/operation",{task,request:queueRequest,action:"queue",text:"Review later",quotes})).status).toBe(200);
  const queued = await (await f.get(`/queue?task=${task}&prompt=${queuedId}`)).json();
  expect(queued).toMatchObject({text:"Review later",quotes});
  expect((await f.post("/queue/edit",{task,prompt:queuedId,revision:queued.revision,text:"Read later"})).status).toBe(200);
  expect(f.store.getQueuedPrompt(task,queuedId)?.text).toBe(appendPromptQuotes("Read later",quotes));
  expect(f.store.getQueuedPrompt(task,queuedId)?.text).toContain("/project/file.txt · 第 2 行\n用户批注：\n    Keep this separator");
  expect(f.store.getQueuedPrompt(task,queuedId)?.text).toContain("目录路径：/project/src\n用户批注：\n    Check this folder");
  expect(f.store.getQueuedPrompt(task,queuedId)?.text).toContain("会话 ID：task-b\n用户批注：\n    Compare this task");
  expect(f.store.getQueuedPrompt(task,queuedId)?.text).toContain("仓库路径：/project\n用户批注：\n    Review this change");
  expect(f.store.getQueuedPrompt(task,queuedId)?.text).toContain("目录路径：/project/src");
  expect(f.store.getQueuedPrompt(task,queuedId)?.text).toContain("会话标题：Related task\n    会话 ID：task-b");
  expect(f.store.getQueuedPrompt(task,queuedId)?.text).toContain("Git 提交：Baseline commit\n    提交 ID："+"e".repeat(40)+"\n    仓库路径：/project");
  expect(f.store.getQueuedPrompt(task,queuedId)?.text).not.toContain("old line");

  const scheduled = await f.post("/schedules",{task,request:randomUUID(),quotes,
    schedule:{name:"Review",prompt:"",cron:"0 9 * * 1-5",timeZone:"Asia/Singapore"}});
  expect(scheduled.status).toBe(201);
  const details = await scheduled.json();
  const job = f.store.schedules.require(details.id);
  expect(job.attachments).toEqual({images:[],files:[],quotes});
  const run = f.store.schedules.dispatch(job,Date.now(),Date.now(),{manual:true})!;
  expect(f.store.getQueuedPrompt(task,run.id)?.text).toBe(appendPromptQuotes(job.spec.prompt,quotes));
  expect(f.store.getQueuedPrompt(task,run.id)?.text).not.toContain("old line");
  const scheduledQueue = await (await f.get(`/queue?task=${task}&prompt=${run.id}`)).json();
  expect(scheduledQueue).toMatchObject({text:job.spec.prompt,quotes});
  expect(fs.existsSync(f.images) ? fs.readdirSync(f.images) : []).toEqual([]);
});

test("accepts 20,000 characters across text attachments and rejects one character over for sending, queuing and scheduling", async () => {
  const f = await fixture(); await f.login();
  const task = "task-a";
  const quotes: PromptQuote[] = [
    { kind: "annotation", source: { label: "Chat" }, quote: "甲".repeat(9_994), note: "乙".repeat(10_000) },
    { kind: "reference", source: { path: "/x" } },
  ];
  const submit = (action: "send" | "queue", items: PromptQuote[]) =>
    f.post("/operation", { task, request: randomUUID(), action, text: "", quotes: items });
  const schedule = (items: PromptQuote[]) => f.post("/schedules", {
    task, request: randomUUID(), quotes: items,
    schedule: { name: "Review", prompt: "", cron: "0 9 * * 1-5", timeZone: "Asia/Singapore" },
  });
  expect((await submit("send", quotes)).status).toBe(200);
  expect((await submit("queue", quotes)).status).toBe(200);
  expect((await schedule(quotes)).status).toBe(201);
  const oversized = [...quotes];
  oversized[1] = { kind: "reference", source: { path: "/xy" } };
  for (const response of await Promise.all([submit("send", oversized), submit("queue", oversized), schedule(oversized)])) {
    expect(response.status).toBe(413);
    expect(await response.text()).toContain("文字附件合计不能超过 20,000 字符");
  }
});

test("persists a scheduled attachment-only Prompt, deduplicates uploads, and exposes the same schedule and files across its runs", async () => {
  const f = await fixture(); await f.login();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lTUAAAAASUVORK5CYII=";
  const content = "# 文件批注\n\n检查这行。";
  const body = {task:"task-a", request:randomUUID(), schedule:{name:"批注",prompt:"",cron:"0 9 * * 1-5",timeZone:"Asia/Singapore"},
    images:[png], files:[{name:"批注.md",data:Buffer.from(content).toString("base64")}]};
  const [first, second] = await Promise.all([f.post("/schedules",body),f.post("/schedules",body)]);
  expect(first.status).toBe(201); expect(second.status).toBe(201);
  const job = await first.json(); expect(await second.json()).toEqual(job);
  expect(job).toMatchObject({images:1,files:["批注.md"],prompt:"请查看附带的图片和文件"});
  expect((await f.post("/schedules",{...body,files:[{name:"批注.md",data:Buffer.from("different").toString("base64")}]})).status).toBe(409);
  expect(fs.readdirSync(f.images)).toHaveLength(1);
  const saved = f.store.schedules.get(job.id)!;
  expect(fs.readFileSync(saved.attachments!.images[0]!).toString("base64")).toBe(png);
  expect(fs.readFileSync(saved.attachments!.files[0]!.filePath,"utf8")).toBe(content);
  const edit = {task:"task-a",job:job.id,revision:job.revision,action:"edit",schedule:{...body.schedule,prompt:"请逐条核对。".repeat(400)}};
  expect((await f.post("/schedules/action",{...edit,task:"task-b"})).status).toBe(404);
  expect((await f.post("/schedules/action",edit)).status).toBe(200);
  expect((await f.post("/schedules/action",edit)).status).toBe(409);
  const updated = f.store.schedules.get(job.id)!;
  expect(updated.attachments).toEqual(saved.attachments);
  const run = f.store.schedules.dispatch(updated, Date.now(), Date.now(), {manual:true})!;
  const queue = await (await f.get(`/queue?task=task-a&prompt=${run.id}`)).json();
  expect(queue.text).toBe(edit.schedule.prompt);
  expect(queue.images[0]).toBeTruthy();
  expect(await (await f.get(queue.files[0].url.slice(new URL(f.base).pathname.length))).text()).toBe(content);
  expect(await (await f.get(`/schedules/runs?task=task-a&job=${job.id}`)).json()).toMatchObject({runs:[{id:run.id,status:"queued"}]});
  const occurrence = await (await f.get(`/queue/edit?task=task-a&prompt=${run.id}`)).json();
  expect(occurrence.text).toBe(edit.schedule.prompt);
  const update = await f.post("/queue/edit", {task:"task-a",prompt:run.id,revision:occurrence.revision,text:"Only this scheduled run"});
  expect(update.status).toBe(200);
  expect(await update.json()).toMatchObject({id:run.id,text:expect.stringContaining("Only this scheduled run"),hasAttachments:true});
  expect(f.store.schedules.require(job.id).spec.prompt).toBe(edit.schedule.prompt);
  const queued = f.store.takeNextQueuedPrompt("task-a")!;
  expect(queued.localImagePaths).toEqual(saved.attachments!.images);
  expect(queued.text).toContain("Only this scheduled run");
  expect(queued.text).toContain(saved.attachments!.files[0]!.filePath);
  expect(f.store.getTurnAttempt(run.id)?.localImagePaths).toEqual(saved.attachments!.images);
});

test("binds a steer to its turn and retains a stale outcome without resubmitting", async () => {
  const f = await fixture();
  await f.login();
  const prompt = {task:"task-a",request:randomUUID(),action:"steer",text:"late instruction"};
  expect((await f.post("/operation",prompt)).status).toBe(400);
  f.controller.controlSendTaskPrompt.mockImplementationOnce(async (_task,_text,hooks) => {
    hooks?.onSubmitting(); hooks?.onPosted();
    throw new TurnNotSubmittedError("Original turn ended.");
  });
  const input = {...prompt,turn:"original-turn"};
  const result = await (await f.post("/operation",input)).json();
  expect(result).toMatchObject({status:"stale",posted:true,message:"Original turn ended."});
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledWith("task-a","late instruction",expect.objectContaining({expectedTurnId:"original-turn"}));
  expect(await (await f.post("/operation?retry=1",input)).json()).toEqual(result);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledTimes(1);
  expect(f.controller.controlQueueTaskPrompt).not.toHaveBeenCalled();
});

test("deduplicates side effects through durable operation IDs and binds stop to the requested turn", async () => {
  const f = await fixture(); await f.login();
  const request = randomUUID(), body = { request, task: "task-a", action: "send", text: "run once" };
  await Promise.all([f.post("/operation", body), f.post("/operation", body)]);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledTimes(1);
  expect(await (await f.get(`/operation?request=${request}`)).json()).toEqual({ status: "accepted", posted: true });
  expect((await f.post("/operation", { ...body, text: "different" })).status).toBe(409);
  f.controller.controlSendTaskPrompt.mockImplementationOnce(async (_task, _text, hooks) => {
    hooks?.onSubmitting(); hooks?.onPosted(); throw new Error("Provider did not respond");
  });
  const uncertain = randomUUID();
  const failure = await (await f.post("/operation", { ...body, request: uncertain })).json();
  expect(failure).toMatchObject({ status: "unknown", posted: true, message: "Provider did not respond" });
  expect(await (await f.get(`/operation?request=${uncertain}`)).json()).toEqual(failure);
  expect(await (await f.post("/operation?retry=1", { ...body, request: uncertain })).json()).toEqual(failure);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledTimes(2);
  const stop = await (await f.post("/operation", { task: "task-a", request: randomUUID(), action: "stop", turn: "original" })).json();
  expect(stop.status).toBe("stale"); expect(f.controller.controlStopTask).toHaveBeenCalledWith("task-a", "original");
});

test.each([false, true])("explicitly retries a proven unsubmitted request once when posted is %s", async (posted) => {
  const f = await fixture(); await f.login();
  const request = randomUUID(), steer = randomUUID();
  const body = { request, task: "task-a", action: "send", text: "try once more" };
  f.controller.controlSendTaskPrompt.mockImplementationOnce(async (_task, _text, hooks) => {
    if (posted) hooks?.onPosted();
    hooks?.onSubmitting();
    throw new TurnNotSubmittedError("Agent unavailable");
  });
  expect(await (await f.post("/operation", body)).json()).toMatchObject({ status: "failed", posted });
  expect(await (await f.post("/operation", body)).json()).toMatchObject({ status: "failed" });
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledTimes(1);
  expect((await f.post("/operation?retry=1", { ...body, text: "different" })).status).toBe(409);
  await Promise.all([f.post("/operation?retry=1", body), f.post("/operation?retry=1", body)]);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledTimes(2);
  expect(await (await f.get(`/operation?request=${request}`)).json()).toMatchObject({ status: "accepted" });

  const turn = f.turn("task-a", "confirmed");
  turn.promptRequestId = request;
  turn.activities = [{ kind: "user", id: `steer:workspace:${steer}`, text: "follow up" }];
  f.store.saveTurnSnapshot(turn.turnId, "task-a", turn);
  const history = await (await f.get("/task?task=task-a")).json();
  expect(history.turns[0]).toMatchObject({ promptRequestId: request, timeline: [{ kind: "user", requestId: steer, text: "follow up" }] });
});

test("safe restart actions require the current grant, schedule and blocking turn", async () => {
  let scheduler: SafeRestartScheduler;
  const pause = vi.fn(async () => true);
  const ready = vi.fn();
  const f = await fixture({ safeRestartStatus: () => scheduler.status, safeRestartControls: {
    pause, force: id => scheduler.forceScheduled(id),
  } });
  scheduler = new SafeRestartScheduler({ readActivity: () => f.store.getServerActivityState(), onReady: ready });
  f.store.updateSession("task-a", { status: "running" });
  const turn = f.turn("task-a", "active-restart-blocker", undefined, "running");
  const body = { scheduleId:1, task:"task-a", turnId:turn.turnId };
  try {
    scheduler.schedule("test pause");
    expect((await f.post("/safe-restart/pause", body)).status).toBe(401);
    await f.login();
    expect((await f.post("/safe-restart/force", {scheduleId:1}, {"x-workspace-csrf":"wrong"})).status).toBe(403);
    expect((await f.post("/safe-restart/pause", {...body, turnId:"stale"})).status).toBe(409);
    expect((await f.post("/safe-restart/force", {scheduleId:2})).status).toBe(409);
    expect(pause).not.toHaveBeenCalled();
    expect((await f.post("/safe-restart/pause", body)).status).toBe(200);
    expect(pause).toHaveBeenCalledExactlyOnceWith(1, "task-a", turn.turnId);
    expect(ready).not.toHaveBeenCalled();
    expect((await f.post("/safe-restart/force", {scheduleId:1})).status).toBe(200);
    expect((await f.post("/safe-restart/force", {scheduleId:1})).status).toBe(409);
    expect(ready).toHaveBeenCalledTimes(1);
  } finally { scheduler.cancel(); }
});

test("streams the same blocking tasks that keep a safe restart pending", async () => {
  let scheduler: SafeRestartScheduler;
  const f = await fixture({ safeRestartStatus: () => scheduler.status });
  scheduler = new SafeRestartScheduler({ readActivity: () => f.store.getServerActivityState(),
    onReady: vi.fn(), quietPeriodMs: 20_000, pollIntervalMs: 30 });
  f.store.updateSession("task-a", { status: "running" });
  const active = f.turn("task-a", "active-restart-blocker", undefined, "running");
  active.prompt = "检查回归结果\n\n验证安全重启倒计时";
  f.store.saveTurnSnapshot(active.turnId,"task-a",active);
  f.turn("task-b", "pending-final");
  f.store.enqueuePrompt({ promptId:"queued", contextKey:"chat_id:private", localSessionId:"hidden-acp", text:"queued" });
  await f.login();
  scheduler.schedule("wait for tasks");
  const response = await f.get("/events?page=" + randomUUID());
  const reader = response.body!.getReader(), decoder = new TextDecoder();
  let buffer = "";
  const next = async (event: string) => {
    for (;;) {
      const end = buffer.indexOf("\n\n");
      if (end < 0) {
        const packet = await reader.read();
        if (packet.done) throw new Error("Workspace stopped streaming before " + event);
        buffer += decoder.decode(packet.value, { stream:true });
        continue;
      }
      const frame = buffer.slice(0,end);
      buffer = buffer.slice(end+2);
      if (frame.includes("\nevent: " + event + "\n")) return JSON.parse(frame.split("\ndata: ")[1]!);
    }
  };
  try {
    const initial = (await next("sync")).safeRestart;
    expect(initial).toMatchObject({ phase:"waiting_tasks", reason:"wait for tasks" });
    expect(initial.tasks.map(({id}: {id:string}) => id).sort()).toEqual(["hidden-acp","task-a","task-b"]);
    expect(initial.tasks).toContainEqual({id:"task-a",title:"task-a",running:true,turnId:active.turnId});
    expect((await f.get("/safe-restart-prompt?task=task-a",false)).status).toBe(401);
    expect(await (await f.get("/safe-restart-prompt?task=task-a")).json()).toEqual({prompt:active.prompt});
    expect(await (await f.get("/safe-restart-prompt?task=task-b")).json()).toEqual({});
    expect(await (await f.get("/safe-restart-prompt?task=hidden-acp")).json()).toEqual({});
    f.store.updateSession("task-a", { status: "ready" });
    f.store.cancelQueuedPrompt("queued","hidden-acp");
    let delivery = (await next("safe-restart")).status;
    while (delivery.phase !== "waiting_delivery") delivery = (await next("safe-restart")).status;
    expect(delivery.reason).toBe("wait for tasks");
    expect(delivery.tasks).toEqual([{ id:"task-b", title:"task-b" }]);
    f.store.markFinalDelivered("pending-final",["sent"]);
    let countdown = (await next("safe-restart")).status;
    while (countdown.phase !== "countdown") countdown = (await next("safe-restart")).status;
    expect(countdown).toMatchObject({phase:"countdown",reason:"wait for tasks",tasks:[]});
    await scheduler.cancelCurrent();
    let cancelled = (await next("safe-restart")).status;
    while (cancelled !== null) cancelled = (await next("safe-restart")).status;
    expect(cancelled).toBeNull();
  } finally { scheduler.cancel(); await reader.cancel(); }
}, 10_000);

test("Workspace messages postpone a safe restart until the final handoff pauses inbound work", async () => {
  const f = await fixture(); await f.login();
  let release!: () => void;
  const waiting = new Promise<void>((resolve) => { release = resolve; });
  f.controller.controlSendTaskPrompt.mockImplementationOnce(async (_task, _text, hooks) => {
    await waiting; hooks?.onSubmitting(); hooks?.onPosted(); return "accepted";
  });
  const onReady = vi.fn(() => f.pauseInbound());
  const readActivity = () => ({ runningSessions: 0, pendingFinalDeliveries: 0,
    pendingInboundMessages: f.service.preparingActions, latestInboundAt: f.service.latestInboundAt });
  const body = { request: randomUUID(), task: "task-a", action: "send", text: "send while waiting" };
  const late = { ...body, request: randomUUID(), text: "send during the restart notice" };
  let lateSubmission: Promise<Response> | undefined;
  const phases: string[] = [];
  const scheduler = new SafeRestartScheduler({
    readActivity, onReady, quietPeriodMs: 40, pollIntervalMs: 10,
    onStatus: async ({ phase }) => {
      phases.push(phase);
      if (phase === "restarting" && !lateSubmission) {
        lateSubmission = f.post("/operation", late);
        await lateSubmission;
      }
    },
  });
  const send = f.post("/operation", body);
  try {
    await vi.waitFor(() => expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledOnce());
    scheduler.schedule("wait for Workspace");
    await vi.waitFor(() => expect(readActivity().pendingInboundMessages).toBe(1));
    expect(onReady).not.toHaveBeenCalled(); expect(scheduler.scheduled).toBe(true);
    release();
    expect(await (await send).json()).toMatchObject({ status: "accepted" });
    const firstInbound = readActivity().latestInboundAt;
    expect(firstInbound).toBeDefined();
    await vi.waitFor(() => expect(lateSubmission).toBeDefined());
    expect(await (await lateSubmission!).json()).toMatchObject({ status: "accepted" });
    expect(readActivity().latestInboundAt! > firstInbound!).toBe(true);
    await vi.waitFor(() => expect(onReady).toHaveBeenCalledOnce());
    expect(phases.slice(phases.indexOf("restarting") + 1, -1)).toContain("countdown");
    expect(phases.at(-1)).toBe("restarting");

    const rejected = { ...body, request: randomUUID() };
    expect((await f.post("/operation", rejected)).status).toBe(503);
    expect(f.store.workspaceRequest(rejected.request)).toBeUndefined();
    const lastInbound = readActivity().latestInboundAt;
    expect(await (await f.post("/operation?retry=1", late)).json()).toMatchObject({ status: "accepted" });
    expect(readActivity().latestInboundAt).toBe(lastInbound);
    expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledTimes(2);
  } finally {
    release(); await send; await lateSubmission; scheduler.cancel();
  }
});

test("uses a short latest Prompt for the Workspace title even when opening older history", async () => {
  const f = await fixture(); await f.login();
  f.turn("task-a", "earlier");
  const latest = f.turn("task-a", "latest", "earlier");
  const start = "开头 <原样> " + "😀".repeat(40);
  latest.prompt = "  开头\n <原样>  " + "😀".repeat(40) + "后文";
  f.store.saveTurnSnapshot(latest.turnId, "task-a", latest);
  const older = await (await f.get("/task?task=task-a&anchor=earlier")).json();
  expect(older.turns.map((turn: { id: string }) => turn.id)).toEqual(["earlier"]);
  expect(older.task.promptPreview).toBe(start + "…");
  const noPrompt = await (await f.get("/task?task=task-b")).json();
  expect(noPrompt.task.promptPreview).toBeNull();
  const catalogue = await (await f.get("/tasks?project=" + encodeURIComponent(noPrompt.task.project.id))).json();
  expect(catalogue.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: "task-a", promptPreview: start + "…", updatedAt: f.store.getSession("task-a")!.updatedAt }),
    expect.objectContaining({ id: "task-b", promptPreview: null }),
  ]));

  const cwd = path.join(f.root, "Documents", "Codex", "2026-12-01", "new-chat");
  f.store.createSession({ localSessionId: "untitled", contextKey: "chat_id:private", agentName: "test-agent", cwd, status: "ready" });
  f.store.updateRuntimeSession("untitled", { runtimeKind: "codex" });
  const missing = await (await f.get("/task?task=untitled")).json();
  expect(missing.task).toMatchObject({ title: null, promptPreview: null, project: { id: "", name: "无项目" } });
  expect(missing.task.project).not.toHaveProperty("root");
});

test("hides saved notification-only turns from history and counts without removing records", async () => {
  const f = await fixture(); await f.login();
  const task = "task-a", now = Date.now();
  for (let i = 0; i < 12; i++) f.turn(task, "history-" + i, i === 0 || i === 4 ? undefined : "history-" + (i - 1), "completed", now - 20000 + i * 1000);
  let parent = "history-11";
  for (const status of ["completed", "failed", "cancelled"] as const) {
    const id = "notice-" + status;
    const state = createTurnViewState(task, id, now - 3000 + ["completed", "failed", "cancelled"].indexOf(status) * 1000);
    state.status = status;
    state.taskNotificationCard = [{ id: TASK_NOTIFICATION_ACTIVITY_PREFIX + id, text: "notification" }];
    state.finalResponse = "Arbitrary assistant output, not text-filtered";
    f.store.saveTurnSnapshot(id, task, state);
    f.store.saveTurnParent(id, task, parent);
    parent = id;
  }
  f.store.updateRuntimeSession(task, { lastTurnId: parent, lastTurnStatus: "cancelled" });
  const history = await (await f.get("/task?task=" + task)).json();
  expect(history).toMatchObject({ head: "history-11", headStatus: "completed", more: false, task: { status: "completed", metrics: { turnCount: 12 } } });
  const listed = await (await f.get("/tasks?project=" + encodeURIComponent(history.task.project.id))).json();
  expect(listed.items.find((row: { id: string }) => row.id === task)).toMatchObject({ status: "completed", promptPreview: "prompt-history-11" });
  expect(history.turns.map((turn: { id: string }) => turn.id)).toEqual(Array.from({ length: 12 }, (_, i) => "history-" + i));
  const directory = await (await f.get("/task-prompts?task=" + task)).json();
  expect(directory.turns.map((turn: { id: string }) => turn.id)).toEqual(history.turns.map((turn: { id: string }) => turn.id).reverse());
  f.turn(task, "next-user", parent, "completed", now);
  const next = await (await f.get("/task?task=" + task)).json();
  expect(next.task.metrics.turnCount).toBe(13);
  expect(next.turns.at(-2).id).toBe("history-11");
  for (const status of ["completed", "failed", "cancelled"]) expect(f.store.getTurnSnapshot("notice-" + status)).toBeDefined();
});

test.each(["prompt", "image", "followup", "request", "provenance"])("keeps real user turns with notification metadata and %s", async source => {
  const f = await fixture(); await f.login();
  const task = "task-a", state = f.turn(task, "user-turn");
  state.prompt = undefined;
  state.taskNotificationCard = [{ id: TASK_NOTIFICATION_ACTIVITY_PREFIX + "mixed", text: "notification" }];
  if (source === "prompt") state.prompt = "Real request";
  if (source === "image") state.promptImagePaths = ["image.png"];
  if (source === "followup") state.activities = [{ id: "user-followup", kind: "user", text: "Next request" }];
  if (source === "request") state.promptRequestId = "workspace-request";
  if (source === "provenance") {
    const submission = f.store.provenance.recordSubmission({ localSessionId: task, attemptId: "attempt", trigger: "response_continuation",
      settings: { agentName: "test-agent", cwd: f.cwd, permissionMode: "auto" } });
    f.store.provenance.bindTurn(submission.submissionId, state.turnId);
  }
  f.store.saveTurnSnapshot(state.turnId, task, state);
  const directory = await (await f.get("/task-prompts?task=" + task)).json();
  expect(directory.turns.map((turn: { id: string }) => turn.id)).toEqual([state.turnId]);
});

test("keeps the task Prompt preview across standalone TraeX notifications", async () => {
  const f = await fixture(); await f.login();
  const task = "task-a", page = randomUUID(), now = Date.now();
  f.turn(task, "original", undefined, "completed", now - 4000);
  f.turn(task, "other-branch", "original", "completed", now - 3000);
  const saveNotification = (turnId: string, parent: string, startedAt: number, completed: boolean) => {
    const identity = { sessionId: task, turnId };
    let snapshot = reduceTurnEvent(createTurnViewState(task, turnId, startedAt), { ...identity, type: "turn_started", startedAt });
    snapshot = reduceTurnEvent(snapshot, { ...identity, type: "progress",
      activityId: TASK_NOTIFICATION_ACTIVITY_PREFIX + turnId, text: "后台任务已完成" });
    if (completed) snapshot = reduceTurnEvent(snapshot, { ...identity, type: "turn_completed", finalResponse: "通知回复" });
    f.store.saveTurnSnapshot(turnId, task, snapshot);
    f.store.saveTurnParent(turnId, task, parent);
    f.store.updateRuntimeSession(task, { lastTurnId: turnId, lastTurnStatus: completed ? "completed" : "running" });
    f.store.updateSession(task, { status: completed ? "ready" : "running" });
  };
  saveNotification("first-notice", "original", now - 2000, true);
  saveNotification("second-notice", "first-notice", now - 1000, false);
  f.store.audit("chat_id:private", "task_prompt_sent", { localSessionId: task, source: "cli" });
  const reader = (await f.get(`/events?page=${page}`)).body!.getReader();
  try {
    const expected = { promptPreview: "prompt-original", taskNotification: true };
    const focused = await (await f.post("/focus", { page, task, generation: 1 })).json();
    expect(focused).toMatchObject({ head: "second-notice", headStatus: "running", task: expected });
    expect(focused.turns.map((turn: { id: string }) => turn.id)).toEqual(["original", "second-notice"]);
    expect(focused.turns[1].prompt).toBeUndefined();
    expect(focused.task.metrics.turnCount).toBe(2);
    const firstList = await (await f.get("/tasks")).json();
    expect(firstList.recent).toContainEqual(expect.objectContaining({ id: task, status: "running", ...expected }));
    const project = encodeURIComponent(focused.task.project.id);
    const readRow = async () => (await (await f.get(`/tasks?project=${project}`)).json()).items.find((row: { id: string }) => row.id === task);
    expect(await readRow()).toMatchObject({ status: "running", ...expected });

    const decoder = new TextDecoder();
    let buffer = "";
    const nextTail = async () => {
      for (;;) {
        const boundary = buffer.indexOf("\n\n");
        if (boundary < 0) {
          const packet = await reader.read();
          if (packet.done) throw new Error("Workspace stopped streaming task updates");
          buffer += decoder.decode(packet.value, { stream: true });
          continue;
        }
        const frame = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        if (frame.includes("\nevent: tail\n")) return JSON.parse(frame.split("\ndata: ")[1]!);
      }
    };
    expect(await nextTail()).toMatchObject({ value: { task: expected, turn: { id: "second-notice", status: "running" } } });
    saveNotification("second-notice", "first-notice", now - 1000, true);
    expect(await nextTail()).toMatchObject({ value: { task: { promptPreview: "prompt-original", taskNotification: false },
      turn: { id: "original", status: "completed" } } });
    expect(await readRow()).toMatchObject({ status: "completed", promptPreview: "prompt-original", taskNotification: false });
    expect(f.store.getTurnSnapshot("first-notice")).toBeDefined();
    expect(f.store.getTurnSnapshot("second-notice")).toBeDefined();

    f.turn(task, "next-user-turn", "second-notice", "running", now);
    f.store.updateSession(task, { status: "running" });
    expect(await nextTail()).toMatchObject({ value: { task: { promptPreview: "prompt-next-user-turn", taskNotification: false },
      turn: { id: "next-user-turn", status: "running" } } });
  } finally { await reader.cancel(); }
}, 10_000);

test("a child message hit points to the parent task and the original launch turn", async () => {
  const now = Math.floor(Date.now()/1000);
  const listRemoteSessions = async () => ({sessions:[{id:"child",subagent:{parentThreadId:"task-a-remote",nickname:"检查"},
    source:"subAgent",cwd:"/demo",status:"idle" as const,createdAt:now-3,updatedAt:now}]});
  const readRemoteHistoryPage = async (id:string) => ({turns:id === "child"
    ? [{turnId:"child-turn",status:"completed" as const,finalResponse:"unique_check",items:[]}] : []});
  const f = await fixture({index:true,appServers:new Map([["test-agent",{listRemoteSessions,readRemoteHistoryPage}]])});
  f.turn("task-a","launch",undefined,"completed",(now-5)*1000);
  f.turn("task-a","later","launch","completed",now*1000);
  await f.login();
  await vi.waitFor(async () => {
    const result = await (await f.get("/tasks?view=search&answers=1&q=unique_check")).json();
    expect(result.items).toMatchObject([{id:"task-a",match:{turn:"child-turn",parentTurn:"launch",subagents:[expect.stringMatching(/^app_/)]}}]);
  });
});

test("indexed task search includes every matching external message and only names for inactive tasks", async () => {
  const listRemoteSessions = async () => ({ sessions: [{ id:"ext", title:"Imported", source:"cli", cwd:"/demo",
    status:"idle" as const, updatedAt:Math.floor(Date.now()/1000) }] });
  const readRemoteHistoryPage = vi.fn(async (_:string,{cursor}:{cursor?:string}) => ({
    turns:[{ turnId:cursor?"first":"last", status:"completed" as const, finalResponse:"find_this",
      items:[{kind:"message" as const,id:"user",role:"user" as const,text:"find_this question"}] }],
    nextCursor:cursor ? undefined : "older",
  }));
  const f = await fixture({index:true,appServers:new Map([["other",{listRemoteSessions,readRemoteHistoryPage}]])});
  await f.login();
  await vi.waitFor(() => expect(readRemoteHistoryPage).toHaveBeenCalledTimes(2));
  const query = async (q:string,view = "search",scope:Record<string,string> = {}) =>
    (await f.get("/tasks?"+new URLSearchParams({view,q,...scope}))).json();
  expect((await query("find_this")).items).toEqual([]);
  for (const [key,row] of [["prompts","prompt"],["answers","answer"]] as const) {
    expect((await query("find_this","search",{[key]:"1"})).items).toMatchObject([{match:{row}},{match:{row}}]);
  }
  const both = {prompts:"1",answers:"1"};
  const {items} = await query("find_this","search",both);
  expect(items.map((row:{match:{turn:string}}) => row.match.turn)).toEqual(["last","last","first","first"]);
  expect((await query("find_this","",both)).groups[0].items[0].matches).toHaveLength(4);
  const page = await (await f.get("/task?task="+items[0].id+"&anchor=first")).json();
  expect(page.turns[0].id).toBe("first");
  expect(f.store.getSession(items[0].id)).toBeUndefined();
  const old = { ...f.store.getSession("task-a")!, title:"Dormant", cwd:path.join(f.root,"old-project"),
    updatedAt:new Date(Date.now()-31*86400000).toISOString() };
  vi.spyOn(f.store,"listAllSessions").mockReturnValue([old]);
  for (const q of ["old-project","dormant"]) expect((await query(q)).items).toMatchObject([{id:"task-a"}]);
  for (const q of ["task-a-remote","test-agent","agentbot-workspace-sessions-"]) expect((await query(q)).items).toEqual([]);
});

test("task search defaults to names only and filters by calendar days of activity before grouping", async () => {
  const f = await fixture(); await f.login();
  const template = f.store.getSession("task-a")!;
  const sessions = [0,2,3,6,7,29,30].map(age => {
    const date = new Date();
    date.setDate(date.getDate()-age);
    date.setHours(0,0,0,0);
    return {...template, localSessionId:"internal-"+age, title:"Demo "+age, updatedAt:date.toISOString()};
  });
  vi.spyOn(f.store,"listAllSessions").mockReturnValue(sessions);
  const search = vi.spyOn(f.store,"searchWorkspaceMessages");
  const query = async (q:string,days:string) => (await f.get("/tasks?"+new URLSearchParams({q,days}))).json();
  for (const [days,count] of [["",7],["1",1],["3",2],["7",4],["30",6]] as const) {
    expect((await query("demo",days)).taskCount).toBe(count);
  }
  for (const q of ["internal-","task-a-remote","test-agent"]) expect((await query(q,"")).groups).toEqual([]);
  expect(search).not.toHaveBeenCalled();
});

test("ACP clone uses the Agent default only when the draft catalog explicitly allows it", async () => {
  const f = await fixture();
  await f.login();
  const clone = (agent: string, model?: string) => f.post("/task-clone", { task: "task-a", request: randomUUID(), agent, model });
  expect((await clone("other-agent")).status).toBe(400);
  expect((await clone("antigravity", "fake-model")).status).toBe(400);
  expect((await clone("antigravity")).status).toBe(201);
  expect(f.controller.controlCloneWorkspaceTask).toHaveBeenCalledExactlyOnceWith(
    "task-a", expect.any(String), "owner", "antigravity", expect.objectContaining({ model: undefined }));
});

test("a registered ACP runtime exposes normal Workspace history, chat and drafts", async () => {
  const f = await fixture({ isAcp: name => name === "test-agent",
    capabilities: task => task.runtimeKind === "acp" ? basicCapabilities : appServerCapabilities });
  await f.login();
  f.turn("hidden-acp","recorded");
  const page = await (await f.get("/task?task=hidden-acp")).json();
  expect(page.task).toMatchObject({ id: "hidden-acp", capabilities: { steer: false, fork: false, reset: false } });
  expect(page.task.external).toBeUndefined();
  expect(page.turns[0].prompt).toBe("prompt-recorded");
  expect((await f.get("/stashes?task=hidden-acp")).status).toBe(200);
  const response = await f.post("/operation", { task: "hidden-acp", request: randomUUID(), text: "hello", action: "send" });
  expect(response.ok).toBe(true);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledWith("hidden-acp", "hello", expect.anything());
});

test("task search opens configured ACP snapshots read-only without enabling task actions", async () => {
  const f = await fixture({isAcp:name => name === "test-agent"});
  await f.login();
  f.turn("hidden-acp","recorded");
  expect((await (await f.get("/tasks?q=prompt-recorded&view=search&prompts=1")).json()).items)
    .toMatchObject([{id:"hidden-acp",external:true,match:{turn:"recorded"}}]);
  const page = await (await f.get("/task?task=hidden-acp&anchor=recorded")).json();
  expect(page.task).toMatchObject({id:"hidden-acp",external:true});
  expect(page.task.codexChat).toBeUndefined();
  expect(page.turns[0].prompt).toBe("prompt-recorded");
  expect((await f.post("/task-archive",{task:"hidden-acp"})).status).toBe(404);
});

test("progressive search emits matching titles without waiting for conversation search", async () => {
  const f = await fixture(); await f.login();
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  const search = f.store.searchWorkspaceMessages.bind(f.store);
  vi.spyOn(f.store,"searchWorkspaceMessages").mockImplementation(async (...args) => {
    await wait;
    return search(...args);
  });
  f.store.updateRuntimeSession("task-a",{title:"needle"});
  const turn = f.turn("task-b","second");
  turn.finalResponse = "another needle";
  f.store.saveTurnSnapshot(turn.turnId,"task-b",turn);
  const recent = { ...f.store.getSession("task-b")!,updatedAt:new Date().toISOString() };
  const older = { ...f.store.getSession("task-a")!,updatedAt:new Date(Date.now()-86400000).toISOString() };
  vi.spyOn(f.store,"listAllSessions").mockReturnValue([recent,older]);
  try {
    const response = await f.get("/tasks?q=needle&view=search&stream=1&answers=1");
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader();
    const first = await reader.read();
    expect(JSON.parse(first.value!)).toMatchObject({type:"results",data:{items:[{id:"task-a"}]}});
    release();
    let rest = "";
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      rest += chunk.value;
    }
    expect(JSON.parse(rest.trim().split("\n").at(-1)!)).toMatchObject({type:"done",data:{items:[
      {id:"task-b",match:{row:"answer",turn:"second"}},{id:"task-a"},
    ]}});
  } finally { release(); }
});

test("task search matches visible prompts and final answers on the current branch only", async () => {
  const f = await fixture(); await f.login();
  const first = f.turn("task-a", "first");
  first.prompt = "请查找 Needle%_";
  first.finalResponse = "这里是最终结论";
  first.activities.push({kind:"user",id:"steer:workspace:extra",text:"补充问题"});
  first.progressText = "内部进度";
  f.store.saveTurnSnapshot(first.turnId,"task-a",first);
  f.turn("task-a","abandoned","first");
  const current = f.turn("task-a","active","first","running");
  current.assistantText = "尚未完成";
  f.store.saveTurnSnapshot(current.turnId,"task-a",current);
  const search = async (q: string, params: Record<string, string> = {view:"search"}) =>
    (await f.get("/tasks?" + new URLSearchParams({q,prompts:"1",answers:"1",...params}))).json();
  const listing = await search("needle%_", {});
  expect(listing.groups).toMatchObject([{count:1}]);
  const project = listing.groups[0].id;
  expect((await search("needle%_", {project})).items).toMatchObject([
    {id:"task-a",match:{turn:"first",row:"prompt",excerpt:first.prompt}},
  ]);
  expect((await search("补充问题")).items).toMatchObject([{match:{turn:"first",row:"steer:extra"}}]);
  expect((await search("最终结论")).items).toMatchObject([{id:"task-a",match:{turn:"first",row:"answer",excerpt:first.finalResponse}}]);
  for (const q of ["内部进度","尚未完成","prompt-abandoned"]) expect((await search(q)).items).toEqual([]);
  expect((await search("最终结论", {view:"search", archived:"1"})).items).toEqual([]);
  first.finalResponse = "已修订";
  f.store.saveTurnSnapshot(first.turnId,"task-a",first);
  expect((await search("最终结论")).items).toEqual([]);
  expect((await search("已修订")).items).toMatchObject([{match:{turn:"first",row:"answer"}}]);
});

test("shows the five latest tasks per project by default without limiting pagination or search", async () => {
  const f = await fixture();
  await f.login();
  const template = f.store.getSession("task-a")!;
  const now = Date.now();
  const day = 24 * 60 * 60_000;
  const cases = [
    { name: "recent", age: 0, total: 32, initial: 5 },
    { name: "older", age: 30, total: 8, initial: 5 },
    { name: "exactly-five", age: 0, total: 5, initial: 5 },
    { name: "small-project", age: 0, total: 2, initial: 2 },
  ];
  const taskIds = (name: string, start: number, count: number) => Array.from({ length: count }, (_, index) => `${name}-${start + index}`);
  const tasks = cases.flatMap(({ name, age, total }) => taskIds(name, 0, total).map((localSessionId, index) => {
    return { ...template, localSessionId, title: localSessionId, cwd: path.join(f.root, name), updatedAt: new Date(now - (age + index / 24) * day).toISOString() };
  })).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  vi.spyOn(f.store, "listAllSessions").mockReturnValue(tasks);
  const listing = await (await f.get("/tasks")).json();
  const read = async (name: string, params: Record<string, string> = {}) => {
    const group = listing.groups.find((item: { name: string }) => item.name === name);
    const query = new URLSearchParams({ project: group.id, ...params });
    const page = await (await f.get(`/tasks?${query}`)).json();
    return { ids: page.items.map((item: { id: string }) => item.id), more: page.more };
  };
  for (const { name, initial, total } of cases) {
    expect(await read(name)).toEqual({ ids: taskIds(name, 0, initial), more: initial < total });
  }
  const first = await read("recent");
  const next = await read("recent", { after: first.ids.at(-1)! });
  expect(next).toEqual({ ids: taskIds("recent", 5, 20), more: true });
  expect(await read("recent", { after: next.ids.at(-1)! })).toEqual({ ids: taskIds("recent", 25, 7), more: false });
  expect(await read("recent", { q: "recent" })).toEqual({ ids: taskIds("recent", 0, 20), more: true });
  expect(await read("recent", { q: "recent-31" })).toEqual({ ids: ["recent-31"], more: false });
});

test("task rows use the active turn's prompt and reflect approval state", async () => {
  const f = await fixture(); await f.login();
  f.turn("task-a", "previous");
  f.store.updateSession("task-a", { status: "running" });
  f.store.updateRuntimeSession("task-a", { lastTurnId: "pending", lastTurnStatus: "running" });
  const group = (await (await f.get("/tasks")).json()).groups[0];
  const row = async () => (await (await f.get("/tasks?project=" + encodeURIComponent(group.id))).json()).items
    .find((item: { id: string }) => item.id === "task-a");
  expect(await row()).toMatchObject({ status: "running", promptPreview: null });

  const active = f.turn("task-a", "pending", "previous", "running");
  active.status = "waiting_for_approval";
  f.store.saveTurnSnapshot(active.turnId, "task-a", active);
  expect(await row()).toMatchObject({ status: "waiting_for_approval", promptPreview: "prompt-pending" });
});

test("shows the active turn's settings and token usage even when viewing an older turn", async () => {
  const f = await fixture();
  const previous = f.turn("task-a", "previous", undefined, "completed", Date.now()-240_000);
  previous.totalTokens = 999_999;
  f.store.saveTurnSnapshot(previous.turnId, "task-a", previous);
  const running = f.turn("task-a", "running", previous.turnId, "running", Date.now()-120_000);
  running.model = "snapshot-model"; running.reasoningEffort = "low";
  f.store.saveTurnSnapshot(running.turnId, "task-a", running);
  f.store.updateRuntimeSession("task-a", { model: "next-model", reasoningEffort: "minimal" });
  await f.login();
  const older = async () => (await (await f.get("/task?task=task-a&anchor=previous")).json());
  const first = await older();
  expect(first.turns.map((turn: { id: string }) => turn.id)).toEqual(["previous"]);
  expect(first.execution).toEqual({ startedAt: running.startedAt, model: "snapshot-model", thinking: "low" });

  const submission = f.store.provenance.recordSubmission({ attemptId: "attempt-fixture", localSessionId: "task-a", trigger: "user",
    settings: { agentName: "test-agent", cwd: f.cwd, model: "active-model", reasoningEffort: "xhigh", permissionMode: "auto" } });
  f.store.provenance.bindTurn(submission.submissionId, running.turnId);
  running.totalTokens = 0;
  f.store.saveTurnSnapshot(running.turnId, "task-a", running);
  expect((await older()).execution).toEqual({ startedAt: running.startedAt, model: "active-model", thinking: "xhigh", tokenUsage: "0 tokens" });

  running.totalTokens = 900;
  running.outputTokensPerSecond = 42.75;
  f.store.saveTurnSnapshot(running.turnId, "task-a", running);
  expect((await older()).execution.outputTokensPerSecond).toBe(42.75);

  running.status = "completed";
  f.store.saveTurnSnapshot(running.turnId, "task-a", running);
  f.store.updateRuntimeSession("task-a", { lastTurnStatus: "completed" });
  expect(await older()).not.toHaveProperty("execution");
});

test("multiplexes changes and refocuses in-place; reconnects require resync", async () => {
  const f = await fixture(); await f.login();
  const page = randomUUID();
  const response = await f.get(`/events?page=${page}`), reader = response.body!.getReader();
  const decoder = new TextDecoder();
  try {
    expect(decoder.decode((await reader.read()).value)).toContain("event: sync");
    const live = f.turn("task-a", "live-a", undefined, "running");
    const focused = await (await f.post("/focus", { page, task: "task-a", generation: 1 })).json();
    expect(focused.head).toBe("live-a");
    expect(focused.task.promptPreview).toBe("prompt-live-a");
    expect(focused.task.metrics).toEqual({turnCount:1});
    expect(focused.execution.startedAt).toBeGreaterThan(0);
    let state = "";
    while (!state.includes('"taskId":"task-a"')) state += decoder.decode((await reader.read()).value);
    expect(state).toContain('"generation":1');
    expect(state).toContain('"promptPreview":"prompt-live-a"');
    expect(state).toContain('"execution":{"startedAt":');
    live.totalTokens = 1_234;
    live.cachedInputTokens = 8_766;
    live.totalTokensIncludingCache = 10_000;
    live.outputTokensPerSecond = 39.2;
    f.store.saveTurnSnapshot(live.turnId, "task-a", live);
    state = "";
    while (!state.includes('"tokenUsage"')) state += decoder.decode((await reader.read()).value);
    expect(state).toContain('"tokenUsage":"非缓存 1.2K tokens · 总计 10K tokens"');
    expect(state).toContain('"outputTokensPerSecond":39.2');
    f.turn("task-b", "live-b", undefined, "running");
    expect((await f.post("/focus", { page, task: "task-b", generation: 2 })).status).toBe(200);
    expect((await f.post("/focus", { page, task: "task-a", generation: 1 })).status).toBe(409);
    state = "";
    while (!state.includes('"taskId":"task-b"')) state += decoder.decode((await reader.read()).value);
    expect(state).toContain('"generation":2');
  } finally { await reader.cancel(); }
  const reconnect = (await f.get(`/events?page=${page}`)).body!.getReader();
  try { expect(decoder.decode((await reconnect.read()).value)).toContain("event: sync"); }
  finally { await reconnect.cancel(); }
}, 10_000);

test("LAN pairing requires local approval, pins the Host and restores the same Profile over TLS",async()=>{
  const {LanService}=await import("../../src/lan/LanService.js");
  const {pairComputer,LanConnection,trustedTls}=await import("../../src/connection/LanClient.js");
  const {request}=await import("node:https");
  const f=await fixture();
  const profileId=f.store.identity.profile.id;
  f.setOwner(profileId);
  let storedKey:string|null=null;
  const lan=new LanService(f.root,{...f.viewer.connectionEndpoint(),registry:f.viewer.remoteRequests,profileId},false,{
    keys:()=>({getPassword:()=>storedKey,setPassword:value=>{storedKey=value;}})
  });
  try {
    await lan.control({op:"enable",options:{host:"127.0.0.1",port:0}});
    const invite=await lan.control({op:"invite"});
    if(!("link" in invite) || !invite.link)throw Error("No LAN invite");
    const signal=AbortSignal.timeout(9000);
    const device=await pairComputer(invite.link,"Workspace test",id=>{void lan.control({op:"approve",id});},signal);
    await expect(pairComputer(invite.link,"Duplicate",()=>{},signal)).rejects.toThrow();
    let saved="";
    const client=new LanConnection(device,value=>{saved=value.refresh;});
    const before=device.refresh, access=await client.bearer();
    expect(saved).not.toBe(before);
    const read=(url:string,headers:Record<string,string>={})=>new Promise<{status:number,body:string}>((resolve,reject)=>{
      const req=request(device.origin+url,{...trustedTls(device),headers,signal},res=>{
        let body="";res.setEncoding("utf8");
        res.on("data",part=>{body+=part;});
        res.on("end",()=>resolve({status:res.statusCode!,body}));
      });req.on("error",reject);req.end();
    });
    const auth={authorization:"Bearer "+access};
    expect((await read("/workspace/tasks")).status).toBe(401);
    expect((await read("/workspace/tasks",{...auth,origin:"https://other.example"})).status).toBe(401);
    expect((await read("/workspace/protocol",auth)).status).toBe(200);
    expect(JSON.parse((await read("/workspace/session",auth)).body).csrf).toBeTruthy();
    expect((await read("/workspace/tasks",auth)).body).toContain("task-a");
    const stream=await new Promise<import("node:http").IncomingMessage>((resolve,reject)=>{
      const req=request(device.origin+"/workspace/events?page="+randomUUID(),{...trustedTls(device),headers:auth,signal},resolve);
      req.on("error",reject);req.end();
    });
    expect(stream.headers["content-type"]).toContain("text/event-stream");
    const ended=new Promise<void>(resolve=>stream.once("close",resolve));
    stream.resume();
    await lan.control({op:"revoke",id:device.id});
    await ended;
    expect((await read("/workspace/tasks",auth)).status).toBe(401);
    await expect(new LanConnection(device,()=>{}).bearer()).rejects.toThrow();
    await lan.control({op:"disable"});
  }finally{await lan.close();}
},20000);

test("LAN site uses a browser-only cookie and rejects other origins, credentials and old invitations",async()=>{
  const {LanService}=await import("../../src/lan/LanService.js");
  const {request}=await import("node:https");
  const {generate}=await import("selfsigned");
  const f=await fixture();
  const profileId=f.store.identity.profile.id;
  f.setOwner(profileId);
  const host={...f.viewer.connectionEndpoint(),registry:f.viewer.remoteRequests,profileId};
  const listener=new LanService(f.root,host);
  const data=await generate([{name:"commonName",value:"127.0.0.1"}],{keyType:"ec",curve:"P-256",extensions:[
    {name:"subjectAltName",altNames:[{type:7,ip:"127.0.0.1"}]}]});
  const cert=path.join(f.root,"test.pem"),key=path.join(f.root,"test-key.pem");
  fs.writeFileSync(cert,data.cert);fs.writeFileSync(key,data.private);
  const options={host:"127.0.0.1",port:0,cert,key};
  try{
    await expect(new LanService(f.root,host,true).control({op:"enable",options})).rejects.toThrow();
    await listener.control({op:"enable",options});
    const info=await listener.control({op:"invite"});
    if(!("browserLink" in info)|| !info.browserLink)throw Error("No browser URL");
    const origin=info.origin;
    const send=(url:string,headers:Record<string,string>,payload?:object)=>new Promise<{status:number,body:string,cookie?:string}>((resolve,reject)=>{
      const req=request(origin+url,{ca:data.cert,agent:false,method:payload?"POST":"GET",signal:AbortSignal.timeout(5000),
        headers:{"content-type":"application/json",...headers}},res=>{
          let body="";
          res.setEncoding("utf8");
          res.on("data",part=>{body+=part;});
          res.on("end",()=>resolve({status:res.statusCode!,body,cookie:res.headers["set-cookie"]?.[0]}));
        });
      req.on("error",reject);req.end(JSON.stringify(payload));
    });
    const registration={secret:new URL(info.browserLink).hash.slice(1),name:"browser"};
    expect((await send("/pair",{})).status).toBe(200);
    expect((await send("/lan/pair",{origin:"https://other.example"},registration)).status).toBe(403);
    const attempt=JSON.parse((await send("/lan/pair",{origin},registration)).body);
    const claim={id:attempt.id,claim:attempt.claim};
    await listener.control({op:"approve",id:claim.id});
    expect((await send("/lan/claim",{},claim)).status).toBe(403);
    const response=await send("/lan/claim",{origin},claim);
    expect(response.cookie).toMatch(/^__Host-agentbot-lan=.*; Path=\/; HttpOnly; Secure; SameSite=Strict/);
    expect(JSON.parse(response.body)).toEqual({pending:false});
    const cookie=response.cookie!.split(";")[0]!;
    expect((await send("/workspace",{cookie})).status).toBe(200);
    expect((await send("/workspace/tasks",{cookie})).body).toContain("task-a");
    expect((await send("/workspace/tasks",{cookie,origin:"https://other.example"})).status).toBe(401);
    expect((await send("/workspace/tasks",{cookie,origin},{})).status).not.toBe(200);
    await listener.close();
    await listener.restore();
    expect((await send("/workspace/tasks",{cookie})).body).toContain("task-a");
    await listener.control({op:"revoke",id:claim.id});
    expect((await send("/workspace/tasks",{cookie})).status).toBe(401);
  }finally{await listener.close();}
},20000);
