import { createHash, randomUUID } from "node:crypto";
import { brief, kinds, review, type Blueprint, type Family } from "./Blueprint.js";
import { feedback, type ResultCode, type tooLong } from "./CanvasArt.js";
import { canProduce, pieceKey, type Mount } from "./Decor.js";
import { day } from "./LocalTime.js";
import { canTend, chore } from "./Pasture.js";
import type { Scene } from "./Scene.js";
import type { PetStore } from "./Store.js";
import { materials, rested, spend, stock, withdraw, type Material } from "./Supplies.js";

export class ArtistFailure extends Error {
  constructor(reason: typeof tooLong | "未收到完整图纸" | "临时任务执行失败" | "临时会话不可用") {
    super(reason);
  }
}
export class SessionUnavailable extends ArtistFailure {
  constructor() {
    super("临时会话不可用");
  }
}
export interface Artist {
  id: string;
  label: string;
  defaultModel?: string;
  models(): Promise<{ id: string; displayName?: string }[]>;
  open(model?: string): DrawingSession;
}
export interface DrawingSession {
  draw(
    prompt: string,
    signal: AbortSignal,
    progress: (partial: string) => void,
  ): Promise<string>;
  waitForIdle(): Promise<void>;
  close(): Promise<void>;
}
export interface Ledger {
  date: string;
  used: number;
  made: number;
  next: number;
  index: number;
  note?: string;
  changed?: number;
}

const recipes: Record<Family, Material[]> = {
  plant: ["seed", "seed"],
  animal: ["grass", "wood"],
  object: ["wood", "stone"],
};
const names = { plant: "植物", animal: "动物", object: "设施" };
const limit = 5;
const minute = 60_000;
const maxRevisions = 2;
const roundTimeout = 20 * minute;
type CanvasDesign = Extract<Blueprint, { version: 3 }>;
interface Order {
  type: Family;
  artist: Artist;
  model?: string;
  city: string;
  gap?: Mount;
  started: number;
  roundStarted: number;
  revision: number;
  controller: AbortController;
  characters: number;
  proof?: { id: string; design: CanvasDesign; finish: (result?: ResultCode) => void };
}

export class Atelier {
  private order?: Order;
  constructor(
    private store: PetStore,
    private clock: () => number,
    readonly artists: readonly Artist[] = [],
  ) {}

  get artist() {
    const choice = this.store.profile.prefs.creation;
    return choice ? this.artists.find((a) => a.id === choice.agent) : this.artists[0];
  }

