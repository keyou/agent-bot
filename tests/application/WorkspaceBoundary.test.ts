import { expect, test, vi } from "vitest";
import { ApprovalService } from "../../src/application/ApprovalService.js";
import { renderMarkdownDocument } from "../../src/rendering/Markdown.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { StateStore } from "../../src/state/StateStore.js";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";
import { createTurnViewState } from "../../src/presentation/TurnStateReducer.js";

test("concurrent channel decisions share one runtime operation and ambiguous failures never replay", async () => {
  let reject!: (error: Error) => void;
  const pending = { turnId: "turn-a", request: { id: "approval-a", title: "Execute", options: [{ id: "accept" as const, label: "Accept" }, { id: "decline" as const, label: "Decline" }] } };
  const respond = vi.fn(() => new Promise<void>((_, fail) => { reject = fail; }));
  const service = new ApprovalService(() => pending, respond);
  const first = service.resolve("task", "turn-a", "approval-a", "accept");
  const second = service.resolve("task", "turn-a", "approval-a", "accept");
  expect(first).toBe(second);
  await expect(service.resolve("task", "turn-a", "approval-a", "decline")).rejects.toThrow("另一个入口");
  await Promise.resolve(); expect(respond).toHaveBeenCalledTimes(1);
  reject(new Error("Connection lost after write"));
  await expect(first).rejects.toThrow("after write");
  await expect(service.resolve("task", "turn-a", "approval-a", "accept")).rejects.toThrow("after write");
  expect(respond).toHaveBeenCalledTimes(1);
  await expect(service.resolve("task", "turn-b", "approval-a", "accept")).rejects.toThrow("过期");
});

test("browser Markdown escapes executable content and only embeds authorized local resources", () => {
  const html = renderMarkdownDocument({ kind: "markdown", text: '<script>alert(1)</script>\n\n[bad](javascript:alert(1))\n\n![external](https://evil.test/track)\n\n![file](file:///private.png)\n\n[code](file:///code.ts#L2)',
    references: { image: { "file:///private.png": { src: "/workspace/image?proof=signed" } }, link: {
      "file:///code.ts#L2": { href: "#L2", "data-chat-file": "code.ts", onclick: "alert(1)" },
    } } }, url => "/remote" + url);
  expect(html).not.toContain("<script>"); expect(html).not.toContain('href="javascript:');
  expect(html).not.toContain('src="https://evil.test'); expect(html).not.toContain("onclick=");
  expect(html).toContain('src="/remote/workspace/image?proof=signed"');
  expect(html).toContain('data-chat-file="code.ts"'); expect(html).toContain('href="#L2"');
});

test("approval claims survive a process restart without replaying an ambiguous response", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-approval-"));
  let store: StateStore | undefined;
  try {
    const filename = path.join(root, "state.sqlite"); store = new StateStore(filename);
    store.createSession({localSessionId: "task", contextKey: "workspace:test", agentName: "codex", cwd: root, status: "running"});
    const pending = () => ({turnId: "turn", request: {id: "approval", title: "Run", options: [{id: "accept" as const, label: "Accept"}]}});
    const runtime = vi.fn(async () => { throw new Error("ambiguous delivery"); });
    await expect(new ApprovalService(pending, runtime, store.approvals).resolve("task", "turn", "approval", "accept")).rejects.toThrow("ambiguous");
    store.close(); store = new StateStore(filename);
    await expect(new ApprovalService(pending, runtime, store.approvals).resolve("task", "turn", "approval", "accept")).rejects.toThrow("不会重复执行");
    expect(runtime).toHaveBeenCalledTimes(1);
  } finally { store?.close(); fs.rmSync(root, {recursive:true, force:true}); }
});

test("preview wire carries raw documents, omits tool logs from snapshots and isolates detail blocks", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-raw-preview-"));
  const state = createTurnViewState("session", "turn", Date.now());
  state.activities = ["first", "second"].map(id => ({kind: "tool", id, tool: {id, kind: "command", title:id, status: "completed", output: id + " PRIVATE " + "x".repeat(20_000)}}));
  const server = new LocalFileViewerServer({host: "127.0.0.1", port:0, stateDirectory:root, getTurnSnapshot:() => state});
  try {
    await server.start(); const file = path.join(root, "README.md"); fs.writeFileSync(file, "# Raw heading\n\n<script>alert(1)</script>");
    const page = await (await fetch(server.createFileUrl(file)!)).text();
    expect(page).not.toContain("<h1>Raw heading"); expect(page).not.toContain("<script>alert(1)");
    expect(page).toContain('id="page-bootstrap"'); expect(page).toContain("# Raw heading");
    const turn = new URL(server.createTurnPreviewUrl("turn")!);
    expect(await (await fetch(turn)).text()).not.toContain("PRIVATE");
    turn.searchParams.set("detail", "tool:first");
    const detail = await (await fetch(turn)).json();
    expect(detail.content).toBeUndefined(); expect(detail.document.state.activities).toHaveLength(1);
    expect(JSON.stringify(detail)).toContain("first PRIVATE"); expect(JSON.stringify(detail)).not.toContain("second PRIVATE");
    turn.searchParams.set("detail", "tool:missing"); expect((await fetch(turn)).status).toBe(404);
  } finally { await server.close(); fs.rmSync(root, {recursive:true, force:true}); }
});

test("browser rebases authorized absolute host links and preserves unrelated web links", () => {
  const html = renderMarkdownDocument({kind:"markdown", text:"[local](file:///a.md) [web](https://example.com)", references:{image:{},link:{
    "file:///a.md":{href:"http://localhost:4321/preview/signed"}, "https://example.com":{href:"https://example.com"}
  }}}, url => { if (!url.startsWith("http://localhost:4321/")) throw new Error("Untrusted origin"); return url.replace("http://localhost:4321","https://cloud.test/device"); });
  expect(html).toContain('href="https://cloud.test/device/preview/signed"');
  expect(html).toContain('href="https://example.com"');
});
