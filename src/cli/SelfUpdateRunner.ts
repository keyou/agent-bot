import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SELF_UPDATE_PLAN_VERSION = 1;
export const SELF_UPDATE_RECOVERY_ATTEMPTS_ENV = "AGENT_BOT_UPDATE_RECOVERY_ATTEMPTS";

export interface SelfUpdatePlan {
  schemaVersion: typeof SELF_UPDATE_PLAN_VERSION;
  packageName: string;
  fromVersion: string;
  toVersion: string;
  packageRoot: string;
  candidateTarball: string;
  backupTarball: string;
  backupPackageRoot: string;
  lockPath: string;
  lockToken: string;
  pendingMarkerPath: string;
  databasePath: string;
  controlEndpoint: string;
  workingDirectory: string;
  restartService: boolean;
  preparationPid?: number;
  recoveryAttemptIds?: string[];
  reason?: string;
  notificationSessionId?: string;
  notificationTarget?: { contextKey: string; replyMessageId?: string };
  notificationMessageId?: string;
  resultPath: string;
  logPath: string;
}

export interface SelfUpdateResult {
  status: "updated" | "rolled-back" | "failed";
  fromVersion: string;
  toVersion: string;
  activeVersion?: string;
  initialized?: boolean;
  serviceReady?: boolean;
  fallback?: "npm" | "backup";
  error?: string;
  rollbackError?: string;
  completedAt: string;
}

interface CommandResult {
  status: number;
  stdout: string;
  stderr: string;
  error?: Error;
}

interface DatabaseBackup {
  directory: string;
  entries: Array<{ sourcePath: string; backupPath: string; existed: boolean }>;
}

class ProcessExitTimeoutError extends Error {
  constructor(readonly pids: number[]) {
    super(`Timed out waiting for Agent Bot processes to exit: ${pids.join(", ")}.`);
  }
}

export interface SelfUpdateRunnerDependencies {
  runNpm(args: string[], cwd: string): CommandResult;
  validatePackage(
    packageRoot: string,
    packageName: string,
    version: string,
  ): void;
  initializeProfile(packageRoot: string, cwd: string): CommandResult;
  startSupervisor(packageRoot: string, cwd: string): number | undefined | Promise<number>;
  waitForServer(endpoint: string, timeoutMs: number): Promise<boolean>;
  stopServer(endpoint: string, supervisorPid?: number): Promise<void>;
  waitForProcesses(pids: number[], timeoutMs: number): Promise<void>;
  forceTerminateProcesses(pids: number[]): Promise<void>;
  now(): Date;
  notifyProgress?(plan: SelfUpdatePlan, message: string, result?: SelfUpdateResult): Promise<void>;
}

export async function applySelfUpdatePlan(
  plan: SelfUpdatePlan,
  waitPids: number[] = [],
  dependencies: SelfUpdateRunnerDependencies = defaultDependencies,
): Promise<SelfUpdateResult> {
  waitPids = [...new Set([...waitPids, ...(plan.preparationPid ? [plan.preparationPid] : [])])];
  const result = await runSelfUpdatePlan(plan, waitPids, dependencies);
  const message = result.status === "updated" ? `更新完成，当前版本 ${result.activeVersion}。`
    : result.status === "rolled-back" ? `更新失败，已恢复 ${result.activeVersion}。`
      : result.serviceReady ? "更新失败，旧服务仍在线，未能完成重启。" : "更新失败，服务未能自动恢复。";
  await reportUpdateProgress(plan, dependencies, message, result);
  return result;
}

