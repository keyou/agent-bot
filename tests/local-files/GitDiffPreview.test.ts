import { browserFetch as fetch, renderBrowserEvent } from "./BrowserDocument.js";
import { renderFileDocument } from "../../src/rendering/FileDocument.js";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runInNewContext } from "node:vm";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";
import { highlightRecordedPatch, readGitFileDiff, renderGitFileDiff, renderRecordedDiff } from "../../src/local-files/GitDiffPreview.js";
import * as gitDiffPreview from "../../src/local-files/GitDiffPreview.js";
import * as inlineChanges from "../../src/local-files/InlineDiff.js";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";
import { WorkspaceDiffPreview } from "../../src/local-files/WorkspaceDiffPreview.js";
import { createTurnViewState } from "../../src/presentation/TurnStateReducer.js";

const directories: string[] = [];
const servers: LocalFileViewerServer[] = [];
const gitConfigs = new Map<string, string>();
const readOriginal = readGitFileDiff;
afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  for (const server of servers.splice(0)) await server.close();
  for (const directory of directories.splice(0)) fs.rmSync(directory, { recursive: true, force: true });
  gitConfigs.clear();
});

function directory(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-git-preview-"));
  directories.push(root); return root;
}
function git(cwd: string, ...args: string[]): string {
  let global = gitConfigs.get(cwd);
  if (!global) {
    global = path.join(directory(), "global-config"); fs.writeFileSync(global, ""); gitConfigs.set(cwd, global);
  }
  return execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_GLOBAL: global, GIT_CONFIG_NOSYSTEM: "1" },
  });
}
function repository(commit = true): string {
  const root = directory();
  git(root, "init"); git(root, "config", "user.name", "Preview Test"); git(root, "config", "user.email", "preview@example.invalid");
  if (commit) {
    fs.writeFileSync(path.join(root, "file.ts"), "const value = 1;\nkeep();\n");
    git(root, "add", "."); git(root, "commit", "-m", "initial");
  }
  return root;
}
async function viewer(root: string) {
  const state = createTurnViewState("session", "turn", Date.now());
  state.projectCwd = root;
  const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0,
    stateDirectory: path.join(directory(), "viewer"), getTurnSnapshot: () => state });
  servers.push(server); await server.start();
  return { server, state };
}

function previewClient(script: string, content: string, hash = "", navigationType = "navigate") {
  const { document } = parseHTML('<html><head><script src="https://viewer.test/assets/viewer.js"></script></head><body><header id="viewer-header"><h1 id="viewer-title" data-file-path="file.ts">file.ts</h1><span id="viewer-metadata"></span></header><main id="viewer-content">' + content + '</main></body></html>');
  const header = document.getElementById("viewer-header")!;
  Object.assign(header, { getBoundingClientRect: () => ({ height: 48 }) });
  if (document.querySelector(".git-diff")) {
    header.insertAdjacentHTML("beforeend", '<button id="diff-previous" disabled></button><button id="diff-next" disabled></button>');
  }
  const positions = new Map<string, ReturnType<typeof vi.fn>>(), frames: Array<() => void> = [], requests = vi.fn();
  const listeners = new Map<string, () => void>();
  const window = {
    location: { hash }, innerHeight: 800, scrollX: 0, scrollY: 0,
    history: { pushState: vi.fn((_state: unknown, _title: string, hash: string) => { window.location.hash = hash; }) },
    addEventListener: (event: string, fn: () => void) => listeners.set(event, fn),
    scrollTo: vi.fn((left: number, top: number) => { window.scrollX = left; window.scrollY = top; }),
  };
  const lines = [...document.querySelectorAll<HTMLElement>(".line")];
  Object.defineProperty(document.documentElement, "scrollHeight", { value: 54 + lines.length * 20 });
  lines.forEach((line, index) => {
    const position = vi.fn(); line.scrollIntoView = position; positions.set(line.id, position);
    Object.assign(line, { getBoundingClientRect: () => ({ top: 54 + index * 20 - window.scrollY, bottom: 74 + index * 20 - window.scrollY }) });
  });
  const flush = () => { for (const frame of frames.splice(0)) frame(); };
  runInNewContext(script, Object.assign(window, { self: window, EventTarget, Event, MessageEvent, atob, btoa, TextEncoder, TextDecoder, URL, document, window, fetch: requests, performance: { getEntriesByType: () => [{ type: navigationType }] }, requestAnimationFrame: (fn: () => void) => frames.push(fn) }));
  flush();
  return { document, positions, requests, window, listeners, flush,
    previous: document.querySelector<HTMLButtonElement>("#diff-previous"), next: document.querySelector<HTMLButtonElement>("#diff-next") };
}

