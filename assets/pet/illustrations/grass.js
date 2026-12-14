Kaka.define({
  type: "plant",
  name: "小草甸",
  use: "plant",
  draw: (() => {
    "use strict";

    const TAU = Math.PI * 2;
    const GROUND = 224;
    const loam = [45, 53, 48];
    const straw = [166, 119, 65];
    const linen = [231, 193, 118];

    // 三簇草的穗壳像织梭。薄壳合拢时护住谷粒，转向来客时露出绯色花药。
    const tufts = [
      {
        x: 61,
        back: [
          [57, -7, 24, -25, 55, -31, 48, 3.4, 0, -1],
          [65, 1, 28, -10, 58, -8, 62, 3.2, 1, 1],
          [71, 13, 22, 20, 44, 28, 52, 3.0, 0, -1],
          [62, -8, 27, -12, 39, -21, 54, 2.6, 2, 1],
          [71, 2, 17, 24, 30, 35, 29, 4.1, 1, -1],
          [57, -11, 17, -31, 32, -40, 24, 3.5, 1, 1]
        ],
        front: [
          [63, -9, 25, -29, 39, -41, 30, 5.1, 2, -1],
          [67, -4, 19, 1, 46, -15, 46, 4.7, 3, 1],
          [60, 7, 17, 21, 43, 34, 38, 4.5, 2, -1],
          [72, 3, 15, 17, 28, 27, 19, 3.8, 3, 1],
          [61, -8, 9, -14, 16, -27, 11, 3.3, 1, -1],
          [66, -1, 9, -7, 22, -13, 24, 3.5, 3, 1],
          [69, 5, 8, 13, 12, 23, 9, 2.8, 2, -1]
        ],
        stalks: [
          [55, -19, 50, 0.79, -0.15],
          [65, -10, 62, 0.99, 0.12],
          [69, 6, 52, 0.88, -0.08],
          [73, 20, 42, 0.73, 0.17]
        ]
      },
      {
        x: 127,
        back: [
          [117, -14, 28, -24, 52, -33, 53, 3.7, 0, -1],
          [125, -3, 23, -15, 57, -10, 66, 4.1, 1, 1],
          [134, 9, 20, 18, 59, 16, 64, 3.4, 0, -1],
          [133, 13, 20, 29, 46, 38, 45, 4.0, 1, 1],
          [122, -14, 25, -29, 31, -48, 23, 3.0, 1, -1],
          [139, 11, 11, 28, 31, 40, 30, 3.6, 0, 1]
        ],
        front: [
          [119, -7, 15, -19, 35, -30, 32, 5.2, 2, -1],
          [126, 1, 30, -4, 50, -18, 54, 4.9, 3, 1],
          [137, 5, 23, 16, 46, 29, 40, 5.0, 2, 1],
          [124, 4, 17, 25, 33, 34, 26, 4.5, 2, -1],
          [132, -6, 21, -5, 36, 2, 38, 4.1, 3, -1],
          [121, -12, 11, -24, 18, -38, 12, 3.6, 1, 1],
          [140, 9, 9, 17, 15, 31, 12, 3.5, 2, -1],
          [128, -3, 10, -13, 19, -20, 19, 3.3, 3, -1]
        ],
        stalks: [
          [117, -17, 55, 0.84, 0.14],
          [128, -4, 65, 1.03, -0.06],
          [133, 11, 56, 0.93, -0.19],
          [140, 22, 45, 0.70, 0.12]
        ]
      },
      {
        x: 190,
        back: [
          [183, -8, 32, -22, 54, -28, 50, 3.5, 0, -1],
          [185, -1, 27, -12, 41, -8, 61, 3.3, 1, 1],
          [192, 1, 29, 15, 53, 25, 56, 3.9, 0, 1],
          [196, 11, 31, 29, 41, 37, 41, 3.4, 1, -1],
          [198, 12, 16, 27, 29, 37, 23, 3.8, 0, 1],
          [180, -11, 13, -26, 29, -42, 27, 3.1, 0, -1]
        ],
        front: [
          [183, -6, 20, -24, 30, -32, 26, 4.5, 2, -1],
          [187, -2, 24, -9, 39, -21, 41, 4.7, 3, 1],
          [195, 8, 23, 20, 42, 28, 38, 4.8, 2, -1],
          [194, 14, 15, 29, 29, 42, 24, 4.9, 3, 1],
          [190, 3, 14, 5, 36, 14, 48, 3.5, 2, -1],
          [187, -5, 10, -17, 13, -29, 9, 3.4, 1, 1],
          [197, 4, 8, 19, 13, 29, 11, 3.1, 2, -1]
        ],
        stalks: [
          [181, -12, 49, 0.75, -0.23],
          [188, 1, 59, 0.99, 0.08],
          [195, 13, 54, 0.88, 0.11],
          [199, 25, 41, 0.72, -0.05]
        ]
      }
    ];

    const stages = ["root", "sprout", "flower", "fruit", "wilt", "fall"];
    const development = [
      [0.36, 0.13, 0.00, 0.00, 0.00, 0.00],
      [0.51, 0.29, 0.00, 0.00, 0.00, 0.00],
      [0.83, 0.76, 0.24, 0.00, 0.00, 0.00],
      [1.00, 1.00, 1.00, 1.00, 0.00, 0.00],
      [1.00, 0.98, 0.96, 0.82, 1.00, 0.00],
      [0.98, 0.86, 0.83, 0.49, 1.00, 1.00],
      [1.00, 0.81, 0.76, 0.41, 1.00, 1.00]
    ];

    const foliage = [
      [[44, 101, 101], [117, 177, 155], [31, 74, 83], [68, 129, 126]],
      [[55, 130, 113], [160, 201, 141], [30, 90, 89], [78, 149, 131]],
      [[83, 159, 112], [183, 220, 144], [36, 104, 94], [111, 171, 128]],
      [[132, 185, 104], [217, 234, 153], [54, 118, 84], [151, 196, 118]]
    ];

    const rachis = new Path2D("M 0 1 C -1.45 -5.2 0.7 -12.1 -0.4 -17.2 Q -0.75 -20.8 0.45 -23.7");
    const awn = new Path2D("M -0.4 -6.1 C -0.8 -8.8 -2.1 -10.7 -1.65 -13.1");
    const farHusk = new Path2D(
      "M 0 .55 C -2.65 -.25 -5.18 -3.2 -4.49 -6.12 C -4.05 -8.23 -2.37 -9.45 -2.53 -11.03 C -.57 -10.02 .33 -7.6 -.04 -5.27 C -.43 -2.92 1.08 -1.65 0 .55 Z"
    );
    const nearHusk = new Path2D(
      "M -.38 .7 C 1.68 .17 4.2 -2.05 4.47 -4.6 C 4.77 -7.08 2.71 -8.63 2.94 -10.61 C .57 -9.27 -.04 -7.19 .38 -5.16 C .8 -2.83 -1.43 -.9 -.38 .7 Z"
    );
    const huskLight = [
      new Path2D("M -.15 -.24 C -2.64 -2.5 -3.76 -4.93 -3.16 -7.03 Q -2.42 -9 -2.52 -10.54"),
      new Path2D("M .09 .02 C 1.45 -2.06 3.67 -3.36 3.47 -5.48 C 3.39 -7.38 2.62 -8.73 2.91 -10.24")
    ];
    const huskFibers = [
      new Path2D("M -.9 -1.9 Q -3.61 -4.88 -2.52 -8.7 M -.46 -3.4 Q -1.96 -5.38 -1.72 -8.03 M -2.15 -4.21 Q -3.73 -5.72 -3.03 -7.03"),
      new Path2D("M .6 -1.21 Q 3.33 -3.99 2.58 -7.98 M .97 -3.0 Q 2.25 -4.37 1.8 -7.32 M 2.2 -2.56 Q 3.84 -3.85 3.76 -5.79")
    ];
    const kernel = new Path2D(
      "M -.17 .34 C -1.72 -.21 -2.47 -2.79 -1.74 -4.74 C -1.32 -5.93 -.34 -6.8 .2 -7.93 C 1.25 -7.06 2.07 -5.25 2.13 -3.77 C 2.19 -1.5 1.16 -.12 -.17 .34 Z"
    );
    const kernelGroove = new Path2D("M -.28 -.29 C 1.36 -1.69 .28 -3.09 .67 -4.83 Q .99 -5.94 .39 -6.89");
    const kernelGlint = new Path2D("M -1.28 -3.14 Q -1.04 -5.49 .02 -6.11");
    const pollenThreads = new Path2D(
      "M 0 -.2 C -.47 -2.6 .06 -4.9 -1.15 -6.54 M .02 -.26 Q .72 -4.21 1.4 -5.68 M -.26 -.33 Q -1.78 -2.26 -2.23 -4.62"
    );
    const pollenBars = new Path2D(
      "M -1.17 -6.37 Q -2.54 -6.66 -2.32 -7.47 Q -1.93 -8.43 -.65 -8.48 Q -.19 -8.31 -.41 -7.82 Z M 1.36 -5.51 Q 1.1 -6.29 2.2 -7.02 Q 3.11 -7.02 2.85 -6.32 Q 2.51 -5.36 1.36 -5.51 Z M -2.18 -4.5 Q -3.25 -4.42 -3.28 -5.37 Q -3.08 -5.95 -2.45 -5.66 Z"
    );
    const budSheath = new Path2D(
      "M -.64 .88 C -2.95 -2.59 -2.13 -6.82 -1.11 -9.49 C -.32 -11.47 .3 -13.4 .06 -15.24 C 3.3 -11.53 3.79 -5.79 2.4 -2.11 Q 1.42 .12 -.64 .88 Z"
    );
    const budRib = new Path2D("M -.48 .18 C 1.48 -3.04 .58 -6.94 .52 -10.42 Q .58 -12.25 .18 -13.62");
    const waterBead = new Path2D(
      "M 0 -2.7 C .44 -1.63 1.67 -.24 1.64 .76 C 1.61 2.04 .8 2.58 -.14 2.52 C -1.39 2.49 -1.87 1.48 -1.65 .53 C -1.48 -.48 -.46 -1.72 0 -2.7 Z"
    );
    const waterGlint = new Path2D("M -.99 .61 Q -.97 -.08 -.42 -.72 M .36 1.88 Q .9 1.71 1.05 1.25");
    const headSnow = new Path2D(
      "M -4.15 .45 C -4.72 -.23 -3.8 -1.13 -2.57 -1.27 Q -2.03 -2.38 -.86 -2.2 Q -.02 -3.19 1.25 -2.4 Q 2.5 -2.58 2.92 -1.49 Q 4.44 -1.55 4.08 -.45 C 3.83 .5 2.39 .87 1.12 .49 Q -.18 1.14 -1.59 .66 Q -3.17 1.11 -4.15 .45 Z"
    );

    const spikelets = [
      [-1.16, -2.4, -1, 0.96],
      [0.85, -4.9, 1, 1.00],
      [-1.30, -8.1, -1, 1.03],
      [0.63, -10.8, 1, 0.93],
      [-0.93, -13.7, -1, 0.88],
      [0.48, -16.3, 1, 0.79],
      [-0.20, -19.3, 0, 0.69]
    ];

    const clamp = (value, min = 0, max = 1) => Math.min(max, Math.max(min, value));
    const mix = (from, to, amount) => from + (to - from) * amount;
    const fract = (value) => value - Math.floor(value);
    const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;

    function smooth(from, to, value) {
      const u = clamp((value - from) / (to - from));
      return u * u * (3 - 2 * u);
    }

    function grain(index) {
      let bits = Math.imul(index + 137, 0x45d9f3b);
      bits = Math.imul(bits ^ (bits >>> 16), 0x45d9f3b);
      return ((bits ^ (bits >>> 16)) >>> 0) / 4294967296;
    }

    function rgb(color) {
      return `rgb(${Math.round(color[0])},${Math.round(color[1])},${Math.round(color[2])})`;
    }

    function tint(from, to, amount) {
      return [
        mix(from[0], to[0], amount),
        mix(from[1], to[1], amount),
        mix(from[2], to[2], amount)
      ];
    }

    function leafTone(f, fresh, dry, amount) {
      let color = tint(fresh, dry, amount);
      color = tint(color, [29, 85, 91], f.wet * 0.18);
      color = tint(color, [75, 121, 139], f.snow * 0.14);
      color = tint(color, [109, 141, 129], (1 - f.sun) * 0.09);
      return rgb(tint(color, [16, 39, 63], f.dark * 0.48));
    }

    function linear(c, x0, y0, x1, y1, stops) {
      const gradient = c.createLinearGradient(x0, y0, x1, y1);
      for (const [offset, color] of stops) gradient.addColorStop(offset, color);
      return gradient;
    }

    function fill(c, path, color) {
      c.fillStyle = color;
      c.fill(path);
    }

    function line(c, path, color, width) {
      c.strokeStyle = color;
      c.lineWidth = width;
      c.stroke(path);
    }

    function contour(path, points, move = true) {
      const first = points[0];
      if (move) path.moveTo(first.x, first.y);
      else path.lineTo(first.x, first.y);
      for (let i = 1; i < points.length - 1; i++) {
        const p = points[i];
        const next = points[i + 1];
        path.quadraticCurveTo(p.x, p.y, (p.x + next.x) / 2, (p.y + next.y) / 2);
      }
      const last = points[points.length - 1];
      path.lineTo(last.x, last.y);
      return path;
    }

    function strip(first, second) {
      const path = contour(new Path2D(), first);
      contour(path, second.slice().reverse(), false);
      path.closePath();
      return path;
    }

    function point(curve, t) {
      const [x0, y0, x1, y1, x2, y2, x3, y3] = curve;
      const u = 1 - t;
      const dx = u * u * (x1 - x0) + 2 * u * t * (x2 - x1) + t * t * (x3 - x2);
      const dy = u * u * (y1 - y0) + 2 * u * t * (y2 - y1) + t * t * (y3 - y2);
      const length = Math.hypot(dx, dy) || 1;
      return {
        x: u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
        y: u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
        nx: -dy / length,
        ny: dx / length
      };
    }

    function readFrame(env, r, a) {
      const stage = Math.max(0, stages.indexOf(r.stage || "flower"));
      const phase = clamp(finite(r.phase, 0.72));
      const progress = smooth(0, 1, phase);
      const [spread, rise, culm, opening, ripe, dry] = development[stage].map(
        (value, index) => mix(value, development[stage + 1][index], progress)
      );

      const time = Math.max(0, finite(r.time));
      const clock = TAU * ((time % 8) / 8);
      const dx = finite(env.kakaDx) * (r.facing === -1 ? -1 : 1);
      const distance = Math.max(0, finite(env.kakaDistance,
        Number.isFinite(env.kakaDx) ? Math.hypot(dx, finite(env.kakaDy)) : 80));
      const approach = env.hover ? 1 : env.kakaPresent ? 1 - smooth(38, 146, distance) : 0;
      const action = r.action || "idle";
      const target = {
        wet: env.rain || env.sky === "rain" ? 1 : 0,
        snow: env.snow || env.sky === "snow" ? 1 : 0,
        sun: env.sun || env.sky === "sun" || !env.sky ? 1 : 0,
        dark: env.night ? 1 : 0,
        wind: clamp(finite(env.wind, 0.14)),
        approach,
        seek: clamp(dx / 85, -1, 1) * approach,
        bloom: action === "bloom" ? 1 : 0,
        drop: action === "drop" ? 1 : 0
      };

      const memory = a && a.state;
      let m = memory && memory.meadow;
      if (!m || time < m.time) {
        m = {
          ...target,
          time,
          action,
          actionStart: time,
          visitor: approach > 0.32,
          visitStart: time,
          visitSide: dx < 0 ? -1 : 1
        };
        if (memory) memory.meadow = m;
      } else {
        const dt = clamp(time - m.time || finite(a.dt), 0, 0.12);
        for (const key of Object.keys(target)) {
          const speed = key === "snow" ? 2.2 : key === "drop" || key === "bloom" ? 11 : 4.8;
          m[key] = mix(m[key], target[key], 1 - Math.exp(-dt * speed));
        }
        if (action !== m.action) {
          if (action !== "idle" || m.action !== "drop") m.actionStart = time;
          m.action = action;
        }
        if (!m.visitor && approach > 0.32) {
          m.visitor = true;
          m.visitStart = time;
          m.visitSide = dx < 0 ? -1 : 1;
        }
        if (approach < 0.17) m.visitor = false;
        m.time = time;
      }

      const actionAge = memory ? Math.max(0, time - m.actionStart) : time;
      const dropClock = (actionAge % 4.7) / 4.7;
      const shake = m.drop * smooth(0.01, 0.11, dropClock) *
        (1 - smooth(0.17, 0.45, dropClock)) * Math.sin(TAU * 5 * dropClock);
      return {
        ...m,
        clock, time, stage, phase, spread, rise, culm, opening, ripe, dry,
        shake, dropClock,
        bloomWave: m.bloom * (0.6 + 0.4 * Math.sin(TAU * ((actionAge % 3.6) / 3.6) - 0.8)),
        visitAge: memory ? time - m.visitStart : time % 4
      };
    }

    function welcome(f, x) {
      const delay = (0.5 - f.visitSide * (x - 128) / 224) * 0.73;
      const age = f.visitAge - delay;
      return f.approach * (0.10 + 0.90 * smooth(0.02, 0.19, age) *
        (1 - smooth(0.33, 0.92, age)));
    }

    function sway(f, x, lag) {
      const passage = 0.5 + 0.5 * Math.sin(f.clock - x * 0.036 - lag);
      const gust = passage * passage * passage;
      const drift = Math.sin(2 * f.clock - x * 0.046 - lag) +
        0.31 * Math.sin(5 * f.clock - x * 0.056 - lag * 1.4);
      return (drift * (1.38 + 3.2 * f.wind) + f.wind * (1 + 7.1 * gust)) *
        (1 - 0.44 * f.snow) + f.shake * 3.1 + f.seek * welcome(f, x) * 2.6;
    }

    function drawCrown(c, f, tuft, number) {
      const x = tuft.x;
      const reach = 9 + 6 * f.spread;
      const rootCount = 8;
      const exposed = 1 - smooth(0.32, 0.85, f.rise);

      for (let i = 0; i < rootCount; i++) {
        const seed = number * 30 + i;
        const bias = (i - 3.5) / 3.5;
        const start = x + bias * 6.8;
        const end = x + bias * (reach + grain(seed) * 5);
        const y = GROUND - 0.55 - grain(seed + 61) * 1.65;
        const root = new Path2D();
        root.moveTo(start, 217.1 - grain(seed + 7) * 3.7);
        root.bezierCurveTo(start - bias * 1.6, 219.0,
          end - bias * 3.5, y + 0.16, end, y);
        c.save();
        c.globalAlpha *= 0.48 + exposed * 0.48;
        line(c, root, leafTone(f, [111, 92, 66], loam, f.dry * 0.28), 1.13);
        const rootLight = new Path2D();
        rootLight.moveTo(start - 0.20, 217.5);
        rootLight.quadraticCurveTo(start + (end - start) * 0.22, y - 0.95, end - bias * 1.8, y - 0.12);
        line(c, rootLight, leafTone(f, [224, 195, 132], straw, f.dry * 0.24), 0.46);
        c.restore();
      }

      for (let i = 0; i < 5; i++) {
        const shift = (i - 2) * (3.4 + f.spread * 0.85);
        const tipX = x + shift + (i - 2) * 1.3;
        const height = 9 + 4.1 * grain(number * 21 + i) + 1.7 * exposed;
        const base = x + shift;
        const shoot = new Path2D();
        shoot.moveTo(base + 2.6, 222.7);
        shoot.bezierCurveTo(base - 0.9, 222.8, base - 3.7, 219.2, base - 2.4, 215.1);
        shoot.quadraticCurveTo(base - 0.85, 212.06, tipX, GROUND - height);
        shoot.bezierCurveTo(tipX + 1.95, GROUND - height + 3.51,
          base + 3.35, 219.8, base + 2.6, 222.7);
        shoot.closePath();
        fill(c, shoot, linear(c, base - 2, 221, tipX, GROUND - height, [
          [0, leafTone(f, [46, 64, 55], loam, f.dry * 0.45)],
          [0.46, leafTone(f, [113, 140, 85], straw, f.dry * 0.65)],
          [1, leafTone(f, [210, 217, 143], linen, f.dry * 0.68)]
        ]));
        const welt = new Path2D();
        welt.moveTo(base + 1.7, 221.4);
        welt.quadraticCurveTo(base - 0.85, 217.9, tipX + 0.18, GROUND - height + 1.45);
        line(c, welt, leafTone(f, [225, 217, 154], linen, f.dry * 0.53), 0.49);
      }
    }

    function bead(c, f, x, y, size, angle, alpha) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(size, size);
      c.globalAlpha *= clamp(alpha);
      fill(c, waterBead, linear(c, -1.4, -2.3, 1.3, 2.2, [
        [0, "rgba(226,249,240,0.91)"],
        [0.39, "rgba(134,211,204,0.27)"],
        [0.71, "rgba(25,80,96,0.71)"],
        [1, f.dark > 0.5 ? "#dba671" : "#a5e5df"]
      ]));
      line(c, waterBead, "rgba(22,67,77,0.55)", 0.37);
      line(c, waterGlint, "rgba(242,255,244,0.90)", 0.49);
      c.restore();
    }

    function bladeSnow(c, f, section, id) {
      const top = [];
      const foot = [];
      const start = 0.32 + grain(id + 705) * 0.22;
      const length = 0.26 + grain(id + 765) * 0.12;
      const upperSide = section(start + length / 2, 0).ny > 0 ? -1 : 1;

      for (let i = 0; i <= 10; i++) {
        const v = i / 10;
        const u = start + v * length;
        const hump = Math.sin(Math.PI * v);
        const shard = section(u, upperSide * (0.25 + 0.50 * f.snow * hump));
        const lip = section(u, upperSide * (0.25 - 0.27 * hump));
        const thickness = f.snow * hump * (1.4 + 1.25 * grain(id * 19 + i));
        top.push({ x: shard.x, y: shard.y - thickness });
        foot.push({ x: lip.x, y: lip.y + thickness * 0.21 });
      }
      c.save();
      c.globalAlpha *= smooth(0.08, 0.45, f.snow);
      const low = foot[5];
      fill(c, strip(top, foot), linear(c, low.x, low.y - 4, low.x, low.y + 1.2, [
        [0, rgb(tint([255, 253, 228], [185, 208, 224], f.dark))],
        [0.51, rgb(tint([226, 243, 232], [139, 176, 202], f.dark))],
        [1, rgb(tint([133, 184, 189], [70, 104, 135], f.dark))]
      ]));
      line(c, contour(new Path2D(), top.slice(2, 8)), "rgba(255,255,233,0.66)", 0.45);
      c.restore();
    }

    function drawBlade(c, f, tuft, spec, id, front) {
      const [base, ax, ah, bx, bh, ex, eh, breadth, palette, hand] = spec;
      const young = front && (id % 11 === 9 || id % 11 === 5);
      const dry = f.dry * (young ? 0.36 : 0.72 + 0.28 * grain(id + 19));
      const height = f.rise * (1 + 0.052 * f.bloomWave * hand);
      const bend = sway(f, base, id * 0.161) * (0.34 + eh / 87) * f.rise;
      const snowLoad = f.snow * (2.5 + 0.10 * eh) * f.rise;
      const sag = snowLoad + f.wet * 1.8 * f.rise + dry * (2.2 + 0.061 * eh);
      const curl = dry * (3.1 + 5.0 * grain(id + 91));
      const x = tuft.x + (base - tuft.x) * f.spread;
      const y = 222.37 - (id % 3) * 0.51;
      const curve = [
        x, y,
        x + ax * f.spread + bend * 0.08, y - ah * height,
        x + bx * f.spread + bend * 0.55 - hand * curl * 0.23,
        y - bh * height + sag * 0.38,
        clamp(x + ex * f.spread + bend + hand * curl, 11, 244),
        y - eh * height + sag
      ];
      const width = breadth * (0.31 + 0.69 * f.rise);
      const twist = 0.22 * Math.sin(2 * f.clock - base * 0.031 - id * 0.3) * f.wind;

      function section(u, across) {
        const p = point(curve, u);
        const taper = Math.pow(Math.max(0, Math.sin(Math.PI * u)), 0.87);
        const fold = 1 + hand * across * (0.19 + 0.11 * Math.sin(4.5 * u + twist));
        const w = (width * taper * (1.08 - 0.29 * u) * fold +
          0.72 * Math.pow(1 - u, 3)) * across;
        return { x: p.x + p.nx * w, y: Math.min(223.54, p.y + p.ny * w), ny: p.ny };
      }

      const left = [];
      const right = [];
      const keel = [];
      const count = 13;
      for (let i = 0; i <= count; i++) {
        const u = i / count;
        left.push(section(u, -1));
        right.push(section(u, 1));
        keel.push(section(u, hand * (0.13 + 0.23 * Math.sin(3.1 * u + twist))));
      }
      const outline = strip(left, right);
      const [mid, tip, foldMid, foldTip] = foliage[palette];
      const end = point(curve, 0.82);
      const shadowSide = hand > 0 ? strip(keel, right) : strip(left, keel);
      fill(c, outline, linear(c, x, y, end.x, end.y, [
        [0, leafTone(f, [22, 62, 61], loam, dry)],
        [0.26, leafTone(f, tint(mid, [26, 91, 86], 0.41), [114, 88, 59], dry)],
        [0.68, leafTone(f, mid, straw, dry * 0.88)],
        [1, leafTone(f, tip, linen, dry)]
      ]));
      fill(c, shadowSide, linear(c, x, y, end.x, end.y, [
        [0, leafTone(f, [19, 53, 56], [56, 49, 43], dry)],
        [0.59, leafTone(f, foldMid, [122, 88, 64], dry)],
        [1, leafTone(f, foldTip, [192, 147, 88], dry)]
      ]));
      line(c, outline, front ? "rgba(15,58,54,0.62)" : "rgba(14,50,54,0.67)", front ? 0.67 : 0.58);

      c.save();
      c.clip(outline);
      const rim = hand > 0 ? left : right;
      const ridge = contour(new Path2D(), keel.slice(2, count));
      line(c, ridge, leafTone(f, tint(mid, [234, 245, 166], front ? 0.65 : 0.50), linen, dry),
        front ? 0.53 : 0.41);
      c.globalAlpha *= 0.43 + 0.29 * f.sun + 0.23 * f.wet;
      line(c, contour(new Path2D(), rim.slice(4)), leafTone(f, [239, 251, 181], [248, 215, 154], dry),
        0.62 + f.wet * 0.19);

      const veins = new Path2D();
      const fibers = new Path2D();
      const marks = front ? 6 : 4;
      for (let j = 0; j < marks; j++) {
        const seed = id * 37 + j;
        const u = 0.24 + 0.091 * j + 0.025 * grain(seed);
        const side = j % 3 === 0 ? hand : -hand;
        const stem = section(u, hand * 0.13);
        const arc = section(u + 0.048, side * 0.44);
        const endVein = section(u + 0.116, side * (0.68 + 0.16 * grain(seed + 9)));
        veins.moveTo(stem.x, stem.y);
        veins.quadraticCurveTo(arc.x, arc.y, endVein.x, endVein.y);

        const strand = side * (0.32 + grain(seed + 21) * 0.45);
        const fleck = section(u + 0.025, strand);
        const tail = section(u + 0.065 + grain(seed + 31) * 0.046, strand * 1.05);
        fibers.moveTo(fleck.x, fleck.y);
        fibers.lineTo(tail.x, tail.y);
      }
      line(c, veins, "rgba(23,70,63,0.37)", 0.48);
      line(c, fibers, dry > 0.6 ? "rgba(106,62,34,0.50)" : "rgba(234,246,178,0.55)", 0.37);
      c.restore();

      if (front && f.snow > 0.08 && id % 3 !== 1 && f.rise > 0.34) bladeSnow(c, f, section, id);

      if (f.wet > 0.05 && f.rise > 0.31 && id % 6 < 2) {
        const cycle = fract((f.time % 9) * (3 / 9) + grain(id + 352));
        const travel = smooth(0.11, 0.90, cycle);
        const rollsOut = point(curve, 1).y > point(curve, 0.73).y + 1.15;
        const u = rollsOut ? mix(0.66, 0.973, travel) : mix(0.86, 0.13, travel);
        const drop = section(u, -hand * (0.22 + 0.42 * travel));
        bead(c, f, drop.x, drop.y, (0.53 + 0.24 * travel) * f.rise, 0.10 * hand,
          f.wet * smooth(0, 0.13, cycle) * (1 - smooth(0.80, 1, cycle)));
      }
    }

    function grainColors(f) {
      const dry = f.dry;
      return {
        root: rgb(tint(tint([133, 76, 35], [103, 68, 47], dry), [136, 63, 36], f.dark)),
        amber: rgb(tint(tint([206, 132, 51], [161, 114, 69], dry), [237, 121, 48], f.dark * (1 - 0.57 * dry))),
        honey: rgb(tint(tint([245, 187, 88], [201, 153, 90], dry), [255, 165, 72], f.dark * (1 - 0.62 * dry))),
        silk: rgb(tint(tint([255, 225, 145], [227, 193, 127], dry), [255, 199, 110], f.dark * (1 - 0.54 * dry))),
        rim: rgb(tint([255, 241, 181], [255, 218, 146], f.dark)),
        shadow: dry > 0.6 ? "rgba(97,66,45,0.84)" : "rgba(119,71,40,0.77)"
      };
    }

    function drawHusk(c, f, colors, side, spread, strength) {
      if (strength <= 0.001) return;
      const front = side === 1;
      const index = front ? 1 : 0;
      const shell = front ? nearHusk : farHusk;
      c.save();
      c.globalAlpha *= strength;
      c.rotate(side * spread);
      c.scale(1 - f.dry * 0.13, 1);
      fill(c, shell, linear(c, front ? -1 : 1, 0.7, side * 3.1, -9.3, [
        [0, colors.root],
        [0.26, colors.amber],
        [0.57, front ? colors.silk : colors.honey],
        [0.83, front ? colors.honey : colors.silk],
        [1, front ? colors.silk : colors.amber]
      ]));
      line(c, shell, colors.shadow, 0.43);

      c.save();
      c.clip(shell);
      const backlight = c.createRadialGradient(side * 2.8, -6.4, 0, side * 2.8, -6.4, 4.45);
      backlight.addColorStop(0, f.dark > 0.45 ? "rgba(255,181,76,0.64)" : "rgba(255,253,204,0.69)");
      backlight.addColorStop(0.50, "rgba(255,228,147,0.24)");
      backlight.addColorStop(1, "rgba(255,225,147,0)");
      c.fillStyle = backlight;
      c.fillRect(-6, -12, 12, 14);
      line(c, huskFibers[index], "rgba(128,70,40,0.40)", 0.35);
      c.restore();

      line(c, huskLight[index], colors.rim, 0.48);
      if (!front) line(c, awn, colors.honey, 0.42);
      c.restore();
    }

    function drawKernel(c, f, colors, weight, alpha) {
      if (alpha <= 0.001) return;
      c.save();
      c.globalAlpha *= alpha;
      c.scale(0.73 + weight * 0.37, 0.82 + weight * 0.15);
      const lit = c.createRadialGradient(-0.68, -4.78, 0.04, -0.11, -3.8, 5.1);
      lit.addColorStop(0, rgb(tint([255, 238, 166], [255, 247, 187], f.dark)));
      lit.addColorStop(0.25, colors.silk);
      lit.addColorStop(0.55, colors.amber);
      lit.addColorStop(0.88, colors.root);
      lit.addColorStop(1, "#754832");
      fill(c, kernel, lit);
      line(c, kernel, "rgba(113,62,32,0.78)", 0.42);
      line(c, kernelGroove, "rgba(129,68,39,0.62)", 0.42);
      line(c, kernelGlint, "rgba(255,250,205,0.78)", 0.53);
      c.restore();
    }

    function drawSpikelet(c, f, colors, spread, anthers, seed, shed, twist) {
      const wings = spread + 0.20 * shed;
      drawHusk(c, f, colors, -1, wings * (0.72 + 0.15 * twist), 1);
      drawKernel(c, f, colors, f.ripe, seed * (1 - shed));
      drawHusk(c, f, colors, 1, wings, 1 - shed * 0.43);
      if (anthers > 0.005) {
        c.save();
        c.globalAlpha *= anthers;
        c.rotate(-0.23 + twist * 0.18);
        line(c, pollenThreads, f.dark > 0.5 ? "#ffc178" : "#e6a060", 0.42);
        fill(c, pollenBars, linear(c, -2.1, -8.2, 2.1, -4.6, [
          [0, "#ffd59a"],
          [0.35, "#e58b67"],
          [1, "#a64d49"]
        ]));
        line(c, pollenBars, "rgba(134,62,43,0.60)", 0.31);
        c.restore();
      }
    }

    function drawStalk(c, f, colors, tuft, spec, id, falling) {
      const [base, reach, length, size, bias] = spec;
      const x = tuft.x + (base - tuft.x) * f.spread;
      const y = 221.7 - (id % 3) * 0.41;
      const visit = welcome(f, x);
      const side = reach < 0 ? -1 : 1;
      const swayTip = sway(f, x, id * 0.39 + 0.45) * (length / 50) * f.culm;
      const headTilt = sway(f, x, id * 0.39 + 0.94) * 0.013;
      const weight = f.ripe * (1.9 + 1.6 * grain(id + 51));
      const bow = (3.2 * f.wet + 7.9 * f.snow + weight + 5.6 * f.dry) * f.culm;
      const bend = reach * f.spread + swayTip + side * (0.5 * bow + f.dry * 1.8);
      const lift = length * f.culm;
      const curve = [
        x, y,
        x + bend * 0.03, y - lift * 0.36,
        x + bend * 0.39 - bias * 13 * f.culm, y - lift * 0.83 + bow * 0.17,
        clamp(x + bend, 24, 232), y - lift + bow
      ];
      const tip = point(curve, 1);
      const left = [];
      const right = [];
      const shine = [];
      for (let i = 0; i <= 10; i++) {
        const u = i / 10;
        const p = point(curve, u);
        const w = (0.99 - 0.55 * u) * (0.78 + 0.22 * f.culm);
        left.push({ x: p.x - p.nx * w, y: p.y - p.ny * w });
        right.push({ x: p.x + p.nx * w, y: p.y + p.ny * w });
        shine.push({ x: p.x - p.nx * w * 0.34, y: p.y - p.ny * w * 0.34 });
      }
      const tube = strip(left, right);
      fill(c, tube, linear(c, x, y, tip.x, tip.y, [
        [0, leafTone(f, [39, 80, 69], loam, f.dry)],
        [0.51, leafTone(f, [84, 127, 77], [135, 94, 56], f.dry)],
        [1, leafTone(f, [124, 139, 67], [167, 118, 69], f.dry)]
      ]));
      line(c, contour(new Path2D(), shine.slice(2)),
        leafTone(f, [185, 203, 130], [212, 169, 106], f.dry), 0.45);

      if (f.culm > 0.37) {
        const joint = point(curve, 0.61 + 0.13 * grain(id + 8));
        const knot = new Path2D();
        knot.moveTo(joint.x - joint.nx * 1.2, joint.y - joint.ny * 1.2);
        knot.quadraticCurveTo(joint.x + joint.ny * 0.85, joint.y - joint.nx * 0.85,
          joint.x + joint.nx * 1.22, joint.y + joint.ny * 1.22);
        line(c, knot, leafTone(f, [170, 169, 97], linen, f.dry * 0.64), 0.69);
      }

      const open = smooth(0.07, 0.82, f.opening + bias * 0.19);
      const headSize = size * mix(0.52, 1, smooth(0.17, 0.87, f.culm));
      const angle = clamp(Math.atan2(tip.ny, tip.nx) * 0.72 + bias + headTilt +
        side * (f.snow * 0.10 + f.dry * 0.17 + f.ripe * 0.06), -0.87, 0.87);
      c.save();
      c.translate(tip.x, tip.y);
      c.rotate(angle);
      c.scale(headSize, headSize);

      if (open < 0.995) {
        c.save();
        c.globalAlpha *= 1 - smooth(0.30, 0.99, open);
        fill(c, budSheath, linear(c, -2.8, 0, 2.9, -12.6, [
          [0, leafTone(f, [43, 88, 70], loam, f.dry)],
          [0.51, leafTone(f, [111, 150, 94], straw, f.dry)],
          [0.87, leafTone(f, [200, 216, 136], linen, f.dry)],
          [1, colors.silk]
        ]));
        line(c, budSheath, "rgba(33,73,60,0.78)", 0.49);
        line(c, budRib, leafTone(f, [220, 233, 163], linen, f.dry), 0.56);
        c.restore();
      }

      if (open > 0.018) {
        c.globalAlpha *= smooth(0.015, 0.69, open);
        line(c, rachis, leafTone(f, [107, 102, 54], straw, f.dry), 1.34);
        line(c, rachis, colors.honey, 0.46);

        for (let i = 0; i < spikelets.length; i++) {
          const [sx, sy, direction, scale] = spikelets[i];
          const serial = id * 17 + i * 3;
          const swing = Math.sin(3 * f.clock - x * 0.039 - i * 0.77);
          const fan = f.bloomWave * (0.074 + 0.046 * Math.sin(i * 0.82 + f.clock));
          const swivel = direction * (0.24 + 0.37 * open - i * 0.041 +
            0.12 * f.dry + fan - visit * 0.15) + bias * 0.36 +
            swing * (0.036 + f.wind * 0.051) * (1 - 0.52 * f.snow);
          const shellSpread = clamp(0.068 + 0.205 * open - f.ripe * 0.11 -
            f.dry * 0.075 + fan + visit * 0.33, 0.035, 0.65);
          const twist = 2 * grain(serial + 65) - 1;
          const unit = scale * (0.66 + 0.34 * open) * (1 + 0.047 * swing * f.wind);
          const threshold = 0.055 + 0.73 * grain(serial + 79);
          const fallAge = (f.phase - threshold) * 4.05;
          const actionAge = (f.dropClock - 0.13 - 0.18 * grain(serial + 53)) * 4.7;
          const shedding = f.stage === 5;
          const selected = grain(serial + 237) < 0.27;
          const stageShed = shedding ? smooth(0, 0.075, fallAge) : 0;
          const actionShed = selected ? f.drop * smooth(0, 0.08, actionAge) *
            (1 - smooth(2.17, 2.91, actionAge)) : 0;
          const shed = Math.max(stageShed, actionShed);
          const seed = smooth(0.03, 0.72, f.ripe);
          const anthers = clamp(open * (1 - smooth(0.27, 0.80, f.ripe)) *
            (0.55 + 0.34 * f.bloomWave + visit * 0.74));
          const joint = new Path2D();
          joint.moveTo(-0.12, sy + 1.17);
          joint.quadraticCurveTo(sx * 0.55, sy + 0.61, sx, sy);
          line(c, joint, colors.amber, 0.71);

          c.save();
          c.translate(sx, sy);
          c.rotate(swivel);
          c.scale(unit, unit);
          drawSpikelet(c, f, colors, shellSpread, anthers, seed, shed, twist);
          c.restore();

          const age = shedding ? fallAge : actionAge;
          const duration = 0.72 + 0.68 * grain(serial + 86);
          const flightAlpha = shedding ? 1 : f.drop;
          if (selected && flightAlpha > 0.01 && age > 0 && age < duration) {
            const localX = sx + Math.sin(swivel) * 3.4 * unit;
            const localY = sy - Math.cos(swivel) * 3.4 * unit;
            falling.push({
              x: tip.x + (localX * Math.cos(angle) - localY * Math.sin(angle)) * headSize,
              y: tip.y + (localX * Math.sin(angle) + localY * Math.cos(angle)) * headSize,
              base: x + reach * f.spread * 0.68,
              angle: angle + swivel,
              u: age / duration,
              alpha: flightAlpha * smooth(0.20, 0.86, open),
              size: headSize * unit,
              id: serial,
              seed: seed > 0.41
            });
          }
        }

        if (f.snow > 0.10 && id % 3 !== 0) {
          c.save();
          c.translate(-0.8, -17.6 + (id % 3) * 2.5);
          c.rotate(-angle * 0.78);
          c.scale(0.50 + f.snow * 0.37, 0.42 + f.snow * 0.40);
          c.globalAlpha *= smooth(0.10, 0.61, f.snow);
          fill(c, headSnow, linear(c, 0, -2.8, 0, 1, [
            [0, rgb(tint([254, 252, 231], [208, 219, 224], f.dark))],
            [0.64, rgb(tint([218, 238, 227], [141, 177, 196], f.dark))],
            [1, "#719aab"]
          ]));
          c.restore();
        }

        if (f.wet > 0.06 && id % 3 === 1) {
          const q = fract((f.time % 12) * 0.50 + grain(id + 603));
          const travel = smooth(0.05, 0.89, q);
          bead(c, f, 0.92 - 1.38 * Math.sin(Math.PI * travel), -23.4 + 24 * travel,
            0.41 + 0.22 * travel, -angle,
            f.wet * smooth(0, 0.14, q) * (1 - smooth(0.83, 1, q)));
        }
      }
      c.restore();
    }

    function drawFalling(c, f, colors, piece) {
      const { u, id } = piece;
      const direction = grain(id + 91) < 0.46 ? -1 : 1;
      const landingX = clamp(piece.base + direction * (11 + 18 * grain(id + 94)) + 11 * f.wind, 17, 239);
      const sink = Math.pow(u, piece.seed ? 1.73 : 1.31);
      const lift = Math.sin(Math.PI * u);
      const x = mix(piece.x, landingX, u) +
        Math.sin(TAU * (0.3 + u * 1.65) + id * 0.13) * lift * (piece.seed ? 2.3 : 4.3);
      const y = mix(piece.y, 220.1, sink) - lift * (piece.seed ? 1.8 : 4.6);
      const scale = piece.size * (1 - u * 0.18) * (piece.seed ? 0.97 : 0.72);
      const turn = piece.angle + direction * (u * 6.8 + 0.55 * Math.sin(u * TAU * 1.7));
      c.save();
      c.globalAlpha *= piece.alpha * smooth(0, 0.09, u) * (1 - smooth(0.81, 0.99, u));
      c.translate(x, y);
      c.rotate(turn);
      c.scale(scale * (0.65 + 0.35 * Math.abs(Math.cos(turn))), scale);
      c.translate(0, 3.4);
      if (piece.seed) drawKernel(c, f, colors, 1, 1);
      else drawHusk(c, f, colors, direction, 0.04, 1);
      c.restore();
    }

    return function draw(c, env = {}, r = {}, a = {}) {
      const frame = readFrame(env, r, a);
      const colors = grainColors(frame);
      const falling = [];

      c.save();
      try {
        c.lineJoin = "round";
        c.lineCap = "round";

        for (let i = 0; i < tufts.length; i++) drawCrown(c, frame, tufts[i], i);

        for (let i = 0; i < tufts.length; i++) {
          const tuft = tufts[i];
          for (let j = 0; j < tuft.back.length; j++) {
            drawBlade(c, frame, tuft, tuft.back[j], i * 37 + j, false);
          }
        }

        if (frame.culm > 0.13) {
          for (let i = 0; i < tufts.length; i++) {
            const tuft = tufts[i];
            for (let j = 0; j < tuft.stalks.length; j++) {
              drawStalk(c, frame, colors, tuft, tuft.stalks[j], i * 4 + j, falling);
            }
          }
        }

        for (let i = 0; i < tufts.length; i++) {
          const tuft = tufts[i];
          for (let j = 0; j < tuft.front.length; j++) {
            drawBlade(c, frame, tuft, tuft.front[j], i * 37 + 11 + j, true);
          }
        }

        for (const piece of falling) drawFalling(c, frame, colors, piece);
      } finally {
        c.restore();
      }
    };
  })()
});
