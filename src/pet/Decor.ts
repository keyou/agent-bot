import { createHash } from "node:crypto";
import { z } from "zod";
import type { Life } from "./Life.js";
import type { Keepsite } from "./Scene.js";
import type { Family } from "./Blueprint.js";
import { day as localDay } from "./LocalTime.js";

const day = 86_400_000;
// Scroll offsets and opaque hashes never include the file path, message or DOM selector.
const offset = z.number().int().min(0).max(100_000_000);
const hash = z.number().int().min(0).max(2147483647);
const rail = z.enum(["top", "tasks", "chat", "composer", "files", "terminal"]);
const fraction = z.number().int().min(0).max(1_000_000);
export const mount = z.union([
  z.tuple([rail, offset.max(1000)]),
  // Manual placements keep both coordinates relative to the containing surface.
  z.tuple([z.enum([...rail.options, "tabs", "taskPane", "chatPane", "filePane"]), fraction, fraction]),
  z.tuple([
    z.enum(["messages", "code", "navigation", "projects", "recent"]),
    offset,
    offset,
    hash,
    hash,
    offset,
  ]),
]);
export type Mount = z.infer<typeof mount>;

const hour = day / 24;
const incubation = 4 * hour;
const growingUp = 8 * hour;
const lifetime = { animal: 2 * day, plant: day, object: day };
const plants = new Set(["grass", "flowers", "plant", "bloom", "bed", "fir", "pine", "bouquet"]);
export const timber = (kind: string) => kind === "pine" || kind === "fir";
export const nature = z.object({
  op: z.literal("nature"),
  durationMs: z.number().int().min(0).max(240000).optional(),
  kind: z.enum(["flowers", "plant", "fir", "deer"]),
  target: mount.optional(),
});
export const collection = z.object({ op: z.literal("collection") });
interface Piece {
  design?: import("./Blueprint.js").Design;
  kind: string;
  made: number;
  createdDay?: string;
  recipe?: boolean;
  yard?: boolean;
  city: string;
  start?: number;
  storedStart?: number;
  mount?: Mount;
  placements?: Record<string, Mount>;
  moved?: boolean;
  point?: [number, number];
  offset?: number;
  checked?: number;
  pickedAt?: number;
  cuts?: number;
  fedAt?: number;
  irrigated?: number;
  fullUntil?: number;
  lastFood?: string;
  crop?: string;
  title?: string;
}
export interface Cabinet {
  revision: number;
  pieces: Record<string, Piece>;
  lastSown?: number;
  lastCare?: number;
  lastGather?: number;
  lastBuild?: number;
  batches?: Partial<Record<import("./Industry.js").Product, number>>;
  lastBatch?: number;
  servicedUntil?: number;
}
export const arrange = z.object({
  op: z.literal("arrange"),
  id: z.string().min(1).max(96),
  target: mount.nullable(),
  point: z.tuple([fraction, fraction]).optional(),
  restart: z.boolean().optional(),
  version: z.number().int().nonnegative(),
});
export function siteId(site: Keepsite) {
  return [site.item, site.at, site.anchor ?? site.slot].join("-");
}

// The workbench, harvested beds, snow and gift history can all be pruned independently.
export function pieceKey(city: string, source: string) {
  return createHash("sha256")
    .update(JSON.stringify([city, source]))
    .digest("hex")
    .slice(0, 24);
}
function shared(m: Mount) {
  return m.length === 2 || ["top","chat","tasks","files","composer","terminal","projects","recent","taskPane"].includes(m[0]);
}
function cabinet(s: Life): Cabinet {
  return (s.world.cabinet ??= { revision: 0, pieces: {} });
}
export function preserve(s: Life) {
  const { pieces } = cabinet(s);
  let changed = false;
  function add(city: string, source: string, kind: string, made: number, extra: Partial<Piece> = {}) {
    const id = pieceKey(city, source);
    if (pieces[id]) return pieces[id];
    pieces[id] = { kind, made, createdDay: localDay(made, s.zone), start: made, city, ...extra };
    changed = true;
    return pieces[id];
  }
  for (const p of s.world.places) {
    for (const w of p.works ?? []) add(p.id, w.kind + "-" + w.at, w.kind, w.at);
    if (p.tree) add(p.id, "tree-" + p.tree.planted, "plant", p.tree.planted);
    for (const site of p.sites ?? []) add(p.id, siteId(site), site.item, site.at, { mount: site.mount });
  }
  const figure = s.winter?.figure;
  if (figure?.city) add(figure.city, "snow-" + figure.built, "snowman", figure.built);
  const home = s.world.home;
  if (home)
    s.yard.beds.forEach(({ plant }, i) => {
      if (plant) {
        const source = "bed-" + i + "-" + plant.planted;
        add("", source, "bed", plant.planted, { city: home, crop: plant.crop }).yard = true;
      }
    });
  for (const gift of s.world.gifts ?? []) {
    add("", "gift-" + gift.at, gift.gift, gift.at, { title: gift.title, start: undefined });
  }
  return changed;
}