async function previewScript() {
  const root = directory(), { server } = await viewer(root);
  return (await fetch(new URL("/assets/viewer.js", server.createWorkspaceUrl(root)!))).text();
}

function separatedDiff() {
  const source = Array.from({ length: 260 }, (_, index) => "line " + (index + 1)); source[120] = "changed"; source[220] = "later";
  return renderGitFileDiff("diff --git a/file.ts b/file.ts\n@@ -121 +121 @@\n-line 121\n+changed\n@@ -221 +221 @@\n-line 221\n+later\n", source.join("\n") + "\n")!;
}

test("centers the first line of contiguous changes, keeps horizontal scrolling and records jumps without SSE", async () => {
  const f = previewClient(await previewScript(), separatedDiff());
  expect(f.window.scrollTo).toHaveBeenCalledExactlyOnceWith(0, 2040);
  expect(f.previous!.disabled).toBe(true); expect(f.next!.disabled).toBe(false);
  f.window.scrollX = 130;
  f.next!.click();
  expect(f.window.scrollTo).toHaveBeenLastCalledWith(130, 4060);
  expect(f.window.location.hash).toBe("#diff-D221");
  expect(f.previous!.disabled).toBe(false); expect(f.next!.disabled).toBe(true);
  f.previous!.click();
  expect(f.window.scrollTo).toHaveBeenLastCalledWith(130, 2040);
  expect(f.window.location.hash).toBe("#diff-D121");
  expect(f.previous!.disabled).toBe(true); expect(f.next!.disabled).toBe(false);
  expect(f.window.history.pushState).toHaveBeenCalledTimes(2);
  expect(f.requests).not.toHaveBeenCalled();
});

test("keeps copied block URLs and scroll positions while highlighting the first edited line like Workspace", async () => {
  const f = previewClient(await previewScript(), separatedDiff(), "#diff-D221");
  expect(f.window.scrollY).toBe(4060);
  expect(f.document.querySelector(".diff-replacement.is-target-line")?.id).toBe("L221");
  f.window.scrollY = 3000; f.listeners.get("scroll")!();
  expect(f.previous!.disabled).toBe(false); expect(f.next!.disabled).toBe(false);
  f.previous!.click(); expect(f.window.scrollY).toBe(2040);
  expect(f.document.querySelector(".is-target-line")?.id).toBe("L121");
  f.window.location.hash = "#diff-D221"; f.listeners.get("hashchange")!(); f.flush();
  expect(f.window.scrollY).toBe(4060);
  expect([...f.document.querySelectorAll(".is-target-line")].map(row => row.id)).toEqual(["L221"]);
});

test("keeps separate blocks reachable when they share a clamped scroll position", async () => {
  const patch = "diff --git a/file.ts b/file.ts\n@@ -1,3 +1,3 @@\n-old\n+new\n keep\n-before\n+after\n";
  const f = previewClient(await previewScript(), renderGitFileDiff(patch, "new\nkeep\nafter\n")!);
  expect(f.window.scrollY).toBe(0);
  expect(f.previous!.disabled).toBe(true); expect(f.next!.disabled).toBe(false);
  f.next!.click();
  expect(f.window.scrollY).toBe(0); expect(f.window.location.hash).toBe("#diff-D3");
  expect(f.previous!.disabled).toBe(false); expect(f.next!.disabled).toBe(true);
  f.previous!.click();
  expect(f.window.location.hash).toBe("#diff-D1"); expect(f.previous!.disabled).toBe(true);
});

test.each(["reload", "back_forward"])("Diff %s leaves restored reading positions to browser history", async navigationType => {
  const f = previewClient(await previewScript(), separatedDiff(), "", navigationType);
  expect(f.window.scrollTo).not.toHaveBeenCalled();
  expect([...f.positions.values()].every(position => position.mock.calls.length === 0)).toBe(true);
});

test.each(["reload", "back_forward"])("anchored Diff %s highlights the anchor without resetting restored scrolling", async navigationType => {
  const f = previewClient(await previewScript(), separatedDiff(), "#L221", navigationType);
  expect(f.window.scrollTo).not.toHaveBeenCalled();
  expect([...f.positions.values()].every(position => position.mock.calls.length === 0)).toBe(true);
  expect(f.document.getElementById("L221")!.classList.contains("is-target-line")).toBe(true);
});

test("explicit line anchors take precedence over the first Diff change", async () => {
  const f = previewClient(await previewScript(), separatedDiff(), "#L221");
  expect(f.positions.get("L221")).toHaveBeenCalledExactlyOnceWith({ block: "start" }); expect(f.positions.get("D121")).not.toHaveBeenCalled();
  expect(f.document.getElementById("L221")!.classList.contains("is-target-line")).toBe(true); expect(f.document.getElementById("viewer-title")!.textContent).toBe("file.ts:221");
});

