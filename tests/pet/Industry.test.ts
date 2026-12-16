import { expect, test, vi } from "vitest";
import { advance, collect, createLife, minute } from "../../src/pet/Life.js";
import { equipped, exhibits, grow, preserve } from "../../src/pet/Decor.js";
import { facilities, finishShift, nextFacility, shift } from "../../src/pet/Industry.js";
import { chore, finishChore, type Chore } from "../../src/pet/Pasture.js";
import { scene, StageManager } from "../../src/pet/Scene.js";
import { backpack, deposit, expire, load, stock, stow, withdraw } from "../../src/pet/Supplies.js";
import { discover, enterCity } from "../../src/pet/World.js";

const start = Date.UTC(2026, 11, 9, 7);
const city = "hill";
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
  const s = createLife(start, 3);
  s.zone = "UTC";
  discover(s, { city }, start);
  s.forecastAt = start + 1440 * minute;
  preserve(s);
  const c = s.world.cabinet!;
  const view = (t: number) => ({
    shifts: true,
    home: true,
    revision: c.revision,
    visible: exhibits(s, city, t, "active").map((p) => p.id),
  });
  const next = (t: number) => chore(s, s.world.here!, t, view(t), map);
  return { s, c, view, next };
}

test("摆放水槽增强浇水，收纳、过期、重复摆放都不会叠加", () => {
  const { s, c } = setup();
  s.sky = "sun";
  for (const id of ["first", "second"])
    c.pieces[id] = { kind: "bridge", made: start, start, city };
  const plant = "af".repeat(12);
  c.pieces[plant] = { kind: "bed", made: start, start, city };
  const water = (at: number) => finishChore(s, {
    city, op: "water", revision: c.revision, label: "", plant, kind: "bed",
  }, at);
  expect(water(start)).toBe(true);
  expect(c.pieces[plant].offset).toBe(12 * minute);
  expect(equipped(s, "bridge", start + 1440 * minute)).toBe(false);
  delete c.pieces.first.start;
  delete c.pieces.second.start;
  expect(water(start + 10 * minute)).toBe(true);
  expect(c.pieces[plant].offset).toBe(20 * minute);
});

test("货车、风车和留种袋只结算一次，喂兔施肥不提前催熟整片田", () => {
  const { s, c } = setup();
  s.sky = "sun";
  s.world.pack = [];
  for (const kind of ["cart", "mill", "letter"])
    c.pieces[kind] = { kind, made: start, start, city };
  const tree = "af".repeat(12), grass = "ef".repeat(12);
  c.pieces[tree] = { kind: "plant", made: start, start: start - 180 * minute, city };
  c.pieces[grass] = { kind: "grass", made: start, start, city };
  c.pieces.rabbit = { kind: "rabbit", made: start, start: start - 750 * minute, city };
  const job: Chore = { city, op: "feed", revision: c.revision, label: "", plant: tree, kind: "plant", animal: "rabbit" };
  expect(finishChore(s, job, start)).toBe(true);
  expect(finishChore(s, job, start)).toBe(false);
  expect(load(s)).toBe(3);
  expect(stock(s, start)).toContainEqual(expect.objectContaining({ kind: "seed", count: 1 }));
  const growing = Object.values(c.pieces).filter(p => p.kind === "grass" || p.kind === "bed");
  expect(growing.filter(p => p.offset === 5 * minute)).toHaveLength(1);
  expect(growing.reduce((sum, p) => sum + (p.offset ?? 0), 0)).toBe(5 * minute);
  expect(c.pieces[tree].offset).toBe(0);
});

