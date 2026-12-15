import { survey, type Place } from "./City.js";
import { day } from "./LocalTime.js";
import type { Wish, Keepsake } from "./Wish.js";
import type { Expedition } from "./Expedition.js";
import type { Life, Fact } from "./Life.js";

const hour = 3600000;
export interface PetContext {
  city?: string;
}
export interface World {
  atelier?: import("./Atelier.js").Ledger;
  cabinet?: import("./Decor.js").Cabinet;
  supplies?: import("./Supplies.js").Lot[];
  pack?: import("./Supplies.js").Parcel[];
  retrySearch?: number;
  shop?: import("./Scene.js").Workshop;
  wish?: Wish;
  gifts?: Keepsake[];
  nextWish?: number;
  kept?: Keepsake & { placed: number };
  home?: string;
  here?: string;
  places: Place[];
  lastSeen: number;
  reunions: number;
  days: number;
  lastDay?: string;
  trust: number;
  care: number;
  memory?: string;
  outing?: Expedition;
  walks?: number;
}
export function newWorld(): World {
  return {
    places: [],
    lastSeen: 0,
    days: 0,
    reunions: 0,
    trust: 0,
    care: 0,
  };
}
function place(w: World, id: string) {
  let p = w.places.find((c) => c.id === id);
  if (!p) {
    p = { id, visits: 0, last: 0, marks: [] };
    w.places.push(p);
  }
  p.map ??= survey(id);
  return p;
}

// Task IDs scope the scene and its anchors, never the resident's schedule.
export function enterCity(s: Life, id: string, at: number) {
  const w = s.world;
  const target = place(w, id);
  if (w.here === id) return;
  if (
    w.here &&
    w.outing &&
    w.outing.index < w.outing.calls.length &&
    w.outing.until === s.until
  ) {
    place(w, w.here).pausedTrip = w.outing;
  }
  delete w.outing;
  // Only the view and its local route changed. Meals, work, rest and
  // interrupted activities all belong to the same resident.
  w.here = id;
  target.visits++;
  target.last = at;
  if (!target.marks.length) mark(w, id, at, "和你一起发现了" + target.map!.name);
  if (s.action === "play" || (target.pausedTrip && ["home", "visit", "duty"].includes(s.action))) {
    s.action = target.pausedTrip ? "play" : "home";
    s.until = at + (target.pausedTrip ? 15 : 5) * 60000;
  }
}
function mark(w: World, id: string, at: number, text: string, arrive = false) {
  const city = place(w, id);
  if (arrive) city.visits++;
  city.last = at;
  city.marks.unshift({ at, text });
  city.marks.length = Math.min(city.marks.length, 12);
}
export function discover(s: Life, ctx: PetContext, now: number) {
  const w = s.world;
  if (w.home || !ctx.city) return [];
  w.home = w.here = ctx.city;
  mark(w, ctx.city, now, "在这里安了家", true);
  return [{ at: now, kind: "settle", text: "我在工作台安了家。窗灯留给你，院子留给春天。" }];
}
export function meet(s: Life, now: number, today: string, city?: string) {
  const w = s.world;
  if (now <= w.lastSeen) return;
  const together = city && city === w.here;
  const reunion = together && w.lastSeen && now - w.lastSeen > 8 * hour;
  if (w.lastDay !== today) {
    w.days++;
    w.lastDay = today;
    w.trust = Math.min(100, w.trust + 2);
  }
  w.lastSeen = now;
  if (!reunion) return;
  w.reunions++;
  w.memory =
    w.reunions === 1
      ? "第一次隔了好久再见到你，我差点把手里的东西掉在地上。"
      : "又见面了。原来熟悉的脚步声，隔多久我都认得。";
  return { at: now, kind: "reunion", text: w.memory };
}
export function feelings(s: Life, now: number) {
  const w = s.world;
  const mood =
    s.energy < 24
      ? "困倦"
      : s.food < 32
        ? "馋了"
        : w.lastSeen && now - w.lastSeen > 48 * hour
          ? "想念你"
          : w.reunions && now - w.lastSeen < 10 * 60000
            ? "安心"
            : s.sky === "rain" ? "安静" : "好奇";
  const closeness = s.bond + w.trust;
  return {
    mood,
    relation:
      closeness >= 80 ? "老搭档" : closeness >= 35 ? "默契的朋友" : closeness >= 15 ? "熟悉的邻居" : "初见",
    days: w.days,
    reunions: w.reunions,
    care: w.care,
  };
}
export function trace(s: Life, fact: Fact) {
  const w = s.world;
  const key = fact.kind.split("-")[0];
  if (["pat", "feed", "walk", "rest", "water"].includes(key)) {
    w.care++;
    w.trust = Math.min(100, w.trust + 1);
  }
  if (!w.here) return;
  const text: Record<string, string> = {
    icons: "拓了一枚图标印章",
    digits: "留下一张数字拓印",
    craft: "完成一件手作",
    camp: "搭过一晚帐篷",
    garden: "摘下一朵小花",
    shelter: "躲过一场雨",
    reunion: "和你重逢",
  };
  if (text[key]) mark(w, w.here, fact.at, text[key]);
  if (key === "gift") mark(w, w.here, fact.at, fact.text);
  if (key === "outing") mark(w, w.here, fact.at, fact.text);
  if (key === "work" || key === "tree") mark(w, w.here, fact.at, fact.text);
  if (key === "yard" && w.home) mark(w, w.home, fact.at, fact.text);
}
export function tendTree(s: Life, at: number): Fact | undefined {
  const w = s.world;
  if (!w.here) return;
  const city = place(w, w.here);
  const tree = city.tree;
  if (tree && day(tree.watered, s.zone) === day(at, s.zone)) return;
  if (!tree) city.tree = { planted: at, watered: at, days: 1 };
  else {
    tree.days++;
    tree.watered = at;
  }
  const text = !tree
    ? "在城里种下第一棵小树。下次路过，记得给它浇水。"
    : tree.days === 3
      ? "三次回来浇水，小树竟然开花了！"
      : "回来给上次种的小树浇了水。";
  const fact = { at, kind: "tree-" + at, text };
  trace(s, fact);
  return fact;
}
export function evening(s: Life) {
  const d = s.daily;
  const scene = s.sky === "rain"
      ? "雨点敲了一下午窗，像有人在轻轻敲门。"
      : s.yard.helped
        ? "今天收起菜篮时，我又想起你替我收菜的那天。"
        : "睡前数了数背包里的印章，一共 " + s.icons + " 枚。";
  const note = d.late
    ? "今天你也忙到了很晚。我给你留了盏小灯。"
    : d.chats
      ? "听你说了 " + d.chats + " 次话，键盘声也跟着热闹起来。"
      : "今天没有说太多话，安安静静的也很好。";
  return scene + note + "我们一起待了 " + d.minutes + " 分钟。";
}
