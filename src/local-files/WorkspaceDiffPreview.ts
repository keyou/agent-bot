import { createHash } from "node:crypto";
import { type DiffLine, renderDiffRows } from "./GitDiffPreview.js";
import { inlineDiff } from "./InlineDiff.js";
import { highlightTextLines } from "./PreviewSyntaxHighlight.js";
import { createWorkspaceDiff, WorkspaceError } from "./WorkspaceFiles.js";
import type { WorkspaceSourceRange } from "./WorkspaceSourcePreview.js";
import type { WorkspaceFindOptions } from "./WorkspaceFindPattern.js";
import { searchWorkspaceText } from "./WorkspaceTextSearch.js";

const RADIUS = 512;
const OVERLAP = 128;
const SIDE_CHARACTERS = 128 * 1024;
type Edit = [old: number, removed: number, line: number, added: number];
type Block = [...Edit, row: number, visibleDeletions: number];
interface View {
  diffStyle?: "file" | "diff";
  diffRow?: number;
  diffOpen?: "0" | "1";
  diffTarget?: string;
  diffFolds?: string;
}

export function needsDiffWindow(before: string, after: string) {
  if (before.length + after.length > 256 * 1024) return true;
  let lines = 0;
  for (const text of [before,after]) {
    const newline = /\r\n?|\n/gu;
    while (newline.test(text)) if (++lines >= 9_000) return true;
  }
  return false;
}

// Keep offsets instead of a DOM row (or even a JS string) for every line.
class Lines {
  readonly offsets: Uint32Array;
  constructor(readonly text: string) {
    let count = text && !text.endsWith("\n") ? 1 : 0;
    for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) count++;
    this.offsets = new Uint32Array(count);
    for (let i = 1; i < count; i++) this.offsets[i] = text.indexOf("\n",this.offsets[i - 1]) + 1;
  }
  get length() { return this.offsets.length; }
  slice(first: number, end: number) {
    return this.text.slice(this.offsets[first - 1] ?? this.text.length,this.offsets[end - 1] ?? this.text.length);
  }
  at(line: number) {
    const start = this.offsets[line - 1]!;
    const end = this.offsets[line] ?? this.text.length;
    return this.text.slice(start,end - Number(this.text[end - 1] === "\n"));
  }
}

function layout(edits: Edit[], open: boolean, overrides = "") {
  const exceptions = new Set(overrides.split(",").map(Number));
  let extra = 0;
  const blocks: Block[] = edits.map(([old,removed,line,added]) => {
    const visible = open !== exceptions.has(old) ? removed : 0;
    const row = line + extra;
    extra += visible;
    return [old,removed,line,added,row,visible];
  });
  return {blocks,extra};
}

function locate(blocks: Block[], id: string) {
  const line = Number(id.slice(1)), oldSide = id.startsWith("D");
  let offset = 0;
  for (const [old,removed,current,added,row,visible] of blocks) {
    const start = oldSide ? old : current;
    if (line < start) break;
    if (oldSide && line < old + removed) return row + (visible ? line - old : 0);
    offset = oldSide ? row + visible + added - old - removed : row + visible - current;
  }
  return line + offset;
}

function coordinates(blocks: Block[], row: number): Omit<DiffLine,"text"> {
  let lo = 0, hi = blocks.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (blocks[mid]![4] <= row) lo = mid + 1;
    else hi = mid;
  }
  if (!lo) return {kind:"context",oldNumber:row,newNumber:row};
  const [old,removed,line,added,start,visible] = blocks[lo - 1]!;
  const offset = row - start - visible;
  if (offset < 0) return {kind:"deletion",oldNumber:old + row - start};
  if (offset < added) return {kind:"addition",newNumber:line + offset,replacement:removed > 0};
  return {kind:"context",oldNumber:old + removed + offset - added,newNumber:line + offset};
}

export class WorkspaceDiffPreview {
  private inlineChanges = new Map<number, ReturnType<typeof inlineDiff>>();

  private constructor(readonly revision: string, private before: Lines, private after: Lines, private edits: Edit[]) {}

  static async create(root: string, previous: string, current: string) {
    const normalize = (text: string) => text.replace(/^\uFEFF/u,"").replace(/\r\n?/gu,"\n");
    const before = new Lines(normalize(previous)), after = new Lines(normalize(current));
    const revision = createHash("sha256").update(before.text).update("\0").update(after.text).digest("hex");
    if (!before.length || !after.length) {
      const edits: Edit[] = before.length || after.length ? [[1,before.length,1,after.length]] : [];
      return new WorkspaceDiffPreview(revision,before,after,edits);
    }
    const patch = await createWorkspaceDiff(root,before.text,after.text,true);
    const edits: Edit[] = [];
    // Zero-context hunks describe complete runs, even when a run spans many windows.
    let left = 1, right = 1;
    for (const match of patch.matchAll(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gmu)) {
      const removed = Number(match[2] ?? 1), added = Number(match[4] ?? 1);
      const old = Number(match[1]) + Number(!removed), line = Number(match[3]) + Number(!added);
      if (line < right || old - left !== line - right || old + removed > before.length + 1 || line + added > after.length + 1)
        throw new WorkspaceError("无法对齐 Git 改动与文件内容，请刷新后重试。",409);
      edits.push([old,removed,line,added]);
      left = old + removed; right = line + added;
    }
    if ((patch && !edits.length) || before.length - left !== after.length - right)
      throw new WorkspaceError("Git 改动与文件行数不符，请刷新后重试。",409);
    return new WorkspaceDiffPreview(revision,before,after,edits);
  }

