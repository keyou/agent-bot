import { expect, test } from "vitest";
import { advance, createLife, describe, minute } from "../../src/pet/Life.js";
import { conditions, weatherStep } from "../../src/pet/Weather.js";
import { advanceStep, exploreNearby, program } from "../../src/pet/Expedition.js";

const now = new Date(2026, 11, 13, 10).getTime();
test("模拟晨雾跟随当地时间，逐渐散去，到九点不用等下一个五分钟步进", () => {
  const at = Date.parse("2026-12-14T00:37:14Z");
  const end = Date.parse("2026-12-14T01:00:00Z");
  const s = createLife(at, 3);
  Object.assign(s, { zone: "Asia/Shanghai", forecastAt: at, action: "icons", until: end + 10 * minute });
  weatherStep(s, at, () => 0.7);
  advance(s, at);
  expect(s.forecastAt).toBe(end);
  expect(describe(s, at)).toMatchObject({ sky: "fog", action: "shelter", weather: { fogDensity: 1 } });
  advance(s, end - 3 * minute);
  expect(conditions(s, end - 3 * minute).fogDensity).toBeCloseTo(0.2);
  advance(s, end);
  expect(describe(s, end)).toMatchObject({ sky: "sun", action: "icons" });
  expect(conditions(s, end).shelter).toBeUndefined();
});

test("读入午后旧存档或切换时区时立即纠正模拟雾，后续也不会再起雾", () => {
  const at = Date.parse("2026-12-14T06:30:00Z");
  const s = createLife(at, 11);
  Object.assign(s, { zone: "UTC", sky: "fog", forecastAt: at + 60 * minute });
  advance(s, at);
  expect(s.sky).toBe("fog");
  s.zone = "Asia/Shanghai";
  advance(s, at);
  expect(describe(s, at)).toMatchObject({ sky: "sun", weather: { source: "simulated", clock: { time: "14:30" } } });
  for (let i = 0; i < 100; i++) {
    s.sky = "sun";
    s.forecastAt = at;
    weatherStep(s, at, () => i / 100);
    expect(["sun", "cloud"]).toContain(s.sky);
  }
});

test("干燥期跨存档保留，多云不会反复下雨，转湿后才可能降水", () => {
  const at = Date.UTC(2026, 6, 12, 14);
  const s = createLife(at, 0);
  s.zone = "UTC";
  s.sky = "cloud";
  s.forecastAt = at;
  weatherStep(s, at, () => 0.8);
  const restored = structuredClone(s);
  const until = restored.winter!.spell!.until;
  expect(until - at).toBeGreaterThanOrEqual(24 * 60 * minute);
  while (restored.forecastAt < until) {
    weatherStep(restored, restored.forecastAt, () => 0.1);
    expect(restored.sky).toBe("cloud");
  }
  weatherStep(restored, restored.forecastAt, () => 0.1);
  expect(restored.sky).toBe("rain");
});

test("夏日下午先聚云再下阵雨，冬季夜间更易下雪，雨雪不会直接互换", () => {
  const sky = (month: number, hour: number, roll: number) => {
    const at = Date.UTC(2026, month - 1, 13, hour);
    const s = createLife(at, 0);
    s.zone = "UTC";
    s.forecastAt = at;
    weatherStep(s, at, () => 0.2);
    expect(s.sky).toBe("cloud");
    weatherStep(s, s.forecastAt, () => roll);
    const result = s.sky;
    weatherStep(s, s.forecastAt, () => 0);
    if (result === "snow" || result === "rain") expect(s.sky).toBe("cloud");
    return result;
  };
  expect(sky(7, 14, 0.45)).toBe("rain");
  expect(sky(7, 9, 0.45)).toBe("cloud");
  expect(sky(12, 21, 0.2)).toBe("snow");
  expect(sky(12, 12, 0.2)).toBe("rain");
});

