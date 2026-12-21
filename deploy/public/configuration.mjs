import { isIP } from 'node:net';
import { z } from 'zod';

export const GATEWAY_IMAGE = 'caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0';
export const TURN_IMAGE = 'coturn/coturn@sha256:ccdbc51e6f072130b0fc9eebda21f8d026d0a25581746c52557e887818011a3f';
export const ADMIN_SOCKET_DIRECTORY = '/var/lib/agentbot-access';
export const ADMIN_SOCKET_LISTENER = 'unix//run/agentbot-admin/admin.sock|0660';
const port = z.int().min(1024).max(65535);
const ipv4 = z.string().refine(value => isIP(value) === 4, 'Expected an IPv4 address');
const secretFile = z.string().regex(/^secrets\/[a-z0-9][a-z0-9._-]*$/);
const memory = z.int().min(64).max(65536);
export const settingsSchema = z.object({
  version: z.literal(1).default(1),
  project: z.string().regex(/^[a-z][a-z0-9-]{2,40}$/).default('agentbot-public'),
  origin: z.string().url(), additionalOrigins: z.array(z.string().url()).default([]),
  bindAddress: z.string().refine(value => isIP(value) !== 0, 'Expected a bind IP address').default('0.0.0.0'),
  tls: z.object({ mode: z.enum(['acme', 'provided', 'internal']).default('acme'),
    email: z.email().optional(), staging: z.boolean().default(false),
  }).strict().prefault({}),
  admin: z.object({ port: port.default(9444), origin: z.string().url().optional(),
    tunnelBindAddress: z.string().refine(value => isIP(value) !== 0, 'Expected a bind IP address').default('127.0.0.1'),
    email: z.email(), allowServiceRestart: z.boolean().default(true),
    sshUsers: z.array(z.string().regex(/^[a-z_][a-z0-9_-]{0,31}$/)).max(16).refine(users => new Set(users).size === users.length, 'Duplicate SSH users').default([]),
  }).strict(),
  accounts: z.object({ enabled: z.boolean().default(true), registration: z.enum(['open', 'closed']).default('open'),
    invitations: z.boolean().default(true) }).strict().prefault({}),
  oidc: z.object({ issuer: z.string().url(), clientId: z.string().min(1).max(512), clientSecretFile: secretFile.optional() }).strict().optional(),
  webrtc: z.object({ enabled: z.boolean().default(true), policy: z.enum(['all', 'relay']).default('all'),
    stunUrls: z.array(z.string().max(1024).regex(/^stuns?:[^\s]+$/)).max(8).default([]),
    turn: z.object({ mode: z.enum(['disabled', 'embedded', 'external']).default('disabled'),
      publicAddress: ipv4.optional(), relayAddress: ipv4.optional(), port: port.default(3478),
      minPort: port.default(49160), maxPort: port.default(49179),
      urls: z.array(z.string().max(1024).regex(/^turns?:[^\s]+$/)).min(1).max(8).optional(),
      secretFile: secretFile.optional(), ttlSeconds: z.int().min(60).max(3600).default(600),
      userQuota: z.int().min(1).max(1000).default(4), totalQuota: z.int().min(1).max(10000).default(100),
      maxBytesPerSecond: z.int().min(65536).max(1073741824).default(8388608),
    }).strict().prefault({}),
  }).strict().prefault({}),
  resources: z.object({ cloudMiB: memory.min(192).default(256), adminMiB: memory.min(160).default(192),
    gatewayMiB: memory.default(128), turnMiB: memory.default(64), pids: z.int().min(64).max(4096).default(128),
  }).strict().prefault({}),
  recovery: z.object({ handshakesPerSecond: z.int().min(1).max(1000).default(20), handshakeBurst: z.int().min(1).max(1000).default(20),
    maxConcurrentHandshakes: z.int().min(1).max(1000).default(32), requestsPerSecond: z.int().min(1).max(10000).default(100),
    requestBurst: z.int().min(1).max(10000).default(100) }).strict().prefault({}),
  logs: z.object({ maxSizeMiB: z.int().min(1).max(1024).default(10), maxFiles: z.int().min(1).max(100).default(3) }).strict().prefault({}),
}).strict();

