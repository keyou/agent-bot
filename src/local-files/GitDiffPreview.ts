import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { inlineDiff, type InlineSpan, markInlineChanges } from "./InlineDiff.js";
import { highlightPreviewCode, highlightTextLines, MAX_PREVIEW_HIGHLIGHT_BYTES, syntaxLanguageFor } from "./PreviewSyntaxHighlight.js";

const runFile = promisify(execFile);
const MAX_DIFF_BYTES = 1024 * 1024;
const MAX_DIFF_LINES = 10_000;
const MAX_MERGED_LINES = 20_000;

export async function readGitFileDiff(filePath: string): Promise<string | undefined> {
  try {
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.size > 2 * 1024 * 1024)) return undefined;
    let cwd = path.dirname(filePath);
    while (!fs.existsSync(cwd)) {
      const parent = path.dirname(cwd);
      if (parent === cwd) return undefined;
      cwd = parent;
    }
    const signal = AbortSignal.timeout(4000);
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_OPTIONAL_LOCKS: "0", GIT_TERMINAL_PROMPT: "0" };
    for (const name of Object.keys(env)) {
      if (/^GIT_(?:DIR|WORK_TREE|COMMON_DIR|INDEX_FILE|OBJECT_DIRECTORY|ALTERNATE_OBJECT_DIRECTORIES|CONFIG.*)$/u.test(name)) delete env[name];
    }
    const args = ["--no-pager", "--literal-pathspecs", "-c", "core.fsmonitor=false", "-c", "core.quotepath=false"];
    const git = async (command: string[]): Promise<{ stdout: string; code: number }> => {
      try {
        const result = await runFile("git", [...args, ...command], { cwd, env, signal, windowsHide: true, maxBuffer: MAX_DIFF_BYTES, encoding: "buffer" });
        return { stdout: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(result.stdout), code: 0 };
      } catch (error) {
        const failure = error as { code?: unknown; stdout?: Buffer };
        if (typeof failure.code === "number") return { stdout: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(failure.stdout), code: failure.code };
        throw error;
      }
    };
    const head = await git(["rev-parse", "--verify", "--quiet", "HEAD"]);
    if (head.code !== 0) return undefined;
    // Diff must not execute repository clean/process filters or filesystem monitors.
    const filters = await git(["config", "--null", "--name-only", "--get-regexp", "^filter\\..*\\.(clean|process|required)$"]);
    if (filters.code !== 0 && filters.code !== 1) return undefined;
    const names = filters.stdout.split("\0").filter(Boolean);
    if (names.length > 128 || names.some((name) => !/^filter\.[^\r\n]+\.(?:clean|process|required)$/u.test(name))) return undefined;
    for (const name of names) args.push("-c", `${name}=${name.endsWith(".required") ? "false" : ""}`);
    const relative = path.relative(cwd, filePath).split(path.sep).join("/");
    const previous = await git(["ls-tree", "-z", "HEAD", "--", relative]);
    if (previous.code !== 0 || !previous.stdout) return undefined;
    const options = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--no-renames", "--unified=3"];
    const result = await git([...options, "HEAD", "--", relative]);
    if (result.code > 1 || !result.stdout.startsWith("diff --git ")) return undefined;
    if (result.stdout.includes("\0") || /^Binary files /mu.test(result.stdout) || result.stdout.split("\n").length > MAX_DIFF_LINES) return undefined;
    return result.stdout;
  } catch {
    return undefined;
  }
}

export type DiffLine = {
  kind: "context" | "addition" | "deletion"; text: string; oldNumber?: number; newNumber?: number;
  hunk?: string; replacement?: boolean; changes?: InlineSpan[];
};

