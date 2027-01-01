import { platform } from '../platform/PlatformServices.js';
import { WorkspaceProtocol } from '../protocol/WorkspaceProtocol.js';
import { createWorkspaceTransport } from '../transport/createWorkspaceTransport.js';
import { workspaceRecovery } from './WorkspaceRecovery.js';
import { WORKSPACE_OPTIONAL_CAPABILITIES } from '../../src/protocol/WorkspaceContract.js';

/** Stable application facade. Transport implementations and protocol state stay below it. */
export class WorkspaceClient {
  constructor(options = {}) { this.configure(options); }
  configure({transport, ...options} = {}) {
    this.session?.close();
    this.transport = transport || createWorkspaceTransport({openPort:platform.openPort,...options});
    this.session = new WorkspaceProtocol(this.transport);
  }
  get connection() { return this.transport.connection; }
  get features() { return this.transport.endpoint.features; }
  get device() { return this.transport.endpoint.device; }
  get protocol() { return this.session.descriptor; }
  authorize(csrf, capabilities) {
    this.transport.endpoint.csrf = csrf;
    this.setServerCapabilities(capabilities);
  }
  setServerCapabilities(capabilities) {
    const supported = WORKSPACE_OPTIONAL_CAPABILITIES.filter(id => Array.isArray(capabilities) && capabilities.includes(id));
    this.connection.update({serverCapabilities:supported});
  }
  capabilityIssue(id) {
    const device = this.protocol?.capabilities.includes(id);
    const server = this.features.accountAccess ? this.connection.value.serverCapabilities?.includes(id) : true;
    if (!server && !device) return '请升级云端服务和设备上的 AgentBot';
    if (!server) return '请升级云端服务';
    if (!device) return '请升级设备上的 AgentBot';
    return '';
  }
  watchCapability(id, notify) {
    let previous = this.capabilityIssue(id);
    return this.connection.subscribe(() => {
      const issue = this.capabilityIssue(id);
      if (issue === previous) return;
      previous = issue;
      notify(issue);
    });
  }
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
