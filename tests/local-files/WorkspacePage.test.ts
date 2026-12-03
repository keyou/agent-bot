import fs from "node:fs";
import { webcrypto } from "node:crypto";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";
import { renderWorkspacePage, WORKSPACE_SCRIPT } from "../../src/local-files/WorkspacePage.js";
import { createTurnViewState } from "../../src/presentation/TurnStateReducer.js";
import * as webTitles from "../../src/local-files/WebPageTitle.js";

const servers: LocalFileViewerServer[] = [], directories: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); await Promise.all(servers.splice(0).map((server) => server.close())); for (const root of directories.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function directory() { const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-workspace-page-")); directories.push(root); return fs.realpathSync(root); }
async function viewer() {
  const root = directory(), state = createTurnViewState("session", "turn", Date.now()); state.projectCwd = root;
  const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: directory(), getTurnSnapshot: () => state });
  servers.push(server); await server.start();
  return { server, root, url: new URL(server.createWorkspaceUrl(root)!) };
}
function api(url: URL, kind: string, entry?: string, extra: Record<string, string> = {}) {
  const target = new URL(url); target.searchParams.set("api", kind); if (entry !== undefined) target.searchParams.set("entry", entry);
  for (const [name, value] of Object.entries(extra)) target.searchParams.set(name, value);
  return target;
}
function git(root: string, ...args: string[]) {
  return execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(root, "absent-global-config") } });
}

test("renders Markdown and highlighted fences while local links and images remain inside the project", async () => {
  const { root, url } = await viewer(), outside = directory(); fs.writeFileSync(path.join(outside, "secret.md"), "secret");
  fs.writeFileSync(path.join(root, "code.ts"), "const value = 1;\n"); fs.writeFileSync(path.join(root, "image.png"), Buffer.from([137, 80, 78, 71, 0]));
  fs.symlinkSync(outside, path.join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  const source = ["# 项目文档", "", "**正文** 与 *强调*", "", "~~~typescript", 'const message = "hello";', "~~~", "", "| 名称 | 值 |", "| --- | --- |", "| 项目 | 正常 |", "", "[代码](code.ts#L1)", "![图片](image.png)", "[越界](escape/secret.md)", "![越界图片](escape/secret.md)", "[Git](.git/config)", "[危险](javascript:alert(1))", "<script>window.unsafe=true</script>"].join("\n");
  fs.writeFileSync(path.join(root, "README.md"), source);
  const response = await fetch(api(url, "file", "README.md")); expect(response.status).toBe(200);
  const data = await response.json(), document = parseHTML(data.html).document;
  expect(document.querySelector(".markdown-body h1")!.textContent).toBe("项目文档"); expect(document.querySelector("strong")!.textContent).toBe("正文");
  expect(document.querySelector(".markdown-code-block .hljs-keyword")!.textContent).toBe("const"); expect(document.querySelector(".markdown-table-scroll table")).not.toBeNull();
  expect(document.querySelector("script,[onclick], [href^='javascript:'], [src*='escape'], [href*='escape'], [href*='.git']")).toBeNull();
  expect(document.querySelector("[data-view-panel=code], .code")).toBeNull();
  const link = document.querySelector("a[data-workspace-entry]")!; expect(link.getAttribute("data-workspace-entry")).toBe("code.ts");
  const target = new URL(link.getAttribute("href")!); expect(target.pathname).toBe(url.pathname); expect(target.searchParams.get("api")).toBeNull(); expect(target.hash).toBe("#L1");
  expect((await fetch(target)).status).toBe(200);
  const image = new URL(document.querySelector("img[src]")!.getAttribute("src")!); expect(image.pathname).toBe(url.pathname); expect(image.searchParams.get("api")).toBe("raw");
  expect((await fetch(image)).status).toBe(200); expect(data.rawUrl).toContain("api=raw");
  for (const name of ["constructor", "__proto__"]) { fs.writeFileSync(path.join(root, name), "plain text"); expect((await fetch(api(url, "file", name))).status).toBe(200); }
});

test("shows complete highlighted file versions for each Diff scope, including multiline comments and unchanged gaps", async () => {
  const { root, url } = await viewer(); git(root, "init"); git(root, "config", "user.name", "Workspace Test"); git(root, "config", "user.email", "workspace@example.invalid");
  const previous = ["/* comment", ...Array.from({ length: 35 }, (_, index) => " comment " + index), "*/", "const value = 1;", ...Array.from({ length: 85 }, (_, index) => "const keep" + index + " = " + index + ";")];
  fs.writeFileSync(path.join(root, "file.ts"), previous.join("\n") + "\n"); git(root, "add", "."); git(root, "commit", "-m", "initial");
  const staged = [...previous]; staged[9] = " staged comment"; staged[37] = "const value = 2;";
  fs.writeFileSync(path.join(root, "file.ts"), staged.join("\n") + "\n"); git(root, "add", "file.ts");
  const current = [...staged]; current[80] = "const keep42 = 999;"; fs.writeFileSync(path.join(root, "file.ts"), current.join("\n") + "\n");
  const index = fs.readFileSync(path.join(root, ".git/index"));
  for (const [mode, before, after] of [["all", previous, current], ["staged", previous, staged], ["unstaged", staged, current]] as const) {
    const response = await fetch(api(url, "diff", "file.ts", { mode })); expect(response.status).toBe(200);
    const document = parseHTML((await response.json()).html).document;
    const texts = (selector: string) => [...document.querySelectorAll(selector)].map((line) => line.querySelector(".diff-text")!.textContent);
    expect(texts(".line:not(.diff-addition)")).toEqual(before); expect(texts(".line:not(.diff-deletion)")).toEqual(after);
    expect(document.querySelector("#L1 .hljs-comment")).not.toBeNull(); expect(document.querySelector("#L10 .hljs-comment")).not.toBeNull();
    expect(document.querySelector("#L123 .hljs-keyword")!.textContent).toBe("const"); expect(document.querySelector(".diff-hunk,.diff-meta")).toBeNull();
    if (mode !== "unstaged") expect(document.querySelector(".diff-deletion .hljs-comment")).not.toBeNull();
  }
  expect(fs.readFileSync(path.join(root, ".git/index"))).toEqual(index);
  git(root, "mv", "file.ts", "renamed.ts");
  const renamed = await fetch(api(url, "diff", "renamed.ts", { mode: "all", original: "file.ts" })); expect(renamed.status).toBe(200);
  expect(parseHTML((await renamed.json()).html).document.querySelector("#L123")).not.toBeNull();
}, 30_000);

test("uses source rather than rendered Markdown in Diff and decodes Git file versions before comparing", async () => {
  const { root, url } = await viewer(); git(root, "init"); git(root, "config", "user.name", "Workspace Test"); git(root, "config", "user.email", "workspace@example.invalid");
  fs.writeFileSync(path.join(root, "README.md"), "# Before\n\nunchanged\n"); fs.writeFileSync(path.join(root, "encoded.txt"), "\ufeff旧内容\n", "utf16le");
  git(root, "add", "."); git(root, "commit", "-m", "initial");
  fs.writeFileSync(path.join(root, "README.md"), "# After\n\nunchanged\n"); fs.writeFileSync(path.join(root, "encoded.txt"), "\ufeff新内容\n", "utf16le");
  const markdown = await (await fetch(api(url, "diff", "README.md"))).json(), document = parseHTML(markdown.html).document;
  expect(document.querySelector(".markdown-body,h1")).toBeNull(); expect(document.querySelector(".diff-addition .hljs-section")!.textContent).toBe("# After");
  expect(document.querySelector("#L3 .diff-text")!.textContent).toBe("unchanged");
  const encoded = parseHTML((await (await fetch(api(url, "diff", "encoded.txt"))).json()).html).document;
  expect(encoded.querySelector(".diff-addition .diff-text")!.textContent).toBe("新内容"); expect(encoded.querySelector(".diff-deletion .diff-text")!.textContent).toBe("旧内容");
  fs.writeFileSync(path.join(root, "large.txt"), "line\n".repeat(10_001)); expect((await fetch(api(url, "diff", "large.txt"))).status).toBe(413);
}, 20_000);

test("serves a scoped workspace and offers it from Turn Preview without replacing directory previews", async () => {
  const { server, root, url } = await viewer(); fs.writeFileSync(path.join(root, "file.txt"), "hello");
  const response = await fetch(url), html = await response.text();
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
  const { document } = parseHTML(html); expect(document.querySelector("agentbot-workspace")).not.toBeNull();
  expect(document.body.dataset.root).toBe(root); expect(document.querySelector("script")?.getAttribute("src")).toBe("/assets/workspace.js");
  expect(await (await fetch(new URL("/assets/workspace.js", url))).text()).toBe(WORKSPACE_SCRIPT);
  const directoryPage = parseHTML(await (await fetch(server.createFileUrl(root)!)).text()).document;
  expect(directoryPage.querySelector('a[href="' + url.toString() + '"]')!.textContent).toBe("打开项目工作台");
  const preview = parseHTML(await (await fetch(server.createTurnPreviewUrl("turn")!)).text()).document;
  const link = preview.querySelector(".workspace-link")!, target = new URL(link.getAttribute("href")!);
  expect(link.textContent).toBe("Workspace"); expect(link.previousElementSibling!.id).toBe("turn-status");
  const expected = new URL(url); expected.searchParams.set("list", "changes"); expect(target.toString()).toBe(expected.toString());
  const workspace = parseHTML(await (await fetch(target)).text()).document;
  expect(workspace.querySelector("agentbot-workspace")).not.toBeNull(); expect(workspace.body.dataset.workspaceUrl).toBe(url.toString());
  server.enableWorkspaceApp("/workspace-app");
  const appPreview = parseHTML(await (await fetch(server.createTurnPreviewUrl("turn")!)).text()).document;
  expected.searchParams.set("task", "session");
  expect(appPreview.querySelector(".workspace-link")!.getAttribute("href")).toBe(expected.toString());
  const head = await fetch(url, { method: "HEAD" }); expect(head.status).toBe(200); expect(await head.text()).toBe("");
  expect((await fetch(api(url, "file", "file.txt"), { method: "POST" })).status).toBe(405);
});

test("file APIs return current Git metadata without blocking content when optional Git reads fail", async () => {
  const {root,url} = await viewer(); git(root,'init'); git(root,'config','user.name','Workspace Test'); git(root,'config','user.email','workspace@example.invalid');
  fs.mkdirSync(path.join(root,'src')); fs.writeFileSync(path.join(root,'src/file.ts'),'before\n'); fs.writeFileSync(path.join(root,'clean.md'),'# Clean\n'); git(root,'add','.'); git(root,'commit','-m','initial');
  fs.writeFileSync(path.join(root,'src/file.ts'),'after\n'); const tree = await (await fetch(api(url,'tree','',{prefetch:'1'}))).json();
  expect(tree.entries.find((item:{path:string})=>item.path==='src')).toMatchObject({changes:1}); expect(tree.preloaded.find((item:{path:string})=>item.path==='src/file.ts')).toMatchObject({worktree:'M'});
  const file = await (await fetch(api(url,'file','src/file.ts'))).json(); expect(file.change).toMatchObject({path:'src/file.ts',index:' ',worktree:'M'}); expect(file.html).toContain('after');
  expect((await (await fetch(api(url,'file','clean.md'))).json()).change).toBeUndefined(); vi.stubEnv('PATH','');
  const unavailable = await fetch(api(url,'file','src/file.ts')); expect(unavailable.status).toBe(200); const data = await unavailable.json(); expect(data.gitError).toContain('未找到 Git'); expect(data.html).toContain('after');
  const unavailableTree = await (await fetch(api(url,'tree'))).json(); expect(unavailableTree.gitError).toContain('未找到 Git'); expect(unavailableTree.entries).toHaveLength(2);
},20_000);

test("address APIs provide bounded file-only full-path matches and enforce signed project access", async () => {
  const {root,url}=await viewer(), outside=directory();fs.mkdirSync(path.join(root,'src/lib'),{recursive:true});fs.mkdirSync(path.join(root,'docs'));
  for(const entry of ['src/lib/main.ts','docs/main.ts','example.invalid'])fs.writeFileSync(path.join(root,entry),'readable');
  const matches=await (await fetch(api(url,'address','src/'))).json();
  expect(matches.entries).toEqual([]);
  const response=await fetch(api(url,'address','src/lib/',{query:'src/lib/'}));expect(response.status).toBe(200);const data=await response.json();
  expect(data.entries).toMatchObject([{name:'main.ts',path:'src/lib/main.ts',directory:false}]);expect(data.exact).toBeUndefined();
  const exact=await (await fetch(api(url,'address','src'+String.fromCharCode(92)+'lib/main.ts'))).json();expect(exact.exact).toBe('src/lib/main.ts');expect(exact.entries[0].name).toBe('main.ts');
  expect((await (await fetch(api(url,'address','example.invalid'))).json()).exact).toBe('example.invalid');
  expect((await fetch(api(url,'address','../outside'))).status).toBe(403);expect((await fetch(api(url,'address','.git/config'))).status).toBe(403);
  const tampered=new URL(url);tampered.searchParams.set('path',outside);expect((await fetch(api(tampered,'address','secret'))).status).toBe(403);
  expect((await fetch(api(url,'address','src',{query:'a'.repeat(161)}))).status).toBe(400);expect((await fetch(api(url,'address','a'.repeat(4097)))).status).toBe(400);
});

test("workspace metadata APIs opt into prefetch and bounded filtering while terminal launch requires a valid signed root", async () => {
  const { root, url } = await viewer(); fs.mkdirSync(path.join(root, "src")); fs.writeFileSync(path.join(root, "src/match.ts"), "content");
  const normal = await (await fetch(api(url, "tree"))).json(); expect(normal.preloaded).toBeUndefined();
  const preload = await (await fetch(api(url, "tree", undefined, { prefetch: "1" }))).json(); expect(preload.preloaded).toHaveLength(2);
  const filtered = await (await fetch(api(url, "tree", undefined, { query: "src/match" }))).json(); expect(filtered.entries).toMatchObject([{ path: "src/match.ts" }]); expect(filtered.truncated).toBe(false);
  expect((await fetch(api(url, "tree", undefined, { query: "x".repeat(161) }))).status).toBe(400);
  expect((await fetch(api(url, "terminal", undefined, { instance: "0123456789abcdef" }))).status).toBe(503);
  const createUrl = vi.fn(() => new URL("/terminal/Abcd1234", url).toString());
  const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: directory(), createWorkspaceTerminalUrl: createUrl }); servers.push(server); await server.start();
  const target = new URL(server.createWorkspaceUrl(root)!);
  expect((await fetch(api(target, "terminal", undefined, { instance: "invalid" }))).status).toBe(400); expect(createUrl).not.toHaveBeenCalled();
  const head = await fetch(api(target, "terminal", undefined, { instance: "0123456789abcdef" }), { method: "HEAD" }); expect(head.status).toBe(200); expect(createUrl).not.toHaveBeenCalled();
  expect((await fetch(api(target, "terminal", undefined, { instance: "0123456789abcdef" }))).status).toBe(200); expect(createUrl).toHaveBeenCalledWith(root, "0123456789abcdef", expect.objectContaining({ method: "GET" }));
  const tampered = api(target, "terminal", undefined, { instance: "0123456789abcdef", path: directory() }); expect((await fetch(tampered)).status).toBe(403); expect(createUrl).toHaveBeenCalledOnce();
  const page = await fetch(target); expect(page.headers.get("content-security-policy")).toContain("frame-src 'self' http: https:");
});

test("web titles require the signed workspace root and HEAD does not request a remote page", async () => {
  const {url}=await viewer(), reader=vi.spyOn(webTitles,'readWebPageTitle').mockResolvedValue({title:'公开网页标题'});
  try {
    expect(await (await fetch(api(url,'web-title','https://example.com/page'))).json()).toEqual({title:'公开网页标题'}); expect(reader).toHaveBeenCalledWith('https://example.com/page'); reader.mockClear();
    expect((await fetch(api(url,'web-title','https://example.com'),{method:'HEAD'})).status).toBe(200);expect(reader).not.toHaveBeenCalled();
    const tampered=new URL(url);tampered.searchParams.set('path',directory());expect((await fetch(api(tampered,'web-title','https://example.com'))).status).toBe(403);expect(reader).not.toHaveBeenCalled();
  } finally {reader.mockRestore();}
});

test("privileged viewer HTML refuses framing while local HTML retains its origin-isolating render sandbox", async () => {
  const {root,url,server}=await viewer(), file=path.join(root,'example.html');fs.writeFileSync(file,'<script>window.parentAccess=true</script>');
  const fileUrl=server.createFileUrl(file)!;
  for(const target of [url,fileUrl,server.createTurnPreviewUrl('turn')!]){const response=await fetch(target);expect(response.status).toBe(200);expect(response.headers.get('x-frame-options')).toBe('DENY');expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");}
  const render=new URL(fileUrl);render.searchParams.set('render','html');const response=await fetch(render);expect(response.status).toBe(200);expect(response.headers.get('content-security-policy')).toContain('sandbox allow-scripts;');expect(response.headers.get('content-security-policy')).not.toContain('allow-same-origin');expect(response.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
});

test("requires the root signature on every API and confines paths and symlinks", async () => {
  const { root, url } = await viewer(), outside = directory(); fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  const tampered = new URL(url); tampered.searchParams.set("path", outside);
  expect((await fetch(api(tampered, "tree"))).status).toBe(403);
  const token = new URL(url); token.pathname = "/workspace/" + "a".repeat(16);
  expect((await fetch(api(token, "changes"))).status).toBe(403);
  for (const entry of ["../secret.txt", outside, ".git/config"]) expect((await fetch(api(url, "file", entry))).status).toBe(403);
  fs.symlinkSync(outside, path.join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  expect((await fetch(api(url, "file", "escape/secret.txt"))).status).toBe(403);
  expect((await fetch(api(url, "raw", "escape/secret.txt"))).status).toBe(403);
  expect((await fetch(api(url, "diff", "escape/secret.txt"))).status).toBe(403);
  const tree = await (await fetch(api(url, "tree"))).json(); expect(tree.entries.find((item: { name: string }) => item.name === "escape").blocked).toBe(true);
  expect((await fetch(api(url, "close"))).status).toBe(404);
  expect((await fetch(api(url, "tree", "", { page: "-1" }))).status).toBe(400);
  expect((await fetch(api(url, "diff", "x", { mode: "invalid" }))).status).toBe(400);
});

test.each(["html", "svg", "xml"])("file %s remains inert source and raw content stays sandboxed", async (extension) => {
  const { root, url } = await viewer(), file = "hostile." + extension, source = '<script>alert(1)</script><img src=x onerror=alert(1)>';
  fs.writeFileSync(path.join(root, file), source);
  const data = await (await fetch(api(url, "file", file))).json();
  const { document } = parseHTML(data.html); expect(document.querySelector("script,img")).toBeNull(); expect(document.querySelector("code")!.textContent).toContain(source);
  const raw = await fetch(data.rawUrl); expect(await raw.text()).toBe(source);
  expect(raw.headers.get("content-security-policy")).toContain("sandbox;"); expect(raw.headers.get("content-security-policy")).not.toContain("allow-scripts");
});

test("keeps text decoding and bounds line DOM while downloads remain complete", async () => {
  const { root, url } = await viewer(); fs.writeFileSync(path.join(root, "utf16.txt"), "\ufeff中文", "utf16le");
  expect((await (await fetch(api(url, "file", "utf16.txt"))).json()).html).toContain("中文");
  const source = "line\n".repeat(20_000); fs.writeFileSync(path.join(root, "large.txt"), source);
  const data = await (await fetch(api(url, "file", "large.txt"))).json();
  expect(data.html).toContain("10000 行"); expect(parseHTML(data.html).document.querySelectorAll(".line")).toHaveLength(10_000);
  expect(await (await fetch(data.rawUrl)).text()).toBe(source);
  expect((await fetch(api(url, "file", "missing.txt"))).status).toBe(404);
});

test("returns explicit Git absence and non-Git notices without claiming a clean repository", async () => {
  const { url } = await viewer(); expect(await (await fetch(api(url, "changes"))).json()).toMatchObject({ repository: false, total: 0 });
  vi.stubEnv("PATH", ""); const response = await fetch(api(url, "changes"));
  expect(response.status).toBe(503); expect((await response.json()).error).toContain("未找到 Git");
});

test("serves only the requested changed directory while the project counter includes unopened directories", async () => {
  const { root, url } = await viewer(); git(root, "init"); fs.mkdirSync(path.join(root, "src/lib"), { recursive: true }); fs.mkdirSync(path.join(root, "docs"));
  for (let i = 0; i < 122; i++) fs.writeFileSync(path.join(root, "src/lib/file-" + String(i).padStart(3, "0") + ".txt"), "new\n");
  fs.writeFileSync(path.join(root, "docs/README.md"), "documentation\n");
  const top = await (await fetch(api(url, "changes"))).json(); expect(top).toMatchObject({ total: 2, totalChanges: 123, totalPages: 1 });
  expect(top.entries.map((item: { path: string }) => item.path)).toEqual(["docs", "src"]);
  const nested = await (await fetch(api(url, "changes", "src"))).json(); expect(nested.entries).toMatchObject([{ path: "src/lib", directory: true, changes: 122 }]);
  const first = await (await fetch(api(url, "changes", "src/lib"))).json(), second = await (await fetch(api(url, "changes", "src/lib", { page: "1" }))).json();
  expect(first.entries).toHaveLength(100); expect(second.entries).toHaveLength(22); expect(second.totalChanges).toBe(123);
  expect((await fetch(api(url, "changes", "../outside"))).status).toBe(403);
  expect((await fetch(api(url, "changes", "src/lib/file-000.txt"))).status).toBe(400);
}, 20_000);

function submitAddress(document: Document) { const input = document.querySelector('.workspace-address input') as HTMLInputElement; input.dispatchEvent(Object.assign(new document.defaultView!.Event('keydown'), { key: 'Enter' })); }
type WorkspaceHistoryState = { workspace: string; index: number; url?: string; route: { pane: string; listMode: string; view: string; tab: { path: string; kind: string; mode: string; original?: string } | null }; position: { listScrollTop: number; scrollTop: number; scrollLeft: number } };
type WorkspaceResponse = { ok: boolean; json(): Promise<unknown> };
function client(initialState: WorkspaceHistoryState | null = null, initialEntry = "", initialUrl?: string, response?: (input: URL) => Promise<WorkspaceResponse>, projectRoot = "/project", storage = new Map<string,string>(), appBase?: string) {
  const { document, window } = parseHTML(renderWorkspacePage(projectRoot, "http://localhost/workspace/token?path=/project", "/assets/workspace.js", appBase));
  window.requestAnimationFrame = (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()),0) as unknown as number;
  window.cancelAnimationFrame = (id: number) => clearTimeout(id);
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.HTMLElement.prototype.focus = vi.fn();
  window.getSelection = () => null;
  Object.defineProperty(window.HTMLElement.prototype, "open", { configurable: true,
    get(this: HTMLElement) { return this.hasAttribute("open"); }, set(this: HTMLElement, value: boolean) { this.toggleAttribute("open", value); } });
  const location = new URL(initialUrl || "http://localhost/workspace/token?path=/project"); if (initialEntry) location.searchParams.set("entry", initialEntry);
  const entries: (WorkspaceHistoryState | null)[] = [initialState], urls = [location.toString()]; let index = 0;
  const history = {
    get state() { return entries[index]; }, get length() { return entries.length; },
    replaceState: vi.fn((state: WorkspaceHistoryState, _title: string, url?: string) => { entries[index] = structuredClone(state); if (url) location.href = urls[index] = new URL(url, location).href; }),
    pushState: vi.fn((state: WorkspaceHistoryState, _title: string, url: string) => { entries.splice(++index, entries.length, structuredClone(state)); urls.splice(index, urls.length, new URL(url, location).href); location.href = urls[index]!; }),
    go(offset: number) {
      if (index + offset < 0 || index + offset >= entries.length) return;
      index += offset; location.href = urls[index]!; const event = new window.Event("popstate"); Object.defineProperty(event, "state", { value: entries[index] }); window.dispatchEvent(event);
    },
    back() { this.go(-1); }, forward() { this.go(1); },
  };
  Object.defineProperty(window, "history", { value: history, configurable: true });
  Object.defineProperty(window, "location", { value: location, configurable: true });
  Object.defineProperty(window, "localStorage", { value: {getItem:(key:string)=>storage.get(key) ?? null,setItem:(key:string,value:string)=>{storage.set(key,value);}}, configurable: true });
  Object.defineProperty(window, "innerWidth", { value: 1280, configurable: true });
  const observers: TestIntersectionObserver[] = [];
  class TestIntersectionObserver {
    target?: Element;
    disconnected = false;
    constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) { observers.push(this); }
    observe(target: Element) { this.target = target; }
    disconnect() { this.disconnected = true; }
    fire() { if (!this.disconnected) this.callback([{ isIntersecting: true }]); }
  }
  const resizeObservers: TestResizeObserver[] = [];
  class TestResizeObserver {
    target?: Element;
    disconnected = false;
    constructor(private callback: () => void) { resizeObservers.push(this); }
    observe(target: Element) { this.target = target; }
    disconnect() { this.disconnected = true; }
    fire() { if (!this.disconnected) this.callback(); }
  }
  const fetcher = vi.fn(response || (async (input: URL): Promise<WorkspaceResponse> => {
    const url = new URL(String(input)), name = url.searchParams.get("api");
    if (name === "tree") return { ok: true, json: async () => ({ entries: [{ name: "file.ts", path: "file.ts", directory: false }], total: 1, page: 0, totalPages: 1 }) };
    if (name === "changes") return { ok: true, json: async () => ({ entries: [{ name: "file.ts", path: "file.ts", directory: false, index: "M", worktree: "M" }], total: 1, totalChanges: 1, page: 0, totalPages: 1, branch: "main", repository: true }) };
    if (name === "web-title") return {ok:true,json:async()=>({})};
    if (name === "address") {
      const paths = ['file.ts','one.ts','two.ts','three.ts','four.ts','latest.ts','README.md','package.json','extension-loader.ts','go.mod','docs/file.ts','example.invalid',...['cc','cxx','c++','hh','hxx','h++','ixx','cppm','inl','inc','pyi','pyw','mts','cts','json5','markdown','mdown','mkd','mkdn'].map(extension=>'sample.'+extension)];
      const entry = url.searchParams.get('entry'), query = url.searchParams.get('query');
      return { ok:true, json:async()=>({exact:paths.find(path=>path===entry),entries:query?paths.filter(path=>path.includes(query)).slice(0,20).map(path=>({name:path.split('/').pop(),path,directory:false})):[],truncated:false}) };
    }
    return { ok: true, json: async () => ({ html: '<pre class="code">' + name + ':' + url.searchParams.get("mode") + '</pre>', canViewFile: true }) };
  }));
  class TestEventSource { addEventListener() {} close() {} }
  runInNewContext(WORKSPACE_SCRIPT, { document, window, HTMLElement: window.HTMLElement, customElements: window.customElements,
    CustomEvent: window.CustomEvent, URL, crypto: webcrypto, fetch: fetcher, AbortController, EventSource: TestEventSource, IntersectionObserver: TestIntersectionObserver, ResizeObserver: TestResizeObserver, setTimeout, clearTimeout });
  const files = document.querySelector("workspace-files") as HTMLElement & { controllers: Set<AbortController> };
  const app = document.querySelector("agentbot-workspace") as HTMLElement;
  Object.defineProperty(window.HTMLElement.prototype, "clientHeight", { configurable: true, get(this: HTMLElement) {
    return this.classList.contains("file-navigation") && app.dataset.pane === "files" && files.dataset.view === "list" ? 600 : 0;
  } });
  const content = files.querySelector(".content-body") as HTMLElement, navigation = files.querySelector(".file-navigation") as HTMLElement;
  navigation.scrollTop = 0;
  Object.defineProperty(content, "clientHeight", { configurable: true, get: () => app.dataset.pane === "files" && files.dataset.view === "content" ? 600 : 0 });
  Object.defineProperty(navigation, "clientHeight", { get: () => app.dataset.pane === "files" && files.dataset.view === "list" ? 600 : 0 });
  return { document, files, fetcher, history, observers, resizeObservers, storage };
}

test.each(["files", "tasks", "chat"])("Preview mounts the task file panel before the task response and preserves the %s pane", async (pane) => {
  const appBase = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  let finish!: (value: WorkspaceResponse) => void;
  const storage = new Map([
    ["agentbot-workspace-task-tree:preview-task:/project", JSON.stringify({ v: 1, trees: { changes: { expanded: ["src"] } } })],
    ["agentbot-workspace-tree:/project", JSON.stringify({ v: 1, trees: { changes: { expanded: [] } } })],
  ]);
  const f = client(null, "", workspace + "&list=changes&task=preview-task", async (url) => {
    if (url.pathname === appBase + "/session") return { ok: true, json: async () => ({ csrf: "test-grant" }) };
    if (url.pathname === appBase + "/tasks") return { ok: true, json: async () => ({ groups: [] }) };
    if (url.pathname === appBase + "/task") return new Promise((resolve) => { finish = resolve; });
    if (url.searchParams.get("api") === "changes") return { ok: true, json: async () => ({
      entries: [{ name: "src", path: "src", directory: true, changes: 1 }, { name: "changed.ts", path: "changed.ts", directory: false, index: " ", worktree: "M" }],
      preloaded: [{ name: "src", path: "src", directory: true, changes: 1 }, { name: "changed.ts", path: "changed.ts", directory: false, index: " ", worktree: "M" },
        { name: "nested.ts", path: "src/nested.ts", directory: false, index: " ", worktree: "M" }],
      total: 2, totalChanges: 123, page: 0, totalPages: 1, repository: true,
    }) };
    return { ok: true, json: async () => ({ entries: [], total: 0, page: 0, totalPages: 1 }) };
  }, "/project", storage, appBase);
  const app = f.document.querySelector("agentbot-workspace") as HTMLElement;
  try {
    await vi.waitFor(() => {
      expect(finish).toBeTypeOf("function");
      expect(f.files.querySelector(".count-badge")?.textContent).toBe("123");
    });
    const rootReads = () => f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "changes");
    expect(rootReads()).toHaveLength(1);
    expect(app.dataset.pane).toBe("files");
    expect(app.dataset.hasTask).not.toBe("true");
    expect(f.files.dataset.taskPanel).toBe("true");
    expect(app.querySelectorAll("workspace-files")).toHaveLength(1);
    const row = f.files.querySelector('[data-file-path="changed.ts"]');
    expect(f.files.querySelector('details[data-directory="src"]')?.hasAttribute("open")).toBe(true);
    expect(f.files.querySelector('[data-file-path="src/nested.ts"]')).not.toBeNull();
    expect(f.document.querySelector('[data-list="changes"]')!.getAttribute("aria-pressed")).toBe("true");
    if (pane !== "files") (f.document.querySelector(`.workspace-nav [data-pane="${pane}"]`) as HTMLElement).click();
    const historyLength = f.history.length;
    finish({ ok: true, json: async () => ({ task: { id: "preview-task", title: "Preview task", project: { name: "project", root: "/project" }, workspace }, turns: [] }) });
    await vi.waitFor(() => expect(app.dataset.taskPending).toBe("false"));
    expect(app.dataset.hasTask).toBe("true");
    expect(app.dataset.pane).toBe(pane);
    const activePanel = app.querySelector("workspace-files[data-task-panel]:not([hidden])")!;
    expect(activePanel).toBe(f.files);
    expect(activePanel.querySelector('[data-file-path="changed.ts"]')).toBe(row);
    expect(app.querySelectorAll("workspace-files")).toHaveLength(1);
    expect(activePanel.getAttribute("data-view")).toBe("list");
    expect(activePanel.querySelector('[data-list="changes"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(activePanel.querySelector(".count-badge")?.textContent).toBe("123");
    expect(row?.getAttribute("title")).toBe("changed.ts");
    expect(rootReads()).toHaveLength(1);
    expect(f.history.length).toBe(historyLength);
    const url = new URL(f.document.defaultView!.location.href);
    expect(url.searchParams.get("task")).toBe("preview-task");
    expect(url.searchParams.get("list")).toBe("changes");
  } finally { f.document.body.replaceChildren(); }
});

test("keeps the chat composer compact with inline actions and a floating jump to latest", async () => {
  const appBase = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const f = client(null, "", workspace + "&task=chat-task&pane=chat", async (url) => ({ ok: true, json: async () => {
    if (url.pathname === appBase + "/session") return { csrf: "test-grant" };
    if (url.pathname === appBase + "/tasks") return { groups: [] };
    if (url.pathname === appBase + "/task") return {
      task: { id: "chat-task", title: "Chat task", project: { name: "project", root: "/project" }, workspace }, turns: [],
    };
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  } }), "/project", undefined, appBase);
  try {
    const app = f.document.querySelector("agentbot-workspace")!;
    await vi.waitFor(() => expect(app.getAttribute("data-has-task")).toBe("true"));
    const editor = app.querySelector<HTMLTextAreaElement>(".session-composer-field > textarea")!;
    const form = editor.closest("form")!;
    expect(form.className).toBe("session-composer");
    expect(editor.rows).toBe(1);
    expect(editor.disabled).toBe(false);
    const actions = editor.parentElement?.nextElementSibling;
    expect(actions?.className).toBe("session-composer-actions");
    expect(actions?.querySelector('button[type="submit"][aria-label="发送"] svg')).not.toBeNull();
    const jump = app.querySelector<HTMLButtonElement>(".session-jump")!;
    expect(jump.parentElement).toBe(form.parentElement);
    expect(jump.getAttribute("aria-label")).toBe("回到最新");
    expect(jump.textContent).toBe("");
    expect(jump.querySelector("svg")).not.toBeNull();

    const body = app.querySelector<HTMLElement>(".session-chat-body")!;
    const observer = f.resizeObservers.find(observer => observer.target === body)!;
    let height = 400, top = 0;
    Object.defineProperties(body, {
      clientHeight: { get: () => height }, scrollHeight: { value: 1600 },
      scrollTop: { get: () => top, set: (value: number) => { top = Math.min(value, 1600 - height); } },
    });
    observer.fire();
    await vi.waitFor(() => expect(body.scrollTop).toBe(1200));
    height = 240;
    body.onscroll?.(new f.document.defaultView!.Event("scroll"));
    observer.fire();
    await vi.waitFor(() => expect(body.scrollTop).toBe(1360));
    expect(jump.hidden).toBe(true);
    body.scrollTop = 480;
    body.onscroll?.(new f.document.defaultView!.Event("scroll"));
    expect(jump.hidden).toBe(false);
    jump.click();
    await vi.waitFor(() => {
      expect(body.scrollTop).toBe(1360);
      expect(jump.hidden).toBe(true);
    });
  } finally { f.document.body.replaceChildren(); }
});

test("Preview preserves a Diff opened while the conversation is loading", async () => {
  const appBase = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  let finish!: (value: WorkspaceResponse) => void;
  const f = client(null, "", workspace + "&list=changes&task=preview-task", async (url) => {
    if (url.pathname === appBase + "/session") return { ok: true, json: async () => ({ csrf: "test-grant" }) };
    if (url.pathname === appBase + "/tasks") return { ok: true, json: async () => ({ groups: [] }) };
    if (url.pathname === appBase + "/task") return new Promise((resolve) => { finish = resolve; });
    if (url.searchParams.get("api") === "diff") return { ok: true, json: async () => ({ html: '<pre class="code">Diff content</pre>', canViewFile: true }) };
    return { ok: true, json: async () => ({ entries: [{ name: "changed.ts", path: "changed.ts", directory: false, index: " ", worktree: "M" }],
      total: 1, totalChanges: 1, page: 0, totalPages: 1, repository: true }) };
  }, "/project", undefined, appBase);
  const app = f.document.querySelector("agentbot-workspace") as HTMLElement;
  try {
    await vi.waitFor(() => expect(f.files.querySelector(".change-file")).not.toBeNull());
    (f.files.querySelector(".change-file") as HTMLElement).click();
    const content = f.files.querySelector(".content-body") as HTMLElement;
    await vi.waitFor(() => expect(content.textContent).toBe("Diff content"));
    const reader = content.firstElementChild;
    content.scrollTop = 236;
    finish({ ok: true, json: async () => ({ task: { id: "preview-task", title: "Preview task", project: { name: "project", root: "/project" }, workspace }, turns: [] }) });
    await vi.waitFor(() => expect(app.dataset.hasTask).toBe("true"));
    expect(f.files.querySelector(".content-body")?.firstElementChild).toBe(reader);
    expect(content.scrollTop).toBe(236);
    expect(f.history.state?.route.tab).toMatchObject({ path: "changed.ts", kind: "diff" });
    expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "diff")).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
});

test.each([true, false])("Preview retains a pending Git read only while the task's signed root matches (%s)", async (sameProject) => {
  const appBase = "/workspace-app", previewProject = "http://localhost/workspace/token?path=/project";
  const taskProject = sameProject ? previewProject : "http://localhost/workspace/another-token?path=/other";
  const changes = (name: string, totalChanges: number) => ({ ok: true, json: async () => ({
    entries: [{ name, path: name, directory: false, index: "M", worktree: " " }], total: 1, totalChanges, page: 0, totalPages: 1, repository: true,
  }) });
  const reads: Array<{ path: string; finish(value: WorkspaceResponse): void }> = [];
  const f = client(null, "", previewProject + "&list=changes&task=preview-task", async (url) => {
    if (url.pathname === appBase + "/session") return { ok: true, json: async () => ({ csrf: "test-grant" }) };
    if (url.pathname === appBase + "/tasks") return { ok: true, json: async () => ({ groups: [] }) };
    if (url.pathname === appBase + "/task") return { ok: true, json: async () => ({ task: {
      id: "preview-task", title: "Preview task", project: { name: "project", root: sameProject ? "/project" : "/other" }, workspace: taskProject,
    }, turns: [] }) };
    if (url.searchParams.get("api") === "changes") return new Promise((finish) => { reads.push({ path: url.pathname, finish }); });
    return { ok: true, json: async () => ({ entries: [], total: 0, page: 0, totalPages: 1 }) };
  }, "/project", undefined, appBase);
  try {
    const request = [...f.files.controllers][0]!;
    await vi.waitFor(() => expect(f.document.querySelector('agentbot-workspace')?.getAttribute('data-has-task')).toBe('true'));
    const activePanel = f.document.querySelector('workspace-files[data-task-panel]:not([hidden])')!;
    expect(activePanel === f.files).toBe(sameProject);
    expect(request.signal.aborted).toBe(!sameProject);
    expect(f.document.querySelectorAll("workspace-files")).toHaveLength(1);
    expect(reads.map(({ path }) => path)).toEqual(sameProject ? ["/workspace/token"] : ["/workspace/token", "/workspace/another-token"]);
    reads[0]!.finish(changes("preview.ts", 1));
    if (!sameProject) reads[1]!.finish(changes("task.ts", 2));
    await vi.waitFor(() => expect(activePanel.querySelector(".change-file")?.getAttribute("title")).toBe(sameProject ? "preview.ts" : "task.ts"));
    const count = activePanel.querySelector(".count-badge")!;
    expect(count.textContent).toBe(sameProject ? "1" : "2");
    const initialReads = reads.length;
    (activePanel.querySelector(".refresh") as HTMLElement).click();
    expect(reads).toHaveLength(initialReads + 1);
    expect(count.textContent).toBe(sameProject ? "1" : "2");
    reads.at(-1)!.finish(changes("refreshed.ts", 3));
    await vi.waitFor(() => expect(count.textContent).toBe("3"));
    expect(activePanel.querySelector(".change-file")?.getAttribute("title")).toBe("refreshed.ts");
  } finally { f.document.body.replaceChildren(); }
});

test("large directory expansion and pagination state is saved locally without growing the URL", async () => {
  const f=client(); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); const app=f.document.querySelector('agentbot-workspace') as HTMLElement & {persistHistory():void}, files=f.files as typeof f.files & {navigationViews:Map<string,{expanded:Set<string>;restorePages:Map<string,number>}>};
  const url=f.document.defaultView!.location.href, view=files.navigationViews.get('files')!; for(let index=0;index<1000;index++)view.expanded.add('src/directory-'+index); view.restorePages.set('src',7); app.persistHistory();
  expect(f.document.defaultView!.location.href).toBe(url); const local=JSON.parse(f.storage.get('agentbot-workspace-tree:/project')!); expect(local.trees.files.expanded).toHaveLength(1000); expect(local.trees.files.pages).toContainEqual(['src',7]); f.document.body.replaceChildren();
});