function annotateChanges(rows: DiffLine[]): void {
  for (let start = 0; start < rows.length;) {
    if (rows[start].kind === "context") { start++; continue; }
    const before: DiffLine[] = [], after: DiffLine[] = [];
    let end = start;
    do {
      const row = rows[end++];
      (row.kind === "deletion" ? before : after).push(row);
    } while (end < rows.length && rows[end].kind !== "context" && !rows[end].hunk);
    // Paged rows already know their full block, which can extend beyond the visible slice.
    if (before.length && after.length && after[0].replacement === undefined) {
      for (const row of after) row.replacement = true;
      const pairs = inlineDiff(before.length, after.length, i => before[i].text, j => after[j].text);
      for (const pair of pairs) {
        before[pair.left].changes = pair.removed;
        after[pair.right].changes = pair.added;
      }
    }
    start = end;
  }
}

const PATCH_HUNK_START = /(?=^@@(?:[ \t]|$))/mu;
export const PATCH_HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(?:.*)$/u;

export function highlightRecordedPatch(patch: string, filePath: string, originalPath: string): string | undefined {
  if (Buffer.byteLength(patch, "utf8") > MAX_PREVIEW_HIGHLIGHT_BYTES) return undefined;
  const normalized = patch.replace(/\r\n?/gu, "\n");
  if (!PATCH_HUNK_START.test(normalized)) {
    const language = normalized.startsWith("diff --git ") ? "diff" : syntaxLanguageFor(filePath) ?? "diff";
    return highlightPreviewCode(normalized, language) || undefined;
  }
  return normalized.split(PATCH_HUNK_START).map((block) => {
    if (!block.startsWith("@@")) return highlightPreviewCode(block, "diff") || escapeHtml(block);
    const [header, ...lines] = block.split("\n");
    // Each side gets its own syntax state, including context shared by both sides of the hunk.
    const before = highlightTextLines(lines.filter((line) => /^[ -]/u.test(line)).map((line) => line.slice(1)).join("\n"), originalPath);
    const after = highlightTextLines(lines.filter((line) => /^[ +]/u.test(line)).map((line) => line.slice(1)).join("\n"), filePath);
    const changes: DiffLine[] = lines.map(line => ({
      kind: line[0] === "-" ? "deletion" : line[0] === "+" ? "addition" : "context", text: line.slice(1),
    }));
    annotateChanges(changes.filter((_, i) => lines[i] !== "\\ No newline at end of file"));
    let oldLine = 0;
    let newLine = 0;
    const rows = lines.map((line, index) => {
      switch (line[0]) {
        case "-": return `<span class="hljs-deletion">-${markInlineChanges(before[oldLine++], changes[index].changes)}</span>`;
        case "+": return `<span class="hljs-addition">+${markInlineChanges(after[newLine++], changes[index].changes)}</span>`;
        case " ": oldLine++; return ` ${after[newLine++]}`;
        default: return escapeHtml(line);
      }
    });
    return [`<span class="hljs-meta">${escapeHtml(header!)}</span>`, ...rows].join("\n");
  }).join("");
}

