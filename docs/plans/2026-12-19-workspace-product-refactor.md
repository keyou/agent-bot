# Workspace product refactor

## Scope and invariants

Implement an independently built Workspace, an entry-independent local application, and an authenticated cloud device access path. Preserve the existing JavaScript/Web Components UI. Rsbuild owns browser compilation and static assets. SQLite remains the persistence engine for both local and cloud installations.

- Local loopback access needs no user login. Validate the physical peer, Host and browser Origin; never trust forwarded headers to grant local access. A LAN address is not a loopback connection.
- Cloud login uses OpenID Connect authorization code flow with PKCE, state and nonce through a maintained OIDC implementation. Store opaque session token hashes in SQLite and send only HttpOnly cookies. Production cloud origins require HTTPS.
- Device enrollment requires authenticated account approval and proof of possession of a locally generated device key. Pairing requests expire, are consumed once, and cannot replace an existing key. Authorization is scoped to device and Profile and is revocable.
- Local task execution and storage remain authoritative. Browser, Feishu and CLI use shared application services. Losing a connection never resubmits an ambiguous Agent request.
- Persist state before notifying optional presentation adapters. Feishu delivery ledgers remain durable and distinct from execution.
- The browser renders Markdown, code, diff and terminal views. The host resolves and authorizes resources and returns data with stable revisions.
- The Client SDK owns requests, subscriptions, binary streams, cancellation, backpressure and reconnect semantics. Protocol negotiation and capabilities are independent of UI bundle revisions.
- All remote transports require the same authorization checks. Pairing and control traffic do not grant arbitrary local HTTP forwarding.

## Implementation sequence

1. Extract the local application boundary, turn-state lifecycle and stable Profile principal. Make Feishu optional throughout startup, schedules, approvals and terminal access.
2. Define the versioned workspace protocol and SDK; implement a local transport with loopback protection.
3. Build the existing UI with Rsbuild, replace runtime source concatenation, migrate rendering to browser modules and serve the same artifact locally and in cloud mode.
4. Implement cloud SQLite migrations, OIDC sessions, device enrollment, proof-of-possession connections, scoped access and revocation.
5. Implement remote request/event/binary transport and device selection; connect task, file, terminal and service operations through the SDK. Add direct WebRTC paths with TURN fallback and bounded path selection.
6. Verify protocol, security rejection paths, restart/deduplication behavior, package installation, and actual local/remote browser flows. Update README, CLI help, examples, SECURITY and the managed skill.

## Verification

Baseline: clean branch `fix/task-execution-contracts`, package `0.1.29-alpha.2`; `npm run typecheck` passed before changes.

Each layer receives focused tests before integration. Final checks include full tests, typecheck, Rsbuild/backend build, package smoke, account/device isolation, replay rejection, expiry/revocation, loopback Host/Origin checks, concurrent approvals, disconnect recovery and viewport inspection. Run isolated services; never interrupt unrelated Agent work or mutate user runtime data for testing.

## Progress

- [x] Inspect current source, historical constraints and baseline typecheck.
- [x] Local application and identity.
- [x] State lifecycle and presentation separation.
- [x] Protocol and SDK.
- [x] Rsbuild and browser rendering.
- [x] Cloud account/device authentication.
- [x] Local/remote end-to-end integration.
- [x] Validation and documentation.

## Verified result — 2026-12-19

Validated on Windows with Node.js 24.15.0. All work remains in the working tree; no production service was restarted or deployed.

- `npm test` passed all four stages: 3962 unit tests, 3 cloud integration tests, 11 process tests and 7 rendering tests (3983 passed). One POSIX-only credential-permission test was skipped on Windows. The process suite includes real PTY behavior and shutdown.
- Final `npm run typecheck` and server compilation passed. Rsbuild compiled the frontend during the full test run; the combined package build and isolated installed-package smoke passed. A final package-content check passed after removing the unused backend Diff renderer. Its 34 file/Diff regressions passed independently.
- Installed-package smoke verified local Workspace without Feishu credentials, stable Profile identity, safe restart with a new worker PID, and CLI shutdown with isolated runtime data.
- The real Chrome browser acceptance passed with zero reported errors. It covers local/cloud pages at 1280px and 390px, refresh, browser-rendered Markdown and Turn previews, 768 KiB upload, direct SSE and terminal input, cloud relay fallback, direct reconnection and logout revocation. Desktop, mobile, device-list and terminal screenshots were inspected.
- Forced TURN acceptance selected a `relay` candidate using an isolated Pion TURN server with REST credentials. This proves the local UDP TURN path; external NAT/firewall paths and TURN TCP/TLS were not exercised.
- `npm audit --omit=dev` reported zero runtime dependency vulnerabilities. `git diff --check` passed.

The OIDC browser tests use an isolated mock issuer and the browser terminal uses a deterministic PTY adapter; production identity-provider policy, public HTTPS certificates and non-Windows installation acceptance remain deployment checks. Configuration, trust boundaries, commands and these limits are documented in `docs/workspace-deployment.md`, `SECURITY.md`, both READMEs and the managed CLI skill.

## Docker deployment follow-up — 2026-12-19

