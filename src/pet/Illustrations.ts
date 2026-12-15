import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { decode, type Blueprint, type Family } from "./Blueprint.js";

// Visuals are shared by kind. The cabinet remains the authority for ownership,
// timestamps, growth, drops and placement of each individual piece.
const pieces = {
  rabbit: "animal", deer: "animal",
  plant: "plant", pine: "plant", grass: "plant", bloom: "plant", flowers: "plant",
  fir: "plant", bouquet: "plant",
  bridge: "object", build: "object", cart: "object", lantern: "object", letter: "object",
  magic: "object", mill: "object", swing: "object", tent: "object",
  farm: "object", factory: "object", pump: "object", snowman: "object",
  yuleTree: "object", bauble: "object", stocking: "object", parcel: "object", coat: "object",
  wreath: "object", broom: "object", gingerbread: "object", sleigh: "object", chimes: "object",
  roast: "object", logCake: "object", cocoa: "object",
} as const satisfies Record<string, Family>;
const crops = { radish: "plant", tomato: "plant", pumpkin: "plant" } as const;
const subjects = { ...pieces, ...crops, cloud: "plant" } as const;
type Key = keyof typeof subjects;
type Artwork = Extract<Blueprint, { version: 3 }>;
const loaded = new Map<Key, Artwork>();

export function illustrationKey(piece: { kind: string; crop?: string }) {
  if (piece.kind === "bed") {
    const crop = piece.crop ?? "radish";
    return Object.hasOwn(crops, crop) ? crop as keyof typeof crops : undefined;
  }
  return Object.hasOwn(pieces, piece.kind) ? piece.kind as keyof typeof pieces : undefined;
}

export function illustration(key: Key) {
  const cached = loaded.get(key);
  if (cached) return cached;
  const source = readFileSync(new URL("../../assets/pet/illustrations/" + key + ".js", import.meta.url), "utf8");
  const artwork = decode(source, subjects[key]);
  if (artwork?.version !== 3) throw new Error("Invalid Canvas illustration: " + key);
  loaded.set(key, artwork);
  return artwork;
}

// Match the exact old drawing, never a user's title or a particular database id.
const revisions = new Map<string, Key>([
  ["82e9fa535fe23385507e09a38141a3b8755de84e83187687b5c52236f0b74fb2", "cloud"],
]);

export function redraw(design: Blueprint) {
  if (design.version !== 2) return design;
  const key = revisions.get(createHash("sha256").update(design.source).digest("hex"));
  return key ? illustration(key) : design;
}
