import { TurnStateService } from "./application/TurnStateService.js";
import type { ConnectorLifecycle } from "./application/ConnectorLifecycle.js";
import {profileVault} from "./connection/ProfileVault.js";
import {Cloud as ProfileCloud} from "./connection/ProfileCloud.js";
import { DeviceConnection } from "./connection/DeviceConnection.js";
import { cloudServerOrigin } from "./config/connection.js";
import { DeviceCredentialStore } from "./connection/DeviceCredentialStore.js";
import path from "node:path";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { TerminalServer } from "./terminal/TerminalServer.js";
import { sendTerminalAuthorization } from "./terminal/TerminalCards.js";
import { ShellCommandJobManager } from "./shell/ShellCommandJobManager.js";
import { LocalControlServer } from "./cli/LocalControlServer.js";
import { publishDesktopAccess } from "./cli/DesktopAccess.js";
import { controlEndpoint, type ControlRequest, type ControlResponse } from "./cli/controlProtocol.js";
import { readPackageVersion } from "./cli/packageVersion.js";
import { loadConfig } from "./config/loadConfig.js";
import { SettingsStore } from "./config/SettingsStore.js";
import { persistFeishuUserOpenIdIfMissing } from "./config/FeishuUserOpenIdStore.js";
import {
  agentBotHome,
  defaultConfigPath,
  defaultDotEnvPath,
  inboundImageDirectory,
  resolveUserPath,
} from "./config/paths.js";
import { ConsoleConnector } from "./console/ConsoleConnector.js";
import { ConsoleTurnPresenter } from "./console/ConsoleTurnPresenter.js";
import { CardRenderer } from "./feishu/CardRenderer.js";
import { ConsoleFeishuClient } from "./feishu/ConsoleFeishuClient.js";
import { FeishuConnector } from "./feishu/FeishuConnector.js";
import { FeishuMessageClient } from "./feishu/FeishuMessageClient.js";
import { FeishuTurnPresenter } from "./feishu/FeishuTurnPresenter.js";
import { isThreadContextKey } from "./feishu/contextKey.js";
import type { MessageReplyTarget } from "./feishu/types.js";
import { requireServerFeishuTransport } from "./feishu/transport.js";
import { createLogger } from "./logging/logger.js";
import { OutboundRouter, workspaceOutboundRoute, type OutboundRoute } from "./presentation/OutboundRouter.js";
import { isWorkspaceContextKey } from "./presentation/WorkspaceContext.js";
import { ProxySessionController } from "./proxy/ProxySessionController.js";
import { recordTaskMetadata } from "./proxy/TaskMetadata.js";
import type { AgentEnvironmentContext } from "./runtime/agentEnvironment.js";
import { createAgentRuntimeRegistry } from "./runtime/createAgentRuntimeRegistry.js";
import { StateStore } from "./state/StateStore.js";
import { ManualUpdateController } from "./updates/ManualUpdateController.js";
import { DailyUpdateMonitor } from "./updates/DailyUpdateMonitor.js";
import { TaskScheduler } from "./scheduling/TaskScheduler.js";
import { latestClientVersion, readHighlights, readPublishedReleases } from "./updates/PublishedRelease.js";
import { checkAutomaticUpdateSupport, prepareAutomaticUpdate, prepareSelectedUpdate, recheckPreparedUpdate } from "./updates/AutomaticUpdatePreparer.js";
import { startupAgents, StartupNotifier } from "./startup/StartupNotifier.js";
import { SessionMetadataHydrator } from "./startup/SessionMetadataHydrator.js";
import { createFeishuLifecycle } from "./startup/startFeishu.js";
import { migrateWorkspaceSettings } from "./startup/migrateWorkspaceSettings.js";
import { STOP_EXIT_CODE } from "./supervision/restartPolicy.js";
import { readSelfUpdateRecoveryAttemptIds, ROLLBACK_VERSION_ENV, SELF_UPDATE_RECOVERY_ATTEMPTS_ENV } from "./cli/SelfUpdateRunner.js";
import {
  RESTART_GROUP_CONTEXTS_ENV,
  RESTART_NOTIFICATION_TARGETS_ENV,
  replacementSupervisorEnvironment,
  restartGroupContextKeysFromEnvironment,
  restartNotificationTargetsFromEnvironment,
} from "./supervision/replacementSupervisor.js";
import { commitRestartHandoff, SafeRestartScheduler } from "./supervision/SafeRestartScheduler.js";
import type { RestartNotificationTarget } from "./supervision/SafeRestartScheduler.js";
import { SafeRestartNotifier } from "./supervision/SafeRestartNotifier.js";
import { privateRestartNotificationTarget } from "./supervision/restartNotificationTarget.js";
import { LocalFileViewerServer } from "./local-files/LocalFileViewerServer.js";
import { WorkspaceSessions } from "./local-files/WorkspaceSessions.js";
import { workspacePet } from "./integrations/pet/WorkspacePet.js";
import { WorkspaceError } from "./local-files/WorkspaceFiles.js";
import {
  nodeDiagnosticReportArguments,
  prepareCrashReportDirectory,
  resolveSupervisorDiagnosticsPaths,
} from "./supervision/SupervisorDiagnostics.js";
import { refreshedSystemEnvironment, refreshUpdateEnvironment } from "./supervision/systemEnvironment.js";
import {
  assertSelfUpdatePlanPath,
  finalizeSelfUpdatePlan,
  launchSelfUpdateRunner,
  readPendingSelfUpdate,
  runningSelfUpdate,
  waitForUpdateCommit,
  releaseSelfUpdatePlan,
  readSelfUpdatePlan,
} from "./cli/SelfUpdater.js";

const processStartedAt = new Date();
const agentBotVersion = readPackageVersion();
const verifyingUpdate = runningSelfUpdate(agentBotVersion);
const updateRecoveryAttemptIds = readSelfUpdateRecoveryAttemptIds(process.env[SELF_UPDATE_RECOVERY_ATTEMPTS_ENV]);
delete process.env[SELF_UPDATE_RECOVERY_ATTEMPTS_ENV];
const supervised = process.env.AGENT_BOT_SUPERVISED === "1";
const recoveryPlan = supervised && !verifyingUpdate && process.env[ROLLBACK_VERSION_ENV] === agentBotVersion
  ? runningSelfUpdate(agentBotVersion, undefined, agentBotHome(), true) : undefined;
delete process.env[ROLLBACK_VERSION_ENV];
const updatePlan = verifyingUpdate ?? recoveryPlan;
const previousWorkspace = updatePlan?.workspace;
const startupReason = process.env.AGENT_BOT_RESTART_REASON?.trim()
  || (supervised ? "Supervisor 启动" : "直接启动");