function species(kind: string) {
  return plants.has(kind) ? "plant" : kind === "deer" || kind === "rabbit" ? "animal" : "object";
}
const family = (p: Piece) => p.design?.type ?? species(p.kind);

// The cabinet includes stored pieces across all tasks. Count successful creations,
// including eggs laid yesterday that will hatch today, on the server calendar.
export function canProduce(s: Life, type: Family, at: number) {
  if (type === "plant") return true;
  const midnight = new Date(at).setHours(0, 0, 0, 0);
  // City, wish and weather updates can finish in the same offline tick,
  // before preserve() has copied them into the shared collection.
  if (type === "object" && (
    (s.winter?.figure?.built ?? -Infinity) >= midnight ||
    s.world.gifts?.some(g => g.at >= midnight && species(g.gift) === "object") ||
    s.world.places.some(p =>
      p.works?.some(w => w.at >= midnight && species(w.kind) === "object") ||
      p.sites?.some(site => site.at >= midnight && species(site.item) === "object"))
  )) return false;
  const hatchDay = new Date(at + incubation).setHours(0, 0, 0, 0);
  let eggs = 0, hatches = 0;
  for (const p of Object.values(s.world.cabinet?.pieces ?? {})) {
    if (p.recipe || p.made < midnight - incubation || family(p) !== type) continue;
    if (type === "object") {
      if (p.made >= midnight) return false;
    } else {
      if (p.made >= midnight && ++eggs >= 2) return false;
      if (p.made + incubation >= hatchDay && ++hatches >= 2) return false;
    }
  }
  return true;
}
function duration(id: string, kind: string) {
  if (kind === "plant" || timber(kind)) return 2 * hour;
  return (60 + (parseInt(id.slice(0, 2), 16) % 31)) * 60000;
}
// Integrate only elapsed time. A weather change never reinterprets the whole morning.
export function grow(s: Life, at: number, night: boolean, cold: boolean, hot: boolean) {
  const cabinet = s.world.cabinet;
  if (!cabinet) return;
  const pump = Object.values(cabinet.pieces).find(p =>
    p.kind === "pump" && p.start !== undefined && p.start <= at && at - p.start < day);
  for (const [id, p] of Object.entries(cabinet.pieces)) {
    if (p.start === undefined || !(plants.has(p.kind) || p.design?.type === "plant") || p.start >= at || at - p.start >= day) continue;
    const season = p.pickedAt ?? p.start;
    const last = p.checked ?? season;
    if (last >= at || last - season + (p.offset ?? 0) >= duration(id, p.kind)) continue;
    const factor = cold
      ? -0.25
      : hot
        ? -0.12
        : s.sky === "rain"
          ? 0.16
          : night
            ? -0.08
            : s.sky === "sun"
              ? 0.08
              : 0;
    p.offset = (p.offset ?? 0) + (at - last) * factor;
    if (pump && !cold && !night) p.offset += (at - Math.max(last, pump.start!)) * 0.15;
    p.checked = at;
    if (at - season + p.offset >= duration(id, p.kind) && p.kind !== "bouquet" && p.pickedAt === undefined) {
      const visitor = pieceKey("", "rabbit-" + at);
      if (canProduce(s, "animal", at) &&
          !Object.values(cabinet.pieces).some((v) => v.kind === "rabbit" && at - v.made < lifetime.animal)) {
        cabinet.pieces[visitor] = { kind: "rabbit", made: at, createdDay: localDay(at, s.zone), city: p.city, start: at };
      }
    }
  }
}

function age(id: string, p: Piece, now: number) {
  const type = family(p);
  const span = lifetime[type];
  const elapsed = p.start === undefined ? span : Math.max(0, now - p.start);
  const incubating = type === "animal" && elapsed < incubation;
  const growth = p.pickedAt === undefined ? elapsed : now - p.pickedAt;
  const progress =
    type === "object" ? 1 : type === "animal"
      ? Math.min(1, Math.max(0, elapsed - incubation) / growingUp)
      : Math.min(1, Math.max(0, growth + (p.offset ?? 0)) / duration(id, p.kind));
  const aging = type === "object" ? span * 2 / 3 : span / 3;
  const wear = Math.max(0, Math.min(1, (elapsed - (span - aging)) / aging));
  const ready = type === "plant" && p.kind !== "bouquet" && progress === 1 && wear < 0.12;
  const full = type === "animal" && now < (p.fullUntil ?? 0);
  return { type, progress, wear, ready, full, remaining: Math.max(0, span - elapsed),
    ...(incubating ? { incubating: true, hatchIn: incubation - elapsed } : {}) };
}

