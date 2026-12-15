import type { Life } from "./Life.js";
import { equipped, picked, standingTree } from "./Decor.js";
import { deposit, gather, type Material, stock, withdraw } from "./Supplies.js";
import { conditions } from "./Weather.js";
import { localTime } from "./LocalTime.js";

export const facilities = {
  build: { name: "林间木屋", needs: ["wood", "wood", "stone"] },
  farm: { name: "丰收农场", needs: ["board", "wood", "stone"] },
  factory: { name: "齿轮加工厂", needs: ["board", "gear", "stone"] },
  pump: { name: "灌溉水车", needs: ["gear", "gear", "board"] },
  mill: { name: "田边风车", needs: ["wood", "stone", "herb"] },
} satisfies Record<string, { name: string; needs: Material[] }>;
export type Facility = keyof typeof facilities;

// A batch survives a page change. Only the final delivery exchanges raw materials
// for goods, so a cancelled stage cannot consume or duplicate warehouse stock.
export const orders = {
  stone: { name: "采石", steps: 18, input: [], phases: ["寻找矿脉", "开凿矿石", "分拣石料"] },
  wood: { name: "伐木", steps: 15, input: [], phases: ["锯开树皮", "锯切树干", "伐倒取材"] },
  board: { name: "制板", steps: 15, input: ["wood"], phases: ["量取尺寸", "刨平木板", "打磨边角"] },
  gear: { name: "制齿轮", steps: 18, input: ["stone"], phases: ["打磨轮坯", "切削轮齿", "校准齿轮"] },
  fodder: { name: "制饲料", steps: 9, input: ["grass"], phases: ["挑选牧草", "切碎拌匀", "分装饲料"] },
  service: {
    name: "检修工具",
    steps: 12,
    input: ["board", "gear"],
    phases: ["更换木柄", "安装传动轮", "校准工具"],
  },
} satisfies Record<string, { name: string; steps: number; input: Material[]; phases: string[] }>;
export type Product = keyof typeof orders;
const surveys = orders.stone.steps / orders.stone.phases.length;
type Rock = { id: number; type: "text" | "icon" | "edge" };
export type Shift = {
  op: "shift";
  kind: Product;
  step: number;
  total: number;
  phase: number;
  trail?: number;
  prospect?: { type: "text" | "icon"; found: boolean };
  plant?: string;
  station?: string;
};
export function nextFacility(s: Life) {
  const keys = Object.keys(facilities) as Facility[];
  const last = Object.values(s.world.cabinet?.pieces ?? {})
    .filter((p) => Object.hasOwn(facilities, p.kind))
    .sort((a, b) => b.made - a.made)[0];
  return keys[last ? (keys.indexOf(last.kind as Facility) + 1) % keys.length : 0];
}
export function shortfall(s: Life, at: number, design: Facility) {
  const have = stock(s, at);
  const needs: Material[] = facilities[design].needs;
  return needs.filter(
    (k, i) => (have.find((p) => p.kind === k)?.count ?? 0) <= needs.slice(0, i).filter((v) => v === k).length,
  );
}
export function onDuty(s: Life, at: number) {
  const { clock, shelter } = conditions(s, at);
  return (
    clock.hour >= 7 &&
    clock.hour < 21 &&
    !shelter &&
    !s.paused &&
    s.energy >= 24 &&
    s.food >= 32 &&
    (s.stamina ?? 90) >= 28 &&
    ["home", "duty", "visit", "garden", "digits", "icons"].includes(s.action)
  );
}
export function leisure(s: Life, at: number) {
  const { hour, time } = localTime(at, s.zone);
  return hour >= 21 || ([10, 16].includes(hour) && Number(time.slice(-2)) >= 55);
}
export function shift(
  s: Life,
  at: number,
  targets: { stone: (searching: boolean) => Rock | undefined; tree?: string; workshop?: string },
  priority?: Material,
): (Shift & { label: string }) | undefined {
  const c = s.world.cabinet;
  if (!c || !onDuty(s, at) || leisure(s, at) || at - (c.lastBatch ?? -Infinity) < 4000) return;
  const bin = stock(s, at);
  const have = (kind: Material) => bin.find((p) => p.kind === kind)?.count ?? 0;
  const design = nextFacility(s);
  const needed = shortfall(s, at, design);
  const spare = (k: Material) => have(k) - facilities[design].needs.filter((v) => v === k).length;
  // The cut belongs to this tree. Old batches made from UI trails have no tree.
  const tree = standingTree(s, targets.tree, at);
  const done = (kind: Product) => (kind === "wood" ? tree?.cuts : c.batches?.[kind]) ?? 0;
  const order = (kind: Product) => {
    const recipe = orders[kind];
    const raw = kind === "stone" || kind === "wood";
    if (kind === "service") {
      if ((c.servicedUntil ?? 0) > at || recipe.input.some((k) => spare(k) < 1)) return;
    } else if (recipe.input.some((k) => !have(k)) || have(kind) >= (kind === "fodder" ? 4 : 6)) return;
    const step = done(kind) + 1;
    const total = recipe.steps;
    const searching = kind === "stone" && step <= surveys;
    const source = kind === "stone" ? targets.stone(searching) : undefined;
    if (
      raw &&
      (conditions(s, at).night ||
        (kind === "wood" ? !tree : source === undefined) ||
        (step === total && at - (c.lastGather ?? -Infinity) < 20 * 60000))
    )
      return;
    const phase = Math.floor(((step - 1) * recipe.phases.length) / total);
    // Decide once per ticket so the animation and the eventual receipt agree.
    // Each unsuccessful strike narrows the search to the remaining samples.
    let prospect: Shift["prospect"];
    if (searching) {
      if (!source || source.type === "edge") return;
      const samples = equipped(s, "magic", at) ? 2 : 1;
      prospect = { type: source.type, found: Math.random() < samples / (surveys - step + 1) };
    }
    const purpose = kind !== "service" && needed.includes(kind) ? facilities[design].name : recipe.name;
    const progress = kind === "stone" ? ((step - 1) % surveys + 1) + "/" + surveys : step + "/" + total;
    return {
      op: "shift" as const,
      kind,
      step,
      total,
      phase,
      trail: source?.id,
      prospect,
      plant: kind === "wood" ? targets.tree : undefined,
      station: raw ? undefined : targets.workshop,
      label: purpose + " · " + recipe.phases[phase] + " " + progress,
    };
  };
  const queue: (Material | Product)[] = [...(priority ? [priority] : []), ...needed];
  if (!have("fodder") && have("grass") > 1) queue.push("fodder");
  queue.push("service");
  const all = (Object.keys(orders) as Product[]).filter((k) => k !== "service");
  queue.push(...all.sort((a, b) => done(b) - done(a) || have(a) - have(b)));
  for (const k of new Set(queue)) {
    if (!Object.hasOwn(orders, k)) continue;
    const kind = k as Product;
    const input = orders[kind].input[0];
    if (input && spare(input) <= 0 && k !== "service" && !needed.includes(k)) continue;
    const job = order(kind);
    if (job) return job;
  }
}
export function finishShift(s: Life, job: Shift, at: number) {
  const c = s.world.cabinet;
  if (!c || !onDuty(s, at)) return false;
  const tree = job.kind === "wood" ? standingTree(s, job.plant, at) : undefined;
  if (job.kind === "wood" && !tree) return false;
  if (job.kind === "stone" && (job.trail === undefined || (job.step <= surveys) !== !!job.prospect)) return false;
  if (((tree ? tree.cuts : c.batches?.[job.kind]) ?? 0) + 1 !== job.step) return false;
  const recipe = orders[job.kind];
  if ((tree || job.trail !== undefined) && conditions(s, at).night) return false;
  if (job.step === recipe.steps) {
    if (job.kind === "stone" || job.kind === "wood") {
      if (at - (c.lastGather ?? -Infinity) < 20 * 60000) return false;
      if (!gather(s, job.kind, equipped(s, "cart", at) || equipped(s, "sleigh", at) ? 3 : 2, at)) return false;
      if (tree) picked(tree, at);
      c.lastGather = at;
    } else {
      if (!withdraw(s, at, ...recipe.input)) return false;
      if (job.kind === "service") c.servicedUntil = at + 90 * 60000;
      else {
        const dried = job.kind === "fodder" && equipped(s, "swing", at);
        deposit(s, job.kind, 1 + Number(!!job.station) + Number(dried), at);
      }
    }
  } else if (recipe.input.some((k) => !stock(s, at).some((p) => p.kind === k))) return false;
  if (tree) {
    if (job.step < recipe.steps) tree.cuts = job.step;
  } else (c.batches ??= {})[job.kind] = job.step === recipe.steps ? 0 : job.prospect?.found ? surveys : job.step;
  c.lastBatch = at;
  const lit = conditions(s, at).night && (equipped(s, "lantern", at) || equipped(s, "yuleTree", at));
  s.stamina = (s.stamina ?? 90) - ((c.servicedUntil ?? 0) > at || lit ? 0.25 : 0.5);
  if (job.step === recipe.steps && equipped(s, "tent", at)) s.stamina = Math.min(100, s.stamina + 1);
  if (job.step % 8 === 0) s.energy--;
  if (job.step % 6 === 0) s.food--;
  c.revision++;
  return true;
}
