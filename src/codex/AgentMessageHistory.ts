import { open } from "node:fs/promises";
import path from "node:path";
import Database from "better-sqlite3";

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

interface Sender {
  author: string;
  file: string;
  parent: string;
}

function senders(home: string, thread: string): Sender[] {
  const db = new Database(path.join(home, "state_5.sqlite"), { readonly: true, fileMustExist: true, timeout: 0 });
  try {
    return db.prepare(`
      SELECT child.agent_path AS author, child.rollout_path AS file, parent.rollout_path AS parent
      FROM thread_spawn_edges AS edge
      JOIN threads AS parent ON parent.id = edge.parent_thread_id
      JOIN threads AS child ON child.id = edge.child_thread_id
      WHERE parent.id = ? AND parent.model_provider = 'openai' AND child.agent_path IS NOT NULL
    `).all(thread) as Sender[];
  } finally {
    db.close();
  }
}

// Walk backwards to the last compaction. A large tool result can put a recent
// message well outside any fixed-size tail. Only parse matching complete lines.
async function recentItems(file: string, type: string): Promise<Record<string, unknown>[]> {
  const handle = await open(file, "r");
  try {
    let end = (await handle.stat()).size;
    const chunk = Buffer.allocUnsafe(1024 * 1024);
    let suffix = Buffer.alloc(0);
    const items: Record<string, unknown>[] = [];
    const marker = Buffer.from(type === "function_call" ? '"send_message"' : '"agent_message"');
    const compacted = Buffer.from('"type":"compacted"');
    while (end > 0) {
      const size = Math.min(end, chunk.length);
      end -= size;
      if ((await handle.read(chunk, 0, size, end)).bytesRead !== size) break;
      const data = Buffer.concat([chunk.subarray(0, size), suffix]);
      let right = data.length;
      while (right > 0) {
        const left = data.lastIndexOf(10, right - 1) + 1;
        if (!left && end > 0) break;
        const line = data.subarray(left, right);
        if (type === "agent_message" && line.subarray(0, 100).includes(compacted)) return items;
        if (line.includes(marker)) {
          try {
            const row: unknown = JSON.parse(line.toString("utf8"));
            if (record(row) && row.type === "response_item" && record(row.payload) && row.payload.type === type) items.push(row.payload);
          } catch { /* An incomplete record cannot establish provenance. */ }
        }
        right = left - 1;
      }
      // A single response item can be a multi-MiB image. Don't accumulate it.
      suffix = data.subarray(0, Math.max(0, Math.min(right, chunk.length)));
    }
    return items;
  } finally {
    await handle.close();
  }
}

interface VerifiedMessage {
  author: string;
  recipient: string;
  text: string;
}
export type AgentMessageRepairs = ReadonlyMap<string, VerifiedMessage>;

export function collaborationMessage(item: Record<string, unknown>): { text: string; recipient: string } | undefined {
  if (item.type !== "function_call" || item.namespace !== "collaboration" || item.name !== "send_message"
    || item.encrypted_content != null || typeof item.arguments !== "string") return;
  let args: unknown;
  try { args = JSON.parse(item.arguments); } catch { return; }
  if (record(args) && typeof args.message === "string" && args.message && typeof args.target === "string") {
    return { text: args.message, recipient: args.target };
  }
}

// Codex can wrap a third-party collaboration.send_message argument as encrypted_content.
// Require an exact match in the sender's independent tool record, never guess from encoding.
export async function agentMessageRepairs(home: string, thread: string): Promise<AgentMessageRepairs> {
  const repairs = new Map<string, VerifiedMessage>();
  try {
    const children = senders(home, thread);
    if (!children.length) return repairs;
    const messages = await recentItems(children[0]!.parent, "agent_message");
    for (const { author, file } of children) {
      const candidates = messages.filter(m => m.author === author && Array.isArray(m.content)
        && m.content.some(part => record(part) && part.type === "encrypted_content"));
      if (!candidates.length) continue;
      const calls = await recentItems(file, "function_call").catch(() => []);
      for (const call of calls) {
        const delivery = collaborationMessage(call);
        if (!delivery) continue;
        const { text, recipient } = delivery;
        for (const m of candidates) {
          if (typeof m.id === "string" && m.recipient === recipient && Array.isArray(m.content)
            && m.content.some(part => record(part) && part.type === "encrypted_content" && part.encrypted_content === text)) {
            repairs.set(m.id, { author, recipient, text });
          }
        }
      }
    }
  } catch { /* Missing or incompatible optional Codex index. Leave the original transport alone. */ }
  return repairs;
}

export function repairAgentMessage(item: Record<string, unknown>, repairs: AgentMessageRepairs): boolean {
  if (item.type !== "agent_message" || typeof item.id !== "string" || !Array.isArray(item.content)) return false;
  const match = repairs.get(item.id);
  if (!match || match.author !== item.author || match.recipient !== item.recipient) return false;
  let changed = false;
  for (const [i, part] of item.content.entries()) {
    if (record(part) && part.type === "encrypted_content" && part.encrypted_content === match.text) {
      item.content[i] = { type: "input_text", text: match.text };
      changed = true;
    }
  }
  return changed;
}
