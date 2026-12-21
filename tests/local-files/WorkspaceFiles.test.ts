import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseHTML } from "linkedom";
import { afterEach, expect, test, vi } from "vitest";
import { parseWorkspaceNumstat, parseWorkspaceStatus, readWorkspaceGitStatus, readWorkspaceAddress, readWorkspaceChanges, readWorkspaceEntries, readWorkspaceFileVersions, createWorkspaceDiff, readWorkspaceDirectory, readWorkspaceTree, resolveWorkspacePath, type WorkspaceDiffMode } from "../../src/local-files/WorkspaceFiles.js";
import { renderFileDocument } from "../../src/rendering/FileDocument.js";

const directories: string[] = [];
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); for (const root of directories.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
function directory() { const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-workspace-")); directories.push(root); return fs.realpathSync(root); }
function git(root: string, ...args: string[]) {
  return execFileSync("git", ["-c", "core.autocrlf=false", "-c", "core.hooksPath=/dev/null", ...args], {
    cwd: root, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: path.join(root, "absent-global-config") },
  });
}
function repository(commit = true) {
  const root = directory(); git(root, "init"); git(root, "config", "core.autocrlf", "false");
  git(root, "config", "user.name", "Workspace Test"); git(root, "config", "user.email", "workspace@example.invalid");
  if (commit) { fs.writeFileSync(path.join(root, "file.ts"), "const value = 1;\n"); git(root, "add", "."); git(root, "commit", "-m", "initial"); }
  return root;
}

test.runIf(process.platform === "win32")("compares Git and Workspace paths consistently through Windows short-name aliases", async (context) => {
  const root = repository();
  fs.mkdirSync(path.join(root, "nested"));
  fs.writeFileSync(path.join(root, "nested/file.txt"), "old\n");
  git(root, "add", "."); git(root, "commit", "-m", "nested source");
  const shortRoot = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:AGENT_BOT_TEST_PATH).ShortPath"], {
    env: { ...process.env, AGENT_BOT_TEST_PATH: root }, encoding: "utf8", windowsHide: true,
  }).trim();
  if (path.resolve(shortRoot).toLowerCase() === fs.realpathSync.native(root).toLowerCase()) context.skip();
  fs.writeFileSync(path.join(root, "nested/file.txt"), "new\n");
  const nested = path.join(shortRoot, "nested");
  const status = await readWorkspaceGitStatus(nested, { lineStats: true });
  expect(status.changes).toMatchObject([{ path: "file.txt", additions: 1, deletions: 1 }]);
  expect(status.lineStatsError).toBeUndefined();
  const versions = await readWorkspaceFileVersions(nested, "file.txt", "all");
  expect(versions.before.toString()).toBe("old\n");
  expect(versions.after.toString()).toBe("new\n");
  fs.unlinkSync(path.join(root, "nested/file.txt"));
  const deleted = await readWorkspaceFileVersions(nested, "file.txt", "all");
  expect(deleted.before.toString()).toBe("old\n");
  expect(deleted.after).toHaveLength(0);
  expect(() => resolveWorkspacePath(nested, "../file.ts")).toThrow("项目范围之外");
}, 20_000);

test("preloads at most 300 file and directory records without changing default directory pagination", async () => {
  const root = directory(); fs.mkdirSync(path.join(root, "src/lib"), { recursive: true }); fs.mkdirSync(path.join(root, ".git"));
  fs.writeFileSync(path.join(root, ".git/secret"), "private");
  for (let index = 0; index < 298; index++) fs.writeFileSync(path.join(root, "src/lib/file-" + index + ".txt"), "content");
  const small = await readWorkspaceTree(root); expect("preloaded" in small && small.preloaded).toHaveLength(300);
  expect(readWorkspaceDirectory(root, "src/lib", 0).entries).toHaveLength(100);
  fs.writeFileSync(path.join(root, "one-more.txt"), "content"); const large = await readWorkspaceTree(root);
  expect("preloaded" in large && large.preloaded).toBeUndefined();
});

