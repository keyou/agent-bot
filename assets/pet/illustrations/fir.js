Kaka.define({
  type: "plant",
  name: "圣诞树",
  use: "plant",
  draw: (() => {
    const path = d => new Path2D(d);
    const tau = Math.PI * 2;
    const clamp = (n, low = 0, high = 1) => Math.min(high, Math.max(low, n));
    const number = (n, fallback) => Number.isFinite(n) ? n : fallback;
    const mix = (a, b, u) => a + (b - a) * u;
    const smooth = (a, b, x) => {
      const u = clamp((x - a) / (b - a));
      return u * u * (3 - 2 * u);
    };

    function tint(from, to, amount) {
      const a = parseInt(from.slice(1), 16);
      const b = parseInt(to.slice(1), 16);
      const channel = shift => Math.round(mix((a >> shift) & 255, (b >> shift) & 255, amount));
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    function stops(gradient, colors) {
      for (const [position, color] of colors) gradient.addColorStop(position, color);
      return gradient;
    }

    function linear(c, x1, y1, x2, y2, colors) {
      return stops(c.createLinearGradient(x1, y1, x2, y2), colors);
    }

    function radial(c, x, y, radius, colors) {
      return stops(c.createRadialGradient(x, y, 0, x, y, radius), colors);
    }

    function paint(c, shape, fill, edge, width) {
      if (fill) {
        c.fillStyle = fill;
        c.fill(shape);
      }
      if (edge) {
        c.strokeStyle = edge;
        c.lineWidth = width;
        c.stroke(shape);
      }
    }

    function oval(c, x, y, rx, ry, fill, edge, width, angle = 0) {
      c.beginPath();
      c.ellipse(x, y, rx, ry, angle, 0, tau);
      c.fillStyle = fill;
      c.fill();
      if (edge) {
        c.strokeStyle = edge;
        c.lineWidth = width;
        c.stroke();
      }
    }

    const trunk = path(`M 116 176 C 118 170 138 169 143 175
      C 142 192 141 203 147 214 Q 151 221.8 130 221.8 Q 107 221.8 110 215
      C 115 205 116 192 116 176 Z`);
    const trunkShine = path(`M 120 193 Q 120 206 116 214`);
    const trunkRim = path(`M 134 218 Q 141 217.5 144 215`);

    const tiers = [
      {
        pivot: 150,
        light: [72, 154, 168, 226],
        glaze: [94, 183, 64],
        rimY: 195,
        contactY: 167,
        colors: ["#8fbc78", "#50985e", "#246044"],
        shell: `M 120 117 C 124 110 131 111 136 118
          C 150 141 168 160 194 179 C 207 189 220 193 218 200
          C 216 206 201 211 182 211 C 174 212 166 210 158 209
          C 149 213 138 214 130 213 C 119 214 109 212 101 209
          C 93 211 85 211 78 211 C 62 212 48 208 41 203
          C 35 199 36 194 42 189 C 52 180 62 175 74 164
          C 95 144 111 132 120 117 Z`,
        hem: `M 31 190 C 51 198 78 203 101 199 C 109 202 120 204 130 203
          C 140 204 149 202 158 199 C 177 204 204 198 224 188`,
        reflect: `M 161 207 C 178 210 197 207 207 202`,
        contact: `M 52 160 C 79 150 176 148 207 161 C 202 171 182 179 162 178
          C 151 183 138 183 125 182 C 112 183 103 181 96 178 C 76 179 58 172 52 160 Z`,
        snow: `M 46 188 C 63 171 82 157 102 154 C 129 149 158 153 179 166
          C 195 177 207 182 211 188 C 209 193 198 192 190 186
          C 184 181 179 182 175 186 C 169 190 162 188 157 185
          C 149 179 143 185 135 186 C 126 188 119 181 112 183
          C 104 185 100 189 94 187 C 88 186 84 182 78 185
          C 71 188 68 191 62 189 C 56 187 49 192 46 188 Z`,
        lamps: [[89, 199, 3.0], [141, 201, 3.3], [179, 182, 2.6]],
        flowers: [[138, 182, 0.94, 0.16], [76, 193, 1.01, -0.24]],
        fruit: [[64, 193, 8.7, false, 0.095, -22], [115, 193, 10.6, false, 0.39, -17],
          [160, 193, 8.0, true, 0.58, 13], [193, 193, 8.5, false, 0.21, 21]],
        drip: [75, 193]
      },
      {
        pivot: 107,
        light: [83, 113, 157, 185],
        glaze: [102, 145, 53],
        rimY: 157,
        contactY: 129,
        colors: ["#9ac382", "#559e64", "#28684a"],
        shell: `M 120 85 C 123 79 130 79 135 86
          C 147 109 158 126 182 145 C 193 154 204 157 200 164
          C 196 171 177 175 162 172 C 151 177 138 178 125 176
          C 113 178 103 175 95 172 C 82 174 70 172 60 168
          C 53 165 51 160 57 154 C 65 146 78 140 89 128
          C 105 111 114 96 120 85 Z`,
        hem: `M 46 155 C 63 162 79 165 95 162 C 105 166 115 168 125 166
          C 137 169 151 166 162 163 C 176 165 197 161 209 153`,
        reflect: `M 165 169 C 176 171 187 168 192 165`,
        contact: `M 63 123 C 89 116 167 111 188 122 C 186 131 173 137 154 137
          C 143 142 133 142 121 141 C 108 142 97 138 91 137 C 80 138 70 133 63 123 Z`,
        snow: `M 63 153 C 75 138 91 128 105 125 C 134 119 160 123 178 136
          C 186 142 192 148 195 153 C 190 157 181 154 175 149
          C 169 145 164 150 158 149 C 150 148 145 142 139 143
          C 131 146 125 144 117 142 C 109 139 105 146 98 147
          C 91 146 88 145 82 150 C 75 155 69 156 63 153 Z`,
        lamps: [[99, 158, 2.9], [146, 163, 3.3]],
        flowers: [[137, 146, 1.00, -0.18], [87, 154, 0.87, 0.24]],
        fruit: [[82, 153, 9.2, false, 0.29, -21], [120, 155, 7.7, true, 0.51, 10],
          [167, 153, 10.0, false, 0.34, 24]],
        drip: [181, 154]
      },
      {
        pivot: 65,
        light: [94, 67, 151, 143],
        glaze: [111, 90, 43],
        rimY: 117,
        colors: ["#a6cd88", "#5da46a", "#2e6b4b"],
        shell: `M 120 57 C 124 50 131 50 134 58
          C 144 78 154 94 173 108 C 181 114 187 118 182 124
          C 177 131 166 133 152 131 C 143 136 133 137 121 135
          C 109 137 99 134 91 131 C 84 132 76 129 72 126
          C 66 121 71 116 77 111 C 96 95 110 75 120 57 Z`,
        hem: `M 63 115 C 73 120 82 123 91 122 C 101 126 112 128 121 126
          C 133 128 143 127 152 122 C 166 124 179 120 191 112`,
        reflect: `M 153 128 C 161 130 173 127 178 123`,
        snow: `M 120 54 C 126 48 132 51 136 61 C 141 73 147 84 156 94
          C 153 99 146 96 140 92 C 134 88 132 83 128 86
          C 123 89 119 87 118 83 C 116 78 112 86 107 86
          C 103 86 103 83 106 79 C 112 70 116 61 120 54 Z`,
        lamps: [[126, 123, 3.1], [146, 98, 2.4]],
        flowers: [[126, 94, 0.86, 0.15], [106, 115, 0.95, -0.14]],
        fruit: [[105, 113, 8.8, false, 0.46, -24], [149, 117, 7.1, true, 0.65, 22]],
        drip: [86, 118]
      }
    ].map(tier => ({
      ...tier,
      shell: path(tier.shell),
      hem: path(tier.hem),
      band: path(`${tier.hem} L 238 232 L 18 232 Z`),
      reflect: path(tier.reflect),
      snow: path(tier.snow),
      contact: tier.contact ? path(tier.contact) : null
    }));

    const star = path(`M -3 -22 Q 0 -27 3 -22 L 8 -11 Q 8.8 -9.6 11 -9.2
      L 22 -8 Q 27 -7.4 23 -3.5 L 14 4.8 Q 13 6 13.5 8
      L 16 19 Q 17 24 12.3 21.5 L 2 16 Q 0 14.8 -2 16
      L -12.3 21.5 Q -17 24 -16 19 L -13.5 8 Q -13 6 -14 4.8
      L -23 -3.5 Q -27 -7.4 -22 -8 L -11 -9.2 Q -8.8 -9.6 -8 -11 Z`);
    const starMount = path(`M -3 9 Q 0 7 3 9 L 4 21 Q 0 25 -4 21 Z`);
    const starFacet = path(`M 0 -24 Q 3 -11 2 0 L 24 -7 L 14 6 L 16 22
      L 1 15 Q -1 8 2 0 L -14 5 Z`);
    const starShine = path(`M -16 -5 L -9 -6 Q -6.6 -6.4 -5.4 -9.1 L -1.3 -18`);
    const starRim = path(`M 3 13 L 12.2 18.2`);
    const seed = path(`M 107 181 C 104 171 115 162 130 160 C 141 158 151 164 152 173
      C 154 184 144 196 132 199 C 119 203 110 193 107 181 Z`);
    const seedSeam = path(`M 114 187 C 124 190 139 181 146 169`);
    const seedShoot = path(`M 122 169 C 116 161 118 151 129 148
      C 129 155 138 159 132 167 Q 128 171 122 169 Z`);
    const root = path(`M 123 185 C 133 192 124 202 131 207
      C 135 211 143 212 147 217 Q 150 221 145 220
      C 139 217 135 214 131 215 C 127 216 125 220 121 222
      Q 117 223 119 219 Q 123 215 124 211 C 117 208 112 214 106 212
      Q 103 211 107 209 C 112 208 117 205 120 203
      C 117 198 121 194 117 190 Z`);

    const petal = new Path2D();
    for (let i = 0; i < 5; i++) {
      const angle = i * tau / 5 - Math.PI / 2;
      const half = Math.PI / 5;
      const x = Math.cos(angle);
      const y = Math.sin(angle);
      if (i === 0) petal.moveTo(4.6 * Math.cos(angle - half), 4.6 * Math.sin(angle - half));
      petal.bezierCurveTo(
        11.9 * x + 6.1 * y, 11.9 * y - 6.1 * x,
        11.9 * x - 6.1 * y, 11.9 * y + 6.1 * x,
        4.6 * Math.cos(angle + half), 4.6 * Math.sin(angle + half)
      );
    }
    petal.closePath();

    const stalk = path(`M -1 -0.49 Q -1.7 -3.9 1 -5.1`);
    const berryRim = path(`M 0.23 0.77 Q 0.62 0.70 0.77 0.37`);
    const budStem = path(`M 1 -2 Q 4 -6 3 -9`);

    return function draw(c, env = {}, r = {}, a) {
      const stage = r.stage || "fruit";
      const phase = clamp(number(r.phase, 0));
      const growth = clamp(number(r.growth, phase));
      const wear = clamp(number(r.wear, 0));
      const time = number(r.time, 0);
      const wave = (time % 12) * tau / 12;
      const action = r.action === "bloom" || r.action === "drop" ? r.action : "idle";
      let gesture = phase;
      if (a && a.state) {
        const old = a.state.firGesture;
        if (!old || old.action !== action || old.stage !== stage || time < old.start) {
          a.state.firGesture = { action, stage, start: time, progress: old ? 0 : phase };
        }
        const active = a.state.firGesture;
        const duration = action === "drop" ? 2.65 : 1.8;
        gesture = clamp(active.progress + (time - active.start) / duration);
      }

      const snow = env.snow || env.sky === "snow" ? 1 : 0;
      const rain = !snow && (env.rain || env.sky === "rain") ? 1 : 0;
      const wind = clamp(number(env.wind, 0));
      const hour = clamp(number(env.hour, 12) + number(env.minute, 0) / 60, 0, 24);
      const dusk = Math.max(env.night ? 0.92 : 0, smooth(16.9, 19.6, hour), 1 - smooth(5, 7, hour));
      const evening = Math.max(env.night ? 1 : 0, smooth(16.95, 18.45, hour), 1 - smooth(5.15, 6.7, hour));
      const warmSun = env.sun || env.sky === "sun" ? 1 : 0;
      const dx = number(env.kakaDx, 0);
      const dy = number(env.kakaDy, 0);
      const distance = number(env.kakaDistance, Math.hypot(dx, dy));
      const near = env.kakaPresent ? 1 - smooth(30, 123, distance) : 0;
      const lean = clamp(dx * (r.facing === -1 ? -1 : 1) / 63, -1, 1) * near;
      const lights = Math.max(evening, 0.32 * near, env.hover ? 0.27 : 0);
      const young = stage === "sprout";
      const flowerStage = stage === "flower";
      const berries = stage === "fruit" || stage === "wilt" || stage === "fall";
      const maturity = 0.82 * phase + 0.18 * growth;
      const sag = stage === "fall" ? 1 : stage === "wilt" ? smooth(0.04, 0.94, phase) : 0;
      const naturalDrop = stage === "fall" ? mix(0.15, 1, phase)
        : stage === "wilt" ? 0.15 * smooth(0.46, 1, phase) : 0;
      const shedding = Math.max(naturalDrop, action === "drop" && berries ? gesture : 0);
      const shake = action === "drop" && berries
        ? Math.sin(gesture * tau * 2.5) * smooth(0, 0.09, gesture) * (1 - smooth(0.24, 0.54, gesture))
        : 0;
      const falling = [];

      const foliage = color => tint(color, "#39483e", 0.23 * dusk + 0.09 * rain);
      const gold = color => tint(color, "#8b6551", 0.17 * dusk);
      const wood = color => tint(color, "#67524e", 0.2 * dusk);

      function bloomAt(index) {
        const delay = (2 - index) * 0.083;
        return action === "bloom"
          ? smooth(delay, delay + 0.27, gesture) * (1 - smooth(0.68 + delay, 0.83 + delay, gesture))
          : 0;
      }

      const poses = tiers.map((tier, index) => {
        const swell = bloomAt(index);
        const flex = Math.sin(wave * 2 - index * 0.74);
        const breeze = Math.sin(wave * 3 - index * 0.43);
        return {
          pivot: tier.pivot,
          x: (index + 1) * (0.44 * flex + (0.25 + 0.92 * wind) * breeze + 0.95 * lean)
            + shake * (0.65 + index * 0.68),
          y: snow * (1.35 + 0.42 * index) + 0.37 * flex - (0.62 + 0.35 * index) * swell
            + (young && index === 2 ? 10 + 10 * (1 - maturity) : 0),
          angle: ((0.006 + 0.011 * wind) * breeze + 0.006 * flex + 0.009 * lean
            + 0.011 * shake) * (0.7 + index * 0.31) / (1 + snow * 0.53),
          sx: 1 + snow * (0.03 - index * 0.007) + swell * 0.026,
          sy: 1 + snow * (0.041 - index * 0.009) + flex * 0.004 - swell * 0.017
        };
      });

      function point(pose, x, y) {
        const u = (x - 126) * pose.sx;
        const v = (y - pose.pivot) * pose.sy;
        const cosine = Math.cos(pose.angle);
        const sine = Math.sin(pose.angle);
        return {
          x: 126 + pose.x + u * cosine - v * sine,
          y: pose.pivot + pose.y + u * sine + v * cosine
        };
      }

      function drawRoot() {
        c.save();
        c.translate(0, 222);
        c.scale(1, mix(0.79, 1, smooth(0, 0.86, maturity)));
        c.translate(0, -222);
        paint(c, root, linear(c, 118, 188, 132, 220, [
          [0, wood("#c7834e")], [0.52, wood("#e3ac70")], [1, wood("#f6d398")]
        ]), "#70482f", 2.7);
        c.restore();

        c.save();
        c.translate(126, 167);
        c.rotate(0.06 * wind * Math.sin(wave * 3) + 0.035 * lean);
        c.scale(1, mix(0.61, 1, smooth(0, 0.75, maturity)));
        c.translate(-126, -167);
        paint(c, seedShoot, linear(c, 121, 150, 133, 169, [
          [0, foliage("#d8e29a")], [0.51, foliage("#95b666")], [1, foliage("#4c7545")]
        ]), "#46643a", 2.6);
        c.restore();

        paint(c, seed, linear(c, 113, 163, 145, 199, [
          [0, wood("#f4cc8d")], [0.39, wood("#cb8c53")],
          [0.82, wood("#97603e")], [1, wood("#b78057")]
        ]), "#69442f", 4.0);
        paint(c, seedSeam, null, "rgba(103,57,35,0.67)", 2.2);
        oval(c, 121, 170, 7.4, 2.5, rain ? "#ffe6ba" : "#f6d7a4", null, 0, -0.43);
      }

      function drawTrunk() {
        paint(c, trunk, linear(c, 113, 193, 147, 198, [
          [0, wood("#ad754d")], [0.36, wood("#b67d50")],
          [0.77, wood("#79513b")], [1, wood("#9b7355")]
        ]), "#5f412f", 4.2);
        paint(c, trunkShine, null, "rgba(255,219,170,0.29)", 2.2);
        paint(c, trunkRim, null, "rgba(246,197,155,0.32)", 1.6);
      }

      function drawLamp(x, y, radius, index, slot) {
        const crest = 0.74 + 0.21 * Math.sin(wave * 3 - (2 - index) * 0.91 - slot * 0.22);
        const power = lights * crest;
        if (power > 0.016) {
          const halo = 8.2 + 4.4 * power;
          c.fillStyle = radial(c, x, y, halo, [
            [0, `rgba(255,214,107,${0.50 * power})`],
            [0.45, `rgba(255,200,89,${0.21 * power})`],
            [1, "rgba(255,200,89,0)"]
          ]);
          c.fillRect(x - halo, y - halo, halo * 2, halo * 2);
        }
        oval(c, x + 0.2, y + 0.8, radius + 0.9, radius * 0.88 + 0.55, "#355d41");
        oval(c, x, y, radius, radius * 0.83, tint("#c9974f", "#ffe0a0", power), "#7b673c", 0.85);
        oval(c, x - 0.55, y - 0.60, radius * 0.45, radius * 0.31,
          tint("#ebc985", "#fffde3", power));
      }

      function drawRain(tier, index) {
        const cycle = (time / 3.6 + index * 0.31) % 1;
        const u = (cycle + 1) % 1;
        const alpha = smooth(0, 0.18, u) * (1 - smooth(0.76, 1, u));
        const x = tier.drip[0] - 2.3 * u;
        const y = tier.drip[1] + 5.1 * u;
        c.save();
        c.globalAlpha *= alpha;
        oval(c, x, y, 2.55, 3.45, "rgba(40,82,68,0.56)", "rgba(209,241,213,0.36)", 0.9, 0.32);
        oval(c, x - 0.72, y - 1.18, 0.78, 1.13, "rgba(244,252,233,0.83)", null, 0, 0.32);
        c.restore();
      }

      function drawFlower(x, y, size, angle, opening, opacity) {
        if (opacity <= 0.005) return;
        c.save();
        c.globalAlpha *= opacity;
        c.translate(x, y);
        c.rotate(angle);
        c.scale(size * mix(0.45, 1, opening), size * mix(0.62, 1, opening));
        paint(c, petal, linear(c, -6, -8, 5, 9, [
          [0, "#fff6dc"], [0.5, "#f7e5ca"], [1, "#dcb09e"]
        ]), "#8e665b", 2);
        oval(c, 0.15, 0.25, 3.3, 2.9, "#dfa454", "#ae7d48", 0.9);
        oval(c, -0.60, -0.6, 1.25, 0.85, "#ffdc8a");
        c.restore();
      }

      function drawBerry(x, y, radius, amber, angle, opacity, squash, attached) {
        c.save();
        c.globalAlpha *= opacity;
        c.translate(x, y);
        c.rotate(angle);
        c.scale(1 + 0.37 * squash, 1 - squash);
        const edge = amber ? "#825322" : "#792f2e";
        if (attached) paint(c, budStem, null, "#4e5031", 1.95);
        c.beginPath();
        c.moveTo(radius * 0.14, -radius * 0.79);
        c.quadraticCurveTo(-radius * 0.04, -radius * 1.13, radius * 0.19, -radius * 1.25);
        c.strokeStyle = amber ? "#825a32" : "#633f2c";
        c.lineWidth = 1.75;
        c.stroke();
        const glass = stops(c.createRadialGradient(
          -radius * 0.35, -radius * 0.50, radius * 0.04, radius * 0.08, radius * 0.09, radius * 1.12
        ), amber ? [
          [0, gold("#ffe6a0")], [0.39, gold("#fac85f")], [0.70, gold("#dc9431")], [1, gold("#a66029")]
        ] : [
          [0, gold("#ffae87")], [0.36, gold("#f67357")], [0.68, gold("#d3463e")], [1, gold("#942d33")]
        ]);
        oval(c, 0, 0, radius, radius * 0.97, glass, edge, 2.2);
        oval(c, -radius * 0.34, -radius * 0.40, radius * 0.23, radius * 0.105,
          amber ? "rgba(255,250,212,0.85)" : "rgba(255,231,199,0.77)", null, 0, -0.47);
        c.save();
        c.scale(radius, radius);
        paint(c, berryRim, null, amber ? "rgba(255,222,136,0.44)" : "rgba(255,170,134,0.46)", 0.11);
        c.restore();
        c.restore();
      }

      function drawTier(tier, index) {
        const pose = poses[index];
        c.save();
        c.translate(126 + pose.x, pose.pivot + pose.y);
        c.rotate(pose.angle);
        c.scale(pose.sx, pose.sy);
        c.translate(-126, -pose.pivot);

        paint(c, tier.shell, linear(c, ...tier.light, [
          [0, foliage(tier.colors[0])], [0.51, foliage(tier.colors[1])], [1, foliage(tier.colors[2])]
        ]));
        c.save();
        c.clip(tier.shell);
        const [gx, gy, gr] = tier.glaze;
        const sheen = (0.17 + 0.055 * warmSun + 0.064 * rain) * (1 - 0.39 * dusk - 0.27 * wear);
        c.fillStyle = radial(c, gx, gy, gr, [
          [0, `rgba(237,251,197,${sheen})`], [0.60, `rgba(218,242,181,${sheen * 0.43})`],
          [1, "rgba(218,242,181,0)"]
        ]);
        c.fillRect(gx - gr, gy - gr, gr * 2, gr * 2);
        paint(c, tier.band, linear(c, 80, tier.rimY, 89, tier.rimY + 22, [
          [0, foliage("#438255")], [0.58, foliage("#285b40")], [1, foliage("#50775b")]
        ]));
        paint(c, tier.hem, null, linear(c, 52, 0, 202, 0, [
          [0, "rgba(193,223,150,0.10)"], [0.32, "rgba(205,233,164,0.50)"],
          [0.7, "rgba(186,220,153,0.24)"], [1, "rgba(186,220,153,0.06)"]
        ]), rain ? 2.2 : 1.8);
        paint(c, tier.reflect, null, "rgba(178,216,170,0.55)", 1.8);
        if (tier.contact && !young) {
          paint(c, tier.contact, linear(c, 0, tier.contactY, 0, tier.contactY + 16, [
            [0, "rgba(26,56,36,0.53)"], [0.68, "rgba(35,64,42,0.29)"], [1, "rgba(35,64,42,0)"]
          ]));
        }
        if (snow) {
          const frost = tier.rimY - 26;
          paint(c, tier.snow, linear(c, 83, frost - 8, 148, frost + 27, [
            [0, tint("#fff9eb", "#b0acae", dusk * 0.23)],
            [0.65, tint("#e9eddf", "#a69ba8", dusk * 0.27)],
            [1, tint("#c8d3c8", "#938b9c", dusk * 0.28)]
          ]), "#8ca897", 1.9);
        }
        if (rain) drawRain(tier, index);
        if (!young) {
          tier.lamps.forEach(([x, y, radius], slot) => drawLamp(x, y, radius, index, slot));
        }
        c.restore();
        paint(c, tier.shell, null, foliage("#234b35"), 4.3);

        const swell = bloomAt(index);
        if (flowerStage || swell > 0.01) {
          const count = flowerStage ? tier.flowers.length : 1;
          for (let i = 0; i < count; i++) {
            const [x, y, size, tilt] = tier.flowers[i];
            const bloom = flowerStage
              ? clamp(0.26 + 0.74 * smooth(i * 0.12 + (2 - index) * 0.055, 0.74 + i * 0.12, phase) + swell * 0.2)
              : swell;
            drawFlower(x, y, size, tilt + 0.061 * Math.sin(wave * 3 - index - i),
              bloom, flowerStage ? 1 : smooth(0.02, 0.39, swell));
          }
        }

        if (berries) {
          tier.fruit.forEach(([x, y, radius, amber, release, drift], slot) => {
            const angle = wind * 0.14 * Math.sin(wave * 4 - index - slot * 0.7)
              + 0.049 * Math.sin(wave * 2 - slot) + 0.075 * shake + sag * drift * 0.0035;
            const restingY = y + sag * (1.5 + radius * 0.10);
            if (shedding <= release) {
              oval(c, x + 1.9, restingY + 1.8, radius * 0.93, radius * 0.83, "rgba(32,56,35,0.26)");
              drawBerry(x, restingY, radius, amber, angle, 1, 0, true);
              return;
            }
            const duration = 0.25 + 0.08 * clamp((196 - y) / 88);
            const u = (shedding - release) / duration;
            if (u >= 1) return;
            const from = point(pose, x, restingY);
            const flight = clamp(u / 0.72);
            const rebound = clamp((u - 0.72) / 0.28);
            const squash = 0.17 * smooth(0.65, 0.72, u) * (1 - smooth(0, 0.27, rebound));
            const reboundHeight = 6 * Math.sin(Math.PI * rebound) * (1 - 0.65 * rebound);
            falling.push({
              x: mix(from.x, x + drift, flight * (1.26 - 0.26 * flight)) + drift * 0.08 * rebound,
              y: mix(from.y, 224 - (radius + 1.2) * (1 - squash), flight * flight) - reboundHeight,
              radius,
              amber,
              angle: mix(angle + pose.angle, drift * 0.022, flight) + drift * 0.011 * Math.sin(Math.PI * flight),
              opacity: 1 - smooth(0.79, 1, u),
              squash
            });
          });
        }
        c.restore();
      }

      function drawStar() {
        const pose = poses[2];
        const at = point(pose, 126, 39.5);
        const pulse = lights * (0.76 + 0.22 * Math.sin(wave * 3 + 0.42));
        c.save();
        c.translate(at.x, at.y);
        c.rotate(pose.angle * 0.66 + (0.010 + 0.021 * wind) * Math.sin(wave * 3 - 1.57) - 0.014 * shake);
        if (young) c.scale(mix(0.69, 0.91, maturity), mix(0.74, 0.92, maturity));
        paint(c, starMount, linear(c, -4, 0, 4, 0, [
          [0, gold("#efd18a")], [1, gold("#ae743e")]
        ]), "#76512b", 2.2);
        c.save();
        c.translate(3.7, 3.1);
        paint(c, star, linear(c, -12, -11, 20, 19, [
          [0, gold("#dca54c")], [0.67, gold("#a36b34")], [1, gold("#ba8241")]
        ]), "#77502b", 3.3);
        c.restore();
        paint(c, star, linear(c, -15, -19, 17, 22, [
          [0, gold("#fff1bb")], [0.40, gold("#f8cf73")],
          [0.77, gold("#eead48")], [1, gold("#d58c42")]
        ]), "#8a592b", 3.0);
        c.save();
        c.clip(star);
        paint(c, starFacet, linear(c, -4, -19, 18, 16, [
          [0, "rgba(255,248,205,0.30)"], [0.47, "rgba(255,226,152,0.08)"],
          [1, "rgba(155,92,44,0.22)"]
        ]));
        c.fillStyle = radial(c, -1.8, -3.1, 17, [
          [0, `rgba(255,250,210,${0.66 * pulse})`],
          [0.51, `rgba(255,230,158,${0.32 * pulse})`], [1, "rgba(255,230,158,0)"]
        ]);
        c.fillRect(-20, -22, 38, 38);
        paint(c, starShine, null, "#fff1ba", 1.9);
        paint(c, starRim, null, "rgba(255,220,147,0.64)", 1.6);
        c.restore();
        c.restore();
      }

      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";
      if (stage === "root") {
        drawRoot();
      } else {
        if (young) {
          c.translate(128, 224);
          c.scale(mix(0.54, 0.73, maturity), mix(0.51, 0.73, maturity));
          c.translate(-128, -224);
        }
        drawTrunk();
        drawTier(tiers[0], 0);
        if (!young) drawTier(tiers[1], 1);
        drawTier(tiers[2], 2);
        drawStar();
        falling.sort((a, b) => a.y - b.y);
        for (const berry of falling) {
          drawBerry(berry.x, berry.y, berry.radius, berry.amber, berry.angle, berry.opacity, berry.squash, false);
        }
      }
      c.restore();
    };
  })()
});
