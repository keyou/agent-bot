import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import type { Logger } from "pino";
import { compareSemver } from "../cli/SelfUpdater.js";
import { CardRenderer } from "../feishu/CardRenderer.js";
import type { CardAction, FeishuOutbound } from "../feishu/types.js";
import type { StateStore } from "../state/StateStore.js";
import { sanitizeUpdateDiagnostic } from "../cli/SelfUpdateRunner.js";
import { publishedVersionSchema, stableVersionSchema } from "./PublishedRelease.js";
import type { UpdateCheckSchedule, UpdateNotice } from "./types.js";

function diagnostic(error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  if (/fetch failed|ENOTFOUND|ECONNREFUSED/iu.test(message)) return "无法连接版本仓库，请检查网络后重试。";
  if (/timeout|timed out/iu.test(message)) return "请求超时，请稍后重试。";
  return sanitizeUpdateDiagnostic(message).slice(-500);
}

interface DailyUpdateOptions {
  store: StateStore;
  outbound?: Pick<FeishuOutbound, "sendInteractiveCard" | "updateInteractiveCard">;
  logger: Pick<Logger, "warn" | "info">;
  currentVersion: string;
  userOpenId(): string | undefined;
  preferences?(): { enabled: boolean; alpha?: boolean } | undefined;
  onChange?(): void;
  configure?(field: "enabled" | "alpha", value: boolean): void;
  readLatest(alpha: boolean): Promise<string>;
  readNotes(version: string): Promise<string | { notes: string; englishNotes: string }>;
  checkSupport(version: string): Promise<void>;
  applyUpdate(version: string): Promise<void>;
  hasPendingUpdate(): boolean;
  pendingVersion(): string | undefined;
  now?(): number;
  random?(): number;
}

export function scheduleDailyUpdate(now: number, random = Math.random): UpdateCheckSchedule {
  const start = new Date(now);
  if (start.getHours() >= 17) start.setDate(start.getDate() + 1);
  start.setHours(10, 0, 0, 0);
  const end = new Date(start);
  end.setHours(17, 0, 0, 0);
  const lower = Math.max(now, start.getTime());
  const dueAt = lower + Math.floor(Math.min(0.999999999, Math.max(0, random())) * (end.getTime() - lower));
  return { day: localDay(start.getTime()), dueAt, checked: false };
}

function localDay(now: number): string {
  const date = new Date(now);
  return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
}

export class DailyUpdateMonitor {
  private readonly renderer = new CardRenderer();
  private readonly now: () => number;
  private timer?: ReturnType<typeof setInterval>;
  private stopped = true;
  private work: Promise<void> = Promise.resolve();
  private busy = false;
  private cardWrites: Promise<void> = Promise.resolve();
  private readonly lastCardState = new Map<string, string>();

  constructor(private readonly options: DailyUpdateOptions) {
    this.now = options.now ?? Date.now;
  }

  async start(): Promise<void> {
    if (!this.stopped) return;
    this.stopped = false;
    this.work = this.recover().catch((error: unknown) => this.logError(error));
    await this.work;
    if (this.stopped) return;
    this.timer = setInterval(() => this.poll(), 1_000);
    this.timer.unref();
    this.poll();
  }

  async stop(): Promise<void> {
    this.stopped = true;
    clearInterval(this.timer);
    await this.work;
    await Promise.all([this.checking, this.applying]);
  }

  async cancel(action: CardAction): Promise<void> {
    const notice = this.requireActionNotice(action);
    if (notice.status === "cancelled") return;
    if ((notice.status !== "countdown" && notice.status !== "announcing")
      || (notice.deadline !== undefined && this.now() >= notice.deadline)) {
      throw new Error("取消倒计时已结束，请查看安全重启卡片中的更新状态。");
    }
    this.save({ ...notice, messageId: action.messageId, status: "cancelled" });
    this.options.logger.info({ version: notice.version }, "Cancelled automatic Agent Bot update.");
    await this.refreshCard(notice.version);
  }

  updateNow(action: CardAction): void {
    const notice = this.requireActionNotice(action);
    if (notice.status === "preparing" || notice.status === "scheduled" || notice.status === "completed") return;
    if (notice.status !== "countdown" || !notice.messageId) {
      throw new Error("本次更新已结束或尚未就绪。");
    }
    const now = this.now();
    if (notice.deadline !== undefined && now < notice.deadline) {
      this.save({ ...notice, deadline: now });
      this.options.logger.info({ version: notice.version }, "Owner requested immediate Agent Bot update preparation.");
    }
    if (this.active?.status === "countdown") this.begin(this.active);
  }

