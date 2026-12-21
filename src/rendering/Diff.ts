import { inlineDiff, markInlineChanges, type InlineSpan } from "../local-files/InlineDiff.js";
import { highlightPreviewCode, highlightTextLines, MAX_PREVIEW_HIGHLIGHT_BYTES, syntaxLanguageFor } from "./Syntax.js";
const byteLength = (value: string, _encoding?: string) => new TextEncoder().encode(value).byteLength;
const MAX_MERGED_LINES = 20_000;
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
  if (byteLength(patch, "utf8") > MAX_PREVIEW_HIGHLIGHT_BYTES) return undefined;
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
