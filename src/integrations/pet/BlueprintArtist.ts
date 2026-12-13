import { mkdtempSync, rmdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Logger } from "pino";
import { z } from "zod";
import type { AppConfig } from "../../config/schema.js";
import { CodexProcessManager } from "../../codex/CodexProcessManager.js";
import type { AppServerClient } from "../../codex/CodexRuntime.js";
import { maxLength } from "../../pet/Blueprint.js";
import type { Artist } from "../../pet/Atelier.js";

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

export async function drawBlueprint(
  client: AppServerClient,
  cwd: string,
  defaults: { model?: string; modelProvider?: string },
  prompt: string,
  signal: AbortSignal,
  progress: (partial: string) => void,
) {
  signal.throwIfAborted();
  const start = await client.request<{ thread: { id: string; ephemeral?: boolean } }>("thread/start", {
    cwd,
    ephemeral: true,
    model: defaults.model,
    modelProvider: defaults.modelProvider,
    sandbox: "read-only",
    approvalPolicy: "never",
    config: { web_search: "disabled" },
    developerInstructions:
      "Produce only the requested miniature drawing program. Do not invoke any tools or read files.",
  });
  const threadId = start.thread.id;
  if (!threadId || start.thread.ephemeral !== true) throw new Error("Ephemeral thread unavailable");
  signal.throwIfAborted();
  return new Promise<string>((resolve, reject) => {
    let turnId: string | undefined,
      settled = false,
      answer = "",
      partial = "",
      itemId = "";
    const finish = (text?: string) => {
      if (settled) return;
      settled = true;
      signal.removeEventListener("abort", abort);
      remove();
      if (text && text.length <= maxLength) resolve(text);
      else reject(new Error("No completed blueprint"));
    };
    const abort = () => finish();
    signal.addEventListener("abort", abort, { once: true });
    // A fast server can emit even the final item before answering turn/start.
    const pending: Array<[string, z.infer<typeof update>]> = [];
    const accept = (method: string, data: z.infer<typeof update>) => {
      if (settled || (data.turnId ?? data.turn?.id) !== turnId) return;
      if (method === "item/agentMessage/delta" && data.delta) {
        if ((data.itemId ?? "") !== itemId) {
          partial = "";
          itemId = data.itemId ?? "";
        }
        partial += data.delta;
        if (partial.length > maxLength) return finish();
        progress(partial);
      }
      const items = method === "item/completed" ? [data.item] : (data.turn?.items ?? []);
      for (const item of items) {
        const parsed = message.safeParse(item);
        if (parsed.success && parsed.data.phase !== "commentary") answer = parsed.data.text;
      }
      if (method === "turn/completed")
        finish(data.turn?.status === "completed" ? answer || partial : undefined);
    };
    const remove = client.onNotification((method, raw) => {
      if (!["item/agentMessage/delta", "item/completed", "turn/completed"].includes(method)) return;
      const parsed = update.safeParse(raw);
      if (!parsed.success || parsed.data.threadId !== threadId) return;
      if (turnId) accept(method, parsed.data);
      else if (pending.length < 2048) pending.push([method, parsed.data]);
      else finish();
    });
    client
      .request<{ turn: { id: string } }>("turn/start", {
        threadId,
        cwd,
        approvalPolicy: "never",
        sandboxPolicy: { type: "readOnly", networkAccess: false },
        input: [{ type: "text", text: prompt, text_elements: [] }],
      })
      .then(({ turn }) => {
        turnId = turn.id;
        if (!turnId) return finish();
        for (const [method, data] of pending) accept(method, data);
        pending.length = 0;
      })
      .catch(abort);
  });
}

export function blueprintArtist(config: AppConfig, logger: Logger): Artist | undefined {
  const entries = Object.entries(config.agents).filter(([, a]) => a.kind === "app-server");
  const selected = entries.find(([name]) => name === config.defaults.agent) ?? entries[0];
  if (!selected) return;
  const [agentName, agent] = selected;
  return {
    label: [agent.title, agent.defaults.model].filter(Boolean).join(" · "),
    async draw(prompt, signal, progress) {
      const manager = new CodexProcessManager(
        agent.command,
        agent.args,
        agent.env,
        logger.child({ component: "pet-artist" }),
        () => ({ agentName }),
      );
      const cwd = mkdtempSync(path.join(os.tmpdir(), "kaka-atelier-"));
      const offline = new AbortController();
      const cancel = manager.onDisconnect(() => offline.abort());
      const stop = () => manager.close();
      signal.addEventListener("abort", stop, { once: true });
      try {
        signal.throwIfAborted();
        const client = await manager.getClient();
        return await drawBlueprint(
          client,
          cwd,
          agent.defaults,
          prompt,
          AbortSignal.any([signal, offline.signal]),
          progress,
        );
      } catch (error) {
        if (!signal.aborted) logger.warn({ agentName }, "Pet artist could not finish an ephemeral request.");
        throw error;
      } finally {
        signal.removeEventListener("abort", stop);
        cancel();
        await manager.release().catch(stop);
        try {
          rmdirSync(cwd);
        } catch {
          logger.warn("Couldn't clean up the temporary pet studio.");
        }
      }
    },
  };
}