test("bounded filtering reports truncation and supports explicit directory prefixes without traversing symlinks", async () => {
  const root = directory(), outside = directory(); fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  fs.symlinkSync(outside, path.join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  for (let index = 0; index < 305; index++) fs.writeFileSync(path.join(root, "src/match-" + index + ".txt"), "content");
  const data = await readWorkspaceTree(root, "src/match");
  expect("entries" in data && data.entries).toHaveLength(300); expect("truncated" in data && data.truncated).toBe(true);
  const escaped = await readWorkspaceTree(root, "secret"); expect("entries" in escaped && escaped.entries).toEqual([]);
  await expect(readWorkspaceTree(root, "escape/secret")).rejects.toThrow("项目范围之外");
  await expect(readWorkspaceTree(root, "../secret")).rejects.toThrow("项目范围之外");
  await expect(readWorkspaceTree(root, ".git/config")).rejects.toThrow("Git 内部");
});

test("address matches use complete relative paths, return only files and work without Git", async () => {
  const root=directory(); for(const folder of ['src/editor','docs','src/editor2'])fs.mkdirSync(path.join(root,folder),{recursive:true});
  for(const file of ['src/editor/main.ts','docs/main.ts','src/editor2/helper.xyz','example.invalid'])fs.writeFileSync(path.join(root,file),'content');
  vi.stubEnv('PATH','');
  const data=await readWorkspaceAddress(root,'src/editor/','src/editor/');
  expect(data.entries).toMatchObject([{path:'src/editor/main.ts',directory:false}]); expect(data.exact).toBeUndefined(); expect(data.truncated).toBe(false);
  expect((await readWorkspaceAddress(root,'example.invalid')).exact).toBe('example.invalid');
  const slashes=await readWorkspaceAddress(root,'src'+String.fromCharCode(92)+'editor/main.ts','src'+String.fromCharCode(92)+'editor'+String.fromCharCode(92));
  expect(slashes.exact).toBe('src/editor/main.ts');expect(slashes.entries.map(item=>item.path)).toEqual(['src/editor/main.ts']);
  if(process.platform==='win32'){const upper=await readWorkspaceAddress(root,'SRC/EDITOR/MAIN.TS','SRC/EDITOR/MAIN.TS');expect(upper.exact?.toLowerCase()).toBe('src/editor/main.ts');expect(upper.entries).toHaveLength(1);}
  expect((await readWorkspaceAddress(root,'main.ts','main.ts')).entries.map(item=>item.path)).toEqual(['docs/main.ts','src/editor/main.ts']);
  expect((await readWorkspaceAddress(root,'main.ts')).exact).toBeUndefined();
  expect((await readWorkspaceAddress(root,'missing.xyz')).entries).toEqual([]);
});

test("address exact matches are independent of bounded suggestions and preserve literal path characters", async () => {
  const root=directory();fs.mkdirSync(path.join(root,'src'));
  for(let index=0;index<305;index++)fs.writeFileSync(path.join(root,'src/item-'+String(index).padStart(3,'0')+'.unknown'),'file');
  const data=await readWorkspaceAddress(root,'src/item-304.unknown','src/item');expect(data.exact).toBe('src/item-304.unknown');expect(data.entries).toHaveLength(20);expect(data.entries[0]!.path).toBe(data.exact);expect(data.truncated).toBe(true);
  fs.writeFileSync(path.join(root,'src/中文 [x]#name.xyz'),'literal');expect((await readWorkspaceAddress(root,'src/中文 [x]#name.xyz')).exact).toBe('src/中文 [x]#name.xyz');
});

test("address lookup and suggestions enforce workspace boundaries and hide inaccessible links", async () => {
  const root=directory(),outside=directory();fs.writeFileSync(path.join(outside,'secret.txt'),'secret');
  fs.symlinkSync(outside,path.join(root,'escape'),process.platform==='win32'?'junction':'dir');
  fs.mkdirSync(path.join(root,'.git'));fs.writeFileSync(path.join(root,'.git','config'),'private');
  for(const entry of ['../secret.txt',outside,'.git/config','escape/secret.txt'])await expect(readWorkspaceAddress(root,entry,entry)).rejects.toThrow();
  expect((await readWorkspaceAddress(root,'secret','secret')).entries).toEqual([]);
  await expect(readWorkspaceAddress(root,'a'.repeat(4097))).rejects.toThrow('路径过长');
});

test("small Git change trees include ancestors once and filtering retains status and rename metadata", async () => {
  const root = repository(); fs.mkdirSync(path.join(root, "src/lib"), { recursive: true });
  fs.writeFileSync(path.join(root, "src/lib/new.ts"), "new"); fs.writeFileSync(path.join(root, "file.ts"), "changed");
  const small = await readWorkspaceChanges(root, "", 0, { prefetch: true });
  expect("preloaded" in small && small.preloaded).toHaveLength(4);
  const filtered = await readWorkspaceChanges(root, "", 0, { query: "src/" });
  expect(filtered.entries).toMatchObject([{ path: "src/lib/new.ts", directory: false, untracked: true }]);
  expect(filtered).toMatchObject({directoryChanges:expect.arrayContaining([{path:'src',changes:1,additions:1,deletions:0},{path:'src/lib',changes:1,additions:1,deletions:0}])});
  for (let index = 0; index < 298; index++) fs.writeFileSync(path.join(root, "src/lib/new-" + index + ".txt"), "content");
  const large = await readWorkspaceChanges(root, "", 0, { prefetch: true }); expect("preloaded" in large && large.preloaded).toBe(false);
}, 20_000);
async function readWorkspaceDiff(root: string, entry: string, mode: WorkspaceDiffMode, original?: string): Promise<string> {
  const versions = await readWorkspaceFileVersions(root, entry, mode, original);
  return createWorkspaceDiff(root, versions.before.toString("utf8"), versions.after.toString("utf8"));
}

test("file trees attach Git status to files and aggregate both rename parents without marking clean entries", async () => {
  const root = repository(); fs.mkdirSync(path.join(root,'old')); fs.mkdirSync(path.join(root,'src'));
  fs.writeFileSync(path.join(root,'old/rename.ts'),'original\n'); fs.writeFileSync(path.join(root,'src/clean.ts'),'clean\n'); git(root,'add','.'); git(root,'commit','-m','tracked trees');
  git(root,'mv','old/rename.ts','src/renamed.ts'); fs.writeFileSync(path.join(root,'file.ts'),'modified\n'); fs.writeFileSync(path.join(root,'src/new.ts'),'new\n');
  const data = await readWorkspaceEntries(root,'',0,{prefetch:true});
  expect(data.entries).toEqual(expect.arrayContaining([expect.objectContaining({path:'file.ts',index:' ',worktree:'M'}),expect.objectContaining({path:'old',directory:true,changes:1}),expect.objectContaining({path:'src',directory:true,changes:2})]));
  const preloaded = 'preloaded' in data ? data.preloaded : undefined;
  expect(preloaded).toEqual(expect.arrayContaining([expect.objectContaining({path:'src/renamed.ts',index:'R',originalPath:'old/rename.ts'}),expect.objectContaining({path:'src/new.ts',untracked:true})]));
  expect(preloaded!.find(item=>item.path==='src/clean.ts')).not.toHaveProperty('index');
  const nested = await readWorkspaceEntries(root,'src',0); expect(nested.entries!.find(item=>item.path==='src/renamed.ts')).toMatchObject({index:'R',originalPath:'old/rename.ts'});
  const filtered = await readWorkspaceEntries(root,'',0,{query:'src/renamed'}); expect(filtered.entries).toMatchObject([{path:'src/renamed.ts',index:'R'}]);expect(filtered).toMatchObject({directoryChanges:[{path:'src',changes:2}]});
  const clean = await readWorkspaceEntries(root,'',0,{query:'src/clean'});expect(clean.entries![0]).not.toHaveProperty('index');expect(clean).toMatchObject({directoryChanges:[{path:'src',changes:2}]});
},20_000);

test("filtered directory counts include unmatched changes and count staged plus unstaged changes only once", async () => {
  const root=repository();fs.mkdirSync(path.join(root,'src/lib'),{recursive:true});
  for(const name of ['src/lib/selected.ts','src/lib/deleted.ts','src/outside.ts'])fs.writeFileSync(path.join(root,name),'initial');git(root,'add','.');git(root,'commit','-m','initial directory counts');
  fs.writeFileSync(path.join(root,'src/lib/selected.ts'),'staged');git(root,'add','src/lib/selected.ts');fs.appendFileSync(path.join(root,'src/lib/selected.ts'),'unstaged');fs.unlinkSync(path.join(root,'src/lib/deleted.ts'));fs.writeFileSync(path.join(root,'src/lib/new.ts'),'new');fs.writeFileSync(path.join(root,'src/outside.ts'),'modified');
  for(const read of [readWorkspaceEntries,readWorkspaceChanges]){const data=await read(root,'',0,{query:'src/lib/selected'});expect(data.entries).toHaveLength(1);expect(data).toMatchObject({directoryChanges:expect.arrayContaining([{path:'src',changes:4,additions:3,deletions:3},{path:'src/lib',changes:3,additions:2,deletions:2}])});}
},20_000);

test("file trees mark ignored files and directories without marking tracked files or negated patterns", async () => {
  const root = repository(); fs.mkdirSync(path.join(root, "build/nested"), { recursive: true }); fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "tracked.log"), "tracked"); git(root, "add", "tracked.log"); git(root, "commit", "-m", "tracked log");
  fs.writeFileSync(path.join(root, ".gitignore"), "/build/\n*.log\n!keep.log\n");
  fs.appendFileSync(path.join(root, ".git/info/exclude"), "\nlocal.cache\n");
  for (const name of ["build/nested/main.cc", "src/debug.log", "src/keep.log", "debug.log", "keep.log", "local.cache"]) fs.writeFileSync(path.join(root, name), "readable");
  const snapshot = fs.readFileSync(path.join(root, ".git/index"));
  const data = await readWorkspaceEntries(root, "", 0, { prefetch: true }), preloaded = "preloaded" in data ? data.preloaded! : [];
  for (const name of ["build", "build/nested", "build/nested/main.cc", "src/debug.log", "debug.log", "local.cache"]) expect(preloaded.find(item => item.path === name)).toMatchObject({ ignored: true });
  for (const name of ["tracked.log", "keep.log", "src/keep.log", "src"]) expect(preloaded.find(item => item.path === name)).not.toHaveProperty("ignored");
  expect(data.entries!.find(item => item.path === "build")).toMatchObject({ ignored: true, blocked: false });
  const nested = await readWorkspaceEntries(root, "build/nested", 0); expect(nested.entries).toMatchObject([{ path: "build/nested/main.cc", ignored: true }]);
  const filtered = await readWorkspaceEntries(root, "", 0, { query: "build/nested/main" });
  expect(filtered.entries).toMatchObject([{ path: "build/nested/main.cc", ignored: true }]);
  expect("ignoredPaths" in filtered && filtered.ignoredPaths).toEqual(expect.arrayContaining(["build", "build/nested"]));
  expect((await readWorkspaceChanges(root, "", 0, { prefetch: true })).totalChanges).toBe(3);
  expect(fs.readFileSync(path.join(root, ".git/index"))).toEqual(snapshot);
}, 20_000);

