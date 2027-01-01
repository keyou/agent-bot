import type Database from "better-sqlite3";
import { generateKeyPairSync } from "node:crypto";
import { migratePublicIds } from "./PublicIds.js";

/** Cloud databases are upgraded atomically and never opened by an older schema. */
export function migrateCloudDatabase(db: Database.Database): void {
  const foreignKeys = db.pragma("foreign_keys", { simple: true });
  db.pragma("foreign_keys = OFF");
  try { db.transaction(() => {
    db.exec("CREATE TABLE IF NOT EXISTS cloud_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL)");
    const current = (db.prepare("SELECT MAX(version) AS version FROM cloud_migrations").get() as { version: number | null }).version ?? 0;
    if (current > 13) throw new Error("This cloud database requires a newer Agent Bot version.");
    if (current < 1) { db.exec(`
      CREATE TABLE IF NOT EXISTS cloud_accounts (
        id TEXT PRIMARY KEY, issuer TEXT NOT NULL, subject TEXT NOT NULL, name TEXT NOT NULL, UNIQUE(issuer, subject)
      );
      CREATE TABLE IF NOT EXISTS cloud_sessions (
        token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES cloud_accounts(id), expires_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS cloud_sessions_expiry ON cloud_sessions(expires_at);
      CREATE TABLE IF NOT EXISTS oidc_transactions (
        state_hash TEXT PRIMARY KEY, binding_hash TEXT NOT NULL, verifier TEXT NOT NULL, nonce TEXT NOT NULL, expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS device_pairings (
        code_hash TEXT PRIMARY KEY, user_code TEXT NOT NULL UNIQUE, public_key TEXT NOT NULL, thumbprint TEXT NOT NULL,
        profile_id TEXT NOT NULL, name TEXT NOT NULL, expires_at INTEGER NOT NULL, approved_by TEXT REFERENCES cloud_accounts(id), consumed_at INTEGER
      );
      CREATE TABLE IF NOT EXISTS cloud_devices (
        id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES cloud_accounts(id), profile_id TEXT NOT NULL, name TEXT NOT NULL,
        public_key TEXT NOT NULL, thumbprint TEXT NOT NULL UNIQUE, created_at INTEGER NOT NULL, revoked_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS cloud_devices_account ON cloud_devices(account_id);
      CREATE TABLE IF NOT EXISTS cloud_audit (
        id INTEGER PRIMARY KEY, at INTEGER NOT NULL, account_id TEXT, action TEXT NOT NULL, resource_id TEXT
      );
    `);
    db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (1, ?)").run(Date.now()); }
    if (current < 2) {
      db.exec(`
        CREATE TABLE native_logins (
          request_hash TEXT PRIMARY KEY, public_key TEXT NOT NULL, thumbprint TEXT NOT NULL,
          profile_id TEXT NOT NULL, name TEXT NOT NULL, redirect_uri TEXT NOT NULL, state TEXT NOT NULL,
          code_challenge TEXT NOT NULL, expires_at INTEGER NOT NULL,
          account_id TEXT REFERENCES cloud_accounts(id), session_hash TEXT,
          code_hash TEXT UNIQUE, code_expires_at INTEGER, grant_hash TEXT UNIQUE, grant_expires_at INTEGER,
          denied_at INTEGER, consumed_at INTEGER
        );
        CREATE INDEX native_logins_expiry ON native_logins(expires_at);
        CREATE TABLE password_accounts (
          username TEXT PRIMARY KEY, account_id TEXT NOT NULL UNIQUE REFERENCES cloud_accounts(id),
          password_hash TEXT NOT NULL, recovery_hash TEXT NOT NULL, created_at INTEGER NOT NULL
        );
      `);
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (2, ?)").run(Date.now());
    }
    if (current < 3) {
      db.exec(`
        CREATE TABLE device_authorizations (
          request_hash TEXT PRIMARY KEY, device_code_hash TEXT NOT NULL UNIQUE,
          public_key TEXT NOT NULL, thumbprint TEXT NOT NULL, profile_id TEXT NOT NULL, name TEXT NOT NULL,
          expires_at INTEGER NOT NULL, account_id TEXT REFERENCES cloud_accounts(id), session_hash TEXT,
          denied_at INTEGER, device_id TEXT REFERENCES cloud_devices(id), last_poll_at INTEGER,
          selected_flow TEXT CHECK (selected_flow IN ('device', 'callback')),
          redirect_uri TEXT, state TEXT, code_challenge TEXT, code_hash TEXT UNIQUE, code_expires_at INTEGER,
          grant_hash TEXT UNIQUE, grant_expires_at INTEGER,
          poll_interval INTEGER NOT NULL DEFAULT 5000
        );
        CREATE INDEX device_authorizations_expiry ON device_authorizations(expires_at);
      `);
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (3, ?)").run(Date.now());
    }
    if (current < 4) {
      db.exec(`
        ALTER TABLE cloud_accounts ADD COLUMN email TEXT;
        ALTER TABLE cloud_accounts ADD COLUMN email_verified INTEGER NOT NULL DEFAULT 0;
        ALTER TABLE cloud_accounts ADD COLUMN avatar BLOB;
        ALTER TABLE cloud_accounts ADD COLUMN disabled_at INTEGER;
        ALTER TABLE cloud_accounts ADD COLUMN created_at INTEGER NOT NULL DEFAULT 0;
        CREATE UNIQUE INDEX cloud_accounts_email ON cloud_accounts(email) WHERE email IS NOT NULL;
        CREATE TABLE account_identities (
          provider TEXT NOT NULL, issuer TEXT NOT NULL, subject TEXT NOT NULL,
          account_id TEXT NOT NULL REFERENCES cloud_accounts(id), created_at INTEGER NOT NULL,
          PRIMARY KEY(provider, issuer, subject)
        );
        INSERT INTO account_identities SELECT CASE WHEN issuer = 'urn:agentbot:accounts' THEN 'password' ELSE 'oidc' END, issuer, subject, id, 0 FROM cloud_accounts;
        UPDATE cloud_accounts SET email = lower((SELECT username FROM password_accounts WHERE account_id = cloud_accounts.id))
          WHERE id IN (SELECT account_id FROM password_accounts WHERE username LIKE '%@%');
        CREATE TABLE registration_policy (id INTEGER PRIMARY KEY CHECK(id = 1), registration TEXT NOT NULL CHECK(registration IN ('open', 'closed')), invitations INTEGER NOT NULL, maintenance INTEGER NOT NULL DEFAULT 0);
        ALTER TABLE oidc_transactions ADD COLUMN invitation_hash TEXT;
        ALTER TABLE cloud_audit ADD COLUMN actor TEXT;
      `);
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (4, ?)").run(Date.now());
    }
    if (current < 5) {
      db.exec(`
        CREATE TABLE account_emails (
          email TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES cloud_accounts(id),
          verified INTEGER NOT NULL DEFAULT 0, is_primary INTEGER NOT NULL DEFAULT 0,
          login_enabled INTEGER NOT NULL DEFAULT 0, created_at INTEGER NOT NULL
        );
        CREATE UNIQUE INDEX account_emails_primary ON account_emails(account_id) WHERE is_primary = 1;
        CREATE INDEX account_emails_account ON account_emails(account_id);
        INSERT INTO account_emails SELECT email, id, email_verified, 1, EXISTS(SELECT 1 FROM password_accounts WHERE account_id = cloud_accounts.id), created_at FROM cloud_accounts WHERE email IS NOT NULL;
        CREATE INDEX account_identities_account ON account_identities(account_id);
        CREATE TABLE cloud_accounts_next (
          id TEXT PRIMARY KEY, name TEXT NOT NULL, avatar BLOB, disabled_at INTEGER, created_at INTEGER NOT NULL
        );
        INSERT INTO cloud_accounts_next SELECT id, name, avatar, disabled_at, created_at FROM cloud_accounts;
        DROP TABLE cloud_accounts;
        ALTER TABLE cloud_accounts_next RENAME TO cloud_accounts;
        CREATE TABLE password_credentials (
          account_id TEXT PRIMARY KEY REFERENCES cloud_accounts(id), password_hash TEXT NOT NULL,
          recovery_hash TEXT NOT NULL, created_at INTEGER NOT NULL
        );
        INSERT INTO password_credentials SELECT account_id, password_hash, recovery_hash, created_at FROM password_accounts;
        DROP TABLE password_accounts;
        ALTER TABLE oidc_transactions ADD COLUMN link_account_id TEXT REFERENCES cloud_accounts(id);
        ALTER TABLE oidc_transactions ADD COLUMN link_session_hash TEXT;
      `);
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (5, ?)").run(Date.now());
    }
    if (current < 6) {
      db.exec(`
        DROP TABLE IF EXISTS account_invitations;
        CREATE TABLE account_invitations (
          id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_by TEXT REFERENCES cloud_accounts(id),
          admin_actor TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, revoked_at INTEGER,
          max_uses INTEGER NOT NULL DEFAULT 100 CHECK(max_uses > 0),
          used_count INTEGER NOT NULL DEFAULT 0 CHECK(used_count >= 0 AND used_count <= max_uses)
        );
        CREATE INDEX invitations_creator ON account_invitations(created_by, created_at);
        CREATE TABLE invitation_registrations (
          account_id TEXT PRIMARY KEY REFERENCES cloud_accounts(id),
          invitation_id TEXT NOT NULL REFERENCES account_invitations(id), registered_at INTEGER NOT NULL
        );
        CREATE INDEX invitation_registrations_invite ON invitation_registrations(invitation_id, registered_at DESC, account_id);
      `);
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (6, ?)").run(Date.now());
    }
    if (current < 7) {
      db.exec("ALTER TABLE account_invitations ADD COLUMN code_cipher TEXT; ALTER TABLE account_invitations ADD COLUMN display_token_hash TEXT;");
      db.exec("CREATE UNIQUE INDEX invitations_display_token ON account_invitations(display_token_hash) WHERE display_token_hash IS NOT NULL");
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (7, ?)").run(Date.now());
    }
    if (current < 8) {
      db.exec("CREATE TABLE cloud_identity (id INTEGER PRIMARY KEY CHECK(id = 1), signing_key BLOB NOT NULL)");
      const { privateKey } = generateKeyPairSync("ed25519");
      db.prepare("INSERT INTO cloud_identity VALUES (1, ?)").run(privateKey.export({ type: "pkcs8", format: "der" }));
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (8, ?)").run(Date.now());
    }
    if (current < 9) {
      // Earlier session.created events have no session reference. Preserve their dates
      // without guessing which of the still-valid cookies they correspond to.
      db.exec(`
        CREATE TABLE browser_logins (
          id TEXT PRIMARY KEY NOT NULL DEFAULT (lower(hex(randomblob(16)))),
          account_id TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
          session_hash TEXT UNIQUE REFERENCES cloud_sessions(token_hash) ON DELETE SET NULL,
          created_at INTEGER, last_active_at INTEGER, client TEXT, masked_ip TEXT, method TEXT, host TEXT
        );
        CREATE INDEX browser_logins_history ON browser_logins(account_id, created_at DESC, id);
        CREATE INDEX browser_logins_active ON browser_logins(account_id, last_active_at DESC) WHERE session_hash IS NOT NULL;
        INSERT INTO browser_logins (account_id, session_hash) SELECT account_id, token_hash FROM cloud_sessions;
        INSERT INTO browser_logins (account_id, created_at)
          SELECT account_id, at FROM cloud_audit JOIN cloud_accounts ON cloud_accounts.id = cloud_audit.account_id
          WHERE action = 'session.created';
      `);
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (9, ?)").run(Date.now());
    }
    if (current < 10) {
      db.exec(`CREATE TABLE browser_login_states (
        session_hash TEXT NOT NULL REFERENCES cloud_sessions(token_hash) ON DELETE CASCADE,
        origin TEXT NOT NULL, state_hash TEXT UNIQUE NOT NULL,
        PRIMARY KEY(session_hash, origin)
      )`);
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (10, ?)").run(Date.now());
    }
    if (current < 11) {
      db.exec(`
        CREATE TABLE wishes (
          id TEXT PRIMARY KEY, owner TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
          title TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL,
          stage TEXT NOT NULL DEFAULT 'fresh', version TEXT NOT NULL DEFAULT '', completed INTEGER,
          changed INTEGER NOT NULL DEFAULT 0, unread INTEGER NOT NULL DEFAULT 0, hidden INTEGER NOT NULL DEFAULT 0
        );
        CREATE INDEX wishes_owner ON wishes(owner, hidden, unread);
        CREATE INDEX wishes_recent ON wishes(hidden, stage, created DESC);
        CREATE TABLE wish_images (
          wish TEXT NOT NULL REFERENCES wishes(id) ON DELETE CASCADE, position INTEGER NOT NULL,
          jpeg BLOB NOT NULL, thumbnail BLOB NOT NULL, PRIMARY KEY(wish, position)
        );
        CREATE TABLE wish_votes (
          wish TEXT NOT NULL REFERENCES wishes(id) ON DELETE CASCADE,
          account TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
          value INTEGER NOT NULL CHECK (value IN (-1,1)), PRIMARY KEY(wish,account)
        );
        CREATE TABLE wish_replies (
          id TEXT PRIMARY KEY, wish TEXT NOT NULL REFERENCES wishes(id) ON DELETE CASCADE,
          text TEXT NOT NULL, created INTEGER NOT NULL, edited INTEGER
        );
        CREATE INDEX wish_replies_recent ON wish_replies(wish,created DESC);
        CREATE TABLE wish_comments (
          id TEXT PRIMARY KEY, wish TEXT NOT NULL REFERENCES wishes(id) ON DELETE CASCADE,
          account TEXT NOT NULL REFERENCES cloud_accounts(id) ON DELETE CASCADE,
          body TEXT NOT NULL, created INTEGER NOT NULL
        );
        CREATE INDEX wish_comments_recent ON wish_comments(wish,created DESC,id DESC);
        CREATE TABLE wish_comment_images (
          comment TEXT NOT NULL REFERENCES wish_comments(id) ON DELETE CASCADE, position INTEGER NOT NULL,
          jpeg BLOB NOT NULL, thumbnail BLOB NOT NULL, PRIMARY KEY(comment,position)
        );
      `);
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (11, ?)").run(Date.now());
    }
    if (current < 12) {
      migratePublicIds(db);
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (12, ?)").run(Date.now());
    }
    if (current < 13) {
      db.exec(`
        CREATE TABLE desktop_codes (
          code_hash TEXT PRIMARY KEY, browser_hash TEXT NOT NULL REFERENCES cloud_sessions(token_hash) ON DELETE CASCADE,
          origin TEXT NOT NULL, redirect TEXT NOT NULL, challenge TEXT NOT NULL, expires_at INTEGER NOT NULL,
          device_request_hash TEXT
        );
        CREATE TABLE desktop_sessions (
          id TEXT PRIMARY KEY, session_hash TEXT NOT NULL UNIQUE REFERENCES cloud_sessions(token_hash) ON DELETE CASCADE,
          origin TEXT NOT NULL, access_hash TEXT NOT NULL UNIQUE, access_until INTEGER NOT NULL, refresh_hash TEXT NOT NULL UNIQUE
        );
        CREATE TABLE desktop_spent (hash TEXT PRIMARY KEY, session_id TEXT NOT NULL REFERENCES desktop_sessions(id) ON DELETE CASCADE);
        CREATE INDEX desktop_spent_session ON desktop_spent(session_id);
      `);
      db.prepare("INSERT INTO cloud_migrations (version, applied_at) VALUES (13, ?)").run(Date.now());
    }
    if ((db.pragma("foreign_key_check") as unknown[]).length) throw new Error("Cloud database migration would break account references.");
  }).immediate(); } finally { db.pragma("foreign_keys = " + (foreignKeys ? "ON" : "OFF")); }
}