export function renderGitFileDiff(diff: string, currentText: string, highlight?: (text: string) => string[]): string | undefined {
  const source = splitLines(currentText.replace(/^\uFEFF/u, ""));
  if (source.length > MAX_MERGED_LINES) return undefined;
  const lines = splitLines(diff);
  if (!lines[0]?.startsWith("diff --git ")) return undefined;
  const rows: DiffLine[] = [];
  let oldLine = 1;
  let newLine = 1;
  let inHunks = false;
  const append = (kind: DiffLine["kind"], text: string): boolean => {
    if (kind !== "deletion") {
      if (newLine === 1) text = text.replace(/^\uFEFF/u, "");
      if (source[newLine - 1] !== text) return false;
    }
    rows.push({ kind, text, ...(kind !== "addition" ? { oldNumber: oldLine++ } : {}),
      ...(kind !== "deletion" ? { newNumber: newLine++ } : {}) });
    return rows.length <= MAX_MERGED_LINES;
  };
  // Git identifies edits; fill the gaps from the complete current file, checking hunk coordinates and text.
  for (let index = 1; index < lines.length; index += 1) {
    const line = lines[index]!;
    const hunk = PATCH_HUNK_HEADER.exec(line);
    if (!hunk) {
      if (line === "\\ No newline at end of file") continue;
      if (inHunks || line.startsWith("@@") || line.startsWith("diff --git ") || line === "GIT binary patch") return undefined;
      continue;
    }
    inHunks = true;
    let oldRemaining = Number(hunk[2] ?? 1);
    let newRemaining = Number(hunk[4] ?? 1);
    const oldStart = Number(hunk[1]) + (oldRemaining === 0 ? 1 : 0);
    const newStart = Number(hunk[3]) + (newRemaining === 0 ? 1 : 0);
    if (![oldStart, newStart, oldRemaining, newRemaining].every(Number.isSafeInteger)
      || oldStart < oldLine || newStart < newLine || newStart > source.length + 1
      || oldStart - oldLine !== newStart - newLine) return undefined;
    while (newLine < newStart) if (!append("context", source[newLine - 1]!)) return undefined;
    while (oldRemaining > 0 || newRemaining > 0) {
      const entry = lines[++index];
      if (entry === "\\ No newline at end of file") continue;
      if (entry === undefined) return undefined;
      const marker = entry[0];
      if (marker !== " " && marker !== "+" && marker !== "-") return undefined;
      if (marker !== "+" && --oldRemaining < 0) return undefined;
      if (marker !== "-" && --newRemaining < 0) return undefined;
      if (!append(marker === "+" ? "addition" : marker === "-" ? "deletion" : "context", entry.slice(1))) return undefined;
    }
  }
  while (newLine <= source.length) if (!append("context", source[newLine - 1]!)) return undefined;
  const before = highlight?.(rows.filter((row) => row.kind !== "addition").map((row) => row.text).join("\n"));
  const after = highlight?.(source.join("\n"));
  const oldNumberWidth = Math.max(2, String(oldLine - 1).length);
  const newNumberWidth = Math.max(2, String(newLine - 1).length);
  return renderDiffRows(rows, oldNumberWidth, newNumberWidth, "Git diff", (row) =>
    row.kind === "deletion" ? before?.[row.oldNumber! - 1] : after?.[row.newNumber! - 1]);
}

export function renderRecordedDiff(
  patch: string, filePath: string, originalPath: string, additions?: number, deletions?: number,
): string {
  const label = "本次修改";
  const normalized = patch.replace(/\r\n?/gu, "\n");
  const rows: Array<DiffLine & { highlighted?: string }> = [];
  if (PATCH_HUNK_START.test(normalized)) {
    for (const block of normalized.split(PATCH_HUNK_START)) {
      const [header, ...lines] = splitLines(block);
      const range = header && PATCH_HUNK_HEADER.exec(header);
      if (!range) continue;
      let oldNumber = Number(range[1]), newNumber = Number(range[3]);
      let oldRemaining = Number(range[2] ?? 1), newRemaining = Number(range[4] ?? 1);
      if (![oldNumber, newNumber, oldRemaining, newRemaining].every(Number.isSafeInteger)) continue;
      const hunk: DiffLine[] = [];
      for (const line of lines) {
        if (line === "\\ No newline at end of file") continue;
        const marker = line[0];
        if (marker !== " " && marker !== "+" && marker !== "-") break;
        if ((marker !== "+" && oldRemaining-- <= 0) || (marker !== "-" && newRemaining-- <= 0)) break;
        hunk.push({ kind: marker === "+" ? "addition" : marker === "-" ? "deletion" : "context", text: line.slice(1),
          oldNumber: marker === "+" ? undefined : oldNumber++, newNumber: marker === "-" ? undefined : newNumber++,
          hunk: hunk.length ? undefined : header });
      }
      const before = highlightTextLines(hunk.filter((row) => row.kind !== "addition").map((row) => row.text).join("\n"), originalPath);
      const after = highlightTextLines(hunk.filter((row) => row.kind !== "deletion").map((row) => row.text).join("\n"), filePath);
      let oldIndex = 0, newIndex = 0;
      for (const row of hunk) {
        const left = row.kind === "addition" ? undefined : before[oldIndex++];
        const right = row.kind === "deletion" ? undefined : after[newIndex++];
        rows.push({ ...row, highlighted: right ?? left });
      }
    }
  } else if (!/^diff --git |^--- [^\n]*\n\+\+\+ /u.test(normalized)) {
    // Whole-file additions and deletions are recorded as file contents instead of hunks.
    const kind = additions && deletions === 0 ? "addition" : deletions && additions === 0 ? "deletion" : undefined;
    if (kind) {
      const highlighted = highlightTextLines(normalized, kind === "addition" ? filePath : originalPath);
      splitLines(normalized).forEach((text, index) => rows.push({ kind, text, highlighted: highlighted[index],
        ...(kind === "addition" ? { newNumber: index + 1 } : { oldNumber: index + 1 }) }));
    }
  }
  if (!rows.length) {
    return `<pre class="code" aria-label="${label}"><code>${highlightRecordedPatch(patch, filePath, originalPath) ?? escapeHtml(patch)}</code></pre>`;
  }
  let oldWidth = 2, newWidth = 2;
  for (const row of rows) {
    oldWidth = Math.max(oldWidth, String(row.oldNumber ?? "").length);
    newWidth = Math.max(newWidth, String(row.newNumber ?? "").length);
  }
  return renderDiffRows(rows, oldWidth, newWidth, label, (_row, index) => rows[index]?.highlighted);
}

