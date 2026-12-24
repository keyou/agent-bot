import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import * as zlib from "node:zlib";
import type { WorkspaceAppServer } from "./WorkspaceAppServerSessions.js";

export type SearchTurn = { row: string; text: string }[];
export type SearchHistory = Map<string, SearchTurn>;
export type Checkpoint = {
  source: string; size?: number; modified?: number; offset?: number; turn?: string;
};
type HistoryRead = { turns: SearchHistory; checkpoint: Checkpoint; append: boolean };
const injected = /^(?:# AGENTS\.md instructions|<(?:environment_context|permissions instructions|turn_aborted|subagent_notification|collaboration_mode|local-command-|system-reminder|developer_instructions|skill>))/i;

function addPrompt(messages: SearchTurn, text: string, row: string) {
  text = text.trim();
  if (!text || injected.test(text) || messages.some(m => m.row !== "answer" && m.text === text)) return;
  messages.push({ row: messages.length ? row : "prompt", text });
}

// Read only public conversation items. Most bytes in a rollout belong to tool
// output, screenshots and reasoning: discard those lines before decoding JSON.
function relevant(header: Buffer) {
  const text = header.toString("utf8");
  return /"type"\s*:\s*"(?:task_started|task_complete|user_message|turn_context|thread_rolled_back|message)"/.test(text);
}

async function readRollout(path: string, size: number, compressed: boolean, previous: Checkpoint | undefined,
  cancelled: () => boolean): Promise<{ turns: SearchHistory; offset: number; turn?: string; append: boolean }> {
  const turns: SearchHistory = new Map();
  let offset = previous?.offset ?? 0, turn = previous?.turn, rebuild = false;
  function parse(line: Buffer) {
    const { type, payload: p } = JSON.parse(line.toString("utf8"));
    if (!p) return;
    if (type === "event_msg" && p.type === "thread_rolled_back") {
      if (previous) { rebuild = true; return; }
      if (Number.isSafeInteger(p.num_turns) && p.num_turns > 0) {
        for (const id of [...turns.keys()].slice(-p.num_turns)) turns.delete(id);
        turn = undefined;
      }
      return;
    }
    if (type === "turn_context" || (type === "event_msg" && p.type === "task_started")) {
      if (typeof p.turn_id === "string") turn = p.turn_id;
      return;
    }
    if (type !== "event_msg" && type !== "response_item") return;
    const id = p.turn_id ?? turn;
    if (!id || typeof id !== "string") return;
    const messages = turns.get(id) ?? [];
    if (type === "event_msg" && p.type === "user_message" && typeof p.message === "string") {
      addPrompt(messages, p.message, "prompt");
    } else if (type === "event_msg" && p.type === "task_complete") {
      if (typeof p.last_agent_message === "string" && p.last_agent_message.trim() && !messages.some(m => m.row === "answer")) {
        messages.push({ row: "answer", text: p.last_agent_message });
      }
    } else if (type === "response_item" && p.type === "message" && Array.isArray(p.content)) {
      const text = p.content.filter((item: { type: string }) => ["input_text", "output_text", "text"].includes(item.type))
        .map((item: { text: string }) => item.text).join("\n").trim();
      if (p.role === "user") addPrompt(messages, text, "prompt");
      else if (p.role === "assistant" && p.phase === "final_answer" && text) messages.push({ row: "answer", text });
    }
    if (messages.length) turns.set(id, messages);
  }
  if (size > offset) {
    const file = createReadStream(path, { start: offset, end: size - 1, highWaterMark: 256 * 1024 });
    const stream = compressed ? file.pipe(zlib.createZstdDecompress({ chunkSize: 256 * 1024 })) : file;
    if (compressed) file.on("error", error => stream.destroy(error));
    let parts: Buffer[] = [], length = 0, discard = false;
    try {
      for await (const chunk of stream) {
        if (cancelled() || rebuild) break;
        const buffer = chunk as Buffer;
        let start = 0;
        while (start < buffer.length) {
          const end = buffer.indexOf(10, start);
          const part = buffer.subarray(start, end < 0 ? undefined : end);
          length += part.length;
          if (!discard) {
            parts.push(part);
            if (end >= 0 || length >= 768) {
              const header = parts.length === 1 ? part : Buffer.concat(parts, Math.min(length, 768));
              discard = !relevant(header.subarray(0, 768));
              if (!discard && end >= 0) parse(parts.length === 1 ? part : Buffer.concat(parts, length));
            }
          }
          if (end < 0) break;
          offset += length + 1;
          parts = []; length = 0; discard = false;
          start = end + 1;
        }
      }
      if (length && !discard) {
        const last = Buffer.concat(parts, length);
        try {
          if (relevant(last.subarray(0, 768))) {
            parse(last);
            offset += length;
          }
        } catch (error) {
          // Re-read an unfinished JSON record from the previous newline on append.
          if (compressed || !(error instanceof SyntaxError)) throw error;
        }
      }
    } finally { file.destroy(); stream.destroy(); }
  }
  if (rebuild) return readRollout(path, size, compressed, undefined, cancelled);
  return { turns, offset, turn, append: Boolean(previous) };
}

export async function readSearchHistory(path: string | undefined, remote: string, runtime: WorkspaceAppServer | undefined,
  revision: string, previous: Checkpoint | undefined, cancelled: () => boolean): Promise<HistoryRead | undefined> {
  if (path && isAbsolute(path) && /\.jsonl(?:\.zst)?$/i.test(path)) {
    for (const file of path.endsWith(".zst") ? [path] : [path, path + ".zst"]) {
      const compressed = file.endsWith(".zst");
      if (compressed && !zlib.createZstdDecompress) break;
      try {
        const info = await stat(file);
        if (!info.isFile()) continue;
        const source = JSON.stringify([file, info.dev, info.ino, info.birthtimeMs]);
        const same = previous?.source === source;
        if (same && previous.size === info.size && previous.modified === info.mtimeMs) return;
        const tail = same && !compressed && info.size > (previous.size ?? 0) ? previous : undefined;
        const { turns, offset, turn, append } = await readRollout(file, info.size, compressed, tail, cancelled);
        return { turns, append, checkpoint: { source, size: info.size, modified: info.mtimeMs, offset, turn } };
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") continue;
        if (!runtime?.readRemoteHistoryPage) throw error;
        break;
      }
    }
  }
  // Agents without a readable local rollout may still expose paginated, read-only history.
  if (!runtime?.readRemoteHistoryPage || previous?.source === revision || cancelled()) return;
  const turns: SearchHistory = new Map(), seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await runtime.readRemoteHistoryPage(remote, { limit: 20, cursor });
    for (const turn of page.turns) {
      const messages: SearchTurn = [];
      for (const item of turn.items) {
        if (item.kind === "message" && item.role === "user") addPrompt(messages, item.text, "activity:" + item.id);
      }
      if (!turn.inProgress && turn.status === "completed" && turn.finalResponse) {
        messages.push({ row: "answer", text: turn.finalResponse });
      }
      turns.set(turn.turnId, messages);
    }
    cursor = page.nextCursor;
    if (cursor && seen.has(cursor)) throw new Error("Repeated Workspace history cursor.");
    if (cursor) seen.add(cursor);
  } while (cursor && !cancelled());
  return { turns: new Map([...turns].reverse()), append: false, checkpoint: { source: revision } };
}
