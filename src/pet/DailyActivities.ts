import type { Fact, Life } from "./Life.js";
import { day } from "./LocalTime.js";

// Free play has no workshop ticket. Only accept known animation identifiers,
// never labels or content copied from the page.
export const shows = {
  preview: "代码跳格子", files: "文件巡游", stairs: "文字登山", rail: "沿栏攀爬", hide: "捉迷藏",
  run: "沿边兜风", tunnel: "输入框潜水", chute: "云端跳伞", hook: "飞钩攀岩", jet: "火箭背包",
  plane: "纸飞机快递", balloon: "气球旅行", bugs: "像素 Bug 大作战", spy: "特工潜入", stars: "星座魔法师",
  snack: "点心时间", rest: "休息一下", pocket: "神奇口袋", kick: "图标杂技", push: "大力搬运工",
  stamp: "拓印图标", swing: "图标秋千", fishing: "图标垂钓", trampoline: "按钮蹦床", yoYo: "图标悠悠球",
  melt: "水滴魔术", surf: "输入框冲浪", bump: "跳起来顶字", ram: "撞飞文字", mine: "方块敲敲乐",
  trace: "拓印数字", magic: "数字魔法", snow: "漫天飞雪", rain: "云间细雨", cloud: "流云漫游",
  mist: "晨雾弥漫", storm: "远方雷雨", christmas: "圣诞奇遇",
};

const names: Record<Life["action"], string> = {
  work: "清点物资", duty: "巡视工作台", home: "整理背包", visit: "陪伴", nap: "睡觉", camp: "露营",
  shelter: "躲避坏天气", tea: "下午茶", music: "听音乐", meal: "吃饭", snowman: "堆雪人",
  make: "制作礼物", draw: "画画", craft: "制作手工", garden: "照料窗边的花", tend: "照料菜苗",
  digits: "寻找数字拓印", icons: "寻找图标印章", travel: "旅行", pack: "打包行李",
  play: "外出探险", explore: "外出探险",
};

export interface ActivityTimer {
  activity: string;
  since: number;
  zone?: string;
  busyMs?: number;
}
export type Change = ActivityTimer & { reset?: boolean };
export type Receipt = Pick<Fact, "at" | "activity" | "startedAt" | "progress" | "phase">;
export interface ActivityRow {
  date: string;
  activity: string;
  count: number;
  durationMs: number;
}

export function timer(life: Life, since: number): ActivityTimer {
  const phase = life.action === "travel" && life.world.journey?.phase;
  const activity = phase === "back" ? "旅行归来" : phase === "moving" ? "搬家" : names[life.action];
  return { activity, since, zone: life.zone };
}

// Midnight is not always 24 hours after the previous midnight.
function nextDay(start: number, end: number, zone?: string) {
  const date = day(start, zone);
  let lo = start, hi = end;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (day(mid, zone) === date) lo = mid;
    else hi = mid;
  }
  return hi;
}

export function currentActivity(clock: ActivityTimer, now: number): ActivityRow {
  return {
    activity: clock.activity, date: day(clock.since, clock.zone), count: 1,
    durationMs: Math.max(0, now - clock.since - (clock.busyMs ?? 0)),
  };
}

// A simulation tick can wrap up multiple activities. Keep only the open interval
// in the profile. Reading the panel never commits or restarts that interval.
export function measureActivities(initial: ActivityTimer, changes: Change[], receipts: readonly Receipt[]) {
  let clock = initial;
  const rows: ActivityRow[] = [];
  const settled = new Set<Receipt>();
  const finish = (at: number, activity = clock.activity) => {
    const row = currentActivity(clock, at);
    if (row.durationMs) rows.push({ ...row, activity });
  };
  for (const next of changes) {
    const at = next.since;
    if (at < clock.since) continue;
    if (next.reset) {
      clock = { activity: next.activity, since: at, zone: next.zone };
      continue;
    }
    const closing = next.activity !== clock.activity || next.zone !== clock.zone;
    const result = receipts.find(r => !settled.has(r) && r.at === at && r.startedAt === undefined && r.activity &&
      (r.activity === clock.activity ||
        (clock.activity === "照料菜苗" && ["播种", "浇水", "采收", "清理枯叶"].includes(String(r.activity))) ||
        (clock.activity === "照料窗边的花" && r.activity === "采收") ||
        (clock.activity === "寻找数字拓印" && r.activity === "拓印数字") ||
        (clock.activity === "寻找图标印章" && r.activity === "收集图标")));
    const label = typeof result?.activity === "string" ? result.activity : clock.activity;
    if (result) settled.add(result);
    while (day(clock.since, clock.zone) !== day(at, clock.zone)) {
      const midnight = nextDay(clock.since, at, clock.zone);
      finish(midnight, label);
      clock = { activity: clock.activity, since: midnight, zone: clock.zone };
    }
    if (closing || result) {
      finish(at, label);
      clock = next;
    }
  }
  for (const r of receipts) {
    if (settled.has(r) || (!r.activity && !r.progress)) continue;
    const labels = Array.isArray(r.activity) ? [...r.activity] : r.activity ? [r.activity] : [];
    if (r.phase) labels.push(r.phase);
    const end = r.at;
    let start = Math.min(end, r.startedAt ?? end);
    // Work on a page takes the place of the underlying idle pose.
    if (start < end && end > clock.since && clock.activity !== "外出探险" && clock.activity !== "旅行") {
      clock = { ...clock, busyMs: (clock.busyMs ?? 0) + end - Math.max(start, clock.since) };
    }
    do {
      const date = day(start, clock.zone);
      const stop = date === day(end, clock.zone) ? end : nextDay(start, end, clock.zone);
      const durationMs = stop - start;
      for (const activity of labels) rows.push({ date, activity, count: 1, durationMs });
      if (r.progress && durationMs) rows.push({ date, activity: r.progress, count: 0, durationMs });
      start = stop;
    } while (start < end);
  }
  return { clock, rows };
}
