import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { afterEach, expect, test } from "vitest";
import { CloudStore, opaqueToken, tokenHash } from "../../src/cloud/CloudStore.js";
import { migrateLegacyLocalAccount } from "../../src/cloud/LegacyLocalAccount.js";
import { PasswordAccounts } from "../../src/cloud/PasswordAccounts.js";

const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true }); });
const userId = "00000000-0000-4000-8000-000000000001", accountId = "10000000-0000-4000-8000-000000000001";
const origin = "https://workspace.example.com", email = "admin@agentbot.local", password = "original local password for migration";
// Dex encodes its local connector subject as protobuf field 1=user ID, field 2=connector.
const subject = Buffer.from("\x0a\x24" + userId + "\x12\x05local").toString("base64url");
function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-local-migration-")); roots.push(root);
  const filename = path.join(root, "cloud.sqlite"), credentials = path.join(root, "login.json"), output = path.join(root, "recovery.json");
  fs.writeFileSync(credentials, JSON.stringify({ origin, email, password, userId }));
  const legacy = new Database(filename);
  try {
    legacy.exec(fs.readFileSync(new URL("./fixtures/cloud-schema-1-4.sql", import.meta.url), "utf8"));
    legacy.prepare("INSERT INTO cloud_accounts (id, issuer, subject, name, email) VALUES (?, ?, ?, ?, ?)").run(accountId, origin + "/identity", subject, "Owner", email);
    legacy.prepare("INSERT INTO account_identities VALUES ('oidc', ?, ?, ?, 0)").run(origin + "/identity", subject, accountId);
    legacy.prepare("INSERT INTO cloud_sessions VALUES (?, ?, ?)").run(tokenHash("a".repeat(43)), accountId, Date.now() + 3600_000);
    legacy.prepare("INSERT INTO cloud_devices VALUES ('device', ?, 'profile', 'Laptop', '{}', 'key', 0, NULL)").run(accountId);
  } finally { legacy.close(); }
  return { root, filename, credentials, output };
}
test("migrates only the bundled local identity and keeps the user ID, device and sessions", async () => {
  const { root, filename, credentials, output } = fixture();
  expect(await migrateLegacyLocalAccount(filename, credentials, output)).toEqual({ migrated: true, accountId, recoveryCreated: true });
  const store = new CloudStore(filename);
  try {
    expect(store.accountById(accountId)?.identities.map(identity => identity.provider)).toEqual(["password"]);
    expect(store.session("a".repeat(43))?.accountId).toBe(accountId);
    expect(store.device("device")?.accountId).toBe(accountId);
    const accounts = new PasswordAccounts(store, { enabled: true, registration: "closed" });
    expect((await accounts.authenticate("login", { email, password })).accountId).toBe(accountId);
    const recovery = JSON.parse(fs.readFileSync(output, "utf8"));
    expect(store.passwordAccount(email)?.recoveryHash).toBe(tokenHash(recovery.recoveryCode));
    expect(fs.readFileSync(output, "utf8")).not.toContain(password);
    expect(fs.readdirSync(root).some(name => name.includes(".before-identity-"))).toBe(true);
  } finally { store.close(); }
  const saved = fs.readFileSync(output, "utf8");
  expect(await migrateLegacyLocalAccount(filename, credentials, output)).toEqual({ migrated: false, accountId, recoveryCreated: true });
  expect(fs.readFileSync(output, "utf8")).toBe(saved);
}, 15_000);
test("reuses saved recovery material after an interrupted migration without replacing it", async () => {
  const { filename, credentials, output } = fixture(), recoveryCode = opaqueToken();
  fs.writeFileSync(output, JSON.stringify({ origin, accountId, email, recoveryCode }));
  expect((await migrateLegacyLocalAccount(filename, credentials, output)).migrated).toBe(true);
  const store = new CloudStore(filename);
  try { expect(store.passwordAccount(email)?.recoveryHash).toBe(tokenHash(recoveryCode)); } finally { store.close(); }
});
test("unknown local credentials and unrelated recovery files cannot change an account", async () => {
  const { filename, credentials, output } = fixture();
  fs.writeFileSync(output, JSON.stringify({ origin, accountId: userId, email, recoveryCode: opaqueToken() }));
  await expect(migrateLegacyLocalAccount(filename, credentials, output)).rejects.toThrow("another account");
  const store = new CloudStore(filename);
  try { expect(store.accounts.hasPassword(accountId)).toBe(false); } finally { store.close(); }
  fs.unlinkSync(output);
  fs.writeFileSync(credentials, JSON.stringify({ origin, email, password, userId: accountId }));
  expect(await migrateLegacyLocalAccount(filename, credentials, output)).toEqual({ migrated: false });
  expect(fs.existsSync(output)).toBe(false);
  expect(await migrateLegacyLocalAccount(path.join(path.dirname(filename), "missing.sqlite"), credentials, output)).toEqual({ migrated: false });
});
test("an existing native password is preserved while the obsolete local identity is removed", async () => {
  const { filename, credentials, output } = fixture();
  const store = new CloudStore(filename);
  try {
    store.accounts.migrateLocalPassword(origin + "/identity", subject, email, "existing-password", "existing-recovery");
    store.accounts.linkIdentity(accountId, { provider: "oidc", issuer: origin + "/identity", subject });
  } finally { store.close(); }
  expect(await migrateLegacyLocalAccount(filename, credentials, output)).toEqual({ migrated: false, accountId });
  expect(fs.existsSync(output)).toBe(false);
  const migrated = new CloudStore(filename);
  try {
    expect(migrated.passwordAccount(email)?.passwordHash).toBe("existing-password");
    expect(migrated.accounts.byIdentity("oidc", origin + "/identity", subject)).toBeUndefined();
  } finally { migrated.close(); }
});