test("a fresh Diff URL locates its file without changing the pane, scope or reader and centers when the list becomes visible", async () => {
  const response=async(url:URL)=>({ok:true,json:async()=>url.searchParams.get('api')==='diff'?{html:'diff reader',canViewFile:true}:{entries:url.searchParams.get('entry')==='src'?[{name:'target.ts',path:'src/target.ts',directory:false,index:'M',worktree:' '}]:[{name:'src',path:'src',directory:true,changes:1}],total:1,totalChanges:1,page:0,totalPages:1}});
  const f=client(null,'src/target.ts','http://localhost/workspace/token?path=/project&pane=chat&list=changes&kind=diff&mode=staged',response); await vi.waitFor(()=>expect(f.document.querySelector('.change-file[aria-current="true"]')).not.toBeNull());
  expect(f.history.length).toBe(1); expect(f.history.state!.route).toMatchObject({pane:'chat',listMode:'changes',view:'content',tab:{path:'src/target.ts',kind:'diff',mode:'staged'}}); expect(f.document.querySelector('details[data-directory="src"]')!.hasAttribute('open')).toBe(true);
  const navigation=f.document.querySelector('.file-navigation') as HTMLElement, content=f.document.querySelector('.content-body') as HTMLElement, preview=content.firstElementChild;
  navigation.getBoundingClientRect=()=>({top:20} as DOMRect); (f.document.querySelector('.change-file[aria-current="true"]') as HTMLElement).getBoundingClientRect=()=>({top:900,height:40} as DOMRect);
  (f.document.querySelector('[data-pane="files"]') as HTMLElement).click(); content.scrollTop=340; (f.document.querySelector('.mobile-list') as HTMLElement).click(); expect(navigation.scrollTop).toBe(600); expect(content.firstElementChild).toBe(preview); expect(f.document.defaultView!.HTMLElement.prototype.focus).not.toHaveBeenCalled(); expect(f.fetcher.mock.calls.filter(([url])=>url.searchParams.get('api')==='diff')).toHaveLength(1); expect(decodeURIComponent(f.document.defaultView!.location.hash)).not.toContain('"expanded"'); f.document.body.replaceChildren();
});

test("an intentionally collapsed local tree takes precedence over expansion data in an old URL", async () => {
  const storage=new Map([['agentbot-workspace-tree:/project',JSON.stringify({v:1,trees:{files:{expanded:[],pages:[]}}})]]), url='http://localhost/workspace/token?path=/project#workspace='+encodeURIComponent(JSON.stringify({v:1,trees:{files:{expanded:['src'],pages:[['src',3]]}}}));
  const f=client(null,'src/target.ts',url,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='file'?{html:'reader'}:{entries:[{name:'src',path:'src',directory:true}],total:1,totalChanges:0,page:0,totalPages:1}}),'/project',storage); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('details[data-directory="src"]')!.hasAttribute('open')).toBe(false); expect(f.fetcher.mock.calls.some(([url])=>url.searchParams.get('entry')==='src')).toBe(false); expect(decodeURIComponent(f.document.defaultView!.location.hash)).not.toContain('"expanded"'); expect(f.history.state!.route.tab?.path).toBe('src/target.ts'); f.document.body.replaceChildren();
});

test("first-file location respects the URL filter and reveals matching filtered ancestors", async () => {
  const url='http://localhost/workspace/token?path=/project#workspace='+encodeURIComponent(JSON.stringify({v:1,trees:{files:{query:'src/target'}}}));
  const f=client(null,'src/target.ts',url,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='file'?{html:'reader'}:{entries:url.searchParams.has('query')?[{name:'target.ts',path:'src/target.ts',directory:false}]:[{name:'src',path:'src',directory:true}],total:1,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.document.querySelector('details[data-filter-directory="src"] .tree-file[aria-current="true"]')).not.toBeNull()); expect((f.document.querySelector('.file-search input') as HTMLInputElement).value).toBe('src/target'); expect(f.document.querySelector('details[data-filter-directory="src"]')!.hasAttribute('open')).toBe(true); expect(f.history.length).toBe(1); expect(f.history.state!.route.view).toBe('content'); expect(decodeURIComponent(f.document.defaultView!.location.hash)).not.toContain('"expanded"'); f.document.body.replaceChildren();
});

test.each(['invalid','unavailable'])("a %s local tree record does not prevent file viewing or first-file location", async mode => {
  const storage=new Map([['agentbot-workspace-tree:/project',JSON.stringify({v:1,trees:{files:{expanded:['../escape']}}})]]);
  if(mode==='unavailable'){vi.spyOn(storage,'get').mockImplementation(()=>{throw Error('storage unavailable');});vi.spyOn(storage,'set').mockImplementation(()=>{throw Error('storage unavailable');});}
  const f=client(null,'src/target.ts',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='file'?{html:'readable'}:{entries:url.searchParams.get('entry')==='src'?[{name:'target.ts',path:'src/target.ts',directory:false}]:[{name:'src',path:'src',directory:true}],total:1,totalChanges:0,page:0,totalPages:1}}),'/project',storage);
  await vi.waitFor(()=>expect(f.document.querySelector('.tree-file[aria-current="true"]')).not.toBeNull()); expect(f.document.querySelector('.content-body')!.textContent).toBe('readable'); expect(f.document.querySelector('.workspace-notice')).toBeNull(); expect(f.fetcher.mock.calls.some(([url])=>url.searchParams.get('entry')?.includes('escape'))).toBe(false); f.document.body.replaceChildren();
});

test("local directory state is scoped to the project rather than the signed workspace URL", async () => {
  const storage=new Map([['agentbot-workspace-tree:/project',JSON.stringify({v:1,trees:{files:{expanded:[]}}})]]);
  const f=client(null,'src/target.ts',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='file'?{html:'reader'}:{entries:url.searchParams.get('entry')==='src'?[{name:'target.ts',path:'src/target.ts',directory:false}]:[{name:'src',path:'src',directory:true}],total:1,totalChanges:0,page:0,totalPages:1}}),'/other-project',storage);
  await vi.waitFor(()=>expect(f.document.querySelector('.tree-file[aria-current="true"]')).not.toBeNull()); f.document.defaultView!.dispatchEvent(new f.document.defaultView!.Event('beforeunload')); expect(storage.has('agentbot-workspace-tree:/other-project')).toBe(true); expect(JSON.parse(storage.get('agentbot-workspace-tree:/project')!).trees.files.expanded).toEqual([]); f.document.body.replaceChildren();
});

test("file and change trees use type icons, changed-file badges and directory counts while clean entries stay unmarked", async () => {
  const nodes = [{name:'src',path:'src',directory:true,changes:2},{name:'clean',path:'clean',directory:true},{name:'main.ts',path:'src/main.ts',directory:false,index:' ',worktree:'M'},{name:'new.py',path:'src/new.py',directory:false,index:'?',worktree:'?',untracked:true},{name:'README.md',path:'README.md',directory:false},{name:'package.json',path:'package.json',directory:false},{name:'config.yaml',path:'config.yaml',directory:false},{name:'image.svg',path:'image.svg',directory:false},{name:'sample.js',path:'sample.js',directory:false},{name:'unknown.xyz',path:'unknown.xyz',directory:false}];
  const f = client(null,'',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='changes'?{entries:[nodes[0]],preloaded:[nodes[0],nodes[2],nodes[3]],total:1,totalChanges:2,page:0,totalPages:1,repository:true}:{entries:nodes.filter(item=>!item.path.includes('/')),preloaded:nodes,total:8,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('summary[title="src"] .directory-git-status')!.textContent).toBe('2');expect(f.document.querySelector('summary[title="src"]')!.getAttribute('aria-label')).toContain('2 个文件'); expect(f.document.querySelector('summary[title="clean"] .directory-git-status')).toBeNull(); expect(f.document.querySelectorAll('.file-navigation summary svg')).toHaveLength(0);
  const folder=f.document.querySelector('summary[title="src"]')!.parentElement!; folder.setAttribute('open',''); folder.dispatchEvent(new f.document.defaultView!.Event('toggle')); await vi.waitFor(()=>expect(f.document.querySelector('.tree-file[title="src/main.ts"]')).not.toBeNull());
  for(const [file,type] of [['src/main.ts','typescript'],['src/new.py','python'],['README.md','readme'],['package.json','package'],['config.yaml','config'],['image.svg','image'],['sample.js','javascript'],['unknown.xyz','file']]) expect(f.document.querySelector('.tree-file[title="'+file+'"] .file-icon')!.getAttribute('data-type')).toBe(type);
  expect(f.document.querySelector('.tree-file[title="src/main.ts"] .change-status')!.textContent).toBe('M'); expect(f.document.querySelector('.tree-file[title="src/new.py"] .change-status')!.textContent).toBe('U'); expect(f.document.querySelector('.tree-file[title="README.md"] .change-status')).toBeNull();
  const search=f.document.querySelector('.file-search input') as HTMLInputElement; search.value='src/main'; search.dispatchEvent(new f.document.defaultView!.Event('input')); await vi.waitFor(()=>expect(f.document.querySelector('details[data-filter-directory="src"] .directory-git-status')!.textContent).toBe('2')); expect(f.document.querySelector('.tree-file .change-status')!.textContent).toBe('M');
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); const changedFolder=f.document.querySelector('summary[title="src"]')!.parentElement!; changedFolder.setAttribute('open',''); changedFolder.dispatchEvent(new f.document.defaultView!.Event('toggle')); await vi.waitFor(()=>expect(f.document.querySelector('.change-file[title="src/main.ts"]')).not.toBeNull()); expect(f.document.querySelector('.change-file[title="src/main.ts"] .file-icon')!.getAttribute('data-type')).toBe('typescript'); f.document.body.replaceChildren();
});

test.each(['files','changes'])("%s tree renders right-side line counts and preserves complete cached directory totals during filtering", async mode => {
  const nodes = [{name:'src',path:'src',directory:true,changes:3,additions:9,deletions:4,lineStatsIncomplete:true},{name:'main.ts',path:'src/main.ts',directory:false,index:'M',worktree:'M',additions:2,deletions:1},{name:'new.py',path:'src/new.py',directory:false,index:'?',worktree:'?',untracked:true,additions:7,deletions:3},{name:'binary.bin',path:'src/binary.bin',directory:false,index:' ',worktree:'M'},{name:'clean.md',path:'clean.md',directory:false}];
  const f = client(null,'','http://localhost/workspace/token?path=/project&list='+mode,async url => ({ok:true,json:async()=>url.searchParams.get('api')==='file'||url.searchParams.get('api')==='diff'?{html:'content'}:{entries:[nodes[0],nodes[4]],preloaded:nodes,total:2,totalChanges:3,page:0,totalPages:1,repository:true}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  const summary = f.document.querySelector('summary[title="src"]')!;
  expect(summary.querySelector('.tree-line-stats')!.textContent).toBe('+9−4'); expect(summary.getAttribute('aria-label')).toContain('目录累计增加 9 行，删除 4 行'); expect(summary.querySelector('.tree-line-stats')!.getAttribute('title')).toContain('部分文件');
  expect(summary.querySelector('.tree-git-meta .directory-git-status')!.textContent).toBe('3');
  expect(summary.querySelector('.tree-git-meta')!.firstElementChild!.classList.contains('tree-line-stats')).toBe(true); expect(summary.querySelector('.tree-git-meta')!.lastElementChild!.classList.contains('directory-git-status')).toBe(true);
  const folder = summary.parentElement!; folder.setAttribute('open',''); folder.dispatchEvent(new f.document.defaultView!.Event('toggle'));
  await vi.waitFor(()=>expect(f.document.querySelector('[data-file-path="src/main.ts"]')).not.toBeNull());
  const file = f.document.querySelector('[data-file-path="src/main.ts"]')!;
  expect(file.querySelector('.tree-line-stats .line-additions')!.textContent).toBe('+2'); expect(file.querySelector('.tree-line-stats .line-deletions')!.textContent).toBe('−1'); expect(file.querySelector('.tree-git-meta .change-status')!.textContent).toBe('M'); expect(file.getAttribute('aria-label')).toContain('增加 2 行，删除 1 行');
  expect(file.querySelector('.tree-git-meta')!.firstElementChild!.classList.contains('tree-line-stats')).toBe(true); expect(file.querySelector('.tree-git-meta')!.lastElementChild!.classList.contains('change-status')).toBe(true);
  expect(f.document.querySelector('[data-file-path="src/binary.bin"] .tree-line-stats')!.textContent).toBe('—'); expect(f.document.querySelector('[data-file-path="clean.md"] .tree-line-stats')).toBeNull();
  const input = f.document.querySelector('.file-search input') as HTMLInputElement; input.value='src/main'; input.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelector('details[data-filter-directory="src"] .tree-line-stats')!.textContent).toBe('+9−4'));
  expect(f.document.querySelectorAll('[data-file-path]')).toHaveLength(1); expect(f.document.querySelector('[data-file-path] .tree-line-stats')!.textContent).toBe('+2−1');
  expect(f.document.querySelector('[data-file-path] .tree-git-meta')!.lastElementChild!.classList.contains('change-status')).toBe(true);
  f.document.body.replaceChildren();
});

test.each(['files','changes'])("%s filtered tree uses server directory line totals rather than only matched files", async mode => {
  const f=client(null,'','http://localhost/workspace/token?path=/project&list='+mode,async url=>({ok:true,json:async()=>url.searchParams.has('query')?{entries:[{name:'main.ts',path:'src/lib/main.ts',directory:false,index:' ',worktree:'M',additions:2,deletions:1}],directoryChanges:[{path:'src',changes:10,additions:120,deletions:20},{path:'src/lib',changes:5,additions:80,deletions:15}],truncated:false}:{entries:[],total:0,totalChanges:10,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); const input=f.document.querySelector('.file-search input') as HTMLInputElement; input.value='src/lib/main'; input.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelector('details[data-filter-directory="src"] .tree-line-stats')!.textContent).toBe('+120−20')); expect(f.document.querySelector('details[data-filter-directory="src/lib"] .tree-line-stats')!.textContent).toBe('+80−15'); expect(f.document.querySelector('[data-file-path] .tree-line-stats')!.textContent).toBe('+2−1'); f.document.body.replaceChildren();
});

test("directory toggles suppress incidental selection without blocking filename selection", async () => {
  const f = client(null,'',undefined,async () => ({ok:true,json:async()=>({entries:[{name:'src',path:'src',directory:true},{name:'file.ts',path:'file.ts',directory:false}],total:2,totalChanges:0,page:0,totalPages:1})}));
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const summary = f.document.querySelector('summary') as HTMLElement, filename = f.document.querySelector('.tree-file span') as HTMLElement;
  const press = (target: HTMLElement, button = 0) => { const event = new f.document.defaultView!.Event('mousedown',{bubbles:true,cancelable:true}); Object.assign(event,{button}); target.dispatchEvent(event); return event; };
  expect(press(summary.querySelector<HTMLElement>('span')!).defaultPrevented).toBe(true); expect(summary.focus).toHaveBeenCalledWith({preventScroll:true});
  expect(summary.classList.contains('is-pointer-focused')).toBe(true);
  const key = (value: string) => { const event = new f.document.defaultView!.Event('keydown',{bubbles:true,cancelable:true}); Object.assign(event,{key:value}); summary.dispatchEvent(event); return event; };
  key('c'); expect(summary.classList.contains('is-pointer-focused')).toBe(true);
  expect(key('Tab').defaultPrevented).toBe(false); expect(summary.classList.contains('is-pointer-focused')).toBe(false);
  expect(press(filename).defaultPrevented).toBe(false); expect(press(summary,2).defaultPrevented).toBe(false);
  f.document.body.replaceChildren();
});

test.each(['files','changes'])("selecting a %s filename does not open it or discard the selection", async mode => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  if (mode === 'changes') { (f.document.querySelector('[data-list=changes]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  const button = f.document.querySelector(mode === 'files'?'.tree-file':'.change-file') as HTMLButtonElement;
  const containsNode = vi.fn((node: Node) => node === button);
  const selection = {isCollapsed:false,containsNode} as unknown as Selection; f.document.defaultView!.getSelection = () => selection;
  const click = () => { const event = new f.document.defaultView!.Event('click',{bubbles:true,cancelable:true}); Object.assign(event,{button:0,detail:1}); button.dispatchEvent(event); };
  const calls = f.fetcher.mock.calls.length; click();
  expect(f.files.dataset.view).toBe('list'); expect(f.fetcher.mock.calls).toHaveLength(calls); expect(containsNode).toHaveBeenCalledWith(button,true); expect(f.document.defaultView!.getSelection()).toBe(selection);
  containsNode.mockReturnValue(false); click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.files.dataset.view).toBe('content'); expect(f.document.querySelector('.content-body')!.textContent).toBe(mode === 'files'?'file:all':'diff:all'); f.document.body.replaceChildren();
});

test("keyboard filename activation is not blocked by an existing text selection", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.document.defaultView!.getSelection = () => ({isCollapsed:false,containsNode:()=>true} as unknown as Selection);
  const event = new f.document.defaultView!.Event('click',{bubbles:true,cancelable:true}); Object.assign(event,{button:0,detail:0});
  f.document.querySelector('.tree-file')!.dispatchEvent(event); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.files.dataset.view).toBe('content'); f.document.body.replaceChildren();
});

test("language icon families cover source aliases and distinguish C/C++ headers", async () => {
  const groups = {cpp:['c','cc','cpp','cxx','c++','C','ixx','cppm'],'cpp-header':['h','hh','hpp','hxx','h++','H','inl','inc'],python:['py','pyw','pyi'],typescript:['ts','tsx','mts','cts','d.ts'],javascript:['js','jsx','mjs','cjs'],json:['json','jsonc','json5'],markdown:['md','markdown','mdx','mdown','mkd','mkdn']};
  const nodes = Object.values(groups).flat().map(extension => ({name:'sample.'+extension,path:'sample.'+extension,directory:false}));
  const f = client(null,'',undefined,async () => ({ok:true,json:async()=>({entries:nodes,total:nodes.length,totalChanges:0,page:0,totalPages:1})}));
  await vi.waitFor(()=>expect(f.document.querySelectorAll('.tree-file')).toHaveLength(nodes.length));
  for (const [type,extensions] of Object.entries(groups)) {
    const icons = extensions.map(extension => f.document.querySelector('.tree-file[data-file-path="sample.'+extension+'"] .file-icon')!);
    for (const icon of icons) { expect(icon.getAttribute('data-type')).toBe(type); expect(icon.innerHTML).toBe(icons[0]!.innerHTML); expect(icon.getAttribute('aria-hidden')).toBe('true'); expect(icon.getAttribute('viewBox')).toBe('0 0 24 24'); expect(icon.getAttribute('stroke')).toBe('none'); expect(icon.getAttribute('stroke-linecap')).toBe('butt'); expect(icon.getAttribute('stroke-linejoin')).toBe('miter'); expect(icon.querySelector('text')).toBeNull(); expect(icon.textContent).toBe(''); }
  }
  for(const type of ['javascript','typescript','markdown','cpp','cpp-header']) {
    const icon = f.document.querySelector('.file-icon[data-type='+type+']')!;
    expect(icon.querySelector('rect')).toBeNull(); expect(icon.querySelector('path')).not.toBeNull();
  }
  const source=f.document.querySelector('.file-icon[data-type=cpp]')!,header=f.document.querySelector('.file-icon[data-type=cpp-header]')!;
  expect(source.querySelector('path')!.getAttribute('d')).not.toBe(header.querySelector('path')!.getAttribute('d')); expect(source.innerHTML).not.toBe(header.innerHTML);
  expect(f.document.querySelector('.file-icon[data-type=python]')!.querySelectorAll('path')[1]!.getAttribute('fill')).toContain('--file-icon-secondary'); f.document.body.replaceChildren();
});

test.each([
  {mode:'files',root:'/project',selected:'src/lib/main.ts'},
  {mode:'changes',root:'/project',selected:'src/lib/main.ts'},
  {mode:'files',root:'D:/project',selected:'SRC\\LIB\\MAIN.TS'},
  {mode:'changes',root:'D:/project',selected:'SRC\\LIB\\MAIN.TS'},
])("$mode directory guides follow the current path in loaded and filtered trees with root=$root",async({mode,root,selected})=>{
  const nodes=[{name:'src',path:'src',directory:true},{name:'lib',path:'src/lib',directory:true},{name:'src-extra',path:'src-extra',directory:true},...['src/lib/main.ts','src/lib/other.ts','src-extra/third.ts','root.ts'].map(path=>({name:path.split('/').pop(),path,directory:false,index:' ',worktree:'M'}))];
  const f=client(null,'',undefined,async url=>({ok:true,json:async()=>['file','diff'].includes(url.searchParams.get('api')!)?{html:'content'}:{entries:nodes.filter(item=>!item.path.includes('/')),preloaded:nodes,total:3,totalChanges:4,page:0,totalPages:1,repository:true}}),root);
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  if(mode==='changes'){(f.document.querySelector('[data-list=changes]') as HTMLElement).click();await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));}
  const files=f.files as typeof f.files & {openFile(path:string,kind:string):void};
  const directory=(path:string,filtered=false)=>f.document.querySelector('details['+(filtered?'data-filter-directory':'data-directory')+'="'+path+'"]')!;
  expect(f.document.querySelector('.is-current-path')).toBeNull();files.openFile(selected,mode==='files'?'file':'diff');await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  expect(directory('src').classList.contains('is-current-path')).toBe(true);expect(directory('src-extra').classList.contains('is-current-path')).toBe(false);
  directory('src').setAttribute('open','');directory('src').dispatchEvent(new f.document.defaultView!.Event('toggle'));
  await vi.waitFor(()=>expect(directory('src/lib').classList.contains('is-current-path')).toBe(true));
  const search=f.document.querySelector('.file-search input') as HTMLInputElement;search.value='src/lib/other.ts';search.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(directory('src/lib',true).classList.contains('is-current-path')).toBe(true));expect(directory('src',true).classList.contains('is-current-path')).toBe(true);
  expect(f.document.querySelector('.file-navigation [aria-current=true]')).toBeNull();
  files.openFile('root.ts',mode==='files'?'file':'diff');await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));expect(f.document.querySelector('.file-navigation .is-current-path')).toBeNull();
  search.value='';search.dispatchEvent(new f.document.defaultView!.Event('input'));expect(f.document.querySelector('.file-navigation .is-current-path')).toBeNull();
  files.openFile(selected,mode==='files'?'file':'diff');expect(directory('src').classList.contains('is-current-path')).toBe(true);expect(directory('src/lib').classList.contains('is-current-path')).toBe(true);
  const before=f.history.length;(f.document.querySelector('[data-pane=chat]') as HTMLElement).click();(f.document.querySelector('[data-pane=files]') as HTMLElement).click();
  expect(directory('src/lib').classList.contains('is-current-path')).toBe(true);expect(f.history.length).toBe(before+2);f.document.body.replaceChildren();
});

