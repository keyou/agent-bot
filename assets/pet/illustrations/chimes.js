Kaka.define({
  type: "object",
  name: "平安夜铜铃",
  use: "harvest",
  draw: (() => {
    const paths = Object.fromEntries(Object.entries({
      pine: `M 4 2 C 17 -4 27 -11 43 -21 Q 49 -25 49 -20 L 42 -11
        C 54 -15 65 -23 75 -23 Q 79 -23 77 -19 L 68 -10
        C 78 -12 89 -17 96 -17 Q 100 -17 97 -13 L 89 -6
        C 96 -6 104 -6 109 -3 Q 113 -1 108 1 C 102 4 97 5 92 6
        L 98 11 Q 101 15 96 15 C 86 15 79 10 70 11 L 77 17
        Q 80 22 74 22 C 63 20 53 14 45 13 L 51 20 Q 54 25 48 24
        C 31 22 20 10 4 6 Q 0 5 4 2 Z`,
      pineFold: `M 14 4 C 43 4 62 -3 86 -4 Q 101 -5 109 -2
        C 99 1 94 4 86 6 C 65 3 40 13 19 8 Z`,
      pineEdge: `M 31 0 Q 47 -5 60 -8 M 72 -8 Q 83 -11 92 -13`,
      pineSnow: `M 38 -16 Q 44 -22 49 -21 Q 53 -19 49 -17
        Q 43 -13 39 -12 Q 34 -12 38 -16 Z
        M 63 -19 Q 72 -24 77 -23 Q 81 -22 77 -18
        Q 73 -15 67 -15 Q 60 -15 63 -19 Z`,
      leftTail: `M 125 64 C 111 66 94 84 77 95 C 67 102 55 106 44 105
        L 56 113 L 49 125 C 76 123 103 111 116 93 Q 129 80 134 72 Z`,
      rightTail: `M 122 66 C 142 68 153 87 172 93 C 185 97 196 97 208 93
        L 201 105 L 211 114 C 189 121 162 116 146 104 C 135 96 125 82 119 77 Z`,
      leftTailEdge: `M 54 121 C 77 115 94 103 105 92`,
      rightTailEdge: `M 150 93 C 168 106 186 109 199 107`,
      cordLeft: `M 121 73 C 121 80 116 85 116 95`,
      cordRight: `M 130 75 C 130 86 135 93 134 108`,
      eye: `M -11 6 C -11 -4 -7 -10 0 -10 C 7 -10 11 -4 11 6
        L 10 20 Q 0 25 -10 20 Z
        M -4 5 C -4 0 -2 -3 1 -3 C 4 -3 5 0 5 5 Q 5 11 0 12 Q -5 12 -4 5 Z`,
      shell: `M -51 89 C -51 84 -47 81 -42 77 C -35 71 -33 62 -30 49
        C -25 29 -13 16 0 16 C 15 16 25 30 30 49 C 33 62 35 71 42 77
        C 47 81 51 84 51 89 C 51 103 30 116 0 116 C -30 116 -51 103 -51 89 Z`,
      cheek: `M -45 81 C -34 68 -36 47 -22 30 C -17 24 -10 20 -5 21
        C -17 35 -17 51 -22 65 Q -29 76 -40 82 Z`,
      shoulderLight: `M -26 43 C -23 34 -16 25 -8 23 Q -4 21 1 22`,
      brassReflection: `M 24 41 C 30 54 29 67 38 77`,
      rim: `M -51 89 C -51 79 -28 72 0 72 C 28 72 51 79 51 89
        C 51 103 30 116 0 116 C -30 116 -51 103 -51 89 Z`,
      rimLight: `M -45 84 C -35 76 -14 73 5 74 Q 24 74 35 79`,
      mouth: `M -43 90 C -43 82 -24 77 0 77 C 24 77 43 82 43 90
        C 43 101 24 109 0 109 C -24 109 -43 101 -43 90 Z`,
      mouthShadow: `M -44 91 C -37 83 -17 82 1 82 C 21 82 37 85 44 92
        L 44 74 L -44 74 Z`,
      lipReflection: `M -36 102 C -21 113 12 116 35 104`,
      clapperRod: `M 0 0 L 0 59`,
      clapperRodLight: `M -1.4 31 L -1.4 54`,
      clapper: `M -10 58 C -9 51 -5 49 0 49 C 7 49 11 53 11 59
        C 11 65 7 69 1 70 C -6 70 -11 66 -10 58 Z`,
      clapperLight: `M -6 59 Q -6 54 -1 53`,
      abrasion: `M 23 59 Q 24 64 27 68 M 27 58 L 28 62`,
      bellSnow: `M -22 31 C -16 21 -7 15 1 16 Q 9 16 14 22
        C 10 26 5 22 1 24 Q -4 28 -9 26 Q -13 31 -22 31 Z`,
      leftBow: `M 129 59 C 112 51 100 36 78 31 C 66 28 56 31 52 42
        C 46 57 49 75 63 81 C 79 88 108 77 130 70 Z`,
      rightBow: `M 121 59 C 139 51 158 35 178 36 C 193 36 200 47 199 63
        C 198 77 190 84 174 84 C 153 85 136 77 121 72 Z`,
      leftBowFold: `M 123 64 C 108 57 84 56 60 60 C 68 66 80 65 94 67
        Q 110 68 122 73 Z`,
      rightBowFold: `M 129 66 C 146 59 169 55 188 59 C 180 66 166 66 154 69
        Q 141 73 129 74 Z`,
      leftBowLight: `M 54 48 C 58 36 67 33 77 35 C 93 38 103 48 117 56
        C 97 52 85 42 72 43 Q 61 43 54 48 Z`,
      rightBowLight: `M 137 54 C 153 42 166 38 177 39 Q 189 39 193 48
        C 175 42 163 47 147 54 Z`,
      leftBowEdge: `M 54 44 C 58 34 67 32 77 34`,
      rightBowEdge: `M 184 40 Q 195 43 196 55 M 177 81 Q 187 80 191 76`,
      bowSnow: `M 60 37 C 64 31 71 30 78 32 Q 84 33 85 37
        Q 85 40 80 39 Q 75 39 72 37 Q 69 40 65 38 Q 62 40 60 37 Z`,
      knot: `M 110 59 C 112 53 119 51 126 52 C 136 51 143 55 144 62
        L 143 72 C 142 79 136 83 129 82 L 117 80 C 110 79 107 74 109 67 Z`,
      knotFold: `M 114 58 Q 111 67 114 72 Q 118 77 130 77 Q 137 77 140 73`,
      drop: `M 0 -5 C 1.6 -3.5 3.4 -0.7 3.4 1.1 C 3.4 3 1.9 4.2 0 4.2
        C -1.9 4.2 -3.4 3 -3.4 1.1 C -3.4 -0.7 -1.6 -3.5 0 -5 Z`,
      dropLight: `M -1.4 -1 Q -2.4 0.6 -1.4 1.6`,
      spark: `M 0 -9 Q 1 -1.5 6.5 0 Q 1 1.5 0 9
        Q -1 1.5 -6.5 0 Q -1 -1.5 0 -9 Z`
    }).map(([name, data]) => [name, new Path2D(data)]));

    const clamp = value => Number.isFinite(value) ? Math.min(1, Math.max(0, value)) : 0;

    function smooth(lo, hi, value) {
      const u = clamp((value - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    }

    function mixHex(first, second, amount) {
      const from = parseInt(first.slice(1), 16);
      const to = parseInt(second.slice(1), 16);
      const channels = [16, 8, 0].map(shift => {
        const start = (from >> shift) & 255;
        const end = (to >> shift) & 255;
        return Math.round(start + (end - start) * amount);
      });
      return `rgb(${channels.join(",")})`;
    }

    return function draw(c, env = {}, r = {}, a) {
      const t = Number.isFinite(r.time) ? r.time : 0;
      const rain = Boolean(env.rain || env.sky === "rain");
      const snow = Boolean(env.snow || env.sky === "snow");
      const night = Boolean(env.night);
      const sun = !night && !rain && !snow && (env.sun || env.sky === "sun");
      const wind = clamp(env.wind);
      const wear = clamp(r.wear);
      const patina = r.stage === "worn" ? 0.73 + 0.27 * wear
        : r.stage === "used" ? 0.32 + 0.33 * wear : 0.16 * wear;
      const weatherTint = night ? 0.30 : rain ? 0.14 : snow ? 0.10 : sun ? 0 : 0.055;
      const ambient = night ? "#725571" : "#a58f85";
      const colors = Object.create(null);

      function tone(hex) {
        return colors[hex] || (colors[hex] = weatherTint ? mixHex(hex, ambient, weatherTint) : hex);
      }

      function ramp(x0, y0, x1, y1, stops, tint = true) {
        const gradient = c.createLinearGradient(x0, y0, x1, y1);
        for (const [position, color] of stops) {
          gradient.addColorStop(position, tint ? tone(color) : color);
        }
        return gradient;
      }

      function paint(path, fill, edge, width = 2.4) {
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

      function at(x, y, angle, sx, sy, drawPart) {
        c.save();
        c.translate(x, y);
        c.rotate(angle);
        c.scale(sx, sy);
        drawPart();
        c.restore();
      }

      function hinge(angle, drawPart) {
        at(125, 66, angle, 1, 1, () => {
          c.translate(-125, -66);
          drawPart();
        });
      }

      const period = 2.25;
      const using = r.action === "use";
      let u = using ? ((t % period) + period) % period : 0;

      if (a && a.state) {
        let clock = a.state.copperBellTiming;
        if (!clock || t < clock.last) {
          clock = { start: t, end: t, last: t, using: false };
          a.state.copperBellTiming = clock;
        }
        if (using && !clock.using && t >= clock.end) {
          clock.start = t;
        }
        if (!using && clock.using) {
          const lastCycle = Math.floor((clock.last - clock.start) / period);
          clock.end = clock.start + (lastCycle + 1) * period;
        }
        u = using || t < clock.end ? (t - clock.start) % period : 0;
        clock.using = using;
        clock.last = t;
      }

      const envelope = smooth(0, 0.16, u) * (1 - smooth(0.96, 1.93, u))
        * Math.exp(-0.82 * Math.max(0, u - 0.16));
      const beat = 11.8 * u - 0.72;
      const swing = Math.sin(beat) * envelope;
      const ribbonDrag = Math.sin(beat - 0.78) * envelope;
      const leftClapper = Math.sin(beat - 0.43);
      const rightClapper = Math.sin(beat - 0.60);
      const breeze = (0.009 + 0.024 * wind) * (snow ? 0.62 : rain ? 0.79 : 1)
        * (0.71 * Math.sin(t * 1.54) + 0.29 * Math.sin(t * 2.67 + 0.6));
      const hover = env.hover ? 0.009 * Math.sin(t * 3.2) : 0;

      function snowFinish(x, y, height) {
        return ramp(x, y, x + 2, y + height, [
          [0, "#fffbed"], [0.56, "#e7e8dc"], [1, "#aebeb5"]
        ]);
      }

      function drawDrop(x, y, size, alpha) {
        at(x, y, 0, size, size, () => {
          c.globalAlpha *= alpha;
          paint(paths.drop, ramp(-2, -4, 2, 4, [
            [0, "rgba(255,248,218,0.68)"], [0.48, "rgba(105,147,140,0.24)"],
            [1, "rgba(251,233,184,0.77)"]
          ], false), "rgba(99,64,51,0.38)", 0.95);
          paint(paths.dropLight, null, "rgba(255,253,229,0.83)", 0.95);
        });
      }

      function sprig(x, y, angle, sx, sy) {
        at(x, y, angle, sx, sy, () => {
          paint(paths.pine, ramp(48, -23, 65, 23, [
            [0, "#749454"], [0.41, "#527547"], [0.76, "#386047"], [1, "#345048"]
          ]), "#2c4939", 3.8);
          c.save();
          c.clip(paths.pine);
          paint(paths.pineFold, "rgba(33,66,48,0.40)");
          paint(paths.pineEdge, null, tone("#96ac6c"), 1.85);
          if (snow) paint(paths.pineSnow, snowFinish(60, -24, 14));
          if (rain) drawDrop(69, -8, 0.56, 0.7);
          c.restore();
        });
      }

      function drawBell(x, y, angle, scale, pendulum, flash, front) {
        at(x, y, angle, scale, scale, () => {
          c.fillStyle = ramp(-9, -7, 10, 19, [
            [0, "#fbe4a7"], [0.38, "#d7984f"], [1, "#9b5739"]
          ]);
          c.fill(paths.eye, "evenodd");
          paint(paths.eye, null, "#73422d", 2.65);

          paint(paths.shell, ramp(-40, 32, 48, 63, [
            [0, "#c28544"], [0.17, "#f6c579"], [0.36, "#ffdf9b"],
            [0.57, "#ecb464"], [0.79, "#c58142"], [1, "#955635"]
          ]));
          c.save();
          c.clip(paths.shell);
          paint(paths.shell, ramp(-6, 25, 13, 95, [
            [0, "rgba(255,240,203,0.12)"], [0.45, "rgba(255,220,164,0)"],
            [1, "rgba(115,53,48,0.37)"]
          ], false));

          const oxidation = c.createRadialGradient(25, 69, 2, 25, 69, 41);
          oxidation.addColorStop(0, `rgba(102,84,60,${patina * 0.39})`);
          oxidation.addColorStop(1, "rgba(102,84,60,0)");
          paint(paths.shell, oxidation);

          c.save();
          c.globalAlpha *= (sun ? 0.94 : rain ? 0.88 : 0.76) * (1 - 0.38 * patina);
          paint(paths.cheek, ramp(-24, 25, -11, 72, [
            [0, "rgba(255,247,214,0.76)"], [1, "rgba(255,234,168,0.05)"]
          ], false));
          paint(paths.shoulderLight, null, tone(night ? "#ffe1a0" : "#fff1bd"), 2.5);
          c.restore();
          paint(paths.brassReflection, null, "rgba(255,212,153,0.48)", 1.65);
          if (front && patina > 0.25) {
            paint(paths.abrasion, null, `rgba(255,223,162,${patina * 0.54})`, 1.4);
          }
          if (snow && front) paint(paths.bellSnow, snowFinish(0, 16, 15));
          if (rain) {
            const slide = ((t * 0.39 + (front ? 0.19 : 0.66)) % 1 + 1) % 1;
            drawDrop(-15, 39 + 18 * slide, 0.90,
              smooth(0, 0.12, slide) * (1 - smooth(0.71, 1, slide)));
            if (front) drawDrop(12, 52, 0.60, 0.74);
          }
          c.restore();

          paint(paths.rim, ramp(-25, 72, 19, 116, [
            [0, "#fbe1a0"], [0.22, "#e5a75e"], [0.57, "#c28448"],
            [0.85, "#e5a966"], [1, "#a5603b"]
          ]));
          paint(paths.rimLight, null, "rgba(255,238,184,0.75)", 2.45);
          paint(paths.mouth, ramp(-6, 77, 4, 110, [
            [0, "#492a2b"], [0.44, "#593031"], [1, "#986447"]
          ]), "#754431", 2.3);

          c.save();
          c.clip(paths.mouth);
          paint(paths.mouthShadow, "rgba(53,28,32,0.51)");
          at(0, 37, pendulum, 1, 1, () => {
            paint(paths.clapperRod, null, "#42292b", 5.7);
            paint(paths.clapperRodLight, null, "#a5724d", 1.5);
            paint(paths.clapper, ramp(-8, 50, 8, 69, [
              [0, "#a36e4c"], [0.36, "#80513e"], [0.72, "#553336"], [1, "#72453f"]
            ]), "#40292a", 2.6);
            paint(paths.clapperLight, null, "#d4a16b", 1.8);
          });
          c.restore();

          paint(paths.lipReflection, null, "rgba(255,215,156,0.63)", 1.8);
          paint(paths.shell, null, ramp(-44, 26, 45, 110, [
            [0, "#8b562b"], [0.55, "#79432d"], [1, "#673830"]
          ], false), 4.35);

          if (flash > 0.025) {
            const side = pendulum > 0 ? -1 : 1;
            const size = 0.43 + 0.55 * flash;
            at(side * 42, 91, -angle + side * 0.14, size, size, () => {
              c.globalAlpha *= Math.min(0.98, flash * (night ? 1.4 : 1.16));
              paint(paths.spark, "#fff0b3", "#df9c42", 1.15);
            });
          }
        });
      }

      c.save();
      c.lineJoin = "round";
      c.lineCap = "round";
      c.setLineDash([]);

      sprig(121, 63, 0.29 + breeze - 0.011 * ribbonDrag, -0.97, 0.96);
      sprig(128, 63, -0.30 + breeze - 0.012 * swing, 1, 1);

      hinge(0.055 * ribbonDrag + 0.64 * breeze, () => {
        paint(paths.leftTail, ramp(55, 100, 121, 74, [
          [0, "#b74f58"], [0.43, "#a53045"], [1, "#6c2c3b"]
        ]), "#692c38", 3.7);
        paint(paths.leftTailEdge, null, "rgba(247,130,125,0.51)", 1.8);
      });
      hinge(-0.053 * ribbonDrag + 0.8 * breeze + (snow ? 0.024 : 0), () => {
        paint(paths.rightTail, ramp(155, 83, 181, 114, [
          [0, "#863243"], [0.46, "#c34855"], [1, "#8b3345"]
        ]), "#632b3a", 3.7);
        paint(paths.rightTailEdge, null, "rgba(241,118,116,0.49)", 1.8);
      });

      for (const cord of [paths.cordLeft, paths.cordRight]) {
        paint(cord, null, "#602c36", 8);
        paint(cord, null, tone("#ad4c54"), 4.1);
      }

      const glint = 1 - smooth(0.71, 1.04, u);
      drawBell(116, 94, 0.43 + breeze + hover + 0.164 * swing, 0.93,
        -0.69 * envelope * leftClapper - 0.8 * breeze,
        envelope * glint * smooth(0.84, 0.998, Math.abs(leftClapper)), false);
      drawBell(134, 107, -0.40 + 0.82 * breeze - hover - 0.169 * swing, 1,
        0.71 * envelope * rightClapper - 0.9 * breeze,
        envelope * glint * smooth(0.84, 0.998, Math.abs(rightClapper)), true);

      hinge(0.028 * ribbonDrag + 0.42 * breeze, () => {
        paint(paths.leftBow, ramp(78, 31, 86, 81, [
          [0, "#e17b76"], [0.29, "#c64a56"], [0.65, "#9f3349"], [1, "#802d40"]
        ]), "#6d2c39", 4.25);
        paint(paths.leftBowFold, ramp(64, 62, 124, 69, [
          [0, "#ac3c4e"], [1, "#6f2839"]
        ]));
        paint(paths.leftBowLight, ramp(69, 34, 84, 55, [
          [0, "rgba(255,177,153,0.59)"], [1, "rgba(255,131,128,0.05)"]
        ], false));
        paint(paths.leftBowEdge, null, "rgba(255,166,148,0.62)", 1.9);
        if (snow) paint(paths.bowSnow, snowFinish(70, 30, 10));
        if (rain) drawDrop(69, 42, 0.69, 0.81);
      });

      hinge(-0.026 * ribbonDrag + 0.38 * breeze + (snow ? 0.014 : 0), () => {
        paint(paths.rightBow, ramp(151, 37, 181, 83, [
          [0, "#d96a68"], [0.36, "#c14a54"], [0.72, "#9e374e"], [1, "#7f3041"]
        ]), "#632c3c", 4.25);
        paint(paths.rightBowFold, ramp(137, 68, 186, 60, [
          [0, "#702c3b"], [1, "#ab3c4c"]
        ]));
        paint(paths.rightBowLight, ramp(171, 39, 161, 55, [
          [0, "rgba(255,164,145,0.54)"], [1, "rgba(255,139,132,0)"]
        ], false));
        paint(paths.rightBowEdge, null, "rgba(246,150,139,0.48)", 1.8);
      });

      hinge(-0.014 * swing, () => {
        paint(paths.knot, ramp(116, 53, 137, 81, [
          [0, "#ec8a7c"], [0.37, "#c34c59"], [0.76, "#9c3549"], [1, "#813343"]
        ]), "#6a2c3c", 3.6);
        paint(paths.knotFold, null, "rgba(255,154,143,0.43)", 1.8);
      });

      c.restore();
    };
  })()
});