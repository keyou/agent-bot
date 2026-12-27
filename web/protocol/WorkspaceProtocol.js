import { WORKSPACE_API_VERSION, WORKSPACE_API_HEADER, WORKSPACE_REQUIRED_CAPABILITIES, workspaceDescriptorSchema } from '../../src/protocol/WorkspaceContract.js';
import { WorkspaceConnectionError, connectionError } from './ProtocolError.js';
import { EventSubscription } from './EventSubscription.js';

const now = () => globalThis.performance?.now() ?? Date.now();

/** Workspace semantics over an injected transport. No HTTP/RTC path selection. */
export class WorkspaceProtocol {
  constructor(transport) { this.transport = transport; this.streams = new Set(); }
  async request(input, options, consume) {
    options.signal?.throwIfAborted();
    if (this.closed) return Promise.reject(new DOMException('Workspace client is closed.','AbortError'));
    if (this.error && !options.handshake) return Promise.reject(this.error);
    if (this.descriptor && !options.handshake) {
      const headers = new Headers(options.headers); headers.set(WORKSPACE_API_HEADER,String(WORKSPACE_API_VERSION));
      options = {...options,headers};
    }
    return this.transport.request(input,options,response => {
      if (response.status === 426) throw this.incompatible('工作台协议已变更，请刷新页面；若仍无法连接，请更新 AgentBot。');
      return consume(response);
    },{replayable:['GET','HEAD'].includes((options.method || 'GET').toUpperCase())});
  }
  fetch(input, options = {}) { return this.request(input,options,response => response); }
  async readJson(input, options = {}, onHeaders) {
    // Time the complete read, including any transport fallback. Never time open event streams.
    const started = now();
    const result = await this.request(input,options,async response => {
      onHeaders?.();
      const data = await response.json().catch(error => { if (!response.ok) throw connectionError(response.status,response.headers); throw error; });
      return {response,data};
    });
    if (result.response.ok && !options.signal?.aborted && !this.closed) {
      const serverMs = result.data?.serverMs;
      const elapsed = now() - started;
      // Content-Length is the encoded body size; don't re-encode JSON just for the tooltip.
      const bytes = Number(result.response.headers?.get?.('content-length'));
      this.transport.connection.update({lastRequest:{
        ms:Math.max(0,Math.round(elapsed)), at:Date.now(),
        bytesPerSecond:Number.isSafeInteger(bytes) && bytes > 0 && elapsed > 0 ? bytes * 1000 / elapsed : undefined,
        serverMs:Number.isFinite(serverMs) ? serverMs : undefined,
      }});
    }
    return result;
  }
  negotiate(base = '/workspace') {
    return this.negotiating ??= this.readDescriptor(base).finally(() => {this.negotiating = undefined;});
  }
  async readDescriptor(base) {
    let data;
    try {
      const descriptor = await this.readJson(base+'/protocol',{handshake:true,cache:'no-store',signal:AbortSignal.timeout(10_000)});
      if (!descriptor.response.ok) throw connectionError(descriptor.response.status,descriptor.response.headers,descriptor.data?.code);
      data = descriptor.data;
    } catch (error) {
      if (error instanceof SyntaxError) throw this.incompatible('设备返回了无效的工作台协议，请更新 AgentBot。');
      throw error;
    }
    const parsed = workspaceDescriptorSchema.safeParse(data);
    if (!parsed.success) throw this.incompatible('设备返回了无效的工作台协议，请更新 AgentBot。');
    const descriptor = parsed.data;
    if (descriptor.version !== WORKSPACE_API_VERSION) throw this.incompatible('工作台协议不兼容（页面 v'+WORKSPACE_API_VERSION+'，设备 v'+descriptor.version+'）。请刷新页面或更新 AgentBot。');
    const missing = WORKSPACE_REQUIRED_CAPABILITIES.filter(capability => !descriptor.capabilities.includes(capability));
    if (missing.length) throw this.incompatible('设备缺少工作台必需能力：'+missing.join('、')+'。请更新 AgentBot。');
    if (this.closed) throw new DOMException('Workspace client is closed.','AbortError');
    this.descriptor = descriptor; this.error = undefined;
    this.transport.endpoint.accept(descriptor);
    this.transport.connection.update({compatibility:{state:'compatible',version:descriptor.version,hostVersion:descriptor.host?.version}});
    this.transport.start(() => this.negotiate(base));
    return descriptor;
  }
  incompatible(message) {
    const error = this.error = new WorkspaceConnectionError(message,{code:'incompatible'});
    this.transport.close(error);
    this.transport.connection.update({compatibility:{state:'incompatible',message}});
    return error;
  }
  events(input, {status = false} = {}) {
    const base = status ? this.transport.endpoint.path(input).split('?')[0].replace(/\/events$/u,'') : '/workspace';
    let stream;
    const fetcher = async (url,options) => {
      // Signed file/Turn viewers can run without the task Workspace service.
      if (status || this.descriptor) await this.negotiate(base);
      options.signal.throwIfAborted();
      if (status) {
        const {response,data} = await this.readJson(base+'/session',{signal:options.signal});
        if (!response.ok) throw connectionError(response.status,response.headers);
        stream.session = data;
      }
      const response = await this.fetch(url,options);
      if (!options.signal.aborted) stream.transport = this.transport.responsePath(response);
      return response;
    };
    stream = new EventSubscription(input,fetcher);
    let route = this.transport.preferred();
    const unsubscribe = this.transport.subscribePreferred(() => {
      const next = this.transport.preferred();
      if (route === next) return; route = next; stream.reconnect();
    });
    this.streams.add(stream);
    const close = stream.close.bind(stream);
    stream.close = () => { unsubscribe(); this.streams.delete(stream); close(); };
    if (status) {
      this.eventStream = stream;
      const update = state => { if (this.eventStream === stream) this.transport.connection.update({events:{state,path:stream.transport}}); };
      update('connecting');
      stream.addEventListener('open',() => update('online'));
      stream.addEventListener('reconnecting',() => update('switching'));
      stream.addEventListener('error',() => {
        update(stream.readyState === 2 ? 'closed' : 'reconnecting');
        if (this.eventStream === stream && stream.failure) this.transport.connection.failure(stream.failure,'实时更新');
      });
      const dispose = stream.close.bind(stream);
      stream.close = () => { dispose(); update('closed'); };
    }
    return stream;
  }
  socket(input, protocols) {
    if (this.error) throw this.error;
    if (this.closed) throw new DOMException('Workspace client is closed.','AbortError');
    return this.transport.socket(input,protocols);
  }
  close() { this.closed = true; for (const stream of this.streams) stream.close(); this.transport.close(); }
}
