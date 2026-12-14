import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "vitest";
import { decode } from "../../src/pet/Blueprint.js";
import { Companion } from "../../src/pet/Companion.js";
import { pieceKey, preserve } from "../../src/pet/Decor.js";
import { illustration, illustrationKey, redraw } from "../../src/pet/Illustrations.js";
import { PetStore } from "../../src/pet/Store.js";

test("全部馆藏有独立可用的原生画稿", () => {
  const keys = [
    "rabbit", "plant", "pine", "grass", "bloom", "flowers", "radish", "tomato", "bridge",
    "build", "cart", "lantern", "letter", "magic", "mill", "swing", "tent", "cloud",
    "deer", "fir", "bouquet", "pumpkin", "snowman", "farm", "factory", "pump",
  ] as const;
  const designs = keys.map(illustration);
  expect(new Set(designs.map(d => d.name)).size).toBe(keys.length);
  expect(designs.every(d => d.source.startsWith("Kaka.define("))).toBe(true);
  expect(illustration("bridge").name).toBe("灌溉水槽");
  expect(illustration("swing").name).toBe("牧草晾架");
});

test("按品种选择重绘，保留其他作物和用户创作的原画", () => {
  expect(illustrationKey({ kind: "bed", crop: "tomato" })).toBe("tomato");
  expect(illustrationKey({ kind: "bed", crop: "radish" })).toBe("radish");
  expect(illustrationKey({ kind: "bed", crop: "pumpkin" })).toBe("pumpkin");
  expect(illustrationKey({ kind: "bed", crop: "unknown" })).toBeUndefined();
  for (const kind of ["deer", "fir", "bouquet", "snowman", "farm", "factory", "pump"]) {
    expect(illustrationKey({ kind })).toBe(kind);
  }
  expect(illustrationKey({ kind: "pumpkin" })).toBeUndefined();
  expect(illustrationKey({ kind: "creation" })).toBeUndefined();
  expect(illustrationKey({ kind: "__proto__" })).toBeUndefined();
  const native = illustration("cloud");
  expect(redraw(native)).toBe(native);
  const unrelated = decode(readFileSync(new URL("../../docs/kaka/kaka-fruit.js", import.meta.url), "utf8"), "plant");
  if (unrelated?.version !== 2) throw Error("Expected legacy drawing");
  const namesake = { ...unrelated, name: native.name };
  expect(redraw(namesake)).toBe(namesake);
});

test("同款共用画稿，保留各自生长进度和摆放位置，列表不携带源码", async () => {
  const directory = mkdtempSync(join(tmpdir(), "kaka-redraw-"));
  const now = Date.UTC(2026, 11, 14, 6);
  const city = "valley";
  const a = pieceKey(city, "first"), b = pieceKey(city, "second");
  try {
    const store = new PetStore(directory, now);
    try {
      const life = store.profile.life;
      preserve(life);
      const { pieces } = life.world.cabinet!;
      pieces[a] = { city, kind: "plant", made: now, start: now, mount: ["top", 333] };
      const earlier = now - 4 * 3600000;
      pieces[b] = { city, kind: "plant", made: earlier, start: earlier, mount: ["files", 680] };
      store.save();
    } finally { store.close(); }
    const pet = new Companion(directory, () => now);
    try {
      const result = await pet.request({ op: "collection" }, { city });
      expect(result).toMatchObject({ items: expect.arrayContaining([
        expect.objectContaining({ id: a, art: { version: 3, key: "plant" }, progress: 0, mount: ["top", 333] }),
        expect.objectContaining({ id: b, art: { version: 3, key: "plant" }, progress: 1, mount: ["files", 680] }),
      ]) });
      expect(JSON.stringify(result)).not.toContain("Kaka.define");
      for (const id of [a, b]) {
        expect(await pet.request({ op: "artwork", id })).toEqual({ design: illustration("plant") });
      }
      expect(await pet.request({ op: "artwork", id: pieceKey(city, "unknown") })).toEqual({ design: undefined });
    } finally { pet.close(); }
  } finally { rmSync(directory, { recursive: true, force: true }); }
});
