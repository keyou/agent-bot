Kaka.define({
  type: "object",
  name: "棉花糖热可可",
  use: "harvest",

  draw(c, env = {}, r = {}, a) {
    const tau = Math.PI * 2;
    const clamp = (value, lo, hi) => Math.max(lo, Math.min(hi, value));
    const fraction = value => value - Math.floor(value);
    const time = Number.isFinite(r.time) ? r.time : 0;
    const stage = r.stage === "worn" ? 2 : r.stage === "used" ? 1 : 0;
    const snow = env.snow || env.sky === "snow";
    const rain = !snow && (env.rain || env.sky === "rain");
    const overcast = snow || rain || env.sky === "cloud";
    const night = Boolean(env.night);
    const temperature = Number.isFinite(env.temperature) ? env.temperature : snow ? -3 : 18;
    const cold = clamp((17 - temperature) / 23, 0, 1);
    const wind = Number.isFinite(env.wind) ? clamp(env.wind, 0, 1) : 0;
    const shade = night ? 1 : overcast ? 0.30 : 0;
    const gloss = night ? 0.71 : overcast ? 0.80 : env.sun || env.sky === "sun" ? 1.12 : 1;

    const targetStir = r.action === "use" ? 1 : 0;
    let stir = targetStir;
    if (a && a.state) {
      const previous = a.state.cocoaStir;
      if (Number.isFinite(previous) && Number.isFinite(a.dt) && a.dt > 0 && a.dt < 0.3) {
        const speed = targetStir ? 8 : 5;
        stir = targetStir + (clamp(previous, 0, 1) - targetStir) * Math.exp(-speed * a.dt);
      }
      a.state.cocoaStir = stir;
    }

    const turn = (time % 2.4) * tau / 2.4;
    const drift = (time % 4.6) * tau / 4.6;
    const surfaceY = [116.5, 122.5, 129.5][stage];
    const candyX = 84 + 1.0 * Math.sin(drift) + stir * 10.5 * Math.cos(turn);
    const candyY = surfaceY + 1 + stir * 4.1 * Math.sin(turn);
    const candyTilt = 0.025 + 0.018 * Math.sin(drift - 0.6) + stir * 0.18 * Math.sin(turn - 0.48);

    function lit(hex) {
      const rgb = Number.parseInt(hex.slice(1), 16);
      const red = Math.round((rgb >> 16) * (1 - 0.21 * shade) + 8 * shade);
      const green = Math.round(((rgb >> 8) & 255) * (1 - 0.24 * shade) + 5 * shade);
      const blue = Math.round((rgb & 255) * (1 - 0.19 * shade) + 9 * shade);
      return `rgb(${red},${green},${blue})`;
    }

    function linear(x1, y1, x2, y2, stops, material = false) {
      const gradient = c.createLinearGradient(x1, y1, x2, y2);
      for (const [offset, color] of stops) {
        gradient.addColorStop(offset, material ? lit(color) : color);
      }
      return gradient;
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
    }

    function oval(x, y, rx, ry, angle = 0) {
      const path = new Path2D();
      path.ellipse(x, y, rx, ry, angle, 0, tau);
      return path;
    }

    function clipped(path, draw) {
      c.save();
      c.clip(path);
      draw();
      c.restore();
    }

    const profiles = stage === 0
      ? [[126, -14, 0.73, 0.13], [154, -6, 0.84, 0.22], [110, -1, 0.99, -0.16]]
      : stage === 1
        ? [[145, -9, 0.76, 0.20], [111, -3, 0.95, -0.13]]
        : [[119, -6, 0.96, -0.09]];

    const marshmallows = profiles.map(([x, depth, size, tilt], index) => {
      const lift = turn - 0.75 - index * 0.58;
      const wave = Math.sin(lift);
      return {
        x: x + 0.65 * Math.sin(drift + index) + 3.0 * stir * Math.cos(lift),
        y: surfaceY + depth + 0.85 * Math.sin(drift + index * 1.7) + stir * (2.6 * wave + 0.55 * Math.sin(2 * lift)),
        size,
        tilt: tilt + 0.024 * Math.sin(drift + index) + 0.12 * stir * Math.cos(lift - 0.40),
        squash: 1 + 0.055 * stir * Math.sin(lift - 0.68)
      };
    });

    c.save();
    c.lineJoin = "round";
    c.lineCap = "round";

    const handle = new Path2D(`
      M 174 114 C 191 98 213 100 226 112
      C 239 124 237 146 227 161 C 216 178 196 187 173 179
      L 177 158 C 191 163 205 156 211 145 C 219 130 210 118 199 120
      C 191 121 186 126 179 133 Z
    `);
    paint(handle, linear(185, 105, 231, 175, [
      [0, "#eb6870"], [0.23, "#da4a5c"], [0.49, "#ab2c46"],
      [0.77, "#77243e"], [1, "#ac4a5c"]
    ], true));
    clipped(handle, () => {
      paint(handle, linear(177, 140, 209, 140, [
        [0, "rgba(85,20,42,0.65)"], [1, "rgba(85,20,42,0)"]
      ]));
      paint("M 186 112 C 199 103 213 105 222 114", null,
        `rgba(255,193,170,${0.62 * gloss})`, 2.6);
      paint("M 230 132 C 231 147 221 163 210 171", null,
        "rgba(247,150,161,0.49)", 2.5);
      paint("M 190 163 C 202 161 213 152 216 142", null,
        "rgba(240,115,125,0.50)", 2);
    });
    paint(handle, null, lit("#591e33"), 4.4);

    if (snow) {
      paint(`
        M 195 103 C 200 98 206 97 213 100
        C 219 102 224 106 225 110 C 225 113 221 112 218 110
        C 210 105 203 104 198 106 C 195 108 193 106 195 103 Z
      `, linear(204, 98, 210, 111, [
        [0, "#fffaf1"], [0.56, "#f2e4e2"], [1, "#c6aab8"]
      ], true), lit("#986776"), 1.8);
    }

    const body = new Path2D(`
      M 25 112 C 25 95 62 83 107 83 C 152 83 189 95 189 112
      C 190 139 184 180 170 199 C 158 217 136 221.8 107 221.8
      C 78 221.8 55 217 42 201 C 29 183 24 142 25 112 Z
    `);
    paint(body, linear(26, 133, 193, 176, [
      [0, "#eb6170"], [0.16, "#f4777c"], [0.36, "#e14d61"],
      [0.62, "#c1334f"], [0.84, "#912643"], [0.95, "#7c2340"], [1, "#ae5265"]
    ], true));

    clipped(body, () => {
      paint(body, linear(115, 125, 115, 224, [
        [0, "rgba(82,18,45,0)"], [0.56, "rgba(88,23,46,0.06)"],
        [0.88, "rgba(78,18,43,0.27)"], [1, "rgba(70,18,40,0.53)"]
      ]));
      paint(`
        M 30 123 C 44 135 67 141 91 143
        C 70 150 54 151 53 172 C 52 184 57 196 59 203
        C 44 194 36 177 32 159 C 29 144 28 132 30 123 Z
      `, linear(32, 145, 78, 181, [
        [0, `rgba(255,203,179,${0.37 * gloss})`],
        [0.65, "rgba(255,150,142,0.11)"], [1, "rgba(255,150,142,0)"]
      ]));
      paint("M 36 141 C 37 153 40 165 44 172", null,
        `rgba(255,211,186,${0.72 * gloss})`, 3.2);
      paint("M 180 142 C 179 160 173 182 165 193", null,
        "rgba(245,151,163,0.45)", 2.5);
      paint("M 63 209 C 83 219 130 220 153 207", null,
        "rgba(250,150,150,0.36)", 2.3);

      const flake = new Path2D();
      function flakePoint(angle, distance, sideways = 0) {
        const dx = Math.cos(angle) * distance - Math.sin(angle) * sideways;
        const dy = Math.sin(angle) * distance + Math.cos(angle) * sideways;
        return [104 + dx * (1 - 0.0029 * dy), 174 + 0.96 * dy - 2.1 * (dx / 28) ** 2 + 0.035 * dx];
      }

      for (let index = 0; index < 6; index++) {
        const angle = index * tau / 6 - Math.PI / 2;
        const tip = flakePoint(angle, 29);
        const fork = flakePoint(angle, 15.8);
        flake.moveTo(104, 174);
        flake.lineTo(tip[0], tip[1]);
        for (const side of [-1, 1]) {
          const branch = flakePoint(angle, 21.7, side * 6.1);
          flake.moveTo(fork[0], fork[1]);
          flake.lineTo(branch[0], branch[1]);
        }
      }

      c.save();
      c.translate(0.45, 1);
      paint(flake, null, "rgba(102,25,43,0.49)", 7.2);
      c.restore();
      paint(flake, null, linear(85, 147, 125, 204, [
        [0, "#fff9e9"], [0.56, "#ffecd2"], [1, "#edc0ae"]
      ], true), 5.15);

      if (rain) {
        for (const [x, y, size, offset] of [[165, 151, 1, 0.31], [151, 185, 0.68, 0.72]]) {
          const progress = fraction((time % 3.5) / 3.5 + offset);
          const dropY = y + 6 * progress;
          c.save();
          c.globalAlpha *= 0.40 + 0.55 * Math.sin(Math.PI * progress);
          paint(oval(x - progress, dropY, 2.4 * size, 4.1 * size, 0.2),
            linear(x - 2, dropY - 4, x + 2, dropY + 4, [
              [0, "rgba(255,234,218,0.18)"], [0.55, "rgba(103,29,57,0.32)"],
              [1, "rgba(255,206,195,0.65)"]
            ]), "rgba(102,26,54,0.46)", 1);
          paint(oval(x - progress - 0.7, dropY - 1.5 * size, 0.85 * size, 1.35 * size, 0.2),
            "rgba(255,241,218,0.83)");
          c.restore();
        }
      }
    });
    paint(body, null, lit("#5c2035"), 4.4);

    const gold = linear(43, 87, 160, 145, [
      [0, "#fff0bc"], [0.24, "#eec27a"], [0.48, "#c38a4c"],
      [0.68, "#edbd73"], [0.87, "#d89d59"], [1, "#a45d3b"]
    ], true);
    const cavity = oval(107, 112, 74.5, 23.3);
    paint(oval(107, 112, 82, 29), gold, lit("#612735"), 4.2);
    paint(cavity, linear(87, 88, 111, 135, [
      [0, "#e4a879"], [0.22, "#c57e59"], [0.61, "#98503e"], [1, "#662e2b"]
    ], true), lit("#814630"), 2.2);
    paint("M 36 102 C 48 91 73 86 98 86", null,
      `rgba(255,250,216,${0.78 * gloss})`, 2.2);

    const liquid = new Path2D();
    liquid.ellipse(107, surfaceY, 76, 22.4, 0, Math.PI, tau);
    liquid.lineTo(184, 146);
    liquid.lineTo(30, 146);
    liquid.closePath();

    clipped(cavity, () => {
      paint(liquid, linear(74, surfaceY - 24, 141, surfaceY + 16, [
        [0, "#532820"], [0.30, "#86482d"], [0.56, "#78412b"],
        [0.82, "#612f23"], [1, "#45221e"]
      ], true));
      clipped(liquid, () => {
        const sheen = c.createRadialGradient(82, surfaceY - 8, 1, 82, surfaceY - 8, 65);
        sheen.addColorStop(0, night ? "rgba(255,169,86,0.29)" : "rgba(255,185,113,0.31)");
        sheen.addColorStop(0.54, "rgba(226,136,80,0.12)");
        sheen.addColorStop(1, "rgba(226,136,80,0)");
        paint(cavity, sheen);

        const meniscus = new Path2D();
        meniscus.ellipse(107, surfaceY + 1, 73, 21, 0, 3.43, 5.95);
        paint(meniscus, null, "rgba(245,168,109,0.37)", 1.85);

        for (const marshmallow of marshmallows) {
          const x = marshmallow.x + 1.5;
          const y = Math.max(surfaceY - 11, marshmallow.y + 7);
          const shadow = c.createRadialGradient(x, y, 2, x, y, 24 * marshmallow.size);
          shadow.addColorStop(0, "rgba(53,22,19,0.66)");
          shadow.addColorStop(1, "rgba(53,22,19,0)");
          paint(oval(x, y, 27 * marshmallow.size, 6.6 * marshmallow.size), shadow);
        }

        const sheenX = 6 * Math.sin(drift);
        paint(`
          M ${48 + sheenX} ${surfaceY + 3}
          C ${56 + sheenX} ${surfaceY + 8} ${69 + sheenX} ${surfaceY + 10} ${81 + sheenX} ${surfaceY + 10}
        `, null, linear(45 + sheenX, surfaceY, 84 + sheenX, surfaceY + 10, [
          [0, "rgba(250,178,113,0)"], [0.48, "rgba(255,199,127,0.57)"],
          [1, "rgba(250,178,113,0)"]
        ]), 2);

        if (stir > 0.004) {
          for (let index = 0; index < 2; index++) {
            const progress = fraction((time % 2.4) / 1.2 + index * 0.5);
            const radius = 11 + 49 * progress;
            const ring = new Path2D();
            ring.ellipse(candyX + 6 * progress, candyY, radius, radius * 0.235,
              -0.025, 0.12 + index * 0.30, 2.76 + index * 0.30);
            const shine = stir * Math.sin(Math.PI * progress);
            paint(ring, null, linear(candyX - radius, candyY, candyX + radius, candyY + 5, [
              [0, "rgba(222,126,81,0)"], [0.31, `rgba(225,138,83,${0.32 * shine})`],
              [0.66, `rgba(255,203,137,${0.82 * shine})`], [1, "rgba(235,150,84,0)"]
            ]), 2.1 - 0.65 * progress);
          }
        }

        paint(oval(candyX, candyY + 1.4, 11.8, 3.5), "rgba(60,25,23,0.47)");
      });
    });

    const vapor = clamp(0.66 + 0.24 * cold + (snow ? 0.06 : rain ? 0.04 : 0) + 0.12 * stir - 0.065 * stage, 0, 1);
    const vaporHeight = 0.83 + 0.18 * cold + 0.035 * stir - 0.025 * stage;
    const quietSteam = new Path2D(`
      M 2 0 C -15 -11 -16 -25 -7 -36 C 1 -46 16 -50 16 -60
      C 16 -70 7 -78 1 -83 C 17 -79 26 -68 24 -58
      C 22 -46 10 -40 2 -31 C -8 -22 -10 -11 2 0 Z
    `);
    const curledSteam = new Path2D(`
      M 2 0 C -15 -11 -18 -25 -8 -37 C 1 -48 17 -48 20 -58
      C 23 -66 14 -72 8 -67 C 3 -63 5 -58 11 -58
      C 4 -53 -3 -59 1 -67 C 7 -79 27 -76 30 -63
      C 33 -49 17 -43 7 -35 C -5 -26 -10 -13 2 0 Z
    `);

    function steam(x, y, width, height, lean, amount, shape) {
      if (amount <= 0.003) return;
      c.save();
      c.translate(x, y);
      c.transform(1, 0, -lean, 1, 0, 0);
      c.scale(width, height);
      c.globalAlpha *= amount * vapor;
      paint(shape, linear(0, -83, 0, 0, [
        [0, "rgba(221,192,180,0)"], [0.22, "rgba(219,188,179,0.31)"],
        [0.49, "rgba(223,185,171,0.62)"], [0.72, "rgba(238,203,180,0.70)"],
        [1, "rgba(242,188,151,0)"]
      ]), linear(-10, -66, 16, -16, [
        [0, "rgba(255,245,231,0.06)"], [0.53, "rgba(255,239,217,0.59)"],
        [1, "rgba(255,226,191,0.04)"]
      ]), 1.45);
      c.restore();
    }

    const lean = wind * 0.33 + 0.075 * Math.sin(drift);
    const steamX = 117 + 3.5 * Math.sin(drift - 0.6) + stir * 3.6 * Math.sin(turn - 0.78);
    const steamY = surfaceY - 7;
    const breath = 0.032 * Math.sin(drift + 0.4);
    steam(145 + 3 * Math.sin(drift + 1.2), steamY + 1, 0.61, vaporHeight * 0.73,
      lean + 0.065, 0.62, quietSteam);
    steam(steamX, steamY, 0.84, vaporHeight + breath, lean, 1 - stir, quietSteam);
    steam(steamX, steamY, 0.89 + 0.055 * Math.sin(turn - 0.9), vaporHeight + breath,
      lean - 0.035 * Math.cos(turn), stir, curledSteam);

    const garnishClip = new Path2D();
    garnishClip.moveTo(8, 8);
    garnishClip.lineTo(248, 8);
    garnishClip.lineTo(248, 112);
    garnishClip.lineTo(181.5, 112);
    garnishClip.ellipse(107, 112, 74.5, 23.3, 0, 0, Math.PI);
    garnishClip.lineTo(8, 112);
    garnishClip.closePath();

    const leaf = new Path2D(`
      M 0 0 C 4 -6 8 -8 12 -9 Q 12 -13 17 -16
      Q 19 -13 24 -13 Q 28 -17 33 -16 Q 34 -12 39 -11
      Q 43 -9 45 -5 Q 40 -2 38 2 Q 33 1 30 5
      Q 26 3 21 7 Q 18 4 13 6 C 7 6 3 3 0 0 Z
    `);

    function mintLeaf(x, y, angle, size) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(size, size);
      paint(leaf, linear(17, -16, 23, 8, [
        [0, "#a1c963"], [0.42, "#609a4d"], [0.68, "#3b7944"], [1, "#2d5f3b"]
      ], true), lit("#2a4b34"), 2.9);
      paint("M 2 0 C 16 -4 30 -7 42 -6 C 32 -3 20 3 11 3 Q 6 3 2 0 Z",
        "rgba(24,65,36,0.23)");
      paint("M 5 -1 Q 21 -6 38 -6", null, "rgba(208,229,146,0.65)", 1.65);
      c.restore();
    }

    const candy = new Path2D(`
      M -8.1 0 C -10.2 -17.2 -13 -38.1 -15.1 -52.7
      C -16.3 -60.5 -20.7 -64.8 -26.3 -62.5 C -31.6 -60.8 -34 -55.4 -32 -50.8
      C -30.2 -46.6 -32.8 -42.1 -37 -41.3 C -41.4 -40.4 -45.4 -42.9 -46.5 -47.3
      C -51 -60 -43 -72.6 -31.6 -76.2 C -17.8 -80.6 -4.5 -72.1 -1.4 -56.4
      C 1.4 -41.9 5 -19.2 7.9 -2.1 C 9.3 3.7 5.8 7.8 1.2 8.4
      C -3.4 9 -7.4 5.7 -8.1 0 Z
    `);

    function candyCane() {
      c.save();
      c.beginPath();
      c.rect(8, 8, 240, candyY - 6.9);
      c.clip();
      c.translate(candyX, candyY);
      c.rotate(candyTilt);
      paint(candy, linear(-23, -70, 10, -14, [
        [0, "#fffaf1"], [0.49, "#fff0dc"], [0.81, "#e4bbaf"], [1, "#ce9d98"]
      ], true));
      clipped(candy, () => {
        const peppermint = linear(-48, -70, 8, -38, [
          [0, "#ed746e"], [0.31, "#e34a54"], [0.60, "#c73449"], [1, "#962d46"]
        ], true);
        paint(`
          M -13 -10 Q -3 -13 8 -22 L 12 -12 Q 3 -3 -12 0 Z
          M -17 -27 Q -7 -31 4 -39 L 8 -30 Q -4 -21 -16 -18 Z
          M -21 -44 Q -10 -48 1 -58 L 6 -49 Q -6 -40 -19 -35 Z
          M -32 -61 Q -26 -69 -25 -82 L -14 -80 Q -15 -68 -23 -58 Z
          M -50 -68 Q -40 -64 -33 -69 L -29 -59 Q -37 -54 -49 -58 Z
          M -49 -47 Q -41 -47 -32 -52 L -28 -44 Q -38 -39 -48 -39 Z
        `, peppermint);
        paint("M 3 -6 C 1 -21 -1 -41 -5 -56 C -7 -65 -13 -72 -23 -73", null,
          `rgba(255,251,228,${0.72 * gloss})`, 2.25);
        paint("M -43 -49 C -44 -54 -42 -59 -40 -61", null,
          "rgba(255,249,227,0.59)", 1.9);
        paint(candy, linear(0, -11, 0, 2, [
          [0, "rgba(102,47,32,0)"], [1, "rgba(112,49,33,0.47)"]
        ]));
      });
      paint(candy, null, lit("#763246"), 3.25);
      c.restore();

      const dip = new Path2D();
      dip.ellipse(candyX, candyY + 0.4, 10.7, 2.7, 0, 0.14, Math.PI - 0.18);
      paint(dip, null, "rgba(225,146,89,0.68)", 1.65);
    }

    const pillow = new Path2D(`
      M -21 -7 C -21 -16 -11 -20 0 -20 C 11 -20 21 -15 22 -7
      C 24 0 21 9 14 13 C 7 17 -8 16 -15 13 C -21 10 -23 2 -21 -7 Z
    `);

    function marshmallow(piece) {
      c.save();
      c.translate(piece.x, piece.y);
      c.rotate(piece.tilt);
      c.scale(piece.size / Math.sqrt(piece.squash), piece.size * piece.squash);
      paint(pillow, linear(-15, -12, 10, 16, [
        [0, "#fff9eb"], [0.49, "#f3dfd7"], [0.83, "#ddb9b5"], [1, "#c08e87"]
      ], true));
      paint(`
        M -21 -7 C -21 -16 -11 -20 0 -20 C 11 -20 21 -15 22 -7
        C 21 0 10 4 0 4 C -10 4 -20 1 -21 -7 Z
      `, linear(-10, -19, 10, 5, [
        [0, "#fffdf4"], [0.60, "#fff3e4"], [1, "#eed6d0"]
      ], true));
      paint("M -16 -10 C -13 -14 -7 -16 -1 -16", null,
        `rgba(255,255,247,${0.78 * gloss})`, 2.2);
      paint("M 4 12 C 10 12 15 10 17 7", null, "rgba(255,229,211,0.64)", 1.65);
      paint(pillow, null, lit("#916058"), 2.4);
      c.restore();
    }

    clipped(garnishClip, () => {
      const mintX = 148 + stir * Math.sin(turn - 1.25);
      const mintY = 104.5 + 0.52 * (surfaceY - 116.5);
      const flutter = (0.024 + 0.095 * wind) * Math.sin(drift + 0.4);
      mintLeaf(mintX, mintY, -1.76 + flutter + 0.075 * stir * Math.sin(turn - 1.1), 0.84);
      mintLeaf(mintX + 2, mintY + 1, -0.54 + 0.7 * flutter + 0.065 * stir * Math.sin(turn - 1.65), 0.96);
      candyCane();
      for (const piece of marshmallows) marshmallow(piece);
    });

    const frontLip = new Path2D();
    frontLip.ellipse(107, 112, 82, 29, 0, 0, Math.PI);
    frontLip.lineTo(32.5, 112);
    frontLip.ellipse(107, 112, 74.5, 23.3, 0, Math.PI, 0, true);
    frontLip.closePath();
    paint(frontLip, gold);

    const innerLip = new Path2D();
    innerLip.ellipse(107, 112, 74.5, 23.3, 0, 0.05, Math.PI - 0.05);
    paint(innerLip, null, lit("#9e603e"), 2);

    const lipGlint = new Path2D();
    lipGlint.ellipse(107, 112, 79.2, 26.7, 0, 0.39, 2.77);
    paint(lipGlint, null, linear(37, 126, 180, 132, [
      [0, `rgba(255,234,184,${0.67 * gloss})`], [0.36, "rgba(255,232,177,0.84)"],
      [0.69, "rgba(255,214,146,0.77)"], [1, night ? "rgba(255,172,99,0.65)" : "rgba(248,184,114,0.35)"]
    ]), 2.3);

    const outerLip = new Path2D();
    outerLip.ellipse(107, 112, 82, 29, 0, 0.035, Math.PI - 0.035);
    paint(outerLip, null, lit("#74333a"), 2.7);

    c.restore();
  }
});