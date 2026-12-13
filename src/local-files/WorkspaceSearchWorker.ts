import fs from "node:fs";
import path from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { createWorkspaceDiff, readWorkspaceFileVersions, readWorkspaceGitStatus, resolveWorkspacePath } from "./WorkspaceFiles.js";
import { workspaceFindOccurrences, workspaceFindPattern } from "./WorkspaceFindPattern.js";
import { fileKey, gitArgs, localFiles, records, regularFile, rgArgs, searchFilter, SearchFiles } from "./WorkspaceSearchFiles.js";
import type { SearchEvent, SearchOptions, SearchReply, SearchRequest, SearchRow } from "./WorkspaceProjectSearch.js";

const port = parentPort!;
const { root, disableRg } = workerData as { root: string; disableRg: boolean };
const pending = new Map<number, AbortController>();
let current: SearchFiles | undefined;
const MAX_HITS = 5000, MAX_FILES = 500;

function searchDirectories(include: string) {
  const parts = include.split(/[,，]/u).map(s => s.trim().replaceAll("\\", "/")).filter(Boolean);
  if (!parts.length || parts.some(part => !part.endsWith("/") || part.includes("*"))) return ["."];
  return parts.filter(part => {
    try { return fs.lstatSync(resolveWorkspacePath(root, part)).isDirectory(); }
    catch { return false; }
  });
}

function* batches(files: Iterable<string>, allow: (file: string) => boolean) {
  let batch: string[] = [], size = 0;
  for (const file of files) {
    if (!allow(file) || !regularFile(root, file)) continue;
    if (batch.length && (size + file.length > 18000 || batch.length >= 256)) {
      yield batch;
      batch = []; size = 0;
    }
    batch.push(file);
    size += file.length + 3;
  }
  if (batch.length) yield batch;
}

type RgText = { text?: string; bytes?: string };
type RgRecord = { type: string; data: { path: RgText; lines: RgText; line_number: number; submatches: { start: number; end: number }[] } };
const decode = (data: RgText) => data.text ?? Buffer.from(data.bytes!, "base64").toString("utf8");

function rgRow(data: RgRecord["data"], file: string) {
  const bytes = Buffer.from(decode(data.lines));
  const ranges: [number, number][] = [];
  let cursor = 0, column = 0;
  for (const { start, end } of data.submatches) {
    if (start === end) continue;
    column += bytes.toString("utf8", cursor, start).length;
    const length = bytes.toString("utf8", start, end).length;
    ranges.push([column, column + length]);
    cursor = end; column += length;
    if (ranges.length >= MAX_HITS) break;
  }
  return { path: file, line: data.line_number, ranges, offset: 0, text: bytes.toString().replace(/\r?\n$/u, "") };
}

class ContentSearch {
  readonly allow: (file: string) => boolean;
  readonly signal: AbortSignal;
  private seen = new Set<string>();
  private accepted = new Set<string>();
  private count = 0;
  private pattern?: RegExp;
  partial?: string;

  constructor(readonly inventory: SearchFiles, readonly options: SearchOptions,
    readonly controller: AbortController, readonly send: (event: SearchEvent) => void) {
    this.allow = searchFilter(options);
    this.signal = controller.signal;
  }

  private publish(row: SearchRow) {
    this.signal.throwIfAborted();
    if (!row.ranges.length || !this.allow(row.path)) return;
    const file = fileKey(row.path), key = file + "\0" + (row.deletion ? "-" : "") + row.line;
    if (this.seen.has(key)) return;
    if (!this.accepted.has(file)) {
      if (this.options.kind !== "changes" && !regularFile(root, row.path)) return;
      if (this.accepted.size >= MAX_FILES) this.stop("已达到 500 个文件上限");
      this.accepted.add(file);
    }
    this.seen.add(key);
    row.ranges = row.ranges.slice(0, MAX_HITS - this.count);
    this.count += row.ranges.length;
    row.offset = Math.max(0, row.ranges[0]![0] - 85);
    row.text = row.text.slice(row.offset, row.offset + 300);
    this.send({ type: "row", row });
    if (this.count >= MAX_HITS) this.stop("已达到 5000 处匹配上限");
  }

  private stop(reason: string): never {
    this.partial = reason;
    this.controller.abort();
    throw new Error(reason);
  }

