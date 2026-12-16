import { canProduce, pieceKey } from "./Decor.js";
import { dailyReserve, issueMaterials, type Requisition } from "./ActivityPlan.js";
import type { Fact, Life } from "./Life.js";
import { localTime } from "./LocalTime.js";

// One keepsake per day. The other jobs use the same designs as tools and
// decorations without minting duplicate pieces in the shared cabinet.
const projects = [
  ["yuleTree", "星愿圣诞树", "制作圣诞树", "扎好松枝", "安上树顶星", "给圣诞树绕彩灯", "检查小灯泡", "沿树枝缠灯串"],
  ["bauble", "雪景挂球", "制作圣诞树挂饰", "装进小雪景", "系上金色挂绳", "装点圣诞树", "挑选松枝", "挂上雪景球"],
  ["broom", "松枝扫帚", "扎松枝扫帚", "理齐松枝", "绑紧扫帚柄", "打扫圣诞小屋", "扫净窗台", "清理墙角"],
  ["wreath", "冬青花环", "编织冬青花环", "把枝条弯成圈", "缀上红果", "布置圣诞门廊", "整理冬青枝", "系上蝴蝶结"],
  ["stocking", "心愿长袜", "缝圣诞袜", "裁出袜身", "缝好绒边", "填装圣诞袜", "折好心愿纸条", "塞进糖果"],
  ["coat", "暖绒圣诞衣", "缝圣诞新衣", "裁好红绒布", "钉上小铜扣", "试穿圣诞新衣", "整理衣领", "调整帽檐"],
  ["gingerbread", "姜饼小屋", "烤姜饼小屋", "烤香姜饼墙", "挤上糖霜雪顶", "烘焙圣诞点心", "揉好姜饼面团", "给星星饼干描糖霜"],
  ["parcel", "星光礼盒", "准备圣诞礼物", "折好礼盒", "系上缎带", "包装圣诞礼物", "写祝福卡", "扎好礼物丝带"],
  ["chimes", "平安夜铜铃", "制作圣诞铃铛", "抛光小铜铃", "穿上铃舌", "排练圣诞曲", "调好铃音", "摇响小铜铃"],
  ["sleigh", "送礼雪橇", "组装送礼雪橇", "固定滑轨", "装好车厢", "装载送礼雪橇", "核对送礼清单", "码好礼物"],
] as const;
export const christmasKinds = projects.map(([kind]) => kind);
const kitchen = [
  ["cocoa", "棉花糖热可可", "煮热可可", "温牛奶融巧克力", "放上棉花糖", "分享热可可", "给你留一杯", "捧着杯子暖手"],
  ["logCake", "圣诞树桩蛋糕", "烘焙树桩蛋糕", "卷起奶油蛋糕", "用巧克力描树纹", "分享树桩蛋糕", "切好下午茶蛋糕", "留给你有红果的那块"],
  ["roast", "香草烤鸡", "准备圣诞烤鸡", "铺香草和小土豆", "刷蜂蜜烤至金黄", "享用圣诞晚餐", "把烤鸡端上桌", "分好烤鸡和配菜"],
] as const;
const serveAt = [10, 15, 18];
// Minutes for cocoa, cake and the roast. Serving dinner replaces the evening meal.
const cooking = [15, 40, 50];
const chores = [25, 30, 35, 30, 20, 15, 40, 35, 20, 25];
export const christmasFoods = kitchen.map(([kind]) => kind);
// Only store completed sections. Their geometry depends on the visible panes
// in each window, so a collapsed pane never loses its place in the design.
const installation = [
  ["lights", 8, "bauble", "悬挂顶栏彩灯", "固定灯线", "点亮小灯泡"],
  ["composer", 4, "wreath", "装点输入框", "编好松枝", "系上红丝带"],
  ["rails", 4, "chimes", "装点分栏线", "穿好金线", "挂上小铃铛"],
  ["buttons", 2, "stocking", "装点工作台按钮", "裁好缎带", "打个蝴蝶结"],
  ["sprigs", 1, "wreath", "编织顶栏冬青", "挑好冬青叶", "缀上红果"],
  ["star", 1, "yuleTree", "点亮工作台星光", "挂上金星", "检查整排彩灯"],
] as const;
const sections = installation.flatMap(([area, total, kind, activity, first, last]) =>
  Array.from({ length: total }, (_, index) => ({
    area, index, total, project: christmasKinds.indexOf(kind), activity, first, last,
  })));
