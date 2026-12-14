import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, expect, test, vi } from "vitest";
import { classify, fresh, openMeteo, type Reading, type WeatherSource } from "../../src/pet/Climate.js";
import { Companion } from "../../src/pet/Companion.js";
import { advance, createLife, describe, minute } from "../../src/pet/Life.js";
import { localTime } from "../../src/pet/LocalTime.js";
import { conditions, syncWeather } from "../../src/pet/Weather.js";

const at = Date.UTC(2026, 11, 13, 2);
const place = { name: "仅本地可见", latitude: 31.21391, longitude: 121.468 };
function reading(code = 61, observed = at): Reading {
  return {
    zone: "Asia/Shanghai",
    code,
    degrees: 4,
    feels: 2,
    wind: 21,
    observed,
    daylight: true,
    sunrise: [at - 195 * minute],
    sunset: [at + 412 * minute],
  };
}
const tick = { op: "tick", active: true, zone: "UTC" };
const select = { op: "climate", location: place };
const clean: (() => void)[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const dispose of clean.splice(0)) dispose();
});
function fixture(source: WeatherSource = { search: async () => [], read: async () => reading() }) {
  const dir = mkdtempSync(join(tmpdir(), "pet-sky-"));
  let now = at;
  const open = () => new Companion(dir, () => now, source);
  let brain = open();
  clean.push(() => {
    brain.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return {
    call: (body: unknown) => brain.request(body),
    move: (minutes: number) => (now = at + minute * minutes),
    reopen: () => {
      brain.close();
      brain = open();
    },
  };
}
test("the resident clock follows the browser through midnight and DST without changing elapsed time", async () => {
  expect(localTime(Date.parse("2026-03-08T06:59Z"), "America/New_York").time).toBe("01:59");
  expect(localTime(Date.parse("2026-03-08T07:00Z"), "America/New_York").time).toBe("03:00");
  const read = vi.fn(async () => reading());
  const p = fixture({ search: async () => [], read });
  expect(await p.call(tick)).toMatchObject({
    life: { action: "nap", weather: { source: "simulated", clock: { time: "02:00" } } },
  });
  expect(await p.call({ ...tick, zone: "Asia/Tokyo" })).toMatchObject({
    life: { action: "tend", weather: { clock: { time: "11:00" } } },
  });
  expect(await p.call({ ...tick, zone: "not a zone" })).toMatchObject({
    life: { weather: { clock: { time: "11:00" } } },
  });
  expect(read).not.toHaveBeenCalled();
});
test("breakfast, lunch, tea, music and sleep are real activities and do not restart on every poll", () => {
  for (const [hour, action] of [
    [7, "meal"],
    [12, "meal"],
    [15, "tea"],
    [18, "meal"],
    [21.5, "music"],
    [23, "nap"],
  ] as const) {
    const now = at + (hour - 10) * 60 * minute;
    const s = createLife(now, 123);
    s.zone = "Asia/Shanghai";
    advance(s, now);
    expect(s.action).toBe(action);
    const deadline = s.until;
    advance(s, now + minute);
    expect(s.until).toBe(deadline);
    advance(s, deadline);
    if (action !== "nap") expect(s.action).not.toBe(action);
  }
});
test("a selected city drives shelter and the garden, and clearing it restores the resident time zone", async () => {
  const read = vi.fn(async () => reading(95));
  const p = fixture({ search: async () => [], read });
  await p.call(tick);
  const result = await p.call(select);
  expect(result).toMatchObject({
    climate: { name: place.name },
    life: {
      action: "shelter",
      sky: "rain",
      weather: {
        source: "live",
        storm: true,
        feels: 2,
        clock: { time: "10:00" },
        sunrise: "06:45",
        sunset: "16:52",
      },
      yard: { beds: expect.arrayContaining([expect.objectContaining({ crop: "tomato", drinks: 1 })]) },
    },
  });
  expect(read.mock.calls[0]).toMatchObject([{ latitude: 31.2, longitude: 121.5 }, expect.anything()]);
  expect(JSON.stringify(result)).not.toContain("latitude");
  p.reopen();
  expect(await p.call(tick)).toMatchObject({ life: { action: "shelter", weather: { source: "live" } } });
  expect(read).toHaveBeenCalledTimes(1);
  expect(await p.call({ op: "climate", location: null })).toMatchObject({
    climate: null,
    life: { action: "nap", weather: { source: "simulated", clock: { time: "02:00" } } },
  });
  p.move(60);
  await p.call(tick);
  expect(read).toHaveBeenCalledTimes(1);
});
test("a failed refresh retries after five minutes, drops stale weather and coalesces heartbeats", async () => {
  const read = vi
    .fn<WeatherSource["read"]>()
    .mockResolvedValueOnce(reading())
    .mockRejectedValue(new Error("offline"));
  const p = fixture({ search: async () => [], read });
  await p.call(select);
  p.move(20);
  await Promise.all([p.call(tick), p.call(tick)]);
  expect(await p.call(tick)).toMatchObject({
    climate: { failed: true },
    life: { weather: { source: "cache", degrees: 4 } },
  });
  expect(read).toHaveBeenCalledTimes(2);
  p.move(24);
  await p.call(tick);
  expect(read).toHaveBeenCalledTimes(2);
  p.move(25);
  await p.call(tick);
  expect(read).toHaveBeenCalledTimes(3);
  p.move(92);
  expect(await p.call(tick)).toMatchObject({ life: { weather: { source: "simulated" } } });
  read.mockResolvedValueOnce(reading(0, p.move(100)));
  await p.call(tick);
  expect(await p.call(tick)).toMatchObject({ life: { sky: "sun", weather: { source: "live" } } });
});
test("a delayed reply cannot revive a location after disconnect", async () => {
  let finish!: (v: Reading) => void;
  const pending = new Promise<Reading>((resolve) => {
    finish = resolve;
  });
  const p = fixture({ search: async () => [], read: async () => pending });
  const stale = p.call(select);
  await p.call({ op: "climate", location: null });
  finish(reading(73));
  expect(await stale).toMatchObject({ climate: null, life: { weather: { source: "simulated" } } });
});
test.each([
  [45, {}, "fog"],
  [95, {}, "rain"],
  [0, { wind: 40 }, "wind"],
  [0, { feels: 31 }, "heat"],
  [0, { feels: -2 }, "cold"],
] as const)("恶劣天气时暂停外出，天气恢复时继续 (%i, %j)", (code, data, shelter) => {
  const s = createLife(at, 3);
  s.climate = { location: place, next: 0 };
  s.zone = "Asia/Shanghai";
  s.action = "digits";
  s.until = at + 20 * minute;
  syncWeather(s, at, { ...reading(code), ...data });
  advance(s, at);
  expect(describe(s, at)).toMatchObject({action:"shelter", weather:{shelter}});
  syncWeather(s, at, reading(0));
  advance(s, at);
  expect(s.action).toBe("digits");
});
test("午后实况和未过期缓存的雾不受模拟时段限制", () => {
  const afternoon = Date.parse("2026-12-14T06:30:00Z");
  const s = createLife(afternoon, 2);
  s.climate = { location: place, next: 0 };
  s.zone = "Asia/Shanghai";
  syncWeather(s, afternoon, reading(45, afternoon));
  advance(s, afternoon);
  expect(describe(s, afternoon)).toMatchObject({ sky: "fog", weather: { source: "live", shelter: "fog" } });
  const later = afternoon + 21 * minute;
  advance(s, later);
  expect(describe(s, later)).toMatchObject({ sky: "fog", weather: { source: "cache", shelter: "fog" } });
  advance(s, afternoon + 91 * minute);
  expect(s.sky).toBe("cloud");
});
test("sunset follows real timestamps between refreshes, and freezing sunshine preserves snow", () => {
  const s = createLife(at, 2);
  s.climate = { location: place, next: 0 };
  s.zone = "Asia/Shanghai";
  const sample = { ...reading(0), degrees: -3, sunset: [at + 12 * minute] };
  syncWeather(s, at, sample);
  s.winter = { depth: 50 };
  expect(conditions(s, at)).toMatchObject({ night: false, twilight: true, thaw: false });
  advance(s, at + 15 * minute);
  expect(conditions(s, s.at)).toMatchObject({ night: true, snow: 50 });
  expect(fresh(s.climate, at + 91 * minute)).toBeUndefined();
  expect(classify(45).sky).toBe("fog");
  expect(classify(86).sky).toBe("snow");
  expect(classify(1)).toMatchObject({sky:"sun",clouds:"few"});
  expect(classify(2)).not.toHaveProperty("clouds");
  expect(classify(3)).toMatchObject({sky:"cloud",clouds:"overcast"});
  expect(() => classify(999)).toThrow();
});
test("Open-Meteo adapters use fixed endpoints, round coordinates and reject malformed weather", async () => {
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ results: [{ ...place, country: "中国" }] }))
    .mockResolvedValueOnce(
      Response.json({
        timezone: "Asia/Shanghai",
        current: {
          time: at / 1000,
          temperature_2m: 15.1,
          apparent_temperature: 13.1,
          wind_speed_10m: 9.4,
          is_day: 1,
          weather_code: 82,
        },
        daily: { sunrise: [null], sunset: [null] },
      }),
    )
    .mockResolvedValueOnce(Response.json({ current: { weather_code: 15 } }));
  vi.stubGlobal("fetch", fetch);
  const signal = new AbortController().signal;
  const [city] = await openMeteo.search("上海市", signal);
  expect(new URL(fetch.mock.calls[0][0]).searchParams.get("name")).toBe("上海");
  expect(await openMeteo.read(city, signal)).toMatchObject({ degrees: 15, observed: at, wind: 9, code: 82 });
  const url = new URL(fetch.mock.calls[1][0]);
  expect(url.hostname).toBe("api.open-meteo.com");
  expect(url.searchParams.get("longitude")).toBe("121.5");
  await expect(openMeteo.read(city, signal)).rejects.toThrow();
});