test.each(["#D121", "#unknown", "#%ZZ"])("Diff does not override a supplied fragment %s", async hash => {
  const f = previewClient(await previewScript(), separatedDiff(), hash);
  expect(f.window.scrollTo).not.toHaveBeenCalled();
  expect([...f.positions.values()].every(position => position.mock.calls.length === 0)).toBe(true);
});

test.each([
  ["@@ -1 +1,2 @@\n keep\n+added\n", "keep\nadded\n", "L2"],
  ["@@ -1,2 +1 @@\n keep\n-removed\n", "keep\n", "D2"],
  ["@@ -1,2 +0,0 @@\n-one\n-two\n", "", "D1"],
  ["@@ -1,2 +1,2 @@\n-one\n-two\n+first\n+second\n", "first\nsecond\n", "L1"],
] as const)("highlights the first current line or the first deletion for a removal-only diff: %s", async (patch, source, first) => {
  const f = previewClient(await previewScript(), renderGitFileDiff("diff --git a/file.ts b/file.ts\n" + patch, source)!);
  expect(f.window.scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0);
  expect(f.document.querySelector(".is-target-line")?.id).toBe(first);
  expect(f.previous!.disabled).toBe(true); expect(f.next!.disabled).toBe(true);
});

test("ordinary previews remain at the top without a requested anchor", async () => {
  const f = previewClient(await previewScript(), '<pre class="code"><span class="line" id="L1">plain</span></pre>');
  expect(f.positions.get("L1")).not.toHaveBeenCalled();
});

test("Diff clients use the configured base path without enabling live updates", async () => {
  const root = repository(), file = path.join(root, "file.ts"); fs.writeFileSync(file, "changed();\nkeep();\n");
  const server = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, publicBaseUrl: "http://viewer.test/agent", stateDirectory: directory() }); servers.push(server);
  const address = await server.start(), url = new URL(server.createFileUrl(file, undefined, { diff: true })!); url.hostname = "127.0.0.1"; url.port = String(address.port);
  const document = parseHTML(await (await fetch(url)).text()).document;
  expect(document.querySelector('script[src="/agent/assets/viewer.js"][defer]')).not.toBeNull(); expect(document.body.dataset.eventsUrl).toBeUndefined();
  expect([...document.querySelectorAll(".diff-navigation button")].map(button => button.getAttribute("aria-label"))).toEqual(["上一处改动", "下一处改动"]);
  expect([...document.querySelectorAll('.diff-navigation svg[stroke-width="1.7"] path')].map(arrow => arrow.getAttribute("d")))
    .toEqual(["M12 20V4m-6 6 6-6 6 6", "M12 4v16m-6-6 6 6 6-6"]);
  const script = await fetch(new URL("/agent/assets/viewer.js", url)); expect(script.status).toBe(200); expect(script.headers.get("content-type")).toContain("javascript");
});

test("compares HEAD with the worktree including both staged and unstaged changes", async () => {
  const root = repository(); const file = path.join(root, "file.ts");
  fs.writeFileSync(file, "const value = 2;\nkeep();\n"); git(root, "add", "file.ts");
  fs.writeFileSync(file, "const value = 3;\nkeep();\n");
  const diff = await readGitFileDiff(file);
  expect(diff).toContain("-const value = 1;"); expect(diff).toContain("+const value = 3;");
  expect(diff).not.toContain("const value = 2;");
  expect(git(root, "show", ":file.ts")).toContain("const value = 2;");
});

test("uses literal single-file paths and supports nested working directories", async () => {
  const root = repository(); const sub = path.join(root, "src"); fs.mkdirSync(sub);
  const file = path.join(sub, "中文 [x]& file.ts");
  fs.writeFileSync(file, "before\n"); fs.writeFileSync(path.join(sub, "other.ts"), "other before\n");
  git(root, "add", "."); git(root, "commit", "-m", "nested files");
  fs.writeFileSync(file, "after\n"); fs.writeFileSync(path.join(sub, "other.ts"), "other after\n");
  const diff = await readGitFileDiff(file);
  expect(diff).toContain("+after"); expect(diff).not.toContain("other after");
});

test("previews tracked deletions even when their containing directory has disappeared", async () => {
  const root = repository(); const sub = path.join(root, "gone"); fs.mkdirSync(sub);
  const file = path.join(sub, "deleted.ts"); fs.writeFileSync(file, "removed();\n");
  git(root, "add", "."); git(root, "commit", "-m", "add deletion fixture");
  fs.rmSync(sub, { recursive: true });
  expect(await readGitFileDiff(file)).toContain("-removed();");
  const { server } = await viewer(root);
  expect(server.createFileUrl(file)).toBeUndefined();
  const response = await fetch(server.createFileUrl(file, undefined, { diff: true })!);
  expect(response.status).toBe(200);
  const { document } = parseHTML(await response.text());
  expect(document.querySelector(".diff-deletion")?.textContent).toContain("removed();");
  expect(document.querySelector(".actions")).toBeNull();
  expect(document.querySelectorAll(".diff-navigation button")).toHaveLength(2);
});

