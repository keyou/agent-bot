import { TransportError } from './TransportError.js';

/** Select a path without changing protocol semantics or replaying ambiguous writes. */
export class RoutedTransport {
  constructor(fallback, preferred) {
    this.fallback = fallback; this.direct = preferred;
    this.endpoint = fallback.endpoint; this.connection = fallback.connection; this.responses = new WeakMap();
  }
  async request(input, options, consume, {replayable = false} = {}) {
    options.signal?.throwIfAborted();
    const channel = this.direct.channel;
    if (channel?.available) {
      const deadline = new AbortController();
      const signal = options.signal ? AbortSignal.any([options.signal,deadline.signal]) : deadline.signal;
      const timer = replayable ? setTimeout(() => deadline.abort(new TransportError('timeout')),5000) : undefined;
      let response, cancel;
      const cancelled = new Promise((resolve,reject) => { cancel = () => reject(signal.reason); signal.addEventListener('abort',cancel,{once:true}); });
      try {
        return await Promise.race([cancelled,(async () => {
          response = await channel.fetch(this.endpoint.path(input),{...options,signal});
          this.responses.set(response,'webrtc'); return consume(response);
        })()]);
      } catch (error) {
        if (options.signal?.aborted) {
          if (options.signal.reason?.name === 'TimeoutError') this.connection.failure(options.signal.reason,'工作台请求');
          throw options.signal.reason;
        }
        if (!(error instanceof TransportError) || !error.retryable || response && !response.ok) throw error;
        this.connection.failure(error,'直连请求');
        if (error.code !== 'cancelled' && this.direct.channel === channel) channel.close(error);
        if (!replayable) throw error;
        this.connection.update({fallbacks:this.connection.value.fallbacks+1});
      } finally { clearTimeout(timer); signal.removeEventListener('abort',cancel); }
    }
    return this.fallback.request(input,options,consume);
  }
  responsePath(response) { return this.responses.get(response) || this.fallback.responsePath(response); }
  socket(input, protocols) {
    return this.direct.channel?.available ? this.direct.socket(this.endpoint.socketPath(input)) : this.fallback.socket(input,protocols);
  }
  preferred() { return this.direct.channel?.available ? this.direct.channel : this.fallback; }
  subscribePreferred(listener) {
    let previous = this.preferred();
    return this.connection.subscribe(() => {
      const next = this.preferred();
      if (next === previous) return; previous = next; listener();
    });
  }
  start(revalidate) { this.direct.start(revalidate); }
  close(error) { this.direct.close(error); this.fallback.close(error); }
}
