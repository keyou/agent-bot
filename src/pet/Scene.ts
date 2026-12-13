import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Life, Fact } from "./Life.js";
import type { Growth } from "./Cultivation.js";
import { conditions } from "./Weather.js";
import { mount, siteId, type Mount } from "./Decor.js";
import { canTend, chore, finishChore, paid, pasture, readyFor, type Chore } from "./Pasture.js";
import type { Work, Material } from "./Supplies.js";

// Only quantized geometry and finite symbols cross this boundary. Handles are scoped
// to a browser document. They cannot encode selectors or be used as DOM commands.
const integer = (max: number) => z.number().int().min(0).max(max);
const handle = integer(2147483647);
const area = z.enum(["header", "tasks", "chat", "composer", "preview", "files", "tabs", "tools"]);
const kind = z.enum([
  "text",
  "digit",
  "icon",
  "button",
  "input",
  "edge",
  "rail",
  "scroll",
  "open",
  "cursor",
  "selection",
]);
const shape = z.enum([
  "ring",
  "bar",
  "hook",
  "box",
  "soft",
  "flat",
  "spark",
  "lens",
  "cog",
  "sun",
  "moon",
  "clock",
  "folder",
  "branch",
  "plus",
  "wind",
  "hourglass",
  "cross",
  "clip",
]);
const unit = integer(1000);
export const scene = z
  .object({
    size: z.tuple([integer(16384), integer(16384)]),
    feet: z.tuple([unit, unit]),
    pasture: pasture.optional(),
    shelves: z.array(z.tuple([handle, mount, z.string().max(96).nullable()])).max(16).optional(),
    objects: z.array(z.tuple([handle, area, kind, shape, unit, unit, unit, unit])).max(72),
    anchors: z
      .array(z.tuple([handle, handle]))
      .max(42)
      .optional(),
    links: z.array(z.tuple([handle, handle, z.enum(["hop", "rope", "walk"])])).max(100),
  })
  .strict()
  .refine((s) => {
    const ids = new Set(s.objects.map((o) => o[0]));
    return (
      ids.size === s.objects.length &&
      s.shelves?.every(([id]) => s.objects.some((o) => o[0] === id && (o[2] === "open" || o[2] === "edge"))) !== false &&
      s.links.every(([a, b]) => a !== b && ids.has(a) && ids.has(b)) &&
      s.anchors?.every(([id]) => ids.has(id)) !== false
    );
  });