test.each([false, true])("newly staged files use ordinary previews with an existing HEAD: %s", async (commit) => {
  const root = repository(commit); const file = path.join(root, "new.ts"); fs.writeFileSync(file, "newFile();\n");
  git(root, "add", "new.ts");
  const index = fs.readFileSync(path.join(root, ".git/index"));
  expect(await readGitFileDiff(file)).toBeUndefined();
  const { server } = await viewer(root);
  const document = parseHTML(await (await fetch(server.createFileUrl(file, undefined, { diff: true })!)).text()).document;
  expect(document.querySelector(".git-diff")).toBeNull(); expect(document.querySelector(".code")?.textContent).toContain("newFile();");
  expect(document.querySelector(".diff-navigation")).toBeNull();
  expect(fs.readFileSync(path.join(root, ".git/index"))).toEqual(index);
});

test("does not execute external diff, text conversion, clean/process filters or filesystem monitors", async () => {
  const root = repository(); const file = path.join(root, "file.ts");
  fs.writeFileSync(path.join(root, ".gitattributes"), "*.ts filter=preview diff=preview\n");
  git(root, "add", ".gitattributes"); git(root, "commit", "-m", "attributes");
  const marker = path.join(root, "executed");
  const executable = path.join(root, "unexpected.cjs");
  fs.writeFileSync(executable, `require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'executed');`);
  const command = `"${process.execPath.replaceAll("\\", "/")}" "${executable.replaceAll("\\", "/")}"`;
  for (const key of ["filter.preview.clean", "filter.preview.process", "diff.preview.command", "diff.preview.textconv", "core.fsmonitor"]) {
    git(root, "config", key, command);
  }
  git(root, "config", "filter.preview.required", "true");
  fs.writeFileSync(file, "changed();\n");
  expect(await readGitFileDiff(file)).toContain("+changed();");
  expect(fs.existsSync(marker)).toBe(false);
});

test("falls back for unchanged, untracked, non-repository, binary, oversized and missing files", async () => {
  const root = repository(); expect(await readGitFileDiff(path.join(root, "file.ts"))).toBeUndefined();
  const untracked = path.join(root, "untracked.ts"); fs.writeFileSync(untracked, "new\n");
  expect(await readGitFileDiff(untracked)).toBeUndefined();
  const outside = path.join(directory(), "outside.ts"); fs.writeFileSync(outside, "outside\n");
  expect(await readGitFileDiff(outside)).toBeUndefined();
  const binary = path.join(root, "binary.png"); fs.writeFileSync(binary, Buffer.from([0, 1, 2, 3]));
  git(root, "add", "binary.png"); git(root, "commit", "-m", "binary");
  fs.writeFileSync(binary, Buffer.from([0, 4, 5, 6])); expect(await readGitFileDiff(binary)).toBeUndefined();
  fs.writeFileSync(untracked, "x".repeat(2 * 1024 * 1024 + 1)); expect(await readGitFileDiff(untracked)).toBeUndefined();
  expect(await readGitFileDiff(path.join(root, "absent.ts"))).toBeUndefined();
});

test("missing Git degrades to an ordinary file preview", async () => {
  const root = repository(); const file = path.join(root, "file.ts"); fs.writeFileSync(file, "fallback();\n");
  const { server } = await viewer(root); vi.stubEnv("PATH", directory());
  const response = await fetch(server.createFileUrl(file, undefined, { diff: true })!);
  expect(response.status).toBe(200); const { document } = parseHTML(await response.text());
  expect(document.querySelector(".git-diff")).toBeNull(); expect(document.querySelector(".code")?.textContent).toContain("fallback");
});

