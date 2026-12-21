import fs from 'node:fs';
import path from 'node:path';
import { isIP } from 'node:net';
import { randomBytes, generateKeyPairSync, createPublicKey, X509Certificate } from 'node:crypto';
import YAML from 'yaml';
import { parseSettings, gatewayConfiguration, runtimeConfiguration, turnConfiguration } from './configuration.mjs';
import { composeConfiguration } from './compose.mjs';

const [mode, hostDirectory, imageJson] = process.argv.slice(2);
if (!['validate', 'render', 'bootstrap', 'policy', 'backup'].includes(mode)) throw new Error('Unknown configuration operation.');
const root = '/deployment';
const input = JSON.parse(fs.readFileSync(root + '/settings.json', 'utf8'));
const settings = parseSettings(input);
const manifest = JSON.parse(fs.readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
const images = JSON.parse(imageJson);
for (const key of ['app', 'gateway', 'turn']) if (![manifest.images[key], manifest.configIds[key]].includes(images[key])) throw new Error('Image identity is not part of this bundle.');
const runtime = runtimeConfiguration(settings);
const { isBrowserPortAllowed } = await import('/app/dist/utils/browserPort.js');
const { adminConfigurationSchema, validateAdminConfiguration } = await import('/app/dist/admin/AdminConfiguration.js');
const { accountsSettingsSchema } = await import('/app/dist/cloud/PasswordAccounts.js');
const { iceConfigurationSchema } = await import('/app/dist/cloud/IceConfiguration.js');
validateAdminConfiguration(adminConfigurationSchema.parse(runtime.admin));
accountsSettingsSchema.parse(runtime.cloud.accounts);
iceConfigurationSchema.parse(runtime.cloud.webrtc);
if (![Number(new URL(settings.origin).port || 443), settings.admin.port].every(isBrowserPortAllowed)) throw new Error('A configured HTTPS port is blocked by browsers.');
const json = value => JSON.stringify(value, null, 2) + '\n';
function directory(relative, uid = 0) {
  const target = path.join(root, relative);
  fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  if (fs.lstatSync(target).isSymbolicLink()) throw new Error('Deployment directories must not be symlinks.');
  fs.chmodSync(target, 0o700); fs.chownSync(target, uid, uid);
}
function write(relative, contents, uid = 0, exclusive = false) {
  const target = path.join(root, relative);
  if (fs.existsSync(target) && !fs.lstatSync(target).isFile()) throw new Error('Expected regular deployment file: ' + relative);
  const temporary = target + '.' + randomBytes(8).toString('hex') + '.tmp';
  fs.writeFileSync(temporary, contents, { mode: 0o600, flag: 'wx', flush: true }); fs.chownSync(temporary, uid, uid);
  try { if (exclusive) fs.linkSync(temporary, target); else fs.renameSync(temporary, target); }
  finally { fs.rmSync(temporary, { force: true }); }
}
function requireFile(relative) {
  const target = path.join(root, relative), real = fs.realpathSync(target);
  if (real !== target || !fs.lstatSync(target).isFile()) throw new Error('Secret must be a regular file inside the deployment directory: ' + relative);
  return fs.readFileSync(target, 'utf8');
}
const compose = composeConfiguration(settings, images, hostDirectory);
if (mode === 'validate') { console.log(json({ valid: true, settings, services: Object.keys(compose.services) })); process.exit(0); }
if (mode === 'render') {
  for (const name of ['secrets', 'generated', 'tls', 'exports', 'backups']) directory(name);
  for (const name of ['data/cloud', 'data/admin']) directory(name, 1000);
  for (const name of ['data/gateway', 'data/gateway-config']) directory(name);
  const privateExists = fs.existsSync(root + '/secrets/admin-private.pem'), publicExists = fs.existsSync(root + '/secrets/admin-public.pem');
  if (privateExists !== publicExists) throw new Error('Incomplete administrator signing key pair. Restore it from backup.');
  if (!privateExists) {
    if (fs.existsSync(root + '/data/admin/admin.sqlite') || fs.existsSync(root + '/data/cloud/cloud.sqlite')) throw new Error('Signing keys are missing from an initialized deployment. Restore them from backup.');
    const keys = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    write('secrets/admin-private.pem', keys.privateKey.export({ type: 'pkcs8', format: 'pem' }), 1000, true);
    write('secrets/admin-public.pem', keys.publicKey.export({ type: 'spki', format: 'pem' }), 1000, true);
  }
  if (createPublicKey(requireFile('secrets/admin-private.pem')).export({ type: 'spki', format: 'pem' }) !== requireFile('secrets/admin-public.pem')) throw new Error('Administrator signing keys do not match.');
  if (!fs.existsSync(root + '/secrets/admin-encryption-key')) {
    if (fs.existsSync(root + '/data/admin/admin.sqlite')) throw new Error('Admin encryption key is missing. Restore it from backup.');
    write('secrets/admin-encryption-key', randomBytes(32).toString('base64url') + '\n', 1000, true);
  }
  if (!/^[A-Za-z0-9_-]{43}$/.test(requireFile('secrets/admin-encryption-key').trim())) throw new Error('Invalid administrator encryption key.');
  const t = settings.webrtc.turn;
  if (t.mode === 'embedded' && !fs.existsSync(root + '/secrets/turn-secret')) write('secrets/turn-secret', randomBytes(32).toString('base64url') + '\n', 1000, true);
  for (const name of [settings.oidc?.clientSecretFile, t.mode === 'external' ? t.secretFile : undefined].filter(Boolean)) {
    const content = requireFile(name).trim(); if (!content || (name === t.secretFile && (content.length < 32 || content.length > 512))) throw new Error('Missing or invalid service secret: ' + name);
    fs.chmodSync(root + '/' + name, 0o600); fs.chownSync(root + '/' + name, 1000, 1000);
  }
  if (settings.tls.mode === 'provided') {
    const certificate = new X509Certificate(requireFile('tls/fullchain.pem')), key = requireFile('tls/privkey.pem');
    for (const origin of [settings.origin, ...settings.additionalOrigins]) {
      const host = new URL(origin).hostname.replace(/^\[|\]$/g, '');
      if (!(isIP(host) ? certificate.checkIP(host) : certificate.checkHost(host))) throw new Error('TLS certificate does not cover ' + host);
    }
    if (!certificate.checkPrivateKey((await import('node:crypto')).createPrivateKey(key))) throw new Error('TLS certificate must match its private key.');
    if (Date.parse(certificate.validTo) <= Date.now() || Date.parse(certificate.validFrom) > Date.now()) throw new Error('TLS certificate is not currently valid.');
  }
  write('generated/cloud.yaml', YAML.stringify(runtime.cloud), 1000);
  write('generated/admin.yaml', YAML.stringify(runtime.admin), 1000);
  write('generated/Caddyfile', gatewayConfiguration(settings));
  if (t.mode === 'embedded') write('generated/turnserver.conf', turnConfiguration(settings, requireFile('secrets/turn-secret').trim()), 65534);
  write('generated/compose.json', json(compose));
  write('settings.json', json(settings));
  console.log('Configuration rendered. Private keys and databases retained.');
} else if (mode === 'bootstrap') {
  const { AdminStore } = await import('/app/dist/admin/AdminStore.js');
  const store = new AdminStore(root + '/data/admin/admin.sqlite', Buffer.from(requireFile('secrets/admin-encryption-key').trim(), 'base64url'));
  try {
    const Database = (await import('better-sqlite3')).default;
    const db = new Database(root + '/data/admin/admin.sqlite', { readonly: true });
    const exists = db.prepare('SELECT 1 FROM admin_users LIMIT 1').get(); db.close();
    if (exists) {
      const target = root + '/exports/admin-bootstrap.json';
      if (fs.existsSync(target)) {
        const exported = JSON.parse(requireFile('exports/admin-bootstrap.json'));
        if (exported.origin !== runtime.admin.origin) write('exports/admin-bootstrap.json', json({ ...exported, origin: runtime.admin.origin }));
      }
      console.log('Administrator already initialized; credentials retained.');
    }
    else {
      const target = root + '/exports/admin-bootstrap.json', fd = fs.openSync(target, 'wx', 0o600);
      try { fs.writeFileSync(fd, json({ origin: runtime.admin.origin, ...await store.bootstrap(settings.admin.email) })); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      console.log('Administrator created; protected credentials: exports/admin-bootstrap.json');
    }
  } finally { store.close(); }
  for (const name of fs.readdirSync(root + '/data/admin')) { fs.chownSync(root + '/data/admin/' + name, 1000, 1000); fs.chmodSync(root + '/data/admin/' + name, 0o600); }
} else if (mode === 'policy') {
  const { signManagementRequest } = await import('/app/dist/cloud/ManagementProof.js');
  const { importPKCS8 } = await import('jose');
  const key = await importPKCS8(requireFile('secrets/admin-private.pem'), 'ES256');
  const Database = (await import('better-sqlite3')).default, db = new Database(root + '/data/admin/admin.sqlite', { readonly: true });
  const actor = db.prepare('SELECT id FROM admin_users ORDER BY created_at LIMIT 1').get()?.id; db.close();
  if (!actor) throw new Error('Initialize the administrator before applying policy.');
  const current = await fetch(runtime.admin.managementUrl + '/status', { headers: { authorization: 'Bearer ' + await signManagementRequest(key, actor, 'GET', '/status', '') }, signal: AbortSignal.timeout(10000) });
  if (!current.ok) throw new Error('Cannot read current registration policy.');
  const { policy } = await current.json();
  const body = JSON.stringify({ ...policy, registration: settings.accounts.registration, invitations: settings.accounts.invitations });
  const response = await fetch(runtime.admin.managementUrl + '/policy', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer ' + await signManagementRequest(key, actor, 'POST', '/policy', body) }, body, signal: AbortSignal.timeout(10000) });
  if (!response.ok) throw new Error('Policy update failed: HTTP ' + response.status);
  console.log('Registration policy applied with the bootstrap administrator identity; maintenance state preserved.');
} else {
  const Database = (await import('better-sqlite3')).default;
  for (const service of ['cloud', 'admin']) {
    const filename = root + '/data/' + service + '/' + service + '.sqlite';
    if (fs.existsSync(filename)) {
      const db = new Database(filename, { readonly: true });
      try {
        // Keys are immutable; copy before taking the DB snapshot that needs them.
        if (service === 'cloud') {
          const key = filename + '.invitations.key', target = root + '/backups/cloud.sqlite.invitations.key';
          if (fs.existsSync(key)) { fs.copyFileSync(key, target); fs.chmodSync(target, 0o600); }
          else if (fs.existsSync(target)) fs.unlinkSync(target);
        }
        await db.backup(root + '/backups/' + service + '.sqlite');
      } finally { db.close(); }
    }
  }
  console.log('Consistent SQLite snapshots saved in backups/.');
}
