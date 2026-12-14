Kaka.define({
  type: "object",
  name: "田间帐篷",
  use: "harvest",

  draw(c, env, r, a) {
    env = env || {};
    r = r || {};
    const clamp = x => Math.max(0, Math.min(1, x));
    const mix = (x, y, u) => x + (y - x) * u;
    const smooth = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const fract = x => x - Math.floor(x);
    const tau = 2 * Math.PI;
    const time = Number.isFinite(r.time) ? r.time : 0;
    const turn = fract(time / 6.4);
    const beat = turn * tau;
    const dt = a && Number.isFinite(a.dt) ? Math.max(0, Math.min(0.15, a.dt)) : 1 / 60;
    const state = a && a.state;
    const ease = (key, target, speed) => {
      if (!state) return target;
      const prev = Number.isFinite(state[key]) ? state[key] : target;
      const next = mix(prev, target, 1 - Math.exp(-speed * dt));
      state[key] = next;
      return next;
    };

    const rain = ease("flyWet", env.rain || env.sky === "rain" ? 1 : 0, 2.6);
    const snow = ease("flySnow", env.snow || env.sky === "snow" ? 1 : 0, 1.7);
    const night = ease("flyNight", env.night ? 1 : 0, 3);
    const sun = ease("flySun", env.sun || env.sky === "sun" || !env.sky ? 1 : 0, 2.9);
    const wind = ease("flyWind", Number.isFinite(env.wind) ? clamp(env.wind) : 0.17, 3.2);
    const distance = Number.isFinite(env.kakaDistance) ? env.kakaDistance :
      Math.hypot(Number.isFinite(env.kakaDx) ? env.kakaDx : 100,
                 Number.isFinite(env.kakaDy) ? env.kakaDy : 0);
    const visit = env.kakaPresent ? 1 - smooth(33, 109, distance) : env.hover ? 0.78 : 0;
    const greeting = ease("flyGreeting", visit, 4.9);
    const wear = Number.isFinite(r.wear) ? clamp(r.wear) : 0;
    const age = clamp((r.stage === "worn" ? 0.79 : r.stage === "used" ? 0.40 : 0.025) + wear * 0.18);
    const service = ease("flyService", r.action === "use" ? 1 : 0, 3.6);
    const weight = ease("flyWeight", service, 2.7);
    const draft = (0.17 + 0.78 * wind + 0.23 * rain) * (1 - 0.68 * snow);
    const gust = draft * (0.61 * Math.sin(beat * 3 + 0.65) + 0.39 * Math.sin(beat * 7 - 0.7));
    const lift = clamp(0.04 + 0.82 * service + 0.22 * greeting +
      0.15 * (service - weight) + gust * (0.035 + 0.09 * service));
    const lamp = clamp(0.23 + 0.36 * night + 0.33 * weight + 0.16 * greeting +
      0.028 * Math.sin(beat * 8) + 0.015 * Math.sin(beat * 13 + 0.7));

    const hash = index => {
      let n = Math.imul(index + 173, 0x45d9f3b);
      n = Math.imul(n ^ (n >>> 16), 0x45d9f3b);
      return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
    };
    const rgba = (red, green, blue, opacity) => `rgba(${red},${green},${blue},${clamp(opacity)})`;
    const tone = (hex, fade = 0) => {
      const n = parseInt(hex.slice(1), 16);
      const wash = age * fade;
      const shade = (v, dry, wet, ice, dark, cloud) => {
        let x = mix(v, dry, wash);
        x = mix(x, wet, rain * 0.23);
        x = mix(x, ice, snow * 0.13);
        x = mix(x, cloud, (1 - sun) * 0.11);
        return Math.round(mix(x, dark, night * 0.59));
      };
      return `rgb(${shade(n >> 16, 184, 56, 155, 35, 126)},` +
        `${shade((n >> 8) & 255, 154, 54, 174, 36, 119)},` +
        `${shade(n & 255, 119, 65, 191, 57, 126)})`;
    };
    const cloth = hex => tone(hex, 0.42);

    const path = d => typeof d === "string" ? new Path2D(d) : d;
    const paint = (d, fill, stroke, width = 1) => {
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
    };
    const ink = (d, color, width = 1) => paint(d, null, color, width);
    const oval = (x, y, rx, ry, fill, stroke, width = 1, angle = 0) => {
      const p = new Path2D();
      p.ellipse(x, y, rx, ry, angle, 0, tau);
      paint(p, fill, stroke, width);
    };
    const stops = (g, colors) => {
      colors.forEach((color, i) => g.addColorStop(i / (colors.length - 1), color));
      return g;
    };
    const grad = (x0, y0, x1, y1, ...colors) =>
      stops(c.createLinearGradient(x0, y0, x1, y1), colors);
    const glow = (x, y, radius, ...colors) =>
      stops(c.createRadialGradient(x, y, 0, x, y, radius), colors);
    const clipped = (d, fn) => {
      c.save();
      c.clip(path(d));
      fn();
      c.restore();
    };
    const alpha = (opacity, fn) => {
      c.save();
      c.globalAlpha *= clamp(opacity);
      fn();
      c.restore();
    };
    const at = (x, y, angle, fn) => {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      fn();
      c.restore();
    };
    const trace = (fn, start = 0, end = 1, steps = 22) => {
      const p = new Path2D();
      for (let i = 0; i <= steps; i++) {
        const xy = fn(mix(start, end, i / steps));
        if (i === 0) p.moveTo(xy[0], xy[1]);
        else p.lineTo(xy[0], xy[1]);
      }
      return p;
    };
    const band = (fn, lower, upper, start = 0, end = 1, steps = 30) => {
      const p = trace(u => fn(u, lower(u)), start, end, steps);
      for (let i = 0; i <= steps; i++) {
        const u = mix(end, start, i / steps);
        const xy = fn(u, upper(u));
        p.lineTo(xy[0], xy[1]);
      }
      p.closePath();
      return p;
    };
    const stitch = (d, color, width = 0.77, spacing = [1.5, 2.2]) => {
      c.save();
      c.setLineDash(spacing);
      ink(d, color, width);
      c.restore();
    };
    const cubic = (p, q, s, t, u) => {
      const j = 1 - u;
      const atAxis = axis => j * j * j * p[axis] + 3 * j * j * u * q[axis] +
        3 * j * u * u * s[axis] + u * u * u * t[axis];
      return [atAxis(0), atAxis(1)];
    };

    const roof = (u, v) => {
      const near = cubic([101, 40], [113, 52], [139, 157], [166, 188], v);
      const far = cubic([175, 26], [187, 43], [205, 117], [230, 150], v);
      const bow = 4 * u * (1 - u);
      const bulge = Math.sin(v * Math.PI);
      return [
        mix(near[0], far[0], u) + bow * bulge * (-1.3 + 1.7 * gust),
        mix(near[1], far[1], u) + bow * (-2.5 + 8.1 * v + bulge * 2.3 * gust)
      ];
    };
    const across = (u, v) => roof(v, u);
    const shell = band(roof, () => 0, () => 1);
    const side = path("M101 43 C128 36 160 30 175 28 C191 46 212 112 227 149 L222 174 C203 187 178 205 157 219 L148 211 C153 178 113 73 101 43 Z");
    const front = path("M101 40 C93 47 81 86 65 121 C55 147 43 169 32 181 Q35 184 40 183 L40 198 C70 207 94 211 120 216 Q143 221 157 219 L166 188 C148 163 137 131 123 93 C114 68 107 47 101 40 Z");
    const entry = path("M104 69 C109 69 117 87 123 108 C134 140 142 175 149 211 C131 215 91 207 57 198 C67 174 76 141 85 116 C93 92 98 77 104 69 Z");
    const outline = tone("#562f2c");
    const seam = tone("#fff1c2");

    c.save();
    c.lineJoin = "round";
    c.lineCap = "round";

    // The inner tent stays taut while the outer fly takes the wind.
    paint(side, grad(169, 113, 195, 215, cloth("#b27151"), cloth("#905137"), cloth("#533d37")), outline, 1.8);
    clipped(side, () => {
      paint("M152 179 C175 170 207 153 231 140 L226 157 C205 172 175 194 154 204 Z",
        grad(188, 161, 199, 185, "rgba(58,27,27,.72)", "rgba(84,41,34,.34)", "rgba(84,41,34,0)"));
      paint("M151 210 C174 205 199 187 225 169 L223 177 L157 223 Z",
        grad(169, 196, 185, 220, tone("#876347"), tone("#46473d"), tone("#323335")));
      paint("M195 165 Q185 184 179 204 Q186 199 191 198 C191 190 196 178 199 165 Z",
        grad(185, 173, 197, 200, "rgba(255,201,130,0)", "rgba(255,201,130,.23)", "rgba(129,68,46,0)"));
      ink("M155 212 C182 201 204 185 224 172", tone("#c29162"), 1.14);
      stitch("M155 215 C181 204 205 189 224 175", tone("#c8a27e"), 0.65);
      ink("M218 156 Q215 165 214 177 M194 176 Q189 185 185 196", "rgba(68,39,32,.37)", 0.95);
    });

    paint(front, grad(54, 86, 142, 204, cloth("#f4b477"), cloth("#d98651"), cloth("#ac583d"), cloth("#80513e")), outline, 1.85);
    clipped(front, () => {
      paint("M103 47 C83 97 63 143 42 181 L47 185 C64 166 78 139 87 116 L108 58 Z",
        grad(59, 113, 83, 119, "rgba(255,216,151,.34)", "rgba(255,216,151,0)"));
      paint("M35 184 Q67 189 89 215 L36 204 Z",
        grad(44, 181, 69, 211, "rgba(255,197,113,.25)", "rgba(90,47,40,.18)"));
      paint("M37 196 C62 200 92 209 120 213 Q143 217 158 215 L159 225 L33 208 Z", tone("#6b4b3a"));
      const fiber = new Path2D();
      for (let i = 0; i < 185; i++) {
        const x = 34 + hash(i * 4 + 734) * 128;
        const y = 55 + hash(i * 4 + 735) * 151;
        fiber.moveTo(x, y);
        fiber.lineTo(x + 0.65 + hash(i * 4 + 736), y + 0.26);
      }
      ink(fiber, rgba(255, 222, 170, 0.22 - night * 0.12), 0.52);
      ink("M44 190 Q59 182 68 164 M42 194 Q51 195 59 198 M146 204 Q154 201 157 190",
        "rgba(100,47,34,.40)", 1);
    });

    paint(shell, grad(141, 33, 185, 185,
      cloth("#ffdf9c"), cloth("#f9b16e"), cloth("#df7948"), cloth("#b85136"), cloth("#883b32")), outline, 1.8);
    clipped(shell, () => {
      const shine = glow(153, 61, 96, rgba(255, 230, 169, sun * (1 - night) * 0.39),
        rgba(255, 204, 136, sun * (1 - night) * 0.13), "rgba(255,204,136,0)");
      c.fillStyle = shine;
      c.fillRect(96, 23, 138, 175);

      // Broad creases share the cut of the fabric and narrow under tension.
      const folds = [
        [0.145, -0.053, 0.041, 0.27, 0.97],
        [0.330, 0.065, 0.051, 0.11, 0.86],
        [0.574, -0.031, 0.039, 0.21, 0.93],
        [0.752, 0.065, 0.047, 0.17, 1],
        [0.925, -0.035, 0.037, 0.07, 0.97]
      ];
      folds.forEach(([u, bend, width, start, end], i) => {
        const center = v => u + bend * Math.sin(Math.PI * v) + 0.015 * v * gust;
        const taper = v => Math.sin(Math.PI * clamp((v - start) / (end - start)));
        const back = v => center(v) - width * taper(v);
        const crest = v => center(v) + width * taper(v) * 0.75;
        paint(band(across, back, center, start, end, 22),
          grad(140, 60 + i * 4, 178, 180,
            "rgba(102,42,39,0)", rgba(111, 48, 34, 0.16 + 0.12 * rain),
            "rgba(79,35,35,.05)"));
        paint(band(across, center, crest, start, end, 22),
          grad(149, 63, 178, 170,
            rgba(255, 233, 177, 0.12 * (1 - night)),
            rgba(255, 205, 147, 0.23 - night * 0.13),
            "rgba(255,206,125,0)"));
      });

      paint(band(roof, u => 0.82 + 0.035 * Math.sin(u * tau), () => 1),
        grad(174, 145, 192, 182, "rgba(104,40,34,0)", "rgba(111,42,34,.21)", "rgba(77,33,34,.37)"));
      const warp = new Path2D();
      const weft = new Path2D();
      for (let i = 0; i < 340; i++) {
        const u = 0.017 + 0.969 * hash(i * 5 + 1);
        const v = 0.019 + 0.963 * hash(i * 5 + 2);
        const p = roof(u, v);
        const acrossThread = i % 3 !== 0;
        const length = 0.75 + hash(i * 5 + 3) * (acrossThread ? 2.5 : 1.85);
        const texture = acrossThread ? warp : weft;
        texture.moveTo(p[0], p[1]);
        texture.lineTo(p[0] + length * (acrossThread ? 1 : 0.29),
                       p[1] + length * (acrossThread ? -0.25 : 1));
      }
      ink(warp, rgba(255, 228, 176, 0.25 - 0.08 * rain - 0.11 * night), 0.53);
      ink(weft, rgba(91, 39, 34, 0.18 + age * 0.08), 0.57);

      const panelSeam = v => roof(0.542 + 0.026 * Math.sin(v * Math.PI), v);
      ink(trace(panelSeam), "rgba(118,54,38,.41)", 1.26);
      stitch(trace(v => roof(0.574 + 0.026 * Math.sin(v * Math.PI), v), 0.07, 0.96),
        rgba(255, 228, 179, 0.64 - night * 0.35), 0.69);
      const backSeam = v => roof(0.934 + Math.sin(Math.PI * v) * 0.022, v);
      ink(trace(backSeam, 0.05, 0.97), "rgba(125,54,36,.30)", 0.84);
      stitch(trace(v => roof(0.961, v), 0.12, 0.95), rgba(255, 220, 155, 0.48 - 0.22 * night), 0.65);

      // A small offcut of oat-colored sailcloth is sewn over the seam.
      const patch = roof(0.552, 0.52);
      at(patch[0], patch[1], -0.27, () => {
        c.transform(1, 0, 0.30, 0.95, 0, 0);
        paint("M-13 -9 L8 -12 Q10 -12 13 -8 L14 8 Q8 10 6 13 L-11 10 Q-13 5 -15 -7 Z",
          grad(-8, -11, 8, 12, cloth("#f1ce95"), cloth("#dca870"), cloth("#aa7352")), tone("#925037"), 0.95);
        paint("M-14 5 Q-1 0 13 3 L14 8 L6 12 L-11 10 Z", cloth("#c18b59"));
        ink("M-12 -7 Q-2 -8 9 -10 M-10 8 Q-4 7 4 10", rgba(255, 237, 183, 0.6 - night * 0.32), 0.75);
        stitch("M-11 -6 L8 -9 L11 -6 L11 7 L5 10 L-9 8 L-12 -5 Z",
          tone("#8b543d"), 0.73, [1.15, 1.8]);
        const patchWeave = new Path2D();
        for (let i = 0; i < 23; i++) {
          const x = -9 + 18 * hash(6401 + i * 2);
          const y = -6 + 13 * hash(6402 + i * 2);
          patchWeave.moveTo(x, y);
          patchWeave.lineTo(x + 1.7, y - 0.18);
        }
        ink(patchWeave, rgba(255, 247, 208, 0.40 - 0.22 * night), 0.55);
      });

      alpha(smooth(0.13, 0.65, age), () => {
        const rubbed = glow(134, 83, 28, "rgba(255,222,163,.28)", "rgba(238,196,144,.11)", "rgba(238,196,144,0)");
        paint("M100 47 C125 63 155 56 168 74 C175 92 158 101 150 117 L111 116 Z", rubbed);
        paint("M187 159 C190 153 196 150 204 148 L214 154 L211 163 Q197 169 191 172 Z",
          grad(188, 152, 210, 167, cloth("#c88b62"), cloth("#a0654c"), cloth("#a37057")));
        stitch("M190 159 Q199 152 210 153 L212 158 Q201 164 192 168Z", tone("#f0c292"), 0.72);
        ink("M193 158 L194 164 M198 155 L199 161 M203 153 L204 159", tone("#723f37"), 0.64);
      });
      alpha(smooth(0.55, 0.95, age), () => {
        const scars = new Path2D();
        for (let i = 0; i < 43; i++) {
          const u = 0.027 + 0.94 * hash(i * 3 + 2660);
          const v = 0.70 + 0.296 * hash(i * 3 + 2661);
          const p = roof(u, v);
          scars.moveTo(p[0], p[1]);
          scars.quadraticCurveTo(p[0] + 0.9, p[1] + 1.6, p[0] + 2.4, p[1] + 1.1);
        }
        ink(scars, rgba(253, 219, 176, 0.47 - night * 0.21), 0.64);
        paint("M124 78 C126 80 127 85 131 88 L129 94 Q126 90 123 86 Z", tone("#885041"));
        ink("M122 81 L128 80 M124 85 L130 84 M126 90 L132 88", tone("#e8c39b"), 0.83);
      });
    });

    const ridge = trace(u => roof(u, 0), 0, 1, 32);
    const ridgeLip = trace(u => {
      const p = roof(u, 0);
      return [p[0], p[1] + 1.35];
    }, 0.015, 0.988, 32);
    ink(ridgeLip, tone("#925438"), 3.05);
    ink(ridge, cloth("#ffe2a8"), 1.89);
    stitch(trace(u => roof(u, 0.043), 0.042, 0.98), tone("#f4cb91"), 0.71);

    // The drier inner canvas turns back under the curved edges of the fly.
    paint("M101 39 C95 42 82 82 66 117 C52 149 44 167 31 180 Q34 186 41 182 C54 161 66 133 76 109 C89 77 99 50 105 46 Z",
      grad(60, 72, 86, 154, cloth("#ffda99"), cloth("#eaa66b"), cloth("#c0754e")), outline, 1.15);
    ink("M101 42 C92 53 80 91 67 120 C55 149 44 172 34 180", cloth("#f6c288"), 1.34);
    stitch("M100 48 C89 71 84 95 68 128 Q53 163 42 176", tone("#8e4e36"), 0.68);
    const frontEdge = trace(v => roof(0, v));
    const frontEdging = trace(v => roof(0.034, v), 0.035, 0.986);
    ink(frontEdge, outline, 3.35);
    ink(frontEdging, cloth("#f6ad73"), 2.36);
    stitch(trace(v => roof(0.064, v), 0.10, 0.97), tone("#fed199"), 0.76);
    const gutter = trace(u => roof(u, 1), 0, 1, 34);
    ink(gutter, tone("#63382e"), 4.3);
    ink(trace(u => roof(u, 0.984), 0.017, 0.995), cloth("#e99062"), 2.15);
    stitch(trace(u => roof(u, 0.961), 0.035, 0.995), seam, 0.62, [1.2, 2]);

    const droplet = (x, y, size, opacity, angle = 0) => {
      if (opacity < 0.006) return;
      at(x, y, angle, () => {
        c.scale(size, size);
        paint("M0 -2.7 C0.6 -1.55 1.55 -0.13 1.46 0.86 C1.41 2.0 0.32 2.48 -0.56 2.17 C-2.15 1.62 -1.49 -0.03 0 -2.7 Z",
          grad(-0.9, -2, 1.5, 2, rgba(183, 224, 228, opacity * 0.34),
            rgba(82, 123, 137, opacity * 0.36), rgba(230, 251, 248, opacity * 0.78)),
          rgba(51, 71, 88, opacity * 0.68), 0.37);
        ink("M-0.51 0.56 Q-0.76 1.24 -0.07 1.58", rgba(255, 252, 228, opacity * 0.9), 0.53);
      });
    };

    if (rain > 0.005) {
      alpha(rain, () => {
        clipped(shell, () => {
          paint(band(roof, u => 0.81 + 0.014 * Math.sin(tau * u * 2), u => 0.976 - 0.012 * Math.cos(tau * u)),
            grad(173, 137, 199, 178, "rgba(168,214,216,0)", "rgba(188,220,222,.20)", "rgba(209,231,223,0)"));
          for (let i = 0; i < 15; i++) {
            const f = fract(turn * (2 + i % 2) + hash(372 + i));
            const u = 0.06 + 0.875 * hash(510 + i);
            const v = 0.14 + 0.84 * f * f;
            const p = roof(u, v);
            const aDrop = smooth(0, 0.13, f) * (1 - smooth(0.87, 1, f));
            ink(trace(w => roof(u - 0.009 * (1 - w), v - (0.03 + 0.025 * f) * (1 - w)), 0, 1, 6),
              rgba(212, 236, 230, aDrop * 0.33), 0.8);
            droplet(p[0], p[1], 0.52 + 0.29 * f, aDrop * 0.83, -0.34);
          }
        });
        for (let i = 0; i < 6; i++) {
          const u = 0.11 + 0.141 * i;
          const p = roof(u, 1);
          const f = fract(turn * 3 + hash(262 + i));
          const fall = smooth(0.50, 1, f);
          droplet(p[0] + fall * 2.0 * wind, p[1] + 2 + 19 * fall * fall,
            0.34 + 0.44 * smooth(0, 0.57, f), 0.8 * (1 - smooth(0.74, 1, f)));
        }
      });
    }

    if (snow > 0.005) {
      const snowyRoof = (u, v) => {
        const p = roof(u, v);
        return [p[0] - 1.05 * snow * (1 - v), p[1] - 3.9 * snow * Math.max(0, 1 - v * 3.9)];
      };
      const snowline = u => snow * (
        0.22 + 0.037 * Math.sin(tau * u * 2.3 + 0.4) + 0.029 * Math.sin(tau * u * 5.7) +
        0.011 * Math.cos(tau * u * 12.2) + 0.035 * Math.sin(Math.PI * u)
      );
      alpha(smooth(0, 0.72, snow), () => {
        paint(band(snowyRoof, u => -0.017 * Math.sin(Math.PI * u), snowline, 0.007, 0.999, 64),
          grad(139, 24, 152, 71, tone("#fff9ed"), tone("#edf2ed"), tone("#c9dfdf"), tone("#829eab")),
          tone("#bdcecc"), 0.72);
        ink(trace(u => snowyRoof(u, snowline(u) * 0.83), 0.04, 0.965, 64),
          rgba(252, 255, 243, 0.77 - night * 0.52), 0.94);
        ink(trace(u => snowyRoof(u, snowline(u) * 0.25), 0.068, 0.91, 44),
          rgba(255, 251, 230, 0.74 - night * 0.49), 1.0);
        paint(band(roof, u => 0.98 - snow * (0.05 + 0.026 * Math.sin(u * 57)), () => 0.987, 0.59, 0.947, 36),
          grad(190, 158, 204, 176, tone("#fff6e8"), tone("#a4bfca")));
        const crystals = new Path2D();
        for (let i = 0; i < 39; i++) {
          const u = 0.025 + hash(i * 2 + 932) * 0.94;
          const p = snowyRoof(u, snowline(u) * (0.23 + 0.45 * hash(i * 2 + 933)));
          crystals.moveTo(p[0], p[1]);
          crystals.lineTo(p[0] + 0.46, p[1] - 0.12);
        }
        ink(crystals, rgba(255, 255, 247, 0.67 - night * 0.36), 0.7);
      });
    }

    // A sewn-in ridge sleeve carries both the fly and the draw cord.
    paint("M95 43 Q96 37 100 37 Q104 37 108 42 L109 49 Q104 51 101 48 L94 51 Q91 47 95 43 Z",
      grad(95, 39, 106, 50, tone("#bd8654"), tone("#875540"), tone("#533630")), outline, 1);
    ink("M95 45 Q99 40 105 43", tone("#e8b781"), 0.85);
    stitch("M95 48 Q99 44 106 46", tone("#ddad83"), 0.64, [0.8, 1.25]);
    oval(100.7, 46.7, 1.5, 1.45, tone("#473333"), tone("#daae74"), 0.65);

    paint(entry, grad(88, 74, 122, 213, "#53332f", "#3e2928", "#29252c"), tone("#875037"), 5.2);
    clipped(entry, () => {
      paint("M107 73 C100 99 94 136 92 172 L55 199 L61 157 L90 89 Z",
        grad(57, 125, 97, 138, "#79503c", "#5a3832", "#3b292b"));
      paint("M118 90 C116 119 121 147 135 180 L150 217 L151 146 Z",
        grad(111, 100, 149, 193, "#684039", "#412d31", "#312731"));
      paint("M53 200 L89 173 Q105 166 125 170 L154 211 L119 219 Z",
        grad(105, 170, 99, 214, "#764f3d", "#95674b", "#4a3631"));
      const warmWall = glow(101, 123, 62, rgba(255, 171, 81, 0.19 + lamp * 0.59),
        rgba(245, 126, 57, 0.08 + lamp * 0.27), "rgba(239,111,48,0)");
      c.fillStyle = warmWall;
      c.fillRect(53, 67, 101, 150);
      ink("M103 80 C97 119 94 148 91 176 M91 176 Q78 184 65 195 M122 125 Q125 152 133 171",
        "rgba(230,165,111,.22)", 0.85);
      stitch("M104 81 C98 118 95 141 93 169",
        rgba(243, 188, 122, lamp * 0.34), 0.69, [1.3, 2.0]);

      // The foot of the quilt holds its place under the threshold.
      c.save();
      c.translate(104, 207);
      c.scale(1 + weight * 0.022,
        1 - weight * 0.041 + weight * 0.018 * Math.sin(beat * 2 - 0.5));
      c.translate(-104, -207);
      paint("M74 203 C79 195 83 180 90 163 C94 152 111 148 123 154 C131 157 135 179 139 194 C143 204 140 212 134 215 C117 221 92 214 74 203 Z",
        "#3b3029");
      paint("M93 158 C94 150 103 146 116 148 C121 148 125 151 125 156 L122 169 Q112 173 93 168 Q89 165 93 158 Z",
        grad(97, 147, 118, 169, "#f5d298", "#dfaf79", "#a76e56"), "#744738", 1.2);
      paint("M95 157 Q102 152 117 151 Q122 150 123 155 C113 154 103 160 95 157 Z",
        rgba(255, 228, 181, 0.5 + lamp * 0.3));
      ink("M95 161 Q98 160 99 156 M117 155 Q120 156 120 158", "#b78364", 0.76);

      const quilt = path("M91 169 C93 163 98 161 103 165 Q113 170 123 163 C128 164 130 171 132 179 C134 189 140 199 136 207 C134 214 124 215 111 214 C97 213 82 208 78 202 C75 197 83 185 87 176 Z");
      paint(quilt, grad(98, 169, 113, 215, tone("#7da88c"), tone("#487e72"),
        tone("#326359"), tone("#293f44")), "#283c39", 1.32);
      clipped(quilt, () => {
        paint("M88 177 C98 184 118 186 131 174 L135 186 Q104 197 81 186 Z",
          grad(103, 177, 105, 191, "rgba(21,53,50,.48)", "rgba(220,236,177,.15)", "rgba(228,220,149,0)"));
        paint("M78 194 Q100 210 132 193 L138 203 Q123 216 76 204 Z",
          grad(100, 192, 107, 208, "rgba(26,57,54,.56)", "rgba(35,77,67,0)", "rgba(171,208,167,.19)"));
        paint("M91 169 C94 167 99 170 101 174 Q99 183 91 190 Q85 198 86 207 L77 202 Z",
          grad(79, 181, 98, 189, "rgba(175,208,163,.24)", "rgba(100,177,155,.12)", "rgba(255,235,172,0)"));
        ink("M86 177 C99 182 116 186 132 177 M80 190 C93 200 119 202 135 189 M79 201 C91 211 123 216 137 204",
          "#30524d", 1.3);
        ink("M89 176 Q108 182 127 178 M84 190 Q103 198 124 193 M83 201 Q100 209 118 207",
          rgba(225, 231, 169, 0.26 + 0.22 * lamp), 0.81);
        stitch("M84 192 Q107 205 132 192 M85 205 Q105 215 129 208",
          rgba(221, 227, 190, 0.43 + 0.17 * lamp), 0.68, [0.95, 1.8]);
        const bagLight = glow(104, 167, 37, rgba(255, 190, 103, lamp * 0.57),
          rgba(255, 175, 76, lamp * 0.14), "rgba(255,175,76,0)");
        c.fillStyle = bagLight;
        c.fillRect(76, 161, 64, 54);
      });
      paint("M91 169 Q90 162 98 161 C105 164 109 166 122 161 Q128 161 129 167 C119 172 103 176 91 169 Z",
        grad(108, 161, 109, 175, "#ffe1a1", "#cea773", "#926e51"), "#786949", 0.96);
      ink("M94 167 Q105 172 122 165", rgba(255, 225, 158, 0.65 + lamp * 0.22), 0.95);
      ink("M131 180 Q132 190 135 198", "#a6b382", 1.0);
      oval(131.9, 186, 1.2, 1.9, tone("#765539"), "#c0af7b", 0.6, -0.26);
      c.restore();

      const lanternAngle = gust * 0.115 + (service - weight) * 0.3 +
        weight * Math.sin(beat * 3 - 1.4) * 0.045;
      at(99.3, 86, lanternAngle, () => {
        ink("M0 0 Q-1 9 0 20", "#55362f", 1.3);
        ink("M0.38 1 Q-0.2 11 0.35 19", rgba(247, 186, 107, 0.41 + lamp * 0.27), 0.62);
        const halo = glow(0, 30, 30, rgba(255, 187, 91, 0.29 + lamp * 0.39),
          rgba(251, 148, 66, 0.06 + lamp * 0.15), "rgba(251,148,66,0)");
        oval(0, 30, 30, 30, halo);
        paint("M-2 23 C-4 18 4 18 2 23 Z", null, "#764430", 1.05);
        paint("M-4 23 Q0 20 4 23 L5 26 L-5 26 Z", grad(-5, 23, 4, 26, "#986341", "#deab69", "#724932"), "#603c2e", 0.88);
        paint("M-4.6 26 C-6.6 30 -6.2 35 -3.6 38 Q0 40 3.6 38 C6.2 35 6.6 30 4.6 26 Z",
          glow(0.6, 32.5, 8.5, "#fff2bc", rgba(255, 199, 109, 0.85 + lamp * 0.15), "#c77643"),
          "#78492f", 1);
        paint("M-0.3 36 C-3.6 35 -1.4 32 0.25 30.2 C0.23 32.1 2.65 32.8 2.1 34.8 Q1.5 36.4 -0.3 36 Z", "#fff5d4");
        ink("M-2.5 27 Q-3.8 32 -2.5 37 M2.55 27 Q4 32 2.7 37", "#b57848", 0.8);
        paint("M-4.5 37.7 Q0 39.1 4.5 37.7 L4 40 Q0 41.5 -4 40 Z", grad(-4, 37, 2, 41, "#d5a273", "#855638", "#56332d"), "#69412e", 0.76);
        ink("M-4.1 25.9 Q0 27 4.1 25.9", "#f8ce8b", 0.82);
      });
    });
    ink("M104 69 C97 76 92 95 85 116 C76 141 65 177 57 198",
      grad(85, 73, 73, 202, cloth("#f4c98f"), tone("#dc9563"), tone("#b57653")), 2.6);
    stitch("M101 72 C93 88 87 113 79 136 Q71 165 59 195", tone("#f8c590"), 0.68);
    ink("M105 71 C113 79 119 97 123 109 Q140 160 149 210", tone("#a7654a"), 2.55);

    // The door peels back into gathered folds at the upper attachment.
    const flutter = draft * (Math.sin(beat * 5 - 1.0) * 1.75 + Math.sin(beat * 8 + 0.5) * 0.8);
    const flap = (u, v) => {
      const outer = cubic([104, 67], [122, 81], [140, 140], [151, 184], v);
      const free = cubic([104, 67],
        [102 + 12 * lift, 88 - 4.5 * lift],
        [94 + 26 * lift + flutter * 0.5, 132 - 25 * lift],
        [102 + 33 * lift + flutter, 173 - 40 * lift + 1.6 * flutter], v);
      const swell = 4 * u * (1 - u);
      return [
        mix(free[0], outer[0], u) - 2.2 * swell * v + gust * swell * v * 1.5,
        mix(free[1], outer[1], u) + (4.8 - 7.6 * lift + flutter) * swell * v * v
      ];
    };
    const flapAcross = (v, u) => flap(u, v);
    const curtain = band(flapAcross, () => 0, () => 1);
    clipped(entry, () => {
      c.save();
      c.translate(-3.3 - 2.4 * lift, 4.0);
      paint(curtain, "rgba(42,23,23,.32)");
      c.restore();
    });
    paint(curtain, grad(104, 80, 147, 172, cloth("#ffca83"), cloth("#ed9d58"),
      cloth("#c56743"), cloth("#8b4836")), tone("#864934"), 1.25);
    clipped(curtain, () => {
      for (let i = 0; i < 4; i++) {
        const edge = v => 0.17 + i * 0.205 - (0.059 + lift * 0.025) * Math.sin((v + i * 0.08) * Math.PI);
        const span = v => (0.073 - 0.018 * lift) * (0.23 + 0.77 * v);
        paint(band(flapAcross, edge, v => edge(v) + span(v), 0.14 + i * 0.045, 1, 19),
          grad(113, 84, 129, 178, "rgba(92,39,29,0)", rgba(98, 46, 35, 0.30 + 0.08 * lift), "rgba(73,33,30,.15)"));
        ink(trace(v => flap(edge(v) - 0.035, v), 0.21 + i * 0.063, 0.97, 17),
          rgba(255, 221, 153, 0.36 - 0.15 * night + lamp * 0.12), 0.93);
      }
      const fine = new Path2D();
      for (let i = 0; i < 90; i++) {
        const u = hash(7770 + i * 2);
        const v = 0.24 + 0.74 * hash(7771 + i * 2);
        const p = flap(u, v);
        fine.moveTo(p[0], p[1]);
        fine.lineTo(p[0] + 0.92, p[1] + 0.25);
      }
      ink(fine, rgba(255, 229, 178, 0.27 - night * 0.12), 0.52);
      const bounce = glow(105, 130, 38, rgba(255, 173, 75, lamp * night * 0.49),
        rgba(255, 163, 64, lamp * night * 0.14), "rgba(255,163,64,0)");
      c.fillStyle = bounce;
      c.fillRect(92, 87, 62, 98);
    });
    ink(trace(v => flap(0, v)), grad(105, 77, 117, 174,
      cloth("#ffda9a"), tone("#ffd493"), tone("#cc8156")), 1.72);
    ink(trace(u => flap(u, 1)), tone("#773d33"), 2.13);
    ink(trace(u => flap(u, 0.984)), cloth("#dfa06d"), 0.92);
    stitch(trace(v => flap(0.091, v), 0.2, 0.98), tone("#ffe0a3"), 0.67, [1.1, 1.6]);

    const freeEnd = flap(0.06, 0.986);
    const tieBend = 1.7 * gust + 3.4 * (service - weight);
    at(freeEnd[0], freeEnd[1], -0.15 + 0.36 * lift + gust * 0.18, () => {
      paint("M-1 -2 Q1 -2.8 3 -1 L4 5 Q1 7 -1 4 Z",
        grad(-1, -2, 3, 5, tone("#cb9760"), tone("#825740")), tone("#704334"), 0.72);
      ink(`M1.1 4 Q${-1.6 + tieBend} 8 ${0.7 + tieBend} 10 Q${3.7 + tieBend} 10 2.4 4`,
        tone("#6a4134"), 1.45);
      ink(`M1 5 Q${-0.5 + tieBend} 7 ${1 + tieBend} 9`, tone("#e1b988"), 0.68);
    });
    paint("M144 172 Q151 170 155 174 L155 182 L147 183 Z",
      grad(145, 171, 153, 183, tone("#ae7854"), tone("#70493a")), tone("#714538"), 0.91);
    ink("M146 175 Q150 175 153 177 M147 180 L153 179", tone("#d4a477"), 0.72);
    oval(151.8, 177.3, 1.3, 1.29, tone("#c89c63"), tone("#674133"), 0.7);
    const cord = new Path2D();
    cord.moveTo(freeEnd[0] + 2, freeEnd[1] + 1);
    cord.quadraticCurveTo(mix(freeEnd[0], 151.8, 0.58),
      mix(freeEnd[1], 177.3, 0.63) + 2.2 + gust * 1.15, 151.8, 177.3);
    ink(cord, tone("#774c38"), 1.08);
    ink(cord, rgba(255, 215, 156, 0.38 - night * 0.17), 0.44);

    paint("M40 197 C64 202 90 209 117 213 C132 215 147 217 157 215 L157 220 C145 225 129 223 115 220 C85 217 62 209 40 204 Z",
      grad(89, 201, 87, 222, tone("#b48b62"), tone("#836246"), tone("#553e37")), outline, 1.05);
    ink("M42 198 C62 202 92 210 117 214 Q142 220 156 216",
      grad(41, 197, 146, 217, tone("#b99065"), rgba(224, 174, 114, 0.58 + night * lamp * 0.2), tone("#a47856")), 1.15);
    stitch("M44 202 Q76 212 113 218 Q139 224 153 220", tone("#d3a77c"), 0.66);
    paint("M150 211 Q155 211 160 207 L159 218 Q156 222 151 221 Z",
      grad(154, 209, 156, 222, tone("#957052"), tone("#634837")), outline, 0.82);
    ink("M154 213 L153 218", tone("#d0a279"), 0.66);

    const guy = (x0, y0, x1, y1, sag) => {
      const rope = new Path2D();
      rope.moveTo(x0, y0);
      rope.quadraticCurveTo(mix(x0, x1, 0.55) + sag, mix(y0, y1, 0.57) + 1.1, x1, y1);
      ink(rope, tone("#554336"), 2.14);
      ink(rope, grad(x0, y0, x1, y1, tone("#f2c894"), tone("#b89168"), tone("#e1ba8f")), 1.27);
      stitch(rope, tone("#8a6a53"), 0.57, [0.9, 2.8]);
      oval(x0, y0, 2.05, 1.55, tone("#bb8a5c"), tone("#563830"), 0.92, -0.43);
      ink(`M${x0 - 0.7} ${y0 - 0.3} l1.15 0.45`, tone("#f6cea0"), 0.63);
      at(x1, y1, x1 < x0 ? -0.36 : 0.38, () => {
        paint("M-2 -3.1 Q0.6 -4.8 2.8 -2.8 L1.55 6.4 Q0.8 7.4 -0.85 6.2 Z",
          grad(-2, 0, 3, 1, tone("#59453b"), tone("#d49a68"), tone("#79543d")), tone("#534039"), 0.82);
        paint("M-2.8 -3.25 Q0.1 -4.9 3.1 -3.4 L2.65 -1.75 Q-0.4 -2.55 -2.7 -1.75 Z",
          tone("#b68b64"), tone("#644a3d"), 0.72);
        ink("M-1.65 0 Q0.55 1.1 2 0.35 M-1.4 1.25 Q0.65 2.25 1.8 1.55", tone("#e8c994"), 0.83);
        ink("M-0.3 2.6 L0.4 5.4", tone("#e5ac7e"), 0.62);
      });
    };
    guy(53, 145, 18.5, 211, 1.75 + gust * 3.12);
    const anchor = roof(0.957, 1);
    guy(anchor[0], anchor[1] + 0.9, 239.3, 207.5, -0.9 + gust * 2.4);

    // Rain fills the swallow's hollow back until it tips and empties its beak.
    const perch = roof(0.712, 1);
    const sip = fract(turn * 3 + 0.19);
    const tipping = smooth(0.24, 0.64, sip) * (1 - smooth(0.71, 0.98, sip));
    const birdAngle = -0.12 + rain * tipping * 0.31 + gust * 0.09 + (greeting - service) * 0.072;
    const birdX = perch[0] + 0.8;
    const birdY = perch[1] + 6.8;
    at(perch[0], perch[1], -0.2, () => {
      paint("M-5 -5 Q-2 -7 2 -6 L4 1 L2 7 L-3 6 Z",
        grad(-4, -6, 4, 7, tone("#a86746"), tone("#dcab73"), tone("#624738")), tone("#634139"), 0.88);
      oval(-1.5, -2.7, 1.08, 0.98, tone("#e0b077"), tone("#866042"), 0.55);
      ink("M-3.2 -0.5 L-2 3.7", tone("#f0bd80"), 0.7);
    });
    at(birdX, birdY, birdAngle, () => {
      const bird = path("M-16 -3 Q-11 -3 -6 -2 C-5 -6 -9 -10 -12 -13 C-8 -14 -3 -12 0 -8 Q3 -5 4 -4 C7 -7 11 -7 13.4 -3.6 L18.2 -1.8 L14.5 0 C12 5 7 7.5 1 7.4 Q-5 7.4 -9 3.5 L-18.7 4.4 L-14.2 0 Z");
      paint(bird, grad(-6, -13, 5, 8, tone("#b5cfad"), tone("#79a28c"),
        tone("#467d71"), tone("#2b514d")), tone("#37463f"), 1.12);
      paint("M-10 -11.8 C-4 -10 -3 -6 0 -4 C-3 -3 -6 -4 -8 -6.5 Z",
        grad(-10, -12, -1, -3, tone("#c9d8aa"), tone("#68937e")));
      paint("M-7.7 2.2 C-3.4 3 0 5.5 6 4.1 Q10.5 3.7 13.3 1 C10.7 6.1 6.6 7.2 1.5 7.1 Q-4 7.3 -7.7 2.2 Z",
        grad(-4, 1, 7, 7, tone("#54887a"), tone("#315854"), tone("#55483e")));
      paint("M13.3 -3.5 L18.2 -1.8 L13.7 -0.2 L12.7 -1.6Z",
        grad(13, -3, 16, 0, tone("#debd81"), tone("#9f7252")), tone("#765b44"), 0.65);
      ink("M-14.5 -2.1 Q-7.1 -0.6 -3.9 -1.5 M-15.8 3.4 L-9.7 1.8 M-5 -9 Q-2 -6 0.2 -5",
        tone("#b6c6a2"), 0.75);
      ink("M-4.6 -0.5 Q-0.1 3.2 4.4 2.3 M-5.6 0.7 Q-2 3.3 1.6 3.7", tone("#365d55"), 0.72);
      oval(9.75, -2.95, 1.65, 1.45, tone("#b0ba92"));
      oval(10.08, -2.96, 0.85, 0.91, tone("#293b38"));
      oval(10.29, -3.24, 0.32, 0.32, tone("#f9e7b2"));
      oval(0, 0, 1.65, 1.51, tone("#b98c61"), tone("#567363"), 0.69);
      ink("M-0.66 -0.25 L0.58 0.31", tone("#6d5b44"), 0.62);
      alpha(smooth(0.25, 0.95, age), () => {
        ink("M-10 -11 L-7.7 -9.8 M-8.7 3.1 L-5.4 4.5 M5.8 5.9 L7.6 5.3",
          tone("#bd855b"), 1.03);
        ink("M-6.7 3.8 L-5.6 4.3 M7.1 -5.2 L8.4 -5.4", tone("#d9b480"), 0.63);
      });
      if (rain > 0.005) {
        ink("M-6.1 -2.5 Q-1.2 -4.4 2.6 -2.9", rgba(219, 247, 235, rain * 0.74), 0.83);
      }
    });
    if (rain > 0.005) {
      const f = smooth(0.65, 1, sip);
      const tipX = birdX + 17.6 * Math.cos(birdAngle) + 1.55 * Math.sin(birdAngle);
      const tipY = birdY + 17.6 * Math.sin(birdAngle) - 1.55 * Math.cos(birdAngle);
      droplet(perch[0] - 3, perch[1] - 4 + 11 * smooth(0.06, 0.34, sip) ** 2,
        0.67, rain * smooth(0.04, 0.14, sip) * (1 - smooth(0.31, 0.39, sip)));
      droplet(tipX + f * wind * 2.4, tipY + 1.7 + 24 * f * f,
        0.88, rain * smooth(0.56, 0.68, sip) * (1 - smooth(0.87, 1, sip)));
    }

    // The straw hat leans into the dry side of the doorway.
    clipped(front, () => {
      paint("M42 183 Q52 174 61 181 L68 208 Q50 212 41 202 Z",
        glow(50, 194, 23, "rgba(65,38,32,.65)", "rgba(79,43,31,.29)", "rgba(79,43,31,0)"));
      if (night > 0.005) {
        clipped("M48 180 Q54 176 61 183 L76 198 L66 205 L49 198 Z", () => {
          c.fillStyle = glow(70, 196, 29, rgba(255, 167, 74, night * lamp * 0.47),
            "rgba(255,166,74,0)");
          c.fillRect(42, 173, 40, 37);
        });
      }
    });
    at(53, 201, -0.32, () => {
      const brim = path("M-22 4 C-22 -0.2 -13 -4.4 -1 -4.7 C11 -5.2 22 -2.6 23 2.5 C25 7.9 18 12.4 7.8 13.6 C0.8 14.3 -4.4 16 -12.5 13.7 C-18 12.1 -23 8.9 -22 4 Z");
      paint(brim, grad(-13, -4, 9, 15, tone("#b9874e"), tone("#f4cb81"),
        tone("#c29458"), tone("#947045")), tone("#6b4d37"), 1.22);
      clipped(brim, () => {
        for (let i = 0; i < 5; i++) {
          const spread = 21.9 - i * 2.1;
          const wave = t => [
            Math.cos(t) * spread,
            (8.2 - i * 0.82) * Math.sin(t) + 4.2 + 0.75 * Math.sin(3 * t)
          ];
          ink(trace(wave, 0.06, 6.25, 44), tone(i % 2 ? "#edc684" : "#ab7c4d"), 0.62);
        }
        const plait = new Path2D();
        for (let i = 0; i < 68; i++) {
          const t = hash(i * 4 + 1971) * tau;
          const q = 0.55 + hash(i * 4 + 1972) * 0.45;
          const x = Math.cos(t) * q * 21;
          const y = 4 + Math.sin(t) * q * 8.25;
          plait.moveTo(x, y);
          plait.lineTo(x + 0.7 + Math.cos(t) * 0.6, y + 0.86);
        }
        ink(plait, rgba(102, 68, 46, 0.43 - night * 0.10), 0.47);
      });
      const crown = path("M-12.7 3.1 C-11.6 -1 -11.5 -8.3 -9.7 -12.2 C-8.1 -16 -3.2 -17.1 0.8 -15.8 C4.6 -17 10.4 -15.7 11.5 -12.1 C13.2 -7.6 12 -2.4 13.3 1.8 C12.4 6.7 -8.4 7.6 -12.7 3.1 Z");
      paint(crown, grad(-9, -10, 13, 4, tone("#e5ae6a"), tone("#fbda92"),
        tone("#d0a062"), tone("#976e46")), tone("#87603e"), 1.04);
      clipped(crown, () => {
        for (let i = 0; i < 8; i++) {
          const y = -14 + i * 2.6;
          ink(`M-12.8 ${y} Q-1 ${y + 4.8 - i * 0.2} 13 ${y - 0.65}`,
            tone(i % 2 ? "#f5ca83" : "#ae8153"), 0.63);
        }
        paint("M-13 -2.3 Q-2 2 13 -3.3 L14.5 2.8 Q0 8 -14 4.4 Z",
          grad(-9, -4, 8, 6, tone("#547c69"), tone("#689582"), tone("#365b54")), tone("#526250"), 0.81);
        stitch("M-12 -0.1 Q-1 3.7 12 -1.05", tone("#c6bf90"), 0.65, [0.85, 1.42]);
      });
      paint("M8.3 1.2 Q13.6 -2.9 15.2 0 Q14.6 2.15 11.8 2.9 L16.1 5.4 L13.9 6.7 L8.5 3.1 Z",
        grad(9, 0, 16, 7, tone("#86a48c"), tone("#456b59")), tone("#45614e"), 0.7);
      oval(9.15, 2.1, 1.4, 1.66, tone("#a2ac7c"), tone("#486756"), 0.66, 0.21);
      ink("M-9.3 12.4 Q-1 14.1 8.8 11.6 M-20 4.1 Q-19 1.7 -14.8 0.6",
        tone("#f0ca87"), 0.8);
      if (rain > 0.25) {
        droplet(-18.8, 3.4, 0.53, rain * 0.7, 0.24);
        droplet(-14.4, 10.1, 0.40, rain * 0.59, 0.24);
      }
    });

    c.restore();
  }
});