test.each(['files','changes'])("%s trees and tabs prioritize build and project-document icons over generic extensions", async mode => {
  const groups = {
    cmake:['CMakeLists.txt','cmakeLists.TXT','FindFoo.cmake'],make:['Makefile','makefile','GNUmakefile','Makefile.am','Makefile.in','config.mk','project.mak'],
    gn:['.gn','BUILD.gn','config.gni'],ninja:['build.ninja','rules.ninja'],bazel:['BUILD','BUILD.bazel','WORKSPACE','WORKSPACE.bazel','MODULE.bazel','defs.bzl'],
    license:['LICENSE','license.md','LICENSE-MIT','COPYING','Copying.txt'],agents:['AGENTS.md','agents.MD'],readme:['README.md','Readme.md','README.zh.md','readme','README.rst'],
    shell:['build.sh','script.ps1'],html:['index.html','index.htm'],markdown:['notes.md'],file:['READMEfoo','LICENSEfoo','__proto__','constructor'],
  };
  const nodes = Object.values(groups).flat().map(name => ({name,path:name,directory:false,index:' ',worktree:'M'}));
  const f = client(null,'',undefined,async url => ({ok:true,json:async()=>url.searchParams.get('api')==='file'||url.searchParams.get('api')==='diff'?{html:'content'}:{entries:nodes,preloaded:nodes,total:nodes.length,totalChanges:nodes.length,page:0,totalPages:1,repository:true}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  if (mode==='changes') { (f.document.querySelector('[data-list=changes]') as HTMLElement).click(); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); }
  const selector = mode==='files'?'.tree-file':'.change-file';
  for (const [type,names] of Object.entries(groups)) {
    const shapes = names.map(name => {
      const svg = f.document.querySelector(selector+'[title="'+name+'"] .file-icon')!;
      expect(svg.getAttribute('data-type')).toBe(type); expect(svg.querySelector('text')).toBeNull();
      expect(svg.getAttribute('aria-hidden')).toBe('true'); return svg.innerHTML;
    });
    expect(new Set(shapes).size).toBe(1);
    const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
    files.openFile(names[0]!,mode==='files'?'file':'diff'); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
    const tab = f.document.querySelector('.file-tab.is-active .file-icon')!;
    expect(tab.getAttribute('data-type')).toBe(type); expect(tab.innerHTML).toBe(shapes[0]);
  }
  const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
  files.openFile('docs\\Readme.md','file'); expect(f.document.querySelector('.file-tab.is-active .file-icon')!.getAttribute('data-type')).toBe('readme');
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); f.document.body.replaceChildren();
});

test.each([{mode:'files',preloaded:true},{mode:'files',preloaded:false},{mode:'changes',preloaded:true},{mode:'changes',preloaded:false}])("filtered $mode directories keep full counts with preloaded=$preloaded", async ({mode,preloaded}) => {
  const directories=[{name:'src',path:'src',directory:true,changes:5},{name:'lib',path:'src/lib',directory:true,changes:3}],files=['src/lib/selected.ts','src/lib/another.ts','src/lib/new.ts','src/outside-one.ts','src/outside-two.ts'].map(path=>({name:path.split('/').pop(),path,directory:false,index:'M',worktree:'M'}));
  const f=client(null,'',undefined,async url=>({ok:true,json:async()=>({entries:url.searchParams.has('query')?[files[0]]:[directories[0]],...(preloaded?{preloaded:[...directories,...files]}:{}),directoryChanges:directories.map(({path,changes})=>({path,changes})),total:1,totalChanges:5,page:0,totalPages:1,repository:true})}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));if(mode==='changes'){(f.document.querySelector('[data-list=changes]') as HTMLElement).click();await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));}
  const search=f.document.querySelector('.file-search input') as HTMLInputElement;search.value='selected';search.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelector('details[data-filter-directory=src] .directory-git-status')!.textContent).toBe('5'));expect(f.document.querySelector('details[data-filter-directory="src/lib"] .directory-git-status')!.textContent).toBe('3');
  expect(f.document.querySelectorAll(mode==='files'?'.tree-file':'.change-file')).toHaveLength(1);f.document.body.replaceChildren();
});

test.each([true,false])("ignored items stay readable and filtered ancestors stay gray with preloaded=%s", async preloaded => {
  const nodes = [{name:'build',path:'build',directory:true,ignored:true},{name:'main.py',path:'build/main.py',directory:false,ignored:true},{name:'src',path:'src',directory:true},{name:'debug.log',path:'src/debug.log',directory:false,ignored:true}];
  const f = client(null,'',undefined,async url => ({ok:true,json:async()=>url.searchParams.get('api')==='file'?{html:'ignored file content'}:{entries:url.searchParams.has('query')?nodes.filter(item=>item.path.includes(url.searchParams.get('query')!)):url.searchParams.get('entry')==='build'?[nodes[1]]:nodes.filter(item=>item.directory),...(preloaded?{preloaded:nodes}:{}),ignoredPaths:['build','build/main.py','src/debug.log'],total:2,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('summary[title=build]')!.classList.contains('is-git-ignored')).toBe(true); expect(f.document.querySelector('summary[title=src]')!.classList.contains('is-git-ignored')).toBe(false);
  const build=f.document.querySelector('summary[title=build]')!.parentElement!; build.setAttribute('open',''); build.dispatchEvent(new f.document.defaultView!.Event('toggle'));
  await vi.waitFor(()=>expect(f.document.querySelector('.tree-file[data-file-path="build/main.py"]')).not.toBeNull());
  const file=f.document.querySelector<HTMLButtonElement>('.tree-file[data-file-path="build/main.py"]')!; expect(file.classList.contains('is-git-ignored')).toBe(true); expect(file.disabled).toBe(false); expect(file.getAttribute('aria-label')).toContain('Git 已忽略'); expect(file.querySelector('.change-status')).toBeNull();
  file.click(); await vi.waitFor(()=>expect(f.document.querySelector('.content-body')!.textContent).toBe('ignored file content'));
  const search=f.document.querySelector('.file-search input') as HTMLInputElement; search.value='main.py'; search.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelector('details[data-filter-directory=build] summary')!.classList.contains('is-git-ignored')).toBe(true));
  search.value='debug.log'; search.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelector('details[data-filter-directory=src] summary')).not.toBeNull()); expect(f.document.querySelector('details[data-filter-directory=src] summary')!.classList.contains('is-git-ignored')).toBe(false);
  f.document.body.replaceChildren();
});

test("changed-file previews jump to their existing Diff tab and reuse both readers and the selected scope", async () => {
  const change={path:'renamed.ts',originalPath:'old.ts',index:'R',worktree:' ',untracked:false,conflict:false};
  const f=client(null,'renamed.ts',undefined,async url=>({ok:true,json:async()=>['file','diff'].includes(url.searchParams.get('api') || '')?{html:url.searchParams.get('api')+':'+(url.searchParams.get('mode') || 'all'),rawUrl:'http://localhost/workspace/token?api=raw',canViewFile:true,change}:{entries:[],total:0,page:0,totalPages:1,totalChanges:0}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); const fileReader=f.document.querySelector('.content-body')!.firstElementChild;
  (f.document.querySelector('.file-changes') as HTMLElement).click(); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); expect(f.fetcher.mock.calls.at(-1)![0].searchParams.get('original')).toBe('old.ts'); expect(f.document.querySelectorAll('.file-tab')).toHaveLength(2);
  const select=f.document.querySelector('select')!; for(const option of select.querySelectorAll('option'))option.toggleAttribute('selected',option.value==='staged'); select.dispatchEvent(new f.document.defaultView!.Event('change')); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  const diffReader=f.document.querySelector('.content-body')!.firstElementChild, order=[...f.document.querySelectorAll<HTMLElement>('.file-tab')].map(row=>row.dataset.key), calls=f.fetcher.mock.calls.length;
  (f.document.querySelector('.file-content') as HTMLElement).click(); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); expect(f.document.querySelector('.content-body')!.firstElementChild).toBe(fileReader);
  (f.document.querySelector('.file-changes') as HTMLElement).click(); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); expect(f.history.state!.route.tab?.mode).toBe('staged'); expect(f.document.querySelector('.content-body')!.firstElementChild).toBe(diffReader); expect([...f.document.querySelectorAll<HTMLElement>('.file-tab')].map(row=>row.dataset.key)).toEqual(order); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("clean files have no Diff shortcut and Git errors remain visible without replacing their content", async () => {
  const f=client(null,'file.ts',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='file'?{html:'readable file',gitError:'Git 服务不可用'}:{entries:[{name:'file.ts',path:'file.ts',directory:false}],total:1,page:0,totalPages:1,totalChanges:0,gitError:'Git 服务不可用'}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); expect(f.document.querySelector('.file-changes')).toBeNull(); expect(f.document.querySelector('.content-body')!.textContent).toBe('readable file'); expect(f.document.querySelector('.launch-hint')!.textContent).toContain('Git 服务不可用'); expect(f.document.querySelector('.file-navigation .error')!.textContent).toContain('Git 服务不可用'); f.document.body.replaceChildren();
});

test("opening existing file and Diff tabs normalizes Windows path case and brings their complete tab into view", async () => {
  const f=client(null,'',undefined,undefined,'C:/project'); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); const files=f.files as typeof f.files & {openFile(path:string,kind:string):void};
  for(const [path,kind] of [['src/file.ts','file'],['src/file.ts','diff'],['other.ts','file'],['last.ts','file']]){files.openFile(path,kind);await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));}
  const bar=f.document.querySelector('.file-tabs') as HTMLElement; let left=200; Object.defineProperties(bar,{clientWidth:{get:()=>200},clientHeight:{get:()=>40},scrollWidth:{get:()=>400},scrollLeft:{get:()=>left,set:(value:number)=>{left=Math.max(0,Math.min(200,value));}}}); bar.getBoundingClientRect=()=>({left:0,right:200} as DOMRect);
  for(const [index,row] of [...bar.querySelectorAll<HTMLElement>('.file-tab')].entries())row.getBoundingClientRect=()=>({left:index*100-left,right:(index+1)*100-left} as DOMRect);
  const order=[...bar.querySelectorAll<HTMLElement>('.file-tab')].map(row=>row.dataset.key), calls=f.fetcher.mock.calls.length;
  files.openFile('SRC/FILE.TS','file'); expect(left).toBe(0); expect(f.history.state!.route.tab?.path).toBe('src/file.ts'); files.openFile('SRC/FILE.TS','diff'); expect(f.history.state!.route.tab?.kind).toBe('diff'); expect([...bar.querySelectorAll<HTMLElement>('.file-tab')].map(row=>row.dataset.key)).toEqual(order); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test.each([[true,'src/'],[true,'src'+String.fromCharCode(92)],[false,'src/'],[false,'src'+String.fromCharCode(92)]])("address suggestions match complete paths and selecting a candidate opens the current tab with cached=%s query=%s", async (cached,query) => {
  const nodes=[{name:'main.ts',path:'src/lib/main.ts',directory:false},{name:'main.ts',path:'docs/main.ts',directory:false},{name:'other.ts',path:'src2/other.ts',directory:false}];
  const f=client(null,'',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='address'?{entries:nodes.filter(item=>item.path.includes(url.searchParams.get('query') || 'no-query')),truncated:false}:url.searchParams.get('api')==='file'?{html:'opened:'+url.searchParams.get('entry')}:{entries:[],...(cached?{preloaded:nodes}:{}),total:0,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));(f.document.querySelector('.new-tab') as HTMLElement).click();const key=(f.document.querySelector('.file-tab.is-active') as HTMLElement).dataset.key;
  const input=f.document.querySelector('.workspace-address input') as HTMLInputElement;input.value=query as string;input.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelectorAll('.address-option')).toHaveLength(1));expect(f.document.querySelector('.address-option')!.textContent).toBe('src/lib/main.ts');expect(input.getAttribute('aria-expanded')).toBe('true');
  (f.document.querySelector('.address-option') as HTMLElement).click();await vi.waitFor(()=>expect(f.history.state!.route.tab).toMatchObject({kind:'file',path:'src/lib/main.ts'}));
  await vi.waitFor(()=>expect(f.document.querySelector('.content-body')!.textContent).toBe('opened:src/lib/main.ts'));expect((f.document.querySelector('.file-tab.is-active') as HTMLElement).dataset.key).toBe(key);expect(f.document.querySelectorAll('.file-tab')).toHaveLength(1);
  expect(f.fetcher.mock.calls.filter(([url])=>url.searchParams.get('api')==='address')).toHaveLength(cached?0:1);f.document.body.replaceChildren();
});

test.each([['config.custom','config.custom'],['src/main.ts','src/main.ts'],['src'+String.fromCharCode(92)+'main.ts','src/main.ts'],['src/lib'+String.fromCharCode(92)+'main.ts','src/lib/main.ts'],['missing.ts',undefined],['src',undefined]])("direct address %s opens only an exact full-path match or otherwise a web page", async (value, exact) => {
  const f=client(null,'',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='address'?{exact,entries:[],truncated:false}:url.searchParams.get('api')==='file'?{html:'reader'}:{entries:[],total:0,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));(f.document.querySelector('.new-tab') as HTMLElement).click();(f.document.querySelector('[data-launch=file]') as HTMLElement).click();
  (f.document.querySelector('.workspace-address input') as HTMLInputElement).value=value!;submitAddress(f.document);await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  expect(f.history.state!.route.tab).toMatchObject(exact?{kind:'file',path:exact}:{kind:'web',path:'https://'+value+'/'});expect(f.document.querySelectorAll('.file-tab')).toHaveLength(1);
  expect(f.fetcher.mock.calls.find(([url])=>url.searchParams.get('api')==='address')![0].searchParams.get('entry')).toBe(value!.replaceAll(String.fromCharCode(92),'/'));f.document.body.replaceChildren();
});

test("Enter does not implicitly select an unselected partial candidate, while arrow keys and Escape control the list", async () => {
  const nodes=[{name:'one.ts',path:'src/one.ts',directory:false},{name:'two.ts',path:'src/two.ts',directory:false}];
  const f=client(null,'',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='address'?{entries:nodes,exact:undefined,truncated:false}:url.searchParams.get('api')==='file'?{html:'reader'}:{entries:[],preloaded:nodes,total:0,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));(f.document.querySelector('.new-tab') as HTMLElement).click();let input=f.document.querySelector('.workspace-address input') as HTMLInputElement;
  const key=(value:string)=>input.dispatchEvent(Object.assign(new f.document.defaultView!.Event('keydown'),{key:value}));
  input.value='src';input.dispatchEvent(new f.document.defaultView!.Event('input'));expect(f.document.querySelectorAll('.address-option[aria-selected=true]')).toHaveLength(0);key('Enter');
  await vi.waitFor(()=>expect(f.history.state!.route.tab).toMatchObject({kind:'web',path:'https://src/'}));
  input=f.document.querySelector('.workspace-address input') as HTMLInputElement;input.value='src';input.dispatchEvent(new f.document.defaultView!.Event('input'));key('ArrowUp');expect(f.document.querySelector('.address-option[aria-selected=true]')!.textContent).toBe('src/two.ts');key('ArrowDown');expect(f.document.querySelector('.address-option[aria-selected=true]')!.textContent).toBe('src/one.ts');
  key('Escape');expect(input.getAttribute('aria-expanded')).toBe('false');expect(input.value).toBe('src');key('ArrowDown');key('Enter');
  await vi.waitFor(()=>expect(f.history.state!.route.tab).toMatchObject({kind:'file',path:'src/one.ts'}));f.document.body.replaceChildren();
});

test("address search discards stale responses and a pending exact lookup cannot overwrite new input", async () => {
  let resolveOld!: (value:WorkspaceResponse)=>void, resolveLookup!: (value:WorkspaceResponse)=>void;
  const f=client(null,'',undefined,async url=>url.searchParams.get('api')==='address'&&url.searchParams.get('query')==='old'?new Promise(resolve=>{resolveOld=resolve;}):url.searchParams.get('api')==='address'&&!url.searchParams.has('query')?new Promise(resolve=>{resolveLookup=resolve;}):{ok:true,json:async()=>url.searchParams.get('api')==='address'?{entries:[{name:'new.ts',path:'new/new.ts',directory:false}],truncated:false}:{entries:[],total:0,totalChanges:0,page:0,totalPages:1}});
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));(f.document.querySelector('.new-tab') as HTMLElement).click();const input=f.document.querySelector('.workspace-address input') as HTMLInputElement;
  input.value='old';input.dispatchEvent(new f.document.defaultView!.Event('input'));await vi.waitFor(()=>expect(resolveOld).toBeTypeOf('function'));
  input.value='new';input.dispatchEvent(new f.document.defaultView!.Event('input'));await vi.waitFor(()=>expect(f.document.querySelector('.address-option')!.textContent).toBe('new/new.ts'));
  resolveOld({ok:true,json:async()=>({entries:[{path:'old/old.ts',name:'old.ts',directory:false}],truncated:false})});await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));expect(f.document.querySelector('.address-option')!.textContent).toBe('new/new.ts');
  submitAddress(f.document);await vi.waitFor(()=>expect(resolveLookup).toBeTypeOf('function'));input.value='different';input.dispatchEvent(new f.document.defaultView!.Event('input'));resolveLookup({ok:true,json:async()=>({exact:'new/new.ts',entries:[],truncated:false})});
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));expect(f.history.state!.route.tab?.kind).toBe('new');expect(input.value).toBe('different');f.document.body.replaceChildren();
});

test("non-file Windows URL paths with query strings or colons still navigate as web addresses", async () => {
  const f=client(null,'',undefined,undefined,'D:/project');await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  for(const value of ['example.invalid/view?redirect=https://target.invalid','example.invalid/path:segment']){(f.document.querySelector('.new-tab') as HTMLElement).click();const reads=f.fetcher.mock.calls.length;(f.document.querySelector('.workspace-address input') as HTMLInputElement).value=value;submitAddress(f.document);expect(f.history.state!.route.tab).toMatchObject({kind:'web',path:'https://'+value});expect(f.fetcher.mock.calls).toHaveLength(reads+1);expect(f.fetcher.mock.calls.at(-1)![0].searchParams.get('api')).toBe('web-title');}
  f.document.body.replaceChildren();
});

test("address matches literal hash filenames before treating a hash as a file anchor", async () => {
  const paths=['src/name#literal.custom','src/file.ts'];
  const f=client(null,'',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='address'?{exact:paths.find(path=>path===url.searchParams.get('entry')),entries:[],truncated:false}:url.searchParams.get('api')==='file'?{html:'<pre><span id="L1">reader</span></pre>'}:{entries:[],total:0,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));(f.document.querySelector('.new-tab') as HTMLElement).click();
  for(const value of ['src/name#literal.custom','src/file.ts#L1']){const input=f.document.querySelector('.workspace-address input') as HTMLInputElement;input.value=value;submitAddress(f.document);await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));}
  expect(f.history.state!.route.tab).toMatchObject({kind:'file',path:'src/file.ts'});expect(f.document.querySelector('.workspace-anchor')!.id).toBe('L1');expect(f.fetcher.mock.calls.some(([url])=>url.searchParams.get('api')==='file'&&url.searchParams.get('entry')==='src/name#literal.custom')).toBe(true);f.document.body.replaceChildren();
});

test("address matching reports failures without silently navigating and ignores input-method confirmation", async () => {
  const f=client(null,'',undefined,async url=>({ok:url.searchParams.get('api')!=='address',json:async()=>url.searchParams.get('api')==='address'?{error:'匹配服务不可用'}:{entries:[],total:0,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));(f.document.querySelector('.new-tab') as HTMLElement).click();const input=f.document.querySelector('.workspace-address input') as HTMLInputElement;
  input.value='src';input.dispatchEvent(new f.document.defaultView!.Event('input'));await vi.waitFor(()=>expect(f.document.querySelector('.address-options-status.error')!.textContent).toContain('匹配服务不可用'));
  const reads=f.fetcher.mock.calls.length;input.dispatchEvent(Object.assign(new f.document.defaultView!.Event('keydown'),{key:'Enter',isComposing:true}));expect(f.fetcher.mock.calls).toHaveLength(reads);input.dispatchEvent(new f.document.defaultView!.Event('compositionstart'));submitAddress(f.document);expect(f.fetcher.mock.calls).toHaveLength(reads);input.dispatchEvent(new f.document.defaultView!.Event('compositionend'));submitAddress(f.document);
  await vi.waitFor(()=>expect(f.document.querySelector('.launch-hint')!.textContent).toContain('匹配服务不可用'));expect(f.history.state!.route.tab?.kind).toBe('new');expect(input.getAttribute('aria-busy')).toBeNull();f.document.body.replaceChildren();
});

test("new tabs open a launchpad and project paths without starting terminal requests", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const calls = f.fetcher.mock.calls.length;
  (f.document.querySelector(".new-tab") as HTMLElement).click();
  expect(f.history.state!.route.tab?.kind).toBe("new"); expect(f.document.querySelectorAll(".launch-actions button")).toHaveLength(3);
  expect(f.fetcher.mock.calls).toHaveLength(calls);
  const input = f.document.querySelector(".workspace-address input") as HTMLInputElement;
  input.value = "/outside/private.txt"; submitAddress(f.document);
  expect(f.document.querySelector(".launch-hint")!.textContent).toContain("当前项目"); expect(f.fetcher.mock.calls).toHaveLength(calls);
  input.value = "javascript:alert(1)"; submitAddress(f.document); expect(f.fetcher.mock.calls).toHaveLength(calls);
  input.value = "file:///project/file.ts"; input.dispatchEvent(Object.assign(new f.document.defaultView!.Event("keydown"), { key: "Enter" }));
  await vi.waitFor(() => expect(f.history.state!.route.tab?.kind).toBe("file"));
  expect(f.history.state!.route.tab?.path).toBe("file.ts"); expect(f.fetcher.mock.calls.some(([url]) => url.searchParams.get("api") === "terminal")).toBe(false);
  f.document.body.replaceChildren();
});

test("file and Diff tabs share file-type icons while launch tabs use a window rather than a plus", async () => {
  const f=client(null,'file.ts');await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('.file-tab .file-icon')!.innerHTML).toBe(f.document.querySelector('.tree-file .file-icon')!.innerHTML);
  const files=f.files as typeof f.files & {openFile(path:string,kind:string):void};
  for(const [file,type]of [['source.cpp','cpp'],['header.hpp','cpp-header'],['script.js','javascript'],['page.md','markdown']]){files.openFile(file!,'file');expect(f.document.querySelector('.file-tab.is-active .file-icon')!.getAttribute('data-type')).toBe(type);}
  files.openFile('source.cpp','diff');expect(f.document.querySelector('.file-tab.is-active .file-icon')!.getAttribute('data-type')).toBe('cpp');expect(f.document.querySelector('.file-tab.is-active .tab-diff-badge')!.textContent).toBe('±');
  (f.document.querySelector('.new-tab') as HTMLElement).click();expect(f.document.querySelector('.file-tab.is-active [role=tab] svg')!.innerHTML).not.toBe(f.document.querySelector('.new-tab svg')!.innerHTML);expect(f.document.querySelector('.file-tab.is-active [role=tab] rect')).not.toBeNull();f.document.body.replaceChildren();
});

test("web titles update only the tab label, preserve typed addresses and reuse the cached title", async () => {
  let finish!: (response:WorkspaceResponse)=>void;
  const f=client(null,'file.ts',undefined,async url=>url.searchParams.get('api')==='web-title'?new Promise(resolve=>{finish=resolve;}):{ok:true,json:async()=>url.searchParams.get('api')==='file'?{html:'reader'}:{entries:[],total:0,totalChanges:0,page:0,totalPages:1}});
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));const files=f.files as typeof f.files & {openFile(path:string,kind:string):void};files.openFile('https://example.com/page','web');
  const row=f.document.querySelector('.file-tab.is-active')!,frame=f.document.querySelector('.workspace-frame') as HTMLIFrameElement,icon=row.querySelector('svg'),history=f.history.length,input=f.document.querySelector('.workspace-address input') as HTMLInputElement;
  expect(row.querySelector('.tab-name')!.textContent).toBe('https://example.com/page');input.value='unfinished.example';input.dispatchEvent(new f.document.defaultView!.Event('input'));
  finish({ok:true,json:async()=>({title:'  中文标题 <script>unsafe</script>  '})});await vi.waitFor(()=>expect(row.querySelector('.tab-name')!.textContent).toBe('中文标题 <script>unsafe</script>'));
  expect(row.querySelector('script')).toBeNull();expect(row.querySelector('svg')).toBe(icon);expect(f.document.querySelector('.file-tab.is-active')).toBe(row);expect(input.value).toBe('unfinished.example');expect(f.history.length).toBe(history);expect(frame.title).toContain('中文标题');expect(row.querySelector('.close-tab')!.getAttribute('aria-label')).toContain('中文标题');
  const calls=f.fetcher.mock.calls.length;files.openFile('file.ts','file');files.openFile('https://example.com/page','web');expect(row.querySelector('.tab-name')!.textContent).toContain('中文标题');expect(f.fetcher.mock.calls).toHaveLength(calls);expect(frame.getAttribute('sandbox')).toContain('allow-same-origin');expect(frame.getAttribute('sandbox')).not.toContain('allow-top-navigation');f.document.body.replaceChildren();
});

