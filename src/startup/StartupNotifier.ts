import type { Logger } from "pino";
import { commandVersion, runAgentCommand, type AgentCommandRunner } from "../cli/AgentPrerequisites.js";
import { detectProjectlessWorkspace } from "../codex/ProjectlessWorkspace.js";
import type { AppConfig } from "../config/schema.js";
import { CardRenderer } from "../feishu/CardRenderer.js";
import { baseChatContextKey, isThreadContextKey } from "../feishu/contextKey.js";
import type { FeishuOutbound } from "../feishu/types.js";
import type { AgentRuntimeRegistry } from "../runtime/AgentRuntimeRegistry.js";
import type { SessionRecord, StateStore, UserContextRecord } from "../state/StateStore.js";
import type { RestartNotificationTarget } from "../supervision/SafeRestartScheduler.js";

interface StartupAgent {
  title: string;
  version?: Promise<string | undefined>;
}

export interface StartupNotificationOptions {
  agentBotVersion: string;
  defaultAgentTitle: string;
  agents?: Record<string, StartupAgent>;
  defaultUserOpenId?: string;
  workspaceUrl?: (directory?: string, localSessionId?: string) => string | undefined;
}

// Start local checks alongside Feishu connection setup. Never launch an App Server just for its version.
export function startupAgents(
  agents: AppConfig["agents"],
  runtimes: AgentRuntimeRegistry,
  run: AgentCommandRunner = runAgentCommand,
): Record<string, StartupAgent> {
  const timeoutMs = 2_000;
  const deadline = new Promise<undefined>(resolve => {
    setTimeout(() => resolve(undefined), timeoutMs).unref();
  });
  return Object.fromEntries(Object.entries(agents).map(([name, agent]) => {
    const runtime = runtimes.forAgent(name);
    if (!runtime.getAgentFamily?.()) return [name, { title: agent.title }];
    const current = runtime.getProcessInfo?.().version;
    const version = current ? Promise.resolve(current) : Promise.race([
      localAgentVersion(agent, run, timeoutMs).catch(() => undefined),
      deadline,
    ]);
    return [name, { title: agent.title, version }];
  }));
}

async function localAgentVersion(
  { title, command, args, env }: AppConfig["agents"][string],
  run: AgentCommandRunner,
  timeoutMs: number,
): Promise<string | undefined> {
  // A configured alias alone does not make an arbitrary wrapper safe to invoke with --version.
  const executable = command.replaceAll("\\", "/").split("/").at(-1)!;
  const nodeScript = /^node(?:\.exe)?$/iu.test(executable) && /(?:^|[\\/])(?:codex|traex|traecli)\.m?js$/iu.test(args[0] ?? "");
  if (!nodeScript && !/^(?:codex|traex|traecli)(?:\.(?:exe|cmd|bat|m?js))?$/iu.test(executable)) return undefined;
  return commandVersion(await run({
    command, args: nodeScript ? [args[0]!, "--version"] : ["--version"],
    display: `${title} --version`, env: { ...process.env, ...env }, timeoutMs,
  }));
}

export interface StartupTaskMetadataHydrator {
  hydrate(session: SessionRecord): Promise<SessionRecord>;
}

interface StartupNotificationTarget {
  contextKey: string;
  replyMessageId?: string;
  context?: UserContextRecord;
}

export class StartupNotifier {
  constructor(
    private readonly store: StateStore,
    private readonly outbound: FeishuOutbound,
    private readonly renderer: CardRenderer,
    private readonly logger: Pick<Logger, "warn">,
    private readonly options: StartupNotificationOptions,
    private readonly metadataHydrator?: StartupTaskMetadataHydrator,
  ) {}