test("晾架增加饲料，帐篷在整批完工时恢复体力，探矿仍需真实目标", () => {
  const { s, c } = setup();
  s.sky = "sun";
  s.stamina = 60;
  for (const kind of ["swing", "tent", "magic"])
    c.pieces[kind] = { kind, made: start, start, city };
  deposit(s, "grass", 2, start);
  c.batches = { fodder: 8 };
  expect(finishShift(s, { op: "shift", kind: "fodder", phase: 2, step: 9, total: 9 }, start)).toBe(true);
  expect(stock(s, start)).toContainEqual(expect.objectContaining({ kind: "fodder", count: 2 }));
  expect(s.stamina).toBe(60.5);
  const now = start + minute;
  expect(shift(s, now, { stone: () => undefined }, "stone")?.kind).not.toBe("stone");
  const dice = vi.spyOn(Math, "random").mockReturnValue(0.25);
  try {
    const search = () => shift(s, now, { stone: () => ({ id: 2, type: "icon" }) }, "stone")?.prospect;
    expect(search()?.found).toBe(true);
    delete c.pieces.magic.start;
    expect(search()?.found).toBe(false);
  } finally { dice.mockRestore(); }
});

test("订单跨任务接续，丢失目标、重复回执、恶劣天气均不增加进度", () => {
  const { s, c, next, view } = setup();
  const tree = "a".repeat(24);
  c.pieces[tree] = { kind: "pine", city, made: start - 120 * minute, start: start - 120 * minute };
  deposit(s, "seed", 3, start);
  const stage = new StageManager();
  stage.renew("resident", city, start, true, true);
  const cue = stage.current(s, city, start, { ...map, pasture: view(start) }, true)!;
  expect(cue).toMatchObject({ job: { op: "shift", kind: "wood", step: 1, plant: tree } });
  stage.finish(s, city, start, cue.id, 0, false, 1);
  expect(c.pieces[tree].cuts).toBeUndefined();
  const job = next(start)!;
  const t = start + minute;
  expect(finishChore(s, job, t)).toBe(true);
  expect(finishChore(s, job, t)).toBe(false);
  expect(stock(s, t).some((p) => p.kind === "wood")).toBe(false);
  enterCity(s, "lake", t);
  const second = next(t + minute)!;
  expect(second).toMatchObject({ kind: "wood", step: 2, city: "lake", plant: tree });
  s.sky = "snow";
  expect(finishChore(s, second, t + minute)).toBe(false);
  expect(c.pieces[tree].cuts).toBe(1);
  expect(next(t + minute)).toBeUndefined();
});

test("伐木逐步记录动作时长，排队等待不计时，最后一道才计入整项次数", () => {
  const { s, c, view } = setup();
  const tree = "a".repeat(24);
  c.pieces[tree] = { kind: "pine", city, made: start - 150 * minute, start: start - 150 * minute, cuts: 13 };
  deposit(s, "seed", 3, start);
  const stage = new StageManager();
  const finish = (at: number) => {
    stage.renew("resident", city, at, true, true);
    const cue = stage.current(s, city, at, { ...map, pasture: view(at) }, true)!;
    return stage.finish(s, city, at + 12000, cue.id, 0, true, 1, undefined, 9000);
  };
  expect(finish(start)[0]).toMatchObject({ progress: "伐木", phase: "伐倒取材", startedAt: start + 3000 });
  expect(finish(start + minute)[0]).toMatchObject({ activity: "伐木", phase: "伐倒取材" });
});

test("文件树图标、果树、幼树、收纳和不可见的树都不能当作伐木目标", () => {
  const { s, c, view } = setup();
  const id = "a".repeat(24);
  const at = start - 150 * minute;
  deposit(s, "seed", 2, start);
  c.batches = { wood: 14 };
  const plan = (visible: string[]) => chore(s, city, start, { ...view(start), visible }, map, "wood");
  expect(plan([])?.kind).not.toBe("wood");
  for (const kind of ["plant", "flowers", "creation", "pine", "fir"]) {
    c.pieces[id] = { kind, city, made: at, start: kind === "pine" || kind === "fir" ? start : at };
    expect(plan([id])?.kind).not.toBe("wood");
  }
  c.pieces[id].start = at;
  expect(plan([])?.kind).not.toBe("wood");
  expect(plan([id])).toMatchObject({ kind: "wood", plant: id, step: 1 });
  delete c.pieces[id].start;
  expect(plan([id])?.kind).not.toBe("wood");
});