test("web title failures and empty titles use the URL without replacing the frame and refresh retries", async () => {
  let reads=0;const f=client(null,'',undefined,async url=>({ok:url.searchParams.get('api')!=='web-title'||reads++>0,json:async()=>url.searchParams.get('api')==='web-title'?reads===1?{error:'offline'}:reads===2?{title:'  '}:{title:'Recovered'}:{entries:[],total:0,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));(f.document.querySelector('.new-tab') as HTMLElement).click();(f.document.querySelector('.workspace-address input') as HTMLInputElement).value='https://example.com/path';submitAddress(f.document);
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));const frame=f.document.querySelector('.workspace-frame');expect(f.document.querySelector('.file-tab.is-active .tab-name')!.textContent).toBe('https://example.com/path');
  for(let index=0;index<2;index++){(f.document.querySelector('[aria-label=刷新视图]') as HTMLElement).click();await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));}
  expect(f.document.querySelector('.file-tab.is-active .tab-name')!.textContent).toBe('Recovered');expect(f.document.querySelector('.workspace-frame')).toBe(frame);expect(f.document.querySelector('.content-body .navigation-message.error')).toBeNull();f.document.body.replaceChildren();
});

test("late web titles cannot overwrite another target in the same tab or resurrect closed tabs", async () => {
  const pending=new Map<string,(response:WorkspaceResponse)=>void>();const f=client(null,'',undefined,async url=>url.searchParams.get('api')==='web-title'?new Promise(resolve=>{pending.set(url.searchParams.get('entry')!,resolve);}):{ok:true,json:async()=>({entries:[],total:0,totalChanges:0,page:0,totalPages:1})});
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));(f.document.querySelector('.new-tab') as HTMLElement).click();
  for(const name of ['first','second']){(f.document.querySelector('.workspace-address input') as HTMLInputElement).value='https://example.com/'+name;submitAddress(f.document);}
  pending.get('https://example.com/second')!({ok:true,json:async()=>({title:'Second title'})});await vi.waitFor(()=>expect(f.document.querySelector('.tab-name')!.textContent).toBe('Second title'));
  pending.get('https://example.com/first')!({ok:true,json:async()=>({title:'First title'})});await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));expect(f.document.querySelector('.tab-name')!.textContent).toBe('Second title');
  (f.document.querySelector('.navigation-back') as HTMLElement).click();expect(f.document.querySelector('.tab-name')!.textContent).toBe('First title');
  (f.document.querySelector('.workspace-address input') as HTMLInputElement).value='https://example.com/closed';submitAddress(f.document);(f.document.querySelector('.close-tab') as HTMLElement).click();pending.get('https://example.com/closed')!({ok:true,json:async()=>({title:'Closed title'})});await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));expect(f.document.querySelectorAll('.file-tab')).toHaveLength(0);f.document.body.replaceChildren();
});

test("new tabs and new files insert after the active tab and launch targets replace that slot", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  const keys = () => [...f.document.querySelectorAll<HTMLElement>(".file-tab")].map(row => row.dataset.kind + ':' + (row.querySelector('[role=tab]') as HTMLElement).title);
  for (const name of ["file.ts", "one.ts", "two.ts"]) { files.openFile(name, "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  files.openFile("file.ts", "file"); files.openFile("three.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(keys()).toEqual(["file:file.ts", "file:three.ts", "file:one.ts", "file:two.ts"]);
  const saved = f.document.defaultView!.location.href;
  (f.document.querySelector(".new-tab") as HTMLElement).click();
  const launcher = keys()[2]; expect(launcher).toMatch(/^new:[a-f0-9]{16}$/u);
  expect(keys()).toEqual(["file:file.ts", "file:three.ts", launcher, "file:one.ts", "file:two.ts"]);
  const input = f.document.querySelector(".workspace-address input") as HTMLInputElement; input.value = "four.ts";
  submitAddress(f.document); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(keys()).toEqual(["file:file.ts", "file:three.ts", "file:four.ts", "file:one.ts", "file:two.ts"]);
  f.history.back(); expect(keys()).toEqual(["file:file.ts", "file:three.ts", launcher, "file:one.ts", "file:two.ts"]);
  f.history.forward(); expect(f.history.state!.route.tab?.path).toBe("four.ts");
  f.document.body.replaceChildren(); const restored = client(null, "", saved); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect([...restored.document.querySelectorAll<HTMLElement>(".file-tab")].map(row => row.dataset.kind + ':' + (row.querySelector('[role=tab]') as HTMLElement).title)).toEqual(["file:file.ts", "file:three.ts", "file:one.ts", "file:two.ts"]); restored.document.body.replaceChildren();
});

test("the address bar selects an already open file instead of replacing the launcher with a duplicate", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const preview = f.document.querySelector(".content-body")!.firstElementChild, row = f.document.querySelector(".file-tab");
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  files.openFile("other.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".new-tab") as HTMLElement).click(); const calls = f.fetcher.mock.calls.length, launcher = f.document.querySelector('.file-tab.is-active') as HTMLElement, key = launcher.dataset.key;
  (f.document.querySelector(".workspace-address input") as HTMLInputElement).value = "file.ts";
  submitAddress(f.document); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect([...f.document.querySelectorAll<HTMLElement>(".file-tab")].map(row => row.dataset.kind + ':' + (row.querySelector('[role=tab]') as HTMLElement).title)).toEqual(["file:file.ts", "file:other.ts", "new:"+key]);
  expect(f.document.querySelectorAll('.file-tab')[0]).toBe(row); expect(f.document.querySelector('.file-tab.is-active')).toBe(row); expect(launcher.dataset.key).toBe(key); expect(f.document.querySelector('.content-body')!.firstElementChild).toBe(preview); expect(f.fetcher.mock.calls).toHaveLength(calls+1); expect(f.fetcher.mock.calls.at(-1)![0].searchParams.get('api')).toBe('address');
  f.document.body.replaceChildren();
});

test.each([
  ["example.invalid/docs/file.ts", "web", "https://example.invalid/docs/file.ts"],
  ["www.example.invalid", "web", "https://www.example.invalid/"],
  ["//example.invalid/docs", "web", "https://example.invalid/docs"],
  ["example.invalid:8443/docs", "web", "https://example.invalid:8443/docs"],
  ["localhost:8080/docs", "web", "http://localhost:8080/docs"],
  ["dev.localhost:8080", "web", "http://dev.localhost:8080/"],
  ["127.0.0.1:8080", "web", "http://127.0.0.1:8080/"],
  ["[::1]:8080/docs", "web", "http://[::1]:8080/docs"],
  ["http://example.invalid/docs", "web", "http://example.invalid/docs"],
  ["README.md", "file", "README.md"], ["package.json", "file", "package.json"],
  ["extension-loader.ts", "file", "extension-loader.ts"], ["go.mod", "file", "go.mod"],
  ...['cc','cxx','c++','hh','hxx','h++','ixx','cppm','inl','inc','pyi','pyw','mts','cts','json5','markdown','mdown','mkd','mkdn'].map(extension => ['sample.'+extension,'file','sample.'+extension]),
  ["docs/file.ts", "file", "docs/file.ts"], ["./example.invalid", "file", "example.invalid"],
])("address %s detects files or completes a safe web protocol", async (address, kind, target) => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".new-tab") as HTMLElement).click();
  (f.document.querySelector(".workspace-address input") as HTMLInputElement).value = address;
  submitAddress(f.document); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.history.state!.route.tab).toMatchObject({ kind, path: target }); expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1); f.document.body.replaceChildren();
});

test("launch shortcuts retain exact file matching and keep unsafe addresses out of frames", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".new-tab") as HTMLElement).click();
  const input = f.document.querySelector(".workspace-address input") as HTMLInputElement, go = () => submitAddress(f.document);
  (f.document.querySelector('[data-launch=web]') as HTMLElement).click();
  for (const value of ["javascript:alert(1)", "data:text/html,hello", "https://user:secret@example.invalid/", "//user@example.invalid/", "localhost/terminal/Abcd1234"]) { input.value = value; go(); expect(f.document.querySelector("iframe")).toBeNull(); expect(f.history.state!.route.tab?.kind).toBe("new"); }
  input.value = "intranet:8080/docs"; go(); expect(f.history.state!.route.tab?.path).toBe("https://intranet:8080/docs");
  (f.document.querySelector(".new-tab") as HTMLElement).click(); (f.document.querySelector('[data-launch=file]') as HTMLElement).click();
  (f.document.querySelector(".workspace-address input") as HTMLInputElement).value = "example.invalid"; submitAddress(f.document);
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(f.history.state!.route.tab).toMatchObject({ kind: "file", path: "example.invalid" });
  (f.document.querySelector('.new-tab') as HTMLElement).click(); const row = f.document.querySelector('.file-tab.is-active') as HTMLElement, key = row.dataset.key;
  (f.document.querySelector('[data-launch=file]') as HTMLElement).click(); (f.document.querySelector('.workspace-address input') as HTMLInputElement).value = 'https://intranet:8080/docs'; submitAddress(f.document);
  expect(f.history.state!.route.tab).toMatchObject({ kind: 'web', path: 'https://intranet:8080/docs' }); expect((f.document.querySelector('.file-tab.is-active') as HTMLElement).dataset.key).toBe(key); f.document.body.replaceChildren();
});

test("terminal launch reuses the new tab instance and preserves neighboring order", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".new-tab") as HTMLElement).click(); const instance = f.history.state!.route.tab!.path;
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ url: "http://localhost/terminal/Abcd1234" }) }));
  (f.document.querySelector('[data-launch=terminal]') as HTMLElement).click(); await vi.waitFor(() => expect(f.document.querySelector(".workspace-frame")).not.toBeNull());
  const frame=f.document.querySelector('.workspace-frame') as HTMLIFrameElement;expect(frame.referrerPolicy).toBe('no-referrer');expect(frame.getAttribute('sandbox')).toBeNull();expect(frame.getAttribute('allow')).toBeNull();
  expect(f.history.state!.route.tab).toMatchObject({ kind: "terminal", path: instance });
  expect([...f.document.querySelectorAll<HTMLElement>(".file-tab")].map(row => row.dataset.kind + ':' + (row.querySelector('[role=tab]') as HTMLElement).title)).toEqual(["file:file.ts", "terminal:" + instance]);
  expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "terminal").map(([url]) => url.searchParams.get("instance"))).toEqual([instance]); f.document.body.replaceChildren();
});

test("web tabs retain their isolated iframe across file switches and URL restoration rejects unsafe web targets", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".new-tab") as HTMLElement).click(); const input = f.document.querySelector(".workspace-address input") as HTMLInputElement;
  input.value = "https://example.invalid/document"; submitAddress(f.document);
  const frame = f.document.querySelector(".workspace-frame") as HTMLIFrameElement; expect(frame.getAttribute("sandbox")!.split(" " )).toEqual(expect.arrayContaining(["allow-scripts","allow-same-origin","allow-forms","allow-popups","allow-popups-to-escape-sandbox","allow-downloads","allow-modals","allow-storage-access-by-user-activation"])); expect(frame.getAttribute("sandbox")).not.toContain("allow-top-navigation"); expect(frame.referrerPolicy).toBe("strict-origin-when-cross-origin"); expect(frame.getAttribute("allow")).toContain("fullscreen"); expect(frame.getAttribute("allow")).toContain("clipboard-write"); expect(frame.getAttribute("allow")).not.toContain("clipboard-read");
  expect(f.document.querySelector(".content-toolbar a")!.getAttribute("rel")).toBe("noopener noreferrer");
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(frame.isConnected).toBe(true); expect(frame.hidden).toBe(true);
  (f.document.querySelector('.file-tab [title="https://example.invalid/document"]') as HTMLElement).click(); expect(f.document.querySelector(".workspace-frame")).toBe(frame); expect(frame.hidden).toBe(false);
  const url = f.document.defaultView!.location.href; f.document.body.replaceChildren(); const restored = client(null, "", url);
  await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0)); expect(restored.history.state!.route.tab?.kind).toBe("web"); expect(restored.document.querySelector("iframe")!.getAttribute("sandbox")).toContain("allow-same-origin"); expect(restored.document.querySelector("iframe")!.getAttribute("sandbox")).not.toContain("allow-top-navigation"); restored.document.body.replaceChildren();
  for (const path of ["javascript:alert(1)", "https://user:secret@example.invalid/", "http://localhost/terminal/Abcd1234"]) {
    const bad = new URL("http://localhost/workspace/token?path=/project&kind=web"); bad.searchParams.set("entry", path); const blocked = client(null, "", bad.toString());
    expect(blocked.document.querySelector(".workspace-notice")!.textContent).toContain("无法还原"); expect(blocked.document.querySelector("iframe")).toBeNull(); blocked.document.body.replaceChildren();
  }
});

test("address navigation keeps a stable tab and restores cached file and web views with Back and Forward", async () => {
  const f = client(null, "file.ts"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const key = (f.document.querySelector('.file-tab') as HTMLElement).dataset.key, row = f.document.querySelector('.file-tab'), preview = f.document.querySelector('.content-body')!.firstElementChild;
  const content = f.document.querySelector('.content-body') as HTMLElement; content.scrollTop = 220; content.scrollLeft = 30;
  const address = () => f.document.querySelector('.workspace-address input') as HTMLInputElement;
  const go = async (value: string) => { address().value = value; address().dispatchEvent(new f.document.defaultView!.Event('input')); submitAddress(f.document); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); };
  expect([...f.document.querySelector('.workspace-address')!.children].slice(0, 2).map(e => e.getAttribute('aria-label'))).toEqual(['后退', '前进']);
  await go('https://example.invalid/first'); const first = f.document.querySelector('.workspace-frame') as HTMLIFrameElement;
  await go('example.invalid/second'); const frames = [...f.document.querySelectorAll<HTMLIFrameElement>('.workspace-frame')], second = frames.find(frame => !frame.hidden)!;
  expect(frames).toHaveLength(2); expect(first.hidden).toBe(true); expect(second.src).toBe('https://example.invalid/second');
  expect(f.document.querySelectorAll('.file-tab')).toHaveLength(1); expect(f.document.querySelector('.file-tab')).toBe(row); expect((row as HTMLElement).dataset.key).toBe(key);
  const reads = f.fetcher.mock.calls.length;
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe('https://example.invalid/first'); expect(first.hidden).toBe(false); expect(second.hidden).toBe(true); expect(address().value).toBe('https://example.invalid/first');
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); expect(content.firstElementChild).toBe(preview); expect([content.scrollTop, content.scrollLeft]).toEqual([220, 30]); expect(address().value).toBe('file.ts');
  (f.document.querySelector('.navigation-forward') as HTMLElement).click(); (f.document.querySelector('.navigation-forward') as HTMLElement).click(); expect(second.hidden).toBe(false); expect(f.fetcher.mock.calls).toHaveLength(reads);
  const url = f.document.defaultView!.location.href; f.document.body.replaceChildren(); const restored = client(null, '', url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelectorAll('.file-tab')).toHaveLength(1); expect((restored.document.querySelector('.file-tab') as HTMLElement).dataset.key).toBe(key); expect((restored.document.querySelector('.workspace-address input') as HTMLInputElement).value).toBe('https://example.invalid/second'); restored.document.body.replaceChildren();
});

test("navigation buttons follow file anchors and tab switches without reloading content", async () => {
  const f = client(null, 'file.ts', undefined, async url => ({ ok: true, json: async () => ['tree','changes'].includes(url.searchParams.get('api')!) ? { entries: [], total: 0, totalPages: 1, repository: true } : { html: '<pre class="code"><span id="L1">one</span><span id="L2">two</span></pre>' } }));
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const preview = f.document.querySelector('.content-body')!.firstElementChild;
  for (const hash of ['#L1', '#L2']) { (f.document.querySelector('.workspace-address input') as HTMLInputElement).value = hash; submitAddress(f.document); }
  expect(f.document.querySelector('.workspace-anchor')!.id).toBe('L2');
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void }; files.openFile('other.ts', 'file'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const reads = f.fetcher.mock.calls.length;
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe('file.ts'); expect(f.document.querySelector('.content-body')!.firstElementChild).toBe(preview);
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); expect(f.document.querySelector('.workspace-anchor')!.id).toBe('L1'); expect((f.document.querySelector('.workspace-address input') as HTMLInputElement).value).toBe('file.ts#L1');
  (f.document.querySelector('.navigation-forward') as HTMLElement).click(); expect(f.document.querySelector('.workspace-anchor')!.id).toBe('L2');
  (f.document.querySelector('.navigation-forward') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe('other.ts'); expect(f.fetcher.mock.calls).toHaveLength(reads); f.document.body.replaceChildren();
});

test("a URL already open elsewhere still navigates the current tab and closing it releases all its cached frames", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  files.openFile('https://example.invalid/first','web'); const other = f.document.querySelector('.workspace-frame') as HTMLIFrameElement, otherKey = (f.document.querySelector('.file-tab') as HTMLElement).dataset.key;
  files.openFile('file.ts','file'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const current = f.document.querySelector('.file-tab.is-active') as HTMLElement, key = current.dataset.key;
  for (const path of ['https://example.invalid/first', 'https://example.invalid/second']) { (f.document.querySelector('.workspace-address input') as HTMLInputElement).value = path; submitAddress(f.document); }
  const frames = [...f.document.querySelectorAll<HTMLIFrameElement>('.workspace-frame')].filter(frame => frame !== other); expect(frames).toHaveLength(2); expect(current.dataset.key).toBe(key); expect(f.document.querySelectorAll('.file-tab')).toHaveLength(2);
  (current.querySelector('.close-tab') as HTMLElement).click(); expect((f.document.querySelector('.file-tab.is-active') as HTMLElement).dataset.key).toBe(otherKey); expect(other.isConnected).toBe(true); expect(other.hidden).toBe(false); expect(frames.every(frame => !frame.isConnected)).toBe(true);
  (f.document.querySelector('.new-tab') as HTMLElement).click(); const launcher = f.document.querySelector('.file-tab.is-active') as HTMLElement, launcherKey = launcher.dataset.key;
  (f.document.querySelector('.workspace-address input') as HTMLInputElement).value = 'https://example.invalid/first'; submitAddress(f.document);
  expect((f.document.querySelector('.file-tab.is-active') as HTMLElement).dataset.key).toBe(launcherKey); expect(f.document.querySelectorAll('.file-tab')).toHaveLength(2); expect(other.hidden).toBe(true);
  (launcher.querySelector('.close-tab') as HTMLElement).click(); expect(other.hidden).toBe(false); f.document.body.replaceChildren();
});

test("submitting a cached web destination clears its old unsubmitted draft", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector('.new-tab') as HTMLElement).click();
  const enter = (value: string) => { const input = f.document.querySelector('.workspace-address input') as HTMLInputElement; input.value = value; input.dispatchEvent(new f.document.defaultView!.Event('input')); input.dispatchEvent(Object.assign(new f.document.defaultView!.Event('keydown'), { key: 'Enter' })); };
  const first = 'https://example.invalid/first', second = 'https://example.invalid/second';
  enter(first); enter(second); const frame = [...f.document.querySelectorAll<HTMLIFrameElement>('.workspace-frame')].find(frame => !frame.hidden)!;
  const input = f.document.querySelector('.workspace-address input') as HTMLInputElement; input.value = first; input.dispatchEvent(new f.document.defaultView!.Event('input'));
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); enter(second);
  expect(f.history.state!.route.tab?.path).toBe(second); expect((f.document.querySelector('.workspace-address input') as HTMLInputElement).value).toBe(second); expect(frame.hidden).toBe(false); expect(f.document.querySelectorAll('.file-tab')).toHaveLength(1); expect(f.document.querySelectorAll('.workspace-address button')).toHaveLength(2); expect(f.document.querySelector('.workspace-address input')!.nextElementSibling!.getAttribute('role')).toBe('listbox'); f.document.body.replaceChildren();
});

test("queued events from an old address field cannot select another matching tab", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  files.openFile('https://example.invalid/first', 'web'); const oldInput = f.document.querySelector('.workspace-address input') as HTMLInputElement;
  files.openFile('https://example.invalid/second', 'web'); files.openFile('https://example.invalid/third', 'web');
  oldInput.value = 'https://example.invalid/second'; oldInput.dispatchEvent(new f.document.defaultView!.Event('input')); oldInput.dispatchEvent(Object.assign(new f.document.defaultView!.Event('keydown'), { key: 'Enter' }));
  expect(f.history.state!.route.tab?.path).toBe('https://example.invalid/third'); expect((f.document.querySelector('.workspace-address input') as HTMLInputElement).value).toBe('https://example.invalid/third'); f.document.body.replaceChildren();
});

test("composition confirmation does not submit the address until a normal Enter", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  files.openFile('https://example.invalid/first', 'web'); const input = f.document.querySelector('.workspace-address input') as HTMLInputElement; input.value = 'https://example.invalid/second';
  input.dispatchEvent(Object.assign(new f.document.defaultView!.Event('keydown'), { key: 'Enter', isComposing: true })); expect(f.history.state!.route.tab?.path).toBe('https://example.invalid/first');
  input.dispatchEvent(Object.assign(new f.document.defaultView!.Event('keydown'), { key: 'Enter', isComposing: false })); expect(f.history.state!.route.tab?.path).toBe('https://example.invalid/second'); f.document.body.replaceChildren();
});

