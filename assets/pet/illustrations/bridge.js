Kaka.define({
  type: "object",
  name: "灌溉水槽",
  use: "harvest",

  draw(c, env = {}, r = {}, a = {}) {
    // 集雨桶靠水位差给育苗床供水。木匠把提闸的手柄锤成了一片豆叶。
    const tau = Math.PI * 2;
    const number = (v, fallback = 0) => Number.isFinite(v) ? v : fallback;
    const clamp = v => Math.max(0, Math.min(1, v));
    const mix = (x, y, u) => x + (y - x) * u;
    const wrap = (v, period) => ((v % period) + period) % period;
    const smooth = (lo, hi, v) => {
      const u = clamp((v - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };

    const t = number(r.time);
    const dt = Math.max(0, Math.min(0.12, number(a.dt, 1 / 60)));
    const memo = a.state ? (a.state.irrigationTrough ||= {}) : {};

    function ease(key, target, rate) {
      const v = mix(number(memo[key], target), target, 1 - Math.exp(-rate * dt));
      memo[key] = v;
      return v;
    }

    function seed(i) {
      let h = Math.imul((i | 0) ^ 0x42f98515, 0x45d9f3b);
      h = Math.imul(h ^ (h >>> 16), 0x45d9f3b);
      return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
    }

    const rain = ease("rain", env.rain || env.sky === "rain" ? 1 : 0, 2.3);
    const snow = ease("snow", env.snow || env.sky === "snow" ? 1 : 0, 1.9);
    const dark = ease("dark", env.night ? 1 : 0, 2.7);
    const sun = ease("sun", env.sun || env.sky === "sun" ? 1 : 0, 2.6) * (1 - dark);
    const wind = ease("wind", clamp(number(env.wind)), 2.8);
    const wear = ease("wear", (r.stage === "worn" ? 0.79 : r.stage === "used" ? 0.40 : 0.035) +
      0.20 * clamp(number(r.wear)), 2.6);

    const using = r.action === "use";
    if (!Number.isFinite(memo.started)) memo.started = a.state ? t - (using ? 1.04 : 0) : -1.04;
    if (using && memo.using === false) memo.started = t - 0.02;
    memo.using = using;
    const cycle = wrap(t - memo.started, 3.65);
    const lift = smooth(0.06, 0.62, cycle) * (1 - smooth(2.35, 2.99, cycle));
    const gate = ease("gate", using ? lift : 0, using ? 12 : 7.6);
    const channelFlow = ease("channel", smooth(0.10, 0.83, gate), 8.6);
    const lipFlow = ease("lip", channelFlow, 7.1);
    const rootFlow = ease("root", lipFlow, 7.4);
    const wetSoil = ease("soil", clamp(rain * 0.56 + rootFlow * 0.91), 1.05);
    const level = ease("level", clamp(0.58 + rain * 0.40 - channelFlow * 0.28), 0.94);

    const distance = number(env.kakaDistance, Math.hypot(
      number(env.kakaDx, 1000), number(env.kakaDy, 1000)
    ));
    const visitor = !!env.hover || (!!env.kakaPresent && distance < (memo.visitor ? 96 : 80));
    if (visitor && !memo.visitor) memo.perch = a.state ? t : 0;
    memo.visitor = visitor;
    const birdPresence = ease("bird", visitor ? 1 : 0, visitor ? 5.5 : 3.7);
    const sipTime = wrap(t - number(memo.perch, t), 3.16);
    const sip = (smooth(0.53, 0.94, sipTime) - smooth(1.10, 1.43, sipTime)) +
      0.83 * (smooth(1.55, 1.79, sipTime) - smooth(1.93, 2.22, sipTime));
    const birdPitch = sip * (0.97 + (1 - level) * 0.10) + 0.022 * Math.sin(t * 3.3);
    const billContactX = 66 + 26 * Math.cos(birdPitch) + 10 * Math.sin(birdPitch);
    const billContactY = 61 + 26 * Math.sin(birdPitch) - 10 * Math.cos(birdPitch);

    const lampX = 43.5;
    const lampY = 157.5;
    const ember = (0.15 + dark * 0.85) * (0.96 + 0.025 * Math.sin(t * 8.3) + 0.015 * Math.sin(t * 13));
    const waterY = 93.2 - level * 10.1 + 0.32 * Math.sin(t * 1.8);
    const waterRX = 49.8 + level * 5.3;
    const waterRY = 17.7 + level * 2.9;

    function color(fresh, aged, soaked, dusk) {
      const f = parseInt(fresh, 16);
      const g = parseInt(aged, 16);
      const w = parseInt(soaked, 16);
      const n = parseInt(dusk, 16);
      function component(shift) {
        return Math.round(mix(mix(mix((f >> shift) & 255, (g >> shift) & 255, wear),
          (w >> shift) & 255, rain * 0.69), (n >> shift) & 255, dark * 0.73));
      }
      return `rgb(${component(16)},${component(8)},${component(0)})`;
    }

    function linear(x0, y0, x1, y1, ...colors) {
      const gradient = c.createLinearGradient(x0, y0, x1, y1);
      colors.forEach((value, i) => {
        if (Array.isArray(value)) gradient.addColorStop(value[0], value[1]);
        else gradient.addColorStop(i / (colors.length - 1), value);
      });
      return gradient;
    }

    function radial(x, y, radius, ...colors) {
      const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
      colors.forEach((value, i) => gradient.addColorStop(i / (colors.length - 1), value));
      return gradient;
    }

    const path = d => typeof d === "string" ? new Path2D(d) : d;

    function paint(d, fill, edge, width = 1) {
      const p = path(d);
      if (fill) {
        c.fillStyle = fill;
        c.fill(p);
      }
      if (edge) {
        c.strokeStyle = edge;
        c.lineWidth = width;
        c.stroke(p);
      }
    }

    function line(d, edge, width = 1) {
      paint(d, null, edge, width);
    }

    function ellipse(x, y, rx, ry, turn = 0) {
      const p = new Path2D();
      p.ellipse(x, y, rx, ry, turn, 0, tau);
      return p;
    }

    function dot(x, y, rx, ry, fill, turn = 0) {
      paint(ellipse(x, y, rx, ry, turn), fill);
    }

    function at(x, y, turn, f) {
      c.save();
      c.translate(x, y);
      if (turn) c.rotate(turn);
      f();
      c.restore();
    }

    function alpha(k, f) {
      if (k < 0.001) return;
      c.save();
      c.globalAlpha *= clamp(k);
      f();
      c.restore();
    }

    function clipped(d, f) {
      c.save();
      c.clip(path(d));
      f();
      c.restore();
    }

    const contour = color("46302d", "423633", "322931", "211e2d");
    const umber = color("653f35", "645850", "4d3537", "372b38");
    const cedar = color("ad6946", "907b66", "74483b", "67463d");
    const honey = color("daa66b", "b5a388", "9f7153", "9a6d53");
    const cutWood = color("f4cc91", "deccb0", "be8e67", "c5a177");
    const oxidized = color("466c65", "526c64", "365957", "344d58");
    const iron = color("39494a", "4e5051", "2b4048", "2c3648");
    const rimMetal = color("a9b0a0", "959b86", "839992", "71878d");
    const brass = color("d0a774", "a4986c", "ab8b64", "9e7a61");
    const frost = color("fcf7e6", "f8f4e6", "eef1e9", "c7d8e9");
    const frostShade = color("abbfc3", "b4c5c3", "9db5c0", "738eaa");
    const waterEdge = color("9cf1dc", "99e6d5", "83d8d2", "6fb1bf");

    function warmth(d, strength = 1) {
      paint(d, radial(lampX + 1, lampY + 1, 45,
        `rgba(255,195,117,${0.65 * ember * strength})`,
        `rgba(255,153,68,${0.22 * ember * strength})`, "#ff8e4000"));
    }

    function rivet(x, y, s, green = false) {
      dot(x + s * 0.18, y + s * 0.31, s * 1.25, s * 0.98, "rgba(33,29,34,.68)");
      dot(x, y, s, s * 0.78, linear(x - s, y - s, x + s, y + s,
        green ? "#c1c6a0" : "#f4d9a0", green ? oxidized : brass, "#5d5149"), -0.16);
      dot(x - 0.31 * s, y - 0.31 * s, s * 0.28, s * 0.14, "#ffdcb0", -0.24);
    }

    function moss(x, y, scale, n, opacity) {
      alpha(opacity, () => at(x, y, 0, () => {
        c.scale(scale, scale);
        paint("M-9 1 Q-10 -1 -7 -2 Q-6 -4 -3 -2 Q-1 -5 2 -3 " +
          "Q4 -4 5 -2 Q9 -4 10 0 Q12 2 8 3 Q6 5 3 3 Q0 6 -2 3 Q-7 5 -9 1Z",
          linear(0, -4, 0, 5, color("a5af72", "aab089", "8fa674", "70867d"),
            color("6c8658", "758b70", "4f795e", "4a6b61"), "#3b5647"));
        for (let i = 0; i < 14; i++) {
          const dx = seed(n + 3 * i) * 17 - 8;
          const dy = seed(n + 3 * i + 1) * 4 - 1.6;
          const d = 0.22 + seed(n + 3 * i + 2) * 0.70;
          dot(dx, dy, d, d * 0.49, i % 3 === 1 ? "#c0bf83" : "#597956", -0.31);
        }
      }));
    }

    function timber(d, x0, y0, x1, y1, front, n) {
      const p = path(d);
      paint(p, linear(x0 - 8, y0, x0 + 9, y0 + 5,
        front ? honey : cedar, front ? cedar : umber, umber, contour), contour, 1.55);
      clipped(p, () => {
        for (let i = 0; i < 10; i++) {
          const k = -13 + i * 2.89;
          const bend = (seed(n + i * 13) - 0.5) * 12;
          line(`M${x0 + k} ${y0} C${mix(x0, x1, 0.31) + k + bend} ${mix(y0, y1, 0.29)}
            ${mix(x0, x1, 0.63) + k - bend * 0.43} ${mix(y0, y1, 0.66)} ${x1 + k} ${y1}`,
          i % 3 === 0 ? "rgba(246,207,147,.42)" : "rgba(63,37,36,.37)", i % 3 === 0 ? 0.75 : 0.66);
        }
        paint(p, linear(x0, y0, x1, y1,
          "rgba(39,28,32,.26)", "rgba(67,46,42,0)", "rgba(183,166,118,.10)", "rgba(47,47,43,.32)"));
        warmth(p, 0.84);
        if (front) {
          moss(x1 - 8, y1 - 6, 0.64, n + 55, 0.17 + wear * 0.63);
          alpha(wear, () => line(`M${x1 - 1} ${y1} l-2.5 -9 l1.2 -4 l-2.1 -7 m2 10 l2.7 -3`,
            "#493b38", 0.93));
        }
      });
    }

    function trestle() {
      timber("M65 131 L79 134 Q73 163 70 190 Q69 195 74 201 L72 205 L55 206 " +
        "Q53 203 55 199 L59 181 L61 154Z", 70, 130, 63, 206, false, 201);
      timber("M119 135 L132 131 Q133 153 139 179 L145 199 Q144 204 139 205 " +
        "L126 205 L123 200 Q125 190 123 181Z", 126, 132, 135, 206, false, 242);
      paint("M53 197 L61 190 L134 188 L144 193 L142 201 L56 207Z",
        linear(82, 190, 84, 205, cedar, umber, contour), contour, 1.2);
      paint("M111 211 L127 201 L168 199 L181 205 L178 216 L116 220Z",
        linear(138, 200, 147, 219, honey, cedar, umber), contour, 1.4);
      line("M121 215 L173 209 M126 211 Q140 206 155 207", "rgba(241,198,145,.37)", 0.9);

      timber("M49 144 Q55 142 65 148 Q58 176 51 202 Q49 208 50 213 " +
        "L56 217 L54 221 Q48 223.1 31 222.6 Q26 222 27 218 Q29 215 32 212 " +
        "Q36 201 38 188Z", 54, 145, 39, 223, true, 286);
      timber("M98 152 L114 147 Q121 178 124 194 Q127 205 132 211 " +
        "Q138 214 140 219 L137 222 Q132 223.2 115 222.7 Q110 222 110 218 " +
        "L112 211 Q108 185 98 152Z", 108, 150, 123, 223, true, 316);
      paint("M39 189 Q60 187 81 190 L120 189 Q124 189 124 193 L123 200 " +
        "Q96 201 73 202 Q56 200 39 203 L36 200Z",
        linear(66, 188, 66, 204, honey, cedar, umber, contour), contour, 1.3);
      line("M40 191 Q53 189 70 192 Q94 192 121 190", "rgba(255,217,161,.56)", 0.92);
      line("M42 199 Q58 195 73 197 Q95 200 120 196 M55 194 Q68 193 77 195",
        "rgba(79,47,36,.63)", 0.82);

      paint("M34 209 Q43 212 51 208 L50 214 Q42 217 31 215Z",
        linear(32, 209, 51, 216, rimMetal, oxidized, iron), contour, 0.8);
      paint("M111 210 Q122 212 131 207 L134 214 Q125 219 110 217Z",
        linear(110, 211, 130, 219, rimMetal, oxidized, iron), contour, 0.8);
      rivet(42, 195, 2.15, true);
      rivet(116, 195, 1.93, true);
      rivet(43, 212, 1.25, true);
      rivet(123, 213, 1.32, true);

      timber("M159 145 L169 147 L172 196 L163 200 L159 194Z",
        163, 145, 166, 200, false, 350);
      paint("M162 164 L172 163 L153 192 L148 192 L145 189Z",
        linear(157, 167, 161, 190, honey, cedar, umber), contour, 1.2);
      rivet(164, 169, 1.37);
    }

    const bedRim = path("M157 197 Q163 188 172 184 Q192 181 222 181 " +
      "Q231 182 239 190 Q242 193 237 199 Q226 204 202 205 Q184 208 169 206 Q159 205 157 201Z");
    const earth = path("M166 196 Q169 190 178 187 Q197 184 222 185 " +
      "Q228 186 233 191 Q235 194 229 197 Q220 200 201 201 Q181 204 170 201 Q164 200 166 196Z");

    function nursery() {
      const box = path("M157 198 Q163 195 169 196 L234 190 L240 193 " +
        "Q239 202 236 213 Q235 216 231 217 L185 222.3 Q171 224 160 217 Q158 215 158 210Z");
      paint(box, linear(169, 196, 172, 224, honey, cedar, umber, contour), contour, 1.65);
      clipped(box, () => {
        paint("M156 200 Q163 205 175 206 L176 224 L154 223Z", "rgba(65,41,40,.25)");
        paint("M157 198 Q169 211 192 206 Q220 205 241 197 L244 202 " +
          "Q217 210 190 209 Q169 214 156 205Z", "rgba(51,38,34,.31)");
        for (let i = 0; i < 5; i++) {
          line(`M159 ${204 + i * 2.9} Q171 ${212 + i * 2.9} 190 ${208 + i * 2.9}
             Q221 ${207 + i * 2.2} 240 ${200 + i * 2.8}`,
          i % 2 ? "rgba(235,199,147,.34)" : "rgba(70,43,37,.39)", 0.72);
        }
        moss(223, 214, 0.77, 401, 0.22 + wear * 0.59);
        moss(170, 216, 0.47, 431, wear * 0.68);
      });
      line("M176 211 L177 220 M226 205 L225 217", "rgba(70,44,39,.64)", 1.02);
      rivet(181, 212, 1.8);
      rivet(222, 209, 1.38, true);
      paint(bedRim, linear(167, 184, 201, 208, cutWood, honey, cedar), contour, 1.55);
      paint(earth, linear(176, 185, 182, 201,
        color("6f493b", "685147", "503a37", "393040"),
        color("986344", "81604a", "65483a", "5a3d3d"), "#483333"), umber, 1);
      clipped(earth, () => {
        dot(194, 195.5, 23, 7.7, radial(194, 195.5, 22,
          `rgba(50,37,39,${0.85 * wetSoil})`, `rgba(62,41,37,${0.70 * wetSoil})`,
          "rgba(75,50,42,0)"), -0.13);
        for (let i = 0; i < 58; i++) {
          const x = 165 + seed(469 + i * 9) * 70;
          const y = 184.5 + seed(470 + i * 9) * 19;
          const d = 0.22 + seed(471 + i * 9) * 1.18;
          dot(x, y, d, d * 0.43,
            i % 4 === 0 ? "#9c8063" : i % 3 === 0 ? "#ba9068" : "rgba(57,39,40,.64)", -0.18);
        }
        dot(210, 194, 6.7, 2.5, "rgba(45,38,34,.54)", -0.09);
        line("M203 195 Q206 192 212 193 M181 192 Q185 189 190 190 M217 198 q4 -.4 7 -1.6",
          "rgba(201,154,104,.47)", 0.7);
        alpha(wetSoil, () => {
          dot(192.5, 196.6, 6.9, 2.5, "rgba(92,135,115,.29)", -0.1);
          line("M187 196.9 Q190 195 194 195.8 M195 197.5 l3 -.7",
            "rgba(170,213,177,.53)", 0.66);
        });
      });
      line("M160 199 Q166 205 177 204.7 Q198 206 228 200", "rgba(255,221,163,.61)", 1);
      alpha(snow, () => {
        paint("M160 194 Q164 189 170 187 Q180 183 188 184 Q191 182 197 183 " +
          "Q198 185 193 185.6 Q184 187 178 188.4 Q173 188 170 192 Q167 193 164 196Z",
          linear(175, 183, 175, 197, frost, "#e2e9df", frostShade), "rgba(101,126,128,.44)", 0.7);
        paint("M222 182 Q229 181 236 187 Q242 192 238 196 Q235 196 233 193 " +
          "Q234 191 231 189 Q228 187 225 188 Q221 187 222 182Z",
          linear(228, 181, 228, 196, frost, frostShade));
      });
    }

    const shell = path("M26 82 C25 68 52 54 85 54 C119 53 147 66 147 81 " +
      "Q146 97 143 115 L137 147 C134 159 111 168 86 168.7 " +
      "C62 169 41 160 36 149 Q33 142 31 123Z");
    const rim = path("M25.5 81 C25 67.2 51 54.7 83.5 54.7 C117 53.4 146.7 65.7 147.5 80.4 " +
      "C149.6 95.4 121.4 108.3 88 109 C54.5 109.5 26.6 97.3 25.5 81Z");
    const opening = path("M33.2 81 C33.1 70 56 62 84.4 61.5 C112.1 60.6 138.8 69 139.6 80.5 " +
      "C140.7 91.6 116.6 100.7 87.3 101.5 C59.1 102.4 34.2 93 33.2 81Z");

    function stavePoint(theta, h) {
      return {
        x: 86 + (60.5 - h * 9.8) * Math.cos(theta),
        y: 81.7 + 66.8 * h + (26.1 - 6.2 * h) * Math.sin(theta)
      };
    }

    function staveArc(from, to, h) {
      const start = stavePoint(from, h);
      const mid = stavePoint((from + to) / 2, h);
      const end = stavePoint(to, h);
      return `Q${2 * mid.x - 0.5 * (start.x + end.x)} ${2 * mid.y - 0.5 * (start.y + end.y)} ${end.x} ${end.y}`;
    }

    function band(h0, h1) {
      const d = new Path2D();
      for (let j = 0; j <= 36; j++) {
        const p = stavePoint(Math.PI * (1 - j / 36), h0);
        if (!j) d.moveTo(p.x, p.y);
        else d.lineTo(p.x, p.y);
      }
      for (let j = 0; j <= 36; j++) {
        const p = stavePoint(Math.PI * j / 36, h1);
        d.lineTo(p.x, p.y);
      }
      d.closePath();
      return d;
    }

    function bandEdge(h) {
      const d = new Path2D();
      for (let j = 0; j <= 36; j++) {
        const p = stavePoint(Math.PI * (1 - j / 36), h);
        if (!j) d.moveTo(p.x, p.y);
        else d.lineTo(p.x, p.y);
      }
      return d;
    }

    function hoop(h) {
      const d = band(h, h + 0.125);
      paint(d, linear(28, 121, 149, 125, iron, oxidized, rimMetal,
        [0.51, oxidized], [0.72, oxidized], [0.88, iron], [1, umber]), contour, 1.05);
      clipped(d, () => {
        line(bandEdge(h + 0.018), "rgba(224,225,190,.59)", 1.12);
        line(bandEdge(h + 0.102), "rgba(29,38,43,.61)", 1.46);
        line(bandEdge(h + 0.066), "rgba(208,214,180,.23)", 0.67);
        for (let i = 0; i < 33; i++) {
          const p = stavePoint(0.14 + seed(530 + i * 11) * 2.86, h + 0.025 + seed(531 + i * 11) * 0.081);
          dot(p.x, p.y, 0.34 + seed(532 + i * 11) * 1.21, 0.36,
            i % 3 === 0 ? "rgba(191,190,142,.46)" : "rgba(31,54,57,.41)", -0.29);
        }
        moss(117, stavePoint(0.91, h + 0.078).y, 0.54, 552, wear * 0.71);
        warmth(d, 0.89);
      });
      for (const theta of [2.84, 2.33, 1.63, 0.95, 0.36]) {
        const p = stavePoint(theta, h + 0.06);
        rivet(p.x, p.y, 1.37 + 0.55 * Math.sin(theta), wear > 0.48 || h > 0.5);
      }
    }

    function rings(x, y, age, strength, radius) {
      const u = clamp(age);
      const rx = 0.8 + u * radius;
      const ry = 0.55 + u * radius * 0.30;
      const k = Math.sin(Math.PI * u) * strength;
      line(ellipse(x + 0.25, y + 0.7, rx, ry, -0.08), `rgba(25,101,108,${0.52 * k})`, 0.85);
      line(ellipse(x, y, rx, ry, -0.08), `rgba(207,249,226,${0.77 * k})`, 0.72);
    }

    function reservoir() {
      paint(shell, linear(28, 88, 149, 129, umber, honey, cedar, umber, contour), contour, 1.75);
      clipped(shell, () => {
        for (let i = 0; i < 13; i++) {
          const left = Math.PI * (1 - i / 13);
          const right = Math.PI * (1 - (i + 1) / 13);
          const al = stavePoint(left, 0);
          const ar = stavePoint(right, 0);
          const bl = stavePoint(left, 1);
          const br = stavePoint(right, 1);
          const cut = path(`M${al.x} ${al.y} ${staveArc(left, right, 0)}
            C${ar.x - 0.7} ${ar.y + 17} ${br.x + 0.5} ${br.y - 18} ${br.x} ${br.y}
            ${staveArc(right, left, 1)} Q${mix(al.x, bl.x, 0.5) - 0.9} ${mix(al.y, bl.y, 0.5)} ${al.x} ${al.y}Z`);
          const fresh = ["e6ae71", "ce8c58", "d99c62", "bf7d51", "d19a70"][i % 5];
          paint(cut, linear(al.x - 0.8, al.y, ar.x + 1, br.y + 3,
            color(fresh, "b6a28a", "9b694e", "9d7058"), cedar, umber), "rgba(61,36,30,.62)", 0.84);

          clipped(cut, () => {
            for (let j = 0; j < 5; j++) {
              const theta = mix(left, right, 0.12 + j * 0.18);
              const a = stavePoint(theta, 0.01);
              const b = stavePoint(theta, 0.99);
              const bend = (seed(610 + i * 37 + j * 5) - 0.5) * 4.3;
              line(`M${a.x} ${a.y} C${a.x + bend} ${a.y + 18}
                ${b.x - bend} ${b.y - 16} ${b.x} ${b.y}`,
              (j + i) % 3 === 0 ? "rgba(252,215,153,.43)" : "rgba(104,59,42,.44)", j % 2 ? 0.50 : 0.79);
            }
            if (i === 3 || i === 7 || i === 10) {
              const q = stavePoint((left + right) / 2, i === 7 ? 0.48 : 0.44);
              at(q.x, q.y, (i - 6) * 0.035, () => {
                paint("M0 -7 C-2.8 -4 -3 1 -.3 4.9 Q2.9 2.9 2 -1.6Z",
                  radial(0, -0.5, 5.5, "#6c4738", "#9a6549", "#b37f5000"));
                line("M-.5 -9 Q-4.8 -4 -3 3 Q-2 7 0 8 M.6 -5 Q3.8 -1.2 1.6 4.3",
                  "rgba(242,199,138,.58)", 0.67);
                line("M0 -4 Q-1.2 -.4 .35 2.4", "rgba(65,40,37,.74)", 0.77);
              });
            }
          });
        }
        paint(shell, linear(30, 92, 144, 122, "rgba(64,38,41,.20)",
          `rgba(255,210,156,${0.27 + sun * 0.15})`, "rgba(168,94,61,.04)", "rgba(51,31,41,.51)"));
        paint(shell, linear(86, 104, 86, 168, "rgba(49,33,34,.58)", "rgba(65,43,40,0)",
          [0.78, "rgba(65,43,40,0)"], [1, "rgba(41,33,36,.45)"]));
        alpha(wear, () => {
          moss(43, 146, 0.85, 662, 0.91);
          moss(72, 160, 0.62, 720, 0.66);
          line("M56 156 l-2.4 -7 l1.2 -5 l-2.3 -6 m2.4 12 l3.5 -7 M111 158 l1 -7 l-2 -5",
            "rgba(54,36,35,.75)", 0.92);
          line("M55 158 l-2.1 -7 l1.4 -5 M110 158 l1.2 -6",
            "rgba(230,198,145,.58)", 0.65);
        });
        warmth(shell);
        hoop(0.19);
        hoop(0.69);
      });

      paint(rim, linear(55, 56, 93, 110, cutWood, honey, umber, honey, cedar), contour, 1.5);
      clipped(rim, () => {
        line("M28 80 C34 64 62 56 85 56 C112 55 138 65 145 77 " +
          "M28 86 C33 98 60 106 85 107 C115 108 136 98 143 90",
          `rgba(255,230,175,${0.49 + sun * 0.22})`, 1.22);
        line("M32 79 C41 66 65 60 82 59 C108 58 129 63 140 74 M40 95 C62 108 101 109 129 98",
          "rgba(101,60,41,.59)", 0.82);
        line("M36 90 l-5 2 M49 96 l-3.5 3.1 M67 100 l-2.4 4.8 M87 102 l.2 5 " +
          "M107 100 l2 5 M124 96 l3 4 M138 88 l4 2 M47 65 l2 2 M108 58 l-1 3.4",
          "rgba(108,66,48,.56)", 0.77);
        alpha(wear, () => line("M43 96 l5 -.8 l3.2 2.6 M108 106 l1.1 -3.9 l4 -.8",
          "#6e5646", 0.86));
      });
      paint(opening, linear(77, 61, 90, 103, "#362a2f", umber, "#5c4940", "#233f42"), contour, 1.13);
      clipped(opening, () => {
        const inside = new Path2D();
        for (let i = 0; i < 17; i++) {
          const x = 34 + i * 6.6;
          const y = 64 + Math.pow((x - 85) / 30, 2) * 2.5;
          inside.moveTo(x, y - 5);
          inside.quadraticCurveTo(x + 0.8, y + 10, mix(x, 85, 0.065), y + 29);
        }
        line(inside, "rgba(32,25,28,.55)", 0.86);
        line("M36 80 C52 66 116 60 137 78", "rgba(234,182,117,.21)", 1.35);
        const surface = ellipse(86, waterY, waterRX, waterRY, -0.026);
        paint(surface, linear(81, waterY - waterRY, 96, waterY + waterRY,
          color("165e67", "255f64", "265f68", "214653"),
          color("328c8b", "408885", "357f87", "305e70"),
          color("69cbb5", "66c5b1", "4baeb2", "488f9d"),
          color("2d9391", "338d88", "357d83", "2e6676")), "rgba(18,62,66,.69)", 0.85);
        clipped(surface, () => {
          const wave = 0.7 * Math.sin(t * 2.1) + 0.38 * Math.cos(t * 3.7);
          paint(`M30 ${waterY + 1} C47 ${waterY - 0.4} 62 ${waterY - 10 + wave} 79 ${waterY - 8}
            C97 ${waterY - 7} 114 ${waterY - 2 + wave} 143 ${waterY - 6}
            C127 ${waterY + 3} 98 ${waterY + 2} 78 ${waterY - 2}
            C61 ${waterY - 5} 49 ${waterY + 4} 30 ${waterY + 5}Z`,
          linear(44, waterY - 6, 133, waterY + 3, "rgba(199,242,214,0)",
            `rgba(211,248,216,${0.29 + 0.26 * sun})`, "rgba(181,234,213,.14)"));
          paint(`M48 ${waterY + 10} C69 ${waterY + 12 + wave} 77 ${waterY + 2} 98 ${waterY + 3.4}
            Q124 ${waterY + 3 + wave} 135 ${waterY + 7} Q116 ${waterY + 6} 99 ${waterY + 8}
            C83 ${waterY + 9} 68 ${waterY + 16} 48 ${waterY + 10}Z`,
          "rgba(185,246,210,.31)");
          line(`M41 ${waterY + 3} Q53 ${waterY + 3} 62 ${waterY - 0.5}
            M66 ${waterY - 1.3} Q74 ${waterY - 3.2} 82 ${waterY - 2.3}
            M103 ${waterY + 8 + wave} Q118 ${waterY + 6.7} 132 ${waterY + 8.2}`,
          waterEdge, 0.91);
          for (let i = 0; i < 7; i++) {
            const offset = wrap(t * (0.93 + i % 2 * 0.19) + seed(820 + i) * 2, 1);
            const x = 46 + seed(845 + 3 * i) * 79;
            const y = waterY - 12 + seed(846 + 3 * i) * 25;
            rings(x, y, offset, rain * 0.86, 5.6 + seed(847 + 3 * i) * 5);
            alpha(rain * (1 - smooth(0.01, 0.18, offset)), () => {
              dot(x, y - 0.5, 0.86, 0.58, "#d2f5e4");
            });
          }
          const swirl = wrap(t * 1.45, 1);
          rings(126, waterY + 6.5, swirl, channelFlow * 0.73, 8.5);
          rings(126, waterY + 6.5, wrap(swirl + 0.34, 1), channelFlow * 0.51, 7.3);
          const sipRipple = wrap(sipTime * 2.55, 1);
          rings(billContactX, billContactY + 1, sipRipple,
            smooth(0.64, 0.99, sip) * birdPresence, 8.9);
        });

        // 木浮子受铜丝导向，水涨时柄端跟着抬高。
        const floatY = waterY - 3.9 + Math.sin(t * 2 + 0.7) * (0.36 + rain * 0.43);
        strokeFloat(124, floatY);
      });
      line("M35 87 C47 104 111 108 136 88", "rgba(255,217,158,.63)", 1.13);
      line("M40 92 Q52 101 69 103 M94 104 Q113 103 127 97", "rgba(101,56,39,.45)", 0.66);

      alpha(rain, () => {
        line("M31 75 Q42 65 54 62 M69 58 Q80 56 96 57 M113 59 Q126 63 134 68 " +
          "M36 93 Q48 102 64 104 M91 106 Q109 106 122 101", "rgba(231,236,209,.68)", 1.3);
        paint("M30 95 Q28 99 30 102 Q32 104 33 101 Q33.4 99 31 95Z",
          linear(29, 95, 32, 103, "#9bccc3", "#d1e5cf", "#806b5f"));
      });
      alpha(snow, () => {
        const bank = path("M26 80 Q23 75 30 69 Q34 64 39 65 Q43 60 48 60 Q52 56 59 57 " +
          "Q64 54 69 55 Q76 51 83 53 Q92 51 98 54 Q104 52 109 55 Q115 55 117 58 " +
          "Q113 62 106 60 Q102 62 97 60 Q91 63 86 60 Q81 63 74 61 Q69 64 62 62 " +
          "Q58 66 52 65 Q48 69 43 68 Q38 73 34 73 Q30 77 29 81Z");
        paint(bank, linear(68, 53, 72, 75, frost, "#e8ede4", frostShade), "rgba(93,122,132,.52)", 0.8);
        line("M30 73 Q43 62 57 60 Q65 55 70 57 Q78 53 86 55 Q100 53 109 56", "#fffbee", 0.98);
        paint("M117 102 Q125 99 130 96 Q135 93 138 93 Q141 89 143 89 " +
          "Q144 93 140 96 Q137 100 131 101 Q126 106 121 105Z",
          linear(131, 90, 133, 105, frost, "#e4eae0", frostShade));
      });
    }

    function strokeFloat(x, y) {
      line(`M133 73 Q126 75 ${x + 0.6} ${y - 1}`, "#38473f", 1.82);
      line(`M132.7 72.5 Q126 74 ${x + 0.5} ${y - 1.4}`, brass, 0.79);
      dot(x + 0.6, y + 3.7, 4.9, 1.65, "rgba(23,75,73,.46)", -0.13);
      const cork = "M-4 1 Q-4 -1 -1.7 -2.6 Q-.4 -5.5 1 -4.6 Q1.2 -3.2 3.4 -2.1 " +
        "Q5 0 3.9 2.3 Q1.5 5.2 -1.1 4.4 Q-4 3.8 -4 1Z";
      at(x, y, -0.19 + Math.sin(t * 2.2) * 0.07, () => {
        paint(cork, linear(-3, -4, 4, 4, "#efcb80", brass, "#976341"), "#65503b", 0.75);
        line("M-2.8 .8 Q-2.6 -1.2 -.7 -2.1 M-.4 2.6 Q1.6 1.8 2.6 -.1", "#f5d59d", 0.61);
        line("M-3 2.8 Q.1 3.8 3.6 1.8", oxidized, 0.75);
      });
    }

    function sparrow() {
      alpha(smooth(0.15, 0.86, birdPresence), () => at(66, 61, 0, () => {
        line("M-5 -5 Q-5 -2 -6 0 l-3 1 M1 -4 Q2 -1 1 0 l-3 1 l6 -.3",
          "#7b543f", 1.47);
        line("M-7 .6 l-2.4 .6 M2 .6 l2.4 .2", "#d5a875", 0.75);
        at(0, -0.5, birdPitch, () => {
          const bird = path("M-9 -13 C-5 -17 2 -15 5 -17 Q8 -24 15 -23 " +
            "Q21 -22 21 -15 L26 -12 Q27 -11 26 -10 L20 -9 " +
            "Q18 -2 10 .6 Q0 4 -9 -2 Q-10 -3 -12 -5 " +
            "Q-19 -3 -23 -6 L-19 -9 L-24 -10 Q-19 -12 -13 -10Z");
          paint(bird, linear(-6, -22, 5, 2, "#9ebf87", "#619473", "#496e5b", "#51463b"),
            contour, 1.18);
          clipped(bird, () => {
            paint("M-11 -3 Q-9 -5 -1 -6 Q7 -15 13 -14 Q18 -13 20 -10 " +
              "Q17 1 10 2 Q1 3 -7 -.5Z",
              linear(8, -14, 6, 3, "#fff0bc", "#dbb277", "#9e684f"));
            paint("M18 -15 Q22 -14 26 -12 L27 -10 L20 -9Z",
              linear(20, -15, 25, -10, "#e6c681", "#ad754e", "#655243"));
            line("M-23 -10 Q-16 -8 -10 -12 M6 -17 Q9 -22 15 -21 Q17 -21 18.4 -19",
              "rgba(220,239,180,.66)", 0.88);
            line("M21 -11.2 l4.5 -.3", "rgba(90,55,44,.62)", 0.57);
            dot(16, -16.7, 2.55, 2.31, "#d2c990", -0.15);
            dot(16.55, -16.74, 1.57, 1.48, "#242c31");
            dot(16.13, -17.3, 0.43, 0.43, "#fff1bf");
          });
          at(-3, -8.5, (0.03 + wind * 0.10) * Math.sin(t * 5.1) - sip * 0.10, () => {
            paint("M-10 -1 Q-13 1 -9 3 Q-3 6 4 2 Q7 -1 4 -4 Q-3 -6 -10 -1Z",
              linear(-4, -6, -3, 4, "#a7b483", "#547e65", "#3c5950"), "#405449", 0.74);
            line("M-10 1 Q-4 3 2 -.7 M-8 -1 Q-4 -3 .5 -2.7 M-6 3 Q-3 4 1 2.4",
              "rgba(221,229,178,.62)", 0.60);
          });
        });
      }));
    }

    const chuteFloor = path("M130 137 L139 130 Q160 137 189 152 L185 160 L179 164 " +
      "Q154 152 129 144Z");
    const chuteBack = path("M132 131 L139 126 Q150 131 161 135 L190 147 " +
      "Q193 149 191 153 L189 156 Q163 143 137 135 L132 138Z");
    const chuteFront = path("M125 140 Q127 137 131 137 Q154 146 179 157 L184 160 " +
      "Q184 165 181 168 Q178 171 174 168 C154 159 138 152 125 148Z");

    function channel() {
      paint(chuteBack, linear(149, 129, 146, 150, cutWood, cedar, umber), contour, 1.25);
      line("M137 129 Q164 139 189 150 M147 134 Q173 144 188 151",
        "rgba(255,224,172,.56)", 0.83);
      paint(chuteFloor, linear(155, 135, 151, 153, contour, umber, cedar), contour, 1.16);
      line("M136 137 C153 142 167 150 185 156", "rgba(219,174,124,.35)", 0.68);
      alpha(rain, () => line("M142 135 Q162 142 183 153", "rgba(182,210,188,.46)", 1.07));

      alpha(channelFlow, () => {
        clipped(chuteFloor, () => {
          const stream = path("M133 133 C150 139 167 145 190 156 L185 162 " +
            "C168 155 149 145 133 141Z");
          paint(stream, linear(149, 137, 145, 149, "#245e66", "#4eb6ae", "#a1e8ca", "#398b95"));
          for (let i = 0; i < 6; i++) {
            const u = wrap(t * (0.81 + (i % 2) * 0.16) + i * 0.171, 1);
            const x = 136 + 49 * u;
            const y = 137.2 + 20.3 * u + Math.sin(i * 2.8) * 1.55;
            const d = 1.9 + seed(908 + i) * 4.6;
            line(`M${x - d} ${y - d * 0.39} Q${x - d * 0.4} ${y - 0.65} ${x} ${y}`,
              `rgba(213,254,226,${0.81 * Math.sin(Math.PI * u)})`, i % 2 ? 0.64 : 1.18);
          }
        });
      });
      alpha(snow, () => {
        paint("M143 129 Q148 128 151 131 Q157 131 160 135 Q168 135 172 139 " +
          "Q178 139 184 144 Q188 144 190 148 Q186 149 183 146 Q179 147 175 144 " +
          "Q170 144 167 141 Q163 141 160 138 Q156 139 152 135 Q147 136 143 133Z",
          linear(153, 130, 150, 143, frost, frostShade), "rgba(98,122,129,.45)", 0.56);
      });
    }

    function sluice() {
      const ax = 123.7;
      const ay = 111.4;
      const turn = -gate * 0.76 + Math.sin(t * 12) * 0.012 * gate * (1 - gate);
      const linkX = ax + 17 * Math.cos(turn);
      const linkY = ay + 17 * Math.sin(turn);
      const rise = gate * 14.7;
      const seat = path("M124 139 L125 125 Q125 120 132 118 Q141 116 146 122 " +
        "L148 135 Q145 141 138 143 Q129 144 124 139Z");
      paint(seat, linear(123, 121, 149, 142, rimMetal, brass, oxidized, iron), contour, 1.48);
      paint("M129 138 L130 126 Q132 121 138 122 Q144 123 144 129 L145 136 " +
        "Q141 141 133 141Z", linear(129, 122, 143, 143, "#393937", "#28383d", "#304c4e"), contour, 0.8);
      alpha(channelFlow, () => {
        paint("M130 137 Q135 132 141 132 Q145 133 145 136 Q142 141 134 141Z",
          linear(133, 132, 136, 141, "#447d7c", "#9fe1c4", "#469e9b"));
      });
      const plate = path("M-7 -9 Q-4 -13 3 -12 L6 -10 L7 2 Q3 5 -5 5 L-7 2Z");
      at(137.2 - gate * 0.9, 134.5 - rise, 0, () => {
        paint(plate, linear(-7, -11, 7, 5, "#e0bb7d", brass, oxidized, iron), contour, 1.22);
        line("M-5 -9 Q-1 -11 3 -10 M-5 3 Q0 4 5 1.8", "rgba(255,222,164,.65)", 0.74);
        line("M2 -10 Q3 -6 3 -.4 L1.6 1.7", "rgba(78,80,64,.66)", 0.73);
        rivet(-1.7, -5.9, 1.45);
      });
      line("M126.8 137.9 L127.5 124.7 Q128.7 120.5 131.6 121 M144.9 123 L146.9 135.9",
        contour, 2.7);
      line("M126.5 136.9 L127.5 125 M145 124 L146.1 134.9", brass, 1.04);

      paint("M116 114 L117 108 Q120 105 129 106 L130 113 Q126 117 119 118Z",
        linear(116, 107, 129, 116, rimMetal, oxidized, iron), contour, 1.02);
      line(`M${linkX} ${linkY} L${137.4 - gate} ${124.5 - rise}`, "#4e4a40", 2.71);
      line(`M${linkX - 0.55} ${linkY} L${136.9 - gate} ${124.5 - rise}`, brass, 1.1);
      at(ax, ay, turn, () => {
        paint("M-4 -1.7 Q5 -3 16 -2 Q23 -2 26 -4 " +
          "Q31 -8 37 -4 Q40 -1 37 1.7 Q30 5.3 25 2.5 Q11 3.8 -3 2.8Z",
          linear(0, -5, 4, 4, "#f2d69c", brass, "#8d644e", "#574940"), contour, 1.34);
        paint("M25 -2 Q30 -5 35 -3.7 Q37 -2.9 36.8 -.7 Q32 2.8 26 .9Z",
          linear(29, -5, 34, 2.3, "#b2c398", oxidized, "#415c55"), "#635e47", 0.58);
        line("M27 .2 Q31 -1.6 36 -2.7 M30 -.9 l.2 -1.8 m2 1.3 l1.7 .6",
          "rgba(244,226,162,.67)", 0.56);
        line("M3 -1.8 L20 -1.5", "rgba(255,236,178,.65)", 0.82);
        rivet(17, 0, 1.32, true);
      });
      rivet(ax, ay, 2.48);
      alpha(snow * (1 - gate * 0.75), () => {
        paint("M119 108 Q121 105 124 106 Q129 104 132 107 Q135 106 139 108 " +
          "Q140 110 136 110 Q133 111 130 109 Q126 111 124 109 Q120 111 119 108Z",
          linear(127, 105, 127, 111, frost, frostShade));
      });
    }

    function chuteLip() {
      paint(chuteFront, linear(137, 137, 133, 154, cutWood, honey, cedar, umber), contour, 1.35);
      clipped(chuteFront, () => {
        line("M126 141 C140 144 163 155 183 161 M127 146 Q148 151 177 166",
          "rgba(106,58,41,.57)", 0.8);
        line("M128 139 Q150 146 181 160", "rgba(255,221,169,.69)", 1.04);
        line("M140 148 Q150 150 162 156 M164 159 L175 164", "rgba(229,172,126,.43)", 0.67);
        moss(155, 154, 0.46, 932, 0.13 + wear * 0.67);
      });
      paint("M178 157 L183 159 Q185 161 183 166 Q182 169 179 169 L175 167 " +
        "Q179 163 178 157Z", linear(176, 158, 184, 168, rimMetal, oxidized, iron), contour, 0.9);
      rivet(181, 163.5, 1.09, true);
      rivet(133, 145, 1.11);
      alpha(snow, () => {
        paint("M130 138 Q134 136 138 139 Q145 139 148 143 Q154 143 159 147 " +
          "Q164 147 167 151 Q165 153 161 150 Q157 150 154 148 Q149 149 146 145 " +
          "Q143 146 139 143 Q132 143 130 138Z",
          linear(143, 137, 140, 147, frost, frostShade));
      });
    }

    function waterFall() {
      if (lipFlow < 0.006 && rootFlow < 0.006) return;

      function xAt(u) {
        return 185.3 + 7.2 * u + 1.8 * Math.sin(u * Math.PI) +
          u * Math.sin(t * 10.1 - u * 7) * (0.26 + wind * 0.66);
      }

      function yAt(u) {
        return 157.8 + 38.3 * (0.60 * u + 0.40 * u * u);
      }

      const front = smooth(0.025, 0.78, lipFlow);
      const reach = clamp(0.13 + 0.87 * Math.max(front * 0.87, smooth(0.022, 0.69, rootFlow)));
      const topWidth = 1.1 + 2.3 * lipFlow;
      const sheet = new Path2D();
      for (let j = 0; j <= 16; j++) {
        const u = j * reach / 16;
        const thickness = topWidth * (1 - 0.47 * u) *
          (0.90 + 0.10 * Math.cos(u * 14.7 - t * 11.1));
        const x = xAt(u) - thickness;
        const y = yAt(u);
        if (!j) sheet.moveTo(x, y);
        else sheet.lineTo(x, y);
      }
      for (let j = 16; j >= 0; j--) {
        const u = j * reach / 16;
        const thickness = topWidth * (1 - 0.64 * u) *
          (0.83 + 0.17 * Math.sin(u * 16.2 - t * 9.7));
        sheet.lineTo(xAt(u) + thickness, yAt(u) - 0.52 * (1 - u));
      }
      sheet.closePath();
      alpha(Math.max(lipFlow, rootFlow * 0.54), () => {
        paint(sheet, linear(182, 159, 198, 166, "#398a92", "#9be4d5", "#b9ebd1", "#4cacae", "#2b777e"),
          "rgba(49,107,114,.57)", 0.77);
        clipped(sheet, () => {
          const thread = new Path2D();
          for (let j = 0; j <= 14; j++) {
            const u = reach * j / 14;
            const x = xAt(u) - 0.53 - 0.43 * Math.sin(u * 12 - t * 8);
            const y = yAt(u);
            if (!j) thread.moveTo(x, y);
            else thread.lineTo(x, y);
          }
          line(thread, waterEdge, 0.91);
          for (let i = 0; i < 7; i++) {
            const u = wrap(t * 2.41 + i / 7, 1) * reach;
            dot(xAt(u) - 0.72, yAt(u), 0.49 + seed(958 + i) * 0.34,
              1.6 + seed(968 + i) * 1.38, "rgba(237,255,230,.76)", -0.19);
          }
        });
      });
      alpha(smooth(0.22, 0.86, rootFlow), () => {
        for (let i = 0; i < 5; i++) {
          const phase = wrap(t * (2.6 + i * 0.08) + i * 0.248, 1);
          const vx = i % 2 ? 3.8 + i : -4.1 - i * 0.6;
          const x = 192.5 + vx * phase;
          const y = 196.4 - (4 + i * 0.73) * Math.sin(Math.PI * phase) - phase * 0.4;
          dot(x, y, 0.48 + 0.34 * (1 - phase), 0.69 + 0.32 * (1 - phase),
            `rgba(207,245,217,${0.92 * Math.sin(Math.PI * phase)})`, vx * 0.04);
        }
        clipped(earth, () => rings(192.6, 196.6, wrap(t * 2.18, 1), 0.84, 7));
      });
    }

    function leaf(x, y, turn, length, breadth, kind) {
      at(x, y, turn, () => {
        const l = length;
        const b = breadth;
        const bend = kind % 2 ? 0.22 : -0.13;
        const blade = path(`M0 0 C${-0.89 * b} ${-0.18 * l} ${-1.14 * b} ${-0.43 * l} ${-0.88 * b} ${-0.63 * l}
          C${-0.70 * b} ${-0.82 * l} ${-0.05 * b} ${-0.96 * l} ${bend * b} ${-l}
          Q${0.63 * b} ${-0.94 * l} ${0.78 * b} ${-0.84 * l}
          C${1.11 * b} ${-0.70 * l} ${1.03 * b} ${-0.51 * l} ${0.85 * b} ${-0.39 * l}
          Q${0.88 * b} ${-0.23 * l} 0 0Z`);
        const light = kind === 2
          ? color("d3e58a", "c4df83", "b4d87f", "8fac79")
          : color("b2d579", "a9ce7b", "92c977", "789d76");
        const green = color("72a952", "72a35b", "579960", "548368");
        const deep = color("3c764c", "447b54", "347557", "396a5f");
        paint(blade, linear(-b * 0.8, -l * 0.76, b * 0.94, -l * 0.29,
          light, green, deep, color("366148", "42694f", "31644f", "32574f")), "#3c6147", 1.05);
        clipped(blade, () => {
          paint(`M0 0 C${-0.8 * b} ${-0.24 * l} ${-1.08 * b} ${-0.52 * l} ${-0.83 * b} ${-0.69 * l}
            Q${-0.61 * b} ${-0.87 * l} ${bend * b} ${-l} Q${-0.32 * b} ${-0.57 * l} 0 0Z`,
          linear(-b, -l, b * 0.42, -l * 0.37,
            `rgba(255,247,181,${0.22 + 0.30 * sun})`, "rgba(220,241,152,.28)", "rgba(215,235,142,0)"));
          paint(`M0 0 Q${b * 0.13} ${-0.64 * l} ${bend * b} ${-l}
            Q${0.76 * b} ${-0.89 * l} ${0.91 * b} ${-0.65 * l}
            Q${0.63 * b} ${-0.69 * l} ${0.31 * b} ${-0.58 * l} Q${0.29 * b} ${-0.29 * l} 0 0Z`,
          "rgba(25,79,63,.23)");
          line(`M0 0 Q${b * 0.12} ${-0.49 * l} ${bend * b} ${-0.94 * l}`, "#d3e6a2", 0.95);
          for (let i = 0; i < 5; i++) {
            const v = 0.26 + i * 0.115;
            const shift = Math.sin(v * Math.PI) * b;
            const mid = bend * v * b;
            line(`M${mid} ${-l * v} Q${mid - shift * 0.47} ${-l * (v + 0.035)}
              ${-shift * 0.77} ${-l * (v + 0.14)}
              M${mid} ${-l * (v + 0.028)} Q${shift * 0.40} ${-l * (v + 0.067)}
              ${shift * 0.72} ${-l * (v + 0.14)}`,
            i % 2 ? "rgba(221,234,170,.50)" : "rgba(213,240,157,.65)", 0.58);
          }
          line(`M${-b * 0.82} ${-l * 0.48} Q${-b * 0.77} ${-l * 0.77} ${bend * b - 0.5} ${-l + 0.9}`,
            "rgba(247,246,178,.57)", 0.85);
          for (let i = 0; i < 13; i++) {
            const dx = (seed(988 + kind * 36 + i * 2) - 0.5) * b * 1.55;
            const dy = -l * (0.26 + seed(989 + kind * 36 + i * 2) * 0.58);
            dot(dx, dy, 0.22 + (i % 3) * 0.11, 0.3, "rgba(224,235,165,.34)");
          }
          if (kind === 1 || kind === 2) {
            alpha(clamp(rain * 0.77 + rootFlow * 0.76), () => {
              const dx = kind === 1 ? b * 0.49 : -b * 0.37;
              const dy = -l * 0.59;
              dot(dx, dy + 0.42, 1.75, 2.12, "rgba(38,91,68,.65)", -0.27);
              dot(dx, dy, 1.49, 1.85, radial(dx - 0.45, dy - 0.65, 2.7,
                "#cce9be", "rgba(109,171,126,.48)", "#336c59"), -0.25);
              dot(dx - 0.52, dy - 0.57, 0.47, 0.35, "#eff8d4", -0.27);
            });
          }
          if (kind === 2) {
            alpha(snow * 0.77, () => {
              paint(`M${bend * b} ${-l} Q${0.52 * b} ${-l - 0.7} ${0.62 * b} ${-l * 0.89}
                Q${0.49 * b} ${-l * 0.83} ${0.23 * b} ${-l * 0.88}
                Q${0.02 * b} ${-l * 0.85} ${-0.18 * b} ${-l * 0.92}Z`,
              linear(0, -l, 0, -l * 0.84, frost, frostShade));
            });
          }
        });
      });
    }

    function seedling() {
      const breeze = (0.54 + wind * 1.86 + rain * 0.44) * Math.sin(t * 2.58);
      const quiver = rootFlow * (0.73 * Math.sin(t * 12.1) + 0.36 * Math.sin(t * 18.4 + 0.6));
      const shift = (breeze + quiver) * (1 - snow * 0.28);
      const turn = shift * 0.028;
      const stem = `M209 195 Q${213 + shift * 0.34} 185 ${210 + shift * 0.75} 177
        Q${208 + shift} 170 ${210 + shift} 161`;
      leaf(210 + shift * 0.59, 180.2, -0.95 + turn - quiver * 0.030, 26, 8, 0);
      leaf(210.8 + shift * 0.91, 175.6, 0.91 + turn + quiver * 0.035, 29, 8.3, 1);
      line(stem, "#40644c", 3.33);
      line(stem, color("adc97c", "a9c27b", "95c580", "73987a"), 1.71);
      leaf(210 + shift, 172.4, -0.12 + turn * 1.23, 32, 9, 2);
      leaf(210.2 + shift * 0.33, 187.6, -0.69 + turn + quiver * 0.022, 16.1, 5.15, 3);
      leaf(210.6 + shift * 0.37, 185.1, 1.08 + turn - quiver * 0.021, 13.7, 4.66, 4);
      dot(209, 195.7, 2.4, 0.7, "rgba(124,108,68,.49)", -0.13);
    }

    function lamp() {
      at(lampX, lampY, -0.075, () => {
        line("M6 -16 Q9 -17 10 -12 L10 9 Q9 14 5 13", contour, 3.42);
        line("M6 -16 Q8 -17 9 -12 L9 8", brass, 1.34);
        const glass = path("M-7 -6 Q-8 0 -6 7 Q-4 11 0 11 Q5 10 7 6 L7 -6Z");
        paint(glass, radial(-1.5, -1, 11,
          `rgba(255,237,170,${0.61 + 0.39 * ember})`, "#d89d61", "#995f48", "#5b443d"), contour, 1.23);
        clipped(glass, () => {
          paint(glass, radial(-0.8, 2.3, 8.3,
            `rgba(255,248,193,${0.94 * ember})`, `rgba(255,181,66,${0.73 * ember})`, "#ff8c4100"));
          paint("M-1.4 6 Q-4 5 -2.3 2.8 Q-.7 1.5 -.2 -.4 Q2.4 1.7 2.1 3.7 Q2 6 -1.4 6Z",
            `rgba(255,249,213,${0.30 + ember * 0.68})`);
          line("M-5.1 -3 Q-6 1.6 -4.3 5.8", "rgba(255,243,196,.67)", 0.83);
          line("M3.7 -4 Q5.1 2 3.7 8.7", "#5d6a56", 1.03);
          line("M-3 -4 Q-4 2 -2.3 9", "rgba(109,87,61,.69)", 0.80);
        });
        paint("M-8 -5 Q-8 -8 -4 -10 Q-3 -14 .4 -13.6 Q3 -13.6 4 -10.5 Q9 -9 8 -5 " +
          "Q3 -3 -2 -4 Q-6 -3 -8 -5Z",
          linear(-5, -13, 5, -4, brass, oxidized, iron), contour, 1);
        line("M-5.8 -7.5 Q-1 -9.6 4.9 -7.9", "rgba(231,206,150,.68)", 0.73);
        paint("M-5.6 8.4 Q.5 10.2 6 7.9 L5.6 11 Q1.8 14 -3.5 12.1Z",
          linear(-3, 8, 3, 13, brass, oxidized, iron), contour, 0.87);
        rivet(8.7, -12.3, 1.18, true);
        alpha(snow, () => {
          paint("M-7 -8 Q-6 -11 -3 -11 Q-1 -15 2 -13 Q4 -14 6 -10 Q8 -10 8 -8 " +
            "Q6 -7 4 -8 Q1 -7 -2 -9 Q-4 -7 -7 -8Z", linear(-1, -14, 0, -7, frost, frostShade));
        });
      });
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";
    trestle();
    nursery();
    reservoir();
    sparrow();
    channel();
    sluice();
    chuteLip();
    waterFall();
    seedling();
    lamp();
    c.restore();
  }
});