async function runSelfUpdatePlan(
  plan: SelfUpdatePlan,
  waitPids: number[],
  dependencies: SelfUpdateRunnerDependencies,
): Promise<SelfUpdateResult> {
  validatePlan(plan);
  assertUpdateLock(plan);
  process.env[SELF_UPDATE_RECOVERY_ATTEMPTS_ENV] = JSON.stringify(plan.recoveryAttemptIds ?? []);
  markUpdateRunning(plan);
  fs.mkdirSync(path.dirname(plan.logPath), { recursive: true });
  const log = (event: string, data: Record<string, unknown> = {}): void => {
    fs.appendFileSync(
      plan.logPath,
      `${JSON.stringify({
        timestamp: dependencies.now().toISOString(),
        event,
        ...data,
      })}\n`,
    );
  };

  try {
    log("update_started", {
      fromVersion: plan.fromVersion,
      toVersion: plan.toVersion,
      waitPids,
    });
    try {
      await Promise.all([
        (async () => {
          try {
            await dependencies.waitForProcesses(waitPids, 10_000);
          } catch (error) {
            const remainingPids = error instanceof ProcessExitTimeoutError ? error.pids : waitPids;
            log("old_process_exit_timeout", { waitPids: remainingPids, error: errorMessage(error) });
            await dependencies.forceTerminateProcesses(remainingPids);
            await dependencies.waitForProcesses(remainingPids, 5_000);
            log("old_processes_force_terminated", { waitPids: remainingPids });
          }
        })(),
        reportUpdateProgress(plan, dependencies, "正在等待旧进程退出；超过 10 秒将强制终止本次更新涉及的旧进程……"),
      ]);
    } catch (error) {
      return await recoverBeforeInstallation(
        plan,
        errorMessage(error),
        dependencies,
        log,
      );
    }

    let databaseBackup: DatabaseBackup;
    try {
      await reportUpdateProgress(plan, dependencies, "正在备份任务数据库……");
      databaseBackup = createDatabaseBackup(plan);
      log("database_backup_created", {
        directory: databaseBackup.directory,
        files: databaseBackup.entries.filter((entry) => entry.existed).length,
      });
    } catch (error) {
      return await recoverBeforeInstallation(
        plan,
        `Could not back up Agent Bot state: ${errorMessage(error)}`,
        dependencies,
        log,
      );
    }

    let startedSupervisorPid: number | undefined;
    try {
      await reportUpdateProgress(plan, dependencies, `正在安装 Agent Bot ${plan.toVersion}……`);
      installTarball(
        plan.candidateTarball,
        plan.workingDirectory,
        dependencies,
        log,
      );
      await reportUpdateProgress(plan, dependencies, "正在校验已安装版本……");
      dependencies.validatePackage(
        plan.packageRoot,
        plan.packageName,
        plan.toVersion,
      );
      await reportUpdateProgress(plan, dependencies, "正在初始化更新后的配置……");
      initializeUpdatedProfile(plan, dependencies, log);
      if (plan.restartService) {
        await reportUpdateProgress(plan, dependencies, "正在启动服务并等待就绪……");
        startedSupervisorPid = await dependencies.startSupervisor(
          plan.packageRoot,
          plan.workingDirectory,
        );
        if (!(await dependencies.waitForServer(plan.controlEndpoint, 60_000))) {
          throw new Error(
            "The updated Agent Bot service did not become ready within 60 seconds.",
          );
        }
      }
      const result: SelfUpdateResult = {
        status: "updated",
        fromVersion: plan.fromVersion,
        toVersion: plan.toVersion,
        activeVersion: plan.toVersion,
        initialized: true,
        ...(plan.restartService ? { serviceReady: true } : {}),
        completedAt: dependencies.now().toISOString(),
      };
      writeResult(plan.resultPath, result);
      log("update_completed", { ...result });
      return result;
    } catch (error) {
      const message = errorMessage(error);
      log("update_failed", { error: message });
      if (plan.restartService) {
        try {
          await dependencies.stopServer(plan.controlEndpoint, startedSupervisorPid);
        } catch (stopError) {
          const result: SelfUpdateResult = {
            status: "failed", fromVersion: plan.fromVersion, toVersion: plan.toVersion,
            error: message, rollbackError: `Could not stop the updated service: ${errorMessage(stopError)}`,
            completedAt: dependencies.now().toISOString(),
          };
          writeResult(plan.resultPath, result);
          log("updated_service_stop_failed", { ...result });
          return result;
        }
      }
      await reportUpdateProgress(plan, dependencies, `安装或启动失败，正在回滚……\n失败原因：${message}`);
      return await rollback(plan, message, databaseBackup, dependencies, log);
    }
  } finally {
    releaseUpdateLock(plan);
  }
}

