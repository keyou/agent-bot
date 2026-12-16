import { expect, test } from "vitest";
import { activityPlan, dailyReserve, fieldSteps, issueMaterials, requestMaterials } from "../../src/pet/ActivityPlan.js";
import { finishChristmas, workshopTask } from "../../src/pet/Christmas.js";
import { advance, createLife, describe, minute } from "../../src/pet/Life.js";
import { deposit, stock, withdraw } from "../../src/pet/Supplies.js";

const now = Date.parse("2026-12-16T08:00:00+08:00");
function setup(index: number, making = true) {
  const s = createLife(now, 3);
  s.action = "christmas";
  s.zone = "Asia/Singapore";
  s.christmas = { date:"2026-12-16", count:0, started:now, index, making, resumeAt:now };
  s.until = now + 25 * minute;
  return Object.assign(s, { christmas: s.christmas });
}
test("包装礼物依次领料、裁纸、折角、写卡片、打结和收工，读进度不扣料", () => {
  const s = setup(7);
  const job = workshopTask(s, now);
  s.christmas.order = requestMaterials(s, job, now);
  const steps = new Map<number, string>();
  for (let t = now; t < s.until; t += 5000) {
    const p = activityPlan(s, job, t)!;
    expect(p.progress).toBeGreaterThanOrEqual(0);
    expect(p.progress).toBeLessThan(1);
    steps.set(p.stage, p.op);
  }
  expect([...steps.values()]).toEqual(["check", "fetch", "carry", "fetch", "measure", "cut",
    "fold", "fit", "fold", "fit", "note", "tie", "inspect", "pack", "tidy"]);
  expect(s.christmas.order?.paid).toBeUndefined();
  expect(issueMaterials(s, job, now)).toBe(false);
  expect(issueMaterials(s, job, now + 5 * minute)).toBe(true);
  expect(s.christmas.reserve).toBe(dailyReserve - 2);
  const resumed = structuredClone(s);
  expect(issueMaterials(resumed, job, now + 10 * minute)).toBe(true);
  expect(resumed).toEqual(s);
  finishChristmas(resumed, resumed.until);
  expect(finishChristmas(resumed, resumed.until)).toBeUndefined();
  expect(resumed.christmas.parcels).toBe(1);
  expect(resumed.christmas.reserve).toBe(dailyReserve - 2);
});

test("原料按实际用量领用，库存充足时不扣备用材料，重复原料也按份数计算", () => {
  const s = setup(5);
  deposit(s, "grass", 3, now);
  deposit(s, "herb", 1, now);
  const job = workshopTask(s, now);
  s.christmas.order = requestMaterials(s, job, now);
  expect(s.christmas.order?.missing).toEqual([]);
  expect(issueMaterials(s, job, now + 5 * minute)).toBe(true);
  expect(stock(s, now + 5 * minute)).toMatchObject([{kind:"grass", count:1}]);
  expect(s.christmas.reserve).toBe(dailyReserve);
});

test("出发后库存被用掉，或今日补给不足时，不能扣部分材料或产生成品", () => {
  for (const taken of [true, false]) {
    const s = setup(9);
    deposit(s, "wood", 2, now);
    s.christmas.order = requestMaterials(s, workshopTask(s, now), now);
    if (taken) withdraw(s, now, "wood");
    else s.christmas.reserve = 0;
    const before = structuredClone(s);
    expect(finishChristmas(s, s.until)).toBeUndefined();
    expect(s).toEqual(before);
  }
});

test("雪橇先准备货物，已有礼盒时直接分批搬运，交付后用掉一批", () => {
  const s = setup(9, false);
  const job = workshopTask(s, now);
  expect(requestMaterials(s, job, now)?.missing).toEqual(["wood","grass"]);
  s.christmas.parcels = 1;
  expect(requestMaterials(s, job, now)).toBeUndefined();
  const loads = new Set<number>();
  for (let t = now; t < s.until; t += 10000) {
    const p = activityPlan(s, job, t)!;
    if (p.op === "load") {
      expect(p.station).toBe("sleigh");
      loads.add(p.unit!);
    }
  }
  expect([...loads]).toEqual([1, 2, 3]);
  finishChristmas(s, s.until);
  expect(s.christmas.parcels).toBe(0);
});

test("开工到成品只扣一次原料，刷新、重启和五分钟模拟推进使用同一时间线", () => {
  const s = createLife(now, 27);
  s.zone = "Asia/Singapore";
  s.sky = "snow";
  s.forecastAt = now + 3_600_000;
  deposit(s, "wood", 1, now);
  advance(s, now + 5 * minute);
  expect(s.christmas?.order?.missing).toEqual(["herb"]);
  expect(describe(s, now + 7 * minute).plan).toMatchObject({station:"supply", op:"fetch"});
  advance(s, now + 10 * minute);
  expect(stock(s, now + 10 * minute)).toEqual([]);
  const copy = JSON.parse(JSON.stringify(s));
  const end = s.until;
  for (let t = now + 11 * minute; t < end; t += minute) advance(s, t);
  expect(describe(copy, end - 1).plan).toEqual(describe(s, end - 1).plan);
  advance(copy, end);
  advance(s, end);
  expect(copy.christmas?.reserve).toBe(dailyReserve - 1);
  expect(s.world.cabinet?.pieces).toEqual(copy.world.cabinet?.pieces);
});

test("菜园和可见田地使用相同顺序，逐块翻土、播种、浇水再复查", () => {
  const s = createLife(now, 27);
  s.began = now;
  s.until = now + 15 * minute;
  s.action = "tend";
  s.fieldJob = { action:"sow", plot:1 };
  const phases = new Map<number, string>();
  for (let t=now; t<s.until; t+=5000) {
    const p = activityPlan(s, undefined, t)!;
    expect(p.plot).toBe(1);
    phases.set(p.stage,p.op);
  }
  const steps = fieldSteps("sow")!;
  expect(steps.map(s => s.op)).toEqual([...phases.values()]);
  expect(steps.map(s => s.op)).toEqual(["fetch","inspect",...Array(3).fill(["dig","sow","water"]).flat(),"inspect","tidy"]);
  expect(steps.reduce((sum, v) => sum+v.seconds, 0)).toBe(55);
});