test("merges highlighted edits into the entire file with correct numbers, anchors and escaped content", () => {
  const patch = 'diff --git a/file.ts b/file.ts\n--- a/file.ts\n+++ b/file.ts\n@@ -8,2 +8,2 @@\n-<script>bad()</script>\n+<img onerror="bad()">\n keep();\n\\ No newline at end of file\n';
  const prefix = Array.from({ length: 7 }, (_, index) => `unchanged ${index + 1}`);
  const { document } = parseHTML(renderGitFileDiff(patch, [...prefix, '<img onerror="bad()">', "keep();", "tail"].join("\n"))!);
  expect(document.querySelector("script, img")).toBeNull();
  expect(document.querySelector(".diff-deletion .diff-text")?.textContent).toBe("<script>bad()</script>");
  expect([...document.querySelectorAll(".diff-deletion .diff-number")].map((n) => n.textContent)).toEqual(["8", ""]);
  expect([...document.querySelectorAll(".diff-addition .diff-number")].map((n) => n.textContent)).toEqual(["", "8"]);
  expect([...document.querySelectorAll("#L9 .diff-number")].map((n) => n.textContent)).toEqual(["9", "9"]);
  expect(document.querySelector("#L8 a")?.getAttribute("href")).toBe("#L8");
  expect(document.querySelector("#L1 .diff-text")?.textContent).toBe(prefix[0]);
  expect(document.querySelector("#L10 .diff-text")?.textContent).toBe("tail");
  expect(document.querySelectorAll(".diff-hunk, .diff-meta")).toHaveLength(0);
});

function marked(html: string, selector = "") {
  const { document } = parseHTML(html);
  return [...document.querySelectorAll(selector + " .diff-inline-change")].map(node => node.textContent);
}

test("pairs consecutive removed and modified lines around insertions, retaining syntax and source text", () => {
  const before = ['const name = "safe";', "if (count < 120) return oldValue;"];
  const after = ["log();", 'const name = "fast";', "if (count > 340) return newValue;"];
  const patch = ["@@ -1,2 +1,3 @@", ...before.map(s => "-" + s), ...after.map(s => "+" + s)].join("\n");
  const html = renderRecordedDiff(patch, "file.ts", "file.ts");
  expect(marked(html, "#D1 .hljs-string")).toEqual(["safe"]);
  expect(marked(html, "#L2 .hljs-string")).toEqual(["fast"]);
  expect(marked(html, "#L1")).toEqual([]);
  expect(marked(html, "#D2")).toEqual(["<", "12", "old"]);
  expect(marked(html, "#L3")).toEqual([">", "34", "new"]);
  expect([...parseHTML(html).document.querySelectorAll(".diff-text")].map(node => node.textContent)).toEqual([...before, ...after]);
  const chat = highlightRecordedPatch(patch, "file.ts", "file.ts")!;
  expect(marked(chat, ".hljs-deletion")).toEqual(["safe", "<", "12", "old"]);
  expect(marked(chat, ".hljs-addition")).toEqual(["fast", ">", "34", "new"]);
});

test("keeps entities, Unicode graphemes and text intact when marking both sides of a Git diff", () => {
  const before = "文本 <tag> & '👩‍💻' 颜色：红色", after = "文本 <tag> & '👩‍🎨' 颜色：蓝色";
  const html = renderGitFileDiff(["diff --git a/file b/file", "@@ -1 +1 @@", "-" + before, "+" + after].join("\n"), after)!;
  expect(marked(html, ".diff-deletion")).toEqual(["👩‍💻", "红"]);
  expect(marked(html, ".diff-replacement")).toEqual(["👩‍🎨", "蓝"]);
  const { document } = parseHTML(html);
  expect(document.querySelector("tag")).toBeNull();
  expect(document.querySelector("#D1 .diff-text")?.textContent).toBe(before);
  expect(document.querySelector("#L1 .diff-text")?.textContent).toBe(after);
});

test("marks distant edits on both sides of a long wrapped description without marking the shared text", async () => {
  const shared = " browser pages in a persistent JavaScript session. ".repeat(10);
  const tail = ". Discover apps and verify outcomes.".repeat(20);
  const before = '    "description": "Operate built-in' + shared +
    "apps or existing local browser sessions; browser-operator/SKILL.md for the built-in browser" + tail + '",';
  const after = '    "description": "Operate configured' + shared +
    "apps or browser windows outside the configured browsers; browser-operator/SKILL.md for configured browsers" + tail + '",';
  const preview = await WorkspaceDiffPreview.create(directory(), before + "\n", after + "\n");
  const html = renderFileDocument(preview.document("tools.json", { diffOpen: "1" }).document);
  expect(marked(html, "#D1")).toEqual(["built-in", "existing local ", "session", "the built-in"]);
  expect(marked(html, "#L1")).toEqual(["configured", "windows outside the configured browser", "configured", "s"]);
  const { document } = parseHTML(html);
  expect(document.querySelector("#D1 .diff-text")?.textContent).toBe(before);
  expect(document.querySelector("#L1 .diff-text")?.textContent).toBe(after);
});

test("counts changed text independently of a long common prefix in recorded and chat diffs", () => {
  const prefix = "前缀".repeat(600);
  const patch = ["@@ -1 +1 @@", "-" + prefix + "👩‍💻", "+" + prefix + "👩‍🎨"].join("\n");
  expect(marked(renderRecordedDiff(patch, "file.txt", "file.txt"))).toEqual(["👩‍💻", "👩‍🎨"]);
  expect(marked(highlightRecordedPatch(patch, "file.txt", "file.txt")!)).toEqual(["👩‍💻", "👩‍🎨"]);
});

