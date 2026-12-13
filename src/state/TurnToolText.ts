import { createHash } from "node:crypto";
import { setImmediate as yieldEventLoop } from "node:timers/promises";
import type { ToolState } from "../runtime/types.js";
import type { PreviewRecord } from "./TurnPreviewJournal.js";

export const toolTextFields = ["command", "output", "error"] as const;
type Field = typeof toolTextFields[number];
type Texts = Record<Field, string>;
type Checkpoint = { offset: number; chars: number };
type FieldIndex = { length: number; checkpoints: Checkpoint[]; hash: ReturnType<typeof createHash> };
type ToolIndex = Record<Field, FieldIndex>;
type Batch = { records: PreviewRecord[]; starts: number[]; offset: number; end: boolean };
type ReadBatch = (offset: number, through: number) => Batch;
const stride = 256 * 1024;

function changes(record: PreviewRecord, tool: string): Array<[Field, string, boolean]> {
  if (record.kind === "seed") {
    const activity = record.state.activities.find((item) => item.kind === "tool" && item.id === tool);
    if (activity?.kind !== "tool") return [];
    const { command, output, error } = activity.tool;
    return [["command", command ?? "", false],
      ["output", record.state.fullToolOutputs?.[tool] ?? output ?? "", false],
      ["error", record.state.fullToolErrors?.[tool] ?? error ?? "", false]];
  }
  if (record.kind !== "event") return [];
  const event = record.event;
  if ((event.type === "tool_started" || event.type === "tool_updated") && event.tool.id === tool) {
    return toolTextFields.flatMap((field) => {
      const change = record.texts.find((item) => item.field === field && item.key === `tool:${tool}:${field}`);
      const text = change?.text ?? event.tool[field];
      return typeof text === "string" ? [[field, text, change?.append ?? false]] : [];
    });
  }
  if (event.type === "tool_output_delta" && event.toolId === tool) {
    const change = record.texts.find((item) => item.key === `tool:${tool}:output`);
    return [["output", change?.text ?? event.delta, change?.append ?? true]];
  }
  return [];
}

async function scan(read: ReadBatch, offset: number, through: number, visit: (record: PreviewRecord, start: number) => boolean | void) {
  let yieldedAt = performance.now();
  while (offset < through) {
    const batch = read(offset, through);
    for (const [index, record] of batch.records.entries()) {
      if (visit(record, batch.starts[index]!) === false) return batch.offset;
    }
    if (batch.end || batch.offset === offset) return batch.offset;
    offset = batch.offset;
    if (performance.now() - yieldedAt >= 8) { await yieldEventLoop(); yieldedAt = performance.now(); }
  }
  return offset;
}

function newField(): FieldIndex { return { length: 0, checkpoints: [], hash: createHash("sha256") }; }
function copyField(field: FieldIndex): FieldIndex {
  return { ...field, hash: field.hash.copy(), checkpoints: [...field.checkpoints] };
}
type ToolMetadata = { toolKind?: string; toolStatus?: ToolState["status"]; files?: ToolState["files"]; imagePath?: string };
type Entry = ToolMetadata & { end: number; through: number; index: ToolIndex; found: boolean; fileId: string };
type Page = ToolMetadata & Texts & { remaining: Field[]; next?: number; revision: string; outputIsError?: boolean };

/** Indexes recent tool reads by range, without retaining log text or rebuilding the full Turn. */
export class TurnToolTextReader {
  private readonly cache = new Map<string, Entry>();
  private readonly pending = new Map<string, Promise<Entry>>();