// Facilities apply once per kind, across the shared workspace. A stored or
// expired piece must not grant a bonus between collection refreshes.
export function equipped(s: Life, kind: string, at: number) {
  return Object.values(s.world.cabinet?.pieces ?? {}).some(p =>
    p.kind === kind && p.start !== undefined && p.start <= at && at - p.start < lifetime[family(p)]);
}
export function standingTree(s: Life, id: string | undefined, now: number) {
  if (!id) return;
  const p = s.world.cabinet?.pieces[id];
  if (p && timber(p.kind) && p.start !== undefined && age(id, p, now).ready) return p;
}

export function picked(p: Piece, at: number) {
  p.pickedAt = p.checked = at;
  p.offset = 0;
  delete p.cuts;
}

export function exhibits(s: Life, city: string, now: number, scope: "active" | "local" | "all" = "local") {
  const { pieces } = cabinet(s);
  const siteMap = new Map(
    s.world.places
      .find((p) => p.id === city)
      ?.sites?.map((site, index) => [pieceKey(city, siteId(site)), { index, sourceId: siteId(site) }]),
  );
  const result = [];
  const page = pieceKey(city, "layout");
  for (const [id, p] of Object.entries(pieces)) {
    if (scope === "active" && (p.start === undefined || p.start + lifetime[family(p)] <= now)) continue;
    const state = age(id, p, now);
    const placement = p.placements?.[page];
    const nearby = !placement && p.city !== city && !!p.mount && !shared(p.mount);
    result.push({
      id,
      kind: p.kind,
      design: p.design,
      at: p.start ?? p.made,
      createdDay: p.createdDay ?? localDay(p.made, s.zone),
      crop: p.crop,
      regrowing: p.pickedAt !== undefined && state.progress < 1,
      title: p.title,
      ...siteMap.get(id),
      ...state,
      mount: placement ?? p.mount,
      moved: !!placement || !!p.moved,
      nearby,
      point: p.point,
    });
  }
  return result;
}

export function naturalize(s: Life, city: string, cmd: z.infer<typeof nature>, now: number) {
  const c = cabinet(s);
  const id = pieceKey("", "season-" + cmd.kind + "-" + now);
  const type = species(cmd.kind);
  if (!canProduce(s, type, now) ||
      Object.values(c.pieces).some((p) => p.kind === cmd.kind && now - p.made < lifetime[type])) return;
  c.pieces[id] = { kind: cmd.kind, city, made: now, createdDay: localDay(now, s.zone), start: now, mount: cmd.target };
  c.revision++;
}
export function arrangeItem(s: Life, city: string, cmd: z.infer<typeof arrange>, now: number) {
  const c = cabinet(s);
  const piece = c.pieces[cmd.id];
  if (c.revision !== cmd.version || !Object.hasOwn(c.pieces, cmd.id)) return false;
  const expired = now - (piece.start ?? piece.storedStart ?? piece.made) >= lifetime[family(piece)];
  if (cmd.target && expired && family(piece) === "animal" && !canProduce(s, "animal", now))
    return "hatch-limit" as const;
  if (!cmd.target) {
    piece.storedStart ??= piece.start;
    delete piece.start;
  } else {
    piece.start ??= piece.storedStart ?? piece.made;
    delete piece.storedStart;
  }
  if (cmd.target && expired) {
    piece.createdDay ??= localDay(piece.made, s.zone);
    piece.start = now;
    if (family(piece) !== "object") piece.made = now;
    delete piece.placements;
    delete piece.mount;
    delete piece.moved;
    delete piece.offset;
    delete piece.checked;
    delete piece.pickedAt;
    delete piece.cuts;
    delete piece.fedAt;
    delete piece.irrigated;
    delete piece.fullUntil;
    delete piece.lastFood;
    const site = s.world.places
      .find((p) => p.id === piece.city)
      ?.sites?.find((p) => pieceKey(piece.city, siteId(p)) === cmd.id);
    if (site?.item === "bloom") {
      delete site.watered;
      site.growth = { light: 0, water: 3, checked: now };
    }
  }
  if (cmd.target) {
    if (shared(cmd.target)) {
      delete piece.placements;
    } else {
      if (piece.mount && !shared(piece.mount))
        (piece.placements ??= {})[pieceKey(piece.city, "layout")] = piece.mount;
      if (piece.placements) delete piece.placements[pieceKey(city,"layout")];
    }
    piece.city = city;
    piece.point = cmd.point;
    piece.mount = cmd.target;
    piece.moved = true;
  }
  c.revision++;
  return true;
}
