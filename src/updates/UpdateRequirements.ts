import { z } from "zod";
import { agentVersionCommand, commandVersion, runAgentCommand, versionFailure, type AgentCommandRunner } from "../cli/AgentPrerequisites.js";
import { configuredAgentFamily } from "../codex/AgentFamily.js";
import { cliText } from "../cli/i18n.js";
import type { AppConfig } from "../config/schema.js";
import { requireServerFeishuTransport } from "../feishu/transport.js";
import { compareSemanticVersions } from "../utils/semanticVersion.js";

// The publisher declares minimums only. Never silently accept an unsupported range.
const minimum = z.string().regex(/^>=\d+\.\d+\.\d+(?:-[\w.-]+)?$/u);
const metadata = z.object({
  version: z.string(),
  engines: z.object({ node: z.string().regex(/^>=\d+(?:\.\d+){0,2}$/u) }),
  agentbot: z.object({ requirements: z.object({ codex: minimum.optional(), traex: minimum.optional() }).strict() }).optional(),
});

export function releaseRequirements(raw: unknown, target: string) {
  const parsed = metadata.safeParse(raw);
  if (!parsed.success || parsed.data.version !== target) {
    throw new Error(cliText("Cannot verify the target release requirements.", "无法确认目标版本的运行依赖，更新已停止。"));
  }
  const { engines, agentbot } = parsed.data;
  return { node: engines.node, ...agentbot?.requirements };
}

function minimumVersion(range: string) {
  const parts = range.slice(2).split(".");
  while (parts.length < 3) parts.push("0");
  return parts.join(".");
}

export async function checkUpdateRequirements(
  requirements: ReturnType<typeof releaseRequirements>,
  config: { agents: AppConfig["agents"]; feishu: Pick<AppConfig["feishu"], "appId" | "appSecret"> },
  run: AgentCommandRunner = runAgentCommand, node = process.versions.node,
) {
  const feishuAppId = requireServerFeishuTransport(config.feishu) === "sdk" ? config.feishu.appId : undefined;
  if (compareSemanticVersions(node, minimumVersion(requirements.node)) < 0) {
    throw new Error(cliText(`Node.js ${node} installed; requires ${requirements.node}.`, `当前 Node.js ${node}，新版要求 ${requirements.node}。`));
  }
  const failures = await Promise.all(Object.entries(config.agents).map(async ([name, agent]) => {
    if (agent.kind !== "app-server") return;
    const family = configuredAgentFamily(agent.command, agent.args[0], name);
    if (!family) return;
    const range = requirements[family];
    if (!range) return;
    const spec = agentVersionCommand(agent);
    const label = `${agent.title} (${name})`;
    if (!spec) return cliText(`${label}: cannot verify the configured command (requires ${range}).`,
      `${label} 无法验证配置的启动命令，要求 ${range}。`);
    const result = await run(spec);
    const version = commandVersion(result);
    if (!version) {
      const reason = versionFailure(result);
      const detail = reason === "timeout" ? cliText("version check exceeded 60 s", "版本检测超时（60 秒）")
        : reason === "missing" ? cliText("command not found", "未找到命令") : cliText("version check failed", "无法获取版本");
      return cliText(`${label}: ${detail}; requires ${range}.`, `${label}：${detail}，新版要求 ${range}。`);
    }
    if (compareSemanticVersions(version, minimumVersion(range)) < 0) {
      return cliText(`${label}: ${version} installed; update to ${range} first.`, `${label} 当前为 ${version}，请先升级到 ${range}。`);
    }
  }));
  if (failures.some(Boolean)) throw new Error(failures.filter(Boolean).join("\n"));
  return feishuAppId;
}