const restartNotificationTargets = mergeRestartNotificationTargets(
  restartNotificationTargetsFromEnvironment(process.env[RESTART_NOTIFICATION_TARGETS_ENV]),
  restartGroupContextKeysFromEnvironment(process.env[RESTART_GROUP_CONTEXTS_ENV])
    .map((contextKey) => ({ contextKey })),
);
const consoleOnly = process.env.AGENT_BOT_CONSOLE_ONLY === "1";
// Do not pass values loaded from .env as shell overrides to the next process.
// In particular, the initial empty bot credentials must not shadow a later setup.
const launchEnvironment = { ...process.env };
const config = loadConfig();
const transport = consoleOnly ? "console" : requireServerFeishuTransport(config.feishu);
const logger = createLogger(config);
const store = new StateStore(config.storage.sqlitePath, (error) => logger.error({ error }, "Failed to persist Turn preview journal."));
store.identity.bindFeishuOwner(config.feishu.userOpenId);
const profileOwner = () => store.identity.profile.id;
let localFileViewer: LocalFileViewerServer | undefined;
let workspaceSessions: WorkspaceSessions | undefined;
let temporaryWorkspace: { store: StateStore; controller: ProxySessionController; outbound: OutboundRouter } | undefined;
let terminalServer: TerminalServer | undefined;
let deviceConnection: DeviceConnection | undefined;
const shellCommandJobs = new ShellCommandJobManager(path.join(path.dirname(config.storage.sqlitePath), "command-jobs"));
let loadTurnDetails: ((turnId: string) => Promise<unknown>) | undefined;
async function startFileViewer(): Promise<void> {
  if (!config.fileViewer.enabled) return;
  const viewer = new LocalFileViewerServer({
    workspaceAppExpected: true,
    cloudServer: cloudServerOrigin(config.connection?.server, config.connection?.development),
    host: config.fileViewer.host,
    port: config.fileViewer.port || previousWorkspace?.port || 0,
    directAccess: config.fileViewer.directAccess,
    publicBaseUrl: config.fileViewer.publicBaseUrl,
    stateDirectory: path.join(path.dirname(config.storage.sqlitePath), "file-viewer"),
    previewJournal: store.previews,
    getTurnSnapshot: (turnId) => store.getTurnSnapshot(turnId),
    createWorkspaceTerminalUrl: (root, instance, request) => {
      if (!terminalServer) throw new WorkspaceError("网页终端服务未启用。", 503);
      return terminalServer.createWorkspaceUrl(root, instance, request);
    },
    loadTurnSnapshot: (turnId) => loadTurnDetails?.(turnId) ?? Promise.resolve(store.getTurnSnapshot(turnId)),
  });
  try {
    // Do not silently switch a remote user's saved URL to another random port.
    const deadline = Date.now() + 45_000;
    const listen = async () => {
      for (;;) {
        try { return await viewer.start(); }
        catch (error) {
          if (shuttingDown || !previousWorkspace || Date.now() >= deadline ||
              !["EADDRINUSE", "EADDRNOTAVAIL"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
          await delay(1_000);
          if (shuttingDown) return;
        }
      }
    };
    const address = await listen();
    if (shuttingDown) return viewer.close();
    localFileViewer = viewer;
    logger.info(address, "Local file viewer started.");
  } catch (error) {
    logger.warn({ error }, "Local file viewer failed to start; local file links will remain plain text.");
  }
}

const configuredConfigPath = process.env.AGENT_BOT_CONFIG?.trim();
const activeConfigPath = configuredConfigPath ? resolveUserPath(configuredConfigPath) : defaultConfigPath();
const updateProfile = { home: agentBotHome(), configPath: activeConfigPath, environment: launchEnvironment };
const agentEnvironmentContext: AgentEnvironmentContext = {
  profilePath: agentBotHome(),
  configPath: activeConfigPath,
  larkAppId: config.feishu.appId,
  larkUserOpenId: config.feishu.userOpenId,
};
const runtimes = createAgentRuntimeRegistry(config, logger, agentEnvironmentContext);

const routes: OutboundRoute[] = [workspaceOutboundRoute(new TurnStateService(store, {
  onError: (error) => logger.warn({ error }, "Failed to persist Workspace turn state."),
  turnPreviewUrl: (turnId) => localFileViewer?.createTurnPreviewUrl(turnId),
}))];
let feishuConnector: FeishuConnector | undefined;
let feishuLifecycle: ConnectorLifecycle | undefined;
let consoleConnector: ConsoleConnector | undefined;
let startupNotifier: StartupNotifier | undefined;
let safeRestartNotifier: SafeRestartNotifier | undefined;
let taskScheduler: TaskScheduler | undefined;
let desktopAccess: ReturnType<typeof publishDesktopAccess> | undefined;
let lan: import("./lan/LanService.js").LanService | undefined;
let controlServer: LocalControlServer | undefined;
let serverReady = false;
let localReady = false;
let workspaceStarting = true;
let startupError: string | undefined;

const feishuOutbound = transport === "sdk" ? new FeishuMessageClient(config, logger) : undefined;
const feishuWorkspaceUrl = (directory?: string, sessionId?: string) =>
  localFileViewer?.createSharedWorkspaceEntryUrl(directory, sessionId, deviceConnection?.workspaceUrl);
if (feishuOutbound) {
  const renderer = new CardRenderer((filePath) => localFileViewer?.createFileUrl(filePath, undefined, { diff: true }));
  const presenter = new FeishuTurnPresenter(feishuOutbound, store, renderer, {
    normalIntervalMs: 2_000,
    criticalGapMs: 500,
    onError: (error) => logger.warn({ error }, "Failed to update Agent progress card."),
    localFileUrl: (filePath, reference) => localFileViewer?.createFileUrl(filePath, reference),
    turnPreviewUrl: (turnId) => localFileViewer?.createTurnPreviewUrl(turnId),
    workspaceUrl: feishuWorkspaceUrl,
  });
  routes.push({
    matches: (contextKey) => !contextKey.startsWith("console:") && !isWorkspaceContextKey(contextKey), outbound: feishuOutbound, presenter,
  });
  const defaultAgentName = config.defaults.agent!;
  const defaultAgent = config.agents[defaultAgentName];
  const metadataHydrator = new SessionMetadataHydrator(store, runtimes);
  startupNotifier = new StartupNotifier(store, feishuOutbound, renderer, logger, {
    agentBotVersion,
    agents: startupAgents(config.agents, runtimes),
    defaultAgentTitle: defaultAgent?.title ?? defaultAgentName,
    defaultUserOpenId: config.feishu.userOpenId,
    workspaceUrl: feishuWorkspaceUrl,
  }, metadataHydrator);
  safeRestartNotifier = new SafeRestartNotifier(store, feishuOutbound, renderer, logger, {
    ownerId: () => config.feishu.userOpenId,
    isCurrentSchedule: (scheduleId) => !shuttingDown && !restartRequested && safeRestart.isCurrentSchedule(scheduleId),
    stopTerminal: (terminalId, userId) => {
      if (!terminalServer) throw new Error("网页终端未启用。");
      return terminalServer.stopActiveTerminal(terminalId, userId);
    },
  });
}

const consoleEnabled = consoleOnly || config.console.enabled || transport === "console";
const consoleOutbound = consoleEnabled ? new ConsoleFeishuClient() : undefined;
if (consoleOutbound) {
  routes.push({
    matches: (contextKey) => contextKey.startsWith("console:"),
    outbound: consoleOutbound,
    presenter: new ConsoleTurnPresenter(consoleOutbound, store, {
      onError: (error) => logger.warn({ error }, "Failed to persist Console turn state."),
      turnPreviewUrl: (turnId) => localFileViewer?.createTurnPreviewUrl(turnId),
    }),
  });
}

if (!feishuOutbound) routes.push({ ...routes[0]!, matches: () => true });
const outbound = new OutboundRouter(routes);
let controller: ProxySessionController;
let shuttingDown = false;
let restartRequested = false;
let pendingSelfUpdatePlanPath: string | undefined;
let preparingSelfUpdate = false;
const safeRestart = new SafeRestartScheduler({
  readActivity: () => serverActivity(),
  onReady: (reason, notificationTargets) => pendingSelfUpdatePlanPath
    ? initiateSelfUpdate(reason, notificationTargets, safeRestart.forcing)
    : initiateRestart(reason, notificationTargets, safeRestart.forcing),
  onStatus: (status) => safeRestartNotifier?.update(status),
  onStatusError: (error) => logger.warn({ error }, "Failed to publish safe restart status."),
});
const dailyUpdateMonitor = new DailyUpdateMonitor({
    store, outbound: feishuOutbound, logger, currentVersion: agentBotVersion,
    userOpenId: () => config.feishu.userOpenId,
    readLatest: latestClientVersion,
    readNotes: version => readHighlights(version, agentBotVersion),
    preferences: () => config.updates,
    onChange: () => workspaceSessions?.publishUpdate(),
    configure: (field, value) => {
      const key = field === "enabled" ? "updates" : "alphaUpdates";
      const view = settings.read("general");
      const saved = settings.saveField("general", undefined, key, view.fieldRevisions[key], value);
      config.updates = { enabled: saved.values.updates === true, alpha: saved.values.alphaUpdates === true };
    },
    checkSupport: version => checkAutomaticUpdateSupport(updateProfile, undefined, version),
    hasPendingUpdate: () => preparingSelfUpdate || shuttingDown || restartRequested || !!pendingSelfUpdatePlanPath || safeRestart.scheduled,
    pendingVersion: () => pendingSelfUpdatePlanPath ? readPendingSelfUpdate(agentBotHome())?.plan.toVersion : undefined,
    applyUpdate: (version) => prepareAndScheduleUpdate(version, inferServerRestartTarget()),
});
const manualUpdates = new ManualUpdateController({
  store, outbound, logger, currentVersion: agentBotVersion,
  ownerOpenId: () => config.feishu.userOpenId,
  readReleases: readPublishedReleases,
  checkSupport: () => checkAutomaticUpdateSupport(updateProfile),
  checkRelease: version => checkAutomaticUpdateSupport(updateProfile, undefined, version),
  hasPendingUpdate: () => preparingSelfUpdate || shuttingDown || restartRequested || !!pendingSelfUpdatePlanPath || safeRestart.scheduled,
  applyUpdate: (version, contextKey, replyTarget, progress) => dailyUpdateMonitor.selected(version, () => prepareAndScheduleUpdate(version, {
    contextKey,
    ...(replyTarget ? { replyMessageId: replyTarget.messageId } : {}),
  }, true, progress)),
});

async function prepareAndScheduleUpdate(version: string, target: RestartNotificationTarget | undefined, manual = false, progress?: { messageId: string; update(message: string): Promise<void> }): Promise<void> {
  if (preparingSelfUpdate || shuttingDown || restartRequested || pendingSelfUpdatePlanPath || safeRestart.scheduled) {
    throw new Error("已有更新或重启正在进行，请稍后重试。");
  }
  preparingSelfUpdate = true;
  try {
    const prepare = manual || version.includes("-alpha.") ? prepareSelectedUpdate : prepareAutomaticUpdate;
    const prepared = await prepare(version, updateProfile, undefined, async message => {
      dailyUpdateMonitor.preparing(version, message);
      await progress?.update(message);
    });
    try {
      if (shuttingDown || restartRequested || pendingSelfUpdatePlanPath || safeRestart.scheduled) {
        throw new Error("服务正在停止或已有更新/重启等待执行，本次更新已停止。");
      }
      if (prepared.status === "prepared") {
        assertSelfUpdatePlanPath(prepared.planPath, agentBotHome());
        finalizeSelfUpdatePlan(prepared.planPath, {
          controlEndpoint: controlEndpoint(config.storage.sqlitePath),
          databasePath: config.storage.sqlitePath,
          restartService: true,
          notificationTarget: target,
          notificationMessageId: progress?.messageId ?? (!manual ? store.getUpdateNotice(version)?.messageId : undefined),
        });
        pendingSelfUpdatePlanPath = prepared.planPath;
      }
      safeRestart.schedule(`Agent Bot ${manual ? "更新" : "自动更新"}到 ${version}`, target);
    } catch (error) {
      if (prepared.status === "prepared") {
        if (pendingSelfUpdatePlanPath === prepared.planPath) pendingSelfUpdatePlanPath = undefined;
        releaseSelfUpdatePlan(prepared.planPath);
      }
      throw error;
    }
  } finally {
    preparingSelfUpdate = false;
  }
}


async function startTerminal(viewer: LocalFileViewerServer): Promise<void> {
  if (config.terminal?.enabled === false) return;
  const server = new TerminalServer({
    stateDirectory: path.join(path.dirname(config.storage.sqlitePath), "terminal"),
    ownerId: profileOwner,
    isOwner: (subject) => store.identity.isOwner(subject),
    workspaceAccess: (request, origin) => workspaceSessions?.terminalAccess(request, origin),
    canStart: canDispatchWork,
    canAcceptInput: () => !shuttingDown && controller?.acceptingInboundMessages === true,
    readJob: (jobId) => shellCommandJobs.readJob(jobId),
    requestApproval: (authorization) => feishuOutbound ? sendTerminalAuthorization(feishuOutbound, authorization) : Promise.resolve(undefined),
    updateCard: (messageId, view) => feishuOutbound?.updateInteractiveCard(messageId, new CardRenderer().renderTerminalAuthorization(view)) ?? Promise.resolve(),
    logger,
  });
  try {
    const publicBaseUrl = await server.start(viewer);
    terminalServer = server;
    logger.info({ publicBaseUrl }, "Interactive terminal service started.");
  } catch (error) {
    await server.close();
    logger.warn({ error }, "Terminal service unavailable; command cards remain usable.");
  }
}

function serverActivity() {
  const activity = store.getServerActivityState();
  if (!feishuOutbound) activity.pendingFinalDeliveries = 0;
  const temporary = temporaryWorkspace?.store.getServerActivityState();
  if (temporary) {
    activity.runningSessions += temporary.runningSessions;
    activity.pendingFinalDeliveries += temporary.pendingFinalDeliveries;
  }
  const terminalBlockers = terminalServer?.listRestartBlockers() ?? [];
  const pendingInboundMessages = (controller?.pendingInboundMessages ?? 0) + (temporaryWorkspace?.controller.pendingInboundMessages ?? 0)
    + (workspaceSessions?.preparingActions ?? 0);
  const workspaceInboundAt = workspaceSessions?.latestInboundAt;
  const latestInboundAt = workspaceInboundAt && workspaceInboundAt > (activity.latestInboundAt ?? "") ? workspaceInboundAt : activity.latestInboundAt;
  return { ...activity, latestInboundAt, pendingInboundMessages, activeTerminals: terminalBlockers.length, terminalBlockers };
}

function canDispatchWork(): boolean {
  return serverReady && !shuttingDown && controller?.acceptingInboundMessages === true;
}

const settings = new SettingsStore(activeConfigPath, config);
controller = new ProxySessionController(config, store, runtimes, outbound, logger, {
  settings,
  canStartScheduledTasks: canDispatchWork,
  supervised,
  terminalUrl: (jobId) => terminalServer?.createUrl(jobId),
  workspaceUrl: feishuWorkspaceUrl,
  authorizeTerminal: (action) => {
    if (!terminalServer) throw new Error("网页终端未启用。");
    return terminalServer.resolveApproval(action);
  },
  stopSafeRestartTerminal: (action) => {
    if (!safeRestartNotifier) throw new Error("安全重启通知未启用。");
    return safeRestartNotifier.stopTerminal(action);
  },
  showUpdates: (contextKey, userId) => manualUpdates.show(contextKey, userId),
  selectUpdate: (action, replyTarget) => manualUpdates.select(action, replyTarget),
  restart: requestRestart,
  forceSafeRestart,
  cancelAutomaticUpdate: (action) => dailyUpdateMonitor.cancel(action),
  startAutomaticUpdateNow: (action) => dailyUpdateMonitor.updateNow(action),
  cancelSafeRestart: async (scheduleId) => {
    const cancelled = await safeRestart.cancelScheduled(scheduleId);
    if (cancelled) await resumeRestartPauses();
    if (cancelled && pendingSelfUpdatePlanPath) {
      const version = readPendingSelfUpdate(agentBotHome())?.plan.toVersion;
      releaseSelfUpdatePlan(pendingSelfUpdatePlanPath);
      pendingSelfUpdatePlanPath = undefined;
      if (version) await dailyUpdateMonitor.cancelPreparedUpdate(version);
    }
    return cancelled;
  },
  rememberFeishuUserOpenId: (userOpenId) => {
    if (config.feishu.userOpenId?.startsWith("ou_")) return;
    const persisted = persistFeishuUserOpenIdIfMissing(defaultDotEnvPath(), userOpenId);
    config.feishu.userOpenId = persisted.userOpenId;
    store.identity.bindFeishuOwner(persisted.userOpenId);
    agentEnvironmentContext.larkUserOpenId = persisted.userOpenId;
    process.env.FEISHU_USER_OPEN_ID = persisted.userOpenId;
    logger.info(
      { status: persisted.status },
      "Stored the default Lark user Open ID from the first private chat message.",
    );
  },
}, undefined, undefined, shellCommandJobs);
loadTurnDetails = (turnId) => controller.loadTurnDetails(turnId);
async function startWorkspace(): Promise<void> {
  await startFileViewer();
  if (!localFileViewer || shuttingDown) return;
  await startTerminal(localFileViewer);
  if (shuttingDown) return;
  const memory = new StateStore(":memory:");
  const presenter = new TurnStateService(memory, {
    onError: (error) => logger.warn({ error }, "Failed to update temporary task."),
  });
  const localOnly = new OutboundRouter([workspaceOutboundRoute(presenter)]);
  temporaryWorkspace = {
    store: memory, outbound: localOnly,
    controller: new ProxySessionController(config, memory, runtimes, localOnly, logger),
  };
  temporaryWorkspace.controller.pauseInboundMessages();
  if (config.connection?.enabled !== false) {
    const credentials = new DeviceCredentialStore(path.join(path.dirname(config.storage.sqlitePath), "device.json"));
    deviceConnection = new DeviceConnection({ credentials, profileId: profileOwner(), ...localFileViewer.connectionEndpoint(),
      registry: localFileViewer.remoteRequests, development: config.connection?.development, server: config.connection?.server,
      deviceName: () => settings.workspace.deviceName,
      onLogout: async origin => {
        const client=new ProfileCloud(origin,profileVault(agentBotHome(),origin),()=>{});
        if(client.signedIn)await client.logout().catch(error=>logger.warn({error},"Profile session revocation was not confirmed by Cloud."));
      },
      onStatus: status => logger.info({ status }, "Cloud device connection changed."),
      onError: error => logger.warn({ error }, "Cloud device connection failed.") });
  }
  try {
    migrateWorkspaceSettings(store, settings, deviceConnection?.accountId);
  } catch {
    logger.warn("Workspace setting migration failed. Check config.yaml and write permissions; will retry on next startup.");
  }
  workspaceSessions = new WorkspaceSessions(localFileViewer, {
    updates: dailyUpdateMonitor,
    profilePath: agentBotHome(),
    settings,
    restartForNetworkSettings: () => {
      if (!safeRestart.scheduled && !pendingSelfUpdatePlanPath) safeRestart.schedule("工作台直连设置已更改");
    },
    deviceConnection,
    store, controller, logger, temporary: temporaryWorkspace,
    searchIndexPath: store.inMemory ? ":memory:" : config.storage.sqlitePath + ".search.sqlite",
    isAcp: name => config.agents[name]?.kind === "acp",
    capabilities: task => controller.controlWorkspaceCapabilities(task),
    appServers: new Map(runtimes.entries("codex")),
    pet: workspacePet(config, logger, runtimes),
    getFeishuGroupName: feishuOutbound ? (chatId) => feishuOutbound.getGroupName(chatId) : undefined,
    loadTurnDetails: (turnId) => controller.loadTurnDetails(turnId),
    resolveApproval: (sessionId, turnId, requestId, decision) => (temporaryWorkspace?.store.getSession(sessionId)
      ? temporaryWorkspace.controller : controller).controlResolveApproval(sessionId, turnId, requestId, decision),
    inboundImageDirectory: inboundImageDirectory(config.storage.sqlitePath),
    owner: profileOwner,
    isAppServer: (name) => config.agents[name]?.kind === "app-server",
    sessionStorageBytes: (task) => runtimes.forAgent(task.agentName)
      .getSessionStorageBytes?.(task.localSessionId, task.remoteSessionId),
    safeRestartStatus: () => safeRestart.status,
    safeRestartControls: {
      force: forceSafeRestart,
      async pause(scheduleId, id, turnId) {
        if (shuttingDown || restartRequested || !safeRestart.isCurrentSchedule(scheduleId)) return false;
        const target = temporaryWorkspace?.store.getSession(id) ? temporaryWorkspace.controller : controller;
        await target.pauseTaskForRestart(id, turnId);
        return true;
      },
    },
    canSubmit: canDispatchWork,
  });
  try { await deviceConnection?.reload(); }
  catch (error) { logger.error({ error }, "Device registration could not be loaded; starting signed out."); }
}

async function enableWorkspace(): Promise<void> {
  if (!localFileViewer || !workspaceSessions || shuttingDown) return;
  localFileViewer.enableWorkspaceApp(workspaceSessions.start());
  const {LanService}=await import("./lan/LanService.js");
  const {isLoopbackHost,allowsRemoteWorkspaceClients}=await import("./local-files/WorkspaceOrigin.js");
  const unsafeDirect=!isLoopbackHost(config.fileViewer.host)&&allowsRemoteWorkspaceClients(config.fileViewer.directAccess?.allowFrom??["0.0.0.0/0"]);
  lan=new LanService(agentBotHome(),{...localFileViewer.connectionEndpoint(),registry:localFileViewer.remoteRequests,profileId:profileOwner()},unsafeDirect,{onError:error=>logger.warn({error},"LAN certificate renewal failed.")});
  try{await lan.restore();}catch(error){logger.warn({error},"LAN access disabled. Check lan.yaml and HTTPS credentials.");}
  if (recoveryPlan?.workspace) {
    const check = localFileViewer.verifyWorkspacePage();
    if (recoveryPlan.workspace.online || recoveryPlan.feishuAppId) {
      void check.catch(error => logger.warn({ error }, "Local Workspace recovery probe failed."));
    } else {
      await check;
    }
  }
  if (!shuttingDown) temporaryWorkspace?.controller.resumeInboundMessages();
}

if (feishuOutbound) {
  feishuConnector = new FeishuConnector(
    config,
    controller,
    logger,
    undefined,
    (botOpenId) => { agentEnvironmentContext.larkBotOpenId = botOpenId; },
  );
}
if (consoleEnabled) consoleConnector = new ConsoleConnector(controller, logger);

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));

