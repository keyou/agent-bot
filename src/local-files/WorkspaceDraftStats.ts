import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { DraftMeasurement } from "../state/StateStore.js";

export type RecordDraft = (measurement: DraftMeasurement) => void;
export type DraftResult = { text: string; receipt?: string };

const count = z.number().int().nonnegative();
const usageEvent = z.object({
  turnId: z.string().optional(),
  tokenUsage: z.object({ last: z.object({
    cachedInputTokens: count, inputTokens: count.optional(), outputTokens: count.optional(), totalTokens: count.optional(),
  }) }),
});

export class DraftUsage {
  turnId?: string;
  private readonly last = new Map<string | undefined, number>();

  // A warm thread's total includes previous drafts. Updates for the same turn are snapshots, not deltas.
  read = (raw: unknown) => {
    const event = usageEvent.safeParse(raw).data;
    if (!event) return;
    const {inputTokens, outputTokens, cachedInputTokens, totalTokens} = event.tokenUsage.last;
    const total = inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : totalTokens;
    if (total !== undefined && total >= cachedInputTokens) this.last.set(event.turnId, total - cachedInputTokens);
  };

  tokens() {
    return this.last.get(this.turnId) ?? this.last.get(undefined);
  }
}

export async function measureDraft(signal: AbortSignal, record: RecordDraft | undefined,
  generate: (usage: DraftUsage) => Promise<string | null | undefined>) {
  if (signal.aborted) return;
  const usage = new DraftUsage();
  const start = performance.now();
  let elapsedMs: number | undefined, receipt: string | undefined;
  try {
    const text = await generate(usage);
    if (signal.aborted || text === undefined) return;
    elapsedMs = Math.round(performance.now() - start);
    if (!text) return null;
    if (record) receipt = randomUUID();
    return {text, receipt};
  } finally {
    record?.({elapsedMs, receipt, tokens:usage.tokens()});
  }
}
