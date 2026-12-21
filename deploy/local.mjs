import { spawnSync } from 'node:child_process';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { isIP } from 'node:net';
import YAML from 'yaml';
import https from 'node:https';
import { deploymentOrigin } from './network.mjs';

const { values, positionals } = parseArgs({ allowPositionals: true, options: {
  directory: { type: 'string', default: path.join(os.homedir(), '.agent-bot', 'cloud-docker') },
  wsl: { type: 'string' },
  port: { type: 'string' },
  origin: { type: 'string' },
  'admin-origin': { type: 'string' },
  'admin-email': { type: 'string' },
  'allow-origin-change': { type: 'boolean', default: false },
  'windows-listen-address': { type: 'string' },
  'turn-address': { type: 'string' },
  'relay-only': { type: 'boolean' },
  policy: { type: 'string' },
  'trust-local-ca': { type: 'boolean', default: false },
  build: { type: 'boolean', default: false },
} });
const command = positionals[0] || 'up';
if (!['init', 'up', 'status', 'down'].includes(command) || positionals.length > 1) throw new Error('Usage: node deploy/local.mjs init|up|status|down [--directory path] [--build] [--trust-local-ca]');
const repository = fileURLToPath(new URL('../', import.meta.url));
const directory = path.resolve(values.directory);
const statePath = path.join(directory, 'deployment.json');
let state = fs.existsSync(statePath) ? JSON.parse(fs.readFileSync(statePath, 'utf8')) : undefined;
const distribution = values.wsl || state?.wsl || 'AgentBot-Docker';
const port = Number(values.port || state?.port || 9443);
const policy = values.policy || (values['relay-only'] ? 'relay' : state?.policy || 'all');
if (!['all', 'relay'].includes(policy)) throw new Error('--policy must be all or relay.');
if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error('The local HTTPS port must be between 1024 and 65535.');
const windows = process.platform === 'win32';
const origin = deploymentOrigin(values.origin || state?.origin || 'https://localhost:' + port, port);
if (state && state.origin !== origin && !values['allow-origin-change']) throw new Error('Changing origin requires devices to sign in at the new server address. Use --allow-origin-change after arranging device re-enrollment.');
const publicHost = new URL(origin).hostname;
const adminOrigin = values['admin-origin'] || state?.adminOrigin || (publicHost === 'localhost' ? 'https://127.0.0.1:9444' : 'https://localhost:9444');
const adminUrl = new URL(adminOrigin), adminPort = Number(adminUrl.port || 443);
if (adminUrl.protocol !== 'https:' || adminUrl.origin !== adminOrigin || adminUrl.hostname === publicHost || adminPort === port || adminPort < 1024 || adminPort > 65535) throw new Error('Admin origin must use HTTPS, a separate hostname, and a separate port between 1024 and 65535.');
const windowsListenAddress = windows ? (values['windows-listen-address'] || (state?.origin === origin ? state.windowsListenAddress : undefined) || (isIP(publicHost) === 4 && !publicHost.startsWith('127.') ? publicHost : undefined)) : undefined;
if (['init', 'up'].includes(command) && windowsListenAddress && (isIP(windowsListenAddress) !== 4 || !Object.values(os.networkInterfaces()).flat().some(value => value?.address === windowsListenAddress))) throw new Error('--windows-listen-address must be an IPv4 address assigned to this computer.');
const wsl = ['-d', distribution, '-u', 'root', '--exec'];
const caddyImage = 'caddy:2-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0';

