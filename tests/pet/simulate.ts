// Pure, reproducible simulation. Never opens a profile or starts an App Server.
import { advance, createLife, describe, minute } from "../../src/pet/Life.js";

const days = Number(process.argv[2] ?? 7);
const seed = Number(process.argv[3] ?? 42);
if (!Number.isInteger(days) || days < 1 || days > 3650 || !Number.isInteger(seed)) {
  throw new Error("用法 npm run pet:simulate -- 天数 随机种子");
}
const start = new Date(2026, 11, 20, 8, 0, 0, 0).getTime();
const life = createLife(start, seed);
const report = [];
for (let i = 1; i <= days; i++) {
  const at = start + 24 * 60 * minute * i;
  const events = advance(life, at);
  const s = describe(life, at);
  report.push({
    天数: i,
    小屋: s.house,
    性格: s.personality,
    心愿: s.goal.name,
    远行: s.trips,
    数字: s.digits,
    印章: s.icons,
    花朵: s.flowers,
    近况: events.find((e) => e.kind.startsWith("craft"))?.text || events.at(-1)?.text,
  });
}
console.table(report);
