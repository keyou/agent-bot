import type { Life } from "./Life.js";
import { materials, stock, withdraw, type Material } from "./Supplies.js";
import type { workshopTask } from "./Christmas.js";

type Station = "home" | "supply" | "bench" | "kitchen" | "tree" | "sleigh" | "plot" | "edge" | "controls" | "desk";
const verbs = {
  fetch: "取工具", carry: "搬运材料", inspect: "检查", measure: "量尺寸", cut: "裁剪",
  fold: "折叠", stitch: "缝合", tie: "打结", fit: "组装", hang: "挂好装饰", load: "码放",
  stir: "搅拌", heat: "控制火候", cool: "晾凉", finish: "完成细节", serve: "分餐", eat: "品尝",
  sweep: "清扫", tidy: "收拾工具", dig: "松土", sow: "播种", water: "浇水", pick: "采收",
  note: "记录", play: "演奏", wear: "试穿", pack: "收好", check: "核对清单", sip:"喝茶",
};
type Op = keyof typeof verbs;
type Step = { op: Op; station: Station; label: string; weight: number; unit?: number; units?: number };
const step = (op: Op, station: Station, label: string = verbs[op], weight = 1): Step => ({ op, station, label, weight });
const repeat = (units: number, ...steps: Step[]) => Array.from({ length: units }, (_, i) =>
  steps.map(s => ({ ...s, unit: i + 1, units }))).flat();
const tools = step("fetch", "home");
const tidy = step("tidy", "home");
const quality = (site: Station) => [step("inspect", site, "检查成品"), step("pack", "home", "收好成品")];
const assemble = (shape: Op, join: Op, finish: Op, site: Station = "bench") => [
  tools, step("measure", site), ...repeat(3, step(shape, site), step(join, site, verbs[join], 2)),
  step(finish, site), ...quality(site), tidy,
];
const distribute = (site: Station, op: Op, item: string) => [
  step("check", "home"), ...repeat(3, step("fetch", "home", "取" + item), step("carry", site, "搬运" + item),
    step(op, site, verbs[op] + " · " + item, 2)), step("inspect", site, "检查是否牢固"), tidy,
];
const kitchen = (hot: string, last: string) => [
  step("fetch", "home", "取食材"), step("cut", "kitchen", "备料"), step("stir", "kitchen", "混合食材", 2),
  ...repeat(3, step("heat", "kitchen", hot, 2), step("inspect", "kitchen", "检查火候")),
  step("cool", "kitchen", "离火静置"), step("finish", "kitchen", last, 2), step("serve", "home", "装盘留餐"), tidy,
];
const gardening = (ops: Op[]) => [step("fetch", "home", "找园艺工具"), step("inspect", "plot", "查看土壤"),
  ...repeat(3, ...ops.map(op => step(op, "plot", verbs[op], 2))), step("inspect", "plot", "复查菜畦"), tidy];
const fields = {
  sow: gardening(["dig", "sow", "water"]), water: gardening(["water"]),
  harvest: gardening(["pick"]), clear: gardening(["sweep", "dig"]),
};
// Both clocks use the same dependency order. A page ticket is short-lived and
// needs only the operations, not a copy of the whole server-side plan.
export function fieldSteps(action: string) {
  if (action === "sow" || action === "water" || action === "harvest")
    return fields[action].map(({ op, unit, weight }) => ({ op, unit, seconds: weight * 2.5 }));
}
const visit = (op: "sweep" | "inspect") => [
  step(op === "sweep" ? "fetch" : "check", "home"),
  ...(["edge", "controls", "desk"] as const).flatMap((site, i) => [
    ...repeat(op === "sweep" ? 5 : 2,
      step(op, site, verbs[op] + ["窗沿", "按钮", "桌角"][i], 3),
      step(op === "sweep" ? "inspect" : "note", site, op === "sweep" ? "查看有无遗漏" : "记下检查结果")),
  ]), tidy,
];
const wrap = [tools, step("measure", "bench", "量礼盒尺寸"), step("cut", "bench", "裁包装纸"),
  ...repeat(2, step("fold", "bench", "折起盒边"), step("fit", "bench", "压实折角")),
  step("note", "bench", "写祝福卡"), step("tie", "bench", "扎好缎带"), ...quality("bench"), tidy];
