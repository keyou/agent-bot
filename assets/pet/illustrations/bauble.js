Kaka.define({
  type: "object",
  name: "雪景挂球",
  use: "harvest",
  draw: (() => {
    const paths = new Map();
    const turn = Math.PI * 2;

    function path(data) {
      if (!paths.has(data)) paths.set(data, new Path2D(data));
      return paths.get(data);
    }

    function unit(value) {
      return Math.max(0, Math.min(1, value));
    }

    function smooth(lo, hi, value) {
      const x = unit((value - lo) / (hi - lo));
      return x * x * (3 - 2 * x);
    }

    function number(value, fallback = 0) {
      return Number.isFinite(value) ? value : fallback;
    }

    function fraction(value) {
      return value - Math.floor(value);
    }

    const globe = `M126 54
      C170 52.5 207 81 214 123
      C223 168 195 208 155 219
      C146 221 136 221.75 128 221.75
      C84 221.75 48 196 41 157
      C32 111 57 72 94 59
      C105 55.5 116 54 126 54 Z`;

    const glass = `M116 75
      C150 71.5 178 90 187 121
      C198 155 178 190 145 200
      C112 211 78 198 64 170
      C49 143 53 113 73 93
      C84 82 101 76.5 116 75 Z`;

    const peak = `M53 175
      C70 151 80 127 92 105
      Q97 95 104 105
      C114 117 122 137 133 149
      Q148 165 157 176
      L156 190 53 189 Z`;

    const pine = `M145 111
      Q148 106 151 113
      Q155 125 163 132 Q168 138 157 137
      Q163 146 168 151 Q173 157 161 157
      Q165 164 173 169 Q178 174 171 177
      C157 181 135 182 123 177
      Q117 175 122 170 Q129 163 134 157
      Q127 159 123 156 Q120 154 125 150
      Q134 143 138 136 Q133 138 131 136
      Q129 134 133 130 Q141 120 145 111 Z`;

    const ferrule = `M104.5 50
      C104 44 114 40.5 128 40.5
      C142 40.5 152 44 152 50
      L150 60.5
      C149 65 139 67 128 67
      C117 67 108 64.5 106.5 60.5 Z`;

    const eye = `M-8 2
      C-15 -4 -16 -18 -10 -26
      C-6 -32 2 -35 8 -31
      C16 -27 18 -14 13 -5
      C9 3 0 8 -8 2 Z
      M-4 -3
      C-9 -8 -10 -17 -5 -22
      C-2 -27 3 -29 6 -25
      C11 -21 12 -13 8 -7
      C4 -1 0 1 -4 -3 Z`;

    const frontTail = `M-5 -4
      C9 -2 18 7 29 11
      C39 15 50 13 58 17
      Q60 18 57 20 L51 24 55 30
      Q56 32 53 31
      C41 26 25 29 13 21
      C2 15 -4 6 -5 -4 Z`;

    const backTail = `M-6 -3
      C7 -4 15 5 23 14
      C32 22 37 26 41 34
      Q42 37 39 36 L30 34 26 41
      Q24 43 23 39
      C21 32 15 26 8 21
      C0 14 -6 6 -6 -3 Z`;

    const farLoop = `M-1 1
      C-13 -8 -24 -18 -36 -16
      C-47 -14 -46 -4 -38 2
      C-27 11 -10 10 -1 7 Z`;

    const nearLoop = `M-3 -1
      C8 -14 23 -22 31 -18
      C40 -13 34 -2 27 3
      C18 9 7 9 -3 5 Z`;

    return function draw(c, env = {}, r = {}, a) {
      const time = Math.max(-1e12, Math.min(1e12, number(r.time)));
      const wind = unit(number(env.wind));
      const phase = unit(number(r.phase));
      const night = !!env.night;
      const rain = !!env.rain || env.sky === "rain";
      const snow = !!env.snow || env.sky === "snow";
      const sun = !!env.sun || env.sky === "sun";
      const using = r.action === "use";
      const frost = snow ? 0.76 + 0.24 * (1 - smooth(-5, 3, number(env.temperature, -2))) : 0;
      const stageWear = r.stage === "worn" ? 0.66 + phase * 0.23
        : r.stage === "used" ? 0.32 + phase * 0.2
        : phase * 0.08;
      const wear = unit(stageWear + 0.12 * unit(number(r.wear)));
      const sheen = night ? 0.64 : rain ? 0.76 : sun ? 1 : 0.87;

      const target = using ? 1 : 0;
      let swingEnergy = target;
      let snowEnergy = target;
      if (a && a.state) {
        const last = a.state.snowGlobeMotion;
        const gap = last ? time - last.time : -1;
        if (gap >= 0 && gap < 2) {
          swingEnergy = target + (last.swingEnergy - target) * Math.exp(-gap * (using ? 6.2 : 2.8));
          snowEnergy = target + (last.snowEnergy - target) * Math.exp(-gap * (using ? 3.8 : 0.92));
        }
        a.state.snowGlobeMotion = { time, swingEnergy, snowEnergy };
      }

      const beat = time * 3.65;
      const sway = (0.009 + wind * 0.018) * Math.sin(time * 1.56)
        + swingEnergy * (0.108 * Math.sin(beat - 0.36) + 0.012 * Math.sin(2 * beat + 0.37));
      const eyeTurn = sway * 0.34 + swingEnergy * 0.018 * Math.sin(beat + 0.7);
      const ribbonLag = swingEnergy * 0.148 * Math.sin(beat - 1.46)
        + (0.022 + wind * 0.114) * Math.sin(time * 3.25 - 0.7);
      const ribbonDrape = (rain ? 0.075 : 0) + frost * 0.038;
      const ribbonSwing = (rain ? 0.57 : 1) * ribbonLag;

      function linear(x1, y1, x2, y2, stops) {
        const gradient = c.createLinearGradient(x1, y1, x2, y2);
        for (const [offset, color] of stops) gradient.addColorStop(offset, color);
        return gradient;
      }

      function radial(x1, y1, r1, x2, y2, r2, stops) {
        const gradient = c.createRadialGradient(x1, y1, r1, x2, y2, r2);
        for (const [offset, color] of stops) gradient.addColorStop(offset, color);
        return gradient;
      }

      function paint(data, fill, stroke, width = 1, rule = "nonzero") {
        const shape = path(data);
        if (fill) {
          c.fillStyle = fill;
          c.fill(shape, rule);
        }
        if (stroke) {
          c.strokeStyle = stroke;
          c.lineWidth = width;
          c.stroke(shape);
        }
      }

      function oval(x, y, rx, ry, fill, angle = 0) {
        const shape = new Path2D();
        shape.ellipse(x, y, rx, ry, angle, 0, turn);
        c.fillStyle = fill;
        c.fill(shape);
      }

      const flakes = [];
      if (snowEnergy > 0.014) {
        for (let i = 0; i < 16; i++) {
          const scatter = fraction(0.19 + i * 0.618034);
          const size = fraction(0.42 + i * 0.414214);
          const drift = fraction(time * (0.255 + 0.092 * size) + scatter);
          const lift = smooth(0, 0.28, drift) * (1 - smooth(0.30, 1, drift));
          const angle = turn * (scatter + 0.86 * drift) + 0.22 * Math.sin(beat - 0.9);
          const depth = Math.sin(angle);
          const sweep = (23 + 29 * size) * (0.63 + 0.37 * lift);
          const opacity = snowEnergy * smooth(0, 0.1, drift) * (1 - smooth(0.83, 1, drift));
          flakes.push({
            x: 126 + 10 * (1 - lift) + Math.cos(angle) * sweep - 9 * sway * lift,
            y: 183 + 8 * depth - (43 + 49 * scatter) * lift * (0.23 + 0.77 * snowEnergy),
            radius: (1.03 + 1.27 * size) * (1 + 0.16 * depth),
            opacity,
            front: depth >= 0
          });
        }
      }

      function drawFlakes(front) {
        c.save();
        const alpha = c.globalAlpha;
        for (const flake of flakes) {
          if (flake.front !== front) continue;
          c.globalAlpha = alpha * flake.opacity * (front ? 0.96 : 0.68);
          oval(flake.x, flake.y, flake.radius, flake.radius * 0.82, "#fff7e9", -0.3);
        }
        c.restore();
      }

      function drawLandscape() {
        paint(glass, linear(100, 76, 142, 185, night ? [
          [0, "#80536c"], [0.48, "#bd8797"], [1, "#e4c4be"]
        ] : [
          [0, "#d1778a"], [0.48, "#edaaa9"], [1, "#f9dccd"]
        ]));

        paint(`M93 172
          C107 152 122 137 132 120
          Q137 112 143 118
          C153 129 157 139 166 145 Q183 154 193 169
          L195 185 92 184 Z`,
        linear(122, 119, 155, 168, [
          [0, night ? "#cec0c4" : "#f7e3dc"],
          [1, night ? "#83697e" : "#bb929e"]
        ]));
        paint(`M118 139 Q126 129 132 120 Q137 112 143 118
          Q150 125 154 133 Q148 131 143 136
          Q138 140 133 135 Q130 133 126 138 Q121 143 118 139 Z`,
        night ? "#ded1d5" : "#fff1e6");

        paint(peak, linear(75, 105, 134, 169, [
          [0, night ? "#d0bbc4" : "#ead7d6"],
          [0.65, night ? "#a38a9d" : "#bea6ad"],
          [1, night ? "#856a7d" : "#9a768a"]
        ]), night ? "#795d73" : "#a17c8a", 2.2);
        paint(`M98 101 Q101 101 104 105
          C115 119 122 137 133 149
          Q144 160 153 172
          C136 171 122 155 114 144
          C107 133 102 118 98 101 Z`,
        night ? "#96758c" : "#b894a5");
        paint(`M71 140
          C79 127 86 115 92 105 Q97 95 104 105
          C112 115 116 125 121 134
          Q115 131 111 136 Q107 141 102 134
          Q98 127 93 134 Q88 142 83 138 Q78 134 71 140 Z`,
        linear(88, 105, 112, 138, [
          [0, night ? "#f3e7e3" : "#fffaf0"],
          [0.57, night ? "#e4d4d9" : "#fbebdf"],
          [1, night ? "#bca7b9" : "#ddc5cb"]
        ]));

        paint(`M47 172
          C72 157 97 159 117 167
          C141 174 165 160 198 157
          L209 218 43 224 Z`, linear(107, 160, 133, 208, [
          [0, night ? "#e7d9d9" : "#fff6e9"],
          [0.52, night ? "#cdb8c9" : "#efdad9"],
          [1, night ? "#99798f" : "#c6a5b2"]
        ]));
        paint(`M49 190
          C71 177 96 175 117 182
          C142 189 164 185 194 174
          L201 215 48 220 Z`, linear(96, 176, 108, 211, [
          [0, night ? "#eadde0" : "#fff8ed"],
          [0.48, night ? "#d5bfce" : "#f6e5df"],
          [1, night ? "#ad8ba1" : "#d2b2be"]
        ]));

        c.save();
        c.globalAlpha *= 1 - 0.60 * snowEnergy;
        oval(76 + 3 * Math.sin(time * 0.83), 111 + 1.8 * Math.sin(time * 1.1),
          1.55, 1.45, "#fff3e8aa");
        oval(121 + 2.6 * Math.sin(time * 0.77 + 1), 98 + 2 * Math.sin(time * 0.91),
          1.75, 1.65, "#fff3e8bc");
        oval(167 + 2.6 * Math.sin(time * 0.88), 114 + 1.7 * Math.sin(time * 1.04 + 2),
          1.4, 1.35, "#fff3e89e");
        c.restore();

        drawFlakes(false);
        oval(147, 182, 29, 7, radial(147, 182, 2, 147, 182, 29, [
          [0, "#634b665d"], [0.66, "#8e627c2e"], [1, "#8e627c00"]
        ]), -0.05);
        paint(`M142 169 L153 169 151.5 181
          Q147 185 141 181 Z`,
        linear(141, 172, 154, 179, [[0, "#92715b"], [1, "#553c36"]]),
        "#624738", 2);
        paint(pine, linear(132, 119, 167, 177, night ? [
          [0, "#669476"], [0.48, "#396650"], [1, "#254839"]
        ] : [
          [0, "#78a178"], [0.46, "#4d7b59"], [1, "#2c5340"]
        ]), "#264736", 2.45);
        paint(`M150 114 Q155 125 163 132 Q168 138 157 137
          Q163 146 168 151 Q173 157 161 157
          Q165 164 173 169 Q176 174 169 176
          Q157 179 145 179 Q155 172 154 164
          Q155 159 151 154 Q155 148 149 141 Q153 134 149 126 Z`,
        linear(145, 123, 171, 169, [[0, "#31503a00"], [1, "#203e3566"]]));
        paint(`M132 132 Q141 121 145 111 Q148 106 151 113
          Q154 121 158 127
          C152 125 151 131 146 130 Q142 128 138 132 Q134 135 132 132 Z`,
        linear(141, 110, 151, 133, [
          [0, night ? "#fff0e9" : "#fffaf0"], [1, night ? "#c3b6c3" : "#e2dbd6"]
        ]));
        paint(`M125 152
          Q134 143 138 137 Q142 137 144 141
          Q140 145 148 148 Q144 148 141 152
          Q138 154 134 152 Q130 156 125 152 Z`,
        night ? "#d5cbd1" : "#eee8dc");

        paint(`M111 191
          C121 187 132 189 140 188 C155 186 167 180 178 181
          C170 184 160 191 147 194 C134 197 120 194 111 191 Z`,
        linear(115, 188, 169, 189, [
          [0, "#fff1df00"], [0.57, night ? "#f8e7e2a0" : "#fff9ecbc"], [1, "#fff1df15"]
        ]));
        drawFlakes(true);

        if (night) {
          oval(144, 181, 35, 13, radial(143, 181, 1, 143, 181, 36, [
            [0, "#ffe6c64f"], [0.5, "#ffe5d421"], [1, "#ffe5d400"]
          ]));
        }
      }

      function drawGlass() {
        paint(globe, radial(77, 72, 2, 130, 138, 111, night ? [
          [0, "#f1897b"], [0.42, "#d4424c"], [0.72, "#a2233d"],
          [0.9, "#822139"], [1, "#5a1b30"]
        ] : [
          [0, "#ff9c85"], [0.39, "#ed5a54"], [0.66, "#cb2f41"],
          [0.88, "#a3223b"], [1, "#721e34"]
        ]));

        c.save();
        c.clip(path(globe));
        paint(`M44 130
          C48 103 68 79 93 69
          C104 65 113 64 123 64
          C87 71 57 98 48 133 Q45 140 44 130 Z`,
        linear(52, 111, 113, 65, [
          [0, "#ffbca258"], [0.43, "#ffe4c5ac"], [1, "#ffd1b82a"]
        ]));
        paint(`M209 129
          C216 162 191 205 156 215
          C145 218 137 219 129 218
          C162 213 196 190 205 157 Q209 140 209 129 Z`,
        linear(147, 212, 212, 144, [
          [0, "#dc637b1f"], [0.58, "#eb84978c"], [1, "#ffe4d44d"]
        ]));
        oval(127, 63, 28, 11, radial(127, 62, 7, 127, 62, 28, [
          [0, "#5015229c"], [1, "#50152200"]
        ]));
        c.restore();

        c.save();
        c.clip(path(glass));
        drawLandscape();
        paint(glass, radial(106, 118, 34, 120, 138, 73, [
          [0, "#aa355300"], [0.62, "#aa355300"],
          [0.88, "#b65b772b"], [1, "#98294362"]
        ]));
        paint(`M188 127 C192 153 170 187 145 194
          C137 197 130 198 119 199 C154 203 187 176 191 148
          Q194 134 188 127 Z`,
        linear(184, 127, 137, 199, [[0, "#ffe8da00"], [0.66, "#fff1e270"], [1, "#ffd2cc15"]]));

        c.save();
        c.globalAlpha *= sheen * (1 - 0.19 * wear);
        c.translate(-sway * 22, 0);
        paint(`M62 129
          C65 111 80 94 99 87
          C104 85 111 84 114 85
          Q119 86 114 90
          C108 93 102 93 95 96
          C81 102 71 115 66 128 Q63 135 62 129 Z`,
        linear(69, 123, 112, 85, [
          [0, "#ffe3d323"], [0.44, "#fff1dfb8"], [1, "#fff9e9ef"]
        ]));
        oval(124, 84.6, 4.5, 1.75, "#fff8e4ae", -0.11);
        c.restore();
        c.restore();

        paint(glass, null, night ? "#751e37" : "#9d2d43", 2.6);
        paint(`M62 157 C67 179 86 194 108 200`, null, "#ffc1b475", 1.75);
        paint(`M156 83 C169 88 178 97 182 109`, null, "#ffd7bf5c", 1.7);

        c.save();
        c.clip(path(globe));
        const scuff = smooth(0.18, 0.92, wear) * (rain ? 0.55 : 1);
        if (scuff > 0) {
          c.save();
          c.globalAlpha *= scuff;
          paint(`M196 119 Q198 123 198.5 129 M189 178 Q186 183 182 186`,
            null, "#fdb4a383", 1.45);
          paint(`M194 120 Q195.4 123 196 126`, null, "#731e364f", 1.2);
          c.restore();
        }

        if (rain) {
          for (let i = 0; i < 3; i++) {
            const slide = fraction(time * (0.31 + i * 0.035) + 0.27 * i + 0.18);
            const fall = slide * slide;
            const size = 0.68 + i * 0.16;
            c.save();
            c.globalAlpha *= smooth(0, 0.18, slide) * (1 - smooth(0.69, 1, slide));
            c.translate(185 + i * 7 + 5 * fall - 9 * fall * fall, 96 + i * 14 + 43 * fall);
            c.rotate(-0.22 + fall * 0.31);
            c.scale(size, size);
            paint(`M0 -4.9 C1.5 -2.5 3.1 0 3 1.8
              C2.8 5.5 -3.5 5.2 -3.3 1.5 Q-3.2 -0.6 0 -4.9 Z`,
            linear(-2, -3, 2, 4, [[0, "#fff1dfa0"], [0.55, "#fcd2ca31"], [1, "#721e3b82"]]),
            "#85283e65", 0.9);
            oval(-1.2, 2.5, 1.3, 0.65, "#ffefe2dc", -0.24);
            c.restore();
          }
        }

        if (frost > 0) {
          c.save();
          c.globalAlpha *= frost;
          paint(`M61 88 C68 81 78 74 88 71
            Q94 69 95 72 Q95 74 90 75
            C84 76 78 80 73 82 Q69 85 65 88 Q61 90 61 88 Z`,
          linear(73, 73, 79, 90, [[0, "#fff5e8"], [1, "#dbc5cc"]]));
          oval(57, 93, 1.8, 1.1, "#fff0e4d6", -0.63);
          c.restore();
        }
        c.restore();

        paint(globe, null, "#591a2d", 4.5);
      }

      function drawRibbonBehind() {
        const outline = "#264631";

        c.save();
        c.translate(151, 53);
        c.rotate(ribbonDrape + ribbonSwing * 0.64 + swingEnergy * 0.052 * Math.sin(beat - 2.1));
        paint(backTail, linear(4, 3, 35, 35, [
          [0, "#34573d"], [0.43, "#4c7455"], [1, "#3d654b"]
        ]), outline, 2.8);
        paint(`M9 12 C18 17 23 25 27 32`, null, "#9ab58a7d", 1.65);
        c.restore();

        c.save();
        c.translate(151, 53);
        c.rotate(ribbonDrape + ribbonSwing);
        paint(frontTail, linear(19, 5, 15, 25, [
          [0, rain ? "#749568" : "#8aad73"], [0.44, "#588358"], [1, "#355a43"]
        ]), outline, 3.1);
        paint(`M6 2 C19 6 23 13 36 15 Q46 17 55 18`, null, "#c2d7a18f", 1.85);
        paint(`M38 22 Q47 23 51 24 L54 30 Q44 27 36 27 Z`, "#294f3d70");
        c.restore();

        c.save();
        c.translate(150.5, 52);
        c.rotate(-0.031 + ribbonSwing * 0.29);
        paint(farLoop, linear(-31, -16, -22, 10, [
          [0, "#91ad75"], [0.56, "#557950"], [1, "#304d38"]
        ]), outline, 2.9);
        paint(`M-39 -9 Q-32 -13 -21 -7`, null, "#c1d49ca9", 1.9);
        c.restore();
      }

      function drawCap() {
        paint(ferrule, linear(105, 47, 148, 65, [
          [0, "#dca45c"], [0.27, "#f3ce8b"], [0.52, "#cc9251"],
          [0.85, "#a2663e"], [1, "#b57847"]
        ]), "#71452f", 3.45);
        paint(`M106.5 50
          C106 45 116 42 128 42
          C141 42 150 45 150 50
          C150 54 140 56 128 56
          C116 56 107 54 106.5 50 Z`,
        linear(113, 43, 141, 57, [
          [0, "#ffe4aa"], [0.59, "#dfaf6a"], [1, "#bf8248"]
        ]));
        paint(`M107 51 C114 58 141 58 149 51`, null, "#98603c", 1.9);
        paint(`M111 47 Q115 44.6 122 44.4 M114 56.7 Q115 60.4 116 62`, null, "#ffe4a9be", 1.8);
        paint(`M140 57 Q140 61 138.5 63.5`, null, "#90573292", 1.9);
        oval(128.9, 49.1, 8.3, 3.2, "#8a5134");
        paint(`M122 50 Q129 53.5 136 49.6`, null, "#ffe0a3a8", 1.45);
      }

      function drawRibbonFront() {
        c.save();
        c.translate(151, 53);
        c.rotate(ribbonSwing * 0.46 - frost * 0.045);
        paint(nearLoop, linear(17, -20, 21, 8, [
          [0, rain ? "#7d9d68" : "#9fba7c"], [0.5, "#608859"], [1, "#395e47"]
        ]), "#274a34", 3.2);
        paint(`M4 3 C12 -5 23 -6 32 -13
          C31 -5 22 4 12 5 Q7 5 4 3 Z`,
        linear(15, -8, 16, 5, [[0, "#2c4c37"], [1, "#72a273"]]));
        paint(`M7 -5 C14 -12 23 -17 29 -16`, null, "#d8e4afb3", 1.8);
        c.restore();

        c.save();
        c.translate(151, 53);
        c.rotate(ribbonSwing * 0.15);
        paint(`M-7 -2 Q-6 -8 0 -8 Q7 -8 9 -2
          L8 5 Q5 10 -1 8 Q-7 7 -8 3 Z`,
        linear(-6, -7, 7, 8, [[0, "#a2bc7c"], [0.54, "#648d5f"], [1, "#3d6247"]]),
        "#2b4b35", 2.7);
        paint(`M-4 -2 Q-4 -5 0 -5`, null, "#dce5b3a8", 1.45);
        c.restore();
      }

      function drawCapSnow() {
        if (frost <= 0) return;
        c.save();
        c.globalAlpha *= frost;
        paint(`M104 48 Q104 44 109 43 Q111 40 115 41
          Q120 38.7 124 41 Q126 43.5 122 45
          C116 44.5 113 48.3 109 48 Q105 50 104 48 Z`,
        linear(111, 41, 114, 49, [[0, "#fff7ed"], [1, "#d6bac4"]]),
        "#997b815b", 1.2);
        c.restore();
      }

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";
      c.translate(128, 22);
      c.rotate(eyeTurn);
      c.translate(0, 23);

      c.save();
      c.rotate(sway - eyeTurn);
      c.translate(-128, -45);
      drawGlass();
      drawRibbonBehind();
      drawCap();
      drawRibbonFront();
      drawCapSnow();
      c.restore();

      paint(eye, linear(-12, -28, 14, 3, [
        [0, night ? "#f0cc8d" : "#ffe2a4"], [0.3, "#e6b877"], [0.59, "#b97b46"],
        [0.82, "#e8b87a"], [1, "#8d5437"]
      ]), "#70452f", 2.8, "evenodd");
      paint(`M-11 -16 C-11 -23 -6 -29 1 -30.4 Q4 -31 7 -29`,
        null, night ? "#ffe0aab8" : "#fff0bf", 1.85);
      paint(`M12 -16 C12.5 -10 9 -3 4.5 0.3`, null, "#ffe0a88a", 1.35);
      c.restore();
    };
  })()
});