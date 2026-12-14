import { z } from "zod";
import { dayNumber, localTime } from "./LocalTime.js";
import type { Life, Fact } from "./Life.js";
import { canProduce } from "./Decor.js";

const hour = 3600000;
const task = z.enum(["digits", "icons", "garden", "draw", "listen", "dawn"]);
export type Task = z.infer<typeof task>;
const line = (length: number) =>
  z
    .string()
    .trim()
    .min(1)
    .max(length)
    .regex(/^[^\r\n]+$/);
const steps = z
  .array(task)
  .min(1)
  .max(5)
  .refine((a) => new Set(a).size === a.length);
export const idea = z
  .object({
    title: line(22),
    why: line(80),
    gift: z.enum(["lantern", "bouquet", "letter"]),
    steps: steps.refine((a) => a.some((k) => !["dawn", "listen"].includes(k))),
    note: line(96),
  })
  .strict();
export const revision = z.object({ steps, why: line(80) }).strict();
type Idea = z.infer<typeof idea>;
export type Keepsake = Pick<Idea, "title" | "note" | "gift"> & {
  at: number;
  history: Task[];
  changed: boolean;
  hours: number;
};
export interface Wish extends Idea {
  source: "local" | "pet" | "together";
  started: number;
  done: Task[];
  ready: number;
  changed?: boolean;
  last?: string;
  drawing?: number;
  satAt?: number;
}
const descriptions = {
  digits: "拓一枚数字",
  icons: "收一枚印章",
  garden: "照料一株花",
  draw: "画一张小画",
  listen: "陪你坐一会儿",
  dawn: "等明天的晨光",
  make: "把它做完",
};
const results = {
  digits: "拓好的数字已经晾干啦。",
  icons: "给它盖了个小小的章。",
  garden: "给花浇了水，叶尖上还挂着水珠。",
  draw: "画好了一张小画。",
  listen: "和你安静地坐了一会儿。",
  dawn: "等到了早晨的光。",
};

export function dream(s: Life, plan: Idea, at: number, source: Wish["source"]) {
  const w = s.world;
  if (w.wish && source !== "together" && (w.wish.source !== "local" || w.wish.done.length)) return false;
  if (w.wish && (s.action === "make" || s.paused?.action === "make")) return false;
  if (source !== "together" && (w.nextWish ?? 0) > at) return false;
  w.wish = { ...plan, steps: [...plan.steps], source, started: at, done: [], ready: at };
  return true;
}

export function revise(s: Life, change: z.infer<typeof revision>, at: number) {
  const wish = s.world.wish;
  if (!wish || wish.changed || !wish.steps.length || change.steps.some((key) => wish.done.includes(key)))
    return false;
  if (
    wish.done.length + change.steps.length > 6 ||
    ![...wish.done, ...change.steps].some((k) => k !== "listen" && k !== "dawn")
  )
    return false;
  wish.steps = change.steps;
  wish.why = change.why;
  wish.changed = true;
  wish.ready = at;
  delete wish.drawing;
  delete wish.satAt;
  return true;
}

const shelfSize = 8;
const smallIdeas: Idea[] = [
  {
    title: "一盏晚归灯",
    gift: "lantern",
    why: "夜里回来时，也想让你一眼找到家。",
    steps: ["digits", "icons", "dawn"],
    note: "我试了几种亮度。留了最柔和的这一档，今晚不刺眼。",
  },
  {
    title: "窗边的一小束春天",
    gift: "bouquet",
    why: "想把后院的颜色，分一点给你的窗台。",
    steps: ["garden", "dawn", "draw"],
    note: "我把最歪的那朵也留了下来。它最像在朝你招手。",
  },
  {
    title: "口袋里的风景",
    gift: "letter",
    why: "想替你看看远处，画下来寄给你。",
    steps: ["draw", "icons", "listen"],
    note: "给你留了个靠窗的位置。忙完了，我们去看一会儿云吧。",
  },
  {
    title: "萤火收集瓶",
    gift: "lantern",
    why: "想把小路上见过的亮点，凑成一小瓶星光。",
    steps: ["draw", "digits", "listen"],
    note: "有一颗落在瓶底，晃一晃，整个夏夜就亮起来了。",
  },
  {
    title: "会发芽的书签",
    gift: "bouquet",
    why: "想给你读到一半的故事留个记号。",
    steps: ["garden", "icons"],
    note: "翻到这里就歇一会儿吧，剩下的页数我替你守着。",
  },
  {
    title: "寄给明天的信",
    gift: "letter",
    why: "想看看同一扇窗，傍晚和早晨的颜色差多少。",
    steps: ["draw", "dawn", "digits"],
    note: "昨天那片云已经飘远了。今天的天还空着，正好给你画。",
  },
  {
    title: "纸影小夜灯",
    gift: "lantern",
    why: "想在灯罩上剪一扇小窗，映出回家的路。",
    steps: ["draw", "garden", "icons"],
    note: "你在窗外走过的时候，墙上的小影子也会向你挥手。",
  },
  {
    title: "一小瓶晴天",
    gift: "bouquet",
    why: "想挑几片颜色最亮的花瓣，给下雨天备用。",
    steps: ["garden", "digits", "listen"],
    note: "雨落在玻璃上，花开在玻璃里。今天的晴天分你一半。",
  },
  {
    title: "两个人的邮票",
    gift: "letter",
    why: "想用一枚圆圆的数字，给我们做个邮戳。",
    steps: ["digits", "icons", "draw"],
    note: "寄件人填了 kaka，地址只写了窗边。我猜你一定收得到。",
  },
];