const bake = kitchen("烘烤姜饼", "挤糖霜");
const installation = rule([step("measure", "edge", "量好间距"),
  ...repeat(4, step("fit", "edge", "固定挂点"), step("hang", "edge", "安装装饰", 3), step("inspect", "edge", "检查固定处"))]);
const sew = assemble("cut", "stitch", "tie");
const build = assemble("cut", "fit", "tie");
const service = [step("fetch", "kitchen", "取出餐点"), step("carry", "home", "端上桌"), step("serve", "home"),
  ...repeat(2, step("eat", "home", "慢慢品尝", 3), step("serve", "home", "分享餐点")), tidy];
type Rule = { steps: Step[]; needs: Material[] };
function rule(steps: Step[], ...needs: Material[]): Rule { return { steps, needs }; }
const making: Record<string, Rule> = {
  yuleTree: rule(build, "wood", "herb"), bauble: rule(assemble("fold", "fit", "tie"), "stone", "grass"),
  broom: rule(build, "wood", "grass"), wreath: rule(assemble("fold", "tie", "finish"), "herb", "grass"),
  stocking: rule(sew, "grass", "herb"), coat: rule(sew, "grass", "grass", "herb"),
  gingerbread: rule(bake, "plant", "seed"), parcel: rule(wrap, "wood", "grass"),
  chimes: rule(assemble("cut", "fit", "finish"), "stone", "grass"), sleigh: rule(build, "wood", "wood", "stone"),
  cocoa: rule(kitchen("煮可可", "放棉花糖"), "plant"), logCake: rule(kitchen("烤蛋糕胚", "卷奶油描树纹"), "plant", "seed"),
  roast: rule(kitchen("烤至金黄", "刷蜂蜜撒香草"), "herb", "bed"),
};
const chores: Record<string, Rule> = {
  yuleTree: rule(distribute("tree", "hang", "灯串")), bauble: rule(distribute("tree", "hang", "挂球")),
  broom: rule(visit("sweep")), wreath: rule(distribute("edge", "hang", "冬青枝"), "herb"),
  stocking: rule(distribute("bench", "load", "糖果"), "plant"),
  coat: rule([tools, step("wear", "bench"), step("measure", "bench"), step("stitch", "bench", "调整衣领"), step("wear", "bench"), tidy]),
  gingerbread: making.gingerbread, parcel: making.parcel,
  chimes: rule([tools, ...repeat(3, step("inspect", "bench", "调音"), step("play", "bench", "排练一段", 3)), tidy]),
  sleigh: rule(distribute("sleigh", "load", "礼物")),
};
const everyday: Partial<Record<Life["action"], Rule>> = {
  home: rule([step("check","home","清点背包"),step("pack","home","分装物资"),tidy]),
  meal: rule(service),
  tea: rule([step("fetch","kitchen","取茶点"), step("stir","kitchen","冲泡茶饮"), step("carry","home","端回茶点"),
    ...repeat(2, step("eat","home","吃一口点心"), step("sip","home","喝口茶")), tidy]),
  music: rule([step("check","home","选一首曲子"),step("play","home","听音乐",6),tidy]),
  duty: rule(visit("inspect")), work: rule([step("fetch", "home", "打开仓库"), step("check", "home"), step("note", "home"), tidy]),
  garden: rule(gardening(["dig", "water"])), cook: rule(kitchen("慢炖", "调味")),
  make: rule(wrap), craft: rule(build), draw: rule([tools, step("note", "bench", "打草稿"), step("finish", "bench", "上色"), ...quality("bench"), tidy]),
};
type Job = ReturnType<typeof workshopTask>;
function recipe(s: Life, job: Job) {
  if (job) {
    if (job.install) return installation;
    if (!job.making && job.dish) return rule(service);
    if (!job.making && job.kind === "sleigh" && !s.christmas?.parcels)
      return rule([...wrap.slice(0, -2), ...chores.sleigh.steps], ...making.parcel.needs);
    return (job.making ? making : chores)[job.kind];
  }
  if (s.action === "tend") {
    return rule(fields[s.fieldJob?.action ?? "sow"]);
  }
  return everyday[s.action];
}

