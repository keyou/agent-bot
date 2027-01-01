# Changelog

All notable changes to Agent Bot are documented in this file.

The project follows [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.1.29-alpha.16] - 2027-01-01

### 中文

- 桌面版可扫码配对局域网电脑，服务重启、证书续签或更新设备地址后仍可使用原配对。
- 桌面版新建任务时可选择本机或已授权的远程设备，分别使用各自的项目、模型和终端。
- 桌面版默认共用 CLI 的任务和设置，也能连接尚未升级的本机服务。
- 点击工作台右上角的「登录」即可在浏览器中登录，当前草稿会保留。
- HTML 预览可加载项目和页面目录下的本地图片、样式与脚本，同时保持沙箱隔离。

### English

- Pair a LAN computer by QR code and keep the pairing across restarts, certificate renewals and address updates.
- Choose a local or authorized remote device for each new desktop task, with its own projects, models and terminals.
- Desktop shares the CLI's local tasks and settings by default and can connect to older local services.
- Sign in from the top right of the desktop Workspace without losing your draft.
- HTML previews can load local images, styles and scripts from the project and page directories inside the sandbox.

### Technical

- Added optional task creation lookup and activity IDs, native desktop sessions in cloud schema 13, and independent Electron builds.
- Desktop sessions can be revoked separately from the web security center.

## [0.1.29-alpha.15] - 2026-12-29

### 中文

- 任务执行中也能修改提问，点击「停止并重发」即可从该轮之前重新开始。
- 大型 Markdown 文件随滚动分段加载，往回翻时也能保持阅读位置。
- 主动停止后，工作台会提醒 Agent 不要在下一轮继续已取消的工作。
- 可以在工作台接手被占用的会话，也可以释放空闲的 Codex 会话给其他客户端。
- 新任务会用第一条消息自动命名，手动设置的标题保持不变。

### English

- Edit a prompt while a task is running and choose **Stop and resend** to restart from before that turn.
- Large Markdown previews load as you scroll and keep your place when you scroll back.
- After you stop a turn, Agent Bot reminds the agent not to resume the cancelled work on its own.
- Take over a busy session in Workspace or release an idle Codex session for another client.
- New tasks take their title from the first message without replacing names you set yourself.

## [0.1.29-alpha.14] - 2026-12-28

### 中文

- 使用 OpenCode 等支持分支的 ACP Agent 时，可从最后一轮已完成的回答创建分支，保留原对话。
- 聊天和预览里的中英文文字图不再错位，手机上也能看清箭头和连线。

### English

- With OpenCode and other ACP agents that support branching, fork the last completed reply without changing the original conversation.
- Arrows and lines in mixed Chinese and English text diagrams stay aligned in chat and previews, including on phones.

## [0.1.29-alpha.13] - 2026-12-28

### 中文

- 在工作台选择 Antigravity 等 ACP Agent 新建任务，重启后可继续支持恢复的会话。
- 更新失败时优先从本机备份恢复旧版，自动重连原来的飞书和工作台。
- 运行 `agentbot init` 即可使用本机工作台，无需登录或配置飞书。
- 在头像菜单给设备改名，离线时也能在同一浏览器里认出它。
- 从在线工作台切回本机时，在新标签页核对设备并恢复任务，原页面保留。

### English

- Chat with Antigravity and other ACP agents in Workspace and continue supported sessions after a restart.
- Failed updates restore the local backup first and reconnect your existing Lark and Workspace access.
- Run `agentbot init` to use local Workspace without signing in or setting up Lark.
- Rename a device from the avatar menu and recognize it in the same browser even when it’s offline.
- Switch to local access in a new tab that verifies the device before restoring your task, leaving the online tab open.

## [0.1.29-alpha.12] - 2026-12-27

### 中文

- 从工作台检查和安装更新，等任务结束后再重启，无需连接飞书。
- 点击头像，在本机和在线模式之间切换，继续当前任务。
- 在工作台按天查看所有任务的使用时长、对话轮数和 Token 消耗。
- 在工作台设置中选择哪些设备可以直连这台电脑。
- 把工作台安装到桌面，下次直接打开。

### English

- Update from Workspace without Feishu. Agent Bot waits for your tasks to finish before restarting.
- Switch between local and online access from your avatar without losing your place.
- See daily run time, conversation turns and tokens across tasks in Workspace.
- Choose which devices can connect directly to this computer in Workspace settings.
- Install Workspace on your home screen for quick access.

### Technical

- Offer installation from Workspace at most weekly per browser site. Stop after installation, explicit dismissal or cancelling the browser's install dialog.

- Keep the registered service address for online Workspace and account links when the device reconnects through a different endpoint.

- Switch between local and online access to the same task in the Workspace account menu. Right-click the avatar to focus the switch. Unavailable modes explain why on hover.

- Default new Workspace listeners to `127.0.0.1` with `allowFrom: all`. Edit direct access in local Workspace settings or Feishu `/setting` without widening existing LAN configurations on upgrade.

- Insert selected Workspace skills as `$name` or `@name` references at the message cursor instead of attachment cards, preserving the typed prefix; preserve structured references when restoring drafts or copying/pasting selected text, and deselect skills when their inline references are deleted.

- Fix Workspace skill-file previews passing signed URLs as filesystem paths; open both project and user-installed skills through the existing local-file preview flow.

- Keep early TraeX usage, compaction, plan and retry events from adopting post-completion notification turns; ignore notification snapshots without replacing the requested turn's result. Hide saved, finished notification-only turns in Workspace without deleting records.
- Repair missing legacy parent links when Workspace reads history so its timeline, directory and turn count do not stop early; preserve Reset, Fork and imported-history boundaries.

- Add a built-in AgentBot option for Workspace suggestions and inline prediction. Configure Responses API providers in the active profile and select a model and reasoning effort for each feature independently.

- Select installed Codex and TraeX skills from the Workspace composer with `$`, `@`, `/skills` or the attachment menu. Preserve structured references through drafts, copy/paste, queues, schedules and edited prompts, and validate them against the current execution device and project.
- Add Workspace composer commands for skills, model, thinking, permissions, new tasks, forks, queues and help, with keyboard/mobile selection and IME-safe completion. Unknown commands require an explicit plain-text send; `/stop` and `/status` are not included.

- Workspace settings show separate device totals for next-step suggestions and inline predictions: model calls, acceptance rate, average generation time and non-cached tokens.
- Space now accepts an inline prediction immediately. Press it again within 300 ms to type a single space instead.

## [0.1.29-alpha.11] - 2026-12-25

- `agentbot task file` now returns the Feishu message ID and supports `--json`. After a Workspace turn, it sends only to a single unambiguous Feishu binding and no longer reports success without a receipt.
- Inspect Codex and TraeX subagent instructions, tools, file changes and replies in expandable rows under the parent task. Search results open the matching row.
- Ignore automatic TraeX background notifications after a task finishes so they no longer produce extra progress cards or replies.
- On narrow screens, swiping back to Files after browser Back restores the last open preview, including HTML files in tasks without a project directory.

## [0.1.29-alpha.10] - 2026-12-25

- Workspace now tells you whether the cloud service, the connected device or both need an update for next-step suggestions and input prediction. Unavailable features keep their settings, and local connections do not require the cloud service.
- Press Space twice within 300 ms to accept an inline prediction. A single space still types normally. On touchscreens, accepting a prediction with a long press leaves the cursor at the end of the draft.

## [0.1.29-alpha.9] - 2026-12-25

- Preview LaTeX formulas in Workspace chat, turn history and Markdown files. Open a task's first file with the explorer collapsed and remember manual changes.
- Bookmark turns, filter the timeline and switch to a compact task list. Show request speed alongside latency and keep WebRTC round-trip time with the connection details.
- Enable next-step suggestions and inline draft predictions by default. Each can use a separate model or be switched off in Workspace settings. Both use model quota and run without tools.
- Display and search imported prompts without showing HTML entities, while keeping code examples and stored messages intact.
- Start the next queued prompt without waiting for Feishu to deliver the previous answer. Safe restarts still wait for pending deliveries.

## [0.1.29-alpha.8] - 2026-12-24

- Keep Agent Bot running when an App Server closes its input pipe during startup or a request.
- Use the same Workspace search palette from the toolbar and Ctrl+P. Search files by default, use @ for tasks, projects, prompts and final answers, or > for commands. Conversation search indexes the last 30 days of active tasks in the background.
- Jump to individual turns, opt into draft suggestions, and hold Send on a narrow screen to queue a message. Open the bottom panel from a new tab.
- Show model output speed and recent connection latency in Workspace. Add lightweight timing for task switches and sidebar resizing.
- Browse TGZ archives, preview individual files with shared file icons, and switch between rendered Mermaid diagrams and source.
- Add opt-in Windows crash capture for supervised workers. ProcDump records a local triage dump on unhandled native exceptions, with optional offline stack traces from CDB.
- Add a shared anonymous Wish Wall beside the Workspace network icon. Post wishes and comments with up to three compressed images (5 MiB total), vote, mark your own wishes fulfilled and see unread administrator replies and status updates.
- Reset and edit prompts in place on supported App Server threads. Hide obsolete Reset copies from task lists and recognize idle Windows writers launched through npm.
- Split cloud and administration into the standalone `@keyou007/agent-bot-server` package. Keep local Workspace and device login in `agentbot`, and omit TypeScript sources and source maps from both packages.

## [0.1.29-alpha.7] - 2026-12-23

- Use server time for device sign-in, status checks, reconnects and logout so a computer clock that runs fast or slow no longer causes spurious HTTP 401 errors. Older clients have 15 seconds of clock tolerance, with replay protection throughout the proof lifetime.
- Accept 8 to 128 characters for email account passwords during registration, sign-in and password recovery. Existing passwords still work.

## [0.1.29-alpha.6] - 2026-12-22

- Register the local Workspace device from a single online consent tab. The local menu follows the host's registration independently of browser sign-in.
- Use the online account menu in signed-in local Workspaces, with the linked profile, device switcher, security center and invitations.

## [0.1.29-alpha.5] - 2026-12-22

- Use `agentbot login` to sign in and link the computer to the approved account, and `agentbot logout` to revoke access and sign out. Running hosts apply login, logout and device server changes immediately without restarting or interrupting tasks. These replace the separate device pairing and local key removal commands. Older device credentials can be replaced by signing in again.
- Refresh the AgentKaka sign-in and registration page, put online computers first, and separate device, security, profile and invitation views. The account and administrator pages now use the Workspace light and dark themes.
- Browse folders by clicking path segments in Workspace. Type `../`, a home-relative path or an absolute path to find files as you type. Preview a file without switching directory tabs.
- Display interactive visualizations in Workspace chat, restore the message box focus after closing an image, and highlight each file, folder or terminal tab together with its close button.
- Fix Reset and folded history for imported turns, including histories with a cancelled turn.
- Keep cache identities separate across Codex threads and Providers. Handle context compaction on third-party routes and restore verified subagent messages without rewriting the original history.

## [0.1.29-alpha.4] - 2026-12-21

