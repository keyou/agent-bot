Kaka.define({
  type: "plant",
  name: "番茄",
  use: "plant",
  draw: (() => {
    const tau = Math.PI * 2;
    const clamp = (value) => Math.max(0, Math.min(1, value));
    const number = (value, fallback) => Number.isFinite(value) ? value : fallback;
    const lerp = (from, to, progress) => from + (to - from) * progress;
    const smooth = (from, to, value) => {
      const t = clamp((value - from) / (to - from));
      return t * t * (3 - 2 * t);
    };

    function mix(from, to, amount) {
      const a = parseInt(from.slice(1), 16);
      const b = parseInt(to.slice(1), 16);
      const t = clamp(amount);
      const red = Math.round(lerp(a >> 16, b >> 16, t));
      const green = Math.round(lerp((a >> 8) & 255, (b >> 8) & 255, t));
      const blue = Math.round(lerp(a & 255, b & 255, t));
      return "#" + (0x1000000 + red * 65536 + green * 256 + blue).toString(16).slice(1);
    }

    const fade = (hex, opacity) =>
      hex + Math.round(clamp(opacity) * 255).toString(16).padStart(2, "0");

    const blade = new Path2D(`
      M 0 0
      C 6 -6 12 -10 21 -11
      C 17 -16 14 -23 18 -26
      C 25 -30 39 -25 48 -16
      C 48 -22 50 -27 55 -27
      C 63 -28 72 -20 76 -14
      C 86 -15 94 -11 100 -5
      Q 102 -3 99 0
      C 91 10 81 15 70 12
      C 68 19 65 23 58 23
      C 51 23 44 21 38 17
      C 36 23 32 26 27 25
      C 17 24 11 17 6 10
      Q 2 5 0 0 Z
    `);
    const bladeFold = new Path2D(`
      M 0 0 C 17 6 32 6 48 2 C 67 -2 83 -10 103 -4
      L 106 32 L 10 32 Z
    `);
    const bladeRidge = new Path2D("M 5 0 C 21 5 34 5 48 1 C 61 -2 72 -7 84 -6");
    const bladeLight = new Path2D("M 20 -24 C 27 -27 39 -22 45 -17 M 54 -24 C 60 -25 67 -20 70 -17");
    const bladeRim = new Path2D("M 43 17 C 49 20 58 22 63 18 M 75 10 C 84 11 91 4 95 0");
    const leafCup = new Path2D(`
      M 64 0 C 74 -7 87 -10 96 -6 Q 100 -4 96 -1
      C 89 7 77 10 64 0 Z
    `);
    const cupLip = new Path2D("M 68 1 C 77 7 89 5 96 -2");
    const leafSnow = new Path2D(`
      M 15 -25 C 22 -31 37 -27 48 -16 Q 46 -13 41 -15
      C 36 -18 34 -13 29 -15 C 24 -17 21 -16 18 -19 Z
    `);
    const cotyledon = new Path2D(`
      M 0 0 C 9 -13 29 -19 45 -13 Q 53 -10 48 -4
      C 39 9 13 15 0 0 Z
    `);
    const cotyledonFold = new Path2D("M 4 0 C 17 4 36 1 46 -7 C 39 7 17 13 4 0 Z");
    const cotyledonLight = new Path2D("M 10 -6 C 19 -12 32 -14 41 -12");
    const seed = new Path2D(`
      M -14 -2 C -12 -10 3 -12 11 -7 C 17 -3 15 3 10 7
      C 3 13 -15 8 -14 -2 Z
    `);
    const seedSeam = new Path2D("M -11 1 C -4 -3 1 3 7 1 Q 11 0 13 -3");
    const seedLight = new Path2D("M -10 -4 Q -5 -9 4 -7");

    const tomato = new Path2D(`
      M 0 -24
      C -8 -24 -15 -29 -24 -21 C -32 -15 -35 -4 -32 7
      C -29 22 -17 31 -3 32 C 13 34 27 27 32 14
      C 37 2 34 -11 27 -19 C 20 -27 12 -28 5 -25
      Q 2 -24 0 -24 Z
    `);
    const tomatoBevel = new Path2D(`
      M -34 7 C -27 22 -12 29 3 28 C 17 28 29 19 34 8
      L 37 37 L -34 37 Z
    `);
    const tomatoShine = new Path2D(`
      M -25 -12 C -22 -18 -16 -21 -11 -20 C -7 -19 -10 -16 -14 -14
      C -19 -12 -21 -7 -24 -7 Q -27 -7 -25 -12 Z
    `);
    const tomatoRim = new Path2D("M 15 27 C 23 24 28 18 30 11");
    const tomatoSnow = new Path2D(`
      M -29 -15 C -24 -24 -16 -29 -7 -25 Q -4 -23 -8 -21
      C -12 -20 -13 -17 -17 -17 C -21 -18 -22 -13 -27 -13 Z
    `);
    const calyx = new Path2D(`
      M -3 -24
      C -8 -26 -14 -27 -19 -25 Q -22 -24 -19 -23
      C -14 -22 -11 -21 -9 -19 C -11 -16 -14 -14 -16 -12
      Q -17 -10 -14 -11 C -8 -11 -4 -14 0 -17
      C 3 -13 8 -11 12 -10 Q 15 -10 13 -12
      C 10 -15 9 -18 7 -20 C 13 -18 18 -19 22 -21
      Q 24 -23 21 -23 C 15 -23 12 -24 9 -25
      C 12 -27 14 -30 14 -31 Q 14 -33 12 -32
      C 7 -29 1 -28 -3 -24 Z
    `);
    const calyxLight = new Path2D("M -16 -24 Q -7 -24 -2 -21 Q 2 -22 6 -25");
    const fruitNeck = new Path2D(`
      M -3 -22 C -4 -26 -5 -30 -3 -34 Q -1 -37 2 -34
      C 1 -30 1 -27 3 -24 Q 1 -21 -3 -22 Z
    `);

    const corolla = new Path2D();
    const step = tau / 5;
    const valleyX = 10 * Math.sin(step / 2);
    const valleyY = -10 * Math.cos(step / 2);
    corolla.moveTo(-valleyX, valleyY);
    for (let i = 0; i < 5; i++) {
      const cos = Math.cos(i * step);
      const sin = Math.sin(i * step);
      const turn = (x, y) => [x * cos - y * sin, x * sin + y * cos];
      corolla.bezierCurveTo(...turn(-8, -13), ...turn(-5, -21), ...turn(-1.6, -25));
      corolla.quadraticCurveTo(...turn(0.4, -27.5), ...turn(2, -24.8));
      corolla.bezierCurveTo(...turn(4.5, -20), ...turn(7.9, -13), ...turn(valleyX, valleyY));
    }
    corolla.closePath();
    const petalFold = new Path2D("M 0 -7 Q -4 -15 -0.6 -23 Q 0 -17 3.5 -10 Q 3 -7 0 -7 Z");
    const anther = new Path2D(`
      M -5 2 C -6 -2 -3 -7 1 -8 Q 4 -8 5 -4 C 7 0 5 5 1 6 Q -4 7 -5 2 Z
    `);

    const rawColors = ["#e2ef9c", "#b8d66e", "#83b551", "#588641", "#3d572e", "#34492a"];
    const turningColors = ["#ffe4a1", "#ffc363", "#ee963e", "#bd5f31", "#824936", "#713e28"];
    const ripeColors = ["#ffc298", "#ff8055", "#f04e3a", "#c53437", "#842e40", "#6e2836"];
    const oldFruitColors = ["#e4a376", "#d27053", "#b74c3d", "#8d3836", "#623039", "#512b31"];

    return function draw(c, env = {}, r = {}, a) {
      const stage = r.stage || "fruit";
      const action = r.action || "idle";
      const phase = clamp(number(r.phase, stage === "fruit" ? 0.86 : 0.55));
      const growth = clamp(number(r.growth, phase));
      const wear = clamp(number(r.wear, 0));
      const clock = (number(r.time, 0) % 60) * tau / 60;
      const wind = clamp(number(env.wind, 0));
      const snowy = Boolean(env.snow || env.sky === "snow");
      const rainy = !snowy && Boolean(env.rain || env.sky === "rain");
      const night = Boolean(env.night);
      const sunny = !night && !snowy && !rainy && Boolean(env.sun || env.sky === "sun");
      const heat = smooth(29, 39, number(env.temperature, 21));
      const wilt = stage === "fall"
        ? 0.94 + 0.06 * phase
        : stage === "wilt"
          ? lerp(0.25, 0.94, smooth(0, 1, phase))
          : 0.12 * heat + 0.08 * wear;
      const wave = (delay) => Math.sin(clock * 12 - delay) +
        0.42 * wind * Math.sin(clock * 27 - delay * 1.6);
      const dx = number(env.kakaDx, 0);
      const dy = number(env.kakaDy, 0);
      const distance = number(env.kakaDistance, Math.hypot(dx, dy));
      const attention = env.hover || (env.kakaPresent && distance < 94)
        ? Math.max(-1, Math.min(1, dx / 80)) * (r.facing === -1 ? -1 : 1)
        : 0;
      const light = sunny ? 0.88 : rainy ? 0.79 : night ? 0.46 : 0.67;
      const tone = (color) => mix(color, "#524355", night ? 0.33 : rainy || snowy ? 0.08 : 0);
      const foliage = (fresh, faded, dry = wilt) => tone(mix(fresh, faded, dry));
      const leafEdge = foliage("#2b462b", "#4b3830");

      let cue = phase;
      if (action === "bloom" || action === "drop") {
        if (a && typeof a.on === "function") {
          let active = false;
          a.on("action", action === "bloom" ? 1.65 : 1.25, (progress) => {
            active = true;
            cue = clamp(number(progress, phase));
          });
          if (a.state) {
            if (active) a.state.tomatoCue = action;
            else if (a.state.tomatoCue === action) cue = 1;
          }
        }
      } else if (a && a.state) {
        delete a.state.tomatoCue;
      }
      const bloom = action === "bloom" ? Math.sin(Math.PI * cue) : 0;

      function gradient(x0, y0, x1, y1, ...colors) {
        const result = c.createLinearGradient(x0, y0, x1, y1);
        colors.forEach((color, i) => result.addColorStop(i / (colors.length - 1), color));
        return result;
      }

      function radial(x0, y0, x1, y1, radius, ...colors) {
        const result = c.createRadialGradient(x0, y0, 0, x1, y1, radius);
        colors.forEach((color, i) => result.addColorStop(i / (colors.length - 1), color));
        return result;
      }

      function stroke(path, color, width) {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke(path);
      }

      function paint(path, color, edge, width) {
        c.fillStyle = color;
        c.fill(path);
        if (edge) stroke(path, edge, width);
      }

      function oval(x, y, rx, ry, angle, color, edge, width) {
        const shape = new Path2D();
        shape.ellipse(x, y, rx, ry, angle, 0, tau);
        paint(shape, color, edge, width);
      }

      function place(x, y, angle, sx, sy, drawPart) {
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(sx, sy);
        drawPart();
        c.restore();
      }

      function stem(x, y, ax, ay, bx, by, ex, ey, width, isRoot = false) {
        const curve = new Path2D();
        curve.moveTo(x, y);
        curve.bezierCurveTo(ax, ay, bx, by, ex, ey);
        const edge = isRoot ? tone("#775338") : leafEdge;
        const upper = isRoot ? tone("#f2d69c") : foliage("#b5ca72", "#c8a97c");
        const lower = isRoot ? tone("#c09a62") : foliage("#6d9549", "#876548");
        stroke(curve, edge, width);
        stroke(curve, gradient(ex - 4, ey - 4, x + 3, y + 4, upper, lower), width * 0.57);
        if (width >= 7) {
          const rim = new Path2D();
          rim.moveTo(x - 0.85, y - 0.35);
          rim.bezierCurveTo(ax - 0.85, ay - 0.35, bx - 0.85, by - 0.35, ex - 0.85, ey - 0.35);
          stroke(rim, fade(upper, 0.47), 1.2);
        }
      }

      function dew(x, y, size) {
        const tint = night ? "#a2d5c8" : "#d9f9d9";
        oval(x + size * 0.16, y + size * 0.46, size * 0.94, size * 0.42, 0,
          fade("#293d2e", 0.28));
        oval(x, y, size, size * 0.7, -0.16,
          gradient(x - size * 0.3, y - size, x + size * 0.3, y + size,
            fade("#47776d", 0.75), fade(tint, 0.26), fade(tint, 0.86)),
          fade("#345c4d", 0.73), Math.max(0.65, size * 0.18));
        oval(x - size * 0.31, y - size * 0.24, size * 0.38, size * 0.15, -0.28,
          fade("#fffbed", night ? 0.75 : 0.94));
      }

      function leaf(x, y, angle, sx, sy, cup = false, young = false) {
        place(x, y, angle, sx, sy, () => {
          paint(blade, gradient(17, -28, 64, 24,
            foliage(young ? "#d6e88b" : "#c2dd78", "#d8bc80"),
            foliage(young ? "#a9ce67" : "#8ab754", "#b6945b"),
            foliage("#669b4b", "#987247"),
            foliage("#4d8043", "#73523d")));
          c.save();
          c.clip(blade);
          paint(bladeFold, gradient(37, -6, 49, 26,
            foliage("#84ae58", "#a88150"),
            foliage("#588744", "#896446"),
            foliage("#3d693e", "#624635")));
          stroke(bladeRidge, gradient(6, 0, 84, -6,
            fade(foliage("#cbe584", "#dfbe7c"), 0.16),
            fade(foliage("#cbe584", "#dfbe7c"), 0.65),
            fade(foliage("#b0d572", "#d7b477"), 0.06)), 2.25);
          stroke(bladeLight, fade(foliage("#edfab6", "#f3d19c"), light * 0.69), 2);
          stroke(bladeRim, fade(foliage("#a8c875", "#c39373"), 0.66), 1.65);
          if (cup) {
            paint(leafCup, gradient(78, -9, 84, 8,
              foliage("#4f7b3c", "#845f40"),
              foliage("#7aa451", "#ab8256"),
              foliage("#9cbb68", "#bd9364")));
            stroke(cupLip, fade(foliage("#d9ed94", "#e2bc83"), 0.64), 1.75);
            if (!snowy && wilt < 0.77) {
              const roll = wave(2.2) * (rainy ? 2.85 : 1.28) + 2 * wind;
              dew(81.5 + roll, -2.9 + 0.022 * roll * roll, rainy ? 7.7 : 5.5);
            }
          }
          if (rainy && !young) dew(33, -8, cup ? 3.15 : 4.4);
          if (snowy) {
            paint(leafSnow, gradient(24, -27, 34, -14,
              tone("#fffaf0"), tone("#d8dce0"), tone("#b2c0b4")));
          }
          c.restore();
          stroke(blade, leafEdge, young ? 4.5 : 5.1);
        });
      }

      function babyLeaf(x, y, angle, sx, sy) {
        place(x, y, angle, sx, sy, () => {
          paint(cotyledon, gradient(15, -14, 28, 10,
            tone("#dbea90"), tone("#9bc35e"), tone("#5c9449")), tone("#385731"), 4.2);
          paint(cotyledonFold, gradient(18, -2, 20, 11,
            tone("#91b65c"), tone("#598b49")));
          stroke(cotyledonLight, fade(tone("#f5f9b1"), light), 2.25);
          if (rainy) dew(34, -5, 3.45);
          if (snowy) {
            const cap = new Path2D("M 12 -10 Q 27 -20 41 -13 Q 37 -7 31 -9 Q 24 -6 19 -8 Z");
            paint(cap, gradient(22, -16, 23, -6, tone("#fffaf0"), tone("#c7d2c6")));
          }
        });
      }

      function flower(x, y, angle, size, openness) {
        place(x, y, angle, size, size * lerp(0.63, 0.92, openness), () => {
          oval(-1, -8, 9, 10, -0.25, foliage("#83aa51", "#9d784e"), leafEdge, 2.5);
          paint(corolla, gradient(-12, -23, 14, 23,
            tone("#fff5ab"), tone("#ffdd56"), tone("#fbc436"), tone("#d78a25")),
            tone("#926021"), 3.7);
          c.save();
          c.clip(corolla);
          for (let i = 0; i < 5; i++) {
            place(0, 0, i * step, 1, 1, () => {
              paint(petalFold, gradient(0, -23, 0, -7,
                fade(tone("#fff7b4"), light * 0.82), fade(tone("#c77d25"), 0.23)));
            });
          }
          c.restore();
          oval(0.8, 1.8, 8, 6.3, -0.12, fade(tone("#aa5b22"), 0.54));
          paint(anther, gradient(-3, -6, 4, 6,
            tone("#fff0a1"), tone("#f5bb38"), tone("#d48724")), tone("#ae7023"), 1.7);
          oval(-0.8, -3.7, 2.35, 1.05, -0.35, fade(tone("#fff7c7"), light));
          if (rainy) dew(-3, 11, 2.75);
        });
      }

      function berry(x, y, angle, size, squeeze, ripeness) {
        const colors = rawColors.map((raw, i) => {
          const fresh = ripeness < 0.5
            ? mix(raw, turningColors[i], ripeness * 2)
            : mix(turningColors[i], ripeColors[i], (ripeness - 0.5) * 2);
          return tone(mix(fresh, oldFruitColors[i], wilt * 0.66));
        });
        place(x, y, angle, size * (1 + (1 - squeeze) * 0.5), size * squeeze, () => {
          paint(tomato, gradient(-21, -24, 21, 28,
            colors[0], colors[1], colors[2], colors[3], colors[4]));
          c.save();
          c.clip(tomato);
          paint(tomato, radial(-16, -17, -11, -12, 40,
            fade(colors[0], light * 0.74), fade(colors[0], 0.08), fade(colors[0], 0)));
          paint(tomatoBevel, gradient(3, 11, 8, 34,
            fade(colors[4], 0.04), fade(colors[4], 0.52), fade(colors[0], 0.23)));
          paint(tomatoShine, gradient(-19, -20, -17, -7,
            fade(tone("#ffefd1"), light * 0.82), fade(tone("#ffefd1"), light * 0.16)));
          stroke(tomatoRim, fade(mix(colors[0], tone("#f1afa5"), 0.45), 0.53), 1.9);
          if (rainy) dew(-19, 2, 3.35);
          if (snowy) {
            paint(tomatoSnow, gradient(-20, -25, -18, -13,
              tone("#fffbef"), tone("#d8d9d6")));
          }
          c.restore();
          stroke(tomato, colors[5], 4.5);
          oval(0.7, -20.1, 16, 4.6, 0.035,
            radial(0, -22, 1, -20, 16, fade(colors[5], 0.62), fade(colors[5], 0.08)));
          paint(calyx, gradient(-11, -31, 9, -11,
            foliage("#c7e17a", "#c2a571"), foliage("#86b356", "#9c8054"),
            foliage("#508141", "#71523b")),
            leafEdge, 2.65);
          stroke(calyxLight, fade(foliage("#e4edaa", "#deca94"), light), 1.5);
          paint(fruitNeck, gradient(-5, -31, 3, -27,
            foliage("#a5c96b", "#c4a87b"), foliage("#638c46", "#896547")),
            leafEdge, 2);
        });
      }

      function drawRoot() {
        const push = smooth(0, 1, 0.72 * phase + 0.28 * growth);
        const x = 125 + 1.3 * wave(0.5);
        const y = 199 - 5 * push;
        const tipX = x + 7 + 8 * push + wind * wave(0.8);
        const tipY = y - 12 - 17 * push;
        stem(127.5, 211, 125, 213, 121, 217, 118, 217.5, 2.7, true);
        stem(129, 215, 134, 213, 137.5, 216.5, 140, 217, 2.45, true);
        stem(x + 3, y + 4, x + 9, y + 13, 122, 213, 129, 222.2, 3.6, true);
        stem(x + 2, y, x + 10, y - 5, tipX - 10, tipY - 6, tipX, tipY, 5.5);
        const shoot = 0.24 + 0.23 * push;
        babyLeaf(tipX, tipY, 0.48 - 0.75 * push - 0.14 * bloom, shoot, shoot * 0.8);
        place(x, y, 0.32 - 0.45 * push, 1, 1, () => {
          paint(seed, gradient(-8, -9, 8, 9,
            tone("#f3d4a0"), tone("#d6aa73"), tone("#af7a4e"), tone("#845639")),
            tone("#68452e"), 3.6);
          stroke(seedSeam, tone("#93603f"), 2);
          stroke(seedLight, fade(tone("#fff0bf"), light), 1.85);
        });
      }

      function drawSprout() {
        const open = smooth(0, 1, 0.8 * phase + 0.2 * growth);
        const x = 128 + 3.5 * wind + 2.2 * wave(0.2) + attention * 2;
        const y = 174 - 19 * open + (snowy ? 3 : 0);
        const size = 0.66 + 0.39 * open;
        stem(128, 220.4, 122, 203, x + 3, y + 17, x, y, 7.2);
        leaf(x, y + 2, -1.56 + 0.15 * wave(1.2) - 0.12 * bloom,
          0.2 + 0.22 * open, 0.28 + 0.1 * open, false, true);
        babyLeaf(x - 1, y + 1, 0.22 + 0.05 * wave(1.9) + 0.15 * bloom,
          -size, 0.85 * size);
        babyLeaf(x + 1, y - 1, -0.29 + 0.07 * wave(2.9) - 0.16 * bloom,
          size * 1.07, 0.9 * size);
      }

      function drawCanopy() {
        const bend = 2.8 * wind + (1.65 + 1.9 * wind) * wave(0.15) + 2.25 * attention;
        const load = snowy ? 1 : rainy ? 0.38 : 0;
        const crownX = 126 + bend;
        const crownY = 140 + 11 * wilt + 2.5 * load + 0.8 * wave(1.1);
        const leftX = 106 + bend * 0.61 + 4.5 * wilt;
        const leftY = 149 + 12 * wilt + 2 * load + 0.9 * wave(1.3);
        const rightX = 147 + bend * 0.71 - 3 * wilt;
        const rightY = 147 + 13 * wilt + 3 * load + 1.1 * wave(2);
        const lowX = 140 + bend * 0.34;
        const lowY = 195 + 0.9 * wave(2.8);
        const leftAngle = 0.25 - 0.54 * wilt - 0.1 * load +
          0.055 * wave(1.55) + 0.105 * bloom + (night ? 0.08 : 0);
        const rightAngle = -0.23 + 0.52 * wilt + 0.105 * load +
          0.065 * wave(2.5) - 0.105 * bloom - (night ? 0.08 : 0);
        const shed = stage === "fall" ? smooth(0.37, 0.9, phase) : 0;
        const drop = stage === "fall" || (action === "drop" && (stage === "fruit" || stage === "wilt"));
        const progress = stage === "fall" ? phase : drop ? cue : 0;
        const tug = drop ? Math.sin(Math.PI * smooth(0, 0.18, progress)) : 0;

        stem(128, 219.5, 120, 197, 138 + bend, 166, crownX, crownY, 9);
        stem(127, 193, 132, 195, 135, 191, lowX, lowY, 5.9);
        stem(128 + bend * 0.34, 176, 120 + bend, 170,
          117 + bend, 156, leftX, leftY, 6.8);
        stem(130 + bend * 0.4, 169, 139 + bend, 170,
          142 + bend, 153, rightX, rightY, 6.6);

        leaf(crownX, crownY, -1.46 + 0.095 * wave(1) + 0.25 * wilt,
          0.462 - 0.065 * wilt, 0.57 - 0.08 * wilt, false, true);
        if (!shed) leaf(leftX, leftY, leftAngle, -0.84 + 0.12 * wilt, 0.79 - 0.18 * wilt);
        leaf(rightX, rightY, rightAngle, 0.86 - 0.13 * wilt, 0.8 - 0.16 * wilt, true);
        leaf(lowX, lowY, 0.06 + 0.14 * wilt + 0.048 * wave(3.4) - 0.12 * tug,
          0.56 - 0.1 * wilt, 0.51 - 0.06 * wilt, false, true);

        const hubX = 128 + bend * 0.76;
        const hubY = 141 + 8 * wilt + 1.2 * tug;
        const left = { x: 82 + bend * 0.55 + wave(1.7), y: 156 + 6 * wilt, size: 0.75, angle: 0.16 + 0.065 * wave(2) };
        const right = { x: 177 + bend * 0.62 + wave(2.5), y: 143 + 7 * wilt, size: 0.72, angle: -0.13 + 0.075 * wave(2.9) };
        const front = { x: 131 + bend * 0.66 + 1.1 * wave(3.6), y: 156 + 6 * wilt + 2.2 * tug, size: 1, angle: 0.055 * wave(4) - 0.14 * tug };
        const released = drop && progress >= 0.18;
        stem(130 + bend * 0.45, 172, 129 + bend, 157, 122 + bend, 146, hubX, hubY, 6.4);
        stem(hubX, hubY, hubX - 16, hubY - 12, left.x + 5, left.y - 18, left.x, left.y - 6, 5.05);
        stem(hubX, hubY, hubX + 14, hubY - 8, right.x - 7, right.y - 19, right.x, right.y - 6, 5.05);
        stem(hubX, hubY, hubX + 4, hubY - 2, front.x - 4, front.y - 13,
          front.x - (released ? 2 : 0), front.y - (released ? 9 : 6), 5.1);

        if (stage === "flower") {
          const open = smooth(0, 1, phase);
          flower(right.x, right.y + 6, -0.22 + right.angle, 0.66 + 0.14 * open + 0.08 * bloom, 0.27 + 0.6 * open + 0.1 * bloom);
          flower(left.x, left.y + 7, 0.18 + left.angle, 0.72 + 0.08 * open + 0.09 * bloom, 0.52 + 0.33 * open + 0.1 * bloom);
          flower(front.x, front.y + 7, front.angle - 0.07, 0.91 + 0.065 * open + 0.09 * bloom, 0.74 + 0.17 * open + 0.08 * bloom);
        } else {
          const ripePhase = stage === "fruit" ? phase : 1;
          const fullness = (0.85 + 0.15 * smooth(0, 0.76, ripePhase)) * (1 - 0.16 * wilt);
          function hang(part, ripeness) {
            const size = part.size * fullness;
            berry(part.x - Math.sin(part.angle) * size * 24,
              part.y + Math.cos(part.angle) * size * 24, part.angle, size, 1, ripeness);
          }

          hang(right, smooth(0.43, 0.99, ripePhase));
          hang(left, smooth(0.19, 0.87, ripePhase));
          const ripeness = smooth(0.08, 0.69, ripePhase);
          if (!released) hang(front, ripeness);

          if (shed) {
            leaf(lerp(leftX, 116, shed), lerp(leftY, 213, shed),
              lerp(leftAngle, 0.045, shed) + Math.sin(Math.PI * shed) * 0.16,
              lerp(-0.84 + 0.12 * wilt, -0.66, shed), lerp(0.79 - 0.18 * wilt, 0.31, shed));
          }

          if (released) {
            const flight = clamp((progress - 0.18) / 0.43);
            const settle = clamp((progress - 0.61) / 0.39);
            const dent = 0.13 * Math.max(0, 1 - Math.abs(progress - 0.61) / 0.072);
            const rebound = Math.sin(Math.PI * settle) * (1 - settle) * 11;
            const size = front.size * fullness;
            const startX = front.x - Math.sin(front.angle) * size * 24;
            const startY = front.y + Math.cos(front.angle) * size * 24;
            const landingY = 221.8 - 33.4 * size * (1 - dent);
            berry(startX + 15 * smooth(0, 1, flight) + 7 * smooth(0, 1, settle),
              lerp(startY, landingY, flight * flight) - rebound,
              front.angle + 0.38 * flight + 0.16 * smooth(0, 1, settle), size, 1 - dent, ripeness);
          }
        }
      }

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";
      c.setLineDash([]);
      if (stage === "root") drawRoot();
      else if (stage === "sprout") drawSprout();
      else drawCanopy();
      c.restore();
    };
  })()
});
