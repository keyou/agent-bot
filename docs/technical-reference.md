# Agent Bot Technical Reference

English | [简体中文](technical-reference.zh.md)

This document covers deployment, configuration, runtime behavior, persistence, and integration details. For installation and everyday commands, start with the [README](../README.md).

## Runtime Architecture

**Architecture rule: AgentBot's core capabilities must work independently of Feishu. Feishu is one optional interaction channel.** The application owns state and lifecycle decisions. Local Workspace starts and updates without a login or bot. On ordinary startup, a signed-out Profile waits for Feishu only if a bot is configured. For remote access, updates and rollbacks require either the original online Workspace device or the configured bot, not both. Owner open ID and successful notification delivery are not prerequisites. Channel-specific authorization and delivery guarantees stay with that channel. Test core flows with Feishu disabled and with failed notifications.

**Authorize access at the Workspace device boundary.** Direct connections require an allowed physical client address. Online connections require an authorized account, device and Profile. All valid sessions on the same device share its settings, updates and progress streams, without another account, loopback or transport check per feature. Keep session expiry, origin, CSRF, input and configuration revision checks.

The application layer owns Profile identity, durable approvals and turn-state persistence independently of the Feishu presentation adapter. web/ and src/rendering/ own browser views; src/protocol/ defines raw documents and transport contracts; src/cloud/ owns account/session/device authorization; src/connection/ connects an outbound local device to relay/WebRTC. Rsbuild emits dist/web for either deployment. See [deployment architecture](workspace-deployment.md).

Agent Bot is a Node.js 22+ ESM TypeScript application built around these components:

- The supervisor owns the long-running service and restarts the worker.
- The worker starts the configured Agent runtimes, Feishu transport, Console transport, local control server, and SQLite store.
- Feishu events and Console input are normalized into the same task controller.
- Presentation components maintain one progress card per turn and send the final Markdown response separately.
- App Server agents use the App Server protocol over stdio; other configured agents use ACP.

Relevant source areas:

| Area                | Responsibility                                                            |
| ------------------- | ------------------------------------------------------------------------- |
| `src/config/`       | YAML loading, environment expansion, validation, and path resolution      |
| `src/cli/`          | Initialization, app registration, app auditing, and service/task commands |
| `src/feishu/`       | Feishu WebSocket events, API calls, cards, images, and context keys       |
| `src/runtime/`      | Shared runtime abstraction                                                |
| `src/codex/`        | App Server protocol integration for Codex, TraeX, and compatible Agents   |
| `src/acp/`          | ACP process and JSON-RPC integration                                      |
| `src/proxy/`        | Tasks, turns, steering, queues, forks, and command execution              |
| `src/presentation/` | Turn-state reduction and outbound routing                                 |
| `src/state/`        | SQLite schema, migrations, routing, and delivery state                    |
| `src/supervision/`  | Safe restart and restart notifications                                    |

## User Data And Path Resolution

The default user-data root is `~/.agent-bot`. `AGENT_BOT_HOME` replaces that root.

The CLI also supports explicit directory-based profiles. Without `--profile`, commands use the main profile and the normal environment-based path rules. `--profile <directory>` pins both `AGENT_BOT_HOME` and `AGENT_BOT_CONFIG` for the command and every spawned supervisor or worker, with the configuration fixed at `<directory>/config.yaml`. It also clears inherited Feishu credential variables before loading the selected profile's `.env`, which prevents a secondary service launched from inside the primary Agent Bot process tree from accidentally reusing the primary bot. It cannot be combined with `--config`. Alternative profiles must be selected explicitly on every command; Agent Bot does not maintain a named-profile registry.

The CLI reads the system locale through Node.js internationalization support. Locales beginning with `zh` use Chinese interface text; English and every unsupported locale use English. This applies to help, status, progress, prompts, and CLI-owned errors. JSON field names and enum values are not localized. System-generated restart reasons remain Chinese because they are rendered in Chinese Lark status cards; an explicit `--reason` is preserved verbatim. `agentbot server status` reports the running worker's Lark App ID as `feishuAppId` in JSON; when the server is stopped or predates that health field, the CLI falls back to the selected profile's configured App ID. Its `agents` array reports each configured Agent process's PID and protocol-reported version; both are `null` until that Agent starts.

| Default path                         | Contents                           |
| ------------------------------------ | ---------------------------------- |
| `~/.agent-bot/config.yaml`           | Main YAML configuration            |
| `~/.agent-bot/.env`                  | Feishu credentials                 |
| `~/.agent-bot/data/agent-bot.sqlite` | Persistent task and delivery state |
| `~/.agent-bot/data/inbound-images/`  | Cached incoming images             |
| `~/.agent-bot/logs/agent-bot.YYYY-MM-DD.log` | Daily structured runtime logs      |

Configuration path precedence:

1. CLI `--profile <directory>` selects `<directory>/config.yaml`
2. CLI `--config <path>`
3. `AGENT_BOT_CONFIG`
4. `<AGENT_BOT_HOME>/config.yaml`, defaulting to `~/.agent-bot/config.yaml`

The default `.env` is always loaded from the Agent Bot home. YAML values in the form `${NAME}` are expanded from the process environment after `.env` loading.

When the Worker constructs its runtimes at startup, each recognized Codex App Server Agent also reads `.env` from its own Codex home. The home is selected from `agents.<name>.env.CODEX_HOME`, then the Worker environment's `CODEX_HOME`, then `~/.codex`. Home-relative paths are expanded and relative paths resolve against the Profile directory, matching the child working directory. The resolved home is passed to the Codex process; a `CODEX_HOME` assignment inside that `.env` cannot redirect it.

Codex environment values have the lowest priority: explicit Agent `env` values win over the Worker environment (including the Profile `.env`), which wins over Codex `.env`. Empty explicit values remain explicit. The existing main/explicit-Profile environment precedence is unchanged. The same resolved values are available to Agent Bot's Provider `/models` authentication and the Codex child. This does not mutate `process.env`, affect YAML expansion, or load Codex credentials into other Agents. Reserved Agent Bot and Feishu variables are still filtered before spawning the child. Missing files are ignored; unreadable files produce a warning containing only the path and error code. Values are loaded once per Worker startup; safely restart after changes.

Relative `storage.sqlitePath` and `logging.path` values resolve against the directory containing the loaded configuration file. `defaults.cwd` resolves against the process startup directory.

## Initialization

Early in initialization, `agentbot init` checks the supported Codex and TraeX CLIs in parallel and reports each installed version. Codex is compared with the latest stable `@openai/codex` package, while TraeX is compared with its Alpha channel. Missing or outdated Agents are gathered into one numbered list containing their exact install or upgrade commands. An interactive user can enter comma- or space-separated action numbers, `all`, or an empty answer to skip maintenance. Selected commands run sequentially with inherited stdio; skipped and failed actions are recorded and initialization continues. In a non-interactive terminal, commands are printed for manual use. With `--json`, progress and prompts use stderr and the final `agents` array records detection and assistance results. Codex upgrades first use `codex update` and fall back to the current npm package command when an older updater fails.

Local setup leaves group handling unchanged. Explicit Lark setup (`agentbot init --feishu`) asks about group messages on a fresh Profile or when creating a bot. Selecting all group messages writes `feishu.respondToAllGroupMessages: true` and makes `im:message.group_msg` part of the configuration audit. Selecting explicit @ mentions writes `false` and excludes that permission from authorization links, polling, and missing-feature warnings. Non-interactive bot creation selects mention-only mode. Later initialization runs preserve the configured value without prompting.

After version and maintenance checks, a first fresh interactive `init` and every explicit `--reset` build the Profile's Agent configuration from the supported Agents that were actually detected with an installed version. Missing Codex or TraeX entries are not selectable. When multiple Agents are available, the user may select one or more by number or standard name; `all` or an empty answer selects all. Unselected Agent definitions are removed from the new configuration through a comment-preserving atomic YAML update. One selected Agent becomes the default automatically. When multiple Agents are selected, a second prompt chooses `defaults.agent` by number or standard name. Later upgrades and refreshes preserve both the configured Agent list and default without showing either selector, including custom Agents already present in the Profile. Non-interactive bot creation configures every detected installed Agent and keeps the template default when selected, otherwise the first detected Agent. An existing Profile without a valid configured default fails with an instruction to set `defaults.agent` in `config.yaml`. JSON output reports the final names in `configuredAgents`, adds `configured` to each supported-Agent inspection, and returns `defaultAgent.name` plus `defaultAgent.status` (`selected` or `existing`).

`agentbot init` copies the packaged `config.example.yaml` and `.env.example` when their target files do not exist, creates the data and log directories, and restricts `.env` permissions where the platform supports POSIX modes.

When `config.yaml` already exists, `init` treats the packaged `config.example.yaml` as the configuration upgrade template. It parses both files as YAML and recursively adds missing mapping entries while preserving existing scalar values, sequences, comments, and custom entries. An existing `agents` mapping is treated as user-owned: template Agents that the user omitted are not re-added, while missing fields are filled for same-named Agents. A missing `defaults.agent` is not inferred because doing so could silently change the selected Agent. Invalid YAML is reported without replacing the existing file. Changed configuration is written through an atomic replacement, and a second run is idempotent. Use `--reset` when a complete replacement from the current template is intended.

