-- Historical cloud schemas before independent account identities.
CREATE TABLE cloud_migrations (version INTEGER PRIMARY KEY, applied_at INTEGER NOT NULL);
-- schema 1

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

INSERT INTO cloud_migrations VALUES (1, 0);
-- schema 2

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

INSERT INTO cloud_migrations VALUES (2, 0);
-- schema 3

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

INSERT INTO cloud_migrations VALUES (3, 0);
-- schema 4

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
        CREATE TABLE account_invitations (
          id TEXT PRIMARY KEY, token_hash TEXT NOT NULL UNIQUE, created_by TEXT REFERENCES cloud_accounts(id),
          admin_actor TEXT, created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL,
          used_by TEXT REFERENCES cloud_accounts(id), used_at INTEGER, revoked_at INTEGER
        );
        CREATE INDEX invitations_creator ON account_invitations(created_by, created_at);
        ALTER TABLE oidc_transactions ADD COLUMN invitation_hash TEXT;
        ALTER TABLE cloud_audit ADD COLUMN actor TEXT;

INSERT INTO cloud_migrations VALUES (4, 0);