- Sign in and out of the online account from the local Workspace menu without changing device registration. Local sign-in and CLI enrollment default to `https://agentkaka.com` and support a custom `connection.server`.
- Review active browser sessions and 90 days of successful logins in the cloud Workspace Security Center. Sign out a single browser without unpairing the computer or ending other logins.
- Open the registered computer's cloud Workspace from Feishu cards, falling back to the local address for unregistered devices.
- Preserve transparent Workspace icons on installed apps, browser tabs and the website.
- Serve one Workspace over a public IP and multiple domains. Newly registered devices verify a persistent server identity and reconnect through known addresses. Use `agentbot device set-server --server <origin>` if all known addresses change. This protocol change requires updating the server and client together and re-enrolling old devices once.

## [0.1.29-alpha.3] - 2026-12-21

- Keep the Workspace model menu open while browsing Providers, models, context sizes and reasoning levels. Apply only the final selection when the menu closes. Show reported model load and TraeX Bridge queue position and elapsed time.
- Route supported third-party Codex Providers through a per-session local proxy. Keep OpenAI direct and preserve the original thread and history when switching back.
- Show subagent dispatch and wait progress separately from commentary. Wait for tracked subagents before delivering the final answer.
- Add remote Workspace access through registered devices, with relay and WebRTC connections, browser sign-in, invitations, separate administration and Docker deployment tools. Public Workspace hosts must also update their web application to serve the new interface.
- Improve local Workspace navigation, session ordering, file and image previews, terminal access and installation on supported browsers.
- Report Feishu connection readiness separately from the local service. Improve startup Agent version detection, refresh local links when network addresses change, and retry messages rejected for email-like text.

## [0.1.29-alpha.2] - 2026-12-18

- Continue external TraeX sessions from Workspace, preserve paged conversation history and cancelled turns, and refuse to take over a session held by another live writer. Show the latest user prompt in external task summaries.
- Sync read replies across browsers and make unread task indicators easier to see. Show the selected reasoning level and mark the effective default directly in its menu.
- Move and select the file-preview reading caret with the keyboard, including word and document navigation. Keep the reading position when wrapping text or resizing panes.
- Open an empty file workspace on the new-tab page and collapse it when its last tab closes. Fix terminal clipping, place the add button beside terminal tabs, and add a close-panel action that ends its terminals.
- Keep the full-screen image shade above kaka and its canvases while the foreground continues rendering. Restore translucent image thumbnails and give floating execution plans the task sidebar's blurred background.
- Retry unavailable Agent quota readings, expire stale readings, and highlight available quota below 15% with a larger orange indicator.

## [0.1.29-alpha.1] - 2026-12-17

- Keep each Workspace Reset's removed turns in its own group, with independent paging and links that open the correct history.
- Refresh the Workspace task list when a reply completes even if task metadata hasn't changed. Clear the unread marker only after the reply is visible in the focused chat.

## [0.1.29-alpha.0] - 2026-12-17

- Start preparing an Agent Bot update immediately from the Feishu reminder card without interrupting active tasks or bypassing safe restart.
- Store Workspace draft stashes on the server so they can be restored from another browser. Keep temporary-task stashes in memory.
- Mark unread replies with a brighter task status dot until the reply appears in the foreground chat.
- Keep the search query and options in sync between Files and Git changes, and show initial matches without clearing the current results.
- Reference or annotate multiple selected files in one attachment. Add annotations directly from file, task, web and commit menus.
- Improve mobile pane swipes and desktop resizing, fix selection and tab closing in file previews, and show exact reasoning levels in chat.

## [0.1.28] - 2026-12-16

- Bring the `0.1.28` Alpha series to stable: temporary and multi-project Workspace tasks, external session search, draft scheduling, a tabbed terminal, and richer file and Git previews.
- Keep scheduled jobs running while a safe restart waits. Preserve task queues, show restart reasons, and only resume work when the saved turn still matches.
- Send Feishu help in two preloaded cards with command examples. Show configured Agent versions at startup and keep private chats linked without replaying earlier messages into new groups.
- Add kaka's shared Workshop, seasonal decorations and daily routines.
- Stash a Workspace draft with its attachments without sending it. Restore an individual stash from the task's composer.
- Keep search controls and matching text visible in narrow lists. Speed up inline comparisons for large diffs and move the preview caret directly to its new position.

## [0.1.28-alpha.12] - 2026-12-16

- Switch between Workspace search results and the file tree without losing the query, filters, expanded groups or scroll position.
- Highlight changed text within corresponding lines in Git and recorded diffs, including when the old lines are folded or outside the visible page.
- Align word highlights with code rows and keep copying the current word consistent with what the Workspace preview shows.

## [0.1.28-alpha.11] - 2026-12-16

- Open Feishu `/help` categories instantly in two preloaded, bordered cards. Keep common shortcuts and show arguments and examples alongside each command.
- Simplify the startup card and show versions for configured Codex and TraeX agents without displaying the current task ID.
- Save Workspace task titles immediately and sync verified Feishu group names in the background.
- Exclude trailing spaces from words selected by double-clicking in Workspace chats and previews, while preserving word-wise dragging.
- Show kaka's workshop steps and material gathering in Workspace, with seasonal decorations, gift making and holiday routines.

## [0.1.28-alpha.10] - 2026-12-15

- Put common actions at the top of Feishu's `/help` card, group the command reference into collapsible sections and add a Workspace link to startup notifications.
- Sync Workspace task title changes to the current Feishu group created by this bot. Keep the new task title and show a warning if Feishu denies the rename.
- Open the current task through a single Workspace address, preserve older links and keep sidebar navigation history separate for each task.
- Refresh Workspace and file preview themes, and let Escape dismiss quick file search without interfering with text composition.
- Set one-time schedules in Workspace five hours ahead by default. Keep relative and fixed times in sync and preserve the original trigger when editing a pending schedule.
- Add seasonal Workspace decorations and independent controls for routes and scenery. Keep kaka's home and daily routine in place when switching tasks.

## [0.1.28-alpha.9] - 2026-12-15

- Show the safe restart reason in Workspace. Pause individual blocking tasks while keeping their queues, and check the original turn before continuing interrupted work after restart or cancellation.
- Open several projects in one Workspace task and continue external Codex sessions without replaying drafts when another client holds the thread.
- Edit sent messages with their attachments and annotations, copy whole drafts between chats, and schedule a draft for a delay or a specific time.
- Preview videos and ZIP-based packages, follow links in isolated HTML previews, and compare rendered Markdown. Keep folding and reading positions when toggling Diff highlights.
- Render Mermaid diagrams in chat, remember source and Diff line wrapping, and protect pinned tabs when closing other tabs.
- Control kaka, creations, backgrounds and weather independently across browsers. Keep animations running while typing and show workshop item details on hover.

## [0.1.28-alpha.8] - 2026-12-14

- Redraw kaka’s animals, plants and equipment with rounded shapes and natural colors. The workshop uses the same art direction for future creations.

## [0.1.28-alpha.7] - 2026-12-14

- Run ten core tests per platform in CI and attach the same smoke-tested npm tarball and SHA-512 checksums to GitHub Releases.
- Let kaka create Canvas artwork in an isolated renderer, try it out before spending materials and load saved artwork on demand.
- Add illustrated workshop pieces and give placed equipment effects on irrigation, harvests, feed and rest.

## [0.1.28-alpha.6] - 2026-12-14

- Search local tasks and App Server sessions together in Workspace, including archived sessions. Read external history on demand without resuming the session or linking a Feishu chat.
- Compare staged and unstaged changes separately, select a commit range in Graph and jump between changes in a Diff.
- Reveal Workspace files in Finder or File Explorer on the host computer.
- Browse kaka's collection by date and check daily activity counts, time spent and workshop supplies.
- Limit simulated mist to early mornings in kaka’s local time. Dry and wet spells persist across sessions, with cloud cover before and after rain or snow.
- Let snow settle on Workspace edges where flakes land. Thin patches melt first, and rain clears drifts faster than sunshine.
- Keep the empty space after kaka’s status outside the home button and its drop target.
- Keep kaka’s feet on the tops of letters when walking or running, and stop at the end of the text.
- Limit kaka to two animal hatchings and one new nonliving object per day across all tasks. Animals now incubate for four hours and grow for eight more within a 48-hour lifecycle. In bad weather, animals nap more and kaka postpones outdoor chores while continuing to feed them from storage.
- Reduce Workspace traffic with incremental chat updates, compressed text responses, script revalidation and on-demand mobile history and file previews.
- Choose kaka’s App Server Agent and model independently of Workspace chats. Changes apply to the next creation.
- Make kaka’s grappling hook catch the current ledge and let the rope sag under gravity before the climb.

## [0.1.28-alpha.5] - 2026-12-13

- Create temporary Workspace tasks backed by in-memory conversation and queue storage. Clone a conversation to a different Agent or archive a task from the sidebar.
- Open an existing Feishu private chat instead of creating a group for a task already linked to the bot's private chat. Only sync new work after linking a group.
- Enable scheduled tasks on creation without a second confirmation. Keep dispatching while a safe restart is pending, and show unread failures in Workspace.
- Preview local images and follow Markdown file links across directories and drives in authenticated Workspace sessions. Shared project links remain scoped to the project directory.
- Page through large Git diffs, search using regular expressions and whole words, and preview HTML in a sandbox. Open recorded changes separately from the current working tree.
- Open kaka’s house in the Workspace header to browse and place creations. Plants grow, animals roam and objects age before returning home after 24 hours. The landscape stays behind text and pieces can travel with scrolling content.
- Give kaka local, composable actions for collecting materials, building, growing plants and borrowing Workspace objects. The pet shares progress across windows and uses gravity and live surfaces for landings.
- Let kaka follow local time for meals, tea and sleep. Choose a city in the pet settings to sync sunlight, weather, clothing and garden care across windows.
- Keep weather and activity preferences in a single settings panel.
- Search Workspace paths, project contents and changed lines. Use directory scopes, live grouped matches and reusable preview tabs. Installed packages include ripgrep with a Git fallback.

- Keep available Agent quotas side by side in the Workspace header, with per-window balances and reset times on hover or click.
- Preserve task order within Recently used and each project during live updates. Reload the page to apply the latest ranking.
- Add daily greetings and usage statistics to the new task page. The interactive AgentBot pet moves around Workspace and can show task notifications.
- Compose Workspace pet adventures from live page elements, movement, costumes, props, food, and personality. In super active mode the pet can climb text, dive through the composer, and juggle reply icons.
- Add nine Workspace pet interactions with letters, digits, buttons, and the composer. Combine local filters to animate merging droplets, ripples, and glowing waves.
- Move outgoing Workspace messages from the composer into the conversation as the chat scrolls up. Respect the system's reduced motion setting.
- Edit sent Workspace messages in place, reset the same task to before the selected turn, and rerun with the original attachments.

- Show only the current turn's TraeX plan steps in thinking cards and Turn Preview without changing the session's native task list.
- Verify completed automatic TraeX Plan mode entry in both rollout formats, including the response items written by TraeX 0.221.0 and 0.222.0-alpha.5.
- Remove task pinning from the Workspace sidebar and its context menu. Previously pinned tasks remain in their project lists and are eligible for Recently used. File tab pinning is unchanged.
- Rank Workspace's Recently used tasks by the recency and frequency of actual user messages, not by task switches or page opens.
- Add Show more to Workspace's Recently used section, with independent scrolling in a list capped at five rows.
- Preserve the Workspace task subtitle when a standalone TraeX background task notification arrives.
- Copy a Workspace chat draft with its text and attachments using Select All, then paste it into another chat in the same Workspace.