async function recoverBeforeInstallation(
  plan: SelfUpdatePlan,
  waitError: string,
  dependencies: SelfUpdateRunnerDependencies,
  log: (event: string, data?: Record<string, unknown>) => void,
): Promise<SelfUpdateResult> {
  log("update_aborted_before_install", { error: waitError });
  let recoveryError: string | undefined;
  if (plan.restartService) {
    try {
      if (await dependencies.waitForServer(plan.controlEndpoint, 2_000)) {
        const result: SelfUpdateResult = {
          status: "failed", fromVersion: plan.fromVersion, toVersion: plan.toVersion,
          activeVersion: plan.fromVersion, serviceReady: true, error: waitError,
          completedAt: dependencies.now().toISOString(),
        };
        writeResult(plan.resultPath, result);
        log("old_service_restart_failed", { ...result });
        return result;
      }
      process.env.AGENT_BOT_RESTART_REASON = `Agent Bot update aborted; running backup ${plan.fromVersion}`;
      dependencies.validatePackage(
        plan.backupPackageRoot,
        plan.packageName,
        plan.fromVersion,
      );
      await dependencies.startSupervisor(
        plan.backupPackageRoot,
        plan.workingDirectory,
      );
      if (!(await dependencies.waitForServer(plan.controlEndpoint, 60_000))) {
        throw new Error("The backup Agent Bot service did not become ready within 60 seconds.");
      }
      const result: SelfUpdateResult = {
        status: "rolled-back",
        fromVersion: plan.fromVersion,
        toVersion: plan.toVersion,
        activeVersion: plan.fromVersion,
        serviceReady: true,
        fallback: "backup",
        error: waitError,
        completedAt: dependencies.now().toISOString(),
      };
      writeResult(plan.resultPath, result);
      log("preinstall_recovery_completed", { ...result });
      return result;
    } catch (error) {
      recoveryError = errorMessage(error);
    }
  }
  const result: SelfUpdateResult = {
    status: "failed",
    fromVersion: plan.fromVersion,
    toVersion: plan.toVersion,
    error: waitError,
    ...(recoveryError ? { rollbackError: recoveryError } : {}),
    completedAt: dependencies.now().toISOString(),
  };
  writeResult(plan.resultPath, result);
  log("preinstall_recovery_failed", { ...result });
  return result;
}

async function rollback(
  plan: SelfUpdatePlan,
  updateError: string,
  databaseBackup: DatabaseBackup,
  dependencies: SelfUpdateRunnerDependencies,
  log: (event: string, data?: Record<string, unknown>) => void,
): Promise<SelfUpdateResult> {
  let rollbackError: string | undefined;
  let rollbackSupervisorPid: number | undefined;
  try {
    installTarball(
      plan.backupTarball,
      plan.workingDirectory,
      dependencies,
      log,
    );
    dependencies.validatePackage(
      plan.packageRoot,
      plan.packageName,
      plan.fromVersion,
    );
    restoreDatabase(databaseBackup);
    if (plan.restartService) {
      process.env.AGENT_BOT_RESTART_REASON = `Agent Bot update failed; restored ${plan.fromVersion}`;
      rollbackSupervisorPid = await dependencies.startSupervisor(plan.packageRoot, plan.workingDirectory);
      if (!(await dependencies.waitForServer(plan.controlEndpoint, 60_000))) {
        throw new Error(
          "The restored Agent Bot service did not become ready within 60 seconds.",
        );
      }
    }
    const result: SelfUpdateResult = {
      status: "rolled-back",
      fromVersion: plan.fromVersion,
      toVersion: plan.toVersion,
      activeVersion: plan.fromVersion,
      ...(plan.restartService ? { serviceReady: true } : {}),
      fallback: "npm",
      error: updateError,
      completedAt: dependencies.now().toISOString(),
    };
    writeResult(plan.resultPath, result);
    log("rollback_completed", { ...result });
    return result;
  } catch (error) {
    rollbackError = errorMessage(error);
    log("npm_rollback_failed", { error: rollbackError });
    if (plan.restartService) {
      try {
        await dependencies.stopServer(plan.controlEndpoint, rollbackSupervisorPid);
      } catch (stopError) {
        const result: SelfUpdateResult = {
          status: "failed", fromVersion: plan.fromVersion, toVersion: plan.toVersion,
          error: updateError, rollbackError: `${rollbackError}; could not stop the restored service: ${errorMessage(stopError)}`,
          completedAt: dependencies.now().toISOString(),
        };
        writeResult(plan.resultPath, result);
        log("rollback_service_stop_failed", { ...result });
        return result;
      }
    }
  }

  if (plan.restartService) {
    try {
      dependencies.validatePackage(
        plan.backupPackageRoot,
        plan.packageName,
        plan.fromVersion,
      );
      restoreDatabase(databaseBackup);
      process.env.AGENT_BOT_RESTART_REASON = `Agent Bot update failed; running backup ${plan.fromVersion}`;
      await dependencies.startSupervisor(
        plan.backupPackageRoot,
        plan.workingDirectory,
      );
      if (!(await dependencies.waitForServer(plan.controlEndpoint, 60_000))) {
        throw new Error(
          "The backup Agent Bot service did not become ready within 60 seconds.",
        );
      }
      const result: SelfUpdateResult = {
        status: "rolled-back",
        fromVersion: plan.fromVersion,
        toVersion: plan.toVersion,
        activeVersion: plan.fromVersion,
        serviceReady: true,
        fallback: "backup",
        error: updateError,
        rollbackError,
        completedAt: dependencies.now().toISOString(),
      };
      writeResult(plan.resultPath, result);
      log("backup_service_started", { ...result });
      return result;
    } catch (error) {
      rollbackError = `${rollbackError ?? "npm rollback failed"}; backup start failed: ${errorMessage(error)}`;
    }
  }

  const result: SelfUpdateResult = {
    status: "failed",
    fromVersion: plan.fromVersion,
    toVersion: plan.toVersion,
    error: updateError,
    rollbackError,
    completedAt: dependencies.now().toISOString(),
  };
  writeResult(plan.resultPath, result);
  log("rollback_failed", { ...result });
  return result;
}

