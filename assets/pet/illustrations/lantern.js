Kaka.define({
  type: "object",
  name: "萤火灯",
  use: "harvest",
  draw: (() => {
    const path = data => new Path2D(data);
    const foot = path(`M55 192 C56 182 84 176 119 175
      C155 174 181 178 193 185 Q199 188 199 196 L199 203
      C199 214 174 220 143 221.4 C108 222.7 77 219 63 212
      Q55 208 55 202 Z`);
    const shoulder = path(`M56 192 C58 183 87 177 120 176
      C155 175 184 180 195 187 Q199 190 197 193
      C185 202 161 206 129 207 C95 208 65 202 56 194 Z`);
    const glass = path(`M83 102 C101 92 151 92 172 101
      C188 111 196 132 192 153 C189 172 178 187 163 193
      C146 200 104 199 88 192 C72 184 63 168 63 149
      C62 130 70 111 83 102 Z`);
    const facet = path(`M155 101 C177 107 191 128 190 148
      C189 169 176 184 159 189 C171 180 177 165 178 149
      C180 128 168 110 155 101 Z`);
    const glassGlint = path(`M78 131 C83 118 92 114 104 112
      C93 120 85 135 83 151 C82 158 80 161 78 158
      C74 153 74 141 78 131 Z`);
    const collar = path(`M68 176 C78 186 102 191 127 191
      C154 191 179 184 188 175 Q193 177 191 183
      C188 193 166 200 136 201 C103 203 76 198 67 189
      Q62 183 68 176 Z`);
    const hood = path(`M61 95 C61 89 68 85 77 81
      C85 77 85 71 94 66 C105 60 119 59 132 59
      C147 59 159 62 166 67 C174 73 175 78 184 82
      C191 85 196 90 195 96 C194 106 173 112 149 114
      C119 117 88 114 72 108 Q61 103 61 95 Z`);
    const crown = path(`M62 94 C63 89 69 86 77 82
      C86 78 86 72 95 67 C107 61 120 60 132 60
      C147 60 158 63 165 68 C173 73 175 79 184 83
      Q193 88 194 94 C182 104 148 108 119 108
      C93 108 70 103 62 94 Z`);
    const reflector = path(`M77 106 C103 101 151 102 178 103
      L176 114 C174 123 152 130 128 130
      C106 129 85 124 80 117 Z`);
    const cam = path(`M-6 -4 C-3 -8 4 -8 6 -3 L8 10
      Q9 16 4 16 Q0 17 -3 12 L-7 3 Q-9 -1 -6 -4 Z`);
    const capSnow = path(`M86 75 C90 69 96 62 107 60
      C116 57 127 56 138 57 C148 57 155 60 158 63
      C161 66 158 68 154 67 C147 65 144 69 135 67
      C126 65 123 70 115 69 C104 68 101 75 93 76 Q89 78 86 75 Z`);

    const flies = [
      { x: 122, y: 141, radius: 25, height: 12, rhythm: 4, offset: 0.48, size: 1.08 },
      { x: 101, y: 155, radius: 13, height: 11, rhythm: 6, offset: 2.6, size: 0.76 },
      { x: 153, y: 157, radius: 14, height: 10, rhythm: 5, offset: 4.6, size: 0.83 }
    ];
    const unit = value => Math.max(0, Math.min(1, value));
    const number = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
    const ease = (lo, hi, value) => {
      const u = unit((value - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const approach = (current, target, rate, dt) =>
      current + (target - current) * (1 - Math.exp(-rate * dt));

    return function draw(c, env = {}, r = {}, a) {
      const time = number(r.time);
      const loop = (time % 24) * Math.PI / 12;
      const wind = unit(number(env.wind));
      const snow = Boolean(env.snow || env.sky === "snow");
      const rain = !snow && Boolean(env.rain || env.sky === "rain");
      const night = Boolean(env.night);
      const sun = !night && !snow && !rain && Boolean(env.sun || env.sky === "sun");
      const cold = unit((9 - number(env.temperature, snow ? -2 : 16)) / 16);
      const using = r.action === "use";
      const wear = unit((r.stage === "worn" ? 0.69 : r.stage === "used" ? 0.29 : 0) +
        0.26 * unit(number(r.wear)));
      const dt = Math.max(0, Math.min(0.065, number(a && a.dt, 1 / 60)));
      const restingAngle = 0.286 - 0.207 * Number(using);
      const initial = {
        angle: restingAngle + 0.049 * Number(rain) + 0.060 * Number(snow),
        speed: 0,
        aperture: Number(using),
        light: Number(using),
        wet: Number(rain),
        frost: Number(snow),
        dark: Number(night)
      };
      const state = a && a.state;
      const motion = state ? (state.fireflyLantern || (state.fireflyLantern = initial)) : initial;
      motion.wet = approach(motion.wet, Number(rain), rain ? 3.2 : 1.1, dt);
      motion.frost = approach(motion.frost, Number(snow), snow ? 1.6 : 0.85, dt);
      motion.dark = approach(motion.dark, Number(night), 3.1, dt);
      const sway = (0.013 + 0.046 * wind + 0.008 * wear) * Math.sin(loop * 8 + 0.6) +
        0.012 * wind * Math.sin(loop * 5 - 0.7);
      const targetAngle = restingAngle + 0.049 * motion.wet + 0.060 * motion.frost + sway;
      motion.speed = (motion.speed + 145 * (targetAngle - motion.angle) * dt) * Math.exp(-10 * dt);
      motion.angle += motion.speed * dt;
      const angle = Math.max(0.073, Math.min(0.51, motion.angle));
      motion.aperture = approach(motion.aperture, Number(using), 8, dt);
      const camOpen = 1 - ease(0.085, 0.32, angle - 0.049 * motion.wet - 0.060 * motion.frost);
      const opening = motion.aperture * (0.71 + 0.29 * camOpen);
      motion.light = approach(motion.light, motion.aperture * (0.76 + 0.24 * camOpen), using ? 4 : 6, dt);
      const power = unit(motion.light * (0.963 + 0.026 * Math.sin(loop * 11) +
        0.011 * Math.sin(loop * 19 + 1)));
      const pearl = 0.68 + 0.27 * Number(sun) + 0.12 * motion.wet - 0.16 * wear;
      const ambient = 0.29 * motion.dark + 0.046 * wear + 0.035 * motion.wet;
      const insects = flies.map((fly, i) => {
        const q = loop * fly.rhythm + fly.offset;
        const spread = 0.65 + 0.32 * power - 0.21 * cold;
        const x = fly.x + spread * (fly.radius * Math.sin(q) + 3 * Math.sin(2 * q + 0.7));
        const y = fly.y + spread * fly.height * Math.cos(q + 0.35 * i) +
          3.8 * Math.sin(2 * q + 0.6) - 6 * power + 7 * cold;
        const dx = fly.radius * Math.cos(q) + 6 * Math.cos(2 * q + 0.7);
        const dy = -fly.height * Math.sin(q + 0.35 * i) + 7.6 * Math.cos(2 * q + 0.6);
        return {
          x, y, tilt: Math.atan2(dy, dx), size: fly.size,
          flick: 0.5 + 0.5 * Math.sin(loop * (228 + i * 13) + fly.offset),
          pulse: 0.5 + 0.5 * Math.sin(loop * (10 + i * 3) + 1.5 * fly.offset)
        };
      });
      const lead = insects[0];

      const rgba = (red, green, blue, alpha) =>
        `rgba(${red},${green},${blue},${unit(alpha)})`;
      const tint = (hex, alpha = 1) => {
        const rgb = parseInt(hex.slice(1), 16);
        const channel = (value, shade) => Math.round(value * (1 - ambient) + shade * ambient);
        return rgba(channel(rgb >> 16, 96), channel((rgb >> 8) & 255, 73),
          channel(rgb & 255, 82), alpha);
      };
      const stops = (gradient, colors) => {
        for (const [offset, color] of colors) gradient.addColorStop(offset, color);
        return gradient;
      };
      const linear = (x1, y1, x2, y2, colors) =>
        stops(c.createLinearGradient(x1, y1, x2, y2), colors);
      const radial = (x, y, radius, colors) =>
        stops(c.createRadialGradient(x, y, 0, x, y, radius), colors);
      const asPath = shape => typeof shape === "string" ? path(shape) : shape;
      const paint = (shape, color) => {
        c.fillStyle = color;
        c.fill(asPath(shape));
      };
      const line = (shape, color, width) => {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke(asPath(shape));
      };
      const oval = (x, y, rx, ry, color, tilt = 0) => {
        const shape = new Path2D();
        shape.ellipse(x, y, rx, ry, tilt, 0, Math.PI * 2);
        paint(shape, color);
      };
      const inside = (shape, drawLayer) => {
        c.save();
        c.clip(shape);
        drawLayer();
        c.restore();
      };

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";

      paint(foot, linear(59, 181, 198, 222, [
        [0, tint("#e9b971")], [0.24, tint("#c48b50")], [0.57, tint("#a26940")],
        [0.81, tint("#785040")], [1, tint("#80584c")]
      ]));
      inside(foot, () => {
        paint(shoulder, linear(76, 177, 179, 208, [
          [0, tint("#f8d493")], [0.36, tint("#d8a264")], [0.76, tint("#b67b46")],
          [1, tint("#996347")]
        ]));
        line("M60 195 C77 204 105 207 135 205 C161 204 184 200 195 193",
          linear(58, 195, 197, 199, [
            [0, tint("#fff0ba", 0.82)], [0.48, tint("#edbf82", 0.48)],
            [1, tint("#d59a73", 0.55)]
          ]), 2.4);
        line("M66 210 C86 218 117 220 145 218 C166 217 183 213 192 208",
          linear(67, 207, 188, 219, [
            [0, tint("#9f6a4a", 0.18)], [0.55, tint("#c69272", 0.28)],
            [1, tint("#edb78e", 0.63)]
          ]), 1.8);
        if (wear > 0.05) {
          oval(78, 209, 22, 10, radial(78, 209, 21, [
            [0, tint("#775e3f", 0.43 * wear)], [1, tint("#775e3f", 0)]
          ]));
          line("M68 208 Q74 211 81 212 M85 213 L89 214",
            tint("#f2c993", wear * 0.73), 1.45);
        }
      });
      line(foot, tint("#56382e"), 4.35);

      oval(71, 90, 10.2, 10.8, tint("#63422f"), -0.22);
      oval(70, 88, 7.5, 8.2, tint("#cc9659"), -0.22);

      const lean = 0.36 * Math.sin(angle);
      const rise = 0.98 * Math.cos(angle) - 0.31 * Math.sin(angle);
      const project = (u, h, shiftX = 0, shiftY = 0) =>
        `${128 + u + lean * h + shiftX} ${93 + 0.065 * u - rise * h + shiftY}`;
      const topArc = (shiftX = 0, shiftY = 0) => {
        const p = (u, h) => project(u, h, shiftX, shiftY);
        return `C${p(-19, 74)} ${p(-10, 75)} ${p(1, 75)}
          C${p(10, 75)} ${p(20, 74)} ${p(29, 69)}`;
      };
      const bail = path(`M${project(-57, 0)}
        C${project(-57, 28)} ${project(-53, 56)} ${project(-29, 69)}
        ${topArc()}
        C${project(51, 56)} ${project(57, 30)} ${project(57, 0)}`);
      const grip = path(`M${project(-29, 69)} ${topArc()}`);

      line(bail, tint("#593a2d"), 16.5);
      line(bail, linear(68, 42, 186, 81, [
        [0, tint("#e2b578")], [0.3, tint("#c78d54")], [0.67, tint("#aa7346")],
        [0.91, tint("#87583d")], [1, tint("#b2815c")]
      ]), 12.1);
      line(`M${project(-57, 7, -2, -1)}
        C${project(-57, 31, -2, -1)} ${project(-51, 56, -2, -1)} ${project(-29, 69, -2, -1)}`,
        tint("#ffe4a6", 0.75 * pearl), 2.1);
      line(`M${project(30, 68, 2, 1)} C${project(49, 55, 2, 1)} ${project(55, 29, 2, 1)} ${project(56, 9, 2, 1)}`,
        tint("#f1bc8c", 0.51), 1.65);
      line(grip, tint("#454735"), 19.2);
      line(grip, linear(105, 13, 154, 39, [
        [0, tint("#c0be87")], [0.3, tint("#a4a56e")], [0.7, tint("#77794f")],
        [1, tint("#5d6246")]
      ]), 15.05);
      line(`M${project(-25, 70.7, -0.5, -3)}
        C${project(-12, 75, -0.5, -3)} ${project(4, 75, -0.5, -3)} ${project(16, 73.5, -0.5, -3)}`,
        tint("#f7eabd", 0.62 * pearl), 2.15);
      if (motion.frost > 0.025) {
        line(`M${project(-26, 70.5, 0, -5.5)}
          C${project(-16, 74.5, 0, -5.5)} ${project(-5, 75, 0, -5.5)} ${project(8, 74.7, 0, -5.5)}`,
          tint("#fff3dd", 0.93 * motion.frost), 6);
      }

      paint(glass, linear(74, 109, 183, 182, [
        [0, tint("#edb873", 0.97)], [0.26, tint("#ffd995", 0.92)],
        [0.55, tint("#edb16c", 0.86)], [0.79, tint("#bd7c4b", 0.91)],
        [1, tint("#89523a", 0.97)]
      ]));
      inside(glass, () => {
        paint(glass, radial(lead.x * 0.45 + 70, lead.y + 6, 72, [
          [0, rgba(255, 246, 170, 0.10 + 0.71 * power)],
          [0.43, rgba(255, 215, 116, 0.09 + 0.47 * power)],
          [0.76, rgba(255, 160, 56, 0.18 * power)],
          [1, rgba(255, 144, 49, 0)]
        ]));
        paint(facet, linear(160, 108, 191, 173, [
          [0, rgba(124, 70, 49, 0.13)], [0.48, rgba(118, 63, 44, 0.37 - 0.13 * power)],
          [1, rgba(255, 186, 96, 0.05 + 0.29 * power)]
        ]));

        paint(reflector, linear(93, 103, 143, 131, [
          [0, tint("#795037")], [0.57, tint("#603e2d")], [1, tint("#865736")]
        ]));
        const aperture = path(`M87 113 C106 119 149 121 174 110
          C170 ${114 + 8 * opening} 151 ${120 + 11 * opening} 128 ${121 + 10 * opening}
          C109 ${119 + 9 * opening} 95 ${116 + 6 * opening} 87 113 Z`);
        paint(aperture, linear(108, 113, 140, 131, [
          [0, tint("#ae6e39")], [0.64, rgba(255, 204, 115, 0.38 + 0.60 * power)],
          [1, rgba(255, 244, 164, 0.35 + 0.63 * power)]
        ]));
        line(`M87 114 C104 ${118 + 7 * opening} 148 ${123 + 11 * opening} 173 111`,
          tint("#ab7146", 0.64), 1.65);

        paint(`M69 173 C94 189 150 193 185 172 C178 186 165 197 128 198
          C98 198 79 191 69 173 Z`, linear(110, 173, 132, 194, [
          [0, rgba(150, 77, 43, 0.15)], [0.55, rgba(255, 214, 129, 0.16 + 0.40 * power)],
          [1, rgba(152, 79, 45, 0.45)]
        ]));

        for (const fly of insects) {
          const glow = 0.19 + 0.42 * power + 0.15 * motion.dark + 0.14 * fly.pulse;
          const radius = (15 + 10 * power) * fly.size;
          oval(fly.x, fly.y, radius, radius, radial(fly.x, fly.y, radius, [
            [0, rgba(255, 247, 158, glow)], [0.36, rgba(255, 226, 96, glow * 0.42)],
            [1, rgba(255, 196, 65, 0)]
          ]));
          c.save();
          c.translate(fly.x, fly.y);
          c.rotate(fly.tilt);
          c.scale(fly.size, fly.size);
          const wing = rgba(255, 245, 203, 0.62 + 0.26 * fly.flick);
          oval(-0.3, -2.4 - fly.flick, 1.65 + 0.48 * fly.flick, 3.8, wing, -0.68 - 0.27 * fly.flick);
          oval(-0.5, 2.1 + 0.65 * fly.flick, 1.35, 3.3, rgba(255, 232, 178, 0.63), 0.68);
          oval(0.7, 0, 4.55, 2.65, tint("#705035"));
          oval(-1.65, 0, 3.1, 2.25, radial(-2.45, -0.45, 4.2, [
            [0, "#fff8bd"], [0.43, "#ffe776"], [1, "#d99a3e"]
          ]));
          oval(3.9, -0.3, 1.55, 1.65, tint("#69482e"));
          c.restore();
        }

        inside(facet, () => {
          const refractY = 151 + 0.67 * (lead.y - 141) + 3.2 * Math.sin(loop * 7);
          paint(facet, radial(182, refractY, 34, [
            [0, rgba(255, 238, 150, 0.16 + 0.49 * power)],
            [0.42, rgba(255, 208, 105, 0.07 + 0.27 * power)],
            [1, rgba(255, 194, 87, 0)]
          ]));
          line("M176 118 C188 135 187 157 175 172", linear(178, refractY - 22, 182, refractY + 17, [
            [0, rgba(255, 233, 166, 0)], [0.54, rgba(255, 241, 179, 0.26 + 0.59 * power)],
            [1, rgba(255, 235, 165, 0)]
          ]), 3.4);
        });
        paint(glassGlint, linear(84, 113, 88, 158, [
          [0, rgba(255, 248, 215, 0.74 * pearl)], [0.5, rgba(255, 240, 196, 0.42 * pearl)],
          [1, rgba(255, 229, 171, 0.09)]
        ]));
        line("M77 136 Q78 129 82 124", rgba(255, 250, 224, 0.75 * pearl), 2.25);
        line("M82 172 C95 183 123 186 145 182", linear(81, 172, 146, 185, [
          [0, rgba(255, 227, 159, 0.39)], [0.66, rgba(255, 231, 159, 0.18 + 0.38 * power)],
          [1, rgba(255, 216, 148, 0)]
        ]), 2.1);

        if (motion.wet > 0.025) {
          for (let i = 0; i < 3; i++) {
            const progress = ((time / (3 + 0.45 * i) + 0.34 * i) % 1 + 1) % 1;
            const wet = motion.wet * ease(0, 0.16, progress) * (1 - ease(0.78, 1, progress));
            const x = 89 + 35 * i + (i - 1) * 5 * Math.sin(progress * Math.PI);
            const y = 119 + 62 * progress;
            oval(x, y, 2.45, 3 + 1.2 * progress, rgba(120, 82, 57, 0.34 * wet), (1 - i) * 0.22);
            oval(x - 0.65, y - 1.15, 1.15, 1.8, rgba(255, 249, 223, 0.85 * wet), 0.22);
          }
        }
      });
      line(glass, tint("#69432f"), 4.4);

      paint(collar, linear(67, 177, 190, 198, [
        [0, tint("#d8ae73")], [0.22, tint("#b58c58")], [0.53, tint("#977144")],
        [0.79, tint("#76503b")], [1, tint("#976447")]
      ]));
      line(collar, tint("#644330"), 2.55);
      line("M70 179 C87 190 110 194 137 192 C153 191 172 186 184 179",
        linear(72, 179, 181, 187, [
          [0, tint("#fbe1a2", 0.66)], [0.5, rgba(255, 222, 139, 0.35 + 0.51 * power)],
          [1, tint("#e9a169", 0.46)]
        ]), 2.05);

      paint(hood, linear(64, 72, 190, 111, [
        [0, tint("#d5a064")], [0.28, tint("#bc854b")], [0.61, tint("#9f6941")],
        [0.82, tint("#80513c")], [1, tint("#a77553")]
      ]));
      paint(crown, linear(87, 57, 174, 107, [
        [0, tint("#fff0bc")], [0.29, tint("#ebc58a")], [0.59, tint("#c99a5e")],
        [0.84, tint("#a37247")], [1, tint("#a77956")]
      ]));
      paint(`M78 85 C91 80 90 73 105 68 C117 64 135 63 149 66
        C135 66 116 69 108 74 C101 78 98 84 87 88 Q77 92 78 85 Z`,
        linear(91, 68, 120, 89, [
          [0, tint("#fff7d6", 0.61 * pearl)], [1, tint("#fff7d6", 0.035)]
        ]));
      line("M65 96 C79 105 102 108 130 108 C154 108 181 103 192 96",
        linear(65, 94, 194, 102, [
          [0, tint("#f8d59a", 0.76)], [0.55, tint("#e5b478", 0.51)],
          [1, tint("#ebbd8e", 0.56)]
        ]), 2.1);
      line(hood, tint("#5a3a2b"), 4.45);
      if (power > 0.015) {
        line("M94 111 C112 114 139 115 161 110",
          linear(92, 108, 162, 113, [
            [0, rgba(255, 213, 140, 0)], [0.49, rgba(255, 204, 113, 0.62 * power)],
            [1, rgba(255, 199, 100, 0)]
          ]), 1.85);
      }
      if (wear > 0.35) {
        const rub = ease(0.35, 0.9, wear);
        line("M74 101 Q78 103 84 104 M87 105 L90 105.5",
          tint("#f3ce97", rub * 0.75), 1.4);
      }
      if (motion.frost > 0.025) {
        c.save();
        c.globalAlpha *= motion.frost;
        paint(capSnow, linear(102, 57, 145, 76, [
          [0, tint("#fff9ea")], [0.56, tint("#f6ebd8")], [1, tint("#cbbda9")]
        ]));
        line("M88 75 C96 76 103 67 115 69 C123 70 126 65 135 67 C144 69 147 65 154 67",
          tint("#aa9981", 0.67), 1.45);
        c.restore();
      }

      c.save();
      c.translate(185, 93 + 57 * 0.065);
      oval(1, 1, 11.9, 11.1, tint("#634230"), 0.28);
      oval(1, 0, 9.75, 9.1, linear(-5, -8, 10, 8, [
        [0, tint("#dfb77b")], [0.59, tint("#a87548")], [1, tint("#80553c")]
      ]), 0.28);
      c.save();
      c.rotate(0.34 + 0.85 * camOpen);
      paint(cam, linear(-6, -6, 7, 16, [
        [0, tint("#e8bb7c")], [0.51, tint("#bb8651")], [1, tint("#996749")]
      ]));
      line(cam, tint("#65432f"), 2.5);
      line("M3 7 L4 12", tint("#f5cd8e", 0.65), 1.6);
      c.restore();
      oval(0, 0, 6.05, 5.8, tint("#694633"));
      oval(-0.3, -0.55, 4.55, 4.25, linear(-4, -5, 4, 4, [
        [0, tint("#ffe4a4")], [0.54, tint("#d7aa6a")], [1, tint("#a77146")]
      ]));
      c.restore();

      c.restore();
    };
  })()
});