- Installed a dedicated Ubuntu 24.04 WSL 2 distribution, Docker Engine 29.10.2 and Compose 5.8.1. Official hello-world passed. Windows command shims, user PATH and hidden login startup are installed; the actual startup script was exercised successfully.
- Built and deployed the server image with Caddy, Dex 2.46.1 and Coturn. All four containers report healthy. Final application image ID: `sha256:ace2abc6faba93da37ebee061ed4f98a407acc68b9925bce45054edc0eb61ffc`. Named volumes preserve cloud/Dex SQLite and TLS authority across tested recreations. HTTPS is `https://localhost:9443`.
- Real Chrome acceptance used the deployed Dex OIDC provider and trusted Caddy certificate without disabling verification. Local and physical-interface pages passed at 1280px/390px; a request from WSL verified a non-loopback physical client. Markdown, files, 768 KiB uploads, direct SSE, terminal input, relay fallback/reconnection and logout revocation passed. Forced TURN selected a relay candidate; normal policy selected host/prflx candidates. The final run uses Windows system CA trust. Terminal browser tests use the deterministic PTY adapter; process tests separately exercise real PTY.
- Coturn uses an explicit relay address and Linux host networking. The initial bridge/wildcard relay-address combination caused peer permission rejection. Only the local relay's own private IP is allowed for local acceptance; other internal ranges remain denied. Windows startup regenerates addresses after WSL address changes.
- Added configurable physical-client IP/CIDR policy shared by Workspace and terminals. Default stays loopback; empty denies direct access. Host/Origin, forwarded-header and cloud scope checks remain mandatory. The requested current Profile is configured for `host: 0.0.0.0` and `directAccess.allowFrom: ["0.0.0.0/0"]`, with the prior YAML backed up.
- Regression coverage totals 4007 passing cases and one POSIX-only skip: 3986 unit, 3 cloud integration, 11 process and 7 rendering. The first unrestricted parallel run lost a worker; the full unit stage completed with two workers. Its two default-YAML assertion changes were corrected and the 17-case configuration file passed again. Final typecheck, combined build, installed-package smoke and diff whitespace checks passed.
- Browser failures revoke only their own test registration; earlier diagnostic registrations were revoked through the authenticated account API. The current Windows device was paired through the public CLI, with code/fingerprint verification and DPAPI key protection. Supported safe restart is scheduled to activate the host build, IP policy and registration after the current task finishes. This pending activation has not been represented as an already restarted host.

Evidence remains in `.tmp/docker-browser.log` (forced TURN), `.tmp/docker-browser-final.log`, `.tmp/docker-product-browser-report.json`, `.tmp/docker-unit-tests.log`, `.tmp/docker-config-tests.log`, `.tmp/docker-integration-tests.log`, `.tmp/docker-process-tests.log`, `.tmp/docker-render-tests.log`, `.tmp/docker-package-smoke.log` and `.tmp/docker-final-deployment.log`. Public-domain certificates, external Internet NAT/firewalls and non-Windows installation remain outside this local deployment acceptance. Changes remain uncommitted.


## IPv4 login deployment follow-up — 2026-12-19

- Migrated the canonical login origin from localhost to a LAN address (for example, `https://192.0.2.10:9443`). Caddy's certificate, Dex issuer/callback and Cloud origin use the same address. Existing credentials, SQLite volumes and Caddy CA remain intact; old settings are backed up under the private deployment directory. This supersedes the earlier localhost deployment address.
- Added configurable `--origin`, explicit `--allow-origin-change` and optional `--windows-listen-address`. A hidden bounded TCP forwarder binds the assigned Windows IPv4 and preserves TLS end to end into WSL Docker. IP clients omit SNI, so the gateway selects the configured certificate by default and rejects unknown HTTP hosts with 421. The launcher uses detached standard handles so a persistent helper cannot hold provisioning pipes open.
- Windows and an independent WSL peer both fetched the IPv4 health endpoint with CA verification enabled. Four containers are healthy. The installed Windows login startup script was exercised successfully and restored the existing origin and a single forwarding helper.
- Real Chrome accepted Dex login over the IPv4 origin with Secure/HttpOnly cookies. The Workspace browser suite passed local/LAN/cloud desktop and phone layouts, physical WSL peer access, Markdown/file previews, upload, direct events and terminal input, HTTPS fallback/reconnection and logout revocation. The browser suite uses its isolated local runtime and deterministic PTY. Additional authenticated checks rejected cross-origin mutation and missing CSRF with 403; a wrong HTTP Host returned 421. No other physical client or Internet network was available for this run.
- Revoked the old actual-device registration through the authenticated account API. Re-enrolled the same local Profile through the supported CLI at the new origin after verifying the code and fingerprint; the key is Windows DPAPI protected. Safe restart remains scheduled behind the current task, so the actual host's new registration is not yet reported online.
- The 2 focused deployment-network tests, syntax checks, combined build and whitespace checks passed. Existing backend/frontend application code did not change in this follow-up. The earlier full regression is recorded above; this follow-up did not repeat it.
- Each accessing device needs a route to the private IPv4 and must trust the public CA certificate. Only TCP HTTPS is forwarded from Windows; external TURN remains unverified and authenticated HTTPS/WSS fallback remains available. The direct local Workspace remains available on port 1423 (for example, `http://192.0.2.10:1423/workspace`).

Evidence: `.tmp/docker-ipv4-deployment.log`, `.tmp/docker-product-browser-report.json`, `.tmp/docker-ipv4-build.log`, the private deployment startup logs and the successful `.tmp/verify-ipv4-login.mjs` run. Changes remain uncommitted.