function installTarball(
  tarball: string,
  cwd: string,
  dependencies: SelfUpdateRunnerDependencies,
  log: (event: string, data?: Record<string, unknown>) => void,
): void {
  const result = dependencies.runNpm(
    ["install", "--global", "--no-audit", "--no-fund", tarball],
    cwd,
  );
  log("npm_install_finished", {
    tarball,
    status: result.status,
    stderr: sanitizeUpdateDiagnostic(result.stderr.trim()).slice(-4_000),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      result.stderr.trim() ||
        result.stdout.trim() ||
        `npm exited with ${result.status}.`,
    );
  }
}

function initializeUpdatedProfile(
  plan: SelfUpdatePlan,
  dependencies: SelfUpdateRunnerDependencies,
  log: (event: string, data?: Record<string, unknown>) => void,
): void {
  const result = dependencies.initializeProfile(plan.packageRoot, plan.workingDirectory);
  log("profile_initialization_finished", {
    status: result.status,
    stderr: sanitizeUpdateDiagnostic(result.stderr.trim()).slice(-4_000),
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      result.stderr.trim()
        || result.stdout.trim()
        || `agentbot init exited with ${result.status}.`,
    );
  }
}

export function validateInstalledPackage(
  packageRoot: string,
  packageName: string,
  version: string,
): void {
  const metadata = JSON.parse(
    fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"),
  ) as {
    name?: unknown;
    version?: unknown;
  };
  if (metadata.name !== packageName || metadata.version !== version) {
    throw new Error(
      `Installed package identity mismatch: expected ${packageName}@${version}, got ${String(metadata.name)}@${String(metadata.version)}.`,
    );
  }
  const cliEntry = path.join(packageRoot, "dist", "cli.js");
  const supervisorEntry = path.join(packageRoot, "dist", "supervisor.js");
  for (const required of [cliEntry, supervisorEntry]) {
    if (!fs.existsSync(required))
      throw new Error(`Updated package is missing ${required}.`);
  }
  const versionResult = runNode([cliEntry, "--version"], packageRoot);
  if (versionResult.status !== 0 || versionResult.stdout.trim() !== version) {
    throw new Error(
      `Updated CLI validation failed: ${versionResult.error?.message || versionResult.stderr.trim() || versionResult.stdout.trim() || `process exited with ${versionResult.status}`}.`,
    );
  }
  const helpResult = runNode([cliEntry, "--help"], packageRoot);
  if (helpResult.status !== 0 || !helpResult.stdout.includes("agentbot")) {
    throw new Error(
      `Updated CLI help validation failed: ${helpResult.error?.message || helpResult.stderr.trim() || helpResult.stdout.trim() || `process exited with ${helpResult.status}`}.`,
    );
  }
}

function startSupervisor(packageRoot: string, cwd: string): Promise<number> {
  const child = spawn(
    process.execPath,
    [path.join(packageRoot, "dist", "supervisor.js")],
    {
      cwd,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env: runtimeEnvironment(),
    },
  );
  return new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("spawn", () => { child.unref(); resolve(child.pid!); });
  });
}

