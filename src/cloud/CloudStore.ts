import { migrateCloudDatabase } from "./migrations.js";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { NativeLoginStore } from "./NativeLoginStore.js";
import { opaqueToken, tokenHash } from "./CloudTokens.js";
import { AccountRegistry, type AccountProfile } from "./AccountRegistry.js";
import { HttpError } from "./HttpSecurity.js";
import { InvitationCodeVault } from "./InvitationCodeVault.js";
export { opaqueToken, tokenHash } from "./CloudTokens.js";

export type CloudAccount = AccountProfile;
export const CLOUD_SESSION_IDLE_MS = 30 * 24 * 60 * 60_000;
export interface CloudSession { accountId: string; expiresAt: number }
export interface LoginTransaction { state: string; binding: string; verifier: string; nonce: string; expiresAt: number; invitationHash?: string; linkAccountId?: string; linkSessionHash?: string }
export interface DeviceRecord { id: string; accountId: string; profileId: string; name: string; publicKey: string; thumbprint: string; revokedAt: number | null }
export interface PairingRecord { codeHash: string; userCode: string; publicKey: string; thumbprint: string; profileId: string; name: string; expiresAt: number; approvedBy: string | null; consumedAt: number | null }
const pairingColumns = "code_hash AS codeHash, user_code AS userCode, public_key AS publicKey, thumbprint, profile_id AS profileId, name, expires_at AS expiresAt, approved_by AS approvedBy, consumed_at AS consumedAt";
const deviceColumns = "id, account_id AS accountId, profile_id AS profileId, name, public_key AS publicKey, thumbprint, revoked_at AS revokedAt";

