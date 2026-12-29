import { browserStream } from "./BrowserStream.js";
import { browserFetch as fetch, renderBrowserEvent } from "./BrowserDocument.js";
import { TurnPreviewJournal } from "../../src/state/TurnPreviewJournal.js";
import { createTurnViewState } from "../../src/presentation/TurnStateReducer.js";
import { createHmac } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { afterEach, describe, expect, test, vi } from "vitest";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";
import { isBrowserPortAllowed } from "../../src/utils/browserPort.js";

test.each(["html", "svg", "xml"])("raw %s cannot execute in the shared Preview/terminal origin", async (extension) => {
  const directory = createTemporaryDirectory();
  const file = path.join(directory, `hostile.${extension}`);
  const source = '<script src="/preview/script"></script><svg onload="alert(1)"></svg>';
  fs.writeFileSync(file, source);
  const server = await startServer(directory);
  const url = new URL(server.createFileUrl(file)!); url.searchParams.set("raw", "1");
  const response = await fetch(url);
  expect(response.status).toBe(200);
  expect(await response.text()).toBe(source);
  const policy = response.headers.get("content-security-policy");
  expect(policy).toContain("sandbox;");
  expect(policy).toContain("default-src 'none'");
  expect(policy).not.toContain("allow-same-origin");
  expect(policy).not.toContain("allow-scripts");
});
import type { TurnViewState } from "../../src/presentation/turnViewTypes.js";

