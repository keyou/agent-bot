import { WorkspaceProtocol } from '../protocol/WorkspaceProtocol.js';
import { createWorkspaceTransport } from '../transport/createWorkspaceTransport.js';
import { workspaceRecovery } from './WorkspaceRecovery.js';

/** Stable application facade. Transport implementations and protocol state stay below it. */
export class WorkspaceClient {
  constructor(options = {}) { this.configure(options); }
  configure({transport, ...options} = {}) {
    this.session?.close();
    this.transport = transport || createWorkspaceTransport(options);
    this.session = new WorkspaceProtocol(this.transport);
  }
  get connection() { return this.transport.connection; }
  get features() { return this.transport.endpoint.features; }
  get protocol() { return this.session.descriptor; }
  authorize(csrf) { this.transport.endpoint.csrf = csrf; }
  trustResource(origin) { this.transport.endpoint.resourceOrigins.add(origin); }
  acceptsResource(origin) { return this.transport.endpoint.resourceOrigins.has(origin); }
  url(input) { return this.transport.endpoint.url(input); }
  pageUrl(input) { return this.transport.endpoint.pageUrl(input); }
  resource(input) { return this.transport.endpoint.resource(input); }
  fetch(input, options) { return this.session.fetch(input,options); }
  readJson(input, options, onHeaders) { return this.session.readJson(input,options,onHeaders); }
  events(input, options) { return this.session.events(input,options); }
  socket(input, protocols) { return this.session.socket(input,protocols); }
  negotiate(base) { return this.session.negotiate(base); }
  recovery(error, options = {}) { return workspaceRecovery(error,{cloud:this.features.accountAccess,...options}); }
  close() { this.session.close(); }
}
export const workspaceClient = new WorkspaceClient();
