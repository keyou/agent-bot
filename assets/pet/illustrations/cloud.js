Kaka.define({
  type: "plant",
  name: "云绒铃果",
  use: "plant",

  draw(c, env, r, a) {
    const number = (value, fallback) => Number.isFinite(value) ? value : fallback;
    const clamp = value => Math.max(0, Math.min(1, value));
    const lerp = (from, to, u) => from + (to - from) * u;
    const ease = (from, to, value) => {
      const u = clamp((value - from) / (to - from));
      return u * u * (3 - 2 * u);
    };

    const t = Math.max(0, Math.min(1e9, number(r.time, 0)));
    const phase = clamp(number(r.phase, 0));
    const growth = clamp(number(r.growth, 1));
    const wear = clamp(number(r.wear, 0));
    const wind = clamp(number(env.wind, 0));
    const stage = r.stage || "fruit";
    const action = r.action || "idle";
    const rooting = stage === "root";
    const sprouting = stage === "sprout";
    const flowering = stage === "flower";
    const wilting = stage === "wilt";
    const falling = stage === "fall";
    const snow = env.snow || env.sky === "snow";
    const rain = !snow && (env.rain || env.sky === "rain");
    const night = !!env.night;
    const sun = !night && !snow && !rain && (env.sun || env.sky === "sun");

    const state = a && a.state;
    let actionTime = t;
    if (state) {
      if (state.bellAction !== action || state.bellStage !== stage ||
          !Number.isFinite(state.bellActionAt) || state.bellActionAt > t) {
        state.bellAction = action;
        state.bellStage = stage;
        state.bellActionAt = t;
      }
      actionTime = t - state.bellActionAt;
    }

    const bloom = action === "bloom"
      ? ease(0, 0.47, actionTime) * (1 - ease(0.68, 1.65, actionTime))
      : 0;
    const droop = falling ? 0.82 + 0.18 * phase : wilting ? 0.30 + 0.52 * phase : 0;
    const fade = clamp(wear * 0.13 + droop * 0.78);
    const cool = night ? 0.29 : rain ? 0.10 : sun ? 0 : 0.045;
    const dusk = night ? "#514659" : rain ? "#566250" : "#736c66";

    function mix(first, second, u) {
      const left = parseInt(first.slice(1), 16);
      const right = parseInt(second.slice(1), 16);
      const channel = shift => Math.round(lerp((left >> shift) & 255, (right >> shift) & 255, u));
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    const light = hex => mix(hex, dusk, cool);
    const green = (fresh, dry) => mix(fresh, night ? "#514659" : dry, clamp(fade + cool * 0.55));
    const path = data => new Path2D(data);

    function gradient(x1, y1, x2, y2, stops) {
      const result = c.createLinearGradient(x1, y1, x2, y2);
      for (const [offset, color] of stops) result.addColorStop(offset, color);
      return result;
    }

    function radial(x, y, radius, stops) {
      const result = c.createRadialGradient(x, y, 0, x, y, radius);
      for (const [offset, color] of stops) result.addColorStop(offset, color);
      return result;
    }

    function drawPath(shape, fill, stroke, width = 1) {
      if (fill) {
        c.fillStyle = fill;
        c.fill(shape);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(shape);
      }
    }

    function oval(x, y, rx, ry, rotation, fill, stroke, width) {
      const shape = new Path2D();
      shape.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2);
      drawPath(shape, fill, stroke, width);
    }

    function at(x, y, turn, sx, sy, draw) {
      c.save();
      c.translate(x, y);
      c.rotate(turn);
      c.scale(sx, sy);
      draw();
      c.restore();
    }

    function inside(shape, draw) {
      c.save();
      c.clip(shape);
      draw();
      c.restore();
    }

    function stem(shape, width) {
      drawPath(shape, null, light("#294833"), width);
      drawPath(shape, null, gradient(69, 66, 187, 200, [
        [0, green("#a0c56a", "#b2a575")],
        [0.50, green("#689c51", "#918052")],
        [1, green("#457648", "#725f46")]
      ]), width - 4.6);
      at(-0.9, -0.5, 0, 1, 1, () => {
        drawPath(shape, null, gradient(68, 61, 180, 203, [
          [0, "#f6f9c781"], [0.68, "#dcebb24f"], [1, "#a5bb8029"]
        ]), 1.45);
      });
    }

    function dew(x, y, size, angle) {
      at(x, y, angle, size, size, () => {
        const drop = path(`
          M 0 -2 C 1 1 5 5 5 9 C 5 13 2 15 -1 15
          C -5 15 -7 12 -6 8 C -5 4 -2 1 0 -2 Z
        `);
        drawPath(drop, gradient(-3, 0, 4, 14, [
          [0, "#ecfff4da"], [0.44, "#b3d9c09a"], [0.77, "#54949dc4"], [1, "#d5fff1e7"]
        ]), light("#467167"), 1.45);
        oval(-2.3, 5.2, 1.4, 2.9, 0.37, "#f8fff0e9");
        drawPath(path("M -2 12 Q 0 13 2 11"), null, "#edfff2c9", 1.05);
      });
    }

    function leaf(left, joint, size, angle) {
      at(joint[0], joint[1], left ? -angle : angle, left ? -size : size, size, () => {
        const blade = path(left ? `
          M 0 0 C 18 -23 36 -42 65 -39 C 82 -38 92 -28 102 -32
          Q 106 -34 105 -29 C 101 -10 87 7 67 13 C 43 22 17 12 0 0 Z
        ` : `
          M 0 0 C 15 -17 38 -42 67 -41 C 84 -41 98 -34 106 -40
          Q 110 -43 109 -37 C 105 -18 91 -2 73 8 C 49 22 19 13 0 0 Z
        `);
        const ridge = left
          ? "M 1 0 C 34 -7 68 -25 101 -29"
          : "M 1 0 C 34 -9 63 -13 106 -37";
        const lower = path(left ? `
          M 1 0 C 34 -7 68 -25 103 -30 C 105 -13 93 8 68 16
          C 39 25 15 14 1 0 Z
        ` : `
          M 1 0 C 34 -9 63 -13 109 -39 C 109 -19 94 2 73 13
          C 44 27 17 14 1 0 Z
        `);
        drawPath(blade, gradient(left ? 87 : 24, -43, left ? 34 : 76, 16, [
          [0, green("#c2de85", "#d2bd83")],
          [0.34, green("#93c963", "#b5aa69")],
          [0.72, green("#63ab53", "#87945b")],
          [1, green("#42834b", "#6e7550")]
        ]));
        inside(blade, () => {
          drawPath(lower, gradient(32, -26, 48, 18, [
            [0, green("#90c260", "#ad9a60")],
            [0.60, green("#5b9d51", "#887b50")],
            [1, green("#39724b", "#626046")]
          ]));
          drawPath(path(left ? `
            M 16 -11 C 34 -31 57 -40 78 -34 C 82 -33 85 -31 89 -29
            C 69 -34 46 -28 32 -19 C 25 -14 20 -12 16 -11 Z
          ` : `
            M 17 -13 C 39 -33 62 -40 82 -36 C 86 -35 92 -34 96 -34
            C 71 -36 47 -29 34 -21 C 26 -17 21 -14 17 -13 Z
          `), gradient(45, -39, 52, -11, [
            [0, sun ? "#fff4caa8" : "#eff5cd85"], [1, "#ecf8bd00"]
          ]));
          drawPath(path(ridge), null, rain ? "#e3efb9aa" : "#dbeba88c", 2.25);
          drawPath(path("M 21 8 C 41 16 65 14 82 3"), null, "#accea368", 1.8);
          if (snow) {
            const cap = path(left ? `
              M 25 -26 C 34 -36 47 -42 63 -42 C 78 -43 87 -36 93 -31
              C 84 -31 82 -24 72 -26 C 65 -27 60 -24 53 -24
              C 47 -26 43 -21 36 -22 Q 29 -21 25 -26 Z
            ` : `
              M 45 -33 C 54 -40 65 -44 80 -41 C 90 -39 97 -36 103 -38
              C 101 -32 93 -28 85 -29 C 77 -31 73 -25 65 -26
              C 60 -29 54 -24 48 -28 Q 45 -29 45 -33 Z
            `);
            drawPath(cap, gradient(52, -41, 62, -23, [
              [0, light("#fffbec")], [0.55, light("#eef1e4")], [1, light("#aec8b9")]
            ]), "#5b866b85", 1.7);
          }
        });
        drawPath(blade, null, light("#294a34"), 4.3);
        if (!snow && ((!left && !sun) || (rain && left))) {
          dew(
            left ? 67 : 67, left ? 13 : 10,
            (rain ? 0.78 : 0.57) * (1 - droop * 0.35),
            -angle + (0.09 + wind * 0.32) * Math.sin(3.2 * t - (left ? 1.5 : 0.7))
          );
        }
      });
    }

    const rootSize = rooting
      ? lerp(0.98, 1.10, ease(0, 1, phase))
      : sprouting ? lerp(0.92, 0.70, phase) : 0.62;

    function roots() {
      at(124, 221, 0, rootSize, rootSize, () => {
        const resin = gradient(-16, -25, 14, 2, [
          [0, light("#f3dea4")], [0.51, light("#cfab71")], [1, light("#9c724c")]
        ]);
        const spread = rooting ? lerp(0.72, 1, ease(0, 0.8, phase)) : 1;
        at(0, 0, 0, spread, 1, () => {
          drawPath(path(`
            M 0 -21 C 11 -19 19 -13 20 -8 C 22 -3 30 -5 35 -8
            C 35 -2 29 1 23 1 C 12 2 10 -9 4 -10 Z
          `), resin, light("#715338"), 2.9);
          drawPath(path(`
            M -8 -24 C -16 -19 -18 -10 -23 -7 C -29 -3 -35 -3 -41 -8
            C -43 -3 -37 1 -32 1 C -19 3 -13 -4 -7 -10
            C -4 -14 -2 -18 -2 -20 Z
          `), resin, light("#715338"), 3.1);
          drawPath(path(`
            M -8 -18 C -1 -17 6 -12 7 -6 C 8 -2 10 -1 12 0
            C 8 2 3 2 0 -1 C -4 -4 -3 -7 -10 -10 Z
          `), resin, light("#715338"), 2.9);
          drawPath(path("M -36 -4 C -26 -1 -18 -9 -15 -14 M 15 -12 Q 19 -5 25 -4"),
            null, "#fff0bd87", 1.7);
        });
      });
    }

    function corm() {
      at(124, 221, 0, rootSize, rootSize, () => {
        const hull = path(`
          M -24 -25 C -28 -35 -20 -45 -8 -49 C 5 -54 20 -48 25 -37
          C 33 -21 21 -10 7 -8 C -7 -5 -21 -13 -24 -25 Z
        `);
        drawPath(hull, gradient(-13, -48, 19, -12, [
          [0, light("#fff0bb")], [0.38, light("#e7c88c")],
          [0.74, light("#c19a63")], [1, light("#9f775b")]
        ]), light("#614c36"), 3.9);
        inside(hull, () => {
          drawPath(path(`
            M -22 -32 C -14 -42 -5 -43 3 -47 C -3 -36 6 -31 14 -29
            C 10 -22 -1 -20 -10 -22 Q -17 -22 -22 -32 Z
          `), gradient(-13, -44, 2, -22, [
            [0, "#fffae1bd"], [1, "#fff3cb15"]
          ]));
          drawPath(path("M 2 -46 C -3 -39 2 -32 13 -29"), null, light("#ac8252"), 2);
          drawPath(path("M 4 -46 C 0 -39 4 -34 13 -31"), null, "#fff0c18e", 1.5);
          drawPath(path("M -9 -15 Q 6 -7 20 -19"), null, "#f1d5a674", 1.7);
        });
      });
    }

    function seed(fill, outline) {
      drawPath(path(`
        M -2 -10 C 3 -13 8 -8 8 -2 C 8 4 4 9 -2 9
        C -8 9 -10 4 -7 -2 C -6 -6 -4 -8 -2 -10 Z
      `), fill, outline, 1.55);
      drawPath(path("M -3 -6 C -5 -4 -6 -1 -5 2"), null, "#fff6c7c7", 1.55);
    }

    function bud() {
      const shape = path(`
        M -2 -2 C 8 -4 15 3 16 13 C 18 24 10 33 2 34
        C -8 34 -16 24 -16 14 C -17 5 -10 0 -2 -2 Z
      `);
      drawPath(shape, gradient(-11, 1, 14, 30, [
        [0, light("#f3dfef")], [0.49, light("#d0b4d5")], [1, light("#9679a8")]
      ]), light("#614b68"), 4.2);
      drawPath(path(`
        M 0 -2 C 3 4 2 12 -3 17 C -8 20 -12 19 -15 15
        C -17 6 -10 -1 0 -2 Z
      `), gradient(-8, 1, -4, 19, [
        [0, light("#b5cf7c")], [1, light("#60894d")]
      ]), light("#46633e"), 2.1);
      drawPath(path("M 7 7 Q 12 11 12 18"), null, "#ffeef1a1", 1.85);
    }

    function bell(ring) {
      const rim = path(`
        M 0 -3 C -12 -3 -18 4 -20 15 C -21 25 -23 32 -28 36
        C -32 40 -25 48 -17 47 C -13 53 -5 55 1 51
        C 7 55 16 52 20 47 C 28 47 33 39 28 36
        C 23 31 22 24 21 15 C 19 4 11 -4 0 -3 Z
      `);
      drawPath(rim, gradient(-15, 24, 18, 53, [
        [0, light("#fff7e8")], [0.55, light("#f4e7d9")], [1, light("#cbbbce")]
      ]));
      inside(rim, () => {
        drawPath(path(`
          M -33 -10 H 34 V 33 Q 26 34 20 38 Q 17 41 12 39
          Q 6 45 0 41 Q -7 45 -14 39 Q -22 41 -27 35 L -33 34 Z
        `), gradient(-17, 1, 23, 39, [
          [0, light("#f3dcf2")], [0.34, light("#dcbbe9")],
          [0.70, light("#b694cb")], [1, light("#896c9d")]
        ]), "#74568191", 1.8);
        drawPath(path(`
          M -15 26 C -16 13 -10 3 1 2 C -5 6 -8 11 -9 17
          C -10 23 -12 26 -15 26 Z
        `), gradient(-12, 5, -11, 27, [
          [0, "#fff6efb0"], [1, "#fff6ef00"]
        ]));
        drawPath(path("M 17 16 C 18 24 20 31 24 34"), null, "#ffe3f371", 1.85);
        const mouth = path("M -22 43 C -13 36 11 36 22 43 C 16 51 -11 53 -22 43 Z");
        drawPath(mouth, gradient(0, 38, 0, 51, [
          [0, light("#674b6d")], [0.55, light("#866080")], [1, light("#b78da4")]
        ]), light("#765b72"), 1.6);
        inside(mouth, () => {
          at(ring * 6.4, 45.5, ring * 0.4, 0.52, 0.56, () => {
            seed(light("#ffe6ad"), light("#986e52"));
          });
        });
        drawPath(path("M -19 46 Q -5 54 11 49 Q 18 48 21 44"), null, "#fff9e4bc", 1.7);
      });
      drawPath(rim, null, light("#5c4364"), 4.25);
    }

    function collar() {
      const calyx = path(`
        M 0 -3 C -10 -4 -14 3 -16 9 C -17 12 -20 13 -20 16
        C -19 21 -13 21 -9 17 C -6 22 0 22 4 17
        C 9 21 16 18 19 14 C 14 11 14 5 9 1 Q 5 -3 0 -3 Z
      `);
      drawPath(calyx, gradient(-12, 3, 13, 20, [
        [0, light("#fff8e8")], [0.66, light("#f4e6d9")], [1, light("#d6bfc3")]
      ]), light("#694b58"), 3.15);
      inside(calyx, () => {
        drawPath(path(`
          M -23 11 L -23 -7 H 22 V 12 Q 17 15 12 13
          Q 8 16 4 13 Q -2 17 -8 13 Q -14 16 -19 13 Z
        `), gradient(-7, -3, 12, 16, [
          [0, light("#edcdeb")], [0.55, light("#c5a3ce")], [1, light("#9d7ba6")]
        ]), "#8362859e", 1.55);
        drawPath(path("M -12 9 Q -9 2 -2 1"), null, "#fff4efa5", 1.8);
      });
    }

    function berry(split) {
      const skin = path(`
        M -8 7 C -18 10 -25 20 -27 32 C -30 46 -20 57 -6 59
        C 10 62 24 53 27 40 C 30 25 21 13 12 8 C 6 5 -2 4 -8 7 Z
      `);

      function glass(showSeed) {
        drawPath(skin, radial(-10, 21, 44, [
          [0, light("#fff3ad")], [0.29, light("#ffdf77")],
          [0.61, light("#f4b64f")], [0.83, light("#d58b43")], [1, light("#b06a3e")]
        ]), light("#74482e"), 4.25);
        inside(skin, () => {
          drawPath(path(`
            M -24 39 C -19 51 -8 56 5 54 C 15 53 22 46 25 39
            C 24 51 11 58 -2 58 C -13 58 -22 51 -24 39 Z
          `), gradient(-18, 48, 18, 58, [
            [0, "#fff0a83e"], [0.52, "#ffe29d95"], [1, "#ffeabc77"]
          ]));
          if (showSeed) {
            drawPath(path(`
              M -16 37 C -16 26 1 23 13 28 C 21 32 18 45 11 50
              C 1 57 -16 49 -16 37 Z
            `), radial(2, 39, 21, [
              [0, night ? "#ffcd72dd" : "#ffe08ab3"], [0.64, "#ffda7766"], [1, "#ffdf7600"]
            ]));
            at(2.8, 39, 0.39, 0.89, 0.93, () => {
              seed(gradient(-6, -8, 7, 9, [
                [0, light("#fff0b9")], [1, light("#d68c47")]
              ]), "#a7693b9c");
            });
          }
          drawPath(path(`
            M -21 32 C -22 24 -17 17 -11 16 C -8 15 -6 17 -8 20
            C -11 25 -15 26 -18 32 Q -20 35 -21 32 Z
          `), gradient(-19, 16, -12, 34, [
            [0, "#fff9d8ed"], [1, "#fff3bd39"]
          ]));
          drawPath(path("M 19 21 C 24 28 25 36 22 42"), null, "#ffeac882", 1.65);
        });
      }

      if (split <= 0) {
        glass(true);
        collar();
        return;
      }

      const lid = path("M -37 -10 H 37 V 28 C 16 37 -12 38 -37 27 Z");
      const cup = path("M -37 27 C -12 38 16 37 37 28 V 66 H -37 Z");
      inside(cup, () => glass(false));
      oval(0, 32.5, 24.8, 4.7 + 2.8 * split, 0.018, gradient(0, 26, 0, 41, [
        [0, light("#ad683e")], [0.48, light("#e9a347")], [1, light("#ffe29a")]
      ]), light("#985e37"), 1.9);
      oval(3, 34, 7.8, 2.5, 0.02, "#92523578");
      at(-19, 31, -0.61 * split, 1, 1, () => {
        at(19, -31, 0, 1, 1, () => {
          inside(lid, () => glass(false));
          drawPath(path("M -25 30 C -12 36 13 36 25 30"), null, light("#d69b5a"), 2);
          collar();
        });
      });
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";
    roots();

    if (rooting) {
      const extend = ease(0, 0.93, phase);
      const sway = Math.sin(t * 1.8) * (0.9 + wind * 2.1);
      const tipX = 130 + 14 * extend + sway;
      const tipY = 173 - 16 * extend;
      stem(path(`
        M 123 186 C 120 182 118 ${176 - 12 * extend} 125 ${172 - 17 * extend}
        C 131 ${165 - 15 * extend} ${tipX + 4} ${tipY - 8} ${tipX} ${tipY}
      `), 9.6);
      at(tipX, tipY, 0.27 + sway * 0.026, 0.40 + 0.10 * extend, 0.42 + 0.11 * extend, bud);
      corm();
      c.restore();
      return;
    }

    const reach = ease(0, 1, phase);
    const width = sprouting ? 0.58 + 0.15 * reach : 0.97 + 0.03 * growth;
    const height = sprouting ? 0.41 + 0.30 * reach : (flowering ? 0.96 + 0.04 * reach : 1);
    const attention = env.hover ? 0.9 : env.kakaPresent && number(env.kakaDistance, 180) < 94 ? 0.46 : 0;
    const face = r.facing === -1 ? -1 : 1;
    const lean = (clamp((number(env.kakaDx, 0) * face + 90) / 180) - 0.5) * 3 * attention;
    const sway = lean + (1.45 + 4.7 * wind) * Math.sin(1.62 * t)
      + (0.36 + 1.28 * wind) * Math.sin(3.06 * t - 0.8) + 9 * droop;

    function point(x, y, weight, dx = 0, dy = 0) {
      return [
        124 + (x - 124 + sway * weight + dx) * width,
        212 + (y - 212 + (24 * droop + (snow ? 2.6 : 0)) * weight + dy) * height
      ];
    }

    const coords = (x, y, weight, dx, dy) => point(x, y, weight, dx, dy).join(" ");
    const leafSize = sprouting ? 0.49 + 0.24 * reach : width * (1 - 0.23 * droop);
    const leafAngle = (offset, fold) => 0.032 + fold * droop + (snow ? 0.055 : 0)
      + (0.020 + 0.052 * wind) * Math.sin(t * 2.13 - offset) - 0.078 * bloom;

    const pods = [
      { x: 166, y: 50, weight: 0.92, size: 1, lag: 0.22, release: 0.28, land: 160, roll: 0.12 },
      { x: 54, y: 88, weight: 0.56, size: 0.93, lag: 1.08, release: 0.12, land: 54, roll: -0.17 },
      { x: 206, y: 98, weight: 0.54, size: 0.84, lag: 1.89, release: -0.02, land: 200, roll: 0.10 }
    ];

    for (let i = 0; i < pods.length; i++) {
      const pod = pods[i];
      pod.drop = falling
        ? clamp((phase - pod.release) / (0.70 - pod.release))
        : action === "drop" && i === 2 && !sprouting && !flowering
          ? clamp((actionTime - 0.17) / 1.45)
          : 0;
      const shakeTime = actionTime - pod.lag * 0.09;
      const pluck = action === "drop" && shakeTime > 0
        ? Math.sin(shakeTime * 18) * Math.exp(-6.8 * shakeTime)
        : 0;
      const rebound = Math.sin(Math.PI * ease(0, 0.48, pod.drop));
      pod.dx = (0.7 + 1.85 * wind) * Math.sin(2.13 * t - pod.lag) + 3.5 * pluck;
      pod.dy = (0.5 + 1.30 * wind) * Math.sin(2.13 * t - pod.lag - 0.8)
        + (snow ? 1.9 : 0) - 5 * rebound - 2.8 * bloom;
      pod.tip = point(pod.x, pod.y, pod.weight, pod.dx, pod.dy);
      pod.swing = 0.038 * Math.sin(1.62 * t - pod.lag - 0.7)
        + (0.033 + 0.057 * wind + attention * 0.016) * Math.sin(2.66 * t - pod.lag)
        + 0.055 * pluck;
      pod.ring = (0.24 + 0.63 * wind + 0.16 * attention)
        * Math.sin(3.24 * t - pod.lag - 0.95) + pluck * 0.65;
    }

    leaf(true, point(125, 172, 0.22), leafSize, leafAngle(0.9, 0.27));

    const [top, left, right] = pods;
    if (!sprouting) {
      stem(path(`
        M ${coords(122, 130, 0.46)}
        C ${coords(105, 105, 0.55)} ${coords(90, 72, 0.60)} ${coords(75, 67, 0.61, left.dx * 0.45, left.dy * 0.45)}
        C ${coords(60, 62, 0.59, left.dx * 0.7, left.dy * 0.55)}
          ${coords(52, 73, 0.56, left.dx, left.dy)} ${left.tip.join(" ")}
      `), 10.6);
      stem(path(`
        M ${coords(128, 150, 0.34)}
        C ${coords(145, 128, 0.43)} ${coords(166, 89, 0.54)} ${coords(183, 82, 0.56, right.dx * 0.5, right.dy * 0.40)}
        C ${coords(197, 76, 0.55, right.dx * 0.8, right.dy * 0.65)}
          ${coords(207, 85, 0.54, right.dx, right.dy)} ${right.tip.join(" ")}
      `), 10.8);
    }

    stem(path(`
      M ${coords(124, 212, 0)}
      Q ${coords(121, 202, 0.035)} ${coords(122, 191, 0.08)}
      C ${coords(122, 184, 0.12)} ${coords(124, 177, 0.19)} ${coords(125, 172, 0.22)}
      C ${coords(127, 163, 0.26)} ${coords(129, 158, 0.30)} ${coords(128, 150, 0.34)}
      C ${coords(127, 142, 0.39)} ${coords(124, 136, 0.43)} ${coords(122, 130, 0.46)}
      C ${coords(117, 109, 0.62)} ${coords(111, 90, 0.74)} ${coords(116, 71, 0.81)}
      C ${coords(121, 48, 0.86)} ${coords(135, 24, 0.92)} ${coords(149, 27, 0.92, top.dx * 0.45, top.dy * 0.4)}
      C ${coords(161, 28, 0.92, top.dx * 0.72, top.dy * 0.65)}
        ${coords(167, 38, 0.92, top.dx, top.dy)} ${top.tip.join(" ")}
    `), sprouting ? 10.8 : 13.4);

    corm();
    leaf(false, point(122, 191, 0.08), leafSize * 0.99, leafAngle(1.63, 0.252));

    if (sprouting) {
      const scale = lerp(0.49, 0.78, reach);
      at(top.tip[0], top.tip[1], top.swing, scale * (1 + 0.09 * bloom), scale, bud);
    } else if (flowering) {
      const open = clamp(0.70 + 0.30 * reach + 0.24 * bloom - (night ? 0.12 : 0) - (snow ? 0.07 : 0));
      for (const pod of pods) {
        at(pod.tip[0], pod.tip[1], pod.swing, pod.size * (0.68 + 0.32 * open),
          pod.size * (1.04 - 0.04 * open), () => bell(pod.ring));
      }
    } else {
      for (const pod of pods) {
        if (pod.drop > 0) continue;
        const size = pod.size * (1 - 0.16 * droop) * (0.93 + 0.07 * reach);
        at(pod.tip[0], pod.tip[1], pod.swing, size * (1 + 0.035 * bloom), size, () => berry(0));
      }

      for (const pod of pods) {
        const q = pod.drop;
        if (q <= 0) continue;
        const size = pod.size * (1 - 0.16 * droop) * (0.93 + 0.07 * reach);
        const free = clamp(q / 0.65);
        const travel = ease(0, 0.76, q);
        const bounce = 6 * Math.sin(Math.PI * clamp((q - 0.65) / 0.27));
        const squash = 1 - 0.10 * Math.pow(Math.max(0, 1 - Math.abs(q - 0.65) / 0.084), 2);
        const x = lerp(pod.tip[0], pod.land, travel);
        const y = lerp(pod.tip[1], 221.5 - 60 * size, free * free)
          - bounce + (1 - squash) * 54 * size;
        const angle = lerp(pod.swing, pod.roll, travel) + 0.24 * Math.sin(Math.PI * travel);
        const split = pod === right ? ease(0.78, 0.98, q) : 0;

        at(x, y, angle, size * (1 + 0.42 * (1 - squash)), size * squash, () => berry(split));

        if (split > 0) {
          const out = ease(0.79, 1, q);
          c.save();
          c.globalAlpha *= ease(0.78, 0.86, q);
          at(lerp(x + 7, 230, out), lerp(y + 28 * size, 216, out) - 14 * Math.sin(Math.PI * out),
            0.72 + 1.16 * out, 0.83, 0.83, () => {
              seed(gradient(-5, -9, 7, 6, [
                [0, light("#fff3ca")], [0.61, light("#edc384")], [1, light("#b77f50")]
              ]), light("#805736"));
            });
          c.restore();
        }
      }
    }

    c.restore();
  }
});