test("ignored status is relative to nested workspaces and handles literal special-character paths", async () => {
  const root = repository(), nested = path.join(root, "project"); fs.mkdirSync(nested);
  const names = ["中文 [x].log", "-option.log", ...(process.platform === "win32" ? [] : ["line\nfile.log"])];
  fs.writeFileSync(path.join(root, ".gitignore"), "*.log\n/project/cache/\n"); fs.mkdirSync(path.join(nested, "cache"));
  for (const name of names) fs.writeFileSync(path.join(nested, name), "ignored");
  fs.writeFileSync(path.join(nested, "cache/main.py"), "ignored code"); fs.writeFileSync(path.join(nested, "main.py"), "visible");
  const data = await readWorkspaceEntries(nested, "", 0);
  for (const name of [...names, "cache"]) expect(data.entries!.find(item => item.path === name)).toMatchObject({ ignored: true });
  expect(data.entries!.find(item => item.path === "main.py")).toMatchObject({ untracked: true });
  expect(data.entries!.find(item => item.path === "main.py")).not.toHaveProperty("ignored");
  const filtered = await readWorkspaceEntries(nested, "", 0, { query: "cache/main" }); expect(filtered.entries).toMatchObject([{ path: "cache/main.py", ignored: true }]);
  expect("ignoredPaths" in filtered && filtered.ignoredPaths).toContain("cache");
}, 20_000);

