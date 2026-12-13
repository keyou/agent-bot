import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { Atelier, type Artist } from "../../src/pet/Atelier.js";
import { brief, decode, kinds, lifecycle, moves, type Family } from "../../src/pet/Blueprint.js";
import { Companion } from "../../src/pet/Companion.js";
import { arrangeItem, exhibits, grow, preserve } from "../../src/pet/Decor.js";
import { chore, finishChore } from "../../src/pet/Pasture.js";
import { scene } from "../../src/pet/Scene.js";
import { PetStore } from "../../src/pet/Store.js";
import { deposit, stock } from "../../src/pet/Supplies.js";

const minute = 60000;
const start = new Date(2026, 11, 14, 8).getTime();
const city = "valley";
const view = scene.parse({
  size: [1200, 800],
  feet: [400, 300],
  links: [],
  objects: [
    [1, "files", "icon", "branch", 830, 300, 40, 40],
    [2, "chat", "digit", "flat", 200, 200, 10, 20],
  ],
  pasture: { revision: 0, visible: [], home: true, gap: ["top", 420] },
});
function art(type: Family, n = 0) {
  return {
    version: 1,
    name: "星星" + n,
    type,
    use: type === "object" ? "harvest" : "plant",
    layers: Object.fromEntries(
      lifecycle[type].map((id, i) => [id, [["oval", "#eca844", 10 + i + n, 20, 5, 8, 0]]]),
    ),
    stages: Object.fromEntries(lifecycle[type].map((id) => [id, [id]])),
    actions: Object.fromEntries(moves[type].map((id) => [id, [lifecycle[type][0], 0, 1, 4, 900]])),
    weather: Object.fromEntries(
      ["rain", "snow", "sun", "wind", "night"].map((id) => [id, [lifecycle[type][0], 10, "spark"]]),
    ),
  };
}
test("图纸必须涵盖全部生命阶段、动作、天气与有效图层，拒绝执行指令和无效形状", () => {
  for (const type of kinds) {
    const draft = art(type);
    const valid = (value: unknown) => decode(JSON.stringify(value), type);
    expect(valid(draft)).toEqual(draft);
    expect(brief(type, "sun", [])).toContain(lifecycle[type].join(","));
    expect(valid({ ...draft, weather: {} })).toBeUndefined();
    expect(valid({ ...draft, code: "alert()" })).toBeUndefined();
    expect(
      valid({ ...draft, actions: { ...draft.actions, idle: ["missing", 0, 2, 4, 800] } }),
    ).toBeUndefined();
    expect(valid({ ...draft, actions: { idle: draft.actions.idle } })).toBeUndefined();
    expect(valid({ ...draft, stages: {} })).toBeUndefined();
    draft.layers[lifecycle[type][0]][0][1] = "url(http://example.com)";
    expect(valid(draft)).toBeUndefined();
  }
  expect(decode(JSON.stringify(art("animal")), "plant")).toBeUndefined();
  expect(decode(" ".repeat(17000), "animal")).toBeUndefined();
});
const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) cleanup.pop()!();
});
function setup() {
  const path = mkdtempSync(join(tmpdir(), "kaka-arts-"));
  const db = new PetStore(path, start);
  cleanup.push(
    () => rmSync(path, { recursive: true, force: true }),
    () => db.close(),
  );
  const s = db.profile.life;
  s.world.here = city;
  preserve(s);
  db.updateSettings({ creations: true });
  return { path, db, s, c: s.world.cabinet! };
}
test("开工前先备料，多个页面共用一个进度，未完成时关闭不扣物资，旧回执不能入库", async () => {
  const { db, s, c } = setup();
  let complete!: (result: string) => void;
  const response = new Promise<string>((resolve) => {
    complete = resolve;
  });
  const draw = vi.fn<Artist["draw"]>((_p, _sig, progress) => {
    progress('{"layers":{},"stages":');
    return response;
  });
  const atelier = new Atelier(db, () => start, { label: "test", draw });
  expect(atelier.begin(city, view, start)).toBe("seed");
  expect(draw).not.toHaveBeenCalled();
  deposit(s, "seed", 2, start);
  atelier.begin(city, view, start);
  atelier.begin(city, view, start);
  expect(draw).toHaveBeenCalledOnce();
  expect(atelier.status(start + 5000)).toMatchObject({
    busy: true,
    used: 1,
    elapsed: 5,
    step: 3,
    detail: "描绘成长",
  });
  atelier.cancel();
  expect(draw.mock.calls[0][1].aborted).toBe(true);
  complete(JSON.stringify(art("plant")));
  await response;
  expect(c.revision).toBe(0);
  expect(stock(s, start)[0].count).toBe(2);
});
test("制品图纸、体力、配方和每日上限一起存档，换时区或重启不重置，次日恢复", async () => {
  const { path, db, s, c } = setup();
  let time = start;
  for (const k of ["seed", "wood", "stone", "grass"] as const) deposit(s, k, 12, start);
  const draw = vi.fn<Artist["draw"]>(async () => JSON.stringify(art(kinds[c.revision % 3], c.revision)));
  const atelier = new Atelier(db, () => time, { label: "test", draw });
  for (let i = 0; i < 6; i++) {
    const before = c.revision;
    atelier.begin(city, { ...view, pasture: { ...view.pasture!, revision: before } }, time);
    await Promise.resolve();
    expect(c.revision).toBe(Math.min(5, i + 1));
    if (i === 0) {
      expect(s.stamina).toBe(74);
      expect(stock(s, time).find((k) => k.kind === "seed")?.count).toBe(10);
    }
    time += 91 * minute;
  }
  expect(draw).toHaveBeenCalledTimes(5);
  expect(atelier.status(time)).toMatchObject({ made: 5, used: 5, busy: false });
  s.zone = "UTC";
  expect(atelier.status(time).used).toBe(5);
  expect(atelier.status(start + 1440 * minute).used).toBe(0);
  db.close();
  const pet = new Companion(path, () => time, undefined, { label: "test", draw });
  cleanup.push(() => pet.close());
  const result = await pet.request({ op: "collection" }, { city: "another" });
  expect(result).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ art: art("animal", 1) })]),
  });
  expect(await pet.request({ op: "open" })).toMatchObject({ atelier: { enabled: true, made: 5, used: 5 } });
});
test("坏图纸和写入故障都保留原料，失败计入调用限额", async () => {
  const { db, s, c } = setup();
  const draw = vi
    .fn<Artist["draw"]>()
    .mockResolvedValueOnce("{}")
    .mockResolvedValueOnce(JSON.stringify(art("plant")));
  const atelier = new Atelier(db, () => start, { label: "test", draw });
  deposit(s, "seed", 2, start);
  vi.spyOn(db, "publish").mockImplementation(() => {
    throw new Error("disk");
  });
  atelier.begin(city, view, start);
  await Promise.resolve();
  atelier.begin(city, view, start + 91 * minute);
  await Promise.resolve();
  expect(atelier.status(start)).toMatchObject({ made: 0, used: 2, busy: false });
  expect(c.revision).toBe(0);
  expect(stock(s, start)[0].count).toBe(2);
  expect(s.stamina).toBe(90);
});
test("自创植物能喂养自创动物、设施有增产作用，过期后重新摆放保留图纸", () => {
  const { s, c } = setup();
  const ids = kinds.map((_, i) => String(i + 1).repeat(24));
  kinds.forEach((type, i) => {
    c.pieces[ids[i]] = {
      kind: "creation",
      title: "作品" + i,
      city,
      start,
      made: start,
      design: { type, use: type === "object" ? "harvest" : "plant" },
    };
  });
  const at = start + 120 * minute;
  grow(s, at, false, false, false);
  const job = chore(s, city, at, { ...view.pasture!, visible: ids }, view)!;
  expect(job).toMatchObject({ op: "feed", kind: "plant", animal: ids[1], plant: ids[0] });
  expect(finishChore(s, job, at)).toBe(true);
  expect(stock(s, at)[0]).toMatchObject({ kind: "plant", count: 2 });
  const active = exhibits(s, city, at);
  expect(active.find((i) => i.id === ids[0])?.regrowing).toBe(true);
  expect(active.find((i) => i.id === ids[1])?.full).toBe(true);
  const nextDay = start + 1440 * minute;
  expect(exhibits(s, city, nextDay, "active").some((p) => p.design)).toBe(false);
  expect(
    arrangeItem(s, city, { op: "arrange", id: ids[0], version: c.revision, target: ["top", 88] }, nextDay),
  ).toBe(true);
  expect(exhibits(s, city, nextDay, "active")[0]).toMatchObject({
    type: "plant",
    progress: 0,
    design: { use: "plant" },
  });
});