test("下雪暂停采集，积雪充足时只短暂堆一次雪人，雪停后继续原来的任务", () => {
  const s = createLife(now, 3);
  Object.assign(s, { action: "icons", until: now + 25 * minute, sky: "snow", forecastAt: now + 90 * minute });
  advance(s, now);
  expect(describe(s, now)).toMatchObject({ action: "shelter", label: "裹着棉衣看雪", paused: {action: "icons"} });
  expect(exploreNearby(s, now)).toBe(false);
  const log = advance(s, now + 45 * minute);
  expect(log.filter(event => event.kind === "snowman")).toHaveLength(1);
  expect(log.some(event => event.text.includes("雨点"))).toBe(false);
  expect(s.action).toBe("shelter");
  s.sky = "cloud";
  advance(s, now + 45 * minute);
  expect(s.winter!.depth).toBeGreaterThan(0);
  expect(s.action).toBe("icons");
  expect(s.until).toBe(now + 70 * minute);
});
test("积雪后堆雪人，雪停先转多云，晴天化雪，雪人比浮雪留得更久", () => {
  const s = createLife(now, 123);
  s.sky = "snow";
  s.until = now + 10 * minute;
  s.forecastAt = now + 30 * minute;
  s.world.here = "home";
  expect(advance(s, now + 10 * minute)).toEqual([]);
  expect(s.action).toBe("snowman");
  const events = advance(s, now + 15 * minute);
  expect(events.filter((e) => e.kind === "snowman")).toHaveLength(1);
  expect(advance(s, now + 15 * minute)).toEqual([]);
  const saved = structuredClone(s);
  expect(describe(saved, saved.at).weather.snowman).toBe(100);
  saved.world.here = "away";
  expect(describe(saved, saved.at).weather.snowman).toBe(0);
  advance(s, now + 30 * minute);
  expect(s.sky).toBe("cloud");
  expect(s.winter!.depth).toBeGreaterThan(0);
  const next = s.forecastAt;
  advance(s, next);
  expect(s.sky).toBe("sun");
  s.forecastAt = next + 100 * minute;
  advance(s, next + 25 * minute);
  expect(s.winter!.depth).toBe(0);
  expect(s.winter!.figure?.size).toBeGreaterThan(0);
  const thaw = advance(s, next + 90 * minute);
  expect(thaw.filter((e) => e.kind === "thaw")).toHaveLength(1);
  expect(s.winter!.figure).toBeUndefined();
});
test("夜里的晴空不会让积雪消失，白天雨过天晴有短暂的彩虹", () => {
  const s = createLife(now, 13);
  const night = now + 10 * 60 * minute;
  s.forecastAt = night + minute;
  s.winter = { depth: 70 };
  weatherStep(s, night, () => 0.1);
  expect(conditions(s, night)).toMatchObject({ snow: 70, night: true, thaw: false });
  s.sky = "rain";
  const morning = now + 24 * 60 * minute;
  weatherStep(s, morning, () => 0.1);
  expect(s.sky).toBe("cloud");
  expect(conditions(s, morning)).toMatchObject({ night: false, rainbow: false, snow: 52 });
  const clearAt = s.forecastAt;
  weatherStep(s, clearAt, () => 0.1);
  expect(conditions(s, clearAt).rainbow).toBe(true);
  expect(conditions(s, clearAt + 13 * minute).rainbow).toBe(false);
});
test("雨停时立即离开避雨点，登顶和写生到站才留下记录", () => {
  const s = createLife(now, 0);
  s.sky = "rain";
  s.forecastAt = now + 10 * minute;
  advance(s, now + 5 * minute);
  expect(s.action).toBe("shelter");
  advance(s, now + 10 * minute);
  expect(s.action).not.toBe("shelter");
  s.action = "home";
  const calls = program.parse(["pack", "summit", "sketch", "return"]);
  expect(exploreNearby(s, s.at, calls)).toBe(true);
  const until = s.until;
  const facts = calls.flatMap((actual, index) => advanceStep(s, s.at, undefined, { actual, index, until }));
  expect(facts.at(-1)?.text).toContain("云梯峰");
  expect(s.world.walks).toBe(1);
});