  private match(file: string, line: number, text: string, deletion?: boolean, original?: string) {
    const ranges: [number, number][] = [];
    for (const { index, value } of workspaceFindOccurrences(text, this.pattern!)) {
      ranges.push([index, index + value.length]);
      if (ranges.length >= MAX_HITS) break;
    }
    if (ranges.length) this.publish({ path: file, line, text, ranges, offset: 0, deletion, original });
  }

  private async ripgrep(rg: string, git: boolean) {
    const { query, matchCase, wholeWord, regex } = this.options;
    const directories = searchDirectories(this.options.include);
    if (!directories.length) return;
    const args = [...rgArgs, ...(!git ? ["--no-ignore"] : []), "--json", "--line-buffered", ...(matchCase ? [] : ["-i"]), ...(wholeWord ? ["-w"] : []),
      ...(regex ? [] : ["-F"]), "-e", query, "--"];
    const deferred: SearchRow[] = [];
    let verified = !git;
    const authorize = async (row: SearchRow) => {
      // Keep the pipe bounded when a frequent word matches before the Git inventory is ready.
      if (!this.count && !deferred.length) {
        let found = false;
        const result = await records(root, "git", [...gitArgs, "ls-files", "--cached", "-z", "--", row.path], this.signal, "paths",
          entry => { if (fileKey(entry) === fileKey(row.path)) found = true; });
        if (!result.code && found) { this.publish(row); return; }
      }
      if (deferred.length >= 64) await this.inventory.tracked();
      if (this.inventory.has(row.path)) this.publish(row);
      else if (deferred.length >= 64) {
        await this.inventory.untracked();
        if (this.inventory.has(row.path)) this.publish(row);
      } else if (!verified) deferred.push(row);
    };
    const scan = async (paths: string[]) => {
      const result = await records(root, rg, [...args, ...paths], this.signal, "lines", record => {
        const event = JSON.parse(record) as RgRecord;
        if (event.type !== "match") return;
        const file = decode(event.data.path).split(path.sep).join("/").replace(/^\.\//u, "");
        if (!this.allow(file)) return;
        if (!git || this.inventory.has(file)) this.publish(rgRow(event.data, file));
        else if (!verified) return authorize(rgRow(event.data, file));
      });
      if (result.code > 1) {
        if (regex && /regex parse error|error parsing regex|regex could not be compiled/iu.test(result.error))
          throw new Error("正则表达式无效或不受支持：" + result.error.trim().split("\n").at(-1)?.slice(0, 160));
        this.partial = "部分文件读取失败";
      }
    };
    if (!git) return scan(directories);
    const verify = async () => {
      await Promise.all([this.inventory.tracked().then(() => {
        this.signal.throwIfAborted();
        for (const row of deferred) if (this.inventory.has(row.path)) this.publish(row);
      }), this.inventory.untracked()]);
      this.signal.throwIfAborted();
      verified = true;
      for (const row of deferred) if (this.inventory.has(row.path)) this.publish(row);
      deferred.length = 0;
      const missing = await this.inventory.missing(rg);
      for (const group of batches(missing, this.allow)) await scan(group);
    };
    await Promise.all([scan(directories), verify()]);
  }

  private async gitGrep() {
    const { matchCase, regex, query } = this.options;
    const directories = searchDirectories(this.options.include);
    if (!directories.length) return;
    const scan = async (files?: string[]) => {
      const result = await records(root, "git", [...gitArgs, "-c", "grep.fullName=false", "grep",
        ...(files ? ["--no-index"] : []), "--no-color", "--no-textconv", "--threads=4", "-Inz", "--column",
        ...(matchCase ? [] : ["-i"]), regex ? "-P" : "-F", "-e", query, "--", ...(files ?? directories)],
      this.signal, "grep", record => {
        const [name, number, , text] = record.split("\0");
        if (name && text && this.allow(name)) this.match(name, Number(number), text.replace(/\r$/u, ""));
      });
      if (result.code > 1) throw new Error(regex ? "当前 Git 回退模式不支持此正则表达式。" : "Git 搜索失败，请重试。");
    };
    const tracked = scan();
    const others = async () => {
      await this.inventory.untracked();
      this.signal.throwIfAborted();
      for (const group of batches(this.inventory.otherNames(), this.allow)) await scan(group);
    };
    await Promise.all([tracked, others()]);
  }

  private async diff() {
    const baseline = this.options.baseline;
    const { changes, repository } = await readWorkspaceGitStatus(root, { baseline });
    if (!repository) throw new Error("当前项目不支持 Git 改动搜索。");
    for (const item of changes) {
      this.signal.throwIfAborted();
      if (!this.allow(item.path)) continue;
      try {
        const { before, after } = await readWorkspaceFileVersions(root, item.path, "all", item.originalPath, baseline);
        if (before.includes(0) || after.includes(0)) continue;
        this.signal.throwIfAborted();
        const patch = await createWorkspaceDiff(root, before.toString(), after.toString());
        let old = 0, next = 0, inHunk = false;
        for (const row of patch.split("\n")) {
          const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/u.exec(row);
          if (header) { old = Number(header[1]); next = Number(header[2]); inHunk = true; continue; }
          if (!inHunk) continue;
          if (row.startsWith("-")) this.match(item.path, old++, row.slice(1), true, item.originalPath);
          else if (row.startsWith("+")) this.match(item.path, next++, row.slice(1), false, item.originalPath);
          else if (row.startsWith(" ")) { old++; next++; }
        }
      } catch {
        this.signal.throwIfAborted();
        this.partial = "部分文件无法生成 Diff";
      }
    }
  }

  private async local() {
    for await (const entry of localFiles(root, this.signal)) {
      if (!this.allow(entry)) continue;
      const file = regularFile(root, entry);
      if (!file) continue;
      const stream = fs.createReadStream(file, { encoding: "utf8", signal: this.signal });
      let tail = "", line = 0;
      for await (const data of stream) {
        if (data.includes("\0")) break;
        const lines: string[] = (tail + data).split("\n");
        tail = lines.pop()!;
        for (const text of lines) this.match(entry, ++line, text.replace(/\r$/u, ""));
        if (tail.length > 1024 * 1024) { this.partial = "已跳过超长行"; break; }
      }
      if (tail) this.match(entry, line + 1, tail);
    }
  }

  async run() {
    const [git, rg] = await Promise.all([this.inventory.git, this.inventory.rg]);
    this.signal.throwIfAborted();
    if (rg && this.options.kind === "content") return this.ripgrep(rg, git);
    const { query, regex, matchCase, wholeWord } = this.options;
    try { this.pattern = workspaceFindPattern(query, { regex: !!regex, matchCase: !!matchCase, wholeWord: !!wholeWord }); }
    catch { throw new Error("正则表达式无效或当前模式不支持。"); }
    if (this.options.kind === "changes") return this.diff();
    if (git) return this.gitGrep();
    return this.local();
  }
}

async function run(id: number, options: SearchOptions) {
  const controller = new AbortController();
  pending.set(id, controller);
  const send = (event: SearchEvent) => port.postMessage({ id, event,
    memory: event.type === "done" ? process.memoryUsage().heapUsed : undefined } satisfies SearchReply);
  let search: ContentSearch | undefined;
  try {
    resolveWorkspacePath(root);
    if (!current || Date.now() - current.created > 120_000) current = new SearchFiles(root, disableRg);
    const inventory = current;
    if (options.kind === "paths") {
      let complete = false;
      await Promise.all([inventory.tracked().then(() => {
        complete = inventory.othersReady;
        if (!controller.signal.aborted) send(inventory.paths(options.query));
      }), inventory.untracked()]);
      if (!controller.signal.aborted && !complete && !inventory.otherNames().next().done) send(inventory.paths(options.query));
    } else {
      search = new ContentSearch(inventory, options, controller, send);
      await search.run();
    }
    send({ type: "done", partial: search?.partial });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    send({ type: "done", partial: search?.partial, error: controller.signal.aborted ? undefined :
      /^[\u4e00-\u9fa5]|^Git /u.test(message) ? message : "搜索失败，请刷新后重试。" });
  } finally {
    controller.abort();
    pending.delete(id);
  }
}

port.on("message", (request: SearchRequest & { close?: boolean }) => {
  if (request.close) {
    for (const controller of pending.values()) controller.abort();
    current?.controller.abort();
    port.close();
  } else if (request.invalidate) current = undefined;
  else if (!request.options) {
    pending.get(request.id)?.abort();
    port.postMessage({ id: request.id, cancelled: true });
  }
  else void run(request.id, request.options);
});