test("aligns long replacements around inserted rows and skips large blocks before reading text", () => {
  const label = "shared ".repeat(160);
  const before = [label + "old", "port: 120"], after = ["extra", label + "new", "port: 320"];
  const paired = inlineChanges.inlineDiff(2, 3, i => before[i], i => after[i]);
  expect(paired.map(({ left, right }) => [left, right])).toEqual([[0, 1], [1, 2]]);
  const read = vi.fn(() => label);
  expect(inlineChanges.inlineDiff(1, 16, read, read)).toEqual([]);
  expect(inlineChanges.inlineDiff(17, 17, read, read)).toEqual([]);
  expect(read).not.toHaveBeenCalled();
});

test("preserves markup and escaped characters inside a changed range across syntax tokens", () => {
  const html = inlineChanges.markInlineChanges('one<span>two&amp;</span>&lt;three&gt;four', [[2, 10], [13, 14]]);
  expect(marked(html)).toEqual(["e", "two&", "<th", ">"]);
  expect(parseHTML(html).document.querySelector("span:not(.diff-inline-change)")?.textContent).toBe("two&");
});

test("does not mark large rewrites, dissimilar lines, or changes separated by context or hunk boundaries", () => {
  const patch = [
    "@@ -1,2 +1,2 @@", "-value = 123", " context", "+value = 456",
    "@@ -5 +4,0 @@", "-name = first", "@@ -9,0 +9 @@", "+name = last",
    "@@ -12 +12 @@", "-            aaaaa", "+            bbbbb",
    "@@ -15 +15 @@", "-" + "a".repeat(1000) + "1".repeat(500), "+" + "a".repeat(1000) + "2".repeat(500),
    "@@ -22,30 +22,30 @@", ...Array(30).fill("-const a = 1;"), ...Array(30).fill("+const a = 2;"),
  ].join("\n");
  const html = renderRecordedDiff(patch, "file.txt", "file.txt");
  expect(html).toContain("diff-replacement");
  expect(html).not.toContain("diff-inline-change");
});

test("compares the whole replacement when a paged preview hides or clips one side", async () => {
  const compare = vi.spyOn(inlineChanges, "inlineDiff");
  const prefix = "context\n".repeat(600);
  const preview = await WorkspaceDiffPreview.create(directory(), prefix + "const size = 123;\n", prefix + "const size = 723;\n");
  const clipped = renderFileDocument(preview.document("file.ts", { diffRow: 89 }).document);
  expect(clipped).not.toContain('id="L601"');
  expect(marked(clipped, "#D601")).toEqual(["1"]);
  const folded = renderFileDocument(preview.document("file.ts", { diffStyle: "file" }).document);
  expect(folded).not.toContain('id="D601"');
  expect(marked(folded, "#L601")).toEqual(["7"]);
  const open = renderFileDocument(preview.document("file.ts", { diffOpen: "1" }).document);
  expect(marked(open, ".diff-text")).toEqual(["1", "7"]);
  expect(compare).toHaveBeenCalledTimes(1);
});

test("retains unchanged leading, trailing and inter-hunk context and reconstructs both file versions", async () => {
  const root = repository(); const file = path.join(root, "file.ts");
  const before = Array.from({ length: 60 }, (_, index) => `line ${index + 1}`);
  fs.writeFileSync(file, `${before.join("\n")}\n`); git(root, "add", "."); git(root, "commit", "-m", "long source");
  const after = [...before]; after.splice(44, 2, "replacement", "second", "third"); after.splice(9, 0, "inserted");
  fs.writeFileSync(file, `${after.join("\n")}\n`);
  const patch = (await readGitFileDiff(file))!;
  expect(patch.match(/^@@ /gmu)).toHaveLength(2);
  const { document } = parseHTML(renderGitFileDiff(patch, fs.readFileSync(file, "utf8"))!);
  const text = (selector: string) => [...document.querySelectorAll(selector)].map((row) => row.querySelector(".diff-text")!.textContent);
  expect(text(".line:not(.diff-addition)")).toEqual(before);
  expect(text(".line:not(.diff-deletion)")).toEqual(after);
  expect(text(".diff-addition.diff-replacement")).toEqual(["replacement", "second", "third"]);
  expect(text(".diff-addition:not(.diff-replacement)")).toEqual(["inserted"]);
  for (let index = 1; index <= after.length; index += 1) expect(document.getElementById(`L${index}`)).not.toBeNull();
  const { server } = await viewer(root);
  const page = parseHTML(await (await fetch(server.createFileUrl(file, undefined, { diff: true })!)).text()).document;
  expect(page.querySelector("#L1 .diff-text")?.textContent).toBe("line 1");
  expect(page.querySelector(`#L${after.length} .diff-text`)?.textContent).toBe("line 60");
  expect(page.querySelectorAll(".diff-context")).toHaveLength(58);
});

