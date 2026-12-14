Kaka.define({
  type: "plant",
  name: "云绒铃果",
  use: "plant",

  draw: (() => {
    // 山口的云绒铃会把露珠卷进花蕊。果实成熟后，种子仍沿着当时的卷纹排列。
    const path = d => new Path2D(d);
    const tau = Math.PI * 2;
    const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
    const lerp = (x, y, u) => x + (y - x) * u;
    const fract = x => x - Math.floor(x);
    const finite = (x, other) => Number.isFinite(x) ? x : other;

    function smooth(lo, hi, x) {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    }

    function color(a, b, u) {
      const x = parseInt(a.slice(1), 16);
      const y = parseInt(b.slice(1), 16);
      const channel = shift => Math.round(lerp((x >> shift) & 255, (y >> shift) & 255, u));
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    function cubic(curve, t) {
      const [a, b, c, d] = curve;
      const s = 1 - t;
      const aWeight = s * s * s;
      const bWeight = 3 * s * s * t;
      const cWeight = 3 * s * t * t;
      const dWeight = t * t * t;
      return [
        a[0] * aWeight + b[0] * bWeight + c[0] * cWeight + d[0] * dWeight,
        a[1] * aWeight + b[1] * bWeight + c[1] * cWeight + d[1] * dWeight
      ];
    }

    function along(curves, u) {
      const k = Math.min(curves.length - 1, Math.floor(u));
      return cubic(curves[k], clamp(u - k));
    }

    function closedOutline(curves) {
      const p = new Path2D();
      p.moveTo(...curves[0][0]);
      for (const [, b, c, d] of curves) p.bezierCurveTo(...b, ...c, ...d);
      p.closePath();
      return p;
    }

    function grain(seed) {
      let n = Math.imul(seed + 107, 0x45d9f3b);
      n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    }

    function specks(x, y, w, h, count, seed) {
      const flecks = [new Path2D(), new Path2D()];
      for (let i = 0; i < count; i++) {
        const n = seed + i * 7;
        const px = x + w * grain(n);
        const py = y + h * grain(n + 1);
        const s = 0.12 + 0.58 * grain(n + 2) ** 2;
        const p = flecks[i % 2];
        p.moveTo(px + s, py);
        p.ellipse(px, py, s, s * 0.59, -0.34, 0, tau);
      }
      return flecks;
    }

    function lint(curves, seed, density) {
      const fine = new Path2D();
      const tuft = new Path2D();
      for (let j = 0; j < curves.length; j++) {
        const segment = curves[j];
        const n = Math.max(3, Math.round(
          Math.hypot(segment[3][0] - segment[0][0], segment[3][1] - segment[0][1]) * density
        ));
        for (let i = 0; i < n; i++) {
          const key = seed + j * 97 + i * 3;
          const u = (i + 0.2 + 0.61 * grain(key)) / n;
          const [x, y] = cubic(segment, u);
          const [x2, y2] = cubic(segment, u + 0.008);
          const length = Math.hypot(x2 - x, y2 - y) || 1;
          const nx = (y2 - y) / length;
          const ny = (x - x2) / length;
          const size = 0.45 + 1.61 * grain(key + 1) ** 2;
          const p = i % 3 === 0 ? tuft : fine;
          p.moveTo(x - nx * 0.24, y - ny * 0.24);
          p.quadraticCurveTo(
            x + nx * size * 0.7 - ny * 0.23, y + ny * size * 0.7 + nx * 0.23,
            x + nx * size - ny * 0.66, y + ny * size + nx * 0.66
          );
        }
      }
      return [fine, tuft];
    }

    const stalk = [
      [[126, 216], [123, 184], [98, 145], [103, 108]],
      [[103, 108], [108, 65], [124, 22], [157, 27]],
      [[157, 27], [181, 28], [197, 43], [190, 66]]
    ];
    const leftStart = cubic(stalk[0], 0.78);
    const leftStalk = [
      [leftStart, [82, 119], [76, 75], [54, 77]],
      [[54, 77], [44, 78], [41, 86], [46, 95]]
    ];
    const rightStalk = [
      [cubic(stalk[0], 0.94), [123, 91], [154, 96], [149, 117]]
    ];

    const leafEdges = [
      [[0, 0], [12, -5], [13, -16], [28, -22]],
      [[28, -22], [38, -27], [45, -20], [53, -25]],
      [[53, -25], [63, -31], [71, -24], [78, -25]],
      [[78, -25], [89, -27], [98, -19], [105, -23]],
      [[105, -23], [101, -16], [103, -11], [96, -6]],
      [[96, -6], [94, 3], [88, 10], [79, 11]],
      [[79, 11], [74, 19], [65, 21], [57, 17]],
      [[57, 17], [45, 24], [34, 17], [29, 15]],
      [[29, 15], [16, 16], [10, 5], [0, 0]]
    ];
    const leaf = closedOutline(leafEdges);
    const leafHair = lint(leafEdges, 354, 1.04);
    const leafSpecks = specks(5, -30, 99, 51, 255, 941);
    const leafAxis = [[0, 0], [32, 4], [68, -3], [104, -22]];
    const midrib = path("M -1 0 C 32 4 68 -3 104 -22");
    const leafUnder = path("M 0 0 C 31 4 66 -2 105 -23 C 99 9 68 27 40 22 Q 9 15 0 0 Z");
    const leafLight = path("M 9 -4 C 25 -29 46 -16 57 -24 C 73 -31 86 -18 97 -20 C 70 -8 36 -2 9 -4 Z");
    const leafFold = path("M 75 -9 C 86 -16 95 -19 105 -23 C 101 -17 103 -12 96 -6 C 90 -6 83 -7 75 -9 Z");
    const veins = path(
      "M 15 1 Q 20 -5 23 -16 M 26 1 Q 34 -7 35 -23 M 39 0 Q 47 -8 50 -21 " +
      "M 52 -2 Q 61 -12 64 -26 M 66 -6 Q 75 -13 79 -24 M 79 -10 Q 85 -16 91 -21 " +
      "M 12 1 Q 19 4 25 12 M 24 1 Q 33 5 38 17 M 39 0 Q 50 3 55 17 " +
      "M 53 -2 Q 64 1 68 15 M 66 -6 Q 77 -3 81 9 M 79 -11 Q 89 -11 93 -4"
    );
    const veinlets = path(
      "M 28 -9 Q 31 -14 30 -20 M 34 -15 Q 39 -16 43 -19 M 46 -10 Q 43 -13 43 -18 " +
      "M 49 -14 Q 55 -15 58 -20 M 58 -11 Q 56 -16 57 -21 M 64 -15 Q 70 -17 73 -21 " +
      "M 73 -12 Q 71 -16 73 -20 M 85 -16 Q 89 -17 92 -17 M 21 6 Q 24 6 28 8 " +
      "M 31 6 Q 36 7 41 11 M 35 11 Q 34 14 34 16 M 46 4 Q 49 8 48 12 " +
      "M 51 8 Q 57 8 62 12 M 62 5 Q 65 7 64 11 M 74 1 Q 79 1 83 4"
    );

    const snowUpper = path(
      "M 16 -11 C 18 -18 27 -25 35 -24 Q 40 -25 44 -23 Q 49 -26 53 -25 " +
      "Q 57 -30 66 -28 Q 72 -29 78 -25 Q 88 -28 93 -23 Q 96 -22 95 -20 " +
      "C 89 -19 85 -22 79 -19 Q 73 -15 66 -19 Q 61 -20 57 -16 Q 51 -11 45 -16 " +
      "Q 41 -18 34 -14 Q 25 -9 16 -11 Z"
    );
    const snowLower = path(
      "M 22 12 C 28 17 40 22 50 18 Q 56 16 59 19 Q 70 22 78 13 Q 86 13 92 5 " +
      "Q 94 2 91 2 Q 83 8 77 6 Q 72 5 67 9 Q 62 13 57 10 C 47 8 40 16 34 12 Q 27 8 22 12 Z"
    );
    const snowBranch = path(
      "M -18 1 Q -15 -4 -10 -4 Q -7 -7 -2 -5 Q 1 -7 5 -5 Q 11 -6 16 -1 " +
      "Q 19 3 14 2 Q 9 1 6 1 Q 1 4 -3 1 Q -8 0 -11 2 Q -15 4 -18 1 Z"
    );

    const bellEdges = [
      [[-8, 5], [-4, 0], [5, -1], [10, 5]],
      [[10, 5], [19, 10], [18, 22], [22, 31]],
      [[22, 31], [25, 40], [33, 41], [34, 47]],
      [[34, 47], [33, 53], [27, 57], [20, 57]],
      [[20, 57], [14, 62], [8, 63], [1, 60]],
      [[1, 60], [-6, 64], [-16, 63], [-20, 58]],
      [[-20, 58], [-28, 58], [-34, 53], [-34, 48]],
      [[-34, 48], [-32, 42], [-25, 39], [-23, 30]],
      [[-23, 30], [-18, 19], [-19, 11], [-8, 5]]
    ];
    const bell = closedOutline(bellEdges);
    const bellHair = lint(bellEdges.slice(2, 8), 781, 0.84);
    const bellSpecks = specks(-32, 5, 65, 57, 214, 1561);
    const bellLeft = path(
      "M -7 4 C -16 11 -13 25 -21 36 C -25 42 -35 46 -33 51 " +
      "C -31 58 -23 57 -17 55 C -19 49 -10 43 -8 32 C -5 20 -7 11 -3 3 Z"
    );
    const bellCenter = path(
      "M -5 4 C -11 16 -5 24 -10 35 C -11 41 -17 46 -16 52 " +
      "C -12 57 -6 55 -2 54 C 3 55 11 54 13 50 C 13 44 7 39 8 31 C 8 21 7 9 4 3 Z"
    );
    const bellRight = path(
      "M 5 2 C 14 9 10 20 14 28 C 16 38 28 41 29 47 C 28 53 22 55 15 53 " +
      "C 16 47 12 42 10 38 C 6 28 10 16 5 2 Z"
    );
    const bellCreases = path(
      "M -8 8 C -17 17 -12 33 -28 45 M -4 9 C -9 17 -4 27 -11 37 Q -15 43 -16 48 " +
      "M 4 8 C 10 18 4 30 11 40 Q 14 44 14 49 M 10 10 C 17 17 13 30 24 41"
    );
    const bellFine = path(
      "M -12 21 Q -15 27 -17 30 M -15 34 Q -19 35 -22 39 M -8 30 Q -10 36 -14 39 " +
      "M -2 19 Q -4 25 -3 29 M -1 32 Q -2 39 -6 44 M 4 24 Q 5 30 4 35 " +
      "M 11 31 Q 13 36 16 38 M 19 38 Q 21 42 26 44"
    );
    const seam = path(
      "M -5 7 C 8 17 -8 30 -2 43 Q 1 50 0 57 Q -7 49 -9 41 C -17 27 -1 17 -5 7 Z"
    );
    const mouth = path(
      "M -30 48 C -26 44 -22 45 -17 43 Q -10 40 -4 43 Q 3 40 10 43 " +
      "C 18 42 27 44 31 48 C 30 53 23 56 18 56 Q 11 61 2 58 " +
      "Q -9 62 -17 57 C -24 57 -30 54 -30 48 Z"
    );
    const mouthRibs = path(
      "M -24 44 Q -23 49 -18 52 M -16 42 Q -15 48 -10 50 M -7 42 Q -7 47 -4 48 " +
      "M 8 42 Q 8 47 5 50 M 16 43 Q 15 48 12 50 M 24 44 Q 23 49 20 51"
    );
    const frontLip = path(
      "M -33 49 Q -29 54 -21 54 Q -14 58 -8 55 Q -1 54 2 56 Q 11 59 17 54 " +
      "Q 26 55 33 48 C 32 53 26 58 20 57 Q 11 64 1 60 Q -12 66 -20 58 Q -30 58 -33 49 Z"
    );
    const lipLine = path(
      "M -31 50 Q -27 54 -21 54 Q -14 59 -8 55 Q -2 53 2 56 Q 10 59 17 54 Q 26 55 31 50"
    );
    const curledPetal = path(
      "M 20 38 C 27 43 33 46 34 41 C 40 46 34 53 29 51 C 24 50 25 45 20 38 Z"
    );
    const curledEdge = path("M 23 41 C 28 47 34 47 34 42 Q 38 47 32 49");
    const styleCurl = path("M 0 44 C -3 48 -4 54 1 56 C 6 59 10 53 7 50 C 5 48 1 50 2 53 Q 3 55 5 53");
    const budTip = path("M -3 3 C -13 -1 -11 -12 -2 -17 Q -1 -10 5 -7 C 11 1 4 4 -3 3 Z");

    const calyx = path(
      "M -3 -3 Q 1 -4 5 0 Q 12 2 13 10 Q 7 8 5 14 Q 0 10 -3 15 Q -6 10 -13 12 " +
      "Q -12 5 -6 2 Z"
    );
    const calyxTurn = path("M -11 9 Q -6 2 -2 1 Q 0 6 -3 12 Q -6 8 -11 9 Z M 1 2 Q 7 3 11 8 Q 6 7 5 11 Z");
    const emptyCalyx = path(
      "M -7 5 Q -1 1 6 5 Q 10 8 9 13 Q 6 17 1 15 Q -1 20 -5 16 Q -11 16 -10 11 Z"
    );
    const drySepal = path("M -1 0 C -6 1 -9 12 -14 20 C -20 27 -16 30 -12 28 C -6 26 -9 22 -5 17 Q 3 9 -1 0 Z");

    const berrySkin = path(
      "M -5 9 C -14 6 -23 16 -25 27 C -28 40 -20 52 -10 53 Q -3 57 5 54 " +
      "C 17 55 28 46 27 32 C 26 21 18 10 10 10 Q 4 7 -5 9 Z"
    );
    const berryGrain = specks(-25, 9, 53, 46, 170, 2111);
    const berryLobes = path(
      "M -7 10 C -20 21 -23 45 -10 53 C -27 50 -32 28 -20 15 Q -14 8 -7 10 Z " +
      "M 7 10 C 18 17 20 43 9 54 C 29 52 32 34 24 20 Q 18 10 7 10 Z"
    );
    const berryShine = path(
      "M -19 28 C -19 21 -13 15 -7 15 C -4 15 -4 17 -7 19 Q -14 21 -17 28 Q -19 32 -19 28 Z"
    );
    const berryEdge = path("M -22 38 C -19 49 -8 53 0 52 M 12 51 Q 23 46 24 39");
    const seedThread = path(
      "M -15 35 C -11 27 1 27 5 32 C 9 37 5 42 -1 41 C -7 40 -8 34 -4 33 Q 0 31 2 34"
    );
    const seeds = [
      [-14, 34, -0.8, 1.02], [-9.6, 30.3, -0.34, 1.12], [-3.9, 29.7, 0.12, 1.16],
      [2, 31.1, 0.58, 1], [6, 35.1, 1.24, 0.91], [3.8, 39.3, 2.3, 0.83],
      [-1.8, 40.3, 2.9, 0.75], [-5.1, 36.9, -1.12, 0.67]
    ];
    const pip = path("M -2.5 0 Q -1.6 -1.9 0.4 -1.5 Q 2.5 -1.2 2.7 0 Q 1.1 1.9 -1 1.5 Z");
    const berryWrinkles = path(
      "M -15 14 Q -21 21 -20 27 M -9 12 Q -12 16 -12 19 M 9 13 Q 15 17 16 22 " +
      "M 22 35 Q 22 40 19 43 M -20 41 Q -18 46 -14 47 M -3 53 Q 1 50 5 51"
    );

    const roots = path(
      "M -15 -10 C -31 -3 -35 0 -51 3 Q -62 5 -70 7 Q -61 8 -52 6 " +
      "C -38 6 -28 3 -23 3 C -35 8 -40 7 -45 7 Q -44 8 -35 8 Q -23 7 -12 4 " +
      "Q -13 7 -20 8 Q -11 8 -2 5 Q 7 8 16 7 Q 12 5 12 4 C 24 7 39 8 51 8 " +
      "Q 56 8 63 7 C 39 6 28 2 24 0 C 37 2 48 1 59 4 Q 62 6 66 5 " +
      "Q 62 0 51 -1 Q 30 -2 18 -11 Z"
    );
    const rootRibs = path(
      "M -9 -5 Q -31 4 -55 5 M -5 -2 Q -18 4 -31 6 M 4 -2 Q 19 5 39 6 " +
      "M 9 -5 Q 24 0 46 1 M 25 4 Q 33 6 44 7"
    );
    const seedCoat = path(
      "M -27 1 C -39 -4 -43 -16 -34 -25 C -26 -37 -14 -39 -4 -34 " +
      "Q 0 -31 4 -25 C 6 -32 15 -38 24 -32 C 35 -30 44 -19 40 -10 " +
      "C 37 1 25 5 15 4 Q 9 7 0 4 Q -17 8 -27 1 Z"
    );
    const seedLeft = path(
      "M -33 -22 C -26 -35 -15 -37 -5 -33 C -1 -29 1 -19 -4 -14 " +
      "C -9 -21 -18 -23 -24 -17 Q -30 -11 -26 -4 C -37 -7 -39 -15 -33 -22 Z"
    );
    const seedRight = path(
      "M 5 -25 C 8 -34 19 -36 28 -29 C 37 -26 39 -18 37 -14 C 29 -20 22 -21 16 -16 " +
      "C 10 -11 9 -6 5 -5 C -1 -12 4 -19 5 -25 Z"
    );
    const seedSeam = path(
      "M -16 -8 C -25 -8 -25 -18 -18 -19 C -10 -21 -9 -12 -3 -12 Q 2 -15 4 -25 " +
      "M 1 2 C 8 -4 9 -14 18 -17 C 24 -20 29 -17 32 -14"
    );
    const seedRidges = path(
      "M -35 -17 Q -31 -27 -22 -31 M -32 -13 Q -26 -23 -19 -25 M -29 -7 Q -25 -13 -22 -14 " +
      "M 9 -21 Q 14 -31 23 -30 M 13 -18 Q 19 -27 28 -25 M 19 -18 Q 24 -23 33 -21 " +
      "M 22 1 Q 31 -2 36 -8 M -18 2 Q -24 1 -29 -3"
    );
    const seedGrain = specks(-39, -37, 80, 43, 145, 3317);
    const dropletShape = path("M 0 -1.31 C -0.24 -0.74 -0.93 -0.27 -0.94 0.38 C -1 1.52 0.97 1.59 0.94 0.36 C 0.91 -0.29 0.28 -0.75 0 -1.31 Z");
    const dropHighlight = path("M -0.57 0.33 Q -0.53 -0.05 -0.23 -0.25");

    return function draw(c, env = {}, r = {}, a = {}) {
      const now = finite(r.time, 0);
      const t = ((now % 48) + 48) % 48;
      const w = t * tau / 12;
      const phase = clamp(finite(r.phase, 0.88));
      const growth = clamp(finite(r.growth, 1));
      const wear = clamp(finite(r.wear, 0));
      const action = r.action || "idle";
      const stage = r.stage || "flower";
      const root = stage === "root";
      const sprout = stage === "sprout";
      const fruit = stage === "fruit";
      const wilt = stage === "wilt";
      const fall = stage === "fall";
      const juvenile = root ? 0.24 * smooth(0, 1, phase) : sprout ? lerp(0.24, 1, smooth(0, 1, phase)) : 1;
      const dryness = wilt ? 0.84 * smooth(0, 1, phase) : fall ? lerp(0.84, 1, phase) : 0;
      const snowy = env.snow || env.sky === "snow" ? 1 : 0;
      const rainy = env.rain || env.sky === "rain" ? 1 : 0;
      const dark = env.night ? 1 : 0;
      const sunny = env.sun || env.sky === "sun" ? 1 : 0;
      const windTarget = clamp(finite(env.wind, 0));
      const dx = finite(env.kakaDx, 0);
      const dy = finite(env.kakaDy, 0);
      const distance = finite(env.kakaDistance, Math.hypot(dx, dy));
      const near = env.kakaPresent
        ? (1 - smooth(38, 112, distance)) * (env.kakaState === "away" ? 0.58 : 1)
        : env.hover ? 0.76 : 0;
      const leanTarget = near * clamp(dx / 68, -1, 1) * (r.facing === -1 ? -1 : 1);
      let motion = {
        at: now,
        wet: rainy,
        snow: snowy,
        night: dark,
        sun: sunny,
        wind: windTarget,
        near,
        lean: leanTarget,
        bloom: action === "bloom" ? 1 : 0,
        drop: action === "drop" ? t % 4 : -1,
        action
      };

      if (a.state) {
        if (!a.state.yunRongLingGuo) {
          a.state.yunRongLingGuo = { ...motion, drop: action === "drop" ? 0 : -1 };
        }
        motion = a.state.yunRongLingGuo;
        const dt = clamp(finite(a.dt, now - motion.at), 0, 0.1);
        const targets = {
          wet: rainy, snow: snowy, night: dark, sun: sunny, wind: windTarget,
          near, lean: leanTarget, bloom: action === "bloom" ? 1 : 0
        };
        for (const key of Object.keys(targets)) {
          const rate = key === "snow" ? 1.65 : key === "night" ? 2.7 : 4.9;
          motion[key] = lerp(motion[key], targets[key], 1 - Math.exp(-dt * rate));
        }
        if (action === "drop" && motion.action !== "drop") {
          if (motion.drop < 0 || motion.drop > 2.4) motion.drop = 0;
        } else if (motion.drop >= 0) {
          motion.drop += dt;
          if (motion.drop >= 4) motion.drop = action === "drop" ? motion.drop - 4 : -1;
        }
        motion.action = action;
        motion.at = now;
      }

      const { wet, snow, night, sun } = motion;
      const wind = motion.wind * (1 - 0.43 * snow);
      const gust = (0.6 * Math.sin(w - 0.54) + 0.28 * Math.sin(3 * w + 0.6) + 0.12 * Math.sin(7 * w)) * wind;
      const shake = motion.drop < 0 ? 0 :
        Math.sin(16 * motion.drop) * Math.exp(-3.1 * motion.drop) * smooth(0, 0.13, motion.drop);
      const leafAge = clamp(dryness * 0.89 + wear * 0.12);
      const stemSize = lerp(0.42, 1, juvenile);
      const extension = juvenile < 0.24
        ? lerp(0.86, 1.32, juvenile / 0.24)
        : lerp(1.32, 3, smooth(0.24, 1, juvenile));
      const approach = motion.near * (0.89 + 0.11 * Math.sin(4 * w - 0.6));
      const bloomBeat = motion.bloom * (0.69 + 0.31 * Math.sin(2 * w - 0.4));

      function warp(point) {
        const [x, y] = point;
        const h = clamp((216 - y) / 190);
        const flex = 2.35 * Math.sin(w - h * 1.3) + 9.5 * gust + 4.4 * motion.lean + 2.6 * shake;
        const load = (11.5 * snow + 3.5 * wet + 24 * dryness) * h * h;
        return [
          126 + (x - 126) * lerp(0.57, 1, juvenile) + flex * h * h + 6 * dryness * h,
          216 + (y - 216) * stemSize + load + 1.1 * gust * h * h
        ];
      }

      const main = stalk.map(curve => curve.map(warp));
      const left = leftStalk.map(curve => curve.map(warp));
      const right = rightStalk.map(curve => curve.map(warp));
      const leftGrowth = smooth(0.56, 0.97, juvenile);
      const rightGrowth = smooth(0.63, 1, juvenile);
      const heroGrowth = smooth(0.79, 1, juvenile);
      const budWarm = night * (0.86 + 0.09 * Math.sin(w - 0.8) + 0.16 * approach);

      function linear(x1, y1, x2, y2, stops) {
        const g = c.createLinearGradient(x1, y1, x2, y2);
        for (const [u, shade] of stops) g.addColorStop(u, shade);
        return g;
      }

      function radial(x, y, radius, stops) {
        const g = c.createRadialGradient(x, y, 0, x, y, radius);
        for (const [u, shade] of stops) g.addColorStop(u, shade);
        return g;
      }

      function fill(p, shade) {
        c.fillStyle = shade;
        c.fill(p);
      }

      function stroke(p, shade, width) {
        c.strokeStyle = shade;
        c.lineWidth = width;
        c.stroke(p);
      }

      function ellipse(x, y, rx, ry, shade, tilt = 0) {
        c.beginPath();
        c.ellipse(x, y, rx, ry, tilt, 0, tau);
        c.fillStyle = shade;
        c.fill();
      }

      function opacity(alpha, drawPart) {
        if (alpha <= 0.001) return;
        c.save();
        c.globalAlpha *= clamp(alpha);
        drawPart();
        c.restore();
      }

      function placed(x, y, rotation, sx, sy, drawPart) {
        c.save();
        c.translate(x, y);
        c.rotate(rotation);
        c.scale(sx, sy);
        drawPart();
        c.restore();
      }

      function clipped(p, drawPart) {
        c.save();
        c.clip(p);
        drawPart();
        c.restore();
      }

      function foliage(fresh, old, dusk, age = leafAge) {
        const lit = color(fresh, old, age);
        return night < 0.001 ? lit : colorFromDay(lit, dusk, night * 0.74);
      }

      function colorFromDay(lit, dusk, u) {
        const values = lit.slice(4, -1).split(",").map(Number);
        const n = parseInt(dusk.slice(1), 16);
        return `rgb(${Math.round(lerp(values[0], (n >> 16) & 255, u))},` +
          `${Math.round(lerp(values[1], (n >> 8) & 255, u))},${Math.round(lerp(values[2], n & 255, u))})`;
      }

      function paintSnow(p, x, y, width, flip = 1) {
        opacity(snow, () => {
          placed(x, y, 0, width, flip * lerp(0.48, 1, snow), () => {
            stroke(p, "#557d8168", 1.6);
            fill(p, linear(0, -7, 0, 5, [
              [0, color("#fffdf0", "#c5dbe3", night)],
              [0.53, color("#dceee8", "#abbfd5", night)],
              [1, color("#a0c5cc", "#617d9e", night)]
            ]));
          });
        });
      }

      function dew(x, y, size, angle = 0) {
        placed(x, y, angle, size, size, () => {
          fill(dropletShape, radial(-0.29, -0.48, 1.68, [
            [0, "#effcecda"], [0.35, "#c7f8ee58"], [0.68, "#68a9a890"], [1, "#264c62ed"]
          ]));
          stroke(dropletShape, "#2c535f9d", 0.16);
          ellipse(0.19, 0.94, 0.46, 0.19, "#dcffeea8", -0.16);
          stroke(dropHighlight, "#fffff3e8", 0.18);
        });
      }

      function pipe(curves, length, foot, tip) {
        if (length < 0.009) return;
        const count = Math.max(4, Math.ceil(length * 17));
        const crossSections = [];
        for (let i = 0; i <= count; i++) {
          const q = i * length / count;
          const [x, y] = along(curves, q);
          const [ax, ay] = along(curves, Math.max(0, q - 0.012));
          const [bx, by] = along(curves, Math.min(curves.length, q + 0.012));
          const d = Math.hypot(bx - ax, by - ay) || 1;
          const taper = lerp(foot, tip, (q / curves.length) ** 0.79);
          crossSections.push([x, y, (by - ay) / d * taper, (ax - bx) / d * taper]);
        }

        function band(low, high) {
          const p = new Path2D();
          for (let i = 0; i <= count; i++) {
            const [x, y, nx, ny] = crossSections[i];
            if (i === 0) p.moveTo(x + low * nx, y + low * ny);
            else p.lineTo(x + low * nx, y + low * ny);
          }
          for (let i = count; i >= 0; i--) {
            const [x, y, nx, ny] = crossSections[i];
            p.lineTo(x + high * nx, y + high * ny);
          }
          p.closePath();
          return p;
        }

        const skin = band(-1, 1);
        fill(skin, foliage("#224e4c", "#4e4f43", "#233a49"));
        fill(band(-0.64, 0.87), linear(0, 208, 0, 43, [
          [0, foliage("#397063", "#736648", "#364c51")],
          [0.5, foliage("#438875", "#928058", "#42645f")],
          [1, foliage("#83b88b", "#a19167", "#668987")]
        ]));
        fill(band(0.14, 0.66), linear(0, 210, 0, 36, [
          [0, "#daddab23"], [0.62, "#cdf1ba85"], [1, "#f1f2dba2"]
        ]));
        opacity(0.2 + 0.32 * wet, () => fill(band(0.51, 0.64), "#e7ffe0b0"));
        const [x, y, nx, ny] = crossSections[count];
        ellipse(x, y, Math.max(0.45, Math.hypot(nx, ny) * 0.86), Math.max(0.44, tip * 0.79),
          foliage("#6ea582", "#928164", "#5c777b"));
      }

      function paintSeed() {
        const coatScale = lerp(1.13, 0.52, juvenile);
        const opening = 0.13 + 0.19 * smooth(0.01, 0.58, juvenile);
        placed(126, 216, 0, lerp(0.96, 0.58, juvenile), 0.97, () => {
          fill(roots, linear(0, -11, 0, 8, [
            [0, foliage("#725744", "#745c48", "#4e4548")],
            [0.51, foliage("#b69b6d", "#a89168", "#807262")],
            [1, foliage("#886a50", "#7d6951", "#53484c")]
          ]));
          stroke(rootRibs, "#e5c996a0", 0.66);
        });
        placed(125, 217, 0, coatScale, lerp(1, 0.47, juvenile), () => {
          fill(seedCoat, linear(-30, -34, 22, 8, [
            [0, foliage("#e4d4a8", "#b59a73", "#a59b94")],
            [0.39, foliage("#b8a078", "#978063", "#7a7375")],
            [0.74, foliage("#7f6159", "#786458", "#514b5c")],
            [1, foliage("#573e48", "#564b48", "#393745")]
          ]));
          clipped(seedCoat, () => {
            placed(-1, -1, -opening, 1, 1, () => fill(seedLeft, radial(-25, -26, 38, [
              [0, "#fff5d6ea"], [0.37, "#e5d8afdc"], [1, "#97736671"]
            ])));
            fill(seedRight, linear(11, -35, 25, 1, [
              [0, "#fff0c8df"], [0.49, "#c5b88cba"], [1, "#6d5a5870"]
            ]));
            stroke(seedSeam, "#523d4699", 1.45);
            placed(0, -0.8, 0, 1, 1, () => stroke(seedSeam, "#f8e8bf9b", 0.64));
            stroke(seedRidges, "#f3e7c294", 0.66);
            fill(seedGrain[0], "#ffefd047");
            fill(seedGrain[1], "#5e4c4a38");
          });
          stroke(seedCoat, "#513f469b", 1.1);
        });
      }

      function paintLeaf(origin, baseAngle, length, flip, id, amount, slim = 1) {
        if (amount < 0.009) return;
        const side = Math.cos(baseAngle) > 0 ? 1 : -1;
        const sway = (0.035 + 0.105 * wind) * Math.sin(2 * w - id * 0.67) +
          0.075 * gust + 0.055 * shake * Math.sin(id);
        const angle = baseAngle + side * (0.27 * dryness + 0.125 * snow + 0.027 * wet) +
          sway + 0.035 * bloomBeat * Math.sin(id - 2 * w);
        const sx = length * lerp(0.18, 1, amount) * lerp(0.975, 1, growth);
        const sy = flip * sx * slim * (1 - 0.34 * dryness) *
          (0.96 + 0.07 * Math.sin(w - 0.8 * id) - 0.08 * wind * Math.sin(3 * w - id));
        const upperSide = Math.cos(angle) * sy > 0;
        const texture = 0.77 - 0.23 * wet + 0.16 * wear;
        const [ox, oy] = origin;

        opacity(smooth(0, 0.18, amount), () => {
          placed(ox, oy, angle, sx, sy, () => {
            stroke(leaf, foliage("#25564f", "#514a39", "#274755"), 2.35);
            fill(leaf, linear(3, 17, 79, -28, [
              [0, foliage("#215651", "#5e5339", "#28505c")],
              [0.33, foliage("#317c64", "#7c6d46", "#316863")],
              [0.72, foliage("#5bad85", "#b39455", "#4b8b83")],
              [1, foliage("#a8c98c", "#c9aa6d", "#80a095")]
            ]));
            clipped(leaf, () => {
              fill(leafUnder, linear(40, -4, 43, 21, [
                [0, "#154f5a55"],
                [0.55, foliage("#286f64", "#756344", "#2a5864")],
                [1, foliage("#508c6e", "#a67e51", "#557578")]
              ]));
              opacity((0.61 + 0.26 * sun) * (1 - 0.53 * leafAge), () => {
                fill(leafLight, linear(27, -25, 39, 4, [
                  [0, "#e8eca99e"], [0.56, "#bde8b551"], [1, "#9fdcaa00"]
                ]));
              });
              fill(leaf, radial(0, 1, 32, [[0, "#142f36d7"], [0.36, "#1b3f4872"], [1, "#21475600"]]));
              fill(leaf, radial(69, 11, 44, [
                [0, wet > 0.32 ? "#0b56631f" : "#64c9a833"], [1, "#65cda400"]
              ]));
              placed(0, 0.9, 0, 1, 1, () => {
                stroke(veins, "#173d4956", 1.1);
                stroke(midrib, "#183c45ab", 1.9);
              });
              stroke(veins, linear(10, 13, 75, -24, [
                [0, "#9ac59880"], [0.49, "#d6e5aeb2"], [1, "#e1e7b690"]
              ]), 0.91);
              stroke(veinlets, "#d8edbd60", 0.51);
              stroke(midrib, linear(0, 3, 100, -19, [
                [0, "#a3b48ba6"], [0.18, "#d6e0a4dd"], [0.65, "#d9efbabb"], [1, "#fff5d5c2"]
              ]), 1.18);
              opacity(texture, () => {
                fill(leafSpecks[0], "#f7f1cf70");
                fill(leafSpecks[1], "#153c5057");
              });
              fill(leafFold, linear(90, -22, 93, -7, [
                [0, foliage("#e1eac4", "#e0c994", "#bdd3cf")],
                [0.54, foliage("#90bb9c", "#bda27b", "#789d9e")],
                [1, foliage("#356e61", "#886649", "#3e6670")]
              ]));
              opacity(wet, () => {
                fill(leaf, radial(49, -12, 52, [[0, "#123f5c38"], [1, "#184b6407"]]));
                stroke(path("M 21 -8 C 33 -11 48 -9 63 -17 M 78 -17 Q 87 -21 94 -20"),
                  "#e5fff2a5", 0.8);
              });
            });
            stroke(leafHair[0], color("#fff3d2", "#c9e2dc", night), 0.49);
            stroke(leafHair[1], color("#dce9bc", "#91b9bd", night), 0.78);

            if (snow > 0.007 && id !== 8) {
              placed(52, 0, 0, 1, 1, () => {
                placed(-52, 0, 0, 1, 1, () => {
                  opacity(snow * (id % 4 === 1 ? 0.66 : 1), () => {
                    const patch = upperSide ? snowUpper : snowLower;
                    fill(patch, linear(21, upperSide ? -26 : 19, 57, upperSide ? -10 : 4, [
                      [0, color("#fffcf1", "#d7e3e9", night)],
                      [0.67, color("#e1efec", "#b0c9d7", night)],
                      [1, color("#a5cbd0", "#6e92ab", night)]
                    ]));
                    stroke(patch, "#eef8f2ae", 0.65);
                  });
                });
              });
            }
          });

          if (snow < 0.94 && (wet > 0.025 || id === 0 || id === 4 || id === 8)) {
            const dripping = wet > 0.025 || ((root || sprout) && motion.drop >= 0);
            const q = (root || sprout) && motion.drop >= 0 && id === 8
              ? clamp((motion.drop - 0.18) / 1.24)
              : fract(t / 3 + id * 0.213);
            const slide = dripping ? smooth(0.06, 0.79, q) : 0.76 + 0.06 * Math.sin(2 * w - id);
            const lane = cubic(leafAxis, dripping ? lerp(0.22, 1, slide) : slide);
            const falling = dripping ? smooth(0.78, 1, q) : 0;
            const alpha = dripping ? smooth(0, 0.13, q) * (1 - smooth(0.86, 1, q)) : 0.89;
            const px = lane[0] * sx;
            const py = (lane[1] + 1.5 * (1 - slide)) * sy;
            const wx = ox + px * Math.cos(angle) - py * Math.sin(angle);
            const wy = oy + px * Math.sin(angle) + py * Math.cos(angle);
            opacity(alpha * (1 - snow) * (dripping ? Math.max(wet, id === 8 ? 0.82 : 0.35) : 1), () => {
              dew(wx + 3.8 * gust * falling, Math.min(220, wy + falling * 17),
                (1.45 + 0.83 * wet) * lerp(0.58, 1, amount), -0.19 * gust);
            });
          }
        });
      }

      function paintCalyx(empty, direction) {
        if (empty > 0.01) {
          opacity(empty, () => {
            fill(emptyCalyx, linear(0, 3, 0, 19, [
              [0, "#635850"], [0.5, "#a89571"], [1, "#685751"]
            ]));
            ellipse(0, 9.5, 4.3, 2.5, "#483945", -0.16);
            stroke(path("M -7 11 Q -4 16 0 14 Q 5 16 8 11"), "#d5c298c2", 0.91);
          });
        }
        if (dryness > 0.03) {
          opacity(dryness, () => {
            placed(-5, 4, direction, 0.76, 0.79, () => {
              fill(drySepal, linear(-13, 5, -4, 27, [
                [0, "#6f625d"], [0.6, "#ab907d"], [1, "#d3b49a"]
              ]));
              stroke(drySepal, "#67535ca0", 0.83);
            });
          });
        }
        stroke(calyx, foliage("#335a50", "#625045", "#344858"), 1.44);
        fill(calyx, linear(-7, 1, 7, 14, [
          [0, foliage("#a9bc87", "#c0a37b", "#9bb3a7")],
          [0.51, foliage("#608a68", "#92775b", "#537c75")],
          [1, foliage("#3a5956", "#6e554e", "#3c4d63")]
        ]));
        fill(calyxTurn, "#eaf0c47f");
        stroke(path("M -7 8 Q -6 4 -2 2 M 1 3 Q 4 7 5 11"), "#eff2cf9b", 0.67);
        if (snow > 0.05) paintSnow(snowBranch, 0, 1, 0.42);
      }

      function paintBell(open, variant, loose) {
        const aperture = clamp(open, 0.07, 1);
        const flare = 0.48 + 0.52 * aperture;
        const bend = Math.sin(3 * w - variant * 1.14);
        placed(0, 0, 0.019 * bend, flare, 0.86 + 0.14 * aperture, () => {
          fill(bell, linear(-23, 14, 24, 55, [
            [0, color("#8f6da4", "#665685", night)],
            [0.33, color("#c7b0e3", "#a59ac8", night)],
            [0.68, color("#b895cc", "#9583b1", night)],
            [1, color("#765480", "#5c4d78", night)]
          ]));
          clipped(bell, () => {
            fill(bellLeft, linear(-27, 28, -6, 47, [
              [0, color("#a386bc", "#7c6c9d", night)],
              [0.47, color("#e1c5ee", "#bfb0d6", night)],
              [1, color("#eed8ea", "#d7bbd3", night)]
            ]));
            fill(bellRight, linear(6, 13, 25, 51, [
              [0, color("#9c7bb3", "#7d70a3", night)],
              [0.64, color("#c4a7d7", "#a895bf", night)],
              [1, color("#f5cee2", "#d4adcd", night)]
            ]));
            fill(bellCenter, linear(-4, 2, 7, 54, [
              [0, color("#bca0d3", "#9384b8", night)],
              [0.41, color("#e2d1f1", "#cbbce6", night)],
              [0.73, color("#c0c7e6", "#aca6d4", night)],
              [1, color("#eddbe7", "#ebcddd", night)]
            ]));
            opacity(0.46 + 0.42 * sun, () => {
              fill(bell, radial(-17, 30, 34, [
                [0, "#fff6d999"], [0.44, "#f8ecff43"], [1, "#fff5dd00"]
              ]));
            });
            fill(bell, radial(-2, 2, 22, [[0, "#443e69c7"], [0.47, "#68507b55"], [1, "#72508800"]]));
            opacity(budWarm * aperture, () => {
              fill(bell, radial(2, 48, 37, [
                [0, "#ffe3a4a9"], [0.47, "#ffc5a05d"], [1, "#ffe0ba00"]
              ]));
            });
            stroke(bellCreases, "#6e548a50", 1.2);
            placed(-0.75, 0.3, 0, 1, 1, () => stroke(bellCreases, "#fff0edaa", 0.63));
            stroke(bellFine, "#fef4ffc0", 0.37);
            fill(bellSpecks[0], "#fff1eb63");
            fill(bellSpecks[1], "#695b9344");
            opacity(1 - smooth(0.1, 0.68, aperture), () => {
              fill(seam, linear(-9, 22, 2, 22, [[0, "#8f649fa6"], [0.63, "#e0c3ebe0"], [1, "#f6dce3bb"]]));
              stroke(path("M -5 10 C 3 24 -9 31 0 53"), "#f4e4ecb9", 0.91);
            });
          });
          stroke(bell, color("#674c79", "#51486c", night), 1.32);
          stroke(bellHair[0], color("#fff1dc", "#eddaed", night), 0.55);
          stroke(bellHair[1], color("#f8e2d4", "#dac4dc", night), 0.82);

          const mouthHeight = (0.35 + 0.65 * aperture) * (0.98 + 0.035 * bloomBeat * bend);
          opacity(smooth(0.12, 0.72, aperture), () => {
            placed(0, 47, 0, 1, mouthHeight, () => {
              c.translate(0, -47);
              fill(mouth, linear(0, 42, 0, 61, [
                [0, "#51375e"], [0.29, "#442940"], [0.65, "#744b75"], [1, "#be879d"]
              ]));
              clipped(mouth, () => {
                fill(mouth, radial(2, 54, 19, [
                  [0, color("#efad92", "#ffcd88", night)],
                  [0.42, "#de977871"], [1, "#e5a48a00"]
                ]));
                stroke(mouthRibs, "#deacc09d", 0.72);
                stroke(path("M -12 44 Q -11 51 -7 53 M 12 44 Q 12 49 9 51"), "#e5bc8aab", 0.94);
                ellipse(-7, 52, 1.43, 0.8, "#f6cf9a", 0.28);
                ellipse(9, 50.8, 1.34, 0.74, "#f0bf92", -0.35);
                const unfurl = loose ? 0 : approach;
                placed(0, 45, -0.12 * bend + 0.49 * unfurl, 1 + 0.19 * unfurl, 0.77 + 0.33 * unfurl, () => {
                  c.translate(0, -45);
                  stroke(styleCurl, "#8c535a", 2.8);
                  stroke(styleCurl, color("#f3cc91", "#ffd992", night), 1.6);
                  placed(-0.28, -0.4, 0, 1, 1, () => stroke(styleCurl, "#fff0c5b7", 0.49));
                  if (unfurl > 0.12) opacity(unfurl, () => dew(5, 53.4, 1.37, -0.28 * bend));
                });
              });
              stroke(mouth, "#f8d6d7a3", 0.79);
            });
          });

          opacity(smooth(0.17, 0.53, aperture), () => {
            fill(frontLip, linear(0, 50, 0, 63, [
              [0, color("#fde7e1", "#ffe4c8", night)],
              [0.48, color("#e9ceeb", "#dbbad7", night)],
              [1, color("#b293bf", "#9b76a2", night)]
            ]));
            stroke(lipLine, "#fff4e4e4", 1.12);
          });
          opacity(smooth(0.34, 0.86, aperture), () => {
            placed(23, 40, 0.12 * bend + 0.09 * gust - 0.09 * approach, 1, 1, () => {
              c.translate(-23, -40);
              fill(curledPetal, linear(25, 42, 33, 51, [
                [0, "#b58bc0"], [0.46, "#efcfdf"], [1, "#8d639e"]
              ]));
              stroke(curledPetal, "#72537dbe", 0.92);
              stroke(curledEdge, "#fff1dfca", 0.85);
            });
          });

          if (!loose && wet > 0.012) {
            const q = fract(t / 3 + variant * 0.29 + 0.19);
            const u = smooth(0.07, 0.82, q);
            opacity(wet * smooth(0, 0.16, q) * (1 - smooth(0.89, 1, q)), () => {
              dew(12 + 15 * u ** 1.45, 13 + 38 * u + 11 * smooth(0.8, 1, q), 1.5 + 0.72 * u, -0.18 * gust);
            });
          } else if (!loose && variant === 0 && snow < 0.55) {
            opacity((1 - snow) * smooth(0.32, 0.85, aperture), () => {
              placed(-21, 55.5, 0.25 * Math.sin(2 * w - 1.3) - 0.25 * gust, 1, 1, () => dew(0, 2.65, 1.91));
            });
          }
        });
      }

      function paintBerry(ripeness, decayed, variant, loose) {
        const jewel = clamp(ripeness);
        const old = clamp(decayed);
        const illumination = clamp(night * (0.85 + 0.11 * Math.sin(w - 0.9 * variant) + 0.19 * approach));
        fill(berrySkin, radial(-9, 20, 42, [
          [0, color("#f3eea8", "#ffe6a2", jewel)],
          [0.32, color("#cfce72", "#f9c963", jewel)],
          [0.66, color("#9ca356", "#db8a35", jewel)],
          [0.9, color("#69784c", "#a65a32", jewel)],
          [1, color("#4d5a45", "#733e36", jewel)]
        ]));
        clipped(berrySkin, () => {
          fill(berryLobes, linear(5, 8, 6, 57, [
            [0, "#79624d72"], [0.37, "#b5734870"], [0.7, "#93514465"], [1, "#fff09f7d"]
          ]));
          fill(berrySkin, radial(8, 43, 28, [
            [0, "#ffda827d"], [0.48, "#e9a95f43"], [1, "#fbd58a00"]
          ]));
          opacity(old * 0.75, () => {
            fill(berrySkin, linear(-10, 15, 18, 51, [
              [0, "#c1a37762"], [0.49, "#96614b9c"], [1, "#674256d4"]
            ]));
          });
          opacity(illumination * (1 - 0.63 * old), () => {
            fill(berrySkin, radial(0, 32, 28, [
              [0, "#fff2bce4"], [0.43, "#ffcf65ae"], [0.72, "#f7a7475e"], [1, "#ffc06500"]
            ]));
          });
          fill(berrySkin, radial(0, 9, 19, [[0, "#633e41cd"], [0.45, "#8e533672"], [1, "#b6653500"]]));
          opacity((0.48 + 0.52 * jewel) * (1 - 0.52 * old), () => {
            stroke(seedThread, "#894c3976", 2.7);
            placed(0, 0.46, 0, 1, 1, () => stroke(seedThread, "#ffedaaab", 1));
            for (const [x, y, angle, size] of seeds) {
              placed(x, y, angle, size, size, () => {
                fill(pip, linear(-1, -1.8, 1, 1.7, [
                  [0, "#fff6c2e6"], [0.51, "#d7954cda"], [1, "#a95b4399"]
                ]));
              });
            }
          });
          fill(berryGrain[0], "#fff5cd71");
          fill(berryGrain[1], "#9f543953");
          opacity((0.52 + 0.23 * sun + 0.25 * wet) * (1 - 0.64 * old), () => {
            fill(berryShine, linear(-15, 15, -10, 30, [[0, "#ffffe4fc"], [0.56, "#fff1c5aa"], [1, "#fff3be00"]]));
            ellipse(-7.9, 14.9, 1.5, 0.69, "#fff8d9d9", -0.23);
            stroke(berryEdge, "#fff0b3bd", 1.11);
          });
          opacity(old, () => {
            stroke(berryWrinkles, "#784e54b2", 1.06);
            placed(0.41, -0.59, 0, 1, 1, () => stroke(berryWrinkles, "#f6c59a9b", 0.62));
          });
        });
        stroke(berrySkin, color("#805039", "#5d3f4d", Math.max(old, night * 0.38)), 1.24);
        if (loose) ellipse(0, 10.2, 2.75, 1.45, "#9d6c52", -0.13);
        if (!loose && snow > 0.025) paintSnow(snowBranch, -5, 13, 0.51);
        if (!loose && wet > 0.1) {
          const q = fract(t / 4 + variant * 0.41);
          const u = smooth(0.1, 0.93, q);
          opacity(wet * smooth(0, 0.15, q) * (1 - smooth(0.84, 1, q)), () => {
            dew(12 + 11 * Math.sin(Math.PI * u), 17 + 32 * u, 1.3 + 0.59 * u);
          });
        }
      }

      function partsFor(id) {
        const offset = [0, 0.105, 0.21][id];
        const untilFlower = root || sprout;
        const flowerPhase = smooth(offset, 0.9, phase);
        let open = untilFlower ? 0.11 : lerp(0.11, 1, flowerPhase);
        if (fruit || wilt || fall) open = 1;
        open = clamp(open + (1 - open) * bloomBeat * (untilFlower ? 0.44 : 0.83));
        const set = fruit ? smooth(offset * 0.63, 0.88 + offset * 0.28, phase) : wilt || fall ? 1 : 0;
        return { open, set };
      }

      function hangContents(id, parts, loose) {
        const { open, set } = parts;
        opacity(1 - smooth(0.22, 0.87, set), () => {
          placed(0, set * -1.15, set * 0.12, lerp(1, 0.63, set), lerp(1, 0.83, set),
            () => paintBell(open * (1 - set * 0.56), id, loose));
        });
        if (set > 0.006) {
          const swell = smooth(0.015, 1, set);
          opacity(smooth(0, 0.22, set), () => {
            placed(0, lerp(7, 0, swell), dryness * 0.075,
              (0.33 + 0.67 * swell) * (1 - 0.19 * dryness),
              (0.32 + 0.68 * swell) * (1 - 0.12 * dryness),
              () => paintBerry(smooth(0.06, 0.91, set), dryness, id, loose));
          });
        }
      }

      function passenger(origin, id, size, grown) {
        if (grown < 0.01) return;
        const [x, y] = origin;
        const sway = (0.066 + 0.087 * wind) * Math.sin(2 * w - 0.84 * id - 0.98) +
          0.11 * gust + 0.16 * shake * Math.cos(1.6 * id);
        const turn = [0.017, 0.16, -0.24][id] + sway + dryness * [0.28, 0.14, -0.2][id] +
          snow * [0.025, 0.12, -0.045][id] - 0.075 * motion.lean;
        const scale = size * lerp(0.28, 1, grown);
        const mirror = id === 1 ? -1 : 1;
        const parts = partsFor(id);
        const natural = fall && id < 2;
        const actionDrop = !fall && id === 2 && juvenile > 0.92 && motion.drop >= 0;
        const q = natural
          ? (phase - (id === 0 ? 0.38 : 0.08)) / (id === 0 ? 0.55 : 0.49)
          : actionDrop ? (motion.drop - 0.38) / 1.24 : -1;
        const attached = q <= 0 ? 1 : natural ? 0 : smooth(1.16, 2.47, q);

        opacity(smooth(0, 0.31, grown), () => {
          opacity(attached, () => {
            const budding = 0.27 + 0.73 * attached;
            placed(x, y, turn, scale * budding * mirror, scale * budding, () => hangContents(id, parts, false));
          });

          if (q > 0 && q < 1) {
            const center = lerp(30, 30 * (1 - 0.12 * dryness), parts.set);
            const cx = x - Math.sin(turn) * scale * center;
            const cy = y + Math.cos(turn) * scale * center;
            const travel = q * q;
            const drift = (id === 0 ? -19 : 17) * q + 7.5 * gust * q +
              (id === 1 ? 1 : -1) * 6 * Math.sin(Math.PI * q);
            const descent = Math.max(10, 195 - cy) * travel;
            const twist = turn + (id === 0 ? -1 : 1) * (1.72 * q + 0.26 * Math.sin(tau * q));
            opacity(1 - smooth(0.79, 1, q), () => {
              placed(cx + drift, cy + descent, twist, scale * mirror, scale, () => {
                c.translate(0, -center);
                hangContents(id, parts, true);
              });
            });
          }

          placed(x, y, turn * 0.69, scale * mirror, scale, () => {
            paintCalyx(1 - attached, 0.13 * Math.sin(3 * w - id) + 0.31 * gust);
          });
        });
      }

      function leafAt(curve, u, angle, scale, flip, id, start, finish, slim = 1) {
        paintLeaf(cubic(curve, u), angle, scale, flip, id, smooth(start, finish, juvenile), slim);
      }

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";

      paintSeed();

      // Les branches fléchissent à leur insertion, puis les masses suspendues continuent leur course.
      if (leftGrowth > 0) pipe(left, leftGrowth * 2, 2.75, 1.37);
      if (rightGrowth > 0) pipe(right, rightGrowth, 2.65, 1.36);
      pipe(main, extension, lerp(3.8, 5.05, juvenile), 1.66);

      if (snow > 0.012 && extension > 2.52) {
        const [x, y] = cubic(main[2], 0.18);
        paintSnow(snowBranch, x - 2, y - 2.5, 0.94);
      }

      leafAt(main[1], 0.73, -2.67, 0.45, 1, 1, 0.49, 0.82, 0.89);
      if (leftGrowth > 0.4) leafAt(left[0], 0.69, -2.54, 0.43, 1, 2, 0.74, 0.99, 0.92);
      leafAt(main[1], 0.14, -0.63, 0.45, 1, 3, 0.44, 0.82, 0.85);
      leafAt(main[0], 0.64, -2.83, 0.49, -1, 5, 0.33, 0.76, 0.89);
      leafAt(main[0], 0.34, -0.072, 1.01, 1, 4, 0.25, 0.82);
      leafAt(main[0], 0.22, -2.94, 0.94, -1, 0, 0.2, 0.76, 0.96);

      if (heroGrowth < 0.99) {
        const tips = along(main, extension);
        const youth = 1 - smooth(0.54, 0.92, juvenile);
        opacity(youth, () => {
          paintLeaf(tips, -2.49 - motion.lean * 0.12, lerp(0.22, 0.47, juvenile), -1, 8, 0.77, 0.9);
          paintLeaf(tips, -0.55 + motion.lean * 0.12, lerp(0.2, 0.47, juvenile), 1, 9, 0.82, 0.85);
          placed(tips[0], tips[1], 0.17 + 0.17 * gust, 0.69, 0.69, () => {
            fill(budTip, linear(-7, -9, 5, 1, [
              [0, "#a9c4a6"], [0.4, "#dbebc1"], [0.73, "#74ac8c"], [1, "#426c66"]
            ]));
            stroke(budTip, "#45655caf", 0.9);
            stroke(path("M -3 0 Q 2 -4 -2 -13"), "#ecf2c1a9", 0.76);
          });
        });
      }

      passenger(along(left, 2), 1, 0.73, smooth(0.86, 1, leftGrowth));
      passenger(along(right, 1), 2, 0.64, smooth(0.83, 1, rightGrowth));
      passenger(along(main, 3), 0, 1.08, heroGrowth);

      leafAt(main[0], 0.091, -0.1, 0.57, 1, 6, 0.19, 0.65, 0.65);
      leafAt(main[0], 0.048, 3.04, 0.46, -1, 7, 0.28, 0.82, 0.49);

      c.restore();
    };
  })()
});
