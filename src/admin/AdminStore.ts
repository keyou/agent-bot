import Database from "better-sqlite3";
import fs from "node:fs";
import path from "node:path";
import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from "node:crypto";
import { TOTP, Secret } from "otpauth";
import { opaqueToken, tokenHash } from "../cloud/CloudTokens.js";
import { DUMMY_PASSWORD_HASH, hashAccountPassword, verifyAccountPassword } from "../auth/PasswordHash.js";
import { HttpError } from "../cloud/HttpSecurity.js";

interface Administrator { id: string; email: string; passwordHash: string; totp: string; lastCounter: number }
export interface AdminSession { adminId: string; email: string; authenticatedAt: number; expiresAt: number }
const columns = "id, email, password_hash AS passwordHash, totp, last_counter AS lastCounter";
const totpFor = (secret: Secret, label: string) => new TOTP({ issuer: "AgentBot Admin", label, algorithm: "SHA1", digits: 6, period: 30, secret });

export class AdminStore {
  private readonly db: Database.Database;
  constructor(filename: string, private readonly encryptionKey: Buffer) {
    if (encryptionKey.length !== 32) throw new Error("Admin encryption key must contain 32 bytes.");
    if (filename !== ":memory:") { fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 }); fs.closeSync(fs.openSync(filename, "a", 0o600)); }
    this.db = new Database(filename);
    this.db.pragma("foreign_keys = ON"); this.db.pragma("journal_mode = WAL"); this.db.pragma("busy_timeout = 5000");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS admin_users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, totp TEXT NOT NULL, last_counter INTEGER NOT NULL DEFAULT -1, created_at INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS admin_recovery (token_hash TEXT PRIMARY KEY, admin_id TEXT NOT NULL REFERENCES admin_users(id));
      CREATE TABLE IF NOT EXISTS admin_sessions (token_hash TEXT PRIMARY KEY, admin_id TEXT NOT NULL REFERENCES admin_users(id), authenticated_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, touched_at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS admin_sessions_expiry ON admin_sessions(expires_at);
      CREATE TABLE IF NOT EXISTS admin_audit (id INTEGER PRIMARY KEY, at INTEGER NOT NULL, admin_id TEXT, action TEXT NOT NULL);
    `);
  }
  close(): void { this.db.close(); this.encryptionKey.fill(0); }
  async bootstrap(email: string): Promise<{ email: string; password: string; totpUri: string; recoveryCodes: string[] }> {
    if (this.db.prepare("SELECT 1 FROM admin_users LIMIT 1").get()) throw new Error("An administrator already exists. Bootstrap cannot replace credentials.");
    const id = randomUUID(), password = opaqueToken(), secret = new Secret({ size: 20 }), recoveryCodes = Array.from({ length: 8 }, () => opaqueToken());
    const passwordHash = await hashAccountPassword(password), totp = totpFor(secret, email);
    this.db.transaction(() => {
      if (this.db.prepare("SELECT 1 FROM admin_users LIMIT 1").get()) throw new Error("An administrator already exists.");
      this.db.prepare("INSERT INTO admin_users (id, email, password_hash, totp, created_at) VALUES (?, ?, ?, ?, ?)").run(id, email, passwordHash, this.encrypt(secret.base32, id), Date.now());
      for (const code of recoveryCodes) this.db.prepare("INSERT INTO admin_recovery VALUES (?, ?)").run(tokenHash(code), id);
      this.audit("administrator.bootstrapped", id);
    }).immediate();
    return { email, password, totpUri: totp.toString(), recoveryCodes };
  }
  async authenticate(email: string, password: string, code: string, now = Date.now()): Promise<string> {
    const user = this.db.prepare("SELECT " + columns + " FROM admin_users WHERE email = ?").get(email) as Administrator | undefined;
    const valid = await verifyAccountPassword(password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !valid) { this.audit("login.rejected", user?.id); throw new HttpError(401, "邮箱、密码或动态码不正确。"); }
    const totp = totpFor(Secret.fromBase32(this.decrypt(user.totp, user.id)), user.email);
    const delta = /^\d{6}$/u.test(code) ? totp.validate({ token: code, timestamp: now, window: 1 }) : null;
    const counter = delta === null ? -1 : Math.floor(now / 30_000) + delta;
    return this.db.transaction(() => {
      let accepted = false;
      if (counter >= 0) accepted = !!this.db.prepare("UPDATE admin_users SET last_counter = ? WHERE id = ? AND password_hash = ? AND last_counter < ?").run(counter, user.id, user.passwordHash, counter).changes;
      else if (/^[A-Za-z0-9_-]{43}$/u.test(code)) accepted = !!this.db.prepare("DELETE FROM admin_recovery WHERE admin_id = ? AND token_hash = ?").run(user.id, tokenHash(code)).changes;
      if (!accepted) { this.audit("login.mfa_rejected", user.id); return ""; }
      this.audit("login.accepted", user.id); return user.id;
    }).immediate() || (() => { throw new HttpError(401, "邮箱、密码或动态码不正确；已使用的动态码不能重用。"); })();
  }
  createSession(adminId: string, now = Date.now()): { token: string; expiresAt: number } {
    const token = opaqueToken(), expiresAt = now + 60 * 60_000;
    this.db.prepare("INSERT INTO admin_sessions VALUES (?, ?, ?, ?, ?)").run(tokenHash(token), adminId, now, expiresAt, now);
    return { token, expiresAt };
  }
  session(token: string, now = Date.now()): AdminSession | undefined {
    if (!/^[A-Za-z0-9_-]{43}$/u.test(token)) return;
    const session = this.db.prepare("SELECT admin_id AS adminId, email, authenticated_at AS authenticatedAt, expires_at AS expiresAt FROM admin_sessions JOIN admin_users ON admin_users.id = admin_id WHERE token_hash = ? AND expires_at > ? AND touched_at > ?").get(tokenHash(token), now, now - 20 * 60_000) as AdminSession | undefined;
    if (session) this.db.prepare("UPDATE admin_sessions SET touched_at = ? WHERE token_hash = ?").run(now, tokenHash(token));
    return session;
  }
  revokeSession(token: string): void { this.db.prepare("DELETE FROM admin_sessions WHERE token_hash = ?").run(tokenHash(token)); }
  prune(now = Date.now()): void {
    this.db.prepare("DELETE FROM admin_sessions WHERE expires_at <= ? OR touched_at <= ?").run(now, now - 20 * 60_000);
    this.db.prepare("DELETE FROM admin_audit WHERE at < ?").run(now - 90 * 86400_000);
  }
  audit(action: string, id?: string): void { this.db.prepare("INSERT INTO admin_audit (at, admin_id, action) VALUES (?, ?, ?)").run(Date.now(), id ?? null, action); }
  private encrypt(value: string, id: string): string {
    const nonce = randomBytes(12), cipher = createCipheriv("aes-256-gcm", this.encryptionKey, nonce); cipher.setAAD(Buffer.from(id));
    const bytes = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]); return [nonce, cipher.getAuthTag(), bytes].map(part => part.toString("base64url")).join(".");
  }
  private decrypt(value: string, id: string): string {
    const [nonce, tag, bytes] = value.split(".").map(part => Buffer.from(part, "base64url"));
    const cipher = createDecipheriv("aes-256-gcm", this.encryptionKey, nonce!); cipher.setAAD(Buffer.from(id)); cipher.setAuthTag(tag!);
    return Buffer.concat([cipher.update(bytes!), cipher.final()]).toString("utf8");
  }
}
