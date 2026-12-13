import { expect, test } from "vitest";
import fs from "node:fs";
import vm from "node:vm";

interface Body {
  x: number;
  y: number;
  radius: number;
  vx: number;
  vy: number;
  support?: number | string | null;
}
interface Field {
  floors: { id: number; a: number; b: number; y: number }[];
  gravity: number;
  friction: number;
  restitution: number;
}
const window = {} as {
  KakaPhysics: {
    field(life: unknown, w: number, h: number): Field;
    advance(body: Body, dt: number, world: Field, hit?: (contact: { id: number }) => void): Body;
    jump(a: Body, b: Body, t: number, lift: number): Body;
    occlusion(
      box: { left: number; top: number; right: number; bottom: number },
      x: number,
      y: number,
      size: number,
    ): string;
  };
};
vm.runInNewContext(fs.readFileSync(new URL("../../assets/pet/physics.js", import.meta.url), "utf8"), {
  window,
});
const physics = window.KakaPhysics;
const spawn = (): Body => ({ x: 55, y: 30, radius: 8, vx: 20, vy: 0 });

test("一帧跨过两条细线时只落到最上层，穿过上沿后才受重力阻挡", () => {
  const f = physics.field(null, 320, 400);
  f.restitution = 0;
  f.floors = [
    { id: 2, a: 0, b: 120, y: 53 },
    { id: 1, a: 0, b: 120, y: 50 },
  ];
  const hits: number[] = [];
  const ball = physics.advance({ ...spawn(), vy: 3400 }, 0.1, f, ({ id }) => hits.push(id));
  expect(hits).toEqual([1]);
  expect(ball).toMatchObject({ support: 1, y: 42 });
  f.floors.shift();
  f.floors.length = 0;
  physics.advance(ball, 0.15, f);
  expect(ball.support).toBeNull();
  expect(ball.y).toBeGreaterThan(42);
  f.floors.push({ id: 1, a: 0, b: 120, y: 50 });
  expect(physics.advance({ ...ball, vy: -310 }, 0.12, f).y).toBeLessThan(42);
});

test("相同轨迹不依赖刷新率，积雪减小回弹且更易打滑", () => {
  const f = physics.field({}, 320, 400);
  f.floors = [{ a: 0, b: 300, y: 90, id: 3 }];
  const a = spawn(),
    b = spawn();
  for (let i = 0; i < 60; i++) physics.advance(a, 1 / 60, f);
  for (let i = 0; i < 10; i++) physics.advance(b, 0.1, f);
  expect(a.y).toBeCloseTo(b.y, 8);
  expect(a.vy).toBeCloseTo(b.vy, 8);
  const snow = physics.field({ state: { sky: "snow" } }, 320, 400);
  expect(snow.friction).toBeLessThan(f.friction);
  expect(snow.restitution).toBeLessThan(f.restitution);
});

test("跳跃随落点高度变化，局部遮挡仅裁剪相交的区域", () => {
  const from = spawn(),
    to = { ...from, x: 120, y: 65 };
  expect(physics.jump(from, to, 0, 12).y).toBeCloseTo(30);
  expect(physics.jump(from, to, 1, 12).y).toBeCloseTo(65);
  expect(physics.jump(from, to, 0.25, 12).y).toBeLessThan(30);
  const box = { left: 30, top: 30, right: 80, bottom: 60 };
  expect(physics.occlusion(box, 55, 32, 32)).toContain("evenodd");
  expect(physics.occlusion(box, 108, 32, 32)).toBe("");
});
