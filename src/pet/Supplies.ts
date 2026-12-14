import type { Life } from "./Life.js";
import type { Workshop } from "./Scene.js";

export const materials = {
  seed: "种子",
  grass: "青草",
  bed: "蔬菜",
  plant: "水果",
  herb: "花草",
  wood: "木材",
  stone: "石头",
  board: "木板",
  gear: "齿轮",
  fodder: "饲料",
};
export type Material = keyof typeof materials;
export interface Lot {
  kind: Material;
  count: number;
  at: number;
}

const day = 86_400_000;
export const parts = { wheel: "圆轮", board: "木板", rod: "直杆", cord: "细绳", light: "星光", hook: "挂钩" };
const marks = { digits: "数字拓印", icons: "图标印章" };
export const capacity = 4;
export type Parcel =
  | (Lot & { type: "goods" })
  | { type: "part"; kind: keyof typeof parts; count: 1; at: number }
  | { type: "mark"; kind: keyof typeof marks; count: 1; at: number };

export function workshop(life: Life): Workshop {
  return (life.world.shop ??= { bag: {}, made: [], likes: {}, project: "cart", count: 0, started: life.at });
}
export function load(s: Life) {
  return (s.world.pack ?? []).reduce((n, item) => n + item.count, 0);
}
export function backpack(s: Life) {
  const items = (s.world.pack ?? []).map((item) => ({
    ...item,
    name: item.type === "goods" ? materials[item.kind] : item.type === "part" ? parts[item.kind] : marks[item.kind],
  }));
  return { items, used: load(s), capacity };
}
export function stow(s: Life, item: Parcel) {
  if (!Number.isSafeInteger(item.count) || item.count < 1 || load(s) + item.count > capacity) return false;
  (s.world.pack ??= []).push(item);
  return true;
}
export function gather(s: Life, kind: Material, count: number, at: number) {
  // Older workspaces animate a complete round trip in a single receipt.
  return s.world.pack ? stow(s, { type: "goods", kind, count, at }) : deposit(s, kind, count, at);
}
export function unload(s: Life, now: number) {
  expire(s, now);
  if (!s.world.pack?.length) return false;
  const partsBin = workshop(s).bag;
  for (const item of s.world.pack) {
    if (item.type === "goods") deposit(s, item.kind, item.count, item.at);
    else if (item.type === "part") partsBin[item.kind] = (partsBin[item.kind] ?? 0) + 1;
    else s[item.kind]++;
  }
  s.world.pack = [];
  return true;
}

export function expire(s: Life, now: number) {
  if (s.world.pack?.some((item) => item.type === "goods" && now - item.at >= day)) {
    s.world.pack = s.world.pack.filter((item) => item.type !== "goods" || now - item.at < day);
    if (s.world.cabinet) s.world.cabinet.revision++;
  }
  if (s.world.supplies?.some((lot) => now - lot.at >= day))
    s.world.supplies = s.world.supplies.filter((lot) => now - lot.at < day);
}

// Retain the birth time of every batch, even when two harvests are shown together.
export function stock(s: Life, now: number) {
  const sums = new Map<Material, Lot>();
  for (const lot of s.world.supplies ?? []) {
    if (now - lot.at >= day || lot.at > now) continue;
    const entry = sums.get(lot.kind);
    if (entry) {
      entry.count += lot.count;
      entry.at = Math.min(lot.at, entry.at);
    } else sums.set(lot.kind, { ...lot });
  }
  return [...sums.values()]
    .sort((a, b) => a.at - b.at)
    .map(({ kind, count, at }) => ({ kind, count, name: materials[kind], remaining: at + day - now }));
}

export function deposit(s: Life, kind: Material, count: number, at: number) {
  expire(s, at);
  if (count < 1 || !Number.isSafeInteger(count)) return false;
  (s.world.supplies ??= []).push({ kind, count, at });
  return true;
}

export function withdraw(s: Life, at: number, ...recipe: Material[]) {
  expire(s, at);
  const lots = s.world.supplies ?? [];
  const order = lots.filter((lot) => lot.at <= at).sort((a, b) => a.at - b.at);
  const needed = new Map<Lot, number>();
  for (const kind of recipe) {
    const lot = order.find((l) => l.kind === kind && l.count > (needed.get(l) ?? 0));
    if (!lot) return false;
    needed.set(lot, (needed.get(lot) ?? 0) + 1);
  }
  for (const [lot, count] of needed) lot.count -= count;
  s.world.supplies = lots.filter((lot) => lot.count > 0);
  return true;
}

export function snack(s: Life, at: number) {
  return stock(s, at).find((p) => p.kind === "bed" || p.kind === "plant");
}

const effort = { forage: 14, sow: 12, harvest: 9, feed: 5, build: 20, water: 4, create: 16 };
export type Work = keyof typeof effort;
export function rested(s: Life, action: Work) {
  return (s.stamina ?? 90) >= effort[action] + 8 && s.energy >= 24 && s.food >= 32;
}
export function spend(s: Life, action: Work) {
  s.stamina = Math.max(0, (s.stamina ?? 90) - effort[action]);
  s.energy = Math.max(0, s.energy - Math.ceil(effort[action] / 5));
  s.food = Math.max(0, s.food - Math.ceil(effort[action] / 4));
}
