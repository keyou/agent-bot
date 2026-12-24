# Account and service administration

AgentBot has two independent HTTP applications. `agentbot-server cloud serve` serves the public account portal, device directory and remote Workspace. `agentbot-server admin serve` serves the administrator UI/API, using a separate SQLite database, credential set, cookie and hostname. Neither application manages local Agent processes or tasks.

~~~mermaid
flowchart LR
  U[User browser] -->|HTTPS, user session| C[Cloud service]
  A[Administrator browser] -->|HTTPS, password and TOTP| B[Admin service]
  B -->|ES256 signed requests, private loopback| M[Cloud management listener]
  M --> C
  B --> AD[(Admin SQLite)]
  C --> CD[(Cloud SQLite)]
  D[Local AgentBot device] -->|Outbound device proof and relay| C
~~~

## Administrator deployment and login

Copy `admin.example.yaml`, configure the reverse proxy, and generate an ES256 key pair (private PKCS8 and public SPKI PEM) plus a random 32-byte base64url encryption key. Put only the public key in `cloud.management.publicKey`; put the private and encryption keys in the admin service's protected configuration directory. Set the cloud management port to the same private loopback port as `admin.managementUrl`. The Docker stack shares a network namespace, with separate processes, filesystems and volumes. The private listener is never published. It supports no arbitrary commands, filesystem access or Docker socket access.

The administrator hostname must differ from the public cloud hostname. Cookies do not isolate ports. Both applications reject an unexpected Host, and writes require exact Origin and CSRF validation. A reverse proxy may publish the applications on independent HTTPS domains.

Run locally in the administrator service's environment:

~~~text
agentbot-server admin bootstrap --settings admin.yaml --email admin@example.com --output private/admin-login.json
agentbot-server admin serve --settings admin.yaml
~~~

Bootstrap runs once and refuses to overwrite an administrator. It writes a random password, TOTP enrollment URI and eight single-use recovery codes into an owner-protected output file, never into console output. Import the URI into a TOTP authenticator. Login requires the password plus a fresh six-digit dynamic code, or an unused recovery code. Save the bootstrap material in a password manager and remove the bootstrap file when securely saved. The output file is a full credential and must be protected along with backups. Administrator creation is never exposed through public registration.

Administrator passwords use salted scrypt. TOTP secrets use AES-256-GCM encryption with account-specific associated data; the encryption key is mounted separately from the database. Sessions and recovery codes are hashed. Cookies are Secure, HttpOnly, SameSite=Strict and host-only in production. Sessions last one hour with a 20-minute idle timeout; writes require authentication within the last 15 minutes. Re-login performs a fresh password and MFA check. TOTP counters and recovery codes are consumed atomically to prevent replay.

The UI supports service status/connection counts, user/device search and pagination, account suspension/enabling, session revocation, device revocation, invitation issuance/revocation, registration policy, maintenance mode and audit records. Policy is persisted in Cloud SQLite; YAML supplies initial defaults only. Account suspension revokes its sessions and closes remote connections. Device registrations remain associated and may reconnect after the account is enabled. Maintenance mode pauses cloud access and disconnects remote connections; local direct Workspace remains available. Cloud restart requires `management.allowRestart` and a supervisor; the CLI exits gracefully and Docker restarts it. Active relay requests must end first, or the administrator explicitly enables maintenance to disconnect them.

Internal management requests carry an ES256 JWT with a 30-second lifetime, exact audience, administrator ID, method, target and JSON-body digest. The cloud rejects reused JWT IDs, changed payloads, browser Origin headers and unknown routes. Audits attribute mutations to the administrator ID. Signing keys never enter the browser, and the admin container has no cloud database mount.

## Users, emails and login methods

Public browser sessions have a 30-day idle lifetime, independent of administrator sessions. The browser reports visible-page visits and trusted user input through POST /auth/session/activity with exact Origin and CSRF checks. Activity reports are coalesced to at most one per minute per page, including when Workspace traffic uses WebRTC. The server atomically extends only an existing, unexpired session belonging to an active account and renews the HttpOnly cookie to the same deadline. Routine session reads, polling, incoming messages and transport heartbeats do not extend login; logout, account suspension and session revocation cannot be undone by a delayed activity request. No database schema change is required; an existing unexpired login adopts the new deadline on its next activity report, while expired logins must sign in again.