test("navigation skips closed tabs in both directions and cannot reopen them at the history boundary", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  for (const path of ['first.ts','middle.ts','last.ts']) { files.openFile(path,'file'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  const keys = () => [...f.document.querySelectorAll<HTMLElement>('.file-tab')].map(row => row.dataset.key);
  (f.document.querySelector('[aria-label="关闭 middle.ts"]') as HTMLElement).click(); const live = keys(), calls = f.fetcher.mock.calls.length;
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe('first.ts'); expect(keys()).toEqual(live);
  (f.document.querySelector('.navigation-forward') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe('last.ts'); expect(keys()).toEqual(live);
  (f.document.querySelector('[aria-label="关闭 first.ts"]') as HTMLElement).click(); const remaining = keys();
  for (let index = 0; index < 3; index++) { (f.document.querySelector('.navigation-back') as HTMLElement).click(); (f.document.querySelector('.navigation-forward') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe('last.ts'); expect(keys()).toEqual(remaining); }
  expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("forward skips a closed-only future and keeps the current open tab", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  for (const path of ['first.ts','middle.ts','last.ts']) { files.openFile(path,'file'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); (f.document.querySelector('.navigation-back') as HTMLElement).click();
  (f.document.querySelector('[aria-label="关闭 middle.ts"]') as HTMLElement).click(); (f.document.querySelector('[aria-label="关闭 last.ts"]') as HTMLElement).click();
  const row = f.document.querySelector('.file-tab'), preview = f.document.querySelector('.content-body')!.firstElementChild, calls = f.fetcher.mock.calls.length;
  (f.document.querySelector('.navigation-forward') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe('first.ts'); expect(f.document.querySelectorAll('.file-tab')).toHaveLength(1); expect(f.document.querySelector('.file-tab')).toBe(row); expect(f.document.querySelector('.content-body')!.firstElementChild).toBe(preview); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("legacy history without tab IDs reuses open cached tabs rather than generating new tabs", async () => {
  const f = client(null,'file.ts'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const row = f.document.querySelector('.file-tab') as HTMLElement, id = row.dataset.key, preview = f.document.querySelector('.content-body')!.firstElementChild;
  (f.document.querySelector('.workspace-address input') as HTMLInputElement).value = 'https://example.invalid/next'; submitAddress(f.document); f.history.back();
  f.history.replaceState({workspace:'http://localhost/workspace/token?path=/project',index:0,route:{pane:'files',listMode:'files',view:'content',tab:{path:'file.ts',kind:'file',mode:'all'}},position:{listScrollTop:0,scrollTop:0,scrollLeft:0}},'', 'http://localhost/workspace/token?path=/project&entry=file.ts');
  f.history.forward();
  for (let index = 0; index < 3; index++) { (f.document.querySelector('.navigation-back') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe('file.ts'); expect(f.document.querySelector('.content-body')!.firstElementChild).toBe(preview); expect(f.document.querySelector('.file-tab')).toBe(row); expect(row.dataset.key).toBe(id); expect(f.document.querySelectorAll('.file-tab')).toHaveLength(1); (f.document.querySelector('.navigation-forward') as HTMLElement).click(); expect(f.history.state!.route.tab?.kind).toBe('web'); }
  f.document.body.replaceChildren();
});

test("address navigation restores only the target reader while retaining layout, both trees and background tabs", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & {openFile(path:string,kind:string):void;renderTabs():void;tabs:Map<string,{key:string;path:string;kind:string;mode:string;scrollTop:number;scrollLeft:number}>;navigationViews:Map<string,{expanded:Set<string>;pages:Map<string,number>;query:string;scrollTop:number;filterScrollTop:number;filterCollapsed:Set<string>}>};
  const app = f.document.querySelector('agentbot-workspace') as HTMLElement & {layout:Record<string,number|boolean>;applyLayout():void;persistHistory():void};
  for (const path of ['first.ts','second.ts','third.ts']) { files.openFile(path,'file'); await vi.waitFor(() => expect(files.controllers.size).toBe(0)); }
  files.openFile('first.ts','file'); const reader = f.document.querySelector('.content-body') as HTMLElement; reader.scrollTop = 160; reader.scrollLeft = 20;
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(files.controllers.size).toBe(0)); files.openFile('second.ts','file'); await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  reader.scrollTop = 540; reader.scrollLeft = 40;
  app.layout = {sidebar:260,chat:310,explorer:200,sidebarCollapsed:true,explorerCollapsed:true}; app.applyLayout();
  const trees = [...files.navigationViews].map(([mode,view]) => { view.expanded.add(mode+'/latest'); view.pages.set('',3); view.filterCollapsed = new Set([mode+'/collapsed']); view.scrollTop = 180; return [mode,view] as const; });
  files.tabs = new Map([...files.tabs].reverse()); files.renderTabs(); const order = [...files.tabs.keys()], background = [...files.tabs.values()].find(tab => tab.path === 'second.ts')!, third = [...files.tabs.values()].find(tab => tab.path === 'third.ts')!;
  third.scrollTop = 260; third.mode = 'staged'; const layout = {...app.layout}, calls = f.fetcher.mock.calls.length;
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  expect(f.history.state!.route.tab?.path).toBe('first.ts'); expect(reader.scrollTop).toBe(160); expect(reader.scrollLeft).toBe(20); expect(f.history.state!.route.listMode).toBe('changes');
  expect(app.layout).toEqual(layout); expect([...files.tabs.keys()]).toEqual(order); expect(files.tabs.get(background.key)).toBe(background); expect(background.scrollTop).toBe(540); expect(background.scrollLeft).toBe(40); expect(third.mode).toBe('staged'); expect(third.scrollTop).toBe(260);
  for (const [mode,view] of trees) { expect(files.navigationViews.get(mode)).toBe(view); expect([...view.expanded]).toEqual([mode+'/latest']); expect([...view.pages]).toEqual([['',3]]); expect([...view.filterCollapsed]).toEqual([mode+'/collapsed']); expect(view.scrollTop).toBe(180); }
  (f.document.querySelector('.navigation-forward') as HTMLElement).click(); await vi.waitFor(() => expect(files.controllers.size).toBe(0)); expect(reader.scrollTop).toBe(540); expect(reader.scrollLeft).toBe(40); expect(app.layout).toEqual(layout); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("native history jumps leave other tab targets unchanged and saved URLs still restore the current layout", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
  files.openFile('first.ts','file'); files.openFile('second.ts','file'); files.openFile('first.ts','file'); files.openFile('second.ts','file'); await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  (f.document.querySelector('.workspace-address input') as HTMLInputElement).value = 'latest.ts'; submitAddress(f.document); await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  (f.document.querySelector('.toggle-sidebar') as HTMLElement).click(); const order = [...f.document.querySelectorAll<HTMLElement>('.file-tab')].map(row => row.dataset.key);
  f.history.go(-2); await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  expect(f.history.state!.route.tab?.path).toBe('first.ts'); expect(f.document.querySelector('.file-tab [title="latest.ts"]')).not.toBeNull(); expect(f.document.querySelector('agentbot-workspace')!.getAttribute('data-sidebar-collapsed')).toBe('true'); expect([...f.document.querySelectorAll<HTMLElement>('.file-tab')].map(row => row.dataset.key)).toEqual(order);
  const url = f.document.defaultView!.location.href; f.document.body.replaceChildren(); const restored = client(null,'',url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.history.state!.route.tab?.path).toBe('first.ts'); expect(restored.document.querySelector('.file-tab [title="latest.ts"]')).not.toBeNull(); expect(restored.document.querySelector('agentbot-workspace')!.getAttribute('data-sidebar-collapsed')).toBe('true'); restored.document.body.replaceChildren();
});

test("navigation buttons disable known empty directions and update after closed tabs or a new history branch", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & {openFile(path:string,kind:string):void;navigationBack:HTMLButtonElement;navigationForward:HTMLButtonElement};
  const back = files.navigationBack, forward = files.navigationForward;
  expect(back.disabled).toBe(true); expect(forward.disabled).toBe(true);
  for (const path of ['first.ts','middle.ts','last.ts']) { files.openFile(path,'file'); await vi.waitFor(() => expect(files.controllers.size).toBe(0)); }
  expect(back.disabled).toBe(false); expect(forward.disabled).toBe(true); back.click(); back.click(); expect(back.disabled).toBe(true); expect(forward.disabled).toBe(false);
  (f.document.querySelector('[aria-label="关闭 middle.ts"]') as HTMLElement).click(); expect(forward.disabled).toBe(false);
  (f.document.querySelector('[aria-label="关闭 last.ts"]') as HTMLElement).click(); expect(forward.disabled).toBe(true); expect(back.disabled).toBe(true);
  files.openFile('branch.ts','file'); await vi.waitFor(() => expect(files.controllers.size).toBe(0)); expect(back.disabled).toBe(false); expect(forward.disabled).toBe(true);
  back.click(); expect(forward.disabled).toBe(false); (f.document.querySelector('.workspace-address input') as HTMLInputElement).value = '#L10'; submitAddress(f.document); expect(forward.disabled).toBe(true); expect(back.disabled).toBe(false); f.document.body.replaceChildren();
});

test("unknown historical entries and cross-origin frame history remain navigable without inventing boundaries", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
  files.openFile('first.ts','file'); files.openFile('last.ts','file'); await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  const state = f.history.state!, url = f.document.defaultView!.location.href; f.document.body.replaceChildren(); const restored = client(state,'',url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect((restored.document.querySelector('.navigation-back') as HTMLButtonElement).disabled).toBe(false); expect((restored.document.querySelector('.navigation-forward') as HTMLButtonElement).disabled).toBe(true); restored.document.body.replaceChildren();
  const web = client(null,'https://example.invalid/initial','http://localhost/workspace/token?path=/project&kind=web'); await vi.waitFor(() => expect(web.files.controllers.size).toBe(0));
  expect((web.document.querySelector('.navigation-back') as HTMLButtonElement).disabled).toBe(false); expect((web.document.querySelector('.navigation-forward') as HTMLButtonElement).disabled).toBe(false); web.document.body.replaceChildren();
});

test("child-only web traversals do not lock navigation while their parent history entry is unchanged", async () => {
  const f = client(null,'https://example.invalid/initial','http://localhost/workspace/token?path=/project&kind=web'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const go = vi.spyOn(f.history,'go').mockImplementation(() => {});
  const back = f.document.querySelector('.navigation-back') as HTMLButtonElement, forward = f.document.querySelector('.navigation-forward') as HTMLButtonElement;
  back.click(); expect(back.disabled).toBe(false); expect(forward.disabled).toBe(false); forward.click(); expect(go).toHaveBeenCalledTimes(2);
  await vi.waitFor(() => expect((f.document.querySelector('agentbot-workspace') as HTMLElement & {historyTraversal?:unknown}).historyTraversal).toBeUndefined()); expect(back.disabled).toBe(false); expect(forward.disabled).toBe(false); go.mockRestore(); f.document.body.replaceChildren();
});

test("a directly opened web tab stays in the workspace when Back reaches its initial boundary", async () => {
  const f = client(null,'https://example.invalid/initial','http://localhost/workspace/token?path=/project&kind=web'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const row = f.document.querySelector('.file-tab'), frame = f.document.querySelector('.workspace-frame') as HTMLIFrameElement;
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); expect(f.files.dataset.view).toBe('content'); expect(f.history.state!.route.tab?.path).toBe('https://example.invalid/initial'); expect(f.document.querySelector('.file-tab')).toBe(row); expect(frame.hidden).toBe(false); expect(f.document.querySelectorAll('.file-tab')).toHaveLength(1); f.document.body.replaceChildren();
});

test("history navigation reveals the complete target tab after restoring an offscreen saved strip position", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  for (const path of ['first.ts','one.ts','two.ts','last.ts']) { files.openFile(path,'file'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  const bar = f.document.querySelector('.file-tabs') as HTMLElement; let left = 200;
  Object.defineProperties(bar,{clientWidth:{get:()=>200},clientHeight:{get:()=>40},scrollWidth:{get:()=>400},scrollLeft:{get:()=>left,set:(value:number)=>{left=Math.max(0,Math.min(200,value));}}});
  bar.getBoundingClientRect = () => ({left:10,right:210} as DOMRect);
  for (const [index,row] of [...bar.querySelectorAll<HTMLElement>('.file-tab')].entries()) row.getBoundingClientRect = () => ({left:10+index*100-left,right:110+index*100-left} as DOMRect);
  files.openFile('first.ts','file'); const preview = f.document.querySelector('.content-body')!.firstElementChild; bar.scrollLeft=200; bar.dispatchEvent(new f.document.defaultView!.Event('scroll')); (f.document.querySelector('agentbot-workspace') as HTMLElement & {persistHistory():void}).persistHistory();
  files.openFile('last.ts','file'); const calls = f.fetcher.mock.calls.length;
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); expect(left).toBe(0); expect(f.history.state!.route.tab?.path).toBe('first.ts'); expect(f.document.querySelector('.content-body')!.firstElementChild).toBe(preview);
  (f.document.querySelector('.navigation-forward') as HTMLElement).click(); expect(left).toBe(200); expect(f.history.state!.route.tab?.path).toBe('last.ts'); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("small project metadata avoids descendant reads and filtering preserves the normal tree and URL query", async () => {
  const nodes = [{ name: "src", path: "src", directory: true }, { name: "match.ts", path: "src/match.ts", directory: false }, { name: "other.ts", path: "src/other.ts", directory: false }];
  const f = client(null, "", undefined, async (url) => ({ ok: true, json: async () => url.searchParams.get("api") === "tree" ? { entries: nodes.slice(0, 1), preloaded: nodes, total: 1, page: 0, totalPages: 1 } : { entries: [], preloaded: [], total: 0, totalChanges: 0, page: 0, totalPages: 1, repository: true } }));
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const normal = f.document.querySelector(".file-navigation")!, src = normal.querySelector("details")!;
  src.open = true; src.dispatchEvent(new f.document.defaultView!.Event("toggle")); await vi.waitFor(() => expect(normal.querySelectorAll(".tree-file")).toHaveLength(2));
  const calls = f.fetcher.mock.calls.length, input = f.document.querySelector(".file-search input") as HTMLInputElement;
  input.value = "match"; input.dispatchEvent(new f.document.defaultView!.Event("input")); await vi.waitFor(() => expect(f.document.querySelectorAll(".tree-file")).toHaveLength(1));
  expect(f.document.querySelector("summary")!.textContent).toBe("src"); expect(f.fetcher.mock.calls).toHaveLength(calls);
  await vi.waitFor(() => expect(decodeURIComponent(f.document.defaultView!.location.hash)).toContain('"query":"match"'));
  input.value = ""; input.dispatchEvent(new f.document.defaultView!.Event("input")); expect(f.document.querySelector(".file-navigation")).toBe(normal); expect(src.open).toBe(true); expect(normal.querySelectorAll(".tree-file")).toHaveLength(2);
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("layout fold buttons and widths survive a copied URL without changing navigation history", async () => {
  const f = client(null, "file.ts"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelectorAll('[role="separator"]')).toHaveLength(3);
  (f.document.querySelector(".toggle-sidebar") as HTMLElement).click(); (f.document.querySelector(".toggle-explorer") as HTMLElement).click();
  const data = JSON.parse(decodeURIComponent(f.document.defaultView!.location.hash.slice(11))); expect(data.layout).toMatchObject({ sidebarCollapsed: true, explorerCollapsed: true }); expect(f.history.length).toBe(1);
  const url = f.document.defaultView!.location.href; f.document.body.replaceChildren(); const restored = client(null, "", url);
  expect(restored.document.querySelector("agentbot-workspace")!.getAttribute("data-sidebar-collapsed")).toBe("true"); expect(restored.files.dataset.explorerCollapsed).toBe("true");
  expect(restored.document.querySelector(".toggle-explorer")!.getAttribute("aria-label")).toBe("展开文件列表"); restored.document.body.replaceChildren();
});

test("header buttons independently fold the left tasks and right file workspace without folding the file tree", async () => {
  const f = client(null,'file.ts'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const header = f.document.querySelector('.workspace-header')!, app = f.document.querySelector('agentbot-workspace') as HTMLElement, left = header.querySelector('.toggle-sidebar') as HTMLButtonElement, right = header.querySelector('.toggle-files') as HTMLButtonElement;
  expect(header.firstElementChild).toBe(left); expect(header.lastElementChild).toBe(right); expect(left.title).toBe('折叠任务侧栏'); expect(right.title).toBe('折叠文件工作区'); expect(right.getAttribute('aria-pressed')).toBe('true');
  const historyLength = f.history.length; right.click(); expect(app.dataset.filesCollapsed).toBe('true'); expect(app.dataset.sidebarCollapsed).toBe('false'); expect(f.files.dataset.explorerCollapsed).toBe('false'); expect(right.title).toBe('展开文件工作区'); expect(right.getAttribute('aria-pressed')).toBe('false');
  left.click(); expect(app.dataset.sidebarCollapsed).toBe('true'); expect(app.dataset.filesCollapsed).toBe('true'); right.click(); expect(app.dataset.filesCollapsed).toBe('false'); expect(app.dataset.sidebarCollapsed).toBe('true'); expect(f.files.dataset.explorerCollapsed).toBe('false'); expect(f.history.length).toBe(historyLength); f.document.body.replaceChildren();
});

test("folding either outer panel retains mounted readers and scaffold scroll positions", async () => {
  const f = client(null,'file.ts'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const app = f.document.querySelector('agentbot-workspace') as HTMLElement, reader = f.document.querySelector('.content-body') as HTMLElement, tasks = f.document.querySelector('workspace-task-list') as HTMLElement;
  Object.defineProperty(reader,'clientHeight',{configurable:true,get:()=>app.dataset.filesCollapsed==='true'?0:600}); Object.defineProperty(tasks,'clientHeight',{configurable:true,get:()=>app.dataset.sidebarCollapsed==='true'?0:600});
  reader.scrollTop = 420; reader.scrollLeft = 30; tasks.scrollTop = 160; const preview = reader.firstElementChild, calls = f.fetcher.mock.calls.length;
  (f.document.querySelector('.toggle-files') as HTMLElement).click(); reader.scrollTop = reader.scrollLeft = 0; expect(f.document.querySelector('workspace-files')).toBe(f.files); expect(reader.firstElementChild).toBe(preview);
  (f.document.querySelector('.toggle-sidebar') as HTMLElement).click(); tasks.scrollTop = 0; (f.document.querySelector('.toggle-files') as HTMLElement).click(); expect(reader.scrollTop).toBe(420); expect(reader.scrollLeft).toBe(30);
  (f.document.querySelector('.toggle-sidebar') as HTMLElement).click(); expect(tasks.scrollTop).toBe(160); expect(f.document.querySelector('workspace-task-list')).toBe(tasks); expect(reader.firstElementChild).toBe(preview); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("right workspace collapse survives URL restoration and navigation without changing its inner tree preference", async () => {
  const f = client(null,'file.ts'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
  (f.document.querySelector('.toggle-explorer') as HTMLElement).click(); files.openFile('second.ts','file'); await vi.waitFor(() => expect(files.controllers.size).toBe(0)); (f.document.querySelector('.toggle-files') as HTMLElement).click();
  f.history.back(); await vi.waitFor(() => expect(files.controllers.size).toBe(0)); expect(f.history.state!.route.tab?.path).toBe('file.ts'); expect(f.document.querySelector('agentbot-workspace')!.getAttribute('data-files-collapsed')).toBe('true');
  const url = f.document.defaultView!.location.href; f.document.body.replaceChildren(); const restored = client(null,'',url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelector('agentbot-workspace')!.getAttribute('data-files-collapsed')).toBe('true'); expect(restored.files.dataset.explorerCollapsed).toBe('true'); expect(restored.document.querySelector('.toggle-files')!.getAttribute('aria-label')).toBe('展开文件工作区');
  (restored.document.querySelector('.toggle-files') as HTMLElement).click(); expect(restored.document.querySelector('agentbot-workspace')!.getAttribute('data-files-collapsed')).toBe('false'); expect(restored.files.dataset.explorerCollapsed).toBe('true'); expect(restored.history.state!.route.tab?.path).toBe('file.ts'); restored.document.body.replaceChildren();
});

test("saved right workspace collapse must be a boolean", async () => {
  const url = 'http://localhost/workspace/token?path=/project#workspace='+encodeURIComponent(JSON.stringify({v:1,layout:{filesCollapsed:'true'}})); const f = client(null,'',url); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('.workspace-notice')!.textContent).toContain('面板折叠状态无效'); expect(f.document.querySelector('agentbot-workspace')!.getAttribute('data-files-collapsed')).toBe('false'); expect(f.files.dataset.view).toBe('list'); f.document.body.replaceChildren();
});

test.each(["file", "diff"])("the explorer toggle belongs to the %s toolbar, not the tab strip, and survives cached switches", async kind => {
  const f = client(null, "", "http://localhost/workspace/token?path=/project&entry=file.ts&kind=" + kind); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const button = f.document.querySelector(".toggle-explorer") as HTMLButtonElement, toolbar = f.document.querySelector(".content-toolbar")!;
  expect(button.closest(".content-toolbar")).toBe(toolbar); expect(f.document.querySelector(".tab-actions .toggle-explorer")).toBeNull(); expect(f.document.querySelectorAll(".tab-actions button")).toHaveLength(1);
  expect(f.files.dataset.fileTab).toBe("true"); expect(f.files.dataset.specialTab).toBe("false");
  const preview = f.document.querySelector(".content-body")!.firstElementChild, requests = f.fetcher.mock.calls.length; button.click(); expect(f.files.dataset.explorerCollapsed).toBe("true");
  (f.document.querySelector(".new-tab") as HTMLElement).click(); expect(f.document.querySelector(".toggle-explorer")).toBeNull(); expect(f.files.dataset.fileTab).toBe("false"); expect(f.files.dataset.specialTab).toBe("true");
  const savedUrl = f.document.defaultView!.location.href;
  const original = [...f.document.querySelectorAll(".file-tab [role=tab]")].find(node => node.getAttribute("title") === "file.ts") as HTMLElement; original.click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector(".toggle-explorer")).toBe(button); expect(button.title).toBe("展开文件列表"); expect(f.files.dataset.explorerCollapsed).toBe("true");
  expect(f.document.querySelector(".content-body")!.firstElementChild).toBe(preview); expect(f.fetcher.mock.calls).toHaveLength(requests);
  button.click(); expect(f.files.dataset.explorerCollapsed).toBe("false"); f.document.body.replaceChildren();
  const restored = client(null, "", savedUrl); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.files.dataset.specialTab).toBe("true"); expect(restored.document.querySelector(".toggle-explorer")).toBeNull();
  (restored.document.querySelector('.file-tab [title="file.ts"]') as HTMLElement).click(); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelector(".content-toolbar .toggle-explorer")!.getAttribute("aria-label")).toBe("展开文件列表"); restored.document.body.replaceChildren();
});

test.each(["web", "terminal"])("%s tabs have no explorer control and do not overwrite the file tab layout preference", async kind => {
  const f = client(null, "file.ts"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".toggle-explorer") as HTMLElement).click(); (f.document.querySelector(".new-tab") as HTMLElement).click();
  if (kind === "terminal") {
    f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ url: "http://localhost/terminal/Abcd1234" }) }));
    (f.document.querySelector('[data-launch="terminal"]') as HTMLElement).click();
  } else {
    (f.document.querySelector(".workspace-address input") as HTMLInputElement).value = "https://example.invalid/";
    submitAddress(f.document);
  }
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(f.files.dataset.specialTab).toBe("true"); expect(f.document.querySelector(".toggle-explorer")).toBeNull();
  expect(f.files.dataset.explorerCollapsed).toBe("true");
  f.document.defaultView!.dispatchEvent(new f.document.defaultView!.Event("resize"));
  (f.document.querySelector('.file-tab [title="file.ts"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector(".content-toolbar .toggle-explorer")!.getAttribute("aria-label")).toBe("展开文件列表"); expect(f.files.dataset.fileTab).toBe("true"); f.document.body.replaceChildren();
});

test("closing the last collapsed file tab restores the initial file browser without a global toggle", async () => {
  const f = client(null, "file.ts"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".toggle-explorer") as HTMLElement).click(); (f.document.querySelector(".close-tab") as HTMLElement).click();
  expect(f.files.dataset.fileTab).toBe("false"); expect(f.files.dataset.specialTab).toBe("false"); expect(f.files.dataset.view).toBe("list");
  expect(f.document.querySelector(".toggle-explorer")).toBeNull(); expect(f.document.querySelector(".tree-file")).not.toBeNull();
  expect(f.files.style.getPropertyValue("--explorer-size")).not.toBe("0px"); f.document.body.replaceChildren();
});

test("locate sits before refresh, is disabled for non-file tabs and keeps the active preview and reading position", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const locate = f.document.querySelector(".locate-current-file") as HTMLButtonElement; expect(locate.nextElementSibling!.classList.contains("refresh")).toBe(true);
  expect(locate.disabled).toBe(true); expect(locate.getAttribute("aria-label")).toBe("在列表中定位当前文件");
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const content = f.document.querySelector(".content-body") as HTMLElement, preview = content.firstElementChild; content.scrollTop = 430;
  const requests = f.fetcher.mock.calls.length; locate.click(); await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false));
  expect(f.fetcher.mock.calls).toHaveLength(requests); expect(content.firstElementChild).toBe(preview); expect(content.scrollTop).toBe(430);
  expect(f.document.querySelector('.tree-file[aria-current="true"]')).not.toBeNull(); expect(f.document.defaultView!.HTMLElement.prototype.focus).toHaveBeenCalledWith({ preventScroll: true });
  const length = f.history.length; locate.click(); await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false)); expect(f.history.length).toBe(length);
  (f.document.querySelector(".new-tab") as HTMLElement).click(); expect(locate.disabled).toBe(true); expect(f.document.querySelector('[aria-current="true"]')).toBeNull(); f.document.body.replaceChildren();
});

test("locate follows paginated parent directories and leaves, centers only the tree and persists the expanded path", async () => {
  const target = "outer/inner/target.ts";
  const response = async (url: URL): Promise<WorkspaceResponse> => ({ ok: true, json: async () => {
    if (url.searchParams.get("api") === "file") return { html: "preview" };
    if (url.searchParams.get("api") === "changes") return { entries: [], total: 0, totalChanges: 0, page: 0, totalPages: 1 };
    const entry = url.searchParams.get("entry") || "", page = Number(url.searchParams.get("page"));
    const entries = entry === "" ? page === 0 ? Array.from({ length: 100 }, (_, index) => ({ name: "early" + index, path: "early" + index, directory: true })) : [{ name: "outer", path: "outer", directory: true }]
      : entry === "outer" ? [{ name: "inner", path: "outer/inner", directory: true }]
      : page === 0 ? Array.from({ length: 100 }, (_, index) => ({ name: "early" + index, path: "outer/inner/early" + index, directory: false })) : [{ name: "target.ts", path: target, directory: false }];
    return { entries, total: entry === "outer" ? 1 : 101, totalPages: entry === "outer" ? 1 : 2, page };
  } });
  const f = client(null, target, undefined, response); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const navigation = f.document.querySelector(".file-navigation") as HTMLElement, content = f.document.querySelector(".content-body") as HTMLElement;
  content.scrollTop = 410; const preview = content.firstElementChild;
  f.document.defaultView!.HTMLElement.prototype.getBoundingClientRect = function(this: HTMLElement) { return { top: this === navigation ? 20 : this.dataset.filePath === target ? 1000 : 0, height: 40 } as DOMRect; };
  const locate = f.document.querySelector(".locate-current-file") as HTMLButtonElement; locate.click();
  await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false));
  expect(f.document.querySelector('.tree-file[data-file-path="' + target + '"]')!.getAttribute("aria-current")).toBe("true");
  expect(navigation.scrollTop).toBe(700); expect(content.scrollTop).toBe(410); expect(content.firstElementChild).toBe(preview);
  for (const path of ["outer", "outer/inner"]) expect(f.document.querySelector('details[data-directory="' + path + '"]')!.hasAttribute("open")).toBe(true);
  expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "file")).toHaveLength(1);
  expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "tree" && url.searchParams.get("page") === "1")).toHaveLength(2);
  await vi.waitFor(() => expect(JSON.parse(f.storage.get('agentbot-workspace-tree:/project')!).trees.files.scrollTop).toBe(700));
  const saved = JSON.parse(f.storage.get('agentbot-workspace-tree:/project')!); expect(saved.trees.files).toMatchObject({ expanded: ["outer", "outer/inner"], scrollTop: 700 }); expect(decodeURIComponent(f.document.defaultView!.location.hash)).not.toContain('"expanded"'); f.document.body.replaceChildren();
});

test("locate clears a hiding filter and reuses small-tree metadata, including case-insensitive Windows paths", async () => {
  const nodes = [{ name: "Src", path: "Src", directory: true }, { name: "Target.ts", path: "Src/Target.ts", directory: false }];
  const f = client(null, "SRC/TARGET.ts", undefined, async url => ({ ok: true, json: async () => url.searchParams.get("api") === "tree" ? { entries: nodes.slice(0, 1), preloaded: nodes, total: 1, page: 0, totalPages: 1 } : url.searchParams.get("api") === "changes" ? { entries: [], total: 0, totalChanges: 0, page: 0, totalPages: 1 } : { html: "preview" } }), String.fromCharCode(68, 58, 92) + "project");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const input = f.document.querySelector(".file-search input") as HTMLInputElement; input.value = "no-match"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
  await vi.waitFor(() => expect(f.document.querySelector(".file-navigation")!.textContent).toContain("没有匹配"));
  const count = f.fetcher.mock.calls.length, locate = f.document.querySelector(".locate-current-file") as HTMLButtonElement; locate.click();
  await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false)); expect(input.value).toBe(""); expect(f.fetcher.mock.calls).toHaveLength(count);
  expect(f.document.querySelector('.tree-file[data-file-path="Src/Target.ts"]')!.getAttribute("aria-current")).toBe("true"); expect(f.document.querySelector('.reveal-message')!.hasAttribute("hidden")).toBe(true);
  await vi.waitFor(() => expect([...f.storage.values()].join('')).toContain('"expanded":["Src"]')); expect(decodeURIComponent(f.document.defaultView!.location.hash)).not.toContain('"expanded"'); f.document.body.replaceChildren();
});

test("locate opens the Git tree for a deleted Diff, reports directory failures and retries without rereading the preview", async () => {
  let fail = true;
  const f = client(null, "", "http://localhost/workspace/token?path=/project&entry=gone/file.ts&kind=diff&mode=staged", async url => {
    if (url.searchParams.get("api") === "diff") return { ok: true, json: async () => ({ html: "diff preview", canViewFile: false }) };
    if (url.searchParams.get("entry") === "gone" && fail) return { ok: false, json: async () => ({ error: "permission denied" }) };
    return { ok: true, json: async () => ({ entries: url.searchParams.get("api") === "tree" ? [] : url.searchParams.get("entry") === "gone" ? [{ path: "gone/file.ts", name: "file.ts", directory: false, index: "D", worktree: " " }] : [{ path: "gone", name: "gone", directory: true, changes: 1 }], total: 1, totalChanges: 1, page: 0, totalPages: 1 }) };
  });
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const preview = f.document.querySelector(".content-body")!.firstElementChild;
  const locate = f.document.querySelector(".locate-current-file") as HTMLButtonElement; locate.click(); await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false));
  expect(f.document.querySelector(".reveal-message")!.textContent).toContain("permission denied"); expect(f.history.state!.route).toMatchObject({ listMode: "changes", tab: { kind: "diff", mode: "staged" } });
  fail = false; (f.document.querySelector(".reveal-message button") as HTMLElement).click(); await vi.waitFor(() => expect(f.document.querySelector('.change-file[aria-current="true"]')).not.toBeNull());
  expect(f.document.querySelector(".content-body")!.firstElementChild).toBe(preview); expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "diff")).toHaveLength(1); f.document.body.replaceChildren();
});

test.each(["switch", "collapse"])("locate ignores a late directory response after a %s action", async action => {
  let finish!: (value: WorkspaceResponse) => void;
  const storage=new Map([['agentbot-workspace-tree:/project',JSON.stringify({v:1,trees:{files:{expanded:[]}}})]]);
  const f = client(null, "src/target.ts", undefined, async url => {
    if (url.searchParams.get("api") === "file") return { ok: true, json: async () => ({ html: url.searchParams.get("entry") }) };
    if (url.searchParams.get("entry") === "src") return new Promise(resolve => { finish = resolve; });
    return { ok: true, json: async () => ({ entries: url.searchParams.get("api") === "changes" ? [] : [{ path: "src", name: "src", directory: true }, { path: "other.ts", name: "other.ts", directory: false }], total: 2, totalChanges: 0, page: 0, totalPages: 1 }) };
  },'/project',storage);
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const locate = f.document.querySelector(".locate-current-file") as HTMLButtonElement; locate.click(); await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  if (action === "switch") (f.document.querySelector('.tree-file[data-file-path="other.ts"]') as HTMLElement).click();
  else { const folder = f.document.querySelector('details[data-directory="src"]') as HTMLDetailsElement; folder.open = false; folder.dispatchEvent(new f.document.defaultView!.Event("toggle")); }
  finish({ ok: true, json: async () => ({ entries: [{ path: "src/target.ts", name: "target.ts", directory: false }], total: 1, page: 0, totalPages: 1 }) });
  await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false));
  expect(f.document.querySelector('.tree-file[aria-current="true"]')!.getAttribute("data-file-path")).toBe(action === "switch" ? "other.ts" : "src/target.ts");
  if (action === "collapse") expect(f.document.querySelector('details[data-directory="src"]')!.hasAttribute("open")).toBe(false);
  expect(f.document.defaultView!.HTMLElement.prototype.focus).not.toHaveBeenCalled(); expect(f.document.querySelector(".reveal-message")!.hasAttribute("hidden")).toBe(true); f.document.body.replaceChildren();
});

test("drag feedback stays on the active separator until its own pointer ends or the workspace unmounts", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const window = f.document.defaultView!, app = f.document.querySelector("agentbot-workspace") as HTMLElement;
  const separator = f.document.querySelector('.workspace-separator[data-panel="sidebar"]') as HTMLElement;
  Object.defineProperty(f.document.querySelector("workspace-task-list"), "getBoundingClientRect", { value: () => ({ width: 200 }) });
  separator.setPointerCapture = vi.fn();
  const pointer = (target: EventTarget, type: string, pointerId: number, clientX = 200) => target.dispatchEvent(Object.assign(new window.Event(type), { button: 0, pointerId, clientX }));
  pointer(separator, "pointerdown", 7);
  expect(separator.setPointerCapture).toHaveBeenCalledWith(7); expect(separator.classList.contains("is-dragging")).toBe(true); expect(app.classList.contains("is-resizing")).toBe(true);
  pointer(window, "pointermove", 8, 900); expect(app.style.getPropertyValue("--sidebar-size")).not.toBe("400px");
  pointer(window, "pointermove", 7, 220); expect(app.style.getPropertyValue("--sidebar-size")).toBe("220px");
  pointer(window, "pointerup", 8); expect(separator.classList.contains("is-dragging")).toBe(true);
  pointer(window, "pointerup", 7); expect(separator.classList.contains("is-dragging")).toBe(false); expect(app.classList.contains("is-resizing")).toBe(false);
  expect(JSON.parse(decodeURIComponent(window.location.hash.slice(11))).layout.sidebar).toBe(220); expect(f.history.length).toBe(1);
  pointer(separator, "pointerdown", 7); pointer(window, "pointercancel", 7); expect(separator.classList.contains("is-dragging")).toBe(false);
  pointer(separator, "pointerdown", 7); f.document.body.replaceChildren(); expect(separator.classList.contains("is-dragging")).toBe(false);
});

test("large file filters ignore superseded responses, report partial results and retry explicit failures", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  let finish!: (value: WorkspaceResponse) => void;
  f.fetcher.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const input = f.document.querySelector(".file-search input") as HTMLInputElement;
  input.value = "old"; input.dispatchEvent(new f.document.defaultView!.Event("input")); await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries: [{ name: "new.ts", path: "src/new.ts", directory: false }], truncated: true }) }));
  input.value = "new"; input.dispatchEvent(new f.document.defaultView!.Event("input")); await vi.waitFor(() => expect(f.document.querySelector('.tree-file[title="src/new.ts"]')).not.toBeNull());
  expect(f.document.querySelector(".file-navigation")!.textContent).toContain("未完整加载");
  finish({ ok: true, json: async () => ({ entries: [{ name: "old.ts", path: "old.ts", directory: false }] }) }); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('.tree-file[title="old.ts"]')).toBeNull();
  f.fetcher.mockImplementationOnce(async () => ({ ok: false, json: async () => ({ error: "permission denied" }) }));
  input.value = "blocked"; input.dispatchEvent(new f.document.defaultView!.Event("input")); await vi.waitFor(() => expect(f.document.querySelector(".file-navigation")!.textContent).toContain("permission denied"));
  expect(f.document.querySelector('.file-navigation [aria-label="重试"]')).not.toBeNull(); f.document.body.replaceChildren();
});