When `.env` already exists, `init` appends active assignments missing from the packaged `.env.example`. Existing values, comments, ordering, and line endings are preserved, and commented optional examples are not enabled. The update uses the same atomic replacement behavior and is idempotent.

Only `--feishu` and `--reconfigure-feishu` run the following Lark setup steps. Credential behavior:

- Environment values take precedence over values in `~/.agent-bot/.env`.
- Both `FEISHU_APP_ID` and `FEISHU_APP_SECRET` are required.
- One-click registration also stores the authorizing user's `open_id` as `FEISHU_USER_OPEN_ID`.
- When existing app credentials have no user Open ID, the first private-chat message with a valid `ou_` sender persists that sender atomically to the Profile `.env`; group messages and later users never replace it.
- Complete credentials are preserved unless `--reconfigure-feishu` is used.
- Missing or incomplete credentials cause a new app registration.
- Newly registered credentials are fsynced, atomically replaced in `.env`, and read back before configuration begins.

Initialization holds `~/.agent-bot/init.lock` so concurrent commands cannot create multiple apps, including commands that use different config paths. A lock left by a dead process is recovered on the next run, and credential temporary files left by an interrupted write are removed.

When complete credentials are absent, initialization uses Feishu one-click registration and prints its verification URL. In-progress registration codes are not resumed: if the process exits before the complete credential pair is persisted, the next run starts a new app registration. After credentials are persisted, initialization audits the currently published app version and can safely resume that audit after interruption.

Missing app configuration is handled in three stages:

1. Core configuration is requested and polled until basic messaging becomes available.
2. Remaining optional configuration is requested. The CLI prints the authorization URL, then immediately polls for up to five minutes. An interactive terminal offers only `Y` to skip optional authorization and continue; otherwise the user completes authorization in the browser while polling continues.
3. Only in all-group-message mode, the manually configured and published `im:message.group_msg` scope is requested last. Entering `Y` skips this step, and a timeout returns a partial result instead of failing initialization. Mention-only mode excludes the permission entirely.

Configuration supported by the one-click launcher is encoded in its `addons` manifest. When all-group-message mode is selected, the manual `im:message.group_msg` scope is excluded from that manifest because Feishu does not add it through one-click configuration. Instead, the CLI prints this app-specific, pre-filtered Developer Console URL during the final stage:

```text
https://open.feishu.cn/app/<appId>/auth?q=im%3Amessage.group_msg&op_from=openapi&token_type=tenant
```

The user must add the permission, publish the app version, and complete tenant approval when required. The final stage waits for up to five minutes for the permission to appear in the published version. Entering `Y`, reaching the timeout, or leaving the version unpublished returns a partial configuration result and warns that ordinary group messages which do not mention the bot are unavailable.

Optional polling failures and timeouts return a partial configuration result instead of failing initialization. When stdin is not an interactive terminal, no skip input is available and polling continues until configuration becomes active or times out. Verification URLs and prompts use stderr, so `--json` keeps its final stdout machine-readable.

The generated authorization links do not contain the app secret.

`agentbot --profile <directory> init --reset` fully resets an explicitly selected Profile. The Profile server must be stopped first. The command moves the active `config.yaml`, `.env`, `data/`, and `logs/` into a unique timestamped directory under `<profile>/.reset-backups/`, creates clean replacements from the packaged templates, and proceeds through normal initialization. Existing reset backups and unrelated files are retained. Because backups can contain old app secrets and conversation data, protect the Profile directory accordingly. The remote Feishu app is not deleted. `--reset` defaults to a local Workspace (add `--feishu` for Lark), while `--reset` and `--reconfigure-feishu` cannot be combined.

The CLI releases the initialization lock and waits up to 90 seconds for the local service. An existing service gets a safe restart instead of a second Supervisor. Only signed-in Profiles may start while the bot connects in the background. Without bot credentials, setup starts the service even when signed out. `--skip-feishu` remains a legacy alias for the default. Explicit `--feishu` and `--reconfigure-feishu` additionally require the new Worker to connect to the requested bot. Connection failure fails the command; only signed-in Profiles may keep Workspace running.

Only explicit Lark setup attempts a private welcome card to `feishu.userOpenId` after connection. `<profile>/data/initialization.json` records the initialized package version and the CLI reports delivery in `welcome` in JSON mode. Notification delivery does not determine readiness.

`agentbot server autostart enable|status|disable` manages a Profile-specific operating-system registration. Windows first creates an `ONLOGON` Task Scheduler entry and falls back to a hidden per-user Startup-folder script when task creation is denied, macOS writes a `RunAtLoad` LaunchAgent, and Linux enables a systemd user unit. The registered command starts the Supervisor directly through `<profile>/autostart/supervisor-bootstrap.mjs`; the bootstrap stores only the Node executable, installed Supervisor path, Profile path, config path, and safe executable search path, clears inherited Feishu credential variables, and then lets the selected Profile load its own `.env`. LaunchAgent `KeepAlive` and systemd `Restart` are disabled because the Supervisor already owns Worker recovery and `server stop` must remain stopped until the next login or boot. Linux `--linger` runs `loginctl enable-linger` so the user unit can start before login; disabling Agent Bot autostart deliberately leaves this user-wide setting unchanged. Disabling autostart never stops the currently running Server. Status reports both OS registration/loading state and live Agent Bot readiness. Unsupported operating systems can inspect status but cannot enable registration.

macOS LaunchAgents explicitly use `ProcessType=Standard`, not `Background`, so the generated registration does not classify user-requested Agent/build work as background work. Re-running `server autostart enable` with the upgraded CLI rewrites the same Profile's plist and bootstrap, without unloading the current job or interrupting tasks. Existing launchd jobs retain their loaded policy until reloaded; arrange a reload only after tasks finish, or log out and back in. An ordinary Agent Bot restart is not a launchd reload and must not be reported as having changed the scheduling class of an existing process tree.

## Feishu App Requirements

Core configuration required for basic messaging:

- Bot capability
- Persistent-connection event delivery
- `im.message.receive_v1`
- `im:message.group_msg` for all user messages in groups containing the bot, only when all-group-message mode is selected
- Tenant permission for private messages
- `im:message:send_as_bot` or a broader equivalent
- `application:application:self_manage` so initialization can inspect the published version

Optional configuration:

| Configuration                         | Enabled behavior             |
| ------------------------------------- | ---------------------------- |
| `im:chat:create`                      | `/newgroup` and `/forkgroup` |
| `im:chat:read`                        | Reading group metadata       |
| `im:chat:update`                      | Syncing Workspace task titles to Agent Bot-created groups |
| `im.chat.updated_v1`                  | Group-title synchronization  |
| `im:message.reactions:write_only`     | Processing-status reactions  |
| Message-read and resource permissions | Incoming and outgoing images |
| Image and chat permissions            | Generated group avatars      |
| `card.action.trigger`                 | Interactive card actions     |

Optional authorization failures are returned in the final initialization result with the affected feature names. Rerunning `agentbot init --feishu` repeats the audit.

## Configuration Model

The complete example is [config.example.yaml](../config.example.yaml). The main sections are:

```yaml
feishu:
  appId: "${FEISHU_APP_ID}"
  appSecret: "${FEISHU_APP_SECRET}"
  userOpenId: "${FEISHU_USER_OPEN_ID}"
  respondToOwnerOnly: true
  respondToAllGroupMessages: true
  groupNameFormat:
    project: "[{agent}] [{project}] {taskname}"
    projectless: "[{agent}] {taskname}"
    dateFormat: "MM-dd"

console:
  enabled: true

fileViewer:
  enabled: true
  host: "127.0.0.1"
  port: 0
  # publicBaseUrl: "https://agentbot.example.com/files"

agents:
  codex:
    kind: "app-server"
    title: "Codex"
    command: "codex"
    args: ["app-server", "--enable", "goals", "--listen", "stdio://"]
    env: {}
    defaults:
      permissionMode: "auto"

  traex:
    kind: "app-server"
    title: "TraeX"
    command: "traex"
    args: ["app-server", "--listen", "stdio://"]
    env: {}
    defaults:
      permissionMode: "auto"

defaults:
  agent: "codex"
  cwd: "."

storage:
  sqlitePath: "./data/agent-bot.sqlite"

logging:
  level: "info"
  path: "./logs/agent-bot.log"
```

New viewer links use a `/preview/<short-token>?path=<absolute-path>` shape. Windows paths use readable forward slashes, such as `D:/project/file.md`; only spaces and URL delimiter characters are percent-encoded. The short token is a truncated HMAC bound to the normalized absolute path, so changing either the token or path fails validation without requiring a link registry. The per-Profile signing secret keeps links valid after restart; legacy `/view/<encoded-path>?sig=...` links remain accepted. Viewer pages show the absolute local path in a compact sticky header. Common source, configuration, markup, shell, and data formats receive server-side syntax highlighting; large files fall back to plain text. Line anchors dynamically account for the sticky header height, append the selected line number to the header path, and keep that line visibly highlighted. File pages subscribe to a signed Server-Sent Events stream; content and metadata update in place while preserving the reader's vertical position, bottom-follow state, horizontal code scroll, and selected-line highlight.

