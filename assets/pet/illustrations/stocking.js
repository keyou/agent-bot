Kaka.define({
  type: "object",
  name: "心愿长袜",
  use: "harvest",

  draw(c, env = {}, r = {}, a) {
    const number = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
    const unit = value => Math.max(0, Math.min(1, number(value)));
    const fract = value => value - Math.floor(value);
    const smooth = (lo, hi, value) => {
      const f = unit((value - lo) / (hi - lo));
      return f * f * (3 - 2 * f);
    };
    const time = number(r.time);
    const duration = 1.54;
    const gathering = r.action === "use";
    let phase = gathering ? fract(time / duration) : 0;

    if (!Number.isFinite(r.time)) {
      phase = gathering ? unit(r.phase) : 0;
    } else if (a && a.state) {
      let motion = a.state.wishStockingMotion;
      if (!motion || time < motion.last) {
        motion = { start: time, until: time, active: false, last: time };
        a.state.wishStockingMotion = motion;
      }
      if (gathering && !motion.active && time >= motion.until) {
        motion.start = time;
      }
      if (!gathering && motion.active) {
        const cycles = Math.ceil((time - motion.start) / duration);
        motion.until = motion.start + cycles * duration;
      }
      motion.active = gathering;
      motion.last = time;
      if (gathering || time < motion.until) {
        phase = fract((time - motion.start) / duration);
      }
    }

    const rain = Boolean(env.rain || env.sky === "rain");
    const snow = Boolean(env.snow || env.sky === "snow");
    const hour = number(env.hour, 12);
    const night = typeof env.night === "boolean" ? env.night : hour >= 20 || hour < 6;
    const sunny = !night && !rain && !snow && (env.sun || env.sky === "sun");
    const wind = unit(env.wind);
    const cold = 1 - smooth(-9, 12, number(env.temperature, 10));
    const wear = unit((r.stage === "worn" ? 0.76 : r.stage === "used" ? 0.34 : 0) + 0.24 * unit(r.wear));
    const distance = number(env.kakaDistance, Math.hypot(number(env.kakaDx, 160), number(env.kakaDy)));
    const attention = Math.max(env.hover ? 0.8 : 0, env.kakaPresent ? 1 - smooth(36, 116, distance) : 0);
    const pulse = (on, peak, hold, off) => smooth(on, peak, phase) * (1 - smooth(hold, off, phase));
    const tuck = pulse(0, 0.11, 0.13, 0.28);
    const descent = unit((phase - 0.49) / 0.28);
    const reveal = smooth(0.12, 0.38, phase) * (1 - descent * descent);
    const catchGift = pulse(0.66, 0.78, 0.79, 0.91);
    const rebound = pulse(0.79, 0.88, 0.90, 1);
    const breeze = (Math.sin(time * 1.85) + 0.28 * Math.sin(time * 3.4)) *
      (0.54 + 1.5 * wind) * (1 - 0.44 * cold - (rain ? 0.15 : 0));
    const shift = breeze + 1.35 * attention - 1.6 * tuck + 1.9 * reveal - 1.15 * catchGift;
    const drop = 0.43 * Math.sin(time * 2.5) + 1.6 * wear + (rain ? 1.3 : 0) + (snow ? 0.7 : 0) +
      6 * tuck - 3.9 * reveal + 7.7 * catchGift - 2.7 * rebound - 1.25 * unit(r.hop);
    const spread = 0.033 * tuck + 0.057 * catchGift - 0.024 * reveal + 0.013 * attention;
    const compression = -0.043 * tuck - 0.065 * catchGift + 0.022 * reveal;
    const heel = 1.6 * tuck + 3.8 * catchGift;

    function mix(from, to, weight) {
      const first = parseInt(from.slice(1), 16);
      const second = parseInt(to.slice(1), 16);
      const channel = shift => {
        const x = (first >> shift) & 255;
        const y = (second >> shift) & 255;
        return Math.round(x + (y - x) * weight);
      };
      return `rgb(${channel(16)}, ${channel(8)}, ${channel(0)})`;
    }

    const darkness = (night ? 0.18 : 0) + (rain ? 0.07 : 0);
    const tone = hex => mix(hex, "#553a50", darkness);
    const berry = hex => mix(hex, "#654050", darkness + 0.09 * wear);
    const path = shape => typeof shape === "string" ? new Path2D(shape) : shape;

    function fillGradient(gradient, stops) {
      for (const [offset, color] of stops) gradient.addColorStop(offset, color);
      return gradient;
    }

    function linear(x1, y1, x2, y2, stops) {
      return fillGradient(c.createLinearGradient(x1, y1, x2, y2), stops);
    }

    function radial(x, y, radius, stops) {
      return fillGradient(c.createRadialGradient(x, y, 0, x, y, radius), stops);
    }

    function paint(shape, fill, stroke, width = 1) {
      const outline = path(shape);
      if (fill) {
        c.fillStyle = fill;
        c.fill(outline);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(outline);
      }
    }

    function clip(shape, draw) {
      c.save();
      c.clip(path(shape));
      draw();
      c.restore();
    }

    function ellipse(x, y, rx, ry, rotation, fill, stroke, width) {
      const shape = new Path2D();
      shape.ellipse(x, y, rx, ry, rotation, 0, 2 * Math.PI);
      paint(shape, fill, stroke, width);
    }

    function upper(x, y, share = 1) {
      return `${x + share * (shift + (x - 103) * spread)} ${y + share * (drop + (y - 101) * compression)}`;
    }

    const stocking = new Path2D(`
      M ${upper(58, 97)}
      C ${upper(81, 92)} ${upper(129, 93)} ${upper(149, 100)}
      C ${upper(151, 115, 0.97)} ${upper(145, 133, 0.52)} ${upper(150, 144, 0.28)}
      C 154 ${154 - 1.7 * reveal} 164 ${157 - 1.3 * reveal} 177 153
      C 193 149 208 150 218 162
      C 229 175 226 195 211 208
      C 196 220 167 221.75 142 221.75
      C 120 221.75 103 220.5 87 221
      C ${65 - heel} 221.6 ${51 - heel} 215 ${47 - heel} 201
      C ${43 - heel} 187 50 173 ${upper(55, 156, 0.22)}
      C ${upper(59, 142, 0.40)} ${upper(56, 123, 0.77)} ${upper(54, 108, 0.96)}
      Q ${upper(53, 101)} ${upper(58, 97)} Z
    `);
    const toeSeam = "M 179 151 C 164 159 156 175 153 191 C 151 205 155 216 162 225";
    const toe = new Path2D(`${toeSeam} L 238 231 L 239 141 Z`);
    const back = new Path2D(`
      M 46 73 C 47 62 67 55 100 55
      C 128 54 154 60 160 71 C 167 84 151 94 119 98
      C 83 102 45 92 46 73 Z
    `);
    const opening = new Path2D(`
      M 55 73 C 61 65 82 62 103 62
      C 124 62 146 64 152 72 C 157 81 141 87 117 90
      C 91 93 62 87 56 81 Q 52 77 55 73 Z
    `);
    const lip = "M 46 73 C 48 82 68 88 94 89 C 123 90 150 85 160 73";
    const cuffSides = `
      C 163 81 162 97 157 105 C 148 118 120 122 91 120
      C 63 118 47 111 44 100 C 42 91 44 80 46 73
    `;
    const cuff = new Path2D(`${lip} ${cuffSides} Z`);
    const cavityOcclusion = new Path2D(`
      M 0 0 H 256 V 73 H 160
      C 150 85 123 90 94 89 C 68 88 48 82 46 73 H 0 Z
    `);

    function knitStitch(x, y, angle) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      paint("M -4.4 -5 C -4.3 -1 -1.9 1 0 4 C 1.6 0.4 3.9 -1.8 4.2 -6", null,
        "rgba(95, 22, 57, 0.27)", 3.5);
      paint("M -4.8 -5.6 C -4.3 -2.7 -2.6 -0.8 -1.1 0.9 M 0.4 1.5 Q 2.7 -1.3 3.1 -5.2", null,
        "rgba(255, 172, 174, 0.40)", 1.65);
      c.restore();
    }

    function snowflake() {
      c.save();
      c.transform(0.97, 0.064, -0.093, 0.99, 102 + shift * 0.34, 162 + drop * 0.35);
      const thread = new Path2D();
      for (let spoke = 0; spoke < 6; spoke++) {
        const angle = spoke * Math.PI / 3;
        const dx = Math.sin(angle);
        const dy = -Math.cos(angle);
        thread.moveTo(0, 0);
        thread.lineTo(dx * 22.6, dy * 22.6);
        thread.moveTo(dx * 16.1 + dy * 5.4, dy * 16.1 - dx * 5.4);
        thread.lineTo(dx * 10.9, dy * 10.9);
        thread.lineTo(dx * 16.1 - dy * 5.4, dy * 16.1 + dx * 5.4);
      }
      c.translate(0.5, 1.05);
      paint(thread, null, "rgba(105, 26, 57, 0.60)", 5.6);
      c.translate(-0.5, -1.05);
      paint(thread, null, linear(-14, -19, 17, 22, [
        [0, tone("#fff6df")], [0.55, tone("#f7e0cf")], [1, tone("#e7b9bc")]
      ]), 3.8);
      ellipse(-0.35, -0.45, 2.35, 2.15, 0, tone("#ffead6"));
      c.restore();
    }

    function wetBead(x, y, amount) {
      c.save();
      c.globalAlpha *= amount;
      ellipse(x, y + 0.55, 1.85, 2.65, -0.22, "rgba(91, 45, 64, 0.25)");
      ellipse(x - 0.35, y, 1.65, 2.3, -0.22, radial(x - 1, y - 1, 4, [
        [0, "rgba(252, 255, 255, 0.87)"],
        [0.56, "rgba(197, 230, 225, 0.31)"],
        [1, "rgba(111, 169, 166, 0.42)"]
      ]));
      c.restore();
    }

    function candyCane() {
      c.save();
      c.translate(135, 79);
      c.rotate(0.023 * breeze - 0.055 * tuck + 0.123 * reveal - 0.097 * catchGift + 0.045 * rebound);
      const cane = new Path2D(`
        M -11 20 C -7 7 0 -13 4 -32 C 6 -40 3 -45 -2 -45
        C -7 -45 -10 -41 -12 -36 C -14 -31 -22 -32 -26 -36
        C -29 -39 -27 -43 -25 -47 C -20 -56 -12 -61 -1 -61
        C 15 -61 25 -47 21 -30 C 17 -12 11 9 5 25
        Q 3 30 -4 29 Q -13 27 -11 20 Z
      `);
      paint(cane, linear(-21, -58, 24, -17, [
        [0, tone("#fff9e8")], [0.53, tone("#fff1d9")],
        [0.86, tone("#e8c6b8")], [1, tone("#c39096")]
      ]));
      clip(cane, () => {
        const stripes = linear(-26, -49, 24, -11, [
          [0, berry("#f57082")], [0.52, berry("#d93759")],
          [0.82, berry("#b32449")], [1, berry("#932146")]
        ]);
        for (let y = -67; y < 24; y += 17) {
          paint(`
            M -33 ${y + 11} C -17 ${y + 6} 5 ${y + 9} 28 ${y - 4}
            L 29 ${y + 4} C 9 ${y + 17} -12 ${y + 15} -33 ${y + 20} Z
          `, stripes);
        }
        paint("M -21 -43 C -16 -53 -8 -57 1 -56 C 8 -55 13 -51 15 -44", null,
          "rgba(255, 249, 232, 0.68)", 2.2);
        paint("M 11 -32 C 7 -15 2 3 -3 17", null, "rgba(255, 243, 226, 0.46)", 1.9);
        paint("M 19 -30 C 15 -12 10 1 7 9", null, "rgba(249, 188, 181, 0.45)", 1.35);
      });
      paint(cane, null, tone("#713847"), 3.85);
      c.restore();
    }

    function present() {
      c.save();
      c.translate(96 + 5 * reveal - 2 * catchGift, 145 - 68 * reveal + 1.5 * tuck);
      c.rotate(-0.128 * reveal + 0.33 * descent * reveal);
      const box = new Path2D(`
        M -26 -28 Q -26 -32 -22 -34 L -4 -42 Q -1 -44 3 -43
        L 24 -37 Q 28 -36 28 -32 L 28 -6 Q 28 -3 25 -1
        L 11 7 Q 8 9 4 8 L -22 1 Q -26 0 -26 -5 Z
      `);
      paint(box, linear(-27, -33, 14, 9, [
        [0, tone("#90b96f")], [0.48, tone("#5b9768")], [1, tone("#3a6a56")]
      ]));
      const ribbon = linear(-18, -43, 23, 8, [
        [0, tone("#fff0af")], [0.48, tone("#efb85c")], [1, tone("#b77b47")]
      ]);
      clip(box, () => {
        paint("M -29 -31 L -4 -45 L 30 -38 L 29 -34 L 8 -24 Z",
          linear(-20, -44, 19, -24, [[0, tone("#c6d797")], [1, tone("#82ae76")]]));
        paint("M 8 -24 L 29 -34 L 31 0 L 8 11 Z",
          linear(12, -34, 30, 5, [[0, tone("#5b956b")], [1, tone("#305948")]]));
        paint("M -25 -31 L 6 -24.3 Q 8 -23.7 10 -24.7 L 27 -33 M 8 -24 L 8 8", null,
          tone("#3c6c57"), 1.9);
        paint(`M -14 -29 L -7 -27.4 L -7 7 L -14 4 Z
          M -14 -29 L -7 -27.4 L 16 -40 L 8 -42 Z
          M -16 -38 L -10 -41 L 24 -32 L 18 -29 Z
          M 18 -29 L 24 -32 L 24 1 L 18 5 Z`, ribbon);
        paint("M -12 -26 L -12 0 M -23 -26 L -23 -7", null,
          "rgba(255, 243, 190, 0.57)", 1.3);

        if (night) {
          paint(box, radial(1, 12, 33, [
            [0, "rgba(255, 193, 105, 0.33)"], [1, "rgba(255, 193, 105, 0)"]
          ]));
        }
      });
      paint(box, null, tone("#345646"), 3.55);

      c.translate(-2, -39);
      c.rotate(0.11 * tuck - 0.15 * catchGift + 0.08 * Math.sin(phase * Math.PI * 4) * reveal);
      const silk = linear(-14, -12, 8, 5, [
        [0, tone("#ffe7a0")], [0.48, tone("#efbc60")], [1, tone("#c78a49")]
      ]);
      paint(`
        M -1 -1 C -7 -2 -13 -12 -18 -10 C -23 -8 -20 0 -15 2
        C -10 4 -4 1 -1 1 Z
        M 1 -1 C 5 -8 13 -14 17 -11 C 22 -7 16 0 11 1
        C 7 3 3 1 1 1 Z
      `, silk, tone("#865638"), 2.1);
      paint("M -5 -1 Q -12 -3 -16 -7 M 5 -1 Q 12 -4 15 -8", null, "rgba(135, 75, 48, 0.51)", 1.65);
      paint("M -4 0 Q 0 -4 4 -1 Q 6 1 3 4 Q -3 5 -4 2 Z", silk, tone("#9b633a"), 1.8);
      paint("M -2 0 Q 0 -1.4 2.6 -0.8", null, "rgba(255, 246, 195, 0.83)", 1.3);
      c.restore();
    }

    function holly() {
      c.save();
      c.translate(71, 97);
      c.rotate(-0.038 * breeze + 0.094 * tuck - 0.065 * reveal + 0.095 * catchGift + (snow ? 0.061 : 0));
      ellipse(1.8, 3.6, 12, 5.1, -0.1, "rgba(99, 52, 54, 0.15)");
      const leafInk = tone("#294936");
      paint(`
        M 2 2 C -5 5 -13 1 -18 -3 Q -16 -5 -23 -8
        Q -22 -11 -28 -19 Q -20 -17 -16 -21 Q -12 -16 -7 -18
        Q -6 -13 -1 -12 C 3 -8 5 -2 2 2 Z
      `, linear(-24, -21, 1, 4, [
        [0, tone("#a2c475")], [0.44, tone("#679b58")], [1, tone("#37634c")]
      ]), leafInk, 3.2);
      paint(`
        M 0 2 C -2 -3 0 -10 5 -15 Q 8 -14 10 -21
        Q 13 -19 21 -26 Q 21 -20 26 -17 Q 21 -14 22 -9
        Q 17 -9 16 -4 C 12 1 6 4 0 2 Z
      `, linear(6, -23, 19, 5, [
        [0, tone("#b2cb79")], [0.46, tone("#78a75e")], [1, tone("#3a6c50")]
      ]), leafInk, 3.1);
      paint("M -1 0 Q -10 -9 -22 -15 M 3 -1 Q 9 -12 20 -20", null, tone("#a7c67d"), 1.55);

      for (const [x, y, radius] of [[-3.8, 0.3, 4.8], [5.2, -2.3, 4.75], [1.1, 5, 5.65]]) {
        ellipse(x, y, radius, radius * 0.91, -0.2, radial(x - 1.5, y - 1.8, radius * 1.5, [
          [0, berry("#ff9c9b")], [0.43, berry("#e4536d")], [1, berry("#9c244d")]
        ]), tone("#74283f"), 1.85);
        ellipse(x - 1.45, y - 1.65, 1.25, 0.78, -0.45, "rgba(255, 237, 208, 0.69)");
      }
      c.restore();
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    paint(stocking, linear(53, 110, 206, 219, [
      [0, berry("#e56078")], [0.28, berry("#cf3e60")], [0.60, berry("#b32950")],
      [0.87, berry("#8b234b")], [1, berry("#772648")]
    ]));
    clip(stocking, () => {
      paint(stocking, radial(76 + shift, 134 + drop, 103, [
        [0, sunny ? "rgba(255, 178, 171, 0.30)" : "rgba(255, 178, 171, 0.19)"],
        [0.49, "rgba(255, 154, 164, 0.075)"], [1, "rgba(255, 154, 164, 0)"]
      ]));
      paint(`
        M ${upper(127, 99)} L ${upper(159, 97)} L 181 155
        C 161 170 149 180 147 196 C 145 175 142 161 137 153
        C ${upper(132, 144, 0.34)} ${upper(127, 122, 0.85)} ${upper(127, 99)} Z
      `, linear(127, 156, 162, 153, [
        [0, "rgba(110, 28, 64, 0)"], [1, "rgba(92, 26, 56, 0.45)"]
      ]));
      paint(`
        M ${upper(47, 105)} C ${upper(76, 113)} ${upper(126, 114)} ${upper(153, 103)}
        L ${upper(151, 123, 0.85)} C ${upper(130, 138, 0.74)} ${upper(75, 136, 0.74)} ${upper(50, 122, 0.85)} Z
      `, linear(86, 115 + drop, 86, 136 + drop, [
        [0, "rgba(86, 22, 45, 0.64)"], [1, "rgba(98, 28, 53, 0)"]
      ]));
      paint(`
        M 38 204 C 59 181 75 191 92 200 C 114 212 134 207 159 211
        L 172 229 H 36 Z
      `, linear(95, 190, 96, 224, [
        [0, "rgba(117, 31, 63, 0)"], [1, "rgba(102, 29, 58, 0.52)"]
      ]));
      paint(`M ${upper(58, 126, 0.78)} C ${upper(65, 151, 0.38)} 53 178 ${52 - heel} 190
        Q ${50 - heel} 202 ${57 - heel} 209`, null, "rgba(248, 151, 164, 0.42)", 2.5);
      paint(`M ${upper(148, 132, 0.48)} C ${upper(150, 151, 0.20)} 159 161 173 157`,
        null, "rgba(242, 145, 169, 0.44)", 2.1);
      paint("M 72 214 C 95 220 121 215 143 218", null, "rgba(239, 132, 156, 0.28)", 1.8);

      for (const [x, y, angle] of [
        [70, 132, -0.20], [71, 146, -0.13], [70, 160, -0.20], [66, 173, -0.32],
        [84, 128, -0.12], [132, 132, 0.13], [137, 144, 0.27],
        [110, 196, 0.41], [124, 196, 0.50], [137, 193, 0.54]
      ]) {
        const weight = unit((210 - y) / 95);
        knitStitch(x + shift * weight, y + drop * weight, angle);
      }
      snowflake();

      if (wear > 0.28) {
        c.save();
        c.globalAlpha *= wear;
        paint(`M ${61 - heel} 194 Q ${63 - heel} 201 ${70 - heel} 205 M 78 207 Q 86 211 95 211`, null,
          "rgba(255, 178, 177, 0.38)", 1.7);
        c.restore();
      }

      paint(toe, linear(164, 155, 214, 222, [
        [0, tone("#fff8e1")], [0.29, tone("#ffebce")], [0.62, tone("#ebc8ac")],
        [0.88, tone("#c49896")], [1, tone("#d3aba4")]
      ]));
      clip(toe, () => {
        paint(toe, radial(185, 160, 51, [
          [0, "rgba(255, 255, 242, 0.76)"], [0.59, "rgba(255, 248, 221, 0.20)"],
          [1, "rgba(255, 248, 221, 0)"]
        ]));
        paint("M 179 155 C 165 164 158 179 156 194 C 155 204 157 213 163 221", null,
          "rgba(255, 246, 219, 0.65)", 2.8);
        paint("M 211 163 C 222 172 224 186 215 197 C 207 208 194 212 180 215", null,
          "rgba(255, 229, 207, 0.50)", 2.35);
        if (snow) {
          paint(`
            M 177 155 C 185 151 194 150 202 152 C 210 153 216 157 218 162
            Q 214 163 208 160 Q 202 162 198 159 Q 191 162 186 158 Q 179 160 177 155 Z
          `, linear(195, 150, 194, 162, [[0, tone("#fffdf9")], [1, tone("#d5cbde")]]),
          "rgba(128, 99, 126, 0.30)", 1.25);
        }
        if (rain) {
          const slide = fract(time * 0.56 + 0.27);
          wetBead(196 + 3 * slide, 160 + 14 * slide, Math.sin(Math.PI * slide) * 0.92);
          wetBead(207, 170, 0.66);
        }
      });
      paint(toeSeam, null, tone("#a26a69"), 2.45);
    });

    paint(stocking, null, berry("#63273d"), 4.35);
    clip(toe, () => paint(stocking, null, tone("#815750"), 4.35));

    c.translate(103 + shift, 101 + drop);
    c.scale(1 + spread, 1 + compression);
    c.translate(-103, -101);

    c.save();
    c.translate(61, 65);
    c.rotate(-0.064 * breeze + 0.1 * tuck - 0.075 * rebound);
    const loop = "M -3 9 C -7 3 -13 -9 -8 -16 C -4 -22 5 -18 7 -10 C 9 -3 5 4 2 8";
    paint(loop, null, berry("#65253d"), 11.6);
    paint(loop, null, linear(-10, -16, 8, 3, [
      [0, berry("#e77587")], [0.51, berry("#bf4161")], [1, berry("#8e2b4d")]
    ]), 6.9);
    paint("M -8 -6 C -11 -14 -6 -19 -1 -17", null, "rgba(255, 189, 184, 0.55)", 1.5);
    c.restore();

    paint(back, linear(55, 54, 139, 91, [
      [0, tone("#fff8df")], [0.45, tone("#f5dfbf")], [1, tone("#bc8f89")]
    ]), tone("#79524d"), 4.25);
    paint(opening, linear(97, 60, 104, 93, [
      [0, tone("#81434d")], [0.35, tone("#5b2e42")], [1, tone("#3d2537")]
    ]), tone("#996967"), 2.3);
    paint("M 52 70 C 63 60 89 57 113 59 C 132 59 145 63 151 67", null,
      "rgba(255, 248, 222, 0.75)", 1.9);

    if (snow) {
      paint(`
        M 56 65 C 61 59 73 57 88 56 C 102 54 111 55 121 56
        C 126 57 127 60 123 61 Q 115 61 110 59 Q 101 62 94 59
        Q 85 62 78 61 Q 71 64 66 63 Q 61 67 56 65 Z
      `, linear(87, 54, 87, 66, [[0, tone("#fffdf9")], [1, tone("#d2c7d9")]]),
      tone("#a78595"), 1.55);
    }

    if (night || reveal > 0) {
      const glow = (night ? 0.38 : 0.07) + (night ? 0.19 : 0.1) * reveal;
      paint(opening, radial(104, 88, 47, [
        [0, `rgba(255, 190, 106, ${glow})`],
        [0.55, `rgba(251, 165, 103, ${glow * 0.41})`],
        [1, "rgba(251, 165, 103, 0)"]
      ]));
    }

    clip(cavityOcclusion, () => {
      candyCane();
      if (reveal > 0.025) present();
    });

    paint(cuff, linear(51, 76, 128, 125, [
      [0, tone("#fff6dc")], [0.44, tone("#fff0d3")], [0.76, tone("#eac7ae")],
      [1, tone("#c29796")]
    ]));
    clip(cuff, () => {
      paint(`
        M 42 98 C 66 113 128 122 160 101 L 165 126 H 42 Z
      `, linear(101, 102, 103, 122, [
        [0, "rgba(135, 81, 92, 0)"], [1, "rgba(135, 81, 92, 0.34)"]
      ]));
      for (const [x, y, endX, endY] of [
        [53, 84, 51, 105], [65, 88, 64, 112], [79, 91, 80, 116], [94, 93, 96, 118],
        [109, 93, 112, 118], [124, 92, 127, 116], [138, 89, 142, 113], [151, 84, 153, 106]
      ]) {
        paint(`M ${x} ${y} C ${x - 1.2} ${y + 7} ${endX - 2} ${endY - 7} ${endX} ${endY}`, null,
          "rgba(143, 91, 88, 0.26)", 4.35);
        paint(`M ${x - 2.3} ${y + 0.1} C ${x - 3.8} ${y + 7} ${endX - 4.3} ${endY - 6} ${endX - 2.7} ${endY - 0.7}`,
          null, "rgba(255, 251, 225, 0.63)", 2.05);
      }
      paint("M 48 79 C 58 87 76 91 96 92 C 118 93 145 89 156 79", null,
        sunny ? "rgba(255, 253, 232, 0.91)" : "rgba(255, 251, 229, 0.73)", 2.35);
      paint("M 87 116 C 110 120 139 115 149 108", null, "rgba(255, 235, 214, 0.56)", 1.8);

      if (wear > 0.28) {
        c.save();
        c.globalAlpha *= wear;
        paint("M 111 114 Q 116 114 120 112.8 M 122.8 114.6 L 126 113.9", null,
          tone("#ffebd6"), 1.85);
        c.restore();
      }
      if (rain) {
        wetBead(145, 94 + 3 * Math.sin(time * 1.85), 0.77);
      }
    });
    paint(`M 160 73 ${cuffSides}`, null, tone("#79524d"), 4.2);
    paint(lip, null, tone("#9d6d66"), 2.3);
    holly();

    c.restore();
  }
});