test("filter URLs retain their query while local state restores collapsed results without changing the normal tree", async () => {
  const nodes = [{ name: "src", path: "src", directory: true }, { name: "match.ts", path: "src/match.ts", directory: false }];
  const response = async (url: URL) => ({ ok: true, json: async () => url.searchParams.get("api") === "tree"
    ? { entries: url.searchParams.has("query") ? nodes.slice(1) : nodes.slice(0, 1), preloaded: nodes, total: 1, page: 0, totalPages: 1 }
    : { entries: [], preloaded: [], total: 0, totalChanges: 0, page: 0, totalPages: 1, repository: true } });
  const f = client(null, "", undefined, response); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const input = f.document.querySelector(".file-search input") as HTMLInputElement; input.value = "match"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
  await vi.waitFor(() => expect(f.document.querySelector("details[data-filter-directory]")).not.toBeNull());
  const result = f.document.querySelector("details[data-filter-directory]") as HTMLDetailsElement; result.open = false; result.dispatchEvent(new f.document.defaultView!.Event("toggle"));
  await vi.waitFor(() => expect(f.storage.get('agentbot-workspace-tree:/project')).toContain('"filterCollapsed":["src"]'));
  const url = f.document.defaultView!.location.href; expect(decodeURIComponent(url)).not.toContain('"filterCollapsed"'); f.document.body.replaceChildren(); const restored = client(null, "", url, response,'/project',f.storage);
  await vi.waitFor(() => expect(restored.document.querySelector("details[data-filter-directory]")).not.toBeNull());
  expect((restored.document.querySelector("details[data-filter-directory]") as HTMLDetailsElement).open).toBe(false);
  const clear = restored.document.querySelector(".file-search input") as HTMLInputElement; clear.value = ""; clear.dispatchEvent(new restored.document.defaultView!.Event("input"));
  expect(restored.document.querySelector("details[data-directory]")!.hasAttribute("open")).toBe(false); restored.document.body.replaceChildren();
});

test("opens the Git change list from its URL and restores it without changing the default file-list route", async () => {
  const f = client(null, "", "http://localhost/workspace/token?path=/project&list=changes");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.history.state!.route).toMatchObject({ pane: "files", listMode: "changes", view: "list", tab: null });
  expect(f.document.querySelector('[data-list="changes"]')!.getAttribute("aria-pressed")).toBe("true");
  expect(f.document.querySelector(".change-file")).not.toBeNull(); expect(f.document.querySelector(".tree-file")).toBeNull();
  expect(f.fetcher.mock.calls.map(([url]) => url.searchParams.get("api"))).toEqual(["changes"]);
  (f.document.querySelector('[data-list="files"]') as HTMLElement).click();
  expect(f.history.state!.route.listMode).toBe("files"); expect(new URL(f.document.defaultView!.location.href).searchParams.has("list")).toBe(false);
  await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
  f.history.back(); expect(f.history.state!.route.listMode).toBe("changes");
  const url = f.document.defaultView!.location.href; f.document.body.replaceChildren();
  const restored = client(null, "", url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.history.state!.route).toMatchObject({ listMode: "changes", view: "list", tab: null });
  expect(restored.document.querySelector(".change-file")).not.toBeNull(); restored.document.body.replaceChildren();
});

test("keeps file headers above the reader and independent explorer, with an active tab and empty-state caption", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const tabs = f.document.querySelector(".file-tabs")!, toolbar = f.document.querySelector(".content-toolbar")!;
  const layout = f.document.querySelector(".file-layout")!, main = f.document.querySelector(".file-main")!, explorer = f.document.querySelector(".file-explorer")!;
  expect(tabs.parentElement!.className).toBe("file-tab-strip"); expect(tabs.parentElement!.parentElement).toBe(f.files); expect(toolbar.parentElement).toBe(f.files);
  expect(layout.firstElementChild).toBe(main); expect(main.nextElementSibling!.getAttribute("role")).toBe("separator"); expect(main.nextElementSibling!.nextElementSibling).toBe(explorer);
  expect(main.querySelector(".content-body")).not.toBeNull(); expect(main.querySelector(".file-toolbar")).toBeNull();
  expect(explorer.querySelector(".file-navigation")).not.toBeNull(); expect(explorer.querySelector(".file-list-switch")).not.toBeNull();
  expect(tabs.querySelector(".file-tabs-placeholder")!.textContent).toBe("文件预览");
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(tabs.querySelector(".file-tabs-placeholder")).toBeNull(); expect(tabs.querySelectorAll(".file-tab.is-active")).toHaveLength(1);
  expect(tabs.querySelector(".is-active [role=tab]")!.getAttribute("aria-selected")).toBe("true");
  expect(toolbar.querySelector(".content-refresh")).not.toBeNull();
  (f.document.querySelector(".close-tab") as HTMLElement).click(); expect(tabs.querySelector(".file-tabs-placeholder")!.textContent).toBe("文件预览");
  f.document.body.replaceChildren();
});

test("mounts real custom elements, deduplicates file/Diff tabs and keeps the chat scaffold disabled", async () => {
  const f = client();
  await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
  expect(f.document.querySelector("workspace-task-list")!.textContent).toContain("任务列表将在后续接入");
  expect(f.document.querySelector("textarea")!.hasAttribute("disabled")).toBe(true);
  const treeIcon = f.document.querySelector('.file-toolbar [data-list="files"] svg')!;
  const paneIcon = f.document.querySelector('.workspace-nav button[data-pane="files"] svg')!;
  expect(treeIcon.querySelectorAll("rect")).toHaveLength(3);
  expect(paneIcon.querySelectorAll("rect")).toHaveLength(0); expect(treeIcon.innerHTML).not.toBe(paneIcon.innerHTML);
  for (const control of f.document.querySelectorAll(".icon-control")) {
    expect(control.getAttribute("aria-label")).toBeTruthy(); expect(control.getAttribute("title")).toBeTruthy();
    expect(control.querySelector("svg")!.getAttribute("aria-hidden")).toBe("true");
    expect(control.querySelector("svg")!.getAttribute("focusable")).toBe("false");
  }
  expect(f.document.querySelector(".count-badge")!.textContent).toBe("1");
  expect(f.document.querySelector('[data-list="changes"]')!.getAttribute("aria-label")).toBe("未提交改动，1 个");
  expect(f.document.querySelector(".workspace-status")!.textContent).toBe("main");
  (f.document.querySelector(".tree-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelector(".content-body")!.textContent).toBe("file:all"));
  (f.document.querySelector(".tree-file") as HTMLElement).click(); expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelector(".change-file")).not.toBeNull());
  expect(f.document.querySelector(".change-status")!.textContent).toBe("M");
  expect(f.document.querySelector(".change-status")!.getAttribute("title")).toBe("已暂存 · 修改 / 未暂存 · 修改");
  expect(f.document.querySelector(".change-file")!.getAttribute("aria-label")).toContain("file.ts · 已暂存 · 修改 / 未暂存 · 修改");
  (f.document.querySelector(".change-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelector(".content-body")!.textContent).toBe("diff:all"));
  expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2);
  const select = f.document.querySelector("select")!;
  for (const option of select.querySelectorAll("option")) option.toggleAttribute("selected", option.getAttribute("value") === "staged");
  select.dispatchEvent(new f.document.defaultView!.Event("change"));
  await vi.waitFor(() => expect(f.document.querySelector(".content-body")!.textContent).toBe("diff:staged"));
  (f.document.querySelector('[data-pane="chat"]') as HTMLElement).click(); expect(f.document.querySelector("agentbot-workspace")!.getAttribute("data-pane")).toBe("chat");
  (f.document.querySelector('[data-pane="files"]') as HTMLElement).click(); expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2);
  for (const close of f.document.querySelectorAll(".close-tab")) (close as HTMLElement).click();
  expect(f.document.querySelectorAll(".file-tab")).toHaveLength(0); f.document.body.replaceChildren();
});

test("surfaces file and Git errors and ignores a late response after closing the tab", async () => {
  const f = client(); await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
  let resolve!: (value: { ok: boolean; json(): Promise<{ html: string }> }) => void;
  f.fetcher.mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
  (f.document.querySelector(".tree-file") as HTMLElement).click(); (f.document.querySelector(".close-tab") as HTMLElement).click();
  resolve({ ok: true, json: async () => ({ html: "stale" }) }); await new Promise((done) => setTimeout(done, 0));
  expect(f.document.querySelector(".content-body")!.textContent).not.toContain("stale");
  f.fetcher.mockImplementationOnce(async () => ({ ok: false, json: async () => ({ error: "permission denied" }) }));
  (f.document.querySelector(".tree-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelector(".content-body")!.textContent).toContain("permission denied"));
  f.fetcher.mockImplementationOnce(async () => { throw new TypeError("Failed to fetch"); });
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelector(".file-navigation")!.textContent).toContain("网络不可用"));
  expect(f.document.querySelector(".file-navigation button")!.getAttribute("aria-label")).toBe("重试"); f.document.body.replaceChildren();
});

test("navigates continuous Diff blocks, including bottom-clamped targets, while preserving history and cached tabs", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const fileIcon = f.document.querySelector(".tree-file svg")!.innerHTML;
  const content = f.document.querySelector(".content-body") as HTMLElement, prototype = f.document.defaultView!.HTMLElement.prototype;
  Object.defineProperty(content, "scrollHeight", { get: () => 3_200 });
  prototype.getBoundingClientRect = function(this: HTMLElement) { const top = this === content ? 20 : 20 + Number(this.dataset.top) - content.scrollTop; return { top, bottom: top + 20 } as DOMRect; };
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const rows = [["L1", "context", 0], ["D2", "deletion", 800], ["L2", "addition", 820], ["L3", "addition", 840], ["L4", "context", 860], ["D5", "deletion", 1_600], ["L5", "context", 1_620], ["L6", "addition", 2_900]];
  const html = '<pre class="code git-diff"><code>' + rows.map(([id, kind, top]) => '<span class="line diff-' + kind + '" id="' + id + '" data-top="' + top + '">line</span>').join("") + "</code></pre>";
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ html, canViewFile: true }) }));
  (f.document.querySelector(".change-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const previous = () => f.document.querySelector(".diff-previous") as HTMLButtonElement, next = () => f.document.querySelector(".diff-next") as HTMLButtonElement;
  expect(previous().disabled).toBe(true); expect(next().disabled).toBe(false); expect(previous().nextElementSibling).toBe(next()); expect(next().nextElementSibling!.tagName).toBe("SELECT");
  expect(previous().getAttribute("aria-label")).toBe("上一处改动"); expect(next().getAttribute("title")).toBe("下一处改动");
  expect(content.scrollTop).toBe(530); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D2");
  const first = f.document.getElementById("D2")!.getBoundingClientRect(), last = f.document.getElementById("L3")!.getBoundingClientRect();
  expect((first.top + last.bottom) / 2).toBe(content.getBoundingClientRect().top + content.clientHeight / 2);
  const file = f.document.querySelector(".file-content")!; expect(file.querySelectorAll("svg path")).toHaveLength(2); expect(file.querySelector("svg")!.innerHTML).not.toBe(fileIcon);
  const calls = f.fetcher.mock.calls.length; content.scrollLeft = 35;
  next().click(); expect(content.scrollTop).toBe(1_310); expect(content.scrollLeft).toBe(35); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D5");
  expect(previous().disabled).toBe(false); expect(next().disabled).toBe(false); expect(f.history.state!.route).toMatchObject({ tab: { hash: "#D5" } });
  next().click(); expect(content.scrollTop).toBe(2_600); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("L6"); expect(next().disabled).toBe(true); expect(previous().disabled).toBe(false);
  previous().click(); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D5"); expect(next().disabled).toBe(false);
  previous().click(); expect(content.scrollTop).toBe(530); f.history.back(); expect(content.scrollTop).toBe(1_310); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D5");
  content.scrollTop = 1_000; content.dispatchEvent(new f.document.defaultView!.Event("scroll")); expect(previous().disabled).toBe(false); expect(next().disabled).toBe(false);
  previous().click(); expect(content.scrollTop).toBe(530); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D2"); expect(f.fetcher.mock.calls).toHaveLength(calls);
  const url = new URL(f.document.defaultView!.location.href), saved = JSON.parse(decodeURIComponent(url.hash.slice(11))); expect(saved.tabs[0]).toMatchObject({ hash: "#D2", scrollTop: 530, scrollLeft: 35 });
  const node = content.firstElementChild; (file as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(f.document.querySelector(".diff-next")).toBeNull();
  (f.document.querySelector('.file-tab [aria-label="查看改动 file.ts"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.firstElementChild).toBe(node); expect(content.scrollTop).toBe(530); expect(previous().disabled).toBe(true); expect(next().disabled).toBe(false); expect(f.fetcher.mock.calls).toHaveLength(calls + 1); f.document.body.replaceChildren();
});

test.each(["files", "chat"])("centers the first Diff block on a fresh %s route once the reader is visible", async (pane) => {
  const url = "http://localhost/workspace/token?path=/project&entry=file.ts&kind=diff&pane=" + pane;
  const f = client(null, "", url, async (input) => ({ ok: true, json: async () => input.searchParams.get("api") === "diff"
    ? { html: '<pre class="git-diff"><code><span class="line diff-context" id="L1" data-top="0">context</span><span class="line diff-deletion" id="D80" data-top="800">before</span><span class="line diff-addition" id="L80" data-top="820">after</span></code></pre>', canViewFile: true }
    : { entries: [], total: 0, totalChanges: 0, page: 0, totalPages: 1, repository: true } }));
  const content = f.document.querySelector(".content-body") as HTMLElement; Object.defineProperty(content, "scrollHeight", { get: () => 2_000 });
  f.document.defaultView!.HTMLElement.prototype.getBoundingClientRect = function(this: HTMLElement) { const top = this === content ? 20 : 20 + Number(this.dataset.top) - content.scrollTop; return { top, bottom: top + 20 } as DOMRect; };
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  if (pane === "chat") { expect(content.scrollTop).toBe(0); (f.document.querySelector('[data-pane="files"]') as HTMLElement).click(); }
  expect(content.scrollTop).toBe(520); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D80");
  expect((f.document.querySelector(".diff-previous") as HTMLButtonElement).disabled).toBe(true);
  await vi.waitFor(() => expect(f.history.state!.route).toMatchObject({ tab: { hash: "#D80" } }));
  content.scrollTop = 0; content.dispatchEvent(new f.document.defaultView!.Event("scroll"));
  (f.document.querySelector(".content-refresh") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.scrollTop).toBe(0); f.document.body.replaceChildren();
});

test("keeps a Diff reading position restored from the URL instead of refocusing the first block", async () => {
  const url = new URL("http://localhost/workspace/token?path=/project&entry=file.ts&kind=diff");
  url.hash = "workspace=" + encodeURIComponent(JSON.stringify({ v: 1, tabs: [{ path: "file.ts", kind: "diff", scrollTop: 700, scrollLeft: 35 }] }));
  const f = client(null, "", url.toString(), async (input) => ({ ok: true, json: async () => input.searchParams.get("api") === "diff"
    ? { html: '<pre class="git-diff"><code><span class="line diff-deletion" id="D80" data-top="800">before</span><span class="line diff-addition" id="L80" data-top="820">after</span></code></pre>', canViewFile: true }
    : { entries: [], total: 0, totalChanges: 0, page: 0, totalPages: 1, repository: true } }));
  const content = f.document.querySelector(".content-body") as HTMLElement; Object.defineProperty(content, "scrollHeight", { get: () => 2_000 });
  f.document.defaultView!.HTMLElement.prototype.getBoundingClientRect = function(this: HTMLElement) { const top = this === content ? 20 : 20 + Number(this.dataset.top) - content.scrollTop; return { top, bottom: top + 20 } as DOMRect; };
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.scrollTop).toBe(700); expect(content.scrollLeft).toBe(35); expect(f.document.querySelector(".workspace-anchor")).toBeNull(); f.document.body.replaceChildren();
});

test("disables Diff navigation when there are no changes, a scope is loading or a read fails", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".change-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const disabled = () => { for (const button of f.document.querySelectorAll<HTMLButtonElement>(".diff-previous,.diff-next")) expect(button.disabled).toBe(true); }; disabled();
  let finish!: (response: WorkspaceResponse) => void; f.fetcher.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  const select = f.document.querySelector("select")!; for (const option of select.querySelectorAll("option")) option.toggleAttribute("selected", option.getAttribute("value") === "staged");
  select.dispatchEvent(new f.document.defaultView!.Event("change")); disabled();
  finish({ ok: true, json: async () => ({ html: '<pre class="git-diff"><code><span class="line diff-context" id="L1">unchanged</span></code></pre>', canViewFile: true }) });
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); disabled();
  f.fetcher.mockImplementationOnce(async () => ({ ok: false, json: async () => ({ error: "Git unavailable" }) }));
  (f.document.querySelector(".content-refresh") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); disabled();
  expect(f.document.querySelector(".content-body")!.textContent).toContain("Git unavailable"); f.document.body.replaceChildren();
});

test("preserves the changes icon through count errors and renders compact Git status codes", async () => {
  const f = client(); await vi.waitFor(() => expect(f.document.querySelector(".count-badge")!.textContent).toBe("1"));
  const files = f.files as typeof f.files & { updateChangesCount(): Promise<void> };
  f.fetcher.mockImplementationOnce(async () => ({ ok: false, json: async () => ({ error: "Git unavailable" }) }));
  await files.updateChangesCount();
  const button = f.document.querySelector('[data-list="changes"]')!;
  expect(button.querySelector("svg")).not.toBeNull(); expect(button.querySelector(".count-badge")!.textContent).toBe("!");
  expect(button.getAttribute("aria-label")).toBe("读取未提交改动失败：Git unavailable");
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries: [], total: 0, totalChanges: 0, branch: "main", repository: true }) }));
  await files.updateChangesCount(); expect(button.querySelector(".count-badge")!.hasAttribute("hidden")).toBe(true);
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries: [
    { name: "staged.txt", path: "staged.txt", directory: false, index: "M", worktree: " " }, { name: "unstaged.txt", path: "unstaged.txt", directory: false, index: " ", worktree: "M" },
    { name: "new.txt", path: "new.txt", directory: false, index: "?", worktree: "?", untracked: true }, { name: "conflict.txt", path: "conflict.txt", directory: false, index: "U", worktree: "U", conflict: true },
    { name: "deleted.txt", path: "deleted.txt", directory: false, index: " ", worktree: "D" }, { name: "added.txt", path: "added.txt", directory: false, index: "A", worktree: " " },
  ], total: 6, totalChanges: 6, page: 0, totalPages: 1, repository: true, branch: "main" }) }));
  (button as HTMLElement).click(); await vi.waitFor(() => expect(f.document.querySelectorAll(".change-status")).toHaveLength(6));
  expect([...f.document.querySelectorAll(".change-status")].map((status) => status.textContent)).toEqual(["M", "M", "U", "!", "D", "A"]);
  expect(f.document.querySelector('[data-kind="untracked"]')!.getAttribute("title")).toBe("未跟踪");
  expect(f.document.querySelector('[data-kind="deleted"]')!.getAttribute("title")).toBe("未暂存 · 删除");
  expect(f.document.querySelector('.change-file[title="added.txt"]')!.getAttribute("aria-label")).toContain("added.txt · 已暂存 · 新增");
  expect(f.document.querySelector('[data-kind="conflict"]')!.getAttribute("title")).toBe("冲突"); f.document.body.replaceChildren();
});

test("summarizes mixed Git states without losing staged and unstaged descriptions", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const states = [
    ["MM", "M"], ["AM", "A"], ["AD", "D"], ["MD", "D"], ["D ", "D"], ["DM", "D"],
    ["RM", "R"], ["C ", "C"], [" C", "C"], ["T ", "T"], [" T", "T"],
    ["DD", "!"], ["AU", "!"], ["UD", "!"], ["UA", "!"], ["DU", "!"], ["AA", "!"], ["UU", "!"],
  ] as const;
  const entries = states.map(([state, code], index) => ({ name: index + ".txt", path: index + ".txt", directory: false, index: state[0], worktree: state[1], conflict: code === "!" }));
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries, total: entries.length, totalChanges: entries.length, page: 0, totalPages: 1, repository: true }) }));
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelectorAll(".change-status")).toHaveLength(states.length));
  expect([...f.document.querySelectorAll(".change-status")].map((status) => status.textContent)).toEqual(states.map(([, code]) => code));
  expect(f.document.querySelector('.change-file[title="1.txt"] .change-status')!.getAttribute("title")).toBe("已暂存 · 新增 / 未暂存 · 修改");
  expect(f.document.querySelector('.change-file[title="3.txt"] .change-status')!.getAttribute("data-kind")).toBe("deleted");
  expect(f.document.querySelectorAll('[data-kind="conflict"]')).toHaveLength(7); f.document.body.replaceChildren();
});

test.each(["files", "changes"])("omits directory icons but keeps file icons and lazy expansion in the %s tree", async (mode) => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (input) => {
    if (input.searchParams.get("api") !== (mode === "files" ? "tree" : "changes")) return original(input);
    const entry = input.searchParams.get("entry"), entries = entry
      ? [{ name: "lib", path: "src/lib", directory: true, changes: 1 }, { name: "main.ts", path: "src/main.ts", directory: false, index: "M", worktree: " " }]
      : [{ name: "src", path: "src", directory: true, changes: 2 }, { name: "README.md", path: "README.md", directory: false, index: "M", worktree: " " }];
    return { ok: true, json: async () => ({ entries, total: entries.length, totalChanges: 3, page: 0, totalPages: 1, repository: true }) };
  });
  (f.document.querySelector(mode === "files" ? ".refresh" : '[data-list="changes"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const summary = f.document.querySelector('summary[title="src"]')!;
  expect(summary.querySelector("svg")).toBeNull(); expect(summary.firstElementChild!.textContent).toBe("src");
  expect(f.document.querySelector('summary[title="src/lib"]')).toBeNull();
  const folder = summary.parentElement!; folder.setAttribute("open", ""); folder.dispatchEvent(new f.document.defaultView!.Event("toggle"));
  await vi.waitFor(() => expect(f.document.querySelector('summary[title="src/lib"]')).not.toBeNull());
  expect(f.document.querySelectorAll(".file-navigation summary svg")).toHaveLength(0);
  const files = f.document.querySelectorAll(mode === "files" ? ".tree-file" : ".change-file"); expect(files).toHaveLength(2);
  for (const file of files) { expect(file.firstElementChild!.tagName.toLowerCase()).toBe("svg"); expect(file.children[1]!.textContent).toBeTruthy(); }
  expect(f.document.querySelector('.workspace-nav [data-pane="files"] svg')).not.toBeNull();
  expect(summary.querySelector(".directory-git-status.count-badge")!.textContent).toBe('2');expect(f.document.querySelector('summary[title="src/lib"] .directory-git-status')!.textContent).toBe('1'); f.document.body.replaceChildren();
});

