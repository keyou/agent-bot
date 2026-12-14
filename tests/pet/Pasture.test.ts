import { expect, test } from "vitest";
import { advance, createLife, describe } from "../../src/pet/Life.js";
import { arrangeItem, exhibits, grow, naturalize, preserve, type Mount } from "../../src/pet/Decor.js";
import { chore, finishChore } from "../../src/pet/Pasture.js";
import { scene, StageManager } from "../../src/pet/Scene.js";
import { discover, enterCity } from "../../src/pet/World.js";
import { deposit, stock, withdraw } from "../../src/pet/Supplies.js";

const minute = 60_000;
const start = Date.UTC(2026, 11, 14, 8);
const city = "hill";
const gap: ["top", number] = ["top", 300];
test("整日经营会另种菜地，按日照和间隔劳作，降雨期间只从库存投喂", () => {
  const dawn = start - 60 * minute;
  const s = createLife(dawn, 3);
  s.zone = "UTC";
  discover(s, { city, towns: [{ id: city, title: "山谷", score: 1 }] }, dawn, true);
  enterCity(s, city, dawn);
  s.forecastAt = dawn + 1440 * minute;
  s.sky = "sun";
  deposit(s, "stone", 2, dawn);
  let last = -60,
    sown = -60,
    gather = -60;
  const plants = new Set<string>();
  const jobs = new Set<string>();
  for (let m = 0; m < 1440; m += 2) {
    const at = dawn + m * minute;
    if (m === 276) s.sky = "rain";
    if (m === 390) s.sky = "sun";
    preserve(s);
    advance(s, at);
    const visible = exhibits(s, city, at, "active").map((i) => i.id);
    const job = chore(s, city, at, { home: true, gap, visible, revision: s.world.cabinet!.revision }, map);
    if (!job) continue;
    expect(m - last).toBeGreaterThanOrEqual(8);
    last = m;
    if (job.op === "sow") {
      plants.add(job.kind);
      expect(m - sown).toBeGreaterThanOrEqual(35);
      sown = m;
    }
    if (job.op === "harvest" || job.op === "forage" || (job.op === "feed" && job.plant)) {
      expect(m - gather).toBeGreaterThanOrEqual(20);
      gather = m;
    }
    if (s.sky === "rain") expect(job).toMatchObject({ op: "feed", plant: undefined });
    expect(m < 720 || m >= 1380).toBe(true);
    expect(finishChore(s, job, at)).toBe(true);
    jobs.add(job.op);
  }
  expect(plants).toEqual(new Set(["grass", "bed", "plant", "pine", "flowers"]));
  expect(jobs).toEqual(new Set(["forage", "sow", "harvest", "feed", "build"]));
});
const map = scene.parse({
  size: [1200, 800],
  feet: [400, 300],
  links: [],
  objects: [
    [1, "files", "icon", "branch", 800, 400, 40, 40],
    [2, "chat", "digit", "flat", 200, 200, 10, 20],
    [3, "preview", "text", "flat", 500, 300, 20, 20],
  ],
});
function setup() {
  const s = createLife(start, 2);
  s.zone = "UTC";
  enterCity(s, city, start);
  s.action = "home";
  s.sky = "sun";
  preserve(s);
  deposit(s, "seed", 3, start);
  const cabinet = s.world.cabinet!;
  const items = (at: number) => exhibits(s, city, at, "active");
  const plan = (at: number, plant = false) =>
    chore(s, city, at, {
      visible: items(at).map((i) => i.id),
      revision: cabinet.revision,
      gap: plant ? gap : undefined,
    });
  return { s, cabinet, items, plan };
}

test("清点物资时不派活、不接受旧播种回执，清点结束才允许正常播种", () => {
  const { s, cabinet } = setup();
  const view = { revision: cabinet.revision, visible: [], home: true, gap };
  const job = chore(s, city, start, view)!;
  expect(job.op).toBe("sow");
  const stage = new StageManager();
  s.action = "work";
  s.until = start + 30000;
  advance(s, start + 29000);
  expect(stage.available(s, city, start + 29000)).toBe(false);
  expect(chore(s, city, start + 29000, view, map)).toBeUndefined();
  expect(finishChore(s, job, start + 29000)).toBe(false);
  expect(stock(s, start)[0].count).toBe(3);
  advance(s, start + 30000);
  expect(s.action).toBe("duty");
  expect(stage.available(s, city, start + 30000)).toBe(true);
  const fresh = chore(s, city, start + 30000, view, map)!;
  expect(fresh.op).toBe("sow");
  expect(finishChore(s, fresh, start + 31000)).toBe(true);
});

