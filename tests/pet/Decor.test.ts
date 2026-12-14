import { expect, test } from "vitest";
import { createLife } from "../../src/pet/Life.js";
import { discover } from "../../src/pet/World.js";
import { arrangeItem, canProduce, exhibits, grow, naturalize, preserve } from "../../src/pet/Decor.js";

const start = 1770000000000,
  hour = 3600000;

test("动物先孵化四小时，再用八小时长大，满48小时回家，期间不会覆盖同一只", () => {
  const s = createLife(start, 42);
  naturalize(s, "one", { op: "nature", kind: "deer" }, start);
  const at = (h: number) => exhibits(s, "two", start + h * hour, "active")[0];
  expect(at(0)).toMatchObject({ incubating: true, progress: 0, remaining: 48 * hour });
  expect(at(3.5)).toMatchObject({incubating:true, hatchIn:hour/2});
  expect(at(3.99).incubating).toBe(true);
  expect(at(4).incubating).toBeFalsy();
  expect(at(4).progress).toBe(0);
  expect(at(8).progress).toBeCloseTo(.5);
  expect(at(12).progress).toBe(1);
  naturalize(s, "two", { op: "nature", kind: "deer" }, start + 25 * hour);
  expect(at(25)).toMatchObject({ at: start, wear: 0, remaining: 23 * hour });
  expect(at(42).wear).toBeGreaterThanOrEqual(.62);
  expect(at(48)).toBeUndefined();
});

test("跨午夜孵化的动物也占当天名额，切任务、收纳和切天气时区都不能绕过", () => {
  const t = new Date(2026, 11, 14, 21).getTime();
  const s = createLife(t, 7);
  naturalize(s, "one", { op: "nature", kind: "deer" }, t);
  const c = s.world.cabinet!;
  c.pieces.design = { kind: "creation", made: t, city: "two", start: t, design: { type: "animal", use: "grass" } };
  c.pieces.old = { kind: "rabbit", made: t - 72 * hour, city: "one" };
  const move = (id: string, at: number, store = false) =>
    arrangeItem(s, "other", { op: "arrange", id, version: c.revision, target: store ? null : ["top", 2] }, at);
  expect(move("design", t, true)).toBe(true);
  expect(canProduce(s, "animal", t)).toBe(false);
  s.zone = "Pacific/Honolulu";
  expect(canProduce(s, "animal", t + 12 * hour)).toBe(false);
  expect(canProduce(s, "plant", t + 12 * hour)).toBe(true);
  expect(move("old", t + 12 * hour)).toBe("hatch-limit");
  expect(c.pieces.old.start).toBeUndefined();
  expect(move("design", t + 12 * hour)).toBe(true);
  expect(c.pieces.design.start).toBe(t);
  expect(move("old", t + 28 * hour)).toBe(true);
  expect(exhibits(s, "two", t + 28 * hour).find(p => p.id === "old")?.incubating).toBe(true);
});

