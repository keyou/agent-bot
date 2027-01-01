import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test, vi } from "vitest";
import { CloudStore, tokenHash } from "../../src/cloud/CloudStore.js";

const actor = "00000000-0000-0000-0000-000000000001";
const roots: string[] = [], stores: CloudStore[] = [];
const open = (file: string) => { const store = new CloudStore(file); stores.push(store); return store; };
const close = (store: CloudStore) => { stores.splice(stores.indexOf(store), 1); store.close(); };
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-invitation-")); roots.push(root);
  return { root, file: path.join(root, "cloud.sqlite") };
}
afterEach(() => { vi.restoreAllMocks(); for (const store of stores.splice(0)) store.close(); for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });

test("new invitations can be recovered after reopening, without leaking codes to lists, audit or database", () => {
  const { file } = fixture(), store = open(file);
  const invite = store.accounts.invitation(null, actor);
  const revealed = store.accounts.invitationLink(invite.id, actor);
  expect(revealed).toMatchObject({ ...invite, legacy: false, revokedAt: null });
  expect(JSON.stringify(store.accounts.list("invitations", 0))).not.toContain(invite.code);
  expect(JSON.stringify(store.accounts.list("audit", 0))).not.toContain(invite.code);
  close(store);
  expect(fs.readFileSync(file).includes(Buffer.from(invite.code))).toBe(false);
  const reopened = open(file);
  expect(reopened.accounts.invitationLink(invite.id, actor)).toEqual(revealed);
  expect(() => reopened.accounts.assertRegistration(tokenHash(revealed.code))).not.toThrow();
  expect(() => reopened.accounts.invitationLink("missing", actor)).toThrow("不存在");
});

test("schema 6 hash-only invitations keep both links, registrations, capacity and revocation across migration", () => {
  const { file } = fixture(), store = open(file);
  const owner = store.account("https://issuer.test", "owner", "Owner");
  const original = store.accounts.invitation(owner.id);
  const first = store.accounts.provision({ provider: "oidc", issuer: "https://issuer.test", subject: "first" }, tokenHash(original.code));
  close(store);
  const db = new Database(file);
  db.exec("DROP TABLE desktop_spent; DROP TABLE desktop_sessions; DROP TABLE desktop_codes; DROP TABLE wish_comment_images; DROP TABLE wish_comments; DROP TABLE wish_votes; DROP TABLE wish_images; DROP TABLE wish_replies; DROP TABLE wishes; DROP TABLE browser_login_states; DROP TABLE browser_logins; DROP TABLE cloud_identity; DROP INDEX invitations_display_token; ALTER TABLE account_invitations DROP COLUMN code_cipher; ALTER TABLE account_invitations DROP COLUMN display_token_hash; DROP VIEW cloud_device_directory; DROP TABLE cloud_public_ids; DELETE FROM cloud_migrations WHERE version >= 7;");
  db.close();
  const migrated = open(file), link = migrated.accounts.invitationLink(original.id, actor);
  expect(link).toMatchObject({ id: original.id, expiresAt: original.expiresAt, usedCount: 1, maxUses: 100, legacy: true });
  expect(link.code).not.toBe(original.code);
  expect(migrated.accounts.invitationLink(original.id, actor).code).toBe(link.code);
  expect(migrated.accounts.invitedUsers(owner.id).items[0]?.id).toBe(first.id);
  migrated.accounts.provision({ provider: "oidc", issuer: "https://issuer.test", subject: "old-link" }, tokenHash(original.code));
  for (let i = 2; i < 100; i++) migrated.accounts.provision({ provider: "oidc", issuer: "https://issuer.test", subject: "new-link-" + i }, tokenHash(link.code));
  for (const code of [original.code, link.code]) expect(() => migrated.accounts.assertRegistration(tokenHash(code))).toThrow("名额已用完");
  expect(migrated.accounts.invitedUsers(owner.id).total).toBe(100);
  close(migrated);
  expect(open(file).accounts.invitationLink(original.id, actor).code).toBe(link.code);
});

test("viewing legacy links preserves expiry and never revives revoked invitations", () => {
  const { file } = fixture(), store = open(file), invite = store.accounts.invitation(null, actor);
  const db = new Database(file); db.prepare("UPDATE account_invitations SET code_cipher = NULL WHERE id = ?").run(invite.id); db.close();
  const displayed = store.accounts.invitationLink(invite.id, actor);
  vi.spyOn(Date, "now").mockReturnValue(invite.expiresAt);
  for (const code of [invite.code, displayed.code]) expect(() => store.accounts.assertRegistration(tokenHash(code))).toThrow("过期");
  vi.restoreAllMocks();
  store.accounts.revokeInvitation(invite.id, actor);
  expect(store.accounts.invitationLink(invite.id, actor).code).toBe(displayed.code);
  for (const code of [invite.code, displayed.code]) expect(() => store.accounts.assertRegistration(tokenHash(code))).toThrow("邀请码");
});

test("lost or changed keys fail closed and encrypted codes cannot be swapped between invitations", () => {
  const { file } = fixture(), store = open(file), a = store.accounts.invitation(null, actor), b = store.accounts.invitation(null, actor);
  const db = new Database(file);
  db.prepare("UPDATE account_invitations SET code_cipher = (SELECT code_cipher FROM account_invitations WHERE id = ?) WHERE id = ?").run(a.id, b.id); db.close();
  expect(() => store.accounts.invitationLink(b.id, actor)).toThrow();
  close(store);
  const key = file + ".invitations.key", saved = fs.readFileSync(key); fs.unlinkSync(key);
  expect(() => new CloudStore(file)).toThrow("key is missing");
  expect(fs.existsSync(key)).toBe(false);
  fs.writeFileSync(key, saved);
  expect(open(file).accounts.invitationLink(a.id, actor).code).toBe(a.code);
});
