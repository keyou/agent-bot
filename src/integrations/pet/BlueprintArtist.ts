import { mkdtempSync, rmdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import type { AppConfig } from "../../config/schema.js";
import { CodexRuntime } from "../../codex/CodexRuntime.js";
import { maxLength } from "../../pet/Blueprint.js";
import { ArtistFailure, SessionUnavailable, type Artist, type DrawingSession } from "../../pet/Atelier.js";
import type { AgentRuntimeRegistry } from "../../runtime/AgentRuntimeRegistry.js";

const message = z.object({
  type: z.literal("agentMessage"),
  text: z.string(),
  phase: z.string().nullish(),
});
const update = z.object({
  threadId: z.string(),
  turnId: z.string().optional(),
  delta: z.string().optional(),
  itemId: z.string().optional(),
  item: z.unknown().optional(),
  turn: z
    .object({ id: z.string(), status: z.string().optional(), items: z.array(z.unknown()).optional() })
    .optional(),
});

async function drawTurn(
  thread: Awaited<ReturnType<CodexRuntime["openReadOnlyThread"]>>,
  prompt: string,
  signal: AbortSignal,
  progress: (partial: string) => void,
) {
  const offline = thread.signal;
  if (offline.aborted) throw new SessionUnavailable();
  signal.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    let stopping: ArtistFailure | undefined;
    let stopTimer: NodeJS.Timeout | undefined;
    let turnId: string | undefined,
      settled = false,
      answer = "",
      partial = "",
      itemId = "";
    const finish = (text?: string, failure?: ArtistFailure) => {
      if (settled) return;
      settled = true;
      clearTimeout(stopTimer);
      offline.removeEventListener("abort", disconnected);
      signal.removeEventListener("abort", abort);
      remove();
      if (text && text.length > maxLength) reject(new ArtistFailure("图纸过长，请精简到 10000 字符以内"));
      else if (text) resolve(text);
      else reject(failure ?? new ArtistFailure("未收到完整图纸"));
    };
    const disconnected = () => finish(undefined, new SessionUnavailable());
    // An interrupt acknowledgement alone doesn't mean the thread is ready for another turn.
    const interrupt = (reason: ArtistFailure) => {
      if (settled || stopping || !turnId) return;
      stopping = reason;
      stopTimer = setTimeout(disconnected, 10_000);
      stopTimer.unref();
      void thread.interrupt(turnId).catch(disconnected);
    };
    const abort = () => interrupt(new ArtistFailure("临时任务执行失败"));
    offline.addEventListener("abort", disconnected, { once: true });
    signal.addEventListener("abort", abort, { once: true });
    // A fast server can emit even the final item before answering turn/start.
    const pending: Array<[string, z.infer<typeof update>]> = [];
    const accept = (method: string, data: z.infer<typeof update>) => {
      if (settled || (data.turnId ?? data.turn?.id) !== turnId) return;
      if (stopping) {
        if (method === "turn/completed") finish(undefined, stopping);
        return;
      }
      if (method === "item/agentMessage/delta" && data.delta) {
        if ((data.itemId ?? "") !== itemId) {
          partial = "";
          itemId = data.itemId ?? "";
        }
        partial += data.delta;
        if (partial.length > maxLength) return interrupt(new ArtistFailure("图纸过长，请精简到 10000 字符以内"));
        progress(partial);
      }
      const items = method === "item/completed" ? [data.item] : (data.turn?.items ?? []);
      for (const item of items) {
        const parsed = message.safeParse(item);
        if (parsed.success && parsed.data.phase !== "commentary") answer = parsed.data.text;
      }
      if (method === "turn/completed") {
        if (data.turn?.status === "completed") finish(answer || partial);
        else finish(undefined, new ArtistFailure("临时任务执行失败"));
      }
    };
    const remove = thread.onNotification((method, raw) => {
      if (!["item/agentMessage/delta", "item/completed", "turn/completed"].includes(method)) return;
      const parsed = update.safeParse(raw);
      if (!parsed.success) return;
      if (turnId) accept(method, parsed.data);
      else if (pending.length < 2048) pending.push([method, parsed.data]);
      else disconnected();
    });
    thread.start(prompt)
      .then(id => {
        turnId = id;
        if (!turnId) return disconnected();
        for (const [method, data] of pending) accept(method, data);
        pending.length = 0;
        if (signal.aborted) abort();
      })
      .catch(disconnected);
  });
}

export function blueprintArtists(
  config: AppConfig,
  logger: Logger,
  runtimes: AgentRuntimeRegistry,
): Artist[] {
  const entries = Object.entries(config.agents).filter(([, a]) => a.kind === "app-server");
  entries.sort(([a], [b]) => Number(b === config.defaults.agent) - Number(a === config.defaults.agent));
  return entries.map(([agentName, agent]): Artist => ({
    id: agentName,
    label: agent.title,
    defaultModel: agent.defaults.model,
    models: () => runtimes.forAgent(agentName).listModels(agent.defaults.modelProvider, agent.defaults.model),
    open(model): DrawingSession {
      const runtime = runtimes.forAgent(agentName);
      if (!(runtime instanceof CodexRuntime)) throw new SessionUnavailable();
      const cwd = mkdtempSync(path.join(os.tmpdir(), "kaka-atelier-"));
      const thread = runtime.openReadOnlyThread({
        cwd,
        modelProvider: agent.defaults.modelProvider,
        model: model ?? agent.defaults.model,
        developerInstructions:
          "Produce only the requested miniature drawing program. Do not invoke any tools or read files.",
      }).catch(() => {
        logger.warn({ agentName }, "Pet artist could not open an ephemeral thread.");
        return undefined;
      });
      let current: Promise<string> | undefined;
      return {
        draw(prompt, signal, progress) {
          current = thread.then(studio => {
            if (!studio) throw new SessionUnavailable();
            return drawTurn(studio, prompt, signal, progress);
          });
          return current;
        },
        async waitForIdle() {
          try {
            await current;
          } catch (error) {
            if (error instanceof SessionUnavailable) throw error;
          }
        },
        async close() {
          // Cancellation and the last timeout can finish the local race before the remote turn.
          await current?.catch(() => undefined);
          await (await thread)?.close();
          try {
            rmdirSync(cwd);
          } catch {
            logger.warn("Couldn't clean up the temporary pet studio.");
          }
        },
      };
    },
  }));
}