// The shared seasonal reserve is finite. It cannot be unloaded into normal
// inventory and cannot replace supplies that went missing after departure.
export const dailyReserve = 12;
export interface Requisition {
  missing: Material[];
  paid?: boolean;
  issued?: Material[];
}
function shortage(s: Life, at: number, needs: Material[]) {
  const available = new Map(stock(s, at).map(row => [row.kind, row.count]));
  return needs.filter(kind => {
    const n = available.get(kind) ?? 0;
    if (!n) return true;
    available.set(kind, n - 1);
    return false;
  });
}
export function requestMaterials(s: Life, job: Job, at: number): Requisition | undefined {
  const needs = recipe(s, job)?.needs;
  if (needs?.length) return { missing: shortage(s, at, needs) };
}
export function issueMaterials(s: Life, job: Job, at: number) {
  const order = s.christmas?.order;
  if (!order || order.paid) return true;
  const needs = recipe(s, job)?.needs;
  if (!needs?.length || !s.christmas || at < s.christmas.started + 300000) return false;
  const missing = shortage(s, at, needs);
  const collecting = [...order.missing];
  for (const kind of missing) {
    const i = collecting.indexOf(kind);
    if (i === -1) return false;
    collecting.splice(i, 1);
  }
  const reserve = s.christmas.reserve ?? dailyReserve;
  if ((s.stamina ?? 90) < missing.length || reserve < missing.length) return false;
  const fromStock = [...needs];
  for (const kind of missing) fromStock.splice(fromStock.indexOf(kind), 1);
  if (!withdraw(s, at, ...fromStock)) return false;
  s.christmas.reserve = reserve - missing.length;
  s.stamina = (s.stamina ?? 90) - missing.length;
  order.paid = true;
  order.issued = missing;
  return true;
}

export function activityPlan(s: Life, job: Job, at: number) {
  const spec = recipe(s, job);
  if (!spec) return;
  const start = job ? s.christmas!.started : s.began ?? s.at;
  const duration = Math.max(1, s.until - start);
  const elapsed = Math.max(0, Math.min(duration - 1, at - start));
  const { steps, needs } = spec;
  const missing = job && s.christmas?.order?.missing;
  const prep = needs.length ? Math.min(300000, duration / 2) : 0;
  const supply = prep ? [
    step("check", "home", "核对用料"),
    step("fetch", missing?.length ? "supply" : "home", (missing?.length ? "补领" : "取出") + (missing?.length ? missing : needs).map(k => materials[k]).join("、"), 2),
    step("carry", "home", "领料回工坊"),
  ] : [];
  const picking = elapsed < prep;
  const list = picking ? supply : steps;
  const unitMs = (picking ? prep : duration - prep) / list.reduce((n, v) => n + v.weight, 0);
  let t = picking ? elapsed : elapsed - prep;
  let index = 0;
  while (index < list.length - 1 && t >= list[index].weight * unitMs) t -= list[index++].weight * unitMs;
  const { weight, ...item } = list[index];
  const stage = (picking ? 0 : supply.length) + index + 1;
  return { ...item, stage, total: steps.length + supply.length, progress: t / (weight * unitMs),
    spanMs: Math.round(weight * unitMs), plot: s.fieldJob?.plot, field: s.fieldJob?.action, needs: needs.map(k => materials[k]),
    reserve: needs.length ? s.christmas?.reserve ?? dailyReserve : undefined };
}
