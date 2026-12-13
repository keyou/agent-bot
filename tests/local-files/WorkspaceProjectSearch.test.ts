import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { WorkspaceProjectSearch, projectSearchSchema, type SearchEvent } from "../../src/local-files/WorkspaceProjectSearch.js";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";

let root: string;
const git = (...args: string[]) => execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", ...args],
  { cwd: root, windowsHide: true, stdio: "ignore" });
beforeEach(() => {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "workspace-search-")));
  git("init");
  fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src", "main.ts"), "中文😀 foo Foo foodie\nold foo\n");
  fs.writeFileSync(path.join(root, "tracked.log"), "foo\n");
  git("add", ".");
  git("-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-m", "first");
  fs.writeFileSync(path.join(root, ".gitignore"), "*.log\n");
  fs.writeFileSync(path.join(root, ".rgignore"), "src/\n");
  fs.writeFileSync(path.join(root, "ignored.log"), "foo\n");
  fs.writeFileSync(path.join(root, "src", "[new].ts"), "foo\n");
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }));

async function search(engine: WorkspaceProjectSearch, options: Record<string, string>, dir = root) {
  const events: SearchEvent[] = [];
  await engine.run(dir, projectSearchSchema.parse(options), new AbortController().signal, event => events.push(event));
  expect(events.at(-1)).toMatchObject({ type: "done" });
  const last = events.at(-1);
  if (last?.type === "done") expect(last.error ?? last.partial).toBeUndefined();
  return events.flatMap(event => event.type === "row" ? event.row : []);
}

test.each([false, true])("searches tracked, ignored-but-tracked, and untracked text without leaking ignored files (fallback %s)", async fallback => {
  const engine = new WorkspaceProjectSearch(fallback);
  try {
    const rows = await search(engine, { kind: "content", query: "foo", wholeWord: "1" });
    expect(rows.map(row => row.path).sort()).toEqual(["src/[new].ts", "src/main.ts", "src/main.ts", "tracked.log"]);
    expect(rows.find(row => row.line === 1 && row.path === "src/main.ts")?.ranges).toEqual([[5, 8], [9, 12]]);
    const scoped = await search(engine, { kind: "content", query: "F.o", matchCase: "1", regex: "1", include: "**/*.ts", exclude: "**/test*" });
    expect(scoped).toMatchObject([{ path: "src/main.ts", line: 1, ranges: [[9, 12]] }]);
    expect(await search(engine, { kind: "content", query: "foo", include: "src/", exclude: "**/main.ts" })).toMatchObject([{ path: "src/[new].ts" }]);
    const nested = await search(engine, { kind: "content", query: "foo" }, path.join(root, "src"));
    expect(nested.map(row => row.path).sort()).toEqual(["[new].ts", "main.ts", "main.ts"]);
  } finally { engine.close(); }
}, 20000);

test("searches deleted and added lines relative to the current baseline", async () => {
  fs.writeFileSync(path.join(root, "src", "main.ts"), "中文😀 foo Foo foodie\nnew foo\n");
  const engine = new WorkspaceProjectSearch();
  try {
    const rows = await search(engine, { kind: "changes", query: "foo", include: "src/main.ts" });
    expect(rows).toMatchObject([{ line: 2, deletion: true, text: "old foo" }, { line: 2, deletion: false, text: "new foo" }]);
  } finally { engine.close(); }
}, 15000);

test("ranks paths, invalidates the shared inventory and skips missing files", async () => {
  const engine = new WorkspaceProjectSearch();
  try {
    const paths = async () => {
      let names: string[] = [];
      await engine.run(root, projectSearchSchema.parse({query:"main.ts"}), new AbortController().signal, event => {
        if (event.type === "paths") names = event.entries.map(item => item.path);
      });
      return names;
    };
    fs.writeFileSync(path.join(root, "domain.ts"), "foo");
    expect(await paths()).toEqual(["src/main.ts","domain.ts"]);
    fs.unlinkSync(path.join(root, "src", "main.ts"));
    fs.writeFileSync(path.join(root, "main.ts"), "foo");
    engine.invalidate(root);
    expect(await paths()).toEqual(["main.ts","domain.ts"]);
  } finally { engine.close(); }
}, 10000);

test.each([false, true])("non-Git searches skip directory links and can be cancelled (fallback %s)", async fallback => {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(),"search-no-git-")));
  const engine = new WorkspaceProjectSearch(fallback);
  try {
    fs.symlinkSync(root,path.join(dir,"external"),process.platform === "win32" ? "junction" : "dir");
    fs.writeFileSync(path.join(dir,"foo.ts"), "hello foo\nfoo!\n");
    const options = projectSearchSchema.parse({kind:"content", query:"foo"});
    const controller = new AbortController(), events: SearchEvent[] = [];
    await engine.run(dir, options, controller.signal, event => {
      events.push(event);
      if (event.type === "row") controller.abort();
    });
    expect(events).toMatchObject([{type:"row", row:{path:"foo.ts",line:1}}]);
    expect(await search(engine,{kind:"content",query:"foo"},dir)).toMatchObject([
      {path:"foo.ts",line:1},{path:"foo.ts",line:2},
    ]);
  } finally {
    engine.close();
    fs.rmSync(dir,{recursive:true,force:true,maxRetries:5});
  }
}, 10000);

test("serves scoped path snapshots and streamed search errors on signed links", async () => {
  const viewer = new LocalFileViewerServer({ host: "127.0.0.1", port: 0, stateDirectory: path.join(root, ".git", "state") });
  await viewer.start();
  try {
    const url = new URL(viewer.createWorkspaceUrl(root)!);
    url.searchParams.set("api", "search");
    url.searchParams.set("query", ".log");
    const response = await fetch(url);
    expect(response.headers.get("content-type")).toContain("application/x-ndjson");
    const lines = (await response.text()).trim().split("\n").map(line => JSON.parse(line));
    expect(lines.at(-2).entries.map((item: {path:string}) => item.path)).toEqual(["tracked.log"]);
    expect(lines.at(-1)).toEqual({ type: "done" });
    url.searchParams.set("kind", "content");
    url.searchParams.set("regex", "1");
    url.searchParams.set("query", "(");
    expect(await (await fetch(url)).text()).toContain("正则");
    url.searchParams.set("include", "../");
    expect(await (await fetch(url)).text()).toContain("相对路径");
  } finally { await viewer.close(); }
}, 15000);
