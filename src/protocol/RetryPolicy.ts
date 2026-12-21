/** Retry-After is a lower bound; jitter is added after it rather than clipping at the same deadline. */
export function retryAfterMs(value: string | null | undefined, now = Date.now()): number {
  if (!value) return 0;
  const seconds = /^\d+(?:\.\d+)?$/u.test(value.trim()) ? Number(value) : NaN;
  const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(delay) ? Math.max(0, Math.min(delay, 86_400_000)) : 0;
}

export function reconnectDelay(attempt: number, serverDelay = 0, random = Math.random): number {
  const window = Math.min(30_000, 4000 * 2 ** Math.min(Math.max(0, attempt), 4));
  const jitter = window * (0.5 + Math.max(0, Math.min(1, random())) * 0.5);
  return Math.ceil(Math.max(0, serverDelay) + jitter);
}
