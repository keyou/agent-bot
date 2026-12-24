# Workspace deployment and architecture

Workspace is built by Rsbuild from web/ and the existing JavaScript components. The same dist/web artifact runs on a local host and the cloud service. Markdown, Diff, file previews and xterm render in the browser. The host returns authorized raw documents and bounded streams.

## Install Workspace as an app

On a trusted HTTPS origin, open the device list or Workspace and choose **Install app** in Chrome. On iPhone or iPad, use Safari's **Add to Home Screen**. The installed cloud app opens the device list, using the same application identity from every device/task URL; local installations open that host's Workspace. Task identifiers, file-sharing tokens and login authorization parameters are not saved in the installation entry.

The public `/manifest.webmanifest` and generated icons are included in the web build. The page and manifest use the transparent `kaka.svg` artwork. The build preserves transparency when rendering PNG fallbacks from 32px to 1024px, the 180px Apple touch icon and the 16px–256px ICO frames. The manifest uses only the `any` purpose because [maskable icons require a solid background](https://www.w3.org/TR/appmanifest/#icon-masks). Both page icon links and the manifest declare their sizes so browser shortcuts and installed apps can choose a suitable image. A local deployment with a path prefix serves its manifest and icons under that prefix. Keep these resources accessible through the HTTPS proxy. A local loopback origin also works for installation testing; a plain HTTP LAN/public IP or an untrusted certificate does not qualify. Installation opens a standalone window and still requires a live connection for tasks and terminals; it does not add offline operation or change login requirements.

Browsers and operating systems can cache icons in existing shortcuts. After deploying updated icons, refresh the page and recreate an existing shortcut if it still shows the old image.

## Local operation

Install, then run `agentbot init --skip-feishu` to initialize and start the host. Use `agentbot server start` after a later stop. Feishu is optional; omit both application credentials to disable it. Partial credentials fail validation. The default fileViewer.host is 127.0.0.1. The agentbot server status output includes the local Workspace URL; the saved port is under the Profile data directory, file-viewer/port. A Profile has a persistent profile:UUID owner independent of Feishu identity.

Account-free direct access is controlled separately from the listener address. The physical socket peer must match `fileViewer.directAccess.allowFrom`, which defaults to `["127.0.0.0/8", "::1/128"]` when omitted. Literal IPs and IPv4/IPv6 CIDRs are accepted; an empty list disables direct access. All Workspace task, file, event and terminal operations share this policy. To explicitly allow every IPv4 client:

```yaml
fileViewer:
  enabled: true
  host: "0.0.0.0"
  port: 0
  directAccess:
    allowFrom: ["0.0.0.0/0"]
```

Use a narrower range such as `192.168.1.0/24` to trust only that network. `0.0.0.0` by itself is one address; `/0` is the IPv4 wildcard. IPv6 is separate. Host, Origin, physical socket address and forwarded-header checks remain mandatory, even with the wildcard. A reverse proxy cannot assert direct trust through headers. Cloud requests always require account/device authorization. Signed read-only file links retain their existing bearer-link semantics. Build source changes and use `agentbot server restart --reason "Update direct access policy"` to activate YAML changes safely.

The old terminal.password setting is ignored and removed from editable settings. No shared password can grant remote access. Existing Profile YAML and SQLite data remain readable. Back up the entire Profile before upgrading; stop the service or use SQLite's backup mechanism to obtain a consistent database copy, including WAL state.

### Register a computer from the device page

The local Workspace browser sign-in and CLI enrollment default to `https://agentkaka.com`. To use your own deployment, set the following in the local Profile's `config.yaml` and restart the host:

```yaml
connection:
  server: "https://workspace.example.com"
```

An explicit `--server` on `agentbot login` takes priority for that enrollment. Changing this default does not move a registered computer. The direct Workspace menu reads the local Profile's registration, not browser cookies or a cloud login receipt. It opens the host-generated consent link in a new tab. The host polls for approval and saves its credentials just like the CLI, but does not start a loopback callback: the browser may be on a different computer. Local logout revokes this registration only. Remote Workspace sessions cannot use the local device-login endpoint.

The host requests the account's display name and avatar during signed device verification. Older servers can still verify the registration without returning these fields; the menu then shows the name from enrollment if available, or a generic signed-in label. Management, security and invitation links use the registered server, even if the default server has since changed. These pages require a website session; device credentials do not grant browser account privileges.

The cloud device management page keeps a **Register device** guide below the device list, including when devices are already registered. Copy its terminal commands to the computer you want to connect; the login command uses the current site origin without account or authorization parameters. The guide covers first-time `agentbot init --skip-feishu`, `agentbot login --server`, `agentbot server start`, `agentbot device status` and `agentbot server status`. Run the commands one at a time and finish browser authorization before continuing. Node.js 22+ and a client with `login --server` in `agentbot --help` are required.

The expandable **Let an Agent register for me** section provides a copyable Prompt for an Agent on that computer. It asks the Agent to preserve existing configuration, reuse a valid registration to the same site, wait for the user to authorize the device and verify both server-side registration validity and online status. An already-running host starts connecting as soon as login succeeds. A rejected clipboard request selects the text and shows a manual-copy instruction.

## Cloud service

The local `agentbot` CLI does not host cloud or admin services. From a source checkout run `npm ci` and `npm run package:server`. Transfer `.tmp/keyou007-agent-bot-server-<version>.tgz` to the server and run `npm install -g ./keyou007-agent-bot-server-<version>.tgz` with Node.js 22 or newer. This installs `agentbot-server` alongside, not in place of, `agentbot`. The [Docker deployment](public-deployment.md) uses the same server build and needs no global npm install.

1. Choose OIDC and/or built-in email accounts. For self-service accounts set accounts.enabled: true and accounts.registration: open; closed permits existing accounts to log in but rejects new registrations. Email registration rejects occupied emails. Only the current primary email can log in or recover a password account; secondary emails and display names cannot log in. External accounts use their provider and never gain password access from a reported email. Mail-provider recognition does not verify mailbox ownership. Registration displays a high-entropy recovery code once, for storage in a password manager. Recovery resets the password, rotates this code, invalidates all account sessions and closes their remote connections. Built-in accounts currently do not provide MFA; use OIDC with provider-side MFA when required. For OIDC, register an application at a trusted identity provider. Use authorization code flow and the exact callback https://workspace.example.com/auth/callback. Configure provider-side MFA/passkeys and account admission policy there.
2. Copy cloud.example.yaml to a private configuration directory. Set the HTTPS origin and SQLite path. Only set OIDC issuer/clientId when using an external provider. Set AGENT_BOT_OIDC_CLIENT_SECRET for a confidential client. The cloud command reads these from the process environment; it does not load the local Profile .env automatically.
3. Run agentbot-server cloud serve --settings /private/cloud.yaml under your service manager. Default binding is 127.0.0.1:8787. Put an HTTPS reverse proxy on that machine, preserving the public Host and browser Origin, supporting WebSocket upgrade, and disabling buffering for event streams. Alternatively configure tls.cert/tls.key and an explicit bind address. Do not expose a plain HTTP listener.
4. Open the public origin and sign in. GET /healthz reports process readiness and protocol version. Monitor service errors, device online status, authentication failures and database capacity. Cloud SQLite is a single-instance authority: multiple independent replicas with separate databases are not supported.
5. On the local machine run agentbot login --server https://workspace.example.com --name "My laptop". Open the printed authorization link on any computer or phone that can reach the server. Existing browser sessions go directly to device consent; otherwise sign in or register first. The same command prepares both a loopback callback and outbound polling, with no extra flags. Check the account, device and public-key fingerprint. On the AgentBot computer use the default “authorize and return to this computer” action, then confirm the account on the local page. On another computer or phone use “authorize from another device”; the CLI polls over HTTPS and completes login automatically. Successful login automatically links the computer to the approving account. The login request expires after ten minutes, polling starts at five-second intervals, and excessive polling or transient network errors increase the interval. A running host loads the registration immediately and connects in the background without interrupting active tasks. A stopped host loads it on the next startup. Old pairing endpoints return HTTP 410 and require a client update.
6. Open the registered device from the cloud device list. The browser uses HTTPS/WSS relay immediately, then negotiates WebRTC through the authenticated cloud session. Refresh, SSE, file transfers and terminal sockets all use the same Client SDK and account/device/Profile scope.

Use agentbot device status to verify the current credential with the server. It uses a one-use challenge and an audience-bound ES256 proof without opening or replacing the device relay. A valid registration returns paired: true, valid: true and status: valid. Confirmed revoked, missing or mismatched registrations return paired: false and valid: false while preserving the local credential. The connector verifies before every connection attempt and connects only after a valid result. It stops retrying confirmed invalid credentials; failed verification never falls back to another protocol. Local credential presence is reported separately from server validity. Login can reauthorize an invalid registration; it retains the old credential until fresh authorization succeeds, then atomically replaces the same checked record. Cancellation, failure or concurrent changes leave existing credentials intact.

Network/TLS failures, timeouts, server errors or unverifiable responses preserve credentials and return paired: null, valid: null and a diagnostic status; the CLI exits with code 2. This is an unknown authorization state, not a valid login or a confirmed revocation. Suspended accounts return account_disabled and valid: false but retain the credential so reinstatement can restore access. Maintenance and browser logout do not invalidate the device credential.

Cloud Revoke immediately disconnects that device and its live streams. Logout invalidates that browser session and closes its direct channels on associated account devices. A lost cloud connection removes the host's remote authorization after its 30-second lease; it cannot remain authorized indefinitely. Local Workspace continues to run independently.

agentbot logout proves possession of the device key, revokes its cloud registration, removes the local credential and closes the device connection immediately. Local tasks continue running. If the cloud cannot be reached, credentials are retained for a retry. Browser logout only ends the browser session.

For a version 1 credential, update the client and server, then run `agentbot login` again. Confirm the account in the browser. The CLI saves the new registration before retiring the previous one at the same server address. When the address differs, or retirement cannot be confirmed, the CLI warns you to check the old device list. Keep all device key files private.

## Docker on a local Windows computer

Run these commands from a source checkout with its npm dependencies installed. WSL 2 and hardware virtualization must be available. The installer uses a dedicated Ubuntu 24.04 distribution named `AgentBot-Docker`, official Docker Engine packages and Compose; Docker Desktop is not required. It does not replace existing WSL distributions.

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File deploy/windows-docker.ps1
node deploy/local.mjs up --build --trust-local-ca
node deploy/local.mjs status
```

The cloud Workspace defaults to `https://localhost:9443`, with native email registration enabled. Dex is no longer part of the stack. Every account has a permanent UUID; emails and external identities are associated separately. Existing deployments migrate the former static local user using its private `login.json`, preserving its UUID, password and devices, and save a recovery code to `local-account-recovery.json`. The database is backed up first; old Dex files and volumes remain as backups. Fresh deployments create users through registration and do not generate a shared public login. TURN secrets, administrator credentials and private configuration are kept under `~/.agent-bot/cloud-docker`. Never commit or publish this directory. Caddy generates a local CA; `--trust-local-ca` imports its public root into the current Windows user's trusted roots. Windows may show a native certificate confirmation. Keep certificate verification enabled. Node clients can use `NODE_USE_SYSTEM_CA=1` or `NODE_EXTRA_CA_CERTS` pointing to `trust/root.crt` before starting Node.

The installer adds `docker.ps1`/`docker.cmd` under `~/.local/bin` and adds that directory to the user PATH. New terminals can use `docker version`; bind-mount arguments use WSL paths such as `/mnt/c/...`. A hidden login startup helper keeps WSL running and starts Docker. After the local deployment is initialized, the helper reruns provisioning at login so a changed WSL IP is reflected in TURN configuration. It uses the recorded source checkout and Node executable; retain them or rerun setup after moving them. Startup results are in `cloud-docker/startup.log`, with Compose progress/errors in `startup-progress.log`. The containers also have restart policies.

The Compose stack contains:

| Service | Responsibility | Persistent storage |
| --- | --- | --- |
| gateway | Caddy HTTPS and streaming/WebSocket proxy | TLS CA/certificates |
| cloud | Account sessions, device directory, signaling and relay | Cloud SQLite |
| admin | Independent administrator service and MFA | Admin SQLite |
| turn | Coturn with short-lived authenticated allocations | None |

The cloud application runs as a non-root user. Containers have read-only root filesystems, dropped capabilities, no-new-privileges, bounded writable temporary areas and health checks. Cloud and admin share Caddy's network namespace and bind only loopback. HTTPS is published on loopback by default. An explicit non-loopback origin publishes the WSL Docker port on all interfaces; the Windows TCP helper binds the selected Windows IPv4 address and forwards TLS unchanged to WSL. TURN uses the WSL/Linux host network and explicit relay address; this preserves UDP source addresses and avoids container NAT ambiguity. It listens on TCP/UDP 3478 with UDP relay ports 49160–49179. The local policy permits the relay's own private address for local tests while denying other internal networks. No Docker TCP daemon is exposed.

`node deploy/local.mjs up` preserves accounts, secrets, named volumes, port and WebRTC policy, then recreates containers to apply configuration. This briefly disconnects cloud clients; local tasks keep running. `--build` rebuilds the application image. `--policy all` prefers direct connectivity with fallback; `--policy relay` forces authenticated TURN for acceptance. `--directory`, `--wsl`, `--port`, `--origin`, `--windows-listen-address` and `--turn-address` support explicit deployments. `down` disables the Windows forwarding listener and removes containers and the network while retaining volumes; it does not erase accounts or databases. Use `status` for all service health results.

The host Agent runtime stays on Windows and connects outward after `agentbot login --server https://localhost:9443 --name "My computer"`. Verify the target account and device fingerprint in the browser, then choose local callback or remote authorization on the consent page. No CLI mode flag is required. To open the link from another computer or phone, configure a reachable IPv4 or public DNS origin instead of localhost. This preserves access to Windows workspaces, local agents and terminals; only the server-side control plane runs in Docker. A running host connects automatically without restarting.

### Access from another device over IPv4

Use a stable IPv4 assigned to the Windows machine and reachable from the accessing device. For a fresh deployment, supply the exact HTTPS origin:

```powershell
node deploy/local.mjs up --origin https://192.168.1.10:9443 --build --trust-local-ca
```

The provisioner configures the same origin for Caddy's certificate and Cloud Host/Origin checks. IP clients omit TLS SNI; Caddy's default certificate name is explicitly set to the configured host while HTTP Host validation remains in effect. A hidden Windows TCP helper listens on that IPv4 and forwards encrypted bytes to the current WSL address. It does not terminate TLS or rewrite authentication headers. No administrator-level port proxy is required. For a DNS origin pointing at this computer, also pass `--windows-listen-address 192.168.1.10`. Windows login startup restores the helper and refreshes the WSL destination. Logs are in `https-forward.log` and `https-forward-errors.log` under the deployment directory. If the Windows IPv4 changes, update the origin explicitly.

Each accessing device must trust the public CA certificate at `~/.agent-bot/cloud-docker/trust/root.crt`; importing it on the server does not add trust on other devices. Transfer only this public file through a trusted channel, verify its SHA-256 certificate fingerprint, then add it to the accessing device's trusted roots. Keep certificate verification enabled. A private IPv4 is reachable only through a network or VPN that routes to it. The provisioner does not change Windows firewall rules; when a firewall is active, permit TCP 9443 only from the intended networks.

Keep the Cloud database and its server identity when moving to another address. If no known address still works, update the server and then point the registered device to it.

```powershell
node deploy/local.mjs up --origin https://192.168.1.10:9443 --allow-origin-change
agentbot device set-server --server https://192.168.1.10:9443
```

The existing local login email/password, databases, task data and CA are preserved. Previous generated settings are backed up under `origin-backups/`. The device verifies the server key and existing registration before saving the new address. A running host reconnects at the verified address without restarting. Browsers sign in separately on the new host.

IPv4 HTTPS access does not expose WSL's UDP TURN ports through the Windows TCP helper. Browser connections retain authenticated HTTPS/WSS fallback when WebRTC candidates cannot be reached. For TURN from a different network, provide a reachable TURN deployment and validate that network path separately.

## Docker on a public server

Use npm run build:public to build an offline Linux deployment bundle with immutable application/Caddy/Coturn images and checksums. Follow [public deployment](public-deployment.md) for deploy.sh init/up/check, common JSON settings, protected backups and upgrades. The target requires Docker Engine 26+, Compose v2 and Python 3. Caddy automatically obtains and renews domain or public-IP HTTPS certificates; its ACME state is persistent. The independent admin UI uses a permission-protected Unix socket and SSH StreamLocal forwarding; it publishes no administrator TCP port and retains HTTPS and MFA.

## Transport and TURN

WebRTC uses an ordered DTLS/SCTP DataChannel with an authenticated SDP fingerprint, account/session/Profile scope, setup timeout and bounded multiplexed streams. Negotiation does not accept caller-selected host targets. A failed request whose outcome is unknown is never automatically replayed. New requests can fall back to the HTTPS relay; subscriptions resume with event cursors, and terminal reconnection reuses its grant without replaying input. Reconnection backs off to at most 30 seconds and resumes after page restoration or network recovery.

Without STUN/TURN, directly reachable candidates can work and all other networks retain the WSS fallback. Configure your own STUN service as needed. For NAT traversal, deploy Coturn with REST authentication (use-auth-secret), a high-entropy static-auth-secret matching AGENT_BOT_TURN_SECRET, a fixed realm, TLS certificate if using turns:, and an explicitly firewalled relay port range. Do not run an open relay. Deny relay access to private/internal service networks except in isolated tests. Keep the shared secret only at Coturn and the cloud service. The browser and host receive only short-lived derived credentials (default ten minutes, never past account-session expiry).

Set webrtc.turn.urls to your TURN UDP/TCP endpoints. TURN over UDP is exercised by the integration harness. Verify TCP/TLS endpoints against the chosen host/ICE library and your deployment before requiring them. policy: relay forces TURN for WebRTC; it does not disable the authenticated HTTPS fallback. TURN relays encrypted DTLS packets. The application-level HTTPS/WSS fallback terminates TLS at the cloud, so the cloud operator is trusted with forwarded data; this is not a zero-knowledge service.

## Security and persistence

OIDC uses the maintained openid-client implementation with PKCE S256, state, nonce and issuer/audience validation. Passwords and provider access/refresh tokens are not kept in browser storage. The browser gets an HttpOnly, Secure, SameSite=Lax, __Host- cookie in production; SQLite stores only the hash of the 256-bit opaque session token. Sessions expire after eight hours and rotate on login. State-changing browser requests require the session's CSRF token and exact same-origin Origin; cross-origin requests are rejected. Cloud enrollment, authentication and transport setup have bounded request bodies and rate limits.

Device login follows the device-authorization pattern: a ten-minute request has independent random 256-bit browser and device codes, bound to the initiating P-256 public key. The browser only receives the authorization link; the device code stays in CLI memory. SQLite stores code hashes. An authenticated browser on any computer or phone explicitly confirms its current account, device name and fingerprint with exact-Origin and CSRF protection. The device polls with its private code and short-lived, audience-bound ES256 proofs. The server rejects replayed proofs, enforces per-request polling intervals and creates a registration atomically. Repeated claims after a lost response return the same device. Account passwords, browser sessions and device private keys never appear in authorization links. Remote authorization requires no browser-to-device connection. The CLI also prepares the loopback callback by default; the consent page offers both methods and the server fixes the selected method atomically. This is a device enrollment protocol with device-key proof, not a general OAuth authorization server or a claim of full RFC 8628 conformance.

Ownership is determined by the account that explicitly approves the request. The CLI cannot independently infer the intended account in advance. Keep authorization links private: a person holding an unconsumed link could approve it under their own authenticated account. They cannot claim device credentials without the device code and private key. Only authorize requests you initiated and verify the displayed account and fingerprint. Denial, expiry or browser-session revocation before a claim prevents enrollment. CLI cancellation and credential-save failure attempt to cancel the request and revoke any registration created before a lost response; failed cleanup is reported. The CLI prints the actual account after successful login.

The default local callback uses the same request and device key, plus PKCE S256, random state, exact issuer/redirect validation and one-use authorization codes (60 seconds). The local confirmation grant lasts five minutes, capped by the original request expiry. The listener binds only 127.0.0.1 on a random browser-safe port. Its temporary HttpOnly cookie uses SameSite=Lax to allow the cloud-to-loopback navigation; confirmation requires exact loopback Origin and CSRF. Once callback completion is selected, device polling waits for local confirmation rather than activating the registration. Both paths share atomic device creation and cancellation, so racing completions do not create duplicate devices.

Built-in accounts store salted scrypt hashes (N=32768, r=8, p=3; approximately 32 MiB per hash, two concurrent jobs per process), require 15–128 character passwords, apply account/IP throttles and cap concurrent password hashing. Recovery codes and browser sessions are stored only as SHA-256 hashes. Passwords and recovery codes are never stored in browser storage. Account UUIDs are immutable and independent of emails or provider subjects. Emails are globally unique associations. Password credentials belong to the UUID and only the current primary email can authenticate or recover them. External accounts never gain password credentials merely from having an email. Provider linking is explicit and bound to the initiating user and session; there is no email-based automatic merge.

Device keys are P-256, used for ES256 proof of possession against a fresh challenge and exact audience. The cloud stores public keys. Windows seals private keys with user-bound DPAPI; POSIX stores them in an owner-only file and directory. Root or the logged-in OS account remains trusted. SQLite is not encryption at rest: protect database, WAL, configuration, TLS keys and backups with host access controls or volume encryption. Cloud schema migrations are transactional and reject newer incompatible schemas. Audit metadata is retained for 90 days without Prompt bodies or credentials.

Local execution is authoritative. TurnStateService reduces/journals state independently of presentation; Feishu and Console adapters share that lifecycle, while Feishu retains its separate delivery ledgers. The local control service and Workspace become ready independently of Feishu connection and startup notification delivery. Connector startup retries with bounded backoff; its failure does not restart the host. The health response reports Feishu connection state separately. Durable approval decisions claim a request before sending and preserve ambiguous outcomes rather than retrying a possibly applied decision. Local snapshots, recovery and final-message ledgers remain intact. Feishu ownership is a binding to the Profile, and cloud account IDs do not replace Agent thread IDs or Feishu chat IDs.

## Build and verify

Run `npm run build` for the local client or `npm run build:server` for the cloud and admin package. Both build their browser assets. npm run dev:web serves frontend development assets; production always uses the built artifact. Host modules do not concatenate browser source at runtime. npm run typecheck, npm test and npm run package:smoke verify the installed package as well as source behavior. npm test includes a separate test:integration process for real OIDC/device/socket/DTLS integration, followed by the existing process and rendering suites. Package smoke also verifies local Workspace startup, safe restart and graceful shutdown without Feishu credentials.

npm run test:browser first verifies two independent self-service accounts, real CLI login/logout, browser consent, account switching, denial and CLI cancellation. Remote-authorization browser contexts are restricted to the cloud origin to verify that this path never calls the local device. A separate browser context verifies the default callback with the exact same CLI command, including local account confirmation and cancellation. It then launches an isolated real Chrome with a mock OIDC issuer, real SQLite/authentication/enrollment/relay/WebRTC and a deterministic PTY. Set AGENTBOT_TEST_BROWSER to the installed Chrome path on other systems. It exercises local/cloud pages at desktop and phone widths, raw previews, refresh, 768 KiB upload, direct SSE, direct terminal input, relay fallback, reconnect and logout revocation. It does not use your running Agent service. To exercise Docker's native email login and trusted HTTPS instead, set `AGENTBOT_TEST_CLOUD_ORIGIN` to the configured HTTPS origin (for example `https://192.168.1.10:9443`), `AGENTBOT_TEST_LOGIN_FILE` to a private JSON file containing the test account's primary email and password (the preserved login.json for a migrated local account) and the Node CA trust setting above. `AGENTBOT_TEST_LAN_ADDRESS` exercises physical-interface direct access; `AGENTBOT_TEST_WSL_HOST` adds a real WSL-to-Windows peer check. With `--policy relay`, set `AGENTBOT_TEST_FORCE_TURN=1` to assert an actual relay candidate. Set AGENTBOT_TEST_CALLBACK=1 to repeat Docker acceptance through the default local callback. The test revokes its own temporary device after completion.

For TURN verification set AGENTBOT_TEST_TURN_URL and AGENTBOT_TEST_TURN_SECRET for an isolated REST-auth TURN service. The browser must select a relay candidate. Optional AGENTBOT_TEST_CAPTURE=1 saves screenshots under .tmp through tests/browser/capture.py, which enables and verifies PMv2 in a fresh Windows process before capture; Python requires websocket-client and Pillow. Production identity-provider policies, certificates, external NAT/firewall paths and OS-specific installations still need deployment acceptance tests.

## Administration and invitation registration

The Workspace Wish Wall requires the updated device client, cloud service and standalone admin console. Allow request bodies up to 7 MiB on `POST /auth/device/wishes` at any reverse proxy for up to three compressed images (5 MiB combined, base64 encoded). Guest reads use `POST /api/wishes/public`; signed device requests provide posting, commenting, voting and personal state. Wishes, comments and images are public on this server. The public wall does not show author identities. In **许愿墙**, administrators can view wish authors, respond, change status, hide or restore wishes, merge duplicates and delete wishes.

The Docker stack also runs an independent administrator service with a separate database and hostname. See [account administration](account-administration.md) for bootstrap MFA credentials, signing keys, invitation enforcement, email-provider rules, legacy account migration and Google/GitHub extension boundaries. The public cloud origin and local direct Workspace behavior remain independent of administrator login.