test("file-tree status covers every directory page while optional Git failures leave files readable", async () => {
  const root = repository(); for(let index=0;index<105;index++)fs.writeFileSync(path.join(root,'item-'+String(index).padStart(3,'0')+'.txt'),'new');
  const page = await readWorkspaceEntries(root,'',1); expect(page.entries).toHaveLength(6); expect(page.entries!.every(item=>'untracked' in item && item.untracked)).toBe(true);
  vi.stubEnv('PATH',''); const unavailable = await readWorkspaceEntries(root,'',0,{prefetch:true}); expect('gitError' in unavailable && unavailable.gitError).toContain('未找到 Git'); expect(unavailable.entries).toHaveLength(100);
  await expect(readWorkspaceEntries(root,'../outside',0)).rejects.toThrow('项目范围之外');
},20_000);

test("parses NUL-delimited paths, renames, simultaneous changes and conflicts", () => {
  const data = parseWorkspaceStatus("MM file.ts\0R  renamed.ts\0original.ts\0?? 中文 [x]\nfile.txt\0UU conflict.ts\0");
  expect(data).toEqual([
    { path: "file.ts", index: "M", worktree: "M", untracked: false, conflict: false },
    { path: "renamed.ts", originalPath: "original.ts", index: "R", worktree: " ", untracked: false, conflict: false },
    { path: "中文 [x]\nfile.txt", index: "?", worktree: "?", untracked: true, conflict: false },
    { path: "conflict.ts", index: "U", worktree: "U", untracked: false, conflict: true },
  ]);
  expect(() => parseWorkspaceStatus("R  missing.ts\0")).toThrow("重命名状态不完整");
});

test("parses line statistics with literal paths, NUL-delimited renames and binary markers", () => {
  const stats = parseWorkspaceNumstat("2\t1\t中文 [x]\tfile.ts\0" + "0\t0\t\0old/name.ts\0new/name.ts\0" + "-\t-\tbinary.bin\0" + "3\t4\tline\nname.txt\0");
  expect([...stats]).toEqual([["中文 [x]\tfile.ts", { additions: 2, deletions: 1 }], ["new/name.ts", { additions: 0, deletions: 0 }], ["binary.bin", {}], ["line\nname.txt", { additions: 3, deletions: 4 }]]);
  for (const invalid of ["bad\0", "1\t2\t\0old\0", "-\t2\tfile\0", "9007199254740992\t0\tfile\0"])
    expect(() => parseWorkspaceNumstat(invalid)).toThrow("Git");
});

test("line counts use net HEAD changes for mixed staging, deletions, staged additions and renames", async () => {
  const root = repository(); fs.mkdirSync(path.join(root, "src/lib"), { recursive: true });
  const original = "one\ntwo\nthree\nfour\nfive\nsix\nseven\neight\n";
  for (const [file, content] of [["src/lib/main.ts", "one\ntwo\nthree\n"], ["src/deleted.ts", "gone\nremoved\n"], ["src/old.ts", original], ["src/clean.ts", "clean\n"]]) fs.writeFileSync(path.join(root, file!), content!);
  git(root, "add", "."); git(root, "commit", "-m", "line count baseline");
  fs.writeFileSync(path.join(root, "file.ts"), "staged\n"); git(root, "add", "file.ts"); fs.writeFileSync(path.join(root, "file.ts"), "const value = 1;\n");
  fs.writeFileSync(path.join(root, "src/lib/main.ts"), "one\nstaged\nthree\n"); git(root, "add", "src/lib/main.ts");
  fs.writeFileSync(path.join(root, "src/lib/main.ts"), "one\nchanged\nadded\nthree\n");
  fs.unlinkSync(path.join(root, "src/deleted.ts")); git(root, "mv", "src/old.ts", "src/renamed.ts"); fs.appendFileSync(path.join(root, "src/renamed.ts"), "nine\n");
  fs.writeFileSync(path.join(root, "src/staged.ts"), "a\nb\n"); git(root, "add", "src/staged.ts"); fs.appendFileSync(path.join(root, "src/staged.ts"), "c\n");
  fs.writeFileSync(path.join(root, "src/lib/new.py"), "first\r\nsecond");
  const index = fs.readFileSync(path.join(root, ".git/index"));
  const status = await readWorkspaceGitStatus(root, { lineStats: true }); expect(status.lineStatsError).toBeUndefined();
  const changes = new Map(status.changes.map(item => [item.path, item]));
  for (const [file, additions, deletions] of [["file.ts", 0, 0], ["src/lib/main.ts", 2, 1], ["src/deleted.ts", 0, 2], ["src/renamed.ts", 1, 0], ["src/staged.ts", 3, 0], ["src/lib/new.py", 2, 0]] as const)
    expect(changes.get(file)).toMatchObject({ additions, deletions });
  expect(changes.get("src/renamed.ts")).toMatchObject({ originalPath: "src/old.ts" });
  for (const read of [readWorkspaceEntries, readWorkspaceChanges]) {
    const data = await read(root, "", 0, { prefetch: true });
    expect(data.entries).toEqual(expect.arrayContaining([expect.objectContaining({ path: "src", changes: 5, additions: 8, deletions: 3 })]));
    expect("preloaded" in data && data.preloaded).toEqual(expect.arrayContaining([expect.objectContaining({ path: "src/lib", changes: 2, additions: 4, deletions: 1 })]));
    const filtered = await read(root, "", 0, { query: "src/lib/main" });
    expect(filtered.entries).toMatchObject([{ additions: 2, deletions: 1 }]);
    expect(filtered).toMatchObject({ directoryChanges: expect.arrayContaining([{ path: "src", changes: 5, additions: 8, deletions: 3 }, { path: "src/lib", changes: 2, additions: 4, deletions: 1 }]) });
  }
  expect(fs.readFileSync(path.join(root, ".git/index"))).toEqual(index);
  expect((await readWorkspaceGitStatus(root)).changes[0]).not.toHaveProperty("additions");
}, 20_000);

