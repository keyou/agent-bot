import { expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Companion } from "../../src/pet/Companion.js";
import { currentActivity, measureActivities, timer } from "../../src/pet/DailyActivities.js";
import { advance, createLife, minute } from "../../src/pet/Life.js";
import { PetStore } from "../../src/pet/Store.js";
import { enterCity } from "../../src/pet/World.js";

const now = Date.UTC(2026, 11, 14, 10);
test("同页切任务、后台刷新和重复心跳都不算旅行，只有跨页接管才记一次", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-pages-"));
  let at = now;
  const pet = new Companion(dir, () => at);
  const tick = (page: string, city: string, focus = true, claim = false) =>
    pet.request({ op: "tick", page, active: focus, focus, enter: true, claim, pace: 0, zone: "UTC" }, { city });
  try {
    await tick("window-A", "a");
    expect(await tick("window-A", "b")).toMatchObject({
      life: { trips: 0, away: false, world: { home: "a", here: "b" } },
    });
    expect(await tick("window-B", "b", true, true)).toMatchObject({ presence: { resident: false } });
    at += 900;
    expect(await tick("window-B", "b")).toMatchObject({ presence: { resident: true }, life: { trips: 1 } });
    await tick("window-A", "a", false);
    await tick("window-B", "a");
    await pet.request({ op: "release", page: "window-B" });
    await tick("window-A", "a", false, true);
    expect(await pet.request({ op: "achievements" })).toMatchObject({ rows: [{ activity: "跨页旅行", count: 1 }] });
    expect(await tick("window-A", "b")).toMatchObject({ life: { trips: 2 } });
  } finally {
    pet.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("旧档中的旅程和异地定时器失效，历史记录和菜园仍然保留", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-old-trip-"));
  let store = new PetStore(dir, now);
  try {
    const s = store.profile.life;
    Object.assign(s.world, { home: "a", here: "b", journey: { phase: "stay", until: now + 900000 }, nextTrip: now });
    Object.assign(s, { action: "camp", trips: 3, away: true, paused: { action: "travel", remaining: 25 } });
    store.save();
    store.close();
    store = new PetStore(dir, now);
    const saved = store.profile.life;
    expect(saved).toMatchObject({ action: "nap", trips: 3, away: false, yard: s.yard });
    expect(saved.paused).toBeUndefined();
    expect(saved.world).not.toHaveProperty("journey");
    expect(saved.world).not.toHaveProperty("nextTrip");
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("空闲的工作时段才安排清点，做满三十秒就结束，两小时内不重复", () => {
  const s = createLife(now, 5);
  s.zone = "UTC";
  s.world.here = "other";
  s.world.retrySearch = now + 180 * minute;
  s.yard.beds[1].plant!.lastWater = now;
  s.forecastAt = now + 180 * minute;
  advance(s, now + 5 * minute, undefined, true);
  expect(s.inventoryAt).toBeUndefined();
  const first = now + 10 * minute;
  advance(s, first);
  expect(s).toMatchObject({ action: "work", until: first + 30000, inventoryAt: first });
  enterCity(s, "another", first + 8000);
  expect(s).toMatchObject({ action: "work", until: first + 30000 });
  advance(s, first + 29999);
  expect(s.action).toBe("work");
  advance(s, first + 30000);
  expect(s.action).toBe("duty");
  expect(s.until).toBe(first + 5 * minute);
  advance(s, first + 5 * minute);
  expect(s.action).not.toBe("duty");
  advance(s, first + 115 * minute);
  expect(s.inventoryAt).toBe(first);
});

test("清点跨重启按真实截止时间结算一次，不从查询或回执次数推算", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-timer-"));
  let at = now;
  const store = new PetStore(dir, now);
  Object.assign(store.profile.life, { zone: "UTC", action: "work", until: now + 30000 });
  store.save();
  store.close();
  let pet = new Companion(dir, () => at);
  try {
    at += 12000;
    const request = { op: "achievements" };
    const open = await pet.request(request);
    expect(open).toMatchObject({ rows: [], current: { activity: "清点物资", count: 1, durationMs: 12000 } });
    expect(await pet.request(request)).toEqual(open);
    expect(await pet.request({ op: "nature", kind: "flowers" })).toMatchObject({ shelf: { exhibits: [] } });
    pet.close();
    at += 30000;
    pet = new Companion(dir, () => at);
    expect(await pet.request(request)).toMatchObject({
      rows: [{ activity: "清点物资", count: 1, durationMs: 30000 }],
      current: { activity: "巡视工作台", durationMs: 12000 },
    });
  } finally {
    pet.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("工序用时只计入具体步骤，批次只计交付次数，间隔留给巡视", () => {
  const s = createLife(now, 1);
  s.action = "duty";
  const a = measureActivities(timer(s, now), [timer(s, now + 11000)], [
    { startedAt: now + 1000, at: now + 4000, progress: "采石", phase: "开凿矿石" },
    { startedAt: now + 8000, at: now + 11000, activity: "采石", phase: "分拣石料" },
  ]);
  expect(a.rows).toMatchObject([
    { activity: "开凿矿石", count: 1, durationMs: 3000 },
    { activity: "分拣石料", count: 1, durationMs: 3000 },
    { activity: "采石", count: 1, durationMs: 0 },
  ]);
  expect(currentActivity(a.clock, now + 11000)).toMatchObject({ activity: "巡视工作台", durationMs: 5000 });
});

test("探险最后一步和结束一起上报，连续回执只占用一次时长", () => {
  const first = measureActivities({ activity:"外出探险", since:now }, [], [
    { startedAt:now+1000, at:now+5000, activity:"登山" },
  ]);
  const last = measureActivities(first.clock, [{activity:"整理背包", since:now+10000}], [
    {startedAt:now+4000, at:now+10000, activity:"种树"},
    {at:now+10000, activity:"外出探险"},
  ]);
  expect([...first.rows,...last.rows].reduce((sum,v) => sum+v.durationMs, 0)).toBe(10000);
  expect(last.rows.find(r => r.activity==="外出探险")).toMatchObject({ count:1, durationMs:1000 });
});

test("按交接时刻拆分采收和喂养，跨日也不把同一段时间计入巡视", () => {
  const midnight = Date.UTC(2026,11,17);
  const a = measureActivities({ activity:"巡视工作台", zone:"UTC", since:midnight-8000 },
    [{activity:"巡视工作台", zone:"UTC", since:midnight+9000}], [
      { startedAt:midnight-7000, splitAt:midnight-1000, at:midnight+7000, activity:["采收","喂养动物"] },
    ]);
  const rows = [...a.rows, currentActivity(a.clock,midnight+9000)];
  expect(rows.filter(r => r.activity==="采收").map(r=>r.durationMs)).toEqual([6000]);
  expect(rows.filter(r => r.activity==="喂养动物").map(r=>r.durationMs)).toEqual([1000,7000]);
  expect(rows.reduce((sum,r)=>sum+r.durationMs,0)).toBe(17000);
});

test("夏令时结束日睡眠跨过当地午夜，不把回拨的一小时丢掉", () => {
  const s = createLife(now, 1);
  s.zone = "America/New_York";
  s.action = "nap";
  const from = Date.UTC(2026, 10, 1, 3, 30);
  const to = Date.UTC(2026, 10, 1, 8);
  const active = timer(s, from);
  s.action = "home";
  const { rows } = measureActivities(active, [timer(s, to)], [{ at: to, activity: "睡觉" }]);
  expect(rows).toEqual([
    { date: "2026-10-31", activity: "睡觉", count: 1, durationMs: 30 * minute },
    { date: "2026-11-01", activity: "睡觉", count: 1, durationMs: 240 * minute },
  ]);
});

test("只有当前窗口能记录独立表演，重发同一回执不重复累计", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-performance-"));
  let at = now;
  const pet = new Companion(dir, () => at);
  try {
    const page = "current-page";
    const context = { city: "valley" };
    await pet.request({ op: "tick", page, active: true, zone: "UTC" }, context);
    const show = { op: "show", name: "hook", durationMs: 3456, sequence: 1, page };
    at += 4000;
    await pet.request({ ...show, page: "second-page" }, context);
    await pet.request(show, context);
    await pet.request(show, context);
    await expect(pet.request({ ...show, name: "arbitrary" }, context)).rejects.toThrow();
    expect(await pet.request({ op: "achievements" })).toMatchObject({
      rows: [{ activity: "飞钩攀岩", durationMs: 3456, count: 1 }],
      current: { durationMs: 544 },
    });
  } finally {
    pet.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
