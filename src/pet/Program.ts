import { parse, type Expression, type Statement, type FunctionDeclaration } from "acorn";

export const ambient = [
  "sky",
  "rain",
  "snow",
  "wind",
  "sun",
  "night",
  "hour",
  "minute",
  "temperature",
  "windSpeed",
  "clock",
  "date",
  "hover",
  "surface",
  "terrain",
  "x",
  "y",
  "width",
  "height",
  "edge",
  "crowded",
  "kakaX",
  "kakaY",
  "kakaDx",
  "kakaDy",
  "kakaSide",
  "kakaDistance",
  "kakaState",
  "kakaPose",
  "kakaPresent",
  "kakaEnergy",
  "kakaStamina",
  "kakaFood",
  "kakaMoving",
  "foodDx",
  "foodDy",
  "foodDistance",
  "animalDistance",
  "plantDistance",
  "objectDistance",
  "animalDx",
  "animalDy",
  "plantDx",
  "plantDy",
  "objectDx",
  "objectDy",
];
export const topics = [
  "weather",
  "hour",
  "night",
  "terrain",
  "position",
  "arrival",
  "departure",
  "neighbors",
  "hover",
  "action",
  "stage",
  "kakaPosition",
  "kakaState",
  "feeding",
];
export const requests = [
  "time",
  "stage",
  "action",
  "growth",
  "wear",
  "full",
  "ready",
  "hop",
  "preview",
  "age",
  "feeding",
  "offer",
  "food",
  "facing",
];
const queries = ambient;
const math: Record<string, number[]> = {
  sin: [1],
  cos: [1],
  abs: [1],
  min: [2],
  max: [2],
  floor: [1],
  round: [1],
  sqrt: [1],
  clamp: [3],
  mix: [3],
  wave: [1, 2],
  pulse: [1],
  bounce: [1],
  blink: [1],
  sway: [2],
  step: [1],
  sense: [1],
  near: [2],
};
const drawing: Record<string, number[]> = {
  oval: [5, 6],
  box: [5, 6],
  leaf: [5, 6],
  diamond: [5, 6],
  triangle: [5, 6],
  dot: [4],
  line: [6],
  curve: [8],
  glow: [4],
  star: [4],
  save: [0],
  restore: [0],
  move: [2],
  rotate: [3],
  scale: [4],
  fade: [1],
  face: [1],
  walk: [1],
  jump: [0],
};
const ops = new Set(["+", "-", "*", "/", "%", "<", ">", "<=", ">=", "===", "!==", "==", "!=", "&&", "||"]);
type Value = number | string | boolean;
type Term = Value | [string, ...Term[]];
type Scope = Map<string, number>;
function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("Invalid drawing program");
}