  markdownChanges(visibleLines: number, previousBytes: number) {
    return this.edits.filter(([, , line, added]) => line <= visibleLines + Number(!added)).map(([old, removed, line, added]) => {
      const text = removed && previousBytes > 0 ? this.before.slice(old, old + removed) : "";
      if (removed && previousBytes <= 0) return { old, removed, line, added };
      previousBytes -= Buffer.byteLength(text);
      return { old, removed, line, added, previous: previousBytes >= 0 ? text : undefined };
    });
  }

  render(file: string, view: View, emptyNotice?: string) {
    const {blocks,extra} = layout(this.edits,view.diffOpen ? view.diffOpen === "1" : view.diffStyle !== "file",view.diffFolds);
    const total = this.after.length + extra;
    const target = view.diffTarget ? locate(blocks,view.diffTarget) : view.diffRow ?? blocks[0]?.[4] ?? 1;
    const center = Math.max(1,Math.min(total,target));
    const read = (number: number): DiffLine => {
      const row = coordinates(blocks,number);
      const text = row.newNumber ? this.after.at(row.newNumber) : this.before.at(row.oldNumber!);
      return {...row,text};
    };
    const side = (direction: number) => {
      const rows: DiffLine[] = [];
      let characters = 0;
      for (let i = 1; i <= RADIUS; i++) {
        const line = center + i * direction;
        if (line < 1 || line > total) break;
        const row = read(line);
        if (rows.length >= OVERLAP && characters + row.text.length > SIDE_CHARACTERS) break;
        characters += row.text.length;
        rows.push(row);
      }
      return rows;
    };
    const leading = side(-1), trailing = side(1);
    const rows = total ? [...leading.reverse(),read(center),...trailing] : [];
    // Leave enough rows on both sides of a jump to fill the viewport even around minified code.
    const longRows = rows.filter(row => row.text.length > 2048);
    const lineLimit = Math.floor(2 * SIDE_CHARACTERS / Math.max(2,longRows.length));
    let clipped = false;
    for (const row of longRows) {
      if (row.text.length <= lineLimit) continue;
      row.text = row.text.slice(0,lineLimit).replace(/[\uD800-\uDBFF]$/u,"") + " …";
      clipped = true;
    }
    const first = center - leading.length, last = center + trailing.length;
    const start = first === 1 ? first : first + Math.min(OVERLAP,Math.floor(leading.length / 2));
    const end = last === total ? last : last - Math.min(OVERLAP,Math.floor(trailing.length / 2));
    const range: WorkspaceSourceRange = {start,end,total:Math.max(total,1),contextStart:first,contextEnd:last,
      previous:start > 1 ? start - 1 : undefined,next:end < total ? end + 1 : undefined};
    const highlight = (kind: "deletion" | "addition") =>
      highlightTextLines(rows.filter(row => row.kind !== kind).map(row => row.text).join("\n"),file);
    const after = highlight("deletion"), before = rows.some(row => row.kind === "deletion") ? highlight("addition") : [];
    // Edits are immutable for this revision. Retain only the current window for overlapping pages and fold changes.
    const currentChanges = new Map<number, ReturnType<typeof inlineDiff>>();
    for (const [old, removed, line, added, row, visible] of blocks) {
      if (row > last) break;
      if (!removed || !added || row + visible + added <= first) continue;
      const pairs = this.inlineChanges.get(old) ?? inlineDiff(removed, added, i => this.before.at(old + i), j => this.after.at(line + j));
      currentChanges.set(old, pairs);
      for (const pair of pairs) {
        const left = visible && rows[row - first + pair.left];
        const right = rows[row - first + visible + pair.right];
        if (left) left.changes = pair.removed;
        if (right) right.changes = pair.added;
      }
    }
    this.inlineChanges = currentChanges;
    let l = 0, r = 0;
    const html = renderDiffRows(rows,Math.max(2,String(this.before.length).length),Math.max(2,String(this.after.length).length),"Git diff",row => {
      const left = row.oldNumber ? before[l++] : undefined;
      return row.newNumber ? after[r++] : left;
    });
    const notices = [];
    if (!blocks.length) notices.push(emptyNotice ?? "这个范围内没有内容差异。");
    if (clipped) notices.push("当前分段中的超长行仅显示开头部分。");
    const notice = notices.map(message => '<div class="workspace-notice">' + message + "</div>").join("");
    return {html:notice + html,sourceRange:range,diffWindow:{revision:this.revision,blocks,center}};
  }

  async find(query: string, page: number, signal: AbortSignal, options: WorkspaceFindOptions, target?: string, column?: number) {
    const {blocks} = layout(this.edits,true);
    let line = 1;
    const parts: string[] = [];
    for (const [old,removed,current] of blocks) {
      if (!removed) continue;
      parts.push(this.after.slice(line,current),this.before.slice(old,old + removed).replace(/([^\n])$/u,"$1\n"));
      line = current;
    }
    parts.push(this.after.slice(line,this.after.length + 1));
    const origin = target && column !== undefined ? {line:locate(blocks,target),column} : undefined;
    const results = await searchWorkspaceText({text:parts.join("")},"utf-8",query,page,signal,origin,options);
    return {...results,matches:results.matches.map(match => {
      const row = coordinates(blocks,match.line);
      return {...match,id:row.newNumber ? "L" + row.newNumber : "D" + row.oldNumber};
    })};
  }
}
