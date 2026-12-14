Kaka.define({
  type: "plant",
  name: "花丛",
  use: "plant",

  draw: (() => {
    const TAU = Math.PI * 2;
    const sector = TAU / 5;
    const paths = new Map();

    const flowers = [
      {
        stem: [129, 220, 115, 177, 140, 91, 120, 51],
        size: 1.03, plane: 0.87, roll: -0.12, turn: -0.12, lean: -1,
        lobes: [1.06, 0.96, 1.02, 0.94, 1.01],
        colors: ["#fff0fa", "#eab2e9", "#c984cf", "#ac62ae", "#733b72", "#bf8a98"],
        release: 0.23, petal: 3, landing: [94, 213]
      },
      {
        stem: [142, 219, 157, 182, 153, 120, 187, 92],
        size: 0.89, plane: 0.79, roll: 0.19, turn: 0.14, lean: 1,
        lobes: [0.94, 1.04, 0.99, 1.02, 0.96],
        colors: ["#fffef1", "#fff1d9", "#e8d0b8", "#c79b91", "#896457", "#c6a683"],
        release: 0.38, petal: 1, landing: [193, 211]
      },
      {
        stem: [114, 219, 99, 201, 103, 149, 64, 111],
        size: 0.95, plane: 0.82, roll: -0.21, turn: 0.06, lean: -1,
        lobes: [0.96, 1.05, 0.93, 1.02, 1.04],
        colors: ["#fff0ce", "#ffd09f", "#f6a16f", "#d27555", "#93503e", "#cf936e"],
        release: 0.09, petal: 4, landing: [52, 211]
      }
    ];

    const leaves = [
      { stem: 0, at: 0.36, angle: -2.54, length: 63, width: 0.74, front: false },
      { stem: 2, at: 0.52, angle: -2.66, length: 49, width: 0.60, front: false },
      { stem: 1, at: 0.45, angle: -0.42, length: 65, width: 0.76, front: false },
      { stem: 1, at: 0.20, angle: -0.36, length: 73, width: 0.83, front: true },
      { stem: 2, at: 0.23, angle: -2.90, length: 76, width: 0.97, front: true },
      { stem: 0, at: 0.13, angle: -0.23, length: 84, width: 1.02, front: true }
    ];

    const clamp = (value, low = 0, high = 1) => Math.max(low, Math.min(high, value));
    const finite = (value, fallback = 0) => Number.isFinite(value) ? value : fallback;
    const lerp = (from, to, amount) => from + (to - from) * amount;

    function ease(from, to, value) {
      const u = clamp((value - from) / (to - from));
      return u * u * (3 - 2 * u);
    }

    function mix(from, to, amount) {
      const a = parseInt(from.slice(1), 16);
      const b = parseInt(to.slice(1), 16);
      const channel = shift => Math.round(lerp((a >> shift) & 255, (b >> shift) & 255, clamp(amount)));
      return "#" + ((channel(16) << 16) | (channel(8) << 8) | channel(0)).toString(16).padStart(6, "0");
    }

    function path(source) {
      let result = paths.get(source);
      if (!result) {
        result = new Path2D(source);
        paths.set(source, result);
      }
      return result;
    }

    function linear(c, x1, y1, x2, y2, stops) {
      const gradient = c.createLinearGradient(x1, y1, x2, y2);
      for (const [offset, color] of stops) gradient.addColorStop(offset, color);
      return gradient;
    }

    function fill(c, shape, paint) {
      c.fillStyle = paint;
      c.fill(shape);
    }

    function stroke(c, shape, paint, width) {
      c.strokeStyle = paint;
      c.lineWidth = width;
      c.stroke(shape);
    }

    function oval(c, x, y, rx, ry, paint, edge, width = 1) {
      const shape = new Path2D();
      shape.ellipse(x, y, rx, ry, 0, 0, TAU);
      fill(c, shape, paint);
      if (edge) stroke(c, shape, edge, width);
    }

    function rotatePoint(x, y, angle) {
      const co = Math.cos(angle);
      const si = Math.sin(angle);
      return { x: x * co - y * si, y: x * si + y * co };
    }

    function pointOn(curve, t) {
      const s = 1 - t;
      const a = s * s * s;
      const b = 3 * s * s * t;
      const d = 3 * s * t * t;
      const e = t * t * t;
      return {
        x: a * curve[0] + b * curve[2] + d * curve[4] + e * curve[6],
        y: a * curve[1] + b * curve[3] + d * curve[5] + e * curve[7]
      };
    }

    function ribbon(curve, base, tip, offsetBase = 0, offsetTip = 0) {
      const [x0, y0, x1, y1, x2, y2, x3, y3] = curve;
      const shape = new Path2D();
      const left0 = offsetBase - base;
      const left3 = offsetTip - tip;
      const right0 = offsetBase + base;
      const right3 = offsetTip + tip;
      shape.moveTo(x0 + left0, y0);
      shape.bezierCurveTo(x1 + lerp(left0, left3, 0.33), y1,
        x2 + lerp(left0, left3, 0.67), y2, x3 + left3, y3);
      shape.quadraticCurveTo(x3 + offsetTip, y3 - tip * 0.65, x3 + right3, y3);
      shape.bezierCurveTo(x2 + lerp(right0, right3, 0.67), y2,
        x1 + lerp(right0, right3, 0.33), y1, x0 + right0, y0);
      shape.quadraticCurveTo(x0 + offsetBase, y0 + base * 0.55, x0 + left0, y0);
      shape.closePath();
      return shape;
    }

    function drawStem(c, curve, base, tip, green, weight) {
      const shape = ribbon(curve, base, tip);
      fill(c, shape, linear(c, curve[6] - 16, curve[7], curve[0] + 13, curve[1], [
        [0, green.lit], [0.31, green.face], [0.75, green.dark], [1, green.shade]
      ]));
      stroke(c, shape, green.ink, weight);
      fill(c, ribbon(curve, base * 0.22, tip * 0.20, -base * 0.44, -tip * 0.38),
        linear(c, 0, curve[7], 0, curve[1], [
          [0, green.rim], [0.65, green.face], [1, green.dark]
        ]));
    }

    function drawRoots(c, phase, opacity, light) {
      if (opacity <= 0) return;
      c.save();
      c.globalAlpha *= opacity;
      c.translate(128, 196);
      c.scale(0.77 + 0.23 * phase, 1);
      const ink = mix("#81593f", "#513f38", light);
      const root = path(`M -4 -3
        C -5 5 -12 8 -21 12 C -29 16 -30 21 -29 24
        C -26 21 -24 19 -18 17 C -10 14 -4 11 0 8
        C 0 15 3 20 8 26 C 9 27 11 27 11 25
        C 7 17 8 12 7 7 C 14 9 18 17 25 20
        Q 28 21 29 19 C 22 15 21 6 12 1 C 7 -2 3 -5 -4 -3 Z`);
      fill(c, root, linear(c, -9, -2, 12, 26, [
        [0, "#e4bc88"], [0.48, "#bb8e60"], [1, "#a17158"]
      ]));
      stroke(c, root, ink, 2.2);
      stroke(c, path("M -3 3 C -9 10 -21 11 -25 18"), "#f4d6a1", 1.45);
      c.restore();
    }

    function drawHusk(c, phase, opacity, light, time) {
      if (opacity <= 0) return;
      c.save();
      c.globalAlpha *= opacity;
      c.translate(128, 194);
      c.rotate(-0.28 - 0.13 * phase + 0.018 * Math.sin(time * 2));
      const shape = path(`M -19 2 C -19 -7 -10 -13 2 -12
        C 12 -12 19 -7 19 0 C 19 7 10 12 -2 12
        C -12 12 -18 8 -19 2 Z`);
      fill(c, shape, linear(c, -12, -10, 11, 12, [
        [0, mix("#f6d8a2", "#a98867", light)],
        [0.48, mix("#cd9d69", "#8a6559", light)],
        [1, "#9b6955"]
      ]));
      stroke(c, shape, "#71493e", 3);
      stroke(c, path("M -14 3 C -6 4 2 1 6 -3 Q 10 -6 15 -6"), "#8d5b47", 2.25);
      stroke(c, path("M -13 -4 Q -8 -9 -1 -9"), "#ffe5b7", 1.8);
      c.restore();
    }

    function bead(c, x, y, size) {
      const glass = c.createRadialGradient(x - size * 0.31, y - size * 0.48, 0, x, y, size);
      glass.addColorStop(0, "rgba(254,255,246,0.94)");
      glass.addColorStop(0.36, "rgba(207,243,222,0.42)");
      glass.addColorStop(0.72, "rgba(118,207,194,0.27)");
      glass.addColorStop(1, "rgba(47,117,106,0.55)");
      oval(c, x, y, size, size * 0.77, glass, "rgba(233,255,233,0.52)", 0.9);
    }

    function drawLeaf(c, leaf, index, stem, frame) {
      if (stem.alpha <= 0) return;
      const green = frame.green;
      const point = pointOn(stem.curve, leaf.at);
      const side = Math.cos(leaf.angle) < 0 ? -1 : 1;
      const hinge = frame.droop * 0.16 + frame.snow * 0.13 + frame.rain * 0.07;
      const flutter = Math.sin(frame.time * 2.55 - index * 0.93) * (0.035 + 0.10 * frame.wind);
      const scale = frame.leafSize * (0.90 + 0.10 * frame.growth);

      c.save();
      c.globalAlpha *= stem.alpha;
      c.translate(point.x, point.y);
      c.rotate(leaf.angle + side * hinge + flutter + stem.nod * 0.29);
      c.scale(leaf.length * scale / 82, side * leaf.width * scale);
      const blade = path(`M 0 0 C 12 -13 25 -24 43 -24
        C 58 -25 72 -20 81 -15 Q 84 -14 82 -11
        C 75 -1 67 9 53 14 C 33 22 13 13 0 0 Z`);
      const fold = path(`M 1 0 C 26 2 53 -5 83 -14
        C 76 -1 67 10 53 15 C 32 23 13 14 1 0 Z`);
      const contact = path("M -3 0 Q 6 -7 19 -6 Q 13 3 20 9 Q 7 8 -3 0 Z");
      fill(c, blade, linear(c, 14, -24, 54, 17, [
        [0, leaf.front ? green.lit : green.rim],
        [0.43, green.face], [0.80, green.dark], [1, green.shade]
      ]));
      c.save();
      c.clip(blade);
      fill(c, fold, linear(c, 22, -7, 54, 19, [
        [0, green.dark], [0.64, green.shade], [1, green.reflection]
      ]));
      fill(c, contact, linear(c, 0, 0, 21, -2, [[0, green.ink], [1, "rgba(43,60,36,0)"]]));
      stroke(c, path("M 9 -1 C 28 0 52 -6 70 -11"),
        linear(c, 9, 0, 70, -11, [[0, green.shade], [0.46, green.rim], [1, green.face]]), 2.1);
      stroke(c, path("M 20 -15 C 29 -20 42 -22 52 -21"),
        "rgba(248,255,214,0.57)", 1.7);
      if (frame.snow && (index === 0 || index === 3 || index === 4)) {
        fill(c, path(`M 15 -18 C 26 -24 40 -25 55 -24
          Q 61 -23 63 -20 C 57 -18 52 -19 47 -17
          Q 42 -13 37 -16 C 31 -18 25 -12 21 -14 Z`),
          linear(c, 30, -23, 35, -13, [[0, frame.snowLight], [1, "#b0c9ba"]]));
      }
      if (frame.rain && (index === 0 || index === 3 || index === 5)) {
        const travel = 1.8 * Math.sin(frame.time * 1.9 + index);
        bead(c, 51 + travel, -12, 4.0);
        if (index === 5) bead(c, 61 + travel, -10, 2.2);
      }
      c.restore();
      stroke(c, blade, green.ink, 4);
      stroke(c, path("M 34 15 Q 51 16 63 8"), green.reflection, 1.45);
      c.restore();
    }

    function petalColors(flower, frame) {
      return flower.colors.map((color, index) => {
        const dry = mix(color, flower.colors[5], frame.dry * (index === 4 ? 0.09 : 0.43));
        return mix(dry, "#51404e", frame.light * (index === 4 ? 0.33 : 0.82));
      });
    }

    function drawCalyx(c, green, colors, amount, dry) {
      const neck = path(`M -12 -4 Q -18 0 -10 9 Q -6 13 -1 15
        Q 3 16 6 11 Q 15 8 14 0 Q 9 3 7 -4
        Q 3 -1 0 -6 Q -5 -1 -12 -4 Z`);
      fill(c, neck, linear(c, -10, -5, 10, 14, [
        [0, green.rim], [0.43, green.face], [1, green.shade]
      ]));
      stroke(c, neck, green.ink, 3.0);
      stroke(c, path("M -8 3 Q -5 7 -1 8"), green.rim, 1.55);

      if (amount > 0) {
        c.save();
        c.globalAlpha *= amount;
        const bud = path(`M -2 7 C -11 8 -16 0 -15 -8
          C -14 -17 -6 -20 0 -25 Q 3 -27 6 -23
          C 14 -17 17 -9 14 -1 C 12 6 5 9 -2 7 Z`);
        fill(c, bud, linear(c, -11, -21, 11, 8, [
          [0, mix(green.lit, colors[0], dry)],
          [0.48, mix(green.face, colors[1], dry)],
          [1, mix(green.shade, colors[3], dry)]
        ]));
        stroke(c, bud, mix(green.ink, colors[4], dry), 3.2);
        stroke(c, path("M -2 5 C 5 0 8 -10 4 -19"), mix(green.dark, colors[3], dry), 1.9);
        stroke(c, path("M -10 -9 Q -9 -15 -4 -18"), mix(green.rim, colors[0], dry), 1.8);
        c.restore();
      }
    }

    function seam(point) {
      return { x: point.x * 0.53 - point.y * 0.105, y: point.y * 0.53 + point.x * 0.105 };
    }

    function makeLobes(flower, time, wind, flex) {
      return flower.lobes.map((length, index) => {
        const angle = flower.turn + index * sector;
        const tip = 37 * length + (0.48 + wind * 0.95) * Math.sin(time * 2.4 - index * 0.9) + flex;
        const from = rotatePoint(0, -23.8, angle - sector * 0.5);
        const to = rotatePoint(0, -23.8, angle + sector * 0.5);
        const a = rotatePoint(-21.8, -24.3, angle);
        const b = rotatePoint(-18, -tip + 0.8, angle);
        const top = rotatePoint(-1.1, -tip, angle);
        const d = rotatePoint(16, -tip - 2.5, angle);
        const e = rotatePoint(23, -25.9, angle);
        const outer = shape => {
          shape.bezierCurveTo(a.x, a.y, b.x, b.y, top.x, top.y);
          shape.bezierCurveTo(d.x, d.y, e.x, e.y, to.x, to.y);
        };
        const end = seam(to);
        const start = seam(from);
        const face = new Path2D();
        face.moveTo(from.x, from.y);
        outer(face);
        face.quadraticCurveTo(end.x, end.y, 0, 0);
        face.quadraticCurveTo(start.x, start.y, from.x, from.y);
        face.closePath();
        return { angle, from, to, top, outer, face, tip };
      });
    }

    function outline(lobes, missing) {
      const shape = new Path2D();
      const first = (missing + 1) % lobes.length;
      const start = lobes[first].from;
      if (missing < 0) {
        shape.moveTo(start.x, start.y);
      } else {
        const joint = seam(start);
        shape.moveTo(0, 0);
        shape.quadraticCurveTo(joint.x, joint.y, start.x, start.y);
      }
      const count = lobes.length - (missing >= 0 ? 1 : 0);
      for (let i = 0; i < count; i++) lobes[(first + i) % lobes.length].outer(shape);
      if (missing >= 0) {
        const end = seam(lobes[(first + count - 1) % lobes.length].to);
        shape.quadraticCurveTo(end.x, end.y, 0, 0);
      }
      shape.closePath();
      return shape;
    }

    function drawHeart(c, colors, frame) {
      const contact = c.createRadialGradient(0, 3, 4, 1, 4, 17);
      contact.addColorStop(0, colors[4]);
      contact.addColorStop(1, "rgba(108,57,77,0)");
      oval(c, 1, 4, 17, 14, contact);
      oval(c, 0, 2.7, 12.3, 10.0, linear(c, -8, -5, 9, 11, [
        [0, "#f5c85d"], [0.52, "#d39636"], [1, "#ad692b"]
      ]), mix("#8a522d", colors[4], 0.34), 2.1);

      const gold = c.createRadialGradient(-4, -5, 0, 1, 0, 15);
      gold.addColorStop(0, frame.night ? "#fff2a7" : "#fff6be");
      gold.addColorStop(0.45, "#ffdf62");
      gold.addColorStop(0.82, "#f2b741");
      gold.addColorStop(1, "#d48d34");
      oval(c, -0.8, -0.6, 11.5, 8.7, gold, "#cf963c", 1.45);
      oval(c, -4.2, -2.2, 1.65, 1.25, "rgba(192,122,38,0.38)");
      oval(c, 0.5, -3.7, 1.55, 1.2, "rgba(192,122,38,0.33)");
      oval(c, 4.2, 0.3, 1.7, 1.25, "rgba(192,122,38,0.38)");
      stroke(c, path("M -8 -3 Q -6 -6 -2 -6.3"), "rgba(255,255,227,0.92)", 1.45);
    }

    function drawCorolla(c, head, lobes, missing, frame) {
      const colors = head.colors;
      const shape = outline(lobes, missing);
      c.save();
      c.translate(1.45, 3.35);
      fill(c, shape, linear(c, -33, -34, 30, 38, [
        [0, colors[1]], [0.48, colors[3]], [0.82, colors[4]],
        [1, mix(colors[3], colors[1], 0.48)]
      ]));
      stroke(c, shape, colors[4], 4.05);
      c.restore();

      fill(c, shape, colors[2]);
      c.save();
      c.clip(shape);
      for (let i = 0; i < lobes.length; i++) {
        if (i === missing) continue;
        const lobe = lobes[i];
        const light = clamp(0.52 + 0.31 * (Math.cos(lobe.angle) - Math.sin(lobe.angle)));
        fill(c, lobe.face, linear(c, lobe.top.x - 4, lobe.top.y - 3, 1, 4, [
          [0, mix(colors[1], colors[0], light * 0.88)],
          [0.25, mix(colors[2], colors[1], 0.50 + 0.42 * light)],
          [0.67, mix(colors[3], colors[2], 0.49 + 0.32 * light)],
          [1, mix(colors[3], colors[4], 0.11)]
        ]));
        const joint = seam(lobe.from);
        const crease = new Path2D();
        crease.moveTo(lobe.from.x, lobe.from.y);
        crease.quadraticCurveTo(joint.x, joint.y, 0, 0);
        stroke(c, crease, linear(c, lobe.from.x, lobe.from.y, 0, 0, [
          [0, "rgba(115,58,83,0.27)"], [0.58, "rgba(115,58,83,0.12)"],
          [1, "rgba(115,58,83,0)"]
        ]), 1.6);
        if (light > 0.55) {
          const shine = new Path2D();
          const start = rotatePoint(-13, -lobe.tip + 9, lobe.angle);
          const control = rotatePoint(-9, -lobe.tip + 2, lobe.angle);
          const end = rotatePoint(1, -lobe.tip + 4.3, lobe.angle);
          shine.moveTo(start.x, start.y);
          shine.quadraticCurveTo(control.x, control.y, end.x, end.y);
          stroke(c, shine, "rgba(255,255,238,0.70)", 1.65);
        }
      }

      if (frame.snow && head.index !== 2) {
        fill(c, path(`M -29 -31 C -23 -40 -7 -43 8 -40
          Q 15 -37 14 -33 Q 10 -29 5 -32
          Q -2 -35 -9 -30 C -16 -26 -20 -32 -29 -27 Z`),
          linear(c, -9, -37, -6, -27, [[0, frame.snowLight], [1, "#c9dcd1"]]));
      }
      if (frame.rain) {
        bead(c, -13 + 1.5 * Math.sin(frame.time * 2 + head.index), -22, 3.6);
      }
      if (frame.night) {
        const amber = c.createRadialGradient(0, 0, 6, 0, 0, 25);
        amber.addColorStop(0, "rgba(255,199,97,0.46)");
        amber.addColorStop(1, "rgba(255,199,97,0)");
        oval(c, 0, 0, 25, 25, amber);
      }
      c.restore();
      stroke(c, shape, mix(colors[4], colors[3], 0.25), 2.75);
      drawHeart(c, colors, frame);
    }

    function drawFlower(c, head, frame, fallen) {
      if (head.alpha <= 0) return;
      const flower = flowers[head.index];
      const isFalling = frame.stage === "fall";
      const fallProgress = isFalling ? frame.phase - flower.release : -1;
      const folding = ease(0.11, 0.61, fallProgress);
      const fading = 1 - ease(0.36, 0.62, fallProgress);
      const open = clamp(frame.open + head.bloom - frame.night * 0.075 - frame.rain * 0.04, 0, 1.09);
      const reveal = ease(0.08, 0.48, open);

      c.save();
      c.globalAlpha *= head.alpha;
      c.translate(head.x, head.y);
      c.rotate(head.roll);
      c.save();
      c.scale(head.size, head.size);
      drawCalyx(c, frame.green, head.colors, 1 - reveal, frame.budColor);
      c.restore();

      if (reveal > 0 && fading > 0) {
        const lobes = makeLobes(flower, frame.time, frame.wind, head.bloom * 4);
        const missing = fallProgress >= 0 ? flower.petal : -1;
        const radius = lerp(0.53, 1, clamp(open)) * (1 - folding * 0.53);
        const plane = head.plane * (0.76 + 0.24 * clamp(open)) * (1 - folding * 0.24);
        c.save();
        c.globalAlpha *= reveal * fading;
        c.scale(head.size * radius, head.size * radius * plane);
        drawCorolla(c, head, lobes, missing, frame);
        c.restore();
      }

      if (fallProgress >= 0) {
        const lobe = makeLobes(flower, frame.time, frame.wind, 0)[flower.petal];
        fallen.push({ head, flower, lobe, progress: clamp(fallProgress / 0.47) });
      }
      c.restore();
    }

    function drawFallenPetal(c, item) {
      const { head, flower, lobe, progress } = item;
      const colors = head.colors;
      const glide = ease(0, 1, progress);
      const arc = Math.sin(Math.PI * progress);
      const pivot = rotatePoint(0, -23, lobe.angle);
      const start = rotatePoint(pivot.x * head.size, pivot.y * head.size * head.plane, head.roll);
      const x = lerp(head.x + start.x, flower.landing[0], glide) + 12 * arc * Math.sin(progress * 7 + head.index);
      const y = lerp(head.y + start.y, flower.landing[1], glide) - 5 * arc;
      const scale = head.size * lerp(1, 0.67, glide);
      c.save();
      c.translate(x, y);
      c.rotate(head.roll + flower.lean * 1.53 * glide + 0.44 * arc);
      c.scale(scale, scale * lerp(head.plane, 0.43, glide));
      c.translate(-pivot.x, -pivot.y);
      fill(c, lobe.face, linear(c, lobe.top.x - 4, lobe.top.y - 4, 1, 1, [
        [0, colors[0]], [0.37, colors[1]], [0.79, colors[2]], [1, colors[3]]
      ]));
      stroke(c, lobe.face, colors[4], 3.15);
      c.restore();
    }

    function drawSeed(c, x, y, size, angle, alpha) {
      c.save();
      c.globalAlpha *= alpha;
      c.translate(x, y);
      c.rotate(angle);
      c.scale(size, size);
      oval(c, 0, 0, 4.3, 5.8, linear(c, -3, -5, 3, 5, [
        [0, "#f2c477"], [0.5, "#ce9454"], [1, "#976145"]
      ]), "#764934", 1.4);
      stroke(c, path("M -2 -2.7 Q -1.5 -4.1 0 -4.2"), "#ffdfa0", 1.05);
      c.restore();
    }

    function drawPod(c, index, stems, frame, seeds) {
      if (frame.pods <= 0) return;
      const green = frame.green;
      const anchor = pointOn(stems[index].curve, index === 0 ? 0.51 : 0.49);
      const x = anchor.x + (index === 0 ? -12 : -11) * frame.pods;
      const y = anchor.y - (index === 0 ? 15 : 12) * frame.pods;
      const beat = frame.dropClock - index * 0.20;
      const natural = frame.stage === "fall" ? ease(0.10 + index * 0.10, 0.47 + index * 0.10, frame.phase) : 0;
      const snap = ease(0.18, 0.54, beat) * (1 - ease(1.25, 2.05, beat));
      const opening = Math.max(natural * 0.89, snap);
      const roll = (index === 0 ? -0.38 : 0.30) + stems[index].nod * 0.7 - snap * 0.14;
      const size = (index === 0 ? 1 : 0.86) * lerp(0.42, 1, frame.pods);
      const flight = frame.stage === "fall" ?
        (frame.phase - 0.43 - 0.12 * index) / 0.38 : (beat - 0.57) / 0.82;

      c.save();
      c.globalAlpha *= ease(0, 0.4, frame.pods);
      drawStem(c, [anchor.x, anchor.y, anchor.x - 6, anchor.y - 1, x + 2, y + 7, x, y],
        2.85, 1.65, green, 2.2);
      c.translate(x, y);
      c.rotate(roll);
      c.scale(size, size);
      const pod = path(`M -1 2 C -9 0 -13 -12 -11 -21
        C -10 -28 -3 -32 1 -36 Q 3 -38 5 -34
        C 8 -28 13 -22 12 -13 C 12 -5 7 3 -1 2 Z`);
      const podPaint = linear(c, -10, -27, 12, -5, [
        [0, mix("#e1cf87", green.lit, 0.35)],
        [0.36, mix("#b5bc66", green.face, 0.3)],
        [0.71, mix("#8a9b4e", green.dark, 0.23)],
        [1, mix("#917e4d", green.shade, 0.32)]
      ]);
      fill(c, pod, podPaint);
      stroke(c, pod, mix(green.ink, "#6d5939", 0.42), 3.35);

      if (opening > 0.025) {
        c.save();
        c.globalAlpha *= ease(0.025, 0.25, opening);
        const pocket = path("M 0 -2 C -8 -7 -10 -17 -7 -24 Q -4 -30 2 -33 C 4 -23 8 -12 0 -2 Z");
        fill(c, pocket, linear(c, -7, -23, 6, -9, [
          [0, "#997146"], [0.51, "#b08d54"], [1, "#dfbb79"]
        ]));
        if (flight <= 0 || (frame.stage !== "fall" && beat > 2.1)) {
          drawSeed(c, -1.6, -20.5, 0.86, -0.28, 1);
        }
        drawSeed(c, -1.1, -9.8, 0.74, 0.18, 1);
        c.restore();

        c.save();
        c.rotate(opening * 0.84);
        const valve = path(`M 0 1 C 6 -10 5 -25 2 -35
          Q 3 -37 5 -33 C 11 -25 15 -17 11 -8 Q 8 1 0 1 Z`);
        fill(c, valve, podPaint);
        stroke(c, valve, "#6b693f", 2.4);
        stroke(c, path("M 4 -29 Q 10 -19 8 -13"), "#d5d594", 1.45);
        c.restore();
      } else {
        stroke(c, path("M 1 -1 C 6 -10 7 -22 3 -31"), "#778647", 2.1);
        stroke(c, path("M -8 -18 Q -8 -25 -2 -29"), "#e5e6aa", 1.7);
      }
      if (frame.rain && opening < 0.1 && index === 1) bead(c, -5, -16, 2.55);
      c.restore();

      if (flight > 0 && (flight < 1.24 || frame.stage === "fall")) {
        const u = clamp(flight);
        const start = rotatePoint(-2 * size, -21 * size, roll);
        seeds.push({
          x: lerp(x + start.x, index === 0 ? 105 : 167, ease(0, 1, u)) +
            (index === 0 ? -1 : 1) * 20 * Math.sin(Math.PI * u),
          y: lerp(y + start.y, 216 - 2 * index, u * u * (2 - u)) - 11 * Math.sin(Math.PI * u),
          size: lerp(0.87, 0.66, u),
          angle: roll + (index === 0 ? -1 : 1) * 2.5 * u,
          alpha: frame.stage === "fall" ? 1 : 1 - ease(0.99, 1.24, flight)
        });
      }
    }

    function draw(c, env = {}, r = {}, a) {
      const stage = r.stage || "fruit";
      const action = r.action || "idle";
      const phase = clamp(finite(r.phase, 1));
      const rawTime = finite(r.time);
      const time = rawTime % 3600;
      const growth = clamp(finite(r.growth, 1));
      const wind = clamp(finite(env.wind, 0.14));
      const night = Number(Boolean(env.night));
      const snow = Number(Boolean(env.snow || env.sky === "snow"));
      const rain = Number(!snow && Boolean(env.rain || env.sky === "rain"));
      const light = night * 0.40 + snow * 0.09 + rain * 0.13 + Number(env.sky === "cloud") * 0.06;
      const root = stage === "root";
      const sprout = stage === "sprout";
      const flowering = stage === "flower";
      const falling = stage === "fall";
      const wilting = stage === "wilt";
      const early = root || sprout;
      const droop = falling ? 1 : wilting ? lerp(0.27, 1, ease(0, 1, phase)) : 0;
      const dry = clamp(droop + finite(r.wear) * 0.17);
      const rise = root ? lerp(0.23, 0.30, phase) :
        sprout ? lerp(0.30, 0.68, ease(0, 1, phase)) :
        flowering ? lerp(0.68, 1, ease(0, 0.57, phase)) : 1;
      const spread = root ? lerp(0.34, 0.39, phase) :
        sprout ? lerp(0.39, 0.75, ease(0, 1, phase)) :
        flowering ? lerp(0.75, 1, ease(0, 0.59, phase)) : 1;
      const open = root ? 0 : sprout ? 0.12 * ease(0.56, 1, phase) :
        flowering ? lerp(0.12, 1, ease(0, 0.69, phase)) : 1 - droop * 0.23;
      const pods = stage === "fruit" ? lerp(0.62, 1, ease(0, 0.68, phase)) :
        wilting || falling ? 1 : 0;
      const rootAlpha = root ? 1 : sprout ? 1 - ease(0, 0.55, phase) : 0;
      const state = a && a.state;
      let elapsed = Math.max(0, time);
      if (state && typeof state === "object") {
        if (state.flowerAction !== action || !Number.isFinite(state.flowerActionStart) || rawTime < state.flowerActionStart) {
          state.flowerAction = action;
          state.flowerActionStart = rawTime;
        }
        elapsed = Math.max(0, finite(rawTime - state.flowerActionStart));
      }
      const bloomClock = action === "bloom" ? elapsed % 2.9 : -1;
      const dropClock = action === "drop" ? elapsed % 2.75 : -1;
      const looking = env.kakaPresent ?
        clamp(finite(env.kakaDx) / 95, -1, 1) * (1 - ease(45, 145, finite(env.kakaDistance, 145))) : 0;
      const gust = (1.7 + 7.4 * wind) *
        (0.69 * Math.sin(time * 1.81) + 0.31 * Math.sin(time * 3.68 + 0.56));
      const tintGreen = color => mix(mix(color, "#a69457", dry * 0.19), "#2f3d34", light * 0.67);
      const green = {
        ink: tintGreen("#344a32"), lit: tintGreen("#b7d087"),
        face: tintGreen("#7fa858"), dark: tintGreen("#547c49"),
        shade: tintGreen("#3f6140"), rim: tintGreen("#d2e6a4"),
        reflection: tintGreen("#8daa73")
      };
      const frame = {
        time, phase, stage, growth, wind, night, snow, rain, light, droop, dry,
        green, open, pods, dropClock,
        budColor: root ? 0.05 : sprout ? lerp(0.05, 0.93, ease(0.18, 1, phase)) : 0.93,
        leafSize: root ? lerp(0.21, 0.30, phase) :
          sprout ? lerp(0.30, 0.73, ease(0, 1, phase)) :
          flowering ? lerp(0.73, 1, ease(0, 0.60, phase)) : 1 - droop * 0.13,
        snowLight: night ? "#dce5d9" : "#fffef1"
      };

      const stems = flowers.map((flower, index) => {
        const q = bloomClock - index * 0.14;
        const gather = ease(0, 0.29, q) * (1 - ease(0.29, 0.61, q));
        const unfold = ease(0.30, 0.68, q) * (1 - ease(0.88, 1.74, q));
        const bloom = -0.30 * gather + 0.16 * unfold;
        const recoil = ease(0.47, 0.57, dropClock) * (1 - ease(0.60, 1.18, dropClock));
        const bend = gust + 4.6 * looking + 2.35 * Math.sin(time * 2.1 - index * 1.39) +
          flower.lean * (droop * (index === 0 ? 13 : 9) + rain * 3 + snow * 4 + recoil * 5);
        const sag = droop * (index === 0 ? 32 : 24) + rain * 6 + snow * 9 + night * 3;
        const curve = flower.stem.map((value, i) => {
          const depth = (i >> 1) / 3;
          return i % 2 === 0 ?
            128 + (value - 128) * spread + bend * depth * depth * rise :
            220 + (value - 220) * rise + (sag + 4 * gather - 2.1 * unfold) * depth * depth * rise;
        });
        const alpha = index === 0 || !early ? 1 : sprout ? ease(0.02, 0.37, phase) : 0;
        return { curve, alpha, nod: bend * 0.012 + flower.lean * droop * 0.18, bloom };
      });

      const fallen = [];
      const seeds = [];
      c.save();
      c.lineCap = "round";
      c.lineJoin = "round";

      drawRoots(c, root ? phase : 1, rootAlpha, light);
      for (let i = 0; i < leaves.length; i++) {
        const leaf = leaves[i];
        if (!leaf.front && (!root || i === 0)) drawLeaf(c, leaf, i, stems[leaf.stem], frame);
      }

      for (const index of [1, 2, 0]) {
        const stem = stems[index];
        if (stem.alpha <= 0) continue;
        c.save();
        c.globalAlpha *= stem.alpha;
        const thickness = lerp(0.56, 1, rise);
        drawStem(c, stem.curve, 4.9 * thickness, 3.45 * thickness, green, 3.0 * thickness);
        c.restore();
      }

      drawHusk(c, root ? phase : 1, rootAlpha, light, time);
      drawPod(c, 0, stems, frame, seeds);
      drawPod(c, 1, stems, frame, seeds);

      for (let i = 0; i < leaves.length; i++) {
        const leaf = leaves[i];
        if (leaf.front && !root) {
          c.save();
          if (sprout && i === 5) c.globalAlpha *= ease(0, 0.23, phase);
          drawLeaf(c, leaf, i, stems[leaf.stem], frame);
          c.restore();
        }
      }

      for (const index of [1, 0, 2]) {
        const flower = flowers[index];
        const stem = stems[index];
        const size = flower.size * lerp(0.40, 1, rise) * lerp(0.96, 1, growth);
        const roll = flower.roll + stem.nod + flower.lean * (droop * 0.29 + night * 0.06) -
          stem.bloom * 0.24 + (env.hover ? 0.032 * Math.sin(time * 3 - index) : 0);
        drawFlower(c, {
          index, size, roll, bloom: stem.bloom * (early ? 0.32 : 1),
          x: stem.curve[6], y: stem.curve[7], alpha: stem.alpha,
          plane: flower.plane - rain * 0.055 - snow * 0.075 - droop * 0.14 + stem.bloom * 0.23,
          colors: petalColors(flower, frame)
        }, frame, fallen);
      }

      for (const petal of fallen) drawFallenPetal(c, petal);
      for (const seed of seeds) drawSeed(c, seed.x, seed.y, seed.size, seed.angle, seed.alpha);
      c.restore();
    }

    return draw;
  })()
});
