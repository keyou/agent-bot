import { classify, fresh, freshness, type Reading } from "./Climate.js";
import { day, localTime } from "./LocalTime.js";
import { christmasDay } from "./Christmas.js";
import type { Fact, Life } from "./Life.js";

const minute = 60_000;
const step = 5 * minute;
const mistStart = 5;
const mistEnd = 9;
const mistHours = (hour: number) => hour >= mistStart && hour < mistEnd;
export interface Winter {
  depth: number;
  figure?: { city?: string; built: number; size: number };
  rainbowUntil?: number;
  clearing?: "rain" | "snow";
  spell?: { wet: boolean; until: number };
}

function daylight(s: Life, at: number, r = fresh(s.climate, at)) {
  if (!r) {
    const h = localTime(at, s.zone).hour;
    return h >= 6 && h < 19;
  }
  const transitions = [
    ...r.sunrise.map((time) => ({ time, day: true })),
    ...r.sunset.map((time) => ({ time, day: false })),
  ]
    .filter((e) => e.time && e.time > r.observed && e.time <= at)
    .sort((a, b) => a.time! - b.time!);
  return transitions.at(-1)?.day ?? r.daylight;
}

export function syncWeather(s: Life, at: number, reading?: Reading) {
  const c = s.climate;
  if (!c) return;
  c.next = at + (reading ? 20 : 5) * minute;
  c.failed = !reading;
  if (!reading) return;
  const wasRain = s.sky === "rain" && fresh(c, at);
  c.reading = reading;
  c.zone = reading.zone;
  s.forecastAt = reading.observed + freshness;
  s.sky = classify(reading.code).sky;
  if (s.winter) {
    delete s.winter.clearing;
    delete s.winter.spell;
  }
  if (s.sky !== "sun" && s.winter) delete s.winter.rainbowUntil;
  if (wasRain && s.sky === "sun" && daylight(s, at))
    (s.winter ??= { depth: 0 }).rainbowUntil = at + 12 * minute;
}

export function expireWeather(s: Life, at: number) {
  if (s.climate?.reading && !fresh(s.climate, at)) {
    delete s.climate.reading;
    s.sky = "cloud";
    s.forecastAt = at + 6 * step;
  }
  // Also runs between simulation steps, on restore and after a time zone change.
  if (!s.climate?.reading && s.sky === "fog" && !mistHours(localTime(at, s.zone).hour)) {
    s.sky = "sun";
    s.forecastAt = at + 6 * step;
  }
}

function simulate(s: Life, ground: Winter, t: number, light: boolean, random: () => number) {
  const { hour, date, time } = localTime(t, s.zone);
  const month = Number(date.slice(5, 7));
  const summerShower = month >= 6 && month <= 8 && hour >= 14 && hour < 18;
  const winter = month === 12 || month <= 2;
  const festive = christmasDay(date);
  // Keep the broader weather pattern across many forecasts and workspace reloads.
  if (!ground.spell || t >= ground.spell.until) {
    const wet = random() < 0.36;
    const hours = (wet ? 15 : 24) + Math.floor(random() * 18);
    ground.spell = { wet, until: t + hours * 60 * minute };
  }
  const { wet } = ground.spell;
  const roll = random();
  const change = (sky: Life["sky"], minSteps: number, maxSteps: number) => {
    s.sky = sky;
    s.forecastAt = t + step * (minSteps + Math.floor(random() * (maxSteps - minSteps + 1)));
  };

  // A shower needs cloud cover both before and after it. Remember which
  // precipitation just ended across saves so only rain can leave a rainbow.
  if (s.sky === "snow" || s.sky === "rain") {
    ground.clearing = s.sky;
    return change("cloud", s.sky === "snow" ? 4 : 3, 6);
  }
  if (s.sky === "cloud") {
    if (ground.clearing) {
      if (ground.clearing === "rain" && light) ground.rainbowUntil = t + 12 * minute;
      delete ground.clearing;
      return change("sun", 12, 30);
    }
    if (festive) {
      const snow = (wet ? 0.78 : 0.54) - (hour >= 11 && hour < 16 ? 0.18 : 0);
      if (roll < snow) return change("snow", 9, 19);
    }
    if (wet) {
      if (winter && roll < (hour >= 11 && hour < 16 ? 0.14 : 0.32)) return change("snow", 7, 17);
      if (summerShower && roll < 0.55) return change("rain", 3, 7);
      if (roll < 0.38) return change("rain", 5, 13);
    }
    if (roll < (wet ? 0.65 : 0.25)) return change("cloud", 6, 13);
    return change("sun", 12, 30);
  }
  if (s.sky === "fog") return change("sun", 12, 30);
  if (mistHours(hour)) {
    const dawnEnd = t - (t % minute) + ((mistEnd - hour) * 60 - Number(time.slice(3))) * minute;
    if (roll >= 0.6 && roll < 0.75 && dawnEnd - t >= 15 * minute) {
      change("fog", 5, 14);
      s.forecastAt = Math.min(s.forecastAt, dawnEnd);
      return;
    }
  }
  if (roll < (festive ? 0.8 : wet && summerShower ? 0.7 : 0.5)) return change("cloud", 6, 15);
  change("sun", 12, 30);
}

