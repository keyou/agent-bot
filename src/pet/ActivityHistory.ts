import { pieceKey, timber, type Cabinet } from "./Decor.js";
import { facilities, orders } from "./Industry.js";
import type { Life } from "./Life.js";
import { day } from "./LocalTime.js";
import { activities, recipes } from "./Scene.js";

const creations = new Map([
  ["bloom", "播种"], ["bed", "播种"], ["pine", "播种"], ["grass", "铺草甸"],
  ["plant", "种树"], ["fir", "种树"], ["flowers", "种花"], ["deer", "迎来小鹿"],
  ["snowman", "堆雪人"], ["magic", "点亮星晶"], ["creation", "AI 创作"],
]);
// Backfilling pre-receipt saves must describe the designs that actually existed then.
const originalNames = new Map([["swing", "秋千"], ["cart", "小汽车"], ["bridge", "木桥"], ["tent", "小帐篷"]]);

function creation(id: string, { kind, made, yard }: Cabinet["pieces"][string]) {
  if (yard) return;
  if (id === pieceKey("", "gift-" + made)) return "制作礼物";
  const pasture = id === pieceKey("", "pasture-" + kind + "-" + made);
  if (Object.hasOwn(facilities, kind) && (pasture || kind !== "mill"))
    return "搭建" + facilities[kind as keyof typeof facilities].name;
  if (pasture) return "播种";
  if (Object.hasOwn(recipes, kind)) return "组装" + (originalNames.get(kind) ?? recipes[kind as keyof typeof recipes].name);
  return creations.get(kind);
}

// Before daily receipts, the collection and recent workshop marks kept individual
// timestamps. Lifetime counters and unfinished shifts cannot be assigned to a day.
export function recoverActivities(life: Life) {
  const rows = new Map<string, { date: string; activity: string; count: number }>();
  const recorded = new Set<string>();
  function add(at: number | undefined, activity: string | undefined, date?: string) {
    if (at === undefined || !activity) return;
    date ??= day(at, life.zone);
    const key = date + "/" + activity;
    const row = rows.get(key) ?? { date, activity, count: 0 };
    row.count++;
    rows.set(key, row);
    recorded.add(at + "/" + activity);
  }
  for (const [id, p] of Object.entries(life.world.cabinet?.pieces ?? {})) {
    add(p.made, creation(id, p), p.createdDay);
    add(p.pickedAt, timber(p.kind) ? orders.wood.name : "采收");
    add(p.fedAt, "喂养动物");
    add(p.irrigated, "浇水");
  }
  for (const place of life.world.places) {
    // Planting initializes both timestamps. Only a later visit is a watering.
    if (place.tree && place.tree.watered > place.tree.planted) add(place.tree.watered, "浇水");
    for (const site of place.sites ?? []) add(site.watered, "浇水");
  }
  for (const place of life.world.places) {
    for (const mark of place.marks) {
      if (!("kind" in mark) || typeof mark.kind !== "string" || !mark.kind.startsWith("workshop-")) continue;
      const op = mark.kind.slice("workshop-".length);
      // A swing's assembly and a later ride both used the same mark kind.
      if (op === "swing" && recorded.has(mark.at + "/组装秋千")) continue;
      if (!Object.hasOwn(activities, op)) continue;
      const name = activities[op as keyof typeof activities];
      if (!recorded.has(mark.at + "/" + name)) add(mark.at, name);
    }
  }
  return rows.values();
}