test("草地和菜畦只在能放下一整片的空位播种，小空位仍可栽树", () => {
  const { s, cabinet, items } = setup();
  const field: Mount = ["code", 402, 150, 10, 0, 0];
  const view = () => ({ revision: cabinet.revision, visible: [], home: true, gap });
  expect(chore(s, city, start, { ...view(), field: null })).toMatchObject({ kind: "plant", gap });
  const grass = chore(s, city, start, { ...view(), field })!;
  expect(grass).toMatchObject({ op: "sow", kind: "grass", gap: field });
  expect(finishChore(s, grass, start)).toBe(true);
  expect(items(start).filter(p => p.kind === "grass")).toHaveLength(1);
  const at = start + 40 * minute;
  const plot: Mount = ["messages", 280, 320, 0, 11, 50];
  const bed = chore(s, city, at, { ...view(), field: plot })!;
  expect(bed).toMatchObject({ op: "sow", kind: "bed", gap: plot });
  expect(finishChore(s, bed, at)).toBe(true);
  expect(items(at).find(p => p.mount === plot)).toMatchObject({ kind: "bed", progress: 0 });
  expect(chore(s, city, at + 40 * minute, { ...view(), field: null })).toMatchObject({ kind: "plant", gap });
});

test("沿真实地形找种子，带回后才能播种，体力和冷却跨任务共用", () => {
  const { s, cabinet, items } = setup();
  s.world.supplies = [];
  const view = () => ({ revision: cabinet.revision, home: true, gap, visible: [] });
  expect(chore(s, city, start, view())).toBeUndefined();
  const find = chore(s, city, start, view(), map)!;
  expect(find).toMatchObject({ op: "forage", kind: "seed", trail: 2 });
  expect(stock(s, start)).toEqual([]);
  expect(finishChore(s, find, start)).toBe(true);
  expect(s.stamina).toBe(76);
  expect(stock(s, start)[0]).toMatchObject({ kind: "seed", count: 3 });
  enterCity(s, "port", start);
  expect(chore(s, "port", start + minute, view(), map)).toBeUndefined();
  const t = start + 8 * minute;
  const sow = chore(s, "port", t, view(), map)!;
  expect(sow).toMatchObject({ op: "sow", kind: "grass" });
  s.stamina = 8;
  expect(finishChore(s, sow, t)).toBe(false);
  expect(stock(s, t)[0].count).toBe(3);
  s.stamina = 40;
  expect(finishChore(s, sow, t)).toBe(true);
  expect(stock(s, t)[0].count).toBe(2);
  expect(items(t)).toHaveLength(1);
  expect(chore(s, "port", t + minute * 10, view(), map)).toBeUndefined();
});

test.each(["rain", "snow"] as const)("农场优先照顾饥饿动物，%s 或庄稼未熟时取一份库存，不提前采收", (sky) => {
  const { s, cabinet, items } = setup();
  naturalize(s, city, { op: "nature", kind: "deer" }, start - 220 * minute);
  naturalize(s, city, { op: "nature", kind: "plant" }, start);
  deposit(s, "bed", 2, start);
  const serve = (t: number) =>
    chore(s, city, t, { revision: cabinet.revision, home: true, visible: items(t).map((p) => p.id) });
  const early = start + 20 * minute;
  const first = serve(early)!;
  expect(first).toMatchObject({ op: "feed", kind: "bed", plant: undefined });
  expect(finishChore(s, first, early)).toBe(true);
  expect(serve(early + 45 * minute)).toBeUndefined();
  s.sky = sky;
  s.action = "shelter";
  s.paused = { action: "icons", remaining: 5 };
  const rainy = start + 130 * minute;
  const second = serve(rainy)!;
  expect(second).toMatchObject({ op: "feed", kind: "bed", plant: undefined });
  expect(finishChore(s, second, rainy)).toBe(true);
  expect(items(rainy).find((p) => p.kind === "plant")?.ready).toBe(true);
  expect(stock(s, rainy).some((p) => p.kind === "bed")).toBe(false);
  expect(serve(rainy + 125 * minute)).toBeUndefined();
});

