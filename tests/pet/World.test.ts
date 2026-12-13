import { expect, test } from "vitest";
import { advance, createLife, minute, describe } from "../../src/pet/Life.js";
import { discover, leave, returnTrip, meet } from "../../src/pet/World.js";
import { advanceStep, exploreNearby, program } from "../../src/pet/Expedition.js";

const now = new Date(2026, 11, 12, 9).getTime();
const towns = [
  { id: "private-A", title: "保密任务", score: 1 },
  { id: "private-B", title: "研发", score: 12 },
];
const city = towns[0].id,
  destination = towns[1].id;
const setup = () => {
  const s = createLife(now, 32);
  s.forecastAt = now + 24 * 60 * minute;
  discover(s, { towns, city }, now, true);
  return s;
};
const calls = program.parse(["pack", "stairs", "inspect", "files", "sketch", "return"]);
test("切换观察点不会搬家。kaka在别处暂住、回来并申请搬迁，家与菜园保持唯一", () => {
  const s = setup(),
    w = s.world,
    yard = s.yard;
  discover(s, { towns, city: destination }, now, true);
  expect(w).toMatchObject({ home: city, here: city, proposal: destination });
  expect(leave(s, "unknown", now)).toBe(false);
  expect(leave(s, destination, now)).toBe(true);
  advance(s, now + 45 * minute);
  expect(w).toMatchObject({ home: city, here: destination, journey: { phase: "stay" } });
  expect(s.away).toBe(true);
  expect(returnTrip(s, now + 45 * minute)).toBe(true);
  advance(s, now + 90 * minute);
  expect(w.here).toBe(city);
  expect(w.journey).toBeUndefined();
  expect(leave(s, destination, now + 90 * minute, true)).toBe(true);
  advance(s, now + 105 * minute);
  expect(w.home).toBe(city);
  expect(w.journey).toMatchObject({ phase: "moving" });
  advance(s, now + 150 * minute);
  expect(w.home).toBe(destination);
  expect(w.places.find((t) => t.id === city)?.marks[0].text).toContain("搬走");
  expect(s.yard).toBe(yard);
});
test("无权限的目的地终止行程，重逢和共同生活的日期不会重复", () => {
  const s = setup();
  leave(s, destination, now);
  discover(s, { towns: [towns[0]], city }, now, true);
  expect(s.world.journey).toBeUndefined();
  expect(s.away).toBe(false);
  meet(s, now, "2026-12-12", city);
  meet(s, now + 600 * minute, "2026-12-12", city);
  meet(s, now + 601 * minute, "2026-12-12", city);
  expect(describe(s, now + 601 * minute).heart).toMatchObject({ reunions: 1, days: 1 });
});
test("仅已完成的实际路线进入手帐，不重复记账，未到、过期或其他城市的回执无效", () => {
  const s = setup();
  expect(exploreNearby(s, now, calls)).toBe(true);
  const until = s.until;
  const first = { index: 0, until, actual: calls[0] };
  for (const [time, id] of [
    [now, destination],
    [until, city],
  ] as const)
    advanceStep(s, time, id, first);
  advanceStep(s, now, city, { ...first, index: 1 });
  advanceStep(s, now, city, { ...first, actual: "rail" });
  expect(s.world.outing?.index).toBe(0);
  for (const [index, actual] of calls.entries()) {
    const step = { index, until, actual: index === 1 ? ("rail" as const) : actual };
    advanceStep(s, now + index * 1000, city, step);
    advanceStep(s, now + index * 1000, city, step);
  }
  expect(s.world.walks).toBe(1);
  expect(s.world.memory).toContain("瞭望台和文件林");
  expect(s.world.places[0].marks.filter((m) => m.text.includes("手帐"))).toHaveLength(1);
  expect(s.action).toBe("home");
  s.sky = "rain";
  expect(exploreNearby(s, now)).toBe(false);
});
test("纪念树属于所在城市，照料以当地日期去重，开花后仍留在原址", () => {
  const s = setup();
  for (const day of [0, 0, 1, 2]) {
    const at = now + day * 86400000;
    const route = program.parse(["pack", "files", "plant", "sketch", "return"]);
    expect(exploreNearby(s, at, route)).toBe(true);
    for (const [index, actual] of route.entries())
      advanceStep(s, at + index, city, { index, actual, until: s.until });
  }
  expect(s.world.places[0].tree?.days).toBe(3);
  expect(s.world.places[0].marks.filter((m) => m.text.includes("开花"))).toHaveLength(1);
  discover(s, { city: destination, towns }, now + 2 * 86400000, true);
  expect(s.world.places.find((p) => p.id === destination)?.tree).toBeUndefined();
});