function initializeProfile(packageRoot: string, cwd: string): CommandResult {
  return runNode([
    path.join(packageRoot, "dist", "cli.js"),
    "init",
    "--skip-feishu",
    "--json",
  ], cwd);
}

async function waitForServer(
  endpoint: string,
  timeoutMs: number,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const response = await sendControlRequest(
      endpoint,
      { action: "health" },
      1_000,
    ).catch(() => undefined);
    if (
      response?.ok &&
      isRecord(response.data) &&
      response.data.ready !== false
    )
      return true;
    await delay(500);
  }
  return false;
}

async function stopServer(
  endpoint: string,
  supervisorPid?: number,
): Promise<void> {
  const health = await sendControlRequest(endpoint, { action: "health" }, 1_000).catch(() => undefined);
  const data = isRecord(health?.data) ? health.data : undefined;
  const oldPids = [supervisorPid, data?.supervisorPid, data?.pid,
    ...(Array.isArray(data?.agents) ? data.agents.flatMap((agent: unknown) => isRecord(agent) ? [agent.pid] : []) : []),
  ].filter((pid): pid is number => typeof pid === "number" && Number.isInteger(pid) && pid > 0 && pid !== process.pid);
  await sendControlRequest(endpoint, { action: "server_stop" }, 2_000).catch(
    () => undefined,
  );
  try {
    await waitForProcesses(oldPids, 10_000);
  } catch (error) {
    const remainingPids = error instanceof ProcessExitTimeoutError ? error.pids : oldPids;
    await forceTerminateUpdateProcesses(remainingPids);
    await waitForProcesses(remainingPids, 5_000);
  }
}

async function waitForProcesses(
  pids: number[],
  timeoutMs: number,
): Promise<void> {
  const remaining = new Set(
    pids.filter((pid) => Number.isInteger(pid) && pid > 0),
  );
  const deadline = Date.now() + timeoutMs;
  while (remaining.size > 0 && Date.now() < deadline) {
    for (const pid of remaining) {
      if (!processExists(pid)) remaining.delete(pid);
    }
    if (remaining.size > 0) await delay(250);
  }
  if (remaining.size > 0) {
    throw new ProcessExitTimeoutError([...remaining]);
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return isRecord(error) && error.code === "EPERM";
  }
}

export async function forceTerminateUpdateProcesses(pids: number[]): Promise<void> {
  for (const pid of new Set(pids)) {
    if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid || !processExists(pid)) continue;
    if (process.platform === "win32") {
      // The process tree also contains this updater, so terminate only the recorded PIDs.
      const result = commandResult(spawnSync("taskkill.exe", ["/F", "/PID", String(pid)], {
        windowsHide: true, shell: false, encoding: "utf8", env: runtimeEnvironment(),
      }));
      if ((result.error || result.status !== 0) && processExists(pid)) {
        throw new Error(`Could not terminate Agent Bot process ${pid}: ${errorMessage(result.error ?? (result.stderr.trim() || result.stdout.trim() || `taskkill exited with ${result.status}`))}`);
      }
    } else {
      try { process.kill(pid, "SIGKILL"); } catch (error) {
        if (processExists(pid)) throw error;
      }
    }
  }
}

export function readSelfUpdateRecoveryAttemptIds(value: string | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(value ?? "[]");
    return Array.isArray(parsed) ? [...new Set(parsed.filter((id): id is string => typeof id === "string" && id.trim().length > 0))] : [];
  } catch { return []; }
}

function sendControlRequest(
  endpoint: string,
  request: Record<string, unknown>,
  timeoutMs: number,
): Promise<{ ok?: boolean; data?: unknown }> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(endpoint);
    let settled = false;
    let input = "";
    const finish = (operation: () => void): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      operation();
    };
    const timer = setTimeout(
      () => finish(() => reject(new Error("Control request timed out."))),
      timeoutMs,
    );
    socket.setEncoding("utf8");
    socket.once("connect", () => socket.write(`${JSON.stringify(request)}\n`));
    socket.on("data", (chunk: string) => {
      input += chunk;
      const newline = input.indexOf("\n");
      if (newline < 0) return;
      try {
        finish(() =>
          resolve(
            JSON.parse(input.slice(0, newline)) as {
              ok?: boolean;
              data?: unknown;
            },
          ),
        );
      } catch (error) {
        finish(() => reject(error));
      }
    });
    socket.once("error", (error) => finish(() => reject(error)));
    socket.once("end", () =>
      finish(() => reject(new Error("Control endpoint returned no response."))),
    );
  });
}

