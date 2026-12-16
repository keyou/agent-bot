export interface HelpCommand {
  command: string;
  description: string;
  usage?: string;
  example?: string;
  details?: string;
  requiresArgument?: boolean;
}

interface HelpSection {
  title: string;
  expanded?: boolean;
  commands: HelpCommand[];
}

export interface HelpCard {
  title: string;
  shortcuts: boolean;
  sections: HelpSection[];
}

const NEW_TASK_USAGE = "[标题] [--agent 名称] [--dir 目录 | --nodir]";
const TASK_REFERENCE = "[任务序号或任务 ID]";

const taskSections: HelpSection[] = [
  {
    title: "任务管理",
    expanded: true,
    commands: [
      {
        command: "/new", description: "创建新任务", usage: NEW_TASK_USAGE,
        details: "--agent 指定 Agent；--dir 指定工作目录。\n--nodir 不关联项目，与 --dir 互斥。",
        example: "/new 修复登录 --agent codex --dir ./app",
      },
      {
        command: "/newgroup", description: "新建任务和飞书群", usage: NEW_TASK_USAGE,
        example: "/newgroup 需求讨论 --nodir",
      },
      { command: "/sessions", description: "查找任务（简写 /sess）", usage: "[关键词]", example: "/sessions 登录" },
      { command: "/switch", description: "切换任务，默认切回上一个", usage: TASK_REFERENCE, example: "/switch 2" },
      { command: "/status", description: "查看当前或指定任务状态", usage: TASK_REFERENCE, example: "/status 2" },
      {
        command: "/turns", description: "查看轮次或重置对话上下文",
        usage: "[轮次序号或 Turn ID]", example: "/turns 2",
      },
      {
        command: "/title", description: "修改当前任务标题", requiresArgument: true,
        usage: "<新标题>", example: "/title 登录问题排查",
      },
      { command: "/archive", description: "归档当前或指定任务", usage: TASK_REFERENCE, example: "/archive 2" },
    ],
  },
  {
    title: "分支与克隆",
    commands: [
      {
        command: "/fork", description: "从最近完成的轮次创建分支", usage: TASK_REFERENCE,
        details: "默认使用当前任务，序号来自任务列表。", example: "/fork 2",
      },
      { command: "/forkgroup", description: "分支并建群（简写 /fg）", usage: "[标题]", example: "/forkgroup 方案二" },
      {
        command: "/clone", description: "将历史问答交给新任务",
        usage: "[标题] [--agent 名称]", example: "/clone 继续排查 --agent codex",
      },
      {
        command: "/clonegroup", description: "将历史问答交给新群中的任务",
        usage: "[标题] [--agent 名称]", example: "/clonegroup 方案评审 --agent codex",
      },
    ],
  },
  {
    title: "文件与工作台",
    commands: [
      { command: "/workspace", description: "打开工作台，默认进入当前任务" },
      { command: "/dir", description: "浏览目录或从目录创建任务、群", usage: "[目录]", example: "/dir ./src" },
      {
        command: "/file", description: "发送文件到当前飞书会话", requiresArgument: true,
        usage: "<文件路径>", example: "/file ./report.pdf",
      },
    ],
  },
];

const runtimeSections: HelpSection[] = [
  {
    title: "执行与定时",
    commands: [
      { command: "/stop", description: "停止当前执行" },
      {
        command: "/schedule", description: "管理定时任务（仅所有者）", usage: "[操作]，默认 list 查看列表",
        details: [
          "新建：add --prompt <指令>，再选一种时间：",
          "单次：--at 带时区的 ISO 时间",
          "重复：--cron 五段表达式，可用 --starts-at 和 --ends-at 限定起止时间",
          "可选：--name 标题、--timezone 时区",
          "--max-delay 最长等待、--catch-up 补跑窗口（分钟）",
          "编辑：edit <计划 ID> 后接完整新建参数",
          "以下操作后接计划 ID：",
          "show 详情、history 记录、run 立即执行",
          "pause 暂停、resume 恢复、delete 删除",
        ].join("\n"),
        example: '/schedule add --name 日报 --cron "0 9 * * *" --prompt "汇总昨日进展"',
      },
      {
        command: "!", description: "在当前任务目录执行本地命令", requiresArgument: true,
        usage: "<命令>", example: "! git status",
      },
      {
        command: "/queue", description: "排队到下一轮执行", requiresArgument: true,
        usage: "<指令>", example: "/queue 运行测试",
      },
      {
        command: "/nosteer", description: "与 /queue 相同", requiresArgument: true,
        usage: "<指令>", example: "/nosteer 检查日志",
      },
      {
        command: "/goal", description: "查看或设置长期目标", usage: "[目标或操作]",
        details: "直接输入目标可设置；edit <新目标> 修改，pause 暂停，resume 恢复，clear 清除。",
        example: "/goal edit 完成迁移并通过测试",
      },
    ],
  },
  {
    title: "模型与 Agent",
    commands: [
      { command: "/agent", description: "选择新任务使用的默认 Agent", usage: "[名称]", example: "/agent codex" },
      { command: "/provider", description: "选择 AI 服务提供商" },
      { command: "/model", description: "选择当前任务使用的模型" },
      { command: "/thinking", description: "设置模型的思考强度" },
      { command: "/permissions", description: "设置执行工具前是否需要确认" },
    ],
  },
  {
    title: "系统与群管理",
    commands: [
      { command: "/settings", description: "配置全局默认值（仅所有者）" },
      {
        command: "/restart", description: "安全重启 Agent Bot", usage: "[--force]",
        details: "--force 会立即重启并中断执行。", example: "/restart --force",
      },
      { command: "/update", description: "查看并选择正式版或 Alpha 版更新" },
      { command: "/release", description: "释放 Agent Bot 占用的 App Server 任务" },
      { command: "/mute", description: "仅在群内被 @ 时响应，默认开启", usage: "[on | off]", example: "/mute off" },
      { command: "/dismiss", description: "确认归档当前任务并解散当前群" },
      { command: "/help", description: "显示本帮助" },
    ],
  },
];

// Feishu counts elements in collapsed panels towards the per-card limit.
export const HELP_CARDS: HelpCard[] = [
  { title: "Agent Bot 使用帮助 · 1/2", shortcuts: true, sections: taskSections },
  { title: "Agent Bot 使用帮助 · 2/2", shortcuts: false, sections: runtimeSections },
];

export const HELP_DEFAULT_COMMANDS = new Set(
  HELP_CARDS.flatMap(card => card.sections).flatMap(section => section.commands)
    .filter(command => !command.requiresArgument)
    .map(command => command.command),
);

export function renderPlainHelp(firstUnsent = 0): string {
  return [
    "Agent Bot 使用帮助",
    ...(firstUnsent === 0 ? ["新建 /new　任务列表 /sessions　工作台 /workspace"] : []),
    ...HELP_CARDS.slice(firstUnsent).flatMap(card => card.sections).flatMap(section => [
      "",
      section.title,
      section.commands.map(command => command.requiresArgument
        ? `${command.command} ${command.usage}`
        : command.command).join("  "),
    ]),
  ].join("\n");
}
