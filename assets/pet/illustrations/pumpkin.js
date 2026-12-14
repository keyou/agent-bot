Kaka.define({
  type: "plant",
  name: "南瓜",
  use: "plant",

  draw(c, env = {}, r = {}, a) {
    const tau = Math.PI * 2;
    const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
    const unit = value => Math.max(0, Math.min(1, value));
    const lerp = (from, to, amount) => from + (to - from) * amount;
    const smooth = (from, to, value) => {
      const u = unit((value - from) / (to - from));
      return u * u * (3 - 2 * u);
    };

    const stage = r.stage || "fruit";
    const action = r.action || "idle";
    const phase = unit(finite(r.phase, stage === "fruit" ? 1 : 0));
    const growth = unit(finite(r.growth, 1));
    const clock = finite(r.time, 0);
    const t = clock % (tau * 100);
    const wind = unit(finite(env.wind, 0));
    const night = Boolean(env.night);
    const snow = Boolean(env.snow || env.sky === "snow");
    const rain = !snow && Boolean(env.rain || env.sky === "rain");
    const sun = !night && Boolean(env.sun || env.sky === "sun") && !rain && !snow;
    const attention = env.hover ? 1 : env.kakaPresent
      ? 1 - smooth(28, 135, finite(env.kakaDistance, Math.abs(finite(env.kakaDx, 135))))
      : 0;
    const lean = (2 * unit(0.5 + finite(env.kakaDx, 0) * (r.facing === -1 ? -1 : 1) / 180) - 1) * attention;

    let gesture = phase;
    if (a && a.state && Number.isFinite(r.time)) {
      const key = stage + "/" + action;
      let record = a.state.pumpkinGesture;
      if (!record || record.key !== key || clock < record.last) {
        record = { key, start: clock, last: clock };
        a.state.pumpkinGesture = record;
      }
      record.last = clock;
      gesture = unit((clock - record.start) / (action === "drop" ? 1.55 : 1.35));
    }

    const bloomPulse = action === "bloom" ? Math.sin(Math.PI * smooth(0, 1, gesture)) : 0;
    const wilt = stage === "wilt" ? smooth(0, 1, phase) * 0.88 : stage === "fall" ? 0.88 : 0;
    const fruitCanDrop = stage === "fruit" || stage === "wilt" || stage === "fall";
    const drop = stage === "fall" ? Math.max(phase, action === "drop" ? gesture : 0)
      : fruitCanDrop && action === "drop" ? gesture : 0;
    const release = smooth(0.20, 0.29, drop);
    const collapse = stage === "fall" ? smooth(0.16, 0.94, drop) : 0;
    const press = smooth(0.02, 0.17, drop) * (1 - smooth(0.17, 0.27, drop));
    const recoilTime = smooth(0.23, 0.92, drop);
    const recoil = Math.sin(recoilTime * tau * 1.5) * (1 - recoilTime) ** 2;
    const sway = Math.sin(t * 1.35) * (1 + 2.9 * wind)
      + Math.sin(t * 2.65 + 0.8) * 1.3 * wind;
    const sag = 3 * Number(night) + 3.5 * Number(rain) + 5 * Number(snow);

    function mix(from, to, amount) {
      const first = Number.parseInt(from.slice(1), 16);
      const second = Number.parseInt(to.slice(1), 16);
      const channel = shift => Math.round(lerp((first >> shift) & 255, (second >> shift) & 255, amount));
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    function tint(color) {
      if (night) return mix(color, "#343049", 0.25);
      if (rain) return mix(color, "#4a5148", 0.11);
      if (snow) return mix(color, "#8e9290", 0.10);
      if (env.sky === "cloud") return mix(color, "#766c72", 0.075);
      return color;
    }

    function leafColor(fresh, old) {
      const amount = unit(wilt * 0.66 + collapse * 0.27);
      if (night) {
        const shaded = rgbHex(fresh, old, amount);
        return mix(shaded, "#343049", 0.25);
      }
      return tint(rgbHex(fresh, old, amount));
    }

    function rgbHex(from, to, amount) {
      const first = Number.parseInt(from.slice(1), 16);
      const second = Number.parseInt(to.slice(1), 16);
      const channel = shift => Math.round(lerp((first >> shift) & 255, (second >> shift) & 255, amount));
      return "#" + ((channel(16) << 16) | (channel(8) << 8) | channel(0)).toString(16).padStart(6, "0");
    }

    function linear(x0, y0, x1, y1, ...colors) {
      const result = c.createLinearGradient(x0, y0, x1, y1);
      colors.forEach((color, index) => result.addColorStop(index / (colors.length - 1), color));
      return result;
    }

    function radial(x, y, radius, ...colors) {
      const result = c.createRadialGradient(x, y, 0, x, y, radius);
      colors.forEach((color, index) => result.addColorStop(index / (colors.length - 1), color));
      return result;
    }

    function paint(shape, fill, edge, width = 1) {
      const path = typeof shape === "string" ? new Path2D(shape) : shape;
      if (fill) {
        c.fillStyle = fill;
        c.fill(path);
      }
      if (edge) {
        c.strokeStyle = edge;
        c.lineWidth = width;
        c.stroke(path);
      }
      return path;
    }

    function line(shape, color, width) {
      paint(shape, null, color, width);
    }

    function oval(x, y, rx, ry, angle, fill, edge, width) {
      const path = new Path2D();
      path.ellipse(x, y, rx, ry, angle, 0, tau);
      paint(path, fill, edge, width);
    }

    function at(x, y, angle, sx, sy, draw) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(sx, sy);
      draw();
      c.restore();
    }

    function vine(path, width) {
      line(path, leafColor("#394723", "#68522f"), width + 3.2);
      line(path, linear(73, 136, 194, 221,
        leafColor("#a9bc58", "#b7a268"),
        leafColor("#789243", "#95844c"),
        leafColor("#556832", "#75613d")), width);
      c.save();
      c.translate(-0.7, -0.85);
      line(path, "rgba(238,244,170,0.31)", Math.max(1.1, width * 0.22));
      c.restore();
    }

    function bead(x, y, size, tilt) {
      at(x, y, tilt, size, size, () => {
        oval(0.1, 0.8, 3.7, 4.3, 0,
          "rgba(60,61,31,0.18)");
        oval(0, 0, 3.35, 3.9, 0, linear(-2, -4, 2, 4,
          "rgba(242,255,250,0.77)", "rgba(153,216,204,0.17)",
          "rgba(219,250,225,0.66)"), "rgba(61,102,85,0.44)", 0.85);
        oval(-1.15, -1.55, 1.05, 0.72, -0.46, "rgba(255,255,245,0.87)");
      });
    }

    function leaf(x, y, angle, sx, sy, kind, cap) {
      at(x, y, angle, sx, sy, () => {
        const bright = kind === 0 ? "#d2df80" : kind === 1 ? "#b5ce65" : "#ccda74";
        const middle = kind === 1 ? "#83a348" : "#9db555";
        const edge = leafColor("#384922", "#654d30");
        const path = paint(`
          M 0 0 C -8 6 -22 4 -28 -5 C -34 -14 -29 -20 -28 -24
          C -37 -28 -40 -38 -35 -43 C -29 -49 -21 -45 -17 -47
          C -16 -55 -11 -65 -4 -70 Q 0 -73 4 -69
          C 12 -63 17 -54 18 -47 C 24 -49 32 -50 36 -44
          C 41 -37 36 -30 29 -24 C 34 -18 33 -10 27 -4
          C 20 3 11 5 0 0 Z`,
        linear(-25, -62, 26, 5, leafColor(bright, "#d2b67e"), leafColor(middle, "#aa8e53"),
          leafColor("#587739", "#79613c")));

        c.save();
        c.clip(path);
        paint(`
          M -42 -39 C -24 -35 -13 -25 0 0
          C 11 1 26 -7 31 -17 C 36 -12 35 2 28 7
          L -36 10 Z`,
        linear(-24, -35, 20, 4, "rgba(105,120,59,0.02)",
          "rgba(69,83,34,0.22)", "rgba(66,52,41,0.26)"));
        paint(`
          M 0 0 C -6 -19 -6 -39 -4 -68
          C 2 -53 9 -47 22 -45 C 12 -36 4 -19 0 0 Z`,
        linear(-7, -62, 5, -8, "rgba(255,250,178,0.37)", "rgba(239,247,157,0.03)"));
        line(`
          M -30 -37 C -22 -38 -10 -30 -3 -23
          M -3 -29 C 3 -38 15 -43 25 -42
          M -2 -14 Q 8 -21 19 -20`,
        leafColor("#aebe69", "#baa06c"), 2.0);
        line("M 0 -1 C -4 -19 -3 -39 -4 -61",
          linear(0, 0, -4, -61, leafColor("#657e39", "#826237"), leafColor("#e0e89b", "#e6c894")), 2.75);
        line(`
          M -33 -36 Q -35 -42 -28 -44 Q -23 -45 -19 -44
          M -13 -51 Q -11 -59 -5 -65`,
        sun ? "rgba(255,251,196,0.79)" : "rgba(241,244,178,0.57)", 1.85);
        line("M 7 0 Q 21 1 28 -9", "rgba(199,209,136,0.43)", 1.65);
        c.restore();

        line(path, edge, 4.1);

        if (snow && cap) {
          paint(`
            M -12 -58 C -10 -64 -6 -70 -1 -70
            C 5 -71 9 -65 13 -60 C 15 -57 13 -54 9 -55
            C 5 -56 4 -59 1 -58 C -3 -57 -5 -54 -10 -54 Q -13 -55 -12 -58 Z`,
          linear(-5, -70, 4, -53, tint("#fffdf0"), tint("#e0e8dc"), tint("#b9c8bc")),
          tint("#7c896e"), 1.4);
        }
        if (rain && cap) {
          bead(-3.5, -30 + 12 * (0.5 + 0.5 * Math.sin(t * 0.95 + kind)), 0.85, 0.08);
        }
      });
    }

    function roots(x, y, reach) {
      at(x, y, 0, reach, reach, () => {
        const edge = tint("#745a3c");
        const flesh = linear(-15, -6, 9, 14, tint("#f6dda7"), tint("#dec292"), tint("#ae875f"));
        const main = "M 1 -6 C -4 0 3 4 -1 9 Q -3 12 -6 13";
        const forks = `
          M -1 4 Q -7 2 -11 6 Q -14 8 -18 7
          M 0 7 Q 6 4 9 7 Q 12 10 16 8`;
        line(forks, edge, 3.8);
        line(forks, flesh, 2.05);
        line(main, edge, 5.3);
        line(main, flesh, 3.25);
      });
    }

    function seed(x, y, rock, opacity) {
      c.save();
      c.globalAlpha *= opacity;
      at(x, y, rock, 1, 1, () => {
        paint(`
          M -1 -16 C 7 -17 13 -9 12 -1 C 11 8 5 14 -1 13
          C -8 12 -13 4 -12 -4 C -12 -11 -7 -15 -1 -16 Z`,
        linear(-9, -12, 10, 12, tint("#fff1cc"), tint("#e9ce95"), tint("#b98c58")),
        tint("#795638"), 3.2);
        paint(`
          M -2 -12 C 4 -14 8 -8 8 -2 C 7 5 3 9 -1 11
          C -6 7 -8 2 -7 -4 Q -7 -10 -2 -12 Z`,
        linear(-7, -11, 8, 9, tint("#fff8da"), tint("#ead3a7"), tint("#d3ae76")));
        line("M -9 -4 Q -10 3 -5 8", "rgba(255,249,216,0.60)", 1.45);
      });
      c.restore();
    }

    function cotyledon(x, y, angle, sx, sy) {
      at(x, y, angle, sx, sy, () => {
        paint(`
          M 0 0 C -9 -5 -16 -19 -12 -31 C -9 -40 0 -44 8 -39
          C 17 -33 16 -17 10 -9 Q 6 -3 0 0 Z`,
        linear(-12, -36, 12, -5, tint("#e3e58e"), tint("#b3c764"), tint("#6f9142")),
        tint("#49592a"), 3.7);
        line("M 1 -3 Q -2 -19 2 -32", "rgba(238,245,160,0.62)", 2);
        line("M -9 -29 Q -7 -35 -2 -38", "rgba(255,252,198,0.69)", 1.65);
      });
    }

    function youngPlant() {
      const stretch = smooth(0, 1, phase);
      roots(105, 209, 0.63 + 0.43 * (stage === "root" ? stretch : 1));
      if (stage === "root") {
        seed(104, 201 - 2 * stretch, -0.44 - 0.12 * stretch, 1);
        if (stretch > 0) {
          c.save();
          c.globalAlpha *= stretch;
          cotyledon(100, 192, -0.57 + sway * 0.015, 0.26, 0.19 + 0.32 * stretch);
          c.restore();
        }
        return;
      }

      const x = 105 + 1.5 * sway - 4 * stretch;
      const y = 190 - 33 * stretch + sag * 0.5;
      const opening = 0.49 + 0.41 * stretch + 0.09 * bloomPulse;
      vine(`M 105 210 C 104 202 ${x - 6} ${y + 10} ${x} ${y}`, 6.1);
      if (stretch > 0.25) {
        const size = 0.15 + 0.43 * smooth(0.25, 1, stretch);
        leaf(x + 1, y + 2, -0.21 + sway * 0.018, size, size, 1, false);
      }
      cotyledon(x, y + 2, 0.63 + 0.43 * opening + 0.025 * sway, 0.69, opening);
      cotyledon(x - 1, y + 3, -0.65 - 0.50 * opening + 0.018 * sway, 0.82, opening * 1.02);
      seed(102, 204, -0.67, 1 - smooth(0.08, 0.75, phase));
    }

    function blossom(x, y) {
      const open = unit(0.37 + 0.63 * smooth(0, 0.83, phase) + 0.22 * bloomPulse
        - 0.17 * Number(night) - 0.12 * Number(rain) - 0.19 * Number(snow)
        + 0.06 * Number(sun) + 0.06 * attention);
      const sx = 0.50 + 0.49 * open;
      const sy = 0.67 + 0.30 * open;
      at(x, y, 0.10 + 0.013 * sway + 0.09 * Number(rain), sx, sy, () => {
        c.translate(0, -20);
        paint(`
          M -22 11 Q -17 31 -2 30 Q 14 31 23 13
          Q 10 21 7 13 Q 0 20 -6 13 Q -16 20 -22 11 Z`,
        linear(-13, 13, 12, 30, tint("#a4b552"), tint("#577439")),
        tint("#4e5c2b"), 3.2);
        const petal = paint(`
          M -11 -13 C -17 -22 -13 -35 -5 -39 C 5 -44 14 -35 17 -28
          Q 20 -22 18 -14 C 24 -21 39 -25 45 -17 C 52 -9 48 2 40 7
          Q 36 11 27 12 C 33 19 32 29 24 33 C 15 37 6 30 1 23
          C -4 31 -15 37 -22 32 C -30 28 -31 20 -25 13
          C -36 14 -46 10 -48 0 C -50 -9 -42 -16 -34 -17
          Q -23 -19 -17 -13 Q -14 -11 -11 -13 Z`,
        linear(-24, -35, 22, 32, tint("#ffed99"), tint("#ffcc48"), tint("#ef9a27")));
        c.save();
        c.clip(petal);
        oval(0, 1, 34, 28, 0, radial(-1, 0, 34,
          "rgba(169,78,20,0.68)", "rgba(238,132,22,0.36)", "rgba(249,172,40,0)"));
        paint(`
          M -26 14 C -18 10 -11 14 -1 22 C 4 15 17 9 30 13
          C 37 22 30 34 20 37 L -22 38 Q -35 31 -26 14 Z`,
        linear(-16, 13, 16, 36, tint("#ffcf4f"), tint("#ffbf39"), tint("#e78e24")));
        line(`
          M -34 -12 Q -41 -11 -44 -5
          M -8 -32 Q -3 -39 4 -35
          M 24 -15 Q 35 -21 41 -16
          M -24 21 Q -24 28 -17 29`,
        "rgba(255,248,191,0.69)", 2.2);
        line(`
          M -29 -7 Q -21 -7 -11 1
          M 3 -26 Q 8 -17 4 -10
          M 32 -7 Q 22 -8 12 1
          M 18 23 Q 12 15 7 13`,
        "rgba(255,231,123,0.51)", 2.0);
        c.restore();
        line(petal, tint("#8a5021"), 4);
        oval(-0.4, 7.5, 12, 5.1, -0.03, "rgba(139,66,21,0.33)");
        paint(`
          M -7 6 C -10 3 -8 -1 -5 -3 Q -2 -7 2 -4
          Q 8 -5 10 0 Q 12 5 6 8 Q -1 11 -7 6 Z`,
        linear(-5, -5, 6, 8, tint("#fff3a0"), tint("#ffd458"), tint("#e99a2d")),
        tint("#a66321"), 1.7);
        line("M -5 1 Q -3 -2 1 -2", "rgba(255,251,190,0.88)", 1.75);
      });
    }

    function pumpkin(sx, sy, angle, lift, roll, ripe, detached) {
      const bottom = [
        [-71, -23, -61, -12, -49, -10],
        [-44, -5, -36, -4, -29, -6],
        [-22, -1, -12, 0, -5, -2],
        [1, 0.4, 16, 0.4, 24, -3],
        [34, -1, 45, -5, 51, -12],
        [63, -16, 70, -29, 68, -45]
      ];
      const sin = Math.sin(angle);
      const cos = Math.cos(angle);
      let support = -Infinity;
      let lastX = -69;
      let lastY = -45;
      let lowerEdge = "";
      for (const [x1, y1, x2, y2, x3, y3] of bottom) {
        lowerEdge += ` C ${x1} ${y1} ${x2} ${y2} ${x3} ${y3}`;
        for (let step = 0; step <= 8; step += 1) {
          const u = step / 8;
          const v = 1 - u;
          const px = v ** 3 * lastX + 3 * v * v * u * x1 + 3 * v * u * u * x2 + u ** 3 * x3;
          const py = v ** 3 * lastY + 3 * v * v * u * y1 + 3 * v * u * u * y2 + u ** 3 * y3;
          support = Math.max(support, px * sx * sin + py * sy * cos);
        }
        lastX = x3;
        lastY = y3;
      }

      const x = 147 + 13.5 * roll;
      const y = 224 - 2.15 * Math.max(sx, sy) - support - lift;
      const skin = (gold, orange) => tint(rgbHex(gold, orange, ripe));
      const edge = skin("#78501f", "#78391f");

      at(x, y, angle, sx, sy, () => {
        const shell = paint(`
          M -8 -76 C -18 -84 -32 -84 -42 -76 C -55 -78 -67 -63 -69 -45
          ${lowerEdge}
          C 67 -62 57 -75 44 -76 C 35 -83 23 -85 13 -78
          C 7 -83 -2 -81 -8 -76 Z`,
        linear(-61, -73, 58, -13, skin("#eeb345", "#ffac46"),
          skin("#d88a27", "#e47928"), skin("#a66530", "#ae4a24")));
        c.save();
        c.clip(shell);
        paint(`
          M -9 -69 C -22 -81 -39 -78 -49 -65
          C -59 -51 -61 -31 -51 -16 C -45 -7 -37 -4 -29 -6
          C -14 -5 -11 -23 -10 -40 C -8 -55 -6 -62 -9 -69 Z`,
        linear(-47, -66, -17, -9, skin("#f8cf67", "#ffc361"),
          skin("#eaae3a", "#f69430"), skin("#bd752d", "#c55a25")));
        paint(`
          M -9 -69 C 6 -81 28 -81 42 -68
          C 52 -60 57 -43 53 -28 C 49 -13 40 -4 24 -3
          C 8 0 2 -15 -1 -28 C -5 -43 -10 -59 -9 -69 Z`,
        linear(8, -69, 52, -19, skin("#f2c35c", "#ffba55"),
          skin("#de9e34", "#f28a2b"), skin("#b26f2e", "#bf5123")));
        paint(`
          M -9 -69 C -23 -70 -33 -54 -34 -39
          C -36 -24 -34 -12 -27 -6 C -21 -1 -13 0 -5 -2
          C 2 0.3 15 0 24 -3 C 31 -10 34 -23 32 -37
          C 30 -54 17 -71 4 -72 Q -3 -73 -9 -69 Z`,
        linear(-27, -64, 24, -6, skin("#ffdb83", "#ffd079"),
          skin("#f2b84b", "#ffaa42"), skin("#d18a31", "#e97528")));
        line("M -32 -52 C -39 -39 -38 -19 -28 -10",
          linear(-34, -52, -29, -8, "rgba(120,62,24,0)", "rgba(146,69,23,0.32)",
            "rgba(136,61,29,0.10)"), 2.25);
        line("M 30 -48 C 37 -33 36 -17 27 -9",
          linear(29, -50, 29, -8, "rgba(119,61,25,0)", "rgba(135,59,24,0.39)",
            "rgba(119,53,32,0.17)"), 2.15);
        paint(`
          M -34 -12 Q -12 -1 7 -5 Q 33 -4 57 -21
          L 64 -4 L -50 5 Z`,
        linear(4, -20, 5, 3, "rgba(112,50,38,0)", "rgba(116,54,43,0.25)"));
        oval(-8, -72, 34, 17, 0, radial(-8, -72, 30,
          "rgba(119,65,29,0.49)", "rgba(157,81,26,0.20)", "rgba(157,81,26,0)"));
        paint(`
          M -28 -44 C -25 -54 -18 -61 -10 -63
          C -13 -59 -18 -54 -20 -47 Q -23 -40 -27 -40 Q -29 -41 -28 -44 Z`,
        linear(-23, -61, -23, -39, sun ? "rgba(255,244,191,0.86)" : "rgba(255,237,179,0.68)",
          "rgba(255,231,163,0.16)"));
        line("M -59 -52 Q -56 -64 -48 -69", "rgba(255,220,152,0.62)", 2.0);
        line("M 42 -10 Q 55 -14 61 -27",
          linear(41, -10, 61, -27, "rgba(255,176,104,0)", "rgba(255,187,124,0.60)"), 2.15);
        c.restore();
        line(shell, edge, 4.3);

        if (snow) {
          paint(`
            M -58 -66 Q -51 -76 -41 -79 C -34 -83 -24 -82 -19 -78
            Q -16 -74 -22 -73 C -27 -73 -30 -77 -34 -73
            C -39 -68 -43 -72 -46 -69 Q -54 -63 -58 -66 Z`,
          linear(-49, -80, -33, -67, tint("#fffceb"), tint("#e9ece0"), tint("#c0cbbf")),
          tint("#a09074"), 1.45);
        }

        oval(-8, -69, 12.2, 4.4, -0.09, linear(-14, -72, -3, -65,
          skin("#815627", "#8e4926"), skin("#b57834", "#c26b2b")), edge, 1.75);
        line("M -17 -67 Q -7 -63 2 -68", "rgba(255,197,109,0.60)", 1.6);

        if (detached > 0) {
          c.save();
          c.globalAlpha *= detached;
          paint(`
            M -15 -70 C -18 -77 -17 -85 -11 -91
            Q -6 -92 -1 -88 L -2 -84 C -7 -80 -6 -74 0 -70
            Q -6 -65 -15 -70 Z`,
          linear(-15, -90, 0, -69, tint("#b6bc71"), tint("#819047"), tint("#57612e")),
          tint("#4b4e2a"), 2.8);
          paint("M -11 -91 Q -5 -92 -1 -88 Q -3 -85 -8 -86 Q -12 -87 -11 -91 Z",
            linear(-10, -91, -4, -86, tint("#efe0ab"), tint("#baa76c")), tint("#6e633a"), 1.3);
          line("M -13 -86 Q -16 -78 -12 -73", "rgba(237,239,166,0.62)", 1.55);
          c.restore();
        }

        if (rain) bead(-42 + 1.3 * Math.sin(t * 1.2), -56 + 2 * Math.sin(t * 1.2), 0.87, -0.29);
      });

      return {
        x: x - 8 * sx * cos + 70 * sy * sin,
        y: y - 8 * sx * sin - 70 * sy * cos
      };
    }

    function fruitStem(node, socket, weight, opacity) {
      const high = node.y - 6 - 23 * weight;
      const hookX = socket.x + 5 + 7 * weight;
      const hookY = socket.y - 13 - 19 * weight;
      c.save();
      c.globalAlpha *= opacity;
      paint(`
        M ${node.x - 3} ${node.y + 1}
        C ${node.x - 2} ${high - 6} ${hookX + 10} ${hookY - 10} ${socket.x + 6} ${socket.y - 0.2}
        Q ${socket.x + 1} ${socket.y + 4} ${socket.x - 5} ${socket.y + 0.5}
        C ${hookX + 1} ${hookY + 2} ${node.x + 8} ${high + 4} ${node.x + 3} ${node.y + 2}
        Q ${node.x} ${node.y + 4} ${node.x - 3} ${node.y + 1} Z`,
      linear(node.x + 3, hookY - 3, socket.x + 11, socket.y + 5,
        leafColor("#bec975", "#b9a56d"), leafColor("#859a49", "#968449"),
        leafColor("#5a6c34", "#705c36")), leafColor("#455028", "#634d2f"), 2.9);
      line(`
        M ${node.x + 2} ${node.y - 3}
        C ${node.x + 4} ${high - 2} ${hookX + 6} ${hookY - 4} ${socket.x + 4} ${socket.y - 10}`,
      "rgba(235,242,162,0.56)", 1.65);
      c.restore();
    }

    function maturePlant() {
      const left = {
        x: 79 + sway + 4 * lean + 5 * wilt + 6 * collapse,
        y: 148 + sag + 11 * wilt + 18 * collapse + 3 * press - 3 * recoil
      };
      const right = {
        x: 177 - 0.65 * sway + 4 * lean + 2 * collapse,
        y: 151 + 0.82 * sag + 9 * wilt + 23 * collapse + 2.5 * press - 4 * recoil
      };
      const low = { x: 81 + 0.46 * sway, y: 195 + 3 * wilt + 1.5 * collapse };
      const node = {
        x: 111 + 0.43 * sway + 4 * collapse,
        y: 152 + 0.52 * sag + 10 * wilt + 23 * collapse + 6 * press - 6 * recoil
      };
      const curlY = 174 + sag * 0.45 + 8 * wilt + 18 * collapse;

      roots(94, 211, 0.85);
      vine(`M 94 213 C 107 212 101 184 108 171 Q 114 161 ${node.x} ${node.y}`, 9.4);
      vine(`
        M 104 190 C 104 173 ${left.x + 15} ${left.y + 14} ${left.x} ${left.y}
        M 100 203 Q 92 199 ${low.x} ${low.y}`, 6.6);
      vine(`
        M 100 209 C 119 211 130 192 146 185 Q 160 ${curlY + 5} 174 ${curlY}
        M 145 185 Q 155 ${right.y + 9} ${right.x} ${right.y}`, 7.35);

      at(174, curlY, 0.035 * sway - 0.13 * attention + 0.17 * recoil,
        0.98 + 0.042 * sway + 0.09 * attention - 0.16 * press, 1 - 0.14 * collapse, () => {
        const curve = `
          M 0 0 C 13 -1 24 12 37 8 C 50 4 58 -6 52 -15
          C 47 -23 35 -20 33 -13 C 31 -7 37 -2 43 -5 Q 48 -8 44 -11`;
        vine(curve, 4.1);
      });

      leaf(right.x, right.y, 0.59 - 0.023 * sway + 0.37 * wilt + 0.34 * collapse,
        0.74 - 0.10 * collapse, 0.78 - 0.12 * wilt, 1, true);
      leaf(left.x, left.y, -0.54 + 0.018 * sway - 0.38 * wilt - 0.34 * collapse + 0.05 * lean,
        0.97 - 0.17 * collapse, 0.99 - 0.12 * wilt + 0.026 * bloomPulse, 0, true);
      leaf(low.x, low.y, -1.35 - 0.014 * sway - 0.10 * wilt,
        0.47, 0.81 - 0.09 * collapse, 2, false);

      if (stage === "flower") {
        const bx = 151 + 0.56 * sway + 3 * lean;
        const by = 173 + 0.65 * sag + 1.6 * Math.sin(t * 1.35 + 1.5);
        vine(`M ${node.x} ${node.y} C 125 ${node.y - 7} ${bx - 11} ${by + 7} ${bx} ${by}`, 7);
        blossom(bx, by);
        return;
      }

      if (release > 0) {
        c.save();
        c.globalAlpha *= release;
        vine(`M ${node.x} ${node.y} Q ${node.x + 1} ${node.y - 13} ${node.x + 12} ${node.y - 15}`, 5.5);
        c.restore();
      }

      const ripe = stage === "fruit" ? smooth(0, 0.89, phase) : 1;
      const size = (0.69 + 0.31 * ripe) * (0.92 + 0.08 * growth);
      const roll = smooth(0.24, 0.93, drop);
      const firstHop = Math.sin(Math.PI * unit((drop - 0.24) / 0.25));
      const lastHop = Math.sin(Math.PI * unit((drop - 0.52) / 0.18));
      const squash = 0.041 * press + 0.075 * Math.sin(Math.PI * smooth(0.47, 0.57, drop));
      const socket = pumpkin(size * (1 + squash * 0.80), size * (1 - squash),
        0.14 * roll + 0.11 * firstHop - 0.025 * lastHop,
        6.7 * firstHop + 1.6 * lastHop, roll, ripe, release);

      if (release < 1) fruitStem(node, socket, 0.23 + 0.77 * ripe + 0.13 * press, 1 - release);
    }

    c.save();
    c.lineJoin = "round";
    c.lineCap = "round";
    if (stage === "root" || stage === "sprout") youngPlant();
    else maturePlant();
    c.restore();
  }
});
