import { z } from "zod";
import { exhibits, mount, pieceKey, type Cabinet } from "./Decor.js";
import type { Life } from "./Life.js";
import type { Scene } from "./Scene.js";
import { deposit, materials, rested, spend, stock, withdraw, type Material, type Work } from "./Supplies.js";
import { conditions } from "./Weather.js";

const minute = 60_000;
const day = 1440 * minute;
const crops = ["grass", "bed", "plant", "flowers"] as const;
const names = { grass: "青草", plant: "果树", bed: "萝卜", flowers: "野花" };
const produce: Record<string, Material> = {
  grass: "grass",
  bed: "bed",
  plant: "plant",
  flowers: "herb",
  bloom: "herb",
  fir: "wood",
};
function yieldOf(p: ReturnType<typeof exhibits>[number]): Material {
  const use = p.design?.use;
  if (p.type === "plant" && use && use !== "harvest" && use !== "shelter") return use;
  return produce[p.kind];
}
const blueprints = {
  build: { name: "林间木屋", needs: ["wood", "wood", "stone"] },
  mill: { name: "田边风车", needs: ["wood", "stone", "herb"] },
} satisfies Record<string, { name: string; needs: Material[] }>;
type Design = keyof typeof blueprints;
type Crop = (typeof crops)[number];

// Only the resident window can tell which animals are awake and in view.
export const pasture = z.object({
  revision: z.number().int().nonnegative(),
  visible: z.array(z.string().regex(/^[0-9a-f]{24}$/)).max(64),
  gap: mount.optional(),
  indoors: z.boolean().optional(),
  home: z.boolean().optional(),
});
type View = z.infer<typeof pasture>;
type Gap = NonNullable<View["gap"]>;
type Job =
  | { op: "sow"; kind: Crop; gap: Gap }
  | { op: "build"; kind: Design; gap: Gap }
  | { op: "forage"; kind: Material; trail: number }
  | { op: "harvest"; kind: Material; plant: string; crop?: string }
  | { op: "feed"; kind: Material; crop?: string; plant?: string; animal: string };
export type Chore = Job & { city: string; revision: number; label: string };

