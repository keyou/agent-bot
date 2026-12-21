import { expect, test } from 'vitest';
import { parseSettings, gatewayConfiguration, turnConfiguration, runtimeConfiguration } from '../../deploy/public/configuration.mjs';
import { composeConfiguration } from '../../deploy/public/compose.mjs';

const input = { origin: 'https://203.0.113.10', admin: { email: 'operator@example.com' } };
const images = { app: 'sha256:' + 'a'.repeat(64), gateway: 'sha256:' + 'b'.repeat(64), turn: 'sha256:' + 'c'.repeat(64) };

test('defaults use HTTPS, invitation enforcement and an isolated administrator hostname', () => {
  const settings = parseSettings(input), runtime = runtimeConfiguration(settings);
  expect(settings.accounts).toEqual({ enabled: true, registration: 'open', invitations: true });
  expect(runtime.admin).toMatchObject({ origin: 'https://localhost:9444', host: '127.0.0.1', managementUrl: 'http://127.0.0.1:8790' });
  expect(runtime.cloud).toMatchObject({ host: '127.0.0.1', port: 8787, management: { port: 8790 } });
  expect(settings.resources).toMatchObject({ cloudMiB: 256, adminMiB: 192 });
});

test('recovery settings are bounded and Caddy overwrites the trusted client address', () => {
  const settings = parseSettings({...input,recovery:{handshakesPerSecond:5,maxConcurrentHandshakes:8}});
  expect(runtimeConfiguration(settings).cloud).toMatchObject({trustedProxies:['127.0.0.1','::1'],
    recovery:{handshakesPerSecond:5,handshakeBurst:20,maxConcurrentHandshakes:8,requestsPerSecond:100,requestBurst:100}});
  expect(gatewayConfiguration(settings)).toContain('header_up X-AgentBot-Client-IP {http.request.remote.host}');
  for (const recovery of [{handshakeBurst:0},{requestsPerSecond:10001},{maxConcurrentHandshakes:1.5},{unknown:1}]) {
    expect(() => parseSettings({...input,recovery})).toThrow();
  }
});

test('compose only publishes public TLS; administrator socket, databases and keys are separated', () => {
  const services = composeConfiguration(parseSettings(input), images, '/opt/agentbot').services;
  expect(services.gateway.ports).toEqual([
    { host_ip: '0.0.0.0', published: '443', target: 443, protocol: 'tcp' },
  ]);
  for (const key of ['cloud', 'admin']) {
    expect(services[key].ports).toBeUndefined();
    expect(services[key].network_mode).toBe('service:gateway');
    expect(services[key].read_only).toBe(true);
  }
  const mounts = key => services[key].volumes.map(v => v.source);
  expect(services.gateway.volumes).toContainEqual({ type: 'bind', source: '/var/lib/agentbot-access/agentbot-public', target: '/run/agentbot-admin', bind: { create_host_path: false } });
  expect(mounts('cloud')).not.toContain('/var/lib/agentbot-access/agentbot-public');
  expect(mounts('admin')).not.toContain('/var/lib/agentbot-access/agentbot-public');
  expect(mounts('cloud')).not.toContain('/opt/agentbot/secrets/admin-private.pem');
  expect(mounts('admin')).not.toContain('/opt/agentbot/data/cloud');
  expect(JSON.stringify(services)).not.toContain('docker.sock');
  expect(Object.values(services).every(s => s.pull_policy === 'never')).toBe(true);
});

test('literal IP ACME uses short-lived certificates and only management uses the internal CA', () => {
  const configuration = gatewayConfiguration(parseSettings(input));
  expect(configuration).toContain('profile shortlived');
  expect(configuration).toContain('https://acme-v02.api.letsencrypt.org/directory');
  expect(configuration.match(/tls internal/g)).toHaveLength(1);
  expect(configuration).toContain('https://localhost:9444');
  expect(configuration.match(/bind unix\/\/run\/agentbot-admin\/admin.sock\|0660/g)).toHaveLength(2);
  expect(configuration).toContain('respond 421');
  expect(gatewayConfiguration(parseSettings({ ...input, origin: 'https://workspace.example.com' }))).not.toContain('profile shortlived');
});

test('one gateway routes an IP and multiple exact DNS names to one cloud with independent ACME policies', () => {
  const domains = ['https://workspace.example.com', 'https://work.example.org'];
  for (const origins of [[input.origin, ...domains], [...domains, input.origin]]) {
    const settings = parseSettings({ ...input, origin: origins[0], additionalOrigins: origins.slice(1) });
    const gateway = gatewayConfiguration(settings), runtime = runtimeConfiguration(settings);
    expect(gateway).toContain('default_sni 203.0.113.10');
    expect(gateway.match(/profile shortlived/g)).toHaveLength(1);
    expect(gateway.match(/reverse_proxy 127\.0\.0\.1:8787/g)).toHaveLength(3);
    for (const origin of origins) expect(gateway).toContain(origin + ' {');
    expect(runtime.cloud).toMatchObject({ origin: origins[0], additionalOrigins: origins.slice(1) });
    expect(runtime.admin.cloudOrigin).toBe(origins[0]);
    expect(runtime.admin).not.toHaveProperty('additionalOrigins');
  }
});

test('aliases cannot shadow the administrator, repeat hosts, use other ports or wildcard names', () => {
  const admin = { ...input.admin, origin: 'https://admin.example.com:9444' };
  for (const value of [input.origin, 'https://admin.example.com', 'https://*.example.com', 'https://work.example.com:8443',
    'https://work.example.com/path', 'http://work.example.com', 'https://work.example.com/', 'https://203.0.113.11']) {
    expect(() => parseSettings({ ...input, admin, additionalOrigins: [value] })).toThrow();
  }
});