const hostname = url => url.hostname.replace(/^\[|\]$/g, '');
function httpsOrigin(value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.origin !== value || url.username || url.password || url.hostname === 'localhost') {
    throw new Error('origin must be an exact HTTPS origin, with a hostname different from localhost.');
  }
  if (!isIP(hostname(url)) && !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/i.test(url.hostname)) {
    throw new Error('Use an IPv4/IPv6 address or a fully qualified DNS name.');
  }
  return url;
}
export function parseSettings(input) {
  const s = settingsSchema.parse(input), url = httpsOrigin(s.origin), httpsPort = Number(url.port || 443);
  const sites = [url, ...s.additionalOrigins.map(httpsOrigin)];
  if (sites.some(site => site.port !== url.port) || new Set(sites.map(site => site.hostname)).size !== sites.length) {
    throw new Error('Public origins must have distinct hosts and use the same HTTPS port.');
  }
  if (s.tls.mode !== 'provided' && sites.filter(site => isIP(hostname(site))).length > 1) {
    throw new Error('Multiple literal IPs require one provided certificate covering all hosts because IP clients omit SNI.');
  }
  const admin = new URL(administratorOrigin(s));
  if (admin.protocol !== 'https:' || admin.origin !== administratorOrigin(s) || admin.username || admin.password
    || Number(admin.port || 443) !== s.admin.port || ['0.0.0.0', '[::]'].includes(admin.hostname)
    || sites.some(site => admin.hostname === site.hostname)) throw new Error('Administrator origin must be exact HTTPS, match admin.port and use a separate non-wildcard hostname.');
  const reserved = new Set([80, 8787, 8790, 8791, 9090]);
  if (reserved.has(httpsPort)) throw new Error('Public HTTPS port conflicts with an internal listener.');
  if (httpsPort !== 443 && httpsPort < 1024) throw new Error('Use port 443 or a port above 1023 for public HTTPS.');
  if (s.tls.mode === 'acme' && httpsPort !== 443) throw new Error('ACME deployments must expose HTTPS port 443 for TLS-ALPN validation. Use provided certificates for another port.');
  if (!s.accounts.enabled && !s.oidc) throw new Error('Enable email accounts or configure an OIDC provider.');
  if (s.tls.staging && s.tls.mode !== 'acme') throw new Error('ACME staging applies only to ACME TLS.');
  if (s.oidc) {
    const issuer = new URL(s.oidc.issuer);
    if (issuer.protocol !== 'https:' || issuer.username || issuer.password || issuer.search || issuer.hash) throw new Error('OIDC issuer must use HTTPS.');
  }
  const turn = s.webrtc.turn;
  if (!s.webrtc.enabled && turn.mode !== 'disabled') throw new Error('TURN requires WebRTC enabled.');
  if (s.webrtc.policy === 'relay' && turn.mode === 'disabled') throw new Error('Relay-only WebRTC requires a TURN service.');
  if (turn.mode === 'embedded') {
    if (!turn.publicAddress || !turn.relayAddress) throw new Error('Embedded TURN requires publicAddress and relayAddress (the host interface address).');
    if (turn.minPort > turn.maxPort || turn.maxPort - turn.minPort > 10000) throw new Error('Invalid TURN relay port range.');
    for (const value of [httpsPort, 80, 8787, 8790, 8791, 9090, turn.port]) {
      if (value >= turn.minPort && value <= turn.maxPort) throw new Error('TURN relay range overlaps a listener.');
    }
    if ([httpsPort, 80, 8787, 8790, 8791, 9090].includes(turn.port)) throw new Error('TURN listener conflicts with another service.');
  }
  if (turn.mode === 'external' && (!turn.urls || !turn.secretFile)) throw new Error('External TURN requires urls and secretFile.');
  return s;
}