function outside(s: Life, at: number) {
  const w = conditions(s, at);
  return !w.night && s.sky !== "rain" && s.sky !== "snow" && (w.feels ?? 18) < 31 && (w.degrees ?? 18) > 0;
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
  if (action === "build") return c?.lastBuild === undefined || at - c.lastBuild >= 60 * minute;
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
  if (project === "magic") return true;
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

export function canTend(s: Life, city: string, at: number, job?: Chore) {
  if (
    s.world.here !== city ||
    (s.paused && s.action !== "shelter") ||
    !["home", "visit", "garden", "tend", "icons", "digits", "play", "shelter"].includes(s.action) ||
    conditions(s, at).night
  )
    return false;
  if (!job) return readyFor(s, "feed", at);
  return (
    readyFor(s, job.op, at) &&
    (job.op !== "feed" || !job.plant || (readyFor(s, "harvest", at) && (s.stamina ?? 90) >= 22))
  );
}

// A file tree yields timber, code ledges yield stone, and the task list and chat are meadows.
// Fallback to another visible surface when a narrow layout hides the preferred biome.
function trailFor(map: Scene, kind: Material) {
  const habitat =
    kind === "wood" ? ["files", "tasks"] : kind === "stone" ? ["preview", "tabs"] : ["chat", "tasks"];
  const score = (o: Scene["objects"][number]) =>
    (habitat.includes(o[1]) ? 3 : 0) +
    (o[3] === "branch" && kind === "wood" ? 2 : 0) +
    (o[2] === "digit" && kind === "seed" ? 1 : 0) -
    Math.hypot(o[4] - map.feet[0], o[5] - map.feet[1]) / 1500;
  return map.objects
    .filter(
      (o) =>
        o[1] !== "header" &&
        ["digit", "text", "icon", "edge"].includes(o[2]) &&
        o[5] > 65 &&
        o[5] < 960 &&
        !map.shelves?.some(([id]) => id === o[0]),
    )
    .sort((a, b) => score(b) - score(a))[0];
}

function canPlace(c: Cabinet, kind: string, at: number) {
  return !Object.values(c.pieces).some((p) => p.kind === kind && !p.yard && at - p.made < day);
}

export function chore(s: Life, city: string, at: number, view: View, map?: Scene, artisticNeed?: Material): Chore | undefined {
  const c = s.world.cabinet;
  if (!c || view.revision !== c.revision || !canTend(s, city, at)) return;
  const pieces = exhibits(s, city, at, "active");
  const visible = pieces.filter((p) => view.visible.includes(p.id));
  const bin = stock(s, at);
  const have = (kind: Material) => bin.find((p) => p.kind === kind)?.count ?? 0;
  const token = { city, revision: c.revision };
  const open = !view.indoors && outside(s, at);
  const ripe = open && readyFor(s, "harvest", at) ? visible.filter((p) => p.ready) : [];
  const animal = visible
    .filter((p) => p.type === "animal" && !p.full && p.wear < 0.62 && at - p.at >= 10 * minute)
    .sort((a, b) => (c.pieces[a.id].fedAt ?? a.at) - (c.pieces[b.id].fedAt ?? b.at))[0];
  if (animal) {
    const diet =
      animal.progress < 1
        ? ["grass", "bed", "plant"]
        : animal.kind === "deer"
          ? ["plant", "grass", "bed"]
          : ["bed", "grass", "plant"];
    const favorite = animal.design?.use;
    if (favorite && diet.includes(favorite)) diet.unshift(...diet.splice(diet.indexOf(favorite), 1));
    const rank = (kind: string) => (c.pieces[animal.id].lastFood === kind ? diet.length : diet.indexOf(kind));
    const fresh =
      ((s.stamina ?? 90) >= 22 &&
        ripe
          .filter((p) => diet.includes(yieldOf(p)))
          .sort((a, b) => rank(yieldOf(a)) - rank(yieldOf(b)) || a.at - b.at)[0]) ||
      undefined;
    const reserve = view.home && bin.filter((p) => diet.includes(p.kind)).sort((a,b) => rank(a.kind) - rank(b.kind))[0];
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
  const crop = crops.find((k) => canPlace(c, k, at));
  if (crop && !have("seed") && (view.gap || !pieces.length)) {
    const job = forage("seed");
    if (job) return job;
  }
  if (crop && view.gap && readyFor(s, "sow", at))
    return { ...token, op: "sow", kind: crop, gap: view.gap, label: "种下" + names[crop] };
  if (!view.home) return;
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
  const design = (Object.keys(blueprints) as Design[]).find((k) => canPlace(c, k, at));
  const recipe = design && blueprints[design];
  const missing =
    recipe && recipe.needs.find((k, i) => have(k) <= recipe.needs.slice(0, i).filter((v) => v === k).length);
  if (view.gap && design && recipe && !missing && readyFor(s, "build", at))
    return { ...token, op: "build", kind: design, gap: view.gap, label: "搭建" + recipe.name };
  const collect = (): Chore | undefined =>
    spare && {
      ...token,
      op: "harvest",
      kind: yieldOf(spare),
      plant: spare.id,
      crop: spare.crop,
      label: "把" + materials[yieldOf(spare)] + "带回家",
    };
  if (visible.some((p) => p.type === "animal" && at - p.at < 10 * minute)) return;
  if (spare && !have(yieldOf(spare))) return collect();
  if (
    missing &&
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
  if (!c || c.revision !== job.revision || !canTend(s, job.city, at, job)) return false;
  if (job.op === "sow" || job.op === "build") {
    if (!canPlace(c, job.kind, at)) return false;
    if (job.op === "build" && !withdraw(s, at, ...blueprints[job.kind].needs)) return false;
    c.pieces[pieceKey("", "pasture-" + job.kind + "-" + at)] = {
      city: job.city,
      kind: job.kind,
      made: at,
      start: at,
      mount: job.gap,
      crop: job.kind === "bed" ? "radish" : undefined,
    };
  } else if (job.op === "forage") {
    if (!deposit(s, job.kind, job.kind === "seed" ? 3 : 2, at)) return false;
  } else {
    const live = exhibits(s, job.city, at, "active");
    const animal =
      job.op === "feed" ? live.find((p) => p.id === job.animal && p.type === "animal") : undefined;
    if (job.op === "feed" && (!animal || animal.full || animal.wear >= 0.62)) return false;
    if (job.plant) {
      if (!live.some((p) => p.id === job.plant && p.ready && yieldOf(p) === job.kind)) return false;
      const yieldSize = live.some((p) => p.kind === "mill" || p.design?.use === "harvest") ? 3 : 2;
      deposit(s, job.kind, yieldSize - Number(!!animal), at);
      const plant = c.pieces[job.plant];
      plant.pickedAt = plant.checked = at;
      plant.offset = 0;
      if (animal) paid(s, "harvest", at);
    } else if (!withdraw(s, at, job.kind)) return false;
    if (animal) {
      const eater = c.pieces[animal.id];
      eater.fedAt = at;
      const shelter = live.some((p) => p.kind === "build" || p.design?.use === "shelter") && !outside(s, at);
      eater.fullUntil =
        at + ((animal.progress < 1 ? 90 : animal.wear > 0.18 ? 180 : 120) + (shelter ? 30 : 0)) * minute;
      eater.lastFood = job.kind;
    }
  }
  paid(s, job.op, at);
  c.revision++;
  return true;
}
