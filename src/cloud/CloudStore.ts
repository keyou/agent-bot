import { DesktopSessions } from "./DesktopSessions.js";
import { migrateCloudDatabase } from "./migrations.js";
import { assignPublicId, deviceColumns, registerDevice } from "./PublicIds.js";
import { WishStore } from "./WishStore.js";
import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { createPrivateKey, randomBytes, randomUUID } from "node:crypto";
import { cloudSigner } from "../protocol/CloudIdentity.js";
import { NativeLoginStore } from "./NativeLoginStore.js";
import { opaqueToken, tokenHash } from "./CloudTokens.js";
import { AccountRegistry, type AccountProfile } from "./AccountRegistry.js";
import { HttpError } from "./HttpSecurity.js";
import { InvitationCodeVault } from "./InvitationCodeVault.js";
export { opaqueToken, tokenHash } from "./CloudTokens.js";

export type CloudAccount = AccountProfile;
export const CLOUD_SESSION_IDLE_MS = 30 * 24 * 60 * 60_000;
const LOGIN_HISTORY_MS = 90 * 24 * 60 * 60_000;
export interface LoginDetails {
  client: string; maskedIp: string | null; method: "password" | "oidc" | "register" | "recover"; host: string;
}
interface LoginRecord {
  id: string; createdAt: number | null; lastActiveAt: number | null;
  client: string | null; maskedIp: string | null; method: LoginDetails["method"] | "desktop" | null; host: string | null;
  isCurrent: number; active: number;
}
export interface CloudSession { accountId: string; expiresAt: number }
export interface LoginTransaction { state: string; binding: string; verifier: string; nonce: string; expiresAt: number; invitationHash?: string; linkAccountId?: string; linkSessionHash?: string }
export interface DeviceRecord { id: string; deviceNumber: string; accountId: string; userNumber: string; profileId: string; profileNumber: string; name: string; publicKey: string; thumbprint: string; revokedAt: number | null }
export interface PairingRecord { codeHash: string; userCode: string; publicKey: string; thumbprint: string; profileId: string; name: string; expiresAt: number; approvedBy: string | null; consumedAt: number | null }
const pairingColumns = "code_hash AS codeHash, user_code AS userCode, public_key AS publicKey, thumbprint, profile_id AS profileId, name, expires_at AS expiresAt, approved_by AS approvedBy, consumed_at AS consumedAt";

