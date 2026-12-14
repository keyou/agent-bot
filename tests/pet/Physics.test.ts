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
type Spot = { x: number; y: number; size: number };
type Point = Pick<Spot, "x" | "y">;
type Grapple = { anchor: Point; hit: number; pull: number; reel: number; duration: number };
type Frame = { pos: Spot; hand: Point; tip: Point };
const window = {} as {
  KakaPhysics: {
    field(life: unknown, w: number, h: number): Field;
    advance(body: Body, dt: number, world: Field, hit?: (contact: { id: number }) => void): Body;
    jump(a: Body, b: Body, t: number, lift: number): Body;
    grapplePlan(a: Spot, b: Spot): Grapple | null;
    grapple(plan: Grapple, t: number, width: number, height: number): Frame;
    grappleRope(plan: Grapple, t: number, width: number, height: number, frame: Frame): [number, number][];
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

test("飞钩从手中抛出，沿重力抛物线向下挂住当前台沿，收紧后才起步", () => {
  const a = { x: 84, y: 548, size: 48 }, b = { x: 320, y: 136, size: 32 };
  const plan = physics.grapplePlan(a, b)!;
  const frame = (t: number) => physics.grapple(plan, t, 400, 600);
  expect(frame(0).tip).toEqual(frame(0).hand);
  const dt = plan.hit / 8;
  const [start, mid, end] = [frame(dt), frame(2 * dt), frame(3 * dt)];
  expect(end.tip.x - mid.tip.x).toBeCloseTo(mid.tip.x - start.tip.x);
  expect((end.tip.y - 2 * mid.tip.y + start.tip.y) / dt ** 2).toBeCloseTo(physics.field(null, 400, 600).gravity);
  expect(frame(plan.hit - 0.01).tip.y).toBeLessThan(plan.anchor.y);
  expect(frame(plan.hit).tip).toEqual({ x: b.x, y: b.y + 0.455 * b.size });
  expect(frame(plan.pull - 0.001).pos).toEqual(a);
  for (const target of [{ ...a, y: 595 }, { ...a, x: 360, y: 500 }, { ...b, x: 980 }])
    expect(physics.grapplePlan(a, target)).toBeNull();
});

test("左右收绳、垂直攀爬和贴底摆荡都不放长绳子，低帧率落点一致", () => {
  for (const [x, tx, ty] of [[32, 318, 532], [350, 32, 130], [25, 25, 24], [220, 72, 470]] as const) {
    const a = { x, y: 674, size: 56 }, b = { x: tx, y: ty, size: 36 };
    const plan = physics.grapplePlan(a, b)!;
    let last = Infinity, prev: Spot = a;
    for (let i = 0; i <= 180; i++) {
      const t = plan.pull + plan.reel * i / 180;
      const { hand, tip, pos } = physics.grapple(plan, t, 390, 700);
      const length = Math.hypot(tip.x - hand.x, tip.y - hand.y);
      expect(tip).toEqual(plan.anchor);
      expect(length).toBeLessThanOrEqual(last + 1e-6);
      expect(pos.y + pos.size * 0.455).toBeLessThanOrEqual(700.02);
      expect(Math.hypot(pos.x - prev.x, pos.y - prev.y)).toBeLessThan(800 * plan.reel / 180);
      if (i % 37 === 0) {
        const cold = physics.grapple(physics.grapplePlan(a, b)!, t, 390, 700);
        expect(cold.pos).toEqual(pos);
      }
      last = length;
      prev = pos;
    }
    expect(last).toBeCloseTo(0);
    const final = physics.grapple(plan, plan.duration, 390, 700);
    expect(final.pos.x).toBeCloseTo(b.x);
    expect(final.pos.y).toBeCloseTo(b.y);
    expect(final.pos.size).toBe(b.size);
  }
});

test("放绳受自重下垂，挂住后收走余绳，绳端始终跟手套和钩子重合", () => {
  for (const [x, tx] of [[40, 290], [310, 60]] as const) {
    const plan = () => physics.grapplePlan({ x, y: 408, size: 44 }, { x: tx, y: 160, size: 38 })!;
    const p = plan();
    const sample = (shot: Grapple, t: number) => {
      const frame = physics.grapple(shot, t, 360, 480);
      return physics.grappleRope(shot, t, 360, 480, frame);
    };
    const sag = (t: number) => {
      const { hand, tip } = physics.grapple(p, t, 360, 480);
      const points = sample(p, t);
      expect(points[0]).toEqual([hand.x, hand.y]);
      expect(points.at(-1)).toEqual([tip.x, tip.y]);
      // Signed perpendicular displacement, positive on the gravity side.
      const dx = tip.x - hand.x, dy = tip.y - hand.y;
      return Math.max(...points.map(([px, py]) =>
        Math.sign(dx) * (dx * (py - hand.y) - dy * (px - hand.x)) / Math.hypot(dx, dy)));
    };
    expect(sag(p.hit * 0.75)).toBeGreaterThan(3);
    const loose = sag(p.hit);
    expect(loose).toBeGreaterThan(10);
    expect(sag(p.pull + 0.2)).toBeLessThan(loose * 0.4);
    expect(sample(p, p.pull + 0.7)).toEqual(sample(plan(), p.pull + 0.7));
    expect(sample(p, p.hit)).toEqual(sample(plan(), p.hit));
  }
});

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
