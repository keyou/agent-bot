import { projects, isProject, nextProject } from "./City.js";
import { day } from "./LocalTime.js";
import { complete } from "./Wish.js";
import { z } from "zod";
import type { Fact, Life } from "./Life.js";
import { tendTree, trace } from "./World.js";
import { projectReady } from "./Pasture.js";
import { canProduce } from "./Decor.js";
import { shelterFor } from "./Weather.js";

// The browser binds each step of a local expedition to live surfaces.
export const skills = {
  pack: "整理行囊",
  scout: "沿街找路",
  summit: "沿山脊登顶",
  stairs: "爬上文字山坡",
  files: "走进文件林",
  preview: "探访代码峡谷",
  rail: "攀上瞭望台",
  inspect: "用放大镜找线索",
  ...projects,
  sketch: "画一张旅行明信片",
  return: "沿路返回落脚点",
} as const;
export type Skill = keyof typeof skills;
export const skill = z.enum(Object.keys(skills) as [Skill, ...Skill[]]);
const hiking = new Set<Skill>(["scout", "summit", "stairs", "files", "preview", "rail"]);
export const program = z
  .array(skill)
  .min(2)
  .max(8)
  .refine(
    (steps) =>
      hiking.has(steps[steps[0] === "pack" ? 1 : 0]) &&
      steps.includes("return") === (steps.at(-1) === "return") &&
      steps.every(
        (key, i) =>
          (i === 0 || key !== "pack") &&
          steps[i - 1] !== key &&
          (hiking.has(key) || steps.indexOf(key) === i),
      ) &&
      steps.some((key) => isProject(key) || key === "inspect" || key === "sketch"),
  );
