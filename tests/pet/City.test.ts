import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { cityStatus, survey, type Place, type Project } from "../../src/pet/City.js";
import { Companion } from "../../src/pet/Companion.js";
import { advanceStep, exploreNearby, program, route } from "../../src/pet/Expedition.js";
import { createLife } from "../../src/pet/Life.js";
import { discover, enterCity } from "../../src/pet/World.js";

const now = new Date(2026, 11, 13, 10).getTime();
const a = "private-city-A",
  b = "private-city-B";
const towns = [a, b].map((id) => ({ id, title: "相同任务名", score: 0 }));

test("每个任务只勘测一次，地图坐标可投影，旧城市保留原有种植", () => {
  const maps = Array.from({ length: 64 }, (_, n) => survey("city" + n));
  expect(new Set(maps.map((m) => m.peak.join())).size).toBeGreaterThan(60);
  expect(new Set(maps.map((m) => m.plots[0].kind)).size).toBe(5);
  for (const m of maps) {
    expect(m.trail.at(-1)).toEqual(m.peak);
    expect(new Set(m.plots.map((p) => p.kind)).size).toBe(5);
    for (const point of [...m.trail, ...m.plots.map((p) => p.point)])
      for (const v of point) expect(v > 0 && v < 1000).toBe(true);
  }
  const s = createLife(now, 10);
  s.world.here = s.world.home = a;
  s.world.places.push({
    id: a,
    visits: 4,
    last: now,
    marks: [],
    tree: { days: 3, planted: now, watered: now },
  });
  enterCity(s, a, now);
  const city = s.world.places[0];
  expect(city.map).toEqual(survey(a));
  expect(city.tree?.days).toEqual(3);
  city.map!.name = "保存的旧地名";
  enterCity(s, b, now + 1);
  enterCity(s, a, now + 2);
  expect(city.map?.name).toEqual("保存的旧地名");
  expect(city.visits).toBe(5);
});

test("旧地图完成原先的两项建设后，会继续种树和种花，地块坐标保持不变", () => {
  const map = { ...survey(a), ambitions: 2 };
  const order: Project[] = ["grass", "build", "plant", "flowers", "magic"];
  map.plots.sort((p, q) => order.indexOf(p.kind) - order.indexOf(q.kind));
  const original = structuredClone(map);
  const place: Place = {
    id: a,
    visits: 2,
    last: now,
    marks: [],
    map,
    works: [
      { kind: "grass", at: now },
      { kind: "build", at: now },
    ],
  };
  expect(cityStatus(place)?.next?.kind).toBe("plant");
  place.tree = { planted: now, days: 1, watered: now };
  expect(cityStatus(place)?.next?.kind).toBe("flowers");
  expect(place.map).toEqual(original);
});

test("城市按动作完成施工，打断后沿旧路继续，跨城回执和重复动作无效", () => {
  const s = createLife(now, 10);
  discover(s, { towns, city: a }, now, true);
  const [first] = s.world.places;
  const calls = program.parse(["scout", "flowers", "build", "magic", "grass", "plant", "return"]);
  expect(exploreNearby(s, now, calls)).toBe(true);
  const until = s.until;
  advanceStep(s, now + 1, a, { until, index: 0, actual: "scout" });
  advanceStep(s, now + 2, a, { until, index: 1, actual: "flowers" });
  const map = JSON.stringify(first.map);
  enterCity(s, b, now + 5);
  expect(s.world.home).toBe(a);
  expect(s.world.here).toBe(b);
  expect(exploreNearby(s, now + 6, ["scout", "grass"])).toBe(true);
  advanceStep(s, now + 7, a, { until, index: 2, actual: "build" });
  expect(route(s)?.index).toBe(0);
  expect(first.works?.map((w) => w.kind)).toEqual(["flowers"]);
  expect(s.world.places[1].works).toBeUndefined();
  enterCity(s, a, now + 9);
  expect(route(s)).toMatchObject({ calls, index: 2 });
  advanceStep(s, now + 10, a, { until, index: 2, actual: "build" });
  expect(route(s)?.index).toBe(2);
  for (let index = 2; index < calls.length; index++) {
    const step = { until: s.until, index, actual: calls[index] };
    advanceStep(s, now + index + 10, a, step);
    expect(advanceStep(s, now + index + 10, a, step)).toEqual([]);
  }
  expect(cityStatus(first)?.built.sort()).toEqual(["build", "flowers", "grass", "magic", "plant"]);
  expect(cityStatus(first)?.next).toBeUndefined();
  expect(JSON.stringify(first.map)).toBe(map);
  enterCity(s, b, now + 25);
  expect(route(s)?.calls).toEqual(["scout", "grass"]);
});

test("前台切换后端同步，重启后仍能找回原来的地图，后台轮询不夺走宠物", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pet-city-"));
  let at = now;
  let pet = new Companion(dir, () => at++);
  type Snapshot = {
    local: Place & { next: { kind: Project } };
    life: { world: { here: string }; outing: { until: number; calls: Project[] } };
  };
  const tick = async (city: string, enter = true) =>
    (await pet.request({ op: "tick", active: false, enter }, { city, towns })) as Snapshot;
  try {
    const one = await tick(a);
    const trip = (await pet.request({ op: "explore", destination: "project" }, { city: a })) as Snapshot;
    const { until, calls } = trip.life.outing;
    expect(calls[2]).toBe(one.local.next.kind);
    for (const [index, actual] of calls.entries())
      await pet.request({ op: "step", index, actual, until }, { city: a });
    const two = await tick(b);
    expect(two.local.map).not.toEqual(one.local.map);
    expect(two.local.works).toEqual([]);
    expect((await tick(a, false)).life.world.here).toBe(b);
    expect(await pet.request({ op: "open" }, { city: a, towns })).not.toHaveProperty("places");
    pet.close();
    pet = new Companion(dir, () => at++);
    const back = await tick(a);
    expect(back.local.map).toEqual(one.local.map);
    expect(back.local.next.kind).not.toBe(one.local.next.kind);
  } finally {
    pet.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
