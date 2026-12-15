Kaka.define({
  type: "object",
  name: "松枝扫帚",
  use: "harvest",

  draw(c, env = {}, r = {}) {
    const time = Number.isFinite(r.time) ? r.time : 0;
    const rain = env.rain || env.sky === "rain";
    const snow = env.snow || env.sky === "snow";
    const dim = env.night ? 0.78 : rain ? 0.30 : snow ? 0.16 : env.sky === "cloud" ? 0.19 : 0;
    const wind = unit(env.wind);
    const stageWear = r.stage === "worn" ? 0.70 : r.stage === "used" ? 0.27 : 0;
    const wear = unit(stageWear + 0.22 * unit(r.wear) + stageWear * 0.10 * unit(r.phase));
    const cycle = 1.82;
    const sweeping = r.action === "use";
    const phase = sweeping ? cyclePhase(cycle) : 0;

    function unit(value) {
      return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
    }

    function ease(start, end, value) {
      const t = unit((value - start) / (end - start));
      return t * t * (3 - 2 * t);
    }

    function cyclePhase(period) {
      return ((time % period + period) % period) / period;
    }

    function wave(seconds, period, offset = 0) {
      return Math.sin((seconds % period) / period * 2 * Math.PI + offset);
    }

    function tone(day, shade, amount = dim) {
      const from = parseInt(day.slice(1), 16);
      const to = parseInt(shade.slice(1), 16);
      const channel = shift => {
        const first = (from >> shift) & 255;
        const last = (to >> shift) & 255;
        return Math.round(first + (last - first) * amount);
      };
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    function linear(x1, y1, x2, y2, stops) {
      const gradient = c.createLinearGradient(x1, y1, x2, y2);
      for (const [position, color] of stops) gradient.addColorStop(position, color);
      return gradient;
    }

    function paint(path, fill, stroke, width = 2.4) {
      const shape = typeof path === "string" ? new Path2D(path) : path;
      if (fill) {
        c.fillStyle = fill;
        c.fill(shape);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(shape);
      }
    }

    function poseAt(u, seconds) {
      const breeze = wind * (0.72 * wave(seconds, 2.62) + 0.28 * wave(seconds, 1.17, 0.8));
      const prepare = ease(0, 0.17, u);
      const sweep = ease(0.17, 0.51, u);
      const recover = ease(0.56, 0.97, u);
      const press = ease(0.11, 0.25, u) * (1 - ease(0.43, 0.57, u));
      const recoil = ease(0.47, 0.63, u) * (1 - ease(0.63, 0.84, u));
      const lift = ease(0.51, 0.72, u) * (1 - ease(0.73, 0.97, u));
      return {
        x: 128 - 18 * prepare + 45 * sweep - 27 * recover + 0.8 * breeze,
        y: 138 + 6 * press + 2.6 * wear - 11 * lift,
        angle: 0.485 - 0.115 * prepare + 0.272 * sweep - 0.157 * recover
          + 0.011 * wave(seconds, 4.3) + 0.013 * breeze,
        bend: -17 * press + 9 * recoil + (rain ? 1 : 2.8) * breeze,
        press,
        recoil,
        lift,
        breeze
      };
    }

    const pose = poseAt(phase, time);

    function brushPoint(x, y, frame = pose) {
      const height = unit(y / 86);
      const tip = height * height;
      const neck = (1 - height) ** 3;
      const spread = 0.94 + 0.06 * height
        + tip * (0.055 * frame.press - 0.05 * frame.lift - (rain ? 0.045 : 0));
      return [
        frame.x + x * spread - (26 + 15 * (frame.angle - 0.485)) * height + frame.bend * tip,
        frame.y + y * (83.8 - 6 * frame.press - 2.6 * wear) / 86 + x * Math.sin(frame.angle) * neck
      ];
    }

    function tuft(x, y, curves, closed = true) {
      const path = new Path2D();
      path.moveTo(...brushPoint(x, y));
      for (const [ax, ay, bx, by, ex, ey] of curves) {
        path.bezierCurveTo(...brushPoint(ax, ay), ...brushPoint(bx, by), ...brushPoint(ex, ey));
      }
      if (closed) path.closePath();
      return path;
    }

    function drawBrush() {
      const { x, y } = pose;
      const trim = 2.2 * wear;
      const hull = tuft(-18, -7, [
        [-4, -12, 13, -9, 22, 3],
        [31, 15, 31, 31, 44, 47],
        [50, 56, 59, 66, 62, 73],
        [66, 80, 57, 84, 47, 83],
        [40, 87, 30, 87, 19, 85],
        [8, 88, -4, 88, -15, 86],
        [-24, 88, -39, 86, -44, 83 - trim],
        [-52, 85, -60, 81, -59, 75 - trim],
        [-59, 66, -48, 58, -41, 48],
        [-29, 32, -28, 17, -25, 8],
        [-23, 1, -22, -4, -18, -7]
      ]);
      const front = tuft(-21, -3, [
        [-8, -11, 10, -8, 19, 4],
        [25, 17, 25, 32, 34, 47],
        [40, 58, 44, 68, 43, 74],
        [41, 81, 33, 85, 24, 83],
        [21, 83, 19, 81, 17, 80],
        [12, 86, 0, 88, -11, 85],
        [-15, 84, -17, 83, -20, 82],
        [-27, 87, -39, 85, -45, 82 - trim],
        [-51, 83, -56, 81, -57, 77 - trim],
        [-58, 70, -49, 61, -43, 52],
        [-30, 34, -27, 10, -21, -3]
      ]);
      paint(hull, linear(x - 47, y + 18, x + 35, y + 68, [
        [0, tone("#F8D684", "#BB8963")],
        [0.53, tone("#CC8A44", "#925E4A")],
        [0.82, tone("#AC6337", "#71433B")],
        [1, tone("#DE9B55", "#A76F55")]
      ]));

      c.save();
      c.clip(hull);
      paint(front, linear(x - 55, y + 22, x + 23, y + 71, [
        [0, tone("#FFF0B1", "#D8AE7B")],
        [0.38, tone("#F9CF72", "#CEA369")],
        [0.72, tone("#EAB25A", "#B08056")],
        [1, tone("#C38140", "#895643")]
      ]));

      paint(tuft(-18, 5, [
        [-12, 7, -10, 14, -12, 24],
        [-14, 44, -33, 65, -24, 77],
        [-23, 79, -21, 81, -20, 82],
        [-30, 87, -41, 84, -45, 82 - trim],
        [-49, 81, -54, 81, -55, 77 - trim],
        [-56, 69, -44, 58, -36, 45],
        [-25, 29, -24, 14, -18, 5]
      ]), linear(x - 49, y + 41, x - 26, y + 86, [
        [0, tone("#FFE8A2", "#DCB582")],
        [0.60, tone("#F6CD76", "#C59462")],
        [1, tone("#E8AC59", "#A67553")]
      ]));

      const groove = linear(x, y + 21, x - 15, y + 85, [
        [0, "#A5623300"],
        [0.60, "#A5623355"],
        [1, tone("#AE713F", "#87553E")]
      ]);
      paint(tuft(-10, 18, [
        [-13, 42, -33, 65, -24, 77],
        [-23, 79, -21, 81, -20, 82]
      ], false), null, groove, 2.3);
      paint(tuft(9, 24, [
        [12, 43, 8, 65, 17, 80]
      ], false), null, groove, 2.3);

      c.fillStyle = linear(x, y - 1, x - 5, y + 37, [
        [0, "#66352196"],
        [0.47, "#8B482B33"],
        [1, "#97542D00"]
      ]);
      c.fillRect(x - 110, y - 22, 220, 75);
      paint(tuft(-29, 35, [
        [-33, 47, -45, 57, -49, 65]
      ], false), null, tone("#FFF2BF", "#E6BE8F"), 2.4);
      paint(tuft(43, 52, [
        [48, 60, 56, 69, 58, 75]
      ], false), null, tone("#E8AB67", "#BE8765"), 2);

      if (snow) {
        c.save();
        c.globalAlpha *= 0.95 - 0.35 * pose.press;
        paint(tuft(21, 19, [
          [28, 18, 30, 24, 33, 30],
          [35, 34, 39, 40, 34, 40],
          [31, 40, 30, 35, 27, 34],
          [22, 34, 25, 29, 21, 28],
          [16, 26, 17, 21, 21, 19]
        ]), linear(x, y + 22, x + 20, y + 41, [
          [0, tone("#FFF7E9", "#E8E4E3")],
          [1, tone("#C9DEDE", "#A2B7C1")]
        ]));
        c.restore();
      }

      c.restore();
      paint(hull, null, tone("#764628", "#59372B"), 4.4);
    }

    function bead(x, y, size, opacity) {
      c.save();
      c.translate(x, y);
      c.scale(size, size);
      c.globalAlpha *= opacity;
      paint(`M 0 -4.6 C 1.5 -2.9 3 0 2.6 1.8
        C 2 4 -2.2 3.8 -2.7 1.6 C -3.1 -.2 -1.3 -3.1 0 -4.6 Z`,
        linear(-2, -2, 2, 3, [
          [0, "#FBFFF6CC"],
          [0.47, "#C3E5E85E"],
          [1, "#68A9AFA8"]
        ]), "#587C7F8C", 0.85);
      paint("M -1.4 .2 Q -1.4 -1 -.7 -1.8", null, "#FFFBE9DA", 0.85);
      c.restore();
    }

    function drawChips() {
      const chips = [
        [0.226, 0.28, 32, 82, 38, 15, 3.4],
        [0.265, 0.27, 43, 80, 40, 26, 2.8],
        [0.321, 0.32, 39, 83, 47, 19, 3.8],
        [0.386, 0.25, 48, 79, 48, 29, 2.6],
        [0.29, 0.26, 25, 84, 32, 10, 2.5],
        [0.348, 0.30, 46, 78, 48, 35, 3.1]
      ];
      const chip = new Path2D(`M -.9 -.24 Q -.7 -.72 -.2 -.84
        Q .22 -.98 .53 -.57 Q 1.03 -.37 .98 .13
        Q .93 .58 .44 .67 Q .02 .92 -.42 .65 Q -1.03 .53 -.9 -.24 Z`);
      const count = snow ? chips.length : rain ? 3 : 4;
      for (let i = 0; i < count; i++) {
        const [start, duration, x, y, distance, height, radius] = chips[i];
        const t = (phase - start) / duration;
        if (t <= 0 || t >= 1) continue;
        const launch = poseAt(start, time - (phase - start) * cycle);
        const [fromX, fromY] = brushPoint(x, y, launch);
        const px = fromX + (distance + 4 * launch.breeze) * t * (1.24 - 0.24 * t);
        const py = fromY - 2 - height * 4 * t * (1 - t);
        const opacity = ease(0, 0.13, t) * (1 - ease(0.56, 1, t));
        if (rain && !snow) {
          bead(px, py, radius * 0.55, opacity);
          continue;
        }
        c.save();
        c.translate(px, py);
        c.rotate(i * 1.31 + t * (i % 2 === 0 ? 2 : -2.1));
        c.scale(radius, radius * 0.84);
        c.globalAlpha *= opacity;
        paint(chip, linear(-0.5, -0.7, 0.4, 0.77, [
          [0, tone("#FFFDF0", "#F5F3EA")],
          [1, tone("#B4D0D2", "#A0BBCB")]
        ]), "#799CA8C0", 0.29);
        c.restore();
      }
    }

    function drawHandle() {
      const outside = new Path2D(`M -11.5 4
        C -10 -22 -9.1 -52 -10.7 -76
        C -11.6 -92 -16 -103 -16.4 -115
        C -17 -126.5 -11.1 -134.2 -1.8 -134.8
        C 8 -135.3 16 -128.9 16.2 -117.8
        C 16.6 -105.5 12.4 -92 11.7 -76
        C 10.5 -51 11.9 -20 13.2 4
        C 8 10 -7.5 10 -11.5 4 Z`);
      const eye = new Path2D(`M -1 -124
        C -5.4 -124 -8 -120.4 -7.4 -116
        C -7 -111.9 -4 -108.7 -.3 -109.1
        C 3.6 -109.5 7.2 -112.5 7 -117.3
        C 6.8 -121.3 3.2 -124.3 -1 -124 Z`);
      const wood = new Path2D(outside);
      wood.addPath(eye);
      const edge = tone("#693B28", "#56352D");

      c.fillStyle = linear(-16, -78, 16, -74, [
        [0, tone("#D89A5F", "#AE775C")],
        [0.28, tone("#F1BC80", "#C3936C")],
        [0.57, tone("#D59458", "#AA7455")],
        [0.87, tone("#9C5735", "#784A3E")],
        [1, tone("#B47755", "#9C6A55")]
      ]);
      c.fill(wood, "evenodd");
      c.save();
      c.clip(wood, "evenodd");

      paint(`M 7 -132 C 15 -122 13 -108 8 -91
        C 3 -73 5 -32 7 -11 L 16 7 L 21 -128 Z`,
        linear(4, -64, 17, -65, [
          [0, "#8B492D00"],
          [0.65, "#8B492D42"],
          [1, "#6E3D2A61"]
        ]));
      paint(`M -11 -113 C -12 -103 -8 -91 -7.6 -79
        C -6.9 -65 -7.1 -46 -7.3 -40`,
        null, linear(-9, -113, -7, -40, [
          [0, tone("#FFE1AE", "#EDBC96")],
          [0.64, tone("#F8C890", "#D7A680")],
          [1, "#EDB98300"]
        ]), 2.5);
      paint("M 9.5 -101 C 7.5 -83 8.1 -65 8.4 -53", null, "#F1B88D70", 1.8);
      paint(`M -11 -118 C -10.4 -125.2 -5.8 -128 .1 -127.7
        C 7.3 -127.5 11 -122 10.4 -116
        C 9.8 -108.5 4.4 -105 -.6 -105.6
        C -6.6 -106 -11.4 -110.9 -11 -118 Z`,
        linear(-5, -128, 4, -105, [
          [0, tone("#B16A43", "#865443")],
          [0.55, tone("#D69560", "#AA775B")],
          [1, tone("#F3C18A", "#CB9D77")]
        ]));
      paint("M -12.1 -122.5 C -10.7 -127.6 -7 -130.1 -3.1 -130.6", null, "#FFE0ABCC", 2);
      paint("M -5.2 -110 C -2.6 -107.4 1.1 -107.1 4 -109", null, "#FFE1B4B0", 1.5);

      if (wear > 0.18) {
        c.save();
        c.globalAlpha *= 0.68 * wear;
        paint(`M -4.8 -80 C -1.6 -82 1.1 -78 .5 -72
          C -.5 -62 .6 -56 -1.8 -50 C -5 -47 -6 -55 -5 -65
          C -4.7 -72 -6.9 -76 -4.8 -80 Z`, "#FFDFAB82");
        paint("M 2.5 -50 Q 3.2 -47.5 2.7 -45", null, "#875035A8", 1.35);
        c.restore();
      }

      if (snow) {
        paint(`M -16.5 -125 C -14 -133 -7 -137 1 -136
          C 7 -135 11 -133 12 -129 C 10 -127 7 -129 4 -128.5
          C .5 -127 -2.8 -130 -6 -127.6 C -9 -125.8 -12.5 -124 -16.5 -125 Z`,
          linear(-8, -135, -3, -125, [
            [0, tone("#FFFCED", "#F1EBE1")],
            [1, tone("#CEE0DC", "#A8B8C0")]
          ]));
      }

      if (rain) {
        const drip = cyclePhase(2.74);
        bead(3.3, -95 + 65 * drip, 0.91, ease(0, 0.15, drip) * (1 - ease(0.78, 1, drip)));
      }

      c.restore();
      paint(outside, null, edge, 4.3);
      paint(eye, null, edge, 2.2);
    }

    function drawHolly() {
      const outline = tone("#2B4932", "#294035");
      const upperLeaf = `M -2 5 C .4 .5 1.3 -6 1.5 -11
        Q 3.9 -10.6 5.4 -12.3 C 6.8 -17.6 12.5 -20.8 15.1 -25.1
        Q 16.4 -20.6 20.8 -19.1 Q 17.2 -15.8 19.6 -12
        C 16.4 -11.1 15.1 -8.5 15.1 -5.4 C 10.9 -.7 5.2 5.6 -2 5 Z`;
      const outerLeaf = `M -2 4 C 3.8 -.7 8.5 -3.5 14.1 -3.9
        Q 14.4 -1.5 17.7 -1.4 C 23.3 -3.8 27.7 .2 33.7 -.1
        Q 31.4 3 31.8 6.2 Q 31.7 7.6 33.4 9.4
        C 28.9 9.1 25.4 12.1 21 12.6 Q 19.1 11.1 16.5 13.2
        C 8.7 13.4 2.4 9.4 -2 4 Z`;

      c.save();
      c.translate(10, 3);
      c.rotate(-0.35 + 0.14 * pose.breeze - 0.18 * pose.press + 0.21 * pose.recoil + (rain ? 0.17 : 0));
      paint(upperLeaf, linear(1, -17, 16, -6, [
        [0, tone("#A2C56A", "#81975F")],
        [0.48, tone("#609750", "#4F7851")],
        [1, tone("#315D42", "#365747")]
      ]), outline, 3.1);
      paint("M 1.6 2.2 Q 8.4 -7.7 13.7 -20.5", null, tone("#C5D68B", "#9BB383"), 1.7);

      c.save();
      c.rotate(0.11 * pose.breeze + 0.18 * pose.recoil + (snow ? 0.14 : 0));
      paint(outerLeaf, linear(12, -4, 16, 13, [
        [0, tone("#A7C86A", "#8DA36B")],
        [0.44, tone("#609C54", "#578354")],
        [0.53, tone("#4C8A4D", "#497650")],
        [1, tone("#2D6347", "#365E4D")]
      ]), outline, 3.1);
      paint("M 4.4 4 C 13.3 2.3 22.5 5.8 29.4 4.2", null, tone("#C2D78B", "#97B17B"), 1.7);
      if (rain) bead(24.2, 4.4, 0.72, 0.95);
      c.restore();

      const knot = new Path2D();
      knot.ellipse(0, 4.2, 7.2, 6.4, -0.26, 0, 2 * Math.PI);
      const enamel = c.createRadialGradient(-2.7, 1, 0.5, 1, 5, 8.3);
      enamel.addColorStop(0, tone("#FFBF95", "#F6AD8B"));
      enamel.addColorStop(0.46, tone("#EF6A60", "#DC605C"));
      enamel.addColorStop(1, tone("#A32E45", "#823043"));
      paint(knot, enamel, tone("#742D3A", "#612A37"), 2.35);
      paint("M -4 2 Q -3.5 .4 -1.8 .1", null, "#FFE8C8DA", 1.55);
      c.restore();
    }

    function drawBinding() {
      const ribbon = new Path2D(`M -22 -9
        C -20 -16 -10 -19 1 -19
        C 12 -19 21 -16 23 -10
        C 23.6 -4 25.6 2 26 7
        C 26.5 14 16 19 3 19.6
        C -9 20 -21 16.4 -24.4 10.5
        C -26.7 6 -23.5 -2.6 -22 -9 Z`);
      const redEdge = tone("#742B37", "#5C2936");
      c.save();
      c.rotate(-0.038 * pose.press + 0.026 * pose.recoil);
      c.scale(1 + 0.025 * pose.press, 1 - 0.03 * pose.press);
      paint(ribbon, linear(-23, -11, 24, 17, [
        [0, tone("#F68F7E", "#D67B73")],
        [0.35, tone("#E45558", "#C44953")],
        [0.70, tone("#C53849", "#9D3648")],
        [1, tone("#953047", "#752E40")]
      ]));

      c.save();
      c.clip(ribbon);
      paint(`M -23 -10 C -17 -21 16 -23 24 -11
        C 16 -4 -11 -3 -23 -10 Z`,
        linear(-4, -19, 4, -5, [
          [0, tone("#FC9D84", "#DE8A7B")],
          [1, tone("#E76D68", "#B95C5F")]
        ]));
      paint("M -21 -9 C -11 -3 10 -3 21 -9", null, "#8C2D3C86", 2.1);
      paint("M -19 -3 C -19.9 0 -20.6 3.7 -20.1 6.5", null, "#FFA795C7", 2.5);
      paint("M -11 13 C -2 17 14 15.5 21 10.5", null, "#F890807C", 1.8);

      if (wear > 0.18) {
        c.save();
        c.globalAlpha *= wear * 0.72;
        paint("M -13 14 Q -9.4 15.2 -5.9 15.3", null, "#FFD0A6BF", 2.3);
        c.restore();
      }
      if (snow) {
        paint(`M -25 -11 C -20 -18 -13 -20 -6 -20
          C -.7 -19.9 2 -18.9 4 -17 C 2.2 -14.5 -2 -15.9 -6 -14.8
          C -9 -13.8 -12 -15.1 -15.3 -12.8 C -18 -11 -22 -10.8 -25 -11 Z`,
          linear(-10, -20, -10, -11, [
            [0, tone("#FFF9EB", "#EDE7E2")],
            [1, tone("#CEE1DE", "#A4BBC3")]
          ]));
      }
      if (rain) bead(-13, 6.2, 0.74, 0.92);
      c.restore();

      paint(ribbon, null, redEdge, 4);
      drawHolly();
      c.restore();
    }

    c.save();
    c.lineJoin = "round";
    c.lineCap = "round";
    drawBrush();
    c.save();
    c.translate(pose.x, pose.y);
    c.rotate(pose.angle);
    drawHandle();
    drawBinding();
    c.restore();
    if (sweeping) drawChips();
    c.restore();
  }
});