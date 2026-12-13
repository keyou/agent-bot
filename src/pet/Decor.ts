import { createHash } from "node:crypto";
import { z } from "zod";
import type { Life } from "./Life.js";
import type { Keepsite } from "./Scene.js";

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
const plants = new Set(["grass", "flowers", "plant", "bloom", "bed", "fir", "bouquet"]);
export const nature = z.object({
  op: z.literal("nature"),
  kind: z.enum(["flowers", "plant", "fir", "deer"]),
  target: mount.optional(),
});
export const collection = z.object({ op: z.literal("collection") });
interface Piece {
  design?: import("./Blueprint.js").Design;
  kind: string;
  made: number;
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
  fedAt?: number;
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
    pieces[id] = { kind, made, start: made, city, ...extra };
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
function duration(id: string, kind: string) {
  if (kind === "plant" || kind === "fir") return 2 * hour;
  return (60 + (parseInt(id.slice(0, 2), 16) % 31)) * 60000;
}
// Integrate only elapsed time. A weather change never reinterprets the whole morning.
export function grow(s: Life, at: number, night: boolean, cold: boolean, hot: boolean) {
  const cabinet = s.world.cabinet;
  if (!cabinet) return;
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
    p.checked = at;
    if (at - season + p.offset >= duration(id, p.kind) && p.kind !== "bouquet" && p.pickedAt === undefined) {
      const visitor = pieceKey("", "rabbit");
      const old = cabinet.pieces[visitor];
      if ((!old || at >= old.made + day) && !Object.values(cabinet.pieces).some((v) => v.kind === "rabbit" && at - v.made < day))
        cabinet.pieces[visitor] = { kind: "rabbit", made: at, city: p.city, start: at };
    }
  }
}

function age(id: string, p: Piece, now: number) {
  const elapsed = p.start === undefined ? day : Math.max(0, now - p.start);
  const type = p.design?.type ?? species(p.kind);
  const growth = p.pickedAt === undefined ? elapsed : now - p.pickedAt;
  const progress =
    type === "object" ? 1 : Math.min(1, Math.max(0, growth + (p.offset ?? 0)) / duration(id, p.kind));
  const wear = Math.max(
    0,
    Math.min(1, (elapsed / hour - (type === "object" ? 8 : 16)) / (type === "object" ? 16 : 8)),
  );
  const ready = (p.design?.type === "plant" || ["grass", "bed", "plant", "flowers", "bloom", "fir"].includes(p.kind)) && progress === 1 && wear < 0.12;
  const full = type === "animal" && now < (p.fullUntil ?? 0);
  return { type, progress, wear, ready, full, remaining: Math.max(0, day - elapsed) };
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
    if (scope === "active" && (p.start === undefined || p.start + day <= now)) continue;
    const state = age(id, p, now);
    const placement = p.placements?.[page];
    const nearby = !placement && p.city !== city && !!p.mount && !shared(p.mount);
    result.push({
      id,
      kind: p.kind,
      design: p.design,
      at: p.start ?? p.made,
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
  const id = pieceKey("", "season-" + cmd.kind);
  if (Object.values(c.pieces).some((p) => p.kind === cmd.kind && now - p.made < day)) return;
  c.pieces[id] = { kind: cmd.kind, city, made: now, start: now, mount: cmd.target };
  c.revision++;
}
export function arrangeItem(s: Life, city: string, cmd: z.infer<typeof arrange>, now: number) {
  const c = cabinet(s);
  const piece = c.pieces[cmd.id];
  if (c.revision !== cmd.version || !Object.hasOwn(c.pieces, cmd.id)) return false;
  if (!cmd.target) {
    piece.storedStart ??= piece.start;
    delete piece.start;
  } else {
    piece.start ??= piece.storedStart ?? piece.made;
    delete piece.storedStart;
  }
  if (cmd.target && !age(cmd.id, piece, now).remaining) {
    piece.start = piece.made = now;
    delete piece.placements;
    delete piece.mount;
    delete piece.moved;
    delete piece.offset;
    delete piece.checked;
    delete piece.pickedAt;
    delete piece.fedAt;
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