function run(executable, args, { input, quiet = false, optional = false, stdio = ['pipe', 'pipe', 'pipe'] } = {}) {
  const result = spawnSync(executable, args, { cwd: repository, input, encoding: 'utf8', windowsHide: true,
    stdio, maxBuffer: 16 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status && !optional) throw new Error(executable + ' failed (' + result.status + '): ' + (result.stderr || result.stdout));
  if (!quiet) { if (result.stdout) process.stdout.write(result.stdout); if (result.stderr) process.stderr.write(result.stderr); }
  return result;
}
const linuxPath = value => windows ? run('wsl.exe', [...wsl, 'wslpath', '-a', '-u', value.replaceAll(String.fromCharCode(92), '/')], { quiet: true }).stdout.trim() : value;
let variables;
function docker(args, options) {
  const environment = Object.entries(variables || {}).map(([key, value]) => key + '=' + value);
  return windows ? run('wsl.exe', [...wsl, 'env', ...environment, 'docker', ...args], options)
    : run('env', [...environment, 'docker', ...args], options);
}
const compose = (args, options) => docker(['compose', '-f', 'deploy/compose.yaml', '--profile', 'turn', ...args], options);

if (!state && ['status', 'down'].includes(command)) throw new Error('This deployment has not been initialized.');
if (['init', 'up'].includes(command)) {
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(directory).isDirectory()) throw new Error('Deployment directory must be a real directory.');
  if (windows) {
    run('icacls.exe', [directory, '/inheritance:r', '/grant:r', path.win32.join(process.env.USERDOMAIN, os.userInfo().username) + ':(OI)(CI)F', '*S-1-5-18:(OI)(CI)F', '*S-1-5-32-544:(OI)(CI)F'], { quiet: true });
  } else fs.chmodSync(directory, 0o700);
  if (state && state.origin !== origin) {
    const backup = path.join(directory, 'origin-backups', String(Date.now())); fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
    for (const name of ['deployment.json', 'login.json', 'cloud.yaml', 'dex.yaml', 'Caddyfile', 'turnserver.conf']) {
      if (fs.existsSync(path.join(directory, name))) fs.copyFileSync(path.join(directory, name), path.join(backup, name));
    }
  }
  fs.mkdirSync(path.join(directory, 'trust'), { recursive: true, mode: 0o755 });
  const write = (name, content, mode = 0o644) => fs.writeFileSync(path.join(directory, name), content, { mode });
  const secret = name => {
    const filename = path.join(directory, name);
    if (!fs.existsSync(filename)) fs.writeFileSync(filename, randomBytes(32).toString('base64url'), { mode: 0o644, flag: 'wx' });
    return fs.readFileSync(filename, 'utf8').trim();
  };
  const hostAddress = windows ? run('wsl.exe', [...wsl, 'hostname', '-I'], { quiet: true }).stdout.trim().split(/\s+/u).find(value => isIP(value) === 4)
    : Object.values(os.networkInterfaces()).flat().find(value => value && !value.internal && value.family === 'IPv4')?.address;
  let address = values['turn-address'] || state?.turnAddressOverride || hostAddress;
  if (!address || isIP(address) !== 4) throw new Error('Specify --turn-address with an IPv4 address reachable from the browser and local host.');
  if (state && state.port !== port) throw new Error('Existing deployment uses HTTPS port ' + state.port + '; preserve that port or use a separate directory.');
  state = { ...state, version: 1, origin, port, turnAddress: address, wslAddress: hostAddress,
    windowsListenAddress, windowsForwardEnabled: !!windowsListenAddress,
    turnAddressOverride: values['turn-address'] || state?.turnAddressOverride, directory, wsl: distribution, policy,
    node: process.execPath, provisioner: fileURLToPath(import.meta.url) };
  const turnSecret = secret('turn-secret');
  state.adminOrigin = adminOrigin; state.adminPort = adminPort;
  state.adminBackendPort = windows ? [adminPort + 1, adminPort - 1, adminPort + 2].find(candidate => candidate >= 1024 && candidate <= 65535 && candidate !== port) : adminPort;
  state.adminWindowsAddress = ['localhost', '127.0.0.1'].includes(adminUrl.hostname) ? '127.0.0.1' : windowsListenAddress;
  state.adminForwardEnabled = windows && !!state.adminWindowsAddress;
  if (windows && !state.adminWindowsAddress) throw new Error('A remote admin hostname requires --windows-listen-address for TLS forwarding.');
  delete state.legacyOidc;
  if (!fs.existsSync(path.join(directory, 'admin-private.pem'))) {
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    write('admin-private.pem', keys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
    write('admin-public.pem', keys.publicKey.export({ type: 'spki', format: 'pem' }));
  }
  secret('admin-encryption-key');
  write('admin.yaml', YAML.stringify({ origin: adminOrigin, cloudOrigin: origin, host: '127.0.0.1', port: 8791,
    sqlitePath: '/var/lib/agentbot/admin.sqlite', signingKey: '/run/secrets/admin-private.pem', encryptionKey: '/run/secrets/admin-encryption-key', managementUrl: 'http://127.0.0.1:8790' }));
  write('cloud.yaml', YAML.stringify({ origin: state.origin, host: '127.0.0.1', port: 8787, sqlitePath: '/var/lib/agentbot/cloud.sqlite',
    accounts: { enabled: true, registration: 'open' },
    management: { port: 8790, publicKey: '/run/secrets/admin-public.pem', allowRestart: true },
    webrtc: { enabled: true, policy, stunUrls: [],
      turn: { urls: ['turn:' + address + ':3478?transport=udp'], ttlSeconds: 600 } },
  }));
  write('Caddyfile', [
    // IP clients omit SNI; select the configured certificate before HTTP Host validation.
    '{', '  admin off', '  auto_https disable_redirects', '  skip_install_trust',
    '  default_sni ' + publicHost.replace(/^\[|\]$/gu, ''), '}',
    'http://127.0.0.1:9090 {', '  respond /gateway-health "ready" 200', '}',
    state.origin + ' {', '  tls internal',
    '  handle {', '    reverse_proxy 127.0.0.1:8787 {', '      flush_interval -1', '    }', '  }', '}',
    'https://:' + state.port + ' {', '  respond 421', '}', '',
    adminOrigin + ' {', '  tls internal', '  reverse_proxy 127.0.0.1:8791', '}', '',
  ].join('\n'));
  write('turnserver.conf', [
    'listening-port=3478', 'listening-ip=0.0.0.0', 'relay-ip=' + address, 'external-ip=' + address, 'min-port=49160', 'max-port=49179',
    'fingerprint', 'use-auth-secret', 'static-auth-secret=' + turnSecret, 'realm=agentbot.local', 'no-tls',
    'no-multicast-peers', 'no-tcp-relay', 'relay-threads=2', 'user-quota=12', 'total-quota=120', 'max-bps=8388608',
    // Local acceptance needs two allocations on this private relay address.
    'allowed-peer-ip=' + address,
    'denied-peer-ip=0.0.0.0-0.255.255.255', 'denied-peer-ip=10.0.0.0-10.255.255.255',
    'denied-peer-ip=127.0.0.0-127.255.255.255', 'denied-peer-ip=169.254.0.0-169.254.255.255',
    'denied-peer-ip=172.16.0.0-172.31.255.255', 'denied-peer-ip=192.168.0.0-192.168.255.255',
    'denied-peer-ip=::1', 'denied-peer-ip=fc00::-fdff:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    'denied-peer-ip=fe80::-febf:ffff:ffff:ffff:ffff:ffff:ffff:ffff',
    'log-file=stdout', 'simple-log', 'pidfile=/tmp/turnserver.pid', '',
  ].join('\n'));
  write('deployment.json', JSON.stringify(state, null, 2) + '\n', 0o600);
}
variables = { AGENTBOT_DEPLOY_DIR: linuxPath(directory), HTTPS_PORT: String(state.port), HTTPS_BIND: new URL(state.origin).hostname === 'localhost' ? '127.0.0.1' : '0.0.0.0', ADMIN_PORT: String(state.adminPort || adminPort), ADMIN_PUBLISH_PORT: String(state.adminBackendPort || adminPort), ADMIN_BIND: windows ? state.wslAddress : ['localhost', '127.0.0.1'].includes(adminUrl.hostname) ? '127.0.0.1' : '0.0.0.0' };
if (command === 'up') {
  // A persistent helper must not inherit the synchronous launcher's pipes.
  if (windowsListenAddress) run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(repository, 'deploy', 'windows-forward.ps1'), '-Node', process.execPath, '-StateFile', statePath], { stdio: 'ignore' });
  if (values.build || docker(['image', 'inspect', 'agentbot-cloud:local'], { quiet: true, optional: true }).status) compose(['build', 'cloud']);
  // Recreate the shared network namespace as one unit so rewritten mounts and
  // a changed WSL address take effect consistently. Named data volumes survive.
  compose(['down', '--remove-orphans', '--timeout', '30']);
  compose(['up', '-d', '--wait', '--wait-timeout', '90', 'gateway', 'turn']);
  compose(['cp', 'gateway:/data/caddy/pki/authorities/local/root.crt', linuxPath(path.join(directory, 'trust', 'root.crt'))]);
  if (values['trust-local-ca']) {
    if (!windows) throw new Error('Install trust/root.crt in your OS trust store, then rerun without --trust-local-ca.');
    run('certutil.exe', ['-user', '-addstore', 'Root', path.join(directory, 'trust', 'root.crt')], { quiet: true });
  }
  const legacyLoginFile = path.join(directory, 'login.json');
  if (!state.localAccountMigrated && fs.existsSync(legacyLoginFile)) {
    // The private legacy credentials travel on stdin, never in arguments or logs.
    const migration = compose(['run', '--rm', '--no-deps', '-T', '--entrypoint', 'node', 'cloud',
      'dist/cli.js', 'cloud', 'migrate-local-account', '--settings', '/run/secrets/cloud.yaml',
      '--credentials', '-', '--output', '/var/lib/agentbot/local-account-recovery.json'],
      { input: fs.readFileSync(legacyLoginFile, 'utf8'), quiet: true });
    const result = JSON.parse(migration.stdout.trim());
    state.localAccountMigrated = true;
    state.migratedAccountId = result.accountId;
    state.localRecoveryCreated = result.recoveryCreated;
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  }
  compose(['up', '-d', '--wait', '--wait-timeout', '90', 'cloud', 'admin']);
  if (state.localRecoveryCreated && !fs.existsSync(path.join(directory, 'local-account-recovery.json'))) {
    compose(['cp', 'cloud:/var/lib/agentbot/local-account-recovery.json', linuxPath(path.join(directory, 'local-account-recovery.json'))], { quiet: true });
    if (!windows) fs.chmodSync(path.join(directory, 'local-account-recovery.json'), 0o600);
  }
  if (state.adminForwardEnabled) run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(repository, 'deploy', 'admin-forward.ps1'), '-Node', process.execPath, '-StateFile', statePath], { stdio: 'ignore' });
  const adminLoginFile = path.join(directory, 'admin-login.json');
  if (!state.adminBootstrapped && !fs.existsSync(adminLoginFile)) {
    const pending = compose(['exec', '-T', 'admin', 'node', '-e', 'process.exit(require("node:fs").existsSync("/var/lib/agentbot/bootstrap.json") ? 0 : 1)'], { quiet: true, optional: true });
    if (pending.status) compose(['exec', '-T', 'admin', 'node', 'dist/cli.js', 'admin', 'bootstrap', '--settings', '/run/secrets/admin.yaml', '--email', values['admin-email'] || 'admin@agentbot.local', '--output', '/var/lib/agentbot/bootstrap.json']);
    compose(['cp', 'admin:/var/lib/agentbot/bootstrap.json', linuxPath(adminLoginFile)], { quiet: true });
    if (!windows) fs.chmodSync(adminLoginFile, 0o600);
    compose(['exec', '-T', 'admin', 'node', '-e', 'require("node:fs").unlinkSync("/var/lib/agentbot/bootstrap.json")'], { quiet: true });
  }
  if (!state.adminBootstrapped) {
    state.adminBootstrapped = true;
    fs.writeFileSync(statePath, JSON.stringify(state, null, 2) + '\n', { mode: 0o600 });
  }
  if (fs.existsSync(adminLoginFile)) {
    const administrator = JSON.parse(fs.readFileSync(adminLoginFile, 'utf8'));
    if (administrator.origin !== state.adminOrigin) fs.writeFileSync(adminLoginFile, JSON.stringify({ ...administrator, origin: state.adminOrigin }, null, 2) + '\n', { mode: 0o600 });
  }
  if (state.adminForwardEnabled) {
    const check = () => new Promise((resolve, reject) => {
      const request = https.get(state.adminOrigin + '/healthz', { ca: fs.readFileSync(path.join(directory, 'trust', 'root.crt')), timeout: 3000 }, response => {
        response.resume(); response.statusCode === 200 ? resolve() : reject(new Error('Admin health returned ' + response.statusCode));
      });
      request.on('timeout', () => request.destroy(new Error('Admin HTTPS timed out'))); request.on('error', reject);
    });
    let ready = false;
    for (let attempt = 0; attempt < 5; attempt++) {
      try { await check(); ready = true; break; }
      catch { if (attempt < 4) await new Promise(resolve => setTimeout(resolve, 1000)); }
    }
    if (!ready) throw new Error('Admin HTTPS is not reachable at ' + state.adminOrigin + '. Check port ownership and admin-forward-errors.log; configure another --admin-origin port if occupied.');
  }
} else if (command === 'status') compose(['ps']);
else if (command === 'down') {
  compose(['down', '--remove-orphans']);
  fs.writeFileSync(statePath, JSON.stringify({ ...state, windowsForwardEnabled: false, adminForwardEnabled: false }, null, 2) + '\n');
}
process.stdout.write(JSON.stringify({ command, origin: state.origin, adminOrigin: state.adminOrigin, directory, registrationUrl: state.origin, adminLoginFile: path.join(directory, 'admin-login.json'), certificate: path.join(directory, 'trust', 'root.crt') }) + '\n');
