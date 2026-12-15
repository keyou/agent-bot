Kaka.define({
  type: "object",
  name: "香草烤鸡",
  use: "harvest",
  draw: (() => {
    const paths = new Map();

    function path(data) {
      if (typeof data !== "string") return data;
      if (!paths.has(data)) paths.set(data, new Path2D(data));
      return paths.get(data);
    }

    const plateWall = `
      M 18 173 C 16 184 21 195 35 203
      C 55 216 92 221.8 128 221.8 C 167 221.8 202 216 222 203
      C 233 196 239 185 238 173 L 18 173 Z
    `;
    const plateLip = `
      M 18 174 C 18 151 67 133 128 133 C 187 133 238 151 238 174
      C 238 195 189 213 128 213 C 67 213 18 195 18 174 Z
    `;
    const plateBand = `
      M 22 174 C 22 154 70 137 128 137 C 186 137 234 154 234 174
      C 234 193 186 208.6 128 208.6 C 70 208.6 22 193 22 174 Z
    `;
    const plateWell = `
      M 34 173 C 34 156 76 143 128 143 C 180 143 222 156 222 173
      C 222 189 180 201.8 128 201.8 C 76 201.8 34 189 34 173 Z
    `;

    const whole = `
      M 46 141 C 40 124 45 101 60 84 C 76 66 103 52 130 54
      C 154 55 171 67 182 86 C 189 97 191 109 194 117
      C 198 125 204 128 208 140 C 215 158 201 176 180 183
      C 158 190 132 191 104 186 C 75 182 53 168 46 141 Z
    `;
    const shared = `
      M 46 141 C 40 124 45 101 60 84 C 76 66 103 52 130 54
      C 154 55 171 67 182 86 C 189 97 187 105 180 112
      C 175 117 180 121 191 125 C 201 129 206 133 208 141
      C 214 158 201 176 180 183 C 158 190 132 191 104 186
      C 75 182 53 168 46 141 Z
    `;
    const portion = `
      M 63 155 C 57 142 61 126 76 112 C 90 99 106 93 119 94
      C 134 95 144 104 154 116 L 175 141
      C 184 153 183 166 172 176 C 156 188 121 190 94 184
      C 78 180 68 172 63 155 Z
    `;
    const sharedCut = `
      M 173 77 C 180 82 187 91 188 100 C 188 106 184 109 180 113
      C 175 118 182 123 193 126 C 185 132 171 124 165 117
      C 158 108 161 102 167 96 C 172 91 176 85 173 77 Z
    `;
    const portionCut = `
      M 111 103 C 120 98 130 101 141 110 C 152 120 164 131 172 144
      C 179 155 175 165 164 174 C 150 184 128 185 112 181
      C 103 178 98 172 100 162 C 103 149 110 138 113 126
      C 116 116 111 109 111 103 Z
    `;
    const wing = `
      M 58 131 C 64 121 74 116 84 119 C 95 122 99 132 107 137
      C 114 141 120 140 128 136 C 128 145 120 152 111 156
      C 107 164 98 171 88 171 C 73 172 62 165 57 154
      C 54 147 54 138 58 131 Z
    `;
    const drumstick = `
      M -29 -6 C -28 -20 -12 -28 4 -25 C 20 -22 27 -14 39 -12
      C 49 -10 57 -16 65 -13 C 73 -10 75 -2 71 4
      C 67 10 55 10 46 13 C 34 16 24 27 8 32 C -8 37 -23 31 -28 18
      C -31 12 -31 2 -29 -6 Z
    `;
    const paper = `
      M 58 -9 C 63 -11 70 -12 74 -16 Q 78 -20 81 -18 L 83 -15
      Q 88 -18 90 -13 L 90 -10 Q 96 -11 95 -6 L 93 -2
      Q 97 1 94 5 L 91 7 Q 94 11 90 14 L 86 13
      Q 87 18 82 18 C 75 17 70 12 62 12 Q 58 12 57 8
      L 56 -4 Q 56 -8 58 -9 Z
    `;

    const tau = Math.PI * 2;
    const unit = value => Math.max(0, Math.min(1, value));
    const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
    const fract = value => value - Math.floor(value);

    function smooth(lo, hi, value) {
      const x = unit((value - lo) / (hi - lo));
      return x * x * (3 - 2 * x);
    }

    return function draw(c, env = {}, r = {}, a) {
      const time = Math.max(-1e7, Math.min(1e7, finite(r.time, 0)));
      const last = r.stage === "worn";
      const served = r.stage === "used";
      const full = !last && !served;
      const body = last ? portion : served ? shared : whole;
      const night = Boolean(env.night);
      const snow = env.snow || env.sky === "snow";
      const rain = !snow && (env.rain || env.sky === "rain");
      const sun = !night && !snow && !rain && (env.sun || env.sky === "sun");
      const cold = unit((18 - finite(env.temperature, snow ? -2 : rain ? 13 : 20)) / 23);
      const wind = unit(finite(env.wind, 0));
      const warmth = (last ? 0.67 : served ? 0.83 : 1) * (1 - 0.12 * unit(finite(r.phase, 0)));
      const using = r.action === "use";
      const duration = 2.5;
      let cycle = fract(time / duration) * duration;
      let action = using ? 1 : 0;

      if (a && a.state) {
        let brush = a.state.roastBrush;
        if (!brush || time < brush.last) {
          brush = { last: time, start: time, stop: time - 1, active: false };
          a.state.roastBrush = brush;
        }
        if (using && !brush.active) brush.start = time;
        if (!using && brush.active) brush.stop = time;
        brush.last = time;
        brush.active = using;
        cycle = (time - brush.start) % duration;
        action = using ? 1 : 1 - smooth(0, 0.38, time - brush.stop);
      }

      const aroma = action * smooth(0.32, 0.83, cycle) * (1 - smooth(1.27, 2.2, cycle));
      const breeze = Math.sin(time * 2.1) * (0.45 + 1.65 * wind) + 1.2 * wind;
      const light = sun ? 1 : rain || snow ? 0.63 : 0.8;

      function settle(delay) {
        const t = cycle - delay;
        return action * smooth(0, 0.11, t) * (1 - smooth(0.32, 0.94, t)) * Math.sin(t * 15);
      }

      function linear(x0, y0, x1, y1, ...stops) {
        const g = c.createLinearGradient(x0, y0, x1, y1);
        for (const [offset, color] of stops) g.addColorStop(offset, color);
        return g;
      }

      function radial(x, y, radius, ...stops) {
        const g = c.createRadialGradient(x, y, 0, x, y, radius);
        for (const [offset, color] of stops) g.addColorStop(offset, color);
        return g;
      }

      function fill(data, color) {
        c.fillStyle = color;
        c.fill(path(data));
      }

      function line(data, color, width) {
        c.strokeStyle = color;
        c.lineWidth = width;
        c.stroke(path(data));
      }

      function shape(data, color, edge, width) {
        fill(data, color);
        line(data, edge, width);
      }

      function oval(x, y, rx, ry, color, angle = 0) {
        const p = new Path2D();
        p.ellipse(x, y, rx, ry, angle, 0, tau);
        fill(p, color);
      }

      function pose(x, y, angle, scale, drawPart) {
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(scale, scale);
        drawPart();
        c.restore();
      }

      function clip(data, drawPart) {
        c.save();
        c.clip(path(data));
        drawPart();
        c.restore();
      }

      function shade(x, y, rx, ry, center, mid) {
        c.save();
        c.translate(x, y);
        c.scale(rx, ry);
        oval(0, 0, 1, 1, radial(0, 0, 1, [0, center], [0.55, mid], [1, "#73452100"]));
        c.restore();
      }

      function plate() {
        shape(plateWall, linear(22, 177, 140, 227,
          [0, "#eee0bb"], [0.46, "#d8c8a7"], [0.76, "#ac947e"], [1, "#957d70"]
        ), "#5d5143", 4.4);
        line("M 33 199 C 64 220 150 225 205 209", "#f4d6af88", 1.4);
        shape(plateLip, linear(52, 138, 174, 211,
          [0, "#fffaf0"], [0.53, "#fff0d3"], [1, "#cab798"]
        ), "#655744", 3.8);
        shape(plateBand, linear(38, 147, 175, 206,
          [0, "#77925b"], [0.38, "#54764d"], [0.79, "#365b45"], [1, "#28473a"]
        ), "#cda15b", 1.65);
        shape(plateWell, linear(112, 145, 124, 204,
          [0, "#c5b18f"], [0.32, "#e6d4b5"], [0.76, "#fff0d3"], [1, "#fff8e7"]
        ), "#e5b667", 1.65);
        line("M 37 158 C 51 148 73 143 97 140", "#fff0b8c4", 1.45);
        line("M 112 207 C 158 210 200 201 218 189", night ? "#dbac6eb5" : "#d5b17c9e", 1.35);
        line("M 52 190 C 63 195 81 199 94 199.5", "#fffaf0bd", 1.35);

        clip(plateWell, () => {
          shade(last ? 133 : 125, 172, last ? 66 : 88, 25, "#62402792", "#8a543a46");
          fill(`M 86 173 C 114 169 154 170 179 175
            C 193 178 195 184 180 187 C 164 190 153 186 137 188
            C 116 191 91 188 82 184 C 74 181 76 176 86 173 Z`,
            linear(108, 171, 131, 192, [0, "#a25a2b82"], [0.72, "#c5894558"], [1, "#dfb26718"]));
          line("M 132 188 C 145 186 159 190 171 187", "#ffe2a283", 1.35);
        });

        if (rain) {
          pose(29, 168, -0.44, 1, () => {
            oval(0, 0, 4.2, 2.55, "#334f48a6");
            oval(-0.6, -0.65, 3.6, 1.88, linear(-3, -2, 3, 2,
              [0, "#efffe6db"], [0.46, "#a8cabe96"], [1, "#719d9080"]
            ));
          });
          pose(218, 190, -0.42, 0.76, () => {
            oval(0, 0, 4.4, 2.55, "#304f45a0");
            oval(-0.55, -0.8, 3.6, 1.8, "#d0eee0c0");
          });
        }

        if (snow) {
          const frost = linear(24, 159, 49, 174, [0, "#fffbf1"], [1, "#d4d7cd"]);
          shape(`M 23 167 C 24 163 28 158 34 155
            C 37 154 40 156 38 158 C 36 160 32 161 31 165
            C 29 168 25 170 23 167 Z`, frost, "#7c8374", 1.25);
          shape(`M 217 192 C 220 189 225 185 229 184
            C 234 183 232 188 229 190 C 225 194 220 195 217 192 Z`,
            "#f3f0e4", "#818474", 1.2);
        }
      }

      function steam(index, originX, originY, offset, size) {
        const u = fract(time / (3.2 + index * 0.43) + offset);
        const presence = Math.sin(Math.PI * u);
        const drift = (6 + 17 * wind) * u;
        const x = originX + drift + Math.sin(tau * u + index) * (2.5 + 2 * wind);
        const y = originY - u * (16 + 10 * cold + 5 * aroma) * size;
        const rise = Math.min(y - 10, size * (18 + 9 * u + 7 * cold + 6 * aroma));
        const curl = (index % 2 === 0 ? -1 : 1) * (7 + 4 * u) * size;
        const tipX = x + curl * 0.21 + wind * 8;
        const tipY = y - rise;
        const width = (1.1 + 2.85 * presence + 1.6 * cold) * size;
        const p = new Path2D();
        p.moveTo(x, y);
        p.bezierCurveTo(x + curl * 0.78, y - rise * 0.22,
          x + curl, y - rise * 0.46, x + curl * 0.51, y - rise * 0.62);
        p.bezierCurveTo(x + curl * 0.14, y - rise * 0.76,
          tipX + 3, tipY + 5, tipX, tipY);
        p.bezierCurveTo(tipX + width, tipY + 3,
          x + curl * 0.38 + width, y - rise * 0.75, x + curl * 0.69 + width, y - rise * 0.6);
        p.bezierCurveTo(x + curl + width, y - rise * 0.41,
          x + curl * 0.72 + width, y - rise * 0.19, x, y);
        p.closePath();

        c.save();
        c.globalAlpha *= presence * warmth * (0.57 + 0.31 * cold + 0.28 * aroma) * Math.min(1, size + 0.16);
        fill(p, linear(x, tipY, x, y, [0, "#fff3e700"],
          [0.34, night ? "#ffdaa8b8" : "#fff7ebc9"],
          [0.66, night ? "#ffd8a4ca" : "#fff8ecc6"], [1, "#ffe1bd00"]));
        line(p, linear(x, tipY, x, y, [0, "#8e716100"],
          [0.4, night ? "#e5ac8056" : "#9e877c65"], [0.72, "#a1887950"], [1, "#8e716100"]), 0.85);
        c.restore();
      }

      function glaze(surface, start, end, y, width, delay) {
        const t = cycle - delay;
        const alpha = action * smooth(0.035, 0.23, t) * (1 - smooth(0.83, 1.16, t));
        if (alpha < 0.001) return;
        const x = start + (end - start) * smooth(0.04, 1.1, t);
        clip(surface, () => {
          c.globalAlpha *= alpha;
          c.fillStyle = linear(x - width, y - width * 0.42, x + width, y + width * 0.42,
            [0, "#ffd27d00"], [0.31, "#ffdca527"], [0.47, "#ffe6ad64"],
            [0.54, "#fff3c6b1"], [0.63, "#ffce7547"], [1, "#ffd27d00"]);
          c.fillRect(-110, -60, 360, 270);
        });
      }

      function cuff(flutter) {
        pose(58, 0, flutter, 1, () => {
          c.translate(-58, 0);
          shape(paper, linear(70, -20, 78, 18,
            [0, "#fffdf4"], [0.44, "#fff4e0"], [0.72, "#e8d4bd"], [1, "#bda495"]
          ), "#775849", 2.5);
          fill(`M 62 -6 Q 74 -10 82 -16 Q 78 -9 65 -1 Z
            M 63 0 Q 78 -3 92 -6 Q 84 0 65 4 Z
            M 64 5 Q 78 5 91 8 Q 84 10 67 8 Z
            M 65 8 Q 78 10 83 16 Q 75 14 65 11 Z`,
            linear(62, 2, 94, -5, [0, "#bd9d8aab"], [1, "#dbc5b28c"]));
          line("M 70 -10 Q 76 -12 80 -17 M 78 2 Q 87 1 92 -2", "#fffdf5dd", 1.3);
        });

        shape("M 57 -9 Q 59 -12 63 -11 C 61 -5 63 5 67 12 Q 64 14 61 12 C 57 6 55 -2 57 -9 Z",
          linear(56, -9, 66, 13, [0, "#eb6956"], [0.47, "#bc3f3b"], [1, "#832b32"]), "#772b2d", 1.35);

        pose(60, -10, flutter * 1.4, 1, () => {
          const red = linear(-8, -12, 7, 9,
            [0, "#f9836c"], [0.39, "#df554d"], [0.72, "#ba343c"], [1, "#852d36"]);
          shape("M -1 1 C -1 6 -5 9 -9 12 L -8 7 L -12 6 C -7 4 -5 2 -4 0 Z",
            "#a9323a", "#762a30", 1.45);
          shape("M 2 0 C 4 4 8 7 13 7 L 10 4 L 12 2 C 7 2 6 -1 4 -2 Z",
            "#c64044", "#762a30", 1.45);
          shape(`M 0 -1 C -4 -3 -6 -9 -10 -9 C -15 -9 -15 -2 -10 1
            C -7 3 -3 2 0 1 C 4 3 9 1 11 -3 C 14 -8 9 -11 5 -7
            C 3 -5 2 -3 0 -1 Z`, red, "#792a30", 1.65);
          line("M -11 -5 Q -8 -6 -4 -2 M 4 -3 Q 7 -7 9 -6", "#ffae8ec6", 1.15);
          oval(0.4, -0.1, 3.05, 2.85, red, -0.33);
          line("M -1.5 -1.1 Q 0 -2.3 1.6 -1.5", "#ffc09baa", 0.95);
        });
      }

      function leg(x, y, angle, scale, far) {
        const ripple = settle(far ? 0.27 : 0.34);
        const flutter = 0.049 * settle(far ? 0.45 : 0.54);
        pose(x, y + ripple * 0.9, angle + ripple * 0.033, scale, () => {
          shape(drumstick, linear(-16, -25, 17, 33,
            [0, far ? "#e9ad66" : "#f8c27b"], [0.28, far ? "#d88b43" : "#e7a052"],
            [0.56, "#c47738"], [0.8, "#aa552d"], [1, "#7b3725"]
          ), linear(-20, -23, 8, 32, [0, "#8c4b2b"], [1, "#572a22"]), far ? 4.5 : 3.3);
          clip(drumstick, () => {
            fill(drumstick, radial(-8, -13, 43,
              [0, "#ffd68b94"], [0.51, "#ef9c481c"], [1, "#ef9c4800"]));
            line("M -18 19 C -10 32 8 31 24 23", night ? "#f4a377b5" : "#e1955d94", 1.65);
            line("M -19 -10 C -13 -18 -3 -20 6 -17",
              linear(-19, -13, 8, -17, [0, "#ffe9b020"], [0.55, "#ffe9b0b5"], [1, "#fff3d000"]), 2.4);
            oval(13, 7, 11, 7, radial(11, 6, 12, [0, "#8b3f2a38"], [1, "#8b3f2a00"]), -0.23);
            line("M 26 -12 Q 39 -7 49 -9", "#ffcf886d", 1.35);
          });
          glaze(drumstick, -31, 79, -3, 21, far ? 0.2 : 0.32);
          cuff(flutter);
        });
      }

      function roast() {
        const press = settle(0.14);
        c.save();
        c.translate(118, 178);
        c.scale(1 + 0.009 * press, 1 - 0.017 * press);
        c.translate(-118, -178);

        shape(body, linear(80, 61, 169, 190,
          [0, "#ffd184"], [0.25, "#efab5b"], [0.52, "#d0863f"],
          [0.77, "#b36231"], [1, "#873e27"]
        ), linear(59, 62, 159, 190, [0, "#8a4b28"], [0.49, "#723b27"], [1, "#582c22"]), 4.35);

        clip(body, () => {
          fill(body, radial(last ? 92 : 97, last ? 119 : 88, 93,
            [0, sun ? "#ffe2a69f" : "#ffdb9b85"], [0.47, "#ffbd6750"], [1, "#ffbd6700"]));
          fill(body, radial(181, 162, 70,
            [0, "#78362c67"], [0.64, "#943f2d28"], [1, "#943f2d00"]));
          fill(body, radial(75, 154, 50,
            [0, night ? "#f9a77376" : "#ed8e4d4e"], [0.64, "#f5a96825"], [1, "#f5a96800"]));
          if (night) {
            fill(body, radial(60, last ? 127 : 87, 110,
              [0, "#ffc78857"], [0.65, "#ffb47117"], [1, "#ffb47100"]));
          }

          if (last) {
            shape(portionCut, linear(117, 106, 159, 178,
              [0, "#ffe9ba"], [0.35, "#f0cf98"], [0.71, "#dfae75"], [1, "#bd7854"]
            ), "#9b5937", 2.2);
            clip(portionCut, () => {
              fill(`M 117 106 C 129 109 137 121 138 134
                C 139 144 134 153 124 160 C 131 147 131 133 125 123
                C 123 117 118 112 117 106 Z`, "#fff3d0a6");
              line("M 130 109 C 145 119 152 131 154 144", "#fff0c891", 2.1);
              line("M 107 165 C 106 152 117 139 117 126", "#fff0c762", 1.7);
            });
            line("M 69 132 Q 79 112 102 103", "#fff0b9a9", 2.2);
          } else {
            c.save();
            c.globalAlpha *= light;
            fill(`M 62 106 C 71 85 92 70 117 65 C 130 62 146 64 153 70
              C 131 68 116 74 99 84 C 83 92 78 105 62 106 Z`,
              linear(88, 69, 104, 108, [0, "#fff0b3ac"], [0.57, "#ffe2a158"], [1, "#ffe2a100"]));
            line("M 66 97 C 77 80 98 69 119 66",
              linear(65, 99, 122, 66, [0, "#ffe6a900"], [0.54, "#fff2c3d3"], [1, "#fff5d514"]), 2.5);
            c.restore();

            shade(153, 115, 23, 15, "#a8482732", "#ad542518");
            shade(86, 108, 18, 11, "#b7632e37", "#c0752d16");
            oval(111, 94, 3.2, 1.05, "#766038bb", -0.54);
            oval(127, 103, 2.25, 0.95, "#745731b0", 0.45);
            oval(143, 94, 2.05, 0.92, "#995331b5", -0.28);
            oval(151, 98, 1.25, 0.75, "#934c29a1");

            if (served) {
              shape(sharedCut, linear(171, 86, 184, 126,
                [0, "#ffdfaa"], [0.56, "#ecc18c"], [1, "#b97047"]
              ), "#a9683d", 1.9);
              line("M 173 100 C 168 107 168 115 178 120", "#fff0c4b4", 1.7);
            }
          }

          line(last ? "M 73 169 C 88 182 113 187 133 184" : "M 51 148 C 60 170 81 180 102 183",
            "#f4aa708e", 1.7);
        });

        if (!last) {
          shape(wing, linear(64, 118, 100, 174,
            [0, "#eda657"], [0.45, "#dc8d43"], [0.75, "#bc682f"], [1, "#914727"]
          ), linear(67, 119, 101, 170, [0, "#a35e31"], [1, "#713922"]), 2.45);
          line("M 60 140 C 62 129 71 123 81 123", "#ffd898a2", 1.8);
          line("M 65 160 C 72 167 85 169 97 165", "#efa76999", 1.5);
          line("M 103 148 Q 109 150 117 145", "#9c502c9c", 1.55);
          glaze(wing, 48, 135, 145, 18, 0.12);
        }

        glaze(body, last ? 61 : 37, 211, last ? 125 : 105, 31, 0);
        c.restore();
      }

      function orange(x, y, angle, scale, delay) {
        const nudge = settle(delay);
        pose(x, y - nudge * 1.3, angle + nudge * 0.035, scale, () => {
          shape(`M -23 1 C -20 -10 -12 -19 0 -19 C 12 -19 21 -11 24 0
            Q 25 4 21 6 C 12 11 -11 11 -20 7 Q -25 5 -23 1 Z`,
            linear(-12, -18, 11, 10, [0, "#ffc46b"], [0.48, "#ef973a"], [1, "#b95927"]), "#944823", 2.2);
          fill(`M -21 1 C -18 -10 -10 -17 0 -17 C 10 -17 19 -10 21 0
            C 14 6 -11 8 -21 1 Z`, "#ffe1a1");
          fill(`M -18.5 0 C -15 -9 -9 -14.5 0 -14.5 C 9 -14.5 16.5 -9 18.5 0
            C 9 4.3 -10 5.8 -18.5 0 Z`,
            linear(-10, -14, 10, 4, [0, "#ffba58"], [0.53, "#fa9135"], [1, "#e97428"]));
          line("M -13 -8 L -0.5 3 M -5.5 -13.5 L -0.5 3 M 4 -14 L -0.5 3 M 13 -8 L -0.5 3",
            "#ffdc95e8", 1.28);
          line("M -16 -5 Q -12 -11 -7 -12 M 6 -11 Q 11 -10 14 -6", "#fff1b99b", 1.15);
          line("M -13 7 Q 2 10 16 6.5", "#ffbe627d", 1.1);
        });
      }

      function potato(x, y, scale, angle, delay) {
        const nudge = settle(delay);
        pose(x, y - nudge * 1.1, angle + nudge * 0.048, scale, () => {
          shape(`M -13 1 C -14 -6 -7 -11 1 -12 C 7 -13 12 -9 14 -4
            C 16 2 12 7 6 9 C -3 12 -11 8 -13 1 Z`,
            linear(-9, -11, 8, 10, [0, "#f9d68a"], [0.44, "#e9bb68"], [0.72, "#c38a47"], [1, "#9f6239"]),
            "#835032", 2.2);
          fill(`M -10 0 C -11 -5 -5 -9 1 -10 C 8 -11 10 -7 10 -3
            C 7 -1 4 2 -2 3 C -6 4 -9 2 -10 0 Z`,
            linear(-7, -8, 5, 4, [0, "#fff0b4b8"], [1, "#ffd58c40"]));
          oval(6, 2.5, 3.4, 1.5, "#a25b336e", -0.34);
          oval(-3, -3, 1.35, 0.8, "#ad703d99", 0.24);
          line("M -8 -4 Q -4 -8 1 -8.2", "#fff5c99f", 1.3);
        });
      }

      function tomato(x, y, scale, angle, delay) {
        const nudge = settle(delay);
        pose(x, y - 1.55 * nudge, angle + 0.06 * nudge, scale, () => {
          shape(`M -11 -3 C -9 -9 -3 -11 4 -9 C 10 -8 13 -3 12 3
            C 11 10 4 12 -2 11 C -8 10 -13 5 -11 -3 Z`,
            radial(-4, -5, 21, [0, "#ffab7f"], [0.38, "#f17451"], [0.7, "#cc4a37"], [1, "#8f302a"]),
            "#7d342b", 2.3);
          fill(`M -7 -7 Q -2 -10 0 -7 Q 3 -10 7 -9 L 4 -6 L 8 -3
            Q 3 -3 0 -5 L -4 -2 L -3 -6 Z`,
            linear(-3, -9, 5, -3, [0, "#7c8e46"], [1, "#425438"]));
          line("M -8 -1 Q -8 -4 -5 -5", "#ffe7b5bb", 1.65);
          line("M 2 9 Q 7 8 9 5", "#f78b6b87", 1.2);
        });
      }

      function rosemary(x, y, angle, scale, delay) {
        const bend = breeze + 3.2 * settle(delay) + (env.hover ? 0.8 * Math.sin(time * 4.2) : 0);
        pose(x, y, angle, scale, () => {
          const curve = fraction => bend * fraction * fraction - 2.5 * Math.sin(Math.PI * fraction);
          const stem = new Path2D();
          stem.moveTo(0, 0);
          stem.quadraticCurveTo(22, -4, 53, bend);
          line(stem, "#465938", 2.25);
          for (let i = 0; i < 5; i++) {
            const u = 0.15 + i * 0.157;
            const px = 52 * u;
            const py = curve(u);
            const length = 15.5 - 6 * u;
            for (const side of [1, -1]) {
              const tipX = px + length * (side === 1 ? 1 : 0.84);
              const tipY = py + side * (10.5 - 5 * u) + bend * 0.28;
              const leaf = new Path2D();
              leaf.moveTo(px - 2, py);
              leaf.quadraticCurveTo(px + 3, tipY - side * 0.2, tipX, tipY);
              leaf.quadraticCurveTo(px + 9, py + side * 3.3, px - 2, py);
              leaf.closePath();
              shape(leaf, linear(px, py, tipX, tipY,
                [0, "#465b3c"], [1, side === -1 ? "#a1ab61" : "#768f55"]), "#475b3d", 0.8);
            }
          }
          const tip = new Path2D();
          tip.moveTo(44, curve(0.84));
          tip.quadraticCurveTo(47, bend - 5, 57, bend - 1.6);
          tip.quadraticCurveTo(53, bend + 2, 44, curve(0.84));
          tip.closePath();
          shape(tip, "#91a35f", "#475b3d", 0.9);
        });
      }

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";

      steam(0, last ? 99 : 94, last ? 114 : 81, 0.19, 1);
      steam(1, last ? 129 : 131, last ? 114 : 81, 0.63, 0.83);
      if (cold > 0.2 || aroma > 0.05) {
        c.save();
        c.globalAlpha *= Math.max(smooth(0.2, 0.82, cold), aroma * 0.83);
        steam(2, last ? 144 : 151, last ? 120 : 91, 0.39, 0.73);
        c.restore();
      }

      plate();
      if (full) {
        rosemary(212, 165, -1.86, 0.58, 0.63);
        leg(146, 111, -0.55, 0.83, true);
      }

      roast();
      leg(last ? 147 : 145, last ? 154 : 150, last ? -0.22 : -0.17, last ? 0.89 : 1, false);

      orange(last ? 58 : 53, last ? 184 : 180, -0.21, 0.94, 0.44);
      if (full) orange(70, 187, 0.09, 0.74, 0.52);
      rosemary(last ? 87 : 92, 195, last ? -0.20 : -0.25, last ? 0.89 : 1, 0.53);

      if (full) potato(190, 177, 0.84, -0.28, 0.52);
      potato(last ? 173 : 165, last ? 188 : 190, 0.97, -0.15, 0.48);
      tomato(last ? 202 : 205, last ? 177 : 174, 0.96, -0.24, 0.58);
      if (!last) tomato(188, 192, full ? 0.78 : 0.66, 0.35, 0.65);

      c.restore();
    };
  })()
});