`fileViewer` turns local non-image files and directories in final replies into signed, read-only HTTP links. The default `host: "127.0.0.1"` accepts connections only from the Agent Bot machine. With `0.0.0.0` or `::`, the server listens on every interface and automatically chooses a non-internal IPv4 link address in wired, Wi-Fi, other physical, then VPN order. Docker, Hyper-V, VMware, VirtualBox, WSL, loopback, and link-local interfaces are excluded; if no candidate remains, links fall back to loopback. `publicBaseUrl` has the highest priority and overrides automatic selection for domains, HTTPS reverse proxies, NAT, or port mappings. With `port: 0`, the first startup selects a free port and stores it in `<data>/file-viewer/port`; later restarts reuse it, while separate Profiles avoid a shared fixed port. The signing key is stored beside it as `secret`. File URLs can read only their signed absolute path. Directory URLs list direct children and allow downward navigation without exposing a parent-directory action. Text identity is detected from a content sample, and text pages preview the first 2 MiB with line anchors; images, PDFs, audio, and video use native browser previews; other binary files expose raw and download actions. Treat each signed URL as a bearer credential and do not share it publicly.

The same server provides signed Turn Preview URLs. Complete execution records live beside SQLite in `turn-previews/<first two hash digits>/<SHA256(turnId)>.jsonl`, isolated by Profile. The two-digit hash buckets are created on demand (at most 256 directories); all reads and writes use this single layout. This is a presentation journal, never an agent/tool replay mechanism. Records are appended in 250 ms / 256 KiB batches; terminal states and safe shutdown flush, with fsync at critical boundaries. SQLite retains a bounded 80-activity card projection, routing/recovery metadata, Prompt, final response and the delivery ledger; ordinary writes coalesce over 750 ms. Full outputs/reasoning and unbounded timelines are excluded from new snapshots. Cumulative tool/progress/reasoning strings are fingerprinted and encoded as append or replacement records, avoiding duplicate streamed plus final output.

Preview reads byte-cursor batches and SSE sends changed activity summaries only. No viewer reads or rendering run when no page is open. Details load in full on expansion; up to four detail projections below 16 MiB are cached with a 60-second idle lifetime. Plain command output streams transfer suffixes; replacements and structured REPL results fall back to a full per-tool detail response. Terminal pages stop SSE; reconnects resume using Last-Event-ID. Incomplete final JSONL lines are ignored during reads and removed before appending after restart; malformed complete records or write failures are reported, not silently discarded. Legacy snapshots remain readable without a startup-wide migration or VACUUM. Existing database/WAL sizes do not automatically shrink. Back up SQLite and the journal directory together. Signed URLs remain Profile-specific bearer credentials governed by `fileViewer` reachability.

`/status` can generate a signed Preview link for an external Turn with no local snapshot. It records only the existing `turn_runtime_origins` locator; no session, chat binding, snapshot, or final-delivery record is created. The first signed page GET reads the selected Turn from its original runtime, using summary pagination plus that Turn’s full record; HEAD, detail and SSE requests do not initiate remote reads. Concurrent reads coalesce. Successful full details are stored only in the Preview journal; subsequent views reuse it. Metadata failures do not discard execution details, and current task model settings are not used to label historical execution. An Agent Bot snapshot arriving during the read takes precedence. Read failures return a retryable page without changing task state; unknown Turn IDs remain 404. This does not attach to externally running Turns.

Turn Preview uses the existing highlight.js dependency to highlight explicitly labelled Markdown fences server-side. It includes the common language set plus PowerShell, Dockerfile, and Windows batch, with `zsh` and `pwsh` aliases. Unknown languages, unlabelled blocks, parser failures, and blocks exceeding 64 KiB of UTF-8 source fall back to escaped, untruncated code. A 32-entry/1 MiB LRU cache avoids re-highlighting unchanged code on SSE snapshots. Colors are scoped to Markdown code blocks and follow the browser light/dark preference; Mermaid rendering and tool logs are unchanged.

Input attachments are stored as optional `promptImagePaths` on `TurnViewState` and `localImagePaths` on user activities, separate from bounded display text. Pending-Turn promotion, steering/reconciliation, queued starts, and snapshot recovery retain these paths. Preview resolves them through the existing signed file service with `raw=1`; missing files get a placeholder. The additive JSON fields require no database migration, and historical user activities without paths are not backfilled.

Turn Preview recognizes `mermaid` and `flowchart` fences in Prompt, Commentary, and answer Markdown. Markdown file previews reuse the same renderer, controls, sizing rules, and security policy; full-file Code view and raw/download content remain unchanged. File updates retain matching diagram nodes, modes, sizes, and scroll positions, re-rendering only changed sources. The browser lazy-loads the pinned Mermaid distribution from the same-origin `/assets/mermaid.js` endpoint (respecting `fileViewer.publicBaseUrl` prefixes), not a CDN. Strict security mode disables HTML labels and interactive callbacks; frontmatter/config directives and sources over 50,000 characters are rejected, and graphs are capped at 500 edges. Rendered SVG has active elements and external links removed; the existing viewer CSP remains unchanged. Each block defaults to Preview with width fitting, keeps its selected mode, zoom level, and unchanged SVG across SSE updates, and shows escaped source when loading or rendering fails. At 100%, the SVG uses the smaller of its viewBox width and the available width. Each diagram zooms independently from 25% to 400% around the center of its viewport. Narrow/touch screens cap the preview at 480 px or 55 svh (55 vh fallback); long diagrams scroll vertically. Clicking the percentage restores 100% and resets scrolling inside the diagram. CSS sizing adapts to orientation changes without re-rendering Mermaid. Ordinary code blocks and tool output remain unchanged.

HTML text files (`.html` and `.htm`, case-insensitive) support preview and code modes. The standalone viewer uses a signed `render=html` URL. Workspace uses `api=render-html`. The server streams the document, checks both requested and resolved paths, and embeds permitted local images, stylesheets, fonts, scripts and media. Allowed roots are the project and the HTML file’s directory, including their descendants. Standalone previews use only the latter. Workspace also uses a message channel bound to the mounted preview to resolve images and media assigned by scripts. Both the iframe and response CSP use `sandbox allow-scripts` without `allow-same-origin`. The response sandbox applies when the rendered URL opens directly. Network requests, forms, popups and top-level navigation remain blocked in the frame. Raw and download responses are unchanged. The standalone source view highlights the first 2 MiB and supports `#L<n>` anchors.

Local paths resolve relative to the referencing file. A path such as `/images/logo.png` can resolve from the project root. Stylesheets support `@import` and `url()`. Scripts support literal module imports. A preview handles up to 512 static asset references and 12 levels of nested imports. Asset reads are limited to 64 MiB in total, with an 8 MiB limit per stylesheet or script and 128 MiB of encoded output in total. Page scripts cannot read files with `fetch`. Missing or out-of-scope assets leave the rest of the preview available.

`feishu.respondToOwnerOnly` defaults to `true`. It compares each message sender and card-action operator Open ID with `feishu.userOpenId`, ignoring non-owner input before durable event claims, reactions, downloads, commands, or Agent work. Set it to `false` to allow other users. If it is enabled without a configured owner Open ID, all Feishu messages and card actions are ignored; configure `FEISHU_USER_OPEN_ID` or temporarily disable the restriction to bootstrap from a private message.

`feishu.respondToAllGroupMessages` defaults to `true` in the template, while explicit bot creation writes the user's selected mode. Set it to `false` to ignore owner group messages unless they mention the current bot. The worker resolves the bot's Open ID at startup so mentioning another member does not trigger it. Owner private messages are unaffected. Initialization requests all-user group-message delivery only when this value is `true`; changing a mention-only Profile to `true` later requires rerunning `agentbot init --feishu` to add the permission.

`/mute` and `/mute on` persist mention-only response mode for the current base group; `/mute off` disables it. The group timeline and every topic share this state. While muted, messages that do not mention the current bot are ignored before event claims, reactions, activity tracking, image downloads, command parsing, or Agent calls. The command that disables mute must itself mention the bot. Private chats do not support `/mute`.

Only groups explicitly enabled with `/mute` or `/mute on` supplement ordinary @-mention Prompts with recent human text and images. Topic requests read only that topic; ordinary group requests exclude topic messages. Reads are limited to two reverse-chronological pages of 30 messages, selecting up to 20 messages before the triggering mention, 16,000 text characters (2,000 per message), and six additional images, newest first. Bot messages, deleted messages, and later messages are excluded; non-image attachments and forwarded bundles are not expanded automatically. The original question remains the card Prompt. Included context is marked as reference data, not authorization. Successful submissions persist a bounded deduplication ledger scoped to the task, remote branch, and conversation. Scanning stops at the first message already submitted to that Agent conversation (either a direct Prompt or previously injected context): that message and all older messages are excluded, and no earlier page is requested. Queued-but-not-submitted context is deduplicated without becoming a stop boundary. `/mute off`, private chats, unmentioned messages, and slash/Shell commands do not trigger this read. Existing topic-root and explicit-reply handling remains unchanged. Reading requires the bot to have the relevant Feishu history/group-message/resource permissions; denied reads or image-download failures are reported without submitting an incomplete Prompt. This feature does not enable permissions automatically.

`feishu.groupNameFormat.project` and `projectless` control names created by NewGroup or ForkGroup for Project and Projectless tasks. Each template must contain exactly one `{taskname}` and may use these variables:

| Variable | Value |
| --- | --- |
| `{os}` | Current system: `win` on Windows, `mac` on macOS, and `linux` on Linux |
| `{agent}` | Configured Agent standard name, such as `codex` or `traex` |
| `{project}` | At most the final two Project path levels, limited to 15 characters; normally omitted from the Projectless template |
| `{taskname}` | New-task or fork-task title |
| `{date}` | Local date and time rendered with `dateFormat` |
| `{date:yyyy-MM-dd}` | A format override for this placeholder only |

Date formats support `yyyy`/`yy` for year, `MM`/`M` for month, `dd`/`d` for day, `HH`/`H` for hour, `mm`/`m` for minute, and `ss`/`s` for second. Uppercase `YYYY`, `YY`, `DD`, and `D` are also accepted. Other characters are emitted literally. Feishu's 60-character group-name limit still applies; Agent Bot truncates `{taskname}` first so configured prefixes and suffixes remain visible. The defaults exactly preserve previous group names. Rerunning `agentbot init` adds this section to an existing config without replacing user settings.

Progress, execution-details and activity-history cards share the grouped renderer; layout selection is not supported. It keeps Commentary and user steering messages visible, uses Commentary as the only execution-group boundary, uses only the latest native reasoning as each group title, and keeps every tool available inside the group. Command panels remove PowerShell launchers and POSIX command-string launchers such as `/bin/zsh -lc`, `/bin/bash -c`, and `/usr/bin/env sh -c` from both their titles and expanded command text without changing the command that is executed. Execution-group status is intentionally non-failing: while any child tool is running the group uses the running treatment, otherwise it settles to the neutral treatment; failed tools retain their own failure icon inside the group. Every execution panel is rendered with a collapsed default and a stable `element_id`; Agent Bot never changes the expanded flag based on tool status, user steering, or later Commentary, allowing the Feishu client to retain a user's manual expansion across full-card updates. Grouped pagination first renders complete tool panels, then fills pages from the newest end according to the rendered UTF-8 JSON size and component count. The activity area is limited to 24KB and 160 components, leaving headroom under Feishu's recommended 30KB card size and 200-component hard limit for the header, plan, files, and actions. Execution groups above eight tools are split into stable subpanels, but every tool keeps its expandable command, result, and image content. History pages follow the same grouping rules and are measured separately with full Commentary text. Retired layout keys are ignored by normal configuration parsing, without rewriting persisted history or changing web Preview.

Feishu local commands beginning with `!` are persisted under `command-jobs/` beside the configured SQLite file and run in detached Runner processes. They have no execution timeout and release the conversation message queue immediately after submission, so multiple commands may run concurrently. Each Runner persists status and writes both stdout and stderr chunks to one `output.log` in observed arrival order; the log compacts its middle after reaching 8 MiB while retaining the beginning and end. The Worker only polls these files and updates the original card, then reattaches to unfinished jobs after restart. The running card's `Cancel` action persists a cancellation request that makes the Runner terminate the command process tree. This background mode applies only to Feishu `!` commands; the synchronous `agentbot task shell` CLI behavior is unchanged.

Ordinary startup checks the local Profile registration, not cloud relay availability. With no bot configured, startup proceeds immediately. If a bot is configured and the Profile is signed out, the Worker waits for Feishu before opening Workspace or resuming tasks. Feishu makes three attempts of up to eight seconds each with one and two seconds of backoff. A signed-out Worker stops after failure, while signed-in Profiles retry in the background. Updates try Workspace and Feishu in parallel. Either original remote connection can satisfy verification. During rollback the old Worker stays up and retries failed connections in the background.

After connecting, the worker sends startup cards asynchronously. Each startup card includes the Agent Bot version read from the installed package metadata. Every startup sends a card to every known private chat, regardless of recent activity, plus each non-topic group active during the minute before this Worker started. After a safe restart, it also sends to every conversation enrolled in that restart's notification set regardless of activity age. Topic routes retain their originating message anchor across the replacement Supervisor and receive the startup card as a reply in the original topic instead of creating a new root topic in the parent group. Safe-restart progress cards have a narrower audience: only conversations that explicitly requested the current restart receive and update them; recently active chats are not enrolled automatically. If the database has no eligible chat yet, it sends the startup card to `feishu.userOpenId` using an `open_id` private message. Delivery failures are isolated per target and do not delay readiness. If neither a known chat nor `feishu.userOpenId` is available, startup continues without the outbound check. With `respondToOwnerOnly: false`, the first subsequent private message can persist the missing user Open ID for later startup notifications and CLI-created groups; the default owner-only mode requires the owner Open ID to be configured first. `agentbot console` is the explicit local-only path and does not require Feishu credentials.

At least one agent must be configured. `defaults.agent` must name a configured agent.

`/settings` exposes owner-only grouped controls for the current Profile: Agent defaults, updates, log level, Lark response policy, group naming, console/terminal/Preview toggles and the listen host/port. Each component callback saves only its allowlisted field after Zod validation. Field revisions include relevant model/Provider dependencies, allowing unrelated edits while rejecting stale same-field changes; writes still compare the complete file and use atomic temporary-file replacement. Settings callbacks are serialized per Profile. Selectors/checkers report option/checked; standalone inputs report input_value only after their native submit icon is clicked, not on blur/keystrokes. There is no form container or page Save button. Failed saves keep previous values and show an error on the same card. The default working directory, public base URL, credentials, owner identity, Agent launch settings, persistence paths and transport debugging options never enter the cards. Existing YAML publicBaseUrl is preserved. Saving does not hot-reload configuration, rebuild tasks or restart; the separate safe-restart action uses the existing task/terminal/delivery safeguards and original notification route.

With multiple Agents, Common has a default-Agent selector and Agent has model/reasoning/permission dropdowns. With one Agent, Common instead has Provider/model dropdowns and Agent retains reasoning/permission controls without an Agent selector. Read-only discovery uses the saved or runtime-default Provider without creating/resuming a task. Changing a Provider loads its catalog before saving, retains a supported model or selects the default/first candidate (or clears the override when unavailable). Incompatible reasoning resets to the Agent default in the same atomic write. Model labels preserve upstream names and IDs; reasoning choices are deduplicated. Saves validate catalog membership and model/effort pairs, preserve unchanged environment references and unavailable values, and recheck the file after discovery. Catalog errors show generic warnings without raw upstream diagnostics; no existing task settings/history are changed.

### Changed-File Diffs

Turn Preview saves disclosure IDs and open/closed flags in its own `history.state` namespace, scoped to the Turn and history entry, without file bodies or tool output. Returning from a file page or reloading restores matching nodes before requesting expanded details; collapsed blocks remain lazy. Other Turns and fresh history entries keep their defaults. History API failures do not block viewing. On back-forward cache restoration, existing nodes stay intact while aborted detail loads and live updates resume from the last applied SSE cursor; completed Turns remain static.

Turn Preview file-summary and tool-detail links add `diff=1` to the existing path-bound signed URL; other links are unchanged. Missing paths may receive this mode so tracked deletions remain inspectable. Only opening the signed file page runs Git, never Turn rendering, lazy-list loading or SSE updates. The page shows a snapshot of current worktree versus `HEAD` (including staged and unstaged changes), or additions against an empty file before the first commit; it is not a persisted historical Turn patch. Refresh rereads it. Git hunks are merged into the full decoded current file: unchanged leading, trailing and inter-hunk context remains visible, additions are green, and deletions appear in red at their original positions. Rows have old/new line numbers and current-file `L` anchors. Hunk coordinates/text are checked against the source, and before/after file metadata must match; stale or incompatible patches fall back instead of highlighting incorrect lines. View File returns to the ordinary live preview, and raw/download requests always return original file bytes.

Git runs without a shell or visible Windows console, with literal single-file pathspecs, optional locks disabled, and no external diff, textconv, clean/process filters or filesystem monitors. A shared four-second deadline, one-MiB/ten-thousand-line patch bound, twenty-thousand-row merged-view bound and two-MiB current-file bound limit work. Git errors, missing Git, non-repositories, unchanged/untracked files, binary or non-UTF-8 patches and limit failures fall back to the normal preview when the file exists. Unavailable deleted files return 404. Signed-path verification and read-only HTTP methods still apply; no task history, Git index or commit is rewritten.

## Interactive browser terminal

Terminal uses the same physical-client IP/CIDR policy as Workspace (`fileViewer.directAccess.allowFrom: all` with a loopback-only listener by default), or a scoped cloud account/device/Profile session. terminal.password is retired; forwarding headers cannot confer direct trust. Page, HTTP and socket access all require authorization; embedded terminals also bind the current Workspace grant. Links locate a command, directory or running Shell without granting execution by themselves.

Browser xterm uses the Client SDK over WebSocket or explicitly framed WebRTC messages. Only authorized attachment creates a PTY. cwd, original command and management-card routing come from server records. Input is never automatically replayed. Refresh restores the original session/output while suppressing historical terminal-query responses. Independent thirty-minute background-idle/disconnect and eight-hour absolute limits remain. Safe restart waits for active commands; prior PTYs do not survive service restart. Set terminal.enabled: false to disable.

Workspace does not depend on a Feishu owner. See [Workspace deployment and architecture](workspace-deployment.md) for OIDC, protected device keys, SQLite migrations, revocation and TURN.

## Workspace Interaction Timings