  private requireActionNotice(action: CardAction): UpdateNotice {
    if (this.stopped) throw new Error("自动更新已停止。");
    const notice = this.options.store.getUpdateNotice(String(action.value.version ?? ""));
    if (!notice || notice.token !== this.active?.token || !action.messageId || action.userId !== notice.userOpenId
      || action.userId !== this.options.userOpenId() || action.value.token !== notice.token
      || (notice.messageId && notice.messageId !== action.messageId)) {
      throw new Error("更新卡片已失效或无权操作。");
    }
    return notice;
  }

  async cancelPreparedUpdate(version: string): Promise<void> {
    const notice = this.options.store.getUpdateNotice(version);
    if (!notice || (notice.status !== "preparing" && notice.status !== "scheduled")) return;
    this.save({ ...notice, status: "cancelled" });
    await this.refreshCard(version).catch((error: unknown) => this.logError(error));
  }

  private poll(): void {
    if (this.stopped || this.busy) return;
    this.busy = true;
    this.work = this.tick().catch((error: unknown) => this.logError(error)).finally(() => { this.busy = false; });
  }

  private async tick(): Promise<void> {
    const notice = this.active;
    if (notice?.status === "installing" && this.waitingSince !== undefined) {
      await this.readInstallationResult(notice);
      return;
    }
    if (notice?.status === "countdown") {
      if (this.now() >= notice.deadline!) this.begin(notice);
      else this.refreshCard(notice.version);
      return;
    }
    if (!this.preferences().enabled || this.inProgress() || this.checking) return;
    const now = this.now();
    let schedule = this.options.store.getUpdateCheckSchedule();
    if (!schedule || schedule.day !== localDay(now)) {
      // Keep tomorrow's persisted random slot when starting after the daily window.
      if (!schedule || schedule.dueAt <= now) {
        schedule = { ...scheduleDailyUpdate(now, this.options.random), lastCheck: this.check };
        this.options.store.saveUpdateCheckSchedule(schedule);
        this.options.logger.info({ dueAt: new Date(schedule.dueAt).toISOString() }, "Scheduled daily Agent Bot update check.");
      }
    }
    if (schedule.checked || now < schedule.dueAt) return;
    const hour = new Date(now).getHours();
    if (hour < 10 || hour >= 17) return;
    if (this.options.hasPendingUpdate()) return;
    this.options.store.saveUpdateCheckSchedule({ ...schedule, checked: true });
    this.requestCheck(true);
  }

  private checking?: Promise<void>;
  private applying?: Promise<void>;
  private active?: UpdateNotice;
  private check?: UpdateCheckSchedule["lastCheck"];
  private progress?: string;
  private waitingSince?: number;

  private preferences() {
    const settings = this.options.preferences?.();
    return { enabled: settings?.enabled !== false, alpha: settings?.alpha === true };
  }

  snapshot() {
    const notice = this.active;
    const pending = notice && ["countdown", "preparing", "scheduled", "installing"].includes(notice.status);
    return {
      ...this.preferences(), currentVersion: this.options.currentVersion, serverTime: this.now(),
      checkedAt: this.check?.at, version: notice?.version,
      status: this.waitingSince !== undefined ? "restarting" : this.checking && !pending ? "checking"
        : notice?.status ?? (this.check?.error ? "failed" : this.check ? "current" : "idle"),
      notes: notice?.notes, englishNotes: notice?.englishNotes,
      deadline: notice?.status === "countdown" ? notice.deadline : undefined,
      error: notice?.error ?? this.check?.error, unsupported: notice?.unsupported,
      progress: notice?.status === "preparing" ? this.progress : undefined,
    };
  }

  private save(notice: UpdateNotice) {
    this.options.store.saveUpdateNotice(notice);
    this.active = notice;
    this.options.onChange?.();
  }

  private remember(version?: string, error?: string) {
    const schedule = this.options.store.getUpdateCheckSchedule() ?? scheduleDailyUpdate(this.now(), this.options.random);
    this.check = { at: this.now(), alpha: this.preferences().alpha, version, error };
    this.options.store.saveUpdateCheckSchedule({ ...schedule, lastCheck: this.check });
  }

  configure(field: "enabled" | "alpha", value: boolean) {
    if (!this.options.configure) throw new Error("当前环境不支持修改更新设置。");
    this.options.configure(field, value);
    const notice = this.active;
    if (notice?.status === "countdown" && !value && (field === "enabled" || notice.version.includes("-alpha."))) {
      this.cancelCountdown(notice);
    }
    if (field === "alpha" && !this.inProgress()) {
      this.active = this.check = undefined;
      const schedule = this.options.store.getUpdateCheckSchedule();
      if (schedule) this.options.store.saveUpdateCheckSchedule({ ...schedule, lastCheck: undefined });
    }
    this.options.onChange?.();
  }

