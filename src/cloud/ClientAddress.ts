import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { IpAllowList } from '../utils/IpAllowList.js';
import { HttpError } from './HttpSecurity.js';

function normalized(address: string): string {
  return address.startsWith('::ffff:') && isIP(address.slice(7)) === 4 ? address.slice(7) : address;
}

export function clientAddress(request: IncomingMessage, proxies: IpAllowList): string {
  const peer = normalized(request.socket.remoteAddress || '');
  if (!proxies.includes(peer)) return peer;
  // The explicitly trusted reverse proxy overwrites this single-value header using its TCP peer.
  const address = request.headers['x-agentbot-client-ip'];
  if (typeof address !== 'string' || !isIP(address)) throw new HttpError(400, 'Invalid proxy client address.');
  return normalized(address);
}