Run `console.table(agentBotPerformance.recent('switch'))` or use `'resize'` in the affected tab's console. The last 64 samples stay in page memory only, without task names or content. Reloading clears them. Samples spanning a hidden tab are discarded. Times are in milliseconds.

- For successful switches compare `dwellMs` since the previous task became visible, `previousTurns`, `loadingOlder`, and `cached`. `firstPaintMs` estimates time from click to first visible content; `totalMs` waits for a frame with fresh content but excludes later prefetch. The initial load has source `initial`.
- `requestMs` includes `waitHeadersMs` and `bodyMs` (receive and parse). Device-side `serverMs` overlaps the request. `renderMs` measures synchronous UI work after receiving data, not paint.
- For each dragged `panel`, `over33` and `over50` count update frames exceeding 33.3 and 50 ms. Compare `maxFrameMs` with `maxInputWaitMs`, `maxApplyMs` and `releaseMs` for the worst frame, input wait, synchronous resize work and time to paint after release. Stationary holds do not sample frames.

## Agent Runtimes

The configured Agent standard name is the runtime isolation key. Every configured Agent owns a separate, lazily started child process and runtime instance, even when multiple Agents use the same `kind`. Tasks using different Agents never share a command, environment, protocol connection, session map, or event stream. Tasks using the same Agent share that Agent process while keeping separate protocol sessions.

`kind` selects only the connection adapter. An agent with `kind: "app-server"` uses its own App Server process, whether the executable is Codex, TraeX, or another compatible product. Agent Bot passes project directory, model, reasoning effort, permission mode, text input, and local images through the App Server protocol. `/sessions` aggregates tasks reported by every configured App Server Agent while preserving the owning Agent for Switch, Status, Stop, New, and Fork actions. The previous `kind: "codex"` value is normalized to `app-server` when existing profiles are loaded.

An agent with `kind: "acp"`, or without a `kind`, uses its own ACP process. Multiple tasks create separate ACP sessions on that connection. Agent-specific `env` values are added only to that Agent's environment.

Agent processes inherit ordinary parent-process variables. Before an App Server or ACP process is spawned, Agent Bot removes every inherited or Agent-configured variable whose name case-insensitively matches `FEISHU_*` or `AGENT_BOT_*`. It then injects this controlled, non-secret context:

```text
AGENT_BOT=1
AGENT_BOT_HOME=<active Profile root>
AGENT_BOT_CONFIG=<active config.yaml path>
AGENT_BOT_AGENT_NAME=<configured Agent standard name>
AGENT_BOT_LARK_APP_ID=<Lark App ID>
AGENT_BOT_LARK_BOT_OPEN_ID=<Lark bot open_id, when available>
AGENT_BOT_LARK_USER_OPEN_ID=<saved authorizing user open_id, when available>
```

The bundled skill uses `AGENT_BOT` to detect that it is running inside Agent Bot. The Lark App Secret, Supervisor state, restart reasons, and restart notification routes are never forwarded. Non-reserved values in `agents.<name>.env` remain the explicit way to configure environment required only by that Agent.

## Chat Routing

The message route determines the current task:

- A private chat body is isolated by its Feishu chat ID.
- A group timeline is isolated by its Feishu chat ID.
- A message with a thread ID is isolated as its own thread context.
- Console input uses a separate local context.

Commands, card callbacks, progress cards, and final responses stay on the originating route.

Starting a Feishu thread from a mapped user message, progress card, or final response does not immediately create a task. Slash commands execute while the thread remains unbound; commands that require a current task return binding guidance instead of targeting the parent conversation. The first ordinary Prompt lazily forks from the associated completed App Server turn. If no reliable source turn exists, it starts a fresh task. `/new` also starts a fresh task directly, and `/sessions` or `/switch` can bind an existing task without creating an intermediate fork.

`/forkgroup` has thread-aware source selection. An unbound thread, or a bound thread task with no completed turn of its own, forks directly from the thread's original anchor turn without creating an intermediate thread task. Once the thread task has completed a turn, `/forkgroup` uses its latest locally persisted completed turn. A newer active turn does not block the command and is excluded from the fork point.

Before forking a task that has never been bound to Agent Bot, Agent Bot reads metadata without Turns and pages backward through the lightweight `summary` Turn view only until it finds the latest completed Turn. It does not load the task's complete tool history as a Fork prerequisite. Agent Bot then sends the experimental `excludeTurns: true` field on every `thread/fork` request. This suppresses populated `thread.turns` in the response without changing the history copied into the fork. The App Server connection enables `experimentalApi`; no user-facing command option is required. If an older App Server explicitly rejects the lightweight Turn-list method or the `excludeTurns` field, Agent Bot falls back to the compatible complete-history read or Fork request. Timeouts, disconnects, and unrelated Fork errors are never retried because a timed-out Fork request may already have created a branch.

The new group's welcome message reports the persisted fork settings: Provider, model, reasoning effort, and permission type. Permission type is rendered as automatic execution or confirmation before execution.

## Turn And Message Behavior

- Plain text creates a task when the route has no current task.
- Text received during an active App Server turn is sent through steering.
- A steering race at turn completion becomes the next queued request.
- `/nosteer` always creates a persistent FIFO queue item.
- Queue card actions can cancel individual pending items.
- Exact slash command names take priority. Otherwise, a unique command-name prefix or registered compound-command initialism is expanded before argument parsing; ambiguous matches are rejected with their candidate commands. Registered initialisms are `fg` for `forkgroup`, `ng` for `newgroup`, and `ns` for `nosteer`.
- Unknown slash commands are rejected and never forwarded as Prompts.

Each turn owns one progress card. Normal updates are throttled to one every two seconds; critical updates have a 500 ms minimum gap. On completion, Agent Bot updates the progress card to a terminal state before sending a separate final Markdown message. Grouped thinking cards derive execution groups only while rendering; the persisted chronological activity stream remains layout-independent, so changing layouts or restarting a Worker does not discard reasoning or tool history.

`/status` obtains an exact App Server Turn count by paging `thread/turns/list` with `itemsView: "summary"`; it never loads full historical tool output for this metric. Codex rollout disk usage comes from a filesystem metadata lookup on the unstable `Thread.path` returned by App Server. A failure in either metric falls back to locally known Turns or an unknown disk size without failing the status command. Loaded Codex sessions cache the exact count after a status read and track newly started Turns. Context-compaction activities reuse that cache, fall back to Agent Bot's local task graph, and stat the rollout path directly, so compaction handling does not issue a history read.

Successfully completed progress cards include a `Reset` action with its compact effect warning directly below the action. `/turns` places the same effect warning at the top, refreshes the current task's completed Turns from App Server when needed, fills missing local index entries without replacing richer Agent Bot snapshots, and then presents the completed-turn snapshots in reverse chronological order, 10 per page. Remote refreshes are cached briefly so card pagination does not repeatedly load the same history; a failed refresh falls back to the locally available entries. Each `turn_started` event persists the previous completed turn as its parent. Existing tasks are backfilled from snapshot timestamps and `session_reset_to_turn` audits, so the first turn after a historical Reset points to the selected turn instead of the time-adjacent abandoned branch. The renderer computes lanes across the complete history before slicing a page, then displays true continuations and merges in the graph column, indented content in the second column, and state or action in the third. The current conversation point is marked instead of showing an action; turns already removed by native Reset remain viewable without a Reset action. Pagination and successful Reset actions update the same card, remain bound to the task that opened it, and move the current marker to the selected turn. The success text identifies the target with its Prompt summary, completion time, and Turn ID. For paginated threads Agent Bot reads newest-first turn summaries, checks the head and calls `thread/revert` on the current thread with the first turn to discard as `beforeTurnId`. Editing a prompt also checks that this is the turn being edited. Only legacy or unsupported servers use a replacement thread (fork through the retained turn, or start empty). A timeout never triggers a second mutation. Local snapshots are retained. The task lists omit superseded remote threads unless separately bound. Reset is rejected while the current task is active, and it never reverts local file changes. When a Reset begins, Agent Bot sends a notice immediately. Every message that arrives before the Reset finishes is acknowledged with a reaction, then waits for Reset to finish before further processing.

After the durable message-deduplication claim, Agent Bot awaits the `OnIt` reaction before chat persistence, image downloads, queue waits, command execution, or runtime calls. It replaces that reaction with `DONE`, `ERROR`, or `CrossMark` when the turn succeeds, fails, or is canceled. Reaction failures are logged but do not block task execution.

Commands that can wait on App Server, Feishu, process control, or file transfer send a short operation notice before the first potentially long call. This covers task creation and switching, Fork and group creation, Provider changes, task and Turn reads, status and Goal operations, title changes, archive and dismissal, stop, closing a thread writer, and file upload. Prompt turns, Shell commands, Reset, App Server release, and safe restart keep their existing progress cards or dedicated start notices instead of sending a duplicate notice.

Incoming Feishu rich-text `code_block` elements are converted to fenced Markdown with their language and original indentation preserved; `md` elements remain Markdown. The same conversion applies when rich-text messages are quoted or included in merged forwards. Rich-text images are downloaded into the inbound image cache and passed to the App Server as `localImage` inputs. An image-only message uses the default Prompt `请查看这张图片`. An ACP runtime that cannot accept image input returns an explicit error.