  async page(key: string, tool: string, read: ReadBatch, through: number, fileId: string, offset: number, limit: number): Promise<Page | { busy: true } | undefined> {
    let entry = this.cache.get(key);
    if (entry?.fileId !== fileId || entry.through > through) entry = undefined;
    if (!entry || entry.through !== through) {
      let loading = this.pending.get(key);
      if (!loading) {
        if (this.pending.size >= 4) return { busy: true } as const;
        loading = this.index(tool, read, through, fileId, entry);
        this.pending.set(key, loading);
        const pending = loading;
        void pending.then((result) => {
          if (this.pending.get(key) !== pending) return;
          this.cache.delete(key); this.cache.set(key, result);
          while (this.cache.size > 8) this.cache.delete(this.cache.keys().next().value!);
        }, () => {}).finally(() => { if (this.pending.get(key) === pending) this.pending.delete(key); });
      }
      entry = await loading;
      if (entry.through < through || entry.fileId !== fileId) {
        if (this.pending.get(key) === loading) this.pending.delete(key);
        return this.page(key, tool, read, through, fileId, offset, limit);
      }
    } else { this.cache.delete(key); this.cache.set(key, entry); }
    if (!entry.found) return;
    const { index, end } = entry;
    const sameError = index.output.length === index.error.length && index.output.hash.copy().digest("hex") === index.error.hash.copy().digest("hex");
    const page: Texts = { command: "", output: "", error: "" };
    const remaining: Field[] = [];
    for (const field of toolTextFields) {
      if (field === "error" && sameError) continue;
      const source = index[field];
      if (offset >= source.length) continue;
      const until = Math.min(offset + limit, source.length);
      let left = 0, right = source.checkpoints.length;
      while (left + 1 < right) {
        const middle = (left + right) >>> 1;
        if (source.checkpoints[middle]!.chars <= offset) left = middle; else right = middle;
      }
      const start = source.checkpoints[left]!;
      const pieces: string[] = [];
      let chars = start.chars;
      await scan(read, start.offset, end, (record) => {
        for (const [name, text] of changes(record, tool)) {
          if (name !== field) continue;
          const next = chars + text.length;
          if (next > offset && chars < until) pieces.push(text.slice(Math.max(0, offset - chars), until - chars));
          chars = next;
        }
        return chars < until;
      });
      if (chars < until) throw new Error("Tool journal changed while reading a page.");
      page[field] = pieces.join("");
      if (until < source.length) remaining.push(field);
    }
    const revision = createHash("sha256").update(JSON.stringify([entry.fileId, sameError,
      ...toolTextFields.map((field) => index[field].checkpoints[0]?.offset ?? -1),
    ])).digest("base64url");
    return { ...page, remaining, revision, next: remaining.length ? offset + limit : undefined,
      toolKind: entry.toolKind, toolStatus: entry.toolStatus,
      files: offset === 0 ? entry.files : undefined, imagePath: offset === 0 ? entry.imagePath : undefined,
      outputIsError: sameError && index.output.length > 0 || undefined };
  }

  clear() { this.cache.clear(); this.pending.clear(); }

  private async index(tool: string, read: ReadBatch, through: number, fileId: string, previous?: Entry): Promise<Entry> {
    const index = previous ? { command: copyField(previous.index.command), output: copyField(previous.index.output), error: copyField(previous.index.error) }
      : { command: newField(), output: newField(), error: newField() };
    let found = previous?.found ?? false, toolKind = previous?.toolKind, files = previous?.files, imagePath = previous?.imagePath;
    let toolStatus = previous?.toolStatus;
    const end = await scan(read, previous?.end ?? 0, through, (record, offset) => {
      const event = record.kind === "event" ? record.event : undefined;
      if ((event?.type === "tool_started" || event?.type === "tool_updated") && event.tool.id === tool) {
        found = true;
        toolKind = event.tool.kind ?? toolKind;
        toolStatus = event.tool.status;
        files = event.tool.files ?? files;
        imagePath = event.tool.imagePath ?? imagePath;
      } else if (record.kind === "seed") {
        const activity = record.state.activities.find((item) => item.kind === "tool" && item.id === tool);
        if (activity?.kind === "tool") {
          toolKind = activity.tool.kind ?? toolKind;
          toolStatus = activity.tool.status;
          files = activity.tool.files ?? files;
          imagePath = activity.tool.imagePath ?? imagePath;
        }
      }
      for (const [field, text, append] of changes(record, tool)) {
        found = true;
        if (!append) index[field] = newField();
        const current = index[field];
        const last = current.checkpoints.at(-1);
        if (!last || current.length - last.chars >= stride) current.checkpoints.push({ offset, chars: current.length });
        current.length += text.length;
        // Hash UTF-16 code units so a surrogate pair split across two deltas compares correctly.
        current.hash.update(text, "utf16le");
      }
    });
    return { end, through, index, found, fileId, toolKind, toolStatus, files, imagePath };
  }
}
