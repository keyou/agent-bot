import type Database from "better-sqlite3";
import { assignPublicId } from "./PublicIds.js";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { opaqueToken, tokenHash } from "./CloudTokens.js";
import { HttpError } from "./HttpSecurity.js";
import { displayNameSchema, emailSchema } from "./EmailIdentity.js";
import type { InvitationCodeVault } from "./InvitationCodeVault.js";

export const registrationPolicySchema = z.object({ registration: z.enum(["open", "closed"]), invitations: z.boolean(), maintenance: z.boolean() }).strict();
export type RegistrationPolicy = z.infer<typeof registrationPolicySchema>;
export interface AccountEmail { email: string; verified: boolean; primary: boolean; loginEnabled: boolean; createdAt: number }
export interface AccountIdentity { provider: string; issuer: string; subject: string; createdAt: number }
export interface AccountProfile { id: string; userNumber: string; name: string; email: string | null; emailVerified: boolean; emails: AccountEmail[]; identities: AccountIdentity[]; hasAvatar: boolean; disabledAt: number | null; createdAt: number }
export interface ExternalIdentity { provider: string; issuer: string; subject: string; email?: string; emailVerified?: boolean; name?: string }
export const profileColumns = "id, (SELECT public_id FROM cloud_public_ids WHERE kind='user' AND original_id=cloud_accounts.id) AS userNumber, name, (avatar IS NOT NULL) AS hasAvatar, disabled_at AS disabledAt, created_at AS createdAt";
const identitySchema = z.object({ provider: z.string().min(1).max(100), issuer: z.string().min(1).max(2048), subject: z.string().min(1).max(2048) });