test("initial repositories count current text lines while binary and oversized files remain uncounted", async () => {
  const root = repository(false); fs.mkdirSync(path.join(root, "src"));
  fs.writeFileSync(path.join(root, "src/staged.ts"), "old\n"); git(root, "add", "."); fs.writeFileSync(path.join(root, "src/staged.ts"), "one\ntwo\n");
  fs.writeFileSync(path.join(root, "src/new.py"), "one\ntwo\nthree"); fs.writeFileSync(path.join(root, "src/empty.txt"), "");
  fs.writeFileSync(path.join(root, "src/binary.bin"), Buffer.from([1, 0, 10, 10])); fs.writeFileSync(path.join(root, "src/large.txt"), "x".repeat(2 * 1024 * 1024 + 1));
  const data = await readWorkspaceChanges(root, "src", 0); expect(data).not.toHaveProperty("gitError");
  const files = new Map(data.entries.map(item => [item.path, item]));
  expect(files.get("src/staged.ts")).toMatchObject({ additions: 2, deletions: 0 }); expect(files.get("src/new.py")).toMatchObject({ additions: 3, deletions: 0 }); expect(files.get("src/empty.txt")).toMatchObject({ additions: 0, deletions: 0 });
  for (const name of ["src/binary.bin", "src/large.txt"]) expect(files.get(name)).not.toHaveProperty("additions");
  expect((await readWorkspaceChanges(root, "", 0)).entries).toMatchObject([{ path: "src", changes: 5, additions: 5, deletions: 0, lineStatsIncomplete: true }]);
}, 20_000);

test("tracked binary files and rename-only edits are not counted as whole-file additions", async () => {
  const root = repository(); fs.mkdirSync(path.join(root, "old")); fs.mkdirSync(path.join(root, "new"));
  fs.writeFileSync(path.join(root, "old/rename.ts"), "same\n"); fs.writeFileSync(path.join(root, "new/binary.bin"), Buffer.from([0, 1])); git(root, "add", "."); git(root, "commit", "-m", "binary and rename baseline");
  git(root, "mv", "old/rename.ts", "new/rename.ts"); fs.writeFileSync(path.join(root, "new/binary.bin"), Buffer.from([0, 2]));
  const data = await readWorkspaceEntries(root, "", 0, { prefetch: true }), entries = "preloaded" in data ? data.preloaded! : [];
  expect(entries.find(item => item.path === "new/rename.ts")).toMatchObject({ additions: 0, deletions: 0 }); expect(entries.find(item => item.path === "new/binary.bin")).not.toHaveProperty("additions");
  expect(entries.find(item => item.path === "old")).toMatchObject({ changes: 1, additions: 0, deletions: 0 }); expect(entries.find(item => item.path === "new")).toMatchObject({ changes: 2, additions: 0, deletions: 0, lineStatsIncomplete: true });
}, 20_000);

test("renames rewritten beyond Git similarity detection retain source deletion counts", async () => {
  const root = repository(); git(root, "mv", "file.ts", "renamed.ts"); fs.writeFileSync(path.join(root, "renamed.ts"), "completely\ndifferent\ncontent\n");
  const changes = await readWorkspaceGitStatus(root, { lineStats: true }); expect(changes.lineStatsError).toBeUndefined();
  expect(changes.changes).toMatchObject([{ path: "renamed.ts", originalPath: "file.ts", additions: 3, deletions: 1 }]);
});