  async notify(
    startedAt: Date,
    restartReason: string,
    restartTargets: RestartNotificationTarget[] = [],
  ): Promise<void> {
    let targets: StartupNotificationTarget[];
    try {
      const activeGroupSince = new Date(startedAt.getTime() - 60_000);
      const knownGroups = new Map(
        this.store.listChatContexts("group")
          .filter((chat) => !isThreadContextKey(chat.contextKey))
          .map((chat) => [chat.contextKey, chat]),
      );
      const knownPrivateChats = new Map(
        this.store.listChatContexts("p2p")
          .filter((chat) => !isThreadContextKey(chat.contextKey))
          .map((chat) => [chat.contextKey, chat]),
      );
      const targetsByContext = new Map<string, StartupNotificationTarget>();
      for (const chat of knownPrivateChats.values()) {
        targetsByContext.set(chat.contextKey, {
          contextKey: chat.contextKey,
          context: this.store.getUserContext(chat.contextKey),
        });
      }
      const recentGroups = this.store.listRecentlyActiveChatContexts(activeGroupSince)
        .filter((chat) => chat.chatType === "group" && !isThreadContextKey(chat.contextKey));
      for (const chat of recentGroups) {
        targetsByContext.set(chat.contextKey, {
          contextKey: chat.contextKey,
          context: this.store.getUserContext(chat.contextKey),
        });
      }
      const explicitBaseContextKeys = new Set(restartTargets
        .map((target) => target.contextKey.trim())
        .filter((contextKey) => contextKey && !isThreadContextKey(contextKey)));
      for (const target of restartTargets) {
        const contextKey = target.contextKey.trim();
        if (!contextKey) continue;
        if (isThreadContextKey(contextKey)) {
          const baseContextKey = baseChatContextKey(contextKey);
          const parentChat = knownGroups.get(baseContextKey) ?? knownPrivateChats.get(baseContextKey);
          if (!parentChat) continue;
          const replyMessageId = target.replyMessageId?.trim();
          if (replyMessageId) {
            if (parentChat.chatType === "group" && !explicitBaseContextKeys.has(baseContextKey)) {
              targetsByContext.delete(baseContextKey);
            }
            targetsByContext.set(contextKey, {
              contextKey,
              replyMessageId,
              context: this.store.getUserContext(contextKey),
            });
          } else {
            targetsByContext.set(baseContextKey, {
              contextKey: baseContextKey,
              context: this.store.getUserContext(baseContextKey),
            });
          }
          continue;
        }
        const group = knownGroups.get(contextKey);
        if (group) {
          targetsByContext.set(contextKey, {
            contextKey,
            context: this.store.getUserContext(contextKey),
          });
        }
      }
      targets = [...targetsByContext.values()];
    } catch (error) {
      this.logger.warn({ error }, "Failed to load startup notification targets.");
      throw new Error("Failed to load startup notification targets.", { cause: error });
    }

    if (targets.length === 0) {
      const defaultUserOpenId = this.options.defaultUserOpenId?.trim();
      if (!defaultUserOpenId) return;
      targets = [{ contextKey: `open_id:${defaultUserOpenId}` }];
    }

    const agentVersions = await Promise.all(Object.values(this.options.agents ?? {})
      .filter(agent => agent.version)
      .map(async agent => ({ title: agent.title, version: await agent.version })));
    const deliveries = await Promise.all(targets.map(async ({ contextKey, replyMessageId, context }) => {
      let session = context?.currentSessionId ? this.store.getSession(context.currentSessionId) : undefined;
      if (session && this.metadataHydrator) {
        try {
          session = await this.metadataHydrator.hydrate(session);
        } catch (error) {
          this.logger.warn(
            { error, sessionId: session.localSessionId },
            "Failed to hydrate startup task metadata.",
          );
        }
      }
      const card = this.renderer.renderStartupStatus({
        startedAt,
        restartReason,
        agentBotVersion: this.options.agentBotVersion,
        agentVersions,
        defaultAgentTitle: this.options.defaultAgentTitle,
        workspaceUrl: this.options.workspaceUrl?.(session?.cwd ?? context?.boundProjectCwd, session?.localSessionId),
        currentTask: session
          ? {
              cwd: detectProjectlessWorkspace(session.cwd) ? undefined : session.cwd,
              title: session.title,
              modelProvider: session.modelProvider,
              model: session.model,
              reasoningEffort: session.reasoningEffort,
              permissionMode: session.permissionMode,
              agentName: this.options.agents?.[session.agentName]?.title ?? session.agentName,
              sessionStatus: session.status,
              lastTurnStatus: session.lastTurnStatus,
            }
          : undefined,
      });
      try {
        if (replyMessageId) {
          if (!this.outbound.replyInteractiveCard) {
            throw new Error("The outbound transport cannot preserve the safe-restart topic.");
          }
          await this.outbound.replyInteractiveCard(
            contextKey,
            { messageId: replyMessageId, replyInThread: true },
            card,
          );
        } else {
          await this.outbound.sendInteractiveCard(contextKey, card);
        }
        return true;
      } catch (error) {
        this.logger.warn(
          { error, contextKey },
          "Failed to send startup status notification.",
        );
        return false;
      }
    }));
    if (deliveries.length > 0 && !deliveries.some(Boolean)) {
      throw new Error("Failed to send any startup status notification.");
    }
  }
}
