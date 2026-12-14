import { expect, test, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLife } from "../../src/pet/Life.js";
import { cultivate } from "../../src/pet/Cultivation.js";
import { pieceKey, siteId } from "../../src/pet/Decor.js";
import { discover } from "../../src/pet/World.js";
import { Companion } from "../../src/pet/Companion.js";
import { checkCode, scene, StageManager, routine, workshop, inventory } from "../../src/pet/Scene.js";

const now = new Date(2026, 11, 12, 9).getTime();
const city = "private-town",
  page = "window01";
const context = {
  city,
  towns: [
    { id: city, title: "任务一", score: 1 },
    { id: "town-2", title: "新城", score: 2 },
  ],
};
const view = scene.parse({
  size: [1200, 800],
  feet: [250, 901],
  objects: [
    [1, "chat", "icon", "ring", 150, 800, 11, 12],
    [2, "tasks", "icon", "clock", 215, 62, 12, 15],
    [3, "tools", "button", "box", 300, 208, 15, 22],
    [4, "composer", "edge", "flat", 280, 872, 360, 1],
    [5, "preview", "open", "flat", 520, 415, 140, 1],
    [6, "chat", "cursor", "spark", 310, 510, 2, 3],
    [7, "chat", "selection", "soft", 280, 420, 120, 30],
  ],
  links: [[4, 5, "rope"]],
  anchors: [
    [4, 123456789],
    [5, 47000],
  ],
});
const code = routine.parse([
  ["take", 1],
  ["take", 2],
  ["take", 3],
  ["build", 4, "cart"],
  ["ride", 4],
]);
function setup() {
  const s = createLife(now, 32);
  discover(s, context, now, true);
  const stage = new StageManager();
  stage.renew(page, city, now, true, true);
  return { s, stage };
}
test("场景拒绝正文、未知图形、重复目标和无效的路径", () => {
  for (const bad of [
    { text: "secret" },
    { objects: [...view.objects, view.objects[0]] },
    { objects: [...view.objects, [99, "tasks", "icon", "tag", 4, 2, 1, 5]] },
    { links: [[0, 1, "walk"]] },
    { feet: [-50, 100] },
  ]) {
    expect(scene.safeParse({ ...view, ...bad }).success).toBe(false);
  }
});
test("program validator rejects arbitrary code, duplicate materials, empty blueprints and invented targets", () => {
  const { s } = setup();
  const w = workshop(s);
  for (const bad of [
    "fetch('x')",
    [["open", 2]],
    [["throw", "#button"]],
    [["push", 3, "x"]],
    Array(13).fill(["look", 4]),
  ])
    expect(routine.safeParse(bad).success).toBe(false);
  for (const bad of [
    [["ride", 4]],
    [["water", 4]],
    [
      ["take", 1],
      ["take", 1],
    ],
    [["build", 4, "cart"]],
    [["plant", 1]],
    [["look", 92]],
  ])
    expect(() => checkCode(view, w, routine.parse(bad))).toThrow();
  checkCode(view, w, code);
  expect(w).toMatchObject({ count: 0, bag: {}, made: [] });
});
test("acknowledge each rendered step once, including cancellations, timeouts, and weather interruptions", () => {
  const { s, stage } = setup();
  stage.assign(s, view, code, now, "local");
  const cue = stage.current(s, city, now)!;
  stage.finish(s, city, now, cue.id, 1, true, 2);
  expect(workshop(s).count).toBe(0);
  stage.finish(s, city, now, cue.id, 0, true, 2);
  stage.finish(s, city, now, cue.id, 0, true, 2);
  expect(workshop(s).bag).toEqual({ wheel: 1 });
  stage.finish(s, city, now, cue.id, 1, false, 2);
  expect(stage.current(s, city, now)).toBeUndefined();
  stage.assign(s, view, [["take", 2]], now, "local");
  const late = stage.current(s, city, now)!;
  stage.finish(s, city, now + 240001, late.id, 0, true, 2);
  s.sky = "rain";
  stage.finish(s, city, now + 50, late.id, 0, true, 2);
  expect(workshop(s).count).toBe(1);
});
test("only one window can animate, a fresh claim survives passive renewals and expires on silence", () => {
  const { s, stage } = setup();
  stage.assign(s, view, code, now, "local");
  const cue = stage.current(s, city, now)!;
  expect(stage.renew("window02", city, now + 1, true, true)).toBe(false);
  expect(stage.renew(page, city, now + 700, true, false)).toBe(true);
  expect(stage.renew("window02", city, now + 1000, true, false)).toBe(false);
  expect(stage.renew("window02", city, now + 2500, true, false)).toBe(true);
  expect(stage.owns(page, city, now + 2501)).toBe(false);
  stage.finish(s, city, now + 2502, cue.id, 0, true, 2);
  expect(workshop(s).count).toBe(0);
  stage.release(page);
  expect(stage.renew(page, city, now + 3000, false, false)).toBe(false);
  expect(stage.renew(page, city, now + 15000, false, false)).toBe(true);
  stage.release(page);
  expect(stage.occupied(now + 15001)).toBe(false);
});
test("flowers reattach by anchor after a reorder and water can only be given at the right site", () => {
  const { s, stage } = setup();
  stage.assign(s, view, [["plant", 5]], now, "owner");
  stage.finish(s, city, now, stage.current(s, city, now)!.id, 0, true, 2);
  const reordered = scene.parse({
    ...view,
    objects: [[38, "preview", "open", "flat", 2, 5, 8, 4], ...view.objects],
    anchors: [[38, 1500], ...view.anchors!],
  });
  expect(() => stage.assign(s, reordered, [["water", 38]], now, "local")).toThrow();
  stage.assign(s, reordered, [["water", 5]], now, "local");
  stage.finish(s, city, now + 100, stage.current(s, city, now)!.id, 0, true, 2);
  expect(inventory(s, city).sites[0].anchor).toBe(47000);
  expect(inventory(s, city).sites).toMatchObject([{ item: "bloom", watered: now + 100 }]);
  expect(inventory(s, "town-2").sites).toHaveLength(0);
  stage.assign(s, reordered, [["water", 5]], now + 200, "local");
  const cue = stage.current(s, city, now + 200)!;
  const count = workshop(s).count;
  inventory(s, city).sites.length = 0;
  expect(stage.finish(s, city, now + 300, cue.id, 0, true, 2)).toEqual([]);
  expect(workshop(s).count).toBe(count);
});
test("local foraging visits distinct sources for the missing parts and only credits finished pickups", () => {
  const { s, stage } = setup();
  const sources = scene.parse({ ...view, objects: view.objects.slice(0, 3), anchors: [], links: [] });
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    expect(stage.planLocal(s, sources, now)).toBe(true);
    const ids = new Set<number>();
    for (let i = 0; i < 3; i++) {
      const cue = stage.current(s, city, now)!;
      if (cue.op !== "take") throw new Error("Expected a pickup");
      expect(cue.partName).toMatch(/圆轮|木板/);
      ids.add(cue.target);
      stage.finish(s, city, now, cue.id, i, i < 2, 2);
    }
    expect(ids.size).toBe(3);
    expect(inventory(s, city).likes.take).toBe(2);
    expect(inventory(s, city).remaining).toHaveLength(1);
  } finally {
    random.mockRestore();
  }
});
const tick = { op: "tick", page, active: true, enter: true, focus: true, scene: view, pace: 3 };
type Snapshot = {
  presence?: { resident: boolean };
  cue?: { id: string; index: number; op: string; source: string };
  workshop: ReturnType<typeof inventory>;
};
test("all six designs consume real materials, enable play and preserve the collection", () => {
  const { s, stage } = setup();
  const world = scene.parse({
    ...view,
    objects: [
      ...view.objects,
      [8, "tools", "icon", "plus", 100, 150, 15, 15],
      [9, "tools", "rail", "bar", 120, 90, 8, 875],
      [10, "chat", "digit", "spark", 90, 800, 10, 18],
      [11, "tools", "icon", "clip", 120, 100, 18, 18],
    ],
  });
  const designs = [
    ["cart", [1, 2, 3], "ride"],
    ["mill", [1, 8, 3], "twirl"],
    ["swing", [9, 3], "swing"],
    ["lantern", [10, 11], "glow"],
    ["bridge", [3, 8, 9], "bounce"],
    ["tent", [8, 9, 3], "camp"],
  ] as const;
  for (const [day, [design, parts, verb]] of designs.entries()) {
    const at = now + day * 86400000;
    const calls = routine.parse([...parts.map((id) => ["take", id]), ["build", 4, design], [verb, 4]]);
    if (day) expect(() => stage.assign(s, world, calls, at - 86400000, "local")).toThrow(/limit/);
    stage.assign(s, world, calls, at, "local");
    for (const [index, step] of calls.entries()) {
      const cue = stage.current(s, city, at)!;
      expect(cue.op).toBe(step[0]);
      stage.finish(s, city, at, cue.id, index, true, 1);
    }
    expect(inventory(s, city).sites[0].item).toBe(design);
  }
  expect(inventory(s, city)).toMatchObject({ helper: true, parts: [], made: designs.map((row) => row[0]) });
});

