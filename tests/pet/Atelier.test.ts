import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { Atelier, type Artist, type DrawingSession, SessionUnavailable } from "../../src/pet/Atelier.js";
import { brief, decode, kinds, lifecycle, moves, type Family } from "../../src/pet/Blueprint.js";
import { Companion } from "../../src/pet/Companion.js";
import { arrangeItem, exhibits, grow, preserve } from "../../src/pet/Decor.js";
import { day } from "../../src/pet/LocalTime.js";
import { chore, finishChore } from "../../src/pet/Pasture.js";
import { scene } from "../../src/pet/Scene.js";
import { PetStore } from "../../src/pet/Store.js";
import { deposit, stock } from "../../src/pet/Supplies.js";

const minute = 60000;
const settled = () => new Promise<void>(resolve => setImmediate(resolve));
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
    for (const stage of lifecycle[type]) expect(brief(type)).toContain(stage);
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
function studio(draw: DrawingSession["draw"]) {
  return { draw, waitForIdle: vi.fn(async () => {}), close: vi.fn(async () => {}) };
}
function artists(draw: DrawingSession["draw"]): Artist[] {
  return [
    { id: "a", label: "Alpha", models: async () => [{ id: "one" }], open: () => studio(draw) },
    {
      id: "b",
      label: "Beta",
      defaultModel: "two",
      models: async () => [{ id: "two" }, { id: "three", displayName: "Three" }],
      open: () => studio(draw),
    },
  ];
}
test("三类首轮创作逐字使用选定的 A 组输入，不包含人工看图修订", () => {
  const hashes = {
    animal: "20ccf2c884a44f517fa32a568b3ed37ebff5940cbf199eb767ae403a12bb7208",
    plant: "9cec941ef67785463958c080a311967c670aa4aa461a4a0d883d189756989a45",
    object: "7a4dddf3b5727c774d8e7f33f27104e1c96429f63bf44a3633f56e3a78962333",
  };
  for (const type of kinds) {
    expect(createHash("sha256").update(brief(type)).digest("hex")).toBe(hashes[type]);
    const source = readFileSync(new URL("../../docs/kaka/canvas/" + type + ".js", import.meta.url), "utf8").trim();
    expect(decode(source, type)).toMatchObject({ version: 3, type, source });
  }
});
const canvasSource = readFileSync(new URL("../../docs/kaka/canvas/plant.js", import.meta.url), "utf8").trim();
test("原生作品只解析注册信息，不在服务端执行绘图程序", () => {
  expect(canvasSource.length).toBeGreaterThan(16384);
  expect(decode(canvasSource, "animal")).toBeUndefined();
  expect(decode(canvasSource + "\nthrow Error()", "plant")).toBeUndefined();
  expect(decode(canvasSource.replace('name:', 'name: "重名", name:'), "plant")).toBeUndefined();
  expect(decode(canvasSource.replace('name:', 'get name() {}, name:'), "plant")).toBeUndefined();
  expect(decode(canvasSource.replace("Kaka.define({", "Kaka.define({extra:(()=>{throw Error()})(),"), "plant"))
    .toMatchObject({ version: 3 });
});
test("仅驻留页试画，越界后在同一临时会话中修正，通过后才扣料，重启后按需读取源码", async () => {
  const { db, s, path } = setup();
  deposit(s, "seed", 2, start);
  db.save();
  db.close();
  const draw = vi.fn<DrawingSession["draw"]>(async () => canvasSource);
  const session = studio(draw);
  const options = artists(draw);
  const open = vi.spyOn(options[0], "open").mockReturnValue(session);
  const pet = new Companion(path, () => start, undefined, options);
  cleanup.push(() => pet.close());
  const page = "atelier-test";
  const tick = () => pet.request({ op: "tick", active: true, focus: true, page, scene: view }, { city });
  await tick();
  await settled();
  const pending = await tick() as { proof: string };
  expect(pending).toMatchObject({ proof: expect.any(String), atelier: { step: 3, made: 0, used: 1 } });
  expect(JSON.stringify(pending)).not.toContain("Kaka.define");
  const proof = { op: "proof", id: pending.proof, page };
  expect(await pet.request({ ...proof, page: "other-page" }, { city })).toEqual({});
  expect(await pet.request(proof, { city })).toMatchObject({ design: { source: canvasSource } });
  expect(await pet.request({ ...proof, result: "clipped" }, { city })).toEqual({ accepted: true });
  await settled();
  expect(draw.mock.calls[0][0]).toBe(brief("plant"));
  expect(draw.mock.calls[1][0]).toContain("伸出画布");
  const second = await tick() as { proof: string };
  expect(second.proof).not.toBe(pending.proof);
  expect(await pet.request({ ...proof, result: "ok" }, { city })).toEqual({ accepted: false });
  expect(await pet.request({ ...proof, id: second.proof, result: "ok" }, { city })).toEqual({ accepted: true });
  await settled();
  expect(open).toHaveBeenCalledOnce();
  expect(session.close).toHaveBeenCalledOnce();
  expect(await tick()).toMatchObject({ atelier: { used: 1, made: 1 } });
  pet.close();
  const again = new Companion(path, () => start);
  cleanup.push(() => again.close());
  const collection = await again.request({ op: "collection" }, { city }) as { items: { id: string; kind: string }[] };
  const creation = collection.items.find(item => item.kind === "creation")!;
  expect(creation).toMatchObject({ art: { version: 3, type: "plant" } });
  expect(JSON.stringify(collection)).not.toContain("Kaka.define");
  expect(await again.request({ op: "artwork", id: creation.id })).toMatchObject({
    design: { source: canvasSource },
  });
});
test("试画失联两分钟后释放会话，保留材料且不重复请求模型", async () => {
  const { db, s } = setup();
  deposit(s, "seed", 2, start);
  const draw = vi.fn<DrawingSession["draw"]>(async () => canvasSource);
  const atelier = new Atelier(db, () => start, artists(draw));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    atelier.begin(city, view, start);
    await settled();
    const id = atelier.proofId!;
    expect(id).toBeTruthy();
    await vi.advanceTimersByTimeAsync(2 * minute);
    expect(atelier.confirm(id, "ok")).toBe(false);
    expect(atelier.status(start)).toMatchObject({ busy: false, made: 0, used: 1 });
    expect(stock(s, start).find(k => k.kind === "seed")?.count).toBe(2);
    expect(draw).toHaveBeenCalledOnce();
  } finally {
    vi.useRealTimers();
  }
});
test("创作 Agent 与模型一起保存，拒绝其他 Agent 的模型，关闭或重启后保留设置", async () => {
  const { path, db } = setup();
  db.close();
  const draw = vi.fn<DrawingSession["draw"]>();
  const options = artists(draw);
  const pet = new Companion(path, () => start, undefined, options);
  cleanup.push(() => pet.close());
  const open = { op: "open" };
  expect(await pet.request(open)).toMatchObject({
    artists: [
      { id: "a", label: "Alpha" },
      { id: "b", defaultModel: "two" },
    ],
    atelier: { agentId: "a" },
  });
  expect(await pet.request({ op: "models", agent: "b" })).toEqual({
    models: [
      { id: "two", label: "two" },
      { id: "three", label: "Three" },
    ],
  });
  const creation = { agent: "b", model: "three" };
  await pet.request({ op: "save", prefs: { creation, creations: false } });
  for (const invalid of [{ agent: "acp" }, { agent: "b", model: "one" }])
    await expect(pet.request({ op: "save", prefs: { creation: invalid } })).rejects.toThrow();
  pet.close();
  const again = new Companion(path, () => start, undefined, options);
  cleanup.push(() => again.close());
  expect(await again.request(open)).toMatchObject({
    prefs: { creation },
    atelier: { agentId: "b", enabled: false },
  });
  options[1].models = async () => {
    throw new Error("provider failure");
  };
  await expect(again.request({ op: "models", agent: "b" })).rejects.toThrow("暂时无法读取模型列表");
  expect(await again.request({ op: "save", prefs: { creation: null } })).toMatchObject({
    atelier: { agentId: "a" },
  });
  expect(draw).not.toHaveBeenCalled();
});
test("创作期间切换模型对下件作品生效，移除 Agent 时不会借用其他会话", async () => {
  const { db, s } = setup();
  const draw = vi.fn<DrawingSession["draw"]>(async () => JSON.stringify(art("plant")));
  const options = artists(draw);
  const next = vi.fn<DrawingSession["draw"]>(async () => JSON.stringify(art("animal")));
  const open = vi.spyOn(options[1], "open");
  const nextOpen = vi.spyOn(options[0], "open").mockImplementation(() => studio(next));
  const atelier = new Atelier(db, () => start, options);
  deposit(s, "seed", 2, start);
  deposit(s, "wood", 1, start);
  deposit(s, "grass", 1, start);
  db.updateSettings({ creation: { agent: "missing" } });
  atelier.begin(city, view, start);
  expect(next).not.toHaveBeenCalled();
  expect(atelier.status(start).used).toBe(0);
  db.updateSettings({ creation: { agent: "b", model: "three" } });
  atelier.begin(city, view, start);
  db.updateSettings({ creation: { agent: "a" } });
  expect(atelier.status(start)).toMatchObject({ workingWith: "Beta · three", agentId: "a" });
  expect(open).toHaveBeenCalledWith("three");
  await settled();
  atelier.begin(city, { ...view, pasture: { ...view.pasture!, revision: 1 } }, start + 91 * minute);
  expect(next).toHaveBeenCalledOnce();
  expect(nextOpen).toHaveBeenCalledWith(undefined);
  await settled();
});
test("开工前先备料，多个页面共用一个进度，未完成时关闭不扣物资，旧回执不能入库", async () => {
  const { db, s, c } = setup();
  let complete!: (result: string) => void;
  const response = new Promise<string>((resolve) => {
    complete = resolve;
  });
  const draw = vi.fn<DrawingSession["draw"]>((_p, _sig, progress) => {
    progress("Kaka.define({");
    return response;
  });
  const atelier = new Atelier(db, () => start, artists(draw));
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
    step: 2,
    detail: "绘制植物 · 已生成 13 字符",
  });
  atelier.cancel();
  expect(draw.mock.calls[0][1].aborted).toBe(true);
  complete(JSON.stringify(art("plant")));
  await response;
  await settled();
  expect(draw).toHaveBeenCalledOnce();
  expect(c.revision).toBe(0);
  expect(stock(s, start)[0].count).toBe(2);
});
test("其他任务已孵化两只动物并建造过道具时，工坊跳过两类并继续种植", async () => {
  const { db, s, c } = setup();
  for (const kind of ["rabbit", "deer", "bridge"])
    c.pieces[kind] = { kind, city: "elsewhere", made: start };
  s.world.atelier = { date: day(start), used: 0, made: 0, next: 0, index: 1 };
  deposit(s, "seed", 2, start);
  const atelier = new Atelier(db, () => start, artists(async () => JSON.stringify(art("plant"))));
  atelier.begin(city, view, start);
  await settled();
  expect(atelier.status(start)).toMatchObject({ used: 1, made: 1 });
  expect(db.achievements().rows).toMatchObject([{ activity: "AI 创作", count: 1 }]);
  expect(exhibits(s, city, start, "active")).toMatchObject([{ type: "plant" }]);
});
test("工坊等待图纸时别处用完道具额度，收到图纸时不再扣材料或体力", async () => {
  const { db, s, c } = setup();
  s.world.atelier = { date: day(start), used: 0, made: 0, next: 0, index: 2 };
  deposit(s, "wood", 1, start);
  deposit(s, "stone", 1, start);
  const before = { stamina: s.stamina, stock: stock(s, start) };
  const atelier = new Atelier(db, () => start, artists(async () => JSON.stringify(art("object"))));
  atelier.begin(city, view, start);
  expect(atelier.busy).toBe(true);
  c.pieces.other = { kind: "bridge", city: "elsewhere", made: start };
  await settled();
  expect(atelier.status(start)).toMatchObject({ made: 0, used: 1, note: expect.stringContaining("名额已满") });
  expect({ stamina: s.stamina, stock: stock(s, start) }).toEqual(before);
  expect(Object.keys(c.pieces)).toEqual(["other"]);
});
test("制品图纸、体力、配方和每日上限一起存档，换时区或重启不重置，次日恢复", async () => {
  const { path, db, s, c } = setup();
  let time = start;
  for (const k of ["seed", "wood", "stone", "grass"] as const) deposit(s, k, 12, start);
  const draw = vi.fn<DrawingSession["draw"]>(async () => JSON.stringify(art(kinds[c.revision % 3], c.revision)));
  const atelier = new Atelier(db, () => time, artists(draw));
  for (let i = 0; i < 6; i++) {
    const before = c.revision;
    atelier.begin(city, { ...view, pasture: { ...view.pasture!, revision: before } }, time);
    await settled();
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
  const pet = new Companion(path, () => time, undefined, artists(draw));
  cleanup.push(() => pet.close());
  const result = await pet.request({ op: "collection" }, { city: "another" });
  expect(result).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ art: art("animal", 1) })]),
  });
  expect(await pet.request({ op: "open" })).toMatchObject({ atelier: { enabled: true, made: 5, used: 5 } });
});
test("每轮单独限时 20 分钟，卡住的调用也能超时，三轮后停止并保留材料", async () => {
  const { db, s, c } = setup();
  deposit(s, "seed", 2, start);
  vi.useFakeTimers({ now: start });
  try {
    const draw = vi.fn<DrawingSession["draw"]>((_, _signal, progress) => {
      progress('define("plant","月亮花","herb");');
      return new Promise(() => {});
    });
    const atelier = new Atelier(db, Date.now, artists(draw));
    atelier.begin(city, view, start);
    for (let round = 0; round < 3; round++) {
      await vi.advanceTimersByTimeAsync(20 * minute - 1);
      expect(draw).toHaveBeenCalledTimes(round + 1);
      expect(draw.mock.calls[round][1].aborted).toBe(false);
      expect(atelier.status(Date.now())).toMatchObject({ used: 1, busy: true, elapsed: 1199 });
      if (round) {
        expect(draw.mock.calls[round][0]).toContain("20 分钟");
        expect(draw.mock.calls[round][0]).toContain("月亮花");
        expect(atelier.status(Date.now()).detail).toContain("完善 " + round + "/2");
      }
      await vi.advanceTimersByTimeAsync(1);
      expect(draw.mock.calls[round][1].aborted).toBe(true);
    }
    expect(draw).toHaveBeenCalledTimes(3);
    expect(atelier.status(Date.now())).toMatchObject({ busy: false, made: 0, used: 1, note: expect.stringContaining("20 分钟") });
    expect(c.revision).toBe(0);
    expect(s.stamina).toBe(90);
    expect(stock(s, Date.now())[0].count).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("两次完善复用原对话，只追加校验反馈，入库、扣料、计次各一次", async () => {
  const { db, s, c } = setup();
  deposit(s, "seed", 4, start);
  db.updateSettings({ creation: { agent: "b", model: "three" } });
  const draw = vi.fn<DrawingSession["draw"]>()
    .mockResolvedValueOnce('define("plant","云果","herb");\nfunction frame(env, request) {dot("#fff",1);}')
    .mockResolvedValueOnce('define("plant","星果","herb"); function frame(env, request) {}')
    .mockResolvedValueOnce(JSON.stringify(art("plant")));
  const options = artists(draw);
  const session = studio(draw);
  const open = vi.spyOn(options[1], "open").mockReturnValue(session);
  const other = vi.spyOn(options[0], "open");
  const atelier = new Atelier(db, () => start, options);
  atelier.begin(city, view, start);
  db.updateSettings({ creation: { agent: "a" } });
  await settled();
  expect(open).toHaveBeenCalledExactlyOnceWith("three");
  expect(other).not.toHaveBeenCalled();
  expect(session.close).toHaveBeenCalledOnce();
  expect(draw).toHaveBeenCalledTimes(3);
  for (const [prompt] of draw.mock.calls.slice(1)) expect(prompt).not.toContain(draw.mock.calls[0][0]);
  expect(draw.mock.calls[1][0]).toContain("第 2 行，dot 的参数个数应为 4");
  expect(draw.mock.calls[1][0]).not.toContain("云果");
  expect(draw.mock.calls[2][0]).not.toContain("星果");
  expect(draw.mock.calls[2][0]).not.toContain("云果");
  expect(draw.mock.calls[2][0]).toContain("on 事件订阅");
  expect(atelier.status(start)).toMatchObject({ used: 1, made: 1, busy: false });
  expect(c.revision).toBe(1);
  expect(s.stamina).toBe(74);
  expect(stock(s, start)[0].count).toBe(2);
  expect(db.achievements().rows).toMatchObject([{ activity: "AI 创作", count: 1 }]);
});

test("超时等上一轮停止后才继续，原临时对话丢失时结束创作，不另开会话", async () => {
  const { db, s } = setup();
  deposit(s, "seed", 2, start);
  const draw = vi.fn<DrawingSession["draw"]>()
    .mockImplementationOnce(() => new Promise(() => {}))
    .mockRejectedValueOnce(new SessionUnavailable());
  const session = studio(draw);
  let stopped!: () => void;
  session.waitForIdle.mockImplementationOnce(() => new Promise(resolve => { stopped = resolve; }));
  const options = artists(draw);
  const open = vi.spyOn(options[0], "open").mockReturnValue(session);
  vi.useFakeTimers({ now: start });
  try {
    const atelier = new Atelier(db, Date.now, options);
    atelier.begin(city, view, start);
    await vi.advanceTimersByTimeAsync(20 * minute + 5000);
    expect(draw).toHaveBeenCalledOnce();
    expect(session.waitForIdle).toHaveBeenCalledOnce();
    stopped();
    await vi.advanceTimersByTimeAsync(0);
    expect(open).toHaveBeenCalledOnce();
    expect(draw).toHaveBeenCalledTimes(2);
    expect(session.close).toHaveBeenCalledOnce();
    expect(atelier.status(Date.now())).toMatchObject({
      made: 0, used: 1, busy: false, note: "临时会话不可用，材料已保留",
    });
    expect(stock(s, Date.now())[0].count).toBe(2);
  } finally {
    vi.useRealTimers();
  }
});

test("连接错误不回传原始异常，取消完善会中止当轮并忽略迟到结果", async () => {
  const { db, s, c } = setup();
  deposit(s, "seed", 2, start);
  let finish!: (text: string) => void;
  const draw = vi.fn<DrawingSession["draw"]>()
    .mockRejectedValueOnce(new Error("sensitive-error"))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const atelier = new Atelier(db, () => start, artists(draw));
  atelier.begin(city, view, start);
  await settled();
  expect(draw.mock.calls[1][0]).toContain("临时任务连接中断");
  expect(draw.mock.calls[1][0]).not.toContain("sensitive-error");
  atelier.cancel();
  expect(draw.mock.calls[1][1].aborted).toBe(true);
  finish(JSON.stringify(art("plant")));
  await settled();
  expect(draw).toHaveBeenCalledTimes(2);
  expect(c.revision).toBe(0);
  expect(stock(s, start)[0].count).toBe(2);
});

test("超时后旧轮次不能覆盖进度或入库，重名的草稿可以再改一次", async () => {
  const { db, s, c } = setup();
  deposit(s, "seed", 2, start);
  c.pieces.previous = {
    city, made: start - minute, kind: "creation", title: "星星0", design: { type: "plant", use: "plant" },
  };
  vi.useFakeTimers({ now: start });
  try {
    let late!: (text: string) => void, last!: (text: string) => void;
    const draw = vi.fn<DrawingSession["draw"]>()
      .mockImplementationOnce(() => new Promise(resolve => { late = resolve; }))
      .mockResolvedValueOnce(JSON.stringify(art("plant")))
      .mockImplementationOnce(() => new Promise(resolve => { last = resolve; }));
    const atelier = new Atelier(db, Date.now, artists(draw));
    atelier.begin(city, view, start);
    await vi.advanceTimersByTimeAsync(20 * minute);
    expect(draw.mock.calls[2][0]).toContain("作品重名");
    draw.mock.calls[0][2]("// layers // stages // actions // weather");
    late(JSON.stringify(art("plant", 1)));
    await vi.advanceTimersByTimeAsync(19 * minute);
    expect(atelier.status(Date.now())).toMatchObject({ busy: true, made: 0, step: 1 });
    last(JSON.stringify(art("plant", 2)));
    await vi.advanceTimersByTimeAsync(0);
    expect(atelier.status(Date.now())).toMatchObject({ used: 1, made: 1, busy: false });
    expect(Object.values(c.pieces).map(p => p.title)).toEqual(["星星0", "星星2"]);
    expect(db.achievements().rows).toMatchObject([{ activity: "AI 创作", count: 1, durationMs: 39 * minute }]);
  } finally {
    vi.useRealTimers();
  }
});

test("坏图纸和写入故障都保留原料，写入故障不请求 AI 重画", async () => {
  const { db, s, c } = setup();
  const draw = vi
    .fn<DrawingSession["draw"]>()
    .mockResolvedValueOnce("{}")
    .mockResolvedValueOnce("{}")
    .mockResolvedValueOnce("{}")
    .mockResolvedValueOnce(JSON.stringify(art("plant")));
  const atelier = new Atelier(db, () => start, artists(draw));
  deposit(s, "seed", 2, start);
  vi.spyOn(db, "publish").mockImplementation(() => {
    throw new Error("disk");
  });
  atelier.begin(city, view, start);
  await settled();
  expect(atelier.status(start)).toMatchObject({ made: 0, used: 1, busy: false });
  atelier.begin(city, view, start + 91 * minute);
  await settled();
  expect(draw).toHaveBeenCalledTimes(4);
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
  const at = start + 240 * minute;
  grow(s, at, false, false, false);
  const job = chore(s, city, at, { ...view.pasture!, visible: ids }, view)!;
  expect(job).toMatchObject({ op: "feed", kind: "plant", animal: ids[1], plant: ids[0] });
  expect(finishChore(s, job, at)).toBe(true);
  expect(stock(s, at)[0]).toMatchObject({ kind: "plant", count: 2 });
  const active = exhibits(s, city, at);
  expect(active.find((i) => i.id === ids[0])?.regrowing).toBe(true);
  expect(active.find((i) => i.id === ids[1])?.full).toBe(true);
  const nextDay = start + 1440 * minute;
  expect(exhibits(s, city, nextDay, "active").filter((p) => p.design).map(p => p.type)).toEqual(["animal"]);
  expect(exhibits(s, city, start + 2880 * minute, "active").some((p) => p.design)).toBe(false);
  expect(
    arrangeItem(s, city, { op: "arrange", id: ids[0], version: c.revision, target: ["top", 88] }, nextDay),
  ).toBe(true);
  expect(exhibits(s, city, nextDay, "active")[0]).toMatchObject({
    type: "plant",
    progress: 0,
    design: { use: "plant" },
  });
});
