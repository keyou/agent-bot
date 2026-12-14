Kaka.define({
  name: "小鹿",
  type: "animal",
  use: "plant",

  draw(c, env, r, a) {
    const pi = Math.PI;
    const tau = 2 * pi;
    const sin = Math.sin;
    const cos = Math.cos;
    const mix = (x, y, u) => x + (y - x) * u;
    const unit = x => Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0;
    const fraction = x => x - Math.floor(x);
    const smooth = (lo, hi, x) => {
      const u = unit((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };

    const t = Number.isFinite(r.time) ? r.time % 86400 : 0;
    const young = r.stage === "young";
    const old = r.stage === "old";
    const snowy = env.snow || env.sky === "snow";
    const rainy = !snowy && (env.rain || env.sky === "rain");
    const wind = unit(env.wind);
    const cold = snowy ? 1 : 1 - smooth(-3, 12, Number.isFinite(env.temperature) ? env.temperature : 18);
    const hop = unit(r.hop);
    const asleep = r.stage === "rest" || r.action === "sleep";
    const walking = !asleep && r.action === "walk";
    const jumping = !asleep && r.action === "jump";
    const eating = !asleep && !walking && !jumping && (r.action === "eat" || r.feeding);
    const dx = Number.isFinite(env.kakaDx) ? env.kakaDx * (r.facing === -1 ? -1 : 1) : 0;
    const dy = Number.isFinite(env.kakaDy) ? env.kakaDy : 0;
    const distance = Number.isFinite(env.kakaDistance) ? env.kakaDistance : Math.hypot(dx, dy);
    const near = env.kakaPresent ? 1 - smooth(66, 156, distance) : env.hover ? 0.74 : 0;

    const pose = {
      walk: walking ? 1 : 0,
      jump: jumping ? 1 : 0,
      eat: eating ? 1 : 0,
      curl: asleep ? 1 : 0,
      turn: !walking && !jumping && !eating && !asleep ? near : 0
    };
    const state = a && a.state;
    const previous = state && state.fawnPose;
    let flightSpeed = 0;
    if (previous && previous.stage === r.stage) {
      const dt = t - previous.time;
      if (dt > 0 && dt < 0.24) {
        for (const key of Object.keys(pose)) {
          const rate = key === "curl" ? 7 : key === "turn" ? 10 : 16;
          pose[key] = mix(previous.pose[key], pose[key], 1 - Math.exp(-rate * dt));
        }
        if (jumping) {
          const speed = Math.max(-1, Math.min(1, (hop - previous.hop) / (7 * dt)));
          flightSpeed = mix(previous.flightSpeed, speed, 1 - Math.exp(-13 * dt));
        }
      }
    }
    if (state) state.fawnPose = { stage: r.stage, time: t, hop, flightSpeed, pose };

    const curl = pose.curl;
    const walk = pose.walk * (1 - curl);
    const jump = pose.jump * (1 - curl);
    const eat = pose.eat * (1 - curl);
    const turn = walking || jumping || eating ? 0 : pose.turn * (1 - curl);
    const yaw = turn * mix(0.64, 1, 1 - smooth(-85, 65, dx));
    const tuck = jump * smooth(0.03, 0.90, hop);
    const gather = jump * (1 - smooth(0, 0.48, hop));
    const reach = tuck * smooth(-0.1, -0.85, flightSpeed);
    const pace = old ? 1.21 : young ? 1.90 : 1.63;
    const stride = t * pace;
    const step = tau * fraction(stride);
    const breath = sin(t * mix(2.8, 1.78, curl));
    const chew = tau * fraction(t * (old ? 2.8 : 3.55));
    const jaw = eat * (1 - cos(chew)) * 1.9;
    const gust = wind * (0.65 * sin(t * 3.4) + 0.35 * sin(t * 5.8 + 0.7));
    const drip = rainy ? 1 : 0;
    const coatLift = 1.7 * walk * sin(2 * step - 0.4) - 3.8 * tuck + 3.8 * gather
      + breath * mix(0.65, 1.55, curl) + (1.5 * drip + 0.75 * cold) * (1 - curl);
    const rump = 121 + coatLift + 34 * curl + 0.9 * walk * cos(step);
    const back = 111 + coatLift + 36 * curl;
    const belly = 171 + coatLift + 38 * curl;
    const chest = mix(155 + 6 * eat, 197, curl) + coatLift;
    const headX = mix(163 + 9 * eat + 2.2 * walk * sin(step - 0.42) + 2.5 * tuck, 155, curl);
    const headY = mix(
      87 + (old ? 3 : young ? -1 : 0) + 0.62 * coatLift + 54 * eat - 3.1 * tuck
        + (env.night ? 1.5 : 0) + 1.8 * yaw,
      167 + 0.4 * coatLift,
      curl
    );
    const tilt = mix(
      -0.046 + 0.073 * walk * sin(step + 0.58) - 0.071 * tuck + 0.025 * reach
        + 0.65 * eat + yaw * 0.10 * (smooth(-72, 68, dy) * 2 - 1) + 0.021 * drip,
      0.27 + 0.014 * breath,
      curl
    );
    const headSize = young ? 1.055 : old ? 0.984 : 1;
    const size = (young ? 0.971 : 0.991) + 0.014 * unit(r.growth);
    const spotStrength = young ? 1 : old ? 0.83 : 0.93;
    const worn = unit(r.wear);

    const ambient = env.night ? [65, 49, 65, 0.24]
      : rainy ? [110, 96, 101, 0.09]
      : snowy ? [187, 173, 172, 0.09]
      : env.sky === "cloud" ? [138, 121, 126, 0.055] : [255, 238, 208, 0.021];

    function color(hex, opacity = 1, shade = 1) {
      const n = parseInt(hex.slice(1), 16);
      const u = ambient[3] * shade;
      const red = Math.round(mix(n >> 16, ambient[0], u));
      const green = Math.round(mix((n >> 8) & 255, ambient[1], u));
      const blue = Math.round(mix(n & 255, ambient[2], u));
      return `rgba(${red},${green},${blue},${unit(opacity)})`;
    }

    function linear(x, y, x2, y2, stops, shade = 1) {
      const gradient = c.createLinearGradient(x, y, x2, y2);
      for (const [offset, hex, opacity = 1] of stops) {
        gradient.addColorStop(offset, color(hex, opacity, shade));
      }
      return gradient;
    }

    function sheen(x, y, radius, hex, opacity, shade = 1) {
      const gradient = c.createRadialGradient(x, y, 0, x, y, radius);
      gradient.addColorStop(0, color(hex, opacity, shade));
      gradient.addColorStop(0.54, color(hex, opacity * 0.47, shade));
      gradient.addColorStop(1, color(hex, 0, shade));
      return gradient;
    }

    function paint(shape, fill, stroke, width = 0) {
      const path = typeof shape === "string" ? new Path2D(shape) : shape;
      if (fill) {
        c.fillStyle = fill;
        c.fill(path);
      }
      if (stroke && width > 0) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(path);
      }
    }

    function line(path, stroke, width) {
      paint(path, null, stroke, width);
    }

    function oval(x, y, rx, ry, fill, angle = 0) {
      const path = new Path2D();
      path.ellipse(x, y, rx, ry, angle, 0, tau);
      paint(path, fill);
    }

    function clipped(path, draw) {
      c.save();
      c.clip(path);
      draw();
      c.restore();
    }

    function placed(x, y, angle, draw, sx = 1, sy = sx) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(sx, sy);
      draw();
      c.restore();
    }

    function headPoint(x, y) {
      return {
        x: headX + headSize * (x * cos(tilt) - y * sin(tilt)),
        y: headY + headSize * (x * sin(tilt) + y * cos(tilt))
      };
    }

    const outline = color("#613a2d", 1, 0.46);
    const seam = color("#855342", 1, 0.55);
    const furLight = old ? "#e5b98d" : young ? "#f6c184" : "#f0b679";
    const furMid = old ? "#bc8a64" : "#d7975c";
    const furDark = old ? "#976c61" : "#a16b53";
    const nape = headPoint(-20, 4);
    const throat = headPoint(17, 23 + 0.4 * jaw);

    function bead(x, y, s) {
      placed(x, y, 0.17, () => {
        paint("M 0,-4 C 2,-2 3.1,0 3,1.6 C 2.9,5 -2.7,4.8 -2.7,1.8 C -2.8,0 -0.8,-2.7 0,-4 Z",
          linear(-2, -3, 2, 4, [
            [0, "#fffaf0", 0.9], [0.49, "#d2e5df", 0.38], [1, "#785c56", 0.55]
          ]));
        oval(-0.9, 0, 0.65, 1.05, color("#fffdf4", 0.88));
      }, s);
    }

    function drawTail() {
      const angle = 0.03 + 0.13 * turn * sin(t * 6) + 0.13 * walk * sin(step - 1.08)
        + 0.11 * gust + 0.22 * tuck - 0.73 * curl - 0.18 * drip;
      placed(52 - 2 * curl, rump + 9, angle, () => {
        const path = new Path2D("M 13,10 C 2,14 -13,11 -23,1 C -28,-4 -34,-13 -30,-17 C -25,-22 -12,-19 -4,-16 C 8,-11 17,-1 13,10 Z");
        paint(path, linear(-21, -19, 8, 10, [
          [0, furLight], [0.55, furMid], [1, furDark]
        ]));
        clipped(path, () => {
          paint("M -35,-14 C -23,-10 -12,-4 -6,2 C -1,7 2,10 10,12 L -27,17 Z",
            linear(-25, -10, -3, 12, [[0, "#fff0d5"], [1, "#d6a78f"]]));
          line("M -27,-15 Q -14,-18 -3,-11", color("#ffdeb0", 0.59), 1.9);
        });
        line(path, outline, 4.1);
      });
    }

    function limbRibbon(points, widths) {
      const sides = [[], []];
      for (let i = 0; i < points.length; i++) {
        const before = points[Math.max(0, i - 1)];
        const after = points[Math.min(points.length - 1, i + 1)];
        const length = Math.hypot(after.x - before.x, after.y - before.y) || 1;
        const nx = (before.y - after.y) * widths[i] / length;
        const ny = (after.x - before.x) * widths[i] / length;
        sides[0].push({ x: points[i].x + nx, y: points[i].y + ny });
        sides[1].unshift({ x: points[i].x - nx, y: points[i].y - ny });
      }
      const edge = sides[0].concat(sides[1]);
      const path = new Path2D();
      const last = edge[edge.length - 1];
      path.moveTo((last.x + edge[0].x) / 2, (last.y + edge[0].y) / 2);
      for (let i = 0; i < edge.length; i++) {
        const p = edge[i];
        const q = edge[(i + 1) % edge.length];
        path.quadraticCurveTo(p.x, p.y, (p.x + q.x) / 2, (p.y + q.y) / 2);
      }
      path.closePath();
      return path;
    }

    function drawLeg(rear, far, rootX, footX, offset, foldedX) {
      const phase = fraction(stride + offset);
      const swing = unit((phase - 0.62) / 0.38);
      const strideX = phase < 0.62
        ? 1 - 2 * smooth(0, 1, phase / 0.62)
        : -1 + 2 * smooth(0, 1, swing);
      const lift = Math.pow(Math.max(0, sin(pi * swing)), 1.35);
      const strideSize = old ? 12 : young ? 19 : 22;
      const liftSize = old ? 9 : rear ? 14 : 18;
      const toe = walk * 0.52 * sin(tau * swing) * lift
        + (rear ? 0.64 : 0.94) * tuck - 0.42 * reach;
      const roll = mix(toe, rear ? -0.16 : 0.06, curl);
      const foot = {
        x: mix(footX + strideSize * walk * strideX + (rear ? -19 : -12) * tuck
          + (rear ? 4 : 27) * reach + (rear ? 0 : 4) * eat, foldedX, curl),
        y: (far ? 205 : 212) - liftSize * walk * lift - (rear ? 20 : 29) * tuck
          + 11 * reach - 4.8 * Math.abs(sin(roll))
      };
      const root = {
        x: rootX - 3 * curl,
        y: (rear ? rump + 24 : chest - 10) - (far ? 6 : 0)
      };
      const knee = {
        x: mix(mix(root.x, foot.x, 0.43) + (rear ? 16 : 3) + (rear ? 1 : 22) * tuck,
          rear ? rootX - 11 : foldedX - 35, curl),
        y: mix(mix(root.y, foot.y, 0.43) + (rear ? 0 : 2),
          (rear ? 195 : 208) - (far ? 8 : 0), curl)
      };
      const ankle = {
        x: mix(foot.x + 11 * sin(roll) - (rear ? 5 : 2), foot.x - 17, curl),
        y: mix(foot.y - 12 * cos(roll), foot.y + 1, curl)
      };
      const leg = limbRibbon([root, knee, ankle, foot],
        rear ? [far ? 12.6 : 16.4, 10.7, 6.7, 6.9] : [far ? 10.5 : 13.3, 8.3, 6.5, 6.8]);
      const stroke = far ? 3.6 : 4.1;
      paint(leg, linear(foot.x - 10, root.y + 10, foot.x + 11, foot.y + 3, far ? [
        [0, "#c68f65"], [0.57, "#a4745c"], [1, "#865b50"]
      ] : [
        [0, furMid], [0.36, "#e8ae76"], [0.72, "#b78162"], [1, "#996550"]
      ]), outline, stroke);
      clipped(leg, () => {
        line(`M ${knee.x - 7},${knee.y + 3} Q ${ankle.x - 6},${ankle.y - 5} ${foot.x - 4},${foot.y - 4}`,
          color("#ffe1b7", far ? 0.23 : 0.45), 2.1);
      });

      placed(foot.x, foot.y, roll, () => {
        const hoof = new Path2D("M -6,-6 C -3,-8 4,-8 6,-4 C 8,-1 10,2 10,6 Q 10,10 5,10 L -5,10 Q -10,10 -10,6 C -10,3 -8,-4 -6,-6 Z");
        paint(hoof, linear(-5, -7, 3, 11, [
          [0, far ? "#81594b" : "#996b55"], [0.49, "#694437"], [0.84, "#4d3029"], [1, "#785348"]
        ]), color("#4c3028", 1, 0.42), 3.4);
        line("M -6,1 Q -4,-1 -1,0", color("#e3b190", far ? 0.34 : 0.56), 1.65);
        line("M 6,4 Q 4,6.5 4,8.4", color("#3f2924", 0.86, 0.4), 1.55);
      });
    }

    function drawBody() {
      const path = new Path2D(`
        M 34,${rump + 25}
        C 32,${rump + 7} 43,${rump - 6} 64,${rump - 8}
        C 86,${rump - 11} 101,${back + 3} 120,${back + 3}
        C 133,${back + 3} ${nape.x - 9},${nape.y + 14} ${nape.x},${nape.y}
        Q ${nape.x + 19},${nape.y - 13} ${throat.x},${throat.y}
        C ${throat.x + 2},${throat.y + 11} 173,${chest - 8} 165,${chest}
        C 159,${chest + 15} 138,${belly + 4} 112,${belly}
        C 90,${belly - 2} 76,${belly + 8} 58,${belly + 1}
        C 44,${belly - 3} 34,${rump + 40} 34,${rump + 25} Z`);
      paint(path, linear(54, rump - 14, 130, belly + 8, [
        [0, furLight], [0.50, furMid], [0.86, furDark], [1, "#ae7b67"]
      ]));
      clipped(path, () => {
        paint(`
          M 35,${rump + 30}
          C 57,${belly - 6} 82,${belly - 5} 107,${belly - 11}
          C 130,${belly - 17} 147,${chest - 13} ${throat.x - 9},${throat.y + 2}
          Q ${throat.x + 3},${throat.y - 14} ${throat.x + 24},${throat.y - 6}
          L 215,${belly + 26} L 30,${belly + 25} Z`,
        linear(104, back + 5, 132, belly + 9, [
          [0, "#fff4d7"], [0.59, "#f5dbb5"], [1, "#cc9e87"]
        ]));
        paint(path, sheen(66, rump + 7, 59, "#fff2c7", 0.38 - 0.12 * worn));
        paint(path, sheen(nape.x + 7, nape.y + 15, 28, "#794b44", 0.35));

        const spots = [
          [55, 16, 4.9, 3.9, -0.42], [71, 12, 6.2, 4.6, -0.19],
          [91, 15, 6.5, 4.5, 0.03], [111, 19, 4.7, 3.7, 0.20],
          [65, 29, 5.3, 4.1, -0.27], [86, 30, 5.8, 4.3, -0.07]
        ];
        const spotFill = linear(65, rump + 4, 87, rump + 31, [
          [0, "#fff5d8", spotStrength], [1, old ? "#e8c5a3" : "#f4d5af", spotStrength]
        ]);
        for (const [x, y, rx, ry, angle] of spots) {
          oval(x, rump + y - 7, rx, ry, spotFill, angle);
        }

        line(`M 41,${rump + 11} C 49,${rump - 1} 65,${rump - 6} 87,${rump - 5}`,
          color("#fff0c7", (rainy ? 0.60 : 0.48) - 0.12 * worn), 2.5);
        line(`M 47,${belly - 7} Q 58,${belly + 2} 76,${belly + 1} M 119,${belly - 1} Q 140,${belly} 153,${chest + 9}`,
          color("#ffd2ad", 0.40), 2.1);

        if (snowy) {
          paint(`
            M 43,${rump + 1} Q 49,${rump - 10} 63,${rump - 11}
            C 71,${rump - 14} 82,${rump - 11} 90,${rump - 9}
            C 98,${rump - 7} 98,${rump - 2} 92,${rump - 1}
            Q 85,${rump - 2} 80,${rump + 1} Q 75,${rump + 4} 70,${rump + 1}
            C 62,${rump - 1} 54,${rump + 6} 46,${rump + 5} Q 42,${rump + 5} 43,${rump + 1} Z`,
          linear(57, rump - 11, 74, rump + 6, [[0, "#fffdf2"], [1, "#dfdfe0"]]));
        } else if (rainy) {
          bead(48, rump + 18 + 2.8 * sin(t * 1.8), 0.73);
          bead(101, rump + 14 + 3.0 * sin(t * 2 + 1), 0.65);
        }
      });
      line(path, outline, 4.6);
    }

    const scarfAnchor = headPoint(-9, 26);
    const scarfX = scarfAnchor.x + 2;
    const scarfY = scarfAnchor.y + 3 - 6 * curl;
    const scarfTilt = 0.42 * tilt + 0.015 * walk * cos(step - 0.5);

    function drawScarf() {
      placed(scarfX, scarfY, scarfTilt, () => {
        const redEdge = color("#7a3931", 1, 0.57);
        const fold = 4 * gust + 3 * walk * sin(step - 0.85) - 4 * curl;
        paint(`
          M -12,2 Q -14,12 -25,${21 + fold}
          Q -27,${25 + fold} -23,${26 + fold} Q -10,${26 + fold} 2,13
          Q 3,4 -12,2 Z`,
        linear(-23, 6, -9, 26, [[0, "#ef704e"], [0.60, "#ca523d"], [1, "#a4443b"]]), redEdge, 3.25);
        paint(`
          M -17,-11 C -22,-9 -22,0 -17,6
          C -8,16 11,20 24,15 C 29,13 30,7 26,2
          C 12,5 -5,-1 -14,-10 Q -16,-12 -17,-11 Z`,
        linear(-11, -10, 9, 18, [
          [0, "#f87b52"], [0.48, "#e86246"], [0.79, "#ce503c"], [1, "#a94a40"]
        ]), redEdge, 3.6);
        line("M -16,-5 C -8,3 3,8 18,8", color("#ffb181", 0.72), 2.15);
        line("M -18,19 Q -11,16 -8,12", color("#fa936a", 0.53), 1.85);
        paint("M 9,9 C 12,6 19,8 21,12 C 22,16 18,19 14,18 C 10,18 7,13 9,9 Z",
          linear(10, 8, 19, 18, [[0, "#f47c54"], [1, "#ae4539"]]), redEdge, 2.25);
      });
    }

    function drawAntler(x, y, angle, scale, far) {
      placed(x, y, angle, () => {
        const horn = young
          ? "M -6,6 C -7,-1 -8,-13 -6,-22 C -5,-28 0,-31 4,-27 C 8,-23 3,-17 4,-12 C 4,-9 9,-11 11,-14 C 14,-17 18,-14 16,-10 C 14,-4 9,-3 6,-2 L 6,7 Q 0,10 -6,6 Z"
          : "M -6,7 C -8,-3 -9,-13 -7,-21 C -6,-27 -2,-32 2,-29 C 6,-27 4,-23 3,-17 C 2,-12 6,-12 9,-15 C 12,-18 11,-23 15,-25 C 19,-28 22,-24 20,-19 C 18,-11 13,-7 6,-6 L 5,6 Q 0,10 -6,7 Z";
        paint(horn, linear(-5, -24, 9, 6, [
          [0, far ? "#d5b598" : "#f1d5ad"], [0.49, "#c39a7d"], [0.8, "#a77b69"], [1, "#936758"]
        ]), outline, far ? 3.8 : 4.0);
        line("M -3,-20 Q -5,-14 -3,-7", color("#fff1cd", 0.63), 1.95);
      }, scale);
    }

    function drawEar(x, y, angle, scale, far) {
      placed(x, y, angle, () => {
        const ear = new Path2D("M 3,7 C -9,14 -25,8 -36,-3 C -44,-11 -52,-25 -47,-31 C -41,-39 -22,-32 -11,-24 C 0,-16 8,-4 3,7 Z");
        paint(ear, linear(-42, -32, 2, 6, [
          [0, far ? "#dcab78" : furLight], [0.45, furMid], [0.83, "#ba7f62"], [1, furDark]
        ]));
        clipped(ear, () => {
          paint(`
            M -3,4 C -14,6 -27,-2 -34,-11 C -40,-18 -44,-27 -40,-29
            C -35,-32 -23,-27 -15,-21 C -7,-15 1,-5 -3,4 Z`,
          linear(-35, -26, -5, 1, [[0, "#f7d2b4"], [0.48, "#dc9a86"], [1, "#a9655c"]]));
          line("M -41,-30 C -35,-33 -25,-30 -18,-26", color("#fff0c7", 0.65), 2);
          line("M -37,-16 C -31,-8 -21,-2 -14,-1", color("#ffdbbc", 0.47), 1.8);
          if (snowy && !far) {
            paint("M -48,-32 Q -41,-36 -33,-34 Q -24,-33 -24,-29 Q -27,-26 -33,-28 Q -39,-26 -44,-28 Z",
              linear(-43, -35, -35, -27, [[0, "#fffdf1"], [1, "#e1dddc"]]));
          }
        });
        line(ear, outline, far ? 4.05 : 4.45);
      }, far ? -scale : scale, scale);
    }

    function drawEye(x, y, sx, sy, angle, openness) {
      placed(x, y, angle, () => {
        if (openness > 0.075) {
          c.save();
          const opening = mix(0.18, 1, openness);
          c.scale(1, opening);
          c.globalAlpha *= smooth(0.075, 0.35, openness);
          oval(0, 0, 8.8, 11.25, linear(-5, -8, 4, 11, [
            [0, "#a86d50", 0.78], [1, "#f7cda0", 0.84]
          ]));
          oval(0.1, -0.35, 7.15, 9.45, linear(-2, -8, 3, 9, [
            [0, "#604032"], [0.49, "#31211d"], [0.80, "#37231d"], [1, "#784b38"]
          ], 0.39));
          oval(-2.30, -3.75, 2.35, 2.7, color("#fff3d9", env.night ? 0.88 : 0.97, 0.24), -0.34);
          oval(2.56, 4.04, 1.3, 1.13, color("#e4a773", 0.68, 0.28));
          c.restore();
        }
        if (openness < 0.53) {
          c.save();
          c.globalAlpha *= 1 - smooth(0.19, 0.53, openness);
          line("M -6.6,0 Q -1.6,5.3 4.9,1.4 Q 6.6,0.4 7,-1.2", color("#654136", 1, 0.42), 2.6);
          line("M -4,4.1 Q -0.5,5.9 3,4.5", color("#f0c194", 0.68), 1.4);
          c.restore();
        }
      }, sx, sy);
    }

    function drawFruit(x, y) {
      const offer = r.feeding ? unit(r.offer) : 0;
      const bite = eat * (1 - 0.87 * smooth(0.23, 1, offer));
      if (bite < 0.08) return;
      placed(x, y, -0.26 + 0.14 * sin(chew), () => {
        paint("M 0,-5 Q 1,-11 6,-12 Q 7,-7 2,-5 Z", color("#87944d"), color("#54613b"), 1.45);
        paint(`
          M -7,-1 C -6,-6 -2,-7 1,-5 C 5,-7 9,-4 9,0
          C 9,5 5,9 1,9 C -4,9 -8,4 -7,-1 Z`,
        linear(-5, -5, 6, 8, [[0, "#ff9a64"], [0.52, "#de6048"], [1, "#a73f40"]]),
        color("#893f37"), 2.0);
        oval(-3, -2.5, 2.3, 1.2, color("#ffd4aa", 0.8), -0.55);
      }, 0.50 + 0.52 * bite);
    }

    function drawHead() {
      placed(headX, headY, tilt, () => {
        const twitch = 0.13 * sin(t * 21) * smooth(0.86, 0.998, sin(t * 1.32 + 0.7)) * (1 - curl);
        const inertia = 0.16 * tuck - 0.22 * jump * flightSpeed;
        const earSize = young ? 1.06 : old ? 0.96 : 1;
        const antler = young ? 0.68 : old ? 1.015 : 1;
        drawEar(23 - 6 * yaw, -30, 0.06 + 0.30 * curl + 0.20 * drip + 0.085 * cold
          + inertia + 0.14 * gust + 0.075 * walk * sin(step - 0.84),
        0.805 * earSize, true);
        drawAntler(19 - 5 * yaw, -34, 0.12, 0.73 * antler, true);
        drawEar(-16 + 1.5 * yaw, -23, -0.03 - 0.41 * curl - 0.19 * drip - 0.065 * cold
          - inertia + 0.19 * gust + 0.12 * walk * sin(step - 0.61)
          + 0.18 * yaw + twitch, earSize, false);
        drawAntler(-6 - 2 * yaw, -37, -0.06, antler, false);

        const muzzle = -19 * yaw;
        const head = new Path2D(`
          M -25,-1 C -29,-19 -21,-35 -8,-40
          C 8,-47 26,-43 36,-33 C 43,-26 43,-17 46,-12
          C ${48 + 0.52 * muzzle},-7 ${52 + muzzle},-7 ${59 + muzzle},-5
          C ${70 + muzzle},-3 ${71 + muzzle},8 ${66 + muzzle},17
          C ${62 + muzzle},25 ${48 + 0.73 * muzzle},${31 + jaw} ${33 + 0.39 * muzzle},${32 + jaw}
          C 15,${35 + jaw} -4,31 -15,23 C -23,17 -27,8 -25,-1 Z`);

        drawFruit(65 + muzzle, 21 + 0.70 * jaw);
        paint(head, linear(-16, -39, 46, 35, [
          [0, furLight], [0.50, furMid], [0.84, "#ba815d"], [1, furDark]
        ]));
        clipped(head, () => {
          paint(head, sheen(-9, -28, 43, "#fff2c9", 0.52 - 0.16 * worn));
          paint(head, sheen(-6, 17, 19, "#da7158", 0.24));
          paint(`
            M -19,25 C -11,15 -2,13 7,15
            C 21,19 26,12 ${35 + 0.29 * muzzle},3
            C ${42 + 0.56 * muzzle},-5 ${49 + muzzle},-10 ${62 + muzzle},-8
            Q ${76 + muzzle},-8 ${77 + muzzle},18 L 79,44 L -19,44 Z`,
          linear(29, 0, 38, 37, [
            [0, "#fff3d6"], [0.57, old ? "#f0dfcc" : "#f7dfba"], [1, "#d5a894"]
          ]));
          line("M -20,-13 C -17,-28 -5,-36 8,-37", color("#fff1c6", rainy ? 0.77 : 0.57), 2.6);
          line("M -9,25 Q 1,30 17,30", color("#ffd5ae", 0.42), 2.0);
          if (snowy) {
            paint(`
              M -15,-40 C -11,-45 -2,-47 7,-46 Q 20,-46 26,-41
              Q 28,-36 22,-36 Q 16,-38 11,-35 Q 6,-32 -1,-35 Q -8,-33 -13,-35 Z`,
            linear(3, -44, 9, -34, [[0, "#fffdf2"], [1, "#dcdce0"]]));
          } else if (rainy) {
            bead(-7.5, -27 + 3.1 * sin(t * 1.53 + 1.9), 0.67);
          }

          const eyeX = 13 - 10 * yaw;
          const eyeY = -10 + 1.5 * yaw;
          const blinkAt = fraction(t / (old ? 3.7 : 4.65) + 0.32);
          const blink = smooth(0.89, 0.917, blinkAt) * (1 - smooth(0.923, 0.956, blinkAt));
          const shut = Math.max(curl, blink, eat * (0.15 + 0.13 * sin(chew - 0.45)));
          const open = unit(1 - shut - 0.08 * drip - (env.night ? 0.08 : 0) - (old ? 0.06 : 0));
          if (old) {
            line(`M ${eyeX - 7},${eyeY - 13} Q ${eyeX},${eyeY - 17} ${eyeX + 6},${eyeY - 13.5}`,
              color("#f4dfc9", 0.95), 3.4);
          } else {
            line(`M ${eyeX - 8},${eyeY - 11} Q ${eyeX - 4},${eyeY - 15} ${eyeX + 2},${eyeY - 14}`,
              color("#a66949", 0.58), 1.95);
          }
          if (yaw > 0.06) {
            c.save();
            c.globalAlpha *= smooth(0.06, 0.70, yaw);
            drawEye(34 - 5 * yaw, -14.5, 0.71, 0.82, 0.13, open);
            c.restore();
          }
          drawEye(eyeX, eyeY, 1, young ? 1.025 : 1, -0.19 + 0.1 * yaw, open);

          const nose = 57 + muzzle;
          line(`M ${nose + 1},8 Q ${nose + 1},13 ${nose - 1},16
            Q ${nose - 9},${22 + jaw * 0.65} ${nose - 18},${19.5 + jaw}`,
          seam, 2.1);
          if (jaw > 0.45) {
            paint(`
              M ${nose - 15},20 Q ${nose - 7},22 ${nose - 1},16
              Q ${nose - 5},${22 + jaw} ${nose - 12},${22 + jaw * 0.90} Z`,
            color("#733e36", 0.82));
          }
          placed(nose, 2, -0.025, () => {
            paint("M -10,-2 C -8,-6 3,-8 8,-4 C 12,-1 8,4 4,6 C 0,8 -5,6 -8,3 Q -11,1 -10,-2 Z",
              linear(-5, -6, 4, 7, [[0, "#90604e"], [0.48, "#593832"], [1, "#412823"]], 0.53),
              color("#57362e", 1, 0.4), 2.4);
            oval(-2.6, -3, 3.05, 1.21, color("#f8ccab", 0.77), -0.20);
          });
        });
        line(head, outline, 4.45);
      }, headSize);
    }

    function drawBell() {
      const swing = walk * (0.40 * sin(2 * step - 0.83) + 0.14 * sin(step - 0.44))
        + 0.19 * tuck - 0.22 * jump * flightSpeed
        + 0.08 * eat * sin(chew - 0.54) + 0.035 * sin(t * 3.1) + 0.72 * curl;
      placed(scarfX, scarfY, scarfTilt, () => {
        placed(14, 15, swing - 0.56 * scarfTilt, () => {
          const edge = color("#764a30", 1, 0.5);
          paint("M -4,3 L -4,-1 C -4,-5 4,-5 4,-1 L 4,3 Z",
            linear(-3, -4, 3, 4, [[0, "#f8d58e"], [1, "#b9753f"]]), edge, 2.4);
          const cup = new Path2D(`
            M -7,6 C -6,0 6,0 7,6 C 8,12 7,14 11,17
            Q 13,20 9,22 Q 0,25 -9,22 Q -13,20 -11,17 C -7,14 -8,12 -7,6 Z`);
          paint(cup, linear(-8, 4, 10, 20, [
            [0, "#fff0b1"], [0.30, "#f5cd74"], [0.61, "#d49142"], [0.84, "#ab6534"], [1, "#e6ae65"]
          ], env.night ? 0.48 : 1), edge, 3.0);
          clipped(cup, () => {
            paint(cup, sheen(-4, 7, 8.6, "#fff3bf", env.night ? 0.72 : 0.64, 0.22));
            oval(0, 20.1, 8.5, 2.55, linear(-3, 17, 4, 24, [[0, "#865330"], [1, "#563429"]], 0.45));
            oval(1.5 * sin(swing * 2.6 - 0.5), 20.4, 2.35, 1.83, color("#f2c77a", 1, 0.42));
            line("M -8,20 Q 0,23 8,20", color("#ffdb8e", 0.75, 0.45), 1.35);
            line("M -4,6 Q -6,10 -6,13", color("#ffedb0", 0.88, 0.3), 1.95);
          });
        });
      });
    }

    c.save();
    c.lineJoin = "round";
    c.lineCap = "round";
    c.translate(128 + 0.8 * walk * sin(step), 224);
    c.scale(size, size);
    c.translate(-128, -224);

    drawTail();
    drawLeg(true, true, 82, 84, 0.50, 94);
    drawLeg(false, true, 156, 169, 0.25, 184);
    drawLeg(true, false, 64, 58, 0, 105);
    drawLeg(false, false, 141, 144, 0.75, 175);
    drawBody();
    drawScarf();
    drawHead();
    drawBell();
    c.restore();
  }
});
