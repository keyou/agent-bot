Kaka.define({
  type: "plant",
  name: "松树",
  use: "plant",
  draw: (() => {
    const tau = Math.PI * 2;
    const path = d => new Path2D(d);
    const finite = (x, fallback) => Number.isFinite(x) ? x : fallback;
    const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
    const mix = (x, y, u) => x + (y - x) * u;
    const fraction = x => x - Math.floor(x);
    const smooth = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const bell = x => Math.exp(-x * x);
    const hash = i => fraction(Math.sin(i * 127.1 + 19.17) * 43758.5453123);

    function blend(a, b, u) {
      const red = Math.round(mix((a >> 16) & 255, (b >> 16) & 255, u));
      const green = Math.round(mix((a >> 8) & 255, (b >> 8) & 255, u));
      const blue = Math.round(mix(a & 255, b & 255, u));
      return `rgb(${red},${green},${blue})`;
    }

    function ribbon(commands, project) {
      const p = new Path2D();
      for (let i = 0; i < commands.length; i++) {
        const row = commands[i];
        const points = [];
        for (let j = 0; j < row.length; j += 2) {
          points.push(...project(row[j], row[j + 1]));
        }
        if (i === 0) p.moveTo(...points);
        else if (row.length === 6) p.bezierCurveTo(...points);
        else if (row.length === 4) p.quadraticCurveTo(...points);
        else if (row.length === 2) p.lineTo(...points);
        else p.closePath();
      }
      return p;
    }

    const pads = [
      path(`M 9 4 C 16 0 18 -8 27 -12 Q 24 -8 29 -9
        C 33 -15 39 -14 45 -19 Q 43 -14 47 -13
        C 53 -18 60 -16 68 -21 Q 64 -15 69 -15
        C 77 -17 84 -14 92 -19 Q 89 -14 93 -13
        Q 98 -14 104 -18 C 102 -10 97 -6 89 -4
        Q 94 -4 97 -2 Q 88 3 78 2 Q 79 5 84 6 Q 75 10 62 7
        Q 63 11 68 12 Q 55 15 44 10 Q 44 13 48 15
        Q 35 17 25 10 L 25 13 Q 15 11 9 4 Z`),
      path(`M 10 5 Q 16 -4 24 -8 Q 22 -3 26 -4
        C 32 -8 34 -15 43 -17 Q 39 -12 44 -12
        C 51 -14 53 -20 63 -22 Q 58 -16 63 -15
        Q 69 -15 78 -22 Q 75 -16 79 -15
        C 88 -18 96 -17 103 -23 Q 103 -15 94 -10
        Q 92 -7 98 -8 Q 91 -1 81 0 Q 84 2 89 2
        Q 81 8 69 5 Q 71 8 74 9 Q 61 12 54 9
        Q 56 12 60 13 Q 45 17 36 11 Q 35 14 39 16
        C 26 15 20 10 10 5 Z`),
      path(`M 8 5 Q 16 -3 26 -9 L 25 -6
        Q 33 -8 39 -16 Q 39 -12 43 -13
        C 51 -20 53 -15 61 -21 Q 60 -16 64 -16
        Q 73 -16 83 -21 Q 81 -17 86 -17
        C 92 -20 98 -16 104 -19 Q 101 -11 93 -8
        Q 96 -7 100 -8 Q 94 0 82 -1 Q 82 3 88 3
        Q 80 7 68 5 Q 69 8 75 9 Q 66 14 53 10
        Q 54 13 58 15 Q 46 17 34 11 L 35 15
        C 23 15 18 8 8 5 Z`)
    ];

    const ridge = path(`M 14 5 C 27 0 30 -8 44 -10
      Q 39 -6 40 -4 C 50 -9 56 -7 69 -14 Q 65 -8 61 -6
      C 73 -11 83 -8 101 -17 C 90 -5 80 -5 71 0
      Q 78 0 84 -1 Q 73 4 57 3 Q 58 6 64 7
      C 53 9 47 4 38 6 Q 30 9 14 5 Z`);
    const underside = path(`M 11 5 C 25 7 37 3 50 5
      C 65 9 81 0 101 -6 L 105 24 L 10 24 Z`);
    const reflectedEdge = path(`M 25 11 Q 31 14 37 13 M 46 12 Q 52 14 59 12
      M 70 7 Q 75 9 81 6 M 86 1 Q 92 1 96 -2`);
    const branchWood = path(`M -7 3 C 8 6 14 8 25 5
      C 44 1 62 -3 85 -10 C 66 -2 49 3 29 8
      C 15 12 5 12 -7 10 Z`);
    const branchGrain = path(`M -3 5 Q 13 9 25 6 Q 47 0 64 -3
      M 10 9 Q 18 10 26 8`);

    const snowBanks = [
      path(`M 24 -10 C 26 -16 32 -18 36 -17
        C 39 -21 46 -22 50 -18 Q 53 -17 58 -20
        C 64 -24 69 -23 72 -19 C 76 -19 84 -21 87 -17
        Q 92 -16 97 -17 C 95 -12 91 -11 88 -10
        C 84 -10 82 -5 77 -7 Q 74 -10 67 -6
        C 64 -4 61 -5 59 -8 C 55 -11 51 -7 46 -7
        C 41 -7 39 -11 35 -9 Q 28 -6 24 -10 Z`),
      path(`M 31 -11 Q 33 -18 42 -18 C 48 -23 56 -24 61 -21
        Q 64 -18 70 -21 C 78 -26 84 -23 88 -20
        Q 96 -19 101 -22 Q 96 -15 90 -14
        C 85 -12 86 -8 80 -8 Q 75 -12 68 -8
        C 63 -5 60 -7 57 -10 Q 53 -12 47 -9
        Q 39 -7 31 -11 Z`),
      path(`M 19 -7 Q 25 -14 34 -14 Q 39 -20 47 -17
        Q 53 -23 62 -20 Q 67 -16 72 -19
        Q 81 -23 85 -20 Q 93 -21 98 -18
        C 95 -13 91 -11 86 -11 Q 80 -6 76 -8
        Q 71 -11 65 -7 Q 59 -5 55 -8 Q 52 -11 47 -9
        Q 39 -6 35 -9 Q 30 -8 27 -6 Q 22 -5 19 -7 Z`)
    ];
    const snowCreases = path(`M 37 -15 Q 43 -19 49 -17
      M 57 -16 Q 63 -21 69 -18 M 76 -16 Q 82 -19 87 -17`);

    function needleEtching(seed) {
      const dark = new Path2D();
      const light = new Path2D();
      const silk = new Path2D();
      const sockets = new Path2D();
      const grain = new Path2D();
      const sites = [19, 29, 39, 49, 62, 73, 84];
      sites.forEach((x, i) => {
        const key = seed * 73 + i * 31;
        const startY = 5.5 - i * 1.55 + hash(key) * 1.9;
        const count = i === 0 || i === sites.length - 1 ? 5 : 8;
        for (let j = 0; j < count; j++) {
          const u = j / (count - 1);
          const s = key + j * 3;
          const sx = x + u * 3.5;
          const sy = startY - u * 2;
          const ex = x + 6 + u * 16 + 3 * hash(s);
          const ey = sy - 10 - Math.sin(u * Math.PI * .89) * 8 + 3 * hash(s + 1);
          const midX = mix(sx, ex, .52);
          dark.moveTo(sx - .7, sy + .75);
          dark.quadraticCurveTo(midX, mix(sy, ey, .61) + 3, ex, ey + 1.1);
          const highlight = (i + j) % 4 === 1 ? silk : light;
          highlight.moveTo(sx, sy);
          highlight.quadraticCurveTo(midX + 1, mix(sy, ey, .64) + 1.5, ex, ey);
        }
        for (let j = 0; j < 5; j++) {
          const ex = x + 9 + j * 3.15;
          const ey = startY + 2 + j * .97 + hash(key + j) * 2;
          dark.moveTo(x - 2, startY + 1.25);
          dark.quadraticCurveTo(x + 4, startY + .5, ex, ey);
          light.moveTo(x + 1, startY + 1.7);
          light.quadraticCurveTo(x + 9, startY + .9, ex - 1, ey - .1);
        }
        sockets.moveTo(x - 1.3, startY + .7);
        sockets.quadraticCurveTo(x + 1.5, startY + 1.6, x + 3.2, startY - .6);
      });
      for (let i = 0; i < 34; i++) {
        const x = 21 + 74 * hash(seed * 191 + i * 7);
        const y = -16 + 25 * hash(seed * 199 + i * 7 + 1);
        const length = .35 + hash(seed * 203 + i) * 1.25;
        grain.moveTo(x, y);
        grain.lineTo(x + length, y - length * .44);
      }
      return { dark, light, silk, sockets, grain };
    }

    // 各枝的长度、厚度和仰角随轮生枝的位置变化。
    const back = [
      ["farRight", 158, 1, 84, 23, -.19, 1],
      ["farLeft", 145, -1, 77, 21, -.29, 2],
      ["farMiddle", 116, 1, 67, 22, -.19, 0],
      ["farHigh", 96, -1, 53, 17, -.33, 1],
      ["farCrown", 76, 1, 43, 16, -.33, 2]
    ];
    const front = [
      ["westLow", 171, -1, 97, 27, -.12, 2],
      ["eastLow", 155, 1, 87, 29, .10, 0],
      ["westMid", 139, -1, 90, 27, -.10, 0],
      ["eastMid", 122, 1, 72, 24, -.045, 1],
      ["westHigh", 109, -1, 68, 23, -.19, 1],
      ["eastHigh", 91, 1, 60, 21, -.15, 2],
      ["westCrown", 77, -1, 46, 18, -.28, 0],
      ["eastCrown", 64, 1, 36, 15, -.29, 0],
      ["leader", 63, 1, 44, 16, -1.43, 2]
    ];
    const etchings = [...back, ...front].map((row, i) => needleEtching(i + 5));
    const tuftBody = path(`M -6 3 C 0 -4 6 -5 11 -13 Q 11 -8 10 -6
      Q 17 -11 20 -15 Q 20 -9 16 -5 Q 23 -8 26 -12
      C 23 -3 17 2 7 4 Q 8 6 12 6 Q 1 8 -6 3 Z`);
    const tuftLines = path(`M -3 3 Q 6 1 11 -11 M 0 4 Q 12 0 19 -12
      M 3 5 Q 16 3 24 -9 M 3 5 Q 11 5 16 1`);
    const roots = path(`M 107 197 C 104 207 99 208 93 211
      C 88 214 85 217 77 219 Q 72 221 76 222.5
      C 86 224 91 222 98 218 Q 105 217 113 216
      Q 110 219 105 222 Q 104 224 110 223.8
      C 119 223.8 126 222 132 218.5 C 137 217 140 221 146 222
      Q 154 224 160 222 Q 160 221 155 219 Q 151 218 148 215.5
      Q 154 216 162 219 Q 168 221 174 219
      C 166 216 160 211 152 209 C 144 207 140 202 137 195 Z`);
    const rootGrain = path(`M 80 220 Q 93 217 99 213 Q 105 211 109 205
      M 112 221 Q 125 219 130 214 M 146 220 Q 140 218 136 213
      M 165 217 Q 157 213 149 212 Q 143 211 140 208`);
    const stumpBody = path(`M -29 -51 C -24 -40 -25 -25 -29 -18
      C -33 -12 -41 -9 -48 -5 Q -53 -2 -50 -.6 Q -41 0 -30 -6
      Q -25 -9 -20 -9 C -24 -4 -29 -4 -30 -1
      C -23 0 -16 -1 -9 -5 Q -3 -7 2 -6
      Q 10 0 21 -.4 Q 23 -2 17 -5 Q 13 -7 14 -10
      C 22 -9 25 -3 35 -2 Q 41 -1 39 -4
      Q 37 -5 31 -11 C 24 -16 24 -25 24 -34 L 26 -51 Z`);
    const stumpFlutes = path(`M -24 -47 C -18 -32 -24 -18 -34 -10
      Q -23 -13 -20 -18 Q -15 -25 -15 -46 Z
      M -10 -48 Q -5 -25 -14 -13 Q -7 -16 -5 -23 Q 0 -35 -3 -49 Z
      M 9 -47 Q 13 -33 11 -26 C 10 -17 13 -13 20 -11
      Q 14 -20 18 -31 L 17 -47 Z`);
    const cutFace = path(`M -29 -51 C -27 -58 -14 -62 -4 -61
      Q 2 -60 8 -61 Q 22 -60 27 -53
      Q 29 -49 22 -46 C 15 -41 5 -42 -1 -43 Q -8 -43 -13 -42
      Q -23 -42 -26 -47 Q -29 -48 -29 -51 Z`);

    const resinRim = path(`M 2 -14 C 7 -9 4 -6 8 0
      C 11 6 6 12 0 13 C -5 13 -8 10 -8 5
      C -9 0 -4 -4 -4 -8 Q -4 -11 2 -14 Z`);
    const resinDrop = path(`M 1 -11 C 5 -8 3 -5 6 0
      C 9 5 5.4 10 0 10.8 C -4.6 11 -6.4 8 -6 4
      C -6 0 -2.9 -3.6 -2.4 -7.5 Q -2 -9 1 -11 Z`);
    const seedWing = path(`M -.6 2 C -3 -2 -5 -5 -4 -9
      Q -3 -12 2 -13 C 5 -12 6 -8 4 -5 Q 3 -2 -.6 2 Z`);
    const seedVeins = path(`M -.6 1 Q .8 -5 2 -12
      M .4 -3 Q -1 -5 -3 -6 M 1 -5 Q 2 -7 4 -8 M 1.6 -8 L -.2 -11`);
    const seedKernel = path(`M -1.6 -1.2 Q 0 -2.4 1.8 -.8
      C 2.5 1 1.8 3.1 .1 3.8 Q -2 3.3 -2.4 1.4 Q -2.5 0 -1.6 -1.2 Z`);

    const coneBody = path(`M -2 3 Q -7 5 -8 8 L -8.8 9
      Q -11 14 -10 18 Q -11 21 -8.7 24 Q -9 26 -6 27.2
      Q -6 29.5 -3.2 29.7 Q -1.5 32 1.2 30.7
      Q 4 31.2 5 28.3 Q 8 28 8.3 25
      Q 11 23.5 10 20 Q 12 17.5 10 14 Q 10 10.7 8 9.5
      Q 7.5 5.5 3 4 Q 1 2 -2 3 Z`);
    const coneStem = path(`M -2 -3 Q -2 1 -1.3 5.7 L 2.7 6
      Q .4 2 1.3 -3 Z`);
    const scaleShell = path(`M -4.8 -2.3 Q -3 -4.7 0 -4
      Q 3.5 -4.7 4.9 -1.9 C 6.4 -.2 4.6 2 3 2.5
      Q 1 3.4 0 4.8 Q -1.1 3.4 -3.2 2.5 Q -6 1 -4.8 -2.3 Z`);
    const scaleFacet = path(`M -4.4 -1.6 Q -2 -3.5 0 -2.6 Q 2.7 -3.6 4.2 -1.5
      Q 2.1 -1.3 .35 2.3 Q -1.8 .35 -4.4 -1.6 Z`);
    const scaleRidge = path(`M -4.3 -.6 Q -3.8 .9 -2 1.6 Q -.7 2.3 0 3.6
      M .6 .2 L 1.6 -.8`);
    const scaleRows = [
      [[-3.3, 6.5, .68], [2.8, 6.6, .68]],
      [[-5.7, 10.5, .76], [-.2, 10, .91], [5.7, 10.6, .72]],
      [[-7.1, 15.3, .79], [-.9, 14.6, 1], [6.2, 15.4, .87]],
      [[-6.3, 20.1, .83], [.4, 19.1, 1], [6.4, 20.6, .73]],
      [[-4.8, 24.7, .69], [1.5, 24, .88], [5.5, 25.4, .49]],
      [[-2.1, 28.1, .59], [2.3, 28, .55]]
    ];
    const ovule = path(`M 0 1 C -6 -1 -9 -7 -7 -11
      Q -5 -15 -1 -14 C 4 -14 7 -11 7 -8
      C 7 -3 4 -1 0 1 Z`);
    const ovuleFold = path(`M 0 -.3 Q -4 -4 -5.3 -8
      Q -6.7 -12 -3.1 -12.7 M .5 -.3 Q 1 -6 4.1 -9.4`);
    const pollenBody = path(`M -.5 2 C -3.1 .2 -4 -3 -3.7 -7
      Q -3.3 -13 .4 -15 Q 3.3 -14 4.1 -9
      C 4.9 -4 3 1 -.5 2 Z`);

    const coneSites = [
      ["westLow", 69, 8, .91],
      ["eastLow", 77, 7, 1.01],
      ["westMid", 76, 6, .78],
      ["eastMid", 66, 5, .77],
      ["eastHigh", 70, 3, .55]
    ];

    return function draw(c, env = {}, r = {}, a) {
      const t = finite(r.time, 0);
      const beat = tau * fraction(t / 11.2);
      const phase = clamp(finite(r.phase, 0));
      const stage = r.stage || "fruit";
      const isRoot = stage === "root";
      const isSprout = stage === "sprout";
      const isFlower = stage === "flower";
      const isWilt = stage === "wilt";
      const isFall = stage === "fall";
      const isFruit = !isRoot && !isSprout && !isFlower && !isWilt && !isFall;
      const ease = smooth(0, 1, phase);
      const action = r.action || "idle";
      const state = a && a.state ? (a.state.pine || (a.state.pine = {})) : null;
      const dt = clamp(finite(a && a.dt, 1 / 60), 0, .12);

      function follow(key, to, speed) {
        if (!state) return to;
        const from = finite(state[key], to);
        state[key] = mix(from, to, 1 - Math.exp(-speed * dt));
        return state[key];
      }

      if (state && (state.action !== action || t < finite(state.actionTime, t))) {
        state.action = action;
        state.actionTime = t;
      }

      const clock = (state ? Math.max(0, t - finite(state.actionTime, t)) : t) + .19;
      const bloomCycle = fraction(clock / 3.8);
      const dropCycle = fraction(clock / 3.25);
      const openingAction = follow("opening", action === "bloom"
        ? smooth(0, .27, bloomCycle) * (1 - smooth(.60, .97, bloomCycle)) : 0, 6);
      const shake = follow("shake", action === "drop"
        ? Math.sin(tau * dropCycle * 2) * (1 - smooth(.04, .48, dropCycle)) : 0, 11);
      const wet = follow("wet", env.rain || env.sky === "rain" ? 1 : 0, 3);
      const snow = follow("snow", env.snow || env.sky === "snow" ? 1 : 0, 1.8);
      const night = follow("night", env.night ? 1 : 0, 2.9);
      const sunlight = follow("sunlight", env.sun || !env.sky || env.sky === "sun" ? 1 : 0, 3);
      const wind = follow("wind", clamp(finite(env.wind, .15)), 3.5);
      const distance = finite(env.kakaDistance,
        Math.hypot(finite(env.kakaDx, 160), finite(env.kakaDy, 0)));
      const near = follow("near", env.kakaPresent
        ? 1 - smooth(24, 88, distance) : env.hover ? .85 : 0, 4.2);
      const greeting = follow("greeting", near * clamp(finite(env.kakaDx, 0) / 75, -1, 1), 3.6);
      const wear = clamp(finite(r.wear, 0));
      const ageHeight = isRoot ? mix(.225, .46, ease) : isSprout ? mix(.46, 1, ease) : 1;
      const ageWidth = isRoot ? mix(.31, .51, ease) : isSprout ? mix(.51, 1, ease) : 1;
      const established = isRoot ? mix(.09, .29, ease) : isSprout ? mix(.29, 1, ease) : 1;
      const young = 1 - established;
      const old = isWilt ? mix(.12, .91, ease) : isFall ? mix(.91, .67, ease)
        : isFruit ? .12 * smooth(.64, 1, phase) : 0;
      const ripe = isFlower ? 0 : isFruit ? smooth(0, .91, phase) : 1;
      const coneOpen = isFlower ? .66 : isWilt ? mix(.24, 1, ease) : isFall ? 1
        : mix(.66, .24, smooth(0, .86, phase));
      const gust = .56 * Math.sin(beat * 2 - .5) +
        .28 * Math.sin(beat * 3 + .6) + .16 * Math.sin(beat * 7 + 1.4);
      const trunkSway = gust * (1.2 + 7.2 * wind) + 3.2 * snow + greeting * 2.1;
      const wood = (day, dusk) => blend(day, dusk, night);
      const nodes = Object.create(null);

      const fill = (p, paint) => {
        c.fillStyle = paint;
        c.fill(p);
      };
      const line = (p, paint, width) => {
        c.strokeStyle = paint;
        c.lineWidth = width;
        c.stroke(p);
      };
      const linear = (x0, y0, x1, y1, stops) => {
        const g = c.createLinearGradient(x0, y0, x1, y1);
        for (const [s, color] of stops) g.addColorStop(s, color);
        return g;
      };
      const radial = (x, y, radius, stops) => {
        const g = c.createRadialGradient(x, y, 0, x, y, radius);
        for (const [s, color] of stops) g.addColorStop(s, color);
        return g;
      };
      const ellipse = (x, y, rx, ry, angle, paint) => {
        const p = new Path2D();
        p.ellipse(x, y, rx, ry, angle, 0, tau);
        fill(p, paint);
      };

      function spine(y) {
        const lift = clamp((224 - y) / 204);
        return 122 + 13.6 * bell((y - 155) / 32) - 5.6 * bell((y - 97) / 25)
          + 7 * bell((y - 34) / 39) + trunkSway * lift * lift;
      }

      function wing(x, y, angle, size) {
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(size, size);
        fill(seedWing, linear(-3, -12, 4, 1, [
          [0, "rgba(255,241,182,.89)"], [.35, "rgba(224,174,108,.72)"],
          [.72, "rgba(175,103,64,.82)"], [1, "#874937"]
        ]));
        line(seedVeins, "rgba(109,64,50,.62)", .39);
        fill(seedKernel, wood(0x6b382b, 0x54292b));
        ellipse(-.6, .2, .57, 1.25, -.21, wood(0xe2a673, 0xe89c58));
        c.restore();
      }

      // 一枚有翅的种子留在旧伤口中，凝脂随着来客改变亮度。
      function resin(x, y, scale) {
        c.save();
        c.translate(x, y);
        c.scale(scale, scale);
        fill(resinRim, linear(-7, 1, 8, 5, [
          [0, wood(0x4c2927, 0x30232b)], [.6, wood(0x783e30, 0x70412f)],
          [1, wood(0xc58350, 0xa7633b)]
        ]));
        line(resinRim, "rgba(54,26,30,.58)", .65);
        fill(resinDrop, linear(-5, -10, 6, 11, [
          [0, wood(0xebaa65, 0xde8043)], [.24, wood(0xf5c977, 0xffdc8a)],
          [.58, wood(0xd07936, 0xda692e)], [1, wood(0x7e3f31, 0x713427)]
        ]));
        c.save();
        c.clip(resinDrop);
        const glow = clamp(.19 + .35 * night + .44 * near);
        c.fillStyle = radial(-1.5, 1 + near * Math.sin(beat * 2), 10, [
          [0, `rgba(255,240,168,${glow})`],
          [.53, `rgba(249,157,63,${glow * .7})`], [1, "rgba(246,113,42,0)"]
        ]);
        c.fillRect(-9, -12, 18, 25);
        c.globalAlpha *= .3 + .63 * near;
        wing(1, 5, -.41, .77);
        c.restore();
        line(path("M -.6 -8 Q -1 -5 -3.3 -1.4 M -4 1 Q -5.3 3.8 -4.8 5.7"),
          "rgba(255,243,194,.83)", .8);
        line(path("M 2.9 8.7 Q 5.4 7.8 5.9 4.8"), "rgba(255,181,100,.67)", .66);
        ellipse(2.65, -1.15, .47, .57, -.2, "rgba(255,230,161,.68)");
        c.restore();
      }

      function stump(amount) {
        const swell = isRoot ? ease : 1;
        c.save();
        c.translate(102, 224);
        c.scale(mix(.67, 1, amount), mix(.30, 1, amount));
        c.globalAlpha *= smooth(0, .25, amount);
        fill(stumpBody, linear(-39, -21, 30, -13, [
          [0, wood(0x9e623c, 0x684838)], [.28, wood(0xc88854, 0x946443)],
          [.53, wood(0x885035, 0x603c32)], [.79, wood(0x59352c, 0x382c32)],
          [1, wood(0x975f46, 0x573d39)]
        ]));
        c.save();
        c.clip(stumpBody);
        fill(stumpFlutes, linear(-23, -40, 19, -10, [
          [0, "rgba(255,195,125,.45)"], [.48, "rgba(247,156,94,.29)"],
          [1, "rgba(210,118,80,0)"]
        ]));
        for (let i = 0; i < 22; i++) {
          const x = -29 + i * 2.62;
          const y = -48 + hash(i + 221) * 14;
          const end = -2 - hash(i + 351) * 15;
          const outward = x * .31;
          const p = new Path2D();
          p.moveTo(x, y);
          p.bezierCurveTo(x + 3, y + 13, x - 5 + outward, end - 6, x + outward, end);
          line(p, i % 3 === 0 ? "rgba(242,176,112,.41)" : "rgba(51,26,26,.36)", .45 + hash(i) * .9);
        }
        c.restore();

        fill(cutFace, linear(-18, -64, 15, -41, [
          [0, wood(0xf4d5a0, 0xc19a68)], [.5, wood(0xd39a65, 0x916849)],
          [1, wood(0xa46644, 0x67453b)]
        ]));
        line(cutFace, wood(0x78432f, 0x4e3030), 1);
        c.save();
        c.clip(cutFace);
        for (let i = 0; i < 8; i++) {
          const k = .22 + i * .126;
          const p = new Path2D();
          const x = -3 + hash(i + 40) * 1.65;
          const y = -51.7 + hash(i + 60) * 1.1;
          p.moveTo(x - 25 * k, y);
          p.bezierCurveTo(x - 29 * k, y - 8 * k, x + 5 * k, y - 12 * k, x + 20 * k, y - 6 * k);
          p.bezierCurveTo(x + 39 * k, y + 1 * k, x + 11 * k, y + 11 * k, x - 5 * k, y + 6.4 * k);
          p.quadraticCurveTo(x - 18 * k, y + 8 * k, x - 25 * k, y);
          line(p, i % 2 ? "rgba(119,67,47,.51)" : "rgba(255,215,160,.65)", .55);
        }
        line(path("M -28 -49 L -20 -50 L -16 -48 L -8 -49 M 25 -50 L 17 -50.6 L 12 -54"),
          "rgba(115,61,42,.71)", .72);
        c.restore();

        const tips = [
          [-28, -11, -57, -2.7],
          [-25, -8, -43, -1.3],
          [21, -10, 55, -3.3],
          [13, -9, 32, -1.2]
        ];
        tips.forEach(([x, y, endX, endY], i) => {
          const extent = mix(.28, 1, smooth(i * .095, .71 + i * .07, swell));
          const ex = mix(x, endX, extent);
          const ey = mix(y, endY, extent);
          const root = new Path2D();
          root.moveTo(x, y);
          root.bezierCurveTo(mix(x, ex, .34), y + 2, ex + (x - ex) * .24, ey - 2.9, ex, ey);
          line(root, linear(x, y, ex, ey, [
            [0, wood(0x985e42, 0x71483a)], [.65, wood(0xc08454, 0x976641)],
            [1, wood(0xf1bc83, 0xd2a972)]
          ]), 2.1 - .22 * i);
          c.save();
          c.globalAlpha *= smooth(.16, .63, swell);
          const hair = new Path2D();
          hair.moveTo(mix(x, ex, .62), mix(y, ey, .7));
          hair.quadraticCurveTo(ex - Math.sign(endX) * 3, ey - 2, ex + Math.sign(endX) * 2.4, ey - 2.3);
          line(hair, wood(0xdaab78, 0xbc9467), .59);
          c.restore();
        });
        resin(9.5, -27.5, .72);
        if (snow > .03) {
          c.save();
          c.globalAlpha *= snow;
          fill(path(`M -29 -52 Q -27 -58 -17 -59 Q -13 -62 -7 -60
            Q -4 -57 -11 -55 Q -19 -54 -21 -50 Q -25 -48 -29 -52 Z`),
            wood(0xe0eee3, 0x91b3b7));
          c.restore();
        }
        c.restore();
      }

      function trunk() {
        fill(roots, linear(83, 205, 170, 223, [
          [0, wood(0xa96d48, 0x694a3a)], [.31, wood(0xd09360, 0x8d5a3e)],
          [.53, wood(0x895339, 0x513332)], [.79, wood(0x623d35, 0x392b32)],
          [1, wood(0x9b6a50, 0x6a4a40)]
        ]));
        line(rootGrain, wood(0xd49c70, 0x885c46), .66);
        const map = (x, y) => [x + spine(y), y];
        const bark = ribbon([
          [-2.8, 48], [-4.8, 69, -3.6, 91, -6.3, 112],
          [-9, 137, -9.5, 163, -12.8, 189], [-14, 203, -16.1, 214, -21.3, 218.4],
          [-19, 220.6, -9.8, 216.4, -6.3, 217.3], [-3.1, 219.9, .6, 218.8, 4.5, 217],
          [9.8, 214.5, 15, 217.4, 20, 215.9], [17.3, 212, 13.6, 204, 12, 191],
          [10.9, 169, 10.7, 143, 8.4, 119], [5.7, 88, 4.8, 65, 2, 48],
          [.3, 46.5, -1.1, 47, -2.8, 48], []
        ], map);
        fill(bark, linear(107, 172, 148, 176, [
          [0, wood(0xad704b, 0x855b43)], [.18, wood(0xdd9f6c, 0x9b6447)],
          [.38, wood(0xb67a50, 0x774b39)], [.63, wood(0x824a36, 0x4f3534)],
          [.83, wood(0x55312d, 0x34282e)], [1, wood(0x94634a, 0x655047)]
        ]));
        c.save();
        c.clip(bark);
        const flutes = ribbon([
          [-4.5, 75], [-.8, 105, -8.7, 141, -6.7, 157],
          [-4.6, 174, -7.8, 199, -13.9, 217],
          [-9.5, 216, -4.9, 202, -3.4, 190],
          [-1.6, 174, -2.8, 164, -3.2, 155],
          [-5, 141, 1, 96, -.8, 75], []
        ], map);
        fill(flutes, linear(111, 98, 133, 214, [
          [0, "rgba(255,201,138,.18)"], [.49, "rgba(255,193,120,.36)"],
          [.83, "rgba(249,164,98,.50)"], [1, "rgba(255,194,143,.07)"]
        ]));
        fill(ribbon([
          [1, 67], [5, 104, .9, 128, 4.9, 154], [8, 171, 4, 200, 9, 218],
          [15, 220, 17, 218, 13, 198], [11, 185, 12, 167, 8, 154],
          [5, 141, 9, 103, 2.7, 66], []
        ], map), "rgba(60,27,31,.25)");

        const texture = [new Path2D(), new Path2D(), new Path2D()];
        for (let i = 0; i < 79; i++) {
          const y = 79 + hash(i * 11 + 101) * 136;
          const end = Math.min(218.4, y + 2.8 + hash(i * 11 + 104) * 14);
          const spread = 3 + 12 * Math.pow(clamp((y - 51) / 160), 1.15);
          const x = (hash(i * 11 + 105) * 2 - 1) * spread;
          const bow = (hash(i * 11 + 108) - .5) * 2.2;
          const p = texture[i % 3];
          p.moveTo(...map(x, y));
          p.bezierCurveTo(...map(x + bow, mix(y, end, .32)),
            ...map(x + bow - .4, mix(y, end, .76)), ...map(x - .55, end));
        }
        line(texture[0], "rgba(47,25,29,.45)", .9);
        line(texture[1], "rgba(255,206,151,.42)", .53);
        line(texture[2], "rgba(114,57,48,.54)", 1.18);
        const reflection = .10 + .19 * near + .17 * night;
        c.fillStyle = radial(spine(195) - 7, 195, 20, [
          [0, `rgba(255,176,83,${reflection})`], [.55, `rgba(248,134,58,${reflection * .5})`],
          [1, "rgba(245,124,46,0)"]
        ]);
        c.fillRect(97, 174, 54, 44);
        c.restore();

        line(ribbon([[-9, 162], [-9.5, 177, -11.4, 186, -12.7, 192],
          [-13.3, 197, -13.5, 201, -15.2, 204]], map),
          wood(0xe2a676, 0x9e6f53), .72);
        const knot = ribbon([[3, 175], [-1.8, 172, -.7, 167, 3, 165],
          [6.6, 166, 7.7, 170, 3, 175], []], map);
        fill(knot, wood(0x784334, 0x493031));
        line(ribbon([[2.3, 176], [8.9, 174, 8, 168, 5.3, 166]], map),
          wood(0xc3895b, 0x885c48), .67);
        if (established > .66) {
          c.save();
          c.globalAlpha *= smooth(.66, .97, established);
          resin(spine(196) - 5.4, 196, 1);
          c.restore();
        }
      }

      function droplet(x, y, size, opacity) {
        c.save();
        c.translate(x, y);
        c.scale(size, size);
        c.globalAlpha *= opacity;
        const bead = path("M -.3 -3 C .5 -1.8 2 .2 1.6 1.5 C 1.2 3.1 -1.9 2.8 -2 1.2 Q -2.2 -.1 -.3 -3 Z");
        fill(bead, linear(-2, -2, 1.5, 2.1, [
          [0, "rgba(228,255,240,.31)"], [.41, "rgba(104,178,173,.67)"],
          [.78, "rgba(30,88,107,.87)"], [1, "rgba(201,240,225,.8)"]
        ]));
        line(bead, "rgba(18,69,87,.44)", .42);
        ellipse(-.8, -.18, .43, .82, .54, "rgba(237,255,248,.92)");
        c.restore();
      }

      function bough(row, index, behind) {
        const [name, y, direction, length, breadth, pitch, kind] = row;
        const leader = name === "leader";
        const threshold = clamp((y - 58) / 151);
        const unfurl = leader ? mix(.79, 1, established) : smooth(threshold, threshold + .232, established);
        if (unfurl < .008) return;
        const lag = index * .38 + y * .024;
        const flex = Math.sin(beat * 3 - lag) * .67 + Math.sin(beat * 7 - lag * 1.6) * .23
          + Math.sin(beat * 11 - lag) * .10;
        const flutter = Math.sin(beat * 9 - lag * 1.8);
        const dryness = clamp(old * (leader ? .35 : .57 + y / 390) + .23 * wear);
        const lifting = openingAction * (.074 + .046 * Math.sin(beat * 2 - lag));
        const load = (snow * .137 + wet * .026 + dryness * .16) * (leader ? .52 : 1);
        const angle = pitch - (leader ? .04 : .42) * (1 - unfurl)
          + flex * (.023 + .108 * wind) + direction * gust * .061 * wind
          + load - lifting + shake * .078 * Math.sin(lag * 2) - direction * greeting * .036;
        const sx = length / 100 * mix(.28, 1, unfurl) * (1 - dryness * .065);
        const sy = breadth / 28 * mix(.50, 1, unfurl) * (1 - dryness * .18 + openingAction * .05);
        const shear = flex * (.018 + .032 * wind) + snow * .045 + dryness * .057;
        const cosine = Math.cos(angle);
        const sine = Math.sin(angle);
        const bx = spine(y);
        nodes[name] = {
          direction,
          flex,
          at(x, a) {
            const px = x * sx;
            const py = (a + x * shear) * sy;
            return [bx + direction * (cosine * px - sine * py), y + sine * px + cosine * py];
          }
        };

        c.save();
        c.translate(bx, y);
        c.scale(direction, 1);
        c.rotate(angle);
        c.scale(sx, sy);
        c.transform(1, shear, 0, 1, 0, 0);
        c.globalAlpha *= smooth(.006, .21, unfurl);

        const tip = pads[kind];
        const needles = etchings[index];
        const top = dryness > .43 ? 0xbcc28a : young > .31 ? 0xc1d78a : 0xa4cb9b;
        const mid = dryness > .43 ? 0x8e985f : young > .31 ? 0x75aa6a : 0x549a7a;
        const tod = night * .79 + wet * .13;
        const frontLight = (behind ? .76 : 1) * (.69 + .31 * sunlight) * (1 - night * .48);
        const margin = linear(21, -21, 29, 17, [
          [0, blend(behind ? 0x567a66 : 0x7da789, 0x3e7775, tod)],
          [.48, blend(0x306b5a, 0x1c414b, tod)], [1, blend(0x193f3f, 0x112c37, tod)]
        ]);
        const skin = linear(direction > 0 ? 26 : 75, -23, direction > 0 ? 53 : 39, 16, [
          [0, blend(top, behind ? 0x35625f : 0x426e68, tod + (behind ? .08 : 0))],
          [.41, blend(mid, 0x2a5d5a, tod)], [.76, blend(dryness > .55 ? 0x586b47 : 0x24685c, 0x19424b, tod)],
          [1, blend(0x153f40, 0x102d38, tod)]
        ]);

        fill(branchWood, linear(5, -4, 10, 12, [
          [0, wood(0x9d6947, 0x76503e)], [.57, wood(0x805035, 0x513533)],
          [1, wood(0x4b322c, 0x312731)]
        ]));
        line(branchGrain, wood(0xc58959, 0x855742), .62);

        fill(tip, skin);
        c.save();
        c.clip(tip);
        fill(underside, linear(55, 2, 56, 15, [
          [0, "rgba(11,42,43,.03)"], [.48, "rgba(12,45,51,.48)"],
          [1, "rgba(59,138,133,.24)"]
        ]));
        fill(ridge, linear(49, -15, 51, 10, [
          [0, `rgba(216,237,162,${.38 * frontLight})`],
          [.44, `rgba(141,213,150,${.24 * frontLight})`],
          [1, "rgba(101,194,151,0)"]
        ]));
        if (dryness > .08) {
          const straw = radial(96, -15, 52, [
            [0, `rgba(224,152,78,${dryness * .67})`],
            [.45, `rgba(178,135,68,${dryness * .41})`], [1, "rgba(144,118,64,0)"]
          ]);
          c.fillStyle = straw;
          c.fillRect(41, -26, 66, 48);
        }
        line(needles.dark, `rgba(8,43,46,${.34 + .20 * night})`, 1.02);
        line(needles.light, linear(46, -21, 47, 14, [
          [0, `rgba(226,244,181,${.63 * frontLight + .09 * wet})`],
          [.55, `rgba(149,218,166,${.51 * frontLight})`],
          [1, "rgba(105,192,172,.24)"]
        ]), .64);
        line(needles.silk, dryness > .58 ? "rgba(227,200,126,.47)" :
          `rgba(213,239,185,${.53 * frontLight + .21 * wet})`, .85);
        line(needles.sockets, "rgba(211,173,102,.51)", 1.11);
        line(needles.grain, "rgba(230,249,197,.27)", .58);
        line(reflectedEdge, "rgba(110,183,171,.42)", .7);

        if (night > .02 && !behind && !isRoot && !isSprout && (index === 5 || index === 6 || index === 8)) {
          const glint = .17 * night * (.7 + .3 * Math.sin(beat * 2 + lag));
          c.fillStyle = radial(72, 8, 24, [
            [0, `rgba(255,180,74,${glint})`], [.56, `rgba(241,145,56,${glint * .48})`],
            [1, "rgba(250,125,31,0)"]
          ]);
          c.fillRect(46, -16, 52, 45);
        }
        c.restore();
        line(tip, margin, .88);

        if (!behind && (kind !== 1 || leader || young > .23)) {
          c.save();
          c.translate(leader ? 74 : 68 + kind * 3, leader ? -9.5 : -10.5);
          c.rotate(-.13 - .21 * young - .17 * openingAction + .16 * snow
            + flex * (.08 + wind * .12) + flutter * .025);
          c.scale(leader ? .88 : .89, .73 + .19 * young);
          fill(tuftBody, linear(4, -14, 11, 6, [
            [0, blend(young > .28 ? 0xe4db95 : 0xb4d39a, 0x558780, tod)],
            [.52, blend(0x6daf7e, 0x356864, tod)], [1, blend(0x2d786b, 0x1e4650, tod)]
          ]));
          line(tuftLines, `rgba(228,247,187,${.39 * frontLight + .15 * wet})`, .64);
          c.restore();
        }

        if (snow > .015) {
          c.save();
          c.globalAlpha *= snow * (behind ? .85 : .98);
          c.translate(0, -4.1 * (1 - snow));
          c.scale(1, .65 + .35 * snow);
          fill(snowBanks[kind], linear(47, -25, 56, -4, [
            [0, wood(0xfffcea, 0xc7dedd)], [.46, wood(0xe8f3e8, 0xa4c3c8)],
            [.77, wood(0xbedbe0, 0x7195aa)], [1, wood(0x7eafc5, 0x496d85)]
          ]));
          line(snowBanks[kind], wood(0xa6cbd0, 0x7293a5), .52);
          line(snowCreases, "rgba(255,255,245,.71)", .79);
          ellipse(44, -16.4, .9, .51, -.28, "#f9fff1");
          ellipse(81, -16.7, .65, .51, -.25, "#f9fff1");
          c.restore();
        }

        if (!behind && wet > .02 && (index % 2 || leader)) {
          const u = fraction(t / 2.75 + index * .231);
          const slip = u * u;
          const dx = mix(40, 92, slip);
          const dy = mix(-11, 4.6, slip) + Math.max(0, u - .80) * 28;
          droplet(dx, dy, .82 + .26 * u, wet * smooth(0, .18, u) *
            (1 - smooth(.82, 1, u)) * (1 - snow * .81));
          droplet(57, 9.8, .56, wet * (.45 + .15 * Math.sin(beat * 3 + lag)) * (1 - snow));
        }
        c.restore();
      }

      function pollen(x, y, angle, size, fade, id) {
        c.save();
        c.globalAlpha *= fade;
        c.translate(x, y);
        c.rotate(angle);
        c.scale(size, size);
        line(path("M 0 4 Q -2 -2 -6 -7 M 0 4 Q 1.4 -2 6 -6 M 0 3 Q -.5 -3 .5 -7"),
          wood(0x926644, 0xa17345), 1.12);
        for (let j = 0; j < 3; j++) {
          c.save();
          const side = j - 1;
          c.translate(side * 4.6, j === 1 ? -4 : -.9);
          c.rotate(side * .39 + .07 * Math.sin(beat * 6 + id + j));
          c.scale(j === 1 ? .97 : .76, j === 1 ? 1 : .81);
          fill(pollenBody, linear(-4, -13, 4, 0, [
            [0, wood(0xffe4a0, 0xffecaa)], [.29, wood(0xf6c975, 0xfaca77)],
            [.63, wood(0xd59958, 0xc7834a)], [1, wood(0xa05752, 0x773c49)]
          ]));
          c.clip(pollenBody);
          for (let i = 0; i < 6; i++) {
            const yy = -11.9 + i * 2.2;
            const p = new Path2D();
            p.moveTo(-3.9, yy);
            p.quadraticCurveTo(-.5, yy + 2.5, 3.5, yy + .12);
            line(p, "rgba(141,71,53,.38)", .66);
            ellipse(-1.25 + .4 * Math.sin(i), yy - .25, .92, .54, .25, "rgba(255,243,181,.75)");
            ellipse(1.55, yy + .27, .56, .38, -.25, "rgba(255,218,155,.66)");
          }
          c.restore();
        }
        c.restore();
      }

      function cone(x, y, angle, size, maturation, opened, id) {
        const lamp = night * (.83 + .17 * Math.sin(beat * 2 + id * 1.17));
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(size, size);
        fill(coneStem, linear(-2, .5, 2.8, .5, [
          [0, wood(0xbf955d, 0xb78050)], [.53, wood(0x876043, 0x815039)],
          [1, wood(0x694438, 0x59332f)]
        ]));

        if (maturation < .72) {
          c.save();
          c.globalAlpha *= 1 - smooth(.17, .72, maturation);
          for (let i = 0; i < 5; i++) {
            const u = i - 2;
            const flare = .35 + .23 * opened + .27 * openingAction;
            c.save();
            c.translate(u * 2.5, 12.7 + .28 * Math.abs(u));
            c.rotate(u * flare);
            c.scale(.82, .90 + Math.abs(u) * .17);
            fill(ovule, linear(-5, -13, 4, 0, [
              [0, "rgba(255,236,172,.88)"], [.27, "rgba(248,181,132,.86)"],
              [.59, "rgba(210,118,111,.91)"], [1, "rgba(135,58,75,.94)"]
            ]));
            line(ovuleFold, "rgba(255,225,173,.71)", .69);
            ellipse(-1.22, -8.8, .66, 1.45, -.5, "rgba(255,200,151,.68)");
            c.restore();
          }
          c.restore();
        }

        fill(coneBody, linear(-10, 5, 11, 29, [
          [0, blend(0x994e56, 0xa96b44, maturation)],
          [.36, blend(0xc76f68, 0x97613d, maturation)],
          [.67, blend(0x954754, 0x714432, maturation)],
          [1, blend(0x5c3448, 0x492e2b, maturation)]
        ]));
        line(coneBody, wood(0x59392f, 0x492e30), .62);

        for (let row = scaleRows.length - 1; row >= 0; row--) {
          for (const [xx, yy, weight] of scaleRows[row]) {
            const side = xx / 10;
            const openAmount = opened * (.28 + maturation * .72);
            c.save();
            c.translate(xx * (1 + .16 * openAmount), yy);
            c.rotate(-side * (.50 + .38 * openAmount));
            c.scale(weight, weight * (1 + .16 * openAmount));
            ellipse(.30, 2.1, 5.15, 2.55, 0, "rgba(59,28,32,.57)");
            if (lamp > .01) {
              ellipse(-.35, 2, 4.35, 1.65 + openAmount * .35, 0,
                `rgba(255,158,57,${lamp * (.36 + openAmount * .29)})`);
            }
            const blush = blend(0xf2b098, 0xe1a366, maturation);
            const warm = blend(0xbf685f, 0xaf7449, maturation);
            const dark = blend(0x793b4c, 0x704432, maturation);
            fill(scaleShell, linear(-4, -3.5, 3.8, 4.2, [
              [0, side < .4 ? blush : warm], [.43, warm], [1, dark]
            ]));
            fill(scaleFacet, linear(-3, -3, 2, 2.5, [
              [0, `rgba(255,226,166,${.49 - .18 * Math.max(0, side) + .16 * lamp})`],
              [.6, "rgba(246,164,102,.34)"], [1, "rgba(238,135,80,.04)"]
            ]));
            line(scaleRidge, `rgba(255,220,155,${.46 + .36 * lamp - .18 * Math.max(0, side)})`, .61);
            if ((row + id) % 2 === 0) {
              ellipse(-1.9, -.34, .39, .32, 0, "rgba(255,234,182,.69)");
            }
            c.restore();
          }
        }
        if (snow > .12) {
          c.save();
          c.globalAlpha *= snow * .82;
          fill(path(`M -7 8 Q -6 4 -3 4 Q 0 1 3 3.5
            Q 7 4 8 7 Q 7 8.5 4 7 Q 2 8.6 .5 7 Q -3 9 -7 8 Z`),
            wood(0xebf2e4, 0xabc5c7));
          c.restore();
        }
        c.restore();
      }

      function conesAndSeeds() {
        if (isRoot || isSprout) return;
        const femaleGrowth = isFlower ? mix(.42, .68, smooth(.03, .92, phase))
          : isFruit ? mix(.68, 1, smooth(0, .78, phase)) : 1;
        const femaleAlpha = isFlower ? smooth(0, .25, phase + openingAction * .27) : 1;
        const maleAlpha = isFlower ? smooth(0, .46, phase + openingAction * .29)
          : isFruit ? 1 - smooth(0, .36, phase) : 0;

        coneSites.forEach(([name, lx, ly, size], i) => {
          const branch = nodes[name];
          if (!branch) return;
          const direction = branch.direction;
          const [anchorX, anchorY] = branch.at(lx, ly);
          const pose = -direction * mix(.96, .15, ripe)
            + branch.flex * (.085 + .19 * wind) + Math.sin(beat * 4 - i) * .047;
          const releaseAt = [.08, .31, .46, .17, 1.1][i];
          const falling = isFall ? clamp((phase - releaseAt) / (.55 - i * .045)) : 0;
          let x = anchorX;
          let y = anchorY;
          let angle = pose;
          const coneSize = size * femaleGrowth * (1 + .055 * openingAction);
          if (falling > 0) {
            const travel = falling * falling * (2 - falling);
            angle += direction * (1.33 * travel + Math.sin(tau * falling) * .47);
            const sideReach = coneSize * (33 * Math.abs(Math.sin(angle)) + 13);
            x = clamp(anchorX + direction * (14 * travel + 5 * Math.sin(Math.PI * falling)),
              8 + sideReach, 248 - sideReach);
            const downReach = coneSize * (33 * Math.max(0, Math.cos(angle)) + 13 * Math.abs(Math.sin(angle)));
            y = Math.min(mix(anchorY, 217.7, travel), 223.6 - downReach);
          }
          if (femaleAlpha > .002) {
            c.save();
            c.globalAlpha *= femaleAlpha;
            cone(x, y, angle, coneSize, ripe, coneOpen, i);
            c.restore();
          }

          if (maleAlpha > .002) {
            const [mx, my] = branch.at(lx - 15, -11 - (i % 2) * 2);
            const bloom = isFlower ? smooth(.03, .86, phase + .26 * openingAction) : 1;
            pollen(mx, my, direction * (.55 + .21 * bloom) + branch.flex * .15,
              size * mix(.49, .98, bloom), maleAlpha, i);
          }

          if (action === "drop" || isFall) {
            for (let j = 0; j < 2; j++) {
              const u = isFall ? clamp((phase - releaseAt - .035 - .079 * j) / .38)
                : clamp((dropCycle - .036 * i - .098 * j) / .70);
              const fade = smooth(0, .105, u) * (1 - smooth(.83, 1, u));
              if (fade < .001) continue;
              const spiral = Math.sin(tau * (u * 1.09 + j * .31)) * Math.sin(Math.PI * u);
              const flightX = clamp(anchorX + direction * 15 * u + spiral * (7 + 7 * wind), 20, 236);
              const flightY = mix(anchorY + 12, 214.6, u * u * (1.56 - .56 * u));
              c.save();
              c.globalAlpha *= fade * femaleAlpha;
              wing(flightX, flightY, direction * (u * tau * 1.4 + j) + spiral,
                .68 + .12 * j);
              c.restore();
            }
          }
        });
      }

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";

      const remnant = isRoot ? 1 : isSprout ? 1 - smooth(.11, .93, phase) : 0;
      if (remnant > .004) stump(remnant);

      c.save();
      c.translate(122 + (1 - ageHeight) * 27, 224);
      c.scale(ageWidth, ageHeight);
      c.translate(-122, -224);
      back.forEach((row, i) => bough(row, i, true));
      trunk();
      front.forEach((row, i) => bough(row, back.length + i, false));
      conesAndSeeds();
      c.restore();
      c.restore();
    };
  })()
});
