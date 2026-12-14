Kaka.define({
  type: "object",
  name: "灌溉水槽",
  use: "harvest",

  draw: (() => {
    const paths = new Map();
    const pine = "#294737";
    const sageEdge = "#3d4c3b";
    const woodEdge = "#513925";
    const brassEdge = "#57432e";
    const clayEdge = "#514439";
    const soilEdge = "#45382e";
    const leafEdge = "#344c28";
    const bore = "#352b23";
    const tau = Math.PI * 2;

    const tank = `M46 58 C29 63 23 75 23 94 L23 160
      C23 181 32 194 48 200 C65 206 91 206 108 201
      C126 196 134 184 134 164 L134 81
      C134 65 123 55 106 54 C88 51 63 53 46 58 Z`;
    const lid = `M20 63 C20 49 32 40 49 37 C69 33 98 33 117 38
      C130 41 138 48 138 57 L138 69 C138 80 125 87 108 90
      C88 94 59 94 40 90 C27 87 20 81 20 71 Z`;
    const lidTop = `M20 63 C20 49 32 40 49 37 C69 33 98 33 117 38
      C130 41 138 48 138 57 C138 67 125 74 107 77
      C86 81 57 81 38 77 C27 75 20 70 20 63 Z`;
    const pipe = `M119 170 L127 170 C137 170 142 163 142 153
      L142 131 C142 120 148 114 158 114 L161 114
      C169 114 172 120 172 127 L172 132`;
    const trough = `M108 190 C106 184 112 179 120 176 L139 169
      C147 166 154 165 163 166 L219 171 C231 172 237 177 237 183
      C238 187 236 192 233 197 L225 209 C220 217 214 221.8 202 221.8
      L136 221.8 C124 221.8 117 217 113 208 Z`;
    const rim = `M108 190 C106 184 112 179 120 176 L139 169
      C147 166 154 165 163 166 L219 171 C231 172 237 177 237 183
      C238 190 228 196 216 199 C208 201 201 202 191 202
      L134 202 C121 202 111 198 108 190 Z`;
    const cavity = `M121 188 C121 184 127 182 133 180 L147 175
      C154 173 160 173 167 174 L217 178 C227 179 231 182 227 187
      C222 193 209 196 194 196 L136 196 C127 196 122 193 121 188 Z`;
    const leftLeaf = `M0 0 C-12 4 -27 -2 -36 -23
      C-27 -25 -18 -23 -12 -18 C-5 -15 -1 -8 0 0 Z`;
    const rightLeaf = `M0 0 C-4 -9 1 -25 14 -31
      C24 -37 33 -35 40 -39 C39 -31 35 -19 29 -12 C21 -3 11 1 0 0 Z`;

    const clamp = (x, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, x));
    const mix = (x, y, u) => x + (y - x) * u;
    const fract = x => x - Math.floor(x);
    const ease = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const rebound = u => Math.sin(2 * tau * u) * (1 - u) ** 2 * ease(0, 0.10, u);

    function path(d) {
      if (typeof d !== "string") return d;
      if (!paths.has(d)) paths.set(d, new Path2D(d));
      return paths.get(d);
    }

    return function draw(c, env, r, a) {
      const t = Number.isFinite(r.time) ? clamp(r.time, -1e7, 1e7) : 0;
      const stage = r.stage || "new";
      const using = r.action === "use";
      const rain = Boolean(env.rain || env.sky === "rain");
      const snow = Boolean(env.snow || env.sky === "snow");
      const sun = Boolean(env.sun || env.sky === "sun");
      const wind = Number.isFinite(env.wind) ? clamp(env.wind) : 0;
      const wear = Math.max(stage === "worn" ? 0.88 : stage === "used" ? 0.39 : 0,
        Number.isFinite(r.wear) ? clamp(r.wear) : 0);
      const base = stage === "worn" ? 0.45 : stage === "used" ? 0.57 : 0.69;
      const state = a && a.state;
      let motion = state && state.irrigation;

      if (!motion || motion.stage !== stage || t < motion.last) {
        motion = {
          stage,
          last: t,
          water: clamp(base + (rain ? 0.21 : 0), 0, 0.92),
          wet: rain ? 1 : 0,
          frost: snow ? 1 : 0,
          dark: env.night ? 1 : 0,
          soil: using ? 0.72 : rain ? 0.49 : 0.12,
          valves: [{ at: t - 1, open: using, from: using ? 1 : 0 }]
        };
        if (state) state.irrigation = motion;
      }

      const valves = motion.valves;
      function valveAt(time) {
        let i = valves.length - 1;
        while (i > 0 && time < valves[i].at) i--;
        const event = valves[i];
        return mix(event.from, event.open ? 1 : 0,
          ease(0, event.open ? 0.43 : 0.29, time - event.at));
      }

      if (valves[valves.length - 1].open !== using) {
        valves.push({ at: t, open: using, from: valveAt(t) });
      }
      while (valves.length > 1 && valves[1].at < t - 0.85) valves.shift();

      const dt = clamp(t - motion.last, 0, 0.15);
      motion.last = t;
      const opening = valveAt(t);
      motion.water = clamp(motion.water + dt * ((rain ? 0.059 : 0) - opening * 0.035), 0.24, 0.92);
      motion.wet = mix(motion.wet, rain ? 1 : 0, 1 - Math.exp(-3.4 * dt));
      motion.frost = mix(motion.frost, snow ? 1 : 0, 1 - Math.exp(-1.9 * dt));
      motion.dark = mix(motion.dark, env.night ? 1 : 0, 1 - Math.exp(-3.6 * dt));
      const soilTarget = clamp(0.12 + valveAt(t - 0.30) * 0.67 + motion.wet * 0.32);
      motion.soil = mix(motion.soil, soilTarget, 1 - Math.exp(-(soilTarget > motion.soil ? 3 : 0.22) * dt));

      const { frost, wet, dark } = motion;

      function tone(day, night, alpha = 1) {
        if (alpha === 1 && dark <= 0) return day;
        if (alpha === 1 && dark >= 1) return night;
        const d = parseInt(day.slice(1), 16);
        const n = parseInt(night.slice(1), 16);
        const channel = shift => Math.round(mix((d >> shift) & 255, (n >> shift) & 255, dark));
        return `rgba(${channel(16)},${channel(8)},${channel(0)},${alpha})`;
      }

      function gradient(x1, y1, x2, y2, ...colors) {
        const g = c.createLinearGradient(x1, y1, x2, y2);
        colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
        return g;
      }

      function paint(d, fill, stroke = null, width = 1) {
        const p = path(d);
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

      function line(d, stroke, width) {
        paint(d, null, stroke, width);
      }

      function oval(x, y, rx, ry, fill, stroke = null, width = 1) {
        const p = new Path2D();
        p.ellipse(x, y, rx, ry, 0, 0, tau);
        paint(p, fill, stroke, width);
      }

      function clipped(d, drawInside) {
        c.save();
        c.clip(path(d));
        drawInside();
        c.restore();
      }

      function faded(alpha, drawLayer) {
        c.save();
        c.globalAlpha *= clamp(alpha);
        drawLayer();
        c.restore();
      }

      const contact = valveAt(t - 0.17);
      const leafBeat = rebound(fract(t * 2.35));
      const delayedBeat = rebound(fract(t * 2.35 - 0.21));
      const sway = Math.sin(t * 2.1) * (0.85 + 2.4 * wind) * (1 - 0.48 * frost);
      const leftX = 185 + sway;
      const leftY = 172 + 1.4 * contact;
      const rightX = 189 + 1.27 * sway;
      const rightY = 163 + 1.8 * frost;
      const leftAngle = 0.028 * Math.sin(t * 2.6 - 0.6) - 0.093 * contact
        + 0.12 * contact * leafBeat - 0.046 * frost;
      const rightAngle = 0.045 * Math.sin(t * 2.1 - 0.5) + 0.067 * frost
        + 0.045 * contact * delayedBeat;

      function leftPoint(x, y) {
        const cs = Math.cos(leftAngle);
        const sn = Math.sin(leftAngle);
        return [leftX + x * cs - y * sn, leftY + x * sn + y * cs];
      }

      const [hitX, hitY] = leftPoint(-12, -18);
      const [dripX, dripY] = leftPoint(-15, -1.5);
      const soilX = dripX + 0.8;
      const soilY = 190.6;
      const runoff = valveAt(t - 0.32);
      const dropPhase = fract(t * 2.35 + 0.41);

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";

      line(pipe, brassEdge, 19);
      line(pipe, gradient(135, 112, 161, 149,
        tone("#efdbab", "#c7b68e"), tone("#bc9e6c", "#a48b65"),
        tone("#9e8056", "#82694f"), tone("#79614a", "#675342")), 14.4);
      line(`M135 163 C138 160 138 155 138 150 L138 132
        C138 119 145 111 157 111 L161 111 C167 111 173 115 175 121`,
        tone("#fff1c9", "#f1d8ad", 0.55), 1.6);

      paint(`M94 185 Q102 179 116 182 Q121 184 121 191 L120 207
        Q120 215 112 217 L101 217 Q94 216 93 210 Z`,
        gradient(95, 186, 122, 218, tone("#e1b173", "#ba9460"),
          tone("#b58553", "#9a714e"), tone("#846045", "#6e5140")), woodEdge, 4);
      paint(`M36 186 Q42 180 52 181 L64 187 L63 211
        Q62 220 55 222 L43 222 Q34 222 34 214 Z`,
        gradient(36, 191, 62, 222, tone("#edc389", "#cba573"),
          tone("#c3955f", "#a57f55"), tone("#946c4b", "#78573f")), woodEdge, 4);
      line("M39 206 L39 213 Q39 218 45 218 L53 218",
        tone("#ffe4b3", "#e5c295", 0.66), 1.6);

      const slosh = Math.sin(t * 2.2) * (0.75 + 1.5 * wet + 1.4 * opening)
        + Math.sin(t * 3.1 + 0.9) * 0.36;
      const level = 165 - 65 * motion.water;

      function backEdge(p) {
        p.moveTo(22, level - 1);
        p.bezierCurveTo(38, level - 15 + slosh, 110, level - 15 - slosh, 135, level - 2);
      }

      paint(tank, gradient(24, 73, 132, 196,
        tone("#f1f8e7", "#b5c7b2", 0.75), tone("#cde5ce", "#93b49e", 0.82),
        tone("#8da991", "#59796b", 0.9)));

      clipped(tank, () => {
        const water = new Path2D();
        backEdge(water);
        water.lineTo(139, 211);
        water.lineTo(19, 211);
        water.closePath();
        paint(water, gradient(42, level, 121, 205,
          tone("#cdf1db", "#9acbb4", 0.96), tone("#a2dfbf", "#76b79e", 0.95),
          tone("#70bb98", "#508e78", 0.98)));

        const surface = new Path2D();
        backEdge(surface);
        surface.bezierCurveTo(138, level + 8 - slosh, 103, level + 12, 79, level + 13);
        surface.bezierCurveTo(53, level + 14 + slosh, 26, level + 8, 22, level - 1);
        surface.closePath();
        paint(surface, gradient(76, level - 12, 78, level + 14,
          tone("#79bb9e", "#5d9d86"), tone("#e3fae5", "#b0dcc9"),
          tone("#a2dec6", "#7dbca5")));

        paint(`M116 77 C125 81 123 112 122 138 C121 169 116 184 99 196
          C88 202 69 204 50 202 L49 209 L138 210 L140 75 Z`,
          gradient(97, 151, 135, 169, tone("#57715c", "#4c6158", 0),
            tone("#56705c", "#4b6259", 0.21), tone("#536f60", "#4a615d", 0.48)));
        const crescent = new Path2D(`M31 ${level + 1}
          C45 ${level + 10} 89 ${level + 15 + slosh} 119 ${level + 4}
          C107 ${level + 15} 56 ${level + 20 + slosh} 31 ${level + 1} Z`);
        paint(crescent, gradient(31, level + 2, 119, level + 8,
          tone("#faffed", "#d9f2e5", 0.44), tone("#fffff7", "#e6fff2", 0.85),
          tone("#ebfff2", "#ceebdf", 0)));

        const floatX = 63 + Math.sin(t * 1.31 - 0.4) * (2.1 + wet);
        const floatY = level + 1.2 + Math.sin(t * 2.2 - 0.65) * 1.35;
        oval(floatX, floatY + 5.8, 16.6, 4.4,
          tone("#568e74", "#487c68", 0.23), tone("#efffe9", "#d3f2de", 0.61), 1.3);
        const amber = c.createRadialGradient(floatX - 4, floatY - 5, 0, floatX + 1, floatY + 1, 13);
        amber.addColorStop(0, tone("#fff2c6", "#f4ddb2"));
        amber.addColorStop(0.47, tone("#ffcc7d", "#e9b876"));
        amber.addColorStop(0.79, tone("#eaa456", "#be874f"));
        amber.addColorStop(1, tone("#9e6a43", "#79563f"));
        oval(floatX, floatY, 11.5, 11.5, amber, tone("#865c3a", "#684d37"), 1.65);
        const sphere = new Path2D();
        sphere.ellipse(floatX, floatY, 11.2, 11.2, 0, 0, tau);
        clipped(sphere, () => {
          const submerged = new Path2D();
          submerged.moveTo(floatX - 13, floatY + 4);
          submerged.quadraticCurveTo(floatX, floatY + 7.5, floatX + 13, floatY + 3);
          submerged.lineTo(floatX + 13, floatY + 13);
          submerged.lineTo(floatX - 13, floatY + 13);
          submerged.closePath();
          paint(submerged, tone("#6eb599", "#539982", 0.36));
        });
        oval(floatX - 3.9, floatY - 5.1, 3.1, 1.65, tone("#fff9df", "#ffe6bc"));

        paint(`M33 94 C33 89 42 88 42 95 C39 116 39 146 41 162
          C42 172 37 173 34 164 C30 150 29 116 33 94 Z`,
          gradient(33, 92, 43, 174, tone("#fffef0", "#edf8e8", 0.77),
            tone("#f8fff1", "#daf6e6", 0.46), tone("#e6f9e5", "#d0ebde", 0)));
        line("M126 99 L126 160 C126 173 121 184 113 189",
          gradient(126, 99, 120, 192, tone("#e2f5dc", "#d3ebdb", 0),
            tone("#c6f0d7", "#a7daca", 0.51), tone("#eff9e3", "#d4eddf", 0.66)), 1.8);
        line("M39 181 C48 193 67 196 82 195", tone("#e8fbe5", "#c0ead5", 0.63), 1.8);
        if (frost > 0.01) faded(frost * 0.76, () => {
          paint(`M24 81 L54 86 C48 94 49 108 43 111 C38 114 38 103 35 104
            C29 107 32 119 24 124 Z`,
            gradient(33, 85, 44, 123, tone("#f4fbef", "#dbefe5", 0.91),
              tone("#e5f7ed", "#c4e3d8", 0)));
        });
      });
      line(tank, pine, 4.4);

      paint(`M25 72 C38 81 112 83 134 69 L134 78 C131 89 116 96 79 97
        C51 97 31 91 26 83 Z`,
        gradient(41, 77, 125, 95, tone("#77896c", "#657764"),
          tone("#485e46", "#394e40")), pine, 2.6);
      paint(lid, gradient(35, 49, 127, 93,
        tone("#fff4db", "#e4dcc4"), tone("#e0e6cf", "#b6c0ac"),
        tone("#a6aa97", "#797b71")), sageEdge, 4.4);
      paint(lidTop, gradient(39, 41, 115, 79,
        tone("#fff9e6", "#e8e6d3"), tone("#dce8cf", "#c0d0b6"),
        tone("#b4c5a7", "#94a88d")));
      line("M25 66 C39 79 81 81 111 75 C121 73 130 69 133 65",
        tone("#7a8b70", "#677966", 0.61), 2);
      line("M29 73 C42 83 77 86 111 80", tone("#fff9e7", "#e9edda", 0.72), 1.6);

      const basin = `M47 56 C47 50 61 46 81 46 C99 46 112 49 113 54
        C114 60 101 64 81 65 C62 66 48 62 47 56 Z`;
      paint(basin, gradient(72, 48, 81, 66, tone("#a3b59b", "#819783"),
        tone("#d6e4cd", "#b4c5b1"), tone("#f7f2dc", "#d4d8c9")));
      paint("M79 55 Q86 53 96 54 Q100 55 97 57 Q90 60 82 59 Q77 58 79 55 Z",
        tone("#708c71", "#567362"));
      if (wet > 0.01) clipped(basin, () => {
        faded(wet, () => {
          oval(81, 58.6, 30, 8.4, gradient(70, 49, 83, 65,
            tone("#b1e4c9", "#91c5b2", 0.15), tone("#a0dfbe", "#7bbba6", 0.58),
            tone("#e1f9e4", "#c7efdd", 0.74)));
          const u = fract(t * 2.1);
          faded(Math.sin(Math.PI * u) * 0.82, () => {
            oval(66, 55.4, 2.4 + 15 * u, 0.75 + 4.1 * u, null,
              tone("#fffef0", "#e1f9ed"), 1.35);
          });
        });
      });
      if (frost > 0.01) clipped(lidTop, () => {
        faded(frost, () => {
          paint(`M20 60 C22 49 32 42 49 39 C66 36 87 35 105 38
            C98 43 90 40 80 44 C71 48 65 44 58 48
            C49 53 44 48 40 54 C35 62 28 56 22 64 Z`,
            gradient(42, 39, 46, 61, tone("#fffff3", "#e9f6ed"),
              tone("#dfefe1", "#c5dfd2"), tone("#a3c9b6", "#92b9ad", 0.67)));
          line("M26 56 C32 47 44 43 57 42", tone("#fffef3", "#effdf3", 0.84), 1.8);
        });
      });
      line("M25 59 C28 49 42 43 57 41",
        tone("#fff9e7", "#e8f2df", sun ? 0.9 : 0.64), 2.15);

      paint(`M118 160 Q126 157 132 161 Q137 164 136 172
        Q135 181 128 185 L120 184 Q114 182 115 173 Q115 164 118 160 Z`,
        gradient(117, 161, 133, 185, tone("#ecd8a6", "#ccb38a"),
          tone("#b29463", "#957d5b"), tone("#765a40", "#614c3a")), brassEdge, 2.7);
      line("M120 164 Q116 170 118 177", tone("#fff1c7", "#ebd7ad", 0.69), 1.5);
      oval(127.5, 171.5, 4.5, 6.3, gradient(124, 166, 131, 178,
        tone("#e3c587", "#c2ad7e"), tone("#a08456", "#827050")), brassEdge, 1.5);

      paint(trough, gradient(122, 174, 214, 225, tone("#fff8e7", "#e6decc"),
        tone("#f1edda", "#c7c3b4"), tone("#b9acaa", "#94878e")), clayEdge, 4.4);
      clipped(trough, () => {
        paint(`M214 193 C223 191 231 187 239 182 L242 225 L198 225
          C209 217 213 207 214 193 Z`,
          gradient(207, 201, 237, 215, tone("#a09192", "#8d7e87", 0),
            tone("#9b8791", "#827280", 0.29), tone("#7f6b7d", "#6b5b70", 0.48)));
      });
      paint(rim, gradient(125, 176, 202, 201, tone("#fffae9", "#e8e3d1"),
        tone("#e7ead7", "#c8cfba"), tone("#c0ccb1", "#a0b097")));
      line("M111 193 C115 198 124 201 135 201 L192 201 C211 201 224 197 231 192",
        tone("#8e977e", "#788172", 0.67), 2);
      paint(cavity, gradient(140, 173, 143, 196, tone("#504333", "#40372f"),
        tone("#6c624c", "#5b5446"), tone("#897556", "#72624d")), soilEdge, 2.2);

      clipped(cavity, () => {
        paint(`M118 196 C117 190 130 186 141 185 C156 181 165 186 176 183
          C186 180 196 184 205 183 C218 182 224 184 232 190 L234 199 Z`,
          gradient(151, 181, 160, 199, tone("#b49a70", "#907a61"),
            tone("#94815e", "#796b53"), tone("#6c5843", "#5a4d42")));
        faded(motion.soil, () => {
          oval(soilX, soilY, 15.2, 5.1, gradient(soilX, 185, soilX + 2, 196,
            tone("#454b3a", "#394138"), tone("#5c6348", "#4c5847"),
            tone("#767958", "#64694f")));
        });
        const u = fract(dropPhase + 0.12);
        faded(runoff * (1 - u) ** 2, () => {
          oval(soilX, soilY, 1.6 + 9 * u, 0.6 + 2.9 * u, null,
            tone("#ddffe8", "#bfe9d5", 0.86), 1.55);
        });
        oval(187, 193.3, 8.5, 2.8, tone("#433a2c", "#34352b", 0.68));
      });
      line("M114 191 C121 197 139 198 155 198 L180 198",
        tone("#ffffed", "#ecebdb", 0.87), 1.9);

      if (frost > 0.01) faded(frost, () => {
        paint(`M195 171 C205 170 218 171 226 173 C232 175 236 178 236 182
          C233 184 230 184 229 180 C222 176 215 177 209 175
          C204 175 199 174 195 171 Z`,
          gradient(212, 171, 228, 184, tone("#fffff5", "#eaf5eb"),
            tone("#daeade", "#c6dfd3"), tone("#aac7b9", "#93b6ac")));
        line("M218 174 Q229 175 233 179", tone("#fcfff2", "#edf9ef", 0.81), 1.45);
      });

      if (wear > 0.22) faded(ease(0.22, 0.94, wear), () => {
        line("M204 212 Q209 211 214 208", tone("#8f7d75", "#77666e", 0.63), 1.35);
        line("M206 214 Q211 212 216 209", tone("#fff2db", "#e5d7c6", 0.69), 1.3);
        line("M44 216 L50 216", tone("#fad29c", "#dbb18a", 0.43), 1.15);
      });

      c.save();
      c.translate(rightX, rightY);
      c.rotate(rightAngle);
      paint(rightLeaf, gradient(4, -28, 24, 2,
        tone("#e5f393", "#b8cf83"), tone("#abd45c", "#8cb05e"),
        tone("#669e4b", "#527d4c")), leafEdge, 2.85);
      paint(`M0 0 C13 -8 26 -19 38 -36 C35 -22 30 -12 23 -7
        C16 -2 8 0 0 0 Z`,
        gradient(13, -22, 29, -5, tone("#71934d", "#5b8049", 0),
          tone("#406737", "#365d39", 0.44)));
      line("M2 -2 C13 -10 23 -16 33 -30", tone("#e2eea3", "#bacb91"), 1.7);
      line("M4 -16 C7 -23 13 -27 21 -30", tone("#fffcc4", "#e3efb2", 0.61), 1.65);
      if (frost > 0.01) faded(frost * 0.87, () => {
        paint(`M11 -28 C22 -36 32 -34 38 -38 C36 -33 32 -31 26 -31
          C21 -31 18 -27 11 -28 Z`, tone("#f4f8e6", "#deefe1"));
      });
      c.restore();

      const stem = new Path2D();
      stem.moveTo(187, 193.2);
      stem.bezierCurveTo(185, 185, leftX - 0.6, 178, leftX, leftY);
      stem.bezierCurveTo(leftX + 1, leftY - 5, rightX - 2, rightY + 4, rightX + 1, rightY - 1);
      line(stem, tone("#3c582e", "#344c2d"), 6.4);
      line(stem, gradient(183, 191, 192, 160, tone("#759a4b", "#62834b"),
        tone("#c9e481", "#a8c26d")), 3.4);

      if (runoff > 0.025) {
        const u = dropPhase;
        const y = mix(dripY, soilY, u * (0.31 + 0.69 * u));
        faded(runoff * ease(0, 0.10, u) * (1 - ease(0.88, 1, u)), () => {
          oval(mix(dripX, soilX, u), y, 1.95 - 0.46 * u, 2.05 + 1.6 * u,
            gradient(dripX - 2, y - 2, dripX + 2, y + 3, tone("#f4fff0", "#d9fbea"),
              tone("#9bdec4", "#77c3ad"), tone("#62b19a", "#529d8b")));
        });
      }

      const mouthY = 135.8;
      const fall = hitY - mouthY;
      const speed = 26;
      const gravity = 1060;
      const flight = (Math.sqrt(speed * speed + 2 * gravity * fall) - speed) / gravity;
      const stream = [];
      const shine = [];

      for (let i = 0; i <= 18; i++) {
        const seconds = flight * i / 18;
        const distance = speed * seconds + 0.5 * gravity * seconds * seconds;
        const u = distance / fall;
        const x = 172 + (hitX - 172) * u * (0.25 + 0.75 * u);
        const on = ease(0.06, 0.78, valveAt(t - seconds));
        const pulse = 1 + 0.11 * Math.sin(tau * 4.7 * (t - seconds));
        const width = on * pulse * (3.85 - 1.37 * u);
        stream.push([x, mouthY + distance, width]);
        shine.push([x - width * 0.37, mouthY + distance, width * 0.24]);
      }

      function ribbon(points) {
        const p = new Path2D();
        const [x, y, width] = points[0];
        p.moveTo(x - width, y);
        for (const [px, py, w] of points) p.lineTo(px - w, py);
        for (let i = points.length - 1; i >= 0; i--) {
          const [px, py, w] = points[i];
          p.lineTo(px + w, py);
        }
        p.closePath();
        return p;
      }

      paint(ribbon(stream), gradient(168, mouthY, 176, hitY,
        tone("#e4faec", "#cdf3e2"), tone("#94d8bc", "#76c2ab"),
        tone("#67b69b", "#539d8b")));
      paint(ribbon(shine), gradient(170, mouthY, hitX, hitY,
        tone("#fffff5", "#e5fff3", 0.74), tone("#effff3", "#d9fff0", 0.91)));

      c.save();
      c.translate(leftX, leftY);
      c.rotate(leftAngle);
      paint(leftLeaf, gradient(-27, -24, -11, 3,
        tone("#e8f58a", "#bed67d"), tone("#afda54", "#8eb35a"),
        tone("#679843", "#527a47")), leafEdge, 2.75);
      paint("M0 0 C-14 -5 -25 -13 -34 -22 C-26 -6 -13 4 0 0 Z",
        gradient(-25, -15, -13, 0, tone("#7b9b4b", "#69854a", 0),
          tone("#48753c", "#41663c", 0.3)));
      line("M-2 -1 C-14 -6 -23 -12 -32 -20", tone("#eaf3ad", "#c5d597"), 1.65);
      if (contact > 0.02) faded(contact, () => {
        oval(-12.6, -16.3, 3.2 + 0.5 * leafBeat, 1.85,
          tone("#f1fff0", "#d4fff0", 0.76));
        line("M-11 -15 Q-8 -12 -6 -9.5", tone("#e4fbe6", "#bcebd4", 0.59), 1.4);
      });
      c.restore();

      paint(`M161 126 C161 122 166 121 172 121 C178 121 183 123 183 126
        L183 132 C183 136 178 138 172 138 C166 138 161 136 161 132 Z`,
        gradient(161, 123, 182, 136, tone("#f7e9c5", "#dcc8a2"),
          tone("#d2b684", "#b49b74"), tone("#9e8260", "#826c56")), brassEdge, 2.8);
      oval(172, 133.3, 7.9, 3.0, bore, tone("#ae9068", "#8f775b"), 1.3);
      if (opening > 0.06) {
        oval(172, 134.65, 3.35 * opening, 1.2 * opening, tone("#c8f9e7", "#b7f1e1"));
      }
      line("M164 126 Q170 123 178 125", tone("#fff3d4", "#f2dbb6", 0.82), 1.35);

      paint("M146 105 Q152 101 159 105 L159 112 Q153 117 146 112 Z",
        gradient(146, 105, 160, 114, tone("#e4cb95", "#c9b488"),
          tone("#b39868", "#9a825e"), tone("#84674d", "#6f5846")), brassEdge, 2.35);
      const elapsed = t - valves[valves.length - 1].at;
      const settle = ease(0.25, 0.43, elapsed) * (1 - ease(0.47, 0.80, elapsed));
      const angle = -0.75 + Math.PI * 0.5 * opening + 0.105 * settle * Math.sin((elapsed - 0.39) * 20);
      const handle = `M-8 -6 C-5 -8 -1 -7 2 -5 L10 -6 Q15 -6 15 -1
        L15 2 Q15 6 10 6 L2 5 Q-3 8 -8 5 Q-11 2 -8 -6 Z`;

      c.save();
      c.translate(152, 103.8);
      c.scale(1, 0.68);
      c.rotate(angle);
      paint(handle, gradient(-8, -7, 14, 7, tone("#ffe2ac", "#eac496"),
        tone("#e9a168", "#ca895b"), tone("#ad6948", "#8f5945")), "#613d2c", 3.5);
      line("M-6 -3.7 Q-2 -5 2 -2.8 L10 -3.5", tone("#fff0cd", "#f4d4af", 0.79), 1.85);
      c.restore();

      c.restore();
    };
  })()
});
