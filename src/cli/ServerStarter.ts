import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../config/loadConfig.js";
import type { AppConfig } from "../config/schema.js";
import { requireServerFeishuTransport } from "../feishu/transport.js";
import {
  nodeDiagnosticReportArguments,
  prepareCrashReportDirectory,
  resolveSupervisorDiagnosticsPaths,
} from "../supervision/SupervisorDiagnostics.js";
import { refreshedSystemEnvironment } from "../supervision/systemEnvironment.js";
import { controlEndpoint } from "./controlProtocol.js";
import { cliText } from "./i18n.js";
import {
  isServerReachable,
  readServerReadiness,
  sendControlRequest,
  type ServerReadiness,
} from "./LocalControlClient.js";

export interface ServerStartResult extends ServerReadiness {
  status: "started" | "already-running";
}

export type InitializationServerResult =
  | ServerStartResult
  | { status: "restart-scheduled" };

export interface ServerStarterDependencies {
  readiness(endpoint: string): Promise<ServerReadiness | undefined>;
  isReachable(endpoint: string): Promise<boolean>;
  waitUntilRunning(endpoint: string, timeoutMs: number): Promise<ServerReadiness | undefined>;
  spawnSupervisor(config: AppConfig): void;
}

const SERVER_START_TIMEOUT_MS = 45_000;

interface InitializationServerDependencies {
  loadConfig(configPath?: string): AppConfig;
  startServer(config: AppConfig): Promise<ServerStartResult>;
  restartServer(config: AppConfig): Promise<void>;
}

export async function startInitializedServer(
  options: { skipFeishu: boolean; configPath?: string },
  dependencies: InitializationServerDependencies = defaultInitializationDependencies,
): Promise<InitializationServerResult> {
  const config = dependencies.loadConfig(options.configPath);
  const result = await dependencies.startServer(config);
  if (result.status !== "already-running") return result;
  await dependencies.restartServer(config);
  return { status: "restart-scheduled" };
}

export async function startServer(
  config: AppConfig,
  dependencies: ServerStarterDependencies = defaultDependencies,
): Promise<ServerStartResult> {
  requireServerFeishuTransport(config.feishu);
  const endpoint = controlEndpoint(config.storage.sqlitePath);

  const ready = await dependencies.readiness(endpoint);
  if (ready) return { status: "already-running", ...ready };
  if (await dependencies.isReachable(endpoint)) {
    const running = await dependencies.waitUntilRunning(endpoint, SERVER_START_TIMEOUT_MS);
    if (!running) {
      throw new Error(cliText(
        "The Agent Bot server started but did not become ready. Check the logs.",
        "Agent Bot 服务已启动，但尚未就绪。请检查日志。",
      ));
    }
    return { status: "started", ...running };
  }

  dependencies.spawnSupervisor(config);
  const running = await dependencies.waitUntilRunning(endpoint, SERVER_START_TIMEOUT_MS);
  if (!running) {
    throw new Error(cliText(
      "The Supervisor started, but the server did not become ready within 45 seconds. Check the logs.",
      "Supervisor 已启动，但服务未能在 45 秒内就绪。请检查日志。",
    ));
  }
  return { status: "started", ...running };
}

const defaultDependencies: ServerStarterDependencies = {
  readiness: readServerReadiness,
  isReachable: isServerReachable,
  waitUntilRunning: waitForServer,
  spawnSupervisor: (config) => {
    const entry = fileURLToPath(new URL("../supervisor.js", import.meta.url));
    const reportDirectory = resolveSupervisorDiagnosticsPaths(config).crashReportDirectory;
    prepareCrashReportDirectory(reportDirectory);
    const environmentRefresh = refreshedSystemEnvironment();
    const child = spawn(process.execPath, [
      ...nodeDiagnosticReportArguments(reportDirectory),
      entry,
    ], {
      cwd: process.cwd(),
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env: {
        ...environmentRefresh.environment,
        AGENT_BOT_RESTART_REASON: "通过 Agent Bot CLI 启动",
      },
    });
    child.unref();
  },
};

const defaultInitializationDependencies: InitializationServerDependencies = {
  loadConfig,
  startServer: (config) => startServer(config),
  restartServer: async (config) => {
    const response = await sendControlRequest(controlEndpoint(config.storage.sqlitePath), {
      action: "server_restart",
      mode: "safe",
      reason: "Agent Bot 初始化完成，需要加载当前版本",
    });
    if (!response.ok) {
      throw new Error(response.message?.trim() || cliText(
        "Could not schedule the Agent Bot restart after initialization.",
        "初始化完成后无法安排 Agent Bot 重启。",
      ));
    }
  },
};

async function waitForServer(endpoint: string, timeoutMs: number): Promise<ServerReadiness | undefined> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const ready = await readServerReadiness(endpoint);
    if (ready) return ready;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  return undefined;
}
