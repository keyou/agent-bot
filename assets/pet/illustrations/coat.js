Kaka.define({
  type: "object",
  name: "暖绒圣诞衣",
  use: "harvest",
  draw: (() => {
    const path = (data) => new Path2D(data);
    const coat = path(`
      M 99 76 C 77 76 63 83 56 98 C 52 110 57 122 62 135
      C 65 153 54 180 46 197 C 41 207 46 213 62 216
      C 94 223 131 223 159 220 C 180 218 198 211 204 203
      C 209 197 207 193 204 188 C 193 168 184 148 181 131
      C 190 116 190 103 181 93 C 167 80 146 76 123 75 Z
    `);
    const placket = path(`
      M 101 98 C 103 123 106 149 102 173 C 99 194 94 208 91 223
      L 110 226 C 113 208 118 190 121 169 C 124 142 121 118 117 98 Z
    `);
    const belt = path(`
      M 47 134 C 83 152 135 157 186 137 L 198 154
      C 159 176 98 181 46 156 Z
    `);
    const collar = path(`
      M 66 85 C 70 73 89 64 112 63 C 134 61 157 66 168 77
      C 178 86 177 96 169 103 C 160 111 139 116 126 114
      C 119 114 115 111 111 107 C 107 111 102 114 94 112
      C 79 110 65 102 65 94 C 64 90 65 88 66 85 Z
    `);
    const neck = path(`
      M 79 83 C 85 75 101 70 116 70 C 133 69 152 73 161 80
      C 169 86 162 93 149 96 C 132 100 107 99 92 95
      C 82 92 76 88 79 83 Z
    `);
    const cuff = path(`
      M 11 45 C 21 45 36 40 44 33 C 50 29 55 35 57 41
      C 61 46 61 52 58 58 C 53 66 39 72 29 73
      C 22 74 17 71 14 66 C 10 63 8 58 9 53 C 8 50 9 47 11 45 Z
    `);
    const pom = path(`
      M -8 -11 C -4 -15 3 -15 7 -12 C 12 -11 15 -6 14 -2
      C 16 3 13 8 9 10 C 6 14 0 15 -5 13
      C -10 13 -14 9 -14 4 C -16 0 -14 -5 -11 -7
      C -11 -9 -10 -10 -8 -11 Z
    `);
    const star = new Path2D();
    for (let point = 0; point < 10; point++) {
      const angle = point * Math.PI / 5 - Math.PI / 2;
      const radius = point % 2 === 0 ? 10.3 : 5.3;
      const x = Math.cos(angle) * radius;
      const y = Math.sin(angle) * radius;
      if (point === 0) star.moveTo(x, y);
      else star.lineTo(x, y);
    }
    star.closePath();

    const unit = (value) => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
    const channel = (color, shift) => (color >> shift) & 255;

    function mix(from, to, amount) {
      const left = parseInt(from.slice(1), 16);
      const right = parseInt(to.slice(1), 16);
      return "#" + [16, 8, 0].map((shift) => {
        const start = channel(left, shift);
        const end = channel(right, shift);
        return Math.round(start + (end - start) * amount).toString(16).padStart(2, "0");
      }).join("");
    }

    return function draw(c, env = {}, r = {}) {
      const rain = Boolean(env.rain || env.sky === "rain");
      const snow = Boolean(env.snow || env.sky === "snow");
      const night = Boolean(env.night);
      const sun = Boolean(env.sun || env.sky === "sun");
      const wind = unit(env.wind);
      const use = r.action === "use";
      const activity = use ? 1 : env.hover ? 0.22 : 0;
      const wearInput = unit(r.wear);
      const wear = r.stage === "worn" ? 0.62 + 0.38 * wearInput
        : r.stage === "used" ? 0.20 + 0.33 * wearInput : 0.10 * wearInput;
      const time = Number.isFinite(r.time) ? r.time % 3600 : 0;
      const beat = time * Math.PI * 2 / 3.6;
      const sway = (0.11 + 0.36 * wind + 0.63 * activity) *
        (snow ? 0.72 : rain ? 0.86 : 1);
      const light = night ? 0.43 : rain ? 0.69 : sun ? 1 : 0.81;
      const nap = light * (1 - 0.32 * wear);

      function red(color) {
        return mix(mix(color, "#6d293c", rain ? 0.16 : 0),
          "#50303c", night ? 0.24 : 0);
      }

      function wool(color) {
        return mix(mix(color, "#ac8e83", rain ? 0.12 : 0),
          "#877184", night ? 0.19 : 0);
      }

      function goldColor(color) {
        return mix(color, "#91613f", 0.13 * wear + (night ? 0.09 : 0));
      }

      function ramp(x0, y0, x1, y1, ...colors) {
        const gradient = c.createLinearGradient(x0, y0, x1, y1);
        colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), color));
        return gradient;
      }

      function gold(x0, y0, x1, y1) {
        return ramp(x0, y0, x1, y1, goldColor("#fff1b8"), goldColor("#edbb58"),
          goldColor("#bf7935"), goldColor("#e9ad55"));
      }

      function paint(shape, fill, stroke, width = 2) {
        const contour = typeof shape === "string" ? path(shape) : shape;
        if (fill) {
          c.fillStyle = fill;
          c.fill(contour);
        }
        if (stroke) {
          c.strokeStyle = stroke;
          c.lineWidth = width;
          c.stroke(contour);
        }
      }

      function oval(x, y, rx, ry, angle, fill, stroke, width) {
        const contour = new Path2D();
        contour.ellipse(x, y, rx, ry, angle, 0, Math.PI * 2);
        paint(contour, fill, stroke, width);
      }

      function clipped(shape, drawInside) {
        c.save();
        c.clip(shape);
        drawInside();
        c.restore();
      }

      function bead(x, y, size) {
        oval(x, y, size * 0.74, size, -0.45,
          ramp(x - size, y - size, x + size, y + size,
            "rgba(255,231,224,0.24)", "rgba(107,36,62,0.58)", "rgba(255,213,198,0.64)"));
        oval(x - size * 0.23, y - size * 0.34, size * 0.29, size * 0.16, -0.5,
          "rgba(255,249,233,0.76)");
      }

      const shellEdge = red("#6d2637");
      const furEdge = wool("#885c54");
      const metalEdge = goldColor("#784628");

      function drawHood() {
        const tipX = 3.3 * wind + 4.2 * sway * Math.sin(beat - 0.43);
        const tipY = (snow ? 3.5 : rain ? 1.8 : 0) - 1.7 * activity +
          4.6 * sway * Math.sin(beat - 0.15);
        const hood = path(`
          M 105 83 C 107 63 117 44 135 32 C 148 23 161 18 177 18
          C 196 18 212 ${29 + tipY * 0.45} ${217 + tipX} ${42 + tipY}
          C ${221 + tipX} ${48 + tipY} ${219 + tipX} ${53 + tipY} ${213 + tipX} ${53 + tipY}
          C ${207 + tipX * 0.86} ${54 + tipY} ${204 + tipX * 0.65} ${49 + tipY * 0.7} ${196 + tipX * 0.43} ${46 + tipY * 0.48}
          C 185 ${42 + tipY * 0.24} 177 50 180 61
          C 184 73 174 87 163 93 C 146 101 122 98 105 83 Z
        `);

        paint(hood, ramp(130, 24, 180, 88, red("#f16c6c"), red("#dd434d"),
          red("#b62e41"), red("#84273b")));
        clipped(hood, () => {
          paint(`
            M 112 76 C 131 56 151 45 174 42
            C 194 38 ${207 + tipX * 0.8} ${43 + tipY * 0.7} ${218 + tipX} ${50 + tipY}
            L 228 88 L 153 105 Z
          `, ramp(146, 42, 172, 86, "rgba(112,29,49,0.06)", "rgba(104,27,46,0.64)"));
          paint("M 117 61 C 130 42 151 29 169 26 C 174 25 180 25 184 26",
            null, `rgba(255,184,164,${0.59 * nap})`, rain ? 3.6 : 2.7);
          paint(`M 173 46 C 182 41 192 ${41 + tipY * 0.25} ${202 + tipX * 0.65} ${47 + tipY * 0.62}`,
            null, "rgba(255,155,146,0.32)", 2);
          if (snow) {
            paint(`
              M 122 44 C 136 30 159 19 176 19 C 188 19 198 23 207 30
              C 194 25 189 28 179 25 C 174 24 172 29 164 28
              C 154 27 152 33 144 33 C 136 34 132 41 122 44 Z
            `, ramp(151, 20, 156, 39, wool("#fff8ed"), wool("#e9d3ca")));
          }
          if (rain) {
            bead(151, 38 + 0.8 * Math.sin(beat), 3.1);
            bead(177, 30, 2.1);
            bead(194 + 0.29 * tipX, 36 + 0.29 * tipY, 2.6);
          }
        });
        paint(hood, null, shellEdge, 4.3);

        const pinX = 212 + tipX;
        const pinY = 49 + tipY;
        const lag = 0.19 + 0.13 * wind +
          (0.10 + 0.31 * activity + 0.08 * wind) * Math.sin(beat - 1.28) +
          0.06 * activity * Math.sin(2 * beat - 1.9);
        const ballX = pinX + 13.4 * Math.sin(lag);
        const ballY = pinY + (snow ? 17.6 : 16.2) * Math.cos(lag);
        paint(`M ${pinX} ${pinY} Q ${pinX + 1} ${pinY + 10} ${ballX} ${ballY}`,
          null, red("#8d514e"), 3.5);
        c.save();
        c.translate(ballX, ballY);
        c.rotate(lag * -0.48);
        const bounce = 0.027 * sway * Math.sin(beat - 1.95);
        c.scale(1 + bounce, 1 - bounce);
        paint(pom, ramp(-9, -12, 9, 13, wool("#fffaf0"), wool("#f5e5cf"),
          wool("#dec1ae"), wool("#c1948e")), furEdge, 3.4);
        paint("M -9 -3 C -9 -7 -5 -10 0 -10", null,
          `rgba(255,255,242,${0.65 * nap})`, 2.6);
        paint("M 1 10 C 5 10 9 7 11 4", null, "rgba(250,217,195,0.45)", 1.8);
        c.restore();
      }

      function drawSleeve(x, y, angle, scaleX, scaleY, flex, near) {
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(scaleX, scaleY);
        const bendX = 3.0 * flex;
        const bendY = 2.4 * flex + (snow ? 1.6 : 0);
        const sleeve = path(`
          M -12 -7 C 0 -14 17 -7 27 5
          C 36 16 ${42 + bendX * 0.45} ${29 + bendY * 0.5} ${49 + bendX} ${38 + bendY}
          C ${54 + bendX} ${45 + bendY} ${53 + bendX} ${52 + bendY} ${47 + bendX} ${57 + bendY}
          C ${40 + bendX} ${64 + bendY} ${26 + bendX} ${65 + bendY} ${18 + bendX} ${59 + bendY}
          C ${11 + bendX * 0.6} ${51 + bendY * 0.5} 8 41 3 33
          C -4 26 -14 23 -19 16 C -26 7 -22 0 -12 -7 Z
        `);
        const lightX = near ? -9 : 27;
        paint(sleeve, ramp(lightX, -8, near ? 39 : -4, 50,
          red(near ? "#f36a6c" : "#ea575f"), red("#dc424d"), red("#b72f42"),
          red("#86283d")), shellEdge, 4.2);
        clipped(sleeve, () => {
          paint("M -13 3 C -1 -6 14 -3 23 5 C 29 10 35 19 37 24",
            null, `rgba(255,180,160,${0.57 * nap})`, 2.8);
          paint(`M 8 30 C 15 37 ${16 + bendX} ${44 + bendY} ${22 + bendX} ${50 + bendY}`,
            null, "rgba(120,27,49,0.40)", 2.4);
          if (snow) {
            paint(`
              M 5 -8 C 18 -7 27 3 32 12 C 23 6 20 8 16 4
              C 12 1 7 2 3 -2 C 0 -4 -3 -4 -7 -4 Z
            `, ramp(10, -7, 16, 9, wool("#fffbf2"), wool("#e8d3c9")));
          }
          if (rain && near) {
            bead(18, 12, 2.8);
            bead(30 + 0.25 * bendX, 28 + 0.33 * bendY, 3.0);
          }
        });

        c.translate(32 + bendX, 48 + bendY);
        c.rotate(0.065 * flex);
        c.translate(-32, -48);
        paint(cuff, ramp(near ? 18 : 43, 35, near ? 47 : 21, 72,
          wool("#fffaeb"), wool("#f3e0c9"), wool("#ddbeab"), wool("#c1948d")),
          furEdge, 3.8);
        paint(`
          M 24 66 C 30 62 41 57 53 52 C 56 51 58 53 55 57
          C 50 63 39 68 31 69 C 27 70 23 68 24 66 Z
        `, ramp(36, 54, 43, 69, wool("#8b5f5a"), wool("#b38578"), wool("#dbb6a0")));
        paint("M 13 50 C 20 50 31 46 39 41", null,
          `rgba(255,255,242,${0.75 * nap})`, 2.6);
        paint("M 27 71 C 35 71 46 66 51 63", null,
          "rgba(255,231,208,0.58)", 1.8);
        c.restore();
      }

      function button(x, y) {
        oval(x + 0.7, y + 1.4, 7.6, 6.2, -0.16, "rgba(102,27,47,0.31)");
        oval(x, y, 7.0, 5.7, -0.16, gold(x - 4, y - 5, x + 5, y + 5), metalEdge, 2.1);
        paint(`M ${x - 3.9} ${y - 0.9} Q ${x - 2.9} ${y - 3.6} ${x + 1.0} ${y - 3.4}`,
          null, "rgba(255,247,205,0.86)", 1.5);
      }

      function drawBuckle() {
        c.save();
        c.translate(110, 161.5);
        c.rotate(0.045);
        paint(`
          M -10 -10 H 10 Q 15 -10 15 -5 V 5 Q 15 10 10 10
          H -10 Q -15 10 -15 5 V -5 Q -15 -10 -10 -10 Z
        `, gold(-10, -11, 12, 10), metalEdge, 2.2);
        paint(`
          M -8 -5.3 H 8 Q 10 -5.3 10 -3 V 3 Q 10 5.3 8 5.3
          H -8 Q -10 5.3 -10 3 V -3 Q -10 -5.3 -8 -5.3 Z
        `, ramp(-8, -6, 7, 6, "#39252c", "#59414a"), "#94603e", 1.3);
        paint("M 1 -0.8 L 10 -1.2", null, gold(4, -2, 4, 1), 3);
        paint("M -11 -4 Q -11 -7 -7 -7 H -1", null, "rgba(255,246,209,0.80)", 1.5);
        c.restore();
      }

      function drawPocket() {
        const lift = use ? 4.8 + 3.5 * (0.5 + 0.5 * Math.sin(beat - 0.72))
          : (0.35 + 1.3 * wind) * (0.5 + 0.5 * Math.sin(beat - 0.72));
        paint(`
          M 127 190 Q 145 184 166 187 L 165 199
          Q 163 207 155 209 Q 143 213 134 208 Q 130 206 129 201 Z
        `, ramp(130, 185, 165, 211, red("#d94b52"), red("#bf3343"), red("#a03040")),
          red("#942d3e"), 1.9);
        paint("M 127 190 Q 145 190 165 186 L 165 192 Q 146 200 128 196 Z",
          ramp(145, 188, 148, 197, red("#652537"), red("#933347")));
        paint(`
          M 126 187 C 134 182 151 180 163 179 Q 168 180 167 184
          C 158 ${193 - lift} 142 ${196 - lift} 130 ${195 - lift}
          Q 126 ${194 - lift * 0.53} 126 187 Z
        `, ramp(131, 180, 155, 196 - lift * 0.42,
          red("#ea5a5e"), red("#d23d4b"), red("#b53243")), red("#942c3e"), 2.1);
        paint("M 130 186 Q 142 182 156 182", null,
          `rgba(255,172,151,${0.49 * nap})`, 1.7);

        c.save();
        c.translate(148 + sway * 0.75 * Math.sin(beat - 1.22), 201 - lift * 0.83);
        c.rotate(-0.13 + 0.19 * sway * Math.sin(beat - 1.25));
        paint("M 0 -12 Q -2 -9 0 -5", null, metalEdge, 3.1);
        paint(star, gold(-6, -9, 7, 9), metalEdge, 2.1);
        paint("M -5.1 -1.5 L -2.2 -2.5 L -0.35 -6.9", null,
          night ? "rgba(255,247,195,0.96)" : "rgba(255,249,219,0.88)", 1.6);
        c.restore();
      }

      function drawCoat() {
        const cheek = mix("#ef6266", "#bc6c65", 0.20 * wear);
        const front = mix("#df414b", "#bd6a61", 0.13 * wear);
        paint(coat, ramp(67, 92, 182, 216, red(cheek), red(front), red("#c42e3e"), red("#932b40")));
        clipped(coat, () => {
          paint(`
            M 146 76 C 171 91 178 110 169 132 C 164 150 164 169 176 190
            C 184 204 181 214 169 222 L 221 223 L 220 92 Z
          `, ramp(162, 103, 208, 190, "rgba(121,31,49,0.03)",
            "rgba(109,27,48,0.49)", "rgba(99,31,55,0.64)"));
          paint(`
            M 59 123 C 60 145 55 175 42 203 C 45 209 51 211 61 212
            C 58 204 68 188 71 178 C 78 152 71 137 59 123 Z
          `, ramp(49, 159, 77, 168, "rgba(255,155,135,0.30)", "rgba(255,155,135,0)"));
          paint(placket, ramp(96, 102, 121, 217,
            red("#e8585e"), red("#d13948"), red("#b43041")), red("#a62f41"), 2.1);
          paint("M 102 116 C 106 148 102 183 95 208", null,
            `rgba(255,163,145,${0.42 * nap})`, 1.8);
          paint(`
            M 45 202 C 66 213 114 217 156 214 C 178 212 196 205 207 195
            L 211 222 L 44 228 Z
          `, ramp(115, 205, 116, 224, "rgba(114,30,50,0.03)", "rgba(104,30,51,0.48)"));
          paint("M 52 207 C 76 217 119 219 154 216 C 172 215 189 210 200 203",
            null, "rgba(249,148,134,0.42)", 1.9);
          paint(belt, ramp(90, 142, 110, 174,
            "#65464d", "#50343e", "#3f2934", "#4b3038"), "#39232d", 2.4);
          paint("M 57 143 C 92 158 143 159 183 143", null,
            "rgba(217,156,135,0.44)", 1.8);
          paint("M 63 163 C 92 173 137 173 164 166", null,
            "rgba(216,143,124,0.24)", 1.6);
          paint(`
            M 63 91 C 79 98 140 108 172 90 L 179 102
            C 164 118 129 124 98 117 C 78 113 67 105 63 91 Z
          `, ramp(109, 97, 109, 120, "rgba(104,24,42,0.56)", "rgba(104,24,42,0)"));
          if (wear > 0.19) {
            paint("M 58 208 C 64 210 71 211 77 212", null,
              `rgba(255,174,152,${wear * 0.34})`, 2.5);
          }
          if (wear > 0.61) {
            paint("M 181 198 Q 190 193 195 188", null,
              `rgba(249,163,147,${wear * 0.25})`, 2.4);
          }
          if (rain) {
            bead(78, 129, 2.4);
            bead(70, 184 + 1.3 * Math.sin(beat), 2.9);
          }
        });
        paint(coat, null, shellEdge, 4.2);
        button(110, 121);
        button(111, 139);
        drawBuckle();
        drawPocket();
      }

      function drawCollar() {
        paint(collar, ramp(82, 67, 149, 111, wool("#fffaf0"), wool("#f8e9d5"),
          wool("#ecd4be"), wool("#cea297")), furEdge, 4.0);
        paint(neck, ramp(109, 69, 113, 99, red("#9d5855"), red("#60313c"),
          red("#4e2a36"), red("#a55b59")), wool("#a17668"), 2.2);
        paint("M 83 85 C 91 90 107 94 123 94 C 136 94 149 92 156 88",
          null, "rgba(246,164,147,0.42)", 1.9);
        paint(`
          M 69 90 C 78 98 96 101 110 101 C 127 102 152 101 167 93
          C 159 104 139 110 126 109 C 118 108 114 105 111 104
          C 104 109 94 109 83 105 C 75 102 71 97 69 90 Z
        `, ramp(101, 92, 112, 110, "rgba(255,252,232,0.55)", "rgba(255,244,223,0)"));
        paint("M 72 81 C 80 73 96 68 111 67 C 119 66 129 67 136 68",
          null, `rgba(255,255,245,${0.81 * nap})`, 2.6);
        paint("M 110 102 Q 112 104 111 107", null, wool("#b28578"), 2);
        paint("M 135 111 C 148 110 160 106 166 101", null, "rgba(255,231,212,0.50)", 1.7);
      }

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";
      drawHood();
      drawSleeve(74, 97, 0.035 + 0.046 * activity - 0.039 * wind +
        sway * (0.12 * Math.sin(beat + 0.38) + 0.027 * Math.sin(2 * beat + 0.2)),
        -0.79, 0.88, sway * Math.sin(beat - 0.08), false);
      drawCoat();
      drawSleeve(163, 95, -0.035 - 0.058 * activity - 0.060 * wind +
        sway * (0.16 * Math.sin(beat - 0.36) + 0.036 * Math.sin(2 * beat - 1.1)),
        1, 1, sway * Math.sin(beat - 0.99), true);
      drawCollar();
      c.restore();
    };
  })()
});