export type Scene = z.infer<typeof scene>;
type Item = Scene["objects"][number];
export const recipes = {
  cart: { name: "小汽车", parts: ["wheel", "wheel", "board"] },
  mill: { name: "风车", parts: ["wheel", "rod", "board"] },
  swing: { name: "秋千", parts: ["cord", "board"] },
  lantern: { name: "萤火灯", parts: ["light", "hook"] },
  bridge: { name: "木桥", parts: ["board", "rod", "cord"] },
  tent: { name: "小帐篷", parts: ["rod", "cord", "board"] },
} as const;
type Design = keyof typeof recipes;
type Part = (typeof recipes)[Design]["parts"][number];
const materials: Record<Part, string> = {
  wheel: "圆轮",
  board: "木板",
  rod: "直杆",
  cord: "细绳",
  light: "星光",
  hook: "挂钩",
};
const craft = z.enum(Object.keys(recipes) as [Design, ...Design[]]);
const verbs = [
  "look",
  "take",
  "roll",
  "carry",
  "surf",
  "throw",
  "twirl",
  "push",
  "bounce",
  "stretch",
  "swing",
  "slide",
  "climb",
  "hide",
  "magnify",
  "mine",
  "bump",
  "spell",
  "freeze",
  "melt",
  "glow",
  "plant",
  "water",
  "fish",
  "ride",
  "camp",
  "help",
  "follow",
  "rest",
] as const;
type Verb = (typeof verbs)[number] | "build";
const call = z.union([z.tuple([z.enum(verbs), handle]), z.tuple([z.literal("build"), handle, craft])]);
export const routine = z.array(call).min(1).max(12);
export type Routine = z.infer<typeof routine>;
export interface Keepsite {
  mount?: Mount;
  area: Item[1];
  type: Item[2];
  shape: Item[3];
  slot: number;
  anchor?: number;
  at: number;
  item: Design | "bloom";
  watered?: number;
  growth?: Growth;
}
export interface Workshop {
  bag: Partial<Record<Part, number>>;
  made: Design[];
  likes: Partial<Record<Verb, number>>;
  project: Design;
  last?: string;
  recent?: Verb[];
  lastArea?: Item[1];
  count: number;
  started: number;
}
export function workshop(life: Life): Workshop {
  return (life.world.shop ??= { bag: {}, made: [], likes: {}, project: "cart", count: 0, started: life.at });
}
export function outstanding(w: Workshop, design = w.project) {
  const bag = { ...w.bag };
  return recipes[design].parts.filter((p) => {
    if (!bag[p]) return true;
    bag[p]!--;
    return false;
  });
}
function material(o: Item): Part | undefined {
  if (["input", "open", "selection", "cursor"].includes(o[2])) return;
  if (o[2] === "rail" || o[2] === "scroll" || o[3] === "soft") return "cord";
  if (o[2] === "digit" || o[3] === "spark" || o[3] === "sun" || o[3] === "moon") return "light";
  if (["ring", "cog", "lens", "clock", "hourglass"].includes(o[3])) return "wheel";
  if (["hook", "clip", "branch"].includes(o[3])) return "hook";

  if (["plus", "bar", "cross", "wind"].includes(o[3])) return "rod";
  return "board";
}
function affordances(o: Item, w: Workshop, placed?: Keepsite["item"]) {
  const type = o[2],
    form = o[3],
    part = material(o);
  const actions: Verb[] = ["look"];
  if (part && (w.bag[part] ?? 0) < 8) actions.push("take");
  if (["cursor", "selection"].includes(type))
    return [...actions, type === "cursor" ? "follow" : "glow"] as Verb[];
  if (type === "input") actions.push("hide", "fish", "bounce");
  if (type === "button") actions.push("push", "bounce", "stretch");
  if (["icon", "button", "text", "digit"].includes(type)) {
    actions.push("carry", "surf", "hide");
    if (type === "button") actions.push("throw", "twirl");
  }
  if (type === "icon" || type === "text" || type === "digit") actions.push("throw", "twirl");
  if (part === "wheel") actions.push("roll");
  if (form === "lens" || type === "text") actions.push("magnify");
  if (type === "text" || type === "digit") actions.push("mine", "bump", "stretch");
  if (type === "digit") actions.push("spell");
  if (["rail", "scroll"].includes(type)) actions.push("climb", "slide", "swing");
  if (type === "edge" || type === "open") {
    actions.push("rest", "camp");
    if (!placed) actions.push("plant");
    if (placed === "bloom") actions.push("water");
    if (placed === "swing") actions.push("swing");
    if (placed === "lantern") actions.push("glow");
    if (placed === "mill") actions.push("twirl");
    if (placed === "bridge") actions.push("bounce");
    if (w.made.includes("cart")) actions.push("ride");
    if (w.count >= 8) actions.push("help");
    if (!outstanding(w).length && placed !== "bloom") actions.push("build");
  }
  if (!["input", "open"].includes(type)) actions.push("freeze", "melt", "glow");
  return actions;
}
export function inventory(s: Life, city?: string) {
  const w = workshop(s);
  return {
    ...w,
    projectName: recipes[w.project].name,
    remaining: outstanding(w).map((p) => materials[p]),
    parts: Object.entries(w.bag)
      .filter(([, v]) => v)
      .map(([k, v]) => materials[k as Part] + " × " + v),
    collection: w.made.map((d) => recipes[d].name),
    helper: w.count >= 8,
    sites: s.world.places.find((p) => p.id === city)?.sites ?? [],
  };
}
function site(o: Item, scene: Scene, item: Keepsite["item"], at: number): Keepsite {
  const [id, area, type, shape] = o;
  return {
    area,
    type,
    shape,
    item,
    at,
    mount: scene.shelves?.find(([key]) => key === id)?.[1],
    anchor: scene.anchors?.find(([key]) => id === key)?.[1],
    slot: scene.objects
      .filter((q) => q[1] === area && q[2] === type && q[3] === shape)
      .findIndex((q) => q[0] === id),
  };
}
function same(a: Keepsite, b: Keepsite) {
  return (
    a.area === b.area &&
    a.type === b.type &&
    a.shape === b.shape &&
    (a.anchor !== undefined ? a.anchor === b.anchor : a.slot === b.slot)
  );
}
function occupant(sites: Keepsite[], view: Scene, o: Item) {
  if (!view.shelves) return sites.find((p) => same(p, site(o, view, "bloom", 0)));
  const shelf = view.shelves.find(([id]) => id === o[0]);
  if (!shelf) return;
  return sites.find((p) => p.mount === shelf[1] || (shelf[2] && siteId(p) === shelf[2]));
}
// Simulation and playback share preconditions, including duplicate parts and unlocks.
function apply(w: Workshop, o: Item, step: Routine[number], at: number, placed?: Keepsite["item"]) {
  const [op, , design] = step;
  if (!affordances(o, w, placed).includes(op)) throw new Error("Object cannot do that");
  if (op === "take") {
    const key = material(o)!;
    w.bag[key] = (w.bag[key] ?? 0) + 1;
  }
  if (op === "build") {
    if (!design || design !== w.project || outstanding(w, design).length)
      throw new Error("Unfinished blueprint");
    for (const p of recipes[design].parts) w.bag[p]!--;
    if (!w.made.includes(design)) w.made.push(design);
    const keys = Object.keys(recipes) as Design[];
    w.project = keys[(keys.indexOf(design) + 1) % keys.length];
    w.started = at;
  }
  w.count++;
  w.likes[op] = (w.likes[op] ?? 0) + 1;
  w.recent = [op, ...(w.recent ?? [])].slice(0, 5);
  w.lastArea = o[1];
}
// Rehearsal and playback use the same preconditions and inventory mutations.
// A plan never credits the real bag or modifies a site until a step is acknowledged.
function rehearsal(view: Scene, current: Workshop, sites: Keepsite[]) {
  const bag = structuredClone(current);
  const taken = new Set<number>();
  const byId = new Map(view.objects.map((o) => [o[0], o]));
  const pending = [...sites];
  const anchors = new Map(view.objects.map((o) => [o[0], site(o, view, "bloom", 0)]));
  const placed = (id: number) => occupant(pending, view, byId.get(id)!);
  function play(step: Routine[number]) {
    const [op, id, design] = step;
    const o = byId.get(id);
    if (!o || taken.has(id)) throw new Error("Unavailable object");
    const existing = placed(id);
    if (view.shelves && (op === "plant" || op === "build") && (!anchors.get(id)?.mount || existing))
      throw new Error("Construction needs a vacant shelf");
    if (op === "water" && existing?.item !== "bloom") throw new Error("No plant here");
    if (op === "plant" && existing) throw new Error("Occupied site");
    apply(bag, o, step, 0, existing?.item);
    if (op === "plant" || op === "build") {
      if (existing) pending.splice(pending.indexOf(existing), 1);
      pending.push({ ...anchors.get(id)!, item: design ?? "bloom" });
    }
    if (op === "take") taken.add(id);
  }
  return { bag, taken, placed, play };
}