const quote = value => JSON.stringify(value);
export const administratorOrigin = s => s.admin.origin ?? 'https://localhost:' + s.admin.port;
function publicSite(s, url) {
  const host = hostname(url);
  const tls = s.tls.mode === 'internal' ? 'tls internal' : s.tls.mode === 'provided' ? 'tls /run/tls/fullchain.pem /run/tls/privkey.pem'
    : ['tls {', '  issuer acme {', '    dir https://acme' + (s.tls.staging ? '-staging' : '') + '-v02.api.letsencrypt.org/directory',
      '    disable_http_challenge', ...(s.tls.email ? ['    email ' + quote(s.tls.email)] : []), ...(isIP(host) ? ['    profile shortlived'] : []), '  }', '}'].join('\n');
  return [url.origin + ' {', tls, '  reverse_proxy 127.0.0.1:8787 {', '    header_up X-AgentBot-Client-IP {http.request.remote.host}', '    flush_interval -1', '  }', '}'];
}
export function gatewayConfiguration(s) {
  const url = new URL(s.origin), sites = [url, ...s.additionalOrigins.map(value => new URL(value))];
  const defaultHost = hostname(sites.find(site => isIP(hostname(site))) ?? url);
  return ['{', '  admin off', '  auto_https disable_redirects', '  skip_install_trust', '  default_sni ' + defaultHost, '}',
    'http://127.0.0.1:9090 {', '  bind 127.0.0.1', '  respond /gateway-health "ready" 200', '}',
    ...sites.flatMap(site => publicSite(s, site)),
    'https://:' + (url.port || '443') + ' {', '  respond 421', '}',
    administratorOrigin(s) + ' {', '  bind ' + ADMIN_SOCKET_LISTENER, '  tls internal', '  reverse_proxy 127.0.0.1:8791', '}',
    'https://:' + s.admin.port + ' {', '  bind ' + ADMIN_SOCKET_LISTENER, '  respond 421', '}', ''].join('\n');
}
export function turnConfiguration(s, secret) {
  if (!/^[A-Za-z0-9_-]{43,512}$/.test(secret)) throw new Error('Invalid embedded TURN secret.');
  const t = s.webrtc.turn;
  return ['listening-port=' + t.port, 'listening-ip=' + t.relayAddress, 'relay-ip=' + t.relayAddress,
    'external-ip=' + t.publicAddress + (t.publicAddress !== t.relayAddress ? '/' + t.relayAddress : ''),
    'min-port=' + t.minPort, 'max-port=' + t.maxPort, 'fingerprint', 'use-auth-secret', 'static-auth-secret=' + secret,
    'realm=agentbot', 'no-tls', 'no-dtls', 'no-multicast-peers', 'no-tcp-relay', 'no-cli', 'relay-threads=2',
    'user-quota=' + t.userQuota, 'total-quota=' + t.totalQuota, 'max-bps=' + t.maxBytesPerSecond,
    ...['0.0.0.0-0.255.255.255', '10.0.0.0-10.255.255.255', '100.64.0.0-100.127.255.255', '127.0.0.0-127.255.255.255',
      '169.254.0.0-169.254.255.255', '172.16.0.0-172.31.255.255', '192.168.0.0-192.168.255.255',
      '::1', 'fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff', 'fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff'].map(range => 'denied-peer-ip=' + range),
    'log-file=stdout', 'simple-log', 'pidfile=/tmp/turnserver.pid', ''].join('\n');
}
export function runtimeConfiguration(s) {
  const t = s.webrtc.turn;
  return {
    cloud: { origin: s.origin, additionalOrigins: s.additionalOrigins, host: '127.0.0.1', port: 8787, sqlitePath: '/var/lib/agentbot/cloud.sqlite', accounts: s.accounts,
      trustedProxies: ['127.0.0.1', '::1'], recovery: s.recovery,
      management: { port: 8790, publicKey: '/run/secrets/admin-public.pem', allowRestart: s.admin.allowServiceRestart },
      ...(s.oidc ? { oidc: { issuer: s.oidc.issuer, clientId: s.oidc.clientId } } : {}),
      webrtc: { enabled: s.webrtc.enabled, policy: s.webrtc.policy, stunUrls: s.webrtc.stunUrls,
        ...(t.mode === 'disabled' ? {} : { turn: { urls: t.mode === 'external' ? t.urls : ['turn:' + t.publicAddress + ':' + t.port + '?transport=udp', 'turn:' + t.publicAddress + ':' + t.port + '?transport=tcp'], ttlSeconds: t.ttlSeconds } }) } },
    admin: { origin: administratorOrigin(s), cloudOrigin: s.origin, host: '127.0.0.1', port: 8791,
      sqlitePath: '/var/lib/agentbot/admin.sqlite', signingKey: '/run/secrets/admin-private.pem', encryptionKey: '/run/secrets/admin-encryption-key', managementUrl: 'http://127.0.0.1:8790' },
  };
}