export function runNpmCommand(args: string[], cwd: string): CommandResult {
  const npmCli = resolveNpmCli();
  if (npmCli) return runNode([npmCli, ...args], cwd);
  if (process.platform === "win32") {
    return { status: 1, stdout: "", stderr: "Cannot locate npm-cli.js. Check the Node.js/npm installation and PATH; Windows updates require npm's JavaScript entry point." };
  }
  const result = spawnSync(
    "npm",
    args,
    {
      cwd,
      env: runtimeEnvironment(),
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    },
  );
  return commandResult(result);
}

export function resolveNpmCli(
  environment: NodeJS.ProcessEnv = process.env,
  executable = process.execPath,
): string | undefined {
  const searchPath = Object.entries(environment).find(([key]) => key.toLowerCase() === "path")?.[1];
  const candidates = [
    environment.npm_execpath,
    path.join(
      path.dirname(executable),
      "node_modules",
      "npm",
      "bin",
      "npm-cli.js",
    ),
    environment.APPDATA
      ? path.join(
          environment.APPDATA,
          "npm",
          "node_modules",
          "npm",
          "bin",
          "npm-cli.js",
        )
      : undefined,
    ...(searchPath?.split(path.delimiter) ?? []).map((directory) =>
      path.join(directory.replace(/^"|"$/g, ""), "node_modules", "npm", "bin", "npm-cli.js")),
  ];
  return candidates.find((candidate): candidate is string =>
    Boolean(candidate && path.basename(candidate) === "npm-cli.js" && fs.existsSync(candidate)),
  );
}

function runNode(args: string[], cwd: string): CommandResult {
  return commandResult(
    spawnSync(process.execPath, args, {
      cwd,
      env: runtimeEnvironment(),
      windowsHide: true,
      encoding: "utf8",
      maxBuffer: 32 * 1024 * 1024,
    }),
  );
}

function commandResult(result: ReturnType<typeof spawnSync>): CommandResult {
  return {
    status: result.status ?? 1,
    stdout:
      typeof result.stdout === "string"
        ? result.stdout
        : (result.stdout?.toString("utf8") ?? ""),
    stderr:
      typeof result.stderr === "string"
        ? result.stderr
        : (result.stderr?.toString("utf8") ?? ""),
    ...(result.error ? { error: result.error } : result.signal ? { error: new Error(`Command terminated by ${result.signal}.`) } : {}),
  };
}

function validatePlan(plan: SelfUpdatePlan): void {
  if (plan.schemaVersion !== SELF_UPDATE_PLAN_VERSION)
    throw new Error("Unsupported Agent Bot update plan.");
  for (const value of [
    plan.packageName,
    plan.fromVersion,
    plan.toVersion,
    plan.packageRoot,
    plan.candidateTarball,
    plan.backupTarball,
    plan.backupPackageRoot,
    plan.lockPath,
    plan.lockToken,
    plan.pendingMarkerPath,
    plan.databasePath,
    plan.controlEndpoint,
    plan.workingDirectory,
    plan.resultPath,
    plan.logPath,
  ]) {
    if (!value?.trim()) throw new Error("Agent Bot update plan is incomplete.");
  }
}

function createDatabaseBackup(plan: SelfUpdatePlan): DatabaseBackup {
  const directory = path.join(path.dirname(plan.resultPath), "database-backup");
  fs.mkdirSync(directory, { recursive: true });
  const sourcePaths = [
    plan.databasePath,
    `${plan.databasePath}-wal`,
    `${plan.databasePath}-shm`,
  ];
  const entries = sourcePaths.map((sourcePath, index) => {
    const existed = fs.existsSync(sourcePath);
    const backupPath = path.join(
      directory,
      `${index}-${path.basename(sourcePath)}`,
    );
    if (existed) fs.copyFileSync(sourcePath, backupPath);
    return { sourcePath, backupPath, existed };
  });
  fs.writeFileSync(
    path.join(directory, "manifest.json"),
    `${JSON.stringify({ entries }, null, 2)}\n`,
  );
  return { directory, entries };
}

function restoreDatabase(backup: DatabaseBackup): void {
  for (const entry of backup.entries) {
    fs.rmSync(entry.sourcePath, { force: true });
    if (!entry.existed) continue;
    fs.mkdirSync(path.dirname(entry.sourcePath), { recursive: true });
    fs.copyFileSync(entry.backupPath, entry.sourcePath);
  }
}