export function renderDiffRows(
  rows: DiffLine[], oldNumberWidth: number, newNumberWidth: number, label: string,
  highlight: (row: DiffLine, index: number) => string | undefined,
): string {
  annotateChanges(rows);
  const content = rows.map((row, index) => {
    const id = row.newNumber !== undefined ? `L${row.newNumber}` : `D${row.oldNumber}`;
    const oldNumber = `<span class="diff-number" aria-hidden="true">${row.oldNumber ?? ""}</span>`;
    const newNumber = row.newNumber !== undefined
      ? `<a class="diff-number" href="#${id}" aria-label="Line ${row.newNumber}">${row.newNumber}</a>`
      : '<span class="diff-number" aria-hidden="true"></span>';
    const marker = row.kind === "addition" ? "+" : row.kind === "deletion" ? "-" : " ";
    const replacement = row.kind === "addition" && row.replacement ? " diff-replacement" : "";
    const text = markInlineChanges(highlight(row, index) ?? escapeHtml(row.text), row.changes);
    const header = row.hunk ? `<span class="line diff-hunk">${escapeHtml(row.hunk)}</span>` : "";
    const oldLine = row.oldNumber === undefined ? "" : ` data-old-line="${row.oldNumber}"`;
    return `${header}<span class="line diff-${row.kind}${replacement}" id="${id}"${oldLine}>${oldNumber}${newNumber}<span class="diff-marker" aria-hidden="true">${marker}</span><span class="diff-text">${text}</span></span>`;
  }).join("");
  return `<pre class="code git-diff" aria-label="${label}" style="--old-line-number-width:${oldNumberWidth}ch;--new-line-number-width:${newNumberWidth}ch"><code>${content}</code></pre>`;
}

function splitLines(value: string): string[] {
  return value === "" ? [] : value.replace(/\r\n?/gu, "\n").replace(/\n$/u, "").split("\n");
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");
}

