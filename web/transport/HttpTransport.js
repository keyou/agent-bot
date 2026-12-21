/** Same-origin HTTP and message sockets. No Workspace handshake or event decoding. */
export class HttpTransport {
  constructor(endpoint, connection) {
    this.endpoint = endpoint; this.connection = connection;
    this.path = endpoint.remote ? 'relay' : 'local'; this.responses = new WeakMap();
  }
  fetch(input, options = {}) {
    const headers = this.endpoint.csrf ? new Headers(options.headers) : options.headers;
    if (this.endpoint.csrf && !['GET','HEAD'].includes((options.method || 'GET').toUpperCase())) headers.set('X-AgentBot-CSRF',this.endpoint.csrf);
    return fetch(this.endpoint.url(input), {...options,headers,credentials:'same-origin',redirect:'error'});
  }
  async request(input, options, consume) {
    options.signal?.throwIfAborted();
    try {
      const response = await this.fetch(input,options); this.responses.set(response,this.path);
      return await consume(response);
    } catch (error) {
      if (!options.signal?.aborted) this.connection.failure(error,'工作台请求');
      throw error;
    }
  }
  responsePath(response) { return this.responses.get(response); }
  socket(input, protocols) {
    return new WebSocket(this.endpoint.socketUrl(input),protocols);
  }
  start() {}
  preferred() { return this; }
  subscribePreferred() { return () => {}; }
  close() {}
}
