import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { expect, test } from "vitest";
import { CloudStore, tokenHash } from "../../src/cloud/CloudStore.js";

test("schema upgrade removes old invitation codes and starts registration history empty", () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-invite-schema-")), filename = path.join(directory, "cloud.sqlite");
  let legacy: Database.Database | undefined, store: CloudStore | undefined;
  try {
    legacy = new Database(filename);
    legacy.exec(fs.readFileSync(new URL("./fixtures/cloud-schema-1-4.sql", import.meta.url), "utf8"));
    for (const id of ["owner", "friend"]) {
      legacy.prepare("INSERT INTO cloud_accounts (id, issuer, subject, name) VALUES (?, 'https://issuer.test', ?, ?)").run(id, id, id);
      legacy.prepare("INSERT INTO account_identities VALUES ('oidc', 'https://issuer.test', ?, ?, 0)").run(id, id);
    }
    const expiry = Date.now() + 3600_000;
    legacy.prepare("INSERT INTO account_invitations VALUES ('used', ?, 'owner', NULL, 10, ?, 'friend', 20, NULL)").run(tokenHash("old-used"), expiry);
    legacy.prepare("INSERT INTO account_invitations VALUES ('revoked', ?, 'owner', NULL, 10, ?, NULL, NULL, 30)").run(tokenHash("old-revoked"), expiry);
    legacy.prepare("INSERT INTO account_invitations VALUES ('expired', ?, 'owner', NULL, 10, 11, NULL, NULL, NULL)").run(tokenHash("old-expired"));
    legacy.prepare("INSERT INTO account_invitations VALUES ('unused', ?, 'owner', NULL, 10, ?, NULL, NULL, NULL)").run(tokenHash("old-unused"), expiry);
    legacy.close(); legacy = undefined;
    for (let attempt = 0; attempt < 2; attempt++) {
      store = new CloudStore(filename);
      expect(store.accounts.invitedUsers("owner")).toMatchObject({ total: 0, items: [] });
      expect(store.accounts.list("invitations", 0).items).toEqual([]);
      for (const code of ["old-used", "old-revoked", "old-expired", "old-unused"]) expect(() => store!.accounts.assertRegistration(tokenHash(code))).toThrow("邀请码");
      store.close(); store = undefined;
    }
  } finally { legacy?.close(); store?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test.each([2, 3, 4])("password credentials from schema %i belong to the preserved UUID after migration", version => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-password-schema-")), filename = path.join(directory, "cloud.sqlite");
  let legacy: Database.Database | undefined, store: CloudStore | undefined;
  const id = "00000000-0000-4000-8000-000000000002";
  try {
    legacy = new Database(filename);
    legacy.exec(fs.readFileSync(new URL("./fixtures/cloud-schema-1-4.sql", import.meta.url), "utf8").split("-- schema " + (version + 1))[0]!);
    legacy.prepare("INSERT INTO cloud_accounts (id, issuer, subject, name) VALUES (?, 'urn:agentbot:accounts', 'legacy-subject', 'Owner')").run(id);
    legacy.prepare("INSERT INTO password_accounts VALUES ('owner@qq.com', ?, 'saved-password-hash', 'saved-recovery-hash', 123)").run(id);
    if (version === 4) {
      legacy.prepare("UPDATE cloud_accounts SET email = 'owner@qq.com' WHERE id = ?").run(id);
      legacy.prepare("INSERT INTO account_identities VALUES ('password', 'urn:agentbot:accounts', 'legacy-subject', ?, 123)").run(id);
    }
    legacy.close(); legacy = undefined;
    store = new CloudStore(filename);
    expect(store.passwordAccount("owner@qq.com")).toEqual({ accountId: id, passwordHash: "saved-password-hash", recoveryHash: "saved-recovery-hash" });
    expect(store.accountById(id)?.emails[0]).toMatchObject({ email: "owner@qq.com", primary: true, loginEnabled: true });
    expect(store.passwordAccount("legacy-subject")).toBeUndefined();
  } finally { legacy?.close(); store?.close(); fs.rmSync(directory, { recursive: true, force: true }); }
});

test.each([1, 2, 3, 4])("cloud upgrades from schema %i preserve accounts and sessions and reject a newer database", version => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), "agentbot-cloud-schema-"));
  const filename = path.join(directory, "cloud.sqlite");
  const opened: Array<{ close(): void }> = [];
  try {
    const legacy = new Database(filename); opened.push(legacy);
    const sql = fs.readFileSync(new URL("./fixtures/cloud-schema-1-4.sql", import.meta.url), "utf8");
    legacy.exec(sql.split("-- schema " + (version + 1))[0]!);
    const id = "00000000-0000-4000-8000-000000000001", token = "a".repeat(43);
    legacy.prepare("INSERT INTO cloud_accounts (id, issuer, subject, name) VALUES (?, ?, ?, ?)").run(id, "https://issuer.example", "subject", "Owner");
    legacy.prepare("INSERT INTO cloud_sessions VALUES (?, ?, ?)").run(tokenHash(token), id, Date.now() + 3600_000);
    const loginAt = Date.now() - 60_000;
    legacy.prepare("INSERT INTO cloud_audit (at, account_id, action) VALUES (?, ?, 'session.created')").run(loginAt, id);
    legacy.prepare("INSERT INTO cloud_devices VALUES (?, ?, ?, ?, ?, ?, ?, NULL)").run("device", id, "profile", "Laptop", "{}", "key", Date.now());
    if (version === 4) {
      legacy.prepare("INSERT INTO account_identities VALUES (?, ?, ?, ?, ?)").run("oidc", "https://issuer.example", "subject", id, 0);
      legacy.prepare("UPDATE cloud_accounts SET email = ?, email_verified = 1 WHERE id = ?").run("owner@qq.com", id);
    }
    legacy.close();
    const upgraded = new CloudStore(filename); opened.push(upgraded);
    expect(upgraded.account("https://issuer.example", "subject", "Renamed").id).toBe(id);
    expect(upgraded.session(token)?.accountId).toBe(id);
    expect(upgraded.browserLogins(id, token, "active", 0).items).toEqual([
      expect.objectContaining({ current: true, client: null, createdAt: null, lastActiveAt: null }),
    ]);
    expect(upgraded.browserLogins(id, token, "history", 0).items).toEqual([
      expect.objectContaining({ current: false, client: null, createdAt: loginAt }),
    ]);
    expect(upgraded.devices(id)[0]?.id).toBe("device");
    const number = upgraded.devices(id)[0]!.deviceNumber;
    expect(number).toMatch(/^D\d{8}$/u);
    const original = upgraded.device("device")!;
    expect(original.userNumber).toMatch(/^U\d{8}$/u);
    expect(original.profileNumber).toMatch(/^[0-9A-Za-z]{8}$/u);
    expect(upgraded.workspaceDevice(id, number, "profile")?.id).toBe("device");
    if (version === 4) expect(upgraded.accountById(id)?.emails).toEqual([{ email: "owner@qq.com", primary: true, verified: true, loginEnabled: false, createdAt: 0 }]);
    upgraded.close();
    const reopened = new CloudStore(filename); opened.push(reopened);
    expect(reopened.device("device")).toEqual(original);
    expect(reopened.workspaceDevice(id, "device", "profile")).toEqual(reopened.workspaceDevice(id, number, original.profileNumber));
    reopened.close();
    const future = new Database(filename); opened.push(future);
    expect(future.prepare("SELECT COUNT(*) AS total FROM cloud_migrations").get()).toEqual({ total: 12 });
    expect(future.prepare("SELECT device_number FROM cloud_device_directory WHERE id = 'device'").pluck().get()).toBe(number);
    expect(future.pragma("foreign_key_check")).toEqual([]);
    expect((future.pragma("table_info(cloud_accounts)") as Array<{ name: string }>).map(column => column.name)).toEqual(["id", "name", "avatar", "disabled_at", "created_at"]);
    future.prepare("INSERT INTO cloud_migrations VALUES (13, ?)").run(Date.now()); future.close();
    expect(() => new CloudStore(filename)).toThrow("requires a newer Agent Bot");
  } finally { for (const db of opened) { try { db.close(); } catch {} } fs.rmSync(directory, { recursive: true, force: true }); }
});