test("非生命道具共用每天一件的制造额度，收纳仍计数，重新摆放旧道具不算制作", () => {
  const s = setup();
  const id = exhibits(s, "one", start).find(p => p.kind === "build")!.id;
  expect(canProduce(s, "object", start)).toBe(false);
  expect(arrangeItem(s, "other", {op:"arrange", id, target:null, version:0}, start)).toBe(true);
  expect(canProduce(s, "object", start + 1)).toBe(false);
  const next = start + 25 * hour;
  expect(arrangeItem(s, "other", {op:"arrange", id, target:["top",10], version:1}, next)).toBe(true);
  expect(canProduce(s, "object", next)).toBe(true);
  expect(exhibits(s,"other",next,"active")[0]).toMatchObject({id, remaining:24 * hour});
});
function setup() {
  const s = createLife(start, 1);
  for (const bed of s.yard.beds) delete bed.plant;
  discover(s, { city: "one" }, start, true);
  const town = s.world.places[0];
  town.works = [{ kind: "build", at: start }];
  town.tree = { planted: start, days: 0, watered: start };
  preserve(s);
  return s;
}
test("生长按时累计，雨水促进，积雪延缓，成熟后引来一只兔子", () => {
  const s = setup();
  const tree = (t: number) => exhibits(s, "one", t).find((p) => p.kind === "plant")!;
  expect(tree(start).progress).toBe(0);
  s.sky = "snow";
  grow(s, start + hour, false, true, false);
  const first = tree(start + hour).progress;
  expect(first).toBeLessThan(0.5);
  s.sky = "rain";
  grow(s, start + hour, false, false, false);
  expect(tree(start + hour).progress).toBe(first);
  grow(s, start + 2 * hour, false, false, false);
  expect(tree(start + 2 * hour).progress - first).toBeGreaterThan(0.5);
  grow(s, start + 3 * hour, false, false, false);
  expect(tree(start + 3 * hour).progress).toBe(1);
  expect(exhibits(s, "one", start + 3 * hour).filter((p) => p.kind === "rabbit")).toHaveLength(1);
});
test("归档保留原始记录已清理的作品，可带到另一任务重养，工作台内挪动不返老还童", () => {
  const s = setup();
  const p = s.world.places[0];
  naturalize(s, "one", { op: "nature", kind: "deer" }, start);
  delete p.tree;
  p.works = [];
  preserve(s);
  const all = exhibits(s, "one", start + 22 * hour);
  expect(all).toHaveLength(3);
  expect(all.filter((item) => item.type !== "animal").every((item) => item.wear >= 0.75)).toBe(true);
  expect(all.find(item => item.type === "animal")?.wear).toBe(0);
  const end = start + 24 * hour;
  expect(exhibits(s, "one", end).filter(item => item.remaining).map(item => item.kind)).toEqual(["deer"]);
  expect(exhibits(s, "two", end, "all")).toHaveLength(3);
  expect(exhibits(s, "one", end + 24 * hour, "active")).toHaveLength(0);
  const id = all.find((item) => item.kind === "plant")!.id;
  const move = { op: "arrange" as const, id, version: 1, target: ["top", 351] as ["top", number] };
  expect(arrangeItem(s, "two", { ...move, restart: true }, end)).toBe(true);
  expect(exhibits(s, "two", end, "active")[0]).toMatchObject({ progress: 0, remaining: 24 * hour });
  expect(exhibits(s, "one", end, "all").find((i) => i.id === id)?.mount).toEqual(move.target);
  expect(arrangeItem(s, "two", { ...move, version: 2, target: ["files", 501] }, end + hour)).toBe(true);
  expect(exhibits(s, "two", end + hour, "active")[0]).toMatchObject({ progress: 0.5, remaining: 23 * hour });
  expect(arrangeItem(s, "two", { ...move, version: 3, restart: true }, end + hour)).toBe(true);
  expect(exhibits(s, "two", end + hour, "active")[0]).toMatchObject({ progress: 0.5, remaining: 23 * hour });
});
test("同一个作品随任务共享，正文保留各自锚点，共用工具栏同步位置，收起不重置生命", () => {
  const s = setup();
  const id=exhibits(s,"one",start)[0].id;
  const get=(city:string)=>exhibits(s,city,start+hour,"active").find(i=>i.id===id);
  const target=["messages",101,240,1,125,22] as ["messages",number,number,number,number,number];
  const move={op:"arrange" as const,id,version:0,target,point:[375000,440000] as [number,number]};
  expect(arrangeItem(s,"one",move,start)).toBe(true);
  expect(get("two")).toMatchObject({id,nearby:true,point:move.point,remaining:23*hour});
  expect(arrangeItem(s,"two",{...move,version:1,target:["code",50,290,22,0,0]},start+hour)).toBe(true);
  expect(get("one")).toMatchObject({mount:target,nearby:false});
  expect(get("two")?.mount?.[0]).toBe("code");
  const top=["top",356000,450000] as ["top",number,number];
  expect(arrangeItem(s,"two",{...move,version:2,target:top},start+hour)).toBe(true);
  expect(get("one")?.mount).toEqual(top);
  expect(arrangeItem(s,"one",{...move,version:3,target:null},start+hour)).toBe(true);
  expect(get("two")).toBeUndefined();
  expect(arrangeItem(s,"two",{...move,version:4,target:top,restart:true},start+hour)).toBe(true);
  expect(get("one")).toMatchObject({mount:top,remaining:23*hour});
});
test("旧作品和礼物只导入一次，即使原来的雪人已融化，仍留在家里", () => {
  const s = setup();
  s.winter = { depth: 1, figure: { city: "one", size: 70, built: start } };
  s.world.gifts = [
    { at: start, title: "花", note: "你好", gift: "bouquet", history: [], changed: false, hours: 2 },
  ];
  preserve(s);
  delete s.winter.figure;
  delete s.world.gifts;
  expect(preserve(s)).toBe(false);
  const list = exhibits(s, "one", start, "all");
  expect(list).toHaveLength(4);
  expect(list.find((p) => p.kind === "bouquet")).toMatchObject({ remaining: 0, title: "花" });
  expect(list.find((p) => p.kind === "snowman")).toBeDefined();
});
