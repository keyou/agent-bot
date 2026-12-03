<p align="center">
  <img src="assets/agent-bot-logo.png" alt="Agent Bot Logo" width="180">
</p>

# Agent Bot

Use local Codex, TraeX, and compatible ACP agents through Feishu.

[Website](https://keyou.github.io/agent-bot/) | English | [简体中文](README.zh.md)

Agent Bot runs on your computer and connects a Feishu bot to your local coding agents. Send a message to start working; the bot updates a progress card while the agent runs and sends the final answer as Markdown.

Cards, task lists and Turn Preview show **Unverified** when execution cannot be confirmed. Connection loss is not a failed or completed task; a later verified result updates the same card. Preview connectivity and final-message delivery are tracked separately from execution.

## What You Can Do

Recovery separates reattachment from resubmission. Only durably confirmed unsubmitted requests may retry automatically. Known active turns are reattached; ambiguous timeouts, disconnects and missing turn IDs are marked unverified without replay or timestamp-based adoption. Automatic queue dispatch pauses while unresolved, preserving queued messages; inspect execution records and send a new message to continue. Transient errors after submission no longer replay the original Prompt.

Stop persists its cancellation boundary before network operations. Pending preparation, retries and automatic continuations accepted before Stop cannot launch afterward, including after restart. An unsuccessful interrupt remains requested, not silently undone; termination is reported only when verified. Stop does not delete independent queued messages or future schedules. A new explicit instruction can start new work.

`/turn <id or index>` details show the execution source, original instruction ID, dispatch time, optional parent Turn/planned time, and actual Agent/Provider/model/thinking/permission settings at submission. This metadata survives restart; ordinary progress cards are unchanged, and historical records without provenance are not guessed or backfilled.

- Use your existing local Codex or TraeX login from Feishu
- Create, continue, switch, fork, and stop tasks
- Reset the current conversation from any successfully completed progress card
- Collaborate with text, images, files, quoted messages, merged-forwarded chat records, group chats, and topics
- Queue follow-up Prompts or add instructions while a task is running
- Automatically retry proven pre-submission transient failures
- Continue existing work after Agent Bot restarts
- Run through the local Console UI without Feishu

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

Initialization detects Codex and TraeX and reports their installed versions. Missing or outdated Agents are listed with the appropriate install or upgrade commands. Agent Bot saves its configuration to `~/.agent-bot/config.yaml`.

Codex's minimum supported version is checked locally even when the npm registry is unavailable. An older Codex cannot be selected during fresh setup; existing Profiles using it must upgrade before initialization continues. The runtime also checks the actual App Server version at startup and reports an upgrade instruction instead of using legacy full-history fallbacks. Run `codex update` (or `npm install -g @openai/codex@latest`), then safely restart Agent Bot.

In an interactive terminal, initialization uses a guided flow for Agent selection, Lark bot creation, and permissions. After the ordinary one-click authorization is complete, the wizard asks how group messages should be handled. The final permission that requires manually publishing an app version appears only when receiving every group message is selected.

1. **Create the bot.** This creates a Feishu app with the standard basic messaging configuration and saves its App ID, App Secret, and authorizing user. This step cannot be skipped because Agent Bot cannot connect to Feishu without it. Permissions already provided during creation are not repeated below.
2. **Add the remaining permission, event, and callback.** This step adds only:

    | Type | Permission, event, or callback | Purpose |
    | ---- | ------------------------------ | ------- |
    | Permission | `im:chat:delete` | Let `/dismiss` dissolve a group created and owned by the bot. Without it, other Agent Bot features still work. |
    | Event | `im.chat.updated_v1` | Detect group renames and synchronize them to Agent task titles. |
    | Callback | `card.action.trigger` | Enable card button interactions. |

3. **Optionally add the all-group-message permission.** This final step appears only after choosing to receive all group messages. The `im:message.group_msg` permission lets Agent Bot receive ordinary group messages that do not @ the bot, and Feishu requires it to be added manually in the Developer Console and published in an app version. Entering `Y`, reaching the timeout, or leaving the version unpublished does not fail initialization; group conversations simply remain mention-only. Mention-only mode never requests this permission.

After these steps, the `~/.agent-bot` directory is initialized and Agent Bot starts immediately. Every successful `agentbot init` sends a private welcome card containing the Agent Bot logo. The first card introduces the main capabilities; after an upgrade it highlights the new version, while a same-version rerun confirms that the Profile was refreshed.

Agent Bot includes a keepalive mechanism that automatically reconnects after Agent Bot, Codex, or TraeX crashes.

### Start And Stop

Start the service:

```bash
# agentbot init starts the Server automatically, so manual startup is usually unnecessary.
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

Safe restart also waits for incoming-message handling, including acknowledgement, attachment downloads and card actions. It rechecks activity after sending restart notifications, then pauses dispatch synchronously. Messages received during the final shutdown handoff are saved with their original routing and attachments. On startup, ordinary messages confirmed not yet processed are recovered only within twenty minutes, with unchanged task/Stop boundaries and no newer message in that conversation or shared task. These guards are rechecked after acknowledgement and attachment downloads; a provably unprocessed Stop is applied before Turn recovery. Already handed-off work uses normal Turn/queue recovery; ambiguous or expired messages are not replayed and receive a retry notice. Legacy deduplication records without a saved message body are never replayed.

The safe-restart card offers `Cancel` and `ForceRestart`. Clicking `ForceRestart` immediately starts the pending restart without waiting for tasks, final deliveries, or the quiet window, and may interrupt running tasks. If a prepared update is waiting, it applies that update and restarts immediately. Cancelled, superseded, or already-triggered plans cannot be forced again.

Each displayed running task also has a `Stop` action that interrupts only that task, including tasks in other conversations. The card refreshes automatically as tasks stop; the safe restart continues waiting for the remaining blockers.

The card also lists blocking terminals by their eight-character token, directory, activity and browser-connection state, with the current command when available. A terminal is active if its connected page is in the foreground, a command is known to be running, or it had input/output in the last 30 seconds; an inactive Shell still blocks restart. PowerShell with PSReadLine reports accepted commands and prompt-idle state; other Shells show the foreground process where available, otherwise **unknown**, not a guessed command. Command text is shortened on the card. Only the configured owner can click **End Terminal** to interrupt that Shell; safe restart waits for its exit and all remaining blockers. Stale or cancelled cards cannot end terminals.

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

On Windows, Agent Bot hides the internal npm and Node command windows used for update checks, installation, and validation; command output and errors remain captured.

While the Feishu service is running, automatic updates check only npm's stable `latest` once daily at a persisted random time between 10:00 and 17:00 in the server's local timezone. A newer version sends the configured owner one private card containing that version's release notes, a 60-second countdown, and **Cancel this update**. No cancellation means the package is downloaded and validated in the background, then installed and restarted only after active tasks, final-message deliveries, and the quiet inbound window are clear. Existing rollback protection applies. Each version is notified only once per Profile; cancelling skips that version even after restart. Interrupted countdowns restart at 60 seconds on the same card, without sending another reminder.

Set `updates.enabled: false` in the Profile configuration and safely restart to disable automatic checks. Without a configured private recipient, confirmed card delivery, or release notes, no automatic installation starts. Failed checks are retried on the next day's schedule; failed installations are not automatically retried for the same version. Automatic updates never install Alpha versions or downgrade, and the same npm-only installation protection applies. Manual `agentbot update` behavior is unchanged.

Send `/update` in Feishu to check the latest stable and Alpha releases together, read their release notes, and choose an **Update <version>** button. Release introductions prefer Chinese for that exact version (including bundled translations for existing releases), falling back to the original notes when Chinese is unavailable. Only the configured bot owner can start installation; checking does not install anything. Older or already-installed versions have no update button. Preparation happens in the background, then installation waits for tasks and final replies to finish before a safe restart. The existing rollback protection applies. This manual command remains available when automatic checks are disabled; source checkouts and `npm link` installations can view releases but cannot update in place. If a choice expires or a download fails, send `/update` again.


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
agentbot task file [task] <path>
agentbot task title [task] "<title>"
agentbot task stop [task]
agentbot task archive [task]
agentbot task dismiss [task] --yes
```

Inside an Agent started by Agent Bot, `[task]` defaults to the current task; use `--task <task>` to target another task explicitly. A regular terminal must supply a task. `task current` shows the automatically detected task details. A task reference can be a number from `task list`, a task ID, or an unambiguous task-ID prefix. Every Feishu task, fork, queue, Agent, Provider, model, thinking, permission, Goal, historical Turn, Reset, group mute, group dismissal, directory, file, shell, and restart operation has a CLI counterpart. Run `agentbot --help` for the complete list and options.

`task newgroup` creates a Feishu group and a new task. By default, it inherits the source task's Agent and execution settings. `--agent <standard-name>` selects another configured Agent; the source project shape is still inherited, while Provider, model, reasoning effort, and permission mode use the target Agent's saved defaults. `--dir` overrides the project directory and supports `~`; `--nodir` forces a Projectless App Server task. Project and Projectless group names can be customized separately through `feishu.groupNameFormat`. `task forkgroup` forks from the source task's latest available completed turn without interrupting an active turn. Both commands require the Server to be running, invite the authorizing user saved in the Profile, leave the source conversation on its current task, and support `--json`.

`task clone` and `task clonegroup` (also available as `/clone` and `/clonegroup`, abbreviated `/cg`) transfer lightweight dialogue, even between different Agents. They export user Prompts and final answers in order through the latest completed Turn to a local text file, then automatically ask a fresh Agent to read it, acknowledge, and wait for the next request. No LLM summary, reasoning, tool calls/results, image payloads, or native session files are copied. Large files can be read in sections. App Server history uses summary pagination; ACP sources export only dialogue already saved by Agent Bot.

The target uses the conversation's default Agent unless `--agent` is supplied, even when that differs from the source Agent. Provider, model, and reasoning use the target Agent's saved defaults; permissions and project directory come from the source, with a fresh workspace for Projectless App Server tasks. `clone` switches the conversation only after task creation and import start succeed; `clonegroup` creates a new private group without switching the source conversation. Neither interrupts active source work or includes its unfinished Turn. In a topic without completed task history, the mapped source Turn is the cutoff. Both CLI commands support `--json`; group creation requires the Profile's authorized user. Files remain under `context-transfers` beside the configured SQLite file (normally `~/.agent-bot/data/context-transfers`); retain them while cloned tasks need them. This transfers text context, not executable session state or local file changes.

## Feishu Commands

Send a message beginning with `/` to run a command. Use `/help` in Feishu for the latest command list.

| Command                                       | Purpose                              |
| --------------------------------------------- | ------------------------------------ |
| `/new [title] [--agent <name>] [--dir <path> \| --nodir]`      | Start a new task                     |
| `/dir [path]`                                 | Browse files or start work in a directory |
| `/file <file-path>`                           | Send a file to the current Feishu conversation |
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

Private chats, group timelines, and topics keep separate current tasks. A new topic remains unbound while you use commands such as `/help`, `/status`, or `/sessions`; those commands do not create a hidden fork. Its first ordinary message forks from the mapped source turn, or starts a fresh task when no source turn can be identified. `/new` starts a fresh topic task, while `/sessions` can bind an existing task. Commands that require a current task explain how to bind one instead of operating on the parent conversation. Ordinary messages sent while a task is running add instructions to that turn; use `/queue` when the message should run afterward as a separate turn.

Images attached to `/queue`, `/nosteer`, or `/ns` messages are saved with the queued Prompt and passed to the Agent when it runs, including after an Agent Bot restart. If an image cannot be downloaded, the message is not silently queued as text only.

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
| Advanced | Console, web terminal and password, file/Turn Preview, listen host/port and log level |

Each control saves independently to the Profile YAML, with no separate Save button. Selectors and checkboxes save on change; text and number fields save when Feishu sends their native input-submit callback (use the input's own submit icon, not a page Save button). Feishu does not expose a blur/keystroke callback. Invalid input keeps the previous value and displays an error on the same card. **Changes take effect after a safe restart**, which remains an explicit action waiting for active tasks, terminals and final delivery. Field-level revision checks prevent stale overwrites while independent edits can be saved from the same card. No-op saves preserve the file exactly; updates retain comments, environment references and unrelated fields.

Agent model and reasoning choices come from that Agent's configured Provider, preserving upstream IDs and display names. The reasoning dropdown lists available efforts; saving validates the chosen model/effort pair. Changing the single Agent's default Provider retains its model when supported, otherwise selects the new Provider's default/first available model (or uses the Agent default if discovery is unavailable). Incompatible reasoning overrides return to the Agent default. Discovery failures show a warning; unrelated edits retain unavailable current values. The public base URL is not editable in this panel; existing `fileViewer.publicBaseUrl` values remain unchanged and can still be managed in YAML.

Global defaults never rewrite existing tasks or history; same-Agent new tasks and forks still prefer inherited settings. Naming changes do not rename existing groups. All-group-message mode still requires the corresponding Lark permissions and does not grant them automatically. Credentials, owner identity, Agent launch commands/environment, database/log paths and Lark transport debugging options remain local configuration or `agentbot init` concerns and are not displayed on cards.

### Scheduled Tasks

`/schedule` opens this conversation's plans: create/edit forms, confirmation, pause/resume, run-now, deletion, and the latest ten run records. Plan details and run history use separate views: plan controls stay in details, while history only offers per-run details and verification. Compact navigation switches views, refreshes the current view, or returns to the list. Only the configured Agent Bot owner can manage them in Lark. A plan targets an existing local task and preserves its original private/group/topic reply route; switching the current task does not retarget it. Execution follows that task's current Provider, model, and permissions, without forking, changing history, or elevating permissions.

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

Creation/editing saves a draft and sends a confirmation card to the original conversation. The owner must confirm before activation. Inside an Agent Bot Agent, `add` may omit `--task`. Slash commands accept the same operations/options without `--task`. Cron has five fields (minute precision); `--at` requires an ISO timestamp with an offset. Each plan stores an IANA timezone, defaulting to the host's timezone at creation. Prompts are limited to 1,000 characters to match Lark forms. `edit` replaces the full specification. CLI lists return up to 100 plans; Lark lists are paginated.

Scheduled Prompts enter the persistent queue as independent Turns, never steering active work. When execution starts, Agent Bot first posts the original Prompt to the plan's original conversation/topic, then sends the thinking card and submits the Turn. Nothing is posted while merely waiting in the queue; recovery and approved-plan continuation do not repost the Prompt. If posting the Prompt fails, no Turn is submitted and enabled plans are paused. Each plan permits one queued/running/unconfirmed occurrence; overlaps are skipped. `--max-delay <minutes>` sets the latest start relative to the scheduled time (default 60). Before submission Agent Bot rechecks expiration, pause/delete, owner, target, and safe-restart state. Pause/delete cancels queued/preparing work, not submitted work; use normal Stop for active work. Run-now does not change the calendar.

Missed occurrences after restart, sleep, or a delay over one minute are skipped by default. `--catch-up <minutes>` opts into only the latest missed occurrence inside that window, still subject to `--max-delay`; history is never replayed in bulk. Plan/run/queue writes are transactional and deduplicated. Known active App Server Turns can be reattached; ambiguous submissions and interrupted runs are not automatically resubmitted. Verify the Agent's state, then use **已核实结束** in run history to unblock an unconfirmed occurrence. Closed targets and owner changes pause plans. Safe restart suspends dispatch. The host and service must be running; automatic wake-up is not provided. Timing is best-effort (five-second polling plus queue wait), not hard real-time.

`/file` accepts relative paths, absolute paths, and paths beginning with `~`; relative paths resolve from the current task directory.

`/fork` and `/forkgroup` branch from completed work without interrupting a running turn. `/sessions` manages tasks across projects and Providers in pages of up to 10 tasks; switching Provider does not hide a task from the list or search. Use each project menu for `New` and `NewGroup`. Each task’s `SwitchGroup` action creates a new group bound to that same task, preserving its history, title, and execution settings without creating or forking an Agent task. The original conversation stays unchanged. An Agent Bot Turn already in progress keeps replying to its original conversation; new messages from the new group queue until it finishes. Tasks running in an external client cannot be switched until they finish. Expanding a task directly shows the first 50 characters of its latest user Prompt, its update time, and task-specific actions. Running tasks also show a direct `Stop` button, including the current task and tasks running in other conversations or external clients. It sends the normal Agent interrupt without switching tasks or killing processes. The list refresh preserves search and pagination and keeps Stop available until the Agent reports the task idle; Archive is available only when idle. Use `Turns` to view that task’s history without switching tasks, including tasks not yet bound to Agent Bot; non-current tasks are read-only until you switch to them. `/turns` restores conversation context without reverting local files.

`/turn` and `/turns` are equivalent. Without an argument they open the history card; `/turn 3` uses its one-based, newest-first index (including a running Turn at the top), and `/turn <Turn ID>` selects a Turn in the current task's history. Viewing details does not Reset, resume, stop, or switch tasks. Saved IDs are read directly; missing history is located through summary pages, stopping at the requested index or the page containing the ID. Fork lookups stay within inherited history. Details show the saved Prompt, status, timing, activities, and results, with Preview when configured; summary-only external Turns cannot show tool activity that Agent Bot never recorded.

Fork creation records the source task and branch Turn without synchronizing the local history list. Agent-side conversation inheritance is unchanged. Opening `/turns` reuses local history first and requests only the Turn-summary pages needed for the selected card page, bounded by the branch Turn. Older history is loaded only when needed for later pages; `agentbot task turns` loads the first page if necessary and returns the available local records. Failed history reads remain retryable, and Agents without summary pagination do not trigger a full-history fallback.

Ordinary tasks also load history as summary pages on demand. Task lists read only the latest Turn summary; metadata lookups do not request Turns. Status and recovery read at most the latest Turn's complete result and reuse the reconciliation result when available. Local Turn cards read the graph's IDs and timestamps, then only the visible page's Prompt summaries, without loading historical tool outputs. Codex activity detection caches unchanged rollout files and incrementally scans appended content.

Turn history uses fixed-width graph lanes with separate sequence numbers, keeping nodes and branch connectors aligned without adding blank continuation rows.

Model cards show at most 20 models per page. Larger lists have Previous/Next controls that update the same card without changing task settings. Opening the Model tab starts on the current model's page; Provider configuration model lists use the same pagination.

## Local Commands

Enter a message beginning with `!` directly in the Feishu chat box to run a local command in the current task directory.

For example, `! ls` lists files in the current directory, and `! git status` shows the state of the current Git repository.
Local commands run in independent background processes without a time limit, so they do not block other messages or commands in the current conversation. The same output card refreshes while a command runs, preserves the observed order of normal and diagnostic output, and includes a `Cancel` action. Agent Bot resumes monitoring commands that are still running after a Worker restart. Long output keeps its beginning and end while the middle is truncated.

### Project Workspace

The file-tree toggle belongs to the toolbar below the tabs and appears only in file/Diff previews. New-tab, web and terminal content views use the whole content area without the file tree. Returning to a file/Diff keeps its tree width, collapse preference and cached content; an empty workspace still exposes the file browser so closing the last collapsed file cannot hide the only file-selection entry.

The locate button before Refresh expands and centers the current file in its tree without rereading its preview or changing the reading position. Ordinary files use the file tree; Diff tabs use Git changes, including deleted files. Locating clears the selected list's filter and loads needed directory pages, retaining expansion/page/scroll state locally in the browser, scoped to the project rather than the signed URL. Errors offer Retry, and non-file tabs disable the button.

The uncommitted-changes view uses an expandable directory tree, showing only changed files. Trees with at most 300 file/directory metadata records are preloaded in one response; larger projects load direct children on expansion. Directories show a compact count of all changed files in their subtree, including unopened directories; filtering and pagination retain the full count rather than counting only visible matches. Directories without changes have no badge. In both trees, expanding a folder automatically follows a chain containing only a single child directory, stopping at files, branches or a read failure. The top badge still counts all project changes, including unopened folders. Renamed files appear under their current path, with the original path in the tooltip. Loaded directories retain their expanded state through navigation and refresh, including manually collapsed child folders.

Navigation, refresh, back, download and tab-close actions use lightweight SVG icons with tooltips and accessible labels, without an icon-library dependency. Uncommitted changes have a count badge and single-character Git status: `U` for untracked, `M` for modified, `D` for deleted and `A` for staged additions. Renames, copies and type changes retain `R`, `C` and `T`; conflicts use `!`. Deletion takes precedence in mixed states, followed by the index status and then the worktree status. Full staged and unstaged descriptions remain in tooltips and accessible labels.

The Tasks/Chat/Files switch is a joined rounded segmented control with a raised selected item. Switching areas keeps each pane mounted and restores its scrolling and existing UI state; Files returns to its previous list or detail, active tab and Diff scope without rereading the preview. Code previews use syntax highlighting; ordinary Markdown previews render headings, lists, tables, code fences and diagrams instead of showing source. Local file links open inside the workspace and images keep the same project-scoped authorization.

Diff previews show the complete target file, including unchanged leading, trailing and between-edit context. Deleted old lines remain inline in red and added new lines in green, with syntax highlighting for both versions and old/new line numbers. Markdown in Diff stays source code. All compares HEAD to the worktree, Staged compares HEAD to the index snapshot, and Unstaged compares the index to the worktree; a path-only rename shows unchanged content rather than marking the whole file as rewritten. A newly opened Diff automatically focuses its first change block; returning to an existing tab or restoring a saved URL keeps its reading position. Up/down arrows before the scope selector jump to the previous/next contiguous change block without rereading the file, preserve horizontal scrolling and record the location in the URL and page history. Change blocks are centered in the reader, within the file's scroll boundaries. Unavailable directions are disabled. The file-with-arrow action opens the current file outside Diff mode.

Opening files, selecting tabs, changing Diff scope, switching file/change lists and switching workspace areas create in-page history entries. Browser Back/Forward and phone Back restore the previous view and reading position without closing tabs, skipping records for closed tabs; returning past the workspace's initial view leaves the page normally. The address-bar navigation buttons stay inside the workspace and skip list/area-only entries. Refresh, pagination, folder expansion and scrolling update the current history entry rather than adding entries. The URL query records the active area, list and file/Diff scope; its fragment records tabs, file reading positions, layout and filter queries. Directory expansion, loaded directory pages, tree scrolling and filtered-directory collapse are saved locally in the browser, not in the URL. Reopening the same URL restores the linked view without relying on the old browser history. If the selected tree has no local record, the workspace locates the current file, loading its parent directories and necessary pages without switching the selected pane or reader; filtered views keep their query. An intentionally collapsed local tree is preserved. Old URL directory-expansion data is ignored. URLs store only navigation and positions, not file contents or chat text; file and Git content is still read from the current project rather than a historical snapshot.

On desktop, a compact project/task sidebar sits on the left, chat uses the center, and the file workspace occupies the right. File tabs and the path/action toolbar span the top of the file workspace; content is on the left and the independent file/change tree is on the far right. The tree's segmented switch and refresh action stay in its own header, and selected file tabs are highlighted. Selecting a visible tab keeps the strip in place and reuses its DOM; only offscreen targets are revealed. The mouse wheel over the tab strip scrolls it horizontally. Widening the workspace preserves the left scroll position, revealing more tabs on the right first; it shifts left only once the rightmost tab is reached. Translucent overlay scrollbars take no layout width or height and appear on hover, during scrolling or while dragging. Clicking a track seeks to that position; dragging its thumb scrolls the corresponding region, including nested code and table previews, without changing tabs or the other scroll axis. Ordinary thumbs grow from 4 to 8 pixels when the pointer enters their 12-pixel hit area. The tab strip uses a separate 2-pixel bar at its top edge with a smaller hit area and lower opacity, and never grows on hover. Pointer capture keeps a drag working outside the track; release, cancellation, hiding or unmounting ends the drag. Enabled buttons, tabs and directory rows have hover feedback in both themes. Hovering highlights the entire tab; the close button uses a slightly stronger highlight when hovered, while the tab name adds no separate highlight. Tablet file views keep content and the right-hand tree side by side.

Desktop task/chat/workspace dividers and the reader/tree divider support dragging to resize, or keyboard Left/Right after focusing. Dividers remain 1-pixel lines with wider transparent hit areas and subtle hover/drag highlighting. The header button on the left collapses the task sidebar; the button on the right collapses the entire file workspace, letting chat fill the freed space. Both outer panels can be collapsed independently and reopened from the header without discarding their content or reading positions. The file-preview toolbar button still controls only the inner file tree. Header collapse controls are hidden on small screens, where the Tasks/Chat/Files switch keeps its existing full-width behavior. Widths and collapse states are stored in the URL without changing phone full-width navigation. The tree header has a per-list file/path filter. Small trees filter locally; large searches scan at most 20000 metadata records or one second and return at most 300 matches, explicitly reporting partial results. Use a directory prefix such as src/name to narrow a large search. Clearing the filter restores the normal tree and its manually expanded/collapsed state.

The fixed **+** at the far right of the tab strip opens a launchpad with file, web and Terminal entries and a file-path/HTTP(S) address bar; phone list mode also offers **+** in the tree header. New tabs and newly opened files insert immediately to the right of the active tab. Launching a file, web page or Terminal from a new tab replaces that tab unless the file is already open. Opening an existing file or Diff, including a file entered in the address bar, selects its existing tab without moving it or adding another tab, and brings the full tab into view. File and Diff remain separate tabs; returning to an existing Diff keeps its selected scope. File and Diff tabs use their file-type icons, with a small Diff marker; launch tabs use a window icon, while the add button remains **+**. Web tabs prefer the public HTML page title and fall back to the full opened URL. Title reads use credential-free public HTTP(S) on standard ports, reject private/reserved addresses and unsafe redirects, and are bounded to five seconds and 64 KiB; they do not block the page or replace its iframe, and Refresh retries them. Other address-bar navigation stays in the current tab, including web URLs already open elsewhere. The compact close button leaves more room for tab names. Closing the active tab returns to the most recently viewed still-open tab and restores its reading position; closing a background tab leaves the current view unchanged. Tab visit order and stable tab identities are also saved in the URL. The address bar starts with Back/Forward buttons that traverse file anchors, still-open workspace tabs and the browser history of embedded pages without leaving the workspace. Navigation follows visit order, restoring only the target tab and its reading position while keeping the current layout, tree filters/expansion, tab order and background views. Closed tabs are skipped rather than reopened; the target tab is brought fully into view. Known empty directions are disabled, and new navigation after Back clears the Forward branch. Reloaded history entries and cross-origin frames may have unknown boundaries, so their controls remain available rather than guessing. Opening a saved URL directly still restores its tabs and layout. Pressing Enter submits the file path or URL in the active tab without a separate submit button, preserving its position; returning to a previous view reuses its cached content, including authenticated terminal connections. Browser-origin isolation still applies: the address bar records URLs opened through the workspace, not unreadable internal URLs of third-party frames. Addresses without a protocol use HTTPS for domains and HTTP for localhost or IP literals; explicit HTTP/HTTPS is preserved. The address bar offers up to 20 file candidates matched against complete project-relative paths, accepting forward/backslashes and mixed separators. Selecting a candidate opens that file; Enter without a selection opens a file only when its complete path and filename exist, regardless of suffix, otherwise it treats the input as a web address. Partial matches never implicitly select a file. Arrow keys select, Enter confirms and Escape dismisses. Small projects filter cached metadata; larger projects use bounded file-only searches and show partial-result or failure reasons. Matching does not change the file-tree filter, URL or navigation history. Files must stay within the signed project root, including absolute paths and local file URLs. Web previews retain sandboxing but use their normal website origins for storage/authentication, with forms, popups, downloads, dialogs, user-authorized Storage Access API requests and fullscreen/media/clipboard-write capabilities subject to browser permissions. Cross-origin isolation and blocked top-level navigation protect the workspace; privileged viewer HTML refuses framing, while local HTML/SVG/XML retains its response-level origin sandbox. Cross-origin web-frame requests reveal only the workspace origin, not the signed path. Site X-Frame-Options/CSP, third-party-cookie rules and HTTPS/HTTP mixed-content restrictions still apply; use **Open in new window** when embedding is blocked rather than bypassing those policies. Web/Terminal frames remain mounted across tab switches. Click **Open Terminal** to start a Shell using the current Workspace session, with no extra password or Feishu approval. Merely opening a saved Workspace URL does not start a new Shell. Closing a terminal tab disconnects its view; use the terminal’s Close action to end it, or let the 30-minute disconnect timeout expire. Logging out of Workspace ends the Shells started under that session. URLs save tab targets/instance IDs, filters and layout, never terminal passwords or browser grants.

On phones, including landscape, the file/change list and content are separate full-width views: selecting a file opens its content, and the tree icon returns directly to the file/change list. Reading uses a compact toolbar and narrower line-number gutters; the repeated page title and path are hidden, while full paths remain available in the list and tab tooltips. The file tab strip and content toolbar are hidden in list mode, without discarding opened tabs or their reading positions.

The tree icon beside Back in the mobile content toolbar and clicking the top-right Files icon while already in Files return directly to the current file/change list, without stepping through history or closing tabs. The tree icon matches the file-list toolbar, and the top-right Files switch keeps its folder icon. Directory rows in both trees show only an expand arrow, without folder icons; same-level names align. Mouse clicks do not draw a directory focus frame; keyboard focus stays inside the row. Directory toggles prevent incidental text selection, while filenames remain selectable for copying; drag-selecting a filename does not open the file. Expanding and collapsing keep the directory row in place while changing its children below; any temporary bottom space needed to avoid a scroll jump is released when scrolling up or expanding. Thin vertical hierarchy guides appear for hovered folders, while the current file's ancestor guides remain visible. They follow file and Diff tabs across cached, lazy-loaded and filtered trees, even when filtering hides the current file, without changing indentation or taking layout space. Hover and selection backgrounds span the full tree row without moving icons or filenames. Current-file rows use stronger blue highlights, while hierarchy guides remain visible above them. Desktop tree rows use a compact 26-pixel height with slim chevrons; mobile rows retain larger touch targets. File and Diff trees, tabs and address suggestions share compact, standalone SVG symbols without a common background. Shell uses a dollar prompt, HTML uses an HTML5 outline, and other types retain their own recognizable shapes; colors adapt to light and dark themes without runtime fonts or an icon-library dependency. C/C++ source aliases (`.c`, `.cc`, `.cpp`, `.cxx`) share one symbol; headers (`.h`, `.hh`, `.hpp`, `.hxx`) use a related but distinct symbol. Python, TypeScript, JavaScript, JSON and Markdown variants also share their language icon. CMake (`CMakeLists.txt`, `.cmake`), Make (`Makefile`, `GNUmakefile`, `.mk`, `.mak`), GN (`.gn`, `.gni`), Ninja (`.ninja`) and Bazel (`BUILD`, `WORKSPACE`, `MODULE.bazel`, `.bzl`) have dedicated build icons. License/COPYING, `AGENTS.md` and README files have separate scales, robot and book symbols; case-insensitive special filenames take precedence over generic extensions, including localized README files. Git-ignored files and directories appear gray but remain browsable, including filtered results; tracked files and explicitly re-included paths are not marked ignored. The file tree also shows Git status only for changed files (U/M/A/D/R and conflicts), and a count of changed files inside directories. Changed files show green added/red removed line counts before the rightmost Git status badge; directory counts also stay at the trailing edge. Smaller text and naturally sized badges keep the columns compact without padding for the widest count; directories sum all descendant counts, independent of filtering and pagination. Counts use net HEAD-to-worktree changes, including untracked text files, without double-counting staged edits. Binary or unreadable/oversized untracked files show a dash; tooltips explain unavailable counts or partial directory totals. Changed-file previews provide a View changes action that opens the corresponding Diff, preserving rename metadata. Refresh rereads status; Git status failures show their reason without blocking file browsing. Reopening a tab restores its reading position, and browser Back from the list returns to the detail view.

Open **Workspace** after the status in a Turn Preview header (for example, **Completed · Workspace**) to open that task’s Git changes list directly. Loading the conversation in the background does not replace the file panel or clear the list and its count. Choose **Chat** to see the conversation. Directory previews still start in the file list. Opening a page never starts an Agent or Shell.

Workspace and Terminal use the same password setting: **`/settings` > Advanced > Workspace / Terminal Password** (`terminal.password` in the Profile YAML). Changes apply to both after a safe restart. The Workspace login covers Tasks, Chat and the embedded terminal; the terminal opened from a Feishu command card retains its standalone password flow. If the value is omitted or still the public default `123456`, Workspace automatically signs in on any reachable address, including LAN and public addresses. **Anyone who can reach a passwordless Workspace can read and control its tasks and, when Terminal is enabled, run a Shell with the host user’s privileges.** Use a strong custom password and HTTPS before exposing it. If you previously used `AGENT_BOT_WORKSPACE_PASSWORD`, set a custom shared password before restarting; the old variable is no longer read. Signed file links still work without signing in. With access to **Tasks**, you can browse by project, search and view archived tasks.

Selecting a task does not change the current Feishu task. The chat shows paged history on the current branch and updates through one page-level SSE connection; reconnecting reloads the current snapshot. User bubbles and Agent replies do not repeat speaker labels. Commentary stays in chronological order with the execution groups. A recorded reasoning summary serves as the group title. Reasoning without a summary uses **Reasoning**; consecutive tools without associated reasoning appear under **Tool execution**. Groups start collapsed; expanding a group loads its saved reasoning, and opening a tool loads its command and output. Live updates preserve open groups. Chat displays saved image attachments and Agent Markdown images inline. In both Workspace chat and Turn Preview, images keep their original size when they fit. Larger images scale down proportionally to the available width and to a height of at most 60% of the viewport or 720 pixels, whichever is smaller. Chat images from disk require the Workspace session and stay within the task directory or, for attachments, the Feishu image cache. External images are not fetched automatically; missing or unavailable images show a placeholder. Markdown table cells wrap to fit the chat pane; tables with too many columns scroll independently. The composer starts at one line and grows as text wraps or Enter inserts a newline, then scrolls internally at a viewport-based limit. Stop, Queue, and Send are icon buttons beside the text field inside the same rounded border. When reading older messages, a round down-arrow above the composer jumps to the latest messages without taking space away from the conversation. In **Chat**, use **Send** to start a turn, **Steer** to add a message during execution, **Queue** to defer it, and **Stop** to interrupt the displayed turn without clearing the queue. Sending uses the original Feishu chat or topic; approvals still happen there. Interrupted submissions are not automatically resent. Use **Check status** before retrying an uncertain submission.

Every task has an independent file panel, including two tasks in the same project. Switching restores its tabs and reading positions without closing background terminals. Task URLs contain only the selected task, a chat reading anchor and that task’s recoverable file-panel state. Tree expansion, loaded directory pages and scrolling stay in local browser storage; draft text stays in the current browser tab. Local Markdown links open existing file tabs; execution-summary links show the **current** Git diff, not a historical file version.

Both trees preload small projects and otherwise load direct children on expansion. Large directories fetch subsequent 100-item pages automatically when scrolling near the end, without a Load More button; loading errors remain visible and offer Retry. Click a file to open its content, or switch to **Uncommitted** to inspect modified, staged, untracked, deleted and renamed files. Diff supports **All changes** (HEAD to worktree), **Staged** (HEAD to index), and **Unstaged** (index to worktree); a file appears once even when staged and unstaged edits cancel out. File and Diff tabs are separate and reuse loaded content when selected, retaining reading positions and preview controls without another request. Content is reread on first open, refresh or a change of Diff scope; closing a tab releases its cached content. **Refresh** reloads the list and current tab while restoring expanded directories. On smaller screens, switch between Tasks, Chat and Files without closing file tabs.

Workspace links grant read-only access to the selected directory and its descendants: keep them private, including when sharing Turn Preview links. Paths and symlinks cannot escape that directory, Git internals are excluded, and HTML opens as inert source. File browsing provides no editing, staging or commits. The signature alone does not grant terminal access. Text previews are limited to 2 MiB or 10000 lines. Complete Diff versions have the same limit, with at most 20000 merged rows; changed patches are limited to 1 MiB or 10000 lines. Exceeding a Diff limit reports an error instead of silently hiding file context. Raw downloads retain the complete file. Git failures and non-Git projects are reported separately from clean repositories.

### Interactive browser terminal

With terminal text selected, **Ctrl+C** copies without interrupting the command; without a selection it still interrupts. **Ctrl+V** pastes through the browser's native clipboard events, including on HTTP deployments, and preserves xterm's newline and bracketed-paste handling. **Cmd+C / Cmd+V** remain available on macOS. The toolbar's **Ctrl+C** button always interrupts.

The **Terminal** field on management cards shows the 8-character token from that terminal's recovery URL (`/terminal/<token>`), preserving case. It stays the same across reconnects; terminals created from the same command have different tokens. Internal IDs and browser credentials remain separate.

For the standalone terminal opened from a Feishu command card, enter the terminal password to connect; no Feishu approval is required. The default is **`123456`** when `terminal.password` is absent. The owner can change it in **`/settings` > Advanced > Workspace / Terminal Password**, then safely restart to activate it. Saved passwords are not displayed in cards; leaving the field blank keeps the current password. Use a strong password before exposing the terminal to other devices. Passwords grant full host-user Shell access and are stored in the local Profile YAML.

The password page points to `/setting` (an abbreviation of `/settings`) > Advanced > Workspace / Terminal Password. While the effective password is still `123456`, it prefills that default and automatically connects after a visible five-second countdown. Editing the field, connecting manually, hiding/leaving the page or going offline cancels the countdown. Custom passwords are never prefilled or sent to the page and require manual login. Saved browser sessions and running-Shell recovery connect without waiting.

A **terminal management card** is sent to the original command conversation/topic, never redirected to private chat. Only the configured owner may close or refresh it. Reopen automatically restores a running Shell without another password, revoking the old tab's access and replaying its output. Keep recovery links private: anyone holding one can reconnect while that Shell is running. An unstarted Shell still requires the password. Close and Refresh work without the webpage. Running Shells can reconnect while safe restart waits; first-start Shells cannot. Ended or pre-restart Shells cannot be recovered. Open Terminal on the original command card creates a new Shell.

Refresh/reconnect restores terminal output without sending historical device-query responses back to the Shell, preventing stray input such as `?1;2c`. Initial startup and live queries still receive normal responses.

On mobile, the connected terminal uses a compact toolbar without the repeated page title. Long directories are ellipsized, while connection errors remain fully visible and all three action buttons remain accessible.

Restoring network connectivity automatically resumes the existing browser session. Reconnect reuses its credentials, without resending the password or creating another Shell. Expiry or closure stops recovery; only creating or first starting a Shell requires the password. Failed password attempts are rate-limited.

Feishu `!` command cards offer **Open Terminal**. Enter the password and connect to start a **separate Shell in the card's working directory**: it never replays, attaches to, or stops the original command. Commands run as the Agent Bot host's OS user, not in the Agent sandbox.

xterm.js supports continuous input, ANSI colors, Ctrl+C, resize, and refresh/reconnect in the same browser tab. Windows uses ConPTY/PowerShell (preferring `pwsh`); macOS/Linux use a Unix PTY with the user's Shell. Input highlighting depends on the Shell and plugins such as PSReadLine. Up to three sessions may be open. Close Terminal ends the Shell immediately; its tooltip and confirmation contain the lifecycle help instead of a permanent page footer. Closing a tab starts a thirty-minute disconnect timeout; successfully reconnecting in time cancels it and restarts the thirty-minute idle timeout, but background output does not extend the disconnect deadline. A connected foreground page prevents idle closure. Hiding it starts the thirty-minute input/output idle timeout; input/output resets that timeout. Background idle and disconnect timeouts are independent: either can close the Shell. Sessions expire after eight hours total and do not survive Agent Bot restart. Detached background processes may outlive the Shell.

Terminal links share **the exact Preview protocol, host, port and base path**. Command and management-card links both use `/terminal/<8-character-token>`; the server selects new-shell or recovery behavior from the token. Tokens are URL-safe and case-sensitive. Command links only locate jobs and require password login; recovery links authorize reattachment to a running Shell and must be kept private. Command links remain valid after restart, while recovery links expire with their Shell. Only this terminal link format is supported. They reuse `fileViewer` network selection and `publicBaseUrl`; no separate terminal address or port is needed. HTTP Preview deployments also support terminals: use only trusted networks and configure HTTPS for untrusted/Internet access, since passwords and terminal traffic are otherwise unencrypted. Preview remains read-only and cannot bypass terminal password verification. See [terminal configuration](docs/technical-reference.md#interactive-browser-terminal). Set `terminal.enabled: false` to disable; disabling Preview also disables terminals. Safe restart waits for active terminals and temporarily blocks new ones.

## Configuration And Data

Agent Bot keeps user-owned files outside the repository:

| Path                       | Purpose                     |
| -------------------------- | --------------------------- |
| `~/.agent-bot/config.yaml` | Agent Bot configuration     |
| `~/.agent-bot/.env`        | Feishu credentials          |
| `~/.agent-bot/data/`       | Task data and cached inputs |
| `~/.agent-bot/logs/`       | Daily runtime logs          |

Set `AGENT_BOT_HOME` to use another user-data directory. See [config.example.yaml](config.example.yaml) for configuration examples.

Local non-image files and directories referenced in Agent replies become signed, read-only viewer links for source code, Markdown, logs, PDFs, common media files, or downward directory browsing. By default, links open only on the computer running Agent Bot. Setting `fileViewer.host` to `0.0.0.0` automatically selects a LAN address in wired, Wi-Fi, other physical, then VPN order. Use `fileViewer.publicBaseUrl` to override that address for a domain, HTTPS reverse proxy, or port mapping.

TraeX model-capacity queue notifications appear on the existing thinking card and Turn Preview, including the position when the upstream provides one. Each queue episode also has an in-place timeline entry, like context compaction: position updates replace the same entry, dequeue retains the wait duration when recorded timestamps are available, and stopped/disconnected Turns do not falsely claim work resumed. Context-compaction queueing is labeled separately. The header hint clears on dequeue, new model output, or Turn settlement; queue state is saved for Preview and only state/position transitions are logged. Codex and ACP Agents that do not send this optional extension keep their existing behavior. Model queueing is separate from queued user Prompts.

Context-compaction and model-queue entries are system notices, not model commentary. Thinking cards and Turn Preview display them as Markdown blockquotes; they do not use the commentary slots reserved during card pagination or snapshot trimming, but still count toward overall card size. Saved records use the same display. Preview user steering keeps ordinary Markdown with a user icon, not an automatic blockquote.

While queued, the timeline notice shows elapsed waiting time from the first recorded queue event, refreshed whenever the thinking card updates (normally every three seconds) and every second by Turn Preview's existing local clock. Position changes do not reset the timer. Dequeue saves the final wait duration so it stays fixed on later updates and history replay. These clocks do not poll the Agent or write timer events; older records without a start timestamp do not invent a duration.

TraeX background task notifications show the reported status, task ID, summary or Shell exit code when available. When a notification starts its own Turn, one **Background task notification** card displays the result and the Agent's follow-up answer together, in the task's original conversation or topic. The original Turn is unchanged. User instructions never steer a standalone notification Turn: while it occupies the runtime, instructions and attachments enter the persistent Prompt queue and later run on a normal thinking card. Notices arriving during a regular prompted Turn appear in its existing thinking card, which still accepts user steering, and its final reply is still separate. Oversized answers are available in Turn Preview; if Preview is unavailable, the remainder is sent separately in the same conversation or topic. The card does not read or expose the notification’s output-file path or full log.

Relative file links in Feishu answers and thinking cards, such as `outputs/report.md`, resolve from the Turn’s saved project directory before conversion to signed viewer URLs. Windows and POSIX paths, encoded spaces, and line references are supported. Unavailable resolved files fall back to path text; web links, images, and code remain unchanged.

`/status` cards also include **Preview** beside Refresh and Stop/Switch. It opens the active Turn, or the latest Turn when idle, and updates its target when you refresh the card. For external tasks not yet recorded by Agent Bot, opening Preview loads the selected Turn from the Agent and caches its full execution details. Read failures can be retried by refreshing the page. The button is hidden if there is no Turn, no supported history reader, or the file viewer is unavailable. Viewing another task’s status does not switch or take over that task.

All Feishu cards and final answers share one outbound image pipeline for sending, replying and updating. Local Markdown images become previewable Feishu images, with unchanged uploads reused across cards and refreshes. Missing files or upload failures fall back to readable text without blocking the card. Code examples, existing Feishu image keys and button callback data remain unchanged; individual cards do not need image-processing flags.

Progress cards include a `Preview` button that opens the saved Turn timeline in a compact, mobile-friendly browser view. Reasoning panels use the content title as their collapsed header and show the text directly on expansion. Tool blocks have a single collapse level and start collapsed with a meaningful one-line command summary, a compact duration (`58s` or `2:32`), and completion status. Expanding a block shows the full command prefixed by `$`, followed directly by its results, images, and changed files. Identical output/error logs appear once. Running Turns update live by patching changed sections in place, preserving expanded or collapsed steps, scroll positions, and unchanged image elements instead of reloading them. Token and other metadata updates do not replace the timeline. Collapsed tool steps and the file-change summary initially contain only their headers; commands, logs, images, and file lists are fetched on expansion. Reopening reuses loaded content, and live updates refresh only expanded details whose content changed. Failed loads offer Retry. Finished Turns do not open a live SSE connection. The waiting-for-progress placeholder is hidden once a response or other visible progress is available, and is never shown for finished Turns. Click a changed file in either list to open its current Git diff when available, or the ordinary file preview otherwise; tracked deletions can also be inspected. In the standalone Git diff preview, the up/down arrows in the header jump to the previous/next contiguous change block, center it when possible, and preserve horizontal scrolling. Each jump is recorded in the URL and browser history. Turn previews use the same signed viewer address and access rules as local file links. Beside Final answer, download and copy icons export the original Markdown (including formatting, code blocks, and unchanged link targets), not the rendered HTML. Download saves a UTF-8 `.md` file; Copy uses the clipboard with a fallback for HTTP/LAN previews and shows success or failure feedback. Both work on completed pages and when the final answer arrives live.

Opening `/turn <ID or index>` or Preview for an imported summary loads that Turn's execution details from its original Agent session and caches the result. Only summary pages and the selected Turn's full record are requested, never the entire full history; source tasks are not resumed or interrupted. Read failures show their reason separately from the Turn's execution status; reopen the details or refresh Preview to retry. Existing detailed snapshots remain unchanged, and unavailable historical timing or token data is not estimated.

Turn Preview highlights fenced code blocks in common languages such as JavaScript/TypeScript, Python, Shell/PowerShell, JSON/YAML, SQL, HTML/CSS, Go, Rust, Java, and C/C++. Colors follow the system light/dark theme. Specify the language after the opening fence; unknown, unspecified, or oversized blocks stay as complete plain text. Inline code and tool logs keep their existing appearance.

Turn Preview retains complete recorded execution content without repeatedly saving the whole Turn to the database. Live previews update incrementally; collapsed tools load their full details when opened. Back up the entire Profile data directory to keep execution records as well as task metadata. Existing saved history remains readable.

When the local file viewer is enabled, each path in a thinking card's trailing file-change list links to a signed Git diff preview, including tracked deletions. Added files and files without an available diff open their ordinary preview. Project-relative labels, external absolute paths, and addition/deletion counts are unchanged; unavailable viewer links remain plain text.

Large recorded Turns replay in batches without blocking other requests for the entire load. A bounded, short-lived memory cache reuses summary checkpoints on reopening, and live updates resume from the page's checkpoint instead of replaying the same history again. Full logs remain available on expansion; caching does not discard saved execution content.

Mermaid diagrams in Turn Preview and Markdown file previews have **Preview / Source** controls and default to Preview. Use a `mermaid` fenced code block with `flowchart` or `graph` syntax (`flowchart` fences are also accepted). Your mode selection survives live updates; invalid or incomplete diagrams fall back to source. Rendering runs locally in your browser, without sending diagram content to an external service. Diagrams scale down to the available width by default without enlarging small diagrams. On phones, the preview is capped at roughly half the screen height; scroll vertically for long flows. Use **Actual size / Fit** to inspect details or return to the fitted view. Live updates preserve this choice.

The compact Turn Preview header uses dot-separated values, keeps the duration label, and abbreviates token counts with K, M, and B units. It wraps to fit narrow screens. Prompt, Commentary, and result text use a regular weight and a slightly larger font than tool calls. Tool commands and outputs preserve line breaks and indentation; long lines scroll horizontally within the tool block without wrapping. Commands and results share one scroll area capped at 30 lines in height. The page reserves space for classic vertical scrollbars so expanding or collapsing tools does not shift the header or timeline horizontally. Thin, subtle scrollbars have no arrow buttons. On desktop they appear on hover or keyboard focus; on touch devices they are hidden while gesture scrolling remains available.

Tool blocks have a subtle outline. Horizontal separators appear after the Prompt, before the file-change summary, and before the answer, with no separator after the final answer. The file-change summary starts collapsed, shows the file count, and preserves your expanded state during live updates. Both file lists show project files as relative paths and files outside the project as absolute paths.

When an App Server reports only `Read` or `Grep` as the command, available action metadata supplies the file path or search query and scope in both the summary and expanded command. Complete commands remain unchanged, and missing targets are not guessed; previously saved previews are not backfilled.

Tool titles start with the same status icons as the thinking card: an hourglass while running, a check mark on success, or a cross on failure. Running blocks have an accent border. Header summaries omit shell line-continuation markers while preserving file paths and the full expanded command. Durations remain hidden at zero seconds. The expanded footer shows the execution status, start time, duration, and result character count outside the scroll area; running durations update live in both the header and footer.

Command approval cards use a short heading and show the reason first, with the command in a collapsed panel instead of repeating it as a long bold title. The summary omits recognized shell wrappers, but the expanded command retains them. Oversized commands and reasons show an explicit truncation notice; check the complete original command in Turn Preview before authorizing. The four approval actions and their permission scope are unchanged. Preview remains read-only and preserves command expansion and scroll position during live updates.

TraeX plan-mode confirmations follow the task permission setting: **auto** automatically approves entering Plan mode and approving the plan, while **confirm** shows the plan with `Approve Plan` (or `Enter Plan Mode`), `Reject`, and `Cancel Request` actions. Requests and decisions remain in the card history and live Preview; automatic decisions are labeled as automatic, not as a user click. Approval continues implementation in the same task and on the same progress card when TraeX ends its planning turn. Explicit user instructions to discuss or plan only still apply. If TraeX has already entered Plan mode, Agent Bot verifies completion instead of showing a false approval failure. Otherwise, failed automatic confirmation is reported with manual controls. Preview remains read-only. Cancelling a confirmation is not the same as stopping the task, and waiting turns still block safe restart. Notifications missed by an older running version are not automatically replayed.

Changed-file links in Turn Preview's file summary and tool details open the complete current file with inline Git changes when available: unchanged lines remain visible, additions are green, and removed lines are inserted in red at their original positions, with old/new line numbers and current-file line anchors. The diff is read only when opening the file and compares the current worktree (including staged changes) with `HEAD`, not the historical Turn. Existing text files also support decoded GBK/UTF-16 versions and encoding changes. Tracked deletions remain viewable; View File opens the ordinary preview. Refreshing rereads the diff. On first open without a line anchor, the earliest changed line is centered in the viewport; explicit line links and browser-restored reading positions on reload or Back/Forward take precedence. New files, including staged additions and files before the first commit, open the file itself rather than an all-added Diff. Clean files, non-Git directories, binary files, unavailable Git, oversized diffs/files and files changing during the read fall back to the ordinary viewer when the file exists. Returning to Turn Preview or reloading the same history entry preserves file-list, tool and reasoning expansion states; only expanded details load again, and cached-page returns resume live updates. Other file links, raw/download responses and ordinary live previews are unchanged.

Local images in Turn Preview Prompts, Commentary, and results load through signed file URLs, including live updates. Relative image paths resolve from the task's project directory.

Attached images from initial and appended user messages are saved with the Turn snapshot and displayed through signed file URLs, including SSE updates and reopening after a restart. Missing cached files show an unavailable placeholder. Older snapshots that never recorded attachment paths cannot restore those images automatically.

The Turn Preview header shows **Processing** during both normal processing and tool execution; tool details and other status labels are unchanged.

The header hides compaction statistics and shows **Context** in tokens immediately before **Model calls** (before the tool count when model calls are unavailable) using the Agent's latest reported context size for that Turn, not cumulative token consumption or the model's capacity. It updates in place, including decreases after compaction when reported; hover for the exact count. Historical Turns show their saved value. Missing or invalid values stay hidden, without estimating from other token counts or fetching history.

Turn Preview shows the Provider before the model recorded for each Turn, without a visible Provider prefix. Changing settings affects subsequent Turns, not the running Turn or earlier Turns. Older snapshots without a recorded Provider leave it hidden rather than using the task's current settings.

The header also shows **Model calls** for the Turn, counting effective token-usage updates: the first positive usage report counts once, and subsequent cumulative increases count once each. Total tokens including cache take precedence, with non-cached usage as a fallback. Duplicate, regressing, invalid, and context-only updates do not add calls. Counts update in place and persist across restarts; Feishu thinking cards are unchanged. Saved Preview events can reconstruct the count during normal replay, but incomplete old snapshots or Agents without usage reports leave it hidden; no additional Agent history or rollout scan is performed.

When reported by the Agent, Turn Preview shows this Turn's total tokens (input plus output, including cached input) alongside the existing non-cached count. The separate cache-hit token count is hidden; underlying token accounting is unchanged. Values update live, use compact units, and show exact counts on hover. Duplicate usage notifications are not counted twice. Missing breakdowns and older snapshots are not estimated or backfilled from task history; Feishu card token counts keep their existing calculation.

Markdown previews keep table cells at their content width. Wide tables scroll horizontally within the preview instead of squeezing columns on narrow screens, and live updates preserve each table's horizontal scroll position.

Local links in rendered Markdown open signed viewer pages for the referenced files or directories. Relative paths resolve from the Markdown file's directory; absolute paths, `file://` URLs, and line references are supported, and local images load through the same read-only service. Web links and the original code view are unchanged. Sharing a Markdown viewer link also gives its readers access to the local paths referenced in that document, so only share trusted documents.

HTML files (`.html` and `.htm`) open in preview mode with a code toggle, line anchors, and live updates. Self-contained HTML can use inline styles, inline scripts, and embedded media inside an isolated frame. External resources, relative local assets, network requests, forms, and access to the outer viewer are not enabled. The rendered document is complete; only the code view is limited to the first 2 MiB.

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

If App Server ignores the requested Provider/model, Agent Bot reports the requested and actual settings and verifies restoration on the same thread. It never forks to bypass an upstream limitation. Provider switching releases and resumes only the selected task, preserving existing history while other tasks keep running; only verified empty tasks may receive a new remote thread ID. It does not restart the shared App Server. If the selected task cannot unload, Agent Bot reports the failure and attempts to restore its previous settings. Settings pages can load saved task metadata without first resuming a broken old Provider; ordinary resume/reconnect verifies thread identity and known Provider before allowing a new Turn. Permanent authentication failures are not automatically retried by Agent Bot.

Agent processes inherit ordinary parent-process variables and their explicit `agents.<name>.env` settings. Before starting an Agent, Agent Bot removes inherited `FEISHU_*` credentials and internal `AGENT_BOT_*` state, then provides only namespaced, non-secret Profile and Lark identity context. `FEISHU_APP_SECRET` is never forwarded to an Agent process.

At startup, Agent Bot also reads each Codex Agent's `CODEX_HOME/.env` (default: `~/.codex/.env`) for Provider model discovery and the Codex process. You do not need to duplicate those keys in Agent Bot's `.env`. Existing environment values and explicit Agent settings take precedence. Safely restart Agent Bot after editing the file.

By default, `feishu.respondToOwnerOnly: true` accepts only messages and card actions from the bot owner identified by `feishu.userOpenId`; other users are ignored before any processing reaction is added. Set it to `false` to allow collaborators. When enabled without an owner Open ID, all Feishu user input is ignored until the owner is configured.

Agent Bot responds to ordinary owner messages in groups containing the bot. Set `feishu.respondToAllGroupMessages` to `false` to additionally require the owner to @ the bot in groups; private chats are unchanged. Initialization requests the manually published all-group-message permission only when this option is enabled. After changing it from `false` to `true`, rerun `agentbot init` and complete the final permission step.

Thinking cards, execution details and activity-history cards use only the grouped layout: auxiliary Commentary and user steering remain visible, while each execution group shows only its latest native reasoning and expands to reveal complete tool commands and results. Common PowerShell, zsh, bash, and sh launcher prefixes are omitted from the displayed commands. A failed tool remains marked inside its own tool panel but does not turn the complete execution group red or give the group a failure icon. Execution groups start collapsed and keep stable component identities so a group manually opened in Feishu stays open across card updates. When an Agent reports context compaction, the card shows the live compaction state as a system activity without a fixed Agent name, including elapsed time, before/after context token counts, executed Turn count, and rollout disk usage when available. On long turns, pagination measures the fully rendered card content instead of using fixed message or tool counts. The retired layout option is ignored in existing configuration; saved history and web Preview are unchanged.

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
- **Feishu permissions are incomplete:** rerun `agentbot init` and follow the displayed authorization steps
- **An Agent cannot start:** run `codex login status` or `traex login status` as the same operating-system user that runs Agent Bot, then rerun `agentbot init` to check its version
- **You only need local testing:** run `agentbot init --skip-feishu`, then run `agentbot console`
- **A safe restart keeps waiting:** inspect active tasks with `agentbot task list --status running`

## More Documentation

- [Technical Reference](docs/technical-reference.md): configuration, permissions, routing, persistence, recovery, and runtime behavior
- [Example Configuration](config.example.yaml)
- [Changelog](CHANGELOG.md)
- [Agent Development Guide](https://github.com/keyou/agent-bot/blob/master/AGENTS.md)
