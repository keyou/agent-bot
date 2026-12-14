Kaka.define({
  type: "object",
  name: "牧草晾架",
  use: "harvest",

  draw: (() => {
    // 溪边的木匠用旧船肋做支架，用一幅退役的青帆挡雨。
    const TAU = Math.PI * 2;
    const clamp = (v, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, v));
    const num = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
    const smooth = v => {
      v = clamp(v);
      return v * v * (3 - 2 * v);
    };
    const noise = i => {
      const x = Math.sin(83.79 + i * 173.13) * 41359.578;
      return x - Math.floor(x);
    };

    const paths = new Map();
    function path(d) {
      if (!paths.has(d)) paths.set(d, new Path2D(d));
      return paths.get(d);
    }

    const legShape = "M-8 0 C-3 -2 5 -2 9 2 C11 14 7 29 9 44 C11 62 6 76 8 91 C10 113 6 125 9 148 C9 158 12 163 11 170 C7 173 0 174 -5 173 C-9 172 -11 170 -11 167 C-11 157 -8 148 -9 136 C-11 115 -7 105 -9 84 C-10 65 -7 52 -9 36 C-11 21 -10 9 -8 0Z";
    const beamShape = "M34 44 C33 36 42 32 53 33 C81 33 98 30 122 29 C149 27 174 25 198 24 C210 24 222 19 228 24 C233 28 230 35 225 40 C222 43 215 44 209 45 C193 47 175 48 154 50 C132 53 110 53 85 55 C64 54 52 59 42 57 C35 57 32 51 34 44Z";
    const basketBody = "M132 198 C144 200 177 194 195 195 C194 205 191 213 185 218 C178 223 160 225 149 222 C139 220 134 213 132 198Z";
    const basketRim = "M132 198 C134 192 147 190 162 189 C178 187 193 190 195 195 C198 202 182 208 162 209 C148 209 135 205 132 198Z";

    const bundles = [
      {
        anchor: [76, 56, 26, 0.88, 0.12],
        mass: "M-4 -10 L2 -13 5 -7 C4 8 10 17 11 25 C13 34 18 44 19 53 L23 66 Q17 64 13 57 C11 63 12 68 15 76 C8 73 3 65 1 59 L1 78 Q-6 70 -10 61 L-15 72 Q-18 63 -15 55 L-23 60 Q-21 49 -16 38 C-12 27 -10 20 -7 11 Q-5 2 -4 -10Z",
        fold: "M-1 2 C-3 29 -11 38 -9 57 L-15 67 C-17 48 -13 32 -7 16Z M4 8 C5 31 12 40 15 53 Q9 51 5 44 Q4 59 8 66 C0 58 -2 43 0 31Z",
        blades: [[-3,7,-25,51,3.2,-5], [3,12,19,56,2.9,5], [-4,17,-16,70,3.6,-4],
          [1,4,10,65,3.7,4], [-1,12,-4,77,4.0,-3], [4,20,24,64,3.2,5], [-5,20,-24,58,2.6,-3]],
        ears: [[-18,44,0.30,16,1], [12,43,-0.24,22,0], [-10,48,0.17,24,0],
          [5,56,0.06,19,1], [18,49,-0.39,19,0]]
      },
      {
        anchor: [123, 53, 23, 1.10, -0.015],
        mass: "M-5 -12 L-1 -10 2 -15 6 -11 C5 4 7 13 12 24 C17 35 18 42 22 50 Q26 58 27 66 C22 62 19 56 15 55 C16 67 12 68 16 82 Q8 76 4 63 C2 68 1 82 -2 89 C-6 82 -8 70 -9 63 Q-12 72 -18 76 L-16 57 Q-22 62 -26 65 C-22 51 -21 43 -15 32 C-11 22 -6 7 -5 -12Z",
        fold: "M-2 1 C-7 21 -6 36 -14 50 Q-15 60 -17 65 C-8 57 -4 45 -3 37 C2 57 -4 71 -2 83 Q4 70 5 56 C14 62 15 69 15 74 C19 58 8 37 7 29 Q5 16 1 7Z",
        blades: [[0,10,-26,58,3.8,-6], [3,13,22,64,3.5,5], [-1,7,-15,76,4.1,-5],
          [1,10,11,78,4.5,4], [-3,14,-8,81,3.5,-3], [2,22,26,55,3.1,5],
          [-5,17,-22,68,3.2,-4], [2,32,1,84,3.3,1]],
        ears: [[-16,50,0.29,20,0], [17,49,-0.32,23,1], [-5,59,0.19,24,1],
          [4,56,-0.12,26,0], [13,36,-0.29,21,0]]
      },
      {
        anchor: [172, 50, 33, 0.95, -0.13],
        mass: "M-5 -11 L-2 -8 1 -13 5 -10 Q4 4 10 19 C13 28 17 32 20 47 L25 63 Q18 61 15 53 C13 64 16 69 18 74 Q10 71 5 61 L2 78 C-5 72 -6 64 -7 57 Q-12 66 -17 68 C-16 59 -14 54 -14 48 L-24 56 C-23 43 -15 34 -11 25 C-8 18 -4 2 -5 -11Z",
        fold: "M-4 4 C-7 26 -14 35 -15 53 Q-10 45 -4 36 C-6 55 -4 66 1 73 C0 55 8 53 6 41 Q13 50 17 56 C15 37 8 25 4 16Z",
        blades: [[-3,9,-24,52,3.5,-5], [3,13,18,62,3.7,5], [-2,8,-12,66,3.7,-4],
          [1,3,10,64,3.4,4], [-4,19,-20,60,2.6,-3], [5,25,24,57,3.3,6], [0,23,3,75,3.1,-2]],
        ears: [[-13,40,0.24,20,1], [11,47,-0.25,22,0], [-6,52,0.12,19,0],
          [2,57,-0.05,21,0], [19,48,-0.27,18,1]]
      }
    ];

    const grain = Array.from({ length: 17 }, (_, i) => {
      const x = -9 + i * 1.1;
      const y = 6 + noise(i + 9) * 139;
      const l = 20 + noise(i + 43) * 47;
      const k = noise(i + 89) * 4 - 2;
      return path(`M${x} ${y} C${x + k} ${y + l * 0.25} ${x - k} ${y + l * 0.69} ${x + k} ${y + l}`);
    });

    const wickerRows = Array.from({ length: 7 }, (_, i) => {
      const p = new Path2D();
      const y = 200 + i * 3.1;
      p.moveTo(130, y - 2.4);
      p.bezierCurveTo(144, y + 8.1, 176, y + 6.7, 197, y - 3.4);
      return p;
    });

    const colors = new Map();
    function rgb(hex) {
      if (!colors.has(hex)) {
        const n = parseInt(hex.slice(1), 16);
        colors.set(hex, [n >> 16, (n >> 8) & 255, n & 255]);
      }
      return colors.get(hex);
    }

    return function draw(c, env = {}, r = {}, a) {
      const t = clamp(num(r.time), -1e8, 1e8);
      const state = a && a.state;
      const previous = state ? num(state.hayRackTick, t) : t;
      const dt = clamp(Math.max(t - previous, num(a && a.dt)), 0, 0.085);
      if (state) state.hayRackTick = t;

      function approach(key, target, rate) {
        if (!state) return target;
        let entry = state[key];
        if (!entry || t < previous) {
          entry = state[key] = { value: target, speed: 0 };
        }
        const error = entry.value - target;
        const velocity = entry.speed + rate * error;
        const decay = Math.exp(-rate * dt);
        entry.value = target + (error + velocity * dt) * decay;
        entry.speed = (entry.speed - rate * velocity * dt) * decay;
        return clamp(entry.value);
      }

      const raining = Boolean(env.rain || env.sky === "rain");
      const snowing = Boolean(env.snow || env.sky === "snow");
      const sunny = !raining && !snowing && Boolean(env.sun || env.sky === "sun" || !env.sky);
      const rain = approach("hayRackRain", raining ? 1 : 0, 3.25);
      const snow = approach("hayRackSnow", snowing ? 1 : 0, 1.85);
      const cover = approach("hayRackCover", raining || snowing ? 1 : 0, raining || snowing ? 2.8 : 1.78);
      const night = approach("hayRackNight", env.night ? 1 : 0, 2.6);
      const direct = approach("hayRackSun", sunny ? 1 : 0, 2.1);
      const wind = approach("hayRackWind", clamp(num(env.wind)), 3.25);
      const working = approach("hayRackUse", r.action === "use" ? 1 : 0, r.action === "use" ? 4.3 : 2.16);
      const age = r.stage === "worn" ? 0.82 : r.stage === "used" ? 0.42 : 0.026;
      const wear = approach("hayRackWear", clamp(age + clamp(num(r.wear)) * 0.17), 2.5);
      const dryGoal = clamp(0.43 + 0.37 * direct * (1 - night) + 0.13 * working * direct - 0.22 * rain - 0.10 * snow);
      const dry = approach("hayRackDry", dryGoal, 0.83);
      const dist = num(env.kakaDistance, Number.isFinite(env.kakaDx) || Number.isFinite(env.kakaDy)
        ? Math.hypot(num(env.kakaDx), num(env.kakaDy)) : 37);
      const guest = approach("hayRackGuest", env.kakaPresent || env.hover ? smooth((113 - dist) / 76) : 0, 4.7);
      const heat = night * (0.90 + 0.06 * Math.sin(t * 3.2) + 0.026 * Math.sin(t * 6.3 + 0.3));

      const rgba = (red, green, blue, alpha) => `rgba(${red},${green},${blue},${clamp(alpha)})`;
      function shade(base, other = base, blend = 0, dim = 0.49, extra = 0) {
        const a = rgb(base);
        const b = rgb(other);
        const darkness = clamp(night * dim + extra);
        const d = [24, 29, 48];
        const value = i => Math.round((a[i] + (b[i] - a[i]) * blend) * (1 - darkness) + d[i] * darkness);
        return `rgb(${value(0)},${value(1)},${value(2)})`;
      }
      const wood = (tan, old, depth = 0) => shade(tan, old, wear * 0.79, 0.47, depth + rain * 0.11);
      const hay = (green, gold, dim = 0.41) => shade(green, gold, dry, dim, rain * (1 - cover) * 0.12);
      const tint = (color, dim = 0.47) => shade(color, color, 0, dim);

      function lin(x1, y1, x2, y2, ...stops) {
        const g = c.createLinearGradient(x1, y1, x2, y2);
        for (const [u, color] of stops) g.addColorStop(u, color);
        return g;
      }
      function halo(x, y, radius, red, green, blue, alpha) {
        const g = c.createRadialGradient(x, y, 0, x, y, radius);
        g.addColorStop(0, rgba(red, green, blue, alpha));
        g.addColorStop(0.44, rgba(red, green, blue, alpha * 0.44));
        g.addColorStop(1, rgba(red, green, blue, 0));
        return g;
      }
      function paint(shape, fill, outline, width = 1) {
        const p = typeof shape === "string" ? path(shape) : shape;
        if (fill) {
          c.fillStyle = fill;
          c.fill(p);
        }
        if (outline) {
          c.strokeStyle = outline;
          c.lineWidth = width;
          c.stroke(p);
        }
      }
      function oval(x, y, rx, ry, color, rotation = 0) {
        c.beginPath();
        c.ellipse(x, y, rx, ry, rotation, 0, TAU);
        c.fillStyle = color;
        c.fill();
      }
      const line = (shape, color, width) => paint(shape, null, color, width);

      function leg(x, y, footX, footY, width, rear, right) {
        c.save();
        c.transform(width, 0, (footX - x) / 174, (footY - y) / 174, x, y);
        const depth = rear ? 0.19 : 0;
        paint(legShape, lin(-12, 0, 12, 0,
          [0, wood("#825441", "#615548", depth)], [0.24, wood("#edb77d", "#b9ad93", depth)],
          [0.46, wood("#bf8457", "#988475", depth)], [0.72, wood("#9a5940", "#756759", depth)],
          [1, wood("#5d3740", "#4e4947", depth)]), tint("#48333a", 0.28), 1.25);
        c.clip(path(legShape));
        paint("M-12 2 L-5 2 C-4 18 -9 26 -5 46 C-3 67 -8 79 -5 102 C-4 124 -8 137 -5 151 L-7 174 L-13 174Z",
          rgba(255, 218, 159, (0.13 + direct * 0.12) * (1 - night * 0.57)));
        paint("M4 0 C3 17 3 27 6 44 C7 69 2 86 5 108 C7 129 3 149 8 174 L13 175 L13 0Z",
          rgba(65, 40, 42, 0.24));
        c.fillStyle = lin(0, 0, 0, 40,
          [0, rgba(42, 28, 37, 0.72)], [0.41, rgba(59, 30, 34, 0.48)], [1, rgba(50, 30, 37, 0)]);
        c.fillRect(-13, 0, 27, 41);
        c.fillStyle = lin(0, 108, 0, 174,
          [0, rgba(66, 85, 75, 0)], [0.60, rgba(74, 94, 83, 0.20 + wear * 0.23)],
          [1, rgba(45, 60, 56, 0.52 + 0.13 * rain)]);
        c.fillRect(-13, 106, 28, 68);
        for (let i = 0; i < grain.length; i++) {
          line(grain[i], i % 3 === 0
            ? rgba(249, 222, 173, (0.14 + 0.11 * wear) * (1 - night * 0.46))
            : rgba(69, 41, 38, 0.25 + wear * 0.12), i % 4 === 0 ? 0.79 : 0.49);
        }

        c.save();
        c.translate(rear ? 1.9 : -1.5, rear ? 119 : 62);
        paint("M0 -11 C3 -6 5 -3 2 2 L0 11 C-1 6 -4 5 -4 0 C-4 -3 -1 -7 0 -11Z", rgba(87, 49, 42, 0.5));
        line("M-2 -9 C-7 -2 -5 6 -2 11 M1 -12 C7 -6 5 3 2 11", rgba(92, 49, 42, 0.43), 0.65);
        line("M-1 -5 Q-4 0 -1 5", rgba(245, 202, 151, 0.46 * (1 - night * 0.49)), 0.64);
        c.restore();

        line("M-10 166 Q-4 165 -1 168 T12 166 M-8 170 Q-3 169 1 171 T9 170",
          rgba(36, 44, 43, 0.55), 0.74);
        if (wear > 0.15) {
          c.save();
          c.globalAlpha *= smooth((wear - 0.12) / 0.63);
          line("M-7 169 L-5 155 -6 147 -3 139 -4 130 M4 173 L3 161 5 153 5 147 M8 101 L6 96 7 84",
            tint("#51433f"), 0.78);
          line("M-4 153 L-3 147 -2 139 M4 162 L6 154 M-7 132 L-6 125", tint("#bcad91"), 0.60);
          for (let i = 0; i < 15; i++) {
            const u = noise(i + 103);
            c.fillStyle = i % 3 === 0 ? rgba(172, 178, 128, 0.45) : rgba(48, 73, 62, 0.50);
            c.fillRect(-10 + 20 * u, 147 + 23 * noise(i + 148), 0.6 + u * 1.0, 1 + u * 2.1);
          }
          c.restore();
        }
        if (rain > 0.006) {
          line("M-5 21 Q-5 35 -4 43 M-4 82 C-5 93 -6 103 -4 109 M-5 133 Q-4 143 -4 147",
            rgba(214, 229, 223, rain * (rear ? 0.23 : 0.44)), 0.78);
        }
        if (right && heat > 0.004) {
          c.fillStyle = halo(8, 37, 32, 255, 174, 96, heat * (rear ? 0.45 : 0.29));
          c.fillRect(-13, 5, 27, 67);
        }
        if (right && !rear) {
          c.fillStyle = halo(-4, 155, 25, 27, 25, 34, 0.47);
          c.fillRect(-13, 127, 25, 46);
        }
        c.restore();
      }

      function peg(x, y, size) {
        oval(x + 0.35, y + 0.65, size + 0.7, size * 0.77 + 0.52, rgba(50, 33, 36, 0.59), -0.27);
        oval(x, y, size, size * 0.78, wood("#c99865", "#a4977c", 0.06), -0.27);
        oval(x - 0.41, y - 0.46, size * 0.61, size * 0.43, wood("#e5bc8c", "#c1b69d", 0.04), -0.27);
      }

      function brace(x, y, x2, y2) {
        c.save();
        c.translate(x, y);
        c.rotate(Math.atan2(y2 - y, x2 - x));
        c.scale(Math.hypot(x2 - x, y2 - y) / 35, 1);
        paint("M-2 -4 C7 -5 18 -4 35 -5 L37 0 C27 4 12 3 -1 5Z",
          lin(0, -5, 0, 5, [0, wood("#c69b6b", "#a69a82", 0.09)], [0.41, wood("#ad754d", "#887969", 0.11)],
            [1, wood("#754b3d", "#60544f", 0.13)]), tint("#51393c"), 1);
        line("M3 -2 Q20 -3 32 -2 M8 2 Q15 0 24 0", rgba(59, 39, 37, 0.39), 0.61);
        c.restore();
      }

      function beam() {
        paint(beamShape, lin(108, 23, 114, 58,
          [0, wood("#efc48e", "#c2b99f")], [0.31, wood("#d9a36a", "#aa9b82")],
          [0.59, wood("#ba7a50", "#8f7a6d")], [0.84, wood("#895640", "#6f5e55")],
          [1, wood("#613e3c", "#52464a")]), tint("#4d3338"), 1.37);
        c.save();
        c.clip(path(beamShape));
        paint("M31 39 C53 34 75 35 100 32 C120 30 141 32 165 28 C191 24 215 26 232 22 L231 31 C212 33 197 31 183 33 C161 34 141 35 127 36 C105 36 91 40 73 38 C58 37 41 42 31 43Z",
          rgba(255, 226, 173, (0.24 + direct * 0.18) * (1 - night * 0.57)));
        paint("M29 50 C54 50 71 44 95 47 C117 47 146 42 165 43 C188 43 214 37 233 33 L233 58 L29 63Z",
          rgba(69, 42, 47, 0.22 + cover * 0.14));
        line("M51 47 C66 43 79 47 97 44 S124 40 140 41 M102 50 C121 47 139 48 153 45 S174 46 190 42 M191 34 Q210 33 227 29",
          rgba(73, 43, 39, 0.50), 0.74);
        line("M72 38 C91 37 93 36 108 35 S127 34 143 31 M155 35 C169 31 179 33 194 30 M55 51 Q68 48 81 49",
          rgba(255, 221, 173, (0.42 + rain * 0.14) * (1 - night * 0.54)), 0.72);
        oval(149, 39, 8.1, 1.9, rgba(94, 55, 45, 0.39), -0.12);
        line("M137 41 C142 37 147 36 153 37 Q160 39 167 35 M143 40 Q148 42 155 38",
          rgba(87, 46, 41, 0.58), 0.64);
        line("M146 38.8 Q150 37 153 38", rgba(251, 213, 164, 0.51), 0.54);

        if (wear > 0.15) {
          c.save();
          c.globalAlpha *= smooth((wear - 0.12) / 0.66);
          line("M225 31 L215 33 210 32 202 34 193 34 M224 38 L219 40 212 40 207 42 M117 35 L111 36 108 35 M67 45 L57 47",
            tint("#62473f"), 0.81);
          line("M223 30 L215 32 210 31 202 33 M216 41 L208 42 M116 34 L111 35",
            tint("#cebf9f"), 0.63);
          c.restore();
        }
        if (heat > 0.004) {
          c.fillStyle = halo(209, 47, 28, 255, 172, 96, heat * 0.32);
          c.fillRect(179, 19, 54, 30);
        }
        c.restore();

        paint("M37 36 C31 37 27 44 29 51 C31 58 37 60 44 57 C50 55 50 46 48 41 C46 36 42 34 37 36Z",
          lin(30, 35, 47, 59, [0, wood("#f1c894", "#c5b9a2")],
            [0.46, wood("#d99e67", "#ae9b82")], [1, wood("#965d40", "#765f57")]), tint("#684837"), 1.05);
        line("M36 39 C31 41 31 50 34 54 C38 58 45 54 46 49 C47 44 44 37 40 39 C35 39 33 44 35 49 C37 53 41 52 43 48 C44 44 41 41 38 43 C36 45 37 49 40 48 Q42 47 40 45",
          rgba(112, 65, 44, 0.63), 0.72);
        line("M33 41 Q29 48 33 51 M37 55 Q42 56 45 52 M45 54 L42 50 40 46",
          rgba(100, 57, 40, 0.51 + wear * 0.13), 0.75);
        line("M33 42 Q31 46 32 49 M37 54 Q42 55 44 51",
          rgba(255, 231, 185, 0.64 * (1 - night * 0.55)), 0.66);
      }

      function roofPoint(u, depth, extra = 0) {
        const d = Math.abs(depth);
        const middle = Math.sin(Math.PI * u);
        const ripple = Math.sin(t * 2.8 + u * 6.1) * (0.54 + wind * 1.34);
        return [
          45 + 174 * u - depth * (depth > 0 ? 22 : 23) + d * d * middle * ripple * 0.34,
          32 - 10.9 * u - 2.2 * middle + (depth >= 0 ? d * (19.5 + 7.1 * d) : d * (9.4 + 2 * d)) +
            middle * d * d * (ripple + snow * 3.5) + extra
        ];
      }

      function trace(p, points, move) {
        const first = points[0];
        if (move) p.moveTo(first[0], first[1]);
        else p.lineTo(first[0], first[1]);
        for (let i = 0; i < points.length - 1; i++) {
          const a = points[Math.max(0, i - 1)];
          const b = points[i];
          const d = points[i + 1];
          const e = points[Math.min(i + 2, points.length - 1)];
          p.bezierCurveTo(b[0] + (d[0] - a[0]) / 6, b[1] + (d[1] - a[1]) / 6,
            d[0] - (e[0] - b[0]) / 6, d[1] - (e[1] - b[1]) / 6, d[0], d[1]);
        }
      }

      function roofRow(u0, u1, depth, sag = 0, count = 15) {
        const points = [];
        for (let i = 0; i <= count; i++) {
          const u = u0 + (u1 - u0) * i / count;
          points.push(roofPoint(u, typeof depth === "function" ? depth(u) : depth,
            sag * (0.79 - 0.39 * Math.cos(u * TAU * 5)) * Math.sin(u * Math.PI)));
        }
        return points;
      }

      function strip(top, bottom) {
        const p = new Path2D();
        trace(p, top, true);
        trace(p, bottom.slice().reverse(), false);
        p.closePath();
        return p;
      }

      function strokeRow(points, color, width) {
        const p = new Path2D();
        trace(p, points, true);
        line(p, color, width);
      }

      function rearCloth() {
        if (cover < 0.014) return;
        const depth = -0.83 * cover;
        const far = roofRow(0, 1, depth, 0.8 * cover);
        paint(strip(roofRow(0, 1, 0), far), lin(129, 20, 137, 41,
          [0, tint("#7eacaf")], [0.47, tint("#537d89")], [1, tint("#34545f")]), tint("#2d4c55"), 1.13);
        strokeRow(far, rgba(139, 189, 187, (0.37 + rain * 0.16) * (1 - night * 0.48)), 0.78);
      }

      function awningSpars() {
        if (cover < 0.026) return;
        for (const [u, x, y] of [[0.073, 54, 47], [0.937, 198, 37]]) {
          const p = roofPoint(u, cover, 1.1 * cover);
          const bar = new Path2D();
          bar.moveTo(x, y);
          bar.quadraticCurveTo((x + p[0]) / 2 + 1.0, (y + p[1]) / 2 + 2.8, p[0], p[1]);
          line(bar, tint("#363b3e"), 3.7);
          line(bar, wood("#c7a071", "#8e8e7f", 0.08), 1.9);
          peg(x, y, 1.77);
        }
      }

      function awning() {
        if (cover > 0.014) {
          const top = roofRow(0, 1, 0);
          const edge = roofRow(0, 1, cover, 2.5 * cover, 30);
          const face = strip(top, edge);
          paint(face, lin(128, 26, 133, 26 + 29 * cover,
            [0, shade("#759fa2", "#8eb0ab", wear * 0.37, 0.44, rain * 0.04)],
            [0.36, shade("#56878e", "#759598", wear * 0.43, 0.49, rain * 0.09)],
            [0.77, shade("#36707b", "#56787e", wear * 0.48, 0.47, rain * 0.15)],
            [1, tint("#2b5665")]), tint("#294858", 0.31), 1.23);
          c.save();
          c.clip(face);
          for (let i = 0; i < 5; i++) {
            const u = i / 5;
            const hemDepth = cover * (0.71 + 0.10 * noise(i + 273));
            const rib = strip(roofRow(u + 0.06, u + 0.195, cover * 0.12, 0, 4),
              roofRow(u + 0.019, u + 0.165, hemDepth, 0, 4));
            paint(rib, lin(0, 26, 4, 52,
              [0, rgba(217, 238, 198, 0.20 - night * 0.12)], [1, rgba(217, 238, 198, 0)]));
          }
          for (const u of [0.026, 0.198, 0.398, 0.598, 0.798, 0.975]) {
            const seam = [];
            for (let j = 0; j <= 5; j++) seam.push(roofPoint(u + Math.sin(j / 5 * Math.PI) * 0.009, cover * j / 5));
            strokeRow(seam, rgba(33, 60, 73, 0.48), 1.27);
            c.save();
            c.setLineDash([1.25, 1.8]);
            strokeRow(seam.map(([x, y]) => [x + 0.8, y]), rgba(211, 218, 179, 0.47 - night * 0.18), 0.57);
            c.restore();
          }
          if (wear > 0.18) {
            c.save();
            c.globalAlpha *= smooth((wear - 0.15) / 0.56);
            const repair = strip(roofRow(0.672, 0.758, cover * 0.38, 0, 5),
              roofRow(0.647, 0.738, cover * 0.74, 0, 5));
            paint(repair, rgba(177, 189, 153, 0.40), rgba(43, 73, 73, 0.47), 0.65);
            c.setLineDash([1, 1.3]);
            line(repair, rgba(219, 215, 172, 0.58 - night * 0.22), 0.59);
            c.restore();
          }
          if (rain > 0.008) {
            const glass = strip(roofRow(0.03, 0.98, cover * 0.34), roofRow(0.025, 0.985, cover * 0.63));
            paint(glass, lin(91, 32, 96, 54,
              [0, rgba(206, 238, 225, rain * 0.22)], [1, rgba(206, 238, 225, 0)]));
            for (let i = 0; i < 10; i++) {
              const u = 0.065 + 0.88 * noise(i + 304);
              const v = cover * (0.2 + noise(i + 334) * 0.51);
              strokeRow([roofPoint(u, v), roofPoint(u + 0.006, v + cover * 0.09)],
                rgba(205, 232, 226, rain * (0.16 + noise(i + 355) * 0.28)), 0.65);
            }
          }
          const nearHem = roofRow(0, 1, cover * 0.87, 1.65 * cover, 30);
          paint(strip(nearHem, edge), rgba(24, 61, 76, 0.39));
          c.save();
          c.setLineDash([1.75, 2.15]);
          strokeRow(nearHem, rgba(216, 222, 185, 0.56 - night * 0.25), 0.70);
          c.restore();
          c.restore();
          strokeRow(edge, rgba(135, 177, 168, (0.46 + rain * 0.16) * (1 - night * 0.45)), 0.78);

          if (snow > 0.012) {
            c.save();
            c.globalAlpha *= snow;
            const frost = lin(130, 20, 135, 51,
              [0, tint("#fffdf2", 0.22)], [0.51, tint("#e6eeea", 0.25)], [1, tint("#9fb9c4", 0.34)]);
            for (const [u0, u1, width, phase] of [[0.024, 0.452, 0.56, 0.4], [0.487, 0.976, 0.64, 1.8]]) {
              const lip = u => cover * (width + Math.sin(u * 81 + phase) * 0.05 + Math.sin(u * 34) * 0.10);
              const snowLine = roofRow(u0, u1, lip, 0.60, 19);
              paint(strip(roofRow(u0, u1, 0.019, -1.55, 19), snowLine), frost, rgba(119, 156, 171, 0.44), 0.71);
              strokeRow(roofRow(u0 + 0.016, u1 - 0.017,
                u => cover * (0.16 + Math.sin(u * 43 + phase) * 0.045), 0, 14),
                rgba(255, 255, 241, 0.62 - night * 0.25), 0.87);
            }
            c.restore();
          }
        }

        // 卷起时露出帆布的同心卷边，放下后只在脊杆上留一圈。
        const roll = 8.2 - 4.8 * cover;
        const ridge = roofRow(0.005, 0.997, 0);
        strokeRow(ridge, tint("#2d4651", 0.34), roll + 1.7);
        strokeRow(ridge, lin(131, 18, 132, 34, [0, tint("#98b9ae")],
          [0.43, tint("#699596")], [1, tint("#426775")]), roll);
        strokeRow(ridge.map(([x, y]) => [x, y - roll * 0.25]),
          rgba(206, 223, 190, (0.49 - 0.27 * snow) * (1 - night * 0.46)), 0.77);
        if (cover < 0.86) {
          const [x, y] = roofPoint(0.007, 0);
          oval(x, y, roll * 0.53, roll * 0.6, tint("#466775"), -0.25);
          oval(x - 0.37, y - 0.12, roll * 0.36, roll * 0.42, tint("#8daa9c"), -0.28);
          oval(x - 0.48, y - 0.03, roll * 0.19, roll * 0.23, tint("#415c63"), -0.24);
        }
        for (const u of [0.12, 0.49, 0.86]) {
          const [x, y] = roofPoint(u, 0);
          c.save();
          c.translate(x, y);
          c.rotate(-0.14);
          paint("M-1.5 -1 C-1.4 -2.6 1 -2.8 1.6 -1.2 L1.5 1.3 Q0 2.5 -1.6 1.5Z",
            wood("#d1b68b", "#a4987d"), tint("#4f5550"), 0.6);
          c.restore();
        }
      }

      function cord(length, bend, width) {
        const p = new Path2D();
        p.moveTo(0, 0);
        p.quadraticCurveTo(bend, length * 0.53, 0, length);
        line(p, tint("#594638"), width + 1.25);
        line(p, lin(-width * 0.6, 0, width * 0.6, 0,
          [0, wood("#a17c56", "#918570")], [0.36, wood("#e7cd99", "#c7bca2")],
          [0.73, wood("#c4a470", "#a3997f")], [1, wood("#836449", "#776c58")]), width);
        const weave = new Path2D();
        const n = Math.floor(length / 3.35);
        for (let i = 1; i <= n; i++) {
          const u = i / (n + 1);
          const x = 2 * u * (1 - u) * bend;
          const y = u * length;
          weave.moveTo(x - width * 0.39, y - 0.66);
          weave.quadraticCurveTo(x, y + 0.1, x + width * 0.43, y + 0.68);
        }
        line(weave, rgba(94, 71, 44, 0.47), 0.52);
      }

      function blade(spec, family, i) {
        const [x, y, x2, y2, width, bend] = spec;
        const length = Math.hypot(x2 - x, y2 - y);
        const flick = (0.35 + 0.76 * dry) * (wind + 0.58 * working) * Math.sin(t * (2.69 + i * 0.035) - y2 * 0.031 + i * 0.79);
        const curl = bend + flick * 2.15;
        const p = new Path2D();
        p.moveTo(0, 0);
        p.bezierCurveTo(-width, length * 0.24, curl - width * 1.4, length * 0.60, curl, length);
        p.bezierCurveTo(curl + width * 0.84, length * 0.66, width * 1.17, length * 0.41, 0, 0);
        p.closePath();
        c.save();
        c.translate(x, y);
        c.rotate(-Math.atan2(x2 - x, y2 - y) + flick * 0.027);
        const light = i % 3 !== 0;
        paint(p, lin(-width, 0, width + curl * 0.4, length * 0.73,
          [0, hay("#324f3b", "#827040")],
          [0.38, light ? hay("#8ba66d", "#cab469") : hay("#5e895e", "#9d8b51")],
          [0.67, family === 1 ? hay("#b2c481", "#c3af6c") : hay("#b1b57b", "#dcc884")],
          [1, hay("#658654", "#af975b")]), rgba(59, 78, 46, 0.54), 0.61);
        const rib = new Path2D();
        rib.moveTo(-0.07, length * 0.12);
        rib.bezierCurveTo(-0.55, length * 0.36, curl * 0.53 - 0.8, length * 0.65, curl - 0.17, length * 0.94);
        line(rib, rgba(229, 229, 164, (light ? 0.51 : 0.32) * (1 - night * 0.42)), 0.61);
        c.restore();
      }

      function ear(spec, i) {
        const [x, y, angle, length, type] = spec;
        const sway = (0.024 + wind * 0.065 + working * 0.049) * Math.sin(t * 2.91 - i * 1.17 - 0.48);
        const stem = new Path2D();
        stem.moveTo(x * 0.13, 1);
        stem.bezierCurveTo(x * 0.17, 17, x * 0.72, y * 0.73, x, y + 1);
        line(stem, hay("#9aa66a", "#d2b875"), 0.87);
        c.save();
        c.translate(x, y);
        c.rotate(angle + sway);
        c.scale(1, length / 21);

        if (type === 1) {
          paint("M0 -0.7 C-2.7 1 -4 5 -3.4 10 C-3.8 16 -2.5 20 -0.2 21 C2.1 20 3.5 15 3.1 10 C3.1 5 1.8 0.8 0 -0.7Z",
            lin(-3.5, 2, 3.4, 16, [0, hay("#c0c697", "#ddc899")], [0.48, hay("#91a477", "#bc9f66")],
              [1, hay("#57694d", "#8d7249")]), hay("#455b45", "#7b6445"), 0.66);
          for (let j = 0; j < 9; j++) {
            const w = Math.sin(Math.PI * (j + 1) / 10) * 2.47;
            const yy = 2.1 + j * 1.91;
            oval(-w * 0.53, yy, 0.78 + w * 0.19, 0.58, rgba(247, 224, 163, 0.60 - night * 0.23), 0.45);
            oval(w * 0.57, yy + 0.42, 0.73 + w * 0.18, 0.56, rgba(91, 74, 46, 0.43), -0.43);
          }
          line("M-2 3 Q-3.2 8 -2.6 12 M-2 16 L-1.1 19", rgba(239, 237, 187, 0.66 - night * 0.26), 0.61);
        } else {
          line("M0 -2 Q-0.8 7 0.2 13 T0.6 23", hay("#c4bb7f", "#e1bf81"), 0.88);
          for (let j = 0; j < 6; j++) {
            const k = 0.52 + Math.sin((j + 0.8) / 6.8 * Math.PI) * 0.48;
            for (const side of [-1, 1]) {
              c.save();
              c.translate(side * 0.33, j * 2.69 + (side > 0 ? 0.66 : 0));
              c.scale(side * k, k);
              paint("M0 -2 C1.8 -2.7 3.7 0 4.2 2 C4.5 3.2 4.6 4.5 4.6 5.7 C2.7 5.1 0.8 3.2 0.2 1.5 Q-0.8 -0.4 0 -2Z",
                side === -1
                  ? lin(0, -2, 5, 4, [0, hay("#e9e0ad", "#fff0b6")], [0.57, hay("#cfc794", "#e9cd91")], [1, hay("#a79d69", "#bb945d")])
                  : hay("#bdb887", "#cda46b"),
                hay("#79754b", "#977344"), 0.55);
              line("M2 0 Q3.7 1.3 4 3 M4.5 4.8 Q5.8 6.3 6.4 8",
                rgba(255, 238, 181, (side < 0 ? 0.72 : 0.42) * (1 - night * 0.39)), 0.60);
              c.restore();
            }
          }
          paint("M-0.7 16 Q2 17 1.8 20 L1 24 Q-1.6 21 -1.6 19Z", hay("#cdc993", "#e5c183"));
        }
        c.restore();
      }

      function twineKnot() {
        const fiber = wood("#e0c598", "#c3b89f");
        const shadeFiber = wood("#a58359", "#908779");
        paint("M-7 -2 C-4 -4 5 -5 7 -2 L7 2 C3 6 -3 5 -7 3 Q-8 1 -7 -2Z",
          fiber, tint("#584c3c"), 0.84);
        line("M-7 0 C-3 1 4 -2 7 -1 M-6 2 C-2 3 3 0 6 1", shadeFiber, 0.94);
        line("M-2 0 C-8 -9 -13 -6 -12 -2 C-12 0 -7 1 -2 0 C3 -5 11 -5 11 -2 C11 1 5 2 -2 0 M-1 1 Q6 8 4 14 M-2 1 Q-4 7 -10 11",
          tint("#61503f"), 2.47);
        line("M-2 0 C-8 -9 -13 -6 -12 -2 C-12 0 -7 1 -2 0 C3 -5 11 -5 11 -2 C11 1 5 2 -2 0 M-1 1 Q6 8 4 14 M-2 1 Q-4 7 -10 11",
          fiber, 1.36);
        oval(-0.8, 0.4, 2.65, 1.7, fiber, -0.33);
      }

      function sheaf(spec, i) {
        const [x, y, drop, scale, rest] = spec.anchor;
        const pulse = t * 2.5 + i * 1.48;
        const gust = Math.sin(pulse - 0.71) + Math.sin(t * 1.41 + i * 2) * 0.23;
        const traction = (0.023 + wind * (0.081 + 0.035 * dry) + working * 0.096) * (1 - cover * 0.17);
        const angle = traction * gust + 0.027 * guest * Math.sin(t * 4.08 - i);
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        cord(drop, wind * 0.65 * Math.sin(pulse), 3.0);
        c.translate(0, drop);
        c.rotate(rest + traction * 0.55 * Math.sin(pulse - 1.68));
        c.scale(scale * (0.92 + 0.09 * dry), scale * (1.018 - 0.02 * dry));
        const young = i === 1;
        paint(spec.mass, lin(-22, 12, 19, 71,
          [0, hay("#a2af73", "#c2ad69")],
          [0.26, young ? hay("#839c63", "#ada269") : hay("#9c9e5d", "#b9a261")],
          [0.65, young ? hay("#557b52", "#879155") : hay("#738451", "#a59152")],
          [1, hay("#3a6249", "#796741")]), hay("#39563f", "#6e5d3f"), 1.08);
        paint(spec.fold, lin(-13, 10, 9, 65,
          [0, rgba(246, 227, 159, 0.39)], [0.46, rgba(221, 223, 157, 0.27)],
          [1, rgba(224, 220, 144, 0.08)]));
        for (let j = 0; j < spec.blades.length; j++) blade(spec.blades[j], i, j);
        for (let j = 0; j < spec.ears.length; j++) ear(spec.ears[j], j + i * 5);

        const fibers = new Path2D();
        for (let j = 0; j < 10; j++) {
          const u = noise(j + i * 27 + 370);
          const v = noise(j + i * 16 + 408);
          const xx = -5.4 + 11 * u;
          fibers.moveTo(xx * 0.7, -10.5 - v * 4.1);
          fibers.bezierCurveTo(xx * 0.93, 2, xx, 18 + v * 11, 2.11 * xx, 26 + v * 24);
        }
        line(fibers, rgba(232, 219, 155, (0.36 + 0.1 * dry) * (1 - night * 0.34)), 0.55);
        twineKnot();
        c.restore();

        c.save();
        c.translate(x, y);
        oval(0.2, -3.05, 3.8, 2.15, rgba(43, 32, 38, 0.54), -0.11);
        line("M-2.5 0 C-3.2 -2 1.6 -4.2 2.6 -1.3 Q3 0 1.2 1",
          tint("#394647"), 2.75);
        line("M-2.1 -0.2 C-1.7 -1.9 0.1 -2.5 1.5 -2.3", tint("#a3aaa0"), 0.73);
        c.restore();
      }

      function basket() {
        paint(basketBody, lin(132, 190, 188, 224,
          [0, wood("#c19862", "#a39479")], [0.33, wood("#ac7c51", "#98876e")],
          [0.64, wood("#926144", "#786857")], [1, wood("#694439", "#544b47")]),
          tint("#513a37", 0.34), 1.08);
        c.save();
        c.clip(path(basketBody));
        for (let i = 0; i < wickerRows.length; i++) {
          line(wickerRows[i], rgba(68, 39, 36, 0.57), 1.42);
          c.save();
          c.translate(0, 0.77);
          line(wickerRows[i], rgba(246, 207, 146, (0.48 - i * 0.019) * (1 - night * 0.39)), 0.75);
          c.restore();
        }
        for (let j = 0; j < 7; j++) {
          const y = 199 + j * 3.04;
          for (let i = 0; i < 14; i++) {
            const x = 135 + i * 4.4 + (j % 2) * 2.2;
            const u = clamp((x - 131) / 65);
            const bend = Math.sin(u * Math.PI) * 5.5 - u * 1.1;
            oval(x, y + bend + 0.88, 1.51, 0.58,
              rgba(240, 198, 133, (0.33 + noise(i + j * 29 + 460) * 0.24) * (1 - night * 0.51)), (0.50 - u) * 0.69);
          }
        }
        c.fillStyle = halo(168, 197, 17, 43, 31, 32, 0.48);
        c.fillRect(131, 190, 66, 20);
        c.restore();
        paint(basketRim, lin(126, 193, 192, 205, [0, tint("#856348")],
          [0.43, tint("#634737")], [1, tint("#493834")]), tint("#623f34"), 1.2);
        line("M139 197 C138 181 151 176 163 177 C177 176 187 181 189 195",
          tint("#523c37"), 4.8);
        line("M139 197 C138 181 151 176 163 177 C177 176 187 181 189 195",
          wood("#bf925e", "#9d8c76"), 3.14);
        line("M138 193 C139 181 153 177 164 177 C177 177 186 183 188 192",
          rgba(243, 213, 156, 0.56 - night * 0.20), 0.76);
        c.save();
        c.setLineDash([1.02, 2.04]);
        line("M139 197 C138 181 151 176 163 177 C177 176 187 181 189 195",
          rgba(103, 66, 46, 0.52), 0.83);
        c.restore();

        paint("M136 198 L140 194 144 195 142 190 149 192 149 187 155 190 159 185 161 189 167 187 167 191 174 186 175 190 183 187 181 192 191 191 186 196 192 197 C185 202 174 206 159 206 C148 206 141 202 136 198Z",
          lin(155, 186, 160, 208, [0, hay("#d2cc92", "#ecd193")],
            [0.35, hay("#adab71", "#c5a464")], [1, hay("#7a7750", "#8e6940")]),
          tint("#786448"), 0.76);
        line("M141 197 L151 200 150 196 155 197 149 191 M156 202 L158 195 163 192 M161 202 Q169 199 174 192 M171 202 L183 197 187 194 M146 201 L154 204",
          rgba(104, 80, 43, 0.59), 0.64);
        line("M147 194 L154 198 M156 189 L158 192 M163 195 L173 189 M167 203 L178 198 M180 195 L184 193 M145 199 L153 201",
          rgba(252, 226, 159, 0.67 - night * 0.25), 0.76);
        line("M133 198 C139 205 149 207 162 207 C175 207 189 201 194 197",
          tint("#633f35"), 3.7);
        line("M133 197.7 C140 204 149 207 162 206.5 C175 206 188 202 193 197",
          wood("#c89e67", "#a7977d"), 2.23);
        line("M134 197.3 C142 203 152 205.8 162 205.8 C174 205 187 202 192 197",
          rgba(248, 219, 161, 0.55 - night * 0.21), 0.65);
        c.save();
        c.setLineDash([1.15, 2]);
        line("M135 199 C143 205 152 208 162 207 C172 207 188 202 192 199",
          rgba(90, 61, 45, 0.57), 0.77);
        c.restore();
      }

      function littleVine() {
        const stem = "M28 198 C16 188 24 176 37 167 C49 157 39 150 34 141 C28 132 34 124 44 118 C53 112 48 104 42 103 C34 102 32 109 37 110";
        line(stem, tint("#344b45"), 2.58);
        line(stem, tint("#78916b"), 1.23);
        const leaves = [[35, 144, 2.72, 0.76], [40, 161, 0.28, 0.78], [27, 181, -2.18, 0.67],
          [36, 128, -0.56, 0.71], [43, 118, 0.39, 0.47], [28, 192, 0.31, 0.59]];
        for (let i = 0; i < leaves.length; i++) {
          const [x, y, angle, size] = leaves[i];
          c.save();
          c.translate(x, y);
          c.rotate(angle + Math.sin(t * 2.57 + i * 0.81) * (0.032 + wind * 0.15));
          c.scale(size, size);
          paint("M0 0 C7 -10 17 -10 25 -6 C21 4 9 9 0 2Z", lin(11, -9, 14, 6,
            [0, tint("#a3ba83")], [0.47, tint("#6b976f")], [1, tint("#375c53")]), tint("#36544a"), 0.97);
          line("M0 1 Q11 0 24 -6 M8 0 Q13 -4 14 -7 M13 -2 Q17 -1 18 2",
            rgba(207, 218, 159, 0.57 - night * 0.27), 0.73);
          if (rain > 0.01 && i % 2 === 0) {
            oval(13, -4.5, 2.2, 1.23, rgba(30, 69, 69, rain * 0.58), -0.23);
            oval(12.6, -4.9, 1.23, 0.57, rgba(200, 234, 212, rain * 0.72), -0.23);
          }
          if (snow > 0.01 && i === 3) {
            paint("M7 -5 Q12 -11 19 -8 Q24 -9 24 -6 Q20 -4 17 -6 Q12 -4 7 -5Z",
              rgba(230, 240, 234, snow * (0.97 - night * 0.20)));
          }
          c.restore();
        }
      }

      function lantern() {
        const swing = Math.sin(t * 2.54 - 0.78) * (0.021 + 0.072 * wind + 0.055 * working) +
          0.034 * guest * Math.sin(t * 4.60);
        c.save();
        c.translate(214, 44);
        c.rotate(swing);
        cord(16.8, 0.38 * wind, 1.86);
        c.translate(0, 24);
        c.scale(0.76, 0.76);
        if (heat > 0.004) {
          c.fillStyle = halo(6, 6, 30, 255, 153, 67, heat * 0.23);
          c.fillRect(-24, -24, 60, 60);
        }
        paint("M-7 -9 C-11 -15 -19 -9 -21 -3 C-24 6 -16 15 -6 17 C2 20 13 16 17 12 C23 7 22 2 18 -2 C14 -6 9 -3 4 -9 C1 -14 -4 -14 -7 -9Z",
          lin(-13, -13, 13, 16, [0, tint("#becbac", 0.34)], [0.25, tint("#8ea595", 0.37)],
            [0.60, tint("#527783", 0.36)], [1, tint("#344e5b", 0.33)]), tint("#304650", 0.27), 1.18);
        line("M-17 4 C-20 -3 -13 -9 -7 -8 C-1 -11 7 -7 9 -2 C12 4 7 11 0 11 C-7 12 -14 7 -13 1 C-12 -4 -6 -6 -2 -4 C2 -3 3 1 0 3 Q-3 6 -6 2 Q-7 0 -4 -1",
          tint("#3c646d"), 1.87);
        line("M-16 3 C-17 -2 -12 -8 -7 -7 C-1 -9 6 -7 8 -1 C10 4 5 9 -1 10 C-7 11 -12 6 -12 1 C-11 -3 -6 -5 -2 -3",
          rgba(205, 228, 196, (0.59 + 0.13 * rain) * (1 - night * 0.31)), 0.77);
        const opening = "M6 4 C10 -2 18 -2 21 2 C24 7 20 12 15 14 C10 17 5 15 4 11 Q3 7 6 4Z";
        paint(opening, tint("#404049", 0.31), tint("#9e9f84"), 1.25);
        if (heat > 0.004) {
          c.save();
          c.clip(path(opening));
          c.fillStyle = halo(12, 8, 12, 255, 159, 67, heat * 1.04);
          c.fillRect(2, 0, 21, 17);
          paint("M10 10 C10 7 14 8 13 4 C17 6 17 9 16 11 C14 14 10 13 10 10Z",
            rgba(255, 223, 147, heat * 0.96));
          c.restore();
        }
        c.save();
        c.translate(17, 12);
        c.rotate(guest * 1.05 + rain * 0.21 - 0.08);
        c.scale(1, 1 - guest * 0.22);
        paint("M-10 -1 C-13 -6 -9 -11 -4 -12 C2 -13 5 -9 4 -5 C4 -1 0 2 -3 2 Q-8 3 -10 -1Z",
          lin(-8, -12, 1, 3, [0, tint("#aec3a2")], [0.51, tint("#73998d")], [1, tint("#486b74")]),
          tint("#425861"), 0.89);
        line("M-9 -3 Q-11 -9 -4 -10 Q1 -12 3 -8", rgba(208, 228, 190, 0.59 - night * 0.21), 0.71);
        line("M-6 -5 Q-4 -7 -1 -6", heat > 0.004
          ? rgba(255, 197, 103, heat * (1 - guest * 0.43)) : tint("#4a7474"), 1.27);
        c.restore();
        oval(17.1, 12, 1.66, 1.38, tint("#596b6b"), -0.29);
        oval(16.7, 11.6, 0.84, 0.59, heat > 0.004 ? rgba(255, 204, 133, heat * 0.69) : tint("#bcc4a8"), -0.31);
        c.restore();
      }

      function runoff() {
        if (rain < 0.025 || cover < 0.3) return;
        for (const [u, offset] of [[0.032, 0.17], [0.96, 0.63]]) {
          const phase = (t * 0.83 + offset) - Math.floor(t * 0.83 + offset);
          const swell = smooth((phase - 0.31) / 0.40);
          if (swell < 0.02) continue;
          const p = roofPoint(u, cover, 1.38 * cover);
          const fall = clamp((phase - 0.73) / 0.27);
          const alpha = rain * (1 - fall * fall);
          const x = p[0] - (1.6 + wind * 4.4) * fall * fall;
          const y = p[1] + 1.5 + 17 * fall * fall;
          oval(x, y, 1.26 * swell, (1.42 + fall * 1.25) * swell, rgba(46, 90, 104, 0.72 * alpha), 0.20);
          oval(x - 0.30, y - 0.37, 0.56 * swell, 0.8 * swell, rgba(222, 246, 233, 0.77 * alpha), 0.16);
        }
      }

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";
      c.setLineDash([]);

      rearCloth();
      leg(57, 45, 87, 201, 0.88, true, false);
      leg(198, 36, 230, 194, 0.91, true, true);
      brace(39, 140, 75, 133);
      brace(187, 130, 216, 121);
      peg(73.9, 133.4, 2.13);
      peg(214.8, 121.7, 2.0);
      leg(57, 45, 26, 224, 1.07, false, false);
      leg(197, 35, 180, 217, 1.02, false, true);
      peg(40.2, 140.6, 2.57);
      peg(188.1, 130.4, 2.45);
      peg(41.7, 136.5, 1.28);
      peg(189.4, 126.6, 1.15);
      littleVine();
      beam();
      awningSpars();

      for (const i of [0, 2, 1]) sheaf(bundles[i], i);
      basket();
      lantern();
      awning();
      runoff();

      c.restore();
    };
  })()
});
