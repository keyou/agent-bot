import { NativeTransport } from './NativeTransport.js';
import { ConnectionState } from './ConnectionState.js';
import { WorkspaceEndpoint } from './WorkspaceEndpoint.js';
import { HttpTransport } from './HttpTransport.js';
import { RoutedTransport } from './RoutedTransport.js';
import { RtcTransport } from './RtcTransport.js';

/** Composition root. Business clients never select a network implementation. */
export function createWorkspaceTransport({mode = 'local', ...options} = {}) {
  if (!['local','cloud'].includes(mode)) throw new Error('Unknown Workspace endpoint.');
  const native = !!options.openPort || globalThis.location?.protocol === 'agentbot-app:';
  const endpoint = new WorkspaceEndpoint({...options,native,remote:mode === 'cloud'});
  const connection = new ConnectionState(mode);
  const http = native ? new NativeTransport(endpoint,connection,options.openPort) : new HttpTransport(endpoint,connection);
  return endpoint.remote ? new RoutedTransport(http,new RtcTransport(http)) : http;
}
