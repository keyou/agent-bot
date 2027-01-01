import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import type { IncomingMessage } from "node:http";
import { desktopAuthorization, desktopExchange } from "../protocol/DesktopContract.js";
import { HttpError } from "./HttpSecurity.js";
import { pkceChallenge, type NativeLoginStore } from "./NativeLoginStore.js";
import { opaqueToken, tokenHash } from "./CloudTokens.js";

const ACCESS = 10 * 60_000, LIFETIME = 30 * 24 * 3600_000;
type Session = { id: string; accountId: string; expiresAt: number };
const lookup = `SELECT d.id, s.account_id AS accountId, s.expires_at AS expiresAt
  FROM desktop_sessions d JOIN cloud_sessions s ON s.token_hash=d.session_hash
  JOIN cloud_accounts a ON a.id=s.account_id WHERE a.disabled_at IS NULL AND d.origin=? AND s.expires_at>?`;
const invalid = () => new HttpError(401, "Desktop authorization is invalid or expired.");

export function requireNativeRequest(request: IncomingMessage) {
  if (request.headers.cookie !== undefined || request.headers.origin !== undefined || request.headers["sec-fetch-site"] !== undefined) {
    throw new HttpError(403, "Desktop credentials require a native client.");
  }
}

// The stable session reference is never a valid browser token. Relay and browser-login
// revocation both address its digest, independently of access-token rotation.
export class DesktopSessions {
  constructor(private readonly db: Database.Database, private readonly devices: NativeLoginStore) {}

  authorize(origin: string, browserToken: string, value: unknown, now = Date.now()) {
    const input = desktopAuthorization.parse(value);
    const code = opaqueToken();
    this.db.prepare("INSERT INTO desktop_codes (code_hash,browser_hash,origin,redirect,challenge,expires_at,device_request_hash) VALUES(?,?,?,?,?,?,?)")
      .run(tokenHash(code), tokenHash(browserToken), origin, input.redirect_uri, input.code_challenge, now + 60_000,
        input.device_request ? tokenHash(input.device_request) : null);
    const url = new URL(input.redirect_uri);
    url.searchParams.set("code", code);
    url.searchParams.set("state", input.state);
    return { redirectUri: url.href };
  }

  authenticate(request: IncomingMessage, origin: string, now = Date.now()) {
    requireNativeRequest(request);
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(request.headers.authorization ?? "");
    if (!bearer) throw invalid();
    const row = this.db.prepare(lookup + " AND d.access_hash=? AND d.access_until>?")
      .get(origin, now, tokenHash(bearer[1]!), now) as Session | undefined;
    if (!row) throw invalid();
    return { token: "desktop:" + row.id, session: {accountId:row.accountId, expiresAt:row.expiresAt} };
  }

  async exchange(origin: string, input: unknown, revoke: (id: string, expiry: number, account: string) => Promise<void>, now = Date.now()) {
    const grant = desktopExchange.parse(input);
    const result = this.db.transaction(() => {
      const access = opaqueToken(), refresh = opaqueToken();
      let expiry = now + LIFETIME;
      if (grant.grant_type === "authorization_code") {
        const code = this.db.prepare(`SELECT s.account_id AS accountId, c.device_request_hash AS deviceHash FROM desktop_codes c
          JOIN cloud_sessions s ON s.token_hash=c.browser_hash JOIN cloud_accounts a ON s.account_id=a.id
          WHERE c.code_hash=? AND c.origin=? AND c.redirect=? AND c.challenge=? AND c.expires_at>? AND s.expires_at>? AND a.disabled_at IS NULL`)
          .get(tokenHash(grant.code), origin, grant.redirect_uri, pkceChallenge(grant.code_verifier), now, now) as {accountId:string; deviceHash:string|null} | undefined;
        if (!code || code.deviceHash !== (grant.device_request ? tokenHash(grant.device_request) : null)) throw invalid();
        this.db.prepare("DELETE FROM desktop_codes WHERE code_hash=?").run(tokenHash(grant.code));
        const id = randomUUID(), hash = tokenHash("desktop:" + id);
        this.db.prepare("INSERT INTO cloud_sessions VALUES (?,?,?)").run(hash, code.accountId, expiry);
        this.db.prepare(`INSERT INTO browser_logins (account_id,session_hash,created_at,last_active_at,client,method,host)
          VALUES (?,?,?,?,'AgentBot Desktop','desktop',?)`).run(code.accountId, hash, now, now, new URL(origin).host);
        this.db.prepare("INSERT INTO desktop_sessions VALUES (?,?,?,?,?,?)")
          .run(id, hash, origin, tokenHash(access), now + ACCESS, tokenHash(refresh));
        // Complete the same device request only after the desktop redeems its login code.
        if (grant.device_request && !this.devices.authorize(grant.device_request, code.accountId, "desktop:" + id, true, "device", now)) {
          throw new HttpError(409, "Device registration expired or was already approved.");
        }
      } else {
        const previous = tokenHash(grant.refresh_token);
        const session = this.db.prepare(lookup + " AND d.refresh_hash=?").get(origin, now, previous) as Session | undefined;
        if (!session) {
          const replay = this.db.prepare(lookup + " AND d.id=(SELECT session_id FROM desktop_spent WHERE hash=?)")
            .get(origin, now, previous) as Session | undefined;
          if (!replay) throw invalid();
          this.db.prepare("DELETE FROM cloud_sessions WHERE token_hash=?").run(tokenHash("desktop:" + replay.id));
          return { replay };
        }
        expiry = session.expiresAt;
        this.db.prepare("INSERT INTO desktop_spent VALUES (?,?)").run(previous, session.id);
        this.db.prepare("UPDATE desktop_sessions SET access_hash=?,access_until=?,refresh_hash=? WHERE id=?")
          .run(tokenHash(access), Math.min(expiry, now + ACCESS), tokenHash(refresh), session.id);
        this.db.prepare("UPDATE browser_logins SET last_active_at=? WHERE session_hash=?").run(now, tokenHash("desktop:" + session.id));
      }
      return { credentials: {access_token:access, refresh_token:refresh, token_type:"Bearer", expires_at:Math.min(expiry, now + ACCESS)} };
    }).immediate();
    if (result.replay) {
      const {id, expiresAt, accountId} = result.replay;
      await revoke("desktop:" + id, expiresAt, accountId);
      throw invalid();
    }
    return result.credentials;
  }
}