// Settle the previous five minutes before changing the sky. Snow and packed snow
// share a thaw rate, but the packed snow lasts longer.
export function weatherStep(s: Life, t: number, random: () => number): Fact | undefined {
  const ground = (s.winter ??= { depth: 0 });
  expireWeather(s, t);
  const light = daylight(s, t);
  const reading = fresh(s.climate, t);
  const melt =
    s.sky === "rain"
      ? 18
      : !light || s.sky === "snow" || (reading && reading.degrees <= 0)
        ? 0
        : s.sky === "sun"
          ? 13
          : 2;
  ground.depth = Math.max(0, Math.min(100, ground.depth + (s.sky === "snow" ? 14 : -melt)));
  let fact: Fact | undefined;
  if (ground.figure && (ground.figure.size -= melt * 0.65) <= 0) {
    delete ground.figure;
    fact = {
      at: t,
      kind: "thaw",
      text:
        s.sky === "rain"
          ? "雨把雪人洗成了小水洼。围巾收好，下次下雪再见。"
          : "雪人化成了一小汪水，像把天空留在了地上。",
    };
  }
  if (!reading && t >= s.forecastAt) simulate(s, ground, t, light, random);
  return fact;
}

// Snow on the ground can outlast the snowfall. Only current conditions affect outings.
export function shelterFor(s: Life, at: number): "rain" | "wind" | "snow" | "fog" | "heat" | "cold" | undefined {
  const r = fresh(s.climate, at);
  if (s.sky === "rain") return "rain";
  if (r && r.wind >= 40) return "wind";
  if (s.sky === "snow" || s.sky === "fog") return s.sky;
  if (r && r.feels >= 31) return "heat";
  if (r && Math.min(r.degrees, r.feels) <= 0) return "cold";
}

export function conditions(s: Life, at: number) {
  const { depth = 0, figure, rainbowUntil = 0 } = s.winter ?? {};
  const clock = localTime(at, s.zone);
  const r = fresh(s.climate, at);
  const light = daylight(s, at, r);
  const stamp = (times: (number | null)[]) => {
    const value = times.find((t) => t && day(t, s.zone) === clock.date);
    return value ? localTime(value, s.zone).time : undefined;
  };
  return {
    clock,
    shelter: shelterFor(s, at),
    source: r && s.climate ? (s.climate.failed || at >= s.climate.next ? "cache" : "live") : "simulated",
    ...(!r && s.sky === "fog"
      ? { fogDensity: Math.max(0, Math.min(1, Math.ceil((s.forecastAt - at) / minute) / 15)) }
      : {}),
    ...(r
      ? {
          ...classify(r.code),
          degrees: r.degrees,
          feels: r.feels,
          wind: r.wind,
          updated: localTime(r.observed, s.zone).time,
          sunrise: stamp(r.sunrise),
          sunset: stamp(r.sunset),
        }
      : {}),
    night: !light,
    twilight: r
      ? [...r.sunrise, ...r.sunset].some((t) => t && Math.abs(at - t) < 30 * minute)
      : clock.hour === 6 || clock.hour === 18,
    rainbow: at < rainbowUntil && s.sky === "sun" && light,
    snow: depth,
    thaw: !!(depth || figure) && (s.sky === "rain" || (light && s.sky !== "snow" && (!r || r.degrees > 0))),
    snowman: figure && figure.city === s.world.here ? Math.ceil(figure.size) : 0,
  };
}