test("伐木按树保存进度，最后一次成功才入包，树桩必须重新长成", () => {
  const { s, c, view } = setup();
  const tree = "a".repeat(24), other = "b".repeat(24);
  const at = start - 150 * minute;
  c.pieces[tree] = { kind: "pine", city, made: at, start: at, cuts: 14 };
  c.pieces[other] = { kind: "fir", city, made: at, start: at };
  const plan = (visible: string[]) => chore(s, city, start, { ...view(start), visible }, map);
  expect(plan([other])).toMatchObject({ plant: other, step: 1 });
  const last = plan([tree, other])!;
  expect(last).toMatchObject({ kind: "wood", step: 15, plant: tree });
  delete c.pieces[tree].start;
  expect(finishChore(s, last, start)).toBe(false);
  expect(load(s)).toBe(0);
  c.pieces[tree].start = at;
  expect(finishChore(s, last, start)).toBe(true);
  expect(finishChore(s, last, start)).toBe(false);
  expect(backpack(s).items).toMatchObject([{ kind: "wood", count: 2 }]);
  const pine = (elapsed: number) => exhibits(s, city, start + elapsed * minute).find(p => p.id === tree);
  expect(c.pieces[tree].cuts).toBeUndefined();
  expect(pine(0)).toMatchObject({ ready: false, regrowing: true, progress: 0 });
  expect(pine(119)?.ready).toBe(false);
  expect(pine(120)?.ready).toBe(true);
});

test("收集到的物资和页面零件共用四格，满载后跨任务卸货，中断或重放不重复入库", () => {
  const { s, c, view } = setup();
  const stage = new StageManager();
  function plan(at: number) {
    stage.renew("resident", s.world.here, at, true, true);
    return stage.current(s, s.world.here, at, { ...map, pasture: { ...view(at), gap: ["top", 300] } }, true)!;
  }
  const seed = plan(start);
  expect(seed).toMatchObject({ job: { op: "forage", kind: "seed" } });
  stage.finish(s, city, start, seed.id, 0, true, 2);
  expect(backpack(s)).toMatchObject({ used: 3, capacity: 4, items: [{ name: "种子" }] });
  expect(stock(s, start)).toEqual([]);
  const later = start + 7000;
  const piece = plan(later);
  expect(piece.op).toBe("take");
  stage.finish(s, city, later, piece.id, 0, true, 1);
  expect(load(s)).toBe(4);
  expect(s.world.shop?.bag).toEqual({});
  expect(stow(s, { type: "goods", kind: "stone", count: 1, at: later })).toBe(false);
  expect(stage.planLocal(s, { ...map, pasture: view(later) }, later, "take")).toBe(false);
  const full = plan(later + 5000);
  expect(full).toMatchObject({ job: { op: "unload" } });
  stage.finish(s, city, later + 5000, full.id, 0, false, 2);
  expect(load(s)).toBe(4);
  expect(stock(s, later)).toEqual([]);
  enterCity(s, "lake", later + minute);
  const at = later + 2 * minute;
  const home = plan(at);
  expect(home).toMatchObject({ job: { op: "unload", city: "lake" } });
  const revision = c.revision;
  stage.finish(s, "lake", at, home.id, 0, true, 2);
  stage.finish(s, "lake", at, home.id, 0, true, 2);
  expect(c.revision).toBe(revision + 1);
  expect(load(s)).toBe(0);
  expect(stock(s, at)).toEqual([{ kind: "seed", name: "种子", count: 3, remaining: 86400000 - (at - start) }]);
  expect(Object.values(s.world.shop!.bag)).toEqual([1]);
});