test("directory line totals cover unloaded pages and unmatched search results", async () => {
  const root = repository(false); fs.mkdirSync(path.join(root, "src"));
  for (let i = 0; i < 305; i++) fs.writeFileSync(path.join(root, "src/item-" + String(i).padStart(3, "0") + ".ts"), "one\ntwo\n");
  for (const read of [readWorkspaceEntries, readWorkspaceChanges]) {
    const top = await read(root, "", 0, { prefetch: true }); expect("preloaded" in top && top.preloaded).toBeFalsy(); expect(top.entries).toMatchObject([{ changes: 305, additions: 610, deletions: 0 }]);
    const filtered = await read(root, "", 0, { query: "src/item-304" }); expect(filtered.entries).toMatchObject([{ additions: 2, deletions: 0 }]); expect(filtered).toMatchObject({ directoryChanges: [{ path: "src", changes: 305, additions: 610, deletions: 0 }] });
    const page = await read(root, "src", 3); expect(page.entries).toHaveLength(5); expect(page.entries!.every(item => "additions" in item && item.additions === 2)).toBe(true);
  }
}, 20_000);

test("nested line statistics exclude outside paths and count renames entering or leaving the workspace", async () => {
  const root = repository(), nested = path.join(root, "project"); fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, "out.txt"), "one\ntwo\n"); fs.writeFileSync(path.join(root, "in.txt"), "incoming\n"); git(root, "add", "."); git(root, "commit", "-m", "nested counts");
  git(root, "mv", "project/out.txt", "outside.txt"); git(root, "mv", "in.txt", "project/in.txt"); fs.writeFileSync(path.join(root, "file.ts"), "outside\nchanged\n");
  const data = await readWorkspaceChanges(nested, "", 0); expect(data).not.toHaveProperty("gitError");
  expect(data.entries).toMatchObject([{ path: "in.txt", additions: 1, deletions: 0 }, { path: "out.txt", additions: 0, deletions: 2 }]);
}, 20_000);

test("lists all project changes once and separates HEAD, index and worktree diffs", async () => {
  const root = repository(); const file = path.join(root, "file.ts");
  fs.writeFileSync(file, "const value = 2;\n"); git(root, "add", "file.ts"); fs.writeFileSync(file, "const value = 3;\n");
  fs.writeFileSync(path.join(root, "new.txt"), "new\n");
  const before = fs.readFileSync(path.join(root, ".git/index"));
  const changes = await readWorkspaceChanges(root, "", 0);
  expect(changes.entries).toMatchObject([{ path: "file.ts", index: "M", worktree: "M" }, { path: "new.txt", untracked: true }]);
  const all = await readWorkspaceDiff(root, "file.ts", "all"); expect(all).toContain("-const value = 1;"); expect(all).toContain("+const value = 3;");
  const staged = await readWorkspaceDiff(root, "file.ts", "staged"); expect(staged).toContain("-const value = 1;"); expect(staged).toContain("+const value = 2;");
  const unstaged = await readWorkspaceDiff(root, "file.ts", "unstaged"); expect(unstaged).toContain("-const value = 2;"); expect(unstaged).toContain("+const value = 3;");
  expect(await readWorkspaceDiff(root, "new.txt", "all")).toContain("+new");
  expect(await readWorkspaceDiff(root, "new.txt", "staged")).toBe("");
  expect(fs.readFileSync(path.join(root, ".git/index"))).toEqual(before);
}, 20_000);

test("keeps canceled-out staged changes visible and handles initial repositories", async () => {
  const root = repository(); const file = path.join(root, "file.ts");
  fs.writeFileSync(file, "staged\n"); git(root, "add", "file.ts"); fs.writeFileSync(file, "const value = 1;\n");
  expect((await readWorkspaceChanges(root, "", 0)).total).toBe(1);
  expect(await readWorkspaceDiff(root, "file.ts", "all")).toBe("");
  expect(await readWorkspaceDiff(root, "file.ts", "staged")).toContain("+staged");
  const initial = repository(false); fs.writeFileSync(path.join(initial, "new.ts"), "first\n"); git(initial, "add", "new.ts");
  expect(await readWorkspaceDiff(initial, "new.ts", "all")).toContain("+first");
  expect(await readWorkspaceDiff(initial, "new.ts", "staged")).toContain("+first");
  expect(await readWorkspaceDiff(initial, "new.ts", "unstaged")).toBe("");
}, 20_000);

test("shows tracked deletion and both sides of a rename without reading a missing directory", async () => {
  const root = repository(); fs.mkdirSync(path.join(root, "gone")); fs.writeFileSync(path.join(root, "gone/deleted.txt"), "deleted\n");
  git(root, "add", "."); git(root, "commit", "-m", "deletion fixture");
  fs.rmSync(path.join(root, "gone"), { recursive: true }); git(root, "mv", "file.ts", "renamed.ts");
  const changes = await readWorkspaceChanges(root, "", 0);
  expect(changes.entries.find((item) => item.path === "renamed.ts")).toMatchObject({ originalPath: "file.ts", index: "R" });
  expect(await readWorkspaceDiff(root, "gone/deleted.txt", "all")).toContain("-deleted");
  const diff = await readWorkspaceDiff(root, "renamed.ts", "all", "file.ts");
  expect(diff).toBe("");
});

test("limits a nested project to its own changes including a rename leaving the project", async () => {
  const root = repository(); const nested = path.join(root, "nested"); fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, "inside.txt"), "inside\n"); git(root, "add", "."); git(root, "commit", "-m", "nested");
  fs.writeFileSync(path.join(root, "file.ts"), "outside change\n");
  fs.writeFileSync(path.join(nested, "new.txt"), "new\n"); git(root, "mv", "nested/inside.txt", "moved.txt");
  const changes = await readWorkspaceChanges(nested, "", 0);
  expect(changes.entries.map((item) => item.path)).toEqual(["inside.txt", "new.txt"]);
  expect(changes.entries[0]).toMatchObject({ index: "D" });
});

