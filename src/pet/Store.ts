import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { createYard } from "./Backyard.js";
import { newWorld } from "./World.js";
import { createLife, type Life } from "./Life.js";
import { currentActivity, measureActivities, timer, type ActivityTimer, type Change, type Receipt } from "./DailyActivities.js";
import { day } from "./LocalTime.js";
import { blueprint, decode, type Blueprint } from "./Blueprint.js";
import { recoverActivities } from "./ActivityHistory.js";
import { preserve } from "./Decor.js";
import { illustration, illustrationKey, redraw } from "./Illustrations.js";
import { displayDecorations, workshopTask } from "./Christmas.js";

const strength = z.number().int().min(0).max(150);
const defaultBackground = 20;
export const catalogId = z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
const fields = z.object({
  creations: z.boolean().optional(),
  creation: z.object({ agent: catalogId, model: catalogId.optional() }).strict().nullable().optional(),
  awareness: z.boolean(),
  hidePet: z.boolean().optional(),
  hidePieces: z.boolean().optional(),
  showRoutes: z.boolean().optional(),
  showDecorations: z.boolean().optional(),
  weatherStrength: strength,
  backgroundStrength: strength,
});
export const settingsPatch = fields.partial().strict().refine((patch) =>
  Object.values(patch).some((value) => value !== undefined),
);
const settings = fields.extend({
  showRoutes: z.boolean().default(false),
  showDecorations: z.boolean().default(false),
  weatherStrength: strength.default(40),
  backgroundStrength: strength.default(defaultBackground),
  previousWeatherStrength: strength.positive().default(40),
  previousBackgroundStrength: strength.positive().default(defaultBackground),
  revision: z.number().int().nonnegative().default(0),
});
export type Settings = z.infer<typeof settings>;
interface Profile {
  running: ActivityTimer;
  browserZone?: string;
  life: Life;
  prefs: Settings;
}
export class PetStore {
  private readonly db: Database.Database;
  readonly profile: Profile;
  private saved = "";
  private activityCount = 0;
  private readonly drawings = new Map<string, Blueprint>();
  constructor(directory: string, now: number, private readonly clock: () => number = () => now) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = (this.db = new Database(path.join(directory, "pet.sqlite")));
    try {
      const version = db.pragma("user_version", { simple: true });
      if (typeof version !== "number" || version < 0 || version > 5) throw new Error("不支持的宠物存档版本");
      if (version === 0)
        db.exec("CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
      this.saved = (db.prepare("SELECT data FROM profile WHERE id=1").pluck().get() as string) || "";
      if (this.saved) {
        // Retire the old controller without touching historical tables or ordinary Workspace tasks.
        const { life, prefs, browserZone, running } = JSON.parse(this.saved);
        life.yard ??= createYard(now);
        life.world ??= newWorld();
        delete life.world.plan;
        delete life.world.thought;
        // Task changes used to start multi-hour trips. Retire only that
        // itinerary, retaining the collection, plots and local exploration.
        for (const key of ["journey", "roads", "nextTrip", "proposal", "favorite", "considerAfter"])
          delete life.world[key];
        life.away = false;
        const oldTrip = ["travel", "pack", "explore", "camp"];
        if (oldTrip.includes(life.paused?.action)) delete life.paused;
        const returning = oldTrip.includes(life.action);
        if (returning) {
          life.action = life.action === "camp" ? "nap" : "home";
          life.until = life.at + 300000;
          delete life.world.outing;
        }
        // Old "work" was an interruptible 25-minute shift, not a stocktake.
        if (version < 5 && life.action === "work") life.action = "duty";
        this.profile = { life, prefs: settings.parse(prefs), browserZone, running: returning ? timer(life, life.at) : running ?? timer(life, now) };
        // Earlier profiles persisted defaults before the first settings change.
        const saved = this.profile.prefs;
        if (saved.revision === 0) {
          saved.showDecorations = false;
          if (saved.backgroundStrength === 40 && saved.previousBackgroundStrength === 40) {
            saved.backgroundStrength = saved.previousBackgroundStrength = defaultBackground;
          }
        }
      } else {
        const life = createLife(now, Math.floor(Math.random() * 2 ** 32));
        this.profile = {
          life, running: timer(life, now),
          prefs: settings.parse({ awareness: true }),
        };
      }
      if (!this.profile.prefs.showDecorations) displayDecorations(this.profile.life, false, now);
      db.transaction(() => {
        db.exec("CREATE TABLE IF NOT EXISTS artwork (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
        if (version < 3) {
          db.exec(`CREATE TABLE daily_activities (
            date TEXT NOT NULL, activity TEXT NOT NULL, count INTEGER NOT NULL, updated INTEGER NOT NULL,
            PRIMARY KEY (date, activity)
          ) WITHOUT ROWID`);
        }
        this.activityCount = Number(db.prepare("SELECT MAX(updated) FROM daily_activities").pluck().get());
        if (version < 4) {
          if (this.saved) this.recoverHistory();
        }
        if (version < 5) {
          db.exec(`ALTER TABLE daily_activities ADD COLUMN duration_ms INTEGER NOT NULL DEFAULT 0;
            ALTER TABLE daily_activities ADD COLUMN untimed INTEGER NOT NULL DEFAULT 0;
            UPDATE daily_activities SET untimed = count;
            PRAGMA user_version = 5`);
        }
        this.save([], []);
      })();
    } catch (error) {
      db.close();
      throw error;
    }
  }
  private recoverHistory() {
    const { life } = this.profile;
    preserve(life);
    for (const p of Object.values(life.world.cabinet!.pieces)) p.createdDay ??= day(p.made, life.zone);
    const existing = this.db.prepare("SELECT count FROM daily_activities WHERE date=? AND activity=?").pluck();
    const write = this.db.prepare("INSERT OR REPLACE INTO daily_activities (date,activity,count,updated) VALUES (?, ?, ?, ?)");
    for (const { date, activity, count } of recoverActivities(life)) {
      // Version 3 may already have counted some of the same events.
      const prior = Number(existing.get(date, activity) ?? 0);
      if (count <= prior) continue;
      this.activityCount += count - prior;
      write.run(date, activity, count, this.activityCount);
    }
  }
  private drawing(id: string) {
    const cached = this.drawings.get(id);
    if (cached) return cached;
    const raw = this.db.prepare("SELECT data FROM artwork WHERE id=?").pluck().get(id);
    if (typeof raw !== "string") return;
    const saved = JSON.parse(raw);
    const design = saved.version === 2 || saved.version === 3 ? decode(saved.source, saved.type) : blueprint.safeParse(saved).data;
    if (!design) return;
    if (this.drawings.size >= 64) this.drawings.delete(this.drawings.keys().next().value!);
    const current = redraw(design);
    this.drawings.set(id, current);
    return current;
  }
  artwork(id: string) {
    const design = this.drawing(id);
    if (!design || design.version === 1) return design;
    const { source: _, ...metadata } = design;
    return metadata;
  }
  canvas(id: string) {
    const task = workshopTask(this.profile.life, this.clock());
    if (task && task.id === id) return illustration(task.kind);
    const piece = this.profile.life.world.cabinet?.pieces[id];
    const key = piece && illustrationKey(piece);
    if (key) return illustration(key);
    const design = this.drawing(id);
    return design?.version === 3 ? design : undefined;
  }
  // The immutable drawings never participate in the profile's regular heartbeat writes.
  publish(id: string, design: Blueprint, startedAt?: number) {
    const before = this.saved;
    const running = this.profile.running;
    const count = this.activityCount;
    try {
      this.db.transaction(() => {
        const data = design.version === 2 ? { version: 2, type: design.type, source: design.source } : design;
        this.db.prepare("INSERT INTO artwork VALUES (?,?)").run(id, JSON.stringify(data));
        const piece = this.profile.life.world.cabinet?.pieces[id];
        this.save(piece ? [{ at: piece.made, activity: "AI 创作", startedAt }] : []);
      })();
    } catch (error) {
      this.saved = before;
      this.profile.running = running;
      this.activityCount = count;
      throw error;
    }
  }
  updateSettings(patch: z.infer<typeof settingsPatch>) {
    const current = this.profile.prefs;
    const next = { ...current, ...patch, revision: current.revision + 1 };
    if (next.weatherStrength) next.previousWeatherStrength = next.weatherStrength;
    if (next.backgroundStrength) next.previousBackgroundStrength = next.backgroundStrength;
    this.profile.prefs = next;
    const life = this.profile.life;
    const before = patch.showDecorations === undefined ? undefined : {
      decorations: life.decorations && { ...life.decorations }, christmas: life.christmas && { ...life.christmas },
      action: life.action, until: life.until,
    };
    try {
      if (patch.showDecorations !== undefined) displayDecorations(life, patch.showDecorations, this.clock());
      this.save();
    } catch (error) {
      if (before) Object.assign(life, before);
      this.profile.prefs = current;
      throw error;
    }
  }
  get activityRevision() {
    return this.activityCount;
  }
  achievements(after = 0, now?: number) {
    const rows = this.db.prepare(`SELECT date, activity, count, duration_ms AS durationMs, untimed FROM daily_activities
      WHERE updated > ? ORDER BY date DESC, count DESC, activity`).all(after) as
      { date: string; activity: string; count: number; durationMs: number; untimed: number }[];
    return { revision: this.activityCount, rows, current: now === undefined ? undefined : currentActivity(this.profile.running, now) };
  }
  save(events: readonly Receipt[] = [], changes: Change[] = [timer(this.profile.life, this.clock())]) {
    const { clock, rows } = measureActivities(this.profile.running, changes, events);
    const data = JSON.stringify({ ...this.profile, running: clock });
    if (this.saved === data && !rows.length) return;
    const write = () => this.db.prepare("INSERT OR REPLACE INTO profile VALUES (1,?)").run(data);
    if (rows.length) {
      // A receipt and its effects must survive a restart together. Keep history out of heartbeats.
      this.db.transaction(() => {
        write();
        const increment = this.db.prepare(`INSERT INTO daily_activities (date,activity,count,duration_ms,updated)
          VALUES (?, ?, ?, ?, ?) ON CONFLICT(date, activity) DO UPDATE SET count = count + excluded.count,
          duration_ms = duration_ms + excluded.duration_ms, updated = excluded.updated`);
        for (const { date, activity, count, durationMs } of rows)
          increment.run(date, activity, count, durationMs, this.activityCount + rows.length);
      })();
      this.activityCount += rows.length;
    } else write();
    this.profile.running = clock;
    this.saved = data;
  }
  close() {
    this.db.close();
  }
}
