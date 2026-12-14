Kaka.define({
  type: "object",
  name: "探矿晶簇",
  use: "harvest",

  draw(c, env = {}, r = {}, a) {
    const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
    const clamp = value => Math.max(0, Math.min(1, value));
    const fract = value => value - Math.floor(value);
    const ease = (lo, hi, value) => {
      const u = clamp((value - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const ring = (value, damping, frequency) =>
      value > 0 ? Math.exp(-damping * value) * Math.sin(frequency * value) : 0;

    const t = finite(r.time);
    const stage = r.stage === "worn" || r.stage === "used" ? r.stage : "new";
    const wear = clamp((stage === "worn" ? 0.68 : stage === "used" ? 0.31 : 0.02) +
      0.23 * clamp(finite(r.wear)));
    const snow = Boolean(env.snow || env.sky === "snow");
    const rain = !snow && Boolean(env.rain || env.sky === "rain");
    const night = Boolean(env.night);
    const wind = clamp(finite(env.wind));
    const cold = snow || finite(env.temperature, 18) < 0;
    const shade = night ? 0.29 : rain ? 0.12 : snow ? 0.045 :
      env.sun || env.sky === "sun" ? 0 : 0.07;

    let active = r.action === "use" ? 1 : 0;
    const state = a && a.state;
    if (state) {
      const last = state.prospectorMotion;
      const gap = last ? t - last.time : 0;
      if (last && last.stage === stage && gap > 0 && gap < 0.23) {
        const dt = Math.max(0, Math.min(0.09, finite(a.dt, gap)));
        active += (last.active - active) * Math.exp(-16 * dt);
      }
      state.prospectorMotion = { time: t, stage, active };
    }

    const cycle = fract(t / 3.25 + 0.19);
    const press = active * (ease(0.025, 0.14, cycle) - ease(0.64, 0.78, cycle));
    const response = active * (ease(0.24, 0.39, cycle) - ease(0.59, 0.78, cycle));
    const returnToRest = 1 - ease(0.94, 1, cycle);
    const damping = (cold ? 0.76 : 1) * (1 - 0.19 * wear);
    const lift = 3.25 * press +
      0.88 * active * damping * ring(cycle - 0.15, 16, 60) * returnToRest;
    const sweep = ease(0.11, 0.36, cycle) - ease(0.69, 0.94, cycle);
    const rebound = 0.55 * ring(cycle - 0.36, 15, 63) -
      0.23 * ring(cycle - 0.91, 28, 84) * returnToRest;
    const needle = -1.69 + active * (3.24 * sweep + damping * rebound) +
      (1 - sweep * active) * (env.hover ? 0.055 : 0.021) * Math.sin(fract(t / 2.4) * Math.PI * 2);

    function mix(hex1, hex2, amount) {
      const first = parseInt(hex1.slice(1), 16);
      const second = parseInt(hex2.slice(1), 16);
      const u = clamp(amount);
      const channel = shift => {
        const x = (first >> shift) & 255;
        const y = (second >> shift) & 255;
        return Math.round(x + (y - x) * u);
      };
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    const tone = (hex, strength = 1) => mix(hex, "#39263f", shade * strength);
    const path = data => new Path2D(data);

    function stops(gradient, colors) {
      colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
      return gradient;
    }

    function linear(x0, y0, x1, y1, ...colors) {
      return stops(c.createLinearGradient(x0, y0, x1, y1), colors);
    }

    function radial(x, y, radius, ...colors) {
      return stops(c.createRadialGradient(x, y, 0, x, y, radius), colors);
    }

    function paint(shape, fill, stroke, width = 1) {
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

    function ellipse(x, y, rx, ry, rotation = 0) {
      const shape = new Path2D();
      shape.ellipse(x, y, rx, ry, rotation, 0, 2 * Math.PI);
      return shape;
    }

    function drawBead(x, y, rx, ry, rotation, opacity) {
      c.save();
      c.translate(x, y);
      c.rotate(rotation);
      c.globalAlpha *= opacity;
      paint(ellipse(0, 0, rx, ry),
        linear(-rx, -ry, rx, ry, "#fff1f1a8", "#ffd9e92a", "#58384a84"),
        "#633e5159", 0.8);
      paint(ellipse(-0.21 * rx, -0.34 * ry, 0.39 * rx, 0.24 * ry), "#fff7ebcd");
      c.restore();
    }

    const shellTop = `M27 147 C27 139 33 133 43 127 L68 113
      C77 108 88 106 101 106 L184 103 C207 102 225 111 230 125`;
    const shell = path(`${shellTop}
      C232 132 232 140 232 147 L232 181 C232 191 228 197 218 203
      L194 216 C186 220 176 221.7 163 221.7 H56
      C37 221.7 27 212 27 199 Z`);
    const cap = path(`${shellTop}
      C232 129 228 133 222 136 L197 145 C189 149 181 151 169 151
      L55 150 C40 150 32 151 27 147 Z`);
    const bevel = path(`M27 147 C32 151 40 150 55 150 L169 151
      C181 151 189 149 197 145 L222 136 C228 133 232 129 230 125
      C233 131 233 136 230 140 C228 143 225 144 220 147 L198 157
      C190 161 180 161 169 161 L55 160 C42 160 32 157 27 153 Z`);
    const cheek = path(`M177 148 L235 126 L239 194 L192 223 H173
      C188 219 193 211 193 198 L192 169 C192 159 187 154 177 153 Z`);

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    c.save();
    c.clip(shell);
    paint(shell, linear(37, 154, 174, 230,
      tone("#bd815d"), tone("#96573e"), tone("#723e37"), tone("#82504c")));
    paint(shell, radial(59, 165, 112, "#ffca8f4f", "#eeaa7630", "#ffbf7800"));
    paint(cheek, linear(189, 149, 229, 208,
      tone("#986047"), tone("#75413c"), tone("#603741"), tone("#a36655")));
    paint(path(`M188 157 C192 162 192 168 192 175 L193 198
      C193 207 189 212 184 215`), null, "#542c31a1", 2.3);
    paint(path(`M34 194 C34 207 42 215 58 216.5 H157
      C170 216.5 177 216 182 213.5`), null, "#ecab8466", 2.15);
    paint(path(`M225.5 156 L225 181 C225 189 222 193 216 197 L204 204`),
      null, "#f8c09973", 2.1);

    paint(cap, linear(69, 106, 167, 158,
      tone("#fff0be"), mix("#ecc98a", "#c59369", wear * 0.52),
      tone("#dca15f"), tone("#b97f4e")));
    paint(bevel, linear(65, 147, 77, 162,
      tone("#ffe0a1"), mix("#c58b4d", "#9e684d", wear * 0.55), tone("#835138")),
      "#805030", 2.25);
    paint(path(`M35 142 C49 129 72 113 97 111 L178 108
      C190 107.5 200 109 208 112`), null, rain ? "#fff7dfd4" : "#fff7daae", 2.25);
    paint(path(`M37 150 C55 153 74 152.5 93 153 M146 154 L168 154.5
      C181 154.5 188 152.5 194 150`), null, "#ffe8ad95", 1.8);

    if (wear > 0.12) {
      c.save();
      c.globalAlpha *= wear;
      paint(path(`M32 172 C41 166 57 167 64 173 C57 174 50 173 46 179
        C41 185 41 191 38 193 C34 189 33 181 32 172 Z`),
        linear(31, 167, 57, 181, "#ffd09934", "#ffc08e13", "#e89b8000"));
      paint(path(`M44 154 Q51 155 57 155 M171 156 Q176 156 180 155`),
        null, "#ffe2b395", 1.8);
      c.restore();
    }

    if (rain) {
      c.save();
      c.clip(cap);
      drawBead(57, 138, 3.7, 1.8, -0.17, 0.88);
      drawBead(200, 121, 2.4, 1.45, 0.19, 0.68);
      c.restore();
    }

    if (snow) {
      c.save();
      c.clip(cap);
      paint(path(`M38 139 C43 135 48 134 53 131 C57 129 62 130 66 131
        C70 133 65 135 62 136 C58 137 57 140 52 140
        C48 139 44 142 39 141 Q37 141 38 139 Z`),
        linear(47, 130, 52, 141, tone("#fff9f1"), tone("#efe3eb"), tone("#cdb6c6")));
      c.restore();
    }

    c.restore();
    paint(shell, null, "#593529", 4.4);

    c.save();
    c.transform(0.81, -0.39, 0.075, 0.94, 210, 174);
    paint(ellipse(0, 1.5, 13, 18), linear(-10, -13, 9, 17,
      "#4c2c30", tone("#9b6350"), tone("#b4775c")), "#603938", 2.3);
    paint(ellipse(0, -0.5, 9.7, 14.5), linear(0, -15, 0, 14,
      "#502e32", "#875545"));
    c.save();
    c.translate(0, -3 + press * 6.5);
    c.scale(1 - 0.09 * press, 1 - 0.07 * press);
    paint(ellipse(0, 0, 8.1, 9.5), linear(-6, -8, 6, 9,
      tone("#f8d699"), tone("#cf9558"), tone("#a5663f")), "#764933", 2);
    paint(path("M-4.8 -3.6 Q-1.8 -7.5 3.6 -5.8"), null, "#ffe7b39d", 1.5);
    c.restore();
    c.restore();

    function drawGauge() {
      c.save();
      c.transform(1, -0.025, 0.043, 0.85, 108, 184);
      paint(ellipse(1.8, 2.5, 38.7, 38.8),
        linear(-15, -29, 17, 37, "#61383165", "#4e2b318e"));
      paint(ellipse(0, 0, 37.8, 37.8), linear(-25, -31, 23, 35,
        tone("#ffedbb"), tone("#e1b173"), tone("#a66b43"), tone("#dbab79")),
        "#6f452f", 3.15);
      const face = ellipse(0, 0, 31.6, 31.6);
      paint(face, linear(-20, -25, 15, 32,
        tone("#faedcc", 0.61), tone("#fff4df", 0.48), tone("#e2c3ae", 0.65)),
        "#986c50", 2.2);

      for (let i = 0; i < 7; i++) {
        const angle = (i - 3) * 0.58;
        const sx = Math.sin(angle);
        const sy = -Math.cos(angle);
        const length = i % 3 === 0 ? 21 : 23.1;
        const tick = new Path2D();
        tick.moveTo(sx * length, sy * length);
        tick.lineTo(sx * 27.4, sy * 27.4);
        const ink = i === 6 ? mix("#9c5265", "#bd346d", response) : "#73574f";
        paint(tick, null, ink, i % 3 === 0 ? 2.7 : 2);
      }

      c.save();
      c.rotate(needle);
      const pointer = path(`M0 -25.5 Q1 -24.5 1.7 -21 L3.5 -0.5
        Q3.8 3 2.25 8 Q0 10 -2.25 8 Q-3.8 3 -3.5 -0.5
        L-1.6 -20.2 Q-1 -24.5 0 -25.5 Z`);
      paint(pointer, linear(-3, -20, 4, 4,
        "#f69d91", mix("#c76376", "#d45488", response), "#9c4059"), "#753849", 1.5);
      paint(path("M-0.65 -19 L-1.8 -4"), null, "#ffcfb8b9", 1);
      c.restore();

      paint(ellipse(0, 0, 5.9, 5.9), linear(-4, -4, 5, 5,
        tone("#fff0bd"), tone("#d99d5e"), tone("#ac704b")), "#895743", 1.65);
      paint(path(`M-25 -13 C-20 -23 -12 -27 -3 -28`), null, "#fffdf2a9", 1.7);
      paint(path(`M12 31 C20 28 26 23 30 16`), null, "#fff2c887", 1.45);
      c.restore();
    }

    drawGauge();

    c.save();
    c.translate(132, 123);
    c.rotate(-0.055);
    paint(ellipse(0, 2.8, 58.4, 16.9), linear(0, -13, 0, 20,
      "#7244300b", "#6a3c2c58", "#7446328a"));
    paint(ellipse(0, 0, 55.7, 16.4), linear(-33, -13, 30, 17,
      tone("#fff0bb"), tone("#d1a068"), tone("#9b6546"), tone("#dcab76")),
      "#805234", 2.7);
    const socket = ellipse(0, -0.2, 47, 11.1);
    paint(socket, linear(0, -11, 0, 12, "#572d3e", "#422536", tone("#8e5360")), "#75483c", 2);
    c.save();
    c.clip(socket);
    paint(ellipse(0, 3.4 - 0.44 * lift, 42, 9.3),
      linear(-10, -6, 7, 10, "#ab7a87", "#633a59", "#4f304b"), "#65394d", 1.7);
    if (night || response > 0.01) {
      c.globalAlpha *= (night ? 0.22 : 0) + 0.62 * response;
      paint(socket, radial(0, 8, 44, "#ffc6ebde", "#eb78c778", "#bf558d00"));
    }
    c.restore();

    const aperture = path(`M-126 -128 H121 V0 H47
      C47 6 26 11.1 0 11.1 C-26 11.1 -47 6 -47 0 H-126 Z`);

    function crystal(x, y, width, height, sway, lean, delay, glass, index) {
      c.save();
      c.translate(x, y);
      c.rotate(sway);

      const lowLeft = [-0.43, 0.052];
      const left = [-0.51, -0.696 - 0.22 * lean];
      const tip = [-0.1 + lean, -1];
      const crown = [0.288 + 0.35 * lean, -0.9];
      const right = [0.51, -0.684 + 0.21 * lean];
      const lowRight = [0.4, 0.05];
      const shoulder = [0.105 - 0.2 * lean, -0.63];
      const foot = [0.145, 0.065];

      function polygon(points, rounding = 0) {
        const result = new Path2D();
        const vertices = points.map(([px, py]) => [px * width, py * height]);
        vertices.forEach(([px, py], i) => {
          const before = vertices[(i + vertices.length - 1) % vertices.length];
          const after = vertices[(i + 1) % vertices.length];
          const approach = Math.min(rounding / (Math.hypot(before[0] - px, before[1] - py) || 1), 0.4);
          const leave = Math.min(rounding / (Math.hypot(after[0] - px, after[1] - py) || 1), 0.4);
          const dx = px + (before[0] - px) * approach;
          const dy = py + (before[1] - py) * approach;
          if (i === 0) result.moveTo(dx, dy);
          else result.lineTo(dx, dy);
          if (rounding > 0) {
            result.quadraticCurveTo(px, py, px + (after[0] - px) * leave, py + (after[1] - py) * leave);
          }
        });
        result.closePath();
        return result;
      }

      const crystalOutline = polygon([lowLeft, left, tip, crown, right, lowRight], 3.35);
      const front = polygon([[-0.57, left[1]], left, shoulder, foot, [-0.49, 0.11]]);
      const flank = polygon([shoulder, right, [0.56, -0.68], [0.43, 0.12], foot]);
      const crownLight = polygon([[-0.57, left[1]], [tip[0] - 0.05, -1.07], tip, shoulder, left]);
      const crownDark = polygon([tip, [tip[0] - 0.05, -1.07], [0.37, -0.96],
        [0.56, -0.68], right, shoulder]);

      c.save();
      c.clip(crystalOutline);
      paint(crystalOutline, linear(-0.24 * width, -height, 0.31 * width, 0,
        glass[0], glass[1], glass[2]));
      paint(front, linear(-0.43 * width, -0.64 * height, 0.2 * width, 0,
        glass[3], glass[4], glass[5]));
      paint(flank, linear(0.14 * width, -0.71 * height, 0.43 * width, 0,
        glass[6], glass[7], glass[8]));
      paint(crownLight, linear(-0.24 * width, -height, -0.07 * width, -0.61 * height,
        "#fff4eee9", glass[0], glass[3]));
      paint(crownDark, linear(-0.16 * width, -0.98 * height, 0.43 * width, -0.64 * height,
        glass[0], glass[9], glass[6]));

      paint(polygon([[-0.46, -0.49], [-0.15, -0.4], [0.133, -0.19],
        [0.38, -0.36], [0.36, -0.21], [0.145, -0.077], [-0.28, -0.176]]),
        linear(-0.26 * width, -0.49 * height, 0.25 * width, -0.13 * height,
          "#ffe5ed00", "#ffc5ed69", "#d791ee4c"));
      paint(polygon([[-0.48, -0.68], [-0.4, -0.655], [-0.36, -0.26], [-0.44, -0.36]]),
        linear(0, -0.68 * height, 0, -0.26 * height, "#fff2edb8", "#ffddf069", "#ffdef300"));

      const ridge = new Path2D();
      ridge.moveTo(left[0] * width, left[1] * height);
      ridge.lineTo(shoulder[0] * width, shoulder[1] * height);
      ridge.lineTo(right[0] * width, right[1] * height);
      paint(ridge, null, linear(-0.45 * width, -0.68 * height, 0.48 * width, -0.68 * height,
        "#fff2df98", "#ffdef0ab", "#fbc5ef25"), 1.55);
      const edge = new Path2D();
      edge.moveTo(0.46 * width, -0.605 * height);
      edge.quadraticCurveTo(0.43 * width, -0.35 * height, 0.365 * width, -0.12 * height);
      paint(edge, null, linear(0, -0.62 * height, 0, -0.08 * height,
        "#f6c9ed08", "#f8bce878", "#ffb8df46"), 1.8);

      if (night || shade > 0.06) {
        c.globalAlpha *= night ? 0.51 : 0.28;
        paint(crystalOutline, linear(-0.36 * width, -height, 0.41 * width, 0,
          "#43254100", "#4f28512b", "#3b254d6e"));
        c.globalAlpha /= night ? 0.51 : 0.28;
      }

      const travel = (cycle - 0.158 - delay) / 0.37;
      if (travel > 0 && travel < 1 && active > 0.005) {
        const waveY = height * (0.02 - 1.04 * travel);
        c.save();
        c.globalAlpha *= active * Math.sin(Math.PI * travel);
        paint(crystalOutline, linear(-0.14 * width, waveY - 0.19 * height,
          0.14 * width, waveY + 0.22 * height,
          "#ffacf000", "#f49ad06e", "#fff2ebea", "#ffb8e96d", "#e490e000"));
        paint(flank, linear(0, waveY - 0.035 * height, 0, waveY + 0.21 * height,
          "#ffc5f100", "#ffc9f377", "#f79be500"));
        c.restore();
      }

      if (wear > 0.4) {
        c.save();
        c.globalAlpha *= wear * 0.68;
        paint(polygon([[-0.46, -0.14], [-0.22, -0.085], [0.14, -0.02],
          [0.38, -0.1], [0.39, 0.08], [-0.48, 0.08]]),
          linear(0, -0.14 * height, 0, 0.06 * height, "#e8bee000", "#eac4d67b"));
        c.restore();
      }

      if (rain && index !== 1) {
        const drop = fract(t / 2.45 + 0.43 * index);
        drawBead(width * (-0.32 + 0.11 * drop), height * (-0.72 + 0.64 * drop),
          2.5, 3.9, -0.09, ease(0, 0.15, drop) * (1 - ease(0.81, 1, drop)));
      }

      if (snow && index === 0) {
        const frost = new Path2D();
        frost.moveTo(-0.41 * width, -0.815 * height);
        frost.lineTo((tip[0] - 0.035) * width, -1.025 * height);
        frost.lineTo(0.33 * width, -0.932 * height);
        frost.lineTo(0.36 * width, -0.848 * height);
        frost.bezierCurveTo(0.19 * width, -0.87 * height, 0.14 * width, -0.816 * height,
          0.02 * width, -0.835 * height);
        frost.bezierCurveTo(-0.13 * width, -0.86 * height, -0.23 * width, -0.793 * height,
          -0.41 * width, -0.815 * height);
        frost.closePath();
        paint(frost, linear(0, -height, 0, -0.81 * height,
          tone("#fff9f4"), tone("#e8d6e7"), tone("#cba7ca")));
      }

      c.restore();
      paint(crystalOutline, null, glass[10], index === 1 ? 4.25 : 3.85);
      c.restore();
    }

    c.save();
    c.clip(aperture);
    const windPhase = fract(t / 2.85) * Math.PI * 2;
    const sway = (0.005 + wind * (rain ? 0.018 : 0.011)) * Math.sin(windPhase);
    const recoil = delay => active * damping *
      (0.042 * ring(cycle - delay, 14, 62) - 0.019 * ring(cycle - 0.73 - delay * 0.1, 23, 83)) *
      returnToRest;

    crystal(21, 2.2 - 0.93 * lift, 41, 66, 0.57 + sway * 0.7 + recoil(0.23), 0.105, 0.067,
      ["#e9b9f2e8", "#af70c9d6", "#6e3677e6", "#e7b2ead1", "#a669b9d9",
        "#724281e6", "#b47acae8", "#713e8edb", "#52265fef", "#c893e0e8", "#4c2756"], 2);
    crystal(-24, 3.4 - 0.95 * lift, 43, 78, -0.55 + sway - recoil(0.2), -0.13, 0.039,
      ["#ffe0e6e6", "#db91b9da", "#97527de8", "#ffd7e4d6", "#eaa1c7d8",
        "#a8548be6", "#d9a0dedc", "#a15baddb", "#733978ed", "#f0b7ddd9", "#653454"], 0);
    crystal(0, 2 - lift, 57, 110, -0.063 + 0.44 * sway + recoil(0.17), 0.015, 0,
      ["#ffdeeee9", "#d18fcad8", "#894477e3", "#f6bdded9", "#d083bcd9",
        "#a35999de", "#d299dbeb", "#9656a2e3", "#632c69ed", "#efb3dde7", "#5e2b54"], 1);
    c.restore();

    const lip = path(`M-55 1 C-53 9.7 -29 16.3 0 16.3
      C29 16.3 53 9.7 55 1 C53 2.5 49 2.9 46 2.9
      C40 7.9 22.4 11.6 0 11.6 C-22.4 11.6 -40 7.9 -46 2.9
      C-49 2.9 -53 2.5 -55 1 Z`);
    paint(lip, linear(-29, 4, 30, 17, tone("#ffe4a3"), tone("#d4a06b"), tone("#b17a56")));
    paint(path(`M-49 6 C-38 12 -20 14.5 -4 14.6`), null, "#fff4c5ac", 1.65);
    if (night || response > 0.005) {
      c.save();
      c.globalAlpha *= (night ? 0.19 : 0.06) + response * 0.68;
      paint(lip, radial(3, 9, 39, "#ffd5e8cb", "#ec9dd67e", "#f3a1cd00"));
      c.restore();
    }
    c.restore();

    c.restore();
  }
});
