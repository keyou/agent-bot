import { createHash } from "node:crypto";
import { brief, decode, kinds, type Family } from "./Blueprint.js";
import { pieceKey, type Mount } from "./Decor.js";
import { day } from "./LocalTime.js";
import { canTend, chore } from "./Pasture.js";
import type { Scene } from "./Scene.js";
import type { PetStore } from "./Store.js";
import { materials, rested, spend, stock, withdraw, type Material } from "./Supplies.js";

export interface Artist {
  label: string;
  draw(prompt: string, signal: AbortSignal, progress: (partial: string) => void): Promise<string>;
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
const sections = ["layers", "stages", "actions", "weather"];
interface Order {
  type: Family;
  city: string;
  gap?: Mount;
  started: number;
  controller: AbortController;
  section: number;
}

export class Atelier {
  private order?: Order;
  constructor(
    private store: PetStore,
    private clock: () => number,
    private artist?: Artist,
  ) {}

  get busy() {
    return !!this.order;
  }
  cancel() {
    const job = this.order;
    this.order = undefined;
    job?.controller.abort();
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
    const type = kinds[ledger.index % kinds.length];
    const bins = stock(life, now);
    const missing = recipes[type].filter(
      (k, i) =>
        (bins.find((b) => b.kind === k)?.count ?? 0) <=
        recipes[type].slice(0, i).filter((v) => v === k).length,
    );
    return {
      ledger,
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
          ? ["构思" + subject, "绘制外形", "描绘成长", "编排动作", "适配天气"][job.section]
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
      enabled,
      detail,
      busy: !!job,
      used: ledger.used,
      made: ledger.made,
      limit,
      note: job ? undefined : ledger.note,
      elapsed: job && Math.max(0, Math.floor((now - job.started) / 1000)),
      step: job && job.section + 1,
      steps: sections.length + 1,
      recipe: recipes[type].map((k) => materials[k]),
    };
  }
  // The caller holds the one visible page lease. A hungry animal takes priority over art.
  begin(city: string, scene: Scene, now: number): Material | undefined {
    const { life } = this.store.profile;
    const view = scene.pasture;
    if (
      !this.artist ||
      this.order ||
      !view?.home ||
      !this.store.profile.prefs.creations ||
      view.revision !== life.world.cabinet?.revision ||
      !canTend(life, city, now)
    )
      return;
    const { ledger, type, missing, enabled, due } = this.plan(now);
    if (!enabled || !due) return;
    if (missing.length) return missing[0];
    if (!rested(life, "create") || chore(life, city, now, view, scene)?.op === "feed") return;
    const job: Order = {
      city,
      gap: view.gap,
      started: now,
      controller: new AbortController(),
      type,
      section: 0,
    };
    // Reserve before spawning. Restarts, invalid drawings and cancellations never buy extra calls.
    life.world.atelier = {
      ...ledger,
      used: ledger.used + 1,
      next: now + 90 * minute,
      note: "上次创作中断，材料已保留",
      changed: now,
    };
    this.store.save();
    this.order = job;
    void this.run(job, this.artist).catch(() => {
      // Persistence failure: the saved reservation remains in force, with supplies intact.
    });
  }
  private async run(job: Order, artist: Artist) {
    const { life } = this.store.profile;
    const world = life.world;
    const cabinet = world.cabinet!;
    const ledger = world.atelier!;
    const signal = AbortSignal.any([job.controller.signal, AbortSignal.timeout(240000)]);
    const previous = Object.values(cabinet.pieces)
      .filter((p) => p.design)
      .map((p) => p.title!);
    let detail = "临时任务未完成，材料已保留";
    try {
      const result = await artist.draw(brief(job.type, life.sky, previous.slice(-12)), signal, (partial) => {
        const count = sections.filter(
          (name) => partial.includes('"' + name + '"') || partial.includes("// " + name),
        ).length;
        job.section = Math.max(job.section, count);
      });
      if (this.order !== job || signal.aborted) return;
      const design = decode(result, job.type);
      if (!design || previous.includes(design.name)) {
        detail = "图纸不合格或重名，材料已保留";
        return;
      }
      const digest = createHash("sha256")
        .update(JSON.stringify(design.version === 2 ? design.program : design.layers))
        .digest("hex");
      const id = pieceKey("", "design-" + digest);
      if (cabinet.pieces[id]) {
        detail = "图纸重复，材料已保留";
        return;
      }
      const now = this.clock();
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
        start: now,
        mount: job.gap,
        title: design.name,
        design: { type: design.type, use: design.use },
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
        this.store.publish(id, design);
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
    } catch {
      // No raw model output or transport errors are shown to the workspace.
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