export const GIT_DIFF_PREVIEW_CSS = `
.git-diff, .workspace-comparison, .markdown-diff {
  --comparison-add:var(--diff-add, light-dark(#1d864e, #82d99f));
  --comparison-edit:var(--diff-edit, light-dark(#3174c5, #70aaf2));
  --comparison-remove:var(--diff-remove, light-dark(#b83f48, #f18484));
  --comparison-add-bg:var(--diff-add-bg, light-dark(#c7f2d6, #154535));
  --comparison-edit-bg:var(--diff-edit-bg, light-dark(#cfe4ff, #203c5c));
  --comparison-remove-bg:var(--diff-remove-bg, light-dark(#ffd6da, #552b31));
}
.code.git-diff {
  --diff-base:var(--surface-canvas, var(--bg, light-dark(#fff, #1a1b1d)));
  background-color:var(--diff-base);
  color:var(--diff-text, light-dark(#1f2328, #e0e3e8));
}
.git-diff .line { display:flex; width:max-content; min-width:100%; padding-right:0; }
.git-diff .diff-number { display:inline-block; flex:none; box-sizing:content-box; width:var(--new-line-number-width, 2ch); padding:0 6px; text-align:right; color:var(--change-stripe, var(--git-diff-gutter-text, light-dark(#6e7781, #9699a3))); border-right:1px solid var(--git-diff-gutter-border, light-dark(#d8dee4, #36373c)); text-decoration:none; user-select:none; }
.git-diff .diff-number:first-child { width:var(--old-line-number-width, 2ch); }
.git-diff .diff-marker { flex:0 0 1.4em; text-align:center; user-select:none; color:var(--change-stripe, inherit); }
.git-diff .diff-text { flex:1 0 auto; padding-inline-end:16px; white-space:pre; background-color:var(--diff-code-background, transparent); }
.git-diff .diff-hunk { padding-inline-start:6px; color:var(--git-diff-gutter-text, light-dark(#6e7781, #8b949e)); }
.git-diff .diff-addition { --change-stripe:var(--comparison-add); --diff-code-background:var(--comparison-add-bg); }
.git-diff .diff-replacement { --change-stripe:var(--comparison-edit); --diff-code-background:var(--comparison-edit-bg); }
.git-diff .diff-deletion { --change-stripe:var(--comparison-remove); --diff-code-background:var(--comparison-remove-bg); }
.git-diff .diff-inline-change, .session-code-line .diff-inline-change {
  padding-block:0.08em;
  background-color:color-mix(in srgb, var(--change-stripe) 36%, transparent);
  color:color-mix(in srgb, currentColor 74%, light-dark(black, white));
}
.session-code-deleted .diff-inline-change { --change-stripe:var(--diff-remove); }
.session-code-added .diff-inline-change { --change-stripe:var(--diff-add); }
.git-diff :is(.diff-addition, .diff-deletion) {
  --preview-line-overlay:var(--change-stripe);
}
.git-diff .line:is(.workspace-anchor, .is-target-line, :target) > .diff-text {
  background-color:color-mix(in srgb, var(--preview-line-overlay, light-dark(#4d8ada, #8eb0d6)) 22%, var(--diff-code-background, var(--diff-base)));
}
.git-diff .line:is(.is-target-line, :target) { background:transparent; box-shadow:none; }
.git-diff .diff-text :is(.hljs-keyword, .hljs-literal, .hljs-selector-tag, .hljs-section) { color:var(--diff-keyword, light-dark(#7040ad, #c6a6ff)); }
.git-diff .diff-text :is(.hljs-type, .hljs-title.class_) { color:var(--diff-type, light-dark(#066378, #87d9ea)); }
.git-diff .diff-text :is(.hljs-title:not(.class_), .hljs-built_in, .hljs-builtin-name) { color:var(--diff-title, light-dark(#963d19, #ffac8b)); }
.git-diff .diff-text :is(.hljs-string, .hljs-regexp) { color:var(--diff-string, light-dark(#176638, #8edfa4)); }
.git-diff .diff-text .hljs-number { color:var(--diff-number, light-dark(#8e2e5b, #ffa7ce)); }
.git-diff .diff-text :is(.hljs-attr, .hljs-attribute, .hljs-variable, .hljs-template-variable) { color:var(--diff-variable, light-dark(#775703, #ead484)); }
.git-diff .diff-text :is(.hljs-comment, .hljs-quote) { color:var(--syntax-comment, light-dark(#5c5c5c, #b8b8b8)); }
.git-diff .diff-text .hljs-meta { color:var(--diff-meta, light-dark(#586778, #acbec8)); }
.git-diff .diff-text .hljs-params { color:inherit; }
@media (max-width:640px) { .git-diff .diff-number { padding:0 4px; } }
`;
