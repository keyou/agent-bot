Kaka.define({
  name: "雪人",
  type: "object",
  use: "harvest",
  draw(c, env = {}, r = {}, a) {
    const tau = Math.PI * 2;
    const number = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
    const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));
    const fraction = value => value - Math.floor(value);
    const time = clamp(number(r.time), -1e9, 1e9);
    const wave = (period, offset = 0) => Math.sin(tau * fraction(time / period + offset));

    function smooth(low, high, value) {
      const u = clamp((value - low) / (high - low));
      return u * u * (3 - 2 * u);
    }

    const sunny = !env.night && (env.sun || env.sky === "sun");
    const snowy = env.snow || env.sky === "snow";
    const rainy = !snowy && (env.rain || env.sky === "rain");
    const wind = clamp(number(env.wind));
    const dim = env.night ? 0.86 : rainy ? 0.24 : snowy ? 0.16 : sunny ? 0 : 0.12;

    function tone(day, dusk) {
      const light = parseInt(day.slice(1), 16);
      const dark = parseInt(dusk.slice(1), 16);
      const channel = shift => {
        const first = (light >> shift) & 255;
        const second = (dark >> shift) & 255;
        return Math.round(first + (second - first) * dim);
      };
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    function stops(gradient, colors) {
      colors.forEach(([offset, color]) => gradient.addColorStop(offset, color));
      return gradient;
    }

    function linear(x0, y0, x1, y1, ...colors) {
      return stops(c.createLinearGradient(x0, y0, x1, y1), colors);
    }

    function radial(x0, y0, r0, x1, y1, r1, ...colors) {
      return stops(c.createRadialGradient(x0, y0, r0, x1, y1, r1), colors);
    }

    function paint(shape, fill, edge, width = 2.4) {
      const path = typeof shape === "string" ? new Path2D(shape) : shape;
      if (fill) {
        c.fillStyle = fill;
        c.fill(path);
      }
      if (edge) {
        c.lineWidth = width;
        c.strokeStyle = edge;
        c.stroke(path);
      }
      return path;
    }

    function oval(x, y, rx, ry, fill, edge, width, rotation = 0) {
      const path = new Path2D();
      path.ellipse(x, y, rx, ry, rotation, 0, tau);
      return paint(path, fill, edge, width);
    }

    function at(x, y, angle, draw) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      draw();
      c.restore();
    }

    function inside(path, draw) {
      c.save();
      c.clip(path);
      draw();
      c.restore();
    }

    function opacity(alpha, draw) {
      c.save();
      c.globalAlpha *= alpha;
      draw();
      c.restore();
    }

    const memo = a && a.state;
    const dt = clamp(number(a && a.dt), 0, 0.08);
    function settle(key, target, speed) {
      if (!memo) return target;
      const before = memo[key];
      const next = Number.isFinite(before) && dt > 0
        ? target + (before - target) * Math.exp(-speed * dt)
        : target;
      memo[key] = Math.abs(next - target) < 0.001 ? target : clamp(next);
      return memo[key];
    }

    const phase = smooth(0, 1, number(r.phase));
    const life = r.stage === "worn" ? 0.34 + 0.57 * phase
      : r.stage === "used" ? 0.10 + 0.24 * phase : 0.10 * phase;
    const warmth = smooth(-2, 19, number(env.temperature, 3));
    const melt = clamp(life * (1 + 0.07 * warmth) + 0.07 * clamp(number(r.wear)));
    const grip = settle("snowmanGrip", r.action === "use" ? 1 : 0, 6.5);
    const dust = settle("snowmanHatSnow", snowy ? 1 : 0, snowy ? 2.7 : 1.6);
    const lift = grip * (0.92 + 0.08 * wave(2.05, 0.21));
    const flow = smooth(0.51, 0.94, lift);
    const breath = wave(4.3);
    const bodyWidth = 1 - 0.083 * melt + 0.017 * lift;
    const bodyHeight = 1 - 0.226 * melt - 0.021 * lift + 0.008 * breath;
    const bodyShear = 0.012 * wave(4.3, 0.13) - 0.049 * lift;
    const baseX = 108;
    const baseY = 221.75;

    function bodyPoint(x, y) {
      return {
        x: baseX + (x - baseX) * bodyWidth + (y - baseY) * bodyShear,
        y: baseY + (y - baseY) * bodyHeight
      };
    }

    const neck = bodyPoint(108, 143);
    const potMount = bodyPoint(153, 178);
    const potX = potMount.x + 3 + 5 * lift;
    const potY = potMount.y + 1 - 9 * lift + 0.8 * wave(4.3, -0.10);
    const wrist = -0.123 + 0.764 * lift + 0.024 * wave(2.05, 0.03) * grip
      + 0.023 * wave(4.3, -0.09) * (1 - grip);
    const roseTilt = 0.60;

    function potPoint(x, y) {
      const cos = Math.cos(wrist);
      const sin = Math.sin(wrist);
      return { x: potX + x * cos - y * sin, y: potY + x * sin + y * cos };
    }

    const outlet = potPoint(48 + 5.4 * Math.sin(roseTilt), -23 - 5.4 * Math.cos(roseTilt));
    const snowEdge = tone("#80666c", "#685762");
    const redEdge = tone("#702839", "#572739");
    const brassEdge = tone("#754b32", "#5e3c33");
    const snowWhite = tone(sunny ? "#fffdfa" : "#fffaf1", "#e9deda");
    const snowCream = tone("#f7edde", "#d5c6c8");
    const snowShade = tone("#e4cdd0", "#b49da9");
    const snowDeep = tone("#b997a5", "#927a8b");
    const rim = tone("#fff3e5", "#dcc9cc");
    const coal = tone("#3f293d", "#352337");
    const redLight = tone("#f27e6b", "#cd6261");
    const red = tone("#d34b47", "#aa3f49");
    const redShade = tone("#9b3244", "#783147");
    const redDeep = tone("#802c40", "#62283d");
    const honey = tone("#efba62", "#c29759");
    const gold = tone("#cc8c42", "#9b6c42");
    const goldShade = tone("#97603b", "#784d3c");
    const brassLight = tone("#ffdfa0", "#ebc488");

    function drawBody() {
      c.save();
      c.translate(baseX, baseY);
      c.transform(bodyWidth, 0, bodyShear, bodyHeight, 0, 0);
      c.translate(-baseX, -baseY);
      const body = paint(
        `M 103 123 C 129 121 151 134 166 154
         C 182 174 181 194 169 207 C 158 219 138 221.75 112 221.75
         C 90 221.75 69 221.75 55 213 C 40 204 35 189 40 172
         C 46 147 74 126 103 123 Z`,
        radial(78, 155, 3, 98, 166, 83,
          [0, snowWhite], [0.38, snowCream], [0.75, snowShade], [1, snowDeep]),
        snowEdge, 4.4
      );
      inside(body, () => {
        paint(
          `M 50 141 C 78 149 126 150 159 137 L 172 154
           C 147 177 86 178 50 155 Z`,
          linear(101, 144, 101, 176,
            [0, "rgba(105,51,66,.29)"], [1, "rgba(105,51,66,0)"])
        );
        opacity(sunny ? 0.78 : 0.57, () => {
          paint(
            `M 47 173 C 51 162 60 155 70 151
             C 58 159 54 167 50 178 C 48 183 45 181 47 173 Z`, rim
          );
        });
        opacity(0.55, () => {
          paint("M 126 217 C 143 216 157 211 166 202", null, rim, 1.7);
        });
        opacity(smooth(0.34, 0.94, melt) * (0.55 + warmth * 0.28), () => {
          paint(
            `M 64 210 C 81 218 102 216 119 217 C 127 217 129 219 122 219.5
             C 99 220 79 220 64 214 Q 60 212 64 210 Z`,
            linear(85, 208, 85, 221,
              [0, "rgba(255,244,223,0)"], [0.7, rim], [1, "rgba(185,144,166,.32)"])
          );
        });
      });
      oval(95.5, 199.5, 8, 8.6, "rgba(111,64,78,.15)");
      oval(94.5, 198, 5.8, 7,
        linear(92, 192, 98, 204, [0, tone("#906473", "#765565")], [1, coal]),
        coal, 1.6, -0.19);
      oval(93, 195.2, 1.35, 1, "rgba(255,233,219,.66)");
      c.restore();
    }

    function drawFarArm() {
      const shoulder = bodyPoint(151, 151);
      const hand = potPoint(18, 3);
      const { x, y } = shoulder;
      const { x: hx, y: hy } = hand;
      paint(
        `M ${x - 5} ${y - 5} C ${x + 8} ${y - 8} ${hx - 7} ${hy - 15} ${hx + 1} ${hy - 10}
         C ${hx + 15} ${hy - 6} ${hx + 11} ${hy + 10} ${hx + 1} ${hy + 13}
         C ${hx - 13} ${hy + 15} ${x - 6} ${y + 15} ${x - 8} ${y + 7} Q ${x - 10} ${y} ${x - 5} ${y - 5} Z`,
        linear(x, y - 8, hx + 7, hy + 15, [0, snowCream], [0.6, snowShade], [1, snowDeep]),
        snowEdge, 3.5
      );
    }

    function bead(x, y, size) {
      at(x, y, -0.18, () => {
        c.scale(size, size);
        paint("M 0 -4 C 1.2 -1.7 3 0.2 3 2.1 C 3 5 -3 5 -3 2.1 C -3 0.2 -1.2 -1.7 0 -4 Z",
          linear(-2, -2, 2, 4, [0, "rgba(255,254,233,.86)"], [1, "rgba(181,211,208,.46)"]),
          "rgba(101,76,91,.49)", 0.8);
        oval(-1, 1.1, 0.65, 1.05, "rgba(255,252,234,.77)");
      });
    }

    function drawHat() {
      paint(
        `M 58 64 C 51 54 51 44 57 37 C 62 30 71 29 79 33
         C 85 23 95 17 108 17 C 133 16 150 32 154 52
         C 156 60 155 66 151 70 C 127 75 86 73 58 64 Z`,
        radial(91, 29, 2, 102, 35, 66,
          [0, redLight], [0.36, red], [0.76, redShade], [1, redDeep]),
        redEdge, 4.4
      );
      paint(
        `M 82 34 C 93 20 116 17 133 27
         C 119 22 101 24 89 35 Q 83 41 82 34 Z`,
        linear(86, 26, 131, 32, [0, "rgba(255,199,166,.65)"], [1, "rgba(255,192,169,0)"])
      );
      paint("M 61 44 C 66 38 74 38 80 43", null, tone("#b53b45", "#8c3445"), 2.1);
      const pomY = 43 + 1.2 * wave(3.2, -0.08) + dust;
      oval(51, pomY, 11.4, 11.2,
        radial(47, pomY - 4, 0.5, 51, pomY, 13,
          [0, snowWhite], [0.59, snowCream], [1, snowDeep]),
        snowEdge, 3.3, -0.22);
      paint(
        `M 53 62 C 64 55 83 57 102 55 C 124 53 139 48 151 53
         C 158 56 162 64 157 71 C 151 79 130 84 103 86
         C 81 87 62 84 53 77 C 47 72 48 66 53 62 Z`,
        linear(69, 53, 81, 86, [0, redLight], [0.42, red], [0.8, redShade], [1, redDeep]),
        redEdge, 4.1
      );
      paint(
        `M 55 66 C 65 59 88 62 111 59 C 124 58 137 54 148 56
         C 133 56 124 61 108 63 C 86 66 68 62 55 69 Z`,
        linear(56, 57, 153, 67,
          [0, "rgba(255,205,169,.61)"], [1, "rgba(255,181,157,.16)"])
      );
      paint("M 123 80 C 136 78 146 75 152 71", null, "rgba(245,152,145,.48)", 1.6);

      if (dust > 0.006) {
        opacity(smooth(0, 0.6, dust), () => {
          c.save();
          c.translate(0, 32);
          c.scale(1, 0.55 + 0.45 * dust);
          c.translate(0, -32);
          paint(
            `M 80 31 C 87 21 96 13 106 12.5 C 119 11 132 17 141 25
             C 146 30 150 36 147 40 C 144 44 139 41 135 37
             C 130 32 127 32 122 34 C 116 36 113 31 109 29
             C 104 26 100 30 96 33 C 91 37 88 35 84 38 C 79 41 76 37 80 31 Z`,
            linear(97, 15, 112, 41, [0, snowWhite], [0.62, snowCream], [1, snowShade]),
            snowEdge, 2.7
          );
          paint("M 87 27 C 97 15 109 14 119 17", null, "rgba(255,255,249,.74)", 1.8);
          c.restore();
        });
      }
      if (rainy) {
        bead(120, 64 + 1.9 * wave(2.4), 0.78);
        bead(141, 65.5, 0.54);
      }
    }

    function drawFace() {
      const head = paint(
        `M 107 50 C 137 48 156 63 165 87 C 175 112 165 135 142 145
         C 123 153 93 151 75 141 C 55 131 49 111 54 91
         C 60 66 81 52 107 50 Z`,
        radial(82, 86, 2, 103, 100, 75,
          [0, snowWhite], [0.43, snowCream], [0.77, snowShade], [1, snowDeep]),
        snowEdge, 4.4
      );
      inside(head, () => {
        paint(
          `M 46 68 L 170 61 L 171 77 C 142 97 78 99 47 84 Z`,
          linear(103, 74, 104, 96,
            [0, "rgba(110,56,75,.34)"], [1, "rgba(110,56,75,0)"])
        );
        paint("M 58 101 C 59 94 61 90 64 87", null, rim, sunny ? 2.5 : 1.6);
        paint("M 163 106 C 162 120 157 129 148 135", null, rim, 1.8);
      });
      opacity(env.night ? 0.77 : 1, () => {
        oval(85, 118, 14, 9,
          radial(85, 117, 0, 85, 118, 14,
            [0, "rgba(224,133,127,.29)"], [1, "rgba(224,133,127,0)"]));
        oval(154, 116, 10, 8,
          radial(154, 115, 0, 154, 116, 11,
            [0, "rgba(224,133,127,.24)"], [1, "rgba(224,133,127,0)"]));
      });
      const blinkClock = fraction(time / (env.night ? 4.2 : 5.1) + 0.39);
      const blink = 1 - 0.87 * (smooth(0.912, 0.936, blinkClock) * (1 - smooth(0.936, 0.977, blinkClock)));
      const facing = r.facing === -1 ? -1 : 1;
      const look = (env.kakaPresent || env.hover) ? clamp(number(env.kakaDx) * facing / 105, -1, 1) : 0;
      const down = lift * 1.9 + clamp(number(env.kakaDy) / 90, -1, 1) * Math.abs(look) * 0.8;

      function eye(x, y, size) {
        x += look * 1.45 * (1 - grip) + lift;
        y += down;
        oval(x, y, 5.15 * size, 7.25 * size * blink,
          linear(x - 2, y - 7, x + 2, y + 6, [0, tone("#65445c", "#554056")], [1, coal]),
          null, 0, -0.07 * blink);
        opacity(blink, () => {
          oval(x - 1.55 * size, y - 2.45 * size * blink, 1.42 * size, 1.56 * size * blink,
            tone("#fff3dc", "#ebd7d7"));
        });
      }

      eye(101, 100, 1);
      eye(143, 96.7, 0.88);
      paint("M 107 123 Q 114 132 124 126", null, tone("#895963", "#754f62"), 2.45);
      paint(
        `M 128 109 C 135 104 153 108 176 112 C 181 113 182 116 177 119
         C 164 125 144 128 133 124 C 125 122 123 114 128 109 Z`,
        linear(136, 105, 145, 127,
          [0, tone("#ffb65f", "#e69b5b")], [0.43, tone("#f38b3e", "#c97641")],
          [1, tone("#c05735", "#9c4b38")]),
        tone("#88462f", "#6c3b32"), 3.05
      );
      paint("M 132 112 C 138 109 143 110 149 111.5",
        null, tone("#ffd28a", "#e9b77b"), 1.9);
      paint("M 156 112 Q 158 115 155 118", null, "rgba(134,57,35,.58)", 1.8);
    }

    function drawUpper() {
      at(neck.x, neck.y, 0.019 * wave(4.3, -0.12) + 0.035 * lift + wind * 0.022, () => {
        c.scale(1 - 0.103 * melt, 1 - 0.126 * melt);
        c.translate(-108, -143);

        at(62, 148, 0.04 + 0.04 * wave(3.1, 0.11) + wind * (0.20 + 0.13 * wave(1.7, -0.19))
          - 0.11 * lift, () => {
          paint(
            `M -4 -6 C -12 1 -13 16 -21 27 C -24 32 -21 35 -16 36
             L 2 40 Q 9 41 11 34 C 14 22 17 9 12 1 Q 5 -5 -4 -6 Z`,
            linear(-15, 5, 16, 39, [0, redShade], [0.38, red], [0.7, red], [1, redDeep]),
            redEdge, 3.9
          );
          paint("M -12 18 Q -13 24 -17 30 Q -12 33 -4 34",
            null, "rgba(255,188,151,.55)", 2.0);
          paint("M -15 32 Q -6 36 4 35", null, "rgba(109,36,54,.46)", 2.0);
        });

        paint(
          `M 59 124 C 81 117 138 117 155 123 C 166 126 169 135 163 143
           L 64 147 C 52 146 49 132 59 124 Z`,
          redDeep, redEdge, 3.9
        );
        at(110, 139, 0.019 * wave(4.3, -0.20) + 0.033 * lift, () => {
          c.translate(-110, -139);
          drawFace();
          at(107, 72, -0.025 * wave(4.3, -0.25) + 0.022 * wind * wave(2.3) - 0.04 * lift, () => {
            c.translate(-107, -72);
            drawHat();
          });
        });

        paint(
          `M 59 127 C 67 136 90 143 116 142 C 136 142 152 137 159 130
           C 165 128 170 136 168 144 C 164 155 141 164 113 166
           C 88 167 62 158 55 147 C 49 139 52 130 59 127 Z`,
          linear(91, 130, 99, 169, [0, redLight], [0.39, red], [0.76, redShade], [1, redDeep]),
          redEdge, 4.0
        );
        paint(
          `M 59 134 C 78 149 118 154 150 141
           C 136 150 117 154 97 152 C 79 151 66 144 59 137 Z`,
          linear(60, 138, 149, 150,
            [0, "rgba(255,199,164,.64)"], [1, "rgba(255,169,152,.18)"])
        );
        paint("M 96 159 C 115 162 136 157 148 152", null, "rgba(113,32,53,.47)", 2.1);
        paint(
          `M 58 138 C 65 136 75 139 79 145 C 83 150 79 158 73 162
           C 67 165 56 160 51 155 C 47 149 51 141 58 138 Z`,
          linear(56, 139, 76, 161, [0, redLight], [0.48, red], [1, redShade]),
          redEdge, 3.2
        );
        paint("M 55 147 Q 59 141 66 143", null, "rgba(255,203,171,.58)", 2.0);
        if (rainy) bead(84, 152, 0.61);
      });
    }

    function drawStream() {
      if (flow < 0.005) return;
      const x = outlet.x;
      const y = outlet.y;
      const reach = Math.min(19 + 1.7 * wave(2.05, 0.39), 241 - x) * (0.39 + 0.61 * flow);
      const endX = x + reach;
      const endY = y + (211 - y) * (0.27 + 0.73 * flow);
      const bendX = x + reach * 0.82;
      const bendY = y - 3 + 3 * lift;
      const width = (2.2 + 0.5 * lift) * (0.62 + 0.38 * flow);

      opacity(smooth(0, 0.37, flow), () => {
        paint(
          `M ${x} ${y - width} Q ${bendX + width} ${bendY - width} ${endX + 1.4} ${endY - 2}
           Q ${endX + 1.1} ${endY + 2.7} ${endX - 0.5} ${endY + 1.2}
           Q ${bendX - width * 1.1} ${bendY + width * 1.4} ${x} ${y + width} Z`,
          linear(x, y, endX, endY,
            [0, "#8ddbce"], [0.38, "#6dd2ce"], [0.82, "#50bdc6"], [1, "rgba(79,182,196,.53)"]),
          "rgba(42,115,124,.56)", 1.1
        );
        paint(
          `M ${x + 1} ${y - width * 0.43}
           Q ${bendX + 0.4} ${bendY - 1.1} ${endX - 0.4} ${endY - 2}`,
          null, "rgba(224,255,238,.78)", 1.45
        );

        for (let i = 0; i < 2; i++) {
          const u = fraction(time / 0.79 + i * 0.53);
          const show = smooth(0.03, 0.19, u) * (1 - smooth(0.74, 1, u)) * smooth(0.55, 0.96, flow);
          const dropX = Math.min(244, endX + 2 + 1.7 * u + i * 1.7);
          const dropY = endY + 2 + 10 * u * u;
          opacity(show, () => {
            oval(dropX, dropY, 1.5 - 0.23 * i, 2.7 - 0.32 * i,
              linear(dropX - 1, dropY - 3, dropX + 1, dropY + 3,
                [0, "#c7f5e4"], [1, "#59b8c6"]),
              "rgba(42,115,124,.55)", 0.8, -0.18);
          });
        }
      });
    }

    function drawPot() {
      at(potX, potY, wrist, () => {
        const handle = "M -24 -15 C -37 -27 -49 -23 -48 -9 C -47 4 -38 13 -26 10";
        paint(handle, null, brassEdge, 11.6);
        paint(handle, null,
          linear(-49, -23, -32, 16, [0, brassLight], [0.45, gold], [1, goldShade]), 7.0);
        paint("M -32 -19 C -42 -25 -46 -19 -46 -13", null, "rgba(255,233,176,.74)", 1.6);

        paint(
          `M 22 1 C 32 0 37 -12 43 -23 L 53 -19
           C 48 -4 39 11 28 15 Q 22 17 20 9 Z`,
          linear(34, -15, 42, 12,
            [0, brassLight], [0.36, honey], [0.7, gold], [1, goldShade]),
          brassEdge, 3.9
        );
        paint("M 28 4 C 36 0 41 -10 44 -16", null, "rgba(255,228,164,.79)", 2);

        at(48, -23, roseTilt, () => {
          paint(
            `M -6 8 L -10 1 C -12 -3 -9 -7 -5 -7 L 5 -7
             C 10 -7 12 -3 10 1 L 6 8 Q 0 11 -6 8 Z`,
            linear(-9, -4, 8, 7, [0, brassLight], [0.46, honey], [1, goldShade]),
            brassEdge, 3.0
          );
          oval(0, -4.4, 9.3, 4,
            linear(-6, -7, 5, -1, [0, honey], [1, goldShade]), brassEdge, 1.7);
          oval(-3.3, -4.65, 1.06, 0.91, brassEdge);
          oval(0.2, -3.25, 1.14, 0.94, brassEdge);
          oval(3.9, -4.77, 1.04, 0.88, brassEdge);
          paint("M -7 -6 Q -4 -8 1 -7.5", null, "rgba(255,231,170,.78)", 1.1);
        });

        const metal = paint(
          `M -28 -19 C -28 -26 -15 -31 0 -31 C 15 -31 28 -26 29 -19
           C 32 -8 31 9 26 18 C 20 28 -17 29 -26 19 C -31 13 -31 -5 -28 -19 Z`,
          linear(-30, -13, 32, 19,
            [0, goldShade], [0.19, brassLight], [0.43, honey], [0.68, gold], [1, goldShade]),
          brassEdge, 4.15
        );
        inside(metal, () => {
          paint(
            `M -28 7 C -13 19 14 19 30 7 L 28 23 Q 2 35 -27 23 Z`,
            linear(0, 8, 0, 26,
              [0, "rgba(107,57,44,0)"], [1, "rgba(105,52,43,.38)"])
          );
          opacity(sunny ? 0.89 : 0.67, () => {
            paint(
              `M -21 -9 C -22 -1 -21 10 -17 15 C -15 17 -12 16 -13 13
               C -16 6 -16 0 -14 -7 Q -17 -10 -21 -9 Z`,
              linear(-20, -7, -15, 16,
                [0, "rgba(255,241,192,.70)"], [1, "rgba(255,234,170,.06)"])
            );
          });
          opacity(smooth(0.24, 0.89, melt) * 0.38, () => {
            oval(17, 18, 5.8, 2.5,
              radial(17, 18, 0, 17, 18, 5.8,
                [0, "#f4cc91"], [1, "rgba(244,204,145,0)"]), null, 0, -0.24);
          });
        });
        paint("M 9 23 C 16 22 22 20 25 15", null, "rgba(255,217,156,.67)", 1.65);

        oval(0.5, -19.4, 28.2, 10.45,
          linear(-12, -28, 13, -11, [0, brassLight], [0.6, honey], [1, goldShade]),
          brassEdge, 2.25);
        const mouth = oval(0.1, -19.9, 19.1, 5.85,
          linear(-1, -26, 0, -13, [0, brassEdge], [0.7, goldShade], [1, gold]),
          brassEdge, 1.6);
        inside(mouth, () => {
          at(0, -19, -wrist, () => {
            const level = 0.7 + 2.9 * flow + 0.55 * wave(2.05, -0.17);
            paint(
              `M -24 ${level} Q 0 ${level - 2} 24 ${level} L 24 21 L -24 21 Z`,
              linear(0, level, 0, level + 8,
                [0, tone("#a8bcb0", "#99b6ac")], [1, tone("#65978d", "#608e8c")])
            );
          });
        });
        paint("M -24 -19 C -18 -12 3 -10 19 -14", null, "rgba(255,231,177,.8)", 1.85);

        const glass = paint(
          "M 6 -4 C 9 1 14 5 14 10 C 14 15 11 18 6 18 C 1 18 -2 15 -2 10 C -2 5 3 0 6 -4 Z",
          tone("#805838", "#694638"), brassLight, 2.1
        );
        inside(glass, () => {
          at(6, 7, -wrist, () => {
            const level = -2.8 + 4.9 * flow + 0.62 * wave(2.05, -0.10);
            paint(
              `M -18 ${level} Q -1 ${level - 2.4} 18 ${level + 0.3} V 20 H -18 Z`,
              linear(0, level - 1, 1, 12,
                [0, tone("#b5f0d6", "#b1dfd1")], [0.31, "#77bfb0"], [1, "#497e82"])
            );
            paint(`M -16 ${level} Q -1 ${level - 2.4} 16 ${level + 0.3}`,
              null, "rgba(220,252,214,.68)", 1.2);
          });
          paint("M 3 3 Q 0 7 0.9 10", null, "rgba(255,249,215,.77)", 1.45);
        });
      });
    }

    function drawNearArm() {
      const { x, y } = bodyPoint(82, 165);
      const { x: hx, y: hy } = potPoint(-43, -1);
      const arm =
        `M ${x - 7} ${y - 4}
         C ${x + 1} ${y - 11} ${hx - 24} ${hy - 4} ${hx - 12} ${hy - 8}
         C ${hx - 6} ${hy - 12} ${hx - 5} ${hy - 15} ${hx + 2} ${hy - 13}
         C ${hx + 6} ${hy - 12} ${hx + 5} ${hy - 8} ${hx + 4} ${hy - 6}
         C ${hx + 15} ${hy - 9} ${hx + 15} ${hy + 5} ${hx + 7} ${hy + 10}
         C ${hx - 3} ${hy + 17} ${x + 11} ${y + 18} ${x + 1} ${y + 14}
         C ${x - 9} ${y + 12} ${x - 13} ${y + 3} ${x - 7} ${y - 4} Z`;
      const mitten = paint(arm,
        linear(x, Math.min(y, hy) - 10, x + 12, Math.max(y, hy) + 17,
          [0, snowWhite], [0.5, snowCream], [0.82, snowShade], [1, snowDeep]),
        snowEdge, 3.15
      );
      inside(mitten, () => {
        paint(`M ${x - 4} ${y + 1} Q ${x + 2} ${y - 6} ${hx - 12} ${hy - 4}`,
          null, "rgba(255,250,232,.78)", 2);
        paint(`M ${hx + 4} ${hy - 6} Q ${hx - 1} ${hy - 5} ${hx - 4} ${hy - 1}`,
          null, tone("#c298a3", "#a78092"), 1.9);
      });
    }

    c.save();
    c.lineJoin = "round";
    c.lineCap = "round";
    drawBody();
    drawFarArm();
    drawUpper();
    drawStream();
    drawPot();
    drawNearArm();
    c.restore();
  }
});