## [0.1.28-alpha.4] - 2026-12-10

- Browse local and remote Git branches in Workspace Graph, identify the default branch, and compare working-tree changes against the Git index.
- Add a resizable, tabbed terminal panel to file previews. Explicitly closing a terminal tab ends its Shell. Confirmed idle terminals no longer block safe restart, and Workspace displays pending blockers and their active prompts.
- Inherit project and execution settings in new task drafts, preserve drafts per source task, and restore queued text immediately while attachments load.
- Open annotation and reference sources at their chat excerpts or file lines, and show recorded image paths and previews in image-view tool results. Sent messages appear immediately with no send animation.
- Persist turn count, token totals, and disk usage as task metadata. Count inherited Codex rollout storage through the fork point even when the live runtime session is absent.

## [0.1.28-alpha.3] - 2026-12-09

- Browse Git history in Workspace Graph, open immutable historical file diffs, and use a commit as the working-tree comparison baseline. Search source and Diff views with selection-based queries and per-browser search history.

- Improve Workspace task and file navigation: pin and reference tasks, restore scoped file tabs, browse reset history separately, and select Agents and Providers in draft menus.

- Open Workspace directly from a Feishu progress card or with `/workspace`. Create and open a private Feishu group for a Workspace task. Sync new messages only: earlier Workspace turns and queued prompts stay local, including after a restart.

- Show inherited and current rollout storage together in context compaction notices for Forks without counting writes made to the source after the fork point.

- Split Windows CI unit tests across two runners per Node version while retaining one worker per runner and all process, render, and package checks.

## [0.1.28-alpha.2] - 2026-12-08

- Add whole-file text search to Workspace file previews, including matches beyond the preview limit. Navigate paged results, jump to source lines, and show excerpts for matches outside the rendered range.

- Show up to ten recently updated tasks per project with a five-task fallback, preserve expanded task pages on refresh, and refine task status colors, dark-mode syntax highlighting, and restored chat images.

- Show the current Turn's model and reasoning effort in the Feishu thinking card subtitle without repeating settings in the waiting message.

## [0.1.28-alpha.1] - 2026-12-07

- Load large Workspace source previews in bounded sections (up to 16 MiB), with direct line jumps, sticky line numbers, and restored reading positions. Reduce offscreen rendering in long Diff and chat views while keeping browser Find available for rendered content.

- Open chat file links in the Workspace sidebar at the linked line, including files outside the current project through session-scoped previews. Refine launchpad file browsing, pane resizing, and attachment scrolling.

- Replace the four-attachment cap with size limits: 5 MiB per upload, 12 MiB for files and images combined, and 20,000 characters for references and annotations. Apply the same limits to scheduled prompts.

- Deliver Workspace prompt copies to Feishu independently of Agent submission. Keep the original conversation routing and deduplicate delivery across retries of the same prompt.

## [0.1.28-alpha.0] - 2026-12-07

- Refine Git and recorded-patch Diff previews with neutral line-number gutters, separate insertion/replacement backgrounds, and consistent light/dark syntax colors. Keep reading-caret highlighting visible over changed code without tinting the entire row.

## [0.1.27] - 2026-12-06

- Promote 0.1.27-alpha.5 to the stable release channel.

- Bring the full Workspace experience to stable: task/chat/file panes, shared prompt queues and schedules, images and file attachments, structured references and annotations, task-scoped model controls, and turn-scoped Fork/Reset.

- Add full-file Git diffs, recorded tool-patch tabs, Markdown source/preview switching, pinned tabs, file search and navigation, responsive pane resizing, and reading-position restoration. Keep chat and tool output updates incremental and load large details on demand.

- Show model-capacity queue positions and elapsed time when reported by TraeX. Keep queue and context-compaction notices separate from model commentary, and use Agent-neutral compaction messages.

- Preserve queued image attachments and recently accepted messages across safe restarts. Persist Workspace submissions before Feishu delivery, retain deduplication and user Stop guards, and report update progress with verified installation recovery on failure.

- Use password authentication for browser terminals, recover running Shells without repeated authorization, and retain disconnected Shells for thirty minutes. Configure new macOS LaunchAgents as Standard instead of Background to avoid inherited background scheduling.

## [0.1.27-alpha.5] - 2026-12-06

- Add structured Workspace references and editable annotations for files, directories, selected lines, webpages and conversations. Preserve their source information through queued and scheduled Prompts, including reference-only submissions.

- Send selected queued messages immediately without losing attachments, moving other queue entries or changing future schedule times. Keep dispatching rows visible until their chat entries appear, preserve drafts on failure, and guard retries against duplicate submissions.

- Persist Workspace messages and progress locally before waiting for Feishu delivery. Start or steer the Agent independently of the Feishu copy, retain user-message timestamps, and reconstruct compacted execution history from the saved preview journal without mixing later continuation Turns.

- Open recorded tool patches in dedicated Diff tabs with original/new line numbers and syntax highlighting. Switch between the saved patch and current Git scopes, and toggle rendered Markdown and line-numbered source in the same tab.

- Refine Workspace navigation with pinned tabs, address-segment browsing, independent task file panels, medium-width task docking, fullscreen and file-pane expansion, preview text sizing, and improved reading-position restoration.

- Show live token usage and completed-Turn timing/usage details, improve thinking summaries and line-numbered code blocks, preserve image dimensions during loading, and streamline selection actions, keyboard shortcuts and tooltips.

## [0.1.27-alpha.4] - 2026-12-05

- Expand Workspace task workflows with deferred new-task creation, model and reasoning selection, turn-scoped Fork/Reset, shared queue editing, task metrics, and Markdown answer copy/download/share actions. Keep the original Feishu task and conversation routing intact.

- Support Workspace draft images, ordinary files and selection annotations, including attachment-only submissions. Preserve drafts across refreshes and safe restarts, retain request IDs on retries, and reject steering when its original Turn has ended.

- Manage the same Agent Bot schedules from Workspace, including recurrence, start/end windows, attachments, run history and shared queue behavior. Validate attachments before dispatch and keep the default latest-start deadline at sixty minutes.

- Stream commentary and execution groups into existing Workspace rows, preserve reading positions and expanded tools, and page large command/output/error logs on demand. Reconcile missed Turns without displaying a live tail across a history gap.

- Refresh file trees and visible previews through bounded caches and lightweight change notifications, with conservative preloading on mobile and metered connections. Add directory tabs, file/command search, embedded-terminal search shortcuts and task-directory metadata with an existing-database migration.

- Share live Markdown updates, answer export controls and readable tool-command formatting between previews. Preserve recorded file patches and reliable tool timestamps, improve syntax highlighting and code fonts, and avoid fabricating durations from zero timestamps.

- Show a compact plain-text model and reasoning line before the Agent waiting message on new thinking cards. Simplify safe-restart blockers to task titles and current Prompts, mark queued image attachments, and improve changed-file labels and local image links.

- Make CLI and Feishu updates report preparation, installation, service-readiness and rollback results. Use a SQLite-free observer on Windows, verify recorded old processes exit before replacing native modules, restore and start the previous version on failure, and preserve guarded update-recovery checkpoints without overriding user Stop.

## [0.1.27-alpha.3] - 2026-12-02

- Add previous/next change-block arrows to standalone Git diff previews. Jump without reloading, keep horizontal scrolling, and record the selected block in the URL.

## [0.1.27-alpha.2] - 2026-12-02

- Normalize Git and Workspace comparison paths through Windows short-name aliases, preserving nested-workspace boundaries and deleted-file Diff access on hosts whose temporary directory uses names such as `RUNNER~1`.

- Connect Workspace Tasks and Chat to real Agent Bot sessions with paginated branch history, one live update stream, durable request deduplication, and turn-scoped Stop. Share Workspace login with embedded terminals, close Shells when access is revoked, preserve direct-listener origins, and document the public-default-password exposure.

- Present TraeX background task notifications and follow-up answers on a dedicated, recoverable card in the original conversation or topic. Preserve the original Turn, queue user messages and attachments separately from notification Turns, and keep ordinary in-Turn steering unchanged.

- Use Agent-neutral context-compaction notices for both start and completion. Normalize saved system timeline notices for display without changing model commentary or stored history.

- Refresh model-queue elapsed time on the existing thinking-card refresh clock and the local Turn Preview clock without polling the Agent or writing timer events. Keep the original start time across position changes, freeze final duration on dequeue, and retain timestamp-free legacy behavior.

- Classify context-compaction and model-queue timeline entries separately from model commentary, including saved legacy records. Render them as Markdown blockquotes in thinking cards and Turn Preview without consuming pinned commentary slots; give Preview steer messages a user icon without quoting their content.

- Render saved user image attachments and Agent Markdown images inline in Workspace chat, with responsive sizing and session-protected local image access.

- Record model queue episodes in the thinking timeline as well as the header: update positions in place, retain known wait duration after dequeue, and distinguish stopped/disconnected work. Keep Preview incremental updates and legacy queue-event replay compatible without inventing missing timestamps.

- Show optional TraeX model-capacity queue state and positions in the existing thinking card and Turn Preview, including context-compaction queueing. Persist queue events, clear stale hints on output/settlement, and log only state/position transitions without changing Codex/ACP execution, settings, or Prompt queue behavior.

- Prevent safe restarts and updates from dropping newly received messages during notification delivery: wait for inbound handlers/card actions, recheck before shutdown and persist late handoff messages atomically with deduplication. Recover only recent, provably unprocessed messages with routing, attachment and task/Stop guards; retain existing Turn recovery and never blindly replay ambiguous work or legacy receipts.

- Preserve all attached images when manually queuing Prompts with `/queue`, `/nosteer`, or `/ns`, including persistence and later Agent execution, instead of silently submitting text-only work.

## [0.1.27-alpha.1] - 2026-11-28

- Keep Turn Preview file-list, tool and reasoning disclosure states when returning from a file/diff page or reloading the same history entry. Restore only expanded lazy details, isolate state by Turn, and resume live updates after back-forward cache restoration.

- Open changed-file links from Turn Preview summaries/tool details as full-file inline Git diffs when available: retain all unchanged context, highlight additions/deletions, and show old/new line numbers. Include staged/unstaged changes and tracked deletions, verify source/patch consistency, keep ordinary previews/downloads as fallbacks, read Git only on file open with bounded execution/output, and disable repository external diff/textconv/clean/process/fsmonitor commands.

- Show the terminal password settings shortcut, prefill the public default `123456` only while it remains configured, and connect after a cancellable five-second countdown. Keep custom passwords private, use normal server authentication, and skip the countdown for existing browser grants and running-Shell recovery.

- Reopen running browser terminals directly without another password, retaining the original Shell/output and revoking older browser access. First-start terminals still require the password; closed, expired and pre-restart terminals cannot be revived. Treat running-terminal recovery links as private credentials.
- Keep disconnected terminal Shells for thirty minutes instead of three, independently of the thirty-minute idle timeout. Move lifecycle help from the permanent page footer into the Close Terminal button tooltip and confirmation.

## [0.1.27-alpha.0] - 2026-11-22

