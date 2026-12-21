// Run with the built app image, a release bundle mounted at /app/deployment, and an empty /deployment tmpfs.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import { CloudStore } from '/app/dist/cloud/CloudStore.js';

assert.equal(fs.readdirSync('/deployment').length, 0, 'Use an empty isolated deployment directory.');
const manifest = JSON.parse(fs.readFileSync('/app/deployment/manifest.json', 'utf8'));
fs.writeFileSync('/deployment/settings.json', JSON.stringify({ origin: 'https://example.com', admin: { email: 'fixture@example.com' } }));
fs.mkdirSync('/deployment/backups');
const file = '/deployment/data/cloud/cloud.sqlite', key = file + '.invitations.key';
const actor = '00000000-0000-0000-0000-000000000001';
const store = new CloudStore(file);
const invite = store.accounts.invitation(null, actor);
const backup = () => execFileSync(process.execPath, ['/app/deployment/configure.mjs', 'backup', '/deployment', JSON.stringify(manifest.images)], { stdio: 'pipe' });
backup();
assert.equal(fs.statSync(key).mode & 0o777, 0o600);
assert.equal(fs.statSync('/deployment/backups/cloud.sqlite.invitations.key').mode & 0o777, 0o600);
store.close();
const restoredFile = '/deployment/restored/cloud.sqlite';
fs.mkdirSync('/deployment/restored');
for (const suffix of ['', '.invitations.key']) fs.copyFileSync('/deployment/backups/cloud.sqlite' + suffix, restoredFile + suffix);
const restored = new CloudStore(restoredFile);
assert.equal(restored.accounts.invitationLink(invite.id, actor).code, invite.code);
restored.close();
// A subsequent legacy backup must not retain an unrelated key from an earlier snapshot.
const legacy = new Database(file);
legacy.prepare('UPDATE account_invitations SET code_cipher = NULL, display_token_hash = NULL').run();
legacy.close();
fs.unlinkSync(key);
backup();
assert.equal(fs.existsSync('/deployment/backups/cloud.sqlite.invitations.key'), false);
console.log('PASS paired database/key backup, isolated restore, key permissions, stale key cleanup');