Every user has one permanent, randomly generated UUID. Emails and provider identities belong to that user; changing an email, primary email or linked identity never changes the UUID or device ownership. An email can belong to only one user, and registration rejects any occupied primary or secondary email, ignoring case and surrounding whitespace.

Email-registered accounts log in with their current primary email and password. Secondary emails cannot log in or recover an account. Switching the primary email immediately disables login with the former primary. External registration creates only an external login identity: a reported or primary email never creates password credentials. Users of those accounts log in through their linked provider. Display names cannot authenticate. The optional name defaults to the email local part. Avatars are decoded, resized to 256 pixels and re-encoded as WebP, with a 1 MiB input and 16-million-pixel decode limit. SVG and remote avatar URLs are rejected. Users may update their display name/avatar after registration.

Supported personal providers include QQ/Foxmail, 163/126/Yeah, Sina, Sohu, Aliyun, 139/189, Gmail, Outlook/Hotmail, iCloud, Yahoo, Proton and Fastmail. See `src/cloud/EmailIdentity.ts` for the exact list. Enterprise domains are checked against known MX suffixes for Feishu, QQ enterprise, NetEase, Aliyun, Google Workspace and Microsoft 365. DNS errors fail registration with a retryable message; existing account login does not need a DNS lookup.

**Provider recognition does not prove mailbox ownership.** Password registration records `emailVerified=false`; this release does not send verification email or implement email-based password reset. The one-time recovery code remains the recovery mechanism. Future email verification must establish ownership through a one-time challenge. Users may explicitly link an external identity from their signed-in account after authenticating with that provider. A supplied email must be verified by the provider; it cannot already belong to another user. The linking callback is bound to the initiating user and browser session. Matching email, even when verified, never automatically links or merges accounts. An identity may also exist without an email. Only an associated verified email may replace the primary email. This release obtains additional verified emails through the optional external OIDC linking flow; it does not yet offer independent add-email verification.

With invitation enforcement enabled, every public account creation, including first OIDC login, needs a valid invite. Existing users log in normally. Signed-in users can generate share links that automatically fill the registration form. Every invitation independently permits up to 100 successful registrations within seven days; generating another link does not revoke earlier links. Administrator invitations follow the same rules. Codes contain 256 random bits. Registration validates their hashes; an AES-256-GCM encrypted copy lets administrators view and copy an existing invitation after refresh or restart. The dedicated cloud.sqlite.invitations.key beside the database must be backed up and restored with it. Viewing uses a CSRF-protected administrator operation with recent MFA authentication and creates an audit entry without the code. Legacy hash-only invitations receive one persistent additional code on first view; the original and displayed codes share the same record, expiration, capacity and revocation. The original code remains valid and cannot be reconstructed. Account creation, identity creation, invite usage and the successful-invitee record share one SQLite transaction; failed signup and existing-user login do not consume capacity. Full, expired or revoked codes cannot authorize another registration. Closing registration overrides invitations.

The Workspace avatar menu sits to the left of the background control. It provides browser-local appearance/preview settings, a new-tab device-management link, invitation sharing, same-tab device switching and browser sign-out. Switching devices keeps the account session; sign-out revokes the session and its relay/direct connections without revoking device registrations. Failed sign-out remains retryable and does not falsely navigate to a signed-out page. The personal account portal lists successful invitees by display name and registration time, with a total and pages of 50 users. The authenticated account determines list ownership; other users cannot query that list. Local Workspaces without a cloud browser session provide settings but disable cloud account actions and hide sign-out/device switching.

Schema 6 removes the old single-use invitation table and its records. Old codes stop working, and past invitees are not backfilled. The new tables track each code's capacity and its successful registrations. Existing user accounts and device associations are unaffected.

## Provider extension and migration

