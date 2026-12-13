import { classify, fresh, freshness, type Reading } from "./Climate.js";
import { day, localTime } from "./LocalTime.js";
import type { Fact, Life } from "./Life.js";

const minute = 60_000;
const step = 5 * minute;
export interface Winter {
  depth: number;
  figure?: { city?: string; built: number; size: number };
  rainbowUntil?: number;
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
  if (!reading && t >= s.forecastAt) {
    const month = Number(localTime(t, s.zone).date.slice(5, 7)) - 1,
      r = random();
    if (s.sky === "snow") s.sky = "cloud";
    else if (s.sky === "rain") {
      s.sky = r < 0.5 ? "sun" : "cloud";
      if (light && s.sky === "sun") ground.rainbowUntil = t + 12 * minute;
    } else if (s.sky === "cloud" || s.sky === "fog") s.sky = "sun";
    else
      s.sky =
        r < 0.22
          ? "rain"
          : r < 0.51 && (month === 11 || month < 2)
            ? "snow"
            : r < 0.68
              ? "cloud"
              : r < 0.75
                ? "fog"
                : "sun";
    s.forecastAt = t + step * (6 + Math.floor(random() * 13));
  }
  return fact;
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
    source: r && s.climate ? (s.climate.failed || at >= s.climate.next ? "cache" : "live") : "simulated",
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