test("木石有来源，配方缺料时不会部分扣除，建造后再采收余粮", () => {
  const { s, cabinet, items } = setup();
  const next = (at: number) =>
    chore(
      s,
      city,
      at,
      { revision: cabinet.revision, visible: items(at).map((p) => p.id), home: true, gap },
      map,
    );
  cabinet.lastSown = start;
  expect(next(start)).toBeUndefined();
  expect(finishChore(s, { city, revision: cabinet.revision, op: "forage", kind: "wood",
    trail: 1, label: "文件林" }, start)).toBe(false);
  naturalize(s, city, { op: "nature", kind: "fir" }, start - 120 * minute);
  const wood = next(start)!;
  expect(wood).toMatchObject({ op: "harvest", kind: "wood", plant: items(start)[0]!.id });
  expect(finishChore(s, wood, start)).toBe(true);
  expect(next(start + 19 * minute)).toBeUndefined();
  // A client without the survey animation cannot pick stone up from a UI ledge.
  expect(next(start + 20 * minute)).toBeUndefined();
  expect(finishChore(s, { city, revision: cabinet.revision, op: "forage", kind: "stone",
    trail: 3, label: "代码岩壁" }, start + 20 * minute)).toBe(false);
  deposit(s, "stone", 2, start + 20 * minute);
  const t = start + 28 * minute;
  const build = next(t)!;
  expect(build).toMatchObject({ op: "build", kind: "build" });
  withdraw(s, t, "stone", "stone");
  expect(finishChore(s, build, t)).toBe(false);
  expect(stock(s, t).find((p) => p.kind === "wood")?.count).toBe(2);
  deposit(s, "stone", 1, t);
  expect(finishChore(s, build, t)).toBe(true);
  expect(items(t).some((p) => p.kind === "build")).toBe(true);
  expect(stock(s, t).map((p) => p.kind)).toEqual(["seed"]);
  naturalize(s, city, { op: "nature", kind: "plant" }, t);
  const later = t + 120 * minute;
  const job = chore(s, city, later, {
    revision: cabinet.revision,
    visible: items(later).filter(p => p.kind !== "fir").map((p) => p.id),
    home: true,
  })!;
  expect(job).toMatchObject({ op: "harvest", kind: "plant" });
  expect(finishChore(s, job, later)).toBe(true);
  expect(stock(s, later).find((p) => p.kind === "plant")?.count).toBe(2);
});

test("按入库批次先进先出，过期物资不入账，独立存档可以恢复", () => {
  const { s } = setup();
  deposit(s, "bed", 2, start);
  deposit(s, "bed", 2, start + minute);
  const t = start + 1440 * minute;
  const restored = structuredClone(s);
  expect(withdraw(restored, t - 1, "bed")).toBe(true);
  expect(stock(restored, t)).toEqual([{ kind: "bed", name: "蔬菜", count: 2, remaining: minute }]);
  expect(withdraw(restored, t + minute, "bed")).toBe(false);
  expect(describe(restored, t + minute).stock).toEqual([]);
});

test("低体力优先吃自己的水果，没存粮时用睡眠恢复，深夜停工", () => {
  for (const eat of [true, false]) {
    const { s, plan } = setup();
    if (eat) deposit(s, "plant", 1, start);
    Object.assign(s, {
      away: false,
      stamina: 12,
      food: 75,
      energy: 55,
      until: start + minute,
      forecastAt: start + 60 * minute,
    });
    expect(plan(start, true)).toBeUndefined();
    advance(s, start + 5 * minute);
    expect(s.action).toBe(eat ? "meal" : "nap");
    advance(s, start + 20 * minute);
    expect(s.stamina).toBeGreaterThan(30);
    expect(s.energy).toBeGreaterThan(55);
    expect(stock(s, start + 20 * minute).some((p) => p.kind === "plant")).toBe(false);
    s.action = "home";
    expect(plan(start + 15 * 60 * minute, true)).toBeUndefined();
  }
});

test("播种间隔跨任务、不同地块错峰，旧作物一天后收回", () => {
  const { s, plan, items, cabinet } = setup();
  expect(plan(start)).toBeUndefined();
  for (const [index, kind] of ["grass", "bed", "plant"].entries()) {
    const t = start + 35 * minute * index;
    const job = plan(t, true)!;
    expect(job).toMatchObject({ op: "sow", kind });
    expect(finishChore(s, job, t)).toBe(true);
    expect(finishChore(s, job, t)).toBe(false);
    expect(plan(t + 34 * minute, true)).toBeUndefined();
    enterCity(s, "lake", t);
    expect(
      chore(s, "lake", t + 15 * minute, {
        revision: cabinet.revision,
        visible: [],
        gap,
      }),
    ).toBeUndefined();
    enterCity(s, city, t);
  }
  expect(items(start + 105 * minute)).toHaveLength(3);
  expect(plan(start + 105 * minute, true)).toBeUndefined();
  expect(items(start + 1440 * minute)).toHaveLength(2);
  expect(plan(start + 1440 * minute, true)).toBeUndefined();
  deposit(s, "seed", 3, start + 1440 * minute);
  expect(plan(start + 1440 * minute, true)).toMatchObject({
    op: "sow",
    kind: "grass",
  });
});

