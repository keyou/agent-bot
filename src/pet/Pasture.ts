import { z } from "zod";
import { canProduce, equipped, exhibits, mount, picked, pieceKey, standingTree, timber, type Cabinet } from "./Decor.js";
import type { Life } from "./Life.js";
import { day as localDay } from "./LocalTime.js";
import { christmasDay } from "./Christmas.js";
import type { Scene } from "./Scene.js";
import { backpack, deposit, gather, load, materials, rested, spend, stock, unload, withdraw, type Material, type Work } from "./Supplies.js";
import { conditions } from "./Weather.js";
import { facilities as blueprints, finishShift, nextFacility, onDuty, shift, shortfall, type Facility as Design, type Shift } from "./Industry.js";

const minute = 60_000;
const day = 1440 * minute;
const crops = ["grass", "bed", "plant", "pine", "flowers"] as const;
const names = { grass: "青草", plant: "果树", pine: "松树", bed: "萝卜", flowers: "野花" };
const produce: Record<string, Material> = {
  grass: "grass",
  bed: "bed",
  plant: "plant",
  flowers: "herb",
  bloom: "herb",
  fir: "wood",
  pine: "wood",
};
function yieldOf(p: ReturnType<typeof exhibits>[number]): Material {
  const use = p.design?.use;
  if (p.type === "plant" && use && use !== "harvest" && use !== "shelter") return use;
  return produce[p.kind];
}
type Crop = (typeof crops)[number];

// Only the resident window can tell which animals are awake and in view.
export const pasture = z.object({
  revision: z.number().int().nonnegative(),
  visible: z.array(z.string().regex(/^[0-9a-f]{24}$/)).max(64),
  gap: mount.optional(),
  // Older clients sent just one gap. A null field explicitly means no plot fits.
  field: mount.nullable().optional(),
  indoors: z.boolean().optional(),
  home: z.boolean().optional(),
  shifts: z.boolean().optional(),
});
type View = z.infer<typeof pasture>;
type Gap = NonNullable<View["gap"]>;
type Job =
  | Shift
  | { op: "unload"; kind: "pack"; items: ReturnType<typeof backpack>["items"] }
  | { op: "water"; kind: string; plant: string }
  | { op: "sow"; kind: Crop; gap: Gap }
  | { op: "build"; kind: Design; gap: Gap }
  | { op: "forage"; kind: Material; trail: number }
  | { op: "harvest"; kind: Material; plant: string; crop?: string }
  | { op: "feed"; kind: Material; crop?: string; plant?: string; animal: string };
export type Chore = Job & { city: string; revision: number; label: string };

function outside(s: Life, at: number) {
  const w = conditions(s, at);
  return !w.night && !w.shelter;
}

export function readyFor(s: Life, action: Work, at: number) {
  const c = s.world.cabinet;
  if (!rested(s, action) || (c?.lastCare !== undefined && at - c.lastCare < 8 * minute)) return false;
  if (action !== "feed" && !outside(s, at)) return false;
  if (action === "sow")
    return (
      (c?.lastSown === undefined || at - c.lastSown >= 35 * minute) &&
      stock(s, at).some((p) => p.kind === "seed")
    );
  if (action === "harvest" || action === "forage")
    return c?.lastGather === undefined || at - c.lastGather >= 20 * minute;
  if (action === "build") return canProduce(s, "object", at) &&
    (c?.lastBuild === undefined || at - c.lastBuild >= 60 * minute);
  return true;
}

export function paid(s: Life, action: Work, at: number) {
  const c: Cabinet = (s.world.cabinet ??= { revision: 0, pieces: {} });
  if (action === "sow") {
    withdraw(s, at, "seed");
    c.lastSown = at;
  }
  if (action === "forage" || action === "harvest") c.lastGather = at;
  if (action === "build") c.lastBuild = at;
  c.lastCare = at;
  spend(s, action);
}

// Legacy city outings and seasonal events use the same budget as visible field work.
export function projectReady(s: Life, project: string, at: number, commit = false) {
  if (project === "magic") return canProduce(s, "object", at);
  const tree = project === "plant" && s.world.places.find((p) => p.id === s.world.here)?.tree;
  const work = tree ? "water" : project === "build" ? "build" : "sow";
  if (!readyFor(s, work, at)) return false;
  if (work === "build") {
    const bin = stock(s, at);
    if (!bin.some((p) => p.kind === "wood" && p.count >= 2) || !bin.some((p) => p.kind === "stone"))
      return false;
    if (commit && !withdraw(s, at, ...blueprints.build.needs)) return false;
  }
  if (commit) paid(s, work, at);
  return true;
}