export function checkCode(view: Scene, w: Workshop, calls: Routine, sites: Keepsite[] = []) {
  const sim = rehearsal(view, w, sites);
  for (const call of calls) sim.play(call);
}

const use: Record<Keepsite["item"], Verb> = {
  mill: "twirl",
  swing: "swing",
  lantern: "glow",
  cart: "ride",
  bridge: "bounce",
  tent: "camp",
  bloom: "water",
};

type Candidate = { op: Verb; item: Item; score: number };
interface Context {
  light: boolean;
  snow: boolean;
  hot: boolean;
  tired: boolean;
  wind: number;
}
// Rules are additive. Each capability can participate in several goals and
// every candidate is re-evaluated against the projected world after each step.
const instincts: ((op: Verb, o: Item, c: Context) => number)[] = [
  (op, _, c) => (c.tired ? (["rest", "camp", "hide"].includes(op) ? 15 : -4) : 0),
  (op, _, c) => (!c.light && ["camp", "glow", "hide"].includes(op) ? 6 : 0),
  (op, _, c) => (c.hot && ["fish", "water", "hide"].includes(op) ? 7 : 0),
  (op, _, c) => (c.snow && ["freeze", "surf", "slide"].includes(op) ? 7 : 0),
  (op, _, c) => (c.wind > 15 && ["twirl", "throw"].includes(op) ? 5 : 0),
  (op, o) => (op === "follow" || op === "help" || (op === "magnify" && o[3] === "lens") ? 3 : 0),
  (op, o) => (["build", "plant", "camp"].includes(op) ? (o[2] === "open" ? 6 : o[6] > 110 ? 3 : -3) : 0),
];

