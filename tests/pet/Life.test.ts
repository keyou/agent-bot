import { expect, test } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { parse } from "yaml";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { advance, collect, describe, createLife, minute, interact } from "../../src/pet/Life.js";
import { Companion } from "../../src/pet/Companion.js";
import { PetStore } from "../../src/pet/Store.js";
import { pieceKey } from "../../src/pet/Decor.js";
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
      expect(fresh.pragma("user_version", { simple: true })).toBe(6);
      const record = JSON.parse(fresh.prepare("SELECT data FROM profile").pluck().get() as string);
      expect(record).not.toHaveProperty("prefs");
      expect(parse(readFileSync(join(dir, "kaka.yaml"), "utf8"))).toEqual({
        awareness: false, showRoutes: false, showDecorations: false, weatherStrength: 40, backgroundStrength: 20,
        previousWeatherStrength: 40, previousBackgroundStrength: 20, revision: 0,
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
test("kaka 偏好迁移失败保留旧存档，迁移只补齐一次，不覆盖 YAML", () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-yaml-"));
  const file = join(dir, "kaka.yaml");
  const db = new Database(join(dir, "pet.sqlite"));
  try {
    db.exec("CREATE TABLE profile (id INTEGER PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=2;");
    const prefs = { awareness: true, hidePet: true, showRoutes: true };
    db.prepare("INSERT INTO profile VALUES (1,?)").run(JSON.stringify({ life:createLife(now, 1), prefs }));
    const saved = () => JSON.parse(db.prepare("SELECT data FROM profile").pluck().get() as string);
    writeFileSync(file, "hidePet: [");
    expect(() => new PetStore(dir, now)).toThrow();
    expect(saved().prefs).toEqual(prefs);
    expect(db.pragma("user_version", { simple: true })).toBe(2);
    writeFileSync(file, "# Preserve this\nhidePet: false\nmode: quiet\n");
    const store = new PetStore(dir, now);
    try {
      expect(store.profile.prefs).toMatchObject({ hidePet:false, showRoutes:true });
      store.updateSettings({ mode:"super", alerts:false, seasons:false }, true);
      expect(store.profile.prefs).toMatchObject({ mode:"quiet", alerts:false, seasons:false });
      store.updateSettings({ weatherStrength: 70 });
      expect(readFileSync(file, "utf8")).toContain("# Preserve this");
      expect(saved()).not.toHaveProperty("prefs");
    } finally { store.close(); }
    writeFileSync(file, "weatherStrength: 15\n");
    const reopened = new PetStore(dir, now);
    try {
      reopened.updateSettings({ alerts:false }, true);
      expect(reopened.profile.prefs).toMatchObject({ weatherStrength:15, showRoutes:false });
      expect(readFileSync(file, "utf8")).toBe("weatherStrength: 15\n");
    } finally { reopened.close(); }
  } finally {
    db.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("每日活动在当地午夜分摊睡眠时间，跨任务和重启保留，拒绝的操作和刷新不增加次数", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-days-"));
  let at = Date.UTC(2026, 11, 13, 15, 59, 30);
  let pet = new Companion(dir, () => at);
  try {
    await pet.request({ op: "tick", active: true, zone: "Asia/Singapore" });
    const pat = { op: "care", action: "pat" };
    await pet.request(pat, { city: "one" });
    await expect(pet.request(pat)).rejects.toThrow();
    at += 6000;
    await pet.request(pat, { city: "two" });
    at += 30000;
    await pet.request(pat);
    const expected = { revision: 4, current: { date: "2026-12-14", activity: "睡觉", count: 1, durationMs: 6000 }, rows: [
      { date: "2026-12-14", activity: "被摸摸头", count: 1, durationMs: 0, untimed: 0 },
      { date: "2026-12-13", activity: "被摸摸头", count: 2, durationMs: 0, untimed: 0 },
      { date: "2026-12-13", activity: "睡觉", count: 1, durationMs: 30000, untimed: 0 },
    ] };
    expect(await pet.request({ op: "achievements" })).toEqual(expected);
    expect(await pet.request({ op: "achievements", after: 3 })).toEqual({ ...expected, rows: [expected.rows[0]] });
    expect(await pet.request({ op: "open" })).toMatchObject({ shelf: { activityRevision: 4 } });
    pet.close();
    pet = new Companion(dir, () => at);
    expect(await pet.request({ op: "achievements" })).toEqual(expected);
    expect(await pet.request({ op: "achievements", after: 4 })).toEqual({ ...expected, rows: [] });
    expect(await pet.request({ op: "tick", active: true })).not.toHaveProperty("rows");
  } finally {
    pet.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("旧作品按当地制作日补记成就，重新摆放不改变归属日期", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-gallery-"));
  try {
    const life = createLife(now, 11);
    life.zone = "Asia/Singapore";
    life.world.cabinet = { revision: 1, pieces: {
      flower: { kind: "flowers", city: "one", made: Date.UTC(2026, 11, 11, 17), start: now },
    } };
    const db = new Database(join(dir, "pet.sqlite"));
    try {
      db.exec("CREATE TABLE profile (id INTEGER PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=2;");
      db.prepare("INSERT INTO profile VALUES (1,?)").run(JSON.stringify({ life, prefs: { awareness: true } }));
    } finally { db.close(); }
    const pet = new Companion(dir, () => now);
    try {
      expect(await pet.request({ op: "collection" })).toMatchObject({
        items: [{ id: "flower", createdDay: "2026-12-12", at: now }],
      });
      expect(await pet.request({ op: "achievements" })).toMatchObject({
        revision: 1, rows: [{ date: "2026-12-12", activity: "种花", count: 1, untimed: 1, durationMs: 0 }],
      });
    } finally { pet.close(); }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
test.each([false, true])("补记第三版成就，去除重复足迹，保留已有次数，增量拉取和重启都不重复（已有记录 %s）", (partial) => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-recover-"));
  let store = new PetStore(dir, now);
  try {
    const { life } = store.profile;
    life.zone = "Asia/Singapore";
    life.world.home = "one";
    const marks = [
      { kind: "workshop-plant", at: now - 50, text: "" },
      { kind: "workshop-help", at: now - 40, text: "" },
      { kind: "workshop-swing", at: now - 30, text: "" },
      { kind: "workshop-swing", at: now - 20, text: "" },
      { kind: "workshop-water", at: now - 15, text: "" },
      { at: now - 10, text: "不从摘要推算活动次数" },
    ];
    life.world.places.push({
      id: "one", visits: 1, last: now, marks,
      tree: { planted: now - 60, watered: now - 60, days: 1 },
      sites: [
        { area: "chat", type: "edge", shape: "bar", slot: 1, at: now - 50, item: "bloom", watered: now - 15 },
        { area: "files", type: "edge", shape: "bar", slot: 2, at: now - 45, item: "bloom", watered: now - 13 },
      ],
    });
    life.world.cabinet = { revision: 3, pieces: {
      [pieceKey("one", "bloom-" + (now - 50) + "-1")]: {
        kind: "bloom", city: "one", made: now - 50, pickedAt: now - 5, irrigated: now - 6,
      },
      [pieceKey("", "pasture-flowers-" + now)]: { kind: "flowers", city: "two", made: now },
      rabbit: { kind: "rabbit", city: "one", made: now - 55, fedAt: now - 5 },
      swing: { kind: "swing", city: "one", made: now - 30 },
      ai: { kind: "creation", city: "one", made: now - 18 },
    } };
    store.save(partial ? [{ at: now, activity: ["播种", "采收", "采收"] }] : []);
    const before = store.activityRevision;
    store.close();
    const db = new Database(join(dir, "pet.sqlite"));
    try {
      db.exec("ALTER TABLE daily_activities DROP COLUMN duration_ms; ALTER TABLE daily_activities DROP COLUMN untimed");
      db.pragma("user_version = 3");
    } finally { db.close(); }
    store = new PetStore(dir, now);
    const result = store.achievements();
    expect(result.rows.every(row => row.date === "2026-12-14")).toBe(true);
    expect(Object.fromEntries(result.rows.map(row => [row.activity, row.count]))).toEqual({
      "播种": 3, "采收": partial ? 2 : 1, "浇水": 3, "种树": 1, "喂养动物": 1, "召唤小帮手": 1,
      "组装秋千": 1, "荡秋千": 1, "AI 创作": 1,
    });
    expect(result.revision).toBe(partial ? 14 : 13);
    expect(store.achievements(before).rows).toEqual(result.rows.filter(row => !partial || row.activity !== "采收"));
    store.close();
    store = new PetStore(dir, now);
    expect(store.achievements()).toEqual(result);
    store.profile.life.stamina = 17;
    store.save([{ at: now, activity: "播种" }]);
    expect(store.achievements(result.revision)).toEqual({
      revision: result.revision + 1, rows: [{ date: "2026-12-14", activity: "播种", count: 4, untimed: 3, durationMs: 0 }],
    });
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
test("一夜的睡眠只在醒来时记一次成就", () => {
  const start = Date.UTC(2026, 11, 13, 23);
  const life = createLife(start, 2);
  life.zone = "UTC";
  const events = advance(life, start + 9 * 60 * minute);
  expect(events.filter(e => e.activity === "睡觉")).toHaveLength(1);
});
test("未调整过设置的旧存档使用新背景强度并关闭工作台装扮，手动选择跨重启保留", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-background-"));
  try {
    const db = new Database(join(dir, "pet.sqlite"));
    try {
      db.exec("CREATE TABLE profile (id INTEGER PRIMARY KEY, data TEXT NOT NULL); PRAGMA user_version=2;");
      const prefs = { awareness: true, backgroundStrength: 40, previousBackgroundStrength: 40, showDecorations: true, revision: 0 };
      db.prepare("INSERT INTO profile VALUES (1,?)").run(JSON.stringify({ life: createLife(now, 1), prefs }));
    } finally { db.close(); }
    const pet = new Companion(dir, () => now);
    try {
      expect(await pet.request({ op: "open" })).toMatchObject({
        prefs: { backgroundStrength: 20, previousBackgroundStrength: 20, weatherStrength: 40, showDecorations: false },
      });
      await pet.request({ op: "save", prefs: { backgroundStrength: 40, showDecorations: true } });
    } finally { pet.close(); }
    const reopened = new Companion(dir, () => now);
    try {
      expect(await reopened.request({ op: "open" })).toMatchObject({
        prefs: { backgroundStrength: 40, previousBackgroundStrength: 40, showDecorations: true, revision: 1 },
      });
    } finally { reopened.close(); }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
test("天气默认 40%，背景默认 20%，分项保存，关闭前的强度跨任务和服务重启保留", async () => {
  const dir = mkdtempSync(join(tmpdir(), "kaka-effects-"));
  let pet = new Companion(dir, () => now);
  const save = (prefs: object) => pet.request({ op: "save", prefs }, { city: "first" });
  try {
    pet.chatStarted();
    expect(await pet.request({ op: "open" })).toMatchObject({
      prefs: { showRoutes: false, weatherStrength: 40, backgroundStrength: 20, previousBackgroundStrength: 20, revision: 0 },
    });
    await save({ weatherStrength: 150 });
    await save({ backgroundStrength: 65 });
    expect(await save({ weatherStrength: 0 })).toMatchObject({
      prefs: { weatherStrength: 0, previousWeatherStrength: 150, backgroundStrength: 65, awareness: true },
      life: { daily: { chats: 1 } },
    });
    await save({ awareness: false });
    await save({ hidePet: true });
    await save({ hidePieces: true });
    await save({ hidePet: false });
    await save({ showRoutes: true });
    for (const patch of [{}, { hidePet: 1 }, { hidePieces: "true" }, { showRoutes: 1 }, { weatherStrength: -1 }, { backgroundStrength: 151 },
      { weatherStrength: 12.5 }, { revision: 1 }, { backgroundStrength: "40" }])
      await expect(save(patch)).rejects.toThrow();
    pet.close();
    pet = new Companion(dir, () => now);
    expect(await pet.request({ op: "tick", active: false }, { city: "second" })).toMatchObject({
      prefs: {
        awareness: false, weatherStrength: 0, previousWeatherStrength: 150,
        backgroundStrength: 65, previousBackgroundStrength: 65, revision: 8, showRoutes: true,
        hidePet: false, hidePieces: true,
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
test("有材料时制作，雨中打断采集，夜晚在家休息", () => {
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
  const walker = createLife(dusk, 11);
  interact(walker, "walk", dusk);
  advance(walker, dusk + 10 * minute);
  expect(walker.action).toBe("nap");
  expect(walker.trips).toBe(0);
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
