import { readFileSync } from "node:fs";
import { parse } from "acorn";
import { z } from "zod";
import type { Family } from "./Blueprint.js";
import { DrawingIssue } from "./Program.js";

// Keep the common drawing contract independent of the collection's art direction.
function read(name: string) {
  return readFileSync(new URL("../../docs/kaka/canvas/" + name + ".md", import.meta.url), "utf8")
    .replaceAll("\r\n", "\n").trim();
}
const common = [read("farm/prompt"), read("trial/api")];
const subjects = { animal: read("farm/animal"), plant: read("farm/plant"), object: read("farm/object") };
export function brief(type: Family) {
  return [...common, subjects[type]].join("\n\n");
}

export const maxLength = 256 * 1024;
export const tooLong = "程序超过 262144 个字符，请复用绘制函数并精简重复内容";

// Read only literal registration metadata. Never load or evaluate generated JS in Node.
export function registration(source: string, type: Family) {
  const { body } = parse(source, { ecmaVersion: "latest" });
  const statement = body[0];
  const call = statement?.type === "ExpressionStatement" && statement.expression;
  if (!call || body.length !== 1 || call.type !== "CallExpression" || call.optional ||
      call.callee.type !== "MemberExpression" || call.callee.computed || call.callee.optional ||
      call.callee.object.type !== "Identifier" || call.callee.object.name !== "Kaka" ||
      call.callee.property.type !== "Identifier" || call.callee.property.name !== "define" ||
      call.arguments.length !== 1 || call.arguments[0].type !== "ObjectExpression") {
    throw new DrawingIssue("只允许一次 Kaka.define({type, name, use, draw}) 注册");
  }
  const fields = new Map<string, string>();
  let draw = false;
  for (const prop of call.arguments[0].properties) {
    if (prop.type !== "Property" || prop.computed || prop.kind !== "init") {
      throw new DrawingIssue("注册对象请直接声明属性，不使用展开、动态键或存取器", prop.start);
    }
    const key = prop.key.type === "Identifier" ? prop.key.name : prop.key.type === "Literal" ? prop.key.value : null;
    if (key === "draw") {
      if (draw || prop.value.type === "Literal") throw new DrawingIssue("请提供唯一的 draw 函数", prop.start);
      draw = true;
    }
    if (key === "type" || key === "use" || key === "name") {
      if (fields.has(key) || prop.value.type !== "Literal" || typeof prop.value.value !== "string")
        throw new DrawingIssue("type、name、use 各用一个字符串常量", prop.start);
      fields.set(key, prop.value.value);
    }
  }
  const use = type === "object" ? "harvest" : "plant";
  if (fields.get("type") !== type || fields.get("use") !== use || !draw)
    throw new DrawingIssue(`请注册 type 为 ${type}、use 为 ${use} 的作品并提供 draw(c,env,r,a)`);
  return { type, use, name: fields.get("name") } as const;
}

export const resultCode = z.enum(["ok", "empty", "clipped", "failed", "slow", "unsupported"]);
export type ResultCode = z.infer<typeof resultCode>;
export const feedback = {
  empty: "试画时画布为空，请检查所有生命周期阶段都有可见的主体，初始帧可能直接进入任意阶段",
  clipped: "试画时作品多次伸出画布，请检查各部件缩放系数、变换和旋转半径。路径宽为 100 时，要用目标长度除以 100 作为横向缩放倍数",
  failed: "注册或逐帧绘制出错，请确认 draw 可调用，核对所有分支的变量、画笔参数和函数签名",
  slow: "试画超时，请检查循环终止条件并减少重复绘制，缓存静态纹理",
};