// An action may unlock subsequent actions at the same object or elsewhere.
// If none of the new affordances relate to this step, finish the outing.
function continuation(last: Routine[number], op: Verb, item: Item, existing?: Keepsite) {
  const sameTarget = item[0] === last[1];
  if (last[0] === "take") return op === "take" || op === "build";
  if (!sameTarget) return false;
  if (last[0] === "plant" || last[0] === "build") return !!existing && use[existing.item] === op;
  if (last[0] === "freeze") return op === "melt" || op === "slide";
  if (last[0] === "magnify") return op === "take" || op === "mine" || op === "spell";
  if (last[0] === "push" || last[0] === "stretch") return op === "bounce" || op === "surf";
  if (last[0] === "carry") return op === "throw" || op === "roll";
  if (last[0] === "climb") return op === "swing" || op === "slide";
  return false;
}

const work: Partial<Record<Verb, Work>> = { take: "forage", plant: "sow", build: "build", water: "water" };
function localPlan(s: Life, view: Scene, at: number, city?: string, prefer?: Verb): Routine {
  const sites = inventory(s, city).sites;
  const { bag: w, taken, placed, play } = rehearsal(view, workshop(s), sites);
  const weather = conditions(s, at);
  const env: Context = {
    light: !weather.night,
    snow: s.sky === "snow",
    hot: (weather.feels ?? 0) >= 30,
    tired: s.energy < 34,
    wind: weather.wind ?? 0,
  };
  const calls: Routine = [];
  const blocked = new Set(Object.values(work).filter((action) =>
    view.pasture && (!s.world.cabinet || !readyFor(s, action, at) || view.pasture.indoors)));
  let [x, y] = view.feet;
  const blooms = sites.filter((p) => p.item === "bloom").length;
  while (calls.length < 6) {
    const remaining = outstanding(w);
    const last = calls.at(-1);
    const free = view.objects.some((o) => (o[2] === "edge" || o[2] === "open") && !placed(o[0]));
    let best: Candidate | undefined;
    for (const o of view.objects) {
      const [id, area] = o;
      if (taken.has(id)) continue;
      const spot = placed(id);
      const linked =
        last && view.links.some(([a, b]) => (a === last[1] && b === id) || (b === last[1] && a === id));
      for (const op of affordances(o, w, spot?.item)) {
        const cost = work[op];
        if (cost && (blocked.has(cost) || (view.pasture && !prefer && op === "plant"))) continue;
        if (view.shelves && (op === "build" || op === "plant") &&
          (spot || !view.shelves.some(([key, , used]) => key === id && !used))) continue;
        if (prefer && op !== prefer) continue;
        if (last && !continuation(last, op, o, spot)) continue;
        if (!city && ["plant", "water", "build"].includes(op)) continue;
        if (op === "look" || (op === "build" && free && spot)) continue;
        if (op === "water" && (!spot || (spot.watered && spot.watered + 3600000 > at))) continue;
        if (op === "take" && !remaining.includes(material(o)!)) continue;
        if (!prefer && env.snow && (op === "water" || op === "plant")) continue;
        let score = Math.random() * 8 - Math.hypot(o[4] + o[6] * 0.5 - x, o[5] - y) / 280;
        score += instincts.reduce((v, rule) => v + rule(op, o, env), 0);
        if (linked) score += 3;
        if (spot && use[spot.item] === op) score += 5;
        if (op === "take") score += 17;
        if (op === "build") score += 25;
        if (op === "water") score += (spot?.growth?.water ?? 0) < 3 ? 12 : -6;
        if (op === "plant") score += Math.max(-8, 8 - 3 * blooms);
        if (w.recent?.includes(op)) score -= 8;
        if (w.lastArea === area) score -= 4;
        score += Math.min(3, Math.sqrt(w.likes[op] ?? 0) * 0.4);
        if (!best || score > best.score) best = { op, item: o, score };
      }
    }
    if (!best) break;
    const { op, item } = best;
    const call: Routine[number] = op === "build" ? ["build", item[0], w.project] : [op, item[0]];
    play(call);
    calls.push(call);
    x = item[4] + item[6] * 0.5;
    y = item[5];
    if (prefer || (view.pasture && work[op])) break;
  }
  return calls;
}
const activities: Record<Verb, string> = {
  look: "看看四周",
  take: "收集材料",
  build: "组装",
  roll: "滚动圆轮",
  carry: "举起道具",
  surf: "借道具滑行",
  throw: "抛接玩具",
  twirl: "转动风车",
  push: "推动按钮",
  bounce: "蹦床跳",
  stretch: "拉弹簧",
  swing: "荡秋千",
  slide: "搭滑梯",
  climb: "爬上去",
  hide: "钻进洞里",
  magnify: "拿放大镜观察",
  mine: "敲一块字砖",
  bump: "顶起文字",
  spell: "变数字魔法",
  freeze: "结霜",
  melt: "融化冰晶",
  glow: "点亮星光",
  plant: "播种",
  water: "浇水",
  fish: "在湖边钓鱼",
  ride: "开小汽车",
  camp: "搭帐篷",
  help: "召唤小帮手",
  follow: "追光标",
  rest: "坐一会儿",
};
export const pageId = z.string().regex(/^[a-zA-Z0-9_-]{8,64}$/);
export const ticket = z.string().uuid();
export const preference = z.enum([
  "carry",
  "throw",
  "surf",
  "take",
  "build",
  "ride",
  "plant",
  "water",
  "help",
  "fish",
  "mine",
  "roll",
  "swing",
  "hide",
  "glow",
  "spell",
  "bounce",
]);
interface Plan {
  id: string;
  calls: Routine;
  index: number;
  view: Scene;
  city?: string;
  until: number;
  source: "local" | "owner";
}
export class StageManager {
  private host?: { page: string; city?: string; until: number };
  private plan?: Plan | { id: string; job: Chore; index: 0; until: number; city: string };
  private waitUntil = 0;
  private next = 0;
  private claim?: { page: string; at: number };
  occupied(now: number) {
    return !!this.host && this.host.until > now;
  }
  owns(page: string | undefined, city: string | undefined, now: number) {
    return !!this.host && page === this.host.page && this.host.city === city && this.host.until > now;
  }
  release(page: string) {
    if (this.claim?.page === page) this.claim = undefined;
    if (this.host?.page === page) {
      this.host = undefined;
      this.reset();
    }
  }
  reset() {
    this.plan = undefined;
    this.next = 0;
  }
  renew(page: string, city: string | undefined, at: number, focus: boolean, claim: boolean) {
    const owner = this.host;
    if (this.claim && at - this.claim.at > 12000) this.claim = undefined;
    if (!owner || at >= owner.until || owner.page === page) {
      if (owner?.page !== page || owner.city !== city || owner.until <= at) {
        this.reset();
        this.claim = undefined;
      }
      if (focus && claim) this.claim = undefined;
      this.host = { page, city, until: at + 12000 };
      return true;
    }
    if (focus && claim && this.claim?.page !== page) {
      this.claim = { page, at };
      this.waitUntil = at + (this.plan ? 2400 : 700);
    }
    if (focus && this.claim?.page === page && at >= this.waitUntil) {
      this.reset();
      this.claim = undefined;
      this.host = { page, city, until: at + 12000 };
      return true;
    }
    return false;
  }
  get waiting() {
    return !!this.claim;
  }
  free(now: number) {
    return !this.plan && !this.claim && now >= this.next;
  }
  assign(s: Life, view: Scene, calls: Routine, at: number, source: Plan["source"]) {
    if (!this.host?.city && calls.some(([op]) => ["plant", "build", "water"].includes(op)))
      throw new Error("No local site");
    checkCode(view, workshop(s), calls, inventory(s, this.host?.city).sites);
    this.plan = { id: randomUUID(), calls, index: 0, view, city: s.world.here, until: at + 240000, source };
  }
  planLocal(s: Life, view: Scene, at: number, prefer?: Verb) {
    const calls = localPlan(s, view, at, this.host?.city, prefer);
    if (!calls.length) return false;
    this.assign(s, view, calls, at, prefer ? "owner" : "local");
    return true;
  }
  available(s: Life, city?: string) {
    return (
      (!city || s.world.here === city) &&
      ["home", "visit"].includes(s.action) &&
      !s.paused &&
      s.food >= 24 &&
      s.energy >= 18 &&
      s.sky !== "rain"
    );
  }
  current(s: Life, city: string | undefined, now: number, view?: Scene, auto = false, need?: Material) {
    if (this.plan && (now > this.plan.until || this.plan.city !== s.world.here)) this.reset();
    if (!this.plan && auto && city && view?.pasture && now >= this.next && !this.claim) {
      const job = chore(s, city, now, view.pasture, view, need);
      if (job) this.plan = { id: randomUUID(), job, index: 0, until: now + 90_000, city };
    }
    if (this.plan && "job" in this.plan) {
      const { job, id } = this.plan;
      if (city !== job.city || job.revision !== s.world.cabinet?.revision || !canTend(s, city, now, job)) {
        this.reset();
        return;
      }
      return { id, job, index: 0, total: 1, source: "local", op: job.op, label: job.label,
        targets: job.op === "forage" ? [job.trail] : [] };
    }
    if (!this.available(s, city)) {
      if (this.plan) this.reset();
      return;
    }
    if (!this.plan && auto && view && now >= this.next && !this.claim) this.planLocal(s, view, now);
    if (!this.plan || "job" in this.plan) return;
    const { calls, index, id, source, view: original } = this.plan;
    const [op, target, design] = calls[index],
      o = original.objects.find((o) => o[0] === target)!;
    const placed = occupant(inventory(s, city).sites, original, o)?.item;
    return {
      id,
      index,
      op,
      target,
      design,
      source,
      placed,
      targets: calls.slice(index).map((call) => call[1]),
      part: material(o),
      partName: op === "take" ? materials[material(o)!] : undefined,
      area: o[1],
      shape: o[3],
      kind: o[2],
      total: calls.length,
      label:
        activities[op] +
        (design ? recipes[design].name : op === "take" ? " · " + materials[material(o)!] : ""),
    };
  }
  finish(
    s: Life,
    city: string | undefined,
    at: number,
    id: string,
    index: number,
    ok: boolean,
    pace: number,
  ): Fact[] {
    const ticket = this.plan;
    if (
      !ticket ||
      ticket.id !== id ||
      index !== ticket.index ||
      ticket.until < at ||
      s.world.here !== ticket.city
    )
      return [];
    if ("job" in ticket) {
      this.reset();
      this.next = at + 45_000;
      if (ok && pace && city === ticket.city && finishChore(s, ticket.job, at)) {
        const w = workshop(s);
        w.count++;
        w.last = ticket.job.label;
        return [{ at, kind: "pasture-" + ticket.job.op, text: w.last }];
      }
      return [];
    }
    const step = ticket.calls[index],
      o = ticket.view.objects.find((o) => o[0] === step[1])!;
    const cost = ticket.view.pasture && work[step[0]];
    if (!ok || !this.available(s, city) || (cost && !readyFor(s, cost, at))) {
      this.reset();
      this.next = at + 3000;
      return [];
    }
    const w = workshop(s);
    if (cost) paid(s, cost, at);
    apply(
      w,
      o,
      step,
      at,
      occupant(inventory(s, city).sites, ticket.view, o)?.item,
    );
    const [op, , design] = step;
    const place = s.world.places.find((p) => p.id === city);
    if (place && (design || op === "plant" || op === "water")) {
      const spot = site(o, ticket.view, design ?? "bloom", at);
      const sites = (place.sites ??= []);
      const old = occupant(sites, ticket.view, o);
      if (op === "water") {
        if (old?.item === "bloom") {
          old.watered = at;
          old.growth = { light: old.growth?.light ?? 0, water: 12, checked: at };
        }
      } else {
        if (op === "plant") spot.growth = { light: 0, water: 3, checked: at };
        if (old) sites.splice(sites.indexOf(old), 1);
        sites.unshift(spot);
        // The permanent collection is independent of recent workshop targets.
        sites.splice(16);
      }
    }
    ticket.until = at + 240000;
    if (++ticket.index >= ticket.calls.length) {
      this.plan = undefined;
      this.next = at + [0, 62000, 26000, 9000][pace];
    }
    const notes: Partial<Record<Verb, string>> = {
      take: "我拓下一份" + materials[material(o)!] + "，离做好" + recipes[w.project].name + "又近了一步。",
      plant: "在边缘留了一颗种子，想看看下次回来能长多高。",
      water: "给小花浇了水，叶子在水珠里摇摇晃晃。",
      ride: "轮子真的转起来了！试车的时候差点开过头。",
      help: "和分身一起干活，两双小手果然快一点。",
      fish: "在回声湖等了半天，一条小鱼轻轻碰了碰鱼钩。",
      hide: "洞里很安静，适合偷偷睡个午觉。",
    };
    w.last = design
      ? "做好了" + recipes[design].name + "，把它放在这里，下次再来用。"
      : (notes[op] ?? "今天试了试" + activities[op] + "。");
    s.curiosity = Math.max(0, s.curiosity - 1);
    if (design || (notes[op] && op !== "take") || w.count % 7 === 1) {
      const fact = { kind: "workshop-" + (design ?? op), at, text: w.last };
      if (place) {
        place.marks.unshift(fact);
        place.marks.length = Math.min(12, place.marks.length);
      }
      return [fact];
    }
    return [];
  }
}
