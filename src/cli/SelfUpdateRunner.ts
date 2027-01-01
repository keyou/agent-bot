import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SELF_UPDATE_PLAN_VERSION = 1;
export const SELF_UPDATE_RECOVERY_ATTEMPTS_ENV = "AGENT_BOT_UPDATE_RECOVERY_ATTEMPTS";
export const ROLLBACK_VERSION_ENV = "AGENT_BOT_ROLLBACK_VERSION";

export interface UpdateWorkspace {
  port: number;
  binding: string;
  device?: string;
  online: boolean;
}

export interface SelfUpdatePlan {
  schemaVersion: typeof SELF_UPDATE_PLAN_VERSION;
  packageName: string;
  fromVersion: string;
  toVersion: string;
  packageRoot: string;
  configPath: string;
  feishuAppId?: string;
  workspace?: UpdateWorkspace;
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
  pendingConnections?: string[];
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

interface ServiceVerification {
  version: string;
  appId?: string;
  workspace?: UpdateWorkspace;
  supervisorPid: number;
  restoring?: boolean;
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
  startSupervisor(packageRoot: string, cwd: string, restoreVersion?: string): Promise<number>;
  waitForServer(endpoint: string, timeoutMs: number, verify?: ServiceVerification): Promise<boolean | string[]>;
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
    : result.status === "rolled-back" && result.pendingConnections?.length ? `已回滚至 ${result.activeVersion}，本机服务已启动，仍在重连：${result.pendingConnections.join("、")}。`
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
  const log = (event: string, data: Record<string, unknown> = {}): void =>
    appendLog(plan, { timestamp: dependencies.now().toISOString(), event, ...data });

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
        if (!(await dependencies.waitForServer(plan.controlEndpoint, 90_000, {
          version: plan.toVersion, appId: plan.feishuAppId, workspace: plan.workspace, supervisorPid: startedSupervisorPid,
        }))) {
          throw new Error("The updated Agent Bot service did not become ready within 90 seconds.");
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
      const pid = await dependencies.startSupervisor(
        plan.backupPackageRoot,
        plan.workingDirectory,
        plan.fromVersion,
      );
      const readiness = await waitForRestoredServer(plan, pid, dependencies);
      const result: SelfUpdateResult = {
        status: "rolled-back",
        fromVersion: plan.fromVersion,
        toVersion: plan.toVersion,
        activeVersion: plan.fromVersion,
        serviceReady: true,
        fallback: "backup",
        ...(Array.isArray(readiness) && { pendingConnections: readiness }),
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
  const failures: string[] = [];
  // Restore state once, never overwrite work an old Worker might already have
  // accepted when a subsequent health check is slow.
  let restored = false;
  for (const method of ["snapshot", "backup", "npm"] as const) {
    if (method === "backup" && !plan.restartService) continue;
    const root = method === "backup" ? plan.backupPackageRoot : plan.packageRoot;
    let pid: number | undefined;
    try {
      if (!restored) {
        restoreDatabase(databaseBackup);
        restored = true;
      }
      if (method === "snapshot") {
        restorePackageSnapshot(plan, log);
      } else if (method === "npm") {
        installTarball(plan.backupTarball, plan.workingDirectory, dependencies, log);
      }
      dependencies.validatePackage(root, plan.packageName, plan.fromVersion);
      let readiness: boolean | string[] = false;
      if (plan.restartService) {
        process.env.AGENT_BOT_RESTART_REASON = `Agent Bot update failed; restored ${plan.fromVersion}`;
        pid = await dependencies.startSupervisor(root, plan.workingDirectory, plan.fromVersion);
        readiness = await waitForRestoredServer(plan, pid, dependencies);
      }
      const result: SelfUpdateResult = {
        status: "rolled-back", fromVersion: plan.fromVersion, toVersion: plan.toVersion,
        activeVersion: plan.fromVersion, fallback: method === "npm" ? "npm" : "backup",
        ...(plan.restartService && { serviceReady: true }),
        ...(Array.isArray(readiness) && { pendingConnections: readiness }),
        error: updateError, completedAt: dependencies.now().toISOString(),
      };
      // A failed receipt must never take a working recovery offline again.
      try { writeResult(plan.resultPath, result); }
      catch (error) { log("rollback_receipt_failed", { error: errorMessage(error) }); }
      log("rollback_completed", { method, ...result });
      return result;
    } catch (error) {
      const reason = errorMessage(error);
      failures.push(`${method}: ${reason}`);
      log("rollback_attempt_failed", { method, error: reason });
      if (pid && method !== "npm") {
        try {
          await dependencies.stopServer(plan.controlEndpoint, pid);
        } catch (stopError) {
          failures.push(`Could not stop the restored service: ${errorMessage(stopError)}`);
          break;
        }
      }
    }
  }
  const result: SelfUpdateResult = {
    status: "failed", fromVersion: plan.fromVersion, toVersion: plan.toVersion,
    error: updateError, rollbackError: failures.join("; "), completedAt: dependencies.now().toISOString(),
  };
  writeResult(plan.resultPath, result);
  log("rollback_failed", { ...result });
  return result;
}

async function waitForRestoredServer(
  plan: SelfUpdatePlan,
  supervisorPid: number,
  dependencies: SelfUpdateRunnerDependencies,
) {
  const ready = await dependencies.waitForServer(plan.controlEndpoint, 90_000, {
    version: plan.fromVersion, appId: plan.feishuAppId, workspace: plan.workspace, supervisorPid, restoring: true,
  });
  if (!ready) throw new Error("The restored service did not become ready within 90 seconds.");
  return ready;
}

function restorePackageSnapshot(
  plan: SelfUpdatePlan,
  log: (event: string, data?: Record<string, unknown>) => void,
): void {
  const root = path.resolve(plan.packageRoot);
  const expected = path.resolve(path.dirname(plan.lockPath), "@keyou007", "agent-bot");
  if (root !== expected || plan.packageName !== "@keyou007/agent-bot") {
    throw new Error("Unexpected global Agent Bot installation path.");
  }
  const installed = fs.existsSync(root);
  if (installed) {
    const metadata = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    if (!fs.lstatSync(root).isDirectory() || metadata.name !== plan.packageName ||
        ![plan.fromVersion, plan.toVersion].includes(metadata.version)) {
      throw new Error("Refusing to replace an unexpected package.");
    }
  }

  // Copy across volumes first. The two renames must be on the installation
  // filesystem, and the independent Profile backup must remain bootable.
  const staging = fs.mkdtempSync(path.join(path.dirname(root), ".agent-bot-restore-"));
  const replacement = path.join(staging, "replacement");
  const displaced = path.join(staging, "displaced");
  let preserve = false;
  try {
    if (!fs.lstatSync(plan.backupPackageRoot).isDirectory()) throw new Error("Missing package snapshot.");
    fs.cpSync(plan.backupPackageRoot, replacement, { recursive: true, verbatimSymlinks: true });
    const snapshot = JSON.parse(fs.readFileSync(path.join(replacement, "package.json"), "utf8"));
    if (snapshot.name !== plan.packageName || snapshot.version !== plan.fromVersion) {
      throw new Error("Incorrect package snapshot.");
    }
    if (installed) fs.renameSync(root, displaced);
    try {
      fs.renameSync(replacement, root);
    } catch (error) {
      if (installed) {
        preserve = true;
        fs.renameSync(displaced, root);
        preserve = false;
      }
      throw error;
    }
  } finally {
    if (!preserve) {
      try { fs.rmSync(staging, { recursive: true, force: true }); }
      catch (error) { log("rollback_cleanup_failed", { staging, error: errorMessage(error) }); }
    }
  }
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

function startSupervisor(packageRoot: string, cwd: string, restoreVersion?: string): Promise<number> {
  const env = runtimeEnvironment();
  if (restoreVersion) env[ROLLBACK_VERSION_ENV] = restoreVersion;
  const child = spawn(
    process.execPath,
    [path.join(packageRoot, "dist", "supervisor.js")],
    {
      cwd: restoreVersion && !fs.existsSync(cwd) ? packageRoot : cwd,
      detached: true,
      windowsHide: true,
      stdio: "ignore",
      env,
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

function pendingConnections(verify: ServiceVerification, data: Record<string, unknown>): string[] {
  const { workspace, appId } = verify;
  const current = isRecord(data.workspace) ? data.workspace : undefined;
  const sameDevice = !!workspace?.device && current?.device === workspace.device;
  if (!workspace?.online && !appId) {
    if (workspace && (!current || current.port !== workspace.port || current.binding !== workspace.binding)) {
      throw new Error("原 Workspace 监听地址或访问策略未恢复。");
    }
    if (workspace?.device && !sameDevice) throw new Error("原 Workspace 设备注册未恢复。");
    return [];
  }

  // Either original remote entry is sufficient. A failed peer must not veto
  // one that is already connected or still has a chance to reconnect.
  const state = isRecord(data.feishu) ? data.feishu.state : undefined;
  const sameBot = !!appId && data.feishuAppId === appId && state !== "disabled";
  if ((sameDevice && current?.online === true) || (sameBot && state === "connected")) return [];

  const waitingForDevice = workspace?.online && (sameDevice || data.workspaceStarting === true);
  const waitingForBot = sameBot && (verify.restoring || state !== "failed");
  if (!waitingForDevice && !waitingForBot) {
    if (workspace?.online && !sameDevice) throw new Error("原 Workspace 设备注册未恢复。");
    if (!sameBot) throw new Error("飞书机器人配置缺失或已变化。");
    throw new Error("新版飞书连接失败，请检查网络及机器人凭据。");
  }
  const pending: string[] = [];
  if (workspace?.online) pending.push("Workspace");
  if (appId) pending.push("Feishu");
  return pending;
}

export async function waitForServer(
  endpoint: string,
  timeoutMs: number,
  verify?: ServiceVerification,
  request = sendControlRequest,
): Promise<boolean | string[]> {
  let deadline = Date.now() + timeoutMs;
  let connecting = false;
  let pending: string[] = [];
  while (Date.now() < deadline) {
    const response = await request(endpoint, { action: "health" }, 1_000).catch(() => undefined);
    pending = [];
    if (response?.ok && isRecord(response.data)) {
      const data = response.data;
      if (typeof data.startupError === "string" && data.startupError) throw new Error(data.startupError);
      if (!verify && data.ready === true) return true;
      if (verify && (verify.restoring ? data.ready : data.localReady) === true) {
        if (data.version !== verify.version || data.supervisorPid !== verify.supervisorPid) {
          throw new Error("Unexpected service identity during update verification.");
        }
        pending = pendingConnections(verify, data);
        if (!pending.length) return true;
        if (!connecting) {
          connecting = true;
          deadline = Date.now() + 90_000;
        }
      }
    }
    await delay(500);
  }
  // Keep the known-good Worker and its retry loops alive through an outage.
  // A local health response is not proof that the remote channels recovered.
  if (pending.length && verify?.restoring) return pending;
  if (pending.length) throw new Error(`新版 ${pending.join("、")} 连接超时（90 秒）。`);
  return false;
}

async function stopServer(
  endpoint: string,
  supervisorPid?: number,
): Promise<void> {
  const health = await sendControlRequest(endpoint, { action: "health" }, 1_000).catch(() => undefined);
  const data = isRecord(health?.data) ? health.data : undefined;
  if (data && (!supervisorPid || data.supervisorPid !== supervisorPid)) {
    throw new Error("The running service does not belong to this update; refusing to stop it.");
  }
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
  const timeout = 300_000;
  if (npmCli) return runNode([npmCli, ...args], cwd, timeout);
  if (process.platform === "win32") {
    return { status: 1, stdout: "", stderr: "Cannot locate npm-cli.js. Check the Node.js/npm installation and PATH; Windows updates require npm's JavaScript entry point." };
  }
  const result = spawnSync(
    "npm",
    args,
    {
      cwd,
      timeout,
      killSignal: "SIGKILL",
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

function runNode(args: string[], cwd: string, timeout = 90_000): CommandResult {
  return commandResult(
    spawnSync(process.execPath, args, {
      cwd,
      timeout,
      killSignal: "SIGKILL",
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
    plan.configPath,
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
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  const home = path.resolve(path.dirname(plan.pendingMarkerPath), "..");
  const sourcePaths = [
    plan.databasePath,
    `${plan.databasePath}-wal`,
    `${plan.databasePath}-shm`,
    plan.configPath, path.join(home, ".env"), path.join(home, "data", "initialization.json"),
    path.join(home, "kaka.yaml"), path.join(home, "responses-apis.yaml"),
    ...(plan.workspace ? [path.join(path.dirname(plan.databasePath), "file-viewer", "port")] : []),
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
    if (!entry.existed) {
      fs.rmSync(entry.sourcePath, { force: true });
      continue;
    }
    fs.mkdirSync(path.dirname(entry.sourcePath), { recursive: true });
    const temporary = entry.sourcePath + ".restore-" + process.pid;
    fs.copyFileSync(entry.backupPath, temporary, fs.constants.COPYFILE_EXCL);
    try { fs.renameSync(temporary, entry.sourcePath); }
    finally { fs.rmSync(temporary, { force: true }); }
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

function appendLog(plan: SelfUpdatePlan, record: Record<string, unknown>): void {
  try { fs.appendFileSync(plan.logPath, JSON.stringify(record) + "\n"); }
  catch { /* Diagnostics must not block recovery, including on a full disk. */ }
}

async function reportUpdateProgress(
  plan: SelfUpdatePlan,
  dependencies: SelfUpdateRunnerDependencies,
  message: string,
  result?: SelfUpdateResult,
): Promise<void> {
  fs.mkdirSync(path.dirname(plan.logPath), { recursive: true });
  message = sanitizeUpdateDiagnostic(message);
  appendLog(plan, { timestamp: dependencies.now().toISOString(), event: "update_progress", message });
  try {
    const attempts = result ? 3 : 1;
    for (let attempt = 0; attempt < attempts; attempt += 1) {
      try { await dependencies.notifyProgress?.(plan, message, result); break; } catch (error) {
        if (attempt + 1 === attempts) throw error;
        await delay(500);
      }
    }
  } catch (error) {
    appendLog(plan, { event: "update_notification_failed", error: errorMessage(error) });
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
  // A desktop-managed Supervisor can also be launched by the OS without its parent environment.
  const root = path.dirname(process.execPath);
  if (path.basename(path.dirname(root)) === "runtimes" && /^\d+\.\d+\.\d+(-[\w.-]+)?$/u.test(path.basename(root))
    && fs.existsSync(path.join(root, "runtime.json")) && fs.existsSync(path.join(root, "setup.mjs"))) {
    environment.npm_config_prefix = root;
    environment.npm_execpath = path.join(root, "node_modules", "npm", "bin", "npm-cli.js");
  }
  delete environment[ROLLBACK_VERSION_ENV];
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