Merged-forward image and file references use the container message ID with the resource key extracted from each child. Child message IDs are not download IDs: Feishu can return `234003 File not in msg.` for them even when the same resource downloads successfully through the container. The same extraction handles direct merged forwards and quoted chat records, retaining child order and filenames and deduplicating repeated image/file keys within the container so transcript labels match downloaded attachments. Ordinary quoted images and files continue to use their own message IDs.

Reasoning Preview receives `item/reasoning/summaryTextDelta`, `item/reasoning/textDelta`, and authoritative `item/completed` reasoning arrays. Optional `TurnViewState.reasoningItems` stores complete summary/content sections separately, anchored to existing activity IDs; legacy `reasoning:*:<summaryIndex>` activities remain a summary fallback. Only summary deltas continue through the existing card progress path. Content and completion updates persist without scheduling card refreshes. Preview extracts the first explicit leading Markdown heading or standalone bold title into the disclosure header, removes only that title from the expanded text, and renders all supplied summary/content sections without field labels. Linked/image headings retain their original body markup to preserve navigation and attachments; untitled text remains intact. Heading detection parses only a candidate first line, not the full Markdown. Preview details use `reasoning:<itemId>` keys and revision-aware lazy loading. No database schema migration or remote history backfill is performed.

All standalone, non-command Feishu messages, including plain text and URLs, share one pending-reference registry and wait up to 1.5 seconds after acknowledgement/preparation for an associated follow-up. Eligibility and matching do not inspect message type or guess from URL/text content. Matching requires the same conversation and sender, an explicit parent-message ID, and a non-command instruction. Implicit topic-root ancestry is not an explicit quote. An instruction reserves the pair on arrival, before awaiting its Reaction, so slow acknowledgement cannot split an already-matched pair. The combined request starts with the current instruction, followed by the source reference text and resources; card Prompts and newly generated task titles use the instruction. Types affect content extraction only, including expansion of merged forwards. Commands, Console messages, and quotes of older messages without a pending source do not enter this extra wait. Unpaired sources proceed unchanged after expiry; replies after submission follow normal quote/steering behavior without rewriting an existing Turn or replacing its original Prompt. The internal controller wait duration is injectable for deterministic tests; production uses the fixed 1.5-second window.

Archiving (including Dismiss) reads task metadata and activity, not Turn history. On Codex's exact `thread/archive` error `no rollout found for thread id <id>`, empty-task cleanup is allowed only with a local binding and no recorded Turns, attempts (including failures), or inherited history. It rechecks remote metadata (empty preview, no fork parent, idle/notLoaded), local runtime activity, and that the reported rollout path is absent, then requires a successful `thread/unsubscribe` response before closing the local task. Other read/archive/release failures remain errors and leave the group intact; existing rollout files are never deleted or rewritten. If Feishu deletion fails after local archival, retrying the same confirmation retries group deletion only.

## Tasks, Projects, And External App Server Work

`/sessions` reads tasks through `thread/list` from every configured App Server Agent. For Codex, this includes tasks created by Codex Desktop, CLI, Agent Bot, or another App Server client under the same `CODEX_HOME`; other Agents expose their own task stores through the same protocol. Tasks are sorted globally before pagination: the current task first, then other active tasks, followed by idle tasks in descending last-activity order. The first ten global results determine page membership. Those visible tasks are then grouped by project in first-appearance order, with each project's tasks kept in descending activity order. Expanding a task directly shows the first 50 Unicode characters of its latest user Prompt without a field label, followed by its update time and action menu; runtime IDs, directory, loading state, and other status details remain in the dedicated Status view. `Previous` and `Next` replace the current card contents instead of appending more tasks, while preserving search terms and task numbers that match the displayed order.

Each project row exposes `New` and `NewGroup` through one compact menu, while each task keeps its existing task actions. Cards carry only short action tokens. The selected task ID, source context, search term, and page are stored in SQLite by card message ID and restored when Lark sends the callback, so card payloads remain bounded and existing cards continue to work after a service restart. The Lark operator `open_id` is used to invite the user to a new group. `NewGroup` resolves the selected task's project and execution settings; `ForkGroup` resolves its latest available completed turn.

Every `agentbot task` operation accepts `--task <task>` and retains the legacy leading positional task reference. Inside an Agent Bot-started Agent, omitting both resolves the current task from the Codex or TraeX App Server Thread ID. Outside Agent Bot, an explicit task remains required. The CLI exposes group operations through `agentbot task newgroup [task] [title] [--agent <name>] [--dir <cwd> | --nodir]` and `agentbot task forkgroup [task] [title]`. Both commands require a running Server and send the stable local task ID over the Profile's local control endpoint. Since a CLI process has no Lark operator, the Server invites `feishu.userOpenId`, which initialization stores as `FEISHU_USER_OPEN_ID`. New-group creation inherits the selected task's Agent and execution settings by default. `--agent <standard-name>` selects another configured runtime while retaining the source project shape; execution settings are omitted so that runtime applies its own defaults. ForkGroup uses the source task's latest available completed turn and leaves an active source turn running. Both control responses include the new chat, group context, source task, and created task; `--json` prints that structure without localization.

## App Server Provider Settings

Provider is stored on each task alongside model, reasoning effort, and permission mode. Each Agent can also explicitly configure these values under `agents.<name>.defaults`. New tasks start from the selected Agent's configured defaults, then override them with explicit or same-Agent inherited task settings. Agent Bot passes the resolved settings through `thread/start`, `thread/resume`, and `thread/fork` and persists the effective values returned by the runtime on the task.

Every `turn/start` also carries both `approvalPolicy` and `sandboxPolicy`: `auto` maps to `never` + `dangerFullAccess`, and `confirm` to `on-request` + `workspaceWrite`. Switching modes takes effect on the next Turn without restarting the shared App Server or resuming/forking the thread; `turn/steer` does not carry these overrides. Workspace policy options come from the thread lifecycle response; if unavailable, one cwd-scoped `config/read` resolves them lazily and the runtime caches them per session. This preserves configured writable roots, network access, and temporary-directory exclusions without reading history. Invalid/unavailable configuration blocks the new Turn; policy rejection is not retried without sandbox restrictions.

`/provider`, `/model`, `/thinking`, and `/permissions` open one Card 2.0 execution-settings surface with the matching tab active. All four commands reject arguments; tab navigation and setting changes use card callbacks only. Provider choices come from App Server `config/read`; for Codex, Agent Bot also keeps the implicit built-in `openai` Provider available when it is absent from the explicit `model_providers` map. The built-in OpenAI Provider uses App Server `model/list`. A configured custom Provider uses `GET <base_url>/models` when available, including its `query_params`, `http_headers`, `env_http_headers`, and configured Bearer credential; credentials remain internal and are never included in cards or model records. A Provider change keeps the previous model when it appears in the target catalog, otherwise selects the marked default, then the first returned model. Matching App Server catalog metadata supplies reasoning options when a custom endpoint returns only model IDs. If model discovery is unavailable, the current or configured model becomes a single fallback candidate so discovery does not block switching; Codex still verifies the effective Provider and model before Agent Bot persists the result. Every successful Provider, model, reasoning, or permission change updates and persists only the current task, refreshes the same card in place, and applies from the next request. The equivalent CLI task-setting commands use the same task-scoped persistence path. Neither path writes `config.yaml` or mutates in-memory Agent defaults, including when the defaults section is absent or partial. Explicit configured defaults and source-task inheritance for new tasks and forks remain unchanged.

Agent Bot keeps a local routing key for Feishu cards and delivery state, but presents the owning App Server's task ID to users. It does not resume, steer, stop, or fork externally running Agent work without an explicit user action.

Project behavior:

- `/new --dir <path>` creates a project task.
- `/new --nodir` creates a Projectless task.
- `/new` inherits the current task's project or Projectless shape.
- A first Projectless task is created under `~/Documents/Codex/<date>/<task-name>`.
- An existing task's working directory is immutable.

Forks use the latest available completed turn and do not interrupt an active source turn.

### History-preserving Provider switches

For Codex, a thread's physical `openai` transport and its saved logical Provider can differ. The runtime gives eligible third-party Responses requests a random loopback route through a thread-scoped `openai_base_url` override. It checks the physical Provider and model and stores the logical Provider. Reconnect rebuilds routes without persisting secrets or URLs. Native credentials and provider-specific reasoning state stay isolated from third-party services.

Third-party requests use anonymous IDs scoped to the task, thread and Provider endpoint. For Providers that do not declare remote compaction v2, the current model generates a summary. Agent Bot encrypts it for Codex to store and restores it on subsequent requests.

OpenAI normally connects directly. On resume or provider switch, the runtime checks for a local summary in the most recent compaction and for `agent_message` content mislabeled as encrypted. The latter requires matching sender, recipient and verbatim text from a child thread's `collaboration.send_message` record. For affected threads using default OpenAI settings, a separate HTTP loopback route adapts the outgoing request. It sends native credentials only to the fixed HTTPS destination for the account type and rejects redirects. See [routing design](plans/2026-12-21-codex-provider-routing.md).