test("幼兔长大后仍按上一餐计时，采摘后按天气再生，整株寿命不重置", () => {
  const { s, plan, items } = setup();
  finishChore(s, plan(start, true)!, start);
  const initial = items(start + 30 * minute)[0].progress;
  const ripe = start + 100 * minute;
  grow(s, ripe, false, false, false);
  expect(items(ripe).find((p) => p.kind === "rabbit")).toBeDefined();
  expect(plan(ripe)).toBeUndefined();
  const meal = ripe + 240 * minute;
  expect(plan(meal - 1)).toBeUndefined();
  const job = plan(meal)!;
  expect(job).toMatchObject({ op: "feed", kind: "grass" });
  expect(finishChore(s, job, meal)).toBe(true);
  const grass = (at: number) => items(at).find((p) => p.kind === "grass")!;
  expect(grass(meal)).toMatchObject({
    at: start,
    progress: 0,
    ready: false,
    regrowing: true,
  });
  grow(s, meal + 40 * minute, false, true, false);
  expect(grass(meal + 40 * minute).progress).toBeCloseTo(initial);
  expect(plan(meal + 89 * minute)).toBeUndefined();
  expect(items(meal + 90 * minute).find((p) => p.kind === "rabbit")?.full).toBe(false);
  expect(plan(meal + 105 * minute)).toMatchObject({ op: "feed" });
  expect(grass(start + 1440 * minute)).toBeUndefined();
});

test("只喂当前页可见的动物，果树只摘果，收起动物打断喂食，晚年熟睡和枯萎不采收", () => {
  const { s, cabinet, plan, items } = setup();
  naturalize(s, city, { op: "nature", kind: "deer" }, start);
  naturalize(s, city, { op: "nature", kind: "plant" }, start);
  const t = start + 240 * minute;
  const deer = items(t).find((p) => p.kind === "deer")!;
  const tree = items(t).find((p) => p.kind === "plant")!;
  expect(chore(s, city, t, { revision: cabinet.revision, visible: [tree.id] })).toBeUndefined();
  expect(plan(t - 1)).toBeUndefined();
  const job = plan(t)!;
  expect(job).toMatchObject({ op: "feed", kind: "plant", animal: deer.id });
  s.sky = "rain";
  expect(finishChore(s, job, t)).toBe(false);
  s.sky = "sun";
  const move = (target: typeof gap | null) =>
    arrangeItem(
      s,
      city,
      {
        op: "arrange",
        target,
        version: cabinet.revision,
        id: deer.id,
      },
      t,
    );
  expect(move(null)).toBe(true);
  expect(finishChore(s, job, t)).toBe(false);
  expect(plan(t)).toBeUndefined();
  expect(move(gap)).toBe(true);
  const fed = t + 20 * minute;
  expect(finishChore(s, plan(fed)!, fed)).toBe(true);
  expect(items(fed).find((p) => p.id === tree.id)).toMatchObject({
    regrowing: true,
    ready: false,
    at: start,
  });
  cabinet.pieces[deer.id].start = t - 40 * 60 * minute;
  expect(plan(t + 180 * minute)).toBeUndefined();
  cabinet.pieces[deer.id].start = start;
  cabinet.pieces[tree.id].start = t - 15 * 60 * minute;
  expect(plan(t + 180 * minute)).toBeUndefined();
});

test("换窗、取消和过期都不记账，重复回执只扣一份", () => {
  const { s, items, plan, cabinet } = setup();
  finishChore(s, plan(start, true)!, start);
  naturalize(s, city, { op: "nature", kind: "deer" }, start);
  const t = start + 240 * minute;
  const stage = new StageManager();
  const view = scene.parse({
    objects: [],
    links: [],
    size: [800, 600],
    feet: [1, 1],
    pasture: { revision: cabinet.revision, visible: items(t).map((i) => i.id) },
  });
  stage.renew("window01", city, t, true, false);
  const cue = () => stage.current(s, city, t, view, true)!;
  const settle = (id: string, at = t, ok = true) => stage.finish(s, city, at, id, 0, ok, 1);
  const first = cue();
  expect(first.op).toBe("feed");
  stage.release("window01");
  stage.renew("window02", city, t, true, false);
  expect(settle(first.id)).toEqual([]);
  expect(settle(cue().id, t + 91_000)).toEqual([]);
  stage.reset();
  expect(settle(cue().id, t, false)).toEqual([]);
  stage.reset();
  const last = cue();
  expect(settle(last.id)).toHaveLength(1);
  expect(settle(last.id)).toEqual([]);
  expect(items(t).filter((i) => i.full)).toHaveLength(1);
});
