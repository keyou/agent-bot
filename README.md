<p align="center">
  <img src="assets/kaka.svg" alt="Agent Bot Logo" width="180">
</p>

# Agent Bot

Use local Codex, TraeX, and compatible ACP agents through Workspace, Feishu or the console.

[Website](https://keyou.github.io/agent-bot/) | English | [简体中文](README.zh.md)

Agent Bot runs on your computer and connects a Feishu bot to your local coding agents. Send a message to start working; the bot updates a progress card while the agent runs and sends the final answer as Markdown.

A thinking card appends the current Turn's model and reasoning effort to its existing subtitle, for example `· gpt-6.2-sol · xhigh`. It omits unavailable values and does not show a Provider or field labels. The body still names the Agent while connecting or waiting for the first progress update, without repeating the settings. Later settings changes do not relabel a running or completed Turn.

For Codex and TraeX, the card shows reported subagent dispatches and waits separately from commentary. A submission receipt or an empty wait result does not mean the work finished. If the parent returns early, Agent Bot holds the final reply until the outstanding subagents finish. It checks only their latest Turn summaries. A failed child during this wait produces a failure notice; repeatedly unavailable results are marked unverified, not successful.

In Workspace, Codex and TraeX subagents with an explicit parent thread appear as collapsed rows in that task’s timeline. Select the robot icon or its label to see the instructions, tool calls, file changes, and replies. Follow-ups stay in the same row. Searching a subagent’s messages opens the parent task and expands the matching row.

TraeX notification-only turns after requested work finishes are ignored, including when usage, compaction or retry events arrive first. Workspace hides previously saved, finished notification-only turns from the conversation and turn count without deleting their records. Real user turns remain visible. Missing legacy parent links are repaired when reading Workspace history, while Reset, Fork and imported-history boundaries are preserved.

Cards, task lists and Turn Preview show **Unverified** when execution cannot be confirmed. Connection loss is not a failed or completed task; a later verified result updates the same card. Preview connectivity and final-message delivery are tracked separately from execution.

If Feishu rejects email-like text, the bot retries the affected message or card once with the address displayed as `name [at] domain`; the original local record is preserved. Both English and Chinese rejection responses are supported. If Feishu still rejects the detailed terminal card, the same card shows the execution result with links to the saved record. Ending execution clears the running reaction even when card or final-answer delivery fails.

The independent administrator service manages users, devices, invitations, registration policy and cloud service status. Every user has one permanent UUID with separately associated emails and external identities. Email registration rejects occupied addresses, and only the current primary email can log in with a password; external registrations use their linked provider. Display names never authenticate. Each invitation allows up to 100 successful registrations within seven days; generating another link leaves earlier valid links usable. Users can view their successful invitees in their account portal. The old invitation mechanism and records are removed on upgrade. The bundled Dex service has been removed; existing local users retain their UUID and devices through migration. See [account and administrator deployment](docs/account-administration.md) for MFA bootstrap, legacy account migration and identity-provider extension.

Signed-in local and online Workspaces share the same avatar menu. **Device management** and **Security center** open in a new tab; **Switch device** opens the device list in the current tab. **Share invitation** opens the invitation page from a local Workspace and a sharing dialog from an online Workspace. Online account actions use the website's browser session. Workspace preferences follow the AgentBot profile, not the signed-in account.

**Sign out** in an online Workspace ends the current browser session and its remote connections without unbinding devices. In a local Workspace, signing out disconnects the current device registration after confirmation.

Public account sessions expire after **30 days without activity**. Opening or returning to a visible page and trusted clicks, typing or scrolling gestures renew the server session and its HttpOnly cookie through a same-origin, CSRF-protected request, coalesced to at most once per minute per page. Background polling, connection heartbeats and incoming messages do not renew login. Activity in WebRTC Workspaces and cloud terminal pages also renews it. Expired or revoked sessions require a new login. Administrator sessions retain their separate one-hour maximum and 20-minute idle timeout.

The device management page includes copyable registration commands for the current site and an expandable Prompt to give an Agent running on the target computer. The steps cover first-time initialization, browser authorization, service startup and registration verification. Use Node.js 22+ and a client whose `agentbot --help` lists `login --server`; an older client without that command cannot register through this flow.

## What You Can Do

Recovery separates reattachment from resubmission. Only durably confirmed unsubmitted requests may retry automatically. Known active turns are reattached; ambiguous timeouts, disconnects and missing turn IDs are marked unverified without replay or timestamp-based adoption. Automatic queue dispatch pauses while unresolved, preserving queued messages; inspect execution records and send a new message to continue. Transient errors after submission no longer replay the original Prompt.

Stop persists its cancellation boundary before network operations. Pending preparation, retries and automatic continuations accepted before Stop cannot launch afterward, including after restart. An unsuccessful interrupt remains requested, not silently undone; termination is reported only when verified. Stop does not delete independent queued messages or future schedules. A new explicit instruction can start new work.

When Codex or TraeX confirms a user-initiated Stop in a managed session, Agent Bot tries to add a note to the model's context before the next turn: do not resume the cancelled work unless the user explicitly asks. This neither starts a turn nor changes the next message or erases history. Pausing for restart and **Stop and resend** do not add this note.

`/turn <id or index>` details show the execution source, original instruction ID, dispatch time, optional parent Turn/planned time, and actual Agent/Provider/model/thinking/permission settings at submission. This metadata survives restart; ordinary progress cards are unchanged, and historical records without provenance are not guessed or backfilled.

- Use your existing local Codex or TraeX login from Feishu
- Create, continue, switch, fork, and stop tasks
- Reset the current conversation from any successfully completed progress card
- Collaborate with text, images, files, quoted messages, merged-forwarded chat records, group chats, and topics
- Queue follow-up Prompts or add instructions while a task is running
- Automatically retry proven pre-submission transient failures
- Continue existing work after Agent Bot restarts
- Run through the local Console UI without Feishu

## Local and cloud Workspace

**Composer commands and skills:** type `/` at the start of a message for commands, or `$` / `@` at a word boundary to find installed skills. The attachment **+** menu also offers **Choose skill**, including on mobile. Search by name or description, inspect the source and skill file, or refresh the list. Skills come from the selected Agent and project on the connected execution device/Profile, not the phone, browser or cloud server.

| Composer command | Action |
| --- | --- |
| `/skills` | Open the skill picker |
| `/model` / `/thinking` | Open the existing model or reasoning selector |
| `/permissions` | Choose automatic execution or confirmation |
| `/new` | Open a new task with inherited settings and carry the draft |
| `/fork` | Branch from the latest completed turn and carry the draft without stopping the source |
| `/queue` | Queue the message for a later turn |
| `/help` | Show these commands |

Use ↑/↓ to move, Enter/Tab to choose and Esc to close. Choosing a skill inserts `$name` or `@name` at the cursor in the message box, preserving the prefix you typed, not in the attachment strip, without sending. The **+** menu and `/skills` use `$name` by default. Email addresses, URLs, escaped text and code do not trigger skill candidates. Delete the reference from the text to deselect it; choosing New/Fork requires a second Enter. Chinese IME confirmation does not select or send. Candidates take keyboard priority over input predictions. Unknown slash commands are not sent unless you explicitly choose **Send as plain text**. Workspace does not forward arbitrary CLI slash commands and does not offer `/stop` or `/status`; the existing Stop button remains available. The global Ctrl/Cmd+P palette keeps its separate `@` and `>` modes.

Selected skill references survive draft restore, Workspace-to-Workspace copy/paste, queues, schedules and editing/resending a message. Copying outside Workspace produces readable `$name` / `@name` text instead of a portable executable reference. Switching Agent or project revalidates the selection; disabled, missing or unsupported skills block submission until removed or reselected. Codex and TraeX receive native structured skill inputs alongside the readable `$name` / `@name` text; skill files are not expanded into the message. No skill installation, upgrades or cross-Agent migration are performed.

Workspace chat displays standalone `visualize` references in agent answers as interactive charts in regular or wide layouts. Each chart runs in a sandboxed frame and reads an HTML fragment (up to 1 MiB) from the task project or an added directory. Reopening a conversation loads the local file again, so moving or deleting it makes the chart unavailable.

Open **隐私与安全** on the homepage for source links and self-hosting instructions. Registering a computer does not upload project files. The AgentKaka relay processes file, conversation and terminal content in transit without writing that content to server files, databases or audit logs.

Workspace prefers an available WebRTC channel. Direct traffic bypasses the cloud relay, and TURN forwards encrypted packets. During setup or when WebRTC is unavailable, HTTPS/WSS forwarding terminates TLS in the cloud, which can read forwarded content. Check the network icon in Workspace for the active routes. Online models and Feishu separately process content sent to them.

Sign in or register on the [AgentKaka homepage](https://agentkaka.com). Open an online computer from **我的设备**, review browser logins in **安全中心**, or use **个人资料** and **邀请朋友** to manage your account. The website and Workspace share a light or dark theme on the same origin.

The local Workspace user menu shows the same device registration as `agentbot device status`. Choose **登录** to open a new tab, sign in if needed, then confirm the account and computer. AgentBot registers and connects the computer automatically. **退出登录** disconnects this Profile and revokes its device registration, leaving the website session and local access rules unchanged.

The menu and `agentbot login` default to `https://agentkaka.com`. For a private deployment set `connection.server` to its HTTPS origin in `~/.agent-bot/config.yaml`. An explicit CLI `--server` overrides it for that registration only.

Select the pencil next to the device name in the Workspace user menu, even when signed out, or rename an online device in Device Management. The name lives in the device's Profile `config.yaml` under `workspace.deviceName`. It survives account changes and does not change the system hostname. The browser caches the last synced name per service origin, account and device. Offline devices show that name, or their registration name if there is no cache. The Profile takes precedence on reconnect. The server does not persist renames.

Online Workspace, account links and Feishu cards use the service address chosen at registration. A background reconnect to another address does not change these links. To change the service address without registering again, run `agentbot device set-server --server https://workspace.example.com`. The new address must verify the same server and device registration.

Email account passwords must be 8 to 128 characters long. Device login, status checks, reconnects and logout use server time for signing, falling back to the HTTPS `Date` header on older servers. Existing devices do not need to be paired again.

In cloud Workspace, open **Security Center** (安全中心) in the account menu or on My Devices to review active browser sessions and the last 90 days of successful logins. Sign out one login at a time. Its live remote connections and web terminals close without unpairing a computer or stopping submitted Agent tasks. This does not manage direct local access.

Workspace uses one Client SDK over separate protocol and transport layers. Local HTTP/WebSocket, cloud relay and WebRTC share request and event semantics; adapters own path selection and connection details. Live subscriptions migrate to WebRTC when available while preserving their event cursor. Writes and terminal input are never replayed automatically after a transport failure. Local direct access remains unencrypted HTTP/WS without account login. See [communication architecture](docs/workspace-communication.md) for module boundaries and extension contracts.

The Workspace model menu shows upstream model load when available. Choosing a Provider, model, context size or reasoning effort keeps the menu open. Click outside, press Escape at the top level, or click the model button again to save only the final selection. Browsing models does not switch Providers. A running turn keeps its Provider until it finishes. Sending waits for the save; a failure restores the last confirmed settings and shows an error.

Click a model with multiple context sizes to reveal Standard / Max and the token limits. New selections default to Standard. The saved choice survives restarts and forks. TraeX model metadata is reused for up to 30 seconds. With Codex routed through TraeX Bridge, the model menu can also show Bridge load. When the Bridge reports a queue, Workspace, progress cards and Turn Preview show the wait and any reported position. Load and queue position are independent.

Workspace supports installation from Chrome's **Install app** menu on trusted HTTPS sites, or Safari's **Add to Home Screen** on iOS. The cloud app opens **My devices**; a local installation opens that host's Workspace. It runs in a standalone window and still needs a live connection. Multi-size icons up to 1024px are supplied for browser shortcuts and installed apps.

When installation is available, Workspace shows a floating prompt. Closing it hides the prompt for seven days. Choosing **不再提醒**, cancelling the browser's install dialog or installing the app stops reminders. On iOS, select **已添加** after adding the app to the Home Screen. The browser stores this preference separately for each site.

Run `agentbot init` to start local Workspace without signing in or configuring Feishu; `agentbot server status` prints its URL. Use `agentbot server start` to start it again after stopping. Rsbuild builds an independent frontend; the same static artifact runs locally and in the cloud, with Markdown, Diff, files and terminal views rendered in the browser.

If Feishu is configured, Agent Bot tries to connect up to three times at startup, allowing eight seconds per attempt and waiting one second and then two seconds between attempts. On ordinary startup, if all attempts fail, signed-out Profiles stop and signed-in Profiles keep retrying in the background. During an update, a reconnected online Workspace or the original Feishu bot is enough. Startup card delivery does not delay readiness.

The `@keyou007/agent-bot` npm package runs your local agents and Workspace. `agentbot server` manages this local process. To host your own cloud, build the separate `@keyou007/agent-bot-server` tarball with `npm run package:server` in a source checkout. Install it on the server, configure `cloud.example.yaml` and run `agentbot-server cloud serve --settings <path>`. Configure HTTPS and either OIDC or self-service email accounts, then run agentbot login --server https://your-domain on the host. Open the authorization link on any computer or phone. An existing browser session goes directly to consent; otherwise sign in or register first. The same command supports both completion methods without flags: on the AgentBot computer choose the default local callback and confirm the account on its loopback page; on another computer or phone choose remote authorization, and AgentBot polls the server to complete login automatically. Both methods automatically link this computer to the account you approve. A running host starts connecting immediately after login and disconnects on logout. Changing the device server also refreshes the connection in place. Active tasks continue without a restart. A stopped host reads the registration on startup. No public inbound access is required. `agentbot logout` revokes the device on the server and removes its local credential. If verification fails, the credential is kept so you can retry. For a legacy device credential, run `agentbot login` again and confirm the account. The old credential is replaced only after successful authorization. Relay is immediately available, WebRTC is negotiated when reachable, and TURN is configurable. See [deployment, revocation, upgrade and validation guidance](docs/workspace-deployment.md).

`agentbot device status` verifies the saved device credential with the server. Confirmed revocation reports an invalid authorization while preserving the local credential. The background connector stops retrying it. Re-login replaces it atomically only after fresh authorization succeeds; cancellation or failure leaves it intact. Network or TLS failures preserve the credential and report an unknown state (`paired: null`, `valid: null`, exit code 2). Local direct Workspace access remains independent of this cloud authorization.

### Desktop Workspace

The [Electron client](desktop/README.md) opens the CLI's default local Profile (`AGENT_BOT_HOME` or `~/.agent-bot`) and shares its tasks, projects and settings. Signing in through the system browser automatically registers this computer and opens Workspace. No separate device confirmation is needed. Existing device registrations stay intact. Choose **跳过登录** to work locally without a cloud account or Feishu. Click **登录** at the top right of Workspace to sign in later. Your avatar then opens the account menu. Both local and remote tasks use the bundled interface. Choose the execution device above the message box when creating a task. Tasks stay on the chosen device and Profile. Files and references stay with their source when carrying a text draft to another device.

The desktop toolbar shares the title bar. On Windows and Linux, click the menu button in the upper left or press `Alt+F` to open the main menu. Click the search icon next to the sidebar button to open the command palette.

Desktop shows the account already signed in to the local service. Access to other devices may require browser authorization for that same account. Confirming sign-out signs both the client and the local service out. The file panel button is pinned by default. Drag tools between the title bar and **…** to pin, unpin or reorder them. Open the terminal from **☰ → 视图 → 终端**.

Workspace asks for confirmation on quit only when a terminal reports a running command. Unsent text, attachments, annotations and references stay on this computer for the next time you open the same workspace. Temporary tasks do not retain drafts.

The Windows x64 installer lets you choose the install folder, desktop shortcut and launch-at-login setting. You can keep browsing the Workspace tips after setup finishes. Upgrades reuse the existing folder. If WebView2 is unavailable, the offline NSIS wizard handles setup. See [Windows installation](desktop/README.md#windows-安装) for the client-only and bundled editions.

Build the repository, then run `npm --prefix desktop ci` and `npm --prefix desktop run dev`. The optional combined installer includes an isolated Node runtime and the client CLI. See the [design and acceptance criteria](docs/specs/2026-12-30-agentbot-workspace-electron-design.md).

### Desktop and paired LAN access

Desktop loads its bundled UI and shares the CLI's default Profile. When running `agentbot login`, use the Profile link on this computer to authorize the user and register the device together. The alternative link only registers the device. Existing device registrations may still need user authorization for access to other computers. A native session lasts only for the current process if the OS credential store is unavailable.

The TLS listener is off by default. Start the service on the execution computer. Remove any existing unauthenticated non-loopback HTTP access and replace the example address with that computer's private IPv4 address.

```powershell
agentbot lan enable --host 192.168.1.20 --port 8443
agentbot lan invite
agentbot lan status
agentbot lan approve <request-id>
```

On the second computer, open the execution environment menu when creating a task. Paste the single-use invitation or import the image from `agentbot lan invite --output pairing.png`. Invitations expire in five minutes. Verify the request ID on both computers before approval. Approval grants full Workspace access including files, terminal and settings. Use `agentbot lan revoke <id>` to revoke a device or `agentbot lan disable` to stop listening while preserving existing pairings.

On first use, AgentBot stores the Profile's LAN CA private key in the OS credential store. Linux requires Secret Service. Trust is scoped to the pairing. AgentBot does not install the CA in the system trust store. Service restarts and automatic server certificate renewals preserve existing pairings.

If the IP or port changes, run `agentbot lan disable` and bind the new address with `agentbot lan enable`. Copy the `origin` from `agentbot lan status`. Close any Workspace windows for that device and use the edit button next to its name in the execution environment menu. The client verifies the original device identity before saving the address.

For browsers, supply a trusted certificate and key when enabling LAN access and use `agentbot lan invite --browser`. See the [connection design](docs/specs/workspace-client-transport.md#72-局域网直连).

## Quick Start

### Requirements

- Node.js 22 or later
- At least one supported App Server Agent: Codex or TraeX
- Codex 0.162.1 or later when using Codex (TraeX and ACP Agents have separate versions)
- A completed local login for the Agent you plan to use

Check the installed Agents and their login status:

```bash
codex --version
codex login status
traex --version
traex login status
```

You can continue once either Codex or TraeX is ready. `agentbot init` checks both and can help install or upgrade them.

### Install

```bash
# Install the stable version
npm install --global @keyou007/agent-bot
# Install the Alpha version to try the latest features
# npm install --global @keyou007/agent-bot@alpha
agentbot --version
agentbot --help
```

See the [technical reference](docs/technical-reference.md#development-and-source-installation) to install from source.

### Initialize

```bash
agentbot init
```

Initialization checks Codex, TraeX and any installed Antigravity CLI with ACP support. Missing or outdated Agents are listed with the appropriate install or upgrade commands. Agent Bot saves its configuration to `~/.agent-bot/config.yaml`.

Codex's minimum supported version is checked locally even when the npm registry is unavailable. An older Codex cannot be selected during fresh setup; existing Profiles using it must upgrade before initialization continues. The runtime also checks the actual App Server version at startup and reports an upgrade instruction instead of using legacy full-history fallbacks. Run `codex update` (or `npm install -g @openai/codex@latest`), then safely restart Agent Bot.

By default `agentbot init` sets up the Profile and starts Workspace without creating a Feishu app. `--skip-feishu` remains an alias. If Feishu is configured, ordinary startup and restart wait for the bot to connect when signed out. Signed-in Profiles connect to the bot in the background.

For Feishu, run `agentbot init --feishu`. Use `--reconfigure-feishu` to replace an existing bot. Both commands wait for the configured bot to connect. Only explicit Feishu setup includes the following steps:

1. **Create the bot.** This creates a Feishu app with the standard basic messaging configuration and saves its App ID, App Secret, and authorizing user. This step cannot be skipped because Agent Bot cannot connect to Feishu without it. Permissions already provided during creation are not repeated below.
2. **Add the remaining permission, event, and callback.** This step adds only:

    | Type | Permission, event, or callback | Purpose |
    | ---- | ------------------------------ | ------- |
    | Permission | `im:chat:delete` | Let `/dismiss` dissolve a group created and owned by the bot. Without it, other Agent Bot features still work. |
    | Permission | `im:chat:update` | Sync Workspace task titles to groups created by Agent Bot. |
    | Event | `im.chat.updated_v1` | Detect group renames and synchronize them to Agent task titles. |
    | Callback | `card.action.trigger` | Enable card button interactions. |

3. **Optionally add the all-group-message permission.** This final step appears only after choosing to receive all group messages. The `im:message.group_msg` permission lets Agent Bot receive ordinary group messages that do not @ the bot, and Feishu requires it to be added manually in the Developer Console and published in an app version. Entering `Y`, reaching the timeout, or leaving the version unpublished does not fail initialization; group conversations simply remain mention-only. Mention-only mode never requests this permission.

After the Feishu WebSocket connects, Agent Bot tries to send a private welcome card. A failed card delivery does not invalidate a working connection.

Agent Bot includes a keepalive mechanism that automatically reconnects after Agent Bot, Codex, or TraeX crashes.

### Antigravity via ACP

Install the [Antigravity CLI](https://antigravity.google/docs/ide/extensions/acp/), run `agy` to sign in and check `agy acp --help`. Agent Bot starts the CLI over stdio. On first interactive setup, select Antigravity in `agentbot init`. For an existing Profile, merge the following entry into the existing `agents` map in `~/.agent-bot/config.yaml` and run `agentbot server restart --reason "Enable Antigravity"`. Other Agents and your default stay in place.

```yaml
agents:
  antigravity:
    kind: "acp"
    title: "Antigravity"
    command: "agy"
    args: ["acp"]
    env: {}
    defaults: { permissionMode: "confirm" }
```

In Workspace, choose Antigravity from the new task's model menu. The first message opens a session and the Agent supplies its available models and reasoning levels. Image support depends on the handshake. Further messages queue during execution. Confirming a switch from another Agent creates a task with the default model and imports the conversation. Archiving closes the local task and leaves the Agent's history intact. ACP tasks do not support reset or temporary sessions. After a restart, Agent Bot asks the Agent to resume or load the original session. If it cannot, local history stays available and continuing requires a new task.

### Native ACP branches

For an ACP agent that advertises `sessionCapabilities.fork`, such as OpenCode 1.17.0, use the branch button on the last answer, `/fork` or `agentbot task fork`. The last turn must have completed successfully and the task must be idle. The new task uses the agent's own copy of the conversation and inherits the working directories, model and permissions. A branch in Workspace links back to its source. Earlier turns are unavailable because this integration does not send a history cursor. The same rule applies to `/forkgroup` and Feishu topic branches.

To use an installed, configured OpenCode CLI, add this entry under `agents` in your Profile and restart Agent Bot safely.

```yaml
  opencode:
    kind: "acp"
    title: "OpenCode"
    command: "opencode"
    args: ["acp"]
    env: {}
    defaults: { permissionMode: "confirm" }
```

### Start And Stop

Start the service:

```bash
# Start the service after signing in.
agentbot server start
```

Check the service status:

```bash
agentbot server status
```

Stop the service:

```bash
agentbot server stop
```

Safely restart the service:

```bash
agentbot server restart
```

It waits for currently running Agent tasks to finish before restarting, allowing every task to complete normally. When an Agent invokes the CLI, the status card returns to its source task; from an ordinary terminal it goes to the configured user's private chat. Add `--task <task>` to override either destination. When triggered from a Feishu topic, both restart status and the post-restart startup card return to that topic.

Safe restart also waits for incoming-message handling, including acknowledgement, attachment transfers and card actions. Feishu and Workspace remain usable while a safe restart is waiting. New manual messages delay the restart until their work is done and the quiet window has elapsed again. After sending restart notifications, Agent Bot rechecks activity and only then pauses dispatch. Feishu messages received during the final shutdown handoff are saved with their original routing and attachments; Workspace requests not yet accepted can be retried after the service returns. If the service stops while reading a quote, downloading attachments, or loading a task, it can resume the original message on startup without another acknowledgement reaction. This applies only to ordinary messages less than twenty minutes old that have not been submitted. Agent Bot checks again before submission that the task has not changed, no Stop occurred, and no newer message arrived in the conversation or shared task. A provably unprocessed Stop is applied before Turn recovery. Already handed-off work uses normal Turn/queue recovery; ambiguous or expired messages are not replayed and receive a retry notice. Legacy deduplication records without a saved message body are never replayed.

The safe-restart card offers `Cancel` and `ForceRestart`. Clicking `ForceRestart` immediately starts the pending restart without waiting for tasks, final deliveries, or the quiet window, and may interrupt running tasks. If a prepared update is waiting, it applies that update and restarts immediately. Cancelled, superseded, or already-triggered plans cannot be forced again.

Each displayed running task shows its bold title and current Prompt instead of its task ID; the Prompt is collapsed to one line and truncated to 40 characters with `...`. A `Stop` action interrupts only that task, including tasks in other conversations. The card refreshes automatically as tasks stop; the safe restart continues waiting for the remaining blockers.

The card also lists blocking terminals by their eight-character token, directory, activity and browser-connection state, with the current command when available. Shells confirmed to be idle do not block safe restart. Shells that are starting, shutting down, running a command, or whose command state is unknown still block it. PowerShell with PSReadLine reports accepted commands and prompt-idle state; other Shells show the foreground process where available, otherwise **unknown**, not a guessed command. Command text is shortened on the card. Only the configured owner can click **End Terminal** to interrupt that Shell; safe restart waits for its exit and all remaining blockers. Stale or cancelled cards cannot end terminals.

To start Agent Bot automatically at user login:

```bash
agentbot server autostart enable
agentbot server autostart status
agentbot server autostart disable
```

Autostart is configured separately for each Profile. Disabling it does not stop the currently running Server.

On macOS, generated LaunchAgents use `ProcessType=Standard`, not `Background`, for user-requested Agent and build work. Existing registrations need `agentbot server autostart enable` again with the upgraded CLI; this overwrites the same Profile's plist without interrupting active tasks. The already-loaded LaunchAgent still needs to be reloaded: after work finishes, log out and back in (or arrange an explicit launchd reload). A normal `agentbot server restart` alone does not replace the loaded policy or remove it from the existing process tree.

### Update Or Uninstall

The recommended way to update a global npm installation is:

```bash
agentbot update
```

Stable installations check the stable channel by default; Alpha installations stay on the Alpha channel. Use `--stable`, `--alpha`, or `--version <version>` to choose explicitly. When the service is running, Agent Bot sends a safe-restart card, waits for active tasks to finish, updates, and restores the service automatically. If no task is active, the update restarts the service immediately. Source checkouts and `npm link` installations are never modified by self-update.

`agentbot update` displays preparation and installation stages and waits for the final installation/service-readiness result. A failed or rolled-back update exits with a nonzero status and shows the actual failure reason. `--json` keeps the final result on stdout and progress on stderr. Use `--background` to return after scheduling; the output includes the log/result paths. Agent-hosted invocations also return after scheduling so the invoking task can finish instead of blocking its own safe update.

On Windows, Agent Bot invokes npm's JavaScript entry directly without shell argument expansion, preserving paths containing spaces or special characters. Internal command windows stay hidden, while progress and errors remain visible. The independent observer never opens SQLite. After the safe handoff begins, the updater allows the recorded old service, Agent and preparation processes 10 seconds to exit, then force-terminates only those still running and verifies their exit before replacing native modules. The old Supervisor is terminated first to prevent it from restarting the old Worker; the updater never kills its own process tree or unrelated instances.

An attempted installation starts Agent Bot even if it was previously offline. Success starts the new version; failure rolls back and starts the previous package or the complete backup. The handoff saves recovery checkpoints for unfinished tasks, allowing update-interrupted tasks to recover even beyond the normal 20-minute window. Recovery retains the original conversation, checks remote execution before continuing, and never overrides a user Stop or blindly repeats completed work. If the OS denies termination or no valid package can start, the updater reports that failure rather than claiming recovery succeeded.

Before downloading a candidate, Agent Bot checks the target release's Node.js and configured Agent requirements. It rechecks before switching versions. A missing, incompatible or unverifiable required Agent blocks the update without restarting the service or upgrading the Agent. Preparation failures also leave the installation running as it was.

The updater backs up your Profile configuration and task database. If you had online Workspace or configured Feishu, the first of these connections to recover is enough. The other keeps trying in the background. For local-only use, the updater checks the original Workspace address and access settings. Service startup and remote reconnection each have a 90-second budget. Verification failure triggers rollback; failed startup card delivery does not.

Rollback uses the local package snapshot first. The same connection rule applies after rollback. If no remote entry reconnects in time, the old service stays running and keeps retrying. The update result lists the unavailable connections.

The Feishu `/update` card shows preparation stages in place. During installation, initialization, service startup or rollback, the standalone updater continues updating the same card even while the service is offline. Failures include the actual diagnostic and rollback result; notification errors are recorded in the local update log and do not trigger an otherwise unnecessary rollback.

In Workspace, open the user menu and choose **Check for updates**. The avatar indicates an available update, progress or failure. Review highlights and choose **Update now** to start preparing the update. **Workspace settings → Software update** controls automatic installation (`updates.enabled`, on by default) and whether to include Alpha releases (`updates.alpha`, off by default). Changes take effect immediately on the connected device. Update controls are the same for loopback, allowed direct clients and online sessions. Turning off automatic updates does not disable manual checks.

The device checks daily at a persisted random time between 10:00 and 17:00 local time. With automatic updates enabled, a new version starts a 60-second countdown. Cancel in Workspace or on the optional Feishu card to skip that version, or start preparation early. Updates require no login when Feishu is not configured. Failed notifications and unavailable release notes never block updates. Downloads and verification happen in the background. Installation waits for active work, final replies and the quiet window before restarting. Workspace reloads after activation. Source checkouts and `npm link` installations can check but cannot self-install. Downgrades are not offered.

Send `/update` in Feishu to check the latest stable and Alpha releases together, read their release notes, and choose an **Update <version>** button. The card shows short release highlights with a link to the complete changelog. Only the configured bot owner can start installation; checking does not install anything. Older or already-installed versions have no update button. Preparation happens in the background, then installation waits for tasks and final replies to finish before a safe restart. The existing rollback protection applies. This manual command remains available when automatic checks are disabled; source checkouts and `npm link` installations can view releases but cannot update in place. If a choice expires or a download fails, send `/update` again.


To replace the global package manually, stop the running service first:

```bash
agentbot server stop
npm install --global @keyou007/agent-bot@latest
agentbot init # Update the Profile and start the Server
```

To uninstall, remove the startup registration and stop the service first:

```bash
agentbot server autostart disable
agentbot server stop
npm uninstall --global @keyou007/agent-bot
```

Uninstalling the npm package does not delete user data under `~/.agent-bot`.

### Multiple Profiles

Multiple Profiles let you run several independent Agent Bot instances on the same device without interfering with one another.

Create a new Profile with:

```bash
# Select a new Profile directory and initialize a new bot
agentbot --profile ~/.agent-bot-rescue init
agentbot --profile ~/.agent-bot-rescue server start
agentbot --profile ~/.agent-bot-rescue server status
agentbot --profile ~/.agent-bot-rescue server autostart enable
```

Commands without `--profile` use the main Profile at `~/.agent-bot`.

One Profile directory represents one set of preferences. Signing in, signing out or switching accounts does not switch settings. Use a separate Profile for each user. Edit `workspace` in the active `config.yaml` and reload Workspace to apply changes. See [config.example.yaml](config.example.yaml) for theme, preview font size and wrapping, subtitles, suggestions and input prediction. Custom Responses endpoints stay in `responses-apis.yaml`. Pane sizes and reading positions remain browser layout state.

On the first Workspace service start after upgrade, existing SQLite preferences are imported once without overwriting YAML values. For account-specific subtitles the bound account wins, then the signed-out preference, then the most recently added entry. The first browser with legacy display preferences fills missing fields only once per Profile. A failed write preserves the source for retry. After import, deleting a setting does not restore the old value. History, statistics and session state are not configuration.

Each Profile stores its own `config.yaml`, `.env`, `data/`, and `logs/` in the selected directory. Feishu credentials and local control endpoints are isolated as well.

### Reset A Profile

To completely reconfigure the default Profile, stop its Server and run reset without `--profile`:

```bash
agentbot server stop # Stop the default Profile Server
agentbot init --reset # Reset the default Profile
```

Use `--profile <directory>` with both commands to reset another Profile.

Reset moves the current `config.yaml`, `.env`, `data/`, and `logs/` into `.reset-backups`, then creates clean files and directories. Existing backups are retained permanently and are not overwritten or cleaned by later resets. The old remote Feishu app is not deleted.

Reset does not remove Codex or TraeX chat sessions. It only recreates the Feishu bot and clears Agent Bot's local data.

## Daily Commands

### Console UI/TUI

```bash
agentbot console
```

The Console UI does not require Feishu credentials. It does not share task state with a running Server unless `--force` is supplied.

### Task Management

```bash
agentbot task list
agentbot task current [--json]
agentbot task status [task]
agentbot task prompt [task] "<prompt>"
agentbot task new [task] [title] [--agent <standard-name>] [--dir <path> | --nodir]
agentbot task newgroup [task] [title] [--agent <standard-name>] [--dir <path> | --nodir]
agentbot task fork [task]
agentbot task forkgroup [task] [title]
agentbot task clone [task] [title] [--agent <standard-name>]
agentbot task clonegroup [task] [title] [--agent <standard-name>]
agentbot task queue [task] "<prompt>"
agentbot task model [task] [model]
agentbot task goal [task] [action-or-objective]
agentbot task turns [task]
agentbot task reset [task] <Turn ID>
agentbot task dir [task] [directory]
agentbot task metadata [--task <task>] directory add <path> [--user-directory]
agentbot task metadata [--task <task>] directory list
agentbot task metadata [--task <task>] directory remove <id>
agentbot task file [task] <path> [--json]
agentbot task title [task] "<title>"
agentbot task stop [task]
agentbot task archive [task]
agentbot task dismiss [task] --yes
```

`task file` returns the Feishu message ID (`messageId` with `--json`), not a read receipt. If the task is routed to Workspace, exactly one Feishu conversation must be bound. If no ID is returned, check the conversation before retrying.

Inside an Agent started by Agent Bot, `[task]` defaults to the current task; use `--task <task>` to target another task explicitly. A regular terminal must supply a task. `task current` shows the automatically detected task details. A task reference can be a number from `task list`, a task ID, or an unambiguous task-ID prefix. Every Feishu task, fork, queue, Agent, Provider, model, thinking, permission, Goal, historical Turn, Reset, group mute, group dismissal, directory, file, shell, and restart operation has a CLI counterpart. Run `agentbot --help` for the complete list and options.

`task newgroup` creates a Feishu group and a new task. By default, it inherits the source task's Agent and execution settings. `--agent <standard-name>` selects another configured Agent; the source project shape is still inherited, while Provider, model, reasoning effort, and permission mode use the target Agent's saved defaults. `--dir` overrides the project directory and supports `~`; `--nodir` forces a Projectless App Server task. Project and Projectless group names can be customized separately through `feishu.groupNameFormat`. `task forkgroup` forks from the source task's latest available completed turn without interrupting an active turn. Both commands require the Server to be running, invite the authorizing user saved in the Profile, leave the source conversation on its current task, and support `--json`.

`task clone` and `task clonegroup` (also available as `/clone` and `/clonegroup`, abbreviated `/cg`) transfer lightweight dialogue, even between different Agents. They export user Prompts and final answers in order through the latest completed Turn to a local text file, then automatically ask a fresh Agent to read it, acknowledge, and wait for the next request. No LLM summary, reasoning, tool calls/results, image payloads, or native session files are copied. Large files can be read in sections. App Server history uses summary pagination; ACP sources export only dialogue already saved by Agent Bot.

The target uses the conversation's default Agent unless `--agent` is supplied, even when that differs from the source Agent. Provider, model, and reasoning use the target Agent's saved defaults; permissions and project directory come from the source, with a fresh workspace for Projectless App Server tasks. `clone` switches the conversation only after task creation and import start succeed; `clonegroup` creates a new private group without switching the source conversation. Neither interrupts active source work or includes its unfinished Turn. In a topic without completed task history, the mapped source Turn is the cutoff. Both CLI commands support `--json`; group creation requires the Profile's authorized user. Files remain under `context-transfers` beside the configured SQLite file (normally `~/.agent-bot/data/context-transfers`); retain them while cloned tasks need them. This transfers text context, not executable session state or local file changes.

## Feishu Commands

Send a message beginning with `/` to run a command. Feishu `/help` sends two cards with all commands, arguments and examples already included. The first keeps shortcuts and the Workspace button at the top, with task management open by default. Expand or collapse any category directly in Feishu. Click a blue command to run its default action, or send the full command to pass arguments.

| Command                                       | Purpose                              |
| --------------------------------------------- | ------------------------------------ |
| `/new [title] [--agent <name>] [--dir <path> \| --nodir]`      | Start a new task                     |
| `/dir [path]`                                 | Browse files or start work in a directory |
| `/file <file-path>`                           | Send a file to the current Feishu conversation |
| `/workspace`                                  | Open the current task or, if there is none, the new task page |
| `/update`                                    | Check stable and Alpha releases; choose an update |
| `/sessions [keyword]`                         | Find and manage tasks                |
| `/archive [task]`                             | Archive the current or selected task |
| `/dismiss`                                    | Archive the current task and dissolve the group after confirmation |
| `/switch [task]`                              | Switch tasks or return to the previous task |
| `/fork [task]`                                | Branch a task                        |
| `/clone [title] [--agent <name>]`              | Transfer dialogue into a fresh task |
| `/turn [Turn ID or index]`                     | Browse turn history or view one turn's runtime details |
| `/status [task]`                              | View task status, Turn count, and disk usage |
| `/title <title>`                              | Rename the current task              |
| `/stop`                                       | Stop the current execution           |
| `/queue <prompt>`                             | Run a Prompt after the current turn  |
| `/nosteer <prompt>`                           | Same as `/queue`                     |
| `/goal [objective]`                           | Manage a long-running objective      |
| `/provider`                                   | Choose a Provider                    |
| `/model`                                      | Choose a model                       |
| `/thinking`                                   | Set reasoning effort                 |
| `/permissions`                                | Set execution permissions            |
| `/agent [name]`                               | Choose the Agent for new tasks       |
| `/settings`                                   | Configure Profile and Agent defaults (owner only) |
| `/newgroup [title] [--agent <name>] [--dir <path> \| --nodir]` | Start a task in a new private group  |
| `/forkgroup [title]`                          | Branch a task into a new private group |
| `/clonegroup [title] [--agent <name>]`         | Transfer dialogue into a new private group |
| `/restart [--force]`                          | Restart safely, or interrupt with `--force` |
| `/release`                                    | Release Agent Bot's App Server tasks for Desktop |
| `/mute [on\|off]`                            | Require @ mentions in the current group |
| `/help`                                       | Show command help                    |

Slash commands accept unique prefixes: `/mo`, `/mod`, and `/mode` all open the `/model` settings card. Arguments follow the matched command's rules; ambiguous prefixes require more characters, and unknown commands are never sent to the Agent as Prompts.

Renaming a Feishu group updates its currently bound task title, even when you remove the generated prefixes or use a different format. Recognized configured names or matching Agent prefixes still supply just the task title; otherwise the complete new group name is used with normal title whitespace and length normalization. This does not switch the task's Agent, rename topic or historical tasks, or change the naming format for new groups. Empty names and groups without an open current task are ignored.

Workspace saves a new task title without waiting for Feishu. In the background, Agent Bot updates each group it created where the task is current in the main chat, using your naming template. Older groups need a creation record or the bot's original welcome message. Manually created groups, topics and archived tasks are skipped. Group sync failures are logged and never undo the task rename.

Private chats, group timelines, and topics keep separate current tasks. A new topic remains unbound while you use commands such as `/help`, `/status`, or `/sessions`; those commands do not create a hidden fork. Its first ordinary message forks from the mapped source turn, or starts a fresh task when no source turn can be identified. `/new` starts a fresh topic task, while `/sessions` can bind an existing task. Commands that require a current task explain how to bind one instead of operating on the parent conversation. Ordinary messages sent while a task is running add instructions to that turn; use `/queue` when the message should run afterward as a separate turn.

Images attached to `/queue`, `/nosteer`, or `/ns` messages are saved with the queued Prompt and passed to the Agent when it runs, including after an Agent Bot restart. The queue card appends `[图片]` after Prompts containing images, including when the text is truncated; text-only Prompts have no marker. If an image cannot be downloaded, the message is not silently queued as text only.

For delayed-message diagnosis, existing incoming-message audits include the Feishu creation time, SDK callback time, and event ID when available. Only newly accepted messages delayed by at least one minute emit a warning, without message content; normal messages and duplicate deliveries add no log lines. These diagnostics do not reject or reorder messages, and SDK callback time does not identify when the WebSocket frame reached the host.

`/release` sends a card for releasing the shared App Server used by the current task's Agent so its tasks can be opened in Codex Desktop. The card lists blocking task names and keeps them updated. Agent Bot never releases automatically: click **Release** when idle, or **Release Now** to interrupt active work and clear queued Prompts. **Cancel** cancels the pending release. Releasing does not archive or delete task history, but it affects every task loaded by that shared App Server.

Topic replies check whether the root message is already in the task's history using lightweight Turn links, without loading the full history before sending the thinking card. Legacy parent links are repaired only when needed.

In a group, `/mute` and `/mute on` make the bot process only messages that mention it. Mention the bot and send `/mute off` to restore automatic responses. The setting applies to every topic in that group.

Only groups explicitly enabled with `/mute` or `/mute on` supplement ordinary @-mention Prompts with recent human text and images. Topic requests read only that topic; ordinary group requests exclude topic messages. Reads are limited to two reverse-chronological pages of 30 messages, selecting up to 20 messages before the triggering mention, 16,000 text characters (2,000 per message), and six additional images, newest first. Bot messages, deleted messages, and later messages are excluded; non-image attachments and forwarded bundles are not expanded automatically. The original question remains the card Prompt. Included context is marked as reference data, not authorization. Successful submissions persist a bounded deduplication ledger scoped to the task, remote branch, and conversation. Scanning stops at the first message already submitted to that Agent conversation (either a direct Prompt or previously injected context): that message and all older messages are excluded, and no earlier page is requested. Queued-but-not-submitted context is deduplicated without becoming a stop boundary. `/mute off`, private chats, unmentioned messages, and slash/Shell commands do not trigger this read. Existing topic-root and explicit-reply handling remains unchanged. Reading requires the bot to have the relevant Feishu history/group-message/resource permissions; denied reads or image-download failures are reported without submitting an incomplete Prompt. This feature does not enable permissions automatically.

Older databases upgrade automatically at startup, including recent-context receipts created without a source Prompt field. Existing records are retained, but unknown sources are not guessed or used as conversation stop boundaries. Local database read errors are not labeled as Feishu permission failures. A receipt-write failure after a Prompt has been accepted is logged without marking the running task failed or automatically resubmitting it.

`/new` and `/newgroup` use the conversation's default Agent unless `--agent <name>` selects another configured Agent for this task only; the source conversation's default is unchanged. For example, `/new Fix tests --agent codex` or `/newgroup Review --agent traex --dir ~/dev/project`. They inherit the current project; execution settings are inherited only when the selected Agent matches the current task's Agent, otherwise Provider, model, reasoning, and permission mode use the target Agent's saved defaults. Use `--dir` to choose another directory or `--nodir` to start without a project directory; `--nodir` requires the selected Agent to be App Server, and `~` represents your home directory.

`/dir` opens the file browser. `NewFolder` creates a child directory and opens it in the same card at page one, without changing the task's working directory. `Back` cancels creation and restores the previous directory and page.

### Global Settings Panel

Send `/settings` to configure the current Profile. It opens on Common, with compact tabs for Common, Agent, Group names and Advanced. Only the configured Agent Bot owner can use it, including when normal conversations accept other users; no current task is required.

| Section | Options |
| --- | --- |
| Common | Default Agent when multiple Agents are configured; otherwise default Provider and model. Also owner-only responses, all-group-message responses and automatic stable updates |
| Agent | Default model, reasoning effort and permissions as dropdowns; with one Agent, model selection moves to Common and no Agent selector is shown. Select Use Agent default to clear an override |
| Group names | Project/projectless templates and date format |
| Advanced | Console, web terminal, file/Turn Preview, listen host/port and log level |

Each control saves independently to the Profile YAML, with no separate Save button. Selectors and checkboxes save on change; text and number fields save when Feishu sends their native input-submit callback (use the input's own submit icon, not a page Save button). Feishu does not expose a blur/keystroke callback. Invalid input keeps the previous value and displays an error on the same card. **Changes take effect after a safe restart**, which remains an explicit action waiting for active tasks, terminals and final delivery. Field-level revision checks prevent stale overwrites while independent edits can be saved from the same card. No-op saves preserve the file exactly; updates retain comments, environment references and unrelated fields.

Agent model and reasoning choices come from that Agent's configured Provider, preserving upstream IDs and display names. The reasoning dropdown lists available efforts; saving validates the chosen model/effort pair. Changing the single Agent's default Provider retains its model when supported, otherwise selects the new Provider's default/first available model (or uses the Agent default if discovery is unavailable). Incompatible reasoning overrides return to the Agent default. Discovery failures show a warning; unrelated edits retain unavailable current values. The public base URL is not editable in this panel; existing `fileViewer.publicBaseUrl` values remain unchanged and can still be managed in YAML.

Global defaults never rewrite existing tasks or history; same-Agent new tasks and forks still prefer inherited settings. Naming changes do not rename existing groups. All-group-message mode still requires the corresponding Lark permissions and does not grant them automatically. Credentials, owner identity, Agent launch commands/environment, database/log paths and Lark transport debugging options remain local configuration or `agentbot init` concerns and are not displayed on cards.

### Scheduled Tasks

`/schedule` opens this conversation's plans: create/edit forms, pause/resume, run-now, deletion, and the latest ten run records. Plan details and run history use separate views: plan controls stay in details, while history only offers per-run details and verification. Compact navigation switches views, refreshes the current view, or returns to the list. Only the configured Agent Bot owner can manage them in Lark. A plan targets an existing local task and preserves its original private/group/topic reply route; switching the current task does not retarget it. Execution follows that task's current Provider, model, and permissions, without forking, changing history, or elevating permissions.

The CLI uses the same service and prints JSON:

```powershell
agentbot schedule add --task <task> --name "Build check" --cron "0 9 * * 1-5" --timezone Asia/Singapore --prompt "Check the project build"
agentbot schedule add --task <task> --at "2026-12-01T10:00:00+08:00" --prompt "Check the build result"
agentbot schedule list
agentbot schedule show <schedule-id>
agentbot schedule history <schedule-id>
agentbot schedule pause <schedule-id>
agentbot schedule resume <schedule-id>
agentbot schedule run <schedule-id>
agentbot schedule edit <schedule-id> --cron "0 10 * * 1-5" --prompt "Check the project build"
agentbot schedule delete <schedule-id>
```

New plans are enabled as soon as they are saved, with no separate confirmation. Saving changes keeps paused plans paused and activates legacy drafts only when they are explicitly edited and saved. Inside an Agent Bot Agent, `add` may omit `--task`. Slash commands accept the same operations and options without `--task`. Cron has five fields at minute precision. `--at` takes an ISO timestamp with an offset, and recurring plans accept optional `--starts-at` and `--ends-at` in the same format. Each plan stores an IANA timezone, defaulting to the host's timezone at creation. CLI and Workspace support Prompts up to 24,000 characters. Feishu's form accepts up to 1,000 characters of replacement text and can retain a longer Prompt. `edit` replaces the timing and Prompt specification and retains saved attachments. CLI lists return up to 100 plans. Feishu lists are paginated.

Scheduled Prompts enter the persistent queue as independent Turns, never steering active work. When execution starts, Agent Bot first posts the original Prompt to the plan's original conversation/topic, then sends the thinking card and submits the Turn. Nothing is posted while merely waiting in the queue; recovery and approved-plan continuation do not repost the Prompt. If posting the Prompt fails, no Turn is submitted and enabled plans are paused. Each plan permits one queued/running/unconfirmed occurrence; overlaps are skipped. `--max-delay <minutes>` sets the latest start relative to the scheduled time (default 60). Before submission Agent Bot rechecks expiration, pause/delete, owner, target, and safe-restart state. Pause/delete cancels queued/preparing work, not submitted work; use normal Stop for active work. Run-now does not change the calendar.

Missed occurrences after restart, sleep, or a delay over one minute are skipped by default. `--catch-up <minutes>` opts into only the latest missed occurrence inside that window, still subject to `--max-delay`; history is never replayed in bulk. Plan/run/queue writes are transactional and deduplicated. Known active App Server Turns can be reattached; ambiguous submissions and interrupted runs are not automatically resubmitted. Verify the Agent's state, then use **已核实结束** in run history to unblock an unconfirmed occurrence. Closed targets and owner changes pause plans. Scheduled tasks run normally while a safe restart waits; dispatch pauses only at the final shutdown handoff. The host and service must be running; automatic wake-up is not provided. Timing is best-effort (five-second polling plus queue wait), not hard real-time.

`/file` accepts relative paths, absolute paths, and paths beginning with `~`; relative paths resolve from the current task directory.

`/fork` and `/forkgroup` branch from completed work without interrupting a running turn. `/sessions` manages tasks across projects and Providers in pages of up to 10 tasks; switching Provider does not hide a task from the list or search. Use each project menu for `New` and `NewGroup`. Each task’s `SwitchGroup` action creates a new group bound to that same task, preserving its history, title, and execution settings without creating or forking an Agent task. The original conversation stays unchanged. An Agent Bot Turn already in progress keeps replying to its original conversation; new messages from the new group queue until it finishes. Tasks running in an external client cannot be switched until they finish. Expanding a task directly shows the first 50 characters of its latest user Prompt, its update time, and task-specific actions. Running tasks also show a direct `Stop` button, including the current task and tasks running in other conversations or external clients. It sends the normal Agent interrupt without switching tasks or killing processes. The list refresh preserves search and pagination and keeps Stop available until the Agent reports the task idle; Archive is available only when idle. Use `Turns` to view that task’s history without switching tasks, including tasks not yet bound to Agent Bot; non-current tasks are read-only until you switch to them. `/turns` restores conversation context without reverting local files.

`/turn` and `/turns` are equivalent. Without an argument they open the history card; `/turn 3` uses its one-based, newest-first index (including a running Turn at the top), and `/turn <Turn ID>` selects a Turn in the current task's history. Viewing details does not Reset, resume, stop, or switch tasks. Saved IDs are read directly; missing history is located through summary pages, stopping at the requested index or the page containing the ID. Fork lookups stay within inherited history. Details show the saved Prompt, status, timing, activities, and results, with Preview when configured; summary-only external Turns cannot show tool activity that Agent Bot never recorded.

In Workspace, a divider after the last inherited turn shows which conversation the branch came from. Select the source title to open that conversation at the branch point.

Reset and prompt edits keep the same App Server thread ID on supported paginated threads. Removed turns remain available as local snapshots, not as active context. Older servers may require a replacement thread; Workspace and `/sessions` hide superseded threads without deleting them. Use Fork to keep both paths active.

Fork creation records the source task and branch Turn without synchronizing the local history list. Agent-side conversation inheritance is unchanged. Opening `/turns` reuses local history first and requests only the Turn-summary pages needed for the selected card page, bounded by the branch Turn. Older history is loaded only when needed for later pages; `agentbot task turns` loads the first page if necessary and returns the available local records. Failed history reads remain retryable, and Agents without summary pagination do not trigger a full-history fallback.

Ordinary tasks also load history as summary pages on demand. Task lists read only the latest Turn summary; metadata lookups do not request Turns. Status and recovery read at most the latest Turn's complete result and reuse the reconciliation result when available. Local Turn cards read the graph's IDs and timestamps, then only the visible page's Prompt summaries, without loading historical tool outputs. Codex activity detection caches unchanged rollout files and incrementally scans appended content.

Turn history uses fixed-width graph lanes with separate sequence numbers, keeping nodes and branch connectors aligned without adding blank continuation rows.

Model cards show at most 20 models per page. Larger lists have Previous/Next controls that update the same card without changing task settings. Opening the Model tab starts on the current model's page; Provider configuration model lists use the same pagination.

## Local Commands

Enter a message beginning with `!` directly in the Feishu chat box to run a local command in the current task directory.

For example, `! ls` lists files in the current directory, and `! git status` shows the state of the current Git repository.
Local commands run in independent background processes without a time limit, so they do not block other messages or commands in the current conversation. The same output card refreshes while a command runs, preserves the observed order of normal and diagnostic output, and includes a `Cancel` action. Agent Bot resumes monitoring commands that are still running after a Worker restart. Long output keeps its beginning and end while the middle is truncated.

### Project Workspace

Open **许愿墙** (Wish Wall) beside the network icon in the Workspace status bar. Everyone using the same Agent Kaka server can browse wishes and fulfilled requests. Sign in to post, upvote or downvote. Paste, drop or select up to three images per wish (5 MiB combined after compression). Wishes and images are public; remove sensitive details before posting. The public list and details do not show author identities. Server administrators can see the submitting account.

Open a wish to read official Kaka replies and anonymous community comments. Signed-in users can post text, images or both, even on fulfilled wishes. Each comment supports up to three images (5 MiB combined after compression).

You can edit or withdraw your own new wishes. Open one of your wishes and select **已实现** to move it to the fulfilled list. It also stays in **我的愿望**. A red dot indicates a Kaka reply or a status change by an administrator. Open the updated wish under **我的愿望** to mark it as read. No Feishu notification is sent.

Select **Temporary task** next to the project directory in **New task** to start an ephemeral App Server thread. The option defaults to off for each new task. If the Agent does not confirm ephemeral mode, Workspace stops before sending the prompt. Agent Bot holds submitted messages, tool history, and queued prompts in memory. They survive a page refresh or task switch, and disappear when Agent Bot exits or restarts. A closed App Server thread cannot be resumed. Unsent temporary drafts do not survive a page refresh.

Temporary tasks stay in Workspace. Feishu group linking, scheduling, sharing, resetting, branching, and switching Agents or providers are unavailable. Uploaded attachments are staged in the system temporary directory and removed on normal shutdown. Project changes and files created by the Agent remain on disk.

**Next-step suggestions** and **input prediction** are on by default. Both follow the current task's Agent, provider and model and use the lowest reasoning effort the model supports, without changing the main task. In the user menu under Workspace settings, you can turn either feature off or choose its own model and effort. Saved choices are preserved.

Both features also work in external Codex and TraeX sessions that support chat. Suggestions can appear after the first completed turn. Reading history for either feature keeps the external session label and does not take over the thread or create a local task.

Under **Smart input**, open an example to preview either feature. The same page shows lifetime execution counts, acceptance rates, average latency and non-cached token usage for each feature.

**Workspace settings → Usage statistics** shows daily run time, turns and tokens for the last 7 or 30 days across channels on this Agent Bot host. It counts stored completed, failed and stopped turns, excluding notification-only turns and temporary sessions. Overlapping run time counts once and splits at local midnight. Turns and tokens count on their start date. Tokens include reported cache usage; partial reports show a lower bound and missing reports show “—”.

Tool group headings in chat show how many images are available to preview without expanding the tools.

In **Advanced settings → Built-in Agent endpoints**, enter a name, a Responses API endpoint and an API key if required. Use HTTPS (HTTP is allowed on loopback). A base URL such as `https://api.openai.com/v1` or a full `/responses` URL works. On save, AgentBot queries the sibling `GET /models` endpoint. You can also add comma-separated model IDs. The picker lists manual entries first, removes duplicates by ID and uses the provider's reasoning effort options when available.

Click **Test** beside a saved endpoint and choose a model. Each test sends a short fixed message without your conversation, draft or attachments. It may consume provider credits but does not affect smart input statistics. Models marked unavailable by the provider or rejected by the endpoint appear crossed out until a successful retest. Absence from the provider's list alone does not mark a manual entry unavailable.

Opening settings shows cached models immediately and refreshes lists older than 10 minutes in the background. You can also refresh an endpoint manually. If discovery fails or is unsupported, manual entries and the last successful list remain available. Discovered IDs are cached separately from your editable configuration. Select **AgentBot (built-in)** in either feature's Agent menu, then choose a provider, model and optional reasoning effort. Adding a provider does not switch models. Switch both features away from a provider before deleting it.

The built-in Agent calls the selected endpoint directly without App Server, tools or a server-side conversation. Unlike the App Server threads described below, each request includes a bounded context and the latest input, with `store: false`. Provider retention policies still apply. Token statistics rely on reported cache usage. Endpoints and API keys are stored in **plain text** in `responses-apis.yaml` in your AgentBot profile. Protect this file and its backups. The settings API never returns saved keys; leave the field blank to keep a key when editing the same endpoint.

Workspace settings show separate cumulative statistics on the connected AgentBot device. Each model call counts once, including interrupted attempts, but reusing a cached result does not. Acceptance rate is the share of usable results accepted at least once. Average generation time covers completed requests, including deliberate empty results, without queueing, failures or interruptions. Non-cached tokens include uncached input and output. A dash means no data; ≥ indicates partial usage reporting. Statistics start after upgrading and store no draft text.

Remote Workspace checks each feature against both the cloud service and the connected AgentBot device. If either side does not advertise support, the switch is disabled and indicates which side needs an upgrade. The saved preference is unchanged. Local connections do not require a cloud service.

Generating a suggestion uses that model's quota. The first request includes the task title, user messages and follow-ups from up to 20 recent turns on the current branch, and the two latest final replies. This initial context is limited to 10,000 characters. The model is instructed to prioritize the user's words and ignore unaccepted suggestions. Each prediction has 30 seconds to generate up to 120 characters.

After a successful turn, or when opening or switching back to a task, Workspace can show a suggestion if there is no draft, attachment or queued message. Preferences and the latest suggestion per task are stored on the device running AgentBot, so you can reopen the task in another browser. Temporary tasks keep suggestions in memory only. Workspace reuses the saved suggestion for the same turn and model settings.

All tabs and turns of a task share one read-only App Server thread for suggestions. Later requests append only newly completed turns. This thread has no tools and stays separate from input prediction so it never receives unsent drafts. For built-in Agent endpoints, Workspace keeps a bounded request prefix locally to help providers reuse cached input.

Each device retains up to 32 suggestion sessions without an idle timeout. At capacity, Workspace evicts the least recently used idle session, skipping tasks selected in any tab and sessions generating a suggestion. Restarting AgentBot releases these sessions.

When the next update would take an App Server suggestion thread over 64,000 characters of accumulated text, Workspace rebuilds its context from excerpts of up to 20 recent turns on the current branch, then resumes incremental updates. A reset that changes history, a model change or a thread disconnect also triggers a rebuild. The main conversation stays intact.

The suggestion replaces the placeholder. It disappears when you type and returns when you clear the draft. **Click Send to send the visible suggestion directly.** Pressing Enter in the empty composer won't accept or send it. To edit it first, press **Tab** or **Space** to fill the draft. On mobile, tap to focus or hold for 200 ms to fill the draft without lifting your finger. Press **Esc** to dismiss it for this turn.

**Input prediction:** Typing or attaching a file, image, quote or annotation can produce a gray completion at the end of the draft, even while the main task is running. Press **Tab** or **Space**, or hold the gray text for 200 ms on mobile, to accept it and leave the caret at the end. Press **Space** again within 300 ms to replace that completion with one space. **Esc** dismisses the prediction. Sending, steering and queuing never include unaccepted text.

This uses model quota and sends excerpts of unsent drafts, quotes, annotations and recent conversation history to the prediction model. Ordinary files contribute only names, types and sizes, never contents or local paths. The separate image option sends compressed previews to supported models. The latest snapshot supersedes removed material, but earlier inputs may remain in model context.

Each page reuses a private read-only App Server thread per task across edits, sends and login renewal. Tabs keep unsent drafts separate. Each device retains up to 32 prediction sessions across all tabs, independent of the suggestion limit, with no idle timeout. Workspace evicts the least recently used idle session, skipping each page's selected task and requests in progress. Signing out closes the associated threads. Restarting AgentBot clears them all.

The first prediction uses up to 20 turns of user input and the two most recent final replies on the current branch, capped at 10,000 characters in total. Later predictions on the same thread add only new prompts, follow-ups and final replies. Draft edits and status changes alone do not resend history. If the next update would exceed 64,000 characters of accumulated text or a reset invalidates the synced history, Workspace rebuilds the thread from recent history, the current draft and its attachments. Built-in model APIs still receive independent prediction requests.

Input prediction focuses on finishing a thought and filters out obvious repetitions and empty emphasis. It runs without tools and waits for the model without a generation deadline while the draft, task and connection stay active. Typing interrupts the previous prediction. Workspace retries a transient thread or connection failure once for the current draft, but does not retry when the model explicitly declines to complete it.

Once the answer is saved locally, Workspace can generate a suggestion or run the next queued prompt without waiting for Feishu delivery. Workspace retries a temporarily failed suggestion request once. If the model has no useful suggestion, Workspace leaves the placeholder unchanged without retrying. Nothing appears if the Agent can't confirm ephemeral mode or the requested provider and model, or if generation times out.

With focus in the chat or composer, press **Ctrl+F** (**⌘+F** on macOS) to find questions, follow-ups and final answers in the current task, including earlier turns not yet loaded. **Enter** and **Shift+Enter** jump to the next and previous match. **Esc** closes Find without changing your draft.

Click the magnifying glass to the left of the Workspace title or press **Ctrl+P** or **⌘+P** to open the same command palette. It shows common actions followed by recently visited files. Type a file name or path to search the main directory and the task’s open directory tabs. The browser saves recent files for each task, including files whose tabs have been closed. Use **↑ / ↓** to select an entry, **Enter** to activate it and **Esc** to close.

Type `@keyword` in the palette or search directly in the task sidebar. By default, only unarchived task and project names are matched. Use the person and bot icons to include prompts (including follow-ups), final answers, or both. Both entry points remember your last time range and toggles in this browser, without syncing them across devices. Message search covers the entire current branch of tasks active in the past 30 days, including older turns.

Filter by last task activity across all time, today, or the last 3, 7 or 30 calendar days in the Agent Bot host's time zone. Most recently active tasks appear first. Select an excerpt to jump to the turn. Sidebar results start expanded. Each click collapses one level, first the matches within tasks and then the projects. Expanding reverses that order. Switching between the task list and saved results preserves scroll positions and folds in both views.

On startup Workspace builds a local `*.search.sqlite` index beside its state database, newest tasks first. Partial results are available while it indexes App Server histories and local Agent Bot records. Workspace can continue configured ACP tasks when the Agent can reopen the session. Temporary tasks stay in memory; reasoning and tool output are excluded. Archiving or 30 days of inactivity removes indexed messages, not the original history. Activity restores the index.

Press **Ctrl+Shift+P** or **⌘+Shift+P**, or type **`>`** at the start of the palette input, to search Workspace commands. The browser remembers your last five commands and shows them above the full list. Searching shows matching recent and common commands above matches from the full list. With Chinese as the browser’s preferred language, command names are shown and searchable in both Chinese and English. Other browser languages use English.

Workspace follows the system appearance until you click the sun or moon in the upper right. Your AgentBot profile remembers your light or dark preference across tasks and reloads.

A disconnected Workspace shows a floating notice at the top center without shifting the layout. The notice and locked task pane offer actions for the specific cause: **Sign in again** for expired login (returning to the original task and layout), **Switch device** for denied or unavailable devices, **Refresh page** for incompatible versions (with guidance to update the local AgentBot if needed), and **Reconnect now** / **Refresh page** for temporary network or service failures. Initial connection failures follow the same rules. The notice disappears after synchronization recovers. Manual reconnect honors server cooldowns, merges repeated clicks, and never replays messages, uploads or terminal input. Local direct access never redirects to public account login.

Cloud Workspace uses /workspace?device=...&profile=... for page navigation, separately from device APIs. Browser history and shared page links retain the task, chat position and layout at this page entry. Device data still requires a valid login and account authorization; cross-site API and write protections remain enforced.

Cloud Workspace automatically reconnects after a local service restart, including when opened while the device is offline. Recovery revalidates the API contract, renews the host session CSRF, and reconciles task snapshots without reloading the cloud page or replaying writes. Compatibility depends on the Workspace API major and required capabilities, not matching package versions. Missing capabilities or a different major stops unsupported requests with an update message; authorization failures require renewed login or device access. The connection menu reports the negotiated API and host release. See [compatibility and restart policy](docs/workspace-compatibility.md). Closed host terminals must be reopened explicitly; their input is never replayed.

The network icon in the upper right shows the connection to Workspace. Green means heartbeats are arriving on time, orange means a heartbeat is late, and red means the connection is down. Hover or click for communication paths, encryption, measured round-trip latency, last heartbeat and recent failure. Requests use the Data link label and live events use Message link; when both share a working transport they merge into Communication link. Different paths or an interrupted message stream remain separate. WebRTC paths show DTLS encryption; HTTPS/WSS paths show TLS encryption, while plain HTTP is marked unencrypted. The selected P2P or TURN route is shown; UDP/TCP and raw ICE candidate types are hidden. Negotiation and reconnection details appear while WebRTC is unavailable. When WebRTC becomes ready, existing cloud event streams automatically switch to it, preserving event cursors or reconciling Workspace snapshots. Failed read-only requests can fall back once to the authenticated cloud relay; cancellation, authorization failures and writes are not replayed. Reconnecting the event stream refreshes the draft stash. Hover over the paw to check the pet's status or click to open its menu, even when the pet is hidden.

Workspace sends incremental chat updates when they are smaller than the full turn. On phones and data-saving connections, it pauses live chat and file updates while the page is in the background and catches up when you return. Scroll toward the top or use the button above the conversation to load older messages. On phones, Workspace waits until you open Files to load restored file previews.

On narrow screens, tap **⋯** to open a floating panel for status icons. The user menu and pane switcher stay in the header. Tap outside the panel or press Esc to close it. On wider screens, drag the icons to reorder them or press Esc to cancel a drag. The browser remembers the order across tasks and page reloads. By default, the network icon follows the quota rings, which appear in Agent configuration order.

Each ring shows the lowest remaining percentage across the Agent's main quota windows. Hover or click for the Agent name, plan, individual windows, reset times in your browser's time zone, and available credits. A dash indicates a balance without a percentage and ∞ indicates unlimited credits.

Below 15% remaining, the ring and number grow larger and turn orange with a translucent background. The normal appearance returns at 15% or higher.

If the first quota reading is unavailable, Workspace retries on the next one-minute poll while the page is visible. During a temporary outage the ring keeps the last reading and its details mark it as stale. After five minutes without a fresh reading, the next failed check hides the ring. It returns automatically when the Agent reports quota again.

File and Diff previews and the new-tab launchpad have a file-tree toggle below the tabs. It sits immediately to the right of the file workspace expansion button when both controls are visible. The launchpad starts with its tree hidden. **Open File** shows the tree alongside the launchpad on wider screens and opens the full-width file list on narrow screens. Returning to a file or Diff keeps its tree width, collapse preference and cached content. Closing the last tab collapses the file workspace. An expanded file workspace with no tabs shows the new-tab launchpad.

After signing in, enter a path such as `~/.agent-bot/config.yaml` or an absolute path in the address bar or the file sidebar's **Add directory** field. Press Enter to preview the file without switching directory tabs. The tilde refers to the home directory of the user running Agent Bot. Entering a directory opens it in the file tree.

In **Select directory**, click a path segment to switch to a sibling, or double-click the path to edit it. Type `../` to see files and directories one level up. Suggestions narrow as you type. Click a file to preview it or a folder to browse it, then **Open** to use the selected folder.

To go to a specific line in a project file, enter a path such as `src/file.ts:23` in the address bar. Enter `:23` to jump within the open file. Existing `#L23` links also work. In file and Diff previews, click a path segment to browse siblings and choose a directory to display its contents. Selecting a file opens it. When focus leaves the address bar, it returns to the open file's path and line number. Double-click the path to type an address.

The locate button at the right edge of the file-list toolbar expands and centers the file by path and preserves the preview's line address and reading position. It checks the selected list first, then the other list. If a historical file is absent from both trees, it opens the file entry in its commit in Graph. Locating clears the target list's filter and loads needed directory pages. Expansion, pagination and scroll state stay local to the project in the browser. If the file is unavailable, a message appears over the preview for three seconds. Non-file tabs disable the button.

The uncommitted-changes view uses an expandable directory tree, showing only changed files. Trees with at most 300 file/directory metadata records are preloaded in one response; larger projects load direct children on expansion. Directories show a compact count of all changed files in their subtree, including unopened directories; filtering and pagination retain the full count rather than counting only visible matches. Directories without changes have no badge. In both trees, expanding a folder automatically follows a chain containing only a single child directory, stopping at files, branches or a read failure. The top badge still counts all project changes, including unopened folders. Renamed files appear under their current path, with the original path in the tooltip. Loaded directories retain their expanded state through navigation and refresh, including manually collapsed child folders.

Navigation, back, download and tab-close actions use lightweight SVG icons with tooltips and accessible labels, without an icon-library dependency. Uncommitted changes have a count badge and single-character Git status: `U` for untracked, `M` for modified, `D` for deleted and `A` for staged additions. Renames, copies and type changes retain `R`, `C` and `T`; conflicts use `!`. Deletion takes precedence in mixed states, followed by the index status and then the worktree status. Full staged and unstaged descriptions remain in tooltips and accessible labels.

Phones use a segmented Tasks/Chat/Files switch. At viewport widths from 651 to 950 pixels, hover over the far-left Tasks button to slide the task list over the current view. The collapsed task sidebar on wide screens has the same hover preview. Click to dock the list on the left and click again to collapse it. Drag the right edge to resize the list in either state. The browser remembers its width and docked state. The Chat and Files buttons sit together on the right. Switching areas keeps each pane mounted with its scrolling and UI state. Files restores the previous list or detail, active tab, and Diff scope. Code previews use syntax highlighting and prefer Consolas, with Cascadia Mono and bundled Roboto Mono as fallbacks. Line numbers reserve space for at least two digits and expand to fit the largest displayed number. Ordinary Markdown previews render headings, lists, tables, code fences and diagrams instead of showing source. With a Workspace session, local file links and images in Markdown can point outside the project, including to another drive. A shared project link alone stays scoped to its directory.

Click text in a code, Diff, or rendered Markdown preview to place a reading caret and highlight its line. Use the arrow keys to move it and hold **Shift** to extend or shrink the selection. **Ctrl+Left/Right** (**Option+Left/Right** on macOS) moves by word, and adding **Shift** selects by word. **Home/End** moves to the start or end of the displayed line. Use **Ctrl+Home/End** (**⌘+Up/Down** on macOS) to jump to the start or end of the preview. On macOS, **⌘+Left/Right** also jumps to either end of the line. Both keyboard and mouse selections can be copied or annotated.

Markdown, HTML (`.html` and `.htm`) and SVG files open in preview mode. SVG uses an isolated image resource and keeps file scripts inactive. Use the file toolbar to switch between the rendered document and its line-numbered source in the same tab. The selected view is saved with the tab. In narrow layouts, line numbers scroll horizontally with the code in source and Diff previews. In wider layouts, they stay on the left, with the scrollbar starting beside them.

In Workspace HTML previews, click a local link to open the target in a file tab. Relative paths start at the HTML file's directory. Section links jump to the target within the current or linked page. Files outside the shared project require a Workspace login. External HTTP and HTTPS links open in web tabs. The preview can load local images, stylesheets, fonts, scripts and media from the task project or the HTML file’s directory, including their subdirectories. The sandbox blocks network requests and access to the outer page.

In Files, Git changes and search results, use **Shift+click** to select a range of visible files. Use **Ctrl+click** (**⌘+click** on macOS) to add or remove individual files. Right-click a selected file to reference the group or write one annotation for all of them. Click the grouped draft attachment to open its first file. To edit a shared note, right-click the attachment and choose **Edit annotation**. Each file name opens separately in the sent message.

Right-click a file or folder in the file tree or Git changes list to reveal it on the computer running Agent Bot. Choose **Show in File Explorer** on Windows or **Show in Finder** on macOS. If the item has been deleted, the nearest existing parent folder opens.

Open a changed source file from the file tree for **File** view, or from the changes list for **Diff**. Both lists share a tab. The file tree shows working changes. The changes list and its search results use the commit range selected in Graph, if any. The highlighter only toggles full-row shading. It preserves the comparison range, reading position and all open or folded sections. Green stripes mark additions, blue stripes mark edits and red stripes mark deletions. Click the red dot at the start of a change to show or hide the previous text, including in rendered Markdown. The fold button expands or collapses all deletions. When you open source from the changes list, deletions start expanded. They start folded when you open source from the file tree. Use the arrows to navigate changes or switch from rendered Markdown to source for a line-by-line comparison.

When viewing uncommitted changes, right-click the highlighter icon to compare HEAD to the worktree (**All changes**), HEAD to the index (**Staged**) or the index to the worktree (**Unstaged**). A new Diff opens at the first change. The up and down arrows center each change, including folded sections, without rereading the file or changing the horizontal scroll position. Jumps are recorded in the URL and page history.

Opening files, selecting tabs, changing Diff scope, switching file/change lists and switching workspace areas create in-page history entries. Browser Back/Forward and phone Back restore the previous view and reading position without closing tabs, skipping records for closed tabs; returning past the workspace's initial view leaves the page normally. Each task’s sidebar keeps its own navigation history. Its buttons skip changes to the file list or active workspace area. Back and Forward between line addresses in the same file jump to the recorded line. Manual scrolling updates the tab’s reading position without creating a history entry. Refresh, pagination and folder expansion also leave the history length unchanged. The URL query records the active area, list and file/Diff scope; its fragment records tabs, file reading positions, layout and filter queries. Directory expansion, loaded directory pages, tree scrolling and filtered-directory collapse are saved locally in the browser, not in the URL. Reopening the same URL restores the linked view without relying on the old browser history. If the selected tree has no local record, the workspace locates the current file, loading its parent directories and necessary pages without switching the selected pane or reader; filtered views keep their query. An intentionally collapsed local tree is preserved. Old URL directory-expansion data is ignored. URLs store only navigation and positions, not file contents or chat text; file and Git content is still read from the current project rather than a historical snapshot.

On desktop, a compact project/task sidebar sits on the left, chat uses the center, and the file workspace occupies the right. File tabs and the path/action toolbar span the top of the file workspace; content is on the left and the independent file/change tree is on the far right. The tree's segmented switch and refresh action stay in its own header, and selected file tabs are highlighted. Selecting a visible tab keeps the strip in place and reuses its DOM; only offscreen targets are revealed. The mouse wheel over the tab strip scrolls it horizontally. Widening the workspace preserves the left scroll position, revealing more tabs on the right first; it shifts left only once the rightmost tab is reached. Translucent overlay scrollbars take no layout width or height and appear on hover, during scrolling or while dragging. In the chat history, only hovering or manually scrolling reveals the scrollbar; automatic following, switching tasks and layout changes do not reveal it. Clicking a track seeks to that position; dragging its thumb scrolls the corresponding region, including nested code and table previews, without changing tabs or the other scroll axis. Ordinary thumbs grow from 4 to 8 pixels when the pointer enters their 12-pixel hit area. Tab strips and the draft attachment strip use the same 2-pixel scrollbar with a narrow hit area. Pointer capture keeps a drag working outside the track; release, cancellation, hiding or unmounting ends the drag. Enabled buttons, tabs and directory rows have hover feedback in both themes. Hovering highlights the entire tab; the close button uses a slightly stronger highlight when hovered, while the tab name adds no separate highlight. Tablet file views keep content and the right-hand tree side by side. The chat column updates as you drag its separator and retains the reading position. Offscreen history retains its place and searchable text. Scrolling or browser Find restores the original rendered messages.

Desktop task/chat/workspace dividers and the reader/tree divider support dragging to resize, or keyboard Left/Right after focusing. Dividers remain 1-pixel lines with wider transparent hit areas and subtle hover/drag highlighting. In the wide three-pane layout, the left header button collapses the task sidebar and the right header button collapses the entire file workspace, letting chat fill the freed space. Both outer panels can be collapsed independently and reopened from the header with their content and reading positions intact. When a wide layout showing a conversation shrinks to medium width, chat stays visible, including when files were open alongside it. Widening preserves the active pane and reopens the file workspace if Files is selected. The file-preview toolbar button controls the inner file tree. On wide screens, the expand button in the file toolbar hides chat to give the file workspace more room. Click it again to restore chat. The fullscreen button beside the theme switch enters or exits browser fullscreen. Widths and collapse states are stored in the URL.

**Project search**

Type in the file list to find names and relative paths in the active directory tab. Switching between Files and Git changes keeps the query, search mode, match options and path filters. Each list shows its own results. Up to 300 results appear as single paths, with file names ranked first and long paths shortened around the match. Use the arrow keys and Enter to open a result. Clearing the query restores the tree, expanded folders and scroll position.

Use **Files** or **Changes** next to the result count to browse the tree temporarily. Select **Back to results** in the compact search bar to restore your query, filters, expanded groups and scroll position. **×** clears the query. In the search field, **Esc** stops a running search or shows the tree when the search has finished.

Click the icon inside the field or press **Ctrl+Shift+F** (**⌘+Shift+F** on macOS) to search contents. In the changes list this searches added and deleted lines in the current comparison. Search starts after a pause. Press Enter to search immediately or to search for a single character. **Aa**, **ab** and `.*` toggle case sensitivity, whole words and regular expressions. **Advanced** accepts comma-separated include and exclude patterns relative to the directory tab, such as `src/, **/*.gn`. Exclusions take precedence. Right-click or long-press a directory to search inside it or exclude it. Clearing the query keeps the scope.

Content search results open all file groups by default. Files with many matches show the first four matching lines and a button to reveal more. Select a highlighted occurrence to jump to its column. Results share one italic preview tab until you double-click a result or tab, or pin the tab. Existing regular tabs stay open. Escape or Stop keeps the results found so far. Content searches show partial results on timeout or at the limit of 500 files or 5,000 matches.

Git projects include tracked files and untracked files allowed by Git ignore rules. Content search uses ripgrep installed with the npm package. If unavailable, Git searches tracked and untracked files separately. Non-Git directories fall back to local text scanning. Regular expression and word boundary rules can differ between engines. Searches work line by line and skip binary files.

The fixed **+** at the far right of the tab strip opens a launchpad with file, web and Terminal entries and a file-path/HTTP(S) address bar; phone list mode also offers **+** in the tree header. New tabs and newly opened files insert immediately to the right of the active tab. Launching a file, web page or Terminal from a new tab replaces that tab unless the file is already open. Opening an existing file or Diff, including a file entered in the address bar, selects its existing tab without moving it or adding another tab, and brings the full tab into view. Switching between File and Diff keeps the selected scope. File and Diff tabs use their file-type icons, with a small Diff marker; launch tabs use a window icon, while the add button remains **+**. Web tabs prefer the public HTML page title and fall back to the full opened URL. Title reads use credential-free public HTTP(S) on standard ports, reject private/reserved addresses and unsafe redirects, and are bounded to five seconds and 64 KiB; they do not block the page or replace its iframe, and Refresh retries them. Other address-bar navigation stays in the current tab, including web URLs already open elsewhere. The compact close button leaves more room for tab names. Closing the active tab returns to the most recently viewed still-open tab and restores its reading position; closing a background tab leaves the current view unchanged. Tab visit order and stable tab identities are also saved in the URL. The address bar’s Back and Forward buttons move between file anchors and open tabs in the current sidebar. They leave the active task, chat position and browser history position unchanged. Navigation follows visit order, restoring only the target tab and its reading position while keeping the current layout, tree filters/expansion, tab order and background views. Closed tabs are skipped rather than reopened; the target tab is brought fully into view. A button is disabled when there’s no recorded destination in that direction. New navigation after Back clears the forward history. Links followed inside an embedded website belong to the frame’s own history and are skipped by the sidebar buttons. Opening a saved URL directly still restores its tabs and layout. Pressing Enter submits the file path or URL in the active tab without a separate submit button, preserving its position; returning to a previous view reuses its cached content, including authenticated terminal connections. Browser-origin isolation still applies: the address bar records URLs opened through the workspace, not unreadable internal URLs of third-party frames. Addresses without a protocol use HTTPS for domains and HTTP for localhost or IP literals; explicit HTTP/HTTPS is preserved. The address bar offers up to 20 file candidates matched against complete project-relative paths, accepting forward/backslashes and mixed separators. Selecting a candidate opens that file; Enter without a selection opens a file only when its complete path and filename exist, regardless of suffix, otherwise it treats the input as a web address. Partial matches never implicitly select a file. Arrow keys select, Enter confirms and Escape dismisses. Small projects filter cached metadata; larger projects use bounded file-only searches and show partial-result or failure reasons. Matching does not change the file-tree filter, URL or navigation history. Files must stay within the signed project root for direct file previews. Web previews retain sandboxing but use their normal website origins for storage/authentication, with forms, popups, downloads, dialogs, user-authorized Storage Access API requests and fullscreen/media/clipboard-write capabilities subject to browser permissions. Cross-origin isolation and blocked top-level navigation protect the workspace; privileged viewer HTML refuses framing, while local HTML/SVG/XML retains its response-level origin sandbox. Cross-origin web-frame requests reveal only the workspace origin, not the signed path. Site X-Frame-Options/CSP, third-party-cookie rules and HTTPS/HTTP mixed-content restrictions still apply; use **Open in new window** when embedding is blocked rather than bypassing those policies. Web and Terminal frames stay mounted across tab switches. In a file or Diff preview, press <kbd>Ctrl</kbd> + <kbd>`</kbd> or click the bottom panel button just before the file area expansion button to show or hide the project Shell. The shortcut also works when the bottom terminal has focus. The panel follows file previews and opens with one terminal tab. Press **+** beside the last terminal tab to start another Shell. The rightmost **×** closes the panel and ends every Shell in it. Closing its last tab also closes the panel. Each terminal keeps its own history while you switch tabs, hide the panel, or collapse it with the chevron. Drag the top edge to resize the panel. The **Open Terminal** launchpad action opens a separate Shell in its own tab. Both use the same plain monospace terminal and the current Workspace session, with no extra password or Feishu approval. Merely opening a saved Workspace URL does not start a new Shell. Use the Shell’s exit command to end it. Clicking the close button on a Workspace terminal tab ends that Shell. Closing the Workspace browser page starts a 30-minute disconnect timer. Logging out of Workspace ends the Shells started under that session. URLs save tab targets/instance IDs, filters and layout, never terminal passwords or browser grants.

In narrow layouts showing one pane at a time, swipe left or right, at up to 50° from horizontal, to move between **Tasks → Chat → Files**. A quick flick or a longer drag changes panes. You can swipe again before the animation finishes. With reduced motion enabled, the pane changes without animation. Your current task, open file tabs, and reading positions are retained. On phones, opening a task from the list and pressing Back returns to the list with that task still selected. After browser Back returns from a preview to Chat, swiping left or opening Files restores the most recently viewed still-open tab, including HTML previews in tasks without a project directory. Cancelling the swipe leaves the chat, retained tabs and browser history unchanged. Code, tables, and tab strips scroll horizontally while there is room in that direction. At the edge, start a new swipe outward to change panes.

On phones, including landscape, the file/change list and content are separate full-width views. Selecting a file opens its content, and the tree icon returns directly to the file/change list. Reading uses a compact toolbar and narrower line-number gutters. The repeated page title and path are hidden, while full paths remain available in the list and tab tooltips. The file tab strip and content toolbar are hidden in list mode, without discarding opened tabs or their reading positions.

The tree icon beside Back in the mobile content toolbar and clicking the top-right Files icon while already in Files return directly to the current file/change list, without stepping through history or closing tabs. The tree icon matches the file-list toolbar, and the top-right Files switch keeps its folder icon. Directory rows in both trees show only an expand arrow, without folder icons; same-level names align. Mouse clicks do not draw a directory focus frame; keyboard focus stays inside the row. Directory toggles prevent incidental text selection, while filenames remain selectable for copying; drag-selecting a filename does not open the file. Expanding and collapsing keep the directory row in place while changing its children below; any temporary bottom space needed to avoid a scroll jump is released when scrolling up or expanding. Thin vertical hierarchy guides appear for hovered folders, while the current file's ancestor guides remain visible. They follow file and Diff tabs across cached and lazy-loaded trees without changing indentation or taking layout space. Hover and selection backgrounds span the full tree row without moving icons or filenames. Current-file rows use stronger blue highlights, while hierarchy guides remain visible above them. Desktop tree rows use a compact 26-pixel height with slim chevrons; mobile rows retain larger touch targets. File and Diff trees, tabs and address suggestions share compact, standalone SVG symbols without a common background. Shell uses a dollar prompt, HTML uses an HTML5 outline, and other types retain their own recognizable shapes; colors adapt to light and dark themes without runtime fonts or an icon-library dependency. C/C++ source aliases (`.c`, `.cc`, `.cpp`, `.cxx`) share one symbol; headers (`.h`, `.hh`, `.hpp`, `.hxx`) use a related but distinct symbol. Python, TypeScript, JavaScript, JSON and Markdown variants also share their language icon. CMake (`CMakeLists.txt`, `.cmake`), Make (`Makefile`, `GNUmakefile`, `.mk`, `.mak`), GN (`.gn`, `.gni`), Ninja (`.ninja`) and Bazel (`BUILD`, `WORKSPACE`, `MODULE.bazel`, `.bzl`) have dedicated build icons. License/COPYING, `AGENTS.md` and README files have separate scales, robot and book symbols; case-insensitive special filenames take precedence over generic extensions, including localized README files. Git-ignored files and directories appear gray but remain browsable. Project search skips ignored untracked files. The file tree also shows Git status only for changed files (U/M/A/D/R and conflicts), and a count of changed files inside directories. Changed files show green added/red removed line counts before the rightmost Git status badge; directory counts also stay at the trailing edge. Smaller text and naturally sized badges keep the columns compact without padding for the widest count; directories sum all descendant counts, independent of filtering and pagination. Counts use net HEAD-to-worktree changes, including untracked text files, without double-counting staged edits. Binary or unreadable/oversized untracked files show a dash; tooltips explain unavailable counts or partial directory totals. Switching to Diff preserves the original path for renamed files. The **Refresh Files** command rereads status; Git status failures show their reason without blocking file browsing. Reopening a tab restores its reading position, and browser Back from the list returns to the detail view.

Choose **Workspace** next to **Preview** at the bottom of the Feishu progress card to open the task’s chat. For project tasks, the file sidebar defaults to Git changes. Refresh restores the current pane, and direct file links open the specified view.

After `agentbot login`, Workspace links in Feishu startup cards, progress cards, task notifications and `/workspace` open the signed-in server at the current device, Profile and task. The browser still requires an account authorized for that device. Temporary disconnections keep the server link.

Without a cloud link, Feishu only offers a direct link when the listener has a non-loopback address and `fileViewer.directAccess.allowFrom` permits remote clients. With `allowFrom: all`, changing the listener to `0.0.0.0` grants account-free access to every reachable IPv4 client. With the default policy, use the loopback URL on the host or run `agentbot login` there, then send `/workspace` again. If an older link denies direct access, sign in online and select the registered computer.

The Feishu `/workspace` command opens the current task for that chat or topic, including tasks without a project. If there is no current task, the linked task is unavailable, or you visit `/workspace` directly, Workspace opens the new task page and restores any existing draft. The task is created when you send the first message. Opening a page never starts an Agent or Shell.

The Feishu startup card shows the current task without its ID, or the default Agent when there is no task. It lists the Agent Bot version, configured Codex and TraeX versions, startup time and restart reason. Version checks prefer an already-running App Server. If it hasn't reported a version, the card checks the installed CLI without starting the App Server and retries once on failure. When available, the **Workspace** link follows the same rules as the `/workspace` command.

The new task page greets you based on your local date and time. It counts days from the earliest retained Workspace task, with the first day counted as day one. It also shows conversation turns, Agents you’ve chatted with, projects, and the number of your next task. Totals include archived tasks and count shared turns across forks only once. The AgentBot logo stays still when reduced motion is enabled.

After sign-in, the robot kaka makes a different entrance on the home page and shrinks into a Workspace pet when you send your first message. Click to interact or drag it to a nearby perch. Right-click or long-press to choose a quiet, natural, playful, or super active pet, pause it, change task notifications, or hide it. Type `>pet` in the command palette to bring it back.

kaka runs locally. The paw menu's “和 kaka 一起玩” lets it borrow a word, number, icon or button. It chooses actions using nearby ledges, energy, time and weather. When materials are available it can collect the missing parts, build an object and try it out. Release kaka over a ledge to see it fall and land.

All windows share a single pet. Switch focus or choose “叫 kaka 过来” to bring it over. Display, creation, awareness and weather location preferences live in `kaka.yaml` in the Profile directory. Restart Agent Bot after manual edits. The first time kaka loads after upgrade it imports existing preferences. Progress and artwork stay in `pet/pet.sqlite` beside the main database. Under the paw menu’s “设置”, turn off “感知我的工作节奏” to clear the pet’s activity and conversation counters.

Enable “用 App Server 创作新制品” in the paw menu’s settings to let kaka design plants, animals and equipment during daylight, when supplies and stamina allow. This option is off by default and uses model quota. All windows share five creation slots per server calendar day. Each design gets its own ephemeral conversation on the selected Agent’s shared App Server. If generation or validation fails, kaka explains the problem in the same conversation for up to two revisions. Each round has its own 20-minute timeout and consumes model quota. All rounds share one creation slot, even if the design ultimately fails. Failed creations leave supplies intact. Click the house to check materials, progress and finished designs. An AI badge in the top-right corner of each AI-generated work’s card stays visible even after you put it away.

Choose kaka’s Agent and creation model in the same settings panel. A single App Server Agent is selected automatically. Switching Agents resets the model to that Agent’s default and loads its available models. The server saves your choice for the next creation without changing chat settings.

New creations use native Canvas 2D. Before saving a piece, Workspace tests its life stages, actions and weather responses in an isolated browser worker. Keep a Workspace window active during creation. If no result arrives within two minutes, the attempt counts toward the daily limit and kaka keeps the materials. Creations can react to time, weather, terrain, neighbors and kaka’s movements, such as chewing when food reaches their mouth. Interactions run locally without additional model calls. Existing creations still work. See the [program format and examples](docs/kaka/kaka-blueprint.md).

Tasks on the same Workspace page share one home, garden, inventory and work schedule. Only a handoff between foreground pages counts as travel. Each task retains its own scenery and local projects. The mountains, stream, groves and plots keep their positions across visits and window sizes. A small flag in the background marks the next local project. Use the paw menu to join the pet as it sows grass, plants flowers or a tree, builds a cabin or lights up crystals. Tasks and windows share one collection of creations.

From December 16 to 25 in kaka’s local time, most work shifts go toward Christmas preparations. The little house shows the current step. The ten seasonal designs are built in and share the daily object limit with ordinary projects. kaka also prepares marshmallow cocoa, a Yule log cake and herb roast chicken. The first serving of each dish per season adds a display piece without using a building slot. Simulated weather brings more snow during this period. Live weather still follows the selected location.

Workspace decorations are off by default. Turn on “显示工作台装扮” in the paw menu under “显示设置” to let kaka add lights and greenery to the header, composer, dividers and buttons. The house shows progress through 20 sections over about two days. Each section takes about 25 minutes. Switching decorations off hides them and stops work. Switching them back on resumes from the last completed section. The trim is put away automatically at midnight as December 26 begins.

kaka tends crops and makes gifts. Click the little house in the header to accept a gift and browse two tabs.

- **作品 (Collection)** groups pieces across tasks by creation date, newest first. Identical pieces made on the same day share a card marked ×N. Click or drag to place one at a time, starting with stored pieces. Hover to preview the life cycle and actions in six seconds without changing the piece’s age or creation date.
- **每日活动 (Daily activities)** shows counts and total time per activity, including inventory checks, companionship, rest, play and production. Time is split at local midnight. Kaka checks inventory for 30 seconds when idle with an empty backpack, at least two hours apart. Switching tasks preserves progress, and new assignments wait until the check ends. For jobs such as logging, each step has its own count and duration. The job accumulates time across steps and counts once upon completion. Older counts are preserved and entries without timing data are marked 未计时.

Drop a piece anywhere it fits in an empty space in the header, toolbars, task list, chat or file preview. Pieces scroll with their content. Hover for a second to see the outline glow, then drag a piece to move it or return it to the glowing house.

kaka looks for open space across the visible panes, including the file tree, preview and tab strip. Grass grows in patches and vegetables grow in rows of five. Each plot grows and regrows as a unit. If the layout becomes too crowded, a piece hides until it fits again. Its growth continues while hidden.

Across all tasks and windows, kaka can start incubating up to two eggs, hatch up to two animals and make one nonliving object per server calendar day. Plants are exempt from these limits. Animals live for 48 hours including four hours in the egg and eight hours growing up. During rain, snow, fog, strong winds or extreme temperatures, kaka postpones outdoor chores and can feed animals from stored food. The animals spend more time napping and take fewer walks. Plants and objects last 24 hours. Moving, storing or harvesting a piece never pauses its clock. At the end of its cycle it returns home. Placing an expired animal again starts a new incubation and counts toward the daily limit.

Pieces on shared controls keep their positions across tasks. When the document changes, kaka looks for nearby space in the same pane. Collapsing a pane hides its pieces until you expand it.

In daylight kaka searches the visible workspace for seeds and stone. To prospect for ore, kaka cracks open visible text, individual letters or icons with a hammer. If a strike reveals nothing, kaka tries another spot. Mining begins once a crystal appears. The animation leaves the original text and controls intact.

When wood runs low, kaka plants a pine in an open spot. Only visible, mature pines and Christmas trees provide timber. Covering a tree or putting it away pauses the work. When the same tree becomes visible again, kaka can resume where it left off. The stump usually takes about two hours to regrow. Fruit trees are reserved for fruit.

Grass, vegetables, flowers and fruit trees usually mature in one to two hours, depending on rain and temperature. kaka feeds rabbits and deer and stores extra produce for bad weather or the next growing cycle. A cabin keeps animals full longer in bad weather. A windmill increases the yield.

Between 07:00 and 21:00 local time, kaka fits work around meals, a midday nap and breaks for bad weather. In the active Workspace, kaka gathers wood and stone and cuts boards as projects need them, and replenishes animal feed. The header shows the current step. Switching tasks keeps completed steps. The next facility in rotation is a cabin, farm, workshop, waterwheel or windmill. These share the daily limit of one new nonliving object. From December 16 through 25, regular construction pauses while kaka makes Christmas gifts, decorates the Workspace and prepares festive meals, with breaks to tend plants and animals.

Open the house to see the backpack, supplies, parts and prints. Gathered supplies and page collectibles share four slots. When the pack fills or no suitable part is nearby, kaka returns home and unloads one item at a time. The load stays in the pack across tasks until delivery finishes. A collected icon or text fragment leaves a faint impression until you move the pointer, tap, type or scroll. The original content stays intact.

Hover over a supply to see when its oldest batch expires. Each batch lasts 24 hours from collection. Work costs stamina, which kaka recovers by eating homegrown produce or sleeping. Across all tasks, kaka waits at least 35 minutes between sowings and 20 minutes between batches of gathered or harvested materials. Work on the next batch can begin during this interval.

Hover over the pet to see its current activity and purpose. It follows its daily plan even in super active mode. It collects digits and icons for projects, uses climbing gear for distant targets, and waits when a target is unavailable. Clicking page controls no longer starts a random performance. You can still request a performance from the pet menu.

Right-click the pet to pick a performance suited to the current page. When there is room beside visible code, diffs, file names, or folders, the pet can hop between rows. It also visits these areas during automatic play.

Hover over the paw in the header to see kaka’s activity, map, time and weather. With “显示背景” on, the landscape shows through the status bar, task list, chat and file panes. Rain, snow and creations appear in front. kaka can walk along text and dividers. Open “和 kaka 一起玩” and choose “一起去登山” to invite kaka on a hike when available. Press Escape to return from an activity list or close the menu. Your background setting stays in place.

Platforms sit above the text. Flowers and crafts in this task move to the lakeshore for display when their platforms scroll out of view or lack space. The sign shows the total number of workshop materials gathered. The ordinary Workspace view also briefly shows new pickups and completed work.

kaka follows the active Workspace window's time zone for meals, afternoon tea, bedtime music and sleep. Choose “设置” in the paw menu to search for a city. Where supported, “使用定位” takes a one-time location reading with your permission. All windows then share the selected location's clock, sunrise, sunset and weather. kaka dresses for the temperature, takes shelter in rain and can build a snowman when enough snow has accumulated. Rain waters the garden and warmth melts the snow.

The default weather is simulated. Searching sends the city name to [Open-Meteo](https://open-meteo.com/). After selection, the pet saves the place name and coordinates rounded to 0.1° and checks the weather roughly every 20 minutes while visible. Failed refreshes use cached conditions up to 90 minutes old before returning to simulated weather. Select “关闭当地天气” to forget the location and stop syncing. The free endpoint is for [non-commercial use](https://open-meteo.com/en/terms).

Open the paw menu in the header and expand “显示设置” to control the visibility of kaka’s creations, kaka, the background, weather, Workspace decorations and routes independently. “显示通行路线” defaults to off, hiding mountain trails, paths between plots and kaka’s planned route. When enabled, the planned route remains visible even with the background off. Check an item to show it or uncheck it to hide it. Hidden creations keep their placements and remain available in the house. The server saves these settings in kaka’s profile and shares them across tasks and browsers connected to the same Agent Bot.

The mountain and weather icons in the header stay in sync with “显示设置”. The background defaults to 20% and weather effects to 40%. Click either icon to toggle it, or hover, long-press or focus the icon and press Down Arrow to adjust its strength from 0% to 150%. Setting it to 0% turns it off. Turning it back on restores the previous strength.

Simulated weather follows local time and the seasons. Morning mist appears only between 05:00 and 09:00 and thins over its last 15 minutes. Dry and wet spells can last a day or more. During wet spells, clouds gather before rain or snow and linger for 15 to 30 minutes afterward. Short showers are more likely on summer afternoons, and snow is more likely on winter nights than at midday. These rules leave local observations and manually selected effects unchanged.

The background follows the time and weather at kaka’s location. The sun rises on the left and sets on the right. A crescent moon and stars appear on clear nights. Clouds partly obscure the sun or moon, while overcast skies, rain and snow hide them. The ridges and water pick up the colors of dawn and dusk.

The weather slider stays in sync with pet settings and “四季与圣诞”. Turning off the effects leaves weather sync active, so the weather still affects the background, kaka and the garden.

In “四季与圣诞”, you can also play short weather scenes, grow flowers or a fruit tree, or invite a reindeer. Turn off “自动出现” to suppress ambient effects during normal work. Press Escape to stop a performance or choose “收起场景” to dismiss the current effects.

The pet can bump letters from below, scatter them, break them into blocks, or spin digits like reels. It can also surf the composer, fish for icons, bounce on a button, or turn an icon into a swing, a yo-yo, or merging droplets. It chooses activities based on visible icons, words, and the space around them, avoiding recent picks when possible. These effects leave text, numbers, drafts, and button actions untouched.

Routes, outfits, props, wave colors, and landings can change each time. The pet's personality, energy, and appetite influence what it does next. Kaka continues the current action while you type. Press Escape to stop a show. The pet yields to text selection outside editors and task alerts and respects the system’s reduced motion preference. See the [pet extension guide](docs/specs/workspace-pet.md) to add new actions.

Kaka’s default spot is beside the house in the header. When you switch tasks, Kaka stays put in the task list or header and returns home from the chat or file pane. You can also choose “回家” from the paw menu.

Kaka reacts to the current task with gestures and headset lights. Notifications for other tasks appear above Kaka and stay clear of the message composer. When Kaka is asleep, off the page or too close to the top, notifications appear at the top center of the page. Click a notification to open that task. The notification preference is local to the browser and leaves Feishu notifications unchanged.

Workspace runs independently of Feishu. New installs listen on `fileViewer.host: 127.0.0.1` only. `fileViewer.directAccess.allowFrom: all` permits every client that can reach that listener without login. **Restrict the allowed IPs or CIDRs before listening on all interfaces**: this also grants access to files and terminals. Use `[]` to disable direct access. Existing lists are preserved; older non-loopback listeners with no list stay loopback-only.

Anyone with Workspace access can manage direct access and software updates. Open **Workspace settings → 工作台直连**, or **`/setting` → 高级** as the Feishu owner. Enter `all`, `none`, or comma-separated IPs/CIDRs in Feishu. Changes apply after a safe restart.

The avatar menu shows the connected computer's name and device ID, or its hostname if unregistered. User and device IDs start with `U` and `D` respectively, followed by eight random digits, including any leading zeros (for example, `U00123456` and `D00005678`). Profile IDs are eight case-sensitive letters and digits, such as `a3T0h8Qz`.

The online service assigns unique short IDs within each deployment. Registering again after revocation gives the device a new ID but keeps the same Profile ID. Upgrading assigns short IDs to existing records automatically. Existing Workspace links and login credentials still work.

Use **Local / Online** to keep the current task when switching modes. Right-clicking the avatar or menu focuses the switch. Online mode requires an authorized, connected device. Choosing **Local** opens a new tab on the same computer, where Workspace verifies the AgentBot instance before restoring the task. The online tab stays open and does not probe the browser's local network. Hover over an unavailable mode to see why it is disabled.

Cloud connections require account login and an approved device/Profile registration. Forwarding headers never establish direct trust. The legacy terminal.password setting is retired. Tasks, chat, files and terminals use one Client SDK and authorization scope, with SQLite persistence. See [cloud deployment and architecture](docs/workspace-deployment.md). Signed read-only links retain their existing scoped authorization.

The server-side Workspace, native email accounts, administrator service and TURN can run in Docker; external OIDC is optional. From a source checkout, use `deploy/windows-docker.ps1` to install a dedicated WSL Docker environment and `node deploy/local.mjs up --build --trust-local-ca` for local HTTPS deployment. Set `--origin https://<machine-ipv4>:9443` for access from another device; each client must trust the generated local CA. After moving the same Cloud database to an address unknown to the device, run `agentbot device set-server --server <HTTPS origin>` to verify it and retain the registration. See [Docker deployment](docs/workspace-deployment.md#docker-on-a-local-windows-computer).

Selecting a task does not change the current Feishu task. The browser tab shows **task name · latest Prompt excerpt · project directory name · AgentBot Workspace**, omitting any missing part. The page header still shows the project. Chat shows paged history on the current branch and receives live updates through one page-level SSE connection; reconnecting reconciles with a snapshot. The round **Jump to latest** button at the bottom right immediately scrolls to the bottom of the loaded conversation without making a request. Incoming messages follow the bottom when already there and keep the reading position when scrolled up. Opening an older reading position or reconnecting after missed updates automatically loads the intervening turns in order, without moving the reading position. The live tail is never displayed across a gap.

Workspace reloads automatically when Agent Bot restarts or the Workspace build changes. The current task, file tabs, reading position, and draft text, images, files and annotations are restored in the same browser tab. Chat returns to the reading position as Prompt images finish loading. A new-task draft also survives a refresh before its first Prompt. Workspace waits for local attachment writes before reloading. If the browser cannot save an attachment, the composer shows a message and defers automatic reload. Expired cloud account sessions require a new login; allowed direct access does not.

Click **Refresh** inside the address bar to reload the selected file, Diff or web page. Web refresh uses the URL shown by Workspace and retries the page title. Click a file preview or hover over it with no input focused, then press **Ctrl/⌘ + `+`** or **Ctrl/⌘ + `−`** to change the text size in file, Markdown and Diff previews. Workspace remembers the size in the browser. Hover over the zoom icon beside Refresh to see the zoom percentage, or click it to return to 100%.

In source and Diff previews, press **Alt+Z** or use the right-click menu to toggle word wrap. Workspace remembers this setting in the current profile. Wrapped lines keep their original line numbers.

Open videos and archives in the file sidebar or click an attachment in a draft or chat message to preview it. On narrow screens, tap a draft attachment once to select it and again to preview it. Creating or restoring a draft, switching tasks, or closing an image preview on a narrow screen leaves the composer unfocused so the on-screen keyboard stays closed. The video player supports seeking and full screen. Format and codec support depend on your browser. If playback fails or a binary file cannot be previewed, the preview area offers a download button.

Browse folders in ZIP, WHL, JAR, APK and similar packages. The browser decompresses individual entries on demand. For TGZ archives (`.tgz` and `.tar.gz`), folders appear as the browser reads the stream without extracting files to disk. Listing all entries takes one full pass. Opening a file reads from the beginning up to that entry and may require another request for large archives.

Archive entries use the same file icons as the Workspace file tree. You can preview UTF-8 text and common images. Recognized source files up to 512 KiB get syntax highlighting. Larger text files open as plain text. Download the original package to inspect encrypted or unsupported entries and files larger than 16 MiB after decompression.

Workspace previews up to the first 16 MiB of source files. Large source previews reserve the full scroll range and fetch nearby sections as you scroll. Enter a path such as `src/index.ts:25000` to center the target line where the scroll range allows. Source and Diff previews lay out and paint code near the viewport, with horizontal scrolling for long lines.

Place the caret before or after a bracket in a source or Diff preview to highlight both brackets when the pair is loaded. Brackets within a highlighted string match within that string on the same line. Diff previews match deleted lines in the old version and other lines in the new version.

With focus in a text file preview, press **Ctrl+F** or **⌘+F** to search the entire file, including sections outside the normal preview range. In source and Diff previews, each search starts after the visible caret or at the focused line. If neither is visible, it starts at the top of the current viewport. Searches wrap at the end of the file. Other visible matches have a lighter highlight. Moving between fully visible matches leaves the scroll position unchanged. If a match is clipped at the top or bottom, the preview scrolls to center it. A single-line selection fills the search field so you can move to the next or previous occurrence from that selection. With the search field focused, use **↑** and **↓** to browse recent searches saved in this browser. The find bar shows the current match and total count. Toggle `Aa` for case-sensitive search, `ab` for whole-word matches, and `.*` for line-by-line regular expressions. The options can be combined. Use the arrow buttons or **Enter** and **Shift+Enter** to navigate, and **Esc** to close. Workspace highlights the match in the source and opens the relevant section when needed. Matches beyond the preview range and in clipped lines show the source excerpt with its line and column. Searching rendered Markdown opens the source at the match.

The same shortcuts search added, deleted and context lines in the selected Diff scope, including recorded tool patches.

The chat header shows the status, Agent, recorded turn count for the current branch, cumulative token total, and session log size when available. The token total includes cached input. Agent Bot saves these metrics with the task and uses the last measured log size when the file size cannot be read. On narrow panes, scroll the task details horizontally. When a task is bound to a Feishu group, click the Feishu icon beside the title to open the group in the installed Feishu client.

While a safe restart is scheduled, the indicator in the upper-right corner of the chat pane shows how many tasks are blocking it. During the countdown, it shows the remaining seconds. Hover over the indicator or select it to see the restart reason and current status. In wide chat panes, the card stays visible in the right sidebar above the execution plan. Hover over a running task to read its current prompt. The list updates as tasks finish or their final replies are delivered and clears when the restart is cancelled.

Select **Pause** beside a blocking task to hold its work and queue until restart. Other tasks continue. **Restart now** pauses all remaining tasks before restarting. If a pause fails, the service stays online. After startup or cancellation of the restart, Agent Bot checks the original App Server turn, reconnects to active work and continues a confirmed interruption in the same task before processing queued prompts. The continuation stays linked to the interrupted turn, preserving Workspace history even if the task's conversation binding has changed. Startup repairs older continuation links only when the recorded execution source and both task-owned turns are available. A user Stop takes precedence. Temporary tasks, terminals and runs whose state cannot be verified cannot be automatically continued.

Chat shows all recorded activities in each turn, including turns with more than 80 activities. Tool titles appear in order, and expanding a tool loads its command, output and errors.

Click **+** in the file-list toolbar to open **Choose directory**. Select a task-associated directory or enter an absolute directory path on the Agent Bot host. Each directory gets a tab in the file list with its own file tree and uncommitted Git changes. Selecting an open directory reuses its tab. Switching directory tabs leaves the current file preview open. The task saves the directory tabs, their order, and the selected directory across refreshes and Workspace visits. Close a directory tab to remove it from the file list.

The file and change lists share one **Graph** panel and keep its scroll position when you switch lists. Expand the panel to see the current branch's commits, authors, labels, and parent links for the selected directory. Click the icon before the branch name to view all branches or search local and remote branches by name. Search ignores case. Use ↑ and ↓ to highlight a match and Enter to view its history. Graph remembers the branch filter for each directory across reloads and task switches. Filtering leaves the checked-out branch unchanged. A gold diamond marks the tip of the remote's default branch when Git has its default branch reference. Hover over a commit to see its short hash and local commit time. Drag the top edge of the Graph header to resize it. Expand a commit to see its changed files and use the Graph toolbar button to switch between a directory tree and a flat list of full paths. Click a file to open its historical Diff in its own tab. Merge commits compare against their first parent.

Right-click commits in Graph and choose **Set as Diff start** and **Set as Diff end** in either order. The changes list and open Diff previews compare the two snapshots, excluding the start commit and including the end commit. Graph highlights commits reachable from the end but not from the start (`start..end`). If an endpoint is outside the filtered history or on a later page, it appears separately at the top of Graph. The range header shows each short commit ID and one branch if available. Hover over either endpoint to see all branch names. Click **×** to return to uncommitted changes.

The commit menu also lets you add a reference to the chat draft. Graph shows each commit on a single row with one branch or tag. Narrow rows prioritize the commit time. Hover for the author, all branch and tag labels, and the full timestamp. Rows show relative times for commits less than seven days old and omit the year for other commits less than a year old.

Agents can associate a directory with the task using `agentbot task metadata directory add <path>`. The command resolves project paths to their root. For a user folder without project markers, add `--user-directory`. Temporary directories are excluded. Use `list` to find a record ID and `remove <id>` to remove the association.

After signing in, paste an absolute file path from the Agent Bot host into the address bar and press Enter to open it in the top-level file tab bar. Workspace resolves the file against its Git root or containing directory. With a task open, an absolute directory path or a task directory shortcut opens the directory in the file list. A file opened through the address bar can also be located in that list.

User messages, Commentary and Agent replies use the 14px body text size of Turn Preview's final answer. Commentary and visible messages separate compact execution groups. Consecutive tools stay together when reasoning is interleaved. The group's single-line title follows the latest heading supplied by the Agent in that group, including later sections of the same reasoning item. The fallback is **Tool execution**. Groups start collapsed and retain your expansion state throughout live updates and when the final answer arrives. Commentary, visible reasoning summaries, and answers stream into their existing rows. New response text for the selected task is sent in short batches as it arrives. Opening a tool loads its saved command, result and errors into one compact log panel. Shell commands use Turn Preview’s readable formatting without changing the original record. Output preserves line breaks and indentation; long lines scroll horizontally inside the panel instead of wrapping. Scroll near the end of the loaded text to fetch the next section, or use **Load more**; large journals are not truncated by size. If the original log is missing, Workspace identifies the saved excerpt as such. Tool rows show an icon for the tool type. Hovering a tool or group title gently brightens its text. Tool errors use a muted label inside the log, and recorded timing appears below the log. File links show their path on hover.

Expanding a file-change tool lists its file paths and any recorded addition and deletion counts. Click a file name with a saved patch to expand it inline. The icon in the upper-right corner switches the file tab to Diff and selects **This change**. Right-click the highlighter icon to switch between the tool's recorded changes and available Git scopes. Workspace indicates when the patch recording was truncated. Files without a patch still link to their current Git Diff when available. Expanding a `view_image` tool or a completed TraeX `Read` tool shows a preview of each recorded image while the file is available. Click the image to open the full preview.

The chat's file-change summary puts each file and its line counts on one row. Project files use relative paths and files outside the project use absolute paths. The latest turn's plan sits to the right of the conversation when there is room. On a narrow pane, click the progress indicator above the composer to see the steps.

The final answer toolbar copies or downloads the full Markdown using the same format as Turn Preview. Share opens that turn's Turn Preview in a new tab. Reset returns the current chat to the end of the selected completed turn. Each reset or prompt edit has its own collapsed section at the reset point, listing only the turns it replaced. Editing and resending the last interrupted prompt folds just that turn. New turns continue below the section. Fork opens a new Workspace task at that same turn and preserves the active Feishu task.
The toolbar shows the turn's end time and duration. Hover over or tap the timing to see recorded token usage, model call count, and tool count calculated the same way as in Turn Preview.

Use the pencil icon beside a sent message to edit its text and attachments in place. Remove attachments, add images and files with the plus button, paste or drag them into the editor, or click an annotation to edit its note. New references and annotations go into the message being edited. Cancel leaves the original message and the composer draft intact. In a running App Server task, editing does not interrupt work until you choose **Stop and resend**. Workspace waits for the current turn to end, then returns to the end of the preceding turn and starts a new turn with the edited text and attachments, just like **Send** in an idle task. Editing a follow-up within a turn restarts from before that turn. Editing the first message starts with empty conversation history in the same task. The replaced turn and later turns remain in the collapsed Reset history. Local files keep their current contents.

Right-click a file workspace tab and choose **Pin** to show its icon in the fixed area on the left of the tab strip. Right-click the icon and choose **Unpin** to return it to the scrolling strip. Pin state is saved with the workspace tabs.

**Close Tabs to the Right** and **Close Other Tabs** use the tab you right-clicked as the reference point. Both keep pinned tabs open.

In normal mode, each task row shows the task name and last update time on the first line and a preview of the latest Prompt on the second. When the second line includes a status label, an icon precedes it. In both modes, a gently pulsing green dot marks a running task and a blue dot marks an unread reply. Other tasks have no dot. Dates use your browser’s local time zone.
For previously saved standalone TraeX background-notification turns, the subtitle keeps the previous Prompt preview. New automatic notifications after task completion are ignored.
The second line shows a draft icon followed by `草稿：…` for an unselected task with a local unsent draft and no active or queued turn.

By default, each project shows up to five tasks, ordered by last update time, newest first. Use **More tasks** or search to find the rest.

Right-click a task to reference its session ID and title in the current draft, rename it in place, or archive it. Press **Enter** to save the title or **Esc** to cancel. **Archive** acts immediately on an idle task with an empty queue. The task moves to the **Archived** filter, where its conversation is read-only.

Above the project list, **Recently used** shows unarchived tasks updated in the past seven days across all projects. The most recently updated task appears first, including a new task with no messages. The order follows the time shown on the right and updates live. The first five tasks and any additional running tasks are visible by default. Running tasks remain visible even after seven days.

Hover over the **Recently used** heading and click the icon on the right to switch between compact and normal mode. Compact mode hides subtitles in both task lists. AgentBot saves this choice per profile on the host device, so it follows you across browsers. Search results still show matching excerpts.

Drag the divider below **Recently used** or focus it and use the Up and Down arrow keys to resize the list. Expand it past the initial rows or choose **Show more** to load the remaining tasks. The two lists scroll independently. Your browser remembers the height and whether the section is collapsed. Search and the archived view hide the section.

Within each project, tasks keep their relative positions until you reload the page. Titles, status, timestamps, and list membership update live.

An Agent Bot task with an unread reply has a bright blue status dot with a thin ring around it. When the latest reply comes into view in the foreground chat, the ring disappears and the dot returns to the task's status color. The server saves the read position per Workspace owner and task, so it syncs across tabs and devices for that owner. Replies completed before the page opened also show as unread if they have yet to be viewed.

Select the turn count in the Workspace chat header to find a prompt by keyword or turn number (for example, `#128`). Use the arrow keys and Enter to jump, or Esc to close. Hover over an entry to see the reply time and a short preview of the answer. On desktop, pause over the left timeline for about 50 ms to magnify the ticks and see five nearby prompts. Hover over a row to preview up to two lines of the original prompt and two lines of the reply. The prompt time and bookmark button sit above the preview. The popover search field matches only your prompts and follow-ups in this conversation. Use the arrow keys or mouse wheel to preview matches, Enter to jump and Esc to clear the search. Scroll over the timeline or popover to preview one prompt at a time. The marker follows the preview and turns amber on bookmarked turns. The popover and chat stay in place. Click a prompt or tick to jump, or use the popover arrows to jump to adjacent prompts. On narrow screens, press and hold a directory entry to preview it. **Return to original position** takes you back to where you were before the first jump.

Click a turn number in the directory or the bookmark button below an answer or in the timeline popover to mark a turn and its follow-ups. Hovering over a directory entry replaces the `#` with a bookmark icon. Touchscreens show the icon by default. The timeline uses blue for the current position and amber for bookmarks. Use the bookmark filter beside the directory search field to see only marked turns. Bookmarks are local to this browser. Temporary task bookmarks stay in memory only.

While a turn is active, a single line above the Workspace composer shows elapsed time, model, reasoning effort, estimated output speed, and reported token usage. When App Server reports output tokens, Workspace updates the average speed for the turn in `tokens/s`, excluding known time spent in queues, running tools, or awaiting approval. You can scroll the line horizontally when space is tight. Token usage uses the same calculations as Turn Preview.

Choose **New task** in the task list to open a draft. The draft inherits the currently open task’s project, Agent, Provider, model, and reasoning effort. It also inherits the task’s permission mode when it uses the same Agent. Drafts are saved separately for each source task. Use **×** to clear it, or **Choose project directory** to pick a listed project or enter an absolute path on the Agent Bot host. Sending the first Prompt creates the Agent session. Tasks created or forked in Workspace stay in Workspace until they are explicitly linked to a Feishu group. Click the Feishu icon with a plus beside the task title to create and link a private group for that task. Once linked, Workspace opens the new group in the Feishu client. If the browser blocks the automatic launch, click the same icon to open the group; its tooltip shows the group name and ID. A fork keeps the source history. In existing tasks and new drafts, the model control shows Agent and Provider submenus above the model choices when they have multiple options. For models that support reasoning effort, its submenu appears last in that top section. The separate reasoning effort button also opens those choices. For an existing task, a Provider change applies to subsequent requests. When choosing another Agent, the menu stays open so you can choose that Agent’s Provider, model, and reasoning effort. Closing the menu replaces the composer with a confirmation that displays the chosen model and reasoning effort. Confirm to create a Workspace task that inherits the current task’s prompts and final replies through the latest completed turn, using the same dialogue export as Clone. The source task and its draft are preserved.

Click one or more project names to update the draft immediately. Projects with the same name show just enough parent directories to distinguish them. When the path field is empty, choosing a project fills it with the project’s absolute path. Click a path segment to browse sibling directories, then click a directory to explore its children. Double-click the path or click the empty space in the field to edit it. Click **+** or press **Enter** in the input to select the added directory and return to the draft.

The first selection, marked **主**, is the working directory and determines where the task appears in the list. Click a selected project again to remove it. Removing the primary promotes the next project in selection order. Hover over a project to see its path and role. The other selected projects are additional App Server workspace roots and open as tabs in the file sidebar. Closing a tab leaves the task’s workspace roots unchanged.

Workspace groups local tasks and the sessions returned by each configured App Server by project. Search by title, project path, Agent or thread ID. Use the **Archived** filter for archived sessions. Workspace keeps the existing local task when the Agent and thread ID match. External sessions load history on demand. Click a local file link in a reply to preview the file in the sidebar, even outside the project. Viewing history or previewing files does not resume the session, create a local task or bind a Feishu chat.

You can continue an unarchived external Codex or TraeX session from Workspace. Sending your first message, changing the model settings or taking over the session associates the same thread with a local Workspace task. You can still scroll back through the original conversation, including interrupted turns. If another app holds the thread, close the session there and choose **Retry**, or choose **Create branch** to continue from the latest completed turn without interrupting the original. Other external sessions remain read-only. The task list displays the latest user Prompt from the external conversation when available.

When Workspace can verify a single external Agent process, choose **End process and take over** next to its name and PID. This acts immediately without a confirmation dialog. Agent Bot rechecks the identity, ends only the displayed process and immediately tries to acquire the original thread's writer lock. This can interrupt other sessions using that process. Once Agent Bot holds the lock, the composer returns with your draft intact and unsent. If another app reclaims the thread first, Workspace reports the conflict without terminating the new process.

To continue in an external Codex client, right-click a Codex task in Workspace and choose **Release session** (释放会话). This option appears only while Agent Bot holds the session and is disabled while the task is busy or messages are queued. Unlike `/release`, this frees only the selected thread, preserving its history and task associations. Reading history won't reclaim the thread. Sending a new message asks Agent Bot to resume it.

An empty, untitled task shows `新任务 (MM-dd)` using the configured Feishu group date format. Workspace uses the first message as the title until the Agent supplies a thread name. Later messages do not rename the task, and a manually chosen title takes priority. On upgrade, Workspace fills in titles for existing conversations that still have a date placeholder without reordering Recents.

Tasks already bound to a bot private chat reuse that chat from Workspace: the Feishu icon opens it, and new prompts and their replies use that binding if the task has no linked group or topic. These tasks do not offer group creation or `SwitchGroup`.

Linking a task to a Feishu group syncs new conversation activity only. Workspace-only turns and queued prompts from before linking stay in Workspace, even if they finish or run later. Reopening a task or restarting Agent Bot does not resend prior answers to the new group. On startup, Agent Bot also repairs old Workspace forks whose only Feishu binding came from the source task at creation, preserving their existing turn history.

Click the tray icon next to **＋** to stash the current text and attachments without sending them. The badge counts drafts in this task. With the composer empty, click the tray again and select a draft to move it back. Workspace saves stashes on the server so you can retrieve them from another browser signed in to the same Workspace. Stashes move into a new task when you create it. Temporary tasks keep their stashes in server memory until restart. If an upload fails, keep the original tab open and reconnect to retry.

Copy an image or file and press **Ctrl+V** or **⌘+V** in the composer to add it as a draft attachment. You can also use **+** or drag files into chat. Upload files of any format. Images and files share a **50 MiB** limit per message or scheduled prompt. A single attachment can use the entire allowance. References and annotations can contain up to 20,000 characters combined, including their sources and excerpts. PNG, JPEG, GIF and WebP display thumbnails and can be previewed before sending. Scroll an overflowing attachment strip horizontally with a gesture or the mouse wheel. Every draft attachment has an **×** button. In narrow layouts, tap the attachment to reveal the button. Tap a selected image again to preview it. The Agent receives local references to ordinary files. They can be downloaded from the Workspace conversation, and the Feishu Prompt lists their names. If an image exceeds the Feishu upload limit or fails to upload, the Feishu copy shows a notice in its place. The Agent still receives the original attachment and the task continues. Attachments stay in the browser until sending or queuing. You can send or queue attachments with or without text. Failed messages retain their attachments and a retry button while the page is open. A retry keeps the original request ID so the same message is submitted only once. Sending and approvals use the task’s original Feishu chat or topic. **Stop** interrupts the current turn without clearing the queue.

When composing a draft or editing a sent prompt, press **Ctrl+A** (**⌘+A** on macOS) or drag between the text and the attachment strip in either direction to select the entire message. Copy with **Ctrl+C** and paste into another chat in the same Workspace and browser to restore the text, files, images, references, and annotations. Other apps can paste the message as plain text.

Select text in chat or in a file or Diff preview to reveal the annotation and reference buttons. Moving the pointer onto the selection brings the buttons back. They hide five seconds after the pointer leaves. In source and Diff previews, double-click code to select a word. Drag across line numbers to select complete lines, or double-click a line number to select that line. A single click on a line number highlights that row and opens the annotation and reference buttons without scrolling. The code area gets a background highlight and the line-number text brightens. In a Diff, the highlight blends with the added or deleted color behind the code. For whole-line selections, the selection actions appear just below the start of the last selected line. Click the annotation button or press **Enter** with an annotatable selection to open the editor below the selected text. Press **Enter** or leave the editor to attach a non-empty note to the draft. Use **Shift+Enter** or **Ctrl+Enter** for a new line. The underline clears when you send the draft or remove the annotation. Hover over or tap the underlined source to read the note. Click the note to edit the draft attachment in place. Use **Add reference** in the selection toolbar to attach selected text. Wherever a context menu offers a reference, **Add annotation** appears directly below it. You can annotate files, directories, preview selections, web tabs, tasks, and Git commits. For a whole item, the annotation includes only its source details and your note. The context menu offers **Reference this file** on file rows, file tabs, and previews. With text selected in the preview, it offers **Reference this selection**. A web tab offers **Reference this webpage**. References become draft attachments with the file path or page URL and any selected text and line numbers. Annotations on selected file text include the absolute path and source line range. Rendered Markdown uses the corresponding source block's range, and chat annotations identify the selected message. Hover over the attachment to see its source and your note. Send it with your next message or on its own to ask the Agent to address it.

Draft references to text selections use a wavy underline on the source. Hover over or tap the text and click **×** to remove that reference from the draft.

References and annotations go directly into the model's Prompt with their source information, including when queued or scheduled. When sending annotations without message text, chat shows the generated instruction above the annotation blocks. File and directory references carry their paths. Selections of complete file lines carry the path and line range, plus the note for an annotation. Right-click a directory and choose **Reference this path** to add its full path to the draft. In chat and drafts, file line references and annotations display the filename and line range. Annotations also show the note. In sent messages, click the linked title to open its source. Before-change line numbers open in Diff. Hover over the title to see the source details. Chat excerpts display the selected text.

Click a directory reference to open the relevant file tree, expand the parent folders, and highlight the referenced folder.

Chat displays saved attachments and Agent Markdown images inline. Workspace shows sent prompt images as fixed-size thumbnails above the text and wraps them onto new rows as needed. Inline Markdown images in Workspace and Turn Preview keep the original size when it fits, otherwise scale down proportionally to the available width and at most 60% of the viewport height or 720 pixels. Workspace uses recorded PNG density when available and caps both inline and preview sizes at the original image’s pixel dimensions at the current display scale. Click a Workspace chat image or draft thumbnail to open a borderless preview, scaled down as needed to fit the viewport. Use the wheel or a two-finger pinch to zoom, and drag to move the image. Click or tap anywhere to close it. With motion enabled, the image expands from its thumbnail and returns to it on close. Workspace uses signed links to display local images inside or outside the task directory, including images generated by the Agent. Remote images in chat are not fetched automatically; unavailable images show a placeholder. Chat code blocks show line numbers. Unified diffs show original and updated line numbers and highlight added or removed rows continuously. Markdown tables wrap or scroll independently when necessary. The composer starts with room for two lines and grows up to a viewport-based limit. In an existing task, the model and reasoning menus open above the toolbar. **Enter** sends. **Shift+Enter** inserts a newline. The send button and Enter steer the running Turn or start a Turn when idle. **Ctrl+Enter**, **⌘+Enter**, or **Alt+Enter** queues a separate Turn when a Turn is active or prompts are already waiting. With an idle task and an empty queue, these shortcuts send immediately. The Send tooltip lists Enter, the queue shortcut, and the available ways to queue a prompt.

Submitted messages appear immediately with their attachments, and a new Turn shows its divider at the same time. When chat is following the latest output, the new bubble moves up from the composer as the conversation slides up to make room. Scrolling interrupts this motion, and the system’s reduced motion setting disables it. Agent Bot saves the message and attachments locally before submitting them to the Agent. When the task is linked to a Feishu group, Agent Bot also delivers the prompt copy, progress and answer to the linked group or topic. The task continues if Feishu delivery fails. An attached image stays visible while its saved copy loads. Sending starts automatic scrolling to new output. Scrolling up holds your reading position, and **Jump to latest** resumes following. Warnings and other recorded statuses appear within the Turn. When recorded, the start time appears below the user bubble on the right. The toolbar at the end of the Turn shows its end time and elapsed time when available.

On narrow screens, sending a draft closes the on-screen keyboard. If you hold Send, the message enters the queue after one second and the keyboard stays open until you lift your finger. Cancelling the gesture before the message is queued keeps the keyboard open. To queue from the composer at any width, start the draft with `/queue` or a prefix such as `/q`, followed by a space and the prompt. The command is stripped when sending. A draft can also use `/queue` with attachments alone.

Queued messages appear in numbered order above the composer until execution starts. They stay in place during submission and server confirmation. A failed submission can be retried from its queue row. Messages with attachments have a marker. The browser receives the full text with the queue, so clicking a confirmed message opens its inline editor immediately. Saving keeps its queue position and attachments. Editing a queued run of a scheduled task applies to that run only. Workspace, `agentbot task status`, and open Feishu queue cards show the task's shared Agent Bot queue. Use the close button on a confirmed queued message to cancel it and restore its content to the composer alongside the current draft. If a target Turn finishes before a steer is sent, the message can also be restored to the composer.

Click the up arrow on a queued message to send it immediately with its attachments. It steers the active turn or starts a new turn when the task is idle. Using the arrow on a scheduled occurrence sends that occurrence manually and preserves the plan's future schedule.

The clock opens the current task's Agent Bot schedules and run history. Schedule the chat draft with its text, images, files or annotations, including a draft containing only attachments. Workspace limits schedule names to 20 characters and keeps the full prompt.

One-time schedules default to 5 hours from when you click Save. Enter whole hours or choose a preset of 5, 15 or 30 minutes, 1 or 2 hours. The delay and the exact date and time are shown together. Choosing a date and time fixes the run time. **−** and **+** shift it by one hour, keeping the minutes. Editing a future schedule preserves its original time until you change it. An expired one-time schedule defaults to a new 5-hour delay when edited.

Recurring schedules support hourly, daily, weekdays, weekly, monthly, yearly, or a custom five-field Cron expression. Advanced settings include timezone, an optional end time, the maximum queue wait, and the catch-up window.

New plans are enabled on save. The list shows the next run time and a countdown. Workspace can edit, pause, resume, run or delete the same plans that appear in `agentbot schedule` and Feishu. A plan sends to the task's original conversation or topic and enters the persistent queue as a separate Turn when the task is busy.

The clock icon turns blue when the current task has an enabled plan with a next run and red for unread failures. Open the affected plan's recent runs to mark the displayed failures as viewed. Workspace saves that state across reloads.

Workspace tooltips appear on hover or keyboard focus and auto-dismiss after five seconds. Available shortcuts appear on the right using the current platform's key labels. Hold **Ctrl** on Windows or Linux or **⌘** on macOS for half a second to reveal shortcuts beside visible buttons. Release the key to dismiss them.

Every task has an independent file panel, including two tasks in the same project. Switching restores its tabs, reading positions and last sidebar visibility without closing background terminals. The sidebar starts folded for a new task or a task with no saved visibility preference. Task URLs contain only the selected task, a chat reading anchor and that task’s recoverable file-panel state. Tree expansion, loaded directory pages and scrolling stay in local browser storage; draft text stays in the current browser tab. Markdown file links open in the top-level file tab bar at the referenced line. Files outside the project use a directory scope saved with the task. Execution-summary links show the **current** Git diff.

Local file links in replies also retain a signed preview URL for Ctrl/Cmd-click, opening in a new browser tab, or copying the link. Both local and online Workspaces preserve the file path and line reference; online links use the current cloud origin and device route. Relative paths resolve from the task’s project directory, including paths with spaces or non-ASCII characters.

The file and Git trees show recently read directory pages from a bounded cache, then update in place as the active project changes. Lightweight change notifications carry no file contents; unchanged pages are revalidated without transferring the list again. Desktop connections can preload small trees or warm a few directory pages. On phones, cellular connections, slow networks and with Data Saver, Workspace skips speculative reads: it loads visible or explicitly opened directories, requests only a count for the inactive Git tree, and fetches subsequent 100-item pages as they come into view. Large directories also use 100-item pages on desktop. Loading errors remain visible and offer Retry.

Click a file to open its content, or switch to **Uncommitted** to inspect modified, staged, untracked, deleted and renamed files. Diff supports **All changes** (HEAD to worktree), **Staged** (HEAD to index), and **Unstaged** (index to worktree); a file appears once even when staged and unstaged edits cancel out. File and Diff share one tab with cached content and reading position. The visible preview updates in the background when its file changes; closing a tab releases its cached content. Run **Refresh Files** from the command palette to reload the list and current tab while restoring expanded directories. On smaller screens, switch between Tasks, Chat and Files without closing file tabs.

Project Workspace links grant read-only access to the selected directory and its descendants. Keep them private. Paths and symlinks cannot escape that directory, and Git internals are excluded. File browsing provides no editing, staging or commits. The signature alone does not grant terminal access. Rendered Markdown previews are limited to 2 MiB or 10,000 lines. Git Diffs support up to 16 MiB per version. Large Diffs load nearby rows automatically as you scroll, jump between changes or search the full comparison. The scrollbar covers the whole comparison from the start. A notice identifies clipped previews of unusually long lines. Raw downloads retain the complete file. Git failures and non-Git projects are reported separately from clean repositories.

### Interactive browser terminal

Opening a new terminal in the Workspace bottom panel or a Terminal tab connects directly using your Workspace session. The first time you open a terminal from a Feishu command card, review the permissions notice and click **Connect**. Direct access allowed by `fileViewer.directAccess.allowFrom` needs no password. Cloud access requires login and an approved device. Command and recovery links cannot bypass connection authorization. Shared passwords and the default-password countdown have been removed.

The Shell runs as the Agent Bot OS user outside the Agent sandbox. Opening the original command card creates an independent Shell without replaying or taking over its command. Only an authorized socket creates a PTY. Windows uses ConPTY/PowerShell; macOS/Linux use a Unix PTY. xterm supports input, ANSI colors, Ctrl+C, resize and reconnect. Ctrl+C copies selected text and otherwise interrupts; Ctrl+V uses native clipboard events, with Cmd+C / Cmd+V on macOS.

Refresh/network recovery restores the existing Shell and output without replaying input or historical terminal-query responses. Closing a terminal tab ends that Shell; folding the panel or switching tabs preserves it. Closing the bottom panel ends every Shell in it. Cloud logout or revocation closes the associated connections and embedded Shells.

Up to three terminals may run. Foreground visibility heartbeats prevent idle closure; background inactivity and disconnect each have an independent thirty-minute deadline. Sessions last at most eight hours and cannot survive service restart. Feishu management cards retain owner/card/action-token checks and the original conversation/topic route. Safe restart waits for active commands; never end a user's terminal merely to unblock it.

Terminal paths use /terminal/<8-character-token> on the Preview listener. Remote traffic uses HTTPS/WSS or authenticated WebRTC DataChannel; direct LAN/public requests to the host cannot execute Shells. Disable with terminal.enabled: false or disable fileViewer. See [terminal configuration](docs/technical-reference.md#interactive-browser-terminal) and [security policy](SECURITY.md).

## Configuration And Data

Agent Bot keeps user-owned files outside the repository:

| Path                       | Purpose                     |
| -------------------------- | --------------------------- |
| `~/.agent-bot/config.yaml` | Agent Bot configuration     |
| `~/.agent-bot/.env`        | Feishu credentials          |
| `~/.agent-bot/data/`       | Task data and cached inputs |
| `~/.agent-bot/logs/`       | Daily runtime logs          |

Set `AGENT_BOT_HOME` to use another user-data directory. See [config.example.yaml](config.example.yaml) for configuration examples.

Local non-image files and directories referenced in Agent replies become signed, read-only viewer links for source code, Markdown, logs, PDFs, common media files, or downward directory browsing. By default, links open only on the computer running Agent Bot. When `fileViewer.host` is `0.0.0.0` or `::`, new Workspace, preview, and terminal links use the current LAN address (wired, Wi-Fi, other physical, then VPN). After switching networks, request a fresh link without restarting Agent Bot. Previously sent links keep their original address. Set `fileViewer.publicBaseUrl` to use a fixed domain, HTTPS reverse proxy, or port mapping instead.

TraeX model-capacity queue notifications appear on the existing thinking card and Turn Preview, including the position when the upstream provides one. Each queue episode also has an in-place timeline entry, like context compaction: position updates replace the same entry, dequeue retains the wait duration when recorded timestamps are available, and stopped/disconnected Turns do not falsely claim work resumed. Context-compaction queueing is labeled separately. The header hint clears on dequeue, new model output, or Turn settlement; queue state is saved for Preview and only state/position transitions are logged. Codex and ACP Agents that do not send this optional extension keep their existing behavior. Model queueing is separate from queued user Prompts.

Context-compaction and model-queue entries are system notices, not model commentary. Thinking cards and Turn Preview display them as Markdown blockquotes; they do not use the commentary slots reserved during card pagination or snapshot trimming, but still count toward overall card size. Saved records use the same display. Preview user steering keeps ordinary Markdown with a user icon, not an automatic blockquote.

While queued, the timeline notice shows elapsed waiting time from the first recorded queue event, refreshed whenever the thinking card updates (normally every three seconds) and every second by Turn Preview's existing local clock. Position changes do not reset the timer. Dequeue saves the final wait duration so it stays fixed on later updates and history replay. These clocks do not poll the Agent or write timer events; older records without a start timestamp do not invent a duration.

After a TraeX task has ended, automatic background-notification Turns and their follow-up replies are ignored: they do not create another progress card, chat entry or final reply. This uses the protocol's notification type, not matching answer wording. New user requests and notifications within an active task keep their normal behavior. Existing saved history and the Agent's original logs are unchanged; Agent Bot does not interrupt the upstream work.

Relative file links in Feishu answers and thinking cards, such as `outputs/report.md`, resolve from the Turn’s saved project directory before conversion to signed viewer URLs. Ordinary links to images, such as `[View screenshot](.tmp/screenshot.png)`, also open signed image previews; embedded `![image](...)` Markdown keeps its existing image-delivery behavior. Windows and POSIX paths, encoded spaces, and line references are supported. Unavailable resolved files fall back to path text; web links and code remain unchanged.

`/status` cards also include **Preview** beside Refresh and Stop/Switch. It opens the active Turn, or the latest Turn when idle, and updates its target when you refresh the card. For external tasks not yet recorded by Agent Bot, opening Preview loads the selected Turn from the Agent and caches its full execution details. Read failures can be retried by refreshing the page. The button is hidden if there is no Turn, no supported history reader, or the file viewer is unavailable. Viewing another task’s status does not switch or take over that task.

All Feishu cards and final answers share one outbound image pipeline for sending, replying and updating. Local Markdown images become previewable Feishu images, with unchanged uploads reused across cards and refreshes. Missing files or upload failures fall back to readable text without blocking the card. Code examples, existing Feishu image keys and button callback data remain unchanged; individual cards do not need image-processing flags.

Progress cards include a `Preview` button that opens the saved Turn timeline in a compact, mobile-friendly browser view. Reasoning panels use the content title as their collapsed header and show the text directly on expansion. Tool blocks have a single collapse level and start collapsed with a meaningful one-line command summary, a compact duration (`58s` or `2:32`), and completion status. Expanding a block shows the full command prefixed by `$`, followed directly by its results, images, and changed files. Identical output/error logs appear once. Running Turns update live by patching changed sections in place, preserving expanded or collapsed steps, scroll positions, and unchanged image elements instead of reloading them. Token and other metadata updates do not replace the timeline. Collapsed tool steps and the file-change summary initially contain only their headers; commands, logs, images, and file lists are fetched on expansion. Reopening reuses loaded content, and live updates refresh only expanded details whose content changed. Failed loads offer Retry. Finished Turns do not open a live SSE connection. The waiting-for-progress placeholder is hidden once a response or other visible progress is available, and is never shown for finished Turns. Click a changed file in either list to open its current Git diff when available, or the ordinary file preview otherwise; tracked deletions can also be inspected. In the standalone Git diff preview, the up/down arrows in the header jump to the previous/next contiguous change block, center it when possible, and preserve horizontal scrolling. Each jump is recorded in the URL and browser history. Turn previews use the same signed viewer address and access rules as local file links. Beside Final answer, download and copy icons export the original Markdown (including formatting, code blocks, and unchanged link targets), not the rendered HTML. Download saves a UTF-8 `.md` file; Copy uses the clipboard with a fallback for HTTP/LAN previews and shows success or failure feedback. Both work on completed pages and when the final answer arrives live.

Opening `/turn <ID or index>` or Preview for an imported summary loads that Turn's execution details from its original Agent session and caches the result. Only summary pages and the selected Turn's full record are requested, never the entire full history; source tasks are not resumed or interrupted. Read failures show their reason separately from the Turn's execution status; reopen the details or refresh Preview to retry. Existing detailed snapshots remain unchanged, and unavailable historical timing or token data is not estimated.

Turn Preview highlights fenced code blocks in common languages such as JavaScript/TypeScript, Python, Shell/PowerShell, JSON/YAML, SQL, HTML/CSS, Go, Rust, Java, and C/C++. Colors follow the system light/dark theme. Specify the language after the opening fence; unknown, unspecified, or oversized blocks stay as complete plain text. Inline code and tool logs keep their existing appearance.

Turn Preview retains complete recorded execution content without repeatedly saving the whole Turn to the database. Live previews update incrementally; collapsed tools load their full details when opened. Back up the entire Profile data directory to keep execution records as well as task metadata. Existing saved history remains readable.

When the local file viewer is enabled, each path in a thinking card's trailing file-change list links to a signed Git diff preview, including tracked deletions. Added files and files without an available diff open their ordinary preview. Linked paths use Windows backslashes or forward slashes on other systems, without changing the actual filesystem path or URL; project files remain relative and external files absolute. Zero or missing addition/deletion counts are omitted from card file lists. Unavailable viewer links remain plain text.

Large recorded Turns replay in batches without blocking other requests for the entire load. A bounded, short-lived memory cache reuses summary checkpoints on reopening, and live updates resume from the page's checkpoint instead of replaying the same history again. Full logs remain available on expansion; caching does not discard saved execution content.

Workspace chat, Turn Preview and Markdown file previews render Mermaid diagrams by default. Switch between **Preview** and **Source** to inspect the diagram. In chat, **Copy** copies the Mermaid source in either view. Use a `mermaid` fenced code block with `flowchart` or `graph` syntax (`flowchart` fences are also accepted). Your mode selection survives live updates; invalid or incomplete diagrams fall back to source. Rendering runs locally in your browser, without sending diagram content to an external service. Diagrams scale down to the available width by default without enlarging small diagrams. On phones, the preview is capped at roughly half the screen height; scroll vertically for long flows. Use the zoom buttons in the diagram toolbar to adjust the scale. Click the percentage between them to restore the initial view at **100%**. Live updates preserve each diagram’s zoom level.

The compact Turn Preview header uses dot-separated values, keeps the duration label, and abbreviates token counts with K, M, and B units. It wraps to fit narrow screens. Prompt, Commentary, and result text use a regular weight and a slightly larger font than tool calls. Tool commands and outputs preserve line breaks and indentation; long lines scroll horizontally within the tool block without wrapping. Commands and results share one scroll area capped at 30 lines in height. The page reserves space for classic vertical scrollbars so expanding or collapsing tools does not shift the header or timeline horizontally. Thin, subtle scrollbars have no arrow buttons. On desktop they appear on hover or keyboard focus; on touch devices they are hidden while gesture scrolling remains available.

Tool blocks have a subtle outline. Horizontal separators appear after the Prompt, before the file-change summary, and before the answer, with no separator after the final answer. The file-change summary starts collapsed, shows the file count, and preserves your expanded state during live updates. Both file lists show project files as relative paths and files outside the project as absolute paths.

When an App Server reports only `Read` or `Grep` as the command, available action metadata supplies the file path or search query and scope in both the summary and expanded command. Complete commands remain unchanged, and missing targets are not guessed; previously saved previews are not backfilled.

Tool titles start with the same status icons as the thinking card: an hourglass while running, a check mark on success, or a cross on failure. Running blocks have an accent border. Header summaries omit shell line-continuation markers while preserving file paths and the full expanded command. Durations remain hidden at zero seconds. The expanded footer shows the execution status, start time, duration, and result character count outside the scroll area; running durations update live in both the header and footer. A zero or invalid tool timestamp means unavailable, not the Unix epoch: live events use locally observed timing, while saved records without a reliable start show unknown duration instead of a fabricated value.

Command approval cards use a short heading and show the reason first, with the command in a collapsed panel instead of repeating it as a long bold title. The summary omits recognized shell wrappers, but the expanded command retains them. Oversized commands and reasons show an explicit truncation notice; check the complete original command in Turn Preview before authorizing. The four approval actions and their permission scope are unchanged. Preview remains read-only and preserves command expansion and scroll position during live updates.

TraeX's session-wide task list is shown as a turn-local plan in thinking cards and Turn Preview. Steps created or advanced in the turn stay visible through completion; unchanged steps from earlier turns are omitted. Agent Bot does not edit the native task list or backfill previously saved plans.

TraeX plan-mode confirmations follow the task permission setting: **auto** automatically approves entering Plan mode and approving the plan, while **confirm** shows the plan with `Approve Plan` (or `Enter Plan Mode`), `Reject`, and `Cancel Request` actions. Requests and decisions remain in the card history and live Preview; automatic decisions are labeled as automatic, not as a user click. Approval continues implementation in the same task and on the same progress card when TraeX ends its planning turn. Explicit user instructions to discuss or plan only still apply. If TraeX has already entered Plan mode, Agent Bot verifies the matching tool result in either the older history-mutation format or the newer response-item format before recording automatic approval. Otherwise, failed automatic confirmation is reported with manual controls. Preview remains read-only. Cancelling a confirmation is not the same as stopping the task, and waiting turns still block safe restart. Notifications missed by an older running version are not automatically replayed.

Changed-file links in Turn Preview's file summary and tool details open the complete current file with inline Git changes when available: unchanged lines remain visible, and the colors match Workspace. Added lines are green, edited lines are blue, and removed lines appear in red at their original positions. The preview shows old and new line numbers with links to lines in the current file. The diff is read only when opening the file and compares the current worktree (including staged changes) with `HEAD`, not the historical Turn. Existing text files also support decoded GBK/UTF-16 versions and encoding changes. Tracked deletions remain viewable; View File opens the ordinary preview. Refreshing rereads the diff. On first open without a line anchor, the earliest changed line is centered in the viewport; explicit line links and browser-restored reading positions on reload or Back/Forward take precedence. New files, including staged additions and files before the first commit, open the file itself rather than an all-added Diff. Clean files, non-Git directories, binary files, unavailable Git, oversized diffs/files and files changing during the read fall back to the ordinary viewer when the file exists. Returning to Turn Preview or reloading the same history entry preserves file-list, tool and reasoning expansion states; only expanded details load again, and cached-page returns resume live updates. Other file links, raw/download responses and ordinary live previews are unchanged.

Local images in Turn Preview Prompts, Commentary, and results load through signed file URLs, including live updates. Relative image paths resolve from the task's project directory.

Attached images from initial and appended user messages are saved with the Turn snapshot and displayed through signed file URLs, including SSE updates and reopening after a restart. Missing cached files show an unavailable placeholder. Older snapshots that never recorded attachment paths cannot restore those images automatically.

The Turn Preview header shows **Processing** during both normal processing and tool execution; tool details and other status labels are unchanged.

The header hides compaction statistics and shows **Context** in tokens immediately before **Model calls** (before the tool count when model calls are unavailable) using the Agent's latest reported context size for that Turn, not cumulative token consumption or the model's capacity. It updates in place, including decreases after compaction when reported; hover for the exact count. Historical Turns show their saved value. Missing or invalid values stay hidden, without estimating from other token counts or fetching history.

Turn Preview shows the Provider before the model recorded for each Turn, without a visible Provider prefix. Changing settings affects subsequent Turns, not the running Turn or earlier Turns. Older snapshots without a recorded Provider leave it hidden rather than using the task's current settings.

The header also shows **Model calls** for the Turn, counting effective token-usage updates: the first positive usage report counts once, and subsequent cumulative increases count once each. Total tokens including cache take precedence, with non-cached usage as a fallback. Duplicate, regressing, invalid, and context-only updates do not add calls. Counts update in place and persist across restarts; Feishu thinking cards are unchanged. Saved Preview events can reconstruct the count during normal replay, but incomplete old snapshots or Agents without usage reports leave it hidden; no additional Agent history or rollout scan is performed.

When reported by the Agent, Turn Preview shows this Turn's total tokens (input plus output, including cached input) alongside the existing non-cached count. The separate cache-hit token count is hidden; underlying token accounting is unchanged. Values update live, use compact units, and show exact counts on hover. Duplicate usage notifications are not counted twice. Missing breakdowns and older snapshots are not estimated or backfilled from task history; Feishu card token counts keep their existing calculation.

Markdown previews keep table cells at their content width. Wide tables scroll horizontally within the preview instead of squeezing columns on narrow screens, and live updates preserve each table's horizontal scroll position.

Local links in rendered Markdown open signed viewer pages for the referenced files or directories. Relative paths resolve from the Markdown file's directory; absolute paths, `file://` URLs, and line references are supported, and local images load through the same read-only service. Web links and the original code view are unchanged. Sharing a Markdown viewer link also gives its readers access to the local paths referenced in that document, so only share trusted documents.

HTML files (`.html` and `.htm`) open in preview mode with a code toggle, line anchors, and live updates. A standalone file preview can load local images, stylesheets, fonts, scripts and media referenced within the HTML file’s directory and its subdirectories. The isolated frame blocks network requests, form submissions and access to the outer viewer. The preview renders the full document. The code view shows the first 2 MiB.

CSV files (`.csv`, case-insensitive) open as read-only tables with row numbers, column letters, sticky labels, and horizontal/vertical scrolling. The first row remains data, not an inferred header. Standard comma-separated fields support quoted commas, escaped quotes, embedded newlines, empty cells, and UTF-8/UTF-16 BOM or GB18030 text decoding; numeric strings and formulas remain plain text. Preview reads at most the first 2 MiB and displays up to 500 records, 50 columns, and 4,000 characters per cell, with explicit truncation or malformed-quote notices. Incomplete records at the byte boundary are omitted. The code view displays up to 2,000 physical lines; raw/download links preserve the entire original file. Live updates retain the selected view and table scroll position.

Provider, model, reasoning effort, and permission choices apply only to the current task; they never create or update Agent defaults in `config.yaml`. Use the Agent defaults page in `/settings` or explicitly edit `agents.<name>.defaults` to choose defaults for unrelated new tasks. Same-Agent `/new` and `/newgroup` still inherit the source task's settings, and `/fork` and `/forkgroup` preserve source-task settings and history.

For App Server tasks, permission changes apply both approval and sandbox policies on the next Turn: `auto` uses no sandbox and no approval prompts; `confirm` uses the workspace-write sandbox and on-request approval. Choose the mode in `/permissions`, or use `agentbot task permissions auto|confirm`. Switching requires no Agent restart, fork, or new task and does not change already-running tool processes or steering requests. Workspace writable roots, network access, and temporary-directory exclusions retain the Agent's configured values.

The execution settings card ends with a one-sentence Markdown blockquote for the selected tab's scope and timing. Agent selection changes only the default for new tasks in that conversation, without migrating the current task. Model, reasoning, and permission changes apply from the next turn. Agent and Provider options show their identifiers without duplicate display names, while retaining current/default indicators. `/provider` opens this card even when only one Provider is available, keeping the Model, Thinking, and Permission tabs accessible.

Provider changes requested during an Agent Bot turn are saved as pending without interrupting it. The settings card immediately shows the target Provider and the model that will be used; the Model tab lists that Provider’s models, and later selections replace the pending choice. Thinking and permission changes made while a Provider switch is pending are staged with it. The switch is applied after the current turn ends, before a queued, retried, or new turn starts; idle tasks switch immediately. Pending settings survive restarts and do not overwrite active settings until applied; applying them never changes Agent defaults. If a deferred switch fails, Agent Bot restores the previous Provider and model. After verified rollback, the card returns to the original settings with an error notice, clears the pending choice, and queued/new turns continue using the original settings. Only failed or unverified rollback pauses further turns and keeps queued prompts for manual recovery. For a custom Provider, Agent Bot uses its OpenAI-compatible `/models` endpoint when available and shows only that Provider's models. A switch keeps the previous model when the target supports it, otherwise selects the target's default model or its first returned model. Providers without a model-list endpoint remain usable: Agent Bot keeps the current or configured model as the single fallback candidate and lets Codex apply it. Agent Bot verifies the task ID, Provider, and model before saving or reporting success. Tasks with history always preserve their remote thread ID and all history, including failed and interrupted Turns. Before the first message, a verified empty task without inherited history or a Goal may switch through a new remote thread, keeping the same local task, conversation, directory, and title. The old thread remains attached until the new Provider/model and persistence succeed; failure keeps the original task. No synthetic Prompt or history rewrite is used. If a switch fails, the previous settings are retained and remote recovery is attempted. If recovery also fails, further turns are blocked until a Provider switch succeeds.

For TraeX's built-in `trae` Provider, Agent Bot uses the complete native `model/list` catalog, including model names and reasoning options, without requiring a custom Provider `base_url`. Other custom Providers keep their own model discovery and fallback behavior.

If Provider model discovery fails, settings cards retain the fallback model but show the failure and warn that service availability is unconfirmed. A successful settings change verifies configuration, not a live inference request. App Server runtime errors and native retry notices show the message and any `additionalDetails` in the existing progress card and Preview, including upstream error codes and retry delays when supplied. Error text is displayed literally, duplicate details are omitted, and long reasons remain available in Preview and activity history. Missing details are not guessed. Native retries do not create another card or end the turn; the final turn notification still determines success, failure, or cancellation. If the final failure repeats the preceding runtime warning, cards and Preview display it only once; the original execution record is retained.

For Codex's specific `unsupported_persisted_item_context` continuation failure, Agent Bot attempts one empty-input continuation in the same task, preserving history and completed tool results without resending your Prompt or images. This creates a new Turn and progress card, not a new task or Fork. If recovery fails, the error remains visible and you can send a message to continue. See the [technical reference](docs/technical-reference.md#responses-continuation-recovery) for recovery limits.

Some Responses-compatible Providers omit assistant message phases. Their text stays in the progress timeline instead of being concatenated into a premature final answer. On successful completion, only the last unphased message not followed by a tool start becomes the final answer; explicit `commentary` and `final_answer` phases take precedence. Cards and Preview share this classification. Previously saved snapshots are not automatically rewritten.

`feishu.groupNameFormat` defines separate name templates for new Project and Projectless groups, with variables for the operating system, Agent, project, task name, and date. See the [technical reference](docs/technical-reference.md#configuration-model) for the complete format.

For Codex threads backed by `openai`, `/provider` keeps the original thread ID. Selecting a third-party Responses provider sends the conversation (including tool results and images) to that provider through a per-session route on `127.0.0.1`. Agent Bot uses only the target credentials and filters incompatible private reasoning state from the request. Returning to OpenAI removes the third-party route. Providers requiring their own login flow and legacy native third-party threads are not converted automatically. TraeX and ACP are unchanged.

Agent Bot uses a stable anonymous ID for each task, thread and Provider endpoint so TraeX Bridge can reuse the conversation across tool calls and reconnects. The upstream service reports actual cache hits.

Unless a third-party Provider declares `capabilities.remote_compaction = "v2"`, Agent Bot asks the selected model to summarize the context and encrypts that summary for Codex to store. Back up `~/.agent-bot/data/codex-compaction.key` with the sessions and continue them through Agent Bot. Other clients cannot directly read these summaries.

OpenAI normally connects directly. When a thread contains a local summary, or Codex mislabeled subagent text as encrypted and the sender's tool record confirms the exact text, Agent Bot adapts the outgoing request on a separate loopback route. It forwards only to the default OpenAI endpoint for the account. Switching a thread with a local summary to a custom OpenAI endpoint is unsupported.

If App Server ignores the requested Provider/model, Agent Bot reports the requested and actual settings and verifies restoration on the same thread. It never forks to bypass an upstream limitation. Provider switching releases and resumes only the selected task, preserving existing history while other tasks keep running; only verified empty tasks may receive a new remote thread ID. It does not restart the shared App Server. If the selected task cannot unload, Agent Bot reports the failure and attempts to restore its previous settings. Settings pages can load saved task metadata without first resuming a broken old Provider; ordinary resume/reconnect verifies thread identity and known Provider before allowing a new Turn. Permanent authentication failures are not automatically retried by Agent Bot.

Agent processes inherit ordinary parent-process variables and their explicit `agents.<name>.env` settings. Before starting an Agent, Agent Bot removes inherited `FEISHU_*` credentials and internal `AGENT_BOT_*` state, then provides only namespaced, non-secret Profile and Lark identity context. `FEISHU_APP_SECRET` is never forwarded to an Agent process.

At startup, Agent Bot also reads each Codex Agent's `CODEX_HOME/.env` (default: `~/.codex/.env`) for Provider model discovery and the Codex process. You do not need to duplicate those keys in Agent Bot's `.env`. Existing environment values and explicit Agent settings take precedence. Safely restart Agent Bot after editing the file.

By default, `feishu.respondToOwnerOnly: true` accepts only messages and card actions from the bot owner identified by `feishu.userOpenId`; other users are ignored before any processing reaction is added. Set it to `false` to allow collaborators. When enabled without an owner Open ID, all Feishu user input is ignored until the owner is configured.

Agent Bot responds to ordinary owner messages in groups containing the bot. Set `feishu.respondToAllGroupMessages` to `false` to additionally require the owner to @ the bot in groups; private chats are unchanged. Initialization requests the manually published all-group-message permission only when this option is enabled. After changing it from `false` to `true`, rerun `agentbot init --feishu` and complete the final permission step.

Thinking cards, execution details and activity-history cards use only the grouped layout: auxiliary Commentary and user steering remain visible, while each execution group shows only its latest native reasoning and expands to reveal complete tool commands and results. Common PowerShell, zsh, bash, and sh launcher prefixes are omitted from the displayed commands. A failed tool remains marked inside its own tool panel but does not turn the complete execution group red or give the group a failure icon. Execution groups start collapsed and keep stable component identities so a group manually opened in Feishu stays open across card updates. When an Agent reports context compaction, the card shows the live compaction state as a system activity without a fixed Agent name, including elapsed time, before/after context token counts, executed Turn count, and rollout disk usage when available. On long turns, pagination measures the fully rendered card content instead of using fixed message or tool counts. The retired layout option is ignored in existing configuration; saved history and web Preview are unchanged.

For a fork that references its source history, the Workspace task header, `/status`, and compaction notices count the inherited rollout bytes up to the fork point plus the current branch's rollout. Later writes to the source do not count. The compaction notice records the size at the time of compaction. Agent Bot uses the persisted fork metadata without loading full history. Older rollouts without a reference use their file size.

Whitespace-only Commentary does not use a pinned message slot. Adjacent omission markers generated by the card are shown once, without removing literal message text or changing saved history.

Turn Preview shows saved reasoning with a body in a collapsed panel. A leading Markdown heading or standalone bold title appears directly in the header; expanding shows the remaining summary and content without extra Summary/Content labels or a repeated title. Title-only items remain visible as non-interactive rows without a disclosure arrow or detail request; live updates add a disclosure if a body arrives later. Items without an explicit title keep the Reasoning fallback and all original text. Collapsed panels load their full Markdown on expansion and retain expansion during live updates. Reasoning content and authoritative completed items are stored separately from card activities; this does not change thinking-card titles, grouping, or final replies. Existing saved summaries remain viewable, but previously unrecorded content is not backfilled from Agent history.

Quoted cards and cards inside merged forwards include their available original text and images in the Agent's context. Images and files in forwarded chat records are downloaded as reference attachments, including when you quote the chat record with your own instruction.

When you quote a message, your current message body is the main Prompt; the quoted content remains reference material regardless of its type. Ordinary Feishu messages, including plain text and links, briefly wait up to 1.5 seconds after acknowledgement for an explicitly linked follow-up from the same sender in the same conversation. A matching follow-up combines them into one request and supplies the card Prompt. Commands do not wait. Quotes of older or already-submitted messages use normal quoting/steering without replacing completed history.

File-change summaries display paths as plain text, preserving Windows separators and literal underscores (including `\__init__.py`) instead of interpreting them as Markdown formatting.

`/archive` and `/dismiss` also work for a newly created task before its first conversation. Empty tasks are released without generating a dummy message; tasks with history keep the normal archive path. Group dismissal still requires confirmation.

## Troubleshooting

After a crash, Agent Bot checks recent attempts without replaying submitted work. Writer conflicts stop checks immediately; other unconfirmed checks stop after one minute and leave execution unverified. Already-confirmed live turns remain monitored, including during temporary connection outages. No external process is closed automatically.

Startup recovery checks attempts active within the preceding twenty minutes and reports the outcome in the original conversation/topic. Live Turns are reattached; already-completed Turns are reconciled, not rerun. Ordinary Codex/TraeX Turns verified interrupted without a persisted user Stop are automatically continued in the same task/thread, including interruptions already shown as stopped. Stop intent is saved before the interrupt request and survives restart or a lost interrupt response; a stopped card alone is not treated as user intent. Continuation preserves history and asks the Agent to verify completed work instead of replaying the original Prompt/images. Each source Turn has a durable one-shot continuation record. Another restart can recover a pending continuation only while submission is proven not to have occurred. Stop, Reset, newer instructions/queued work, changed settings, another remote Turn, or an ambiguous result block continuation. Scheduled runs and ACP retain their conservative rules. Cards and Preview show the reason; execution details label `recovery_continuation` separately. Duplicate events neither extend the recovery window nor cause another submission; notification failures never restart work.

- **The bot does not respond:** run `agentbot server status` and check today's `~/.agent-bot/logs/agent-bot.YYYY-MM-DD.log`
- **The Worker restarted after a Node crash:** check `~/.agent-bot/data/last-crash.json`, that day's `~/.agent-bot/logs/worker.stderr.YYYY-MM-DD.log`, and `~/.agent-bot/data/crash-reports/`
- **Windows crash with no Node report:** enable [worker-only native crash capture](docs/technical-reference.md#windows-worker-crashes) for the affected profile. Keep dumps and stack traces private.
- **Feishu permissions are incomplete:** rerun `agentbot init --feishu` and follow the displayed authorization steps
- **An Agent cannot start:** run `codex login status` or `traex login status` as the same operating-system user that runs Agent Bot, then rerun `agentbot init` to check its version
- **You only need local testing:** run `agentbot init`, then `agentbot console`
- **A safe restart keeps waiting:** inspect active tasks with `agentbot task list --status running`

## More Documentation

- [Technical Reference](docs/technical-reference.md): configuration, permissions, routing, persistence, recovery, and runtime behavior
- [Example Configuration](config.example.yaml)
- [Changelog](CHANGELOG.md)
- [Agent Development Guide](https://github.com/keyou/agent-bot/blob/master/AGENTS.md)

Public servers: npm run build:public produces an offline Linux image bundle and configurable deployment scripts. Updates recreate only services whose image or configuration inputs changed; unchanged Caddy/TURN containers keep running. Application image updates affect Cloud and Admin. Reconnects use randomized backoff, Retry-After and server admission limits configured under recovery. Set `origin` and `additionalOrigins` to serve a public IP and multiple HTTPS domains on the same port. Caddy obtains and renews their certificates. New devices pin the Cloud identity and retry known addresses on connection loss. This device protocol requires updating the host and server together and enrolling old devices again. Administration uses an SSH tunnel to a permission-protected Unix socket, with HTTPS and MFA; no administrator TCP port is published. The client tunnel defaults to loopback; configure admin.origin and admin.tunnelBindAddress together for access through the client computer's LAN address. Docker Engine 26+ is supported. See [public deployment](docs/public-deployment.md).

For timestamped release directories, `up --retain-releases` enables automatic cleanup after health checks. It keeps the current release and two rollback versions, then waits one more successful release before deleting older bundles. Database backups are separate. See [release retention](docs/public-deployment.md#延迟清理旧版本).

Administrators can reopen an invitation in the invitation list to view its code and copy the share link after refresh or restart. Legacy invitations keep their original links and receive a persistent displayable link sharing the same expiry and registration quota.
