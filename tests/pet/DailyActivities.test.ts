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
test("空闲的工作时段才安排清点，做满三十秒就结束，两小时内不重复", () => {
  const s = createLife(now, 5);
  s.zone = "UTC";
  s.world.here = "other";
  s.world.journey = { destination: "other", phase: "stay", until: now + 180 * minute };
  s.forecastAt = now + 180 * minute;
  advance(s, now + 5 * minute, undefined, true);
  expect(s.action).toBe("duty");
  const first = now + 30 * minute;
  advance(s, first);
  expect(s).toMatchObject({ action: "work", until: first + 30000, inventoryAt: first });
  enterCity(s, "another", first + 8000);
  expect(s).toMatchObject({ action: "work", until: first + 30000 });
  advance(s, first + 29999);
  expect(s.action).toBe("work");
  advance(s, first + 30000);
  expect(s.action).toBe("duty");
  advance(s, first + 25 * minute);
  expect(s).toMatchObject({ action: "duty", inventoryAt: first });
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

test("采石把各步用时累加，只有交付才计一次，间隔不计入工作时间", () => {
  const s = createLife(now, 1);
  s.action = "duty";
  const a = measureActivities(timer(s, now), [timer(s, now + 11000)], [
    { startedAt: now + 1000, at: now + 4000, progress: "采石", phase: "开凿矿石" },
    { startedAt: now + 8000, at: now + 11000, activity: "采石", phase: "分拣石料" },
  ]);
  expect(a.rows).toMatchObject([
    { activity: "开凿矿石", count: 1, durationMs: 3000 },
    { activity: "采石", count: 0, durationMs: 3000 },
    { activity: "采石", count: 1, durationMs: 3000 },
    { activity: "分拣石料", count: 1, durationMs: 3000 },
  ]);
  expect(currentActivity(a.clock, now + 11000)).toMatchObject({ activity: "巡视工作台", durationMs: 5000 });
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