test.each([
  ["start insertion", "@@ -0,0 +1 @@\n+first", "first\nlast\n", ["first", "last"], ["last"]],
  ["end insertion", "@@ -1,0 +2 @@\n+last", "first\nlast", ["first", "last"], ["first"]],
  ["end deletion", "@@ -2 +1,0 @@\n-last", "first\n", ["first"], ["first", "last"]],
  ["whole deletion", "@@ -1,2 +0,0 @@\n-first\n-last", "", [], ["first", "last"]],
  ["new file", "@@ -0,0 +1,2 @@\n+first\n+last\n\\ No newline at end of file", "first\nlast", ["first", "last"], []],
  ["CRLF and empty lines", "@@ -1,2 +1,2 @@\r\n-old\r\n+new\r\n \r\n", "new\r\n\r\n", ["new", ""], ["old", ""]],
  ["UTF-8 BOM", "@@ -1 +1 @@\n-\uFEFFold\n+\uFEFFnew", "new\n", ["new"], ["\uFEFFold"]],
] as const)("handles %s", (_name, hunk, source, after, before) => {
  const { document } = parseHTML(renderGitFileDiff(`diff --git a/file b/file\n${hunk.replace(/\r?\n$/u, "")}\n`, source)!);
  const text = (selector: string) => [...document.querySelectorAll(selector)].map((row) => row.querySelector(".diff-text")!.textContent);
  expect(text(".line:not(.diff-deletion)")).toEqual(after);
  expect(text(".line:not(.diff-addition)")).toEqual(before);
  expect([...document.querySelectorAll(".line:not(.diff-deletion)")].map((row) => row.id)).toEqual(after.map((_, index) => `L${index + 1}`));
});

test("handles mode-only changes without hiding any source", () => {
  const { document } = parseHTML(renderGitFileDiff("diff --git a/file b/file\nold mode 100644\nnew mode 100755\n", "first\nlast\n")!);
  expect([...document.querySelectorAll(".diff-text")].map((row) => row.textContent)).toEqual(["first", "last"]);
});

test.each([
  ["@@ -1 +1 @@\n-old\n+new", "different\n"],
  ["@@ -1,2 +1,2 @@\n-old\n+new", "new\n"],
  ["@@ -4 +3 @@\n-old\n+new", "one\ntwo\nnew\n"],
  ["@@ -1 +1 @@\n-old\n+new\n@@ -1 +1 @@\n-old\n+new", "new\n"],
  ["@@ invalid @@\n-old\n+new", "new\n"],
  ["@@ -1 +1 @@\n-old\n+new\ndiff --git a/other b/other", "new\n"],
] as const)("rejects stale or malformed patches instead of displaying misplaced changes: %s", (hunk, source) => {
  expect(renderGitFileDiff(`diff --git a/file b/file\n${hunk}\n`, source)).toBeUndefined();
});

test("bounds the complete file and combined deletion rows", () => {
  const source = "context\n".repeat(20_001);
  expect(renderGitFileDiff("diff --git a/file b/file\nold mode 100644\nnew mode 100755\n", source)).toBeUndefined();
  expect(renderGitFileDiff("diff --git a/file b/file\n@@ -1,2 +1 @@\n-removed\n context\n", "context\n".repeat(20_000))).toBeUndefined();
});

test("falls back if the file changes while Git is reading, even outside the diff hunks", async () => {
  const root = repository(); const file = path.join(root, "file.ts"); fs.writeFileSync(file, "updated();\nkeep();\n");
  const { server } = await viewer(root);
  vi.spyOn(gitDiffPreview, "readGitFileDiff").mockImplementation(async (target) => {
    const diff = await readOriginal(target);
    fs.appendFileSync(file, "arrived during diff\n");
    return diff;
  });
  const response = await fetch(server.createFileUrl(file, undefined, { diff: true })!);
  expect(response.status).toBe(200);
  const { document } = parseHTML(await response.text());
  expect(document.querySelector(".git-diff")).toBeNull();
  expect(document.querySelector(".code")?.textContent).toContain("arrived during diff");
});

