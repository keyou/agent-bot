Kaka.define({
  type: "plant",
  name: "花束",
  use: "plant",

  draw(c, env, r, a) {
    const tau = Math.PI * 2;
    const limit = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const unit = (x, fallback = 0) => Number.isFinite(x) ? limit(x, 0, 1) : fallback;
    const lerp = (x, y, p) => x + (y - x) * p;
    const ease = (lo, hi, x) => {
      const p = limit((x - lo) / (hi - lo), 0, 1);
      return p * p * (3 - 2 * p);
    };
    const time = Number.isFinite(r.time) ? r.time : 0;
    const cycle = seconds => {
      const n = (time % seconds) / seconds;
      return n - Math.floor(n);
    };
    const beat = tau * cycle(12);
    const phase = unit(r.phase);
    const wind = unit(env.wind);
    const rain = !!env.rain || env.sky === "rain";
    const snow = !!env.snow || env.sky === "snow";
    const night = !!env.night;
    const sun = !!env.sun || env.sky === "sun";
    const stage = r.stage || "fruit";
    const root = stage === "root";
    const sprout = stage === "sprout";
    const young = root || sprout;
    const fall = stage === "fall";
    const age = fall ? 0.76 + 0.24 * ease(0, 1, phase)
      : stage === "wilt" ? 0.2 + 0.56 * ease(0, 1, phase) : 0;
    const wetWeight = snow ? 5.5 : rain ? 3.4 : 0;
    const distance = Number.isFinite(env.kakaDistance) ? env.kakaDistance : 200;
    const near = env.hover ? 1 : env.kakaPresent && env.kakaState !== "away"
      ? 1 - ease(35, 122, distance) : 0;
    const side = Number.isFinite(env.kakaDx)
      ? limit(env.kakaDx / 54, -1, 1) * (r.facing === -1 ? -1 : 1) : 0;
    const growth = unit(r.growth, 0.8);
    const wear = unit(r.wear);

    function mix(first, second, amount) {
      const from = parseInt(first.slice(1), 16);
      const to = parseInt(second.slice(1), 16);
      const channel = shift => Math.round(lerp((from >> shift) & 255, (to >> shift) & 255, amount));
      return "#" + (0x1000000 + (channel(16) << 16) + (channel(8) << 8) + channel(0))
        .toString(16).slice(1);
    }

    function light(color, dusk, depth = 0.24) {
      return mix(color, dusk, night ? depth : rain ? 0.09 : sun ? 0 : 0.04);
    }

    function linear(x1, y1, x2, y2, ...colors) {
      const gradient = c.createLinearGradient(x1, y1, x2, y2);
      colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
      return gradient;
    }

    function radial(x, y, radius, ...colors) {
      const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
      colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
      return gradient;
    }

    function paint(shape, fill, stroke, width = 2.5) {
      const path = typeof shape === "string" ? new Path2D(shape) : shape;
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

    function oval(x, y, rx, ry, angle, fill, stroke, width) {
      const p = new Path2D();
      p.ellipse(x, y, rx, ry, angle, 0, tau);
      paint(p, fill, stroke, width);
    }

    function at(x, y, angle, sx, sy, draw) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(sx, sy);
      draw();
      c.restore();
    }

    function clip(path, draw) {
      c.save();
      c.clip(path);
      draw();
      c.restore();
    }

    function opacity(alpha, draw) {
      c.save();
      c.globalAlpha *= alpha;
      draw();
      c.restore();
    }

    function sway(i) {
      return (1.05 + 2.8 * wind) * Math.sin(2 * beat + 0.79 * i)
        + 1.45 * wind * Math.sin(5 * beat - 0.84 * i) + 1.6 * wind;
    }

    function dew(x, y, size, angle) {
      at(x, y, angle, size, size, () => {
        paint(`M 0 -5 C 1.8 -3.1 3.8 -0.6 3.6 1.6
          C 3.3 5.4 -3.7 5.6 -3.7 1.7 C -3.7 -0.7 -1.5 -3.6 0 -5 Z`,
        linear(-2, -4, 2.5, 4, "#fffef5bc", "#a6c8af4d", "#def5e5ba"),
        "#4d65596e", 0.8);
        paint("M -2.1 0.3 Q -2.3 -1.1 -0.7 -2.6", null, "#fffef6e5", 1.1);
      });
    }

    const paperEdge = light("#7c6564", "#67516c");
    const paperWhite = light("#fff9e9", "#ba9fb3");
    const paperCream = light(mix("#f1e4ce", "#e4c9bb", 0.32 * wear), "#b18fa8");
    const paperShade = light("#ceb4ad", "#846782");
    const leafEdge = light("#405437", "#493c4a");
    const wrapX = root ? 0.79 + 0.03 * phase : sprout ? lerp(0.82, 1, ease(0, 1, phase)) : 1;
    const wrapY = root ? 0.75 + 0.03 * phase : sprout ? lerp(0.78, 1, ease(0, 1, phase)) : 1;
    const leftLip = 1.25 * Math.sin(2 * beat + 1.2) * (0.35 + wind) + 0.28 * wetWeight;
    const rightLip = 1.35 * Math.sin(2 * beat - 0.3) * (0.3 + wind) + 0.2 * wetWeight;

    function wrapSpace(draw) {
      at(127, 115, 0, wrapX, wrapY, () => at(-127, -115, 0, 1, 1, draw));
    }

    function roots() {
      if (!root && !(sprout && phase < 0.68)) return;
      const spread = root ? lerp(0.7, 1, ease(0, 1, phase)) : 1;
      const alpha = sprout ? 1 - ease(0.2, 0.68, phase) : 1;
      opacity(alpha, () => at(127, 198, 0, spread, 1, () => {
        const strands = [
          [`M -6 -16 C -8 -6 -8 0 -14 5 Q -19 9 -27 10`, 4.4],
          [`M 3 -16 C 2 -7 8 0 11 7 Q 14 14 23 17`, 5],
          [`M 10 5 Q 18 7 24 3`, 3.4],
          [`M -2 -16 C -1 -6 -1 1 -5 9 C -8 15 -4 19 -6 21.5`, 5.1]
        ];
        for (const [path, width] of strands) {
          paint(path, null, light("#735c46", "#604a5b"), width);
          paint(path, null, linear(-17, -8, 16, 21, "#ecd5a4", "#caaa79", "#f2d6a5"), width - 2.25);
        }
      }));
    }

    function backPaper() {
      wrapSpace(() => {
        paint(`M 45 ${109 + leftLip}
          C 48 101 59 99 73 102 L 107 107
          Q 119 109 133 105 L 193 ${95 + rightLip}
          C 203 93 211 97 211 ${104 + rightLip}
          C 210 122 192 143 178 157 Q 150 176 104 171
          C 78 162 44 135 45 ${109 + leftLip} Z`,
        linear(70, 98, 165, 158, paperWhite, paperCream, paperShade), paperEdge, 4.4);
        paint(`M 52 ${110 + leftLip} C 66 103 92 112 110 114
          Q 121 116 140 111 L 195 ${101 + rightLip} Q 203 100 204 107
          C 197 132 169 153 132 158 C 94 155 66 132 52 ${110 + leftLip} Z`,
        linear(83, 103, 133, 154, light("#cdb7a5", "#95768c"), light("#927c77", "#62516c")));
        paint(`M 54 ${106 + leftLip} Q 65 102 86 107`, null, paperWhite, 2.1);
      });
    }

    const flowers = [
      {
        x: 121, y: 55, angle: -0.14, scale: 0.97, bend: 1,
        colors: ["#fff1ad", "#ffcf60", "#e6a13f", "#9c6531", "#b96f32"],
        center: ["#fff1a8", "#dfa14b", "#a06033"],
        outline: `M -20 -21 C -22 -30 -13 -38 -3 -38
          C 7 -39 15 -33 17 -24 C 27 -29 37 -23 39 -14
          C 42 -5 37 3 30 8 C 37 17 32 28 23 32
          C 14 37 6 33 0 26 C -7 34 -19 35 -26 29
          C -34 24 -36 15 -30 7 C -39 4 -43 -4 -39 -13
          C -36 -22 -27 -25 -20 -21 Z`,
        light: "M -15 -28 C -12 -34 -4 -35 2 -34 M -34 -14 Q -30 -20 -25 -19",
        folds: "M -20 -21 Q -14 -16 -10 -9 M 17 -24 Q 16 -17 7 -9 M 30 8 Q 21 5 14 6 M 0 26 Q 4 19 2 15",
        frost: "M -16 -31 Q -7 -37 4 -34"
      },
      {
        x: 71, y: 94, angle: -0.20, scale: 1.02, bend: -1,
        colors: ["#ffe8bc", "#ffb77c", "#ed875c", "#a25843", "#c06a53"],
        center: ["#fff2b6", "#e9a260", "#ab6249"],
        outline: `M -23 -23 C -24 -34 -15 -42 -3 -42
          C 8 -42 15 -36 18 -27 C 27 -32 38 -28 43 -20
          C 49 -10 43 -1 35 4 C 43 9 45 20 38 28
          C 29 37 16 37 8 29 C 2 39 -12 41 -22 35
          C -31 30 -33 23 -30 16`,
        cut: [-40, 15, -47, 8, -46, -2, -45, -14, -36, -24, -23, -23],
        tucked: [-24, 14, -18, 4, -18, -4, -18, -11, -19, -17, -23, -23],
        end: "Z",
        release: [-35, -4],
        light: "M -19 -31 Q -12 -39 0 -38 M -39 -8 Q -36 -15 -30 -16",
        folds: "M -23 -23 Q -18 -17 -10 -9 M 18 -27 Q 15 -18 8 -11 M 35 4 Q 26 2 16 5 M 8 29 Q 9 21 6 15 M -30 16 Q -20 15 -14 10",
        frost: "M -18 -35 Q -8 -42 3 -38"
      },
      {
        x: 171, y: 93, angle: 0.18, scale: 0.99, bend: 1,
        colors: ["#ffe1d8", "#f99db3", "#e8789b", "#9d4666", "#b95575"],
        center: ["#ffe8af", "#eba879", "#aa5c59"],
        outline: `M -22 -24 C -14 -34 -1 -32 5 -23
          C 10 -36 23 -39 32 -32 C 40 -27 41 -17 36 -10`,
        cut: [48, -8, 52, 2, 47, 11, 43, 19, 34, 23, 26, 21],
        tucked: [34, -6, 31, 1, 29, 5, 27, 11, 27, 18, 26, 21],
        end: `C 23 32 13 37 3 33 C -4 31 -8 26 -9 20
          C -17 29 -29 27 -36 19 C -42 12 -39 3 -32 -2
          C -40 -12 -34 -25 -22 -24 Z`,
        release: [37, 4],
        light: "M -27 -20 Q -21 -27 -12 -27 M 14 -30 Q 21 -34 27 -31",
        folds: "M 5 -23 Q 3 -17 3 -10 M 36 -10 Q 26 -9 15 -4 M 26 21 Q 19 18 13 11 M -9 20 Q -7 15 -5 11 M -32 -2 Q -24 -5 -15 0",
        frost: "M -27 -24 Q -20 -31 -10 -28"
      }
    ];

    function petalColors(spec) {
      const autumn = ["#f0dcc7", "#d7ad94", "#b7867f", "#805b58", "#a67068"];
      const dusk = ["#caa2a9", "#b8879d", "#9d647d", "#633e58", "#784b68"];
      return spec.colors.map((color, i) => light(mix(color, autumn[i], age * 0.75), dusk[i]));
    }

    const reach = root ? lerp(0.32, 0.44, ease(0, 1, phase))
      : sprout ? lerp(0.44, 0.94, ease(0, 1, phase))
      : stage === "flower" ? lerp(0.94, 1, ease(0, 0.85, phase)) : 1;

    const heads = flowers.map((spec, i) => {
      const opening = young ? 0 : stage === "flower"
        ? ease(0.03 + i * 0.086, 0.62 + i * 0.086, phase) : 1;
      const pulse = r.action === "bloom" ? Math.pow(0.5 - 0.5 * Math.cos(3 * beat - i * 0.76), 2) : 0;
      const x = 126 + (spec.x - 126) * reach + reach * sway(i)
        + near * side * 3.2 + age * spec.bend * i * 3;
      const y = 114 + (spec.y - 114) * reach + (6 + i * 4.5) * age
        + wetWeight * (0.65 + i * 0.13) + 1.05 * Math.sin(2 * beat - i * 0.6)
        - pulse * 3.6 - 1.5 * near;
      const gesture = r.action === "drop" ? 0.045 * Math.sin(8 * beat - i) : 0;
      const angle = spec.angle + sway(i) * 0.013 + spec.bend * (0.22 * age + wetWeight * 0.011)
        + 0.047 * side * near + gesture;
      return {
        spec, opening, pulse, angle,
        x: limit(x, 64, 181),
        y: Math.max(52.7, y),
        colors: petalColors(spec)
      };
    });

    function stem(head, i) {
      const end = head.y + (young ? 6 : 13);
      const base = 124 + i * 5;
      const p = new Path2D(`M ${base} 179 C ${base + 1} 153 ${head.x - sway(i)} ${end + 26} ${head.x} ${end}`);
      paint(p, null, leafEdge, young ? 6.7 : 8.8);
      paint(p, null, linear(head.x - 8, end, base + 7, 164,
        light("#b0bd78", "#787c6b"), light("#759459", "#596356"), light("#4f7049", "#51485b")),
      young ? 3.6 : 5.1);
    }

    function leaf(x, y, tipX, tipY, width, i) {
      const flex = sway(i + 3);
      const dx = tipX - x + flex * 0.52;
      const dy = tipY - y + wetWeight * 0.72 + age * 8 + 1.35 * Math.sin(2 * beat - i);
      const length = Math.hypot(dx, dy);
      const w = width * (1 - 0.16 * age);
      const blade = new Path2D(`M 0 0
        C ${0.2 * length} ${-0.16 * w} ${0.28 * length} ${-0.99 * w} ${0.59 * length} ${-0.88 * w}
        C ${0.81 * length} ${-0.86 * w} ${0.94 * length} ${-0.19 * w} ${length - 1} -1
        Q ${length + 1} 0 ${length - 1} 2
        C ${0.75 * length} ${0.66 * w} ${0.59 * length} ${0.75 * w} ${0.41 * length} ${0.51 * w}
        C ${0.24 * length} ${0.32 * w} ${0.09 * length} ${0.12 * w} 0 0 Z`);
      const sage = light(mix("#83a65e", "#a69d65", age), "#657060");
      const moss = light(mix("#4c7449", "#857e54", age), "#56535d");
      const rim = light("#b7ca84", "#93977d");
      at(x, y, Math.atan2(dy, dx), 1, 1, () => {
        const farSide = dx < 0 ? 1 : -1;
        paint(blade, linear(length * 0.48, farSide * w, length * 0.62, -farSide * w,
          rim, sage, moss), leafEdge, young ? 3.2 : 4);
        clip(blade, () => {
          paint(`M 3 0 Q ${0.48 * length} ${-0.27 * w} ${0.91 * length} -1
            C ${0.61 * length} ${0.62 * w} ${0.37 * length} ${0.49 * w} 3 0 Z`,
          linear(0, -w, 0, w, "#243c2924", "#3949380e", "#37413456"));
          paint(`M ${length * 0.19} 0 Q ${length * 0.51} ${-0.29 * w} ${length * 0.87} -1.4`,
            null, night ? "#dfe0aa7d" : "#e6edac9a", 1.6);
          paint(`M ${length * 0.34} ${-0.65 * w} Q ${length * 0.56} ${-0.96 * w} ${length * 0.75} ${-0.61 * w}`,
            null, "#f4f3c84d", 1.65);
          if (rain) dew(length * 0.63 + Math.sin(3 * beat + i) * 2.4, -w * 0.32, 0.75, i % 2 ? 0.6 : -0.6);
          if (snow && i !== 2) {
            const margin = dx < 0 ? 0.38 : -0.61;
            paint(`M ${length * 0.46} ${margin * w} Q ${length * 0.58} ${(margin - 0.08) * w} ${length * 0.72} ${(margin + 0.05) * w}`,
              null, light("#fff9ef", "#cfc5dd"), 5.3);
          }
        });
      });
    }

    function seedSprig() {
      if (stage !== "fruit" && stage !== "wilt" && !fall) return;
      const goldEdge = light("#92663b", "#75516a");
      const stalk = light("#b58d50", "#8e766e");
      const fill = () => linear(-4, -8, 5, 8,
        light("#fff0b1", "#c3a7a2"), light("#eac071", "#a98783"), light("#c38b46", "#8d626b"));
      at(151, 144, 0.017 * sway(4) + 0.09 * age, 1, 1, () => {
        const branch = `M 0 0 C 22 -16 34 -46 45 -76 Q 48 -88 50 -96
          M 44 -74 Q 52 -81 63 -85 M 47 -83 Q 43 -87 39 -89`;
        paint(branch, null, goldEdge, 4.6);
        paint(branch, null, stalk, 2.55);
        const size = stage === "fruit" ? lerp(0.89, 1, ease(0, 0.67, phase)) : 1;
        const grains = [[39, -91, -0.71, 0.84], [63, -86, 0.96, 0.91], [50, -98, 0.35, 1]];
        for (const [x, y, angle, scale] of grains) {
          at(x, y, angle, scale * size, scale * size, () => {
            paint(`M 0 -10 C 6 -7 8 -1 5 4 Q 3 8 0 9 C -5 6 -7 0 -4 -5 Q -2 -9 0 -10 Z`,
              fill(), goldEdge, 2.35);
            paint("M -2.7 0 Q -2.8 -4 -0.6 -6.6", null, "#fff6cfaa", 1.3);
          });
        }
      });
    }

    function frontPaper() {
      wrapSpace(() => {
        const left = 113 + leftLip;
        const right = 106 + rightLip;
        const face = new Path2D(`M 44 ${left}
          C 51 ${left + 3} 68 119 85 126 C 104 134 117 145 125 154
          C 138 133 173 122 204 ${right} Q 212 ${right - 5} 211 ${right + 5}
          C 207 135 183 160 160 178 L 153 203
          C 150 215 143 220 132 221 C 118 222 108 217 104 207
          L 95 179 C 69 162 51 143 44 ${left + 11} Q 41 ${left + 2} 44 ${left} Z`);
        paint(face, linear(82, 111, 174, 207, paperWhite, paperCream, paperShade), paperEdge, 4.45);
        clip(face, () => {
          paint(`M 43 ${left} C 59 121 77 119 93 130 Q 112 140 125 154
            C 124 178 120 190 130 222 L 94 219 L 62 173 L 38 136 Z`,
          linear(53, 119, 127, 202, paperWhite, light("#fff3dc", "#c4a8b5"), light("#e9d7c2", "#ae8ca4")));
          paint(`M 211 ${right + 4} C 197 128 180 145 159 156
            C 143 171 145 196 132 222 L 153 225 L 221 133 Z`,
          linear(196, 113, 144, 219, "#af848756", "#a67d8138", "#8c657361"));
          paint("M 125 155 C 124 174 120 196 131 217", null,
            linear(124, 157, 131, 219, "#a38277a3", "#ac8b7a6e", "#9e787c4d"), 2.45);
          paint("M 127 188 Q 127 204 135 215", null, "#fff6df9a", 1.8);
          paint(`M 47 ${left + 4} C 64 123 80 124 97 134 Q 111 142 122 154
            M 130 152 C 147 131 182 121 206 ${right + 2}`,
          null, paperWhite, 2.75);
          paint("M 53 133 C 64 150 76 160 94 172", null, "#fff9eb94", 1.8);
          oval(129, 177, 38, 19, 0, radial(128, 176, 36, "#82505a7d", "#94677135", "#a4828200"));
          if (rain) {
            dew(83, 143 + 3 * Math.sin(3 * beat), 0.7, -0.22);
            dew(171, 148, 0.53, 0.13);
          }
        });
      });
    }

    function ribbon() {
      const edge = light("#97434d", "#683b53");
      const bright = light("#ff9a87", "#c3808d");
      const coral = light("#ed6f63", "#a65e74");
      const dark = light("#b94c54", "#7f425e");
      wrapSpace(() => at(127, 174, -0.044 + 0.012 * Math.sin(2 * beat + 0.7), 1, 1, () => {
        const flutter = (0.035 + 0.075 * wind) * Math.sin(3 * beat + 1.5);
        at(-2, 3, flutter - 0.08 * wind, 1, 1, () => {
          paint(`M -5 -1 C -7 12 -20 20 -24 32 Q -25 35 -22 34
            L -12 29 L -7 36 Q -6 37 -5 34 Q -4 21 5 6 Z`,
          linear(-15, 3, -5, 35, dark, coral, bright), edge, 3.05);
          paint("M -19 29 Q -15 21 -10 17", null, "#ffd4ad75", 1.65);
        });
        at(3, 3, -0.78 * flutter, 1, 1, () => {
          paint(`M -4 0 C 10 3 14 16 24 25 Q 27 28 24 28
            L 15 27 L 12 34 Q 10 36 9 33 C 8 20 1 17 -6 8 Z`,
          linear(1, 1, 20, 30, dark, coral, light("#f7897c", "#af7788")), edge, 3.05);
        });
        at(4, -1, -flutter * 0.68 + 0.025 * near, 1, 1, () => {
          paint(`M -3 -3 C 7 -8 16 -18 29 -18 C 41 -18 43 -5 36 3
            C 31 10 15 9 -3 4 Z`,
          linear(12, -18, 26, 8, bright, coral, dark), edge, 3.5);
          paint(`M 1 1 Q 16 -8 30 -7 Q 37 -5 31 -1 Q 20 6 1 3 Z`,
            linear(12, -7, 22, 5, dark, coral));
          paint("M 17 -12 Q 27 -17 33 -13", null, "#ffd7b8a6", 1.9);
        });
        at(-4, -1, flutter * 0.8, 1, 1, () => {
          paint(`M 4 -3 C -7 -7 -18 -18 -30 -16 C -41 -14 -43 -3 -36 4
            C -29 12 -10 9 4 4 Z`,
          linear(-29, -16, -13, 11, bright, coral, dark), edge, 3.5);
          paint(`M 0 2 C -10 0 -22 -9 -30 -5 Q -35 -3 -29 1 Q -16 7 0 3 Z`,
            linear(-24, -7, -19, 6, dark, coral));
          paint("M -34 -8 Q -29 -15 -20 -11", null, "#ffddbfba", 2);
        });
        paint(`M -1 -5 C 4 -11 12 -8 12 -2 C 12 4 6 9 1 11
          Q -1 12 -3 10 C -10 6 -13 1 -11 -4 C -10 -9 -4 -10 -1 -5 Z`,
        linear(-7, -7, 8, 9, bright, coral, dark), edge, 2.8);
        paint("M -8 -3 Q -7 -6 -4 -6", null, "#fff1d3b7", 1.7);
      }));
    }

    function bud(head) {
      const [shine, body, shade, edge] = head.colors;
      paint(`M -1 7 C -13 4 -18 -5 -14 -16 C -11 -23 -3 -28 3 -26
        C 11 -24 16 -15 15 -7 C 14 1 8 7 -1 7 Z`,
      linear(-11, -22, 12, 6, shine, body, shade), edge, 3.8);
      paint("M -9 -15 Q -8 -21 -3 -22", null, "#fff8dc9f", 2.4);
      paint(`M -2 11 C -11 8 -16 0 -15 -9 Q -8 -8 -3 0
        Q 4 -8 13 -10 C 14 -1 10 6 3 10 Q 1 12 -2 11 Z`,
      linear(-10, -8, 7, 12, light("#b5c77d", "#8d8e75"), light("#759855", "#5d6c5b"), light("#50734a", "#534c5b")),
      leafEdge, 2.6);
      if (rain) dew(-6, -13, 0.62, -0.19);
      if (snow) paint("M -8 -21 Q -4 -25 2 -24", null, light("#fff9ed", "#dbcbde"), 4);
    }

    function shedding(head, i) {
      if (!head.spec.cut || young) return { loss: 0, flight: 0, alpha: 0 };
      if (!fall && r.action !== "drop") return { loss: 0, flight: 0, alpha: 0 };
      const clock = fall ? phase : cycle(4.8);
      const start = i === 1 ? 0.08 : 0.28;
      const end = i === 1 ? 0.73 : 0.88;
      const flight = limit((clock - start) / (end - start), 0, 1);
      const renewal = fall ? 1 : 1 - ease(0.91, 1, clock);
      return {
        loss: ease(start, start + 0.15, clock) * renewal * head.opening,
        flight,
        alpha: ease(0.015, 0.15, flight) * (1 - ease(0.7, 1, flight)) * ease(0.45, 0.8, head.opening)
      };
    }

    function blossom(head, loss) {
      const { spec, colors } = head;
      const [shine, body, shade, edge, underside] = colors;
      let outline = spec.outline;
      if (spec.cut) {
        const p = spec.cut.map((v, i) => lerp(v, spec.tucked[i], loss));
        outline += ` C ${p.slice(0, 6).join(" ")} C ${p.slice(6).join(" ")} ${spec.end}`;
      }
      const petal = new Path2D(outline);
      at(0, 4.1, 0, 1, 1, () => {
        paint(petal, linear(-30, -14, 30, 38, shade, underside, mix(underside, edge, 0.42)), edge, 4.3);
      });
      paint(petal, linear(-25, -37, 25, 35, shine, body, shade),
        linear(-28, -33, 22, 39, edge, edge, mix(underside, edge, 0.27)), 3.8);
      clip(petal, () => {
        oval(-14, -15, 32, 27, -0.25, radial(-18, -20, 30, "#fff3ce62", "#fff5d32b", "#fff5d300"));
        paint(spec.folds, null, linear(0, -31, 0, 29, "#93496943", "#9e52672a", "#9c4e614b"), 2.65);
        paint(spec.light, null, night ? "#fff1d889" : "#fff8ddae", 2.55);
        oval(3, 5, 23, 17, 0.12, radial(3, 5, 23,
          night ? "#ffd89585" : "#8d493d70", night ? "#ffdb9b24" : "#9c52382a", "#be737300"));

        const [top, mid, bottom] = spec.center;
        const pollen = mix(top, "#ebd1a8", age * 0.57);
        oval(0.7, 1.1, 14.5, 11.1, 0.11,
          linear(-7, -8, 8, 11, light(pollen, "#d6a69b"), light(mid, "#b58b85"), light(bottom, "#875675")),
          mix(edge, bottom, 0.5), 2.35);
        oval(-4.8, -2.1, 3, 2.55, -0.13, "#fff4c7d9");
        oval(2.05, -3.35, 2.45, 2, 0, "#fff0b9c9");
        oval(6.6, 1.3, 1.95, 1.7, 0, "#ffe7a7bb");
        if (rain) {
          dew(-19, -14 + Math.sin(3 * beat + spec.angle) * 2, 0.9, -0.28);
          dew(22, 13, 0.62, 0.21);
        }
        if (snow) {
          paint(spec.frost, null, light("#eee8e3", "#c7b8d3"), 8);
          paint(spec.frost, null, light("#fffaf0", "#e1d5e7"), 5);
        }
      });
    }

    function scales(head) {
      const s = head.spec.scale * (0.955 + growth * 0.045) * (1 + 0.065 * head.pulse - 0.083 * age);
      return [s, s * (0.88 - wetWeight * 0.012 - (night ? 0.055 : 0) - age * 0.077)];
    }

    function crown(head, release) {
      const [sx, sy] = scales(head);
      const open = head.opening;
      if (open < 0.55) {
        const budSize = root ? lerp(0.55, 0.72, phase)
          : sprout ? lerp(0.72, 1.03, ease(0, 1, phase)) : 1.03;
        opacity(1 - ease(0.12, 0.55, open), () => {
          at(head.x, head.y + 1.8, head.angle, budSize * (1 + head.pulse * 0.09), budSize, () => bud(head));
        });
      }
      if (open > 0.12) {
        const unfold = lerp(0.47, 1, open);
        opacity(ease(0.12, 0.53, open), () => {
          at(head.x, head.y, head.angle, sx * unfold, sy * unfold, () => blossom(head, release.loss));
        });
      }
    }

    function loosePetal(head, release) {
      if (release.alpha <= 0) return;
      const { spec, angle, colors } = head;
      const [sx, sy] = scales(head);
      const [ox, oy] = spec.release;
      const [shine, body, shade, edge] = colors;
      const u = release.flight;
      const drift = Math.sin(u * Math.PI * 2.2) * (6.5 + 3 * wind);
      const x = limit(head.x + ox * sx * Math.cos(angle) - oy * sy * Math.sin(angle)
        + (spec.bend * 18 + 14 * wind) * u + drift, 23, 233);
      const y = limit(head.y + ox * sx * Math.sin(angle) + oy * sy * Math.cos(angle)
        + 97 * u * (0.47 + 0.53 * u), 19, 211);
      const roll = angle + spec.bend * (0.85 + 3.5 * u) + 0.45 * Math.sin(8 * u);
      const turn = 0.55 + 0.45 * Math.abs(Math.cos(5.2 * u));
      opacity(release.alpha, () => at(x, y, roll, 0.85 * turn, 0.85, () => {
        paint(`M 0 11 C -5 6 -11 1 -10 -5 C -9 -13 4 -15 9 -8
          C 13 -2 7 7 0 11 Z`,
        linear(-6, -10, 6, 9, shine, body, shade), edge, 2.4);
        paint("M -6 -6 Q -3 -10 2 -10", null, "#fff5d798", 1.55);
      }));
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    roots();
    backPaper();
    heads.forEach(stem);

    const leafReach = young ? lerp(0.46, 0.96, (reach - 0.32) / 0.62) : 1;
    leaf(103, 139, lerp(103, 24, leafReach), lerp(125, 110, leafReach), 20 * leafReach, 0);
    leaf(146, 141, lerp(146, 228, leafReach), lerp(123, 106, leafReach), 21 * leafReach, 1);
    leaf(104, 126, lerp(104, 63, leafReach), lerp(101, 55, leafReach), 15 * leafReach, 2);

    seedSprig();
    frontPaper();

    const releases = heads.map(shedding);
    heads.forEach((head, i) => crown(head, releases[i]));
    ribbon();
    heads.forEach((head, i) => loosePetal(head, releases[i]));

    c.restore();
  }
});
