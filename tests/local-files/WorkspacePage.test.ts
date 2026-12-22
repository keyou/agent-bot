import { settleStream } from "./BrowserStream.js";
import { renderBrowserPage } from "./BrowserDocument.js";
import { renderFileDocument } from "../../src/rendering/FileDocument.js";
import { WORKSPACE_REQUIRED_CAPABILITIES } from "../../src/protocol/WorkspaceContract.js";
import fs from "node:fs";
import { webcrypto } from "node:crypto";
import { execFileSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { Script } from "node:vm";
import { parseHTML } from "linkedom";
import MarkdownIt from "markdown-it";
import { afterEach, expect, test, vi } from "vitest";
import { enableDiagramFences } from "../../src/local-files/DiagramPreview.js";
import { LocalFileViewerServer } from "../../src/local-files/LocalFileViewerServer.js";
import { WorkspaceDiffPreview } from "../../src/local-files/WorkspaceDiffPreview.js";
import { workspaceTailEdit } from "../../src/local-files/WorkspaceTail.js";
import { highlightRecordedPatch, renderGitFileDiff, renderRecordedDiff } from "../../src/local-files/GitDiffPreview.js";
import { highlightLines } from "../../src/local-files/PreviewSyntaxHighlight.js";
import { renderWorkspacePage, WORKSPACE_INSTANCE, WORKSPACE_INSTANCE_HEADER, WORKSPACE_REVISION, WORKSPACE_REVISION_HEADER, WORKSPACE_SCRIPT } from "../../src/local-files/WorkspacePage.js";
import { createTurnViewState } from "../../src/presentation/TurnStateReducer.js";
import * as webTitles from "../../src/local-files/WebPageTitle.js";

// Existing DOM assertions exercise the browser renderer against the raw wire document.
const fetch: typeof globalThis.fetch = async (...args) => {
  const response = await globalThis.fetch(...args), json = response.json.bind(response);
  response.json = async () => {
    const value = await json();
    return value?.document ? { ...value, html: renderFileDocument(value.document) } : value;
  };
  return response;
};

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
function diffText(html: string) {
  return [...parseHTML(html).document.querySelectorAll(".diff-text")].map(row => row.textContent).join("\n");
}
function git(root: string, ...args: string[]) {
  return execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", ...args], { cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(root, "absent-global-config") } });
}

test("Git Graph lists branch tips and opens immutable commit diffs, including root, rename and merge commits", async () => {
  const { root, url, server } = await viewer();
  expect(await (await fetch(api(url,"git-graph"))).json()).toMatchObject({ commits:[], more:false });
  git(root,"init","-b","main");
  expect(await (await fetch(api(url,"git-graph"))).json()).toMatchObject({ commits:[], more:false });
  git(root,"config","user.name","Test Committer"); git(root,"config","user.email","test@example.invalid");
  fs.mkdirSync(path.join(root,"src"));
  fs.writeFileSync(path.join(root,"src","before.txt"),"first version\n");
  fs.writeFileSync(path.join(root,"elsewhere.txt"),"outside\n");
  git(root,"add","."); git(root,"commit","-m","initial");
  const initial = git(root,"rev-parse","HEAD").trim();
  git(root,"branch","feature"); git(root,"tag","initial-tag");
  git(root,"mv","src/before.txt","src/renamed.txt"); git(root,"commit","-m","rename file");
  const rename = git(root,"rev-parse","HEAD").trim();
  git(root,"switch","feature");
  fs.writeFileSync(path.join(root,"src","feature.txt"),"feature branch\n");
  git(root,"add","."); git(root,"commit","-m","add feature");
  const feature = git(root,"rev-parse","HEAD").trim();
  git(root,"switch","main"); git(root,"merge","--no-ff","-m","merge feature","feature");
  const merge = git(root,"rev-parse","HEAD").trim();
  fs.writeFileSync(path.join(root,"src","feature.txt"),"only in working tree\n");

  const graph = await (await fetch(api(url,"git-graph"))).json();
  expect(graph.commits[0]).toMatchObject({ id:merge, parents:[rename,feature], subject:"merge feature",
    author:"Test Committer", refs:[{ name:"main", kind:"branch", head:true }] });
  expect(graph.commits).toEqual(expect.arrayContaining([
    expect.objectContaining({ id:feature, refs:[{ name:"feature", kind:"branch", head:false }] }),
    expect.objectContaining({ id:initial, parents:[], refs:[{ name:"initial-tag", kind:"tag", head:false }] }),
  ]));
  expect(graph.commits.every((commit: { defaultBranch?: string }) => !commit.defaultBranch)).toBe(true);
  git(root,"update-ref","refs/remotes/upstream/primary",merge);
  git(root,"symbolic-ref","refs/remotes/upstream/HEAD","refs/remotes/upstream/primary");
  const upstream = await (await fetch(api(url,"git-graph"))).json();
  expect(upstream.commits[0]).toMatchObject({ id:merge, defaultBranch:"upstream/primary" });
  git(root,"update-ref","refs/remotes/origin/trunk",feature);
  git(root,"symbolic-ref","refs/remotes/origin/HEAD","refs/remotes/origin/trunk");
  const origin = await (await fetch(api(url,"git-graph"))).json();
  expect(origin.commits.filter((commit: { defaultBranch?: string }) => commit.defaultBranch))
    .toEqual([expect.objectContaining({ id:feature, defaultBranch:"origin/trunk" })]);
  const branchGraph = async (branch: string) => (await fetch(api(url,"git-graph",undefined,{branch}))).json();
  const selected = await branchGraph("refs/remotes/origin/trunk");
  expect(selected).toMatchObject({ selectedBranch:"refs/remotes/origin/trunk", currentBranch:"main", branches:expect.arrayContaining([
    { ref:"refs/heads/feature", name:"feature" }, { ref:"refs/remotes/origin/trunk", name:"origin/trunk" },
  ]) });
  expect(selected.commits.map((commit: { id: string }) => commit.id)).toEqual([feature,initial]);
  const allBranches = await branchGraph("all");
  expect(allBranches.commits.map((commit: { id: string }) => commit.id)).toEqual(origin.commits.map((commit: { id: string }) => commit.id));
  const range = async (start:string,end:string) => (await fetch(api(url,"git-range",undefined,{baseline:start+".."+end}))).json();
  expect(await range(rename,merge)).toEqual({ids:[merge,feature],more:false});
  expect(await range(feature,rename)).toEqual({ids:[rename],more:false});
  expect(await range(merge,initial)).toEqual({ids:[],more:false});
  expect((await fetch(api(url,"git-range",undefined,{baseline:"HEAD"}))).status).toBe(400);
  const missingBranch = await branchGraph("refs/heads/deleted");
  expect(missingBranch.selectedBranch).toBe("HEAD");
  expect(missingBranch.commits[0].id).toBe(merge);
  expect(git(root,"symbolic-ref","--short","HEAD").trim()).toBe("main");
  expect(await (await fetch(api(url,"commit-files",undefined,{commit:merge}))).json())
    .toEqual({ files:[{ path:"src/feature.txt",status:"A" }] });
  const scoped = new URL(server.createWorkspaceUrl(path.join(root,"src"))!);
  expect(await (await fetch(api(scoped,"commit-files",undefined,{commit:rename}))).json())
    .toEqual({ files:[{ path:"renamed.txt",status:"R",original:"before.txt" }] });
  expect(await (await fetch(api(scoped,"commit-files",undefined,{commit:initial}))).json())
    .toEqual({ files:[{ path:"before.txt",status:"A" }] });
  const mergeDiff = await (await fetch(api(scoped,"diff","feature.txt",{commit:merge}))).json();
  expect(mergeDiff.html).toContain("feature branch");
  expect(mergeDiff.html).not.toContain("only in working tree");
  expect(mergeDiff.canViewFile).toBe(false);
  const rootDiff = await (await fetch(api(scoped,"diff","before.txt",{commit:initial}))).json();
  expect(rootDiff.html).toContain("first version");
  const renameDiff = await (await fetch(api(scoped,"diff","renamed.txt",{commit:rename,original:"before.txt"}))).json();
  expect(renameDiff.html).toContain("before.txt → renamed.txt");
  expect((await fetch(api(scoped,"diff","../elsewhere.txt",{commit:initial}))).status).toBe(403);
  expect((await fetch(api(scoped,"diff","renamed.txt",{commit:"HEAD"}))).status).toBe(400);
},20_000);

test("signed project events invalidate Git results and unchanged pages require no JSON transfer", async () => {
  const { root, url } = await viewer();
  git(root, "init"); fs.mkdirSync(path.join(root,"src")); fs.writeFileSync(path.join(root,"src","base.txt"),"base\n");
  git(root,"add","src/base.txt");
  const events = api(url,"events"), invalid = new URL(events);
  invalid.searchParams.set("path",path.dirname(root));
  expect((await fetch(invalid)).status).toBe(403);
  expect((await fetch(events,{ headers:{ Origin:"https://unrelated.example" } })).status).toBe(403);
  const stream = await fetch(events,{ signal:AbortSignal.timeout(15_000) });
  const reader = stream.body!.getReader(), decoder = new TextDecoder();
  let buffered = "";
  type Notice = { paths?: string[]; git?: boolean; reset?: boolean };
  const next = async (kind: string, accept: (notice: Notice) => boolean = () => true) => {
    for (;;) {
      const boundary = buffered.indexOf("\n\n");
      if (boundary >= 0) {
        const frame = buffered.slice(0,boundary); buffered = buffered.slice(boundary+2);
        if (frame.includes(`event: ${kind}\n`)) {
          const notice: Notice = JSON.parse(frame.split("\ndata: ")[1]!);
          if (accept(notice)) return notice;
        }
        continue;
      }
      const item = await reader.read();
      if (item.done) throw new Error("Workspace event stream ended before " + kind);
      buffered += decoder.decode(item.value,{stream:true});
    }
  };
  try {
    await next("ready");
    const target = api(url,"tree","",{ prefetch:"1" });
    const first = await fetch(target,{ headers:{ "Save-Data":"on" } });
    const etag = first.headers.get("etag")!;
    expect(etag).toBeTruthy(); expect(await first.json()).not.toHaveProperty("preloaded");
    const unchanged = await fetch(target,{ headers:{ "Save-Data":"on", "If-None-Match":etag } });
    expect(unchanged.status).toBe(304); expect(await unchanged.text()).toBe("");
    await (await fetch(api(url,"tree","src"))).json();
    const summary = await (await fetch(api(url,"changes-summary"))).json();
    expect(summary).toMatchObject({ totalChanges:1, repository:true }); expect(summary).not.toHaveProperty("entries");
    const change = next("change", frame => Boolean(frame.reset || frame.paths?.includes("src/added.txt")));
    fs.writeFileSync(path.join(root,"src","added.txt"),"only a filename may be sent\n");
    const notice = await change;
    expect(JSON.stringify(notice)).not.toContain("only a filename");
    const changed = await fetch(target,{ headers:{ "Save-Data":"on", "If-None-Match":etag } });
    expect(changed.status).toBe(200);
    expect((await changed.json()).entries[0]).toMatchObject({ path:"src", changes:2 });
    const staging = next("change", frame => frame.git === true);
    git(root,"add","src/added.txt");
    expect(await staging).toMatchObject({ git:true });
    const list = await (await fetch(api(url,"changes","src"))).json();
    expect(list.entries.find((entry: { path:string }) => entry.path === "src/added.txt")).toMatchObject({ index:"A" });
  } finally { await reader.cancel(); }
},20_000);

test("a commit baseline compares the scoped working tree, including committed renames and untracked files", async () => {
  const {root,url,server} = await viewer();
  git(root,"init","-b","main");
  git(root,"config","user.name","Baseline Tester"); git(root,"config","user.email","test@example.invalid");
  fs.mkdirSync(path.join(root,"src"));
  const save = (name:string,value:string) => fs.writeFileSync(path.join(root,name),value);
  const unchanged = "keep line\n".repeat(15);
  save("src/old.txt",unchanged+"baseline content\n");
  save("src/deleted.txt","removed in HEAD\n"); save("sibling.txt","outside scope\n");
  git(root,"add","."); git(root,"commit","-m","baseline");
  const baseline = git(root,"rev-parse","HEAD").trim();
  git(root,"mv","src/old.txt","src/new.txt"); git(root,"rm","src/deleted.txt","sibling.txt");
  save("src/new.txt",unchanged+"committed content\n");
  git(root,"add","."); git(root,"commit","-m","rename and remove");
  save("src/new.txt",unchanged+"working content\n"); save("src/local.txt","untracked\n");
  const scoped = new URL(server.createWorkspaceUrl(path.join(root,"src"))!);
  const changes = await (await fetch(api(scoped,"changes","",{baseline,prefetch:"1"}))).json();
  expect(changes.totalChanges).toBe(3);
  expect(changes.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({path:"new.txt",originalPath:"old.txt",worktree:"R",additions:1,deletions:1}),
    expect.objectContaining({path:"deleted.txt",worktree:"D"}),
    expect.objectContaining({path:"local.txt",untracked:true,additions:1}),
  ]));
  expect((await (await fetch(api(url,"changes","",{baseline,query:"sibling"}))).json()).entries)
    .toEqual([expect.objectContaining({path:"sibling.txt",worktree:"D"})]);
  const compare = await (await fetch(api(scoped,"diff","new.txt",{baseline}))).json();
  const file = await (await fetch(api(scoped,"file","new.txt",{baseline,compare:"1"}))).json();
  expect(file).toMatchObject({original:"old.txt",html:compare.html,change:{originalPath:"old.txt"}});
  const tree = await (await fetch(api(scoped,"tree","",{baseline}))).json();
  expect(tree.entries).toContainEqual(expect.objectContaining({path:"new.txt",originalPath:"old.txt",worktree:"R"}));
  expect(compare.original).toBe("old.txt");
  const compared = diffText(compare.html);
  expect(compared).toContain("baseline content");
  expect(compared).toContain("working content");
  expect(compared).not.toContain("committed content");
  expect(diffText((await (await fetch(api(scoped,"diff","new.txt",{baseline:"HEAD"}))).json()).html)).toContain("committed content");
  expect((await (await fetch(api(scoped,"changes-summary","",{baseline:"HEAD"}))).json()).totalChanges).toBe(2);
  expect((await fetch(api(scoped,"changes","",{baseline:"HEAD~1"}))).status).toBe(400);
  expect((await fetch(api(scoped,"diff","new.txt",{baseline,mode:"staged"}))).status).toBe(400);
  expect((await fetch(api(scoped,"diff","../sibling.txt",{baseline}))).status).toBe(403);
},20_000);

test("a commit range compares only the two scoped snapshots, excluding the start and including the end", async () => {
  const {root,server} = await viewer();
  git(root,"init","-b","main");
  git(root,"config","user.name","Range Tester"); git(root,"config","user.email","test@example.invalid");
  const folder = path.join(root,"src");
  fs.mkdirSync(folder);
  const save = (name:string,content:string) => fs.writeFileSync(path.join(folder,name),content+"\n");
  const commit = (message:string) => {
    git(root,"add","."); git(root,"commit","-m",message);
    return git(root,"rev-parse","HEAD").trim();
  };
  const prefix = "keep this line\n".repeat(12);
  save("old.txt",prefix+"start version"); save("only-start.txt","unchanged"); save("deleted.txt","removed");
  const start = commit("start");
  git(root,"mv","src/old.txt","src/new.txt"); git(root,"rm","src/deleted.txt");
  save("new.txt",prefix+"middle version"); save("transient.txt","transient");
  commit("rename and remove");
  git(root,"rm","src/transient.txt");
  save("new.txt",prefix+"end version"); save("added.txt","end only");
  fs.writeFileSync(path.join(root,"outside.txt"),"not in scope");
  const end = commit("end");
  save("new.txt",prefix+"later version"); commit("unrelated later commit");
  save("staged.txt","staged"); git(root,"add","src/staged.txt");
  save("new.txt","uncommitted"); save("local.txt","untracked");
  const url = new URL(server.createWorkspaceUrl(folder)!);
  const baseline = start+".."+end;
  const changes = await (await fetch(api(url,"changes","",{baseline,prefetch:"1"}))).json();
  expect(changes.totalChanges).toBe(3);
  expect(changes.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({path:"new.txt",originalPath:"old.txt",worktree:"R",additions:1,deletions:1}),
    expect.objectContaining({path:"deleted.txt",worktree:"D"}),
    expect.objectContaining({path:"added.txt",worktree:"A"}),
  ]));
  expect((await (await fetch(api(url,"changes-summary","",{baseline}))).json()).totalChanges).toBe(3);
  const diff = async (entry:string) => (await (await fetch(api(url,"diff",entry,{baseline}))).json()).html;
  const renamed = diffText(await diff("new.txt"));
  expect(renamed).toContain("start version");
  expect(renamed).toContain("end version");
  expect(renamed).not.toMatch(/middle version|later version|uncommitted/u);
  expect(await diff("added.txt")).toContain("end only");
  expect(await diff("deleted.txt")).toContain("removed");
  const result = await (await fetch(api(url,"search","",{baseline,kind:"changes",query:"version",include:"new.txt"}))).text();
  expect(result).toContain("start version");
  expect(result).toContain("end version");
  expect(result).not.toMatch(/middle version|later version|uncommitted/u);
  const reversed = await (await fetch(api(url,"changes","",{baseline:end+".."+start}))).json();
  expect(reversed.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({path:"old.txt",originalPath:"new.txt",worktree:"R"}),
    expect.objectContaining({path:"added.txt",worktree:"D"}),
  ]));
  expect((await fetch(api(url,"changes","",{baseline:"HEAD~1.."+end}))).status).toBe(400);
  expect((await fetch(api(url,"changes","",{baseline:start+"..."+end}))).status).toBe(400);
  expect((await fetch(api(url,"diff","added.txt",{baseline,mode:"staged"}))).status).toBe(400);
  expect((await fetch(api(url,"diff","../outside.txt",{baseline}))).status).toBe(403);
}, 20000);

test("the Index baseline compares the scoped working tree against staged content", async () => {
  const {root,url,server} = await viewer();
  git(root,"init","-b","main");
  git(root,"config","user.name","Baseline Tester"); git(root,"config","user.email","test@example.invalid");
  fs.mkdirSync(path.join(root,"src"));
  const save = (name:string,value:string) => fs.writeFileSync(path.join(root,name),value+"\n");
  save("src/changed.txt","committed content");
  save("src/removed.txt","committed deletion source");
  save("src/staged-only.txt","old content");
  save("src/old.txt","committed rename source");
  save("outside.txt","outside scope");
  git(root,"add","."); git(root,"commit","-m","initial");
  git(root,"mv","src/old.txt","src/renamed.txt");
  save("src/renamed.txt","staged rename source");
  save("src/changed.txt","staged content");
  save("src/removed.txt","staged deletion source");
  save("src/staged-only.txt","staged only");
  save("src/new-staged.txt","new staged only");
  git(root,"add","src");
  save("src/changed.txt","working content");
  save("src/renamed.txt","working rename target");
  fs.unlinkSync(path.join(root,"src/removed.txt"));
  save("src/untracked.txt","untracked note");
  save("outside.txt","outside change");
  const scoped = new URL(server.createWorkspaceUrl(path.join(root,"src"))!);
  const baseline = "INDEX", index = fs.readFileSync(path.join(root,".git/index"));
  const data = await (await fetch(api(scoped,"changes","",{baseline,prefetch:"1"}))).json();
  expect(data.totalChanges).toBe(4);
  expect(data.entries.map((entry:{path:string}) => entry.path).sort()).toEqual(["changed.txt","removed.txt","renamed.txt","untracked.txt"]);
  expect(data.entries).toEqual(expect.arrayContaining([
    expect.objectContaining({path:"changed.txt",index:" ",worktree:"M",additions:1,deletions:1}),
    expect.objectContaining({path:"removed.txt",worktree:"D",additions:0,deletions:1}),
    expect.objectContaining({path:"untracked.txt",untracked:true,additions:1,deletions:0}),
  ]));
  expect((await (await fetch(api(scoped,"changes-summary","",{baseline}))).json()).totalChanges).toBe(4);
  const diff = async (entry:string) => (await (await fetch(api(scoped,"diff",entry,{baseline}))).json()).html as string;
  const mixed = diffText(await diff("changed.txt"));
  expect(mixed).toContain("staged content");
  expect(mixed).toContain("working content");
  expect(mixed).not.toContain("committed content");
  expect(diffText(await diff("renamed.txt"))).toContain("staged rename source");
  expect(await diff("removed.txt")).toContain("staged deletion source");
  expect(await diff("untracked.txt")).toContain("untracked note");
  expect(await diff("staged-only.txt")).toContain("此文件与所选基线没有文本差异");
  expect(fs.readFileSync(path.join(root,".git/index"))).toEqual(index);
  expect((await fetch(api(scoped,"diff","changed.txt",{baseline,mode:"staged"}))).status).toBe(400);
  expect((await fetch(api(scoped,"diff","../outside.txt",{baseline}))).status).toBe(403);
  git(root,"add","src/changed.txt");
  expect((await (await fetch(api(scoped,"changes","",{baseline,refresh:"1"}))).json()).totalChanges).toBe(3);
  expect((await (await fetch(api(url,"changes-summary","",{baseline}))).json()).totalChanges).toBe(4);
},20_000);

test("commit Markdown renders the selected revision, including relative links, images and deleted documents", async () => {
  const { root, url } = await viewer();
  git(root, "init");
  git(root, "config", "user.name", "Tester");
  git(root, "config", "user.email", "test@example.invalid");
  const entry = "build/README.md", png = Buffer.from([137, 80, 78, 71, 1]);
  fs.mkdirSync(path.join(root, "build"));
  fs.writeFileSync(path.join(root, entry), "# Snapshot\n\n[Guide](guide.md) ![Logo](logo.png) [Outside](../../outside.md)\n");
  fs.writeFileSync(path.join(root, "build/guide.md"), "# Historical guide\n");
  fs.writeFileSync(path.join(root, "build/logo.png"), png);
  git(root, "add", "build");
  git(root, "commit", "-m", "Add docs");
  const commit = git(root, "rev-parse", "HEAD").trim();
  git(root, "rm", "-r", "build");
  git(root, "commit", "-m", "Remove docs");
  const deletion = git(root, "rev-parse", "HEAD").trim();
  fs.mkdirSync(path.join(root, "build"));
  fs.writeFileSync(path.join(root, entry), "# Working tree\n");
  fs.writeFileSync(path.join(root, "build/logo.png"), "current");
  const load = async (params: Record<string, string>) => {
    const response = await fetch(api(url, "diff", entry, { commit, ...params }));
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data).toMatchObject({ canTogglePreview: true, canViewFile: false });
    expect(data.html).not.toContain("Working tree");
    return parseHTML(data.html).document;
  };
  expect((await load({})).querySelector(".git-diff")?.textContent).toContain("# Snapshot");
  for (const revision of [commit, deletion]) {
    const document = await load({ commit: revision, diffStyle: "file" });
    expect(document.querySelector(".markdown-body h1")?.textContent).toBe("Snapshot");
    expect(Boolean(document.querySelector(".workspace-notice"))).toBe(revision === deletion);
    expect(document.querySelector("a[data-workspace-entry='build/guide.md']")?.getAttribute("data-workspace-commit")).toBe(commit);
    expect(document.querySelector("[href*='outside.md']")).toBeNull();
    const image = new URL(document.querySelector("img")!.getAttribute("src")!, url);
    expect(image.searchParams.get("commit")).toBe(commit);
    expect(Buffer.from(await (await fetch(image)).arrayBuffer())).toEqual(png);
  }
  expect((await load({ diffStyle: "file", source: "1" })).querySelector(".git-diff .hljs-section")?.textContent).toContain("Snapshot");
  const range = await (await fetch(api(url, "diff", entry, { baseline: deletion + ".." + commit, diffStyle: "file" }))).json();
  expect(parseHTML(range.html).document.querySelector(".markdown-body h1")?.textContent).toBe("Snapshot");
  expect((await fetch(api(url, "raw", "build/logo.png", { commit: deletion }))).status).toBe(404);
  expect((await fetch(api(url, "raw", entry, { commit }))).status).toBe(415);
  for (const id of [commit, deletion]) {
    const rendered = await load({ commit:id, diffStyle:"file", markdownDiff:"1" });
    expect(rendered.querySelector("h1")?.textContent).toBe("Snapshot");
    expect(rendered.querySelector("a[data-workspace-entry]")?.getAttribute("data-workspace-commit")).toBe(commit);
  }
}, 20_000);

test("rendered Markdown compares the requested versions without losing markup or leaking newer edits", async () => {
  const { root, url } = await viewer();
  git(root,"init");
  git(root,"config","user.name","Tester");
  git(root,"config","user.email","test@example.invalid");
  const entry = "Guide.MD", file = path.join(root,entry);
  fs.writeFileSync(file,"# Title\n\nOld **intro**\n\n- Keep\n- Gone\n\n## End\n");
  git(root,"add",".");
  git(root,"commit","-m","Original");
  const first = git(root,"rev-parse","HEAD").trim();
  fs.writeFileSync(file,"# Title\n\nNew **intro**\n\n- Keep\n\n## End\n\n> Extra\n");
  const read = async (options: Record<string,string> = {}) =>
    (await fetch(api(url,"diff",entry,{markdownDiff:"1",diffStyle:"file",...options}))).json();
  const changed = await read();
  const filePreview = await (await fetch(api(url,"file",entry,{compare:"1",markdownDiff:"1"}))).json();
  expect(filePreview.markdownChanges).toEqual(changed.markdownChanges);
  expect(filePreview.html).toBe(changed.html);
  expect(changed.markdownChanges).toEqual([
    {old:3,removed:1,line:3,added:1,previous:"Old **intro**\n"},
    {old:6,removed:1,line:6,added:0,previous:"- Gone\n"},
    {old:9,removed:0,line:8,added:2,previous:""},
  ]);
  expect(parseHTML(changed.html).document.querySelector(".markdown-body p strong")?.textContent).toBe("intro");
  expect(changed.html).not.toContain("Old **intro**");
  git(root,"add",".");
  git(root,"commit","-m","Edited");
  const second = git(root,"rev-parse","HEAD").trim();
  fs.writeFileSync(file,"# Later changes");
  const historical = await read({baseline:first+".."+second});
  expect(historical.markdownChanges).toEqual(changed.markdownChanges);
  expect(historical.html).toBe(changed.html);
  expect((await read({commit:second,source:"1"})).html).toContain("git-diff");
  fs.unlinkSync(file);
  expect(await read()).toMatchObject({markdownDeleted:true,canTogglePreview:true,html:changed.html});
  const deleted = await (await fetch(api(url,"file",entry,{compare:"1"}))).json();
  expect(deleted.html).toContain("正在预览删除前的版本");
}, 20_000);

test("renders Markdown and highlighted fences while local links and images remain inside the project", async () => {
  const { root, url } = await viewer(), outside = directory(); fs.writeFileSync(path.join(outside, "secret.md"), "secret");
  fs.writeFileSync(path.join(root, "code.ts"), "const value = 1;\n"); fs.writeFileSync(path.join(root, "image.png"), Buffer.from([137, 80, 78, 71, 0]));
  fs.symlinkSync(outside, path.join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  const source = ["# 项目文档", "", "**正文** 与 *强调*", "", "~~~typescript", 'const message = "hello";', "~~~", "", "| 名称 | 值 |", "| --- | --- |", "| 项目 | 正常 |", "", "[代码](code.ts#L1)", "![图片](image.png)", "[越界](escape/secret.md)", "![越界图片](escape/secret.md)", "[Git](.git/config)", "[危险](javascript:alert(1))", "<script>window.unsafe=true</script>"].join("\n");
  fs.writeFileSync(path.join(root, "README.md"), source);
  const targetFile = api(url, "file", "README.md");
  const response = await fetch(targetFile); expect(response.status).toBe(200);
  const data = await response.json(), document = parseHTML(data.html).document;
  expect(data.canTogglePreview).toBe(true);
  const unchanged = await fetch(targetFile, { headers: { "If-None-Match": response.headers.get("etag")! } });
  expect(unchanged.status).toBe(304); expect(await unchanged.text()).toBe("");
  expect(document.querySelector(".markdown-body h1")!.textContent).toBe("项目文档"); expect(document.querySelector("strong")!.textContent).toBe("正文");
  expect(document.querySelector(".markdown-body h1")?.getAttribute("data-source-start")).toBe("1");
  expect(document.querySelector(".markdown-code-block")?.closest("[data-source-start]")?.getAttribute("data-source-end")).toBe("7");
  expect(document.querySelector(".markdown-table-scroll table")?.getAttribute("data-source-start")).toBe("9");
  expect(document.querySelector(".markdown-code-block .hljs-keyword")!.textContent).toBe("const"); expect(document.querySelector(".markdown-table-scroll table")).not.toBeNull();
  expect(document.querySelector("script,[onclick], [href^='javascript:'], [src*='escape'], [href*='escape'], [href*='.git']")).toBeNull();
  expect(document.querySelector("[data-view-panel=code], .code")).toBeNull();
  const sourceResponse = await fetch(api(url, "file", "README.md", { source: "1" }), {
    headers: { "If-None-Match": response.headers.get("etag")! },
  });
  expect(sourceResponse.status).toBe(200);
  const original = await sourceResponse.json(), originalDocument = parseHTML(original.html).document;
  expect(original.canTogglePreview).toBe(true);
  expect(originalDocument.querySelector(".code #L1 .line-text")?.textContent).toBe("# 项目文档");
  expect(originalDocument.querySelector(".code #L19 .line-text")?.textContent).toBe("<script>window.unsafe=true</script>");
  expect(originalDocument.querySelector(".markdown-body, script")).toBeNull();
  const link = document.querySelector("a[data-workspace-entry]")!; expect(link.getAttribute("data-workspace-entry")).toBe("code.ts");
  expect(link.getAttribute("href")).toMatch(/^\/workspace\?scope=/u);
  const target = new URL(link.getAttribute("href")!, url); expect(target.pathname).toBe(url.pathname); expect(target.searchParams.get("api")).toBeNull(); expect(target.hash).toBe("#L1");
  expect((await fetch(target)).status).toBe(200);
  const src = document.querySelector("img[src]")!.getAttribute("src")!;
  expect(src).toMatch(/^\/workspace\?scope=/u);
  const image = new URL(src, url); expect(image.pathname).toBe(url.pathname); expect(image.searchParams.get("api")).toBe("raw");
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
    const target = api(url, "diff", "file.ts", { mode });
    const response = await fetch(target); expect(response.status).toBe(200);
    const document = parseHTML((await response.json()).html).document;
    if (mode === "all") {
      const unchanged = await fetch(target, { headers: { "If-None-Match": response.headers.get("etag")! } });
      expect(unchanged.status).toBe(304); expect(await unchanged.text()).toBe("");
    }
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
  fs.writeFileSync(path.join(root, "large.txt"), "line\n".repeat(10_001));
  const first = await (await fetch(api(url,"diff","large.txt"))).json();
  expect(first.sourceRange).toMatchObject({start:1,total:10_001});
  expect(first.html).toContain('id="L1"');
  expect(first.html).not.toContain('id="L10001"');
  const last = await (await fetch(api(url,"diff","large.txt",{diffRow:"10001",diffRevision:first.diffWindow.revision}))).json();
  expect(last.sourceRange).toMatchObject({end:10_001,total:10_001});
  expect(last.html).toContain('id="L10001"');
  expect(last.html).not.toContain('id="L1"');
}, 20_000);

test("pages large Git snapshots with stable coordinates, folded deletions, search and distant edits", async () => {
  const {root,url} = await viewer();
  git(root,"init"); git(root,"config","user.name","Workspace Test"); git(root,"config","user.email","workspace@example.invalid");
  const lines = Array.from({length:30_000},(_,i) => "line "+(i+1)+" "+"x".repeat(80));
  const file = path.join(root,"large.txt");
  fs.writeFileSync(file,lines.join("\n")); git(root,"add","."); git(root,"commit","-m","first");
  lines[29_998] = "last edit";
  lines.splice(12_000,2_000,"replacement");
  fs.writeFileSync(file,lines.join("\n"));
  const get = async (params:Record<string,string>) => {
    const response = await fetch(api(url,"diff","large.txt",params));
    expect(response.status).toBe(200);
    return response.json();
  };
  const first = await get({});
  expect(first.sourceRange.total).toBe(30_002);
  expect(first.html).toContain('id="D12001"');
  expect(first.html).not.toContain('id="D14000"');
  const diffRevision = first.diffWindow.revision;
  const middle = await get({diffRevision,diffRow:"13500"});
  expect(middle.html).toContain('id="D13500"');
  expect(middle.sourceRange.total).toBe(first.sourceRange.total);
  const last = await get({diffRevision,line:"28000"});
  expect(last.html).toContain('id="L28000"');
  expect(last.html).toContain('id="D29999"');
  expect(last.html).toContain("last edit");
  const folded = await get({diffRevision,line:"12001",diffStyle:"file"});
  expect(folded.sourceRange.total).toBe(28_001);
  expect(folded.html).not.toContain("diff-deletion");
  expect(folded.html).toContain("diff-replacement");
  expect((await get({diffRevision,find:"line 13000 "})).matches[0].id).toBe("D13000");
  expect((await get({diffRevision,find:"last edit"})).matches[0].id).toBe("L28000");
  const changed = await get({diffRevision,diffFolds:"12001",diffStyle:"file",diffTarget:"D13999"});
  expect(changed.sourceRange.total).toBe(30_001);
  expect(changed.html).toContain('id="D13999"');
  git(root,"add","large.txt");
  const staged = await get({mode:"staged",diffTarget:"L28000"});
  expect(staged.html).toContain("last edit");
  git(root,"commit","-m","second");
  const commit = git(root,"rev-parse","HEAD").trim();
  expect((await get({commit,diffRow:"13500"})).html).toContain('id="D13500"');
  fs.unlinkSync(file);
  const deleted = await get({diffRevision,diffRow:"28001",mode:"unstaged"});
  expect(deleted.sourceRange.total).toBe(28_001);
  expect(deleted.html).toContain('id="D28001"');
  expect(deleted.diffWindow.revision).not.toBe(diffRevision);
}, 20_000);

test("keeps adjacent rows visible around very long lines in a paged Diff", async () => {
  const root = directory(); git(root,"init");
  const preview = await WorkspaceDiffPreview.create(root,"","line\n".repeat(300)+"x".repeat(230_000)+"\n"+"line\n".repeat(300));
  const payload = preview.document("large.txt",{diffRow:300});
  const data = {...payload, html: renderFileDocument(payload.document)};
  expect(data.html).toContain("超长行");
  expect(data.html).toContain('id="L350"');
  expect(data.sourceRange.total).toBe(601);
});

test("compresses Workspace text without caching private pages and revalidates the shared script", async () => {
  const { url } = await viewer();
  const script = new URL("/assets/workspace.js", url);
  const response = await fetch(script, { headers: { "Accept-Encoding": "gzip" } });
  expect(response.headers.get("content-encoding")).toBe("gzip");
  expect(response.headers.get("vary")).toContain("Accept-Encoding");
  expect(Number(response.headers.get("content-length"))).toBeLessThan(Buffer.byteLength(WORKSPACE_SCRIPT) / 2);
  expect(await response.text()).toBe(WORKSPACE_SCRIPT);
  const cached = await fetch(script, { headers: { "If-None-Match": response.headers.get("etag")! } });
  expect(cached.status).toBe(304);
  expect(await cached.text()).toBe("");
  const plain = await fetch(url,{headers:{"Accept-Encoding":"gzip;q=0, *;q=1"}});
  expect(plain.headers.get("content-encoding")).toBeNull();
  const compressed = await fetch(url,{headers:{"Accept-Encoding":"gzip"}});
  expect(compressed.headers.get("content-encoding")).toBeNull();
  expect(compressed.headers.get("cache-control")).toBe("no-store");
  expect(await compressed.text()).toEqual(await plain.text());
});

test("isolates the Canvas renderer from workspace credentials and the network", async () => {
  const { url } = await viewer();
  const frame = new URL("/assets/kaka-canvas.html", url);
  const response = await fetch(frame);
  expect(response.headers.get("content-type")).toContain("text/html");
  const csp = response.headers.get("content-security-policy");
  expect(csp).toContain("sandbox allow-scripts;");
  expect(csp).toContain("connect-src 'none'");
  expect(csp).toContain("worker-src blob:");
  expect(csp).not.toContain("allow-same-origin");
  const html = await response.text();
  expect(html).toContain("new OffscreenCanvas");
  expect(html).toContain("new Worker(url)");
  expect(html).not.toContain("Kaka.define({");
  expect(await (await fetch(frame, { method: "HEAD" })).text()).toBe("");
});

test("serves a scoped workspace linked from directory previews", async () => {
  const { server, root, url } = await viewer(); fs.writeFileSync(path.join(root, "file.txt"), "hello");
  const response = await fetch(url), html = await response.text();
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
  const { document } = parseHTML(html); expect(document.querySelector("agentbot-workspace")).not.toBeNull();
  const bootstrap = JSON.parse(document.getElementById("workspace-bootstrap")!.textContent!);
  expect(bootstrap.root).toBe(root); expect(document.getElementById("workspace-script")?.getAttribute("src")).toBe("/assets/workspace.js");
  const scriptHead = await fetch(new URL("/assets/workspace.js", url), { method: "HEAD" });
  expect(bootstrap.revision).toBe(WORKSPACE_REVISION);
  expect(scriptHead.headers.get(WORKSPACE_REVISION_HEADER)).toBe(WORKSPACE_REVISION);
  expect(bootstrap.instance).toBe(WORKSPACE_INSTANCE);
  expect(scriptHead.headers.get(WORKSPACE_INSTANCE_HEADER)).toBe(WORKSPACE_INSTANCE);
  expect(scriptHead.headers.get("cache-control")).toBe("no-store");
  const icon = document.querySelector('link[rel="icon"][type="image/svg+xml"]');
  expect(icon?.getAttribute("href")).toBe("/assets/kaka.svg");
  expect(await (await fetch(new URL("/assets/workspace.js", url))).text()).toBe(WORKSPACE_SCRIPT);
  const directoryPage = parseHTML(renderBrowserPage(await (await fetch(server.createFileUrl(root)!)).text())).document;
  expect(directoryPage.querySelector('a[href="' + url.toString() + '"]')!.textContent).toBe("打开项目工作台");
  server.enableWorkspaceApp("/workspace");
  const appPage = parseHTML(await (await fetch(url)).text()).document;
  const logo = await fetch(new URL("/assets/kaka.svg",url));
  expect(logo.headers.get("content-type")).toBe("image/svg+xml");
  expect(await logo.text()).toContain('id="kaka-head"');
  const preview = parseHTML(await (await fetch(server.createTurnPreviewUrl("turn")!)).text()).document;
  expect(preview.querySelector(".header-top a")).toBeNull();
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
  for (const entry of ["../secret.txt", outside, ".git/config"]) {
    expect((await fetch(api(url, "file", entry))).status).toBe(403);
    expect((await fetch(api(url, "find", entry, {find:"secret"}))).status).toBe(403);
  }
  fs.symlinkSync(outside, path.join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  expect((await fetch(api(url, "file", "escape/secret.txt"))).status).toBe(403);
  expect((await fetch(api(url, "raw", "escape/secret.txt"))).status).toBe(403);
  expect((await fetch(api(url, "diff", "escape/secret.txt"))).status).toBe(403);
  const tree = await (await fetch(api(url, "tree"))).json(); expect(tree.entries.find((item: { name: string }) => item.name === "escape").blocked).toBe(true);
  expect((await fetch(api(url, "close"))).status).toBe(404);
  expect((await fetch(api(url, "tree", "", { page: "-1" }))).status).toBe(400);
  expect((await fetch(api(url, "diff", "x", { mode: "invalid" }))).status).toBe(400);
});

test.each(["html", "htm"])("previews .%s in a sandbox and switches to line-numbered source", async (extension) => {
  const { root, url } = await viewer();
  const entry = "demo & page." + extension, file = path.join(root, entry);
  const source = '<h1>Preview</h1>\n<script>document.querySelector("h1").textContent += " loaded";</script>';
  fs.writeFileSync(file, source);
  const preview = await (await fetch(api(url, "file", entry))).json();
  expect(preview.canTogglePreview).toBe(true);
  const { document } = parseHTML(preview.html);
  expect(document.querySelector("h1,script")).toBeNull();
  const frame = document.querySelector("iframe.html-preview")!;
  expect(frame.getAttribute("sandbox")).toBe("allow-scripts");
  expect(frame.getAttribute("referrerpolicy")).toBe("no-referrer");
  const frameSrc = frame.getAttribute("src")!;
  expect(new URL(frameSrc, "https://proxy.example.test").origin).toBe("https://proxy.example.test");
  const renderUrl = new URL(frameSrc, url);
  expect(renderUrl.pathname).toBe(url.pathname);
  expect(renderUrl.searchParams.get("entry")).toBe(entry);
  expect(renderUrl.searchParams.get("version")).toBe(preview.fileRevision);
  const rendered = await fetch(renderUrl);
  expect(rendered.status).toBe(200);
  expect(rendered.headers.get("content-type")).toBe("text/html; charset=utf-8");
  expect(rendered.headers.get("content-security-policy")).toContain("sandbox allow-scripts; default-src 'none'");
  expect(rendered.headers.get("content-security-policy")).not.toContain("allow-same-origin");
  const body = await rendered.text();
  expect(body).toContain("agentbot-workspace-html-links");
  expect(body.endsWith(source)).toBe(true);

  const original = await (await fetch(api(url, "file", entry, { source: "1" }))).json();
  expect(original.canTogglePreview).toBe(true);
  const code = parseHTML(original.html).document;
  expect(code.querySelector("iframe,h1,script")).toBeNull();
  expect(code.querySelector("#L1 .line-text")?.textContent).toBe("<h1>Preview</h1>");
  const raw = await fetch(preview.rawUrl);
  expect(raw.headers.get("content-security-policy")).toContain("sandbox;");
  expect(await raw.text()).toBe(source);

  fs.appendFileSync(file, "\n<p>Updated</p>");
  const updated = await (await fetch(api(url, "file", entry))).json();
  expect(updated.fileRevision).not.toBe(preview.fileRevision);
  expect(updated.html).not.toBe(preview.html);
});

test("the HTML link bridge preserves the doctype, document language and non-UTF8 links", async () => {
  const {root, url} = await viewer();
  const head = '<!doctype html><html lang="zh-CN"><head>';
  const body = '<title>说明</title></head><body><a href="../指南.html#步骤">返回</a></body></html>';
  fs.writeFileSync(path.join(root,"guide.htm"), Buffer.from("\ufeff" + head + body,"utf16le"));
  const rendered = await fetch(api(url,"render-html","guide.htm"));
  const html = await rendered.text();
  expect(html.startsWith(head + "<script>")).toBe(true);
  expect(html.endsWith(body)).toBe(true);
});

test("embedded PDF uses the page origin and keeps the signed raw route", async () => {
  const { root, url } = await viewer();
  fs.writeFileSync(path.join(root, "file.pdf"), "%PDF-1.4\n\0");
  const preview = await (await fetch(api(url, "file", "file.pdf"))).json();
  const data = parseHTML(preview.html).document.querySelector("object")!.getAttribute("data")!;
  const target = new URL(data, "https://proxy.example.test");
  expect(target.origin).toBe("https://proxy.example.test");
  expect(target.pathname).toBe(url.pathname);
  expect(Object.fromEntries(target.searchParams)).toMatchObject({api:"raw", entry:"file.pdf", path:root});
});

test("Workspace plays working-tree videos inline and seeks with versioned byte ranges", async () => {
  const { root, url } = await viewer(), entry = "剪辑 & notes.MP4";
  const file = path.join(root, entry);
  const bytes = Buffer.from("000000186674797069736f6d0000020069736f6d6d703432", "hex");
  fs.writeFileSync(file, bytes);
  const readPlayer = async (kind: "file" | "diff") => {
    const target = api(url, kind, entry);
    target.searchParams.set("compare", "1");
    const data = await (await fetch(target)).json();
    const video = parseHTML(data.html).document.querySelector(".workspace-video video")!;
    expect(video.getAttribute("aria-label")).toBe(entry);
    expect(video.hasAttribute("controls")).toBe(true);
    expect(video.hasAttribute("playsinline")).toBe(true);
    expect(video.hasAttribute("autoplay")).toBe(false);
    expect(video.getAttribute("preload")).toBe("metadata");
    return new URL(video.getAttribute("src")!, url);
  };
  const src = await readPlayer("file");
  expect((await readPlayer("diff")).href).toBe(src.href);
  expect(src.searchParams.get("entry")).toBe(entry);
  const head = await fetch(src, { method: "HEAD" });
  expect(head.headers.get("content-type")).toBe("video/mp4");
  expect(head.headers.get("accept-ranges")).toBe("bytes");
  const range = await fetch(src, { headers: { Range: "bytes=4-7" } });
  expect(range.status).toBe(206);
  expect(range.headers.get("content-range")).toBe(`bytes 4-7/${bytes.length}`);
  expect(await range.text()).toBe("ftyp");
  fs.appendFileSync(file, bytes);
  expect((await readPlayer("file")).href).not.toBe(src.href);
});

test("Workspace recognizes ZIP packages and provides original downloads for unsupported binary data", async () => {
  const { root, url, server } = await viewer();
  const emptyZip = Buffer.alloc(22);
  emptyZip.writeUInt32LE(0x06054b50);
  for (const entry of ["中文 & test.WHL","test.zip","custom.pkg"]) {
    const file = path.join(root,entry);
    fs.writeFileSync(file,emptyZip);
    const data = await (await fetch(api(url,"file",entry))).json();
    const archive = parseHTML(data.html).document.querySelector<HTMLElement>(".file-archive")!;
    expect(archive.dataset.name).toBe(entry);
    const raw = new URL(archive.dataset.archiveUrl!,url);
    const response = await fetch(raw,{headers:{Range:"bytes=-4"}});
    expect(response.status).toBe(206);
    expect(await response.arrayBuffer()).toHaveProperty("byteLength",4);
    expect(renderBrowserPage(await (await fetch(server.createFileUrl(file)!)).text())).toContain('class="file-archive"');
  }
  const script = await fetch(new URL("/assets/zip-reader.js",url));
  expect(script.status).toBe(200);
  expect(await script.text()).toContain("ZipReader");
  const bytes = Buffer.from([0,3,0,8,0xfe]);
  const entry = "unknown & content.bin";
  fs.writeFileSync(path.join(root,entry),bytes);
  const data = await (await fetch(api(url,"file",entry))).json();
  const link = parseHTML(data.html).document.querySelector(".file-unavailable a[download]")!;
  const download = await fetch(new URL(link.getAttribute("href")!,url));
  expect(download.headers.get("content-disposition")).toContain("attachment");
  expect(Buffer.from(await download.arrayBuffer())).toEqual(bytes);
});

test("binary Git downloads use the selected snapshot even after deletion", async () => {
  const { root, url } = await viewer();
  git(root,"init");
  git(root,"config","user.name","Tester");
  git(root,"config","user.email","test@example.invalid");
  const file = "data.bin", bytes = Buffer.from([0,1,3,4]);
  fs.writeFileSync(path.join(root,file),bytes);
  git(root,"add",file);
  git(root,"commit","-m","Binary");
  const initial = git(root,"rev-parse","HEAD").trim();
  git(root,"rm",file);
  git(root,"commit","-m","Remove binary");
  const removed = git(root,"rev-parse","HEAD").trim();
  fs.writeFileSync(path.join(root,file),"");
  git(root,"add",file);
  git(root,"commit","-m","Empty file");
  const empty = git(root,"rev-parse","HEAD").trim();
  fs.writeFileSync(path.join(root,file),Buffer.from([0,6]));
  const revisions: Record<string,string>[] = [{commit:initial},{commit:removed},{baseline:initial+".."+empty}];
  for (const options of revisions) {
    const data = await (await fetch(api(url,"diff",file,options))).json();
    const href = parseHTML(data.html).document.querySelector(".file-download")!.getAttribute("href")!;
    const response = await fetch(new URL(href,url));
    expect(response.headers.get("content-disposition")).toContain("attachment");
    expect(Buffer.from(await response.arrayBuffer())).toEqual(options.baseline ? Buffer.alloc(0) : bytes);
  }
}, 20_000);

test("invalidates a PNG preview when the file finishes writing", async () => {
  const { root, url } = await viewer(), entry = "preview.png";
  const file = path.join(root, entry), target = api(url, "file", entry);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=", "base64");
  fs.writeFileSync(file, png.subarray(0, 32));
  const before = await fetch(target);
  const initial = await before.json();
  const imageSrc = (html: string) => {
    const src = parseHTML(html).document.querySelector(".workspace-media img")!.getAttribute("src")!;
    expect(src).toMatch(/^\/workspace\?scope=/u);
    return new URL(src, url).href;
  };
  const previousSrc = imageSrc(initial.html);
  const previous = await fetch(previousSrc);
  expect(Buffer.from(await previous.arrayBuffer())).toEqual(png.subarray(0, 32));
  const conditional = { headers: { "If-None-Match": before.headers.get("etag")! } };
  expect((await fetch(target, conditional)).status).toBe(304);

  fs.appendFileSync(file, png.subarray(32));
  const after = await fetch(target, conditional);
  expect(after.status).toBe(200);
  const updated = await after.json(), src = imageSrc(updated.html);
  expect(src).not.toBe(previousSrc);
  expect(updated.rawUrl).toBe(initial.rawUrl);
  const rendered = await fetch(src);
  expect(rendered.headers.get("content-type")).toBe("image/png");
  expect(Buffer.from(await rendered.arrayBuffer())).toEqual(png);
});

test.each(["svg", "xml"])("file %s source remains inert and raw content stays sandboxed", async (extension) => {
  const { root, url } = await viewer(), file = "hostile." + extension, source = '<script>alert(1)</script><img src=x onerror=alert(1)>';
  fs.writeFileSync(path.join(root, file), source);
  const data = await (await fetch(api(url, "file", file, {source: "1"}))).json();
  const { document } = parseHTML(data.html); expect(document.querySelector("script,img")).toBeNull(); expect(document.querySelector("code")!.textContent).toContain(source);
  const raw = await fetch(data.rawUrl); expect(await raw.text()).toBe(source);
  expect(raw.headers.get("content-security-policy")).toContain("sandbox;"); expect(raw.headers.get("content-security-policy")).not.toContain("allow-scripts");
  expect((await fetch(api(url, "render-html", file))).status).toBe(400);
});

test.each(["svg", "SVG"])("previews %s images with source, Git comparison and refresh support", async extension => {
  const { root, url } = await viewer(), entry = "drawing." + extension, file = path.join(root, entry);
  const original = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><circle cx="20" cy="20" r="15" fill="red"/></svg>';
  fs.writeFileSync(file, original);
  git(root, "init"); git(root, "config", "user.name", "Workspace Test"); git(root, "config", "user.email", "workspace@example.invalid");
  git(root, "add", "."); git(root, "commit", "-m", "SVG fixture");
  const first = await (await fetch(api(url, "file", entry))).json();
  expect(first.canTogglePreview).toBe(true);
  const firstImage = parseHTML(first.html).document.querySelector(".workspace-media img")!;
  expect(firstImage).not.toBeNull();
  expect(new URL(firstImage.getAttribute("src")!, url).searchParams.get("version")).toBe(first.fileRevision);
  const current = original.replace("red", "blue"); fs.writeFileSync(file, current);
  const changed = await (await fetch(api(url, "file", entry, {compare: "1"}))).json();
  expect(changed.canTogglePreview).toBe(true);
  const image = parseHTML(changed.html).document.querySelector(".workspace-media img")!;
  expect(image).not.toBeNull(); expect(changed.fileRevision).not.toBe(first.fileRevision);
  const raw = await fetch(new URL(image.getAttribute("src")!, url));
  expect(raw.headers.get("content-type")).toBe("image/svg+xml"); expect(await raw.text()).toBe(current);
  const source = await (await fetch(api(url, "file", entry, {source: "1"}))).json();
  expect(source.canTogglePreview).toBe(true);
  expect(parseHTML(source.html).document.querySelector("code")!.textContent).toContain(current);
  const diff = await (await fetch(api(url, "file", entry, {source: "1", compare: "1"}))).json();
  expect(diff.canTogglePreview).toBe(true); expect(diff.html).toContain("diff-addition");
  const snapshot = await (await fetch(api(url, "file", entry, {commit: git(root, "rev-parse", "HEAD").trim()}))).json();
  expect(snapshot.canTogglePreview).toBe(true);
  const snapshotImage = parseHTML(snapshot.html).document.querySelector(".workspace-media img")!;
  expect(await (await fetch(new URL(snapshotImage.getAttribute("src")!, url))).text()).toBe(original);
});

test("keeps text decoding and loads bounded source ranges beyond the old line and byte limits", async () => {
  const { root, url } = await viewer(); fs.writeFileSync(path.join(root, "utf16.txt"), "\ufeff中文", "utf16le");
  expect((await (await fetch(api(url, "file", "utf16.txt"))).json()).html).toContain("中文");
  const source = ("\ufeff" + Array.from({length:34_000}, (_, index) => "line " + (index+1) + " 中文".repeat(15)).join("\r\n"));
  const file = path.join(root, "large.txt"); fs.writeFileSync(file, source, "utf16le");
  const first = await (await fetch(api(url, "file", "large.txt"))).json();
  expect(first.sourceRange).toEqual({start:1,end:2048,total:34_000,next:2049,contextEnd:2176});
  expect(parseHTML(first.html).document.querySelectorAll(".line")).toHaveLength(2176);
  const target = await (await fetch(api(url,"file","large.txt",{line:"31001"}))).json();
  expect(target.sourceRange).toEqual({start:30_721,end:32_768,total:34_000,previous:28_673,next:32_769,
    contextStart:30_593,contextEnd:32_896});
  const row = parseHTML(target.html).document.querySelector("#L31001 .line-text");
  expect(row?.textContent).toBe("line 31001" + " 中文".repeat(15));
  expect(Buffer.from(await (await fetch(first.rawUrl)).arrayBuffer()).equals(Buffer.from(source,"utf16le"))).toBe(true);
  fs.appendFileSync(file, "\r\nappended", "utf16le");
  const last = await (await fetch(api(url,"file","large.txt",{line:"34001"}))).json();
  expect(last.sourceRange).toMatchObject({end:34_001,total:34_001});
  expect(parseHTML(last.html).document.querySelector("#L34001 .line-text")?.textContent).toBe("appended");
  expect((await fetch(api(url, "file", "missing.txt"))).status).toBe(404);
});

test("keeps an overlong physical line on its own bounded source page", async () => {
  const { root, url } = await viewer();
  const line = "x".repeat(300_000);
  fs.writeFileSync(path.join(root,"long.txt"),"before\n"+line+"\nafter");
  const page = await (await fetch(api(url,"file","long.txt",{line:"2"}))).json();
  expect(page.sourceRange).toEqual({start:2,end:2,total:3,previous:1,next:3});
  expect(page.html).toContain("过长的单行");
  expect(page.html.length).toBeLessThan(line.length);
  const tail = await (await fetch(api(url,"file","long.txt",{line:"3"}))).json();
  expect(parseHTML(tail.html).document.querySelector("#L3 .line-text")?.textContent).toBe("after");
});

test("searches the entire file across chunks, source preview limits and result pages", async () => {
  const { root, url } = await viewer();
  const rows = "Needle\r\n".repeat(130);
  const leading = "x".repeat(65_535 - Buffer.byteLength(rows));
  const longLine = "x".repeat(16 * 1024 * 1024);
  fs.writeFileSync(path.join(root, "large.log"), rows + leading + "nEeDlE after\r" + longLine + "needle end");
  const first = await (await fetch(api(url, "find", "large.log", {find:"needle"}))).json();
  expect(first).toMatchObject({total:132,start:0,pageSize:64});
  expect(first.matches).toHaveLength(64);
  expect(first.matches[0]).toEqual({line:1,column:0,prefix:"",value:"Needle",suffix:""});
  const last = await (await fetch(api(url, "find", "large.log", {find:"needle",page:"2"}))).json();
  expect(last).toMatchObject({total:132,start:128});
  expect(last.matches).toHaveLength(4);
  expect(last.matches[2]).toMatchObject({line:131,column:leading.length,value:"nEeDlE",suffix:" after"});
  expect(last.matches[3]).toMatchObject({line:132,column:longLine.length,value:"needle",suffix:" end"});
  const anchored = await (await fetch(api(url,"find","large.log",{find:"needle",line:"131",findColumn:String(leading.length+2)}))).json();
  expect(anchored).toMatchObject({total:132,start:130,focusIndex:130,matches:last.matches.slice(2)});

  fs.writeFileSync(path.join(root,"wide.txt"), "\ufeff中文\r\n😀 [a+b] [A+B] XY", "utf16le");
  const literal = await (await fetch(api(url, "find", "wide.txt", {find:"[a+b]"}))).json();
  expect(literal.total).toBe(2);
  expect(literal.matches).toMatchObject([{line:2,column:3,value:"[a+b]"},{line:2,column:9,value:"[A+B]"}]);
  for (const [column,index] of [[3,0],[7,0],[8,1],[11,1],[14,0]]) {
    const hits = await (await fetch(api(url,"find","wide.txt",{find:"[a+b]",line:"2",findColumn:String(column)}))).json();
    expect(hits).toMatchObject({focusIndex:index,total:2,matches:literal.matches});
  }
  const preview = await (await fetch(api(url, "file", "wide.txt"))).json();
  expect(literal.fileRevision).toBe(preview.fileRevision);
  expect(preview.fileRevision).toEqual(expect.any(String));
  fs.appendFileSync(path.join(root,"wide.txt"), " [a+b]", "utf16le");
  const edited = await (await fetch(api(url, "find", "wide.txt", {find:"[a+b]"}))).json();
  expect(edited.total).toBe(3);
  expect(edited.fileRevision).not.toBe(preview.fileRevision);
});

test("combines case, whole-word, and line-scoped regex options in Workspace file find", async () => {
  const { root, url } = await viewer();
  fs.writeFileSync(path.join(root,"modes.txt"), "word WORD words _word $word 汉word\r\n"
    + "return " + "x".repeat(70_000) + " 42;\r\nreturn yz 7;\nReturn xy 3;\r\nlast 5");
  const find = async (query: string, flags: Record<string,string> = {}) => {
    const response = await fetch(api(url,"find","modes.txt",{find:query,...flags}));
    expect(response.status).toBe(200);
    return response.json();
  };
  expect((await find("word")).total).toBe(6);
  expect((await find("word",{findCase:"1"})).total).toBe(5);
  expect((await find("word",{findWord:"1"})).matches).toMatchObject([{column:0,value:"word"},{column:5,value:"WORD"}]);
  expect((await find("word",{findCase:"1",findWord:"1"})).total).toBe(1);
  expect((await find("W.*?D",{findRegex:"1",findCase:"1",findWord:"1"})).matches).toMatchObject([{line:1,column:5,value:"WORD"}]);
  const anchored = await find("^return (?:x+|yz) [0-9]+;$",{findRegex:"1",findCase:"1",line:"3",findColumn:"0"});
  expect(anchored).toMatchObject({total:2,focusIndex:1,matches:[{line:2,column:0},{line:3,column:0,value:"return yz 7;"}]});
  expect((await find("(?=word)|[0-9]+",{findRegex:"1"})).matches.map((match: {value:string})=>match.value)).toEqual(["42","7","3","5"]);
  const invalid = await fetch(api(url,"find","modes.txt",{find:"[",findRegex:"1",findWord:"1"}));
  expect(invalid.status).toBe(400);
  expect((await invalid.json()).error).toBe("正则表达式无效。");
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
type WorkspaceHistoryState = { workspace: string; index: number; url?: string; route: { task?: string; pane: string; listMode: string; view: string; tab: { path: string; kind: string; mode: string; original?: string } | null }; position: { listScrollTop: number } };
type WorkspaceResponse = { ok: boolean; status?: number; headers?: Headers; json(): Promise<unknown> };
// Compile the bundled client once, but keep a separate global environment for every window.
const workspaceScript = new Script(WORKSPACE_SCRIPT, { filename: "workspace.js" });
function client(initialState: WorkspaceHistoryState | null = null, initialEntry = "", initialUrl?: string, response?: (input: URL, init?: RequestInit) => Promise<WorkspaceResponse>, projectRoot = "/project", storage = new Map<string,string>(), appBase?: string, sessionStorage = new Map<string,string>(), mobile = false, locale?: { language?: string; platform?: string }, width = 1280) {
  const { document, window: domWindow } = parseHTML(renderWorkspacePage(projectRoot, "http://localhost/workspace/token?path=/project", "/assets/workspace.js", appBase));
  // LinkeDOM proxies window properties to globalThis; delayed callbacks need their own history and storage.
  const window = new Proxy({} as typeof domWindow, {
    get: (target, key, receiver) => key === "window" || key === "self" ? receiver
      : Reflect.has(target, key) ? Reflect.get(target, key, receiver) : Reflect.get(domWindow, key),
  });
  Object.defineProperty(document, "defaultView", { value: window });
  window.requestAnimationFrame = (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()),0) as unknown as number;
  window.cancelAnimationFrame = (id: number) => clearTimeout(id);
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  window.HTMLElement.prototype.focus = vi.fn();
  // LinkeDOM has no layout. Tooltip tests supply rectangles for visible controls.
  if (!window.HTMLElement.prototype.getClientRects) {
    Object.defineProperty(window.HTMLElement.prototype,"getClientRects",{configurable:true,writable:true,value:() => []});
  }
  window.getSelection = () => null;
  Object.defineProperty(window.HTMLElement.prototype, "onbeforematch", { configurable: true, value: null });
  Object.defineProperty(window.HTMLElement.prototype, "open", { configurable: true,
    get(this: HTMLElement) { return this.hasAttribute("open"); }, set(this: HTMLElement, value: boolean) { this.toggleAttribute("open", value); } });
  Object.defineProperties(window.HTMLElement.prototype, {
    show: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    showModal: { configurable: true, value(this: HTMLDialogElement) { this.open = true; } },
    close: { configurable: true, value(this: HTMLDialogElement) { this.open = false; } },
  });
  const location = Object.assign(new URL(initialUrl || "http://localhost/workspace/token?path=/project"), { reload: vi.fn() });
  if (initialEntry) location.searchParams.set("entry", initialEntry);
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
  for (const [key, data] of [["localStorage", storage], ["sessionStorage", sessionStorage]] as const) {
    Object.defineProperty(window, key, { value: { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => { data.set(key, value); } }, configurable: true });
  }
  Object.defineProperty(window, "innerWidth", { value: width, configurable: true });
  Object.defineProperty(window, "matchMedia", { value: (query: string) => ({ matches: mobile && query === "(pointer: coarse)" }), configurable: true });
  const observers: TestIntersectionObserver[] = [];
  class TestIntersectionObserver {
    target?: Element;
    targets = new Set<Element>();
    disconnected = false;
    constructor(private callback: (entries: Array<Pick<IntersectionObserverEntry,"isIntersecting"> & Partial<IntersectionObserverEntry>>) => void) { observers.push(this); }
    observe(target: Element) { this.target = target; this.targets.add(target); this.disconnected = false; }
    unobserve(target: Element) { this.targets.delete(target); }
    disconnect() { this.targets.clear(); this.disconnected = true; }
    fire(entries = [{ isIntersecting: true }] as Array<Pick<IntersectionObserverEntry,"isIntersecting"> & Partial<IntersectionObserverEntry>>) { if (!this.disconnected) this.callback(entries); }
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
  const fetcher = vi.fn(response || (async (input: URL, _init?: RequestInit): Promise<WorkspaceResponse> => {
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
  const eventSources: TestEventStream[] = [];
  class TestEventStream {
    private controller!: ReadableStreamDefaultController<Uint8Array>;
    closed = false;
    readonly body = new ReadableStream<Uint8Array>({start: controller => { this.controller = controller; },cancel: () => { this.closed = true; }});
    constructor(readonly url: URL) { eventSources.push(this); }
    onerror = () => { if (!this.closed) { this.closed = true; this.controller.error(new TypeError('Connection interrupted')); } };
    async emit(kind: string, data?: unknown, version = 1) {
      if (!this.closed) this.controller.enqueue(new TextEncoder().encode('id: '+version+'\nevent: '+kind+'\ndata: '+JSON.stringify(data)+'\n\n'));
      await settleStream();
    }
    close() { if (!this.closed) { this.closed = true; this.controller.close(); } }
  }
  class TestFileReader {
    result?: string;
    onload?: () => void;
    readAsDataURL(file: File & { data?: string }) {
      if (file.data !== undefined) { this.result = `data:${file.type};base64,${file.data}`; this.onload?.(); return; }
      void file.arrayBuffer().then(bytes => { this.result = `data:${file.type};base64,${Buffer.from(bytes).toString("base64")}`; this.onload?.(); });
    }
  }
  class TestHighlight extends Set<Range> {
    constructor(...ranges: Range[]) { super(ranges); }
  }
  document.getElementById("workspace-script")!.setAttribute("src", "http://localhost/assets/workspace.js");
  workspaceScript.runInNewContext({ document, window, self: window, location, EventTarget, Event, MessageEvent, TextEncoder, btoa, navigator: { language: document.documentElement.lang, ...locale }, HTMLElement: window.HTMLElement,
    HTMLImageElement: window.HTMLImageElement, customElements: window.customElements, atob, TextDecoder,
    NodeFilter: { SHOW_TEXT:4 }, Highlight: TestHighlight, get CSS() { return window.CSS; }, getComputedStyle: (node: Element) => window.getComputedStyle(node),
    CustomEvent: window.CustomEvent, URL, crypto: webcrypto, fetch: async (input: URL, init?: RequestInit) => {
      const url = new URL(String(input),location.href);
      if (url.pathname.endsWith('/protocol')) return Response.json({version:1,capabilities:WORKSPACE_REQUIRED_CAPABILITIES,basePath:'',resourceOrigin:new URL(location.href).origin});
      if (url.pathname.endsWith('/events') || url.searchParams.get('api') === 'events') {
        const stream = new TestEventStream(url); init?.signal?.addEventListener('abort',() => stream.close(),{once:true});
        return new Response(stream.body,{headers:{'content-type':'text/event-stream'}});
      }
      const response = await fetcher(input,init); return response.headers ? response : Object.assign(response,{headers:new Headers()});
    }, Headers, Request, Response, ReadableStream, queueMicrotask, AbortController, AbortSignal, DOMException, IntersectionObserver: TestIntersectionObserver, ResizeObserver: TestResizeObserver, File, FileReader: TestFileReader, Date, setTimeout, clearTimeout });
  const files = document.querySelector("workspace-files") as HTMLElement & { controllers: Set<AbortController>; refreshFiles(): void };
  const app = document.querySelector("agentbot-workspace") as HTMLElement;
  Object.defineProperty(window.HTMLElement.prototype, "clientHeight", { configurable: true, get(this: HTMLElement) {
    return this.classList.contains("file-navigation") && app.dataset.pane === "files" && files.dataset.view === "list" ? 600 : 0;
  } });
  const content = files.querySelector(".content-body") as HTMLElement, navigation = files.querySelector(".file-navigation") as HTMLElement;
  navigation.scrollTop = 0;
  Object.defineProperty(content, "clientHeight", { configurable: true, get: () => app.dataset.pane === "files" && files.dataset.view === "content" ? 600 : 0 });
  Object.defineProperty(navigation, "clientHeight", { configurable: true, get: () => app.dataset.pane === "files" && files.dataset.view === "list" ? 600 : 0 });
  return { document, files, fetcher, history, location, observers, resizeObservers, storage, get eventSources() { return eventSources.filter(source => !source.url.searchParams.has('api')); }, fileEvents: eventSources };
}

function submitMenuAnnotation(document: Document, note: string) {
  const menu = document.querySelector<HTMLElement>(".workspace-reference-menu")!;
  const editor = document.querySelector<HTMLFormElement>(".workspace-annotation-editor")!;
  const input = editor.querySelector("textarea")!;
  const Event = document.defaultView!.Event;
  const app = document.querySelector("agentbot-workspace")!;
  Object.defineProperty(app,"clientHeight",{configurable:true,value:600});
  Object.defineProperty(app,"clientWidth",{configurable:true,value:900});
  [...menu.querySelectorAll("button")].find(button => button.textContent === "添加批注")!.click();
  expect(menu.hidden).toBe(true);
  expect(editor.hidden).toBe(false);
  input.value = note;
  input.dispatchEvent(new Event("input"));
  input.dispatchEvent(Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Enter"}));
  expect(editor.hidden).toBe(true);
}

function openFilePalette(document: Document, modifier: "ctrlKey" | "metaKey" = "ctrlKey", shiftKey = false) {
  const window = document.defaultView!;
  const event = Object.assign(new window.Event("keydown", { cancelable: true }), { key: shiftKey ? "P" : "p", [modifier]: true, shiftKey });
  window.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
}

function diffScopes(document: Document) {
  const toggle = document.querySelector<HTMLElement>("workspace-files:not([hidden]) .diff-highlight")!;
  toggle.dispatchEvent(new document.defaultView!.Event("contextmenu",{bubbles:true,cancelable:true}));
  const items = document.querySelectorAll<HTMLButtonElement>(".workspace-reference-menu:not([hidden]) [role=menuitem]");
  return new Map([...items].map(item => [item.textContent,item]));
}

function chooseDiffScope(document: Document, mode: string) {
  const names: Record<string,string> = {all:"全部改动",staged:"已暂存",unstaged:"未暂存",recorded:"本次修改"};
  diffScopes(document).get(names[mode]!)!.click();
}

test("Graph shows commit metadata, switches file layouts without refetching, and restores historical diffs", async () => {
  const id = "a".repeat(40), parent = "b".repeat(40), storage = new Map<string,string>();
  const file = "src/lib/file.ts", original = "src/lib/original.ts";
  const response = async (input: URL): Promise<WorkspaceResponse> => {
    const params = new URL(String(input)).searchParams;
    const selection = params.get("branch") || "HEAD", topic = selection === "refs/heads/topic";
    const results = {
      "git-graph": { commits:[{ id:topic?parent:id, parents:topic?[]:[parent], subject:topic?"Topic commit":"Update file",
        author:"Test Author", timestamp:1700000000, defaultBranch:topic?undefined:"origin/main",
        refs:[{name:topic?"topic":"main",kind:"branch",head:!topic}] }], more:false,
        selectedBranch:selection, currentBranch:"main", branches:[{ref:"refs/heads/main",name:"main"},{ref:"refs/heads/topic",name:"topic"}] },
      "commit-files": { files:[{path:file,original,status:"R"},{path:"src/other.ts",status:"A"},{path:"removed.txt",status:"D"}] },
      changes: { entries:[{ name:"file.ts",path:file,directory:false,index:"M",worktree:" " }],
        total:1,totalChanges:1,page:0,totalPages:1,repository:true,branch:"main" },
      diff: { html:`<pre class="code">${params.get("commit") || "working tree"}</pre>`,canViewFile:false },
    };
    return { ok:true,json:async () => results[params.get("api") as keyof typeof results] ?? {entries:[],total:0,page:0,totalPages:1} };
  };
  const f = client(null,"",undefined,response,"/project",storage);
  const toggle = f.document.querySelector<HTMLButtonElement>(".git-graph-toggle")!;
  const header = f.document.querySelector<HTMLElement>(".git-graph-header")!;
  const view = f.document.querySelector<HTMLButtonElement>(".git-graph-file-view")!;
  const calls = (api: string) => f.fetcher.mock.calls.filter(([input]) => new URL(String(input)).searchParams.get("api") === api);
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(view.hidden).toBe(true);
  expect(calls("git-graph")).toHaveLength(0);
  header.click();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  await vi.waitFor(() => expect(f.document.querySelector(".git-graph-subject .git-commit-ref")?.textContent).toBe("main"));
  expect(calls("commit-files")).toHaveLength(0);
  expect(view.hidden).toBe(false);
  const graph = f.document.querySelector<HTMLElement>(".workspace-git-graph")!;
  expect(graph.hidden).toBe(false);
  const scroll = graph.querySelector<HTMLElement>(".git-graph-scroll")!;
  scroll.scrollTop = 53;
  for (const mode of ["changes","files","changes"]) {
    f.document.querySelector<HTMLButtonElement>('[data-list="'+mode+'"]')!.click();
    expect(f.document.querySelector(".workspace-git-graph")).toBe(graph);
    expect(graph.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(scroll.scrollTop).toBe(53);
    expect(calls("git-graph")).toHaveLength(1);
  }
  const divider = f.document.querySelector<HTMLElement>(".git-graph-divider")!;
  Object.defineProperty(graph,"offsetHeight",{value:236});
  Object.defineProperty(graph.parentElement,"clientHeight",{value:600});
  divider.dispatchEvent(Object.assign(new f.document.defaultView!.Event("keydown",{cancelable:true}),{key:"ArrowUp"}));
  expect(graph.style.getPropertyValue("--graph-height")).toBe("260px");
  header.click();
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  expect(divider.hidden).toBe(true);
  header.click();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(calls("git-graph")).toHaveLength(1);
  const commit = f.document.querySelector<HTMLDetailsElement>(".git-graph-commit")!;
  const subject = commit.querySelector<HTMLElement>(".git-graph-subject")!;
  expect(subject.querySelector(".git-commit-author")?.textContent).toBe("Test Author");
  expect(subject.querySelector(".git-graph-node.is-head.is-default-branch")).not.toBeNull();
  expect(subject.textContent).not.toContain(id.slice(0,8));
  expect(subject.dataset.tooltip).toBe("Update file");
  for (const detail of ["提交 "+id.slice(0,8),"Test Author","提交时间","默认分支 origin/main"]) expect(subject.dataset.tooltipDetail).toContain(detail);
  expect(subject.dataset.tooltipDetail).not.toContain(id);
  expect(subject.dataset.tooltipDetail).not.toMatch(/GMT|UTC/u);
  commit.open = true;
  commit.dispatchEvent(new f.document.defaultView!.Event("toggle"));
  await vi.waitFor(() => expect(f.document.querySelector(".git-graph-file")).not.toBeNull());
  expect(commit.querySelector(".git-graph-folder")).toBeNull();
  expect(commit.querySelector(".git-graph-file-name")?.textContent).toBe(file);
  view.click();
  expect(view.getAttribute("aria-pressed")).toBe("true");
  const lib = () => commit.querySelector<HTMLDetailsElement>('.git-graph-folder[data-path="src/lib"]')!;
  expect(lib().parentElement!.closest(".git-graph-folder")?.getAttribute("data-path")).toBe("src");
  expect(lib().querySelector(".git-graph-file .git-graph-file-name")?.textContent).toBe("file.ts");
  lib().open = false;
  view.click();
  expect(commit.querySelector(".git-graph-file-name")?.textContent).toBe(file);
  view.click();
  expect(lib().open).toBe(false);
  expect(calls("commit-files")).toHaveLength(1);
  lib().open = true;
  lib().querySelector<HTMLButtonElement>(".git-graph-file")!.click();
  await vi.waitFor(() => expect(f.document.querySelector(".git-preview-commit")?.textContent).toBe(id.slice(0,8)));
  expect(f.location.searchParams.get("commit")).toBe(id);
  expect(f.location.searchParams.get("original")).toBe(original);
  expect(f.document.querySelector('select[aria-label="Diff 范围"]')).toBeNull();
  await vi.waitFor(() => expect(f.document.querySelector(".content-body")?.textContent).toBe(id));
  f.document.querySelector<HTMLButtonElement>(".change-file")!.click();
  await vi.waitFor(() => expect(f.document.querySelector(".content-body")?.textContent).toBe("working tree"));
  expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2);
  f.document.querySelector<HTMLButtonElement>(`.file-tab[data-commit="${id}"] [role=tab]`)!.click();
  const reopened = client(null,"",f.location.href,response,"/project",storage);
  await vi.waitFor(() => expect(reopened.document.querySelector(".content-body")?.textContent).toBe(id));
  expect(reopened.document.querySelectorAll(".file-tab")).toHaveLength(2);
  expect(reopened.document.querySelector(".git-graph-file-view")?.getAttribute("aria-pressed")).toBe("true");
  expect(reopened.document.querySelector<HTMLElement>(".workspace-git-graph")!.style.getPropertyValue("--graph-height")).toBe("260px");
  const branchButton = f.document.querySelector<HTMLButtonElement>(".git-graph-branch")!;
  const branchLabel = f.document.querySelector<HTMLElement>(".git-graph-branch-label")!;
  expect(branchLabel.textContent).toBe("main");
  expect(branchButton.nextElementSibling).toBe(branchLabel);
  branchLabel.click();
  expect(branchButton.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  branchLabel.click();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(new URL(String(calls("git-graph")[0]![0])).searchParams.get("branch")).toBe("HEAD");
  branchButton.click();
  expect(f.document.querySelector(".git-graph-branch-option[aria-selected=true]")?.textContent).toBe("当前分支 · main");
  f.document.querySelector<HTMLElement>(".git-graph-branches")!.click();
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  f.document.querySelector<HTMLButtonElement>('.git-graph-branch-option[data-branch="refs/heads/topic"]')!.click();
  await vi.waitFor(() => expect(f.document.querySelector(".git-graph-subject .git-commit-title")?.textContent).toBe("Topic commit"));
  expect(branchLabel.textContent).toBe("topic");
  expect(branchButton.getAttribute("aria-expanded")).toBe("false");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(f.location.searchParams.get("commit")).toBe(id);
  const restoredTopic = client(null,"",undefined,response,"/project",storage);
  expect(restoredTopic.document.querySelector(".git-graph-branch-label")?.textContent).toBe("topic");
  await vi.waitFor(() => expect(restoredTopic.document.querySelector(".git-commit-title")?.textContent).toBe("Topic commit"));
  branchButton.click();
  f.document.querySelector<HTMLButtonElement>('.git-graph-branch-option[data-branch="all"]')!.click();
  await vi.waitFor(() => expect(f.document.querySelector(".git-graph-subject .git-commit-title")?.textContent).toBe("Update file"));
  expect(branchLabel.textContent).toBe("全部分支");
  const restoredAll = client(null,"",undefined,response,"/project",storage);
  await vi.waitFor(() => expect(restoredAll.document.querySelector(".git-commit-title")?.textContent).toBe("Update file"));
  expect(restoredAll.document.querySelector(".git-graph-branch-label")?.textContent).toBe("全部分支");
  expect(restoredAll.fetcher.mock.calls.find(([url]) => url.searchParams.get("api")==="git-graph")?.[0].searchParams.get("branch")).toBe("all");
  for (const fixture of [f,reopened,restoredTopic,restoredAll]) fixture.document.body.replaceChildren();
});

test("Graph restores the selected remote and both Diff markers across filters and pages without duplicating rows", async () => {
  const root = "/compare", graphKey = "agentbot-workspace-git-graph:"+root, rangeKey = "agentbot-workspace-diff-range:"+root;
  const branch = "refs/remotes/origin/feature", name = "origin/feature";
  const start = {id:"a".repeat(40),subject:"Before",parents:[],refs:[{kind:"branch",name:"before"}]};
  const middle = {id:"d".repeat(40),subject:"Middle",parents:[start.id],refs:[]};
  const unrelated = {id:"e".repeat(40),subject:"Other branch",parents:[start.id],refs:[]};
  const end = {id:"b".repeat(40),subject:"After",parents:[middle.id],refs:[{kind:"branch",name:"topic"},{kind:"remote",name}]};
  const storage = new Map([[graphKey,JSON.stringify({open:true,branch})],[rangeKey,JSON.stringify({start,end})]]);
  const response = async (url:URL) => {
    const params = url.searchParams, next = params.get("page")==="1";
    if (params.get("api")==="git-range") return {ok:true,json:async () => ({ids:[end.id,middle.id],more:false})};
    const result = params.get("api") === "git-graph"
      ? {commits:next?[middle,start]:[end,unrelated],more:!next,branches:[{ref:branch,name}],currentBranch:"main",selectedBranch:params.get("branch")}
      : {entries:[],total:0,totalChanges:0,page:0,totalPages:1,repository:true,branch:"main"};
    return {ok:true,json:async () => result};
  };
  const open = () => client(null,"","http://localhost/workspace/token?path=/compare&pane=files&list=changes",response,root,storage);
  const f = open(), { document } = f;
  const rows = (id:string) => document.querySelectorAll('.git-graph-commit[data-commit="'+id+'"]');
  try {
    await vi.waitFor(() => expect(document.querySelector(".git-graph-more")).not.toBeNull());
    expect(document.querySelector(".git-graph-branch-label")?.textContent).toBe(name);
    expect(document.querySelector(".git-diff-endpoint[data-diff-side=end] .git-diff-branch")?.textContent).toBe(name);
    expect(document.querySelector(".git-graph-subject[data-diff-side=end] .git-commit-ref")?.textContent).toBe(name);
    expect(rows(start.id)).toHaveLength(1);
    const before = rows(start.id)[0]!;
    expect(before.hasAttribute("data-detached")).toBe(true);
    expect(before.querySelector(".git-graph-edge")).toBeNull();
    expect(before.querySelector("summary")?.dataset.diffSide).toBe("start");
    document.querySelector<HTMLButtonElement>(".git-graph-more")!.click();
    await vi.waitFor(() => expect(before.hasAttribute("data-detached")).toBe(false));
    expect(rows(start.id)).toHaveLength(1);
    expect(rows(start.id)[0]).toBe(before);
    expect(before.querySelector(".git-graph-edge")).not.toBeNull();
    expect(before.querySelector("summary")?.dataset.diffSide).toBe("start");
    expect([...document.querySelectorAll(".git-graph-subject[data-diff-member]")].map(row => row.parentElement?.dataset.commit))
      .toEqual([end.id,middle.id]);
    document.querySelector<HTMLButtonElement>(".git-diff-range-clear")!.click();
    expect(document.querySelectorAll(".git-graph-subject[data-diff-side]")).toHaveLength(0);
    expect(document.querySelectorAll(".git-graph-subject[data-diff-member]")).toHaveLength(0);
    expect(document.querySelector(".git-graph-branch-label")?.textContent).toBe(name);
  } finally { document.body.replaceChildren(); }
  storage.set(graphKey,JSON.stringify({open:true}));
  storage.set(rangeKey,JSON.stringify({start,end}));
  const legacy = open();
  try {
    await vi.waitFor(() => expect(legacy.document.querySelector(".git-graph-branch-label")?.textContent).toBe("全部分支"));
    legacy.document.querySelector<HTMLButtonElement>(".git-diff-range-clear")!.click();
    expect(legacy.document.querySelector(".git-graph-commit[data-detached]")).toBeNull();
  } finally { legacy.document.body.replaceChildren(); }
});

test("Graph filters local and remote branch names in place and selects the keyboard match", async () => {
  const branches = [
    { ref:"refs/heads/main", name:"main" },
    { ref:"refs/heads/fix/Preview", name:"fix/Preview" },
    { ref:"refs/remotes/origin/fix/preview", name:"origin/fix/preview" },
  ];
  const requested: string[] = [];
  const f = client(null,"",undefined,async url => {
    if (url.searchParams.get("api") !== "git-graph")
      return {ok:true,json:async () => ({entries:[],page:0,total:0,totalPages:1,repository:true})};
    const selectedBranch = url.searchParams.get("branch")!;
    requested.push(selectedBranch);
    return {ok:true,json:async () => ({branches,currentBranch:"main",selectedBranch,commits:[],more:false})};
  });
  const {document} = f, window = document.defaultView!;
  const button = document.querySelector<HTMLButtonElement>(".git-graph-branch")!;
  const search = document.querySelector<HTMLInputElement>(".git-graph-branch-search input")!;
  const input = (value: string) => { search.value = value; search.dispatchEvent(new window.Event("input",{bubbles:true})); };
  const key = (key: string, isComposing = false) => search.dispatchEvent(Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),{key,isComposing}));
  const matches = () => [...document.querySelectorAll(".git-graph-branch-option:not([hidden])")].map(item => item.textContent);
  try {
    button.click();
    expect(vi.mocked(window.HTMLElement.prototype.focus).mock.contexts.at(-1)).toBe(search);
    input(" PREView ");
    await vi.waitFor(() => expect(matches()).toEqual(["fix/Preview","origin/fix/preview"]));
    input("unknown");
    expect(matches()).toEqual([]);
    expect(document.querySelector(".git-graph-branches [role=status]:not([hidden])")?.textContent).toBe("没有匹配的分支");
    key("Enter");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    document.querySelector<HTMLButtonElement>(".git-graph-branch-clear")!.click();
    expect(matches()).toEqual(["当前分支 · main","全部分支","fix/Preview","origin/fix/preview"]);
    input("main");
    expect(matches()).toEqual(["当前分支 · main"]);
    key("Escape");
    expect(button.getAttribute("aria-expanded")).toBe("false");
    button.click();
    expect(search.value).toBe("");
    input("fix/");
    key("Enter",true);
    expect(requested).toEqual(["HEAD"]);
    key("ArrowDown");
    expect(document.getElementById(search.getAttribute("aria-activedescendant")!)?.textContent).toBe("origin/fix/preview");
    key("Enter");
    await vi.waitFor(() => expect(requested).toEqual(["HEAD","refs/remotes/origin/fix/preview"]));
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(document.querySelector(".git-graph-branch-label")?.textContent).toBe("origin/fix/preview");
  } finally { document.body.replaceChildren(); }
});

test("Diff highlighting preserves the file tree's working copy and the changes list's saved Graph range", async () => {
  const root = "/project", start = {id:"a".repeat(40),refs:[]}, end = {id:"b".repeat(40),refs:[]};
  const range = start.id+".."+end.id;
  const storage = new Map([["agentbot-workspace-diff-range:"+root,JSON.stringify({start,end})]]);
  const open = (href:string) => client(null,"",href,async url => ({ok:true,json:async () => {
    const api = url.searchParams.get("api"), baseline = url.searchParams.get("baseline");
    if (api === "file" || api === "diff") {
      const text = baseline === range ? "snapshot" : "working";
      return {html:renderGitFileDiff("diff --git a/file.js b/file.js\n@@ -1 +1 @@\n-old\n+"+text+"\n",text+"\n"),canViewFile:true};
    }
    return {entries:[{path:"file.js",name:"file.js",worktree:"M",directory:false}],total:1,totalChanges:1,repository:true,page:0,totalPages:1};
  }}),root,storage);
  const f = open("http://localhost/workspace/token?path=/project&pane=files");
  const click = (selector:string) => f.document.querySelector<HTMLElement>(selector)!.click();
  const check = async (view:typeof f,text:string) => {
    await vi.waitFor(() => expect(view.document.querySelector("#L1")?.textContent).toBe(text));
    expect(view.document.querySelectorAll(".file-tab")).toHaveLength(1);
  };
  const reload = async (text:string) => {
    const restored = open(f.location.href);
    try { await check(restored,text); } finally { restored.document.body.replaceChildren(); }
  };
  try {
    await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
    click(".tree-file");
    await check(f,"working");
    click(".diff-highlight");
    expect(f.document.querySelector<HTMLElement>("#D1")?.hidden).toBe(true);
    await check(f,"working");
    await reload("working");
    click('[data-list="changes"]');
    await vi.waitFor(() => expect(f.document.querySelector(".change-file")).not.toBeNull());
    await reload("working");
    click(".change-file");
    await check(f,"snapshot");
    click(".diff-highlight");
    await check(f,"snapshot");
    await reload("snapshot");
    click(".diff-highlight");
    click('[data-list="files"]');
    click(".tree-file");
    await check(f,"working");
    click(".diff-highlight");
    await check(f,"working");
    expect(JSON.parse(storage.get("agentbot-workspace-diff-range:"+root)!)).toEqual({start,end});
  } finally { f.document.body.replaceChildren(); }
});

test("Graph marks a commit range in either order, updates the change list and active diff and can quote a commit", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/baseline-project";
  const project = {name:"Baseline project",root:"/baseline-project"};
  const storage = new Map<string,string>(), rangeKey = "agentbot-workspace-diff-range:"+project.root;
  const task = {id:"baseline-task",title:"Baseline task",project,workspace};
  const timestamp = Math.floor(Date.now()/1000)-120, id = "e".repeat(40), older = "b".repeat(40), branch = "c".repeat(40);
  const headTimestamp = timestamp-8*86400;
  const commits = [
    {id,subject:"Recent change",author:"Recent author",timestamp,parents:[older,branch],defaultBranch:"origin/main",refs:[
      {name:"v1.0",kind:"tag",head:false},{name:"main",kind:"branch",head:false},{name:"topic",kind:"branch",head:false},
      {name:"origin/main",kind:"remote",head:false},
    ]},
    {id:older,subject:"Older change",author:"Older author",timestamp:1700000000,parents:[],refs:[]},
  ];
  let sent: unknown;
  const {document,fetcher} = client(null,"",workspace+"&task=baseline-task&pane=files&list=changes",async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data}), params = url.searchParams;
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") return json({task,turns:[]});
    if (url.pathname === base+"/operation" && init?.body) { sent = JSON.parse(String(init.body)); return json({status:"accepted"}); }
    const basis = params.get("baseline") || "HEAD";
    if (params.get("api") === "git-range") return json({ids:[basis.split("..")[1]],more:false});
    if (params.get("api") === "git-graph") return json(params.get("page") === "1"
      ? {commits:[{id:branch,subject:"Feature branch",author:"Branch author",timestamp:headTimestamp,parents:[],refs:[{name:"checked-out",kind:"branch",head:true}]}],more:false}
      : {commits,more:true});
    if (params.get("api") === "diff") return json({html:`<pre class="code">Basis ${basis}</pre>`,canViewFile:true});
    if (params.get("api") === "changes") return json({total:1,totalChanges:1,repository:true,page:0,totalPages:1,entries:[{
      name:basis === "HEAD"?"file.txt":"range.txt",path:"file.txt",directory:false,worktree:"M",
    }]});
    return json({groups:[],entries:[],total:0,page:0,totalPages:1});
  },project.root,storage,base);
  const window = document.defaultView!;
  const select = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
  try {
    await vi.waitFor(() => expect(select(".session-chat-header h2")?.textContent).toBe(task.title));
    if (select(".git-graph-toggle").parentElement!.parentElement!.hidden) select('[data-list="changes"]').click();
    await vi.waitFor(() => expect(select(".change-file")?.textContent).toContain("file.txt"));
    select(".change-file").click();
    await vi.waitFor(() => expect(select(".content-body").textContent).toBe("Basis HEAD"));
    expect(select(".diff-baseline-toggle")).toBeNull();
    expect(select(".git-diff-range").hidden).toBe(true);
    select(".git-graph-toggle").click();
    const choices = () => Array.from(document.querySelectorAll<HTMLElement>(".git-graph-commit > summary"));
    await vi.waitFor(() => expect(choices()).toHaveLength(2));
    expect(choices()[0]!.querySelectorAll(".git-graph-edge")).toHaveLength(2);
    expect(choices()[0]!.querySelector(".git-graph-edge[data-color='1']")).not.toBeNull();
    select(".git-graph-more").click();
    await vi.waitFor(() => expect(choices()).toHaveLength(3));
    expect(choices()[1]!.querySelector(".git-graph-edge[data-color='1']")).not.toBeNull();
    const head = choices()[2]!;
    expect(head.querySelector(".git-graph-node.is-head[data-color='1']")).not.toBeNull();
    expect(head.querySelector(".git-commit-ref")?.textContent).toBe("checked-out");
    expect(head.dataset.tooltipDetail).toContain("checked-out");
    expect(head.querySelector(".git-commit-time")?.textContent).toMatch(/^\d{2}\/\d{2}$/u);
    expect(head.dataset.tooltipDetail).toContain(String(new Date(headTimestamp*1000).getFullYear()));
    const laneWidth = (row: HTMLElement) => parseInt(row.parentElement!.style.getPropertyValue("--graph-track-width"),10);
    const recent = choices()[0]!;
    expect(recent.querySelector(".git-graph-node.is-default-branch")).not.toBeNull();
    expect(head.querySelector(".git-graph-node.is-default-branch")).toBeNull();
    expect(laneWidth(recent)).toBeGreaterThan(laneWidth(head));
    expect(recent.querySelectorAll(".git-commit-ref")).toHaveLength(1);
    expect(recent.querySelector(".git-commit-ref")?.textContent).toBe("main");
    expect(recent.dataset.tooltipDetail).toContain("v1.0，main，topic，origin/main");
    expect(recent.textContent).toContain("Recent author");
    expect(recent.querySelector(".git-commit-time")?.textContent).toMatch(/分钟前/u);
    expect(choices()[1]!.querySelector(".git-commit-time")?.textContent).toContain("2023");
    expect(recent.dataset.tooltipDetail).toContain(String(new Date(timestamp*1000).getFullYear()));
    expect(recent.dataset.tooltipDetail).toContain("提交 "+id.slice(0,8));
    expect(recent.dataset.tooltipDetail).not.toContain(id);
    expect(recent.dataset.tooltipDetail).not.toMatch(/GMT|UTC/u);
    const bounds = () => ({left:5,top:5,right:110,bottom:30,width:105,height:25});
    const menu = select(".workspace-reference-menu"), summary = choices()[1]!;
    for (const node of [menu,summary,recent,head]) Object.defineProperty(node,"getBoundingClientRect",{value:bounds});
    const context = (node: HTMLElement) => node.dispatchEvent(new window.Event("contextmenu",{bubbles:true,cancelable:true}));
    context(recent);
    expect([...menu.children].map(item => item.textContent)).toEqual(["设为 Diff 起点","设为 Diff 终点","引用该提交","添加批注"]);
    (menu.children[1] as HTMLElement).click();
    expect(recent.dataset.diffSide).toBe("end");
    expect(JSON.parse(storage.get(rangeKey)!)).toEqual({end:commits[0]});
    expect(select(".git-diff-range").textContent).toContain("待选起点");
    expect(select(".content-body").textContent).toBe("Basis HEAD");
    select('[data-list="files"]').click();
    expect(select(".git-diff-range").hidden).toBe(true);
    context(summary);
    (menu.firstElementChild as HTMLElement).click();
    await vi.waitFor(() => expect(select(".content-body").textContent).toBe("Basis "+older+".."+id));
    expect(select(".change-file")?.textContent).toContain("range.txt");
    expect(select('[data-list="changes"]').getAttribute("aria-pressed")).toBe("true");
    expect(select(".git-diff-range").hidden).toBe(false);
    expect(summary.dataset.diffSide).toBe("start");
    await vi.waitFor(() => expect(recent.hasAttribute("data-diff-member")).toBe(true));
    expect(select(".git-diff-range").textContent).toBe(older.slice(0,8)+"→"+id.slice(0,8)+"main");
    expect(select(".content-toolbar .git-preview-commit")).toBeNull();
    expect(select(".git-diff-endpoint[data-diff-side=end]").dataset.tooltipDetail).toContain("main，topic，origin/main");
    expect(document.querySelectorAll(".file-tab")).toHaveLength(1);
    context(head);
    (menu.children[1] as HTMLElement).click();
    await vi.waitFor(() => expect(select(".content-body").textContent).toBe("Basis "+older+".."+branch));
    expect(recent.dataset.diffSide).toBeUndefined();
    expect(recent.hasAttribute("data-diff-member")).toBe(false);
    await vi.waitFor(() => expect(head.hasAttribute("data-diff-member")).toBe(true));
    expect(head.dataset.diffSide).toBe("end");
    context(summary);
    expect(menu.firstElementChild?.textContent).toContain("取消 Diff 起点");
    (menu.children[2] as HTMLElement).click();
    expect(select(".session-file-label").textContent).toBe("Older change");
    context(summary);
    submitMenuAnnotation(document,"Review this change");
    const commitDetails = [project.root,older.slice(0,8),"Older author",new Date(1700000000*1000).toISOString()].join(" · ");
    expect(select<HTMLElement & {tooltipDetail():string}>(".session-file-label").tooltipDetail()).toBe(commitDetails);
    select(".session-composer textarea").dispatchEvent(Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),{key:"Enter"}));
    const source = {
      commitId:older,repository:project.root,title:"Older change",author:"Older author",committedAt:new Date(1700000000*1000).toISOString(),
    };
    await vi.waitFor(() => expect(sent).toMatchObject({quotes:[
      {kind:"reference",source},{kind:"annotation",source,note:"Review this change"},
    ]}));
    expect(select(".session-quote-title").dataset.tooltipDetail).toBe(commitDetails);
    select(".git-diff-range-clear").click();
    expect(JSON.parse(storage.get(rangeKey)!)).toBeNull();
    expect(select(".git-diff-range").hidden).toBe(true);
    expect(document.querySelector(".git-graph-subject[data-diff-side]")).toBeNull();
    await vi.waitFor(() => expect(select(".change-file").textContent).toContain("file.txt"));
    await vi.waitFor(() => expect(select(".content-body").textContent).toBe("Basis HEAD"));
    expect(fetcher.mock.calls.some(([url]) => new URL(String(url)).searchParams.get("baseline") === "HEAD")).toBe(true);
  } finally { document.body.replaceChildren(); }
}, 15_000);

function refreshPreview(files: HTMLElement) {
  const panel = files as HTMLElement & {
    activeKey: string;
    tabs: Map<string, unknown>;
    saveScroll(): void;
    loadTab(tab: unknown, forceRefresh: boolean): Promise<void>;
  };
  panel.saveScroll();
  void panel.loadTab(panel.tabs.get(panel.activeKey), true);
}

test("Alt+Z and the code context menu share a remembered word wrap setting", async () => {
  const storage = new Map<string,string>();
  const {document} = client(null,"file.ts",undefined,undefined,"/project",storage);
  const content = document.querySelector<HTMLElement>(".content-body")!;
  const menu = document.querySelector<HTMLElement>(".workspace-reference-menu")!;
  const press = (target: Element, options = {}) => {
    const event = Object.assign(new document.defaultView!.Event("keydown",{bubbles:true,cancelable:true}),{key:"z",altKey:true},options);
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  try {
    await vi.waitFor(() => expect(content.querySelector("pre.code")).not.toBeNull());
    const code = content.querySelector("pre.code")!;
    expect(content.querySelector(".workspace-windowed-code")).toBeNull();
    const context = () => {
      code.dispatchEvent(new document.defaultView!.Event("contextmenu",{bubbles:true,cancelable:true}));
      expect(menu.hidden).toBe(false);
      expect(menu.querySelector("kbd")?.textContent).toBe("Alt+Z");
      return menu.querySelector<HTMLButtonElement>("button:has(kbd)")!;
    };
    expect(press(document.querySelector(".workspace-address input")!)).toBe(false);
    expect(press(document.querySelector(".toggle-theme")!)).toBe(false);
    expect(press(content,{ctrlKey:true})).toBe(false);
    expect(press(content,{isComposing:true})).toBe(false);
    expect(content.hasAttribute("data-wrap")).toBe(false);
    expect(press(content)).toBe(true);
    expect(press(content,{repeat:true})).toBe(true);
    expect(content.hasAttribute("data-wrap")).toBe(true);
    const off = context();
    expect(off.textContent).toContain("关闭自动换行");
    off.click();
    expect(menu.hidden).toBe(true);
    expect(content.hasAttribute("data-wrap")).toBe(false);
    const on = context();
    expect(on.textContent).toContain("开启自动换行");
    on.click();
    expect(content.hasAttribute("data-wrap")).toBe(true);
    expect(press(content,{key:"Ω",code:"KeyZ"})).toBe(true);
    expect(content.hasAttribute("data-wrap")).toBe(false);
    press(content);
    expect(content.querySelector("pre.code")).toBe(code);
    content.replaceChildren(document.createElement("img"));
    expect(press(content)).toBe(false);
  } finally { document.body.replaceChildren(); }
  const reloaded = client(null,"file.ts",undefined,undefined,"/project",storage);
  try {
    await vi.waitFor(() => expect(reloaded.document.querySelector(".content-body[data-wrap] pre.code")).not.toBeNull());
  } finally { reloaded.document.body.replaceChildren(); }
});

test("Ctrl and Cmd plus or minus resize only file previews and remember the text size", async () => {
  const storage = new Map<string,string>();
  const f = client(null,"file.ts",undefined,undefined,"/project",storage);
  const app = f.document.querySelector<HTMLElement>("agentbot-workspace")!;
  const content = f.document.querySelector<HTMLElement>(".content-body")!;
  const size = "--workspace-preview-font-size";
  const zoom = (document: Document) => document.querySelector<HTMLButtonElement>(".workspace-address-field .reset-preview-zoom")!;
  const press = (target: Element, key: string, modifier: "ctrlKey" | "metaKey") => {
    const event = Object.assign(new f.document.defaultView!.Event("keydown",{bubbles:true,cancelable:true}),{key,[modifier]:true});
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  try {
    await vi.waitFor(() => expect(content.querySelector("pre.code")).not.toBeNull());
    expect(app.style.getPropertyValue(size)).toBe("12px");
    expect(zoom(f.document).hidden).toBe(true);
    expect(press(content,"+","ctrlKey")).toBe(true);
    expect(press(content,"=","metaKey")).toBe(true);
    expect(app.style.getPropertyValue(size)).toBe("14px");
    expect(Number(app.style.getPropertyValue("--workspace-preview-zoom"))).toBeCloseTo(14/12);
    expect(zoom(f.document).hidden).toBe(false);
    expect(zoom(f.document).dataset.tooltip).toBe("预览缩放 117%");
    expect(press(content,"-","metaKey")).toBe(true);
    expect(press(f.document.querySelector(".workspace-address input")!,"+","ctrlKey")).toBe(false);
    expect(press(f.document.querySelector(".toggle-theme")!,"+","ctrlKey")).toBe(false);
    expect(app.style.getPropertyValue(size)).toBe("13px");
    content.replaceChildren(f.document.createElement("img"));
    expect(press(content,"+","ctrlKey")).toBe(false);
  } finally { f.document.body.replaceChildren(); }
  const reloaded = client(null,"file.ts",undefined,undefined,"/project",storage);
  try {
    const app = reloaded.document.querySelector<HTMLElement>("agentbot-workspace")!;
    await vi.waitFor(() => expect(zoom(reloaded.document)?.dataset.tooltip).toBe("预览缩放 108%"));
    expect(app.style.getPropertyValue(size)).toBe("13px");
    zoom(reloaded.document).click();
    expect(zoom(reloaded.document).hidden).toBe(true);
    expect(app.style.getPropertyValue(size)).toBe("12px");
    expect(app.style.getPropertyValue("--workspace-preview-zoom")).toBe("1");
    expect(storage.get("agentbot-workspace-preview-font-size")).toBe("12");
  } finally { reloaded.document.body.replaceChildren(); }
});

test("Ctrl+P and Cmd+P open the file palette and recent visits survive closing a tab and reloading", async () => {
  const storage = new Map<string, string>();
  const f = client(null, "file.ts", undefined, undefined, "/project", storage);
  try {
    await vi.waitFor(() => expect(f.document.querySelector(".content-body")?.textContent).toContain("file:"));
    const dialog = f.document.querySelector<HTMLDialogElement>(".workspace-command-palette")!;
    const window = f.document.defaultView!;
    openFilePalette(f.document);
    const input = dialog.querySelector("input")!;
    expect(dialog.open).toBe(true);
    expect(input.value).toBe("");
    expect(dialog.querySelector(".command-palette-option")?.textContent).toBe("file.ts");
    input.value = "one.ts"; input.dispatchEvent(new window.Event("input"));
    await vi.waitFor(() => expect(dialog.querySelector(".command-palette-option")?.textContent).toBe("one.ts"));
    input.dispatchEvent(Object.assign(new window.Event("keydown", { cancelable: true }), { key: "Enter" }));
    expect(dialog.open).toBe(false);
    expect(f.history.state?.route.tab?.path).toBe("one.ts");
    await vi.waitFor(() => expect(f.document.querySelector(".content-body")?.textContent).toContain("file:"));
    f.document.querySelector<HTMLElement>('.close-tab[aria-label="关闭 one.ts"]')!.click();
    openFilePalette(f.document, "metaKey");
    expect([...dialog.querySelectorAll(".command-palette-option")].map(option => option.textContent)).toEqual(["file.ts","one.ts"]);
    dialog.dispatchEvent(new window.Event("cancel", { cancelable: true }));
    expect(dialog.open).toBe(false);
  } finally { f.document.body.replaceChildren(); }
  const reloaded = client(null, "", undefined, undefined, "/project", storage);
  try {
    openFilePalette(reloaded.document);
    const dialog = reloaded.document.querySelector<HTMLDialogElement>(".workspace-command-palette")!;
    expect(dialog.querySelectorAll(".command-palette-option")).toHaveLength(2);
    const input = dialog.querySelector("input")!;
    input.dispatchEvent(Object.assign(new reloaded.document.defaultView!.Event("keydown"), { key: "ArrowDown" }));
    expect(dialog.querySelector('[aria-selected="true"]')?.textContent).toBe("one.ts");
    input.dispatchEvent(Object.assign(new reloaded.document.defaultView!.Event("keydown"), { key: "Enter" }));
    expect(reloaded.history.state?.route.tab?.path).toBe("one.ts");
  } finally { reloaded.document.body.replaceChildren(); }
});

test("Escape closes the active Ctrl+P palette and aborts file search while respecting IME composition", async () => {
  let search: AbortSignal | null | undefined;
  const f = client(null, "", undefined, async (url, init) => {
    if (url.searchParams.get("query") === "pending") {
      search = init?.signal;
      return new Promise(resolve => search?.addEventListener("abort", () =>
        resolve({ ok: true, json: async () => ({ entries: [] }) }), { once: true }));
    }
    return { ok: true, json: async () => ({ entries: [], total: 0, page: 0, totalPages: 1 }) };
  });
  try {
    const {document} = f, window = document.defaultView!;
    const dialog = document.querySelector<HTMLDialogElement>(".workspace-command-palette")!;
    const input = dialog.querySelector("input")!;
    const escape = (target: Element, isComposing = false) => {
      const event = Object.assign(new window.Event("keydown", { bubbles: true, cancelable: true }), { key: "Escape", isComposing });
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    openFilePalette(document);
    input.value = "pending";
    input.dispatchEvent(new window.Event("input"));
    await vi.waitFor(() => expect(search).toBeTruthy());
    expect(escape(input, true)).toBe(false);
    expect(dialog.open).toBe(true);
    expect(escape(input)).toBe(true);
    expect(dialog.open).toBe(false);
    expect(search?.aborted).toBe(true);
    openFilePalette(document, "metaKey", true);
    expect(escape(dialog.querySelector(".command-palette-close")!)).toBe(true);
    expect(dialog.open).toBe(false);
    expect(escape(document.body)).toBe(false);
  } finally { f.document.body.replaceChildren(); }
});

test("keeps file search empty states and keyboard selection separate from the result rows", async () => {
  const f = client(null, "", undefined, async (url) => {
    const query = url.searchParams.get("query");
    if (query === "nested") return { ok: true, json: async () => ({ entries: [{ path: "src/nested/one.ts" }, { path: "lib/nested/two.ts" }] }) };
    return { ok: true, json: async () => ({ entries: [], total: 0, page: 0, totalPages: 1 }) };
  });
  try {
    const { document } = f, window = document.defaultView!;
    openFilePalette(document);
    const dialog = document.querySelector<HTMLDialogElement>(".workspace-command-palette")!;
    const input = dialog.querySelector("input")!, list = dialog.querySelector<HTMLElement>("[role=listbox]")!;
    const status = dialog.querySelector<HTMLElement>("[role=status]")!;
    const query = (value: string) => { input.value = value; input.dispatchEvent(new window.Event("input")); };
    expect(dialog.getAttribute("aria-label")).toBe("打开文件");
    expect(list.getAttribute("aria-label")).toBe("匹配文件");
    expect(list.hidden).toBe(true);
    expect(status.textContent).toContain("没有最近打开的文件");
    expect(dialog.querySelector("h2, h3, kbd, .command-palette-search > svg")).toBeNull();
    query("nested"); expect(status.textContent).toContain("正在搜索");
    await vi.waitFor(() => expect(list.children).toHaveLength(2));
    expect(list.hidden).toBe(false); expect(status.hidden).toBe(true);
    expect(list.querySelector(".command-palette-name")?.textContent).toBe("one.ts");
    expect(list.querySelector(".command-palette-path")?.textContent).toBe("src/nested");
    input.dispatchEvent(Object.assign(new window.Event("keydown"), { key: "ArrowDown" }));
    const selected = list.querySelector('[aria-selected="true"]')!;
    expect(selected.querySelector(".command-palette-name")?.textContent).toBe("two.ts");
    expect(input.getAttribute("aria-activedescendant")).toBe(selected.id);
    query("missing");
    await vi.waitFor(() => expect(status.textContent).toContain("没有匹配的文件"));
    expect(list.hidden).toBe(true); expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);
    input.dispatchEvent(Object.assign(new window.Event("keydown"), { key: "Enter" }));
    expect(dialog.open).toBe(true);
  } finally { f.document.body.replaceChildren(); }
});

test("the header palette groups actionable commands above recent files and searches as soon as typing starts", async () => {
  const f = client(null, "file.ts");
  try {
    const { document } = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelector(".content-body")?.textContent).toContain("file:"));
    const launch = document.querySelector<HTMLButtonElement>(".workspace-header .open-command-palette")!;
    expect(launch.nextElementSibling?.classList.contains("workspace-title")).toBe(true);
    launch.click();
    const dialog = document.querySelector<HTMLDialogElement>(".workspace-command-palette")!;
    const input = dialog.querySelector("input")!;
    const groups = () => [...dialog.querySelectorAll('[role="group"]')];
    const options = () => [...dialog.querySelectorAll<HTMLButtonElement>('[role="option"]')];
    const query = (value: string) => { input.value = value; input.dispatchEvent(new window.Event("input")); };
    expect(launch.getAttribute("aria-controls")).toBe(dialog.id);
    expect(dialog.open).toBe(true);
    expect(groups().map(group => group.getAttribute("aria-label"))).toEqual(["常用命令","最近打开的文件"]);
    expect([...groups()[0]!.children].map(option => option.textContent)).toContain("新建标签");
    expect(groups()[1]!.textContent).toBe("file.ts");
    input.dispatchEvent(Object.assign(new window.Event("keydown"), { key: "ArrowUp" }));
    expect(document.getElementById(input.getAttribute("aria-activedescendant")!)?.textContent).toBe("file.ts");

    query("two.ts");
    await vi.waitFor(() => expect(options().map(option => option.textContent)).toEqual(["two.ts"]));
    expect(groups()).toHaveLength(0);
    query("");
    expect(groups()).toHaveLength(2);
    openFilePalette(document, "metaKey");
    expect(dialog.open).toBe(true);
    expect(options().map(option => option.textContent)).toEqual(["file.ts"]);
    dialog.querySelector<HTMLButtonElement>(".command-palette-close")!.click();
    launch.click();
    options().find(option => option.querySelector(".command-palette-command-name")?.textContent === "查找文件")!.click();
    expect(dialog.open).toBe(true);
    expect(options().map(option => option.textContent)).toEqual(["file.ts"]);
    dialog.querySelector<HTMLButtonElement>(".command-palette-close")!.click();

    document.querySelector<HTMLButtonElement>(".toggle-files")!.click();
    launch.click();
    options().find(option => option.textContent === "新建标签")!.click();
    expect(dialog.open).toBe(false);
    expect(document.querySelector("agentbot-workspace")!.getAttribute("data-files-collapsed")).toBe("false");
    expect(document.querySelector(".workspace-launchpad")).not.toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test.each([
  ["Win32", "Ctrl+P", "Ctrl+Shift+P", "Control+P"],
  ["MacIntel", "⌘P", "⇧⌘P", "Meta+P"],
])("shows bound shortcuts on %s without adding visible section titles", (platform, files, commands, accessibleFiles) => {
  const f = client(null, "", undefined, undefined, "/project", undefined, undefined, undefined, false, {language:"en-US",platform});
  try {
    const {document} = f;
    document.querySelector<HTMLButtonElement>(".open-command-palette")!.click();
    const dialog = document.querySelector(".workspace-command-palette")!;
    const badges = () => [...dialog.querySelectorAll("kbd")].map(node => node.textContent);
    expect(badges()).toEqual([files,commands]);
    openFilePalette(document, "ctrlKey", true);
    const group = dialog.querySelector(".command-palette-all")!;
    expect(group.getAttribute("aria-label")).toBe("All Commands");
    expect(group.textContent).not.toContain("All Commands");
    expect(badges()).toEqual([files]);
    const bound = group.querySelector("[aria-keyshortcuts]")!;
    expect(bound.getAttribute("aria-keyshortcuts")).toBe(accessibleFiles);
    expect(bound.querySelector(".command-palette-command-name")?.textContent).toBe("Go to File");
    expect(bound.lastElementChild?.tagName).toBe("KBD");
  } finally { f.document.body.replaceChildren(); }
});

test("command search works from both shortcuts and the input prefix with bilingual matching", () => {
  const f = client(null, "", undefined, undefined, "/project", undefined, undefined, undefined, false, {language:"zh-CN"});
  try {
    const { document } = f, window = document.defaultView!;
    const dialog = document.querySelector<HTMLDialogElement>(".workspace-command-palette")!, input = dialog.querySelector("input")!;
    const options = (group: string) => [...dialog.querySelectorAll(`${group} [role=option]`)].map(option => option.textContent);
    const query = (value: string) => { input.value = value; input.dispatchEvent(new window.Event("input")); };
    openFilePalette(document, "ctrlKey", true);
    expect(dialog.open).toBe(true);
    expect(input.value).toBe(">");
    expect(dialog.querySelector(".command-palette-primary")).toBeNull();
    expect(options(".command-palette-all")).toContain("新建标签New Tab");
    expect(options(".command-palette-all")).toContain("刷新文件Refresh Files");
    query(">新建 tab");
    expect(options(".command-palette-primary")).toEqual(["新建标签New Tab"]);
    expect(options(".command-palette-all")).toEqual(["新建标签New Tab"]);
    query("＞refresh");
    expect(options(".command-palette-primary")).toEqual([]);
    expect(options(".command-palette-all")).toEqual(["刷新文件Refresh Files"]);
    expect(f.fetcher.mock.calls.some(([url]) => url.searchParams.has("query"))).toBe(false);
    query("");
    expect(dialog.getAttribute("aria-label")).toBe("打开文件");
    openFilePalette(document, "metaKey", true);
    expect(input.value).toBe(">");
    openFilePalette(document, "metaKey");
    expect(input.value).toBe("");
    expect(dialog.querySelector(".command-palette-all")).toBeNull();
    query(">does not exist");
    expect(dialog.querySelector('[role=status]')?.textContent).toBe("没有匹配的命令");
  } finally { f.document.body.replaceChildren(); }
});

test("command search displays only English outside Chinese locales and keeps the five most recent commands after reload", () => {
  const storage = new Map<string,string>();
  const f = client(null, "", undefined, undefined, "/project", storage, undefined, undefined, false, {language:"fr-FR"});
  try {
    const {document} = f, window = document.defaultView!;
    const dialog = document.querySelector<HTMLDialogElement>(".workspace-command-palette")!, input = dialog.querySelector("input")!;
    openFilePalette(document, "metaKey", true);
    expect(dialog.getAttribute("aria-label")).toBe("Search Commands");
    expect(input.getAttribute("aria-label")).toBe("Search commands");
    expect(dialog.querySelector(".command-palette-all")?.getAttribute("aria-label")).toBe("All Commands");
    expect(dialog.textContent).not.toMatch(/\p{Script=Han}/u);
    input.value = ">新建"; input.dispatchEvent(new window.Event("input"));
    expect(dialog.querySelector('[role=status]')?.textContent).toBe("No matching commands");
    dialog.querySelector<HTMLButtonElement>(".command-palette-close")!.click();
    for (const name of ["Go to File","New Tab","Show File Explorer","View Git Changes","Refresh Files","Switch to Dark Theme","New Tab"]) {
      openFilePalette(document, "ctrlKey", true);
      const commands = [...dialog.querySelectorAll<HTMLButtonElement>(".command-palette-all [role=option]")];
      commands.find(command => command.querySelector(".command-palette-command-name")?.textContent === name)!.click();
    }
  } finally { f.document.body.replaceChildren(); }

  const reloaded = client(null, "", undefined, undefined, "/project", storage, undefined, undefined, false, {language:"en-US"});
  try {
    openFilePalette(reloaded.document, "ctrlKey", true);
    const recent = reloaded.document.querySelector(".command-palette-primary")!;
    expect(recent.getAttribute("aria-label")).toBe("Recently Used");
    expect([...recent.querySelectorAll("[role=option]")].map(option => option.textContent)).toEqual([
      "New Tab","Switch to Light Theme","Refresh Files","View Git Changes","Show File Explorer",
    ]);
    expect(reloaded.document.querySelector(".command-palette-all")?.textContent).toContain("Go to File");
  } finally { reloaded.document.body.replaceChildren(); }
});

test("new palette searches cancel pending reads and ignore results that arrive out of order", async () => {
  let old: { resolve(data: WorkspaceResponse): void; signal?: AbortSignal | null } | undefined;
  const f = client(null, "", undefined, async (url, init) => {
    const query = url.searchParams.get("query");
    if (query === "old") return new Promise(resolve => { old = { resolve, signal: init?.signal }; });
    if (query === "new") return { ok: true, json: async () => ({ entries: [{ path: "new.txt" }] }) };
    return { ok: true, json: async () => ({ entries: [], total: 0, page: 0, totalPages: 1 }) };
  });
  try {
    openFilePalette(f.document);
    const dialog = f.document.querySelector<HTMLDialogElement>(".workspace-command-palette")!;
    const input = dialog.querySelector("input")!;
    const search = (query: string) => { input.value = query; input.dispatchEvent(new f.document.defaultView!.Event("input")); };
    search("old");
    await vi.waitFor(() => expect(old).toBeDefined());
    search("new");
    expect(old?.signal?.aborted).toBe(true);
    await vi.waitFor(() => expect(dialog.querySelector(".command-palette-option")?.textContent).toBe("new.txt"));
    old?.resolve({ ok: true, json: async () => ({ entries: [{ path: "old.txt" }] }) });
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(dialog.querySelector(".command-palette-option")?.textContent).toBe("new.txt");
  } finally { f.document.body.replaceChildren(); }
});

test("opens an existing Feishu private chat instead of offering group creation", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const project = { id:"project", root:"/project", name:"project", count:1 };
  const chat = { id:"oc_private", chatType:"p2p", url:"lark://applink.feishu.cn/client/chat/open?openChatId=oc_private" };
  const task = { id:"task-a", title:"Private task", status:"ready", project, workspace, feishuGroup:chat };
  const groupRequests = vi.fn();
  const {document} = client(null,"",workspace+"&task=task-a&pane=chat",async (url) => ({ok:true,json:async () => {
    const route = url.pathname;
    if (route === base+"/session") return {csrf:"test-grant"};
    if (route === base+"/tasks") return url.searchParams.has("project") ? {items:[task]} : {groups:[project]};
    if (route === base+"/task") return {task,turns:[]};
    if (route === base+"/task-feishu-group") groupRequests();
    return {entries:[]};
  }}),"/project",undefined,base);
  try {
    await vi.waitFor(() => expect(document.querySelector("a.session-chat-group")?.getAttribute("href")).toBe(chat.url));
    const link = document.querySelector<HTMLAnchorElement>("a.session-chat-group")!;
    expect(link.hidden).toBe(false);
    expect(link.getAttribute("aria-label")).toBe("打开机器人私聊");
    expect(document.querySelector<HTMLButtonElement>("button.session-chat-group")!.hidden).toBe(true);
    expect(groupRequests).not.toHaveBeenCalled();
  } finally { document.body.replaceChildren(); }
});

test.each(["success", "failure", "switched task"])("opens a newly created Feishu group only after success on the same task (%s)", async outcome => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const project = { id:"project", root:"/project", name:"project", count:2 };
  const task = { id:"task-a", title:"Workspace task", status:"ready", project, workspace };
  const other = { ...task, id:"task-b", title:"Other task" };
  const group = { id:"oc_group", name:"项目飞书群", url:"lark://applink.feishu.cn/client/chat/open?openChatId=oc_group" };
  const posted: unknown[] = [];
  let finish!: (response: WorkspaceResponse) => void;
  const {document} = client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => {
    const route = url.pathname;
    if (route === base+"/task-feishu-group") {
      posted.push(JSON.parse(String(init?.body)));
      return new Promise(resolve => { finish = resolve; });
    }
    return {ok:true,json:async () => {
      if (route === base+"/session") return {csrf:"test-grant"};
      if (route === base+"/tasks") return url.searchParams.has("project") ? {items:[task,other]} : {groups:[project]};
      if (route === base+"/task") return {task:url.searchParams.get("task") === other.id ? other : task,turns:[]};
      return {entries:[]};
    }};
  },"/project",undefined,base);
  try {
    const title = () => document.querySelector(".session-chat-header h2")?.textContent;
    await vi.waitFor(() => expect(title()).toBe(task.title));
    const link = document.querySelector<HTMLAnchorElement>("a.session-chat-group")!;
    const create = document.querySelector<HTMLButtonElement>("button.session-chat-group")!;
    const opened = vi.fn(() => link.getAttribute("href"));
    link.addEventListener("click",opened);
    expect(link.hidden).toBe(true);
    expect(create.hidden).toBe(false);
    create.click(); create.click();
    expect(create.disabled).toBe(true);
    expect(opened).not.toHaveBeenCalled();
    expect(posted).toEqual([{task:task.id}]);

    if (outcome === "switched task") {
      await vi.waitFor(() => expect(document.querySelector("[data-session-task=task-b]")).not.toBeNull());
      document.querySelector<HTMLElement>("[data-session-task=task-b]")!.click();
      await vi.waitFor(() => expect(title()).toBe(other.title));
    }
    const failed = outcome === "failure";
    finish({ok:!failed,status:failed ? 502 : 200,json:async () => failed ? {error:"飞书建群失败。"} : {group}});
    const sessions = document.querySelector<HTMLElement & {sessions:{creatingChatGroups:Set<string>}}>("agentbot-workspace")!.sessions;
    await vi.waitFor(() => expect(sessions.creatingChatGroups.size).toBe(0));

    if (outcome !== "success") {
      expect(opened).not.toHaveBeenCalled();
      expect(link.hidden).toBe(true);
      expect(create.hidden).toBe(false);
      expect(create.disabled).toBe(false);
      if (failed) expect(document.querySelector(".session-chat-error")?.textContent).toContain("飞书建群失败。");
      return;
    }
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened).toHaveReturnedWith(group.url);
    expect(create.hidden).toBe(true);
    expect(link.hidden).toBe(false);
    expect(link.getAttribute("href")).toBe(group.url);
    expect(link.getAttribute("target")).toBe("_self");
    expect(link.textContent).toBe("");
    expect(link.querySelector("img")?.getAttribute("src")).toMatch(/\/assets\/feishu-logo\.[a-f0-9]+\.png$/u);
    expect(link.dataset.tooltip).toBe(group.name);
    expect(link.dataset.tooltipDetail).toContain(group.id);
  } finally { document.body.replaceChildren(); }
});

test("Workspace network icon tracks late heartbeats, recovery and disconnection independently of repository status", async () => {
  vi.useFakeTimers();
  const base = "/workspace-app";
  const f = client(null,"","http://localhost"+base,async url => ({ok:true,json:async () =>
    url.pathname === base+"/session" ? {csrf:"grant"} : {groups:[],agents:[]}
  }),"",undefined,base);
  try {
    await vi.waitFor(() => expect(f.eventSources).toHaveLength(1));
    const stream = f.eventSources[0]!;
    const status = f.document.querySelector<HTMLElement>(".workspace-status")!;
    const button = status.querySelector<HTMLButtonElement>(".workspace-network")!;
    expect(button.hasAttribute("data-tooltip-on-click")).toBe(true);
    await stream.emit("sync",{});
    await vi.waitFor(() => expect(button.dataset.quality).toBe("good"));
    f.files.dispatchEvent(new f.document.defaultView!.CustomEvent("workspace-status",{bubbles:true,detail:{label:"main",repository:true}}));
    expect(button.textContent).toBe("");
    expect(status.textContent).not.toContain("main");
    expect(status.querySelector(".workspace-network")).toBe(button);
    await vi.advanceTimersByTimeAsync(15_500);
    await stream.emit("heartbeat");
    await vi.advanceTimersByTimeAsync(15_500);
    expect(button.dataset.quality).toBe("good");
    await vi.advanceTimersByTimeAsync(7_000);
    expect(button.dataset.quality).toBe("weak");
    expect(button.dataset.tooltip).toContain("心跳延迟");
    await stream.emit("heartbeat");
    await vi.waitFor(() => expect(button.dataset.quality).toBe("good"));
    stream.onerror();
    const notice = f.document.querySelector<HTMLElement>('.workspace-connection-notice')!;
    await vi.waitFor(() => expect(notice.hidden).toBe(false));
    expect(notice.textContent).toContain('暂时无法确定具体原因');
    expect(notice.textContent).toContain('立即重连');
    expect(notice.textContent).toContain('刷新页面');
    await vi.advanceTimersByTimeAsync(23_000);
    expect(button.dataset.quality).toBe("offline");
    expect(button.getAttribute("aria-label")).toContain("断开");
    const recovered = f.eventSources.at(-1)!;
    expect(recovered).not.toBe(stream);
    await recovered.emit("sync",{});
    await vi.waitFor(() => expect(button.dataset.quality).toBe("good"));
    expect(notice.hidden).toBe(true);
    recovered.onerror();
    await vi.waitFor(() => expect(notice.hidden).toBe(false));
    const count = f.eventSources.length;
    const retry = notice.querySelector<HTMLButtonElement>('.workspace-connection-retry')!;
    retry.click(); retry.click();
    await vi.waitFor(() => expect(f.eventSources).toHaveLength(count + 1));
    await f.eventSources.at(-1)!.emit('sync',{});
    await vi.waitFor(() => expect(notice.hidden).toBe(true));
  } finally { f.document.body.replaceChildren(); vi.useRealTimers(); }
});

test.each([401,403,404,426])("Workspace locked pane offers local recovery without cloud login for HTTP %s", async status => {
  const base = "/workspace-app";
  const f = client(null,"","http://localhost"+base,async url => url.pathname === base+"/session"
    ? {ok:false,status,json:async () => ({error:"server detail"})}
    : {ok:true,json:async () => ({groups:[],entries:[]})},"",undefined,base);
  try {
    await vi.waitFor(() => expect(f.document.querySelector('[data-recovery-action="refresh"]')).not.toBeNull());
    expect(f.document.querySelector('[data-recovery-action="retry"]')).toBeNull();
    expect(f.document.querySelector('[data-recovery-action="login"]')).toBeNull();
    const notice = f.document.querySelector<HTMLElement>('.workspace-connection-notice')!;
    expect(notice.hidden).toBe(false);
    expect(notice.querySelector<HTMLButtonElement>('.workspace-connection-retry')!.hidden).toBe(true);
    expect(notice.querySelector<HTMLButtonElement>('.workspace-connection-refresh')!.hidden).toBe(false);
    f.document.querySelector<HTMLButtonElement>('[data-recovery-action="refresh"]')!.click();
    expect(f.location.reload).toHaveBeenCalledOnce();
    expect(f.eventSources).toHaveLength(0);
  } finally { f.document.body.replaceChildren(); }
});

test("Workspace status icons move independently and restore their order when quotas return", async () => {
  const storage = new Map<string,string>(), base = "/workspace-app";
  const open = async (agents: string[]) => {
    const f = client(null,"","http://localhost"+base,async url => ({ok:true,json:async () => {
      if (url.pathname === base+"/session") return {csrf:"grant"};
      if (url.pathname === base+"/task-agents") return {agents:agents.map(name => ({name}))};
      if (url.pathname === base+"/agent-quota") return {quota:{buckets:[{windows:[{remaining:80}]}]}};
      return {groups:[]};
    }}),"",storage,base);
    const bar = f.document.querySelector<HTMLElement>(".workspace-status-bar")!;
    await vi.waitFor(() => expect(bar.querySelectorAll(".quota-toggle")).toHaveLength(agents.length));
    const buttons = () => [...bar.querySelectorAll<HTMLElement>("[data-status-key]")].sort((a,b) => Number(a.style.order)-Number(b.style.order));
    const order = () => buttons().map(node => node.dataset.statusKey);
    bar.scrollLeft = 0;
    bar.getBoundingClientRect = () => ({left:0,right:300,width:300} as DOMRect);
    for (const button of buttons()) {
      Object.defineProperty(button,"offsetLeft",{get:() => buttons().indexOf(button)*40});
      button.getBoundingClientRect = () => ({left:button.offsetLeft,width:32} as DOMRect);
    }
    const drag = (from:number,to:number,cancel=false) => {
      const button = buttons()[from]!;
      const pointer = (type:string,x:number) => button.dispatchEvent(Object.assign(new f.document.defaultView!.Event(type,{bubbles:true}),
        {button:0,pointerType:"mouse",pointerId:1,clientX:x}));
      pointer("pointerdown",from*40+16);
      pointer("pointermove",to*40+16);
      const preview = order();
      pointer(cancel ? "pointercancel" : "pointerup",to*40+16);
      return preview;
    };
    return {order,drag,close:() => f.document.body.replaceChildren()};
  };
  const initial = await open(["a","b"]);
  try {
    expect(initial.order()).toEqual(["account","quota:a","quota:b","network","theme","fullscreen","files"]);
    expect(initial.drag(1,4,true).slice(0,5)).toEqual(["account","quota:b","network","theme","quota:a"]);
    expect(initial.order()[1]).toBe("quota:a");
    initial.drag(3,1);
    initial.drag(2,4);
    expect(initial.order().slice(0,5)).toEqual(["account","network","quota:b","theme","quota:a"]);
  } finally { initial.close(); }
  const partial = await open(["a"]);
  try {
    expect(partial.order().slice(0,4)).toEqual(["account","network","theme","quota:a"]);
    partial.drag(2,1);
  } finally { partial.close(); }
  const restored = await open(["a","b"]);
  try { expect(restored.order().slice(0,5)).toEqual(["account","theme","network","quota:b","quota:a"]); }
  finally { restored.close(); }
});

test("Workspace formats credit balances without redundant units or misleading zeros", async () => {
  const base = "/workspace-app";
  const credits = ["52993.8461625000","1000.000","12.30","0.0001","-0.0001","0","unlimited"];
  const f = client(null,"","http://localhost"+base,async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"grant"};
    if (url.pathname === base+"/task-agents") return {agents:[{name:"codex"}]};
    if (url.pathname === base+"/agent-quota") return {quota:{buckets:credits.map(value => ({windows:[],credits:value}))}};
    return {groups:[]};
  }}),"",undefined,base);
  try {
    const toggle = await vi.waitFor(() => {
      const button = f.document.querySelector<HTMLButtonElement>(".quota-toggle");
      expect(button).toBeTruthy();
      return button!;
    });
    expect(toggle.getAttribute("aria-label")).toBe("codex 积分余额 52,993.85");
    expect(toggle.hasAttribute("data-low")).toBe(false);
    toggle.click();
    const amounts = [...f.document.querySelectorAll(".quota-row strong")].map(el => el.textContent);
    expect(amounts).toEqual(["52,993.85","1,000","12.3","< 0.01","> -0.01","0","不限量"]);
  } finally { f.document.body.replaceChildren(); }
});

test("Workspace subscription quota keeps one ring per available Agent across tasks and drafts", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const requests: string[] = [];
  const project = { id: "/project", name: "project", root: "/project", count: 2 };
  const tasks = ["codex","other"].map((agent,i) => ({ id: "task-" + (i ? "b" : "a"), title: agent, agent, provider: "openai", project, workspace }));
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  const f = client(null, "", workspace + "&task=task-a", async url => ({ ok: true, json: async () => {
    if (url.pathname === base + "/session") return { csrf: "test-grant" };
    if (url.pathname === base + "/tasks") return url.searchParams.has("project") ? {items:tasks} : {groups:[project]};
    if (url.pathname === base + "/task-agents") return { agents: [{ name: "codex" },{ name: "unavailable" },{ name: "other" }], defaultAgent: "codex" };
    if (url.pathname === base + "/agent-quota") {
      requests.push(url.search);
      if (url.searchParams.get("agent") === "unavailable") return {quota:null};
      if (url.searchParams.get("agent") === "other") return {quota:{buckets:[{ windows:[{remaining:100}] }]}};
      await delayed;
      return { quota: { plan: "plus", buckets: [{ windows: [
        { minutes: 300, remaining: 73, resetsAt: 2_000_000_000_000 }, { minutes: 10080, remaining: 9 },
      ] }] } };
    }
    if (url.pathname === base + "/task") return { task: tasks.find(task => task.id === url.searchParams.get("task")), turns: [] };
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  } }), "/project", undefined, base);
  try {
    const query = (selector: string) => f.document.querySelector<HTMLElement>(selector)!;
    const rings = () => [...f.document.querySelectorAll<HTMLElement>(".workspace-header .quota-toggle")];
    await vi.waitFor(() => expect(rings().map(t => t.textContent)).toEqual(["100"]));
    const other = rings()[0]!;
    release();
    await vi.waitFor(() => expect(rings().map(t => t.textContent)).toEqual(["9","100"]));
    const panel = query(".quota-panel"), root = query(".workspace-quota"), toggle = query(".quota-toggle");
    expect(toggle.getAttribute("aria-label")).toContain("剩余 9%");
    expect(toggle.hasAttribute("data-low")).toBe(true);
    expect(other.hasAttribute("data-low")).toBe(false);
    expect(panel.hidden).toBe(true);
    toggle.dispatchEvent(new f.document.defaultView!.Event("pointerenter"));
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toContain("5 小时剩余 73%");
    expect(panel.textContent).toContain("重置");
    expect(panel.textContent).toContain("每周剩余 9%");
    toggle.click();
    root.dispatchEvent(new f.document.defaultView!.Event("pointerleave"));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    f.document.body.dispatchEvent(new f.document.defaultView!.Event("pointerdown", { bubbles: true }));
    expect(panel.hidden).toBe(true);
    other.click();
    expect(panel.textContent).toContain("other · 订阅额度");
    query('[data-session-task="task-b"]').click();
    await vi.waitFor(() => expect(query(".session-chat-header h2")?.textContent).toBe("other"));
    expect(rings()[0]).toBe(toggle);
    query(".session-new-task").click();
    expect(root.hidden).toBe(false);
    expect(rings()[1]).toBe(other);
    expect(requests).toEqual(["?agent=codex","?agent=unavailable","?agent=other"]);
  } finally { f.document.body.replaceChildren(); }
});

test("Workspace quota recovers from a missing first reading and keeps recent readings through failed polls", async () => {
  vi.useFakeTimers();
  const base = "/workspace-app";
  let remaining: number | null = null;
  let failRequest = false;
  const reads = {codex:0, unsupported:0};
  const f = client(null,"","http://localhost"+base,async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"grant"};
    if (url.pathname === base+"/task-agents") return {agents:[{name:"codex"},{name:"unsupported"}]};
    if (url.pathname === base+"/agent-quota") {
      if (url.searchParams.get("agent") === "unsupported") { reads.unsupported++; return {quota:null}; }
      reads.codex++;
      if (failRequest) throw new Error("connection lost");
      return {quota:remaining === null ? null : {buckets:[{windows:[{minutes:10080,remaining}]}]}};
    }
    return {groups:[]};
  }}),"",undefined,base);
  const ring = () => f.document.querySelector<HTMLButtonElement>('.quota-toggle[data-agent="codex"]');
  const poll = () => vi.advanceTimersByTimeAsync(60_000);
  try {
    await vi.advanceTimersByTimeAsync(0);
    expect(reads).toEqual({codex:1,unsupported:1});
    expect(ring()).toBeNull();
    remaining = 1;
    await poll();
    const button = ring();
    expect(button?.textContent).toBe("1");
    button!.click();
    const panel = f.document.querySelector<HTMLElement>(".quota-panel")!;
    remaining = null;
    await poll();
    failRequest = true;
    await poll();
    expect(ring()).toBe(button);
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toContain("上次查询结果");
    expect(button!.getAttribute("aria-label")).toContain("上次查询结果");
    expect(reads.unsupported).toBe(2);
    expect(f.document.querySelector('.quota-toggle[data-agent="unsupported"]')).toBeNull();
    failRequest = false;
    remaining = 82;
    await poll();
    expect(ring()).toBe(button);
    expect(button!.textContent).toBe("82");
    expect(button!.hasAttribute("data-low")).toBe(false);
    expect(panel.textContent).toContain("剩余 82%");
    expect(panel.textContent).not.toContain("上次查询结果");
    expect(button!.getAttribute("aria-label")).not.toContain("上次查询结果");
    remaining = 15;
    await poll();
    expect(button!.hasAttribute("data-low")).toBe(false);
    expect(panel.querySelector(".quota-meter")!.hasAttribute("data-low")).toBe(false);
    remaining = 14.9;
    await poll();
    expect(button!.hasAttribute("data-low")).toBe(true);
    expect(panel.querySelector(".quota-meter")!.hasAttribute("data-low")).toBe(true);

    remaining = null;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(ring()).toBeNull();
    expect(panel.hidden).toBe(true);
    remaining = 0;
    await poll();
    expect(ring()?.textContent).toBe("0");
    expect(ring()?.hasAttribute("data-low")).toBe(true);
  } finally { f.document.body.replaceChildren(); vi.useRealTimers(); }
});

test("the project picker keeps text selections dragged outside and dismisses on a backdrop click", async () => {
  const base = "/workspace-app";
  const f = client(null, "", "http://localhost"+base, async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task-agents") return {agents:[{name:"codex"}]};
    return {groups:[],items:[]};
  }}), "", undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelector(".session-draft-project")).toBeTruthy());
    document.querySelector<HTMLButtonElement>(".session-draft-project")!.click();
    const dialog = document.querySelector<HTMLDialogElement>(".session-project-dialog")!;
    const input = dialog.querySelector("input")!;
    dialog.getBoundingClientRect = () => ({left:100,top:100,right:500,bottom:400} as DOMRect);
    const dispatch = (target: HTMLElement, type: string, clientX: number) =>
      target.dispatchEvent(Object.assign(new window.Event(type,{bubbles:true}),{clientX,clientY:150,button:0}));
    // When press and release targets differ, Chrome sends the click to their common ancestor.
    dispatch(input,"pointerdown",180);
    dispatch(dialog,"pointerup",520);
    dispatch(dialog,"click",520);
    expect(dialog.open).toBe(true);
    dispatch(dialog,"pointerdown",520);
    dispatch(input,"pointerup",180);
    dispatch(dialog,"click",180);
    expect(dialog.open).toBe(true);
    dispatch(dialog,"pointerdown",520);
    dispatch(dialog,"pointerup",520);
    dispatch(dialog,"click",520);
    expect(dialog.open).toBe(false);
  } finally { f.document.body.replaceChildren(); }
});

test("the project picker adds only enough parent directories to distinguish duplicate names", async () => {
  const base = "/workspace-app";
  const groups = ["D:\\dev\\app","D:\\one\\src\\app","D:\\two\\src\\app","D:\\dev\\tools"]
    .map(root => ({ id:root, root, name:root.split("\\").at(-1), count:1 }));
  const f = client(null, "", "http://localhost"+base, async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task-agents") return {agents:[{name:"codex"}]};
    return {groups,items:[]};
  }}), "", undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelectorAll(".session-project")).toHaveLength(4));
    document.querySelector<HTMLButtonElement>(".session-draft-project")!.click();
    const dialog = document.querySelector<HTMLDialogElement>(".session-project-dialog")!;
    const names = [...dialog.querySelectorAll(".session-project-choices .session-project-name")];
    expect(names.map(node => node.textContent)).toEqual(["dev/app","one/src/app","two/src/app","tools"]);
    const input = dialog.querySelector("input")!;
    input.value = "D:\\three\\src\\app";
    input.dispatchEvent(new window.Event("input"));
    input.dispatchEvent(Object.assign(new window.Event("keydown",{cancelable:true}),{key:"Enter"}));
    expect(dialog.open).toBe(false);
    const project = document.querySelector<HTMLElement>(".session-draft-project")!;
    expect(project.textContent).toBe("three/src/app");
    expect(project.dataset.tooltip).toBe(input.value);
  } finally { f.document.body.replaceChildren(); }
});

test.each(["D:\\", "/", "\\\\host\\share\\"])("the project picker browses absolute paths under %s and applies selections immediately", async root => {
  const base = "/workspace-app", sep = root.endsWith("/") ? "/" : "\\";
  const parent = root + "dev", project = parent + sep + "first", sibling = parent + sep + "second";
  const groups = [project, sibling].map((value, i) => ({ name:i ? "second" : "first", id:value, root:value, count:1 }));
  const requests: string[] = [];
  let release: () => void = () => {};
  const pending = new Promise<void>(resolve => { release = resolve; });
  const f = client(null, "", "http://localhost"+base, async (url, init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task-agents") return {agents:[{name:"codex"}]};
    if (url.pathname === base+"/project-directories") {
      const {address} = JSON.parse(String(init?.body));
      requests.push(address);
      if (address === root) await pending;
      const names = address === parent ? ["first","second"] : address === sibling ? ["nested"] : ["slow"];
      return {entries:names.map(name => ({name,directory:true,path:address+sep+name})),totalPages:1};
    }
    return {groups,items:[]};
  }}), "", undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelectorAll(".session-project")).toHaveLength(2));
    document.querySelector<HTMLButtonElement>(".session-draft-project")!.click();
    const dialog = document.querySelector<HTMLDialogElement>(".session-project-dialog")!;
    const input = dialog.querySelector("input")!, crumbs = dialog.querySelector<HTMLElement>(".address-breadcrumbs")!;
    const [first,second] = dialog.querySelectorAll<HTMLButtonElement>(".session-project-choices button");
    const segment = (i: number) => crumbs.querySelectorAll<HTMLButtonElement>(".address-path-segment")[i]!.click();
    const options = () => [...dialog.querySelectorAll<HTMLButtonElement>(".address-options:not([hidden]) .address-option")];
    expect(input.value).toBe("");
    expect(dialog.querySelector(".session-dialog-submit")).toBeNull();
    first!.click();
    expect(document.querySelector<HTMLElement>(".session-draft-project")?.dataset.tooltip).toBe(project);
    expect(input.value).toBe(project);
    expect(crumbs.textContent).toBe(project);
    expect(input.hidden).toBe(true);
    second!.click();
    expect(input.value).toBe(project);
    first!.click();
    expect(input.value).toBe(sibling);
    second!.click();
    expect(input.hidden).toBe(false);
    expect(input.value).toBe("");
    first!.click();
    segment(1);
    await vi.waitFor(() => expect(requests).toEqual([root]));
    segment(2);
    await vi.waitFor(() => expect(options().map(option => option.textContent)).toEqual(["first","second"]));
    expect(options()[0]!.getAttribute("aria-current")).toBe("true");
    release();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(options()[1]!.textContent).toBe("second");
    const previous = options();
    previous[1]!.click();
    expect(crumbs.getAttribute("aria-expanded")).toBe("true");
    expect(crumbs.getAttribute("aria-busy")).toBe("true");
    expect(options()[0] === previous[0]).toBe(true);
    previous[0]!.click();
    await vi.waitFor(() => expect(options()[0]?.textContent).toBe("nested"));
    expect(crumbs.hasAttribute("aria-busy")).toBe(false);
    expect(input.value).toBe(sibling);
    expect(crumbs.textContent).toBe(sibling);
    expect(second!.getAttribute("aria-pressed")).toBe("false");
    input.select = vi.fn();
    crumbs.dispatchEvent(new window.Event("dblclick", {bubbles:true}));
    expect(options()).toHaveLength(0);
    expect(input.hidden).toBe(false);
    expect(input.select).toHaveBeenCalledOnce();
    input.value = root + "manual"; input.dispatchEvent(new window.Event("input"));
    second!.click(); second!.click();
    expect(input.value).toBe(root + "manual");
    expect(requests).toEqual([root,parent,sibling]);
    input.value = sibling; input.dispatchEvent(new window.Event("input"));
    dialog.querySelector<HTMLButtonElement>(".session-project-add")!.click();
    expect(dialog.open).toBe(false);
    expect(document.querySelector(".session-draft-project")?.textContent).toBe("first +1");
    expect(document.querySelector<HTMLElement>(".session-draft-project")?.dataset.tooltipDetail).toContain(sibling);
  } finally { release(); f.document.body.replaceChildren(); }
});

test.each([false, true])("a new Workspace draft inherits the current project and execution settings before its first Prompt (temporary %s)", async ephemeral => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const mutations: Array<{ route: string; body: Record<string, unknown> }> = [];
  const f = client(null, "", workspace + "&task=task-a", async (url, init) => ({ ok: true, json: async () => {
    if (url.pathname === base + "/session") return { csrf: "test-grant" };
    if (url.pathname === base + "/task-agents") return { agents: [{ name: "codex", title: "Codex" }], defaultAgent: "codex" };
    if (url.pathname === base + "/draft-settings") {
      expect(url.searchParams.get("provider")).toBe("cloud");
      return { provider: "cloud", providers: [{ id: "cloud" }], model: "model-a", models: [
        { id: "model-a", isDefault: true, supportedReasoningEfforts: [] },
        { id: "source-model", supportedReasoningEfforts: [{ value: "low" }, { value: "high" }] },
      ] };
    }
    if (init?.method === "POST") {
      mutations.push({ route: url.pathname, body: JSON.parse(String(init.body)) });
      if (url.pathname.endsWith("/tasks")) return { id: "task-new" };
      if (url.pathname.endsWith("/operation")) return { status: "accepted" };
    }
    if (url.pathname === base + "/tasks") return { groups: [] };
    if (url.pathname === base + "/task") return {
      task: { id: url.searchParams.get("task"), agent: "codex", provider: "cloud", model: "source-model", thinking: "high",
        project: { id: "/project", name: "project", root: "/project" }, workspace }, turns: [],
    };
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  } }), "/project", undefined, base);
  try {
    const click = (selector: string) => f.document.querySelector<HTMLElement>(selector)!.click();
    await vi.waitFor(() => expect(f.document.querySelector("[data-has-task=true]")).not.toBeNull());
    const panel = f.document.querySelector<HTMLElement>("agentbot-workspace")!;
    expect(panel.dataset.filesCollapsed).toBe("false");
    click(".session-new-task");
    const toggle = ".session-draft-temporary";
    expect(f.document.querySelector(toggle)?.getAttribute("aria-pressed")).toBe("false");
    if (ephemeral) click(toggle);
    expect(panel.dataset.filesCollapsed).toBe("true");
    expect(f.document.querySelector(".session-compose-model")?.textContent).toContain("source-model");
    expect(f.document.querySelector(".session-compose-thinking")?.textContent).toBe("high");
    await vi.waitFor(() => expect(f.document.querySelector<HTMLButtonElement>(".session-compose-model")?.disabled).toBe(false));
    click(".session-compose-model");
    const settings = () => f.document.querySelector<HTMLElement>(".session-settings-picker")!;
    await vi.waitFor(() => expect(settings().querySelector('[data-setting="model"] [aria-pressed=true]')?.textContent).toBe("source-model✓"));
    expect(settings().closest("form")).not.toBeNull();
    expect(f.document.querySelector("dialog[open]")).toBeNull();
    expect([...settings().querySelectorAll<HTMLElement>("[data-settings-submenu]")].map(node=>node.dataset.settingsSubmenu)).toEqual(["thinking"]);
    expect(settings().firstElementChild?.querySelector('[data-settings-submenu="thinking"]')).not.toBeNull();
    expect(settings().querySelector('[data-setting="thinking"]')).toBeNull();
    click('[data-settings-submenu="thinking"]');
    expect(settings().querySelector('[data-setting="model"]')).toBeNull();
    expect(settings().querySelector(".session-settings-back")?.textContent).toBe("思考强度");
    expect(settings().querySelector('[data-setting="thinking"] [aria-pressed=true]')?.textContent).toBe("高 · high✓");
    click('.session-settings-picker [data-setting="thinking"] button:first-child');
    expect(settings().querySelector('[data-setting="model"]')).not.toBeNull();
    click(".session-compose-model");
    expect(settings().hidden).toBe(true);
    expect(f.document.querySelector(".session-compose-thinking")?.textContent).toBe("low");
    click(".session-compose-thinking");
    await vi.waitFor(() => expect(settings().querySelectorAll('[data-setting="thinking"] button')).toHaveLength(2));
    expect(settings().querySelector('[data-setting="thinking"] [aria-pressed=true]')?.textContent).toBe("低 · low✓");
    expect([...settings().querySelectorAll<HTMLElement>("[data-setting]")].map(node=>node.dataset.setting)).toEqual(["thinking"]);
    click('.session-settings-picker [data-setting="thinking"] button:last-child');
    expect(settings().hidden).toBe(true);
    click(".toggle-files");
    expect(panel.dataset.filesCollapsed).toBe("false");
    expect(f.document.querySelector<HTMLElement>(".session-draft-project")!.dataset.tooltip).toBe("/project");
    click(".session-clear-project");
    expect(f.document.querySelector(".session-draft-project")?.textContent).toBe("选择项目目录");
    click(".session-draft-project");
    const project = f.document.querySelector<HTMLInputElement>(".session-form-dialog input")!;
    project.value = "/other-project";
    project.form?.dispatchEvent(new f.document.defaultView!.Event("submit", { cancelable: true }));
    if (!project.form) project.closest("form")!.dispatchEvent(new f.document.defaultView!.Event("submit", { cancelable: true }));
    expect(f.document.querySelector<HTMLElement>(".session-draft-project")!.dataset.tooltip).toBe("/other-project");
    click(".session-draft-project");
    const projectPicker = () => f.document.querySelector<HTMLDialogElement>(".session-project-dialog[open]")!;
    const add = (path: string) => {
      const dialog = projectPicker(), pathInput = dialog.querySelector("input")!;
      pathInput.value = path;
      pathInput.dispatchEvent(new f.document.defaultView!.Event("input"));
      dialog.querySelector<HTMLButtonElement>(".session-project-add")!.click();
      expect(dialog.open).toBe(false);
      click(".session-draft-project");
    };
    const primary = () => projectPicker().querySelector<HTMLElement>(".session-project-mark.primary")?.parentElement!;
    expect(primary().dataset.tooltip).toBe("/other-project");
    expect(primary().textContent).toContain("主");
    add("/second"); add("/third");
    const dialog = projectPicker(), pathInput = dialog.querySelector("input")!;
    pathInput.value = "/second/";
    pathInput.dispatchEvent(new f.document.defaultView!.Event("input"));
    expect(dialog.querySelector<HTMLButtonElement>(".session-project-add")!.disabled).toBe(true);
    expect(dialog.querySelectorAll('[aria-pressed="true"]')).toHaveLength(3);
    expect(primary().dataset.tooltipDetail).toContain("下一个已选目录");
    const initial = primary();
    initial.click();
    expect(primary().dataset.tooltip).toBe("/second");
    expect(initial.getAttribute("aria-pressed")).toBe("false");
    initial.click();
    expect(primary().dataset.tooltip).toBe("/second");
    primary().click();
    expect(primary().dataset.tooltip).toBe("/third");
    expect(dialog.querySelectorAll(".session-project-mark.primary")).toHaveLength(1);
    expect(f.document.querySelector(".session-draft-project")?.textContent).toBe("third +1");
    dialog.close();
    expect(f.document.querySelector(toggle)?.getAttribute("aria-pressed")).toBe(String(ephemeral));
    expect(mutations).toEqual([]);
    const input = f.document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    input.value = "Save this for later";
    input.dispatchEvent(new f.document.defaultView!.Event("input"));
    click(".session-stash");
    expect(input.value).toBe("");
    input.value = "First Prompt";
    input.dispatchEvent(new f.document.defaultView!.Event("input"));
    const picker = f.document.querySelector<HTMLInputElement>('.session-composer input[type="file"]')!;
    expect(picker.hasAttribute("accept")).toBe(false);
    Object.defineProperty(picker, "files", { value: [{ name: "example.bin", type: "application/octet-stream", size: 2, data: "AP8=" }] });
    picker.dispatchEvent(new f.document.defaultView!.Event("change"));
    expect(f.document.querySelector(".session-file-label")?.textContent).toBe("example.bin");
    await vi.waitFor(() => expect(f.document.querySelector<HTMLButtonElement>(".session-composer .session-primary")?.disabled).toBe(false));
    f.document.querySelector(".session-composer")!.dispatchEvent(new f.document.defaultView!.Event("submit", { cancelable: true }));
    expect(f.document.querySelector(".session-draft-preview .session-message-text")?.textContent).toBe("First Prompt");
    expect(f.document.querySelector(".session-welcome")).toBeNull();
    expect(f.document.querySelector(".session-draft-preview .session-message-files li")?.textContent).toBe("example.bin");
    expect(f.document.querySelector(".session-draft-preview .session-pending-output")?.textContent).toBe("正在创建任务");
    expect(f.document.querySelector(".session-draft-preview time")?.getAttribute("datetime")).toBeTruthy();
    const app = f.document.querySelector<HTMLElement & { sessions: { leaveDraft(): void } }>("agentbot-workspace")!;
    app.sessions.leaveDraft();
    click(".session-new-task");
    expect(panel.dataset.filesCollapsed).toBe("false");
    expect(f.document.querySelector(".session-draft-preview .session-message-text")?.textContent).toBe("First Prompt");
    await vi.waitFor(() => expect(mutations.map(item => item.route)).toEqual([base + "/tasks", base + "/operation"]));
    expect(mutations[0]!.body).toMatchObject({ sourceTask: "task-a", agent: "codex", provider: "cloud",
      model: "source-model", thinking: "high", directory: "/third", additionalDirectories: ["/other-project"] });
    expect(mutations[0]!.body).not.toHaveProperty("title");
    expect(mutations[0]!.body.ephemeral).toBe(ephemeral || undefined);
    expect(mutations[1]!.body).toMatchObject({ task: "task-new", text: "First Prompt", request: mutations[0]!.body.request,
      files: [{ name: "example.bin", data: "AP8=" }] });
    await vi.waitFor(() => expect(f.location.searchParams.get("task")).toBe("task-new"));
    expect(panel.dataset.filesCollapsed).toBe("false");
    expect(f.document.querySelector(".session-stash-count")?.textContent).toBe("1");
    click(".session-stash");
    click(".session-stash-option");
    expect(input.value).toBe("Save this for later");
    expect(f.document.querySelector<HTMLElement>(".session-stash-count")?.hidden).toBe(true);
  } finally { f.document.body.replaceChildren(); }
});

test("opening a draft from another task uses that task's project and settings while keeping each draft recoverable", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/alpha";
  const f = client(null, "", workspace+"&task=task-a", async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task-agents") return {agents:[{ name:"codex" },{ name:"traex" }],defaultAgent:"codex"};
    if (url.pathname === base+"/task") {
      const id = url.searchParams.get("task"), alpha = id === "task-a", root = alpha ? "/alpha" : "/beta";
      return {task:{id,agent:alpha ? "codex" : "traex",model:alpha ? "model-a" : "model-b",
        project:{id:root,name:root.slice(1),root},workspace:"http://localhost/workspace/token?path="+root},turns:[]};
    }
    return {groups:[],entries:[]};
  }}),"/alpha",undefined,base);
  try {
    await vi.waitFor(() => expect(f.document.querySelector("[data-has-task=true]")).not.toBeNull());
    const app = f.document.querySelector<HTMLElement & { sessions: { choose(id:string):Promise<void> } }>("agentbot-workspace")!;
    const open = () => f.document.querySelector<HTMLButtonElement>(".session-new-task")!.click();
    const input = f.document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const project = () => f.document.querySelector<HTMLElement>(".session-draft-project")!.dataset.tooltip;
    const model = () => f.document.querySelector(".session-compose-model")?.textContent;
    open(); expect(project()).toBe("/alpha"); expect(model()).toContain("model-a");
    input.value = "Alpha draft"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
    await app.sessions.choose("task-b");
    open(); expect(project()).toBe("/beta"); expect(model()).toContain("model-b"); expect(input.value).toBe("");
    input.value = "Beta draft"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
    await app.sessions.choose("task-a");
    open(); expect(project()).toBe("/alpha"); expect(model()).toContain("model-a"); expect(input.value).toBe("Alpha draft");
  } finally { f.document.body.replaceChildren(); }
});

test("checks the actual default effort in a new draft and shows the chosen effort on the toolbar", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const options = ["low","medium","high","xhigh"].map(value=>({value}));
  const f = client(null,"",workspace+"&pane=tasks",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task-agents") return {agents:[{name:"codex"}],defaultAgent:"codex"};
    if (url.pathname === base+"/draft-settings") return {model:"one",models:[
      {id:"one",defaultReasoningEffort:"xhigh",supportedReasoningEfforts:options},
      {id:"two",defaultReasoningEffort:"medium",supportedReasoningEfforts:options.slice(0,2)},
    ]};
    return {groups:[],entries:[]};
  }}),"/project",undefined,base);
  try {
    const get = (selector: string) => f.document.querySelector<HTMLButtonElement>(selector)!;
    const choices = () => [...f.document.querySelectorAll<HTMLButtonElement>('[data-setting="thinking"] button')];
    const label = () => get(".session-compose-thinking")?.textContent;
    const expectSelected = async (value: string) => vi.waitFor(() => {
      expect(choices().filter(option=>option.getAttribute("aria-pressed") === "true").map(option=>option.textContent)).toEqual([value+"✓"]);
    });
    await vi.waitFor(() => expect(get(".session-new-task")).not.toBeNull());
    get(".session-new-task").click();
    await vi.waitFor(() => expect(label()).toBe("xhigh"));
    get(".session-compose-thinking").click();
    await expectSelected("极高 · xhigh");
    expect(choices().map(option=>option.firstElementChild?.textContent)).toEqual(["低 · low","中 · medium","高 · high","极高 · xhigh"]);
    choices()[2]!.click();
    expect(label()).toBe("high");
    get(".session-compose-thinking").click();
    await expectSelected("高 · high");
    choices()[3]!.click();
    expect(label()).toBe("xhigh");
    get(".session-compose-model").click();
    await vi.waitFor(() => expect(get('[data-setting="model"] button:nth-child(2)')?.textContent).toBe("two"));
    get('[data-setting="model"] button:nth-child(2)').click();
    expect(label()).toBe("xhigh");
    get(".session-compose-model").click();
    expect(label()).toBe("medium");
    get(".session-compose-thinking").click();
    await expectSelected("中 · medium");
    expect(choices()).toHaveLength(2);
  } finally { f.document.body.replaceChildren(); }
});

test("selects draft Agents and Providers in submenus and returns to the updated model list", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const f = client(null,"",workspace+"&pane=tasks",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task-agents") return {agents:[{name:"codex",title:"Codex"},{name:"traex",title:"TraeX"}],defaultAgent:"codex"};
    if (url.pathname === base+"/draft-settings") {
      const trae = url.searchParams.get("agent") === "traex";
      const providers = trae ? [{id:"trae",displayName:"Trae"}] : [{id:"openai",displayName:"OpenAI"},{id:"cloud",displayName:"Cloud"}];
      const provider = url.searchParams.get("provider") ?? providers[0]!.id;
      const model = provider+"-model";
      return {provider,providers,model,models:[{id:model,supportedReasoningEfforts:[]}]};
    }
    return {groups:[],entries:[]};
  }}),"/project",undefined,base);
  const {document} = f;
  const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
  const models = () => document.querySelector('[data-setting="model"] [aria-pressed=true]')?.firstElementChild?.textContent;
  const open = () => !document.querySelector<HTMLElement>(".session-settings-picker")!.hidden;
  try {
    await vi.waitFor(() => expect(document.querySelector(".session-new-task")).not.toBeNull());
    click(".session-new-task");
    await vi.waitFor(() => expect(document.querySelector<HTMLButtonElement>(".session-compose-model")?.disabled).toBe(false));
    click(".session-compose-model");
    await vi.waitFor(() => expect(models()).toBe("openai-model"));
    expect(document.querySelectorAll("[data-settings-submenu]")).toHaveLength(2);
    expect(document.querySelector('[data-setting="agent"], [data-setting="provider"]')).toBeNull();
    click('[data-settings-submenu="agent"]');
    expect(models()).toBeUndefined();
    expect(document.querySelector('[data-setting="agent"] [aria-pressed=true]')?.textContent).toBe("Codex✓");
    click(".session-settings-back");
    expect(models()).toBe("openai-model");
    click('[data-settings-submenu="agent"]');
    click('[data-setting="agent"] button:last-child');
    await vi.waitFor(() => expect(models()).toBe("trae-model"));
    expect(open()).toBe(true);
    expect(document.querySelector('[data-settings-submenu="provider"]')).toBeNull();
    click('[data-settings-submenu="agent"]');
    click('[data-setting="agent"] button:first-child');
    await vi.waitFor(() => expect(models()).toBe("openai-model"));
    click('[data-settings-submenu="provider"]');
    click('[data-setting="provider"] button:last-child');
    await vi.waitFor(() => expect(models()).toBe("cloud-model"));
    expect(open()).toBe(true);
    expect(document.querySelector('[data-settings-submenu="provider"]')?.textContent).toBe("ProviderCloud");
  } finally { document.body.replaceChildren(); }
});

test("keeps the model menu open when choosing a clone target and confirms from the composer after dismissal", async () => {
  const base = "/workspace-app", workspace = "http://localhost"+base;
  const agents = [{name:"codex",title:"Codex"},{name:"traex",title:"TraeX"}];
  const providers = [{id:"primary",displayName:"Primary"},{id:"cloud",displayName:"Cloud"}];
  const model = (id: string) => ({id,defaultReasoningEffort:"low",supportedReasoningEfforts:[{value:"low"},{value:"high"}]});
  const changes: unknown[] = [], clones: unknown[] = [];
  const f = client(null,"",workspace+"?task=source",async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    const id = url.searchParams.get("task");
    if (url.pathname === base+"/task") return {task:{id,title:id,agent:id === "source" ? "codex" : "traex",
      provider:"primary",model:"source-model",project:{id:"project",name:"Project",root:"/project"},workspace,status:"ready"},turns:[]};
    if (url.pathname === base+"/task-settings") {
      const input = init?.body && JSON.parse(String(init.body));
      if (input) changes.push(input);
      return {agent:"codex",agents,providers,provider:input?.value ?? "primary",model:"source-model", models:[model("source-model")],reasoningOptions:[]};
    }
    if (url.pathname === base+"/draft-settings") {
      const chosen = url.searchParams.get("provider") ?? "primary";
      return {providers,provider:chosen,model:chosen+"-default",models:[model(chosen+"-default"),model(chosen+"-alternate")]};
    }
    if (url.pathname === base+"/task-clone") { clones.push(JSON.parse(String(init?.body))); return {id:"cloned"}; }
    return {groups:[],entries:[]};
  }}),"/project",undefined,base);
  const {document} = f;
  const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
  const picker = () => document.querySelector<HTMLElement>(".session-settings-picker")!;
  const panel = () => document.querySelector<HTMLElement>(".session-agent-clone-confirm")!;
  const selected = () => picker().querySelector('[data-setting="model"] [aria-pressed=true]')?.firstElementChild?.textContent;
  try {
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("source"));
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    input.value = "保留这条草稿";
    const open = async () => { click(".session-compose-model"); await vi.waitFor(() => expect(selected()).toBe("source-model")); };
    await open();
    click('[data-settings-submenu="provider"]'); click('[data-setting="provider"] button:last-child');
    await vi.waitFor(() => expect(selected()).toBe("cloud-default"));
    expect(changes).toEqual([]);
    click('[data-settings-submenu="provider"]'); click('[data-setting="provider"] button:first-child');
    await vi.waitFor(() => expect(selected()).toBe("source-model"));
    click(".session-compose-model");
    expect(changes).toEqual([]);
    await open();
    const selectTarget = async () => {
      click('[data-settings-submenu="agent"]'); click('[data-setting="agent"] button:last-child');
      await vi.waitFor(() => expect(selected()).toBe("primary-default"));
    };
    await selectTarget();
    expect(picker().hidden).toBe(false);
    expect(panel().hidden).toBe(true);
    expect([...picker().querySelectorAll<HTMLElement>(".session-settings-navigation [data-settings-submenu]")]
      .map(row => row.dataset.settingsSubmenu)).toEqual(["agent","provider","thinking"]);
    expect(picker().querySelector(".session-settings-navigation")?.nextElementSibling?.querySelector('[data-setting="model"]')).not.toBeNull();
    click('[data-settings-submenu="provider"]'); click('[data-setting="provider"] button:last-child');
    await vi.waitFor(() => expect(selected()).toBe("cloud-default"));
    click('[data-setting="model"] button:last-child');
    expect(selected()).toBe("cloud-alternate");
    expect(panel().hidden).toBe(true);
    click(".session-compose-model");
    expect(picker().hidden).toBe(true);
    expect(panel().hidden).toBe(false);
    expect(panel().textContent).toContain("Cloud · cloud-alternate");
    expect(panel().querySelector(".session-agent-clone-description > span")?.textContent).toBe("新任务会继承当前任务的上下文。");
    expect(panel().querySelector(".session-agent-clone-thinking")?.textContent).toBe("思考强度 · 低 - low");
    expect(panel().querySelector("select")).toBeNull();
    expect(clones).toEqual([]);
    click(".session-agent-clone-actions .session-quiet");
    expect(panel().hidden).toBe(true);
    expect(input.value).toBe("保留这条草稿");
    await open();
    await selectTarget();
    click('[data-settings-submenu="thinking"]');
    click('[data-setting="thinking"] button:last-child');
    expect(picker().querySelector('[data-settings-submenu="thinking"] .session-settings-submenu-value')?.textContent).toBe("高 · high");
    click(".session-compose-model");
    expect(panel().querySelector(".session-agent-clone-thinking")?.textContent).toBe("思考强度 · 高 - high");
    click(".session-agent-clone-actions .session-confirm-submit");
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("cloned"));
    expect(clones).toEqual([expect.objectContaining({task:"source",agent:"traex",provider:"primary",model:"primary-default",thinking:"high"})]);
    expect(panel().hidden).toBe(true);
  } finally { document.body.replaceChildren(); }
});

test("keeps file sidebar visibility independent across tasks and restores it from a bare task link", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const project = {id:"project",name:"project",root:"/project",count:2};
  const tasks = ["task-a","task-b"].map(id => ({id,title:id,project,workspace,status:"completed"}));
  const response = async (url: URL) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task:tasks.find(task => task.id === url.searchParams.get("task")),turns:[]};
    if (url.pathname === base+"/tasks") return url.searchParams.has("project") ? {items:tasks} : {groups:[project]};
    if (url.pathname === base+"/task-agents") return {agents:[],defaultAgent:null};
    return {entries:[],total:0,page:0,totalPages:1};
  }});
  const f = client(null,"","http://localhost"+base+"?task=task-a",response,"",undefined,base);
  try {
    const app = f.document.querySelector<HTMLElement>("agentbot-workspace")!;
    const click = (selector: string) => app.querySelector<HTMLElement>(selector)!.click();
    const selected = (id: string) => vi.waitFor(() => expect(app.querySelector(".session-chat-header h2")?.textContent).toBe(id));
    const choose = async (id: string) => { click(`[data-session-task="${id}"]`); await selected(id); };
    await selected("task-a");
    expect(app.dataset.filesCollapsed).toBe("true");
    click(".toggle-files");
    expect(app.dataset.filesCollapsed).toBe("false");
    click(".session-new-task");
    expect(app.dataset.filesCollapsed).toBe("true");
    click(".session-new-draft-tools .session-quiet");
    expect(app.dataset.filesCollapsed).toBe("false");
    await vi.waitFor(() => expect(app.querySelector('[data-session-task="task-b"]')).not.toBeNull());
    await choose("task-b");
    expect(app.dataset.filesCollapsed).toBe("true");
    await choose("task-a");
    expect(app.dataset.filesCollapsed).toBe("false");
    expect(app.querySelector(".toggle-files")?.getAttribute("aria-pressed")).toBe("true");
  } finally { f.document.body.replaceChildren(); }

  const restored = client(null,"","http://localhost"+base+"?task=task-a",response,"",f.storage,base);
  try {
    const app = restored.document.querySelector<HTMLElement>("agentbot-workspace")!;
    await vi.waitFor(() => expect(app.querySelector(".session-chat-header h2")?.textContent).toBe("task-a"));
    expect(app.dataset.pane).toBe("chat");
    expect(app.dataset.filesCollapsed).toBe("false");
  } finally { restored.document.body.replaceChildren(); }
});

test.each([false, true])("reloads a new Workspace revision once with a saved task draft (%s)", async (newDraft) => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const sessionStorage = new Map<string,string>();
  let revision = WORKSPACE_REVISION, authenticated = true;
  const f = client(null,"",`http://localhost${base}?task=task-a&kind=diff&entry=src%2Fmain.ts`,async (url,init) => {
    const json = (data: unknown, version?: string): WorkspaceResponse => ({ok:true,json:async () => data,
      headers:version ? new Headers({[WORKSPACE_REVISION_HEADER]:version}) : undefined});
    if (init?.method === "HEAD") return json(undefined,revision);
    if (url.pathname === base+"/session") return json({auth:"automatic",csrf:authenticated?"test-grant":undefined},revision);
    if (url.pathname === base+"/login") { authenticated = true; return json({csrf:"new-grant"}); }
    if (url.pathname === base+"/tasks") return json({groups:[]});
    if (url.pathname === base+"/task-agents") return json({agents:[{name:"codex"}],defaultAgent:"codex"});
    if (url.pathname === base+"/task") return json({task:{id:"task-a",title:"Task",agent:"codex",
      project:{name:"project",root:"/project"},workspace},turns:[]});
    if (url.searchParams.get("api") === "diff") return json({html:"<pre>Diff</pre>"});
    return json({entries:[],total:0,page:0,totalPages:1});
  },"",undefined,base,sessionStorage);
  try {
    const {document} = f, window = document.defaultView!;
    const editor = () => document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const online = () => window.dispatchEvent(new window.Event("online"));
    await vi.waitFor(() => expect(f.history.state?.route.tab?.path).toBe("src/main.ts"));
    editor().value = "Saved text";
    editor().dispatchEvent(new window.Event("input"));
    online();
    await vi.waitFor(() => expect(f.fetcher.mock.calls.some(([,init])=>init?.method === "HEAD")).toBe(true));
    expect(f.location.reload).not.toHaveBeenCalled();
    const initialEditor = editor();
    if (newDraft) {
      document.querySelector<HTMLElement>(".session-new-task")!.click();
      editor().value = "New task text";
      editor().dispatchEvent(new window.Event("input"));
    }
    revision = revision.replace(/^./u, revision.startsWith("a") ? "b" : "a");
    authenticated = false;
    f.eventSources.at(-1)!.onerror!();
    await vi.waitFor(() => expect(f.location.reload).toHaveBeenCalledTimes(1), { timeout: 6_000 });
    if (newDraft) expect(JSON.parse(sessionStorage.get('agentbot-workspace-new-draft:'+base)!)).toMatchObject({active:expect.any(String),drafts:[{text:'New task text'}]});
    if (!newDraft) expect(editor()).toBe(initialEditor);
    expect(f.location.searchParams.get("task")).toBe("task-a");
    expect(f.location.searchParams.get("entry")).toBe("src/main.ts");
    expect(sessionStorage.get("agentbot-workspace-draft:task-a")).toBe(JSON.stringify("Saved text"));
    online();
    expect(f.location.reload).toHaveBeenCalledTimes(1);
  } finally { f.document.body.replaceChildren(); }
}, 10_000);

test("reloads when Workspace reconnects to a restarted service with the same asset revision", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const f = client(null,"",`http://localhost${base}?task=task-a&pane=chat`,async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"grant"};
    if (url.pathname === base+"/task") return {task:{id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace},turns:[]};
    return {groups:[]};
  }}),"",undefined,base);
  try {
    await vi.waitFor(() => expect(f.eventSources).toHaveLength(1));
    const stream = f.eventSources[0]!;
    await stream.emit("sync",{revision:WORKSPACE_REVISION,instance:WORKSPACE_INSTANCE});
    expect(f.location.reload).not.toHaveBeenCalled();
    await stream.emit("sync",{revision:WORKSPACE_REVISION,instance:WORKSPACE_INSTANCE.replace(/^./u,WORKSPACE_INSTANCE.startsWith("a") ? "b" : "a")});
    await vi.waitFor(() => expect(f.location.reload).toHaveBeenCalledTimes(1));
  } finally { f.document.body.replaceChildren(); }
});

test("restores cached directory pages immediately and patches live changes without replacing unaffected rows", async () => {
  const storage = new Map<string,string>(), session = new Map<string,string>();
  const list = "http://localhost/workspace/token?path=/project&view=list";
  const item = (path: string,directory = false) => ({ name:path.split('/').at(-1),path,directory });
  let moved = false;
  const respond = async (url: URL): Promise<WorkspaceResponse> => {
    const kind = url.searchParams.get("api"), entry = url.searchParams.get("entry");
    const entries = kind === "changes" || entry ? [item(moved?"src/new.txt":"src/before.txt")]
      : [item("src",true),item("stable.txt")];
    return { ok:true,json:async()=>({ entries,total:entries.length,page:0,totalPages:1,totalChanges:moved?2:1,repository:true }) };
  };
  const initial = client(null,"",list,respond,"/project",storage,undefined,session);
  try {
    await vi.waitFor(() => expect(initial.files.querySelector("[data-directory=src]")).not.toBeNull());
    const folder = initial.files.querySelector<HTMLDetailsElement>("[data-directory=src]")!;
    folder.open = true; folder.dispatchEvent(new initial.document.defaultView!.Event("toggle"));
    await vi.waitFor(() => expect(folder.querySelector('[data-file-path="src/before.txt"]')).not.toBeNull());
  } finally { initial.document.body.replaceChildren(); }
  const f = client(null,"",list,respond,"/project",storage,undefined,session);
  try {
    const root = f.files.querySelector("[data-directory=src]")!, stable = f.files.querySelector('[data-file-path="stable.txt"]');
    expect(root.querySelector('[data-file-path="src/before.txt"]')).not.toBeNull();
    expect(f.fetcher.mock.calls.filter(([url])=>url.searchParams.get("api") === "tree")).toHaveLength(0);
    await vi.waitFor(() => expect(f.fileEvents.length).toBeGreaterThan(0));
    const history = f.history.length, stream = f.fileEvents[0]!;
    moved = true; await stream.emit("ready"); await stream.emit("change",{ paths:["src/new.txt"] });
    await vi.waitFor(() => expect(f.files.querySelector('[data-file-path="src/new.txt"]')).not.toBeNull());
    expect(f.files.querySelector('[data-file-path="src/before.txt"]')).toBeNull();
    expect(f.files.querySelector('[data-file-path="stable.txt"]')).toBe(stable);
    expect(f.files.querySelector("[data-directory=src]")).toBe(root);
    expect(root.hasAttribute("open")).toBe(true);
    expect(f.history.length).toBe(history);
    expect(f.files.querySelector(".count-badge")?.textContent).toBe("2");
    const measure = vi.spyOn(root,"getBoundingClientRect");
    const tree = f.files.querySelector(".file-navigation")!;
    tree.dispatchEvent(new f.document.defaultView!.Event("scroll",{bubbles:true}));
    expect(measure).not.toHaveBeenCalled();
  } finally { f.document.body.replaceChildren(); }
});

test("mobile reads neither speculative folders nor the inactive Git tree and sends validators for live updates", async () => {
  const etag = '"directory-v1"';
  const checked = vi.fn();
  const response = async (url: URL, init?: RequestInit): Promise<WorkspaceResponse> => {
    const kind = url.searchParams.get("api");
    if (kind === "changes-summary") return { ok:true,json:async()=>({ totalChanges:2500,repository:true }) };
    if (kind === "tree" && (init?.headers as Record<string,string> | undefined)?.["if-none-match"] === etag) {
      checked(); return { ok:false,status:304,json:async()=>{ throw new Error("304 must not have a body"); } };
    }
    const entries = Array.from({length:100},(_,index)=>({ name:`dir-${index}`,path:`dir-${index}`,directory:true }));
    return { ok:true,headers:new Headers({etag}),json:async()=>({ entries,total:2500,page:0,totalPages:25 }) };
  };
  const f = client(null,"","http://localhost/workspace/token?path=/project&view=list",response,"/project",undefined,undefined,undefined,true);
  try {
    const tree = () => f.fetcher.mock.calls.filter(([url])=>url.searchParams.get("api") === "tree");
    await vi.waitFor(() => expect(f.files.querySelectorAll("details[data-directory]")).toHaveLength(100));
    const survivor = f.files.querySelector("[data-directory=dir-0]");
    await vi.waitFor(() => expect(f.fileEvents.length).toBeGreaterThan(0));
    const stream = f.fileEvents[0]!; await stream.emit("ready"); await stream.emit("change",{ reset:true });
    await vi.waitFor(() => expect(checked).toHaveBeenCalledOnce());
    expect(tree()).toHaveLength(2);
    expect(tree().every(([url])=>!url.searchParams.has("prefetch") && !url.searchParams.get("entry") && url.searchParams.get("page") === "0")).toBe(true);
    expect(f.fetcher.mock.calls.some(([url])=>url.searchParams.get("api") === "changes")).toBe(false);
    expect(f.files.querySelector("[data-directory=dir-0]")).toBe(survivor);
    expect(f.files.querySelector(".count-badge")?.textContent).toBe("2500");
  } finally { f.document.body.replaceChildren(); }
});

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
    expect(f.document.title).toBe("project · AgentBot Workspace");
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
    expect(f.document.title).toBe("Preview task · project · AgentBot Workspace");
    expect(app.querySelector(".workspace-title")?.textContent).toBe("project · Workspace");
    expect(app.dataset.pane).toBe(pane);
    const activePanel = app.querySelector("workspace-files[data-task-panel]:not([hidden])")!;
    expect(activePanel).toBe(f.files);
    expect(activePanel.querySelector('[data-file-path="changed.ts"]')).toBe(row);
    expect(app.querySelectorAll("workspace-files")).toHaveLength(1);
    expect(activePanel.getAttribute("data-view")).toBe("list");
    expect(activePanel.querySelector('[data-list="changes"]')!.getAttribute("aria-pressed")).toBe("true");
    expect(activePanel.querySelector(".count-badge")?.textContent).toBe("123");
    expect(row?.getAttribute("data-tooltip")).toBe("changed.ts");
    expect(rootReads()).toHaveLength(1);
    expect(f.history.length).toBe(historyLength);
    const url = new URL(f.document.defaultView!.location.href);
    expect(url.searchParams.get("task")).toBe("preview-task");
    expect(url.searchParams.get("list")).toBe("changes");
  } finally { f.document.body.replaceChildren(); }
});

test.each([{pane:"chat",width:412},{pane:"tasks",width:412},{pane:"files",width:412},{pane:"chat",width:820}])(
  "a progress card entry restores the browser's last $pane pane at $width pixels", async ({pane,width}) => {
  const appBase = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const storage = new Map<string,string>();
  const response = async (url: URL) => ({ok:true,json:async () => {
    if (url.pathname === appBase + "/session") return {csrf:"test-grant"};
    if (url.pathname === appBase + "/task") return {task:{id:url.searchParams.get("task"),title:"Card task",project:{name:"project",root:"/project"},workspace},turns:[]};
    return {groups:[],entries:[],total:0,totalPages:1,page:0};
  }});
  const open = (task: string, suffix = "", viewportWidth = width) => client(null,"",`${workspace}&list=changes&task=${task}${suffix}`,
    response,"/project",storage,appBase,undefined,false,undefined,viewportWidth);
  const app = (f: ReturnType<typeof open>) => f.document.querySelector<HTMLElement>("agentbot-workspace")!;
  const first = open("first");
  try {
    await vi.waitFor(() => expect(app(first).dataset.hasTask).toBe("true"));
    expect(app(first).dataset.pane).toBe("files");
    first.document.querySelector<HTMLButtonElement>(`.workspace-nav [data-pane=${pane}]`)!.click();
  } finally { first.document.body.replaceChildren(); }

  const later = open("later");
  try {
    expect(app(later).dataset.pane).toBe(pane);
    await vi.waitFor(() => expect(app(later).dataset.hasTask).toBe("true"));
    expect(app(later).dataset.pane).toBe(pane);
    expect(later.history.state?.route.listMode).toBe("changes");
  } finally { later.document.body.replaceChildren(); }

  if (pane === "chat" && width === 412) {
    const desktop = open("desktop","",1280), direct = open("direct","&pane=files&entry=changed.ts&kind=diff");
    try {
      await vi.waitFor(() => expect(app(desktop).dataset.hasTask).toBe("true"));
      await vi.waitFor(() => expect(app(direct).dataset.hasTask).toBe("true"));
      expect(app(desktop).dataset.pane).toBe("files");
      expect(app(direct).dataset.pane).toBe("files");
      expect(direct.history.state?.route.tab).toMatchObject({path:"changed.ts",kind:"diff"});
    } finally { desktop.document.body.replaceChildren(); direct.document.body.replaceChildren(); }
  }
});

test("restores the history pane before an authorized task loads, ahead of the shared pane preference", async () => {
  const appBase = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const url = workspace + "&task=card-task&list=changes";
  const history: WorkspaceHistoryState = {workspace:"http://localhost"+appBase,index:0,url,
    route:{task:"card-task",pane:"chat",listMode:"changes",view:"list",tab:null},position:{listScrollTop:0}};
  const storage = new Map([["agentbot-workspace-narrow-pane",JSON.stringify("files")]]);
  let finish!: (value: WorkspaceResponse) => void;
  const f = client(history,"",url,async (request) => {
    if (request.pathname === appBase + "/session") return {ok:true,json:async () => ({csrf:"test-grant"})};
    if (request.pathname === appBase + "/task") return new Promise(resolve => { finish = resolve; });
    return {ok:true,json:async () => ({groups:[],entries:[],total:0,totalPages:1,page:0})};
  },"/project",storage,appBase,undefined,false,undefined,412);
  try {
    const app = f.document.querySelector<HTMLElement>("agentbot-workspace")!;
    expect(app.dataset.pane).toBe("chat");
    expect(app.querySelector(".workspace-nav [aria-pressed=true]")?.getAttribute("data-pane")).toBe("chat");
    expect(app.querySelector("workspace-chat")?.textContent).toContain("正在检查工作台会话");
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(app.dataset.pane).toBe("chat");
    expect(app.querySelector("workspace-chat")?.textContent).toContain("正在打开任务");
    expect(app.querySelector("workspace-chat")?.textContent).not.toContain("从左侧选择一个任务");
    finish({ok:true,json:async () => ({task:{id:"card-task",title:"Card task",project:{name:"project",root:"/project"},workspace},turns:[]})});
    await vi.waitFor(() => expect(app.dataset.hasTask).toBe("true"));
    expect(app.dataset.pane).toBe("chat");
    expect(f.history.state?.route.listMode).toBe("changes");
  } finally { f.document.body.replaceChildren(); }
});

test("switching tasks keeps the outgoing chat still and restores the incoming chat after its layout", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const json = (data: unknown) => ({ok:true,json:async () => data});
  const conversation = (id: string, more = false) => ({
    task:{id,title:id,project:{id:"/project",name:"project",root:"/project"},workspace},
    turns:[{id:id+"-turn",prompt:"History for "+id,status:"completed",final:true,timeline:[]}],more,
  });
  let finish!: (response: WorkspaceResponse) => void;
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => {
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") {
      if (url.searchParams.get("task") === "task-b") return new Promise(resolve => { finish = resolve; });
      return json(conversation("task-a"));
    }
    return json({groups:[],entries:[],total:0,totalPages:1});
  },"/project",undefined,base);
  try {
    const {document} = f;
    const app = document.querySelector<HTMLElement & {sessions:{choose(id:string):Promise<void>;setDraft(id:string,text:string):void}}>("agentbot-workspace")!;
    await vi.waitFor(() => expect(app.querySelector("[data-turn=task-a-turn]")).not.toBeNull());
    const body = app.querySelector<HTMLElement>(".session-chat-body")!, input = app.querySelector(".session-composer textarea") as HTMLTextAreaElement;
    const older = app.querySelector<HTMLButtonElement>(".session-older")!, error = app.querySelector<HTMLElement>(".session-chat-error")!;
    const loading = app.querySelector<HTMLElement>(".session-chat-header .session-task-loading")!;
    const focus = vi.mocked(input.focus);
    expect(focus.mock.contexts.at(-1)).toBe(input);
    expect(focus).toHaveBeenLastCalledWith({preventScroll:true});
    focus.mockClear();
    const height = () => 500 - (input.value ? 100 : 0) - (error.hidden ? 0 : 28);
    const contentHeight = () => 1000 + (older.hidden ? 0 : 40);
    const writes: number[] = [];
    let scroll = 370;
    Object.defineProperties(body,{
      clientHeight:{get:height},scrollHeight:{get:contentHeight},scrollTop:{get:() => scroll,set:(value: number) => {
        scroll = Math.min(value,contentHeight()-height()); writes.push(scroll);
      }},
    });
    app.sessions.setDraft("task-b","Line one\nLine two\nLine three");
    const switching = app.sessions.choose("task-b");
    expect(loading.hidden).toBe(true);
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    await vi.waitFor(() => expect(loading.hidden).toBe(false));
    expect(error.hidden).toBe(true);
    expect(body.clientHeight).toBe(500);
    expect(body.scrollTop).toBe(370);
    expect(focus.mock.contexts.includes(input)).toBe(false);
    expect(body.querySelector("[data-turn=task-a-turn]")).not.toBeNull();
    finish(json(conversation("task-b",true)));
    await switching;
    expect(loading.hidden).toBe(true);
    expect(body.querySelector("[data-turn=task-b-turn]")).not.toBeNull();
    expect(body.scrollTop).toBe(body.scrollHeight-body.clientHeight);
    expect(writes).toEqual([640]);
    expect(focus.mock.contexts.at(-1)).toBe(input);
    expect(focus).toHaveBeenLastCalledWith({preventScroll:true});
  } finally { f.document.body.replaceChildren(); }
});

test("a pending task switch respects focus moved to search and skips archived composers", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const f = client(null,"",workspace+"&task=first&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") {
      const id = url.searchParams.get("task");
      return {task:{id,title:id,status:id === "archive" ? "closed" : "ready",project:{root:"/project"},workspace},turns:[]};
    }
    return {groups:[],entries:[],total:0,totalPages:1};
  }}),"/project",undefined,base);
  try {
    const app = f.document.querySelector<HTMLElement & {sessions:{choose(id:string):Promise<void>}}>("agentbot-workspace")!;
    await vi.waitFor(() => expect(app.querySelector(".session-chat-header h2")?.textContent).toBe("first"));
    const input = app.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const focus = vi.mocked(input.focus).mockClear();
    const switching = app.sessions.choose("second");
    Object.defineProperty(f.document,"activeElement",{value:app.querySelector(".session-task-controls input"),configurable:true});
    await switching;
    expect(input.disabled).toBe(false);
    expect(focus.mock.contexts.includes(input)).toBe(false);
    await app.sessions.choose("archive");
    expect(input.disabled).toBe(true);
    expect(focus.mock.contexts.includes(input)).toBe(false);
  } finally { f.document.body.replaceChildren(); }
});

test("opens a task without waiting for draft files and shows its cached page on a return visit", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const json = (data: unknown) => ({ok:true,json:async () => data});
  const conversation = (id: string, prompt: string) => ({
    task:{id,title:id,project:{id:"/project",name:"project",root:"/project"},workspace,status:"ready"},
    turns:[{id:id+"-turn",prompt,status:"completed",final:true,timeline:[]}],
  });
  let releaseDraft!: (value: unknown) => void, finish!: (response: WorkspaceResponse) => void, visits = 0;
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => {
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") {
      expect(url.searchParams.get("initial")).toBe("1");
      const id = url.searchParams.get("task")!;
      if (id === "task-b" && ++visits > 1) return new Promise(resolve => { finish = resolve; });
      return json(conversation(id,"Saved history for "+id));
    }
    return json({groups:[],entries:[],total:0,totalPages:1});
  },"/project",undefined,base);
  try {
    const app = f.document.querySelector<HTMLElement & {
      sessions:{choose(id:string):Promise<void>;draftFiles:{read(id:string):Promise<unknown>}}
    }>("agentbot-workspace")!;
    await vi.waitFor(() => expect(app.querySelector("[data-turn=task-a-turn]")).not.toBeNull());
    vi.spyOn(app.sessions.draftFiles,"read").mockImplementation(() => new Promise(resolve => { releaseDraft = resolve; }));
    await app.sessions.choose("task-b");
    expect(app.querySelector("[data-turn=task-b-turn]")?.textContent).toContain("Saved history for task-b");
    const input = app.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const send = app.querySelector<HTMLButtonElement>(".session-composer [type=submit]")!;
    expect(input.disabled).toBe(false);
    input.value = "Draft";
    input.dispatchEvent(new f.document.defaultView!.Event("input"));
    expect(send.disabled).toBe(true);
    releaseDraft(undefined);
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    await app.sessions.choose("task-a");
    const focus = vi.mocked(input.focus).mockClear();
    const returning = app.sessions.choose("task-b");
    expect(focus.mock.contexts.at(-1)).toBe(input);
    focus.mockClear();
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(app.querySelector("[data-turn=task-b-turn]")?.textContent).toContain("Saved history for task-b");
    expect(app.querySelector<HTMLElement>(".session-task-loading")!.hidden).toBe(true);
    expect(input.disabled).toBe(false);
    expect(send.disabled).toBe(true);
    finish(json(conversation("task-b","Refreshed history")));
    await returning;
    expect(app.querySelector("[data-turn=task-b-turn]")?.textContent).toContain("Refreshed history");
    expect(input.value).toBe("Draft");
    expect(focus.mock.contexts.includes(input)).toBe(false);
  } finally { f.document.body.replaceChildren(); }
});

test.each([
  {width:390,suffix:""}, {width:900,suffix:""}, {width:1280,suffix:""},
  {width:900,suffix:"?pane=chat#workspace="+encodeURIComponent(JSON.stringify({v:1,layout:{sidebar:351}}))},
  {width:1280,suffix:"#workspace="+encodeURIComponent(JSON.stringify({v:1,layout:{sidebar:351}}))},
])("Workspace home opens a draft without creating a task at $width pixels with $suffix", async ({width,suffix}) => {
  const base = "/workspace", home = "http://localhost"+base;
  const storage = new Map([["agentbot-workspace-narrow-pane",JSON.stringify("files")]]);
  const drafts = new Map<string,string>();
  const requests: string[] = [];
  const open = (url:string) => client(null,"",url,async (url,init) => {
    requests.push((init?.method || "GET")+" "+url.pathname);
    return {ok:true,json:async () => {
      if (url.pathname === base+"/session") return {csrf:"test-grant"};
      if (url.pathname === base+"/task-agents") return {agents:[{name:"codex"}],defaultAgent:"codex"};
      if (url.pathname === base+"/task") return {task:{id:"existing",title:"Existing task",project:{root:""}},turns:[]};
      return {groups:[]};
    }};
  },"",storage,base,drafts,false,undefined,width);
  const first = open(home+suffix);
  try {
    const app = first.document.querySelector<HTMLElement>("agentbot-workspace")!;
    expect(app.dataset.pane).toBe("chat");
    expect(app.dataset.filesCollapsed).toBe("true");
    await vi.waitFor(() => expect(app.querySelector(".session-chat-header h2")?.textContent).toBe("新建任务"));
    expect(app.querySelector<HTMLElement>(".session-chat-body")?.hidden).toBe(true);
    const input = app.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    expect(input.disabled).toBe(false);
    expect(vi.mocked(input.focus).mock.contexts.at(-1)).toBe(input);
    expect(app.querySelector(".session-draft-project")?.textContent).toBe("选择项目目录");
    input.value = "Keep this draft";
    input.dispatchEvent(new first.document.defaultView!.Event("input"));
    expect(first.history.length).toBe(1);
    expect(requests).not.toContain("POST "+base+"/tasks");
    expect(requests).not.toContain("POST "+base+"/operation");
  } finally { first.document.body.replaceChildren(); }
  const reopened = open(first.location.href);
  try {
    expect(drafts.has("agentbot-workspace-new-draft:/workspace-app")).toBe(true);
    await vi.waitFor(() => expect(reopened.document.querySelector<HTMLTextAreaElement>(".session-composer textarea")?.value).toBe("Keep this draft"));
    const input = reopened.document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    expect(vi.mocked(input.focus).mock.contexts.at(-1)).toBe(input);
  } finally { reopened.document.body.replaceChildren(); }
  const linked = open(home+"?task=existing&pane=chat");
  try {
    await vi.waitFor(() => expect(linked.document.querySelector(".session-chat-header h2")?.textContent).toBe("Existing task"));
    expect(linked.document.querySelector("workspace-chat")?.hasAttribute("data-draft")).toBe(false);
  } finally { linked.document.body.replaceChildren(); }
});

test.each(["?path=/project&scope=old&pane=chat","?path=/project&scope=old","?task=removed&pane=chat"])(
  "Workspace opens a usable draft and normalizes a taskless or stale entry %s", async suffix => {
    const base = "/custom/workspace", home = "http://localhost"+base;
    const signed = suffix.includes("scope");
    const f = client(null,"",home+suffix,async url => {
      if (url.pathname === base+"/task") return {ok:false,status:404,json:async()=>({error:"Task not found"})};
      if (url.pathname === base+"/session") return {ok:true,json:async()=>({csrf:"test-grant"})};
      if (url.pathname === base+"/task-agents") return {ok:true,json:async()=>({agents:[{name:"codex"}],defaultAgent:"codex"})};
      return {ok:true,json:async()=>({groups:[],entries:[],total:0,totalPages:1})};
    },signed ? "/project" : "",new Map([["agentbot-workspace-narrow-pane",JSON.stringify("files")]]),base,undefined,false,undefined,390);
    try {
      await vi.waitFor(() => expect(f.document.querySelector(".session-chat-header h2")?.textContent).toBe("新建任务"));
      expect(f.document.querySelector<HTMLElement>("agentbot-workspace")!.dataset.pane).toBe("chat");
      expect(f.document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!.disabled).toBe(false);
      expect(f.document.querySelector<HTMLElement>(".session-chat-body")!.hidden).toBe(true);
      if (signed) expect(f.document.querySelector<HTMLElement>(".session-draft-project")!.dataset.tooltip).toBe("/project");
      expect(f.location.pathname).toBe(base);
      expect(f.location.search).toBe("");
      expect(f.history.length).toBe(1);
    } finally { f.document.body.replaceChildren(); }
  });

test("new task welcome uses local calendar days, the next task number and actual conversation totals", async () => {
  const base = "/workspace-app", first = new Date();
  first.setDate(first.getDate()-2); first.setHours(23,59,59);
  const f = client(null,"","http://localhost"+base+"?pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/home-stats") return {firstTaskAt:first.toISOString(),taskCount:9,turnCount:1234,projectCount:3,agentCount:2};
    if (url.pathname === base+"/task-agents") return {agents:[{name:"codex"}],defaultAgent:"codex"};
    return {groups:[]};
  }}),"",undefined,base);
  try {
    const welcome = () => f.document.querySelector(".session-welcome");
    await vi.waitFor(() => expect(welcome()?.querySelector("p")?.textContent).toContain("第 3 天"));
    expect(welcome()?.querySelector("img")?.getAttribute("src")).toBe("http://localhost/assets/kaka.svg");
    expect(welcome()?.querySelector("ul")?.textContent).toContain("和2位 Agent 聊了1,234轮");
    expect(welcome()?.querySelector("ul")?.textContent).toContain("3个项目");
    expect(welcome()?.querySelector("ul")?.textContent).toContain("第10个任务");
    expect(f.fetcher.mock.calls.filter(([url]) => url.pathname.endsWith("/home-stats"))).toHaveLength(1);
    f.document.querySelector<HTMLButtonElement>(".session-new-draft-tools .session-quiet")!.click();
    expect(welcome()).toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test.each([false,true])("new task welcome stays usable without history or when stats are unavailable (offline %s)", async offline => {
  const base = "/workspace-app";
  const f = client(null,"","http://localhost"+base,async url => {
    if (url.pathname === base+"/home-stats" && offline) throw new Error("Offline");
    return {ok:true,json:async () => {
      if (url.pathname === base+"/session") return {csrf:"test-grant"};
      if (url.pathname === base+"/home-stats") return {taskCount:0,turnCount:0,projectCount:0,agentCount:0};
      if (url.pathname === base+"/task-agents") return {agents:[{name:"codex"}],defaultAgent:"codex"};
      return {groups:[]};
    }};
  },"",undefined,base);
  try {
    await vi.waitFor(() => expect(f.document.querySelector(".session-welcome p")?.textContent).toContain("AgentBot"));
    expect(f.document.querySelector(".session-welcome li")).toBeNull();
    expect(f.document.querySelector<HTMLTextAreaElement>(".session-composer textarea")?.disabled).toBe(false);
  } finally { f.document.body.replaceChildren(); }
});

test("shows only New task in the sidebar header and restores the draft after session expiry", async () => {
  const base = "/workspace-app";
  let expired = false;
  const f = client(null,"","http://localhost"+base+"?pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return expired ? {auth:"automatic"} : {csrf:"test-grant"};
    if (url.pathname === base+"/login") return {csrf:"new-grant"};
    if (url.pathname === base+"/task-agents") return {agents:[{name:"codex"}],defaultAgent:"codex"};
    return {groups:[]};
  }}),"",undefined,base);
  try {
    const title = () => f.document.querySelector(".session-chat-header h2")?.textContent;
    await vi.waitFor(() => expect(title()).toBe("新建任务"));
    const actions = () => [...f.document.querySelectorAll(".session-task-header button")].map(node => node.textContent);
    expect(actions()).toEqual(["新建任务"]);
    const editor = () => f.document.querySelector<HTMLTextAreaElement>(".session-composer textarea");
    const input = editor()!;
    input.value = "未发送的草稿";
    input.dispatchEvent(new f.document.defaultView!.Event("input",{bubbles:true}));
    expired = true;
    await f.eventSources[0]!.emit("expired");
    await vi.waitFor(() => expect(editor()?.value).toBe("未发送的草稿"));
    expect(editor()).not.toBe(input);
    expect(actions()).toEqual(["新建任务"]);
    await vi.waitFor(() => expect(title()).toBe("新建任务"));
  } finally { f.document.body.replaceChildren(); }
});

test("restoring a draft leaves the initial Workspace pane visible", async () => {
  const appBase = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const id = "draft-id", sourceTask = "card-task", text = "Saved draft";
  const storage = new Map([["agentbot-workspace-narrow-pane",JSON.stringify("files")]]);
  const drafts = new Map([["agentbot-workspace-new-draft:"+appBase,JSON.stringify({
    active:id,drafts:[{id,request:"draft-request",text,sourceTask,agent:"codex",directory:"/project"}],
  })]]);
  const f = client(null,"",workspace+"&task="+sourceTask+"&list=changes",async (url) => ({
    ok:true,json:async () => {
      if (url.pathname === appBase + "/session") return {csrf:"test-grant"};
      if (url.pathname === appBase + "/task") return {
        task:{id:sourceTask,agent:"codex",project:{name:"project",root:"/project"},workspace},turns:[],
      };
      if (url.pathname === appBase + "/task-agents") return {agents:[{name:"codex"}]};
      return {groups:[],entries:[],total:0,totalPages:1,page:0};
    },
  }),"/project",storage,appBase,drafts,false,undefined,412);
  try {
    const app = f.document.querySelector<HTMLElement>("agentbot-workspace")!;
    expect(app.dataset.pane).toBe("files");
    await vi.waitFor(() => expect(app.querySelector(".session-chat-header h2")?.textContent).toBe("新建任务"));
    expect(app.dataset.pane).toBe("files");
    app.querySelector<HTMLButtonElement>(".workspace-nav [data-pane=chat]")!.click();
    expect(app.querySelector<HTMLTextAreaElement>("workspace-chat textarea")?.value).toBe(text);
  } finally { f.document.body.replaceChildren(); }
});

test("task rows show local update dates, prompts and live statuses across loaded pages", async () => {
  const base = "/workspace-app", project = { id:"project", name:"project", root:"/project", count:3 };
  const today = new Date(), yesterday = new Date(today), older = new Date(today);
  today.setHours(3,5,0,0); yesterday.setDate(yesterday.getDate()-1); older.setDate(older.getDate()-3);
  const items = [
    { id:"running", title:"正在修改的任务", updatedAt:today.toISOString(), status:"running", promptPreview:"检查 <文件>" },
    { id:"recent", title:"昨天的任务", updatedAt:yesterday.toISOString(), status:"completed", promptPreview:"阅读说明" },
    { id:"older", title:"更早的任务", updatedAt:older.toISOString(), status:"waiting_for_approval", promptPreview:"确认操作" },
  ];
  let firstPageSize = 2;
  const f = client(null,"","http://localhost"+base,async url => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/tasks") {
      if (!url.searchParams.has("project")) return json({groups:[project]});
      const after = url.searchParams.get("after");
      return after ? json({items:items.slice(items.findIndex(item => item.id === after)+1)})
        : json({items:items.slice(0,firstPageSize),more:true});
    }
    return json({entries:[],total:0,page:0,totalPages:1});
  },"",undefined,base);
  try {
    const row = (id: string) => f.document.querySelector<HTMLElement>(`[data-session-task="${id}"]`);
    await vi.waitFor(() => expect(row("running")).not.toBeNull());
    const date = (id: string) => row(id)?.querySelector("time");
    const subtitle = (id: string) => row(id)?.querySelector(".session-task-subtitle")?.textContent;
    const subtitleIcon = (id: string) => row(id)?.querySelector(".session-task-subtitle > svg");
    expect(row("running")?.querySelector(".session-task-line > .session-task-title")?.textContent).toBe("正在修改的任务");
    expect(date("running")?.textContent).toBe("03:05");
    expect(date("running")?.getAttribute("datetime")).toBe(today.toISOString());
    expect(date("recent")?.textContent).toBe("昨天");
    expect(subtitle("running")).toBe("正在执行：检查 <文件>");
    expect(subtitle("recent")).toBe("阅读说明");
    const runningIcon = subtitleIcon("running")?.innerHTML;
    expect(runningIcon).toContain("M6 3h12M6 21h12");
    expect(subtitleIcon("running")?.getAttribute("aria-hidden")).toBe("true");
    expect(subtitleIcon("recent")).toBeNull();
    expect(row("running")?.querySelector(".session-dot")?.getAttribute("data-status")).toBe("running");

    firstPageSize = 1;
    await f.eventSources[0]!.emit("tasks");
    await vi.waitFor(() => expect(row("recent")).toBeNull());
    expect(row("older")).toBeNull();

    f.document.querySelector<HTMLElement>(".session-projects .session-task-rows .session-more")!.click();
    await vi.waitFor(() => expect(subtitle("older")).toBe("等待确认：确认操作"));
    expect(subtitleIcon("older")?.querySelector("rect")).not.toBeNull();
    expect(date("older")?.textContent).toMatch(new RegExp(`${older.getMonth()+1}月${older.getDate()}日$`));
    items[0] = { ...items[0]!, status:"completed" };
    items[2] = { ...items[2]!, status:"tool_running", promptPreview:"继续执行" };
    await f.eventSources[0]!.emit("tasks");
    await vi.waitFor(() => expect(subtitle("older")).toBe("正在执行：继续执行"));
    expect(subtitleIcon("older")?.innerHTML).toBe(runningIcon);
    expect(subtitle("running")).toBe("检查 <文件>");
    expect(subtitleIcon("running")).toBeNull();
    expect(row("running")?.querySelector(".session-dot")?.getAttribute("data-status")).toBe("completed");
  } finally { f.document.body.replaceChildren(); }
});

test("shows recent tasks in server order while preserving project order and running indicator nodes", async () => {
  const base = "/workspace-app", project = {id:"project",name:"project",root:"/project",count:2};
  const other = {id:"other",title:"Other",status:"completed"};
  const running = {id:"active",title:"Active",status:"starting",promptPreview:"First"};
  let items = [other,running];
  const f = client(null,"","http://localhost"+base,async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/tasks") return url.searchParams.has("project") ? {items} : {groups:[project],recent:items};
    return {entries:[],total:0,page:0,totalPages:1};
  }}),"",undefined,base);
  try {
    const rows = () => [...f.document.querySelectorAll<HTMLElement>('[data-session-task="active"]')];
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const dots = rows().map(row => row.querySelector(".session-dot"));
    const icons = rows().map(row => row.querySelector(".session-task-hourglass"));
    expect(icons.every(Boolean)).toBe(true);
    for (const status of ["running","tool_running"]) {
      const next = {...running,status,title:"Task "+status,promptPreview:"Prompt "+status};
      items = status === "running" ? [other,next] : [next,other];
      await f.eventSources[0]!.emit("tasks");
      await vi.waitFor(() => expect(rows().map(row => row.querySelector(".session-dot")?.getAttribute("data-status"))).toEqual([status,status]));
      rows().forEach((row,index) => {
        expect(row.querySelector(".session-dot")).toBe(dots[index]);
        expect(row.querySelector(".session-task-hourglass")).toBe(icons[index]);
        expect(row.querySelector(".session-task-title")?.textContent).toBe(next.title);
        expect(row.querySelector(".session-task-subtitle")?.textContent).toContain(next.promptPreview);
        expect(row.parentElement?.firstElementChild?.getAttribute("data-session-task")).toBe(row.closest(".session-recent-tasks") ? items[0]!.id : "other");
      });
    }
    items = [{...running,status:"completed"},other];
    await f.eventSources[0]!.emit("tasks");
    await vi.waitFor(() => expect(f.document.querySelector(".session-task-hourglass")).toBeNull());
  } finally { f.document.body.replaceChildren(); }
});

test("moves new and updated idle tasks ahead of older running tasks on live updates", async () => {
  const base="/workspace-app", project={id:"project",name:"project",root:"/project",count:4};
  let items=[{id:"a",status:"completed"},{id:"b",status:"completed"},{id:"c",status:"completed"}];
  const f=client(null,"","http://localhost"+base,async url=>({ok:true,json:async()=>{
    if(url.pathname===base+"/session")return {csrf:"test-grant"};
    if(url.pathname===base+"/tasks")return url.searchParams.has("project")?{items}:{groups:[project],recent:items};
    return {};
  }}),"",undefined,base);
  const ids=(section:string)=>[...f.document.querySelectorAll<HTMLElement>(section+" [data-session-task]")].map(row=>row.dataset.sessionTask);
  const update=async(next:typeof items,expected:string[])=>{
    items=next;await f.eventSources[0]!.emit("tasks");
    await vi.waitFor(()=>expect(ids(".session-recent-tasks")).toEqual(expected));
  };
  try{
    await vi.waitFor(()=>expect(ids(".session-recent-tasks")).toEqual(["a","b","c"]));
    const b=f.document.querySelector('.session-recent-tasks [data-session-task="b"]');
    await update([{id:"b",status:"running"},{id:"a",status:"completed"},{id:"c",status:"completed"}],["b","a","c"]);
    expect(f.document.querySelector('.session-recent-tasks [data-session-task="b"]')).toBe(b);
    await update([{id:"new",status:"ready"},{id:"b",status:"running"},{id:"c",status:"completed"},{id:"a",status:"completed"}],
      ["new","b","c","a"]);
    await update([{id:"b",status:"tool_running"},{id:"new",status:"running"},{id:"a",status:"completed"},{id:"c",status:"completed"}],
      ["b","new","a","c"]);
    await update([{id:"a",status:"completed"},{id:"new",status:"waiting_for_approval"},{id:"b",status:"completed"},{id:"c",status:"completed"}],
      ["a","new","b","c"]);
    await vi.waitFor(()=>expect(ids(".session-projects")).toEqual(["new","a","b","c"]));
  }finally{f.document.body.replaceChildren();}
});

test("keeps sidebar positions while adding and removing tasks, paginates by server order and reranks on reload", async () => {
  const base = "/workspace-app", project = {id:"project",name:"project",root:"/project",count:4};
  const storage = new Map<string,string>(), cursors: string[] = [];
  let ranked = ["a","b","c"];
  const open = () => client(null,"","http://localhost"+base,async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/tasks") {
      const items = ranked.map(id => ({id,title:id,status:"completed"}));
      if (!url.searchParams.has("project")) return {groups:[project],recent:items};
      const after = url.searchParams.get("after");
      if (!after) return {items,more:true};
      cursors.push(after);
      return {items:[{id:"tail",title:"tail",status:"ready"}],more:false};
    }
    return {};
  }}),"",storage,base);
  const ids = (document: Document, selector: string) => [...document.querySelectorAll<HTMLElement>(selector+" [data-session-task]")]
    .map(row => row.dataset.sessionTask);
  const expectBoth = (document: Document, expected: string[]) => vi.waitFor(() => {
    expect(ids(document,".session-recent-tasks")).toEqual(ranked);
    expect(ids(document,".session-projects")).toEqual(expected);
  });
  const f = open();
  try {
    await expectBoth(f.document,ranked);
    ranked = ["d","c","a"];
    await f.eventSources[0]!.emit("tasks");
    await expectBoth(f.document,["d","a","c"]);
    f.document.querySelector<HTMLButtonElement>(".session-projects .session-more")!.click();
    await vi.waitFor(() => expect(ids(f.document,".session-projects")).toEqual(["d","a","c","tail"]));
    expect(cursors).toEqual(["a"]);
  } finally { f.document.body.replaceChildren(); }
  const reloaded = open();
  try { await expectBoth(reloaded.document,ranked); }
  finally { reloaded.document.body.replaceChildren(); }
});

test("safe restart pauses a single task or requests immediate restart from the current card", async () => {
  const base = "/workspace-app";
  const task = { id:"task-a",title:"调试",running:true,turnId:"turn-a" };
  const status = { scheduleId:12,phase:"waiting_tasks",tasks:[task,{id:"b",title:"发布"}] };
  const f = client(null,"","http://localhost"+base,async url => ({ok:true,json:async () =>
    url.pathname === base+"/session" ? {csrf:"test-grant"} :
    url.pathname === base+"/safe-restart/pause" ? {status:{...status,tasks:status.tasks.slice(1),pausedCount:1}} :
    url.pathname === base+"/safe-restart/force" ? {status:null} : {groups:[]}}),"",undefined,base);
  try {
    await vi.waitFor(() => expect(f.eventSources).toHaveLength(1));
    await f.eventSources[0]!.emit("sync",{safeRestart:status});
    const bar = f.document.querySelector<HTMLElement>(".session-safe-restart")!;
    const buttons = bar.querySelectorAll<HTMLButtonElement>(".session-restart-pause");
    expect(buttons).toHaveLength(2);
    buttons[0]!.click();
    await vi.waitFor(() => expect(bar.textContent).toContain("已暂停 1 个任务"));
    expect(bar.textContent).not.toContain("调试");
    bar.querySelector<HTMLButtonElement>(".session-restart-now")!.click();
    await vi.waitFor(() => expect(bar.hidden).toBe(true));
    expect(f.fetcher.mock.calls.filter(([url]) => url.pathname.startsWith(base+"/safe-restart/"))
      .map(([url,init]) => [url.pathname,JSON.parse(String(init?.body))])).toEqual([
      [base+"/safe-restart/pause",{scheduleId:12,task:"task-a",turnId:"turn-a"}],
      [base+"/safe-restart/force",{scheduleId:12}],
    ]);
  } finally { f.document.body.replaceChildren(); }
});

test("shows safe restart blockers in the chat rail with a disclosure in the header", async () => {
  const base = "/workspace-app";
  const prompt = "检查回归结果\n\n验证安全重启倒计时";
  const f = client(null,"","http://localhost"+base,async url => ({ ok:true, json:async () =>
    url.pathname === base+"/session" ? { csrf:"test-grant" } :
      url.pathname === base+"/safe-restart-prompt" ? { prompt } : { groups:[] } }),"",undefined,base);
  try {
    const {document} = f;
    await vi.waitFor(() => expect(f.eventSources).toHaveLength(1));
    const stream = f.eventSources[0]!;
    const bar = document.querySelector<HTMLElement>(".session-safe-restart")!;
    const toggle = document.querySelector<HTMLButtonElement>(".session-safe-restart-trigger")!;
    expect(bar.hidden).toBe(true);
    expect(toggle.hidden).toBe(true);
    expect(toggle.parentElement?.matches(".session-chat-header")).toBe(true);
    expect(bar.parentElement?.matches(".session-chat-rail")).toBe(true);
    expect(toggle.getAttribute("aria-controls")).toBe(bar.id);
    const tasks = [{id:"a",title:"Workspace 优化",running:true},{id:"b",title:"<发布测试>"}];
    await stream.emit("sync",{safeRestart:{ phase:"waiting_tasks",reason:"  更新 <Workspace>  ",tasks }});
    const reason = bar.querySelector<HTMLElement>(".session-safe-restart-reason")!;
    expect(reason.textContent).toBe("更新 <Workspace>");
    expect(reason.childElementCount).toBe(0);
    expect(bar.hidden).toBe(false);
    expect(toggle.hidden).toBe(false);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(toggle.getAttribute("aria-label")).toBe("安全重启 · 等待 2 个任务");
    const value = toggle.querySelector(".session-safe-restart-value")!;
    expect(value.textContent).toBe("· 2");
    const enter = (pointerType: string) => Object.assign(new document.defaultView!.Event("pointerenter"),{pointerType});
    toggle.dispatchEvent(enter("touch"));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.dispatchEvent(enter("mouse"));
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(bar.closest(".session-chat-pane")?.hasAttribute("data-restart-open")).toBe(true);
    bar.dispatchEvent(Object.assign(new document.defaultView!.Event("keydown",{bubbles:true,cancelable:true}),{key:"Escape"}));
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    toggle.click();
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(bar.closest(".session-chat-pane")?.hasAttribute("data-restart-open")).toBe(true);
    expect(bar.querySelector(".session-safe-restart-summary")?.textContent).toBe("等待 2 个任务");
    expect([...bar.querySelectorAll(".session-safe-restart-details li")].map(task => task.textContent)).toEqual(["Workspace 优化","<发布测试>"]);
    const active = bar.querySelector<HTMLElement>("[data-restart-prompt-tooltip]")!;
    expect(active.textContent).toBe("Workspace 优化");
    await stream.emit("safe-restart",{status:{phase:"waiting_tasks",reason:"应用新配置",tasks}});
    expect(reason.textContent).toBe("应用新配置");
    expect(bar.querySelector("[data-restart-prompt-tooltip]")).toBe(active);
    expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+"/safe-restart-prompt")).toBe(false);
    active.dispatchEvent(new document.defaultView!.Event("pointerenter"));
    await vi.waitFor(() => expect(active.dataset.tooltipDetail).toBe(prompt));
    expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+"/safe-restart-prompt" && url.searchParams.get("task") === "a")).toBe(true);
    await stream.emit("safe-restart",{status:{phase:"waiting_delivery",tasks:[{id:"b",title:"<发布测试>"}]}});
    expect(reason.matches(":empty")).toBe(true);
    expect(value.textContent).toBe("· 1");
    expect(bar.textContent).toContain("1 个任务待投递回复");
    expect(bar.textContent).not.toContain("Workspace 优化");
    await stream.emit("safe-restart",{status:{phase:"countdown",tasks:[],remainingSeconds:12}});
    expect(value.textContent).toBe("· 12 秒");
    await stream.emit("safe-restart",{status:{phase:"countdown",tasks:[],remainingSeconds:3}});
    expect(value.textContent).toBe("· 3 秒");
    expect(toggle.getAttribute("aria-label")).toBe("安全重启 · 空闲确认中 3 秒");
    expect(bar.textContent).toContain("空闲确认中 3 秒");
    await stream.emit("safe-restart",{status:{phase:"waiting_tasks",reason:"再次重启",tasks:[{id:"a",title:"Workspace 优化",running:true}]}});
    expect(value.textContent).toBe("· 1");
    await stream.emit("safe-restart",{status:null});
    expect(reason.textContent).toBe("");
    expect(bar.hidden).toBe(true);
    expect(toggle.hidden).toBe(true);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  } finally { f.document.body.replaceChildren(); }
});

test("shows the current execution's settings, elapsed time and reported token usage", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = { id:"task-a", title:"Task", status:"running", model:"next-model", thinking:"low",
    project:{id:"project",name:"project",root:"/project"},workspace };
  const execution = { startedAt:Date.now()-90_000, model:"active-model", thinking:"xhigh" };
  const turn = { id:"turn-a", status:"running", timeline:[] };
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") return json({task,head:turn.id,headStatus:turn.status,execution,turns:[turn]});
    return json({groups:[]});
  },"/project",undefined,base);
  try {
    const {document} = f;
    await vi.waitFor(() => expect(document.querySelector<HTMLElement>(".session-run-status")?.hidden).toBe(false));
    const running = document.querySelector<HTMLElement>(".session-run-status")!;
    const queue = document.querySelector<HTMLElement>(".session-prompt-queue")!;
    expect(queue.hidden).toBe(true);
    expect(queue.nextElementSibling?.classList.contains("session-composer")).toBe(true);
    const model = running.querySelector<HTMLElement>(".session-run-model")!;
    const thinking = running.querySelector<HTMLElement>(".session-run-thinking")!;
    expect(model.textContent).toBe("active-model");
    expect(thinking.textContent).toBe("xhigh");
    const tokenUsage = running.querySelector<HTMLElement>(".session-run-tokens")!;
    expect(tokenUsage.hidden).toBe(true);
    const elapsed = running.querySelector("time")!;
    const seconds = () => Number(elapsed.getAttribute("datetime")?.slice(2,-1));
    const initial = seconds();
    expect(initial).toBeGreaterThanOrEqual(90);
    await vi.waitFor(() => expect(seconds()).toBeGreaterThan(initial),{timeout:2200});
    const app = document.querySelector("agentbot-workspace") as HTMLElement & { sessions: { applyTail(value: unknown): void } };
    app.sessions.applyTail({task:{...task,model:"queued-model"},turn,execution:{...execution,tokenUsage:"非缓存 1.2K tokens · 总计 10K tokens"}});
    expect(model.textContent).toBe("active-model");
    expect(tokenUsage.hidden).toBe(false);
    expect(tokenUsage.textContent).toBe("非缓存 1.2K · 总计 10K tokens");
    app.sessions.applyTail({task,turn,execution:{...execution,tokenUsage:"0 tokens"}});
    expect(tokenUsage.textContent).toBe("0 tokens");
    const next = {...turn,id:"turn-b"};
    app.sessions.applyTail({task,turn:next,parent:turn.id,execution:{startedAt:execution.startedAt}});
    expect(model.hidden).toBe(true);
    expect(thinking.hidden).toBe(true);
    expect(tokenUsage.hidden).toBe(true);
    expect(tokenUsage.textContent).toBe("");
    app.sessions.applyTail({task:{...task,status:"completed"},turn:{...next,status:"completed"}});
    expect(running.hidden).toBe(true);
  } finally { f.document.body.replaceChildren(); }
});

test("shows drafts only for unselected idle tasks in project and recent rows", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const project = {id:"project",name:"project",root:"/project",count:3};
  const idle = {id:"idle",title:"Idle task",project,workspace,status:"completed",promptPreview:"Previous prompt",queued:0,queuedPrompts:[]};
  const queued = {...idle,id:"queued",title:"Queued task",hasQueuedPrompts:true,promptPreview:"Queued task's previous prompt"};
  const attachments = {...idle,id:"attachment",title:"Attachment draft"};
  const sessionStorage = new Map([["agentbot-workspace-draft:queued", JSON.stringify("Draft waiting for the queue")]]);
  const f = client(null,"",workspace+"&task=idle",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/tasks") return url.searchParams.has("project")
      ? {items:[idle,queued,attachments]} : {groups:[project],recent:[idle]};
    if (url.pathname === base+"/task") {
      const id = url.searchParams.get("task");
      const task = [idle,queued,attachments].find(item => item.id === id) ?? idle;
      return {task:{...task,queued:task === queued ? 1 : 0},turns:[]};
    }
    return {entries:[],total:0,page:0,totalPages:1};
  }}),"/project",undefined,base,sessionStorage);
  try {
    const {document} = f, window = document.defaultView!;
    const app = document.querySelector<HTMLElement & {sessions:{
      task?: {id:string};
      applyTail(data:object):void;
      draftFiles:{read(id:string):Promise<unknown>};
    }}>("agentbot-workspace")!;
    vi.spyOn(app.sessions.draftFiles,"read").mockImplementation(async id => id === "attachment" ? {
      draft:[{id:"previous-attachment",reference:{url:"https://example.test",label:"Reference saved before reload"}}],
    } : undefined);
    const rows = (task:string) => [...document.querySelectorAll<HTMLElement>(`[data-session-task="${task}"]`)];
    const previews = (task:string) => rows(task).map(row => row.querySelector(".session-task-subtitle")?.textContent);
    const icons = (task:string) => rows(task).map(row => row.querySelector(".session-task-subtitle > svg"));
    await vi.waitFor(() => expect(app.sessions.task?.id).toBe(idle.id));
    await vi.waitFor(() => expect(previews(attachments.id)).toEqual(["草稿：Reference saved before reload"]));
    expect(previews(queued.id)).toEqual([queued.promptPreview]);
    const idleRows = rows(idle.id);
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const enter = (text:string) => { input.value = text; input.dispatchEvent(new window.Event("input")); };
    enter("  Draft text\n  in this task  ");
    expect(previews(idle.id)).toEqual([idle.promptPreview,idle.promptPreview]);
    expect(icons(idle.id)).toEqual([null,null]);
    expect(rows(idle.id)).toEqual(idleRows);
    expect(idleRows[0]?.getAttribute("aria-label")).not.toContain("草稿：");

    app.sessions.applyTail({task:{...idle,status:"running",taskNotification:true},queued:0,queuedPrompts:[]});
    expect(previews(idle.id)).toEqual([idle.promptPreview,idle.promptPreview]);
    expect(icons(idle.id)).toEqual([null,null]);
    app.sessions.applyTail({task:{...idle,status:"running",taskNotification:false},queued:0,queuedPrompts:[]});
    expect(previews(idle.id)).toEqual(["正在执行：Previous prompt","正在执行：Previous prompt"]);
    app.sessions.applyTail({task:{...idle,status:"running",promptPreview:"Active prompt"},queued:0,queuedPrompts:[]});
    expect(previews(idle.id)).toEqual(["正在执行：Active prompt","正在执行：Active prompt"]);
    app.sessions.applyTail({task:idle,queued:1,queuedPrompts:[]});
    expect(previews(idle.id)).toEqual([idle.promptPreview,idle.promptPreview]);
    app.sessions.applyTail({task:idle,queued:0,queuedPrompts:[]});
    expect(previews(idle.id)).toEqual([idle.promptPreview,idle.promptPreview]);

    rows(queued.id)[0]!.click();
    await vi.waitFor(() => expect(app.sessions.task?.id).toBe(queued.id));
    expect(previews(idle.id)).toEqual(["草稿：Draft text in this task","草稿：Draft text in this task"]);
    const attachmentIcon = icons(attachments.id)[0]?.innerHTML;
    expect(attachmentIcon).toContain("M11 21H5");
    expect(icons(idle.id).map(icon => icon?.innerHTML)).toEqual([attachmentIcon,attachmentIcon]);
    expect(rows(idle.id)).toEqual(idleRows);
    expect(idleRows[0]?.getAttribute("aria-label")).toContain("草稿：Draft text in this task");
    expect(previews(queued.id)).toEqual([queued.promptPreview]);

    rows(attachments.id)[0]!.click();
    await vi.waitFor(() => expect(app.sessions.task?.id).toBe(attachments.id));
    expect(previews(attachments.id)).toEqual([attachments.promptPreview]);
    rows(idle.id)[0]!.click();
    await vi.waitFor(() => expect(app.sessions.task?.id).toBe(idle.id));
    expect(input.value.trim()).toBe("Draft text\n  in this task");
    expect(previews(idle.id)).toEqual([idle.promptPreview,idle.promptPreview]);
    expect(icons(idle.id)).toEqual([null,null]);
    expect(previews(attachments.id)).toEqual(["草稿：Reference saved before reload"]);
  } finally { f.document.body.replaceChildren(); }
});

test("references and renames project or recent tasks without offering task pinning or losing the current draft", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const project = {id:"project",name:"project",root:"/project",count:2};
  const current = {id:"current",title:"Current task",project,workspace,status:"completed"};
  const related = {...current,id:"related",title:"Related task"};
  const rename = vi.fn((body: {task:string;title:string}) => {
    const item = body.task === related.id ? related : current;
    item.title = body.title;
    return {title:item.title};
  });
  let sent: unknown;
  const f = client(null,"",workspace+"&task=current",async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/tasks") return json(url.searchParams.has("project")
      ? {items:[{...current},{...related}]} : {groups:[project],recent:[{...current}]});
    if (url.pathname === base+"/task-title") return json(rename(JSON.parse(String(init?.body))));
    if (url.pathname === base+"/task" || url.pathname === base+"/focus") return json({task:{...current},turns:[]});
    if (url.pathname === base+"/operation") { sent = JSON.parse(String(init?.body)); return json({status:"accepted"}); }
    return json({entries:[],total:0,page:0,totalPages:1});
  },"/project",undefined,base);
  const {document} = f, window = document.defaultView!;
  try {
    const menu = document.querySelector<HTMLElement>(".workspace-reference-menu")!;
    const row = (id: string) => document.querySelector<HTMLElement>(`.session-projects [data-session-task="${id}"]`)!;
    const recentRow = () => document.querySelector<HTMLElement>('.session-recent-tasks [data-session-task="current"]')!;
    const composer = () => document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const bounds = () => ({left:5,top:5,right:110,bottom:30,width:105,height:25});
    Object.defineProperty(menu,"getBoundingClientRect",{value:bounds});
    const context = (target: HTMLElement) => {
      Object.defineProperty(target,"getBoundingClientRect",{value:bounds,configurable:true});
      target.querySelector(".session-task-title")!.dispatchEvent(new window.Event("contextmenu",{bubbles:true,cancelable:true}));
      expect(menu.hidden).toBe(false);
      expect([...menu.children].map(item => item.textContent)).toEqual(["引用该会话","添加批注","重命名","归档"]);
      return [...menu.children] as HTMLButtonElement[];
    };
    const editor = () => document.querySelector<HTMLInputElement>(".session-task-rename")!;
    const press = (input: HTMLInputElement | HTMLTextAreaElement, key: string, extra = {}) =>
      input.dispatchEvent(Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),{key,...extra}));
    await vi.waitFor(() => expect(row("related")).not.toBeNull());
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe(current.title));
    context(row("related"))[0]!.click();
    expect(document.querySelector(".session-file-label")?.textContent).toBe("Related task");
    expect(row("current").getAttribute("aria-current")).toBe("true");

    context(row("related"));
    submitMenuAnnotation(document,"Compare the findings");
    context(row("related"))[2]!.click();
    expect(editor().value).toBe("Related task");
    editor().value = "Changed";
    press(editor(),"Escape");
    expect(rename).not.toHaveBeenCalled();
    expect(editor()).toBeNull();

    expect(document.querySelector(".session-pinned-tasks")).toBeNull();
    await vi.waitFor(() => expect(recentRow()?.getAttribute("aria-current")).toBe("true"));
    context(recentRow())[2]!.click();
    const input = editor();
    input.value = "新标题";
    press(input,"Enter",{isComposing:true});
    expect(rename).not.toHaveBeenCalled();
    press(input,"Enter");
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("新标题"));
    expect(rename).toHaveBeenCalledWith({task:"current",title:"新标题"});
    expect(document.querySelector(".session-archive-error")?.textContent).toBe("");
    const app = document.querySelector("agentbot-workspace") as HTMLElement & { sessions: { applyTail(value: unknown): void } };
    app.sessions.applyTail({task:{...current,feishuGroup:{ id:"oc_task", name:"[codex] 新标题", url:"lark://applink.feishu.cn/client/chat/open?openChatId=oc_task" }}});
    expect(document.querySelector("a.session-chat-group")?.getAttribute("data-tooltip")).toBe("[codex] 新标题");
    await vi.waitFor(() => expect(row("current").querySelector(".session-task-title")?.textContent).toBe("新标题"));
    expect(document.title).toContain("新标题");
    expect(recentRow().querySelector(".session-task-title")?.textContent).toBe("新标题");
    expect(row("current").getAttribute("aria-current")).toBe("true");
    press(composer(),"Enter");
    await vi.waitFor(() => expect(sent).toMatchObject({
      task:"current",quotes:[
        {kind:"reference",source:{sessionId:"related",title:"Related task"}},
        {kind:"annotation",source:{sessionId:"related",title:"Related task"},note:"Compare the findings"},
      ],
    }));
    expect(document.querySelector(".session-quote-title")?.getAttribute("data-tooltip-detail")).toBe("会话 ID related");
  } finally { document.body.replaceChildren(); }
});

test("archives from a task context menu and keeps the selected conversation readable", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const project = {id:"project",name:"project",root:"/project",count:2};
  const target = {id:"current",title:"Current task",project,workspace,status:"completed"};
  const other = {...target,id:"other",title:"Another task"};
  const archive = vi.fn();
  const f = client(null,"",workspace+"&task=current",async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task-archive") {
      archive(JSON.parse(String(init?.body)));
      if (archive.mock.calls.length === 1) return {ok:false,status:409,json:async () => ({error:"任务仍有排队消息。"})};
      target.status = "closed";
      return json({status:"closed"});
    }
    if (url.pathname === base+"/tasks") {
      const archived = url.searchParams.has("archived");
      const items = [target,other].filter(item => (item.status === "closed") === archived).map(item => ({...item}));
      return json(url.searchParams.has("project") ? {items} : {groups:[{...project,count:items.length}],recent:archived ? [] : items});
    }
    if (url.pathname === base+"/task" || url.pathname === base+"/focus") return json({task:{...target},turns:[]});
    return json({entries:[],total:0,page:0,totalPages:1});
  },"/project",undefined,base);
  const {document} = f, Event = document.defaultView!.Event;
  const projectRow = () => document.querySelector<HTMLElement>('.session-projects [data-session-task="current"]');
  const recentRow = () => document.querySelector<HTMLElement>('.session-recent-tasks [data-session-task="current"]');
  const menu = document.querySelector<HTMLElement>(".workspace-reference-menu")!;
  const bounds = () => ({left:5,top:5,right:110,bottom:30,width:105,height:25});
  Object.defineProperty(menu,"getBoundingClientRect",{value:bounds});
  const open = (row: HTMLElement) => {
    Object.defineProperty(row,"getBoundingClientRect",{value:bounds,configurable:true});
    row.dispatchEvent(new Event("contextmenu",{bubbles:true,cancelable:true}));
    expect(menu.hidden).toBe(false);
    return [...menu.querySelectorAll<HTMLButtonElement>("button")].find(button => button.textContent === "归档");
  };
  try {
    await vi.waitFor(() => expect(projectRow()?.getAttribute("aria-current")).toBe("true"));
    open(projectRow()!)!.click();
    await vi.waitFor(() => expect(document.querySelector(".session-archive-error")?.textContent).toBe("任务仍有排队消息。"));
    expect(projectRow()).not.toBeNull();
    open(recentRow()!)!.click();
    await vi.waitFor(() => expect(projectRow()).toBeNull());
    expect(recentRow()).toBeNull();
    expect(document.querySelector('[data-session-task="other"]')).not.toBeNull();
    expect(document.querySelector<HTMLTextAreaElement>(".session-composer textarea")?.placeholder).toBe("任务已归档");
    expect(archive.mock.calls).toEqual([[{task:"current"}],[{task:"current"}]]);
    const filter = document.querySelector<HTMLSelectElement>(".session-task-controls select")!;
    for (const option of filter.options) option.selected = option.value === "archived";
    filter.dispatchEvent(new Event("change"));
    await vi.waitFor(() => expect(projectRow()).not.toBeNull());
    expect(open(projectRow()!)).toBeUndefined();
  } finally { document.body.replaceChildren(); }
});

test("searches task titles and project names when Chinese input is committed", async () => {
  const base = "/workspace-app";
  const project = {id:"project",name:"工作台项目",root:"/project",count:2};
  const tasks = [
    {id:"chinese",title:"修复搜索",project,status:"completed"},
    {id:"other",title:"Other task",project,status:"completed"},
  ];
  const f = client(null,"",undefined,async url => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/tasks") {
      const q = url.searchParams.get("q") ?? "";
      const items = tasks.filter(task => task.title.includes(q) || project.name.includes(q));
      return url.searchParams.has("project") ? json({items}) : json({groups:[{...project,count:items.length}]});
    }
    return json({entries:[],total:0,page:0,totalPages:1});
  },"/project",undefined,base);
  const {document} = f, window = document.defaultView!;
  const ids = () => [...document.querySelectorAll<HTMLElement>(".session-projects [data-session-task]")]
    .map(row => row.dataset.sessionTask);
  const queries = () => f.fetcher.mock.calls.filter(([url]) => url.pathname === base+"/tasks")
    .map(([url]) => [url.searchParams.get("q"),url.searchParams.get("project")]);
  try {
    await vi.waitFor(() => expect(ids()).toEqual(["chinese","other"]));
    const field = document.querySelector<HTMLInputElement>(".session-task-controls input")!;
    const input = (value: string, isComposing: boolean) => {
      field.value = value;
      field.dispatchEvent(Object.assign(new window.Event("input"),{isComposing}));
    };
    const compose = (value: string) => {
      field.dispatchEvent(new window.Event("compositionstart"));
      input(value,true);
    };
    const commit = (value: string) => {
      input(value,true);
      field.dispatchEvent(new window.Event("compositionend"));
    };
    f.fetcher.mockClear();
    input("x",false);
    compose("xiu fu");
    await new Promise(resolve => setTimeout(resolve,250));
    expect(queries()).toEqual([]);
    commit("修复");
    await vi.waitFor(() => expect(ids()).toEqual(["chinese"]));
    expect(queries()).toEqual([["修复",null],["修复","project"]]);

    f.fetcher.mockClear();
    compose("xiang mu");
    commit("项目");
    input("项目",false);
    await vi.waitFor(() => expect(ids()).toEqual(["chinese","other"]));
    expect(queries()).toEqual([["项目",null],["项目","project"]]);
  } finally { document.body.replaceChildren(); }
});

test("shows task update times in the collapsible recently used section without recording navigation", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const project = {id:"project",name:"project",root:"/project",count:3};
  const updatedAt = "2026-12-12T10:00:00.000Z", lastUsedAt = "2026-12-12T09:00:00.000Z";
  const tasks = ["current","used","unavailable"].map(id => ({id,title:id,project,workspace,status:"completed",updatedAt}));
  const storage = new Map<string,string>();
  const visits: string[] = [];
  const response = async (url: URL, init?: RequestInit): Promise<WorkspaceResponse> => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/tasks") {
      if (url.searchParams.has("project")) return json({items:tasks});
      const filtered = Boolean(url.searchParams.get("q") || url.searchParams.get("archived"));
      return json({groups:[project],recent:filtered ? [] : [{...tasks[1],lastUsedAt}]});
    }
    if (url.pathname === base+"/task-visit") { visits.push(JSON.parse(String(init?.body)).task); return json({}); }
    if (url.pathname === base+"/task" || url.pathname === base+"/focus") {
      const id = url.pathname.endsWith("/focus") ? JSON.parse(String(init?.body)).task : url.searchParams.get("task");
      if (id === "unavailable") return {ok:false,status:404,json:async () => ({error:"Task unavailable"})};
      return json({task:tasks.find(task => task.id === id),turns:[],version:1});
    }
    return json({entries:[],total:0,page:0,totalPages:1});
  };
  const href = workspace+"&task=current&pane=chat";
  const f = client(null,"",href,response,"/project",storage,base);
  const {document} = f, window = document.defaultView!;
  try {
    const section = () => document.querySelector<HTMLElement>(".session-recent-tasks")!;
    const toggle = () => section().querySelector<HTMLButtonElement>(".session-recent-toggle")!;
    const rows = () => section().querySelector<HTMLElement>(".session-task-rows")!;
    const row = (id: string, parent: ParentNode = document) => parent.querySelector<HTMLButtonElement>(`[data-session-task=${id}]`)!;
    const title = (value: string) => vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe(value));
    await title("current");
    await vi.waitFor(() => expect(section().hidden).toBe(false));
    expect(visits).toEqual([]);
    expect(section().previousElementSibling).toBeNull();
    expect(document.querySelector(".session-pinned-tasks")).toBeNull();
    expect(section().nextElementSibling?.matches(".session-projects")).toBe(true);
    expect(section().querySelector<HTMLButtonElement>(".session-recent-more")?.hidden).toBe(true);
    expect(row("used",section()).querySelector("time")?.getAttribute("datetime")).toBe(updatedAt);
    expect(row("used",section()).getAttribute("aria-label")).toContain("更新于");
    expect(row("used",section().nextElementSibling!).querySelector("time")?.getAttribute("datetime")).toBe(updatedAt);
    expect(toggle().getAttribute("aria-controls")).toBe(rows().id);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    toggle().click();
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(rows().hidden).toBe(true);
    toggle().click();
    row("used",section()).click();
    await title("used");
    expect(visits).toEqual([]);
    expect(row("used",section()).getAttribute("aria-current")).toBe("true");
    row("used",section()).click();
    await f.eventSources[0]!.emit("sync",{});
    await vi.waitFor(() => expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+"/focus")).toBe(true));
    expect(visits).toEqual([]);
    row("unavailable",document.querySelector(".session-projects")!).click();
    await vi.waitFor(() => {
      expect(f.fetcher.mock.calls.some(([url, init]) => url.pathname === base+"/focus" && JSON.parse(String(init?.body)).task === "unavailable")).toBe(true);
      expect(document.querySelector<HTMLElement>("agentbot-workspace")?.dataset.taskPending).toBe("false");
    });
    await title("used");
    expect(visits).toEqual([]);

    toggle().click();
    const search = document.querySelector<HTMLInputElement>(".session-task-controls input")!;
    search.value = "used";
    search.dispatchEvent(new window.Event("input"));
    await vi.waitFor(() => expect(section().hidden).toBe(true));
    search.value = "";
    search.dispatchEvent(new window.Event("input"));
    await vi.waitFor(() => expect(section().hidden).toBe(false));
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
  } finally { document.body.replaceChildren(); }

  const restored = client(null,"",href,response,"/project",storage,base);
  try {
    await vi.waitFor(() => expect(restored.document.querySelector(".session-recent-tasks:not([hidden])")).not.toBeNull());
    expect(restored.document.querySelector(".session-recent-toggle")?.getAttribute("aria-expanded")).toBe("false");
    expect(restored.document.querySelector(".session-recent-tasks .session-task-rows")?.hasAttribute("hidden")).toBe(true);
    expect(visits).toEqual([]);
  } finally { restored.document.body.replaceChildren(); }
});

test("marks a reply through the server only after it is seen in the foreground", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const reads: { task: string; turn: string }[] = [];
  let readReplyAt = 0, failRead = true;
  const latestReply = { id: "reply", completedAt: 200 };
  const project = { id: "p", name: "Project", root: "/project", count: 2 };
  const task = { id: "demo", title: "Demo", project, workspace, status: "completed", latestReply };
  const oldTask = { ...task, id: "old", latestReply: { id: "past", completedAt: 50 }, readReplyAt: 50 };
  const load = () => client(null,"",workspace+"&task=demo&pane=chat",async (url,init) => {
    if (url.pathname === base+"/task-reply/read") {
      reads.push(JSON.parse(String(init?.body)));
      if (failRead) return {ok:false,status:503,json:async () => ({error:"offline"})};
      readReplyAt = latestReply.completedAt;
      return {ok:true,json:async () => ({readReplyAt})};
    }
    return {ok:true,json:async () => {
      if (url.pathname === base+"/session") return {csrf:"test-grant"};
      const current = { ...task, readReplyAt };
      if (url.pathname === base+"/tasks") return url.searchParams.has("project") ? {items:[current,oldTask]} : {groups:[project],recent:[current,oldTask]};
      if (url.pathname === base+"/task") return {task:current,head:latestReply.id,turns:[{...latestReply,status:"completed",final:true,answer:{html:"<p>New reply</p>"},timeline:[]}]};
      return {};
    }};
  },"/project",undefined,base);
  const f = load(), {document} = f, window = document.defaultView!;
  try {
    const dots = '[data-session-task="demo"] .session-dot';
    await vi.waitFor(() => expect(document.querySelectorAll(dots)).toHaveLength(2));
    expect(document.querySelectorAll(dots+'[data-unread][data-status=completed]')).toHaveLength(2);
    expect(document.querySelector('[data-session-task="demo"]')?.getAttribute("aria-label")).toContain("有未读回复");
    expect(document.querySelector('[data-session-task="old"] .session-dot')?.hasAttribute("data-unread")).toBe(false);

    const body = document.querySelector<HTMLElement>(".session-chat-body")!;
    const answer = body.querySelector<HTMLElement>('[aria-label="Agent 回答"]')!;
    const rect = (top: number, bottom: number) => ({ top,bottom,left:0,right:300,height:bottom-top,width:300 }) as DOMRect;
    let hidden = false, focused = true, top = 400;
    Object.defineProperty(document,"hidden",{get:()=>hidden});
    Object.defineProperty(document,"hasFocus",{value:()=>focused});
    Object.defineProperty(window,"innerHeight",{value:800,configurable:true});
    Object.defineProperty(body,"clientHeight",{value:300,configurable:true});
    body.getBoundingClientRect = () => rect(50,350);
    answer.getBoundingClientRect = () => rect(top,top+80);
    const scroll = () => body.dispatchEvent(new window.Event("scroll"));
    scroll();
    expect(document.querySelectorAll(dots+'[data-unread]')).toHaveLength(2);
    hidden = true; top = 200; scroll();
    expect(document.querySelectorAll(dots+'[data-unread]')).toHaveLength(2);
    hidden = false; focused = false;
    document.dispatchEvent(new window.Event("visibilitychange"));
    expect(document.querySelectorAll(dots+'[data-unread]')).toHaveLength(2);
    expect(reads).toEqual([]);
    focused = true;
    window.dispatchEvent(new window.Event("focus"));
    expect(document.querySelectorAll(dots+'[data-unread]')).toHaveLength(0);
    await vi.waitFor(() => expect(document.querySelectorAll(dots+'[data-unread]')).toHaveLength(2));
    failRead = false;
    scroll();
    await vi.waitFor(() => expect(reads).toEqual([{task:"demo",turn:"reply"},{task:"demo",turn:"reply"}]));
    expect(document.querySelectorAll(dots+'[data-unread]')).toHaveLength(0);
    expect(document.querySelectorAll(dots+'[data-status=completed]')).toHaveLength(2);
  } finally { document.body.replaceChildren(); }

  const restored = load();
  try {
    await vi.waitFor(() => expect(restored.document.querySelector('[data-session-task="demo"] .session-dot')?.hasAttribute("data-unread")).toBe(false));
  } finally { restored.document.body.replaceChildren(); }
});

test("resizes recent tasks live, cancels an interrupted drag and restores the height after reload", async () => {
  const base = "/workspace-app", href = "http://localhost/workspace/token?path=/project&pane=tasks";
  const project = {id:"p",name:"Project",root:"/project",count:9}, storage = new Map<string,string>();
  const tasks = Array.from({length:9},(_,index) => ({id:"used-"+index,title:"Task "+index,project,status:"ready"}));
  const open = () => client(null,"",href,async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname !== base+"/tasks") return {};
    if (url.searchParams.has("project")) return {items:tasks};
    const all = url.searchParams.get("recent") === "all";
    return {groups:[project],recent:all ? tasks : tasks.slice(0,5),recentMore:!all};
  }}),"/project",storage,base);
  const f = open(), {document} = f, window = document.defaultView!;
  const key = "agentbot-workspace-recent-size:"+base;
  try {
    await vi.waitFor(() => expect(document.querySelectorAll("#workspace-recent-tasks .session-task")).toHaveLength(5));
    const divider = document.querySelector<HTMLElement>('.session-recent-tasks [role="separator"]')!;
    const rows = document.getElementById(divider.getAttribute("aria-controls")!)!;
    const projects = document.querySelector<HTMLElement>(".session-projects")!;
    const height = () => Number.parseInt(rows.style.height,10) || 280;
    Object.defineProperties(rows,{offsetHeight:{get:height},scrollHeight:{get:() => Math.max(280,height())}});
    Object.defineProperty(projects,"offsetHeight",{get:() => 600-height()});
    divider.setPointerCapture = vi.fn();
    const pointer = (type: string,clientY: number,pointerId = 7) => divider.dispatchEvent(Object.assign(
      new window.Event(type,{cancelable:true}),{button:0,pointerId,clientY}));
    pointer("pointerdown",300);
    expect(divider.setPointerCapture).toHaveBeenCalledWith(7);
    pointer("pointermove",370,8);
    expect(height()).toBe(280);
    pointer("pointermove",364);
    expect(height()).toBe(344);
    expect(storage.has(key)).toBe(false);
    pointer("pointerup",364);
    expect(divider.getAttribute("aria-valuenow")).toBe("57");
    await vi.waitFor(() => expect(rows.querySelectorAll(".session-task")).toHaveLength(9));
    pointer("pointerdown",300);
    pointer("pointermove",-500);
    expect(height()).toBe(50);
    pointer("pointercancel",-500);
    expect(height()).toBe(344);
    expect(divider.classList.contains("is-dragging")).toBe(false);
    divider.dispatchEvent(Object.assign(new window.Event("keydown",{cancelable:true}),{key:"ArrowUp"}));
    expect(height()).toBe(320);
    const toggle = document.querySelector<HTMLButtonElement>(".session-recent-toggle")!;
    toggle.click();
    expect(divider.hidden).toBe(true);
    toggle.click();
    expect(divider.hidden).toBe(false);
    expect(height()).toBe(320);
    expect(document.querySelector(".session-projects")).toBe(projects);
  } finally { document.body.replaceChildren(); }
  const restored = open();
  try {
    await vi.waitFor(() => expect(restored.document.querySelectorAll("#workspace-recent-tasks .session-task")).toHaveLength(9));
    expect(restored.document.getElementById("workspace-recent-tasks")?.style.height).toBe("320px");
  } finally { restored.document.body.replaceChildren(); }
});

test("reveals more recently used tasks inside the collapsible list", async () => {
  const base = "/workspace-app", href = "http://localhost/workspace/token?path=/project&pane=tasks";
  const project = {id:"p",name:"Project",root:"/project",count:7};
  const tasks = Array.from({length:7},(_,index) => ({id:"used-"+index,title:"Task "+index,project,status:"ready"}));
  const f = client(null,"",href,async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/tasks") {
      if (url.searchParams.has("project")) return {items:tasks.slice(0,5),more:true};
      const all = url.searchParams.get("recent") === "all";
      return {groups:[project],recent:all ? tasks : tasks.slice(0,5),recentMore:!all};
    }
    return {};
  }}),"/project",undefined,base);
  const {document} = f;
  try {
    const section = () => document.querySelector(".session-recent-tasks")!;
    const ids = () => [...section().querySelectorAll<HTMLElement>("[data-session-task]")].map(row => row.dataset.sessionTask);
    await vi.waitFor(() => expect(ids()).toEqual(tasks.slice(0,5).map(task => task.id)));
    const rows = section().querySelector<HTMLElement>(".session-task-rows")!;
    const toggle = section().querySelector<HTMLButtonElement>(".session-recent-toggle")!;
    const more = section().querySelector<HTMLButtonElement>(".session-recent-more")!;
    expect(more.textContent).toBe("查看更多");
    expect(rows.lastElementChild).toBe(more);
    await vi.waitFor(() => expect(document.querySelector(".session-projects .session-task-rows > .session-more")?.textContent).toBe("更多任务"));
    expect(more.classList.contains("session-more")).toBe(true);
    expect(more.hidden).toBe(false);
    toggle.click();
    expect(more.hidden).toBe(true);
    toggle.click();
    more.click();
    await vi.waitFor(() => expect(ids()).toEqual(tasks.map(task => task.id)));
    expect(more.hidden).toBe(true);
    expect(section().nextElementSibling?.querySelectorAll("[data-session-task]")).toHaveLength(5);
    toggle.click();
    expect(rows.hidden).toBe(true);
    toggle.click();
    expect(rows.hidden).toBe(false);
    expect(ids()).toHaveLength(7);
    await f.eventSources[0]!.emit("tasks",{});
    await vi.waitFor(() => expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("recent") === "all")).toHaveLength(2));
    expect(ids()).toHaveLength(7);
  } finally { document.body.replaceChildren(); }
});

test("browser tab title follows task navigation, prompts and live renaming until session expiry", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const project = { id: "project", name: "project", root: "/project", count: 2 };
  const first = { id: "first", title: "第一项任务", promptPreview: "先检查项目", project, workspace, metrics: { storageSize: "3 MB" } };
  const group = { id: "oc_example", url: "lark://applink.feishu.cn/client/chat/open?openChatId=oc_example" };
  const second = { id: "second", title: "Second task", promptPreview: null, project, workspace, agent: "codex",
    provider:"openai", model:"test-model", status:"running", metrics:{turnCount:52}, feishuGroup: group };
  let signedIn = true;
  const f = client(null, "", "http://localhost"+base, async (url, init) => ({ ok: true, json: async () => {
    if (url.pathname === base+"/session") return signedIn ? { csrf: "test-grant" } : { available: true };
    if (url.pathname === base+"/tasks") return url.searchParams.has("project") ? { items: [first, second] } : { groups: [project] };
    if (url.pathname === base+"/task-feishu-group") return { group: { ...group, name: "开发项目群" } };
    if (url.pathname === base+"/task" || url.pathname === base+"/focus") {
      const id = url.searchParams.get("task") ?? JSON.parse(String(init?.body)).task;
      const task = id === first.id ? first : second;
      return { task: url.pathname === base+"/focus" ? { ...task, provider: "connected" } : task, turns: [], version: 1 };
    }
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  } }), "", undefined, base);
  try {
    const { document, history } = f;
    const click = (selector: string) => document.querySelector<HTMLElement>(selector)!.click();
    const title = (expected: string) => vi.waitFor(() => expect(document.title).toBe(expected));
    expect(document.title).toBe("AgentBot Workspace");
    await vi.waitFor(() => expect(document.querySelector("[data-session-task=first]")).not.toBeNull());
    const firstTitle = "第一项任务 · 先检查项目 · project · AgentBot Workspace";
    const secondTitle = "Second task · project · AgentBot Workspace";
    const groupLink = () => document.querySelector<HTMLAnchorElement>("a.session-chat-group")!;
    const storage = () => document.querySelector<HTMLElement>(".session-chat-meta > .session-token-usage + .session-storage-size")!;
    expect(storage().hidden).toBe(true);
    click("[data-session-task=first]"); await title(firstTitle);
    expect(groupLink().hidden).toBe(true);
    expect(storage().hidden).toBe(false);
    expect(storage().textContent).toBe("磁盘 3 MB");
    click("[data-session-task=second]"); await title(secondTitle);
    expect(storage().hidden).toBe(true);
    await vi.waitFor(() => expect(groupLink().dataset.tooltip).toBe("开发项目群"));
    expect(groupLink().textContent).toBe("");
    expect(groupLink().href).toBe(group.url);
    expect(groupLink().getAttribute("target")).toBe("_self");
    const headerItems = () => [...document.querySelectorAll('.session-chat-header .session-chat-meta > span:not([hidden])')].map(node=>node.textContent);
    expect(headerItems()).toEqual(["执行中","codex","52 轮"]);
    history.back(); await title(firstTitle);
    history.back(); await title("AgentBot Workspace");
    expect(document.querySelector("agentbot-workspace")?.getAttribute("data-pane")).toBe("chat");
    expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("新建任务");
    history.forward(); await title(firstTitle);
    history.forward(); await title(secondTitle);
    await f.eventSources[0]!.emit("sync");
    await vi.waitFor(() => expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+"/focus")).toBe(true));
    const focus = f.fetcher.mock.calls.find(([url]) => url.pathname === base+"/focus")!;
    const { generation } = JSON.parse(String(focus[1]?.body));
    await f.eventSources[0]!.emit("tail", { taskId: second.id, generation, value: { task: { ...second, title: "改名 <测试>", promptPreview: "新轮次",
      metrics: {turnCount:53,totalTokens:1_250_000,storageSize:"12 MB"} }, queued: 0 } }, 2);
    await title("改名 <测试> · 新轮次 · project · AgentBot Workspace");
    expect(headerItems()).toEqual(["执行中","codex","53 轮","1.3M tokens","磁盘 12 MB"]);
    expect(storage().hidden).toBe(false);
    expect(storage().textContent).toBe("磁盘 12 MB");
    await f.eventSources[0]!.emit("tail", { taskId: second.id, generation, value: { task: { ...second, title: null, promptPreview: null, feishuGroup: null }, queued: 0 } }, 3);
    await title("project · AgentBot Workspace");
    expect(groupLink().hidden).toBe(true);
    expect(storage().hidden).toBe(true);
    expect(document.querySelector(".workspace-title")?.textContent).toBe("project · Workspace");
    signedIn = false;
    await f.eventSources[0]!.emit("expired");
    await title("AgentBot Workspace");
  } finally { f.document.body.replaceChildren(); }
});

test.each([[null, "AgentBot Workspace"], ["没有项目的 Prompt", "没有项目的 Prompt · AgentBot Workspace"]])(
  "browser tab omits absent task and project names with prompt %s", async (promptPreview, expected) => {
    const base = "/workspace-app";
    const f = client(null, "", "http://localhost" + base + "?task=projectless", async (url) => ({ ok: true, json: async () => {
      if (url.pathname === base + "/session") return { csrf: "test-grant" };
      if (url.pathname === base + "/task") return { task: { id: "projectless", title: null, promptPreview, project: { id: "", name: "无项目" } }, turns: [] };
      return { groups: [] };
    } }), "", undefined, base);
    try {
      await vi.waitFor(() => expect(f.document.querySelector("agentbot-workspace")?.getAttribute("data-has-task")).toBe("true"));
      expect(f.document.title).toBe(expected);
      expect(f.document.querySelector(".session-chat-header h2")?.textContent).toBe("未命名任务");
    } finally { f.document.body.replaceChildren(); }
  });

test("fills an anchored timeline in order and retries a failed forward page without skipping turns", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const project = { id: "project", name: "project", root: "/project" };
  const task = { id: "chat-task", title: "Chat task", project, workspace };
  const turn = (id: string) => ({ id, prompt: id, status: "completed", timeline: [] });
  const requests: { after: string; finish: (response: WorkspaceResponse) => void }[] = [];
  const snapshot = (ids: string[]) => ({ ok: true, json: async () => ({ task, head: "t5", turns: ids.map(turn) }) });
  const url = "http://localhost"+base+"?task=chat-task&chat="+encodeURIComponent(JSON.stringify({ turn: "t1", offset: 20 }));
  const f = client(null, "", url, async (url) => {
    if (url.pathname === base+"/session") return { ok: true, json: async () => ({ csrf: "test-grant" }) };
    if (url.pathname === base+"/tasks") return { ok: true, json: async () => ({ groups: [] }) };
    if (url.pathname === base+"/task") {
      const after = url.searchParams.get("after");
      if (after) return new Promise(finish => requests.push({ after, finish }));
      expect(url.searchParams.get("anchor")).toBe("t1");
      return snapshot(["t0", "t1"]);
    }
    return { ok: true, json: async () => ({ entries: [], total: 0, page: 0, totalPages: 1 }) };
  }, "", undefined, base);
  try {
    const { document } = f;
    const loaded = () => [...document.querySelectorAll<HTMLElement>(".session-timeline [data-turn]")].map(node => node.dataset.turn);
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    const originalAnchor = document.querySelector("[data-turn=t1]");
    expect(loaded()).toEqual(["t0", "t1"]);
    expect(requests[0]!.after).toBe("t1");
    requests[0]!.finish(snapshot(["t2", "t3"]));
    await vi.waitFor(() => expect(requests).toHaveLength(2));
    expect(requests[1]!.after).toBe("t3");
    expect(loaded()).toEqual(["t0", "t1", "t2", "t3"]);
    requests[1]!.finish({ ok: false, status: 503, json: async () => ({ error: "测试超时" }) });
    await vi.waitFor(() => expect(document.querySelector(".session-chat-error")?.textContent).toContain("测试超时"));
    expect(requests).toHaveLength(2);
    document.querySelector<HTMLElement>(".session-chat-error button")!.click();
    expect(requests[2]!.after).toBe("t3");
    requests[2]!.finish(snapshot(["t4", "t5"]));
    await vi.waitFor(() => expect(loaded()).toEqual(["t0", "t1", "t2", "t3", "t4", "t5"]));
    expect(document.querySelector("[data-turn=t1]")).toBe(originalAnchor);
    expect(document.querySelector<HTMLElement>(".session-chat-error")?.hidden).toBe(true);
    expect(document.querySelector(".session-history-gap")).toBeNull();
    expect(requests).toHaveLength(3);
  } finally { f.document.body.replaceChildren(); }
});

test("opens video attachments on demand without changing ordinary file downloads", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = { id: "task-a", title: "Video", status: "ready", project: { id: "project", name: "project", root: "/project" }, workspace };
  const url = base + "/attachment?task=task-a&index=0";
  const { document } = client(null, "", workspace + "&task=task-a&pane=chat", async input => {
    const json = (data: unknown) => ({ ok: true, json: async () => data });
    if (input.pathname === base + "/session") return json({ csrf: "test-grant" });
    if (input.pathname === base + "/task") return json({ task, turns: [
      { id: "t1", status: "completed", timeline: [], prompt: "watch", promptFiles: [
        { name: "demo.M4V", url }, { name: "notes.pdf", url: url + "1" },
      ] },
    ] });
    return json({ groups: [] });
  }, "/project", undefined, base);
  try {
    await vi.waitFor(() => expect(document.querySelector(".session-file-preview-link")?.textContent).toBe("demo.M4V"));
    expect(document.querySelector(".session-message-files a")?.getAttribute("href")).toBe(url + "1");
    expect(document.querySelector(".session-file-dialog")).toBeNull();
    document.querySelector<HTMLButtonElement>(".session-file-preview-link")!.click();
    const dialog = document.querySelector<HTMLDialogElement>(".session-file-dialog")!;
    expect(dialog.open).toBe(true);
    const video = dialog.querySelector("video")!;
    expect(video.src).toBe("http://localhost" + url + "&preview=1");
    expect(dialog.querySelector("a")?.getAttribute("href")).toBe(url);
    const pause = vi.fn(), load = vi.fn();
    Object.assign(video, { pause, load });
    video.dispatchEvent(new document.defaultView!.Event("error"));
    expect(dialog.querySelector(".file-unavailable")?.textContent).toContain("视频无法播放");
    expect(dialog.querySelector(".file-unavailable a[download]")?.getAttribute("href")).toBe(url);
    dialog.querySelector("button")!.click();
    expect(dialog.open).toBe(false);
    dialog.dispatchEvent(new document.defaultView!.Event("close"));
    expect(pause).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledOnce();
    expect(dialog.isConnected).toBe(false);
  } finally { document.body.replaceChildren(); }
});

test("shares the 50 MiB composer budget between images and files", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  const {document} = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[]};
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("Task"));
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const file = (name: string, size: number) => Object.defineProperty(new File([],name),"size",{value:size});
    const limit = 50 * 1024 * 1024;
    const files = [file("oversized.bin",limit+1),file("allowed.bin",limit),file("extra.png",1)];
    input.dispatchEvent(Object.assign(new document.defaultView!.Event("paste",{bubbles:true,cancelable:true}),{clipboardData:{files}}));
    expect(document.querySelectorAll(".session-image-tile")).toHaveLength(1);
    expect(document.querySelector(".session-file-label")?.textContent).toBe("allowed.bin");
    expect(document.body.textContent).toContain("图片和文件合计不超过 50 MiB");
  } finally { document.body.replaceChildren(); }
});

test("pastes images and ordinary clipboard files into the draft and sends them as attachments", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",status:"ready",project:{id:"project",name:"project",root:"/project"},workspace};
  let payload: unknown;
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") return json({task,turns:[]});
    if (url.pathname === base+"/operation" && init?.body) { payload = JSON.parse(String(init.body)); return json({status:"accepted"}); }
    return json({groups:[]});
  },"/project",undefined,base);
  try {
    const {document} = f, Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("Task"));
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const attach = document.querySelector<HTMLButtonElement>(".session-attach")!;
    const paste = (to: HTMLElement, clipboardData: object) => {
      const event = Object.assign(new Event("paste",{bubbles:true,cancelable:true}),{clipboardData});
      to.dispatchEvent(event); return event.defaultPrevented;
    };
    const png = "iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4AQAAAADkzUKKAAAACXBIWXMAABYlAAAWJQFJUiTwAAAAGklEQVR4nO3BMQEAAADCoPVPbQsvoAAAAOBnDogAARwZszIAAAAASUVORK5CYII=";
    const picture = Object.assign(new File([Buffer.from(png,"base64")],"clipboard.PNG"),{ data:png });
    const file = Object.assign(new File(["file"],"notes.md",{type:"text/markdown"}),{ data:"ZmlsZQ==" });
    expect(paste(input,{ files:[], getData:() => "plain text" })).toBe(false);
    expect(paste(input,{ files:[picture], getData:() => "Clipboard filename" })).toBe(true);
    expect(paste(attach,{ items:[{kind:"file",getAsFile:() => null},{kind:"file",getAsFile:() => file}] })).toBe(true);
    const image = document.querySelector<HTMLButtonElement>(".session-image-open")!;
    expect(image.getAttribute("aria-label")).toBe("预览 clipboard.PNG");
    expect(document.querySelector(".session-file-label")?.textContent).toBe("notes.md");
    expect(document.querySelectorAll(".session-image-tile")).toHaveLength(2);
    const window = document.defaultView!;
    Object.defineProperty(window,"innerWidth",{ value:390, configurable:true });
    const dialog = document.querySelector<HTMLDialogElement>(".session-image-dialog")!;
    image.dispatchEvent(new Event("pointerdown"));
    image.dispatchEvent(Object.assign(new Event("click"),{detail:1}));
    expect(image.focus).toHaveBeenCalledWith({preventScroll:true});
    expect(dialog.open).toBe(false);
    image.dispatchEvent(Object.assign(new Event("click"),{detail:0}));
    expect(dialog.open).toBe(true);
    const focus = vi.mocked(input.focus).mockClear();
    dialog.querySelector<HTMLButtonElement>(".session-image-dismiss")!.click();
    expect(dialog.open).toBe(false);
    expect(focus.mock.contexts.at(-1)).toBe(input);
    expect(focus).toHaveBeenLastCalledWith({preventScroll:true});
    expect(payload).toBeUndefined();
    input.closest("form")!.dispatchEvent(new Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(payload).toMatchObject({
      text:"", images:[png], files:[{name:"notes.md",data:"ZmlsZQ=="}],
    }));
    await vi.waitFor(() => expect(document.querySelector(".session-outbox img")?.getAttribute("width")).toBe("160"));
    expect(document.querySelector(".session-outbox img")?.getAttribute("height")).toBe("80");
  } finally { f.document.body.replaceChildren(); }
});

test("copies a fully selected Workspace draft with its files and references to another task", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  let payload: unknown;
  const {document} = client(null,"",workspace+"&task=task-a&pane=chat", async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") {
      const id = url.searchParams.get("task");
      return json({task:{id,title:id,status:"ready",project:{id:"project",name:"project",root:"/project"},workspace},turns:[]});
    }
    if (url.pathname === base+"/operation" && init?.body) { payload = JSON.parse(String(init.body)); return json({status:"accepted"}); }
    return json({groups:[]});
  },"/project",undefined,base);
  try {
    const Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("task-a"));
    const app = document.querySelector<HTMLElement & {sessions: {
      choose(id:string):Promise<void>; addReference(item:object,task:string):string|undefined;
    }}>("agentbot-workspace")!;
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!, form = input.closest("form")!;
    input.select = () => { input.selectionStart = 0; input.selectionEnd = input.value.length; };
    const edit = (text: string) => { input.value = text; input.dispatchEvent(new Event("input")); };
    const dispatch = (type:string,props:object) => {
      const event = Object.assign(new Event(type,{bubbles:true,cancelable:true}),props);
      input.dispatchEvent(event); return event.defaultPrevented;
    };
    const data = new Map<string,string>();
    const clipboard = {getData:(kind:string) => data.get(kind) ?? "", setData:(kind:string,value:string) => data.set(kind,value)};
    const copy = () => dispatch("copy",{clipboardData:clipboard});
    const selectAll = () => dispatch("keydown",{key:"a",ctrlKey:true});
    const sourceText = "保留换行\n  and spacing";
    edit(sourceText);
    expect(selectAll()).toBe(false);
    expect(dispatch("paste",{clipboardData:{files:[new File(["notes"],"notes.md")]}})).toBe(true);
    const reference = {path:"/project/src/example.ts",line:"7",quote:"return value;"};
    expect(app.sessions.addReference(reference,"task-a")).toBeUndefined();

    expect(selectAll()).toBe(true);
    expect(form.hasAttribute("data-attachments-selected")).toBe(true);
    input.selectionEnd = 2;
    input.dispatchEvent(new Event("selectionchange"));
    expect(form.hasAttribute("data-attachments-selected")).toBe(false);
    expect(copy()).toBe(false);
    expect(selectAll()).toBe(true);
    expect(copy()).toBe(true);
    expect(data.get("text/plain")).toBe(sourceText);

    await app.sessions.choose("task-b");
    expect(form.hasAttribute("data-attachments-selected")).toBe(false);
    expect(dispatch("paste",{clipboardData:clipboard})).toBe(false);
    edit(clipboard.getData("text/plain")); // The browser applies the default text paste.
    await vi.waitFor(() => expect(document.querySelectorAll(".session-file-tile")).toHaveLength(2));
    expect(document.querySelector(".session-file-label[aria-label^='引用']")?.textContent).toBe("example.ts:7");
    form.dispatchEvent(new Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(payload).toMatchObject({text:sourceText,files:[{name:"notes.md",data:"bm90ZXM="}],
      quotes:[{kind:"reference",source:{path:reference.path,line:reference.line},quote:reference.quote}]}));

    await app.sessions.choose("task-a");
    expect(input.value).toBe(sourceText);
    expect(document.querySelectorAll(".session-file-tile")).toHaveLength(2);
    edit("");
    expect(selectAll()).toBe(true);
    expect(copy()).toBe(true);
    expect(data.get("text/plain")).toBe("");
  } finally { document.body.replaceChildren(); }
});

test("edits a draft annotation in place and sends the updated note with its original source", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = { id:"task-a", title:"Task", status:"ready", project:{ id:"project", name:"project", root:"/project" }, workspace };
  let payload: {text:string; quotes:unknown[]} | undefined;
  const {document} = client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") return json({task,turns:[]});
    if (url.pathname === base+"/operation" && init?.body) { payload = JSON.parse(String(init.body)); return json({status:"accepted"}); }
    return json({groups:[]});
  },"/project",undefined,base);
  try {
    const Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("Task"));
    const app = document.querySelector<HTMLElement & { sessions: {
      addAnnotation(item:object,task:string):string|undefined;
      editAnnotation(id:string,note:string,task:string):string|undefined;
      removeAnnotation(id:string,task:string):string|undefined;
    } }>("agentbot-workspace")!;
    const note = "请解释这里的返回值。";
    expect(app.sessions.addAnnotation({path:"/project/src/example.ts",line:"7–8",wholeLines:true,
      quote:"return value;\n  // next line",note,anchor:{kind:"file",start:0,text:"return value;\n  // next line"}},task.id)).toBeUndefined();
    expect(app.sessions.addAnnotation({label:"聊天 · Agent 回答",turn:"turn-1",quote:"另一种写法",note:"请给出示例。"},task.id)).toBeUndefined();
    const labels = [...document.querySelectorAll<HTMLElement & {tooltipDetail():string}>(".session-annotation-label")];
    expect(labels.map(label => label.textContent)).toEqual(["example.ts:7–8","聊天 · Agent 回答"]);
    expect(labels[0]?.querySelector("svg.workspace-icon[aria-hidden=true]")).not.toBeNull();
    expect(labels[0]?.getAttribute("aria-label")).toBe("批注 · example.ts:7–8");
    expect(labels[0]?.tooltipDetail()).toBe("/project/src/example.ts · 第 7–8 行\n批注 · "+note);
    expect(labels[1]?.tooltipDetail()).toBe("原文 · 另一种写法\n批注 · 请给出示例。");
    const id = labels[0]!.closest<HTMLElement>("[data-image]")!.dataset.image!;
    const revised = "请给出这个返回值的示例。";
    expect(app.sessions.editAnnotation(id,revised,task.id)).toBeUndefined();
    expect(app.sessions.editAnnotation(id,"字".repeat(20_000),task.id)).toBe("文字附件合计不能超过 20,000 字符。");
    expect(app.sessions.editAnnotation(id,"  ",task.id)).toBe("批注内容无效。");
    expect([...document.querySelectorAll(".session-annotation-label")]).toEqual(labels);
    expect(labels[0]?.tooltipDetail()).toBe("/project/src/example.ts · 第 7–8 行\n批注 · "+revised);
    expect(app.sessions.addAnnotation({path:"/project/removed.ts",line:"2",quote:"const value = 1;",note},task.id)).toBeUndefined();
    const cancelledId = document.querySelector<HTMLElement>(".session-draft-images [data-image]:last-child")!.dataset.image!;
    expect(app.sessions.removeAnnotation(cancelledId,task.id)).toBeUndefined();
    expect(document.querySelector(`[data-image="${cancelledId}"]`)).toBeNull();
    expect([...document.querySelectorAll(".session-annotation-label")]).toEqual(labels);
    expect(payload).toBeUndefined();
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    expect(input.value || "").toBe("");
    input.closest("form")!.dispatchEvent(new Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(payload?.text).toBe(""));
    expect(payload).not.toHaveProperty("files");
    expect(payload!.quotes).toEqual([
      {kind:"annotation",source:{path:"/project/src/example.ts",line:"7–8",wholeLines:true},quote:"return value;\n  // next line",note:revised},
      {kind:"annotation",source:{label:"聊天 · Agent 回答",turn:"turn-1"},quote:"另一种写法",note:"请给出示例。"},
    ]);
    const blocks = document.querySelectorAll(".session-outbox blockquote.session-prompt-quote");
    const block = blocks[0]!;
    expect(block.previousElementSibling?.matches(".session-message-text")).toBe(true);
    expect(block.previousElementSibling?.textContent).toBe("请阅读所附批注，并处理其中提出的要求。");
    expect([...blocks].map(quote => quote.querySelector(".session-quote-title")?.textContent)).toEqual(["example.ts:7–8","聊天 · Agent 回答"]);
    expect(blocks[1]?.querySelector(".session-quote-text")?.textContent).toBe("另一种写法");
    expect(block.querySelector(".session-quote-note")?.textContent).toBe(revised);
    expect(block.textContent).not.toContain("/project/src/example.ts");
    expect(block.querySelector(".session-quote-title")?.getAttribute("data-tooltip-detail")).toBe("/project/src/example.ts · 第 7–8 行");
  } finally { document.body.replaceChildren(); }
});

test.each(["sent", "draft"])("opens %s quote sources at source lines, deleted Diff lines and chat excerpts", async location => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const external = {id:"c".repeat(32),name:"external",path:"/external"};
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace,directories:[external]};
  const quotes = [
    {source:{path:"/project/example.ts",line:"7–9"},quote:"Example",note:"Explain this"},
    {source:{path:"/external/current.ts",originalPath:"/external/previous.ts",originalLine:"53–54"},quote:"Deleted",note:"Why remove this?"},
    {source:{path:"/external/deleted.ts",originalLine:"12–13"},quote:"Changed",note:"Check old line"},
    {source:{path:"notes.md",line:"4"},quote:"Markdown",note:"Update this"},
    {source:{label:"聊天 · Agent 回答",turn:"earlier"},quote:"Relevant excerpt",note:"Revisit this"},
  ].map(item => ({kind:"annotation",...item}));
  const earlier = {id:"earlier",status:"completed",answer:{html:"<p>Intro</p><p>Relevant excerpt</p>"},timeline:[]};
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => ({ok:true,json:async () => {
    const api = url.searchParams.get("api"), path = url.searchParams.get("entry");
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:location === "draft" ? [earlier] : [earlier,{id:"prompt",status:"completed",prompt:"Work on these",promptQuotes:quotes,timeline:[]}]};
    if (url.pathname === base+"/directory" && init?.method === "POST") {
      expect(JSON.parse(String(init.body))).toMatchObject({address:"/project/example.ts"});
      return {id:"a".repeat(32),name:"project",path:"/project",entry:"example.ts"};
    }
    if (api === "file") return {html:path === "notes.md" ? '<div class="markdown-body"><p data-source-start="3" data-source-end="5">Markdown</p></div>'
      : '<pre class="code"><code><span id="L7" class="line">Example</span></code></pre>'};
    if (api === "diff") {
      expect(url.searchParams.get("directory")).toBe(external.id);
      if (path === "current.ts") {
        expect(url.searchParams.get("original")).toBe("previous.ts");
        return {html:'<pre class="code git-diff"><code><span id="D53" class="line diff-deletion" data-old-line="53">Deleted</span></code></pre>'};
      }
      return {html:'<pre class="code git-diff"><code><span id="L10" class="line diff-context" data-old-line="12">Changed</span></code></pre>'};
    }
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    const {document,history} = f;
    const app = document.querySelector<HTMLElement & {sessions:{
      annotationTask(): string | undefined;
      addAnnotation(source: object, task: string): string | undefined;
      addReference(source: object, task: string): string | undefined;
    }}>("agentbot-workspace")!;
    if (location === "draft") {
      await vi.waitFor(() => expect(app.sessions.annotationTask()).toBe(task.id));
      for (const [index,{source,quote,note}] of quotes.entries()) {
        const error = index === 0 || index === 4 ? app.sessions.addReference({...source,quote},task.id)
          : app.sessions.addAnnotation({...source,quote,note},task.id);
        expect(error).toBeUndefined();
      }
      document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!.value = "Draft stays here";
    }
    const buttons = () => [...document.querySelectorAll<HTMLButtonElement>(location === "draft" ? ".session-draft-images .session-file-label" : ".session-quote-jump")];
    await vi.waitFor(() => expect(buttons()).toHaveLength(5));
    for (const [index,path,hash,anchor] of [
      [0,"example.ts","#L7","#L7"], [1,"current.ts","#D53","#D53"], [2,"deleted.ts","#D12","#L10"],
      [3,"notes.md","#L4","[data-source-start='3']"],
    ] as const) {
      buttons()[index]!.click();
      await vi.waitFor(() => expect(history.state?.route.tab).toMatchObject({path,hash}));
      await vi.waitFor(() => expect(document.querySelector(`.content-body ${anchor}.workspace-anchor`)).not.toBeNull());
    }
    const body = document.querySelector<HTMLElement>(".session-chat-body")!;
    const part = document.querySelector<HTMLElement>("[data-turn=earlier] .markdown-body p:last-child")!;
    Object.defineProperties(body,{clientHeight:{value:300},scrollHeight:{value:1800},scrollTop:{value:900,writable:true}});
    body.getBoundingClientRect = () => ({top:100}) as DOMRect;
    part.getBoundingClientRect = () => ({top:500-body.scrollTop,height:28}) as DOMRect;
    buttons()[4]!.click();
    expect(body.scrollTop).toBe(400);
    if (location === "draft") {
      expect(buttons()).toHaveLength(5);
      expect(document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!.value).toBe("Draft stays here");
      document.querySelector<HTMLButtonElement>(".session-draft-images .session-image-remove")!.click();
      expect(buttons()).toHaveLength(4);
      expect(body.scrollTop).toBe(400);
    }
  } finally { f.document.body.replaceChildren(); }
});

test("keeps quote navigation and hover tooltips on the titles of sent annotations and references", async () => {
  vi.useFakeTimers();
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  const source = {path:"/project/example.ts",line:"7"};
  const quotes = [
    {kind:"annotation",source,quote:"original",note:"Please revise"},
    {kind:"reference",source:{path:"/project/readme.md"},quote:"Read this excerpt"},
  ];
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[{id:"sent",status:"completed",promptQuotes:quotes,timeline:[]}]};
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    const app = document.querySelector<HTMLElement & {openQuoteFile(source:object):void}>("agentbot-workspace")!;
    const jump = vi.spyOn(app,"openQuoteFile").mockImplementation(() => {});
    const titles = () => [...app.querySelectorAll<HTMLButtonElement>(".session-quote-title")];
    await vi.waitFor(() => expect(titles()).toHaveLength(2));
    expect(app.querySelector(".session-message.user .session-message-text")?.textContent).toBe("请阅读所附批注，并处理其中提出的要求。");
    const tip = app.querySelector<HTMLElement>("[role=tooltip]")!;
    const fire = (node: Element, type = "pointerover", relatedTarget: Element | null = null, pointerType = "mouse") => {
      node.dispatchEvent(Object.assign(new window.Event(type,{bubbles:true}),{pointerType,relatedTarget}));
    };
    for (const [i,title] of titles().entries()) {
      const block = title.parentElement!;
      const body = block.querySelector<HTMLElement>(i ? ".session-quote-text" : ".session-quote-note")!;
      expect(body.closest("button")).toBeNull();
      const rect = {left:30,top:60,right:180,bottom:80,width:150,height:20};
      Object.defineProperties(title,{getClientRects:{value:() => [rect]},getBoundingClientRect:{value:() => rect}});
      fire(body); body.click(); block.click();
      fire(title,"pointerover",null,"touch");
      title.dispatchEvent(new window.Event("focusin",{bubbles:true}));
      await vi.advanceTimersByTimeAsync(500);
      expect(jump).toHaveBeenCalledTimes(i);
      expect(tip.hidden).toBe(true);

      fire(title); await vi.advanceTimersByTimeAsync(400);
      expect(tip.hidden).toBe(false);
      expect(tip.firstElementChild?.textContent).toBe(i ? "引用来源" : "批注来源");
      fire(title,"pointerout",body); await vi.advanceTimersByTimeAsync(150);
      expect(tip.hidden).toBe(true);
      title.click(); await vi.advanceTimersByTimeAsync(500);
      expect(jump).toHaveBeenLastCalledWith(quotes[i]!.source);
      expect(tip.hidden).toBe(true);
    }
  } finally { f.document.body.replaceChildren(); vi.useRealTimers(); }
});

test("grows the annotation editor without resizing on every character or resetting the textarea height", async () => {
  const f = client();
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const { document } = f;
    const app = document.querySelector<HTMLElement & { annotations: {
      openEditor(entry: { content: HTMLElement; range: { getBoundingClientRect(): DOMRect } }): void;
      refresh(): void;
    } }>("agentbot-workspace")!;
    const content = f.files.querySelector<HTMLElement>(".content-body")!;
    const form = app.querySelector<HTMLFormElement>(".workspace-annotation-editor")!;
    const input = form.querySelector("textarea")!;
    const measure = form.querySelector<HTMLElement>(".workspace-annotation-measure")!;
    const actions = form.querySelector<HTMLElement>(".workspace-annotation-actions")!;
    let available = 520;
    const rect = (left: number, top: number, width: number, height: number) =>
      ({ left, top, right: left+width, bottom: top+height, width, height }) as DOMRect;
    content.getBoundingClientRect = () => rect(10,10,available,450);
    Object.defineProperties(content,{
      clientWidth:{ get:()=>available }, clientHeight:{ value:450 }, clientLeft:{ value:0 }, clientTop:{ value:0 },
    });
    Object.defineProperties(document.documentElement,{clientWidth:{value:900},clientHeight:{value:700}});
    Object.defineProperty(actions,"offsetWidth",{value:50});
    measure.getBoundingClientRect = () => rect(0,0,(measure.textContent?.length ?? 0)*6.8,0);
    form.getBoundingClientRect = () => rect(0,0,parseFloat(form.style.width),35);
    app.annotations.openEditor({content,range:{getBoundingClientRect:()=>rect(15,20,75,20)}});
    expect(form.style.width).toBe("220px");
    const type = (value: string) => {
      input.value = value;
      input.dispatchEvent(new document.defaultView!.Event("input"));
    };
    type("a".repeat(28));
    const expanded = form.style.width;
    expect(parseFloat(expanded)).toBeGreaterThan(220);
    type("a".repeat(29));
    expect(form.style.width).toBe(expanded);
    type("shorter again");
    expect(form.style.width).toBe(expanded);
    expect(input.style.height || "").toBe("");
    available = 170;
    app.annotations.refresh();
    expect(form.style.width).toBe("170px");
  } finally { f.document.body.replaceChildren(); }
});

test.each([
  ["files", ".tree-file", "在资源管理器中显示"],
  ["changes", ".change-file", "在访达中显示"],
])("reveals the current path in the host file manager from the %s menu", async (mode, selector, fileManager) => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  const requests: unknown[] = [];
  const {document} = client(null,"",workspace+"&task=task-a&pane=files&list="+mode,async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant",fileManager});
    if (url.pathname === base+"/task") return json({task,turns:[]});
    if (url.pathname === base+"/reveal") { requests.push(JSON.parse(String(init?.body))); return json({fallback:false}); }
    if (["tree","changes"].includes(url.searchParams.get("api")!)) return json({entries:[
      {name:"new file.ts",path:"new file.ts",directory:false,originalPath:"old.ts",worktree:"R"},
    ],total:1,totalChanges:1,page:0,totalPages:1,repository:true});
    return json({groups:[]});
  },"/project",undefined,base);
  try {
    await vi.waitFor(() => expect(document.querySelector(selector)).not.toBeNull());
    const row = document.querySelector<HTMLElement>(selector)!;
    const menu = document.querySelector<HTMLElement>(".workspace-reference-menu")!;
    const bounds = () => ({left:5,top:5,right:110,bottom:30,width:105,height:25});
    for (const node of [row,menu]) Object.defineProperty(node,"getBoundingClientRect",{value:bounds});
    row.dispatchEvent(new document.defaultView!.Event("contextmenu",{bubbles:true,cancelable:true}));
    expect([...menu.children].map(item => item.textContent)).toEqual(["引用该文件","添加批注",fileManager]);
    expect(requests).toEqual([]);
    (menu.lastElementChild as HTMLButtonElement).click();
    expect(menu.hidden).toBe(true);
    await vi.waitFor(() => expect(requests).toEqual([{workspace:"/workspace/token?path=/project",entry:"new file.ts"}]));
  } finally { document.body.replaceChildren(); }
});

test.each(["files","changes"])("keeps a multi-file selection in %s as one attachment per action", async mode => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  let payload: {text:string;quotes:unknown[]} | undefined;
  const {document} = client(null,"",workspace+"&task=task-a&pane=files&list="+mode,async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") return json({task,turns:[]});
    if (url.pathname === base+"/operation" && init?.body) { payload = JSON.parse(String(init.body)); return json({status:"accepted"}); }
    if (["tree","changes"].includes(url.searchParams.get("api") ?? "")) {
      const entries = ["a.ts","b.ts","c.ts","d.ts"].map(name => ({name,path:name,directory:false,
        ...(mode === "changes" && name === "c.ts" ? {originalPath:"old.ts",worktree:"R"} : {})}));
      return json({entries,total:4,totalChanges:4,page:0,totalPages:1,repository:true});
    }
    return json({groups:[]});
  },"/project",undefined,base);
  try {
    const window = document.defaultView!, get = (selector:string) => document.querySelector<HTMLElement>(selector)!;
    const row = (name:string) => get('.file-navigation [data-file-path="'+name+'.ts"]');
    const selected = () => [...document.querySelectorAll<HTMLElement>("[data-file-path][aria-pressed=true]")].map(el => el.dataset.filePath);
    const select = (name:string, modifiers:object) =>
      row(name).dispatchEvent(Object.assign(new window.Event("click",{bubbles:true,cancelable:true}),modifiers));
    await vi.waitFor(() => expect(row("d")).toBeTruthy());
    select("a",{ctrlKey:true});
    select("c",{shiftKey:true});
    expect(selected()).toEqual(["a.ts","b.ts","c.ts"]);
    select("b",{metaKey:true});
    expect(selected()).toEqual(["a.ts","c.ts"]);
    const menu = get(".workspace-reference-menu");
    const context = (name:string) => {
      row(name).dispatchEvent(new window.Event("contextmenu",{bubbles:true,cancelable:true}));
      expect(menu.hidden).toBe(false);
      return menu.firstElementChild as HTMLButtonElement;
    };
    const bounds = () => ({left:5,top:5,right:110,bottom:30,width:105,height:25});
    Object.defineProperty(menu,"getBoundingClientRect",{value:bounds});
    const add = context("a");
    expect(add.textContent).toBe("引用 2 个文件");
    add.click();
    expect(context("c").textContent).toBe("引用 2 个文件");
    submitMenuAnnotation(document,"Review both");
    const labels = [...document.querySelectorAll<HTMLElement & {tooltipDetail?():string}>(".session-file-label")];
    expect(labels.map(label => label.textContent)).toEqual(["a.ts 等 2 个文件","a.ts 等 2 个文件"]);
    for (const label of labels) expect(label.tooltipDetail?.()).toContain("/project/a.ts\n/project/c.ts");
    expect(context("d").textContent).toBe("引用该文件");
    expect(selected()).toEqual([]);
    const openQuoteFile = vi.fn();
    Object.assign(get("agentbot-workspace"),{openQuoteFile});
    for (const item of labels) {
      item.click();
      expect(openQuoteFile).toHaveBeenLastCalledWith({path:"/project/a.ts"});
      expect(get(".workspace-annotation-editor").hidden).toBe(true);
    }
    expect(openQuoteFile).toHaveBeenCalledTimes(2);
    openQuoteFile.mockClear();
    const label = get(".session-annotation-label");
    Object.defineProperty(label,"getBoundingClientRect",{value:bounds});
    label.dispatchEvent(new window.Event("contextmenu",{bubbles:true,cancelable:true}));
    expect(menu.textContent).toBe("编辑批注");
    (menu.firstElementChild as HTMLButtonElement).click();
    const editor = document.querySelector<HTMLTextAreaElement>(".workspace-annotation-editor textarea")!;
    expect(editor.value).toBe("Review both");
    editor.value = "Review together";
    editor.dispatchEvent(Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),{key:"Enter"}));
    get(".session-composer").dispatchEvent(new window.Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(payload?.text).toBe(""));
    const source = {files:[{path:"/project/a.ts"},{path:"/project/c.ts",...(mode === "changes" ? {originalPath:"/project/old.ts"} : {})}]};
    expect(payload!.quotes).toEqual([{kind:"reference",source},{kind:"annotation",source,note:"Review together"}]);
    const titles = document.querySelectorAll<HTMLButtonElement>(".session-quote-title");
    expect(titles).toHaveLength(4);
    titles[2]!.click(); titles[3]!.click();
    expect(openQuoteFile.mock.calls.map(([file]) => file)).toEqual(source.files);
    expect(document.querySelectorAll(".session-prompt-quote")).toHaveLength(2);
    expect(document.querySelectorAll(".session-quote-note")).toHaveLength(1);
  } finally { document.body.replaceChildren(); }
});

test("multi-file ranges use the last plain click, skip collapsed and disabled files and clear with Escape", async () => {
  const names = ["a.ts","b.ts","c.ts","d.ts","e.ts"];
  const entries = names.map(name => ({name,path:name,directory:false,blocked:name === "d.ts"}));
  const {document,files} = client(null,"",undefined,async () => ({ok:true,json:async () => ({entries,total:5,page:0,totalPages:1,repository:true})}));
  try {
    const Event = document.defaultView!.Event;
    const open = vi.fn();
    Object.assign(files,{openListFile:open});
    const rows = () => [...document.querySelectorAll<HTMLButtonElement>(".navigation-tree [data-file-path]")];
    await vi.waitFor(() => expect(rows()).toHaveLength(5));
    const [a,b,c,,e] = rows();
    const closed = document.createElement("details");
    closed.dataset.directory = "closed";
    b!.replaceWith(closed); closed.append(b!);
    e!.click();
    a!.dispatchEvent(Object.assign(new Event("click",{bubbles:true,cancelable:true}),{shiftKey:true}));
    expect(open).toHaveBeenCalledTimes(1);
    expect(rows().filter(row => row.getAttribute("aria-pressed") === "true")).toEqual([a,c,e]);
    a!.dispatchEvent(Object.assign(new Event("keydown",{bubbles:true,cancelable:true}),{key:"Escape"}));
    expect(document.querySelector(".has-file-selection")).toBeNull();
    expect(document.querySelector("[data-file-path][aria-pressed]")).toBeNull();
  } finally { document.body.replaceChildren(); }
});

test("offers one contextual reference and sends structured directory, file, selection and web quotes", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  const quote = "const value = 1;\nreturn value;", page = "https://example.test/read?key=1#result";
  let payload: {text:string;quotes:unknown[]} | undefined;
  const {document} = client(null,"",workspace+"&task=task-a&pane=files&list=files",async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") return json({task,turns:[]});
    if (url.pathname === base+"/operation" && init?.body) { payload = JSON.parse(String(init.body)); return json({status:"accepted"}); }
    if (url.searchParams.get("api") === "tree") return json({entries:[{name:"src",path:"src",directory:true},
      {name:"example.ts",path:"example.ts",directory:false}],total:2,page:0,totalPages:1,repository:true});
    if (url.searchParams.get("api") === "file") return json({html:`<div class="markdown-body"><p data-source-start="7" data-source-end="8">${quote}</p></div>`,canViewFile:true});
    if (url.searchParams.get("api") === "web-title") return json({title:"Example page"});
    return json({groups:[]});
  },"/project",undefined,base);
  try {
    const app = document.querySelector<HTMLElement & { sessions: {
      addReference(item:object,task:string):string|undefined;
      images(task:string):{reference?:{anchor?:object}}[];
    } }>("agentbot-workspace")!;
    await vi.waitFor(() => expect(app.querySelector(".session-chat-header h2")?.textContent).toBe("Task"));
    const add = (item: object) => app.sessions.addReference(item,task.id);
    expect(add({url:"file:///project/secret"})).toBe("引用网址无效。");
    expect(add({path:"src/example.ts"})).toBe("引用文件路径无效。");
    const menu = app.querySelector<HTMLElement>(".workspace-reference-menu")!, window = document.defaultView!;
    const copy = vi.fn(async (_text: string) => {});
    (window as unknown as {agentBotMarkdown: object}).agentBotMarkdown = {copy};
    const bounds = () => ({left:5,top:5,right:110,bottom:30,width:105,height:25});
    Object.defineProperty(menu,"getBoundingClientRect",{value:bounds});
    const context = (target: HTMLElement, label: string, ...otherLabels: string[]) => {
      const trigger = target.closest(".content-body") ?? target;
      Object.defineProperty(trigger,"getBoundingClientRect",{value:bounds,configurable:true});
      target.dispatchEvent(new window.Event("contextmenu",{bubbles:true,cancelable:true}));
      expect(menu.hidden).toBe(false);
      expect([...menu.children].map(item => item.textContent)).toEqual([label,"添加批注",...otherLabels]);
      return menu.firstElementChild as HTMLButtonElement;
    };
    await vi.waitFor(() => expect(app.querySelector(".tree-file")).not.toBeNull());
    const directory = app.querySelector<HTMLElement>('details[data-directory="src"] > summary')!;
    context(directory,"引用该路径","在此目录中搜索","排除此目录").click();
    const file = app.querySelector<HTMLButtonElement>(".tree-file")!;
    context(file,"引用该文件"); file.click();
    await vi.waitFor(() => expect(app.querySelector(".content-body .markdown-body p")).not.toBeNull());
    const preview = app.querySelector<HTMLElement>(".content-body .markdown-body p")!;
    const copyOptions = ["复制文件路径","复制文件路径和行号"];
    context(preview,"引用该文件",...copyOptions);
    (menu.children[2] as HTMLButtonElement).click();
    expect(copy).toHaveBeenLastCalledWith("/project/example.ts");
    context(preview,"引用该文件",...copyOptions);
    (menu.children[3] as HTMLButtonElement).click();
    expect(copy).toHaveBeenLastCalledWith("/project/example.ts:7");
    context(preview,"引用该文件",...copyOptions).click();
    const textNode = preview.firstChild!;
    vi.spyOn(document,"createRange").mockReturnValue({selectNodeContents() {},setEnd() {},toString:() => ""} as unknown as Range);
    const range = {commonAncestorContainer:textNode,startContainer:textNode,endContainer:textNode,startOffset:0,endOffset:quote.length,getBoundingClientRect:bounds,
      cloneRange: () => ({selectNodeContents() {},setStart() {},setEnd() {},toString: () => ""}),toString: () => quote};
    window.getSelection = () => ({rangeCount:1,isCollapsed:false,getRangeAt:() => range,toString:() => quote,removeAllRanges() {}} as unknown as Selection);
    const tabActions = ["固定","关闭右侧标签页","关闭其他标签页"];
    context(app.querySelector<HTMLElement>(".file-tab [role=tab]")!,"引用该文件",...tabActions);
    context(preview,"引用该选区",...copyOptions).click();
    expect(app.sessions.images(task.id)[2]?.reference?.anchor).toEqual({kind:"file",start:0,text:quote});
    context(preview,"引用该选区",...copyOptions);
    submitMenuAnnotation(document,"Explain this selection");
    window.getSelection = () => null;
    context(directory,"引用该路径","在此目录中搜索","排除此目录");
    submitMenuAnnotation(document,"Check the folder");
    context(file,"引用该文件");
    submitMenuAnnotation(document,"Review this file");
    app.querySelector<HTMLButtonElement>(".new-tab")!.click();
    app.querySelector<HTMLInputElement>(".workspace-address input")!.value = page;
    submitAddress(document);
    await vi.waitFor(() => expect(app.querySelector('.file-tab[data-kind="web"]')?.textContent).toContain("Example page"));
    context(app.querySelector<HTMLElement>('.file-tab[data-kind="web"] [role=tab]')!,"引用该网页",...tabActions).click();
    context(app.querySelector<HTMLElement>('.file-tab[data-kind="web"] [role=tab]')!,"引用该网页",...tabActions);
    submitMenuAnnotation(document,"Read this page");
    expect(add({label:"Chat",quote:"字".repeat(20_000)})).toBe("文字附件合计不能超过 20,000 字符。");
    expect(add({label:"Chat",quote:"Fifth reference"})).toBeUndefined();
    const labels = [...app.querySelectorAll<HTMLElement & {tooltipDetail?():string}>(".session-file-label")];
    expect(labels.map(label => label.textContent)).toEqual(["src","example.ts","example.ts:7–8","example.ts:7–8","src","example.ts","Example page","Example page","Chat"]);
    expect(labels[4]?.tooltipDetail?.()).toBe("/project/src\n批注 · Check the folder");
    expect(labels.every(label => label.querySelector("svg.workspace-icon[aria-hidden=true]"))).toBe(true);
    expect(labels[1]?.getAttribute("aria-label")).toBe("引用 · example.ts");
    expect(labels[2]?.tooltipDetail?.()).toBe("/project/example.ts · 第 7–8 行");
    expect(payload).toBeUndefined();
    app.querySelector(".session-composer")!.dispatchEvent(new document.defaultView!.Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(payload?.text).toBe(""));
    expect(payload).not.toHaveProperty("files");
    expect(payload!.quotes).toEqual([
      {kind:"reference",source:{path:"/project/src",directory:true}},
      {kind:"reference",source:{path:"/project/example.ts"}},
      {kind:"reference",source:{path:"/project/example.ts",line:"7–8",wholeLines:true},quote},
      {kind:"annotation",source:{path:"/project/example.ts",line:"7–8",wholeLines:true},quote,note:"Explain this selection"},
      {kind:"annotation",source:{path:"/project/src",directory:true},note:"Check the folder"},
      {kind:"annotation",source:{path:"/project/example.ts"},note:"Review this file"},
      {kind:"reference",source:{label:"Example page",url:page}},
      {kind:"annotation",source:{label:"Example page",url:page},note:"Read this page"},
      {kind:"reference",source:{label:"Chat"},quote:"Fifth reference"},
    ]);
    expect([...app.querySelectorAll(".session-quote-title")].map(title => title.textContent))
      .toEqual(["/project/src","example.ts","example.ts:7–8","example.ts:7–8","/project/src","example.ts","Example page","Example page","Chat"]);
    expect(app.querySelector(".session-prompt-quote .session-quote-text")?.textContent).toBe("Fifth reference");
  } finally { document.body.replaceChildren(); }
});

test("reuses prompt and Markdown images at their DPI-adjusted size without fetching on preview", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",status:"ready",project:{id:"project",name:"project",root:"/project"},workspace};
  const local = base+"/image?entry=answer.png", inline = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAPAAAAB4AQAAAADkzUKKAAAACXBIWXMAABYlAAAWJQFJUiTwAAAAGklEQVR4nO3BMQEAAADCoPVPbQsvoAAAAOBnDogAARwZszIAAAAASUVORK5CYII=";
  const {document,fetcher} = client(null,"",workspace+"&task=task-a&pane=chat",async url => {
    return {ok:true,json:async () => {
      if (url.pathname === base+"/session") return {csrf:"test-grant"};
      if (url.pathname === base+"/task") return {task,turns:[{id:"turn-1",status:"completed",timeline:[],prompt:"Prompt",promptImages:["/user.png#size=200x120","/second.png"],
        answer:{html:`<p><a href="/link"><img src="${local}" alt="示意图"></a><img src="${inline}" alt="内嵌"></p>`}}]};
      return {groups:[]};
    }};
  },"/project",undefined,base);
  try {
    await vi.waitFor(() => expect(document.querySelectorAll(".session-chat-body img[data-chat-image]")).toHaveLength(4));
    const prompt = document.querySelector(".session-message.user")!;
    expect(prompt.firstElementChild?.matches(".session-message-images")).toBe(true);
    expect(prompt.firstElementChild?.nextElementSibling?.textContent).toBe("Prompt");
    expect([...prompt.querySelectorAll("img")].map(image => image.src)).toEqual(["http://localhost/user.png#size=200x120","http://localhost/second.png"]);
    const window = document.defaultView!;
    Object.defineProperty(window,"devicePixelRatio",{value:2});
    window.dispatchEvent(new window.Event("resize"));
    expect(document.querySelector<HTMLElement>("agentbot-workspace")!.style.getPropertyValue("--chat-image-dpr")).toBe("2");
    const promptImage = document.querySelector<HTMLImageElement>(".session-message-images img")!;
    Object.defineProperties(promptImage,{naturalWidth:{value:300},naturalHeight:{value:180}});
    promptImage.dispatchEvent(new window.Event("load",{bubbles:true}));
    expect(promptImage.style.getPropertyValue("--chat-image-pixel-width")).toBe("300px");
    expect(promptImage.getAttribute("width")).toBe("200");
    const dialog = document.querySelector<HTMLDialogElement>(".session-image-dialog")!;
    for (const [selector,src,width,height] of [
      [".session-message-images img","http://localhost/user.png#size=200x120","200","120"],
      ['.markdown-body img[alt="示意图"]',local,null,null],
      ['.markdown-body img[alt="内嵌"]',inline,"160","80"],
    ] as const) {
      const image = document.querySelector<HTMLImageElement>(selector)!;
      const parent = image.parentElement!;
      const click = new document.defaultView!.Event("click",{bubbles:true,cancelable:true});
      image.dispatchEvent(click);
      expect(click.defaultPrevented).toBe(true);
      expect(dialog.open).toBe(true);
      const preview = dialog.querySelector("img")!;
      expect(preview).toBe(image);
      expect(parent.querySelector(".session-image-slot") !== null).toBe(image === promptImage);
      expect(preview.getAttribute("src")).toBe(src);
      expect([preview.getAttribute("width"),preview.getAttribute("height")]).toEqual([width,height]);
      expect(preview.style.getPropertyValue("--chat-image-pixel-width")).toBe(image === promptImage ? "300px" : "");
      preview.dispatchEvent(new document.defaultView!.Event("click",{bubbles:true}));
      expect(dialog.open).toBe(false);
      expect(image.parentElement).toBe(parent);
      expect(parent.querySelector(".session-image-slot")).toBeNull();
    }
    expect(fetcher.mock.calls.filter(([url]) => url.pathname === base+"/image")).toHaveLength(0);

    const preview = promptImage;
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const focus = vi.mocked(input.focus);
    Object.defineProperties(dialog,{clientWidth:{value:800},clientHeight:{value:600}});
    Object.defineProperties(preview,{complete:{value:true},clientWidth:{value:150},clientHeight:{value:90}});
    const dispatch = (target: Element,type: string,properties: object = {}) => {
      const event = Object.assign(new window.Event(type,{bubbles:true,cancelable:true}),properties);
      target.dispatchEvent(event);
      return event;
    };
    Object.defineProperty(document,"activeElement",{value:promptImage,configurable:true});
    dispatch(promptImage,"click");
    focus.mockClear();
    expect(dispatch(dialog,"keydown",{key:"Escape"}).defaultPrevented).toBe(true);
    expect(dialog.open).toBe(false);
    expect(focus.mock.contexts.at(-1)).toBe(input);
    expect(focus).toHaveBeenLastCalledWith({preventScroll:true});
    dispatch(promptImage,"click");
    focus.mockClear();
    expect(dispatch(dialog,"wheel",{deltaY:-350,deltaMode:0,clientX:400,clientY:300}).defaultPrevented).toBe(true);
    expect(preview.style.transform).toMatch(/scale\(2\.01/u);
    const pointer = (type: string,pointerId: number,clientX: number,clientY: number) =>
      dispatch(preview,type,{button:0,pointerId,clientX,clientY});
    pointer("pointerdown",1,400,300);
    pointer("pointermove",1,430,320);
    pointer("pointerup",1,430,320);
    expect(preview.style.transform).toContain("translate3d(30px, 20px, 0)");
    dispatch(preview,"click",{detail:1});
    expect(dialog.open).toBe(true);

    pointer("pointerdown",2,380,300);
    pointer("pointerdown",3,420,300);
    pointer("pointermove",3,460,300);
    pointer("pointerup",3,460,300);
    pointer("pointerup",2,380,300);
    expect(preview.style.transform).toMatch(/scale\(4\.02/u);
    dispatch(preview,"click",{detail:1});
    expect(dialog.open).toBe(true);

    dispatch(dialog,"pointerdown",{button:0,pointerId:4,clientX:0,clientY:0});
    expect(focus.mock.contexts.includes(input)).toBe(false);
    dispatch(dialog,"pointerup",{pointerId:4});
    dispatch(dialog,"click",{detail:1});
    expect(dialog.open).toBe(false);
    expect(focus.mock.contexts.at(-1)).toBe(input);
    expect(preview.style.transform || "").toBe("");
    dispatch(promptImage,"click");
    expect(preview.style.transform || "").toBe("");
    const touch = {pointerType:"touch",pointerId:5,button:0,clientX:400,clientY:300};
    dispatch(preview,"pointerdown",touch);
    dispatch(preview,"pointerup",touch);
    expect(dispatch(preview,"touchend").defaultPrevented).toBe(true);
    expect(dialog.open).toBe(false);
    dispatch(promptImage,"click");
    expect(dispatch(dialog,"cancel").defaultPrevented).toBe(true);
    expect(dialog.open).toBe(false);

    // If a live update replaces the image while zoomed, closing must keep the new message.
    const current = document.querySelector<HTMLImageElement>('.markdown-body img[alt="示意图"]')!;
    const parent = current.parentElement!;
    dispatch(current,"click");
    const replacement = document.createElement("span");
    replacement.textContent = "Updated";
    parent.replaceChildren(replacement);
    dispatch(dialog,"cancel");
    expect(parent.firstElementChild).toBe(replacement);
    expect(current.isConnected).toBe(false);
    expect(dialog.querySelector("img")).toBeNull();
  } finally { document.body.replaceChildren(); }
});

test("stashes complete drafts per task and takes back only the chosen draft without sending", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") {
      const id = url.searchParams.get("task");
      return {task:{id,title:id,agent:"codex",project:{name:"project",root:"/project"},workspace},turns:[]};
    }
    return {groups:[],entries:[],total:0};
  }}),"/project",undefined,base);
  try {
    const {document} = f, Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("task-a"));
    const {sessions} = document.querySelector<HTMLElement & {sessions:{
      choose(id:string):Promise<void>; addReference(item:object,task:string):void; addAnnotation(item:object,task:string):void;
      images(task:string):object[];
    }}>("agentbot-workspace")!;
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const type = (text:string) => { input.value = text; input.dispatchEvent(new Event("input")); };
    const stash = document.querySelector<HTMLButtonElement>(".session-attach + .session-stash")!;
    const badge = stash.querySelector<HTMLElement>(".session-stash-count")!;
    const options = () => [...document.querySelectorAll<HTMLButtonElement>(".session-stash-option")];
    expect(stash.disabled).toBe(true);
    const source = {path:"/project/main.ts",line:"5",quote:"const x = 1;"};
    sessions.addReference({url:"https://example.test",label:"Docs"},"task-a");
    sessions.addAnnotation({...source,note:"Check this"},"task-a");
    const text = "  First draft\nwith attachments  ";
    type(text);
    stash.click();
    expect(input.value).toBe("");
    expect(sessions.images("task-a")).toEqual([]);
    expect(badge.textContent).toBe("1");
    const file = new File(["notes"],"notes.md",{type:"text/markdown"});
    input.dispatchEvent(Object.assign(new Event("paste",{bubbles:true,cancelable:true}),{clipboardData:{files:[file]}}));
    stash.click();
    expect(badge.textContent).toBe("2");
    stash.click();
    expect(options().map(node=>node.textContent)).toEqual([file.name,expect.stringContaining("First draft")]);
    await sessions.choose("task-b");
    expect(stash.getAttribute("aria-expanded")).toBe("false");
    expect(badge.hidden).toBe(true);
    expect(stash.disabled).toBe(true);
    await sessions.choose("task-a");
    stash.click();
    options()[1].click();
    expect(input.value).toBe(text);
    expect(sessions.images("task-a")).toMatchObject([{reference:{label:"Docs"}},{annotation:{note:"Check this"}}]);
    expect(badge.textContent).toBe("1");
    stash.click();
    stash.click();
    options()[1].click();
    expect(sessions.images("task-a")).toMatchObject([{file}]);
    expect(input.value).toBe("");
    expect(f.fetcher.mock.calls.some(([url])=>url.pathname === base+"/operation")).toBe(false);
  } finally { f.document.body.replaceChildren(); }
});

test("uploads stashes separately from sends, retries failed saves and never overwrites typing while fetching a stash", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const saved = new Map<string, {text:string;files:string;attachments:unknown[]}>();
  let fail = true, delay = true, release: (() => void) | undefined;
  const load = () => client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => {
    const ok = (data:unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return ok({csrf:"test-grant",serverStashes:true});
    if (url.pathname === base+"/task") return ok({task:{id:"task-a",title:"Example",agent:"codex",project:{name:"project",root:"/project"},workspace},turns:[]});
    if (url.pathname === base+"/stashes") {
      expect(url.searchParams.get("task")).toBe("task-a");
      if (init?.body) {
        const item = JSON.parse(String(init.body));
        if (fail && item.text === text) return {ok:false,status:503,json:async()=>({error:"offline"})};
        if (item.action === "save") saved.set(item.id,item);
        else if (item.action === "remove") saved.delete(item.id);
        return ok({ok:true});
      }
      const id = url.searchParams.get("id");
      if (!id) return ok({entries:[...saved].map(([id,{text,files}])=>({id,text,files}))});
      if (delay) await new Promise<void>(resolve => { release = resolve; });
      return ok(saved.get(id));
    }
    return ok({groups:[],entries:[],total:0});
  },"/project",undefined,base);
  const first = load(), text = "  保留格式\n下一行 ";
  const open = async ({document}:ReturnType<typeof client>) => {
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("Example"));
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const type = (value:string) => { input.value = value; input.dispatchEvent(new document.defaultView!.Event("input")); };
    return { input,type,stash:document.querySelector<HTMLButtonElement>(".session-stash")! };
  };
  try {
    const {input,type,stash} = await open(first);
    type(text);
    input.dispatchEvent(Object.assign(new first.document.defaultView!.Event("paste",{bubbles:true,cancelable:true}),
      {clipboardData:{files:[new File(["notes"],"notes.md",{type:"text/markdown"})]}}));
    stash.click();
    expect(input.value).toBe("");
    await vi.waitFor(()=>expect(first.document.querySelector(".session-image-notice:not([hidden])")?.textContent).toContain("offline"));
    type("second draft"); stash.click();
    await vi.waitFor(()=>expect([...saved.values()].map(entry=>entry.text)).toEqual(["second draft"]));
    fail = false;
    first.document.dispatchEvent(new first.document.defaultView!.Event("visibilitychange"));
    await vi.waitFor(()=>expect(saved.size).toBe(2));
    expect([...saved.values()][1]).toMatchObject({text,attachments:[{name:"notes.md",type:"text/markdown",data:"bm90ZXM="}]});
  } finally { first.document.body.replaceChildren(); }
  const second = load();
  try {
    const {input,type,stash} = await open(second);
    const pick = () => { stash.click(); second.document.querySelectorAll<HTMLButtonElement>(".session-stash-option")[1].click(); };
    await vi.waitFor(()=>expect(stash.disabled).toBe(false));
    pick();
    await vi.waitFor(()=>expect(release).toBeDefined());
    type("new text"); delay = false; release!();
    await new Promise(resolve=>setTimeout(resolve,0));
    expect(input.value).toBe("new text");
    expect(saved.size).toBe(2);
    type(""); pick();
    await vi.waitFor(()=>expect(input.value).toBe(text));
    expect(second.document.querySelector(".session-file-label")?.textContent).toBe("notes.md");
    expect([...saved.values()].map(entry=>entry.text)).toEqual(["second draft"]);
    expect(second.fetcher.mock.calls.some(([url])=>url.pathname === base+"/operation")).toBe(false);
  } finally { second.document.body.replaceChildren(); }
});

test("keeps the composer editor, attachments and controls in one panel and preserves chat scroll", async () => {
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
    expect(editor.rows).toBe(2);
    expect(editor.disabled).toBe(false);
    const actions = editor.parentElement?.nextElementSibling;
    expect(actions?.className).toBe("session-composer-actions");
    expect(actions?.firstElementChild?.getAttribute("aria-label")).toBe("添加附件");
    expect(actions?.querySelector(".session-compose-settings .session-compose-model")).not.toBeNull();
    expect(form.querySelector(".session-draft-images")).not.toBeNull();
    const send = actions?.querySelector<HTMLButtonElement>('button[type="submit"][aria-label="发送"]')!;
    expect(send.querySelector('svg')).not.toBeNull();
    expect(send.getAttribute('aria-keyshortcuts')).toBe('Enter');
    editor.value = '第一行\n第二行'; editor.dispatchEvent(new f.document.defaultView!.Event('input'));
    expect(editor.parentElement?.dataset.value).toBe(editor.value);
    editor.value = ''; editor.dispatchEvent(new f.document.defaultView!.Event('input'));
    expect(editor.parentElement?.dataset.value).toBe('');
    const jump = app.querySelector<HTMLButtonElement>(".session-jump")!;
    expect(jump.parentElement).toBe(form.parentElement);
    expect(jump.getAttribute("aria-label")).toBe("回到最新");
    expect(jump.hasAttribute("data-tooltip")).toBe(true);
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
    const calls = f.fetcher.mock.calls.length;
    jump.click();
    expect(body.scrollTop).toBe(1360);
    expect(jump.hidden).toBe(true);
    expect(f.fetcher.mock.calls).toHaveLength(calls);

    body.scrollTop = 1320;
    body.onscroll?.(new f.document.defaultView!.Event("scroll"));
    expect(jump.hidden).toBe(false);
    height = 280;
    body.onscroll?.(new f.document.defaultView!.Event("scroll"));
    expect(jump.hidden).toBe(true);
  } finally { f.document.body.replaceChildren(); }
});

test.each([true,false])("keeps the saved position within a turn when its Prompt image expands after refresh (paragraph anchor %s)", async (paragraphAnchor) => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const position = { turn:"turn-a",offset:540,...(paragraphAnchor ? {target:{row:"answer",part:0,offset:10}} : {}) };
  const f = client(null,"",workspace+"&task=task-a&pane=chat&chat="+encodeURIComponent(JSON.stringify(position)),async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {
      task:{id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace},head:"turn-a",
      turns:[{id:"turn-a",status:"completed",prompt:"Look at this",promptImages:["/prompt.png"],answer:{html:"<p>Saved paragraph</p>"},timeline:[]}],
    };
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f;
    await vi.waitFor(() => expect(document.querySelector(".session-message.assistant p")?.textContent).toBe("Saved paragraph"));
    const body = document.querySelector<HTMLElement>(".session-chat-body")!, turn = document.querySelector<HTMLElement>("[data-turn=turn-a]")!;
    const paragraph = turn.querySelector<HTMLElement>(".session-message.assistant p")!;
    const app = document.querySelector<HTMLElement & { sessions: {position():unknown} }>("agentbot-workspace")!;
    const observer = f.resizeObservers.find(observer => observer.target === body)!;
    const rect = (top:number,bottom:number) => ({top,bottom,height:bottom-top}) as DOMRect;
    let height = 0, top = 0, paragraphHeight = 32;
    Object.defineProperties(body,{
      clientHeight:{value:300},scrollHeight:{get:() => 600+height},
      scrollTop:{get:() => top,set:(value:number) => { top = Math.max(0,Math.min(600+height-300,value)); }},
    });
    body.getBoundingClientRect = () => rect(0,300);
    turn.getBoundingClientRect = () => rect(-top,600+height-top);
    paragraph.getBoundingClientRect = () => rect(70+height-top,70+height-top+paragraphHeight);
    observer.fire();
    await vi.waitFor(() => expect(body.scrollTop).toBe(paragraphAnchor ? 80 : 300));
    expect(app.sessions.position()).toEqual(position);
    body.onscroll?.(new document.defaultView!.Event("scroll"));
    height = 460;
    observer.fire();
    expect(body.scrollTop).toBe(540);
    expect(paragraph.getBoundingClientRect().top).toBe(-10);
    expect(app.sessions.position()).toEqual(position);
    if (paragraphAnchor) {
      paragraphHeight = 8;
      observer.fire();
      expect(paragraph.getBoundingClientRect().bottom).toBe(2);
      paragraphHeight = 32;
      observer.fire();
      expect(body.scrollTop).toBe(540);
    }
  } finally { f.document.body.replaceChildren(); }
});

test("keeps manual chat scrolling ahead of resize corrections during a running turn", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",status:"running",project:{root:"/project"},workspace};
  const previous = {id:"past",status:"completed",prompt:"Previous turn",timeline:[]};
  const turn = {id:"active",status:"running",prompt:"Keep working",timeline:[]};
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,head:turn.id,turns:[previous,turn]};
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelector('[data-turn=active]')).not.toBeNull());
    const body = document.querySelector<HTMLElement>(".session-chat-body")!;
    const past = document.querySelector<HTMLElement>('[data-turn=past]')!;
    const article = document.querySelector<HTMLElement>('[data-turn=active]')!;
    const jump = document.querySelector<HTMLButtonElement>(".session-jump")!;
    const observer = f.resizeObservers.find(observer => observer.target === body)!;
    const app = document.querySelector("agentbot-workspace") as HTMLElement & {sessions:{applyTail(value:unknown):void;renderTurn(turn:{id:string}):HTMLElement}};
    const rect = (top:number,bottom:number) => ({top,bottom,height:bottom-top}) as DOMRect;
    let viewportHeight = 300, contentHeight = 1200, top = 0;
    const parked = () => past.hasAttribute("hidden");
    const scrollHeight = () => contentHeight-(parked() ? 200 : 0);
    Object.defineProperties(body,{
      clientHeight:{get:() => viewportHeight},scrollHeight:{get:scrollHeight},
      scrollTop:{get:() => top,set:(value:number) => { top = Math.min(scrollHeight()-viewportHeight,Math.max(0,value)); }},
    });
    body.getBoundingClientRect = () => rect(0,viewportHeight);
    past.getBoundingClientRect = () => rect(-top,(parked() ? 100 : 300)-top);
    article.getBoundingClientRect = () => rect(past.getBoundingClientRect().bottom,scrollHeight()-top);
    observer.fire();
    await vi.waitFor(() => expect(body.scrollTop).toBe(900));

    // A content resize can run before the browser delivers the user's scroll event.
    body.scrollTop = 520;
    contentHeight += 60;
    observer.fire();
    expect(body.scrollTop).toBe(520);
    expect(jump.hidden).toBe(false);

    // A viewport correction delayed until the next frame must also respect a newer scroll.
    viewportHeight = 270;
    observer.fire();
    body.scrollTop = 420;
    await new Promise<void>(resolve => window.requestAnimationFrame(() => resolve()));
    expect(body.scrollTop).toBe(420);

    contentHeight += 80;
    const renderTurn = vi.spyOn(app.sessions,"renderTurn");
    app.sessions.applyTail({task,turn:{...turn,answer:{html:"<p>Streaming reply</p>"}}});
    expect(article.querySelector("p")?.textContent).toBe("Streaming reply");
    expect(body.scrollTop).toBe(420);
    expect(renderTurn.mock.calls.map(([value]) => value.id)).toEqual([turn.id]);
    renderTurn.mockRestore();

    const visibility = f.observers.find(candidate => candidate.targets.has(past))!;
    window.getComputedStyle = () => ({}) as CSSStyleDeclaration;
    const readingOffset = article.getBoundingClientRect().top;
    visibility.fire([{target:past,isIntersecting:false,boundingClientRect:rect(-300,-200)}]);
    expect(parked()).toBe(true);
    expect(article.getBoundingClientRect().top).toBe(readingOffset);

    jump.click();
    contentHeight += 100;
    app.sessions.applyTail({task,turn:{...turn,answer:{html:"<p>More streaming reply</p>"}}});
    expect(body.scrollTop).toBe(scrollHeight()-viewportHeight);
    expect(jump.hidden).toBe(true);
  } finally { f.document.body.replaceChildren(); }
});

test("holds an offscreen turn's space and reveals it for scrolling or browser Find", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {
      task:{id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace},
      turns:[{id:"older",status:"completed",prompt:"Old prompt",promptImages:["/prompt.png"],
        answer:{html:'<p>Searchable older reply</p><p><img src="/missing.png" alt="图表"></p>'},timeline:[]}],
    };
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelector(".session-message.assistant p")?.textContent).toBe("Searchable older reply"));
    const turn = document.querySelector<HTMLElement>('[data-turn="older"]')!;
    const body = document.querySelector<HTMLElement>(".session-chat-body")!;
    const observer = f.observers.find(candidate=>candidate.targets.has(turn))!;
    Object.defineProperty(body,"clientHeight",{value:400});
    window.getComputedStyle = () => ({paddingTop:"16px",paddingBottom:"16px",borderTopWidth:"1px",borderBottomWidth:"0px"}) as CSSStyleDeclaration;
    const scroller = turn.querySelector("p")!;
    const promptImage = turn.querySelector<HTMLImageElement>(".session-message-images img")!;
    const missingImage = turn.querySelector<HTMLImageElement>(".markdown-body img")!;
    scroller.scrollLeft = 24; scroller.scrollTop = 36;
    scroller.dispatchEvent(new window.Event("scroll",{bubbles:true}));
    const visibility = (isIntersecting:boolean) => observer.fire([{target:turn,isIntersecting,boundingClientRect:{height:533} as DOMRect}]);
    visibility(false);
    expect(turn.getAttribute("hidden")).toBe("until-found");
    expect(turn.style.getPropertyValue("contain-intrinsic-block-size")).toBe("500px");
    expect(turn.querySelector(".markdown-body")).toBeNull();
    expect(turn.textContent).toContain("Searchable older reply");
    Object.defineProperties(promptImage,{complete:{value:true},naturalWidth:{value:1247},naturalHeight:{value:810}});
    Object.defineProperties(missingImage,{complete:{value:true},naturalWidth:{value:0}});
    promptImage.dispatchEvent(new window.Event("load"));
    missingImage.dispatchEvent(new window.Event("error"));
    scroller.scrollLeft = scroller.scrollTop = 0;
    visibility(true);
    expect(turn.hasAttribute("hidden")).toBe(false);
    expect(turn.style.getPropertyValue("contain-intrinsic-block-size")).toBe("");
    expect(turn.querySelector(".markdown-body p")!.textContent).toBe("Searchable older reply");
    expect(promptImage.hasAttribute("data-chat-image-sized")).toBe(true);
    expect(promptImage.getAttribute("width")).toBe("1247");
    expect(turn.querySelector(".markdown-body .session-image-unavailable")?.textContent).toBe("图片不可用：图表");
    expect(scroller.scrollLeft).toBe(24);
    expect(scroller.scrollTop).toBe(36);
    visibility(false);
    turn.dispatchEvent(new window.Event("beforematch",{bubbles:true}));
    expect(turn.hasAttribute("hidden")).toBe(false);
    expect(turn.style.getPropertyValue("contain-intrinsic-block-size")).toBe("");
  } finally { f.document.body.replaceChildren(); }
});

test.each([false, true])("shows available model load and persists expanded context selection for draft=%s", async draft => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const models = [
    { id: "extended", isDefault: true, supportedReasoningEfforts: [], loadPercent: 118,
      contextOptions: [
        { id: "standard", modelBackendVariant: "extended__std", contextWindow: 256000 },
        { id: "max", modelBackendVariant: "extended__max", contextWindow: 1000000 },
      ] },
    { id: "plain", supportedReasoningEfforts: [] },
  ];
  const settings = { model: "extended", context: undefined as string | undefined, models, reasoningOptions: [] };
  const changes: Array<{ setting: string; value: string }> = [];
  const f = client(null, "", workspace + (draft ? "&pane=tasks" : "&task=chat-task&pane=chat"), async (url, init) => ({ ok: true, json: async () => {
    if (url.pathname === base + "/session") return { csrf: "test-grant" };
    if (url.pathname === base + "/tasks") return { groups: [] };
    if (url.pathname === base + "/task-agents") return { agents: [{ name: "traex" }], defaultAgent: "traex" };
    if (url.pathname === base + "/task") return { task: { id: "chat-task", agent: "traex", model: settings.model, context: settings.context, project: { root: "/project" }, workspace }, turns: [] };
    if (url.pathname === base + "/draft-settings") return settings;
    if (url.pathname === base + "/task-settings") {
      if (init?.method === "POST") {
        const change = JSON.parse(String(init.body)); changes.push(change);
        if (change.setting === "model") Object.assign(settings, { model: change.value, context: change.value === "extended" ? "extended__std" : undefined });
        else settings.context = change.value;
      }
      return settings;
    }
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  }}), "/project", undefined, base);
  const get = (selector: string) => f.document.querySelector<HTMLButtonElement>(selector)!;
  const selected = () => get('.session-model-context [aria-pressed="true"]')?.getAttribute('aria-label');
  try {
    if (draft) { await vi.waitFor(() => expect(get(".session-new-task")).not.toBeNull()); get(".session-new-task").click(); }
    await vi.waitFor(() => expect(get(".session-compose-model")?.disabled).toBe(false));
    get(".session-compose-model").click();
    await vi.waitFor(() => expect(get('[data-model="extended"]')).not.toBeNull());
    expect(get(".session-model-context")).toBeNull();
    get('[data-model="extended"]').click();
    expect(selected()).toBe("标准 · 256K");
    expect(get('[data-model="extended"] .session-model-load').textContent).toBe("负载 118%");
    expect(get('[data-model="plain"] .session-model-load')).toBeNull();
    get(".session-model-context button:last-child").click();
    await vi.waitFor(() => expect(selected()).toBe("Max · 1M"));
    expect(get(".session-settings-picker").hidden).toBe(false);
    f.document.querySelector(".session-composer textarea")!.dispatchEvent(new f.document.defaultView!.Event("pointerdown", { bubbles: true }));
    get(".session-compose-model").click();
    await vi.waitFor(() => expect(get('[data-model="extended"]')).not.toBeNull());
    expect(get(".session-model-context")).toBeNull();
    get('[data-model="extended"]').click();
    await vi.waitFor(() => expect(selected()).toBe("Max · 1M"));
    get('[data-model="plain"]').click();
    expect(get(".session-settings-picker").hidden).toBe(false);
    get(".session-compose-model").click();
    await vi.waitFor(() => expect(get(".session-settings-picker").hidden).toBe(true));
    get(".session-compose-model").click();
    await vi.waitFor(() => expect(get('[data-model="plain"]').getAttribute("aria-pressed")).toBe("true"));
    expect(get(".session-model-context")).toBeNull();
    get('[data-model="extended"]').click();
    await vi.waitFor(() => expect(selected()).toBe("标准 · 256K"));
    if (!draft) expect(changes[0]).toMatchObject({ setting: "context", value: "extended__max" });
  } finally { f.document.body.replaceChildren(); }
});

test.each([false,true])("keeps model selection responsive while saves are pending and rolls back on failure=%s", async fail => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const models = ["first","second"].map(id => ({id,supportedReasoningEfforts:[{value:"high"}],contextOptions:[
    {id:"standard",modelBackendVariant:id+"__std",contextWindow:256000},
    {id:"max",modelBackendVariant:id+"__max",contextWindow:1000000},
  ]}));
  const settings = {model:"first",context:"first__std",thinking:"high",models,reasoningOptions:[{value:"high"}]};
  const requests: Array<{setting:string;value:string;complete:()=>void}> = [];
  let releaseRead: (()=>void) | undefined, reads = 0;
  const f = client(null,"",workspace+"&task=chat-task&pane=chat",async (url,init) => {
    const json = (value: unknown) => ({ok:true,json:async()=>value});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") return json({task:{id:"chat-task",agent:"traex",model:"first",thinking:"high",project:{root:"/project"},workspace},turns:[]});
    if (url.pathname === base+"/draft-settings") return json(structuredClone(settings));
    if (url.pathname === base+"/task-settings") {
      if (init?.method === "POST") {
        const change = JSON.parse(String(init.body));
        await new Promise<void>(resolve => requests.push({...change,complete:resolve}));
        if (fail) return {ok:false,status:409,json:async()=>({error:"模型不可用"})};
        if (change.setting === "model") Object.assign(settings,{model:change.value,context:change.selection?.context ?? change.value+"__std"});
        else settings.context = change.value;
      } else if (++reads === 2) {
        const stale = structuredClone(settings);
        await new Promise<void>(resolve => { releaseRead = resolve; });
        return json(stale);
      }
      return json(structuredClone(settings));
    }
    return json({groups:[],entries:[],total:0,page:0,totalPages:1});
  },"/project",undefined,base);
  const get = (selector: string) => f.document.querySelector<HTMLButtonElement>(selector)!;
  const model = () => get('.session-model-option[aria-pressed="true"]')?.dataset.model;
  const context = () => get('.session-model-context [aria-pressed="true"]')?.getAttribute('aria-label');
  const reopen = () => { get(".session-compose-model").click(); get(".session-compose-model").click(); };
  try {
    await vi.waitFor(() => expect(get(".session-compose-model")?.disabled).toBe(false));
    get(".session-compose-model").click();
    await vi.waitFor(() => expect(model()).toBe("first"));
    reopen();
    expect(model()).toBe("first");
    await vi.waitFor(() => expect(releaseRead).toBeDefined());
    get('[data-model="second"]').click();
    expect(model()).toBe("second"); expect(context()).toBe("标准 · 256K");
    expect(get(".session-compose-model").textContent).toBe("first");
    expect(requests).toEqual([]);
    expect(get(".session-model-context button:last-child").disabled).toBe(false);
    get(".session-model-context button:last-child").click();
    expect(context()).toBe("Max · 1M");
    reopen();
    expect(model()).toBe("second"); expect(context()).toBeUndefined();
    get('[data-model="second"]').click();
    expect(context()).toBe("Max · 1M");
    releaseRead!();
    await vi.waitFor(() => expect(requests).toHaveLength(1));
    await new Promise(resolve => setImmediate(resolve));
    expect(model()).toBe("second"); expect(context()).toBe("Max · 1M");
    requests[0]!.complete();
    if (fail) {
      await vi.waitFor(() => expect(model()).toBe("first"));
      expect(get(".session-settings-picker").textContent).toContain("模型不可用");
      expect(get(".session-compose-model").textContent).toBe("first");
      expect(requests).toHaveLength(1);
      get('[data-model="first"]').click();
      expect(context()).toBe("标准 · 256K");
    } else {
      await vi.waitFor(() => expect(settings.context).toBe("second__max"));
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({setting:"model",value:"second",selection:{context:"second__max"}});
      expect(model()).toBe("second");
      expect(context()).toBe("Max · 1M");
    }
  } finally { releaseRead?.(); requests.forEach(request=>request.complete()); f.document.body.replaceChildren(); }
});

test("shows the live queue instead of generic waiting and submits only the final Provider selection on dismissal", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const providers = ["home","slow","cloud"].map(id => ({id}));
  const models = (name:string) => [name,name+"-alt"].map(id => ({id,loadPercent:123,
    supportedReasoningEfforts:id === "cloud" ? [{value:"medium"}] : [{value:"high"},{value:"low"}]}));
  const changes: unknown[] = [];
  let release: (()=>void) | undefined;
  const f = client(null,"",workspace+"&task=chat-task&pane=chat",async (url,init)=>({ok:true,json:async()=>{
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task:{id:"chat-task",agent:"codex",provider:"home",model:"home",status:"running",project:{root:"/project"},workspace},
      head:"active",turns:[{id:"active",status:"running",prompt:"Test",timeline:[{kind:"system",id:"queue",text:"模型排队中"}],
        modelQueue:{id:"queue",label:"模型排队中 · 第 85 位",startedAt:Date.now()-85_000}}]};
    if (url.pathname === base+"/task-settings") {
      if (init?.body) changes.push(JSON.parse(String(init.body)));
      return {agent:"codex",provider:"home",providers,model:"home",models:models("home"),thinking:"low",reasoningOptions:[]};
    }
    if (url.pathname === base+"/draft-settings") {
      const provider = url.searchParams.get("provider")!;
      if (provider === "slow") await new Promise<void>(resolve=>{ release=resolve; });
      return {provider,providers,models:models(provider)};
    }
    return {groups:[],entries:[]};
  }}),"/project",undefined,base);
  const get = (selector:string) => f.document.querySelector<HTMLButtonElement>(selector)!;
  const pick = (provider:number) => {
    get('[data-settings-submenu="provider"]').click();
    get('[data-setting="provider"] button:nth-child('+provider+')').click();
  };
  try {
    await vi.waitFor(()=>expect(get('.session-pending-output')?.textContent).toContain("第 85 位"));
    expect(get('.session-timeline').textContent).not.toContain("等待 Agent 输出");
    expect(get('.session-timeline').textContent?.match(/模型排队中/g)).toHaveLength(1);
    get(".session-compose-model").click();
    await vi.waitFor(()=>expect(get('[data-model="home"]')).not.toBeNull());
    pick(2);
    await vi.waitFor(()=>expect(release).toBeDefined());
    pick(3);
    await vi.waitFor(()=>expect(get('[data-model="cloud-alt"]')).not.toBeNull());
    get('[data-model="cloud-alt"]').click();
    get('[data-settings-submenu="thinking"]').click();
    expect(get('[data-setting="thinking"] [aria-pressed=true]').textContent).toContain("low");
    get('[data-setting="thinking"] button:first-child').click();
    release!();
    await new Promise(resolve=>setImmediate(resolve));
    expect(get('[data-model="cloud-alt"]').getAttribute("aria-pressed")).toBe("true");
    expect(get(".session-settings-picker").hidden).toBe(false);
    expect(changes).toEqual([]);
    get(".session-composer textarea").dispatchEvent(new f.document.defaultView!.Event("pointerdown",{bubbles:true}));
    await vi.waitFor(()=>expect(changes).toEqual([{task:"chat-task",setting:"provider",value:"cloud",selection:{model:"cloud-alt",thinking:"high"}}]));
  } finally { release?.(); f.document.body.replaceChildren(); }
});

test("opens toolbar model and thinking menus, saves to the task and dismisses outside", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const changes: Array<{task:string;setting:string;value:string}> = [];
  const reasoningOptions = [{value:"high"},{value:"medium"},{value:"ultra"},{value:"custom-effort"}];
  const models = [{id:"compact",displayName:"Compact"},{id:"balanced",displayName:"Balanced"}]
    .map(model=>({...model,defaultReasoningEffort:"high",supportedReasoningEfforts:reasoningOptions}));
  const settings = {model:"compact",thinking:undefined,models,reasoningOptions};
  const f = client(null, "", workspace+"&task=chat-task&pane=chat", async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/tasks") return {groups:[]};
    if (url.pathname === base+"/task") return {task:{id:"chat-task",title:"Chat task",agent:"codex",model:settings.model,thinking:settings.thinking,project:{root:"/project"},workspace},turns:[]};
    if (url.pathname === base+"/draft-settings") return {model:settings.model,models};
    if (url.pathname === base+"/task-settings") {
      if (init?.method === "POST") {
        const change = JSON.parse(String(init.body)); changes.push(change);
        Object.assign(settings,{[change.setting]:change.value});
      }
      return settings;
    }
    return {entries:[],total:0,page:0,totalPages:1};
  }}),"/project",undefined,base);
  try {
    const {document} = f;
    const model = () => document.querySelector<HTMLButtonElement>(".session-compose-model")!;
    await vi.waitFor(() => expect(model()?.disabled).toBe(false));
    const thinking = document.querySelector<HTMLButtonElement>(".session-compose-thinking")!;
    await vi.waitFor(() => expect(thinking.textContent).toBe("high"));
    model().click();
    const menu = document.getElementById(model().getAttribute("aria-controls")!)!;
    expect(model().getAttribute("aria-expanded")).toBe("true");
    await vi.waitFor(() => expect(menu.querySelector('[aria-pressed="true"] span')?.textContent).toBe("Compact"));
    const balanced = [...menu.querySelectorAll<HTMLButtonElement>(".session-settings-option")].find(button => button.textContent === "Balanced")!;
    const select = Object.assign(new document.defaultView!.Event("keydown",{bubbles:true,cancelable:true}),{key:"Enter"});
    balanced.dispatchEvent(select);
    expect(select.defaultPrevented).toBe(true);
    expect(menu.hidden).toBe(false);
    expect(changes).toEqual([]);
    model().click();
    await vi.waitFor(() => expect(menu.hidden).toBe(true));
    expect(model().textContent).toBe("balanced");
    await vi.waitFor(() => expect(changes).toEqual([{task:"chat-task",setting:"model",value:"balanced"}]));

    model().click();
    const effortEntry = '[data-settings-submenu="thinking"]';
    await vi.waitFor(() => expect(menu.querySelector(effortEntry)).not.toBeNull());
    const section = menu.querySelector(".session-settings-navigation")!.lastElementChild!;
    expect(section.matches(effortEntry)).toBe(true);
    expect(menu.querySelector('[data-setting="thinking"]')).toBeNull();
    const key = (value: string) => Object.assign(new document.defaultView!.Event("keydown",{bubbles:true,cancelable:true}),{key:value});
    const openEffort = key("ArrowRight");
    section.dispatchEvent(openEffort);
    expect(openEffort.defaultPrevented).toBe(true);
    expect(menu.querySelector('[data-setting="model"]')).toBeNull();
    expect(menu.querySelector(".session-settings-back")?.textContent).toBe("思考强度");
    const selectedEffort = menu.querySelector('[data-setting="thinking"] [aria-pressed="true"]')!;
    expect(selectedEffort.textContent).toBe("高 · high✓");
    expect([...menu.querySelectorAll('[data-setting="thinking"] button > span:first-child')].map(option => option.textContent))
      .toEqual(["高 · high","中 · medium","超高 · ultra","custom-effort"]);
    selectedEffort.dispatchEvent(key("ArrowLeft"));
    expect(menu.hidden).toBe(false);
    menu.querySelector<HTMLButtonElement>(effortEntry)!.click();
    menu.querySelector<HTMLButtonElement>('[data-setting="thinking"] button:nth-child(2)')!.click();
    expect(menu.hidden).toBe(false);
    expect(changes).toHaveLength(1);
    menu.dispatchEvent(key("Escape"));
    await vi.waitFor(() => expect(menu.hidden).toBe(true));
    await vi.waitFor(() => expect(changes.at(-1)).toEqual({task:"chat-task",setting:"thinking",value:"medium"}));
    expect(thinking.textContent).toBe("medium");
    thinking.click();
    await vi.waitFor(() => expect(menu.querySelector('[aria-pressed="true"] span')?.textContent).toBe("中 · medium"));
    expect(menu.getAttribute("aria-label")).toBe("选择思考强度");
    document.querySelector(".session-composer textarea")!.dispatchEvent(new document.defaultView!.Event("pointerdown",{bubbles:true}));
    expect(menu.hidden).toBe(true);
    expect(thinking.getAttribute("aria-expanded")).toBe("false");
  } finally { f.document.body.replaceChildren(); }
});

test("omits redundant running turn labels while retaining warnings and other states", async () => {
  const base = '/workspace-app', workspace = 'http://localhost/workspace/token?path=/project';
  const task = {id:'task-a',title:'Task',status:'running',project:{name:'project',root:'/project'},workspace};
  const turns = ['completed','running','tool_running','failed','cancelled','waiting_for_approval','starting'].map(status => ({
    id:status,status,prompt:'Prompt',timeline:[],
  }));
  const f = client(null,'',workspace+'&task=task-a&pane=chat',async url => {
    const json = (value: unknown) => ({ok:true,json:async () => value});
    if (url.pathname === base+'/session') return json({csrf:'test-grant'});
    if (url.pathname === base+'/tasks') return json({groups:[]});
    if (url.pathname === base+'/task') return json({task,head:'warnings',turns:[...turns,
      {id:'warnings',status:'running',summary:true,delivered:false,prompt:'Prompt',timeline:[]}]});
    return json({entries:[],total:0,page:0,totalPages:1});
  },'/project',undefined,base);
  try {
    await vi.waitFor(() => expect(f.document.querySelector('[data-turn=running]')).not.toBeNull());
    const header = (id: string) => f.document.querySelector<HTMLElement>(`[data-turn=${id}] .session-turn-meta`)!;
    for (const id of ['completed','starting','running','tool_running']) {
      expect(header(id).textContent).toBe('');
      expect(header(id).hidden).toBe(true);
    }
    for (const [id,label] of [['failed','失败'],['cancelled','已停止'],['waiting_for_approval','等待确认'],
      ['warnings','仅有摘要 · 飞书待投递']] as const) {
      expect(header(id).textContent).toBe(label);
      expect(header(id).hidden).toBe(false);
    }
  } finally { f.document.body.replaceChildren(); }
});

test.each(["send","steer"])("moves a bottom-pinned draft and its history together on %s", async action => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const status = action === "steer" ? "running" : "completed";
  const task = {id:"task-a",title:"Task",status,project:{root:"/project"},workspace};
  const turn = {id:"past",status,prompt:"Previous turn",timeline:[]};
  const f = client(null,"",workspace+"&task=task-a&pane=chat", async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,head:turn.id,headStatus:status,turns:[turn]};
    if (url.pathname === base+"/operation") return {status:"accepted"};
    return {groups:[]};
  }}),"/project",undefined,base);
  const {document} = f, window = document.defaultView!, prototype = window.HTMLElement.prototype;
  const originalAnimate = prototype.animate, bounds = prototype.getBoundingClientRect;
  try {
    await vi.waitFor(() => expect(document.querySelector("[data-turn=past]")).not.toBeNull());
    const body = document.querySelector<HTMLElement>(".session-chat-body")!;
    const timeline = body.querySelector<HTMLElement>(".session-timeline")!;
    const editor = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const composer = editor.closest("form")!;
    const submit = (text:string) => {
      editor.value = text;
      editor.dispatchEvent(new window.Event("input"));
      composer.dispatchEvent(new window.Event("submit",{cancelable:true}));
    };
    const animations: {node:HTMLElement;frames:Keyframe[];timing:KeyframeAnimationOptions;cancel:ReturnType<typeof vi.fn>;onfinish?:()=>void}[] = [];
    prototype.animate = function(this:HTMLElement,frames:Keyframe[],timing:KeyframeAnimationOptions) {
      const animation = {node:this,frames,timing,cancel:vi.fn()};
      animations.push(animation);
      return animation as unknown as Animation;
    } as HTMLElement["animate"];
    let growth = 0;
    Object.defineProperties(body,{
      clientHeight:{value:400},scrollTop:{value:600,writable:true},
      scrollHeight:{get:() => 1000+growth+120*(body.querySelectorAll(".session-user-row").length-1)},
    });
    prototype.getBoundingClientRect = function(this:HTMLElement) {
      if (this === timeline) return {top:-body.scrollTop} as DOMRect;
      if (this === composer) return {top:editor.value.endsWith("\n") ? 300 : editor.value ? 500 : 535,left:10} as DOMRect;
      if (this.matches(".session-message.user")) return {top:350,left:180,height:80} as DOMRect;
      return bounds.call(this);
    };
    document.querySelector<HTMLButtonElement>(".session-jump")!.click();
    // A streaming reply can grow before its resize observer restores the bottom.
    if (action === "steer") growth = 24;
    submit("New draft");
    const bubble = [...body.querySelectorAll(".session-message.user")].at(-1)!;
    expect(bubble.textContent).toBe("New draft");
    expect(Boolean(bubble.closest("[data-turn=past]"))).toBe(action === "steer");
    const slide = animations.find(item => item.node === timeline)!;
    const outgoing = animations.find(item => item.node === bubble)!;
    expect(slide.frames[0]?.transform).toBe(`translateY(${120+growth}px)`);
    expect(outgoing.frames[0]?.transform).toBe(`translate(-167px,${32-growth}px)`);
    expect(slide.timing).toEqual(outgoing.timing);
    expect(body.scrollTop).toBe(720+growth);
    // At 2x, the scroll position can shift by half a CSS pixel during layout.
    body.scrollTop -= .5;
    body.onscroll?.(new window.Event("scroll"));
    expect(body.hasAttribute("data-sending")).toBe(true);
    // The rounded heights can also report a smaller maximum than the true offset.
    growth -= 1;
    body.onscroll?.(new window.Event("scroll"));
    expect(body.hasAttribute("data-sending")).toBe(true);
    if (action === "send") slide.onfinish!();
    else {
      body.scrollTop = 420;
      body.onscroll?.(new window.Event("scroll"));
      expect(body.scrollTop).toBe(420);
    }
    expect(body.hasAttribute("data-sending")).toBe(false);
    expect(animations.every(item => item.cancel.mock.calls.length === 1)).toBe(true);
    animations.length = 0;
    if (action === "send") {
      submit("Trimmed draft\n");
      expect(animations[0]?.node.textContent).toBe("Trimmed draft");
      animations[0]!.onfinish!();
      animations.length = 0;
      Object.defineProperty(window,"matchMedia",{value:() => ({matches:true})});
    }
    submit("Without motion");
    expect(animations).toHaveLength(0);
  } finally {
    f.document.body.replaceChildren();
    prototype.animate = originalAnimate;
    prototype.getBoundingClientRect = bounds;
  }
});

test("mobile chat loads a restored file only after opening Files", async () => {
  const url = "http://localhost/workspace/token?path=/project&pane=chat&entry=large.ts";
  const f = client(null,"",url,async url => {
    const api = url.searchParams.get("api");
    const data = api === "file" ? {html:"<pre>file after opening</pre>"} : {entries:[],page:0,total:0,totalPages:1};
    return {ok:true,json:async () => data};
  },"/project",undefined,undefined,undefined,true,undefined,390);
  try {
    const previews = () => f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "file");
    expect(previews()).toHaveLength(0);
    expect(f.fileEvents).toHaveLength(0);
    f.document.querySelector<HTMLButtonElement>('button[data-pane="files"]')!.click();
    await vi.waitFor(() => expect(f.files.querySelector(".content-body")?.textContent).toContain("file after opening"));
    expect(previews()).toHaveLength(1);
    expect(f.fileEvents).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
});

test("mobile chat defers older history, resumes from a fresh snapshot and rejects stale patches", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = { id:"mobile",title:"Mobile",status:"running",project:{name:"project",root:"/project"},workspace };
  const value = (label:string) => ({task,turn:{id:"live",status:"running",prompt:"hello",timeline:[],
    answer:{html:"<p>" + "work ".repeat(500) + label + "</p>"}}});
  const ok = (data:unknown) => ({ok:true,json:async () => data});
  const focus: {initial?:boolean}[] = [];
  const f = client(null,"",workspace+"&task=mobile&pane=chat",async (url,init) => {
    if (url.pathname === base+"/session") return ok({csrf:"test"});
    if (url.pathname === base+"/tasks") return ok({groups:[]});
    if (url.pathname === base+"/focus") focus.push(JSON.parse(String(init?.body)));
    if (url.pathname === base+"/task" || url.pathname === base+"/focus")
      return ok({task,head:"live",turns:[value(focus.length > 1 ? "resumed" : "first").turn],version:1,more:true});
    return ok({entries:[],total:0,page:0,totalPages:1});
  },"/project",undefined,base,undefined,true,undefined,390);
  try {
    const {document} = f;
    const body = () => document.querySelector("[data-turn=live]")?.textContent;
    await vi.waitFor(() => expect(body()).toContain("first"));
    const stream = f.eventSources[0]!;
    expect(stream.url.searchParams.get("delta")).toBe("1");
    await stream.emit("sync",{});
    await vi.waitFor(() => expect(focus).toHaveLength(1));
    const packet = {taskId:task.id,generation:1};
    await stream.emit("tail",{...packet,value:{...value("first"),queued:0,queuedPrompts:[]}},2);
    await stream.emit("heartbeat",{},3);
    const patch = workspaceTailEdit(JSON.stringify(value("first")), JSON.stringify(value("updated")));
    await stream.emit("tail",{...packet,base:2,patch},4);
    await vi.waitFor(() => expect(body()).toContain("updated"));
    await new Promise(resolve => setTimeout(resolve,450));
    expect(f.fetcher.mock.calls.some(([url]) => url.searchParams.has("before"))).toBe(false);
    const hide = (hidden:boolean) => {
      Object.defineProperty(document,"hidden",{configurable:true,value:hidden});
      document.dispatchEvent(new document.defaultView!.Event("visibilitychange"));
    };
    hide(true);
    await stream.emit("tail",{...packet,value:value("stale")},5);
    expect(body()).toContain("updated");
    hide(false);
    await vi.waitFor(() => expect(f.eventSources).toHaveLength(2));
    const resumed = f.eventSources[1]!;
    await resumed.emit("sync",{});
    await vi.waitFor(() => expect(body()).toContain("resumed"));
    expect(focus.at(-1)?.initial).toBe(true);
    await resumed.emit("tail",{...packet,base:2,patch},5);
    await vi.waitFor(() => expect(f.eventSources).toHaveLength(3));
    expect(body()).toContain("resumed");
  } finally { f.document.body.replaceChildren(); }
});

test("shows outgoing messages immediately and retries only the failed bubble with the original request ID", async () => {
  const base = '/workspace-app', workspace = 'http://localhost/workspace/token?path=/project';
  const task = { id: 'chat-task', title: 'Chat task', status: 'ready', project: { name: 'project', root: '/project' }, workspace };
  const posts: { url: URL; payload: { request: string; task: string; text: string }; resolve: (result: WorkspaceResponse) => void; reject: (error: Error) => void }[] = [];
  const ok = (value: unknown) => ({ ok: true, json: async () => value });
  const reply = { id: 'original', status: 'completed', prompt: 'Earlier message', timeline: [] };
  const f = client(null, '', workspace+'&task=chat-task&pane=chat', async (url, init) => {
    if (url.pathname === base+'/session') return ok({ csrf: 'test-grant' });
    if (url.pathname === base+'/tasks') return ok({ groups: [] });
    if (url.pathname === base+'/task' || url.pathname === base+'/focus') return ok({ task, turns: [reply], head: reply.id, version: 1 });
    if (url.pathname === base+'/operation') {
      if (init?.method === 'POST') return new Promise((resolve, reject) => posts.push({ url, payload: JSON.parse(String(init.body)), resolve, reject }));
      return { ok: false, status: 404, json: async () => ({ error: 'Operation not found' }) };
    }
    return ok({ entries: [], total: 0, page: 0, totalPages: 1 });
  }, '/project', undefined, base);
  try {
    const { document } = f;
    await vi.waitFor(() => expect(document.querySelector('[data-turn=original]')).not.toBeNull());
    await f.eventSources[0]!.emit('sync');
    await vi.waitFor(() => expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+'/focus')).toBe(true));
    const editor = document.querySelector<HTMLTextAreaElement>('.session-composer textarea')!;
    const type = (text: string) => { editor.value = text; editor.dispatchEvent(new document.defaultView!.Event('input')); };
    const submit = () => editor.closest('form')!.dispatchEvent(new document.defaultView!.Event('submit', { cancelable: true }));
    const bubbles = () => [...document.querySelectorAll('.session-message.user .session-message-text')].slice(1).map(node => node.textContent);
    const statusBar = document.querySelector<HTMLElement>('.session-operation')!;
    type('Same text'); submit();
    expect(editor.value).toBe('');
    expect(bubbles()).toEqual(['Same text']);
    expect(document.querySelector('.session-outbox time')?.getAttribute('datetime')).toBeTruthy();
    expect(document.querySelector('.session-outbox .session-message.user + .session-prompt-meta > .session-prompt-time')).not.toBeNull();
    expect(document.querySelector('.session-outbox .session-message.user time')).toBeNull();
    expect(document.querySelector('.session-outbox .session-pending-output')?.textContent).toBe('正在发送');
    expect(document.querySelector<HTMLElement>('.session-run-status')?.hidden).toBe(false);
    expect(statusBar.hidden).toBe(true);
    expect(document.querySelector('.session-send-retry')).toBeNull();
    type('Same text'); submit();
    expect(bubbles()).toEqual(['Same text', 'Same text']);
    expect(posts).toHaveLength(2);
    expect(posts[0]!.payload.request).not.toBe(posts[1]!.payload.request);
    type('A different draft');
    await f.eventSources[0]!.emit('tail', { taskId: task.id, generation: 1, value: {
      task, parent: reply.id, turn: { ...reply, id: 'sent', status: 'running', startedAt: 1_700_000_000_000, prompt: 'Same text', promptRequestId: posts[0]!.payload.request },
    } }, 2);
    await vi.waitFor(() => expect(document.querySelectorAll('.session-outbox .session-message.user').length).toBe(1));
    expect(bubbles()).toEqual(['Same text', 'Same text']);
    expect(document.querySelector('[data-turn=sent] time')?.getAttribute('datetime')).toBe('2023-11-14T22:13:20.000Z');
    expect(document.querySelector('[data-turn=sent] .session-pending-output')?.textContent).toBe('等待 Agent 输出');
    posts[0]!.reject(new Error('Acknowledgement lost after SSE'));
    posts[1]!.reject(new Error('Connection dropped before delivery'));
    await vi.waitFor(() => expect(document.querySelectorAll('.session-send-retry').length).toBe(1));
    expect(posts).toHaveLength(2);
    expect(statusBar.hidden).toBe(true);
    expect(editor.value).toBe('A different draft');
    const retry = document.querySelector<HTMLButtonElement>('.session-send-retry')!;
    expect(retry.getAttribute('aria-label')).toBe('重试发送');
    expect(retry.closest('.session-outbox')).not.toBeNull();
    retry.click(); retry.click();
    expect(posts).toHaveLength(3);
    expect(posts[2]!.url.searchParams.get('retry')).toBe('1');
    expect(posts[2]!.payload).toEqual(posts[1]!.payload);
    expect(document.querySelector('.session-send-retry')).toBeNull();
    posts[2]!.resolve(ok({ status: 'accepted' }));
    await f.eventSources[0]!.emit('tail', { taskId: task.id, generation: 1, value: {
      task, turn: { ...reply, id: 'sent', status: 'running', prompt: 'Same text', promptRequestId: posts[0]!.payload.request,
        timeline: [{ kind: 'user', id: 'steer', text: 'Same text', requestId: posts[1]!.payload.request, startedAt: 1_700_000_010_000 }] },
    } }, 3);
    expect(bubbles()).toEqual(['Same text', 'Same text']);
    expect(document.querySelector('.session-outbox')!.children).toHaveLength(0);
    expect([...document.querySelectorAll('[data-turn=sent] .session-message.user + .session-prompt-meta > .session-prompt-time')].map(time=>time.getAttribute('datetime')))
      .toEqual(['2023-11-14T22:13:20.000Z','2023-11-14T22:13:30.000Z']);
    expect(editor.value).toBe('A different draft');
    expect(statusBar.hidden).toBe(true);
    await f.eventSources[0]!.emit('tail', { taskId: task.id, generation: 1, value: {
      task, turn: { ...reply, id: 'sent', status: 'running', prompt: 'Same text', hasDetails: true, fileChangeCount: 1,
        timeline: [{ kind: 'reasoning', id: 'reasoning', text: 'Checking' }] },
    } }, 4);
    expect(document.querySelector('[data-turn=sent] .session-pending-output')).toBeNull();
    const thinking = document.querySelector('[data-turn=sent] .session-thinking-progress')!;
    expect(thinking.previousElementSibling?.textContent).toBe('Checking');
    expect(thinking.nextElementSibling?.querySelector('summary')?.textContent).toBe('文件变更 · 1');
    const summary = thinking.previousElementSibling!;
    expect(summary.querySelector('.session-tool-icon')).not.toBeNull();
    expect(summary.querySelector('summary')).toBeNull();
    const updateThinking = async (version:number,title:string,html?:string) => await f.eventSources[0]!.emit('tail', {
      taskId:task.id,generation:1,value:{task,turn:{...reply,id:'sent',status:'running',prompt:'Same text',
        timeline:[{kind:'reasoning',id:'reasoning',title,detail:html ? {html} : undefined}] }},
    },version);
    await updateThinking(5,'Reading fixtures','<p>Inspect the existing source.</p>');
    const disclosure = summary.querySelector<HTMLDetailsElement>('details')!;
    expect(disclosure.open).toBe(false);
    disclosure.querySelector('summary')!.dispatchEvent(new document.defaultView!.Event('click',{bubbles:true,cancelable:true}));
    expect(disclosure.open).toBe(true);
    await updateThinking(6,'Reading tests','<p>Trace the updated fixture.</p>');
    expect(summary.querySelector('details') === disclosure).toBe(true);
    expect(disclosure.open).toBe(true);
    expect(disclosure.querySelector('.session-execution-title')?.textContent).toBe('Reading tests');
    expect(disclosure.querySelector('.markdown-body')?.textContent).toBe('Trace the updated fixture.');
    await updateThinking(7,'Checking output');
    expect(summary.querySelector('summary')).toBeNull();
    await updateThinking(8,'Checking output','<p>Reported summary details.</p>');
    expect(summary.querySelector<HTMLDetailsElement>('details')?.open).toBe(true);
  } finally { f.document.body.replaceChildren(); }
});

test("external Codex chat offers retry and fork without replaying a blocked draft", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const sends: unknown[] = [];
  let occupied = true, branch = false;
  const f = client(null,"",workspace+"&task=app_a",async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/tasks") return json({groups:[]});
    if (url.pathname === base+"/task") {
      branch = url.searchParams.get("task") === "branch";
      return json({task:{id:branch?"branch":"app_a",title:"Task",external:!branch,codexChat:true,project:{name:"project",root:"/project"},workspace},turns:[]});
    }
    if (url.pathname === base+"/chat-access") return json(init?.method==="POST" ? {id:"branch"} : {occupied:!branch && occupied});
    if (url.pathname === base+"/operation") {
      sends.push(JSON.parse(String(init?.body)));
      return json({status:"failed",occupied:true});
    }
    return json({entries:[],total:0,page:0,totalPages:1});
  },"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    const lock = () => document.querySelector<HTMLElement>(".session-chat-lock");
    const input = () => document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    await vi.waitFor(() => expect(lock()?.hidden).toBe(false));
    expect(input().disabled).toBe(true);
    occupied = false;
    lock()!.querySelector("button")!.click();
    await vi.waitFor(() => expect(input().disabled).toBe(false));
    input().value = "Draft"; input().dispatchEvent(new window.Event("input"));
    input().closest("form")!.dispatchEvent(new window.Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(lock()?.hidden).toBe(false));
    expect(sends).toMatchObject([{action:"send",task:"app_a",text:"Draft"}]);
    expect(input().value).toBe("Draft");
    lock()!.querySelectorAll("button")[1]!.click();
    await vi.waitFor(() => expect(branch && !input().disabled).toBe(true));
    expect(input().value).toBe("Draft");
    expect(sends).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
});

test("sends and steers through the same composer while keeping the queue and stale drafts explicit", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const posts: Array<{action:string;turn?:string;text:string}> = [];
  const f = client(null,"",workspace+"&task=task-a",async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/tasks") return json({groups:[]});
    if (url.pathname === base+"/task") return json({task:{id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace},
      head:"running-turn",headStatus:"running",turns:[]});
    if (url.pathname === base+"/operation") {
      posts.push(JSON.parse(String(init?.body)));
      return json(posts.at(-1)?.text === "Late message" ? {status:"stale", message:"原轮次已结束。"} : {status:"accepted"});
    }
    return json({entries:[],total:0,page:0,totalPages:1});
  },"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    const input = () => document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const type = (text: string) => { input().value = text; input().dispatchEvent(new window.Event("input")); };
    await vi.waitFor(() => expect(document.querySelector(".session-composer .session-primary")?.getAttribute("aria-label")).toBe("追加到当前轮次"));
    const send = document.querySelector<HTMLButtonElement & {tooltipDetail():string}>(".session-composer .session-primary")!;
    expect(send.getAttribute("data-tooltip-detail-shortcut")).toBe("Control+Enter Meta+Enter Alt+Enter");
    expect(send.tooltipDetail()).toBe("发送排队消息");
    type("Steer via Send");
    input().closest("form")!.dispatchEvent(new window.Event("submit",{cancelable:true}));
    const pressEnter = (modifiers: object = {}) => input().dispatchEvent(Object.assign(new window.Event("keydown",{cancelable:true}),{key:"Enter",...modifiers}));
    type("Steer via shortcut"); pressEnter();
    type("Next turn Ctrl"); pressEnter({ctrlKey:true});
    type("Next turn Cmd"); pressEnter({metaKey:true});
    type("Next turn Alt"); pressEnter({altKey:true});
    type("/queue\nNext turn slash\n  Keep indentation"); pressEnter();
    type("  /QU Next turn prefix");
    input().closest("form")!.dispatchEvent(new window.Event("submit",{cancelable:true}));
    type("/queueing is ordinary text"); pressEnter();
    type("/q  "); expect(send.disabled).toBe(true); pressEnter();
    type("Draft line");
    expect(pressEnter({shiftKey:true})).toBe(true);
    expect(pressEnter({ctrlKey:true,isComposing:true})).toBe(true);
    expect(pressEnter({altKey:true,isComposing:true})).toBe(true);
    expect(input().value).toBe("Draft line");
    type("Late message");
    input().closest("form")!.dispatchEvent(new window.Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(document.querySelector('[aria-label="恢复到输入框"]')).not.toBeNull());
    expect(posts.map(({action,turn,text})=>({action,turn,text}))).toEqual([
      {action:"steer",turn:"running-turn",text:"Steer via Send"},
      {action:"steer",turn:"running-turn",text:"Steer via shortcut"},
      {action:"queue",turn:undefined,text:"Next turn Ctrl"},
      {action:"queue",turn:undefined,text:"Next turn Cmd"},
      {action:"queue",turn:undefined,text:"Next turn Alt"},
      {action:"queue",turn:undefined,text:"Next turn slash\n  Keep indentation"},
      {action:"queue",turn:undefined,text:"Next turn prefix"},
      {action:"steer",turn:"running-turn",text:"/queueing is ordinary text"},
      {action:"steer",turn:"running-turn",text:"Late message"},
    ]);
    document.querySelector<HTMLButtonElement>('[aria-label="恢复到输入框"]')!.click();
    expect(input().value).toBe("Late message");
    expect(posts).toHaveLength(9);
  } finally { f.document.body.replaceChildren(); }
});

test.each(['ack-first','stream-first'])("keeps queued submissions in the queue through %s confirmation and sends directly after completion", async order => {
  const base = '/workspace-app', workspace = 'http://localhost/workspace/token?path=/project';
  const task = {id:'task-a',title:'Task',status:'running',project:{name:'project',root:'/project'},workspace,
    queuedPrompts:[] as {id:string;text:string}[]};
  const original = {id:'turn-a',status:'running',prompt:'Earlier',timeline:[],promptRequestId:undefined as string | undefined,final:false};
  let turns = [original];
  const posts: {payload:{request:string;action:string;text:string};resolve:(value:WorkspaceResponse)=>void}[] = [];
  const json = (value: unknown) => ({ok:true,json:async () => value});
  const f = client(null,'',workspace+'&task=task-a&pane=chat',async (url,init) => {
    if (url.pathname === base+'/session') return json({csrf:'test-grant'});
    if (url.pathname === base+'/tasks') return json({groups:[]});
    if (url.pathname === base+'/task' || url.pathname === base+'/focus')
      return json({task,head:turns.at(-1)!.id,headStatus:turns.at(-1)!.status,turns});
    if (url.pathname === base+'/operation') return new Promise(resolve => posts.push({payload:JSON.parse(String(init?.body)),resolve}));
    return json({entries:[],total:0,page:0,totalPages:1});
  },'/project',undefined,base);
  try {
    const {document} = f, Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector('[data-turn=turn-a]')).not.toBeNull());
    const app = document.querySelector('agentbot-workspace') as HTMLElement & {sessions:{applyTail(value:unknown):void}};
    const input = document.querySelector<HTMLTextAreaElement>('.session-composer textarea')!;
    const submit = (text: string, modifiers: object = {ctrlKey:true}) => {
      input.value = text; input.dispatchEvent(new Event('input'));
      input.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'Enter',...modifiers}));
    };
    submit('Queued message');
    const queue = document.querySelector<HTMLElement>('.session-prompt-queue')!, row = queue.firstElementChild;
    expect(queue.hidden).toBe(false);
    expect(row?.querySelector('.session-queued-prompt')?.textContent).toBe('Queued message');
    expect(row?.querySelector<HTMLButtonElement>('.session-queue-edit')?.disabled).toBe(true);
    expect(document.querySelector('.session-outbox')!.children).toHaveLength(0);
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    const request = posts[0]!.payload.request;
    expect(posts[0]!.payload.action).toBe('queue');
    const confirm = () => {
      task.queuedPrompts = [{id:'workspace:'+request,text:'Queued message'}];
      app.sessions.applyTail({task,turn:original});
    };
    if (order === 'stream-first') confirm();
    posts[0]!.resolve(json({status:'accepted',queued:true}));
    if (order === 'ack-first') {
      await vi.waitFor(() => expect(f.fetcher.mock.calls.filter(([url]) => url.pathname === base+'/task').length).toBeGreaterThan(1));
      expect(queue.firstElementChild).toBe(row);
      expect(queue.hidden).toBe(false);
      confirm();
    }
    expect(queue.children).toHaveLength(1);
    expect(queue.firstElementChild).toBe(row);
    expect(row?.querySelector<HTMLButtonElement>('.session-queue-edit')?.disabled).toBe(false);
    expect(document.querySelector('.session-outbox')!.children).toHaveLength(0);

    const queued = {...original,id:'queued-turn',prompt:'Queued message',promptRequestId:request};
    task.queuedPrompts = []; turns = [original,queued];
    app.sessions.applyTail({task,parent:original.id,turn:queued});
    expect(queue.hidden).toBe(true);
    expect(document.querySelector('[data-turn=queued-turn] .session-message-text')?.textContent).toBe('Queued message');
    const completed = {...queued,status:'completed',final:true}; turns = [original,completed];
    app.sessions.applyTail({task,turn:completed});
    expect(document.querySelector('.session-composer .session-primary')?.getAttribute('data-tooltip-detail-shortcut')).toBe('Control+Enter Meta+Enter Alt+Enter');
    submit('Idle message',{altKey:true});
    expect(queue.hidden).toBe(true);
    expect(document.querySelector('.session-outbox .session-message-text')?.textContent).toBe('Idle message');
    await vi.waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.payload.action).toBe('send');
    posts[1]!.resolve(json({status:'accepted'}));
  } finally { f.document.body.replaceChildren(); }
});

test.each(["turn","steer","reduced"])("moves the draft to the queue and its matching message to chat once (%s)", async mode => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",status:"running",project:{name:"project",root:"/project"},workspace};
  const turn = {id:"turn-a",status:"running",prompt:"Previous",timeline:[]};
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,head:turn.id,headStatus:turn.status,turns:[turn]};
    if (url.pathname === base+"/operation") return {status:"accepted",queued:true};
    return {groups:[]};
  }}),"/project",undefined,base);
  const {document} = f, window = document.defaultView!, prototype = window.HTMLElement.prototype;
  const animate = prototype.animate, bounds = prototype.getBoundingClientRect;
  try {
    await vi.waitFor(() => expect(document.querySelector("[data-turn=turn-a]")).not.toBeNull());
    const app = document.querySelector("agentbot-workspace") as HTMLElement & {sessions:{
      applyTail(value:unknown):void;queueRows:Map<string,unknown>;connected:boolean;
    }};
    app.sessions.connected = true;
    const body = document.querySelector<HTMLElement>(".session-chat-body")!;
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const list = document.querySelector<HTMLElement>(".session-prompt-queue")!;
    Object.defineProperties(body,{clientHeight:{value:400},scrollHeight:{value:400},scrollTop:{value:0,writable:true}});
    Object.defineProperty(window,"matchMedia",{value:(query:string)=>({matches:mode==="reduced" && query.includes("reduced-motion")}),configurable:true});
    prototype.getBoundingClientRect = function(this:HTMLElement) {
      if (this === input) return {left:10,top:490} as DOMRect;
      if (this === list) return {top:460,bottom:490} as DOMRect;
      if (this.matches(".session-queued-prompt")) return {left:45,top:465,height:20} as DOMRect;
      if (this.matches(".session-message.user")) return {left:185,top:320,height:60} as DOMRect;
      if (this.matches(".session-timeline")) return {top:0} as DOMRect;
      return bounds.call(this);
    };
    const motions: {node:HTMLElement;frames:Keyframe[]}[] = [];
    prototype.animate = function(this:HTMLElement,frames:Keyframe[]) {
      motions.push({node:this,frames});
      return {cancel:vi.fn()} as unknown as Animation;
    } as HTMLElement["animate"];
    input.value = "Queued"; input.dispatchEvent(new window.Event("input"));
    input.dispatchEvent(Object.assign(new window.Event("keydown",{cancelable:true}),{key:"Enter",ctrlKey:true}));
    const [id] = app.sessions.queueRows.keys(), request = id!.slice("workspace:".length);
    if (mode !== "reduced") expect(motions.find(m=>m.node===list)?.frames[0]?.transform).toBe("translateY(34px)");
    const count = motions.length;
    app.sessions.applyTail({turn,queuedPrompts:[{id,text:"Queued",revision:"saved"}]});
    expect(motions).toHaveLength(count);
    const next = mode === "steer"
      ? {...turn,timeline:[{kind:"user",id:"steer",requestId:request,text:"Queued"}]}
      : {...turn,id:"pending_queued",prompt:"Queued",promptRequestId:request};
    app.sessions.applyTail({turn:next,parent:turn.id,queuedPrompts:[]});
    await Promise.resolve();
    expect(list.hidden).toBe(true);
    const bubble = [...body.querySelectorAll(".session-message.user")].at(-1)!;
    expect(bubble.textContent).toBe("Queued");
    if (mode === "reduced") expect(motions).toEqual([]);
    else expect(motions.find(m=>m.node===bubble)?.frames[0]?.transform).toBe("translate(-150px,137px)");
    app.sessions.applyTail({turn:{...next,id:mode==="steer" ? turn.id : "confirmed"},queuedPrompts:[]});
    await Promise.resolve();
    expect(motions.filter(m=>m.node.matches(".session-message.user"))).toHaveLength(mode==="reduced" ? 0 : 1);
  } finally {
    f.document.body.replaceChildren();
    prototype.animate = animate;
    prototype.getBoundingClientRect = bounds;
  }
});
test("Ctrl+Enter joins the existing queue after a turn ends with Feishu delivery pending", async () => {
  const base = '/workspace-app', workspace = 'http://localhost/workspace/token?path=/project';
  const task = {id:'task-a',title:'Task',status:'ready',project:{name:'project',root:'/project'},workspace,
    queuedPrompts:[{id:'earlier',text:'Already waiting'}]};
  const completed = {id:'turn-a',status:'completed',prompt:'Previous turn',timeline:[],final:true,delivered:false};
  const posts: {action:string;text:string}[] = [];
  let finish: ((value: WorkspaceResponse) => void) | undefined;
  const json = (value: unknown) => ({ok:true,json:async () => value});
  const f = client(null,'',workspace+'&task=task-a&pane=chat',async (url,init) => {
    if (url.pathname === base+'/session') return json({csrf:'test-grant'});
    if (url.pathname === base+'/tasks') return json({groups:[]});
    if (url.pathname === base+'/task' || url.pathname === base+'/focus')
      return json({task,head:completed.id,headStatus:completed.status,turns:[completed]});
    if (url.pathname === base+'/operation') {
      posts.push(JSON.parse(String(init?.body)));
      return new Promise(resolve => { finish = resolve; });
    }
    return json({entries:[],total:0,page:0,totalPages:1});
  },'/project',undefined,base);
  try {
    const {document} = f, Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector('.session-queued-prompt')?.textContent).toBe('Already waiting'));
    expect(document.querySelector('[data-turn=turn-a]')?.textContent).toContain('飞书待投递');
    expect(document.querySelector('.session-composer .session-primary')?.getAttribute('data-tooltip-detail-shortcut')).toBe('Control+Enter Meta+Enter Alt+Enter');
    const input = document.querySelector<HTMLTextAreaElement>('.session-composer textarea')!;
    input.value = 'Next in queue'; input.dispatchEvent(new Event('input'));
    input.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'Enter',ctrlKey:true}));
    expect([...document.querySelectorAll('.session-queued-prompt')].map(row => row.textContent)).toEqual(['Already waiting','Next in queue']);
    expect(document.querySelector('.session-outbox')!.children).toHaveLength(0);
    await vi.waitFor(() => expect(posts).toEqual([expect.objectContaining({action:'queue',text:'Next in queue'})]));
    finish?.(json({status:'accepted',queued:true}));
  } finally { f.document.body.replaceChildren(); }
});

test("moves queued submissions to chat when execution starts before acknowledgement without requeueing on a late response", async () => {
  const base = '/workspace-app', workspace = 'http://localhost/workspace/token?path=/project';
  const task = {id:'task-a',title:'Task',status:'running',project:{name:'project',root:'/project'},workspace};
  const original = {id:'turn-a',status:'running',prompt:'Earlier',timeline:[]};
  let snapshot: Record<string,unknown> = {task,head:original.id,headStatus:original.status,turns:[original]};
  let submitted: {request:string} | undefined, finish: ((value:WorkspaceResponse)=>void) | undefined;
  const json = (value: unknown) => ({ok:true,json:async () => value});
  const f = client(null,'',workspace+'&task=task-a&pane=chat',async (url,init) => {
    if (url.pathname === base+'/session') return json({csrf:'test-grant'});
    if (url.pathname === base+'/tasks') return json({groups:[]});
    if (url.pathname === base+'/task') return json(snapshot);
    if (url.pathname === base+'/operation') {
      submitted = JSON.parse(String(init?.body));
      return new Promise(resolve => { finish = resolve; });
    }
    return json({entries:[],total:0,page:0,totalPages:1});
  },'/project',undefined,base);
  try {
    const {document} = f, Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector('[data-turn=turn-a]')).not.toBeNull());
    const app = document.querySelector('agentbot-workspace') as HTMLElement & {sessions:{applyTail(value:unknown):void;
      messages(task:string):Map<string,{accepted?:boolean}>}};
    const input = document.querySelector<HTMLTextAreaElement>('.session-composer textarea')!;
    input.value = 'Queued message'; input.dispatchEvent(new Event('input'));
    input.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'Enter',ctrlKey:true}));
    await vi.waitFor(() => expect(submitted).toBeDefined());
    const pending = {...original,id:'pending_queued',status:'starting',prompt:'Queued message',promptRequestId:submitted!.request};
    snapshot = {task,head:pending.id,headStatus:pending.status,turns:[original,pending]};
    app.sessions.applyTail({task,parent:original.id,turn:pending});
    const queue = document.querySelector<HTMLElement>('.session-prompt-queue')!;
    expect(queue.hidden).toBe(true);
    expect(document.querySelector('[data-turn=pending_queued] .session-message-text')?.textContent).toBe('Queued message');
    expect(document.querySelector('.session-outbox')!.children).toHaveLength(0);
    expect(app.sessions.messages('task-a').get(submitted!.request)?.accepted).not.toBe(true);
    finish!(json({status:'accepted',queued:true}));
    await vi.waitFor(() => expect(f.fetcher.mock.calls.filter(([url]) => url.pathname === base+'/task').length).toBeGreaterThan(1));
    expect(queue.hidden).toBe(true);
    app.sessions.applyTail({task,turn:{...pending,id:'queued-turn',status:'running'}});
    expect(queue.hidden).toBe(true);
    expect(document.querySelector('[data-turn=pending_queued]')).toBeNull();
    expect(document.querySelectorAll('[data-turn=queued-turn] .session-message.user')).toHaveLength(1);
    expect(document.querySelector('.session-outbox')!.children).toHaveLength(0);
  } finally { f.document.body.replaceChildren(); }
});

test("retries a /queue prefix with only an attachment in place and handles completion during submission", async () => {
  const base = '/workspace-app', workspace = 'http://localhost/workspace/token?path=/project';
  const task = {id:'task-a',title:'Task',status:'running',project:{name:'project',root:'/project'},workspace};
  let turn = {id:'turn-a',status:'running',prompt:'Earlier',timeline:[]};
  const posts: {payload:{request:string;action:string;text:string;images:string[]};resolve:(value:WorkspaceResponse)=>void;reject:(error:Error)=>void}[] = [];
  const json = (value: unknown) => ({ok:true,json:async () => value});
  const f = client(null,'',workspace+'&task=task-a&pane=chat',async (url,init) => {
    if (url.pathname === base+'/session') return json({csrf:'test-grant'});
    if (url.pathname === base+'/tasks') return json({groups:[]});
    if (url.pathname === base+'/task') return json({task,head:turn.id,headStatus:turn.status,turns:[turn]});
    if (url.pathname === base+'/operation') return new Promise((resolve,reject) => posts.push({payload:JSON.parse(String(init?.body)),resolve,reject}));
    return json({entries:[],total:0,page:0,totalPages:1});
  },'/project',undefined,base);
  try {
    const {document} = f, Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector('[data-turn=turn-a]')).not.toBeNull());
    const input = document.querySelector<HTMLTextAreaElement>('.session-composer textarea')!;
    input.dispatchEvent(Object.assign(new Event('paste',{bubbles:true,cancelable:true}),{
      clipboardData:{files:[new File(['image'],'picture.png',{type:'image/png'})]},
    }));
    input.value = '/que'; input.dispatchEvent(new Event('input'));
    input.dispatchEvent(Object.assign(new Event('keydown',{cancelable:true}),{key:'Enter'}));
    const queue = document.querySelector<HTMLElement>('.session-prompt-queue')!, row = queue.firstElementChild;
    expect(row?.querySelector<HTMLElement>('.session-queue-attachment')?.hidden).toBe(false);
    expect(document.querySelector('.session-outbox')!.children).toHaveLength(0);
    await vi.waitFor(() => expect(posts).toHaveLength(1));
    posts[0]!.reject(Object.assign(new Error('Not submitted'),{status:400}));
    await vi.waitFor(() => expect(queue.querySelector('[aria-label="重试排队"]')).not.toBeNull());
    expect(queue.firstElementChild).toBe(row);
    expect(document.querySelector('.session-outbox')!.children).toHaveLength(0);
    queue.querySelector<HTMLButtonElement>('[aria-label="重试排队"]')!.click();
    await vi.waitFor(() => expect(posts).toHaveLength(2));
    expect(posts[1]!.payload).toEqual(posts[0]!.payload);
    expect(posts[1]!.payload.text).toBe('');
    expect(posts[1]!.payload.images).toEqual([Buffer.from('image').toString('base64')]);
    expect(queue.firstElementChild).toBe(row);
    expect(queue.querySelector('[aria-label="重试排队"]')).toBeNull();
    turn = {...turn,status:'completed'};
    posts[1]!.resolve(json({status:'accepted'}));
    await vi.waitFor(() => expect(queue.hidden).toBe(true));
    expect(document.querySelector('.session-outbox .session-message-text')).toBeNull();
    expect(document.querySelector('.session-outbox img')).not.toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test("restores a queued prompt above the composer and schedules the current draft in the same task", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",status:"ready",project:{name:"project",root:"/project"},workspace};
  const jobs = [{id:"earlier",prompt:"Previous plan",status:"completed",timeZone:"UTC",at:"2026-01-01T00:00:00Z"}];
  const quotes = Array.from({length:5},(_,i) => ({kind:"reference",source:{path:`/project/${i}.md`}}));
  let loadAttachments!: () => void;
  let cancelled = false, created: Record<string,unknown> | undefined, sent: Record<string,unknown> | undefined;
  const f = client(null,"",workspace+"&task=task-a",async (url,init) => ({ok:true,json:async()=>{
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/tasks") return {groups:[]};
    if (url.pathname === base+"/task") return {task:{...task,queuedPrompts:cancelled?[]:[{id:"queue-one",text:"Return this",revision:"saved",hasAttachments:true}]},headStatus:"completed",turns:[]};
    if (url.pathname === base+"/queue") {
      if (init?.method === "POST") { cancelled = true; return {cancelled:true}; }
      await new Promise<void>(resolve => { loadAttachments = resolve; });
      return {text:"Return this",revision:"saved",quotes};
    }
    if (url.pathname === base+"/schedules") {
      if (init?.method === "POST") { created=JSON.parse(String(init.body)); return {id:"new"}; }
      return {jobs,more:false};
    }
    if (url.pathname === base+"/operation") { sent=JSON.parse(String(init?.body)); return {status:"accepted"}; }
    return {entries:[],total:0,page:0,totalPages:1};
  }}),"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelector(".session-prompt-queue .session-queued-prompt")?.textContent).toBe("Return this"));
    const editor = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    expect(document.querySelector(".session-prompt-queue")?.nextElementSibling).toBe(editor.closest("form"));
    editor.value = "Existing draft"; editor.dispatchEvent(new window.Event("input"));
    document.querySelector<HTMLButtonElement>(".session-cancel-queued")!.click();
    expect(editor.value).toBe("Return this\n\nExisting draft");
    expect(editor.disabled).toBe(false);
    expect(document.querySelector<HTMLElement>(".session-prompt-queue")?.hidden).toBe(true);
    expect(document.querySelector(".session-operation")?.textContent).toContain("正在恢复附件");
    const schedule = document.querySelector<HTMLButtonElement>(".session-schedule")!;
    expect(schedule.disabled).toBe(true);
    expect(cancelled).toBe(false);
    await vi.waitFor(() => expect(loadAttachments).toBeTypeOf("function"));
    loadAttachments();
    await vi.waitFor(() => expect(schedule.disabled).toBe(false));
    expect(document.querySelector<HTMLElement>(".session-operation")?.hidden).toBe(true);
    editor.dispatchEvent(Object.assign(new window.Event("paste",{bubbles:true,cancelable:true}),{
      clipboardData:{files:[new File(["image"],"picture.png",{type:"image/png"}),new File(["# 文件批注"],"annotation.md")]},
    }));
    schedule.click();
    const dialog = document.querySelector<HTMLDialogElement>('dialog[open].session-form-dialog')!;
    await vi.waitFor(() => expect(dialog.querySelector(".session-schedule-row")?.textContent).toContain("Previous plan"));
    const initialDelay = Date.parse(dialog.querySelector<HTMLInputElement>("input[type=datetime-local]")!.value)-Date.now();
    expect(initialDelay).toBeGreaterThan(299*60_000-1000);
    expect(initialDelay).toBeLessThanOrEqual(300*60_000);
    expect(dialog.querySelector<HTMLSelectElement>("select")?.value).toBe("once");
    for (const option of dialog.querySelectorAll<HTMLOptionElement>("select option")) option.toggleAttribute("selected",option.value === "weekly");
    dialog.querySelector("form")!.dispatchEvent(new window.Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(created).toMatchObject({task:"task-a",schedule:{prompt:"Return this\n\nExisting draft",
      startsAt:expect.any(String),timeZone:expect.any(String),cron:expect.stringMatching(/^\d+ \d+ \* \* [0-6]$/u)},
      images:[Buffer.from("image").toString("base64")],files:[{name:"annotation.md",data:Buffer.from("# 文件批注").toString("base64")}],quotes}));
    await vi.waitFor(() => expect(editor.value).toBe(""));
    expect(document.querySelectorAll(".session-draft-images .session-image-tile")).toHaveLength(0);
    dialog.close(); editor.value = "Idle shortcut"; editor.dispatchEvent(new window.Event("input"));
    editor.dispatchEvent(Object.assign(new window.Event("keydown",{cancelable:true}),{key:"Enter",ctrlKey:true}));
    await vi.waitFor(() => expect(sent).toMatchObject({action:"send",task:"task-a",text:"Idle shortcut"}));
  } finally { f.document.body.replaceChildren(); }
});

test("offers relative times from submission, keeps retries stable and updates saved countdowns locally", async () => {
  vi.useFakeTimers();
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",status:"ready",project:{name:"project",root:"/project"},workspace,scheduleSummary:{count:0,unreadFailure:false}};
  const prompt = "检查".repeat(9)+"结果，并保存完整报告。";
  const posts: {request:string;schedule:{at:string;name:string;prompt:string}}[] = [];
  let reads = 0;
  const f = client(null,"",workspace+"&task=task-a",async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[]};
    if (url.pathname === base+"/schedules" && init?.method === "POST") {
      posts.push(JSON.parse(String(init.body)));
      if (posts.length === 1) throw new Error("retry");
      return {id:"new"};
    }
    if (url.pathname === base+"/schedules") {
      reads++;
      const saved = posts.at(-1)?.schedule;
      const jobs = [{name:prompt,status:"paused",at:new Date(Date.now()+60_000).toISOString(),timeZone:"UTC"}];
      if (saved) jobs.unshift({...saved,status:"enabled",timeZone:"UTC"});
      return {jobs,summary:{count:saved?1:0,unreadFailure:false}};
    }
    return {groups:[],entries:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelector(".session-schedule")?.getAttribute("data-state")).toBe(""));
    const editor = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    editor.value = prompt; editor.dispatchEvent(new window.Event("input"));
    const icon = document.querySelector<HTMLButtonElement>(".session-schedule")!;
    icon.click();
    const dialog = document.querySelector<HTMLDialogElement>(".session-schedule-dialog")!;
    await vi.waitFor(() => expect(dialog.querySelector(".session-schedule-prompt")?.textContent).toBe(prompt.slice(0,20)));
    expect(dialog.querySelector("time")).toBeNull();
    const form = dialog.querySelector("form")!;
    const title = form.querySelector("input")!;
    expect(title.value).toBe(prompt.slice(0,20));
    title.value = "😀".repeat(23); title.dispatchEvent(new window.Event("input"));
    expect(title.value).toBe("😀".repeat(20));
    const preset = (minutes: number) => form.querySelector<HTMLButtonElement>('[data-minutes="'+minutes+'"]')!;
    const hours = form.querySelector<HTMLInputElement>('[aria-label="延迟小时数"]')!;
    const less = form.querySelector<HTMLButtonElement>('[aria-label="减少 1 小时"]')!;
    const more = form.querySelector<HTMLButtonElement>('[aria-label="增加 1 小时"]')!;
    const date = form.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
    expect(date.disabled).toBe(false);
    expect(date.parentElement!.hidden).toBe(false);
    expect(hours.value).toBe("5");
    expect(hours.inputMode).toBe("numeric");
    expect(hours.step).toBe("1");
    expect(hours.parentElement!.textContent).toBe("小时后");
    const initial = date.value;
    more.click();
    expect(hours.value).toBe("6");
    expect(date.value).not.toBe(initial);
    less.click();
    expect(hours.value).toBe("5");
    expect(date.value).toBe(initial);
    hours.value = "1.25"; hours.dispatchEvent(new window.Event("input"));
    expect(hours.value).toBe("5");
    expect(date.value).toBe(initial);
    hours.value = "1"; hours.dispatchEvent(new window.Event("input"));
    expect(less.disabled).toBe(true);
    expect(preset(60).getAttribute("aria-pressed")).toBe("true");
    preset(5).click();
    expect(hours.value).toBe("0");
    expect(hours.parentElement!.textContent).toBe("小时 5 分钟后");
    expect(preset(5).getAttribute("aria-pressed")).toBe("true");
    more.click();
    hours.dispatchEvent(Object.assign(new window.Event("keydown",{cancelable:true}),{key:"ArrowUp"}));
    expect(hours.value).toBe("2");
    expect(hours.parentElement!.textContent).toBe("小时 5 分钟后");
    expect(posts).toHaveLength(0);
    const before = date.value;
    await vi.advanceTimersByTimeAsync(63_000);
    expect(date.value).not.toBe(before);
    const time = Date.now()+125*60_000;
    const submit = () => form.dispatchEvent(new window.Event("submit",{cancelable:true}));
    submit();
    await vi.waitFor(() => expect(form.textContent).toContain("retry"));
    expect(posts[0]?.schedule).toMatchObject({name:"😀".repeat(20),prompt,at:new Date(time).toISOString()});
    await vi.advanceTimersByTimeAsync(1000);
    submit();
    await vi.waitFor(() => expect(dialog.querySelector("time")?.textContent).toBe("还有 2 小时 5 分钟"));
    expect(posts[1]).toEqual(posts[0]);
    expect(icon.dataset.state).toBe("scheduled");
    expect(dialog.querySelectorAll("time")).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dialog.querySelector("time")?.textContent).toBe("还有 2 小时 4 分钟");
    expect(reads).toBe(2);
    dialog.close();
  } finally { f.document.body.replaceChildren(); vi.useRealTimers(); }
});

test("keeps both schedule controls live and shifts a fixed time by whole hours across midnight", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2099-01-01T18:30:00Z"));
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const job = {id:"job",revision:1,status:"enabled",name:"检查",prompt:"构建",timeZone:"Asia/Singapore",at:"2099-01-01T23:00:00Z"};
  let edit: unknown;
  const f = client(null,"",workspace+"&task=task-a",async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task:{id:"task-a",status:"ready",project:{name:"project",root:"/project"},workspace},turns:[]};
    if (url.pathname === base+"/schedules") return {jobs:[job]};
    if (url.pathname === base+"/schedules/action") {edit = JSON.parse(String(init?.body)); return {ok:true};}
    return {groups:[],entries:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f;
    await vi.waitFor(() => expect(document.querySelector(".session-schedule")).not.toBeNull());
    document.querySelector<HTMLButtonElement>(".session-schedule")!.click();
    await vi.waitFor(() => expect(document.querySelector(".session-schedule-row")).not.toBeNull());
    document.querySelector<HTMLButtonElement>(".session-schedule-row .session-schedule-actions button")!.click();
    const form = document.querySelector<HTMLFormElement>(".session-schedule-form")!;
    const date = form.querySelector<HTMLInputElement>('input[type="datetime-local"]')!;
    const hours = form.querySelector<HTMLInputElement>(".session-schedule-stepper input")!;
    expect(date.value).toBe("2099-01-02T07:00");
    expect(hours.disabled).toBe(false);
    expect(hours.value).toBe("4");
    expect(hours.parentElement!.textContent).toBe("小时 30 分钟后");
    expect(form.querySelector('[data-minutes="0"]')!.getAttribute("aria-pressed")).toBe("true");
    form.querySelector<HTMLButtonElement>('[data-minutes="15"]')!.click();
    expect(date.parentElement!.hidden).toBe(false);
    expect(hours.disabled).toBe(false);
    expect(hours.value).toBe("0");
    expect(date.value).toBe("2099-01-02T02:45");
    form.querySelector<HTMLButtonElement>('[aria-label="增加 1 小时"]')!.click();
    expect(hours.value).toBe("1");
    expect(date.value).toBe("2099-01-02T03:45");
    form.querySelector<HTMLButtonElement>('[data-minutes="0"]')!.click();
    expect(date.parentElement!.hidden).toBe(false);
    expect(hours.disabled).toBe(false);
    date.value = "2099-01-02T23:15"; date.dispatchEvent(new document.defaultView!.Event("input"));
    expect(hours.value).toBe("20");
    form.querySelector<HTMLButtonElement>('[aria-label="增加 1 小时"]')!.click();
    expect(date.value).toBe("2099-01-03T00:15");
    await vi.advanceTimersByTimeAsync(61_000);
    expect(date.value).toBe("2099-01-03T00:15");
    expect(hours.parentElement!.textContent).toBe("小时 44 分钟后");
    form.dispatchEvent(new document.defaultView!.Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(edit).toMatchObject({action:"edit",schedule:{at:"2099-01-02T16:15:00.000Z",timeZone:"Asia/Singapore"}}));
  } finally { f.document.body.replaceChildren(); vi.useRealTimers(); }
});

test("edits existing schedules without losing the draft, current trigger time or recurring rule", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2027-01-02T06:00:00Z"));
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const job = {revision:3,status:"enabled",name:"检查",prompt:"构建",timeZone:"UTC"};
  const jobs = [
    {...job,id:"past",at:"2027-01-01T09:00:00Z",status:"completed"},
    {...job,id:"future",at:"2027-01-02T09:05:38.150Z"},
    {...job,id:"daily",cron:"5 9 * * *",nextRunAt:Date.parse("2027-01-02T09:05Z")},
    {...job,id:"custom",cron:"*/15 8-21 * * 1-5",startsAt:"2027-01-01T01:00:00Z"},
  ] as const;
  const edits: {job:string;schedule:Record<string,unknown>}[] = [];
  const f = client(null,"",workspace+"&task=task-a",async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task:{id:"task-a",status:"ready",project:{name:"project",root:"/project"},workspace},turns:[]};
    if (url.pathname === base+"/schedules") return {jobs};
    if (url.pathname === base+"/schedules/action") {edits.push(JSON.parse(String(init?.body))); return {ok:true};}
    return {groups:[],entries:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelector(".session-schedule")).not.toBeNull());
    const composer = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    composer.value = "新计划"; composer.dispatchEvent(new window.Event("input"));
    document.querySelector<HTMLButtonElement>(".session-schedule")!.click();
    const dialog = document.querySelector<HTMLDialogElement>(".session-schedule-dialog")!;
    const form = () => dialog.querySelector<HTMLFormElement>("form")!;
    const hours = () => form().querySelector<HTMLInputElement>(".session-schedule-stepper input")!;
    const edit = async (index:number) => {
      await vi.waitFor(() => expect(dialog.querySelectorAll(".session-schedule-row")).toHaveLength(4));
      dialog.querySelectorAll<HTMLButtonElement>(".session-schedule-row .session-schedule-actions button:first-child")[index]!.click();
      expect(dialog.querySelector("h2")!.textContent).toBe("编辑定时任务");
      expect(dialog.querySelector<HTMLElement>(".session-schedule-history")!.hidden).toBe(true);
    };
    hours().value = "12"; hours().dispatchEvent(new window.Event("input"));
    await edit(0);
    expect(hours().value).toBe("5");
    expect(form().querySelector(".session-primary")!.textContent).toBe("保存并启用");
    form().querySelector<HTMLButtonElement>(".session-quiet")!.click();
    expect(hours().value).toBe("12");
    expect(dialog.querySelector<HTMLElement>(".session-schedule-history")!.hidden).toBe(false);
    await edit(3);
    expect(form().querySelector("select")!.value).toBe("cron");
    form().querySelector<HTMLButtonElement>(".session-quiet")!.click();
    await edit(1);
    form().querySelector("textarea")!.value = "新内容";
    form().dispatchEvent(new window.Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(edits[0]).toMatchObject({job:"future",schedule:{prompt:"新内容",at:jobs[1]!.at}}));
    await edit(2);
    expect(form().querySelector("select")!.value).toBe("daily");
    expect(hours().disabled).toBe(true);
    form().dispatchEvent(new window.Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(edits[1]).toMatchObject({job:"daily",schedule:{cron:"5 9 * * *"}}));
    expect(edits[1]!.schedule).not.toHaveProperty("startsAt");
  } finally { f.document.body.replaceChildren(); vi.useRealTimers(); }
});

test("clears the schedule icon failure state only after the failed runs are viewed", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const job = {id:"check",name:"Build check",status:"enabled",timeZone:"UTC",unreadFailure:true};
  const scheduleSummary = {count:2,unreadFailure:true};
  const task = {id:"task-a",status:"ready",project:{name:"project",root:"/project"},workspace,scheduleSummary};
  const viewed: unknown[] = [];
  const f = client(null,"",workspace+"&task=task-a",async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[]};
    if (url.pathname === base+"/schedules") return {jobs:[job],more:false,summary:scheduleSummary};
    if (url.pathname === base+"/schedules/runs") return {runs:[{id:"failed-run",status:"failed",scheduledFor:Date.now(),detail:"Build failed"}],unread:["failed-run"]};
    if (url.pathname === base+"/schedules/runs/viewed") {
      viewed.push(JSON.parse(String(init?.body)));
      return {remaining:0,summary:{count:2,unreadFailure:false}};
    }
    return {groups:[],entries:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f;
    await vi.waitFor(() => expect(document.querySelector(".session-schedule")?.getAttribute("data-state")).toBe("failed"));
    const icon = document.querySelector<HTMLButtonElement>(".session-schedule")!;
    expect(icon.children).toHaveLength(1);
    expect(icon.firstElementChild?.localName).toBe("svg");
    expect(icon.getAttribute("aria-label")).toContain("未查看的失败");
    icon.click();
    await vi.waitFor(() => expect(document.querySelector(".session-schedule-prompt")?.textContent).toBe("Build check"));
    const row = document.querySelector<HTMLDetailsElement>(".session-schedule-row")!;
    row.open = true;
    expect(viewed).toEqual([]);
    expect(icon.dataset.state).toBe("failed");
    const runs = row.querySelector<HTMLDetailsElement>(".session-schedule-runs")!;
    runs.open = true;
    runs.dispatchEvent(new document.defaultView!.Event("toggle"));
    await vi.waitFor(() => expect(icon.dataset.state).toBe("scheduled"));
    expect(viewed).toEqual([{task:"task-a",job:"check",runs:["failed-run"]}]);
    expect(runs.textContent).toContain("失败 · Build failed");
    expect(icon.children).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
});

test.each([false,true])("restores cached queue text immediately and reconciles a rejected cancellation, edited=%s", async edited => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const queued = {id:"queued",text:"Prompt preview",editText:"Complete queued prompt",revision:"saved"};
  const task = {id:"task-a",title:"Task",status:"ready",project:{name:"project",root:"/project"},workspace,queuedPrompts:[queued]};
  let finish!: (response: WorkspaceResponse) => void;
  const json = (data: unknown) => ({ok:true,json:async () => data});
  const f = client(null,"",workspace+"&task=task-a",async (url,init) => {
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") return json({task,turns:[]});
    if (url.pathname === base+"/queue" && init?.method === "POST") return new Promise(resolve => { finish = resolve; });
    return json({groups:[]});
  },"/project",undefined,base);
  try {
    const {document} = f, Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector(".session-cancel-queued")).not.toBeNull());
    const input = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const queue = document.querySelector<HTMLOListElement>(".session-prompt-queue")!;
    input.value = "Existing draft"; input.dispatchEvent(new Event("input"));
    queue.querySelector<HTMLButtonElement>(".session-cancel-queued")!.click();
    expect(input.value).toBe("Complete queued prompt\n\nExisting draft");
    expect(queue.hidden).toBe(true);
    expect(input.disabled).toBe(false);
    const queueRequests = f.fetcher.mock.calls.filter(([url]) => url.pathname === base+"/queue");
    expect(queueRequests).toHaveLength(1);
    expect(queueRequests[0]?.[1]?.method).toBe("POST");
    expect(JSON.parse(String(queueRequests[0]?.[1]?.body))).toMatchObject({prompt:"queued",revision:"saved"});
    if (edited) { input.value += "\nKeep this edit"; input.dispatchEvent(new Event("input")); }
    finish({ok:false,status:409,json:async () => ({error:"这条消息已被修改，请重新恢复。"})});
    await vi.waitFor(() => expect(queue.hidden).toBe(false));
    expect(input.value).toBe(edited ? "Complete queued prompt\n\nExisting draft\nKeep this edit" : "Existing draft");
    expect(document.querySelector(".session-chat-error")?.textContent).toContain("这条消息已被修改");
  } finally { f.document.body.replaceChildren(); }
});

test("numbers queued messages, marks attachments and edits the full content in place", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const first = {id:"first",text:"First",revision:"first-revision"};
  const second = {id:"second",text:"Short preview",hasAttachments:true,editText:"Original text",revision:"older-revision"};
  const task = {id:"task-a",title:"Task",status:"ready",project:{name:"project",root:"/project"},workspace,
    queuedPrompts:[first,second]};
  const fullText = "Complete queued message ".repeat(15).trimEnd() + "\nWith multiple lines.";
  let finishFocus: ((snapshot: unknown) => void) | undefined;
  let saved: Record<string,unknown> | undefined;
  const f = client(null,"",workspace+"&task=task-a",async (url,init) => ({ok:true,json:async()=>{
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[]};
    if (url.pathname === base+"/focus") return new Promise(resolve => { finishFocus = resolve; });
    if (url.pathname === base+"/queue/edit") {
      if (init?.method === "POST") { saved=JSON.parse(String(init.body)); return {id:"second",text:saved!.text,hasAttachments:true,revision:"saved-revision"}; }
      throw new Error("Queued text should already be cached");
    }
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f;
    await vi.waitFor(() => expect(document.querySelectorAll(".session-queue-edit")).toHaveLength(2));
    expect([...document.querySelectorAll(".session-queue-number")].map(node=>node.textContent)).toEqual(["1.","2."]);
    expect(document.querySelectorAll(".session-queue-attachment:not([hidden])")).toHaveLength(1);
    const stream = f.eventSources[0]!;
    await stream.emit("sync");
    await vi.waitFor(() => expect(finishFocus).toBeDefined());
    const generation = JSON.parse(String(f.fetcher.mock.calls.find(([url]) => url.pathname === base+"/focus")![1]?.body)).generation;
    await stream.emit("tail", {taskId:task.id,generation,value:{queued:2,queuedPrompts:[first,{...second,editText:fullText,revision:"latest-revision"}]}},3);
    await stream.emit("tail", {taskId:task.id,generation,value:{task:{title:"Task updated"}}},4);
    finishFocus!({task,turns:[],version:2});
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("Task updated"));
    const composer = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    composer.value = "Unsent draft";
    document.querySelectorAll<HTMLButtonElement>(".session-queue-edit")[1]!.click();
    const edit = document.querySelector<HTMLTextAreaElement>(".session-queue-edit-form textarea")!;
    expect(edit.value).toBe(fullText);
    expect(edit.disabled).toBe(false);
    expect(document.querySelector(".session-queue-edit-note")?.textContent).toBe("");
    edit.value = "Edited body";
    edit.closest("form")!.dispatchEvent(new document.defaultView!.Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(document.querySelector(".session-queue-edit-form")).toBeNull());
    expect(saved).toEqual({task:"task-a",prompt:"second",revision:"latest-revision",text:"Edited body"});
    expect(f.fetcher.mock.calls.filter(([url]) => url.pathname === base+"/queue/edit")).toHaveLength(1);
    expect([...document.querySelectorAll(".session-queued-prompt")].map(node=>node.textContent)).toEqual(["First","Edited body"]);
    expect(document.querySelectorAll(".session-queue-attachment:not([hidden])")).toHaveLength(1);
    expect(composer.value).toBe("Unsent draft");
  } finally { f.document.body.replaceChildren(); }
});

test("sends a selected queue row immediately while keeping the draft and other queued messages", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const first = {id:"first",text:"First",revision:"first-revision"};
  const second = {id:"second",text:"Send this now",revision:"second-revision",hasAttachments:true};
  const task = {id:"task-a",title:"Task",status:"running",project:{name:"project",root:"/project"},workspace,
    queuedPrompts:[first,second]};
  const original = {id:"running",status:"running",timeline:[]};
  const sentTurn = {...original,prompt:second.text,promptFiles:[{name:"notes.txt"}]};
  let waitForConversation = false, finishConversation!: (value: unknown) => void;
  let sent: unknown, finish!: (value: unknown) => void;
  const f = client(null,"",workspace+"&task=task-a",async (url,init) => ({ok:true,json:async()=>{
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return waitForConversation
      ? new Promise(resolve => { finishConversation = resolve; })
      : {task,head:original.id,turns:[original]};
    if (url.pathname === base+"/queue/send") {
      sent = JSON.parse(String(init?.body));
      return new Promise(resolve => { finish = resolve; });
    }
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    const arrows = () => f.document.querySelectorAll<HTMLButtonElement>(".session-send-queued");
    await vi.waitFor(() => expect(arrows()).toHaveLength(2));
    const input = f.document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    input.value = "Keep the draft";
    arrows()[1]!.click(); arrows()[1]!.click();
    expect(arrows()[1]!.disabled).toBe(true);
    await vi.waitFor(() => expect(sent).toMatchObject({task:"task-a",prompt:"second",revision:"second-revision",request:expect.any(String)}));
    expect(f.fetcher.mock.calls.filter(([url]) => url.pathname === base+"/queue/send")).toHaveLength(1);
    const queueRow = arrows()[1]!.closest("li")!;
    const remove = queueRow.remove.bind(queueRow);
    queueRow.remove = () => {
      expect(f.document.querySelector(".session-chat-body .session-message-text")?.textContent).toBe(second.text);
      remove();
    };
    waitForConversation = true; finish({status:"accepted"});
    await vi.waitFor(() => expect(finishConversation).toBeTypeOf("function"));
    expect(queueRow.isConnected).toBe(true);
    expect(queueRow.textContent).toContain("发送中");
    expect(arrows()).toHaveLength(2);
    finishConversation({task:{...task,queuedPrompts:[first]},head:sentTurn.id,turns:[sentTurn]});
    await vi.waitFor(() => expect(arrows()).toHaveLength(1));
    expect(f.document.querySelector(".session-queued-prompt")?.textContent).toBe("First");
    expect(input.value).toBe("Keep the draft");
  } finally { f.document.body.replaceChildren(); }
}, 15_000);

test("keeps a dispatched queue row until a missing page of chat turns has been rendered", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const queued = {id:"local-prompt",text:"Start from the shared queue",revision:"saved-revision"};
  const task = {id:"task-a",title:"Task",status:"running",project:{name:"project",root:"/project"},workspace,queuedPrompts:[queued]};
  const original = {id:"last-loaded",status:"completed",timeline:[]};
  const middle = {id:"other-turn",status:"completed",timeline:[]};
  const next = {id:"dequeued",status:"starting",prompt:queued.text,timeline:[]};
  let finishPage!: (value: unknown) => void;
  const {document} = client(null,"",workspace+"&task=task-a",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return url.searchParams.has("after")
      ? new Promise(resolve => { finishPage = resolve; }) : {task,head:original.id,turns:[original]};
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    await vi.waitFor(() => expect(document.querySelector(".session-queued-prompt")?.textContent).toBe(queued.text));
    const app = document.querySelector("agentbot-workspace") as HTMLElement & {sessions:{applyTail(value:unknown):void}};
    const row = document.querySelector(".session-prompt-queue li")!;
    const remove = row.remove.bind(row);
    row.remove = () => {
      expect(document.querySelector("[data-turn=dequeued] .session-message-text")?.textContent).toBe(queued.text);
      remove();
    };
    app.sessions.applyTail({turn:original,queued:0,queuedPrompts:[{...queued,dispatching:true}]});
    expect(row.textContent).toContain("发送中");
    expect(row.querySelector<HTMLButtonElement>(".session-send-queued")?.disabled).toBe(true);
    app.sessions.applyTail({turn:next,parent:middle.id,queued:0,queuedPrompts:[]});
    await vi.waitFor(() => expect(finishPage).toBeTypeOf("function"));
    expect(row.isConnected).toBe(true);
    expect(document.querySelector("[data-turn=dequeued]")).toBeNull();
    finishPage({task:{...task,queuedPrompts:[]},head:next.id,turns:[middle,next]});
    await vi.waitFor(() => expect(row.isConnected).toBe(false));
  } finally { document.body.replaceChildren(); }
});

test("keeps the posted message and visible chat nodes through turn promotion and streaming commentary", async () => {
  const base = '/workspace-app', workspace = 'http://localhost/workspace/token?path=/project';
  const task = {id:'task-a',title:'Task',status:'ready',project:{name:'project',root:'/project'},workspace};
  const previous = {id:'previous',status:'completed',timeline:[]};
  type Post = { request: string };
  let submitted: Post | undefined, finish!: (response: WorkspaceResponse) => void;
  const json = (data: unknown) => ({ok:true,json:async () => data});
  const f = client(null,'',workspace+'&task=task-a&pane=chat',async (url,init) => {
    if (url.pathname === base+'/session') return json({csrf:'test-grant'});
    if (url.pathname === base+'/tasks') return json({groups:[]});
    if (url.pathname === base+'/task' || url.pathname === base+'/focus') {
      return json({task,head:previous.id,turns:[previous],version:1});
    }
    if (url.pathname === base+'/operation') {
      submitted = JSON.parse(String(init?.body));
      return new Promise(resolve => {finish = resolve;});
    }
    return json({entries:[],total:0,page:0,totalPages:1});
  },'/project',undefined,base);
  try {
    const {document} = f, Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector('[data-turn=previous]')).not.toBeNull());
    await f.eventSources[0]!.emit('sync');
    await vi.waitFor(() => expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+'/focus')).toBe(true));
    const editor = document.querySelector<HTMLTextAreaElement>('.session-composer textarea')!;
    const badge = document.querySelector('.session-chat-meta .session-state');
    const chat = document.querySelector<HTMLElement>('.session-chat-body')!;
    const earlier = document.querySelector<HTMLElement>('[data-turn=previous]')!;
    let contentHeight = 600, scrollTop = 0;
    Object.defineProperties(chat,{
      clientHeight:{value:300},scrollHeight:{get:() => contentHeight},
      scrollTop:{get:() => scrollTop,set:(top:number) => {scrollTop = Math.min(top,contentHeight-300);}},
    });
    chat.getBoundingClientRect = () => ({top:0,bottom:300}) as DOMRect;
    earlier.getBoundingClientRect = () => ({top:-scrollTop,bottom:460-scrollTop}) as DOMRect;
    editor.value = 'Hello'; editor.dispatchEvent(new Event('input'));
    editor.closest('form')!.dispatchEvent(new Event('submit',{cancelable:true}));
    await vi.waitFor(() => expect(submitted).toBeDefined());
    const article = document.querySelector('.session-outbox > article.session-turn')!;
    const bubble = article.querySelector('.session-message.user');
    expect(bubble).not.toBeNull();
    expect(chat.scrollTop).toBe(300);
    const tail = async (version: number, turn: unknown) => await f.eventSources[0]!.emit('tail',{
      taskId:task.id,generation:1,value:{task,parent:'previous',turn},
    },version);
    const pending = {id:'pending_example',status:'starting',prompt:'Hello',promptRequestId:submitted!.request,timeline:[]};
    await tail(2,pending);
    await vi.waitFor(() => expect(document.querySelector('[data-turn=pending_example] .session-message.user')).toBe(bubble));
    expect(document.querySelector('[data-turn=pending_example]')).toBe(article);
    expect(article.previousElementSibling).toBe(earlier);
    expect(article.querySelector<HTMLElement>('.session-turn-meta')?.hidden).toBe(true);
    expect(article.querySelector('.session-pending-output')?.textContent).toBe('正在启动 Agent');
    const progress = {id:'commentary:a',kind:'assistant',rich:{html:'<p>First</p><p><img src="/fixture.png"></p>'}};
    const running = {...pending,id:'real',status:'running',timeline:[progress]};
    await tail(3,running);
    expect(document.querySelector('[data-turn=real]')).toBe(article);
    expect(article.querySelector('.session-message.user')).toBe(bubble);
    expect(document.querySelector('.session-chat-meta .session-state')).toBe(badge);
    expect(f.fetcher.mock.calls.some(([url]) => url.searchParams.has('after'))).toBe(false);
    const commentary = article.querySelector('.session-commentary')!;
    const paragraph = commentary.querySelector('p'), image = commentary.querySelector('img');
    contentHeight = 900;
    await tail(4,{...running,timeline:[{...progress,rich:{html:'<p>First and second</p><p><img src="/fixture.png"></p>'}}]});
    expect(chat.scrollTop).toBe(600);
    expect(document.querySelector<HTMLElement>('.session-jump')?.hidden).toBe(true);
    expect(article.querySelector('.session-commentary')).toBe(commentary);
    expect(commentary.querySelector('p')).toBe(paragraph);
    expect(commentary.querySelector('img')).toBe(image);
    expect(paragraph?.textContent).toBe('First and second');
    chat.scrollTop = 200;
    chat.onscroll?.(new Event('scroll'));
    contentHeight = 1000;
    await tail(5,{...running,timeline:[{...progress,rich:{html:'<p>Still streaming</p><p><img src="/fixture.png"></p>'}}]});
    expect(chat.scrollTop).toBe(200);
    expect(document.querySelector<HTMLElement>('.session-jump')?.hidden).toBe(false);
    finish(json({status:'accepted'}));
    editor.value = 'Follow up'; editor.dispatchEvent(new Event('input'));
    editor.closest('form')!.dispatchEvent(new Event('submit',{cancelable:true}));
    const steer = article.querySelectorAll('.session-user-row')[1];
    expect(steer?.querySelector('.session-message-text')?.textContent).toBe('Follow up');
    expect(steer?.previousElementSibling).toBe(commentary);
    expect(document.querySelector('.session-outbox')!.children).toHaveLength(0);
    await tail(6,{...running,timeline:[progress,{id:'steer',kind:'user',text:'Follow up',requestId:submitted!.request}]});
    expect(article.querySelectorAll('.session-user-row')[1]).toBe(steer);
    expect(steer?.previousElementSibling).toBe(commentary);
  } finally { finish?.(json({status:'accepted'})); f.document.body.replaceChildren(); }
});

test("uses tool kind icons and keeps quiet error labels and timing inside expanded tool logs", async () => {
  const base = '/workspace-app', workspace = 'http://localhost/workspace/token?path=/project';
  const command = 'git status\n  --short', output = 'First line\n  indented line', error = 'Check input';
  const displayCommand = 'git status; \\\n  npm test';
  const f = client(null, '', workspace+'&task=task-a&pane=chat', async (url) => ({ok:true,json:async () => {
    if (url.pathname === base+'/session') return { csrf:'test-grant' };
    if (url.pathname === base+'/tasks') return { groups:[] };
    if (url.pathname === base+'/task') return {
      task:{ id:'task-a', title:'Task', project:{ name:'project', root:'/project' }, workspace },
      turns:[{ id:'turn-a', status:'completed', timeline:[{ id:'tools:read', kind:'execution', title:'Tool group', tools:[
        { id:'read', title:'git status; npm test', kind:'command', command:true, status:'failed', startedAt:1_700_000_000_000, completedAt:1_700_000_002_400 },
        { id:'legacy', title:'Older tool', kind:'mcp', status:'completed' },
      ] }] }],
    };
    if (url.pathname === base+'/tool') return url.searchParams.get('tool') === 'read' ? { command, displayCommand, output, error } : { output:'Older output', outputIsError:true };
    return { entries:[], total:0, page:0, totalPages:1 };
  } }), '/project', undefined, base);
  try {
    const {document} = f;
    await vi.waitFor(() => expect(document.querySelector('[data-tool=read]')).not.toBeNull());
    const group = document.querySelector<HTMLDetailsElement>('[data-execution-group]')!;
    const count = group.querySelector('summary > .session-execution-badge')!;
    expect(count.textContent).toBe('· 2 项工具');
    expect(count.hasAttribute('data-status')).toBe(false);
    const tool = group.querySelector<HTMLDetailsElement>('[data-tool=read]')!;
    const toggle = (node: HTMLDetailsElement) => {
      node.open = true; node.dispatchEvent(new document.defaultView!.Event('toggle'));
    };
    toggle(group);
    expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+'/tool')).toBe(false);
    toggle(tool);
    await vi.waitFor(() => expect(tool.querySelector('.session-tool-texts')).not.toBeNull());
    const body = tool.querySelector('.session-execution-body')!, logs = body.firstElementChild!;
    expect(logs.className).toBe('session-tool-texts');
    expect([...logs.querySelectorAll('pre')].map(pre => pre.textContent)).toEqual([displayCommand, output, error]);
    expect(logs.getAttribute('tabindex')).toBe('0');
    expect(logs.getAttribute('role')).toBe('region');
    expect(logs.querySelector('[tabindex]')).toBeNull();
    expect(tool.querySelector('.session-tool-command-title')?.textContent).toBe('git status; npm test');
    expect(tool.dataset.toolKind).toBe('command');
    expect(tool.querySelector('summary > svg')?.getAttribute('aria-hidden')).toBe('true');
    expect([...logs.querySelectorAll('pre')].map(pre => pre.getAttribute('aria-label'))).toEqual(['命令','结果','错误']);
    expect(logs.querySelectorAll('small')).toHaveLength(0);
    expect(logs.querySelector('.session-tool-marker')?.textContent).toBe('$');
    expect(logs.querySelector('.session-tool-error-label')?.textContent).toBe('错误');
    expect(body.lastElementChild?.className).toBe('session-tool-footer');
    expect(body.lastElementChild?.textContent).toMatch(/^开始 \d{2}:\d{2}:\d{2} · 耗时 2\.4 秒$/u);

    const older = group.querySelector<HTMLDetailsElement>('[data-tool=legacy]')!;
    expect(older.querySelector('summary > svg')?.innerHTML).not.toBe(tool.querySelector('summary > svg')?.innerHTML);
    toggle(older);
    await vi.waitFor(() => expect(older.querySelector('pre')?.textContent).toBe('Older output'));
    expect(older.querySelector('.session-tool-error-section pre')?.getAttribute('aria-label')).toBe('执行错误');
    expect(older.querySelector('.session-tool-error-label')?.textContent).toBe('执行错误');
    expect(older.querySelector('.session-tool-footer')).toBeNull();

    expect(group.querySelectorAll('summary[data-tooltip],summary[data-tooltip-overflow],summary[title]')).toHaveLength(0);
  } finally { f.document.body.replaceChildren(); }
});

test("renders chat diagrams inline, preserves source mode through live updates and copies the current source", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const md = new MarkdownIt();
  enableDiagramFences(md, { noscript: false });
  const task = {id:"task-a",title:"Task",status:"running",project:{name:"project",root:"/project"},workspace};
  const flow = "flowchart LR\n  A --> B\n";
  const turn = (source: string) => ({id:"turn",status:"running",timeline:[],prompt:"Flow",
    answer:{html:md.render("```mermaid\n"+source+"```")}});
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task" || url.pathname === base+"/focus") return {task,head:"turn",turns:[turn(flow)],version:1};
    return {groups:[]};
  }}),"/project",undefined,base);
  const {document} = f, copy = vi.fn(), render = vi.fn(async () => ({svg:'<svg><text>Result</text></svg>'}));
  Object.assign(document.defaultView!,{mermaid:{initialize:vi.fn(),render},agentBotMarkdown:{copy}});
  try {
    await vi.waitFor(() => expect(document.querySelector(".session-message [data-diagram]")).not.toBeNull());
    await f.eventSources[0]!.emit("sync");
    await vi.waitFor(() => expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+"/focus")).toBe(true));
    const block = document.querySelector<HTMLElement>(".session-message [data-diagram]")!;
    const click = (selector: string) => block.querySelector<HTMLElement>(selector)!.click();
    await vi.waitFor(() => expect(document.head.querySelector('script[src$="/assets/mermaid.js"]')).not.toBeNull());
    document.head.querySelector('script[src$="/assets/mermaid.js"]')!.dispatchEvent(new document.defaultView!.Event("load"));
    await vi.waitFor(() => expect(block.querySelector(".diagram-preview svg")?.textContent).toBe("Result"));
    expect(block.querySelector<HTMLElement>(".diagram-source")!.hidden).toBe(true);
    click("[data-diagram-copy]");
    expect(copy).toHaveBeenCalledWith(flow);
    click('[data-diagram-mode="source"]');
    const updated = flow+"  B --> C\n";
    await f.eventSources[0]!.emit("tail",{taskId:task.id,generation:1,value:{task,turn:turn(updated)}},2);
    await vi.waitFor(() => expect(block.querySelector(".diagram-source code")?.textContent).toBe(updated));
    expect(block.querySelectorAll(".session-code-line")).toHaveLength(3);
    expect(block.querySelector<HTMLElement>(".diagram-source")!.hidden).toBe(false);
    expect(block.querySelectorAll("[data-diagram-copy]")).toHaveLength(1);
    click("[data-diagram-copy]");
    expect(copy).toHaveBeenLastCalledWith(updated);
    expect(render).toHaveBeenCalledOnce();
    click('[data-diagram-mode="preview"]');
    await vi.waitFor(() => expect(render).toHaveBeenCalledTimes(2));
    expect(block.querySelector<HTMLElement>(".diagram-preview")!.hidden).toBe(false);
  } finally { document.body.replaceChildren(); }
});

test("numbers chat code blocks while preserving blank lines, highlighted tokens and source text", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const text = "const text = `one\ntwo`;\n\nuse(text);\n";
  const code = '<pre><code class="language-js"><span class="hljs-keyword">const</span> text = <span class="hljs-string">`one\ntwo`</span>;\n\nuse(text);\n</code></pre>';
  const task = {id:"task-a",title:"Task",status:"ready",project:{name:"project",root:"/project"},workspace};
  const {document} = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[{id:"turn",status:"completed",timeline:[],prompt:"Code",answer:{html:code}}]};
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    const block = () => document.querySelector(".markdown-body pre code.session-code-lines");
    await vi.waitFor(() => expect(block()).not.toBeNull());
    const lines = [...block()!.querySelectorAll(".session-code-line")];
    expect(lines.map(line => line.getAttribute("data-line"))).toEqual(["1","2","3","4"]);
    expect(lines[0]?.querySelector(".hljs-string")?.textContent).toBe("`one");
    expect(lines[1]?.querySelector(".hljs-string")?.textContent).toBe("two`");
    expect(lines[2]?.textContent).toBe("");
    expect(block()?.textContent).toBe(text);
  } finally { document.body.replaceChildren(); }
});

test.each(["view_image", "Read"])("displays the recorded path and preview when expanding a %s tool", async toolName => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = { id:"task-a", title:"Task", project:{name:"project",root:"/project"}, workspace };
  const image = { path:"C:\\Temp\\a screenshot.png", src:base+"/image?task=task-a&entry=tool.png#size=160x80" };
  const read = toolName === "Read", command = toolName+" "+image.path;
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[{id:"turn-a",status:"completed",timeline:[{
      id:"tools:image",kind:"execution",title:"Tools",tools:[{id:"image",kind:read?"command":"image_view",title:command,status:"completed"}],
    }]}]};
    if (url.pathname === base+"/tool") return {command,...(read ? {images:[image]} : {image})};
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f;
    const tool = () => document.querySelector<HTMLDetailsElement>("[data-tool=image]")!;
    await vi.waitFor(() => expect(tool()).not.toBeNull());
    expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+"/tool")).toBe(false);
    for (const details of [tool().closest<HTMLDetailsElement>("[data-execution-group]")!,tool()]) {
      details.open = true; details.dispatchEvent(new document.defaultView!.Event("toggle"));
    }
    const toolCommand = () => tool().querySelector(`pre[aria-label="${read?"命令":"图片路径"}"]`)?.textContent;
    await vi.waitFor(() => expect(toolCommand()).toBe(read ? command : image.path));
    const preview = tool().querySelector<HTMLImageElement>(".session-tool-image img")!;
    expect(preview.src).toBe(new URL(image.src,workspace).href);
    expect(preview.getAttribute("width")).toBe("160");
    preview.click();
    await vi.waitFor(() => expect(document.querySelector(".session-image-dialog[open] img")).toBe(preview));
    preview.dispatchEvent(new document.defaultView!.Event("error",{bubbles:true}));
    expect(tool().querySelector(".session-image-unavailable")).not.toBeNull();
    expect(toolCommand()).toBe(read ? command : image.path);
  } finally { f.document.body.replaceChildren(); }
});

test("switches between Git scopes and the recorded tool patch in the same Diff tab", async () => {
  const base = '/workspace-app', workspace = 'http://localhost/workspace/token?path=/project';
  const patch = '@@ -1 +1 @@\n-const name = "old";\n+const name = "<updated>";';
  const patchId = 'a'.repeat(32), reference = JSON.stringify(['turn-a','edit',patchId]);
  const f = client(null,'',workspace+'&task=task-a&pane=chat',async url => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+'/session') return json({ csrf:'test-grant' });
    if (url.pathname === base+'/tasks') return json({ groups:[] });
    if (url.pathname === base+'/task') return json({
      task:{id:'task-a',title:'Task',project:{name:'project',root:'/project'},workspace},
      turns:[{id:'turn-a',status:'completed',timeline:[{id:'tools:edit',kind:'execution',title:'Tools',
        tools:[{id:'edit',kind:'file_change',title:'修改 2 个文件',status:'completed'}]}]}],
    });
    if (url.pathname === base+'/tool') {
      if (url.searchParams.get('patch')) return json({ html:renderRecordedDiff(patch,'src/main.ts','src/old name.ts') });
      return json({ files:[
        {name:'src/main.ts',entry:'src/main.ts',original:'src/old name.ts',additions:1,deletions:1,patch,patchId,
          patchHtml:highlightRecordedPatch(patch,'src/main.ts','src/old name.ts')},
        {name:'src/other.ts',entry:'src/other.ts'},
      ] });
    }
    if (url.searchParams.get('api') === 'diff') return json({ html:'<pre class="code">Diff '+url.searchParams.get('mode')+'</pre>' });
    return json({ entries:[], total:0, page:0, totalPages:1 });
  },'/project',undefined,base);
  let diffHref: string, legacyHref: string, tabId: string;
  try {
    const {document} = f;
    await vi.waitFor(() => expect(document.querySelector('[data-tool=edit]')).not.toBeNull());
    const group = document.querySelector<HTMLDetailsElement>('[data-execution-group]')!;
    const tool = group.querySelector<HTMLDetailsElement>('[data-tool=edit]')!;
    for (const entry of [group, tool]) {
      entry.open = true;
      entry.dispatchEvent(new document.defaultView!.Event('toggle'));
    }
    await vi.waitFor(() => expect(tool.querySelector('.session-tool-files')).not.toBeNull());
    const section = tool.querySelector('.session-tool-files')!;
    expect([...section.querySelectorAll('.session-tool-file-name')].map(name => name.textContent)).toEqual(['src/main.ts','src/other.ts']);
    const inline = section.querySelector<HTMLDetailsElement>('.session-tool-file-patch')!;
    expect(inline.open).toBe(false);
    inline.querySelector<HTMLElement>('summary .session-tool-file-name')!.dispatchEvent(new document.defaultView!.Event('click',{bubbles:true,cancelable:true}));
    expect(inline.open).toBe(true);
    expect(document.querySelector('select[aria-label="Diff 范围"]')).toBeNull();
    const link = section.querySelector<HTMLAnchorElement>('a[href]')!;
    const href = new URL(link.getAttribute('href')!);
    expect(href.pathname).toBe(base);
    expect(Object.fromEntries(href.searchParams)).toEqual({task:'task-a',entry:'src/other.ts',kind:'diff'});
    expect(section.querySelector('.session-tool-file-counts')?.textContent).toBe('+1−1');
    expect(section.querySelector('pre')?.textContent).toBe(patch);
    expect(section.querySelector('pre .hljs-addition .hljs-keyword')?.textContent).toBe('const');
    expect(section.querySelector('pre .session-code-deleted')?.getAttribute('data-old-line')).toBe('1');
    expect(section.querySelector('pre .session-code-added')?.getAttribute('data-line')).toBe('1');
    expect(section.querySelector('pre updated')).toBeNull();
    expect(tool.textContent).not.toContain('该工具暂无输出');
    const click = (ctrlKey: boolean) => link.dispatchEvent(Object.assign(new document.defaultView!.Event('click',{bubbles:true,cancelable:true}),{button:0,ctrlKey}));
    expect(click(true)).toBe(true);
    expect(click(false)).toBe(false);
    await vi.waitFor(() => expect(f.files.querySelector('.content-body')?.textContent).toBe('Diff all'));
    expect(f.history.state?.route.tab).toMatchObject({ path:'src/other.ts', kind:'diff', mode:'all' });
    const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
    files.openFile('src/main.ts','diff');
    await vi.waitFor(() => expect(f.history.state?.route.tab).toMatchObject({path:'src/main.ts',mode:'all'}));
    tabId = f.files.querySelector<HTMLElement>('.file-tab.is-active')!.dataset.key!;
    expect(diffScopes(document).has("本次修改")).toBe(false);
    inline.querySelector<HTMLButtonElement>('.session-tool-patch-open')!.click();
    await vi.waitFor(() => expect(f.files.querySelector('.content-body #L1 .diff-text')?.textContent).toBe('const name = "<updated>";'));
    expect([...diffScopes(document).keys()]).toEqual(["全部改动","已暂存","未暂存","本次修改"]);
    expect(f.history.state?.route.tab).toMatchObject({ id:tabId,path:'src/main.ts',kind:'diff',mode:'recorded',patch:reference });
    expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+'/tool' && url.searchParams.get('tool') === 'edit' && url.searchParams.get('patch') === patchId)).toBe(true);
    expect(f.files.querySelectorAll('.file-tab')).toHaveLength(2);
    expect(f.files.querySelector<HTMLElement>('#D1')!.hidden).toBe(false);
    f.files.querySelector<HTMLButtonElement>('.diff-fold')!.click();
    const keydown = (target: Element, key: string, modifiers = {}) => target.dispatchEvent(Object.assign(
      new document.defaultView!.Event('keydown',{bubbles:true,cancelable:true}),{key,...modifiers}));
    expect(keydown(f.files.querySelector('.content-body')!,'f',{ctrlKey:true})).toBe(false);
    const search = f.files.querySelector<HTMLInputElement>('.workspace-file-find input')!;
    search.value = 'name'; search.dispatchEvent(new document.defaultView!.Event('input'));
    await vi.waitFor(() => expect(f.files.querySelector('.workspace-file-find-count')?.textContent).toBe('2 / 2'));
    expect(f.files.querySelector<HTMLElement>('#D1')!.hidden).toBe(true);
    keydown(search,'Enter');
    expect(f.files.querySelector('.workspace-file-find-count')?.textContent).toBe('1 / 2');
    expect(f.files.querySelector<HTMLElement>('#D1')!.hidden).toBe(false);
    keydown(search,'Escape');
    const changeScope = (mode: string) => chooseDiffScope(document,mode);
    for (const mode of ['staged','unstaged','all']) {
      changeScope(mode);
      await vi.waitFor(() => expect(f.files.querySelector('.content-body')?.textContent).toBe('Diff '+mode));
      expect(f.history.state?.route.tab).toMatchObject({id:tabId,mode,patch:reference});
      expect(diffScopes(document).has("本次修改")).toBe(true);
    }
    changeScope('recorded');
    await vi.waitFor(() => expect(f.files.querySelector('.content-body #L1 .diff-text')?.textContent).toBe('const name = "<updated>";'));
    changeScope('all');
    await vi.waitFor(() => expect(f.files.querySelector('.content-body')?.textContent).toBe('Diff all'));
    diffHref = f.location.href;
    const legacy = new URL(diffHref), patchTabId = '1'.repeat(16);
    legacy.searchParams.delete('patch');
    legacy.hash = 'workspace='+encodeURIComponent(JSON.stringify({v:1,tabs:[
      {id:tabId,path:'src/main.ts',kind:'diff'},
      {id:patchTabId,path:'src/main.ts',kind:'diff',mode:'recorded',patch:reference},
    ],recentTabs:[patchTabId,tabId]}));
    legacyHref = legacy.href;
  } finally { f.document.body.replaceChildren(); }
  const reopened = client(null,'',diffHref,f.fetcher,'',undefined,base);
  try {
    await vi.waitFor(() => expect(reopened.document.querySelector('workspace-files:not([hidden]) .content-body')?.textContent).toBe('Diff all'));
    const panel = reopened.document.querySelector('workspace-files:not([hidden])')!;
    expect(panel.querySelector<HTMLElement>('.file-tab.is-active')?.dataset.key).toBe(tabId);
    expect(panel.querySelector("select[aria-label='Diff 范围']")).toBeNull();
    expect(diffScopes(panel.ownerDocument).has("本次修改")).toBe(true);
  } finally { reopened.document.body.replaceChildren(); }
  const migrated = client(null,'',legacyHref,f.fetcher,'',undefined,base);
  try {
    await vi.waitFor(() => expect(migrated.document.querySelector('workspace-files:not([hidden]) .content-body')?.textContent).toBe('Diff all'));
    const panel = migrated.document.querySelector('workspace-files:not([hidden])')!;
    expect(panel.querySelector<HTMLElement>('.file-tab.is-active')?.dataset.key).toBe(tabId);
    expect(panel.querySelectorAll('.file-tab')).toHaveLength(1);
    expect(diffScopes(panel.ownerDocument).has("本次修改")).toBe(true);
  } finally { migrated.document.body.replaceChildren(); }
});

test("shows files and plan separately and acts on the final answer's exact turn", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  const previewUrl = "http://localhost/turn-preview/signed?turn=earlier", markdown = "# Full answer\r\n";
  const plan = [{text:"Inspect",status:"completed"},{text:"Edit",status:"in_progress"},{text:"Check",status:"pending"}];
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/tasks") return json({groups:[]});
    if (url.pathname === base+"/task") return json({task:url.searchParams.get("task")==="branch"
      ? {...task,id:"branch",title:"Branch",forkSource:{turn:"earlier",task:"task-a",title:"Task"}} : task,
      head:"earlier",plan,turns:[{id:"stopped",timeline:[],status:"cancelled",completedAt:1_700_000_005_000,durationMs:5000},
        {id:"earlier",timeline:[],status:"completed",final:true,hasDetails:true,fileChangeCount:2,
          answer:{html:"<p>Answer excerpt</p>"},answerExport:true,previewUrl,completedAt:1_700_000_083_000,durationMs:83000,
          usage:[{text:"非缓存 1.2K tokens",title:"非缓存: 1,234 tokens"},{text:"总计 10K tokens"},
            {text:"模型调用 3 次"},{text:"150 个工具"}]}]});
    if (url.pathname === base+"/detail") return json({changes:[
      {name:"src/app.ts",entry:"src/app.ts",additions:5,deletions:2},
      {name:"/external/other.ts",additions:1,deletions:0},
    ]});
    if (url.pathname === base+"/answer") return json({markdown,filename:"turn-earlier.md"});
    if (url.pathname === base+"/turn-action") return json({id:JSON.parse(String(init?.body)).action === "fork" ? "branch" : task.id});
    return json({entries:[],total:0,page:0,totalPages:1});
  },"/project",undefined,base);
  try {
    const {document} = f, copied = vi.fn(), download = vi.fn();
    const copy = async (text: string | Promise<string>) => copied(await text);
    (document.defaultView! as unknown as { agentBotMarkdown: object }).agentBotMarkdown = {copy,download};
    await vi.waitFor(() => expect(document.querySelector(".session-plan-trigger")?.textContent).toBe("1/3"));
    expect(document.querySelector(".session-plan-trigger[data-tooltip]")?.getAttribute("aria-label")).toBe("执行计划 1/3");
    const toolbar = document.querySelector('[data-turn=earlier] .session-answer-actions')!;
    expect([...toolbar.querySelectorAll("[data-answer-action]")].map(button => button.getAttribute("data-tooltip")))
      .toEqual(["复制 Markdown","下载 Markdown","重置当前聊天到这一轮","从这一轮创建分支","分享 · 打开 Turn Preview"]);
    const share = toolbar.querySelector<HTMLAnchorElement>('a[data-answer-action="share"]')!;
    expect(share.getAttribute("href")).toBe(previewUrl);
    expect(share.getAttribute("target")).toBe("_blank");
    expect(share.getAttribute("rel")).toBe("noopener noreferrer");
    expect(toolbar.querySelector(".session-answer-ended time")?.getAttribute("datetime")).toBe("2023-11-14T22:14:43.000Z");
    expect(toolbar.querySelector(".session-answer-elapsed")?.textContent).toBe("耗时 01:23");
    const timing = toolbar.querySelector<HTMLElement & {tooltipDetail():string}>(".session-answer-timing")!;
    expect([...timing.children].map(field => field.className)).toEqual(["session-answer-ended", "session-answer-elapsed"]);
    expect(timing.getAttribute("tabindex")).toBe("0");
    expect(timing.getAttribute("data-tooltip")).toBe("本轮统计");
    expect(timing.tooltipDetail()).toBe("非缓存 1.2K tokens · 总计 10K tokens · 模型调用 3 次 · 150 个工具");
    const stoppedToolbar = document.querySelector('[data-turn=stopped] .session-answer-actions')!;
    expect(stoppedToolbar.querySelector("button")).toBeNull();
    expect(stoppedToolbar.querySelector(".session-answer-elapsed")?.textContent).toBe("耗时 00:05");
    expect(stoppedToolbar.querySelector(".session-answer-timing[data-tooltip]")).toBeNull();
    expect(document.querySelector(".session-plan-steps")?.textContent).toBe("InspectEditCheck");
    document.querySelector<HTMLButtonElement>(".session-plan-trigger")!.click();
    expect(document.querySelector(".session-plan-trigger")?.getAttribute("aria-expanded")).toBe("true");
    const files = document.querySelector<HTMLDetailsElement>('[data-turn] details')!;
    const summary = files.querySelector("summary")!;
    expect(summary.querySelector(".session-execution-title")?.textContent).toBe("文件变更");
    expect(summary.querySelector(".session-execution-badge")?.textContent?.trim()).toBe("· 2");
    files.open = true; files.dispatchEvent(new document.defaultView!.Event("toggle"));
    await vi.waitFor(() => expect(files.querySelectorAll(".session-tool-file")).toHaveLength(2));
    expect([...files.querySelectorAll(".session-tool-file a[href]")].map(node => node.textContent)).toEqual(["src/app.ts"]);
    expect([...files.querySelectorAll(".session-tool-file-counts")].map(node => node.textContent)).toEqual(["+5−2","+1"]);
    expect(files.querySelector("[data-tooltip],.session-plan-steps")).toBeNull();
    const click = (action: string) => document.querySelector<HTMLButtonElement>(`.session-answer-actions [data-answer-action=${action}]`)!.click();
    click("copy"); await vi.waitFor(() => expect(copied).toHaveBeenCalledWith(markdown));
    click("download"); await vi.waitFor(() => expect(download).toHaveBeenCalledWith(markdown,"turn-earlier.md"));
    const mutations = () => f.fetcher.mock.calls.filter(([url])=>url.pathname===base+"/turn-action").map(([,init])=>JSON.parse(String(init?.body)));
    click("reset"); await vi.waitFor(() => expect(document.querySelector(".session-answer-actions [role=status]")?.textContent).toBe("已重置到这一轮"));
    click("fork");
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("Branch"));
    expect(mutations()).toEqual([{task:"task-a",turn:"earlier",action:"reset"},{task:"task-a",turn:"earlier",action:"fork"}]);
    expect(document.querySelectorAll(".session-fork-source")).toHaveLength(1);
    const divider = document.querySelector("[data-turn=earlier] .session-fork-source:last-child")!;
    expect(divider.textContent).toBe("分支来自Task");
    divider.querySelector<HTMLButtonElement>("button")!.click();
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("Task"));
    expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+"/task" && url.searchParams.get("task") === "task-a"
      && url.searchParams.get("anchor") === "earlier")).toBe(true);
    expect(document.querySelector(".session-fork-source")).toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test("edits a prompt and follow-up immediately after a live interruption without reloading the task", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",status:"running",project:{name:"project",root:"/project"},workspace};
  const followUp = {id:"steer:one",kind:"user",text:"Follow-up"};
  const turn = {id:"interrupted",status:"running",prompt:"First request",startedAt:1_700_000_000_000,
    promptFiles:[{name:"notes.txt",url:"/attachment"}],timeline:[followUp]};
  const requests: unknown[] = [];
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,head:turn.id,headStatus:turn.status,turns:[turn]};
    if (url.pathname === base+"/prompt-edit") {
      requests.push(JSON.parse(String(init?.body)));
      return {status:"pending"};
    }
    return {groups:[]};
  }}),"/project",undefined,base);
  const {document} = f;
  try {
    const rows = () => [...document.querySelectorAll<HTMLElement>("[data-turn=interrupted] .session-user-row")];
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const [original,follow] = rows();
    expect(document.querySelector(".session-edit-sent-message")).toBeNull();
    const app = document.querySelector("agentbot-workspace") as HTMLElement & {sessions:{applyTail(value:unknown):void}};
    const stopped = {task:{...task,status:"ready"},turn:{...turn,status:"cancelled",editText:turn.prompt,
      timeline:[{...followUp,editText:followUp.text}]}};
    app.sessions.applyTail(stopped);
    expect(rows()[0]).toBe(original);
    const edit = (row:HTMLElement) => {
      row.querySelector<HTMLButtonElement>(".session-edit-sent-message")!.click();
      const input = row.querySelector<HTMLTextAreaElement>(".session-sent-prompt-edit textarea");
      expect(input).not.toBeNull();
      return input!;
    };
    expect(edit(follow!).value).toBe(followUp.text);
    follow!.querySelector<HTMLButtonElement>(".session-queue-edit-close")!.click();
    const input = edit(original!);
    expect(input.value).toBe(turn.prompt);
    expect(input.closest("form")!.querySelector("p")).toBeNull();
    expect(original!.querySelector(".session-queue-save")?.textContent).toBe("发送");
    input.value = "Edited after stop";
    app.sessions.applyTail({...stopped,turn:{...stopped.turn,completedAt:turn.startedAt+1000}});
    expect(input.isConnected).toBe(true);
    input.closest("form")!.dispatchEvent(new document.defaultView!.Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(requests).toEqual([expect.objectContaining({
      task:task.id,turn:turn.id,head:turn.id,text:"Edited after stop",
    })]));
  } finally { document.body.replaceChildren(); }
});

test("selects a sent prompt with its attachments by shortcut or mouse and drags across the pasted draft", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",status:"ready",project:{name:"project",root:"/project"},workspace};
  const turn = {id:"original",status:"completed",timeline:[],prompt:"Review\nthis",editText:"Review\nthis",
    promptImages:[base+"/image?entry=example.png"],promptFiles:[{name:"notes.md",url:base+"/attachment?index=0"}],
    promptQuotes:[{kind:"reference",source:{path:"src/main.ts"}},{kind:"annotation",source:{label:"Chat"},quote:"Why?",note:"Check"}]};
  const downloads: string[] = [];
  const {document} = client(null,"",workspace+"&task=task-a&pane=chat",async url => {
    if (url.pathname === base+"/image" || url.pathname === base+"/attachment") {
      downloads.push(url.pathname);
      return {ok:true,json:async () => ({}),blob:async () => new Blob(["data"],{type:url.pathname.endsWith("image") ? "image/png" : "text/plain"})};
    }
    return {ok:true,json:async () => url.pathname === base+"/session" ? {csrf:"test-grant"}
      : url.pathname === base+"/task" ? {task,head:turn.id,turns:[turn]} : {groups:[]}};
  },"/project",undefined,base);
  const window = document.defaultView!;
  const dispatch = (target: EventTarget,type: string,props: object = {}) => {
    const event = Object.assign(new window.Event(type,{bubbles:true,cancelable:true}),props);
    target.dispatchEvent(event); return event.defaultPrevented;
  };
  const drag = (start: HTMLElement,y: number,pointerType = "mouse",x = 25) => {
    const pointer = {pointerType,pointerId:5,button:0,clientX:25};
    dispatch(start,"pointerdown",{...pointer,clientY:start.tagName === "TEXTAREA" ? 100 : 20});
    dispatch(window,"pointermove",{...pointer,clientY:y,clientX:x});
    if (start.tagName === "TEXTAREA") {
      (start as HTMLTextAreaElement).selectionEnd = 2;
      dispatch(start,"selectionchange");
    }
    dispatch(window,"pointerup",{...pointer,clientY:y,clientX:x});
  };
  const setup = (selector: string) => {
    const form = document.querySelector<HTMLFormElement>(selector)!;
    const input = form.querySelector("textarea")!, strip = form.querySelector<HTMLElement>(".session-draft-images")!;
    input.select = () => { input.selectionStart = 0; input.selectionEnd = input.value.length; };
    input.getBoundingClientRect = () => ({top:80} as DOMRect);
    strip.getBoundingClientRect = () => ({bottom:70} as DOMRect);
    return {form,input,strip,selected:() => form.hasAttribute("data-attachments-selected")};
  };
  try {
    await vi.waitFor(() => expect(document.querySelector(".session-edit-sent-message")).not.toBeNull());
    document.querySelector<HTMLElement>(".session-edit-sent-message")!.click();
    const edit = setup(".session-sent-prompt-edit"), draft = setup(".session-composer");
    expect(dispatch(edit.input,"keydown",{key:"a",ctrlKey:true,isComposing:true})).toBe(false);
    for (const modifier of [{ctrlKey:true},{metaKey:true}]) {
      expect(dispatch(edit.input,"keydown",{key:"a",...modifier})).toBe(true);
      expect(edit.selected()).toBe(true);
      expect(edit.input.selectionEnd).toBe(turn.prompt.length);
      dispatch(edit.input,"blur"); expect(edit.selected()).toBe(false);
    }
    drag(edit.input,90); expect(edit.selected()).toBe(false);
    drag(edit.strip.querySelector("img")!,100,"touch"); expect(edit.selected()).toBe(false);
    drag(edit.strip.querySelector("img")!,100); expect(edit.selected()).toBe(true);
    expect(draft.selected()).toBe(false);
    const data = new Map<string,string>();
    const clipboardData = {getData:(key:string) => data.get(key) ?? "",setData:(key:string,value:string) => data.set(key,value)};
    expect(dispatch(edit.input,"copy",{clipboardData})).toBe(true);
    expect(data.get("text/plain")).toBe(turn.prompt);
    expect(downloads).toEqual([]);
    edit.form.querySelector<HTMLElement>(".session-queue-edit-close")!.click();
    dispatch(draft.input,"paste",{clipboardData});
    draft.input.value = turn.prompt; dispatch(draft.input,"input");
    await vi.waitFor(() => expect(draft.strip.querySelectorAll(".session-image-tile")).toHaveLength(4));
    expect(downloads).toEqual([base+"/image",base+"/attachment"]);
    expect(draft.strip.querySelectorAll("img")).toHaveLength(1);
    expect(draft.strip.textContent).toContain("notes.md");
    expect(draft.strip.querySelector(".session-annotation-label")).not.toBeNull();
    drag(draft.input,20);
    expect(draft.selected()).toBe(true);
    expect([draft.input.selectionStart,draft.input.selectionEnd]).toEqual([0,turn.prompt.length]);
    dispatch(draft.input,"pointerdown");
    expect(draft.selected()).toBe(false);
    drag(draft.strip.querySelector<HTMLElement>(".session-image-remove")!,100);
    expect(draft.selected()).toBe(false);
    drag(draft.strip.querySelector<HTMLElement>(".session-file-label")!,100);
    expect(draft.selected()).toBe(true);
    draft.input.value = ""; dispatch(draft.input,"input");
    expect(draft.selected()).toBe(false);
    drag(draft.strip.querySelector("img")!,20,"mouse",60);
    expect(draft.selected()).toBe(true);
    expect(dispatch(draft.input,"copy",{clipboardData})).toBe(true);
    expect(data.get("text/plain")).toBe("");
  } finally { document.body.replaceChildren(); }
});

test("edits sent prompt attachments in isolation, cancels changes and submits only the chosen files and notes", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",status:"ready",project:{name:"project",root:"/project"},workspace};
  const reference = {kind:"reference",source:{path:"src/index.ts"}};
  const annotation = {kind:"annotation",source:{label:"Chat"},quote:"Question",note:"Before"};
  const turn = {id:"original",status:"completed",timeline:[],prompt:"",editText:"",promptImages:["/one.png","/two.png"],
    promptFiles:[{name:"keep.txt",url:"/attachment"}],promptQuotes:[reference,annotation]};
  const requests: unknown[] = [];
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,head:turn.id,turns:[turn]};
    if (url.pathname === base+"/prompt-edit") { requests.push(JSON.parse(String(init?.body))); return {status:"pending"}; }
    return {groups:[]};
  }}),"/project",undefined,base);
  const {document} = f, Event = document.defaultView!.Event;
  try {
    const open = () => {
      document.querySelector<HTMLElement>(".session-edit-sent-message")!.click();
      return document.querySelector<HTMLFormElement>(".session-sent-prompt-edit")!;
    };
    await vi.waitFor(() => expect(document.querySelector(".session-edit-sent-message")).not.toBeNull());
    const draft = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    draft.value = "Keep this draft"; draft.dispatchEvent(new Event("input"));
    const first = open();
    expect(first.querySelectorAll(".session-image-tile")).toHaveLength(5);
    for (const remove of first.querySelectorAll<HTMLButtonElement>(".session-image-remove")) remove.click();
    expect(first.querySelector<HTMLButtonElement>(".session-queue-save")!.disabled).toBe(true);
    first.querySelector<HTMLButtonElement>(".session-queue-edit-close")!.click();
    const form = open();
    expect(form.querySelectorAll(".session-image-open img")).toHaveLength(2);
    expect(form.querySelectorAll(".session-file-label")).toHaveLength(3);
    form.querySelector<HTMLElement>(".session-image-remove")!.click();
    form.querySelector<HTMLElement>('[aria-label="移除 index.ts"]')!.click();
    form.querySelector<HTMLElement>(".session-annotation-label")!.click();
    const note = form.querySelector<HTMLTextAreaElement>(".session-edit-annotation")!;
    expect(note.value).toBe("Before");
    note.value = "After"; note.dispatchEvent(new Event("input"));
    const paste = Object.assign(new Event("paste",{bubbles:true,cancelable:true}),{clipboardData:{files:[
      new File(["image"],"picture.png",{type:"image/png"}),new File(["new"],"new.txt"),
    ]}});
    form.querySelector("textarea")!.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    expect(form.querySelectorAll(".session-image-tile")).toHaveLength(5);
    expect(document.querySelectorAll(".session-composer .session-image-tile")).toHaveLength(0);
    form.dispatchEvent(new Event("submit",{cancelable:true}));
    await vi.waitFor(() => expect(requests).toEqual([expect.objectContaining({text:"",attachments:{
      keepImages:[1],keepFiles:[0],images:["aW1hZ2U="],files:[{name:"new.txt",data:"bmV3"}],quotes:[{...annotation,note:"After"}],
    }})]));
    expect(draft.value).toBe("Keep this draft");
    expect(form.querySelector<HTMLButtonElement>(".session-attach")!.disabled).toBe(true);
    expect(document.querySelector(".session-prompt-quote .session-quote-note")!.textContent).toBe("Before");
  } finally { document.body.replaceChildren(); }
});

test("edits a sent message at its bubble and refreshes the replacement branch without changing the draft", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",status:"ready",project:{id:"project",name:"project",root:"/project"},workspace};
  const turn = (id:string,text:string) => ({id,prompt:text,editText:text,startedAt:1_700_000_000_000,status:"completed",timeline:[]});
  const old = turn("original","Original"), later = turn("later","Later");
  const requests: Record<string,string>[] = [];
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/prompt-edit") {
      requests.push(JSON.parse(String(init?.body)));
      return requests.length === 1 ? {status:"failed",message:"Send failed",reset:true} : {status:"accepted"};
    }
    if (url.pathname === base+"/task" || url.pathname === base+"/focus") return requests.length < 2
      ? {task,head:"later",turns:[old,later]}
      : {task,head:"new",turns:[turn("new","Edited")],removedHistory:[{revision:1,anchor:null,count:2}]};
    if (url.pathname === base+"/reset-history") return {turns:[{...old,removed:true},{...later,removed:true}]};
    return {groups:[]};
  }}),"/project",undefined,base);
  const {document} = f, Event = document.defaultView!.Event;
  try {
    const control = () => document.querySelector<HTMLButtonElement>("[data-turn=original] .session-edit-sent-message");
    await vi.waitFor(() => expect(control()).not.toBeNull());
    const time = document.querySelector("[data-turn=original] .session-prompt-meta > .session-prompt-time");
    expect(time?.nextElementSibling).toBe(control());
    const draft = document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    draft.value = "Draft in progress"; draft.dispatchEvent(new Event("input"));
    control()!.click();
    const form = document.querySelector<HTMLFormElement>("[data-turn=original] .session-sent-prompt-edit")!;
    expect(form.querySelector(".session-queue-save")?.textContent).toBe("发送");
    expect(form.querySelector("p")).toBeNull();
    const input = form.querySelector("textarea")!;
    expect(input.value).toBe("Original");
    expect(control()!.hidden).toBe(true);
    input.value = "Edited";
    const submit = () => form.dispatchEvent(new Event("submit",{cancelable:true}));
    submit();
    await vi.waitFor(() => expect(form.textContent).toContain("Send failed"));
    expect(input.readOnly).toBe(true);
    submit();
    await vi.waitFor(() => expect(document.querySelector("[data-turn=new] .session-message-text")?.textContent).toBe("Edited"));
    expect(requests).toEqual([expect.objectContaining({task:"task-a",turn:"original",head:"later",text:"Edited"}),requests[0]]);
    expect(document.querySelector(".session-timeline > [data-turn=original]")).toBeNull();
    expect(draft.value).toBe("Draft in progress");
    const removed = document.querySelector<HTMLDetailsElement>(".session-removed-history")!;
    expect(removed.nextElementSibling?.getAttribute("data-turn")).toBe("new");
    removed.open = true; removed.dispatchEvent(new Event("toggle"));
    await vi.waitFor(() => expect(removed.querySelector("[data-turn=original]")).not.toBeNull());
    expect(removed.querySelector(".session-edit-sent-message")).toBeNull();
  } finally { document.body.replaceChildren(); }
});

test("groups turns removed by reset in one initially closed disclosure before new turns", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  const completed = (id: string) => ({id,timeline:[],status:"completed",prompt:id,final:true,answerExport:true,answer:{html:`<p>${id}</p>`}});
  let reset = false, continued = false;
  const respond = async (url: URL) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/turn-action") { reset = true; return {id:task.id}; }
    if (url.pathname === base+"/task") {
      const turns = [completed("kept"),...(reset ? continued ? [completed("new")] : [] : [completed("old-a"),completed("old-b")])];
      return {task,head:turns.at(-1)?.id,turns,removedHistory:reset ? [{revision:3,anchor:"kept",count:2}] : undefined};
    }
    if (url.pathname === base+"/reset-history") {
      expect(url.searchParams.get("revision")).toBe("3");
      return url.searchParams.has("after") ? {turns:[{...completed("old-b"),removed:true}]}
        : {turns:[{...completed("old-a"),removed:true}],next:"old-a"};
    }
    return {groups:[],entries:[],total:0,page:0,totalPages:1};
  }});
  const url = workspace+"&task=task-a&pane=chat";
  const f = client(null,"",url,respond,"/project",undefined,base);
  const directTurns = (document: Document) => [...document.querySelectorAll<HTMLElement>(".session-timeline > [data-turn]")].map(node => node.dataset.turn);
  try {
    const {document} = f;
    await vi.waitFor(() => expect(directTurns(document)).toEqual(["kept","old-a","old-b"]));
    document.querySelector<HTMLButtonElement>('[data-turn=kept] [data-answer-action=reset]')!.click();
    await vi.waitFor(() => expect(document.querySelector(".session-removed-history > summary")?.textContent).toBe("重置移除的轮次 · 2"));
    const group = document.querySelector<HTMLDetailsElement>(".session-removed-history")!;
    expect(group.hasAttribute("open")).toBe(false);
    expect(directTurns(document)).toEqual(["kept"]);
    expect(group.previousElementSibling?.getAttribute("data-turn")).toBe("kept");
    expect(f.fetcher.mock.calls.some(([url]) => url.pathname === base+"/reset-history")).toBe(false);
    group.open = true;
    group.dispatchEvent(new document.defaultView!.Event("toggle"));
    await vi.waitFor(() => expect(group.querySelector('[data-turn="old-a"]')).not.toBeNull());
    expect(group.querySelector('[data-answer-action="reset"],[data-answer-action="fork"]')).toBeNull();
    group.querySelector<HTMLButtonElement>("button.session-more")!.click();
    await vi.waitFor(() => expect(group.querySelectorAll("[data-turn]").length).toBe(2));
  } finally { f.document.body.replaceChildren(); }

  continued = true;
  const reopened = client(null,"",url,respond,"/project",undefined,base);
  try {
    await vi.waitFor(() => expect(directTurns(reopened.document)).toEqual(["kept","new"]));
    const group = reopened.document.querySelector(".session-removed-history")!;
    expect(group.previousElementSibling?.getAttribute("data-turn")).toBe("kept");
    expect(group.nextElementSibling?.getAttribute("data-turn")).toBe("new");
    expect(group.hasAttribute("open")).toBe(false);
  } finally { reopened.document.body.replaceChildren(); }
});

test("reset groups keep their own anchors and pages across repeated edits and older history loads", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  const turn = (id:string) => ({id,timeline:[],status:"completed",prompt:id,final:true,answer:{html:"<p>Done</p>"}});
  const removedHistory = [
    {revision:1,anchor:"older",count:2}, {revision:2,anchor:"archived",count:3},
    {revision:3,anchor:"kept",count:1}, {revision:4,anchor:"kept",count:1},
  ];
  const requests: string[] = [];
  const {document} = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return url.searchParams.has("before")
      ? {task,head:"new",turns:[turn("older")],more:false}
      : {task,head:"new",turns:[turn("kept"),turn("new")],more:true,removedHistory};
    if (url.pathname === base+"/reset-history") {
      const revision = url.searchParams.get("revision")!;
      requests.push(revision);
      return {turns:[{...turn(revision === "3" ? "archived" : "stopped"),removed:true}]};
    }
    return {groups:[],entries:[],total:0,page:0,totalPages:1};
  }}),"/project",undefined,base);
  try {
    const groups = () => [...document.querySelectorAll<HTMLDetailsElement>(".session-timeline > .session-removed-history")];
    await vi.waitFor(() => expect(groups()).toHaveLength(2));
    const [first,second] = groups();
    expect(first!.previousElementSibling?.getAttribute("data-turn")).toBe("kept");
    expect(second!.nextElementSibling?.getAttribute("data-turn")).toBe("new");
    expect(requests).toEqual([]);
    const expand = (node:HTMLDetailsElement) => { node.open = true; node.dispatchEvent(new document.defaultView!.Event("toggle")); };
    expand(second!);
    await vi.waitFor(() => expect(second!.querySelector("[data-turn=stopped]")).not.toBeNull());
    expect(requests).toEqual(["4"]);
    expand(first!);
    await vi.waitFor(() => expect(first!.querySelector("[data-turn=archived] + .session-removed-history > summary")?.textContent)
      .toBe("重置移除的轮次 · 3"));
    document.querySelector<HTMLButtonElement>(".session-older")!.click();
    await vi.waitFor(() => expect(groups()).toHaveLength(3));
    expect(groups()[0]!.previousElementSibling?.getAttribute("data-turn")).toBe("older");
    expect(groups()[0]!.querySelector("summary")?.textContent).toBe("重置移除的轮次 · 2");
    expect(groups()[2]).toBe(second);
    expect(second!.open).toBe(true);
    expect(requests).toEqual(["4","3"]);
  } finally { document.body.replaceChildren(); }
}, 15_000);

test("opening execution details at the bottom holds their titles through a delayed tool response", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  let finish: ((response: WorkspaceResponse) => void) | undefined;
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => {
    const json = (data: unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/tasks") return json({groups:[]});
    if (url.pathname === base+"/task") return json({
      task:{id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace},
      turns:[{id:"turn-a",status:"completed",final:true,timeline:[{id:"tools:edit",kind:"execution",title:"Execution",
        tools:[{id:"edit",kind:"command",title:"Tool",status:"completed"}]}]}],
    });
    if (url.pathname === base+"/tool") return new Promise(resolve => { finish = resolve; });
    return json({entries:[],total:0,page:0,totalPages:1});
  },"/project",undefined,base);
  try {
    const {document} = f, Event = document.defaultView!.Event;
    await vi.waitFor(() => expect(document.querySelector("[data-tool=edit]")).not.toBeNull());
    const body = document.querySelector<HTMLElement>(".session-chat-body")!, turn = document.querySelector<HTMLElement>("[data-turn=turn-a]")!;
    const group = turn.querySelector<HTMLDetailsElement>("[data-execution-group]")!, tool = group.querySelector<HTMLDetailsElement>("[data-tool=edit]")!;
    const groupTitle = group.querySelector("summary")!, toolTitle = tool.querySelector("summary")!;
    const height = () => 600 + (group.open ? 40 : 0) + (tool.querySelector(".session-tool-texts") ? 200 : 0);
    const box = (top: number, bottom: number) => ({top,bottom}) as DOMRect;
    let top = 0;
    Object.defineProperties(body,{
      clientHeight:{value:400},scrollHeight:{get:height},
      scrollTop:{get:() => top,set:(value: number) => { top = Math.max(0,Math.min(height()-400,value)); }},
    });
    body.getBoundingClientRect = () => box(0,400);
    turn.getBoundingClientRect = () => box(-top,height()-top);
    groupTitle.getBoundingClientRect = () => box(535-top,563-top);
    toolTitle.getBoundingClientRect = () => box(564-top,593-top);
    const observer = f.resizeObservers.find(observer => observer.target === body)!;
    const open = (details: HTMLDetailsElement, summary: HTMLElement) => {
      if (summary.dispatchEvent(new Event("click",{bubbles:true,cancelable:true}))) details.open = true;
      details.dispatchEvent(new Event("toggle"));
    };

    const jump = document.querySelector<HTMLButtonElement>(".session-jump")!;
    jump.click(); observer.fire(); expect(body.scrollTop).toBe(200);
    open(group,groupTitle); observer.fire();
    expect(groupTitle.getBoundingClientRect().top).toBe(335);

    jump.click();
    expect(body.scrollTop).toBe(240);
    open(tool,toolTitle); observer.fire();
    expect(toolTitle.getBoundingClientRect().top).toBe(324);
    expect(tool.textContent).toContain("正在读取");
    await vi.waitFor(() => expect(finish).toBeDefined());
    finish!({ok:true,json:async () => ({output:"Tool output"})});
    await vi.waitFor(() => expect(tool.querySelector(".session-tool-output")?.textContent).toBe("Tool output"));
    observer.fire();
    expect(toolTitle.getBoundingClientRect().top).toBe(324);
    expect(body.scrollTop).toBe(240);
    expect(jump.hidden).toBe(false);
  } finally { f.document.body.replaceChildren(); }
});

test("loads log pages on scroll and keeps manually opened tools through the final answer", async () => {
  const base = '/workspace-app', workspace = 'http://localhost/workspace/token?path=/project';
  const task = { id:'task-a', title:'Task', project:{ name:'project', root:'/project' }, workspace };
  const turn = { id:'turn-a', status:'running', final:false, timeline:[
    { id:'notice', kind:'assistant', rich:{html:'<p>Progress stays visible.</p>'} },
    { id:'tools:read', kind:'execution', title:'Tools', tools:[{ id:'read', title:'Read', status:'completed' }] },
  ] };
  let pageRequests = 0;
  const json = (data: unknown) => ({ok:true,json:async () => data});
  const f = client(null,'',workspace+'&task=task-a&pane=chat',async url => {
    if (url.pathname === base+'/session') return json({ csrf:'test-grant' });
    if (url.pathname === base+'/tasks') return json({ groups:[] });
    if (url.pathname === base+'/task') return json({task,head:turn.id,headStatus:turn.status,turns:[turn]});
    if (url.pathname === base+'/tool') {
      if (!url.searchParams.has('offset')) return json({output:'Page one\n',remaining:['output'],next:32_000,revision:'r1'});
      if (++pageRequests === 1) return {ok:false,status:503,json:async () => ({error:'Log temporarily unavailable'})};
      return json({ output:'Page two', remaining:[], revision:'r1' });
    }
    return json({ entries:[], total:0, page:0, totalPages:1 });
  },'/project',undefined,base);
  try {
    const {document} = f;
    await vi.waitFor(() => expect(document.querySelector('[data-tool=read]')).not.toBeNull());
    const app = document.querySelector('agentbot-workspace') as HTMLElement & { sessions: { applyTail(tail: unknown): void } };
    const group = document.querySelector<HTMLDetailsElement>('[data-execution-group]')!, tool = group.querySelector<HTMLDetailsElement>('[data-tool=read]')!;
    const reveal = (node: HTMLDetailsElement) => { node.open = true; node.dispatchEvent(new document.defaultView!.Event('toggle')); };
    expect(group.open).toBe(false);
    reveal(group); reveal(tool);
    await vi.waitFor(() => expect(tool.querySelector('.session-tool-output')?.textContent).toBe('Page one\n'));
    const output = tool.querySelector<HTMLElement>('.session-tool-output')!;
    const logs = tool.querySelector<HTMLElement>('.session-tool-texts')!;
    Object.defineProperties(logs,{clientHeight:{value:200},scrollHeight:{value:1_000},clientWidth:{value:220},scrollWidth:{value:600}});
    const scroll = () => logs.dispatchEvent(new document.defaultView!.Event('scroll'));
    logs.scrollLeft = 380; logs.scrollTop = 100; scroll(); expect(pageRequests).toBe(0);
    logs.scrollTop = 760; scroll(); scroll();
    const more = tool.querySelector<HTMLButtonElement>('.session-more')!;
    await vi.waitFor(() => expect(more.textContent).toBe('重试读取'));
    scroll(); expect(pageRequests).toBe(1);
    more.click(); await vi.waitFor(() => expect(output.textContent).toBe('Page one\nPage two'));
    expect(more.hidden).toBe(true);
    expect([logs.scrollTop,logs.scrollLeft]).toEqual([760,380]);
    expect(f.fetcher.mock.calls.at(-1)?.[0].searchParams.get('revision')).toBe('r1');

    const idleIcon = group.querySelector('summary > svg')?.innerHTML;
    const latest = {...turn,timeline:[turn.timeline[0],{...turn.timeline[1],title:'Latest native heading',tools:[
      {id:'read',title:'Read',status:'completed'},{id:'working',title:'Check',status:'running'},
    ]}]};
    app.sessions.applyTail({task,turn:{...latest,answer:{html:'<p>Streaming text</p>'}}});
    expect(group.open).toBe(true);
    expect(group.firstElementChild?.textContent).toContain('Latest native heading');
    expect(group.querySelector('[data-tool=read]')).toBe(tool);
    expect(group.hasAttribute('data-tool-running')).toBe(true);
    expect(group.querySelector('summary > svg')?.innerHTML).not.toBe(idleIcon);
    const final = {...latest,status:'completed',final:true,answer:{html:'<p>Final text</p>'}};
    app.sessions.applyTail({task,turn:final});
    expect(group.open).toBe(true); expect(tool.open).toBe(true);
    expect(tool.querySelector('.session-tool-output')).toBe(output);
    expect(group.hasAttribute('data-tool-running')).toBe(false);
    expect(group.querySelector('summary > svg')?.innerHTML).toBe(idleIcon);
    expect(document.querySelector('.session-message.assistant:last-of-type')?.textContent).toBe('Final text');
    expect(document.querySelector('.session-commentary')?.textContent).toBe('Progress stays visible.');
    const shortened = {...final,compact:true,timeline:[final.timeline[0]]};
    app.sessions.applyTail({task,turn:shortened});
    expect(group.isConnected).toBe(true);
    expect(tool.open).toBe(true);
    group.open = false;
    app.sessions.applyTail({task,turn:{...final,delivered:true}});
    expect(group.open).toBe(false); expect(tool.open).toBe(true);
  } finally { f.document.body.replaceChildren(); }
});

test("reveals the current task's group when a deep link resolves after the task catalogue", async () => {
  const workspace = 'http://localhost/workspace/token?path=/project', appBase = '/workspace-app';
  const other = { id:'other', name:'Other', count:1 }, project = { id:'project', name:'Project', root:'/project', count:1 };
  let finish!: (response: WorkspaceResponse) => void;
  const f = client(null,'',workspace+'&task=chosen',async (url) => {
    if (url.pathname === appBase+'/session') return { ok:true, json:async () => ({ csrf:'test-grant' }) };
    if (url.pathname === appBase+'/task') return new Promise(resolve => { finish = resolve; });
    if (url.pathname === appBase+'/tasks') return { ok:true, json:async () => url.searchParams.has('project')
      ? { items:[{ id:url.searchParams.get('project') === 'project' ? 'chosen' : 'sibling', title:'Task' }] }
      : { groups:[other,project] } };
    return { ok:true, json:async () => ({ entries:[], total:0, page:0, totalPages:1 }) };
  },'/project',undefined,appBase);
  try {
    await vi.waitFor(() => expect(f.document.querySelectorAll('.session-project')).toHaveLength(2));
    const group = f.document.querySelector<HTMLDetailsElement>('.session-project:nth-child(2)')!;
    expect(group.open).toBe(false);
    finish({ ok:true, json:async () => ({ task:{ id:'chosen', title:'Task', project, workspace }, turns:[] }) });
    await vi.waitFor(() => expect(group.open).toBe(true));
  } finally { f.document.body.replaceChildren(); }
});

test("delegates one tooltip to disabled controls and updates or dismisses it without losing existing descriptions", async () => {
  const f = client(), { document } = f;
  const app = document.querySelector('agentbot-workspace')!, tip = app.querySelector<HTMLElement>('[role=tooltip]')!;
  const control = app.querySelector<HTMLButtonElement>('.locate-current-file')!;
  expect(control.disabled).toBe(true);
  const rect = { left: 5, top: 20, right: 39, bottom: 54, width: 34, height: 34 };
  Object.defineProperty(control,'getClientRects',{ value: () => [rect] });
  Object.defineProperty(control,'getBoundingClientRect',{ value: () => rect });
  control.setAttribute('aria-describedby','existing'); control.dataset.tooltipShortcut = 'Example shortcut';
  try {
    const hover = (pointerType: string) => control.dispatchEvent(Object.assign(new document.defaultView!.Event('pointerover',{ bubbles: true }),{ pointerType }));
    hover('touch'); expect(tip.hidden).toBe(true);
    hover('mouse');
    await vi.waitFor(() => expect(tip.hidden).toBe(false),{ timeout: 1_000 });
    expect(tip.textContent).toBe('在列表中定位当前文件Example shortcut');
    expect(control.getAttribute('aria-describedby')).toBe('existing '+tip.id);
    control.dataset.tooltip = '新提示 <b>literal</b>';
    await vi.waitFor(() => expect(tip.textContent).toContain('新提示 <b>literal</b>'));
    expect(tip.querySelector('b')).toBeNull();
    app.querySelector('.file-navigation')!.dispatchEvent(new document.defaultView!.Event('scroll',{ bubbles:true }));
    expect(tip.hidden).toBe(false);
    document.defaultView!.dispatchEvent(Object.assign(new document.defaultView!.Event('keydown'),{ key: 'Escape' }));
    expect(tip.hidden).toBe(true);
    expect(control.getAttribute('aria-describedby')).toBe('existing');
  } finally { document.body.replaceChildren(); }
  expect(tip.isConnected).toBe(false);
});

test("mouse double-click drops only trailing word spacing in chat and file previews", () => {
  const {document} = client(), window = document.defaultView!;
  try {
    const chat = document.createElement("div");
    chat.className = "session-turn-content";
    document.querySelector("workspace-chat")!.append(chat);
    const preview = document.querySelector<HTMLElement>(".content-body")!;
    const highlights = new Map<string,Set<Range>>();
    Object.defineProperty(window,"CSS",{value:{highlights},configurable:true});
    const setEnd = vi.fn(), copy = {startOffset:2,setEnd:vi.fn()};
    const press = (target: HTMLElement, text: string, clicks = 2, pointerType = "mouse") => {
      setEnd.mockClear();
      copy.setEnd.mockClear();
      target.textContent = "x " + text + "next";
      const range = {commonAncestorContainer:target.firstChild, startOffset:2, toString:() => text, setEnd, cloneRange:() => copy};
      window.getSelection = () => ({rangeCount:1,isCollapsed:false,getRangeAt:() => range} as unknown as Selection);
      const down = {button:0,clientX:20,clientY:10,pointerId:1,pointerType};
      target.dispatchEvent(Object.assign(new window.Event("pointerdown",{bubbles:true}),down));
      target.dispatchEvent(Object.assign(new window.Event("mousedown",{bubbles:true}),down,{detail:clicks}));
      return down;
    };
    const select = (target: HTMLElement, text: string, clicks = 2, dx = 0, pointerType = "mouse") => {
      const down = press(target,text,clicks,pointerType);
      window.dispatchEvent(Object.assign(new window.Event("pointerup"),down,{clientX:20+dx}));
    };
    const frames: FrameRequestCallback[] = [];
    window.requestAnimationFrame = callback => frames.push(callback);
    const paint = () => frames.splice(0).forEach(callback => callback(0));
    for (const target of [chat,preview]) {
      const down = press(target,"hello   ");
      paint(); // The second press is still held when the selection is first painted.
      expect(target.classList.contains("workspace-word-held")).toBe(true);
      expect(highlights.get("workspace-word-click")).toContain(copy);
      expect(copy.setEnd.mock.calls[0]?.[0]).toBe(target.firstChild);
      expect(copy.setEnd.mock.calls[0]?.[1]).toBe(7);
      expect(setEnd).not.toHaveBeenCalled();
      window.dispatchEvent(Object.assign(new window.Event("pointerup"),down));
      expect(setEnd.mock.calls[0]?.[0]).toBe(target.firstChild);
      expect(setEnd.mock.calls[0]?.[1]).toBe(7);
      expect(target.classList.contains("workspace-word-held")).toBe(false);
      expect(highlights.has("workspace-word-click")).toBe(false);
      select(target,"变量名\t");
      expect(setEnd.mock.calls[0]?.[1]).toBe(5);
      paint();
      expect(setEnd).toHaveBeenCalledTimes(1);
      expect(copy.setEnd).not.toHaveBeenCalled();
    }
    const drag = press(chat,"hello ");
    paint();
    chat.dispatchEvent(Object.assign(new window.Event("pointermove",{bubbles:true}),drag,{buttons:1,clientX:40}));
    expect(chat.classList.contains("workspace-word-held")).toBe(false);
    expect(highlights.has("workspace-word-click")).toBe(false);
    window.dispatchEvent(Object.assign(new window.Event("pointerup"),drag));
    expect(setEnd).not.toHaveBeenCalled();
    const held = press(chat,"hello ");
    paint();
    chat.dispatchEvent(new window.Event("copy",{bubbles:true}));
    expect(setEnd.mock.calls[0]?.[1]).toBe(7);
    expect(highlights.has("workspace-word-click")).toBe(false);
    window.dispatchEvent(Object.assign(new window.Event("pointerup"),held));
    expect(setEnd).toHaveBeenCalledTimes(1);
    const touch = press(preview,"hello ",2,"touch");
    paint();
    window.dispatchEvent(Object.assign(new window.Event("pointerup"),touch));
    expect(setEnd).not.toHaveBeenCalled();
    expect(copy.setEnd).not.toHaveBeenCalled();
    Object.defineProperty(window,"CSS",{value:undefined});
    const fallback = press(preview,"hello ");
    paint();
    expect(setEnd.mock.calls[0]?.[1]).toBe(7);
    window.dispatchEvent(Object.assign(new window.Event("pointerup"),fallback));
    expect(setEnd).toHaveBeenCalledTimes(1);
    for (const text of ["hello","    ","hello world ","hello\n"]) {
      select(preview,text);
      expect(setEnd).not.toHaveBeenCalled();
    }
    for (const [clicks,dx,type] of [[1,0,"mouse"],[3,0,"mouse"],[2,20,"mouse"],[2,0,"touch"]] as const) {
      select(chat,"hello ",clicks,dx,type);
      expect(setEnd).not.toHaveBeenCalled();
    }
    for (const name of ["textarea","span"]) {
      const control = document.createElement(name);
      if (name === "span") control.className = "line-number";
      preview.append(control);
      select(control,"hello ");
      expect(setEnd).not.toHaveBeenCalled();
    }
  } finally { document.body.replaceChildren(); }
});

test("brings selection actions back on hover and opens annotations with Enter even after they hide", async () => {
  vi.useFakeTimers();
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",workspace,project:{name:"project",root:"/project"}};
  const f = client(null,"file.ts",workspace+"&task=task-a&pane=files",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[]};
    if (url.searchParams.get("api") === "file") return {html:'<div class="markdown-body"><p data-source-start="7" data-source-end="7">Selected text and adjacent words</p></div>'};
    return {entries:[],total:0,page:0,totalPages:1};
  }}),"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    const app = document.querySelector("agentbot-workspace")!;
    await vi.waitFor(() => expect(app.querySelector(".markdown-body p")).not.toBeNull());
    const paragraph = app.querySelector(".markdown-body p")!, text = paragraph.firstChild!;
    const content = paragraph.closest(".content-body")!, actions = app.querySelector<HTMLElement>(".workspace-selection-actions")!;
    f.files.dataset.view = "list"; // In wide layouts the preview remains visible beside the list.
    const rect = {left:40,top:40,right:120,bottom:60,width:80,height:20};
    Object.defineProperties(content, {
      clientWidth:{value:600},clientHeight:{value:400},clientLeft:{value:0},clientTop:{value:0},
      getBoundingClientRect:{value:() => ({left:0,top:0,right:600,bottom:400,width:600,height:400})},
    });
    let viewportWidth = 1280;
    Object.defineProperties(document.documentElement,{clientWidth:{get:() => viewportWidth},clientHeight:{value:800}});
    Object.defineProperty(actions,"getBoundingClientRect",{value:() => ({width:56,height:28})});
    const range = {commonAncestorContainer:text,startContainer:text,endContainer:text,startOffset:0,endOffset:13,
      cloneRange:() => ({...range,selectNodeContents() { this.toString = () => ""; }}),collapse:() => {},selectNodeContents:() => {},setStart:() => {},setEnd:() => {},
      intersectsNode:(node: Node) => node === paragraph,
      getClientRects:() => [rect],getBoundingClientRect:() => rect,toString:() => "Selected text"};
    let collapsed = false;
    window.getSelection = () => ({rangeCount:1,isCollapsed:collapsed,getRangeAt:() => range,toString:() => "Selected text"} as unknown as Selection);
    const moved = (x: number) => paragraph.dispatchEvent(Object.assign(new window.Event("pointermove",{bubbles:true}),
      {pointerType:"mouse",buttons:0,clientX:x,clientY:50}));
    const changed = () => document.dispatchEvent(new window.Event("selectionchange"));
    changed();
    expect(actions.hidden).toBe(false);
    expect(actions.style.left).toBe("64px");
    viewportWidth = 100;
    window.dispatchEvent(new window.Event("resize"));
    expect(actions.style.left).toBe("44px");
    viewportWidth = 1280;
    window.dispatchEvent(new window.Event("resize"));
    await vi.advanceTimersByTimeAsync(3000);
    expect(actions.hidden).toBe(true);

    moved(150);
    expect(actions.hidden).toBe(true);
    moved(75);
    await vi.advanceTimersByTimeAsync(6000);
    expect(actions.hidden).toBe(false);
    moved(150);
    await vi.advanceTimersByTimeAsync(4999);
    expect(actions.hidden).toBe(false);
    moved(75);
    await vi.advanceTimersByTimeAsync(1000);
    expect(actions.hidden).toBe(false);
    moved(150);
    await vi.advanceTimersByTimeAsync(5000);
    expect(actions.hidden).toBe(true);

    moved(75);
    expect(actions.hidden).toBe(false);
    collapsed = true; changed();
    expect(actions.hidden).toBe(true);

    const form = app.querySelector<HTMLFormElement>(".workspace-annotation-editor")!;
    const input = form.querySelector("textarea")!;
    const enter = (target: Element, options = {}) => {
      const event = Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),{key:"Enter",...options});
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(enter(paragraph)).toBe(false);
    collapsed = false; changed();
    moved(150); await vi.advanceTimersByTimeAsync(5000);
    expect(actions.hidden).toBe(true);
    expect(enter(paragraph,{shiftKey:true})).toBe(false);
    expect(enter(paragraph,{isComposing:true})).toBe(false);
    const editable = document.createElement("input"); content.append(editable);
    expect(enter(editable)).toBe(false);
    expect(form.hidden).toBe(true);

    document.createRange = () => range.cloneRange() as unknown as Range;
    form.getBoundingClientRect = () => rect as DOMRect;
    form.querySelector<HTMLElement>(".workspace-annotation-measure")!.getBoundingClientRect = () => rect as DOMRect;
    expect(enter(paragraph)).toBe(true);
    expect(form.hidden).toBe(false);
    expect(vi.mocked(window.HTMLElement.prototype.focus).mock.contexts.at(-1)).toBe(input);
  } finally { f.document.body.replaceChildren(); vi.useRealTimers(); }
});

test("composer tooltips time out and list the send and queue shortcuts on the right", async () => {
  vi.useFakeTimers();
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const f = client(null,"",workspace+"&task=task-a",async url => ({ok:true,json:async() => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/tasks") return {groups:[]};
    if (url.pathname === base+"/task") return {task:{id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace},
      head:"turn-a",headStatus:"running",turns:[]};
    return {entries:[],total:0,page:0,totalPages:1};
  }}),"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelector(".session-composer .session-primary")?.getAttribute("aria-label")).toBe("追加到当前轮次"));
    const tip = document.querySelector<HTMLElement>("[role=tooltip]")!;
    const send = document.querySelector<HTMLButtonElement>(".session-composer .session-primary")!;
    expect(send.disabled).toBe(true);
    const rect = {left:5,top:60,right:39,bottom:94,width:34,height:34};
    const hover = (node: Element, type = "pointerover") => node.dispatchEvent(Object.assign(
      new window.Event(type,{bubbles:true}),{pointerType:"mouse",relatedTarget:null}));
    for (const [selector,label] of [[".session-attach","添加附件"],[".session-stop","停止"],[".session-schedule","定时任务"],[".session-composer .session-primary","追加到当前轮次"]]) {
      const control = document.querySelector<HTMLButtonElement>(selector!)!;
      Object.defineProperty(control,"getClientRects",{value:() => [rect]});
      Object.defineProperty(control,"getBoundingClientRect",{value:() => rect});
      hover(control);
      await vi.advanceTimersByTimeAsync(400);
      expect(tip.hidden).toBe(false);
      expect(tip.firstElementChild!.textContent).toBe(label);
      expect(tip.querySelector("kbd")?.hasAttribute("hidden")).toBe(control !== send);
    }
    expect(tip.children[1]?.textContent).toBe("Enter");
    expect(tip.querySelector(".workspace-tooltip-detail")?.textContent).toBe("发送排队消息");
    expect(tip.querySelector("kbd.workspace-tooltip-detail-shortcut")?.textContent).toBe("Ctrl+Enter / Alt+Enter");
    expect(tip.querySelector(".workspace-tooltip-note")?.textContent).toContain("/queue");
    await vi.advanceTimersByTimeAsync(4999);
    expect(tip.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(tip.hidden).toBe(true);
    expect(send.hasAttribute("aria-describedby")).toBe(false);
    hover(send.querySelector("svg")!);
    await vi.advanceTimersByTimeAsync(400);
    expect(tip.hidden).toBe(true);
    hover(send,"pointerout"); hover(send);
    await vi.advanceTimersByTimeAsync(400);
    expect(tip.hidden).toBe(false);
    hover(tip.firstElementChild!);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(tip.hidden).toBe(false);
    const text = tip.firstElementChild!;
    text.dispatchEvent(Object.assign(new window.Event("pointerdown",{bubbles:true}),{button:0,pointerId:1}));
    text.dispatchEvent(new window.Event("click",{bubbles:true}));
    expect(tip.hidden).toBe(false);
    let collapsed = false;
    window.getSelection = () => ({anchorNode:text.firstChild,focusNode:text.firstChild,isCollapsed:collapsed} as Selection);
    document.dispatchEvent(new window.Event("selectionchange"));
    hover(send);
    window.dispatchEvent(Object.assign(new window.Event("pointerup"),{pointerId:1}));
    await vi.advanceTimersByTimeAsync(6000);
    expect(tip.hidden).toBe(false);
    collapsed = true;
    document.dispatchEvent(new window.Event("selectionchange"));
    await vi.advanceTimersByTimeAsync(4999);
    expect(tip.hidden).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(tip.hidden).toBe(true);
  } finally { f.document.body.replaceChildren(); vi.useRealTimers(); }
});

test("reveals shortcuts on visible buttons only while the platform modifier is held", async () => {
  vi.useFakeTimers();
  const {document} = client(), window = document.defaultView!;
  try {
    Object.defineProperty(window,"innerHeight",{value:800,configurable:true});
    const search = document.querySelector<HTMLButtonElement>(".open-command-palette")!;
    const locate = document.querySelector<HTMLButtonElement>(".locate-current-file")!;
    const hints = document.querySelector<HTMLElement>(".workspace-shortcut-hints")!;
    locate.setAttribute("aria-keyshortcuts","Control+K Meta+K");
    const rect = {left:20,top:20,right:50,bottom:50,width:30,height:30};
    for (const control of document.querySelectorAll<HTMLElement>("button,a,[role=button]")) {
      Object.defineProperty(control,"getClientRects",{value:() => !control.hidden && (control === search || control === locate) ? [rect] : []});
      Object.defineProperty(control,"getBoundingClientRect",{value:() => rect});
    }
    const key = (type: string, name: string) => window.dispatchEvent(Object.assign(new window.Event(type),{key:name}));
    key("keydown","Control");
    await vi.advanceTimersByTimeAsync(499);
    expect(hints.hidden).toBe(true);
    key("keyup","Control");
    await vi.advanceTimersByTimeAsync(500);
    expect(hints.hidden).toBe(true);
    locate.hidden = true;
    key("keydown","Control");
    await vi.advanceTimersByTimeAsync(500);
    expect(hints.hidden).toBe(false);
    expect([...hints.querySelectorAll("kbd")].map(node => node.textContent)).toEqual(["Ctrl+P"]);
    key("keyup","Control");
    expect(hints.hidden).toBe(true);
    expect(hints.childElementCount).toBe(0);
    key("keydown","Control");
    key("keydown","p");
    await vi.advanceTimersByTimeAsync(500);
    expect(hints.hidden).toBe(true);
  } finally { document.body.replaceChildren(); vi.useRealTimers(); }
});

test("text buttons skip duplicate tooltips and file rows show the path only when the name is clipped", async () => {
  vi.useFakeTimers();
  const f = client(), {document} = f;
  try {
    await vi.waitFor(() => expect(document.querySelector('.tree-file[data-file-path="file.ts"]')).not.toBeNull());
    const app = document.querySelector("agentbot-workspace")!, tip = app.querySelector<HTMLElement>("[role=tooltip]")!;
    const row = app.querySelector<HTMLButtonElement>('.tree-file[data-file-path="file.ts"]')!;
    const name = row.querySelector("span")!, plain = document.createElement("button");
    plain.textContent = "更多任务"; plain.setAttribute("aria-label","加载更多任务"); app.append(plain);
    const rect = {left:5,top:20,right:105,bottom:50,width:100,height:30};
    for (const node of [plain,row]) {
      Object.defineProperty(node,"getClientRects",{value:() => [rect]});
      Object.defineProperty(node,"getBoundingClientRect",{value:() => rect});
    }
    let scrollWidth = 80;
    Object.defineProperty(name,"scrollWidth",{get:() => scrollWidth});
    Object.defineProperty(name,"clientWidth",{value:80});
    const hover = (node: Element, type = "pointerover") => node.dispatchEvent(Object.assign(
      new document.defaultView!.Event(type,{bubbles:true}),{pointerType:"mouse",relatedTarget:null}));
    hover(plain);
    await vi.advanceTimersByTimeAsync(450);
    expect(tip.hidden).toBe(true);
    hover(name);
    await vi.advanceTimersByTimeAsync(450);
    expect(tip.hidden).toBe(true);
    hover(name,"pointerout");
    scrollWidth = 150;
    hover(name);
    await vi.advanceTimersByTimeAsync(450);
    expect(tip.hidden).toBe(false);
    expect(tip.textContent).toBe("file.ts");
  } finally { f.document.body.replaceChildren(); vi.useRealTimers(); }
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
    await vi.waitFor(() => expect(activePanel.querySelector(".change-file")?.getAttribute("data-tooltip")).toBe(sameProject ? "preview.ts" : "task.ts"));
    const count = activePanel.querySelector(".count-badge")!;
    expect(count.textContent).toBe(sameProject ? "1" : "2");
    const initialReads = reads.length;
    (activePanel as typeof f.files).refreshFiles();
    expect(reads).toHaveLength(initialReads + 1);
    expect(count.textContent).toBe(sameProject ? "1" : "2");
    reads.at(-1)!.finish(changes("refreshed.ts", 3));
    await vi.waitFor(() => expect(count.textContent).toBe("3"));
    expect(activePanel.querySelector(".change-file")?.getAttribute("data-tooltip")).toBe("refreshed.ts");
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

test("first-file location respects the URL filter and selects the flat result", async () => {
  const url='http://localhost/workspace/token?path=/project#workspace='+encodeURIComponent(JSON.stringify({v:1,trees:{files:{query:'src/target'}}}));
  const f=client(null,'src/target.ts',url,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='file'?{html:'reader'}:{entries:url.searchParams.has('query')?[{name:'target.ts',path:'src/target.ts',directory:false}]:[{name:'src',path:'src',directory:true}],total:1,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.document.querySelector('.search-path.tree-file[aria-current="true"]')).not.toBeNull()); expect((f.document.querySelector('.file-search input') as HTMLInputElement).value).toBe('src/target'); expect(f.document.querySelector('.search-path mark')!.textContent).toBe('src/target'); expect(f.history.length).toBe(1); expect(f.history.state!.route.view).toBe('content'); expect(decodeURIComponent(f.document.defaultView!.location.hash)).not.toContain('"expanded"'); f.document.body.replaceChildren();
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
  expect(f.document.querySelector('summary[data-tooltip="src"] .directory-git-status')!.textContent).toBe('2');expect(f.document.querySelector('summary[data-tooltip="src"]')!.getAttribute('aria-label')).toContain('2 个文件'); expect(f.document.querySelector('summary[data-tooltip="clean"] .directory-git-status')).toBeNull(); expect(f.document.querySelectorAll('.file-navigation summary svg')).toHaveLength(0);
  const folder=f.document.querySelector('summary[data-tooltip="src"]')!.parentElement!; folder.setAttribute('open',''); folder.dispatchEvent(new f.document.defaultView!.Event('toggle')); await vi.waitFor(()=>expect(f.document.querySelector('.tree-file[data-tooltip="src/main.ts"]')).not.toBeNull());
  for(const [file,type] of [['src/main.ts','typescript'],['src/new.py','python'],['README.md','readme'],['package.json','package'],['config.yaml','config'],['image.svg','image'],['sample.js','javascript'],['unknown.xyz','file']]) expect(f.document.querySelector('.tree-file[data-tooltip="'+file+'"] .file-icon')!.getAttribute('data-type')).toBe(type);
  expect(f.document.querySelector('.tree-file[data-tooltip="src/main.ts"] .change-status')!.textContent).toBe('M'); expect(f.document.querySelector('.tree-file[data-tooltip="src/new.py"] .change-status')!.textContent).toBe('U'); expect(f.document.querySelector('.tree-file[data-tooltip="README.md"] .change-status')).toBeNull();
  expect(f.document.querySelector('.tree-file[data-file-path="src/main.ts"] .tree-file-name')?.getAttribute('data-git-status')).toBe('M');
  expect(f.document.querySelector('.tree-file[data-file-path="src/new.py"] .tree-file-name')?.getAttribute('data-git-status')).toBe('U');
  expect(f.document.querySelector('.tree-file[data-file-path="README.md"] .tree-file-name')?.hasAttribute('data-git-status')).toBe(false);
  expect(f.document.querySelector('summary[data-tooltip="src"] .tree-directory-name')?.hasAttribute('data-git-status')).toBe(false);
  const search=f.document.querySelector('.file-search input') as HTMLInputElement; search.value='src/main'; search.dispatchEvent(new f.document.defaultView!.Event('input')); await vi.waitFor(()=>expect(f.document.querySelector('.search-path mark')!.textContent).toBe('src/main')); expect(f.document.querySelector('.tree-file .change-status')!.textContent).toBe('M');
  expect(f.document.querySelector('.search-path .tree-file-name')?.textContent).toBe('src/main.ts');
  expect(f.document.querySelector('.tree-file .tree-file-name')?.getAttribute('data-git-status')).toBe('M');
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click();
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  expect(search.value).toBe('src/main');
  f.document.querySelector<HTMLElement>('.project-search-browse')!.click();
  const changedFolder=f.document.querySelector('summary[data-tooltip="src"]')!.parentElement!;
  changedFolder.setAttribute('open',''); changedFolder.dispatchEvent(new f.document.defaultView!.Event('toggle'));
  await vi.waitFor(()=>expect(f.document.querySelector('.change-file[data-tooltip="src/main.ts"]')).not.toBeNull());
  expect(f.document.querySelector('.change-file[data-tooltip="src/main.ts"] .file-icon')!.getAttribute('data-type')).toBe('typescript');
  f.document.body.replaceChildren();
});

test.each(['files','changes'])("%s tree renders right-side line counts and preserves file stats in flat results", async mode => {
  const nodes = [{name:'src',path:'src',directory:true,changes:3,additions:9,deletions:4,lineStatsIncomplete:true},{name:'main.ts',path:'src/main.ts',directory:false,index:'M',worktree:'M',additions:2,deletions:1},{name:'new.py',path:'src/new.py',directory:false,index:'?',worktree:'?',untracked:true,additions:7,deletions:3},{name:'binary.bin',path:'src/binary.bin',directory:false,index:' ',worktree:'M'},{name:'clean.md',path:'clean.md',directory:false}];
  const f = client(null,'','http://localhost/workspace/token?path=/project&list='+mode,async url => ({ok:true,json:async()=>url.searchParams.get('api')==='file'||url.searchParams.get('api')==='diff'?{html:'content'}:{entries:[nodes[0],nodes[4]],preloaded:nodes,total:2,totalChanges:3,page:0,totalPages:1,repository:true}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  const summary = f.document.querySelector('summary[data-tooltip="src"]')!;
  expect(summary.querySelector('.tree-line-stats')!.textContent).toBe('+9−4'); expect(summary.getAttribute('aria-label')).toContain('目录累计增加 9 行，删除 4 行'); expect(summary.querySelector('.tree-line-stats')!.getAttribute('data-tooltip')).toContain('部分文件');
  expect(summary.querySelector('.tree-git-meta .directory-git-status')!.textContent).toBe('3');
  expect(summary.querySelector('.tree-git-meta')!.firstElementChild!.classList.contains('tree-line-stats')).toBe(true); expect(summary.querySelector('.tree-git-meta')!.lastElementChild!.classList.contains('directory-git-status')).toBe(true);
  const folder = summary.parentElement!; folder.setAttribute('open',''); folder.dispatchEvent(new f.document.defaultView!.Event('toggle'));
  await vi.waitFor(()=>expect(f.document.querySelector('[data-file-path="src/main.ts"]')).not.toBeNull());
  const file = f.document.querySelector('[data-file-path="src/main.ts"]')!;
  expect(file.querySelector('.tree-line-stats .line-additions')!.textContent).toBe('+2'); expect(file.querySelector('.tree-line-stats .line-deletions')!.textContent).toBe('−1'); expect(file.querySelector('.tree-git-meta .change-status')!.textContent).toBe('M'); expect(file.getAttribute('aria-label')).toContain('增加 2 行，删除 1 行');
  expect(file.querySelector('.tree-git-meta')!.firstElementChild!.classList.contains('tree-line-stats')).toBe(true); expect(file.querySelector('.tree-git-meta')!.lastElementChild!.classList.contains('change-status')).toBe(true);
  expect(f.document.querySelector('[data-file-path="src/binary.bin"] .tree-line-stats')!.textContent).toBe('—'); expect(f.document.querySelector('[data-file-path="clean.md"] .tree-line-stats')).toBeNull();
  const input = f.document.querySelector('.file-search input') as HTMLInputElement; input.value='src/main'; input.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelector('.search-path .tree-file-name')!.textContent).toBe('src/main.ts'));
  expect(f.document.querySelectorAll('[data-file-path]')).toHaveLength(1); expect(f.document.querySelector('[data-file-path] .tree-line-stats')!.textContent).toBe('+2−1');
  expect(f.document.querySelector('[data-file-path] .tree-git-meta')!.lastElementChild!.classList.contains('change-status')).toBe(true);
  f.document.body.replaceChildren();
});

test.each(['files','changes'])("%s search shows one file row with server file stats despite multiple matching parent paths", async mode => {
  const f=client(null,'','http://localhost/workspace/token?path=/project&list='+mode,async url=>({ok:true,json:async()=>url.searchParams.has('query')?{entries:[{name:'main.ts',path:'src/lib/main.ts',directory:false,index:' ',worktree:'M',additions:2,deletions:1}],directoryChanges:[{path:'src',changes:10,additions:120,deletions:20},{path:'src/lib',changes:5,additions:80,deletions:15}],truncated:false}:{entries:[],total:0,totalChanges:10,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); const input=f.document.querySelector('.file-search input') as HTMLInputElement; input.value='src/lib/main'; input.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelector('.search-path mark')?.textContent).toBe('src/lib/main')); expect(f.document.querySelectorAll('.search-path')).toHaveLength(1); expect(f.document.querySelector('[data-file-path] .tree-line-stats')!.textContent).toBe('+2−1'); f.document.body.replaceChildren();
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
  const f = client(null,"","http://localhost/workspace/token?path=/project&view=list"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  if (mode === 'changes') { (f.document.querySelector('[data-list=changes]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); }
  const button = f.document.querySelector(mode === 'files'?'.tree-file':'.change-file') as HTMLButtonElement;
  const containsNode = vi.fn((node: Node, partial?: boolean) => node === button && partial === true);
  const selection = {isCollapsed:false,containsNode} as unknown as Selection; f.document.defaultView!.getSelection = () => selection;
  const click = () => { const event = new f.document.defaultView!.Event('click',{bubbles:true,cancelable:true}); Object.assign(event,{button:0,detail:1}); button.dispatchEvent(event); };
  const calls = f.fetcher.mock.calls.length; click();
  expect(f.files.dataset.view).toBe('list');
  expect(f.fetcher.mock.calls).toHaveLength(calls);
  expect(containsNode.mock.results.some(result => result.value === true)).toBe(true);
  expect(f.document.defaultView!.getSelection() === selection).toBe(true);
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
])("$mode directory guides follow the current path before and after flat search with root=$root",async({mode,root,selected})=>{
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
  await vi.waitFor(()=>expect(f.document.querySelector('.search-path mark')?.textContent).toBe('src/lib/other.ts'));
  expect(f.document.querySelector('.file-navigation details')).toBeNull();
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
      const svg = f.document.querySelector(selector+'[data-tooltip="'+name+'"] .file-icon')!;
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

test.each([{mode:'files',preloaded:true},{mode:'files',preloaded:false},{mode:'changes',preloaded:true},{mode:'changes',preloaded:false}])("$mode path search renders a single relative path with preloaded=$preloaded", async ({mode,preloaded}) => {
  const directories=[{name:'src',path:'src',directory:true,changes:5},{name:'lib',path:'src/lib',directory:true,changes:3}],files=['src/lib/selected.ts','src/lib/another.ts','src/lib/new.ts','src/outside-one.ts','src/outside-two.ts'].map(path=>({name:path.split('/').pop(),path,directory:false,index:'M',worktree:'M'}));
  const f=client(null,'',undefined,async url=>({ok:true,json:async()=>({entries:url.searchParams.has('query')?[files[0]]:[directories[0]],...(preloaded?{preloaded:[...directories,...files]}:{}),directoryChanges:directories.map(({path,changes})=>({path,changes})),total:1,totalChanges:5,page:0,totalPages:1,repository:true})}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));if(mode==='changes'){(f.document.querySelector('[data-list=changes]') as HTMLElement).click();await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));}
  const search=f.document.querySelector('.file-search input') as HTMLInputElement;search.value='selected';search.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelector('.search-path .tree-file-name')?.textContent).toBe('src/lib/selected.ts'));
  expect(f.document.querySelector('.search-path mark')?.textContent).toBe('selected');
  expect(f.document.querySelectorAll(mode==='files'?'.tree-file':'.change-file')).toHaveLength(1);f.document.body.replaceChildren();
});

test.each([true,false])("ignored items stay readable but are excluded from search with preloaded=%s", async preloaded => {
  const nodes = [{name:'build',path:'build',directory:true,ignored:true},{name:'main.py',path:'build/main.py',directory:false,ignored:true},{name:'src',path:'src',directory:true},{name:'debug.log',path:'src/debug.log',directory:false,ignored:true}];
  const f = client(null,'',undefined,async url => ({ok:true,json:async()=>url.searchParams.get('api')==='file'?{html:'ignored file content'}:{entries:url.searchParams.has('query')?nodes.filter(item=>item.path.includes(url.searchParams.get('query')!)):url.searchParams.get('entry')==='build'?[nodes[1]]:nodes.filter(item=>item.directory),...(preloaded?{preloaded:nodes}:{}),ignoredPaths:['build','build/main.py','src/debug.log'],total:2,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('summary[data-tooltip=build]')!.classList.contains('is-git-ignored')).toBe(true); expect(f.document.querySelector('summary[data-tooltip=src]')!.classList.contains('is-git-ignored')).toBe(false);
  const build=f.document.querySelector('summary[data-tooltip=build]')!.parentElement!; build.setAttribute('open',''); build.dispatchEvent(new f.document.defaultView!.Event('toggle'));
  await vi.waitFor(()=>expect(f.document.querySelector('.tree-file[data-file-path="build/main.py"]')).not.toBeNull());
  const file=f.document.querySelector<HTMLButtonElement>('.tree-file[data-file-path="build/main.py"]')!; expect(file.classList.contains('is-git-ignored')).toBe(true); expect(file.disabled).toBe(false); expect(file.getAttribute('aria-label')).toContain('Git 已忽略'); expect(file.querySelector('.change-status')).toBeNull();
  file.click(); await vi.waitFor(()=>expect(f.document.querySelector('.content-body')!.textContent).toBe('ignored file content'));
  const search=f.document.querySelector('.file-search input') as HTMLInputElement; search.value='main.py'; search.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelector('.search-results-bar')?.textContent).toContain('没有匹配'));
  expect(f.document.querySelector('.search-path')).toBeNull();
  search.value='debug.log'; search.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelector('.search-results-bar')?.textContent).toContain('没有匹配'));
  expect(f.document.querySelector('.search-path')).toBeNull();
  f.document.body.replaceChildren();
});

test("Markdown highlight stays rendered, supports old text folds and switches to source Diff in one tab", async () => {
  const html = '<article class="markdown-body"><h1 data-source-start="1" data-source-end="1">Title</h1>'
    + '<p data-source-start="3" data-source-end="3">Changed <strong>text</strong></p>'
    + '<blockquote data-source-start="4" data-source-end="4"><p data-source-start="4" data-source-end="4">Quote</p></blockquote>'
    + '<ul data-source-start="5" data-source-end="6"><li data-source-start="5" data-source-end="5">Keep</li>'
    + '<li data-source-start="6" data-source-end="6">Added</li></ul></article>';
  const markdownChanges = [
    {old:3,line:3,added:2,removed:1,previous:"<img src=x>"},
    {old:5,line:6,added:1,removed:0,previous:""},
    {old:6,line:8,added:0,removed:1,previous:"Removed"},
  ];
  const f = client(null,"notes.md",undefined, async url => ({ok:true,json:async () => {
    const q = url.searchParams;
    if (q.get("api") === "file") return {html,canTogglePreview:true,change:{path:"notes.md"},markdownChanges:q.has("markdownDiff") ? markdownChanges : undefined};
    if (q.get("api") === "diff") return q.get("markdownDiff") === "1" ? {html,markdownChanges,canTogglePreview:true}
      : {html:'<pre class="code git-diff"><code>Source</code></pre>',canTogglePreview:true};
    return {entries:[],total:0,page:0,totalPages:1};
  }}));
  const button = (selector:string) => f.document.querySelector<HTMLButtonElement>(selector)!;
  try {
    await vi.waitFor(() => expect(f.document.querySelector(".markdown-body")).not.toBeNull());
    expect(f.document.querySelector(".markdown-diff")?.getAttribute("data-style")).toBe("file");
    expect(f.document.querySelectorAll("workspace-markdown-rail .comparison-fold")).toHaveLength(2);
    const removed = button('workspace-markdown-rail .comparison-fold[aria-controls="D6"]');
    const deletion = f.document.querySelector<HTMLDetailsElement>("#D6")!;
    removed.click();
    expect(deletion.open).toBe(true);
    const requests = f.fetcher.mock.calls.length;
    button(".diff-highlight").click();
    expect(f.document.querySelector(".markdown-diff")?.getAttribute("data-style")).toBe("diff");
    expect(f.document.querySelector("#D6")).toBe(deletion);
    expect(deletion.open).toBe(true);
    expect(f.fetcher.mock.calls).toHaveLength(requests);
    removed.click();
    expect(deletion.open).toBe(false);
    await vi.waitFor(() => expect(f.document.querySelector(".markdown-diff p[data-change=edit] strong")?.textContent).toBe("text"));
    expect(f.document.querySelectorAll(".markdown-diff li[data-change=insert]")).toHaveLength(1);
    expect(f.document.querySelector(".markdown-diff img, .markdown-diff ul[data-change]")).toBeNull();
    const old = f.document.querySelector<HTMLDetailsElement>(".markdown-removal")!;
    expect(old.querySelector("pre")?.textContent).toBe("<img src=x>");
    expect(f.document.querySelectorAll(".markdown-removal")).toHaveLength(2);
    expect(f.document.querySelector(".markdown-removal summary:not([hidden])")).toBeNull();
    const rail = f.document.querySelector("article.markdown-diff > workspace-markdown-rail")!;
    expect(rail.querySelectorAll("span[data-color=edit]")).toHaveLength(2);
    expect(rail.querySelectorAll("span[data-color=insert]")).toHaveLength(1);
    expect(rail.querySelectorAll("span[data-color=remove]")).toHaveLength(2);
    const added = f.document.querySelector(".markdown-diff li[data-change=insert]")!;
    const stripe = rail.querySelector<HTMLElement>("span[data-color=insert]")!;
    rail.getBoundingClientRect = () => ({top:-40} as DOMRect);
    f.document.querySelector(".markdown-diff > p")!.getBoundingClientRect = () => ({top:-24,bottom:-2} as DOMRect);
    f.document.querySelector(".markdown-diff blockquote p")!.getBoundingClientRect = () => ({left:35,top:2,bottom:24} as DOMRect);
    added.getBoundingClientRect = () => ({left:60,top:30,bottom:52} as DOMRect);
    const observer = f.resizeObservers.find(o => o.target === rail.parentElement)!;
    observer.fire();
    expect(stripe.style.top).toBe("70px");
    expect(stripe.style.height).toBe("22px");
    added.getBoundingClientRect = () => ({left:60,top:48,bottom:92} as DOMRect);
    observer.fire();
    expect(stripe.style.top).toBe("88px");
    expect(stripe.style.height).toBe("44px");
    const previous = button('workspace-markdown-rail button[aria-controls="D3"]');
    expect(previous.getAttribute("aria-label")).toContain("原第 3 行");
    expect(previous.style.top).toBe("16px");
    expect(previous.style.height).toBe("48px");
    previous.click(); expect(old.open).toBe(true);
    previous.click(); expect(old.open).toBe(false);
    expect(f.location.searchParams.get("source")).toBe("0");
    button(".diff-fold").click(); expect(old.open).toBe(true);
    button(".diff-fold").click(); expect(old.open).toBe(false);
    button(".toggle-file-preview").click();
    await vi.waitFor(() => expect(f.document.querySelector(".git-diff")?.textContent).toBe("Source"));
    button(".toggle-file-preview").click();
    await vi.waitFor(() => expect(f.document.querySelector(".markdown-removal")).toBe(old));
    previous.click();
    button(".diff-highlight").click();
    expect(rail.parentElement?.getAttribute("data-style")).toBe("file");
    expect(f.document.querySelector(".markdown-removal")).toBe(old);
    expect(old.open).toBe(true);
    expect(deletion.open).toBe(false);
    expect(button(".diff-fold").hidden).toBe(false);
    previous.click(); expect(old.open).toBe(false);
    expect(f.document.querySelector(".markdown-body h1")?.textContent).toBe("Title");
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
});

test("toggles commit Markdown in one tab and restores the cached diff without reading the working tree", async () => {
  const commit = "a".repeat(40);
  const f = client(null,"",`http://localhost/workspace/token?path=/project&entry=build/README.md&kind=diff&commit=${commit}`,async url => ({ok:true,json:async () => {
    const params = url.searchParams;
    if (params.get("api") !== "diff") return {entries:[],total:0,page:0,totalPages:1};
    return {canTogglePreview:true,canViewFile:false,html:params.get("diffStyle") === "file" && !params.has("source")
      ? '<article class="markdown-body"><h1>Snapshot</h1></article>'
      : '<pre class="code git-diff"><code><span class="line" id="L1"><span class="diff-text"># Snapshot</span></span></code></pre>'};
  }}));
  try {
    const toggle = () => f.document.querySelector<HTMLButtonElement>(".toggle-file-preview")!;
    await vi.waitFor(() => expect(toggle()?.getAttribute("aria-label")).toBe("切换到预览模式"));
    const original = f.document.querySelector(".git-diff");
    toggle().click();
    await vi.waitFor(() => expect(f.document.querySelector(".markdown-body h1")?.textContent).toBe("Snapshot"));
    expect(f.location.searchParams.get("commit")).toBe(commit);
    expect(toggle().getAttribute("aria-label")).toBe("查看原文件");
    toggle().click();
    await vi.waitFor(() => expect(f.document.querySelector(".git-diff")).toBe(original));
    expect(f.location.searchParams.get("kind")).toBe("diff");
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
    f.history.back();
    expect(f.document.querySelector(".markdown-body h1")?.textContent).toBe("Snapshot");
    f.history.forward();
    expect(f.document.querySelector(".git-diff")).toBe(original);
    const requests = f.fetcher.mock.calls.map(([url]) => url.searchParams).filter(p => ["file","diff"].includes(p.get("api")!));
    expect(requests.map(p => [p.get("api"),p.get("commit"),p.get("diffStyle")])).toEqual([["diff",commit,"diff"],["diff",commit,"file"]]);
  } finally { f.document.body.replaceChildren(); }
});

test("toggles Markdown views in the same tab, restoring each view and the active URL", async () => {
  const response = async (url: URL) => ({ok:true,json:async () => {
    if (url.searchParams.get("api") !== "file") return {entries:[],total:0,page:0,totalPages:1};
    return {canTogglePreview:true,html:url.searchParams.has("source")
      ? '<pre class="code"><span class="line" id="L1"># Heading</span></pre>'
      : '<article class="markdown-body"><h1>Heading</h1></article>'};
  }});
  const f = client(null,"README.md",undefined,response);
  let sourceHref: string;
  try {
    const file = f.document.querySelector<HTMLElement>(".file-tab")!;
    const reader = f.document.querySelector<HTMLElement>(".content-body")!;
    const toggle = () => f.document.querySelector<HTMLButtonElement>(".toggle-file-preview")!;
    const requests = () => f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "file");
    await vi.waitFor(() => expect(toggle()?.getAttribute("aria-label")).toBe("查看原文件"));
    const rendered = reader.firstElementChild;
    reader.scrollTop = 220;
    toggle().click();
    await vi.waitFor(() => expect(toggle()?.getAttribute("aria-label")).toBe("切换到预览模式"));
    expect(reader.querySelector(".code #L1")?.textContent).toBe("# Heading");
    expect(f.document.querySelector(".file-tab")).toBe(file);
    expect(f.document.querySelector('[aria-label="下载"]')).toBeNull();
    expect(requests().map(([url])=>url.searchParams.get("source"))).toEqual([null,"1"]);
    expect(f.location.searchParams.get("source")).toBe("1");
    sourceHref = f.location.href;
    const original = reader.firstElementChild;
    reader.scrollTop = 500;
    f.history.back();
    expect(reader.firstElementChild).toBe(rendered);
    expect(reader.scrollTop).toBe(220);
    f.history.forward();
    expect(reader.firstElementChild).toBe(original);
    expect(reader.scrollTop).toBe(500);
    toggle().click();
    expect(reader.firstElementChild).toBe(rendered);
    expect(f.location.searchParams.has("source")).toBe(false);
    expect(requests()).toHaveLength(2);
  } finally { f.document.body.replaceChildren(); }

  const restored = client(null,"",sourceHref,response);
  try {
    await vi.waitFor(() => expect(restored.document.querySelector(".toggle-file-preview")?.getAttribute("aria-label")).toBe("切换到预览模式"));
    expect(restored.document.querySelector(".content-body .code #L1")?.textContent).toBe("# Heading");
  } finally { restored.document.body.replaceChildren(); }
});

test.each([false,true])("only the hovered change block reveals its fold control in code and gutter (paged %s)", async paged => {
  const patch = "diff --git a/file.ts b/file.ts\n@@ -1,6 +1,5 @@\n first\n-old\n-older\n+new\n+newer\n middle\n-removed\n last\n";
  const html = renderGitFileDiff(patch,"first\nnew\nnewer\nmiddle\nlast\n");
  const href = "http://localhost/workspace/token?path=/project&entry=file.ts&kind=diff&pane=files";
  const preview = {html,canViewFile:true,...(paged ? {
    sourceRange:{start:1,end:8,contextStart:1,contextEnd:8,total:8},
    diffWindow:{revision:"v1",blocks:[[2,2,2,2,2,2],[5,1,5,0,7,1]],center:2},
  } : {})};
  const f = client(null,"",href,async url => ({ok:true,json:async () =>
    url.searchParams.get("api") === "diff" ? preview : {entries:[],total:0,totalPages:1}}));
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelectorAll(".comparison-fold")).toHaveLength(2));
    const hover = (selector:string, type = "pointerover") => {
      document.querySelector(selector)!.dispatchEvent(new window.Event(type,{bubbles:true}));
      return [...document.querySelectorAll(".comparison-fold")].map(button => button.classList.contains("block-hover"));
    };
    expect(hover("#D3 .diff-text")).toEqual([true,false]);
    expect(hover("#L3 .diff-text")).toEqual([true,false]);
    expect(hover(".workspace-code-gutter .line:nth-child(7) .diff-number")).toEqual([false,true]);
    expect(hover("#L4")).toEqual([false,false]);
    expect(hover("#D5")).toEqual([false,true]);
    expect(hover(".workspace-comparison","pointerleave")).toEqual([false,false]);
    const calls = f.fetcher.mock.calls.length;
    const highlight = document.querySelector<HTMLButtonElement>(".diff-highlight")!;
    highlight.click();
    expect(document.querySelector(".workspace-comparison")?.getAttribute("data-style")).toBe("file");
    expect(document.querySelectorAll('.comparison-fold[aria-expanded="true"]')).toHaveLength(2);
    highlight.click();
    expect(f.fetcher.mock.calls).toHaveLength(calls);
  } finally { f.document.body.replaceChildren(); }
});

test("openers choose initial folds and toggling highlights keeps every deletion in its current state", async () => {
  const patch = "diff --git a/file.ts b/file.ts\n@@ -1,5 +1,4 @@\n first\n-old\n+new\n middle\n-removed\n last\n";
  const html = renderGitFileDiff(patch,"first\nnew\nmiddle\nlast\n");
  const href = "http://localhost/workspace/token?path=/project&entry=file.ts&kind=diff&pane=files";
  const f = client(null,"",href,async url => ({ok:true,json:async () =>
    ["file","diff"].includes(url.searchParams.get("api") || "") ? {html,canViewFile:true} : {entries:[],total:0,totalPages:1}}));
  const get = (selector:string) => f.document.querySelector<HTMLElement>(selector)!;
  const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
  const check = (open:boolean[]) => {
    expect([...f.document.querySelectorAll<HTMLElement>(".comparison-fold")].map(node => node.getAttribute("aria-expanded"))).toEqual(open.map(String));
    for (const selector of [".workspace-code-gutter .diff-deletion","#D2,#D4"]) {
      expect([...f.document.querySelectorAll<HTMLElement>(selector)].map(row => !row.hidden)).toEqual(open);
    }
    expect(get(".diff-fold").getAttribute("aria-label")).toBe(open.some(Boolean) ? "折叠全部删除行" : "展开全部删除行");
  };
  try {
    await vi.waitFor(() => expect(get("#D2")).not.toBeNull());
    const first = get("#D2");
    check([true,true]);
    files.openFile("file.ts","file");
    check([false,false]);
    get(".diff-highlight").click();
    check([false,false]);
    get(".comparison-fold").click();
    check([true,false]);
    get(".diff-highlight").click();
    check([true,false]);
    files.openFile("file.ts","diff");
    check([true,true]);
    get(".diff-fold").click();
    check([false,false]);
    get(".diff-highlight").click();
    get(".diff-fold").click();
    check([true,true]);
    get(".diff-highlight").click();
    get(".diff-highlight").click();
    check([true,true]);
    expect(get("#D2")).toBe(first);
  } finally { f.document.body.replaceChildren(); }
});

test("one Diff highlight toggle shares rows, folds and scope without a version or scope dropdown", async () => {
  const change = {path:"renamed.ts",originalPath:"old.ts",index:"R",worktree:" ",untracked:false,conflict:false};
  const patch = "diff --git a/old.ts b/renamed.ts\n@@ -1,5 +1,4 @@\n first\n-old\n+new\n middle\n-removed\n last\n";
  const html = renderGitFileDiff(patch,"first\nnew\nmiddle\nlast\n");
  const f = client(null,"renamed.ts",undefined,async url => ({ok:true,json:async () =>
    ["file","diff"].includes(url.searchParams.get("api") || "") ? {html,canViewFile:true,change}
    : {entries:[],total:0,page:0,totalPages:1,totalChanges:0}}));
  const get = (selector:string) => f.document.querySelector<HTMLElement>(selector)!;
  const toggle = () => get(".diff-highlight").click();
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    Object.defineProperty(get(".content-body"),"scrollHeight",{value:600});
    const layout = get(".workspace-comparison"), reader = get(".content-body #L2");
    expect(layout.dataset.style).toBe("file");
    expect(get(".diff-highlight").getAttribute("aria-pressed")).toBe("false");
    expect(get(".diff-highlight").dataset.tooltip).toBe("高亮 Diff");
    expect(get(".diff-highlight").nextElementSibling).toBe(get(".diff-fold"));
    expect(get(".diff-highlight").parentElement?.nextElementSibling?.firstElementChild).toBe(get(".diff-previous"));
    expect(get(".diff-previous").nextElementSibling).toBe(get(".diff-next"));
    expect(get(".diff-highlight svg")).not.toBeNull();
    expect(get(".diff-highlight svg").innerHTML).not.toBe(get("[data-list=changes] svg").innerHTML);
    expect(get(".preview-switch,.workspace-view-actions select")).toBeNull();
    expect(reader.dataset.change).toBe("edit");
    expect(get("#D2").hidden).toBe(true);
    expect(get(".diff-marker")).toBeNull();
    expect(get(".diff-baseline-toggle")).toBeNull();
    expect(get(".diff-next").hidden).toBe(false);
    expect(f.fetcher.mock.calls.some(([url])=>url.searchParams.has("compare"))).toBe(true);
    const calls = f.fetcher.mock.calls.length;
    get(".comparison-fold").click();
    expect(get("#D2").hidden).toBe(false);
    const deleted = get(".workspace-code-gutter .diff-deletion");
    expect(deleted.hidden).toBe(false);
    expect(deleted.dataset.change).toBe("remove");
    expect(deleted.firstElementChild?.textContent).toBe("2");
    toggle();
    expect(get(".diff-highlight").getAttribute("aria-pressed")).toBe("true");
    expect(layout.dataset.style).toBe("diff");
    expect(get("#L2")).toBe(reader);
    expect(get("#D2").hidden).toBe(false);
    get(".diff-fold").click();
    expect(get("#D2").hidden).toBe(true);
    get(".diff-next").click();
    get(".diff-next").click();
    expect(f.history.state?.route.tab).toMatchObject({hash:"#D4"});
    expect(get("#D4").hidden).toBe(true);
    expect(get(".comparison-mark.workspace-anchor")).not.toBeNull();
    expect(f.fetcher.mock.calls).toHaveLength(calls);
    const files = f.files as typeof f.files & {openFile(path:string,kind:string,original:string,hash:string):void};
    files.openFile("renamed.ts","diff","old.ts","#D4");
    expect(get("#D4").hidden).toBe(false);
    expect(get("#D2").hidden).toBe(true);
    expect(get("#D4").classList.contains("workspace-anchor")).toBe(true);
    toggle();
    expect(get("#D4").hidden).toBe(false);
    toggle();
    expect(get("#D4").hidden).toBe(false);
    chooseDiffScope(f.document,"staged");
    await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
    expect(get("#D4").hidden).toBe(false);
    expect(f.fetcher.mock.calls.at(-1)![0].searchParams.get("original")).toBe("old.ts");
    toggle();
    expect(f.history.state!.route.tab).toMatchObject({kind:"file",mode:"staged"});
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
    expect(get(".toggle-terminal-panel").nextElementSibling).toBe(get(".toggle-file-expansion"));
    expect(get(".toggle-file-expansion").nextElementSibling).toBe(get(".toggle-explorer"));
  } finally { f.document.body.replaceChildren(); }
});

test("restores legacy file and Diff tabs as one pinned tab showing updated code", async () => {
  const file = {id:"0000000000000001",path:"file.ts",pinned:true};
  const diff = {id:"0000000000000002",path:"file.ts",kind:"diff",mode:"staged",before:true};
  const url = new URL("http://localhost/workspace/token?path=/project&entry=file.ts&kind=diff&mode=staged&version=before&tab="+diff.id);
  url.hash = "workspace="+encodeURIComponent(JSON.stringify({v:1,tabs:[file,diff],recentTabs:[file.id,diff.id]}));
  const html = renderGitFileDiff("diff --git a/file.ts b/file.ts\n@@ -1 +1 @@\n-old\n+new\n","new\n");
  const f = client(null,"",url.href,async input => ({ok:true,json:async () =>
    input.searchParams.get("api") === "diff" ? {html} : {entries:[],total:0,page:0,totalPages:1}}));
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(f.files.querySelectorAll(".file-tab")).toHaveLength(1);
    expect(f.files.querySelector<HTMLElement>(".file-tab")?.dataset.key).toBe(diff.id);
    expect(f.files.querySelector<HTMLElement>(".file-tab .tab-name")?.hidden).toBe(true);
    expect(f.files.querySelector<HTMLElement>("#L1")?.hidden).toBe(false);
    expect(f.files.querySelector<HTMLElement>("#D1")?.hidden).toBe(false);
    expect(f.files.querySelector<HTMLElement>(".diff-highlight")?.dataset.tooltipDetail).toContain("已暂存");
  } finally { f.document.body.replaceChildren(); }
});

test("clean files have no Diff shortcut and Git errors remain visible without replacing their content", async () => {
  const f=client(null,'file.ts',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='file'?{html:'readable file',gitError:'Git 服务不可用'}:{entries:[{name:'file.ts',path:'file.ts',directory:false}],total:1,page:0,totalPages:1,totalChanges:0,gitError:'Git 服务不可用'}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); expect(f.document.querySelector('.file-changes')).toBeNull(); expect(f.document.querySelector('.content-body')!.textContent).toBe('readable file'); expect(f.document.querySelector('.workspace-preview-notice')!.textContent).toContain('Git 服务不可用'); expect(f.document.querySelector('.file-navigation .error')!.textContent).toContain('Git 服务不可用'); f.document.body.replaceChildren();
});

test("opening existing file and Diff tabs normalizes Windows path case and brings their complete tab into view", async () => {
  const f=client(null,'',undefined,undefined,'C:/project'); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0)); const files=f.files as typeof f.files & {openFile(path:string,kind:string):void};
  for(const [path,kind] of [['src/file.ts','file'],['src/file.ts','diff'],['other.ts','file'],['last.ts','file']]){files.openFile(path,kind);await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));}
  const bar=f.document.querySelector('.file-tabs') as HTMLElement; let left=200; Object.defineProperties(bar,{clientWidth:{get:()=>200},clientHeight:{get:()=>40},scrollWidth:{get:()=>400},scrollLeft:{get:()=>left,set:(value:number)=>{left=Math.max(0,Math.min(200,value));}}}); bar.getBoundingClientRect=()=>({left:0,right:200} as DOMRect);
  for(const [index,row] of [...bar.querySelectorAll<HTMLElement>('.file-tab')].entries())row.getBoundingClientRect=()=>({left:index*100-left,right:(index+1)*100-left} as DOMRect);
  const order=[...bar.querySelectorAll<HTMLElement>('.file-tab')].map(row=>row.dataset.key), calls=f.fetcher.mock.calls.length;
  files.openFile('SRC/FILE.TS','file'); expect(left).toBe(0); expect(f.history.state!.route.tab?.path).toBe('src/file.ts'); files.openFile('SRC/FILE.TS','diff'); expect(f.history.state!.route.tab?.kind).toBe('diff'); expect([...bar.querySelectorAll<HTMLElement>('.file-tab')].map(row=>row.dataset.key)).toEqual(order); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("browses each address segment and restores the current file until a new file is chosen", async () => {
  const original = "src/local-files/original.ts", next = "src/shared/deep/replacement.ts";
  const directories: Record<string, { path: string; directory: boolean }[]> = {
    "": [{path:"src",directory:true},{path:"README.md",directory:false}],
    src: [{path:"src/local-files",directory:true},{path:"src/shared",directory:true},{path:"src/index.ts",directory:false}],
    "src/local-files": [{path:original,directory:false}],
    "src/shared": [{path:"src/shared/deep",directory:true}],
    "src/shared/deep": [{path:next,directory:false}],
  };
  const f = client(null,original,undefined,async url => ({ok:true,json:async () => {
    const entry = url.searchParams.get("entry") || "", page = Number(url.searchParams.get("page"));
    if (url.searchParams.get("api") === "file") return {html:`<pre id="L23">${entry}</pre>`};
    if (url.searchParams.get("api") === "address") return {exact:entry,entries:[]};
    const entries = (directories[entry] || []).map(item => ({...item,name:item.path.split("/").at(-1)}));
    if (entry === "src/shared/deep" && page === 0) return {entries:[],page,totalPages:2};
    return {entries,page,totalPages:entry === "src/shared/deep" ? 2 : 1,total:entries.length,totalChanges:0};
  }}));
  try {
    const {document} = f, window = document.defaultView!;
    const crumbs = () => document.querySelector<HTMLElement>(".address-breadcrumbs")!;
    const input = () => document.querySelector<HTMLInputElement>(".workspace-address input")!;
    const options = () => [...document.querySelectorAll<HTMLButtonElement>(".address-options:not([hidden]) .address-option")];
    const click = async (label: string) => {
      await vi.waitFor(() => expect(options().find(option => option.textContent === label)).toBeDefined());
      options().find(option => option.textContent === label)!.click();
    };
    const openSegment = (index: number) => crumbs().querySelectorAll<HTMLButtonElement>("button")[index]!.click();
    const dismiss = () => crumbs().dispatchEvent(new window.Event("focusout",{bubbles:true}));
    await vi.waitFor(() => expect(document.querySelector(".content-body pre")?.textContent).toBe(original));
    const historyLength = f.history.length;
    expect(input().hidden).toBe(true);
    openSegment(0);
    await vi.waitFor(() => expect(options().map(option => option.textContent)).toEqual(["src","README.md"]));
    const previous = options();
    openSegment(1);
    expect(options()[0] === previous[0]).toBe(true);
    expect(crumbs().getAttribute("aria-expanded")).toBe("true");
    previous[1]!.click();
    await vi.waitFor(() => expect(options().map(option => option.textContent)).toEqual(["local-files","shared","index.ts"]));
    await click("shared");
    expect(crumbs().textContent).toBe("src/shared/");
    expect(f.history.state?.route.tab?.path).toBe(original);
    dismiss();
    expect(crumbs().textContent).toBe(original);
    expect(options()).toHaveLength(0);
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(options()).toHaveLength(0);
    expect(f.history.length).toBe(historyLength);

    openSegment(1);
    await click("shared");
    await click("deep");
    expect(crumbs().textContent).toBe("src/shared/deep/");
    await click("加载更多");
    await click("replacement.ts");
    await vi.waitFor(() => expect(document.querySelector(".content-body pre")?.textContent).toBe(next));
    expect(crumbs().textContent).toBe(next);
    expect(f.history.length).toBe(historyLength+1);
    expect(f.history.state?.route.tab?.path).toBe(next);

    const selection = window.getSelection;
    const range = {commonAncestorContainer:crumbs(),toString:() => next};
    window.getSelection = () => ({rangeCount:1,isCollapsed:false,getRangeAt:() => range}) as unknown as Selection;
    const setData = vi.fn();
    const copy = Object.assign(new window.Event("copy",{bubbles:true,cancelable:true}),{clipboardData:{setData}});
    crumbs().querySelector("button")!.dispatchEvent(copy);
    expect(copy.defaultPrevented).toBe(true);
    expect(setData).toHaveBeenCalledWith("text/plain",next);
    crumbs().click();
    expect(input().hidden).toBe(true);
    window.getSelection = selection;

    input().select = vi.fn();
    crumbs().click();
    expect(input().hidden).toBe(false);
    expect(input().value).toBe(next);
    input().dispatchEvent(new window.Event("focusout",{bubbles:true}));
    expect(input().hidden).toBe(true);

    crumbs().dispatchEvent(new window.Event("dblclick",{bubbles:true}));
    expect(crumbs().hidden).toBe(true);
    expect(input().hidden).toBe(false);
    input().value = "src/uncommitted.ts";
    input().dispatchEvent(new window.Event("input"));
    input().dispatchEvent(new window.Event("focusout",{bubbles:true}));
    expect(crumbs().textContent).toBe(next);
    expect(input().value).toBe(next);
    expect(input().hidden).toBe(true);
  } finally { f.document.body.replaceChildren(); }
});

test("address suggestions narrow in place and only refetch incomplete matches", async () => {
  const nodes = ["src/a.ts", "src/b.ts"].map(path => ({ path, directory: false }));
  const queries: string[] = [];
  const f = client(null, "", undefined, async url => ({ ok: true, json: async () => {
    if (url.searchParams.get("api") !== "address") return { entries: [], total: 0, totalChanges: 0, page: 0, totalPages: 1 };
    const query = url.searchParams.get("query")!;
    queries.push(query);
    return { entries: nodes.filter(node => node.path.includes(query)), truncated: query === "src" };
  } }));
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const input = f.document.querySelector<HTMLInputElement>(".workspace-address input")!;
    const type = (value: string) => { input.value = value; input.dispatchEvent(new f.document.defaultView!.Event("input")); };
    const rows = () => f.document.querySelectorAll(".workspace-address .address-option");
    type("src");
    expect(f.document.querySelector(".address-options-status")).toBeNull();
    await vi.waitFor(() => expect(rows()).toHaveLength(2));
    const retained = rows()[1];
    type("src/b");
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toBe(retained);
    expect(input.getAttribute("aria-busy")).toBe("true");
    expect(f.document.querySelector(".address-options-status")).toBeNull();
    await vi.waitFor(() => expect(input.hasAttribute("aria-busy")).toBe(false));
    type("src/b.ts");
    expect(input.hasAttribute("aria-busy")).toBe(false);
    expect(rows()[0]).toBe(retained);
    expect(queries).toEqual(["src", "src/b"]);
  } finally { f.document.body.replaceChildren(); }
});

test.each([[true,'src/'],[true,'src'+String.fromCharCode(92)],[false,'src/'],[false,'src'+String.fromCharCode(92)]])("address suggestions match complete paths and selecting a candidate opens the current tab with cached=%s query=%s", async (cached,query) => {
  const nodes=[{name:'main.ts',path:'src/lib/main.ts',directory:false},{name:'main.ts',path:'docs/main.ts',directory:false},{name:'other.ts',path:'src2/other.ts',directory:false}];
  const f=client(null,'',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='address'?{entries:nodes.filter(item=>item.path.includes(url.searchParams.get('query') || 'no-query')),truncated:false}:url.searchParams.get('api')==='file'?{html:'opened:'+url.searchParams.get('entry')}:{entries:[],...(cached?{preloaded:nodes}:{}),total:0,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));const key=(f.document.querySelector('.file-tab.is-active') as HTMLElement).dataset.key;
  const input=f.document.querySelector('.workspace-address input') as HTMLInputElement;input.value=query as string;input.dispatchEvent(new f.document.defaultView!.Event('input'));
  await vi.waitFor(()=>expect(f.document.querySelectorAll('.address-option')).toHaveLength(1));expect(f.document.querySelector('.address-option')!.textContent).toBe('src/lib/main.ts');expect(input.getAttribute('aria-expanded')).toBe('true');
  (f.document.querySelector('.address-option') as HTMLElement).click();await vi.waitFor(()=>expect(f.history.state!.route.tab).toMatchObject({kind:'file',path:'src/lib/main.ts'}));
  await vi.waitFor(()=>expect(f.document.querySelector('.content-body')!.textContent).toBe('opened:src/lib/main.ts'));expect((f.document.querySelector('.file-tab.is-active') as HTMLElement).dataset.key).toBe(key);expect(f.document.querySelectorAll('.file-tab')).toHaveLength(1);
  expect(f.fetcher.mock.calls.filter(([url])=>url.searchParams.get('api')==='address')).toHaveLength(cached?0:1);f.document.body.replaceChildren();
});

test.each([['config.custom','config.custom'],['src/main.ts','src/main.ts'],['src'+String.fromCharCode(92)+'main.ts','src/main.ts'],['src/lib'+String.fromCharCode(92)+'main.ts','src/lib/main.ts'],['missing.ts',undefined],['src',undefined]])("direct address %s opens only an exact full-path match or otherwise a web page", async (value, exact) => {
  const f=client(null,'',undefined,async url=>({ok:true,json:async()=>url.searchParams.get('api')==='address'?{exact,entries:[],truncated:false}:url.searchParams.get('api')==='file'?{html:'reader'}:{entries:[],total:0,totalChanges:0,page:0,totalPages:1}}));
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));(f.document.querySelector('[data-launch=file]') as HTMLElement).click();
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

test("the default launchpad opens project paths without starting terminal requests", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const calls = f.fetcher.mock.calls.length;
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

test("submitting an external file path uses the current top-level tab and restores its scoped preview", async () => {
  const appBase = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const directory = { id: "b".repeat(32), name: "External", path: "/external" };
  const outside = "/external/src/file.txt", other = "/external/src/other.txt";
  const response = async (url: URL, init?: RequestInit) => ({ ok: true, json: async () => {
    if (url.pathname === appBase + "/session") return { csrf: "test-grant" };
    if (url.pathname === appBase + "/tasks") return { groups: [] };
    if (url.pathname === appBase + "/directory") {
      if (init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual({ address: outside });
        return { ...directory, entry: "src/file.txt" };
      }
      expect(url.searchParams.get("local")).toBe(directory.id);
      const entry = url.searchParams.get("entry");
      if (url.searchParams.get("info") === "1") return directory;
      if (url.searchParams.get("api") === "file") return { html: `<pre>${entry}</pre>` };
      if (url.searchParams.get("api") === "address") return { exact: entry };
    }
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  } });
  const f = client(null, "", workspace, response, "/project", undefined, appBase);
  let href: string;
  try {
    f.document.querySelector<HTMLElement>(".new-tab")!.click();
    const launch = f.document.querySelector<HTMLElement>(".file-tab.is-active")!.dataset.key;
    f.document.querySelector<HTMLInputElement>(".workspace-address input")!.value = outside;
    submitAddress(f.document);
    await vi.waitFor(() => expect(f.document.querySelector(".content-body")?.textContent).toBe("src/file.txt"));
    expect(f.history.state?.route.tab).toMatchObject({ id: launch, kind: "file", path: "src/file.txt", source: "local-" + directory.id });
    f.document.querySelector<HTMLInputElement>(".workspace-address input")!.value = other;
    submitAddress(f.document);
    await vi.waitFor(() => expect(f.document.querySelector(".content-body")?.textContent).toBe("src/other.txt"));
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
    expect(f.document.querySelector("iframe")).toBeNull();
    href = f.document.defaultView!.location.href;
    expect(href).not.toContain("external");
  } finally { f.document.body.replaceChildren(); }
  const restored = client(null, "", href, response, "/project", undefined, appBase);
  try {
    await vi.waitFor(() => expect(restored.document.querySelector(".content-body")?.textContent).toBe("src/other.txt"));
    expect(restored.document.querySelector(".file-tab.is-active")?.textContent).toContain("other.txt");
  } finally { restored.document.body.replaceChildren(); }
});

test.each([
  ["~/.agent-bot/data/device.json", "/project"],
  [String.raw`~\.agent-bot\data\device.json`, "D:/project"],
  [String.raw`C:\Users\Mock User\.agent-bot\data\device.json`, "D:/project"],
  ["/home/mock user/.agent-bot/data/device.json", "/project"],
])("opens the typed host address %s as a file, not a project suggestion or website", async (address,root) => {
  const base = "/workspace", directory = {id:"f".repeat(32),name:"data",path:root.startsWith("D:") ? "C:/Users/Mock User/.agent-bot/data" : "/home/mock user/.agent-bot/data"};
  const f = client(null,"","http://localhost/workspace/token?path="+encodeURIComponent(root),async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/directory" && init?.method === "POST") {
      expect(JSON.parse(String(init.body))).toEqual({address});
      return {...directory,entry:"device.json"};
    }
    if (url.searchParams.get("api") === "file" && url.searchParams.get("local") === directory.id) return {html:"<pre>fixture preview</pre>"};
    return {entries:[],total:0,page:0,totalPages:1};
  }}),root,undefined,base);
  try {
    f.document.querySelector<HTMLElement>(".new-tab")!.click();
    const input = f.document.querySelector<HTMLInputElement>(".workspace-address input")!;
    input.value = address; input.dispatchEvent(new f.document.defaultView!.Event("input"));
    submitAddress(f.document);
    await vi.waitFor(() => expect(f.document.querySelector(".content-body")?.textContent).toBe("fixture preview"));
    expect(f.history.state?.route.tab).toMatchObject({kind:"file",path:"device.json",source:"local-"+directory.id});
    expect(f.fetcher.mock.calls.some(([url]) => ["address","web-title"].includes(url.searchParams.get("api") ?? ""))).toBe(false);
    expect(f.document.querySelector("iframe")).toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test("a home address on a project-only share does not turn into a web URL", async () => {
  const f = client();
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const input = f.document.querySelector<HTMLInputElement>(".workspace-address input")!;
    const calls = f.fetcher.mock.calls.length;
    input.value = "~/example.json"; submitAddress(f.document);
    expect(f.document.querySelector(".workspace-address-error")?.textContent).toContain("工作台");
    expect(f.fetcher.mock.calls).toHaveLength(calls);
    expect(f.document.querySelector("iframe")).toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test("opens an external Markdown file link at its line through the logged-in local directory", async () => {
  const directory = { id: "d".repeat(32), name: "notes", path: "/notes", entry: "report.txt" };
  const f = client(null, "doc.md", undefined, async (url, init) => ({ ok: true, json: async () => {
    if (url.pathname === "/workspace-app/session") return { csrf: "test-grant" };
    if (url.pathname === "/workspace-app/tasks") return { groups: [] };
    if (url.pathname === "/workspace-app/directory" && init?.method === "POST") {
      expect(JSON.parse(String(init.body))).toEqual({ address: "/notes/report.txt" });
      return directory;
    }
    if (url.searchParams.get("api") === "file") {
      if (url.searchParams.get("entry") === "doc.md") {
        return { html: '<article class="markdown-body"><a data-workspace-entry="/notes/report.txt" href="#L2">Report</a></article>' };
      }
      expect(url.searchParams.get("local")).toBe(directory.id);
      return { html: '<pre class="code"><code><span class="line" id="L2">second</span></code></pre>' };
    }
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  } }), "/project", undefined, "/workspace-app");
  try {
    const link = await vi.waitFor(() => {
      const target = f.document.querySelector("a[data-workspace-entry]");
      expect(target).not.toBeNull();
      return target!;
    });
    link.dispatchEvent(Object.assign(new f.document.defaultView!.Event("click", { bubbles: true, cancelable: true }), { button: 0 }));
    await vi.waitFor(() => expect(f.document.querySelector(".content-body #L2")?.textContent).toBe("second"));
    expect(f.history.state?.route.tab).toMatchObject({ path: "report.txt", hash: "#L2", source: "local-" + directory.id });
  } finally { f.document.body.replaceChildren(); }
});

test("only the mounted sandbox can follow HTML links, keeping relative paths and fragments in the file tabs", async () => {
  const f = client(null, "examples/one.html", undefined, async url => ({ ok: true, json: async () => {
    if (url.searchParams.get("api") === "file") return {
      html: '<iframe class="html-preview" src="http://localhost/workspace/token?api=render-html" sandbox="allow-scripts"></iframe>',
    };
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  } }));
  try {
    await vi.waitFor(() => expect(f.document.querySelector(".content-body iframe.html-preview")).not.toBeNull());
    const frame = f.document.querySelector(".content-body iframe")!, win = f.document.defaultView!, source = {};
    Object.defineProperty(frame,"contentWindow",{value:source});
    const port: { close: () => void; onmessage?: (event:{data:string}) => void } = { close: vi.fn() };
    const connect = (sender: object, origin: string) => win.dispatchEvent(Object.assign(new win.Event("message"),{
      data:"agentbot-workspace-html-links", source:sender, origin, ports:[port],
    }));
    connect({}, "null");
    connect(source, "https://example.org");
    expect(port.onmessage).toBeUndefined();
    connect(source, "null");
    expect(port.onmessage).toBeTypeOf("function");
    const click = (data: string) => port.onmessage!({data});
    click("javascript:alert(1)");
    click("../../outside.txt");
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
    click("../guide%20page.html?view=docs#step-1");
    await vi.waitFor(() => expect(f.history.state?.route.tab).toMatchObject({ path:"guide page.html", hash:"#step-1" }));
    await vi.waitFor(() => expect(f.document.querySelector(".content-body iframe")?.getAttribute("src")).toMatch(/#step-1$/u));
    expect(port.close).toHaveBeenCalledOnce();
    click("stale.md");
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2);
  } finally { f.document.body.replaceChildren(); }
});

test("chat file previews keep the reverse proxy origin, prefix, signature and same-origin credentials", async () => {
  const base = "/bot/workspace-app", origin = "https://proxy.example.test:8443";
  const workspace = "http://127.0.0.1:3210/bot/workspace/token?path=%2Fproject";
  const task = { id:"task-a", title:"Task", project:{name:"project", root:"/project"}, workspace };
  const entry = ".tmp/workspace-pet-concepts/index.html";
  const html = `<a href="#" data-chat-file="${entry}">index.html</a>`;
  const f = client(null, "", origin + base + "?task=task-a&pane=chat", async url => ({ok:true,json:async () => {
    if (url.pathname === base + "/session") return {csrf:"test-grant"};
    if (url.pathname === base + "/task") return {task,turns:[{id:"a",status:"completed",startedAt:1,timeline:[],answer:{html}}]};
    if (url.pathname === base + "/tasks") return {groups:[]};
    if (url.searchParams.get("api") === "file") return {html:'<iframe class="html-preview" sandbox="allow-scripts"></iframe>'};
    return {entries:[],total:0,page:0,totalPages:1};
  }}), "/project", undefined, base);
  try {
    await vi.waitFor(() => expect(f.document.querySelector("a[data-chat-file]")).not.toBeNull());
    f.document.querySelector("a[data-chat-file]")!.dispatchEvent(Object.assign(new f.document.defaultView!.Event("click",{bubbles:true,cancelable:true}),{button:0}));
    await vi.waitFor(() => expect(f.document.querySelector(".content-body iframe.html-preview")).not.toBeNull());
    const [url, init] = f.fetcher.mock.calls.find(([input]) => input.searchParams.get("api") === "file")!;
    expect(url.origin).toBe(origin);
    expect(url.pathname).toBe("/bot/workspace/token");
    expect(url.searchParams.get("path")).toBe("/project");
    expect(url.searchParams.get("entry")).toBe(entry);
    expect(init?.credentials).toBe("same-origin");
    expect(f.fileEvents.find(stream => stream.url.searchParams.get("api") === "events")?.url.origin).toBe(origin);
  } finally { f.document.body.replaceChildren(); }
});

test("closing the last file opened from an answer clears the tab even with a paged comparison", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  const html = '<a href="#L2" data-chat-file="assets/workspace.css">任务状态样式</a>';
  const preview = {
    html:renderGitFileDiff("diff --git a/assets/workspace.css b/assets/workspace.css\n@@ -1,2 +1,3 @@\n first\n+new\n last\n","first\nnew\nlast\n"),
    sourceRange:{start:1,end:3,contextStart:1,contextEnd:3,total:3},
    diffWindow:{revision:"v1",blocks:[[2,0,2,1,2,0]],center:2},
  };
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[{id:"turn-a",status:"completed",startedAt:1,timeline:[],answer:{html}}]};
    if (url.pathname === base+"/tasks") return {groups:[]};
    if (url.searchParams.get("api") === "file") return preview;
    return {entries:[],total:0,page:0,totalPages:1};
  }}),"/project",undefined,base);
  try {
    await vi.waitFor(() => expect(f.document.querySelector("a[data-chat-file]")).not.toBeNull());
    f.document.querySelector("a[data-chat-file]")!.dispatchEvent(Object.assign(new f.document.defaultView!.Event("click",{bubbles:true,cancelable:true}),{button:0}));
    await vi.waitFor(() => expect(f.document.querySelector(".workspace-paged-comparison")).not.toBeNull());
    // On desktop the preview still has height while the file list is visible.
    Object.defineProperty(f.document.querySelector(".content-body")!,"clientHeight",{value:600});
    f.document.querySelector<HTMLElement>(".file-tab.is-active .close-tab")!.click();
    expect(f.document.querySelector(".file-tab")).toBeNull();
    expect(f.document.querySelector(".file-tabs-placeholder")).not.toBeNull();
    expect(f.history.state?.route.tab).toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test("opens external chat file links in a top-level file tab and reuses it when jumping to another line", async () => {
  const appBase = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const address = "/external/src/runtime_limits.h";
  const directory = { id: "c".repeat(32), name: "External", path: "/external", entry: "src/runtime_limits.h" };
  const task = { id:"task-a", title:"Task", project:{name:"project",root:"/project"}, workspace };
  const html = '<p><a href="#L6" data-chat-file="'+address+'">runtime_limits.h</a> <a href="#L9" data-chat-file="'+address+'">another line</a></p>';
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => {
    if (url.pathname === appBase+"/directory" && init?.method === "POST") {
      expect(JSON.parse(String(init.body))).toEqual({ address, task: "task-a" });
      return {ok:true,json:async () => directory};
    }
    return {ok:true,json:async () => {
      if (url.pathname === appBase+"/session") return {csrf:"test-grant"};
      if (url.pathname === appBase+"/task") return {task,turns:[{id:"turn-a",status:"completed",startedAt:1,timeline:[],answer:{html}}]};
      if (url.pathname === appBase+"/tasks") return {groups:[]};
      if (url.pathname === appBase+"/directory" && url.searchParams.get("api") === "file") {
        expect(url.searchParams.get("task")).toBe("task-a");
        expect(url.searchParams.get("directory")).toBe(directory.id);
        expect(url.searchParams.get("entry")).toBe(directory.entry);
        return {html:'<pre class="code"><code><span class="line" id="L6">example</span><span class="line" id="L9">another line</span></code></pre>'};
      }
      return {entries:[],total:0,page:0,totalPages:1};
    }};
  },"/project",undefined,appBase);
  try {
    const links = () => f.document.querySelectorAll("a[data-chat-file]");
    await vi.waitFor(() => expect(links()).toHaveLength(2));
    const click = (link: Element) => link.dispatchEvent(Object.assign(new f.document.defaultView!.Event("click",{bubbles:true,cancelable:true}),{button:0}));
    expect(click(links()[0]!)).toBe(false);
    await vi.waitFor(() => expect(f.document.querySelector(".content-body #L6")?.textContent).toBe("example"));
    const tab = f.document.querySelector<HTMLElement>(".file-tab.is-active")!;
    expect(tab.textContent).toContain("runtime_limits.h");
    expect(f.history.state?.route.tab).toMatchObject({ id: tab.dataset.key, kind: "file", source: directory.id, hash: "#L6" });
    expect(click(links()[1]!)).toBe(false);
    await vi.waitFor(() => expect(f.history.state?.route.tab).toMatchObject({ id: tab.dataset.key, hash: "#L9" }));
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
    expect(f.document.querySelector("iframe")).toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test.each(["project", "recorded", "external"])("clicking a %s directory reference reveals its nested folder", async scope => {
  const base = "/workspace-app", project = String.raw`D:\dev\project`;
  const workspace = `http://localhost/workspace/token?path=${encodeURIComponent(project)}`;
  const directory = {id:"b".repeat(32),name:"other",path:String.raw`D:\dev\other`};
  const parents = ["Packages","Packages/Runtime"], target = parents[1]+"/SDK";
  const path = ((scope === "project" ? project : directory.path)+"/"+target).replaceAll("/","\\").toLowerCase();
  const panel = {tabs:[],active:null,directories:scope === "recorded" ? [directory] : []};
  const task = {id:"task-a",title:"Directory references",project:{id:project,name:"project",root:project},workspace,directoryPanel:panel};
  const quotes = [{kind:"reference",source:{path,directory:true}}];
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async (url,init) => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[{id:"sent",status:"completed",promptQuotes:quotes,timeline:[]}]};
    if (url.pathname === base+"/tasks") return {groups:[]};
    if (url.pathname === base+"/directory-panel") return {tabs:[directory],active:directory.id,directories:[directory]};
    const api = url.searchParams.get("api");
    if (url.pathname === base+"/directory" && !api) {
      expect(JSON.parse(String(init?.body))).toEqual({task:task.id,address:path,locateDirectory:true});
      return {...directory,entry:target};
    }
    const entry = url.searchParams.get("entry") || "";
    const folder = entry === "" ? parents[0] : entry === parents[0] ? parents[1] : entry === parents[1] ? target : undefined;
    const rightTree = url.searchParams.get("directory") === (scope === "project" ? null : directory.id);
    const entries = api === "tree" && folder && rightTree ? [{name:folder.split("/").at(-1),path:folder,directory:true}] : [];
    return {entries,total:entries.length,totalChanges:0,page:0,totalPages:1};
  }}),project,undefined,base);
  try {
    const quote = () => f.document.querySelector<HTMLButtonElement>(".session-quote-jump");
    await vi.waitFor(() => expect(quote()?.textContent).toBe(path));
    quote()!.click();
    await vi.waitFor(() => expect(f.document.querySelector(`details[data-directory="${target}"] > summary[aria-current=true]`)?.textContent).toBe("SDK"));
    expect(f.document.querySelector("agentbot-workspace")?.getAttribute("data-pane")).toBe("files");
    for (const parent of parents) expect(f.document.querySelector(`details[data-directory="${parent}"]`)?.hasAttribute("open")).toBe(true);
    expect(f.document.querySelector(`details[data-directory="${target}"]`)?.hasAttribute("open")).toBe(false);
    expect(f.fetcher.mock.calls.filter(([url]) => url.pathname === base+"/directory" && !url.searchParams.has("api"))).toHaveLength(scope === "external" ? 1 : 0);
    expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "file")).toHaveLength(0);
  } finally { f.document.body.replaceChildren(); }
});

test("a task directory shortcut opens the file tree and its files open in top-level tabs", async () => {
  const appBase = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const directory = { id: "b".repeat(32), name: "Other project", path: "/other/project" };
  let panel = { tabs: [] as typeof directory[], active: null as string | null, directories: [directory] };
  const response = async (url: URL, init?: RequestInit) => ({ ok: true, json: async () => {
    if (url.pathname === appBase + "/session") return { csrf: "test-grant" };
    if (url.pathname === appBase + "/tasks") return { groups: [] };
    if (url.pathname === appBase + "/task") return {
      task: { id: "task-a", title: "Task A", project: { id: "/project", name: "project", root: "/project" }, workspace, directories: [directory], directoryPanel: panel },
      turns: [],
    };
    if (url.pathname === appBase + "/directory-panel") {
      expect(JSON.parse(String(init?.body))).toEqual({ task: "task-a", action: "open-recorded", directory: directory.id });
      panel = { ...panel, tabs: [directory], active: directory.id };
      return panel;
    }
    if (url.pathname === appBase + "/directory" && url.searchParams.get("directory") === directory.id) {
      if (url.searchParams.get("api") === "file") return { html: "<pre>file preview</pre>" };
      return { entries: [{ name: "file.txt", path: "file.txt", directory: false }], total: 1, page: 0, totalPages: 1 };
    }
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  } });
  const f = client(null, "", workspace + "&task=task-a", response, "/project", undefined, appBase);
  let href: string;
  try {
    await vi.waitFor(() => expect(f.document.querySelector("agentbot-workspace")?.getAttribute("data-has-task")).toBe("true"));
    f.document.querySelector<HTMLElement>(".new-tab")!.click();
    const shortcut = f.document.querySelector<HTMLElement>(".launch-directory")!;
    expect(shortcut.textContent).toContain(directory.path);
    shortcut.click();
    await vi.waitFor(() => expect(f.document.querySelector(".explorer-directory-tab.is-active")?.textContent).toContain(directory.name));
    expect(f.files.dataset.view).toBe("list");
    await vi.waitFor(() => expect(f.document.querySelector('.tree-file[data-file-path="file.txt"]')).not.toBeNull());
    f.document.querySelector<HTMLElement>('.tree-file[data-file-path="file.txt"]')!.click();
    await vi.waitFor(() => expect(f.document.querySelector(".content-body")?.textContent).toBe("file preview"));
    expect(f.history.state?.route.tab).toMatchObject({ kind: "file", path: "file.txt", source: directory.id });
    expect(f.document.querySelector("iframe")).toBeNull();
    href = f.document.defaultView!.location.href;
  } finally { f.document.body.replaceChildren(); }
  const restored = client(null, "", href, response, "/project", undefined, appBase);
  try {
    await vi.waitFor(() => expect(restored.document.querySelector(".content-body")?.textContent).toBe("file preview"));
  } finally { restored.document.body.replaceChildren(); }
});

test("restores regular file tabs from a URL that also contains a retired directory tab", async () => {
  const saved = new URL("http://localhost/workspace/token?path=/project&kind=directory&entry=" + "a".repeat(32));
  const file = { id: "1".repeat(16), path: "file.ts" };
  const directory = { id: "2".repeat(16), path: "a".repeat(32), kind: "directory", directoryEntry: "nested.ts" };
  saved.hash = "workspace=" + encodeURIComponent(JSON.stringify({ v: 1, tabs: [file, directory], recentTabs: [file.id, directory.id] }));
  const f = client(null, "", saved.href);
  try {
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
    expect(f.document.querySelector(".file-tab")?.textContent).toContain("file.ts");
    expect(f.history.state?.route).toMatchObject({ view: "list", tab: null });
    expect(f.document.querySelector("iframe")).toBeNull();
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  } finally { f.document.body.replaceChildren(); }
});

test("explorer directory chooser browses siblings, matches relative paths and previews the selected file", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const panel = { tabs: [], active: null, directories: [] };
  const requests: object[] = [];
  const f = client(null, "", workspace + "&task=task-a", async (url, init) => ({ ok: true, json: async () => {
    if (url.pathname === base + "/session") return { csrf: "test-grant" };
    if (url.pathname === base + "/tasks") return { groups: [] };
    if (url.pathname === base + "/task") return {
      task: { id: "task-a", title: "Task A", project: { id: "/project", name: "project", root: "/project" },
        workspace, directoryPanel: panel }, turns: [],
    };
    if (url.pathname === base + "/project-directories") {
      const data = JSON.parse(String(init?.body));
      requests.push(data);
      const entries = data.address === "/Sibling"
        ? [{ name: "note.md", path: "/Sibling/note.md", directory: false }]
        : [{ name: "Sibling", path: "/Sibling", directory: true }];
      return { entries, page: 0, totalPages: 1 };
    }
    if (url.pathname === base + "/directory-panel") { requests.push(JSON.parse(String(init?.body))); return panel; }
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  } }), "/project", undefined, base);
  try {
    await vi.waitFor(() => expect(f.document.querySelector(".add-explorer-directory:not([hidden])")).not.toBeNull());
    f.document.querySelector<HTMLButtonElement>(".add-explorer-directory")!.click();
    const form = f.document.querySelector(".explorer-directory-form")!;
    const option = () => form.querySelector<HTMLButtonElement>(".address-option");
    form.querySelectorAll<HTMLButtonElement>(".address-path-segment")[1].click();
    await vi.waitFor(() => expect(option()?.textContent).toBe("Sibling"));
    expect(requests[0]).toMatchObject({ address: "/", includeFiles: true });
    const input = form.querySelector("input")!;
    input.select = vi.fn();
    form.querySelector<HTMLButtonElement>(".edit-directory-path")!.click();
    input.value = "../Sib";
    input.dispatchEvent(new f.document.defaultView!.Event("input"));
    await vi.waitFor(() => expect(requests[1]).toMatchObject({ address: "/project/../", query: "Sib", includeFiles: true }));
    option()!.click();
    await vi.waitFor(() => expect(option()?.textContent).toBe("note.md"));
    option()!.click();
    await vi.waitFor(() => expect(requests.at(-1)).toMatchObject({ action: "open-path", address: "/Sibling/note.md" }));
  } finally { f.document.body.replaceChildren(); }
});

test("the explorer opens home and absolute file paths in the same preview without switching directory tabs", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const folder = { id: "a".repeat(32), name: ".agent-bot", path: "/home/user/.agent-bot" };
  const panel = { tabs: [], active: null, directories: [folder] };
  const addresses: string[] = [];
  const f = client(null, "", workspace + "&task=task-a", async (url, init) => ({ ok: true, json: async () => {
    if (url.pathname === base + "/session") return { csrf: "test-grant" };
    if (url.pathname === base + "/tasks") return { groups: [] };
    if (url.pathname === base + "/task") return {
      task: { id: "task-a", title: "Task A", project: { id: "/project", name: "project", root: "/project" },
        workspace, directoryPanel: panel }, turns: [],
    };
    if (url.pathname === base + "/directory-panel") {
      addresses.push(JSON.parse(String(init?.body)).address);
      return { ...panel, preview: { entry: "config.yaml", source: folder.id, hash: "#L1" } };
    }
    if (url.searchParams.get("api") === "file" && url.searchParams.get("directory") === folder.id)
      return { html: "<pre>sidebar preview</pre>" };
    return { entries: [], total: 0, page: 0, totalPages: 1 };
  } }), "/project", undefined, base);
  try {
    await vi.waitFor(() => expect(f.document.querySelector(".add-explorer-directory:not([hidden])")).not.toBeNull());
    for (const address of ["~/.agent-bot/config.yaml:1", folder.path + "/config.yaml"]) {
      f.document.querySelector<HTMLButtonElement>(".add-explorer-directory")!.click();
      const input = f.document.querySelector<HTMLInputElement>(".explorer-directory-form input")!;
      input.value = address;
      input.closest("form")!.dispatchEvent(new f.document.defaultView!.Event("submit", { cancelable: true }));
      await vi.waitFor(() => expect(input.value).toBe(""));
      await vi.waitFor(() => expect(f.document.querySelector(".content-body")?.textContent).toBe("sidebar preview"));
      expect(f.history.state?.route.tab).toMatchObject({ kind: "file", path: "config.yaml", source: folder.id, hash: "#L1" });
      expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
      expect(f.document.querySelector(".explorer-directory-tabs")?.hasAttribute("hidden")).toBe(true);
    }
    expect(addresses).toEqual(["~/.agent-bot/config.yaml:1", folder.path + "/config.yaml"]);
  } finally { f.document.body.replaceChildren(); }
});

test("explorer directory chooser opens recorded and typed paths, keeps previews distinct and restores the active directory", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const related = { id: "a".repeat(32), name: "Related", path: "/related" };
  const manual = { id: "b".repeat(32), name: "Notes", path: "/external/notes" };
  let panel = { tabs: [] as Array<typeof related>, active: null as string | null, directories: [related] };
  const mutations: object[] = [];
  const response = async (url: URL, init?: RequestInit) => ({ ok: true, json: async () => {
    if (url.pathname === base + "/session") return { csrf: "test-grant" };
    if (url.pathname === base + "/tasks") return { groups: [] };
    if (url.pathname === base + "/task") return {
      task: { id: "task-a", title: "Task A", project: { id: "/project", name: "project", root: "/project" },
        workspace, directories: [related], directoryPanel: panel }, turns: [],
    };
    if (url.pathname === base + "/directory-panel") {
      const input = JSON.parse(String(init?.body));
      mutations.push(input);
      if (input.action === "open-path") panel = { tabs: [related, manual], active: manual.id, directories: [related, manual] };
      else if (input.action === "open-recorded") panel = { ...panel, tabs: [related], active: related.id };
      else if (input.action === "close") {
        const tabs = panel.tabs.filter(tab => tab.id !== input.directory);
        panel = { ...panel, tabs, active: tabs[0]?.id ?? null };
      }
      else panel = { ...panel, active: input.directory };
      return panel;
    }
    const scope = url.searchParams.get("directory");
    if (url.searchParams.get("api") === "file") return { html: "<pre>" + (scope === manual.id ? "external" : scope ? "related" : "primary") + "</pre>" };
    return { entries: [{ path: "file.txt", name: "file.txt", directory: false }], repository: Boolean(scope), total: 1,
      totalChanges: scope ? 1 : 0, page: 0, totalPages: 1 };
  } });
  const f = client(null, "", workspace + "&task=task-a", response, "/project", undefined, base);
  let href: string;
  try {
    const click = (selector: string) => f.document.querySelector<HTMLElement>(selector)!.click();
    const content = () => f.document.querySelector(".content-body")!.textContent;
    await vi.waitFor(() => expect(f.document.querySelector("[data-task-panel] .tree-file")).not.toBeNull());
    expect(f.document.querySelector(".explorer-directory-tabs")?.hasAttribute("hidden")).toBe(true);
    expect(f.document.querySelector(".add-explorer-directory")?.hasAttribute("hidden")).toBe(false);
    click(".tree-file");
    await vi.waitFor(() => expect(content()).toBe("primary"));
    click(".add-explorer-directory");
    expect(f.document.querySelector(".explorer-directory-chooser")?.hasAttribute("hidden")).toBe(false);
    expect(f.document.querySelector(".add-explorer-directory")?.hasAttribute("hidden")).toBe(true);
    const strip = f.document.querySelector<HTMLElement>(".explorer-directory-tabs")!;
    let left = 0;
    Object.defineProperties(strip,{
      clientWidth: { get: () => 150 },
      scrollWidth: { get: () => 250 },
      scrollLeft: { get: () => left, set: (value: number) => { left = Math.max(0,Math.min(100,value)); } },
    });
    const wheel = (deltaY: number) => {
      const event = Object.assign(new f.document.defaultView!.Event("wheel",{cancelable:true}),{deltaX:0,deltaY,deltaMode:0});
      strip.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(wheel(80)).toBe(true);
    expect(strip.scrollLeft).toBe(80);
    expect(wheel(-80)).toBe(true);
    expect(wheel(-80)).toBe(false);
    click(".explorer-directory-choices .launch-directory");
    await vi.waitFor(() => expect(f.fetcher.mock.calls.some(([url]) => url.searchParams.get("directory") === related.id && url.searchParams.get("api") === "tree")).toBe(true));
    expect(f.document.querySelector(".explorer-directory-tabs")?.hasAttribute("hidden")).toBe(false);
    expect(f.document.querySelectorAll(".explorer-directory-tab")).toHaveLength(2);
    expect(f.document.querySelector(".add-explorer-directory")?.hasAttribute("hidden")).toBe(false);
    expect(content()).toBe("primary");
    expect(mutations[0]).toEqual({ task: "task-a", action: "open-recorded", directory: related.id });
    click(".add-explorer-directory");
    f.document.querySelector<HTMLInputElement>(".explorer-directory-form input")!.value = manual.path;
    f.document.querySelector(".explorer-directory-form")!.dispatchEvent(new f.document.defaultView!.Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(f.document.querySelector(".explorer-directory-tab.is-active")?.textContent).toBe(manual.name));
    expect(mutations[1]).toEqual({ task: "task-a", action: "open-path", address: manual.path });
    click(".file-list-switch [data-list=changes]");
    await vi.waitFor(() => expect(f.document.querySelector(".change-file")?.textContent).toBe("file.txt"));
    expect(f.fetcher.mock.calls.some(([url]) => url.searchParams.get("api") === "changes" && url.searchParams.get("directory") === manual.id)).toBe(true);
    click(".file-list-switch [data-list=files]");
    await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
    expect(content()).toBe("primary");
    click(".tree-file");
    await vi.waitFor(() => expect(content()).toBe("external"));
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2);
    openFilePalette(f.document);
    const search = f.document.querySelector<HTMLInputElement>(".command-palette-search input")!;
    search.value = "file.txt";
    search.dispatchEvent(new f.document.defaultView!.Event("input"));
    await vi.waitFor(() => expect(f.document.querySelectorAll(".command-palette-option")).toHaveLength(3));
    expect([...f.document.querySelectorAll<HTMLElement>(".command-palette-option")].map(option => option.dataset.tooltip))
      .toEqual(["/external/notes · file.txt", "/project · file.txt", "/related · file.txt"]);
    click('.command-palette-option[data-tooltip="/project · file.txt"]');
    await vi.waitFor(() => expect(content()).toBe("primary"));
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2);
    click('.file-tab [data-tab-path="file.txt"][data-tooltip="/external/notes · file.txt"]');
    await vi.waitFor(() => expect(content()).toBe("external"));
    href = f.document.defaultView!.location.href;
    expect(new URL(href).searchParams.get("sourceDir")).toBe(manual.id);
  } finally { f.document.body.replaceChildren(); }
  const restored = client(null, "", href, response, "/project", undefined, base);
  try {
    await vi.waitFor(() => expect(restored.document.querySelector(".content-body")?.textContent).toBe("external"));
    expect(restored.document.querySelector(".explorer-directory-tab.is-active")?.textContent).toBe(manual.name);
    restored.document.querySelector<HTMLElement>('.close-explorer-directory[aria-label="关闭 Notes"]')!.click();
    await vi.waitFor(() => expect(restored.document.querySelector(".explorer-directory-tab.is-active")?.textContent).toBe(related.name));
    await vi.waitFor(() => expect(restored.document.querySelector<HTMLButtonElement>('.close-explorer-directory[aria-label="关闭 Related"]')?.disabled).toBe(false));
    restored.document.querySelector<HTMLElement>('.close-explorer-directory[aria-label="关闭 Related"]')!.click();
    await vi.waitFor(() => expect(restored.document.querySelector(".explorer-directory-tabs")?.hasAttribute("hidden")).toBe(true));
    expect(restored.document.querySelector(".content-body")?.textContent).toBe("external");
  } finally { restored.document.body.replaceChildren(); }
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
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));(f.document.querySelector('.new-tab') as HTMLElement).click();
  expect(f.files.querySelector('.refresh-address')).toBeNull();
  (f.document.querySelector('.workspace-address input') as HTMLInputElement).value='https://example.com/path';submitAddress(f.document);
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));const frame=f.document.querySelector('.workspace-frame');expect(f.document.querySelector('.file-tab.is-active .tab-name')!.textContent).toBe('https://example.com/path');
  const history = f.history.length;
  for (let index = 0; index < 2; index++) {
    const refresh = f.files.querySelector<HTMLButtonElement>('.workspace-address-field .refresh-address')!;
    expect(refresh.dataset.tooltip).toBe('刷新视图');
    refresh.click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  }
  expect(f.history.length).toBe(history);
  expect(f.document.querySelector('.file-tab.is-active .tab-name')!.textContent).toBe('Recovered');expect(f.document.querySelector('.workspace-frame')).toBe(frame);expect(f.document.querySelector('.content-body .navigation-message.error')).toBeNull();f.document.body.replaceChildren();
});

test("late web titles cannot overwrite another target in the same tab or resurrect closed tabs", async () => {
  const pending=new Map<string,(response:WorkspaceResponse)=>void>();const f=client(null,'',undefined,async url=>url.searchParams.get('api')==='web-title'?new Promise(resolve=>{pending.set(url.searchParams.get('entry')!,resolve);}):{ok:true,json:async()=>({entries:[],total:0,totalChanges:0,page:0,totalPages:1})});
  await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  for(const name of ['first','second']){(f.document.querySelector('.workspace-address input') as HTMLInputElement).value='https://example.com/'+name;submitAddress(f.document);}
  pending.get('https://example.com/second')!({ok:true,json:async()=>({title:'Second title'})});await vi.waitFor(()=>expect(f.document.querySelector('.tab-name')!.textContent).toBe('Second title'));
  pending.get('https://example.com/first')!({ok:true,json:async()=>({title:'First title'})});await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));expect(f.document.querySelector('.tab-name')!.textContent).toBe('Second title');
  (f.document.querySelector('.navigation-back') as HTMLElement).click();expect(f.document.querySelector('.tab-name')!.textContent).toBe('First title');
  (f.document.querySelector('.workspace-address input') as HTMLInputElement).value='https://example.com/closed';submitAddress(f.document);(f.document.querySelector('.close-tab') as HTMLElement).click();pending.get('https://example.com/closed')!({ok:true,json:async()=>({title:'Closed title'})});await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));expect(f.document.querySelectorAll('.file-tab')).toHaveLength(0);f.document.body.replaceChildren();
});

test("new tabs and new files insert after the active tab and launch targets replace that slot", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
  const keys = () => [...f.document.querySelectorAll<HTMLElement>(".file-tab")].map(row => row.dataset.kind + ':' + (row.querySelector('[role=tab]') as HTMLElement).dataset.tabPath);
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
  expect([...restored.document.querySelectorAll<HTMLElement>(".file-tab")].map(row => row.dataset.kind + ':' + (row.querySelector('[role=tab]') as HTMLElement).dataset.tabPath)).toEqual(["file:file.ts", "file:three.ts", "file:one.ts", "file:two.ts"]); restored.document.body.replaceChildren();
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
  expect([...f.document.querySelectorAll<HTMLElement>(".file-tab")].map(row => row.dataset.kind + ':' + (row.querySelector('[role=tab]') as HTMLElement).dataset.tabPath)).toEqual(["file:file.ts", "file:other.ts", "new:"+key]);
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
  const f = client();
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    f.document.querySelector<HTMLInputElement>(".workspace-address input")!.value = address;
    submitAddress(f.document);
    await vi.waitFor(() => {
      expect(f.files.controllers.size).toBe(0);
      expect(f.history.state?.route.tab).toMatchObject({ kind, path: target });
    });
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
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

test.each(["file","diff"])("Ctrl+Backquote toggles the %s bottom panel from the workspace and terminal without restarting it", async kind => {
  const f = client(null,"","http://localhost/workspace/token?path=/project&entry=file.ts&pane=files&kind="+kind);
  const {document} = f, window = document.defaultView!;
  const press = (extra:Partial<KeyboardEvent> = {},target:EventTarget = window) => {
    const event = Object.assign(new window.Event("keydown",{cancelable:true}),{ctrlKey:true,key:"`",...extra});
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const toggle = document.querySelector<HTMLButtonElement>(".toggle-terminal-panel")!;
    const panel = document.querySelector<HTMLElement>(".workspace-terminal-panel")!;
    expect(toggle.getAttribute("aria-keyshortcuts")).toBe("Control+`");
    for (const extra of [{ctrlKey:false},{shiftKey:true},{altKey:true},{metaKey:true},{isComposing:true},{key:"p",ctrlKey:false}])
      expect(press(extra)).toBe(false);
    const dialog = document.createElement("dialog");
    document.body.append(dialog); dialog.showModal();
    expect(press()).toBe(false);
    dialog.close();
    expect(panel.hidden).toBe(true);
    f.fetcher.mockImplementationOnce(async () => ({ok:true,json:async () => ({url:"http://localhost/terminal/Bottom01"})}));
    expect(press()).toBe(true);
    expect(press({repeat:true})).toBe(true);
    expect(panel.hidden).toBe(false);
    await vi.waitFor(() => expect(panel.querySelector("iframe")).not.toBeNull());
    const frame = panel.querySelector("iframe")!, inner = parseHTML("<html></html>").document;
    Object.defineProperty(frame,"contentDocument",{value:inner});
    frame.dispatchEvent(new window.Event("load"));
    expect(press({},inner)).toBe(true);
    expect(panel.hidden).toBe(true);
    expect(press({key:"Dead",code:"Backquote"})).toBe(true);
    panel.querySelector<HTMLButtonElement>(".workspace-terminal-collapse")!.click();
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(press()).toBe(true);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(panel.querySelector("iframe")).toBe(frame);
    expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "terminal")).toHaveLength(1);
    document.querySelector<HTMLButtonElement>(".new-tab")!.click();
    expect(press()).toBe(false);
  } finally { document.body.replaceChildren(); }
});

test("file previews keep independent bottom terminal tabs and share the bare terminal view", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const toggle = f.document.querySelector<HTMLButtonElement>(".toggle-terminal-panel")!;
  const panel = f.document.querySelector<HTMLElement>(".workspace-terminal-panel")!;
  const header = panel.querySelector<HTMLButtonElement>(".workspace-terminal-collapse")!;
  const body = panel.querySelector<HTMLElement>(".workspace-terminal-body")!;
  const divider = panel.querySelector<HTMLElement>(".workspace-terminal-divider")!;
  const add = panel.querySelector<HTMLButtonElement>(".workspace-panel-add")!;
  const bottomTabs = () => [...panel.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  const frames = () => [...body.querySelectorAll<HTMLIFrameElement>(".workspace-terminal-frame")];
  const visibleFrame = () => frames().find(frame => !frame.parentElement!.hidden);
  expect(toggle.nextElementSibling?.matches(".toggle-file-expansion")).toBe(true);
  expect(panel.hidden).toBe(true);
  f.fetcher.mockImplementationOnce(async () => ({ ok:true, json:async () => ({ url:"http://localhost/terminal/Bottom01" }) }));
  toggle.click();
  await vi.waitFor(() => expect(panel.querySelector(".workspace-terminal-frame")).not.toBeNull());
  const bottomFrame = frames()[0]!;
  const first = bottomTabs()[0]!;
  expect(first.textContent).toBe("终端 1");
  expect(visibleFrame()).toBe(bottomFrame);
  expect(panel.hidden).toBe(false);
  expect(toggle.getAttribute("aria-pressed")).toBe("true");
  Object.defineProperty(panel.parentElement!, "clientHeight", { configurable: true, value: 700 });
  Object.defineProperty(panel, "offsetHeight", { configurable: true, value: 250 });
  Object.defineProperty(header.parentElement!, "offsetHeight", { configurable: true, value: 24 });
  divider.dispatchEvent(Object.assign(new f.document.defaultView!.Event("keydown", { cancelable: true }), { key: "ArrowUp" }));
  expect(panel.style.getPropertyValue("--terminal-panel-height")).toBe("274px");
  header.click();
  expect(panel.hidden).toBe(false);
  expect(body.hidden).toBe(true);
  expect(divider.hidden).toBe(true);
  expect(header.getAttribute("aria-expanded")).toBe("false");
  header.click();
  expect(body.hidden).toBe(false);
  expect(header.getAttribute("aria-expanded")).toBe("true");
  expect(panel.style.getPropertyValue("--terminal-panel-height")).toBe("274px");
  expect(visibleFrame()).toBe(bottomFrame);
  f.fetcher.mockImplementationOnce(async () => ({ ok:true, json:async () => ({ url:"http://localhost/terminal/Bottom02" }) }));
  add.click(); await vi.waitFor(() => expect(frames().length).toBe(2));
  const second = bottomTabs()[1]!;
  const secondFrame = frames()[1]!;
  expect(second.textContent).toBe("终端 2");
  expect(secondFrame.getAttribute('src')).not.toBe(bottomFrame.getAttribute('src'));
  expect(visibleFrame()).toBe(secondFrame);
  second.dispatchEvent(Object.assign(new f.document.defaultView!.Event("keydown", { bubbles: true, cancelable: true }), { key: "ArrowLeft" }));
  expect(visibleFrame()).toBe(bottomFrame);
  second.click(); expect(visibleFrame()).toBe(secondFrame);
  (f.document.querySelector(".new-tab") as HTMLElement).click(); const instance = f.history.state!.route.tab!.path;
  expect(panel.hidden).toBe(true);
  expect(f.document.querySelector(".content-toolbar .toggle-terminal-panel")).toBeNull();
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ url: "http://localhost/terminal/Abcd1234" }) }));
  (f.document.querySelector('[data-launch=terminal]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelector(".workspace-frame-layer .workspace-terminal-frame")).not.toBeNull());
  const frame = f.document.querySelector<HTMLIFrameElement>(".workspace-frame-layer .workspace-terminal-frame")!;
  expect(frame.referrerPolicy).toBe("no-referrer");
  expect(frame.getAttribute("sandbox")).toBeNull();
  expect(frame.getAttribute("allow")).toBeNull();
  expect(f.document.querySelector<HTMLElement>(".content-toolbar")!.hidden).toBe(true);
  expect(panel.hidden).toBe(true);
  expect(f.history.state!.route.tab).toMatchObject({ kind: "terminal", path: instance });
  expect([...f.document.querySelectorAll<HTMLElement>(".file-tab")].map(row => row.dataset.kind + ':' + (row.querySelector('[role=tab]') as HTMLElement).dataset.tabPath)).toEqual(["file:file.ts", "terminal:" + instance]);
  const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
  files.openFile("two.ts","diff"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(panel.hidden).toBe(false);
  expect(visibleFrame()).toBe(secondFrame);
  files.openFile("https://example.invalid/","web"); expect(panel.hidden).toBe(true);
  files.openFile("file.ts","file");
  expect(panel.hidden).toBe(false);
  toggle.click(); expect(panel.hidden).toBe(true);
  toggle.click(); expect(visibleFrame()).toBe(secondFrame);
  let finishBottomClose!: () => void;
  const closeBottomShell = vi.fn(() => new Promise<void>(resolve => { finishBottomClose = resolve; }));
  Object.defineProperty(secondFrame,"contentWindow",{ value: { agentbotCloseWorkspaceTerminal: closeBottomShell, postMessage: vi.fn() } });
  const closeButtons = body.parentElement!.querySelectorAll<HTMLButtonElement>(".workspace-panel-tab-close");
  closeButtons[1]!.click();
  expect(closeBottomShell).toHaveBeenCalledOnce(); expect(visibleFrame()).toBe(secondFrame);
  finishBottomClose(); await vi.waitFor(() => expect(secondFrame.isConnected).toBe(false));
  expect(visibleFrame()).toBe(bottomFrame);
  closeButtons[0]!.click(); expect(body.hidden).toBe(true);
  expect(panel.hidden).toBe(true);
  expect(toggle.getAttribute('aria-pressed')).toBe('false');
  expect(bottomTabs()).toHaveLength(0);
  const launches = f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "terminal").map(([url]) => url.searchParams.get("instance"));
  expect(launches).toEqual([expect.stringMatching(/^[a-f0-9]{16}$/u),expect.stringMatching(/^[a-f0-9]{16}$/u),instance]);
  expect(new Set(launches).size).toBe(3);
  const closeTopShell = vi.fn(async () => {});
  Object.defineProperty(frame,"contentWindow",{ value: { agentbotCloseWorkspaceTerminal: closeTopShell, postMessage: vi.fn() } });
  f.document.querySelector<HTMLButtonElement>('.file-tab[data-kind="terminal"] .close-tab')!.click();
  expect(closeTopShell).toHaveBeenCalledOnce();
  await vi.waitFor(() => expect(frame.isConnected).toBe(false));
  f.document.body.replaceChildren();
});

test("closing the bottom panel ends all its terminals and keeps a failed close retryable", async () => {
  const f = client(null,"file.ts");
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const panel = f.document.querySelector<HTMLElement>(".workspace-terminal-panel")!;
    const toggle = f.document.querySelector<HTMLButtonElement>(".toggle-terminal-panel")!;
    const add = panel.querySelector<HTMLButtonElement>(".workspace-panel-add")!;
    const close = panel.querySelector<HTMLButtonElement>(".workspace-terminal-close")!;
    const frames = () => [...panel.querySelectorAll<HTMLIFrameElement>(".workspace-terminal-frame")];
    const launch = (button: HTMLButtonElement,token: string) => {
      f.fetcher.mockImplementationOnce(async () => ({ok:true,json:async () => ({url:"http://localhost/terminal/"+token})}));
      button.click();
    };
    expect(add.previousElementSibling?.matches(".workspace-panel-tabs")).toBe(true);
    expect(close.parentElement?.lastElementChild).toBe(close);
    launch(toggle,"Bottom01"); await vi.waitFor(() => expect(frames().length).toBe(1));
    launch(add,"Bottom02"); await vi.waitFor(() => expect(frames().length).toBe(2));
    const [first,second] = frames();
    let finishClose!: () => void;
    const closeFirst = vi.fn(() => new Promise<void>(resolve => { finishClose = resolve; }));
    const closeSecond = vi.fn<() => Promise<void>>().mockRejectedValueOnce(new Error("timeout")).mockResolvedValue(undefined);
    Object.defineProperty(first,"contentWindow",{value:{agentbotCloseWorkspaceTerminal:closeFirst,postMessage:vi.fn()}});
    Object.defineProperty(second,"contentWindow",{value:{agentbotCloseWorkspaceTerminal:closeSecond,postMessage:vi.fn()}});
    let finishLaunch!: (response: WorkspaceResponse) => void;
    let launchSignal: AbortSignal | null | undefined;
    f.fetcher.mockImplementationOnce((_url,init) => new Promise(resolve => { launchSignal = init?.signal; finishLaunch = resolve; }));
    add.click(); await vi.waitFor(() => expect(finishLaunch).toBeTypeOf("function"));
    panel.querySelector<HTMLButtonElement>(".workspace-panel-tab-close")!.click();
    close.click();
    expect(closeFirst).toHaveBeenCalledOnce();
    expect(closeSecond).toHaveBeenCalledOnce();
    expect(launchSignal?.aborted).toBe(true);
    expect(close.disabled).toBe(true);
    expect(add.disabled).toBe(true);
    expect(panel.hidden).toBe(false);
    expect(first.isConnected).toBe(true);
    finishLaunch({ok:true,json:async () => ({url:"http://localhost/terminal/Bottom03"})});
    finishClose();
    await vi.waitFor(() => expect(close.disabled).toBe(false));
    expect(panel.hidden).toBe(false);
    expect(close.dataset.tooltip).toContain("关闭失败");
    expect(frames().map(frame => frame.src)).toEqual([second.src]);
    close.click();
    await vi.waitFor(() => expect(panel.hidden).toBe(true));
    expect(closeSecond).toHaveBeenCalledTimes(2);
    expect(frames()).toHaveLength(0);
    expect(panel.querySelectorAll('.workspace-panel-tab')).toHaveLength(0);
    launch(toggle,"Bottom04"); await vi.waitFor(() => expect(frames().length).toBe(1));
    expect(panel.hidden).toBe(false);
    expect(frames()[0]!.src).toBe("http://localhost/terminal/Bottom04");
  } finally { f.document.body.replaceChildren(); }
});

test.each([1280, 800])("opens the Diff bottom panel after switching explorer lists at %ipx", async width => {
  const url = "http://localhost/workspace/token?path=/project&entry=sample.ts&kind=diff&list=changes&pane=files";
  const f = client(null,"",url,async request => ({ok:true,json:async () => {
    switch (request.searchParams.get("api")) {
      case "diff": return {html:'<pre class="code git-diff">Changed code</pre>'};
      case "terminal": return {url:"http://localhost/terminal/Bottom01"};
      default: return {entries:[],total:0,page:0,totalPages:1};
    }
  }}),"/project",undefined,undefined,undefined,false,undefined,width);
  try {
    const {document,files} = f, window = document.defaultView!;
    Object.defineProperty(window,"innerHeight",{configurable:true,value:800});
    await vi.waitFor(() => expect(document.querySelector(".content-body")?.textContent).toBe("Changed code"));
    const toggle = document.querySelector<HTMLButtonElement>(".toggle-terminal-panel")!;
    const panel = document.querySelector<HTMLElement>(".workspace-terminal-panel")!;
    const terminals = () => f.fetcher.mock.calls.filter(([request]) => request.searchParams.get("api") === "terminal");
    const switchList = (mode: string) => document.querySelector<HTMLButtonElement>(`[data-list=${mode}]`)!.click();

    switchList("files");
    expect(files.dataset.view).toBe("list");
    expect(toggle.closest<HTMLElement>(".content-toolbar")!.hidden).toBe(false);
    expect(panel.hidden).toBe(true);
    expect(terminals()).toHaveLength(0);
    toggle.click();
    expect(panel.hidden).toBe(false);
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => expect(panel.querySelector("iframe")).not.toBeNull());
    const frame = panel.querySelector("iframe");

    switchList("changes");
    expect(panel.hidden).toBe(false);
    const resize = (width: number) => {
      Object.defineProperty(window,"innerWidth",{configurable:true,value:width});
      window.dispatchEvent(new window.Event("resize"));
    };
    resize(430);
    expect(panel.hidden).toBe(true);
    document.querySelector<HTMLButtonElement>('.file-tab.is-active [role="tab"]')!.click();
    expect(files.dataset.view).toBe("content");
    expect(panel.hidden).toBe(false);
    document.querySelector<HTMLButtonElement>(".mobile-list")!.click();
    expect(panel.hidden).toBe(true);
    resize(width);
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector("iframe")).toBe(frame);
    expect(terminals()).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
});

test("keeps the Diff terminal button in place as live content and Git notices update", async () => {
  let revision = 1, finishTerminal!: (response: WorkspaceResponse) => void;
  const url = "http://localhost/workspace/token?path=/project&entry=sample.ts&kind=diff&pane=files";
  const f = client(null,"",url,async request => {
    const api = request.searchParams.get("api");
    if (api === "terminal") return new Promise(resolve => { finishTerminal = resolve; });
    if (api === "diff") return {ok:true,json:async () => ({
      html:`<pre class="code git-diff">Diff revision ${revision}</pre>`,
      canViewFile:revision === 1,gitError:revision === 2 ? "Git 索引正在更新" : undefined,
    })};
    return {ok:true,json:async () => ({entries:[],total:0,page:0,totalPages:1})};
  });
  try {
    const {document} = f;
    const content = document.querySelector<HTMLElement>(".content-body")!;
    await vi.waitFor(() => expect(content.textContent).toContain("Diff revision 1"));
    Object.defineProperty(content,"clientHeight",{value:300,configurable:true});
    const toolbar = document.querySelector(".content-toolbar")!;
    const actions = toolbar.querySelector(".workspace-view-actions")!;
    const toggle = actions.querySelector<HTMLButtonElement>(".toggle-terminal-panel")!;
    const file = actions.querySelector<HTMLButtonElement>('.diff-highlight')!;
    const files = f.files as typeof f.files & {
      activeKey: string; tabs: Map<string, {stale?: object}>;
      refreshLivePreview(tab: {stale?: object}): Promise<void>;
    };
    const tab = files.tabs.get(files.activeKey)!;
    revision = 2;
    tab.stale = {};
    await files.refreshLivePreview(tab);
    expect(toolbar.querySelector(".workspace-view-actions")).toBe(actions);
    expect(toggle.parentElement).toBe(actions);
    expect(file.getAttribute("aria-pressed")).toBe("true");
    expect(actions.querySelector(".diff-highlight")).toBe(file);
    expect(content.textContent).toContain("Diff revision 2");
    expect(document.querySelector(".workspace-preview-notice")?.textContent).toContain("Git 索引正在更新");
    expect(toolbar.textContent).not.toContain("Git 索引正在更新");

    toggle.click();
    const panel = document.querySelector<HTMLElement>(".workspace-terminal-panel")!;
    expect(panel.hidden).toBe(false);
    expect(panel.textContent).toContain("正在连接终端");
    await vi.waitFor(() => expect(finishTerminal).toBeTypeOf("function"));
    finishTerminal({ok:true,json:async () => ({url:"http://localhost/terminal/Bottom01"})});
    await vi.waitFor(() => expect(panel.querySelector("iframe")).not.toBeNull());
    const terminal = panel.querySelector("iframe");
    chooseDiffScope(document,"staged");
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(f.history.state?.route.tab?.mode).toBe("staged");
    expect(panel.hidden).toBe(false);
    expect(panel.querySelector("iframe")).toBe(terminal);
    expect(f.fetcher.mock.calls.filter(([request]) => request.searchParams.get("api") === "terminal")).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
});

test("web tabs retain their isolated iframe across file switches and URL restoration rejects unsafe web targets", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".new-tab") as HTMLElement).click(); const input = f.document.querySelector(".workspace-address input") as HTMLInputElement;
  input.value = "https://example.invalid/document"; submitAddress(f.document);
  const frame = f.document.querySelector(".workspace-frame") as HTMLIFrameElement; expect(frame.getAttribute("sandbox")!.split(" " )).toEqual(expect.arrayContaining(["allow-scripts","allow-same-origin","allow-forms","allow-popups","allow-popups-to-escape-sandbox","allow-downloads","allow-modals","allow-storage-access-by-user-activation"])); expect(frame.getAttribute("sandbox")).not.toContain("allow-top-navigation"); expect(frame.referrerPolicy).toBe("strict-origin-when-cross-origin"); expect(frame.getAttribute("allow")).toContain("fullscreen"); expect(frame.getAttribute("allow")).toContain("clipboard-write"); expect(frame.getAttribute("allow")).not.toContain("clipboard-read");
  expect(f.document.querySelector(".content-toolbar a")!.getAttribute("rel")).toBe("noopener noreferrer");
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(frame.isConnected).toBe(true); expect(frame.hidden).toBe(true);
  (f.document.querySelector('.file-tab [data-tab-path="https://example.invalid/document"]') as HTMLElement).click(); expect(f.document.querySelector(".workspace-frame")).toBe(frame); expect(frame.hidden).toBe(false);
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
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const reader = f.document.querySelector<HTMLElement>('.content-body')!, preview = reader.firstElementChild;
  const duplicate = f.document.createElement("span"); duplicate.id = "L1"; f.document.body.prepend(duplicate);
  vi.mocked(f.document.defaultView!.HTMLElement.prototype.scrollIntoView).mockImplementation(function (this: HTMLElement) {
    if (reader.contains(this)) reader.scrollTop = this.id === "L1" ? 100 : 200;
  });
  const address = f.document.querySelector<HTMLInputElement>('.workspace-address input')!;
  address.value = "#L1"; submitAddress(f.document);
  expect(reader.scrollTop).toBe(100);
  reader.scrollTop = 450;
  address.value = ":2"; submitAddress(f.document);
  expect(f.document.querySelector('.workspace-anchor')!.id).toBe('L2');
  expect(reader.scrollTop).toBe(200);
  reader.scrollTop = 600;
  const length = f.history.length;
  reader.dispatchEvent(new f.document.defaultView!.Event('scroll',{bubbles:true}));
  await vi.waitFor(() => expect(decodeURIComponent(f.document.defaultView!.location.hash)).toContain('"scrollTop":600'));
  expect(f.history.length).toBe(length);
  expect(f.history.state!.position).not.toHaveProperty('scrollTop');
  const files = f.files as typeof f.files & { openFile(path: string, kind: string): void }; files.openFile('other.ts', 'file'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const reads = f.fetcher.mock.calls.length;
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe('file.ts'); expect(reader.firstElementChild).toBe(preview); expect(reader.scrollTop).toBe(600);
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); expect(reader.querySelector('.workspace-anchor')!.id).toBe('L1'); expect((f.document.querySelector('.workspace-address input') as HTMLInputElement).value).toBe('file.ts:1'); expect(reader.scrollTop).toBe(100);
  (f.document.querySelector('.navigation-forward') as HTMLElement).click(); expect(reader.querySelector('.workspace-anchor')!.id).toBe('L2'); expect(reader.scrollTop).toBe(200);
  (f.document.querySelector('.navigation-forward') as HTMLElement).click(); expect(f.history.state!.route.tab?.path).toBe('other.ts'); expect(f.fetcher.mock.calls).toHaveLength(reads); f.document.body.replaceChildren();
});

test("highlights a caret or one whole line, but keeps partial and multiline selections clear of line highlights while annotating", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  const html = '<pre class="code"><code>'+[1,2,3,4,5].map(n =>
    `<span class="line" id="L${n}"><a class="line-number" href="#L${n}">${n}</a><span class="line-text">${n === 5 ? '' : `Line ${n}`}</span></span>`).join('')+'</code></pre>';
  const f = client(null,"",workspace+"&task=task-a&pane=files&entry=example.ts#L2",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[]};
    if (url.searchParams.get("api") === "file") return {html};
    return {entries:[],total:0,totalPages:1,groups:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    const app = document.querySelector<HTMLElement & {
      sessions:{images(id:string):unknown[]};
      filesPanel:{selectPreviewLines(first:HTMLElement,last:HTMLElement):void;placePreviewCaret(event:MouseEvent):void};
      annotations:{openEditor(entry:{content:HTMLElement;range:Range;codeRows:{source:HTMLElement;range:Range;text:string}[]}):void;cancel():void};
    }>("agentbot-workspace")!;
    const content = app.querySelector<HTMLElement>(".content-body")!;
    const highlighted = () => [...content.querySelectorAll("[id].workspace-anchor")].map(row => row.id);
    await vi.waitFor(() => expect(highlighted()).toEqual(["L2"]));
    const highlightedGutter = () => content.querySelectorAll(".workspace-code-gutter .workspace-anchor").length;
    expect(highlightedGutter()).toBe(1);
    const source = (n:number) => content.querySelector<HTMLElement>(`#L${n} .line-text`)!;
    const rect = {left:40,top:40,right:120,bottom:60,width:80,height:20};
    Object.defineProperties(content,{clientWidth:{value:600},clientHeight:{value:400},clientLeft:{value:0},clientTop:{value:0},
      getBoundingClientRect:{value:() => ({...rect,left:0,top:0})}});
    Object.defineProperties(document.documentElement,{clientWidth:{value:1280},clientHeight:{value:800}});
    for (const number of [1,3,4,5]) {
      Object.defineProperty(source(number),"getBoundingClientRect",{value:() => rect});
      Object.defineProperty(source(number).parentElement!,"getBoundingClientRect",{value:() => rect});
    }
    const actions = app.querySelector<HTMLElement>(".workspace-selection-actions")!;
    Object.defineProperty(actions,"getBoundingClientRect",{value:() => ({width:56,height:28})});
    const first = source(3).firstChild!, last = source(4).firstChild!;
    const selected = {commonAncestorContainer:content as Node,startContainer:first,endContainer:last,startOffset:0,endOffset:6};
    const range = {...selected,intersectsNode:(node:Node) => node === source(3) || node === source(4),
      cloneRange:() => {
        let text = "";
        return {...selected,selectNodeContents(node:Node) { text = node.textContent ?? ""; },setStart() {},setEnd() {},toString:() => text};
      },toString:():string => range.startContainer === range.endContainer ? "Line 3".slice(0,range.endOffset) : "Line 3\nLine 4"};
    window.getSelection = () => ({isCollapsed:false,rangeCount:1,getRangeAt:() => range,focusNode:range.endContainer,
      setBaseAndExtent() {},toString:() => range.toString()} as unknown as Selection);
    document.dispatchEvent(new window.Event("selectionchange"));
    expect(highlighted()).toEqual([]);
    expect(highlightedGutter()).toBe(0);
    expect(content.classList.contains("workspace-line-selection")).toBe(false);

    app.filesPanel.selectPreviewLines(source(3).parentElement!,source(4).parentElement!);
    document.dispatchEvent(new window.Event("selectionchange"));
    expect(highlighted()).toEqual([]);
    expect(highlightedGutter()).toBe(0);
    expect(content.classList.contains("workspace-line-selection")).toBe(false);

    const selection = window.getSelection;
    const part = (n:number) => ({source:source(n),text:source(n).textContent!,range:{getBoundingClientRect:()=>rect} as Range});
    app.annotations.openEditor({content,range:range as unknown as Range,codeRows:[part(3),part(4)]});
    window.getSelection = () => ({isCollapsed:true,rangeCount:0} as Selection);
    document.dispatchEvent(new window.Event("selectionchange"));
    expect(highlighted()).toEqual([]);
    expect(highlightedGutter()).toBe(0);
    app.annotations.cancel();
    expect(highlighted()).toEqual(["L4"]);

    window.getSelection = selection;
    range.commonAncestorContainer = range.endContainer = first;
    range.endOffset = 4;
    document.dispatchEvent(new window.Event("selectionchange"));
    expect(highlighted()).toEqual([]);
    range.endOffset = 6;
    document.dispatchEvent(new window.Event("selectionchange"));
    expect(highlighted()).toEqual(["L3"]);
    expect(highlightedGutter()).toBe(1);
    expect(content.classList.contains("workspace-line-selection")).toBe(true);

    window.getSelection = () => ({isCollapsed:true,rangeCount:0,removeAllRanges(){},addRange(){}} as unknown as Selection);
    let lineSource = source(1);
    const lineRange = {get startContainer() { return lineSource; },startOffset:0,get endContainer() { return lineSource; },endOffset:0,
      selectNodeContents() {},setEnd() {},cloneRange:() => lineRange,toString:() => lineSource.textContent,getBoundingClientRect:() => rect};
    vi.spyOn(document,"createRange").mockReturnValue(lineRange as unknown as Range);
    content.scrollTop = 100;
    content.querySelector<HTMLElement>('.workspace-code-gutter [href="#L1"]')!.click();
    expect(content.scrollTop).toBe(100);
    expect(highlighted()).toEqual(["L1"]);
    expect(highlightedGutter()).toBe(1);
    expect(content.classList.contains("workspace-line-selection")).toBe(false);
    expect(actions.hidden).toBe(false);
    actions.querySelector<HTMLButtonElement>(".workspace-add-reference")!.click();
    expect(app.sessions.images(task.id)).toMatchObject([{reference:{line:"1",quote:"Line 1",wholeLines:true}}]);

    lineSource = source(5);
    const blankGutter = content.querySelector<HTMLElement>('.workspace-code-gutter [href="#L5"]')!;
    blankGutter.click();
    expect(highlighted()).toEqual(["L5"]);
    expect(actions.hidden).toBe(false);
    actions.querySelector<HTMLButtonElement>(".workspace-add-reference")!.click();
    expect(app.sessions.images(task.id).at(-1)).toMatchObject({reference:{line:"5",quote:undefined,wholeLines:true}});
    blankGutter.click();
    actions.querySelector<HTMLButtonElement>(".workspace-annotation")!.click();
    const editor = app.querySelector<HTMLFormElement>(".workspace-annotation-editor")!;
    expect(highlighted()).toEqual(["L5"]);
    editor.querySelector("textarea")!.value = "Keep this separator";
    editor.dispatchEvent(new window.Event("submit",{cancelable:true}));
    expect(app.sessions.images(task.id).at(-1)).toMatchObject({annotation:{line:"5",quote:"",wholeLines:true,note:"Keep this separator"}});

    lineSource = source(3);
    app.filesPanel.placePreviewCaret({target:lineSource,detail:1,clientX:65,clientY:50} as unknown as MouseEvent);
    expect(highlighted()).toEqual(["L3"]);
    expect(content.querySelector(".workspace-code-gutter .workspace-anchor .line-number")?.textContent).toBe("3");
    expect(content.scrollTop).toBe(100);
  } finally { f.document.body.replaceChildren(); }
});

test("highlights words in padded Diff rows, distinguishes the caret occurrence and skips folded deletions", async () => {
  const patch = "diff --git a/file.ts b/file.ts\n@@ -1,2 +1,2 @@\n-old = commit\n+const file = commit ?? commit\n \t中文 = commit\n";
  const html = renderGitFileDiff(patch,"const file = commit ?? commit\n\t中文 = commit\n",text => highlightLines(text,"typescript"));
  const f = client(null,"file.ts",undefined,async url => ({ok:true,json:async () =>
    url.searchParams.get("api") === "file" ? {html} : {entries:[],total:0,totalPages:1}}));
  try {
    const {document} = f, highlights = new Map<string,Set<Range>>();
    await vi.waitFor(() => expect(document.querySelector(".workspace-comparison")).not.toBeNull());
    Object.defineProperty(document.defaultView!,"CSS",{value:{highlights}});
    const content = document.querySelector<HTMLElement>(".content-body")!;
    Object.defineProperty(content,"clientHeight",{value:300});
    const window = document.defaultView!, matches:Range[] = [];
    window.getComputedStyle = () => ({lineHeight:"23px"}) as CSSStyleDeclaration;
    for (const node of content.querySelectorAll(".diff-text")) {
      Object.defineProperty(node,"getBoundingClientRect",{value:() => ({left:30,top:10,height:23})});
    }
    vi.spyOn(document,"createRange").mockImplementation(() => {
      const range = {
        startContainer:document as Node, startOffset:0, endOffset:0,
        setStart(node:Node,offset:number) { this.startContainer = node; this.startOffset = offset; },
        setEnd(_node:Node,offset:number) { this.endOffset = offset; },
        getClientRects() {
          matches.push(this as unknown as Range);
          return [{left:42+this.startOffset*8,top:14,width:48,height:15}];
        },
        isPointInRange(node:Node,offset:number) { return node === this.startContainer && offset >= this.startOffset && offset <= this.endOffset; },
      };
      return range as unknown as Range;
    });
    const files = f.files as typeof f.files & {previewMatches:{word:string;paint():Promise<void>};previewCaret?:{line:Element;text:Element;range:Pick<Range,"startContainer"|"startOffset">}};
    const {previewMatches} = files;
    previewMatches.word = "commit";
    await previewMatches.paint();
    expect(matches.map(range => [
      range.startContainer.parentElement?.closest(".line")?.id,
      range.startContainer.textContent?.slice(range.startOffset,range.endOffset),
    ])).toEqual([["L1","commit"],["L1","commit"],["L2","commit"]]);
    const backgrounds = () => [...content.querySelectorAll<HTMLElement>(".preview-words")].map(node => node.style.getPropertyValue("--preview-words"));
    expect(backgrounds().join().match(/48px 23px no-repeat/gu)).toHaveLength(3);
    expect(backgrounds().join()).not.toContain("--preview-selection-fill");
    window.getSelection = () => ({
      isCollapsed:false,rangeCount:1,
      getRangeAt:() => ({commonAncestorContainer:content}),
      toString:() => "file",
    } as unknown as Selection);
    for (const index of [1,2]) {
      const {startContainer,startOffset} = matches[index]!;
      const text = startContainer.parentElement!.closest(".diff-text")!;
      files.previewCaret = {line:text.parentElement!,text,range:{startContainer,startOffset:startOffset+1}};
      await previewMatches.paint();
      expect(backgrounds()[index-1]).toContain("--preview-selection-fill");
      expect(backgrounds().join().match(/48px 23px no-repeat/gu)).toHaveLength(3);
    }
    const caret = files.previewCaret;
    delete files.previewCaret;
    await previewMatches.paint();
    expect(backgrounds()).toHaveLength(1);
    expect(backgrounds()[0]).not.toContain("--preview-selection-fill");
    files.previewCaret = caret;
    const copy = () => {
      const setData = vi.fn();
      const event = Object.assign(new window.Event("copy",{bubbles:true,cancelable:true}),{clipboardData:{setData}});
      content.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(setData.mock.calls.length > 0);
      return setData;
    };
    window.getSelection = () => ({isCollapsed:true}) as Selection;
    expect(copy()).not.toHaveBeenCalled();
    Object.defineProperty(document,"activeElement",{value:content,configurable:true});
    expect(copy()).toHaveBeenCalledWith("text/plain","commit");
    window.getSelection = () => ({isCollapsed:false}) as Selection;
    expect(copy()).not.toHaveBeenCalled();
    window.getSelection = () => ({isCollapsed:true}) as Selection;
    delete files.previewCaret;
    expect(copy()).not.toHaveBeenCalled();
    previewMatches.word = "";
    await previewMatches.paint();
    expect(backgrounds()).toEqual([]);
  } finally { f.document.body.replaceChildren(); }
});

test("keeps code matches and line styling stable while a double-click with trailing spaces is held", async () => {
  const html = '<pre class="code"><code><span class="line" id="L1"><span class="line-text">item   </span></span>'
    + '<span class="line" id="L2"><span class="line-text">item;</span></span></code></pre>';
  const f = client(null,"file.ts",undefined,async url => ({ok:true,json:async () =>
    url.searchParams.get("api") === "file" ? {html} : {entries:[],total:0,totalPages:1}}));
  try {
    const {document} = f, window = document.defaultView!, highlights = new Map<string,Set<Range>>();
    await vi.waitFor(() => expect(document.querySelector("#L1 .line-text")).not.toBeNull());
    const target = document.querySelector("#L1 .line-text")!, content = target.closest(".content-body")!;
    Object.defineProperty(window,"CSS",{value:{highlights}});
    Object.defineProperty(content,"clientHeight",{value:300});
    window.getComputedStyle = () => ({lineHeight:"23px"}) as CSSStyleDeclaration;
    for (const node of content.querySelectorAll(".line")) {
      Object.defineProperty(node,"getBoundingClientRect",{value:() => ({left:0,top:0,bottom:46,height:46})});
    }
    const makeRange = () => ({
      commonAncestorContainer:target.firstChild as Node,startOffset:0,endOffset:7,
      setStart(node:Node,offset:number) { this.commonAncestorContainer = node; this.startOffset = offset; },
      setEnd(_node:Node,offset:number) { this.endOffset = offset; },
      getClientRects() { return [{left:12,top:27,width:this.endOffset*8,height:15}]; },
      toString() { return this.commonAncestorContainer.textContent!.slice(this.startOffset,this.endOffset); },
      cloneRange() { return {...this}; },
    });
    vi.spyOn(document,"createRange").mockImplementation(() => makeRange() as unknown as Range);
    const range = makeRange();
    window.getSelection = () => ({rangeCount:1,isCollapsed:false,getRangeAt:() => range,toString:() => range.toString()} as unknown as Selection);
    const files = f.files as typeof f.files & {paintPreviewSelection():void;previewMatches:{paint():Promise<void>}};
    const down = {button:0,clientX:20,clientY:10,pointerId:1,pointerType:"mouse"};
    target.dispatchEvent(Object.assign(new window.Event("pointerdown",{bubbles:true}),down));
    target.dispatchEvent(Object.assign(new window.Event("mousedown",{bubbles:true}),down,{detail:2}));
    const check = async () => {
      files.paintPreviewSelection();
      expect(content.classList.contains("workspace-line-selection")).toBe(false);
      await files.previewMatches.paint();
      const rows = content.querySelectorAll<HTMLElement>(".preview-words");
      expect(rows).toHaveLength(2);
      for (const row of rows) expect(row.style.getPropertyValue("--preview-words")).toContain("12px 23px / 32px 23px");
    };
    await check();
    await new Promise(resolve => window.requestAnimationFrame(resolve));
    expect(range.toString()).toBe("item   ");
    await check();
    expect(target.parentElement!.style.getPropertyValue("--preview-held-word")).toContain("12px 23px / 32px 23px");
    expect(target.classList.contains("workspace-word-held")).toBe(true);
    window.dispatchEvent(Object.assign(new window.Event("pointerup"),down));
    expect(range.toString()).toBe("item");
    await check();
    expect(target.parentElement!.classList.contains("preview-held-word")).toBe(false);
    expect(target.classList.contains("workspace-word-held")).toBe(false);
    window.getSelection = () => null;
    document.dispatchEvent(new window.Event("selectionchange"));
    expect(highlights.has("workspace-word-click")).toBe(false);
    expect(target.classList.contains("workspace-word-held")).toBe(false);
  } finally { f.document.body.replaceChildren(); }
});

test("pairs brackets within the same preview string without matching across syntax boundaries", async () => {
  const source = ["const help = `", "  task restart [任务] [--force]     请求安全或立即重启", "`;",
    'const split = "[" + "]";', 'const call = run(', '  ")"', ');'].join("\n");
  const rows = highlightLines(source,"typescript");
  const html = '<pre class="code"><code>'+rows.map((row,index) => `<span class="line" id="L${index+1}"><span class="line-text">${row}</span></span>`).join('')+'</code></pre>';
  const f = client(null,"file.ts","http://localhost/workspace/token?path=/project&pane=files",async url => ({ok:true,json:async () =>
    url.searchParams.get("api") === "file" ? {html} : {entries:[],total:0,totalPages:1}}));
  try {
    const {document} = f, window = document.defaultView!, highlights = new Map<string,Set<Range>>();
    const content = f.files.querySelector<HTMLElement>(".content-body")!;
    await vi.waitFor(() => expect(content.querySelector("#L2 .hljs-string")?.textContent).toContain("[--force]"));
    Object.defineProperty(window,"CSS",{value:{highlights}});
    window.getComputedStyle = () => ({fontSize:"14px",fontFamily:"monospace",fontStyle:"normal"}) as CSSStyleDeclaration;
    window.getSelection = () => ({isCollapsed:true,removeAllRanges(){},addRange(){}} as unknown as Selection);
    const rect = {left:0,top:0,right:500,bottom:100,width:500,height:100};
    const rowBox = {...rect,top:23,bottom:46,height:23};
    const glyph = {...rect,top:26,bottom:41,height:15};
    for (const node of [content,...content.querySelectorAll('.line,.workspace-code-scroll')]) {
      Object.defineProperty(node,"getBoundingClientRect",{value:() => node.classList.contains("line") ? rowBox : rect});
      if (node.classList.contains("line")) Object.defineProperties(node,{clientTop:{value:0},scrollTop:{value:0}});
    }
    const createRange = () => {
      let start: Node = document, end: Node = document, startOffset = 0, endOffset = 0;
      return {
        get startContainer() { return start; }, get startOffset() { return startOffset; },
        setStart(node:Node,offset:number) { start = node; startOffset = offset; },
        setEnd(node:Node,offset:number) { end = node; endOffset = offset; },
        selectNodeContents(node:Node) { start = node; startOffset = 0; }, collapse() {},
        getBoundingClientRect:() => glyph,
        toString() {
          if (start === end) return (start.textContent ?? "").slice(startOffset,endOffset);
          const walker = document.createTreeWalker(start,4);
          let prefix = "";
          for (let node; (node = walker.nextNode()) && node !== end;) prefix += node.textContent;
          return prefix+(end.textContent ?? "").slice(0,endOffset);
        },
      } as unknown as Range;
    };
    vi.spyOn(document,"createRange").mockImplementation(createRange);
    const pressAt = (target:HTMLElement,node:Text,offset:number) => {
      Object.defineProperty(document,"caretPositionFromPoint",{configurable:true,value:() => ({offsetNode:node,offset})});
      target.dispatchEvent(Object.assign(new window.Event("mousedown",{bubbles:true}),{button:0,detail:1,clientX:12,clientY:10}));
      return [...(highlights.get("workspace-preview-bracket-pair") ?? [])];
    };
    const help = content.querySelector<HTMLElement>("#L2 .hljs-string")!;
    const text = help.firstChild as Text, opening = text.data.indexOf("[--force]"), closing = text.data.indexOf("]",opening);
    const pair = pressAt(help,text,closing+1);
    expect(pair.map(range => [range.toString(),range.startOffset])).toEqual([["]",closing],["[",opening]]);
    const caret = help.closest<HTMLElement>(".line")!.style;
    expect(caret.getPropertyValue("--preview-caret-height")).toBe("20px");
    expect(caret.getPropertyValue("--preview-caret-y")).toBe("1.5px");
    expect(f.files.querySelector<HTMLElement>(".workspace-preview-bracket-mark")!.style.top).toBe("34.5px");
    expect(pressAt(help,text,opening).map(range => range.toString())).toEqual(["[","]"]);
    expect([...f.files.querySelectorAll<HTMLElement>(".workspace-preview-bracket-mark")].map(mark => mark.dataset.bracket)).toEqual(["[","]"]);

    const split = content.querySelector<HTMLElement>("#L4 .hljs-string")!;
    expect(pressAt(split,split.firstChild as Text,2)).toEqual([]);
    const code = content.querySelector<HTMLElement>("#L5 .line-text")!;
    const callEnd = code.lastChild as Text;
    const codePair = pressAt(code,callEnd,callEnd.length);
    expect(codePair.map(range => [range.toString(),range.startContainer.parentElement?.closest(".line")?.id])).toEqual([["(","L5"],[")","L7"]]);
  } finally { f.document.body.replaceChildren(); }
});

test.each(["/project", "D:/project"])("line addresses display as path:line and reopen from the address bar in %s", async root => {
  const path = "apps/common/rpc-peer.h";
  const f = client(null, path, undefined, async url => ({ok:true,json:async() => {
    const api = url.searchParams.get("api");
    if (api === "address") return {exact:url.searchParams.get("entry") === path ? path : undefined,entries:[]};
    if (api === "file") return {html:'<pre class="code"><code><span class="line" id="L23"><a class="line-number" href="#L23">23</a><span class="line-text">content</span></span></code></pre>'};
    return {entries:[],total:0,totalChanges:0,page:0,totalPages:1};
  }}),root);
  try {
    const address = () => f.document.querySelector<HTMLInputElement>(".workspace-address input")!;
    await vi.waitFor(() => expect(f.document.querySelector("#L23")).not.toBeNull());
    const scrollIntoView = vi.mocked(f.document.defaultView!.HTMLElement.prototype.scrollIntoView);
    scrollIntoView.mockClear();
    const reader = f.files.querySelector<HTMLElement>(".content-body")!;
    expect(reader.querySelector('.workspace-code-scroll #L23 .line-text')?.textContent).toBe('content');
    const lineLink = reader.querySelector<HTMLElement>('.workspace-code-gutter a[href="#L23"]')!;
    reader.scrollTop = 90;
    lineLink.click();
    expect(reader.scrollTop).toBe(90);
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(reader.querySelector(".workspace-anchor")?.id).toBe("L23");
    expect(lineLink.closest('.workspace-anchor')).not.toBeNull();
    const copied = address().value;
    expect(copied).toBe(`${path}:23`);
    expect(f.history.state?.route.tab).toMatchObject({hash:"#L23"});
    f.document.querySelector<HTMLElement>(".new-tab")!.click();
    address().value = copied; submitAddress(f.document);
    await vi.waitFor(() => expect(f.document.querySelector(".workspace-anchor")?.id).toBe("L23"));
    expect(address().value).toBe(copied);
    f.document.querySelector<HTMLElement>(".new-tab")!.click();
    address().value = "localhost:8080"; submitAddress(f.document);
    await vi.waitFor(() => expect(f.history.state?.route.tab).toMatchObject({kind:"web",path:"http://localhost:8080/"}));
  } finally { f.document.body.replaceChildren(); }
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
  const enter = (value: string) => { const input = f.document.querySelector('.workspace-address input') as HTMLInputElement; input.value = value; input.dispatchEvent(new f.document.defaultView!.Event('input')); input.dispatchEvent(Object.assign(new f.document.defaultView!.Event('keydown'), { key: 'Enter' })); };
  const first = 'https://example.invalid/first', second = 'https://example.invalid/second';
  enter(first); enter(second); const frame = [...f.document.querySelectorAll<HTMLIFrameElement>('.workspace-frame')].find(frame => !frame.hidden)!;
  const input = f.document.querySelector('.workspace-address input') as HTMLInputElement; input.value = first; input.dispatchEvent(new f.document.defaultView!.Event('input'));
  (f.document.querySelector('.navigation-back') as HTMLElement).click(); enter(second);
  expect(f.history.state!.route.tab?.path).toBe(second);
  const address = f.document.querySelector('.workspace-address')!;
  expect(address.querySelector('input')!.value).toBe(second);
  expect(frame.hidden).toBe(false);
  expect(f.document.querySelectorAll('.file-tab')).toHaveLength(1);
  expect([...address.children].filter(node => node.localName === 'button')).toEqual([
    address.querySelector('.navigation-back'), address.querySelector('.navigation-forward'), address.querySelector('.toggle-file-expansion'),
  ]);
  expect(address.querySelector('input')!.nextElementSibling!.getAttribute('role')).toBe('listbox');
  f.document.body.replaceChildren();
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
  f.history.replaceState({workspace:'http://localhost/workspace/token?path=/project',index:0,route:{pane:'files',listMode:'files',view:'content',tab:{path:'file.ts',kind:'file',mode:'all'}},position:{listScrollTop:0}},'', 'http://localhost/workspace/token?path=/project&entry=file.ts');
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
  (f.document.querySelector('.navigation-forward') as HTMLElement).click(); await vi.waitFor(() => expect(files.controllers.size).toBe(0)); expect(reader.scrollTop).toBe(540); expect(reader.scrollLeft).toBe(40); expect(app.layout).toEqual(layout);
  files.openFile('first.ts','file'); await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  reader.scrollTop = 720; reader.scrollLeft = 60;
  f.history.back(); f.history.back();
  expect(f.history.state!.route.tab?.path).toBe('first.ts'); expect(reader.scrollTop).toBe(720); expect(reader.scrollLeft).toBe(60);
  expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("native history jumps leave other tab targets unchanged and saved URLs still restore the current layout", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
  files.openFile('first.ts','file'); files.openFile('second.ts','file'); files.openFile('first.ts','file'); files.openFile('second.ts','file'); await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  (f.document.querySelector('.workspace-address input') as HTMLInputElement).value = 'latest.ts'; submitAddress(f.document); await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  (f.document.querySelector('.toggle-sidebar') as HTMLElement).click(); const order = [...f.document.querySelectorAll<HTMLElement>('.file-tab')].map(row => row.dataset.key);
  f.history.go(-2); await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  expect(f.history.state!.route.tab?.path).toBe('first.ts'); expect(f.document.querySelector('.file-tab [data-tab-path="latest.ts"]')).not.toBeNull(); expect(f.document.querySelector('agentbot-workspace')!.getAttribute('data-sidebar-collapsed')).toBe('true'); expect([...f.document.querySelectorAll<HTMLElement>('.file-tab')].map(row => row.dataset.key)).toEqual(order);
  const url = f.document.defaultView!.location.href; f.document.body.replaceChildren(); const restored = client(null,'',url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.history.state!.route.tab?.path).toBe('first.ts'); expect(restored.document.querySelector('.file-tab [data-tab-path="latest.ts"]')).not.toBeNull(); expect(restored.document.querySelector('agentbot-workspace')!.getAttribute('data-sidebar-collapsed')).toBe('true'); restored.document.body.replaceChildren();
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

test("address history skips a restored default launch tab and includes explicit new tabs", async () => {
  const initial = client();
  const url = initial.location.href;
  initial.document.body.replaceChildren();
  const f = client(null,"",url,async request => ({ok:true,json:async () => {
    if (request.searchParams.get("api") === "address") return {exact:request.searchParams.get("entry"),entries:[],truncated:false};
    if (request.searchParams.get("api") === "file") return {html:"reader"};
    return {entries:[],total:0,totalChanges:0,page:0,totalPages:1};
  }}));
  try {
    const {document} = f;
    const back = document.querySelector<HTMLButtonElement>(".navigation-back")!;
    const address = document.querySelector<HTMLInputElement>(".workspace-address input")!;
    address.value = "file:///project/first.ts"; submitAddress(document);
    await vi.waitFor(() => expect(f.history.state?.route.tab?.path).toBe("first.ts"));
    expect(back.disabled).toBe(true);
    document.querySelector<HTMLButtonElement>(".new-tab")!.click();
    document.querySelector<HTMLInputElement>(".workspace-address input")!.value = "file:///project/second.ts"; submitAddress(document);
    await vi.waitFor(() => expect(f.history.state?.route.tab?.path).toBe("second.ts"));
    back.click();
    expect(f.history.state?.route.tab?.kind).toBe("new");
    back.click();
    expect(f.history.state?.route.tab?.path).toBe("first.ts");
    expect(back.disabled).toBe(true);
  } finally { f.document.body.replaceChildren(); }
});

test("sidebar buttons restore known visits on reload and ignore unknown browser and iframe history", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
  files.openFile("first.ts","file"); files.openFile("last.ts","file");
  await vi.waitFor(() => expect(files.controllers.size).toBe(0));
  f.document.defaultView!.dispatchEvent(new f.document.defaultView!.Event("pagehide"));
  const state = f.history.state!, url = f.location.href;
  f.document.body.replaceChildren();
  const restored = client(state,"",url);
  try {
    await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
    const go = vi.spyOn(restored.history,"go");
    const back = restored.files.querySelector<HTMLButtonElement>(".navigation-back")!;
    const forward = restored.files.querySelector<HTMLButtonElement>(".navigation-forward")!;
    expect(back.disabled).toBe(false); expect(forward.disabled).toBe(true);
    back.click(); expect(restored.history.state!.route.tab?.path).toBe("first.ts");
    expect(back.disabled).toBe(true); expect(forward.disabled).toBe(false);
    forward.click(); expect(restored.history.state!.route.tab?.path).toBe("last.ts");
    expect(go).not.toHaveBeenCalled();
  } finally { restored.document.body.replaceChildren(); }
  const web = client(null,"https://example.invalid/initial","http://localhost/workspace/token?path=/project&kind=web");
  try {
    await vi.waitFor(() => expect(web.files.controllers.size).toBe(0));
    expect(web.history.length).toBe(1);
    expect(web.files.querySelector<HTMLButtonElement>(".navigation-back")!.disabled).toBe(true);
    expect(web.files.querySelector<HTMLButtonElement>(".navigation-forward")!.disabled).toBe(true);
  } finally { web.document.body.replaceChildren(); }
});

test("sidebar navigation stays in the active task across pane changes, web tabs and rapid clicks", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const f = client(null,"",workspace+"&task=a&pane=chat",async url => {
    const json = (data:unknown) => ({ok:true,json:async () => data});
    if (url.pathname === base+"/session") return json({csrf:"test-grant"});
    if (url.pathname === base+"/task") {
      const id = url.searchParams.get("task");
      return json({task:{id,title:id,status:"ready",project:{name:"project",root:"/project"},workspace},turns:[]});
    }
    if (url.searchParams.get("api") === "file") return json({html:"<pre>code</pre>"});
    return json({groups:[],entries:[],total:0,totalPages:1,repository:true});
  },"/project",undefined,base);
  try {
    const app = f.document.querySelector<HTMLElement & {
      filesPanel: HTMLElement & {openFile(path:string,kind:string):void; navigationBack:HTMLButtonElement; navigationForward:HTMLButtonElement};
      sessions:{choose(id:string):Promise<void>};
    }>("agentbot-workspace")!;
    await vi.waitFor(() => expect(app.querySelector(".session-chat-header h2")?.textContent).toBe("a"));
    const first = app.filesPanel;
    first.openFile("first.ts","file"); first.openFile("https://example.invalid/web","web");
    await app.sessions.choose("b");
    const second = app.filesPanel;
    second.openFile("other.ts","file");
    expect(second.navigationBack.disabled).toBe(true);
    await app.sessions.choose("a");
    expect(app.filesPanel).toBe(first);
    expect(app.dataset.pane).toBe("chat");
    const go = vi.spyOn(f.history,"go"), index = f.history.state!.index, length = f.history.length;
    const chat = app.querySelector<HTMLElement>(".chat-body")!;
    chat.scrollTop = 130;
    for (let i=0; i<3; i++) {
      first.navigationBack.click(); first.navigationBack.click();
      expect(f.history.state!.route.tab?.path).toBe("first.ts");
      expect(first.navigationBack.disabled).toBe(true);
      first.navigationForward.click(); first.navigationForward.click();
      expect(f.history.state!.route.tab?.path).toBe("https://example.invalid/web");
      expect(first.navigationForward.disabled).toBe(true);
    }
    expect(app.filesPanel).toBe(first);
    expect(f.history.state!.route).toMatchObject({pane:"chat",task:"a"});
    expect(chat.scrollTop).toBe(130);
    expect(f.history.state!.index).toBe(index);
    expect(f.history.length).toBe(length);
    expect(go).not.toHaveBeenCalled();
    await app.sessions.choose("b");
    expect(app.filesPanel).toBe(second);
    expect(f.history.state!.route.tab?.path).toBe("other.ts");
    expect(second.navigationBack.disabled).toBe(true);
  } finally { f.document.body.replaceChildren(); }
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
  expect(f.document.querySelector(".search-path .tree-file-name")!.textContent).toBe("src/match.ts"); expect(f.fetcher.mock.calls).toHaveLength(calls);
  await vi.waitFor(() => expect(decodeURIComponent(f.document.defaultView!.location.hash)).toContain('"query":"match"'));
  input.value = ""; input.dispatchEvent(new f.document.defaultView!.Event("input")); expect(f.document.querySelector(".file-navigation")).toBe(normal); expect(src.open).toBe(true); expect(normal.querySelectorAll(".tree-file")).toHaveLength(2);
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(f.fetcher.mock.calls).toHaveLength(calls); f.document.body.replaceChildren();
});

test("layout fold buttons and widths survive a copied URL without changing navigation history", async () => {
  const f = client(null, "file.ts"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelectorAll('[role="separator"][aria-orientation="vertical"]')).toHaveLength(3);
  (f.document.querySelector(".toggle-sidebar") as HTMLElement).click(); (f.document.querySelector(".toggle-explorer") as HTMLElement).click();
  const data = JSON.parse(decodeURIComponent(f.document.defaultView!.location.hash.slice(11))); expect(data.layout).toMatchObject({ sidebarCollapsed: true, explorerCollapsed: true }); expect(f.history.length).toBe(1);
  const url = f.document.defaultView!.location.href; f.document.body.replaceChildren(); const restored = client(null, "", url);
  expect(restored.document.querySelector("agentbot-workspace")!.getAttribute("data-sidebar-collapsed")).toBe("true"); expect(restored.files.dataset.explorerCollapsed).toBe("true");
  expect(restored.document.querySelector(".toggle-explorer")!.getAttribute("aria-label")).toBe("展开文件列表"); restored.document.body.replaceChildren();
});

test("header buttons independently fold the left tasks and right file workspace without folding the file tree", async () => {
  const f = client(null,'file.ts'); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const header = f.document.querySelector('.workspace-header')!, app = f.document.querySelector('agentbot-workspace') as HTMLElement, left = header.querySelector('.toggle-sidebar') as HTMLButtonElement, right = header.querySelector('.toggle-files') as HTMLButtonElement;
  expect(header.firstElementChild).toBe(left); expect(header.lastElementChild).toBe(right); expect(left.dataset.tooltip).toBe('折叠任务侧栏'); expect(right.dataset.tooltip).toBe('折叠文件工作区'); expect(right.getAttribute('aria-pressed')).toBe('true');
  const historyLength = f.history.length; right.click(); expect(app.dataset.filesCollapsed).toBe('true'); expect(app.dataset.sidebarCollapsed).toBe('false'); expect(f.files.dataset.explorerCollapsed).toBe('false'); expect(right.dataset.tooltip).toBe('展开文件工作区'); expect(right.getAttribute('aria-pressed')).toBe('false');
  left.click(); expect(app.dataset.sidebarCollapsed).toBe('true'); expect(app.dataset.filesCollapsed).toBe('true'); right.click(); expect(app.dataset.filesCollapsed).toBe('false'); expect(app.dataset.sidebarCollapsed).toBe('true'); expect(f.files.dataset.explorerCollapsed).toBe('false'); expect(f.history.length).toBe(historyLength); f.document.body.replaceChildren();
});

test("expands the file workspace beside the explorer toggle and restores chat without reopening the file", async () => {
  const f = client(null,"file.ts");
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const app = f.document.querySelector<HTMLElement>("agentbot-workspace")!;
    const expand = app.querySelector<HTMLButtonElement>(".workspace-view-actions .toggle-file-expansion")!;
    const preview = f.files.querySelector(".content-body")!.firstChild;
    const historyLength = f.history.length, requests = f.fetcher.mock.calls.length;
    expect(expand.nextElementSibling?.matches(".toggle-explorer")).toBe(true);
    expect(expand.getAttribute("aria-pressed")).toBe("false");
    expand.click();
    expect(app.dataset.chatCollapsed).toBe("true");
    expect(app.dataset.filesCollapsed).toBe("false");
    expect(expand.getAttribute("aria-label")).toBe("恢复聊天栏");
    expect(JSON.parse(decodeURIComponent(f.location.hash.slice(11))).layout.chatCollapsed).toBe(true);
    expand.click();
    expect(app.dataset.chatCollapsed).toBe("false");
    expect(expand.getAttribute("aria-label")).toBe("展开文件区");
    expect(f.files.querySelector(".content-body")!.firstChild).toBe(preview);
    expect(f.fetcher.mock.calls).toHaveLength(requests);
    expect(f.history.length).toBe(historyLength);
    expand.click();
    app.querySelector<HTMLButtonElement>(".toggle-files")!.click();
    expect(app.dataset.chatCollapsed).toBe("false");
    expect(app.dataset.filesCollapsed).toBe("true");
    expect(app.dataset.pane).toBe("chat");
  } finally { f.document.body.replaceChildren(); }
});

test("keeps the current workspace pane visible across wide and medium layouts", async () => {
  const appBase = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = { id: "resize-task", title: "Resize task", project: { name: "project", root: "/project" }, workspace };
  const f = client(null, "file.ts", workspace + "&task=resize-task&pane=files", async url => ({ok:true,json:async () => {
    if (url.pathname === appBase + "/session") return { csrf:"test-grant" };
    if (url.pathname === appBase + "/tasks") return { groups:[] };
    if (url.pathname === appBase + "/task") return { task, turns:[] };
    if (url.searchParams.get("api") === "file") return { html:"<pre>File preview</pre>" };
    return { entries:[], total:0, page:0, totalPages:1 };
  }}), "/project", undefined, appBase);
  try {
    const { document } = f, window = document.defaultView!;
    const app = document.querySelector<HTMLElement>("agentbot-workspace")!;
    const resize = (width: number) => {
      Object.defineProperty(window,"innerWidth",{value:width,configurable:true});
      window.dispatchEvent(new window.Event("resize"));
    };
    const chat = app.querySelector<HTMLButtonElement>('.workspace-nav [data-pane="chat"]')!;
    const files = app.querySelector<HTMLButtonElement>('.workspace-nav [data-pane="files"]')!;
    await vi.waitFor(() => expect(app.dataset.hasTask).toBe("true"));
    await vi.waitFor(() => expect(f.files.querySelector(".content-body pre")?.textContent).toBe("File preview"));
    const preview = f.files.querySelector(".content-body pre");
    const historyLength = f.history.length;
    expect(app.dataset.pane).toBe("files");
    expect(app.dataset.filesCollapsed).toBe("false");

    resize(950);
    expect(app.dataset.pane).toBe("chat");
    expect(chat.getAttribute("aria-pressed")).toBe("true");
    await vi.waitFor(() => expect(f.history.state?.route.pane).toBe("chat"));
    resize(951);
    expect(app.dataset.pane).toBe("chat");
    expect(app.dataset.filesCollapsed).toBe("false");
    app.querySelector<HTMLButtonElement>(".toggle-files")!.click();
    resize(850);
    expect(app.dataset.pane).toBe("chat");
    expect(app.dataset.filesCollapsed).toBe("true");
    expect(f.history.length).toBe(historyLength);

    files.click();
    const filesHistoryLength = f.history.length;
    resize(1280);
    expect(app.dataset.pane).toBe("files");
    expect(files.getAttribute("aria-pressed")).toBe("true");
    expect(app.dataset.filesCollapsed).toBe("false");
    expect(f.files.querySelector(".content-body pre")).toBe(preview);
    expect(f.history.length).toBe(filesHistoryLength);

    app.querySelector<HTMLButtonElement>(".toggle-file-expansion")!.click();
    resize(850);
    expect(app.dataset.pane).toBe("files");
    chat.click();
    resize(1280);
    expect(app.dataset.pane).toBe("chat");
    expect(app.dataset.chatCollapsed).toBe("false");
  } finally { f.document.body.replaceChildren(); }
});

test.each([[390,800],[850,430]])("swipes between adjacent panes while keeping the file preview at %i×%i", async (width,height) => {
  const f = client(null,"file.ts","http://localhost/workspace/token?path=/project&pane=files",undefined,"/project",undefined,undefined,undefined,true,undefined,width);
  try {
    const {document} = f, window = document.defaultView!;
    Object.defineProperty(window,"innerHeight",{value:height,configurable:true});
    const app = document.querySelector<HTMLElement>("agentbot-workspace")!;
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const preview = f.files.querySelector<HTMLElement>(".content-body pre")!;
    const chat = app.querySelector("workspace-chat")!, tasks = app.querySelector("workspace-task-list")!;
    const touch = (target:Element,type:string,x:number,y:number,count = 1,timeStamp?:number) => {
      const point = {identifier:1,clientX:x,clientY:y};
      const event = Object.assign(new window.Event(type,{bubbles:true,cancelable:true}),{
        touches:type === "touchend" || type === "touchcancel" ? [] : Array(count).fill(point),changedTouches:[point],
      });
      if (timeStamp !== undefined) Object.defineProperty(event,"timeStamp",{value:timeStamp});
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const swipe = (target:Element,dx:number,dy = 0,start = width/2) => {
      touch(target,"touchstart",start,200);
      const claimed = touch(target,"touchmove",start+dx/2,200+dy/2);
      const switched = touch(target,"touchend",start+dx,200+dy);
      return [claimed,switched];
    };
    expect(swipe(preview,-115)).toEqual([false,false]);
    expect(swipe(preview,90,112)).toEqual([false,false]);
    expect(swipe(preview,0,-115)).toEqual([false,false]);
    expect(swipe(preview,115,0,5)).toEqual([false,false]);
    expect(swipe(preview,36)).toEqual([true,false]);
    expect(app.dataset.pane).toBe("files");

    Object.defineProperties(preview,{clientWidth:{value:200},scrollWidth:{value:400}});
    window.getComputedStyle = node => ({overflowX:node === preview ? "auto" : "visible"} as CSSStyleDeclaration);
    preview.scrollLeft = 80;
    expect(swipe(preview,115)).toEqual([false,false]);
    touch(preview,"touchstart",100,200);
    expect(touch(preview,"touchmove",125,200)).toBe(false);
    preview.scrollLeft = 0;
    expect(touch(preview,"touchmove",190,200)).toBe(false);
    expect(touch(preview,"touchend",215,200)).toBe(false);
    touch(preview,"touchstart",100,200);
    touch(preview,"touchmove",155,200);
    touch(preview,"touchcancel",155,200);
    expect(touch(preview,"touchend",215,200)).toBe(false);
    touch(preview,"touchstart",100,200);
    touch(preview,"touchmove",155,200,2);
    expect(touch(preview,"touchend",215,200)).toBe(false);
    expect(app.dataset.pane).toBe("files");

    expect(swipe(preview,90,105)).toEqual([true,true]);
    expect(app.dataset.pane).toBe("chat");
    expect(f.history.state?.route).toMatchObject({pane:"chat",tab:{path:"file.ts"}});
    const input = document.createElement("textarea"); chat.append(input);
    expect(swipe(input,115)).toEqual([false,false]);
    expect(swipe(chat,115)).toEqual([true,true]);
    if (width <= 650) {
      expect(app.dataset.pane).toBe("tasks");
      expect(swipe(tasks,115)).toEqual([false,false]);
      expect(swipe(tasks,-115)).toEqual([true,true]);
    } else {
      expect(app.dataset.pane).toBe("chat");
      expect(app.dataset.taskSidebar).toBe("pinned");
      app.querySelector<HTMLButtonElement>(".toggle-sidebar")!.click();
    }
    const shortSwipe = (duration:number) => {
      touch(chat,"touchstart",200,200,1,1000);
      expect(touch(chat,"touchmove",180,177)).toBe(true);
      return touch(chat,"touchend",156,150,1,1000+duration);
    };
    expect(shortSwipe(350)).toBe(false);
    expect(app.dataset.pane).toBe("chat");
    expect(shortSwipe(60)).toBe(true);
    expect(app.dataset.pane).toBe("files");
    expect(f.files.querySelector(".content-body pre")).toBe(preview);
    f.history.back();
    expect(app.dataset.pane).toBe("chat");

    Object.defineProperty(window,"innerWidth",{value:850,configurable:true});
    Object.defineProperty(window,"innerHeight",{value:720,configurable:true});
    expect(swipe(chat,-115,0,425)).toEqual([false,false]);
    expect(app.dataset.pane).toBe("chat");
  } finally { f.document.body.replaceChildren(); }
});

test.each([[390,844],[850,430]])("prepares an empty file pane before swiping it onscreen without saving a cancelled preview at %i×%i", async (width,height) => {
  const f = client(null,"","http://localhost/workspace/token?path=/project&pane=chat",undefined,"/project",undefined,undefined,undefined,true,undefined,width);
  try {
    const {document} = f, window = document.defaultView!;
    Object.defineProperty(window,"innerHeight",{value:height,configurable:true});
    const app = document.querySelector<HTMLElement>("agentbot-workspace")!;
    const chat = app.querySelector<HTMLElement>("workspace-chat")!;
    const files = f.files as typeof f.files & {tabs:Map<string,unknown>;views:Map<string,unknown>;recentTabs:string[]};
    await vi.waitFor(() => expect(files.controllers.size).toBe(0));
    const initialUrl = f.location.href, initialState = structuredClone(f.history.state), historyLength = f.history.length;
    const requests = f.fetcher.mock.calls.length;
    const navigation = files.querySelector(".file-navigation");
    const frame = () => new Promise(resolve => window.requestAnimationFrame(resolve));
    const finishes:Array<() => void> = [];
    const animate = () => {
      let finish!:() => void, reject!:() => void;
      const finished = new Promise<void>((resolve,fail) => { finish = resolve; reject = fail; });
      finishes.push(finish);
      return {finished,cancel:reject};
    };
    for (const panel of [chat,files]) Object.defineProperty(panel,"animate",{value:animate});
    const touch = (type:string,x:number,timeStamp = 1000) => {
      const point = {identifier:1,clientX:x,clientY:150};
      const ended = type === "touchend" || type === "touchcancel";
      const event = Object.assign(new window.Event(type,{bubbles:true,cancelable:true}),{touches:ended ? [] : [point],changedTouches:[point]});
      Object.defineProperty(event,"timeStamp",{value:timeStamp}); chat.dispatchEvent(event);
    };
    const finish = async () => { finishes.splice(0).forEach(resolve => resolve()); await frame(); };
    const expectPreview = () => {
      expect(app.dataset.pane).toBe("chat");
      expect(files.dataset.paneSwipePanel).toBe("incoming");
      expect(files.dataset.view).toBe("content");
      expect(files.querySelector(".workspace-launchpad")).not.toBeNull();
      expect(files.hasAttribute("inert")).toBe(true);
      expect(files.tabs.size).toBe(1);
      window.dispatchEvent(new window.Event("beforeunload"));
      expect(f.location.href).toBe(initialUrl);
      expect(f.history.state).toEqual(initialState);
      expect(f.history.length).toBe(historyLength);
      expect(f.fetcher.mock.calls).toHaveLength(requests);
    };
    for (const cancellation of ["touchcancel","short","resize"]) {
      touch("touchstart",200); touch("touchmove",180);
      expectPreview();
      if (cancellation === "touchcancel") touch("touchcancel",180);
      else if (cancellation === "short") { touch("touchend",176,1400); expectPreview(); await finish(); }
      else {
        Object.defineProperty(window,"innerWidth",{value:width+1,configurable:true});
        window.dispatchEvent(new window.Event("resize"));
        Object.defineProperty(window,"innerWidth",{value:width,configurable:true});
        window.dispatchEvent(new window.Event("resize"));
      }
      expect(app.dataset.paneSwipe).toBeUndefined();
      expect(app.dataset.pane).toBe("chat");
      expect(files.dataset.view).toBe("list");
      expect(files.querySelector(".workspace-launchpad")).toBeNull();
      expect(files.tabs.size).toBe(0);
      expect(files.views.size).toBe(0);
      expect(files.recentTabs).toEqual([]);
      expect(files.querySelector(".file-navigation")).toBe(navigation);
      expect(f.location.href).toBe(initialUrl);
      expect(f.history.length).toBe(historyLength);
    }
    touch("touchstart",200); touch("touchmove",100); touch("touchend",90,1400);
    expect(app.dataset.paneSwipe).toBe("settling"); expectPreview();
    await finish();
    expect(app.dataset.pane).toBe("files");
    expect(files.dataset.view).toBe("content");
    expect(files.querySelector(".workspace-launchpad")).not.toBeNull();
    expect(files.tabs.size).toBe(1);
    expect(files.views.size).toBe(1);
    expect(files.hasAttribute("inert")).toBe(false);
    expect(f.history.length).toBe(historyLength+1);
    expect(f.history.state?.route).toMatchObject({pane:"files",view:"content",tab:{kind:"new"}});
    expect(f.history.pushState.mock.calls.at(-1)?.[0].index).toBe((initialState?.index ?? 0)+1);
  } finally { f.document.body.replaceChildren(); }
});

test("drags the real panes together, completes or resets the motion, and skips animation for reduced motion", async () => {
  const f = client(null,"file.ts","http://localhost/workspace/token?path=/project&pane=files",undefined,"/project",undefined,undefined,undefined,true,undefined,390);
  try {
    const {document} = f, window = document.defaultView!;
    const app = document.querySelector<HTMLElement>("agentbot-workspace")!;
    const chat = app.querySelector<HTMLElement>("workspace-chat")!;
    const tasks = app.querySelector<HTMLElement>("workspace-task-list")!;
    const files = f.files;
    await vi.waitFor(() => expect(files.controllers.size).toBe(0));
    const preview = files.querySelector(".content-body pre");
    expect(preview).not.toBeNull();
    const frame = () => new Promise(resolve => window.requestAnimationFrame(resolve));
    const touch = (target:Element,type:string,x:number) => {
      const point = {identifier:1,clientX:x,clientY:150};
      const ended = type === "touchend" || type === "touchcancel";
      const event = Object.assign(new window.Event(type,{bubbles:true,cancelable:true}),{touches:ended ? [] : [point],changedTouches:[point]});
      target.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const animations: Array<{frames:Keyframe[];finish():void;cancel:ReturnType<typeof vi.fn>}> = [];
    const animate = vi.fn((frames:Keyframe[]) => {
      let finish!: () => void, reject!: () => void;
      const finished = new Promise<void>((resolve,fail) => { finish = resolve; reject = fail; });
      const cancel = vi.fn(reject);
      animations.push({frames,finish,cancel});
      return {finished,cancel};
    });
    for (const panel of [chat,tasks,files]) Object.defineProperty(panel,"animate",{value:animate});
    const transform = (panel:HTMLElement) => panel.style.getPropertyValue("transform");
    const move = (target:Element,x:number) => touch(target,"touchmove",x);
    const finish = () => { for (const animation of animations.slice(-2)) animation.finish(); };
    const nav = (pane:string) => app.querySelector<HTMLButtonElement>(`.workspace-nav [data-pane=${pane}]`)!;

    const history = f.history.length;
    touch(preview!,"touchstart",100);
    expect(move(preview!,132)).toBe(true);
    expect(app.dataset.paneSwipe).toBe("dragging");
    expect(transform(files)).toBe("translate3d(32px,0,0)");
    expect(transform(chat)).toBe("translate3d(-358px,0,0)");
    expect(chat.hasAttribute("inert")).toBe(true);
    expect(nav("files").getAttribute("aria-pressed")).toBe("true");
    move(preview!,180);
    move(preview!,192);
    await frame();
    expect(transform(files)).toBe("translate3d(92px,0,0)");
    expect(transform(chat)).toBe("translate3d(-298px,0,0)");
    expect(touch(preview!,"touchend",200)).toBe(true);
    expect(app.dataset.paneSwipe).toBe("settling");
    expect(f.history.length).toBe(history);
    expect(animations.slice(-2).map(animation => animation.frames.map(key => key.transform))).toEqual([
      ["translate3d(100px,0,0)","translate3d(390px,0,0)"],
      ["translate3d(-290px,0,0)","translate3d(0px,0,0)"],
    ]);
    // A second gesture starts on the layout while both moving panes ignore pointer events.
    const layout = app.querySelector(".workspace-layout")!;
    Object.defineProperty(document,"elementFromPoint",{value:() => chat,configurable:true});
    touch(layout,"touchstart",200);
    await frame();
    expect(app.dataset.pane).toBe("chat");
    expect(f.history.length).toBe(history+1);
    expect(app.dataset.paneSwipe).toBeUndefined();
    expect(chat.hasAttribute("inert")).toBe(false);
    expect(transform(files)).toBeFalsy();
    expect(transform(chat)).toBeFalsy();

    expect(move(layout,176)).toBe(true);
    touch(layout,"touchend",170);
    expect(app.dataset.paneSwipe).toBe("settling");
    expect(animations.slice(-2).map(animation => animation.frames.at(-1)?.transform)).toEqual([
      "translate3d(0px,0,0)","translate3d(390px,0,0)",
    ]);
    finish(); await frame();
    expect(app.dataset.pane).toBe("chat");
    expect(f.history.length).toBe(history+1);
    expect(files.querySelector(".content-body pre")).toBe(preview);

    touch(chat,"touchstart",200); move(chat,290); touch(chat,"touchend",300);
    const cancelled = animations.slice(-2);
    Object.defineProperty(window,"innerHeight",{value:735,configurable:true});
    window.dispatchEvent(new window.Event("resize")); await frame();
    expect(app.dataset.paneSwipe).toBe("settling");
    Object.defineProperty(window,"innerWidth",{value:400,configurable:true});
    window.dispatchEvent(new window.Event("resize")); await frame();
    expect(cancelled.every(animation => animation.cancel.mock.calls.length === 1)).toBe(true);
    expect(app.dataset.paneSwipe).toBeUndefined();
    expect(tasks.hasAttribute("inert")).toBe(false);
    expect(app.dataset.pane).toBe("chat");

    nav("files").click();
    touch(preview!,"touchstart",100); move(preview!,180); touch(preview!,"touchend",200);
    expect(app.dataset.paneSwipe).toBe("settling");
    nav("files").click();
    await frame();
    expect(app.dataset.paneSwipe).toBeUndefined();
    expect(app.dataset.pane).toBe("files");
    expect(files.dataset.view).toBe("list");
    nav("chat").click();

    Object.defineProperty(window,"matchMedia",{value:(query:string) => ({matches:query === "(prefers-reduced-motion: reduce)"}),configurable:true});
    const count = animations.length;
    touch(chat,"touchstart",200); move(chat,290);
    expect(transform(chat)).toBeFalsy();
    touch(chat,"touchend",300);
    expect(app.dataset.pane).toBe("tasks");
    expect(animations.length).toBe(count);
  } finally { f.document.body.replaceChildren(); }
});

test("medium task links open a collapsible sidebar beside chat and never a standalone task pane", async () => {
  const base = "/workspace";
  const hash = encodeURIComponent(JSON.stringify({v:1,layout:{sidebar:362.546875}}));
  const storage = new Map([["agentbot-workspace-medium-task-sidebar-width","306"]]);
  const f = client(null,"",`http://localhost${base}?pane=tasks#workspace=${hash}`,async url => ({
    ok:true,json:async () => url.pathname === base+"/session" ? {csrf:"test-grant"} : {groups:[]},
  }),"",storage,base,undefined,false,undefined,900);
  try {
    const app = f.document.querySelector<HTMLElement>("agentbot-workspace")!;
    const toggle = app.querySelector<HTMLButtonElement>(".toggle-sidebar")!;
    const select = (pane:string) => app.querySelector<HTMLButtonElement>(`.workspace-nav [data-pane=${pane}]`)!.click();
    const resize = (width:number) => {
      const window = f.document.defaultView!;
      Object.defineProperty(window,"innerWidth",{value:width,configurable:true});
      window.dispatchEvent(new window.Event("resize"));
    };
    expect(app.dataset.pane).toBe("chat");
    expect(app.dataset.taskSidebar).toBe("pinned");
    expect(app.querySelector<HTMLElement>("workspace-task-list")!.style.getPropertyValue("--task-sidebar-width")).toBe("306px");
    expect(f.location.pathname + f.location.search).toBe("/workspace");
    expect(f.history.state?.route.pane).toBe("chat");
    expect(storage.get("agentbot-workspace-medium-task-sidebar")).toBe("true");
    await vi.waitFor(() => expect(app.querySelector(".session-new-task")).not.toBeNull());
    expect(app.querySelector(".session-chat-header h2")?.textContent).toBe("新建任务");
    select("chat");
    toggle.click();
    expect(app.dataset.taskSidebar).toBe("closed");
    expect(storage.get("agentbot-workspace-medium-task-sidebar")).toBe("false");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(app.hasAttribute("data-task-overlay")).toBe(true);
    toggle.click();
    expect(app.dataset.taskSidebar).toBe("pinned");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(app.hasAttribute("data-task-overlay")).toBe(false);
    select("files");
    toggle.click();
    select("tasks");
    expect(app.dataset.pane).toBe("files");
    expect(app.dataset.taskSidebar).toBe("pinned");
    resize(650);
    select("tasks");
    expect(app.dataset.pane).toBe("tasks");
    resize(651);
    expect(app.dataset.pane).toBe("chat");
    expect(app.dataset.taskSidebar).toBe("pinned");
    toggle.click();
    expect(app.dataset.taskSidebar).toBe("closed");
    f.history.back();
    expect(app.dataset.pane).toBe("files");
    f.history.forward();
    expect(app.dataset.pane).not.toBe("tasks");
  } finally { f.document.body.replaceChildren(); }
});

test("medium layout previews, resizes, and pins tasks while retaining chat and files", async () => {
  const storage = new Map<string, string>();
  const f = client(null,"file.ts",undefined,undefined,"/project",storage);
  const width = (document: Document) => {
    const window = document.defaultView!;
    Object.defineProperty(window,"innerWidth",{value:850,configurable:true});
    window.dispatchEvent(new window.Event("resize"));
  };
  try {
    const {document} = f;
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    width(document);
    const app = document.querySelector<HTMLElement>("agentbot-workspace")!;
    const tasks = document.querySelector<HTMLElement>("workspace-task-list")!;
    const splitter = document.querySelector<HTMLElement>('.workspace-layout > [data-panel=sidebar]')!;
    const left = document.querySelector<HTMLButtonElement>(".toggle-sidebar")!;
    const files = document.querySelector<HTMLButtonElement>('.workspace-nav [data-pane=files]')!;
    const chat = document.querySelector<HTMLButtonElement>('.workspace-nav [data-pane=chat]')!;
    expect(document.querySelector(".workspace-header")?.firstElementChild).toBe(left);
    expect(left.getAttribute("aria-controls")).toBe(tasks.id);
    expect(chat.nextElementSibling).toBe(files);
    chat.click();
    expect(app.dataset.pane).toBe("chat");
    left.onpointerenter!({pointerType:"mouse"} as PointerEvent);
    expect(app.dataset.taskSidebar).toBe("preview");
    expect(left.getAttribute("aria-expanded")).toBe("true");
    expect(left.getAttribute("aria-pressed")).toBe("false");
    left.onpointerleave!({pointerType:"mouse"} as PointerEvent);
    await vi.waitFor(() => expect(app.dataset.taskSidebar).toBe("closed"));
    left.onpointerenter!({pointerType:"mouse"} as PointerEvent);
    splitter.setPointerCapture = vi.fn();
    tasks.getBoundingClientRect = () => ({width:Number(splitter.getAttribute("aria-valuenow"))}) as DOMRect;
    const window = document.defaultView!;
    const pointer = (target: EventTarget,type: string,clientX: number) =>
      target.dispatchEvent(Object.assign(new window.Event(type),{button:0,pointerId:1,clientX}));
    expect(splitter.getAttribute("aria-valuenow")).toBe("255");
    pointer(splitter,"pointerdown",255);
    await vi.waitFor(() => expect(splitter.classList.contains("is-dragging")).toBe(true));
    pointer(window,"pointermove",520);
    await vi.waitFor(() => expect(splitter.getAttribute("aria-valuenow")).toBe("400"));
    pointer(window,"pointermove",315);
    expect(app.dataset.taskSidebar).toBe("preview");
    pointer(window,"pointerup",315);
    expect(splitter.classList.contains("is-dragging")).toBe(false);
    expect(splitter.getAttribute("aria-valuenow")).toBe("315");
    expect(tasks.style.getPropertyValue("--task-sidebar-width")).toBe("315px");
    left.click();
    expect(app.dataset.taskSidebar).toBe("pinned");
    files.click();
    expect(app.dataset.pane).toBe("files");
    expect(files.getAttribute("aria-label")).toBe("文件与改动列表");
    expect(files.getAttribute("aria-pressed")).toBe("true");
    expect(f.history.state?.route.tab?.path).toBe("file.ts");
    chat.click();
    expect(app.dataset.pane).toBe("chat");
    expect(chat.getAttribute("aria-pressed")).toBe("true");
    expect(app.dataset.taskSidebar).toBe("pinned");
    expect(document.querySelector("workspace-task-list")).toBe(tasks);
    expect(document.querySelector("workspace-files")).toBe(f.files);

    const reopened = client(null,"",undefined,undefined,"/project",storage);
    try {
      width(reopened.document);
      const panel = reopened.document.querySelector<HTMLElement>("agentbot-workspace")!;
      expect(panel.dataset.taskSidebar).toBe("pinned");
      expect(panel.querySelector<HTMLElement>("workspace-task-list")!.style.getPropertyValue("--task-sidebar-width")).toBe("315px");
      reopened.document.querySelector<HTMLButtonElement>(".toggle-sidebar")!.click();
      expect(panel.dataset.taskSidebar).toBe("closed");
    } finally { reopened.document.body.replaceChildren(); }
  } finally { f.document.body.replaceChildren(); }
});

test("a folded wide task sidebar previews over the layout and pins at its preview width", async () => {
  const storage = new Map([["agentbot-workspace-medium-task-sidebar","true"]]);
  const f = client(null,"file.ts",undefined,undefined,"/project",storage);
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const app = document.querySelector<HTMLElement>("agentbot-workspace")!;
    const layout = app.querySelector<HTMLElement>(".workspace-layout")!;
    const tasks = app.querySelector<HTMLElement>("workspace-task-list")!;
    const splitter = layout.querySelector<HTMLElement>("[data-panel=sidebar]")!;
    const toggle = app.querySelector<HTMLButtonElement>(".toggle-sidebar")!;
    const hover = (pointerType = "mouse") => toggle.onpointerenter!({pointerType} as PointerEvent);
    hover();
    expect(app.dataset.taskSidebar).toBe("closed");
    toggle.click();
    const tracks = layout.style.gridTemplateColumns, historyLength = f.history.length;
    expect(app.dataset.sidebarCollapsed).toBe("true");
    hover("touch");
    expect(app.dataset.taskSidebar).toBe("closed");
    hover();
    expect(app.dataset.taskSidebar).toBe("preview");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(toggle.getAttribute("aria-pressed")).toBe("false");
    expect(layout.style.gridTemplateColumns).toBe(tracks);
    toggle.onpointerleave!({pointerType:"mouse"} as PointerEvent);
    await vi.waitFor(() => expect(app.dataset.taskSidebar).toBe("closed"));
    hover();
    window.dispatchEvent(Object.assign(new window.Event("keydown"),{key:"Escape"}));
    expect(app.dataset.taskSidebar).toBe("closed");
    hover();
    splitter.setPointerCapture = vi.fn();
    const width = Number(splitter.getAttribute("aria-valuenow"));
    tasks.getBoundingClientRect = () => ({width:Number(splitter.getAttribute("aria-valuenow"))}) as DOMRect;
    const pointer = (target: EventTarget,type: string,clientX: number) =>
      target.dispatchEvent(Object.assign(new window.Event(type),{button:0,pointerId:1,clientX}));
    pointer(splitter,"pointerdown",width);
    pointer(window,"pointermove",width+48);
    pointer(window,"pointerup",width+48);
    expect(tasks.style.getPropertyValue("--task-sidebar-width")).toBe((width+48)+"px");
    expect(layout.style.gridTemplateColumns).toBe(tracks);
    toggle.click();
    expect(app.dataset.sidebarCollapsed).toBe("false");
    expect(app.hasAttribute("data-task-overlay")).toBe(false);
    expect(layout.style.gridTemplateColumns).toMatch(new RegExp(`^${width+48}px 1px`));
    expect(toggle.getAttribute("aria-pressed")).toBe("true");
    expect(storage.get("agentbot-workspace-medium-task-sidebar")).toBe("true");
    expect(f.history.length).toBe(historyLength);
  } finally { f.document.body.replaceChildren(); }
});

test("the header theme button switches color schemes and saves the preference across workspaces", () => {
  const storage = new Map<string, string>();
  const first = client(null, "", undefined, undefined, "/project", storage);
  try {
    const { document } = first, button = document.querySelector<HTMLButtonElement>(".workspace-header .toggle-theme")!;
    expect(document.documentElement.dataset.workspaceTheme).toBe("light");
    expect(button.getAttribute("aria-label")).toBe("切换到深色模式");
    button.click();
    expect(document.documentElement.dataset.workspaceTheme).toBe("dark");
    expect(button.getAttribute("aria-label")).toBe("切换到浅色模式");
  } finally { first.document.body.replaceChildren(); }

  const second = client(null, "", undefined, undefined, "/other-project", storage);
  try {
    const { document } = second;
    expect(document.documentElement.dataset.workspaceTheme).toBe("dark");
    document.querySelector<HTMLButtonElement>(".toggle-theme")!.click();
    expect(document.documentElement.dataset.workspaceTheme).toBe("light");
  } finally { second.document.body.replaceChildren(); }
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
  expect(f.document.querySelector('.workspace-notice')!.textContent).toContain('面板折叠状态无效'); expect(f.document.querySelector('agentbot-workspace')!.getAttribute('data-files-collapsed')).toBe('false'); expect(f.history.state!.route.tab?.kind).toBe('new'); f.document.body.replaceChildren();
});

test.each(["file","diff","new"])("a collapsed %s explorer previews on mouse hover without persisting the overlay", async kind => {
  const f = client(null,"","http://localhost/workspace/token?path=/project&entry=file.ts&kind="+(kind === "new" ? "file" : kind));
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const button = f.files.querySelector<HTMLButtonElement>(".toggle-explorer")!;
    const pane = f.files.querySelector<HTMLElement>(".file-explorer")!;
    const hover = (pointerType = "mouse") => button.onpointerenter!({pointerType} as PointerEvent);
    const preview = () => f.files.hasAttribute("data-explorer-preview");
    hover();
    expect(preview()).toBe(false);
    if (kind === "new") f.files.querySelector<HTMLButtonElement>(".new-tab")!.click();
    else button.click();
    const main = f.files.querySelector<HTMLElement>(".file-main")!;
    const reader = main.querySelector<HTMLElement>(".content-body")!;
    const originalStyle = main.getAttribute("style");
    reader.scrollTop = 125;
    const url = window.location.href, requests = f.fetcher.mock.calls.length;
    hover("touch");
    expect(preview()).toBe(false);
    hover();
    expect(preview()).toBe(true);
    expect(pane.style.width).toMatch(/px$/);
    expect(main.getAttribute("style")).toBe(originalStyle);
    expect(reader.scrollTop).toBe(125);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(button.getAttribute("aria-pressed")).toBe("false");
    button.onpointerleave!({pointerType:"mouse"} as PointerEvent);
    pane.onpointerenter!({pointerType:"mouse"} as PointerEvent);
    await new Promise(resolve => setTimeout(resolve,180));
    expect(preview()).toBe(true);
    pane.onpointerleave!({pointerType:"mouse"} as PointerEvent);
    await vi.waitFor(() => expect(preview()).toBe(false));
    expect(reader.scrollTop).toBe(125);
    expect(window.location.href).toBe(url);
    expect(f.fetcher.mock.calls).toHaveLength(requests);
    hover();
    window.dispatchEvent(Object.assign(new window.Event("keydown"),{key:"Escape"}));
    expect(preview()).toBe(false);
    hover();
    button.click();
    expect(preview()).toBe(false);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(button.getAttribute("aria-expanded")).toBe("true");
    button.click();
    Object.defineProperty(window,"innerWidth",{value:390,configurable:true});
    hover();
    expect(preview()).toBe(false);
  } finally { f.files.closest("agentbot-workspace")?.remove(); }
});

test.each(["ts","md"])("pinning the floating explorer preserves the reading position in a %s preview", async extension => {
  const markdown = extension === "md";
  const rows = markdown
    ? '<div class="markdown-body"><p id="before">Long paragraph</p><p id="reading">Current paragraph</p></div>'
    : '<pre class="code"><code><span class="line" id="L1"><span class="line-text">long line</span></span><span class="line" id="L2"><span class="line-text">current line</span></span></code></pre>';
  const f = client(null,`file.${extension}`,undefined,async url => ({ok:true,json:async () =>
    url.searchParams.get("api") === "file" ? {html:rows,canTogglePreview:markdown} : {entries:[],total:0}}));
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const button = f.files.querySelector<HTMLButtonElement>(".toggle-explorer")!;
    const reader = f.files.querySelector<HTMLElement>(".content-body")!;
    const first = reader.querySelector<HTMLElement>(markdown ? "#before" : "#L1")!;
    const reading = reader.querySelector<HTMLElement>(markdown ? "#reading" : "#L2")!;
    const viewportTop = 100;
    // Pinning narrows the preview enough for the first row to wrap once more.
    const firstHeight = () => f.files.dataset.explorerCollapsed === "true" ? 120 : 143;
    const bounds = (top:number,height:number) => ({top,bottom:top+height,height} as DOMRect);
    Object.defineProperty(reader,"clientHeight",{value:350});
    reader.getBoundingClientRect = () => bounds(viewportTop,350);
    first.getBoundingClientRect = () => bounds(viewportTop-reader.scrollTop,firstHeight());
    reading.getBoundingClientRect = () => bounds(viewportTop+firstHeight()-reader.scrollTop,23);

    button.click();
    reader.scrollTop = 125;
    button.onpointerenter!({pointerType:"mouse"} as PointerEvent);
    expect(f.files.hasAttribute("data-explorer-preview")).toBe(true);
    expect(reader.scrollTop).toBe(125);
    const readingTop = reading.getBoundingClientRect().top;
    button.click();
    expect(f.files.hasAttribute("data-explorer-preview")).toBe(false);
    expect(button.getAttribute("aria-pressed")).toBe("true");
    expect(reader.scrollTop).toBe(148);
    expect(reading.getBoundingClientRect().top).toBe(readingTop);

    button.click();
    expect(reader.scrollTop).toBe(125);
    expect(reading.getBoundingClientRect().top).toBe(readingTop);
  } finally { f.files.closest("agentbot-workspace")?.remove(); }
});

test.each(["file", "diff"])("the explorer toggle belongs to the %s toolbar, not the tab strip, and survives cached switches", async kind => {
  const f = client(null, "", "http://localhost/workspace/token?path=/project&entry=file.ts&kind=" + kind); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const button = f.document.querySelector(".toggle-explorer") as HTMLButtonElement, toolbar = f.document.querySelector(".content-toolbar")!;
  expect(button.closest(".content-toolbar")).toBe(toolbar); expect(f.document.querySelector(".tab-actions .toggle-explorer")).toBeNull(); expect(f.document.querySelectorAll(".tab-actions button")).toHaveLength(1);
  expect(f.files.dataset.fileTab).toBe("true"); expect(f.files.dataset.specialTab).toBe("false");
  const preview = f.document.querySelector(".content-body")!.firstElementChild, requests = f.fetcher.mock.calls.length; button.click(); expect(f.files.dataset.explorerCollapsed).toBe("true");
  (f.document.querySelector(".new-tab") as HTMLElement).click(); expect(f.document.querySelector(".toggle-explorer")).toBe(button); expect(f.files.dataset.fileTab).toBe("false"); expect(f.files.dataset.specialTab).toBe("true");
  expect(button.dataset.tooltip).toBe("展开文件列表");
  const savedUrl = f.document.defaultView!.location.href;
  const original = [...f.document.querySelectorAll(".file-tab [role=tab]")].find(node => node.getAttribute("data-tab-path") === "file.ts") as HTMLElement; original.click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector(".toggle-explorer")).toBe(button); expect(button.dataset.tooltip).toBe("展开文件列表"); expect(f.files.dataset.explorerCollapsed).toBe("true");
  expect(f.document.querySelector(".content-body")!.firstElementChild).toBe(preview); expect(f.fetcher.mock.calls).toHaveLength(requests);
  button.click(); expect(f.files.dataset.explorerCollapsed).toBe("false"); f.document.body.replaceChildren();
  const restored = client(null, "", savedUrl); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.files.dataset.specialTab).toBe("true"); expect(restored.document.querySelector(".toggle-explorer")?.getAttribute("aria-label")).toBe("展开文件列表");
  (restored.document.querySelector('.file-tab [data-tab-path="file.ts"]') as HTMLElement).click(); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelector(".content-toolbar .toggle-explorer")!.getAttribute("aria-label")).toBe("展开文件列表"); restored.document.body.replaceChildren();
});

test.each([[1280,800,"content"],[850,800,"content"],[390,800,"list"],[850,430,"list"]])(
  "opens the file browser from a new tab at %s × %s", async (width,height,view) => {
    const f = client();
    try {
      await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
      const window = f.document.defaultView!;
      Object.defineProperty(window,"innerWidth",{value:width,configurable:true});
      Object.defineProperty(window,"innerHeight",{value:height,configurable:true});
      const launch = f.document.querySelector<HTMLButtonElement>('[data-launch="file"]')!;
      const explorer = f.document.querySelector<HTMLButtonElement>(".toggle-explorer")!;
      const newKey = f.document.querySelector<HTMLElement>(".file-tab.is-active")!.dataset.key;
      expect(explorer.previousElementSibling?.matches(".toggle-file-expansion")).toBe(true);
      expect(explorer.getAttribute("aria-pressed")).toBe("false");
      if (view === "content") {
        explorer.click();
        expect(f.files.dataset.launcherExplorer).toBe("true");
        explorer.click();
        expect(f.files.dataset.launcherExplorer).toBe("false");
      }
      launch.click();
      expect(f.files.dataset.view).toBe(view);
      expect(f.files.dataset.launcherExplorer).toBe(String(view === "content"));
      expect(f.files.dataset.explorerCollapsed).toBe("false");
      f.document.querySelector<HTMLButtonElement>(".tree-file")!.click();
      await vi.waitFor(() => expect(f.history.state?.route.tab?.kind).toBe("file"));
      expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
      expect(f.document.querySelector<HTMLElement>(".file-tab.is-active")!.dataset.key).toBe(newKey);
    } finally { f.document.body.replaceChildren(); }
  },
);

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
  (f.document.querySelector('.file-tab [data-tab-path="file.ts"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector(".content-toolbar .toggle-explorer")!.getAttribute("aria-label")).toBe("展开文件列表"); expect(f.files.dataset.fileTab).toBe("true"); f.document.body.replaceChildren();
});

test.each([1280,390])("closing the last file tab collapses the workspace and reopening shows a new tab at %s px", async width => {
  const f = client(null,"file.ts",undefined,undefined,"/project",undefined,undefined,undefined,false,undefined,width);
  try {
    const {document} = f;
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const app = document.querySelector<HTMLElement>("agentbot-workspace")!;
    document.querySelector<HTMLButtonElement>(".close-tab")!.click();
    expect(app.dataset.filesCollapsed).toBe("true");
    expect(app.dataset.pane).toBe("chat");
    expect(f.history.state!.route.tab).toBeNull();
    expect(f.files.querySelectorAll(".file-tab")).toHaveLength(0);
    const toggle = width > 950 ? ".toggle-files" : ".workspace-nav [data-pane=files]";
    document.querySelector<HTMLButtonElement>(toggle)!.click();
    expect(app.dataset.filesCollapsed).toBe("false");
    expect(f.history.state!.route.tab?.kind).toBe("new");
    expect(f.files.querySelectorAll('.file-tab[data-kind=new]')).toHaveLength(1);
    expect(f.files.querySelector('.workspace-launchpad [data-launch=terminal]')).not.toBeNull();
    expect(f.fetcher.mock.calls.some(([url]) => url.searchParams.get("api") === "terminal")).toBe(false);
    document.querySelector<HTMLButtonElement>(".close-tab")!.click();
    expect(app.dataset.filesCollapsed).toBe("true");
    expect(f.history.state!.route.tab).toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test("locate is the last file-list control, is disabled for non-file tabs and keeps the active preview and reading position", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const locate = f.document.querySelector(".locate-current-file") as HTMLButtonElement; expect(locate.nextElementSibling).toBeNull();
  expect(locate.disabled).toBe(true); expect(locate.getAttribute("aria-label")).toBe("在列表中定位当前文件");
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const content = f.document.querySelector(".content-body") as HTMLElement, preview = content.firstElementChild; content.scrollTop = 430;
  const requests = f.fetcher.mock.calls.length; locate.click(); await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false));
  expect(f.fetcher.mock.calls).toHaveLength(requests); expect(content.firstElementChild).toBe(preview); expect(content.scrollTop).toBe(430);
  expect(f.document.querySelector('.tree-file[aria-current="true"]')).not.toBeNull(); expect(f.document.defaultView!.HTMLElement.prototype.focus).toHaveBeenCalledWith({ preventScroll: true });
  const length = f.history.length; locate.click(); await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false)); expect(f.history.length).toBe(length);
  (f.document.querySelector(".new-tab") as HTMLElement).click(); expect(locate.disabled).toBe(true); expect(f.document.querySelector('[aria-current="true"]')).toBeNull(); f.document.body.replaceChildren();
});

test("locate follows paginated parent directories and leaves, centers only the tree and persists the expanded path", async ({onTestFinished}) => {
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
  Object.defineProperty(navigation,"clientHeight",{value:600});
  content.scrollTop = 410; const preview = content.firstElementChild;
  const bounds = vi.spyOn(f.document.defaultView!.HTMLElement.prototype,"getBoundingClientRect").mockImplementation(function(this: HTMLElement) {
    return { top: this === navigation ? 20 : this.dataset.filePath === target ? 1000 : 0, height: 40 } as DOMRect;
  });
  onTestFinished(() => { bounds.mockRestore(); });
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

test("locate temporarily shows the tree without losing the filter or refetching Windows paths", async () => {
  const nodes = [{ name: "Src", path: "Src", directory: true }, { name: "Target.ts", path: "Src/Target.ts", directory: false }];
  const f = client(null, "SRC/TARGET.ts", undefined, async url => ({ ok: true, json: async () => url.searchParams.get("api") === "tree" ? { entries: nodes.slice(0, 1), preloaded: nodes, total: 1, page: 0, totalPages: 1 } : url.searchParams.get("api") === "changes" ? { entries: [], total: 0, totalChanges: 0, page: 0, totalPages: 1 } : { html: "preview" } }), String.fromCharCode(68, 58, 92) + "project");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const input = f.document.querySelector(".file-search input") as HTMLInputElement; input.value = "no-match"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
  await vi.waitFor(() => expect(f.document.querySelector(".file-navigation")!.textContent).toContain("没有匹配"));
  const count = f.fetcher.mock.calls.length, locate = f.document.querySelector(".locate-current-file") as HTMLButtonElement; locate.click();
  await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false));
  expect(input.value).toBe("no-match");
  expect(f.document.querySelector<HTMLElement>(".project-search-resume")!.hidden).toBe(false);
  expect(f.fetcher.mock.calls).toHaveLength(count);
  expect(f.document.querySelector('.tree-file[data-file-path="Src/Target.ts"]')!.getAttribute("aria-current")).toBe("true"); expect(f.document.querySelector('.reveal-message')!.hasAttribute("hidden")).toBe(true);
  await vi.waitFor(() => expect([...f.storage.values()].join('')).toContain('"expanded":["Src"]')); expect(decodeURIComponent(f.document.defaultView!.location.hash)).not.toContain('"expanded"'); f.document.body.replaceChildren();
});

test("locate reports directory failures over the preview and can retry a deleted Diff from either tree", async () => {
  let fail = true;
  const f = client(null, "", "http://localhost/workspace/token?path=/project&entry=gone/file.ts&kind=diff&mode=staged#L42", async url => {
    if (url.searchParams.get("api") === "diff") return { ok: true, json: async () => ({ html: "diff preview", canViewFile: false }) };
    if (url.searchParams.get("entry") === "gone" && fail) return { ok: false, json: async () => ({ error: "permission denied" }) };
    return { ok: true, json: async () => ({ entries: url.searchParams.get("api") === "tree" ? [] : url.searchParams.get("entry") === "gone" ? [{ path: "gone/file.ts", name: "file.ts", directory: false, index: "D", worktree: " " }] : [{ path: "gone", name: "gone", directory: true, changes: 1 }], total: 1, totalChanges: 1, page: 0, totalPages: 1 }) };
  });
  const locate = f.document.querySelector<HTMLButtonElement>(".locate-current-file")!;
  const content = f.document.querySelector(".content-body")!, toast = f.document.querySelector<HTMLElement>(".workspace-reveal-toast")!;
  await vi.waitFor(() => expect(locate.disabled).toBe(false));
  const preview = content.firstElementChild;
  try {
    expect(toast.hidden).toBe(true);
    await (f.files as unknown as {revealCurrentFile():Promise<void>}).revealCurrentFile();
    expect(toast.parentElement).toBe(content.parentElement);
    expect(toast.hidden).toBe(false);
    expect(toast.textContent).toContain("gone/file.ts:42");
    expect(toast.textContent).toContain("permission denied");
    await vi.waitFor(() => expect(toast.hidden).toBe(true),{timeout:3500});
    fail = false;
    locate.click();
    await vi.waitFor(() => expect(f.document.querySelector('.change-file[aria-current="true"]')).not.toBeNull());
    expect(f.history.state!.route).toMatchObject({ listMode: "changes", tab: { kind: "diff", mode: "staged" } });
    expect(content.firstElementChild).toBe(preview);
    expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "diff")).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
});

test.each([["file","changes",".change-file"],["diff","files",".tree-file"]])("locates a %s preview in the selected %s list and preserves the line", async (kind,list,row) => {
  const f = client(null,"",`http://localhost/workspace/token?path=/project&entry=file.ts&kind=${kind}&list=${list}#L42`);
  const locate = f.document.querySelector<HTMLButtonElement>(".locate-current-file")!;
  try {
    f.document.querySelector<HTMLButtonElement>(`[data-list=${list}]`)!.click();
    await vi.waitFor(() => expect(locate.disabled).toBe(false));
    const preview = f.document.querySelector(".content-body")!.firstElementChild;
    locate.click();
    await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false));
    expect(f.document.querySelector(`.file-navigation ${row}[aria-current=true]`)?.getAttribute("data-file-path")).toBe("file.ts");
    expect(f.document.querySelector<HTMLInputElement>(".workspace-address input")?.value).toBe("file.ts:42");
    expect(f.document.querySelector(".content-body")!.firstElementChild).toBe(preview);
    expect(f.history.state!.route).toMatchObject({listMode:list,tab:{kind}});
  } finally { f.document.body.replaceChildren(); }
});

test("locates a historical file in its own commit when it is absent from both live trees", async () => {
  const commit = "a".repeat(40), file = "old/removed.ts";
  const f = client(null,"",`http://localhost/workspace/token?path=/project&entry=${file}&kind=diff&commit=${commit}#D8`,async url => ({ok:true,json:async () => {
    switch (url.searchParams.get("api")) {
      case "diff": return {html:'<pre class="code"><code><span id="D8" class="line">Old line</span></code></pre>'};
      case "git-graph": return {commits:[],more:false};
      case "commit-files": return {files:[{path:file,status:"D"}]};
      default: return {entries:[],total:0,totalChanges:0,page:0,totalPages:1};
    }
  }}));
  const locate = f.document.querySelector<HTMLButtonElement>(".locate-current-file")!;
  try {
    await vi.waitFor(() => expect(locate.disabled).toBe(false));
    const preview = f.document.querySelector(".content-body")!.firstElementChild;
    locate.click();
    await vi.waitFor(() => expect(locate.hasAttribute("aria-busy")).toBe(false));
    expect(f.document.querySelector(`.git-graph-commit[data-commit=${commit}] .git-graph-file[aria-current=true]`)?.getAttribute("data-commit-file-path")).toBe(file);
    expect(f.document.querySelector<HTMLInputElement>(".workspace-address input")?.value).toBe(file+"#D8");
    expect(f.document.querySelector(".content-body")!.firstElementChild).toBe(preview);
    expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "commit-files")).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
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
  const layout = f.document.querySelector<HTMLElement>(".workspace-layout")!;
  Object.defineProperty(f.document.querySelector("workspace-task-list"), "getBoundingClientRect", { value: () => ({ width: 200 }) });
  separator.setPointerCapture = vi.fn();
  const pointer = (target: EventTarget, type: string, pointerId: number, clientX = 200) => target.dispatchEvent(Object.assign(new window.Event(type), { button: 0, pointerId, clientX }));
  pointer(separator, "pointerdown", 7);
  expect(separator.setPointerCapture).toHaveBeenCalledWith(7); expect(separator.classList.contains("is-dragging")).toBe(true); expect(app.classList.contains("is-resizing")).toBe(true);
  const sidebarTrack = () => layout.style.gridTemplateColumns.split(" ")[0];
  const before = sidebarTrack();
  pointer(window, "pointermove", 8, 900);
  pointer(window, "pointermove", 7, 210); pointer(window, "pointermove", 7, 220);
  expect(sidebarTrack()).toBe(before);
  await vi.waitFor(() => expect(sidebarTrack()).toBe("220px"));
  pointer(window, "pointermove", 7, 235);
  pointer(window, "pointerup", 8); expect(separator.classList.contains("is-dragging")).toBe(true);
  pointer(window, "pointerup", 7); expect(separator.classList.contains("is-dragging")).toBe(false); expect(app.classList.contains("is-resizing")).toBe(false);
  expect(sidebarTrack()).toBe("235px");
  expect(JSON.parse(decodeURIComponent(window.location.hash.slice(11))).layout.sidebar).toBe(235); expect(f.history.length).toBe(1);
  pointer(separator, "pointerdown", 7); pointer(window, "pointercancel", 7); expect(separator.classList.contains("is-dragging")).toBe(false);
  pointer(separator, "pointerdown", 7); f.document.body.replaceChildren(); expect(separator.classList.contains("is-dragging")).toBe(false);
});

test("chat resize updates the column while dragging and saves the final width on release", async () => {
  const f = client();
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const window = f.document.defaultView!, layout = f.document.querySelector<HTMLElement>(".workspace-layout")!;
    const chat = layout.querySelector<HTMLElement>("workspace-chat")!;
    const separator = layout.querySelector<HTMLElement>('.workspace-separator[data-panel="chat"]')!;
    const width = () => Number.parseFloat(layout.style.gridTemplateColumns.split(" ")[2]!);
    chat.getBoundingClientRect = () => ({width:width()}) as DOMRect;
    separator.setPointerCapture = vi.fn();
    const pointer = (target: EventTarget,type: string,clientX: number) =>
      target.dispatchEvent(Object.assign(new window.Event(type),{button:0,pointerId:7,clientX,buttons:type === "lostpointercapture" ? 0 : 1}));
    const before = width(), max = Number(separator.getAttribute("aria-valuemax"));
    const historyLength = f.history.length;
    pointer(separator,"pointerdown",400);
    expect(f.document.querySelector(".workspace-resize-shield")).not.toBeNull();
    expect(f.document.querySelector("agentbot-workspace")!.classList.contains("is-resizing")).toBe(false);
    pointer(window,"pointermove",430); pointer(window,"pointermove",440);
    await vi.waitFor(() => expect(width()).toBe(before+40));
    expect(layout.style.getPropertyValue("--chat-size")).toBe("");
    expect(separator.style.transform).toBe("");
    pointer(window,"pointermove",450);
    pointer(separator,"lostpointercapture",460); pointer(window,"pointerup",460);
    expect(width()).toBe(before+60);
    expect(separator.style.transform).toBe("");
    expect(f.document.querySelector(".workspace-resize-shield")).toBeNull();
    expect(JSON.parse(decodeURIComponent(window.location.hash.slice(11))).layout.chat).toBe(before+60);
    expect(f.history.length).toBe(historyLength);

    pointer(separator,"pointerdown",460); pointer(window,"pointermove",4_000);
    await vi.waitFor(() => expect(Math.round(width())).toBe(max));
    const clamped = width();
    pointer(window,"pointermove",400);
    pointer(window,"pointercancel",4_000);
    expect(width()).toBe(clamped);
    expect(f.document.querySelector(".workspace-resize-shield")).toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test("updates scoped CSS rules for panel widths and releases the sheet when the workspace is removed", () => {
  const f = client();
  const { document } = f, window = document.defaultView!;
  class PanelSheet {
    cssRules: {selectorText:string; style:CSSStyleDeclaration}[] = [];
    replaceSync(text: string) {
      this.cssRules = text.split("\n").map(rule => ({
        selectorText:rule.slice(0,rule.indexOf("{")).trim(),
        style:document.createElement("div").style,
      }));
    }
  }
  Object.defineProperty(window,"CSSStyleSheet",{value:PanelSheet,configurable:true});
  document.adoptedStyleSheets = [];
  const grid = document.querySelector<HTMLElement>(".workspace-layout")!;
  const app = document.querySelector("agentbot-workspace") as HTMLElement & {
    panelSizing?: unknown;
    createPanelSizing(layout: HTMLElement): unknown;
    applyLayout(options: {sizingOnly: boolean; layoutWidth: number; fileWidth: number}): void;
  };
  const explorer = f.files.querySelector<HTMLElement>(".file-explorer")!;
  const inlineStyle = [grid.getAttribute("style"),explorer.getAttribute("style")];
  try {
    app.panelSizing = app.createPanelSizing(grid);
    app.applyLayout({sizingOnly:true,layoutWidth:1280,fileWidth:650});
    const [sheet] = document.adoptedStyleSheets as unknown as PanelSheet[];
    expect(sheet!.cssRules[0]!.selectorText).toContain(grid.dataset.panelSizing);
    expect(sheet!.cssRules[0]!.style.getPropertyValue("grid-template-columns")).toContain("minmax(0,1fr)");
    expect(sheet!.cssRules[1]!.style.getPropertyValue("width")).toBe("208px");
    expect([grid.getAttribute("style"),explorer.getAttribute("style")]).toEqual(inlineStyle);
  } finally { document.body.replaceChildren(); }
  expect(document.adoptedStyleSheets).toHaveLength(0);
});

test("keeps the outgoing file tree interactive until the change tree is ready", async () => {
  let finish!: (value: WorkspaceResponse) => void;
  const f = client(null,"",undefined,async url => {
    if (url.searchParams.get("api") === "changes" && url.searchParams.has("page")) {
      return new Promise<WorkspaceResponse>(resolve => { finish = resolve; });
    }
    return {ok:true,json:async()=>({entries:[{name:"main.ts",path:"main.ts",directory:false}],total:1,page:0,totalPages:1})};
  });
  try {
    const get = (selector:string) => f.document.querySelector<HTMLElement>(selector)!;
    await vi.waitFor(() => expect(get(".tree-file")).not.toBeNull());
    const row = get(".tree-file"), open = vi.fn();
    Object.assign(f.files,{openListFile:open});
    get('[data-list="changes"]').click();
    expect(get(".tree-file")).toBe(row);
    row.click();
    expect(open.mock.calls[0]?.slice(0,2)).toEqual(["main.ts","files"]);
    finish({ok:true,json:async()=>({entries:[],total:0,totalChanges:0,repository:true,page:0,totalPages:1})});
    await vi.waitFor(() => expect(get(".file-navigation").textContent).toContain("没有尚未提交的改动"));
    get('[data-list="files"]').click();
    expect(get(".tree-file")).toBe(row);
  } finally { f.document.body.replaceChildren(); }
});

test("project search keeps visible paths clickable and updates matching rows in place on list switches", async () => {
  const rows = ["main.ts","main.test.ts"].map(name => ({name,path:name,directory:false}));
  const pending: ((value: WorkspaceResponse) => void)[] = [];
  const f = client(null,"",undefined,async url => {
    const changes = url.searchParams.get("api") === "changes";
    if (changes && url.searchParams.has("query")) return new Promise<WorkspaceResponse>(resolve => pending.push(resolve));
    return {ok:true,json:async()=>({entries:changes ? [] : rows,total:changes ? 0 : 2,totalChanges:1,repository:true,page:0,totalPages:1})};
  });
  const get = (selector:string) => f.document.querySelector<HTMLElement>(selector)!;
  const result = {ok:true,json:async()=>({entries:[{...rows[0],worktree:"M"}]})};
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const input = get(".project-search-field input") as HTMLInputElement;
    input.value = "main"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
    await vi.waitFor(() => expect(f.document.querySelectorAll(".search-path")).toHaveLength(2));
    const row = get('.search-path[data-file-path="main.ts"]'), open = vi.fn();
    Object.assign(f.files,{openListFile:open});
    const Event = f.document.defaultView!.Event;
    row.dispatchEvent(Object.assign(new Event("click",{bubbles:true,cancelable:true}),{ctrlKey:true}));
    get('.search-path[data-file-path="main.test.ts"]').dispatchEvent(Object.assign(new Event("click",{bubbles:true,cancelable:true}),{shiftKey:true}));
    expect(f.document.querySelectorAll(".search-path[aria-pressed=true]")).toHaveLength(2);
    expect(open).not.toHaveBeenCalled();
    get('[data-list="changes"]').click();
    expect(get(".search-path")).toBe(row);
    expect(get(".search-results-bar").textContent).toContain("2 个文件");
    row.click();
    expect(open.mock.calls[0]?.slice(0,2)).toEqual(["main.ts","files"]);
    get('[data-list="files"]').click();
    pending.shift()!(result);
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(f.document.querySelectorAll(".search-path")).toHaveLength(2);
    get('[data-list="changes"]').click();
    pending.shift()!(result);
    await vi.waitFor(() => expect(get(".change-file.search-path")).toBe(row));
    expect(f.document.querySelectorAll(".search-path")).toHaveLength(1);
    row.click();
    expect(open.mock.calls[1]?.slice(0,2)).toEqual(["main.ts","changes"]);
    get('[data-list="files"]').click();
    expect(get(".tree-file.search-path")).toBe(row);
    expect(f.document.querySelectorAll(".search-path")).toHaveLength(2);
    get(".project-search-browse").click();
    get('[data-list="changes"]').click();
    get(".project-search-resume").click();
    expect(get(".change-file.search-path").dataset.filePath).toBe("main.ts");
  } finally { f.document.body.replaceChildren(); }
});

test("project search displays the first batch of changed lines without an empty intermediate list", async () => {
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const batch = (path:string) => JSON.stringify({type:"row",row:{path,line:1,text:"foo",ranges:[[0,3]],offset:0}})+"\n";
  const f = client(null,"",undefined,async url => {
    if (url.searchParams.get("api") === "search") return url.searchParams.get("kind") === "changes"
      ? new Response(new ReadableStream<Uint8Array>({start(controller) { stream = controller; }}))
      : new Response(batch("file.ts")+'{"type":"done"}\n');
    return {ok:true,json:async()=>({entries:[],total:0,totalChanges:0,page:0,totalPages:1,repository:true})};
  });
  try {
    const get = (selector:string) => f.document.querySelector<HTMLElement>(selector)!;
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    get(".project-search-mode").click();
    const input = get(".project-search-field input") as HTMLInputElement;
    input.value = "foo"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
    input.dispatchEvent(Object.assign(new f.document.defaultView!.Event("keydown"),{key:"Enter"}));
    await vi.waitFor(() => expect(get(".search-hit")).not.toBeNull());
    const hit = get(".search-hit");
    get('[data-list="changes"]').click();
    expect(get(".search-hit")).toBe(hit);
    stream.enqueue(new TextEncoder().encode(batch("diff.ts")));
    await vi.waitFor(() => expect(get(".search-added")?.textContent).toContain("foo"));
    const first = get(".search-hit");
    stream.enqueue(new TextEncoder().encode(batch("more.ts")+'{"type":"done"}\n'));
    stream.close();
    await vi.waitFor(() => expect(f.document.querySelectorAll(".search-added")).toHaveLength(2));
    expect(get(".search-hit")).toBe(first);
    get('[data-list="files"]').click();
    expect(get(".search-hit")).toBe(hit);
  } finally { f.document.body.replaceChildren(); }
});

test("shares path searches between files and changes even when switching before debounce", async () => {
  const f = client(null,"",undefined,async url => {
    const changes = url.searchParams.get("api") === "changes";
    const entry = {name:"monitor.ts",path:changes ? "changed/monitor.ts" : "all/monitor.ts",directory:false};
    return {ok:true,json:async()=>({entries:[entry],preloaded:[entry],total:1,totalChanges:1,page:0,totalPages:1,repository:true})};
  });
  const get = (selector:string) => f.document.querySelector<HTMLElement>(selector)!;
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const input = get(".project-search-field input") as HTMLInputElement;
    input.value = "monitor"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
    get('[data-list="changes"]').click();
    expect(input.value).toBe("monitor");
    await vi.waitFor(() => expect(get(".search-path")?.textContent).toContain("changed/monitor.ts"));
    get('[data-list="files"]').click();
    await vi.waitFor(() => expect(get(".search-path")?.textContent).toContain("all/monitor.ts"));
    get(".project-search-browse").click();
    get('[data-list="changes"]').click();
    expect(get(".project-search-resume").textContent).toContain("monitor");
    get(".project-search-resume").click();
    expect(get(".search-path").textContent).toContain("changed/monitor.ts");
    get(".project-search-clear").click();
    get('[data-list="files"]').click();
    expect(input.value).toBe("");
    expect(get(".search-results-bar")).toBeNull();
  } finally { f.document.body.replaceChildren(); }
});

test("project search shares content options in both directions but keeps results scoped to each list", async () => {
  const f = client(null,"",undefined,async url => {
    if (url.searchParams.get("api") === "search") {
      const row = {path:url.searchParams.get("kind")+".ts",line:2,text:"foo",ranges:[[0,3]],offset:0};
      return new Response(JSON.stringify({type:"row",row})+"\n"+JSON.stringify({type:"done"})+"\n");
    }
    return {ok:true,json:async()=>({entries:[],total:0,totalChanges:0,page:0,totalPages:1,repository:true})};
  });
  const get = (selector:string) => f.document.querySelector<HTMLElement>(selector)!;
  const fill = (selector:string,value:string) => {
    const input = get(selector) as HTMLInputElement;
    input.value = value; input.dispatchEvent(new f.document.defaultView!.Event("input")); return input;
  };
  const searches = () => f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "search")
    .map(([url]) => Object.fromEntries(url.searchParams));
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    get(".project-search-mode").click();
    for (const key of ["matchCase","wholeWord","regex"]) get('.project-search-options [data-key="'+key+'"]').click();
    get(".project-search-advanced").click();
    const include = fill('[aria-label="包含路径"]',"**/*.ts"), exclude = fill('[aria-label="排除路径"]',"tests/");
    fill(".project-search-field input","f");
    get('[data-list="changes"]').click();
    expect(get(".search-results-bar").textContent).toContain("按 Enter");
    expect(searches()).toHaveLength(0);
    const input = fill(".project-search-field input","foo");
    input.dispatchEvent(Object.assign(new f.document.defaultView!.Event("keydown"),{key:"Enter"}));
    await vi.waitFor(() => expect(get(".search-group")?.textContent).toContain("changes.ts"));
    const changes = get(".search-group");
    get('[data-list="files"]').click();
    expect(input.placeholder).toBe("搜索文件内容");
    expect(input.value).toBe("foo");
    expect(get(".project-search-filters").hidden).toBe(false);
    expect([include.value,exclude.value]).toEqual(["**/*.ts","tests/"]);
    await vi.waitFor(() => expect(get(".search-group")?.textContent).toContain("content.ts"));
    get('[data-list="changes"]').click();
    expect(input.placeholder).toBe("搜索增删行");
    expect(get(".search-group")).toBe(changes);
    const options = {query:"foo",matchCase:"1",wholeWord:"1",regex:"1",include:"**/*.ts",exclude:"tests/"};
    expect(searches()).toMatchObject([{...options,kind:"changes"},{...options,kind:"content"}]);
    get('.project-search-options [data-key="regex"]').click();
    get('[data-list="files"]').click();
    await vi.waitFor(() => expect(get(".search-group")?.textContent).toContain("content.ts"));
    expect(searches().at(-1)).toMatchObject({kind:"content",query:"foo",wholeWord:"1"});
    expect(searches().at(-1)).not.toHaveProperty("regex");
  } finally { f.document.body.replaceChildren(); }
});

test("project search streams grouped matches, tracks scope options and reuses one preview", async () => {
  const f = client(null, "", undefined, async url => {
    if (url.searchParams.get("api") === "search") {
      const rows = [
        {type:"row",row:{path:"src/a.ts",line:3,text:"foo foo",ranges:[[0,3],[4,7]],offset:0}},
        {type:"row",row:{path:"src/b.ts",line:3,text:"const\titem = foo + foo;",ranges:[[83,86],[89,92]],offset:70}},
        {type:"row",row:{path:"src/c.ts",line:4,text:"foo",ranges:[[0,3]],offset:0}},
        {type:"row",row:{path:"src/d.ts",line:5,text:"foo",ranges:[[0,3]],offset:0}},
      ];
      return new Response([...rows,{type:"done"}].map(row => JSON.stringify(row)+"\n").join(""));
    }
    return {ok:true,json:async()=>({entries:[],total:0,page:0,totalPages:1,html:'<p>preview</p>'})};
  });
  const get = (selector:string) => f.document.querySelector<HTMLElement>(selector)!;
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(get(".project-search-options").hidden).toBe(true);
    const modeButton = get(".project-search-mode");
    expect(modeButton.dataset.tooltip).toBe("切换到内容搜索");
    expect(modeButton.getAttribute("aria-label")).toBe("切换到内容搜索");
    modeButton.click();
    expect(modeButton.dataset.tooltip).toBe("切换到文件搜索");
    expect(modeButton.getAttribute("aria-label")).toBe("切换到文件搜索");
    get(".project-search-advanced").click();
    const include = get(".project-search-filters input") as HTMLInputElement;
    include.value = "src/"; include.dispatchEvent(new f.document.defaultView!.Event("input"));
    get(".project-search-advanced").click();
    expect(get(".project-search-chip").textContent).toContain("src/");
    get(".project-search-options button").click();
    const input = get(".file-search input") as HTMLInputElement;
    input.value = "foo"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
    input.dispatchEvent(Object.assign(new f.document.defaultView!.Event("keydown"),{key:"Enter"}));
    await vi.waitFor(() => expect(get(".search-results-bar")?.textContent).toContain("4 个文件，6 处匹配"));
    expect(f.document.querySelectorAll(".search-group[open]")).toHaveLength(4);
    expect(f.document.querySelectorAll(".search-hit mark")).toHaveLength(6);
    const select = (name:string,mods:object) => get('.search-group summary[data-file-path="src/'+name+'.ts"]')
      .dispatchEvent(Object.assign(new f.document.defaultView!.Event("click",{bubbles:true,cancelable:true}),mods));
    expect(select("a",{ctrlKey:true})).toBe(false);
    expect(select("c",{shiftKey:true})).toBe(false);
    expect(f.document.querySelectorAll(".search-group summary[aria-pressed=true]")).toHaveLength(3);
    const [url, init] = f.fetcher.mock.calls.find(([url]) => url.searchParams.get("api") === "search")!;
    expect(init?.credentials).toBe("same-origin");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({kind:"content",query:"foo",include:"src/",matchCase:"1"});
    const buttons = f.document.querySelectorAll<HTMLElement>(".search-hit");
    const snippet = buttons[1]!.querySelector("code")!;
    expect([...snippet.children].map(part => part.textContent)).toEqual(["…const  item = ","foo"," + foo;"]);
    expect(buttons[1]!.dataset.tooltip).toBe("const\titem = foo + foo;");
    expect([...snippet.querySelectorAll("mark")].map(mark => mark.dataset.column)).toEqual(["83","89"]);
    buttons[0]!.click(); buttons[1]!.click();
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
    expect(get(".file-tab .tab-name").textContent).toBe("b.ts");
    get(".file-tab [role=tab]").dispatchEvent(new f.document.defaultView!.Event("dblclick"));
    buttons[0]!.click();
    expect(f.document.querySelectorAll(".file-tab")).toHaveLength(2);
    get(".project-search-clear").click();
    expect(input.value).toBe("");
    expect(f.document.querySelector(".search-results-bar")).toBeNull();
    expect(get(".project-search-mode").getAttribute("aria-pressed")).toBe("true");
    expect(get(".project-search-chip").textContent).toContain("src/");
  } finally { f.document.body.replaceChildren(); }
});

test.each(["files","changes"])("temporarily browses the %s tree without losing search options, groups or scroll positions", async mode => {
  const f = client(null,"","http://localhost/workspace/token?path=/project&list="+mode,async url => {
    if (url.searchParams.get("api") === "search") {
      const row = {path:"src/main.ts",line:2,text:"foo",ranges:[[0,3]],offset:0};
      return new Response(JSON.stringify({type:"row",row})+"\n"+JSON.stringify({type:"done"})+"\n");
    }
    return {ok:true,json:async()=>({entries:[{name:"src",path:"src",directory:true}],total:1,totalChanges:1,page:0,totalPages:1})};
  });
  try {
    const {document} = f, window = document.defaultView!;
    const get = (selector:string) => document.querySelector<HTMLElement>(selector)!;
    const setInput = (selector:string,value:string) => {
      const input = get(selector) as HTMLInputElement;
      input.value = value; input.dispatchEvent(new window.Event("input")); return input;
    };
    await vi.waitFor(() => expect(get(".file-navigation details[data-directory]")).not.toBeNull());
    const tree = get(".file-navigation");
    Object.defineProperty(tree,"clientHeight",{value:150,configurable:true});
    tree.scrollTop = 60;
    get(".project-search-mode").click();
    get(".project-search-options button").click();
    get(".project-search-advanced").click();
    setInput(".project-search-filters input","src/");
    const input = setInput(".project-search-field input","foo");
    input.dispatchEvent(Object.assign(new window.Event("keydown"),{key:"Enter"}));
    await vi.waitFor(() => expect(get(".search-results-bar")?.textContent).toContain("1 个文件"));
    const results = get(".file-navigation"), group = get(".search-group") as HTMLDetailsElement;
    group.open = false;
    Object.defineProperty(results,"clientHeight",{value:150,configurable:true});
    results.scrollTop = 83;
    expect(get(".search-results-bar").lastElementChild).toBe(get(".project-search-browse"));
    expect(get(".project-search-browse").textContent).toBe(mode === "files" ? "文件列表" : "改动列表");
    get(".project-search-browse").click();
    expect(get(".file-navigation")).toBe(tree);
    expect(tree.scrollTop).toBe(60);
    expect(get(".project-search-resume").textContent).toContain("foo");
    expect(get(".project-search-filters").hidden).toBe(true);
    tree.scrollTop = 120;
    get(".project-search-resume").click();
    expect(get(".file-navigation")).toBe(results);
    expect(results.scrollTop).toBe(83);
    expect(get(".search-group")).toBe(group);
    expect(group.open).toBe(false);
    expect(input.value).toBe("foo");
    expect(get(".project-search-filters").hidden).toBe(false);
    expect((get(".project-search-filters input") as HTMLInputElement).value).toBe("src/");
    expect(get(".project-search-options button").getAttribute("aria-pressed")).toBe("true");
    input.dispatchEvent(Object.assign(new window.Event("keydown",{cancelable:true}),{key:"Escape"}));
    expect(get(".file-navigation")).toBe(tree);
    expect(tree.scrollTop).toBe(120);
    get(".project-search-clear").click();
    expect(input.value).toBe("");
    expect(input.hidden).toBe(false);
    expect(get(".project-search-resume").hidden).toBe(true);
    expect(f.fetcher.mock.calls.filter(([url])=>url.searchParams.get("api")==="search")).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
});

test("a pending path search can finish behind the tree without displacing it or repeating the request", async () => {
  const f = client();
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    let finish!: (value: WorkspaceResponse) => void;
    f.fetcher.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
    const get = (selector:string) => f.document.querySelector<HTMLElement>(selector)!;
    const tree = get(".file-navigation");
    const input = get(".file-search input") as HTMLInputElement;
    input.value = "main"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
    expect(get(".search-results-bar").lastElementChild).toBe(get(".project-search-browse"));
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(get(".search-results-bar").lastElementChild).toBe(get(".project-search-browse"));
    get('[data-list="files"]').click();
    expect(get(".file-navigation")).toBe(tree);
    finish({ok:true,json:async()=>({entries:[{name:"main.ts",path:"src/main.ts",directory:false}]})});
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(get(".file-navigation")).toBe(tree);
    get('[data-list="changes"]').click();
    expect(get(".project-search-resume").hidden).toBe(false);
    expect(get(".project-search-resume").textContent).toContain("main");
    get('[data-list="files"]').click();
    expect(get(".project-search-resume").hidden).toBe(false);
    get(".project-search-resume").click();
    expect(get(".search-path mark").textContent).toBe("main");
    expect(f.fetcher.mock.calls.filter(([url])=>url.searchParams.get("api")==="search")).toHaveLength(1);
  } finally { f.document.body.replaceChildren(); }
});

test("large file filters ignore superseded responses, report partial results and retry explicit failures", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  let finish!: (value: WorkspaceResponse) => void;
  f.fetcher.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const input = f.document.querySelector(".file-search input") as HTMLInputElement;
  input.value = "old"; input.dispatchEvent(new f.document.defaultView!.Event("input")); await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries: [{ name: "new.ts", path: "src/new.ts", directory: false }], truncated: true }) }));
  input.value = "new"; input.dispatchEvent(new f.document.defaultView!.Event("input")); await vi.waitFor(() => expect(f.document.querySelector('.tree-file[data-tooltip="src/new.ts"]')).not.toBeNull());
  expect(f.document.querySelector(".file-navigation")!.textContent).toContain("未完整加载");
  finish({ ok: true, json: async () => ({ entries: [{ name: "old.ts", path: "old.ts", directory: false }] }) }); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('.tree-file[data-tooltip="old.ts"]')).toBeNull();
  f.fetcher.mockImplementationOnce(async () => ({ ok: false, json: async () => ({ error: "permission denied" }) }));
  input.value = "blocked"; input.dispatchEvent(new f.document.defaultView!.Event("input")); await vi.waitFor(() => expect(f.document.querySelector(".file-navigation")!.textContent).toContain("permission denied"));
  expect(f.document.querySelector('.file-navigation [aria-label="重试"]')).not.toBeNull(); f.document.body.replaceChildren();
});

test("filter URLs restore flat search and preserve the original tree", async () => {
  const nodes = [{ name: "src", path: "src", directory: true }, { name: "match.ts", path: "src/match.ts", directory: false }];
  const response = async (url: URL) => ({ ok: true, json: async () => ["tree","search"].includes(url.searchParams.get("api")!)
    ? { entries: url.searchParams.has("query") ? nodes.slice(1) : nodes.slice(0, 1), preloaded: nodes, total: 1, page: 0, totalPages: 1 }
    : { entries: [], preloaded: [], total: 0, totalChanges: 0, page: 0, totalPages: 1, repository: true } });
  const f = client(null, "", undefined, response); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const input = f.document.querySelector(".file-search input") as HTMLInputElement; input.value = "match"; input.dispatchEvent(new f.document.defaultView!.Event("input"));
  await vi.waitFor(() => expect(f.document.querySelector(".search-path mark")?.textContent).toBe("match"));
  await vi.waitFor(() => expect(f.storage.get('agentbot-workspace-tree:/project')).toContain('"query":"match"'));
  const url = f.document.defaultView!.location.href; expect(decodeURIComponent(url)).not.toContain('"filterCollapsed"'); f.document.body.replaceChildren(); const restored = client(null, "", url, response,'/project',f.storage);
  await vi.waitFor(() => expect(restored.document.querySelector(".search-path mark")?.textContent).toBe("match"));
  expect(restored.document.querySelector(".search-path .tree-file-name")?.textContent).toBe("src/match.ts");
  const clear = restored.document.querySelector(".file-search input") as HTMLInputElement; clear.value = ""; clear.dispatchEvent(new restored.document.defaultView!.Event("input"));
  expect(restored.document.querySelector("details[data-directory]")!.hasAttribute("open")).toBe(false); restored.document.body.replaceChildren();
});

test("opens the Git change list from its URL and restores it without changing the default file-list route", async () => {
  const f = client(null, "", "http://localhost/workspace/token?path=/project&list=changes");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.history.state!.route).toMatchObject({ pane: "files", listMode: "changes", view: "list", tab: {kind:"new"} });
  expect(f.document.querySelector('[data-list="changes"]')!.getAttribute("aria-pressed")).toBe("true");
  expect(f.document.querySelector(".change-file")).not.toBeNull(); expect(f.document.querySelector(".tree-file")).toBeNull();
  expect(f.fetcher.mock.calls.map(([url]) => url.searchParams.get("api"))).toEqual(["changes"]);
  (f.document.querySelector('[data-list="files"]') as HTMLElement).click();
  expect(f.history.state!.route.listMode).toBe("files"); expect(new URL(f.document.defaultView!.location.href).searchParams.has("list")).toBe(false);
  await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
  f.history.back(); expect(f.history.state!.route.listMode).toBe("changes");
  const url = f.document.defaultView!.location.href; f.document.body.replaceChildren();
  const restored = client(null, "", url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.history.state!.route).toMatchObject({ listMode: "changes", view: "list", tab: {kind:"new"} });
  expect(restored.document.querySelector(".change-file")).not.toBeNull(); restored.document.body.replaceChildren();
});

test("keeps file headers above the reader and independent explorer as the default launch tab is replaced", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const tabs = f.document.querySelector(".file-tabs")!, toolbar = f.document.querySelector(".content-toolbar")!;
  const layout = f.document.querySelector(".file-layout")!, main = f.document.querySelector(".file-main")!, explorer = f.document.querySelector(".file-explorer")!;
  expect(tabs.parentElement!.className).toBe("file-tab-strip"); expect(tabs.parentElement!.parentElement).toBe(f.files); expect(toolbar.parentElement).toBe(f.files);
  expect(layout.firstElementChild).toBe(main); expect(main.nextElementSibling!.getAttribute("role")).toBe("separator"); expect(main.nextElementSibling!.nextElementSibling).toBe(explorer);
  expect(main.querySelector(".content-body")).not.toBeNull(); expect(main.querySelector(".file-toolbar")).toBeNull();
  expect(explorer.querySelector(".file-navigation")).not.toBeNull(); expect(explorer.querySelector(".file-list-switch")).not.toBeNull();
  expect(tabs.querySelector(".file-tab.is-active[data-kind=new]")).not.toBeNull();
  (f.document.querySelector(".tree-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(tabs.querySelector(".file-tabs-placeholder")).toBeNull(); expect(tabs.querySelectorAll(".file-tab.is-active")).toHaveLength(1);
  expect(tabs.querySelector(".is-active [role=tab]")!.getAttribute("aria-selected")).toBe("true");
  expect(explorer.querySelector('.file-toolbar [aria-label*="刷新"]')).toBeNull();
  expect(toolbar.querySelector('.workspace-address-field .refresh-address')?.getAttribute('aria-label')).toBe('刷新视图');
  expect(toolbar.querySelectorAll('[aria-label*="刷新"]')).toHaveLength(1);
  expect(toolbar.querySelector(".workspace-view-actions")?.lastElementChild).toBe(toolbar.querySelector(".toggle-explorer"));
  expect(tabs.querySelectorAll(".file-tab")).toHaveLength(1);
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
    expect(control.getAttribute("aria-label")).toBeTruthy(); expect(control.getAttribute("data-tooltip")).toBeTruthy();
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
  expect(f.document.querySelector(".change-status")!.getAttribute("data-tooltip")).toBe("已暂存 · 修改 / 未暂存 · 修改");
  expect(f.document.querySelector(".change-file")!.getAttribute("aria-label")).toContain("file.ts · 已暂存 · 修改 / 未暂存 · 修改");
  (f.document.querySelector(".change-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelector(".content-body")!.textContent).toBe("diff:all"));
  expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
  chooseDiffScope(f.document,"staged");
  await vi.waitFor(() => expect(f.document.querySelector(".content-body")!.textContent).toBe("diff:staged"));
  (f.document.querySelector('[data-pane="chat"]') as HTMLElement).click(); expect(f.document.querySelector("agentbot-workspace")!.getAttribute("data-pane")).toBe("chat");
  (f.document.querySelector('[data-pane="files"]') as HTMLElement).click(); expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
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
  const content = f.document.querySelector(".content-body") as HTMLElement, prototype = f.document.defaultView!.HTMLElement.prototype;
  Object.defineProperty(content, "scrollHeight", { get: () => 3_200 });
  prototype.getBoundingClientRect = function(this: HTMLElement) { const top = this === content ? 20 : 20 + Number(this.dataset.top) - content.scrollTop; return { top, bottom: top + 20 } as DOMRect; };
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const rows = [
    ["L1", "context", 0], ["D2", "deletion", 800],
    ...Array.from({ length: 32 }, (_, index) => [`L${index + 2}`, "addition", 820 + index * 20]),
    ["L34", "context", 1_460], ["D35", "deletion", 1_600], ["L35", "context", 1_620], ["L36", "addition", 2_900],
  ];
  const html = '<pre class="code git-diff"><code>' + rows.map(([id, kind, top]) => '<span class="line diff-' + kind + '" id="' + id + '" data-top="' + top + '">line</span>').join("") + "</code></pre>";
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ html, canViewFile: true }) }));
  (f.document.querySelector(".change-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const previous = () => f.document.querySelector(".diff-previous") as HTMLButtonElement, next = () => f.document.querySelector(".diff-next") as HTMLButtonElement;
  expect(previous().disabled).toBe(true); expect(next().disabled).toBe(false); expect(previous().nextElementSibling).toBe(next());
  expect(previous().parentElement?.previousElementSibling?.lastElementChild?.classList.contains("diff-fold")).toBe(true);
  expect(previous().getAttribute("aria-label")).toBe("上一处改动"); expect(next().getAttribute("data-tooltip")).toBe("下一处改动");
  expect(content.scrollTop).toBe(510); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D2");
  const first = f.document.getElementById("D2")!.getBoundingClientRect();
  expect((first.top + first.bottom) / 2).toBe(content.getBoundingClientRect().top + content.clientHeight / 2);
  const file = f.document.querySelector('.diff-highlight')!;
  const calls = f.fetcher.mock.calls.length; content.scrollLeft = 35;
  next().click(); expect(content.scrollTop).toBe(1_310); expect(content.scrollLeft).toBe(35); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D35");
  expect(previous().disabled).toBe(false); expect(next().disabled).toBe(false); expect(f.history.state!.route).toMatchObject({ tab: { hash: "#D35" } });
  next().click(); expect(content.scrollTop).toBe(2_600); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("L36"); expect(next().disabled).toBe(true); expect(previous().disabled).toBe(false);
  previous().click(); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D35"); expect(next().disabled).toBe(false);
  previous().click(); expect(content.scrollTop).toBe(510); f.history.back(); expect(content.scrollTop).toBe(1_310); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D35");
  content.scrollTop = 1_000; content.dispatchEvent(new f.document.defaultView!.Event("scroll")); expect(previous().disabled).toBe(false); expect(next().disabled).toBe(false);
  previous().click(); expect(content.scrollTop).toBe(510); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D2"); expect(f.fetcher.mock.calls).toHaveLength(calls);
  const url = new URL(f.document.defaultView!.location.href), saved = JSON.parse(decodeURIComponent(url.hash.slice(11))); expect(saved.tabs[0]).toMatchObject({ hash: "#D2", scrollTop: 510, scrollLeft: 35 });
  const node = content.firstElementChild; (file as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expect(f.document.querySelector<HTMLButtonElement>(".diff-next")!.hidden).toBe(true);
  (f.document.querySelector('.diff-highlight') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.firstElementChild).toBe(node); expect(content.scrollTop).toBe(510); expect(previous().disabled).toBe(true); expect(next().disabled).toBe(false); expect(f.fetcher.mock.calls).toHaveLength(calls + 1); f.document.body.replaceChildren();
});

test("finds in the focused file with Ctrl or Command F and navigates loaded, distant and clipped matches", async () => {
  const matches = [{line:1,column:0,prefix:"",value:"needle",suffix:""},
    {line:14_001,column:0,prefix:"",value:"needle",suffix:""},
    {line:99_001,column:400_000,prefix:"before ",value:"needle",suffix:" after"}];
  const f = client(null,"","http://localhost/workspace/token?path=/project&entry=large.log&pane=files",async url => ({
    ok:true,json:async () => {
      const api = url.searchParams.get("api");
      if (api === "find") {
        const page = Number(url.searchParams.get("page"));
        return {total:3,start:page,pageSize:1,matches:matches.slice(page,page+1)};
      }
      if (api !== "file") return {entries:[],total:0,page:0,totalPages:1};
      const line = Number(url.searchParams.get("line") ?? 1), start = line === 1 ? 1 : 12_289;
      return {html:`<pre class="code"><code><span class="line" id="L${line}"><span class="line-text">needle</span></span></code></pre>`,
        sourceRange:{start,end:start+2047,total:16_384}};
    },
  }));
  const {document} = f, window = document.defaultView!;
  const key = (target: Element, props: object) => {
    const event = Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),props);
    target.dispatchEvent(event);
    return event;
  };
  try {
    const content = document.querySelector(".content-body")!;
    const form = document.querySelector<HTMLFormElement>(".workspace-file-find")!;
    const input = form.querySelector("input")!;
    const count = () => form.querySelector("output")!.textContent;
    await vi.waitFor(() => expect(content.querySelector("#L1")).not.toBeNull());
    expect(key(content,{key:"f",ctrlKey:true}).defaultPrevented).toBe(true);
    expect(form.hidden).toBe(false);
    input.value = "needle"; input.dispatchEvent(new window.Event("input"));
    await vi.waitFor(() => expect(count()).toBe("1 / 3"));
    key(input,{key:"Enter"});
    await vi.waitFor(() => expect(count()).toBe("2 / 3"));
    expect(content.querySelector("#L14001")).not.toBeNull();
    expect(window.HTMLElement.prototype.scrollIntoView).toHaveBeenLastCalledWith({block:"center",inline:"nearest"});
    form.querySelector<HTMLButtonElement>('[aria-label="下一项匹配"]')!.click();
    await vi.waitFor(() => expect(count()).toBe("3 / 3"));
    expect(form.querySelector(".workspace-file-find-excerpt small")?.textContent).toContain("99001 行");
    expect(form.querySelector(".workspace-file-find-excerpt mark")?.textContent).toBe("needle");
    expect(form.querySelector("mark.workspace-file-find-pulse")).not.toBeNull();
    key(input,{key:"Enter",shiftKey:true});
    await vi.waitFor(() => expect(count()).toBe("2 / 3"));
    expect(form.querySelector<HTMLElement>(".workspace-file-find-excerpt")!.hidden).toBe(true);
    expect(f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === "find").map(([url]) => url.searchParams.get("page")))
      .toEqual(["0","1","2"]);
    key(input,{key:"Escape"});
    expect(form.hidden).toBe(true);
    expect(key(content,{key:"f",metaKey:true}).defaultPrevented).toBe(true);
    expect(form.hidden).toBe(false);
    const modes = input.parentElement!.querySelectorAll<HTMLButtonElement>('[role="group"] button');
    expect(Array.from(modes,button => button.textContent)).toEqual(["Aa","ab",".*"]);
    modes[2]!.click();
    input.value = "["; input.dispatchEvent(new window.Event("input"));
    expect(input.getAttribute("aria-invalid")).toBe("true");
    key(input,{key:"Escape"});
    key(content,{key:"f",ctrlKey:true});
    expect(input.hasAttribute("aria-invalid")).toBe(false);
    expect(modes[2]!.getAttribute("aria-pressed")).toBe("true");
  } finally { document.body.replaceChildren(); }
});

test("uses the selection as the initial file find origin and the current viewport after changing the query", async () => {
  const html = '<pre class="code"><code><span class="line" id="L80"><span class="line-text">one one one</span></span>'
    + '<span class="line" id="L81"><span class="line-text">other</span></span></code></pre>';
  const requests: URLSearchParams[] = [];
  const f = client(null,"file.ts","http://localhost/workspace/token?path=/project&pane=files",async url => ({ok:true,json:async () => {
    const params = url.searchParams;
    if (params.get("api") === "file") return {html};
    if (params.get("api") !== "find") return {entries:[],total:0,totalPages:1};
    requests.push(params);
    if (params.get("find") === "other") return {total:2,start:0,focusIndex:1,pageSize:64,
      matches:[{line:1,column:0,value:"other"},{line:81,column:0,value:"other"}]};
    const matches = [0,4,8].map(column => ({line:80,column,value:params.get("find")!}));
    if (params.has("findColumn")) return {total:67,start:65,focusIndex:65,pageSize:64,matches:matches.slice(1)};
    return {total:67,start:64,pageSize:64,matches};
  }}));
  const {document} = f, window = document.defaultView!;
  try {
    const content = f.files.querySelector(".content-body")!, form = f.files.querySelector(".workspace-file-find")!;
    const input = form.querySelector("input")!, count = () => form.querySelector("output")!.textContent;
    await vi.waitFor(() => expect(content.querySelector("#L80 .line-text")).not.toBeNull());
    const node = content.querySelector("#L80 .line-text")!.firstChild!;
    window.getSelection = () => ({rangeCount:1,isCollapsed:false,toString:() => "one",
      getRangeAt:() => ({startContainer:node,startOffset:4,endContainer:node,endOffset:7})}) as unknown as Selection;
    vi.spyOn(document,"createRange").mockImplementation(() => ({
      selectNodeContents() {},setEnd() {},toString:() => "one ",
    }) as unknown as Range);
    content.dispatchEvent(Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),{key:"f",ctrlKey:true}));
    window.getSelection = () => null;
    await vi.waitFor(() => expect(count()).toBe("0 / 67"));
    const next = form.querySelector<HTMLButtonElement>('[aria-label="下一项匹配"]')!;
    const prev = form.querySelector<HTMLButtonElement>('[aria-label="上一项匹配"]')!;
    next.click(); expect(count()).toBe("67 / 67");
    prev.click(); expect(count()).toBe("66 / 67");
    expect(requests).toHaveLength(1);
    prev.click();
    await vi.waitFor(() => expect(count()).toBe("65 / 67"));
    Object.defineProperties(content,{clientHeight:{value:20},getBoundingClientRect:{value:() => ({top:20,bottom:40,height:20})}});
    Object.defineProperty(content.querySelector("#L80")!,"getBoundingClientRect",{value:() => ({top:0,bottom:20})});
    Object.defineProperty(content.querySelector("#L81")!,"getBoundingClientRect",{value:() => ({top:20,bottom:40})});
    input.value = "other"; input.dispatchEvent(new window.Event("input"));
    await vi.waitFor(() => expect(count()).toBe("2 / 2"));
    expect(requests.map(p => [p.get("line"),p.get("findColumn"),p.get("page")])).toEqual([
      ["80","4","0"],[null,null,"1"],["81","0","0"],
    ]);
  } finally { document.body.replaceChildren(); }
});

test("file find keeps visible hits still, centers vertically clipped hits and scrolls horizontally just enough", async () => {
  const html = '<pre class="code"><code><span class="line" id="L1"><span class="line-text">one one</span></span></code></pre>';
  const f = client(null,"file.ts","http://localhost/workspace/token?path=/project&pane=files",async url => ({ok:true,json:async () => {
    if (url.searchParams.get("api") === "file") return {html};
    if (url.searchParams.get("api") === "find") return {total:2,start:0,pageSize:50,matches:[0,4].map(column => ({line:1,column,value:"one"}))};
    return {entries:[],total:0,totalPages:1};
  }}));
  const {document} = f, window = document.defaultView!, highlights = new Map<string,Set<Range>>();
  try {
    const content = f.files.querySelector<HTMLElement>(".content-body")!;
    await vi.waitFor(() => expect(content.querySelector("#L1")).not.toBeNull());
    Object.defineProperty(window,"CSS",{value:{highlights}});
    const bounds = {top:10,bottom:110,height:100,left:10,right:300,width:290};
    Object.defineProperties(content,{clientHeight:{value:100},clientWidth:{value:290},clientLeft:{value:0},getBoundingClientRect:{value:() => bounds}});
    Object.defineProperty(content.querySelector("#L1")!,"getBoundingClientRect",{value:() => ({top:36,bottom:60,height:24})});
    content.scrollTop = 200; content.scrollLeft = 50;
    let hitTop = 40, hitLeft = 100, hitWidth = 24;
    const scroll = vi.mocked(window.HTMLElement.prototype.scrollIntoView), jumps = scroll.mock.calls.length;
    vi.spyOn(document,"createRange").mockImplementation(() => {
      const range = {
        startContainer:document as Node,startOffset:0,
        setStart(node:Node,offset:number) { this.startContainer = node; this.startOffset = offset; },
        selectNodeContents() {},setEnd() {},toString:() => "o",
        getBoundingClientRect() {
          return {left:hitLeft,right:hitLeft+hitWidth,top:hitTop,bottom:hitTop+16,width:hitWidth,height:16};
        },
      };
      return range as unknown as Range;
    });
    content.dispatchEvent(Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),{key:"f",ctrlKey:true}));
    const form = f.files.querySelector(".workspace-file-find")!, input = form.querySelector("input")!;
    const pulse = () => content.querySelector<HTMLElement>(".workspace-file-find-pulse");
    input.value = "one"; input.dispatchEvent(new window.Event("input"));
    await vi.waitFor(() => expect(form.querySelector("output")!.textContent).toBe("1 / 2"));
    await vi.waitFor(() => expect(highlights.get("workspace-preview-search-match")?.size).toBe(2));
    expect(pulse()).toBeNull();
    const next = form.querySelector<HTMLButtonElement>('[aria-label="下一项匹配"]')!;
    next.click();
    const first = pulse()!;
    expect(first.style.width).toBe("24px");
    form.querySelector<HTMLButtonElement>('[aria-label="上一项匹配"]')!.click();
    expect(content.contains(first)).toBe(false);
    expect(pulse()!.getAttribute("aria-hidden")).toBe("true");
    pulse()!.dispatchEvent(new window.Event("animationend"));
    expect(pulse()).toBeNull();
    expect(highlights.get("workspace-file-find")?.size).toBe(1);
    Object.defineProperty(window,"matchMedia",{value:(q:string) => ({matches:q.includes("reduced-motion")})});
    next.click();
    expect(form.querySelector("output")!.textContent).toBe("2 / 2");
    expect(pulse()).toBeNull();
    window.getSelection = () => ({rangeCount:1,isCollapsed:true,
      getRangeAt:() => ({startContainer:content.querySelector("#L1 .line-text")!.firstChild,startOffset:1})}) as unknown as Selection;
    input.dispatchEvent(new window.Event("input"));
    await vi.waitFor(() => expect(form.querySelector("output")!.textContent).toBe("2 / 2"));
    expect(scroll.mock.calls).toHaveLength(jumps);
    expect([content.scrollTop,content.scrollLeft]).toEqual([200,50]);
    for (const [top,expected] of [[10,200],[94,200],[106,254],[-2,200]] as const) {
      hitTop = top;
      next.click();
      expect([content.scrollTop,content.scrollLeft]).toEqual([expected,50]);
    }
    hitTop = 40;
    for (const [left,width,expected] of [[276,24,50],[282,24,56],[3,24,49],[310,24,83],[0,320,83],[15,24,83],[0,24,50]] as const) {
      hitLeft = left;
      hitWidth = width;
      next.click();
      expect([content.scrollTop,content.scrollLeft]).toEqual([200,expected]);
    }
    content.scrollLeft = 100;
    hitLeft = 310;
    next.click();
    expect(content.scrollLeft).toBe(134);
    hitLeft = 0;
    next.click();
    expect(content.scrollLeft).toBe(100);
    input.value = ""; input.dispatchEvent(new window.Event("input"));
    await vi.waitFor(() => expect(highlights.has("workspace-preview-search-match")).toBe(false));
  } finally { document.body.replaceChildren(); }
});

test("finds deleted, added and distant context matches in a Diff and follows the selected scope", async () => {
  const header = "diff --git a/file.ts b/file.ts\n";
  const patch = header + "@@ -1,3 +1,3 @@\n shared [a+b]\n-removed [A+B]\n+added [a+b]\n neutral\n";
  const distant = " [a+b]".repeat(64);
  const source = "shared [a+b]\nadded [a+b]\nneutral\n" + "padding\n".repeat(520) + distant;
  const url = "http://localhost/workspace/token?path=/project&entry=file.ts&kind=diff&pane=files";
  const f = client(null,"",url,async url => ({ok:true,json:async () => {
    if (url.searchParams.get("api") === "diff") {
      const mode = url.searchParams.get("mode");
      return {html:mode === "all" ? renderGitFileDiff(patch,source) : renderGitFileDiff(header,mode+" [a+b]\n")};
    }
    return {entries:[],total:0,page:0,totalPages:1};
  }}));
  const {document} = f, window = document.defaultView!;
  const content = document.querySelector(".content-body")!;
  const control = document.querySelector<HTMLFormElement>(".workspace-file-find")!;
  window.getComputedStyle = () => ({lineHeight:"20px"}) as CSSStyleDeclaration;
  const input = control.querySelector("input")!, count = () => control.querySelector("output")?.textContent;
  const key = (target: Element, props: object) => {
    const event = Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),props);
    target.dispatchEvent(event);
    return event;
  };
  const lastJump = () => vi.mocked(window.HTMLElement.prototype.scrollIntoView).mock.contexts.at(-1);
  try {
    await vi.waitFor(() => expect(content.querySelector(".workspace-chunked-code .diff-deletion")).not.toBeNull());
    expect(document.querySelector<HTMLElement>("#D2")!.hidden).toBe(false);
    document.querySelector<HTMLButtonElement>(".diff-fold")!.click();
    expect(document.querySelector<HTMLElement>("#D2")!.hidden).toBe(true);
    expect(key(content,{key:"f",metaKey:true}).defaultPrevented).toBe(true);
    input.value = "[a+b]";
    input.dispatchEvent(new window.Event("input"));
    // The first edited line remains focused after manually folding the deletion.
    await vi.waitFor(() => expect(count()).toBe("3 / 67"));
    expect(lastJump()).toBe(content.querySelector("#L2 .diff-text"));
    key(input,{key:"Enter",shiftKey:true});
    expect(count()).toBe("2 / 67");
    expect(lastJump()).toBe(content.querySelector("#D2 .diff-text"));
    key(input,{key:"Enter",shiftKey:true});
    expect(count()).toBe("1 / 67");
    expect(lastJump()).toBe(content.querySelector("#L1 .diff-text"));
    key(input,{key:"Enter"});
    key(input,{key:"Enter"});
    expect(count()).toBe("3 / 67");
    expect(lastJump()).toBe(content.querySelector("#L2 .diff-text"));
    control.querySelector<HTMLButtonElement>('[aria-label="上一项匹配"]')!.click();
    key(input,{key:"Enter",shiftKey:true});
    key(input,{key:"Enter",shiftKey:true});
    expect(count()).toBe("67 / 67");
    expect(lastJump()).toBe(content.querySelector("#L524 .diff-text"));
    for (const mode of ["staged","unstaged"]) {
      chooseDiffScope(document,mode);
      await vi.waitFor(() => expect(content.querySelector(".diff-text")?.textContent).toBe(mode+" [a+b]"));
      expect(count()).toBe("1 / 1");
      expect(input.value).toBe("[a+b]");
    }
    expect(f.fetcher.mock.calls.some(([url]) => ["file","find"].includes(url.searchParams.get("api")!))).toBe(false);
    key(input,{key:"Escape"});
    expect(control.hidden).toBe(true);
  } finally { document.body.replaceChildren(); }
});

test("keeps file find steady on live notices and refreshes the result count quietly when the file changes", async () => {
  const matches = [1,2,6000].map(line => ({line,column:0,prefix:"",value:"needle",suffix:""}));
  const html = `<pre class="code"><code>${matches.slice(0,2).map(({line})=>`<span class="line" id="L${line}"><span class="line-text">needle</span></span>`).join("")}</code></pre>`;
  let fileRevision = "v1", finish: ((response: WorkspaceResponse) => void) | undefined;
  const json = (data: unknown) => ({ok:true,json:async () => data});
  const reply = async (url: URL): Promise<WorkspaceResponse> => {
    if (url.searchParams.get("api") === "file") return json({html,fileRevision,sourceRange:{start:1,end:2,total:10_000}});
    if (url.searchParams.get("api") === "find") {
      if (fileRevision === "v1") return json({fileRevision,total:2,start:0,pageSize:64,matches:matches.slice(0,2)});
      return new Promise(resolve => { finish = resolve; });
    }
    return json({entries:[],total:0,page:0,totalPages:1});
  };
  const f = client(null,"file.ts",undefined,reply);
  const { document } = f, window = document.defaultView!;
  const content = document.querySelector<HTMLElement>(".content-body")!;
  const form = document.querySelector<HTMLFormElement>(".workspace-file-find")!;
  const input = form.querySelector("input")!, count = () => form.querySelector("output")?.textContent;
  const requests = (api: string) => f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("api") === api).length;
  try {
    await vi.waitFor(() => expect(content.querySelector("#L2")).not.toBeNull());
    content.dispatchEvent(Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),{key:"f",ctrlKey:true}));
    input.value = "needle";
    input.dispatchEvent(new window.Event("input"));
    await vi.waitFor(() => expect(count()).toBe("1 / 2"));
    form.querySelector<HTMLButtonElement>('[aria-label="下一项匹配"]')!.click();
    expect(count()).toBe("2 / 2");
    const scroll = vi.mocked(window.HTMLElement.prototype.scrollIntoView), jumps = scroll.mock.calls.length;
    await vi.waitFor(() => expect(f.fileEvents.length).toBeGreaterThan(0));
    const stream = f.fileEvents[0]!;
    await stream.emit("ready");
    for (const change of [{git:true},{reset:true},{paths:["file.ts"]}]) {
      const before = requests("file");
      await stream.emit("change",change);
      await vi.waitFor(() => expect(requests("file")).toBe(before+1));
      expect(requests("find")).toBe(1);
      expect(count()).toBe("2 / 2");
    }
    fileRevision = "v2";
    await stream.emit("change",{paths:["file.ts"]});
    await vi.waitFor(() => expect(finish).toBeTypeOf("function"));
    expect(count()).toBe("2 / 2");
    finish!(json({fileRevision,total:3,start:0,pageSize:64,matches}));
    await vi.waitFor(() => expect(count()).toBe("2 / 3"));
    expect(requests("find")).toBe(2);
    expect(scroll.mock.calls).toHaveLength(jumps);
    expect(form.querySelector("input")).toBe(input);
    expect(input.value).toBe("needle");
  } finally { document.body.replaceChildren(); }
});

test("seeds file find from a single code line and browses search history without losing the draft", async () => {
  const historyKey = "agentbot-workspace-file-find-history";
  const storage = new Map([[historyKey, JSON.stringify(["most recent", "older"])]]);
  const f = client(null,"","http://localhost/workspace/token?path=/project&entry=file.ts&pane=files",async url => ({
    ok:true,json:async () => {
      const api = url.searchParams.get("api");
      if (api === "find" && url.searchParams.get("find") === " selected ") {
        return {total:1,start:0,pageSize:20,matches:[{line:1,column:0,value:" selected ",prefix:"",suffix:""}]};
      }
      if (api === "find") return {total:0,start:0,pageSize:20,matches:[]};
      if (api === "file") return {html:'<pre class="code"><code><span class="line" id="L1"><span class="line-text"> <b>selected</b> </span></span><span class="line" id="L2"><span class="line-text">another line</span></span></code></pre>'};
      return {entries:[],total:0,page:0,totalPages:1};
    },
  }),"/project",storage);
  const {document} = f, window = document.defaultView!;
  const content = document.querySelector(".content-body")!;
  const form = document.querySelector<HTMLFormElement>(".workspace-file-find")!;
  const input = form.querySelector("input")!;
  const key = (target: Element, props: object) => {
    const event = Object.assign(new window.Event("keydown",{bubbles:true,cancelable:true}),props);
    target.dispatchEvent(event);
    return event;
  };
  const selection = (startContainer: Node, endContainer: Node, text: string) => {
    window.getSelection = () => ({rangeCount:1,isCollapsed:false,getRangeAt:() => ({startContainer,endContainer}),toString:() => text}) as unknown as Selection;
  };
  const searched = () => f.fetcher.mock.calls.map(([url]) => url.searchParams.get("find")).filter(Boolean);
  try {
    await vi.waitFor(() => expect(content.querySelector("#L2 .line-text")).not.toBeNull());
    const first = content.querySelector("#L1 .line-text")!, second = content.querySelector("#L2 .line-text")!;
    selection(first.firstChild!,second.firstChild!,"selected another line");
    key(content,{key:"f",ctrlKey:true});
    expect(form.hidden).toBe(false);
    expect(input.value).toBe("");
    expect(searched()).toEqual([]);
    key(input,{key:"Escape"});

    selection(first.firstChild!,first.lastChild!," selected ");
    const scroll = vi.mocked(window.HTMLElement.prototype.scrollIntoView), jumps = scroll.mock.calls.length;
    key(content,{key:"f",metaKey:true});
    expect(input.value).toBe(" selected ");
    await vi.waitFor(() => expect(form.querySelector("output")?.textContent).toBe("0 / 1"));
    expect(searched()).toEqual([" selected "]);
    expect(scroll.mock.calls).toHaveLength(jumps);
    key(input,{key:"Enter"});
    await vi.waitFor(() => expect(form.querySelector("output")?.textContent).toBe("1 / 1"));
    expect(scroll.mock.instances.at(-1)).toBe(first);
    expect(key(input,{key:"ArrowUp"}).defaultPrevented).toBe(true);
    expect(input.value).toBe("most recent");
    await vi.waitFor(() => expect(searched().at(-1)).toBe("most recent"));
    key(input,{key:"ArrowUp"});
    expect(input.value).toBe("older");
    key(input,{key:"ArrowDown"});
    expect(input.value).toBe("most recent");
    key(input,{key:"ArrowDown"});
    expect(input.value).toBe(" selected ");
    await vi.waitFor(() => expect(searched()).toEqual([" selected ","most recent"," selected "]));
    expect(JSON.parse(storage.get(historyKey)!)).toEqual([" selected ","most recent","older"]);

    key(input,{key:"Escape"});
    window.getSelection = () => null;
    key(content,{key:"f",ctrlKey:true});
    key(input,{key:"ArrowUp"});
    expect(input.value).toBe(" selected ");
    key(input,{key:"ArrowDown"});
    expect(input.value).toBe("");
  } finally { document.body.replaceChildren(); }
});

test("opens distant line addresses and restores same-file history without a range toolbar", async () => {
  const f = client(null,"","http://localhost/workspace/token?path=/project&entry=large.ts&pane=files",async input => ({
    ok:true, json:async () => {
      if (input.searchParams.get("api") !== "file") return {entries:[],total:0,page:0,totalPages:1,repository:true};
      const line = Number(input.searchParams.get("line") ?? 1);
      const start = Math.floor((line-1)/2048)*2048+1;
      const rows = [...new Set([start,line])].map(number => '<span class="line" id="L'+number+'">line '+number+'</span>').join('');
      return {html:'<pre class="code"><code>'+rows+'</code></pre>',
        sourceRange:{start,end:start+2047,total:16_384,previous:start === 1 ? undefined : start-2048,next:start+2048}};
    },
  }));
  const content = f.document.querySelector<HTMLElement>(".content-body")!;
  const address = f.document.querySelector<HTMLInputElement>(".workspace-address input")!;
  vi.mocked(f.document.defaultView!.HTMLElement.prototype.scrollIntoView).mockImplementation(function(this: HTMLElement) {
    const line = Number(/^L(\d+)$/u.exec(this.id)?.[1]);
    if (Number.isFinite(line)) content.scrollTop = Math.max(0,8+(line-.5)*23-content.clientHeight/2);
  });
  await vi.waitFor(() => expect(content.querySelector("#L1")).toBeTruthy());
  expect(f.document.querySelector('[aria-label="源码分段"]')).toBeNull();
  address.value = "large.ts:14001"; submitAddress(f.document);
  await vi.waitFor(() => expect(content.querySelector(".workspace-anchor")?.id).toBe("L14001"));
  expect(f.document.defaultView!.HTMLElement.prototype.scrollIntoView).toHaveBeenCalledWith({block:"center"});
  f.history.back();
  await vi.waitFor(() => expect(content.querySelector("#L1")).toBeTruthy());
  expect(f.document.querySelectorAll(".file-tab")).toHaveLength(1);
  f.document.body.replaceChildren();
});

test("wrap maps visual rows back to source positions between unloaded ranges", async () => {
  const sourceRange = {start:11,end:13,total:23};
  const rows = [11,12,13].map(n =>
    `<span class="line" id="L${n}"><a class="line-number">${n}</a><span class="line-text">line ${n}</span></span>`);
  const html = `<pre class="code"><code>${rows.join("")}</code></pre>`;
  const f = client(null,"file.ts",undefined,async input => ({
    ok:true,json:async () => input.searchParams.get("api") === "file" ? {html,sourceRange} : {entries:[],total:0,totalPages:1},
  }));
  try {
    const {document} = f, window = document.defaultView!;
    await vi.waitFor(() => expect(document.querySelector(".workspace-code-gutter")).not.toBeNull());
    document.querySelector(".workspace-code-gutter .line-number")!.dispatchEvent(new window.Event("contextmenu",{bubbles:true,cancelable:true}));
    document.querySelector<HTMLButtonElement>(".workspace-reference-menu button:has(kbd)")!.click();
    const measure = (selector:string,top:number,height:number) =>
      Object.defineProperty(document.querySelector(selector)!,"getBoundingClientRect",{value:() => ({top,height,bottom:top+height})});
    measure(".workspace-code-layout",-100,545);
    measure("#L11",92,23);
    measure("#L12",115,115);
    measure("#L13",230,23);
    const files = f.files as typeof f.files & {
      sourceGeometry(range: typeof sourceRange): {lineAt(y:number):number;yAt(line:number):number};
    };
    const geometry = files.sourceGeometry(sourceRange);
    expect(geometry.lineAt(8)).toBeCloseTo(1);
    expect(geometry.lineAt(215+4*23)).toBeCloseTo(12.8);
    expect(geometry.yAt(13)).toBeCloseTo(330);
    expect(geometry.yAt(24)).toBeCloseTo(537);
    for (const line of [5,11,12.75,13,16,22]) expect(geometry.lineAt(geometry.yAt(line))).toBeCloseTo(line);
  } finally { f.document.body.replaceChildren(); }
});

test("automatically pages Diff rows near either edge and when dragging to the end without changing the track or history", async () => {
  const root = directory(); git(root,"init");
  const preview = await WorkspaceDiffPreview.create(root,"","line\n".repeat(12_000));
  const f = client(null,"","http://localhost/workspace/token?path=/project&entry=large.txt&pane=files&kind=diff",async input => ({
    ok:true, json:async () => {
      const params = input.searchParams;
      if (params.get("api") !== "diff") return {entries:[],total:0,page:0,totalPages:1,repository:true};
      return preview.document("large.txt",{diffRow:Number(params.get("diffRow")) || undefined});
    },
  }));
  const content = f.document.querySelector<HTMLElement>(".content-body")!;
  Object.defineProperty(content,"clientHeight",{value:30*23});
  await vi.waitFor(() => expect(content.querySelector("#L1")).toBeTruthy());
  const history = f.history.length;
  const scroll = async (line:number, expected:number) => {
    const top = (line-1)*23;
    content.scrollTop = top;
    content.dispatchEvent(new f.document.defaultView!.Event("scroll"));
    await vi.waitFor(() => expect(content.querySelector("#L"+expected)).toBeTruthy(),{timeout:3000});
    expect(content.scrollTop).toBeCloseTo(top);
    const layout = content.querySelector<HTMLElement>(".workspace-code-layout.workspace-windowed-code")!;
    expect(layout.querySelector<HTMLElement>(".workspace-source-window")!.style.getPropertyValue("--source-total-lines")).toBe("12000");
  };
  await scroll(470,800);
  await scroll(11_970,12_000);
  await scroll(11_500,11_200);
  await scroll(1,1);
  expect(f.history.length).toBe(history);
  const pages = f.fetcher.mock.calls.filter(([url]) => url.searchParams.has("diffRow"));
  expect(pages.length).toBeGreaterThanOrEqual(4);
  for (const [url] of pages) {
    expect(url.searchParams.get("api")).toBe("diff");
    expect(url.searchParams.get("diffRevision")).toBe(preview.revision);
  }
  f.document.body.replaceChildren();
}, 15_000);

test("prefetches source near the edge while keeping the file scroll offset and history", async () => {
  const f = client(null,"","http://localhost/workspace/token?path=/project&entry=large.ts&pane=files",async input => ({
    ok:true, json:async () => {
      if (input.searchParams.get("api") !== "file") return {entries:[],total:0,page:0,totalPages:1,repository:true};
      const next = input.searchParams.get("line") === "2049";
      const sourceRange = next ? {start:2049,end:4096,total:8192,previous:1,next:4097,contextStart:1921,contextEnd:4224}
        : {start:1,end:2048,total:8192,next:2049,contextEnd:2176};
      const first = sourceRange.contextStart ?? sourceRange.start;
      return {html:'<pre class="code"><code><span class="line" id="L'+first+'">line '+first+'</span></code></pre>',sourceRange};
    },
  }));
  const content = f.document.querySelector<HTMLElement>(".content-body")!;
  const window = f.document.defaultView!;
  Object.defineProperty(content,"clientHeight",{value:90*23});
  await vi.waitFor(() => expect(content.querySelector("#L1")).toBeTruthy());
  const history = f.history.length;
  const requestsForNext = () => f.fetcher.mock.calls.filter(([url]) => url.searchParams.get("line") === "2049");
  content.scrollTop = (1910-1)*23;
  content.dispatchEvent(new window.Event("scroll"));
  await vi.waitFor(() => expect(requestsForNext()).toHaveLength(1));
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.querySelector("#L1")).toBeTruthy();
  const viewportTop = (2100-1)*23;
  content.scrollTop = viewportTop;
  content.dispatchEvent(new window.Event("scroll"));
  await vi.waitFor(() => expect(content.querySelector("#L1921")).toBeTruthy());
  expect(requestsForNext()).toHaveLength(1);
  expect(content.scrollTop).toBeCloseTo(viewportTop);
  const pre = content.querySelector<HTMLElement>(".workspace-source-window")!;
  expect(pre.style.getPropertyValue("--source-total-lines")).toBe("8192");
  expect(f.history.length).toBe(history);
  expect(f.history.state?.route.tab).toMatchObject({hash:undefined});
  f.document.body.replaceChildren();
});

test.each([
  ["diff", ".content-body .workspace-notice"],
  ["file", ".workspace-source-status"],
  ["file", ".workspace-preview-notice"],
])("dismisses %s notice %s without affecting the preview or reopening on the next refresh", async (kind, selector) => {
  let text = "预览条幅提醒";
  const url = "http://localhost/workspace/token?path=/project&entry=file.ts&pane=files&kind="+kind;
  const f = client(null,"",url,async input => ({ok:true,json:async () => {
    if (["file","diff"].includes(input.searchParams.get("api")!)) {
      const code = '<pre class="code"><code><span class="line" id="L1"><span class="line-text">预览内容</span></span></code></pre>';
      if (selector === ".workspace-preview-notice") return {html:code,gitError:text};
      const html = '<div class="workspace-notice">'+text+'</div>'+code;
      return kind === "diff" ? {html} : {html,sourceRange:{start:1,end:1,total:1}};
    }
    return {entries:[],total:0,page:0,totalPages:1};
  }}));
  try {
    const notice = () => f.document.querySelector<HTMLElement>(selector)!;
    const content = () => f.document.querySelector(".content-body .line-text")?.textContent;
    await vi.waitFor(() => expect(notice().textContent).toContain(text));
    const button = notice().querySelector<HTMLButtonElement>('.workspace-notice-close[aria-label="关闭提醒"]')!;
    expect(button.type).toBe("button");
    expect(notice().hidden).toBe(false);
    button.click();
    expect(notice().hidden).toBe(true);
    expect(content()).toBe("预览内容");
    refreshPreview(f.files);
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(notice().hidden).toBe(true);
    expect(notice().querySelectorAll(".workspace-notice-close")).toHaveLength(1);

    text = "另一条提醒";
    refreshPreview(f.files);
    await vi.waitFor(() => expect(notice().textContent).toContain(text));
    expect(notice().hidden).toBe(false);
  } finally { f.document.body.replaceChildren(); }
});

test("keeps long Diff previews searchable and navigates changes across rendering chunks", async () => {
  const rows = Array.from({length:640}, (_, index) =>
    `<span id="L${index+1}" class="line diff-${[63,64,560].includes(index)?"addition":"context"}"><span class="diff-text">line ${index+1}</span></span>`);
  const html = `<pre class="code git-diff"><code>${rows.join("")}</code></pre>`;
  const f = client(null,"","http://localhost/workspace/token?path=/project&entry=file.ts&kind=diff",async input => ({
    ok:true, json:async () => input.searchParams.get("api") === "diff" ? {html} : {entries:[],total:0,page:0,totalPages:1,repository:true},
  }));
  const window = f.document.defaultView!, content = f.document.querySelector<HTMLElement>(".content-body")!;
  Object.defineProperty(content,"scrollHeight",{get:() => 12_800});
  window.getComputedStyle = () => ({lineHeight:"20px"}) as CSSStyleDeclaration;
  window.HTMLElement.prototype.getBoundingClientRect = function(this: HTMLElement) {
    if (this.classList.contains("line")) throw new Error("Diff navigation measured an individual code row");
    const index = this.classList.contains("workspace-code-page") ? [...this.parentElement!.children].indexOf(this) : -1;
    const top = index < 0 ? 0 : index*64*20-content.scrollTop;
    return {top,bottom:top+600} as DOMRect;
  };
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.querySelectorAll(".workspace-code-page")).toHaveLength(10);
  expect(content.querySelectorAll(".workspace-code-page .line")).toHaveLength(640);
  expect(content.querySelector(".workspace-code-width")?.getAttribute("aria-hidden")).toBe("true");
  expect(content.querySelector(".workspace-anchor")?.id).toBe("L64");
  expect(content.scrollTop).toBe(970);
  content.scrollLeft = 35;
  const next = f.files.querySelector<HTMLButtonElement>(".diff-next")!;
  next.click();
  expect(content.querySelector(".workspace-anchor")?.id).toBe("L561");
  expect(content.scrollTop).toBe(10_910);
  expect(content.scrollLeft).toBe(35);
  expect(next.disabled).toBe(true);
  f.document.body.replaceChildren();
});

test.each(["files", "chat"])("centers the first changed line on a fresh %s route once the reader is visible", async (pane) => {
  const url = "http://localhost/workspace/token?path=/project&entry=file.ts&kind=diff&pane=" + pane;
  const f = client(null, "", url, async (input) => ({ ok: true, json: async () => input.searchParams.get("api") === "diff"
    ? { html: '<pre class="git-diff"><code><span class="line diff-context" id="L1" data-top="0">context</span><span class="line diff-deletion" id="D80" data-top="800">before</span><span class="line diff-addition" id="L80" data-top="820">after</span></code></pre>', canViewFile: true }
    : { entries: [], total: 0, totalChanges: 0, page: 0, totalPages: 1, repository: true } }));
  const content = f.document.querySelector(".content-body") as HTMLElement; Object.defineProperty(content, "scrollHeight", { get: () => 2_000 });
  f.document.defaultView!.HTMLElement.prototype.getBoundingClientRect = function(this: HTMLElement) { const top = this === content ? 20 : 20 + Number(this.dataset.top) - content.scrollTop; return { top, bottom: top + 20 } as DOMRect; };
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  if (pane === "chat") { expect(content.scrollTop).toBe(0); (f.document.querySelector('[data-pane="files"]') as HTMLElement).click(); }
  expect(content.scrollTop).toBe(510); expect(f.document.querySelector(".workspace-anchor")!.id).toBe("D80");
  expect((f.document.querySelector(".diff-previous") as HTMLButtonElement).disabled).toBe(true);
  await vi.waitFor(() => expect(f.history.state!.route).toMatchObject({ tab: { hash: "#D80" } }));
  content.scrollTop = 0; content.dispatchEvent(new f.document.defaultView!.Event("scroll"));
  refreshPreview(f.files); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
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
  chooseDiffScope(f.document,"staged"); disabled();
  finish({ ok: true, json: async () => ({ html: '<pre class="git-diff"><code><span class="line diff-context" id="L1">unchanged</span></code></pre>', canViewFile: true }) });
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); disabled();
  f.fetcher.mockImplementationOnce(async () => ({ ok: false, json: async () => ({ error: "Git unavailable" }) }));
  refreshPreview(f.files); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); disabled();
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
  expect(f.document.querySelector('[data-kind="untracked"]')!.getAttribute("data-tooltip")).toBe("未跟踪");
  expect(f.document.querySelector('[data-kind="deleted"]')!.getAttribute("data-tooltip")).toBe("未暂存 · 删除");
  expect(f.document.querySelector('.change-file[data-tooltip="added.txt"]')!.getAttribute("aria-label")).toContain("added.txt · 已暂存 · 新增");
  expect(f.document.querySelector('[data-kind="conflict"]')!.getAttribute("data-tooltip")).toBe("冲突"); f.document.body.replaceChildren();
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
  expect([...f.document.querySelectorAll(".change-name")].map((name) => name.getAttribute("data-git-status"))).toEqual(states.map(([, code]) => code));
  expect(f.document.querySelector('.change-file[data-tooltip="1.txt"] .change-status')!.getAttribute("data-tooltip")).toBe("已暂存 · 新增 / 未暂存 · 修改");
  expect(f.document.querySelector('.change-file[data-tooltip="3.txt"] .change-status')!.getAttribute("data-kind")).toBe("deleted");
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
  if (mode === "files") f.files.refreshFiles();
  else (f.document.querySelector('[data-list="changes"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const summary = f.document.querySelector('summary[data-tooltip="src"]')!;
  expect(summary.querySelector("svg")).toBeNull(); expect(summary.firstElementChild!.textContent).toBe("src");
  expect(f.document.querySelector('summary[data-tooltip="src/lib"]')).toBeNull();
  const folder = summary.parentElement!; folder.setAttribute("open", ""); folder.dispatchEvent(new f.document.defaultView!.Event("toggle"));
  await vi.waitFor(() => expect(f.document.querySelector('summary[data-tooltip="src/lib"]')).not.toBeNull());
  expect(f.document.querySelectorAll(".file-navigation summary svg")).toHaveLength(0);
  const files = f.document.querySelectorAll(mode === "files" ? ".tree-file" : ".change-file"); expect(files).toHaveLength(2);
  for (const file of files) { expect(file.firstElementChild!.tagName.toLowerCase()).toBe("svg"); expect(file.children[1]!.textContent).toBeTruthy(); }
  expect(f.document.querySelector('.workspace-nav [data-pane="files"] svg')).not.toBeNull();
  expect(summary.querySelector(".directory-git-status.count-badge")!.textContent).toBe('2');expect(f.document.querySelector('summary[data-tooltip="src/lib"] .directory-git-status')!.textContent).toBe('1'); f.document.body.replaceChildren();
});

test("preserves tab scroll positions and aborts pending reads when unmounted", async () => {
  const f = client(); await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
  (f.document.querySelector(".tree-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelector(".content-body")!.textContent).toBe("file:all"));
  const content = f.document.querySelector(".content-body") as HTMLElement;
  content.scrollTop = 200; content.scrollLeft = 40;
  (f.files as typeof f.files & { openFile(path: string, kind: string): void }).openFile("other.ts", "file");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector('.file-tab button[data-tab-path="file.ts"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(content.scrollTop).toBe(200); expect(content.scrollLeft).toBe(40);
  let finish!: (response: Awaited<ReturnType<typeof f.fetcher>>) => void;
  f.fetcher.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
  f.files.refreshFiles();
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
    (bar.querySelector('button[data-tab-path="' + name + '"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    expect(bar.scrollLeft).toBe(150); expect([...bar.querySelectorAll(".file-tab")]).toEqual(rows);
  }
  expect(f.fetcher.mock.calls).toHaveLength(requests);
  files.openFile("file.ts", "file"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(bar.scrollLeft).toBe(0); expect([...bar.querySelectorAll(".file-tab")]).toEqual(rows); f.document.body.replaceChildren();
});

test("pins tabs in a separate icon rail, restores the pin on reload and keeps it independent of navigation history", async () => {
  const f = client();
  let saved: string;
  try {
    const files = f.files as typeof f.files & { openFile(path: string, kind: string): void };
    files.openFile("one.ts","file");
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const pins = f.document.querySelector<HTMLElement>(".file-pinned-tabs")!;
    const bar = f.document.querySelector(".file-tabs")!;
    const menu = f.document.querySelector<HTMLElement>(".workspace-reference-menu")!;
    const tab = f.document.querySelector<HTMLElement>('[data-tab-path="one.ts"]')!;
    const row = tab.closest(".file-tab")!;
    const bounds = () => ({left:5,top:5,right:110,bottom:30,width:105,height:25});
    Object.defineProperty(menu,"getBoundingClientRect",{value:bounds});
    Object.defineProperty(tab,"getBoundingClientRect",{value:bounds});
    const context = (label: string) => {
      tab.dispatchEvent(new f.document.defaultView!.Event("contextmenu",{bubbles:true,cancelable:true}));
      expect(menu.hidden).toBe(false);
      expect([...menu.children].map(item => item.textContent)).toEqual([label,"关闭右侧标签页","关闭其他标签页"]);
      (menu.firstElementChild as HTMLButtonElement).click();
    };
    const historyLength = f.history.length;
    context("固定");
    expect(pins.querySelector(".file-tab")).toBe(row);
    expect(pins.parentElement).toBe(bar.parentElement);
    expect(bar.contains(row)).toBe(false);
    expect(tab.querySelector<HTMLElement>(".tab-name")!.hidden).toBe(true);
    expect(row.querySelector<HTMLButtonElement>(".close-tab")!.hidden).toBe(true);
    expect(tab.querySelector("svg")).not.toBeNull();
    expect(tab.dataset.tooltip).toBe("one.ts");
    expect(f.history.length).toBe(historyLength);
    saved = f.document.defaultView!.location.href;

    files.openFile("two.ts","file");
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    context("取消固定");
    expect(bar.querySelector(".file-tab")).toBe(row);
    expect(tab.querySelector<HTMLElement>(".tab-name")!.hidden).toBe(false);
    expect(row.querySelector<HTMLButtonElement>(".close-tab")!.hidden).toBe(false);
    expect(pins.hidden).toBe(true);
    expect(f.history.state!.route.tab?.path).toBe("two.ts");
    f.history.back();
    expect(bar.contains(row)).toBe(true);
    expect(tab.getAttribute("aria-selected")).toBe("true");
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  } finally { f.document.body.replaceChildren(); }

  const reloaded = client(null,"",saved,undefined,"/project",undefined,undefined,undefined,false,{language:"en-US"});
  try {
    const selected = reloaded.document.querySelector<HTMLElement>('.file-pinned-tabs [role=tab]')!;
    expect(selected.dataset.tabPath).toBe("one.ts");
    expect(selected.getAttribute("aria-selected")).toBe("true");
    const menu = reloaded.document.querySelector<HTMLElement>(".workspace-reference-menu")!;
    const bounds = () => ({left:5,top:5,right:110,bottom:30,width:105,height:25});
    Object.defineProperty(menu,"getBoundingClientRect",{value:bounds});
    Object.defineProperty(selected,"getBoundingClientRect",{value:bounds});
    selected.dispatchEvent(new reloaded.document.defaultView!.Event("contextmenu",{bubbles:true,cancelable:true}));
    expect([...menu.children].map(item => item.textContent)).toEqual(["Unpin","Close Tabs to the Right","Close Other Tabs"]);
    expect(menu.querySelectorAll("button:disabled")).toHaveLength(2);
    await vi.waitFor(() => expect(reloaded.files.controllers.size).toBe(0));
  } finally { reloaded.document.body.replaceChildren(); }
});

function tabMenu(document: Document, path: string) {
  const tab = document.querySelector<HTMLElement>('[data-tab-path="'+path+'"]')!;
  const menu = document.querySelector<HTMLElement>(".workspace-reference-menu")!;
  const bounds = () => ({left:5,top:5,right:110,bottom:30,width:105,height:25});
  for (const node of [tab,menu]) Object.defineProperty(node,"getBoundingClientRect",{configurable:true,value:bounds});
  tab.dispatchEvent(new document.defaultView!.Event("contextmenu",{bubbles:true,cancelable:true}));
  expect(menu.hidden).toBe(false);
  const item = (label: string) => [...menu.querySelectorAll("button")].find(button => button.textContent === label)!;
  return {pin:menu.querySelector("button")!,right:item("关闭右侧标签页"),others:item("关闭其他标签页")};
}

test("closes tabs relative to the context tab, preserving pins, the surviving view and saved history", async () => {
  const f = client();
  try {
    const files = f.files as typeof f.files & {openFile(path:string,kind:string):void};
    const paths = () => [...f.document.querySelectorAll<HTMLElement>(".file-tab [role=tab]")].map(tab => tab.dataset.tabPath);
    for (const path of ["left.ts","target.ts","right.ts","pinned.ts"]) {
      files.openFile(path,path === "target.ts" ? "diff" : "file");
      await vi.waitFor(() => expect(files.controllers.size).toBe(0));
    }
    tabMenu(f.document,"pinned.ts").pin.click();
    files.openFile("https://example.invalid/","web");
    const frame = f.document.querySelector(".workspace-frame")!;
    f.document.querySelector<HTMLButtonElement>(".new-tab")!.click();
    files.openFile("left.ts","file");
    const preview = f.document.querySelector(".content-body")!.firstElementChild;
    const length = f.history.length;
    const menu = () => tabMenu(f.document,"target.ts");
    menu().right.click();
    expect(paths()).toEqual(["pinned.ts","left.ts","target.ts"]);
    expect(frame.isConnected).toBe(false);
    expect(f.document.querySelector(".content-body")!.firstElementChild).toBe(preview);
    expect(f.history.state!.route.tab?.path).toBe("left.ts");
    const {right,others} = menu();
    expect(right.disabled).toBe(true);
    expect(others.disabled).toBe(false);
    others.click();
    expect(paths()).toEqual(["pinned.ts","target.ts"]);
    expect(f.history.state!.route.tab?.path).toBe("target.ts");
    expect(f.history.length).toBe(length);
    expect(menu().others.disabled).toBe(true);
    const saved = JSON.parse(decodeURIComponent(f.document.defaultView!.location.hash.slice(11)));
    expect(saved.tabs.map((tab:{path:string}) => tab.path)).toEqual(["target.ts","pinned.ts"]);
    tabMenu(f.document,"pinned.ts").right.click();
    expect(paths()).toEqual(["pinned.ts"]);
    expect(f.history.state!.route.tab?.path).toBe("pinned.ts");
  } finally { f.document.body.replaceChildren(); }
});

test("closing other tabs respects terminal shutdown and keeps a failed terminal available", async () => {
  const f = client(null,"file.ts");
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    f.document.querySelector<HTMLButtonElement>(".new-tab")!.click();
    f.fetcher.mockImplementationOnce(async () => ({ok:true,json:async () => ({url:"http://localhost/terminal/Abcd1234"})}));
    f.document.querySelector<HTMLElement>("[data-launch=terminal]")!.click();
    await vi.waitFor(() => expect(f.document.querySelector(".workspace-terminal-frame")).not.toBeNull());
    const frame = f.document.querySelector(".workspace-terminal-frame")!;
    const close = vi.fn(async () => {}).mockRejectedValueOnce(new Error("busy"));
    Object.defineProperty(frame,"contentWindow",{value:{agentbotCloseWorkspaceTerminal:close,postMessage:vi.fn()}});
    tabMenu(f.document,"file.ts").others.click();
    await vi.waitFor(() => expect(f.document.querySelector<HTMLElement>('.file-tab[data-kind="terminal"] .close-tab')!.dataset.tooltip).toContain("busy"));
    expect(frame.isConnected).toBe(true);
    tabMenu(f.document,"file.ts").others.click();
    await vi.waitFor(() => expect(frame.isConnected).toBe(false));
    expect(close).toHaveBeenCalledTimes(2);
    expect(f.history.state!.route.tab?.path).toBe("file.ts");
  } finally { f.document.body.replaceChildren(); }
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

test("scrolls overflowing draft attachments with the wheel and keeps native horizontal and zoom gestures", async () => {
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const task = {id:"task-a",title:"Task",project:{name:"project",root:"/project"},workspace};
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") return {task,turns:[]};
    return {groups:[]};
  }}),"/project",undefined,base);
  try {
    await vi.waitFor(() => expect(f.document.querySelector(".session-chat-header h2")?.textContent).toBe("Task"));
    const attachments = f.document.querySelector<HTMLElement>(".session-draft-images")!, window = f.document.defaultView!;
    const input = f.document.querySelector<HTMLTextAreaElement>(".session-composer textarea")!;
    const files = Array.from({length:12},(_,index) => new File(["content"],`attachment-${index}.txt`));
    input.dispatchEvent(Object.assign(new window.Event("paste",{bubbles:true,cancelable:true}),{clipboardData:{files}}));
    expect(attachments.childElementCount).toBe(12);
    let left = 0;
    Object.defineProperties(attachments,{
      clientWidth:{value:100}, scrollWidth:{value:400},
      scrollLeft:{get:()=>left,set:(value:number)=>{left=value;}},
    });
    const wheel = (deltaY:number, deltaX = 0, extra:object = {}) => {
      const event = Object.assign(new window.Event("wheel",{bubbles:true,cancelable:true}),{deltaY,deltaX,deltaMode:0,...extra});
      attachments.firstElementChild!.dispatchEvent(event);
      return event.defaultPrevented;
    };
    expect(wheel(40)).toBe(true); expect(left).toBe(40);
    expect(wheel(2,0,{deltaMode:1})).toBe(true); expect(left).toBe(72);
    expect(wheel(40,0,{ctrlKey:true})).toBe(false); expect(left).toBe(72);
    expect(wheel(0,60)).toBe(false); expect(left).toBe(72);
    expect(wheel(400)).toBe(true); expect(left).toBe(300);
    expect(wheel(40)).toBe(false); expect(left).toBe(300);
    expect(wheel(-1,0,{deltaMode:2})).toBe(true); expect(left).toBe(200);
  } finally { f.document.body.replaceChildren(); }
});

test("reveals the chat scrollbar only while hovered or after scrolling from user input", async () => {
  vi.useFakeTimers();
  const base = "/workspace-app", workspace = "http://localhost/workspace/token?path=/project";
  const project = {id:"project",name:"project",root:"/project"};
  const f = client(null,"",workspace+"&task=task-a&pane=chat",async url => ({ok:true,json:async () => {
    if (url.pathname === base+"/session") return {csrf:"test-grant"};
    if (url.pathname === base+"/task") {
      const id = url.searchParams.get("task");
      return {task:{id,title:id,project,workspace},turns:[]};
    }
    return {groups:[],entries:[]};
  }}),"/project",undefined,base);
  try {
    const {document} = f, window = document.defaultView!;
    const app = document.querySelector<HTMLElement & {sessions:{choose(task:string):Promise<void>;setChatScrollTop(top:number):void}}>("agentbot-workspace")!;
    await vi.waitFor(() => expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("task-a"));
    const body = app.querySelector<HTMLElement>(".session-chat-body")!;
    let viewport = 300, height = 1_200;
    Object.defineProperties(body,{clientWidth:{value:400},clientHeight:{get:() => viewport},clientLeft:{value:0},clientTop:{value:0},
      scrollWidth:{value:400},scrollHeight:{get:() => height}});
    body.getBoundingClientRect = () => ({left:200,top:40,right:600,bottom:40+viewport} as DOMRect);
    Object.defineProperty(window,"innerHeight",{value:800,configurable:true});
    window.getComputedStyle = node => ({overflowX:"visible",overflowY:node === body ? "auto" : "visible"} as CSSStyleDeclaration);
    const overlay = () => app.querySelector<HTMLElement>('.workspace-scrollbar[data-region="chat"] .scrollbar-y');
    const event = (type:string,fields = {}) => body.dispatchEvent(Object.assign(new window.Event(type,{bubbles:true,cancelable:true}),fields));
    const scroll = async (top:number) => {
      body.scrollTop = top; event("scroll"); await vi.advanceTimersByTimeAsync(1);
    };
    await scroll(900);
    expect(overlay()).toBeNull();
    event("keydown",{key:"End"});
    app.sessions.setChatScrollTop(880);
    await scroll(880);
    expect(overlay()).toBeNull();
    event("keydown",{key:"ArrowDown"});
    viewport += 60; height -= 90;
    await scroll(750);
    expect(overlay()).toBeNull();
    event("pointerover",{pointerType:"touch"});
    await vi.advanceTimersByTimeAsync(1);
    expect(overlay()).toBeNull();

    event("pointerover",{pointerType:"mouse"});
    await vi.advanceTimersByTimeAsync(1);
    expect(overlay()).not.toBeNull();
    const initial = overlay()!.style.top;
    await scroll(640);
    expect(overlay()!.style.top).not.toBe(initial);
    event("pointerout",{pointerType:"mouse"});
    await vi.advanceTimersByTimeAsync(1);
    expect(overlay()).toBeNull();

    event("wheel",{deltaY:-60});
    await scroll(580);
    expect(overlay()).not.toBeNull();
    event("scrollend");
    await vi.advanceTimersByTimeAsync(650);
    await scroll(600);
    await vi.advanceTimersByTimeAsync(251);
    expect(overlay()).toBeNull();

    event("touchmove",{touches:[{}]});
    await scroll(540);
    expect(overlay()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(150);
    await scroll(520);
    await vi.advanceTimersByTimeAsync(800);
    expect(overlay()).not.toBeNull();
    await vi.advanceTimersByTimeAsync(101);
    expect(overlay()).toBeNull();

    event("keydown",{key:"PageUp"});
    await scroll(240);
    expect(overlay()).not.toBeNull();
    await app.sessions.choose("task-b");
    await scroll(100);
    expect(document.querySelector(".session-chat-header h2")?.textContent).toBe("task-b");
    expect(overlay()).toBeNull();
  } finally {
    f.document.body.replaceChildren();
    vi.useRealTimers();
  }
});

test.each(["file-tabs", "explorer-directory-tabs", "session-draft-images"])("shows the %s overlay scrollbar on hover or scroll without reserving space", async tabClass => {
  vi.useFakeTimers();
  const f = client();
  try {
    await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
    const bar = f.document.querySelector<HTMLElement>("."+tabClass) ?? f.document.createElement("div"), window = f.document.defaultView!;
    if (!bar.isConnected) { bar.className = tabClass; f.files.querySelector(".file-toolbar")!.append(bar); }
    Object.defineProperties(bar, {
      clientWidth: { get: () => bar.hidden ? 0 : 200 }, clientHeight: { get: () => bar.hidden ? 0 : 40 },
      scrollWidth: { get: () => 1_000 }, scrollHeight: { get: () => 40 }, clientLeft: { get: () => 0 }, clientTop: { get: () => 0 },
    });
    bar.scrollLeft = 0; bar.getBoundingClientRect = () => ({ left: 10, top: 20, right: 210, bottom: 60 } as DOMRect);
    Object.defineProperty(window, "innerWidth", { value: 1_200, configurable: true }); Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    window.getComputedStyle = (node: Element) => ({ overflowX: node === bar ? "auto" : "visible", overflowY: node === bar ? "hidden" : "visible" } as CSSStyleDeclaration);
    const region = tabClass === "session-draft-images" ? "attachments" : "tabs";
    const overlay = () => f.document.querySelector(`.workspace-scrollbar[data-region="${region}"]`);
    expect(overlay()).toBeNull(); bar.dispatchEvent(new window.Event("pointerover", { bubbles: true }));
    await vi.waitFor(() => expect(overlay()).not.toBeNull());
    expect((overlay()!.querySelector(".scrollbar-x") as HTMLElement).style.top).toBe(region === "tabs" ? "1px" : "37px");
    expect((overlay()!.querySelector(".scrollbar-x") as HTMLElement).style.width).toBe("40px");
    expect((overlay()!.querySelector(".scrollbar-y") as HTMLElement).hidden).toBe(true);
    expect((overlay()!.querySelector(".scrollbar-track-x") as HTMLElement).style.height).toBe("6px");
    expect(f.document.querySelector(".workspace-scrollbars")!.getAttribute("aria-hidden")).toBe("true");
    bar.dispatchEvent(new window.Event("pointerout", { bubbles: true })); await vi.waitFor(() => expect(overlay()).toBeNull());
    const touch = new window.Event("pointerover", { bubbles: true }); Object.assign(touch, { pointerType: "touch" }); bar.dispatchEvent(touch); expect(overlay()).toBeNull();
    bar.scrollLeft = 400; bar.dispatchEvent(new window.Event("scroll", { bubbles: true })); await vi.waitFor(() => expect(overlay()).not.toBeNull());
    expect((overlay()!.querySelector(".scrollbar-x") as HTMLElement).style.left).toBe("80px");
    const wheel = new window.Event('wheel',{bubbles:true,cancelable:true}); Object.assign(wheel,{deltaX:0,deltaY:40,deltaMode:0,ctrlKey:false,shiftKey:false});
    overlay()!.querySelector('.scrollbar-track-x')!.dispatchEvent(wheel); expect(bar.scrollLeft).toBe(440); expect(wheel.defaultPrevented).toBe(true);
    await vi.advanceTimersByTimeAsync(899);
    expect(overlay()).not.toBeNull();
    // The idle timer queues a render on the next animation frame.
    await vi.advanceTimersByTimeAsync(2);
    expect(overlay()).toBeNull();
    bar.dispatchEvent(new window.Event("pointerover", { bubbles: true })); await vi.waitFor(() => expect(overlay()).not.toBeNull());
    bar.hidden = true; await vi.waitFor(() => expect(overlay()).toBeNull());
  } finally {
    f.document.body.replaceChildren();
    vi.useRealTimers();
  }
  expect(f.document.querySelector(".workspace-scrollbars")).toBeNull();
});

test.each(['x','code-x','narrow-code-x','y'])("overlay scrollbar %s tracks seek and drag without moving the other axis or losing pointer capture", async variant => {
  const f = client(); await vi.waitFor(()=>expect(f.files.controllers.size).toBe(0));
  const reader = f.document.querySelector('.content-body') as HTMLElement, window = f.document.defaultView!, app = f.document.querySelector('agentbot-workspace')!;
  const narrow = variant === 'narrow-code-x', code = narrow || variant === 'code-x', axis = variant === 'y' ? 'y' : 'x';
  const left = variant === 'code-x' ? 60 : 10;
  if (narrow) Object.defineProperty(window,'innerWidth',{value:390,configurable:true});
  let node = reader;
  if (code) {
    reader.innerHTML = '<div class="workspace-code-layout"><div class="workspace-code-scroll"></div><pre class="workspace-code-gutter"></pre></div>';
    node = reader.querySelector(narrow ? '.workspace-code-layout' : '.workspace-code-scroll')!;
    Object.defineProperties(reader,{clientWidth:{get:()=>250},clientHeight:{get:()=>120},scrollWidth:{get:()=>250},scrollHeight:{get:()=>600},clientLeft:{get:()=>0},clientTop:{get:()=>0}});
    reader.getBoundingClientRect=()=>({left:10,top:20,right:260,bottom:140} as DOMRect);
    reader.scrollTop=23;
  }
  Object.defineProperties(node,{clientWidth:{get:()=>200},clientHeight:{get:()=>code?600:120},scrollWidth:{get:()=>1000},scrollHeight:{get:()=>600},clientLeft:{get:()=>0},clientTop:{get:()=>0}});
  node.getBoundingClientRect=()=>({left,top:20,right:left+200,bottom:code?620:140} as DOMRect); node.scrollLeft=axis==='x'?0:17; node.scrollTop=axis==='y'||code?0:23;
  Object.defineProperty(window,'innerHeight',{value:800,configurable:true});
  window.getComputedStyle=(target:Element)=>({overflowX:target===node||target===reader?'auto':'visible',overflowY:target===reader?'auto':target===node?'hidden':'visible'} as CSSStyleDeclaration);
  const pointer=(target:Element,type:string,coordinate:number,id=7,relatedTarget:Element|null=null)=>{
    const event=new window.Event(type,{bubbles:true,cancelable:true});
    Object.assign(event,{pointerId:id,pointerType:'mouse',button:0,clientX:axis==='x'?coordinate:204,clientY:axis==='y'?coordinate:134,relatedTarget}); target.dispatchEvent(event); return event;
  };
  node.dispatchEvent(new window.Event('pointerover',{bubbles:true}));
  const overlay=()=>f.document.querySelector<HTMLElement>(`.workspace-scrollbar[data-region=${code?'code':'content'}]`); await vi.waitFor(()=>expect(overlay()).not.toBeNull());
  const track=overlay()!.querySelector('.scrollbar-track-'+axis) as HTMLElement & {setPointerCapture(id:number):void;hasPointerCapture(id:number):boolean;releasePointerCapture(id:number):void};
  if (code) {
    expect(overlay()!.style.left).toBe(left+'px');
    expect(track.style.left).toBe('2px'); expect(track.style.top).toBe('108px');
    expect(track.style.width).toBe('184px');
  }
  let captured:number|undefined; track.setPointerCapture=vi.fn(id=>{captured=id;}); track.hasPointerCapture=id=>captured===id; track.releasePointerCapture=vi.fn(()=>{captured=undefined;});
  pointer(node,'pointerout',0,7,track); pointer(track,'pointerover',0); await vi.waitFor(()=>expect(overlay()).not.toBeNull());
  const property=axis==='x'?'scrollLeft':'scrollTop', other=axis==='x'?'scrollTop':'scrollLeft', maximum=axis==='x'?800:480, midpoint=axis==='x'?left+94:74;
  const historyLength=f.history.length; expect(pointer(track,'pointerdown',midpoint).defaultPrevented).toBe(true); expect(node[property]).toBe(maximum/2); expect(captured).toBe(7);
  expect(app.classList.contains('is-scrollbar-dragging')).toBe(true);
  pointer(track,'pointermove',3000,8); expect(node[property]).toBe(maximum/2);
  pointer(track,'pointermove',-3000); pointer(track,'pointermove',3000);
  expect(node[property]).toBe(maximum/2); await vi.waitFor(()=>expect(node[property]).toBe(maximum));
  expect((code?reader:node)[other]).toBe(axis==='x'?23:17); expect(f.history.length).toBe(historyLength);
  pointer(track,'pointerout',0); await vi.waitFor(()=>expect(overlay()).not.toBeNull());
  pointer(track,'pointermove',-3000);
  pointer(track,'pointerup',0,8); expect(captured).toBe(7); expect(node[property]).toBe(maximum);
  pointer(track,'pointerup',0); expect(node[property]).toBe(0); expect(captured).toBeUndefined(); expect(track.releasePointerCapture).toHaveBeenCalledWith(7);
  expect(app.classList.contains('is-scrollbar-dragging')).toBe(false);
  await vi.waitFor(()=>expect(overlay()).toBeNull(),{timeout:2000});
  node.scrollLeft=0; node.scrollTop=0; node.dispatchEvent(new window.Event('pointerover',{bubbles:true})); await vi.waitFor(()=>expect(overlay()).not.toBeNull());
  const thumbTrack=overlay()!.querySelector('.scrollbar-track-'+axis) as typeof track;
  thumbTrack.setPointerCapture=vi.fn(); thumbTrack.hasPointerCapture=()=>false; thumbTrack.releasePointerCapture=vi.fn();
  const initial=axis==='x'?left+12:32; pointer(thumbTrack,'pointerdown',initial); expect(node[property]).toBe(0);
  pointer(thumbTrack,'pointermove',initial+(axis==='x'?72:40)); await vi.waitFor(()=>expect(node[property]).toBe(maximum/2));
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
    (f.document.querySelector('.diff-highlight') as HTMLElement).click();
    expect(content.firstElementChild).toBe(preview); expect(details.open).toBe(false); expect(inner.scrollLeft).toBe(45);
    expect([content.scrollTop, content.scrollLeft]).toEqual([210, 25]);
    expect(f.document.querySelector('[aria-label="下载"], .toggle-file-preview, select:not([hidden])')).toBeNull();
    (f.document.querySelector('.diff-highlight') as HTMLElement).click();
    expect(content.firstElementChild).toBe(diff); expect(f.document.querySelector(".diff-highlight")).not.toBeNull();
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
  f.files.querySelector<HTMLButtonElement>(".workspace-address-field .refresh-address")!.click();
  await vi.waitFor(() => expect(content.textContent).toBe("updated"));
  expect(content.firstElementChild).not.toBe(first); expect(content.scrollTop).toBe(160); expect(f.fetcher.mock.calls).toHaveLength(calls + 1);
  const refreshed = content.firstElementChild; files.openFile("other.ts", "file"); expect(content.firstElementChild).toBe(other);
  files.openFile("file.ts", "file"); expect(content.firstElementChild).toBe(refreshed); expect(f.fetcher.mock.calls).toHaveLength(calls + 1);
  (f.document.querySelector('[aria-label="关闭 file.ts"]') as HTMLElement).click(); expect(content.firstElementChild).toBe(other);
  files.openFile("file.ts", "file"); await vi.waitFor(() => expect(content.textContent).toBe("file:all")); expect(f.fetcher.mock.calls).toHaveLength(calls + 2);
  const before = f.fetcher.mock.calls.length;
  openFilePalette(f.document, "ctrlKey", true);
  const refresh = [...f.document.querySelectorAll<HTMLButtonElement>(".command-palette-all [role=option]")]
    .find(option => option.textContent?.includes("Refresh Files"));
  expect(refresh).toBeDefined();
  refresh!.click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.fetcher.mock.calls.slice(before).some(([url]) => url.searchParams.get("api") === "file")).toBe(true); f.document.body.replaceChildren();
});

test("invalidates Diff content on scope and original-path changes without stale cached handlers", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const files = f.files as typeof f.files & { openFile(path: string, kind: string, original?: string): void };
  const content = f.document.querySelector(".content-body")!; files.openFile("renamed.ts", "diff", "old.ts");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const all = content.firstElementChild;
  const change = (mode: string) => chooseDiffScope(f.document,mode);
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
  refreshPreview(f.files); await vi.waitFor(() => expect(content.textContent).toContain("permission denied"));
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
  const src = f.document.querySelector('summary[data-tooltip="src"]')!.parentElement!;
  expect(f.document.querySelector('.change-file[data-tooltip="src/lib/one.ts"]')).toBeNull(); expect(f.document.querySelector(".load-more")).toBeNull();
  const expand = (details: HTMLElement) => { details.setAttribute("open", ""); details.dispatchEvent(new f.document.defaultView!.Event("toggle")); };
  expand(src); await vi.waitFor(() => expect(f.document.querySelector('summary[data-tooltip="src/lib"]')).not.toBeNull());
  const lib = f.document.querySelector('summary[data-tooltip="src/lib"]')!.parentElement!; expand(lib);
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(lib.querySelector(".change-name")!.textContent).toBe("one.ts");
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("entry")).toBe("src/lib");
  expect(f.document.querySelector('[data-list="changes"] .count-badge')!.textContent).toBe("6");
  const observer = f.observers.find((item) => item.target === lib.querySelector(".navigation-continuation"))!;
  lib.removeAttribute("open"); const calls = f.fetcher.mock.calls.length; observer.fire(); expect(f.fetcher.mock.calls).toHaveLength(calls); expand(lib);
  f.fetcher.mockImplementationOnce(async () => { throw new TypeError("Failed to fetch"); });
  observer.fire(); observer.fire();
  await vi.waitFor(() => expect(f.document.querySelector('.file-navigation button[aria-label="重试"]')).not.toBeNull());
  expect(f.document.querySelector('summary[data-tooltip="src/lib"]')!.parentElement).toBe(lib);
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries: [
    { name: "two.ts", path: "src/lib/two.ts", directory: false, originalPath: "old/two.ts", index: "R", worktree: " " },
  ], total: 2, totalChanges: 6, page: 1, totalPages: 2, repository: true, branch: "main" }) }));
  (f.document.querySelector('.file-navigation button[aria-label="重试"]') as HTMLElement).click();
  await vi.waitFor(() => expect(f.document.querySelectorAll(".change-file")).toHaveLength(4));
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("page")).toBe("1");
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("entry")).toBe("src/lib"); expect(f.document.querySelector(".navigation-continuation")).toBeNull();
  expect(f.document.querySelectorAll('summary[data-tooltip="src"]')).toHaveLength(1); expect(src.hasAttribute("open")).toBe(true); expect(lib.hasAttribute("open")).toBe(true);
  const renamed = lib.querySelector('.change-file[data-tooltip="old/two.ts → src/lib/two.ts"]')!;
  expect(renamed.querySelector(".change-name")!.textContent).toBe("two.ts"); expect(renamed.querySelector(".change-status")!.textContent).toBe("R");
  (renamed as HTMLElement).click(); await vi.waitFor(() => expect(f.document.querySelector(".content-body")!.textContent).toBe("diff:all"));
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("entry")).toBe("src/lib/two.ts");
  expect(new URL(String(f.fetcher.mock.lastCall![0])).searchParams.get("original")).toBe("old/two.ts");
  (f.document.querySelector(".mobile-list") as HTMLElement).click(); expect(f.files.dataset.view).toBe("list"); expect(src.hasAttribute("open")).toBe(true); expect(lib.hasAttribute("open")).toBe(true);
  (f.document.querySelector('[data-list="files"]') as HTMLElement).click(); (f.document.querySelector('[data-list="changes"]') as HTMLElement).click();
  expect(f.document.querySelector('summary[data-tooltip="src/lib"]')!.parentElement).toBe(lib);
  f.files.refreshFiles(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('summary[data-tooltip="src"]')!.parentElement!.hasAttribute("open")).toBe(true);
  expect(f.document.querySelector('summary[data-tooltip="src/lib"]')!.parentElement!.hasAttribute("open")).toBe(true);
  expect(f.document.querySelector('summary[data-tooltip="other"]')!.parentElement!.hasAttribute("open")).toBe(false);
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
  if (mode === "files") f.files.refreshFiles();
  else (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const node = (path: string) => f.document.querySelector('summary[data-tooltip="' + path + '"]')!.parentElement!;
  const toggle = (path: string, open: boolean) => { const folder = node(path); folder.toggleAttribute("open", open); folder.dispatchEvent(new f.document.defaultView!.Event("toggle")); };
  expect(node("outer").hasAttribute("open")).toBe(false); const length = f.history.length; toggle("outer", true);
  await vi.waitFor(() => expect(f.document.querySelector('summary[data-tooltip="outer/a/b/right"]')).not.toBeNull());
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  for (const path of ["outer", "outer/a", "outer/a/b"]) expect(node(path).hasAttribute("open")).toBe(true);
  for (const path of ["outer/a/b/left", "outer/a/b/right"]) expect(node(path).hasAttribute("open")).toBe(false);
  expect(f.history.length).toBe(length);
  const calls = f.fetcher.mock.calls.length, inner = node("outer/a"); toggle("outer/a", false); toggle("outer", false); toggle("outer", true);
  expect(node("outer/a")).toBe(inner); expect(inner.hasAttribute("open")).toBe(true); expect(f.fetcher.mock.calls).toHaveLength(calls);
  toggle("outer/a", false); f.document.defaultView!.dispatchEvent(new f.document.defaultView!.Event("beforeunload")); const url = f.document.defaultView!.location.href;
  f.files.refreshFiles(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(node("outer").hasAttribute("open")).toBe(true); expect(node("outer/a").hasAttribute("open")).toBe(false);
  f.document.body.replaceChildren(); const restored = client(null, "", url, response,'/project',f.storage); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelector('summary[data-tooltip="outer"]')!.parentElement!.hasAttribute("open")).toBe(true);
  expect(restored.document.querySelector('summary[data-tooltip="outer/a"]')!.parentElement!.hasAttribute("open")).toBe(false);
  expect(restored.document.querySelector('summary[data-tooltip="outer/a/b"]')).toBeNull(); restored.document.body.replaceChildren();
});

test.each(["files", "changes"].flatMap(mode => ["file", "mixed", "blocked", "paged", "empty"].map(stop => ({ mode, stop }))))("stops automatic $mode expansion at a $stop directory", async ({ mode, stop }) => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async input => {
    if (input.searchParams.get("api") !== (mode === "files" ? "tree" : "changes")) return original(input);
    const entry = input.searchParams.get("entry"), folder = { name: "child", path: "outer/child", directory: true, changes: 1, blocked: stop === "blocked", error: "denied" }, file = { name: "file.ts", path: "outer/file.ts", directory: false, index: "M", worktree: " " };
    const entries = entry ? stop === "file" ? [file] : stop === "mixed" ? [folder, file] : stop === "empty" ? [] : [folder] : [{ name: "outer", path: "outer", directory: true, changes: 1 }];
    return { ok: true, json: async () => ({ entries, total: entry && stop === "paged" ? 101 : entries.length, page: 0, totalPages: entry && stop === "paged" ? 2 : 1, totalChanges: 1, repository: true }) };
  });
  if (mode === "files") f.files.refreshFiles();
  else (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const folder = f.document.querySelector('summary[data-tooltip="outer"]')!.parentElement!; folder.setAttribute("open", ""); folder.dispatchEvent(new f.document.defaultView!.Event("toggle"));
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.fetcher.mock.calls.some(([url]) => url.searchParams.get("entry") === "outer/child")).toBe(false);
  expect(f.document.querySelector('summary[data-tooltip="outer/child"]')?.parentElement!.hasAttribute("open") ?? false).toBe(false);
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
  if (mode === "files") f.files.refreshFiles();
  else (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const folder = f.document.querySelector('summary[data-tooltip="outer"]')!.parentElement!;
  const toggle = (open: boolean) => { folder.toggleAttribute("open", open); folder.dispatchEvent(new f.document.defaultView!.Event("toggle")); };
  toggle(true); toggle(false); finish({ ok: true, json: async () => ({ entries: [{ name: "child", path: "outer/child", directory: true, changes: 1 }], total: 1, page: 0, totalPages: 1, totalChanges: 1, repository: true }) });
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const child = f.document.querySelector('summary[data-tooltip="outer/child"]')!.parentElement!; expect(child.hasAttribute("open")).toBe(false);
  toggle(true); await vi.waitFor(() => expect(child.textContent).toContain("read denied")); expect(child.hasAttribute("open")).toBe(true);
  (child.querySelector('button[aria-label="重试"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(child.querySelector(mode === "files" ? ".tree-file" : ".change-file")!.getAttribute("data-tooltip")).toBe("outer/child/file.ts"); f.document.body.replaceChildren();
});

test.each(["files", "changes"])("automatically loads the next %s directory page only once without a button or a history entry", async (mode) => {
  const f = client(null,"","http://localhost/workspace/token?path=/project&view=list"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const original = f.fetcher.getMockImplementation()!;
  f.fetcher.mockImplementation(async (input) => {
    const url = new URL(String(input)); if (url.searchParams.get("api") !== (mode === "files" ? "tree" : "changes")) return original(input);
    const page = Number(url.searchParams.get("page")), entries = Array.from({ length: page ? 1 : 100 }, (_, i) => {
      const name = "file-" + (page ? 100 : i) + ".ts"; return { name, path: name, directory: false, index: "M", worktree: " " };
    });
    return { ok: true, json: async () => ({ entries, page, total: 101, totalPages: 2, totalChanges: 101, repository: true, branch: "main" }) };
  });
  if (mode === "files") f.files.refreshFiles();
  else (f.document.querySelector('[data-list="changes"]') as HTMLElement).click();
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
  if (mode === "files") f.files.refreshFiles();
  else (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const folder = f.document.querySelector('summary[data-tooltip="src"]')!.parentElement!; folder.setAttribute("open", ""); folder.dispatchEvent(new f.document.defaultView!.Event("toggle"));
  expect(f.files.controllers.size).toBe(1); (f.document.querySelector(mode === "files" ? '[data-list="changes"]' : '[data-list="files"]') as HTMLElement).click();
  finish({ ok: true, json: async () => ({ entries: [{ name: "child.ts", path: "src/child.ts", directory: false, index: "M", worktree: " " }], page: 0, total: 1, totalPages: 1, totalChanges: 1, repository: true }) });
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); const calls = f.fetcher.mock.calls.length;
  (f.document.querySelector('[data-list="' + mode + '"]') as HTMLElement).click();
  expect(f.fetcher.mock.calls).toHaveLength(calls); expect(f.document.querySelector('summary[data-tooltip="src"]')!.parentElement).toBe(folder); expect(folder.hasAttribute("open")).toBe(true);
  expect(folder.querySelector(mode === "files" ? ".tree-file" : ".change-file")!.getAttribute("data-tooltip")).toBe("src/child.ts"); f.document.body.replaceChildren();
});

test("switches from the mobile list to content and returns without losing tabs or scroll", async () => {
  const f = client(null,"","http://localhost/workspace/token?path=/project&view=list"); await vi.waitFor(() => expect(f.document.querySelector(".tree-file")).not.toBeNull());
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
  refreshPreview(f.files);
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
    chooseDiffScope(f.document,"staged"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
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
  const f = client(null,"","http://localhost/workspace/token?path=/project&view=list"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const content = f.document.querySelector(".content-body") as HTMLElement, navigation = f.document.querySelector(".file-navigation") as HTMLElement;
  navigation.scrollTop = 180; (f.document.querySelector(".tree-file") as HTMLElement).click();
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); content.scrollTop = 200; content.scrollLeft = 40;
  (f.files as typeof f.files & { openFile(path: string, kind: string): void }).openFile("other.ts", "file");
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); content.scrollTop = 390;
  expect(f.history.length).toBe(3); f.history.back(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelector('[aria-selected="true"]')!.getAttribute("data-tab-path")).toBe("file.ts");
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
  expect(f.history.state!.route.listMode).toBe("changes"); expect(f.document.querySelector('[aria-selected="true"]')!.getAttribute("data-tab-path")).toBe("other.ts");
  f.document.body.replaceChildren();
});

test("navigates back from file content to its Diff scope, list mode and workspace pane", async () => {
  const f = client(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const fileTree = f.document.querySelector(".file-navigation")!, content = f.document.querySelector(".content-body") as HTMLElement;
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const changes = f.document.querySelector(".file-navigation")!;
  (f.document.querySelector(".change-file") as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); content.scrollTop = 200;
  chooseDiffScope(f.document,"staged"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); content.scrollTop = 100;
  (f.document.querySelector('.diff-highlight') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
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
  expect(restored.files.dataset.view).toBe("content"); expect(restored.document.querySelector('[aria-selected="true"]')!.getAttribute("data-tab-path")).toBe("file.ts");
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
  await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); chooseDiffScope(f.document,"staged"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const content = f.document.querySelector(".content-body") as HTMLElement; content.scrollTop = 340; content.scrollLeft = 25;
  (f.document.querySelector('button[data-pane="chat"]') as HTMLElement).click(); const url = f.document.defaultView!.location.href;
  expect(new URL(url).searchParams.get("entry")).toBe(path); expect(new URL(url).searchParams.get("original")).toBe(original); expect(url).not.toContain("diff:staged");
  f.document.body.replaceChildren(); const restored = client(null, "", url); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelector("agentbot-workspace")!.getAttribute("data-pane")).toBe("chat"); expect(restored.files.dataset.view).toBe("content");
  expect(restored.document.querySelectorAll(".file-tab")).toHaveLength(2); expect(restored.document.querySelector('[aria-selected="true"]')!.getAttribute("data-tab-path")).toBe(path);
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
  const f = client(null,"","http://localhost/workspace/token?path=/project&view=list",response); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  const loadNext = () => { const sentinel = f.document.querySelector(".navigation-continuation")!; f.observers.find(observer => observer.target === sentinel)!.fire(); };
  const expand = (path: string) => { const node = f.document.querySelector('summary[data-tooltip="' + path + '"]')!.parentElement!; node.setAttribute("open", ""); node.dispatchEvent(new f.document.defaultView!.Event("toggle")); };
  loadNext(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expand("z-last"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  (f.document.querySelector(".file-navigation") as HTMLElement).scrollTop = 150;
  (f.document.querySelector('[data-list="changes"]') as HTMLElement).click(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expand("src"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); expand("src/lib"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  loadNext(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0)); (f.document.querySelector(".file-navigation") as HTMLElement).scrollTop = 270;
  f.document.defaultView!.dispatchEvent(new f.document.defaultView!.Event("beforeunload")); const url = f.document.defaultView!.location.href; f.document.body.replaceChildren();
  expect(decodeURIComponent(url)).not.toContain('"expanded"'); expect(decodeURIComponent(url)).not.toContain('"pages"');
  const restored = client(null, "", url, response,'/project',f.storage); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelectorAll(".change-file")).toHaveLength(123); expect((restored.document.querySelector(".file-navigation") as HTMLElement).scrollTop).toBe(270);
  expect(restored.document.querySelector('summary[data-tooltip="src/lib"]')!.parentElement!.hasAttribute("open")).toBe(true);
  (restored.document.querySelector('[data-list="files"]') as HTMLElement).click(); await vi.waitFor(() => expect(restored.files.controllers.size).toBe(0));
  expect(restored.document.querySelector('summary[data-tooltip="z-last"]')!.parentElement!.hasAttribute("open")).toBe(true);
  expect(restored.document.querySelector('.tree-file[data-tooltip="z-last/child.ts"]')).not.toBeNull(); expect((restored.document.querySelector(".file-navigation") as HTMLElement).scrollTop).toBe(150);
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
  expect(f.files.dataset.view).toBe("content"); expect(f.files.querySelector(".workspace-launchpad")).not.toBeNull();
  expect(f.document.querySelector('.workspace-notice[role="status"]')!.textContent).toContain("无法还原");
  expect(f.fetcher.mock.calls.every(([url]) => !["file","diff"].includes(url.searchParams.get("api") || ""))).toBe(true); f.document.body.replaceChildren();
});

test("does not append duplicate pages if a directory shrinks while restoring or scrolling", async () => {
  const f = client(null,"","http://localhost/workspace/token?path=/project&view=list"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries: [{ name: "file.ts", path: "file.ts", directory: false }], total: 101, page: 0, totalPages: 2 }) }));
  f.files.refreshFiles(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  f.fetcher.mockImplementationOnce(async () => ({ ok: true, json: async () => ({ entries: [{ name: "file.ts", path: "file.ts", directory: false }], total: 1, page: 0, totalPages: 1 }) }));
  f.observers.find(observer => observer.target === f.document.querySelector(".navigation-continuation"))!.fire(); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
  expect(f.document.querySelectorAll(".tree-file")).toHaveLength(1); expect(f.document.querySelector(".navigation-message.error")!.textContent).toContain("目录内容发生变化"); f.document.body.replaceChildren();
});

test.each(["files", "changes"])("returns directly to the %s list from either folder control without losing tabs or reading position", async (mode) => {
  const f = client(null,"","http://localhost/workspace/token?path=/project&view=list"); await vi.waitFor(() => expect(f.files.controllers.size).toBe(0));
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
    expect(f.document.querySelector('[aria-selected="true"]')!.getAttribute("data-tab-path")).toBe("other.ts");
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