const startControlServer = async (): Promise<void> => {
  if (consoleOnly || controlServer) return;
  controlServer = new LocalControlServer(
    controlEndpoint(config.storage.sqlitePath),
    handleControlRequest,
  );
  await controlServer.start();
  try { desktopAccess = publishDesktopAccess(agentBotHome(), controlEndpoint(config.storage.sqlitePath), profileOwner(),cloudServerOrigin(config.connection?.server, config.connection?.development)); }
  catch (error) { logger.warn({ error }, "Desktop discovery unavailable."); }
  logger.info({ endpoint: controlEndpoint(config.storage.sqlitePath) }, "Local Agent Bot control endpoint started.");
};

controller.pauseInboundMessages();
await startControlServer();
// Listen before reading credentials so a login during startup cannot be missed.
// The updater can accept the bot even while Workspace retries a busy port.
const parallelWorkspace = !!(previousWorkspace && updatePlan?.feishuAppId && feishuConnector);
const workspaceStartup = startWorkspace().catch(error => {
  if (!parallelWorkspace) throw error;
  logger.error({ error }, "Workspace startup failed during update.");
}).finally(() => { workspaceStarting = false; });
if (!parallelWorkspace) await workspaceStartup;
localReady = true;
const committed = verifyingUpdate ? waitForUpdateCommit(verifyingUpdate, () => shuttingDown) : Promise.resolve();
if (feishuConnector && startupNotifier) {
  const notifier = startupNotifier;
  feishuLifecycle = createFeishuLifecycle(
    feishuConnector,
    { notify: async (...args) => {
      await committed;
      if (!shuttingDown) await notifier.notify(...args);
    } },
    processStartedAt,
    startupReason,
    restartNotificationTargets,
    (error) => logger.warn({ error }, "Feishu connection or startup notification failed."),
  );
  if (!parallelWorkspace && !deviceConnection?.loginState.signedIn && !recoveryPlan) {
    await feishuLifecycle.start();
    if (!shuttingDown && feishuConnector.getConnectionStatus()?.state !== "connected") {
      startupError = "当前 Profile 未登录，飞书连接失败。请检查网络和机器人凭据，或执行 agentbot login。";
    }
  } else {
    void feishuLifecycle.runInBackground().catch(error => logger.warn({ error }, "Feishu connection failed."));
  }
}
if (startupError && !shuttingDown) {
  logger.error({ startupError }, "Agent Bot cannot complete startup.");
  // The installer stops an unverified candidate itself. Otherwise publish the
  // reason to CLI health polling, then stop without a Supervisor crash loop.
  if (!verifyingUpdate) {
    if (consoleOnly) process.stderr.write(startupError + "\n");
    else await delay(1_500);
    await shutdown(STOP_EXIT_CODE);
  }
}
await committed;
if (!shuttingDown && !startupError) {
  if (parallelWorkspace) {
    void workspaceStartup.then(enableWorkspace).catch(error => logger.error({ error }, "Workspace activation failed."));
  } else {
    await enableWorkspace();
  }
  controller.resumeInboundMessages();
  serverReady = true;
  taskScheduler = new TaskScheduler({
    store, logger,
    canDispatch: canDispatchWork,
    isTaskArchiving: (sessionId) => controller.isWorkspaceTaskArchiving(sessionId),
    ownerId: profileOwner,
    drain: (sessionId) => controller.drainScheduledPrompts(sessionId),
    notify: (job, text) => controller.notifySchedule(job, text),
  });
  await controller.recoverInterruptedTasks(updateRecoveryAttemptIds).catch((error: unknown) => {
    logger.error({ error }, "Startup task recovery failed; the server will remain available.");
  });
  consoleConnector?.start();
  recoverPendingSelfUpdate();
  await dailyUpdateMonitor.start();
  await taskScheduler.start();
}