Schema 6 stores only the user UUID and profile in `cloud_accounts`. `account_emails` stores email ownership, verification, primary and login flags; `account_identities` maps provider/issuer/stable subject to the UUID; `password_credentials` is keyed by that UUID, independently of the primary email. Password/OIDC registration uses the same account/invite transaction. Google can use the optional OIDC flow once application credentials are configured. A GitHub OAuth adapter must authenticate the provider subject using its stable numeric user ID, validating state and PKCE where supported; any associated email must be verified. Never use display names or GitHub login names as the user ID. This release does not ship a GitHub OAuth adapter or configured Google/GitHub buttons.

Existing account IDs, sessions and device associations survive migration. Provider logins still resolve their original identity. Legacy username-only password accounts cannot use their username to log in. An administrator may assign an unused supported email to an account with no email, after confirming the holder; the password, ID and devices remain and an audit event records the migration. Existing emails cannot be replaced by this operation.

The bundled Dex service has been removed. Existing local Docker deployments migrate only their former static local user to a native password account, preserving its original UUID, email, password, sessions and devices. This is a one-time compatibility migration of an existing local password, not password provisioning for external Google/GitHub/OIDC users. Fresh installations use email registration and do not create a shared public bootstrap user. The separate administrator bootstrap remains unchanged.

For an existing non-Docker installation of that former bundled local user, stop the cloud service and run:

~~~text
agentbot-server cloud migrate-local-account --settings cloud.yaml --credentials private/login.json --output private/local-account-recovery.json
~~~

The command backs up the database before upgrading, matches the exact former local provider subject and preserves the original password as a scrypt credential. It writes a recovery code to the private output file before committing and safely reuses it after an interrupted run. An already existing native password is not overwritten. A missing database or unmatched local identity does not create an account. Use a separate output file per account. The Docker provisioner performs this migration automatically before starting the cloud and copies the recovery material into its protected deployment directory. Old Dex configuration and volumes remain as backups but no identity container starts.

Before upgrading, use SQLite's online backup API and protect the backup. Do not copy only a live database without its WAL. Upgrades are transactional; old binaries refuse newer schemas. Downgrading requires restoring a matching backup while services are stopped.

## Local Docker and acceptance

`node deploy/local.mjs up --build` starts the independent `admin` container and creates `admin.yaml`, signing/encryption keys and `admin-login.json` in the protected deployment directory. Public IP deployments default admin to `https://localhost:9444`; public localhost deployments use `https://127.0.0.1:9444`. For remote administration configure `--admin-origin https://admin.your-domain:9444` and route that hostname to the gateway. On Windows the provisioner starts a hidden TLS passthrough helper and uses a distinct WSL backend port, avoiding unreliable automatic localhost forwarding. The helper starts again at Windows login and follows the current WSL address. Logs are admin-forward.log and admin-forward-errors.log. The local CA must be trusted on each client. A different hostname is mandatory.

After building, run `node --import tsx tests/browser/admin-product.mjs` for browser MFA, policy changes, invite issuance/prefill, email signup, avatars, profiles, explicit external linking, primary-email switching/login, independent reusable invitations and successful-invitee lists, suspension and audit at desktop/mobile widths. Run `node --import tsx tests/browser/workspace-account.mjs` to verify the avatar menu, settings, new-tab device management and invitation sharing at desktop/mobile widths. For Docker set `AGENTBOT_TEST_ADMIN_ORIGIN`, `AGENTBOT_TEST_CLOUD_ORIGIN` and `AGENTBOT_TEST_ADMIN_LOGIN_FILE`. The test restores registration policy and disables only its own temporary users; it does not revoke or re-enroll your real device.

## Public deployment through an SSH tunnel

Use the [public deployment bundle](public-deployment.md) for public servers. It generates keys, bootstraps MFA into a protected file and binds administrator HTTPS only to a permission-protected Unix socket. Docker Engine 26+ is supported. Configure admin.sshUsers with the Linux accounts allowed to establish the tunnel; the private deployment data remains inaccessible to those accounts. deploy.sh tunnel --ssh-target user@host prints the forwarding command. Public HTTPS is automatically issued/renewed by Caddy; the management origin uses localhost with its internal CA. Both user and administrator passwords use the shared 32 MiB scrypt profile (N=32768, r=8, p=3).
