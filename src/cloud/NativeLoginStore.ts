import { randomUUID, createHash } from "node:crypto";
import type Database from "better-sqlite3";
import type { DeviceRecord } from "./CloudStore.js";
import { opaqueToken, tokenHash } from "./CloudTokens.js";

export interface DeviceAuthorizationRecord {
  requestHash: string; deviceCodeHash: string; publicKey: string; thumbprint: string; profileId: string; name: string;
  expiresAt: number; accountId: string | null; sessionHash: string | null; deniedAt: number | null;
  deviceId: string | null; lastPollAt: number | null; pollInterval: number;
  selectedFlow: "device" | "callback" | null; redirectUri: string | null; state: string | null; codeChallenge: string | null;
  codeHash: string | null; codeExpiresAt: number | null; grantHash: string | null; grantExpiresAt: number | null;
}
export type LoginPollResult = { status: "authorization_pending" | "slow_down"; interval: number }
  | { status: "access_denied" | "expired_token" }
  | { status: "authorized"; device: DeviceRecord };
const columns = `request_hash AS requestHash, device_code_hash AS deviceCodeHash, public_key AS publicKey,
  thumbprint, profile_id AS profileId, name, expires_at AS expiresAt, account_id AS accountId,
  session_hash AS sessionHash, denied_at AS deniedAt, device_id AS deviceId, last_poll_at AS lastPollAt, poll_interval AS pollInterval,
  selected_flow AS selectedFlow, redirect_uri AS redirectUri, state, code_challenge AS codeChallenge,
  code_hash AS codeHash, code_expires_at AS codeExpiresAt, grant_hash AS grantHash, grant_expires_at AS grantExpiresAt`;
export const pkceChallenge = (verifier: string): string => createHash("sha256").update(verifier).digest("base64url");

