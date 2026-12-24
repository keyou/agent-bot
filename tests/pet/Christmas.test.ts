import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { christmasDay, christmasFoods, christmasKinds } from "../../src/pet/Christmas.js";
import { currentActivity, measureActivities, timer, type Change } from "../../src/pet/DailyActivities.js";
import { canProduce, exhibits, preserve } from "../../src/pet/Decor.js";
import { illustration, illustrationKey } from "../../src/pet/Illustrations.js";
import { advance, createLife, describe, minute } from "../../src/pet/Life.js";
import { PetStore } from "../../src/pet/Store.js";
import { conditions, syncWeather, weatherStep } from "../../src/pet/Weather.js";
import { enterCity } from "../../src/pet/World.js";

const day = 1440 * minute;
const start = new Date(2026, 11, 16).getTime();

test("按当地日期开启圣诞工坊，次年重新开放", () => {
  expect(["2026-12-15", "2026-12-16", "2026-12-25", "2026-12-26", "2027-12-16"].map(christmasDay))
    .toEqual([false, true, true, false, true]);
  const now = Date.parse("2026-12-15T17:00:00Z");
  const s = createLife(now, 3);
  s.zone = "Asia/Shanghai";
  expect(describe(s, now).christmas?.day).toBe(16);
  s.zone = "America/New_York";
  expect(describe(s, now).christmas).toBeUndefined();
});

test("连续十天以备节为主，仍然吃饭、午休、照料菜园和正常出工，展品按日收回", () => {
  const s = createLife(start, 3);
  s.world.here = s.world.home = "town";
  s.world.pack = [];
  const minutes = new Map<string, number>();
  const jobs = new Set<string>();
  for (let i = 0; i < 10 * 1440; i++) {
    minutes.set(s.action, (minutes.get(s.action) ?? 0) + 1);
    if (s.action === "christmas") {
      const clock = new Date(s.at).getHours();
      expect(clock).toBeGreaterThanOrEqual(7);
      expect(clock).toBeLessThan(22);
      jobs.add(timer(s, s.at).activity);
    }
    advance(s, start + (i + 1) * minute);
  }
  expect(jobs.size).toBe(32);
  for (const name of ["煮热可可", "分享热可可", "烘焙树桩蛋糕", "分享树桩蛋糕", "准备圣诞烤鸡", "享用圣诞晚餐"])
    expect(jobs.has(name)).toBe(true);
  expect(minutes.get("christmas")).toBeGreaterThan(10 * 7 * 60);
  for (const key of ["duty", "meal", "nap", "tend"]) expect(minutes.get(key)).toBeGreaterThan(0);
  expect(describe(s, s.at).christmas).toBeUndefined();
  const items = exhibits(s, "town", s.at, "all").filter(p => p.type === "object");
  const crafts = items.filter(p => !s.world.cabinet!.pieces[p.id].recipe);
  expect(crafts.map(p => p.kind)).toEqual(christmasKinds);
  expect(items.filter(p => s.world.cabinet!.pieces[p.id].recipe).map(p => p.kind)).toEqual(christmasFoods);
  expect(new Set(crafts.map(p => p.createdDay)).size).toBe(10);
  expect(items.filter(p => p.remaining > 0)).toHaveLength(1);
  for (const piece of items) {
    const drawing = illustration(illustrationKey(piece)!);
    expect(drawing.name).toBe(piece.title);
    expect(drawing.type).toBe("object");
  }
});

