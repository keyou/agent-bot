import { isTerminalTurnStatus } from "../presentation/turnStatus.js";

export interface UsageTurn {
  status: string;
  startedAt: number | null;
  completedAt: number | null;
  durationMs: number | null;
  tokens: number | null;
}

function midnight(now: Date, offset: number) {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset);
}

export function usageWindowStart(now: Date) {
  return midnight(now, -29);
}

export function dailyUsage(turns: UsageTurn[], now: Date) {
  const days = Array.from({ length: 30 }, (_, i) => {
    const day = midnight(now, i - 29);
    const date = [day.getFullYear(), day.getMonth() + 1, day.getDate()].map(n => String(n).padStart(2, "0")).join("-");
    return { start: +day, end: +midnight(now, i - 28),
      date, durationMs: 0, turns: 0, tokens: 0, reported: 0 };
  });
  // Merge overlapping runs in start order, splitting elapsed time at local midnights.
  turns.sort((a, b) => (a.startedAt ?? 0) - (b.startedAt ?? 0));
  let covered = days[0].start;
  for (const turn of turns) {
    const start = turn.startedAt;
    if (!isTerminalTurnStatus(turn.status) || !start || start <= 0 || start > +now) continue;
    const day = days.find(d => d.start <= start && start < d.end);
    if (day) {
      day.turns++;
      if (turn.tokens !== null && Number.isFinite(turn.tokens) && turn.tokens >= 0) {
        day.tokens += turn.tokens;
        day.reported++;
      }
    }
    const end = Math.min(+now, turn.completedAt && turn.completedAt >= start ? turn.completedAt : start + (turn.durationMs ?? 0));
    const from = Math.max(start, covered);
    if (end <= from || !Number.isFinite(end)) continue;
    for (const d of days) {
      if (d.end > from && d.start < end) d.durationMs += Math.min(end, d.end) - Math.max(from, d.start);
    }
    covered = end;
  }
  return days.reverse().map(({ date, durationMs, turns, tokens, reported }) => ({ date, durationMs, turns, tokens, reported }));
}
