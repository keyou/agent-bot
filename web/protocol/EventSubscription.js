import { EventStreamDecoder } from '../../src/protocol/EventStreamDecoder.js';
import { connectionError } from './ProtocolError.js';
import { reconnectDelay } from '../../src/protocol/RetryPolicy.js';

const emit = (target, event) => {target.dispatchEvent(event); target['on' + event.type]?.(event);};

/** Fetch-based SSE preserves Last-Event-ID when reconnecting across transport paths. */
export class EventSubscription extends EventTarget {
  constructor(url, fetcher) {
    super(); this.url = String(url); this.fetcher = fetcher; this.readyState = 0; this.lastEventId = ''; this.retry = 0; this.failures = 0;
    queueMicrotask(() => {if (!this.abort) void this.connect();});
  }
  async connect() {
    if (this.closed) return;
    clearTimeout(this.timer); this.timer = undefined;
    const abort = this.abort = new AbortController();
    let openedAt;
    const current = () => !this.closed && this.abort === abort && !abort.signal.aborted;
    try {
      const response = await this.fetcher(this.url,{signal:abort.signal,headers:{accept:'text/event-stream',
        ...(this.lastEventId ? {'last-event-id':this.lastEventId} : {})}});
      if (!current()) {await response.body?.cancel().catch(() => {}); return;}
      if (response.status === 204 || [401,403,404].includes(response.status)) {this.failure = connectionError(response.status,response.headers); this.close(); emit(this,new Event('error')); return;}
      if (!response.ok) throw connectionError(response.status,response.headers);
      if (!response.headers.get('content-type')?.startsWith('text/event-stream')) throw new Error('Event stream unavailable.');
      openedAt = Date.now();
      this.failure = undefined; this.readyState = 1; emit(this,new Event('open'));
      const reader = this.reader = response.body.getReader(), decoder = new EventStreamDecoder(this.lastEventId);
      try {
        while (current()) {
          const {done,value} = await reader.read(); if (done || !current()) break;
          for (const event of decoder.push(value)) {
            this.lastEventId = decoder.lastEventId; this.retry = decoder.retry || this.retry;
            emit(this,new MessageEvent(event.type,{data:event.data,lastEventId:event.lastEventId}));
            if (!current()) break;
          }
          this.lastEventId = decoder.lastEventId; this.retry = decoder.retry || this.retry;
        }
      } finally {await reader.cancel().catch(() => {}); reader.releaseLock(); if (this.reader === reader) this.reader = undefined;}
    } catch (error) {
      if (current()) {
        this.failure = error;
        if (error.retryable === false) { this.close(); emit(this,new Event('error')); return; }
      }
    }
    if (current()) {
      if (openedAt !== undefined && Date.now()-openedAt >= 30_000) this.failures = 0;
      this.retryNotBefore = Date.now()+(this.failure?.retryAfterMs || 0);
      this.readyState = 0; emit(this,new Event('error'));
      if (current()) this.timer = setTimeout(() => this.connect(),reconnectDelay(this.failures++,Math.max(this.retry,this.failure?.retryAfterMs || 0)));
    }
  }
  reconnect({manual = false} = {}) {
    if (this.closed) return;
    if (manual && (this.retryNotBefore > Date.now() || this.readyState === 0 && this.abort && this.timer === undefined)) return;
    clearTimeout(this.timer); this.abort?.abort(); void this.reader?.cancel().catch(() => {});
    this.readyState = 0; this.failure = undefined; this.transport = undefined;
    emit(this,new Event('reconnecting')); void this.connect();
  }
  close() {this.closed = true; this.readyState = 2; clearTimeout(this.timer); this.abort?.abort(); void this.reader?.cancel().catch(() => {});}
}