const temporaryDirectories: string[] = [];
const servers: LocalFileViewerServer[] = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("LocalFileViewerServer", () => {
  test.each(["", "/bot"])("waits for Workspace to mount before advertising a restart under '%s'", async prefix => {
    const viewer = new LocalFileViewerServer({
      host: "127.0.0.1", port: 0, stateDirectory: createTemporaryDirectory(), workspaceAppExpected: true,
      publicBaseUrl: "https://preview.example" + prefix,
    });
    servers.push(viewer);
    const { port } = await viewer.start();
    const base = `http://127.0.0.1:${port}${prefix}`;
    const entry = base + "/workspace?task=task-a&entry=abc&tab=abc&kind=new";
    const probe = () => fetch(base + "/assets/workspace.js", { method: "HEAD" });
    const pending = await probe();
    expect(pending.status).toBe(503);
    expect(pending.headers.get("cache-control")).toBe("no-store");
    expect(pending.headers.has("X-AgentBot-Workspace-Instance")).toBe(false);
    expect(pending.headers.has("X-AgentBot-Workspace-Revision")).toBe(false);
    const page = await fetch(entry);
    expect(page.status).toBe(503);
    expect(page.headers.get("retry-after")).toBe("2");
    const html = await page.text();
    expect(html).toContain("工作台正在启动");
    expect(html).toContain(`src="${prefix}/assets/workspace-starting.js"`);
    const session = await fetch(base + "/workspace/session");
    expect(session.status).toBe(503);
    expect(session.headers.get("retry-after")).toBe("2");
    expect(await session.json()).toHaveProperty("error");
    expect((await fetch(base + "/workspace?scope=invalid&path=test")).status).toBe(403);

    const mount = viewer.mountService("workspace", {
      handleRequest: (_, response) => viewer.serveWorkspaceAppPage(response, new URL(entry), false),
      handleUpgrade: vi.fn(), close: async () => {},
    });
    viewer.enableWorkspaceApp(mount.basePath);
    const ready = await probe();
    expect(ready.status).toBe(200);
    expect(ready.headers.get("X-AgentBot-Workspace-Instance")).toBeTruthy();
    // A browser can request the waiting page's script after the service mounts.
    const retry = await fetch(base + "/assets/workspace-starting.js");
    expect(retry.status).toBe(200);
    expect(await retry.text()).toContain("location.reload()");
    const loaded = await fetch(entry);
    expect(loaded.status).toBe(200);
    const app = await loaded.text();
    expect(app).not.toContain("workspace-starting.js");
    expect(app).toContain("workspace-bootstrap");
  });

  test("refreshes wildcard links together after a network change without changing the listener or signatures", async () => {
    const directory = createTemporaryDirectory();
    const file = path.join(directory, "report.md");
    fs.writeFileSync(file, "report");
    const nic = (address: string): os.NetworkInterfaceInfo => ({
      address, family: "IPv4", internal: false, mac: "00:11:22:33:44:55", netmask: "255.255.255.0", cidr: address + "/24",
    });
    const interfaces = vi.spyOn(os, "networkInterfaces").mockReturnValue({ Ethernet: [nic("10.1.2.3")] });
    try {
      const viewer = new LocalFileViewerServer({ host: "0.0.0.0", port: 0, stateDirectory: directory, getTurnSnapshot: () => undefined,
        directAccess: { allowFrom: ["192.168.0.33"] } });
      servers.push(viewer);
      const address = await viewer.start();
      viewer.enableWorkspaceApp("/workspace");
      const links = () => [
        viewer.createWorkspaceEntryUrl(directory, "task-1")!, viewer.createWorkspaceUrl(directory)!,
        viewer.createTurnPreviewUrl("turn-1")!, viewer.createFileUrl(file, ":3", { diff: true })!,
      ];
      const before = links();
      expect(before.every(link => new URL(link).hostname === "10.1.2.3")).toBe(true);
      expect(viewer.createSharedWorkspaceEntryUrl(directory, "task-1")).toBe(before[0]);
      await Promise.resolve();
      interfaces.mockClear().mockReturnValue({ "Wi-Fi": [nic("192.168.0.7")] });
      expect(links()).toEqual(before.map(link => link.replace("10.1.2.3", "192.168.0.7")));
      expect(interfaces).toHaveBeenCalledTimes(1);
      expect(address).toMatchObject({ publicInterface: "Wi-Fi", publicConnectionKind: "wifi" });
      expect(viewer.connectionEndpoint().target.origin).toBe(`http://127.0.0.1:${address.port}`);
      expect(viewer.createWorkspaceUrl(directory, "https://relay.test")).toMatch(/^https:\/\/relay\.test\/workspace\?/u);
      await Promise.resolve();
      interfaces.mockReturnValue({});
      expect(new URL(viewer.createWorkspaceEntryUrl()!).hostname).toBe("127.0.0.1");
      expect(viewer.createSharedWorkspaceEntryUrl()).toBeUndefined();
      await Promise.resolve();
      interfaces.mockReturnValue({ "Wi-Fi": [nic("192.168.0.8")] });
      expect(new URL(viewer.createWorkspaceEntryUrl()!).hostname).toBe("192.168.0.8");
    } finally { interfaces.mockRestore(); }
  });

  test("all sources on a loopback listener do not advertise direct access to other devices", async () => {
    const viewer = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: createTemporaryDirectory(),
      publicBaseUrl: "https://preview.example" });
    servers.push(viewer);
    await viewer.start();
    viewer.enableWorkspaceApp("/workspace");
    expect(viewer.createSharedWorkspaceEntryUrl()).toBeUndefined();
    expect(viewer.createSharedWorkspaceEntryUrl(undefined, undefined, "https://online.example/workspace"))
      .toBe("https://online.example/workspace");
  });

  test("a loopback-only wildcard listener keeps Workspace local without changing signed preview URLs", async () => {
    const directory = createTemporaryDirectory();
    const viewer = new LocalFileViewerServer({ host: "0.0.0.0", port: 0, stateDirectory: directory });
    servers.push(viewer);
    const { port, publicBaseUrl } = await viewer.start();
    viewer.enableWorkspaceApp("/workspace");
    expect(viewer.createWorkspaceEntryUrl()).toBe(`http://127.0.0.1:${port}/workspace`);
    expect(viewer.createSharedWorkspaceEntryUrl(directory, "task")).toBeUndefined();
    expect(new URL(viewer.createWorkspaceUrl(directory)!).origin).toBe(publicBaseUrl);
    const cloud = "https://server.test/workspace?device=d&profile=p";
    expect(viewer.createSharedWorkspaceEntryUrl(directory, "task", cloud)).toBe(cloud + "&task=task&pane=chat&list=changes");
  });

  test.each([["127.0.0.1", undefined], ["0.0.0.0", "https://example.test/bot"]] as const)(
    "does not scan interfaces for a fixed host or public URL (%s, %s)", async (host, publicBaseUrl) => {
      const interfaces = vi.spyOn(os, "networkInterfaces").mockReturnValue({});
      try {
        const viewer = new LocalFileViewerServer({ host, port: 0, stateDirectory: createTemporaryDirectory(), publicBaseUrl });
        servers.push(viewer);
        const { port } = await viewer.start();
        const base = publicBaseUrl ?? `http://127.0.0.1:${port}`;
        viewer.enableWorkspaceApp(new URL(base + "/workspace").pathname);
        expect(viewer.createWorkspaceEntryUrl()).toBe(base + "/workspace");
        expect(interfaces).not.toHaveBeenCalled();
      } finally { interfaces.mockRestore(); }
    },
  );

  test.each(["utf8", "utf16le"] as const)("previews SVG with inert source and versioned live images (%s)", async encoding => {
    const directory = createTemporaryDirectory(), filePath = path.join(directory, "drawing.svg");
    const source = '\ufeff<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script><text>中文</text></svg>';
    fs.writeFileSync(filePath, source, encoding);
    const server = await startServer(directory), url = server.createFileUrl(filePath)!;
    const { document } = parseHTML(await (await fetch(url)).text());
    expect(document.body.dataset.viewMode).toBe("rendered");
    expect(document.querySelector("#viewer-view-switch")).not.toBeNull();
    const image = document.querySelector('[data-view-panel="rendered"] .workspace-media img')!;
    expect(image).not.toBeNull();
    const rawUrl = new URL(image.getAttribute("src")!, url);
    expect(rawUrl.searchParams.has("version")).toBe(true);
    expect(document.querySelector('[data-view-panel="code"] code')?.textContent).toContain("中文");
    expect(document.querySelector('#content svg, #content script')).toBeNull();
    const raw = await fetch(rawUrl);
    expect(raw.headers.get("content-type")).toBe("image/svg+xml");
    expect(raw.headers.get("content-security-policy")).toContain("sandbox;");
    expect(Buffer.from(await raw.arrayBuffer())).toEqual(Buffer.from(source, encoding));
  });

  test.each([".csv", ".CSV"])("previews %s as an escaped table while preserving source, raw content, and signed access", async (extension) => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, `report${extension}`);
    const source = '姓名,备注\r\n张三,"包含,逗号"\r\n李四,"第一行\n第二行"\r\n<img src=x>,0012';
    fs.writeFileSync(filePath, source);
    const server = await startServer(directory);
    const url = server.createFileUrl(filePath)!;
    const response = await fetch(url);
    const page = await response.text();
    const { document } = parseHTML(page);
    expect(response.status).toBe(200);
    expect(document.body.dataset.viewMode).toBe("rendered");
    expect(document.querySelector("#viewer-view-switch")).not.toBeNull();
    expect(document.querySelectorAll(".csv-table tbody tr")).toHaveLength(4);
    expect([...document.querySelectorAll(".csv-cell")].map((cell) => cell.textContent)).toContain("包含,逗号");
    expect(document.querySelector('[data-view-panel="rendered"] img')).toBeNull();
    expect(document.querySelector('[data-view-panel="code"] #L4')).not.toBeNull();
    expect(page).toMatch(/\.csv-table\s*\{[^}]*width:\s*max-content/u);
    const rawUrl = new URL(url); rawUrl.searchParams.set("raw", "1");
    expect(await (await fetch(rawUrl)).text()).toBe(source);
    const downloadUrl = new URL(rawUrl); downloadUrl.searchParams.set("download", "1");
    const download = await fetch(downloadUrl);
    expect(download.headers.get("content-disposition")).toContain("attachment");
    expect(await download.text()).toBe(source);
    const tampered = new URL(url); tampered.searchParams.set("path", path.join(directory, "other.csv"));
    expect((await fetch(tampered)).status).toBe(403);
  });

  test.each([
    ["utf8-bom", Buffer.from("\ufeff名称,数值\n中文,0012")],
    ["utf16", Buffer.from("\ufeff名称,数值\n中文,0012", "utf16le")],
    ["gb18030", Buffer.from([0xc3, 0xfb, 0xb3, 0xc6, 0x2c, 0x78, 0x0a, 0xd6, 0xd0, 0xce, 0xc4, 0x2c, 0x31])],
  ])("uses existing text decoding for %s CSV", async (_encoding, bytes) => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "encoded.csv");
    fs.writeFileSync(filePath, bytes);
    const server = await startServer(directory);
    const { document } = parseHTML(await (await fetch(server.createFileUrl(filePath)!)).text());
    expect([...document.querySelectorAll(".csv-cell")].map((cell) => cell.textContent)).toContain("中文");
    expect(document.querySelector(".csv-cell")?.textContent).toBe("名称");
  });

  test.each([["data.txt", Buffer.from("a,b\n1,2")], ["binary.csv", Buffer.from([0, 1, 2, 3, 4, 5])]])("does not parse non-CSV or binary content: %s", async (fileName, bytes) => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, fileName);
    fs.writeFileSync(filePath, bytes);
    const server = await startServer(directory);
    const { document } = parseHTML(await (await fetch(server.createFileUrl(filePath)!)).text());
    expect(document.querySelector(".csv-table")).toBeNull();
  });

  test("bounds both table and hidden code DOM for large CSV files without changing downloads", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "large.csv");
    const source = "name,value\n".repeat(220_000);
    fs.writeFileSync(filePath, source);
    const server = await startServer(directory);
    const url = new URL(server.createFileUrl(filePath)!);
    const page = await (await fetch(url)).text();
    const { document } = parseHTML(page);
    expect(document.querySelectorAll(".csv-table tbody tr")).toHaveLength(500);
    expect(document.querySelectorAll(".code .line")).toHaveLength(2000);
    expect(page.includes("2 MiB")).toBe(true);
    expect(page.includes("前 500 行")).toBe(true);
    expect(page.includes("2000 个物理行")).toBe(true);
    url.searchParams.set("raw", "1");
    expect(await (await fetch(url)).text()).toBe(source);
  });

  test("streams CSV updates while the client retains view mode and table scroll position", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "live.csv");
    fs.writeFileSync(filePath, "case,result\nB05,running\n");
    const server = await startServer(directory);
    const url = server.createFileUrl(filePath)!;
    const page = await (await fetch(url)).text();
    const script = await (await fetch(new URL("/assets/viewer.js", url))).text();
    const { document, window: domWindow } = parseHTML(page);
    const network = browserStream(url);
    const frames: Array<() => void> = [];
    const window = { location: new URL(url), scrollY: 0, scrollX: 0, innerHeight: 600, scrollTo: vi.fn(), addEventListener: vi.fn() };
    Object.defineProperty(document.documentElement, "scrollHeight", { value: 2000 });
    runInNewContext(script, Object.assign(window, { ...network.globals, self: window, atob, btoa, TextEncoder, TextDecoder, URL, document, window, requestAnimationFrame: (fn: () => void) => frames.push(fn) }));
    for (const frame of frames.splice(0)) frame();
    const codeButton = document.querySelector('[data-view-mode-button="code"]')!;
    codeButton.dispatchEvent(new domWindow.Event("click"));
    const table = document.querySelector(".csv-table-scroll")!;
    Object.assign(table, { scrollLeft: 180, scrollTop: 75 });
    const controller = new AbortController();
    try {
      const eventsUrl = document.body.dataset.eventsUrl!;
      const events = createServerSentEventReader(await fetch(eventsUrl, { signal: controller.signal }));
      expect(JSON.parse(await events.next("update")).viewMode).toBe("csv");
      fs.appendFileSync(filePath, "B08,completed\n");
      const update = await events.next("update");
      expect(JSON.parse(update).viewMode).toBe("csv");
      await network.emit("update", { data: update });
      for (const frame of frames.splice(0)) frame();
      expect(document.body.dataset.viewMode).toBe("code");
      expect(document.querySelector("#viewer-view-switch")?.hasAttribute("hidden")).toBe(false);
      expect(document.querySelector(".csv-table-scroll")).toMatchObject({ scrollLeft: 180, scrollTop: 75 });
      expect(document.querySelector(".csv-table")?.textContent).toContain("completed");
      document.querySelector('[data-view-mode-button="rendered"]')!.dispatchEvent(new domWindow.Event("click"));
      expect(document.body.dataset.viewMode).toBe("rendered");
    } finally { controller.abort(); }
  }, 10_000);

  test("starts live updates from the page checkpoint without replaying its history", async () => {
    const directory = createTemporaryDirectory();
    const journal = new TurnPreviewJournal(path.join(directory, "journal"));
    const identity = { sessionId: "s", turnId: "t" };
    journal.seed(createTurnViewState("s", "t", Date.now()));
    journal.event({ ...identity, type: "progress", text: "old commentary", activityId: "commentary:old" });
    const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: directory,
      previewJournal: journal, getTurnSnapshot: () => undefined, turnPreviewPollIntervalMs: 50 });
    servers.push(server);
    await server.start();
    const abort = new AbortController();
    try {
      const html = await (await fetch(server.createTurnPreviewUrl("t")!)).text();
      const { document } = parseHTML(html);
      const url = document.body.dataset.eventsUrl!;
      const cursor = Number(new URL(url).searchParams.get("after"));
      const read = vi.spyOn(journal, "read");
      const events = createServerSentEventReader(await fetch(url, { signal: abort.signal }));
      journal.event({ ...identity, type: "progress", text: "new commentary", activityId: "commentary:new" });
      journal.flush();
      const patch = JSON.parse(await events.next("patch")) as { content: string };
      expect(patch.content).toContain("new commentary");
      expect(patch.content).not.toContain("old commentary");
      expect(read.mock.calls.length).toBeGreaterThan(0);
      expect(read.mock.calls.every((call) => call[1]! >= cursor)).toBe(true);
    } finally { abort.abort(); journal.close(); }
  });

  test("streams only changed journal blocks, resumes at a byte cursor and serves complete lazy details", async () => {
    const directory = createTemporaryDirectory();
    const journal = new TurnPreviewJournal(path.join(directory, "journal"));
    const identity = { sessionId: "s", turnId: "t" };
    journal.seed(createTurnViewState("s", "t", Date.now()));
    journal.event({ ...identity, type: "progress", text: "old commentary", activityId: "commentary:old" });
    const tool = { id: "cmd", kind: "command", title: "run", command: "run", status: "running" as const };
    journal.event({ ...identity, type: "tool_started", tool });
    journal.event({ ...identity, type: "token_usage_updated", lastTokens: 128_000, cumulativeTokens: 128_000, contextTokens: 128_000 });
    const getSnapshot = vi.fn();
    const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: directory,
      previewJournal: journal, getTurnSnapshot: getSnapshot, turnPreviewPollIntervalMs: 50 });
    servers.push(server);
    await server.start();
    const abort = new AbortController();
    try {
      const url = server.createTurnPreviewUrl("t")!;
      const html = await (await fetch(url)).text();
      expect(html).toContain('title="Context: 128,000 tokens">Context 128K tokens</span>');
      const eventUrl = /data-events-url="([^"]+)"/u.exec(html)![1]!.replaceAll("&amp;", "&");
      expect(new URL(eventUrl).searchParams.get("after")).toBeTruthy();
      const events = createServerSentEventReader(await fetch(eventUrl, { signal: abort.signal }));
      journal.event({ ...identity, type: "tool_output_delta", toolId: "cmd", delta: "complete output ".repeat(1000) });
      journal.event({ ...identity, type: "token_usage_updated", lastTokens: 32_000, cumulativeTokens: 160_000, contextTokens: 32_000 });
      journal.flush();
      const update = JSON.parse(await events.next("patch"));
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes('data-activity-id="cmd"')).toBe(true);
      expect(update.content).not.toContain("old commentary");
      expect(update.content).not.toContain("complete output");
      expect(update.metadata).toContain('title="Context: 32,000 tokens">Context 32K tokens</span>');
      const resumeUrl = new URL(eventUrl);
      const lastEventId = resumeUrl.searchParams.get("after")!;
      resumeUrl.searchParams.delete("after");
      const second = createServerSentEventReader(await fetch(resumeUrl, { signal: abort.signal, headers: { "Last-Event-ID": lastEventId } }));
      const resumed = JSON.parse(await second.next("patch"));
      expect(resumed.content).toBe(update.content);
      expect(resumed.content).not.toContain("old commentary");
      const detailUrl = new URL(url); detailUrl.searchParams.set("detail", "tool:cmd");
      const detail = await (await fetch(detailUrl)).json() as { content: string; revision: string; cursor: number };
      expect(detail.content).toContain("complete output ".repeat(1000).trim());
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes(`data-detail-revision="${detail.revision}"`)).toBe(true);
      journal.event({ ...identity, type: "tool_output_delta", toolId: "cmd", delta: "new suffix" });
      journal.flush();
      await events.next("patch");
      detailUrl.searchParams.set("detailAfter", String(detail.cursor));
      const incremental = await (await fetch(detailUrl)).json() as { outputAppend: string; content: string };
      expect(incremental.outputAppend).toBe("new suffix");
      expect(incremental.content).toBe("");
      expect(getSnapshot).not.toHaveBeenCalled();
      journal.event({ ...identity, type: "turn_completed", finalResponse: "done" });
      journal.flush();
      expect(JSON.parse(await events.next("patch"))).toMatchObject({ terminal: true });
      const completedPage = await (await fetch(url)).text();
      expect(completedPage).toContain("old commentary");
      expect(completedPage).toContain('title="Context: 32,000 tokens">Context 32K tokens</span>');
    } finally { abort.abort(); journal.close(); }
  });

  test("keeps SSE open across plan approval and serves both turns from the same journal", async () => {
    const directory = createTemporaryDirectory();
    const journal = new TurnPreviewJournal(path.join(directory, "journal"));
    const id = { sessionId: "s", turnId: "plan" };
    journal.seed(createTurnViewState("s", "plan", Date.now(), undefined, undefined, undefined, "Original request"));
    journal.event({ ...id, type: "turn_started", startedAt: Date.now() });
    journal.event({ ...id, type: "progress", activityId: "commentary:plan-text", text: "The proposed plan" });
    const request = { id: "r", title: "Review plan", reason: "Keep history", options: [{ id: "accept" as const, label: "Approve Plan" }] };
    journal.event({ ...id, type: "approval_requested", request });
    const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: directory,
      previewJournal: journal, turnPreviewPollIntervalMs: 50,
      getTurnSnapshot: (turnId) => turnId === "impl" ? { ...createTurnViewState("s", "impl", Date.now()), previewTurnId: "plan" } : undefined,
    });
    servers.push(server);
    await server.start();
    const abort = new AbortController();
    try {
      const url = server.createTurnPreviewUrl("plan")!;
      const html = await (await fetch(url)).text();
      const eventUrl = /data-events-url="([^"]+)"/u.exec(html)![1]!.replaceAll("&amp;", "&");
      const events = createServerSentEventReader(await fetch(eventUrl, { signal: abort.signal }));
      journal.event({ ...id, type: "approval_resolved", requestId: "r", decision: "accept" });
      journal.flush();
      const approved = JSON.parse(await events.next("patch"));
      expect(approved.terminal).toBe(false);
      expect(approved.content).toContain("用户选择");
      expect(approved.content).toContain("Approve Plan");
      expect(approved.content).not.toContain('data-preview-key="approval"');
      journal.handoff("plan", "impl", Date.now());
      journal.event({ sessionId: "s", turnId: "impl", type: "tool_updated", tool: { id: "test", title: "Test", command: "npm test",
        kind: "command", status: "completed", output: "full result ".repeat(2000) } }, "plan");
      journal.flush();
      expect(JSON.parse(await events.next("patch"))).toMatchObject({ terminal: false });
      const detailUrl = new URL(server.createTurnPreviewUrl("impl")!);
      const latest = await (await fetch(detailUrl)).text();
      expect(latest).toContain("The proposed plan");
      expect(latest).toContain("Approve Plan");
      detailUrl.searchParams.set("detail", "tool:test");
      const detail = await (await fetch(detailUrl)).json() as { content: string };
      expect(detail.content).toContain("full result ".repeat(2000).trim());
      journal.event({ sessionId: "s", turnId: "impl", type: "turn_completed", finalResponse: "Implemented" }, "plan");
      journal.flush();
      expect(JSON.parse(await events.next("patch"))).toMatchObject({ terminal: true });
    } finally { abort.abort(); journal.close(); }
  });

  test("serves signed text previews with stable line anchors and raw content", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "example.ts");
    fs.writeFileSync(filePath, "const value = '<safe>';\nconsole.log(value);\n", "utf8");
    const server = await startServer(directory);

    const fileUrl = server.createFileUrl(filePath, ":2:4");
    expect(fileUrl).toBeDefined();
    expect(fileUrl).toContain("#L2");
    const parsedFileUrl = new URL(fileUrl!);
    expect(parsedFileUrl.pathname).toMatch(/^\/preview\/[A-Za-z0-9_-]{16}$/u);
    expect(parsedFileUrl.searchParams.get("path")).toBe(filePath.replaceAll("\\", "/"));
    expect(parsedFileUrl.searchParams.has("token")).toBe(false);
    expect(parsedFileUrl.searchParams.has("sig")).toBe(false);

    const pageResponse = await fetch(fileUrl!);
    const page = await pageResponse.text();
    expect(pageResponse.status).toBe(200);
    expect(page.includes("example.ts")).toBe(true);
    expect(page.includes(`<h1 id="viewer-title" data-file-path="${filePath}">${filePath}</h1>`)).toBe(true);
    expect(page).toMatch(/main\s*\{[^}]*padding:\s*0[;}]/u);
    expect(page).toMatch(/scroll-margin-top:\s*var\(--viewer-header-offset\)/u);
    expect(page).toMatch(/--preview-code-font:\s*Consolas,\s*"Cascadia Mono",\s*"Roboto Mono"/u);
    expect(page).toMatch(/--preview-code-size:\s*14px/u);
    expect(page).toMatch(/font-variant-numeric:\s*tabular-nums/u);
    expect(page).toMatch(/font-family:\s*var\(--preview-code-font\)/u);
    expect((pageResponse.headers.get("content-security-policy") ?? "").includes("font-src 'self'")).toBe(true);
    const fontPath = /src:\s*url\(["']?([^"')]+\.woff2)["']?\)/u.exec(page)?.[1];
    expect(fontPath).toMatch(/roboto-mono-latin[^/]*\.woff2$/u);
    const fontResponse = await fetch(new URL(fontPath!, new URL("/assets/viewer.css", fileUrl)));
    expect(fontResponse.headers.get("content-type")).toBe("font/woff2");
    expect(Buffer.from(await fontResponse.arrayBuffer()).subarray(0, 4).toString()).toBe("wOF2");
    expect(page).toMatch(/font-variant-ligatures:\s*none/u);
    expect(page.includes(".line.is-target-line")).toBe(true);
    expect(page.includes("id=\"L2\"")).toBe(true);
    expect(page.includes('<span class="hljs-keyword">const</span>')).toBe(true);
    expect(page.includes("&lt;safe&gt;")).toBe(true);
    expect(page).not.toContain("const value = '<safe>'");

    const rawLink = /href="([^"]+)">打开原始文件/u.exec(page)?.[1]?.replaceAll("&amp;", "&");
    expect(rawLink).toBeDefined();
    expect(rawLink).toContain(`?path=${encodeURIComponent(filePath.replaceAll("\\", "/"))
      .replaceAll("%3A", ":")
      .replaceAll("%2F", "/")}&raw=1`);
    const rawResponse = await fetch(rawLink!);
    expect(rawResponse.status).toBe(200);
    expect(await rawResponse.text()).toBe("const value = '<safe>';\nconsole.log(value);\n");
  });

  test("keeps multiline syntax spans valid across anchored lines", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "multiline.ts");
    fs.writeFileSync(filePath, "/* first line\nsecond line */\nconst ready = true;\n", "utf8");
    const server = await startServer(directory);

    const page = await (await fetch(server.createFileUrl(filePath)!)).text();
    expect(page).toMatch(/id="L1"[^]*<span class="hljs-comment">\/\* first line<\/span><\/span>/u);
    expect(page).toMatch(/id="L2"[^]*<span class="hljs-comment">second line \*\/<\/span><\/span>/u);
    expect(page.includes('<code class="language-typescript">')).toBe(true);
  });

  test("loads adjacent Markdown preview and source segments through the signed viewer URL", async () => {
    const directory = createTemporaryDirectory(), file = path.join(directory, "agent.md");
    fs.writeFileSync(file, "# Log\n\n".repeat(800) + "# End");
    const server = await startServer(directory);
    const url = new URL(server.createFileUrl(file)!);
    url.searchParams.set("line","1601");
    for (const view of ["rendered","code"]) {
      url.searchParams.set("segment",view);
      const panel = await (await fetch(url)).json();
      expect(panel.view).toBe(view);
      expect(panel.document.page.end).toBe(1601);
      expect(panel.document.text).toContain("# End");
      expect(panel.document.page.start).toBeGreaterThan(1);
    }
    url.searchParams.set("path",path.join(directory,"other.md"));
    expect((await fetch(url)).status).toBe(403);
  });

  test("renders Markdown by default and keeps a code view with line anchors", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "README.md");
    fs.writeFileSync(filePath, [
      "# Agent Bot",
      "",
      "Use **Markdown** safely.",
      "",
      "```ts",
      "const ready = true;",
      "```",
      "",
      "<script>alert('unsafe')</script>",
      "",
    ].join("\n"), "utf8");
    const server = await startServer(directory);

    const fileUrl = server.createFileUrl(filePath)!;
    const page = await (await fetch(fileUrl)).text();
    expect(parseHTML(page).document.body.dataset.viewMode).toBe('rendered');
    expect(page.includes('id="viewer-view-switch"')).toBe(true);
    expect(page.includes('data-view-mode-button="rendered">预览</button>')).toBe(true);
    expect(page.includes('data-view-mode-button="code">代码</button>')).toBe(true);
    expect(parseHTML(page).document.querySelector('article.markdown-body h1')?.textContent).toBe('Agent Bot');
    expect(page.includes("Use <strong>Markdown</strong> safely.")).toBe(true);
    expect(page.includes('<pre class="markdown-code-block hljs"><code class="language-ts">')).toBe(true);
    expect(page.includes('&lt;script&gt;alert(\'unsafe\')&lt;/script&gt;')).toBe(true);
    expect(page).not.toContain("<script>alert('unsafe')</script>");
    expect(parseHTML(page).document.querySelector('[data-view-panel="code"] > pre.code.hljs')).not.toBeNull();
    expect(page.includes('id="L1"')).toBe(true);

    const script = fs.readFileSync(new URL("../../web/viewer.js", import.meta.url), "utf8");
    expect(script.includes('document.body.dataset.viewMode === "code" ? "code" : "rendered"')).toBe(true);
    expect(script.includes('button.addEventListener("click"')).toBe(true);
    expect(script.includes('document.body.dataset.viewMode = mode === "code" ? "code" : "rendered"')).toBe(true);
    expect(script.includes('if (/^#L\\d+$/u.test(window.location.hash)) document.body.dataset.viewMode = "code"')).toBe(true);
    expect(script.includes('viewSwitch.hidden = !update.viewMode')).toBe(true);
  });

  test.each([".html", ".htm", ".HTML"])("previews %s in a sandbox while retaining source and raw downloads", async (extension) => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, `report & notes${extension}`);
    const source = '<!doctype html>\n<style>body { color: green; }</style>\n<h1>Report</h1>\n<script>document.body.dataset.ready = "yes";</script>';
    fs.writeFileSync(filePath, source, "utf8");
    const server = await startServer(directory);
    const response = await fetch(server.createFileUrl(filePath, ":3")!);
    const page = await response.text();
    expect(parseHTML(page).document.body.dataset.viewMode).toBe('rendered');
    expect(page.includes('id="viewer-view-switch"')).toBe(true);
    expect(page.includes('data-view-mode-button="code">代码</button>')).toBe(true);
    expect(page.includes('sandbox="allow-scripts" referrerpolicy="no-referrer"')).toBe(true);
    expect(page).not.toContain("allow-same-origin");
    expect(page).not.toContain('<script>document.body.dataset.ready = "yes";</script>');
    expect(parseHTML(page).document.querySelector('[data-view-panel="code"] > pre.code.hljs')).not.toBeNull();
    expect(page.includes('id="L3"')).toBe(true);
    expect(response.headers.get("content-security-policy")).toContain("frame-src 'self'");
    expect(response.headers.get("content-security-policy")).toContain("script-src 'self'");

    const renderUrl = htmlFrameUrl(page);
    expect(new URL(renderUrl).searchParams.get("render")).toBe("html");
    const rendered = await fetch(renderUrl);
    expect(rendered.status).toBe(200);
    expect(await rendered.text()).toBe(source);
    expect(rendered.headers.get("content-type")).toBe("text/html; charset=utf-8");
    const policy = rendered.headers.get("content-security-policy");
    expect(policy).toContain("sandbox allow-scripts;");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'unsafe-inline'");
    expect(policy).toContain("form-action 'none'");
    expect(policy).not.toContain("allow-same-origin");
    const head = await fetch(renderUrl, { method: "HEAD" });
    expect(head.headers.get("content-security-policy")).toBe(policy);
    expect(head.headers.get("content-length")).toBe(String(Buffer.byteLength(source)));
    expect(await head.text()).toBe("");

    const rawUrl = new URL(renderUrl);
    rawUrl.searchParams.delete("render");
    rawUrl.searchParams.set("raw", "1");
    rawUrl.searchParams.set("download", "1");
    const raw = await fetch(rawUrl);
    expect(await raw.text()).toBe(source);
    expect(raw.headers.get("content-disposition")).toContain("attachment;");
    expect(raw.headers.get("content-security-policy")).not.toContain("script-src 'unsafe-inline'");

    const tampered = new URL(renderUrl);
    tampered.searchParams.set("path", path.join(directory, "secret.html"));
    expect((await fetch(tampered)).status).toBe(403);
  });

  test("keeps full HTML rendering separate from the truncated source preview", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "large.html");
    const source = `<!doctype html><body>${" ".repeat(2 * 1024 * 1024)}<p>Full document tail</p></body>`;
    fs.writeFileSync(filePath, source, "utf8");
    const server = await startServer(directory);
    const page = await (await fetch(server.createFileUrl(filePath)!)).text();
    expect(parseHTML(page).document.querySelector('[data-view-panel="code"] .workspace-notice')).not.toBeNull();
    expect(page).not.toContain("Full document tail");
    expect(await (await fetch(htmlFrameUrl(page))).text()).toBe(source);
  });

  test("preserves the encoding of HTML documents", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "encoded.html");
    const source = Buffer.from('\ufeff<!doctype html><h1>中文报告</h1>', "utf16le");
    fs.writeFileSync(filePath, source);
    const server = await startServer(directory);
    const page = await (await fetch(server.createFileUrl(filePath)!)).text();
    expect(page.includes("中文报告")).toBe(true);
    const rendered = await fetch(htmlFrameUrl(page));
    expect(rendered.headers.get("content-type")).toBe("text/html; charset=utf-16le");
    expect(Buffer.from(await rendered.arrayBuffer())).toEqual(source);
  });

  test.each([
    ["report.txt", Buffer.from("<h1>Not HTML</h1>")],
    ["binary.html", Buffer.from([0, 1, 2, 3, 4, 5])],
  ])("does not enable HTML rendering for %s", async (fileName, source) => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, fileName);
    fs.writeFileSync(filePath, source);
    const server = await startServer(directory);
    const url = new URL(server.createFileUrl(filePath)!);
    expect(await (await fetch(url)).text()).not.toContain('<iframe class="html-preview"');
    url.searchParams.set("render", "html");
    const response = await fetch(url);
    expect(response.status).toBe(400);
    expect(response.headers.get("content-security-policy")).not.toContain("script-src 'unsafe-inline'");
  });

  test("streams updated HTML frame URLs and source without leaving preview mode", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "live.html");
    fs.writeFileSync(filePath, "<h1>First</h1>", "utf8");
    const server = await startServer(directory);
    const page = await (await fetch(server.createFileUrl(filePath)!)).text();
    const eventsUrl = /data-events-url="([^"]+)"/u.exec(page)![1]!.replaceAll("&amp;", "&");
    const controller = new AbortController();
    try {
      const events = createServerSentEventReader(await fetch(eventsUrl, { signal: controller.signal }));
      const initial = JSON.parse(await events.next("update"));
      expect(initial.viewMode).toBe("html");
      expect(htmlFrameUrl(initial.content)).toBe(htmlFrameUrl(page));
      fs.writeFileSync(filePath, "<h1>Updated report</h1>", "utf8");
      const update = JSON.parse(await events.next("update"));
      expect(update.viewMode).toBe("html");
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes('data-view-panel="code"')).toBe(true);
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes("Updated report")).toBe(true);
      expect(htmlFrameUrl(update.content)).not.toBe(htmlFrameUrl(initial.content));
      expect(await (await fetch(htmlFrameUrl(update.content))).text()).toBe("<h1>Updated report</h1>");
    } finally {
      controller.abort();
    }
  }, 10_000);

  test("wraps Markdown tables in scroll regions without squeezing cells or changing alignment", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "progress.md");
    fs.writeFileSync(filePath, [
      "| Case | Batch/backend | N | Completed/timeout | Mean/median | Calls | Input/output Token | Uncached |",
      "|---|---|---:|---:|---:|---:|---:|---:|",
      "| B05 | previous-online/aha | 4 | 4/0 | 370.1/379.8 | 32.8 | 2,115,023/18,382 | 67,041 |",
      "",
      "| Details | Status |",
      "|---|:---:|",
      "| **Ready** `<safe>` | [Trace](https://example.com/trace) |",
      "",
    ].join("\n"), "utf8");
    const server = await startServer(directory);

    const page = await (await fetch(server.createFileUrl(filePath)!)).text();
    expect(page.match(/class="markdown-table-scroll"/gu)).toHaveLength(2);
    expect(page.match(/<\/table><\/div>/gu)).toHaveLength(2);
    expect(parseHTML(page).document.querySelector('[role="region"][aria-label="Markdown 表格"] table')).not.toBeNull();
    expect(page.includes('<td style="text-align:right">2,115,023/18,382</td>')).toBe(true);
    expect(parseHTML(page).document.querySelector('td[style="text-align:center"] a')?.getAttribute('href')).toBe('https://example.com/trace');
    expect(page.includes("<strong>Ready</strong> <code>&lt;safe&gt;</code>")).toBe(true);
    expect(page).toMatch(/\.markdown-table-scroll\s*\{[^}]*overflow-x:\s*auto/u);
    expect(page).toMatch(/border-collapse:\s*collapse/u);
    expect(page).not.toContain("table { display: block; max-width: 100%");
  });

  test("streams scrollable Markdown tables with independent horizontal position restoration", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "live.md");
    fs.writeFileSync(filePath, "| Case | Result |\n|---|---|\n| B05 | running |\n", "utf8");
    const server = await startServer(directory);
    const fileUrl = server.createFileUrl(filePath)!;
    const page = await (await fetch(fileUrl)).text();
    const eventsLink = /data-events-url="([^"]+)"/u.exec(page)![1]!.replaceAll("&amp;", "&");
    const script = fs.readFileSync(new URL("../../web/viewer.js", import.meta.url), "utf8");
    expect(script.includes('Array.from(content.querySelectorAll(".markdown-table-scroll, .csv-table-scroll")')).toBe(true);
    expect(script.includes("table.scrollLeft = tablePositions[index]?.left ?? 0")).toBe(true);
    expect(script.includes("table.scrollTop = tablePositions[index]?.top ?? 0")).toBe(true);
    expect(script.includes("restoreScroll(top, left, atBottom, codeScrollLeft, tablePositions)")).toBe(true);

    const controller = new AbortController();
    try {
      const events = createServerSentEventReader(await fetch(eventsLink, { signal: controller.signal }));
      const initial = JSON.parse(await events.next("update"));
      expect(initial.viewMode).toBe("markdown");
      expect(initial.content).toContain('class="markdown-table-scroll"');
      expect(initial.content).toContain("<td>running</td>");
      fs.appendFileSync(filePath, "| B08 | completed |\n", "utf8");
      const update = JSON.parse(await events.next("update"));
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes('class="markdown-table-scroll"')).toBe(true);
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes("<td>completed</td>")).toBe(true);
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes('<section data-view-panel="code">')).toBe(true);
    } finally {
      controller.abort();
    }
  }, 10_000);

  test("opens relative, absolute, file-URL, reference-style, and directory links from rendered Markdown", async () => {
    const directory = createTemporaryDirectory();
    const docs = path.join(directory, "docs");
    const nested = path.join(docs, "nested");
    fs.mkdirSync(nested, { recursive: true });
    const child = path.join(nested, "报告 (final).md");
    const outside = path.join(directory, "outside.txt");
    fs.writeFileSync(child, "# Child report\n", "utf8");
    fs.writeFileSync(outside, "first\nsecond\nthird\n", "utf8");
    const filePath = path.join(docs, "index.md");
    const childRelative = "nested/" + encodeURIComponent(path.basename(child));
    const source = [
      `[**Child**](${childRelative} "Report title")`,
      "[Parent](../outside.txt:2:4)",
      `[Absolute](<${outside.replaceAll("\\", "/")}>)`,
      `[File URL](${pathToFileURL(outside).href}#L3-L4)`,
      "[Directory](nested/)",
      "[Reference][report]",
      "",
      `[report]: ${childRelative}`,
      "",
      `\`[Example](${childRelative})\``,
      "```markdown",
      `[Sample](${childRelative})`,
      "```",
    ].join("\n");
    fs.writeFileSync(filePath, source, "utf8");
    const server = await startServer(path.join(directory, "state"));
    const page = await (await fetch(server.createFileUrl(filePath)!)).text();
    const anchors = [...parseHTML(page).document.querySelectorAll('article.markdown-body a')];
    const link = (label: string) => anchors.find(anchor => anchor.textContent === label)!;
    for (const [label, target, suffix] of [["Child", child, undefined], ["Reference", child, undefined], ["Parent", outside, ":2"],
      ["Absolute", outside, undefined], ["File URL", outside, ":3"], ["Directory", nested, undefined]] as const) {
      expect(link(label).getAttribute('href')).toBe(server.createFileUrl(target, suffix));
    }
    expect(link('Child').getAttribute('title')).toBe('Report title');
    const childPage = await (await fetch(server.createFileUrl(child)!)).text();
    expect(parseHTML(childPage).document.querySelector("article h1")?.textContent).toBe("Child report");
    expect(await (await fetch(server.createFileUrl(nested)!)).text()).toContain(path.basename(child));
    const original = new URL(server.createFileUrl(filePath)!);
    original.searchParams.set("raw", "1");
    expect(await (await fetch(original)).text()).toBe(source);
  });

  test("loads local Markdown images from signed raw URLs and handles missing linked files", async () => {
    const directory = createTemporaryDirectory();
    const imagePath = path.join(directory, "sample.png");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
    fs.writeFileSync(imagePath, png);
    const filePath = path.join(directory, "index.md");
    fs.writeFileSync(filePath, "![Sample](sample.png)\n[Missing](missing.md)\n", "utf8");
    const server = await startServer(path.join(directory, "state"));
    const page = await (await fetch(server.createFileUrl(filePath)!)).text();
    const imageLink = parseHTML(page).document.querySelector('img[alt="Sample"]')!.getAttribute('src')!;
    const raw = await fetch(imageLink);
    expect(raw.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await raw.arrayBuffer())).toEqual(png);
    const missingLink = [...parseHTML(page).document.querySelectorAll('a')].find(link => link.textContent === 'Missing')!.getAttribute('href')!;
    const missing = await fetch(missingLink);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toContain("文件不存在");
    const tampered = new URL(missingLink);
    tampered.searchParams.set("path", filePath);
    expect((await fetch(tampered)).status).toBe(403);
  });

  test("converts Markdown links on live updates using each document's directory", async () => {
    const directory = createTemporaryDirectory();
    const child = path.join(directory, "child.txt");
    fs.writeFileSync(child, "child\n", "utf8");
    const filePath = path.join(directory, "index.md");
    fs.writeFileSync(filePath, "# Live\n", "utf8");
    const server = await startServer(path.join(directory, "state"));
    const fileUrl = server.createFileUrl(filePath)!;
    const page = await (await fetch(fileUrl)).text();
    const eventsUrl = /data-events-url="([^"]+)"/u.exec(page)![1]!.replaceAll("&amp;", "&");
    const controller = new AbortController();
    try {
      const events = createServerSentEventReader(await fetch(eventsUrl, { signal: controller.signal }));
      expect(JSON.parse(await events.next("update")).content).toContain("Live");
      fs.appendFileSync(filePath, "\n[Child](child.txt#L1)\n", "utf8");
      const update = JSON.parse(await events.next("update"));
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes(`<a href="${server.createFileUrl(child, ":1")!.replaceAll("&", "&amp;")}">Child</a>`)).toBe(true);
    } finally {
      controller.abort();
    }
  }, 10_000);

  test("resumes live file updates after deletion and recreation", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "live.md");
    fs.writeFileSync(filePath, "# Original\n", "utf8");
    const server = await startServer(path.join(directory, "state"));
    const page = await (await fetch(server.createFileUrl(filePath)!)).text();
    const eventsUrl = /data-events-url="([^"]+)"/u.exec(page)![1]!.replaceAll("&amp;", "&");
    const controller = new AbortController();
    try {
      const events = createServerSentEventReader(await fetch(eventsUrl, { signal: controller.signal }));
      expect(JSON.parse(await events.next("update")).content).toContain("Original");
      fs.unlinkSync(filePath);
      expect(JSON.parse(await events.next("unavailable")).message).toBeTypeOf("string");
      fs.writeFileSync(filePath, "# Restored\n", "utf8");
      expect(JSON.parse(await events.next("update")).content).toContain("Restored");
    } finally {
      controller.abort();
    }
  }, 10_000);

  test("keeps absolute paths readable while escaping query delimiters", async () => {
    const directory = createTemporaryDirectory();
    const nestedDirectory = path.join(directory, "folder & notes");
    fs.mkdirSync(nestedDirectory);
    const filePath = path.join(nestedDirectory, "example file.txt");
    fs.writeFileSync(filePath, "readable path\n", "utf8");
    const server = await startServer(directory);

    const fileUrl = new URL(server.createFileUrl(filePath)!);
    const readablePath = filePath.replaceAll("\\", "/");
    const encodedPath = encodeURIComponent(readablePath)
      .replaceAll("%3A", ":")
      .replaceAll("%2F", "/");
    expect(fileUrl.search).toBe(`?path=${encodedPath}`);
    expect(fileUrl.search).not.toContain("%5C");
    expect(fileUrl.searchParams.get("path")).toBe(readablePath);
    expect((await fetch(fileUrl)).status).toBe(200);
  });

  test("detects text from content instead of the file extension", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "extensionless-data.bin");
    fs.writeFileSync(filePath, "human-readable content\nsecond line\n", "utf8");
    const server = await startServer(directory);

    const pageResponse = await fetch(server.createFileUrl(filePath)!);
    const page = await pageResponse.text();
    expect(pageResponse.status).toBe(200);
    expect(page.includes("human-readable content")).toBe(true);
    expect(page.includes("id=\"L2\"")).toBe(true);
    expect(page).not.toContain("该文件是二进制格式");
  });

  test("renders JSON Lines files as text", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "events.jsonl");
    fs.writeFileSync(filePath, '{"event":"started"}\n{"event":"completed"}\n', "utf8");
    const server = await startServer(directory);

    const page = await (await fetch(server.createFileUrl(filePath)!)).text();
    expect(parseHTML(page).document.querySelector(".hljs-attr")?.textContent).toBe('"event"');
    expect(parseHTML(page).document.querySelector(".hljs-string")?.textContent).toBe('"started"');
    expect(page).not.toContain("该文件是二进制格式");
  });

  test("streams file updates over SSE and restores the viewer scroll position", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "live.log");
    fs.writeFileSync(filePath, "first line\n", "utf8");
    const server = await startServer(directory);
    const fileUrl = server.createFileUrl(filePath)!;

    const pageResponse = await fetch(fileUrl);
    const page = await pageResponse.text();
    expect((pageResponse.headers.get("content-security-policy") ?? "").includes("connect-src 'self'")).toBe(true);
    const eventsLink = /data-events-url="([^"]+)"/u.exec(page)?.[1]?.replaceAll("&amp;", "&");
    const scriptPath = parseHTML(page).document.querySelector("script[src]")?.getAttribute("src");
    expect(eventsLink).toBeDefined();
    expect(scriptPath).toBe("/assets/viewer.js");
    expect((await fetch(new URL(scriptPath!, fileUrl))).ok).toBe(true);
    const script = fs.readFileSync(new URL("../../web/viewer.js", import.meta.url), "utf8");
    expect(script.includes("const top = window.scrollY")).toBe(true);
    expect(script.includes("window.scrollTo(left, atBottom ? maxTop : Math.min(top, maxTop))")).toBe(true);
    expect(script.includes("code.scrollLeft = codeScrollLeft")).toBe(true);
    expect(script.includes("header.getBoundingClientRect().height")).toBe(true);
    expect(script.includes('target?.classList.add("is-target-line")')).toBe(true);
    expect(script.includes('title.textContent = lineNumber ? filePath + ":" + lineNumber : filePath')).toBe(true);
    expect(script.includes('title.addEventListener("pointerdown"')).toBe(true);
    expect(script.includes("range.selectNodeContents(title)")).toBe(true);
    expect(script.includes("highlightHashTarget();")).toBe(true);
    expect(script.includes('scrollIntoView({ block: "start" })')).toBe(true);

    const controller = new AbortController();
    try {
      const eventResponse = await fetch(eventsLink!, { signal: controller.signal });
      expect(eventResponse.status).toBe(200);
      expect(eventResponse.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
      const events = createServerSentEventReader(eventResponse);
      const initial = await events.next("update");
      expect(JSON.parse(initial).content).toContain("first line");

      fs.appendFileSync(filePath, "second line\n", "utf8");
      const update = await events.next("update");
      expect(JSON.parse(update).content).toContain("second line");
    } finally {
      controller.abort();
    }
  }, 10_000);

  test("does not decode binary content as text even when the extension looks textual", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "not-really-text.txt");
    fs.writeFileSync(filePath, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x0d, 0x0a, 0x1a, 0x0a]));
    const server = await startServer(directory);

    const pageResponse = await fetch(server.createFileUrl(filePath)!);
    const page = await pageResponse.text();
    expect(pageResponse.status).toBe(200);
    expect(page.includes("该文件是二进制格式")).toBe(true);
    expect(page.includes('class="file-download"')).toBe(true);
    expect(page).not.toContain("class=\"code\"");

    const rawLink = /href="([^"]+)">打开原始文件/u.exec(page)?.[1]?.replaceAll("&amp;", "&");
    const rawResponse = await fetch(rawLink!);
    expect(rawResponse.headers.get("content-type")).toBe("application/octet-stream");
  });

  test("detects and decodes UTF-16 text from its byte-order mark", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "utf16.data");
    fs.writeFileSync(filePath, Buffer.concat([
      Buffer.from([0xff, 0xfe]),
      Buffer.from("Agent Bot 文本\n", "utf16le"),
    ]));
    const server = await startServer(directory);

    const page = await (await fetch(server.createFileUrl(filePath)!)).text();
    expect(page.includes("Agent Bot 文本")).toBe(true);
    expect(page).not.toContain("该文件是二进制格式");
  });

  test("lists signed directory contents and opens nested paths", async () => {
    const directory = createTemporaryDirectory();
    const childDirectory = path.join(directory, "child");
    fs.mkdirSync(childDirectory);
    fs.writeFileSync(path.join(directory, "notes.data"), "directory text\n", "utf8");
    fs.writeFileSync(path.join(childDirectory, "nested.txt"), "nested content\n", "utf8");
    const server = await startServer(path.join(directory, ".viewer-state"));

    const directoryUrl = server.createFileUrl(directory);
    expect(directoryUrl).toBeDefined();
    const pageResponse = await fetch(directoryUrl!);
    const page = await pageResponse.text();
    expect(pageResponse.status).toBe(200);
    expect(page.includes("📁 child")).toBe(true);
    expect(page.includes("📄 notes.data")).toBe(true);
    expect(page).not.toContain("打开原始文件");
    expect(page).not.toContain(">..</");

    const childLink = /<a class="directory-entry" href="([^"]+)"><span class="entry-name">📁 child<\/span>/u
      .exec(page)?.[1]?.replaceAll("&amp;", "&");
    expect(childLink).toBeDefined();
    const childPage = await (await fetch(childLink!)).text();
    expect(childPage).toContain("nested.txt");
  });

  test("rejects modified short tokens and files that no longer exist", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "notes.md");
    fs.writeFileSync(filePath, "# Notes\n", "utf8");
    const server = await startServer(directory);
    const fileUrl = new URL(server.createFileUrl(filePath)!);

    fileUrl.pathname = `/preview/${"0".repeat(16)}`;
    expect((await fetch(fileUrl)).status).toBe(403);

    const validUrl = server.createFileUrl(filePath)!;
    const modifiedPathUrl = new URL(validUrl);
    modifiedPathUrl.searchParams.set("path", path.join(directory, "other.md"));
    expect((await fetch(modifiedPathUrl)).status).toBe(403);

    fs.rmSync(filePath);
    expect((await fetch(validUrl)).status).toBe(404);
  });

  test("keeps legacy signed links readable", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "legacy.txt");
    fs.writeFileSync(filePath, "legacy content\n", "utf8");
    const server = await startServer(directory);
    const address = await server.start();
    const legacyToken = Buffer.from(filePath, "utf8").toString("base64url");
    const secret = Buffer.from(fs.readFileSync(path.join(directory, "secret"), "utf8").trim(), "hex");
    const signature = createHmac("sha256", secret).update(legacyToken).digest("hex");
    const legacyUrl = `${address.publicBaseUrl}/view/${legacyToken}?sig=${signature}`;

    const response = await fetch(legacyUrl);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("legacy content");
  });

  test("persists an automatically selected port for the Profile", async () => {
    const directory = createTemporaryDirectory();
    const filePath = path.join(directory, "persistent-link.txt");
    fs.writeFileSync(filePath, "persistent link\n", "utf8");
    const first = await startServer(directory);
    const firstAddress = await first.start();
    const persistentUrl = first.createFileUrl(filePath)!;
    await first.close();
    servers.splice(servers.indexOf(first), 1);

    const second = await startServer(directory);
    const secondAddress = await second.start();
    expect(secondAddress.port).toBe(firstAddress.port);
    expect((await fetch(persistentUrl)).status).toBe(200);
    expect(fs.readFileSync(path.join(directory, "port"), "utf8").trim()).toBe(String(firstAddress.port));
  });

  test.each([6000, 6679])("replaces a persisted browser-blocked port and rejects explicit port %i", async port => {
    const directory = createTemporaryDirectory();
    fs.writeFileSync(path.join(directory, "port"), String(port) + "\n");
    const file = path.join(directory, "hello.txt"); fs.writeFileSync(file, "browser reachable");
    const server = await startServer(directory);
    const address = await server.start();
    expect(isBrowserPortAllowed(address.port)).toBe(true);
    expect(address.port).not.toBe(port);
    expect((await fetch(server.createFileUrl(file)!)).status).toBe(200);
    expect(fs.readFileSync(path.join(directory, "port"), "utf8").trim()).toBe(String(address.port));
    await expect(new LocalFileViewerServer({ host: "127.0.0.1", port, stateDirectory: directory }).start()).rejects.toThrow("blocked by web browsers");
  });

  test("loads an external Turn with no local snapshot only on signed page GET and renders retryable failures safely", async () => {
    const directory = createTemporaryDirectory();
    const load = vi.fn(async (id: string) => id === "external" ? createTurnViewState("source", id, 1) : undefined);
    const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: directory,
      getTurnSnapshot: () => undefined, loadTurnSnapshot: load });
    await server.start(); servers.push(server);
    const url = new URL(server.createTurnPreviewUrl("external")!);
    await fetch(url, { method: "HEAD" });
    const detail = new URL(url); detail.searchParams.set("detail", "tool:cmd");
    expect((await fetch(detail)).status).toBe(404);
    const events = new URL(url); events.searchParams.set("events", "1");
    expect((await fetch(events)).status).toBe(404);
    const forged = new URL(url); forged.searchParams.set("turn", "forged");
    expect((await fetch(forged)).status).toBe(403);
    expect(load).not.toHaveBeenCalled();
    load.mockRejectedValueOnce(new Error("RPC <script>failed</script>"));
    const failed = await fetch(url);
    expect(failed.status).toBe(502);
    const html = await failed.text();
    expect(html).toContain("刷新页面重试");
    expect(html).toContain("RPC &lt;script&gt;failed&lt;/script&gt;");
    expect(html).not.toContain("<script>failed</script>");
    expect((await fetch(url)).status).toBe(200);
    expect((await fetch(server.createTurnPreviewUrl("unknown")!)).status).toBe(404);
  });

  test("hydrates authenticated history pages and reports retryable failures without loading for HEAD or detail requests", async () => {
    const directory = createTemporaryDirectory();
    const snapshot: TurnViewState = { sessionId: "s", turnId: "historical", status: "completed", startedAt: 1,
      historyDetail: "summary", assistantText: "", activities: [], plan: [], completedTools: [], failedTools: [], fileSummary: [] };
    const load = vi.fn(async () => ({ ...snapshot, historyDetail: "full" as const, finalResponse: "Restored answer" }));
    const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: directory,
      getTurnSnapshot: (id) => id === snapshot.turnId ? snapshot : undefined, loadTurnSnapshot: load });
    await server.start();
    servers.push(server);
    const url = new URL(server.createTurnPreviewUrl(snapshot.turnId)!);
    const forged = new URL(url);
    forged.searchParams.set("turn", "other");
    expect((await fetch(forged)).status).toBe(403);
    await fetch(url, { method: "HEAD" });
    const detail = new URL(url);
    detail.searchParams.set("detail", "tool:missing");
    await fetch(detail);
    expect(load).not.toHaveBeenCalled();
    load.mockRejectedValueOnce(new Error("RPC <script>failed</script>"));
    const failed = await fetch(url, { headers: { "accept-language": "zh-CN" } });
    expect(failed.status).toBe(200);
    const html = await failed.text();
    expect(html).toContain("历史执行详情读取失败");
    expect(html).toContain("RPC &lt;script&gt;failed&lt;/script&gt;");
    expect(html).toContain('class="status completed"');
    expect(await (await fetch(url)).text()).toContain("Restored answer");
    expect(load).toHaveBeenCalledTimes(2);
  });

  test("serves only requested deferred details under the original Turn signature", async () => {
    const directory = createTemporaryDirectory();
    const imagePath = path.join(directory, "lazy.png");
    fs.writeFileSync(imagePath, "image placeholder");
    let snapshot: TurnViewState = {
      sessionId: "session", turnId: "lazy-turn", startedAt: 1_000, completedAt: 2_000, status: "completed",
      reasoningItems: [{ itemId: "r1", summary: ["Private summary"], content: ["Private reasoning body"] }],
      prompt: "Completed task", assistantText: "", plan: [], completedTools: [], failedTools: [], fileSummary: [],
      activities: [{ kind: "tool", id: "first", tool: { id: "first", kind: "image", title: "Image", status: "completed", imagePath, output: "First private log" } },
        { kind: "tool", id: "second", tool: { id: "second", kind: "command", title: "Command", status: "completed", output: "Other private log" } }],
    };
    const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: directory, getTurnSnapshot: (id) => id === snapshot.turnId ? snapshot : undefined });
    servers.push(server);
    await server.start();
    const url = new URL(server.createTurnPreviewUrl(snapshot.turnId)!);
    const page = await (await fetch(url)).text();
    expect(page.includes('data-terminal="true"')).toBe(true);
    expect(page).not.toContain("First private log");
    expect(page).not.toContain("Other private log");
    expect(page).not.toContain("Private summary");
    expect(page).not.toContain("Private reasoning body");
    expect(page).not.toContain("lazy.png");
    url.searchParams.set("detail", "tool:first");
    const response = await fetch(url);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const detail = await response.json() as { key: string; revision: string; content: string };
    expect(detail.key).toBe("tool:first");
    expect(detail.content).toContain("First private log");
    expect(detail.content).not.toContain("Other private log");
    expect(detail.content).toContain("lazy.png");
    const head = await fetch(url, { method: "HEAD" });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe("");
    snapshot = { ...snapshot, fullToolOutputs: { first: "Updated private log" } };
    const changed = await (await fetch(url)).json() as typeof detail;
    expect(changed.content).toContain("Updated private log");
    expect(changed.revision).not.toBe(detail.revision);
    url.searchParams.set("detail", "reasoning:r1");
    const reasoningResponse = await fetch(url);
    expect(reasoningResponse.headers.get("cache-control")).toBe("no-store");
    const reasoningDetail = await reasoningResponse.json() as typeof detail;
    expect(reasoningDetail.key).toBe("reasoning:r1");
    expect(reasoningDetail.content).toContain("Private summary");
    expect(reasoningDetail.content).toContain("Private reasoning body");
    expect(reasoningDetail.content).not.toContain("Other private log");
    url.searchParams.set("detail", "reasoning:unknown");
    expect((await fetch(url)).status).toBe(404);
    url.searchParams.set("detail", "tool:unknown");
    expect((await fetch(url)).status).toBe(404);
    url.searchParams.set("detail", "files");
    expect((await fetch(url)).status).toBe(404);
    url.searchParams.set("detail", "reasoning:r1");
    url.searchParams.set("turn", "different-turn");
    expect((await fetch(url)).status).toBe(403);
  });

  test("serves signed live Turn previews from persisted presentation snapshots", async () => {
    const directory = createTemporaryDirectory();
    const changedFile = "changed & reviewed.ts";
    fs.writeFileSync(path.join(directory, changedFile), "export const previewChange = 1;\n");
    const imagePath = path.join(directory, "auth image.png");
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
    fs.writeFileSync(imagePath, png);
    let snapshot: TurnViewState = {
      sessionId: "session_1",
      turnId: "turn_1",
      projectCwd: directory,
      prompt: "检查 <preview> & SSE\n![Prompt](auth%20image.png)",
      totalTokens: 8,
      totalTokensIncludingCache: 3_563,
      latestContextTokens: 3_563,
      cachedInputTokens: 3_555,
      modelProvider: "azure",
      status: "running",
      startedAt: Date.now() - 2_000,
      assistantText: "",
      plan: [{ text: "读取代码", status: "in_progress" }],
      activities: [{ kind: "assistant", id: "commentary:1", text: "正在检查入口。" }],
      totalToolCount: 0,
      completedTools: [],
      failedTools: [],
      fileSummary: [{ path: changedFile, additions: 1 }],
    };
    const server = new LocalFileViewerServer({
      host: "127.0.0.1",
      port: 0,
      stateDirectory: directory,
      getTurnSnapshot: (turnId) => turnId === snapshot.turnId ? snapshot : undefined,
      turnPreviewPollIntervalMs: 20,
    });
    servers.push(server);
    await server.start();

    const previewUrl = server.createTurnPreviewUrl("turn_1");
    expect(previewUrl).toBeDefined();
    const pageResponse = await fetch(previewUrl!, { headers: { "Accept-Language": "zh-CN" } });
    const page = await pageResponse.text();
    expect(pageResponse.status).toBe(200);
    expect(page.includes("检查 &lt;preview&gt; &amp; SSE")).toBe(true);
    expect(page.includes("正在检查入口。")).toBe(true);
    expect(page.includes("实时更新")).toBe(true);
    expect(page.includes('title="总计: 3,563 tokens"')).toBe(true);
    expect(page.includes('title="上下文: 3,563 tokens">上下文 3.6K tokens</span>')).toBe(true);
    expect(page).not.toContain("缓存命中");
    expect(page.includes('title="Provider">azure</span>')).toBe(true);
    expect(page).not.toContain("检查 <preview> & SSE");
    expect(page).not.toContain('class="file-link"');
    const filesDetailUrl = new URL(previewUrl!);
    filesDetailUrl.searchParams.set("detail", "files");
    const filesDetail = await (await fetch(filesDetailUrl)).json() as { content: string };
    const fileUrl = /class="file-link" href="([^"]+)"/u.exec(filesDetail.content)?.[1]?.replaceAll("&amp;", "&");
    expect(fileUrl).toBe(server.createFileUrl(path.join(directory, changedFile), undefined, { diff: true }));
    const fileResponse = await fetch(fileUrl!);
    expect(fileResponse.status).toBe(200);
    expect(await fileResponse.text()).toContain("previewChange");
    const imageUrl = /<img src="([^"]+)" alt="Prompt"/u.exec(page)?.[1]?.replaceAll("&amp;", "&");
    expect(imageUrl).toBeDefined();
    const imageResponse = await fetch(imageUrl!);
    expect(imageResponse.status).toBe(200);
    expect(imageResponse.headers.get("content-type")).toBe("image/png");
    expect(Buffer.from(await imageResponse.arrayBuffer())).toEqual(png);

    const eventsUrl = /data-events-url="([^"]+)"/u.exec(page)?.[1]?.replaceAll("&amp;", "&");
    expect(eventsUrl).toBeDefined();
    const controller = new AbortController();
    try {
      const events = createServerSentEventReader(await fetch(eventsUrl!, {
        signal: controller.signal,
        headers: { "Accept-Language": "zh-CN" },
      }));
      const initial = JSON.parse(await events.next("update")) as { content: string; metadata: string; terminal: boolean };
      expect(initial.metadata).not.toContain("缓存命中");
      expect(initial.metadata).toContain('title="Provider">azure</span>');
      expect(initial.metadata).not.toContain("Provider:");
      expect(initial.metadata).toContain('title="上下文: 3,563 tokens">上下文 3.6K tokens</span>');
      expect(initial.content).toContain("正在检查入口。");
      expect(initial.terminal).toBe(false);
      expect(initial.content).toContain(`src="${imageUrl!.replaceAll("&", "&amp;")}"`);

      snapshot = {
        ...snapshot,
        status: "completed",
        completedAt: Date.now(),
        durationMs: 2_500,
        totalTokens: 16,
        totalTokensIncludingCache: 7_126,
        latestContextTokens: 2_048,
        cachedInputTokens: 7_110,
        finalResponse: `完成 **Preview**。\n![QR](<${imagePath.replaceAll("\\", "/")}>)`,
        activities: [
          ...snapshot.activities,
          {
            kind: "tool",
            id: "tool_1",
            tool: {
              id: "tool_1",
              title: "npm test",
              kind: "command",
              status: "completed",
              command: "/bin/zsh -lc 'npm test'",
              output: "all passed",
              files: [{ path: changedFile, additions: 1 }],
              startedAt: Date.now() - 1_500,
              completedAt: Date.now(),
            },
          },
        ],
        totalToolCount: 1,
        completedToolCount: 1,
      };
      const update = JSON.parse(await events.next("update")) as { content: string; metadata: string; terminal: boolean };
      expect(update.metadata).toContain('title="总计: 7,126 tokens"');
      expect(update.metadata).toContain('title="上下文: 2,048 tokens">上下文 2K tokens</span>');
      expect(update.metadata).not.toContain("缓存命中");
      expect(update.metadata).toContain('title="Provider">azure</span>');
      expect(update.metadata).not.toContain("Provider:");
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes("npm test")).toBe(true);
      expect(update.content).not.toContain("all passed");
      const toolDetailUrl = new URL(previewUrl!);
      toolDetailUrl.searchParams.set("detail", "tool:tool_1");
      const toolDetail = await (await fetch(toolDetailUrl)).json() as { content: string };
      expect(toolDetail.content).toContain("all passed");
      expect(update.content).not.toContain("/bin/zsh -lc");
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes('class="tool-header-timing">1s</span>')).toBe(true);
    expect((update.content.replace(/ (?:target|rel)="[^"]*"/gu, "")).includes("完成 <strong>Preview</strong>。")).toBe(true);
      const updatedImageUrl = /<img src="([^"]+)" alt="QR"/u.exec(update.content)?.[1]?.replaceAll("&amp;", "&");
      expect(updatedImageUrl).toBe(imageUrl);
      expect(Buffer.from(await (await fetch(updatedImageUrl!)).arrayBuffer())).toEqual(png);
      expect(update.terminal).toBe(true);
      expect(update.content).not.toContain('class="file-link"');
      expect(toolDetail.content.match(/class="file-link"/gu)).toHaveLength(1);
      expect(toolDetail.content).toContain(`href="${fileUrl!.replaceAll("&", "&amp;")}"`);
    } finally {
      controller.abort();
    }

    const tampered = new URL(previewUrl!);
    tampered.searchParams.set("turn", "turn_2");
    expect((await fetch(tampered)).status).toBe(403);
    expect(server.createTurnPreviewUrl("\0invalid")).toBeUndefined();
  }, 10_000);
});

