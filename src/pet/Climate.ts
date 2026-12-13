import { z } from "zod";
import { timeZone } from "./LocalTime.js";
import type { Life } from "./Life.js";

const minute = 60_000;
export const freshness = 90 * minute;
const coarse = (v: number) => Math.round(v * 10) / 10;
export const location = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(100)
      .regex(/^[^\p{C}<>]+$/u),
    latitude: z.number().min(-90).max(90).transform(coarse),
    longitude: z.number().min(-180).max(180).transform(coarse),
  })
  .strict();
type Location = z.infer<typeof location>;
const places = z.object({
  results: z
    .array(
      z.object({
        name: z.string(),
        country: z.string().optional(),
        admin1: z.string().optional(),
        admin2: z.string().optional(),
        latitude: z.number(),
        longitude: z.number(),
      }),
    )
    .optional(),
});
const degrees = z.number().min(-130).max(100);
const instant = z
  .number()
  .int()
  .positive()
  .transform((t) => t * 1000);
const weather = z.object({
  timezone: timeZone,
  current: z.object({
    time: instant,
    temperature_2m: degrees,
    apparent_temperature: degrees,
    wind_speed_10m: z.number().min(0).max(500),
    weather_code: z.number().int(),
    is_day: z.union([z.literal(1), z.literal(0)]),
  }),
  daily: z.object({
    sunrise: z.array(instant.nullable()).max(2),
    sunset: z.array(instant.nullable()).max(2),
  }),
});
export function classify(code: number): {
  sky: Life["sky"];
  label: string;
  storm?: boolean;
  clouds?: "few" | "overcast";
} {
  if (code === 0) return { sky: "sun", label: "晴" };
  if (code === 1) return { sky: "sun", label: "晴间少云", clouds: "few" };
  if (code === 2) return { sky: "cloud", label: "多云" };
  if (code === 3) return { sky: "cloud", label: "阴", clouds: "overcast" };
  if ([45, 48].includes(code)) return { sky: "fog", label: "雾" };
  if ([71, 73, 75, 77, 85, 86].includes(code)) return { sky: "snow", label: code >= 85 ? "阵雪" : "下雪" };
  if ([95, 96, 99].includes(code)) return { sky: "rain", label: "雷雨", storm: true };
  if ([51, 53, 55, 56, 57, 61, 63, 65, 66, 67, 80, 81, 82].includes(code))
    return {
      sky: "rain",
      label: [56, 57, 66, 67].includes(code)
        ? "冻雨"
        : code < 60
          ? "细雨"
          : code >= 80
            ? "阵雨"
            : code === 65
              ? "大雨"
              : code === 61
                ? "小雨"
                : "下雨",
    };
  throw new Error("Unknown weather code");
}

export interface Reading {
  zone: string;
  observed: number;
  degrees: number;
  feels: number;
  wind: number;
  code: number;
  daylight: boolean;
  sunrise: (number | null)[];
  sunset: (number | null)[];
}
export interface Climate {
  location: Location;
  reading?: Reading;
  zone?: string;
  next: number;
  failed?: boolean;
}
export function fresh(c: Climate | undefined, at: number) {
  const r = c?.reading;
  return r && at >= r.observed - 5 * minute && at < r.observed + freshness ? r : undefined;
}

export interface WeatherSource {
  search(name: string, signal: AbortSignal): Promise<Location[]>;
  read(place: Location, signal: AbortSignal): Promise<Reading>;
}
async function getJSON(endpoint: string, params: Record<string, string>, signal: AbortSignal) {
  const response = await fetch(endpoint + "?" + new URLSearchParams(params), {
    signal: AbortSignal.any([signal, AbortSignal.timeout(6500)]),
    redirect: "error",
  });
  if (!response.ok) throw new Error("Weather service unavailable");
  return response.json();
}

export const openMeteo: WeatherSource = {
  async search(name, signal) {
    const data = await getJSON(
      "https://geocoding-api.open-meteo.com/v1/search",
      {
        name: name.replace(/^([\p{Script=Han}]{2,})市$/u, "$1"),
        count: "6",
        language: "zh",
      },
      signal,
    );
    const found = new Map<string, Location>();
    for (const p of places.parse(data).results ?? []) {
      const title = [...new Set([p.name, p.admin2, p.admin1, p.country].filter(Boolean))].join(" · ");
      const city = location.safeParse({ name: title, latitude: p.latitude, longitude: p.longitude });
      if (city.success && !found.has(title)) found.set(title, city.data);
    }
    return [...found.values()];
  },
  async read(place, signal) {
    const data = await getJSON(
      "https://api.open-meteo.com/v1/forecast",
      {
        latitude: String(place.latitude),
        longitude: String(place.longitude),
        timezone: "auto",
        current: "temperature_2m,apparent_temperature,weather_code,is_day,wind_speed_10m",
        daily: "sunrise,sunset",
        forecast_days: "2",
        timeformat: "unixtime",
      },
      signal,
    );
    const { current, daily, timezone } = weather.parse(data);
    classify(current.weather_code);
    return {
      zone: timezone,
      observed: current.time,
      degrees: Math.round(current.temperature_2m),
      feels: Math.round(current.apparent_temperature),
      wind: Math.round(current.wind_speed_10m),
      code: current.weather_code,
      daylight: current.is_day === 1,
      ...daily,
    };
  },
};

// One shared refresh per companion. A superseded result cannot change the new city's sky.
export class WeatherFeed {
  private pending?: AbortController;
  private readonly shutdown = new AbortController();
  private lastSearch = -Infinity;
  constructor(
    private source: WeatherSource,
    private clock: () => number,
  ) {}
  close() {
    this.shutdown.abort();
    this.cancel();
  }
  cancel() {
    this.pending?.abort();
    this.pending = undefined;
  }
  async search(name: string) {
    const now = this.clock();
    if (now - this.lastSearch < 1000) throw new Error("Too frequent");
    this.lastSearch = now;
    return this.source.search(name, this.shutdown.signal);
  }
  async refresh(c: Climate, update: (reading?: Reading) => void) {
    if (this.pending || this.shutdown.signal.aborted || this.clock() < c.next) return;
    const controller = (this.pending = new AbortController());
    let reading: Reading | undefined;
    try {
      const sample = await this.source.read(c.location, controller.signal);
      const age = this.clock() - sample.observed;
      if (age >= -5 * minute && age < freshness && sample.observed >= (c.reading?.observed ?? 0))
        reading = sample;
    } catch {
      // A failed refresh keeps the last usable observation, then falls back locally.
    } finally {
      if (this.pending === controller) this.pending = undefined;
    }
    if (controller.signal.aborted) return;
    update(reading);
  }
}
