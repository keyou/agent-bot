const REPORT_INTERVAL_MS = 60_000;

/** Renew only for user activity, including when Workspace data travels over WebRTC. */
export class SessionActivity {
  constructor(renew, { document = globalThis.document, window = globalThis.window } = {}) {
    this.renew = renew; this.document = document; this.window = window;
    this.listeners = new AbortController(); this.lastAttempt = -Infinity;
    const options = { signal: this.listeners.signal, capture: true, passive: true };
    this.onActivity = event => { if (event.isTrusted) this.activity(); };
    for (const name of ['pointerdown', 'keydown', 'wheel']) window.addEventListener(name, this.onActivity, options);
    document.addEventListener('visibilitychange', () => document.hidden ? this.pause() : this.activity(), options);
    window.addEventListener('pageshow', () => this.activity(), options);
    window.addEventListener('pagehide', () => this.pause(), options);
    this.activity();
  }
  activity() {
    if (this.stopped || this.document.hidden) return;
    this.pending = true;
    this.schedule();
  }
  schedule() {
    if (this.stopped || this.timer !== undefined || this.inFlight || !this.pending || this.document.hidden) return;
    this.timer = setTimeout(() => { this.timer = undefined; void this.flush(); }, Math.max(0, this.lastAttempt + REPORT_INTERVAL_MS - Date.now()));
  }
  async flush() {
    if (this.stopped || !this.pending || this.document.hidden) return;
    this.pending = false; this.lastAttempt = Date.now();
    const request = this.inFlight = new AbortController();
    try { await this.renew(request.signal); }
    catch (error) { if (error.status === 401) this.dispose(); }
    finally { this.inFlight = undefined; this.schedule(); }
  }
  pause() {
    clearTimeout(this.timer); this.timer = undefined; this.pending = false; this.inFlight?.abort();
  }
  dispose() { this.stopped = true; this.pause(); this.listeners.abort(); }
}