function createTemporaryDirectory(): string {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agent-bot-file-viewer-"));
  temporaryDirectories.push(directory);
  return directory;
}

function htmlFrameUrl(page: string): string {
  const url = /<iframe class="html-preview"[^>]+src="([^"]+)"/u.exec(page)?.[1];
  expect(url).toBeDefined();
  return url!.replaceAll("&amp;", "&");
}

async function startServer(stateDirectory: string): Promise<LocalFileViewerServer> {
  const server = new LocalFileViewerServer({
    host: "127.0.0.1",
    port: 0,
    stateDirectory,
  });
  servers.push(server);
  await server.start();
  return server;
}

function createServerSentEventReader(response: Response): { next: (event: string) => Promise<string> } {
  const reader = response.body!.getReader();
  const decoder = new TextDecoder();
  let buffered = "";
  return {
    async next(expectedEvent: string): Promise<string> {
      while (true) {
        const boundary = buffered.indexOf("\n\n");
        if (boundary >= 0) {
          const block = buffered.slice(0, boundary);
          buffered = buffered.slice(boundary + 2);
          const event = /^event: (.+)$/mu.exec(block)?.[1];
          if (event !== expectedEvent) continue;
          return renderBrowserEvent(block.split("\n")
            .filter((line) => line.startsWith("data: "))
            .map((line) => line.slice(6))
            .join("\n"));
        }
        const { done, value } = await reader.read();
        if (done) throw new Error(`SSE stream ended before ${expectedEvent}.`);
        buffered += decoder.decode(value, { stream: true }).replaceAll("\r\n", "\n");
      }
    },
  };
}