test('invalid origins, secret paths, unknown settings and conflicting ports fail closed', () => {
  for (const patch of [
    { origin: 'http://203.0.113.10' }, { origin: 'https://localhost' }, { origin: 'https://203.0.113.10/' },
    { origin: 'https://u:p@203.0.113.10' }, { origin: 'https://203.0.113.10?q=1' },
    { origin: 'https://203.0.113.10:8443' }, { origin: 'https://203.0.113.10:8790', tls: { mode: 'provided' } },
    { admin: { ...input.admin, sshUsers: ['root', 'root'] } }, { admin: { ...input.admin, sshUsers: ['--root'] } },
    { bindAddress: '0.0.0.0\nmalicious' }, { project: '$(shell)' }, { unknown: true },
    { accounts: { enabled: false } }, { webrtc: { policy: 'relay' } },
    { oidc: { issuer: 'http://issuer.example.com', clientId: 'app' } },
    { oidc: { issuer: 'https://issuer.example.com', clientId: 'app', clientSecretFile: '../secret' } },
    { webrtc: { turn: { mode: 'external', urls: ['turn:203.0.113.1'] } } },
  ]) expect(() => parseSettings({ ...input, ...patch })).toThrow();
  expect(() => composeConfiguration(parseSettings(input), images, '/opt/$secret')).toThrow();
  expect(() => composeConfiguration(parseSettings(input), { ...images, app: 'mutable:latest' }, '/opt/agentbot')).toThrow();
});

test('embedded TURN maps public to interface addresses and excludes internal peers', () => {
  const settings = parseSettings({ ...input, webrtc: { turn: { mode: 'embedded', publicAddress: '203.0.113.10', relayAddress: '10.0.1.2' } } });
  const configuration = turnConfiguration(settings, 'a'.repeat(43));
  expect(configuration).toContain('external-ip=203.0.113.10/10.0.1.2');
  expect(configuration).toContain('denied-peer-ip=10.0.0.0-10.255.255.255');
  expect(configuration).not.toContain('allowed-peer-ip=');
  expect(composeConfiguration(settings, images, '/opt/agentbot').services.turn.network_mode).toBe('host');
  expect(() => turnConfiguration(settings, 'secret\nno-auth')).toThrow();
  for (const changes of [{ relayAddress: undefined }, { port: 8790 }, { minPort: 9000, maxPort: 10000 }, { minPort: 50000, maxPort: 49000 }]) {
    expect(() => parseSettings({ ...settings, webrtc: { ...settings.webrtc, turn: { ...settings.webrtc.turn, ...changes } } })).toThrow();
  }
});

test('administrator port is a client setting and does not reserve a server port', () => {
  const settings = parseSettings({ ...input, origin: 'https://203.0.113.10:9444', tls: { mode: 'provided' }, admin: { ...input.admin, sshUsers: ['operator'] } });
  expect(settings.admin.sshUsers).toEqual(['operator']);
  const ports = composeConfiguration(settings, images, '/opt/agentbot').services.gateway.ports;
  expect(ports).toHaveLength(1);
  expect(ports[0].host_ip).toBe('0.0.0.0');
});

test('LAN administrator origin keeps the server socket private and rejects unsafe origins', () => {
  const settings = parseSettings({ ...input, admin: { ...input.admin, origin: 'https://192.168.1.8:9444', tunnelBindAddress: '0.0.0.0' } });
  expect(runtimeConfiguration(settings).admin).toMatchObject({ origin: 'https://192.168.1.8:9444', host: '127.0.0.1' });
  expect(gatewayConfiguration(settings)).toContain('https://192.168.1.8:9444 {');
  expect(composeConfiguration(settings, images, '/opt/agentbot').services.gateway.ports).toHaveLength(1);
  for (const origin of ['http://192.168.1.8:9444', 'https://192.168.1.8:9444/', 'https://192.168.1.8:9445', 'https://203.0.113.10:9444', 'https://0.0.0.0:9444', 'https://[::]:9444']) {
    expect(() => parseSettings({ ...input, admin: { ...input.admin, origin } })).toThrow();
  }
  expect(() => parseSettings({ ...input, admin: { ...input.admin, tunnelBindAddress: 'host;command' } })).toThrow();
});

test('external TURN, OIDC and provided TLS use narrow read-only secret mounts', () => {
  const settings = parseSettings({ ...input, origin: 'https://workspace.example.com:8443', tls: { mode: 'provided' },
    accounts: { enabled: false }, oidc: { issuer: 'https://id.example.com', clientId: 'agentbot', clientSecretFile: 'secrets/oidc-client' },
    webrtc: { policy: 'relay', turn: { mode: 'external', urls: ['turns:relay.example.com:5349'], secretFile: 'secrets/external-turn' } } });
  const services = composeConfiguration(settings, images, '/opt/agentbot').services;
  expect(services.turn).toBeUndefined();
  expect(services.cloud.environment).toHaveProperty('AGENT_BOT_OIDC_CLIENT_SECRET_FILE');
  expect(services.cloud.volumes).toContainEqual(expect.objectContaining({ source: '/opt/agentbot/secrets/external-turn', read_only: true }));
  expect(gatewayConfiguration(settings)).toContain('tls /run/tls/fullchain.pem /run/tls/privkey.pem');
});