test("preserves tab scroll positions and aborts pending reads when unmounted", async () => {
  const f = client(); await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
  (f.document.querySelector(".tree-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelector(".content-body")!.textContent).toBe("file:all"));
  const content = f.document.querySelector(".content-body") as HTMLElement;
  content.scrollTop = 200; content.scrollLeft = 40;
  (f.files as typeof f.files & { openFile(path: string, kind: string): void }).openFile("other.ts", "file");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector('.file-tab button[title="file.ts"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.scrollTop).toBe(200); expect(content.scrollLeft).toBe(40);
  let finish!: (response: Awaited<ReturnType<typeof f.fetcher>>) => void;
  f.fetcher.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  (f.document.querySelector(".refresh") as HTMLElement).click();
  const controllers = [...f.files.controllers]; expect(controllers.length).toBeGreaterThan(0);
  f.document.body.replaceChildren(); expect(controllers.every((controller) => controller.signal.aborted)).toBe(true);
  finish({ ok: true, json: async () => ({ entries: [], total: 0, page: 0, totalPages: 1 }) });
  await new Promise((resolve) => setTimeout(resolve, 0));
});

test("keeps visible tab nodes and strip position when selecting them and only reveals offscreen tabs", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void }, bar = f.document.querySelector(".file-tabs") as HTMLElement;
  for (const name of ["file.ts", "one.ts", "two.ts", "three.ts"]) { files.openFile(name, "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  let left = 150; Object.defineProperty(bar, "scrollLeft", { get: () => left, set: (value: number) => { left = Math.max(0, Math.min(200, value)); } });
  Object.defineProperty(bar, "clientWidth", { get: () => 200 }); Object.defineProperty(bar, "clientHeight", { get: () => 40 });
  Object.defineProperty(bar, "scrollWidth", { get: () => 400 });
  bar.getBoundingClientRect = () => ({ left: 10, right: 210 } as DOMRect);
  const rows = [...bar.querySelectorAll<HTMLElement>(".file-tab")];
  for (const [index, row] of rows.entries()) row.getBoundingClientRect = () => ({ left: 10 + index * 100 - left, right: 110 + index * 100 - left } as DOMRect);
  const replace = bar.replaceChildren.bind(bar); bar.replaceChildren = (...nodes) => { left = 0; replace(...nodes); };
  const requests = f.fetcher.mock.calls.length;
  for (const name of ["two.ts", "three.ts", "two.ts", "two.ts"]) {
    (bar.querySelector('button[title="' + name + '"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(bar.scrollLeft).toBe(150); expect([...bar.querySelectorAll(".file-tab")]).toEqual(rows);
  }
  expect(f.fetcher.mock.calls).toHaveLength(requests);
  files.openFile("file.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(bar.scrollLeft).toBe(0); expect([...bar.querySelectorAll(".file-tab")]).toEqual(rows); f.document.body.replaceChildren();
});

test("expanding the tab strip preserves its left edge until the rightmost tab is reached", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const bar = f.document.querySelector(".file-tabs") as HTMLElement, observer = f.resizeObservers.find(observer => observer.target === bar)!;
  let width = 200, left = 350;
  Object.defineProperties(bar, { clientWidth: { get: () => width }, scrollWidth: { get: () => 1_000 }, scrollLeft: { get: () => left, set: (value: number) => { left = width ? Math.max(0, Math.min(1_000 - width, value)) : 0; } } });
  observer.fire(); expect(left).toBe(350);
  width = 400; left = 300; bar.dispatchEvent(new f.document.defaultView!.Event("scroll")); observer.fire(); expect(left).toBe(350);
  width = 800; left = 200; bar.dispatchEvent(new f.document.defaultView!.Event("scroll")); observer.fire(); expect(left).toBe(200);
  width = 200; observer.fire(); expect(left).toBe(200);
  left = 120; bar.dispatchEvent(new f.document.defaultView!.Event("scroll")); width = 400; observer.fire(); expect(left).toBe(120);
  width = 0; left = 0; observer.fire(); width = 400; observer.fire(); expect(left).toBe(120);
  const files = f.files as typeof f.files & { scrollTabs(left: number): void }; files.scrollTabs(75); observer.fire(); expect(left).toBe(75);
  f.document.body.replaceChildren(); expect(observer.disconnected).toBe(true);
});

test("scrolls the tab strip with the wheel without swallowing horizontal gestures, zoom or exhausted directions", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const bar = f.document.querySelector(".file-tabs") as HTMLElement; let left = 0;
  Object.defineProperty(bar, "scrollLeft", { get: () => left, set: (value: number) => { left = Math.max(0, Math.min(200, value)); } });
  Object.defineProperty(bar, "clientWidth", { get: () => 150 });
  Object.defineProperty(bar, "scrollWidth", { get: () => 350 });
  const wheel = (deltaY: number, deltaMode = 0, deltaX = 0, ctrlKey = false) => {
    const event = new f.document.defaultView!.Event("wheel", { cancelable: true }); Object.assign(event, { deltaY, deltaMode, deltaX, ctrlKey }); bar.dispatchEvent(event); return event.defaultPrevented;
  };
  expect(wheel(40)).toBe(true); expect(left).toBe(40); expect(wheel(2, 1)).toBe(true); expect(left).toBe(72);
  expect(wheel(1, 2)).toBe(true); expect(left).toBe(200); expect(wheel(30)).toBe(false); expect(left).toBe(200);
  expect(wheel(-40)).toBe(true); expect(left).toBe(160); expect(wheel(40, 0, 0, true)).toBe(false); expect(left).toBe(160);
  expect(wheel(0, 0, 30)).toBe(false); expect(left).toBe(160); f.document.body.replaceChildren();
});

test("shows overlay scrollbars only on mouse hover or scrolling, places tab feedback above the tabs and releases it on unmount", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const bar = f.document.querySelector(".file-tabs") as HTMLElement, window = f.document.defaultView!;
  Object.defineProperties(bar, {
    clientWidth: { get: () => bar.hidden ? 0 : 200 }, clientHeight: { get: () => bar.hidden ? 0 : 40 },
    scrollWidth: { get: () => 1_000 }, scrollHeight: { get: () => 40 }, clientLeft: { get: () => 0 }, clientTop: { get: () => 0 },
  });
  bar.scrollLeft = 0; bar.getBoundingClientRect = () => ({ left: 10, top: 20, right: 210, bottom: 60 } as DOMRect);
  Object.defineProperty(window, "innerWidth", { value: 1_200, configurable: true }); Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
  window.getComputedStyle = (node: Element) => ({ overflowX: node === bar ? "auto" : "visible", overflowY: node === bar ? "hidden" : "visible" } as CSSStyleDeclaration);
  const overlay = () => f.document.querySelector('.workspace-scrollbar[data-region="tabs"]');
  expect(overlay()).toBeNull(); bar.dispatchEvent(new window.Event("pointerover", { bubbles: true }));
  await vi.waitFor(() => expect(overlay()).not.toBeNull());
  expect((overlay()!.querySelector(".scrollbar-x") as HTMLElement).style.top).toBe("1px");
  expect((overlay()!.querySelector(".scrollbar-x") as HTMLElement).style.width).toBe("40px");
  expect((overlay()!.querySelector(".scrollbar-y") as HTMLElement).hidden).toBe(true);
  expect(f.document.querySelector(".workspace-scrollbars")!.getAttribute("aria-hidden")).toBe("true");
  bar.dispatchEvent(new window.Event("pointerout", { bubbles: true })); await vi.waitFor(() => expect(overlay()).toBeNull());
  const touch = new window.Event("pointerover", { bubbles: true }); Object.assign(touch, { pointerType: "touch" }); bar.dispatchEvent(touch); expect(overlay()).toBeNull();
  bar.scrollLeft = 400; bar.dispatchEvent(new window.Event("scroll", { bubbles: true })); await vi.waitFor(() => expect(overlay()).not.toBeNull());
  expect((overlay()!.querySelector(".scrollbar-x") as HTMLElement).style.left).toBe("80px");
  const wheel = new window.Event('wheel',{bubbles:true,cancelable:true}); Object.assign(wheel,{deltaX:0,deltaY:40,deltaMode:0,ctrlKey:false,shiftKey:false});
  overlay()!.querySelector('.scrollbar-track-x')!.dispatchEvent(wheel); expect(bar.scrollLeft).toBe(440); expect(wheel.defaultPrevented).toBe(true);
  await vi.waitFor(() => expect(overlay()).toBeNull(), { timeout: 2_000 });
  bar.dispatchEvent(new window.Event("pointerover", { bubbles: true })); await vi.waitFor(() => expect(overlay()).not.toBeNull());
  bar.hidden = true; await vi.waitFor(() => expect(overlay()).toBeNull());
  f.document.body.replaceChildren(); expect(f.document.querySelector(".workspace-scrollbars")).toBeNull();
});

test.each(['x','y'])("overlay scrollbar %s tracks seek and drag without moving the other axis or losing pointer capture", async axis => {
  const f = client(); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  const node = f.document.querySelector('.content-body') as HTMLElement, window = f.document.defaultView!, app = f.document.querySelector('agentbot-workspace')!;
  Object.defineProperties(node,{clientWidth:{get:()=>200},clientHeight:{get:()=>120},scrollWidth:{get:()=>1000},scrollHeight:{get:()=>600},clientLeft:{get:()=>0},clientTop:{get:()=>0}});
  node.getBoundingClientRect=()=>({left:10,top:20,right:210,bottom:140} as DOMRect); node.scrollLeft=axis==='x'?0:17; node.scrollTop=axis==='y'?0:23;
  Object.defineProperty(window,'innerHeight',{value:800,configurable:true});
  window.getComputedStyle=(target:Element)=>({overflowX:target===node?'auto':'visible',overflowY:target===node?'auto':'visible'} as CSSStyleDeclaration);
  const pointer=(target:Element,type:string,coordinate:number,id=7,relatedTarget:Element|null=null)=>{
    const event=new window.Event(type,{bubbles:true,cancelable:true});
    Object.assign(event,{pointerId:id,pointerType:'mouse',button:0,clientX:axis==='x'?coordinate:204,clientY:axis==='y'?coordinate:134,relatedTarget}); target.dispatchEvent(event); return event;
  };
  node.dispatchEvent(new window.Event('pointerover',{bubbles:true}));
  const overlay=()=>f.document.querySelector('.workspace-scrollbar[data-region=content]'); await vi.waitFor(()=>expect(overlay()).not.toBeNull());
  const track=overlay()!.querySelector('.scrollbar-track-'+axis) as HTMLElement & {setPointerCapture(id:number):void;hasPointerCapture(id:number):boolean;releasePointerCapture(id:number):void};
  let captured:number|undefined; track.setPointerCapture=vi.fn(id=>{captured=id;}); track.hasPointerCapture=id=>captured===id; track.releasePointerCapture=vi.fn(()=>{captured=undefined;});
  pointer(node,'pointerout',0,7,track); pointer(track,'pointerover',0); await vi.waitFor(()=>expect(overlay()).not.toBeNull());
  const property=axis==='x'?'scrollLeft':'scrollTop', other=axis==='x'?'scrollTop':'scrollLeft', maximum=axis==='x'?800:480, midpoint=axis==='x'?104:74;
  const historyLength=f.history.length; expect(pointer(track,'pointerdown',midpoint).defaultPrevented).toBe(true); expect(node[property]).toBe(maximum/2); expect(captured).toBe(7);
  expect(app.classList.contains('is-scrollbar-dragging')).toBe(true);
  pointer(track,'pointermove',3000,8); expect(node[property]).toBe(maximum/2);
  pointer(track,'pointermove',3000); expect(node[property]).toBe(maximum); pointer(track,'pointermove',-3000); expect(node[property]).toBe(0);
  expect(node[other]).toBe(axis==='x'?23:17); expect(f.history.length).toBe(historyLength);
  pointer(track,'pointerout',0); await vi.waitFor(()=>expect(overlay()).not.toBeNull());
  pointer(track,'pointerup',0,8); expect(captured).toBe(7); pointer(track,'pointerup',0); expect(captured).toBeUndefined(); expect(track.releasePointerCapture).toHaveBeenCalledWith(7);
  expect(app.classList.contains('is-scrollbar-dragging')).toBe(false);
  await vi.waitFor(()=>expect(overlay()).toBeNull(),{timeout:2000});
  node.scrollLeft=0; node.scrollTop=0; node.dispatchEvent(new window.Event('pointerover',{bubbles:true})); await vi.waitFor(()=>expect(overlay()).not.toBeNull());
  const thumbTrack=overlay()!.querySelector('.scrollbar-track-'+axis) as typeof track;
  thumbTrack.setPointerCapture=vi.fn(); thumbTrack.hasPointerCapture=()=>false; thumbTrack.releasePointerCapture=vi.fn();
  const initial=axis==='x'?22:32; pointer(thumbTrack,'pointerdown',initial); expect(node[property]).toBe(0);
  pointer(thumbTrack,'pointermove',initial+(axis==='x'?72:40)); expect(node[property]).toBe(maximum/2);
  pointer(thumbTrack,'pointerup',initial); f.document.body.replaceChildren();
});

test.each(['pointercancel','lostpointercapture','resize','unmount'])("overlay scrollbar drag releases its state on %s", async ending => {
  const f=client(); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  const node=f.document.querySelector('.file-tabs') as HTMLElement, window=f.document.defaultView!,app=f.document.querySelector('agentbot-workspace')!;
  Object.defineProperties(node,{clientWidth:{get:()=>node.hidden?0:200},clientHeight:{get:()=>40},scrollWidth:{get:()=>1000},scrollHeight:{get:()=>40},clientLeft:{get:()=>0},clientTop:{get:()=>0}});
  node.getBoundingClientRect=()=>({left:10,top:20,right:210,bottom:60} as DOMRect); node.scrollLeft=0;
  Object.defineProperty(window,'innerHeight',{value:800,configurable:true});
  window.getComputedStyle=(target:Element)=>({overflowX:target===node?'auto':'visible',overflowY:'visible'} as CSSStyleDeclaration);
  node.dispatchEvent(new window.Event('pointerover',{bubbles:true})); await vi.waitFor(()=>expect(f.document.querySelector('.scrollbar-track-x')).not.toBeNull());
  const track=f.document.querySelector('.scrollbar-track-x') as HTMLElement & {setPointerCapture(id:number):void;hasPointerCapture(id:number):boolean;releasePointerCapture(id:number):void};
  let captured=false; track.setPointerCapture=()=>{captured=true;}; track.hasPointerCapture=()=>captured; track.releasePointerCapture=()=>{captured=false;};
  const event=new window.Event('pointerdown',{bubbles:true,cancelable:true}); Object.assign(event,{pointerId:3,button:0,clientX:22,clientY:22}); track.dispatchEvent(event);
  expect(app.classList.contains('is-scrollbar-dragging')).toBe(true); expect(captured).toBe(true);
  if(ending==='unmount')f.document.body.replaceChildren();
  else if(ending==='resize')node.hidden=true;
  else {if(ending==='lostpointercapture')captured=false;const end=new window.Event(ending,{bubbles:true});Object.assign(end,{pointerId:3});track.dispatchEvent(end);}
  await vi.waitFor(()=>expect(app.classList.contains('is-scrollbar-dragging')).toBe(false)); expect(captured).toBe(false); expect(track.classList.contains('is-dragging')).toBe(false); f.document.body.replaceChildren();
});

test("clipped nested scrollbar tracks map pointer coordinates to their full viewport without scrolling ancestors", async()=>{
  const f=client();await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  const outer=f.document.querySelector('.content-body') as HTMLElement,inner=f.document.createElement('pre'),window=f.document.defaultView!;outer.append(inner);
  Object.defineProperties(outer,{clientWidth:{get:()=>300},clientHeight:{get:()=>200},scrollWidth:{get:()=>300},scrollHeight:{get:()=>1000},clientLeft:{get:()=>0},clientTop:{get:()=>0}});
  Object.defineProperties(inner,{clientWidth:{get:()=>200},clientHeight:{get:()=>100},scrollWidth:{get:()=>1000},scrollHeight:{get:()=>100},clientLeft:{get:()=>0},clientTop:{get:()=>0}});
  outer.getBoundingClientRect=()=>({left:10,top:20,right:310,bottom:220} as DOMRect);inner.getBoundingClientRect=()=>({left:-50,top:60,right:150,bottom:160} as DOMRect); outer.scrollTop=77;inner.scrollLeft=400;
  Object.defineProperty(window,'innerHeight',{value:800,configurable:true});window.getComputedStyle=(target:Element)=>({overflowX:target===outer?'hidden':target===inner?'auto':'visible',overflowY:target===outer?'auto':'visible'} as CSSStyleDeclaration);
  inner.dispatchEvent(new window.Event('pointerover',{bubbles:true}));await vi.waitFor(()=>expect(f.document.querySelector('.workspace-scrollbar[data-region=other]')).not.toBeNull());
  const overlay=f.document.querySelector('.workspace-scrollbar[data-region=other]') as HTMLElement,track=overlay.querySelector('.scrollbar-track-x') as HTMLElement & {setPointerCapture(id:number):void;hasPointerCapture(id:number):boolean;releasePointerCapture(id:number):void};
  track.setPointerCapture=vi.fn();track.hasPointerCapture=()=>false;track.releasePointerCapture=vi.fn();
  expect(overlay.style.left).toBe('10px');const event=new window.Event('pointerdown',{bubbles:true,cancelable:true});Object.assign(event,{pointerId:5,button:0,clientX:100,clientY:154});track.dispatchEvent(event);
  expect(inner.scrollLeft).toBeCloseTo((100+48-20)/156*800);expect(outer.scrollTop).toBe(77);
  const up=new window.Event('pointerup',{bubbles:true});Object.assign(up,{pointerId:5});track.dispatchEvent(up);
  const wheel=(x:number,y:number,shift=false,ctrl=false,mode=0)=>{const event=new window.Event('wheel',{bubbles:true,cancelable:true});Object.assign(event,{deltaX:x,deltaY:y,deltaMode:mode,shiftKey:shift,ctrlKey:ctrl});track.dispatchEvent(event);return event;};
  const before=inner.scrollLeft;expect(wheel(0,60).defaultPrevented).toBe(true);expect(outer.scrollTop).toBe(137);expect(inner.scrollLeft).toBe(before);
  expect(wheel(0,10,true).defaultPrevented).toBe(true);expect(inner.scrollLeft).toBe(before+10);expect(outer.scrollTop).toBe(137);
  expect(wheel(20,30).defaultPrevented).toBe(true);expect(inner.scrollLeft).toBe(before+30);expect(outer.scrollTop).toBe(167);
  expect(wheel(0,1,false,false,1).defaultPrevented).toBe(true);expect(outer.scrollTop).toBe(183);
  expect(wheel(0,1,false,false,2).defaultPrevented).toBe(true);expect(outer.scrollTop).toBe(383);
  expect(wheel(0,20,false,true).defaultPrevented).toBe(false);expect(outer.scrollTop).toBe(383);
  outer.scrollTop=800;expect(wheel(0,30).defaultPrevented).toBe(false);expect(outer.scrollTop).toBe(800);f.document.body.replaceChildren();
});

test("reuses loaded file and Diff nodes across tab switches, history and active-tab clicks", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  const content = f.document.querySelector(".content-body") as HTMLElement;
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ html: '<article><details open><summary>Preview</summary><button>Toggle</button></details><div class="inner-scroll">Content</div></article>', rawUrl: "http://localhost/raw/file" }) }));
  files.openFile("file.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const preview = content.firstElementChild!, details = preview.querySelector("details")!, inner = preview.querySelector(".inner-scroll") as HTMLElement;
  const toggle = vi.fn(() => { details.open = !details.open; }); (preview.querySelector("button") as HTMLElement).onclick = toggle;
  (preview.querySelector("button") as HTMLElement).click(); inner.scrollLeft = 45; content.scrollTop = 210; content.scrollLeft = 25;
  files.openFile("file.ts", "diff"); await vi.waitFor(() => expect(content.textContent).toBe("diff:all"));
  const diff = content.firstElementChild, calls = f.fetcher.mock.calls.length;
  for (let i = 0; i < 3; i++) {
    (f.document.querySelector('[aria-label="查看文件 file.ts"]') as HTMLElement).click();
    expect(content.firstElementChild).toBe(preview); expect(details.open).toBe(false); expect(inner.scrollLeft).toBe(45);
    expect([content.scrollTop, content.scrollLeft]).toEqual([210, 25]);
    expect(f.document.querySelector('[aria-label="下载"]')).not.toBeNull(); expect(f.document.querySelector("select")).toBeNull();
    (f.document.querySelector('[aria-label="查看改动 file.ts"]') as HTMLElement).click();
    expect(content.firstElementChild).toBe(diff); expect(f.document.querySelector(".file-content")).not.toBeNull();
  }
  f.history.back(); expect(content.firstElementChild).toBe(preview);
  (f.document.querySelector('[aria-selected="true"]') as HTMLElement).click(); expect(content.firstElementChild).toBe(preview);
  (preview.querySelector("button") as HTMLElement).click(); expect(details.open).toBe(true); expect(toggle).toHaveBeenCalledTimes(2);
  f.history.forward(); expect(content.firstElementChild).toBe(diff); expect(f.fetcher.mock.calls).toHaveLength(calls);
  expect(f.document.defaultView!.location.hash).not.toContain("Content"); f.document.body.replaceChildren();
});

test("closing active tabs returns to the most recently viewed surviving tab and restores its cached position", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void }, content = f.document.querySelector(".content-body") as HTMLElement;
  for (const path of ["file.ts", "one.ts", "two.ts"]) { files.openFile(path, "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  files.openFile("file.ts", "file"); const preview = content.firstElementChild; content.scrollTop = 210; content.scrollLeft = 35;
  files.openFile("one.ts", "file"); files.openFile("one.ts", "file"); const calls = f.fetcher.mock.calls.length;
  (f.document.querySelector('[aria-label="关闭 one.ts"]') as HTMLElement).click();
  expect(f.history.state!.route.tab?.path).toBe("file.ts"); expect(content.firstElementChild).toBe(preview); expect([content.scrollTop, content.scrollLeft]).toEqual([210, 35]);
  expect(f.fetcher.mock.calls).toHaveLength(calls);
  (f.document.querySelector('[aria-label="关闭 file.ts"]') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe("two.ts");
  (f.document.querySelector('[aria-label="关闭 two.ts"]') as HTMLElement).click(); expect(f.history.state!.route.tab).toBeNull(); expect(f.files.dataset.view).toBe("list"); f.document.body.replaceChildren();
});

test("closing background tabs leaves the current view unchanged and skips deleted visit history", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  for (const path of ["file.ts", "one.ts", "two.ts"]) { files.openFile(path, "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  files.openFile("file.ts", "file"); files.openFile("one.ts", "file"); const preview = f.document.querySelector(".content-body")!.firstElementChild, calls = f.fetcher.mock.calls.length;
  (f.document.querySelector('[aria-label="关闭 file.ts"]') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe("one.ts"); expect(f.document.querySelector(".content-body")!.firstElementChild).toBe(preview);
  (f.document.querySelector('[aria-label="关闭 one.ts"]') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe("two.ts"); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("copied URLs preserve tab visit order while browser Back counts the view actually revisited", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  for (const path of ["file.ts", "one.ts", "two.ts"]) { files.openFile(path, "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  files.openFile("file.ts", "file"); files.openFile("one.ts", "file"); const url = f.document.defaultView!.location.href;
  const saved = JSON.parse(decodeURIComponent(new URL(url).hash.slice(11))); expect(saved.recentTabs.map((id: string) => saved.tabs.find((tab: { id: string }) => tab.id === id).path)).toEqual(["two.ts", "file.ts", "one.ts"]);
  f.history.back(); expect(f.history.state!.route.tab?.path).toBe("file.ts");
  (f.document.querySelector('[aria-label="关闭 file.ts"]') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe("one.ts"); f.document.body.replaceChildren();
  const restored = client(null, "", url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  (restored.document.querySelector('[aria-label="关闭 one.ts"]') as HTMLElement).click(); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.history.state!.route.tab?.path).toBe("file.ts"); restored.document.body.replaceChildren();
});

test("URLs without visit history select a neighboring tab and malformed visit keys are rejected", async () => {
  const url = new URL("http://localhost/workspace/token?path=/project&entry=one.ts");
  url.hash = "workspace=" + encodeURIComponent(JSON.stringify({ v: 1, tabs: [{ path: "file.ts" }, { path: "one.ts" }, { path: "two.ts" }] }));
  const f = client(null, "", url.toString()); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector('[aria-label="关闭 one.ts"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(f.history.state!.route.tab?.path).toBe("file.ts"); f.document.body.replaceChildren();
  for (const recentTabs of ["invalid", [23], ["file:outside.ts"]]) {
    url.hash = "workspace=" + encodeURIComponent(JSON.stringify({ v: 1, recentTabs })); const bad = client(null, "", url.toString());
    expect(bad.document.querySelector(".workspace-notice")!.textContent).toContain("标签浏览顺序无效"); bad.document.body.replaceChildren();
  }
});

test("closing a replacement new tab target reactivates the previous web frame without reloading it", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".new-tab") as HTMLElement).click();
  (f.document.querySelector(".workspace-address input") as HTMLInputElement).value = "https://example.invalid/"; submitAddress(f.document);
  const frame = f.document.querySelector(".workspace-frame") as HTMLIFrameElement;
  (f.document.querySelector(".new-tab") as HTMLElement).click();
  (f.document.querySelector(".workspace-address input") as HTMLInputElement).value = "file.ts"; submitAddress(f.document);
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); (f.document.querySelector('[aria-label="关闭 file.ts"]') as HTMLElement).click();
  expect(f.history.state!.route.tab?.kind).toBe("web"); expect(frame.isConnected).toBe(true); expect(frame.hidden).toBe(false); expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1); f.document.body.replaceChildren();
});

test("refreshes only the selected tab and releases cached content when it is closed", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  const content = f.document.querySelector(".content-body") as HTMLElement;
  files.openFile("file.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const first = content.firstElementChild;
  files.openFile("other.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const other = content.firstElementChild;
  files.openFile("file.ts", "file"); content.scrollTop = 160; const calls = f.fetcher.mock.calls.length;
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ html: "<pre>updated</pre>" }) }));
  (f.document.querySelector(".content-refresh") as HTMLElement).click(); await vi.waitFor(() => expect(content.textContent).toBe("updated"));
  expect(content.firstElementChild).not.toBe(first); expect(content.scrollTop).toBe(160); expect(f.fetcher.mock.calls).toHaveLength(calls + 1);
  const refreshed = content.firstElementChild; files.openFile("other.ts", "file"); expect(content.firstElementChild).toBe(other);
  files.openFile("file.ts", "file"); expect(content.firstElementChild).toBe(refreshed); expect(f.fetcher.mock.calls).toHaveLength(calls + 1);
  (f.document.querySelector('[aria-label="关闭 file.ts"]') as HTMLElement).click(); expect(content.firstElementChild).toBe(other);
  files.openFile("file.ts", "file"); await vi.waitFor(() => expect(content.textContent).toBe("file:all")); expect(f.fetcher.mock.calls).toHaveLength(calls + 2);
  const before = f.fetcher.mock.calls.length; (f.document.querySelector(".refresh") as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.fetcher.mock.calls.slice(before).some(([url]) => url.searchParams.get("api") === "file")).toBe(true); f.document.body.replaceChildren();
});

test("invalidates Diff content on scope and original-path changes without stale cached handlers", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string, original?: string): void };
  const content = f.document.querySelector(".content-body")!; files.openFile("renamed.ts", "diff", "old.ts");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const all = content.firstElementChild;
  const change = (mode: string) => { const select = f.document.querySelector("select")!; for (const option of select.querySelectorAll("option")) option.toggleAttribute("selected", option.value === mode); select.dispatchEvent(new f.document.defaultView!.Event("change")); };
  change("staged"); await vi.waitFor(() => expect(content.textContent).toBe("diff:staged")); expect(content.firstElementChild).not.toBe(all);
  const staged = content.firstElementChild; files.openFile("file.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.history.back(); expect(content.firstElementChild).toBe(staged);
  change("unstaged"); await vi.waitFor(() => expect(content.textContent).toBe("diff:unstaged")); expect(f.history.state!.route.tab!.mode).toBe("unstaged");
  const calls = f.fetcher.mock.calls.length, url = new URL(f.document.defaultView!.location.href); url.searchParams.set("original", "another.ts");
  f.document.defaultView!.location.href = url.toString(); f.document.defaultView!.dispatchEvent(new f.document.defaultView!.Event("hashchange"));
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(f.fetcher.mock.calls).toHaveLength(calls + 1);
  expect(f.fetcher.mock.calls.at(-1)![0].searchParams.get("original")).toBe("another.ts"); f.document.body.replaceChildren();
});

test("does not reuse stale content after a failed refresh and permits retry", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  const content = f.document.querySelector(".content-body")!; files.openFile("file.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.fetcher.mockImplementationOnce(async () => ({ ok: false, json: async () => ({ error: "permission denied" }) }));
  (f.document.querySelector(".content-refresh") as HTMLElement).click(); await vi.waitFor(() => expect(content.textContent).toContain("permission denied"));
  expect(content.textContent).not.toContain("file:all");
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ html: "<pre>recovered</pre>" }) }));
  (content.querySelector("button") as HTMLElement).click(); await vi.waitFor(() => expect(content.textContent).toBe("recovered"));
  files.openFile("other.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const calls = f.fetcher.mock.calls.length;
  files.openFile("file.ts", "file"); expect(content.textContent).toBe("recovered"); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("deduplicates clicks while a file is loading and ignores a response after switching to a cached tab", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  const content = f.document.querySelector(".content-body")!; files.openFile("file.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const preview = content.firstElementChild; let resolve!: (value: WorkspaceResponse) => void;
  f.fetcher.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const calls = f.fetcher.mock.calls.length; files.openFile("other.ts", "file"); files.openFile("other.ts", "file");
  expect(f.fetcher.mock.calls).toHaveLength(calls + 1); const controller = [...f.files.controllers][0]!;
  files.openFile("file.ts", "file"); expect(content.firstElementChild).toBe(preview); expect(controller.signal.aborted).toBe(true);
  resolve({ ok: true, json: async () => ({ html: "<pre>obsolete</pre>" }) }); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.firstElementChild).toBe(preview); files.openFile("other.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.textContent).toBe("file:all"); expect(f.fetcher.mock.calls).toHaveLength(calls + 2); f.document.body.replaceChildren();
});

test("loads changed directories on expansion and preserves their state through automatic paging, retries and mobile reading", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (input) => {
    const url = new URL(String(input)); if (url.searchParams.get("api") !== "changes") return original(input);
    const entry = url.searchParams.get("entry"), page = Number(url.searchParams.get("page")), entries = entry === "src/lib" ? [page ? { name: "two.ts", path: "src/lib/two.ts", directory: false, originalPath: "old/two.ts", index: "R", worktree: " " } : { name: "one.ts", path: "src/lib/one.ts", directory: false, index: " ", worktree: "M" }]
      : entry === "src" ? [{ name: "lib", path: "src/lib", directory: true, changes: 2 }, { name: "shared.ts", path: "src/shared.ts", directory: false, index: "?", worktree: "?", untracked: true }]
        : [{ name: "src", path: "src", directory: true, changes: 3 }, { name: "other", path: "other", directory: true, changes: 2 }, { name: "README.md", path: "README.md", directory: false, index: "M", worktree: " " }];
    return { ok: true, json: async () => ({ entries, total: entry === "src/lib" ? 2 : entries.length, totalChanges: 6, page, totalPages: entry === "src/lib" ? 2 : 1, repository: true, branch: "main" }) };
  });
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const src = f.document.querySelector('summary[title="src"]')!.parentElement!;
  expect(f.document.querySelector('.change-file[title="src/lib/one.ts"]')).toBeNull(); expect(f.document.querySelector(".load-more")).toBeNull();
  const expand = (details: HTMLElement) => { details.setAttribute("open", ""); details.dispatchEvent(new f.document.defaultView!.Event("toggle")); };
  expand(src); await vi.waitFor(() => expect(f.document.querySelector('summary[title="src/lib"]')).not.toBeNull());
  const lib = f.document.querySelector('summary[title="src/lib"]')!.parentElement!; expand(lib);
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(lib.querySelector(".change-name")!.textContent).toBe("one.ts");
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("entry")).toBe("src/lib");
  expect(f.document.querySelector('[data-list="changes"] .count-badge')!.textContent).toBe("6");
  const observer = f.observers.find((item) => item.target === lib.querySelector(".navigation-continuation"))!;
  lib.removeAttribute("open"); const calls = f.fetcher.mock.calls.length; observer.fire(); expect(f.fetcher.mock.calls).toHaveLength(calls); expand(lib);
  f.fetcher.mockImplementationOnce(async () => { throw new TypeError("Failed to fetch"); });
  observer.fire(); observer.fire();
  await vi.waitFor(() => expect(f.document.querySelector('.file-navigation button[aria-label="重试"]')).not.toBeNull());
  expect(f.document.querySelector('summary[title="src/lib"]')!.parentElement).toBe(lib);
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries: [
    { name: "two.ts", path: "src/lib/two.ts", directory: false, originalPath: "old/two.ts", index: "R", worktree: " " },
  ], total: 2, totalChanges: 6, page: 1, totalPages: 2, repository: true, branch: "main" }) }));
  (f.document.querySelector('.file-navigation button[aria-label="重试"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelectorAll(".change-file")).toHaveLength(4));
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("page")).toBe("1");
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("entry")).toBe("src/lib"); expect(f.document.querySelector(".navigation-continuation")).toBeNull();
  expect(f.document.querySelectorAll('summary[title="src"]')).toHaveLength(1); expect(src.hasAttribute("open")).toBe(true); expect(lib.hasAttribute("open")).toBe(true);
  const renamed = lib.querySelector('.change-file[title="old/two.ts → src/lib/two.ts"]')!;
  expect(renamed.querySelector(".change-name")!.textContent).toBe("two.ts"); expect(renamed.querySelector(".change-status")!.textContent).toBe("R");
  (renamed as HTMLElement).click(); await vi.waitFor(() => expect(f.document.querySelector(".content-body")!.textContent).toBe("diff:all"));
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("entry")).toBe("src/lib/two.ts");
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("original")).toBe("old/two.ts");
  (f.document.querySelector(".mobile-list") as HTMLElement).click(); expect(f.files.dataset.view).toBe("list"); expect(src.hasAttribute("open")).toBe(true); expect(lib.hasAttribute("open")).toBe(true);
  (f.document.querySelector('[data-list="files"]') as HTMLElement).click(); (f.document.querySelector('[data-list="changes"]') as HTMLElement).click();
  expect(f.document.querySelector('summary[title="src/lib"]')!.parentElement).toBe(lib);
  (f.document.querySelector(".refresh") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('summary[title="src"]')!.parentElement!.hasAttribute("open")).toBe(true);
  expect(f.document.querySelector('summary[title="src/lib"]')!.parentElement!.hasAttribute("open")).toBe(true);
  expect(f.document.querySelector('summary[title="other"]')!.parentElement!.hasAttribute("open")).toBe(false);
  f.document.body.replaceChildren();
  expect(f.observers.every((item) => item.disconnected)).toBe(true);
});