function workspaceAccess() {
  if (!localFileViewer) return;
  const { target, basePath } = localFileViewer.connectionEndpoint();
  const port = Number(target.port || 80);
  const device = deviceConnection?.registeredDeviceId;
  const viewer = config.fileViewer;
  // Keep credentials and private addresses out of the installer receipt.
  const fingerprint = (values: unknown[]) => createHash("sha256").update(JSON.stringify(values)).digest("hex");
  return {
    port,
    binding: fingerprint([profileOwner(), viewer.host, port, basePath, viewer.publicBaseUrl, viewer.directAccess]),
    device: device ? fingerprint([device, deviceConnection?.accountId,
      deviceConnection?.workspaceUrl && new URL(deviceConnection.workspaceUrl).origin]) : undefined,
    online: deviceConnection?.online === true,
  };
}

function recoverPendingSelfUpdate(): void {
  const pending = readPendingSelfUpdate(agentBotHome());
  if (!pending || pendingSelfUpdatePlanPath || restartRequested || safeRestart.scheduled) return;
  let notificationTarget: RestartNotificationTarget | undefined;
  try {
    notificationTarget = pending.plan.notificationTarget ?? inferServerRestartTarget(pending.plan.notificationSessionId);
  } catch (error) {
    logger.warn({ error }, "Could not restore the self-update notification target; update recovery will continue.");
  }
  pendingSelfUpdatePlanPath = pending.planPath;
  safeRestart.schedule(
    pending.plan.reason ?? `Resume Agent Bot update to ${pending.plan.toVersion}`,
    notificationTarget,
    {
      restartImmediatelyIfIdle: isServerIdle(serverActivity()),
    },
  );
  logger.warn(
    { planPath: pending.planPath, toVersion: pending.plan.toVersion },
    "Recovered a prepared Agent Bot self-update after Worker restart.",
  );
}

