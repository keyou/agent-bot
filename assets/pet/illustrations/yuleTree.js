Kaka.define({
  type: "object",
  name: "星愿圣诞树",
  use: "harvest",
  draw: (() => {
    const path = source => new Path2D(source);
    const tau = Math.PI * 2;
    const clamp = x => Math.max(0, Math.min(1, x));
    const smooth = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const rgb = hex => {
      const value = parseInt(hex.slice(1), 16);
      return [value >> 16, (value >> 8) & 255, value & 255];
    };
    const mix = (a, b, amount) => {
      const start = rgb(a);
      const end = rgb(b);
      const u = clamp(amount);
      const channels = start.map((v, i) => Math.round(v + (end[i] - v) * u));
      return "#" + channels.map(v => v.toString(16).padStart(2, "0")).join("");
    };
    const alpha = (hex, opacity) => `rgba(${rgb(hex).join(",")},${clamp(opacity)})`;

    const tiers = [
      {
        pivot: 163,
        snowPivot: 135,
        contact: [127, 145, 61, 16],
        body: path(`
          M 119 108 C 130 103 141 113 154 127
          C 170 144 190 155 210 162 C 221 166 226 173 220 180
          C 213 189 200 192 187 189 C 177 187 171 187 163 191
          C 150 197 139 195 130 192 C 121 189 115 193 106 194
          C 95 196 86 193 80 189 C 74 185 68 189 60 187
          C 46 185 36 180 36 173 C 35 166 42 161 52 157
          C 76 146 94 130 106 117 C 111 112 114 110 119 108 Z
        `),
        flank: path(`
          M 126 108 C 149 120 164 148 197 160
          C 207 164 211 169 205 174 C 197 181 181 177 170 181
          C 156 188 141 188 130 185 C 117 181 110 188 96 185
          C 85 183 79 179 71 181 C 56 184 43 176 35 171
          L 28 203 L 231 205 L 236 155 Z
        `),
        rim: path(`M 169 185 C 179 181 187 186 197 185 Q 211 184 216 178`),
        snow: path(`
          M 119 112 C 131 106 144 121 155 133
          C 168 146 186 155 204 162 C 211 165 211 169 204 170
          C 197 171 189 166 181 164 C 174 162 169 167 162 164
          C 155 162 154 158 147 159 C 141 160 136 164 130 161
          C 125 159 122 157 116 157 C 108 157 106 162 99 163
          C 91 164 88 159 81 161 C 69 163 60 169 50 168
          C 45 167 49 163 55 160 C 78 150 99 130 112 118
          Q 116 114 119 112 Z
        `),
        snowShine: path(`M 54 164 C 68 158 78 152 88 144`),
        cord: [[44, 168], [93, 187], [164, 184], [216, 170]],
        bulbs: [0.07, 0.24, 0.51, 0.81, 0.94],
        ornament: [71, 146, 1.07],
        drops: [[89, 171], [198, 182]]
      },
      {
        pivot: 124,
        snowPivot: 104,
        contact: [126, 110, 47, 14],
        body: path(`
          M 121 79 C 132 75 140 86 149 96 C 161 109 175 119 192 125
          C 202 129 207 136 201 142 C 195 149 185 152 175 149
          C 167 147 162 149 156 152 C 146 157 133 156 124 153
          C 115 150 111 152 103 154 C 93 156 85 151 78 149
          C 68 150 57 147 54 141 C 50 134 58 129 67 124
          C 85 114 100 98 113 85 C 116 82 118 80 121 79 Z
        `),
        flank: path(`
          M 125 79 C 145 90 156 116 181 126
          C 190 129 194 134 189 138 C 184 143 173 140 165 142
          C 149 145 140 152 125 147 C 115 144 109 147 103 148
          C 87 151 77 141 65 144 L 47 138 L 47 161 L 215 166 L 215 119 Z
        `),
        rim: path(`M 162 146 C 171 142 177 148 185 146 Q 194 145 198 140`),
        snow: path(`
          M 120 86 C 133 81 146 97 158 107 C 168 115 181 121 188 124
          C 192 126 191 130 186 131 C 179 132 173 126 166 126
          C 160 126 154 130 148 127 C 142 124 138 121 132 123
          C 125 126 122 120 116 120 C 109 120 106 127 99 126
          C 92 125 91 122 85 124 C 75 127 70 133 63 132
          C 62 129 67 126 73 122 C 91 111 108 92 120 86 Z
        `),
        snowShine: path(`M 67 130 C 79 124 90 117 98 108`),
        cord: [[57, 136], [96, 147], [153, 146], [198, 134]],
        bulbs: [0.12, 0.35, 0.58, 0.89],
        ornament: [165, 111, 1],
        drops: [[91, 132], [149, 136]]
      },
      {
        pivot: 85,
        snowPivot: 66,
        body: path(`
          M 121 53 C 125 48 131 48 136 55 C 148 71 157 83 174 91
          C 184 96 188 102 182 108 C 176 115 164 115 156 112
          C 148 109 145 112 138 115 C 126 120 115 116 106 113
          C 97 110 94 113 85 111 C 74 109 67 103 72 96
          C 76 90 86 86 94 80 C 106 70 114 60 121 53 Z
        `),
        flank: path(`
          M 130 50 C 146 62 151 84 169 92 Q 182 99 175 104
          C 168 108 160 106 152 105 C 142 104 140 110 129 110
          C 117 111 106 104 97 106 C 86 110 77 103 70 101
          L 66 123 L 189 124 L 191 85 Z
        `),
        rim: path(`M 153 109 Q 169 116 177 106`),
        snow: path(`
          M 123 54 C 127 51 132 53 136 58 C 145 69 151 77 161 84
          C 166 87 165 91 162 92 C 157 94 153 90 148 90
          C 144 89 142 93 137 93 C 131 94 128 89 123 87
          C 118 85 116 90 110 89 C 103 88 104 83 99 84
          C 93 86 88 92 83 90 C 88 86 96 81 103 75
          C 111 68 117 60 123 54 Z
        `),
        snowShine: path(`M 89 87 C 101 80 114 67 122 59`),
        cord: [[76, 99], [105, 109], [145, 109], [180, 99]],
        bulbs: [0.13, 0.51, 0.81],
        ornament: [104, 79, 0.86],
        drops: [[143, 98]]
      }
    ];

    const bucket = {
      shell: path(`
        M 86 191 C 86 185 106 181 131 181 C 156 181 176 185 176 191
        L 169 211 C 167 218 153 222 131 222 C 109 222 95 218 93 211 Z
      `),
      rim: path(`
        M 86 190 C 86 184 106 181 131 181 C 156 181 176 185 176 191
        L 174 198 C 171 203 153 206 131 206 C 110 206 92 202 88 198 Z
      `),
      heel: path(`
        M 91 209 C 107 219 150 220 171 208 L 170 220 L 153 226 L 103 225 Z
      `),
      seams: path(`
        M 102 198 Q 103 209 107 216 M 147 203 Q 147 211 145 219
      `),
      rimShine: path(`M 91 197 C 99 201 112 203 124 203`),
      scuff: path(`M 110 212 Q 115 214 120 214 M 156 211 L 162 209`)
    };

    const ribbon = {
      bezel: path(`
        M -6 -12 Q 0 -15 6 -12 C 11 -8 11 2 9 8
        Q 7 13 0 13 Q -7 13 -9 8 C -11 1 -11 -8 -6 -12 Z
      `),
      slot: path(`M 0 -8 Q -0.6 -3 0 6`),
      tailLeft: path(`
        M -5 -1 C -11 3 -14 8 -18 14 C -21 19 -25 22 -28 26
        Q -30 28 -27 28 L -18 25 L -14 29 Q -12 31 -11 28
        C -8 20 -5 14 0 9 Q 5 4 -5 -1 Z
      `),
      tailRight: path(`
        M 1 0 C 8 0 14 5 19 11 C 24 17 23 23 28 27
        Q 29 29 26 28 L 18 25 L 13 30 Q 11 32 10 29
        C 9 21 5 16 0 11 Q -5 5 1 0 Z
      `),
      left: path(`
        M -3 -5 C -12 -11 -24 -17 -32 -13 C -39 -10 -40 1 -35 7
        C -30 13 -20 12 -11 8 Q -6 5 -2 3 Z
      `),
      right: path(`
        M 4 -5 C 14 -13 27 -20 34 -16 C 41 -13 42 -3 37 5
        C 32 13 21 13 11 8 Q 7 6 3 3 Z
      `),
      folds: path(`
        M -6 4 C -14 2 -21 -3 -30 -3 C -25 1 -18 9 -8 7 Z
        M 5 5 C 13 1 22 -6 31 -7 C 26 0 15 10 7 8 Z
      `),
      shine: path(`
        M -35 -5 C -32 -12 -24 -11 -16 -7 M 13 -6 C 21 -11 30 -15 34 -11
      `),
      knot: path(`
        M -6 -7 Q 0 -10 6 -7 C 10 -5 10 3 7 6
        Q 1 10 -6 7 C -10 5 -10 -4 -6 -7 Z
      `),
      key: path(`M -2 3 Q -0.5 0 2 -3`)
    };

    const socket = path(`M -1.8 0 L -1.5 2.8 Q 0 3.7 1.5 2.8 L 1.8 0 Z`);
    const lampGlass = path(`
      M -2 2.4 Q 0 1.7 2 2.4 C 5 4.5 4 8.1 1 8.8
      C -2 9.6 -4.4 7.7 -4 5.7 Q -3.7 3.6 -2 2.4 Z
    `);
    const ballHook = path(`M -1 -1 C 2 -1 2 2 0 4.8`);
    const ballCap = path(`M -3.7 5 Q 0 3.4 3.8 5 L 4.2 8.2 Q 0 9.7 -4.1 8.2 Z`);
    const ballShine = path(`
      M -7 13 C -6.4 10.5 -3.5 9.3 -0.6 10
      Q 0.5 10.5 -1.3 11.4 Q -4.1 12.1 -5.3 14.4 Q -7.2 16 -7 13 Z
    `);
    const ballBounce = path(`M 3.4 24 Q 7.5 22.4 8.3 18.7`);
    const drop = path(`M 0 -3.1 C 1.1 -3.1 2.5 -0.6 2.5 1 Q 2.3 4 -0.4 3.7 C -3 3.4 -3 0.6 -1.4 -1.6 Q -0.5 -3.2 0 -3.1 Z`);
    const starPost = path(`
      M 123 51 Q 128 49 132 51 L 135 61 Q 134 66 128 66
      Q 122 66 121 62 Z
    `);

    const lightOn = [0.13, 0.28, 0.43];
    const lightOff = [0.89, 0.85, 0.81];

    function cordPoint(points, u) {
      const v = 1 - u;
      const weights = [v * v * v, 3 * v * v * u, 3 * v * u * u, u * u * u];
      const xy = [0, 0];
      for (let i = 0; i < 4; i++) {
        xy[0] += points[i][0] * weights[i];
        xy[1] += points[i][1] * weights[i];
      }
      return xy;
    }

    function roundedStar(points, dx, dy) {
      const contour = new Path2D();
      for (let i = 0; i < 10; i++) {
        const [x, y] = points[i];
        const before = points[(i + 9) % 10];
        const after = points[(i + 1) % 10];
        const round = i % 2 === 0 ? 0.135 : 0.16;
        const entry = [x + dx + (before[0] - x) * round, y + dy + (before[1] - y) * round];
        if (i === 0) contour.moveTo(...entry);
        else contour.lineTo(...entry);
        contour.quadraticCurveTo(
          x + dx, y + dy,
          x + dx + (after[0] - x) * round, y + dy + (after[1] - y) * round
        );
      }
      contour.closePath();
      return contour;
    }

    return function draw(c, env, r) {
      const time = Number.isFinite(r.time) ? r.time : 0;
      const cycle = period => (time % period) / period;
      const wave = (period, offset = 0) => Math.sin(tau * cycle(period) + offset);
      const phase = Number.isFinite(r.phase) ? clamp(r.phase) : cycle(3.4);
      const use = r.action === "use" ? phase : 0;
      const night = Boolean(env.night);
      const rain = Boolean(env.rain || env.sky === "rain");
      const snow = Boolean(env.snow || env.sky === "snow");
      const sun = !night && !rain && !snow && Boolean(env.sun || env.sky === "sun");
      const wind = Number.isFinite(env.wind) ? clamp(env.wind) : 0;
      const cold = Number.isFinite(env.temperature) && env.temperature < 1;
      const stageWear = r.stage === "worn" ? 0.72 : r.stage === "used" ? 0.3 : 0;
      const wear = clamp(stageWear + 0.27 * (Number.isFinite(r.wear) ? clamp(r.wear) : 0));
      const ambient = (day, dusk) => mix(day, dusk, night ? 0.84 : rain ? 0.28 : sun ? 0 : 0.12);
      const firInk = ambient("#24513d", "#224639");
      const warmInk = ambient("#794c31", "#633e34");
      const berryInk = ambient("#702c42", "#5b2b40");
      const pull = smooth(0.015, 0.15, use) * (1 - smooth(0.19, 0.35, use));
      const rebound = smooth(0.19, 0.25, use) * (1 - smooth(0.32, 0.49, use)) *
        Math.sin((use - 0.19) * 42);
      const ember = night ? 0.23 : 0.04;
      const snowDepth = snow ? 1.13 : rain ? 0.97 : cold ? 1.04 : 1;
      const lit = (i, delay = 0) =>
        smooth(lightOn[i] + delay, lightOn[i] + delay + 0.10, use) *
        (1 - smooth(lightOff[i], lightOff[i] + 0.10, use));

      function linear(x0, y0, x1, y1, stops) {
        const gradient = c.createLinearGradient(x0, y0, x1, y1);
        for (const [position, color] of stops) gradient.addColorStop(position, color);
        return gradient;
      }

      function radial(x, y, radius, stops) {
        const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
        for (const [position, color] of stops) gradient.addColorStop(position, color);
        return gradient;
      }

      function fill(shape, color) {
        c.fillStyle = color;
        c.fill(shape);
      }

      function stroke(shape, color, width) {
        c.lineWidth = width;
        c.strokeStyle = color;
        c.stroke(shape);
      }

      function oval(x, y, rx, ry, color, outline, width) {
        const shape = new Path2D();
        shape.ellipse(x, y, rx, ry, 0, 0, tau);
        fill(shape, color);
        if (outline) stroke(shape, outline, width);
      }

      function drawBucket() {
        fill(bucket.shell, linear(86, 190, 175, 212, [
          [0, ambient("#e9b984", "#b38364")],
          [0.32, ambient("#dba46d", "#a77a5e")],
          [0.77, ambient("#9a6348", "#795145")],
          [1, ambient("#bc8862", "#9e755c")]
        ]));
        c.save();
        c.clip(bucket.shell);
        stroke(bucket.seams, alpha("#714734", 0.48), 2.1);
        fill(bucket.heel, linear(0, 209, 0, 223, [
          [0, alpha("#6a3d32", 0.12)],
          [0.63, alpha("#603629", 0.41)],
          [1, alpha("#f3c296", 0.37)]
        ]));
        stroke(bucket.scuff, alpha("#ffdbab", 0.58 * wear), 2.1);
        c.restore();
        stroke(bucket.shell, warmInk, 3.9);
        fill(bucket.rim, linear(108, 182, 147, 204, [
          [0, ambient("#efc896", "#c39875")],
          [0.5, ambient("#d8a575", "#a47759")],
          [1, ambient("#a26a4d", "#805345")]
        ]));
        stroke(bucket.rim, warmInk, 2.45);
        oval(131, 190, 39.5, 6.3, ambient("#76503a", "#63433a"));
        stroke(bucket.rimShine, alpha("#ffe1b7", night ? 0.3 : 0.54), 1.55);
      }

      function drawSnow(tier) {
        c.save();
        c.translate(0, tier.snowPivot);
        c.scale(1, snowDepth);
        c.translate(0, -tier.snowPivot);
        c.translate(0.7, 1.9);
        fill(tier.snow, alpha("#254837", 0.33));
        c.translate(-0.7, -1.9);
        fill(tier.snow, linear(81, tier.snowPivot - 11, 160, tier.snowPivot + 25, [
          [0, ambient("#fffcef", "#e3dfd4")],
          [0.48, ambient("#f8f0df", "#cfcac3")],
          [0.78, ambient("#eee3d6", "#bcb6b5")],
          [1, ambient("#d6c5c7", "#a49ca8")]
        ]));
        c.clip(tier.snow);
        stroke(tier.snow, alpha("#fffaf0", snow || sun ? 0.54 : 0.27), 2.35);
        stroke(tier.snowShine, alpha("#fffdf4", night ? 0.24 : 0.57), 2.1);
        c.restore();
      }

      function drawOrnament(tier, index, impulse) {
        const [x, y, size] = tier.ornament;
        c.save();
        c.translate(x, y);
        c.rotate(0.10 * wave(3.55, index * 1.65) * (0.35 + wind) + impulse * 0.15);
        c.scale(size, size);
        stroke(ballHook, ambient("#bd9055", "#a2835e"), 2);
        oval(0, 16.1, 10.3, 10.35, radial(-4.2, 11.2, 17.5, [
          [0, ambient("#f98681", "#d86d72")],
          [0.38, ambient("#d94e62", "#ad4356")],
          [0.79, ambient("#a02f4b", "#79283e")],
          [1, ambient("#7a2942", "#642b3d")]
        ]), berryInk, 2.25);
        fill(ballCap, linear(-3, 4, 3, 9, [
          [0, ambient("#f6d69b", "#d0af7e")],
          [1, ambient("#b67d4d", "#8b614b")]
        ]));
        stroke(ballCap, warmInk, 1.4);
        fill(ballShine, alpha("#fff0d9", night ? 0.48 : 0.77));
        stroke(ballBounce, alpha("#f18d93", 0.37 + 0.37 * lit(index)), 1.3);
        c.restore();
      }

      function drawString(tier, index) {
        const points = tier.cord;
        const wire = new Path2D();
        wire.moveTo(...points[0]);
        wire.bezierCurveTo(...points[1], ...points[2], ...points[3]);
        const power = lit(index);
        stroke(wire, alpha("#34432c", 0.65), 3.1);
        stroke(wire, linear(points[0][0], 0, points[3][0], 0, [
          [0, ambient("#987740", "#8b7047")],
          [0.39, mix(ambient("#d6ad65", "#b28d5d"), "#fcd88d", power * 0.72)],
          [0.76, mix(ambient("#c39d5c", "#a98356"), "#eec57d", power * 0.67)],
          [1, ambient("#a17b46", "#8c7147")]
        ]), 1.65);

        for (let i = 0; i < tier.bulbs.length; i++) {
          const u = tier.bulbs[i];
          const [x, y] = cordPoint(points, u);
          const current = clamp(ember + (env.hover ? 0.07 : 0) + 0.82 * lit(index, u * 0.048));
          const light = clamp(current * (0.96 + 0.04 * wave(2.9, i + index)));
          c.save();
          c.translate(x, y);
          c.rotate((0.5 - u) * 0.46 + 0.045 * wave(3.6, index + i));
          const glow = radial(0, 5.4, 12.5, [
            [0, alpha("#ffda85", light * (night ? 0.49 : 0.38))],
            [0.45, alpha("#fbc56d", light * 0.19)],
            [1, alpha("#edb45d", 0)]
          ]);
          oval(0, 5.4, 12.5, 12.5, glow);
          fill(socket, ambient("#a17a43", "#97734c"));
          fill(lampGlass, radial(-1.25, 4.7, 6.1, [
            [0, mix("#e3bb74", "#fff8d5", 0.34 + light * 0.66)],
            [0.55, mix("#c38c45", "#ffe59f", light)],
            [1, mix("#a4703a", "#eca449", light)]
          ]));
          stroke(lampGlass, alpha("#614d31", 0.66 - light * 0.39), 1.35);
          oval(-0.85, 4.5, 1.05, 0.86, alpha("#fff8dc", 0.39 + light * 0.48));
          c.restore();
        }
      }

      function drawTier(tier, index, impulse) {
        const y = tier.pivot;
        fill(tier.body, linear(67, y - 19, 180, y + 29, [
          [0, ambient("#81bf8e", "#558471")],
          [0.32, mix(ambient("#51a478", "#407861"), "#6b9a77", wear * 0.16)],
          [0.66, ambient("#378461", "#31644f")],
          [0.9, ambient("#25684f", "#274e42")],
          [1, ambient("#448464", "#3c6956")]
        ]));
        c.save();
        c.clip(tier.body);
        fill(tier.flank, linear(143, y - 15, 160, y + 31, [
          [0, ambient("#55966e", "#417258")],
          [0.54, ambient("#2b7456", "#2c5d4b")],
          [0.86, ambient("#235a46", "#21463b")],
          [1, ambient("#468264", "#3a6b56")]
        ]));
        drawSnow(tier);

        if (tier.contact) {
          const [x, cy, rx, ry] = tier.contact;
          c.save();
          c.translate(x, cy);
          c.scale(rx, ry);
          oval(0, 0, 1, 1, radial(0, 0, 1, [
            [0, alpha("#243e34", 0.39)],
            [0.56, alpha("#233d33", 0.25)],
            [1, alpha("#213d33", 0)]
          ]));
          c.restore();
        }

        stroke(tier.rim, alpha("#a7d4a5", rain ? 0.69 : 0.53), 1.65);
        drawString(tier, index);

        if (rain) {
          for (let i = 0; i < tier.drops.length; i++) {
            const [x, cy] = tier.drops[i];
            c.save();
            c.translate(x + 0.35 * wave(3.6, i), cy + 0.8 * wave(3.6, index + i));
            c.rotate(-0.28);
            fill(drop, radial(-0.8, -1.1, 4.4, [
              [0, alpha("#def7df", 0.78)],
              [0.38, alpha("#9edcc7", 0.32)],
              [0.83, alpha("#416c62", 0.53)],
              [1, alpha("#b6e8d9", 0.54)]
            ]));
            stroke(drop, alpha("#245b4d", 0.4), 0.8);
            c.restore();
          }
        }
        c.restore();
        stroke(tier.body, firInk, 4.05);
        drawOrnament(tier, index, impulse);
      }

      function drawBow() {
        c.save();
        c.translate(134, 174);
        fill(ribbon.bezel, linear(-9, -11, 9, 10, [
          [0, ambient("#d6ad74", "#a4815f")],
          [0.59, ambient("#976345", "#80533f")],
          [1, ambient("#bc895c", "#926e55")]
        ]));
        stroke(ribbon.bezel, warmInk, 2.1);
        stroke(ribbon.slot, ambient("#704b35", "#563b35"), 2.9);
        oval(0, -7, 1.1, 1.05, mix("#d5a762", "#ffdd8b", lit(0)));

        c.translate(rebound * 0.85, pull * 6.2 + rebound * 1.15);
        c.rotate(-0.047 + pull * 0.102 + rebound * 0.029);
        const lining = linear(-20, 1, 20, 29, [
          [0, ambient("#aa334e", "#85334c")],
          [0.51, ambient("#cf4d5f", "#ab4055")],
          [1, ambient("#852d47", "#692940")]
        ]);
        c.save();
        c.rotate(0.07 * wave(3.1, 0.4) * (0.38 + wind) - 0.13 * pull - 0.11 * rebound);
        fill(ribbon.tailLeft, lining);
        stroke(ribbon.tailLeft, berryInk, 2.5);
        c.restore();
        c.save();
        c.rotate(-0.065 * wave(3.1, 1.05) * (0.38 + wind) + 0.14 * pull + 0.13 * rebound);
        fill(ribbon.tailRight, lining);
        stroke(ribbon.tailRight, berryInk, 2.5);
        c.restore();

        c.scale(1 - pull * 0.035, 1 + pull * 0.045);
        fill(ribbon.left, linear(-32, -13, -12, 12, [
          [0, ambient("#ef7476", "#c85a65")],
          [0.45, mix(ambient("#d54d62", "#ad4055"), "#bf5b66", wear * 0.23)],
          [1, ambient("#972e48", "#74283f")]
        ]));
        fill(ribbon.right, linear(24, -17, 24, 13, [
          [0, ambient("#e96d72", "#c05260")],
          [0.56, ambient("#c8435a", "#9d354e")],
          [1, ambient("#8d2b48", "#6e293f")]
        ]));
        fill(ribbon.folds, linear(0, -6, 0, 9, [
          [0, alpha("#742540", 0.06)],
          [1, alpha("#6e263e", 0.55)]
        ]));
        stroke(ribbon.left, berryInk, 3.05);
        stroke(ribbon.right, berryInk, 3.05);
        stroke(ribbon.shine, alpha("#ffb194", 0.55 - wear * 0.16), 1.7);

        fill(ribbon.knot, linear(-6, -8, 7, 8, [
          [0, ambient("#fff0bd", "#e9d19d")],
          [0.58, ambient("#ddb074", "#bb9262")],
          [1, ambient("#ad754a", "#95654d")]
        ]));
        stroke(ribbon.knot, warmInk, 2.25);
        stroke(ribbon.key, ambient("#9e6b45", "#805943"), 1.9);
        c.restore();
      }

      function drawStar() {
        const turn = smooth(0.44, 0.60, use) * (1 - smooth(0.77, 0.99, use));
        const starLight = smooth(0.51, 0.66, use) * (1 - smooth(0.80, 0.99, use));
        const yaw = -0.21 + 0.07 * wave(4.9, 0.6) +
          0.36 * turn * Math.sin((use - 0.43) * 9.5);
        const roll = -0.095 + 0.028 * wave(4.9, 1.3) +
          turn * (0.14 + 0.12 * Math.sin((use - 0.45) * 13));
        const points = [];
        for (let i = 0; i < 10; i++) {
          const angle = -Math.PI * 0.5 + i * Math.PI / 5;
          const size = i % 2 === 0 ? 26.4 : 12.15;
          const x = Math.cos(angle) * size * Math.cos(yaw);
          const y = Math.sin(angle) * size;
          points.push([
            x * Math.cos(roll) - y * Math.sin(roll),
            y * Math.cos(roll) + x * Math.sin(roll)
          ]);
        }

        fill(starPost, linear(121, 52, 135, 64, [
          [0, ambient("#efd398", "#d1ae78")],
          [0.58, ambient("#c19562", "#aa7d54")],
          [1, ambient("#a06d45", "#815342")]
        ]));
        stroke(starPost, warmInk, 2.55);
        c.save();
        c.translate(126, 39.8 - turn * 0.55);
        const front = roundedStar(points, 0, 0);
        const depth = new Path2D();
        for (let i = 0; i <= 5; i++) {
          depth.addPath(roundedStar(points, (5.7 + yaw * 5.6) * i / 5, 3.45 * i / 5));
        }
        stroke(depth, ambient("#805632", "#6f4937"), 3.85);
        fill(depth, linear(-23, -17, 23, 24, [
          [0, ambient("#edd09c", "#c9aa81")],
          [0.6, ambient("#b88049", "#976641")],
          [0.86, ambient("#a96c41", "#89553f")],
          [1, ambient("#e2ae74", "#bd8d65")]
        ]));

        fill(front, linear(-18, -21, 20, 22, [
          [0, mix(ambient("#fff1c8", "#f0dbab"), "#fff9db", starLight)],
          [0.45, mix(ambient("#efce87", "#cba769"), "#ffe9a6", starLight * 0.88)],
          [1, mix(ambient("#c69152", "#a6754c"), "#eebd6d", starLight * 0.8)]
        ]));
        c.save();
        c.clip(front);
        for (let i = 0; i < 10; i += 2) {
          const facet = new Path2D();
          facet.moveTo(-0.9 + yaw * 2, -1.5);
          facet.lineTo(...points[i]);
          facet.lineTo(...points[i + 1]);
          facet.closePath();
          fill(facet, alpha("#9a5e37", i < 5 ? 0.15 : 0.08));
        }
        const shineX = -8 + turn * 15;
        oval(shineX, -9, 20, 20, radial(shineX, -9, 20, [
          [0, alpha("#fff8dc", 0.23 + 0.39 * starLight + (night ? 0.04 : 0))],
          [0.55, alpha("#fff4c4", 0.12 + 0.15 * starLight)],
          [1, alpha("#fff3bf", 0)]
        ]));
        c.restore();
        stroke(front, linear(-18, -21, 23, 21, [
          [0, ambient("#fff6d8", "#ebd3a1")],
          [0.51, ambient("#eac185", "#c49966")],
          [1, ambient("#a36b41", "#86563d")]
        ]), 1.7);
        c.restore();
      }

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";
      drawBucket();

      for (let index = 0; index < tiers.length; index++) {
        const tier = tiers[index];
        const start = lightOn[index] - 0.035;
        const impulse = smooth(start, start + 0.045, use) *
          (1 - smooth(start + 0.10, start + 0.24, use)) *
          Math.sin((use - start) * 32);
        const sway = wave(4.6, index * 0.62) * (0.008 + (rain ? 0.021 : 0.035) * wind);
        const angle = sway * (0.43 + index * 0.26) + impulse * (0.014 + index * 0.005);
        c.save();
        c.translate(127, tier.pivot);
        c.rotate(angle);
        c.scale(1 + 0.009 * impulse, 1 - (0.015 + index * 0.004) * impulse);
        c.translate(-127, -tier.pivot);
        drawTier(tier, index, impulse);
        if (index === 0) drawBow();
        if (index === 2) drawStar();
        c.restore();
      }

      c.restore();
    };
  })()
});