const minute = 60_000;
export interface Decorations {
  year: string;
  since: number;
  done: number;
  next: number;
  paused?: number;
}
export function displayDecorations(s: Life, enabled: boolean, at: number) {
  const trim = s.decorations ??= { year: "", since: at, done: 0, next: at };
  if (!enabled) {
    trim.paused ??= at;
    if (s.action === "christmas" && s.christmas?.install !== undefined) {
      delete s.christmas.install;
      s.action = "home";
      s.until = at + 5 * minute;
    }
  } else if (trim.paused !== undefined) {
    const delay = Math.max(0, at - trim.paused);
    trim.since += delay;
    trim.next += delay;
    delete trim.paused;
  }
}

function nextSection(s: Life, at: number, year: string) {
  if (s.decorations?.paused !== undefined) return;
  if (s.decorations?.year !== year) s.decorations = { year, since: at, done: 0, next: at };
  const { since, next, done } = s.decorations;
  if (at < next || done >= sections.length) return;
  // Spread the work across two waking days. Leave the final star until
  // the end of the second day even if the first shifts finish early.
  const elapsed = (at - since) / minute;
  if (done >= sections.length / 2 && elapsed < 1440) return;
  if (done === sections.length - 1 && elapsed < 2880 - 25) return;
  return done;
}
export function christmasDay(date: string) {
  return date.slice(5, 7) === "12" && date.slice(8) >= "16" && date.slice(8) <= "25";
}
export interface Christmas {
  order?: Requisition;
  reserve?: number;
  parcels?: number;
  settled?: boolean;
  date: string;
  count: number;
  chores?: number;
  started: number;
  index: number;
  making: boolean;
  resumeAt: number;
  dish?: number;
  cooked?: number[];
  served?: number[];
  install?: number;
}
export function prepareChristmas(s: Life, at: number) {
  const { date, hour } = localTime(at, s.zone);
  if (hour < 7 || hour >= 21 || !christmasDay(date)) return;
  const previous = s.christmas?.date === date ? s.christmas : undefined;
  if (previous && at < previous.resumeAt) return;
  const count = previous?.count ?? 0;
  const first = Number(date.slice(8)) - 16;
  const making = !count && !s.world.cabinet?.pieces[pieceKey("", "christmas-" + date)] && canProduce(s, "object", at);
  // Meals and installation steps must not skip stations in the household rotation.
  const index = (first + (previous?.chores ?? 0) * 3) % projects.length;
  const cooked = previous?.cooked ?? [];
  const dish = serveAt.findIndex((meal, i) => hour >= meal - 2 && hour < meal && !cooked.includes(i));
  s.christmas = {
    date, count, index, making, started: at, resumeAt: at,
    reserve: previous?.reserve ?? dailyReserve, parcels: previous?.parcels ?? 0,
    cooked, served: previous?.served ?? [], chores: previous?.chores ?? 0,
  };
  if (!making && dish >= 0) {
    s.christmas.dish = dish;
    s.christmas.making = true;
    return cooking[dish];
  } else if (!making) {
    const install = nextSection(s, at, date.slice(0, 4));
    if (install !== undefined) {
      s.christmas.install = install;
      s.christmas.index = sections[install].project;
      return 25;
    }
  }
  return making ? 25 : chores[index];
}

export function serveChristmas(s: Life, date: string, hour: number, at: number) {
  const job = s.christmas;
  const dish = serveAt.indexOf(hour);
  if (!job || job.date !== date || !job.cooked?.includes(dish) || job.served?.includes(dish)) return false;
  job.dish = dish;
  delete job.order;
  delete job.settled;
  delete job.install;
  job.started = at;
  job.making = false;
  return true;
}

