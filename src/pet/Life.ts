import { conditions, expireWeather, weatherStep, type Winter } from "./Weather.js";
import { fresh, type Climate } from "./Climate.js";
import { cultivate } from "./Cultivation.js";
import { day, dayNumber, localTime } from "./LocalTime.js";
import { complete, currentWish, daydream, nextWork, passTime } from "./Wish.js";
import { expeditionStatus, exploreNearby } from "./Expedition.js";
import { arrive, evening, feelings, leave, newWorld, returnTrip, trace, type World } from "./World.js";
import { careForBed, cook, createYard, describeYard, settleYard, yardWork, type Yard } from "./Backyard.js";
import { expire, snack, stock, withdraw } from "./Supplies.js";
import { readyFor, paid } from "./Pasture.js";

export const minute = 60_000;
const step = 5 * minute;
const dayMs = 24 * 60 * minute;
const cap = (n: number) => Math.max(0, Math.min(100, n));
export { day };
export const activities = {
  tea: "在窗边喝下午茶",
  music: "听睡前的小曲",
  snowman: "在雪地里堆雪人",
  make: "在窗前做礼物",
  draw: "在窗边画画",
  digits: "寻找数字拓印",
  icons: "收集图标印章",
  travel: "出门看风景",
  pack: "为搬家打包",
  explore: "在异乡慢慢逛",
  garden: "照料窗边的花",
  tend: "在照料菜苗",
  craft: "在家做手工",
  meal: "吃热乎乎的点心",
  nap: "在打盹",
  camp: "在帐篷里睡觉",
  shelter: "撑着伞听雨",
  home: "在整理背包",
  play: "在附近短途旅行",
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
}
export interface Life {
  zone?: string;
  climate?: Climate;
  lastRoutine?: string;
  overnight?: boolean;
  world: World;
  yard: Yard;
  paused?: { action: Action; remaining: number };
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
  { name: "爱探险", role: "ranger", travel: 1.7, garden: 1 },
  { name: "手作迷", role: "inventor", travel: 0.85, garden: 1.4 },
  { name: "小小园丁", role: "dreamer", travel: 1, garden: 2.1 },
  { name: "爱凑热闹", role: "mischief", travel: 1.25, garden: 1 },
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
  const reason: Record<Action, string> = {
    tea: "忙了一下午，捧着杯子歇一会儿。",
    music: "把声音调小一点，给今天收个尾。",
    snowman: "先滚一个圆肚子，再围上我的红围巾。",
    make: "最后一步用手慢慢做，想给你一个小惊喜。",
    draw: "记得路上的风景，先把它画下来。",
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
    travel:
      s.world.journey?.phase === "back"
        ? "带着明信片回家去。"
        : s.world.journey?.phase === "moving"
          ? "带着菜苗和行李去新家。"
          : "给旅行手帐添一页风景。",
    pack: "出发前要收好每一颗种子。",
    explore: "今天先住在这里，走走你常走的街。",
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
  const { yard, world, winter, climate, ...profile } = s;
  const weather = conditions(s, now);
  const hour = weather.clock.hour;
  const hot = (weather.feels ?? 0) >= 30;
  const timedMeal = s.action === "meal" && [7, 12, 18].includes(hour);
  const label = timedMeal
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
  if (s.action === "shelter" && weather.storm) reason.shelter = "听见雷声了，先到屋檐下躲一躲。";
  if (s.action === "tea" && hot) reason.tea = "外面热，坐在阴凉处吃块瓜吧。";
  return {
    ...profile,
    stamina: s.stamina ?? 90,
    stock: stock(s, now),
    wish: currentWish(s, now),
    gifts: world.gifts ?? [],
    kept: world.kept,
    outing: expeditionStatus(s),
    heart: feelings(s, now),
    world: {
      walks: world.walks ?? 0,
      home: world.home,
      here: world.here,
      journey: world.journey,
      proposal: world.proposal,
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
function begin(s: Life, action: Action, at: number, minutes: number) {
  s.action = action;
  s.until = at + minutes * minute;
  if (action === "travel") s.away = true;
  if (["home", "nap", "craft", "garden"].includes(action)) s.away = false;
}
function routine(s: Life, at: number) {
  const { date, time, hour } = localTime(at, s.zone);
  const slot = date + "-" + hour;
  if (s.lastRoutine === slot) return false;
  const minutes = Number(time.slice(-2));
  const action =
    minutes < 30 && [7, 12, 18].includes(hour) && s.food < 90
      ? "meal"
      : hour === 15 && minutes < 20
        ? "tea"
        : hour === 21 && minutes >= 30
          ? "music"
          : undefined;
  if (!action) return false;
  s.lastRoutine = slot;
  begin(s, action, at, action === "meal" ? 5 : 10);
  return true;
}
function gardenJob(s: Life, at: number) {
  const job = yardWork(s, at);
  if (job && job.action !== "clear" && !readyFor(s, job.action, at)) return;
  return job;
}
function decide(s: Life, at: number) {
  const { hour } = localTime(at, s.zone);
  const inBed = s.action === "camp" || s.action === "nap";
  s.overnight = hour < 7 || hour >= 23;
  if (s.overnight || s.energy < 20 || (inBed && (s.energy < 62 || (s.stamina ?? 90) < 62)))
    return begin(s, s.away ? "camp" : "nap", at, 30);
  if ((s.stamina ?? 90) < 28)
    return snack(s, at) ? begin(s, "meal", at, 5) : begin(s, s.away ? "camp" : "nap", at, 30);
  if (routine(s, at)) return;
  if (s.food < 32) return begin(s, "meal", at, 5);
  if (s.sky === "rain") return begin(s, "shelter", at, 10);
  if (s.paused) {
    const { action, remaining } = s.paused;
    delete s.paused;
    return begin(s, action, at, remaining);
  }
  const w = s.world,
    j = w.journey;
  if (j?.phase === "moving" || j?.phase === "back" || j?.phase === "out")
    return begin(s, "travel", at, Math.max(5, Math.ceil((j.until - at) / minute)));
  if (j?.phase === "pack") return begin(s, "pack", at, Math.max(5, Math.ceil((j.until - at) / minute)));
  if (s.sky === "snow" && s.winter && s.winter.depth >= 28 && !s.winter.figure && s.energy >= 30)
    return begin(s, "snowman", at, 5);
  if (j?.phase === "stay") {
    if (at >= j.until) {
      returnTrip(s, at);
      return;
    }
    return begin(s, s.action === "explore" ? (s.seed % 2 ? "digits" : "icons") : "explore", at, 30);
  }
  if (s.away) return begin(s, "home", at, 10);
  const goal = project(s);
  const readyToCraft = s.digits >= goal.digits && s.icons >= goal.icons && s.flowers >= goal.flowers;

  if (gardenJob(s, at)) return begin(s, "tend", at, 5);
  const work = nextWork(s, at);
  if (work === "draw" && w.wish && !w.wish.drawing && exploreNearby(s, at)) {
    w.wish.drawing = s.until;
    return;
  }
  if (work) return begin(s, work, at, work === "make" ? 25 : 15);
  if (readyToCraft) return begin(s, "craft", at, 25);
  const trait = character(s);
  const scores: Partial<Record<Action, number>> = {
    digits: s.digits < goal.digits ? 4 : 0,
    icons: s.icons < goal.icons ? 4 : 0,
    garden: growth(s, at) === 100 ? 10 : trait.garden,
    travel: at < w.nextTrip ? 0 : (s.curiosity / 22) * trait.travel,
    play: 2,
    home: 1,
    visit: s.daily.minutes > 0 ? 1 + s.bond / 40 : 0,
  };
  scores[s.action] = 0;
  let draw = random(s) * Object.values(scores).reduce((sum, n) => sum + n, 0);
  for (const [act, weight] of Object.entries(scores)) {
    if ((draw -= weight) < 0) {
      if (act === "travel") {
        const roads = w.roads.filter((id) => id !== w.home);
        if (roads.length && leave(s, roads[Math.floor(random(s) * roads.length)], at)) return;
      }
      return begin(s, act as Action, at, act === "travel" ? 45 : 15 + 5 * Math.floor(random(s) * 4));
    }
  }
  begin(s, "home", at, 10);
}
function finish(s: Life, at: number, record: (text: string, kind?: string) => void) {
  const goal = project(s);
  if (s.action === "play" && s.world.wish?.drawing === s.until) {
    s.world.wish.drawing = -1;
  }
  const key = s.action;
  const milestone =
    key === "digits" || key === "icons" || key === "garden" || key === "draw" || key === "make"
      ? complete(s, key, at)
      : undefined;
  if (milestone) record(milestone.text, milestone.kind);
  switch (s.action) {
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
      if (s.winter && s.winter.depth >= 15 && !s.winter.figure) {
        s.winter.figure = { city: s.world.here, built: at, size: 100 };
        s.winter.depth -= 12;
        record("在雪地里滚了两颗雪球，插上树枝，最后把红围巾借给了它。");
      }
      break;
    case "meal": {
      s.food = cap(s.food + (s.food < 32 ? 58 : 25));
      const food = snack(s, at);
      const dish = food && withdraw(s, at, food.kind)
        ? "从小屋取出自己收的" + food.name + "，吃饱了又有力气啦。"
        : cook(s);
      s.stamina = cap((s.stamina ?? 90) + (dish ? 36 : 14));
      if (food) s.energy = cap(s.energy + 12);
      const hour = localTime(at, s.zone).hour;
      const meal = hour === 7 ? "早餐" : hour === 12 ? "午饭" : hour === 18 ? "晚饭" : "";
      record(
        dish ?? (meal ? meal + "吃饱啦，把碗洗干净，留了颗果子给你。" : "把点心烤热了一点，连指尖都暖了。"),
        dish ? "yard-meal" : meal ? "meal-" + hour : undefined,
      );
      break;
    }
    case "tend": {
      const job = gardenJob(s, at);
      const fact = job && careForBed(s, job, at, false);
      if (fact && job.action !== "clear") paid(s,job.action,at);
      if (fact) record(fact.text, fact.kind);
      break;
    }
    case "digits":
      s.digits++;
      if (milestone) break;
      record("给数字拓了个印，离" + goal.name + "又近了一步。");
      break;
    case "icons":
      s.icons++;
      if (milestone) break;
      record("收好一枚图标印章，留着做" + goal.name + "。");
      break;
    case "garden":
      if (growth(s, at) === 100) {
        s.flowers++;
        s.planted = at;
        record("收下一朵小花，给下一颗种子留了位置。");
      }
      break;
    case "pack":
    case "travel": {
      if (s.world.journey) {
        if (s.world.journey.phase === "out") s.trips++;
        const text = arrive(s, at);
        if (text) record(text, "journey-" + at);
        break;
      }
      s.trips++;
      s.curiosity = 0;
      const impressions = [
        "爬了好多级台阶，站在最高处发了一会儿呆。",
        "风把我的脚印吹散了，幸好还记得回家的路。",
        "在山坡上看了很久的云，有一朵好像你给我的小屋。",
        "带回一片小叶子，想把它夹在日记里。",
      ];
      record(
        "第 " +
          s.trips +
          " 趟远行。" +
          (s.sky === "snow" ? "棉衣上沾满了雪。" : impressions[(s.trips - 1) % impressions.length]),
      );
      break;
    }
    case "craft":
      s.digits -= goal.digits;
      s.icons -= goal.icons;
      s.flowers -= goal.flowers;
      s.level++;
      record("亲手做好了" + goal.name + "！要把今天圈起来。");
      break;
    case "explore":
    case "play":
      s.curiosity = cap(s.curiosity - 8);
      break;
    case "camp":
      record("在外面搭了帐篷。世界好大，小小的帐篷刚刚好。");
      break;
    case "shelter":
      record("雨点落在伞上，敲出了好听的节拍。");
      break;
  }
}
// An animation may end in several windows. The first matching action deadline wins.
export function collect(s: Life, action: "icons" | "digits", until: number, now: number): Fact[] {
  if (s.action !== action || s.until !== until || until <= now) return [];
  const events: Fact[] = [];
  finish(s, now, (text, kind) => {
    s.feeling = text;
    events.push({ kind: kind ?? action, text, at: now });
  });
  for (const event of events) trace(s, event);
  begin(s, s.world.journey ? "explore" : "home", now, 10);
  return events;
}
function suspend(s: Life, at: number) {
  if (
    ["travel", "pack", "digits", "icons", "craft", "garden", "make", "draw"].includes(s.action) &&
    s.until > at
  )
    s.paused = { action: s.action, remaining: Math.ceil((s.until - at) / minute) };
}
// Respond on the first visible tick even between the five-minute simulation steps.
export function alignActivity(s: Life, now: number) {
  const { hour } = localTime(now, s.zone);
  const sleeping = s.action === "camp" || s.action === "nap";
  if (hour < 7 || hour >= 23) {
    if (!sleeping) {
      suspend(s, now);
      decide(s, now);
    } else s.overnight = true;
    return;
  }
  if (sleeping && s.overnight) return decide(s, now);
  if (s.action === "shelter" && s.sky !== "rain") return decide(s, now);
  if (sleeping || ["meal", "tea", "music"].includes(s.action)) return;
  if (s.sky === "rain" && !["shelter", "craft", "draw", "make"].includes(s.action)) {
    suspend(s, now);
    decide(s, now);
  } else if (s.action === "home" || s.action === "visit") routine(s, now);
}
export function advance(s: Life, now: number): Fact[] {
  const events: Fact[] = [];
  if (now < s.at) return events;
  if (now - s.at > dayMs * 2) {
    delete s.paused;
    settleYard(s, s.at, events);
    s.at = now - dayMs;
    s.energy = 90;
    s.stamina = 90;
    s.food = 77;
    if (s.world.journey) {
      s.away = s.world.journey.phase !== "pack";
      begin(
        s,
        s.world.journey.phase === "pack" ? "pack" : s.world.journey.phase === "stay" ? "explore" : "travel",
        s.at,
        5,
      );
    } else begin(s, "home", s.at, 10);
    events.push({ kind: "return", text: "这几天把自己照顾得很好，小屋也收拾好啦。", at: s.at });
  }
  while (s.at + step <= now) {
    const t = (s.at += step);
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
    if (t >= s.until || (s.action === "shelter" && s.sky !== "rain")) {
      finish(s, t, (text, kind) => {
        s.feeling = text;
        const fact = { at: t, text, kind: kind ?? (s.action === "craft" ? "craft-" + s.level : s.action) };
        events.push(fact);
        trace(s, fact);
      });
    } else if (
      sleeping ||
      (hour >= 7 &&
        hour < 23 &&
        s.energy >= 15 &&
        (s.sky !== "rain" ||
          ["meal", "tea", "music", "craft", "make", "draw", "shelter", "home"].includes(s.action)))
    )
      continue;
    else suspend(s, t);
    decide(s, t);
    if (s.away) settleYard(s, t, events);
  }
  expireWeather(s, now);
  expire(s, now);
  alignActivity(s, now);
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
  if (now - s.lastCare < 5000 || (action === "walk" && s.world.journey)) return;
  if (
    (action === "feed" && s.food >= 95) ||
    (action === "walk" && (s.energy < 20 || s.sky === "rain")) ||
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
    const destination = s.world.roads.find((id) => id !== s.world.home);
    if (!destination || !leave(s, destination, now)) begin(s, "travel", now, 45);
  }
  if (action === "water") s.planted -= 30 * minute;
  s.feeling = lines[action];
  const event = { kind: action, at: now, text: lines[action] };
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