test("切换窗口后旧页面回执失效，完成的材料跨重启保留", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-scene-"));
  let t = now;
  let c = new Companion(dir, () => t);
  try {
    await c.request({ ...tick, pace: 0 }, context);
    const result = (await c.request({ op: "play", page, scene: view, verb: "take" }, context)) as Snapshot;
    const done = { op: "played", page, id: result.cue!.id, index: 0, ok: true, pace: 2 };
    expect(await c.request(done, context)).toMatchObject({ applied: true });
    expect(await c.request(done, context)).toMatchObject({ applied: false });
    const next = (await c.request({ op: "play", page, scene: view, verb: "take" }, context)) as Snapshot;
    t += 13000;
    await c.request({ ...tick, page: "window02", pace: 0 }, context);
    expect(await c.request({ ...done, id: next.cue!.id }, context)).toMatchObject({
      presence: { resident: false },
    });
    c.close();
    c = new Companion(dir, () => t);
    expect(await c.request({ op: "open" }, context)).toMatchObject({ workshop: { count: 1 } });
  } finally {
    c.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("按可用对象连续规划采集、制作、使用，只有实际播放后才扣除资源", () => {
  const { s, stage } = setup();
  const random = vi.spyOn(Math, "random").mockReturnValue(0);
  try {
    expect(stage.planLocal(s, view, now)).toBe(true);
    expect(workshop(s).bag).toEqual({});
    const steps: string[] = [];
    for (let i = 0; i < 6; i++) {
      const cue = stage.current(s, city, now);
      if (!cue) break;
      expect(cue.source).toBe("local");
      steps.push(cue.op);
      stage.finish(s, city, now, cue.id, i, true, 2);
    }
    expect(steps).toEqual(["take", "take", "take", "build", "ride"]);
    expect(inventory(s, city)).toMatchObject({ made: ["cart"], parts: [] });
  } finally {
    random.mockRestore();
  }
});

test("相同的举起、滑行、抛掷和躲藏原子可以作用于任意文字、数字、按钮和图标", () => {
  for (const kind of ["text", "digit", "button", "icon"]) {
    const { s, stage } = setup();
    const single = scene.parse({
      ...view,
      objects: [[10, "chat", kind, "box", 130, 750, 30, 30]],
      links: [],
      anchors: [],
    });
    for (const op of ["carry", "surf", "throw", "hide"] as const) {
      expect(stage.planLocal(s, single, now, op)).toBe(true);
      expect(stage.current(s, city, now)).toMatchObject({ op, target: 10, kind });
    }
  }
});

test("光照、水分、气温和时间共同控制植物长势，在同一时刻不能重复生长", () => {
  const { s, stage } = setup();
  stage.assign(s, view, [["plant", 5]], now, "owner");
  stage.finish(s, city, now, stage.current(s, city, now)!.id, 0, true, 1);
  const plant = inventory(s, city).sites[0].growth!;
  const hour = 3600000;
  s.sky = "sun";
  cultivate(s, now + hour);
  expect(plant.light).toBe(1);
  cultivate(s, now + hour);
  expect(plant.light).toBe(1);
  s.sky = "snow";
  cultivate(s, now + 2 * hour);
  expect(plant.light).toBe(1);
  s.sky = "rain";
  cultivate(s, now + 3 * hour);
  expect(plant.water).toBeGreaterThan(10);
  const afterRain = plant.light;
  s.sky = "sun";
  cultivate(s, now + 14 * hour);
  expect(plant.light).toBe(afterRain);
});

test("展示一天后自动收起，手动摆放保留时钟，位置跨重启保留", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-exhibit-"));
  let t = now;
  let c = new Companion(dir, () => t);
  const day = 86400000;
  const shelf = scene.parse({ ...view, shelves: [[5, ["top", 321], null]] });
  try {
    await c.request({ ...tick, pace: 0 }, context);
    const result = (await c.request({ op:"play", page, scene:shelf, verb:"plant" }, context)) as Snapshot;
    const get = async (cmd: object) => {
      const response = await c.request(cmd, context) as {
        local: { exhibits: {kind:string;id:string;remaining:number}[] };
      };
      return response.local.exhibits.find(i=>i.kind==="bloom")!;
    };
    const item = await get({ op:"played", page, id:result.cue!.id, index:0, ok:true, pace:0 });
    expect(item).toMatchObject({remaining:day,mount:["top",321]});
    await get({ op:"played", page, id:result.cue!.id, index:0, ok:true, pace:0 });
    expect(await c.request({ op: "achievements" })).toMatchObject({
      revision: 1, rows: [{ activity: "播种", count: 1 }],
    });
    const store = {op:"arrange",id:item.id,version:0,target:null};
    await c.request(store,{city:"town-2"});
    expect(await get({op:"open"})).toMatchObject({remaining:0});
    await expect(get(store)).rejects.toThrow();
    t += 10000;
    const target = ["code", 155, 881, 42, 0, 0];
    expect(await get({...store,version:1,target})).toMatchObject({remaining:day-10000,mount:target});
    c.close();
    c = new Companion(dir,()=>t);
    t += day - 10000 - 1;
    expect(await get({op:"open"})).toMatchObject({remaining:1,mount:target});
    t++;
    expect(await get({op:"open"})).toMatchObject({remaining:0});
    expect(await get({...store,version:2,target:["chat",440]})).toMatchObject({remaining:day,mount:["chat",440]});
    expect(await get({op:"open"})).toMatchObject({createdDay: "2026-12-12"});
    const free = ["top",393421,523810];
    expect(await get({...store,version:3,target:free})).toMatchObject({mount:free});
    c.close();
    c = new Companion(dir,()=>t);
    expect(await get({op:"open"})).toMatchObject({mount:free});
  } finally {
    c.close();
    rmSync(dir, {recursive:true,force:true});
  }
});

test("施工只使用有空位的台面，移动后按作品标识去浇水", () => {
  const { s, stage } = setup();
  const empty = scene.parse({...view, shelves:[]});
  expect(stage.planLocal(s,empty,now,"plant")).toBe(false);
  expect(scene.safeParse({...view,shelves:[[5,["top",1001],null]]}).success).toBe(false);
  expect(scene.safeParse({...view,shelves:[[5,["top",1_000_001,0],null]]}).success).toBe(false);
  const first = scene.parse({...view,shelves:[[4,["messages",200,130,57,68,0],null]]});
  expect(stage.planLocal(s,first,now,"plant")).toBe(true);
  const plant = stage.current(s,city,now)!;
  expect(plant).toMatchObject({gap:["messages",200,130,57,68,0]});
  stage.finish(s,city,now,plant.id,0,true,2);
  const moved = scene.parse({...view,shelves:[[5,["composer",452],"bloom-"+now+"-123456789"]]});
  expect(stage.planLocal(s,moved,now+100,"water")).toBe(true);
  const water = stage.current(s,city,now+100)!;
  expect(water.target).toBe(5);
  expect(water).toMatchObject({plant:pieceKey(city,siteId(inventory(s,city).sites[0]))});
  stage.finish(s,city,now+100,water.id,0,true,2);
  expect(inventory(s,city).sites[0].watered).toBe(now+100);
});
