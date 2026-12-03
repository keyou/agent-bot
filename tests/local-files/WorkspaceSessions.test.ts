import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import { request } from "node:http";
import os from "node:os";
import path from "node:path";
import { parseHTML } from "linkedom";
import pino from "pino";
import { WebSocket } from "ws";
import { afterEach, expect, test, vi } from "vitest";
import { createTurnViewState } from "../../src/presentation/TurnStateReducer.js";
import { StateStore } from "../../src/state/StateStore.js";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";
import { WorkspaceSessions } from "../../src/local-files/WorkspaceSessions.js";
import { inboundImageDirectory } from "../../src/config/paths.js";
import { DEFAULT_TERMINAL_PASSWORD } from "../../src/config/schema.js";
import { TerminalServer } from "../../src/terminal/TerminalServer.js";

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

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => { await Promise.all(cleanup.splice(0).map((close) => close())); });
async function fixture(options: { publicBaseUrl?: string } = {}) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-workspace-sessions-")));
  const cwd = path.join(root, "project");
  fs.mkdirSync(cwd);
  fs.writeFileSync(path.join(cwd, "file.txt"), "example");
  const sqlitePath = path.join(root, "store.sqlite");
  const images = inboundImageDirectory(sqlitePath);
  const store = new StateStore(sqlitePath);
  let terminal: TerminalServer | undefined;
  const viewer = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: root, ...options,
    createWorkspaceTerminalUrl: (cwd, instance, request) => terminal!.createWorkspaceUrl(cwd, instance, request),
  });
  const app = await viewer.start();
  const controller = {
    controlStopTask: vi.fn(async (_task: string, _turn?: string) => "stale"),
    controlQueueTaskPrompt: vi.fn(async () => ({ promptId: "queue", queued: 1 })),
    controlSendTaskPrompt: vi.fn(async (_task: string, _text: string, hooks?: { onPosting(): void; onPosted(): void }) => {
      hooks?.onPosting(); hooks?.onPosted(); return "accepted";
    }),
  };
  let owner: string | undefined = "owner";
  let password: string | undefined = "isolated-workspace-password";
  const browserPassword = () => password ?? DEFAULT_TERMINAL_PASSWORD;
  const service = new WorkspaceSessions(viewer, { store, controller, inboundImageDirectory: images, owner: () => owner, password: browserPassword,
    logger: pino({ level: "silent" }), canSubmit: () => true });
  const basePath = service.start(); viewer.enableWorkspaceApp(basePath);
  const origin = new URL(app.publicBaseUrl).origin;
  const base = `http://127.0.0.1:${app.port}${basePath}`;
  const host = options.publicBaseUrl ? { Host: new URL(origin).host, "X-Forwarded-Proto": new URL(origin).protocol.slice(0, -1) } : undefined;
  cleanup.push(async () => { await viewer.close(); store.close(); fs.rmSync(root, { recursive: true, force: true }); });
  for (const [id, kind] of [["task-a", "codex"], ["task-b", "codex"], ["hidden-acp", "acp"]] as const) {
    store.createSession({ localSessionId: id, contextKey: "chat_id:private", agentName: "test-agent", cwd, status: "ready" });
    store.updateRuntimeSession(id, { runtimeKind: kind, remoteSessionId: `${id}-remote`, title: id });
  }
  const turn = (task: string, id: string, parent?: string, status: "completed" | "failed" | "running" = "completed", stamp = Date.now()) => {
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
  const login = async (body: object = { password }) => {
    const response = await post("/login", body);
    expect(response.status).toBe(200);
    const sessionCookie = response.headers.get("set-cookie")!;
    expect(sessionCookie).toContain("HttpOnly; SameSite=Strict");
    cookie = sessionCookie.split(";")[0]!;
    const session = await response.json();
    csrf = session.csrf;
    return { session, sessionCookie };
  };
  async function mountTerminal() {
    const requestApproval = vi.fn(async () => "terminal-card");
    const readJob = vi.fn(async () => ({ cwd, contextKey: "owner", cardMessageId: "command-card" }));
    const pty = { kill: vi.fn(), write: vi.fn(), resize: vi.fn(), onExit: () => ({ dispose() {} }), onData: () => ({ dispose() {} }) };
    const spawn = vi.fn(async () => pty);
    terminal = new TerminalServer({
      stateDirectory: path.join(root, "terminal"), ownerId: () => owner, password: browserPassword,
      workspaceAccess: (request, requestOrigin) => service.terminalAccess(request, requestOrigin),
      logger: pino({ level: "silent" }), requestApproval, readJob, spawn,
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
    const locator = (headers?: Record<string, string>) => requestPath(signed, "GET", headers);
    const getPage = (url: URL, headers?: Record<string, string>) => requestPath(url, "GET", headers);
    const postTerminal = (route: string, body: object, headers?: Record<string, string>) => requestPath(new URL(terminalUrl.href + "/api/" + route), "POST", {
      Origin: origin, "Content-Type": "application/json", ...headers,
    }, body);
    return { terminal, spawn, pty, requestApproval, readJob, locator, getPage, postTerminal, connect };
  }
  return { store, viewer, base, origin, cwd, turn, get, post, login, controller, root, images, mountTerminal,
    setPassword: (value?: string) => { password = value; }, setOwner: (value?: string) => { owner = value; } };
}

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

test.each([
  ["loopback", undefined, undefined],
  ["LAN address", "http://192.168.4.20:1423/work", DEFAULT_TERMINAL_PASSWORD],
  ["HTTPS reverse proxy", "https://workspace.example.test/work", DEFAULT_TERMINAL_PASSWORD],
])("logs in automatically through %s with no password while preserving CSRF and origin checks", async (_label, publicBaseUrl, password) => {
  const f = await fixture({ publicBaseUrl }); f.setPassword(password);
  expect(await (await f.get("/session")).json()).toEqual({ available: true, auth: "automatic" });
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
  expect(project.pathname).toMatch(/^\/custom\/workspace\//u);
  expect(await (await requestWithHost(project.href, "GET", {})).text()).toContain(`data-workspace-url="${project.toString()}"`);
  expect((await f.get("/tasks", false, { Cookie: cookie })).status).toBe(401);
  expect((await requestWithHost(f.base + "/session", "GET", { Host: "unrecognized.example.test" })).status).toBe(403);
});

test.each([
  { label: "omitted", password: undefined },
  { label: "default", password: DEFAULT_TERMINAL_PASSWORD, publicBaseUrl: "https://workspace.example.test/work" },
  { label: "custom", password: " 共有密码 " },
])("an embedded terminal uses only the Workspace session with a $label password", async ({ password, publicBaseUrl }) => {
  const f = await fixture({ publicBaseUrl }); f.setPassword(password);
  const t = await f.mountTerminal();
  expect((await t.locator()).status).toBe(401);
  const { sessionCookie } = await f.login(!password || password === DEFAULT_TERMINAL_PASSWORD ? {} : { password });
  expect(sessionCookie).toContain(`Path=${publicBaseUrl ? "/work/" : "/"};`);
  expect((await t.locator({ "Sec-Fetch-Site": "same-site" })).status).toBe(401);
  const link = await t.locator(); expect(link.status).toBe(200);
  const url = new URL((await link.json()).url);
  expect(url.origin).toBe(f.origin);
  expect((await t.getPage(url, { Cookie: "" })).status).toBe(401);
  const page = await t.getPage(url); expect(page.status).toBe(200);
  expect(await page.text()).not.toContain('id="password"');
  expect(page.headers.get("x-frame-options")).toBe("SAMEORIGIN");
  const launch = url.pathname, browserKey = randomBytes(32).toString("hex");
  expect((await t.postTerminal("request", { launch, browserKey }, { Cookie: "" })).status).toBe(401);
  expect((await t.postTerminal("request", { launch, browserKey }, { Origin: "https://elsewhere.invalid" })).status).toBe(403);
  const standalone = new URL(t.terminal.createUrl("00000000-0000-4000-8000-000000000001")!).pathname;
  expect((await t.postTerminal("request", { launch: standalone, browserKey })).status).toBe(401);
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
  const otherLogin = await f.post("/login", !password || password === DEFAULT_TERMINAL_PASSWORD ? {} : { password }, { Cookie: "" });
  expect(otherLogin.status).toBe(200);
  const otherCookie = otherLogin.headers.get("set-cookie")!.split(";")[0]!;
  expect((await t.postTerminal("status", access, { Cookie: otherCookie })).status).toBe(401);
  expect((await f.post("/logout", {})).status).toBe(200);
  await vi.waitFor(() => expect(resumed.messages.at(-1)).toMatchObject({ type: "exit", clear: true }));
  expect(t.pty.kill).toHaveBeenCalledOnce();
  expect((await t.postTerminal("status", access)).status).toBe(401);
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

test("enabling a password revokes automatic sessions and invalid settings never fall back to automatic login", async () => {
  const f = await fixture(); f.setPassword(); await f.login({});
  f.setPassword("short");
  expect((await f.get("/tasks")).status).toBe(401);
  expect(await (await f.get("/session")).json()).toEqual({ available: true, auth: "password" });
  expect((await f.post("/login", {})).status).toBe(400);
  expect((await f.post("/login", { password: "wrong-password" })).status).toBe(401);
  await f.login(); expect((await f.get("/tasks")).status).toBe(200);
  for (const password of ["", "bad\npassword", "bad\0password", "a".repeat(257)]) {
    f.setPassword(password);
    expect(await (await f.get("/session")).json()).toMatchObject({ available: false, auth: "disabled" });
    expect((await f.post("/login", {})).status).toBe(503);
  }
  f.setPassword(); f.setOwner();
  expect(await (await f.get("/session")).json()).toMatchObject({ available: false, auth: "disabled" });
});

test("pages the current branch without including reset siblings and protects turn details", async () => {
  const f = await fixture(); const time = Date.now();
  for (let i = 0; i < 24; i++) f.turn("task-a", `turn-${i}`, i ? `turn-${i-1}` : undefined, "completed", time+i);
  f.turn("task-a", "abandoned", "turn-23", "completed", time+25);
  f.turn("task-a", "new-branch", "turn-23", "failed", time+26);
  f.turn("task-b", "private-other", undefined, "completed", time+27);
  await f.login();
  const data = await (await f.get("/task?task=task-a")).json();
  expect(data.turns).toHaveLength(20); expect(data.more).toBe(true);
  expect(data.turns.at(-1).id).toBe("new-branch");
  expect(data.turns.some((turn: { id: string }) => turn.id === "abandoned")).toBe(false);
  const html = data.turns.at(-2).answer.html as string;
  expect(html).toContain('<strong>answer</strong>'); expect(html).toContain('data-chat-file="file.txt"');
  expect(html).not.toMatch(/<script>|<img/u);
  const older = await (await f.get(`/task?task=task-a&before=${data.turns[0].id}`)).json();
  expect(older.turns[0].id).toBe("turn-0"); expect(older.more).toBe(false);
  expect((await f.get("/detail?task=task-a&turn=private-other")).status).toBe(404);
  expect((await f.get("/detail?task=task-a&turn=abandoned")).status).toBe(404);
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
  const { document } = parseHTML(data.turns[0].answer.html);
  const regions = [...document.querySelectorAll('.markdown-table-scroll[role="region"][tabindex="0"]')];
  expect(regions).toHaveLength(2);
  expect(regions[0]!.querySelectorAll("table tr")).toHaveLength(2);
  expect(regions[0]!.querySelector("td code")?.textContent).toBe("long-identifier-".repeat(40));
  expect(regions[0]!.nextElementSibling?.textContent).toBe("两张表之间的段落。");
  expect(regions[1]!.querySelector('td a[data-chat-file="file.txt"]')?.textContent).toBe("打开文件");
});

test("renders image-only prompts, steering attachments, and Agent Markdown images from bounded local sources", async () => {
  const f = await fixture();
  const png = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jC9sAAAAASUVORK5CYII=";
  const bytes = Buffer.from(png, "base64");
  const cached = path.join(f.images, "saved.png"), project = path.join(f.cwd, "示例 图.png");
  const outside = path.join(f.root, "private.png"), linked = path.join(f.cwd, "linked");
  fs.mkdirSync(f.images);
  fs.mkdirSync(path.join(f.cwd, ".git"));
  for (const file of [cached, project, outside, path.join(f.cwd, ".git", "private.png")]) fs.writeFileSync(file, bytes);
  fs.symlinkSync(f.root, linked, process.platform === "win32" ? "junction" : "dir");
  const turn = f.turn("task-a", "images");
  turn.prompt = "";
  turn.promptImagePaths = [cached, cached];
  turn.activities = [
    { kind: "user", id: "steer-image", text: "", localImagePaths: [project, outside] },
    { kind: "assistant", id: "comment-image", text: "![进度](<示例 图.png>)" },
  ];
  turn.finalResponse = [
    "![相对路径](<示例 图.png>)", "![已删除](deleted.png)", "![跳转目录](linked/private.png)",
    "![Git 内部](.git/private.png)", "![非图片](file.txt)", "![项目外](../private.png)",
    "![远程](https://example.test/tracker.png)", `![内嵌](data:image/png;base64,${png})`, '<img src="https://example.test/raw">',
  ].join("\n\n");
  f.store.saveTurnSnapshot(turn.turnId, "task-a", turn);
  await f.login();
  const data = (await (await f.get("/task?task=task-a")).json()).turns[0];
  const route = (src: string) => src.slice(new URL(f.base).pathname.length);
  const { document } = parseHTML(data.answer.html);
  const image = (alt: string) => route(document.querySelector(`img[alt="${alt}"]`)!.getAttribute("src")!);
  expect(data.promptImages).toHaveLength(1);
  expect(data.timeline[0]).toMatchObject({ id: "steer-image", kind: "user", text: "", images: [expect.any(String), null] });
  expect(data.timeline[1].rich.html).toContain('alt="进度"');
  expect(data.answer.html).not.toContain('src="https://example.test/');
  expect(document.querySelector('img[alt="内嵌"]')?.getAttribute("src")).toBe(`data:image/png;base64,${png}`);
  expect(document.body.textContent || document.toString()).toContain("图片不可用：项目外");
  const attachment = route(data.promptImages[0]);
  expect((await f.get(attachment, false)).status).toBe(401);
  expect((await f.get(attachment, true, { "Sec-Fetch-Site": "cross-site" })).status).toBe(403);
  for (const resource of [attachment, route(data.timeline[0].images[0]), image("相对路径")]) {
    const response = await f.get(resource);
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("content-security-policy")).toMatch(/^sandbox;/u);
    expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
  }
  expect((await f.get(image("跳转目录"))).status).toBe(403);
  expect((await f.get(image("Git 内部"))).status).toBe(403);
  expect((await f.get(image("非图片"))).status).toBe(404);
  expect((await f.get(image("已删除"))).status).toBe(404);
  expect((await f.get(attachment.replace("saved.png", "another.png"))).status).toBe(403);
  expect((await f.get(image("相对路径").replace("task-a", "task-b"))).status).toBe(403);
  await f.post("/logout", {});
  expect((await f.get(attachment)).status).toBe(401);
});

test("preserves message and execution order without sending reasoning bodies or tool output until requested", async () => {
  const f = await fixture();
  const state = f.turn("task-a", "with-tool");
  state.finalResponse = "Final result";
  state.plan = [{ text: "Check changes", status: "completed" }];
  state.fileSummary = [{ path: "file.txt" }];
  state.reasoningItems = [
    { itemId: "r1", afterActivityId: "commentary:a", summary: ["**Inspect the project**\n\nSummary detail."], content: ["Saved reasoning detail."], completed: true },
    { itemId: "r2", afterActivityId: "steer:1", summary: [], content: ["Reasoning without a summary."], completed: true },
  ];
  state.activities = [
    { kind: "assistant", id: "commentary:a", text: "First, inspect the project." },
    { kind: "tool", id: "tool-a", tool: { id: "tool-a", status: "completed", title: "Inspect", kind: "command", command: "git status", output: "x".repeat(40_000) } },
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
  for (const heavy of ["Saved reasoning detail", "Summary detail", "Reasoning without a summary", "xxxxx", "git status"]) {
    expect(snapshot).not.toContain(heavy);
  }
  const turn = JSON.parse(snapshot).turns[0];
  expect(turn.timeline.map((item: { id: string }) => item.id)).toEqual([
    "commentary:a", "reasoning:r1", "commentary:b", "steer:1", "reasoning:r2", "commentary:c", "tools:tool-d",
  ]);
  expect(turn.timeline[1]).toMatchObject({ title: "Inspect the project", tools: [{ id: "tool-a", status: "completed" }, { id: "tool-b", status: "failed" }] });
  expect(turn.timeline[4]).toMatchObject({ title: "思考过程", tools: [{ id: "tool-c" }] });
  expect(turn.timeline[6]).toMatchObject({ title: "工具执行", tools: [{ id: "tool-d" }] });
  expect(turn.answer.html).toContain("Final result");
  expect(turn.hasDetails).toBe(true);
  const summary = await (await f.get("/detail" + params)).json();
  expect(summary).toMatchObject({ plan: state.plan, changes: [{ name: "file.txt", entry: "file.txt" }] });
  expect(summary.tools).toBeUndefined();
  const reasoning = await (await f.get("/reasoning" + params + "&item=r1")).json();
  expect(reasoning.rich.html).toContain("Saved reasoning detail");
  expect(reasoning.rich.html).toContain("Summary detail");
  expect(reasoning.rich.html).not.toContain("Inspect the project");
  expect((await (await f.get("/reasoning" + params + "&item=r2")).json()).rich.html).toContain("Reasoning without a summary");
  const tool = await (await f.get("/tool" + params + "&tool=tool-a")).json();
  expect(tool.command).toBe("git status");
  expect(tool.output).toHaveLength(32_000);
  expect(tool.truncated).toBe(true);
  expect((await f.get("/reasoning?task=task-b&turn=with-tool&item=r1")).status).toBe(404);
  expect((await f.get("/tool?task=task-b&turn=with-tool&tool=tool-a")).status).toBe(404);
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
    { id: "commentary:legacy", rich: { html: expect.stringContaining("Visible progress") } },
    { id: "reasoning:legacy", title: "Explore", tools: [{ id: "read" }] },
    { id: "model-queue:old", kind: "system", text: "Queue ended" },
  ]);
  const detail = await (await f.get("/reasoning?task=task-a&turn=legacy-thought&item=legacy")).json();
  expect(detail.rich.html).toContain("Legacy detail");
  expect(detail.rich.html).not.toContain("Explore");
});

test("deduplicates side effects through durable operation IDs and binds stop to the requested turn", async () => {
  const f = await fixture(); await f.login();
  const request = randomUUID(), body = { request, task: "task-a", action: "send", text: "run once" };
  await Promise.all([f.post("/operation", body), f.post("/operation", body)]);
  expect(f.controller.controlSendTaskPrompt).toHaveBeenCalledTimes(1);
  expect(await (await f.get(`/operation?request=${request}`)).json()).toEqual({ status: "accepted", posted: true });
  expect((await f.post("/operation", { ...body, text: "different" })).status).toBe(409);
  f.controller.controlSendTaskPrompt.mockImplementationOnce(async (_task, _text, hooks) => {
    hooks?.onPosting(); hooks?.onPosted(); throw new Error("Provider did not respond");
  });
  const uncertain = randomUUID();
  const failure = await (await f.post("/operation", { ...body, request: uncertain })).json();
  expect(failure).toMatchObject({ status: "unknown", posted: true, message: "Provider did not respond" });
  expect(await (await f.get(`/operation?request=${uncertain}`)).json()).toEqual(failure);
  const stop = await (await f.post("/operation", { task: "task-a", request: randomUUID(), action: "stop", turn: "original" })).json();
  expect(stop.status).toBe("stale"); expect(f.controller.controlStopTask).toHaveBeenCalledWith("task-a", "original");
});

test("multiplexes changes and refocuses in-place; reconnects require resync", async () => {
  const f = await fixture(); await f.login();
  const page = randomUUID();
  const response = await f.get(`/events?page=${page}`), reader = response.body!.getReader();
  const decoder = new TextDecoder();
  try {
    expect(decoder.decode((await reader.read()).value)).toContain("event: sync");
    f.turn("task-a", "live-a", undefined, "running");
    const focused = await (await f.post("/focus", { page, task: "task-a", generation: 1 })).json();
    expect(focused.head).toBe("live-a");
    let state = "";
    while (!state.includes('"taskId":"task-a"')) state += decoder.decode((await reader.read()).value);
    expect(state).toContain('"generation":1');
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
