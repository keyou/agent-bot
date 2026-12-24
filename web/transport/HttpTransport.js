// Fetch does not expose upload progress. Keep file POSTs on the same endpoint
// with the same headers and cancellation signal as other Workspace requests.
function upload(url, {method,headers,body,signal,onUploadProgress}) {
  const xhr = new XMLHttpRequest();
  const abort = () => xhr.abort();
  return new Promise((resolve,reject) => {
    signal?.throwIfAborted();
    xhr.open(method,url.href);
    for (const [key,value] of new Headers(headers)) xhr.setRequestHeader(key,value);
    xhr.responseType = 'arraybuffer';
    xhr.upload.onprogress = event => onUploadProgress(event.loaded);
    xhr.onabort = () => reject(signal?.reason ?? new DOMException('Upload cancelled','AbortError'));
    xhr.onerror = () => reject(new TypeError('Failed to fetch'));
    xhr.onload = () => {
      try {
        if (xhr.responseURL !== url.href) throw new TypeError('Unexpected upload redirect');
        const headers = new Headers();
        for (const line of xhr.getAllResponseHeaders().split(/\r?\n/u)) {
          const colon = line.indexOf(':');
          if (colon > 0) headers.append(line.slice(0,colon),line.slice(colon+1).trim());
        }
        resolve(new Response(xhr.response?.byteLength ? xhr.response : null,{status:xhr.status,headers}));
      } catch (error) { reject(error); }
    };
    signal?.addEventListener('abort',abort,{once:true});
    xhr.send(body);
  }).finally(() => signal?.removeEventListener('abort',abort));
}

/** Same-origin HTTP and message sockets. No Workspace handshake or event decoding. */
export class HttpTransport {
  constructor(endpoint, connection) {
    this.endpoint = endpoint; this.connection = connection;
    this.path = endpoint.remote ? 'relay' : 'local'; this.responses = new WeakMap();
  }
  fetch(input, options = {}) {
    const headers = this.endpoint.csrf ? new Headers(options.headers) : options.headers;
    if (this.endpoint.csrf && !['GET','HEAD'].includes((options.method || 'GET').toUpperCase())) headers.set('X-AgentBot-CSRF',this.endpoint.csrf);
    const url = this.endpoint.url(input);
    if (options.onUploadProgress && options.method === 'POST' && typeof XMLHttpRequest !== 'undefined')
      return upload(url,{...options,headers});
    return fetch(url, {...options,headers,credentials:'same-origin',redirect:'error'});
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
