import { conditions, expireWeather, shelterFor, weatherStep, type Winter } from "./Weather.js";
import { fresh, type Climate } from "./Climate.js";
import { cultivate } from "./Cultivation.js";
import { day, dayNumber, localTime } from "./LocalTime.js";
import { complete, currentWish, daydream, nextWork, passTime } from "./Wish.js";
import { expeditionStatus, exploreNearby } from "./Expedition.js";
import { evening, feelings, newWorld, trace, type World } from "./World.js";
import { careForBed, cook, createYard, describeYard, settleYard, yardWork, type Yard } from "./Backyard.js";
import { backpack, expire, snack, stock, stow, withdraw } from "./Supplies.js";
import { readyFor, paid } from "./Pasture.js";
import { canProduce } from "./Decor.js";
import { christmasDay, christmasStatus, finishChristmas, prepareChristmas, serveChristmas, workshopTask, type Christmas } from "./Christmas.js";
import { activityPlan, issueMaterials, requestMaterials } from "./ActivityPlan.js";

export const minute = 60_000;
const step = 5 * minute;
const dayMs = 24 * 60 * minute;
const cap = (n: number) => Math.max(0, Math.min(100, n));
export { day };
export const activities = {
  christmas: "在准备圣诞节",
  work: "在清点物资",
  duty: "在巡视工作台",
  tea: "在窗边喝下午茶",
  music: "听睡前的小曲",
  snowman: "在雪地里堆雪人",
  make: "在窗前做礼物",
  draw: "在窗边画画",
  digits: "寻找数字拓印",
  icons: "收集图标印章",
  garden: "照料窗边的花",
  tend: "在照料菜苗",
  craft: "在家做手工",
  cook: "在厨房备餐",
  meal: "吃热乎乎的点心",
  nap: "在打盹",
  camp: "在帐篷里睡觉",
  shelter: "撑着伞听雨",
  home: "在整理背包",
  play: "在附近散步",
  visit: "陪你待一会儿",
};
type Action = keyof typeof activities;
type Sky = "sun" | "rain" | "snow" | "cloud" | "fog";
export type Interaction = "feed" | "pat" | "walk" | "rest" | "water";
const projects = [
  { name: "窗边的小灯", digits: 4, icons: 2, flowers: 0 },
  { name: "木头小屋", digits: 8, icons: 6, flowers: 1 },
  { name: "屋顶花园", digits: 6, icons: 5, flowers: 3 },
  { name: "观星阁楼", digits: 12, icons: 8, flowers: 4 },
  { name: "旅行手帐", digits: 10, icons: 6, flowers: 2 },
];
export interface Fact {
  at: number;
  kind: string;
  text: string;
  activity?: string | string[];
  phase?: string;
  startedAt?: number;
  splitAt?: number;
  progress?: string;
}
export interface Life {
  decorations?: import("./Christmas.js").Decorations;
  christmas?: Christmas;
  began?: number;
  fieldJob?: ReturnType<typeof yardWork>;
  zone?: string;
  climate?: Climate;
  lastRoutine?: string;
  prepared?: { slot: string; dish?: string };
  inventoryAt?: number;
  overnight?: boolean;
  world: World;
  yard: Yard;
  paused?: { action: Action; remaining: number; workedMs?: number };
  born: number;
  at: number;
  seed: number;
  action: Action;
  until: number;
  sky: Sky;
  winter?: Winter;
  forecastAt: number;
  food: number;
  energy: number;
  stamina?: number;
  bond: number;
  curiosity: number;
  away: boolean;
  digits: number;
  icons: number;
  flowers: number;
  planted: number;
  trips: number;
  level: number;
  week?: { date: string; minutes: number; chats: number; late: boolean }[];
  daily: { date: string; minutes: number; chats: number; late: boolean; lastMinute: number };
  lastCare: number;
  lastGreeting: number;
  feeling: string;
}
export function createLife(now: number, seed: number): Life {
  return {
    born: now,
    world: newWorld(),
    yard: createYard(now),
    at: now,
    seed,
    action: "home",
    until: now + step,
    sky: "sun",
    forecastAt: now + step * 5,
    food: 78,
    energy: 87,
    stamina: 90,
    bond: 5,
    curiosity: 60,
    away: false,
    digits: 0,
    icons: 0,
    flowers: 0,
    planted: now,
    trips: 0,
    level: 0,
    daily: { date: day(now), minutes: 0, chats: 0, late: false, lastMinute: -1 },
    lastCare: 0,
    lastGreeting: 0,
    feeling: "今天开始，这里就是我的家啦。",
  };
}
function random(s: Life) {
  s.seed = (Math.imul(1664525, s.seed) + 1013904223) >>> 0;
  return s.seed / 4294967296;
}
const traits = [
  { name: "爱探险", role: "ranger", garden: 1 },
  { name: "手作迷", role: "inventor", garden: 1.4 },
  { name: "小小园丁", role: "dreamer", garden: 2.1 },
  { name: "爱凑热闹", role: "mischief", garden: 1 },
];
function character(s: Life) {
  return traits[(s.born + s.level) % traits.length];
}
function project(s: Life) {
  const last = projects.length - 1;
  if (s.level <= last) return projects[s.level];
  return { ...projects[last], name: "旅行手帐 · 第 " + (s.level - last + 1) + " 册" };
}
function growth(s: Life, t: number) {
  return cap(Math.floor(((t - s.planted) / (6 * 60 * minute)) * 100));
}
export function describe(s: Life, now: number) {
  const goal = project(s);
  const house = s.level >= 4 ? "观星阁楼" : s.level >= 2 ? "木头小屋" : "纸箱小屋";
  const needed = (["digits", "icons", "flowers"] as const).filter((k) => s[k] < goal[k]);
  const holiday = christmasStatus(s, now, day(now, s.zone));
  const plan = activityPlan(s, holiday?.job, now);
  const reason: Record<Action, string> = {
    christmas: plan?.label ?? holiday?.job?.step ?? "给小屋添一点节日气息。",
    work: "核对背包和仓库里的存货，数完再出门。",
    duty: "检查窗沿、按钮和桌角，记下要收拾的地方。",
    tea: "忙了一下午，捧着杯子歇一会儿。",
    music: "把声音调小一点，给今天收个尾。",
    snowman: "先滚一个圆肚子，再围上我的红围巾。",
    make: "最后一步用手慢慢做，想给你一个小惊喜。",
    draw: "记得路上的风景，先把它画下来。",
    cook: "看看后院收了什么，做顿热饭。",
    meal: "给小肚子充充电，再接着忙。",
    nap: "攒足精神，醒来再继续。",
    camp:
      s.sky === "rain"
        ? "帐篷里很暖，听着雨声做个好梦。"
        : s.sky === "snow"
          ? "外面飘着雪，我钻进了暖暖的睡袋。"
          : "离家有点远，今晚看着星星入睡。",
    shelter: "雨停了再出发，背包里的宝贝都在。",
    digits: "想给「" + goal.name + "」凑齐数字。",
    icons: "还缺做「" + goal.name + "」的印章。",
    craft: "材料都齐了！",
    garden: "等一朵花，做一份纪念。",
    tend: "趁着天好，去看看菜畦里有什么活儿。",
    visit: "喜欢听你敲键盘的声音。",
    play: "带上放大镜，给今天画一张明信片。",
    home: "把今天的宝贝收好。",
  };
  const trait = character(s);
  const week = [...(s.week ?? []), s.daily];
  const rhythm = {
    days: week.filter((d) => d.minutes > 0).length,
    lateDays: week.filter((d) => d.late).length,
    minutes: week.reduce((total, d) => total + d.minutes, 0),
    chats: week.reduce((total, d) => total + d.chats, 0),
  };
  const { yard, world, winter, climate, decorations, ...profile } = s;
  const weather = conditions(s, now);
  const hour = weather.clock.hour;
  const hot = (weather.feels ?? 0) >= 30;
  const timedMeal = s.action === "meal" && [7, 12, 18].includes(hour);
  let label = timedMeal
    ? hour === 7
      ? "在吃早餐"
      : hour === 12
        ? "在吃午饭"
        : "在吃晚饭"
    : s.action === "nap" && s.overnight
      ? "在小屋睡觉"
      : s.action === "tea" && hot
        ? "切了一块西瓜消暑"
        : activities[s.action];
  if (holiday?.job) label = "在" + holiday.job.activity;
  if (s.action === "shelter" && weather.shelter) {
    const shelter = {
      rain: [activities.shelter, weather.storm ? "听见雷声了，先到屋檐下躲一躲。" : reason.shelter],
      snow: ["裹着棉衣看雪", "捧杯热饮，等雪小一点再出门。"],
      fog: ["在窗边等雾散", "看不清远处的路，等雾散了再去逛逛。"],
      wind: ["在屋里避风", "风吹得树梢直晃，今天就在屋里歇一歇。"],
      heat: ["在阴凉处乘凉", "先吃块凉西瓜，太阳没那么晒了再出门。"],
      cold: ["在屋里取暖", "外面有点冻脚，暖和了再出门。"],
    } as const;
    [label, reason.shelter] = shelter[weather.shelter];
  }
  if (s.action === "tea" && hot) reason.tea = "外面热，坐在阴凉处吃块瓜吧。";
  return {
    ...profile,
    christmas: holiday,
    plan,
    stamina: s.stamina ?? 90,
    stock: stock(s, now),
    pack: backpack(s),
    wish: currentWish(s, now),
    gifts: world.gifts ?? [],
    kept: world.kept,
    outing: expeditionStatus(s),
    heart: feelings(s, now),
    world: {
      walks: world.walks ?? 0,
      home: world.home,
      here: world.here,
      memory: world.memory,
    },
    yard: describeYard(yard, now, s.zone),
    rhythm,
    personality: trait.name,
    role: trait.role,
    age: Math.max(1, 1 + dayNumber(now, s.zone) - dayNumber(s.born, s.zone)),
    house,
    goal,
    needed,
    progress: growth(s, now),
    label,
    reason:
      world.wish &&
      (s.action === "make" || world.wish.steps[0] === s.action || world.wish.drawing === s.until)
        ? world.wish.why
        : reason[s.action],
    keepsakes: projects.slice(0, s.level).map((p) => p.name),
    night: weather.night,
    weather,
  };
}
function begin(s: Life, action: Action, at: number, minutes: number, workedMs = 0) {
  s.action = action;
  s.began = at - workedMs;
  s.fieldJob = action === "tend" ? gardenJob(s, at) : undefined;
  if (action === "christmas" && s.christmas) {
    s.christmas.order = requestMaterials(s, workshopTask(s, at), at);
    if ((s.christmas.order?.missing.length ?? 0) > (s.christmas.reserve ?? Infinity)) {
      // Skip today's underfunded chore instead of retrying it every five minutes.
      if (s.christmas.dish === undefined && !s.christmas.making)
        s.christmas.chores = (s.christmas.chores ?? 0) + 1;
      s.christmas.resumeAt = at + 15 * minute;
      begin(s, "visit", at, 5);
    }
  }
  s.until = at + minutes * minute;
  if (["home", "nap", "craft", "garden"].includes(action)) s.away = false;
}
const mealMinutes: Partial<Record<number, number>> = { 7: 20, 12: 25, 18: 30 };
function routine(s: Life, at: number) {
  const { date, time, hour } = localTime(at, s.zone);
  const slot = date + "-" + hour;
  const minutes = Number(time.slice(-2));
  if (hour === 12 && minutes >= 30 && s.lastRoutine === slot) {
    s.lastRoutine = slot + "-nap";
    begin(s, s.away ? "camp" : "nap", at, 30);
    return true;
  }
  if (s.lastRoutine === slot || s.lastRoutine === slot + "-nap") return false;
  if (serveChristmas(s, date, hour, at)) {
    s.lastRoutine = slot;
    begin(s, "christmas", at, hour === 18 ? 30 : 15);
    return true;
  }
  const meal = mealMinutes[hour];
  if (meal && minutes < 40 && (s.food < 95 || s.prepared?.slot === slot)) begin(s, "meal", at, meal);
  else if (hour === 15 && minutes < 20) begin(s, "tea", at, 15);
  else if (hour === 21 && minutes >= 30) begin(s, "music", at, 30);
  else return false;
  s.lastRoutine = slot;
  return true;
}
function gardenJob(s: Life, at: number) {
  const job = yardWork(s, at);
  if (job && job.action !== "clear" && !readyFor(s, job.action, at)) return;
  return job;
}
function canMakeSnowman(s: Life, at: number) {
  return s.sky === "snow" && s.winter && s.winter.depth >= 28 && !s.winter.figure && s.energy >= 30 &&
    canProduce(s, "object", at);
}
function startInventoryIfDue(s: Life, at: number) {
  if (s.world.pack?.length || at - (s.inventoryAt ?? -Infinity) < 120 * minute) return false;
  if (s.at + step - at < 30_000) return false;
  s.inventoryAt = at;
  begin(s, "work", at, 0.5);
  return true;
}
function holidayShift(s: Life, at: number, busy: boolean, weather: ReturnType<typeof shelterFor>) {
  // A visible handoff gets one tick. Missing UI or a stored backpack must not
  // hold up indoor work for the rest of the day.
  const parcel = s.world.pack?.[0];
  if (busy || (parcel && at - parcel.at < step)) return begin(s, "visit", at, 5);
  const { hour, time, date } = localTime(at, s.zone);
  const minutes = Number(time.slice(-2));
  const next = [10, 12, 15, 18].find(h => h > hour) ?? 21;
  const untilBreak = (next - hour) * 60 - minutes;
  const beforeNap = hour === 12 && s.lastRoutine === date + "-12";
  if (untilBreak >= 15 && !beforeNap) {
    const duration = prepareChristmas(s, at);
    if (duration) return begin(s, "christmas", at, duration);
  }
  const remaining = Math.ceil(((s.christmas?.resumeAt ?? at) - at) / minute);
  const pause = beforeNap ? 30 - minutes : Math.min(untilBreak, remaining > 0 ? remaining : 10);
  if (pause >= 10) {
    if (weather === "snow" && canMakeSnowman(s, at)) return begin(s, "snowman", at, 10);
    if (!weather && growth(s, at) === 100) return begin(s, "garden", at, 10);
  }
  if (weather) return begin(s, "shelter", at, pause);
  if (!startInventoryIfDue(s, at)) begin(s, "visit", at, pause);
}
function ordinaryBreak(s: Life, at: number, hour: number, minutes: number) {
  // Use actual gaps between orders for the kitchen, flowers and sketchbook.
  // The hour boundary keeps retrying a stalled search from taking over a meal.
  const left = 60 - minutes;
  if ((hour === 11 || hour === 17) && left >= 15 && left <= 40) return begin(s, "cook", at, left);
  if (startInventoryIfDue(s, at)) return;
  if ((hour === 8 || hour === 16) && minutes < 30) return begin(s, "garden", at, 30 - minutes);
  if ((hour === 10 || hour === 14 || hour === 20) && minutes < 30) return begin(s, "draw", at, 30 - minutes);
  return begin(s, "visit", at, Math.min(15, left));
}
function decide(s: Life, at: number, busy = false) {
  const { date, hour, time } = localTime(at, s.zone);
  const minutes = Number(time.slice(-2));
  const inBed = s.action === "camp" || s.action === "nap";
  s.overnight = hour < 7 || hour >= 23;
  if (s.overnight || s.energy < 20 || (inBed && (s.energy < 62 || (s.stamina ?? 90) < 62)))
    return begin(s, s.away ? "camp" : "nap", at, 30);
  if ((s.stamina ?? 90) < 28)
    return snack(s, at) ? begin(s, "meal", at, 5) : begin(s, s.away ? "camp" : "nap", at, 30);
  if (routine(s, at)) return;
  if (s.food < 32) return begin(s, "meal", at, 5);
  if (hour >= 21) {
    if (hour === 21 && minutes < 30) return begin(s, "draw", at, 30 - minutes);
    if (hour === 22 && minutes >= 30) return begin(s, "nap", at, 30);
    return begin(s, "visit", at, 30);
  }
  const weather = shelterFor(s, at);
  const festive = christmasDay(date);
  if (s.paused && !weather && festive && !busy) {
    // Resume a single interrupted task, never a new chain of ordinary errands.
    const { action, remaining, workedMs } = s.paused;
    delete s.paused;
    return begin(s, action, at, remaining, workedMs);
  }
  const garden = !busy && !weather && !s.away && !s.paused && gardenJob(s, at);
  if (garden) return begin(s, "tend", at, garden.action === "water" ? 10 : 15);
  if (festive) return holidayShift(s, at, busy, weather);
  if (weather === "snow" && canMakeSnowman(s, at)) return begin(s, "snowman", at, 5);
  if (weather) return begin(s, "shelter", at, 30);
  if (s.paused) {
    const { action, remaining, workedMs } = s.paused;
    delete s.paused;
    return begin(s, action, at, remaining, workedMs);
  }
  const w = s.world;
  if (s.away) return begin(s, "home", at, 10);
  const goal = project(s);
  const readyToCraft = s.digits >= goal.digits && s.icons >= goal.icons && s.flowers >= goal.flowers;

  const pending = nextWork(s, at);
  const searching = at >= (w.retrySearch ?? 0) && !w.pack?.length;
  const work = !searching && (pending === "digits" || pending === "icons") ? undefined : pending;
  if (work === "draw" && w.wish && !w.wish.drawing && exploreNearby(s, at)) {
    w.wish.drawing = s.until;
    return;
  }
  if (work) return begin(s, work, at, work === "make" ? 25 : w.pack && (work === "icons" || work === "digits") ? 5 : 15);
  if (readyToCraft) return begin(s, "craft", at, 25);
  if (w.here) {
    // Keep the long-term house project moving alongside the visible workshop.
    if (s.action === "duty" || s.action === "visit") {
      if (growth(s, at) === 100) return begin(s, "garden", at, 10);
      if (searching && s.digits < goal.digits) return begin(s, "digits", at, 5);
      if (searching && s.icons < goal.icons) return begin(s, "icons", at, 5);
    }
    if (busy) return begin(s, "visit", at, 5);
    return ordinaryBreak(s, at, hour, minutes);
  }
  const trait = character(s);
  const scores: Partial<Record<Action, number>> = {
    digits: s.digits < goal.digits ? 4 : 0,
    icons: s.icons < goal.icons ? 4 : 0,
    garden: growth(s, at) === 100 ? 10 : trait.garden,
    play: 2,
    home: 1,
    visit: s.daily.minutes > 0 ? 1 + s.bond / 40 : 0,
  };
  scores[s.action] = 0;
  let draw = random(s) * Object.values(scores).reduce((sum, n) => sum + n, 0);
  for (const [act, weight] of Object.entries(scores)) {
    if ((draw -= weight) < 0) {
      return begin(s, act as Action, at, 15 + 5 * Math.floor(random(s) * 4));
    }
  }
  begin(s, "home", at, 10);
}
const finished: Partial<Record<Action, string>> = {
  tea: "下午茶", music: "听音乐", meal: "吃饭", snowman: "堆雪人", icons: "收集图标",
  digits: "拓印数字", craft: "制作手工",
};
function finish(s: Life, at: number, emit: (fact: Fact) => void, pickedUp = false) {
  // A timed-out search did not take anything off the page.
  if (s.world.pack && !pickedUp && (s.action === "digits" || s.action === "icons")) {
    s.world.retrySearch = at + 60 * minute;
    return;
  }
  const goal = project(s);
  if (s.action === "play" && s.world.wish?.drawing === s.until) {
    s.world.wish.drawing = -1;
  }
  const key = s.action;
  const record = (text: string, kind?: string, activity = finished[key]) =>
    emit({ at, text, kind: kind ?? (key === "craft" ? "craft-" + s.level : key), activity });
  const milestone =
    key === "digits" || key === "icons" || key === "garden" || key === "draw" || key === "make"
      ? complete(s, key, at)
      : undefined;
  if (milestone) record(milestone.text, milestone.kind,
    key === "make" ? "制作礼物" : key === "draw" ? "画画" : undefined);
  switch (s.action) {
    case "christmas": {
      const fact = finishChristmas(s, at);
      if (fact) emit(fact);
      break;
    }
    case "tea":
      s.energy = cap(s.energy + 8);
      record(
        (fresh(s.climate, at)?.feels ?? 0) >= 30
          ? "天热，吃了块凉丝丝的西瓜。"
          : "捧着杯子，慢慢喝完了下午茶。",
      );
      break;
    case "music":
      s.energy = cap(s.energy + 5);
      record("给今天选了一首晚安曲，听到最后一个音才摘下耳机。");
      break;
    case "snowman":
      if (s.winter && s.winter.depth >= 15 && !s.winter.figure && canProduce(s, "object", at)) {
        s.winter.figure = { city: s.world.here, built: at, size: 100 };
        s.winter.depth -= 12;
        record("在雪地里滚了两颗雪球，插上树枝，最后把红围巾借给了它。");
      }
      break;
    case "cook": {
      const { date, hour } = localTime(at, s.zone);
      const dish = cook(s);
      s.prepared = { slot: date + "-" + hour, dish };
      record(dish ?? "洗好菜，把热饭端上桌。", "cook", "备餐");
      break;
    }
    case "meal": {
      const hour = localTime(at, s.zone).hour;
      const meal = hour === 7 ? "早餐" : hour === 12 ? "午饭" : hour === 18 ? "晚饭" : "";
      s.food = cap(s.food + (meal || s.food < 32 ? 58 : 25));
      const prepared = s.prepared?.slot === day(at, s.zone) + "-" + hour ? s.prepared : undefined;
      delete s.prepared;
      const food = !prepared && snack(s, at);
      const dish = prepared ? prepared.dish : food && withdraw(s, at, food.kind)
        ? "从小屋取出自己收的" + food.name + "，吃饱了又有力气啦。"
        : cook(s);
      s.stamina = cap((s.stamina ?? 90) + (dish ? 36 : 14));
      if (food || meal) s.energy = cap(s.energy + (meal ? 18 : 12));
      record(
        dish ?? (meal ? meal + "吃饱啦，把碗洗干净，留了颗果子给你。" : "把点心烤热了一点，连指尖都暖了。"),
        dish ? "yard-meal" : meal ? "meal-" + hour : undefined,
      );
      break;
    }
    case "tend": {
      const job = s.fieldJob ?? gardenJob(s, at);
      if (job && job.action !== "clear" && !readyFor(s, job.action, at)) break;
      const fact = job && careForBed(s, job, at, false);
      if (fact && job.action !== "clear") paid(s,job.action,at);
      if (fact && job) record(fact.text, fact.kind,
        { sow: "播种", water: "浇水", harvest: "采收", clear: "清理枯叶" }[job.action]);
      break;
    }
    case "digits":
      if (!pickedUp) s.digits++;
      if (milestone) break;
      record("给数字拓了个印，离" + goal.name + "又近了一步。");
      break;
    case "icons":
      if (!pickedUp) s.icons++;
      if (milestone) break;
      record("收好一枚图标印章，留着做" + goal.name + "。");
      break;
    case "garden":
      if (growth(s, at) === 100) {
        s.flowers++;
        s.planted = at;
        record("收下一朵小花，给下一颗种子留了位置。", undefined, "采收");
      } else {
        s.planted -= 30 * minute;
        record("给窗边的小花松了松土。", "garden", "照料窗边的花");
      }
      break;
    case "craft":
      s.digits -= goal.digits;
      s.icons -= goal.icons;
      s.flowers -= goal.flowers;
      s.level++;
      record("亲手做好了" + goal.name + "！要把今天圈起来。");
      break;
    case "play":
      s.curiosity = cap(s.curiosity - 8);
      break;
    case "camp":
      record("在外面搭了帐篷。世界好大，小小的帐篷刚刚好。");
      break;
    case "shelter":
      if (s.sky === "rain") record("雨点落在伞上，敲出了好听的节拍。");
      break;
  }
}
// An animation may end in several windows. The first matching action deadline wins.
export function collect(s: Life, action: "icons" | "digits", until: number, now: number): Fact[] {
  if (s.action !== action || s.until !== until || until <= now) return [];
  const pickedUp = !!s.world.pack;
  if (pickedUp) {
    if (!stow(s, { type: "mark", kind: action, count: 1, at: now })) return [];
    if (s.world.cabinet) s.world.cabinet.revision++;
  }
  const events: Fact[] = [];
  finish(s, now, (fact) => {
    s.feeling = fact.text;
    events.push(fact);
  }, pickedUp);
  for (const event of events) trace(s, event);
  begin(s, "home", now, 10);
  return events;
}
function suspend(s: Life, at: number) {
  if (
    ["digits", "icons", "craft", "garden", "make", "draw"].includes(s.action) &&
    s.until > at
  )
    s.paused = { action: s.action, remaining: Math.ceil((s.until - at) / minute), workedMs: Math.max(0, at - (s.began ?? at)) };
}
function needsShelter(s: Life, weather: ReturnType<typeof shelterFor>) {
  return !!weather && !["shelter", "craft", "draw", "make", "cook", "meal", "tea", "music", "christmas"].includes(s.action) &&
    !(s.action === "snowman" && weather === "snow");
}
// Respond on the first visible tick even between the five-minute simulation steps.
export function alignActivity(s: Life, now: number, busy = false) {
  const { hour } = localTime(now, s.zone);
  const sleeping = s.action === "camp" || s.action === "nap";
  if (hour < 7 || hour >= 23) {
    if (!sleeping) {
      suspend(s, now);
      decide(s, now, busy);
    } else s.overnight = true;
    return;
  }
  if (sleeping && s.overnight) return decide(s, now, busy);
  const weather = shelterFor(s, now);
  if (s.action === "shelter" && !weather) return decide(s, now, busy);
  if (sleeping || ["meal", "tea", "music"].includes(s.action)) return;
  if (needsShelter(s, weather)) {
    suspend(s, now);
    decide(s, now, busy);
  } else if (["home", "visit", "duty", "shelter"].includes(s.action)) {
    if (s.energy < 24 || s.food < 32 || (s.stamina ?? 90) < 28) {
      if (s.energy < 24) begin(s, s.away ? "camp" : "nap", now, 30);
      else decide(s, now, busy);
    } else routine(s, now);
  }
}
export function advance(
  s: Life,
  now: number,
  changed?: (at: number, reset?: boolean) => void,
  busy: boolean | ((at: number) => boolean) = false,
): Fact[] {
  const events: Fact[] = [];
  if (now < s.at) return events;
  const occupied = (at: number) => typeof busy === "function" ? busy(at) : busy;
  // An older save may still have a long patrol queued.
  if (s.action === "duty") s.until = Math.min(s.until, s.at + step);
  // A long sleep or spell of bad weather can span many simulation intervals.
  function endRest(previous: Action, at: number) {
    if ((previous === "nap" || previous === "camp") && s.action !== "nap" && s.action !== "camp")
      events.push({ at, kind: "awake", text: "睡醒啦。", activity: previous === "camp" ? "露营" : "睡觉" });
    if (previous === "shelter" && s.action !== "shelter" && !shelterFor(s, at))
      events.push({ at, kind: "sheltered", text: "从避风处出来了。", activity: "躲避坏天气" });
  }
  if (now - s.at > dayMs * 2) {
    delete s.paused;
    settleYard(s, s.at, events);
    s.at = now - dayMs;
    s.energy = 90;
    s.stamina = 90;
    s.food = 77;
    begin(s, "home", s.at, 10);
    changed?.(s.at, true);
    events.push({ kind: "return", text: "这几天把自己照顾得很好，小屋也收拾好啦。", at: s.at });
  }
  // Counting stock is exclusive and shorter than a simulation step. A late
  // heartbeat still hands the rest of the shift back at the actual deadline.
  function finishInventory(at: number) {
    if (s.action !== "work" || at < s.until) return;
    const end = s.until;
    const nextTick = s.at >= end ? s.at : s.at + step;
    begin(s, "duty", end, Math.min(4.5, (nextTick - end) / minute));
    changed?.(end);
  }
  while (s.at + step <= now) {
    const t = (s.at += step);
    finishInventory(t);
    if (s.action === "christmas" && s.christmas?.order && !s.christmas.order.paid && t >= s.christmas.started + step &&
        !issueMaterials(s, workshopTask(s, t), t)) {
      begin(s, "home", t, 5);
      changed?.(t);
    }
    const weather = weatherStep(s, t, () => random(s));
    if (weather) events.push(weather);
    cultivate(s, t);
    settleYard(s, t, events);
    const dream = daydream(s, t);
    if (dream) events.push(dream);
    const memory = passTime(s, t);
    if (memory) events.push(memory);
    const sleeping = s.action === "nap" || s.action === "camp";
    s.energy = cap(s.energy + (sleeping ? 6 : -1));
    s.stamina = cap((s.stamina ?? 90) + (sleeping ? 9 : 0));
    s.food = cap(s.food - (sleeping ? 0.2 : 1));
    s.curiosity = cap(s.curiosity + 1);
    const { hour } = localTime(t, s.zone);
    const shelter = shelterFor(s, t);
    if (t >= s.until || (s.action === "shelter" && (!shelter || (shelter === "snow" && canMakeSnowman(s, t))))) {
      finish(s, t, (fact) => {
        s.feeling = fact.text;
        events.push(fact);
        trace(s, fact);
      });
    } else if (
      sleeping ||
      (hour >= 7 &&
        hour < 23 &&
        s.energy >= 15 &&
        !needsShelter(s, shelter))
    )
      continue;
    else suspend(s, t);
    const previous = s.action;
    decide(s, t, occupied(t));
    endRest(previous, t);
    changed?.(t);
    if (s.away) settleYard(s, t, events);
  }
  finishInventory(now);
  expireWeather(s, now);
  expire(s, now);
  const beforeAlignment = s.action;
  alignActivity(s, now, occupied(now));
  endRest(beforeAlignment, now);
  settleYard(s, now, events);
  const date = day(now, s.zone);
  if (s.daily.date < date) {
    const { date: previous, minutes, chats, late } = s.daily;
    if (minutes) {
      const text = evening(s);
      events.push({ kind: "rhythm", at: (s.daily.lastMinute + 1) * minute - 1, text });
    }
    s.week = [...(s.week ?? []), { date: previous, minutes, chats, late }].filter(
      (d) => Date.parse(date) - Date.parse(d.date) < 7 * dayMs,
    );
    s.daily = { date, minutes: 0, chats: 0, late: false, lastMinute: -1 };
  }
  return events;
}
export function interact(s: Life, action: Interaction, now: number): Fact | undefined {
  if (now - s.lastCare < 5000) return;
  if (
    (action === "feed" && s.food >= 95) ||
    (action === "walk" && (s.energy < 20 || shelterFor(s, now))) ||
    (action === "water" && growth(s, now) === 100)
  )
    return;
  s.lastCare = now;
  s.bond = cap(s.bond + 1);
  const lines = {
    feed: "你给的点心，我把最后一口留了好久。",
    pat: "今天你摸了摸我的头。我偷偷开心了好一阵。",
    walk: "和你一起出门啦，沿途的风也很温柔。",
    rest: "你让我歇一会儿，那就做一个软绵绵的梦吧。",
    water: "你来给花浇了水，它又长高了一点点。",
  };
  if (action === "feed") s.food = cap(s.food + 22);
  if (action === "rest") {
    suspend(s, now);
    begin(s, s.away ? "camp" : "nap", now, 30);
  }
  if (action === "walk") {
    suspend(s, now);
    begin(s, "play", now, 15);
  }
  if (action === "water") s.planted -= 30 * minute;
  s.feeling = lines[action];
  const event = { kind: action, at: now, text: lines[action],
    activity: { feed: "吃点心", pat: "被摸摸头", walk: "一起散步", rest: "一起休息", water: "一起浇水" }[action] };
  trace(s, event);
  return event;
}
export function accompany(s: Life, now: number): Fact | undefined {
  const bucket = Math.floor(now / minute);
  if (bucket <= s.daily.lastMinute) return;
  s.daily.lastMinute = bucket;
  const { hour } = localTime(now, s.zone);
  s.daily.minutes++;
  const late = hour >= 23 || hour < 5;
  const firstLate = late && !s.daily.late;
  if (late) s.daily.late = true;
  const oftenLate = (s.week ?? []).filter((d) => d.late).length >= 2;
  const message = firstLate
    ? oftenLate
      ? "这几天常在深夜遇见你。今晚我陪你早点收工，好吗？"
      : "夜深了，我把灯调暗了一点。累了就早点休息呀。"
    : s.daily.minutes % 60 === 0
      ? "今天一起待了 " + s.daily.minutes + " 分钟。一起看看窗外吧。"
      : s.daily.chats >= 5 && s.daily.minutes % 30 === 0
        ? "今天已经聊了 " + s.daily.chats + " 轮，辛苦啦。要不要喝口水？"
        : "";
  if (!message || now - s.lastGreeting < 90 * minute) return;

  s.lastGreeting = now;
  s.feeling = message;
  return { kind: "company", at: now, text: message };
}
