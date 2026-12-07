import fs from "node:fs/promises";
import type { Stats } from "node:fs";

const MAX_SOURCE_BYTES = 16 * 1024 * 1024;
const MAX_INLINE_LINES = 10_000;
const PAGE_LINES = 2_048;
const PAGE_CHARACTERS = 256 * 1024;
const CONTEXT_LINES = 128;
const CONTEXT_CHARACTERS = 32 * 1024;

interface SourcePage {
  line: number;
  offset: number;
}

export interface WorkspaceSourceRange {
  start: number;
  end: number;
  total: number;
  previous?: number;
  next?: number;
  contextStart?: number;
  contextEnd?: number;
}

interface SourceIndex {
  text: string;
  pages: SourcePage[];
  total: number;
  truncated: boolean;
}

export class WorkspaceSourcePreview {
  private recent?: { key: string; index: Promise<SourceIndex> };

  async read(file: string, stat: Stats, encoding: string, line: number): Promise<{
    text: string; range?: WorkspaceSourceRange; truncated: boolean; clipped: boolean; firstLine?: number;
  }> {
    const key = JSON.stringify([file, encoding, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
    if (this.recent?.key !== key) this.recent = { key, index: readSourceIndex(file, stat.size, encoding) };
    const { index } = this.recent;
    try {
      const { text, pages, total, truncated } = await index;
      if (total <= MAX_INLINE_LINES && text.length <= PAGE_CHARACTERS && !truncated) {
        return { text, truncated, clipped: false };
      }
      const target = Math.min(line, total);
      let pageIndex = pages.length - 1;
      while (pages[pageIndex]!.line > target) pageIndex -= 1;
      const page = pages[pageIndex]!, next = pages[pageIndex + 1];
      const end = next ? next.offset - 1 : text.length;
      const range: WorkspaceSourceRange = { start: page.line, end: next ? next.line - 1 : total,
        total, previous: pages[pageIndex - 1]?.line, next: next?.line };
      const clipped = end - page.offset > PAGE_CHARACTERS;
      if (clipped) {
        return { text: text.slice(page.offset, page.offset + PAGE_CHARACTERS).replace(/[\uD800-\uDBFF]$/u, "") + " …",
          range, truncated, clipped, firstLine: range.start };
      }
      // Retain neighboring lines so jumps can center even at section boundaries.
      let startOffset = page.offset, endOffset = end, firstLine = range.start, lastLine = range.end;
      while (startOffset > 0 && range.start - firstLine < CONTEXT_LINES) {
        const offset = startOffset === 1 ? 0 : text.lastIndexOf("\n", startOffset - 2) + 1;
        if (page.offset - offset > CONTEXT_CHARACTERS) break;
        startOffset = offset;
        firstLine -= 1;
      }
      while (endOffset < text.length && lastLine - range.end < CONTEXT_LINES) {
        const newline = text.indexOf("\n", endOffset + 1);
        const offset = newline < 0 ? text.length : newline;
        if (offset - end > CONTEXT_CHARACTERS) break;
        endOffset = offset;
        lastLine += 1;
      }
      if (firstLine !== range.start) range.contextStart = firstLine;
      if (lastLine !== range.end) range.contextEnd = lastLine;
      return {
        text: text.slice(startOffset, endOffset),
        range, truncated, clipped, firstLine,
      };
    } catch (error) {
      if (this.recent?.index === index) this.recent = undefined;
      throw error;
    }
  }
}

async function readSourceIndex(file: string, size: number, encoding: string): Promise<SourceIndex> {
  const handle = await fs.open(file, "r");
  let text: string, truncated: boolean;
  try {
    const buffer = Buffer.allocUnsafe(Math.min(size, MAX_SOURCE_BYTES));
    let bytesRead = 0;
    while (bytesRead < buffer.length) {
      const result = await handle.read(buffer, bytesRead, buffer.length - bytesRead, bytesRead);
      if (!result.bytesRead) break;
      bytesRead += result.bytesRead;
    }
    truncated = bytesRead < size;
    text = new TextDecoder(encoding).decode(buffer.subarray(0, bytesRead), { stream: truncated }).replace(/\r\n?/gu, "\n");
  } finally {
    await handle.close();
  }
  const pages: SourcePage[] = [{ line: 1, offset: 0 }];
  let total = 0, start = 0, end: number;
  do {
    end = text.indexOf("\n", start);
    total += 1;
    const page = pages.at(-1)!;
    const lineEnd = end < 0 ? text.length : end;
    if (total > page.line && (total - page.line >= PAGE_LINES || lineEnd - page.offset > PAGE_CHARACTERS)) {
      pages.push({ line: total, offset: start });
    }
    start = end + 1;
  } while (end >= 0);
  return { text, pages, total, truncated };
}
