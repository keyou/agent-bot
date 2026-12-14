Kaka.define({
  type: "plant",
  name: "小花",
  use: "plant",

  draw(c, env, r, a) {
    env = env || {};
    r = r || {};

    const tau = Math.PI * 2;
    const finite = (value, fallback) => Number.isFinite(value) ? value : fallback;
    const clamp = (value, lo = 0, hi = 1) => Math.max(lo, Math.min(hi, value));
    const lerp = (lo, hi, u) => lo + (hi - lo) * u;
    const ease = (lo, hi, value) => {
      const u = clamp((value - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const phase = clamp(finite(r.phase, 0));
    const growth = clamp(finite(r.growth, 0.65));
    const wear = clamp(finite(r.wear, 0));
    const beat = finite(r.time, 0) % 96 * tau / 96;
    const stage = r.stage || "fruit";
    const sprouting = stage === "sprout";
    const flowering = stage === "flower";
    const falling = stage === "fall";
    const blooming = r.action === "bloom";
    const dropping = r.action === "drop";

    const night = env.night ? 1 : 0;
    const snow = Boolean(env.snow || env.sky === "snow");
    const rain = !snow && Boolean(env.rain || env.sky === "rain");
    const sun = !night && !rain && !snow && Boolean(env.sun || env.sky === "sun");
    const cold = ease(12, 0, finite(env.temperature, 19));
    const wind = clamp(finite(env.wind, 0));
    const sway = 0.76 * Math.sin(21 * beat) + 0.24 * Math.sin(37 * beat + 0.3);
    const dx = finite(env.kakaDx, 0);
    const distance = finite(env.kakaDistance, Math.hypot(dx, finite(env.kakaDy, 0)));
    const nearby = env.kakaPresent ? 1 - ease(32, 140, distance) : 0;
    const turn = clamp(dx / 78, -1, 1) * nearby * (r.facing === -1 ? -1 : 1);
    const drink = r.feeding ? Math.sin(Math.PI * clamp(finite(r.offer, 0.5))) : 0;
    const interest = clamp(Math.max(nearby, env.hover ? 0.58 : 0) + drink * 0.35);
    const wilt = falling ? 1 : stage === "wilt" ? ease(0, 1, phase) : 0;
    const dip = dropping ? Math.sin(Math.PI * ease(0, 0.8, phase)) : 0;
    const shade = 0.28 * night + (rain ? 0.055 : env.sky === "cloud" ? 0.025 : 0);

    function mix(from, to, amount) {
      const first = Number.parseInt(from.slice(1), 16);
      const second = Number.parseInt(to.slice(1), 16);
      const u = clamp(amount);
      return "#" + [16, 8, 0].map(shift => {
        const channel = Math.round(lerp((first >> shift) & 255, (second >> shift) & 255, u));
        return channel.toString(16).padStart(2, "0");
      }).join("");
    }

    const pink = color => mix(mix(color, "#a8756b", 0.24 * wilt + 0.13 * wear), "#59384c", shade);
    const green = color => mix(mix(color, "#89824e", 0.30 * wilt + 0.10 * wear), "#343c35", shade);
    const gold = color => mix(mix(color, "#a97841", 0.24 * wilt), "#674337", shade * 0.81);
    const path = data => new Path2D(data);

    function gradient(fill, stops) {
      for (const [offset, color] of stops) fill.addColorStop(offset, color);
      return fill;
    }

    function linear(x0, y0, x1, y1, stops) {
      return gradient(c.createLinearGradient(x0, y0, x1, y1), stops);
    }

    function radial(x, y, radius, stops) {
      return gradient(c.createRadialGradient(x, y, 0, x, y, radius), stops);
    }

    function paint(shape, fill, edge, width = 4.3) {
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

    function oval(x, y, rx, ry, angle, fill) {
      const shape = new Path2D();
      shape.ellipse(x, y, rx, ry, angle, 0, tau);
      paint(shape, fill);
    }

    function bead(x, y, size, angle, opacity) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.globalAlpha *= opacity;
      const drop = path("M 0 -6 C 2 -4 5 -1 5 2 C 5 8 -5 8 -5 2 C -5 -1 -2 -4 0 -6 Z");
      c.scale(size, size);
      paint(drop, radial(-2, -1, 9, [
        [0, "#fff9eabd"], [0.48, "#cce5d03a"], [0.83, "#598d837c"], [1, "#e2f4dc9a"]
      ]), "#405d536b", 1.25);
      oval(-1.8, -1.3, 1.3, 2, 0.45, "#fffcf0dc");
      c.restore();
    }

    function snowcap(shape, top, bottom) {
      paint(shape, linear(0, top, 5, bottom, [
        [0, "#fffaf1"], [0.58, "#f4efed"], [1, "#c7b9cc"]
      ]), "#eee4ed", 1.15);
    }

    function drawRoots(size, opacity, split) {
      c.save();
      c.globalAlpha *= opacity;
      c.translate(124, 222);
      c.scale(size, size);
      c.translate(0, -27);

      const roots = path(`
        M -8 -5 C -13 0 -23 1 -31 8 C -35 12 -36 16 -33 17
        C -30 18 -28 12 -22 10 C -16 8 -12 9 -7 6
        C -8 12 -4 17 -7 23 C -10 29 -3 28 0 23
        C 3 18 0 13 3 9 C 8 6 14 10 19 15
        C 23 20 28 19 24 13 C 19 5 12 3 8 0
        C 12 -4 1 -8 -8 -5 Z
      `);
      paint(roots, linear(-17, -6, 8, 27, [
        [0, gold("#efd19a")], [0.45, gold("#c99563")], [1, gold("#996344")]
      ]), "#664535", 3.2);
      paint(path("M -23 8 C -18 6 -13 5 -10 3 M -4 16 Q -5 11 -2 8"),
        null, "#ffdfb184", 1.7);

      const seed = path(`
        M -20 -8 C -24 -20 -16 -31 -4 -34 C 8 -38 20 -28 22 -16
        C 25 -4 15 3 3 4 C -9 5 -17 1 -20 -8 Z
      `);
      paint(seed, radial(-9, -25, 38, [
        [0, gold("#ffdfa0")], [0.45, gold("#e6ab5b")], [1, gold("#9e583c")]
      ]), "#71462e", 4);
      paint(path("M -13 -20 C -11 -26 -5 -29 0 -29"), null, "#ffe6b4b0", 2.5);
      paint(path("M 5 -28 C 10 -20 6 -14 0 -9 C -3 -6 -4 -3 -3 1"),
        null, gold("#925035"), 2.1 + 0.9 * split);
      if (split > 0) {
        c.globalAlpha *= split;
        paint(path("M 4 -22 C 7 -16 2 -14 -2 -10 C -1 -15 1 -19 4 -22 Z"),
          green("#d0dc83"));
      }
      c.restore();
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    if (stage === "root") {
      drawRoots(lerp(0.81, 1, ease(0, 0.86, phase)), 1, ease(0.52, 0.96, phase));
      c.restore();
      return;
    }

    const shoot = 0.86 * ease(0, 1, phase) + 0.14 * growth;
    const opening = flowering ? 0.33 + 0.67 * ease(0, 0.8, phase) : 1;
    const hx = 125 + (4 + 9 * wind) * sway + 8 * turn + 27 * wilt + 4 * dip;
    const hy = (sprouting ? lerp(173, 112, shoot) : 88 + 35 * (1 - opening))
      + 27 * wilt + 1.25 * Math.sin(24 * beat - 0.65) + 4 * dip
      + (snow ? 2 : rain ? 1 : 0) + 2.2 * clamp(finite(r.hop, 0));
    const headAngle = -0.11 + 0.075 * turn + 0.09 * sway * (0.25 + wind)
      + 0.24 * wilt + 0.09 * dip;
    const headDepth = 0.85 + 0.018 * interest - 0.067 * night - 0.054 * wilt;

    const base = [124, 218];
    const lower = [116 + 2 * sway, 184];
    const upper = [hx - 24 + 9 * wilt, Math.min(200, hy + 48 - 8 * wilt)];
    const neck = [hx - 2, hy + (sprouting ? 5 : 13)];
    const baseWidth = sprouting ? lerp(5, 7.5, shoot) : 8;
    const neckWidth = sprouting ? 3.4 : 5.3;

    function stemPoint(u) {
      const v = 1 - u;
      return [0, 1].map(i => v * v * v * base[i] + 3 * v * v * u * lower[i]
        + 3 * v * u * u * upper[i] + u * u * u * neck[i]);
    }

    function leaf(side) {
      const left = side < 0;
      const [x, y] = stemPoint(left ? 0.31 : 0.53);
      const lag = Math.sin(21 * beat - (left ? 0.72 : 1.36));
      const angle = (left ? -0.03 : 0.16) + 0.41 * wilt + (snow ? 0.08 : rain ? 0.035 : 0)
        + (0.028 + 0.14 * wind) * lag - 0.10 * interest + 0.08 * dip;
      const size = (sprouting ? lerp(0.35, 0.78, shoot) : 1) * (left ? 1 : 0.96)
        * (1 - 0.13 * wilt);

      c.save();
      c.translate(x, y);
      c.scale(side, 1);
      c.rotate(angle);
      c.scale(size, size * (left ? 1 : 0.90));
      const blade = path(`
        M -5 3 C 11 -6 20 -27 42 -31 C 57 -34 72 -28 81 -32
        Q 86 -35 84 -29 C 81 -13 68 4 51 11
        C 30 18 9 12 -5 6 Q -7 5 -5 3 Z
      `);
      paint(blade, linear(33, -31, 47, 17, [
        [0, green(left ? "#bad981" : "#a4c77a")],
        [0.31, green("#83b85e")], [0.61, green("#5a9b56")], [1, green("#3e7249")]
      ]));
      c.save();
      c.clip(blade);
      paint(path(`
        M -5 5 C 24 3 52 -7 81 -31 C 80 -14 68 5 50 13
        C 29 24 7 15 -5 5 Z
      `), linear(39, -6, 46, 17, [
        [0, green("#437c49") + "22"], [1, green("#345436") + "8c"]
      ]));
      paint(path("M 4 5 C 27 2 55 -7 75 -24"), null, green("#cde48d") + "a6", 2.5);
      paint(path("M 18 -12 C 28 -24 40 -28 51 -28"), null, green("#edebb2") + "a8", 2.25);
      paint(path("M 27 12 C 43 15 56 7 65 1"), null, green("#aed087") + "92", 1.85);
      if (rain) {
        const cycle = ((beat * 23 / tau + (left ? 0.1 : 0.53)) % 1 + 1) % 1;
        bead(52 - 32 * cycle, -10 + 13 * cycle, left ? 1 : 0.68, -0.56,
          ease(0, 0.15, cycle) * (1 - ease(0.78, 1, cycle)));
      }
      if (snow) {
        snowcap(path(`
          M 20 -18 C 27 -28 37 -33 49 -32 Q 56 -33 62 -29
          Q 64 -23 56 -24 Q 51 -20 45 -23 Q 39 -19 32 -21 Q 22 -15 20 -18 Z
        `), -33, -17);
      }
      c.restore();
      paint(blade, null, green("#324e33"), 4.3);
      c.restore();
    }

    if (sprouting && phase < 0.64) {
      drawRoots(1, 1 - ease(0.08, 0.64, phase), 1);
    }

    leaf(1);
    const stem = path(`
      M ${base[0] - baseWidth} ${base[1]}
      C ${lower[0] - baseWidth} ${lower[1]} ${upper[0] - neckWidth} ${upper[1]} ${neck[0] - neckWidth} ${neck[1]}
      Q ${neck[0]} ${neck[1] - 6} ${neck[0] + neckWidth} ${neck[1]}
      C ${upper[0] + neckWidth} ${upper[1]} ${lower[0] + baseWidth - 1} ${lower[1]} ${base[0] + baseWidth} ${base[1]}
      C ${base[0] + baseWidth - 1} 223 ${base[0] - baseWidth + 1} 223 ${base[0] - baseWidth} ${base[1]} Z
    `);
    paint(stem, linear(111, 153, 146 + 13 * wilt, 162, [
      [0, green("#a5cc6e")], [0.39, green("#79a95b")], [0.77, green("#51814a")], [1, green("#41613e")]
    ]), green("#324830"), 4.1);
    paint(path(`
      M ${base[0] - baseWidth + 4} 212
      C ${lower[0] - baseWidth + 4} 184 ${upper[0] - neckWidth + 3} ${upper[1]} ${neck[0] - neckWidth + 3} ${neck[1] + 3}
    `), null, green("#d1de8e") + "a2", sprouting ? 1.55 : 2.15);
    leaf(-1);

    function headFrame() {
      c.translate(hx, hy);
      c.rotate(headAngle);
      c.scale(1, headDepth);
    }

    c.save();
    headFrame();
    if (sprouting) {
      const size = lerp(0.67, 1.18, shoot);
      c.scale(size, size);
      const bud = path(`
        M -17 2 C -20 -9 -15 -23 -5 -28 C 3 -34 10 -25 14 -18
        C 20 -8 20 1 14 8 C 8 16 -12 14 -17 2 Z
      `);
      paint(bud, radial(-5, -21, 35, [
        [0, pink("#ffd0aa")], [0.47, mix(green("#a9c875"), pink("#ea8b86"), shoot)], [1, pink("#ad5260")]
      ]), pink("#733e4c"), 3.8);
      paint(path("M -10 -14 Q -7 -23 -1 -25"), null, pink("#ffedd0") + "b8", 2.2);
      const sepals = path(`
        M -19 -10 C -8 -9 -5 -4 0 2 C 5 -6 11 -8 19 -10
        C 21 4 14 13 5 16 C -8 20 -20 8 -19 -10 Z
      `);
      paint(sepals, linear(-11, -9, 10, 15, [
        [0, green("#b5d67b")], [0.57, green("#75aa5e")], [1, green("#476d42")]
      ]), green("#364f35"), 3.7);
      c.restore();
      c.restore();
      return;
    }

    const calyx = path(`
      M -28 6 C -20 5 -17 10 -12 12 C -10 8 -8 6 -6 5
      C 0 8 3 11 7 13 C 15 8 23 7 29 5
      C 28 19 19 28 7 31 C -9 34 -25 24 -28 6 Z
    `);
    paint(calyx, linear(-14, 9, 14, 31, [
      [0, green("#b2cb71")], [0.58, green("#7fa158")], [1, green("#456440")]
    ]), green("#384c31"), 4.2);
    c.restore();

    const petal = path(`
      M 10 -8 C 23 -12 37 -21 54 -22 C 69 -24 79 -16 80 -4
      C 83 7 76 19 65 22 C 50 27 29 18 12 10 C 5 7 5 -5 10 -8 Z
    `);
    const petalFold = path(`
      M 10 5 C 26 10 44 20 61 18 C 70 17 77 10 81 1
      L 86 27 L 38 30 L 9 13 Z
    `);
    const blossomLengths = [1.00, 0.96, 1.02, 0.93, 0.98, 1.00, 0.97, 0.95];
    const blossomAngles = [-0.055, 0.023, -0.041, 0.020, -0.026, 0.047, 0.006, 0.024];
    const releaseAt = [0.41, 0.16, 0.48, 0.03, 0.28, 0.49, 0.11, 0.35];

    for (const i of [0, 1, 7, 2, 6, 3, 5, 4]) {
      const loose = falling ? clamp((phase - releaseAt[i]) / 0.43) : 0;
      if (loose >= 1) continue;

      const bearing = -Math.PI / 2 + i * tau / 8 + blossomAngles[i];
      const flutter = Math.sin(35 * beat - i * 0.62);
      const flare = blooming ? Math.sin(Math.PI * ease(0.025 * i, 0.65 + 0.027 * i, phase)) : 0;
      const spread = flowering ? 0.33 + 0.67 * ease(0.022 * i, 0.65 + 0.025 * i, phase) : 1;
      const angle = bearing + Math.cos(bearing) * (0.41 * wilt + 0.13 * dip)
        + flutter * (0.012 + 0.045 * wind) - 0.045 * flare;
      const reach = blossomLengths[i] * (0.37 + 0.63 * spread + 0.029 * flare
        - 0.10 * night - 0.036 * cold - 0.028 * dip - 0.26 * wilt
        - (snow ? 0.045 : rain ? 0.022 : 0) + 0.008 * (growth - 0.65) + 0.009 * wind * flutter);
      const breadth = (0.62 + 0.38 * spread) * (1 - 0.22 * wilt - 0.08 * night) + 0.018 * flare;
      const light = 0.5 + 0.5 * Math.cos(angle + headAngle + 2.28);
      const driftSide = Math.cos(bearing) < 0 ? -1 : 1;

      c.save();
      if (loose > 0) {
        const px = Math.cos(angle) * reach * 49;
        const py = Math.sin(angle) * reach * 49 * headDepth;
        const startX = hx + Math.cos(headAngle) * px - Math.sin(headAngle) * py;
        const startY = hy + Math.sin(headAngle) * px + Math.cos(headAngle) * py;
        const endX = clamp(startX + driftSide * (20 + 9 * (i % 3)) + 18 * wind, 52, 204);
        const endY = 207 - (i % 3) * 4;
        const drift = Math.sin(tau * loose + i) * Math.sin(Math.PI * loose);
        c.translate((endX - startX) * ease(0, 1, loose) + (4 + 7 * wind) * drift,
          (endY - startY) * Math.pow(loose, 1.45) - 4 * Math.sin(Math.PI * loose));
        c.globalAlpha *= 1 - ease(0.72, 1, loose);
      }
      headFrame();
      c.rotate(angle);
      c.scale(reach, breadth);
      if (loose > 0) {
        c.translate(49, 0);
        c.rotate(driftSide * (2.55 + 0.17 * (i % 4)) * ease(0, 1, loose));
        c.scale(1 - 0.23 * loose, 1 - 0.34 * loose + 0.10 * Math.sin(tau * loose));
        c.translate(-49, 0);
      }

      const blush = pink(mix("#eb777e", "#fb9a88", light));
      const rim = pink(mix("#ffae9d", sun ? "#ffe4bc" : "#ffd3bc", light));
      paint(petal, linear(12, 10, 77, -10, [
        [0, pink("#a84a63")], [0.29, pink("#d65c71")], [0.60, blush], [0.87, rim], [1, blush]
      ]));
      c.save();
      c.clip(petal);
      paint(petal, radial(56 + 7 * light, -9, 31, [
        [0, rim + (sun ? "96" : "78")], [0.65, rim + "3d"], [1, rim + "00"]
      ]));
      paint(petalFold, linear(49, 10, 53, 24, [
        [0, "#b6506800"], [1, pink("#ad4b67") + "a0"]
      ]));
      paint(path("M 39 -15 C 53 -21 67 -20 74 -11"), null, pink("#ffe8cc") + (rain ? "d5" : "a8"), 2.55);
      paint(path("M 52 20 C 60 21 69 17 73 13"), null, pink("#ffb9ad") + "a5", 1.9);
      if (snow && (i === 0 || i === 7)) {
        snowcap(path(`
          M 48 -19 C 57 -24 68 -22 74 -16 Q 79 -11 74 -8
          C 69 -7 68 -12 63 -12 Q 57 -10 54 -14 Q 47 -15 48 -19 Z
        `), -23, -8);
      }
      if (rain && (i === 1 || i === 6)) {
        bead(57 + 3 * flutter, -5, i === 1 ? 0.83 : 0.58, -angle, 0.95);
      }
      c.restore();
      paint(petal, null, pink(mix("#78374c", "#985057", light)), 4.35);
      c.restore();
    }

    c.save();
    headFrame();
    const diskSize = (0.76 + 0.24 * opening) * (1 - 0.10 * wilt - (falling ? 0.09 * phase : 0));
    c.scale(diskSize, diskSize);
    const disk = path(`
      M -34 -5 C -33 -20 -18 -28 0 -28 C 19 -29 34 -19 35 -4
      C 37 13 25 26 5 28 C -15 30 -34 21 -35 7 Q -36 0 -34 -5 Z
    `);
    paint(disk, linear(-17, -19, 18, 27, [
      [0, gold("#ffdf7b")], [0.53, gold("#e5a746")], [0.82, gold("#bd763a")], [1, gold("#aa6136")]
    ]), gold("#79472a"), 4.6);
    const face = path(`
      M -32 -6 C -31 -19 -17 -26 0 -26 C 17 -27 31 -18 33 -6
      C 34 8 23 19 5 21 C -14 23 -30 16 -32 5 Q -33 0 -32 -6 Z
    `);
    paint(face, radial(-10, -15, 50, [
      [0, gold("#fff0a3")], [0.42, gold("#ffdc68")], [0.75, gold("#f0b747")], [1, gold("#d89035")]
    ]), gold("#b87735"), 2.35);
    paint(path("M -27 -8 C -22 -18 -11 -22 -2 -22"), null, gold("#fff4c5") + "d4", 2.7);
    paint(path("M 13 23 Q 23 20 28 13"), null, gold("#ffd181") + "b3", 2);

    const fruited = stage === "fruit" || stage === "wilt" || falling;
    if (fruited) {
      c.save();
      c.clip(face);
      oval(6, 2, 19, 14, -0.18, radial(7, 3, 19, [
        [0, gold("#a35d2c") + "94"], [0.67, gold("#bc772d") + "70"], [1, gold("#bc772d") + "00"]
      ]));
      c.translate(3, 0);
      c.rotate(-0.07 + 0.07 * turn);
      const ripeness = stage === "fruit" ? lerp(0.82, 1, ease(0, 0.8, phase)) : 1;
      c.scale(ripeness, ripeness);
      const husk = path(`
        M -12 5 C -17 -2 -10 -12 4 -19 Q 13 -23 16 -16
        C 20 -7 13 6 5 10 C -2 14 -9 11 -12 5 Z
      `);
      paint(husk, linear(-9, -12, 12, 9, [
        [0, gold("#ffe195")], [0.44, gold("#f7b551")], [0.76, gold("#df8139")], [1, gold("#b86530")]
      ]), gold("#884a2a"), 3.1);
      const aperture = lerp(1.8, 6.1, clamp(0.24 + 0.60 * interest + 0.18 * dip - 0.23 * night + (sun ? 0.10 : 0)));
      const seam = path(`
        M -8 6 C -4 0 3 -9 12 -16
        C 9 -8 ${5 + aperture} 0 ${-1 + aperture} 5 Q -3 9 -8 6 Z
      `);
      paint(seam, linear(-3, 3, 10, -12, [
        [0, gold("#a9522b")], [0.51, gold("#bd6a2b")], [1, gold("#8b4a28")]
      ]));
      oval(2.4 + aperture * 0.26, -3, 1.1 + aperture * 0.23, 4.6, 0.73,
        radial(2 + aperture * 0.26, -4, 6, [
          [0, night ? "#ffe3a4" : "#fff2b3"], [0.55, gold("#ffce63")], [1, gold("#db8836")]
        ]));
      paint(path("M -10 0 C -8 -7 -2 -12 5 -15"), null, gold("#fff0b5") + "b8", 2.2);
      c.restore();
    } else {
      paint(path("M -10 3 C -10 -5 -1 -10 8 -7 C 15 -4 13 5 6 8 C -1 11 -9 9 -10 3 Z"),
        radial(-3, -5, 21, [[0, gold("#ffe991")], [1, gold("#e6a339")]]), gold("#d39839"), 1.9);
      paint(path("M -5 0 Q -2 -5 3 -5"), null, gold("#fff2b7"), 1.9);
    }
    c.restore();
    c.restore();
  }
});