// Turn a bounded JS subset into data. Never evaluate the source, including during validation.
// Helpers and literal repeats are expanded here, so scripts cannot loop or grow the runtime stack.
export function compile(source: string, stages: string[], actions: string[]) {
  const [header, ...declarations] = parse(source, { ecmaVersion: 2022 }).body;
  check(header?.type === "ExpressionStatement" && header.expression.type === "CallExpression");
  const init = header.expression;
  check(init.callee.type === "Identifier" && init.callee.name === "define" && init.arguments.length === 3);
  const [type, name, use] = init.arguments.map((arg) => {
    check(arg.type === "Literal" && typeof arg.value === "string");
    return arg.value;
  });
  const helpers = new Map<string, FunctionDeclaration>();
  for (const fn of declarations) {
    if (fn.type === "EmptyStatement") continue;
    check(
      fn.type === "FunctionDeclaration" && fn.id && !fn.async && !fn.generator && !helpers.has(fn.id.name),
    );
    helpers.set(fn.id.name, fn);
  }
  const frame = helpers.get("frame");
  check(
    frame &&
      frame.params.length === 2 &&
      frame.params.every((arg, i) => arg.type === "Identifier" && arg.name === ["env", "request"][i]),
  );
  const inputs = new Set<string>(),
    tags = new Set<string>();
  let budget = 2400,
    slots = 0,
    paints = 0,
    calls = 0,
    stack = 0;
  const program: Term[][] = [];
  function expr(e: Expression, scope: Scope, depth = 0): Term {
    check(--budget >= 0 && depth < 24);
    const sub = (v: Expression) => expr(v, scope, depth + 1);
    if (e.type === "Literal") {
      const v = e.value;
      check(
        typeof v === "boolean" ||
          (typeof v === "number" && Number.isFinite(v) && Math.abs(v) <= 100000) ||
          (typeof v === "string" && /^(?:#[a-fA-F0-9]{3,8}|[a-zA-Z0-9_-]{1,24})$/.test(v)),
      );
      if (typeof v === "string") tags.add(v);
      return v;
    }
    if (e.type === "Identifier") {
      const index = scope.get(e.name);
      check(index !== undefined);
      return ["get", index];
    }
    if (e.type === "MemberExpression") {
      check(!e.computed && e.object.type === "Identifier" && e.property.type === "Identifier");
      const key = e.property.name,
        object = e.object.name;
      if (object === "Math" && key === "PI") return Math.PI;
      check(object === "env" ? ambient.includes(key) : object === "request" && requests.includes(key));
      inputs.add(key);
      return [object, key];
    }
    if (e.type === "UnaryExpression") {
      check(["!", "-", "+"].includes(e.operator));
      return ["unary" + e.operator, sub(e.argument)];
    }
    if (e.type === "ConditionalExpression") return ["?", sub(e.test), sub(e.consequent), sub(e.alternate)];
    if (e.type === "BinaryExpression" || e.type === "LogicalExpression") {
      check(ops.has(e.operator) && e.left.type !== "PrivateIdentifier");
      return [e.operator, sub(e.left), sub(e.right)];
    }
    check(e.type === "CallExpression");
    const f = e.callee;
    const id =
      f.type === "Identifier"
        ? f.name
        : f.type === "MemberExpression" &&
            f.object.type === "Identifier" &&
            f.object.name === "Math" &&
            !f.computed &&
            f.property.type === "Identifier"
          ? f.property.name
          : "";
    check(Object.hasOwn(math, id) && math[id].includes(e.arguments.length));
    const args = e.arguments.map((v) => {
      check(v.type !== "SpreadElement");
      return sub(v);
    });
    if (id === "sense" || id === "near") {
      check(
        typeof args[0] === "string" &&
          (id === "sense"
            ? queries.includes(args[0])
            : ["animal", "plant", "object", "food", "kaka"].includes(args[0])),
      );
      inputs.add(args[0]);
    }
    return [id, ...args];
  }
  function local(scope: Scope, id: string, value: Term) {
    check(slots < 160 && !["env", "request"].includes(id));
    scope.set(id, slots);
    program.push(["set", slots++, value]);
  }
  function block(stmts: Statement[], scope: Scope, depth: number) {
    const base = stack;
    check(depth < 12 && ++calls <= 128);
    for (const stmt of stmts) {
      check(--budget >= 0);
      if (stmt.type === "EmptyStatement") continue;
      if (stmt.type === "VariableDeclaration") {
        for (const decl of stmt.declarations) {
          check(decl.id.type === "Identifier" && decl.init);
          local(scope, decl.id.name, expr(decl.init, scope));
        }
        continue;
      }
      if (stmt.type === "IfStatement") {
        const branch = (s: Statement) =>
          block(s.type === "BlockStatement" ? s.body : [s], new Map(scope), depth + 1);
        const skip: Term[] = ["unless", expr(stmt.test, scope), 0];
        program.push(skip);
        branch(stmt.consequent);
        if (stmt.alternate) {
          const end: Term[] = ["goto", 0];
          program.push(end);
          skip[2] = program.length;
          branch(stmt.alternate);
          end[1] = program.length;
        } else skip[2] = program.length;
        continue;
      }
      check(stmt.type === "ExpressionStatement" && stmt.expression.type === "CallExpression");
      const call = stmt.expression;
      check(call.callee.type === "Identifier");
      const id = call.callee.name;
      if (id === "on") {
        const [topic, seconds, fn] = call.arguments;
        check(
          call.arguments.length === 3 &&
            topic.type === "Literal" &&
            typeof topic.value === "string" &&
            topics.includes(topic.value) &&
            seconds.type === "Literal" &&
            typeof seconds.value === "number" &&
            seconds.value >= 0.1 &&
            seconds.value <= 12 &&
            fn.type === "ArrowFunctionExpression" &&
            !fn.async &&
            fn.params.length === 1 &&
            fn.params[0].type === "Identifier" &&
            fn.body.type === "BlockStatement",
        );
        check(slots < 160);
        const hook: Term[] = ["on", topic.value, seconds.value, 0, slots++];
        program.push(hook);
        const inner = new Map(scope);
        inner.set(fn.params[0].name, slots - 1);
        block(fn.body.body, inner, depth + 1);
        hook[3] = program.length;
        continue;
      }
      if (id === "repeat") {
        const [n, fn] = call.arguments;
        check(
          call.arguments.length === 2 &&
            n.type === "Literal" &&
            typeof n.value === "number" &&
            Number.isInteger(n.value) &&
            n.value > 0 &&
            n.value <= 12 &&
            fn.type === "ArrowFunctionExpression" &&
            !fn.async &&
            fn.params.length === 1 &&
            fn.params[0].type === "Identifier" &&
            fn.body.type === "BlockStatement",
        );
        for (let i = 0; i < n.value; i++) {
          const inner = new Map(scope);
          local(inner, fn.params[0].name, i);
          block(fn.body.body, inner, depth + 1);
        }
        continue;
      }
      const args = call.arguments.map((v) => {
        check(v.type !== "SpreadElement");
        return expr(v, scope);
      });
      if (Object.hasOwn(drawing, id)) {
        check(drawing[id].includes(args.length));
        if (["face", "walk", "jump"].includes(id)) check(type === "animal");
        else if (id === "save") check(++stack <= 10);
        else if (id === "restore") check(--stack >= base);
        else if (!["move", "rotate", "scale", "fade"].includes(id)) check(++paints <= 160);
        program.push([id, ...args]);
        continue;
      }
      const fn = helpers.get(id);
      check(fn && fn !== frame && fn.params.length === args.length);
      const child = new Map<string, number>();
      fn.params.forEach((arg, i) => {
        check(arg.type === "Identifier");
        local(child, arg.name, args[i]);
      });
      block(fn.body.body, child, depth + 1);
    }
    check(stack === base);
  }
  block(frame.body.body, new Map(), 0);
  check(
    paints >= 3 &&
      inputs.has("stage") &&
      inputs.has("action") &&
      program.some(([op]) => op === "on") &&
      ["sun", "rain", "snow", "wind", "night"].every((key) => inputs.has(key) || (inputs.has("sky") && tags.has(key))) &&
      [...stages, ...actions].every((k) => tags.has(k)),
  );
  return { type, name, use, program };
}