function occupied(s: Life) {
  return ["work", "nap", "camp", "cook", "meal", "christmas", "tend", "garden", "make", "craft", "draw"].includes(s.action);
}
export function canTend(s: Life, city: string, at: number, job?: Chore) {
  if (occupied(s)) return false;
  if (job?.op === "unload") return s.world.here === city && load(s) > 0;
  if (job?.op === "shift") return s.world.here === city && onDuty(s, at) &&
    (job.kind === "wood" ? outside(s, at) && !!standingTree(s, job.plant, at) :
      job.trail === undefined || outside(s, at));
  if (
    s.world.here !== city ||
    (s.paused && s.action !== "shelter") ||
    !["home", "duty", "visit", "icons", "digits", "play", "shelter"].includes(s.action) ||
    conditions(s, at).night
  )
    return false;
  if (!job) return readyFor(s, "feed", at);
  return (
    readyFor(s, job.op, at) &&
    (job.op !== "feed" || !job.plant || (readyFor(s, "harvest", at) && (s.stamina ?? 90) >= 22))
  );
}

// Timber must come from a living piece, never from a branch icon or a text ledge.
function trailFor(map: Scene, kind: Material, lastStrike?: number, searching = true) {
  if (kind === "wood") return;
  const habitat = kind === "stone" ? ["preview", "tabs"] : ["chat", "tasks"];
  const score = (o: Scene["objects"][number]) =>
    (kind === "stone" && o[0] === lastStrike ? (searching ? -10 : 10) : 0) +
    (habitat.includes(o[1]) ? 3 : 0) +
    (o[2] === "digit" && kind === "seed" ? 1 : 0) -
    Math.hypot(o[4] - map.feet[0], o[5] - map.feet[1]) / 1500;
  return map.objects
    .filter(
      (o) =>
        o[1] !== "header" &&
        (kind === "stone"
          ? o[2] === "text" || o[2] === "icon" || (!searching && o[2] === "edge")
          : ["digit", "text", "icon", "edge"].includes(o[2])) &&
        o[5] > 65 &&
        o[5] < 960 &&
        !map.shelves?.some(([id]) => id === o[0]),
    )
    .sort((a, b) => score(b) - score(a))[0];
}

function canPlace(c: Cabinet, kind: string, at: number) {
  return !Object.values(c.pieces).some((p) => p.kind === kind && !p.yard && at - (p.start ?? p.storedStart ?? p.made) < day);
}

