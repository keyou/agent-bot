import { cliLanguage, type CliLanguage } from "./i18n.js";

export function renderCliHelp(version: string, language: CliLanguage = cliLanguage): string {
  if (language === "zh") {
    return `Agent Bot ${version}
通过飞书使用本地 Codex、TraeX 和兼容 ACP 的 Agent。

用法：
  agentbot [选项] <命令>

常用命令：
  init                              检查并配置 Agent，初始化飞书应用和服务
  init --reset                      重置并重新配置默认或指定的 Profile
  update                            安全更新 npm 安装的 Agent Bot
  console                           打开本地控制台
  server start                      在后台启动 Agent Bot
  server status                     显示服务、飞书 App ID、Agent 进程和安全重启状态
  server autostart <操作>           管理当前 Profile 的系统自启动
  server restart [--task <任务>]    安排安全重启；Agent 内通知来源任务，终端内通知私聊
  server stop                       停止 Agent Bot
  cloud serve --settings <文件>     启动云端账号、设备目录与中继服务
  cloud migrate-local-account --settings <文件> --credentials <旧凭据文件> --output <私密文件>  迁移旧本地账号
  admin serve --settings <文件>     启动独立的管理员服务和管理页面
  admin bootstrap --settings <文件> --email <邮箱> --output <私密文件>  初始化管理员和 MFA
  login [--server <HTTPS地址>]       登录并关联本机；默认使用 connection.server 或 https://agentkaka.com
                                    示例：agentbot login --server https://workspace.example.com
  logout                           撤销本机远程授权并退出登录
  device pair [--server <HTTPS地址>] login 的兼容别名
  device status                     在线验证当前设备凭据的有效性
  device set-server --server <地址>   验证同一服务器的新地址并保留设备授权
  device unlink                     删除本机设备密钥并安排安全重启
  skills status                     显示内置 Skill 状态
  skills install                    安装内置 Skill
  schedule list                     列出定时计划（JSON）
  schedule add --task <任务> --cron "0 9 * * 1-5" --prompt "检查构建"  创建并启用计划
  schedule add --task <任务> --at <ISO时间> --prompt <提示词>          创建一次性计划
  schedule edit <计划> <参数>        保存计划修改；参数与 add 相同
  schedule show|history <计划>       查看计划或最近运行记录
  schedule pause|resume|run|delete <计划>  暂停、恢复、立即执行或删除

任务命令：
  task list                         列出任务；支持 --search，sessions 是别名
  task current [--json]             显示当前调用任务的详情
  task status|chat [任务]           显示任务状态或绑定的飞书会话
  task prompt [任务] <提示词>       向任务发送提示词；send 是别名
  task new [任务] [标题]            在同一会话新建任务；支持 --agent、--dir、--nodir
  task newgroup [任务] [标题]       创建新群；支持 --agent、--dir、--nodir
  task fork [任务]                  从任务最近完成的 Turn 创建分支
  task forkgroup [任务] [标题]      从任务 Fork 新群
  task clone [任务] [标题]          用对话文件创建新任务；支持 --agent
  task clonegroup [任务] [标题]     用对话文件创建新群；支持 --agent
  task switch [任务] [目标任务]     切换会话任务；--previous 切回上一任务
  task queue [任务] <提示词>        将提示词排队；nosteer 是别名
  task agent [任务] [名称]          查看或设置该会话的新任务默认 Agent
  task provider|model [任务] [值]    查看选项或设置 Provider、模型
  task thinking [任务] [强度]       查看或设置思考强度
  task permissions [任务] [模式]    查看或设置权限模式：auto、confirm
  task goal [任务] [操作或目标]     查看、设置、修改、暂停、恢复或清除 Goal
  task turns [任务]                 列出已完成的历史 Turn
  task reset [任务] <Turn ID>       将对话上下文 Reset 到指定 Turn
  task mute [任务] [on|off]         设置群聊仅 @ 响应模式；不传值等同于 on
  task dir [任务] [目录]            浏览任务目录；支持 --page、--json
  task metadata [任务] directory add <路径> [--user-directory] | list | remove <ID>
                                   管理工作台新标签页中的任务目录；支持 --task、--json
  task file [任务] <路径>           将文件发送到任务绑定的飞书会话
  task shell [任务] <命令>          在任务目录执行本地命令
  task stop [任务]                  停止任务
  task archive [任务]               归档任务
  task release [任务]               发送共享 App Server 释放确认卡片
  task dismiss [任务] --yes         归档任务并解散其当前群聊
  task title [任务] <标题>          重命名任务
  task restart [任务] [--force]     从任务会话请求安全或立即重启

  在 Agent Bot 启动的 Agent 中可省略任务，CLI 会自动使用当前任务；--task <任务> 可显式覆盖。
  在飞书发送 /workspace 可打开当前任务，无当前任务时进入新建任务页。

选项：
  --profile <目录>                  使用独立的 Profile 目录
  --config <路径>                   使用指定的配置文件
                                    全局配置：飞书 /settings 面板，或编辑此 YAML 文件
  --json                            在支持时输出 JSON
  -h, --help                        显示帮助
  -v, --version                     显示版本

初始化选项：
  --reset                           备份并重置默认或指定的 Profile
  --skip-feishu                     初始化本机 Workspace / Console 环境
  --reconfigure-feishu              仅替换现有飞书凭据

更新选项：
  --alpha                           更新到 Alpha 通道
  --stable                          更新到稳定通道
  --version <版本>                  更新到指定版本
  --task <任务>                     将更新和重启状态发回任务所在会话
  --allow-downgrade                 明确允许安装较旧版本
  --background                     仅安排更新后返回；默认等待最终结果

重启选项：
  --task <任务>                     覆盖自动识别的来源任务或默认私聊
  --reason <原因>                   设置重启原因
  --immediate                       立即重启，可能中断任务

自启动操作：
  server autostart enable           在用户登录时自动启动当前 Profile
  server autostart enable --linger  Linux：系统启动时自动启动，无需登录
  server autostart status           显示系统启动项及服务运行状态
  server autostart disable          移除启动项，不停止当前服务

示例：
  agentbot init
  agentbot update
  agentbot init --reset
  agentbot --profile ~/.agent-bot-rescue init
  agentbot server start
  agentbot server status
  agentbot server autostart enable
  agentbot task list
  agentbot server restart --reason "更新 Agent Bot"
`;
  }

  return `Agent Bot ${version}
Use Codex, TraeX, and compatible ACP agents from Lark/Feishu.

Usage:
  agentbot [options] <command>

Common commands:
  init                              Check and configure Agents; initialize the Lark app and service
  init --reset                      Reset and reconfigure the default or selected Profile
  update                            Safely update an npm-installed Agent Bot
  console                           Open the local console
  server start                      Start Agent Bot in the background
  server status                     Show the server, Lark App ID, Agent processes, and safe-restart status
  server autostart <action>         Manage OS autostart for the selected Profile
  server restart [--task <task>]    Restart safely; notify the source task or private chat
  server stop                       Stop Agent Bot
  cloud serve --settings <file>     Start cloud accounts, device directory and relay
  cloud migrate-local-account --settings <file> --credentials <legacy-login.json> --output <private-file>  Migrate the former local account
  admin serve --settings <file>     Start the independent administration service
  admin bootstrap --settings <file> --email <email> --output <private-file>  Bootstrap admin MFA
  login [--server <HTTPS URL>]       Connect this device; defaults to connection.server or https://agentkaka.com
                                    Example: agentbot login --server https://workspace.example.com
  logout                           Revoke this device and remove its login credentials
  device pair [--server <HTTPS URL>] Compatibility alias for login
  device status                     Verify current device credentials online
  device set-server --server <URL>   Verify a new address for the same server and keep device authorization
  device unlink                     Remove local key and schedule a safe restart
  skills status                     Show the built-in Skill status
  skills install                    Install the built-in Skill
  schedule list                     List scheduled jobs as JSON
  schedule add --task <task> --cron "0 9 * * 1-5" --prompt "Check build"  Create and enable
  schedule add --task <task> --at <ISO-time> --prompt <prompt>           Schedule once
  schedule edit <id> <options>       Save plan changes; same options as add
  schedule show|history <id>         Inspect a plan or its recent runs
  schedule pause|resume|run|delete <id>  Manage a scheduled job

Task commands:
  task list                         List tasks; supports --search; sessions is an alias
  task current [--json]             Show details for the task invoking the CLI
  task status|chat [task]           Show task status or its Lark chat binding
  task prompt [task] <prompt>       Send a Prompt to a task; send is an alias
  task new [task] [title]           Create a task in the same conversation; supports --agent, --dir, --nodir
  task newgroup [task] [title]      Create a group; supports --agent, --dir, --nodir
  task fork [task]                  Fork the task's latest completed Turn
  task forkgroup [task] [title]     Fork a task into a new group
  task clone [task] [title]         Create a task from a conversation file; supports --agent
  task clonegroup [task] [title]    Create a group from a conversation file; supports --agent
  task switch [task] [target]       Switch the conversation task; --previous selects the prior task
  task queue [task] <prompt>        Queue a Prompt; nosteer is an alias
  task agent [task] [name]          Show or set the conversation's default Agent for new tasks
  task provider|model [task] [value]  Show choices or set the Provider or model
  task thinking [task] [effort]     Show or set reasoning effort
  task permissions [task] [mode]    Show or set permission mode: auto or confirm
  task goal [task] [action|goal]    Show, set, edit, pause, resume, or clear a Goal
  task turns [task]                 List completed historical Turns
  task reset [task] <Turn ID>       Reset conversation context to a Turn
  task mute [task] [on|off]         Set group mention-only mode; omitted means on
  task dir [task] [directory]       Browse task files; supports --page and --json
  task metadata [task] directory add <path> [--user-directory] | list | remove <id>
                                   Manage directories in Workspace new tabs; supports --task and --json
  task file [task] <path>           Send a file to the task's Lark conversation
  task shell [task] <command>       Run a local command in the task directory
  task stop [task]                  Stop a task
  task archive [task]               Archive a task
  task release [task]               Send a confirmation card to release the shared App Server
  task dismiss [task] --yes         Archive a task and dissolve its current group
  task title [task] <title>         Rename a task
  task restart [task] [--force]     Request a safe or immediate restart from a task

  Inside an Agent started by Agent Bot, omit task to use the current task; --task <task> overrides it.
  Use /workspace in Lark to open the current task or, if there is none, the new task page.

Options:
  --profile <directory>             Use an isolated profile directory
  --config <path>                   Use a specific config file
                                    Global settings: Lark /settings panel, or edit this YAML file
  --json                            Print JSON when supported
  -h, --help                        Show help
  -v, --version                     Show version

Init options:
  --reset                           Back up and reset the default or selected Profile
  --skip-feishu                     Initialize for Console only
  --reconfigure-feishu              Replace only the existing Lark credentials

Update options:
  --alpha                           Update from the Alpha channel
  --stable                          Update from the stable channel
  --version <version>               Update to an exact version
  --task <task>                     Return update and restart status to the task's conversation
  --allow-downgrade                 Explicitly allow an older version
  --background                     Return after scheduling instead of waiting for the final result

Restart options:
  --task <task>                     Override the inferred source task or default private chat
  --reason <reason>                 Set the restart reason
  --immediate                       Restart immediately and possibly interrupt tasks

Autostart actions:
  server autostart enable           Start this Profile automatically at user login
  server autostart enable --linger  Linux: start at system boot without a login
  server autostart status           Show OS registration and live server state
  server autostart disable          Remove registration without stopping the current server

Examples:
  agentbot init
  agentbot update
  agentbot init --reset
  agentbot --profile ~/.agent-bot-rescue init
  agentbot server start
  agentbot server status
  agentbot server autostart enable
  agentbot task list
  agentbot server restart --reason "Update Agent Bot"
`;
}