function assertUpdateLock(plan: SelfUpdatePlan): void {
  const lock = JSON.parse(fs.readFileSync(plan.lockPath, "utf8")) as {
    token?: unknown;
  };
  if (lock.token !== plan.lockToken)
    throw new Error("Agent Bot update lock is not owned by this operation.");
}

function releaseUpdateLock(plan: SelfUpdatePlan): void {
  try {
    const lock = JSON.parse(fs.readFileSync(plan.lockPath, "utf8")) as {
      token?: unknown;
    };
    if (lock.token === plan.lockToken)
      fs.rmSync(plan.lockPath, { force: true });
  } catch {
    // A missing or replaced lock belongs to no recoverable update operation.
  }
  try {
    const marker = JSON.parse(
      fs.readFileSync(plan.pendingMarkerPath, "utf8"),
    ) as { token?: unknown };
    if (marker.token === plan.lockToken)
      fs.rmSync(plan.pendingMarkerPath, { force: true });
  } catch {
    // A missing or replaced marker belongs to no recoverable update operation.
  }
}

function markUpdateRunning(plan: SelfUpdatePlan): void {
  writeSelfUpdateJson(plan.pendingMarkerPath, {
    token: plan.lockToken, phase: "running",
    planPath: path.join(path.dirname(plan.resultPath), "plan.json"),
    runnerPid: process.pid, startedAt: new Date().toISOString(),
  });
}

function writeResult(resultPath: string, result: SelfUpdateResult): void {
  writeSelfUpdateJson(resultPath, result);
}

export function writeSelfUpdateJson(resultPath: string, value: unknown): void {
  const temporaryPath = `${resultPath}.tmp`;
  fs.writeFileSync(temporaryPath, `${JSON.stringify(value, null, 2)}\n`);
  fs.renameSync(temporaryPath, resultPath);
}

async function reportUpdateProgress(
  plan: SelfUpdatePlan,
  dependencies: SelfUpdateRunnerDependencies,
  message: string,
  result?: SelfUpdateResult,
): Promise<void> {
  fs.mkdirSync(path.dirname(plan.logPath), { recursive: true });
  message = sanitizeUpdateDiagnostic(message);
  fs.appendFileSync(plan.logPath, JSON.stringify({ timestamp: dependencies.now().toISOString(), event: "update_progress", message }) + "\n");
  try {
    const attempts = result ? 3 : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try { await dependencies.notifyProgress?.(plan, message, result); break; } catch (error) {
        if (attempt + 1 === attempts) throw error;
        await delay(500);
      }
    }
  } catch (error) {
    fs.appendFileSync(plan.logPath, JSON.stringify({ event: "update_notification_failed", error: errorMessage(error) }) + "\n");
  }
}

function readPlan(planPath: string): SelfUpdatePlan {
  return JSON.parse(fs.readFileSync(planPath, "utf8")) as SelfUpdatePlan;
}

let notificationToken: { value: string; expiresAt: number } | undefined;

export async function notifySelfUpdateProgress(plan: SelfUpdatePlan, message: string, result?: SelfUpdateResult): Promise<void> {
  if (!plan.notificationMessageId) return;
  const appId = process.env.AGENT_BOT_UPDATE_APP_ID;
  const appSecret = process.env.AGENT_BOT_UPDATE_APP_SECRET;
  if (!appId || !appSecret) throw new Error("Update card credentials are unavailable.");
  if (!notificationToken || notificationToken.expiresAt <= Date.now()) {
    const response = await fetch("https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal", {
      method: "POST", headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: appId, app_secret: appSecret }), signal: AbortSignal.timeout(5_000),
    });
    const data = await response.json() as { code?: number; tenant_access_token?: string; expire?: number };
    if (!response.ok || data.code !== 0 || !data.tenant_access_token) throw new Error(`Update card authentication failed (HTTP ${response.status}, code ${data.code}).`);
    notificationToken = { value: data.tenant_access_token, expiresAt: Date.now() + ((data.expire ?? 7200) - 60) * 1000 };
  }
  const diagnostic = sanitizeUpdateDiagnostic([result?.error, result?.rollbackError].filter(Boolean).join("\n")).slice(-3000);
  const content = [sanitizeUpdateDiagnostic(message).slice(-3000), diagnostic ? `失败原因：${diagnostic}` : ""].filter(Boolean).join("\n");
  const literal = content.split(/\r?\n/).map((line) => `\`${line.replaceAll("`", "'")}\``).join("\n");
  const card = {
    schema: "2.0", config: { update_multi: true, width_mode: "fill" },
    header: { title: { tag: "plain_text", content: "Agent Bot 更新" }, template: result ? result.status === "updated" ? "green" : "red" : "blue" },
    body: { elements: [
      { tag: "markdown", content: `**${plan.fromVersion} → ${plan.toVersion}**` },
      { tag: "markdown", content: literal },
    ] },
  };
  const response = await fetch(`https://open.feishu.cn/open-apis/im/v1/messages/${encodeURIComponent(plan.notificationMessageId)}`, {
    method: "PATCH", headers: { Authorization: `Bearer ${notificationToken.value}`, "Content-Type": "application/json" },
    body: JSON.stringify({ content: JSON.stringify(card) }), signal: AbortSignal.timeout(5_000),
  });
  const data = await response.json() as { code?: number };
  if (!response.ok || data.code !== 0) {
    notificationToken = undefined;
    throw new Error(`Update card refresh failed (HTTP ${response.status}, code ${data.code}).`);
  }
}

