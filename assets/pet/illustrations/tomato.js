Kaka.define({
  type: "plant",
  name: "番茄",
  use: "plant",
  draw: (() => {
    // 朝露沿着卷叶流进叶尖的小凹槽。来客凑近时，槽里的水珠会映出身后番茄的红釉。
    const turn = Math.PI * 2;
    const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
    const lerp = (x, y, u) => x + (y - x) * u;
    const number = (x, fallback) => Number.isFinite(x) ? x : fallback;
    const smooth = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };

    const colors = new Map();
    function pigment(hex) {
      if (Array.isArray(hex)) return hex;
      if (!colors.has(hex)) {
        const n = parseInt(hex.slice(1), 16);
        colors.set(hex, [n >> 16, (n >> 8) & 255, n & 255]);
      }
      return colors.get(hex);
    }
    function mix(a, b, u) {
      const x = pigment(a);
      const y = pigment(b);
      return [lerp(x[0], y[0], u), lerp(x[1], y[1], u), lerp(x[2], y[2], u)];
    }
    function ink(color, alpha = 1) {
      const p = pigment(color);
      return `rgba(${Math.round(p[0])},${Math.round(p[1])},${Math.round(p[2])},${clamp(alpha)})`;
    }
    function grain(id) {
      let n = Math.imul(id ^ (id >>> 16), 0x45d9f3b);
      n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    }
    const path = d => new Path2D(d);

    const blade = path("M0 0 C6 -6 8 -11 15 -14 Q19 -15 23 -18 L22 -13 Q29 -17 36 -16 L33 -12 Q42 -14 47 -11 L44 -8 Q54 -10 60 -6 C57 -3 55 1 51 3 L55 4 Q50 8 43 8 L46 11 Q38 15 31 13 L33 16 Q23 17 17 12 L18 15 C10 13 8 7 0 0Z");
    const bladePlane = path("M0 0 C12 1 23 0 35 -1 Q50 -2 60 -6 C57 -3 55 1 51 3 L55 4 Q50 8 43 8 L46 11 Q38 15 31 13 L33 16 Q23 17 17 12 L18 15 C10 13 8 7 0 0Z");
    const bladeFold = path("M32 -1 C42 -6 48 -4 60 -6 C56 -2 54 2 51 3 L55 4 Q49 8 43 8 C43 4 38 1 32 -1Z");
    const bladeRim = path("M6 -5 Q11 -12 17 -14 M24 -14 Q29 -16 34 -15 M37 -12 Q43 -13 46 -11 M48 -8 Q54 -9 59 -6");
    const bladeVein = path("M1 0 C13 2 22 0 35 -1 Q50 -3 58 -5");
    const bladeHairline = path("M8 1 C18 2 35 0 44 -2 M46 -2 L55 -4");
    const dryCreases = path("M16 -13 l2 4 -2 3 2 3 M32 13 l-4 -4 1 -3 -2 -2 M47 -10 l-5 3 1 2 -3 3 M49 6 l-4 -1 -3 2");
    const snowCap = path("M8 -9 Q10 -14 15 -14 Q18 -19 23 -18 Q26 -19 32 -17 Q38 -18 40 -14 Q44 -15 47 -11 Q54 -13 57 -8 Q56 -5 51 -5 Q48 -6 45 -5 Q41 -3 38 -6 Q34 -5 30 -7 Q26 -5 23 -8 Q18 -6 16 -8 Q10 -6 8 -9Z");
    const cotyledon = path("M0 0 C12 -4 15 -20 34 -18 C46 -16 49 -6 61 -8 C57 1 51 11 39 14 C24 18 12 7 0 0Z");
    const cotyledonFold = path("M0 0 C19 2 37 -2 61 -8 C56 3 49 12 38 14 C24 17 12 7 0 0Z");
    const leafVeins = [
      path("M9 1 Q13 -7 19 -14 M14 -6 Q12 -9 13 -11 M15 -5 Q20 -8 23 -9"),
      path("M19 1 Q24 -7 32 -13 M25 -6 Q24 -10 27 -12 M27 -8 Q33 -9 37 -11"),
      path("M33 -1 Q39 -7 44 -9 M39 -6 Q43 -6 47 -7"),
      path("M8 1 Q10 7 17 12 M12 6 L12 10 M14 8 Q19 9 21 11"),
      path("M20 0 Q23 8 31 13 M24 7 L22 11 M26 9 Q30 9 34 11"),
      path("M33 -1 Q36 6 43 9 M37 4 Q40 4 43 5"),
      path("M44 -2 Q47 1 51 1")
    ];

    const berryStart = [-1, 2];
    const berryCurve = [
      [-6, 2, -10, -1, -15, 0],
      [-21, 0, -24, 6, -24, 14],
      [-25, 24, -22, 33, -15, 39],
      [-10, 43, -5, 44, 0, 43],
      [7, 45, 15, 42, 20, 36],
      [25, 30, 26, 22, 24, 13],
      [23, 5, 18, 0, 12, 0],
      [7, -1, 5, 3, -1, 2]
    ];
    const berry = new Path2D();
    berry.moveTo(...berryStart);
    for (const segment of berryCurve) berry.bezierCurveTo(...segment);
    berry.closePath();

    const glaze = path("M-20 11 C-19 7 -16 4 -11 4 C-8 4 -8 6 -10 7 C-16 10 -17 13 -18 17 C-19 19 -21 17 -20 11Z");
    const glazeFilament = path("M-21 15 Q-20 8 -16 6 M-16 5.6 Q-13.8 4.2 -11.8 4.5");
    const berryRibs = [
      path("M-8 3 C-13 8 -16 14 -17 23 C-18 32 -13 40 -7 44 C-15 43 -23 31 -22 22 C-22 13 -17 5 -13 1Z"),
      path("M0 4 C-2 12 -4 21 -3 29 Q-2 40 1 44 Q-4 45 -7 38 C-11 27 -8 12 -4 4Z"),
      path("M6 3 C14 8 18 16 19 25 Q20 35 14 42 C22 38 25 29 24 21 Q22 7 12 1Z")
    ];
    const bellyLight = path("M7 41 C16 40 22 32 23 26 M-16 36 Q-12 40 -9 41");
    const fruitWrinkle = path("M-22 21 Q-18 18 -16 20 M-21 23 Q-18 21 -16 22 M13 13 Q18 17 18 21 M13 16 Q16 19 16 22 M8 38 Q11 34 15 35");
    const calyxShadow = path("M-19 4 C-12 0 -6 -2 3 0 C13 0 20 7 19 11 Q15 15 10 13 L7 12 Q2 20 -4 22 Q-6 20 -5 15 Q-14 15 -17 14 Q-16 11 -19 10Z");
    const sepals = [
      [path("M1 2 C-6 1 -11 0 -14 -5 L-19 -9 C-11 -10 -9 -6 -4 -7 Q-1 -5 1 2Z"), path("M-1 0 Q-9 -5 -16 -8")],
      [path("M-1 2 C1 -4 7 -7 15 -8 Q11 -5 12 -3 Q10 1 3 3Z"), path("M2 1 Q8 -4 13 -7")],
      [path("M1 1 C-5 1 -9 3 -12 6 L-19 12 Q-14 10 -9 12 C-4 11 -1 7 1 1Z"), path("M-1 3 Q-9 6 -16 10")],
      [path("M1 1 C7 0 10 4 14 7 Q17 9 20 8 Q17 14 11 12 C6 11 4 7 1 1Z"), path("M4 3 Q12 10 18 9")],
      [path("M3 0 C-2 2 -4 6 -4 11 Q-3 17 -8 21 C-2 21 3 14 5 8 Q6 4 3 0Z"), path("M3 3 C0 9 0 15 -5 19")]
    ];
    const button = path("M-4 2 Q-4 -2 -1 -4 Q2 -6 5 -3 L5 0 Q3 4 -4 2Z");

    const petal = path("M-2 -1 C2 -4 6 -9 12 -9 C17 -9 20 -6 25 -7 C23 -3 20 0 18 4 C15 9 9 10 5 6 Q1 5 -2 1Z");
    const petalFold = path("M5 1 C11 2 16 -2 25 -7 C23 -3 20 0 18 4 Q13 10 7 7 Q9 5 5 1Z");
    const petalLedge = path("M5 -5 Q9 -9 14 -8 M17 -7 Q22 -5 24 -6");
    const petalVeins = path("M1 0 Q9 -4 21 -6 M2 1 Q9 0 15 -3 M4 3 Q9 5 15 2 M8 -2 Q12 -6 16 -6");
    const pollenCone = path("M-5 -4 Q-2 -7 2 -4 C4 -3 6 -1 9 0 C12 2 12 6 8 7 Q4 7 1 4 Q-5 3 -5 -4Z");
    const pollenSeams = path("M-3 -3 C2 -3 4 1 8 2 M-3 -1 Q2 0 8 4 M-2 1 Q3 2 7 5 M1 -4 Q5 0 9 1");
    const bud = path("M-5 0 C-8 2 -6 7 -3 9 C1 13 6 10 8 6 Q10 3 12 1 C8 2 7 -4 2 -5 Q-2 -5 -5 0Z");
    const budSeams = path("M-4 0 Q0 -3 6 2 Q8 3 11 1 M-4 1 Q-3 7 2 9 M-1 0 Q1 6 6 7");

    const mainVine = [[128, 223.4], [129, 207], [128, 193], [133, 173], [134, 153], [125, 135], [116, 119], [122, 105]];
    const vines = [
      [[[128, 193], [109, 175], [83, 154], [55, 146]], 6.8, 1.7, 0.15],
      [[[133, 173], [156, 161], [180, 148], [202, 147]], 6.1, 1.5, 0.20],
      [[[134, 153], [153, 136], [177, 124]], 4.5, 1.55, 0.28],
      [[[125, 135], [101, 124], [86, 124]], 3.9, 1.6, 0.25]
    ];

    const sprays = [
      { at: [55, 146], length: 34, angle: -3.03, curve: -2, depth: 0.30, id: 1 },
      { at: [101, 124], length: 49, angle: -2.97, curve: 4, depth: 0.58, id: 2 },
      { at: [116, 119], length: 43, angle: -2.69, curve: 3, depth: 0.49, id: 3 },
      { at: [122, 105], length: 32, angle: -0.35, curve: 1, depth: 0.77, id: 4 },
      { at: [153, 136], length: 43, angle: -0.73, curve: -2, depth: 0.34, id: 5 },
      { at: [177, 124], length: 46, angle: -0.28, curve: 2, depth: 0.75, id: 6 },
      { at: [202, 147], length: 32, angle: -0.03, curve: -1, depth: 0.46, id: 7 },
      { at: [180, 148], length: 49, angle: 0.32, curve: 4, depth: 0.67, id: 8 },
      { at: [83, 154], length: 47, angle: -2.69, curve: -4, depth: 0.87, id: 9 },
      { at: [109, 175], length: 58, angle: 2.72, curve: 3, depth: 0.59, id: 10 },
      { at: [156, 161], length: 56, angle: 0.70, curve: -2, depth: 0.37, id: 11 },
      { at: [128, 193], length: 35, angle: 2.94, curve: -1, depth: 0.82, id: 12 },
      { at: [133, 173], length: 35, angle: 1.19, curve: 3, depth: 0.74, id: 13 }
    ];
    const leafletPositions = [
      [0.23, 1.22, 0.32], [0.34, -1.27, 0.46],
      [0.50, 0.98, 0.43], [0.59, -0.98, 0.37],
      [0.71, 0.11, 0.35]
    ];

    const clusters = [
      { branch: [[83, 154], [75, 144], [64, 144]], tips: [
        { id: 1, cap: [45, 153], elbow: [48, 143], size: 10.6, flower: 10, delay: 0.16, set: 1.07, ripe: 1.72, tilt: -0.22, shape: 1.04 },
        { id: 2, cap: [81, 157], elbow: [78, 147], size: 13.4, flower: 12.3, delay: 0.12, set: 0.98, ripe: 1.59, tilt: -0.14, shape: 0.96 },
        { id: 3, cap: [60, 155], elbow: [61, 148], size: 17.6, flower: 16.8, delay: -0.06, set: 0.84, ripe: 1.34, tilt: 0.13, shape: 0.94, fall: 0.29, side: -1, dew: true }
      ] },
      { branch: [[180, 148], [189, 138], [200, 143]], tips: [
        { id: 4, cap: [179, 155], elbow: [179, 146], size: 11.6, flower: 11.7, delay: 0.07, set: 1.02, ripe: 1.68, tilt: -0.16, shape: 0.89 },
        { id: 5, cap: [218, 157], elbow: [215, 146], size: 12.8, flower: 11.8, delay: 0.20, set: 1.14, ripe: 1.77, tilt: -0.20, shape: 1.06 },
        { id: 6, cap: [199, 154], elbow: [200, 147], size: 19, flower: 17.4, delay: 0.02, set: 0.91, ripe: 1.44, tilt: 0.16, shape: 0.95, fall: 0.04, side: 1, dew: true }
      ] },
      { branch: [[134, 153], [129, 158], [128, 164]], tips: [
        { id: 7, cap: [107, 168], elbow: [111, 160], size: 14.2, flower: 12.2, delay: 0.09, set: 0.89, ripe: 1.55, tilt: 0.11, shape: 0.97, fall: 0.56, side: -1 },
        { id: 8, cap: [157, 172], elbow: [150, 160], size: 16.7, flower: 13.8, delay: 0.25, set: 1.12, ripe: 1.67, tilt: -0.22, shape: 0.91 },
        { id: 9, cap: [133, 174], elbow: [131, 168], size: 22.8, flower: 21.5, delay: -0.11, set: 0.80, ripe: 1.26, tilt: 0.10, shape: 0.91, dew: true }
      ] },
      { branch: [[153, 136], [153, 124], [160, 117]], tips: [
        { id: 10, cap: [166, 116], elbow: [165, 114], size: 0, flower: 13.5, delay: -0.05, tilt: 0.23 },
        { id: 11, cap: [178, 117], elbow: [174, 111], size: 0, flower: 8.1, delay: 0.36, tilt: -0.12 }
      ] }
    ];

    function lowestBerryPoint(angle, sx, sy) {
      const vertical = (x, y) => Math.sin(angle) * sx * x + Math.cos(angle) * sy * y;
      let start = vertical(...berryStart);
      let bottom = start;
      for (const [x1, y1, x2, y2, x3, y3] of berryCurve) {
        const a = start;
        const b = vertical(x1, y1);
        const d = vertical(x2, y2);
        const e = vertical(x3, y3);
        const qa = -a + 3 * b - 3 * d + e;
        const qb = 2 * (a - 2 * b + d);
        const qc = b - a;
        const discriminant = qb * qb - 4 * qa * qc;
        let roots = [];
        if (Math.abs(qa) < 1e-7) {
          if (Math.abs(qb) > 1e-7) roots = [-qc / qb];
        } else if (discriminant >= 0) {
          const root = Math.sqrt(discriminant);
          roots = [(-qb + root) / (2 * qa), (-qb - root) / (2 * qa)];
        }
        bottom = Math.max(bottom, e);
        for (const u of roots) {
          if (u > 0 && u < 1) {
            const v = 1 - u;
            bottom = Math.max(bottom, v ** 3 * a + 3 * v * v * u * b + 3 * v * u * u * d + u ** 3 * e);
          }
        }
        start = e;
      }
      return bottom;
    }

    return function draw(c, env = {}, r = {}, a) {
      const stage = r.stage || "flower";
      const action = r.action || "idle";
      const phase = clamp(number(r.phase, 0.65));
      const growth = clamp(number(r.growth, 1));
      const wear = clamp(number(r.wear, 0));
      const t = ((number(r.time, 0) % 120) + 120) % 120;
      const beat = t * turn / 12;
      const dt = clamp(number(a && a.dt, 1 / 60), 0, 0.1);
      const state = a && a.state ? (a.state.tomato || (a.state.tomato = {})) : null;
      const guestDistance = number(env.kakaDistance, Math.hypot(number(env.kakaDx, 120), number(env.kakaDy, 0)));
      const guestGoal = env.kakaPresent ? 1 - smooth(35, 105, guestDistance) : env.hover ? 0.82 : 0;
      const guestSide = clamp(number(env.kakaDx, 0) / 45, -1, 1);

      function settle(key, target, speed, initial = target) {
        if (!state) return target;
        const from = number(state[key], initial);
        state[key] = lerp(from, target, 1 - Math.exp(-dt * speed));
        return state[key];
      }

      const wet = settle("wet", env.rain || env.sky === "rain" ? 1 : 0, 2.1);
      const frost = settle("frost", env.snow || env.sky === "snow" ? 1 : 0, 1.25);
      const night = settle("night", env.night ? 1 : 0, 1.9);
      const sun = settle("sun", env.sun || env.sky === "sun" ? 1 : 0.34, 2.6) * (1 - night);
      const wind = settle("wind", clamp(number(env.wind, 0.15)), 2.7);
      const guest = settle("guest", guestGoal, 3.6, 0);
      const lean = settle("lean", guestGoal * guestSide, 3, 0);
      const opening = settle("bloom", action === "bloom" ? 1 : 0, 4.1, 0);
      let dropAge = 8;
      if (state) {
        if (action === "drop" && state.lastAction !== "drop") state.dropAge = 0;
        dropAge = state.dropAge = Math.min(8, number(state.dropAge, 8) + dt);
        state.lastAction = action;
      } else if (action === "drop") {
        dropAge = t % 3.2;
      }
      const release = settle("release", action === "drop" ? 1 : 0, action === "drop" ? 10 : 5, 0);
      const actionShare = release * smooth(0.13, 0.22, dropAge) * (state ? 1 : 1 - smooth(2.5, 3.15, dropAge));
      const shakeTime = Math.max(0, dropAge - 0.14);
      const recoil = release * smooth(0.01, 0.12, dropAge) * Math.sin(shakeTime * 22) * Math.exp(-shakeTime * 5.2);

      const season = stage === "root" ? -0.65 :
        stage === "sprout" ? lerp(-0.53, 0, phase) :
        stage === "fruit" ? 1 + phase :
        stage === "wilt" ? 2 + phase :
        stage === "fall" ? 3 + phase : phase;
      const dry = smooth(2, 3.1, season);
      const leafAge = clamp(0.14 * wear + dry * 0.88);
      const spread = stage === "sprout" ? smooth(0.31, 1, phase) : 1;
      const canopyAlpha = stage === "sprout" ? smooth(0.34, 0.62, phase) : 1;
      const width = lerp(0.37, 1, spread) * lerp(0.94, 1, growth);
      const height = lerp(0.47, 1, spread) * lerp(0.95, 1, growth);
      const gust = wind * (0.58 + 0.42 * Math.sin(beat - 0.6));
      const sway = (0.8 + 6.1 * gust) * Math.sin(beat * 2 + 0.35) +
        2.2 * wind * Math.sin(beat * 5 - 0.7) + lean * 3.8 + 2.8 * recoil;

      function pose(point, moving = true) {
        const [x, y] = point;
        const h = 224 - y;
        const n = h / 131;
        const load = (4.8 * frost + 8.8 * dry) * n + dry * Math.abs(x - 128) * 0.043;
        return [
          128 + (x - 128) * width + (moving ? sway * n * n : 0),
          224 - h * height + load + (moving ? n * Math.sin(beat * 3) * (0.36 + wind * 0.38) : 0)
        ];
      }

      function at(x, y, angle, sx, sy, paint) {
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(sx, sy);
        paint();
        c.restore();
      }
      function alpha(opacity, paint) {
        if (opacity <= 0.001) return;
        c.save();
        c.globalAlpha *= clamp(opacity);
        paint();
        c.restore();
      }
      function fill(p, color) {
        c.fillStyle = color;
        c.fill(p);
      }
      function line(p, color, width) {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke(p);
      }
      function oval(x, y, rx, ry, color, angle = 0) {
        c.beginPath();
        c.ellipse(x, y, rx, ry, angle, 0, turn);
        c.fillStyle = color;
        c.fill();
      }
      function linear(x0, y0, x1, y1, stops) {
        const g = c.createLinearGradient(x0, y0, x1, y1);
        for (const [position, color] of stops) g.addColorStop(position, color);
        return g;
      }
      function radial(x, y, radius, stops) {
        const g = c.createRadialGradient(x, y, 0, x, y, radius);
        for (const [position, color] of stops) g.addColorStop(position, color);
        return g;
      }
      function wash(x, y, radius, color, strength) {
        c.fillStyle = radial(x, y, radius, [
          [0, ink(color, strength)], [0.43, ink(color, strength * 0.53)], [1, ink(color, 0)]
        ]);
        c.fillRect(x - radius, y - radius, radius * 2, radius * 2);
      }
      function plantColor(fresh, spent, dark, dryness = leafAge) {
        return mix(mix(fresh, spent, dryness), dark, night * 0.72);
      }

      function tube(points, startWidth, endWidth, depth, hairs = false) {
        const samples = [];
        for (let i = 0; i < points.length - 1; i++) {
          const p0 = points[Math.max(0, i - 1)];
          const p1 = points[i];
          const p2 = points[i + 1];
          const p3 = points[Math.min(points.length - 1, i + 2)];
          for (let j = 0; j < 5; j++) {
            const u = j / 5;
            const coordinate = k => {
              const m = (p2[k] - p0[k]) * 0.42;
              const n = (p3[k] - p1[k]) * 0.42;
              return (2 * u ** 3 - 3 * u * u + 1) * p1[k] + (u ** 3 - 2 * u * u + u) * m +
                (-2 * u ** 3 + 3 * u * u) * p2[k] + (u ** 3 - u * u) * n;
            };
            samples.push([coordinate(0), coordinate(1)]);
          }
        }
        samples.push(points[points.length - 1]);
        const ridge = new Path2D();
        const shape = new Path2D();
        const shadow = new Path2D();
        const edge = [];
        const fringe = new Path2D();
        for (let i = 0; i < samples.length; i++) {
          const [x, y] = samples[i];
          const before = samples[Math.max(0, i - 1)];
          const after = samples[Math.min(samples.length - 1, i + 1)];
          const dx = after[0] - before[0];
          const dy = after[1] - before[1];
          const d = Math.hypot(dx, dy) || 1;
          const nx = dy / d;
          const ny = -dx / d;
          const w = lerp(startWidth, endWidth, (i / (samples.length - 1)) ** 0.74) * 0.5;
          const method = i === 0 ? "moveTo" : "lineTo";
          shape[method](x + nx * w, y + ny * w);
          ridge[method](x + nx * w * 0.40, y + ny * w * 0.40);
          shadow[method](x - nx * w * 0.55, y - ny * w * 0.55);
          edge.push([x - nx * w, y - ny * w]);
          if (hairs && i > 1 && i < samples.length - 2 && i % 3 === 1) {
            fringe.moveTo(x + nx * w * 0.86, y + ny * w * 0.86);
            fringe.quadraticCurveTo(x + nx * (w + 1.0), y + ny * (w + 1.0), x + nx * (w + 1.65) - dx * 0.11, y + ny * (w + 1.65) - dy * 0.11);
          }
        }
        for (let i = edge.length - 1; i >= 0; i--) shape.lineTo(...edge[i]);
        shape.closePath();
        const stalk = plantColor(mix("#537c42", "#8eaf58", depth), "#a97a48", "#284c47");
        fill(shape, ink(stalk));
        line(shape, ink(plantColor("#264738", "#694635", "#182d36"), 0.93), 0.66);
        line(shadow, ink(plantColor("#275b43", "#754634", "#18323b"), 0.58), Math.max(0.44, startWidth * 0.15));
        line(ridge, ink(plantColor("#d6dd86", "#dfba77", "#729582"), 0.50 + sun * 0.20), Math.max(0.43, startWidth * 0.18));
        if (hairs) line(fringe, ink(plantColor("#c1d594", "#ceaa7e", "#829e96"), 0.73), 0.48);
      }

      function bead(x, y, radius, elongation, reflection) {
        const rx = radius;
        const ry = radius * elongation;
        oval(x + rx * 0.26, y + ry * 0.39, rx * 1.12, ry * 0.84, "rgba(17,45,39,0.28)", -0.29);
        const g = linear(x - rx * 0.54, y - ry, x + rx * 0.56, y + ry, [
          [0, "rgba(244,254,223,0.83)"],
          [0.28, "rgba(152,226,204,0.22)"],
          [0.54, "rgba(35,113,107,0.29)"],
          [0.79, ink(mix("#64beb1", "#e65c4a", reflection), 0.79)],
          [1, ink(mix("#d1fff1", "#ffd382", reflection), 0.95)]
        ]);
        oval(x, y, rx, ry, g, -0.20);
        const lens = new Path2D();
        lens.ellipse(x, y, rx, ry, -0.20, 0, turn);
        line(lens, "rgba(31,82,77,0.54)", Math.max(0.21, rx * 0.19));
        if (reflection > 0.05) {
          c.save();
          c.clip(lens);
          const bentVein = new Path2D();
          bentVein.moveTo(x - rx, y + ry * 0.23);
          bentVein.quadraticCurveTo(x - rx * 0.12, y - ry * 0.8, x + rx * 0.85, y - ry * 0.06);
          line(bentVein, ink("#71382f", reflection * 0.58), rx * 0.29);
          c.restore();
        }
        oval(x - rx * 0.35, y - ry * 0.46, rx * 0.30, ry * 0.18, "rgba(255,255,236,0.95)", -0.47);
        oval(x + rx * 0.34, y + ry * 0.49, rx * 0.18, ry * 0.095, "rgba(246,255,239,0.74)");
      }

      function leaflet(id, depth, lamp, cupped) {
        const salt = grain(id * 83);
        const dryHere = clamp(leafAge * (0.76 + 0.39 * salt));
        const lit = plantColor(mix("#4e9e83", "#c2d779", depth), "#dfab63", "#326273", dryHere);
        const body = plantColor(mix("#257763", "#73a951", depth), "#ad6744", "#204751", dryHere);
        const dark = plantColor(mix("#255751", "#3a7147", depth), "#794638", "#17313d", dryHere);
        const margin = plantColor("#dcebb3", "#e9bc82", "#82ab9d", dryHere);
        fill(blade, linear(17, -17, 27, 17, [
          [0, ink(lit)], [0.37, ink(mix(lit, body, 0.60))],
          [0.57, ink(body)], [1, ink(dark)]
        ]));
        line(blade, ink(mix(dark, "#142c36", 0.44), 0.94), 1.73);
        c.save();
        c.clip(blade);
        fill(bladePlane, linear(23, -2, 35, 14, [
          [0, ink(dark, 0.42)], [0.3, ink(body, 0.21)],
          [0.79, ink(plantColor("#338e7e", "#cd7d58", "#2d5569", dryHere), 0.59)],
          [1, ink(dark, 0.65)]
        ]));
        wash(15, -9, 23, margin, 0.17 + sun * 0.15);
        wash(6, 2, 12, dark, 0.60);
        if (lamp > 0.018) wash(55, 8, 42, "#ffc47b", lamp * 0.72);
        if (wet > 0.02) wash(35, 3, 31, "#67c7ba", wet * 0.21);
        fill(bladeFold, linear(38, -5, 50, 8, [
          [0, ink(dark, 0.87)], [0.47, ink(mix(body, lit, 0.39))], [1, ink(lit, 0.98)]
        ]));
        for (let i = 0; i < leafVeins.length; i++) {
          line(leafVeins[i], ink(i < 3 ? margin : mix(margin, body, 0.32), (i < 3 ? 0.48 : 0.36) + dryHere * 0.10), i % 3 === 0 ? 0.77 : 0.63);
        }
        line(bladeVein, ink(dark, 0.67), 1.95);
        line(bladeHairline, ink(margin, 0.81), 0.94);
        line(bladeRim, ink(margin, 0.63 + 0.21 * sun), 1.02);

        const flecks = id % 3 === 0 || cupped ? 21 : 11;
        for (let i = 0; i < flecks; i++) {
          const seed = id * 1031 + i * 13;
          const x = 7 + 47 * grain(seed + 3);
          const y = -13 + 27 * grain(seed + 6);
          const light = i % 3 === 0;
          const size = 0.29 + 0.50 * grain(seed + 10);
          oval(x, y, size * 1.37, size * 0.61, ink(light ? margin : dark, light ? 0.30 + 0.13 * dryHere : 0.26), -0.27);
        }
        if (dryHere > 0.11) line(dryCreases, ink("#623d33", dryHere * 0.67), 0.78);
        if (frost > 0.025 && (salt > 0.24 || cupped)) {
          alpha(frost * (0.58 + 0.42 * salt), () => {
            line(snowCap, "rgba(62,107,117,0.44)", 2);
            fill(snowCap, linear(24, -17, 31, -4, [
              [0, ink(mix("#fffce9", "#bcd3e7", night))],
              [0.47, ink(mix("#e5f4ee", "#92b6cf", night))],
              [1, ink(mix("#94c2ce", "#4c7f9d", night))]
            ]));
            line(path("M16 -14 Q20 -17 25 -16 M28 -16 Q32 -17 36 -15 M45 -12 Q50 -12 53 -10"), ink("#fbfff5", 0.69 - night * 0.36), 0.80);
            for (let i = 0; i < 4; i++) {
              oval(14 + 10 * i, -11 + 5 * grain(id * 73 + i), 0.70, 0.47, "rgba(255,255,251,0.47)");
            }
          });
        }
        if (wet > 0.02 && salt > 0.38) {
          const u = ((t / 2.4 + salt) % 1 + 1) % 1;
          const travel = u ** 1.85;
          const visibility = smooth(0, 0.16, u) * (1 - smooth(0.84, 1, u));
          alpha(wet * visibility * (1 - frost * 0.74), () => {
            bead(9 + 49 * travel, 2 - 6 * travel ** 2 + 1.4 * Math.sin(travel * turn), 1.25 + travel * 0.81, 0.89 + travel * 0.46, lamp * 0.54);
          });
          if (id % 3 === 0) alpha(wet * 0.69, () => bead(27, -7, 1.45, 1.03, 0));
        }
        if (cupped) {
          const catchLight = guest * (1 - frost * 0.65) * (1 - dry * 0.78);
          const curl = 0.7 + 0.3 * Math.sin(beat * 2 - 1);
          alpha(Math.max(catchLight, wet * 0.49), () => {
            const x = 49 + 3.2 * catchLight + 1.25 * curl;
            bead(x, -3.3 - curl * 0.6, 2.2 + 2.2 * catchLight, 1.17, catchLight * (0.67 + 0.33 * curl));
            line(path("M44 -3 Q49 -3 53 -5"), ink("#ffe3a8", catchLight * 0.72), 0.74);
          });
        }
        c.restore();
      }

      const lamps = [];
      function nearbyLight(x, y) {
        let light = 0;
        for (const lamp of lamps) {
          const reach = Math.max(0, 1 - Math.hypot(x - lamp.x, y - lamp.y) / lamp.radius);
          light = Math.max(light, reach * reach * lamp.power);
        }
        return light * night;
      }

      function drawSpray(spray) {
        const p = pose(spray.at);
        const reach = spray.length * lerp(0.60, 1, spread) * lerp(0.91, 1, growth) * (1 - dry * 0.083);
        const side = Math.cos(spray.angle) < 0 ? -1 : 1;
        const delay = spray.id * 0.71;
        const flutter = (0.019 + 0.064 * gust) * Math.sin(beat * 3 - delay) +
          wind * 0.032 * Math.sin(beat * 7 - delay * 1.7);
        const load = side * (0.108 * frost + dry * (0.10 + 0.13 * grain(spray.id * 211)));
        const lift = side * opening * (0.048 + 0.018 * Math.sin(beat * 2 - delay));
        const angle = spray.angle + flutter + load - lift + 0.082 * recoil;
        const curve = spray.curve + side * (2.6 * frost + 3.1 * dry) +
          Math.sin(beat * 4 - delay) * (0.75 + 1.25 * wind);
        const axisY = u => curve * u * u;
        const bladeTurn = u => Math.atan2(2 * curve * u, reach);
        at(p[0], p[1], angle, 1, 1, () => {
          tube([[0, 0], [reach * 0.30, axisY(0.30)], [reach * 0.58, axisY(0.58)], [reach * 0.76, axisY(0.76)]],
            Math.max(1.5, reach * 0.056), 0.68, spray.depth);
          for (let i = 0; i < leafletPositions.length; i++) {
            if (stage === "fall" && i !== 4 && (spray.id + i * 3) % 7 === 0) {
              const hold = 1 - smooth(0.20 + i * 0.13, 0.46 + i * 0.13, phase);
              if (hold <= 0.001) continue;
              alpha(hold, () => placeLeaf(i));
            } else {
              placeLeaf(i);
            }
          }
        });

        function placeLeaf(i) {
          const [u, inclination, fraction] = leafletPositions[i];
          const key = spray.id * 7 + i + 21;
          const mirror = spray.id % 2 ? 1 : -1;
          const x = u * reach;
          const y = axisY(u);
          const currentAngle = bladeTurn(u) + inclination * mirror +
            (0.024 + wind * 0.075) * Math.sin(beat * 6 - delay - i * 0.68) +
            side * (0.10 * frost + 0.12 * dry) * u;
          const length = reach * fraction * (0.91 + grain(key * 11) * 0.21);
          const thick = 0.88 + grain(key * 41) * 0.29 - dry * 0.15;
          const farX = x + Math.cos(currentAngle) * length * 0.55;
          const farY = y + Math.sin(currentAngle) * length * 0.55;
          const lamplight = nearbyLight(p[0] + farX * Math.cos(angle) - farY * Math.sin(angle), p[1] + farX * Math.sin(angle) + farY * Math.cos(angle));
          const isCup = spray.id === 6 && i === 4;
          at(x, y, currentAngle, length / 60, length / 60 * thick, () => {
            leaflet(key, clamp(spray.depth + (i === 4 ? 0.10 : grain(key * 19) * 0.19 - 0.10)), lamplight, isCup);
          });
        }
      }

      function makeHeads() {
        return clusters.map(cluster => cluster.tips.map(spec => {
          const p = pose(spec.cap);
          const stemEnd = pose(spec.elbow);
          const late = !spec.size;
          const opened = smooth(-0.19 + spec.delay, 0.27 + spec.delay, season + opening * 0.24);
          const set = late ? 0 : smooth(spec.set, spec.set + 0.27, season);
          const red = late ? 0 : smooth(spec.ripe, spec.ripe + 0.38, season);
          const driedFlower = smooth(late ? 1.64 : 2.0, late ? 2.93 : 3.1, season);
          const fadeFlower = late ? lerp(1, spec.id === 10 ? 0.46 : 0.21, driedFlower) : 1 - smooth(0.13, 0.83, set);
          const presence = smooth(0.07, 0.72, opened) * fadeFlower;
          const size = late ? 0 : spec.size * lerp(0.25, 1, smooth(spec.set + 0.04, spec.set + 0.57, season)) *
            lerp(0.84, 1, growth) * lerp(1, 0.95, dry);
          const angle = spec.tilt + (0.037 + gust * 0.095) * Math.sin(beat * 4 - spec.id * 0.83) +
            0.11 * recoil - 0.031 * frost;
          const sx = size / 23;
          const sy = sx * spec.shape * (1 - dry * 0.08);
          const naturalFall = stage === "fall" && spec.fall !== undefined && phase > spec.fall;
          const actionFall = stage !== "fall" && spec.id === 6 ? actionShare : 0;
          const detached = naturalFall ? 1 : actionFall;
          const flight = naturalFall ? clamp((phase - spec.fall) / 0.37) : clamp((dropAge - 0.16) / 0.94);
          if (presence > 0.02) lamps.push({ x: p[0], y: p[1] + 4, radius: 31, power: presence * (1 - driedFlower * 0.70) });
          if (set > 0.05 && detached < 0.99) lamps.push({ x: p[0], y: p[1] + size * 0.83, radius: 36 + size * 0.46, power: set * (1 - detached) * lerp(0.45, 1, red) });
          return { spec, p, stemEnd, opened, set, red, driedFlower, presence, sx, sy, angle, detached, flight };
        }));
      }

      function flowerPetal(scale, folded, faded, flare, index) {
        at(0, 0, 0, scale, 1 - folded * 0.18, () => {
          const saffron = mix("#ffcc47", "#ae7847", faded);
          const honey = mix("#eca329", "#88563e", faded);
          const pearl = mix("#fff5ad", "#ddba80", faded);
          fill(petal, linear(1, 1, 22, -7, [
            [0, ink(honey)], [0.32, ink(mix(saffron, "#ea8e28", 0.26))],
            [0.69, ink(saffron)], [1, ink(pearl)]
          ]));
          line(petal, ink(mix("#8d552c", "#6b4e46", faded), 0.84), 0.95);
          c.save();
          c.clip(petal);
          wash(16, -4, 11, "#fffab8", (0.40 + 0.24 * sun + 0.22 * night) * (1 - faded * 0.75));
          wash(1, 1, 8, "#854333", 0.43 + faded * 0.16);
          if (flare > 0.01) wash(5, 2, 11, "#ffe28d", flare * 0.85);
          fill(petalFold, linear(4, 1, 18, 6, [
            [0, ink(honey, 0.37)], [0.56, ink(mix(saffron, "#de851f", 0.49), 0.81)], [1, ink(pearl, 0.84)]
          ]));
          line(petalVeins, ink(mix(honey, "#946245", faded), 0.55), 0.53);
          line(petalLedge, ink(pearl, 0.90), 0.82);
          for (let j = 0; j < 6; j++) {
            const seed = 127 + index * 59 + j * 17;
            oval(5 + grain(seed) * 15, -5.2 + grain(seed + 5) * 9, 0.42, 0.30, ink(j % 2 ? pearl : honey, 0.53));
          }
          c.restore();
        });
      }

      function renderFlower(head, petalLoss) {
        const { p, spec, opened, driedFlower } = head;
        const budAmount = (1 - smooth(0.10, 0.75, opened)) * (1 - head.set) * (1 - 0.65 * driedFlower);
        alpha(budAmount, () => {
          const scale = lerp(0.45, 0.81, opened) * lerp(0.85, 1.1, spec.flower / 22);
          at(p[0], p[1] + 1.3, head.angle + 0.9, scale, scale, () => {
            fill(bud, linear(-5, -4, 8, 9, [
              [0, ink(plantColor("#c3d180", "#cfad74", "#649486"))],
              [0.5, ink(plantColor("#628e49", "#a4764c", "#366759"))],
              [1, ink(plantColor("#395f42", "#714b3a", "#213d42"))]
            ]));
            line(bud, ink(plantColor("#294c3a", "#6d4734", "#253947")), 1);
            line(budSeams, ink(plantColor("#e2dc83", "#ddb776", "#9ab49a"), 0.82), 0.89);
            oval(7, 3, 2.7 * lerp(0.4, 1, opened), 1.7, ink(mix("#efbf55", "#bf9c5a", driedFlower)), -0.42);
          });
        });
        alpha(head.presence, () => {
          const unit = spec.flower / 25 * lerp(0.58, 1, opened) * lerp(0.83, 1, growth) * lerp(1, 0.76, driedFlower);
          const folded = 1 - opened + 0.30 * driedFlower + 0.12 * frost;
          const yaw = spec.tilt - 0.31 + (0.05 + 0.09 * gust) * Math.sin(beat * 3 - spec.id);
          at(p[0], p[1] + 3.3, yaw, unit, unit * (0.89 + spec.delay * 0.13), () => {
            for (let i = 0; i < 5; i++) {
              const twist = (0.024 + 0.052 * gust) * Math.sin(beat * 5 - i * 0.83 + spec.id);
              const angle = -1.62 + i * turn / 5 + twist + folded * (i % 2 ? 0.14 : -0.07);
              at(0, 0, angle, 1, 1, () => {
                const stretch = lerp(0.51, 1, opened) * (0.91 + 0.14 * grain(spec.id * 35 + i));
                const opacity = i === 1 ? 1 - petalLoss : 1;
                alpha(opacity, () => flowerPetal(stretch, folded, driedFlower, night * (1 - driedFlower), spec.id + i * 19));
              });
            }
            oval(0, 0.7, 7, 5.3, ink(mix("#a86d25", "#735139", driedFlower), 0.76), -0.21);
            oval(-1.3, -1.7, 4.7, 3.6, ink(mix("#e0ae3a", "#96734a", driedFlower)), 0.18);
            fill(pollenCone, linear(-3, -5, 6, 7, [
              [0, ink(mix("#fff0a3", "#c6a070", driedFlower))],
              [0.37, ink(mix("#ffcf45", "#a97841", driedFlower))],
              [0.72, ink(mix("#eea12b", "#926140", driedFlower))],
              [1, ink(mix("#b96f28", "#6a493a", driedFlower))]
            ]));
            line(pollenCone, ink(mix("#a55c24", "#694636", driedFlower), 0.88), 0.77);
            line(pollenSeams, ink(mix("#fff3a2", "#e1b879", driedFlower), 0.84), 0.60);
            oval(8.5, 3.9, 2.5, 2.08, ink(mix("#b56c27", "#705149", driedFlower)), 0.26);
            oval(8.1, 3.5, 1.48, 1.15, ink(mix("#ffe9a1", "#d3ae6c", driedFlower)), -0.19);
            for (let i = 0; i < 9; i++) {
              oval(-4.6 + 10 * grain(spec.id * 61 + i), -4.5 + 8 * grain(spec.id * 61 + i + 19), 0.40, 0.32, ink("#ffe8a1", 0.70 - 0.34 * driedFlower));
            }
          });
        });
      }

      function renderCalyx(seenFromGround = false) {
        for (let i = 0; i < sepals.length; i++) {
          const [shape, vein] = sepals[i];
          const light = plantColor(i < 2 ? "#90bb62" : "#b0c66a", "#c39859", "#679481");
          const medium = plantColor(i === 3 ? "#609148" : "#558749", "#9b6a43", "#365f53");
          const dark = plantColor("#345747", "#6a4939", "#23444a");
          fill(shape, linear(-3, 0, i === 3 ? 10 : 0, i < 2 ? -9 : 16, [
            [0, ink(dark)], [0.45, ink(medium)], [1, ink(light)]
          ]));
          line(shape, ink(mix(dark, "#203838", 0.32), 0.95), 0.92);
          line(vein, ink(light, 0.85), 0.76);
        }
        fill(button, linear(-3, -4, 5, 2, [
          [0, ink(plantColor("#d0d882", "#dcad6b", "#8bad8e"))],
          [0.56, ink(plantColor("#76a456", "#a27d4d", "#588675"))],
          [1, ink(plantColor("#3d6647", "#6b4d3b", "#305052"))]
        ]));
        line(button, ink(plantColor("#365a42", "#674934", "#284045"), 0.82), 0.82);
        if (seenFromGround) {
          oval(0, -3.3, 2.5, 1.6, "#745740", -0.12);
          oval(-0.45, -3.65, 1.45, 0.82, "#d3ad70", -0.16);
        }
      }

      function renderBerry(head, x, y, angle, detached) {
        const { spec, red, sx, sy } = head;
        const ripe = red;
        const warm = mix("#e5ef9b", "#ffc481", ripe);
        const mid = mix("#91c357", "#ed5436", ripe);
        const low = mix("#4e8b4d", "#b62935", ripe);
        const edge = mix("#2d6248", "#70253f", ripe);
        const base = mix("#326049", "#55283c", ripe);
        const dark = mix(base, "#412c3d", dry * 0.53);
        const lampStrength = night * (0.58 + 0.42 * ripe) * (1 - dry * 0.64);

        at(x, y, angle, sx, sy, () => {
          const colorField = c.createRadialGradient(-10, 9, 1.8, 0, 17, 35);
          colorField.addColorStop(0, ink(mix(warm, "#ffe0a2", sun * 0.24)));
          colorField.addColorStop(0.28, ink(mix(mid, warm, 0.45 - dry * 0.22)));
          colorField.addColorStop(0.55, ink(mix(mid, low, night * 0.39 + dry * 0.30)));
          colorField.addColorStop(0.80, ink(low));
          colorField.addColorStop(1, ink(edge));
          fill(berry, colorField);
          line(berry, ink(mix(dark, "#352b3a", 0.42), 0.97), 1.42);
          c.save();
          c.clip(berry);
          wash(4, 30, 27, mix("#375e56", "#731b40", ripe), 0.40 + dry * 0.10);
          wash(19, 31, 14, mix("#91c9a5", "#fc956c", ripe), 0.36 - dry * 0.11);
          wash(-18, 21, 15, mix("#e6ed99", "#ff9c5d", ripe), 0.17 + sun * 0.11);
          for (let i = 0; i < berryRibs.length; i++) {
            const ribbonColor = mix("#43864c", i === 2 ? "#f68049" : "#b64043", ripe);
            fill(berryRibs[i], linear(-8, 1, 4, 41, [
              [0, ink(ribbonColor, 0.28 - ripe * 0.13 + dry * 0.14)],
              [0.56, ink(ribbonColor, 0.14 + dry * 0.06)],
              [1, ink(ribbonColor, 0)]
            ]));
          }
          if (lampStrength > 0.01) {
            wash(-5, 18, 24, mix("#ffd785", "#ffae49", ripe), lampStrength * 0.84);
            wash(-7, 16, 11, "#fff2a7", lampStrength * 0.46);
            wash(14, 30, 13, "#ff8053", lampStrength * 0.20);
          }
          fill(calyxShadow, "transparent");
          fill(calyxShadow, linear(0, 1, 2, 21, [
            [0, ink(dark, 0.81)], [0.35, ink(dark, 0.43)], [1, ink(dark, 0)]
          ]));
          oval(0, 2.6, 8.8, 3.15, ink(dark, 0.56), 0.16);
          fill(glaze, linear(-16, 4, -15, 18, [
            [0, ink("#fff7d8", (0.51 + wet * 0.33 + sun * 0.10) * (1 - dry * 0.68))],
            [0.56, ink("#ffeac1", (0.35 + wet * 0.24) * (1 - dry * 0.69))],
            [1, ink("#ffe6b9", 0)]
          ]));
          line(glazeFilament, ink("#fff5cd", (0.42 + sun * 0.30 + wet * 0.19) * (1 - dry * 0.78)), 0.78);
          line(bellyLight, ink(mix("#c7e1a0", "#ffc096", ripe), 0.46 + lampStrength * 0.15 - dry * 0.13), 0.91);

          const dots = spec.id === 9 ? 53 : 27;
          for (let i = 0; i < dots; i++) {
            const seed = spec.id * 7789 + i * 29;
            const x0 = -21 + 43 * grain(seed + 2);
            const y0 = i % 4 === 0 ? 20 + 23 * grain(seed + 7) : 4 + 26 * grain(seed + 7) ** 1.55;
            const size = 0.30 + 0.64 * grain(seed + 17) ** 2;
            oval(x0, y0, size * 1.13, size * 0.78, ink(i % 3 === 0 ? dark : warm, i % 3 === 0 ? 0.22 + dry * 0.22 : 0.41), -0.38);
          }
          if (dry > 0.02 || wear > 0.17) {
            line(fruitWrinkle, ink(dark, 0.08 * wear + dry * 0.56), 0.92);
          }
          if (!detached && spec.dew) {
            const cycle = (t / 3 + spec.id * 0.23) % 1;
            const u = cycle ** 1.7;
            const alive = smooth(0.03, 0.14, cycle) * (1 - smooth(0.87, 1, cycle));
            alpha(wet * alive * (1 - frost * 0.77), () => {
              bead(lerp(-14, -9, u) + Math.sin(u * Math.PI) * 2, lerp(13, 38, u), 1.1 + u * 0.73, 1 + u * 0.49, ripe * 0.34);
            });
            alpha((0.43 * sun + guest * 0.29) * (1 - wet * 0.51) * (1 - dry), () => {
              bead(12, 10, 1.32, 1.22, ripe * 0.40);
            });
          }
          c.restore();
          renderCalyx(detached);
        });
      }

      function renderFallingBerry(head) {
        if (head.sx <= 0 || head.set < 0.03 || head.detached <= 0.001) return;
        const { spec, flight, sx, sy } = head;
        const u = clamp(flight / 0.68);
        const settleTime = clamp((flight - 0.68) / 0.32);
        const roll = smooth(0, 1, settleTime);
        const side = spec.side || 1;
        const fixed = pose(spec.cap, false);
        const tilt = head.angle * (1 - smooth(0, 0.70, u)) +
          side * (0.26 * Math.sin(u * Math.PI) + roll * 0.34) -
          side * 0.13 * Math.sin(settleTime * turn) * (1 - settleTime);
        const restY = 224 - lowestBerryPoint(tilt, sx, sy) - 0.63 * sy;
        const startY = lerp(head.p[1], fixed[1], smooth(0, 0.5, u));
        const bounce = settleTime < 0.52 ? Math.sin(Math.PI * settleTime / 0.52) * 2.9 : Math.sin(Math.PI * (settleTime - 0.52) / 0.48) * 0.72;
        const x = lerp(head.p[0], fixed[0], smooth(0, 0.53, u)) + side * (9 * u + 6 * roll);
        const y = lerp(startY, restY, u * u) - Math.max(0, bounce);
        alpha(head.detached * smooth(0.01, 0.67, head.set), () => renderBerry(head, x, y, tilt, true));
      }

      function renderLoosePetal(head, opacity, progress, side) {
        if (opacity <= 0.001) return;
        const q = clamp(progress);
        const flutter = Math.sin(q * 12) * (1 - q);
        const unit = head.spec.flower / 29;
        const x = head.p[0] + side * (5 + 19 * q) + 5 * flutter;
        const y = lerp(head.p[1] + 6, 220, q ** 1.56);
        const angle = (1 - q) * (0.46 + side * q * 7 + flutter * 0.6) - side * 0.10;
        const roll = lerp(0.35 + 0.46 * Math.abs(Math.cos(q * 10)), 0.34, smooth(0.81, 1, q));
        alpha(opacity, () => {
          at(x, y, angle, unit, unit * roll, () => flowerPetal(0.91, 0.31, head.driedFlower, night * 0.37, 74));
        });
      }

      function rootThreads(emergence, young) {
        const tips = [
          [-19, 8, -32, 14], [15, 5, 30, 13], [-11, 10, -19, 15],
          [8, 9, 16, 15], [-2, 9, 1, 15], [21, 9, 36, 13]
        ];
        const start = young ? 207.8 : 215.8;
        const k = lerp(0.30, 1, emergence);
        const depth = young ? 1 : 0.43;
        for (let i = 0; i < tips.length; i++) {
          const [kx, ky, ex, ey] = tips[i];
          const root = new Path2D();
          root.moveTo(128 + (i - 2.5) * 1.55, start);
          root.bezierCurveTo(128 + kx * k * 0.41, start + ky * k * 0.73,
            128 + kx * k, start + ky * k * depth, 128 + ex * k, start + ey * k * depth);
          line(root, ink(mix("#664c3a", "#4e4652", night), 0.92), (i === 4 ? 2.8 : 2.0) * k);
          line(root, ink(mix("#cfad7d", "#a78b78", night), 0.92), (i === 4 ? 1.64 : 0.86) * k);
          const twig = new Path2D();
          twig.moveTo(128 + kx * k * 0.78, start + ky * k * depth);
          twig.quadraticCurveTo(128 + kx * k * 0.86, start + (ky + 2) * k * depth,
            128 + (kx + (i % 2 ? 5 : -4)) * k, start + Math.min(15.5, ky + 5.7) * k * depth);
          line(twig, ink(mix("#b38b6d", "#8e7e78", night), 0.87), 0.68 * k);
        }
      }

      function renderYoung(amount, coat) {
        const h = lerp(11, 57, amount);
        const bend = (0.6 + wind * 2.6) * Math.sin(beat * 3 - 0.9) * amount + lean * amount * 1.5;
        const tipY = 222 - h + frost * 3 * amount;
        const center = [128 + bend, tipY];
        rootThreads(lerp(0.34, 1, amount), true);
        tube([[128, 221], [126.5, 213], [132 + bend * 0.4, lerp(208, 194, amount)], center], 4.1, 1.22, 0.5, true);

        alpha(coat, () => {
          const split = smooth(0.02, 0.6, amount);
          const leftCoat = path("M1 -8 C-5 -15 -15 -12 -17 -4 C-20 4 -13 10 -5 11 Q-1 10 -3 6 Q-8 2 -4 -1 Q1 -3 1 -8Z");
          const rightCoat = path("M0 -8 C5 -13 13 -11 15 -4 C18 3 13 10 5 10 Q1 8 3 4 Q7 2 3 -2 Q0 -4 0 -8Z");
          at(128, 208, -0.16, 0.78, 0.78, () => {
            oval(0, 1, 10, 8, "#6e5847");
            at(-split * 4, 0, -split * 0.27, 1, 1, () => {
              fill(leftCoat, linear(-12, -9, -3, 9, [
                [0, ink(mix("#f5e1a8", "#cbb699", night))], [0.48, "#d4aa73"], [1, "#956749"]
              ]));
              line(leftCoat, "#7f573e", 1.0);
              line(path("M-15 -1 Q-14 -8 -8 -9 M-13 4 Q-13 8 -8 9 M-8 -8 Q-12 -3 -10 2"), "#f5d8a0", 0.82);
            });
            at(split * 4, 1, split * 0.36, 1, 1, () => {
              fill(rightCoat, linear(3, -10, 10, 10, [
                [0, ink(mix("#f1db9d", "#c6ae8d", night))], [0.53, "#cda273"], [1, "#9c6d4c"]
              ]));
              line(rightCoat, "#795840", 1);
              line(path("M4 -8 Q12 -8 13 -3 M6 7 Q11 6 13 2"), "#eed1a1", 0.85);
            });
          });
        });

        for (let i = 0; i < 2; i++) {
          const left = i === 0;
          const side = left ? -1 : 1;
          const extent = lerp(left ? 10 : 5, left ? 42 : 35, smooth(0.02, 0.81, amount)) / 60;
          const angle = left ? 3.12 + lerp(0.67, 0.31, amount) : lerp(-1.04, -0.32, amount);
          at(center[0], center[1] + (i ? -1.2 : 0.7), angle + bend * 0.034 + side * frost * 0.13, extent, extent, () => {
            const light = plantColor("#d4e584", "#d9b76d", "#78a69c", 0);
            const shade = plantColor("#438e62", "#ab8b50", "#3d746c", 0);
            fill(cotyledon, linear(15, -15, 35, 15, [[0, ink(light)], [0.49, ink(mix(light, shade, 0.55))], [1, ink(shade)]]));
            line(cotyledon, ink(mix(shade, "#24483f", 0.58)), 1.7);
            fill(cotyledonFold, ink(shade, 0.36));
            line(path("M3 0 Q31 5 57 -7 M21 0 Q26 -8 34 -13 M34 0 Q36 5 44 6 M40 -1 Q47 -4 51 -8"), ink(light, 0.78), 1.0);
            line(path("M19 -11 Q25 -17 34 -17 Q41 -16 46 -13"), ink(light, 0.93), 1.3);
            if (wet > 0.02) alpha(wet, () => bead(43, -4, 2.6, 1.04, 0));
            if (frost > 0.02) {
              fill(path("M17 -12 Q21 -17 29 -17 Q33 -20 39 -17 Q45 -17 47 -12 Q45 -9 39 -11 Q34 -9 30 -12 Q25 -10 17 -12Z"), ink(mix("#f1f8e8", "#a8ccd9", night), frost * 0.91));
            }
          });
        }
        const trueLeaf = smooth(0.38, 0.85, amount);
        alpha(trueLeaf, () => {
          const tip = [center[0] + 4, center[1] - lerp(3, 19, trueLeaf)];
          tube([center, [center[0] + 1, center[1] - 6], tip], 2.3, 0.94, 0.65);
          at(tip[0], tip[1] + 1, -2.67 + bend * 0.029, 0.26 + trueLeaf * 0.16, 0.25 + trueLeaf * 0.17, () => leaflet(12, 0.85, 0, false));
          at(tip[0], tip[1], -0.57 + bend * 0.027, 0.28 + trueLeaf * 0.21, 0.29 + trueLeaf * 0.20, () => leaflet(17, 0.74, 0, false));
          at(tip[0], tip[1] + 1, -1.41, 0.24 + trueLeaf * 0.18, 0.27 + trueLeaf * 0.15, () => leaflet(19, 0.95, 0, false));
        });
      }

      function crown() {
        const bark = plantColor("#7f9159", "#9c7950", "#4e655d");
        const collar = path("M122 222.2 Q123 219.8 125.1 217.4 L125.8 213.5 Q128.4 214.2 131.8 213.2 L132.7 218.1 Q135.5 220.6 136.2 222.4 Q133.9 223.5 130.6 223.1 L128.3 222.7 Q124.4 224.1 122 222.2Z");
        fill(collar, linear(125, 214, 133, 224, [[0, ink(mix(bark, "#d0be79", 0.48))], [0.59, ink(bark)], [1, ink(mix(bark, "#604536", 0.68))]]));
        line(collar, ink("#493f35", 0.80), 0.64);
        line(path("M124 221 Q128 219 127 215 M131 219 Q132 221 134 222"), ink(mix("#daca8c", "#9c9d7b", night), 0.68), 0.61);
      }

      c.save();
      try {
        c.lineCap = "round";
        c.lineJoin = "round";
        if (stage === "root") {
          renderYoung(lerp(0.02, 0.31, smooth(0, 1, phase)), 1);
          return;
        }

        if (stage === "sprout") {
          const young = lerp(0.31, 1, smooth(0, 0.71, phase));
          alpha(1 - smooth(0.61, 0.96, phase), () => renderYoung(young, 1 - smooth(0.09, 0.44, phase)));
        }

        alpha(canopyAlpha, () => {
          const heads = makeHeads();
          rootThreads(0.74 + 0.24 * dry, false);
          for (const [points, startWidth, endWidth, depth] of vines) {
            tube(points.map(p => pose(p)), startWidth * width, endWidth, depth, true);
          }
          tube(mainVine.map(p => pose(p)), 8.5 * width, 1.34, 0.49, true);
          crown();
          for (let i = 0; i < 11; i++) drawSpray(sprays[i]);

          const clusterOrder = [3, 0, 1, 2];
          for (const i of clusterOrder) {
            const cluster = clusters[i];
            tube(cluster.branch.map(p => pose(p)), (i === 2 ? 3.55 : 2.95) * width, 1.29, 0.67, true);
            for (const head of heads[i]) {
              const anchor = pose(cluster.branch[cluster.branch.length - 1]);
              const connection = [head.p[0], head.p[1] + 1.8 * (1 - head.set)];
              tube([anchor, head.stemEnd, connection], 1.8 + head.set * 0.9, 0.83 + head.set * 0.45, 0.76);
            }
            for (const head of heads[i]) {
              const flowerDrop = head.spec.id === 9 && head.presence > 0.1 ? actionShare : 0;
              renderFlower(head, flowerDrop);
              const present = smooth(0.01, 0.67, head.set) * (1 - head.detached);
              alpha(present, () => renderBerry(head, head.p[0], head.p[1], head.angle, false));
              if (head.detached > 0.01 && head.set > 0.17) {
                alpha(head.detached, () => {
                  oval(head.p[0], head.p[1], 2.0, 1.37, ink(plantColor("#b8c884", "#c7a477", "#819b87")), 0.23);
                  oval(head.p[0] + 0.22, head.p[1] - 0.08, 0.87, 0.54, "#795c43", 0.24);
                });
              }
            }
          }

          drawSpray(sprays[11]);
          drawSpray(sprays[12]);

          for (const group of heads) {
            for (const head of group) {
              renderFallingBerry(head);
              if (head.spec.dew && wet > 0.02 && frost < 0.98 && head.detached < 0.99 && head.set > 0.5) {
                const u = (t / 4 + head.spec.id * 0.31) % 1;
                const releaseAt = 0.79;
                const q = clamp((u - releaseAt) / (1 - releaseAt));
                const sprout = smooth(0.54, 0.78, u);
                const visibility = sprout * (1 - smooth(0.71, 1, q));
                const bottom = lowestBerryPoint(head.angle, head.sx, head.sy);
                const x = head.p[0] - Math.sin(head.angle) * 42 * head.sy + wind * q * 2;
                const y = head.p[1] + bottom + 0.7 + 12 * q * q;
                alpha(wet * (1 - frost) * visibility * (1 - head.detached) * (1 - smooth(219, 223, y)), () => {
                  bead(x, y, (0.73 + sprout * 0.47) * lerp(0.8, 1, head.sx), 1 + sprout * 0.47, head.red * 0.47);
                });
              }
            }
          }

          const heroFlower = heads[2][2];
          if (stage !== "fall") {
            renderLoosePetal(heroFlower, actionShare * heroFlower.presence, clamp((dropAge - 0.18) / 0.88), 1);
          } else {
            const lastFlower = heads[3][0];
            const flutter = clamp((phase - 0.13) / 0.62);
            renderLoosePetal(lastFlower, smooth(0.13, 0.27, phase) * 0.93, flutter, -1);
          }
        });
      } finally {
        c.restore();
      }
    };
  })()
});