export class CloudStore {
  private readonly db: Database.Database;
  readonly desktop: DesktopSessions;
  readonly nativeLogins: NativeLoginStore;
  readonly accounts: AccountRegistry;
  readonly wishes: WishStore;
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
    this.desktop = new DesktopSessions(this.db, this.nativeLogins);
    this.accounts = new AccountRegistry(this.db, this.invitationCodes);
    this.wishes = new WishStore(this.db);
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
        assignPublicId(this.db, "user", id);
        this.db.prepare("INSERT INTO account_identities VALUES (?, ?, ?, ?, ?)").run(provider, issuer, subject, id, Date.now());
      }
      return this.accounts.byId(id)!;
    })();
  }
  serverSigner(origins: string[]) {
    const row = this.db.prepare("SELECT signing_key FROM cloud_identity WHERE id = 1").get() as { signing_key: Buffer };
    return cloudSigner(createPrivateKey({ key: row.signing_key, type: "pkcs8", format: "der" }), origins);
  }
  createSession(accountId: string, now = Date.now(), login?: LoginDetails): { token: string; expiresAt: number } {
    if (!this.accounts.active(accountId)) throw new HttpError(403, "Account is disabled.");
    const token = opaqueToken(), expiresAt = now + CLOUD_SESSION_IDLE_MS;
    const hash = tokenHash(token);
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO cloud_sessions VALUES (?, ?, ?)").run(hash, accountId, expiresAt);
      this.db.prepare(`INSERT INTO browser_logins (account_id, session_hash, created_at, last_active_at, client, masked_ip, method, host)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(accountId, hash, now, now, login?.client ?? null, login?.maskedIp ?? null, login?.method ?? null, login?.host ?? null);
      this.audit("session.created", accountId);
    }).immediate();
    return { token, expiresAt };
  }
  session(token: string, now = Date.now()): CloudSession | undefined {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return;
    return this.db.prepare("SELECT account_id AS accountId, expires_at AS expiresAt FROM cloud_sessions JOIN cloud_accounts ON cloud_accounts.id = account_id WHERE token_hash = ? AND expires_at > ? AND disabled_at IS NULL")
      .get(tokenHash(token), now) as CloudSession | undefined;
  }
  revokeSession(token: string): void { this.db.prepare("DELETE FROM cloud_sessions WHERE token_hash = ?").run(tokenHash(token)); }
  // A local Workspace can check liveness, never authenticate or extend the session.
  issueLoginState(token: string, origin: string): string {
    const state = opaqueToken();
    this.db.prepare(`INSERT INTO browser_login_states (session_hash, origin, state_hash) VALUES (?, ?, ?)
      ON CONFLICT(session_hash, origin) DO UPDATE SET state_hash = excluded.state_hash`)
      .run(tokenHash(token), origin, tokenHash(state));
    return state;
  }
  loginStateActive(state: string, origin: string): boolean {
    return !!this.db.prepare(`SELECT 1 FROM browser_login_states b
      JOIN cloud_sessions s ON s.token_hash = b.session_hash JOIN cloud_accounts a ON a.id = s.account_id
      WHERE b.state_hash = ? AND b.origin = ? AND s.expires_at > ? AND a.disabled_at IS NULL`)
      .get(tokenHash(state), origin, Date.now());
  }
  browserLogins(accountId: string, token: string, view: "active" | "history", offset: number, now = Date.now()) {
    const limit = 10;
    const filter = view === "active" ? "s.expires_at > @now" : "l.created_at >= @since";
    const order = view === "active" ? "isCurrent DESC, l.last_active_at DESC" : "l.created_at DESC";
    const rows = this.db.prepare(`SELECT l.id, l.created_at AS createdAt, l.last_active_at AS lastActiveAt,
      l.client, l.masked_ip AS maskedIp, l.method, l.host, l.session_hash IS @current AS isCurrent,
      COALESCE(s.expires_at > @now, 0) AS active
      FROM browser_logins l LEFT JOIN cloud_sessions s ON s.token_hash = l.session_hash AND s.account_id = l.account_id
      WHERE l.account_id = @account AND ${filter} ORDER BY ${order}, l.id LIMIT @size OFFSET @offset`)
      .all({ account: accountId, now, since: now - LOGIN_HISTORY_MS, current: tokenHash(token), size: limit + 1, offset }) as LoginRecord[];
    return { items: rows.slice(0, limit).map(({ isCurrent, active, ...item }) => ({ ...item, current: !!isCurrent, active: !!active })),
      offset, limit, hasMore: rows.length > limit };
  }
  revokeBrowserLogin(accountId: string, token: string, id: string, now = Date.now()) {
    return this.db.transaction(() => {
      const removed = this.db.prepare(`DELETE FROM cloud_sessions WHERE account_id = ? AND expires_at > ? AND token_hash <> ?
        AND token_hash = (SELECT session_hash FROM browser_logins WHERE account_id = ? AND id = ?)
        RETURNING token_hash AS sessionHash, expires_at AS expiresAt`)
        .get(accountId, now, tokenHash(token), accountId, id) as { sessionHash: string; expiresAt: number } | undefined;
      if (removed) this.audit("session.revoked", accountId, id);
      return removed;
    }).immediate();
  }
  refreshSession(token: string, now = Date.now()): CloudSession | undefined {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return;
    const hash = tokenHash(token);
    return this.db.transaction(() => {
      const session = this.db.prepare("UPDATE cloud_sessions SET expires_at = MAX(expires_at, ?) WHERE token_hash = ? AND expires_at > ? AND EXISTS (SELECT 1 FROM cloud_accounts WHERE id = account_id AND disabled_at IS NULL) RETURNING account_id AS accountId, expires_at AS expiresAt")
        .get(now + CLOUD_SESSION_IDLE_MS, hash, now) as CloudSession | undefined;
      if (session) this.db.prepare("UPDATE browser_logins SET last_active_at = ? WHERE session_hash = ?").run(now, hash);
      return session;
    }).immediate();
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
      const record = registerDevice(this.db, { accountId: pairing.approvedBy, profileId: pairing.profileId,
        name: pairing.name, publicKey: pairing.publicKey, thumbprint: pairing.thumbprint }, now);
      this.db.prepare("UPDATE device_pairings SET consumed_at = ? WHERE code_hash = ?").run(now, pairing.codeHash);
      this.audit("device.enrolled", record.accountId, record.id);
      return record;
    })();
  }
  device(id: string): DeviceRecord | undefined {
    return this.db.prepare("SELECT " + deviceColumns + " FROM cloud_device_directory WHERE id = ?").get(id) as DeviceRecord | undefined;
  }
  devices(accountId: string): Array<Omit<DeviceRecord, "publicKey" | "accountId" | "userNumber">> {
    return this.db.prepare("SELECT id, device_number AS deviceNumber, profile_id AS profileId, profile_number AS profileNumber, name, thumbprint, revoked_at AS revokedAt FROM cloud_device_directory WHERE account_id = ? ORDER BY created_at").all(accountId) as DeviceRecord[];
  }
  workspaceDevice(accountId: string, device: string, profile: string) {
    const column = /^D\d{8}$/u.test(device) ? "device_number" : "id";
    const row = this.db.prepare(`SELECT id, device_number AS deviceNumber, profile_id AS profileId, profile_number AS profileNumber, name FROM cloud_device_directory
      WHERE account_id = ? AND ${column} = ? AND revoked_at IS NULL`).get(accountId, device) as Pick<DeviceRecord, "id" | "deviceNumber" | "profileId" | "profileNumber" | "name"> | undefined;
    if (row && (profile === row.profileNumber || profile === row.profileId)) return row;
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
      this.db.prepare("DELETE FROM desktop_codes WHERE expires_at <= ?").run(now);
      this.db.prepare("DELETE FROM cloud_sessions WHERE expires_at <= ?").run(now);
      this.db.prepare("DELETE FROM browser_logins WHERE session_hash IS NULL AND (created_at IS NULL OR created_at < ?)").run(now - LOGIN_HISTORY_MS);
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