- Generate macOS LaunchAgents with `ProcessType=Standard` instead of `Background`, avoiding background scheduling for user-requested Agent and build work. Re-register existing Profiles with `agentbot server autostart enable`, then reload the LaunchAgent after active work has finished (for example by logging out and back in); an ordinary Agent Bot restart alone does not replace an already-loaded launchd policy.

- Replace browser-terminal verification-code approvals with password login. Configure the password in owner-only Settings > Advanced or `terminal.password` (default `123456`); keep saved passwords out of cards, URLs and browser storage, rate-limit failed attempts, and retain source-conversation management cards, Shell recovery and safe-restart protections.

## [0.1.26] - 2026-11-22

- Automatically continue verified interrupted ordinary Codex/TraeX tasks after restart within a twenty-minute activity window, including non-user interruptions already marked stopped, using a persisted one-shot continuation in the original thread instead of replaying the original Prompt. Distinguish durable user Stop intent from interruption status, preserve Reset, newer-instruction and settings guards, and never resubmit ambiguous work. Duplicate status events do not extend the recovery window. Report recovery outcomes in the original conversation/topic and retain interruption explanations in cards and Preview; prevent legacy backfill from reviving durably stopped Turns.

## [0.1.25] - 2026-11-20

- Promote 0.1.25-alpha.2 to the stable release channel, including the changes from all 0.1.25 Alpha releases.
- Add confirmed one-time and Cron schedules with busy-task queueing, a 60-minute latest-start deadline, execution records, and Prompt delivery before thinking cards.
- Keep execution settings task-scoped, persist submission and cancellation boundaries, and verify uncertain recovery without replaying old instructions or duplicating final replies.
- Add owner-only global settings panels with validated, atomic configuration saves and explicit safe-restart activation.
- Unify outbound local-image handling across Feishu cards and final replies, with upload reuse and safe text fallback; use one grouped thinking-card renderer.
- Automatically upgrade legacy recent-context receipt databases without losing records, distinguish local-state errors from Feishu permissions, and preserve accepted work when receipt writes fail.
- Fix quoted/merged-forward message pairing and resource downloads, and retain minimal delayed-message diagnostics.

## [0.1.25-alpha.2] - 2026-11-19

- Automatically migrate legacy recent-context receipt tables at startup without losing records or guessing source Prompts; distinguish local-state failures from Feishu permission errors, and keep accepted tasks running if receipt persistence fails.

- Unify local image handling at the Feishu outbound boundary for all cards and final answers, including live thinking-card updates; reuse uploads, degrade unavailable images to text, and preserve code examples, native image keys and callback data without per-card opt-in flags.

- Remove the retired chronological thinking-card renderer, layout configuration and fixed-count pagination. Progress, execution-details and history cards now share grouped rendering; saved history and web Preview are unchanged.

- Add owner-only `/settings` panels with a compact Common-first layout for Profile and per-Agent defaults, response/display policies and service options, with validated atomic YAML saves, stale-card protection and explicit safe-restart activation; existing tasks and history remain unchanged.
- Keep the Agent settings page to model, reasoning and permission dropdowns, using runtime catalogs with model/effort validation and preserving existing Provider settings and unavailable current values.
- Autosave settings per component without a page Save button, protect independent edits with field revisions, and keep invalid input unsaved. Single-Agent profiles show Provider/model defaults on Common instead of an Agent selector; the public base URL remains YAML-only.

- Keep Provider/model/thinking/permission changes scoped to the selected task without changing Agent defaults or conversation history.
- Persist submission boundaries: reattach known turns, retry only proven unsubmitted requests, and show uncertain execution as unverified without replaying old instructions.
- Persist Stop across preparation, retries, continuations and restarts; retain independent queued messages and verify termination instead of assuming an interrupt succeeded.
- Keep cards, task status and Preview consistent across disconnects and late events, without duplicating final replies.
- Record minimal execution provenance and effective dispatch settings in `/turn` details; preserve logical instruction identity across authorized continuations.
- Add cross-module regression tests for settings isolation, ambiguous requests, cancellation races, scheduling, migrations, Preview and delivery deduplication.

## [0.1.25-alpha.1] - 2026-11-05

- 修复状态卡片将最终回答中的本地图片路径误当成飞书图片 key 导致发送失败：本地及外部任务的结果、执行详情复用图片上传缓存，覆盖发送、话题回复和刷新；缺失或上传失败时降级为文字，不改变普通工具日志。
- 新增第一期定时任务：通过 `/schedule` 卡片或 `agentbot schedule` 创建一次性/五段 Cron 计划，确认后绑定已有任务执行；支持编辑、暂停/恢复、立即运行、删除和执行记录，保留原会话/话题路由及任务设置。
- 调度与队列事务去重，忙时排队、不追加指令，默认错过不补跑、重叠跳过、60 分钟最晚开始；支持显式有限补跑。提交不明确时等待核实，不自动重发；兼容安全重启和现有 App Server 活跃轮次恢复。
- 定时任务实际开始时，先向原会话或话题发送原始 Prompt，再创建思考卡片；排队、恢复及方案确认续执行不重复发送，Prompt 发送失败时不提交模型并暂停已启用计划。
- 定时任务卡片分离计划详情与执行记录，计划操作与单次运行管理不再混排；改用轻量导航，刷新保留当前视图，合并重复时间信息并弱化计划 ID。

## [0.1.25-alpha.0] - 2026-10-30

- 修复合并转发聊天记录中的图片、文件下载失败：改用外层消息 ID 读取资源，同时覆盖直接转发和引用聊天记录，保留用户正文为主 Prompt。
- Fix image and file downloads in merged-forward chat records by using the container message ID, including quoted records, while keeping the user's instruction as the main Prompt.

- 统一引用消息处理：不再按类型筛选待合并消息，普通文字和纯链接也可与同一用户、同一会话的显式引用附言合并；以当前正文作为主 Prompt 和卡片标题，保留引用资源、Reaction 和旧消息引用行为。
- Unify quoted-message pairing across message types, including plain text and URLs: use the explicitly linked current instruction as the Prompt/card title, preserving reference resources, reactions, and older-quote behavior.

- Add minimal delayed-Feishu-message diagnostics: retain source timestamps and event IDs in existing audits, with one content-free warning only for newly accepted messages delayed by at least one minute. Message handling remains unchanged.

## [0.1.24] - 2026-10-24

### 中文

- 修复 Turn Preview 只有思考标题、没有正文时仍显示空折叠箭头的问题；后续收到正文才启用展开，保留实时局部更新及飞书思考卡片行为。
- 修复飞书 SDK 展平事件 ID 后，新建目录按钮因固定名称被误去重而失效的问题；创建成功后原文件浏览卡片进入新目录，不改变任务工作目录。
- 允许无轮次、分支历史或 Goal 的空会话切换 Provider：验证目标设置后更换底层线程，保留本地任务和群绑定，失败保留原会话。
- Codex 遇到特定的 Responses 续接状态失效时，在原任务中自动尝试一次空输入续接，保留历史和已完成的工具结果，不重发 Prompt/图片；尊重取消、Reset、设置变化和任务接管。
- 修复思考卡片及 Preview 重复显示同一运行警告与最终错误，实时更新移除重复项；提取结构化错误的可读信息并保留原始诊断记录。

### English

- Render title-only reasoning in Turn Preview without an empty disclosure or detail request; enable expansion when a body arrives, preserving live incremental updates and Feishu thinking cards.
- Fix folder creation being silently deduplicated by the button's fixed name after the Feishu SDK flattens event IDs; open the created directory in the same browser card without changing the task's working directory.
- Allow verified empty tasks without Turns, inherited history, or a Goal to switch Providers through a new remote thread, preserving local task/chat bindings and retaining the original on failure.
- Recover a specific Codex Responses continuation-state rejection once with empty input on the same task, preserving history and completed tool outputs without replaying the Prompt/images; honor cancellation, Reset, settings changes, and newer work.
- Deduplicate matching runtime warnings and final errors in thinking cards and Preview, including live updates; display readable structured error details while retaining original diagnostic records.

## [0.1.24-alpha.8] - 2026-10-19

### 中文

- 简化 Codex Provider 切换：要求 Codex >= 0.162.1，启动时仅为其进程设置零线程卸载延迟。切换等待目标线程实际卸载后恢复同一任务，保留完整历史及失败回退；不再重启共享 App Server，也不要求其他任务空闲。

### English

- Simplify Codex Provider switching with Codex >= 0.162.1 and a process-local zero thread-unload delay. Wait for the selected thread to unload before resuming the same task, preserving complete history and verified rollback without restarting the shared App Server or waiting for sibling tasks.

## [0.1.24-alpha.7] - 2026-10-14

### 中文

- 修复 TraeX 已进入规划模式却误报“自动同意失败”的问题：仅在核实同一轮同一次 EnterPlanMode 成功结果后消除误报，保留审批记录；未确认成功时仍提示手动处理，不改变方案批准后的继续执行逻辑。

- 安全重启卡片逐个显示阻塞终端的 token、目录、活跃/连接状态和正在执行的命令，并提供所有者专用的“结束终端”按钮。等待 Shell 实际退出后才解除阻塞，保留任务及其他终端；拒绝过期卡片操作。PowerShell 支持命令/空闲识别，其他 Shell 回退为前台进程或未知状态。

### English

- Fix false automatic-approval failures after TraeX has already entered Plan mode. Verify the matching Turn and EnterPlanMode result before resolving, retain approval history, and keep manual fallback for unverified failures without changing approved-plan continuation.

- List blocking terminals on safe-restart cards with tokens, directories, activity/connection state and current commands, plus an owner-only End Terminal action. Wait for Shell exit before clearing its blocker, leave tasks and other terminals untouched, and reject stale card actions. Track PowerShell commands/idle state; other Shells fall back to foreground processes or unknown state.

## [0.1.24-alpha.6] - 2026-10-12

### 中文

- 修复 node-pty 预编译包缺少执行权限导致的 macOS 终端启动失败；限制 Windows CI 测试并发，避免磁盘争用引起的超时。
- 命令卡片新增独立网页终端，支持连续输入、ANSI 颜色、调整尺寸、复制粘贴与断线重连。终端与 Preview 共用地址，在原会话/话题核对验证码并由所有者授权，以主机用户权限运行，不重放原命令；原始 HTML/SVG/XML 保持沙箱隔离。
- 终端管理卡支持打开、恢复、关闭和刷新；使用稳定的 8 位链接标识，丢失页面后可重新授权恢复原 Shell。支持手机授权后自动恢复连接，避免历史回放产生多余输入。断开三分钟、后台无输入输出三十分钟或总时长八小时后回收；安全重启等待活动终端关闭。
- 支持运行中预选 Provider 和模型，本轮结束后应用最后选择，待生效设置跨重启保留。切换始终保留任务 ID 和完整历史，不隐式 Fork 或替换空任务；切换失败验证回退，无法确认恢复时暂停后续消息并明确提示。设置入口不再被故障的旧 Provider 阻塞，修复默认配置并发保存、恢复/重连校验及认证失败误重试。
- 模型卡片每页最多显示 20 个模型，支持原卡片翻页，默认定位当前模型；翻页不改变任务设置，并校验 Provider 是否已切换。
- 修复转发消息附言被拆成追加消息、主 Prompt 错用转发内容的问题；附言作为主 Prompt，转发内容和附件保留为参考，避免慢 Reaction 拆散已关联消息。
- 修复新建空任务无法归档或解散群的问题：仅对确认未生成历史的任务安全释放，不读取完整历史或发送虚构消息，保留活动任务和历史保护。
- 修复 TraeX 批准方案后未继续执行的问题：在原任务、话题和思考卡片中衔接执行，保留审批记录、Reaction 与消息队列；Preview 使用同一追加日志和 SSE 连续更新，处理通知乱序、重复、取消及启动失败。
- TraeX 规划确认遵循任务权限：auto 自动同意，confirm 保留手动按钮。思考卡片和 Preview 保留自动审批记录；自动回复失败时提示并恢复手动确认，仍遵守用户仅讨论或禁止实施的明确要求。