test.each(["files", "changes"])("expands single-child %s chains without extra history or cached-directory reads and restores manual collapses", async (mode) => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const original = f.fetcher.getMockImplementation()!;
  const directory = (path: string) => ({ name: path.split("/").at(-1)!, path, directory: true, changes: 2 });
  const response = async (input: URL): Promise<WorkspaceResponse> => {
    if (input.searchParams.get("api") !== (mode === "files" ? "tree" : "changes")) return original(input);
    const entry = input.searchParams.get("entry") || "", entries = entry === "" ? [directory("outer")]
      : entry === "outer" ? [directory("outer/a")] : entry === "outer/a" ? [directory("outer/a/b")]
      : [directory("outer/a/b/left"), directory("outer/a/b/right")];
    return { ok: true, json: async () => ({ entries, total: entries.length, page: 0, totalPages: 1, totalChanges: 2, repository: true }) };
  };
  f.fetcher.mockImplementation(response);
  (f.document.querySelector(mode === "files" ? ".refresh" : '[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const node = (path: string) => f.document.querySelector('summary[title="' + path + '"]')!.parentElement!;
  const toggle = (path: string, open: boolean) => { const folder = node(path); folder.toggleAttribute("open", open); folder.dispatchEvent(new f.document.defaultView!.Event("toggle")); };
  expect(node("outer").hasAttribute("open")).toBe(false); const length = f.history.length; toggle("outer", true);
  await vi.waitFor(() => expect(f.document.querySelector('summary[title="outer/a/b/right"]')).not.toBeNull());
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  for (const path of ["outer", "outer/a", "outer/a/b"]) expect(node(path).hasAttribute("open")).toBe(true);
  for (const path of ["outer/a/b/left", "outer/a/b/right"]) expect(node(path).hasAttribute("open")).toBe(false);
  expect(f.history.length).toBe(length);
  const calls = f.fetcher.mock.calls.length, inner = node("outer/a"); toggle("outer/a", false); toggle("outer", false); toggle("outer", true);
  expect(node("outer/a")).toBe(inner); expect(inner.hasAttribute("open")).toBe(true); expect(f.fetcher.mock.calls).toHaveLength(calls);
  toggle("outer/a", false); f.document.defaultView!.dispatchEvent(new f.document.defaultView!.Event("beforeunload")); const url = f.document.defaultView!.location.href;
  (f.document.querySelector(".refresh") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(node("outer").hasAttribute("open")).toBe(true); expect(node("outer/a").hasAttribute("open")).toBe(false);
  f.document.body.replaceChildren(); const restored = client(null, "", url, response,'/project',f.storage); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelector('summary[title="outer"]')!.parentElement!.hasAttribute("open")).toBe(true);
  expect(restored.document.querySelector('summary[title="outer/a"]')!.parentElement!.hasAttribute("open")).toBe(false);
  expect(restored.document.querySelector('summary[title="outer/a/b"]')).toBeNull(); restored.document.body.replaceChildren();
});

test.each(["files", "changes"].flatMap(mode => ["file", "mixed", "blocked", "paged", "empty"].map(stop => ({ mode, stop }))))("stops automatic $mode expansion at a $stop directory", async ({ mode, stop }) => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async input => {
    if (input.searchParams.get("api") !== (mode === "files" ? "tree" : "changes")) return original(input);
    const entry = input.searchParams.get("entry"), folder = { name: "child", path: "outer/child", directory: true, changes: 1, blocked: stop === "blocked", error: "denied" }, file = { name: "file.ts", path: "outer/file.ts", directory: false, index: "M", worktree: " " };
    const entries = entry ? stop === "file" ? [file] : stop === "mixed" ? [folder, file] : stop === "empty" ? [] : [folder] : [{ name: "outer", path: "outer", directory: true, changes: 1 }];
    return { ok: true, json: async () => ({ entries, total: entry && stop === "paged" ? 101 : entries.length, page: 0, totalPages: entry && stop === "paged" ? 2 : 1, totalChanges: 1, repository: true }) };
  });
  (f.document.querySelector(mode === "files" ? ".refresh" : '[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const folder = f.document.querySelector('summary[title="outer"]')!.parentElement!; folder.setAttribute("open", ""); folder.dispatchEvent(new f.document.defaultView!.Event("toggle"));
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.fetcher.mock.calls.some(([url]) => url.searchParams.get("entry") === "outer/child")).toBe(false);
  expect(f.document.querySelector('summary[title="outer/child"]')?.parentElement!.hasAttribute("open") ?? false).toBe(false);
  f.document.body.replaceChildren();
});

test.each(["files", "changes"])("stops a pending %s chain when its parent closes and resumes through a read failure and retry", async mode => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const original = f.fetcher.getMockImplementation()!;
  let finish!: (response: WorkspaceResponse) => void, fail = true;
  f.fetcher.mockImplementation(async input => {
    if (input.searchParams.get("api") !== (mode === "files" ? "tree" : "changes")) return original(input);
    const entry = input.searchParams.get("entry") || "";
    if (entry === "outer") return new Promise(resolve => { finish = resolve; });
    if (entry === "outer/child" && fail) { fail = false; return { ok: false, json: async () => ({ error: "read denied" }) }; }
    const entries = entry ? [{ name: "file.ts", path: entry + "/file.ts", directory: false, index: "M", worktree: " " }] : [{ name: "outer", path: "outer", directory: true, changes: 1 }];
    return { ok: true, json: async () => ({ entries, total: 1, page: 0, totalPages: 1, totalChanges: 1, repository: true }) };
  });
  (f.document.querySelector(mode === "files" ? ".refresh" : '[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const folder = f.document.querySelector('summary[title="outer"]')!.parentElement!;
  const toggle = (open: boolean) => { folder.toggleAttribute("open", open); folder.dispatchEvent(new f.document.defaultView!.Event("toggle")); };
  toggle(true); toggle(false); finish({ ok: true, json: async () => ({ entries: [{ name: "child", path: "outer/child", directory: true, changes: 1 }], total: 1, page: 0, totalPages: 1, totalChanges: 1, repository: true }) });
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const child = f.document.querySelector('summary[title="outer/child"]')!.parentElement!; expect(child.hasAttribute("open")).toBe(false);
  toggle(true); await vi.waitFor(() => expect(child.textContent).toContain("read denied")); expect(child.hasAttribute("open")).toBe(true);
  (child.querySelector('button[aria-label="重试"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(child.querySelector(mode === "files" ? ".tree-file" : ".change-file")!.getAttribute("title")).toBe("outer/child/file.ts"); f.document.body.replaceChildren();
});

test.each(["files", "changes"])("automatically loads the next %s directory page only once without a button or a history entry", async (mode) => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (input) => {
    const url = new URL(String(input)); if (url.searchParams.get("api") !== (mode === "files" ? "tree" : "changes")) return original(input);
    const page = Number(url.searchParams.get("page")), entries = Array.from({ length: page ? 1 : 100 }, (_, i) => {
      const name = "file-" + (page ? 100 : i) + ".ts"; return { name, path: name, directory: false, index: "M", worktree: " " };
    });
    return { ok: true, json: async () => ({ entries, page, total: 101, totalPages: 2, totalChanges: 101, repository: true, branch: "main" }) };
  });
  (f.document.querySelector(mode === "files" ? ".refresh" : '[data-list="changes"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const selector = mode === "files" ? ".tree-file" : ".change-file";
  expect(f.document.querySelectorAll(selector)).toHaveLength(100); expect(f.document.querySelector(".load-more")).toBeNull();
  const sentinel = f.document.querySelector(".navigation-continuation")!, observer = f.observers.find((item) => item.target === sentinel)!;
  const calls = f.fetcher.mock.calls.length, historyLength = f.history.length; observer.fire(); observer.fire();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(f.fetcher.mock.calls).toHaveLength(calls + 1);
  expect(f.document.querySelectorAll(selector)).toHaveLength(101); expect(f.document.querySelector(".navigation-continuation")).toBeNull(); expect(f.history.length).toBe(historyLength);
  f.document.body.replaceChildren(); expect(f.observers.every((item) => item.disconnected)).toBe(true);
});

test.each(["files", "changes"])("keeps a pending %s directory read and its expanded state when switching lists", async (mode) => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const original = f.fetcher.getMockImplementation()!;
  let finish!: (response: Awaited<ReturnType<typeof f.fetcher>>) => void;
  f.fetcher.mockImplementation(async (input) => {
    const url = new URL(String(input)); if (url.searchParams.get("api") !== (mode === "files" ? "tree" : "changes")) return original(input);
    if (url.searchParams.get("entry") === "src") return new Promise((resolve) => { finish = resolve; });
    return { ok: true, json: async () => ({ entries: [{ name: "src", path: "src", directory: true, changes: 1 }], page: 0, total: 1, totalPages: 1, totalChanges: 1, repository: true }) };
  });
  (f.document.querySelector(mode === "files" ? ".refresh" : '[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const folder = f.document.querySelector('summary[title="src"]')!.parentElement!; folder.setAttribute("open", ""); folder.dispatchEvent(new f.document.defaultView!.Event("toggle"));
  expect(f.files.controllers.size).toBe(1); (f.document.querySelector(mode === "files" ? '[data-list="changes"]' : '[data-list="files"]') as HTMLElement).click();
  finish({ ok: true, json: async () => ({ entries: [{ name: "child.ts", path: "src/child.ts", directory: false, index: "M", worktree: " " }], page: 0, total: 1, totalPages: 1, totalChanges: 1, repository: true }) });
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const calls = f.fetcher.mock.calls.length;
  (f.document.querySelector('[data-list="' + mode + '"]') as HTMLElement).click();
  expect(f.fetcher.mock.calls).toHaveLength(calls); expect(f.document.querySelector('summary[title="src"]')!.parentElement).toBe(folder); expect(folder.hasAttribute("open")).toBe(true);
  expect(folder.querySelector(mode === "files" ? ".tree-file" : ".change-file")!.getAttribute("title")).toBe("src/child.ts"); f.document.body.replaceChildren();
});

test("switches from the mobile list to content and returns without losing tabs or scroll", async () => {
  const f = client(); await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
  const navigation = f.document.querySelector(".file-navigation") as HTMLElement, content = f.document.querySelector(".content-body") as HTMLElement;
  expect(f.files.dataset.view).toBe("list"); navigation.scrollTop = 180;
  (f.document.querySelector(".tree-file") as HTMLElement).click();
  await vi.waitFor(() => expect(content.textContent).toBe("file:all"));
  expect(f.files.dataset.view).toBe("content"); content.scrollTop = 260; content.scrollLeft = 25;
  (f.document.querySelector(".mobile-list") as HTMLElement).click();
  expect(f.files.dataset.view).toBe("list"); expect(navigation.scrollTop).toBe(180);
  (f.document.querySelector('[data-pane="chat"]') as HTMLElement).click();
  (f.document.querySelector('[data-pane="files"]') as HTMLElement).click();
  expect(navigation.scrollTop).toBe(180);
  (f.document.querySelector(".tree-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.scrollTop).toBe(260); expect(content.scrollLeft).toBe(25);
  expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
  (f.document.querySelector(".close-tab") as HTMLElement).click();
  expect(f.files.dataset.view).toBe("list"); expect(navigation.scrollTop).toBe(180); f.document.body.replaceChildren();
});

test("a pending refresh does not reopen content after returning to the list", async () => {
  const f = client(); await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
  (f.document.querySelector(".tree-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const content = f.document.querySelector(".content-body") as HTMLElement;
  content.scrollTop = 100;
  let finish!: (response: Awaited<ReturnType<typeof f.fetcher>>) => void;
  f.fetcher.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  (f.document.querySelector(".content-refresh") as HTMLElement).click();
  content.scrollTop = 300;
  (f.document.querySelector(".mobile-list") as HTMLElement).click();
  finish({ ok: true, json: async () => ({ html: "updated" }) });
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.files.dataset.view).toBe("list");
  (f.document.querySelector(".tree-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.scrollTop).toBe(300); f.document.body.replaceChildren();
});

test.each(["file", "diff"])("preserves the %s detail, scope, DOM and reading position through pane switches and history", async (kind) => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  if (kind === "diff") { (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  (f.document.querySelector(kind === "file" ? ".tree-file" : ".change-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.files as typeof f.files & { openFile(path: string, kind: string): void }).openFile("other.ts", kind);
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  if (kind === "diff") {
    const select = f.document.querySelector("select")!;
    for (const option of select.querySelectorAll("option")) option.toggleAttribute("selected", option.getAttribute("value") === "staged");
    select.dispatchEvent(new f.document.defaultView!.Event("change")); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  }
  const app = f.document.querySelector("agentbot-workspace") as HTMLElement, content = f.document.querySelector(".content-body") as HTMLElement;
  const tabBar = f.document.querySelector(".file-tabs") as HTMLElement, preview = content.firstElementChild;
  Object.defineProperty(tabBar, "clientHeight", { get: () => app.dataset.pane === "files" ? 33 : 0 });
  content.scrollTop = 340; content.scrollLeft = 25; tabBar.scrollLeft = 120;
  const calls = f.fetcher.mock.calls.length, route = { ...f.history.state!.route };
  for (const pane of ["chat", "tasks", "files"]) (f.document.querySelector('button[data-pane="' + pane + '"]') as HTMLElement).click();
  expect(f.history.state!.route).toEqual(route); expect(f.files.dataset.view).toBe("content");
  expect(content.firstElementChild).toBe(preview); expect(content.scrollTop).toBe(340); expect(content.scrollLeft).toBe(25); expect(tabBar.scrollLeft).toBe(120);
  expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2); expect(f.fetcher.mock.calls).toHaveLength(calls);
  for (const pane of ["tasks", "chat", "files"]) { f.history.back(); expect(app.dataset.pane).toBe(pane); }
  for (const pane of ["chat", "tasks", "files"]) { f.history.forward(); expect(app.dataset.pane).toBe(pane); }
  expect(content.firstElementChild).toBe(preview); expect(content.scrollTop).toBe(340); expect(content.scrollLeft).toBe(25); expect(tabBar.scrollLeft).toBe(120);
  expect(f.history.state!.route).toEqual(route); expect(f.fetcher.mock.calls).toHaveLength(calls);
  (f.document.querySelector('.mobile-list') as HTMLElement).click(); expect(f.files.dataset.view).toBe("list");
  f.document.body.replaceChildren();
});

test("keeps each scaffold mounted with its own scrolling, expanded groups and input state", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const app = f.document.querySelector("agentbot-workspace") as HTMLElement, tasks = f.document.querySelector("workspace-task-list") as HTMLElement;
  const chat = f.document.querySelector("workspace-chat")!, body = chat.querySelector(".chat-body") as HTMLElement, input = chat.querySelector("textarea")!;
  Object.defineProperty(tasks, "clientHeight", { get: () => app.dataset.pane === "tasks" ? 700 : 0 });
  Object.defineProperty(body, "clientHeight", { get: () => app.dataset.pane === "chat" ? 600 : 0 });
  Object.defineProperty(input, "clientHeight", { get: () => app.dataset.pane === "chat" ? 58 : 0 });
  const group = f.document.createElement("details"); group.open = true; tasks.append(group);
  (f.document.querySelector('button[data-pane="tasks"]') as HTMLElement).click(); tasks.scrollTop = 180; tasks.scrollLeft = 15;
  (f.document.querySelector('button[data-pane="chat"]') as HTMLElement).click();
  tasks.scrollTop = tasks.scrollLeft = 0; body.scrollTop = 260; body.scrollLeft = 30; input.value = "retained input"; input.scrollTop = 20;
  (f.document.querySelector('button[data-pane="files"]') as HTMLElement).click(); body.scrollTop = body.scrollLeft = input.scrollTop = 0;
  (f.document.querySelector('button[data-pane="tasks"]') as HTMLElement).click();
  expect(f.document.querySelector("workspace-task-list")).toBe(tasks); expect(tasks.querySelector("details")).toBe(group); expect(group.open).toBe(true);
  expect(tasks.scrollTop).toBe(180); expect(tasks.scrollLeft).toBe(15);
  (f.document.querySelector('button[data-pane="chat"]') as HTMLElement).click();
  expect(f.document.querySelector("workspace-chat")).toBe(chat); expect(body.scrollTop).toBe(260); expect(body.scrollLeft).toBe(30);
  expect(input.value).toBe("retained input"); expect(input.scrollTop).toBe(20); expect(input.disabled).toBe(true);
  const length = f.history.length; (f.document.querySelector('button[data-pane="chat"]') as HTMLElement).click(); expect(f.history.length).toBe(length);
  f.document.body.replaceChildren();
});

test("browser back and forward restore files, reading positions and the list without adding duplicate entries", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const content = f.document.querySelector(".content-body") as HTMLElement, navigation = f.document.querySelector(".file-navigation") as HTMLElement;
  navigation.scrollTop = 180; (f.document.querySelector(".tree-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); content.scrollTop = 200; content.scrollLeft = 40;
  (f.files as typeof f.files & { openFile(path: string, kind: string): void }).openFile("other.ts", "file");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); content.scrollTop = 390;
  expect(f.history.length).toBe(3); f.history.back(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('[aria-selected="true"]')!.getAttribute("title")).toBe("file.ts");
  expect(content.scrollTop).toBe(200); expect(content.scrollLeft).toBe(40);
  f.history.back(); expect(f.files.dataset.view).toBe("list"); expect(navigation.scrollTop).toBe(180); expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2);
  f.history.forward(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(content.scrollTop).toBe(200);
  f.history.forward(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(content.scrollTop).toBe(390);
  (f.document.querySelector('[aria-selected="true"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.history.length).toBe(3);
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.history.state!.route.tab!.path).toBe("other.ts");
  f.history.back(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.history.forward(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.history.state!.route.listMode).toBe("changes"); expect(f.document.querySelector('[aria-selected="true"]')!.getAttribute("title")).toBe("other.ts");
  f.document.body.replaceChildren();
});

test("navigates back from file content to its Diff scope, list mode and workspace pane", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const fileTree = f.document.querySelector(".file-navigation")!, content = f.document.querySelector(".content-body") as HTMLElement;
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const changes = f.document.querySelector(".file-navigation")!;
  (f.document.querySelector(".change-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); content.scrollTop = 200;
  const select = f.document.querySelector("select")!;
  for (const option of select.querySelectorAll("option")) option.toggleAttribute("selected", option.getAttribute("value") === "staged");
  select.dispatchEvent(new f.document.defaultView!.Event("change")); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); content.scrollTop = 100;
  (f.document.querySelector(".file-content") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.history.back(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(content.textContent).toBe("diff:staged"); expect(content.scrollTop).toBe(100);
  f.history.back(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(content.textContent).toBe("diff:all"); expect(content.scrollTop).toBe(200);
  f.history.back(); expect(f.files.dataset.view).toBe("list"); expect(f.document.querySelector(".file-navigation")).toBe(changes);
  f.history.back(); expect(f.document.querySelector(".file-navigation")).toBe(fileTree); expect(f.history.state!.route.listMode).toBe("files");
  f.history.forward(); expect(f.document.querySelector(".file-navigation")).toBe(changes);
  (f.document.querySelector('[data-pane="chat"]') as HTMLElement).click(); expect(f.history.state!.route.pane).toBe("chat");
  f.history.back(); expect(f.document.querySelector("agentbot-workspace")!.getAttribute("data-pane")).toBe("files");
  expect(f.history.state!.route.listMode).toBe("changes"); f.document.body.replaceChildren();
});

test("restores compact URL state independently of browser history", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".content-body") as HTMLElement).scrollTop = 250;
  f.document.defaultView!.dispatchEvent(new f.document.defaultView!.Event("beforeunload")); const state = f.history.state!, url = f.document.defaultView!.location.href;
  expect(JSON.stringify(state)).not.toContain("file:all"); f.document.body.replaceChildren();
  const restored = client(state, "", url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.files.dataset.view).toBe("content"); expect(restored.document.querySelector('[aria-selected="true"]')!.getAttribute("title")).toBe("file.ts");
  expect((restored.document.querySelector(".content-body") as HTMLElement).scrollTop).toBe(250); restored.document.body.replaceChildren();
  const foreign = client({ ...state, workspace: state.workspace.replace("token", "other-token") }, "", url); await vi.waitFor(() => expect(foreign.files.controllers.size).toBe(0));
  expect(foreign.files.dataset.view).toBe("content"); expect((foreign.document.querySelector(".content-body") as HTMLElement).scrollTop).toBe(250); foreign.document.body.replaceChildren();
});

test("a copied URL restores Unicode tabs, Diff scope and the selected pane in a new browser history", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const path = "子目录/中 文 [x]&.ts", original = "旧 [x].ts";
  (f.files as typeof f.files & { openFile(path: string, kind: string, original: string): void }).openFile(path, "diff", original);
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const select = f.document.querySelector("select")!;
  for (const option of select.querySelectorAll("option")) option.toggleAttribute("selected", option.getAttribute("value") === "staged");
  select.dispatchEvent(new f.document.defaultView!.Event("change")); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const content = f.document.querySelector(".content-body") as HTMLElement; content.scrollTop = 340; content.scrollLeft = 25;
  (f.document.querySelector('button[data-pane="chat"]') as HTMLElement).click(); const url = f.document.defaultView!.location.href;
  expect(new URL(url).searchParams.get("entry")).toBe(path); expect(new URL(url).searchParams.get("original")).toBe(original); expect(url).not.toContain("diff:staged");
  f.document.body.replaceChildren(); const restored = client(null, "", url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelector("agentbot-workspace")!.getAttribute("data-pane")).toBe("chat"); expect(restored.files.dataset.view).toBe("content");
  expect(restored.document.querySelectorAll(".file-tab")).toHaveLength(2); expect(restored.document.querySelector('[aria-selected="true"]')!.getAttribute("title")).toBe(path);
  expect(restored.document.querySelector(".content-body")!.textContent).toBe("diff:staged");
  (restored.document.querySelector('button[data-pane="files"]') as HTMLElement).click();
  expect((restored.document.querySelector(".content-body") as HTMLElement).scrollTop).toBe(340); expect((restored.document.querySelector(".content-body") as HTMLElement).scrollLeft).toBe(25);
  restored.document.body.replaceChildren();
});

test("restores expanded trees and loaded directory pages for both list modes from local state", async () => {
  const response = async (input: URL): Promise<WorkspaceResponse> => {
    const url = new URL(String(input)), mode = url.searchParams.get("api"), entry = url.searchParams.get("entry") || "", page = Number(url.searchParams.get("page"));
    let entries: Array<{ name: string; path: string; directory: boolean; changes?: number; index?: string; worktree?: string }>, total: number;
    if (mode === "tree" && !entry) { entries = page ? [{ name: "z-last", path: "z-last", directory: true }] : Array.from({ length: 100 }, (_, i) => ({ name: "dir-" + i, path: "dir-" + i, directory: true })); total = 101; }
    else if (mode === "tree") { entries = [{ name: "child.ts", path: entry + "/child.ts", directory: false }]; total = 1; }
    else if (!entry) { entries = [{ name: "src", path: "src", directory: true, changes: 123 }]; total = 1; }
    else if (entry === "src") { entries = [{ name: "lib", path: "src/lib", directory: true, changes: 123 }]; total = 1; }
    else { entries = Array.from({ length: page ? 23 : 100 }, (_, i) => ({ name: "file-" + (page * 100 + i) + ".ts", path: entry + "/file-" + (page * 100 + i) + ".ts", directory: false, index: "M", worktree: " " })); total = 123; }
    return { ok: true, json: async () => ({ entries, total, totalChanges: 123, page, totalPages: Math.ceil(total / 100), repository: true }) };
  };
  const f = client(null, "", undefined, response); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const loadNext = () => { const sentinel = f.document.querySelector(".navigation-continuation")!; f.observers.find(observer => observer.target === sentinel)!.fire(); };
  const expand = (path: string) => { const node = f.document.querySelector('summary[title="' + path + '"]')!.parentElement!; node.setAttribute("open", ""); node.dispatchEvent(new f.document.defaultView!.Event("toggle")); };
  loadNext(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expand("z-last"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".file-navigation") as HTMLElement).scrollTop = 150;
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expand("src"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expand("src/lib"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  loadNext(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); (f.document.querySelector(".file-navigation") as HTMLElement).scrollTop = 270;
  f.document.defaultView!.dispatchEvent(new f.document.defaultView!.Event("beforeunload")); const url = f.document.defaultView!.location.href; f.document.body.replaceChildren();
  expect(decodeURIComponent(url)).not.toContain('"expanded"'); expect(decodeURIComponent(url)).not.toContain('"pages"');
  const restored = client(null, "", url, response,'/project',f.storage); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelectorAll(".change-file")).toHaveLength(123); expect((restored.document.querySelector(".file-navigation") as HTMLElement).scrollTop).toBe(270);
  expect(restored.document.querySelector('summary[title="src/lib"]')!.parentElement!.hasAttribute("open")).toBe(true);
  (restored.document.querySelector('[data-list="files"]') as HTMLElement).click(); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelector('summary[title="z-last"]')!.parentElement!.hasAttribute("open")).toBe(true);
  expect(restored.document.querySelector('.tree-file[title="z-last/child.ts"]')).not.toBeNull(); expect((restored.document.querySelector(".file-navigation") as HTMLElement).scrollTop).toBe(150);
  expect(restored.fetcher.mock.calls.some(([url]) => url.searchParams.get("api") === "tree" && url.searchParams.get("page") === "1")).toBe(true);
  restored.document.body.replaceChildren();
});

test("scrolling updates the URL without adding history or embedding file content", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ html: '<pre class="code">private file content</pre>' }) }));
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const content = f.document.querySelector(".content-body") as HTMLElement, length = f.history.length; content.scrollTop = 410;
  content.dispatchEvent(new f.document.defaultView!.Event("scroll"));
  await vi.waitFor(() => expect(decodeURIComponent(f.document.defaultView!.location.hash)).toContain('"scrollTop":410'));
  expect(f.history.length).toBe(length); expect(f.document.defaultView!.location.href).not.toContain("private"); f.document.body.replaceChildren();
});

test.each(["?entry=../secret.txt", "?pane=invalid", "#workspace=%ZZ", "#workspace=%7B%22v%22%3A9%7D"])("rejects malformed URL state safely: %s", async (suffix) => {
  const url = new URL("http://localhost/workspace/token?path=/project");
  if (suffix.startsWith("?")) for (const [key,value] of new URLSearchParams(suffix.slice(1))) url.searchParams.set(key,value); else url.hash = suffix;
  const f = client(null, "", url.toString()); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.files.dataset.view).toBe("list"); expect(f.document.querySelector('.workspace-notice[role="status"]')!.textContent).toContain("无法还原");
  expect(f.fetcher.mock.calls.every(([url]) => !["file","diff"].includes(url.searchParams.get("api") || ""))).toBe(true); f.document.body.replaceChildren();
});

test("does not append duplicate pages if a directory shrinks while restoring or scrolling", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries: [{ name: "file.ts", path: "file.ts", directory: false }], total: 101, page: 0, totalPages: 2 }) }));
  (f.document.querySelector(".refresh") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries: [{ name: "file.ts", path: "file.ts", directory: false }], total: 1, page: 0, totalPages: 1 }) }));
  f.observers.find(observer => observer.target === f.document.querySelector(".navigation-continuation"))!.fire(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelectorAll(".tree-file")).toHaveLength(1); expect(f.document.querySelector(".navigation-message.error")!.textContent).toContain("目录内容发生变化"); f.document.body.replaceChildren();
});

test.each(["files", "changes"])("returns directly to the %s list from either folder control without losing tabs or reading position", async (mode) => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  if (mode === "changes") { (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  const navigation = f.document.querySelector(".file-navigation") as HTMLElement, content = f.document.querySelector(".content-body") as HTMLElement;
  if (mode === "changes") Object.defineProperty(navigation, "clientHeight", { get: () => f.files.dataset.view === "list" ? 600 : 0 });
  navigation.scrollTop = 180; (f.document.querySelector(mode === "files" ? ".tree-file" : ".change-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.files as typeof f.files & { openFile(path: string, kind: string): void }).openFile("other.ts", mode === "files" ? "file" : "diff");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector(".mobile-list")!.getAttribute("aria-label")).toBe(mode === "files" ? "返回文件列表" : "返回改动列表");
  expect(f.document.querySelector(".mobile-list svg")!.innerHTML).toBe(f.document.querySelector('.file-toolbar [data-list="files"] svg')!.innerHTML);
  content.scrollTop = 340; content.scrollLeft = 25;
  for (const selector of [".mobile-list", 'button[data-pane="files"]']) {
    const index = f.history.state!.index; (f.document.querySelector(selector) as HTMLElement).click();
    expect(f.files.dataset.view).toBe("list"); expect(f.history.state!.index).toBe(index + 1); expect(f.history.state!.route.listMode).toBe(mode);
    expect(f.document.querySelector(".file-navigation")).toBe(navigation); expect(navigation.scrollTop).toBe(180); expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2);
    const length = f.history.length; (f.document.querySelector('button[data-pane="files"]') as HTMLElement).click(); expect(f.history.length).toBe(length);
    f.history.back(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(f.files.dataset.view).toBe("content"); expect(content.scrollTop).toBe(340); expect(content.scrollLeft).toBe(25);
    expect(f.document.querySelector('[aria-selected="true"]')!.getAttribute("title")).toBe("other.ts");
  }
  f.document.body.replaceChildren();
});

test("opens Markdown file links inside the workspace and supports direct entry URLs", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ html: '<article class="markdown-body"><a data-workspace-entry="linked.ts" href="http://localhost/workspace/token?path=/project&amp;entry=linked.ts">Linked file</a></article>' }) }));
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const link = f.document.querySelector("a[data-workspace-entry]")!;
  const event = new f.document.defaultView!.Event("click", { bubbles: true, cancelable: true }); Object.defineProperty(event, "button", { value: 0 }); link.dispatchEvent(event);
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(event.defaultPrevented).toBe(true);
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("entry")).toBe("linked.ts"); expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2);
  f.history.back(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(f.history.state!.route.tab!.path).toBe("file.ts"); f.document.body.replaceChildren();
  const direct = client(null, "linked.ts"); await vi.waitFor(() => expect(direct.files.controllers.size).toBe(0));
  expect(direct.history.state!.route.tab!.path).toBe("linked.ts"); expect(direct.files.dataset.view).toBe("content"); direct.document.body.replaceChildren();
});