test("paginates directories and untracked changes without missing or duplicating paths", async () => {
  const root = repository(false);
  for (let i = 0; i < 205; i++) fs.writeFileSync(path.join(root, "item-" + String(i).padStart(3, "0") + ".txt"), "x");
  const visited: string[] = [];
  for (let page = 0; page < 3; page++) {
    const tree = readWorkspaceDirectory(root, "", page), changes = await readWorkspaceChanges(root, "", page);
    expect(tree.entries).toHaveLength(page < 2 ? 100 : 5); expect(changes.entries.map((item) => item.path)).toEqual(tree.entries.map((item) => item.path));
    visited.push(...changes.entries.map((item) => item.path));
  }
  expect(new Set(visited).size).toBe(205); expect(readWorkspaceDirectory(root, "", 99).page).toBe(2);
});

test("returns only direct changed children and paginates within each directory while keeping the project count", async () => {
  const root = repository(); fs.mkdirSync(path.join(root, "src/lib"), { recursive: true }); fs.mkdirSync(path.join(root, "docs"));
  for (let i = 0; i < 205; i++) fs.writeFileSync(path.join(root, "src/lib/item-" + String(i).padStart(3, "0") + ".ts"), "new\n");
  fs.writeFileSync(path.join(root, "docs/README.md"), "documentation\n"); fs.writeFileSync(path.join(root, "file.ts"), "changed\n");
  const top = await readWorkspaceChanges(root, "", 0);
  expect(top).toMatchObject({ total: 3, totalChanges: 207, totalPages: 1 });
  expect(top.entries).toMatchObject([{ path: "docs", directory: true, changes: 1 }, { path: "src", directory: true, changes: 205 }, { path: "file.ts", directory: false }]);
  const src = await readWorkspaceChanges(root, "src", 0); expect(src.entries).toMatchObject([{ path: "src/lib", directory: true, changes: 205 }]);
  const paths: string[] = [];
  for (let page = 0; page < 3; page++) {
    const children = await readWorkspaceChanges(root, "src/lib", page); expect(children.totalChanges).toBe(207); expect(children.total).toBe(205);
    expect(children.entries).toHaveLength(page < 2 ? 100 : 5); expect(children.entries.every((item) => !item.directory)).toBe(true);
    paths.push(...children.entries.map((item) => item.path));
  }
  expect(new Set(paths).size).toBe(205);
  await expect(readWorkspaceChanges(root, "file.ts", 0)).rejects.toThrow("不是目录");
  await expect(readWorkspaceChanges(root, "absent", 0)).rejects.toThrow("目录不存在");
}, 20_000);