### English

- Restore missing executable permissions on node-pty's macOS helper before opening a terminal; limit Windows CI test concurrency to avoid disk-contention timeouts.
- Add independent browser terminals to command cards, with continuous input, ANSI colors, resizing, clipboard support and reconnects. Share Preview addressing, require owner approval of a matching code in the original conversation/topic, and run as the host user without replaying the original command. Keep raw HTML/SVG/XML documents sandboxed.
- Add terminal management cards for opening, recovering, closing and refreshing the same Shell through stable eight-character links and fresh recovery approval. Recover after mobile authorization and network interruptions without replay-generated input. Reclaim terminals after three disconnected minutes, thirty minutes of background I/O inactivity, or eight hours total; safe restart waits for active terminals.
- Stage Provider/model choices during active turns and apply the latest selection afterward, preserving pending settings across restarts. Keep task IDs and complete history without implicit forks or empty-thread replacement. Verify rollback on failure and pause further messages if recovery cannot be confirmed. Keep settings accessible with a broken old Provider; fix concurrent defaults persistence, resume/reconnect verification and retries of permanent authentication failures.
- Paginate model cards at twenty models per page, opening on the current model. Update the existing card without changing task settings and guard against Provider changes while paging.
- Use the user's attached forwarding instruction as the main Prompt, retaining forwarded text and attachments as reference material. Prevent slow Reactions from splitting already-associated messages.
- Fix archive/Dismiss for new empty tasks by safely releasing only confirmed unmaterialized tasks, without full-history reads or synthetic messages, while retaining activity and history safeguards.
- Continue TraeX execution after plan approval in the original task, topic and progress card. Preserve approval history, reactions and queues; keep Preview live through one append-only journal and SSE, handling out-of-order notifications, duplicates, cancellation and startup failures.
- Honor task permissions for TraeX plan confirmations: auto accepts automatically and confirm retains manual controls. Record automatic decisions in the card and Preview, fall back to manual confirmation if the response fails, and continue respecting explicit discussion-only or no-implementation instructions.

## [0.1.24-alpha.5] - 2026-09-24

### 中文

- 修复权限切换未同步沙箱策略的问题：下一轮同时应用审批与沙箱设置，无需重启 Agent、Fork 或新建任务，并保留工作区沙箱配置。
- 修复崩溃后任务持续显示运行中的问题：核实存活写入进程，限制未确认恢复的重试时间，提示写锁冲突，不中断其他客户端任务。
- Session 列表为运行中任务提供独立 Stop 按钮，发送正常停止信号，保留任务绑定、搜索条件和分页。
- 支持 CSV 只读表格预览，支持引号内逗号与换行、空单元格，并对超大文件和格式错误给出提示。
- Markdown 文件预览支持 Mermaid/流程图，提供预览、源码及原大、适应切换，实时更新保留图表状态。
- Turn Preview 最终回答旁新增下载和复制图标，以原始 Markdown 格式导出，支持局域网 HTTP 页面的复制回退。
- 简化命令授权卡片：先显示原因，命令默认折叠，过长内容可在 Preview 查看完整原文；授权操作保持不变。
- Turn Preview 顶部显示上下文大小及按有效 Token 用量更新次数统计的模型调用次数，上下文位于模型调用前面，不再显示压缩统计；支持局部实时更新，不额外读取历史。

### English

- Apply both approval and sandbox policies on every App Server Turn start so permission switches take effect on the next Turn without an Agent restart or task replacement. Preserve workspace sandbox options and fail closed when configuration or policy validation fails.

- Show per-turn model call counts in Turn Preview headers using effective token-usage updates, with duplicate/regression filtering, cached-usage support, persisted baselines, and live metadata-only updates. Keep Feishu cards unchanged and avoid additional Agent history reads.

- Make command approval cards compact: show a short heading and the reason before a collapsed command, avoid repeated command titles, and provide the full original command in read-only Turn Preview. Keep all approval decisions and callbacks unchanged.

- Support Mermaid/flowchart diagrams in Markdown file previews using Turn Preview's local renderer, Preview/Source and Actual size/Fit controls, safe source fallback, and preserved diagram state across live file updates.

- Add download/copy icon buttons beside Turn Preview's final answer to export original UTF-8 Markdown, with clipboard fallback for HTTP/LAN pages, accessible feedback, and support for live-arriving and historical answers.

- Add a direct Stop button to running task details in `/sessions`, including the current task, other Agent Bot tasks, and external tasks. Send the normal interrupt without changing task bindings, preserve search/pagination, and keep running status until the Agent reports completion. Hide unavailable Archive actions while running to keep ten-task cards within Feishu limits.

- Preview CSV files as read-only, scrollable tables with row/column labels, safe quoted-field parsing, existing text-encoding support, bounded rendering, code/raw/download access, and preserved scroll positions on live updates.

- Fix crash recovery leaving stale tasks running: verify live Codex writers, confirm resume before replacing progress cards, report writer conflicts, and bound unconfirmed recovery retries without interrupting external or already-confirmed live work.

- Show the latest reported context token count immediately before model calls in Turn Preview headers, with live incremental updates and exact counts on hover; hide compaction statistics and leave missing context values hidden.

## [0.1.24-alpha.4] - 2026-09-23

### 中文

- 群名删除自动前缀或改成其他格式后，仍同步当前任务标题；可识别的原格式继续提取标题，不影响话题、历史任务或新建群命名。
- 移除旧 `/mode` 命令拦截及无调用方的 ACP 模式逻辑，`/mode` 按唯一前缀规则打开 `/model` 设置卡片。
- Turn Preview 工具执行期间统一显示“正在处理”，其他状态和工具详情保持不变。
- Turn Preview 顶部将 Provider 放在模型前面，移除可见的 `Provider:` 前缀。

### English

- Allow group renames without generated prefixes or a matching name format to update the current task title, while retaining title extraction for recognized names.
- Remove obsolete mode-command interception and unused ACP mode handling so `/mode` resolves to `/model` through normal unique-prefix matching.
- Keep the Turn Preview header at Processing during tool execution without changing tool details or other status labels.
- Show the recorded Provider before the model in Turn Preview metadata without a visible Provider prefix.

## [0.1.24-alpha.3] - 2026-09-23

### 中文

- Turn Preview 改用按 Profile 隔离的追加执行日志，合并数据库卡片快照写入；实时更新只传输变化内容，折叠块按需加载完整详情，保留旧历史和最终回复投递保护。备份时需同时保留数据库与 turn-previews 目录。
- 修复外部任务没有本地快照时状态卡片缺少 Preview 的问题；首次打开仅按需读取所选轮次并缓存，失败可重试，不绑定、恢复或接管源任务。
- 每轮记录并显示模型与 Provider，切换只影响后续轮次；精简 Token 元数据展示，底层缓存统计不变。
- Preview 保留完整思考摘要与内容，直接以内容标题作为折叠标题；修复等待提示、连续省略标记和展开滚动条造成的布局位移。
- Preview 增加 Mermaid 图表、常见语言代码高亮、用户消息附件图片及移动端图表适配；局部更新保留展开状态、滚动位置和未变化图片。
- /mute 群被 @ 时补充近期同群或同话题的文字、图片，到首条已提交当前会话的消息即停止；保留范围限制、去重和读取失败提示。
- 任务卡片增加 SwitchGroup、Turns 与状态 Preview；支持同任务新群绑定及只读轮次浏览，不 fork、不打断或切换源任务。
- 新增 /update，展示中文优先的正式版和 Alpha 更新介绍，所有者可选择准确版本更新，复用安全激活与回滚，不自动安装、不允许降级。
- 对非 JSON 协议输出限制诊断长度并限流，避免重复写入大段日志。

### English

- Record and display each Turn's Provider alongside its model without relabeling historical Turns; simplify Preview token metadata while retaining underlying cache accounting.

- Fix missing status-card Preview links for external tasks without local snapshots: load the selected historical Turn on demand, retain complete details in the Preview journal, and never bind, resume, or enqueue replies for the source task.

- Eliminate per-event full Turn snapshot writes: append complete execution records to Profile-local hash-sharded JSONL, coalesce bounded SQLite card snapshots, and stream incremental Preview updates without truncating tool details or changing final-delivery ledgers. Bound and rate-limit invalid protocol-line diagnostics.

- Use the leading content title as the Turn Preview reasoning header and show expanded text directly without redundant Summary/Content labels, preserving lazy loading, live updates, and existing thinking cards.

- In `/mute` groups, enrich ordinary @-mention requests with bounded recent same-group/topic text and images, with per-task deduplication and explicit read-failure messages. Stop extraction and pagination at the first message already submitted to the current Agent conversation.

- Add SwitchGroup to each sessions-card task to create a group bound to the same task, retaining history/settings and source bindings without forking or interrupting active work.

- Add `/update` with Chinese-first stable/Alpha release introductions (falling back to original notes) and owner-only exact-version update buttons, reusing safe activation and rollback without auto-installing or permitting downgrade.

- Add Turns to each sessions-card task, with task-scoped history pagination and read-only browsing of non-current or unbound external tasks without switching or resuming them.

- Add a Preview link to status cards for the active or latest saved Turn, preserving Refresh and Stop/Switch controls and hiding unavailable previews.
- Retain both reasoning summaries and content in lazy, expandable Turn Preview panels, retain complete streamed/completed reasoning in snapshots, and leave thinking cards unchanged.

- Ignore whitespace-only Commentary when pinning thinking-card messages and coalesce adjacent generated omission markers, preserving literal text, execution panels, and saved history.

- Hide the Turn Preview waiting-for-progress placeholder after a response, other visible progress, or a terminal status, including answer-only Turns without timeline activities.

- Reserve Turn Preview page scrollbar space to prevent horizontal layout shifts when expanding or collapsing tool details, while preserving nested and touch scrolling.

- Retain image attachment paths for initial and appended user messages in Turn snapshots and show them in Preview, including steering retries and live updates.
- Fit Turn Preview diagrams to the available width on phones, bound preview height, and retain an actual-size toggle for inspecting details without losing the selection during live updates.
- Highlight common-language Markdown code blocks in Turn Preview with light/dark colors, bounded caching for live updates, and complete plain-text fallbacks.
- Defer collapsed Turn Preview tool details and file summaries until expansion, reuse loaded content with revision-aware live refresh and retry, and skip SSE for finished Turns.

