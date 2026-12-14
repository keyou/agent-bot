Kaka.define({
  type: "object",
  name: "萤火灯",
  use: "harvest",
  draw: (() => {
    const paths = new Map();
    const tau = Math.PI * 2;
    const period = 3.2;
    const globe = "M100 98 C115 92 145 92 158 98 C162 108 172 112 180 124 C194 143 192 168 177 183 C162 199 101 199 79 186 C64 177 59 161 64 143 C68 121 88 115 100 98 Z";
    const bail = "M77 88 C64 76 65 51 77 35 C88 20 104 17 123 18 C144 17 163 23 174 37 C187 53 186 75 175 89 L166 84 C175 71 175 56 165 45 C156 33 142 29 123 29 C108 29 96 31 88 41 C79 52 78 71 86 82 Z";
    const grip = "M97 24 C98 19 102 17 109 16 C120 14 139 15 149 18 Q155 19 153 25 L150 32 Q149 35 143 33 C130 30 116 31 104 34 Q98 36 97 30 Z";
    const deck = "M60 194 C62 185 77 179 97 177 C121 173 159 174 180 180 C191 183 196 187 197 194 L196 204 C191 213 158 218 128 218 C98 218 65 213 60 204 Q57 199 60 194 Z";
    const brim = "M59 94 C66 88 74 81 85 77 C95 73 107 69 113 64 C119 59 138 59 146 64 C155 69 162 73 173 80 C181 85 188 88 196 89 Q202 91 200 96 C197 104 173 109 151 111 C119 115 74 111 61 103 Q55 100 59 94 Z";
    const railLeft = "M73 98 Q80 94 83 101 Q84 106 79 112 C69 124 61 141 62 157 C63 170 71 177 84 177 Q94 175 96 181 Q97 187 89 190 C73 196 55 183 52 165 C47 142 60 113 73 98 Z";
    const railRight = "M174 98 Q181 99 186 106 C201 123 208 149 201 168 C198 178 188 187 176 190 Q168 191 165 186 Q163 182 170 178 C182 174 188 167 190 157 C193 139 182 121 171 111 Q163 104 174 98 Z";
    const valve = "M0 5 C-9 6 -17 -3 -19 -13 C-21 -23 -14 -31 -6 -33 C0 -34 5 -28 8 -20 C12 -9 7 2 0 5 Z";

    function path(d) {
      if (typeof d !== "string") return d;
      let shape = paths.get(d);
      if (!shape) {
        shape = new Path2D(d);
        paths.set(d, shape);
      }
      return shape;
    }

    const clamp = (x, min = 0, max = 1) => Math.max(min, Math.min(max, x));
    const number = (x, fallback = 0) => Number.isFinite(x) ? x : fallback;
    const mix = (x, y, u) => x + (y - x) * u;
    const mod = (x, n) => (x % n + n) % n;
    const ease = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };

    function color(from, to, u) {
      const a = parseInt(from.slice(1), 16);
      const b = parseInt(to.slice(1), 16);
      const channel = shift => Math.round(mix((a >>> shift) & 255, (b >>> shift) & 255, u));
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    function noise(i) {
      let n = Math.imul(i ^ 0x7a391b85, 0x45d9f3b);
      n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    }

    return function draw(c, env, r, a) {
      env = env || {};
      r = r || {};
      const seconds = number(r.time);
      const t = mod(seconds, 120);
      const turn = tau * t / 6;
      const using = r.action === "use";
      const raining = !!env.rain || env.sky === "rain";
      const snowing = !!env.snow || env.sky === "snow";
      const sun = !env.night && (env.sun || env.sky === "sun" || !env.sky) && !raining && !snowing;
      const distance = number(env.kakaDistance, Math.hypot(number(env.kakaDx, 180), number(env.kakaDy)));
      const guest = env.kakaPresent ? 1 - ease(38, 112, Math.max(0, distance)) : (env.hover ? 0.85 : 0);
      const guestSide = clamp(number(env.kakaDx) * (r.facing === -1 ? -1 : 1) / 64, -1, 1) * guest;
      const stageWear = r.stage === "worn" ? 0.84 : r.stage === "used" ? 0.39 : 0.035;
      const age = clamp(stageWear + 0.16 * clamp(number(r.wear)));
      const storage = a && a.state;
      let motion = storage && storage.fireflyLantern;
      const elapsed = motion ? seconds - motion.time : Infinity;
      if (!motion || !Number.isFinite(elapsed) || elapsed < 0 || elapsed > 0.65) {
        motion = {
          time: seconds,
          clock: using ? mod(t + 0.98, period) : 0,
          drive: using ? 1 : 0,
          rain: +raining,
          snow: +snowing,
          sun: +sun,
          night: env.night ? 1 : 0,
          near: guest,
          guestSide,
          wind: clamp(number(env.wind)),
          wear: age
        };
        if (storage) storage.fireflyLantern = motion;
      } else {
        const dt = elapsed > 0
          ? clamp(number(a.dt) > 0 ? a.dt : elapsed, 0, 0.1)
          : 0;
        const follow = (value, target, speed) => mix(value, target, 1 - Math.exp(-speed * dt));
        motion.time = seconds;
        motion.drive = follow(motion.drive, using ? 1 : 0, using ? 8 : 6);
        if (using) motion.clock = mod(motion.clock + dt, period);
        else if (motion.drive < 0.006) motion.clock = 0;
        motion.rain = follow(motion.rain, +raining, 1.8);
        motion.snow = follow(motion.snow, +snowing, 1.25);
        motion.sun = follow(motion.sun, +sun, 2);
        motion.night = follow(motion.night, env.night ? 1 : 0, 2);
        motion.near = follow(motion.near, guest, 2.8);
        motion.guestSide = follow(motion.guestSide, guestSide, 2.4);
        motion.wind = follow(motion.wind, clamp(number(env.wind)), 2);
        motion.wear = follow(motion.wear, age, 3);
      }

      const clock = motion.clock;
      const drive = motion.drive;
      const wet = motion.rain;
      const snow = motion.snow;
      const night = motion.night;
      const sunlight = motion.sun;
      const wear = motion.wear;
      const palm = motion.near * (1 - 0.92 * drive);
      const beat = (from, up, down, to) => ease(from, up, clock) - ease(down, to, clock);
      const keyTurn = drive * beat(0.025, 0.24, 2.35, 2.85);
      const openLeft = drive * beat(0.13, 0.57, 2.18, 2.72);
      const openRight = drive * beat(0.205, 0.66, 2.10, 2.66);
      const lift = drive * beat(0.38, 0.98, 1.97, 2.47);
      const charge = drive * beat(0.92, 1.24, 1.96, 2.48);
      const light = clamp(0.32 + 0.24 * night + 0.39 * drive + 0.08 * charge + 0.025 * Math.sin(2 * turn));
      const pitch = drive * (beat(0.09, 0.32, 0.36, 0.57) - 0.34 * beat(0.40, 0.59, 0.64, 0.92));

      const brass = {
        ink: color("#4e312b", "#373b3c", wear),
        shade: color("#805039", "#55584c", wear),
        copper: color("#bb7646", "#8a7051", wear),
        ochre: color("#dea35e", "#b09265", wear),
        gold: color("#f1c780", "#cbb17d", wear),
        ivory: color("#ffe4a9", "#decfa5", wear)
      };

      function layer(fn) {
        c.save();
        try {
          fn();
        } finally {
          c.restore();
        }
      }

      function alpha(amount, fn) {
        if (amount < 0.001) return;
        layer(() => {
          c.globalAlpha *= clamp(amount);
          fn();
        });
      }

      function at(x, y, angle, fn) {
        layer(() => {
          c.translate(x, y);
          c.rotate(angle);
          fn();
        });
      }

      function clip(d, fn) {
        layer(() => {
          c.clip(path(d));
          fn();
        });
      }

      function p(d, fill, stroke, width = 1) {
        const shape = path(d);
        if (fill != null) {
          c.fillStyle = fill;
          c.fill(shape);
        }
        if (stroke != null) {
          c.strokeStyle = stroke;
          c.lineWidth = width;
          c.stroke(shape);
        }
      }

      function line(d, stroke, width = 1) {
        p(d, null, stroke, width);
      }

      function oval(x, y, rx, ry, fill, stroke, width = 1, angle = 0) {
        const shape = new Path2D();
        shape.ellipse(x, y, rx, ry, angle, 0, tau);
        p(shape, fill, stroke, width);
      }

      function linear(x1, y1, x2, y2, ...stops) {
        const gradient = c.createLinearGradient(x1, y1, x2, y2);
        for (const [offset, value] of stops) gradient.addColorStop(offset, value);
        return gradient;
      }

      function radial(x, y, radius, ...stops) {
        const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
        for (const [offset, value] of stops) gradient.addColorStop(offset, value);
        return gradient;
      }

      function cast(x1, y1, x2, y2) {
        return linear(x1, y1, x2, y2,
          [0, brass.ivory], [0.17, brass.gold], [0.39, brass.ochre],
          [0.66, brass.copper], [0.89, brass.ink], [1, brass.shade]);
      }

      function lightPool(x, y, radius, amount, colors) {
        alpha(amount, () => {
          c.fillStyle = radial(x, y, radius, ...colors);
          c.fillRect(x - radius, y - radius, radius * 2, radius * 2);
        });
      }

      const honey = [
        [0, "#fffac2"], [0.22, "#ffe397ec"], [0.48, "#f7ae54a1"],
        [0.73, "#df763848"], [1, "#e7753900"]
      ];
      const warmReflection = [
        [0, "#ffd67aee"], [0.43, "#efaa508f"], [1, "#f6a24700"]
      ];

      function grain(mask, x, y, w, h, count, salt, amount) {
        alpha(amount, () => clip(mask, () => {
          const dark = new Path2D();
          const rubbed = new Path2D();
          for (let i = 0; i < count; i++) {
            const n = salt + i * 7;
            const px = x + w * noise(n);
            const py = y + h * noise(n + 1);
            const length = 0.55 + 2.4 * noise(n + 2) ** 2;
            const slope = (noise(n + 3) - 0.44) * length * 0.67;
            dark.moveTo(px, py);
            dark.lineTo(px + length, py + slope);
            rubbed.moveTo(px + 0.28, py + 0.72);
            rubbed.lineTo(px + length * 0.79, py + slope + 0.7);
          }
          line(dark, "#35272f91", 0.54);
          line(rubbed, "#ffe6af88", 0.52);
        }));
      }

      function rivet(x, y, radius, dark = false) {
        oval(x + 0.55, y + 0.85, radius + 0.9, radius + 0.55, "#382b2ee0");
        oval(x, y, radius, radius * 0.86,
          dark ? cast(x - radius, y - radius, x + radius, y + radius * 0.55)
            : cast(x - radius * 0.5, y - radius, x + radius * 0.8, y + radius),
          brass.ink, 0.62, -0.2);
        oval(x - radius * 0.27, y - radius * 0.27, radius * 0.30, 0.56, "#fff2bbbd", null, 1, -0.35);
      }

      function drawHandle() {
        layer(() => {
          c.translate(124, 85);
          c.transform(1, 0,
            (0.009 + 0.035 * motion.wind) * Math.sin(turn)
              + 0.026 * pitch - 0.018 * motion.guestSide,
            1 - 0.018 * snow - 0.108 * pitch + 0.012 * Math.cos(2 * turn), 0, 0);
          c.translate(-124, -85);

          p(bail, cast(77, 29, 180, 67), "#422f2d", 1.95);
          p("M70 64 C71 47 78 34 93 26 L95 29 C82 39 76 52 75 67 Q73 72 70 64 Z", "#ffe8b5ba");
          p("M160 31 C174 39 182 55 180 70 L174 78 C177 62 170 46 160 39 Z", "#682f2f60");
          line("M157 28 C171 34 179 48 181 58", "#e8b48bae", 1.28);
          line("M78 77 Q74 71 74 64 M176 73 Q174 78 171 81", "#bfecce65", 1.4);
          p(grip, linear(114, 15, 114, 35,
            [0, "#567a6d"], [0.24, "#3a5d56"], [0.65, "#263d3c"], [1, "#152a32"]),
            "#253236", 1.45);

          clip(grip, () => {
            const dark = new Path2D();
            const bright = new Path2D();
            for (let i = 0; i < 9; i++) {
              const x = 96 + i * 7;
              const y = 13 + 0.007 * (x - 123) ** 2;
              dark.moveTo(x, y);
              dark.bezierCurveTo(x + 7, y + 4, x + 7, y + 13, x + 3, y + 22);
              bright.moveTo(x + 1.45, y + 0.8);
              bright.bezierCurveTo(x + 7.6, y + 5.4, x + 8.4, y + 11.5, x + 4.8, y + 19);
            }
            line(dark, "#162d30c8", 1.35);
            line(bright, "#a2bd9f72", 0.73);
            line("M97 28 C109 21 140 20 155 27", "#64948665", 1.2);
          });
          line("M99 24 Q99 29 102 32 M150 21 Q151 26 147 32", brass.ochre, 1.5);
          grain(grip, 98, 15, 53, 20, 24, 532, 0.28 + wear * 0.33);

          alpha(wet * 0.76, () => {
            line("M75 43 Q81 32 90 29 M155 24 Q169 29 176 43", "#e1fff6", 1.15);
            oval(151, 26.4, 1.15, 0.69, "#e6fff4cc");
          });
          alpha(snow, () => {
            p("M85 29 Q88 24 97 22 Q100 17 107 18 C112 15 121 14 128 16 C134 14 143 16 147 18 Q153 18 156 23 Q158 25 155 27 Q150 25 145 24 Q137 25 132 22 Q126 23 120 21 Q109 22 103 24 Q96 23 90 28 Q87 31 85 29 Z",
              linear(113, 14, 113, 29, [0, "#fffdf2"], [0.49, "#e6f1eb"], [1, "#8fb4b7"]),
              "#809ca366", 0.65);
            line("M101 20 Q112 17 119 18 M133 17 Q142 18 147 20", "#fffff2ce", 0.9);
          });
        });
      }

      function drawBase() {
        const footLight = cast(71, 210, 95, 225);
        p("M66 204 Q77 201 98 210 Q101 216 95 222 Q91 223 76 223 Q70 223 70 220 L69 217 Q65 214 66 204 Z",
          footLight, "#3a2d30", 1.65);
        p("M155 211 Q169 203 188 205 Q191 210 186 216 L183 221 Q182 223 177 223 L164 223 Q159 223 158 220 Z",
          cast(176, 208, 164, 226), "#3a2d30", 1.65);
        p("M72 217 Q82 220 94 218 L93 221 L76 222 Z M161 219 Q171 221 181 218 L180 222 L164 222 Z",
          "#4b3535ae");
        line("M74 220 Q80 221 87 220 M166 221 L173 221", "#d0a371b0", 0.9);

        p(deck, linear(105, 178, 107, 219,
          [0, brass.gold], [0.22, brass.copper], [0.41, brass.shade],
          [0.56, brass.ochre], [0.69, brass.copper], [0.90, brass.ink], [1, "#392d32"]),
          "#412f31", 1.95);
        p("M60 195 C71 201 94 203 115 204 C146 206 180 201 197 193 L196 201 C178 209 148 213 120 212 C95 211 71 209 60 202 Z",
          linear(57, 205, 199, 205,
            [0, "#354b45"], [0.22, "#4b6860"], [0.51, "#314c47"], [0.79, "#233b3c"], [1, "#326060"]));
        line("M62 195 C75 201 95 203 113 204 M153 204 Q182 201 194 195", brass.gold, 1.15);
        line("M69 207 Q88 212 107 213 M158 211 Q179 209 192 203", "#bc8d68a8", 1.1);
        p("M78 191 C95 187 114 183 146 184 C167 185 184 188 190 193 C174 199 142 202 116 201 C99 200 86 197 78 194 Z", "#5136319e");
        alpha(0.15 + 0.62 * wear, () => {
          p("M61 192 Q64 188 70 187 Q70 190 77 193 Q71 194 70 197 Q63 198 61 196 Z", "#4f817195");
          p("M161 214 Q167 211 174 211 L181 207 L190 205 Q184 212 176 213 Q168 216 161 214 Z", "#538075");
        });
        grain(deck, 59, 180, 137, 38, 65, 200, 0.23 + 0.67 * wear);

        rivet(69, 202, 2.2, true);
        rivet(184, 202, 2.2, true);
        alpha(snow * 0.86, () => {
          p("M62 190 Q65 186 71 186 Q74 184 81 185 L85 188 Q84 190 77 189 Q74 192 69 191 L66 194 Q62 195 62 190 Z",
            linear(67, 185, 68, 195, [0, "#f2f8ed"], [1, "#9ebdbe"]));
          p("M174 184 Q182 183 189 188 Q195 188 196 193 Q193 195 190 192 Q186 193 184 190 L177 190 Q174 189 174 184 Z",
            linear(181, 183, 181, 195, [0, "#f7f8e9"], [1, "#92b7b9"]));
        });
      }

      function drawFirefly(index) {
        const q = turn + index * Math.PI;
        const cold = 1 - 0.24 * snow;
        const flightX = 127 + 25 * cold * Math.cos(q) + 4 * Math.cos(2 * q + 0.4);
        const flightY = 145 + 18 * cold * Math.sin(q) + 3.7 * Math.sin(2 * q - 0.3);
        const orient = Math.atan2(18 * Math.cos(q) + 7.4 * Math.cos(2 * q - 0.3),
          -25 * Math.sin(q) - 8 * Math.sin(2 * q + 0.4));
        const gather = drive * beat(0.09, 0.75, 1.18, 1.87);
        const x = mix(mix(flightX, index ? 142 : 114, gather), index ? 162 : 146, palm);
        const y = mix(mix(flightY, index ? 151 : 133, gather), index ? 147 : 129, palm);
        const targetAngle = index ? -2.05 : 0.69;
        const tilt = orient + Math.atan2(Math.sin(targetAngle - orient), Math.cos(targetAngle - orient)) * palm;
        const pulse = 0.5 + 0.5 * Math.cos(2 * turn + index * Math.PI);
        const gleam = clamp(0.45 + 0.27 * pulse + 0.23 * drive + 0.19 * palm * pulse);
        const wing = mix(0.65 + 0.40 * Math.sin(tau * t * 11 + index * 1.9), 0.34, palm);
        at(x, y, tilt, () => {
          const size = (index ? 0.84 : 1) * (0.94 + 0.08 * Math.sin(q));
          c.scale(size, size);
          lightPool(-3, 0, 13 + 6 * gleam, 0.49 + 0.48 * gleam, honey);
          p("M0 0 Q-4 -2.8 -6.4 -1.2 Q-8 1.3 -5.3 2.4 Q-2.3 3.2 0.9 1.7 Z",
            linear(-6, -1, -1, 2, [0, "#fffbd2"], [0.52, "#fed47d"], [1, "#ba6b38"]),
            "#834932", 0.62);
          alpha(gleam, () => {
            p("M-7 0 Q-6 -1.6 -3.7 -0.9 L-3.6 1.6 Q-5.7 2.3 -7 0 Z", "#fffac2");
          });

          layer(() => {
            c.scale(1, wing);
            p("M0.4 -0.5 C-2 -2 -6 -4 -6.2 -6.7 C-5.9 -8.5 -3.2 -7.8 -1.9 -6.4 C-0.8 -5.2 0.5 -2.9 0.4 -0.5 Z",
              linear(-4, -7, -0.4, 0,
                [0, "#d2f5e5df"], [0.6, "#8fcfbcaa"], [1, "#e6a76591"]),
              "#426762c6", 0.6);
            p("M0.5 0.4 C-1.2 0.9 -5.9 2 -6.7 5.2 C-6.4 7.1 -4 6.5 -2.7 5.7 Q-0.1 4 0.5 0.4 Z",
              linear(-4, 6, -1, 1, [0, "#d5f2dbbb"], [1, "#6ea89d78"]), "#426762b0", 0.55);
            line("M-4.4 -6 Q-2.9 -4.2 -1.7 -2.3 M-4.8 4.9 L-2.2 2.4", "#f1fddd9e", 0.45);
          });

          p("M-2.7 -0.8 Q-0.8 -2.9 1.2 -1.5 Q2.7 -1.2 3.3 0 Q3.6 1.6 1.6 1.8 Q-0.9 2.3 -2.7 0.6 Z",
            "#594631", "#312c2d", 0.55);
          line("M-1.9 -0.8 L0.5 -1.3", "#cd9a5d", 0.57);
          line("M2.1 -0.9 Q3.8 -2.5 4.9 -2 M2.9 0.6 Q4.4 0.7 5 1.8 M-0.8 1.4 L-1.6 3.3",
            "#3b3931d6", 0.58);
        });
      }

      function drawGlobe() {
        p(globe, linear(61, 119, 188, 162,
          [0, color("#6cbdad", "#376474", night)],
          [0.18, color("#408f85", "#204c59", night)],
          [0.46, color("#539689", "#306663", night)],
          [0.73, color("#346f69", "#183c48", night)],
          [1, color("#20575b", "#192f40", night)]), "#203f44", 2);

        clip(globe, () => {
          p("M103 97 C87 117 76 130 77 152 C77 169 83 184 100 191 L78 190 C56 176 54 153 66 131 Q75 115 103 97 Z",
            linear(61, 130, 98, 148, [0, "#93dfca84"], [0.56, "#409991b5"], [1, "#1c535873"]));
          p("M150 93 C154 110 177 121 177 147 C176 162 168 176 158 187 L181 188 C205 167 203 129 177 109 Z",
            linear(174, 115, 164, 188, [0, "#8fdfcb72"], [0.38, "#23556057"], [1, "#12383dd9"]));
          p("M89 178 C112 167 144 169 175 176 L177 194 L80 197 Z",
            linear(120, 169, 120, 193, [0, "#294f4f17"], [1, "#172e36e8"]));

          lightPool(127, 149, 61, light,
            [[0, "#ffe3a4"], [0.29, "#ffc46ad4"], [0.6, "#cbb06372"], [1, "#a3b56c00"]]);
          lightPool(132, 183, 41, 0.24 + 0.67 * charge, warmReflection);
          p("M102 96 Q135 95 162 98 L173 112 C154 124 109 123 85 117 Z",
            linear(123, 100, 123, 123, [0, "#122b37f5"], [0.45, "#192f37b1"], [1, "#1c394300"]));

          // 两片蚌壳是取光器。玻璃内的铜丝把萤火凝成一滴，送到下方的托匙。
          p("M124 187 C124 179 126 173 131 167 Q136 161 133 157 L136 155 C140 160 137 165 134 170 Q129 179 131 187 Z",
            linear(124, 170, 138, 171, [0, "#423c35"], [0.5, "#e7b470"], [1, "#666852"]),
            "#524c3d98", 0.75);
          p("M134 172 C143 171 149 165 149 161 Q140 160 134 167 Z",
            linear(143, 161, 141, 171, [0, "#d9c88b9c"], [1, "#6b735fb9"]), "#555d4caa", 0.6);
          line("M127 184 Q128 173 134 166 M137 168 L146 163", "#ffe3a493", 0.86);
          p("M110 187 Q130 181 149 186 L145 190 L115 191 Z", "#735a42", "#433f3c", 0.7);
          line("M114 186 Q130 183 145 186", "#efc47f8c", 1.05);

          drawFirefly(1);
          drawFirefly(0);

          const drip = drive * beat(0.62, 0.73, 1.04, 1.17);
          if (drip > 0.002) {
            const u = ease(0.63, 1.14, clock);
            const dx = mix(118, 133, u) + 5.2 * Math.sin(Math.PI * u);
            const dy = 141 + 25 * u * u;
            lightPool(dx, dy, 13, drip * 0.72, honey);
            alpha(drip, () => at(dx, dy, -0.28 * (1 - u), () => {
              p("M0 -5.1 Q1.2 -2.6 2.6 -0.1 C3.9 2.5 1.7 4.1 -0.1 4 C-2.6 4 -3.6 2 -2.6 0 Q-1.7 -1.8 0 -5.1 Z",
                linear(-1, -3, 1, 3, [0, "#fffad7"], [1, "#ffc262"]), "#b77540a5", 0.7);
            }));
          }

          p("M101 110 C96 116 86 124 82 134 C77 146 78 157 82 164 C78 149 87 135 94 129 Q100 124 105 116 Q107 109 101 110 Z",
            linear(83, 111, 88, 165,
              [0, "#dcfff09e"], [0.26, "#b8efe7a0"], [0.68, "#a0f6dd46"], [1, "#9df5e300"]));
          p("M85 162 Q90 179 116 184 C99 184 91 181 84 174 Q81 169 85 162 Z",
            linear(84, 166, 114, 185, [0, "#a0ddd16b"], [1, "#b2f4d000"]));
          p("M167 119 C179 129 185 149 178 163 Q177 164 176 162 C180 149 174 132 167 124 Z",
            linear(167, 118, 179, 164, [0, "#def9e693"], [1, "#b6f1dd14"]));
          line("M158 177 Q170 171 174 166", "#ffd59378", 1.2);
          line("M94 179 Q100 183 109 184 M151 184 Q160 181 163 179", "#70d8c5b0", 0.92);
          alpha(0.27 + 0.65 * sunlight, () => {
            p("M88 130 Q92 122 98 118 Q101 116 99 120 C96 126 90 127 88 133 Q86 134 88 130 Z", "#e4fff3d4");
            line("M83 137 Q80 143 81 149 M172 125 L175 132", "#edfff0bb", 1.15);
          });

          // 两只萤火虫认得吹玻璃时留下的蕨叶纹，旅伴经过便在叶脉上轮流报信。
          const fern = "M155 152 Q156 141 152 134 M155 145 C152 145 148 143 146 139 Q151 138 155 145 M156 141 C160 138 162 135 161 132 Q156 134 156 141 M154 137 Q149 136 148 132 Q152 132 154 137";
          line(fern, "#194c4c76", 1.35);
          line(fern, "#a9dec08c", 0.65);
          alpha(palm * (0.27 + 0.66 * (0.5 + 0.5 * Math.sin(2 * turn))), () => {
            lightPool(154, 141, 13, 0.46, warmReflection);
            line(fern, "#fff1a8", 0.95);
          });

          for (let i = 0; i < 17; i++) {
            const n = 733 + i * 5;
            const bx = i < 11 ? 72 + 18 * noise(n) : 158 + 28 * noise(n);
            const by = 111 + 74 * noise(n + 1);
            const size = 0.38 + 1.2 * noise(n + 3) ** 2;
            oval(bx, by, size, size * 1.65, "#8ed2be25", "#235d6057", 0.5, -0.33);
            if (i % 3 === 0) oval(bx - size * 0.38, by - size * 0.6, 0.42, 0.55, "#def7df96");
          }

          alpha(0.12 + 0.64 * wear, () => {
            line("M82 155 Q82 163 86 168 M85 159 L86 162 M164 123 Q171 129 173 135 M169 129 L172 129 M97 176 L103 179",
              "#d2ebd492", 0.62);
            line("M163 122 Q170 128 173 134 M79 155 Q80 164 84 168", "#214c537b", 0.67);
          });

          alpha(wet, () => {
            p("M83 116 Q78 137 79 158 Q85 181 102 188 L90 192 Q67 181 67 150 Q71 129 83 116 Z",
              linear(67, 140, 97, 144, [0, "#16445000"], [0.43, "#153f50a8"], [1, "#2c596000"]));
            for (let i = 0; i < 6; i++) {
              const u = mod(t / (i % 2 ? 5 : 4) + i * 0.247, 1);
              const x = i < 3 ? 79 + i * 4.8 : 172 + (i - 3) * 4.1;
              const y = 117 + 65 * (0.28 * u + 0.72 * u * u);
              const dx = (i < 3 ? -7 : 6) * Math.sin(Math.PI * u);
              const visible = ease(0, 0.16, u) * (1 - ease(0.82, 1, u));
              alpha(visible, () => at(x + dx, y, i < 3 ? -0.12 : 0.11, () => {
                line("M0 -8 Q0.5 -5 0 -1", "#d0f7ef70", 0.56);
                p("M0 -4 C0.4 -1.7 2.25 -0.5 2.2 1.1 C2.2 3.6 -2.3 3.8 -2.1 1.1 Q-2 -0.1 0 -4 Z",
                  linear(-1, -2, 1.4, 3, [0, "#bce9e13d"], [0.54, "#387c7970"], [1, "#d2fff4d4"]),
                  "#153d427c", 0.68);
                line("M-1.28 0.2 L-1.28 1.1", "#f0fff1e8", 0.7);
              }));
            }
          });

          alpha(snow * (1 - 0.44 * drive), () => {
            p("M68 126 C63 147 62 164 78 182 Q86 192 111 194 C91 184 82 170 78 152 Q74 137 83 118 Z",
              linear(67, 155, 105, 155, [0, "#dbf4e7c4"], [0.4, "#bcdfd8a2"], [1, "#d1f2eb00"]));
            p("M182 130 Q198 150 183 178 L161 191 L151 190 Q181 174 182 130 Z",
              linear(166, 161, 189, 172, [0, "#e3f8ea00"], [1, "#d8f3efb7"]));
            line("M79 156 Q77 163 84 170 M80 163 L76 161 M81 166 L85 162 M83 169 L83 175 M177 169 Q172 176 168 177 M173 174 L175 177 M171 176 L169 173",
              "#eafff0b3", 0.76);
          });
        });
      }

      function drawCage() {
        p("M75 178 C88 186 114 190 140 189 C159 188 173 185 182 178 L186 187 C173 197 151 200 125 199 C102 199 78 193 70 186 Z",
          linear(115, 179, 115, 199,
            [0, "#3c3536"], [0.28, brass.shade], [0.47, brass.gold], [0.65, brass.copper], [1, brass.ink]),
          "#483433", 1.25);
        line("M81 183 Q102 192 123 191 M149 191 Q165 190 177 183", "#ffe0a29c", 1.3);
        line("M84 190 Q110 199 133 196 M160 194 L173 190", "#9b765f85", 1);
        p(railLeft, cast(53, 130, 72, 142), "#443230", 1.75);
        p(railRight, cast(190, 125, 204, 131), "#3a3132", 1.8);

        p("M74 106 C64 119 57 138 56 149 Q55 155 55 159 C50 146 59 123 68 111 Q72 105 74 106 Z",
          linear(55, 114, 62, 156, [0, "#ffe4aea7"], [1, "#ffc18319"]));
        p("M176 109 C189 124 196 145 193 158 C190 173 180 179 171 181 Q182 181 192 173 C208 154 196 126 179 107 Z",
          linear(171, 109, 192, 179, [0, "#a76d4754"], [0.55, "#714b3b96"], [1, "#cf9452c1"]));
        line("M54 161 C56 174 65 185 77 187 M63 168 Q67 177 78 181", "#d9c47eb1", 1.14);
        line("M194 133 Q198 145 196 158 Q194 167 189 172 M176 184 L180 183", "#b7e7c293", 1.25);
        line("M65 124 L68 118 M187 123 L183 117", "#ffe9afc2", 0.94);

        alpha(0.17 + 0.67 * wear, () => {
          p("M52 149 Q57 155 55 161 Q58 161 59 168 L64 172 Q64 179 70 183 Q63 182 57 174 Q51 165 52 149 Z",
            "#46796b");
          p("M191 133 Q193 135 194 139 L198 143 Q195 146 199 153 L199 160 Q197 168 192 172 Q194 165 194 158 L192 149 Q194 143 191 133 Z",
            "#3e7168bb");
          line("M56 163 L58 168 M60 171 L62 173 M194 150 L195 153 M195 158 L194 163", "#9bc09c87", 0.7);
        });
        grain(railLeft, 49, 101, 45, 91, 39, 310, 0.26 + wear * 0.67);
        grain(railRight, 164, 100, 40, 92, 39, 440, 0.26 + wear * 0.67);

        rivet(86, 183, 3.15);
        rivet(173, 184, 2.8, true);
        alpha(ease(0.67, 0.91, wear), () => {
          p("M191 158 L202 161 L200 167 L189 164 Z",
            linear(190, 160, 201, 164, [0, "#aebca2"], [0.49, "#73847d"], [1, "#3d4f51"]),
            "#384b4c", 0.8);
          line("M193 161 L199 162", "#d9d5ab9c", 0.8);
          oval(191.6, 162.1, 0.8, 0.75, "#3c4141");
        });
        alpha(wet * 0.79, () => {
          line("M52 150 Q52 159 54 165 M192 124 Q198 134 199 142", "#d3f0dde0", 0.87);
        });
      }

      function drawHood() {
        p("M110 59 Q110 53 118 51 C125 48 139 49 145 53 Q149 56 148 63 L141 70 L115 69 Z",
          cast(111, 51, 149, 61), "#48342f", 1.45);
        p("M114 55 C123 50 137 50 145 55 Q140 59 130 59 Q118 60 114 55 Z",
          linear(126, 50, 126, 60, [0, "#6a946f"], [0.33, "#3f6058"], [1, "#233a40"]),
          "#614637", 0.9);
        line("M118 54 Q126 51 136 53", "#acd7ab9c", 0.83);
        p(brim, linear(114, 63, 125, 110,
          [0, brass.ivory], [0.14, brass.gold], [0.35, brass.ochre],
          [0.60, brass.copper], [0.81, brass.shade], [1, brass.ink]), "#463231", 1.9);

        p("M63 94 Q77 86 92 81 Q105 76 116 66 Q123 62 133 64 C121 68 118 78 103 84 Q81 91 69 97 Z",
          linear(73, 92, 117, 67, [0, "#f9ce8256"], [0.67, "#ffe6a59c"], [1, "#fff0c865"]));
        p("M141 65 Q154 69 172 81 Q185 89 196 91 Q195 97 186 97 Q167 87 156 78 Z",
          linear(143, 69, 188, 96, [0, "#73413956"], [0.48, "#653a3291"], [1, "#77514230"]));
        p("M61 96 C82 104 107 105 132 104 Q173 103 198 92 L199 97 C183 108 156 110 131 112 C103 113 73 109 62 103 Q58 101 61 96 Z",
          linear(125, 96, 124, 113, [0, brass.gold], [0.32, brass.copper],
            [0.55, brass.shade], [1, "#423030"]));
        line("M63 96 Q78 102 98 103 M150 104 Q180 102 195 95", brass.gold, 1.37);
        line("M72 105 Q88 109 102 109 M164 107 Q183 104 189 102", "#e8a76599", 0.88);

        const ventShapes = [
          "M91 91 Q96 85 104 83 Q107 84 104 87 Q98 89 95 93 Q91 95 91 91 Z",
          "M108 88 Q112 82 120 80 Q124 80 122 84 Q117 86 113 91 Q108 93 108 88 Z",
          "M127 87 Q129 82 137 81 Q141 81 140 85 Q135 86 131 90 Q127 92 127 87 Z",
          "M146 88 Q149 85 155 86 Q160 87 159 91 Q155 90 150 92 Q146 92 146 88 Z"
        ];
        const ventLight = linear(120, 82, 121, 94,
          [0, "#3b3033"], [0.53, "#583832"],
          [1, color("#73513d", "#ffce75", light)]);
        for (const vent of ventShapes) p(vent, ventLight, "#6c4938", 0.73);

        line("M95 94 L103 89 M112 93 L120 87 M131 92 L138 88 M150 94 Q154 92 158 93", "#ffda98a8", 0.9);
        alpha(0.16 + charge * 0.56 + night * 0.20, () => {
          line("M103 109 Q123 113 148 109", "#ffc172", 1.64);
        });
        alpha(0.10 + 0.66 * wear, () => {
          p("M64 92 Q72 86 82 84 Q78 89 83 91 L76 93 Q74 97 69 97 L65 98 Q61 96 64 92 Z", "#54816eb4");
          p("M171 97 Q176 96 180 98 L186 96 L196 96 Q193 102 181 103 Q179 100 173 101 Z", "#3e7369a0");
          line("M102 100 L109 101 M106 99 L112 100 M165 89 L170 92 M69 92 L74 89",
            "#f4d7a5a6", 0.7);
        });
        grain(brim, 58, 63, 142, 49, 81, 625, 0.22 + wear * 0.66);
        rivet(79, 92, 4);
        rivet(174, 94, 3.55, true);
        line("M77.6 92.5 L80.2 91.6 M173 94.4 L175.2 93.4", "#694739", 0.82);

        alpha(wet * 0.87, () => {
          line("M67 91 Q78 83 93 78 M153 73 Q165 81 170 82 M185 91 Q191 92 196 92", "#fff2c7ef", 0.94);
          p("M197 96 Q197 99 198.2 101 Q199.3 104 196.4 104 Q194.2 103.5 195.1 101.4 Z",
            linear(196, 97, 197, 104, [0, "#e2f6dd8c"], [0.57, "#6b91826c"], [1, "#ddf8de"]), "#46665a8c", 0.62);
        });
        alpha(snow, () => {
          const snowShade = linear(119, 64, 126, 96,
            [0, "#fbf8e9"], [0.51, "#e4efe7"], [0.84, "#accdcd"], [1, "#829fa9"]);
          p("M62 93 Q66 88 71 87 Q75 82 84 81 Q88 77 95 77 Q101 74 105 75 Q107 77 103 79 L96 81 Q94 86 88 84 Q84 87 80 87 Q76 91 71 91 Q68 95 64 96 Q61 96 62 93 Z", snowShade, "#8eaaac83", 0.7);
          p("M152 69 Q158 70 162 74 Q168 75 171 79 Q178 81 180 84 Q188 85 192 88 Q198 88 199 92 Q196 95 190 93 Q187 90 182 91 Q177 87 173 87 Q167 86 165 82 Q158 81 157 77 Q150 75 152 69 Z",
            snowShade, "#8eaaac83", 0.75);
          alpha(1 - 0.55 * drive, () => {
            p("M113 54 Q117 50 121 50 Q127 47 132 49 Q139 48 144 52 Q146 54 142 56 Q138 55 135 55 Q131 57 126 54 Q121 56 117 55 Z",
              linear(128, 48, 128, 57, [0, "#fffbed"], [1, "#bad6d3"]), "#95a9aa", 0.6);
          });
          line("M67 90 Q73 85 80 84 M174 83 Q182 87 187 87", "#fffff4cb", 0.84);
        });
      }

      function drawPetal(side, opening) {
        layer(() => {
          c.translate(side === 1 ? -8 : 8, 9);
          c.scale(side, 1);
          const recoil = drive * 0.06 * beat(
            side === 1 ? 0.49 : 0.57, side === 1 ? 0.61 : 0.69, 0.71, 0.91);
          c.rotate(-0.79 * opening - recoil);
          p(valve, linear(-16, -26, 8, -6,
            [0, brass.gold], [0.22, brass.ochre], [0.44, brass.copper],
            [0.72, brass.shade], [1, brass.ink]), "#463333", 1.3);

          p("M-5 -29 C-7 -24 -12 -20 -13 -13 C-14 -8 -11 -3 -7 0 C-14 -3 -17 -10 -17 -16 Q-16 -25 -5 -29 Z",
            linear(-17, -24, -8, 0, [0, "#ffe5a7bf"], [1, "#dd9c5688"]));
          p("M-4 -27 C0 -23 3 -19 3 -12 Q3 -5 -2 -0.5 C4 -2 7 -8 7 -15 Q6 -21 -4 -27 Z",
            "#6f47378e");
          line("M-6 -27 Q-8 -18 -9 -13 Q-10 -5 -3 1 M-4 -25 C-3 -20 -4 -14 -4 -10 Q-4 -3 -1 0",
            "#533c35b8", 0.9);
          line("M-6 -22 Q-9 -16 -8 -9 M-4 -19 Q-4 -10 -2 -7 M-10 -4 Q-8 -1 -5 0",
            "#ffe3a6a0", 0.7);
          alpha(0.64 * wear, () => {
            p("M-18 -17 Q-14 -16 -16 -11 Q-12 -10 -14 -7 Q-12 -3 -7 0 Q-7 2 -11 0 Q-19 -5 -18 -17 Z", "#548373a0");
            line("M1 -17 L0 -14 M1 -12 L0 -8 M-15 -11 L-14 -8", "#b4c09ba4", 0.68);
          });
          alpha(0.12 + 0.80 * opening, () => clip(valve, () => {
            lightPool(9, -20, 26, 0.23 + 0.48 * charge, warmReflection);
            line("M-3 -31 Q4 -27 6 -20 Q10 -11 5 -5", "#ffd78cad", 1.36);
          }));
          rivet(0, 1.2, 2.1, true);
        });
      }

      function drawHarvest() {
        at(84, 197, -0.08, () => {
          oval(0, 1.5, 7.5, 6.9, "#2b3032c9", "#493638", 1);
          oval(0, 0, 6.5, 6.1, cast(-5, -5, 5, 4), brass.ink, 1);
          oval(0, 0, 4.4, 4.15, "#524138", "#ebbb7d85", 0.74);
          at(0, 0, -0.12 + keyTurn * 1.04, () => {
            p("M-2 1 Q-3 -1 -2 -4 L-2.9 -10 Q-3.3 -13 -0.3 -14 Q3.1 -14 3.4 -11 L2 -4 L3 -1 Q2 2 -2 1 Z",
              cast(-3, -10, 3, -5), "#483535", 1);
            p("M-1.9 -11 Q-1.9 -13 0.5 -12.8 Q2.6 -12.8 2.3 -10.9 L1.6 -7.8 L-1.5 -7.6 Z",
              linear(-1, -13, 1, -7, [0, "#71967d"], [0.53, "#43716a"], [1, "#263c41"]));
            line("M-0.8 -11.7 L0.9 -12", "#c1dfb4b0", 0.7);
            rivet(0, 0, 2);
          });
        });

        at(133, 193, 0, () => {
          p("M-28 3 C-27 -5 -19 -13 -9 -16 C3 -20 19 -16 26 -7 Q31 -2 28 7 C24 15 8 19 -4 17 C-16 17 -28 11 -28 3 Z",
            linear(-19, -13, 10, 17, [0, brass.ochre], [0.38, brass.shade], [0.75, brass.copper], [1, brass.ink]),
            "#473333", 1.35);
          p("M-24 0 C-21 -10 -11 -14 1 -14 C15 -15 24 -7 24 1 C23 10 11 13 0 13 C-11 13 -23 9 -24 0 Z",
            linear(1, -14, 1, 12, [0, "#4b3a36"], [0.61, "#252b30"], [1, "#4e3a34"]),
            "#b67f50", 0.8);
          line("M-25 6 Q-16 16 -5 15 M9 15 Q21 13 25 7", brass.gold, 1.04);

          const seatY = 5 - 23 * lift;
          const piston = new Path2D();
          piston.moveTo(-5, 11);
          piston.lineTo(-3.6, seatY - 1);
          piston.lineTo(3.6, seatY - 1);
          piston.lineTo(5, 11);
          piston.closePath();
          p(piston, linear(-5, 0, 5, 0, [0, "#483733"], [0.48, brass.gold], [0.72, brass.copper], [1, brass.ink]),
            "#45322f", 0.84);
          const pistonRing = new Path2D();
          pistonRing.moveTo(-3.5, seatY + 4);
          pistonRing.quadraticCurveTo(0, seatY + 5.5, 3.5, seatY + 4);
          line(pistonRing, "#805641", 0.84);

          at(0, seatY, 0.10 * pitch, () => {
            p("M0 -22 C3 -18 7 -16 9 -11 C11 -6 6 -1 1 0 C-4 0 -9 -3 -9 -8 C-9 -14 -4 -16 0 -22 Z",
              linear(-6, -16, 7, -4,
                [0, color("#eab675", "#fff9c8", charge)],
                [0.28, color("#ce853f", "#ffdc84", charge)],
                [0.65, color("#9a5233", "#f2a048", charge)],
                [1, "#814b36"]), "#6a4332", 1.12);
            clip("M0 -22 C3 -18 7 -16 9 -11 C11 -6 6 -1 1 0 C-4 0 -9 -3 -9 -8 C-9 -14 -4 -16 0 -22 Z", () => {
              lightPool(-1.5, -12, 13, 0.22 + 0.76 * charge, honey);
              p("M0 -21 L3 -12 L1 -3 L7 -7 L7 -13 Z", "#fbc57763");
              p("M-6 -11 Q-4 -15 -1 -17 L-3 -10 L-6 -7 Q-7 -7 -6 -11 Z", "#ffedbac9");
              line("M0 -18 L1 -14 M5 -11 L5 -8", "#fff8d1b2", 0.85);
            });
            p("M-11 -5 Q-7 -1 0 -2 Q8 -2 11 -6 Q12 -1 7 3 Q0 6 -7 3 Q-12 1 -11 -5 Z",
              linear(-11, -2, 10, 3,
                [0, brass.ochre], [0.29, brass.gold], [0.56, brass.copper], [1, brass.ink]),
              "#54392f", 1);
            line("M-9 -3 Q-4 1 3 -0.4 Q7 -1 9 -3", "#ffe5aeb5", 0.85);
          });

          drawPetal(-1, openRight);
          drawPetal(1, openLeft);
          rivet(-24, 4, 1.55, true);
          rivet(24, 5, 1.55, true);
        });
      }

      layer(() => {
        c.lineCap = "round";
        c.lineJoin = "round";
        drawHandle();
        drawBase();
        drawGlobe();
        drawCage();
        drawHood();
        drawHarvest();
      });
    };
  })()
});