export function chore(s: Life, city: string, at: number, view: View, map?: Scene, artisticNeed?: Material, lastStrike?: number): Chore | undefined {
  const c = s.world.cabinet;
  if (occupied(s) || !c || view.revision !== c.revision || city !== s.world.here) return;
  if (view.shifts && view.home) s.world.pack ??= [];
  if (load(s)) {
    if (!view.home || !view.shifts) return;
    const { items, used, capacity } = backpack(s);
    return { city, revision: c.revision, op: "unload", kind: "pack", items,
      label: (used === capacity ? "背包满了，" : "") + "回家卸货 " + used + "/" + capacity };
  }
  if (s.world.pack && (s.action === "digits" || s.action === "icons") && s.until - at > 4 * minute) return;
  const job = errand(s, city, at, view, map, artisticNeed);
  const raw = job?.op === "forage" && job.kind === "stone";
  if (!view.shifts || !view.home || !map || view.indoors || !onDuty(s, at)) return raw ? undefined : job;
  if (job && !raw && job.op !== "harvest") return job;
  const visible = exhibits(s, city, at, "active").filter(p => view.visible.includes(p.id));
  const trees = visible.filter(p => timber(p.kind) && p.ready);
  trees.sort((a, b) => (c.pieces[b.id].cuts ?? 0) - (c.pieces[a.id].cuts ?? 0) || a.at - b.at);
  const work = shift(s, at, {
    stone: (searching) => {
      const target = trailFor(map, "stone", lastStrike, searching);
      if (target && (target[2] === "text" || target[2] === "icon" || target[2] === "edge"))
        return { id: target[0], type: target[2] };
    },
    tree: trees[0]?.id,
    workshop: visible.find(p => p.kind === "factory")?.id,
  }, artisticNeed === "wood" ? "wood" : raw ? job.kind : undefined);
  if (job?.op === "harvest" && (!work || (!work.plant && work.trail === undefined) || work.step !== work.total)) return job;
  return work && { ...work, city, revision: c.revision };
}
function errand(s: Life, city: string, at: number, view: View, map?: Scene, artisticNeed?: Material): Chore | undefined {
  const c = s.world.cabinet;
  if (!c || view.revision !== c.revision || !canTend(s, city, at)) return;
  const pieces = exhibits(s, city, at, "active");
  const visible = pieces.filter((p) => view.visible.includes(p.id));
  const bin = stock(s, at);
  const have = (kind: Material) => bin.find((p) => p.kind === kind)?.count ?? 0;
  const token = { city, revision: c.revision };
  const open = !view.indoors && outside(s, at);
  const ripe = open && readyFor(s, "harvest", at)
    ? visible.filter(p => p.ready && (!view.shifts || !timber(p.kind))) : [];
  const animal = visible
    .filter((p) => p.type === "animal" && !p.incubating && !p.full && p.wear < 0.62)
    .sort((a, b) => (c.pieces[a.id].fedAt ?? a.at) - (c.pieces[b.id].fedAt ?? b.at))[0];
  if (animal) {
    const diet =
      animal.progress < 1
        ? ["grass", "bed", "plant"]
        : animal.kind === "deer"
          ? ["plant", "grass", "bed"]
          : ["bed", "grass", "plant"];
    if (view.shifts) diet.push("fodder");
    const favorite = animal.design?.use;
    if (favorite && diet.includes(favorite)) diet.unshift(...diet.splice(diet.indexOf(favorite), 1));
    const rank = (kind: string) => (c.pieces[animal.id].lastFood === kind ? diet.length : diet.indexOf(kind));
    const fresh =
      ((s.stamina ?? 90) >= 22 &&
        ripe
          .filter((p) => diet.includes(yieldOf(p)))
          .sort((a, b) => rank(yieldOf(a)) - rank(yieldOf(b)) || a.at - b.at)[0]) ||
      undefined;
    const reserve = view.home && bin.filter((p) => diet.includes(p.kind)).sort((a,b) =>
      Number(b.kind === "fodder") - Number(a.kind === "fodder") || rank(a.kind) - rank(b.kind))[0];
    const kind = fresh ? yieldOf(fresh) : reserve ? reserve.kind : undefined;
    if (kind)
      return {
        ...token,
        op: "feed",
        kind,
        animal: animal.id,
        plant: fresh?.id,
        crop: fresh?.crop ?? (kind === "bed" ? "radish" : undefined),
        label:
          (fresh ? "采收" : "从家里取") + materials[kind] + "喂" + (animal.title ?? (animal.kind === "deer" ? "小鹿" : "白兔")),
      };
  }
  if (!open) return;
  const forage = (kind: Material): Chore | undefined => {
    if (!map || !view.home || !readyFor(s, "forage", at)) return;
    const trail = trailFor(map, kind);
    if (!trail) return;
    const place = {
      chat: "消息草地",
      tasks: "任务山坡",
      preview: "代码岩壁",
      files: "文件林",
      tabs: "标签栈道",
      composer: "窗边",
      header: "屋顶",
      tools: "工具架",
    }[trail[1]];
    return { ...token, op: "forage", kind, trail: trail[0], label: "去" + place + "找" + materials[kind] };
  };
  const field = view.field === undefined ? view.gap : view.field;
  const space = (k: Crop) => k === "grass" || k === "bed" ? field : view.gap;
  const wantPine = !pieces.some(p => timber(p.kind) && !p.wear) && have("wood") < 2;
  const crop = crops.find(k => (k !== "pine" || wantPine) && space(k) && canPlace(c, k, at));
  if ((crop || !pieces.length) && !have("seed")) {
    const job = forage("seed");
    if (job) return job;
  }
  const plot = crop && space(crop);
  if (crop && plot && readyFor(s, "sow", at))
    return { ...token, op: "sow", kind: crop, gap: plot,
      label: "种下" + (crop === "grass" || crop === "bed" ? "一片" : "") + names[crop] };
  if (!view.home) return;
  if (view.shifts && readyFor(s, "water", at)) {
    const seedling = visible.find(p => p.type === "plant" && !p.ready && p.progress < 1 && !p.wear &&
      at - (c.pieces[p.id].irrigated ?? c.pieces[p.id].pickedAt ?? p.at) >= 40 * minute);
    if (seedling) return { ...token, op: "water", kind: seedling.kind, plant: seedling.id, label: "给幼苗浇水" };
  }
  if (artisticNeed && readyFor(s, "forage", at)) {
    const source = ripe.find((p) => yieldOf(p) === artisticNeed);
    if (source) return { ...token, op: "harvest", plant: source.id, kind: artisticNeed,
      label: "为创作采收" + materials[artisticNeed] };
    const hunt = forage(artisticNeed);
    if (hunt) return hunt;
  }

  // Keep the first ripe crop for a new visitor. Refill the smallest reserve first.
  // Stop harvesting once there's a cushion. Never discard surplus from feeding an animal.
  const reserve = 5;
  const spare = ripe
    .filter((p) => have(yieldOf(p)) < reserve)
    .sort((a, b) => have(yieldOf(a)) - have(yieldOf(b)) || a.at - b.at)[0];
  const design = !christmasDay(localDay(at, s.zone)) && canProduce(s, "object", at) &&
    (view.shifts ? nextFacility(s) : (["build", "mill"] as const).find(k => canPlace(c, k, at)));
  const recipe = design && blueprints[design];
  const missing = design && shortfall(s, at, design)[0];
  if (view.gap && design && recipe && canPlace(c, design, at) && !missing && readyFor(s, "build", at))
    return { ...token, op: "build", kind: design, gap: view.gap, label: "搭建" + recipe.name };
  const collect = (): Chore | undefined =>
    spare && {
      ...token,
      op: "harvest",
      kind: yieldOf(spare),
      plant: spare.id,
      crop: spare.crop,
      label: "采收" + materials[yieldOf(spare)],
    };
  if (!view.shifts && visible.some((p) => p.incubating)) return;
  if (spare && !have(yieldOf(spare))) return collect();
  if (
    missing && missing !== "board" &&
    !pieces.some((p) => p.type === "plant" && yieldOf(p) === missing && !p.ready && !p.wear)
  ) {
    const job = forage(missing);
    if (job) return job;
  }
  return collect();
}