test("shows complete decoded Diff for non-UTF-8 files", async () => {
  const root = repository(); const file = path.join(root, "encoded.txt");
  fs.writeFileSync(file, Buffer.from([0xc4, 0xe3, 0xba, 0xc3, 0x0a])); git(root, "add", "."); git(root, "commit", "-m", "encoded source");
  fs.appendFileSync(file, "added\n");
  const { server } = await viewer(root);
  const { document } = parseHTML(await (await fetch(server.createFileUrl(file, undefined, { diff: true })!)).text());
  expect(document.querySelector(".git-diff")).not.toBeNull();
  expect(document.querySelector(".diff-context .diff-text")?.textContent).toBe("你好");
  expect(document.querySelector(".diff-addition .diff-text")?.textContent).toBe("added");
});

test.each(["utf16le", "utf8"] as const)("compares UTF-16 HEAD to %s worktree content without treating text as binary", async (encoding) => {
  const root = repository(), file = path.join(root, "encoded.txt");
  fs.writeFileSync(file, "\ufeff旧内容\n保留内容\n", "utf16le"); git(root, "add", "."); git(root, "commit", "-m", "encoded source");
  fs.writeFileSync(file, "\ufeff新内容\n保留内容\n", encoding);
  const { server } = await viewer(root);
  const document = parseHTML(await (await fetch(server.createFileUrl(file, undefined, { diff: true })!)).text()).document;
  expect(document.querySelector(".diff-deletion .diff-text")?.textContent).toBe("旧内容");
  expect(document.querySelector(".diff-addition .diff-text")?.textContent).toBe("新内容");
  expect(document.querySelector(".diff-context .diff-text")?.textContent).toBe("保留内容");
});

test("an empty existing file is still an existing version when lines are added", async () => {
  const root = repository(), file = path.join(root, "empty.ts"); fs.writeFileSync(file, "");
  git(root, "add", "empty.ts"); git(root, "commit", "-m", "empty source"); fs.writeFileSync(file, "const value = 1;\n");
  const { server } = await viewer(root);
  const document = parseHTML(await (await fetch(server.createFileUrl(file, undefined, { diff: true })!)).text()).document;
  expect(document.querySelector(".diff-addition .diff-text")?.textContent).toBe("const value = 1;");
});

test("previews deleted UTF-16 content even after its containing directory disappears", async () => {
  const root = repository(), folder = path.join(root, "gone"), file = path.join(folder, "encoded.txt"); fs.mkdirSync(folder);
  fs.writeFileSync(file, "\ufeff已删除内容\n", "utf16le"); git(root, "add", "."); git(root, "commit", "-m", "encoded source");
  fs.rmSync(folder, { recursive: true }); const { server } = await viewer(root);
  const response = await fetch(server.createFileUrl(file, undefined, { diff: true })!); expect(response.status).toBe(200);
  const document = parseHTML(await response.text()).document;
  expect(document.querySelector(".diff-deletion .diff-text")?.textContent).toBe("已删除内容"); expect(document.querySelector(".actions")).toBeNull();
});

test("changed-file links request diffs in both lazy file lists without changing ordinary links or raw downloads", async () => {
  const root = repository(); const file = path.join(root, "file.ts"); fs.writeFileSync(file, "updated();\nkeep();\n");
  const { server, state } = await viewer(root);
  state.fileSummary = [{ path: "file.ts", additions: 1, deletions: 1 }];
  state.activities = [{ kind: "tool", id: "edit", tool: { id: "edit", title: "edit", kind: "file_change", status: "completed", files: state.fileSummary } }];
  const turn = new URL(server.createTurnPreviewUrl("turn")!);
  for (const detail of ["files", "tool:edit"]) {
    turn.searchParams.set("detail", detail);
    const payload = await (await fetch(turn)).json() as { content: string };
    const { document } = parseHTML(payload.content); const url = document.querySelector(".file-link")!.getAttribute("href")!;
    expect(new URL(url).searchParams.get("diff")).toBe("1");
    const page = await fetch(url); expect(page.status).toBe(200);
    const { document: diff } = parseHTML(await page.text());
    expect(diff.querySelector('script[src="/assets/viewer.js"][defer]')).not.toBeNull(); expect(diff.body.dataset.eventsUrl).toBeUndefined();
    expect(diff.querySelector(".diff-addition .diff-text")?.textContent).toBe("updated();");
    const original = [...diff.querySelectorAll(".actions a")].find((a) => a.textContent === "查看文件")!.getAttribute("href")!;
    expect(original).toBe(server.createFileUrl(file));
    expect(parseHTML(await (await fetch(original)).text()).document.querySelector(".git-diff")).toBeNull();
    const raw = new URL(url); raw.searchParams.set("raw", "1");
    expect(await (await fetch(raw)).text()).toBe("updated();\nkeep();\n");
    const tampered = new URL(url); tampered.searchParams.set("path", path.join(root, "another.ts"));
    expect((await fetch(tampered)).status).toBe(403);
  }
});