async function requestRestart(
  contextKey: string,
  force: boolean,
  replyTarget?: MessageReplyTarget,
): Promise<void> {
  const notificationTarget: RestartNotificationTarget = {
    contextKey,
    ...(replyTarget ? { replyMessageId: replyTarget.messageId } : {}),
  };
  if (restartRequested) {
    await outbound.sendText(contextKey, "Agent Bot 已在重启中，请稍候。").catch(() => undefined);
    return;
  }
  if (pendingSelfUpdatePlanPath) {
    await outbound.sendText(contextKey, "Agent Bot 更新已在等待中；更新完成后服务会自动恢复。").catch(() => undefined);
    return;
  }
  if (force) {
    await initiateRestart("用户执行 /restart --force 命令", [notificationTarget]);
    return;
  }
  const newlyScheduled = safeRestart.schedule("用户执行 /restart 命令", notificationTarget);
  await outbound.sendText(
    contextKey,
    newlyScheduled
      ? "已安排安全重启。Agent Bot 会等待所有任务完成、最终结果投递完成，并保持 5 秒无新消息后重启。"
      : "安全重启已在等待中；当前会话已加入通知范围，并已更新重启原因。",
  ).catch((error: unknown) => {
    logger.warn({ error, contextKey }, "Failed to send safe restart acknowledgement.");
  });
}

async function forceSafeRestart(scheduleId: number): Promise<boolean> {
  if (shuttingDown || restartRequested) return false;
  return safeRestart.forceScheduled(scheduleId);
}