test.each(["sun", "snow", "pack"] as const)("圣诞日程按真实活动计时，备节优先且不被等候占满 · %s", mode => {
  const s = createLife(start, 3);
  s.world.here = s.world.home = "town";
  s.world.pack = mode === "pack" ? [{ type: "mark", kind: "digits", count: 1, at: start }] : [];
  s.sky = mode === "snow" ? "snow" : "sun";
  s.forecastAt = start + 2 * day;
  preserve(s);
  advance(s, start);
  const changes: Change[] = [];
  const initial = timer(s, start);
  const busy = start + (7 * 60 + 20) * minute;
  const events = advance(s, start + day, at => changes.push(timer(s, at)), at => at >= busy && at < busy + minute);
  const { rows, clock } = measureActivities(initial, [...changes, timer(s, start + day)], events);
  rows.push(currentActivity(clock, start + day));
  const elapsed = (name: string) => rows.filter(r => r.activity === name).reduce((n, r) => n + r.durationMs, 0) / minute;
  expect(elapsed("巡视工作台")).toBeLessThanOrEqual(7 * 4.5);
  expect(elapsed("吃饭")).toBe(45);
  expect(elapsed("享用圣诞晚餐")).toBe(30);
  expect(elapsed("睡觉")).toBeGreaterThanOrEqual(8 * 60);
  expect(elapsed("准备圣诞烤鸡")).toBe(50);
  expect(elapsed("烘焙树桩蛋糕")).toBe(40);
  expect(elapsed("陪伴")).toBeLessThan(2.5 * 60);
  const festive = new Set(events.filter(ev => ev.kind === "christmas").map(ev => ev.activity));
  const preparation = rows.filter(r => festive.has(r.activity) && !/分享|享用/.test(r.activity));
  expect(preparation.reduce((n, r) => n + r.durationMs, 0)).toBeGreaterThan(8 * 60 * minute);
  expect(rows.reduce((n, r) => n + r.durationMs, 0)).toBe(day);
  expect(rows.some(r => /齿轮|拓印|印章|探险/.test(r.activity))).toBe(false);
  if (mode === "pack") expect(s.world.pack).toHaveLength(1);
});

test("工作台工程分两天完成，休息时不赶工，节后自动收起", () => {
  const s = createLife(start, 3);
  s.world.here = s.world.home = "town";
  const completed = [];
  for (let i = 0; i < 3 * 288; i++) {
    const before = s.decorations?.done ?? 0;
    const events = advance(s, s.at + 5 * minute);
    if (!s.decorations || before === s.decorations.done) continue;
    expect(s.decorations.done).toBe(before + 1);
    expect(events.some(e => e.kind === "christmas")).toBe(true);
    completed.push(s.at - s.decorations.since);
  }
  expect(completed).toHaveLength(20);
  expect(completed.filter(t => t < day)).toHaveLength(10);
  expect(completed[19]).toBeGreaterThanOrEqual(2 * day);
  expect(completed[19]).toBeLessThan(2 * day + 2 * 60 * minute);
  expect(describe(s, s.at).christmas?.decorations?.parts)
    .toEqual({ lights: 1, composer: 1, rails: 1, buttons: 1, sprigs: 1, star: 1 });
  expect(describe(s, start + 10 * day).christmas).toBeUndefined();
  expect(describe(s, new Date(2027, 11, 16).getTime()).christmas?.decorations?.done).toBe(0);
});

test("关闭装扮立即停工，跨任务、重启保留已装部分，重开不追补关停的时长", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-trim-"));
  let at = start;
  let store = new PetStore(dir, at, () => at);
  try {
    const s = store.profile.life;
    expect(store.profile.prefs.showDecorations).toBe(false);
    expect(describe(s, at).christmas?.decorations).toBeUndefined();
    expect(s.decorations?.paused).toBe(at);
    store.updateSettings({ showDecorations: true });
    for (let i=0; i<288 && (s.christmas?.install !== 2 || s.action !== "christmas"); i++) {
      at += 5 * minute;
      advance(s, at);
    }
    expect(s.christmas?.install).toBe(2);
    expect(s.decorations?.done).toBe(2);
    enterCity(s, "other", at);
    const since = s.decorations!.since;
    store.updateSettings({ showDecorations: false });
    expect(s.action).toBe("home");
    store.close();
    at += day;
    store = new PetStore(dir, at, () => at);
    expect(store.profile.prefs.showDecorations).toBe(false);
    const saved = store.profile.life;
    const events = advance(saved, at);
    expect(events.some(e => e.activity === "悬挂顶栏彩灯")).toBe(false);
    expect(saved.decorations?.done).toBe(2);
    expect(describe(saved, at).christmas?.decorations).toBeUndefined();
    store.updateSettings({ showDecorations: true });
    expect(saved.decorations?.since).toBe(since + day);
    expect(describe(saved, at).christmas?.decorations?.parts.lights).toBe(.25);
  } finally {
    store.close();
    rmSync(dir, {recursive:true,force:true});
  }
});

