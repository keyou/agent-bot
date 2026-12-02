# Security Policy

## Supported Versions

Security fixes are released for the latest published version of Agent Bot.

## Interactive Terminal Trust Boundary

Terminal management cards in the original command conversation/topic can close their associated Shell without browser credentials. They validate the current owner, exact card and action token. Eight-character URL tokens share `/terminal/<token>`; the server selects command or recovery behavior. Command links require password login before starting a Shell. Recovery links grant passwordless reattachment only while their original Shell is running, rotate browser authorization and revoke old access. Keep these links private. Retired recovery tokens stay reserved so they never become new-shell links; do not shorten the independent browser keys or card action tokens. Ended terminals cannot be recovered.

The browser terminal executes arbitrary commands as the Agent Bot OS user, outside Agent sandbox settings. Disable it with `terminal.enabled: false` or disable `fileViewer`. Terminal and Preview share `fileViewer` networking and the same origin, but not authorization. Raw files have a no-script response sandbox; rendered HTML has an opaque-origin sandbox without same-origin privilege or network requests. Do not remove those boundaries or serve other arbitrary scripts in this origin. Protect profile files/signing secrets with local user access controls.

HTTP terminals are supported for trusted LAN use; traffic is unencrypted. Network interception/tampering can compromise terminal traffic and credentials; password login is not transport encryption. Use HTTPS on untrusted networks or the Internet, preserve Host/Origin and proxy WebSocket upgrades. Never log terminal credentials or traffic.

New or unstarted Shells require the terminal password, configurable through owner-only `/settings` > Advanced. The public default is `123456`: while it remains configured, the login page prefills it and automatically connects after five seconds. Anyone with a command link can therefore start a Shell under the default configuration; set a strong custom password before exposing the service. Custom passwords are never sent to the page or prefilled. Editing or leaving the login page cancels the countdown; automatic login still uses server-side authentication, rate limits and restart protection. Saved grants and running-Shell recovery do not wait for the countdown. Browser keys live in sessionStorage, not URLs; access to that browser tab or OS account is inside the trust boundary. Shells can read host files and other environment credentials even though internal Feishu/Agent Bot variables are filtered. Shell profiles also execute as that user.

Disconnecting retains the Shell for thirty minutes; a successful authenticated reconnection cancels this deadline and restarts thirty idle minutes, but command output does not extend the disconnect deadline. A connected foreground page with fresh visibility heartbeats prevents idle closure; hiding it starts thirty minutes of input/output inactivity. Either timeout closes it. Explicit close, the eight-hour absolute limit and service shutdown still end it. Detached processes may survive. Safe restart waits for active terminals; forced restart interrupts them.

## Project Workspace Trust Boundary

Workspace links authorize read-only access to the selected directory and its descendants, including uncommitted and hidden project files. Turn Preview can contain such a link; do not share either with people who must not read the project. Each request verifies the root-specific signature and rejects traversal, Git internals and symlinks/junctions escaping the root. File content is escaped source, Markdown with raw HTML disabled, or sandboxed raw content. Workspace authorization does not authorize Agent prompts, file writes, Git mutations or terminal execution. Git status/diff disable filesystem monitors, external diff/text conversion and clean/process filters; preserve those restrictions so browsing an untrusted repository cannot execute its configured commands.

Markdown rendering disables raw HTML and confines local links and images to signed requests for the same workspace root. Complete Diff reads scoped HEAD/index blobs and worktree files; it compares decoded snapshots through temporary files in an isolated system-temporary directory, removes them after the request, and never writes project files, the index or Git objects. Preserve size/line limits, raw-file sandboxing and the trusted, strict-mode diagram renderer.

Workspace URLs can include the selected task ID, a Turn reading anchor, relative file paths, tabs, filters and right-panel layout. Directory expansion, loaded page counts and tree scrolling remain in local browser storage, scoped to the task (or the project for a guest). The URL carries no file contents, conversation text or login credentials. URL state does not expand a signed root’s authorization; every restored file request still passes its signature and path checks.

Workspace Tasks, Chat and the embedded terminal use one login and require a configured Feishu owner. If `terminal.password` is omitted or still `123456`, **anyone who can reach Workspace can sign in automatically**, including through LAN addresses and public reverse proxies. They can access the Profile's App Server tasks and run a Shell with the host user’s privileges when Terminal is enabled. Set a strong password and use HTTPS before exposure, or restrict access at the network or proxy. The old `AGENT_BOT_WORKSPACE_PASSWORD` no longer applies. Same-origin and CSRF checks do not restrict who can enter a passwordless Workspace; signing out is not a lock in this mode. Browser drafts are scoped to the current tab.

A signed file link or terminal locator is not a login. The embedded terminal requires the same origin-bound HttpOnly, SameSite workspace cookie for its page, connection requests and WebSocket. The locator is scoped to the signed physical project root, owner and tab instance. Browser connection keys alone cannot reopen an embedded Shell. Logout, expiry, owner/password change and server restart invalidate both task streams and embedded Shell sessions. Restart gating, same-origin Host/Origin checks and terminal limits still apply. Terminal frames accept launch and visibility messages only from their same-origin parent. Terminal links from Feishu command cards retain their separate password login and recovery policy.

Workspace web frames accept only external HTTP(S) targets without URL credentials, allowing scripts/forms but never shared-origin access, top navigation or popups. Do not proxy around site framing policies or embed arbitrary same-origin pages as trusted terminal content. Web targets, filters and layout may appear in shared navigation URLs; passwords and terminal browser grants must not. Metadata prefetch/search is bounded and never traverses symlink directories.

## Reporting A Vulnerability

Do not open a public issue for a suspected vulnerability.

Report it through [GitHub private vulnerability reporting](https://github.com/keyou/agent-bot/security/advisories/new). Include the affected version, reproduction steps, impact, and any suggested mitigation.

The project will acknowledge the report, investigate it, and coordinate disclosure and a fixed release when appropriate.