export interface Expedition {
  until: number;
  action: Life["action"];
  calls: Skill[];
  index: number;
  seen: Skill[];
}
export function route(s: Life, calls?: Skill[]) {
  const w = s.world;
  if (!["play", "explore", "travel"].includes(s.action)) {
    delete w.outing;
    return;
  }
  if (w.outing?.until === s.until && w.outing.action === s.action) return w.outing;
  const destinations: Skill[] = ["stairs", "files", "rail", "preview", "summit"];
  const start = (s.seed + Math.floor(s.until / 60000)) % destinations.length;
  const drawing = w.wish?.steps[0] === "draw";
  const path: Skill[] = drawing
    ? [destinations[start], "inspect", "sketch"]
    : ["pack", destinations[start], "inspect", destinations[(start + 1) % destinations.length], "sketch"];
  const city = w.places.find((p) => p.id === w.here);
  if (s.action !== "travel" && city?.pausedTrip) {
    const trip = city.pausedTrip;
    delete city.pausedTrip;
    if (!calls) {
      w.outing = { ...trip, until: s.until, action: s.action };
      return w.outing;
    }
  }
  const tree = city?.tree;
  if (s.action !== "travel" && w.here && tree && day(tree.watered, s.zone) !== day(s.at, s.zone))
    path.splice(-1, 0, "plant");
  else if (s.action !== "travel") {
    const next = nextProject(city);
    if (next && projectReady(s,next,s.at)) path.splice(-1, 0, next);
  }
  if (s.action !== "travel") path.push("return");
  const outing: Expedition = { action: s.action, until: s.until, calls: calls ?? path, index: 0, seen: [] };
  w.outing = outing;
  return outing;
}
export function expeditionStatus(s: Life) {
  const outing = route(s);
  if (!outing) return;
  const { calls, index, until } = outing;
  const next = calls[index];
  return {
    calls,
    index,
    until,
    labels: calls.map((key) => skills[key]),
    label: next ? skills[next] : "在车上翻看旅行手帐",
  };
}
export function exploreNearby(s: Life, at: number, calls?: Skill[]) {
  if (
    shelterFor(s, at) ||
    s.energy < 25 ||
    s.food < 32 ||
    s.paused ||
    (s.world.journey && s.world.journey.phase !== "stay") ||
    [
      "camp",
      "work",
      "nap",
      "snowman",
      "meal",
      "tea",
      "music",
      "shelter",
      "pack",
      "travel",
      "tend",
      "craft",
      "make",
      "draw",
    ].includes(s.action)
  )
    return false;
  s.action = s.world.journey ? "explore" : "play";
  s.until = at + 15 * 60000;
  delete s.world.outing;
  route(s, calls);
  return true;
}
const scenes: Partial<Record<Skill, string>> = {
  scout: "街边的小路",
  summit: "云梯峰",
  stairs: "文字山坡",
  files: "文件林",
  preview: "代码峡谷",
  rail: "瞭望台",
};
export function advanceStep(
  s: Life,
  at: number,
  city: string | undefined,
  step: { until: number; index: number; actual: Skill; durationMs?: number },
): Fact[] {
  const o = route(s);
  if (
    !o ||
    o.until !== step.until ||
    o.until <= at ||
    o.index !== step.index ||
    (s.world.here && city !== s.world.here)
  )
    return [];
  const expected = o.calls[o.index];
  if (!expected || (expected !== step.actual && !(hiking.has(expected) && hiking.has(step.actual))))
    return [];
  o.seen.push(step.actual);
  o.index++;
  const facts: Fact[] = [];
  const permitted = !isProject(step.actual) || (s.world.cabinet
    ? projectReady(s,step.actual,at,true)
    : !["build","magic"].includes(step.actual) || canProduce(s, "object", at));
  if (permitted && step.actual === "plant") {
    const fact = tendTree(s, at);
    if (fact) facts.push({ ...fact, activity: s.world.places.find(p => p.id === city)?.tree?.planted === at ? "种树" : "浇水" });
  }
  if (permitted && isProject(step.actual) && step.actual !== "plant") {
    const site = s.world.places.find((p) => p.id === city);
    if (
      site?.map?.plots.some((plot) => plot.kind === step.actual) &&
      !site.works?.some((w) => w.kind === step.actual)
    ) {
      (site.works ??= []).push({ kind: step.actual, at });
      const notes = {
        grass: "铺了片软软的草甸，下次来可以躺着看云。",
        flowers: "种下一丛小花，留给下次经过这里的你。",
        build: "搭好了小木屋。就算走得再远，路上也有个歇脚的地方了。",
        magic: "把一点星光藏进了石头里，天黑时它会照亮小路。",
      };
      const fact = {
        at,
        kind: "work-" + step.actual + "-" + at,
        activity: { grass: "铺草甸", flowers: "种花", build: "搭建林间木屋", magic: "点亮星晶" }[step.actual],
        text: "在" + site.map.name + notes[step.actual],
      };
      trace(s, fact);
      facts.push(fact);
    }
  }
  if (step.actual === "sketch") {
    const result = complete(s, "draw", at);
    if (result) facts.push({ ...result, activity: "画画" });
  }
  if (!facts.length && !isProject(step.actual))
    facts.push({ kind: "step-" + step.actual, at, text: skills[step.actual], activity: skills[step.actual] });
  for (const fact of facts) fact.startedAt = at - (step.durationMs ?? 0);
  if (o.index < o.calls.length) return facts;
  const name = s.world.places.find((place) => place.id === city)?.map?.name;
  const stops = [
    ...new Set(
      o.seen.map((key) => (key === "summit" && name ? name + "的山顶" : scenes[key])).filter(Boolean),
    ),
  ];
  const note =
    "今天去了" +
    stops.join("和") +
    "。" +
    (o.seen.includes("sketch")
      ? s.action === "travel"
        ? "我把沿途的风景画在车票背面。"
        : "我把沿途的风景画进了手帐。"
      : o.seen.includes("inspect")
        ? "凑近看了看，熟悉的路也有新细节。"
        : "记住了这条路，想再来看看。");
  s.world.memory = s.feeling = note;
  s.curiosity = Math.max(0, s.curiosity - 15);
  s.energy = Math.max(0, s.energy - 2);
  s.world.walks = (s.world.walks ?? 0) + 1;
  const fact = { at, kind: "outing-" + o.until, text: note, activity: "外出探险" };
  trace(s, fact);
  if (s.action !== "travel") {
    s.action = s.away ? "visit" : "home";
    s.until = at + 10 * 60000;
    delete s.world.outing;
  }
  return [...facts, fact];
}
