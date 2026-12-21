import { ADMIN_SOCKET_DIRECTORY } from './configuration.mjs';

export function composeConfiguration(s, images, root) {
  if (!root.startsWith('/') || /[\n\r,$]/.test(root)) throw new Error('Deployment path must be an absolute Linux path without newlines, commas or $.');
  for (const key of ['app', 'gateway', 'turn']) if (!/^sha256:[a-f0-9]{64}$/.test(images[key])) throw new Error('Invalid image identity: ' + key);
  const file = (source, target, readOnly = true) => ({ type: 'bind', source: root + '/' + source, target, read_only: readOnly, bind: { create_host_path: false } });
  const common = { restart: 'unless-stopped', pull_policy: 'never', logging: { driver: 'json-file', options: { 'max-size': s.logs.maxSizeMiB + 'm', 'max-file': String(s.logs.maxFiles) } },
    read_only: true, cap_drop: ['ALL'], security_opt: ['no-new-privileges:true'], pids_limit: s.resources.pids, stop_grace_period: '30s' };
  const t = s.webrtc.turn;
  const services = {
    gateway: { ...common, image: images.gateway, mem_limit: s.resources.gatewayMiB + 'm', cap_add: ['NET_BIND_SERVICE'],
      command: ['caddy', 'run', '--config', '/etc/caddy/caddy.json'],
      ports: [{ host_ip: s.bindAddress, published: new URL(s.origin).port || '443', target: Number(new URL(s.origin).port || 443), protocol: 'tcp' }],
      volumes: [file('generated/caddy.json', '/etc/caddy/caddy.json'), file('data/gateway', '/data', false), file('data/gateway-config', '/config', false),
        { type: 'bind', source: ADMIN_SOCKET_DIRECTORY + '/' + s.project, target: '/run/agentbot-admin', bind: { create_host_path: false } },
        ...(s.tls.mode === 'provided' ? [file('tls', '/run/tls')] : [])],
      tmpfs: ['/tmp:rw,noexec,nosuid,size=32m'], healthcheck: { test: ['CMD', 'wget', '-q', '-O-', 'http://127.0.0.1:9090/gateway-health'], interval: '10s', timeout: '4s', retries: 6 } },
    cloud: { ...common, image: images.app, init: true, network_mode: 'service:gateway', depends_on: { gateway: { condition: 'service_healthy' } },
      mem_limit: s.resources.cloudMiB + 'm', environment: { ...(t.mode !== 'disabled' ? { AGENT_BOT_TURN_SECRET_FILE: '/run/secrets/turn-secret' } : {}),
        ...(s.oidc?.clientSecretFile ? { AGENT_BOT_OIDC_CLIENT_SECRET_FILE: '/run/secrets/oidc-client-secret' } : {}) },
      volumes: [file('generated/cloud.yaml', '/run/secrets/cloud.yaml'), file('secrets/admin-public.pem', '/run/secrets/admin-public.pem'), file('data/cloud', '/var/lib/agentbot', false),
        ...(t.mode === 'disabled' ? [] : [file(t.mode === 'external' ? t.secretFile : 'secrets/turn-secret', '/run/secrets/turn-secret')]),
        ...(s.oidc?.clientSecretFile ? [file(s.oidc.clientSecretFile, '/run/secrets/oidc-client-secret')] : [])], tmpfs: ['/tmp:rw,noexec,nosuid,size=32m'] },
    admin: { ...common, image: images.app, init: true, entrypoint: ['node', 'dist/cli.js', 'admin', 'serve'], command: ['--settings', '/run/secrets/admin.yaml'],
      network_mode: 'service:gateway', depends_on: { gateway: { condition: 'service_healthy' } }, mem_limit: s.resources.adminMiB + 'm',
      volumes: [file('generated/admin.yaml', '/run/secrets/admin.yaml'), file('secrets/admin-private.pem', '/run/secrets/admin-private.pem'),
        file('secrets/admin-encryption-key', '/run/secrets/admin-encryption-key'), file('data/admin', '/var/lib/agentbot', false)],
      tmpfs: ['/tmp:rw,noexec,nosuid,size=32m'], healthcheck: { test: ['CMD', 'node', 'deploy/admin-healthcheck.mjs'], interval: '15s', timeout: '5s', retries: 4 } },
  };
  if (t.mode === 'embedded') services.turn = { ...common, image: images.turn, mem_limit: s.resources.turnMiB + 'm', network_mode: 'host', cap_add: ['NET_BIND_SERVICE'],
    command: ['-c', '/run/secrets/turnserver.conf'], volumes: [file('generated/turnserver.conf', '/run/secrets/turnserver.conf')], tmpfs: ['/tmp:rw,noexec,nosuid,size=16m'],
    healthcheck: { test: ['CMD', 'turnutils_stunclient', '-p', String(t.port), '-t', '1000', t.relayAddress], interval: '10s', timeout: '4s', retries: 6 } };
  return { name: s.project, services };
}