export function daydream(s: Life, at: number): Fact | undefined {
  const w = s.world;
  if (!w.home || w.wish || s.away || (w.nextWish ?? 0) > at) return;
  const recent = w.gifts ?? [];
  const last = recent[0]?.gift;
  const favorite =
    w.kept?.gift ??
    (s.daily.late || s.week?.some((d) => d.late) ? "lantern" : s.yard.harvested ? "bouquet" : "letter");
  const score = (p: Idea) => {
    const lastKind = recent.findIndex((item) => item.gift === p.gift);
    const lastDesign = recent.findIndex((item) => item.title === p.title);
    const novelty = lastKind < 0 ? 6 : Math.min(lastKind, 6);
    const variety = lastDesign < 0 ? 0 : lastDesign - shelfSize - 1;
    return novelty + variety + (p.gift === favorite ? 1.5 : 0);
  };
  const fresh = smallIdeas.filter((p) => p.gift !== last).sort((a, b) => score(b) - score(a));
  const candidates = fresh.filter((p) => score(p) === score(fresh[0]));
  const source = candidates[recent.length ? s.seed % candidates.length : 0];
  const plan = { ...source };
  if (source === smallIdeas[0] && (s.daily.late || s.week?.some((d) => d.late))) {
    plan.why = "前阵子很晚还见到你。想把灯调得暖一点，等你收工。";
  } else if (source === smallIdeas[1] && s.yard.firstHelp) {
    plan.why = "还记得你替我收菜的那天。想挑几朵花，放在你常坐的地方。";
  } else if (source === smallIdeas[2] && w.walks) {
    plan.why = "翻到上次散步的那页手帐。想把最喜欢的那段路也画给你。";
  }
  if (dream(s, plan, at, "local")) return { kind: "dream-" + at, at, text: plan.why };
}

export function currentWish(s: Life, at: number) {
  const wish = s.world.wish;
  if (!wish) return;
  const next = wish.steps.at(0) ?? "make";
  const wait = s.away
    ? "等回家再接着做"
    : s.sky === "rain"
      ? "等雨停了再继续"
      : ["nap", "camp", "meal"].includes(s.action)
        ? "休息好再继续"
        : next === "dawn"
          ? "等明天的晨光"
          : next === "listen"
            ? "等你来一起坐坐"
            : at < wish.ready
              ? "先收好手头的东西"
              : undefined;
  return {
    title: wish.title,
    why: wish.why,
    gift: wish.gift,
    source: wish.source,
    last: wish.last,
    done: wish.done,
    remaining: wish.steps,
    next: descriptions[next],
    wait,
  };
}

export function complete(s: Life, step: Task | "make", at: number): Fact | undefined {
  const w = s.world,
    wish = w.wish;
  if (!wish || (wish.steps.at(0) ?? "make") !== step || at < wish.ready || s.away) return;
  if (step === "make") {
    if (wish.gift !== "bouquet" && !canProduce(s, "object", at)) return;
    const { title, note, gift } = wish;
    w.gifts = [
      {
        title,
        note,
        gift,
        at,
        history: [...wish.done],
        changed: !!wish.changed,
        hours: Math.round((at - wish.started) / hour),
      },
      ...(w.gifts ?? []),
    ].slice(0, shelfSize);
    w.nextWish = at + 18 * hour;
    delete w.wish;
    w.memory = "我把一件做好的礼物放在窗台了。";
    return { kind: "gift-" + at, at, text: "做好了「" + title + "」。" + note };
  }
  if (step === "dawn") {
    const elapsed = dayNumber(at, s.zone) - dayNumber(wish.started, s.zone);
    if (elapsed < 1 || (elapsed === 1 && localTime(at, s.zone).hour < 7)) return;
  }
  if (step === "listen") {
    if (["nap", "meal", "camp", "travel", "play", "pack"].includes(s.action)) return;
    if (!wish.satAt || at - wish.satAt > 5 * 60000) {
      wish.satAt = at;
      return;
    }
    if (at - wish.satAt < 30000) return;
  }
  wish.steps.shift();
  wish.done.push(step);
  wish.ready = at + (20 + (s.seed % 41)) * 60000;
  wish.last = results[step];
  if (step === "draw") delete wish.drawing;
  return { kind: "making-" + wish.started + "-" + step, at, text: "「" + wish.title + "」" + wish.last };
}

export function nextWork(s: Life, at: number) {
  const wish = s.world.wish;
  if (!wish || s.away || at < wish.ready) return;
  const next = wish.steps.at(0);
  if (!next && wish.gift !== "bouquet" && !canProduce(s, "object", at)) return;
  if (next === "listen" || next === "dawn") return;
  return next ?? "make";
}
export function displayGift(s: Life, id: number, at: number) {
  const w = s.world;
  const selected = w.gifts?.find((g) => g.at === id);
  if (!selected || w.kept?.at === id) return;
  w.kept = { ...selected, placed: at };
  w.memory =
    "你把我做的" +
    { lantern: "小灯", bouquet: "花束", letter: "信" }[selected.gift] +
    "摆在窗边。我路过的时候又看了一眼。";
  return { kind: "kept-" + id, at, text: w.memory };
}
export function passTime(s: Life, at: number) {
  const wish = s.world.wish;
  if (!wish || s.away || at < wish.ready) return;
  if (wish.steps[0] === "dawn") return complete(s, "dawn", at);
  if (wish.steps[0] === "listen" && at - wish.ready >= 12 * hour) {
    wish.steps[0] = "draw";
    if (wish.done.includes("draw") || wish.steps.slice(1).includes("draw")) wish.steps.shift();
    wish.last = "想说的话，我先写在了纸上。";
    return { kind: "miss-" + wish.started, at, text: wish.last };
  }
}