export function workshopTask(s: Life, now: number) {
  const job = s.christmas;
  if (!job || s.action !== "christmas") return;
  const [kind, title, craft, cut, assemble, chore, setup, finish] =
    job.dish === undefined ? projects[job.index] : kitchen[job.dish];
  const progress = Math.min(1, Math.max(0, (now - job.started) / Math.max(1, s.until - job.started)));
  if (job.install !== undefined) {
    const { area, index, total, activity, first, last } = sections[job.install];
    return {
      kind, title, id: pieceKey("", "christmas-tool-" + kind), making: false, dish: false,
      activity, step: progress < .5 ? first : last, half: progress < .5 ? 1 : 2,
      install: { area, index, total, progress },
    };
  }
  const steps = job.making ? [cut, assemble] : [setup, finish];
  return {
    kind, title, id: pieceKey("", "christmas-tool-" + kind), making: job.making,
    activity: job.making ? craft : chore, dish: job.dish !== undefined,
    step: steps[progress < 0.5 ? 0 : 1], half: progress < 0.5 ? 1 : 2,
  };
}

export function christmasStatus(s: Life, now: number, date: string) {
  if (!christmasDay(date)) return;
  const trim = s.decorations;
  const done = trim?.year === date.slice(0, 4) ? trim.done : 0;
  return {
    day: Number(date.slice(8)), count: s.christmas?.date === date ? s.christmas.count : 0,
    job: workshopTask(s, now),
    decorations: trim?.paused === undefined ? {
      done, total: sections.length,
      parts: Object.fromEntries(installation.map(([area, total]) =>
        [area, sections.slice(0, done).filter(section => section.area === area).length / total])),
    } : undefined,
  };
}

export function finishChristmas(s: Life, at: number): Fact | undefined {
  const job = s.christmas;
  const task = workshopTask(s, at);
  if (!task || !job || job.settled || at < s.until) return;
  if (!issueMaterials(s, task, at)) return;
  job.settled = true;
  job.count++;
  // A short break for the garden and animals after a run of workshop jobs.
  job.resumeAt = at + (job.count % 3 ? 0 : 15 * minute);
  s.stamina = Math.max(0, (s.stamina ?? 90) - (job.making ? 5 : 2));
  if (job.install !== undefined) {
    const trim = s.decorations;
    if (!trim || trim.paused !== undefined || trim.done !== job.install) return;
    trim.done++;
    trim.next = at + 25 * minute;
    return { at, kind: "christmas", text: task.activity + " · " + trim.done + "/" + sections.length, activity: task.activity };
  }
  if (!job.making && !task.dish) job.chores = (job.chores ?? 0) + 1;
  if (task.kind === "parcel") job.parcels = (job.parcels ?? 0) + 1;
  if (!task.making && task.kind === "sleigh") job.parcels = Math.max(0, (job.parcels ?? 0) - 1);
  if (!job.making && task.kind === "gingerbread") s.food = Math.min(100, s.food + 4);
  if (!job.making && task.kind === "chimes") s.energy = Math.min(100, s.energy + 3);
  let text = task.step + "，小屋又多了一点圣诞气息。";
  if (job.dish !== undefined) {
    if (!task.making) {
      (job.served ??= []).push(job.dish);
      const dinner = task.kind === "roast";
      s.food = Math.min(100, s.food + (dinner ? 58 : 12));
      s.energy = Math.min(100, s.energy + (dinner ? 18 : 10));
      s.stamina = Math.min(100, s.stamina + (dinner ? 26 : 12));
      return { at, kind: "christmas", text: task.step + "。", activity: task.activity };
    }
    (job.cooked ??= []).push(job.dish);
    text = task.title + "做好了，等到开饭一起分享。";
  }
  if (task.making && (task.dish || canProduce(s, "object", at))) {
    const cabinet = s.world.cabinet ??= { revision: 0, pieces: {} };
    // Keep one display copy of each recipe per season. Re-cooking it does
    // not reset a manually stored or placed item or consume a building slot.
    const key = pieceKey("", "christmas-" + (task.dish ? job.date.slice(0, 4) + "-" + task.kind : job.date));
    if (!cabinet.pieces[key]) {
      cabinet.pieces[key] = {
        kind: task.kind, title: task.title, made: at, start: at, createdDay: job.date,
        city: s.world.home ?? s.world.here ?? "", recipe: task.dish,
      };
      cabinet.revision++;
      if (!task.dish) text = "今天做的「" + task.title + "」已经摆好啦。";
    }
  }
  return { at, kind: "christmas", text, activity: task.activity };
}
