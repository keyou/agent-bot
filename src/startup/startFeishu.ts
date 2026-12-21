import type { RestartNotificationTarget } from "../supervision/SafeRestartScheduler.js";
import { ConnectorLifecycle, type OptionalConnector } from "../application/ConnectorLifecycle.js";

export interface StartupNotificationSender {
  notify(startedAt: Date, restartReason: string, restartTargets?: RestartNotificationTarget[]): Promise<void>;
}

export function createFeishuLifecycle(
  connector: OptionalConnector,
  notifier: StartupNotificationSender,
  startedAt: Date,
  restartReason: string,
  restartTargets: RestartNotificationTarget[] = [],
  onError: (error: unknown) => void = () => undefined,
): ConnectorLifecycle {
  return new ConnectorLifecycle(connector, {
    connected: () => notifier.notify(startedAt, restartReason, restartTargets),
    onError,
  });
}
