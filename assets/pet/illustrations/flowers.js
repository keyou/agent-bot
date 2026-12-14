Kaka.define({
  type: "plant",
  name: "花丛",
  use: "plant",

  draw(c, env = {}, r = {}, a = {}) {
    // 织潮铃长在潮水够不到的石缝里，退潮时的波纹留在了花瓣上。
    const tau = Math.PI * 2;
    const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
    const lerp = (a, b, u) => a + (b - a) * u;
    const smooth = (lo, hi, v) => {
      const u = clamp((v - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const fract = v => v - Math.floor(v);
    const number = (v, fallback) => Number.isFinite(v) ? v : fallback;
    const time = number(r.time, 0);
    const clock = ((time % 24) + 24) % 24;
    const turn = clock * tau / 8;
    const stage = r.stage || "flower";
    const phase = clamp(number(r.phase, 0.78));
    const vigor = clamp(number(r.growth, 0.7));
    const wear = clamp(number(r.wear, 0));
    const action = r.action || "idle";

    const distance = number(env.kakaDistance, Math.hypot(
      number(env.kakaDx, 1000), number(env.kakaDy, 1000)
    ));
    const target = {
      wet: env.rain || env.sky === "rain" ? 1 : 0,
      snow: env.snow || env.sky === "snow" ? 1 : 0,
      clear: env.sun || !env.sky || env.sky === "sun" ? 1 : 0,
      dark: env.night ? 1 : 0,
      wind: clamp(number(env.wind, 0.17)),
      near: Math.max(env.hover ? 0.88 : 0,
        env.kakaPresent ? 1 - smooth(30, 108, distance) : 0),
      opening: action === "bloom" ? 1 : 0
    };
    let weather = target;
    let actionAge = phase * 1.7;
    if (a && a.state) {
      let m = a.state.wovenTideFlowers;
      if (!m || time < m.time - 0.05) {
        m = a.state.wovenTideFlowers = {
          ...target, opening: 0, time, action, actionAt: time
        };
      }
      const dt = clamp(number(a.dt, time - m.time) || 1 / 60, 0, 0.15);
      for (const key of Object.keys(target)) {
        const speed = key === "snow" ? 2.8 : key === "near" ? 4.3 : 5.6;
        m[key] = lerp(m[key], target[key], 1 - Math.exp(-speed * dt));
      }
      if (m.action !== action) {
        m.action = action;
        m.actionAt = time;
      }
      actionAge = Math.max(0, time - m.actionAt);
      m.time = time;
      weather = m;
    }

    const { wet, snow, dark, wind, near } = weather;
    const sun = weather.clear * (1 - dark) * (1 - 0.78 * wet);
    const looking = clamp(number(env.kakaDx, 0) / 85, -1, 1) * (r.facing === -1 ? -1 : 1);
    const gust = Math.pow(0.5 + 0.5 * Math.sin(turn - 0.8), 3);
    const drought = stage === "wilt" ? 0.78 * smooth(0, 1, phase)
      : stage === "fall" ? lerp(0.78, 1, smooth(0, 1, phase)) : 0;
    const stemGrowth = stage === "root" ? lerp(0.045, 0.17, smooth(0.13, 1, phase))
      : stage === "sprout" ? lerp(0.17, 1, smooth(0, 1, phase)) : 1;
    const fruiting = stage === "flower" ? 0.16 * smooth(0.68, 1, phase)
      : stage === "fruit" ? lerp(0.16, 1, smooth(0, 0.92, phase))
      : stage === "wilt" || stage === "fall" ? 1 : 0;

    const path = d => new Path2D(d);
    function grad(x0, y0, x1, y1, stops) {
      const g = c.createLinearGradient(x0, y0, x1, y1);
      for (const [pos, color] of stops) g.addColorStop(pos, color);
      return g;
    }
    function radial(x0, y0, x1, y1, radius, stops) {
      const g = c.createRadialGradient(x0, y0, 0, x1, y1, radius);
      for (const [pos, color] of stops) g.addColorStop(pos, color);
      return g;
    }
    function ink(hex, alpha) {
      const v = parseInt(hex.slice(1), 16);
      return `rgba(${v >> 16},${(v >> 8) & 255},${v & 255},${clamp(alpha)})`;
    }
    function mix(first, second, amount) {
      const v = parseInt(first.slice(1), 16);
      const w = parseInt(second.slice(1), 16);
      const k = clamp(amount);
      const red = Math.round(lerp(v >> 16, w >> 16, k));
      const green = Math.round(lerp((v >> 8) & 255, (w >> 8) & 255, k));
      const blue = Math.round(lerp(v & 255, w & 255, k));
      return "#" + (0x1000000 + (red << 16) + (green << 8) + blue).toString(16).slice(1);
    }
    function material(hex, dry, shadow, dryAmount = drought) {
      return mix(mix(hex, dry, clamp(0.83 * dryAmount + 0.11 * wear)),
        shadow, 0.36 * dark + 0.17 * wet);
    }
    function paint(shape, fill, stroke, width = 1) {
      const p = typeof shape === "string" ? path(shape) : shape;
      if (fill) {
        c.fillStyle = fill;
        c.fill(p);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(p);
      }
    }
    function ellipse(x, y, rx, ry, fill, stroke, width = 1, angle = 0) {
      const p = new Path2D();
      p.ellipse(x, y, rx, ry, angle, 0, tau);
      paint(p, fill, stroke, width);
    }
    function frame(x, y, angle, sx, sy, draw) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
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
    function alpha(opacity, draw) {
      if (opacity <= 0) return;
      c.save();
      c.globalAlpha *= clamp(opacity);
      draw();
      c.restore();
    }
    function grain(n) {
      n = Math.imul(n ^ 0x297b619, 0x45d9f3b);
      n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    }
    function fibers(seed, count, x, y, w, h, shadow, light, strength) {
      const darkMarks = new Path2D();
      const lightMarks = new Path2D();
      for (let j = 0; j < count; j++) {
        const key = seed * 197 + j * 7;
        const xx = x + w * grain(key);
        const yy = y + h * grain(key + 1);
        const n = grain(key + 2);
        const marks = j % 3 === 0 ? lightMarks : darkMarks;
        marks.moveTo(xx, yy);
        marks.lineTo(xx + (n - 0.17) * 1.32, yy - 0.16 - 0.65 * n);
      }
      paint(darkMarks, null, ink(shadow, strength), 0.45);
      paint(lightMarks, null, ink(light, strength * 1.55), 0.48);
    }
    function cubic(points, u) {
      const v = 1 - u;
      const a = v * v * v;
      const b = 3 * v * v * u;
      const d = 3 * v * u * u;
      const e = u * u * u;
      return [
        a * points[0][0] + b * points[1][0] + d * points[2][0] + e * points[3][0],
        a * points[0][1] + b * points[1][1] + d * points[2][1] + e * points[3][1]
      ];
    }
    function waterBead(x, y, size, opacity) {
      alpha(opacity, () => frame(x, y, 0, size, size, () => {
        const drop = path("M0 -2.7 C.55 -1.65 1.85 -.54 1.75 .82 C1.62 2.6 -1.75 2.62 -1.88 .86 C-1.98 -.29 -.68 -1.57 0 -2.7Z");
        paint(drop, grad(-1, -2, 1, 2, [
          [0, "#d8f8ffad"], [0.34, "#4b7b922b"], [0.73, "#29395666"], [1, "#cbf6f3cc"]
        ]), "#334f6b91", 0.38);
        paint("M-.84 -.69Q-1.4 .03 -1.09 .68", null, "#effffff0", 0.53);
        paint("M.25 1.58Q1.12 1.47 1.24 .73", null, "#c9eff5c7", 0.39);
      }));
    }

    const palettes = {
      ivory: ["#514058", "#865469", "#cb958f", "#f3dcbc", "#fff5dd", "#d9dbe9", "#9d6477"],
      rose: ["#582d50", "#8c365c", "#c86383", "#f1a6a4", "#ffe0b4", "#ed88a3", "#984265"],
      blue: ["#343963", "#414477", "#657ac5", "#9fb7ed", "#e3e4fd", "#a9b5ef", "#565185"],
      violet: ["#392452", "#4a2977", "#7254bc", "#a08ae6", "#e5d5ff", "#94acf6", "#67418d"]
    };
    const design = [
      { color: "ivory", base: 134, x: 185, y: 96, bow: [150, 185, 160, 128],
        angle: 0.25, size: 0.84, delay: 0.10, side: 1,
        leaves: [[0.38, 1, 61, -0.22, 1.08], [0.54, -1, 48, -0.72, 0.85],
          [0.75, 1, 38, -0.33, 0.65]], pod: [0.42, 20, 0.72, 1] },
      { color: "rose", base: 119, x: 62, y: 105, bow: [99, 195, 91, 135],
        angle: -0.35, size: 0.80, delay: 0.05, side: -1,
        leaves: [[0.24, -1, 69, -0.28, 1.18], [0.47, 1, 54, -0.43, 0.88],
          [0.66, -1, 44, 0.23, 0.81]], pod: [0.54, -17, 0.85, -1] },
      { color: "blue", base: 141, x: 206, y: 153, bow: [162, 213, 178, 166],
        angle: 0.47, size: 0.60, delay: 0.15, side: 1,
        leaves: [[0.29, 1, 64, -0.12, 1.03], [0.52, -1, 42, -0.35, 0.75],
          [0.72, 1, 39, 0.13, 0.62]] },
      { color: "violet", base: 128, x: 121, y: 73, bow: [113, 175, 142, 115],
        angle: -0.10, size: 1.00, delay: 0, side: -1,
        leaves: [[0.21, 1, 55, -0.36, 1.06], [0.36, -1, 58, -0.38, 1.07],
          [0.52, 1, 49, -0.60, 0.89], [0.68, -1, 32, -0.54, 0.62]],
        pod: [0.59, 24, 1, 1] }
    ];
    const petalLayout = [
      [-1.44, 0.95, 0.89, -5, -2],
      [-0.75, 0.86, 0.98, -4, -4],
      [0.02, 0.97, 1.00, 0, -4],
      [0.92, 0.99, 0.91, 4, -3],
      [1.97, 0.94, 0.87, 7, 7],
      [-2.21, 1.03, 0.84, -7, 7],
      [2.92, 0.91, 0.79, 1, 9]
    ];
    const ranks = [3, 1, -1, 5, 0, 4, 2];

    const plants = design.map((d, id) => {
      const g = stemGrowth - d.delay * stemGrowth * (1 - stemGrowth);
      const h = 0.10 + 0.90 * g;
      const local = turn - id * 0.56;
      const shakeAt = actionAge - d.delay * 0.65;
      const snap = action === "drop" && shakeAt > 0 && shakeAt < 1.15
        ? Math.sin(19 * shakeAt) * Math.sin(Math.PI * shakeAt / 1.15) * Math.exp(-1.8 * shakeAt) : 0;
      const bend = g * (1.65 * Math.sin(local) +
        wind * (2.8 + 4.8 * gust + 3.6 * Math.sin(2 * local - 0.4)) +
        3.5 * near * looking + 4.7 * snap + d.side * (11 * drought + 4 * snow));
      const hang = g * (drought * (16 + 27 * d.size) + snow * (1.6 + 4 * d.size) +
        wet * 1.8 + wind * gust * 2.4 + 0.65 * Math.sin(2 * local));
      const x = d.base + (d.x - d.base) * h + bend;
      const y = 222 + (d.y - 222) * g + hang;
      const size = d.size * (0.49 + 0.51 * g) * (0.97 + 0.043 * vigor);
      const tilt = d.angle * h + 0.028 * bend + d.side * (0.49 * drought + 0.11 * snow)
        + 0.046 * Math.sin(local - 0.85) + 0.08 * snap;
      let open = 0;
      if (stage === "sprout") open = 0.12 * smooth(0.64, 1, phase);
      if (stage === "flower") {
        open = lerp(0.12, 1, smooth(0.02 + d.delay, 0.52 + d.delay, phase));
        open = lerp(open, 1, 0.88 * weather.opening);
      }
      if (stage === "fruit" || stage === "wilt" || stage === "fall") open = 1;
      if (stage === "sprout") open += 0.10 * weather.opening * smooth(0.25, 0.84, g);
      const points = [
        [d.base, 222],
        [d.base + (d.bow[0] - d.base) * h + bend * 0.12, 222 + (d.bow[1] - 222) * g + hang * 0.20],
        [d.base + (d.bow[2] - d.base) * h + bend * 0.59, 222 + (d.bow[3] - 222) * g + hang * 0.53],
        [x - Math.sin(tilt) * 10 * size, y + Math.cos(tilt) * 10 * size]
      ];
      const dry = ["#523847", "#784858", "#a76673", "#c88d81", "#e8bb96", "#b18a8f", "#875361"];
      const dim = ["#181f3e", "#272449", "#454777", "#797eac", "#adadd4", "#6c83ad", "#484165"];
      const colors = palettes[d.color].map((v, i) => material(v, dry[i], dim[i]));
      return { ...d, id, g, x, y, size, tilt, points, open, local, snap, colors };
    });

    function ribbon(points, width, taper, lo, hi) {
      const p = new Path2D();
      for (let edge = 0; edge < 2; edge++) {
        for (let j = 0; j <= 20; j++) {
          const u = edge ? 1 - j / 20 : j / 20;
          const at = cubic(points, u);
          const before = cubic(points, Math.max(0, u - 0.008));
          const after = cubic(points, Math.min(1, u + 0.008));
          const dx = after[0] - before[0];
          const dy = after[1] - before[1];
          const k = lerp(width, taper, u) * (edge ? hi : lo) / (Math.hypot(dx, dy) || 1);
          const x = at[0] - dy * k;
          const y = at[1] + dx * k;
          if (edge === 0 && j === 0) p.moveTo(x, y);
          else p.lineTo(x, y);
        }
      }
      p.closePath();
      return p;
    }
    function stem(points, width, tip, young) {
      const base = points[0];
      const end = points[3];
      const hue = material("#4b805c", "#887150", "#263f51", drought * 0.96);
      const rim = material(young ? "#bbdb8e" : "#a4c689", "#b99a6c", "#4f7375");
      paint(ribbon(points, width, tip, -1, 1), grad(base[0], base[1], end[0], end[1], [
        [0, "#303e3a"], [0.23, material("#365a46", "#65523d", "#243747")],
        [0.74, hue], [1, mix(hue, rim, 0.27)]
      ]), ink("#233d3d", 0.68), 0.55);
      paint(ribbon(points, width, tip, -0.73, -0.26), grad(base[0], base[1], end[0], end[1], [
        [0, ink(rim, 0.17)], [0.53, ink(rim, 0.75 + sun * 0.18)], [1, ink(rim, 0.54)]
      ]));
    }

    function rhizome() {
      const visible = 1 - 0.26 * smooth(0, 0.58, stemGrowth);
      const scale = 1 - 0.69 * smooth(0.15, 0.77, stemGrowth);
      frame(126, 224 - 24 * scale, 0, scale, scale, () => {
        alpha(visible, () => {
          const roots = [
            "M-12 10C-23 10 -25 18 -34 20Q-38 21 -40 23",
            "M-7 13C-12 16 -20 16 -23 23",
            "M-4 13C-4 19 -10 21 -11 23.6",
            "M3 13C4 17 1 20 5 23.4",
            "M9 12C13 16 17 16 21 22.8",
            "M13 8C21 8 26 16 34 19.8"
          ];
          for (let i = 0; i < roots.length; i++) {
            paint(roots[i], null, "#4c343b", i % 2 ? 1.9 : 2.4);
            paint(roots[i], null, i % 2 ? "#b28661" : "#d9b386", i % 2 ? 0.85 : 1.15);
          }
          paint("M-20 14q-5 0 -7 4M-13 18q-4 0 -6 4M12 15q5 -1 8 1M25 14q4 0 7 2",
            null, "#a8826c", 0.85);
          const husk = path("M-25 -2C-19 -14 -9 -14 -2 -17C6 -19 12 -12 21 -10C22 -5 28 -3 24 4C21 13 10 17 1 17C-12 17 -23 12 -25 -2Z");
          paint(husk, radial(-10, -8, -4, -3, 29, [
            [0, "#dbb898"], [0.33, "#b67f72"], [0.66, "#785164"], [1, "#463544"]
          ]), "#46323c", 1.25);
          inside(husk, () => {
            paint("M-28 -3C-9 8 7 -2 22 -12C14 3 7 9 -4 10C-13 12 -21 7 -28 3Z",
              grad(-9, -7, -4, 12, [[0, "#b37370"], [0.55, "#6d4758"], [1, "#482f498f"]]));
            paint("M-21 -5C-10 .5 5 -4 17 -12M-19 5C-7 13 11 3 19 -3M-14 11C-5 16 6 12 12 9",
              null, "#f2c49789", 0.9);
            fibers(31, 57, -24, -16, 49, 32, "#4a354d", "#f3dcc3", 0.26);
          });
          paint("M-13 -11C-8 -17 1 -21 7 -16C3 -14 1 -10 2 -6C-4 -9 -10 -5 -15 -9Z",
            grad(-12, -16, 4, -8, [[0, "#b1b583"], [0.45, "#e9d8a9"], [1, "#776e50"]]),
            "#77604f", 0.75);
        });
      });
    }

    const leafShape = path("M0 0C9 -4 15 -13 27 -16C35 -19 39 -17 44 -18Q43 -15 48 -17C56 -20 64 -17 72 -20C67 -16 65 -12 60 -9Q56 -6 53 -6L55 -5C47 2 36 8 26 7C14 7 7 2 0 0Z");
    const spine = [[0, 0], [21, 1], [48, -11], [71, -19.7]];

    function leaf(x, y, side, length, pitch, breadth, id, life, movement) {
      const thin = 0.80 + 0.20 * life;
      const sx = length / 72;
      const sy = breadth * Math.pow(sx, 0.60) * thin;
      const angle = side * pitch;
      const leafDry = clamp(drought * (0.80 + 0.26 * grain(id + 93)));
      const shade = material("#244d49", "#66483f", "#172b3c", leafDry);
      const green = material("#4c9976", "#a37651", "#2a586d", leafDry);
      const jade = material("#75b98a", "#ba9466", "#497c87", leafDry);
      const pale = material("#c9dfa0", "#d2ad7a", "#729399", leafDry);
      frame(x, y, angle, side * sx, sy, () => {
        paint(leafShape, grad(22, -22, 39, 8, [
          [0, mix(jade, pale, 0.33 + 0.17 * sun)], [0.24, jade], [0.54, green],
          [0.78, mix(green, shade, 0.52)], [1, shade]
        ]), shade, 0.94);
        inside(leafShape, () => {
          paint("M-2 1C25 2 45 -11 73 -20C67 -9 43 11 14 8Z",
            grad(35, -10, 40, 8, [[0, ink(shade, 0.74)], [0.49, ink(green, 0.36)], [1, ink(shade, 0.32)]]));
          paint("M3 -1C23 -17 36 -19 59 -18C46 -15 31 -8 23 -6C13 -2 8 -1 3 -1Z",
            grad(18, -15, 22, -2, [[0, ink(pale, 0.38 + sun * 0.22)], [1, ink(pale, 0)]]));
          for (let j = 0; j < 7; j++) {
            const u = 0.16 + j * 0.107;
            const [xx, yy] = cubic(spine, u);
            const span = Math.sin(u * Math.PI);
            paint(`M${xx} ${yy}q${5 + span * 4} ${-3 - span * 5} ${9 + span * 5} ${-8 - span * 7}
              M${xx + 0.6} ${yy + 0.6}q${5 + span * 4} 0 ${11 + span * 6} ${4 + span * 8}`,
              null, ink(pale, 0.29 + sun * 0.13 + 0.09 * (j % 2)), j % 2 ? 0.53 : 0.71);
          }
          paint("M1 0C20 1 48 -11 72 -20", null, ink(shade, 0.68), 1.65);
          paint("M1 -.45C20 .25 48 -11.75 71 -20.1", null, ink(pale, 0.91), 0.8);
          paint("M9 -4C20 -14 31 -18 42 -17M57 -18q7 0 13 -1.4", null, ink(pale, 0.73), 0.58);
          fibers(id + 59, 41, 6, -21, 64, 28, shade, pale, 0.22);
          if (wet > 0.05) {
            paint("M16 -8C28 -17 39 -13 56 -16C41 -10 32 -8 16 -8Z",
              grad(34, -16, 35, -7, [[0, ink("#d3f8ff", wet * 0.48)], [1, "#d3f8ff00"]]));
          }
          if (snow > 0.04 && id % 4 !== 2) {
            alpha(snow * (0.76 + 0.22 * grain(id + 23)), () => {
              paint("M12 -8Q17 -17 25 -17Q30 -21 36 -18Q43 -19 48 -17Q45 -13 41 -14Q37 -10 34 -12Q29 -9 24 -11Q20 -8 12 -8Z",
                grad(22, -19, 25, -9, [[0, "#f3f8f5"], [0.5, "#d6e8eb"], [1, "#8aacbd"]]));
              paint("M19 -13Q25 -17 31 -16Q36 -18 41 -16", null, "#fcffffdb", 0.8);
            });
          }
        });
      });

      if (wet > 0.08 && id % 3 === 0 && length > 27) {
        const run = fract(clock * (9 + id % 4) / 24 + grain(id * 3 + 21));
        const along = smooth(0.04, 0.82, run);
        const outward = 72 * sx * Math.sin(pitch) - 20 * sy * Math.cos(pitch) > -2;
        const u = outward ? lerp(0.48, 0.98, along) : lerp(0.74, 0.04, along);
        const [xx, yy] = cubic(spine, u);
        const dx = xx * side * sx;
        const dy = (yy + 1.1) * sy;
        const px = x + Math.cos(angle) * dx - Math.sin(angle) * dy;
        const py = y + Math.sin(angle) * dx + Math.cos(angle) * dy
          + 10 * Math.pow(clamp((run - 0.82) / 0.18), 1.7);
        const visible = smooth(0, 0.12, run) * (1 - smooth(0.88, 1, run)) * (1 - smooth(219, 223, py));
        waterBead(px, py, (0.57 + 0.30 * along) * (1 + 0.07 * movement), wet * visible);
      }
    }

    const petalShape = path("M-2.5 5C-7.4 1 -8.2 -7 -12 -13C-16.5 -20 -22.1 -25 -21 -33C-20.4 -38.8 -17.7 -42.7 -16.4 -46.1C-13 -42.3 -11.8 -43.3 -8.6 -46.5C-4.7 -50.1 -2.7 -52.6 .5 -49C4.1 -45.1 6.1 -43.7 10.4 -46.6C12.8 -43.2 12.2 -41.8 16.4 -39.7C23.6 -35.8 22.8 -27.4 18.2 -20.5C13.2 -13.1 8.1 -12 6.7 -3.5C6 1.2 2.9 5.4 -2.5 5Z");
    const bowlShape = path("M-22 -2C-20 -8 -14 -10 -8 -10C-4 -10 -3 -14 4 -13C8 -13 9 -10 14 -9C19 -7 23 -5 22 1C20 8 10 13 1 13C-10 13 -21 8 -22 -2Z");

    function petalPose(plant, j) {
      const [bearing, breadth, length, px, py] = petalLayout[j];
      const open = plant.open;
      const fold = drought * (0.35 + 0.34 * grain(plant.id * 17 + j));
      const ripple = Math.sin(2 * plant.local - j * 0.71) * (0.020 + 0.041 * wind + 0.020 * wet);
      const relax = open < 0.99 ? (1 - open) * 0.32 : 0;
      const rot = bearing * (1 - relax) + ripple + plant.snap * 0.073 +
        (j < 4 ? (j - 1.5) * fold * 0.11 : -fold * 0.22);
      return {
        x: px * (0.65 + open * 0.35), y: py * (0.69 + open * 0.31) + fold * 4,
        rot, sx: breadth * (0.34 + 0.66 * open) * (1 - 0.51 * fold),
        sy: length * (0.26 + 0.74 * open) * (1 - 0.53 * fold) *
          (1 + 0.026 * Math.sin(plant.local - j * 0.74) - 0.044 * wet)
      };
    }

    function petal(plant, j, airborne = false) {
      const [edge, neck, body, blush, lip, blue, vein] = plant.colors;
      const front = j >= 4;
      const hue = mix(blush, blue, (j % 3) * 0.17);
      const key = plant.id * 43 + j * 3 + 251;
      paint(petalShape, grad(2, 5, -7, -49, [
        [0, edge], [0.23, neck], [0.53, mix(body, neck, front ? 0.14 : 0.03)],
        [0.79, hue], [0.94, mix(hue, lip, 0.39 + sun * 0.19)], [1, mix(body, lip, 0.48)]
      ]), edge, front ? 1.03 : 0.84);
      inside(petalShape, () => {
        paint("M0 7C5 -5 3 -14 12 -26C15 -31 16 -37 10 -47C28 -45 29 -32 20 -17C15 -8 13 0 9 8Z",
          grad(4, -20, 24, -24, [
            [0, ink(neck, 0.02)], [0.40, ink(neck, 0.55)], [0.81, ink(edge, 0.57)], [1, ink(edge, 0.28)]
          ]));
        paint("M-5 -1C-8 -15 -23 -23 -20 -36Q-19 -42 -16 -46C-12 -44 -14 -38 -14 -34C-13 -26 -5 -17 -5 -1Z",
          grad(-20, -36, -5, -12, [[0, ink(lip, 0.73)], [0.45, ink(blue, 0.46)], [1, ink(lip, 0)]]));
        paint("M-18 -33C-11 -38 -11 -43 -4 -47Q-1 -50 1 -47C7 -39 11 -44 14 -41C11 -38 7 -37 3 -38C-5 -42 -9 -32 -18 -33Z",
          grad(-19, -38, 17, -32, [[0, ink(lip, 0.10)], [0.32, ink(lip, 0.58)], [1, ink(blue, 0.26)]]));
        paint("M1 3C-2 -12 -7 -22 -5 -31C-4 -36 -2 -39 -1 -45C4 -39 2 -31 2 -27C2 -15 8 -10 1 3Z",
          grad(-6, -40, 5, -5, [[0, ink(lip, 0.53)], [0.48, ink(blue, 0.22)], [1, ink(neck, 0.39)]]));
        for (let k = -3; k <= 3; k++) {
          const drift = k * 4.6;
          const end = -43 + Math.abs(k) * 2.1 + 2 * grain(key + k + 8);
          paint(`M${k * 0.69} 1C${k * 0.68 - 1} -10 ${drift * 0.83 - 4} -23 ${drift} ${end}`,
            null, ink(k % 2 ? vein : lip, k % 2 ? 0.31 : 0.36 + sun * 0.09), k === 0 ? 0.71 : 0.46);
        }
        paint("M-15 -30C-11 -33 -8 -38 -4 -39C.2 -41 3 -36 7 -37Q11 -37 14 -39M-17 -26C-9 -27 -8 -34 -2 -34C2 -34 4 -30 10 -32",
          null, ink(lip, 0.27 + sun * 0.22), 0.52);
        paint("M-19 -33C-19 -38 -17.5 -42 -16.3 -44.3M-12 -43.6C-7 -44.5 -3 -52 .2 -48.4M13 -40.5Q20 -37 20.5 -32",
          null, ink(lip, 0.63 + sun * 0.25), 0.76);
        fibers(key, 54, -21, -47, 43, 47, vein, lip, 0.24);
        if (dark > 0.03) {
          paint(petalShape, radial(1, -4, 1, -4, 31, [
            [0, ink("#ffbd73", dark * (0.43 + 0.09 * near) * (1 - 0.52 * drought))],
            [0.32, ink("#ffac6d", dark * 0.21)], [0.71, ink("#f27c85", dark * 0.07)], [1, "#f27c8500"]
          ]));
        }
        if (wet > 0.05) {
          paint("M-14 -29C-13 -34 -10 -34 -8 -36M9 -24C12 -28 15 -31 15 -35",
            null, ink("#e7faff", wet * 0.64), 0.82);
        }
        if (!airborne && snow > 0.04 && j < 4 && j !== plant.id % 4) {
          alpha(snow * (0.68 + 0.25 * grain(key + 4)), () => {
            paint("M-19 -37Q-20 -43 -16 -45Q-13 -47 -10 -46Q-5 -52 -1 -50Q3 -50 5 -45Q10 -43 12 -44Q12 -40 8 -39Q5 -37 .5 -40Q-4 -42 -7 -38Q-11 -36 -14 -38Q-16 -35 -19 -37Z",
              grad(-7, -50, -6, -37, [[0, "#f9fbf5"], [0.56, "#e2edf0"], [1, "#a4b7d1"]]));
            paint("M-15 -43Q-10 -43 -7 -46Q-3 -49 -.4 -47", null, "#ffffffc7", 0.75);
          });
        }
      });
    }

    function calyx(plant, budWeight) {
      const [edge, neck, body, face, light] = plant.colors;
      const green = material("#598368", "#8f684e", "#314b60");
      const pale = material("#aed08b", "#caa074", "#6b9691");
      paint("M-3 14C-4 10 -9 9 -12 4Q-9 0 -15 -6C-6 -4 -3 1 -2 4C2 -1 8 -1 13 -7C14 0 12 5 7 9C3 10 2 12 1 14Z",
        grad(-10, -5, 8, 13, [[0, pale], [0.42, green], [1, "#31403b"]]), "#334542", 0.8);
      paint("M-11 -3Q-7 3 -3 6M9 -1Q6 5 1 10", null, ink(pale, 0.68), 0.62);
      if (budWeight < 0.01) return;
      alpha(budWeight, () => {
        const bud = path("M-3 9C-11 6 -15 -3 -12 -14C-10 -23 -4 -25 -.5 -30C1 -24 5 -24 9 -19C16 -12 13 3 6 8Q2 11 -3 9Z");
        paint(bud, grad(-9, -18, 8, 7, [[0, light], [0.32, face], [0.61, body], [0.86, neck], [1, edge]]), edge, 0.93);
        inside(bud, () => {
          paint("M0 -31C-6 -23 2 -16 -2 -6C-4 -2 -1 4 2 9C-2 1 .5 -4 4 -10C7 -17 2 -24 0 -31Z",
            grad(-3, -20, 6, 7, [[0, ink(light, 0.74)], [0.57, ink(edge, 0.38)], [1, ink(edge, 0.68)]]));
          paint("M-9 -14Q-12 -5 -6 1M5 -21Q10 -15 10 -9", null, ink(light, 0.66), 0.72);
          fibers(500 + plant.id, 33, -13, -29, 26, 39, edge, light, 0.23);
        });
        paint("M-1 13C-4 8 -11 8 -12 -5C-10 -2 -7 -2 -5 2C-3 4 -2 6 -1 9C3 3 8 4 11 -3C11 6 6 9 2 12Z",
          grad(-8, -3, 4, 13, [[0, pale], [0.46, green], [1, "#35463a"]]), "#3d5346", 0.63);
      });
    }

    function throat(plant) {
      const [edge, neck, body, blush, lip] = plant.colors;
      const alive = 1 - 0.61 * drought;
      const lamplight = dark * alive;
      paint(bowlShape, radial(-1, -2, -1, 1, 24, [
        [0, mix("#c97c64", "#ffd28f", lamplight)], [0.29, mix(neck, "#c56867", 0.24 + 0.27 * lamplight)],
        [0.76, edge], [1, mix(body, edge, 0.38)]
      ]), ink(edge, 0.9), 0.8);
      inside(bowlShape, () => {
        paint("M-21 -4Q-15 -10 -7 -8Q0 -13 7 -10Q15 -9 21 -3M-20 1Q-12 10 1 10Q15 9 20 3",
          null, ink(lip, 0.61), 0.94);
        paint("M-18 -2C-10 -7 -5 -6 1 -7C10 -7 16 -4 19 0M-15 2Q-8 -1 -3 0M7 -4q5 0 9 4",
          null, ink(blush, 0.56), 0.52);
        if (lamplight > 0.02) {
          paint(bowlShape, radial(1, 2, 1, 2, 18, [
            [0, ink("#ffdd99", lamplight * 0.52)], [0.54, ink("#ffad75", lamplight * 0.25)], [1, "#ffad7500"]
          ]));
        }
      });
    }

    function stamens(plant) {
      const edge = plant.colors[0];
      const signal = smooth(0.12 + plant.delay, 0.86 + plant.delay * 0.55, near) * (1 - drought);
      const lit = dark * (1 - 0.65 * drought);
      const wax = mix("#e7aa78", "#ffe9a6", 0.35 + 0.49 * lit);
      const white = mix("#f9ddad", "#fff2cd", 0.53 * lit + 0.30 * signal);
      paint("M-4 8C-5 3 -4 -1 -1 -3C1 -5 5 -1 5 2Q5 6 2 9Z",
        grad(-3, -3, 4, 8, [[0, white], [0.41, wax], [1, "#874857"]]), edge, 0.69);
      for (let k = -3; k <= 3; k++) {
        const f = smooth(0.05 + Math.abs(k) * 0.085, 0.90, signal);
        const tipX = k * (3.45 + 1.18 * f) + 0.52 * Math.sin(2 * plant.local - k * 0.6);
        const tipY = -4.2 - (3.2 - Math.abs(k) * 0.59) * f + Math.abs(k) * 0.82 + drought * 3;
        const stalk = `M${k * 0.54} 7Q${tipX * 0.79 - 1} ${tipY + 5} ${tipX} ${tipY + 0.85}`;
        paint(stalk, null, ink(edge, 0.75), 1.55);
        paint(stalk, null, wax, 0.86);
        frame(tipX, tipY, k * 0.22, 1, 1, () => {
          paint("M-1.45 1C-2.3 -.2 -1.2 -1.9 .15 -2.1C1.2 -2.15 1.75 -1.3 1.59 -.35C1.5 .81 .47 1.51 -1.45 1Z",
            grad(-1, -2, 1.25, 1, [[0, white], [0.38, wax], [1, "#a95f59"]]), ink(edge, 0.66), 0.44);
        });
      }

      // 藏在花喉里的卷丝会依次舒展，露出原本贴在一起的双色内面。
      for (const side of [-1, 1]) {
        const u = smooth(side < 0 ? 0.13 : 0.28, 0.91, signal);
        const x = side * (2.2 + 5.3 * u);
        const y = -4.2 - 9.2 * u;
        const flourish = `M${side * 1.8} 5C${side * 0.5} -1 ${side * 1.4} ${y + 4} ${x} ${y}
          C${x + side * (2.3 + u)} ${y - 2.6} ${x + side * 4.1} ${y + 1.5} ${x + side * 1.5} ${y + 2}`;
        paint(flourish, null, "#674055", 1.97);
        paint(flourish, null, grad(0, y, 0, 5, [[0, white], [0.44, wax], [1, "#b36461"]]), 1.15);
      }
    }

    function release(plant, j) {
      if (stage !== "fall" || ranks[j] < 0) return -1;
      const order = ranks[j];
      const start = 0.045 + 0.092 * order + 0.024 * plant.id;
      return phase < start ? -1 : (phase - start) / (0.28 + 0.046 * grain(plant.id * 27 + j));
    }
    function attachedPetal(plant, j) {
      if (release(plant, j) >= 0) return;
      const p = petalPose(plant, j);
      frame(p.x, p.y, p.rot, p.sx, p.sy, () => petal(plant, j));
    }

    function flower(plant) {
      frame(plant.x, plant.y, plant.tilt, plant.size, plant.size, () => {
        const unfurl = smooth(0.07, 0.64, plant.open);
        calyx(plant, 1 - smooth(0.23, 0.77, plant.open));
        alpha(unfurl, () => {
          for (let j = 0; j < 4; j++) attachedPetal(plant, j);
          throat(plant);
          for (let j = 4; j < 7; j++) attachedPetal(plant, j);
          stamens(plant);
        });
      });
      if (wet > 0.08 && plant.open > 0.56 && release(plant, 6) < 0) {
        const p = petalPose(plant, 6);
        const u = fract(clock * (8 + plant.id) / 24 + plant.id * 0.293);
        const v = 1 - Math.pow(1 - clamp(u / 0.84), 1.5);
        const dy = -lerp(14, 48, v) * p.sy;
        const dx = (1.4 + 1.5 * Math.sin(3.1 * v)) * p.sx;
        const localX = p.x + dx * Math.cos(p.rot) - dy * Math.sin(p.rot);
        const localY = p.y + dx * Math.sin(p.rot) + dy * Math.cos(p.rot);
        const px = plant.x + plant.size * (localX * Math.cos(plant.tilt) - localY * Math.sin(plant.tilt));
        const py = plant.y + plant.size * (localX * Math.sin(plant.tilt) + localY * Math.cos(plant.tilt))
          + 8 * Math.pow(clamp((u - 0.84) / 0.16), 1.65);
        waterBead(px, py, 0.60 + 0.34 * v, wet * smooth(0, 0.16, u) * (1 - smooth(0.88, 1, u)));
      }
    }

    function flyingPetals(plant) {
      for (let j = 0; j < 7; j++) {
        const u = release(plant, j);
        if (u < 0 || u >= 1) continue;
        const p = petalPose(plant, j);
        const angle = plant.tilt + p.rot;
        const localX = p.x * Math.cos(plant.tilt) - p.y * Math.sin(plant.tilt);
        const localY = p.y * Math.cos(plant.tilt) + p.x * Math.sin(plant.tilt);
        const originX = plant.x + plant.size * (localX + 23 * p.sy * Math.sin(angle));
        const originY = plant.y + plant.size * (localY - 23 * p.sy * Math.cos(angle));
        const sign = j % 2 ? -1 : 1;
        const drift = u * (12 * sign + (20 + 18 * gust) * wind) +
          9 * Math.sin(tau * u + plant.id) * Math.sin(Math.PI * u);
        const x = clamp(originX + drift, 29, 227);
        const y = lerp(originY, 211 + 2 * grain(j + plant.id * 9), u * u * (1.42 - 0.42 * u));
        const curl = (1 - 0.60 * smooth(0.58, 1, u)) *
          (0.28 + 0.72 * Math.abs(Math.cos(u * (4.3 + j * 0.12))));
        alpha(1 - smooth(0.78, 1, u), () => {
          frame(x, y, angle + sign * (2.25 * u + 0.33 * Math.sin(tau * u)),
            p.sx * plant.size * curl, p.sy * plant.size * lerp(1, 0.60, u), () => {
              c.translate(0, 23);
              petal(plant, j, true);
            });
        });
      }
    }

    const podShell = path("M-1 0C-2 4 -10 6 -12 13C-15 20 -10 29 -4 29C1 29 1 25 5 24C12 22 14 14 10 9C7 5 3 4 2 0Z");
    const podWindow = path("M-2 4C-7 9 -10 12 -8 19C-7 24 -3 26 .2 23C3 20 4 17 3 13C2 8 .9 5 -2 4Z");

    function seed(x, y, angle, scale) {
      frame(x, y, angle, scale, scale, () => {
        paint("M-2.6 .5C-2.5 -1.8 -1.1 -3.3 1.2 -2.4C3.5 -1.4 3.4 1.2 1.8 2.6C.2 3.6 -1.7 2.6 -2.6 .5Z",
          grad(-2, -2, 2, 2, [[0, "#fae3a6"], [0.37, "#d49866"], [0.78, "#9d6260"], [1, "#5a3c4d"]]),
          "#694451", 0.61);
        paint("M-1.4 -.78q.6 -1.12 1.7 -1.03", null, "#ffedc3cc", 0.57);
      });
    }

    function capsule(plant) {
      if (!plant.pod || fruiting <= 0.003) return;
      const [where, reach, size, side] = plant.pod;
      const [px, py] = cubic(plant.points, where);
      const expansion = 0.22 + 0.78 * Math.sqrt(fruiting);
      const x = px + reach * expansion + 2.3 * wind * Math.sin(2 * plant.local - 0.1);
      const y = py - 11.5 * expansion + 2.8 * snow + 3.1 * drought;
      const fork = [[px, py], [px + reach * 0.32, py - 12 * expansion],
        [x - side * 4.5, y - 6.1 * expansion], [x, y]];
      stem(fork, 1.43, 0.60, false);

      const split = stage === "fall" ? smooth(0.15 + plant.delay, 0.52 + plant.delay, phase) : 0;
      const tilt = side * -0.25 + Math.sin(2 * plant.local - 0.8) * (0.071 + wind * 0.19)
        + plant.snap * 0.17;
      const scale = size * (0.23 + 0.77 * fruiting);
      frame(x, y, tilt, scale, scale, () => {
        const plum = material("#885976", "#92604f", "#493e60");
        const teal = material("#4d8b77", "#8a7054", "#355365");
        const lit = dark * (1 - 0.38 * split);
        paint(podShell, grad(-10, 8, 12, 22, [
          [0, "#3f4650"], [0.28, plum], [0.51, "#bb8a7c"], [0.76, teal], [1, "#37474e"]
        ]), "#48404d", 1.08);
        inside(podShell, () => {
          paint("M-2 1C-4 9 8 12 8 20Q13 17 13 12Q10 5 -2 1Z", "#e9bf9a6b");
          paint("M0 4C-1 10 10 16 3 25M3 4C9 10 13 14 8 20M-5 4C-12 12 -13 21 -7 27",
            null, ink("#f2c799", 0.59 + 0.15 * sun), 0.83);
          fibers(607 + plant.id, 38, -13, 2, 27, 28, "#65434f", "#ffdeaf", 0.30);
        });
        frame(-1.5 * split, 0, split * 0.18, 1 + split * 0.26, 1, () => {
          paint(podWindow, radial(-4, 13, -3, 14, 13, [
            [0, mix("#e7bd8a", "#ffe0a1", 0.75 * lit)], [0.45, mix("#b67f75", "#ffc782", lit * 0.8)],
            [0.83, "#764f64"], [1, "#513e53"]
          ]), "#513b51", 0.87);
          inside(podWindow, () => {
            paint("M-3 5C-6 11 -7 17 -3 24M0 7C1 12 3 17 .6 22", null, "#ffdda6b0", 0.72);
            for (let k = 0; k < 3; k++) {
              const keep = 1 - smooth(0.22 + k * 0.16, 0.43 + k * 0.16, split);
              alpha(keep, () => seed(-3.5 + 0.72 * Math.sin(k * 1.8), 10.1 + k * 5.2, 0.35 - k * 0.22, 0.68));
            }
          });
        });
        paint("M-3 1Q-2 -2 1 -3Q3 0 5 2L2 5L.5 2.8L-2 4Z", teal, "#3c5b53", 0.65);
        if (snow > 0.05) {
          paint("M-7 7Q-6 3 -3 3Q-1 .3 2 2Q4 1 6 4Q8 5 7 7Q5 6 3 7Q2 8 -.5 6Q-3 7 -7 7Z",
            ink("#e9f2f1", snow * 0.94));
        }
      });

      for (let k = 0; k < 3; k++) {
        const trigger = 0.32 + plant.delay + 0.078 * k;
        const flight = stage === "fall" ? (phase - trigger) / 0.30
          : action === "drop" && fruiting > 0.48 && k === 0 ? (actionAge - 0.25 - plant.delay) / 1.07 : -1;
        if (flight < 0 || flight >= 1) continue;
        const u = flight;
        const sx = x - 3 * scale + u * (side * (5 + 3 * k) + 15 * wind);
        const sy = lerp(y + (10 + k * 5) * scale, 221, u * u);
        alpha(smooth(0, 0.08, u) * (1 - smooth(0.88, 1, u)),
          () => seed(sx, sy, tilt + side * u * 4.8, scale * (0.76 - 0.19 * u)));
      }
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    rhizome();
    for (const plant of plants) {
      stem(plant.points, 1.40 + 1.05 * plant.g, 0.53 + 0.47 * plant.g, stemGrowth < 0.77);
    }

    for (const plant of plants) {
      for (let j = 0; j < plant.leaves.length; j++) {
        const [where, side, length, angle, breadth] = plant.leaves[j];
        const [x, y] = cubic(plant.points, where);
        const show = smooth(0.04 + where * 0.09, 0.46 + where * 0.32, plant.g);
        if (show < 0.015) continue;
        const wiggle = Math.sin(2 * plant.local - j * 0.64) * (0.029 + 0.069 * wind + 0.026 * wet);
        const pitch = angle - (1 - show) * 0.67 + wiggle
          + (0.08 + 0.12 * where) * snow + 0.28 * drought + 0.08 * plant.snap;
        leaf(x, y, side, length * (0.18 + 0.82 * show) * (0.93 + 0.09 * vigor),
          pitch, breadth * (0.64 + 0.36 * show), 7 + plant.id * 11 + j, show, wiggle);
      }
    }

    const crown = smooth(0.05, 0.64, stemGrowth);
    for (const [id, x, y, side, length, pitch, breadth] of [
      [81, 123, 221, -1, 80, -0.29, 1.05],
      [82, 135, 219, 1, 73, -0.31, 0.97],
      [83, 125, 220, -1, 51, -0.72, 0.85],
      [84, 128, 219, 1, 40, -0.86, 0.78]
    ]) {
      const size = lerp(10 + (id % 3) * 2, length, crown);
      const wiggle = 0.040 * wind * Math.sin(2 * turn - id * 0.6);
      leaf(x, y, side, size, pitch - 0.41 * (1 - crown) + wiggle + 0.13 * snow + 0.12 * drought,
        breadth, id, crown, wiggle);
    }

    for (const plant of plants) capsule(plant);
    for (const plant of plants) {
      alpha(smooth(0.055 + plant.delay * 0.20, 0.145 + plant.delay * 0.11, plant.g),
        () => flower(plant));
    }
    if (stage === "fall") {
      for (const plant of plants) flyingPetals(plant);
    }

    c.restore();
  }
});