export class CloudStore {
  private readonly db: Database.Database;
  readonly nativeLogins: NativeLoginStore;
  readonly accounts: AccountRegistry;
  private readonly invitationCodes: InvitationCodeVault;
  constructor(filename: string) {
    if (filename !== ":memory:") {
      fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
      const fd = fs.openSync(filename, "a", 0o600); fs.closeSync(fd);
      if (process.platform !== "win32") fs.chmodSync(filename, 0o600);
    }
    this.db = new Database(filename);
    try {
      this.db.pragma("foreign_keys = ON");
      this.db.pragma("busy_timeout = 5000");
      this.db.pragma("journal_mode = WAL");
      migrateCloudDatabase(this.db);
      this.invitationCodes = new InvitationCodeVault(filename, !!this.db.prepare("SELECT 1 FROM account_invitations WHERE code_cipher IS NOT NULL LIMIT 1").get());
    } catch (error) { this.db.close(); throw error; }
    this.nativeLogins = new NativeLoginStore(this.db);
    this.accounts = new AccountRegistry(this.db, this.invitationCodes);
  }
  close(): void { this.db.close(); this.invitationCodes.close(); }
  accountById(id: string): CloudAccount | undefined {
    return this.accounts.byId(id);
  }
  passwordAccount(username: string): { accountId: string; passwordHash: string; recoveryHash: string } | undefined {
    return this.db.prepare("SELECT p.account_id AS accountId, p.password_hash AS passwordHash, p.recovery_hash AS recoveryHash FROM password_credentials p JOIN cloud_accounts a ON a.id = p.account_id JOIN account_emails e ON e.account_id = a.id WHERE e.email = ? AND e.is_primary = 1 AND e.login_enabled = 1 AND a.disabled_at IS NULL")
      .get(username) as { accountId: string; passwordHash: string; recoveryHash: string } | undefined;
  }
  registerPasswordAccount(email: string, passwordHash: string, recoveryHash: string, name?: string, invitationHash?: string, avatar?: Buffer): CloudAccount {
    return this.accounts.provision({ provider: "password", issuer: "urn:agentbot:accounts", subject: randomUUID(), email, emailVerified: false, name }, invitationHash, { passwordHash, recoveryHash, avatar });
  }
  recoverPasswordAccount(username: string, recoveryHash: string, passwordHash: string, nextRecoveryHash: string): string | undefined {
    return this.db.transaction(() => {
      const record = this.passwordAccount(username);
      if (!record || record.recoveryHash !== recoveryHash) return;
      this.db.prepare("UPDATE password_credentials SET password_hash = ?, recovery_hash = ? WHERE account_id = ? AND recovery_hash = ?")
        .run(passwordHash, nextRecoveryHash, record.accountId, recoveryHash);
      this.db.prepare("DELETE FROM cloud_sessions WHERE account_id = ?").run(record.accountId);
      this.audit("account.recovered", record.accountId);
      return record.accountId;
    }).immediate();
  }
  account(issuer: string, subject: string, name: string): CloudAccount {
    return this.db.transaction(() => {
      const provider = issuer === "urn:agentbot:accounts" ? "password" : "oidc";
      const existing = this.accounts.byIdentity(provider, issuer, subject), id = existing?.id ?? randomUUID();
      if (existing) this.db.prepare("UPDATE cloud_accounts SET name = ? WHERE id = ?").run(name.slice(0, 200), id);
      else {
        this.db.prepare("INSERT INTO cloud_accounts (id, name, created_at) VALUES (?, ?, ?)").run(id, name.slice(0, 200), Date.now());
        this.db.prepare("INSERT INTO account_identities VALUES (?, ?, ?, ?, ?)").run(provider, issuer, subject, id, Date.now());
      }
      return this.accounts.byId(id)!;
    })();
  }
  createSession(accountId: string, now = Date.now()): { token: string; expiresAt: number } {
    if (!this.accounts.active(accountId)) throw new HttpError(403, "Account is disabled.");
    const token = opaqueToken(), expiresAt = now + CLOUD_SESSION_IDLE_MS;
    this.db.prepare("INSERT INTO cloud_sessions VALUES (?, ?, ?)").run(tokenHash(token), accountId, expiresAt);
    this.audit("session.created", accountId);
    return { token, expiresAt };
  }
  session(token: string, now = Date.now()): CloudSession | undefined {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return;
    return this.db.prepare("SELECT account_id AS accountId, expires_at AS expiresAt FROM cloud_sessions JOIN cloud_accounts ON cloud_accounts.id = account_id WHERE token_hash = ? AND expires_at > ? AND disabled_at IS NULL")
      .get(tokenHash(token), now) as CloudSession | undefined;
  }
  revokeSession(token: string): void { this.db.prepare("DELETE FROM cloud_sessions WHERE token_hash = ?").run(tokenHash(token)); }
  refreshSession(token: string, now = Date.now()): CloudSession | undefined {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return;
    return this.db.prepare("UPDATE cloud_sessions SET expires_at = MAX(expires_at, ?) WHERE token_hash = ? AND expires_at > ? AND EXISTS (SELECT 1 FROM cloud_accounts WHERE id = account_id AND disabled_at IS NULL) RETURNING account_id AS accountId, expires_at AS expiresAt")
      .get(now + CLOUD_SESSION_IDLE_MS, tokenHash(token), now) as CloudSession | undefined;
  }
  beginLogin(transaction: LoginTransaction): void {
    this.db.prepare("INSERT INTO oidc_transactions (state_hash, binding_hash, verifier, nonce, expires_at, invitation_hash, link_account_id, link_session_hash) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(tokenHash(transaction.state), tokenHash(transaction.binding), transaction.verifier, transaction.nonce, transaction.expiresAt, transaction.invitationHash ?? null, transaction.linkAccountId ?? null, transaction.linkSessionHash ?? null);
  }
  consumeLogin(state: string, binding: string, now = Date.now()): Omit<LoginTransaction, "state" | "binding"> | undefined {
    return this.db.prepare("DELETE FROM oidc_transactions WHERE state_hash = ? AND binding_hash = ? AND expires_at > ? RETURNING verifier, nonce, expires_at AS expiresAt, invitation_hash AS invitationHash, link_account_id AS linkAccountId, link_session_hash AS linkSessionHash")
      .get(tokenHash(state), tokenHash(binding), now) as Omit<LoginTransaction, "state" | "binding"> | undefined;
  }
  createPairing(input: Pick<PairingRecord, "publicKey" | "thumbprint" | "profileId" | "name">, now = Date.now()) {
    const deviceCode = opaqueToken(), userCode = randomBytes(5).toString("hex").toUpperCase(), expiresAt = now + 5 * 60_000;
    if (this.db.prepare("SELECT 1 FROM cloud_devices WHERE thumbprint = ?").get(input.thumbprint)) throw new Error("This key is already registered. Generate a new key to enroll again.");
    this.db.prepare("INSERT INTO device_pairings VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL)")
      .run(tokenHash(deviceCode), userCode, input.publicKey, input.thumbprint, input.profileId, input.name, expiresAt);
    return { deviceCode, userCode, expiresAt };
  }
  pairingByUserCode(code: string, now = Date.now()): PairingRecord | undefined {
    return this.db.prepare("SELECT " + pairingColumns + " FROM device_pairings WHERE user_code = ? AND expires_at > ? AND consumed_at IS NULL").get(code, now) as PairingRecord | undefined;
  }
  pairing(deviceCode: string, now = Date.now()): PairingRecord | undefined {
    return this.db.prepare("SELECT " + pairingColumns + " FROM device_pairings WHERE code_hash = ? AND expires_at > ? AND consumed_at IS NULL").get(tokenHash(deviceCode), now) as PairingRecord | undefined;
  }
  approvePairing(code: string, accountId: string, thumbprint: string, now = Date.now()): boolean {
    return this.db.transaction(() => {
      const changed = this.db.prepare("UPDATE device_pairings SET approved_by = ? WHERE user_code = ? AND thumbprint = ? AND expires_at > ? AND approved_by IS NULL AND consumed_at IS NULL")
        .run(accountId, code, thumbprint, now).changes;
      if (changed) this.audit("device.approved", accountId, thumbprint);
      return !!changed;
    })();
  }
  consumePairing(code: string, now = Date.now()): DeviceRecord | undefined {
    return this.db.transaction(() => {
      const pairing = this.pairing(code, now);
      if (!pairing?.approvedBy) return;
      const record: DeviceRecord = { id: randomUUID(), accountId: pairing.approvedBy, profileId: pairing.profileId,
        name: pairing.name, publicKey: pairing.publicKey, thumbprint: pairing.thumbprint, revokedAt: null };
      this.db.prepare("INSERT INTO cloud_devices VALUES (?, ?, ?, ?, ?, ?, ?, NULL)")
        .run(record.id, record.accountId, record.profileId, record.name, record.publicKey, record.thumbprint, now);
      this.db.prepare("UPDATE device_pairings SET consumed_at = ? WHERE code_hash = ?").run(now, pairing.codeHash);
      this.audit("device.enrolled", record.accountId, record.id);
      return record;
    })();
  }
  device(id: string): DeviceRecord | undefined {
    return this.db.prepare("SELECT " + deviceColumns + " FROM cloud_devices WHERE id = ?").get(id) as DeviceRecord | undefined;
  }
  devices(accountId: string): Array<Omit<DeviceRecord, "publicKey" | "accountId">> {
    return this.db.prepare("SELECT id, profile_id AS profileId, name, thumbprint, revoked_at AS revokedAt FROM cloud_devices WHERE account_id = ? ORDER BY created_at").all(accountId) as DeviceRecord[];
  }
  revokeDevice(id: string, accountId: string, now = Date.now()): boolean {
    return this.db.transaction(() => {
      const changed = this.db.prepare("UPDATE cloud_devices SET revoked_at = ? WHERE id = ? AND account_id = ? AND revoked_at IS NULL").run(now, id, accountId).changes;
      if (changed) this.audit("device.revoked", accountId, id);
      return !!changed;
    })();
  }
  prune(now = Date.now()): void {
    this.db.transaction(() => {
      this.db.prepare("DELETE FROM cloud_sessions WHERE expires_at <= ?").run(now);
      this.db.prepare("DELETE FROM oidc_transactions WHERE expires_at <= ?").run(now);
      this.db.prepare("DELETE FROM device_pairings WHERE expires_at <= ?").run(now);
      this.db.prepare("DELETE FROM native_logins WHERE expires_at <= ?").run(now);
      this.db.prepare("DELETE FROM device_authorizations WHERE expires_at <= ?").run(now - 5 * 60_000);
      this.db.prepare("DELETE FROM cloud_audit WHERE at < ?").run(now - 90 * 24 * 60 * 60_000);
    })();
  }
  private audit(action: string, accountId?: string, resourceId?: string): void {
    this.db.prepare("INSERT INTO cloud_audit (at, account_id, action, resource_id) VALUES (?, ?, ?, ?)").run(Date.now(), accountId ?? null, action, resourceId ?? null);
  }
}
