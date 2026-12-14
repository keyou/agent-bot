import { expect, test } from "vitest";
import { advance, createLife, minute, describe, collect } from "../../src/pet/Life.js";
import { discover } from "../../src/pet/World.js";
import { advanceStep, exploreNearby, program } from "../../src/pet/Expedition.js";
import { complete, dream, revise, displayGift, idea, passTime } from "../../src/pet/Wish.js";

const start = new Date(2026, 11, 12, 8).getTime(),
  hour = 60 * minute;
const ctx = { city: "private", towns: [{ id: "private", title: "confidential", score: 7 }] };
const plan = idea.parse({
  title: "晚安电台",
  why: "想送你一束光。",
  gift: "lantern",
  steps: ["digits", "dawn", "draw"],
  note: "愿你今夜好梦。",
});
function setup() {
  const s = createLife(start, 30);
  discover(s, ctx, start, true);
  s.world.nextTrip = start + 4 * 24 * hour;
  s.forecastAt = s.world.nextTrip;
  return s;
}
test("本地跨日心愿，可以改未完成的部分，不会撤销做好的东西", () => {
  const s = setup();
  expect(dream(s, plan, start, "local")).toBe(true);
  for (let i = 1; i <= 4 && s.action !== "digits"; i++) advance(s, start + i * 5 * minute);
  expect(s.action).toBe("digits");
  const until = s.until;
  collect(s, "digits", until, s.at + minute);
  expect(collect(s, "digits", until, s.at + minute)).toEqual([]);
  expect(describe(s, s.at).wish).toMatchObject({ done: ["digits"], remaining: ["dawn", "draw"] });
  expect(revise(s, { why: "新方向", steps: ["digits"] }, s.at)).toBe(false);
  expect(revise(s, { why: "新方向", steps: ["dawn", "garden"] }, s.at)).toBe(true);
  expect(s.world.wish?.done).toEqual(["digits"]);
  expect(s.world.wish?.steps).toEqual(["dawn", "garden"]);
  advance(s, start + 22 * hour);
  expect(s.world.gifts).toBeUndefined();
  const events = advance(s, start + 30 * hour);
  expect(events.filter((e) => e.kind.startsWith("gift-"))).toHaveLength(1);
  expect(s.world.gifts?.[0]).toMatchObject({ title: plan.title, note: plan.note });
  const at = s.world.gifts![0].at;
  expect(displayGift(s, at, s.at)?.text).toContain("小灯");
  expect(displayGift(s, at, s.at)).toBeUndefined();
  expect(s.world.kept?.gift).toBe("lantern");
  expect(advance(s, s.at)).toEqual([]);
});
test("短途写生不必按剧本打包、回程，种树也可以是终点", () => {
  const s = setup();
  dream(s, { ...plan, steps: ["draw"] }, start, "pet");
  const calls = program.parse(["rail", "sketch", "plant"]);
  exploreNearby(s, start, calls);
  const until = s.until;
  const entries = calls.flatMap((actual, index) =>
    advanceStep(s, start + index, ctx.city, { index, actual, until }),
  );
  expect(entries.map((e) => e.kind.split("-")[0])).toEqual(["step", "making", "tree", "outing"]);
  expect(entries[0].activity).toBe("攀上瞭望台");
  expect(s.world.wish?.done).toEqual(["draw"]);
  expect(s.world.walks).toBe(1);
  expect(s.world.places[0].tree?.days).toBe(1);
  expect(() => program.parse(["rail", "return", "plant"])).toThrow();
  expect(() => program.parse(["rail", "rail", "plant"])).toThrow();
  expect(() => program.parse(["preview", "eval"])).toThrow();
});
test("离线写生能完成，不能捏造页面上的访问回执，等不到主人也会继续", () => {
  const s = setup();
  dream(s, { ...plan, steps: ["listen", "draw"] }, start, "local");
  expect(passTime(s, start + 11 * hour)).toBeUndefined();
  expect(passTime(s, start + 12 * hour)).toBeDefined();
  expect(complete(s, "listen", start + 12 * hour)).toBeUndefined();
  advance(s, start + 36 * hour);
  expect(s.world.gifts?.length).toBe(1);
  expect(s.world.walks ?? 0).toBe(0);
  expect(s.world.places[0].tree).toBeUndefined();
});
test("一个月不打开页面也能持续生活，最近的礼物不会只在两种之间重复", () => {
  for (let seed = 1; seed <= 16; seed++) {
    const s = createLife(start, seed);
    discover(s, ctx, start, true);
    let previous: string | undefined;
    const types = new Set<string>(),
      designs = new Set<string>();
    for (let i = 1; i <= 30 * 24; i++) {
      const at = start + i * hour;
      const events = advance(s, at);
      if (events.some((e) => e.kind.startsWith("gift-"))) {
        const g = s.world.gifts![0];
        expect(g.gift).not.toEqual(previous);
        previous = g.gift;
        types.add(g.gift);
        designs.add(g.title);
      }
    }
    expect(types.size).toBe(3);
    expect(designs.size).toBeGreaterThanOrEqual(7);
    expect(s.world.gifts?.length).toBeLessThanOrEqual(8);
    expect(s.world.walks ?? 0).toBe(0);
  }
});
