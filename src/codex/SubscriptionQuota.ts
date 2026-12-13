import { z } from "zod";
import type { SubscriptionQuota } from "../runtime/types.js";
import type { AppServerClient } from "./CodexRuntime.js";

const label = z.string().trim().min(1).max(100).nullish().catch(undefined);
const windowSchema = z.object({
  usedPercent: z.number().finite().nonnegative(),
  windowDurationMins: z.number().int().positive().nullish().catch(undefined),
  resetsAt: z.number().int().positive().max(8_640_000_000_000).nullish().catch(undefined),
}).nullish().catch(undefined);
const bucketSchema = z.object({
  limitId: label, limitName: label, planType: label,
  primary: windowSchema, secondary: windowSchema,
  credits: z.object({
    unlimited: z.boolean(),
    balance: z.string().max(40).regex(/^-?\d+(?:\.\d+)?$/u).nullish().catch(undefined),
  }).nullish().catch(undefined),
}).nullish().catch(undefined);
const responseSchema = z.object({
  rateLimits: bucketSchema,
  rateLimitsByLimitId: z.record(z.string(), bucketSchema).nullish().catch(undefined),
});

export function subscriptionQuota(response: unknown): SubscriptionQuota | undefined {
  const parsed = responseSchema.safeParse(response);
  if (!parsed.success) return;
  const { rateLimits, rateLimitsByLimitId } = parsed.data;
  const result: SubscriptionQuota = { buckets: [] };
  const seen = new Set<string>();
  const add = (bucket: typeof rateLimits, key?: string) => {
    if (!bucket) return;
    if (bucket.planType && bucket.planType !== "unknown") result.plan ??= bucket.planType;
    const id = bucket.limitId ?? key;
    if (id && seen.has(id)) return;
    const windows = [bucket.primary, bucket.secondary].flatMap(window => window ? [{
      remaining: Math.max(0, 100 - window.usedPercent),
      minutes: window.windowDurationMins ?? undefined,
      resetsAt: window.resetsAt ? window.resetsAt * 1000 : undefined,
    }] : []);
    const credits = bucket.credits?.unlimited ? "unlimited" : bucket.credits?.balance ?? undefined;
    if (!windows.length && !credits) return;
    if (id) seen.add(id);
    result.buckets.push({ name: bucket.limitName ?? id, windows, credits });
  };
  // The legacy snapshot mirrors the main entry of the multi-limit response.
  add(rateLimits, "codex");
  for (const [key, bucket] of Object.entries(rateLimitsByLimitId ?? {})) add(bucket, key);
  return result.buckets.length ? result : undefined;
}

export class AppServerQuota {
  private current?: { key: string; expires: number; read: Promise<SubscriptionQuota | undefined> };

  clear(): void { this.current = undefined; }

  read(client: AppServerClient, threadId?: string, provider?: string): Promise<SubscriptionQuota | undefined> {
    const key = JSON.stringify([threadId, provider]);
    if (this.current?.key === key && Date.now() < this.current.expires) return this.current.read;
    const read = this.query(client, threadId, provider).catch(() => undefined);
    this.current = { key, expires: Date.now() + 30_000, read };
    return read;
  }

  private async query(client: AppServerClient, threadId?: string, provider?: string) {
    // A draft or unloaded thread may use a different provider from the server's default.
    if (!threadId && provider) {
      const { config } = await client.request<{ config: { model_provider?: string } }>("config/read", {}, 4_000);
      if ((config.model_provider || "openai") !== provider) return;
    }
    return subscriptionQuota(await client.request("account/rateLimits/read", {
      ...(threadId ? { threadId } : {}), excludeResetCreditDetails: true,
    }, 6_000));
  }
}
