Kaka.define({
  name: "果树",
  type: "plant",
  use: "plant",
  draw(c, env = {}, r = {}, a = {}) {
    const barkInk = "#492b24";
    const leafInk = "#354423";
    const appleInk = "#662a2b";
    const flowerInk = "#6f4449";
    const brassInk = "#50381f";
    const tau = Math.PI * 2;
    const number = (value, fallback) => Number.isFinite(value) ? value : fallback;
    const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));
    const lerp = (from, to, u) => from + (to - from) * u;
    const smooth = (lo, hi, value) => {
      const u = clamp((value - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };

    const stage = r.stage || "fruit";
    const action = r.action || "idle";
    const phase = clamp(number(r.phase, stage === "fruit" ? 1 : 0));
    const time = number(r.time, 0);
    const t = time % 36000;
    const wind = clamp(number(env.wind, 0.16));
    const raining = Boolean(env.rain || env.sky === "rain");
    const snowing = Boolean(env.snow || env.sky === "snow");
    const hour = number(env.hour, 12);
    const night = env.night ?? (hour < 6 || hour >= 19);
    const sun = !night && !raining && !snowing && Boolean(env.sun || env.sky === "sun");
    const cold = smooth(9, 21, 16 - number(env.temperature, 18));
    const water = raining ? 0.58 + 0.39 * wind : snowing ? 0.27 : 0.10;
    let wet = water;
    let actionAge = 1.65 * phase;

    if (a.state) {
      const state = a.state;
      const previous = number(state.treeTime, time);
      const dt = clamp(number(a.dt, time - previous), 0, 0.25);
      if (state.treeAction !== action || state.treeStage !== stage || time < previous) {
        state.treeActionStart = time;
      }
      wet = lerp(clamp(number(state.treeWet, water)), water, 1 - Math.exp(-3.4 * dt));
      actionAge = Math.max(0, time - number(state.treeActionStart, time));
      state.treeTime = time;
      state.treeWet = wet;
      state.treeStage = stage;
      state.treeAction = action;
    }

    function mix(from, to, u) {
      const x = parseInt(from.slice(1), 16);
      const y = parseInt(to.slice(1), 16);
      const channels = [16, 8, 0].map(shift =>
        Math.round(lerp((x >> shift) & 255, (y >> shift) & 255, u))
          .toString(16).padStart(2, "0")
      );
      return `#${channels.join("")}`;
    }

    const light = (color, strength = 0.32) =>
      night ? mix(color, "#453640", strength) : color;
    const sheen = night ? 0.36 : sun ? 0.90 : raining ? 0.70 : 0.67;

    function linear(x0, y0, x1, y1, stops) {
      const gradient = c.createLinearGradient(x0, y0, x1, y1);
      for (const [u, color] of stops) gradient.addColorStop(u, color);
      return gradient;
    }

    function radial(x, y, radius, stops) {
      const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
      for (const [u, color] of stops) gradient.addColorStop(u, color);
      return gradient;
    }

    function draw(d, fill, edge = null, width = 2.4) {
      const path = typeof d === "string" ? new Path2D(d) : d;
      if (fill) {
        c.fillStyle = fill;
        c.fill(path);
      }
      if (edge) {
        c.strokeStyle = edge;
        c.lineWidth = width;
        c.stroke(path);
      }
    }

    function stroke(d, color, width) {
      draw(d, null, color, width);
    }

    function oval(x, y, rx, ry, color, angle = 0, edge = null, width = 1.5) {
      const path = new Path2D();
      path.ellipse(x, y, rx, ry, angle, 0, tau);
      draw(path, color, edge, width);
    }

    function at(x, y, angle, sx, sy, paint) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(sx, sy);
      paint();
      c.restore();
    }

    function wood(x0, y0, x1, y1) {
      return linear(x0, y0, x1, y1, [
        [0, light("#ffe0a9")], [0.28, light("#dda568")],
        [0.57, light("#ac6d47")], [0.85, light("#69443e")],
        [1, light("#987064", 0.19)]
      ]);
    }

    const blade = new Path2D(`
      M 0 0 C 6 -15 21 -23 39 -18
      Q 44 -17 42 -13 C 35 -1 17 8 0 0 Z
    `);

    function leaf(autumn = 0) {
      const upper = light(mix("#ecf4ad", "#ffe2a0", autumn));
      const middle = light(mix("#8eb952", "#dfa252", autumn));
      const edge = light(mix("#4b6832", "#8d5840", autumn));
      const outline = mix(leafInk, "#634128", autumn);
      draw(blade, linear(13, -18, 25, 6, [[0, upper], [0.49, middle], [1, edge]]), outline, 3.6);
      c.save();
      c.clip(blade);
      draw(`M 1 0 Q 16 -6 40 -15 Q 27 4 5 4 Z`, "rgba(63,61,32,0.18)");
      stroke(`M 3 -1 Q 18 -7 33 -13`, "rgba(255,247,204,0.59)", 1.6);
      if (snowing && autumn < 0.5) {
        draw(`M 0 -15 Q 21 -32 43 -21 L 45 -14
          Q 39 -10 33 -14 Q 27 -11 21 -13 Q 12 -8 4 -10 Z`,
          light("#f3eee5", 0.26));
      }
      c.restore();
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    if (stage === "root") {
      const extension = smooth(0, 1, phase);
      at(128, 222, 0, 0.90 + 0.10 * extension, 0.74 + 0.26 * extension, () => {
        c.translate(-128, -222);
        const tap = `M 126 195 C 119 202 122 213 115 221`;
        const side = `M 122 207 Q 114 206 110 212 M 122 204 Q 133 205 136 215`;
        stroke(side, barkInk, 3.5);
        stroke(tap, barkInk, 5.6);
        stroke(side, light("#d6af82"), 1.5);
        stroke(tap, light("#ffe3b6"), 3.5);
        const seed = new Path2D(`
          M 105 179 C 109 169 123 162 136 167
          C 148 171 154 182 149 191 C 144 201 130 203 117 197
          C 107 193 102 186 105 179 Z
        `);
        draw(seed, wood(109, 169, 146, 199), barkInk, 4.2);
        c.save();
        c.clip(seed);
        draw(`M 128 166 C 117 173 115 183 121 191
          Q 129 200 141 198 L 136 202 Q 119 203 113 191
          C 107 178 117 169 124 166 Z`, light("#ffe5b4"));
        stroke(`M 130 166 Q 116 177 122 188 Q 126 195 136 197`, light("#80513d"), 2.1);
        stroke(`M 109 181 Q 112 173 120 171`, light("#fff1d3"), 2.6);
        if (snowing) {
          draw(`M 106 170 Q 127 157 145 169 L 146 175
            Q 137 178 131 173 Q 122 176 116 173 Z`, light("#f5f0e7"));
        }
        c.restore();
      });
      c.restore();
      return;
    }

    if (stage === "sprout") {
      const grow = smooth(0, 1, phase);
      const flutter = (0.035 + 0.10 * wind) * Math.sin(t * 2.5);
      at(125, 222, 0, 0.73 + 0.27 * grow, 0.61 + 0.39 * grow, () => {
        c.translate(-125, -222);
        draw(`M 108 217 C 123 207 114 192 117 173 C 118 162 123 151 122 137
          Q 122 132 126 132 Q 131 132 132 139 C 133 154 126 165 126 177
          C 125 193 129 207 138 216 Q 143 219 137 221
          Q 130 221 125 218 Q 119 218 113 222 Q 103 222 108 217 Z`,
          linear(112, 147, 138, 218, [
            [0, light("#bbd37b")], [0.44, light("#cca068")],
            [0.76, light("#9c6344")], [1, light("#65463e")]
          ]),
          linear(121, 137, 126, 217, [[0, leafInk], [0.68, barkInk], [1, barkInk]]), 4.1);
        stroke(`M 119 209 Q 123 201 121 186`, light("#efbf85"), 2.1);
        at(125, 140, -0.92 + 0.55 * flutter, 0.50 + grow * 0.28, 0.53 + grow * 0.29, () => leaf());
        at(127, 155, -0.24 + flutter, 1.14, 1.10, () => leaf());
        at(122, 168, 0.17 + 0.85 * flutter, -1.19, 1.18, () => leaf());
      });
      c.restore();
      return;
    }

    const autumn = stage === "fall" ? 1 : stage === "wilt" ? 0.38 + 0.62 * smooth(0, 1, phase) : 0;
    const blooming = stage === "flower" || (action === "bloom" && stage !== "fall");
    const bloom = action === "bloom" ? clamp(0.13 + actionAge / 1.62) : 0.21 + 0.79 * phase;
    const fruitGrowth = stage === "fruit" ? 0.61 + 0.39 * smooth(0, 0.88, phase) : 1;
    const growth = 0.94 + 0.06 * clamp(number(r.growth, 1));
    const lean = (0.010 + 0.025 * wind) * Math.sin(t * 1.62)
      + 0.005 * wind * Math.sin(t * 3.3 - 0.8);

    const crowns = [
      {
        pivot: [117, 158], center: [67, 117], lamp: [49, 72], side: -1,
        colors: ["#e7efad", "#9bc66c", "#5d8a45", "#3b542d"],
        edge: "#304122",
        shape: `M 31 114 C 22 110 18 100 21 90 C 24 81 32 75 41 74
          C 45 62 57 56 70 59 C 79 60 85 66 89 72 C 101 70 113 77 118 87
          C 124 96 121 107 118 114 C 124 126 117 140 103 145
          C 92 150 82 147 75 142 C 63 147 46 143 39 134 C 34 128 33 122 31 114 Z`,
        shade: `M 17 104 C 33 121 47 114 56 119 C 72 121 76 135 99 130
          Q 120 126 127 110 L 132 157 L 13 157 Z`,
        gleam: `M 27 94 Q 31 83 44 79 C 49 68 60 63 70 66`,
        rim: `M 43 133 Q 55 143 72 137 M 83 142 Q 101 149 113 135`,
        snow: `M 20 76 Q 48 46 74 54 Q 89 57 99 72 L 95 80
          C 92 85 83 83 79 79 C 72 77 69 85 62 81 C 55 79 51 84 47 84
          Q 35 82 30 91 Q 24 91 20 88 Z`,
        dew: [[39, 99], [77, 84]],
        limb: `M 120 165 C 108 158 103 145 92 136 C 80 128 67 129 57 118
          Q 52 113 56 109 Q 59 106 63 110 C 75 121 90 120 101 128
          C 111 135 116 148 123 151 Z`,
        twig: `M 94 132 C 84 121 83 109 85 100 Q 86 97 89 100 Q 87 117 100 130 Z`,
        branchLight: `M 62 115 Q 72 124 88 126 Q 101 129 108 142`
      },
      {
        pivot: [124, 139], center: [131, 88], lamp: [107, 36], side: 0.28,
        colors: ["#f8f6c3", "#c4de80", "#83a84a", "#485e32"],
        edge: "#3a4924",
        shape: `M 67 77 C 64 65 72 52 83 47 C 84 34 95 25 108 26
          C 116 17 129 13 140 18 C 150 21 156 28 158 36
          C 174 35 186 46 186 59 C 196 66 199 81 192 92
          C 186 104 172 108 158 104 C 150 113 137 117 124 111
          C 113 117 98 114 90 107 C 76 106 65 94 67 77 Z`,
        shade: `M 60 81 C 77 95 91 85 102 91 C 123 104 142 99 152 93
          C 165 87 183 97 199 79 L 205 126 L 62 124 Z`,
        gleam: `M 90 49 C 92 38 100 32 111 32 C 120 23 134 21 142 26`,
        rim: `M 96 105 Q 110 113 124 105 M 136 109 Q 147 109 156 101 Q 176 108 187 94`,
        snow: `M 80 41 Q 102 9 143 12 Q 159 16 168 39 L 157 45
          C 147 46 142 40 133 43 Q 120 49 112 44 Q 105 43 99 49
          Q 90 53 85 49 Z`,
        dew: [[92, 63], [153, 57]],
        limb: `M 120 148 C 116 130 119 112 129 98 C 136 86 139 78 136 67
          Q 134 62 138 59 Q 143 57 146 63 C 152 80 146 94 138 107
          C 132 118 130 130 133 141 L 130 148 Z`,
        twig: `M 134 104 Q 150 99 156 87 Q 157 84 160 86 Q 159 98 141 110 Z`,
        branchLight: `M 140 66 Q 145 80 136 96 Q 125 113 125 126`
      },
      {
        pivot: [128, 148], center: [183, 113], lamp: [178, 72], side: 1,
        colors: ["#fbf0ad", "#d4d779", "#99a24e", "#565f33"],
        edge: "#454923",
        shape: `M 143 117 C 133 111 132 95 141 85 C 146 78 154 74 164 75
          C 171 61 189 57 201 64 C 211 68 216 77 217 85
          C 227 88 234 99 232 111 C 232 123 224 132 214 135
          C 208 145 191 149 178 143 C 165 146 151 140 147 132
          C 144 129 143 123 143 117 Z`,
        shade: `M 133 107 C 151 118 156 114 169 118 C 181 123 187 135 206 126
          Q 225 119 237 103 L 242 155 L 135 155 Z`,
        gleam: `M 165 81 C 172 69 185 64 197 69 Q 208 74 211 84`,
        rim: `M 153 132 Q 162 142 178 137 M 187 142 Q 201 145 211 133 Q 227 129 229 113`,
        snow: `M 148 76 Q 174 53 198 58 Q 214 60 221 84 L 214 89
          Q 208 90 202 84 C 196 78 190 86 184 82 Q 175 78 170 85
          Q 161 92 151 87 Z`,
        dew: [[180, 96], [218, 108]],
        limb: `M 124 157 C 140 158 148 149 157 140 C 168 130 180 129 191 119
          Q 196 114 193 111 Q 189 108 185 112 C 176 121 163 120 151 129
          C 141 137 134 145 124 143 Z`,
        twig: `M 154 132 Q 166 119 163 107 Q 164 103 168 106 Q 172 118 161 132 Z`,
        branchLight: `M 137 147 Q 149 139 156 133 Q 166 126 181 121`
      }
    ];

    const fruit = [
      { branch: 0, x: 49, y: 87, size: 0.94, tilt: -0.17, release: 0.30, landing: 33, leaf: true },
      { branch: 0, x: 92, y: 113, size: 1.08, tilt: 0.12, release: 0.12, landing: 77, leaf: false },
      { branch: 1, x: 124, y: 60, size: 1.00, tilt: -0.07, release: 0.40, landing: 172, leaf: true },
      { branch: 2, x: 200, y: 94, size: 1.10, tilt: 0.15, release: 0.23, landing: 217, leaf: true }
    ];

    for (const [i, f] of fruit.entries()) {
      f.scale = f.size * fruitGrowth * growth;
      f.air = stage === "fall" ? (phase - f.release) / 0.43
        : action === "drop" && !blooming && i === 1 ? (actionAge - 0.25) / 1.12 : -1;
      f.swing = f.tilt + (0.032 + 0.075 * wind) * Math.sin(t * 2.7 - i * 0.63);
    }

    for (const [i, b] of crowns.entries()) {
      b.path = new Path2D(b.shape);
      let load = 0;
      let rebound = 0;
      for (const f of fruit) {
        if (f.branch !== i || blooming) continue;
        load += 0.65 * f.scale * (1 - smooth(0, 0.16, f.air));
        const u = Math.max(0, f.air);
        rebound += Math.sin(u * 23) * Math.exp(-5.5 * u);
      }
      const gust = (0.013 + wind * (0.037 - cold * 0.012)) * Math.sin(t * 2.26 - i * 0.71);
      const pull = action === "drop" && i === 0 && stage !== "fall" && !blooming
        ? 0.031 * Math.sin(Math.PI * clamp(actionAge / 0.25)) : 0;
      b.turn = clamp(gust + b.side * (
        0.061 * load + 0.020 * autumn + (snowing ? 0.013 : 0) + pull - 0.046 * rebound
      ), -0.113, 0.113);
      b.flutter = (0.009 + 0.018 * wind) * Math.sin(t * 2.26 - i * 0.71 - 0.83);
      const shed = stage === "fall" ? smooth(0.19 + i * 0.045, 0.86 + i * 0.055, phase) : 0;
      b.alpha = 1 - smooth(0.31, 1, shed);
      b.sx = 1 - 0.63 * shed;
      b.sy = (1 - 0.57 * shed) * (1 - 0.023 * autumn + 0.013 * Math.sin(t * 1.6 - i));
    }

    function onBranch(b, paint) {
      const [x, y] = b.pivot;
      at(x + lean * (224 - y), y, b.turn, 1, 1, () => {
        c.translate(-x, -y);
        paint();
      });
    }

    function pointOnCrown(b, x, y) {
      const [cx, cy] = b.center;
      const [px, py] = b.pivot;
      const dx = (x - cx) * b.sx;
      const dy = (y - cy) * b.sy;
      const u = cx - px + dx * Math.cos(b.flutter) - dy * Math.sin(b.flutter);
      const v = cy - py + dx * Math.sin(b.flutter) + dy * Math.cos(b.flutter);
      return [
        px + lean * (224 - py) + u * Math.cos(b.turn) - v * Math.sin(b.turn),
        py + u * Math.sin(b.turn) + v * Math.cos(b.turn)
      ];
    }

    const trunk = new Path2D(`
      M 88 214 C 93 211 104 207 109 198 C 116 184 110 172 111 159
      C 110 146 116 137 117 128 C 118 117 116 109 113 104
      Q 111 98 116 96 Q 121 94 125 100 C 133 110 136 125 132 139
      C 125 158 128 173 134 189 C 138 203 145 210 156 213
      C 163 215 163 220 157 221 C 145 223 137 215 132 217
      C 126 217 127 222 119 222 C 111 222 111 218 106 218
      C 101 219 94 222 90 220 Q 85 219 88 214 Z
    `);

    for (const b of crowns) {
      onBranch(b, () => {
        const [x, y] = b.center;
        draw(b.twig, wood(x - 13, y - 24, x + 22, y + 18), barkInk, 2.9);
        draw(b.limb, wood(x - 22, y - 19, x + 27, y + 28), barkInk, 3.9);
        stroke(b.branchLight, light("#f2c18a"), 2.2);
      });
    }

    c.save();
    c.transform(1, 0, -lean, 1, 224 * lean, 0);
    draw(`M 108 183 C 105 178 114 175 123 175 C 132 175 140 176 139 182
      C 139 189 127 192 118 190 Q 109 189 108 183 Z`,
      linear(111, 175, 134, 189, [
        [0, light("#e0bd76")], [0.48, light("#9d6d38")], [1, "#5c402a"]
      ]), brassInk, 3.0);
    draw(trunk, wood(104, 169, 153, 187), barkInk, 4.3);
    c.save();
    c.clip(trunk);
    draw(`M 110 141 Q 117 145 133 139 L 138 146
      Q 124 149 112 158 Z`, "rgba(75,42,35,0.23)");
    stroke(`M 120 145 C 115 158 116 167 118 176 M 115 194 Q 113 207 100 213`,
      light("#f7cb97"), 2.7);
    stroke(`M 130 195 Q 134 210 151 216`, light("#bd9280", 0.23), 2.05);
    c.restore();

    const band = new Path2D(`M 108 181 C 112 187 124 189 138 180
      L 139 187 C 134 194 120 197 111 192 Q 106 189 108 181 Z`);
    draw(band, linear(116, 180, 122, 195, [
      [0, light("#ffebae", 0.24)], [0.38, light("#d5a650", 0.23)],
      [0.72, light("#a57338", 0.20)], [1, "#62452d"]
    ]), brassInk, 2.8);
    stroke(`M 111 185 Q 117 189 123 188 M 130 186 L 136 183`,
      night ? "#e1c28c" : "#fff0c3", 1.15);
    const chamber = new Path2D(`M 124 181 Q 125 179 127 181
      C 130 183 132 186 131 189 C 130 193 124 194 122 190
      C 121 188 122 185 124 181 Z`);
    draw(chamber, "#38352a", brassInk, 1.7);
    c.save();
    c.clip(chamber);
    const level = lerp(191, 181.2, wet);
    draw(`M 120 ${level + 1} Q 126 ${level - 2.4} 133 ${level}
      L 134 195 H 119 Z`,
      linear(124, level, 129, 193, [
        [0, "#bbf8e0"], [0.36, night ? "#70e4d6" : "#6ccfbd"], [1, "#307e72"]
      ]));
    oval(126, 182.9, 1.1, 0.76, "rgba(250,246,219,0.76)", -0.6);
    c.restore();
    c.restore();

    const ochre = ["#fff0be", "#edc775", "#c78e46", "#78563a"];

    function paintCrown(b, index) {
      if (b.alpha < 0.012) return;
      const [cx, cy] = b.center;
      const [lx, ly] = b.lamp;
      const colors = b.colors.map((color, i) => light(mix(color, ochre[i], autumn)));
      const shade = light(mix("#364727", "#62402c", autumn), 0.22);
      const outline = mix(b.edge, "#583b24", autumn);
      onBranch(b, () => {
        at(cx, cy, b.flutter, b.sx, b.sy, () => {
          c.translate(-cx, -cy);
          c.globalAlpha *= b.alpha;
          draw(b.path, radial(lx, ly, index === 1 ? 111 : 101, [
            [0, colors[0]], [0.38, colors[1]], [0.76, colors[2]], [1, colors[3]]
          ]));
          c.save();
          c.clip(b.path);
          draw(b.shade, linear(cx, cy - 19, cx + 12, cy + 33, [
            [0, `${shade}00`], [0.68, `${shade}2b`], [1, `${shade}4a`]
          ]));
          stroke(b.rim, night ? mix("#a3a873", "#ba946b", autumn)
            : mix("#bed386", "#e5b678", autumn), 2.1);

          for (const f of fruit) {
            if (f.branch !== index || f.air >= 0) continue;
            const radius = blooming ? 14 : 20 * f.scale;
            const x = f.x + 3;
            const y = f.y + (blooming ? 13 : 17 * f.scale);
            oval(x, y, radius, radius, radial(x, y, radius, [
              [0, `${shade}45`], [1, `${shade}00`]
            ]));
          }

          stroke(b.gleam, `rgba(255,248,211,${sheen * 0.84})`, 2.65);
          if (snowing) {
            draw(b.snow, linear(lx, ly - 14, lx + 13, ly + 17, [
              [0, light("#fffaf0", 0.20)], [0.57, light("#eeeae0", 0.26)],
              [1, light("#c4b7b2", 0.24)]
            ]));
            stroke(b.gleam, `rgba(255,251,235,${night ? 0.40 : 0.87})`, 2.15);
          } else if (wet > 0.22) {
            c.globalAlpha *= smooth(0.22, 0.60, wet);
            for (const [i, [x, y]] of b.dew.entries()) {
              const bead = 2.2 + 1.1 * wet - i * 0.45;
              const jiggle = 1.2 * wet * Math.sin(t * 2.1 + index + i * 0.9);
              oval(x + jiggle, y, bead, bead * 0.60, "rgba(50,73,39,0.34)", -0.36);
              oval(x + jiggle - 0.8, y - 0.7, bead * 0.52, bead * 0.27,
                "rgba(242,250,229,0.83)", -0.36);
            }
          }
          c.restore();
          stroke(b.path, outline, 4.4);
        });
      });
    }

    paintCrown(crowns[2], 2);
    paintCrown(crowns[1], 1);
    paintCrown(crowns[0], 0);

    const skin = new Path2D(`
      M 0 8 C -5 5 -11 3 -16 8 C -22 14 -18 25 -15 31
      C -12 37 -7 40 -2 38 C 1 36 3 37 6 38
      C 13 40 19 30 20 22 C 22 14 18 6 12 5 C 7 4 4 6 0 8 Z
    `);
    const petal = new Path2D(`
      M 0 3 C -6 2 -10 -5 -9 -11 C -8 -17 -2 -20 3 -17
      C 10 -16 11 -10 8 -5 C 6 0 3 2 0 3 Z
    `);

    function apple(f) {
      stroke(`M 0 11 Q -2 4 2 -1 Q 3 -3 5 -3`, barkInk, 3.8);
      stroke(`M 0 8 Q -1 2 3 -2`, light("#da9c63"), 1.5);
      if (f.leaf) {
        draw(`M 2 3 Q 6 -8 17 -6 Q 16 3 5 5 Z`,
          linear(8, -6, 12, 5, [
            [0, light(mix("#d9e99a", "#ecd08b", autumn))],
            [1, light(mix("#63893b", "#957347", autumn))]
          ]), mix(leafInk, "#634128", autumn), 2.2);
      }
      draw(skin, radial(-9, 11, 36, [
        [0, light("#ffb57d", 0.24)], [0.34, light("#fc6b54", 0.23)],
        [0.68, light(mix("#df3839", "#ca493a", autumn), 0.24)],
        [1, light("#883039", 0.20)]
      ]), appleInk, 3.25);
      c.save();
      c.clip(skin);
      draw(`M -21 25 C -12 30 -6 27 1 30
        C 10 34 18 26 22 19 L 24 42 L -22 42 Z`, "rgba(115,33,44,0.22)");
      oval(0, 8.5, 6.1, 1.95, "rgba(125,44,32,0.37)", -0.10);
      stroke(`M -14 17 Q -13 12 -8 11`, night ? "#eeac91" : "#fff0d1", 2.6);
      oval(-14.7, 21.1, 1.16, 1.0, night ? "#db8d77" : "#ffd3ab", -0.4);
      stroke(`M 5 35 Q 12 36 16 28`, night ? "#b67572" : "#ef9581", 1.8);
      if (wet > 0.42) {
        oval(13.8, 21.5, 2.0, 3.0, "rgba(128,46,39,0.41)", 0.31);
        oval(13.3, 20.6, 0.86, 1.45, "rgba(255,240,220,0.81)", 0.31);
      }
      c.restore();
    }

    function blossom(i) {
      const open = smooth(0.07 + i * 0.105, 0.58 + i * 0.105, bloom);
      stroke(`M 0 0 Q 2 6 -1 13`, leafInk, 3.45);
      stroke(`M 0 1 Q 1 6 -1 12`, light("#bdc17a"), 1.55);
      at(-1, 13, 0.19 * i, 0.76 + 0.24 * open, 0.76 + 0.24 * open, () => {
        oval(0, 0, 6.1, 7.7, light("#eab4ba"), 0, flowerInk, 2.6);
        for (const edgePass of [true, false]) {
          for (let j = 0; j < 5; j++) {
            const spread = smooth(j * 0.057, 0.76 + j * 0.055, open);
            const spring = 0.10 * Math.sin(Math.PI * spread) * spread;
            const angle = j * tau / 5 + 0.33 * (1 - spread) + 0.037 * Math.sin(t * 2 - j);
            at(0, 0, angle, 0.41 + 0.59 * spread, 0.36 + 0.64 * spread + spring, () => {
              const paint = edgePass ? light("#edbbc1") : linear(-4, -15, 4, 2, [
                [0, light("#fff9ec", 0.24)], [0.55, light("#f8d9d9", 0.24)],
                [1, light("#c98593", 0.30)]
              ]);
              draw(petal, paint, edgePass ? flowerInk : null, 2.5);
            });
          }
        }
        const center = 2.4 + 1.5 * open;
        oval(0, 0.3, center + 0.9, center * 0.87, light("#9b5c4b"), 0.13);
        oval(-0.4, -0.6, center, center * 0.73, light("#ffd383"), 0.13);
        oval(-1.35, -1.52, 1.05, 0.65, light("#fff0be"), -0.3);
      });
    }

    if (stage === "fall") {
      const fallingLeaves = [
        { branch: 0, x: 43, y: 122, end: 55, start: 0.08, spin: -1 },
        { branch: 1, x: 148, y: 101, end: 139, start: 0.30, spin: 1 },
        { branch: 2, x: 208, y: 120, end: 197, start: 0.19, spin: 1 }
      ];
      for (const f of fallingLeaves) {
        const u = (phase - f.start) / 0.55;
        if (u <= 0) continue;
        const [x, y] = pointOnCrown(crowns[f.branch], f.x, f.y);
        const flight = clamp(u);
        const swing = Math.sin(flight * tau * 1.7) * Math.sin(Math.PI * flight);
        const angle = f.spin * (swing * (0.9 + wind) + 0.34 * (1 - flight)) + 0.08;
        at(lerp(x, f.end, smooth(0, 1, flight)) + swing * (6 + 8 * wind),
          lerp(y, 219, flight * flight), angle, 0.57, 0.56 + 0.20 * swing, () => {
            c.globalAlpha *= smooth(0, 0.08, flight);
            leaf(1);
          });
      }
    }

    const released = [];
    for (const [i, f] of fruit.entries()) {
      const b = crowns[f.branch];
      const [x, y] = pointOnCrown(b, f.x, f.y);
      const angle = b.turn + b.flutter + f.swing;
      if (blooming) {
        at(x, y, angle, f.size, f.size, () => blossom(i));
      } else if (f.air < 0) {
        at(x, y, angle, f.scale, f.scale, () => apple(f));
      } else {
        const u = clamp(f.air);
        const flight = clamp(u / 0.72);
        const rest = (i % 2 === 0 ? -1 : 1) * 0.22;
        const landingAngle = lerp(angle, rest, smooth(0, 0.72, u))
          + (i % 2 === 0 ? -0.57 : 0.64) * Math.sin(Math.PI * flight)
          + 0.14 * Math.sin((u - 0.72) * 35) * Math.sin(Math.PI * smooth(0.72, 1, u));
        const roll = smooth(0.72, 1, u);
        const floor = 223 - (18.2 + 4 * Math.abs(Math.sin(landingAngle))) * f.scale;
        const bounceTime = clamp((u - 0.72) / 0.28);
        const bounce = 6.1 * Math.sin(Math.PI * bounceTime) * (1 - 0.43 * bounceTime);
        released.push({
          f,
          angle: landingAngle,
          x: lerp(x - 21 * f.scale * Math.sin(angle), f.landing, smooth(0, 1, u))
            + (i % 2 === 0 ? 3 : -3) * Math.sin(Math.PI * roll),
          y: lerp(y + 21 * f.scale * Math.cos(angle), floor, flight * flight) - bounce
        });
      }
    }

    released.sort((left, right) => left.y - right.y);
    for (const { f, x, y, angle } of released) {
      at(x, y, angle, f.scale, f.scale, () => {
        c.translate(0, -21);
        apple(f);
      });
    }

    if (night || env.hover) {
      c.save();
      c.transform(1, 0, -lean, 1, 224 * lean, 0);
      c.clip(band);
      const pulse = 0.12 + 0.17 * wet + 0.045 * Math.sin(t * 2.2);
      oval(126, 187, 12, 9, radial(126, 187, 12, [
        [0, `rgba(255,220,147,${pulse})`], [1, "rgba(255,220,147,0)"]
      ]));
      c.restore();
    }

    c.restore();
  }
});
