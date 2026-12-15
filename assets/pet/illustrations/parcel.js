Kaka.define({
  type: "object",
  name: "星光礼盒",
  use: "harvest",

  draw(c, env, r, a) {
    const tau = Math.PI * 2;
    const clamp = x => Math.max(0, Math.min(1, x));
    const number = (x, fallback = 0) => Number.isFinite(x) ? x : fallback;
    const wrap = x => x - Math.floor(x);

    function ease(lo, hi, x) {
      const t = clamp((x - lo) / (hi - lo));
      return t * t * (3 - 2 * t);
    }

    function pulse(lo, peak, hi, x) {
      return ease(lo, peak, x) * (1 - ease(peak, hi, x));
    }

    const time = Math.max(0, number(r.time));
    const breezeTime = time % 600;
    const active = r.action === "use";
    const cycle = 3.45;
    let gesture = active ? (time % cycle) / cycle : 0;

    if (a && a.state) {
      let motion = a.state.starlightGift;
      if (!motion) {
        motion = { active, start: active ? time - time % cycle : null, last: time };
        a.state.starlightGift = motion;
      }
      if (time < motion.last || (active && !motion.active)) {
        motion.start = active ? time : null;
      }
      if (!active && motion.active && motion.start !== null) {
        motion.start += Math.floor(Math.max(0, time - motion.start) / cycle) * cycle;
      }
      if (motion.start !== null) {
        const elapsed = Math.max(0, time - motion.start);
        if (active) {
          gesture = (elapsed % cycle) / cycle;
        } else if (elapsed < cycle * 0.96) {
          gesture = elapsed / cycle;
        } else {
          motion.start = null;
        }
      }
      motion.active = active;
      motion.last = time;
    }

    const rain = env.rain || env.sky === "rain";
    const snow = env.snow || env.sky === "snow";
    const sun = env.sun || env.sky === "sun";
    const night = Boolean(env.night);
    const wind = clamp(number(env.wind));
    const frost = snow ? 0.52 + 0.48 * clamp((2 - number(env.temperature)) / 12) : 0;
    const stageWear = r.stage === "worn" ? 0.78 : r.stage === "used" ? 0.32 : 0;
    const wear = Math.max(stageWear, clamp(number(r.wear)));
    const shade = night ? 0.24 : rain ? 0.10 : snow ? 0.07 : sun ? 0 : 0.04;
    const shine = night ? 0.68 : sun ? 1 : 0.83;

    const lift = ease(0.10, 0.29, gesture) * (1 - ease(0.58, 0.82, gesture));
    const flutter = pulse(0.28, 0.43, 0.62, gesture) * Math.sin(gesture * 36);
    const rebound = pulse(0.815, 0.852, 0.914, gesture);
    const angle = lift * (0.313 - 0.023 * frost + 0.005 * flutter) + 0.025 * rebound;
    const light = ease(0.14, 0.29, gesture) * (1 - ease(0.66, 0.818, gesture));
    const bowSpring = pulse(0.07, 0.19, 0.34, gesture)
      - 0.74 * pulse(0.55, 0.72, 0.90, gesture);

    function mix(from, to, t) {
      const first = parseInt(from.slice(1), 16);
      const second = parseInt(to.slice(1), 16);
      const channel = shift => {
        const x = (first >> shift) & 255;
        const y = (second >> shift) & 255;
        return Math.round(x + (y - x) * t).toString(16).padStart(2, "0");
      };
      return "#" + channel(16) + channel(8) + channel(0);
    }

    const pine = hex => mix(mix(hex, "#648273", wear * 0.095), "#392c36", shade);
    const velvet = hex => mix(mix(hex, "#9c5b61", wear * 0.13), "#472637", shade);
    const gold = hex => mix(mix(hex, "#ac8353", wear * 0.09), "#6b4737", shade * 0.52);
    const pineInk = "#203c32";
    const redInk = "#652738";

    function ramp(from, to, ...colors) {
      const gradient = c.createLinearGradient(from[0], from[1], to[0], to[1]);
      colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
      return gradient;
    }

    function glow(x, y, radius, middle, edge) {
      const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, middle);
      gradient.addColorStop(1, edge);
      return gradient;
    }

    function paint(path, fill, stroke, width = 1) {
      if (fill) {
        c.fillStyle = fill;
        c.fill(path);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(path);
      }
    }

    function trace(data, color, width) {
      paint(new Path2D(data), null, color, width);
    }

    function inside(path, draw) {
      c.save();
      c.clip(path);
      draw();
      c.restore();
    }

    function fade(alpha, draw) {
      c.save();
      c.globalAlpha *= clamp(alpha);
      draw();
      c.restore();
    }

    function ellipse(x, y, rx, ry, rotation = 0) {
      const path = new Path2D();
      path.ellipse(x, y, rx, ry, rotation, 0, tau);
      return path;
    }

    function polygon(points) {
      const path = new Path2D();
      path.moveTo(...points[0]);
      for (let i = 1; i < points.length; i++) path.lineTo(...points[i]);
      path.closePath();
      return path;
    }

    function rounded(points, radius) {
      const path = new Path2D();
      function trim(p, q) {
        const dx = q[0] - p[0];
        const dy = q[1] - p[1];
        const t = Math.min(0.43, radius / Math.max(0.001, Math.hypot(dx, dy)));
        return [p[0] + dx * t, p[1] + dy * t];
      }
      points.forEach((p, i) => {
        const before = trim(p, points[(i + points.length - 1) % points.length]);
        const after = trim(p, points[(i + 1) % points.length]);
        if (i === 0) path.moveTo(...before);
        else path.lineTo(...before);
        path.quadraticCurveTo(...p, ...after);
      });
      path.closePath();
      return path;
    }

    function star(x, y, radius, inner, points, turn, curve) {
      const vertices = Array.from({ length: points * 2 }, (_, i) => {
        const t = -Math.PI / 2 + turn + i * Math.PI / points;
        const distance = i % 2 ? radius * inner : radius;
        return [x + Math.cos(t) * distance, y + Math.sin(t) * distance];
      });
      return rounded(vertices, curve);
    }

    const project = (x, z, h) => [28 + 120 * x + 79 * z, 113 + 32 * x - 41 * z - h];
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const hinge = 0.985;
    function lidPoint(x, z, h) {
      const distance = hinge - z;
      return project(
        x,
        hinge - distance * cos + h * sin / 133,
        1 + distance * 133 * sin + h * cos
      );
    }

    const xLeft = -0.043;
    const xRight = 1.043;
    const zFront = -0.06;
    const zBack = 1.04;
    const xBandLeft = 0.338;
    const xBandRight = 0.577;
    const zBandFront = 0.406;
    const zBandBack = 0.662;
    const top = (x, z) => lidPoint(x, z, 19);
    const low = (x, z) => lidPoint(x, z, 0);
    const uv = (x, z) => top(x, z).join(" ");

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    const body = new Path2D(`
      M 28 120 Q 28 114 35 110 L 100 76 Q 106 72 114 74
      L 220 102 Q 227 104 227 111 L 227 171 Q 227 181 219 186
      L 156 220 Q 150 223 141 221 L 39 195 Q 28 192 28 181 Z
    `);
    paint(body, ramp([35, 122], [140, 221],
      pine("#74a489"), pine("#57896d"), pine("#3e735b"), pine("#315849")));

    inside(body, () => {
      paint(new Path2D(`
        M 146 145 Q 151 143 157 140 L 230 102 L 232 189
        L 150 228 Q 147 224 146 216 Z
      `), ramp([145, 136], [230, 199],
        pine("#51846b"), pine("#386a55"), pine("#2d5548"), pine("#395249")));

      paint(new Path2D(`
        M 139 143 L 154 139 L 155 213 Q 154 220 149 223
        L 140 222 Q 145 219 145 213 Z
      `), ramp([139, 180], [155, 180],
        "#d0dfb500", "#d0dfb536", "#243a3339", "#243a3300"));

      paint(polygon([
        project(xBandLeft, 0, 4), project(xBandRight, 0, 4),
        project(xBandRight, 0, -89), project(xBandLeft, 0, -89)
      ]), ramp([66, 153], [101, 185],
        velvet("#8a3545"), velvet("#c5535c"), velvet("#ab3c51"), velvet("#793344")),
      redInk, 2.1);

      paint(polygon([
        project(1, zBandFront, 4), project(1, zBandBack, 4),
        project(1, zBandBack, -89), project(1, zBandFront, -89)
      ]), ramp([176, 150], [205, 182],
        velvet("#743342"), velvet("#a94955"), velvet("#91374b"), velvet("#662d3f")),
      redInk, 2);

      paint(new Path2D("M 24 112 H 234 V 157 H 24 Z"),
        ramp([106, 124], [103, 156], "#182e2780", "#2b283532", "#2b283500"));

      fade(shine, () => {
        trace(`M 34 143 L 34 179 Q 34 186 41 189 L 60 194`, "#d1e6bd69", 1.7);
        trace(`M 37 152 L 37 174`, "#eef3cc52", 1.15);
        trace(`M 71 142 L 71 194`, "#ffc0a54e", 1.5);
        trace(`M 187 148 L 187 189`, "#fca19540", 1.25);
        trace(`M 222 133 L 222 171 Q 221 177 216 180`, "#b4c7ab61", 1.65);
        trace(`M 107 208 L 139 217 Q 146 219 152 216 L 165 210`, "#c0d3b450", 1.4);
      });

      fade(wear * 0.62, () => {
        trace(`M 39 185 Q 43 188 51 190`, "#ccdab5a3", 1.55);
        trace(`M 120 212 L 136 216`, "#d4ddbd86", 1.4);
        trace(`M 97 201 L 97 206`, "#f4af906d", 1.35);
      });
    });

    paint(body, null, pineInk, 4.25);

    const rim = rounded([
      project(0, 0, 0), project(1, 0, 0), project(1, 1, 0), project(0, 1, 0)
    ], 9);
    const well = rounded([
      project(0.078, 0.103, 0), project(0.922, 0.103, 0),
      project(0.922, 0.906, 0), project(0.078, 0.906, 0)
    ], 6);
    paint(rim, ramp([91, 80], [149, 146],
      pine("#89aa88"), pine("#62886d"), pine("#416b54")), pineInk, 2.4);
    paint(well, ramp([112, 88], [148, 145], "#263a30", "#413933", "#292c27"), "#29483a", 2.3);

    inside(well, () => {
      paint(polygon([
        project(0.078, 0.906, 0), project(0.922, 0.906, 0),
        project(0.876, 0.85, -19), project(0.133, 0.85, -19)
      ]), ramp([129, 82], [137, 119], "#566754", "#384439", "#33342e"));
      paint(polygon([
        project(0.922, 0.906, 0), project(0.922, 0.103, 0),
        project(0.876, 0.157, -19), project(0.876, 0.85, -19)
      ]), ramp([191, 101], [172, 134], "#3f5142", "#332f2a"));

      fade(light, () => {
        paint(well, glow(132, 120, 64, "#ffd178d9", "#d3824800"));
        paint(well, glow(129, 126, 29, "#fff0a8c4", "#f2ba6000"));
      });
    });

    fade(light, () => {
      trace(`M 56 117 L 137 139 Q 147 142 155 137 L 186 121`, "#ffdd95a0", 2);
    });

    fade(ease(0.055, 0.19, angle), () => {
      const foot = project(0.936, 0.65, -2);
      const joint = lidPoint(0.936, 0.72, 1);
      const link = new Path2D(`M ${foot.join(" ")} L ${joint.join(" ")}`);
      paint(link, null, "#393b30", 7);
      paint(link, null, gold("#af8a57"), 3.2);
      paint(ellipse(foot[0], foot[1], 3.1, 2.7), gold("#c5a56c"), "#605138", 1.4);
      paint(ellipse(foot[0] - 0.6, foot[1] - 0.6, 0.85, 0.65), "#f6ddb099");
    });

    const topA = top(xLeft, zFront);
    const topB = top(xRight, zFront);
    const topC = top(xRight, zBack);
    const topD = top(xLeft, zBack);
    const lowA = low(xLeft, zFront);
    const lowB = low(xRight, zFront);
    const lowC = low(xRight, zBack);
    const lid = rounded([topD, topC, lowC, lowB, lowA, topA], 8.5);
    const lidTop = polygon([topA, topB, topC, topD]);

    paint(lid, ramp(topA, [lowA[0] - 4, lowA[1] + 6],
      pine("#78a78a"), pine("#517f66"), pine("#315746")));

    inside(lid, () => {
      paint(polygon([topB, topC, lowC, lowB]), ramp(topC, lowB,
        pine("#61927a"), pine("#44765f"), pine("#305a4b")));
      paint(lidTop, ramp(topD, topB,
        pine("#a2c3a0"), pine("#81ad8a"), pine("#659778"), pine("#4c8068")));

      trace(`M ${topA.join(" ")} L ${topB.join(" ")} L ${topC.join(" ")}`,
        "#345a48", 2.2);
      trace(`M ${topB.join(" ")} L ${lowB.join(" ")}`, "#355b4b9e", 2.1);
      trace(`M ${lidPoint(xLeft + 0.028, zFront, 15.7).join(" ")}
        L ${lidPoint(xRight - 0.028, zFront, 15.7).join(" ")}`,
        "#def2c76c", 1.9);
      trace(`M ${lidPoint(xRight, zFront + 0.05, 14.7).join(" ")}
        L ${lidPoint(xRight, zBack - 0.055, 14.7).join(" ")}`,
        "#cde5c15a", 1.55);

      paint(polygon([
        top(xBandLeft, zFront), top(xBandRight, zFront),
        low(xBandRight, zFront), low(xBandLeft, zFront)
      ]), ramp(top(xBandLeft, zFront), low(xBandRight, zFront),
        velvet("#d77170"), velvet("#b84855"), velvet("#833243")), redInk, 1.75);

      paint(polygon([
        top(xRight, zBandFront), top(xRight, zBandBack),
        low(xRight, zBandBack), low(xRight, zBandFront)
      ]), ramp(top(xRight, zBandBack), low(xRight, zBandFront),
        velvet("#c56668"), velvet("#a74353"), velvet("#743143")), redInk, 1.75);

      inside(lidTop, () => {
        fade(shine, () => {
          trace(`M ${uv(xLeft + 0.044, zFront + 0.035)}
            L ${uv(xLeft + 0.21, zFront + 0.035)}`, "#f1f2cfaa", 2);
          trace(`M ${uv(xLeft + 0.037, zFront + 0.07)}
            L ${uv(xLeft + 0.037, zBandFront - 0.066)}`, "#f3fad3a5", 1.85);
          trace(`M ${uv(0.66, 0.984)} L ${uv(0.94, 0.984)}`, "#dcecc57c", 1.45);
        });

        paint(polygon([
          top(xBandLeft, zFront), top(xBandRight, zFront), top(xBandRight, zBandFront),
          top(xRight, zBandFront), top(xRight, zBandBack), top(xBandRight, zBandBack),
          top(xBandRight, zBack), top(xBandLeft, zBack), top(xBandLeft, zBandBack),
          top(xLeft, zBandBack), top(xLeft, zBandFront), top(xBandLeft, zBandFront)
        ]), ramp(top(0.25, 0.88), top(0.65, 0.10),
          velvet("#e17b77"), velvet("#bd4d5a"), velvet("#a23d50")), redInk, 1.65);

        trace(`M ${uv(xBandLeft + 0.018, 0.02)} L ${uv(xBandLeft + 0.018, 0.35)}`,
          "#ffb3a575", 1.45);
        trace(`M ${uv(0.668, zBandBack - 0.024)} L ${uv(0.99, zBandBack - 0.024)}`,
          "#fba19b6a", 1.28);

        if (snow) {
          fade(0.68 + 0.30 * frost, () => {
            const drift = new Path2D(`
              M ${uv(0.014, 0.858)}
              C ${uv(0.015, 0.964)} ${uv(0.077, 1.005)} ${uv(0.171, 0.991)}
              C ${uv(0.23, 0.983)} ${uv(0.295, 0.954)} ${uv(0.302, 0.909)}
              C ${uv(0.306, 0.855)} ${uv(0.232, 0.836)} ${uv(0.179, 0.857)}
              C ${uv(0.112, 0.888)} ${uv(0.051, 0.783)} ${uv(0.014, 0.858)} Z
            `);
            const dust = new Path2D(`
              M ${uv(0.763, 0.906)}
              C ${uv(0.789, 0.97)} ${uv(0.868, 0.995)} ${uv(0.943, 0.959)}
              C ${uv(0.989, 0.927)} ${uv(0.968, 0.872)} ${uv(0.914, 0.87)}
              C ${uv(0.861, 0.867)} ${uv(0.796, 0.836)} ${uv(0.763, 0.906)} Z
            `);
            paint(drift, ramp(top(0.06, 0.99), top(0.25, 0.79),
              pine("#fff8e8"), pine("#e4e9dc"), pine("#b1c6ba")), "#657f70", 1.2);
            paint(dust, ramp(top(0.78, 0.97), top(0.97, 0.84),
              pine("#f2f2e3"), pine("#c5d6c9")), "#657f70", 1.1);
          });
        }

        if (rain) {
          [
            [0.137, 0.34, 0.1, 4.9], [0.256, 0.96, 0.46, 3.1],
            [0.741, 0.31, 0.81, 4.1], [0.886, 0.91, 0.29, 3.3]
          ].forEach(([x, z, delay, size]) => {
            const run = wrap(breezeTime / 4.6 + delay);
            const point = top(x + wind * 0.018 * run, z - run * 0.21);
            const depth = (1.65 + size * 0.10) * (1 - lift * 0.49);
            fade(pulse(0, 0.38, 0.99, run), () => {
              paint(ellipse(point[0], point[1], size, depth, 0.25),
                ramp([point[0], point[1] - depth], [point[0], point[1] + depth],
                  "#315d4d9e", "#a8ccb544", "#cfebcdbe"), "#395f538e", 1.15);
              paint(ellipse(point[0] - size * 0.27, point[1] - depth * 0.28,
                size * 0.28, 0.62, 0.22), "#f8f4d8c4");
            });
          });
        }

        const leftTail = new Path2D(`
          M ${uv(0.465, 0.58)}
          C ${uv(0.38, 0.48)} ${uv(0.251, 0.36)} ${uv(0.16, 0.169)}
          L ${uv(0.267, 0.212)} L ${uv(0.267, 0.08)}
          C ${uv(0.359, 0.205)} ${uv(0.468, 0.327)} ${uv(0.504, 0.52)} Z
        `);
        const rightTail = new Path2D(`
          M ${uv(0.452, 0.576)}
          C ${uv(0.587, 0.51)} ${uv(0.646, 0.348)} ${uv(0.839, 0.231)}
          L ${uv(0.752, 0.183)} L ${uv(0.771, 0.089)}
          C ${uv(0.612, 0.169)} ${uv(0.53, 0.275)} ${uv(0.455, 0.46)} Z
        `);
        paint(leftTail, ramp(top(0.18, 0.25), top(0.51, 0.56),
          velvet("#e07b77"), velvet("#b74c58"), velvet("#812e43")), redInk, 2);
        paint(rightTail, ramp(top(0.55, 0.45), top(0.84, 0.13),
          velvet("#8b3449"), velvet("#cf5b65"), velvet("#a84053")), redInk, 2);
      });

      fade(light * 0.68, () => {
        paint(lid, glow(lowB[0] - 36, lowB[1] + 3, 33, "#ffd58771", "#ffd58700"));
      });

      fade(wear * 0.58, () => {
        trace(`M ${lidPoint(xRight, 0.77, 4.3).join(" ")}
          L ${lidPoint(xRight, 0.907, 4.3).join(" ")}`, "#dce5bc8c", 1.4);
      });
    });

    paint(lid, null, pineInk, 4.2);

    const anchor = top(0.462, 0.537);
    c.save();
    c.translate(anchor[0], anchor[1] + frost * 1.35);
    paint(ellipse(1, -0.5, 21, 5.8, 0.21),
      ramp([-16, -3], [19, 4], "#54263860", "#4c243a23"));

    const leftLoop = new Path2D(`
      M -4 -8 C -18 -7 -41 -13 -51 -26 C -60 -38 -54 -50 -43 -49
      C -29 -50 -12 -35 -3 -21 C 1 -15 2 -11 -4 -8 Z
    `);
    const leftFold = new Path2D(`
      M -13 -20 C -26 -22 -39 -25 -44 -34 C -49 -42 -44 -45 -37 -42
      C -26 -39 -18 -29 -13 -20 Z
    `);
    const rightLoop = new Path2D(`
      M 4 -9 C 19 -8 43 -12 55 -23 C 66 -33 67 -43 57 -46
      C 45 -51 23 -40 9 -27 C 3 -21 -1 -13 4 -9 Z
    `);
    const rightFold = new Path2D(`
      M 16 -21 C 29 -22 45 -27 52 -33 C 59 -40 53 -43 47 -41
      C 35 -37 24 -29 16 -21 Z
    `);

    function drawLoop(side, path, fold, highlight) {
      const sway = Math.sin(breezeTime * 2.05 + side * 0.73) * wind;
      const bend = bowSpring * (side < 0 ? 1 : 0.78);
      c.save();
      c.translate(0, -10);
      c.rotate(sway * 0.032 + side * bend * 0.065);
      c.scale(1 + bend * 0.023, 1 - bend * 0.037);
      c.translate(0, 10);

      const rimLight = side < 0 ? "#ed9a8a" : "#e88983";
      paint(path, ramp([side < 0 ? -49 : 29, -50], [side < 0 ? -5 : 49, -11],
        velvet(rimLight), velvet("#cf6067"), velvet("#b34255"), velvet("#7f3045")),
      redInk, 3.65);
      paint(fold, ramp([side * 46, -42], [side * 17, -20],
        velvet("#7c2f46"), velvet("#8e384c"), velvet("#bf6370")), "#853449", 1.4);
      fade(shine, () => {
        trace(highlight, "#ffd0b37d", 1.9);
        trace(side < 0
          ? `M -48 -27 C -41 -20 -30 -16 -22 -15`
          : `M 29 -14 C 39 -16 48 -20 54 -25`, "#f39d9e55", 1.55);
      });
      c.restore();
    }

    drawLoop(-1, leftLoop, leftFold, `M -52 -36 C -54 -44 -47 -48 -40 -46 Q -34 -45 -28 -41`);
    drawLoop(1, rightLoop, rightFold, `M 30 -38 C 40 -44 51 -47 57 -43`);
    paint(new Path2D(`
      M -13 -21 C -8 -25 5 -25 12 -21 C 17 -17 15 -8 11 -4
      C 5 -1 -7 -2 -12 -6 C -17 -10 -17 -17 -13 -21 Z
    `), ramp([-10, -24], [10, -2],
      velvet("#f19a88"), velvet("#d5686a"), velvet("#ac4155"), velvet("#883449")), redInk, 2.75);
    trace(`M -11 -17 C -8 -21 0 -22 6 -20`, "#ffd1af93", 1.65);
    trace(`M 9 -15 Q 9 -9 5 -6`, "#8a304850", 1.65);
    c.restore();

    [
      { from: 0.225, to: 0.729, x: 124, y: 120, drift: 51, rise: 54, size: 12.2, points: 5, turn: -0.14 },
      { from: 0.263, to: 0.755, x: 107, y: 117, drift: -38, rise: 35, size: 7.7, points: 4, turn: 0.19 },
      { from: 0.322, to: 0.781, x: 149, y: 123, drift: 52, rise: 33, size: 6.6, points: 4, turn: -0.31 }
    ].forEach(flight => {
      if (gesture <= flight.from || gesture >= flight.to) return;
      const p = (gesture - flight.from) / (flight.to - flight.from);
      const arc = Math.sin(Math.PI * p);
      const curl = Math.sin(tau * p) * arc;
      const x = flight.x + flight.drift * arc + 8 * curl + wind * 4 * arc;
      const y = flight.y - flight.rise * arc - 4 * curl;
      const radius = flight.size * (0.44 + 0.56 * arc);
      const alpha = ease(0, 0.16, p) * (1 - ease(0.77, 1, p));
      const flick = flight.turn + 0.48 * curl + 0.3 * p;

      fade(alpha, () => {
        const halo = radius * (night ? 2.05 : 1.77);
        paint(ellipse(x, y, halo, halo),
          glow(x, y, halo, night ? "#ffcd748a" : "#ffd48c61", "#ffc05b00"));
        paint(star(x, y, radius, flight.points === 5 ? 0.53 : 0.31, flight.points, flick, 1.5),
          ramp([x - 3, y - radius], [x + 4, y + radius], "#fff9d8", "#ffdf95", "#e8a74b"),
          "#d5914787", 1.05);
        paint(ellipse(x - radius * 0.17, y - radius * 0.24,
          radius * 0.19, radius * 0.11, -0.64), "#fffbeedc");
      });
    });

    const tether = lidPoint(0.568, zFront, 9.6);
    const tug = pulse(0.014, 0.097, 0.244, gesture);
    const catchUp = pulse(0.11, 0.27, 0.51, gesture);
    const settling = pulse(0.63, 0.79, 0.949, gesture) * Math.sin((gesture - 0.63) * 34);
    const idleSway = Math.sin(breezeTime * 2.9) * (0.029 + wind * 0.084);
    const swing = idleSway - 0.26 * tug + 0.26 * catchUp - 0.24 * settling
      - (env.hover ? 0.055 : 0);

    c.save();
    c.translate(...tether);
    paint(ellipse(0, 0, 3.8, 3.15, 0.27),
      ramp([-2, -2], [2, 3], gold("#ead09a"), gold("#987047")), "#694237", 1.4);
    paint(ellipse(0, 0.1, 1.45, 1.2), "#603439");

    c.rotate(swing);
    const cord = new Path2D(`M 0 0 C 2 7 12 8 16 15 Q 18 19 17 25`);
    paint(cord, null, "#725035", 3.45);
    paint(cord, null, gold("#e3be7d"), 1.65);

    c.translate(18, 34);
    c.rotate(-0.09 + 0.46 * catchUp + 0.34 * settling);
    const medallion = star(0, 0, 18.7, 0.52, 5, 0, 2.85);
    c.save();
    c.translate(0.9, 1.65);
    paint(medallion, gold("#a46c3d"), "#704b32", 2.65);
    c.restore();
    paint(medallion, ramp([-11, -17], [10, 16],
      gold("#fff0b8"), gold("#f4cb78"), gold("#e6ae54"), gold("#b98042")), "#835a38", 2.55);

    inside(medallion, () => {
      paint(new Path2D(`M 0 -19 L 1 1 L -11 16 L -5 3 L -19 -6 L -5 -7 Z`),
        ramp([-7, -17], [4, 12], "#fff8d5ab", "#ffedac25"));
      paint(new Path2D(`M 0 1 L 19 -6 L 8 3 L 13 17 Z`), "#9e61383f");
      trace(`M -12 -4 L -5.7 -5.2 Q -4.1 -5.6 -3.4 -7.6 L -0.7 -14.5`,
        "#fff7cbb5", 1.45);
      fade(wear * 0.58, () => trace(`M 7 8 L 9 11`, "#fae5a485", 1.2));

      if (night || env.hover || light > 0) {
        fade(clamp((night ? 0.27 : 0) + (env.hover ? 0.23 : 0) + light * 0.67), () => {
          paint(medallion, glow(-4, -7, 15, "#fff0aaa8", "#ffe29400"));
          trace(`M -8 -3 L -6 -4`, "#fff9d9d9", 1.55);
        });
      }
    });

    paint(ellipse(0, -9.2, 2.55, 2.2), "#96653c", "#f7d58e", 1.25);
    trace(`M -1.25 -11.3 Q -2.0 -8.8 0 -8.55`, gold("#f9d892"), 1.25);

    c.restore();
    c.restore();
  }
});