  private inProgress() {
    return !!this.active && ["countdown", "preparing", "scheduled", "installing"].includes(this.active.status);
  }

  requestCheck(automatic = false) {
    if (this.checking || this.inProgress()) return;
    if (this.stopped || this.options.hasPendingUpdate()) throw new Error("设备正在更新或等待重启，请稍后再试。");
    const alpha = this.preferences().alpha;
    this.checking = this.inspect(automatic, alpha).catch((error: unknown) => {
      if (!this.stopped && this.preferences().alpha === alpha) {
        this.active = undefined;
        this.remember(undefined, diagnostic(error));
      }
      this.logError(error);
    }).finally(() => { this.checking = undefined; this.options.onChange?.(); });
    this.options.onChange?.();
  }

  private async inspect(automatic: boolean, alpha: boolean) {
    const version = (alpha ? publishedVersionSchema : stableVersionSchema).parse(await this.options.readLatest(alpha));
    const stale = () => this.stopped || this.preferences().alpha !== alpha || !!this.applying || this.options.hasPendingUpdate();
    if (stale()) return;
    if (compareSemver(version, this.options.currentVersion) <= 0) {
      this.active = undefined;
      this.remember();
      return;
    }
    const previous = this.options.store.getUpdateNotice(version);
    if (automatic && previous && previous.status !== "available") {
      this.active = previous;
      this.remember(version);
      return;
    }
    const [summary, error] = await Promise.all([
      this.options.readNotes(version).catch((reason: unknown) => {
        this.logError(reason);
        return "更新简介暂时无法读取。";
      }),
      this.options.checkSupport(version).then(() => undefined, diagnostic),
    ]);
    if (stale()) return;
    const auto = this.preferences().enabled && previous?.status !== "cancelled" && !error;
    const notice: UpdateNotice = {
      version, currentVersion: this.options.currentVersion, userOpenId: this.options.userOpenId() ?? "",
      token: randomUUID(), ...(typeof summary === "string" ? { notes: summary } : summary),
      status: error ? "failed" : auto ? "countdown" : previous?.status === "cancelled" ? "cancelled" : "available",
      error, unsupported: !!error, deadline: auto ? this.now() + 60_000 : undefined,
    };
    this.save(notice);
    this.remember(version);
    if (auto || (automatic && error)) this.announce(notice);
  }

  private announce(notice: UpdateNotice) {
    const outbound = this.options.outbound;
    if (!outbound || !notice.userOpenId) return;
    // Delivery is optional. A delayed receipt must never reset a cancelled or expired countdown.
    void (async () => {
      const messageId = await outbound.sendInteractiveCard(
        `open_id:${notice.userOpenId}`, this.renderer.renderUpdateNotice(notice, this.now()), notice.token,
      );
      if (this.stopped || !messageId || this.active?.token !== notice.token) return;
      this.save({ ...this.active, messageId });
      this.refreshCard(notice.version);
    })().catch((error: unknown) => this.logError(error));
  }

  private cancelCountdown(notice: UpdateNotice) {
    this.save({ ...notice, status: "cancelled" });
    this.refreshCard(notice.version);
  }

  act(action: "install" | "cancel", version: string) {
    const notice = this.active;
    if (this.stopped || this.checking || !notice || notice.version !== version || notice.unsupported
        || !["available", "cancelled", "countdown"].includes(notice.status)
        || (!this.preferences().alpha && version.includes("-alpha."))) {
      throw new Error("更新状态已变化，请重新检查。");
    }
    if (action === "cancel") {
      if (notice.status !== "countdown" || this.now() >= notice.deadline!) throw new Error("取消倒计时已结束。");
      this.cancelCountdown(notice);
    } else {
      this.begin(notice);
    }
  }

  private begin(notice: UpdateNotice) {
    if (this.applying || this.stopped) return;
    this.applying = this.apply(notice).catch((error: unknown) => this.logError(error))
      .finally(() => { this.applying = undefined; });
  }

  private async apply(notice: UpdateNotice) {
    this.progress = undefined;
    this.save({ ...notice, status: "preparing" });
    this.refreshCard(notice.version);
    try {
      if (this.options.hasPendingUpdate()) throw new Error("已有更新或重启正在等待执行，请稍后重试。");
      await this.options.applyUpdate(notice.version);
      if (this.active?.status === "preparing") this.save({ ...this.active, status: "scheduled" });
    } catch (error) {
      this.installFailed(error);
    }
    this.refreshCard(notice.version);
  }

