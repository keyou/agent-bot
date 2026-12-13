import type { Life } from "./Life.js";

export const materials = {
  seed: "种子",
  grass: "青草",
  bed: "蔬菜",
  plant: "水果",
  herb: "花草",
  wood: "木材",
  stone: "石头",
};
export type Material = keyof typeof materials;
export interface Lot {
  kind: Material;
  count: number;
  at: number;
}

const day = 86_400_000;
export function expire(s: Life, now: number) {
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
