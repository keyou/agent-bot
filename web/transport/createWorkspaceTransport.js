import { ConnectionState } from './ConnectionState.js';
import { WorkspaceEndpoint } from './WorkspaceEndpoint.js';
import { HttpTransport } from './HttpTransport.js';
import { RoutedTransport } from './RoutedTransport.js';
import { RtcTransport } from './RtcTransport.js';

/** Composition root. Business clients never select a network implementation. */
export function createWorkspaceTransport({mode = 'local', ...options} = {}) {
  if (!['local','cloud'].includes(mode)) throw new Error('Unknown Workspace endpoint.');
  const endpoint = new WorkspaceEndpoint({...options,remote:mode === 'cloud'});
  const http = new HttpTransport(endpoint,new ConnectionState(mode));
  return endpoint.remote ? new RoutedTransport(http,new RtcTransport(http)) : http;
}
