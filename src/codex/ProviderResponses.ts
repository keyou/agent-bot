import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";
import type { IncomingHttpHeaders } from "node:http";
import { collaborationMessage, repairAgentMessage, type AgentMessageRepairs } from "./AgentMessageHistory.js";
import { CompactionError, type ProviderCompaction } from "./ProviderCompaction.js";

const MAX_EVENT_BYTES = 32 * 1024 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// A child can send a new message before the parent is reopened. Retain only
// fingerprints of the tool arguments returned by this specific bridge route.
export class BridgeMessages {
  private readonly sent = new Set<string>();

  private key(recipient: string, text: string): string {
    return createHash("sha256").update(JSON.stringify([recipient, text])).digest("hex");
  }

  observe(item: Record<string, unknown>): void {
    const delivery = collaborationMessage(item);
    if (!delivery) return;
    this.sent.add(this.key(delivery.recipient, delivery.text));
    if (this.sent.size > 1024) this.sent.delete(this.sent.keys().next().value!);
  }

  contains(recipient: string, text: string): boolean {
    return this.sent.size > 0 && this.sent.has(this.key(recipient, text));
  }
}

function identifier(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function turnThreadId(metadata: unknown): string | undefined {
  if (typeof metadata !== "string") return;
  try {
    const value: unknown = JSON.parse(metadata);
    if (record(value)) return identifier(value.thread_id);
  } catch { /* Optional Codex metadata can be absent or malformed. */ }
}

// A route can serve multiple Codex subagents. Only the current thread identifies
// a cache partition within a task. Never forward the original metadata.
function providerConversationId(scope: string, headers: IncomingHttpHeaders, metadata: unknown): string {
  const client = record(metadata) ? metadata : {};
  const thread = identifier(headers["thread-id"]) ?? identifier(client.thread_id)
    ?? turnThreadId(headers["x-codex-turn-metadata"]) ?? turnThreadId(client["x-codex-turn-metadata"]);
  return createHash("sha256").update(JSON.stringify([scope, thread])).digest("hex");
}

// Only transform the wire copy. The original rollout still belongs to Codex.
export function providerRequest(bytes: Buffer, scope: string, options: {
  headers?: IncomingHttpHeaders; repairs?: AgentMessageRepairs; live?: BridgeMessages;
  summaries?: ProviderCompaction; remoteCompaction?: boolean;
} = {}) {
  const { headers = {}, repairs, live, summaries } = options;
  const body: unknown = JSON.parse(bytes.toString("utf8"));
  if (!record(body) || typeof body.model !== "string" || !Array.isArray(body.input)) {
    throw new Error("Invalid Responses input");
  }
  const conversationId = providerConversationId(scope, headers, body.client_metadata);
  summaries?.restore(body.input);
  const compact = !options.remoteCompaction && summaries?.prepare(body, body.input) ? summaries : undefined;
  body.input = body.input.filter(item => {
    if (!record(item)) return true;
    if (item.type === "reasoning") return false;
    if (repairs) repairAgentMessage(item, repairs);
    removePrivateAgentContent(item, live);
    if (item.type === "agent_message" && Array.isArray(item.content) && !item.content.length) return false;
    delete item.internal_chat_message_metadata_passthrough;
    return true;
  });
  delete body.previous_response_id;
  delete body.conversation;
  delete body.client_metadata;
  delete body.safety_identifier;
  if (body.prompt_cache_key) body.prompt_cache_key = conversationId;
  if (Array.isArray(body.include)) body.include = body.include.filter(field => field !== "reasoning.encrypted_content");
  return { body: JSON.stringify(body), conversationId, compact };
}

// A bridge must neither receive nor persist another provider's private message parts.
function removePrivateAgentContent(item: Record<string, unknown>, live?: BridgeMessages): void {
  if (item.type !== "agent_message" || !Array.isArray(item.content)) return;
  item.content = item.content.flatMap(part => {
    if (!record(part) || part.type !== "encrypted_content") return [part];
    const text = part.encrypted_content;
    return typeof item.recipient === "string" && typeof text === "string" && live?.contains(item.recipient, text)
      ? [{ type: "input_text", text }] : [];
  });
}

// Preserve summaries and item indices for downstream events.
function cleanItem(item: unknown, live?: BridgeMessages): void {
  if (!record(item)) return;
  live?.observe(item);
  delete item.internal_chat_message_metadata_passthrough;
  removePrivateAgentContent(item);
  if (item.type !== "reasoning") return;
  delete item.content;
  delete item.encrypted_content;
  item.summary ??= [];
}

function cleanResponse(value: unknown, live?: BridgeMessages): void {
  if (record(value) && Array.isArray(value.output)) value.output.forEach(item => cleanItem(item, live));
}

export function providerJson(bytes: Buffer, live?: BridgeMessages, compact?: ProviderCompaction): string {
  const response: unknown = JSON.parse(bytes.toString("utf8"));
  if (compact && record(response)) compact.complete(response);
  cleanResponse(response, live);
  return JSON.stringify(response);
}

export type ProviderQueueListener = (update: { position?: number } | "output" | "disconnected") => void;

function observeQueue(line: string, notify: ProviderQueueListener): void {
  let queue: unknown;
  try { queue = JSON.parse(line.slice(": trae-queue ".length)); }
  catch { return; } // Optional Bridge comments must never break the response stream.
  if (!record(queue)) return;
  const position = queue.position;
  if (typeof position === "number" && Number.isSafeInteger(position) && position >= 0) notify({ position });
  else if (queue.hasPosition === false || position === null) notify({});
}

function cleanEvent(lines: string[], notify?: ProviderQueueListener, live?: BridgeMessages, compact?: ProviderCompaction): string | undefined {
  if (notify) for (const line of lines) {
    if (line.startsWith(": trae-queue ")) observeQueue(line, notify);
  }
  const data = lines.filter(line => line.startsWith("data:")).map(line => line.slice(5).trimStart()).join("\n");
  if (!data || data.trim() === "[DONE]") return lines.join("\n") + "\n\n";
  const event: unknown = JSON.parse(data);
  if (!record(event)) throw new Error("Invalid Responses event");
  const type = event.type ?? lines.find(line => line.startsWith("event:"))?.slice(6).trim();
  // The Bridge also sends response.created and response.in_progress while queued.
  if (notify && typeof type === "string") {
    if (/^response\.(?:output_|reasoning|content_part|function_call|completed|incomplete)/u.test(type)) notify("output");
    else if (type === "error" || type === "response.failed") notify("disconnected");
  }
  if (compact) {
    // Don't expose partial summary text or install a checkpoint before successful completion.
    if (type === "response.completed" && record(event.response)) {
      try {
        const item = compact.complete(event.response);
        return "data: " + JSON.stringify({ type: "response.output_item.done", output_index: 0, item })
          + "\n\ndata: " + JSON.stringify(event) + "\n\n";
      } catch (error) {
        if (!(error instanceof CompactionError)) throw error;
        return "data: " + JSON.stringify({ type: "response.failed", response: { status: "failed",
          error: { code: "compaction_failed", message: error.message } } }) + "\n\n";
      }
    }
    if (type !== "response.created" && type !== "error" && type !== "response.failed" && type !== "response.incomplete") return;
  }
  if (type === "response.reasoning_text.delta" || type === "response.reasoning_text.done"
    || (record(event.part) && (event.part.type === "reasoning_text" || event.part.type === "encrypted_content"))) return;
  cleanItem(event.item, live);
  cleanResponse(event.response, live);
  const metadata = lines.filter(line => !line.startsWith("data:"));
  return [...metadata, "data: " + JSON.stringify(event)].join("\n") + "\n\n";
}

export async function* providerEvents(stream: AsyncIterable<Uint8Array>, notify?: ProviderQueueListener,
  live?: BridgeMessages, compact?: ProviderCompaction): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let tail = "";
  let lines: string[] = [];
  let size = 0;
  for await (const chunk of stream) {
    const parts = (tail + decoder.decode(chunk, { stream: true })).split("\n");
    tail = parts.pop()!;
    for (const part of parts) {
      const line = part.endsWith("\r") ? part.slice(0, -1) : part;
      if (line) {
        size += Buffer.byteLength(line) + 1;
        if (size > MAX_EVENT_BYTES) throw new Error("Oversized Responses event");
        lines.push(line);
      } else if (lines.length) {
        const event = cleanEvent(lines, notify, live, compact);
        if (event) yield event;
        lines = [];
        size = 0;
      }
    }
    if (size + tail.length > MAX_EVENT_BYTES) throw new Error("Oversized Responses event");
  }
  tail += decoder.decode();
  if (tail) lines.push(tail);
  if (lines.length) {
    const event = cleanEvent(lines, notify, live, compact);
    if (event) yield event;
  }
}