export class NativeLoginStore {
  constructor(private readonly db: Database.Database) {}
  create(input: Pick<DeviceAuthorizationRecord, "publicKey" | "thumbprint" | "profileId" | "name">
    & { callback?: { redirectUri: string; state: string; codeChallenge: string } }, now = Date.now()) {
    const requestId = opaqueToken(), deviceCode = opaqueToken(), expiresAt = now + 10 * 60_000;
    this.db.prepare(`INSERT INTO device_authorizations
      (request_hash, device_code_hash, public_key, thumbprint, profile_id, name, expires_at, redirect_uri, state, code_challenge)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(tokenHash(requestId), tokenHash(deviceCode), input.publicKey, input.thumbprint, input.profileId, input.name, expiresAt,
        input.callback?.redirectUri ?? null, input.callback?.state ?? null, input.callback?.codeChallenge ?? null);
    return { requestId, deviceCode, expiresAt, interval: 5 };
  }
  get(requestId: string): DeviceAuthorizationRecord | undefined {
    return this.db.prepare(`SELECT ${columns} FROM device_authorizations WHERE request_hash = ?`)
      .get(tokenHash(requestId)) as DeviceAuthorizationRecord | undefined;
  }
  authorize(requestId: string, accountId: string, sessionToken: string, allow: boolean, method: "device" | "callback" = "device", now = Date.now()): boolean | string {
    return this.db.transaction(() => {
      const row = this.get(requestId);
      if (!row || row.expiresAt <= now || row.accountId || row.deniedAt !== null || !this.session(tokenHash(sessionToken), accountId, now)
        || (method === "callback" && !row.redirectUri)) return false;
      let redirect: string | undefined;
      if (allow) {
        const code = method === "callback" ? opaqueToken() : null;
        this.db.prepare("UPDATE device_authorizations SET account_id = ?, session_hash = ?, selected_flow = ?, code_hash = ?, code_expires_at = ? WHERE request_hash = ?")
          .run(accountId, tokenHash(sessionToken), method, code ? tokenHash(code) : null, code ? Math.min(row.expiresAt, now + 60_000) : null, row.requestHash);
        if (code) {
          const target = new URL(row.redirectUri!); target.searchParams.set("state", row.state!); target.searchParams.set("code", code); redirect = target.href;
        }
      } else this.db.prepare("UPDATE device_authorizations SET denied_at = ? WHERE request_hash = ?").run(now, row.requestHash);
      this.db.prepare("INSERT INTO cloud_audit (at, account_id, action) VALUES (?, ?, ?)")
        .run(now, accountId, allow ? "device.login_approved" : "device.login_denied");
      return redirect ?? true;
    }).immediate();
  }
  poll(requestId: string, now = Date.now()): LoginPollResult {
    return this.db.transaction((): LoginPollResult => {
      const row = this.get(requestId);
      if (!row || row.expiresAt <= now) return { status: "expired_token" };
      if (row.deniedAt !== null) return { status: "access_denied" };
      if (row.accountId && !this.db.prepare("SELECT 1 FROM cloud_accounts WHERE id = ? AND disabled_at IS NULL").get(row.accountId)) return { status: "access_denied" };
      if (row.lastPollAt !== null && now - row.lastPollAt < row.pollInterval) {
        const interval = Math.min(row.pollInterval + 5000, 60_000);
        this.db.prepare("UPDATE device_authorizations SET poll_interval = ?, last_poll_at = ? WHERE request_hash = ?")
          .run(interval, now, row.requestHash);
        return { status: "slow_down", interval: interval / 1000 };
      }
      this.db.prepare("UPDATE device_authorizations SET last_poll_at = ? WHERE request_hash = ?").run(now, row.requestHash);
      if (row.deviceId) {
        const device = this.db.prepare(`SELECT id, account_id AS accountId, profile_id AS profileId, name,
          public_key AS publicKey, thumbprint, revoked_at AS revokedAt FROM cloud_devices WHERE id = ?`).get(row.deviceId) as DeviceRecord;
        return device.revokedAt === null ? { status: "authorized", device } : { status: "access_denied" };
      }
      if (!row.accountId) return { status: "authorization_pending", interval: row.pollInterval / 1000 };
      if (!this.session(row.sessionHash!, row.accountId, now)) return { status: "access_denied" };
      if (row.selectedFlow === "callback") return { status: "authorization_pending", interval: row.pollInterval / 1000 };
      return { status: "authorized", device: this.register(row, now) };
    }).immediate();
  }
  exchange(requestId: string, code: string, verifier: string, redirectUri: string, now = Date.now()) {
    return this.db.transaction(() => {
      const row = this.get(requestId);
      if (!row?.accountId || row.selectedFlow !== "callback" || row.expiresAt <= now || row.deniedAt !== null || row.deviceId
        || row.codeHash !== tokenHash(code) || !row.codeExpiresAt || row.codeExpiresAt <= now || row.codeChallenge !== pkceChallenge(verifier)
        || row.redirectUri !== redirectUri || row.grantHash || !this.session(row.sessionHash!, row.accountId, now)) return;
      const grant = opaqueToken(), expiresAt = Math.min(row.expiresAt, now + 5 * 60_000);
      this.db.prepare("UPDATE device_authorizations SET code_hash = NULL, grant_hash = ?, grant_expires_at = ? WHERE request_hash = ?")
        .run(tokenHash(grant), expiresAt, row.requestHash);
      return { grant, expiresAt, accountId: row.accountId };
    }).immediate();
  }
  complete(requestId: string, grant: string, now = Date.now()): DeviceRecord | undefined {
    return this.db.transaction(() => {
      const row = this.get(requestId);
      if (!row?.accountId || row.selectedFlow !== "callback" || row.expiresAt <= now || row.deniedAt !== null || row.deviceId
        || row.grantHash !== tokenHash(grant) || !row.grantExpiresAt || row.grantExpiresAt <= now
        || !this.session(row.sessionHash!, row.accountId, now)) return;
      const device = this.register(row, now);
      this.db.prepare("UPDATE device_authorizations SET grant_hash = NULL WHERE request_hash = ?").run(row.requestHash);
      return device;
    }).immediate();
  }
  cancel(requestId: string, now = Date.now()): string | undefined {
    return this.db.transaction(() => {
      const row = this.get(requestId);
      if (!row) return;
      this.db.prepare("UPDATE device_authorizations SET denied_at = ? WHERE request_hash = ?").run(now, row.requestHash);
      if (row.deviceId) {
        this.db.prepare("UPDATE cloud_devices SET revoked_at = COALESCE(revoked_at, ?) WHERE id = ?").run(now, row.deviceId);
        this.db.prepare("INSERT INTO cloud_audit (at, account_id, action, resource_id) VALUES (?, ?, 'device.login_cancelled', ?)")
          .run(now, row.accountId, row.deviceId);
      }
      return row.deviceId ?? undefined;
    }).immediate();
  }
  private session(hash: string, account: string, now: number): boolean {
    return !!this.db.prepare("SELECT 1 FROM cloud_sessions JOIN cloud_accounts ON cloud_accounts.id = account_id WHERE token_hash = ? AND account_id = ? AND expires_at > ? AND disabled_at IS NULL").get(hash, account, now);
  }
  private register(row: DeviceAuthorizationRecord, now: number): DeviceRecord {
    const device: DeviceRecord = { id: randomUUID(), accountId: row.accountId!, profileId: row.profileId, name: row.name,
      publicKey: row.publicKey, thumbprint: row.thumbprint, revokedAt: null };
    this.db.prepare("INSERT INTO cloud_devices VALUES (?, ?, ?, ?, ?, ?, ?, NULL)")
      .run(device.id, device.accountId, device.profileId, device.name, device.publicKey, device.thumbprint, now);
    this.db.prepare("UPDATE device_authorizations SET device_id = ? WHERE request_hash = ?").run(device.id, row.requestHash);
    this.db.prepare("INSERT INTO cloud_audit (at, account_id, action, resource_id) VALUES (?, ?, 'device.enrolled', ?)")
      .run(now, device.accountId, device.id);
    return device;
  }
}
