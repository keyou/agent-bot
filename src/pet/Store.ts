import fs from "node:fs";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import Database from "better-sqlite3";
import { parseDocument, type Document } from "yaml";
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
import { location } from "./Climate.js";

const strength = z.number().int().min(0).max(150);
const defaultBackground = 20;
export const catalogId = z.string().trim().min(1).max(256).regex(/^[^\x00-\x1f\x7f]+$/);
const browserPreferences = z.object({
  mode: z.enum(["quiet", "natural", "lively", "super"]).optional(),
  alerts: z.boolean().optional(),
  seasons: z.boolean().optional(),
}).strict();
const fields = browserPreferences.extend({
  creations: z.boolean().optional(),
  creation: z.object({ agent: catalogId, model: catalogId.optional() }).strict().nullable().optional(),
  awareness: z.boolean(),
  hidePet: z.boolean().optional(),
  hidePieces: z.boolean().optional(),
  showRoutes: z.boolean().optional(),
  showDecorations: z.boolean().optional(),
  weatherStrength: strength,
  backgroundStrength: strength,
}).strip();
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
const fileSettings = settings.extend({ awareness: z.boolean().default(true), location: location.nullable().optional() }).strict();
type FileSettings = z.infer<typeof fileSettings>;

function weatherCacheKey(city: FileSettings["location"]) {
  return city ? createHash("sha256").update(JSON.stringify(city)).digest("hex") : undefined;
}

function readPreferences(file: string) {
  const source = fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
  const document: Document = parseDocument(source);
  if (document.errors.length) throw new Error("无法解析 kaka.yaml，请检查设置。");
  const data = document.toJS();
  if (data == null) document.contents = document.createNode({});
  const prefs = fileSettings.parse(data ?? {});
  return { source, document, prefs };
}

function writePreferences(file: string, current: ReturnType<typeof readPreferences>, patch: Partial<FileSettings>) {
  const { document, source } = current;
  for (const [key, value] of Object.entries(patch)) {
    if (value !== undefined) document.set(key, value);
  }
  fileSettings.parse(document.toJS());
  const temporary = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, document.toString(), { flag: "wx", mode: 0o600, flush: true });
    if ((fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "") !== source) throw new Error("kaka.yaml 已变化，请重试。");
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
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
  private weatherKey?: string;
  private importedBrowserPrefs = false;
  private activityCount = 0;
  private readonly drawings = new Map<string, Blueprint>();
  constructor(directory: string, now: number, private readonly clock: () => number = () => now,
    private readonly preferencesFile = path.join(directory, "kaka.yaml")) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = (this.db = new Database(path.join(directory, "pet.sqlite")));
    try {
      const version = db.pragma("user_version", { simple: true });
      if (typeof version !== "number" || version < 0 || version > 6) throw new Error("不支持的宠物存档版本");
      if (version === 0)
        db.exec("CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
      this.saved = (db.prepare("SELECT data FROM profile WHERE id=1").pluck().get() as string) || "";
      if (this.saved) {
        // Retire the old controller without touching historical tables or ordinary Workspace tasks.
        const { life, prefs, browserZone, running, weatherKey, importedBrowserPrefs } = JSON.parse(this.saved);
        this.importedBrowserPrefs = importedBrowserPrefs === true;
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
        if (version < 6 && prefs) this.importPreferences(prefs, life.climate?.location);
        this.profile = { life, prefs: this.loadPreferences(life, now, weatherKey), browserZone,
          running: returning ? timer(life, life.at) : running ?? timer(life, now) };
      } else {
        const life = createLife(now, Math.floor(Math.random() * 2 ** 32));
        this.profile = {
          life, running: timer(life, now),
          prefs: this.loadPreferences(life, now),
        };
      }
      if (!this.profile.prefs.awareness) this.clearAwareness();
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
        if (version < 6) db.pragma("user_version = 6");
        this.save([], []);
      })();
    } catch (error) {
      db.close();
      throw error;
    }
  }
  private importPreferences(legacy: unknown, city?: FileSettings["location"]) {
    const saved = settings.parse(legacy);
    // Earlier profiles persisted defaults before the first settings change.
    if (saved.revision === 0) {
      saved.showDecorations = false;
      if (saved.backgroundStrength === 40 && saved.previousBackgroundStrength === 40) {
        saved.backgroundStrength = saved.previousBackgroundStrength = defaultBackground;
      }
    }
    const current = readPreferences(this.preferencesFile);
    const patch = Object.fromEntries(Object.entries({ ...saved, location: city })
      .filter(([key, value]) => value !== undefined && !current.document.has(key)));
    if (Object.keys(patch).length) writePreferences(this.preferencesFile, current, patch);
  }
  private loadPreferences(life: Life, now: number, cachedKey?: string) {
    const { location: city, ...prefs } = readPreferences(this.preferencesFile).prefs;
    this.weatherKey = weatherCacheKey(city);
    const sameCity = this.weatherKey === (cachedKey ?? weatherCacheKey(life.climate?.location));
    if (city && life.climate && sameCity) life.climate.location = city;
    else life.climate = city ? { location: city, next: now } : undefined;
    return prefs;
  }
  private clearAwareness() {
    const { life } = this.profile;
    life.world.lastSeen = 0;
    life.world.days = 0;
    life.world.reunions = 0;
    delete life.world.lastDay;
    life.week = [];
    Object.assign(life.daily, { minutes: 0, chats: 0, late: false, lastMinute: -1 });
  }
  saveLocation(city: FileSettings["location"]) {
    writePreferences(this.preferencesFile, readPreferences(this.preferencesFile), { location: city });
    this.weatherKey = weatherCacheKey(city);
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
  updateSettings(patch: z.infer<typeof settingsPatch>, initialize = false) {
    if (initialize && this.importedBrowserPrefs) return;
    const file = readPreferences(this.preferencesFile);
    const { location: _, ...current } = file.prefs;
    if (initialize) {
      const legacy = browserPreferences.parse(patch);
      patch = Object.fromEntries(Object.entries(legacy).filter(([key]) => !file.document.has(key)));
    }
    const next = { ...current, ...patch, revision: Math.max(current.revision, this.profile.prefs.revision) + 1 };
    if (next.weatherStrength) next.previousWeatherStrength = next.weatherStrength;
    if (next.backgroundStrength) next.previousBackgroundStrength = next.backgroundStrength;
    writePreferences(this.preferencesFile, file, { ...patch, revision: next.revision,
      previousWeatherStrength: next.previousWeatherStrength, previousBackgroundStrength: next.previousBackgroundStrength });
    if (initialize) this.importedBrowserPrefs = true;
    this.profile.prefs = next;
    if (!next.awareness) this.clearAwareness();
    if (patch.showDecorations !== undefined) displayDecorations(this.profile.life, patch.showDecorations, this.clock());
    this.save();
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
    const { life, browserZone } = this.profile;
    const climate = life.climate && { ...life.climate, location: undefined };
    const data = JSON.stringify({ life: { ...life, climate }, weatherKey: this.weatherKey,
      importedBrowserPrefs: this.importedBrowserPrefs, browserZone, running: clock });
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
