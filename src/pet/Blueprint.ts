import { z } from "zod";
import { compile, ambient, requests, topics, DrawingIssue } from "./Program.js";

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
export type Blueprint = z.infer<typeof blueprint> | ReturnType<typeof scripted>;
export type Design = Pick<Blueprint, "type" | "use">;
export const maxLength = 16_384;
export function review(text: string, type: Family): { design: Blueprint } | { issue: string } {
  if (text.length > maxLength) return { issue: "图纸超过长度限制，请精简到 10000 字符以内" };
  const source = text.trim().replace(/^\x60{3}(?:javascript|js|json)?\s*|\s*\x60{3}$/gi, "");
  if (!source) return { issue: "未收到图纸，请直接输出完整绘图程序" };
  try {
    if (!source.startsWith("{")) return { design: scripted(source, type) };
    const result = blueprint.safeParse(JSON.parse(source));
    if (result.success && result.data.type === type) return { design: result.data };
    return { issue: "JSON 图纸类别、图层、动作或天气不符合规范，请改用指定的 define 和 frame 程序" };
  } catch (error) {
    // Only pass controlled diagnostics back to the artist. Parser exceptions can contain arbitrary input.
    if (error instanceof DrawingIssue || error instanceof SyntaxError) {
      const pos = "pos" in error ? error.pos : undefined;
      const where = typeof pos === "number" ? "第 " + source.slice(0, pos).split("\n").length + " 行，" : "";
      return { issue: where + (error instanceof DrawingIssue ? error.message : "语法错误，请检查括号、引号和代码完整性") };
    }
    return { issue: "请核对 define 的类别、名称和用途，只使用列出的绘图接口" };
  }
}
export function decode(text: string, type: Family) {
  const result = review(text, type);
  return "design" in result ? result.design : undefined;
}
export function brief(type: Family, sky: string, recent: string[]) {
  const subject = {
    animal:
      "原创小动物，面向右侧，画毛发、耳朵、脚步和脸。生命周期48小时，最初4小时的孵化由宿主绘制，破壳后用8小时长大。幼年、成年、老年、蜷睡各有差异。吃东西低头，睡觉闭眼。use 为偏爱的饲料",
    plant: "原创植物，表现扎根、萌芽、开花、结果、枯萎和花果掉落。use 为收获物",
    object: "原创设施，表现崭新、使用和陈旧。use 选 shelter 遮雨或 harvest 协助采收",
  };
  return [
    "你是咔咔工坊的微型矢量动画师。只输出严格符合下述子集的 JavaScript，禁用工具、文件、网络、Markdown、解释。",
    subject[type] +
      "。草 grass、蔬菜 bed、水果 plant、花草 herb。天气 " +
      sky +
      "。避开已有名字 " +
      JSON.stringify(recent),
    '首行 define("' +
      type +
      '","原创中文名","用途"); 用途只能选 ' +
      purposes[type].join("/") +
      "，名字2-8个汉字。接着只定义 function frame(env, request) { ... }。",
    "36×36透明画布，原点左上，主体居中底部 y=31，柔和明亮的颜色，深色轮廓、层次和高光。用 20-60 个绘制调用。自由设计灵动细节，避免复制已有角色。",
    "仅允许 const 变量、数字、布尔、字符串、三目、算术逻辑、if/else。禁止赋值、数组、对象、return、循环、内嵌函数、画布/浏览器API。只可用以下全局函数，区分大小写。",
    "按顺序用 // layers、// stages、// actions、// weather 四行注释分段。先定义颜色和变量，再按生命周期和动作计算姿态，再绘制和响应天气。",
    "必须用 request.stage 与以下每个值逐一比较（包括默认值也要显式写出全部字符串） " +
      lifecycle[type].join(",") +
      "。必须用 request.action 对以下每个值定义动画 " +
      moves[type].join(",") +
      "。每个阶段都能画出完整图案。",
    "request字段 " +
      requests.join(",") +
      "。time 是动画秒，age 是小时，growth/wear/hop 在0至1。宿主负责镜像、水平走动和跳跃高度，动作需要自己画姿势。每帧会直接传入 env，字段 " +
      ambient.join(",") +
      "。必须针对 env.rain、env.snow、env.sun、env.wind (0..1)、env.night 设计不同动画。",
    "env.kakaDx、kakaDy 为咔咔相对于自己的屏幕像素偏移，kakaSide 为 left/right/center/away，kakaState 是活动。请主动回应咔咔靠近和动作变化。喂食时 request.feeding 为 true，offer 从0到1，food 是食物类型，env.foodDistance 是食物距离，request.facing 是当前朝向正负1。动物已面朝来喂食的咔咔，朝右设计即可。",
    "kakaState 可能为 approach、feed、walk、create、sleep 等，kakaPosition 和 kakaState 可订阅。距离单位 CSS 像素，右、下为正。terrain 可为 roof、hill、field、meadow、cliff、forest、bridge、town。只有动物可以根据环境主动请求 face(水平偏移)、walk(水平偏移，0表示停步)、jump()，例如 if (near('kaka',90)) {face(env.kakaDx);}。物理边界和进食、休息优先。",
    '可用 sense("plantDistance") 等读取宿主提供的距离，near("animal",100) 检查附近，种类限 animal,plant,object,food,kaka。至少一次订阅，示例 on("arrival",2,p=>{star("#FFCE62",18,8-p*5,2);}); p 为事件进度0到1，事件可选 ' +
      topics.join(",") +
      "。重复绘制只允许 repeat(5,i=>{...});，次数常量1..12。",
    "颜色必须是十六进制字符串。精确签名 oval(color,x,y,width,height,可选角度) 和 box,leaf,diamond,triangle 同参数，x,y为中心，角度为度。dot(color,x,y,r),glow(color,x,y,r),star(color,x,y,r),line(color,粗细,x1,y1,x2,y2),curve(color,粗细,x1,y1,cx,cy,x2,y2)。",
    "变换 save(),restore() 每一分支必须配平。move(dx,dy),rotate(deg,cx,cy),scale(sx,sy,cx,cy),fade(alpha)。计算 sin(x),cos(x),abs(x),floor(x),min(a,b),max(a,b),mix(a,b,p),clamp(x,min,max),wave(周期秒)返回-1到1,pulse(周期秒)返回0到1,bounce(周期秒),blink(周期秒),sway(周期秒,角度),step(周期秒)。禁止调用其他函数。总长度不超过10000字符。",
  ].join("\n");
}