Settings switching for tasks with history uses only the existing thread ID: no implicit thread/start, thread/fork, history rewrite, synthetic Turn, or completed-Turn boundary. A verified empty task with no inherited Turns or Goal may use thread/start with the selected Provider/model. Metadata and a one-item summary page are checked again before persistence. The runtime passes the replaced empty ID to the persistence callback; the controller independently checks the saved ID, absence of any Turn attempt/last Turn/Fork source, and matching local task identity before atomically saving the new remote ID and settings. Creation or persistence failure releases only the candidate subscription and retains the original task. Successful replacement releases the old empty subscription. Settings-only hydration bypasses the old Provider resume, but requires a verified resume before execution. thread/unsubscribe is a subscription operation, not proof of unloading or external ownership: notSubscribed is idempotent, and a timeout requires recovery rather than an unverified success. Failed switches restore the same-thread Provider/model without writing or rolling back Agent defaults. Disconnects during asynchronous persistence preserve the need to revalidate on the next request. No model prompt is sent merely to validate settings, so configuration success does not prove endpoint authentication/availability.

Codex requires version 0.162.1 or later. The process manager appends `-c thread_unload_delay_secs=0` only to Codex startup arguments; it does not edit global Codex configuration or pass the option to TraeX. After checking that the selected task is inactive, settings changes unsubscribe that thread and poll `thread/read` metadata every 100 ms, for at most 10 seconds, until the same ID reports `notLoaded`. An unsubscribe response or unrelated close notification is insufficient. Only then does `thread/resume` apply and verify the new Provider/model. Failed `systemError` threads use this same path. No shared-process restart, all-task scan, or sibling-task idle check is required. If unloading fails before target resume is requested, recovery directly reattaches and verifies the original settings. If resume was already requested or persistence fails, rollback first unloads the selected thread again. Existing same-ID verification and execution blocking after unverified rollback remain in effect.

### Deferred Provider settings

`pending_provider_settings` stores a task-scoped target Provider/model/reasoning/permission bundle and the notification route independently of active session fields. Settings mutations and Turn starts are serialized per task, including multiple bound conversations. Cards use the pending Provider’s model catalog and mark the selection as pending; model/thinking callbacks carry the Provider ID to reject stale cards. Terminal events and startup recovery apply pending settings, and every Turn start checks them before submitting a Prompt. Failed switches restore the original Provider/model; a typed runtime error reports whether rollback succeeded. Only after verifying rollback and matching both runtime and persisted settings does the controller clear the draft, restore the card with a warning, and allow queued/new Prompts to continue. Failed or unverified rollback retains the draft and queued Prompts for explicit recovery. Archive clears the draft. Effective task settings are persisted only after the runtime confirms the actual Provider/model; pending and applied changes never modify Agent defaults.

### Responses continuation recovery

After a Codex terminal failure containing a structured Responses error with HTTP 400, `invalid_request_error`, `code=unsupported_persisted_item_context`, and `param=previous_response_id`, the controller allows one automatic recovery on the existing accepted attempt. Native warning/retry notifications alone never trigger it. The runtime verifies that the failed Turn is still the latest using metadata and one summary page, then calls `turn/start` with `input: []` on the same thread and unchanged execution settings. Codex opens a fresh model request with its existing history and completed tool outputs; Agent Bot does not replay the original Prompt or images. This is a new physical Turn and progress card, linked to the original attempt and pending reactions, not an in-place retry of the failed model step. It does not restart the shared App Server, modify the Provider, fork, or rewrite history.

The attempt's persisted retry count limits this recovery to once; other HTTP 400/authentication errors are not eligible. A pending Provider change, cancellation, Reset, newer Turn, changed settings, or lost runtime attachment prevents recovery. Stop/Reset abort preflight and interrupt a continuation that starts while cancellation is in flight. An ambiguous `turn/start` failure is not resubmitted and never falls back to replaying the Prompt. Recovery cannot guarantee that the upstream service will accept the new request; a second rejection remains terminal. This path was verified against Codex 0.162.1 with an isolated local Responses WebSocket service injecting the exact rejection after a successful command, then checking a new connection, complete tool result, unchanged user-message count, and no repeated command execution.

Presentation filters only the same Turn's matching `commentary:runtime-error:<turnId>` when the final failure already displays it, including Agent Bot's appended recovery notice. Distinct errors and warnings on running/successful Turns stay visible. Card pagination and Preview snapshots use the same filter; SSE patches explicitly remove a previously rendered duplicate warning. Structured Responses errors display their message, HTTP status, code, and parameter as literal text instead of a JSON envelope. Original runtime events, preview journals, and saved snapshots are not rewritten.

## Persistence And Recovery

SQLite stores:

- Current and previous tasks for each route
- Local and App Server task/thread identifiers
- Model, reasoning effort, and permission mode
- Queued Prompts
- Accepted/running turn attempts, including the original route, Prompt, images, and message anchor
- Progress snapshots and message bindings
- Final-message delivery records

On startup, Agent Bot reconciles recent attempts (twenty-minute activity window) by exact turn ID. Known active turns are reattached, completed results resume pending delivery, and never-submitted attempts can continue preparation. Verified interrupted ordinary Codex/TraeX Turns without persisted user Stop intent can start one continuation in the same thread, including Turns already marked cancelled; original Prompts/images are never replayed. The durable execution generation separates user Stop from non-user interruption, even after restart or an interrupt failure. Duplicate terminal notifications and recovery-only checks do not refresh the original recovery deadline. Stop, newer work, Reset, changed settings and ambiguous execution block continuation; ACP and scheduled runs keep their conservative rules. Old or unverifiable execution becomes unverified; writer conflicts stop checks immediately and other unconfirmed checks stop after one minute. Confirmed live turns remain monitored. Queues pause while execution is unresolved, without deleting queued messages. A new explicit user message acknowledges this uncertainty after ownership checks.

Before dispatch, each attempt durably transitions from `not_submitted` to `submission_unknown`, then to `submitted` when its turn is confirmed. Only a typed pre-dispatch rejection can restore `not_submitted` and retry a transient failure, at most three times. Generic timeouts, provider errors and disconnects are not proof of non-submission. Legacy attempts without a turn ID migrate conservatively to ambiguous. Submitted failures never resend the original Prompt. The narrowly verified empty-input Responses continuation above remains supported.

Agent Bot also reconciles when turn identifiers change, terminal notifications arrive, or control requests fail. Stale persisted `inProgress` turns are not considered active unless the App Server reports active, or an unloaded thread has both an unfinished rollout and an OS-reported live writer. Process-inspection errors remain errors rather than being treated as idle. Writer checks are cached for five seconds independently of the incremental rollout cache; loaded idle/completed state takes precedence over old rollout starts.

The final-delivery ledger prevents duplicate successful replies. App Server requests use finite timeouts so a stalled request cannot permanently occupy a message route. Session lifecycle requests allow 60 seconds because compatible third-party Agents may need more than 30 seconds for `thread/start`; control requests remain shorter.

## Supervisor And Restart

`agentbot server start` starts a detached supervisor. The supervisor restarts the worker after unexpected exits and applies exponential backoff from one to 30 seconds after repeated crashes.

On Windows, the CLI refreshes Machine and User environment variables before the initial Supervisor launch, a Worker refreshes them before launching a replacement Supervisor, and the Supervisor refreshes them before every Worker launch. Fresh values override inherited values, while `PATH` retains process-only entries after the current Machine and User paths. `AGENT_BOT_*` and `FEISHU_*` values remain process-local so an active Profile cannot accidentally switch data roots or bot credentials. A registry-read failure falls back to the inherited environment without blocking startup and is recorded when a runtime logger is available.

Supervisor crash diagnostics are isolated to the selected profile:

- `logs/supervisor.YYYY-MM-DD.log` permanently records worker PIDs, exit codes, uptime, restart delays, and diagnostic artifact paths.
- `logs/worker.stderr.YYYY-MM-DD.log` captures Node/V8 fatal output that would otherwise be lost by the detached process. Both diagnostic logs are split by local calendar day and retain the existing 10 MiB backup rotation within a day.
- `data/last-crash.json` points to the latest unexpected worker exit, while timestamped `data/crash-reports/crash-*.json` files preserve the history.
- `data/crash-reports/report.*.json` contains Node diagnostic reports when Node can generate one.

The supervisor, worker, replacement supervisor, and Console worker enable Node reports for fatal runtime errors and uncaught exceptions by default. Supported Node versions also exclude environment variables and network interfaces so credentials are not copied into reports. Intentional restart exit code `75` and stop exit code `76` do not create crash manifests.

### Windows Worker Crashes

