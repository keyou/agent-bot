import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { runInNewContext } from "node:vm";
import { expect, test, vi } from "vitest";
import { decode } from "../../src/pet/Blueprint.js";
import { PetStore } from "../../src/pet/Store.js";

const sample = (name: string) =>
  readFileSync(new URL("../../docs/kaka/kaka-" + name + ".js", import.meta.url), "utf8");
const source = sample("companion");
const script = readFileSync(new URL("../../assets/pet/program.js", import.meta.url), "utf8");
const runtime = runInNewContext(script + "\nwindow.KakaProgram", {
  window: { innerWidth: 800, innerHeight: 600 },
}) as {
  snapshot(...args: unknown[]): { env: Record<string, unknown>; request: Record<string, unknown> };
  paint(...args: unknown[]): void;
};

test("生成源码按开放规范编译并持久化，重启后客户端只收指令", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-source-"));
  const art = decode(source, "animal");
  if (art?.version !== 2) throw new Error("invalid animal program");
  expect(decode(sample("fruit"), "plant")).toMatchObject({ version: 2, type: "plant" });
  const db = new PetStore(dir, Date.now());
  try {
    db.publish("fruit", art);
    db.close();
    const reloaded = new PetStore(dir, Date.now());
    try {
      const design = reloaded.artwork("fruit");
      expect(design).toMatchObject({ type: "animal", program: art.program });
      expect(design).not.toHaveProperty("source");
    } finally {
      reloaded.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("不执行模型源代码，拒绝越权读取、自定义循环、递归与不受控绘制", () => {
  for (const extra of [
    "const s=globalThis;",
    "const e=env.constructor;",
    'const e=env["sky"];',
    'const loc=sense("url");',
    "const e=document.cookie;",
    'fetch("abc");',
    "while(true){}",
    'on("click",2,p=>{jump();});',
    "repeat(13,i=>{jump();});",
    "restore();",
    "if(true)save();",
    'repeat(12,i=>{repeat(12,j=>{repeat(12,z=>{dot("#fff",0,0,1);});});});',
    "frame(env,request);",
    "const key=(()=>1)();",
    "const q=request.session;",
  ])
    expect(decode(source.replace("// layers", extra), "animal"), extra).toBeUndefined();
  expect(decode(source.replace('"sleep"', '"none"'), "animal")).toBeUndefined();
  expect(decode(source, "object")).toBeUndefined();
});

function scene() {
  const pet = {
    position: { x: 70, y: 160 },
    currentPose: "carry",
    show: {
      directive: { job: { op: "feed", animal: "a", kind: "plant" } },
      step: { id: "offerFood" },
      plan: { offering: { x: 93, y: 203, progress: 0.56 } },
    },
  };
  const shelf = {
    placed: new Map([
      ["a", { x: 90, y: 200, mount: ["code"] }],
      ["b", { x: 115, y: 220, mount: ["code"] }],
    ]),
    items: [
      { id: "a", type: "animal" },
      { id: "b", type: "plant" },
      { id: "c", type: "animal" },
    ],
    buttons: new Map(),
  };
  return {
    pet,
    shelf,
    visitor: false,
    state: {
      food: 61,
      energy: 50,
      stamina: 72,
      sky: "rain",
      weather: { clock: { date: "2026-12-14", time: "19:20" }, degrees: 6, wind: 5 },
    },
  };
}

function canvasHost() {
  const host = readFileSync(new URL("../../assets/pet/canvas.js", import.meta.url), "utf8");
  return runInNewContext(host + "\nwindow.KakaCanvas", {
    document: {},
    window: { KakaProgram: runtime },
  }) as {
    snapshot(...args: unknown[]): { env: Record<string, unknown>; r: Record<string, unknown> };
  };
}

test("原生 Canvas 宿主传入阶段进度、天气与投喂位置，缩略图和预览不读取现场坐标", () => {
  const canvas = canvasHost();
  const life = scene();
  const item = { id: "a", type: "animal", progress: 1, wear: 0.4, remaining: 3600000 };
  const motion = { dx: 10, dir: -1 };
  const weather = { rain: true, night: true };
  const actual = canvas.snapshot(life, item, 11, motion, "old", "eat", weather, false);
  expect(actual.env).toMatchObject({
    sky: "rain", night: true, hour: 19, terrain: "cliff", kakaDx: -30, kakaDistance: 50, kakaState: "feed",
  });
  expect(actual.r).toMatchObject({ action: "eat", stage: "old", offer: 0.56, facing: -1, feeding: true });
  expect(actual.r.phase).toBeCloseTo(0.5);
  const card = canvas.snapshot(life, item, 0, null, "adult", "idle", {}, true);
  expect(card.env).toMatchObject({ sky: "sun", night: false, kakaPresent: false, kakaDistance: Infinity });
  const reel = canvas.snapshot(life, item, 3.51, { previewWeather: {} }, "adult", "eat", {}, false);
  expect(reel.env).toMatchObject({ kakaPresent: true, kakaDistance: 48, kakaState: "feed" });
  expect(reel.r.offer).toBeCloseTo(0.5);
});

test.each([
  ["farm", "harvest"], ["factory", "shift"], ["pump", "water"], ["snowman", "water"],
])("内置制品 %s 在对应的农场活动中使用，在无关活动中待机", (kind, op) => {
  const canvas = canvasHost();
  const life = scene();
  const item = { id: "a", type: "object", kind, art: { key: kind }, remaining: 3600000 };
  const action = () => canvas.snapshot(life, item, 1, null, "new", "idle", {}, false).r.action;
  expect(action()).toBe("idle");
  life.pet.show.directive.job.op = op;
  expect(action()).toBe("use");
});

test("食物与咔咔方位按动物当前位置换算，右侧接近、夜雨、附近植物和分身隔离", () => {
  const life = scene();
  const snap = () =>
    runtime.snapshot(life, { id: "a", remaining: 3600000 }, 11, { dx: 10, dir: -1 }, "old", "eat", {
      rain: true,
      night: true,
    });
  expect(snap().env).toMatchObject({
    kakaX: 70,
    kakaY: 160,
    kakaDx: -30,
    kakaDy: -40,
    kakaDistance: 50,
    kakaSide: "left",
    kakaState: "feed",
    kakaPose: "carry",
    kakaFood: 61,
    kakaEnergy: 50,
    kakaStamina: 72,
    foodDx: -7,
    foodDy: 3,
    plantDx: 15,
    plantDistance: 25,
    animalDistance: 1e6,
    terrain: "cliff",
    surface: "code",
    temperature: 6,
    hour: 19,
    minute: 20,
    rain: true,
    night: true,
  });
  expect(snap().request).toMatchObject({
    action: "eat",
    food: "plant",
    feeding: true,
    offer: 0.56,
    facing: -1,
    age: 23,
  });
  life.pet.position.x = 160;
  life.pet.show.step.id = "walk";
  expect(snap().env).toMatchObject({ kakaSide: "right", kakaState: "approach", foodDistance: 1e6 });
  life.visitor = true;
  expect(snap().env).toMatchObject({ kakaPresent: false, kakaSide: "away", kakaState: "away" });
  expect(snap().request.feeding).toBe(false);
});

test("同一制品独立订阅位置和状态，持续移动不重启动画，靠近离开有滞回", () => {
  const art = decode(
    `define("animal","星球","grass");
    function frame(env,request){
      const s=request.stage;
      const a=request.action;
      if(s==="young"||s==="adult"||s==="old"||s==="rest"){
        if(a==="idle"||a==="walk"||a==="jump"||a==="eat"||a==="sleep"){
          if(near("kaka",120)){face(sense("kakaDx"));walk(env.kakaDx);}
          if(env.rain || env.snow || env.night || (env.sun && env.wind>.6))walk(0);
          on("kakaPosition",2,p=>{dot("#abc",1,p,1);});
          on("kakaState",2,p=>{dot("#abc",2,p,1);});
          on("arrival",1,p=>{dot("#abc",3,p,1);jump();});
          on("departure",1,p=>{dot("#abc",4,p,1);});
          on("weather",1,p=>{repeat(2,i=>{dot("#fff",5+i,p,1);});});
        }
      }
    }`,
    "animal",
  );
  expect(art?.version).toBe(2);
  const arc = vi.fn(),
    ctx = { canvas: {}, arc, beginPath() {}, fill() {} };
  const life = scene();
  const tick = (t: number, x: number, rain = false) => {
    arc.mockClear();
    life.pet.position = { x, y: 200 };
    const m = { dx: 10, intent: {} };
    runtime.paint(ctx, life, { art, id: "a" }, t, m, "adult", "idle", { rain }, false);
    return { dots: arc.mock.calls.map(([x, y]) => [x, y]), intent: m.intent };
  };
  expect(tick(0, 360).dots).toEqual([]);
  expect(tick(1, 40)).toMatchObject({
    dots: [
      [1, 0],
      [2, 0],
      [3, 0],
    ],
    intent: { walk: -1, face: -1, jump: true },
  });
  expect(tick(1.5, 55).dots).toEqual([
    [1, 0.25],
    [2, 0.25],
    [3, 0.5],
  ]);
  expect(tick(2.5, 194).dots).toEqual([
    [1, 0.75],
    [2, 0.75],
  ]);
  expect(tick(3, 215).dots).toContainEqual([4, 0]);
  life.pet.currentPose = "sleep";
  expect(tick(6, 160, true)).toMatchObject({
    dots: [
      [1, 0],
      [2, 0],
      [3, 0],
      [5, 0],
      [6, 0],
    ],
    intent: { walk: 0, face: 1 },
  });
  ctx.canvas = {};
  expect(tick(6.1, 160, true).dots).toEqual([]);
});
