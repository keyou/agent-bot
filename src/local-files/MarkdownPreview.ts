import path from "node:path";
import type { MarkdownPage } from "../protocol/WorkspaceContent.js";

const MARKDOWN_EXTENSIONS = new Set([".markdown", ".md", ".mdown", ".mkd", ".mkdn"]);
const PAGE_LINES = 400;
const PAGE_COST = 32 * 1024;

export function isMarkdownFile(filePath: string): boolean {
  return MARKDOWN_EXTENSIONS.has(path.extname(filePath).toLowerCase());
}

interface Boundary {
  line: number;
  offset: number;
  fence: string;
}

export class MarkdownPreview {
  private readonly pages: Boundary[] = [{ line: 1, offset: 0, fence: "" }];

  constructor(private readonly text: string, private readonly total: number) {}

  static fromSnapshot(value: string, line: number) {
    const text = value.replace(/\r\n?/gu, "\n");
    let total = 1;
    for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) total++;
    return new MarkdownPreview(text, total).read(line, []);
  }

  // Compute only the boundaries needed for this jump. Keep offsets, not parsed
  // documents, so paging through a trace never retains its HTML or token trees.
  read(line: number, notices: string[]) {
    const target = Math.min(line, this.total);
    let index = this.pages.length - 1;
    while (index && this.pages[index]!.line > target) index--;
    for (;;) {
      const first = this.pages[index]!;
      let { offset, fence } = first;
      let end = first.line - 1, cost = 0;
      let boundary: Boundary | undefined, section: Boundary | undefined;
      while (end < this.total && end - first.line + 1 < PAGE_LINES) {
        const newline = this.text.indexOf("\n", offset);
        const row = this.text.slice(offset, newline < 0 ? undefined : newline);
        // Tables, math and inline formatting can create many nodes per byte.
        let weight = row.length + 1;
        if (!fence && weight <= PAGE_COST) weight += (row.match(/[|\[`$*_]/gu)?.length ?? 0) * 24;
        if (end >= first.line && cost + weight > PAGE_COST) break;
        cost += weight;
        if (!fence && /^ {0,3}#{1,6}\s/u.test(row)) section = { line: end + 1, offset, fence };
        const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(row)?.[1];
        if (marker && !fence) fence = marker;
        else if (marker?.startsWith(fence) && row.trim().length === marker.length) fence = "";
        offset = newline < 0 ? this.text.length + 1 : newline + 1;
        end++;
        if (!fence && !row.trim()) boundary = { line: end + 1, offset, fence };
      }
      // Prefer whole blocks. An oversized fence must stay literal even when
      // the next page starts in the middle of its contents.
      if (offset === this.text.length && end < this.total) {
        // Include a trailing newline rather than creating an empty last page.
        end++;
        offset++;
      }
      if (section && section.line - first.line >= (end - first.line + 1) * 0.75) boundary = section;
      if (end < this.total && boundary && boundary.line - first.line >= (end - first.line + 1) / 2) {
        end = boundary.line - 1;
        ({ offset, fence } = boundary);
      }
      if (end < this.total) this.pages[index + 1] = { line: end + 1, offset, fence };
      if (end >= target) {
        const page: MarkdownPage | undefined = index || end < this.total || cost > PAGE_COST
          ? { start: first.line, end, total: this.total, previous: this.pages[index - 1]?.line, next: this.pages[index + 1]?.line }
          : undefined;
        let text = this.text.slice(first.offset, offset - 1);
        if (text.length > PAGE_COST) {
          text = text.slice(0, PAGE_COST).replace(/[\uD800-\uDBFF]$/u, "") + " …";
          notices.push("单行过长，仅显示开头。可打开原始文件查看完整内容。");
        }
        const tableContinuation = index > 0 && /^ *\|.*\n *\|/u.test(text) && !/^ *\|.*\n *\| *:?-+/u.test(text);
        return { text, notices, page, plain: !!first.fence || cost > PAGE_COST || !!(fence && page) || tableContinuation };
      }
      index++;
    }
  }
}

export type MarkdownSlice = ReturnType<MarkdownPreview["read"]>;