Windows fast-fail exceptions such as `0xC0000409` can terminate a worker before Node writes a report. To investigate, install [Microsoft ProcDump](https://learn.microsoft.com/en-us/sysinternals/downloads/procdump) and review and accept its license as the account running Agent Bot. Set `AGENT_BOT_WINDOWS_PROCDUMP` in the affected profile's `.env` to the absolute local path to ProcDump. Optionally set `AGENT_BOT_WINDOWS_CDB` to the path to `cdb.exe` from Debugging Tools for Windows. See `.env.example`.

After a safe restart, check for `native_monitor_ready` and the worker PID in the supervisor log. The monitor targets only that PID and writes a triage dump for unhandled exceptions, not ordinary stops. Exceptions before attachment and forced process termination may leave no dump. On a crash, `data/last-crash.json` lists the dump under `nativeDump`. CDB processes it asynchronously with local symbols and writes an adjacent `.dmp.txt` file. Missing tools or symbols do not prevent a restart. Remove the settings and restart the supervisor with a clean environment to disable capture.

Only the three most recent managed dumps and their stack files are retained in `data/crash-reports/`. Unlike Node reports, dumps contain stack memory and can include secrets. Keep them private; Agent Bot does not upload them.

### Safe Restart

A safe restart waits for:

1. Active tasks to finish
2. Final responses to be delivered
3. A 15-second quiet inbound-message window

The Feishu `/restart` command uses this safe path by default; `/restart --force` restarts immediately and may interrupt active work. The command rejects every other argument. New messages reset the quiet timer. CLI `--immediate` and `--force` also skip these checks. Exit code `75` identifies an intentional worker restart.

A pending safe-restart schedule accumulates the exact notification route of every conversation that triggers it. Every inbound user message, including slash commands, marks its base private or group conversation active. Each enrolled route receives its own status card and final restarting acknowledgement and remains enrolled until the schedule ends. Repeated routes are deduplicated; when a topic route was first discovered without a message anchor, a later anchored trigger upgrades it. Topic requests retain the originating message ID and use a thread reply so restart updates cannot fall back to the group body. Each route also retains the reason supplied by that conversation, so a later request elsewhere cannot overwrite an earlier card with an unrelated reason. Before replacement, Agent Bot passes every complete route, including topic message anchors, through the replacement Supervisor and uses the same route for the post-restart startup card. The Supervisor retains the routes until the Worker has remained stable for 60 seconds, so an early crash-driven relaunch does not lose required recipients.

Use `agentbot server restart --task <task>` to override a CLI restart's notification target. Task numbers, full IDs, and unambiguous ID prefixes are resolved before the control request is sent. Without `--task`, an Agent Bot-started Agent resolves its source task through the injected Codex or TraeX App Server Thread ID and returns the status card to that task conversation. An ordinary terminal has no source task, so the Server sends the card to the configured `feishu.userOpenId` private chat. If no user Open ID is configured, that terminal request fails with an initialization hint instead of silently dropping the card.

The first safe-restart status card is delayed by three seconds so a task's final response can usually arrive first. Status changes during that window are coalesced into the initial card. The delay does not block scheduler polling, and shutdown flushes any pending card immediately.

Pending safe-restart cards include a bottom `Cancel` action. The action carries the scheduler's monotonic schedule ID, so an old card cannot cancel a newer restart. A successful cancellation updates every enrolled conversation's existing status card in place and removes the action; the action is also absent once the scheduler enters the irreversible restarting phase.

The local control server implements task mutations, task-targeted NewGroup and ForkGroup operations, and service restart requests. Read-only task queries access SQLite directly.

## Permission Modes

- `auto`: the App Server Agent runs with `approvalPolicy=never` and `danger-full-access`.
- `confirm`: approval requests are presented through card actions for one-time approval, session approval, denial, or task cancellation.

Model, reasoning effort, permission mode, and project shape are inherited where applicable when creating or forking tasks.

## Managed System Skill

Every successful `agentbot init` installs or refreshes the packaged Agent Bot skill in the shared agent skill directory. The same managed installation can also be controlled explicitly:

```powershell
agentbot skills install
agentbot skills status
agentbot skills uninstall
```

The default target is `~/.agents/skills`. `AGENT_BOT_SKILLS_DIR` or `--target` selects another root. Installation is a managed copy; uninstall does not remove an unrelated same-named directory.

## npm Package And Releases

### Manual update cards

`/update` queries npm `latest` and `alpha` concurrently with bounded responses/timeouts. Each channel fails independently; missing release notes fall back to the exact GitHub tag link. Only newer exact stable/Alpha SemVer values are selectable. Card-message-bound, owner-bound tokens expire after 30 minutes and are consumed together before preparation. Replayed, forwarded, expired, or non-owner selections cannot install a package. Manual and daily updates share a preparation guard and use a hidden child process for npm preparation; activation uses the existing safe-restart and rollback flow. The prepared plan persists the initiating chat/topic notification target for recovery. `updates.enabled` controls the daily monitor, not this explicit command.



The public package is `@keyou007/agent-bot`; its primary executable is `agentbot`. The deprecated `agent-bot` executable remains as a forwarding compatibility entry and prints a localized warning before each invocation. The client ships compiled runtime files, local Workspace assets, initialization templates, release notes and the managed skill. Cloud and administration services are built separately with `npm run package:server`. Neither tarball includes TypeScript sources or source maps.

`npm-shrinkwrap.json` is published with the CLI to keep transitive runtime dependencies reproducible. Direct runtime and development dependencies are also pinned to exact versions.

Package lifecycle:

- `prepublishOnly` runs type checking and the full test suite.
- `prepack` builds a clean `dist/` and validates the tarball manifest.
- `npm run package:smoke` packs and tests both tarballs in separate installs. CI uploads `npm-package` and `server-package` separately; only the client is published automatically to npm.
- `npm run test:core` runs ten selected tests from the local suite. Missing or skipped cases fail the check. Keep the full `npm test` suite local and reuse results for unchanged code.

Prepare the next Alpha release from a clean worktree:

```powershell
npm run release
git add package.json npm-shrinkwrap.json CHANGELOG.md
git commit -m "release: v0.1.13-alpha.0"
git push origin master
```

`npm run release` now defaults to the Alpha channel. A stable `0.1.12` becomes `0.1.13-alpha.0`; a current `0.1.13-alpha.0` becomes `0.1.13-alpha.1`. `npm run release:alpha` is the explicit equivalent. Use `npm run release:stable` to promote the current Alpha to its stable core version, or to increment the patch when the current version is already stable. `patch`, `minor`, `major`, and exact stable or `-alpha.N` versions remain available through `npm run release -- <version>`. Every release moves the current `Unreleased` entries into a dated version section. The command refuses to modify a dirty worktree or publish an empty changelog.

CI runs the ten core tests once per platform in parallel on Linux (Node 22), Windows and Intel macOS (Node 24). A separate Linux job type-checks and retains the exact tarball installed by the smoke test. All four jobs must pass for automatic publication from `master`.

No local publish command is required. For a new version with a matching `CHANGELOG.md` section, `publish.yml` uploads the verified tarball to npm and attaches it and `SHA512SUMS` to the GitHub Release. Alpha versions use npm's `alpha` dist-tag and a GitHub prerelease; stable versions use `latest` and a regular release. The target is five minutes from push to release. Runner queues may extend this time, and npm registry visibility can lag behind a successful upload.

The workflow can also be retried manually from **GitHub Actions → Publish to npm → Run workflow** on `master`. Pull requests, forked repositories, failed CI runs, and pushes to other branches cannot enter the publish job.

The npm Trusted Publisher is configured for:

- GitHub owner: `keyou`
- Repository: `agent-bot`
- Workflow: `publish.yml`
- Allowed action: `npm publish`

The publish workflow uses GitHub OIDC instead of a long-lived npm token and publishes from a GitHub-hosted Node.js 24 runner.

### Installed-package self-update

`agentbot update` accepts only a real global npm installation whose package directory matches `npm root --global`. It refuses source checkouts, npm links, symlinked global packages, and other package-manager layouts. A prerelease installation follows npm's `alpha` tag by default; a stable installation follows `latest`. `--alpha`, `--stable`, and `--version` override selection, while a downgrade additionally requires `--allow-downgrade`.

Before download, check the target's `engines.node` and `agentbot.requirements` minimums. Probe only configured Codex and TraeX agents with declared requirements, concurrently (60 seconds each). An old, missing or unverifiable dependency leaves the service untouched. Recheck dependencies, bot identity and database path before handoff.

After preflight, the CLI downloads the exact npm tarball, installs it under the active Profile's `updates` directory, validates package identity plus CLI version/help, copies the complete current package, and creates an npm rollback tarball. If the service is running, the existing safe-restart scheduler waits for active tasks, final delivery, and the quiet window. A standalone copied runner then waits for the Worker and Supervisor to exit, backs up Profile configuration and the SQLite database together with its WAL/SHM files, installs the already-validated tarball globally, validates the installed files again, and runs the updated CLI's non-interactive `init --skip-feishu --json` before starting the service. This refreshes Profile files and the managed Skill without starting a duplicate Server or waiting for Lark authorization. At handoff the runner records the Workspace port, binding and device fingerprints, and relay status. Allow 90 seconds for service startup, then up to 90 seconds for a remote entry to reconnect. The first authenticated connection to the original device or configured bot is enough. A local listener alone is insufficient if a device was online or a bot was configured. Local-only updates check the original Workspace binding. The new Worker resumes tasks only after verification.

On failure, restore the configuration, database and port record. Restore the full snapshot in place first, then try the independent backup directly, and use npm only as a last resort. Verify the restored version and Supervisor, then apply the same connection rule. Probe the Workspace page in the background for remote setups, synchronously for local-only setups. If no remote entry reconnects in time, keep the old service running and list the unavailable entries in `pendingConnections`. `serviceReady` alone does not guarantee every entry is online. The operation's `update.log`, `result.json`, package backup, and database backup remain under the Profile for diagnosis.

## Development And Source Installation

```powershell
npm ci
npm run dev
npm run typecheck
npm test
npm run build
npm link
```

`npm link` registers the checkout's `agentbot` executable and deprecated `agent-bot` compatibility executable globally. Without it, built CLI commands can be invoked through `npm run cli --`. `npm run dev` runs one foreground worker, while `npm start` runs the supervisor in the current terminal.