function writeFatalResult(
  plan: SelfUpdatePlan | undefined,
  error: unknown,
): void {
  if (!plan) return;
  const result: SelfUpdateResult = {
    status: "failed",
    fromVersion: plan.fromVersion,
    toVersion: plan.toVersion,
    error: errorMessage(error),
    completedAt: new Date().toISOString(),
  };
  try {
    writeResult(plan.resultPath, result);
  } catch {
    // There is no further recovery path if even the result file cannot be written.
  }
}

function parseWaitPids(args: string[]): number[] {
  const pids: number[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== "--wait-pid") continue;
    const pid = Number(args[index + 1]);
    if (Number.isInteger(pid) && pid > 0) pids.push(pid);
    index += 1;
  }
  return pids;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object";
}

function errorMessage(error: unknown): string {
  return sanitizeUpdateDiagnostic(error instanceof Error ? error.message : String(error));
}

function runtimeEnvironment(): NodeJS.ProcessEnv {
  const environment = { ...process.env };
  delete environment.AGENT_BOT_UPDATE_APP_ID;
  delete environment.AGENT_BOT_UPDATE_APP_SECRET;
  return environment;
}

export function sanitizeUpdateDiagnostic(text: string): string {
  let result = text.replace(/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi, "$1[redacted]@")
    .replace(/((?:_authToken|token|secret|password|api[_-]?key)\s*[=:]\s*)[^\s&,;]+/gi, "$1[redacted]");
  for (const [key, value] of Object.entries(process.env)) {
    if (/token|secret|password|api.?key/i.test(key) && value && value.length >= 4) result = result.split(value).join("[redacted]");
  }
  return result;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

const defaultDependencies: SelfUpdateRunnerDependencies = {
  runNpm: runNpmCommand,
  validatePackage: validateInstalledPackage,
  initializeProfile,
  startSupervisor,
  waitForServer,
  stopServer,
  waitForProcesses,
  forceTerminateProcesses: forceTerminateUpdateProcesses,
  now: () => new Date(),
  notifyProgress: notifySelfUpdateProgress,
};

const invokedDirectly =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));
if (invokedDirectly) {
  const planPath = process.argv[2];
  let plan: SelfUpdatePlan | undefined;
  void (async () => {
    if (!planPath) throw new Error("Missing Agent Bot update plan path.");
    plan = readPlan(planPath);
    validatePlan(plan);
    assertUpdateLock(plan);
    if (process.send) {
      await new Promise<void>((resolve, reject) => process.send!({ status: "ready" }, (error: Error | null) => error ? reject(error) : resolve()));
      if (process.connected) process.disconnect();
    }
    const result = await applySelfUpdatePlan(
      plan,
      parseWaitPids(process.argv.slice(3)),
    );
    if (result.status !== "updated") process.exitCode = 1;
  })().catch(async (error: unknown) => {
    writeFatalResult(plan, error);
    if (plan) await reportUpdateProgress(plan, defaultDependencies, `更新失败：${errorMessage(error)}`, {
      status: "failed", fromVersion: plan.fromVersion, toVersion: plan.toVersion, error: errorMessage(error), completedAt: new Date().toISOString(),
    }).catch(() => undefined);
    process.stderr.write(errorMessage(error) + "\n");
    process.exitCode = 1;
  });
}
