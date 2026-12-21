import { z } from 'zod';
import { HttpError } from './HttpSecurity.js';

export const recoverySettingsSchema = z.object({
  handshakesPerSecond: z.int().min(1).max(1000).default(20),
  handshakeBurst: z.int().min(1).max(1000).default(20),
  maxConcurrentHandshakes: z.int().min(1).max(1000).default(32),
  requestsPerSecond: z.int().min(1).max(10000).default(100),
  requestBurst: z.int().min(1).max(10000).default(100),
}).strict().prefault({});
export type RecoverySettings = z.input<typeof recoverySettingsSchema>;

/** Constant-memory admission: rejected work never joins an unbounded queue. */
export class RecoveryAdmission {
  private tokens: number;
  private updated: number;
  private active = 0;
  constructor(private readonly rate: number, private readonly burst: number, private readonly concurrency = Infinity,
    private readonly now = () => performance.now()) {
    this.tokens = burst; this.updated = now();
  }
  acquire(): () => void {
    const at = this.now();
    this.tokens = Math.min(this.burst, this.tokens + Math.max(0, at - this.updated) * this.rate / 1000); this.updated = at;
    if (this.active >= this.concurrency || this.tokens < 1) {
      throw new HttpError(503, 'Service is recovering. Please retry shortly.', 1000);
    }
    this.tokens--; this.active++;
    let released = false;
    return () => { if (!released) { released = true; this.active--; } };
  }
}
