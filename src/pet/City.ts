import { createHash } from "node:crypto";
import type { Expedition } from "./Expedition.js";

export const projects = {
  grass: "铺一片草甸",
  flowers: "种一丛花",
  plant: "种下或照料小树",
  build: "搭一座林间小屋",
  magic: "点亮一簇星晶",
} as const;
export type Project = keyof typeof projects;
export function isProject(id: string): id is Project {
  return Object.hasOwn(projects, id);
}
type Point = [number, number];
export interface CityMap {
  version: 1;
  name: string;
  hue: number;
  peak: Point;
  width: number;
  height: number;
  ridges: Point[][];
  trail: Point[];
  stream: Point[];
  woods: [number, number, number][];
  plots: { kind: Project; point: Point }[];
}
export interface Place {
  id: string;
  visits: number;
  last: number;
  tree?: { planted: number; watered: number; days: number };
  marks: { at: number; text: string }[];
  map?: CityMap;
  works?: { kind: Exclude<Project, "plant">; at: number }[];
  pausedTrip?: Expedition;
  sites?: import("./Scene.js").Keepsite[];
}

// Coordinates are thousandths of the usable viewport. Save the actual survey, not
// just a seed. A later generator can change without moving an existing house.
export function survey(id: string): CityMap {
  let seed = createHash("sha256").update(id).digest().readUInt32LE();
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const int = (min: number, max: number) => min + Math.floor(rand() * (max - min + 1));
  const pick = (chars: string) => chars[int(0, chars.length - 1)];
  const side = rand() < 0.5 ? -1 : 1;
  const x = 500 + side * int(158, 290),
    y = int(112, 286);
  const width = int(238, 398),
    height = int(265, 421);
  const trail: Point[] = [];
  for (let i = 7; i >= 0; i--) {
    const f = i / 7;
    trail.push([Math.round(x - side * width * (f * 0.4 + (i % 2) * 0.11)), Math.round(y + height * f)]);
  }
  const ridges: Point[][] = [];
  for (let layer = 0; layer < 2; layer++) {
    const points: Point[] = [];
    const base = 460 + layer * 84 + int(-55, 65);
    for (let u = 0; u < 1000; u += int(48, 175)) points.push([u, base + int(-138, 96)]);
    points.push([1000, base + int(-94, 92)]);
    ridges.push(points);
  }
  let river = 500 - side * int(120, 320);
  const stream: Point[] = [];
  for (let v = 324; v <= 1124; v += 100) {
    river = Math.max(44, Math.min(956, river + int(-161, 161)));
    stream.push([river, v]);
  }
  const woods: CityMap["woods"] = [];
  for (let i = int(2, 5); i; i--) {
    const cx = int(64, 936),
      cy = int(430, 642);
    for (let n = int(4, 11); n; n--) woods.push([cx + int(-60, 60), cy + int(-38, 48), int(13, 53)]);
  }
  woods.sort((a, b) => a[1] - b[1]);
  const order = Object.keys(projects) as Project[];
  const plots: CityMap["plots"] = [];
  for (let i = 0; order.length; i++) {
    const kind = order.splice(int(0, order.length - 1), 1)[0];
    plots.push({ kind, point: [int(77, 123) + 200 * i, int(638, 848) + (i % 2) * 75] });
  }
  // Claim sites in the city's own construction order. Keep water-loving plots
  // near the stream, cabins near the summit and saplings by existing groves.
  const sites = plots.map(({ point }) => point);
  const preferred: Record<Project, number> = {
    build: x,
    flowers: stream[4][0],
    grass: stream[5][0],
    plant: woods[0][0],
    magic: 500 - side * 300,
  };
  for (const plot of plots) {
    const near = preferred[plot.kind];
    sites.sort(([a], [b]) => Math.abs(a - near) - Math.abs(b - near));
    plot.point = sites.shift()!;
  }
  return {
    version: 1,
    name:
      pick("风枫暮雪雾云月青晴星松橘秋南") + pick("桥石钟泉灯鹿鲸舟桐溪杉叶竹苔") + pick("岭谷湾原屿坡涧川"),
    hue: int(132, 285),
    peak: [x, y],
    width,
    height,
    ridges,
    trail,
    stream,
    woods,
    plots,
  };
}

export function nextProject(place?: Place) {
  return place?.map?.plots.find(({ kind }) =>
    kind === "plant" ? !place.tree : !place.works?.some((w) => w.kind === kind),
  )?.kind;
}
export function cityStatus(place?: Place) {
  if (!place?.map) return;
  const kind = nextProject(place);
  return {
    name: place.map.name,
    summit: place.map.peak[0] < 500 ? "西峰" : "东峰",
    built: [...(place.tree ? ["plant"] : []), ...(place.works ?? []).map((w) => w.kind)],
    next: kind ? { kind, label: projects[kind] } : undefined,
  };
}