test("browses deleted directories and validates each requested directory boundary", async () => {
  const root = repository(), outside = directory(); fs.mkdirSync(path.join(root, "gone")); fs.writeFileSync(path.join(root, "gone/deleted.ts"), "deleted\n");
  git(root, "add", "."); git(root, "commit", "-m", "deletion fixture"); fs.rmSync(path.join(root, "gone"), { recursive: true });
  expect((await readWorkspaceChanges(root, "", 0)).entries).toMatchObject([{ path: "gone", directory: true, changes: 1 }]);
  expect((await readWorkspaceChanges(root, "gone", 0)).entries).toMatchObject([{ path: "gone/deleted.ts", directory: false, worktree: "D", blocked: false }]);
  fs.symlinkSync(outside, path.join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  for (const entry of ["../outside", outside, ".git", "escape"]) await expect(readWorkspaceChanges(root, entry, 0)).rejects.toThrow();
});

test("rejects traversal, absolute paths, Git metadata and symlinks escaping the project", () => {
  const root = repository(), outside = directory(); fs.writeFileSync(path.join(outside, "secret.txt"), "secret");
  for (const entry of ["../secret.txt", outside, ".git/config", "bad\0path"]) expect(() => resolveWorkspacePath(root, entry)).toThrow();
  fs.symlinkSync(outside, path.join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  expect(() => resolveWorkspacePath(root, "escape/secret.txt")).toThrow("项目范围之外");
  expect(readWorkspaceDirectory(root, "", 0).entries.find((item) => item.name === "escape")).toMatchObject({ blocked: true });
  fs.symlinkSync(path.join(root, ".git"), path.join(root, "metadata"), process.platform === "win32" ? "junction" : "dir");
  expect(() => resolveWorkspacePath(root, "metadata/config")).toThrow("Git 内部");
  if (process.platform === "win32") {
    expect(() => resolveWorkspacePath(root, ".GIT/config")).toThrow();
    expect(() => resolveWorkspacePath(root, "file.ts:secret")).toThrow();
  }
});

test("does not execute Git clean/process, diff/textconv or fsmonitor commands", async () => {
  const root = repository(), marker = path.join(root, "executed"), script = path.join(root, "unexpected.cjs");
  fs.writeFileSync(script, "require('node:fs').writeFileSync(" + JSON.stringify(marker) + ", 'executed')");
  const command = '"' + process.execPath.replaceAll("\\", "/") + '" "' + script.replaceAll("\\", "/") + '"';
  fs.writeFileSync(path.join(root, ".gitattributes"), "*.ts filter=preview diff=preview\n");
  for (const key of ["filter.preview.clean", "filter.preview.process", "diff.preview.command", "diff.preview.textconv", "core.fsmonitor"]) git(root, "config", key, command);
  git(root, "config", "filter.preview.required", "true"); fs.writeFileSync(path.join(root, "file.ts"), "changed\n");
  expect((await readWorkspaceChanges(root, "", 0)).entries.some((item) => item.path === "file.ts")).toBe(true);
  expect(await readWorkspaceDiff(root, "file.ts", "all")).toContain("+changed"); expect(fs.existsSync(marker)).toBe(false);
});

test("handles non-Git projects, ignores inherited Git routing and reports oversized diffs", async () => {
  expect(await readWorkspaceChanges(directory(), "", 0)).toMatchObject({ repository: false, total: 0 });
  const root = repository(); vi.stubEnv("GIT_DIR", path.join(root, "invalid"));
  expect(await readWorkspaceChanges(root, "", 0)).toMatchObject({ repository: true, total: 0 });
  fs.writeFileSync(path.join(root, "large.txt"), "x".repeat(2 * 1024 * 1024 + 1));
  await expect(readWorkspaceDiff(root, "large.txt", "all")).rejects.toThrow("2 MiB");
});

test("escapes diff content and numbers lines even when text begins with triple markers", () => {
  const diff = "diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n---old<script>\n+++new<img>\n";
  const { document } = parseHTML(renderFileDocument({ kind: "file-diff", patch: diff, current: "++new<img>\n", path: "file.txt" }));
  expect(document.querySelector("script,img")).toBeNull();
  expect(document.querySelector(".diff-addition .diff-text")?.textContent).toBe("++new<img>");
  expect(document.querySelector(".diff-deletion .diff-text")?.textContent).toBe("--old<script>");
  const empty = renderFileDocument({ kind: "file-diff", patch: "", current: "unchanged", path: "file.txt", notices: ["暂存和未暂存改动可能互相抵消。"] });
  expect(empty).toContain("互相抵消");
  expect(empty).toContain("unchanged");
});

test("reads the correct complete Git version for a nested project and staged deletion", async () => {
  const root = repository(), nested = path.join(root, "nested"); fs.mkdirSync(nested);
  fs.writeFileSync(path.join(nested, "file.txt"), "before\n"); git(root, "add", "."); git(root, "commit", "-m", "nested source");
  fs.writeFileSync(path.join(nested, "file.txt"), "staged\n"); git(root, "add", "nested/file.txt"); fs.writeFileSync(path.join(nested, "file.txt"), "worktree\n");
  const staged = await readWorkspaceFileVersions(nested, "file.txt", "staged"), unstaged = await readWorkspaceFileVersions(nested, "file.txt", "unstaged");
  expect(staged.before.toString()).toBe("before\n"); expect(staged.after.toString()).toBe("staged\n"); expect(unstaged.before.toString()).toBe("staged\n"); expect(unstaged.after.toString()).toBe("worktree\n");
  git(root, "add", "nested/file.txt"); git(root, "rm", "--cached", "nested/file.txt"); const deleted = await readWorkspaceFileVersions(nested, "file.txt", "staged");
  expect(deleted.before.toString()).toBe("before\n"); expect(deleted.after.length).toBe(0); expect(deleted.canViewFile).toBe(true);
}, 20_000);

test("handles conflict worktrees while reporting a missing merged index version", async () => {
  const root = repository(); const branch = git(root, "symbolic-ref", "--short", "HEAD").trim();
  git(root, "checkout", "-b", "other"); fs.writeFileSync(path.join(root, "file.ts"), "other branch\n"); git(root, "commit", "-am", "other version");
  git(root, "checkout", branch); fs.writeFileSync(path.join(root, "file.ts"), "our branch\n"); git(root, "commit", "-am", "our version");
  try { git(root, "merge", "other"); } catch {}
  await expect(readWorkspaceFileVersions(root, "file.ts", "staged")).rejects.toThrow("合并冲突");
  const versions = await readWorkspaceFileVersions(root, "file.ts", "unstaged"); expect(versions.before.toString()).toBe("our branch\n"); expect(versions.after.toString()).toContain("<<<<<<<");
}, 20_000);

test("bounds worktree reads while a staged preview uses only its index snapshot", async () => {
  const root = repository(), file = path.join(root, "file.ts"); fs.writeFileSync(file, "x".repeat(2 * 1024 * 1024 + 1));
  await expect(readWorkspaceFileVersions(root, "file.ts", "all")).rejects.toThrow("2 MiB");
  expect((await readWorkspaceFileVersions(root, "file.ts", "staged")).after.toString()).toBe("const value = 1;\n");
  fs.writeFileSync(file, "changed\n"); const stat = fs.statSync(file);
  vi.spyOn(fs, "fstatSync").mockReturnValueOnce({ ...stat, size: 2 * 1024 * 1024 + 1 } as fs.Stats);
  const read = vi.spyOn(fs, "readSync"); await expect(readWorkspaceFileVersions(root, "file.ts", "all")).rejects.toThrow("2 MiB"); expect(read).not.toHaveBeenCalled();
}, 20_000);