- Render Mermaid flowcharts in Turn Preview with preview/source controls, live-update mode preservation, local bundled rendering, and safe source fallback for invalid diagrams.
- Update Turn Preview incrementally, preserving unchanged images, expanded steps, and scroll positions while patching new activities, tool results, and metadata in place.

## [0.1.24-alpha.2] - 2026-09-20

### 中文

- 在实时通知、恢复的轮次和任务摘要中保留 App Server 的详细错误原因，并在卡片与 Turn Preview 中按原文显示。
- 飞书回答和思考卡片中的相对文件链接按本轮保存的项目目录解析，保留文件引用和代码，避免为不可用文件生成无效网页链接。
- 仅配置一个 Provider 或不支持切换 Provider 时，仍可通过 `/provider` 打开运行设置卡片。
- Windows 自更新检查、安装、校验和回滚时隐藏内部 npm、Node 命令窗口，同时保留输出和错误信息。

### English

- Preserve App Server error details in live notifications, recovered Turns, and task summaries, and render runtime errors as literal text in cards and Turn Preview.
- Resolve relative file links in Feishu answers and thinking cards against the saved Turn project directory, preserving references and code while avoiding invalid web links for unavailable files.
- Keep the execution settings card available from `/provider` when only one Provider is configured or Provider switching is unsupported.
- Hide internal npm and Node command windows during Windows self-update checks, installation, validation, and rollback while preserving captured output and errors.

## [0.1.24-alpha.1] - 2026-09-19

### 中文

- Turn Preview 显示本轮总 Token 和缓存命中 Token，保留原有非缓存统计，支持实时更新和悬停查看精确值；不改写缺少用量明细的历史快照。
- 显示 TraeX 内置完整模型列表，在设置卡片中提示 Provider 模型列表读取失败及回退原因，并在现有进度卡片上显示 App Server 错误和原生重试。
- 将未标记阶段的助手消息保留在进度时间线中，仅将最后符合条件的消息作为最终回答，避免重复或提前显示答案。
- 支持 TraeX 的计划和执行确认操作，在工具更新期间保留等待确认状态，并在只读 Preview 与任务状态中显示待确认项。
- 安全重启卡片提供 ForceRestart 和各运行任务的 Stop 操作，校验过期计划并沿用正常中断流程。
- `/new` 和 `/newgroup` 支持通过 `--agent` 指定已配置的 Agent，保留会话默认值、项目继承和各 Agent 的运行设置。
- 为通用 Read、Grep 工具标题补充可用的文件路径、搜索内容和范围，不改变完整命令。

### English

- Show per-Turn total and cache-hit tokens in live Preview alongside the existing non-cached count, with exact values on hover and deduplicated usage updates; keep historical snapshots without usage details unchanged.
- Show the full built-in TraeX model catalog, surface Provider model-discovery fallback warnings on settings cards, and display App Server errors and native retries on the existing progress card.
- Preserve unphased assistant updates in the progress timeline and promote only the final eligible message, avoiding duplicate or premature answers in thinking cards and Preview.
- Handle TraeX planning and execution confirmations with explicit approval actions, retain the waiting state during tool updates, and expose pending confirmations in read-only Preview and task status.
- Add ForceRestart and per-running-task Stop actions to safe-restart cards, with stale-plan checks and normal task interruption semantics.
- Allow an explicit configured Agent through /new and /newgroup --agent while preserving conversation defaults, project inheritance, and per-Agent execution settings.
- Include available file paths and search targets in generic Read and Grep tool titles without altering complete commands.

## [0.1.24-alpha.0] - 2026-09-17

### 中文

- Worker 启动时读取各 Codex Agent 的 `CODEX_HOME/.env`，用于 Provider 模型发现和 Codex 进程；不覆盖已有环境或显式设置，也不在 Agent 之间共享这些值。
- 获取引用消息和合并转发卡片的原始内容，包括可用的文字、图片，不再只显示客户端升级提示。
- Provider 或模型切换未生效时，基于最近完成轮次创建分支后重试，验证成功再重新绑定；失败时保留原设置。
- 新增 `/clone`、`/clonegroup` 及对应 CLI 命令，将用户 Prompt 和最终回答迁移到新任务，可选择其他 Agent 或新群；不复制思考、工具日志或图片数据。

### English

- Load each Codex Agent's `CODEX_HOME/.env` at Worker startup for Provider model discovery and the Codex process, without overriding existing environment or explicit Agent settings or sharing those values with other Agents.
- Retrieve original quoted and merged-forwarded card content, including available text and images, instead of client-upgrade placeholders.
- Retry ignored Provider and model changes on a thread forked through the latest completed Turn, verify the result before rebinding, and preserve the previous settings on failure.
- Add `/clone`, `/clonegroup`, and matching CLI commands to transfer user Prompts and final answers into a fresh task, optionally on another Agent or in a new group, without copying reasoning, tool logs, or image payloads.

## [0.1.23] - 2026-09-16

### 中文

- 每天 10:00–17:00 之间检查一次 npm 正式版更新，通过私聊向所有者发送更新简介和可取消的 60 秒倒计时；随后后台准备更新，等待任务和最终回复完成再安装。跨重启保留各版本的通知、取消记录，并沿用仅支持 npm 安装和失败回滚的保护。
- 简化 Turn Preview 工具展示为一级折叠，提供命令摘要、实时简短耗时、状态图标、共用滚动区和固定详情底栏；触屏隐藏滚动条但保留手势滚动，项目内文件使用相对路径。
- 切换模型或 Provider 后更新后续轮次 Preview 中显示的模型，不改变正在执行或已完成轮次的模型标记。

### English

- Check stable npm updates once daily between 10:00 and 17:00, notify the owner privately with release notes and a cancellable 60-second countdown, then prepare updates in the background and activate only after tasks and final deliveries finish. Persist per-version reminders and cancellations across restarts, and retain npm-only installation and rollback protections.
- Simplify Turn Preview tools to one collapsed level with command summaries, compact live durations, status icons, a shared scroll area, and a fixed detail footer. Hide touch-device scrollbars while preserving gesture scrolling, and display project files using relative paths.
- Refresh the model shown in subsequent Turn previews after changing Model or Provider, without relabeling running or completed Turns.

## [0.1.22] - 2026-09-12

- Preserve Windows separators, underscores, and Markdown delimiters as literal text in file-change paths, including `\__init__.py`, without changing card layout.
- Render local Markdown images and links in Turn previews through signed file URLs, including live updates and paths relative to the task project directory.
- Improve Turn preview readability with regular-weight message text, scrollable tool commands capped at 15 visible lines, and subtle tool scrollbars.
- Prevent file previews from missing edits made immediately after the first live snapshot while retaining updates after file deletion and recreation.

## [0.1.21] - 2026-09-12

- Track Turn models, complete tool logs, and live context-compaction progress with timing and token changes; show task Turn counts and rollout disk usage through summary-only history and file metadata reads.
- Accept a Turn ID or one-based history index after `/turn` or `/turns` to show saved runtime details without changing task execution, using only necessary summary pages for missing records and respecting Fork ancestry.
- Include all Providers when listing and searching App Server tasks, fixing missing tasks after switching to a non-default Provider while preserving pagination and summary-only reads.
- Add a signed `Preview` page to progress cards with a compact persisted Turn timeline, commands expanded by default, collapsed and deduplicated output/error logs, tool timing, responsive desktop/mobile rendering, and live SSE updates that preserve disclosure and code-scroll state.
- Preview self-contained HTML files in an isolated frame with inline interactions, a source-code toggle, line anchors, and live updates, without enabling external resources or network access.
- Summarize each execution setting's scope and effective timing in a one-sentence blockquote at the end of the settings card, and remove redundant Agent and Provider display names while keeping their identifiers and state indicators.
- Discover models from the selected custom Provider's OpenAI-compatible `/models` endpoint, keep the previous model when supported, otherwise choose the Provider default or its first model, and keep Providers without a model-list endpoint usable through a current/configured model fallback.

## [0.1.20] - 2026-09-07

- Load only necessary Turn history on demand, keep Fork creation lightweight, and require Codex 0.153.4 or later during initialization and runtime startup.
- Open local file and directory links in rendered Markdown through the signed local viewer.
- Acknowledge messages arriving during Reset, then wait for the replacement thread binding before processing them.
- Align Turn history nodes and branch connectors in fixed-width lanes independent of sequence number width, while preserving the compact graph layout.
- Verify Provider and model changes before saving defaults, reject switches during active turns, and unload only the selected idle thread before resuming with the new Provider. Preserve fork history, handle known empty threads without missing-rollout failures, and restore the previous settings when a switch or persistence fails.
- Keep Codex's implicit built-in OpenAI Provider available in both Feishu cards and CLI settings after switching to a custom Provider.
- Preserve Feishu rich-text code blocks and Markdown in Agent Prompts, including quoted and merged-forwarded messages, instead of silently dropping the code.
- Announce long-running task, Provider, history, status, file, and group operations before their first remote or cross-process call.

## [0.1.20-alpha.1] - 2026-09-06

- Create missing per-Agent defaults as a YAML mapping when saving model, Provider, reasoning, or permission settings in older configurations.
- Check topic-root membership through lightweight Turn ancestry links instead of loading complete snapshots before displaying the thinking card, while retaining legacy Fork and Reset history compatibility.
- Keep Markdown preview table columns readable on narrow screens with independent horizontal scrolling, preserving alignment and scroll positions during live updates.

## [0.1.20-alpha.0] - 2026-09-05

- Require explicit confirmation on App Server release cards instead of releasing automatically, and list the currently running or queued task names while waiting.

## [0.1.19] - 2026-09-05

- Read only lightweight recent Turn summaries when forking a Codex task that has never been bound to Agent Bot, avoiding complete-history pagination errors and timeouts.

## [0.1.19-alpha.1] - 2026-09-05

- Add `/release` to hand shared App Server tasks back to Codex Desktop, with a five-second idle countdown, safe waiting for active and queued work, and **Release Now** and **Cancel** card actions.
- Include unbound user-resumable Codex tasks across every `thread/list` cursor in `/sessions`, and hydrate missing completed Turn history from App Server before rendering `/turns`.

## [0.1.19-alpha.0] - 2026-09-05

- Detect Codex thread-writer conflicts and replace generic failures with a compact Lark card that identifies the owning process and PID, supports Fork and guarded close actions, and marks the process safe to close only when all of its tasks are idle.
- Preserve standard, custom, nested-cause, and aggregate error details in structured logs, including fallback delivery failures that previously lost their useful context.
- Shorten the safe-restart quiet-message countdown from 15 seconds to 5 seconds.

## [0.1.18] - 2026-09-04

- Promote 0.1.18-alpha.3 to the stable release channel.

## [0.1.18-alpha.3] - 2026-09-04

- Remove PowerShell terminal-title, hyperlink, and other control sequences from command output cards so invisible terminal metadata is not rendered as stray characters in Lark.

## [0.1.18-alpha.2] - 2026-09-03

- Fork paginated Codex tasks through the App Server `thread/turns/list` API, and report an unmaterialized empty task as having no completed Turn instead of exposing raw `thread/read(includeTurns=true)` errors.

## [0.1.18-alpha.1] - 2026-09-02

