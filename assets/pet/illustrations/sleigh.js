Kaka.define({
  type: "object",
  name: "送礼雪橇",
  use: "harvest",
  draw(c, env, r, a) {
    const clamp = value => Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
    const fraction = value => value - Math.floor(value);
    const bump = angle => Math.max(0, Math.cos(angle)) ** 3;
    const t = Number.isFinite(r.time) ? (r.time % 40 + 40) % 40 : 0;
    const beat = t * Math.PI;
    const snow = env.snow || env.sky === "snow";
    const rain = !snow && (env.rain || env.sky === "rain");
    const night = !!env.night;
    const sun = !snow && !rain && (env.sun || env.sky === "sun");
    const wind = clamp(env.wind);
    const stage = r.stage === "worn" ? 2 : r.stage === "used" ? 1 : 0;
    const wear = [0, 0.27, 0.68][stage] + clamp(r.wear) * (stage ? 0.25 : 0.08);

    let ride = r.action === "use" ? 1 : 0;
    const state = a && a.state;
    if (state) {
      const dt = a.dt;
      if (state.sledStage === stage && Number.isFinite(state.sledRide) && dt > 0 && dt < 0.16) {
        ride = state.sledRide + (ride - state.sledRide) * (1 - Math.exp(-12 * dt));
      }
      state.sledStage = stage;
      state.sledRide = ride;
    }

    const roughness = snow ? 1.13 : rain ? 0.83 : 1;
    const rearBump = bump(3 * beat - 0.30);
    const frontBump = bump(3 * beat - 1.66);
    const glide = ride * 3.1 * Math.sin(beat);
    const nearLift = -ride * (1.7 * rearBump + 0.8 * frontBump);
    const farLift = -ride * (0.8 * rearBump + 1.8 * frontBump);
    const tubX = -ride * 1.55 * Math.cos(beat - 0.24);
    const tubY = stage * 0.56 + (snow ? 0.9 : 0)
      + (1 - ride) * (night ? 0.16 : 0.34) * Math.sin(beat)
      + ride * (roughness * (3.8 * rearBump + 3.8 * frontBump - 2.4) - 0.95);
    const pitch = ride * (roughness * 0.044 * (frontBump - rearBump) + 0.009 * Math.sin(2 * beat));
    const pivotX = 126;
    const pivotY = 173;

    function ink(hex) {
      const value = parseInt(hex.slice(1), 16);
      const red = value >> 16;
      const green = (value >> 8) & 255;
      const blue = value & 255;
      if (night) {
        return `rgb(${Math.round(red * 0.74 + 10)},${Math.round(green * 0.74 + 8)},${Math.round(blue * 0.77 + 15)})`;
      }
      if (sun) return hex;
      return `rgb(${Math.round(red * 0.93 + 12)},${Math.round(green * 0.93 + 9)},${Math.round(blue * 0.94 + 9)})`;
    }

    function ramp(x0, y0, x1, y1, ...colors) {
      const gradient = c.createLinearGradient(x0, y0, x1, y1);
      colors.forEach((color, index) => gradient.addColorStop(index / (colors.length - 1), ink(color)));
      return gradient;
    }

    function paint(shape, fill, stroke, width = 1) {
      const path = typeof shape === "string" ? new Path2D(shape) : shape;
      if (fill) {
        c.fillStyle = fill;
        c.fill(path);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(path);
      }
    }

    function oval(x, y, rx, ry, fill, stroke, width = 1, angle = 0) {
      const path = new Path2D();
      path.ellipse(x, y, rx, ry, angle, 0, 2 * Math.PI);
      paint(path, fill, stroke, width);
    }

    function polygon(points, radius = 0) {
      const path = new Path2D();
      points.forEach(([x, y], index) => {
        if (!radius) {
          if (index === 0) path.moveTo(x, y);
          else path.lineTo(x, y);
          return;
        }
        const previous = points[(index + points.length - 1) % points.length];
        const next = points[(index + 1) % points.length];
        const incoming = Math.min(0.4, radius / Math.hypot(previous[0] - x, previous[1] - y));
        const outgoing = Math.min(0.4, radius / Math.hypot(next[0] - x, next[1] - y));
        const entryX = x + (previous[0] - x) * incoming;
        const entryY = y + (previous[1] - y) * incoming;
        if (index === 0) path.moveTo(entryX, entryY);
        else path.lineTo(entryX, entryY);
        path.quadraticCurveTo(x, y, x + (next[0] - x) * outgoing, y + (next[1] - y) * outgoing);
      });
      path.closePath();
      return path;
    }

    function tubPoint(x, y) {
      const dx = x - pivotX;
      const dy = y - pivotY;
      const cos = Math.cos(pitch);
      const sin = Math.sin(pitch);
      return [pivotX + tubX + dx * cos - dy * sin, pivotY + tubY + dx * sin + dy * cos];
    }

    function suspension(x, y, anchorX, anchorY, far) {
      const [topX, topY] = tubPoint(anchorX, anchorY);
      const length = Math.hypot(topX - x, topY - y);
      c.save();
      c.translate(x, y);
      c.rotate(Math.atan2(topX - x, y - topY));
      paint(`M -4 -11 L -5 ${-length} Q 0 ${-length - 5} 5 ${-length} L 4 -11 Z`,
        far ? ramp(-5, 0, 5, 0, "#c1975e", "#775039")
          : ramp(-5, 0, 5, 0, "#ffe4a3", "#d9a967", "#9d6543"),
        ink("#67432e"), 2.5);
      paint(`M -7 -16 Q -7 -20 -3 -21 H 3 Q 7 -20 7 -16
        L 8 -4 Q 8 1 3 1 H -4 Q -8 0 -8 -4 Z`,
        far ? ramp(-7, -20, 8, -3, "#c58e54", "#865937", "#674331")
          : ramp(-7, -20, 8, -3, "#eabe7d", "#b37c4d", "#815234"),
        ink("#65412d"), 2.7);
      if (!far) {
        paint("M -4.6 -16.5 Q 0 -18.8 4.5 -16.3", null, ink("#f0cc91"), 1.5);
        oval(0, -7, 2.7, 2.7, ink("#f5c980"), ink("#785036"), 1.3);
      }
      c.restore();
    }

    const ski = new Path2D(`
      M 32 202
      C 39 207 50 209 65 209.5
      C 96 211 136 211 162 209.2
      C 188 207.2 205 201 217 187.2
      C 223 180.3 228 172.8 228 165.4
      C 228 161.6 225.6 159.2 222 161.3
      C 217.2 164.2 213.4 162 214.2 157.5
      C 215.4 151.4 224.2 149.7 230.5 152.4
      C 238 155.5 240 164 237 174
      C 230.9 193.7 214.4 209.1 191 215.9
      C 174 220.8 154 222 129 222
      L 64 222
      C 46 222 33 218.6 25.3 212.1
      C 21.7 209.1 21.3 205 24 202.5
      C 26.4 200.2 29.2 200.3 32 202 Z
    `);

    function runner(far) {
      c.save();
      c.translate(far ? 19 : 0, far ? -22 + farLift : nearLift);
      if (far) c.scale(0.925, 1);
      paint(ski, far
        ? ramp(88, 153, 105, 219, "#e5b968", "#ba8548", "#90603a")
        : ramp(105, 153, 119, 228, "#fff0b3", "#e5a94c", "#ffe09a", "#bd7d39", "#97613b"),
      ink(far ? "#65442f" : "#613d28"), far ? 3.6 : 4.15);

      const bevel = ramp(37, 218, 232, 160, "#bd8954", "#ffeab4", far ? "#e0ae72" : "#fff2c3");
      paint(`M 28 204.7 C 37 212 55 213 72 213.4
        C 110 214.5 141 214.4 164 212.8
        C 191 210.3 209 203.6 221 189
        C 228 180.8 233.4 170.4 231.7 163.4
        C 230.5 158 226.4 155.5 222 157.1`, null, bevel, far ? 1.8 : 2.45);

      if (!far) {
        paint(`M 43 216.6 Q 51 218.7 70 219 H 132
          C 163 219 184 216.6 199.5 210.2`, null, ink("#e1ab68"), 1.4);
        if (stage) {
          c.save();
          c.clip(ski);
          c.globalAlpha *= wear * 0.82;
          paint("M 43 211.8 Q 51 214.7 62 214.6 M 149 218.2 L 158 217.8",
            null, ink("#fff0c5"), 1.35);
          if (stage === 2) {
            paint("M 34 210 L 37.2 212.1 M 204 203.4 L 208 201.1",
              null, ink("#8a5233"), 1.2);
          }
          c.restore();
        }
      }

      if (snow) {
        paint(`M 32 204.5 Q 35 204.1 39 206
          Q 43 205.4 48 208.1 Q 52 207.4 57 209.3
          Q 65 208.3 71 210.6 C 61 213.1 43 211.5 33 208.2
          Q 30 207 32 204.5 Z`,
        ramp(45, 204, 45, 213, "#fffdfa", "#e2e9e8", "#aebec0"),
        ink("#908e86"), 1.1);
      }
      c.restore();
    }

    function snowChips() {
      const chips = [
        [0.08, 19, 18, 2.9],
        [0.39, 13, 23, 2.2],
        [0.63, 17, 11, 1.8],
        [0.87, 9, 16, 1.5]
      ];
      for (const [offset, distance, height, size] of chips) {
        const p = fraction(t * (snow ? 2 : 1.5) + offset) / 0.76;
        if (p >= 1) continue;
        const arc = 4 * p * (1 - p);
        const x = 35 - distance * p;
        const y = 210 + nearLift - height * arc + 3 * p;
        c.save();
        c.translate(x, y);
        c.rotate(-0.45 + 1.7 * p + offset);
        c.scale(size, size);
        c.globalAlpha *= ride * (snow ? 1 : rain ? 0.64 : 0.86) * Math.min(1, p * 8) * (1 - p);
        paint("M -1 0 Q -0.8 -0.9 0.3 -0.8 Q 1.2 -0.5 0.8 0.5 Q 0.2 1.1 -0.7 0.7 Z",
          ink("#fbfcf2"), ink("#a4b1b3"), 0.31);
        c.restore();
      }
    }

    function gift(x, y, w, h, depth, lift, bowSize, delay, paper, ribbon) {
      const rise = w * 0.105;
      const lid = (u, v) => [u + v * depth, u * 0.105 - v * lift];
      const lower = ([px, py]) => [px, py + h];
      const frontLeft = lid(0, 0);
      const frontRight = lid(w, 0);
      const backLeft = lid(0, 1);
      const backRight = lid(w, 1);
      const silhouette = polygon([
        frontLeft, backLeft, backRight, lower(backRight), lower(frontRight), lower(frontLeft)
      ], 4.7);
      const top = polygon([frontLeft, backLeft, backRight, frontRight]);
      const wave = 3 * beat - delay;
      const shift = ride * (2.8 * Math.cos(beat - delay * 0.22) + 1.55 * Math.sin(wave - 0.65));
      const bounce = ride * (-4.35 * bump(wave - 1.35) + 0.75 * Math.sin(wave - 0.38));
      const lean = ride * (0.072 * Math.sin(2 * beat - delay) + 0.03 * Math.cos(wave - 0.5));
      c.save();
      c.translate(x + w * 0.5 + shift, y + h + bounce);
      c.rotate(lean);
      c.translate(-w * 0.5, -h);
      c.save();
      c.clip(silhouette);

      paint(polygon([frontLeft, frontRight, lower(frontRight), lower(frontLeft)]),
        ramp(0, 0, w * 0.78, h, paper[1], paper[2], paper[3]));
      paint(polygon([frontRight, backRight, lower(backRight), lower(frontRight)]),
        ramp(w, 0, w + depth, h, paper[2], paper[3], paper[4]));
      paint(top, ramp(depth * 0.4, -lift, w * 0.8, rise + 1, paper[0], paper[1]));
      paint(`M 0 0 L ${w} ${rise} L ${w + depth} ${rise - lift}
        M ${w} ${rise} L ${w} ${rise + h}`, null, ink(paper[4]), 1.75);
      paint(`M 3 3.5 L ${w - 4} ${rise + 3.15}`, null,
        ramp(0, 0, w, rise, paper[0], paper[1]), 1.8);

      const bandLeft = w * 0.392;
      const bandRight = w * 0.598;
      const frontBand = [lid(bandLeft, 0), lid(bandRight, 0)];
      const sideBand = [lid(w, 0.36), lid(w, 0.62)];
      paint(polygon([...frontBand, lower(frontBand[1]), lower(frontBand[0])]),
        ramp(bandLeft, 1, bandRight + 6, h, ribbon[0], ribbon[1], ribbon[2]));
      paint(polygon([...sideBand, lower(sideBand[1]), lower(sideBand[0])]),
        ramp(w, 0, w + depth, h, ribbon[1], ribbon[2], ribbon[3]));
      paint(polygon([lid(0, 0.36), ...sideBand, lid(0, 0.62)]),
        ramp(depth, -lift, w + depth, rise, ribbon[0], ribbon[1]));
      paint(polygon([...frontBand, lid(bandRight, 1), lid(bandLeft, 1)]),
        ramp(bandLeft + depth, -lift, bandRight, rise, ribbon[0], ribbon[1], ribbon[0]));
      paint(`M ${bandLeft + 1.8} ${bandLeft * 0.105 + 2} v ${h - 5}`,
        null, ramp(0, 4, 0, h, ribbon[0], ribbon[1], ribbon[2]), 1.4);

      if (snow && w > 44) {
        c.save();
        c.clip(top);
        paint(`M ${depth - 9} ${-lift + 5}
          Q ${depth - 5} ${-lift - 4} ${depth + 3} ${-lift - 2}
          Q ${depth + 10} ${-lift - 4} ${depth + 13} ${-lift + 2}
          Q ${depth + 19} ${-lift + 6} ${depth + 10} ${-lift + 8}
          Q ${depth + 3} ${-lift + 11} ${depth - 9} ${-lift + 5} Z`,
        ramp(0, -lift - 2, 0, -lift + 11, "#fffdf6", "#e2e9e6", "#b3c4bf"));
        c.restore();
      }
      c.restore();
      paint(silhouette, null, ink(paper[4]), 3.15);

      const knot = lid(w * 0.495, 0.49);
      const flutter = wind * Math.sin(2 * beat + delay)
        + ride * 0.65 * Math.sin(wave - 1.32);
      c.translate(knot[0], knot[1]);
      c.rotate(0.064 * flutter + (night ? 0.006 : 0.015) * Math.sin(beat + delay));
      c.scale(bowSize * (1 + 0.021 * flutter), bowSize * (1 - 0.043 * flutter));
      paint(`M -2 0 C -5.8 2 -10 4 -16 ${6 + flutter * 2}
        L -12 ${7 + flutter * 2} L -11 ${11 + flutter * 2}
        Q -4 8 1 3 Q 6 7 13 ${9 - flutter}
        L 12 ${5 - flutter} L 16 ${3 - flutter}
        Q 7 3 3 -1 Z`,
      ramp(0, -1, 1, 11, ribbon[1], ribbon[0], ribbon[2]), ink(ribbon[3]), 1.35);

      paint(`M -0.5 0 C -7 1.3 -22 -1 -24 -10.5 C -25.2 -16.7 -20 -20.6 -14 -18
        C -7.8 -15.8 -3.8 -7.7 -0.5 0 Z
        M 1.2 0 C 6 -7.8 11.3 -17.6 18.7 -17.8 C 25.9 -17.7 27.5 -11.1 23.5 -6.3
        C 18.9 -0.8 8.7 1.9 1.2 0 Z`,
      ramp(-17, -18, 12, 4, ribbon[0], ribbon[1], ribbon[2]), ink(ribbon[3]), 2.25);
      paint(`M -4 -2.4 C -12 -3.6 -20.5 -7.8 -19.6 -12.4
        C -18.2 -16.4 -11.8 -12.1 -4 -2.4 Z
        M 5.9 -2.5 C 10.3 -8.5 17.9 -15.3 21.2 -12.5
        C 23.9 -9.4 14.5 -3 5.9 -2.5 Z`,
      ramp(0, -14, 0, -1, ribbon[2], ribbon[3]));
      paint("M -21.5 -11.4 Q -21.4 -16.2 -17 -16.2 M 16.3 -15.3 Q 20.2 -16.6 22.3 -14.1",
        null, ink(ribbon[0]), 1.5);
      paint(`M -4.3 -5.2 Q 0 -7.3 4.4 -4.7 Q 6.5 -1.8 4.4 2.7
        Q 0.2 5.4 -4.4 2.6 Q -6.3 -1.2 -4.3 -5.2 Z`,
      ramp(-4, -5, 4, 4, ribbon[0], ribbon[1], ribbon[2]), ink(ribbon[3]), 1.8);
      c.restore();
    }

    function towEye() {
      c.save();
      c.translate(204, 140);
      paint(`M -9 -3 Q -9 -7 -4 -8 L 2 -8 Q 7 -8 8 -4
        L 7 3 Q 6 7 1 8 L -5 8 Q -10 6 -10 2 Z`,
      ramp(-7, -7, 7, 7, "#efc588", "#bc8151", "#835035"), ink("#703e2c"), 2.2);
      c.rotate(-0.2 - ride * (1.09 + 0.13 * Math.cos(beat - 0.58))
        + (1 - ride) * wind * 0.07 * Math.sin(2 * beat));

      const eye = new Path2D(`
        M -4.8 1.8 C -6.8 5.4 -10 13 -7.7 17.5 C -4.9 23.5 4.9 23.5 7.7 17.5
        C 10 13 6.8 5.4 4.8 1.8 Q 0 -1.2 -4.8 1.8 Z
        M -1.7 6.6 C -2.7 9.3 -5.4 13.6 -3.5 16
        C -2.1 18.1 2.1 18.1 3.5 16 C 5.4 13.6 2.7 9.3 1.7 6.6
        Q 0 4.8 -1.7 6.6 Z
      `);
      c.fillStyle = ramp(-7, 3, 7, 20, "#ffe7a1", "#e8b45d", "#b37940");
      c.fill(eye, "evenodd");
      paint(eye, null, ink("#70482c"), 1.95);
      paint("M -5.6 7.6 Q -8.2 14.1 -5.5 17.5", null, ink("#fff0bf"), 1.55);
      oval(0, 0, 4.5, 4.25, ramp(-2, -4, 3, 4, "#ffe4a2", "#ecaa56", "#b66a3f"),
        ink("#885235"), 1.5);
      if (night) {
        const lamp = c.createRadialGradient(-0.8, -0.9, 0.3, -0.8, -0.9, 4.2);
        lamp.addColorStop(0, "rgba(255,223,146,0.88)");
        lamp.addColorStop(1, "rgba(250,158,80,0)");
        oval(0, 0, 3.8, 3.7, lamp);
      } else {
        oval(-1, -1.35, 1.65, 0.85, "rgba(255,248,213,0.77)", null, 1, -0.4);
      }
      c.restore();
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";
    c.translate(glide, 0);

    if (ride > 0.025) snowChips();
    suspension(76, 188 + farLift, 77, 154, true);
    suspension(168, 187 + farLift, 159, 152, true);
    runner(true);
    suspension(66, 211 + nearLift, 74, 175, false);
    suspension(163, 210 + nearLift, 153, 177, false);
    runner(false);

    c.save();
    c.translate(pivotX + tubX, pivotY + tubY);
    c.rotate(pitch);
    c.translate(-pivotX, -pivotY);

    const back = `M 35 119 C 30 108 33 100 44 95 L 59 88
      C 68 84 75 88 81 98 C 99 121 133 131 165 127
      C 184 125 198 117 207 107 C 213 99 221 102 222 111
      C 224 126 210 155 191 172 C 172 187 140 190 113 187
      C 80 183 51 164 40 142 Q 35 132 35 119 Z`;
    paint(back, ramp(46, 86, 136, 177, "#fb957c", "#d04a43", "#963040", "#65263a"),
      ink("#652937"), 4.25);
    paint(`M 40 113 C 39 107 45 104 53 100 L 62 95
      C 68 92 73 97 77 103 C 97 127 132 138 166 134
      C 190 131 206 120 216 110
      C 214 127 195 148 167 157 C 132 167 81 160 54 139
      C 45 132 42 122 40 113 Z`,
    ramp(88, 97, 108, 156, "#ad3e41", "#752934", "#502533", "#794239"),
    ink("#94363b"), 1.9);
    paint(`M 39 106 Q 43 99 61 91 Q 69 88 74 94
      C 91 119 117 129 145 131`,
    null, ramp(42, 93, 145, 131, "#ffb595", "#f67b68", "#b94243"), 2.5);

    if (snow) {
      paint(`M 43 97 Q 45 93 51 93 Q 53 89 59 90
        Q 64 85 69 88 Q 73 86 77 91 L 79 96
        Q 72 95 69 92 Q 64 91 59 94 L 46 100 Q 42 101 43 97 Z`,
      ramp(55, 86, 58, 102, "#fffdf5", "#e7ece7", "#b3c2c0"), ink("#a88f87"), 1.2);
    }

    gift(47, 111, 41, 47, 17, 12, 0.59, 0.63,
      ["#ead1dc", "#c69bab", "#a46c8b", "#885570", "#5f3a51"],
      ["#ffe1c1", "#efb18e", "#bf7d70", "#8c5150"]);
    gift(75, 87, 62, 74, 23, 16, 0.99, 1.44,
      ["#c0ddb0", "#83bb91", "#499775", "#2d725d", "#245041"],
      ["#fff1c3", "#f3d491", "#c79151", "#8d603d"]);
    gift(132, 115, 49, 49, 17, 13, 0.73, 2.40,
      ["#fff4d8", "#f6dcb1", "#e3bc89", "#bb8b66", "#885b48"],
      ["#ffbb9a", "#e87964", "#bd504a", "#8a3940"]);

    const face = new Path2D(`
      M 34 111 C 35 102 44 101 48 109
      C 63 134 89 149 121 151.5
      C 154 154 185 146 203 130
      C 213 121 217 114 218 109
      C 221 105 224 107 225 112
      C 228 129 213 155 196 173
      C 179 190 157 194 125 194
      C 94 194 67 188 52 174
      C 38 160 33 131 34 111 Z
    `);
    paint(face, ramp(53, 114, 158, 200, "#ff886f", "#ed5648", "#c3353a", "#8d2c40", "#76293b"));
    c.save();
    c.clip(face);

    const sheen = c.createRadialGradient(79, 134, 2, 79, 134, 73);
    sheen.addColorStop(0, night ? "rgba(254,170,140,0.15)"
      : rain ? "rgba(255,212,189,0.29)" : "rgba(255,204,172,0.25)");
    sheen.addColorStop(1, "rgba(255,156,126,0)");
    paint(face, sheen);

    paint(`M 36 142 C 52 171 85 183 128 185
      C 172 187 201 164 225 124 L 234 203 H 29 Z`,
    ramp(105, 164, 105, 199, "#b7323d", "#a22d3c", "#77283a"));

    paint(`M 35 109 Q 41 99 48 109
      C 63 134 89 149 121 151.5 C 154 154 185 146 203 130
      C 213 121 217 114 218 109 Q 224 101 225 111
      C 223 123 215 133 205 140
      C 184 156 154 163 121 160
      C 87 157 59 143 43 118 Q 39 111 35 115 Z`,
    ramp(63, 110, 138, 165, "#ffb396", "#f5856d", "#e96054", "#b93b41"));
    paint(`M 39 109 Q 42 105 46 111 C 63 138 91 152 122 155
      C 155 158 186 149 205 133 Q 218 122 221 112`,
    null, ramp(45, 108, 200, 148, "#ffe0bd", "#ffac8e", "#ed7668", "#fcac8d"),
    rain ? 2.7 : 2.25);
    paint(`M 52 170 C 68 185 96 190 125 190
      C 154 190.5 175 186 189 175.9`,
    null, ramp(52, 175, 187, 184, "#d16a67", "#d46b65", "#a54e55"), 1.65);
    paint("M 37.5 119 Q 38.2 141.5 47 156", null,
      ramp(36, 115, 48, 155, "#ffb59a", "#e87265"), 1.8);

    if (stage) {
      c.save();
      c.globalAlpha *= wear;
      paint("M 68 139 Q 71.5 142 75.4 143.5 M 156 184.6 Q 161 184.1 164 183",
        null, ink("#ffc599"), 1.55);
      if (stage === 2) {
        paint("M 45 121 Q 46 123.5 48 125 M 49 127 L 50.1 128.5 M 192 146 L 195.5 144",
          null, ink("#f7b885"), 1.6);
        paint("M 68 141.1 L 72 143.4", null, ink("#9d4b42"), 1);
      }
      c.restore();
    }

    if (rain) {
      const beads = [[58, 142, 0.08, 1.8], [101, 163, 0.42, 2.25], [173, 157, 0.72, 1.75]];
      for (const [x, y, offset, size] of beads) {
        const p = fraction(t * 0.5 + offset);
        const bx = x - p * 2.5;
        const by = y + 15 * p * p;
        c.save();
        c.globalAlpha *= Math.sin(Math.PI * p) * (night ? 0.68 : 0.9);
        const water = c.createLinearGradient(bx - size, by - size, bx + size, by + size);
        water.addColorStop(0, "rgba(105,44,58,0.55)");
        water.addColorStop(0.53, "rgba(255,192,180,0.09)");
        water.addColorStop(1, "rgba(255,223,204,0.72)");
        oval(bx, by, size * 0.81, size * (1.05 + p * 0.62), water, "rgba(113,41,52,0.36)", 0.85, 0.21);
        oval(bx - size * 0.25, by - size * 0.53, size * 0.34, size * 0.22, "rgba(255,242,217,0.87)");
        c.restore();
      }
    }

    c.restore();
    paint(face, null, ink("#682635"), 4.35);

    if (snow) {
      paint(`M 39.8 106.1 Q 43 103.5 46.2 108.1
        Q 50.6 110.1 53 116.2 Q 57.2 117.3 59.2 122.2
        Q 63.9 123.9 65.6 127.7 Q 70.2 128.6 72.2 133.3
        Q 65.1 132.6 59 127 Q 51 121.5 46 113.2
        Q 42.8 110.1 39.8 111.1 Q 37.8 108.8 39.8 106.1 Z`,
      ramp(40, 104, 66, 135, "#fffdf8", "#e7eae5", "#b9c7c2"), ink("#a67e79"), 1.45);
    }

    towEye();
    c.restore();
    c.restore();
  }
});