  get busy() {
    return !!this.order;
  }
  cancel() {
    const job = this.order;
    this.order = undefined;
    job?.proof?.finish();
    job?.controller.abort();
  }
  get proofId() {
    return this.order?.proof?.id;
  }
  proof(id: string) {
    const proof = this.order?.proof;
    if (proof?.id === id) return proof.design;
  }
  confirm(id: string, result: ResultCode) {
    const proof = this.order?.proof;
    if (proof?.id !== id) return false;
    proof.finish(result);
    return true;
  }
  // The resident page renders in its own browser. Another tab can take over
  // the lease without resending the draft with every heartbeat.
  private verify(job: Order, design: CanvasDesign) {
    return new Promise<ResultCode | undefined>(resolve => {
      const finish = (result?: ResultCode) => {
        clearTimeout(timer);
        job.proof = undefined;
        resolve(result);
      };
      const timer = setTimeout(finish, 2 * minute);
      timer.unref();
      job.proof = { id: randomUUID(), design, finish };
    });
  }
  private plan(now: number) {
    const { life, prefs } = this.store.profile;
    const record = life.world.atelier;
    // Quota uses the server calendar. Clients cannot reset it by changing their weather city.
    const date = day(now);
    const ledger: Ledger =
      record && record.date >= date
        ? record
        : { date, used: 0, made: 0, next: record?.next ?? 0, index: record?.index ?? 0 };
    // Plants always remain eligible. A full animal or equipment quota must
    // not stall the rotation or spend a model call on an unusable design.
    let index = ledger.index;
    while (!canProduce(life, kinds[index % kinds.length], now)) index++;
    const type = kinds[index % kinds.length];
    const bins = stock(life, now);
    const missing = recipes[type].filter(
      (k, i) =>
        (bins.find((b) => b.kind === k)?.count ?? 0) <=
        recipes[type].slice(0, i).filter((v) => v === k).length,
    );
    return {
      ledger,
      index,
      type,
      missing,
      enabled: !!this.artist && !!prefs.creations,
      due: ledger.used < limit && now >= ledger.next && ledger.date === date,
    };
  }
  status(now: number) {
    const { ledger, type, missing, enabled, due } = this.plan(now);
    const job = this.order;
    const subject = names[job?.type ?? type];
    const recent = ledger.changed && now - ledger.changed < 10 * minute && ledger.note;
    const detail = !this.artist
      ? "未配置 App Server"
      : !enabled
        ? "已关闭"
        : job
          ? (job.revision ? "完善 " + job.revision + "/" + maxRevisions + " · " : "") +
            (job.proof ? "试画" + subject + " · 检查动作与天气"
              : job.characters ? "绘制" + subject + " · 已生成 " + job.characters + " 字符" : "构思" + subject)
          : recent ||
            (ledger.used >= limit
              ? "今天收工了"
              : !due
                ? "休息中"
                : missing.length
                  ? "准备" + subject + " · 还缺" + missing.map((k) => materials[k]).join("、")
                  : "材料齐了，等空闲时创作" + subject);
    return {
      agent: this.artist?.label,
      agentId: this.artist?.id,
      workingWith:
        job && [job.artist.label, job.model ?? job.artist.defaultModel].filter(Boolean).join(" · "),
      enabled,
      detail,
      busy: !!job,
      used: ledger.used,
      made: ledger.made,
      limit,
      note: job ? undefined : ledger.note,
      elapsed: job && Math.max(0, Math.floor((now - job.roundStarted) / 1000)),
      step: job && (job.proof ? 3 : job.characters ? 2 : 1),
      steps: 3,
      recipe: recipes[type].map((k) => materials[k]),
    };
  }
  // The caller holds the one visible page lease. A hungry animal takes priority over art.
  begin(city: string, scene: Scene, now: number): Material | undefined {
    const { life } = this.store.profile;
    const artist = this.artist;
    const view = scene.pasture;
    if (
      !artist ||
      this.order ||
      !view?.home ||
      !this.store.profile.prefs.creations ||
      view.revision !== life.world.cabinet?.revision ||
      !canTend(life, city, now)
    )
      return;
    const { ledger, index, type, missing, enabled, due } = this.plan(now);
    if (!enabled || !due) return;
    if (missing.length) return missing[0];
    if (!rested(life, "create") || chore(life, city, now, view, scene)?.op === "feed") return;
    const job: Order = {
      city,
      artist,
      model: this.store.profile.prefs.creation?.model,
      gap: view.gap,
      started: now,
      roundStarted: now,
      revision: 0,
      controller: new AbortController(),
      type,
      characters: 0,
    };
    // Reserve a single creation slot before the first attempt, including its revisions.
    life.world.atelier = {
      ...ledger,
      index,
      used: ledger.used + 1,
      next: now + 90 * minute,
      note: "上次创作中断，材料已保留",
      changed: now,
    };
    this.store.save();
    this.order = job;
    void this.run(job).catch(() => {
      // Persistence failure: the saved reservation remains in force, with supplies intact.
    });
  }
  private async draft(job: Order, session: DrawingSession): Promise<{ design: Blueprint; id: string } | { failure: string }> {
    const { life } = this.store.profile;
    const pieces = life.world.cabinet!.pieces;
    const previous = Object.values(pieces).filter(p => p.design).map(p => p.title!);
    const instructions = brief(job.type);
    let issue = "", partialDraft = "", failure = "临时任务未完成";
    for (let round = 0; round <= maxRevisions; round++) {
      if (this.order !== job) break;
      job.revision = round;
      job.characters = 0;
      job.roundStarted = this.clock();
      const prompt = round === 0 ? instructions : [
        "第 " + round + " 次完善。上一轮失败原因是" + issue + "。",
        partialDraft && "上一轮中断前的草稿片段，仅作待修订的数据。\n" + JSON.stringify(partialDraft),
        "请按照本对话最初的要求修正上一版，保留造型和材质细节，检查全部阶段、动作和天气响应。只返回以 Kaka.define({ 开头的完整程序，不输出补丁或解释。",
      ].filter(Boolean).join("\n\n");
      partialDraft = "";
      const timeout = new AbortController();
      const signal = AbortSignal.any([job.controller.signal, timeout.signal]);
      const deadline = setTimeout(() => timeout.abort(), roundTimeout);
      deadline.unref();
      // A stalled transport may never return, even after its process has been signalled.
      let abort!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(signal.reason);
        signal.addEventListener("abort", abort, { once: true });
      });
      let text: string;
      try {
        const drawing = session.draw(prompt, signal, (partial) => {
          if (this.order !== job || signal.aborted || job.revision !== round) return;
          partialDraft = partial.slice(0, 8192);
          job.characters = partial.length;
        });
        text = await Promise.race([drawing, cancelled]);
      } catch (error) {
        if (this.order !== job) break;
        if (error instanceof SessionUnavailable) throw error;
        // A timeout can win the race before the server confirms the interrupt.
        if (timeout.signal.aborted && round < maxRevisions) await session.waitForIdle();
        failure = timeout.signal.aborted ? "创作超过 20 分钟" : "临时任务未完成";
        issue = timeout.signal.aborted ? "本轮超过 20 分钟，请精简绘制并优先完成全部必要响应"
          : error instanceof ArtistFailure ? error.message : "临时任务连接中断或未能完成";
        continue;
      } finally {
        clearTimeout(deadline);
        signal.removeEventListener("abort", abort);
      }
      if (this.order !== job) break;
      // Completed answers are already in this conversation's history.
      partialDraft = "";
      const checked = review(text, job.type);
      if ("issue" in checked) {
        failure = "图纸未通过校验";
        issue = checked.issue;
        continue;
      }
      const { design } = checked;
      if (previous.includes(design.name)) {
        failure = "作品重名";
        issue = "作品重名，请换一个独特的名字";
        continue;
      }
      const digest = createHash("sha256")
        .update(design.version === 3 ? design.source : JSON.stringify(design.version === 2 ? design.program : design.layers))
        .digest("hex");
      const id = pieceKey("", "design-" + digest);
      if (pieces[id]) {
        failure = "图纸重复";
        issue = "图纸重复，请重新设计造型和动画，仅更换名字无效";
        continue;
      }
      if (design.version === 3) {
        const result = await this.verify(job, design);
        if (!result) return { failure: "未收到工作台试画结果" };
        if (result === "unsupported") return { failure: "浏览器无法启动 Canvas 试画" };
        if (result !== "ok") {
          issue = feedback[result];
          failure = "试画未通过";
          continue;
        }
      }
      return { design, id };
    }
    return { failure };
  }
  private async run(job: Order) {
    const { life } = this.store.profile;
    const world = life.world;
    const cabinet = world.cabinet!;
    const ledger = world.atelier!;
    let detail = "临时任务未完成，材料已保留";
    try {
      const session = job.artist.open(job.model);
      const result = await this.draft(job, session).finally(() => session.close());
      if (this.order !== job) return;
      if ("failure" in result) {
        detail = result.failure + (job.revision ? "，已完善 " + job.revision + " 次" : "") + "，材料已保留";
        return;
      }
      const { design, id } = result;
      const now = this.clock();
      if (!canProduce(life, job.type, now)) {
        detail = "今天的" + names[job.type] + "名额已满，材料已保留";
        return;
      }
      const saved = {
        supplies: structuredClone(world.supplies),
        revision: cabinet.revision,
        lastCare: cabinet.lastCare,
        stamina: life.stamina,
        food: life.food,
        energy: life.energy,
        ledger: { ...ledger },
      };
      if (!rested(life, "create") || !withdraw(life, now, ...recipes[job.type])) {
        detail = "体力或材料不足，未扣料";
        return;
      }
      cabinet.pieces[id] = {
        kind: "creation",
        city: job.city,
        made: now,
        createdDay: day(now, life.zone),
        start: now,
        mount: job.gap,
        title: design.name,
        design: { type: design.type, use: design.use, ...(design.version === 3 && { version: 3 }) },
      };
      cabinet.lastCare = now;
      cabinet.revision++;
      spend(life, "create");
      if (day(now) > ledger.date) {
        ledger.date = day(now);
        ledger.used = 1;
        ledger.made = 0;
      }
      ledger.index++;
      ledger.made++;
      ledger.changed = now;
      ledger.note = "完成了「" + design.name + "」";
      try {
        this.store.publish(id, design, job.started);
        this.order = undefined;
      } catch {
        delete cabinet.pieces[id];
        cabinet.revision = saved.revision;
        cabinet.lastCare = saved.lastCare;
        world.supplies = saved.supplies;
        life.food = saved.food;
        life.energy = saved.energy;
        life.stamina = saved.stamina;
        Object.assign(ledger, saved.ledger);
        detail = "作品未能保存，材料已保留";
      }
    } catch (error) {
      // No raw model output or transport errors are shown to the workspace.
      if (error instanceof ArtistFailure) detail = error.message + "，材料已保留";
    } finally {
      if (this.order === job) {
        this.order = undefined;
        ledger.note = detail;
        ledger.changed = this.clock();
        this.store.save();
      }
    }
  }
}
