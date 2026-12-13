import { z } from "zod";

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(zone: string) {
  let clock = formatters.get(zone);
  if (!clock) {
    clock = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    });
    if (formatters.size >= 16) formatters.clear();
    formatters.set(zone, clock);
  }
  return clock;
}
export const timeZone = z
  .string()
  .min(1)
  .max(80)
  .refine((value) => {
    try {
      formatter(value);
      return true;
    } catch {
      return false;
    }
  });

const pad = (n: number) => String(n).padStart(2, "0");
export function localTime(at: number, zone?: string) {
  let date: string, time: string;
  if (zone) {
    const parts = Object.fromEntries(
      formatter(zone)
        .formatToParts(at)
        .map((p) => [p.type, p.value]),
    );
    date = [parts.year, parts.month, parts.day].join("-");
    time = parts.hour + ":" + parts.minute;
  } else {
    const d = new Date(at);
    date = [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
    time = pad(d.getHours()) + ":" + pad(d.getMinutes());
  }
  const hour = Number(time.slice(0, 2));
  const period =
    hour < 5 || hour >= 23
      ? "深夜"
      : hour < 8
        ? "清晨"
        : hour < 11
          ? "上午"
          : hour < 14
            ? "中午"
            : hour < 17
              ? "下午"
              : hour < 19
                ? "傍晚"
                : "晚上";
  return { date, time, hour, period };
}
export function day(at: number, zone?: string) {
  return localTime(at, zone).date;
}
export function dayNumber(at: number, zone?: string) {
  return Date.parse(day(at, zone)) / 86400000;
}
