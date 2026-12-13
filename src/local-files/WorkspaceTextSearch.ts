import { createReadStream } from "node:fs";
import { Worker } from "node:worker_threads";
import { WorkspaceError } from "./WorkspaceFiles.js";
import { WORKSPACE_FIND_PATTERN_SCRIPT, workspaceFindOccurrences, workspaceFindPattern, type WorkspaceFindOptions } from "./WorkspaceFindPattern.js";

const PAGE_SIZE = 64;
const CONTEXT = 96;

type SearchOrigin = { line: number; column: number };
const searchRuntime = { createReadStream, workspaceFindPattern, workspaceFindOccurrences };

async function scanWorkspaceText(
  runtime: typeof searchRuntime,
  file: string | { text: string }, encoding: string, query: string, page: number, options: WorkspaceFindOptions,
  origin?: SearchOrigin, signal?: AbortSignal,
) {
  const pattern = runtime.workspaceFindPattern(query, options);
  const completeLines = options.regex || options.wholeWord;
  let start = page * PAGE_SIZE, focusIndex: number | undefined;
  const matches: Array<{ line: number; column: number; prefix: string; value: string; suffix: string }> = [];
  let total = 0, line = 1, column = 0, tail = "", trailingCR = false;

  const scanner = {
    scan(decoded: string, final = false) {
      let next = (trailingCR ? "\r" : "") + decoded;
      trailingCR = !final && next.endsWith("\r");
      if (trailingCR) next = next.slice(0, -1);
      const text = tail + next.replace(/\r\n?/gu, "\n");
      // Defer positions near a chunk boundary until their entire match is available.
      let end = final ? text.length : completeLines ? text.lastIndexOf("\n") + 1 : Math.max(0, text.length - query.length - CONTEXT);
      if (end && /[\uD800-\uDBFF]/u.test(text[end - 1]!)) end--;
      if (!end) { tail = text; return; }
      const cursor = {
        offset: 0, newline: text.indexOf("\n"),
        advance(position: number) {
          while (this.newline >= 0 && this.newline < position) {
            line++;
            column = 0;
            this.offset = this.newline + 1;
            this.newline = text.indexOf("\n", this.offset);
          }
          column += position - this.offset;
          this.offset = position;
        },
      };
      for (const { index: position, value } of runtime.workspaceFindOccurrences(completeLines ? text.slice(0, end) : text, pattern, completeLines)) {
        if (position >= end) break;
        const after = position + value.length;
        const seeking = origin && focusIndex === undefined;
        if (seeking || (total >= start && matches.length < PAGE_SIZE)) cursor.advance(position);
        if (seeking && (line > origin.line || (line === origin.line && column + value.length > origin.column))) {
          focusIndex = total;
          // Keep the first page for wraparound until we know which match contains or follows the caret.
          if (total >= PAGE_SIZE) { start = total; matches.length = 0; }
        }
        if (total >= start && matches.length < PAGE_SIZE) {
          const before = Math.max(position - CONTEXT, column ? text.lastIndexOf("\n", position - 1) + 1 : position);
          const stop = Math.min(after + CONTEXT, cursor.newline < 0 ? text.length : cursor.newline);
          matches.push({ line, column, prefix: text.slice(before, position), value, suffix: text.slice(after, stop) });
        }
        total++;
        end = Math.max(end, after);
      }
      cursor.advance(end);
      tail = text.slice(end);
    },
  };

  if (typeof file === "string") {
    const decoder = new TextDecoder(encoding);
    for await (const bytes of runtime.createReadStream(file, { signal })) scanner.scan(decoder.decode(bytes, { stream: true }));
    scanner.scan(decoder.decode(), true);
  } else scanner.scan(file.text, true);
  return { total, start, pageSize: PAGE_SIZE, matches, ...(origin && { focusIndex: focusIndex ?? 0 }) };
}

export async function searchWorkspaceText(
  file: string | { text: string }, encoding: string, query: string, page: number, signal: AbortSignal,
  origin?: SearchOrigin, options: WorkspaceFindOptions = {},
) {
  if (!options.regex) return scanWorkspaceText(searchRuntime, file, encoding, query, page, options, origin, signal);
  try {
    workspaceFindPattern(query, options);
  } catch {
    throw new WorkspaceError("正则表达式无效。");
  }
  signal.throwIfAborted();

  return new Promise<Awaited<ReturnType<typeof scanWorkspaceText>>>((resolve, reject) => {
    const worker = new Worker(`
      const { parentPort, workerData } = require("node:worker_threads");
      const { createReadStream } = require("node:fs");
      const PAGE_SIZE = ${PAGE_SIZE}, CONTEXT = ${CONTEXT};
      ${WORKSPACE_FIND_PATTERN_SCRIPT}
      ${scanWorkspaceText.toString()}
      scanWorkspaceText({ createReadStream, workspaceFindPattern, workspaceFindOccurrences }, ...workerData)
        .then(result => parentPort.postMessage(result));
    `, { eval: true, workerData: [file, encoding, query, page, options, origin] });
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      void worker.terminate();
    };
    const cancel = () => { reject(signal.reason); finish(); };
    const timer = setTimeout(() => { reject(new WorkspaceError("正则搜索超时，请简化表达式。", 408)); finish(); }, 3000);
    signal.addEventListener("abort", cancel, { once: true });
    worker.once("message", result => { resolve(result); finish(); });
    worker.once("error", error => { reject(error); finish(); });
    worker.once("exit", () => { reject(new WorkspaceError("正则搜索未完成。", 500)); finish(); });
  });
}
