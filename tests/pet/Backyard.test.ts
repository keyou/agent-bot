import { test, expect } from "vitest";
import { createLife, minute, advance, describe } from "../../src/pet/Life.js";
import { careForBed, settleYard, yardWork, cook } from "../../src/pet/Backyard.js";
import { deposit } from "../../src/pet/Supplies.js";

const hour = 60 * minute;
const now = new Date(2026, 11, 12, 10).getTime();
const day = 24 * hour;
test("无人代收时保留枯萎期，之后宠物能自己堆肥复种，不会永久停种", () => {
  const life = createLife(now, 7);
  for (const bed of life.yard.beds)
    bed.plant = { crop: "tomato", planted: now - day * 3, drinks: 3, readyAt: now - day };
  settleYard(life, now, []);
  expect(yardWork(life, now + day)).toBeUndefined();
  expect(yardWork(life, now + 2 * day)).toMatchObject({ action: "clear" });
  let sown = 0;
  for (let i = 1; i <= 20; i++) {
    deposit(life, "seed", 1, now + (i-1)*day);
    const facts = advance(life, now + day * i);
    if (i >= 10) sown += facts.filter((e) => e.text.includes("新种的")).length;
  }
  expect(sown).toBeGreaterThan(0);
});
test("按自然日浇水，同日不能重复，断一天暂停，断两天枯萎，清理后能补种", () => {
  const life = createLife(now, 11);
  const water = { plot: 0, action: "water" } as const;
  expect(careForBed(life, water, now + 13 * hour, true)).toBeUndefined();
  settleYard(life, now + 2 * day, []);
  expect(describe(life, now + 2 * day).yard.beds[0]).toMatchObject({ stage: "dry", drinks: 1 });
  expect(describe(life, now + 2 * day).yard.beds[1]).toMatchObject({ stage: "wilt", wilt: "dry" });
  expect(careForBed(life, water, now + 2 * day, true)).toBeTruthy();
  expect(careForBed(life, water, now + 2 * day + 1, true)).toBeUndefined();
  expect(careForBed(life, { plot: 1, action: "clear" }, now + 2 * day, true)).toBeTruthy();
  expect(careForBed(life, { plot: 1, action: "sow", seed: "pumpkin" }, now + 2 * day, true)).toBeTruthy();
  life.sky = "rain";
  settleYard(life, now + 2 * day + 1, []);
  settleYard(life, now + 2 * day + 2, []);
  expect(life.yard.beds[1].plant?.drinks).toBe(1);
  settleYard(life, now + 5 * day, []);
  expect(life.yard.beds[1].plant?.wilt).toBe("dry");
});
test("宠物在家会自己浇水、播种、收获和做饭", () => {
  const life = createLife(now, 8);
  life.forecastAt = now + 3 * day;
  advance(life, now + 10 * minute);
  expect(life.yard.beds[1].plant?.drinks).toBe(1);
  advance(life, now + day);
  expect(life.yard.beds[2].plant).toBeUndefined();
  deposit(life,"seed",1,now+day);
  for (const bed of life.yard.beds) if (bed.plant) bed.plant.lastWater = now + day;
  Object.assign(life,{action:"home",away:false,paused:undefined,food:80,energy:90,sky:"sun",until:now+day+10*minute});
  advance(life, now+day+15*minute);
  expect(life.yard.beds[2].plant).toBeDefined();
  const bed = life.yard.beds[0];
  bed.plant!.readyAt = now + day - 3 * hour;
  Object.assign(life, {
    action: "home",
    away: false,
    paused: undefined,
    food: 80,
    energy: 90,
    until: now + day + 21*minute,
    icons: 0,
  });
  advance(life, now + day + 30 * minute);
  expect(life.yard.pantry.radish).toBe(1);
  expect(cook(life)).toContain("萝卜清汤");
  expect(life.yard.pantry.radish).toBe(0);
});
test("外出期间成熟，回来还可以自行收获，过期后只结算一次", () => {
  const life = createLife(now, 1);
  life.yard.beds[0].plant!.readyAt = now;
  life.away = true;
  settleYard(life, now, []);
  life.away = false;
  expect(yardWork(life, now + 2 * hour)).toMatchObject({ action: "harvest" });
  settleYard(life, now + day, []);
  expect(describe(life, now + day).yard.beds[0]).toMatchObject({ stage: "wilt", wilt: "late" });
  const events: ReturnType<typeof advance> = [];
  settleYard(life, now + day, events);
  expect(events).toEqual([]);
});
