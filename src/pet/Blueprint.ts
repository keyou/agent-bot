import { z } from "zod";
import { compile, DrawingIssue } from "./Program.js";
import { maxLength, registration, tooLong } from "./CanvasArt.js";
export { brief, maxLength } from "./CanvasArt.js";

export const kinds = ["plant", "animal", "object"] as const;
export type Family = (typeof kinds)[number];
export const lifecycle = {
  plant: ["root", "sprout", "flower", "fruit", "wilt", "fall"],
  animal: ["young", "adult", "old", "rest"],
  object: ["new", "used", "worn"],
};
export const moves = {
  plant: ["idle", "bloom", "drop"],
  animal: ["idle", "walk", "jump", "eat", "sleep"],
  object: ["idle", "use"],
};
const purposes = {
  plant: ["grass", "bed", "plant", "herb"] as const,
  animal: ["grass", "bed", "plant"] as const,
  object: ["shelter", "harvest"] as const,
};
const skies = ["sun", "rain", "snow", "wind", "night"] as const;
const forms = ["oval", "box", "leaf", "diamond", "triangle"] as const;
const effects = ["shine", "drip", "frost", "spark", "dew", "shade", "flutter"] as const;
const key = z.string().regex(/^[a-z][a-zA-Z0-9]{0,17}$/);
const coordinate = z.number().min(0).max(36);
const extent = coordinate.positive();
const shape = z.tuple([
  z.enum(forms),
  z.string().regex(/^#[0-9a-fA-F]{6}$/),
  coordinate,
  coordinate,
  extent,
  extent,
  z.number().min(-360).max(360),
]);
const shift = z.number().min(-8).max(8);
const tilt = z.number().min(-60).max(60);
const motion = z.tuple([key, shift, shift, tilt, z.number().min(200).max(8000)]);
const reaction = z.tuple([key, tilt, z.enum(effects)]);
const common = z.object({
  version: z.literal(1),
  name: z
    .string()
    .trim()
    .min(2)
    .max(12)
    .regex(/^[\p{L}\p{N}· ]+$/u),
  layers: z.record(key, z.array(shape).min(1).max(24)),
  stages: z.record(key, z.array(key).min(1).max(16)),
  actions: z.record(key, motion),
  weather: z.record(z.enum(skies), reaction),
});
export const blueprint = z
  .discriminatedUnion("type", [
    common.extend({ type: z.literal("animal"), use: z.enum(purposes.animal) }).strict(),
    common.extend({ type: z.literal("plant"), use: z.enum(purposes.plant) }).strict(),
    common.extend({ type: z.literal("object"), use: z.enum(purposes.object) }).strict(),
  ])
  .refine((b) => {
    const has = (id: string) => Object.hasOwn(b.layers, id);
    const frames = lifecycle[b.type],
      actions = moves[b.type];
    const layers = Object.values(b.layers);
    return (
      layers.length <= 24 &&
      layers.flat().length <= 96 &&
      Object.keys(b.stages).length === frames.length &&
      frames.every((name) => b.stages[name]?.every(has)) &&
      new Set(Object.values(b.stages).map((ids) => JSON.stringify(ids.map((id) => b.layers[id])))).size ===
        frames.length &&
      Object.keys(b.actions).length === actions.length &&
      actions.every((name) => {
        const step = b.actions[name];
        return step && has(step[0]) && step.slice(1, 4).some(Boolean);
      }) &&
      skies.every((name) => b.weather[name] && has(b.weather[name][0])) &&
      Object.keys(b.layers).every((id) => frames.some((name) => b.stages[name].includes(id)))
    );
  });
const scriptHeader = z.discriminatedUnion("type", [
  z.object({ type: z.literal("animal"), use: z.enum(purposes.animal) }),
  z.object({ type: z.literal("plant"), use: z.enum(purposes.plant) }),
  z.object({ type: z.literal("object"), use: z.enum(purposes.object) }),
]);
function scripted(source: string, type: Family) {
  const output = compile(source, lifecycle[type], moves[type]);
  const header = scriptHeader.parse(output);
  if (header.type !== type) throw new DrawingIssue("define 的类别应为 " + type);
  return {
    ...header,
    version: 2 as const,
    name: common.shape.name.parse(output.name),
    source,
    program: output.program,
  };
}
function native(source: string, type: Family) {
  const header = registration(source, type);
  const name = common.shape.name.safeParse(header.name);
  if (!name.success) throw new DrawingIssue("请给作品取一个 2 到 12 个字的中文名");
  return { ...header, name: name.data, version: 3 as const, source };
}
export type Blueprint = z.infer<typeof blueprint> | ReturnType<typeof scripted> | ReturnType<typeof native>;
export type Design = Pick<Blueprint, "type" | "use"> & { version?: 3 };
export function review(text: string, type: Family): { design: Blueprint } | { issue: string } {
  if (text.length > maxLength) return { issue: tooLong };
  const source = text.trim().replace(/^\x60{3}(?:javascript|js|json)?\s*|\s*\x60{3}$/gi, "");
  if (!source) return { issue: "未收到图纸，请直接输出完整绘图程序" };
  try {
    if (/^Kaka\b/.test(source)) return { design: native(source, type) };
    if (source.length > 16_384) return { issue: "请从 Kaka.define({ 开始输出完整原生程序" };
    if (!source.startsWith("{")) return { design: scripted(source, type) };
    const result = blueprint.safeParse(JSON.parse(source));
    if (result.success && result.data.type === type) return { design: result.data };
    return { issue: "JSON 图纸类别、图层、动作或天气不符合规范，请改用指定的 define 和 frame 程序" };
  } catch (error) {
    // Only pass controlled diagnostics back to the artist. Parser exceptions can contain arbitrary input.
    if (error instanceof DrawingIssue || error instanceof SyntaxError) {
      const pos = "pos" in error ? error.pos : undefined;
      const where = typeof pos === "number" ? "第 " + source.slice(0, pos).split("\n").length + " 行，" : "";
      return { issue: where + (error instanceof DrawingIssue ? error.message : "语法错误，请检查括号、引号、幂运算和代码完整性。多行路径请使用模板字符串") };
    }
    return { issue: "请核对 define 的类别、名称和用途，只使用列出的绘图接口" };
  }
}
export function decode(text: string, type: Family) {
  const result = review(text, type);
  return "design" in result ? result.design : undefined;
}