async function resumeRestartPauses(): Promise<void> {
  await Promise.all([controller.resumeRestartPauses(), temporaryWorkspace?.controller.resumeRestartPauses()]);
}

async function pauseBeforeImmediateRestart(): Promise<boolean> {
  controller.pauseInboundMessages();
  temporaryWorkspace?.controller.pauseInboundMessages();
  const results = await Promise.allSettled([controller.pauseAllForRestart(), temporaryWorkspace?.controller.pauseAllForRestart()]);
  const failure = results.find(result => result.status === "rejected");
  if (!failure) return true;
  logger.warn({ error: failure.reason }, "Could not pause all tasks for immediate restart.");
  restartRequested = false;
  controller.resumeInboundMessages();
  temporaryWorkspace?.controller.resumeInboundMessages();
  if (!safeRestart.scheduled) await resumeRestartPauses();
  return false;
}

async function initiateRestart(
  reason: string,
  notificationTargets: RestartNotificationTarget[] = [],
  force = true,
): Promise<boolean> {
  if (restartRequested) {
    await sendRestartTexts(notificationTargets, "Agent Bot 已在重启中，请稍候。");
    return false;
  }
  restartRequested = true;
  if (force && !await pauseBeforeImmediateRestart()) return false;
  const activity = serverActivity();
  if (force) safeRestart.cancel();
  await safeRestartNotifier?.flush();
  const allNotificationTargets = mergeRestartNotificationTargets(
    notificationTargets,
    safeRestartNotifier?.getNotificationTargets() ?? [],
  );
  await sendRestartTexts(
    allNotificationTargets,
    "Agent Bot 正在重启，恢复在线后会发送启动状态通知。",
  );
  if (!commitRestart(force, activity.latestInboundAt)) return false;
  pendingSelfUpdatePlanPath = undefined;
  setTimeout(() => void shutdown(
    supervised ? STOP_EXIT_CODE : 0,
    reason,
    allNotificationTargets,
  ), 100);
  return true;
}