- Recognize current-bot mentions from the nested identity payload used by current Lark SDK events while preserving legacy flat mention IDs, so muted groups still accept explicitly mentioned commands.
- Fork from locally persisted completed Turns without waiting for a full remote task read, preserving a usable source Turn when the App Server task is active or its history request fails.
- Run bang commands in topics rooted at historical command cards from the card's persisted project directory, with the current group task as a fallback instead of the Agent Bot Profile directory.

## [0.1.18-alpha.0] - 2026-09-01

- Run bang commands in an unbound Lark topic from the source task's project directory instead of falling back to the Agent Bot Profile directory.
- Render Markdown files by default in the local viewer, with a compact preview/code switch that preserves syntax-highlighted line anchors and live SSE updates.

## [0.1.17] - 2026-08-31

- Use compact `/preview/<token>?path=<absolute-path>` local viewer URLs with readable forward-slash Windows paths and path-bound short tokens while preserving legacy links; add server-side highlighting, an enforced cross-platform monospace code font stack, copy-safe path selection, and header-aware highlighted line anchors that append the selected line number to the path, stream file changes through SSE without losing the reader's scroll position, reduce viewer spacing, and keep the absolute path visible in the header.

## [0.1.17-alpha.2] - 2026-08-29

- Add a signed, read-only local HTTP viewer for files and directories referenced by Agent replies, with content-based previews, downward directory browsing, persistent per-Profile ports, and automatic wired, Wi-Fi, physical, then VPN address selection for LAN links.
- Rewrite local file links in live, completed, detailed, and historical thinking cards through the local viewer without persisting temporary signed URLs, and classify file-browser entries from their content instead of filename extensions.
- Replace the protocol-level Turn interrupt acknowledgement with a concise user-facing stopping message that explains the thinking card will update when the task stops.
- Send the safe-restart card to the source task or configured private chat during `agentbot update`, and start the update immediately when the running service has no active tasks or pending final deliveries.
- Preserve Markdown descriptions while showing local file paths, and remove empty list markers when standalone local image links become Feishu image components.

## [0.1.17-alpha.1] - 2026-08-29

- Start App Server processes from the stable Agent Bot profile directory instead of an incidental working directory, and refresh the affected thread once when a reattached external volume leaves stale directory state behind.
- Add the linked AgentBot signature to final replies longer than 600 characters, while keeping it only on the last chunk of split replies.
- Upgrade the official Lark Node SDK to 1.73.0, enable WebSocket zombie-connection and handshake watchdogs, wait for a real initial connection before reporting the server ready, log reconnect lifecycle transitions, and close the SDK client explicitly during shutdown.

## [0.1.17-alpha.0] - 2026-08-28

- Keep startup-card time formatting fast and deterministic on Windows Node.js 22 runners.
- Compact the Turns card into a Git-graph-style list, place subdued timestamps directly after Prompts, hide displayed Turn IDs, and reserve connector-only rows for real branch transitions.
- Return safe-restart status cards to the source task when invoked by an Agent, use the configured user's private chat for ordinary terminal requests, and preserve explicit `--task` overrides.
- Save Provider, model, reasoning effort, and permission defaults independently for each Agent whenever task settings change, and apply the selected Agent's saved defaults to new tasks without inherited settings.
- Preserve every completed source Turn in Fork and ForkGroup task history, and hydrate missing ancestry once when opening Turns for forks created by earlier Alpha builds.

## [0.1.16] - 2026-08-26

- Promote 0.1.16-alpha.4 to the stable release channel.

## [0.1.16-alpha.4] - 2026-08-26

- Recover turns active within the preceding ten minutes after Worker or App Server transport failures, retry connection failures that happen before `turn/start` returns, preserve explicit user cancellation across restarts, and prevent disconnected CLI clients from crashing the Worker.
- Decode fully quoted PowerShell and POSIX shell command payloads in thinking cards, including adjacent quote fragments, while preserving the original launcher when parsing is incomplete.
- Keep the latest-page navigation action visible when a grouped thinking card has exactly one historical activity page.

## [0.1.16-alpha.3] - 2026-08-23

- Clarify expanded task details in the sessions card with a latest-Prompt label and less prominent recent-update metadata.
- Show the current running turn in the Turns card as a read-only graph node instead of hiding it until completion.
- Reduce visual noise in the Turns card with regular-weight Prompts and subdued time and Turn ID metadata.

## [0.1.16-alpha.2] - 2026-08-22

- Replace repeated Prompt queue and safe-restart status cards with a fresh active card after stopping the previous card, so each command has a visible response and stale actions cannot affect the latest request.

## [0.1.16-alpha.1] - 2026-08-20

- Stop offering to install another supported Agent during initialization when Codex or TraeX is already available.
- Explain which Agent Bot feature each requested Lark permission, event, and callback enables before asking the user to authorize it during initialization.
- Add a localized, colorized interactive initialization wizard and move the manually published all-group-message permission after bot creation and ordinary one-click authorization.

## [0.1.16-alpha.0] - 2026-08-20

- Speed up releases by running ordinary tests in parallel, isolating process and rendering-heavy tests, and publishing the exact npm tarball already verified by CI instead of rebuilding and retesting it.

## [0.1.15] - 2026-08-20

- Promote 0.1.15-alpha.6 to the stable release channel.

## [0.1.15-alpha.6] - 2026-08-20

- Allow separate configurable Project and Projectless Lark group-name templates with OS, Agent, project, task-title, and local date placeholders while preserving legacy defaults and task-title synchronization.
- Point the AgentBot signature on final Lark replies to the public project website.

## [0.1.15-alpha.5] - 2026-08-19

