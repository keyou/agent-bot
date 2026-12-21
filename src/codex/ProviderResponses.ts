import { Buffer } from "node:buffer";

const MAX_EVENT_BYTES = 32 * 1024 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Only transform the wire copy. The original rollout still belongs to Codex.
export function providerRequest(bytes: Buffer, conversationId: string): string {
  const body: unknown = JSON.parse(bytes.toString("utf8"));
  if (!record(body) || typeof body.model !== "string" || !Array.isArray(body.input)) {
    throw new Error("Invalid Responses input");
  }
  body.input = body.input.filter(item => {
    if (!record(item)) return true;
    if (item.type === "reasoning") return false;
    delete item.internal_chat_message_metadata_passthrough;
    return true;
  });
  delete body.previous_response_id;
  delete body.conversation;
  delete body.client_metadata;
  delete body.safety_identifier;
  if (body.prompt_cache_key) body.prompt_cache_key = conversationId;
  if (Array.isArray(body.include)) body.include = body.include.filter(field => field !== "reasoning.encrypted_content");
  return JSON.stringify(body);
}

// Returning to OpenAI is direct, so clean provider-specific state before Codex
// can persist it. Preserve summaries and item indices for downstream events.
function cleanItem(item: unknown): void {
  if (!record(item)) return;
  delete item.internal_chat_message_metadata_passthrough;
  if (item.type !== "reasoning") return;
  delete item.content;
  delete item.encrypted_content;
  item.summary ??= [];
}

function cleanResponse(value: unknown): void {
  if (record(value) && Array.isArray(value.output)) value.output.forEach(cleanItem);
}

export function providerJson(bytes: Buffer): string {
  const response: unknown = JSON.parse(bytes.toString("utf8"));
  cleanResponse(response);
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

function cleanEvent(lines: string[], notify?: ProviderQueueListener): string | undefined {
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
  if (type === "response.reasoning_text.delta" || type === "response.reasoning_text.done"
    || (record(event.part) && event.part.type === "reasoning_text")) return;
  cleanItem(event.item);
  cleanResponse(event.response);
  const metadata = lines.filter(line => !line.startsWith("data:"));
  return [...metadata, "data: " + JSON.stringify(event)].join("\n") + "\n\n";
}

export async function* providerEvents(stream: AsyncIterable<Uint8Array>, notify?: ProviderQueueListener): AsyncGenerator<string> {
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
        const event = cleanEvent(lines, notify);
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
    const event = cleanEvent(lines, notify);
    if (event) yield event;
  }
}
