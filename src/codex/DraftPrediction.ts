import { writeFile } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { AppServerClient } from "./CodexRuntime.js";

// Codex can restore tools from model metadata even with every tool feature off.
// Keep this private catalog in the disposable prediction directory: Codex reads
// it again when starting a turn. It contains no user messages or credentials.
export async function predictionCatalog(cwd: string, model: string) {
  const file = path.join(cwd, "prediction-model.json");
  await writeFile(file, JSON.stringify({ models: [{
    slug:model, display_name:model, visibility:"list", priority:0, supported_in_api:true,
    supported_reasoning_levels:[], support_verbosity:false, input_modalities:["text","image"],
    base_instructions:"Only suggest or complete the user's next message. Never invoke tools.", truncation_policy:{mode:"tokens",limit:10000},
    tool_mode:"direct", shell_type:"disabled", multi_agent_version:"disabled", experimental_supported_tools:[],
  }]}), {flag:"wx",mode:0o600});
  return file;
}

const sideResult = z.object({threadId:z.string(),turnId:z.string(),answer:z.string().optional()});
export type DraftUsageObserver = { turnId?: string; read(raw: unknown): void };

// TraeX still exposes native tools on a read-only turn. BTW samples the thread
// with zero tools and doesn't append its question or answer to the conversation.
export async function sampleTraeDraft(client: AppServerClient, threadId: string, instructions: string, effort: string | undefined,
  prompt: string, images: readonly string[], reader: AbortSignal, closed: AbortSignal, usage?: DraftUsageObserver) {
  closed.throwIfAborted();
  reader.throwIfAborted();
  await client.request("thread/inject_items", {
    threadId, items:[{type:"message", role:"user", content:[
      {type:"input_text", text:prompt}, ...images.map(image_url => ({type:"input_image",image_url})),
    ]}],
  }, 60_000);
  closed.throwIfAborted();
  if (reader.aborted) return;
  const signal = AbortSignal.any([reader,closed]);
  type Result = { id:string; answer?:string };
  let resolve!: (result: Result | undefined) => void;
  const done = new Promise<Result | undefined>(ok => { resolve = ok; });
  const cancel = () => resolve(undefined);
  signal.addEventListener("abort",cancel,{once:true});
  let id: string | undefined;
  const early: Result[] = [];
  const off = client.onNotification((method, value) => {
    if (!["turn/btw/completed","turn/btw/failed","thread/tokenUsage/updated"].includes(method)) return;
    const { data } = sideResult.safeParse(value);
    if (!data || data.threadId !== threadId) return;
    usage?.read(value);
    if (method === "thread/tokenUsage/updated") return;
    const result = { id:data.turnId, answer:method === "turn/btw/completed" ? data.answer : undefined };
    if (!id) early.push(result);
    else if (result.id === id) resolve(result);
  });
  try {
    const accepted = await client.request<{turnId:string}>("turn/btw",{
      threadId, question:instructions, effort,
    }, 60_000);
    id = accepted.turnId;
    if (!id) throw new Error("Invalid prediction request ID");
    if (usage) usage.turnId = id;
    const result = early.find(item => item.id === id) ?? await done;
    closed.throwIfAborted();
    if (!result) {
      // Cancellation is acknowledged directly; no terminal notification follows.
      await client.request("turn/btw/cancel",{threadId,turnId:id},10_000);
      return;
    }
    if (result.answer === undefined) throw new Error("Prediction generation failed");
    return result.answer.trimEnd();
  } finally {
    off();
    signal.removeEventListener("abort",cancel);
  }
}