export class AccountRegistry {
  constructor(private readonly db: Database.Database, private readonly invitationCodes: InvitationCodeVault) {}
  initializePolicy(registration: "open" | "closed", invitations = false): void {
    this.db.prepare("INSERT OR IGNORE INTO registration_policy (id, registration, invitations) VALUES (1, ?, ?)").run(registration, +invitations);
  }
  policy(): RegistrationPolicy {
    const row = this.db.prepare("SELECT registration, invitations, maintenance FROM registration_policy WHERE id = 1").get() as RegistrationPolicy | undefined;
    return row ? { ...row, invitations: !!row.invitations, maintenance: !!row.maintenance } : { registration: "open", invitations: false, maintenance: false };
  }
  setPolicy(input: RegistrationPolicy, actor: string): void {
    const policy = registrationPolicySchema.parse(input);
    this.db.transaction(() => {
      this.db.prepare("INSERT INTO registration_policy VALUES (1, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET registration=excluded.registration, invitations=excluded.invitations, maintenance=excluded.maintenance").run(policy.registration, +policy.invitations, +policy.maintenance);
      this.audit("admin.policy.updated", null, JSON.stringify(policy), actor);
    }).immediate();
  }
  byId(id: string): AccountProfile | undefined {
    const row = this.db.prepare("SELECT " + profileColumns + " FROM cloud_accounts WHERE id = ?").get(id) as Omit<AccountProfile, "email" | "emailVerified" | "emails" | "identities"> | undefined;
    if (!row) return;
    const emails = (this.db.prepare("SELECT email, verified, is_primary AS 'primary', login_enabled AS loginEnabled, created_at AS createdAt FROM account_emails WHERE account_id = ? ORDER BY is_primary DESC, created_at, email").all(id) as AccountEmail[])
      .map(email => ({ ...email, verified: !!email.verified, primary: !!email.primary, loginEnabled: !!email.loginEnabled }));
    const identities = this.db.prepare("SELECT provider, issuer, subject, created_at AS createdAt FROM account_identities WHERE account_id = ? ORDER BY created_at, provider, issuer, subject").all(id) as AccountIdentity[];
    const primary = emails.find(email => email.primary);
    return { ...row, hasAvatar: !!row.hasAvatar, emails, identities, email: primary?.email ?? null, emailVerified: primary?.verified ?? false };
  }
  active(id: string): boolean { const account = this.byId(id); return !!account && account.disabledAt === null; }
  hasPassword(id: string): boolean { return !!this.db.prepare("SELECT 1 FROM password_credentials WHERE account_id = ?").get(id); }
  byIdentity(provider: string, issuer: string, subject: string): AccountProfile | undefined {
    const row = this.db.prepare("SELECT account_id AS id FROM account_identities WHERE provider = ? AND issuer = ? AND subject = ?").get(provider, issuer, subject) as { id: string } | undefined;
    return row ? this.byId(row.id) : undefined;
  }
  assertRegistration(invitationHash?: string, now = Date.now()): void {
    const policy = this.policy();
    if (policy.maintenance || policy.registration !== "open") throw new HttpError(403, "账号注册暂未开放。");
    if (policy.invitations && !invitationHash) throw new HttpError(400, "注册需要邀请码。");
    if (invitationHash && !this.db.prepare("SELECT 1 FROM account_invitations WHERE (token_hash = ? OR display_token_hash = ?) AND used_count < max_uses AND revoked_at IS NULL AND expires_at > ?").get(invitationHash, invitationHash, now)) throw new HttpError(400, "邀请码无效、已过期或名额已用完。");
  }
  provision(identity: ExternalIdentity, invitationHash?: string, credentials?: { passwordHash: string; recoveryHash: string; avatar?: Buffer }): AccountProfile {
    return this.db.transaction(() => {
      identitySchema.parse(identity);
      const existing = this.byIdentity(identity.provider, identity.issuer, identity.subject);
      if (existing) { if (!this.active(existing.id)) throw new HttpError(403, "账号已被停用。"); return existing; }
      this.assertRegistration(invitationHash);
      if (identity.email && identity.provider !== "password" && !identity.emailVerified) throw new HttpError(403, "第三方注册必须提供已验证的邮箱。");
      const email = identity.email ? emailSchema.parse(identity.email) : undefined;
      if (credentials && !email) throw new HttpError(400, "密码注册需要邮箱。");
      const name = displayNameSchema.parse(identity.name || email?.split("@")[0] || "用户");
      const id = randomUUID(), now = Date.now();
      this.db.prepare("INSERT INTO cloud_accounts (id, name, avatar, created_at) VALUES (?, ?, ?, ?)").run(id, name, credentials?.avatar ?? null, now);
      assignPublicId(this.db, "user", id);
      this.db.prepare("INSERT INTO account_identities VALUES (?, ?, ?, ?, ?)").run(identity.provider, identity.issuer, identity.subject, id, now);
      if (email) this.attachEmail(id, email, !!identity.emailVerified, !!credentials);
      if (credentials) this.db.prepare("INSERT INTO password_credentials VALUES (?, ?, ?, ?)").run(id, credentials.passwordHash, credentials.recoveryHash, now);
      if (invitationHash) {
        const invitation = this.db.prepare("UPDATE account_invitations SET used_count = used_count + 1 WHERE (token_hash = ? OR display_token_hash = ?) AND used_count < max_uses AND revoked_at IS NULL AND expires_at > ? RETURNING id").get(invitationHash, invitationHash, now) as { id: string } | undefined;
        if (!invitation) throw new HttpError(400, "邀请码已失效。");
        this.db.prepare("INSERT INTO invitation_registrations VALUES (?, ?, ?)").run(id, invitation.id, now);
      }
      this.audit("account.registered", id); return this.byId(id)!;
    }).immediate();
  }
  /** Only call after the provider has authenticated this subject and verified its email. */
  linkIdentity(accountId: string, identity: ExternalIdentity): AccountProfile {
    return this.db.transaction(() => {
      identitySchema.parse(identity);
      if (!this.active(accountId)) throw new HttpError(403, "账号不可用。");
      if (identity.provider === "password") throw new HttpError(400, "密码凭据需要通过账号设置管理。");
      if (identity.email && !identity.emailVerified) throw new HttpError(403, "关联邮箱必须经过身份服务验证。");
      const existing = this.byIdentity(identity.provider, identity.issuer, identity.subject);
      if (existing && existing.id !== accountId) throw new HttpError(409, "该身份已关联其他账号。请登录原账号。");
      if (identity.email) this.attachEmail(accountId, identity.email, true, false);
      if (!existing) {
        this.db.prepare("INSERT INTO account_identities VALUES (?, ?, ?, ?, ?)").run(identity.provider, identity.issuer, identity.subject, accountId, Date.now());
        this.audit("account.identity.linked", accountId, identity.provider);
      }
      return this.byId(accountId)!;
    }).immediate();
  }
  setPrimaryEmail(accountId: string, input: string): void {
    const email = emailSchema.parse(input);
    this.db.transaction(() => {
      if (!this.active(accountId)) throw new HttpError(403, "账号不可用。");
      const target = this.db.prepare("SELECT verified, is_primary AS isPrimary FROM account_emails WHERE account_id = ? AND email = ?").get(accountId, email) as { verified: number; isPrimary: number } | undefined;
      if (!target) throw new HttpError(404, "邮箱未关联到当前账号。");
      if (target.isPrimary) return;
      if (!target.verified) throw new HttpError(400, "请先验证新主邮箱的所有权。");
      const password = this.hasPassword(accountId);
      this.db.prepare("UPDATE account_emails SET is_primary = 0 WHERE account_id = ?").run(accountId);
      this.db.prepare("UPDATE account_emails SET login_enabled = 0 WHERE account_id = ?").run(accountId);
      this.db.prepare("UPDATE account_emails SET is_primary = 1, login_enabled = ? WHERE account_id = ? AND email = ?").run(+password, accountId, email);
      this.audit("account.email.primary", accountId, email);
    }).immediate();
  }
  migrateLocalPassword(issuer: string, subject: string, email: string, passwordHash: string, recoveryHash: string): { accountId: string; changed: boolean } | undefined {
    return this.db.transaction(() => {
      const account = this.byIdentity("oidc", issuer, subject);
      if (!account) return;
      const changed = !this.hasPassword(account.id);
      if (changed) {
        const normalized = emailSchema.parse(email);
        this.attachEmail(account.id, normalized, false, false);
        this.db.prepare("UPDATE account_emails SET is_primary = 0, login_enabled = 0 WHERE account_id = ?").run(account.id);
        this.db.prepare("UPDATE account_emails SET is_primary = 1, login_enabled = 1 WHERE account_id = ? AND email = ?").run(account.id, normalized);
        this.db.prepare("INSERT INTO password_credentials VALUES (?, ?, ?, ?)").run(account.id, passwordHash, recoveryHash, Date.now());
        this.db.prepare("INSERT INTO account_identities VALUES ('password', 'urn:agentbot:accounts', ?, ?, ?)").run(randomUUID(), account.id, Date.now());
      }
      this.db.prepare("DELETE FROM account_identities WHERE provider = 'oidc' AND issuer = ? AND subject = ? AND account_id = ?").run(issuer, subject, account.id);
      this.audit("account.local-password.migrated", account.id);
      return { accountId: account.id, changed };
    }).immediate();
  }
  private attachEmail(accountId: string, input: string, verified: boolean, loginEnabled: boolean): void {
    const email = emailSchema.parse(input);
    const owner = this.db.prepare("SELECT account_id AS id FROM account_emails WHERE email = ?").get(email) as { id: string } | undefined;
    if (owner && owner.id !== accountId) throw new HttpError(409, "该邮箱已被使用，请登录原账号。");
    const primary = !this.db.prepare("SELECT 1 FROM account_emails WHERE account_id = ? AND is_primary = 1").get(accountId);
    this.db.prepare("INSERT INTO account_emails VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(email) DO UPDATE SET verified = MAX(verified, excluded.verified), login_enabled = MAX(login_enabled, excluded.login_enabled)")
      .run(email, accountId, +verified, +primary, +loginEnabled, Date.now());
  }
  invitation(creator: string | null, actor?: string): { id: string; code: string; expiresAt: number; maxUses: number; usedCount: number } {
    return this.db.transaction(() => {
      if (creator && !this.active(creator)) throw new HttpError(403, "账号不可用。");
      const id = randomUUID(), code = opaqueToken(), now = Date.now(), expiresAt = now + 7 * 86400_000;
      const maxUses = 100;
      this.db.prepare("INSERT INTO account_invitations (id, token_hash, created_by, admin_actor, created_at, expires_at, max_uses, code_cipher) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(id, tokenHash(code), creator, actor ?? null, now, expiresAt, maxUses, this.invitationCodes.encrypt(id, code));
      this.audit("invitation.created", creator, id, actor); return { id, code, expiresAt, maxUses, usedCount: 0 };
    }).immediate();
  }
  invitationLink(id: string, actor: string): { id: string; code: string; expiresAt: number; maxUses: number; usedCount: number; revokedAt: number | null; legacy: boolean } {
    return this.db.transaction(() => {
      const row = this.db.prepare("SELECT code_cipher AS cipher, display_token_hash AS displayHash, expires_at AS expiresAt, max_uses AS maxUses, used_count AS usedCount, revoked_at AS revokedAt FROM account_invitations WHERE id = ?").get(id) as
        { cipher: string | null; displayHash: string | null; expiresAt: number; maxUses: number; usedCount: number; revokedAt: number | null } | undefined;
      if (!row) throw new HttpError(404, "邀请码不存在。");
      const code = row.cipher ? this.invitationCodes.decrypt(id, row.cipher) : opaqueToken();
      // Old codes cannot be recovered from a hash. Keep accepting the original
      // alongside one persistent replacement, sharing this record's quota.
      if (!row.cipher) this.db.prepare("UPDATE account_invitations SET code_cipher = ?, display_token_hash = ? WHERE id = ?").run(this.invitationCodes.encrypt(id, code), tokenHash(code), id);
      this.audit("admin.invitation.viewed", null, id, actor);
      return { id, code, expiresAt: row.expiresAt, maxUses: row.maxUses, usedCount: row.usedCount, revokedAt: row.revokedAt, legacy: !row.cipher || row.displayHash !== null };
    }).immediate();
  }
  revokeInvitation(id: string, actor: string): void {
    this.db.transaction(() => {
      if (!this.db.prepare("UPDATE account_invitations SET revoked_at = ? WHERE id = ? AND used_count < max_uses AND revoked_at IS NULL").run(Date.now(), id).changes) throw new HttpError(404, "邀请码不存在或已失效。");
      this.audit("admin.invitation.revoked", null, id, actor);
    }).immediate();
  }
  updateProfile(id: string, name: string, avatar?: Buffer | null): void {
    if (!this.active(id)) throw new HttpError(403, "账号不可用。");
    this.db.transaction(() => {
      this.db.prepare("UPDATE cloud_accounts SET name = ? WHERE id = ?").run(displayNameSchema.parse(name), id);
      if (avatar !== undefined) this.db.prepare("UPDATE cloud_accounts SET avatar = ? WHERE id = ?").run(avatar, id);
      this.audit("account.profile.updated", id);
    }).immediate();
  }
  invitedUsers(creator: string, offset = 0): { items: Array<{ id: string; name: string; registeredAt: number; invitationId: string }>; total: number; offset: number; limit: number } {
    const from = " FROM invitation_registrations r JOIN account_invitations i ON i.id = r.invitation_id JOIN cloud_accounts a ON a.id = r.account_id WHERE i.created_by = ?";
    const items = this.db.prepare("SELECT a.id, a.name, r.registered_at AS registeredAt, i.id AS invitationId" + from + " ORDER BY r.registered_at DESC, a.id LIMIT 50 OFFSET ?").all(creator, offset) as Array<{ id: string; name: string; registeredAt: number; invitationId: string }>;
    const total = (this.db.prepare("SELECT COUNT(*) AS total" + from).get(creator) as { total: number }).total;
    return { items, total, offset, limit: 50 };
  }
  avatar(id: string): Buffer | undefined { return (this.db.prepare("SELECT avatar FROM cloud_accounts WHERE id = ?").get(id) as { avatar?: Buffer } | undefined)?.avatar ?? undefined; }
  revokeSessions(id: string, actor: string): void {
    this.db.transaction(() => { this.db.prepare("DELETE FROM cloud_sessions WHERE account_id = ?").run(id); this.audit("admin.sessions.revoked", id, null, actor); }).immediate();
  }
  setDisabled(id: string, disabled: boolean, actor: string): void {
    this.db.transaction(() => {
      if (!this.db.prepare("UPDATE cloud_accounts SET disabled_at = ? WHERE id = ?").run(disabled ? Date.now() : null, id).changes) throw new HttpError(404, "账号不存在。");
      if (disabled) this.db.prepare("DELETE FROM cloud_sessions WHERE account_id = ?").run(id);
      this.audit(disabled ? "admin.account.disabled" : "admin.account.enabled", id, null, actor);
    }).immediate();
  }
  assignLegacyEmail(id: string, email: string, actor: string): void {
    this.db.transaction(() => {
      if (!this.byId(id) || this.byId(id)!.emails.length) throw new HttpError(409, "只能为尚未设置邮箱的旧账号指定邮箱。");
      this.attachEmail(id, email, false, !!this.db.prepare("SELECT 1 FROM password_credentials WHERE account_id = ?").get(id));
      this.audit("admin.account.email.migrated", id, null, actor);
    }).immediate();
  }
  list(kind: "users" | "devices" | "invitations" | "audit", offset: number, search = ""): { items: unknown[]; total: number; offset: number; limit: number } {
    const tables = { users: "cloud_accounts", devices: "cloud_device_directory", invitations: "account_invitations", audit: "cloud_audit" };
    const columns = {
      users: profileColumns,
      devices: "id, device_number AS deviceNumber, account_id AS accountId, user_number AS userNumber, profile_id AS profileId, profile_number AS profileNumber, name, thumbprint, created_at AS createdAt, revoked_at AS revokedAt",
      invitations: `id, created_by AS createdBy, admin_actor AS adminActor, created_at AS createdAt, expires_at AS expiresAt, revoked_at AS revokedAt, max_uses AS maxUses, used_count AS usedCount,
        (SELECT public_id FROM cloud_public_ids WHERE kind='user' AND original_id=created_by) AS userNumber`,
      audit: `id, at, account_id AS accountId, action, resource_id AS resourceId, actor,
        (SELECT public_id FROM cloud_public_ids WHERE kind='user' AND original_id=account_id) AS userNumber,
        (SELECT public_id FROM cloud_public_ids WHERE kind='device' AND original_id=resource_id) AS deviceNumber`,
    };
    const where = kind === "users"
      ? " WHERE (name LIKE ? ESCAPE '!' OR EXISTS (SELECT 1 FROM account_emails WHERE account_id = cloud_accounts.id AND email LIKE ? ESCAPE '!') OR id = ? OR id IN (SELECT original_id FROM cloud_public_ids WHERE kind='user' AND public_id=?))"
      : kind === "devices" ? " WHERE (name LIKE ? ESCAPE '!' OR ? IN (account_id, user_number, id, device_number, profile_number, profile_id))" : "";
    const pattern = "%" + search.replace(/[!%_]/gu, "!$&") + "%";
    const params = kind === "users" ? [pattern, pattern, search, search] : kind === "devices" ? [pattern, search] : [];
    const order = kind === "audit" ? "id DESC" : "created_at DESC, id";
    const items = this.db.prepare("SELECT " + columns[kind] + " FROM " + tables[kind] + where + " ORDER BY " + order + " LIMIT 50 OFFSET ?").all(...params, offset);
    const total = (this.db.prepare("SELECT COUNT(*) AS n FROM " + tables[kind] + where).get(...params) as { n: number }).n;
    return { items: kind === "users" ? items.map(row => this.byId((row as { id: string }).id)!) : items, total, offset, limit: 50 };
  }
  audit(action: string, accountId: string | null = null, resourceId: string | null = null, actor?: string): void {
    this.db.prepare("INSERT INTO cloud_audit (at, account_id, action, resource_id, actor) VALUES (?, ?, ?, ?, ?)").run(Date.now(), accountId, action, resourceId, actor ?? null);
  }
}