test("探矿必须击中真实文字或图标，空锤、错误目标和重复回执都不推进工序", () => {
  const { s, c, view } = setup();
  deposit(s, "seed", 3, start);
  const stage = new StageManager();
  const plan = (at: number) => {
    stage.renew("resident", city, at, true, true);
    return stage.current(s, city, at, { ...map, pasture: view(at) }, true)!;
  };
  const roll = vi.spyOn(Math, "random").mockReturnValue(.9);
  try {
    const bare = scene.parse({ ...map, objects: [
      [4, "preview", "edge", "flat", 500, 300, 20, 1],
      [5, "chat", "button", "flat", 500, 300, 20, 20],
      [6, "chat", "digit", "spark", 200, 200, 10, 20],
    ] });
    expect(chore(s, city, start, view(start), bare)).toBeUndefined();
    for (const [i, strike] of [undefined, 1].entries()) {
      const at = start + i * minute;
      const cue = plan(at);
      expect(cue).toMatchObject({job:{ kind:"stone", step:1, trail:3, prospect:{type:"text",found:false} }});
      expect(stage.finish(s, city, at, cue.id, 0, true, 2, strike)).toEqual([]);
      expect(c.batches?.stone).toBeUndefined();
    }
    const later = start + 2 * minute;
    const miss = plan(later);
    expect(stage.finish(s, city, later, miss.id, 0, true, 2, 3)[0].text).toContain("没有矿石");
    expect(c.batches?.stone).toBe(1);
    expect(stage.finish(s, city, later, miss.id, 0, true, 2, 3)).toEqual([]);
    roll.mockReturnValue(0);
    const hit = plan(later + 10_000);
    expect(hit).toMatchObject({ job:{ step:2, trail:1, prospect:{ type:"icon", found:true } } });
    expect(stage.finish(s, city, later + 10_000, hit.id, 0, true, 2, 1)[0].text).toBe("发现矿脉");
    expect(load(s)).toBe(0);
    expect(plan(later + 20_000)).toMatchObject({ job:{ kind:"stone", phase:1, trail:1, step:7 } });
  } finally {
    roll.mockRestore();
  }
});

test("采矿和拓印共用背包，入库前不参与合成，过期物资不会复活", () => {
  const { s, c, next } = setup();
  deposit(s, "seed", 2, start);
  deposit(s, "wood", 2, start);
  c.batches = { stone: 17 };
  const stone = next(start)!;
  expect(stone).toMatchObject({ kind: "stone", step: 18 });
  expect(finishChore(s, stone, start)).toBe(true);
  expect(load(s)).toBe(2);
  expect(stock(s, start).some(p => p.kind === "stone")).toBe(false);
  s.action = "digits";
  s.until = start + minute;
  expect(collect(s, "digits", s.until, start + 1)).toHaveLength(1);
  expect(s.digits).toBe(0);
  expect(stow(s, { type:"goods", kind:"wood", at:start, count:2 })).toBe(false);
  const unload = next(start + 5)!;
  expect(unload.op).toBe("unload");
  expire(s, start + 86400000);
  expect(finishChore(s, unload, start + 86400000)).toBe(false);
  expect(load(s)).toBe(1);
  const retry = next(start + 86400000)!;
  expect(finishChore(s, retry, start + 86400000)).toBe(true);
  expect(stock(s, start + 86400000)).toEqual([]);
  expect(s.digits).toBe(1);
});

test("加工厂有产量加成，最后一道工序才扣料，缺料不发货", () => {
  const { s, c, next } = setup();
  const station = "a".repeat(24);
  c.pieces[station] = { city, made: start, start, kind: "factory" };
  c.batches = { board: 14 };
  deposit(s, "wood", 2, start);
  const last = next(start)!;
  expect(last).toMatchObject({ kind: "board", station, step: 15, total: 15 });
  withdraw(s, start, "wood", "wood");
  expect(finishChore(s, last, start)).toBe(false);
  expect(c.batches.board).toBe(14);
  deposit(s, "wood", 2, start);
  expect(finishChore(s, last, start)).toBe(true);
  expect(stock(s, start)).toMatchObject([{ kind: "wood", count: 1 }, { kind: "board", count: 2 }]);
  expect(c.batches.board).toBe(0);
  expect(next(start + minute)).toBeUndefined();
});

