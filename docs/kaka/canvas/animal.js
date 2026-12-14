Kaka.define({
  type: "animal",
  name: "灯穗绒狸",
  use: "plant",
  draw: (() => {
    const path = (d) => new Path2D(d);
    const tau = 2 * Math.PI;
    const finite = (x, fallback = 0) => Number.isFinite(x) ? x : fallback;
    const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
    const mix = (a, b, u) => a + (b - a) * u;
    const smooth = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const wrap = (x, period) => ((x % period) + period) % period;

    function color(a, b, u) {
      const x = parseInt(a.slice(1), 16);
      const y = parseInt(b.slice(1), 16);
      const r = Math.round(mix(x >> 16, y >> 16, u));
      const g = Math.round(mix((x >> 8) & 255, (y >> 8) & 255, u));
      const blue = Math.round(mix(x & 255, y & 255, u));
      return `rgb(${r},${g},${blue})`;
    }

    const tail = path(`M 11 14 C 0 26 -27 24 -48 12 C -66 2 -76 -17 -75 -37
      Q -79 -34 -82 -34 Q -80 -49 -72 -59 Q -78 -56 -84 -60
      C -72 -66 -68 -75 -66 -84 C -63 -96 -66 -105 -68 -109
      C -56 -109 -44 -102 -37 -93 Q -37 -103 -41 -108
      C -27 -105 -19 -93 -17 -84 Q -13 -88 -14 -94
      C -3 -86 1 -76 0 -66 Q 6 -70 5 -77 C 17 -67 18 -55 12 -43
      C 5 -31 4 -25 7 -19 Q 11 -23 16 -24 C 10 -10 20 3 11 14 Z`);
    const tailCap = path(`M -90 -119 H 13 V -66
      C 5 -70 0 -60 -4 -55 Q -7 -59 -8 -63
      C -12 -52 -19 -51 -27 -44 Q -26 -48 -28 -52
      C -38 -45 -40 -36 -40 -26 Q -45 -31 -46 -39
      C -55 -32 -54 -20 -50 -12 C -62 -17 -66 -35 -65 -39
      Q -68 -36 -73 -32 L -91 -29 Z`);
    const tailFoil = path(`M -75 -68 C -63 -73 -56 -91 -62 -103
      C -48 -97 -45 -84 -48 -70 C -50 -61 -60 -50 -61 -40
      C -63 -45 -61 -53 -60 -57 Q -67 -53 -73 -54 Q -66 -59 -64 -65
      Q -70 -63 -75 -68 Z
      M -41 -96 C -29 -85 -29 -74 -33 -65 Q -38 -54 -48 -49
      C -41 -63 -45 -73 -41 -82 Q -39 -88 -41 -96 Z
      M -18 -82 C -11 -75 -10 -65 -15 -59 Q -20 -52 -27 -49
      C -20 -60 -22 -70 -18 -82 Z`);
    const tailUnderside = path(`M 12 -52 C -7 -33 -27 -20 -28 -3
      C -25 -15 -19 -17 -15 -18 C -18 -9 -13 0 -7 4
      Q -9 -4 -5 -7 C -3 4 4 10 12 11 L 19 29 H -30
      C -53 21 -65 9 -65 -5 C -55 6 -44 9 -36 8
      C -39 -14 -12 -34 12 -52 Z`);

    const body = path(`M 157 125 C 137 120 118 125 104 134
      C 87 137 77 147 73 157 Q 71 153 70 153
      C 67 161 67 174 70 181 Q 66 177 65 181
      C 68 194 73 201 83 207 Q 81 208 77 208
      C 90 217 105 217 118 216 Q 116 219 121 219
      C 135 217 143 214 155 214 C 168 216 179 209 184 199
      C 190 188 187 179 191 172 Q 194 174 196 173
      C 195 163 194 154 186 144 C 181 134 169 129 157 125 Z`);
    const shoulderLight = path(`M 85 153 C 98 132 123 128 145 132
      C 136 136 131 140 126 145 Q 130 144 134 145
      C 127 151 117 151 111 158 Q 113 153 109 155
      C 103 160 95 164 91 172 Q 91 167 93 162 Q 86 165 82 172
      C 82 164 85 160 89 155 Z`);
    const bib = path(`M 118 140 C 137 137 176 138 187 155
      C 191 162 193 171 192 180 Q 188 178 186 175
      C 187 185 181 196 176 199 Q 177 193 174 191
      Q 168 202 160 204 Q 163 200 160 197 C 155 203 146 206 137 203
      Q 143 200 142 195 C 137 196 130 194 126 191 Q 133 190 133 184
      C 123 179 114 167 118 140 Z`);
    const hip = path(`M 115 162 C 104 159 94 165 86 173
      C 77 183 78 197 88 205 Q 92 210 90 212
      C 104 215 117 212 124 203 Q 123 206 128 207
      C 134 198 135 184 130 177 Q 134 180 136 179
      C 132 170 126 165 115 162 Z`);
    const ear = path(`M -15 10 C -26 1 -29 -14 -29 -27
      C -29 -41 -33 -49 -33 -58 C -33 -63 -31 -67 -27 -66
      C -21 -65 -18 -61 -12 -55 C 1 -41 14 -27 15 -15
      Q 19 -16 20 -19 Q 22 -7 16 1 C 14 11 7 17 -2 16
      Q -9 16 -15 10 Z`);
    const earInset = path(`M -11 4 C -21 -6 -21 -17 -22 -28
      C -23 -40 -27 -52 -26 -57 C -21 -57 -12 -47 -7 -39
      C 0 -29 10 -17 10 -7 C 9 1 3 9 -4 10 Z`);
    const earFluff = path(`M -19 -17 C -16 -10 -13 -7 -10 -6
      Q -15 -15 -13 -20 Q -8 -10 -4 -8 Q -5 -14 -1 -16
      C -1 -9 4 -7 7 -11 Q 11 -7 10 -2 Q 13 -4 15 -8
      C 14 2 9 10 0 12 C -8 13 -17 3 -19 -17 Z`);

    const head = path(`M -52 4 C -57 -7 -52 -23 -44 -32
      C -36 -42 -23 -49 -10 -47 Q -15 -52 -22 -54
      C -9 -56 0 -51 6 -46 Q 14 -51 22 -49 Q 18 -46 18 -43
      C 35 -45 45 -36 49 -24 C 53 -17 52 -10 59 -5
      C 66 -1 74 3 73 11 C 73 18 67 21 62 24
      C 59 35 46 44 32 46 Q 27 48 24 52 Q 21 49 18 49
      C 6 53 -7 49 -14 46 Q -20 51 -27 49 Q -24 45 -25 41
      C -36 43 -45 37 -50 29 Q -56 32 -62 29 Q -57 25 -56 22
      C -64 22 -69 16 -71 11 Q -65 13 -59 8
      Q -62 3 -60 -3 Q -56 2 -52 4 Z`);
    const mask = path(`M -55 7 C -49 7 -47 3 -41 1 Q -43 6 -41 8
      C -34 1 -26 -2 -19 -2 Q -23 1 -23 4
      C -10 1 -3 -5 3 -16 C 10 -32 22 -38 31 -38
      Q 27 -34 28 -30 C 33 -33 38 -34 43 -31
      C 49 -26 45 -16 53 -10 C 57 -8 62 -6 70 -1
      C 86 10 63 43 42 52 C 19 63 -25 63 -52 42
      L -76 25 L -74 13 Q -66 17 -55 7 Z`);
    const cheekLocks = path(`M -58 15 Q -49 15 -41 11 Q -46 17 -51 19
      C -42 19 -32 13 -24 12 Q -29 17 -33 19 Q -24 18 -19 20
      C -27 28 -40 31 -46 30 Q -42 34 -36 35
      Q -46 38 -53 31 L -66 24 Z
      M -25 35 C -14 35 -6 29 0 27 Q -4 33 -10 36 Q -1 36 6 34
      C 2 42 -9 45 -18 43 Q -20 46 -26 46 Q -21 41 -25 35 Z`);
    const crown = path(`M -43 -24 C -40 -34 -32 -41 -21 -44
      C -13 -47 -4 -45 1 -41 Q -5 -42 -10 -40
      C -1 -39 5 -34 8 -30 Q 9 -34 8 -38
      C 16 -30 13 -21 8 -17 Q 9 -24 2 -27
      Q 3 -22 -1 -19 C -4 -26 -14 -29 -22 -25
      Q -19 -28 -22 -29 C -30 -29 -35 -24 -42 -19 Z`);
    const crest = path(`M -19 -42 C -10 -43 3 -39 7 -31
      C 6 -26 1 -23 -1 -19 C -1 -25 -6 -30 -11 -30
      Q -9 -32 -6 -32 Q -10 -38 -19 -42 Z`);
    const nose = path(`M 59 3 C 62 -1 70 0 73 3 C 76 6 72 12 69 15
      C 65 16 59 11 58 7 Q 57 4 59 3 Z`);

    const scarf = path(`M 107 149 C 121 156 136 160 152 158
      C 168 156 177 151 184 146 C 188 149 191 157 185 164
      C 176 175 155 181 136 177 C 123 175 113 167 108 161
      Q 105 155 107 149 Z`);
    const scarfFlap = path(`M -8 -5 C -4 -9 5 -8 9 -4 C 7 3 8 9 12 16
      C 10 19 6 24 3 29 Q -1 26 -5 29 C -11 23 -13 14 -12 8
      Q -11 0 -8 -5 Z`);
    const knot = path(`M -9 2 C -13 -3 -9 -8 -2 -8 C 3 -10 9 -7 11 -4
      C 13 0 8 6 3 7 C -2 8 -7 6 -9 2 Z`);
    const paw = path(`M -12 -9 C -13 -15 -9 -20 -4 -21
      C 1 -22 6 -18 8 -15 C 14 -14 17 -10 17 -6
      C 17 -2 13 -0.9 9 -1.2 C 6 -0.4 2 -0.4 -1 -1.3
      C -8 -0.2 -14 -2.5 -14 -6 Q -14 -8 -12 -9 Z`);
    const pod = path(`M 0 2 C 3 4 4 6 8 9 C 15 14 13 23 6 27
      Q 2 29 0 31 Q -3 29 -7 27 C -14 23 -15 16 -9 10
      C -5 7 -3 4 0 2 Z`);
    const podGlass = path(`M 0 6 C 3 8 4 9 7 12 C 12 17 10 23 5 25
      L 0 28 L -5 25 C -11 22 -11 16 -7 12 Z`);
    const fruitWhole = path(`M -1 -13 C 5 -15 12 -12 16 -7
      C 22 2 16 13 8 16 Q 4 18 0 16
      C -7 19 -15 13 -17 7 C -21 0 -16 -9 -11 -11 Q -5 -15 -1 -13 Z`);
    const fruitBitten = path(`M -1 -13 C 3 -14 7 -13 10 -12
      Q 8 -9 11 -8 Q 10 -4 14 -4 Q 15 -1 18 -2
      C 19 6 14 14 8 16 Q 4 18 0 16
      C -7 19 -15 13 -17 7 C -21 0 -16 -9 -11 -11 Q -5 -15 -1 -13 Z`);
    const fruitLeaf = path(`M 0 -13 C 0 -24 10 -26 17 -24
      C 15 -17 10 -13 0 -13 Z`);

    function hash(seed) {
      let x = Math.imul(seed ^ 46145, 1597334677);
      x ^= x >>> 16;
      x = Math.imul(x, 2246822519);
      return ((x ^ (x >>> 13)) >>> 0) / 4294967296;
    }

    function fibres(seed, count, x0, y0, w, h, length, direction) {
      const lit = new Path2D();
      const dark = new Path2D();
      for (let i = 0; i < count; i++) {
        const n = seed + 7 * i;
        const x = x0 + w * hash(n);
        const y = y0 + h * hash(n + 1);
        const angle = direction(x, y) + (hash(n + 2) - 0.5) * 0.56;
        const size = length * (0.31 + 0.69 * hash(n + 3));
        const dx = Math.cos(angle) * size;
        const dy = Math.sin(angle) * size;
        const bend = hash(n + 4) - 0.5;
        const p = hash(n + 5) < 0.59 ? lit : dark;
        p.moveTo(x, y);
        p.quadraticCurveTo(x + dx * 0.48 - dy * bend, y + dy * 0.48 + dx * bend, x + dx, y + dy);
      }
      return [lit, dark];
    }

    const tailFibres = fibres(37, 310, -82, -111, 97, 133, 8, (x, y) => 1.02 - 0.012 * x + 0.012 * y);
    const backFibres = fibres(2300, 225, 67, 127, 126, 88, 6.4, (x, y) => 2.66 - 0.015 * (y - 149));
    const hipFibres = fibres(4600, 87, 78, 164, 56, 49, 5.9, (x) => 1.6 + (x - 103) * 0.04);
    const ruffFibres = fibres(5300, 94, 113, 147, 81, 60, 5.6, (x) => 1.85 - (x - 150) * 0.026);
    const faceFibres = fibres(6100, 209, -69, -46, 141, 101, 4.8, (x, y) =>
      y < -14 ? -2.7 + 0.021 * x : 2.66 - 0.023 * x);
    const earFibres = fibres(7800, 79, -32, -65, 52, 80, 4.6, (x) => 0.95 + x * 0.013);
    const silkFibres = fibres(8500, 98, 106, 146, 83, 36, 4.0, (x) => 0.5 - (x - 110) * 0.013);
    const tailSnow = [[-66, -95, 2.9], [-60, -101, 3.5], [-54, -97, 1.8], [-50, -93, 1.6],
      [-34, -98, 2.0], [-29, -92, 3.4], [-26, -89, 2.2], [-12, -82, 2.4], [7, -65, 2]];
    const backSnow = [[80, 153, 1.8], [87, 145, 3.1], [92, 141, 2.4], [98, 141, 4.5],
      [103, 137, 2.6], [109, 136, 3.2], [113, 132, 2.8], [121, 130, 5.1], [128, 129, 3.4]];
    const browSnow = [[-38, -35, 2.1], [-32, -40, 3.6], [-24, -43, 3], [-18, -44, 4.1],
      [-12, -45, 1.7], [-5, -43, 2.1], [34, -37, 2]];
    const earSnow = [[-29, -63, 3.3], [-25, -62, 2.8], [-20, -58, 2.7], [-29, -56, 2], [-16, -52, 1.4]];

    return function draw(c, env = {}, r = {}, a = {}) {
      const t = finite(r.time);
      const youngTarget = r.stage === "young" ? 1 : 0;
      const oldTarget = r.stage === "old" ? 1 : 0;
      const hop = clamp(finite(r.hop));
      const jumpRequest = r.action === "jump" || hop > 0.006;
      const eatRequest = Boolean(r.feeding || r.action === "eat");
      const walkRequest = r.action === "walk" && !eatRequest && !jumpRequest;
      const sleepRequest = (r.action === "sleep" || r.stage === "rest") && !eatRequest && !jumpRequest && !walkRequest;
      const wetTarget = env.rain || env.sky === "rain" ? 1 : 0;
      const snowTarget = env.snow || env.sky === "snow" ? 1 : 0;
      const nightTarget = env.night ? 1 : 0;
      const sunTarget = env.sun || env.sky === "sun" ? 1 : 0;
      const distance = finite(env.kakaDistance, Math.hypot(finite(env.kakaDx, 50), finite(env.kakaDy)));
      const near = env.kakaPresent || env.hover
        ? Math.max(env.hover ? 0.58 : 0, 1 - smooth(28, 118, distance))
        : 0;
      const facing = r.facing === -1 ? -1 : 1;
      const glance = clamp(finite(env.kakaDx, 38) * facing / 70, -1, 1);
      const glanceDown = clamp(finite(env.kakaDy) / 68, -0.75, 1);
      const state = a.state;
      let m = state && state.lanternMarten;
      if (!m) {
        m = {
          time: t, young: youngTarget, old: oldTarget, wet: wetTarget, snow: snowTarget,
          night: nightTarget, sun: sunTarget, wind: clamp(finite(env.wind)),
          sleep: +sleepRequest, walk: +walkRequest, eat: +eatRequest, offer: clamp(finite(r.offer, 0.38)),
          attention: near, gaze: glance * near, gazeDown: glanceDown * near,
          gait: wrap(t * 10, tau), jumpClock: 0, jumpActive: false, sawHop: false,
          lastHop: hop, descent: 0, land: 0, tuck: 0, reach: 0, thrust: 0, squash: 0
        };
        if (state) state.lanternMarten = m;
      }
      const elapsed = t - m.time;
      const dt = clamp(elapsed > 0 ? elapsed : finite(a.dt, 1 / 60), 0, 0.15);
      m.time = t;
      function ease(key, target, rate) {
        m[key] += (target - m[key]) * -Math.expm1(-rate * dt);
        return m[key];
      }
      const young = ease("young", youngTarget, 3.6);
      const old = ease("old", oldTarget, 3.6);
      const sleep = ease("sleep", +sleepRequest, sleepRequest ? 4 : 7);
      const walking = ease("walk", +walkRequest, 9);
      const eating = ease("eat", +eatRequest, 7.5);
      const offer = ease("offer", clamp(finite(r.offer, 0.38)), 7);
      const wet = ease("wet", wetTarget, 2.8);
      const snowy = ease("snow", snowTarget, 2);
      const night = ease("night", nightTarget, 2.8);
      const sunny = ease("sun", sunTarget * (1 - nightTarget), 3.4);
      const wind = ease("wind", clamp(finite(env.wind)), 3.5);
      const alert = ease("attention", near, near > m.attention ? 7.5 : 3.6);
      const gaze = ease("gaze", glance * near, 9);
      const gazeDown = ease("gazeDown", glanceDown * near, 8);
      const warmth = clamp(finite(env.temperature, 17), -25, 40);
      const cold = Math.max(snowy * 0.62, (1 - smooth(-4, 10, warmth)) * 0.65);
      const wear = clamp(finite(r.wear));
      const growth = clamp(finite(r.growth, 0.64));
      m.gait = state
        ? wrap(m.gait + dt * (10.8 + 2 * young - 2.4 * old) * (0.16 + 0.84 * walking), tau)
        : wrap(t * (10.8 + 2 * young - 2.4 * old), tau);
      const gait = m.gait;

      if (jumpRequest && !m.jumpActive) {
        m.jumpClock = 0;
        m.sawHop = false;
        m.descent = 0;
      }
      m.jumpActive = jumpRequest;
      if (jumpRequest) m.jumpClock += dt;
      if (hop > 0.012) m.sawHop = true;
      if (m.lastHop > 0.012 && hop <= 0.012) m.land = 1;
      ease("land", 0, 10);
      if (Math.abs(hop - m.lastHop) > 0.0008) {
        ease("descent", hop < m.lastHop ? 1 : 0, 16);
      }
      m.lastHop = hop;
      const rehearsal = jumpRequest && !m.sawHop;
      const j = wrap(state ? m.jumpClock : t, 1.14) / 1.14;
      const height = rehearsal
        ? smooth(0.14, 0.42, j) * (1 - smooth(0.52, 0.84, j))
        : hop;
      const down = rehearsal ? smooth(0.47, 0.74, j) : m.descent;
      const anticipation = rehearsal ? smooth(0, 0.09, j) * (1 - smooth(0.10, 0.21, j)) : 0;
      const impact = rehearsal ? smooth(0.79, 0.87, j) * (1 - smooth(0.88, 1, j)) : m.land;
      const tuck = ease("tuck", Math.pow(height, 0.76) * (1 - 0.61 * down), 15);
      const reach = ease("reach", Math.sqrt(height) * down, 15);
      const thrust = ease("thrust", Math.sqrt(height) * (1 - down), 15);
      const squash = ease("squash", Math.max(anticipation, impact * 0.82), 18);

      const breath = mix(Math.sin(t * 2.55), Math.sin(t * 1.86 - 0.6), sleep);
      const strideBob = walking * (0.5 - 0.5 * Math.cos(2 * gait - 0.3));
      const shiver = cold * (0.45 + 0.55 * Math.sin(2.1 * t) ** 4) * Math.sin(21 * t) * (1 - 0.76 * sleep);
      const gust = wind * (0.58 * Math.sin(3.08 * t) + 0.26 * Math.sin(5.65 * t + 0.8));
      const chew = Math.pow(0.5 + 0.5 * Math.cos(t * 13.5), 1.6) * eating;
      const lift = eating * (0.48 + 0.38 * Math.sin(t * 3.1 - 0.55) + 0.14 * chew);
      const blinkTime = wrap(t + 0.52, 4.87);
      const blink = Math.max(
        1 - smooth(0.025, 0.143, Math.abs(blinkTime - 2.89)),
        0.94 * alert * (1 - smooth(0.017, 0.11, Math.abs(blinkTime - 3.14)))
      );
      const lid = clamp(Math.max(sleep * 1.045, blink, chew * 0.20, old * 0.095));

      function pose(x, y, angle, sx = 1, sy = sx) {
        return { x, y, sx, sy, cs: Math.cos(angle), sn: Math.sin(angle) };
      }
      function point(p, x, y) {
        return [p.x + p.cs * p.sx * x - p.sn * p.sy * y, p.y + p.sn * p.sx * x + p.cs * p.sy * y];
      }
      function local(p, x, y) {
        const dx = x - p.x;
        const dy = y - p.y;
        return [(p.cs * dx + p.sn * dy) / p.sx, (-p.sn * dx + p.cs * dy) / p.sy];
      }

      const bodyPose = pose(
        125 - 1.8 * young + 1.6 * alert + 2.1 * thrust - 0.8 * reach,
        178 + 6.8 * sleep + 3.3 * old + 2.4 * young - 5.6 * tuck + 5.7 * squash - 2.6 * strideBob - breath * 1.2,
        0.026 * walking * Math.sin(gait) - 0.12 * thrust + 0.10 * reach + 0.032 * sleep,
        1 + 0.055 * sleep + 0.048 * squash - 0.038 * young + 0.026 * (growth - 0.64),
        1 - 0.26 * sleep - 0.049 * young - 0.071 * squash + 0.047 * thrust + 0.021 * breath
      );
      const bodyPoint = (x, y) => point(bodyPose, x - 125, y - 178);
      const headPose = pose(
        161 - 1.5 * young - 9 * sleep + 2.35 * alert + 2.2 * thrust + 1.8 * lift + 0.8 * shiver,
        114 + 47.3 * sleep + 3.1 * old + 2.6 * young + 3.6 * eating
          - 4.8 * thrust - 2 * tuck + 3.4 * reach + 5.1 * squash - 2.25 * strideBob - 1.15 * breath - 2.8 * alert * (1 - sleep),
        0.029 * walking * Math.sin(gait - 0.62) - 0.116 * thrust + 0.13 * reach
          + 0.27 * sleep + 0.077 * eating - 0.04 * alert * (1 - sleep) + 0.025 * gaze,
        1 + 0.04 * young - 0.035 * sleep - 0.014 * old,
        1 + 0.025 * young - 0.047 * sleep - 0.022 * wet
      );
      const tailRoot = bodyPoint(104, 169);
      const tailPose = pose(
        mix(tailRoot[0], 133, sleep),
        mix(tailRoot[1], 158.2, sleep),
        mix(0.034 + 0.038 * Math.sin(2.55 * t - 1.2) + 0.037 * gust + 0.034 * walking * Math.sin(gait - 1.1)
          + 0.112 * thrust - 0.058 * reach + 0.042 * squash + 0.042 * wet, -1.438 + 0.017 * breath, sleep),
        1 - 0.17 * sleep - 0.038 * wet - 0.018 * young,
        1 - 0.17 * sleep - 0.043 * wet - 0.011 * young + 0.014 * breath * (1 - sleep)
      );
      const hook = bodyPoint(151.5, 173);
      const lampAngle = -0.13 + 0.125 * walking * Math.sin(gait - 1.4) + 0.17 * gust
        + 0.31 * thrust - 0.24 * reach + 0.065 * Math.sin(2.55 * t - 0.9) - 0.21 * sleep;
      const lamp = pose(hook[0], hook[1] - 0.8, lampAngle, 1 - 0.055 * young);
      const lightSource = point(lamp, 0, 17);
      const headLight = local(headPose, lightSource[0], lightSource[1]);
      const bodyLight = local(bodyPose, lightSource[0], lightSource[1]);
      const lampPulse = 0.89 + 0.065 * Math.sin(t * 2.2) + 0.035 * Math.sin(t * 4.4 + 1.4);

      function layer(fn) {
        c.save();
        try {
          fn();
        } finally {
          c.restore();
        }
      }
      function at(p, fn) {
        layer(() => {
          c.transform(p.cs * p.sx, p.sn * p.sx, -p.sn * p.sy, p.cs * p.sy, p.x, p.y);
          fn();
        });
      }
      function fade(opacity, fn) {
        layer(() => {
          c.globalAlpha *= clamp(opacity);
          fn();
        });
      }
      const asPath = (p) => typeof p === "string" ? path(p) : p;
      function clip(p, fn) {
        layer(() => {
          c.clip(asPath(p));
          fn();
        });
      }
      function paint(p, fill, outline, width = 1) {
        const shape = asPath(p);
        if (fill) {
          c.fillStyle = fill;
          c.fill(shape);
        }
        if (outline) {
          c.lineWidth = width;
          c.strokeStyle = outline;
          c.stroke(shape);
        }
      }
      const line = (p, ink, width = 1) => paint(p, null, ink, width);
      function ellipse(x, y, rx, ry, fill, angle = 0) {
        const p = new Path2D();
        p.ellipse(x, y, rx, ry, angle, 0, tau);
        paint(p, fill);
      }
      function linear(x, y, x1, y1, stops) {
        const g = c.createLinearGradient(x, y, x1, y1);
        for (const [offset, ink] of stops) g.addColorStop(offset, ink);
        return g;
      }
      function radial(x, y, x1, y1, radius, stops) {
        const g = c.createRadialGradient(x, y, 0, x1, y1, radius);
        for (const [offset, ink] of stops) g.addColorStop(offset, ink);
        return g;
      }
      function material(day, evening, damp = day) {
        const dim = wet * 0.91 + (1 - wet) * (1 - sunny) * 0.16;
        return color(day, evening, night * 0.91 + (1 - night * 0.91) * dim * (day === damp ? 0 : 0.15));
      }
      function weather(day, evening, damp) {
        const rgb = color(day, damp, wet * 0.92 + (1 - wet) * (1 - sunny) * 0.12);
        const parts = rgb.slice(4, -1).split(",").map(Number);
        const cooled = "#" + parts.map((part) => part.toString(16).padStart(2, "0")).join("");
        return color(cooled, evening, night * 0.91);
      }
      const rim = material("#25464d", "#101d36");
      const deep = weather("#285b63", "#263750", "#254754");
      const teal = weather("#498f87", "#3d626c", "#367174");
      const jade = weather("#87cabb", "#679995", "#629d95");
      const mint = weather("#c2e3b4", "#92b6a3", "#8fbea8");
      const cream = weather("#ffedc8", "#d9d0bd", "#e0d5b9");
      const pearl = weather("#fff7dd", "#e8dcc9", "#ece4cf");
      const fawn = weather("#cf9e81", "#877e88", "#af988f");
      const blush = weather("#d78377", "#9d636e", "#ae7775");
      const ink = material("#46333d", "#292238");
      const clothEdge = material("#6e3337", "#432840");
      const fleeceShadow = material("#896e77", "#60566d");

      function texture(pattern, light, shade, opacity = 1) {
        fade(opacity, () => {
          line(pattern[1], shade, 0.57);
          line(pattern[0], light, 0.59);
        });
      }
      function settling(spots) {
        if (snowy < 0.012) return;
        fade(snowy, () => {
          for (const [x, y, s] of spots) {
            ellipse(x + 0.4, y + 0.7, s * 1.22, s * 0.48, "#537f8a66", -0.19);
            ellipse(x, y, s, s * 0.43, material("#f8ffef", "#dde9ed"), -0.19);
            ellipse(x - s * 0.34, y - s * 0.21, s * 0.33, s * 0.20, "#ffffffb5", -0.19);
          }
        });
      }
      function dew(x, y, size, delay) {
        if (wet < 0.015) return;
        const creep = smooth(0.53, 0.98, wrap(t * 0.67 + delay, 1));
        fade(wet * (0.93 - creep * 0.34), () => {
          const yy = y + creep * size * 1.4;
          ellipse(x + size * 0.12, yy + size * 0.47, size * 0.64, size * 0.70, "#163a5366");
          ellipse(x, yy, size * 0.59, size * (0.74 + 0.33 * creep), linear(x - size, yy - size, x + size, yy + size, [
            [0, "#d9fff1d0"], [0.38, "#a1d4cd33"], [0.69, "#31647267"], [1, "#b4ebd8af"]
          ]), -0.19);
          ellipse(x - size * 0.18, yy - size * 0.32, size * 0.20, size * 0.14, "#f1fff4db", -0.30);
        });
      }
      function bounce(x, y, radius, strength) {
        fade(strength * lampPulse, () => {
          ellipse(x, y, radius, radius, radial(x, y, x, y, radius, [
            [0, "#fff2a5d8"], [0.23, "#ffd0829a"], [0.54, "#f3a14f47"], [1, "#eb864000"]
          ]));
        });
      }

      function paintTail() {
        paint(tail, linear(-70, -96, 8, 16, [
          [0, mint], [0.28, jade], [0.57, teal], [0.79, deep], [1, rim]
        ]), rim, 1.75);
        clip(tail, () => {
          paint(tailCap, radial(-62, -100, -53, -80, 70, [
            [0, pearl], [0.34, mint], [0.72, jade], [1, teal]
          ]));
          paint(tailFoil, linear(-61, -108, -42, -44, [
            [0, material("#fff5c7", "#ece3c2")], [0.43, "#e0f0c188"], [1, "#c6e6c300"]
          ]));
          paint(tailUnderside, linear(-62, -4, 14, -7, [
            [0, "#24395620"], [0.56, "#172f4855"], [1, "#19253a9c"]
          ]));
          paint(`M -60 -21 C -51 -28 -55 -45 -47 -58 C -45 -46 -28 -54 -25 -66
            C -20 -63 -25 -48 -39 -35 C -47 -25 -40 -11 -28 -6
            C -42 -5 -50 -10 -52 -17 Q -52 -11 -48 -8 Q -59 -10 -60 -21 Z`,
            linear(-44, -59, -41, -4, [[0, "#ecf1bd51"], [0.54, "#90dfbd7c"], [1, "#b7e3b400"]]));
          paint(`M -55 0 C -43 10 -22 12 -11 7 Q -18 5 -21 0
            C -14 6 -1 8 7 5 C 1 16 -10 22 -29 17 C -42 15 -48 9 -55 0 Z`,
            linear(-54, 0, -26, 19, [[0, "#b5e5c445"], [1, "#5aafae00"]]));
          texture(tailFibres, "#fff6d17a", "#184e5c66", 0.68);
          line(`M -65 -104 C -58 -97 -57 -83 -64 -74 M -57 -97 C -51 -87 -51 -73 -57 -65
            M -40 -91 C -34 -81 -34 -70 -40 -61 M -15 -76 C -13 -67 -17 -59 -22 -55
            M -68 -47 Q -73 -35 -69 -25 M -67 -18 Q -61 -2 -48 6`, "#fff8d193", 1.16);
          line(`M -45 -28 C -45 -11 -32 1 -18 4 M -56 -15 C -56 -5 -50 2 -43 5
            M -10 -44 Q -2 -55 -2 -64 M -9 -26 Q -14 -17 -11 -12`, "#183e506f", 0.93);
          settling(tailSnow);
          dew(-61, -81, 2.1, 0.15);
          dew(-41, -67, 1.35, 0.67);
          dew(-70, -43, 1.4, 0.41);
          dew(-30, -42, 1.55, 0.27);
          fade(old * 0.47, () => {
            paint(`M -78 -62 Q -64 -71 -65 -90 Q -63 -100 -68 -110
              C -57 -111 -48 -104 -44 -93 C -50 -100 -50 -78 -58 -68 Q -67 -59 -78 -62 Z`,
              linear(-69, -104, -52, -67, [[0, "#fff7e4"], [1, "#eceadb00"]]));
          });
        });
        line("M -66 -107 C -56 -106 -47 -100 -42 -94 M -81 -60 Q -73 -64 -70 -68", "#f6f5cfaa", 1.32);
      }

      function step(offset, stride, amplitude) {
        const u = wrap(gait + offset, tau) / tau;
        const flight = clamp((u - 0.58) / 0.42);
        const x = u < 0.58 ? mix(1, -1, u / 0.58) : -Math.cos(Math.PI * flight);
        const rise = Math.sin(Math.PI * flight);
        return {
          x: x * stride * walking,
          y: amplitude * walking * rise ** 1.52,
          bend: -0.29 * walking * rise * Math.cos(Math.PI * flight)
        };
      }

      const stepHN = step(0, 12.6 - old * 2.2, 12.4 - old * 2.1);
      const stepHF = step(Math.PI, 11.3, 9.4);
      const stepFN = step(Math.PI + 0.52, 14 - 2.5 * old, 14.7 - 2.7 * old);
      const stepFF = step(0.52, 12, 11);
      const fruitX = 206 + 4.7 * lift + 1.3 * Math.sin(t * 3.1) * eating;
      const fruitY = mix(201, 168 - 12.1 * lift, eating) + 1.3 * chew;
      const grip = smooth(0.06, 0.93, eating);
      const hindNear = [
        mix(101 + stepHN.x - 10 * thrust + 13 * tuck, 111, sleep),
        Math.min(224, 224 - stepHN.y - 16 * tuck - 7 * reach - 2.1 * sleep)
      ];
      const hindFar = [
        mix(125 + stepHF.x - 7 * thrust + 10 * tuck, 127, sleep),
        221 - stepHF.y - 14 * tuck - 7 * reach - 1.8 * sleep
      ];
      const foreNear = [
        mix(mix(173 + stepFN.x - 8 * tuck + 18 * reach, 168, sleep), fruitX - 12, grip),
        mix(224 - stepFN.y - 24 * tuck - 5 * reach - 3 * sleep, fruitY + 17.9, grip)
      ];
      const foreFar = [
        mix(mix(192 + stepFF.x - 5 * tuck + 15 * reach, 177, sleep), fruitX + 13, grip),
        mix(221 - stepFF.y - 21 * tuck - 5 * reach - 2.5 * sleep, fruitY + 12, grip)
      ];

      function foot(where, turn, far, hind = false) {
        const [x, y] = where;
        const scale = (far ? 0.83 : 1) * (1 - 0.09 * young) * (hind ? 1.08 : 0.9);
        const support = Math.min(0, 224 - y - 15.8 * Math.abs(Math.sin(turn)));
        at(pose(x, y + support, turn, scale), () => {
          paint(paw, linear(-7, -20, 7, -1, [
            [0, far ? teal : jade], [0.46, far ? deep : teal],
            [0.74, far ? material("#3b5c66", "#35445b") : material("#77a68e", "#667b7c")],
            [1, far ? rim : material("#435b5c", "#374052")]
          ]), rim, 1.38);
          clip(paw, () => {
            paint("M -1 -7 C 2 -11 10 -13 15 -10 C 18 -8 18 -4 14 -2 Q 7 -1 1 -3 Q -2 -4 -1 -7 Z",
              linear(2, -11, 7, -2, [[0, far ? jade : cream], [1, far ? deep : fawn]]));
            line("M 5 -8 Q 8 -6 7 -2 M 11 -9 Q 14 -7 13 -3", "#4d414974", 1.05);
            line("M -11 -13 Q -8 -16 -5 -16 M -8 -11 L -4 -13 M -2 -14 L 1 -13",
              "#d7efc486", 0.88);
            line("M -8 -4 Q -5 -3 -3 -4 M 9 -8 L 10 -7", "#fce8c37d", 0.73);
          });
        });
      }

      function forearm(socket, where, far, turn) {
        const dx = where[0] - socket[0] - 1;
        const dy = where[1] - 12 - socket[1];
        const d = Math.max(9, Math.hypot(dx, dy));
        const w = far ? 10 : 13.9;
        at(pose(socket[0], socket[1], -Math.atan2(dx, dy)), () => {
          const leg = path(`M ${-w} -7
            C ${-w - 2} ${d * 0.24} ${-w + 3} ${d * 0.52} -8 ${d * 0.72}
            Q -10 ${d * 0.77} -10 ${d * 0.86} Q -7 ${d * 0.86} -8 ${d + 1}
            C -6 ${d + 7} 5 ${d + 6} 8 ${d + 1}
            C 9 ${d * 0.74} ${w} ${d * 0.61} ${w - 1} ${d * 0.40}
            Q ${w + 3} ${d * 0.27} ${w} ${d * 0.17}
            Q ${w + 1} ${d * 0.02} ${w - 2} -8
            C 8 -17 -9 -17 ${-w} -7 Z`);
          paint(leg, linear(-11, 3, 13, d * 0.74, [
            [0, far ? deep : jade], [0.36, far ? teal : teal], [0.78, deep], [1, rim]
          ]), rim, far ? 1.24 : 1.4);
          clip(leg, () => {
            paint(`M -10 -6 C -5 -8 1 -5 2 1 C 5 ${d * 0.23} -1 ${d * 0.46} -3 ${d * 0.62}
              Q -4 ${d * 0.57} -5 ${d * 0.56} Q -8 ${d * 0.67} -7 ${d * 0.72}
              C -13 ${d * 0.52} -15 2 -10 -6 Z`, linear(-8, 1, -3, d * 0.62, [
              [0, far ? jade : mint], [1, "#acd9b900"]
            ]));
            line(`M -9 ${d * 0.34} Q -7 ${d * 0.45} -7 ${d * 0.52}
              M -4 ${d * 0.47} L -4 ${d * 0.60}
              M 6 ${d * 0.63} Q 3 ${d * 0.77} 3 ${d * 0.86}`, "#ddf4d258", 0.87);
            const glint = local(pose(socket[0], socket[1], -Math.atan2(dx, dy)), lightSource[0], lightSource[1]);
            bounce(glint[0], glint[1], 33, night * 0.54);
          });
        });
        if (far) foot(where, turn, true);
      }

      function paintBody() {
        paint(body, radial(104, 139, 126, 161, 82, [
          [0, jade], [0.30, teal], [0.67, deep], [1, rim]
        ]), rim, 1.78);
        clip(body, () => {
          paint(shoulderLight, linear(90, 136, 125, 161, [[0, mint], [0.57, jade], [1, "#88cbb200"]]));
          paint(`M 67 184 C 83 191 94 188 107 188 C 111 205 151 217 178 199 L 193 227 H 61 Z`,
            linear(79, 186, 119, 221, [[0, "#1f304820"], [1, "#1d233d93"]]));
          texture(backFibres, "#e5f4c96c", "#102c4361", 0.59);
          paint(bib, radial(137, 146, 151, 171, 57, [[0, pearl], [0.45, cream], [0.76, fawn], [1, fleeceShadow]]));
          clip(bib, () => {
            texture(ruffFibres, "#fff7d790", "#8a6d6b6c", 0.68);
            paint(`M 118 150 C 146 161 170 145 191 151 L 196 173
              C 171 187 147 186 123 168 Z`, linear(141, 156, 141, 186, [
              [0, "#302439ad"], [0.65, "#68334160"], [1, "#71435700"]
            ]));
          });
          paint(hip, radial(96, 171, 106, 181, 40, [
            [0, jade], [0.46, teal], [0.82, deep], [1, "#294751"]
          ]));
          clip(hip, () => {
            paint(`M 86 190 C 84 179 96 168 106 169 Q 103 172 104 174
              C 109 170 114 171 120 173 Q 113 174 111 178 Q 117 176 121 178
              C 113 181 110 185 107 190 Q 108 185 103 185 Q 94 188 91 197
              Q 88 193 90 189 Q 88 188 86 190 Z`,
              linear(92, 169, 110, 193, [[0, mint], [0.42, "#a1d4b491"], [1, "#88b9a200"]]));
            texture(hipFibres, "#e7efd38a", "#143d5567", 0.76);
            line("M 82 193 Q 85 200 93 204 M 91 178 Q 97 172 102 172 M 107 179 Q 112 175 117 175",
              "#daf2c37e", 1.01);
            line("M 104 209 Q 118 208 123 199 M 126 183 Q 130 188 128 195", "#142f487a", 1.13);
          });
          line("M 76 157 Q 81 148 92 145 M 97 141 Q 103 139 111 138", "#e0ecc58b", 1.28);
          settling(backSnow);
          dew(91, 147, 1.85, 0.26);
          dew(104, 146, 1.4, 0.78);
          dew(114, 167, 1.35, 0.49);
          bounce(bodyLight[0] + 125, bodyLight[1] + 178, 47, 0.17 + night * 0.76);
        });
      }

      function paintScarf() {
        const ember = weather("#e18258", "#bd6855", "#b46550");
        const rust = weather("#b74942", "#863d4c", "#884247");
        const silkLining = material("#73383f", "#522940");
        const thread = material("#f4bb7b", "#d69b6b");
        const flap = bodyPoint(125, 168);
        at(pose(flap[0], flap[1], 0.46 + 0.27 * gust + 0.14 * walking * Math.sin(gait - 0.9)
          + 0.24 * thrust - 0.18 * reach + 0.38 * sleep, 1, 1 - 0.25 * wet - 0.13 * sleep), () => {
          paint(scarfFlap, linear(-10, 1, 9, 22, [[0, silkLining], [0.42, ember], [0.78, rust], [1, silkLining]]), clothEdge, 1.45);
          clip(scarfFlap, () => {
            line("M -8 1 C -11 12 -8 22 -5 26 M 6 4 C 5 12 9 16 9 18 M -10 20 Q -3 23 7 18", thread, 0.84);
            line("M -3 7 C -6 11 -2 17 1 19 M -2 12 Q -7 12 -7 8 Q -3 8 -2 12 M -1 16 Q 3 14 3 10 Q -1 11 -1 16", "#ffdc9ac0", 0.83);
            for (let i = 0; i < 6; i++) {
              const yy = 21 + i * 0.8;
              line(`M -9 ${yy} Q -4 ${yy + 2} ${7 - i * 0.9} ${yy - 2}`, "#f2a77970", 0.45);
            }
          });
        });
        at(bodyPose, () => {
          c.translate(-125, -178);
          paint(scarf, linear(137, 147, 148, 179, [
            [0, silkLining], [0.31, ember], [0.52, rust], [0.73, ember], [1, clothEdge]
          ]), clothEdge, 1.62);
          clip(scarf, () => {
            paint(`M 104 151 C 125 168 141 167 158 164
              Q 174 161 188 147 L 191 151 C 179 170 148 179 123 169 Z`,
              linear(132, 156, 138, 174, [[0, "#63213c95"], [0.52, "#8733443d"], [1, "#451b3100"]]));
            paint(`M 110 154 C 129 165 148 168 164 164
              C 150 175 124 172 110 154 Z`, linear(138, 157, 143, 175, [
              [0, "#ffbb7eaa"], [0.5, "#ffb57d68"], [1, "#ff9b6500"]
            ]));
            texture(silkFibres, "#fff1c794", "#59283784", 0.59 + 0.18 * wear);
            line("M 115 162 C 131 178 158 179 178 166 M 121 157 Q 137 164 149 162", "#f6be8488", 0.78);
            layer(() => {
              c.setLineDash([1.4, 2.25]);
              line("M 111 156 C 126 174 151 177 173 166 Q 183 160 186 154", thread, 1.1);
            });
            for (const x of [118, 124, 130, 137]) {
              line(`M ${x} ${165 + (x - 118) * 0.35} l 1.1 2.9`, "#67253557", 0.7);
            }
            bounce(bodyLight[0] + 125, bodyLight[1] + 178, 36, night * 0.75);
          });
          at(pose(128, 163, 0.40, 0.9), () => {
            paint(knot, linear(-6, -7, 5, 7, [[0, ember], [0.44, rust], [1, clothEdge]]), clothEdge, 1.22);
            line("M -7 -3 Q -1 -5 5 -3 M -5 1 Q 0 1 4 3 M 6 -4 Q 9 -2 7 0", "#ffc891a4", 0.96);
          });
        });
      }

      function paintLamp() {
        at(lamp, () => {
          const gold = linear(-10, 8, 11, 25, [
            [0, "#fff0ae"], [0.23, "#cd9154"], [0.43, "#86492d"],
            [0.62, "#f4c578"], [0.82, "#c78e51"], [1, "#724031"]
          ]);
          line("M -1 -3 C -7 -4 -6 4 -1 5 C 5 5 5 -2 1 -2 Q 0 -2 -1 -1", "#592e38", 3.3);
          line("M -1 -3 C -7 -4 -6 4 -1 5 C 5 5 5 -2 1 -2 Q 0 -2 -1 -1", gold, 1.9);
          ellipse(-1.8, -3.2, 1.6, 1.45, "#f3c37c");
          paint(pod, linear(-9, 9, 7, 27, [
            [0, "#efb96c"], [0.48, "#9c5738"], [1, "#633545"]
          ]), "#542f37", 1.18);
          paint(podGlass, radial(-2.8, 14.5, -0.6, 17, 13, [
            [0, night > 0.7 ? "#ffffdc" : "#fff4b3"],
            [0.25, color("#ffcf73", "#fff5ac", night)],
            [0.55, color("#e9a24b", "#ffc963", night)],
            [0.82, color("#ad5e40", "#ef8e44", night)],
            [1, "#914835"]
          ]));
          clip(podGlass, () => {
            fade(0.50 + night * 0.32, () => {
              paint("M 0 5 L 1 16 L -5 24 L -8 13 Z", "#fff3b38c");
              paint("M 0 7 L 8 12 L 1 16 Z", "#fff9c37f");
              paint("M 1 16 L 10 17 L 5 26 L 0 28 Z", "#992f3274");
              paint("M -4 18 Q -2 14 0 13 Q 3 15 2 17 Q 1 22 -3 23 Q -5 21 -4 18 Z", "#fff4a0ad");
              ellipse(-4.8, 14, 1.9, 3.0, "#fffde2d1", 0.48);
              ellipse(-6.6, 17.2, 0.63, 0.85, "#fff8d5cd", 0.30);
            });
          });
          line("M 0 4 C -1 8 -8 13 -8 19 C -8 24 -3 28 0 30 M 0 4 C 0 8 8 13 8 19 C 8 24 3 28 0 30",
            "#713c39", 2.14);
          line("M -0.75 4 C -2 9 -8 13 -8 19 C -8 24 -3 28 0 30 M 0.75 4 C 2 9 8 13 8 19 C 8 24 3 28 0 30", gold, 1.35);
          line("M -10 11 Q 0 8 9 11 M -11 22 Q -1 28 10 22", gold, 1.34);
          line("M -8.6 12.5 Q -12 16 -11 20 M 2 27.6 L 4.5 26.4", "#ffe5a1b5", 0.88);
          ellipse(0, 28, 1.3, 1.55, "#ffdc90");
        });
      }

      function paintEar(far) {
        paint(ear, linear(-29, -56, 10, 13, [
          [0, far ? jade : mint], [0.29, jade], [0.61, teal], [1, deep]
        ]), rim, 1.63);
        clip(ear, () => {
          paint(earInset, radial(-20, -38, -10, -25, 43, [
            [0, material("#f5c1a2", "#ce9b95")], [0.40, blush], [0.74, material("#aa686d", "#7e536c")],
            [1, material("#603f56", "#46344f")]
          ]), "#633f5668", 1.1);
          paint(`M -26 -58 C -19 -54 -7 -40 -3 -31
            C 6 -20 11 -9 6 -3 Q 4 1 -1 2
            C 6 -9 -7 -23 -11 -31 C -18 -44 -23 -52 -26 -58 Z`,
            linear(-21, -50, 8, -9, [[0, "#fff3c6cf"], [0.68, "#f2b29982"], [1, "#e7938400"]]));
          line("M -24 -51 C -21 -41 -21 -36 -20 -28 Q -18 -15 -16 -12", "#8a485c99", 1.26);
          line("M -18 -43 C -14 -40 -13 -36 -10 -32 M -13 -34 Q -12 -31 -11 -28 M -6 -24 Q -4 -21 -3 -19",
            "#ffddba77", 0.87);
          paint(earFluff, linear(-13, -14, 9, 9, [[0, pearl], [0.45, cream], [1, teal]]));
          texture(earFibres, "#fff5d7a4", "#31526565", far ? 0.45 : 0.73);
          line("M -27 -60 C -28 -54 -25 -47 -24 -42 M -19 -56 Q -13 -50 -7 -43 M -18 -13 Q -15 -4 -9 0",
            "#f5f3c4a7", 1.07);
          settling(earSnow);
          dew(-24, -49, 1.36, 0.1);
          dew(-15, -47, 1.52, 0.38);
        });
      }

      function eye(x, y, scaleX, scaleY, far) {
        at(pose(x, y, far ? 0.17 : -0.13, scaleX, scaleY), () => {
          const u = lid;
          const lidLine = "M -17.7 0.9 C -10 7.7 8 9.0 18 1.5";
          if (u > 0.974) {
            line("M -16.6 2.2 C -8 11 8 11 17.4 3", "#a96f7162", 2.9);
            line(lidLine, ink, 2.1);
            line("M -17.1 1.7 Q -20 1 -22 -2 M -15.3 3.0 Q -18 3.1 -20.1 1.3", ink, 1.24);
            line("M -8 9 Q -2 11 4 10", "#fff6dba4", 1.03);
            return;
          }
          const aperture = path(`M -18 1 C -16 ${mix(-11, 6.4, u)} -9 ${mix(-18, 8, u)} 1 ${mix(-17, 7.9, u)}
            C 12 ${mix(-17, 7.6, u)} 18 ${mix(-8, 4.6, u)} 19 1
            C 19 ${mix(9, 4.2, u)} 12 ${mix(17, 7.8, u)} 2 ${mix(17, 8.5, u)}
            C -8 ${mix(17, 8.5, u)} -16 ${mix(11, 5.6, u)} -18 1 Z`);
          fade(1 - 0.4 * u, () => {
            ellipse(-1, 0, 24, 22, radial(-3, -2, -1, 0, 23, [
              [0, "#9b575a8e"], [0.64, "#b76d5863"], [1, "#b1756800"]
            ]), -0.15);
          });
          paint(aperture, linear(0, -16, 3, 16, [
            [0, "#6d4660"], [0.36, "#dec6b1"], [0.84, "#fff0cf"], [1, "#b68173"]
          ]), ink, 2.6);
          clip(aperture, () => {
            const ix = 3 + 4.1 * gaze + eating * 1.3;
            const iy = 0.3 + 2.2 * gazeDown + 3.25 * eating;
            ellipse(ix, iy, 15.7, 16.6, radial(ix + 2, iy + 5, ix, iy, 16.7, [
              [0, "#ffe5a1"], [0.35, "#e9b56b"], [0.62, "#b57a50"], [0.82, "#865638"], [1, "#422c3b"]
            ]), -0.1);
            for (let i = 0; i < 27; i++) {
              const angle = 0.13 + i * tau / 27;
              const dx = Math.cos(angle);
              const dy = Math.sin(angle);
              const length = 10.3 + 3.0 * hash(9124 + i);
              const tone = dy > -0.28 ? (i % 3 === 0 ? "#fff0aeac" : "#ffe0a163") : "#dba97465";
              const p = new Path2D();
              p.moveTo(ix + dx * length, iy + dy * length * 1.05);
              p.quadraticCurveTo(ix + dx * 14.6 - dy, iy + dy * 14.7 + dx * 0.7, ix + dx * 15, iy + dy * 15.7);
              line(p, tone, i % 3 === 0 ? 0.73 : 0.45);
            }
            at(pose(ix - 0.6, iy - 1.4, 0.12, 1), () => {
              paint(`M 0 -13 C 6 -13 9 -7 9 0 C 8 6 4 12 0 13
                C -5 13 -9 7 -9 0 C -9 -7 -6 -13 0 -13 Z`, radial(-2, -7, 0, 0, 14, [
                [0, "#3a3148"], [0.46, "#252637"], [1, "#201f2c"]
              ]));
            });
            paint(`M -20 -7 Q -2 -19 20 -8 L 20 -3 C 6 -11 -10 -8 -20 2 Z`,
              linear(0, -15, 0, -1, [[0, "#201d38ab"], [1, "#35293c00"]]));
            ellipse(ix - 5.1, iy - 7.7, 5.3, 3.75, "#ffffffeb", -0.44);
            ellipse(ix - 6.9, iy - 8.5, 2.0, 1.24, "#fffdf0", -0.39);
            ellipse(ix + 6.0, iy + 5.6, 2.15, 1.38, night > 0.66 ? "#fff0a3db" : "#ffedc4b8", -0.63);
            ellipse(ix + 2.8, iy + 9, 0.97, 0.73, "#f9e9b690");
          });
          line(`M -18 1 C -18 ${mix(-9, 5.2, u)} -9 ${mix(-17.5, 8, u)} 0 ${mix(-17, 7.9, u)}
            C 10 ${mix(-17, 7.7, u)} 17 ${mix(-10, 4.3, u)} 19 0.6`, ink, 2.22);
          line("M -17 1.5 Q -21 0.2 -22 -3", ink, 1.34);
          fade(1 - u, () => line("M -9 15 Q -3 19 6 17 M 10 14.7 L 13 12.8", "#fff3caab", 1.18));
        });
      }

      function paintFace() {
        paint(head, radial(-26, -39, -11, -13, 79, [
          [0, jade], [0.34, teal], [0.68, deep], [1, rim]
        ]), rim, 1.82);
        clip(head, () => {
          paint(crown, linear(-27, -47, 4, -18, [[0, mint], [0.56, jade], [1, "#64ae9a10"]]));
          paint("M -69 9 C -56 18 -33 7 -19 1 C -19 10 -30 23 -38 26 Q -45 32 -57 34 L -75 21 Z",
            linear(-65, 9, -43, 30, [[0, jade], [0.38, teal], [1, deep]]));
          paint(mask, radial(18, -17, 27, 10, 76, [
            [0, pearl], [0.39, cream], [0.72, fawn], [1, fleeceShadow]
          ]));
          clip(mask, () => {
            paint(cheekLocks, linear(-40, 11, -19, 43, [
              [0, pearl], [0.52, "#fff1cc87"], [1, "#ffebd300"]
            ]));
            paint(`M 8 43 C 20 47 40 44 48 36 Q 54 31 59 27 L 70 35 L 67 58 H 2 Z`,
              linear(18, 39, 28, 54, [[0, "#a3656550"], [1, "#754f6c9e"]]));
            ellipse(47, 13, 23 + chew * 1.4, 15.5 + chew * 1.5,
              radial(47, 12, 47, 13, 23, [[0, "#de8d7393"], [0.44, "#df947a51"], [1, "#e1a28500"]]), -0.2);
            ellipse(-14, 17, 20.5, 12.6,
              radial(-10, 17, -14, 17, 20.5, [[0, "#e5a08e75"], [1, "#dca29300"]]), -0.37);
            paint(`M 39 -16 C 49 -14 52 -8 59 -5 C 66 -1 70 5 68 10
              C 64 12 60 8 53 8 Q 41 9 39 5 Q 44 1 39 -4 Q 35 -7 39 -16 Z`,
              radial(57, 3, 53, 4, 23, [[0, pearl], [0.58, "#fff1c098"], [1, "#fae2b500"]]));
          });
          paint(crest, linear(-15, -43, 0, -20, [
            [0, mint], [0.38, pearl], [0.78, cream], [1, jade]
          ]));
          line("M -17 -43 Q -5 -40 1 -34 M -4 -32 Q 0 -29 0 -26 M -45 -30 Q -41 -36 -34 -39 M -52 -18 Q -51 -22 -48 -26",
            "#f8f5ce8c", 0.94);
          texture(faceFibres, "#fff8dc71", "#714b5e61", 0.56);
          fade(old * 0.75, () => {
            paint(`M -47 -26 C -41 -35 -32 -45 -20 -45 Q -8 -45 -2 -37
              Q -10 -40 -16 -38 Q -8 -35 -7 -32 Q -14 -36 -22 -33
              C -30 -30 -34 -26 -39 -20 Q -39 -25 -36 -29 Q -41 -28 -47 -26 Z
              M -46 25 Q -33 26 -23 22 Q -28 27 -34 29 Q -26 29 -19 26
              C -26 35 -31 34 -37 34 Z`, linear(-31, -43, -25, 36, [[0, "#f6efe2"], [0.57, "#c9d9d4b1"], [1, "#fff1de"]]));
          });
          line("M -68 13 Q -61 15 -53 11 M -54 25 Q -45 23 -42 20 M -42 28 Q -38 26 -35 25 M -28 34 Q -19 33 -13 30",
            "#ffeed3a8", 1.09);
          line("M -47 31 Q -42 34 -35 33 M -18 43 Q -8 42 -4 39 M 27 45 Q 35 43 40 39",
            "#885b6779", 1.1);
          settling(browSnow);
          dew(-35, -29, 1.6, 0.2);
          dew(-20, -39, 1.4, 0.56);
          dew(31, -32, 1.15, 0.8);
          bounce(headLight[0], headLight[1], 58, night * 0.65);
          at(pose(0, -1.7 * alert + 1.4 * lid, -0.012 * gaze), () => {
            paint(`M -2 -29 C 3 -37 14 -38 22 -31 Q 20 -28 16 -29 Q 10 -32 5 -29
              Q 0 -25 -2 -29 Z`, linear(4, -35, 9, -25, [[0, pearl], [1, fawn]]));
            paint(`M 35 -30 Q 40 -35 45 -30 Q 47 -28 46 -26 Q 40 -30 35 -28 Z`,
              linear(40, -33, 44, -27, [[0, pearl], [1, cream]]));
            fade(old * 0.64, () => {
              line("M -1 -30 Q 6 -37 16 -33 M 5 -32 L 9 -34 M 36 -30 Q 41 -34 45 -29", "#fff2e0", 1.2);
            });
          });
          eye(44.5, -15, 0.455, 0.65, true);
          eye(15.0 - 0.6 * young, -9, 1 + 0.075 * young, 1 + 0.072 * young, false);

          for (const [x, y, size] of [[48, 9, 1.25], [53, 12, 1], [45, 14, 1.05], [56, 16, 0.67], [48, 18, 0.78],
            [-11, 16, 0.96], [-6, 14.4, 0.82], [-7, 19.1, 0.68]]) {
            ellipse(x, y, size, size * 0.76, "#985d5b89", -0.33);
            ellipse(x - 0.3, y - 0.52, size * 0.54, size * 0.22, "#fff0c7a5", -0.26);
          }
          const open = chew * 5.7;
          const smile = 1.45 * alert * (1 - sleep);
          if (open > 0.24) {
            const lips = path(`M 39 25 Q 47 28 57 21
              C 59 ${24 + open * 0.57} 54 ${27 + open} 48 ${27 + open}
              Q 42 ${28 + open * 0.59} 39 25 Z`);
            paint(lips, material("#64394b", "#4c3048"), "#7e4b53", 0.76);
            clip(lips, () => {
              ellipse(49, 28 + open * 0.7, 6.4, 2.3, "#de8c83", -0.18);
              line("M 43 27 Q 48 29 53 25", "#fff1d1b6", 0.88);
            });
          }
          line(`M 66.5 13.6 Q 64 20 57 21 C 51 ${25 + open * 0.30} 46 ${30 + open * 0.13} 39 ${25 - smile}`,
            material("#724650", "#50324a"), 1.36);
          line("M 48 31 Q 53 30 55 28", "#fff1ce9c", 0.94);
          paint(nose, linear(63, 0, 68, 16, [
            [0, material("#a66975", "#91667b")], [0.32, material("#74505e", "#654965")],
            [0.70, ink], [1, material("#412d41", "#2d233b")]
          ]), ink, 1.04);
          clip(nose, () => {
            ellipse(63.8, 4.1, 3, 1.48, "#f6c5baa7", -0.31);
            ellipse(64.5, 3.7, 1.37, 0.68, "#fff0d2c2", -0.28);
            line("M 71 8.5 Q 70 11.3 67 12.7", "#d49893a6", 0.83);
          });
          line(`M 51 ${15 + chew * 0.8} Q 61 ${13 + chew * 0.5} 68 15.2
            M 51 ${19 + chew * 0.8} Q 60 18 66 20.9`, "#fff6d8bf", 0.69);
        });
        line("M 64 16 Q 72 14 77 15 M 62 20 Q 69 20 74 23", material("#c3aa8f", "#a09794"), 0.58);
      }

      function paintFruit() {
        const food = typeof r.food === "string" ? r.food.toLowerCase() : "";
        const berry = /berry|berries|莓/.test(food);
        const apple = /apple|苹果/.test(food);
        const high = berry ? "#f8beca" : apple ? "#ffd69d" : "#fff3b0";
        const ripe = berry ? "#cc6889" : apple ? "#d76e58" : "#f69f52";
        const peel = berry ? "#8d456f" : apple ? "#ad4049" : "#c96145";
        const shade = berry ? "#603553" : apple ? "#793441" : "#8e443c";
        const bitten = offer > 0.59;
        const shell = bitten ? fruitBitten : fruitWhole;
        fade(smooth(0.16, 0.69, eating), () => {
          at(pose(fruitX, fruitY, -0.21 + 0.095 * Math.sin(t * 3.1 - 0.6) + 0.08 * chew,
            mix(0.79, 1, grip) * (1 - 0.20 * smooth(0.62, 1, offer))), () => {
            line("M -1 -11 Q -4 -18 -1 -22", "#79493d", 2.62);
            line("M -2 -15 Q -3 -18 -1 -21", "#c19b6b", 1.08);
            paint(fruitLeaf, linear(5, -25, 12, -14, [
              [0, mint], [0.5, teal], [1, deep]
            ]), rim, 1.05);
            line("M 1 -14 Q 6 -20 14 -23 M 5 -18 L 5 -21 M 8 -20 L 11 -19", "#e2f3b692", 0.76);
            paint(shell, radial(-7.5, -6, -2.5, 1, 24, [
              [0, high], [0.31, ripe], [0.68, peel], [1, shade]
            ]), shade, 1.23);
            clip(shell, () => {
              paint("M -16 -5 C -15 -11 -8 -15 -3 -12 C 0 -11 1 -9 0 -7 C -5 -9 -10 -3 -12 0 Q -16 1 -16 -5 Z",
                linear(-10, -12, -9, 0, [[0, "#ffefc6bd"], [1, "#ffebc300"]]));
              paint("M -13 6 C -9 12 -1 13 3 13 C 10 13 15 9 17 4 Q 18 16 8 20 H -11 Z", "#7530483d");
              for (let i = 0; i < 24; i++) {
                const x = -16 + hash(10001 + i * 3) * 31;
                const y = -11 + hash(10002 + i * 3) * 24;
                ellipse(x, y, 0.28 + hash(10003 + i * 3) * 0.34, 0.42, i % 4 ? "#fff0bc66" : "#9f48515e");
              }
              line("M -13 -4 Q -11 -8 -7 -9 M -5 -9 L -4 -9", "#fff8cfb6", 1.23);
              line("M -2 15 Q 3 15 6 13", "#ffcf9b68", 0.83);
              if (bitten) {
                paint("M 4 -14 Q 3 -10 7 -8 Q 7 -5 11 -3 Q 12 1 18 2 L 22 -7 L 15 -16 Z",
                  linear(9, -12, 14, 2, [[0, "#fff5cf"], [1, "#f4bb8e"]]));
              }
            });
            line("M -7 -12 Q -4 -10 1 -11", "#8d4b4d96", 0.9);
          });
        });
      }

      layer(() => {
        c.lineJoin = "round";
        c.lineCap = "round";
        c.setLineDash([]);

        at(tailPose, paintTail);
        foot(hindFar, stepHF.bend - 0.20 * thrust + 0.2 * reach, true, true);
        forearm(bodyPoint(176, 167), foreFar, true, stepFF.bend + 0.18 * reach + 0.49 * grip);
        at(bodyPose, () => {
          c.translate(-125, -178);
          paintBody();
        });
        foot(hindNear, stepHN.bend - 0.22 * thrust + 0.22 * reach + 0.025 * sleep, false, true);
        forearm(bodyPoint(164, 174), foreNear, false, 0);
        paintScarf();
        paintLamp();

        at(headPose, () => {
          const twitch = Math.sin(t * 16.8) * (0.035 * alert + 0.014 * cold)
            * (0.25 + 0.75 * Math.sin(t * 2.5 - 0.8) ** 6);
          const earBase = 0.030 * Math.sin(t * 2.55 - 0.43) + 0.04 * walking * Math.sin(gait - 1.22);
          at(pose(24, -31, 0.035 - earBase + 0.13 * alert + 0.15 * gust + 0.78 * sleep
            + 0.12 * wet + 0.13 * reach - 0.18 * thrust, 0.76 - young * 0.035, 0.85 - young * 0.042), () => {
            c.scale(-1, 1);
            paintEar(true);
          });
          at(pose(-18, -29, earBase + 0.108 * alert + twitch + 0.14 * gust - 0.91 * sleep
            - 0.096 * wet - 0.10 * cold + 0.15 * thrust - 0.115 * reach, 1 + 0.018 * young, 1 - 0.065 * young), () => {
            paintEar(false);
          });
          paintFace();
        });

        if (eating > 0.16) paintFruit();
        foot(foreNear, stepFN.bend * (1 - grip) - 0.39 * tuck + 0.19 * reach - 0.87 * grip, false);
      });
    };
  })()
});