- Wrap compound shell commands across readable lines with explicit `\` continuation markers in expanded Feishu thinking-card tool details.
- Run Feishu `!` commands as persistent, unlimited-duration background jobs that do not block conversation queues, survive Worker restarts, preserve observed stdout/stderr order in one bounded output log, and can be cancelled from their cards.
- Add `/file <path>` for sending a relative, absolute, or home-relative task file to the current Feishu conversation.
- Link the AgentBot signature on final Feishu replies to the user guide.

## [0.1.15-alpha.4] - 2026-08-16

- Simplify `agentbot init` authorization by printing links only and removing terminal QR codes.

## [0.1.15-alpha.3] - 2026-08-16

- Refine the Feishu `/sessions` card with globally ordered ten-task pages, compact restart-safe action menus, and latest user Prompt previews that also resolve Agent Bot tasks bound to other conversations.

## [0.1.15-alpha.2] - 2026-08-15

- Add dot-separated `NewFolder`, `NewTask`, and `NewGroupTask` actions to the Feishu file browser, including an in-card folder-name form, safe child-directory validation, and in-place return to the refreshed listing.

## [0.1.15-alpha.1] - 2026-08-15

- Keep new Feishu topics unbound while slash commands run, lazily fork only for the first ordinary Prompt, and prevent task-scoped commands from falling back to the parent conversation.
- Stream `!` command output into an in-place Feishu card while the process is running, preserving both the beginning and end when output exceeds the display or capture limit.
- Move the manually published `im:message.group_msg` permission to the final initialization stage; skipping it or reaching the five-minute timeout now leaves group chats in mention-only mode without failing initialization.
- Allow the current Alpha package to be promoted directly to a stable version without requiring additional Unreleased changes.
- Split runtime logs into local-calendar-day files so long-running Agent Bot instances do not grow one unbounded log file.
- Limit the Project directory segment in newly created Lark group names to the final two path levels.

## [0.1.15-alpha.0] - 2026-08-13

- Read merged-forward Lark messages after acknowledging them, combine optional forwarding comments into one Prompt, pass ordered child images to the Agent, and download forwarded files locally with numbered Prompt path references.
- Coalesce separately delivered image or file forwards and their attached comments into one Agent Prompt, falling back to a resource-specific default only when no comment arrives.
- Resolve quoted messages into the same Agent Prompt as the user's question, preferring persisted Agent Bot Turn content for bot cards and replies while reading other text, cards, images, and files through Lark.
- Allow `agentbot init --reset` to reset the default Profile without requiring an explicit `--profile` path.
- Let initialization welcome cards use the Feishu client's default width for comfortable reading across clients.
- Keep the newest complete execution segment visible when compacting long thinking cards, while moving only the preceding activity into history.
- Add a linked AgentBot source note to long or split final replies without changing short answers.
- Persist Agent Goal card message bindings and refresh the original card from App Server state whenever a Goal turn ends, including terminal status, token usage, and elapsed time.
- Refresh elapsed time in both the header and active footer of Feishu thinking cards at least every three seconds, then freeze it in the header and remove the footer duplicate when a turn ends.

## [0.1.14] - 2026-08-12

- Promote the validated 0.1.14 Alpha series to the stable release channel.

## [0.1.14-alpha.3] - 2026-08-12

- Refresh elapsed time in the Feishu thinking-card header at least every three seconds, and freeze it when a turn completes or stops unexpectedly.
- Add a compact `/dismiss` confirmation card and matching `agentbot task dismiss --yes` command to archive the current task and dissolve its bot-owned Feishu group.

## [0.1.14-alpha.2] - 2026-08-12

- Ask users during first initialization and `init --reset` whether group messages should be received automatically or require an explicit @ mention, and request `im:message.group_msg` only for the all-group-message mode.

- Add Profile-specific `agentbot server autostart enable|status|disable` support through Windows Task Scheduler, macOS LaunchAgents, and Linux systemd user units, with optional Linux lingering for startup before login and combined OS-registration and live-server status.

- Add `agentbot update` for global npm installations, with release-channel selection, candidate-package validation, safe idle shutdown, automatic non-interactive Profile initialization, an external installer, automatic npm rollback, and a complete-package service fallback; source checkouts and `npm link` installs are never modified.
- Add CLI counterparts for every Feishu command, including same-conversation task creation and forks, queues, Agent and execution settings, Goals, Turn history and Reset, group mute, directory browsing, file delivery, task-directory shell commands, task switching, and task-scoped restart requests.
- Let every `agentbot task` command automatically target the invoking Agent's current task when its task argument is omitted, while preserving positional references and adding a consistent `--task <task>` override.
- Install or refresh the managed Agent Bot Skill after every successful initialization, including the non-interactive initialization run automatically after package updates.
- Keep early Commentary visible on long grouped thinking cards, move omitted reasoning and tool activity into paginated history, and use compact head-and-tail truncation for tool commands and results.
- Preserve local file line and column references in Feishu Markdown link labels so source links remain understandable when Feishu cannot open their local targets.

## [0.1.14-alpha.1] - 2026-08-08

- Add persistent group-level `/mute [on|off]` control so a muted group and all its topics respond only to messages that @ the current bot, filtering ordinary messages before reactions or other work.
- Add `feishu.respondToOwnerOnly`, enabled by default, to ignore non-owner Feishu messages and card actions before processing acknowledgements, reactions, downloads, commands, or Agent work.
- Automatically retry transient LLM turn failures up to three times in the same task, with a fresh thinking card for each retry and persisted retry counts and message-reaction bindings across Worker restarts; permanent request failures remain terminal immediately.
- Keep each pending safe-restart card bound to the reason supplied by its own requesting conversation, so a later request from another chat or topic cannot overwrite the earlier card with an unrelated reason.
- Preserve exact Feishu topic routes and message anchors through Supervisor replacement so the post-restart startup card returns to the triggering topic instead of creating a new root topic in its parent group.
- Persist every accepted turn before starting Agent work and automatically recover tasks active during the preceding five minutes after every Worker restart, notifying the original private chat, group, or topic and continuing interrupted work with a fresh thinking card while only redelivering turns already completed remotely; older unfinished history is expired instead of resumed.
- Add a grouped thinking-card layout that keeps Commentary and user steering visible, shows only the latest native reasoning per execution group, defaults execution panels to collapsed while keeping stable component identities for client-side expansion, preserves complete expandable tool results without promoting child failures to a red or failed execution group, omits PowerShell and POSIX shell launcher prefixes from displayed commands, and paginates long tasks by rendered UTF-8 size and component count instead of fixed activity or tool counts, while retaining the original `timeline` layout as a configuration fallback.
- Add a `/dir` file-browser card with a stable 16-row file area, Windows drive names and selection, directory navigation, distinct image and binary-file icons, clickable file delivery, and `New` / `NewGroup` actions for creating work in the selected directory.
- Rename the `/sessions` card to `任务列表`, show five tasks per page, group tasks by project, place project-level `New` / `NewGroup` actions on each project row, and render each task as a compact bordered collapsed row with an action menu that stays well within Feishu's 200-element card limit.
- Allow standalone Feishu topics, including replies to messages without a persisted turn binding, to show status or start a fresh task instead of failing automatic fork initialization.

## [0.1.14-alpha.0] - 2026-08-07

- Split table-heavy final answers across multiple Feishu cards so the platform's per-card table limit cannot suppress a completed task result.

## [0.1.13] - 2026-08-07

- Promote the validated 0.1.13 Alpha series to the stable release channel.

## [0.1.13-alpha.4] - 2026-08-06

- During first setup or `--reset`, configure only the detected installed Agents selected by the user, choose the sole Agent as default automatically, and ask for a default only when multiple Agents were selected; normal reruns preserve both settings.
- Always render the private initialization welcome card in Chinese, independently of the CLI locale.

## [0.1.13-alpha.3] - 2026-08-05

- Send a polished, logo-branded private welcome card after every successful `agentbot init`, with first-use capabilities, upgrade highlights, same-version refresh confirmation based on Profile initialization history, and a link to the project Changelog.
- Limit safe-restart progress cards to the conversations that explicitly requested the restart instead of enrolling recently active chats.

## [0.1.13-alpha.2] - 2026-08-04

- Show every configured Agent process's PID and initialized version in `agentbot server status` and its JSON output.
- Stop forwarding Lark credentials and internal restart state to Agent processes; preserve ordinary parent variables while exposing only namespaced, non-secret Agent Bot Profile and Lark identity context.
- Repair missing turn-parent links after a Worker crash so `/turns` keeps the correct conversation graph across restart recovery.

## [0.1.13-alpha.1] - 2026-08-03

- Route safe-restart status cards and restarting acknowledgements to every conversation that triggers the pending restart plus every conversation active during the previous minute, retaining each enrolled route until the restart completes while preserving Feishu topic replies; add `agentbot server restart --task <task>` and reject ambiguous CLI routing when multiple conversations are active.
- Send every startup card to all known private chats, non-topic groups active during the previous minute, and every group enrolled for the current safe restart; fold topic routes into their parent group instead of sending startup cards into topics.
- Replace the expanding `More` action in `/sessions` with in-place five-task pagination using `Previous` and `Next`, preserving search terms, task actions, and global numbering across pages.
- Add `Reset` actions to successfully completed progress cards and a paginated `/turns` history card with 10 completed turns per page. Persist each new turn's parent, backfill existing tasks from Reset audits, and render true branch lanes and merges across page boundaries instead of connecting turns merely because their completion times are adjacent. The card marks the current conversation point and moves that marker after a successful Reset while preserving the Agent Bot task and leaving local files unchanged. Completed turns after the selected Reset point remain visible because history snapshots are retained, and the success notice identifies the selected Prompt, completion time, and Turn ID.
- Recover a missing `FEISHU_USER_OPEN_ID` from the first valid private-chat message, persist it atomically without allowing group or later messages to replace it, and reload it correctly after Worker restarts.
- Schedule a safe restart after `agentbot init` when the selected Profile server is already running, ensuring upgraded code and refreshed configuration take effect without interrupting active work.

## [0.1.13-alpha.0] - 2026-08-03

- Upgrade existing Profiles during `agentbot init` by filling missing `config.yaml` and `.env` settings, detecting Codex and TraeX versions, offering explicit install or upgrade actions, and requiring an interactive default-Agent selection.
- Keep the generated Agent list focused on Codex and TraeX while preserving existing custom Agents and user configuration during Profile upgrades.
- Generalize runtime messages, cards, help, documentation, and package metadata from Codex-specific wording to the selected App Server Agent.
- Recognize known TraeX code-mode tool-channel failures in completed responses and guide users to switch models with `/model`.
- Make Alpha the default release channel, with tested Alpha sequencing and explicit stable promotion commands.
- Publish Alpha packages under npm's `alpha` dist-tag and mark their GitHub releases as prereleases while preserving `latest` for stable versions.

## [0.1.12] - 2026-08-03

- Add a ready-to-use TraeX App Server example to the checked-in and generated default configuration.
- Rename the configured App Server adapter kind from `codex` to `app-server` while normalizing existing `codex` values during loading, and show the active Agent's display name in progress-card connection and waiting states.
- Retry `thread/list` with `updated_at` and remember that capability when a compatible App Server such as TraeX rejects Codex's `recency_at` sort extension.
- Add `agentbot task newgroup <task>` and `agentbot task forkgroup <task>` to create inherited task groups or fork a task's latest completed turn through the running Server, with optional titles, target-Agent and project overrides for NewGroup, and structured JSON output.
- Register `agentbot` as the primary CLI executable, retain `agent-bot` as a deprecated forwarding entry with a localized warning, and update current documentation and CLI guidance to use the new command.
- Refresh Windows Machine and User environment variables before initial Supervisor launch, replacement Supervisor launch, and every Worker launch so restarts pick up updated `PATH` and other values while preserving Profile isolation.
- Extend App Server session lifecycle requests to 60 seconds so slower compatible Agents such as TraeX can complete `thread/start` without producing a late unknown response.

## [0.1.11] - 2026-08-02

- Retry Feishu messages, replies, and card updates rejected by email-address content auditing with audit-safe text; keep message reactions pending until terminal presentation succeeds while allowing session and queue state to settle after presentation failures.
- Use a shorter image-only prompt that asks the active Agent to inspect the attached image.
- Reduce the packaged project logo size without changing the documented asset path.
- Keep `/new` and `/newgroup` project options aligned: both support `--dir <cwd>` with `~`-based home-directory paths and `--nodir` for a forced Projectless Codex task, while `/newgroup` continues to inherit execution settings from the source task.
- Send `excludeTurns: true` by default for every Codex fork, reducing response size without removing branch history, and retry once without the experimental field when an older App Server explicitly rejects it.
- Remove obsolete `/mode`, `/modes`, `/ask`, `/agents`, and `/use` commands, consolidating Agent selection under `/agent`.
- Omit the `[Projectless]` segment from `/newgroup` and `/forkgroup` group names while preserving Projectless task behavior.
- Add a unified execution-settings card with Provider, Model, Thinking, and Permission tabs plus an Agent tab when multiple agents are configured; route multi-option Agent and Provider selection through the same card, report their current value directly when no alternative exists, persist and inherit Provider across task lifecycle operations, and leave new tasks on the Codex-configured default Provider.
- Make Feishu `/restart` schedule a safe restart by default, with `/restart --force` as the only immediate-restart form.
- Preserve Windows separators before dot-prefixed directories in Feishu file-change summaries instead of letting Markdown consume the separator as an escape.
- Isolate every configured Agent by standard name with its own process and runtime connection, aggregate Codex tasks across those isolated runtimes, and scope persisted remote task identities by Agent.
- Add the Agent Bot logo to both READMEs and include the high-resolution PNG in the npm package.

## [0.1.10] - 2026-08-01

- Open a filtered Feishu Developer Console permission page for manual `im:message.group_msg` setup instead of incorrectly including the unsupported scope in one-click configuration; allow `Y` to skip its wait and report the resulting mention-only group behavior.
- Localize Agent Bot CLI help, status, progress, prompts, and CLI-owned errors for Chinese and English system locales, with English fallback for every unsupported locale and stable language-neutral JSON output.
- Support unambiguous slash-command prefixes and short aliases such as `/fg`, `/ng`, and `/ns`, with ambiguity guidance in `/help`.
- Show the inherited model, reasoning effort, and permission type in newly created `/forkgroup` groups.
- Accept unique slash-command prefixes and compound-command initialisms while rejecting ambiguous matches with a candidate list.

## [0.1.9] - 2026-08-01

- Add `NewGroup` and `ForkGroup` actions to every task in the Lark `/sessions` card, using the selected task's project and latest completed turn.
- Fix Lark initialization timing out after group-message authorization by requesting the actual `im:message.group_msg` scope while retaining compatibility with the `im:message.group_msg:readonly` alias.

## [0.1.8] - 2026-08-01

- Deliver Codex-generated images to Lark as previewable final results, including image-only turns and completion recovery after restart.
- Fix fresh Lark apps receiving only private and @-mention messages by always requesting all-user group-message delivery during initialization, with `feishu.respondToAllGroupMessages` controlling whether ordinary group messages receive a response.
- Keep Agent and project-directory prefixes out of Codex task titles when synchronizing a renamed Lark group.

## [0.1.7] - 2026-07-31

- Automatically wait up to five minutes for optional Lark configuration during `init`, with `Y` as the sole option to skip and continue.

## [0.1.6] - 2026-07-31

- Prevent `init --reset` from reusing credentials loaded from the Profile before its `.env` was backed up.

## [0.1.5] - 2026-07-31

- Show the running Agent Bot version on startup status cards.
- Add `agent-bot --profile <directory> init --reset` to back up and fully reconfigure an explicitly selected Profile while retaining all reset backups.

## [0.1.4] - 2026-07-31

- Show the active Lark App ID in `agent-bot server status` and its JSON output.
- Use English consistently for all Agent Bot CLI interface text.
- Keep system-generated restart reasons in Chinese to match the Lark status cards.

## [0.1.3] - 2026-07-31

- Show the incoming-message reaction before chat persistence, image downloads, queue waits, commands, or runtime work begins.
- Verify Feishu startup through notification delivery before reporting the server as ready.
- Support isolated Agent Bot profiles through explicit profile directories.
- Start the selected profile's server automatically after successful initialization.
- Persist Supervisor crash context and enable privacy-reduced Node diagnostic reports by default.
- Add a `Cancel` action to pending safe-restart status cards.

## [0.1.2] - 2026-07-29

- Make npm release retries recover a missing GitHub Release from the version tag.
- Wait for the Feishu WebSocket connection before reporting the server as ready, and reject server startup when bot credentials are missing.
- Make Feishu initialization recover safely from interruption with exclusive initialization locking, durable credential writes, and new app registration whenever a complete credential pair was not saved.

## [0.1.1] - 2026-07-29

- Add `npm run release` to prepare the next stable version and changelog.
- Publish new package versions automatically after successful CI for a push to `master`.

## [0.1.0] - 2026-07-29

- Initial public npm package.