  preparing(version: string, progress: string) {
    if (this.active?.version === version) {
      this.progress = diagnostic(progress);
      this.options.onChange?.();
    }
  }

  // Manual selections from other channels still use the same device status and restart gate.
  async selected(version: string, prepare: () => Promise<void>) {
    if (this.inProgress() || this.checking || this.stopped) throw new Error("正在检查或安装更新，请稍后再试。");
    this.progress = undefined;
    this.save({ version, currentVersion: this.options.currentVersion, userOpenId: "", token: randomUUID(),
      status: "preparing", notes: this.active?.version === version ? this.active.notes : "" });
    this.remember(version);
    try {
      await prepare();
      if (this.active?.status === "preparing") this.save({ ...this.active, status: "scheduled" });
    } catch (error) {
      this.installFailed(error);
      throw error;
    }
  }

  installing(version: string, resultPath: string) {
    if (this.active?.version === version) {
      this.save({ ...this.active, status: "installing", resultPath });
    }
  }

  installFailed(error: unknown) {
    this.waitingSince = undefined;
    if (this.active && this.inProgress()) {
      this.save({ ...this.active, status: "failed", error: diagnostic(error) });
      this.refreshCard(this.active.version);
    }
    this.logError(error);
  }

  // The detached installer cannot write its receipt until this service reports ready.
  private async readInstallationResult(notice: UpdateNotice) {
    try {
      const result = JSON.parse(await readFile(notice.resultPath!, "utf8")) as Record<string, unknown>;
      if (result.toVersion !== notice.version || result.fromVersion !== notice.currentVersion) throw new Error("安装结果与目标版本不匹配。");
      this.waitingSince = undefined;
      if (result.status === "updated" && this.options.currentVersion === notice.version) {
        this.save({ ...notice, status: "completed" });
        this.refreshCard(notice.version);
      } else {
        const pending = Array.isArray(result.pendingConnections) && result.pendingConnections.length
          ? "回滚时仍在重连：" + result.pendingConnections.join("、") : undefined;
        const detail = [result.error, result.rollbackError, pending].filter(Boolean).join("；") || "运行版本与安装目标不一致。";
        this.installFailed(new Error((result.status === "rolled-back" ? "已回滚至 " + this.options.currentVersion + "：" : "") + detail));
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") this.installFailed(error);
      else if (this.now() - this.waitingSince! > 120_000) this.installFailed(new Error("安装器未返回结果，请检查更新日志。"));
    }
  }

  private async recover() {
    this.check = this.options.store.getUpdateCheckSchedule()?.lastCheck;
    const remembered = this.check?.version && this.options.store.getUpdateNotice(this.check.version);
    if (remembered && this.check?.alpha === this.preferences().alpha && compareSemver(remembered.version, this.options.currentVersion) > 0) {
      this.active = remembered;
    }
    for (const notice of this.options.store.listPendingUpdateNotices()) {
      if (notice.status === "installing" && notice.resultPath) {
        this.waitingSince = this.now();
        this.active = notice;
        continue;
      } else if (compareSemver(this.options.currentVersion, notice.version) >= 0) {
        this.save({ ...notice, status: "completed" });
      } else if (notice.status === "countdown" || notice.status === "announcing") {
        const { enabled, alpha } = this.preferences();
        const resume = enabled && (alpha || !notice.version.includes("-alpha."));
        this.save({ ...notice, status: resume ? "countdown" : "cancelled", deadline: this.now() + 60_000 });
      } else if (this.options.pendingVersion() === notice.version) {
        this.save({ ...notice, status: "scheduled" });
      } else {
        this.save({ ...notice, status: "failed", error: "上次更新中断，当前版本未变，请重新检查。" });
      }
      this.refreshCard(notice.version);
    }
  }

  private refreshCard(version: string): Promise<void> {
    const write = this.cardWrites.then(async () => {
      if (this.stopped) return;
      const notice = this.options.store.getUpdateNotice(version)!;
      if (!notice.messageId || !this.options.outbound || notice.userOpenId !== this.options.userOpenId()) return;
      const key = `${notice.status}:${notice.status === "countdown" ? Math.ceil((notice.deadline! - this.now()) / 5_000) : ""}`;
      if (this.lastCardState.get(version) === key) return;
      await this.options.outbound.updateInteractiveCard(notice.messageId, this.renderer.renderUpdateNotice(notice, this.now()));
      this.lastCardState.set(version, key);
    });
    this.cardWrites = write.catch((error: unknown) => this.logError(error));
    return this.cardWrites;
  }

  private logError(error: unknown): void {
    this.options.logger.warn({ error }, "Automatic Agent Bot update did not complete.");
  }
}
