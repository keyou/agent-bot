import { survey, type Place } from "./City.js";
import { day } from "./LocalTime.js";
import { shelterFor } from "./Weather.js";
import type { Wish, Keepsake } from "./Wish.js";
import type { Expedition } from "./Expedition.js";
import type { Life, Fact } from "./Life.js";

const hour = 3600000;
export interface Town {
  id: string;
  title: string;
  score: number;
}
export interface PetContext {
  city?: string;
  towns?: Town[];
}
interface Journey {
  following?: boolean;
  destination: string;
  phase: "pack" | "out" | "stay" | "back" | "moving";
  until: number;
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
  journey?: Journey;
  places: Place[];
  roads: string[];
  proposal?: string;
  favorite?: string;
  considerAfter: number;
  nextTrip: number;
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
    roads: [],
    nextTrip: 0,
    considerAfter: 0,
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

// Only a foreground task activation can move the resident. Late animation
// callbacks, inventory refreshes and background tabs never count as visits.
export function enterCity(s: Life, id: string, at: number) {
  const w = s.world;
  const target = place(w, id);
  if (w.here === id) return;
  if (
    w.here &&
    w.outing &&
    w.outing.action !== "travel" &&
    w.outing.index < w.outing.calls.length &&
    w.outing.until === s.until
  ) {
    place(w, w.here).pausedTrip = w.outing;
  }
  delete w.outing;
  delete s.paused;
  w.here = id;
  s.away = w.home !== id;
  if (s.away) w.journey = { destination: id, phase: "stay", until: at + 8 * hour, following: true };
  else delete w.journey;
  w.nextTrip = at + hour;
  target.visits++;
  target.last = at;
  if (!target.marks.length) mark(w, id, at, "和你一起发现了" + target.map!.name);
  if (s.action === "nap" || s.action === "camp") s.action = s.away ? "camp" : "nap";
  else if (!["meal", "music", "tea", "work"].includes(s.action)) {
    if (shelterFor(s, at)) s.action = "shelter";
    else if (s.energy < 25) s.action = s.away ? "camp" : "nap";
    else if (s.food < 32) s.action = "meal";
    else if (target.pausedTrip) s.action = s.away ? "explore" : "play";
    else s.action = s.away ? "visit" : "home";
    s.until = at + (target.pausedTrip && ["explore", "play"].includes(s.action) ? 15 : 5) * 60000;
  }
}
function mark(w: World, id: string, at: number, text: string, arrive = false) {
  const city = place(w, id);
  if (arrive) city.visits++;
  city.last = at;
  city.marks.unshift({ at, text });
  city.marks.length = Math.min(city.marks.length, 12);
}
export function discover(s: Life, ctx: PetContext, now: number, awareness: boolean) {
  const w = s.world,
    facts: Fact[] = [];
  if (ctx.towns) {
    const ids = new Set(ctx.towns.map((c) => c.id));
    w.roads = [...ids];
    if (w.journey && !ids.has(w.journey.destination)) {
      delete w.journey;
      delete s.paused;
      w.here = w.home;
      s.away = false;
      s.action = "home";
      s.until = now + 300000;
    }
    const most = awareness
      ? ctx.towns.reduce<Town | undefined>((best, c) => (c.score > (best?.score ?? 0) ? c : best), undefined)
      : undefined;
    w.favorite = most && most.score >= 5 && most.id !== w.home ? most.id : undefined;
    if (w.proposal && w.proposal !== w.favorite) delete w.proposal;
    if (w.home && !ids.has(w.home) && ids.size) w.favorite = most?.id ?? ctx.towns[0].id;
  }
  if (ctx.city && !w.roads.includes(ctx.city)) w.roads.push(ctx.city);
  if (!w.home && ctx.city) {
    w.home = w.here = ctx.city;
    w.nextTrip = now + hour;
    mark(w, ctx.city, now, "在这里安了家", true);
    facts.push({ at: now, kind: "settle", text: "我在第一座城安了家。窗灯留给你，院子留给春天。" });
  }
  if (w.home && w.favorite && w.home !== w.favorite && !w.proposal && !w.journey && now >= w.considerAfter) {
    w.proposal = w.favorite;
    facts.push({ at: now, kind: "wish", text: "最近总想住得离你近一些。我画了一张搬家路线，等你来看看。" });
  }
  return facts;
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
  const w = s.world,
    j = w.journey;
  const mood =
    s.energy < 24
      ? "困倦"
      : s.food < 32
        ? "馋了"
        : w.lastSeen && now - w.lastSeen > 48 * hour
          ? "想念你"
          : j?.phase === "stay" && j.until - now < hour
            ? "想家"
            : j
              ? "期待"
              : w.reunions && now - w.lastSeen < 10 * 60000
                ? "安心"
                : s.sky === "rain"
                  ? "安静"
                  : "好奇";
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
export function leave(s: Life, id: string, at: number, moving = false) {
  const w = s.world;
  if (
    !w.home ||
    s.away ||
    w.journey ||
    id === w.home ||
    !w.roads.includes(id) ||
    s.energy < 20 ||
    s.food < 25 ||
    shelterFor(s, at)
  )
    return false;
  if (moving && w.proposal !== id) return false;
  delete s.paused;
  s.action = moving ? "pack" : "travel";
  s.until = at + (moving ? 15 : 45) * 60000;
  s.away = !moving;
  w.journey = { destination: id, phase: moving ? "pack" : "out", until: s.until };
  return true;
}
export function returnTrip(s: Life, at: number) {
  const j = s.world.journey;
  if (j?.phase !== "stay") return false;
  delete s.paused;
  s.until = at + 45 * 60000;
  s.action = "travel";
  j.phase = "back";
  j.until = s.until;
  return true;
}
export function arrive(s: Life, at: number) {
  const w = s.world,
    j = w.journey;
  if (!j || !w.home) return;
  if (j.phase === "pack") {
    j.phase = "moving";
    j.until = at + 45 * 60000;
    s.away = true;
    return "把菜苗装进小木箱，把你的第一张纸条放在最上面。出发啦。";
  }
  if (j.phase === "out") {
    w.here = j.destination;
    j.phase = "stay";
    j.until = at + (4 + (s.seed % 9)) * hour;
    mark(w, w.here, at, "背着小包来暂住", true);
    return "来到另一座城，找好了落脚的地方。今天想沿着街道慢慢走一遍。";
  }
  const move = j.phase === "moving";
  if (move) {
    mark(w, w.home, at, "从这里搬走，留下了一盏小灯");
    w.home = j.destination;
    delete w.favorite;
    delete w.proposal;
    w.considerAfter = at + 7 * 24 * hour;
  }
  w.here = w.home;
  mark(w, w.home, at, move ? "搬来这里，重新种下菜苗" : "带着故事回家", true);
  delete w.journey;
  s.away = false;
  w.nextTrip = at + 10 * hour;
  return move
    ? "搬进新家了。窗户朝向你常走的那条街，后院的菜也都还在。"
    : "回到家闻到了泥土的味道。我把旅途中的小事写在了明信片上。";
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
  const w = s.world,
    d = s.daily;
  const scene = w.journey
    ? "把背包当枕头，才发现自己有点想家。"
    : s.sky === "rain"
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
