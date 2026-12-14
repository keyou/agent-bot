Kaka.define({
  type: "object",
  name: "风车",
  use: "harvest",

  draw: (() => {
    const TAU = Math.PI * 2;
    const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
    const unit = x => Number.isFinite(x) ? clamp(x, 0, 1) : 0;
    const fraction = x => x - Math.floor(x);
    const noise = i => fraction(Math.sin(i * 127.1 + 311.7) * 43758.5453);
    const wrap = x => fraction(x / TAU) * TAU;
    const ease = x => {
      const u = unit(x);
      return u * u * (3 - 2 * u);
    };
    const approach = (x, y, rate, dt) => x + (y - x) * -Math.expm1(-rate * dt);

    function mix(a, b, amount) {
      const u = unit(amount);
      const p = parseInt(a.slice(1), 16);
      const q = parseInt(b.slice(1), 16);
      const channel = shift => {
        const lo = (p >> shift) & 255;
        const hi = (q >> shift) & 255;
        return Math.round(lo + (hi - lo) * u);
      };
      return "#" + (0x1000000 + (channel(16) << 16) + (channel(8) << 8) + channel(0))
        .toString(16).slice(1);
    }

    const paths = new Map();
    function path(d) {
      if (typeof d !== "string") return d;
      if (!paths.has(d)) paths.set(d, new Path2D(d));
      return paths.get(d);
    }

    const tower = path("M85 91 C102 83 138 82 154 91 C153 126 158 171 170 201 Q173 206 176 210 C162 221 89 225 64 211 C76 182 82 140 85 91Z");
    const cap = path("M66 94 C69 87 75 84 78 73 C82 60 90 54 104 46 Q111 42 116 35 Q120 41 132 47 C147 54 157 62 160 73 C163 83 170 87 177 91 C171 102 146 106 118 107 C95 107 75 103 66 97Z");
    const bay = path("M147 146 Q169 137 195 139 Q213 139 219 148 L220 208 Q214 216 198 218 L159 216Z");
    const bayCap = path("M148 145 Q160 130 183 129 C201 128 216 135 225 144 Q223 151 211 152 Q182 143 151 152Z");
    const shell = path("M171 172 C165 162 169 149 181 142 C193 135 208 137 215 146 C225 157 221 173 212 180 C205 186 198 186 192 181 C182 184 175 180 171 172Z");
    const glass = path("M183 159 C185 152 192 148 199 150 C207 151 211 158 208 165 C205 172 199 175 192 173 C185 172 180 165 183 159Z");
    const gearWindow = path("M96 156 L97 144 C97 135 103 130 111 130 C120 130 127 137 128 146 L128 157 Q112 162 96 156Z");
    const door = path("M95 212 L95 195 C95 187 102 181 111 181 C120 181 127 187 127 196 L128 213 Q110 217 95 212Z");
    const transom = path("M99 196 C99 190 104 185 111 185 C118 185 123 190 123 197 Q112 199 99 196Z");
    const porthole = path("M144 130 L143 119 C143 114 146 111 150 112 Q155 113 156 119 L157 129 Q151 133 144 130Z");

    const masonry = [];
    const stoneHeights = [90, 103, 116, 130, 145, 160, 176, 193, 210, 228];
    for (let row = 0; row < stoneHeights.length - 1; row++) {
      const curve = x => 5.5 - (x - 106) * (x - 106) * 0.0026;
      const edges = Array.from({ length: 9 }, (_, i) =>
        52 - (row % 2) * 8 + 18 * i + (noise(row * 13 + i) - 0.5) * 6
      );
      for (let i = 0; i < edges.length - 1; i++) {
        const left = edges[i];
        const right = edges[i + 1];
        const offset = (noise(row * 31 + i + 100) - 0.5) * 3.2;
        const top = stoneHeights[row];
        const bottom = stoneHeights[row + 1];
        const tl = top + curve(left) + offset * 0.45;
        const tr = top + curve(right) - offset * 0.35;
        const bl = bottom + curve(left);
        const br = bottom + curve(right);
        const face = new Path2D();
        face.moveTo(left + 1.4, tl + 1.9);
        face.quadraticCurveTo(left + 1.3, tl + 0.55, left + 3.3, tl + 0.5);
        face.quadraticCurveTo((left + right) / 2, (tl + tr) / 2 + 0.5, right - 2, tr + 0.5);
        face.quadraticCurveTo(right - 0.55, tr + 0.65, right - 0.45, tr + 2.5);
        face.lineTo(right - 0.7 + offset, br - 2.2);
        face.quadraticCurveTo(right - 0.8 + offset, br - 0.8, right - 3 + offset, br - 0.55);
        face.quadraticCurveTo((left + right) / 2, (bl + br) / 2 + 0.1, left + 1 + offset, bl - 0.85);
        face.quadraticCurveTo(left - 0.1 + offset, bl - 1, left + 0.05 + offset, bl - 2.5);
        face.closePath();
        const bevel = new Path2D();
        bevel.moveTo(left + 2 + offset, bl - 3);
        bevel.lineTo(left + 2.4, tl + 2.7);
        bevel.quadraticCurveTo((left + right) / 2, (tl + tr) / 2 + 1.4, right - 2.4, tr + 1.5);
        masonry.push({ face, bevel, value: noise(row * 17 + i + 286), left });
      }
    }

    const tileRows = [
      [111, 37, 121, 3], [102, 43, 130, 5], [91, 49, 141, 7],
      [83, 57, 151, 8], [77, 67, 159, 9], [72, 77, 165, 9],
      [67, 87, 173, 10], [64, 98, 178, 10]
    ];
    const tiles = [];
    for (let row = tileRows.length - 2; row >= 0; row--) {
      const [l0, y0, r0, count] = tileRows[row];
      const [l1, y1, r1] = tileRows[row + 1];
      const stagger = row % 2 === 0 ? 0.42 : 0;
      for (let i = -1; i < count + 1; i++) {
        const s = (i + stagger) / count;
        const e = s + 1 / count;
        const m = (s + e) / 2;
        const j = noise(row * 23 + i + 124);
        const top = u => y0 + (2.8 + row * 0.94) * Math.sin(Math.PI * u);
        const bottom = u => y1 + (3.7 + row * 1.06) * Math.sin(Math.PI * u);
        const a = l0 + (r0 - l0) * s;
        const b = l0 + (r0 - l0) * e;
        const d = l1 + (r1 - l1) * s;
        const f = l1 + (r1 - l1) * e;
        const mid = (d + f) / 2;
        const face = new Path2D();
        face.moveTo(a + 0.18, top(s));
        face.quadraticCurveTo((a + b) / 2, top(m) - 0.35, b - 0.18, top(e));
        face.lineTo(f - 0.3, bottom(e) - 0.6);
        face.bezierCurveTo(f - 0.8, bottom(e) + 1.5, mid + 2, bottom(m) + 2.6 + j, mid, bottom(m) + 2.5);
        face.quadraticCurveTo(d + 0.45, bottom(s) + 2.2, d + 0.22, bottom(s) - 0.4);
        face.closePath();
        const lip = new Path2D();
        lip.moveTo(d + 1.1, bottom(s) - 1.4);
        lip.quadraticCurveTo(mid - 1, bottom(m) + 3.25, f - 1.5, bottom(e));
        const clayMark = new Path2D();
        clayMark.moveTo(a * 0.47 + d * 0.53 + 2, (top(s) + bottom(s)) / 2);
        clayMark.quadraticCurveTo(mid - 1.7, bottom(m) - 3.4, mid + 0.1, bottom(m) - 3.7);
        tiles.push({ face, lip, clayMark, m, j, row });
      }
    }

    const stoneGrain = Array.from({ length: 188 }, (_, i) => {
      const k = i * 5 + 801;
      return {
        x: 63 + noise(k) * 112,
        y: 97 + noise(k + 1) * 125,
        w: 0.22 + noise(k + 2) * 0.72,
        h: 0.17 + noise(k + 3) * 0.4,
        angle: (noise(k + 4) - 0.5) * 1.8
      };
    });

    const weave = new Path2D();
    for (let i = 0; i < 32; i++) {
      const x = 33 + i * 1.9;
      weave.moveTo(x, 4);
      weave.quadraticCurveTo(x - 2.3, -9, x + 2.5, -31);
    }
    const crossWeave = new Path2D();
    for (let i = 0; i < 15; i++) {
      const y = 3 - i * 2.3;
      crossWeave.moveTo(28, y + 3);
      crossWeave.bezierCurveTo(48, y - 2, 73, y - 3, 95, y);
    }

    function cogShape(pitch, teeth) {
      const outline = new Path2D();
      const step = TAU / teeth;
      for (let i = 0; i < teeth; i++) {
        const center = i * step;
        const corners = [
          [-0.50, pitch - 1.4], [-0.31, pitch - 1.4],
          [-0.18, pitch + 1.1], [0.18, pitch + 1.1], [0.31, pitch - 1.4]
        ];
        for (const [offset, radius] of corners) {
          const angle = center + offset * step;
          const x = Math.cos(angle) * radius;
          const y = Math.sin(angle) * radius;
          if (i === 0 && offset === -0.50) outline.moveTo(x, y);
          else outline.lineTo(x, y);
        }
      }
      outline.closePath();
      for (let i = 0; i < 3; i++) {
        const x = Math.cos(i * TAU / 3) * pitch * 0.51;
        const y = Math.sin(i * TAU / 3) * pitch * 0.51;
        const radius = pitch * 0.19;
        outline.moveTo(x + radius, y);
        outline.arc(x, y, radius, 0, TAU);
        outline.closePath();
      }
      return outline;
    }

    const millGear = cogShape(9.0, 12);
    const pinion = cogShape(6.0, 8);

    return function draw(c, env = {}, r = {}, a = {}) {
      const time = Number.isFinite(r.time) ? clamp(r.time, -1e8, 1e8) : 0;
      const wind = Number.isFinite(env.wind) ? unit(env.wind) : 0.28;
      const working = r.action === "use" ? 1 : 0;
      const rain = env.rain || env.sky === "rain" ? 1 : 0;
      const snow = env.snow || env.sky === "snow" ? 1 : 0;
      const night = env.night ? 1 : 0;
      const sunshine = (env.sun || env.sky === "sun" || !env.sky) && !rain && !snow ? 1 : 0;
      const stageWear = unit(r.wear);
      const age = r.stage === "worn" ? 0.73 + 0.27 * stageWear
        : r.stage === "used" ? 0.32 + 0.34 * stageWear
        : 0.02 + 0.23 * stageWear;
      const distance = Number.isFinite(env.kakaDistance) ? env.kakaDistance
        : Number.isFinite(env.kakaDx) && Number.isFinite(env.kakaDy)
          ? Math.hypot(env.kakaDx, env.kakaDy)
          : env.kakaState === "approach" ? 65 : 100;
      const visitor = env.hover ? 1 : env.kakaPresent ? ease((112 - distance) / 52) : 0;
      const gust = 0.15 * Math.sin(time * 1.4 + 0.5) + 0.08 * Math.sin(time * 3.13);
      const windSpeed = (load, wet, ice, patina) =>
        Math.max(0.095, (0.19 + wind * (1.48 + gust) + load * 0.52 - wet * 0.09 - ice * 0.16) * (1 - patina * 0.11));

      let wet = rain;
      let frost = snow;
      let dark = night;
      let sun = sunshine;
      let wear = age;
      let work = working;
      let peek = visitor;
      let speed = windSpeed(work, wet, frost, wear);
      let angle = wrap(-0.66 + time * speed);

      if (a.state) {
        let motion = a.state.windmill;
        if (!motion || !Number.isFinite(motion.time) || time < motion.time) {
          motion = a.state.windmill = {
            time, wet, frost, dark, sun, wear, work, peek, speed, angle
          };
        }
        const dt = clamp(time - motion.time, 0, 0.2);
        motion.time = time;
        wet = motion.wet = approach(motion.wet, rain, rain ? 2.8 : 1.1, dt);
        frost = motion.frost = approach(motion.frost, snow, snow ? 1.45 : 0.67, dt);
        dark = motion.dark = approach(motion.dark, night, 2.5, dt);
        sun = motion.sun = approach(motion.sun, sunshine, 2.2, dt);
        wear = motion.wear = approach(motion.wear, age, 2.7, dt);
        work = motion.work = approach(motion.work, working, working ? 2.8 : 1.7, dt);
        peek = motion.peek = approach(motion.peek, visitor, visitor > motion.peek ? 4.8 : 2.3, dt);

        const target = windSpeed(work, wet, frost, wear);
        const rate = target > motion.speed ? 1.48 : 0.91;
        const response = -Math.expm1(-dt * rate);
        angle = motion.angle = wrap(motion.angle + target * dt + (motion.speed - target) * response / rate);
        speed = motion.speed = motion.speed + (target - motion.speed) * response;
      }

      const pump = angle * 4;
      const stroke = (1 - Math.cos(pump)) * 1.7 * work;
      const flow = work * (0.67 + 0.33 * (0.5 + 0.5 * Math.sin(pump - 0.75)));
      const amber = dark * (0.87 + 0.05 * Math.sin(time * 4.1) + 0.04 * Math.cos(time * 7.9));
      const lit = (color, strength = 0.48) => mix(color, "#242b48", dark * strength);
      const stone = (color, strength = 0.23) => lit(mix(color, "#777f6d", wear * strength + wet * 0.13));
      const clay = color => lit(mix(mix(color, "#8a6b71", wear * 0.38), "#4b304a", wet * 0.31));
      const teal = color => lit(mix(color, "#526e64", wear * 0.24));

      function scope(fn) {
        c.save();
        try {
          fn();
        } finally {
          c.restore();
        }
      }
      function opacity(value, fn) {
        if (value <= 0) return;
        scope(() => {
          c.globalAlpha *= unit(value);
          fn();
        });
      }
      function within(d, fn) {
        scope(() => {
          c.clip(path(d));
          fn();
        });
      }
      function at(x, y, theta, fn) {
        scope(() => {
          c.translate(x, y);
          c.rotate(theta);
          fn();
        });
      }
      function linear(x0, y0, x1, y1, ...colors) {
        const g = c.createLinearGradient(x0, y0, x1, y1);
        colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
        return g;
      }
      function radial(x, y, radius, ...colors) {
        const g = c.createRadialGradient(x, y, 0, x, y, radius);
        colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
        return g;
      }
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
      const line = (d, color, width) => paint(d, null, color, width);

      function oval(x, y, rx, ry, fill, edge, width = 1, theta = 0) {
        const p = new Path2D();
        p.ellipse(x, y, rx, ry, theta, 0, TAU);
        paint(p, fill, edge, width);
      }
      function boss(x, y, radius, warm) {
        const metal = warm
          ? linear(x - radius, y - radius, x + radius, y + radius, lit("#fae0a0", 0.25), lit("#b4744b"), "#49323a")
          : linear(x - radius, y - radius, x + radius, y + radius, lit("#bfd1bd"), teal("#557b75"), "#2a3b49");
        oval(x, y, radius, radius * 0.91, metal, "#332d39", 0.55);
        oval(x - radius * 0.24, y - radius * 0.29, radius * 0.25, radius * 0.16,
          warm ? "#fff0bc9e" : "#e2f9df94", null, 1, -0.4);
      }

      function drawBay() {
        paint(bay, linear(154, 157, 224, 182, stone("#b89b82"), stone("#d9c6a2"), stone("#7a6c68")), "#473746", 1.4);
        within(bay, () => {
          line("M147 158 Q184 148 223 158 M152 171 Q185 164 223 172 M157 187 Q184 180 222 187 M157 202 Q192 195 222 201 M208 153 L208 168 M214 170 L213 185 M212 199 L213 213", "#59445379", 1.1);
          line("M206 186 Q211 186 217 189 M209 203 L216 204", "#fff0c866", 0.8);
          paint("M152 142 Q179 137 224 145 L223 177 Q190 155 152 163Z",
            linear(183, 143, 183, 175, "#2f243dd9", "#4331454d", "#392c4400"));
        });
        paint("M157 210 Q183 207 200 210 Q212 209 221 205 L221 211 Q215 217 199 219 L157 218Z",
          linear(182, 209, 183, 218, stone("#d0b792"), stone("#8e7b75"), "#4d4250"), "#4c3d48", 1.05);
        paint("M174 208 L173 173 C173 155 183 147 196 148 C211 150 215 163 214 176 L215 208 Q197 213 174 208Z",
          linear(179, 155, 211, 202, "#342e3d", "#3e4244", "#222b38"), stone("#a08973"), 1.15);
        paint(bayCap, linear(158, 132, 219, 151, clay("#cd7b65"), clay("#9f4b4d"), clay("#603d55")), "#503044", 1.35);
        within(bayCap, () => {
          for (let i = 0; i < 7; i++) {
            const x = 153 + i * 10.9;
            const y = 129 + (i - 3) ** 2 * 0.95;
            const seam = new Path2D();
            seam.moveTo(x + 3, y - 3);
            seam.quadraticCurveTo(x + 0.8, y + 5, x, y + 13);
            line(seam, "#522a405e", 1.15);
          }
          line("M146 143 Q175 134 199 137 Q219 141 225 146 M147 148 Q170 140 196 142 Q216 145 226 149",
            "#fbb39278", 1.05);
        });
        opacity(frost, () => {
          paint("M153 141 C163 133 175 128 185 128 Q195 126 204 131 C213 133 217 136 222 141 Q222 144 216 143 Q208 139 204 141 C198 145 195 138 188 139 C178 139 174 142 166 141 Q159 145 153 141Z",
            linear(176, 127, 189, 145, lit("#fafaf0", 0.55), lit("#dcebf0"), "#8faabb"), "#adbdcb", 0.45);
        });
      }

      function drawStone() {
        paint(tower, linear(65, 151, 171, 159,
          stone("#ac896d"), stone("#e7c8a0"), stone("#f5dfb8"), stone("#c2a187"), stone("#796b72")),
          "#54404a", 1.55);

        within(tower, () => {
          for (const block of masonry) {
            const value = block.value;
            paint(block.face,
              value > 0.72 ? "#fff0cf36" : value < 0.23 ? "#8263743d" : "#ffdfb416",
              "#694d5739", 0.72 + wear * 0.28);
            line(block.bevel, block.left < 126 ? "#fff4cf68" : "#ffe2c535", 0.87);
          }
          paint(tower, linear(110, 98, 110, 134, "#302335e6", "#4f394e58", "#613a4200"));
          paint(tower, linear(147, 157, 165, 219, "#756c8100", "#756c8100", "#4b3e568f"));
          opacity(sun * (1 - dark) * 0.78, () => {
            paint(tower, radial(91, 133, 48, "#fff3c154", "#fff4d322", "#fff0cd00"));
          });
          for (let i = 0; i < stoneGrain.length; i++) {
            const g = stoneGrain[i];
            if ((g.x < 127 && g.y > 120 && g.y < 181) && i % 3 === 0) continue;
            oval(g.x, g.y, g.w, g.h, i % 4 === 0 ? "#fff5d490" : "#5b4c6337", null, 1, g.angle);
          }
          opacity(0.17 + wet * 0.23 + wear * 0.35, () => {
            paint("M66 212 C69 200 74 202 75 194 Q80 192 84 197 C89 194 94 199 98 196 Q103 198 99 202 Q106 204 112 205 Q118 210 123 215Z",
              linear(83, 192, 85, 218, "#807e5b00", "#697555bc", "#455a51"));
            paint("M148 174 Q154 169 159 173 L170 207 Q162 213 155 205 Q158 198 152 195 Q156 188 149 186Z",
              linear(145, 176, 165, 201, "#82906c10", "#667959a8", "#394e477f"));
            line("M76 203 Q81 197 87 200 M92 205 L96 203 M156 191 Q160 192 161 196", "#bed08a95", 1.3);
          });
          opacity(ease((wear - 0.27) / 0.63), () => {
            paint("M72 175 L79 172 L83 174 L90 173 L94 177 L89 184 L91 189 L83 190 L77 193 L68 191Z",
              linear(75, 173, 84, 192, "#bd8e77", "#a76b5c", "#755861"), "#ffeecc89", 0.85);
            line("M70 184 Q78 182 91 184 M80 174 L79 182 M84 184 L83 190", "#513c4888", 1.25);
            paint("M132 131 L136 127 L140 130 L138 134 L143 138 L140 146 L135 144 L137 137Z", "#8a6a6489");
            line("M144 168 L140 175 L144 181 L140 187 M144 181 L149 183 M82 118 L87 123 L85 128", "#614d54b0", 0.8);
            line("M141 176 L145 181 L142 186 M85 129 L88 125", "#fff0cb8c", 0.65);
          });
          opacity(amber, () => {
            paint(tower, radial(110, 143, 26, "#ffba4b6b", "#eca25632", "#ff9d3500"));
            paint(tower, radial(110, 192, 25, "#ffd57860", "#ffac4928", "#ffc07400"));
            paint(tower, radial(150, 122, 16, "#fcc36c78", "#ff9a5027", "#ffb64d00"));
          });
        });
        line("M84 112 C81 144 77 181 67 205", stone("#f9e3b3"), 1.2);

        paint("M69 204 Q88 211 115 212 Q149 213 172 204 L177 210 L174 217 Q156 224 117 223 Q83 223 63 216 L61 211Z",
          linear(66, 207, 169, 224, stone("#aba087"), stone("#d9c3a0"), stone("#ad9586"), stone("#696978")),
          "#4f414a", 1.3);
        line("M65 210 Q93 219 123 217 Q157 217 174 208", "#fff0c987", 1.13);
        line("M75 214 L75 219 M88 217 L87 220 M141 216 L141 221 M157 214 L158 219", "#56445491", 1);
      }

      function drawDoor() {
        paint("M88 214 L89 194 C89 183 99 174 111 174 C124 175 133 183 134 196 L134 215 Q112 222 88 214Z",
          linear(89, 178, 135, 216, stone("#f9dfab"), stone("#c6ab8e"), "#62515b"), "#644852", 1.45);
        line("M90 191 L95 193 M94 182 L100 186 M103 176 L106 182 M118 176 L116 182 M128 183 L122 187 M133 192 L128 194 M91 205 L96 205 M128 205 L133 204",
          "#735b6188", 0.85);
        paint(door, linear(93, 189, 130, 214, teal("#244451"), teal("#4f8b82"), teal("#224a53")), "#2c2c3d", 1.65);
        within(door, () => {
          line("M100 193 Q99 204 100 214 M106 197 L106 214 M114 197 L114 216 M121 197 L122 216",
            "#253344ba", 0.9);
          line("M101 200 Q102 206 101 212 M108 201 C110 204 106 206 108 212 M116 202 L116 214 M124 198 Q126 205 125 212",
            "#b5d8a665", 0.72);
          opacity(wear * 0.85, () => {
            line("M97 210 L98 214 M102 209 L103 214 M121 203 L120 206 M118 211 L118 213",
              "#d3ad8bad", 1.2);
          });
        });
        paint(transom, linear(105, 184, 114, 199, mix("#a77d5b", "#fbb86c", amber),
          mix("#f8d792", "#ffe5a1", amber), mix("#7e594d", "#d56a36", amber)), "#382d3b", 1.2);
        line("M111 185 L111 198 M102 189 L107 197 M120 189 L115 197 M100 197 Q111 200 124 197", "#493440", 1.1);
        line("M104 189 Q107 186 111 186", "#fff1bfbb", 0.8);
        paint("M96 200 L103 200 L104 201 L102 202 L96 202Z M96 208 L102 208 L103 209 L101 210 L96 210Z",
          lit("#a78255"), "#3d3947", 0.55);
        boss(121.4, 204.6, 1.75, true);
        oval(121.5, 207.2, 0.37, 0.78, "#261f2b");
        paint("M89 212 Q112 217 133 212 L135 216 Q114 221 87 217Z",
          linear(100, 211, 105, 219, stone("#eee3c4"), stone("#af998b"), "#66515e"), "#5c4954", 0.85);
        paint("M86 217 Q111 222 136 217 L137 220 Q113 226 84 221Z",
          linear(113, 216, 114, 224, stone("#e6ceb3"), stone("#958680"), "#6b5e6b"), "#5d4a56", 0.8);
      }

      function cog(shape, x, y, theta, radius) {
        at(x, y, theta, () => {
          c.fillStyle = linear(-radius, -radius, radius, radius,
            lit("#f5d898", 0.20), lit("#c18a58", 0.23), lit("#946051"), "#4f3944");
          c.fill(shape, "evenodd");
          line(shape, "#573b41", 0.62);
          oval(0, 0, radius * 0.81, radius * 0.81, null, "#ffe2a96e", 0.57);
          boss(0, 0, radius * 0.29, true);
          line("M-0.8 0 L0.8 0", "#473439", 0.56);
        });
      }

      function drawWindows() {
        paint("M91 157 L92 143 C92 131 101 123 111 124 C123 124 132 134 133 146 L134 158 Q112 165 91 157Z",
          linear(92, 127, 135, 161, stone("#ffe2ad"), stone("#c8a587"), stone("#74606a")), "#70525c", 1.25);
        line("M95 133 L99 137 M102 126 L105 131 M114 125 L114 130 M125 130 L122 134 M132 141 L127 143",
          "#71545c9a", 0.88);
        paint(gearWindow, linear(100, 130, 122, 160, "#252735", mix("#52454a", "#965736", amber), "#332334"),
          "#332933", 1.32);
        within(gearWindow, () => {
          paint(gearWindow, radial(102, 140, 23, "#ecae6166", "#a66b412b", "#d38b4400"));
          line("M103 127 L100 147 M109 127 L106 144", "#402d34", 2.1);
          line("M103 129 L101 144", "#d393596e", 0.72);
          paint("M102 154 Q111 153 119 157 L118 163 L100 162Z", "#221e2c9c");
          cog(millGear, 106.8, 145.3, angle * 2 + 0.29, 9);
          cog(pinion, 121.1, 149.6, -angle * 3 + 0.29 + Math.PI + Math.PI / 8, 6);
          paint(gearWindow, linear(97, 131, 128, 161, "#edf2ca31", "#c6f4e500", "#ccf3e010", "#f3c4853b"));
          line("M99 144 Q100 135 106 133 M122 152 L126 148", "#f7ebc28c", 0.75);
        });
        paint("M91 156 Q111 161 134 156 L135 160 Q112 166 90 160Z",
          linear(110, 156, 110, 163, stone("#eed2a4"), stone("#a98a7c"), "#625263"), "#634f55", 0.88);

        paint("M141 131 L140 120 Q140 109 149 109 Q157 109 159 118 L160 131 Q151 136 141 131Z",
          linear(141, 112, 161, 133, stone("#d5bd99"), stone("#a48a7f"), "#6c5a67"), "#68525b", 0.95);
        paint(porthole, linear(143, 113, 157, 132, "#293744", mix("#68817a", "#f7b566", dark * 0.90), "#3b3644"),
          "#303245", 0.95);
        within(porthole, () => {
          line("M146 115 L147 130 M154 116 L154 129", "#f5deb459", 0.66);
          opacity(peek, () => {
            at(149.5, 123.1 + (1 - peek) * 10 + Math.sin(time * 3.7) * 0.66,
              0.12 + Math.sin(time * 3.7 - 0.55) * 0.14, () => {
                line("M0 -10 L0 -2", "#fde2a78e", 0.56);
                paint("M-4 0 Q-1 -4 3 -2 Q5 -1 5.4 0.2 Q3 3 -0.4 2.3 L-2.6 1.4 L-5.4 2.6 L-4.7 0.3 L-5.8 -2Z",
                  linear(-3, -2, 2, 3, "#b7e8d6", "#4daab2", "#276277"), "#243948", 0.58);
                oval(3, -0.7, 0.54, 0.55, "#252942");
                line("M-1 -1.6 Q0.7 -2.2 2.2 -1.6", "#def8e5bc", 0.55);
              });
          });
        });
        line("M143 131 Q152 134 159 130", stone("#dfb98e"), 1.15);
      }

      function drawRoof() {
        paint("M67 92 Q113 108 174 89 L178 94 C172 104 147 110 120 111 C98 112 77 108 66 100 Q62 97 67 92Z",
          linear(71, 90, 158, 112, teal("#63837d"), teal("#3c6269"), "#303348"), "#3e3244", 1.5);
        line("M70 100 Q100 112 130 108 Q159 105 173 97", "#b6c7a777", 1.15);
        for (let i = 0; i < 7; i++) {
          const x = 79 + i * 12.4;
          const y = 107.8 - (x - 115) ** 2 * 0.0045;
          oval(x, y, 1.12, 1.9, "#243744b5", null, 1, -0.17);
        }
        paint(cap, linear(74, 48, 159, 101, clay("#d3896b"), clay("#b95c55"), clay("#874453"), clay("#50314a")),
          "#523044", 1.5);

        within(cap, () => {
          for (const tile of tiles) {
            const position = unit(tile.m);
            const litSide = Math.sin(Math.PI * position) * (1 - position * 0.79);
            let face = mix("#733e55", "#e78f6c", unit(0.23 + litSide * 0.78 + tile.j * 0.13 - position * 0.21));
            face = mix(face, "#623650", tile.row * 0.023 + 0.13 * wet);
            paint(tile.face, clay(face), "#583049a6", 0.88);
            line(tile.lip, tile.j > 0.51 ? "#fcc09b9f" : "#e48a767f", 0.6 + (1 - position) * 0.36);
            line(tile.clayMark, "#61324859", 0.55);
            if (tile.j > 0.69) {
              line(tile.clayMark, mix("#f5ad85", "#fdf6df", wet * 0.64), 0.42);
            }
          }
          paint(cap, linear(118, 80, 120, 108, "#60304b00", "#572d4616", "#48243c8a"));
          opacity(sun * (1 - dark) * 0.8, () => {
            paint(cap, radial(93, 64, 40, "#ffe8b65b", "#ffd19527", "#f5ae7900"));
          });
          opacity(wet * 0.8, () => {
            paint(cap, radial(125, 60, 52, "#dcdfef4e", "#bcd6df2b", "#bcd6df00"));
            line("M80 81 Q96 87 111 87 M129 72 Q142 70 151 69 M82 68 Q92 71 103 72 M135 97 Q152 95 164 91",
              "#d3e4ec8e", 0.83);
          });
          opacity(wear * wear * 0.79, () => {
            paint("M159 79 L164 85 L160 86 L161 90 L150 94 L145 92 L151 89 L150 86Z M87 83 L92 85 L90 88 L84 88 L81 87Z",
              "#655f607d");
            line("M151 90 L157 89 L160 85 M83 86 L88 86", "#d1b18a99", 0.78);
            line("M130 55 L127 59 L130 62 M137 62 L136 66 M94 79 L97 81 L97 84", "#4f314971", 0.77);
          });
        });
        line("M68 95 C88 107 147 110 174 94", clay("#dfa288"), 1.15);
        line("M70 89 C77 80 77 70 85 62", "#ffca9b9b", 0.87);

        opacity(frost, () => {
          paint("M77 70 C82 60 91 52 102 46 Q111 41 115 35 Q117 33 120 39 C126 44 133 45 138 50 Q143 56 138 57 Q133 54 128 55 C121 59 119 52 112 56 Q103 59 100 58 Q96 57 92 62 C87 66 82 64 81 70 Q78 74 77 70Z",
            linear(101, 38, 116, 74, lit("#fffff2", 0.4), lit("#e1eff0"), lit("#a4bace")), "#a7bac8", 0.72);
          line("M83 62 C93 54 100 53 107 48 Q115 43 116 39 M114 52 Q118 51 122 52",
            "#fffdefcf", 1.05);
          paint("M67 92 Q72 88 78 90 Q83 94 90 92 Q94 91 98 94 Q104 96 104 99 Q101 102 96 99 Q91 99 87 100 Q82 98 77 99 Q72 98 67 96Z",
            linear(79, 91, 83, 102, lit("#f3f8ed", 0.42), lit("#bdceda"), "#93aabb"), "#a4b9c5", 0.62);
          paint("M149 95 Q158 92 162 88 Q166 86 171 88 L176 91 Q177 95 169 95 Q165 96 164 101 Q162 102 162 97 Q156 100 151 99Z",
            linear(162, 87, 162, 103, lit("#eef6f1", 0.44), lit("#bed2e0"), "#8ba6bd"), "#9fb6ca", 0.65);
          line("M73 97 Q73 101 74 103 M169 94 Q169 99 169 102", "#d9ecedcb", 0.79);
        });

        paint("M109 43 Q109 40 112 38 C113 34 115 32 113 29 C111 26 113 24 117 24 Q121 24 121 27 Q121 30 118 31 Q118 36 122 41 Q117 45 109 43Z",
          linear(110, 26, 124, 43, teal("#bed4a8"), teal("#6ea397"), "#283f51"), "#334151", 1.1);
        paint("M114 27 Q115 24 118 25 Q121 26 119 28 Q117 29 114 27Z", "#354951", "#b6ca9caa", 0.69);
        line("M114 32 Q115 37 112 40 M111 42 Q116 43 120 41", "#e0e3b49e", 0.75);

        line("M172 98 C173 103 171 105 173 109 C175 113 173 115 174 119",
          teal("#446a6c"), 0.78);
        for (let i = 0; i < 4; i++) {
          oval(173 + (i % 2) * 0.45, 101 + i * 4.95, 1.06, 1.77, null, "#617f7f", 0.72, i % 2 ? -0.33 : 0.24);
        }
        opacity(wet, () => {
          const u = fraction(time * 1.36);
          oval(173.1 + Math.sin(u * TAU) * 0.42, 98 + u * 24, 0.77, 1.1 + u,
            "#b5e5f0ad", null, 1, -0.13);
          line("M164 94 Q169 92 172 93", "#daeff4ba", 0.78);
        });
      }

      function drawGlazeMill() {
        // The shell casing holds the glaze mill. The bend below it feeds a tasting cup.
        paint("M167 168 Q173 164 178 170 L183 196 L178 205 L167 206 L163 200Z",
          linear(162, 176, 183, 202, teal("#426d6e"), teal("#779a84"), "#303e4b"), "#343044", 1.05);
        line("M167 178 L166 198 L170 202 M176 180 L180 195 L177 200", "#c2d6ae83", 0.97);
        paint("M164 173 L171 173 L173 192 Q170 196 165 194Z",
          linear(164, 177, 173, 180, "#473846", lit("#bd9168"), "#4a454d"), "#342d3b", 0.8);

        const plunger = new Path2D();
        plunger.moveTo(167.6, 192 - stroke);
        plunger.lineTo(169.8, 181 - stroke);
        plunger.lineTo(176, 170 + stroke * 0.35);
        line(plunger, "#3d303b", 3.9);
        line(plunger, lit("#e1b27d", 0.28), 2.55);
        boss(167.6, 192 - stroke, 2, true);
        boss(176, 170 + stroke * 0.35, 2.1, true);

        line("M156 148 L156 154 Q155 159 161 160 L174 162", "#453342", 7.6);
        line("M156 148 L156 154 Q155 159 161 160 L174 162",
          linear(154, 150, 163, 163, lit("#d5a479", 0.29), lit("#b77759", 0.28), "#714655"), 5.3);
        line("M155 149 L155 154 Q155 158 161 159 L172 160.7", "#fdd7a48b", 0.91);
        paint("M151 147 Q156 144 161 147 L161 150 Q156 152 152 150Z",
          linear(153, 145, 159, 151, lit("#cda580"), lit("#97634e"), "#704755"), "#543748", 0.85);

        opacity(wear * 0.64, () => {
          line("M155 156 Q156 159 160 161 M170 192 L169 195", "#72a690", 0.98);
        });
        paint(shell, linear(172, 142, 214, 185,
          teal("#c2d4a9"), teal("#68a79a"), teal("#377c7b"), teal("#30626d"), "#263e51"), "#293745", 1.72);
        paint("M171 168 C177 180 185 176 193 179 Q200 184 209 179 Q216 176 220 166 C218 176 211 184 201 185 Q196 184 192 181 Q178 185 171 172Z",
          linear(183, 169, 211, 186, "#a3c4ab66", teal("#3f7479"), "#273e50"), "#2f515d", 0.8);
        line("M173 161 C176 149 186 140 199 139 Q207 139 212 144", "#ccdec4b9", 1.28);

        const ribs = [
          "M174 165 Q175 154 183 152",
          "M176 153 Q182 144 191 146",
          "M186 143 Q196 139 202 146",
          "M200 141 Q209 142 211 151",
          "M212 147 Q218 152 216 161",
          "M217 160 Q219 170 211 174",
          "M212 173 Q209 181 200 181",
          "M193 177 Q184 180 181 174",
          "M182 174 Q175 173 175 166"
        ];
        for (const d of ribs) {
          scope(() => {
            c.translate(0.32, 0.69);
            line(d, "#20495b9b", 1.54);
          });
          line(d, "#b7d8baab", 0.87);
        }
        opacity(wear * 0.79, () => {
          line("M173 163 L174 159 M177 151 L179 149 M210 179 L213 177 M218 163 L218 166",
            "#f0dbb26e", 1.38);
          oval(182, 175.8, 2.05, 0.54, "#32575ca8", null, 1, 0.2);
          oval(207.4, 142.6, 1.14, 0.52, "#466967c2", null, 1, 0.38);
        });

        paint("M180 159 C181 151 190 145 197 147 C207 147 214 156 211 166 C208 176 199 179 190 176 C182 174 177 167 180 159Z",
          linear(181, 147, 208, 176, teal("#c6d6b3"), teal("#60958b"), "#315666", "#233e51"),
          "#2c4653", 0.95);
        paint(glass, radial(193, 158, 19, mix("#649b92", "#85cfaf", work),
          mix("#356d76", "#4da4a1", work), "#223749"), "#223947", 1.15);
        within(glass, () => {
          at(195.5, 161.3, -angle * 3, () => {
            for (let i = 0; i < 3; i++) {
              at(0, 0, i * TAU / 3, () => {
                paint("M0.5 0.3 C2.7 -0.4 4.8 -3.2 3.2 -5.7 C1.7 -8.2 -2.4 -7.9 -5 -5.4 C-3.2 -9.1 1 -11.2 5.3 -8.3 C9.6 -5.4 7.4 0.8 3.6 2.1 Q1.4 2.9 0.5 0.3Z",
                  linear(-4, -8, 6, 2, mix("#9bbc9c", "#d9f3c4", flow), "#6cbcb0", "#2d6e7a"), "#366b75", 0.4);
                line("M-3.2 -6.9 Q0.1 -9.1 3.6 -7.3", "#e1f4c5ab", 0.61);
              });
            }
            oval(0, 0, 1.8, 1.55, "#b5d4ae", "#326273", 0.56);
          });
          opacity(flow * (0.48 + dark * 0.21), () => {
            paint(glass, radial(193, 162, 15, "#d2ffb35e", "#7be6bc34", "#a0eac400"));
            for (let i = 0; i < 6; i++) {
              const p = fraction(angle * 2 / TAU + i / 6);
              const x = 193 + Math.sin(i * 2.4 + p * TAU) * (5 + p * 4);
              const y = 168 - p * 14;
              oval(x, y, 0.62 + noise(410 + i) * 0.56, 0.88,
                null, "#d6ffc78f", 0.57, -0.32);
            }
          });
          paint(glass, linear(183, 150, 204, 175, "#f1ffe18a", "#d8fff135", "#a7f5ec00", "#c1fbf234"));
          line("M184 159 C187 152 193 151 198 152 M198 171 C202 170 206 167 206 164", "#e7fbe3ba", 0.93);
          line("M187 159 Q188 157 190 156", "#ffffe2b9", 0.73);
        });

        line("M208 179 C209 185 198 186 199 192 Q199 194 203.7 194.1", "#352b3a", 8);
        line("M208 179 C209 185 198 186 199 192 Q199 194 203.7 194.1",
          linear(195, 185, 210, 193, lit("#814c4f"), lit("#e1b284", 0.25), lit("#9b695b"), "#4e404c"), 5.7);
        line("M207 180 C207 184 197 187 198 191 Q198.5 193 201 193", "#fddfa391", 0.82);
        oval(203.7, 194.1, 2.8, 2.2, lit("#ba885f", 0.22), "#493643", 0.7, 0.13);
        oval(204.1, 195, 1.72, 0.89, "#303842", null, 1, 0.14);

        paint("M186 214 Q198 211 215 212 L219 215 L217 218 Q201 222 186 219Z",
          linear(188, 212, 215, 220, stone("#dbbe98"), stone("#a18473"), "#60515c"), "#51414d", 0.88);
        oval(203.4, 216.5, 10.5, 1.95, "#3b324184", null, 1, -0.04);
        oval(203.6, 205.9, 10.1, 3.22,
          linear(194, 203, 213, 208, lit("#d9debd"), teal("#6b9f91"), teal("#345d69")), "#29414c", 0.94);
        oval(203.6, 206.3, 8.15, 2.11, linear(199, 204, 207, 209, "#243e49",
          mix("#4b7c79", "#8fcba7", flow), "#3d646c"));

        opacity(flow, () => {
          const tide = fraction(angle * 8 / TAU);
          const stream = new Path2D();
          stream.moveTo(204.1, 195.5);
          stream.bezierCurveTo(203.8 - 0.55 * Math.sin(pump), 198.6, 204.6, 202.3, 203.8, 206);
          line(stream, "#7cdac3ad", 0.65 + flow * 0.9);
          line(stream, "#d5f3bf9e", 0.43);
          const y = 196.6 + tide * tide * 9.2;
          oval(204 + Math.sin(tide * TAU) * 0.3, y, 0.89, 0.91 + tide * 0.86, "#d1f2adca");
          oval(203.9, 206.3, 1.3 + tide * 4.2, 0.31 + tide * 0.54,
            null, "#ccffd0a2", 0.56);
        });

        paint("M194 206.1 C196 208.7 210 208.7 213.5 206.1 Q212 214 209 216.9 Q203 219 197.7 216.1 Q195 212.8 194 206.1Z",
          linear(195, 207, 213, 218, teal("#a3c2a4"), teal("#5e9f92"), teal("#2e6b78"), "#294957"),
          "#2c414b", 0.85);
        line("M194.8 207.3 Q201 210 212.6 207.3 M197.7 211.4 Q202 213 208.5 212",
          "#d3dfb391", 0.81);
        line("M198.5 215.2 Q200.4 216 204.2 216.2", "#c4e5be79", 0.63);
      }

      function drawSail(index) {
        // The spar is rigid. Only the free edge of the cloth bellies between the battens.
        const fold = (0.48 + wind * 1.12 + speed * 0.18) * (1 - wet * 0.36) *
          Math.sin(time * 4.35 - index * 0.86 + Math.sin(time * 1.7) * 0.7);
        const billow = fold + wind * 0.93;
        const cloth = new Path2D();
        cloth.moveTo(28, 1.4);
        cloth.bezierCurveTo(37, -3, 46, -16 - billow * 0.4, 56, -20.5 - billow * 0.62);
        cloth.bezierCurveTo(69, -26.6 - billow, 80, -26.7 - billow, 88, -22.2 - billow * 0.68);
        cloth.bezierCurveTo(90.7, -18.8, 92.3, -9.6, 91.5, -3.2);
        cloth.bezierCurveTo(74, -0.9, 54, 3.9, 28, 1.4);
        cloth.closePath();

        line("M11 -0.6 Q19 -6 27 -10 L42 -14.4 M20 -0.6 L27 -10 L32 0 M29 -0.2 L36 -12.6",
          "#3d3441", 2.55);
        line("M12 -1.3 Q23 -8.6 41 -14.7 M22 -1.6 L27 -9.5", lit("#a98b77"), 0.82);

        const linen = color => lit(mix(mix(color, "#b29986", wear * 0.45), "#879b9e", wet * 0.44), 0.43);
        paint(cloth, linear(64, -28, 66, 4, linen("#a99d92"), linen("#e8d7ac"),
          linen("#fff0c6"), linen("#f6e5bc"), linen("#bb9f84")), "#3d414c", 1.42);
        within(cloth, () => {
          paint("M88 -32 C84 -23 82 -13 85 4 L96 4 L96 -34Z",
            linear(82, -26, 93, -2, teal("#416d77"), teal("#68b4a8"), teal("#357987")));
          paint("M83 -31 C79 -21 78 -11 80 2 L83 2 C80 -14 83 -22 86 -32Z",
            linear(78, -22, 86, 1, lit("#ab5b50"), lit("#cc8a66"), lit("#945450")));
          line("M81 -26 C78 -16 77 -6 79 1", "#fff1c181", 0.76);
          line(weave, "#5c505938", wet ? 0.39 + wet * 0.09 : 0.39);
          line(crossWeave, "#fff6dc75", 0.52);

          for (let i = 0; i < 5; i++) {
            const x = 40.7 + i * 10.1;
            const top = -15 - Math.sin((i + 0.28) * 0.64) * 12 - billow * 0.75;
            const bend = new Path2D();
            bend.moveTo(x - 1.7, 2.8 - i * 0.66);
            bend.quadraticCurveTo(x - 4.6, -8.7 - i * 1.25, x + 0.9, top);
            line(bend, "#6348538c", i === 4 ? 1.15 : 0.91);
            scope(() => {
              c.translate(0.81, 0);
              line(bend, "#fff4cc9c", 0.61);
            });
          }
          opacity(wet * 0.73, () => {
            paint(cloth, linear(54, -24, 56, 3, "#a6c3d252", "#baf5f100", "#42627558"));
            line("M47 -9 Q58 -16 69 -17 M86 -22 Q86 -13 87 -9", "#e7f8f593", 0.76);
          });
          opacity(ease((wear - 0.18) / 0.62), () => {
            const offset = index % 2 ? 6 : 0;
            at(0, -offset * 0.35, 0, () => {
              paint("M50 -9.5 L60 -12 L61.8 -4.8 L51.2 -2.8Z", linen("#c6af92"), "#77616b76", 0.66);
              line("M51 -9.4 L51.5 -7.9 M53 -10 L53.5 -8.5 M55 -10.5 L55.5 -9 M57 -11 L57.5 -9.5 M59 -11.5 L59.5 -10 M53 -3.4 L52.5 -5 M55 -4 L54.6 -5.4 M57 -4.2 L56.5 -5.8 M59 -4.7 L58.6 -6.2",
                "#f9e7c39f", 0.68);
            });
            line("M88 -8 C87 -10 88 -13 86 -15", "#274b5968", 0.68);
          });
        });

        const hem = new Path2D();
        hem.moveTo(33, -0.8);
        hem.bezierCurveTo(43, -7.5, 50, -18.5 - billow * 0.6, 64, -22.2 - billow * 0.8);
        hem.quadraticCurveTo(77, -27.2 - billow, 87, -21.8 - billow * 0.67);
        line(hem, linen("#f6dfb6"), 0.96);

        paint("M5 -2.9 Q42 -2 59 -2.7 L91.8 -5 Q95 -5.5 95.2 -3.3 Q95.5 -1.4 92.8 -0.6 Q49 3.2 5 3.7Z",
          linear(62, -5, 63, 4, lit("#9b7a66"), lit("#795748"), "#49343f"), "#362c3a", 1.22);
        line("M15 -1.3 Q45 0.1 65 -1.8 L92.5 -3.55", "#f4cb957e", 0.9);
        line("M37 1.1 Q55 0.7 73 -0.7 M78 -1.1 L88 -2.1", "#352b3d81", 0.64);
        paint("M87.1 -5.3 L90.7 -5.7 L91.2 -0.55 L87.4 0Z",
          linear(87, -5, 91, 1, teal("#9fb7a0"), teal("#326070"), "#334657"), "#313b4d", 0.66);
        boss(88.9, -2.8, 0.85, false);
      }

      function drawRotor() {
        const hubX = 112;
        const hubY = 106;

        paint("M103 95 Q112 89 122 95 L125 109 Q120 118 111 120 Q100 117 97 108Z",
          linear(101, 93, 123, 118, lit("#b28b73"), lit("#6d5151"), "#332a39"), "#402d3d", 1.6);
        oval(hubX, hubY, 13.9, 13.1,
          radial(108, 101, 20, teal("#9cae9c"), teal("#567d7b"), "#303849"), "#302d3e", 1.48);
        oval(hubX, hubY, 9.7, 9.7, "#283745", "#a6bead6e", 0.88);
        boss(102.4, 99.7, 1.43, false);
        boss(120.9, 98.3, 1.37, false);
        boss(119.9, 114.8, 1.43, false);
        boss(102.4, 112, 1.34, false);

        at(hubX, hubY, angle, () => {
          for (let i = 0; i < 4; i++) at(0, 0, i * Math.PI / 2, () => drawSail(i));
          paint("M-8.3 -4 L-4 -8.4 L4.1 -8.4 L8.4 -4 L8.4 4 L4 8.4 L-4 8.4 L-8.3 4Z",
            linear(-7, -7, 8, 9, teal("#a4baa2"), teal("#507578"), "#353c4d"), "#292c3c", 1.36);
          line("M-7 -4 L-3.5 -7 L3.4 -7 M4 7 L7 3.9", "#c9d7ad9c", 0.89);
          oval(0, 0, 5.35, 5.35, null, "#bbccb687", 0.85);
          for (let i = 0; i < 4; i++) {
            const u = i * Math.PI / 2;
            oval(Math.cos(u) * 6.9, Math.sin(u) * 6.9, 0.86, 0.8, "#d2d3aa", "#3b4e55", 0.44);
          }
        });
        oval(hubX, hubY, 3.95, 3.95, radial(110.7, 104.7, 6.2,
          lit("#f8dfaa", 0.27), lit("#af7f62", 0.32), "#493546"), "#3c343f", 0.82);
        line("M109.8 105.3 Q110.4 103.8 112.5 103.7", "#fff0bdbe", 0.84);
      }

      scope(() => {
        c.lineJoin = "round";
        c.lineCap = "round";
        drawBay();
        drawStone();
        drawDoor();
        drawWindows();
        drawRoof();
        drawGlazeMill();
        drawRotor();
      });
    };
  })()
});
