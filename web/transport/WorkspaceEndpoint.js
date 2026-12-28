
/** Address and credential scope belong to an endpoint, independently of the wire protocol. */
export class WorkspaceEndpoint {
  constructor({prefix = '', csrf = '', remote = false, device} = {}) {
    this.device = device;
    this.prefix = prefix; this.csrf = csrf; this.remote = remote;
    this.resourceOrigins = new Set(); this.hostBasePath = '';
    this.features = Object.freeze({accountAccess:remote, hostAssets:!remote});
  }
  url(input) {
    const value = new URL(String(input), window.location.href);
    if (value.origin !== window.location.origin) {
      if (!this.resourceOrigins.has(value.origin)) throw new Error('Workspace resource has an untrusted origin.');
      value.protocol = window.location.protocol; value.host = window.location.host; value.port = window.location.port;
    }
    if (this.prefix && this.hostBasePath && value.pathname.startsWith(this.hostBasePath + '/')) value.pathname = value.pathname.slice(this.hostBasePath.length);
    if (this.prefix && !value.pathname.startsWith(this.prefix + '/')) value.pathname = this.prefix + value.pathname;
    return value;
  }
  path(input) { const url = this.url(input); return url.pathname.slice(this.prefix.length) + url.search; }
  socketUrl(input) {
    const value = new URL(String(input),window.location.href);
    value.protocol = value.protocol === 'wss:' ? 'https:' : value.protocol === 'ws:' ? 'http:' : value.protocol;
    const target = this.url(value); target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:'; return target;
  }
  socketPath(input) { const url = this.socketUrl(input); return url.pathname.slice(this.prefix.length)+url.search; }
  accept(descriptor) { this.hostBasePath = descriptor.basePath; this.resourceOrigins.add(descriptor.resourceOrigin); }
  pageUrl(input) {
    const target = new URL(String(input), window.location.href);
    const remote = /^\/api\/devices\/([a-f0-9-]{36})\/profiles\/([^/]+)$/u.exec(this.prefix);
    if (this.remote && remote && target.origin === window.location.origin
      && [this.prefix+'/workspace','/workspace'].includes(target.pathname) && !target.searchParams.has('api')) {
      if (target.pathname !== '/workspace' || !target.searchParams.has('device') && !target.searchParams.has('profile')) {
        target.searchParams.set('device',this.device?.deviceNumber ?? remote[1]);
        target.searchParams.set('profile',this.device?.profileNumber ?? decodeURIComponent(remote[2]));
      }
      target.pathname = '/workspace';
    }
    return target;
  }
  resource(input) {
    const value = String(input);
    if (/^(?:data|blob):/u.test(value)) return value;
    const target = new URL(value, window.location.href);
    if (this.remote && /^https?:\/\//u.test(value) && target.origin === window.location.origin) return this.pageUrl(target).href;
    return this.pageUrl(this.url(value)).href;
  }
}