async function initiateSelfUpdate(
  reason: string,
  notificationTargets: RestartNotificationTarget[] = [],
  force = true,
): Promise<boolean> {
  if (restartRequested) {
    await sendRestartTexts(notificationTargets, "Agent Bot 已在重启或更新中，请稍候。");
    return false;
  }
  const planPath = pendingSelfUpdatePlanPath;
  if (!planPath) return false;
  restartRequested = true;
  const beforeCheck = serverActivity();
  const environmentRefresh = await refreshUpdateEnvironment(launchEnvironment);
  if (environmentRefresh.error) {
    logger.warn({ error: environmentRefresh.error }, "Failed to refresh the environment for Agent Bot update.");
  }
  try {
    await recheckPreparedUpdate({
      ...updateProfile, environment: environmentRefresh.environment,
    }, planPath);
  } catch (error) {
    restartRequested = false;
    if (pendingSelfUpdatePlanPath !== planPath) return false;
    safeRestart.cancel();
    pendingSelfUpdatePlanPath = undefined;
    releaseSelfUpdatePlan(planPath, error);
    dailyUpdateMonitor.installFailed(error);
    await resumeRestartPauses();
    await sendRestartTexts(notificationTargets, `更新已取消，当前服务保持在线：${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
  const afterCheck = serverActivity();
  if (pendingSelfUpdatePlanPath !== planPath || shuttingDown ||
    (!force && (!isServerIdle(afterCheck) || beforeCheck.latestInboundAt !== afterCheck.latestInboundAt))) {
    restartRequested = false;
    return false;
  }
  if (force && !await pauseBeforeImmediateRestart()) return false;
  const activity = serverActivity();
  await safeRestartNotifier?.flush();
  const allNotificationTargets = mergeRestartNotificationTargets(
    notificationTargets,
    safeRestartNotifier?.getNotificationTargets() ?? [],
  );
  await sendRestartTexts(
    allNotificationTargets,
    "Agent Bot 正在更新，完成或回滚后会自动恢复服务并发送启动状态通知。",
  );
  // No awaits between this last check and stopping message dispatch.
  if (!commitRestart(force, activity.latestInboundAt)) return false;
  try {
    assertSelfUpdatePlanPath(planPath, agentBotHome());
    const plan = readSelfUpdatePlan(planPath);
    dailyUpdateMonitor.installing(plan.toVersion, plan.resultPath);
    const recoveryAttemptIds = store.listIncompleteTurnAttempts().filter((attempt) => {
      const session = store.getSession(attempt.localSessionId);
      return session && (session.status === "starting" || session.status === "running")
        && attempt.executionGeneration === store.executionGeneration(attempt.localSessionId)
        && store.isLatestTurnAttempt(attempt.attemptId) && !store.hasCancellationRequestedForSession(attempt.localSessionId);
    }).map((attempt) => attempt.attemptId);
    finalizeSelfUpdatePlan(planPath, {
      controlEndpoint: controlEndpoint(config.storage.sqlitePath), databasePath: config.storage.sqlitePath,
      restartService: true, recoveryAttemptIds, workspace: workspaceAccess(),
    });
    await launchSelfUpdateRunner(planPath, {
      waitPids: [
        ...(supervised ? [process.ppid] : []), process.pid,
        ...runtimes.entries().flatMap(([, runtime]) => {
          const pid = runtime.getProcessInfo?.().pid;
          return pid ? [pid] : [];
        }),
      ],
      environment: { ...replacementSupervisorEnvironment(
        reason,
        environmentRefresh.environment,
        allNotificationTargets,
      ), AGENT_BOT_UPDATE_APP_ID: config.feishu.appId, AGENT_BOT_UPDATE_APP_SECRET: config.feishu.appSecret },
    });
  } catch (error) {
    restartRequested = false;
    controller.resumeInboundMessages();
    temporaryWorkspace?.controller.resumeInboundMessages();
    safeRestart.cancel();
    await resumeRestartPauses();
    releaseSelfUpdatePlan(planPath, error);
    pendingSelfUpdatePlanPath = undefined;
    logger.error({ error, planPath }, "Failed to launch Agent Bot self-update; keeping the current service online.");
    dailyUpdateMonitor.installFailed(error);
    await sendRestartTexts(
      allNotificationTargets,
      `Agent Bot 更新未启动，当前服务保持在线：${error instanceof Error ? error.message : String(error)}`,
    );
    return false;
  }
  pendingSelfUpdatePlanPath = undefined;
  setTimeout(() => void shutdown(STOP_EXIT_CODE), 100);
  return true;
}

function commitRestart(force: boolean, latestInboundAt: string | undefined): boolean {
  const activity = serverActivity();
  if (!commitRestartHandoff(activity, latestInboundAt, () => controller.pauseInboundMessages(), force)) {
    restartRequested = false;
    return false;
  }
  return true;
}

async function handleControlRequest(request: ControlRequest): Promise<ControlResponse> {
  if (!serverReady && request.action !== "health" && request.action !== "server_stop" &&
      (verifyingUpdate || request.action !== "device_reload")) {
    return { ok: false, message: startupError ?? "Agent Bot 尚未完成启动，请稍后再试。" };
  }
  switch (request.action) {
    case "lan": {
      if (shuttingDown || !desktopAccess?.accepts(request.proof) || !lan) return { ok:false, message:"LAN control unavailable." };
      return {ok:true,data:await lan.control(request.command)};
    }
    case "desktop_connect": {
      if (shuttingDown || !desktopAccess?.accepts(request.proof)) return { ok:false, message:"Desktop access denied." };
      const data = workspaceSessions?.issueDesktopGrant();
      return data ? { ok:true, data } : { ok:false, message:"本机工作台未开启或不允许回环访问。" };
    }
    case "health": {
      const state = feishuLifecycle?.status === "failed" ? "failed" :
        feishuConnector?.getConnectionStatus()?.state ?? feishuLifecycle?.status ?? (feishuConnector ? "connecting" : "disabled");
      // An older runner only understands ready and has no separate Lark verification.
      const legacyReady = verifyingUpdate && !verifyingUpdate.configPath && localReady && !startupError &&
        (!feishuConnector || state === "connected");
      return {
        ok: true,
        data: {
          version: agentBotVersion,
          localReady: localReady && !shuttingDown,
          ready: serverReady || !!legacyReady,
          phase: startupError ? "failed" : serverReady ? "ready" : "starting",
          startupError,
          signedIn: deviceConnection?.loginState.signedIn === true,
          workspaceStarting,
          desktopAccess: 1,
          workspace: workspaceAccess(),
          feishu: { enabled: !!feishuConnector, state },
          pid: process.pid,
          startedAt: processStartedAt.toISOString(),
          supervised,
          supervisorPid: supervised ? process.ppid : null,
          feishuAppId: config.feishu.appId ?? null,
          workspaceUrl: serverReady ? localFileViewer?.createWorkspaceEntryUrl() ?? null : null,
          profileId: store.identity.profile.id,
          agents: runtimes.entries().map(([name, runtime]) => {
            const processInfo = runtime.getProcessInfo?.() ?? {};
            return {
              name,
              title: config.agents[name]?.title ?? name,
              kind: config.agents[name]?.kind ?? runtime.kind,
              pid: processInfo.pid ?? null,
              version: processInfo.version ?? null,
            };
          }),
          safeRestartScheduled: safeRestart.scheduled,
          safeRestartReason: safeRestart.pendingReason,
          activity: serverActivity(),
        },
      };
    }
    case "device_reload": {
      if (shuttingDown || restartRequested) return { ok: true, message: "The host will load the registration on its next start." };
      if (!deviceConnection) return { ok: true, message: config.connection?.enabled === false
        ? "Cloud connections are disabled for this Profile." : "The local Workspace is not running." };
      settings.reloadWorkspace();
      await deviceConnection.reload();
      return { ok: true, message: deviceConnection.workspaceUrl ? "Connecting this device to the cloud." : "Cloud device disconnected." };
    }
    case "schedule":
      return { ok: true, data: await controller.controlSchedule(request.command, request.localSessionId) };
    case "server_restart": {
      if (pendingSelfUpdatePlanPath) {
        return { ok: false, message: "An Agent Bot update is already pending." };
      }
      const notificationTarget = inferServerRestartTarget(request.notificationSessionId);
      if (request.mode === "safe") {
        const newlyScheduled = safeRestart.schedule(request.reason, notificationTarget);
        return {
          ok: true,
          message: newlyScheduled
            ? "Safe restart scheduled. It will run after all tasks finish and the server stays idle for 5 seconds."
            : "A safe restart is already pending. Its reason has been updated.",
        };
      }
      setTimeout(() => void initiateRestart(
        request.reason,
        notificationTarget ? [notificationTarget] : [],
      ), 25);
      return { ok: true, message: "Immediate restart requested." };
    }
    case "server_update": {
      if (restartRequested || pendingSelfUpdatePlanPath || safeRestart.scheduled) {
        return { ok: false, message: "A restart or update is already pending." };
      }
      assertSelfUpdatePlanPath(request.planPath, agentBotHome());
      const notificationTarget = inferServerRestartTarget(request.notificationSessionId);
      const restartImmediatelyIfIdle = isServerIdle(serverActivity());
      pendingSelfUpdatePlanPath = request.planPath;
      safeRestart.schedule(request.reason, notificationTarget, { restartImmediatelyIfIdle });
      return {
        ok: true,
        message: restartImmediatelyIfIdle
          ? "Agent Bot update will start immediately because the server is idle."
          : "Agent Bot update scheduled after active tasks finish and the server becomes idle.",
      };
    }
    case "server_stop":
      safeRestart.cancel();
      if (pendingSelfUpdatePlanPath) releaseSelfUpdatePlan(pendingSelfUpdatePlanPath);
      pendingSelfUpdatePlanPath = undefined;
      setTimeout(() => void shutdown(STOP_EXIT_CODE), 25);
      return { ok: true, message: "Agent Bot server stop requested." };
    case "task_status":
      return { ok: true, data: await controller.controlGetTaskStatus(request.localSessionId) };
    case "task_stop":
      return { ok: true, message: await controller.controlStopTask(request.localSessionId) };
    case "task_release":
      return { ok: true, data: await controller.controlReleaseTask(request.localSessionId) };
    case "task_archive":
      return { ok: true, data: await controller.controlArchiveTask(request.localSessionId) };
    case "task_dismiss":
      return { ok: true, data: await controller.controlDismissTask(request.localSessionId) };
    case "task_title": {
      const { title } = await controller.controlSetTaskTitle(request.localSessionId, request.title);
      return { ok: true, message: `Task title changed to: ${title}` };
    }
    case "task_prompt":
      return { ok: true, message: await controller.controlSendTaskPrompt(request.localSessionId, request.text) };
    case "task_new":
      return {
        ok: true,
        data: await controller.controlCreateTask(
          request.localSessionId,
          request.title,
          request.cwd,
          request.projectless === true,
          request.agentName,
        ),
      };
    case "task_fork":
      return { ok: true, data: await controller.controlForkTask(request.localSessionId) };
    case "task_switch":
      return {
        ok: true,
        data: await controller.controlSwitchTask(
          request.localSessionId,
          request.targetLocalSessionId,
          request.previous === true,
        ),
      };
    case "task_queue":
      return { ok: true, data: await controller.controlQueueTaskPrompt(request.localSessionId, request.text) };
    case "task_agent":
      return { ok: true, data: controller.controlTaskAgent(request.localSessionId, request.agentName) };
    case "task_settings":
      return {
        ok: true,
        data: await controller.controlTaskSettings(request.localSessionId, request.setting, request.value),
      };
    case "task_goal":
      return {
        ok: true,
        data: await controller.controlTaskGoal(
          request.localSessionId,
          request.goalAction,
          request.objective,
        ),
      };
    case "task_turns":
      return { ok: true, data: await controller.controlListTaskTurns(request.localSessionId) };
    case "task_reset":
      return { ok: true, data: await controller.controlResetTaskToTurn(request.localSessionId, request.turnId) };
    case "task_mute":
      return { ok: true, data: controller.controlTaskMute(request.localSessionId, request.enabled) };
    case "task_shell":
      return { ok: true, data: await controller.controlRunTaskShell(request.localSessionId, request.command) };
    case "task_metadata":
      return { ok: true, data: recordTaskMetadata(store, request.localSessionId, request.command) };
    case "task_directory":
      return {
        ok: true,
        data: await controller.controlListTaskDirectory(request.localSessionId, request.directory, request.page),
      };
    case "task_send_file":
      return { ok: true, data: { messageId: await controller.controlSendTaskFile(request.localSessionId, request.filePath) } };
    case "task_new_group":
      return {
        ok: true,
        data: await controller.controlCreateTaskGroup(
          request.localSessionId,
          request.title,
          config.feishu.userOpenId,
          request.cwd,
          request.projectless === true,
          request.agentName,
        ),
      };
    case "task_clone":
    case "task_clone_group":
      return {
        ok: true,
        data: await controller.controlCloneTask(
          request.localSessionId, request.title, request.agentName,
          request.action === "task_clone_group", config.feishu.userOpenId,
        ),
      };
    case "task_fork_group":
      return {
        ok: true,
        data: await controller.controlForkTaskGroup(
          request.localSessionId,
          request.title,
          config.feishu.userOpenId,
        ),
      };
  }
}

async function shutdown(
  exitCode: number,
  restartReason?: string,
  restartNotificationTargets: RestartNotificationTarget[] = [],
): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  controller.pauseInboundMessages();
  await taskScheduler?.stop();
  await dailyUpdateMonitor.stop();
  if (pendingSelfUpdatePlanPath) {
    releaseSelfUpdatePlan(pendingSelfUpdatePlanPath);
    pendingSelfUpdatePlanPath = undefined;
  }
  logger.info({ exitCode }, "Shutting down Agent Bot.");
  safeRestart.cancel();
  if (feishuLifecycle) feishuLifecycle.stop();
  else feishuConnector?.stop();
  consoleConnector?.stop();
  controller.close();
  temporaryWorkspace?.controller.close();
  await Promise.race([
    Promise.all([outbound.flushAll(), temporaryWorkspace?.outbound.flushAll()])
      .catch((error: unknown) => logger.warn({ error }, "Failed to flush presenters.")),
    delay(5_000),
  ]);
  await terminalServer?.close().catch((error: unknown) => logger.warn({ error }, "Failed to close terminals."));
  await lan?.close();
  await deviceConnection?.close();
  runtimes.close();
  try { desktopAccess?.dispose(); }
  catch (error) { logger.warn({ error }, "Failed to clear desktop discovery."); }
  await controlServer?.close().catch((error: unknown) => logger.warn({ error }, "Failed to close local control endpoint."));
  await localFileViewer?.close().catch((error: unknown) => logger.warn({ error }, "Failed to close local file viewer."));
  temporaryWorkspace?.store.close();
  store.close();
  if (restartReason) startReplacementSupervisor(restartReason, restartNotificationTargets);
  process.exit(exitCode);
}

function startReplacementSupervisor(
  restartReason: string,
  restartNotificationTargets: RestartNotificationTarget[],
): void {
  const supervisorEntry = fileURLToPath(new URL("./supervisor.js", import.meta.url));
  const reportDirectory = resolveSupervisorDiagnosticsPaths(config).crashReportDirectory;
  prepareCrashReportDirectory(reportDirectory);
  const environmentRefresh = refreshedSystemEnvironment(launchEnvironment);
  if (environmentRefresh.error) {
    logger.warn({ error: environmentRefresh.error }, "Failed to refresh the Windows environment for the replacement Supervisor.");
  } else if (environmentRefresh.refreshed) {
    logger.info(
      { pathChanged: environmentRefresh.pathChanged },
      "Refreshed the Windows environment for the replacement Supervisor.",
    );
  }
  const supervisor = spawn(process.execPath, [
    ...nodeDiagnosticReportArguments(reportDirectory),
    supervisorEntry,
  ], {
    cwd: process.cwd(),
    detached: true,
    windowsHide: true,
    stdio: "ignore",
    env: replacementSupervisorEnvironment(
      restartReason,
      environmentRefresh.environment,
      restartNotificationTargets,
    ),
  });
  supervisor.unref();
}

function inferControlRestartTarget(notificationSessionId?: string): RestartNotificationTarget | undefined {
  const requestedSessionId = notificationSessionId?.trim();
  if (requestedSessionId) {
    const requested = store.getSession(requestedSessionId)
      ?? store.findSessionByRemoteSessionId(requestedSessionId);
    if (!requested) throw new Error(`Cannot route restart notifications: unknown task ${requestedSessionId}.`);
    return restartNotificationTargetForSession(requested);
  }

  const runningSessions = store.listAllSessions().filter((session) => session.status === "running");
  const runningContexts = new Set(runningSessions.map((session) => session.contextKey));
  if (runningContexts.size > 1) {
    throw new Error(
      "Cannot determine which conversation requested the restart because multiple conversations are running. Pass --task <task>.",
    );
  }
  const contextKey = runningContexts.size === 1 ? runningContexts.values().next().value : undefined;
  const session = contextKey
    ? runningSessions.find((candidate) => candidate.contextKey === contextKey)
    : undefined;
  return session ? restartNotificationTargetForSession(session) : undefined;
}

function inferServerRestartTarget(notificationSessionId?: string): RestartNotificationTarget | undefined {
  if (notificationSessionId?.trim()) {
    const target = inferControlRestartTarget(notificationSessionId);
    if (isWorkspaceContextKey(target?.contextKey)) return undefined;
    if (target) return target;
  }
  if (!feishuOutbound || !config.feishu.userOpenId?.trim()) return undefined;
  return privateRestartNotificationTarget(config.feishu.userOpenId);
}

function isServerIdle(activity: { runningSessions: number; pendingFinalDeliveries: number; activeTerminals?: number; pendingInboundMessages?: number }): boolean {
  return activity.runningSessions === 0 && activity.pendingFinalDeliveries === 0 && !activity.activeTerminals && !activity.pendingInboundMessages;
}

function restartNotificationTargetForSession(
  session: { localSessionId: string; contextKey: string },
): RestartNotificationTarget {
  const replyMessageId = isThreadContextKey(session.contextKey)
    ? store.findLatestMessageIdForSession(session.localSessionId, session.contextKey)
      ?? store.findLatestMessageIdForContext(session.contextKey)
    : undefined;
  if (isThreadContextKey(session.contextKey) && !replyMessageId) {
    throw new Error(
      "Cannot route restart notifications to the task topic because it has no message anchor. Send /restart in that topic instead.",
    );
  }
  return {
    contextKey: session.contextKey,
    ...(replyMessageId ? { replyMessageId } : {}),
  };
}

async function sendRestartText(target: RestartNotificationTarget, text: string): Promise<string | undefined> {
  if (isThreadContextKey(target.contextKey) && !target.replyMessageId) {
    throw new Error("Cannot send a restart notice to a topic without a reply message anchor.");
  }
  const replyTarget = target.replyMessageId
    ? { messageId: target.replyMessageId, replyInThread: true as const }
    : undefined;
  return outbound.withReplyTarget(target.contextKey, replyTarget, () =>
    outbound.sendText(target.contextKey, text));
}

async function sendRestartTexts(targets: RestartNotificationTarget[], text: string): Promise<void> {
  await Promise.all(targets.map(async (target) => {
    await sendRestartText(target, text).catch((error: unknown) => {
      logger.warn(
        { error, contextKey: target.contextKey },
        "Failed to send restart acknowledgement.",
      );
    });
  }));
}

function mergeRestartNotificationTargets(
  ...targetGroups: RestartNotificationTarget[][]
): RestartNotificationTarget[] {
  const targets = new Map<string, RestartNotificationTarget>();
  for (const target of targetGroups.flat()) {
    const existing = targets.get(target.contextKey);
    if (!existing || (!existing.replyMessageId && target.replyMessageId)) {
      targets.set(target.contextKey, { ...target });
    }
  }
  return [...targets.values()];
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}
