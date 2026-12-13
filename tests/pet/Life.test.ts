import { expect, test } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { advance, collect, describe, createLife, minute, interact } from "../../src/pet/Life.js";
import { Companion } from "../../src/pet/Companion.js";
import Database from "better-sqlite3";

const now = new Date(2026, 11, 14, 10, 0).getTime();
function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "kaka-local-"));
  let at = now;
  const pet = new Companion(dir, () => at);
  return {
    pet,
    clock(value: number) {
      at = value;
    },
    close() {
      pet.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

test("升级旧存档仅保留本地设置，保留材料和作物，停用旧操作", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-v1-"));
  const file = join(dir, "pet.sqlite");
  try {
    const db = new Database(file);
    const life = createLife(now, 11);
    life.digits = 3;
    Object.assign(life.world, { plan: { action: "travel" }, thought: "旧指令" });
    const profile = {
      life,
      mind: { threadId: "archived" },
      prefs: { agent: "legacy", enabled: true, awareness: false },
    };
    db.exec("CREATE TABLE profile (id INTEGER PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=1;");
    db.prepare("INSERT INTO profile VALUES (1,?)").run(JSON.stringify(profile));
    db.close();
    const pet = new Companion(dir, () => now);
    try {
      const state = await pet.request({ op: "open" });
      expect(state).toMatchObject({
        prefs: { awareness: false },
        life: { digits: 3, yard: { beds: expect.any(Array) } },
      });
      for (const op of ["diary", "say", "catalog", "beginPlanning", "background", "yard", "clear"]) {
        await expect(
          pet.request({
            op,
            agent: "",
            provider: "",
            text: "x",
            before: 1,
            action: "water",
            plot: 0,
            version: 0,
          }),
        ).rejects.toThrow();
      }
      await expect(pet.request({ op: "save", prefs: profile.prefs })).rejects.toThrow();
    } finally {
      pet.close();
    }
    const fresh = new Database(file);
    try {
      expect(fresh.pragma("user_version", { simple: true })).toBe(2);
      const record = JSON.parse(fresh.prepare("SELECT data FROM profile").pluck().get() as string);
      expect(record.prefs).toEqual({
        awareness: false, weatherStrength: 40, backgroundStrength: 40,
        previousWeatherStrength: 40, previousBackgroundStrength: 40, revision: 0,
      });
      expect(record).not.toHaveProperty("mind");
      expect(record.life.world).not.toHaveProperty("plan");
      expect(record.life.yard).toEqual(life.yard);
    } finally {
      fresh.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test("天气和背景默认 40%，分项保存，关闭前的强度跨任务和服务重启保留", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-effects-"));
  let pet = new Companion(dir, () => now);
  const save = (prefs: object) => pet.request({ op: "save", prefs }, { city: "first" });
  try {
    pet.chatStarted();
    expect(await pet.request({ op: "open" })).toMatchObject({
      prefs: { weatherStrength: 40, backgroundStrength: 40, revision: 0 },
    });
    await save({ weatherStrength: 150 });
    await save({ backgroundStrength: 65 });
    expect(await save({ weatherStrength: 0 })).toMatchObject({
      prefs: { weatherStrength: 0, previousWeatherStrength: 150, backgroundStrength: 65, awareness: true },
      life: { daily: { chats: 1 } },
    });
    await save({ awareness: false });
    for (const patch of [{}, { weatherStrength: -1 }, { backgroundStrength: 151 },
      { weatherStrength: 12.5 }, { revision: 1 }, { backgroundStrength: "40" }])
      await expect(save(patch)).rejects.toThrow();
    pet.close();
    pet = new Companion(dir, () => now);
    expect(await pet.request({ op: "tick", active: false }, { city: "second" })).toMatchObject({
      prefs: {
        awareness: false, weatherStrength: 0, previousWeatherStrength: 150,
        backgroundStrength: 65, previousBackgroundStrength: 65, revision: 4,
      },
    });
  } finally {
    pet.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("本地感知只记录次数，关闭立即清除", async () => {
  const { pet, close } = fixture();
  try {
    pet.chatStarted();
    expect(await pet.request({ op: "open" })).toMatchObject({ life: { daily: { chats: 1 } } });
    await pet.request({ op: "save", prefs: { awareness: false } });
    pet.chatStarted();
    expect(await pet.request({ op: "open" })).toMatchObject({ life: { daily: { chats: 0 } } });
  } finally {
    close();
  }
});
test("有材料时制作，雨中打断采集，夜晚远行搭帐篷", () => {
  const life = createLife(now, 42);
  Object.assign(life, { action: "icons", until: now + 30 * minute, icons: 1, digits: 4, sky: "rain" });
  advance(life, now + 5 * minute);
  expect(life.action).toBe("shelter");
  life.sky = "sun";
  life.forecastAt = now + 120 * minute;
  advance(life, now + 15 * minute);
  expect(life.action).toBe("icons");
  const until = life.until;
  expect(collect(life, "icons", until, now + 16 * minute)).toHaveLength(1);
  expect(collect(life, "icons", until, now + 16 * minute)).toEqual([]);
  advance(life, now + 30 * minute);
  expect(life.action).toBe("craft");
  advance(life, now + 55 * minute);
  expect(life).toMatchObject({ icons: 0, digits: 0, level: 1 });
  const dusk = now + 12 * 60 * minute + 50 * minute;
  const camp = createLife(dusk, 11);
  interact(camp, "walk", dusk);
  advance(camp, dusk + 10 * minute);
  expect(camp.action).toBe("camp");
});
test("同一时刻只结算一次，长离线能恢复，持续多日可以建成阁楼", () => {
  for (let seed = 1; seed <= 12; seed++) {
    const life = createLife(now, seed);
    for (let i = 1; i < 15; i++) {
      const at = now + 24 * 60 * minute * i;
      advance(life, at);
      expect(advance(life, at)).toEqual([]);
      expect(Math.min(life.digits, life.icons, life.flowers, life.energy, life.food)).toBeGreaterThanOrEqual(
        0,
      );
    }
    expect(describe(life, life.at).house).toBe("观星阁楼");
    expect(advance(life, now + 99999 * minute).length).toBeLessThan(100);
  }
});
test("连续深夜活动会被记住，后台空闲不计入，关闭感知会清除七天统计", async () => {
  const { pet, clock, close } = fixture();
  try {
    for (let i = 0; i < 3; i++) {
      clock(now + (13 + i * 24) * 60 * minute);
      const result = await pet.request({ op: "tick", active: true });
      if (i === 2)
        expect(result).toMatchObject({
          greeting: expect.stringContaining("这几天"),
          life: { rhythm: { days: 3, minutes: 3, lateDays: 3 } },
        });
      await pet.request({ op: "tick", active: false });
    }
    const result = await pet.request({ op: "save", prefs: { awareness: false } });
    expect(result).toMatchObject({ life: { rhythm: { days: 0, minutes: 0, lateDays: 0 } } });
  } finally {
    close();
  }
});
