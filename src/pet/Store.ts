import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { z } from "zod";
import { createYard } from "./Backyard.js";
import { newWorld } from "./World.js";
import { createLife, type Life } from "./Life.js";
import { blueprint, decode, type Blueprint } from "./Blueprint.js";

const strength = z.number().int().min(0).max(150);
const fields = z.object({
  creations: z.boolean().optional(),
  awareness: z.boolean(),
  weatherStrength: strength,
  backgroundStrength: strength,
});
export const settingsPatch = fields.partial().strict().refine((patch) =>
  Object.values(patch).some((value) => value !== undefined),
);
const settings = fields.extend({
  weatherStrength: strength.default(40),
  backgroundStrength: strength.default(40),
  previousWeatherStrength: strength.positive().default(40),
  previousBackgroundStrength: strength.positive().default(40),
  revision: z.number().int().nonnegative().default(0),
});
export type Settings = z.infer<typeof settings>;
interface Profile {
  browserZone?: string;
  life: Life;
  prefs: Settings;
}
export class PetStore {
  private readonly db: Database.Database;
  readonly profile: Profile;
  private saved = "";
  private readonly drawings = new Map<string, Omit<Blueprint, "source">>();
  constructor(directory: string, now: number) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const db = (this.db = new Database(path.join(directory, "pet.sqlite")));
    try {
      const version = db.pragma("user_version", { simple: true });
      if (version !== 0 && version !== 1 && version !== 2) throw new Error("不支持的宠物存档版本");
      if (version === 0)
        db.exec("CREATE TABLE IF NOT EXISTS profile (id INTEGER PRIMARY KEY, data TEXT NOT NULL)");
      this.saved = (db.prepare("SELECT data FROM profile WHERE id=1").pluck().get() as string) || "";
      if (this.saved) {
        // Retire the old controller without touching historical tables or ordinary Workspace tasks.
        const { life, prefs, browserZone } = JSON.parse(this.saved);
        life.yard ??= createYard(now);
        life.world ??= newWorld();
        delete life.world.plan;
        delete life.world.thought;
        this.profile = { life, prefs: settings.parse(prefs), browserZone };
      } else {
        this.profile = {
          life: createLife(now, Math.floor(Math.random() * 2 ** 32)),
          prefs: settings.parse({ awareness: true }),
        };
      }
      db.transaction(() => {
        db.exec("CREATE TABLE IF NOT EXISTS artwork (id TEXT PRIMARY KEY, data TEXT NOT NULL)");
        this.save();
        if (version !== 2) db.pragma("user_version = 2");
      })();
    } catch (error) {
      db.close();
      throw error;
    }
  }
  artwork(id: string) {
    const cached = this.drawings.get(id);
    if (cached) return cached;
    const raw = this.db.prepare("SELECT data FROM artwork WHERE id=?").pluck().get(id);
    if (typeof raw !== "string") return;
    const saved = JSON.parse(raw);
    const design = saved.version === 2 ? decode(saved.source, saved.type) : blueprint.safeParse(saved).data;
    if (!design) return;
    const publicArt = design.version === 2
      ? { type: design.type, version: design.version, name: design.name, use: design.use, program: design.program }
      : design;
    if (this.drawings.size >= 64) this.drawings.delete(this.drawings.keys().next().value!);
    this.drawings.set(id,publicArt);
    return publicArt;
  }
  // The immutable drawings never participate in the profile's regular heartbeat writes.
  publish(id: string, design: Blueprint) {
    const before = this.saved;
    try {
      this.db.transaction(() => {
        const data = design.version === 2 ? { version: 2, type: design.type, source: design.source } : design;
        this.db.prepare("INSERT INTO artwork VALUES (?,?)").run(id, JSON.stringify(data));
        this.save();
      })();
    } catch (error) {
      this.saved = before;
      throw error;
    }
  }
  updateSettings(patch: z.infer<typeof settingsPatch>) {
    const current = this.profile.prefs;
    const next = { ...current, ...patch, revision: current.revision + 1 };
    if (next.weatherStrength) next.previousWeatherStrength = next.weatherStrength;
    if (next.backgroundStrength) next.previousBackgroundStrength = next.backgroundStrength;
    this.profile.prefs = next;
    try {
      this.save();
    } catch (error) {
      this.profile.prefs = current;
      throw error;
    }
  }
  save() {
    const data = JSON.stringify(this.profile);
    if (this.saved === data) return;
    this.db.prepare("INSERT OR REPLACE INTO profile VALUES (1,?)").run(data);
    this.saved = data;
  }
  close() {
    this.db.close();
  }
}