test("每天一项工程，轮流建造并消耗对应材料，水车促进白天生长", () => {
  const { s, c, view } = setup();
  for (const [day, name] of Object.keys(facilities).entries()) {
    const at = start + day * 1440 * minute;
    const design = nextFacility(s);
    expect(design).toBe(name);
    c.lastSown = at;
    c.lastGather = at;
    s.stamina = 90;
    for (const kind of facilities[design].needs) deposit(s, kind, 1, at);
    const job = chore(s, city, at, { ...view(at), gap: ["top", 50] }, map)!;
    expect(job).toMatchObject({ op: "build", kind: name });
    expect(finishChore(s, job, at)).toBe(true);
    expect(stock(s, at)).toHaveLength(0);
    if (name === "pump") {
      const seed = (c.pieces["b".repeat(24)] = { kind: "grass", start: at, made: at, city });
      grow(s, at + minute, false, false, false);
      expect(seed).toMatchObject({ offset: 13800 });
    }
  }
});

test("节前即使仓库满料也不抢建造名额，手上有工作时不派新活", () => {
  const { s, c, view } = setup();
  const at = Date.UTC(2026, 11, 16, 9);
  s.forecastAt = at + 24 * 60 * minute;
  c.lastSown = at;
  for (const kind of facilities.build.needs) deposit(s, kind, 1, at);
  deposit(s, "seed", 2, at);
  expect(chore(s, city, at, { ...view(at), gap: ["top", 50] }, map)).toBeUndefined();
  expect(shift(s, at, { stone: () => ({ id: 1, type: "icon" }) })).toBeUndefined();
  stow(s, { type: "mark", kind: "digits", at, count: 1 });
  for (const action of ["meal", "nap", "christmas"] as const) {
    s.action = action;
    expect(chore(s, city, at, view(at), map)).toBeUndefined();
  }
  s.action = "visit";
  expect(chore(s, city, at, view(at), map)?.op).toBe("unload");
});

test("晴天按需生产，完成工程后留出休闲时间，有三餐、午休，入夜停止户外采集", () => {
  const { s, view } = setup();
  let end = 0,
    working = 0,
    available = 0;
  let job: Chore | undefined;
  const completed = new Set<string>(),
    meals = new Set<number>();
  for (let sec = 0; sec < 16 * 3600; sec += 5) {
    const at = start + sec * 1000;
    preserve(s);
    advance(s, at);
    const hour = new Date(at).getUTCHours();
    if (s.action === "meal") meals.add(hour);
    if (sec === (5 * 60 + 35) * 60) expect(s.action).toBe("nap");
    if (job && sec >= end) {
      if (finishChore(s, job, at)) completed.add(job.op === "shift" ? job.kind : job.op);
      job = undefined;
      end = sec + 10;
    }
    if (!job && sec >= end) {
      job = chore(s, city, at, { ...view(at), gap: ["top", 300] }, map);
      if (job) {
        if (hour >= 19) expect(job).toMatchObject({ op: "shift", trail: undefined });
        end = sec + (job.op === "shift" ? 40 : job.op === "build" ? 25 : 15);
      }
    }
    if (hour >= 19 || ["meal", "nap", "tea"].includes(s.action)) continue;
    available++;
    if (job) working++;
  }
  expect(working * 5).toBeGreaterThan(60 * 60);
  expect(working / available).toBeLessThan(0.5);
  for (const hour of [7, 12, 18]) expect(meals.has(hour)).toBe(true);
  for (const task of ["wood", "stone", "board", "sow", "water", "harvest", "feed", "build"])
    expect(completed.has(task), task).toBe(true);
  expect(completed.has("gear") || completed.has("service")).toBe(false);
  advance(s, start + 16 * 3600 * 1000);
  expect(s.action).toBe("nap");
});