test("雪天在家开工，重启保留工序、计时和画稿，完成后不重复入库", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-christmas-"));
  const at = start + 8 * 60 * minute;
  let store = new PetStore(dir, at);
  try {
    const s = store.profile.life;
    s.sky = "snow";
    s.forecastAt = at + day;
    s.world.here = "town";
    preserve(s);
    const t = at + 5 * minute;
    store.save(advance(s, t), [timer(s, t)]);
    const job = describe(s, t).christmas!.job!;
    expect(job).toMatchObject({ activity: "制作圣诞树", half: 1 });
    expect(store.canvas(job.id)?.name).toBe(job.title);
    store.close();
    store = new PetStore(dir, t + 15 * minute);
    const saved = store.profile.life;
    expect(describe(saved, t + 15 * minute).christmas!.job?.half).toBe(2);
    const end = saved.until;
    store.save(advance(saved, end), [timer(saved, end)]);
    expect(canProduce(saved, "object", end)).toBe(false);
    expect(advance(saved, end)).toEqual([]);
    expect(store.achievements().rows).toContainEqual(expect.objectContaining({
      activity: "制作圣诞树", count: 1, durationMs: 25 * minute,
    }));
    expect(exhibits(saved, "town", end, "active").filter(p => p.kind === "yuleTree")).toHaveLength(1);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("已有制品时只布置，不绕过每日上限，也不打断忙碌和休息", () => {
  const at = start + 11 * 60 * minute;
  const s = createLife(at, 1);
  s.winter = { depth: 40, figure: { size: 100, built: at } };
  s.sky = "snow";
  s.forecastAt = at + day;
  advance(s, at + 5 * minute);
  expect(describe(s, s.at).christmas?.job?.making).toBe(false);
  advance(s, s.until);
  expect(exhibits(s, "town", s.at, "all")).toHaveLength(0);
  const busy = createLife(at, 5);
  advance(busy, busy.until, undefined, true);
  expect(busy.action).not.toBe("christmas");
  const tired = createLife(at, 5);
  tired.energy = 10;
  advance(tired, tired.until);
  expect(tired.action).toBe("nap");
});

test("跟随用户到其他任务也能备节，切换任务不重置手里的工作", () => {
  const at = start + 8 * 60 * minute;
  const s = createLife(at, 1);
  s.world.home = "home";
  enterCity(s, "one", at);
  advance(s, at + 5 * minute);
  expect(s.action).toBe("christmas");
  const end = s.until;
  enterCity(s, "two", at + 15 * minute);
  expect(s.until).toBe(end);
  expect(advance(s, end).filter(e => e.kind === "christmas")).toHaveLength(1);
  expect(exhibits(s, "two", end, "active").filter(p => p.kind === "yuleTree")).toHaveLength(1);
  enterCity(s, "home", end);
  expect(s.action).toBe("christmas");
  expect(s.away).toBe(false);
});

test("只提高节期模拟降雪，保留午间差异、雪后多云和实况优先", () => {
  function next(t: number) {
    const s = createLife(t, 4);
    s.sky = "cloud";
    s.forecastAt = t;
    s.winter = { depth: 0, spell: { wet: false, until: t + day } };
    weatherStep(s, t, () => 0.45);
    return s;
  }
  const at = start + 8 * 60 * minute;
  const snow = next(at);
  expect(snow.sky).toBe("snow");
  expect(next(at - day).sky).not.toBe("snow");
  expect(next(at + 5 * 60 * minute).sky).not.toBe("snow");
  weatherStep(snow, snow.forecastAt, () => 0);
  expect(snow.sky).toBe("cloud");
  snow.climate = { location: { name: "上海", latitude: 31, longitude: 121 }, next: at };
  syncWeather(snow, at, { zone: "Asia/Shanghai", code: 0, degrees: 12, feels: 11, wind: 1,
    observed: at, daylight: true, sunrise: [], sunset: [] });
  weatherStep(snow, at + 5 * minute, () => 0);
  expect(conditions(snow, at + 5 * minute).source).toBe("live");
  expect(snow.sky).toBe("sun");
});
