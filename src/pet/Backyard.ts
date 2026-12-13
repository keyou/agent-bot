import type { Fact, Life } from "./Life.js";
import { dayNumber, localTime } from "./LocalTime.js";

const hour = 3_600_000;
export const seeds = ["radish", "tomato", "pumpkin"] as const;
type Crop = (typeof seeds)[number];
const crops = {
  radish: { name: "樱桃萝卜", days: 2, recipe: "萝卜清汤" },
  tomato: { name: "小番茄", days: 3, recipe: "番茄炒蛋" },
  pumpkin: { name: "小南瓜", days: 4, recipe: "南瓜粥" },
};
interface Plant {
  crop: Crop;
  planted: number;
  lastWater?: number;
  drinks: number;
  readyAt?: number;
  wilt?: "dry" | "late";
  wiltedAt?: number;
}
interface Bed {
  version: number;
  plant?: Plant;
}
export interface Yard {
  beds: Bed[];
  pantry: Record<Crop, number>;
  harvested: number;
  helped: number;
  firstHelp?: string;
  lastSow: number;
}
type Work = { plot: number; action: "sow" | "water" | "harvest" | "clear"; seed?: Crop };

export function createYard(at: number): Yard {
  return {
    beds: [
      { version: 0, plant: { crop: "radish", planted: at, lastWater: at, drinks: 1 } },
      { version: 0, plant: { crop: "tomato", planted: at, drinks: 0 } },
      { version: 0 },
    ],
    pantry: { radish: 0, tomato: 0, pumpkin: 0 },
    harvested: 0,
    helped: 0,
    lastSow: at,
  };
}
// Water belongs to a local calendar date, even on a 23 or 25 hour day.
function thirsty(p: Plant, at: number, zone?: string) {
  return (
    !p.wilt &&
    !p.readyAt &&
    at >= p.planted &&
    (p.lastWater === undefined || dayNumber(at, zone) > dayNumber(p.lastWater, zone))
  );
}
function ripe(p: Plant, at: number) {
  return !p.wilt && p.readyAt !== undefined && at >= p.readyAt && at < p.readyAt + 24 * hour;
}
function drink(p: Plant, at: number) {
  p.lastWater = at;
  if (++p.drinks === crops[p.crop].days) p.readyAt = at + 4 * hour;
}
function event(at: number, plot: number, bed: Bed, text: string): Fact {
  bed.version++;
  return { at, kind: "yard-" + plot + "-" + bed.version, text };
}
export function settleYard(s: Life, at: number, events: Fact[]) {
  s.yard.beds.forEach((bed, i) => {
    const p = bed.plant;
    if (!p || p.wilt || at < p.planted) return;
    const name = crops[p.crop].name;
    if (p.readyAt !== undefined) {
      if (at >= p.readyAt + 24 * hour) {
        p.wilt = "late";
        p.wiltedAt = at;
        events.push(
          event(p.readyAt + 24 * hour, i, bed, name + "没赶上采摘，蔫了。把它留给泥土，下一茬会长得更好。"),
        );
      }
    } else if (thirsty(p, at, s.zone)) {
      const missed =
        dayNumber(at, s.zone) -
        dayNumber(p.lastWater ?? p.planted, s.zone) -
        (p.lastWater === undefined ? 0 : 1);
      if (missed >= 2) {
        p.wilt = "dry";
        p.wiltedAt = at;
        events.push(event(at, i, bed, name + "两天没喝到水，枯萎了。明天再播一颗种子吧。"));
      } else if (s.sky === "rain") {
        drink(p, at);
        events.push(event(at, i, bed, "雨帮忙浇了" + name + "。叶尖挂着一颗小小的水珠。"));
      }
    }
  });
}
export function careForBed(s: Life, job: Work, at: number, owner: boolean): Fact | undefined {
  const { plot, action, seed } = job;
  const yard = s.yard,
    bed = yard.beds[plot];
  if (!bed) return;
  const p = bed.plant;
  let text: string;
  if (action === "sow" && !p && seed) {
    bed.plant = { crop: seed, planted: at, drinks: 0 };
    yard.lastSow = at;
    if (!owner) drink(bed.plant, at);
    text = owner
      ? "你种下了" + crops[seed].name + "，我也想看它发芽。"
      : "给新种的" + crops[seed].name + "浇了第一壶水。";
  } else if (p && action === "clear" && p.wilt) {
    delete bed.plant;
    text = "把枯叶埋进土里，给下一颗种子做肥料。";
  } else if (p && action === "water" && thirsty(p, at, s.zone)) {
    drink(p, at);
    text = (owner ? "你帮我浇了" : "早起去后院浇了") + crops[p.crop].name + "，今天的水够啦。";
  } else if (p && action === "harvest" && ripe(p, at)) {
    const name = crops[p.crop].name;
    text = (owner ? "你替我摘下了" : "挎着篮子收了") + name + "，下顿做" + crops[p.crop].recipe + "吧。";
    yard.pantry[p.crop]++;
    yard.harvested++;
    delete bed.plant;
  } else return;
  if (owner && action !== "clear") s.bond = Math.min(100, s.bond + 1);
  s.feeling = text;
  return event(at, plot, bed, text);
}
export function yardWork(s: Life, at: number): Work | undefined {
  if (s.away) return;
  const { beds, lastSow, harvested } = s.yard;
  let plot = beds.findIndex(({ plant: p }) => p && ripe(p, at) && at >= p.readyAt! + hour);
  if (plot >= 0) return { plot, action: "harvest" };
  if (localTime(at, s.zone).hour < 9) return;
  plot = beds.findIndex(({ plant }) => plant && thirsty(plant, at, s.zone));
  if (plot >= 0) return { plot, action: "water" };
  plot = beds.findIndex(({ plant }) => plant?.wiltedAt !== undefined && at >= plant.wiltedAt + 48 * hour);
  if (plot >= 0) return { plot, action: "clear" };
  plot = beds.findIndex((bed) => !bed.plant);
  if (plot >= 0 && dayNumber(at, s.zone) > dayNumber(lastSow, s.zone))
    return { plot, action: "sow", seed: seeds[(harvested + plot) % seeds.length] };
}
export function cook(s: Life) {
  if (s.away) return;
  const crop = seeds.find((id) => s.yard.pantry[id] > 0);
  if (!crop) return;
  s.yard.pantry[crop]--;
  return "用后院的" + crops[crop].name + "做了" + crops[crop].recipe + "。从种子到碗里，真香呀。";
}
export function describeYard(yard: Yard, at: number, zone?: string) {
  const beds = yard.beds.map(({ plant: p, version }, plot) => {
    const stage = !p
      ? "empty"
      : p.wilt
        ? "wilt"
        : ripe(p, at)
          ? "ripe"
          : p.readyAt
            ? "ripening"
            : thirsty(p, at, zone)
              ? "dry"
              : "wet";
    const status = {
      empty: "可以播种",
      wilt: "已枯萎",
      ripe: "可以采摘",
      ripening: "快熟了",
      dry: "等浇水",
      wet: "已浇水",
    }[stage];
    return {
      plot,
      version,
      crop: p?.crop,
      name: p ? crops[p.crop].name : "空菜畦",
      days: p ? crops[p.crop].days : 0,
      drinks: p?.drinks ?? 0,
      stage,
      status,
      readyAt: p?.readyAt,
      deadline: p?.readyAt ? p.readyAt + 24 * hour : undefined,
      wilt: p?.wilt,
    };
  });
  const first =
    beds.find((b) => b.stage === "ripe") ??
    beds.find((b) => b.stage === "dry") ??
    beds.find((b) => b.stage === "wilt") ??
    beds[0];
  return {
    beds,
    focus: first.plot,
    summary: first.name + " · " + first.status,
    crops: seeds.map((id) => ({ id, ...crops[id], count: yard.pantry[id] })),
    harvested: yard.harvested,
    helped: yard.helped,
    firstHelp: yard.firstHelp,
  };
}