// A trip is a single receipt. Recheck everything before committing any cost or reward.
export function finishChore(s: Life, job: Chore, at: number) {
  const c = s.world.cabinet;
  if (!c || c.revision !== job.revision || s.world.here !== job.city) return false;
  if (job.op === "shift") return finishShift(s, job, at);
  if (!canTend(s, job.city, at, job)) return false;
  if (job.op === "unload") {
    if (!unload(s, at)) return false;
    c.revision++;
    return true;
  } else if (job.op === "water") {
    const item = exhibits(s, job.city, at, "active").find(p => p.id === job.plant);
    if (!item || item.type !== "plant" || item.progress >= 1 || item.wear) return false;
    const plant = c.pieces[item.id];
    plant.irrigated = at;
    const boost = (equipped(s, "bridge", at) ? 4 : 0) + (equipped(s, "snowman", at) ? 2 : 0);
    plant.offset = (plant.offset ?? 0) + (8 + boost) * minute;
  } else if (job.op === "sow" || job.op === "build") {
    if (!canPlace(c, job.kind, at)) return false;
    if (job.op === "build" && !withdraw(s, at, ...blueprints[job.kind].needs)) return false;
    c.pieces[pieceKey("", "pasture-" + job.kind + "-" + at)] = {
      city: job.city,
      kind: job.kind,
      made: at,
      createdDay: localDay(at, s.zone),
      start: at,
      mount: job.gap,
      crop: job.kind === "bed" ? "radish" : undefined,
    };
  } else if (job.op === "forage") {
    if (job.kind === "wood" || job.kind === "stone") return false;
    if (!gather(s, job.kind, job.kind === "seed" ? 3 : 2, at)) return false;
  } else {
    const live = exhibits(s, job.city, at, "active");
    const animal =
      job.op === "feed" ? live.find((p) => p.id === job.animal && p.type === "animal") : undefined;
    if (job.op === "feed" && (!animal || animal.incubating || animal.full || animal.wear >= 0.62)) return false;
    if (job.plant) {
      if (!live.some((p) => p.id === job.plant && p.ready && yieldOf(p) === job.kind)) return false;
      const harvest = live.some(p => p.kind === "farm" || p.kind === "mill" || p.kind === "bouquet" || p.design?.use === "harvest");
      const yieldSize = 2 + Number(harvest) + Number(equipped(s, "cart", at) || equipped(s, "sleigh", at));
      if (!gather(s, job.kind, yieldSize - Number(!!animal), at)) return false;
      picked(c.pieces[job.plant], at);
      if ((job.kind === "plant" || job.kind === "bed") && equipped(s, "letter", at)) deposit(s, "seed", 1, at);
      if (animal) paid(s, "harvest", at);
    } else if (!withdraw(s, at, job.kind)) return false;
    if (animal) {
      const eater = c.pieces[animal.id];
      eater.fedAt = at;
      const shelter = live.some(p => p.kind === "build" || p.design?.use === "shelter") && !outside(s, at);
      eater.fullUntil =
        at + ((animal.progress < 1 ? 90 : animal.wear > 0.18 ? 180 : 120) + (shelter ? 30 : 0)) * minute;
      eater.lastFood = job.kind;
      // Each successful feeding supplies compost to one growing crop.
      const seedling = live.find(p => p.type === "plant" && !p.wear && p.progress < 1 && p.id !== job.plant);
      if (seedling) {
        const crop = c.pieces[seedling.id];
        crop.offset = (crop.offset ?? 0) + 5 * minute;
      }
    }
  }
  paid(s, job.op, at);
  c.revision++;
  return true;
}
