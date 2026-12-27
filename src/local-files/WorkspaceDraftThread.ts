import { z } from "zod";
import type { CodexRuntime } from "../codex/CodexRuntime.js";
import type { AgentBotModel } from "../runtime/AgentBotAgent.js";
import type { DraftUsage } from "./WorkspaceDraftStats.js";

export type Thread = Awaited<ReturnType<CodexRuntime["openReadOnlyThread"]>>;

// Each feature has its own pool. Unsent drafts never enter a suggestion thread.
export const DRAFT_THREAD_LIMIT = 32;
export const DRAFT_THREAD_CONTEXT_LIMIT = 64_000;

export async function sampleNative(model: AgentBotModel, instructions: string, text: string, images: string[],
  signal: AbortSignal, usage: DraftUsage) {
  const result = await model.generate({instructions,text,images},signal);
  if (result.usage) usage.read({tokenUsage:{last:result.usage}});
  return result.text.trimEnd();
}

const eventSchema = z.object({
  turnId:z.string().optional(),
  item:z.object({type:z.string(),text:z.string().optional(),phase:z.string().nullish()}).optional(),
  turn:z.object({id:z.string().optional(),status:z.string(),items:z.array(z.object({
    type:z.string(),text:z.string().optional(),phase:z.string().nullish(),
  })).optional()}).optional(),
});

export class UnexpectedDraftTool extends Error {
  constructor() { super("Unexpected prediction tool"); }
}

// Wait for the interrupted turn's terminal event before starting another one on the same thread.
export async function completeDraft(thread: Thread, prompt: string, images: string[], signal: AbortSignal, usage: DraftUsage) {
  thread.signal.throwIfAborted();
  signal.throwIfAborted();
  if (thread.sample) return thread.sample(prompt,images,signal,usage);
  if (!("start" in thread)) throw new Error("Prediction thread has no turn API");
  let id: string | undefined, answer = "";
  let interruptTimer: NodeJS.Timeout | undefined;
  let resolve!: (completed:boolean) => void, reject!: (err:unknown) => void;
  const done = new Promise<boolean>((ok,fail) => { resolve = ok; reject = fail; });
  const interrupt = () => {
    if (interruptTimer) return;
    interruptTimer = setTimeout(() => reject(new Error("Prediction interrupt timed out")), 1500);
    if (id) void thread.interrupt(id).catch(reject);
  };
  const closed = () => reject(new Error("Prediction thread closed"));
  // Notifications can race the start response, including late events from a previous turn.
  type Event = z.infer<typeof eventSchema>;
  const early: [string, Event][] = [];
  const processEvent = (method: string, {item,turn,turnId}: Event) => {
    const eventId = turnId ?? turn?.id;
    if (eventId && id !== eventId) return;
    for (const row of item ? [item] : turn?.items ?? []) {
      if (!["userMessage","agentMessage","reasoning"].includes(row.type)) {
        reject(new UnexpectedDraftTool());
        return interrupt();
      }
      if (row.type === "agentMessage" && row.phase !== "commentary" && row.text) answer = row.text;
    }
    if (method === "turn/completed") {
      if (turn?.status === "failed") reject(new Error("Prediction generation failed"));
      else resolve(turn?.status === "completed");
    }
  };
  const off = thread.onNotification((method, raw) => {
    if (method === "thread/tokenUsage/updated") return usage.read(raw);
    if (!["item/started","item/completed","turn/completed"].includes(method)) return;
    const event = eventSchema.safeParse(raw);
    if (!event.success) return;
    if (id) processEvent(method,event.data);
    else early.push([method,event.data]);
  });
  signal.addEventListener("abort", interrupt, {once:true});
  thread.signal.addEventListener("abort", closed, {once:true});
  try {
    const started = thread.start(prompt, images).then(turn => {
      usage.turnId = id = turn;
      if (signal.aborted) void thread.interrupt(id).catch(reject);
      for (const [method, event] of early) processEvent(method,event);
    });
    const [ok] = await Promise.all([done, started]);
    if (ok && !signal.aborted) return answer.trimEnd();
  } finally {
    off();
    clearTimeout(interruptTimer);
    signal.removeEventListener("abort", interrupt);
    thread.signal.removeEventListener("abort", closed);
  }
}
