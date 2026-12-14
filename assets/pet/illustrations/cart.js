Kaka.define({
  name: "丰收货车",
  type: "object",
  use: "harvest",

  draw(c, env = {}, r = {}, a) {
    const tau = 2 * Math.PI;
    const clamp = (n) => Math.max(0, Math.min(1, n));
    const time = Number.isFinite(r.time) ? Math.max(0, r.time) : 0;
    const t = time % 1200;
    const rain = Boolean(env.rain || env.sky === "rain");
    const snow = Boolean(env.snow || env.sky === "snow");
    const night = Boolean(env.night);
    const sun = !rain && !snow && !night && (env.sun || env.sky === "sun" || !env.sky);
    const wind = Number.isFinite(env.wind) ? clamp(env.wind) : 0;
    const stageWear = r.stage === "worn" ? 0.79 : r.stage === "used" ? 0.29 : 0;
    const wear = Math.max(stageWear, Number.isFinite(r.wear) ? clamp(r.wear) : 0);
    const shade = night ? 0.29 : rain ? 0.12 : snow ? 0.06 : sun ? 0 : 0.065;
    const shine = sun ? 0.94 : rain ? 0.8 : night ? 0.52 : 0.65;

    const target = r.action === "use" ? 1 : 0;
    const roadSpeed = snow ? 0.78 : rain ? 0.89 : 1;
    let drive = target;
    let roll = target * ((t * tau * 0.94 * roadSpeed) % tau);
    let pulse = (t * tau * 1.5 * roadSpeed) % tau;

    if (a && a.state) {
      let motion = a.state.harvestTruck;
      if (!motion || time < motion.time || time - motion.time > 0.45) {
        motion = { time, drive, roll, pulse };
        a.state.harvestTruck = motion;
      } else {
        const dt = Math.min(0.08, time - motion.time);
        const next = target + (motion.drive - target) * Math.exp(-dt * (target ? 8 : 6));
        const step = dt * roadSpeed * (next + motion.drive) / 2;
        motion.drive = Math.abs(next - target) < 0.001 ? target : next;
        motion.roll = (motion.roll + step * tau * 0.94) % tau;
        motion.pulse = (motion.pulse + step * tau * 1.5) % tau;
        motion.time = time;
      }
      ({ drive, roll, pulse } = motion);
    }

    const heave = drive * (3.8 * Math.sin(pulse) + 0.75 * Math.sin(2 * pulse - 0.6));
    const pitch = drive * (0.024 * Math.sin(pulse - 0.9) + 0.005 * Math.sin(2 * pulse));
    const sinPitch = Math.sin(pitch);
    const cosPitch = Math.cos(pitch);

    function color(hex, opacity = 1, luminous = 0) {
      const rgb = Number.parseInt(hex.slice(1), 16);
      const dim = shade * (1 - luminous);
      const red = Math.round(((rgb >> 16) & 255) * (1 - dim) + 55 * dim);
      const green = Math.round(((rgb >> 8) & 255) * (1 - dim) + 41 * dim);
      const blue = Math.round((rgb & 255) * (1 - dim) + 54 * dim);
      return `rgba(${red},${green},${blue},${opacity})`;
    }

    function stops(gradient, values, luminous = 0) {
      for (const [position, hex, opacity = 1] of values) {
        gradient.addColorStop(position, color(hex, opacity, luminous));
      }
      return gradient;
    }

    function linear(x1, y1, x2, y2, values, luminous = 0) {
      return stops(c.createLinearGradient(x1, y1, x2, y2), values, luminous);
    }

    function radial(x, y, radius, values, luminous = 0) {
      return stops(c.createRadialGradient(x, y, 0, x, y, radius), values, luminous);
    }

    function path(d) {
      return typeof d === "string" ? new Path2D(d) : d;
    }

    function paint(d, fill, edge, width = 2.5) {
      const shape = path(d);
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

    function line(d, edge, width) {
      paint(d, null, edge, width);
    }

    function oval(x, y, rx, ry, fill, edge, width) {
      const shape = new Path2D();
      shape.ellipse(x, y, rx, ry, 0, 0, tau);
      paint(shape, fill, edge, width);
    }

    function clipped(shape, draw) {
      c.save();
      c.clip(path(shape));
      draw();
      c.restore();
    }

    function at(x, y, angle, draw) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      draw();
      c.restore();
    }

    function onChassis(draw) {
      at(128, 179 + heave, pitch, () => {
        c.translate(-128, -179);
        draw();
      });
    }

    function wheel(x, angle) {
      at(x, 194.8, 0, () => {
        paint(`M-25 -11 C-23 -22 -15 -28 -6 -29 L4 -31
          C20 -34 32 -23 34 -8 C36 9 29 21 18 24 L7 25
          C-6 28 -19 22 -25 11 Q-29 0 -25 -11 Z`,
        linear(-13, -28, 24, 26, [
          [0, "#98776A"], [0.29, "#644840"], [0.72, "#392A2C"], [1, "#624349"]
        ]), color("#342429"), 4.1);
        line("M25 -20 C31 -15 33 -7 32 1 Q31 8 28 12", color("#AD8278", 0.58), 2);

        oval(0, 0, 26.1, 27.1, radial(-10, -16, 48, [
          [0, "#866357"], [0.46, "#573B36"], [0.79, "#35272A"], [1, "#573A42"]
        ]), color("#302226"), 3.9);
        line("M-23 3 C-24 -9 -17 -21 -5 -24 Q0 -25 5 -24",
          color("#C29682", 0.54), 1.9);
        line("M8 23 Q19 19 22 10", color("#AB7D79", 0.48), 1.8);

        oval(0, 0, 16.4, 17.3, linear(-12, -14, 11, 19, [
          [0, "#FFF0C9"], [0.48, "#E8B77D"], [0.8, "#A96A45"], [1, "#D5A47A"]
        ]), color("#52342C"), 2.6);
        oval(0, 0, 12.4, 13.2, linear(-8, -11, 6, 14, [
          [0, "#C89460"], [0.55, "#F0C48F"], [1, "#D49A67"]
        ]), color("#9C613F"), 1.35);
        line("M-13 -4 Q-11 -12 -4 -14", color("#FFF5D9", 0.72), 1.65);

        c.save();
        c.scale(0.95, 1);
        c.rotate(angle);
        for (let i = 0; i < 3; i++) {
          paint(`M-0.8 -12 C2.7 -12.6 4.4 -9.6 2.4 -7.2
            C1.3 -5.7 -0.1 -4.8 -1.1 -5.5 C-4.1 -7.4 -4 -11.2 -0.8 -12 Z`,
          color("#784831"), color("#A36B45"), 0.95);
          c.rotate(tau / 3);
        }
        c.restore();
        oval(0, 0, 4.15, 4.45, linear(-2, -4, 2, 5, [
          [0, "#FCA26B"], [0.53, "#DD5B3C"], [1, "#A73D31"]
        ]), color("#874531"), 1.55);
      });
    }

    function damper(topX, topY, axleX, axleY) {
      const dx = topX - 128;
      const dy = topY - 179;
      const x = 128 + dx * cosPitch - dy * sinPitch;
      const y = 179 + heave + dx * sinPitch + dy * cosPitch;
      const collarX = axleX + (x - axleX) * 0.45;
      const collarY = axleY + (y - axleY) * 0.45;
      line(`M${x} ${y} L${axleX} ${axleY}`, color("#492D2C"), 8);
      line(`M${x} ${y} L${axleX} ${axleY}`, color("#D09A70"), 3.2);
      line(`M${collarX} ${collarY} L${axleX} ${axleY}`, color("#8C5D48"), 5.5);
      oval(axleX, axleY, 2.05, 2.05, color("#DBAA82"));
    }

    function bed() {
      paint(`M21 148 Q21 141 29 135 L43 124 Q48 120 56 120
        L117 125 Q127 125 128 132 L115 153 L33 156 Q23 155 21 148 Z`,
      linear(36, 120, 51, 153, [
        [0, "#FFB380"], [0.38, "#EB754A"], [1, "#AC4233"]
      ]), color("#74382D"), 4);
      paint(`M27 144 L47 129 Q51 126 57 127 L116 132
        L105 150 L34 151 Q27 150 27 144 Z`,
      linear(48, 125, 56, 151, [[0, "#733829"], [1, "#A54B36"]]),
      color("#91432F"), 2.25);
      line("M32 136 L46 126 Q50 123 57 124 L81 126", color("#FFD1A4", 0.71), 2);
      if (snow) {
        paint(`M25 139 Q26 135 32 132 L44 123 Q50 119 56 121
          L66 122 Q72 124 67 127 Q63 129 57 126 Q52 126 49 129
          Q45 132 41 131 Q38 132 33 137 Q28 142 25 139 Z`,
        linear(36, 120, 38, 138, [[0, "#FFFCF3"], [1, "#CFBEC5"]]));
      }
    }

    function waterBead(x, y, size) {
      at(x, y, -0.21, () => {
        c.scale(size, size);
        paint(`M0 -4 C1.5 -2.1 3.1 -0.6 3 1.1
          C2.8 4.3 -3 4.2 -3 1.3 C-3 -0.2 -1.1 -2.6 0 -4 Z`,
        linear(-2, -3, 2, 4, [
          [0, "#FFF3DC", 0.7], [0.48, "#F3D4B1", 0.1], [1, "#77504D", 0.48]
        ]), color("#6F514A", 0.24), 0.7);
        line("M-1.7 0.9 Q-1.9 -0.4 -0.7 -1.5", color("#FFF8E9", 0.8), 0.8);
      });
    }

    function glass(shape, front) {
      paint(shape, linear(133, 93, 170, 140, [
        [0, "#FBE3BC"], [0.34, "#DCAB7A"], [0.74, "#B17853"], [1, "#E8B587"]
      ]));
      clipped(shape, () => {
        if (front) {
          line("M183 130 Q180 121 188 117 Q196 112 201 118",
            color("#593628", 0.62), 3.5);
          paint("M176 133 Q185 125 195 124 L212 114 L214 134 L186 141 Z",
            color("#86533C", 0.64));
        } else {
          paint(`M119 134 L124 118 Q125 113 132 113 L139 114
            Q144 114 145 120 L148 136 Z`, color("#8B583D", 0.72));
          line("M126 117 Q130 114 137 116", color("#F7CA97", 0.39), 2.2);
          line("M153 129 L161 121 Q164 119 168 119", color("#71452F", 0.6), 3);
        }

        paint(shape, linear(139, 93, 165, 138, [
          [0, "#FFF5DF", 0.55], [0.56, "#FFD5A0", 0.23], [1, "#F4B988", 0.16]
        ]));
        paint(front ? "M169 94 L178 90 L198 130 L191 135 Z"
          : "M116 99 L130 96 L156 136 L143 139 Z",
        linear(133, 99, 167, 136, [
          [0, "#FFFBEC", shine * 0.69], [1, "#FFF2D2", shine * 0.15]
        ]));
        if (front) {
          const sweep = rain ? 1.57 * (0.5 - 0.5 * Math.cos(tau * 0.72 * t)) : 0;
          at(191, 129, sweep - 0.13, () => {
            line("M0 0 L-7 -6 L-11 -13", color("#614235", 0.88), 2.15);
            line("M-8 -8 L-13 -16", color("#50372F", 0.93), 2.8);
          });
        }
        if (rain) {
          const slide = (t * 0.76 + (front ? 0.3 : 0)) % 1;
          waterBead(front ? 193 + 4 * slide : 146 + 4 * slide,
            (front ? 94 : 101) + 25 * slide, 0.63);
          waterBead(front ? 198 : 134, front ? 113 : 108, 0.49);
        }
      });
      line(shape, color("#784B37"), 2.55);
    }

    function cab() {
      paint(`M110 151 L111 93 Q113 85 125 81 L178 73
        Q190 71 195 80 L212 114 Q219 125 215 135 L198 153
        L171 161 L120 158 Q110 158 110 151 Z`,
      linear(117, 88, 176, 159, [
        [0, "#FFAE79"], [0.35, "#F38152"], [0.75, "#D65538"], [1, "#A63C30"]
      ]), color("#79382D"), 4.15);

      glass(path(`M123 101 Q125 98 132 99 L151 101 Q157 101 161 107
        L173 128 Q178 136 168 135 L126 131 Q120 130 120 125
        L121 106 Q121 103 123 101 Z`), false);
      glass(path(`M168 99 Q179 95 189 88 Q192 86 195 92 L207 114
        Q211 120 205 124 L187 134 Q182 137 179 131 L166 106 Q163 101 168 99 Z`), true);

      const roof = path(`M109 92 C110 86 116 82 126 78 L150 69
        C161 64 178 65 188 70 C194 73 197 77 194 81
        C191 86 182 89 173 93 L163 97 Q158 100 152 99 L117 98 Q108 98 109 92 Z`);
      paint(roof, linear(130, 71, 151, 104, [
        [0, "#FFFAE5"], [0.49, "#F9E8CA"], [0.81, "#E0BF9E"], [1, "#BB8F7C"]
      ]));
      clipped(roof, () => {
        paint(`M107 91 Q129 90 151 94 Q159 95 168 91 L188 82
          Q194 79 196 74 L199 86 L171 100 L152 103 L106 100 Z`,
        linear(151, 89, 156, 102, [[0, "#F3DFC0"], [1, "#C69C85"]]));
        line("M118 86 C131 80 144 75 156 72 Q169 69 181 73",
          color("#FFFEF0", shine * (1 - 0.42 * wear)), 2.6);
        if (rain) {
          waterBead(138, 80, 0.81);
          waterBead(162, 74, 0.57);
          waterBead(174, 82, 0.52);
        }
        if (snow) {
          paint(`M109 88 C115 83 119 86 125 81 Q133 76 141 75
            Q148 69 158 69 Q172 66 184 70 Q190 73 184 76
            Q178 79 173 79 Q166 84 161 82 Q156 81 151 85
            Q146 89 141 87 Q135 91 129 89 Q122 92 118 90 Q111 93 109 88 Z`,
          linear(146, 68, 153, 93, [
            [0, "#FFFFFF"], [0.58, "#F7F4EE"], [1, "#CBC0C9"]
          ]));
        }
      });
      line(roof, color("#795647"), 4.05);
    }

    function apple(x, y, size, offset, red, leaf) {
      const flutter = drive * Math.sin(pulse - offset);
      at(x + flutter * 1.05, y + drive * 1.65 * Math.sin(pulse - offset - 0.7),
        0.105 * flutter, () => {
          c.scale(size, size);
          const fruit = path(`M-1 -9 C-6 -13 -13 -12 -15 -5
            C-18 3 -12 12 -7 14 C-3 16 0 13 3 14
            C9 17 15 9 16 1 C17 -7 11 -13 5 -11 C2 -10 1 -8 -1 -9 Z`);
          paint(fruit, radial(-7.4, -7.5, 32, [
            [0, "#FF9B70"], [0.35, red], [0.7, "#C32B32"], [1, "#8B2938"]
          ]), color("#7B2D2A"), 2.75);
          clipped(fruit, () => {
            paint(`M-12 -3 C-11 -7 -7 -9 -4 -8 C-2 -7 -3 -5 -5 -5
              Q-8 -4 -9 0 Q-10 2 -12 1 Q-13 0 -12 -3 Z`,
            color("#FFE0B5", shine * 0.73));
            line("M4 11 Q10 11 13 4", color("#FF8974", 0.46), 1.75);
            if (rain && leaf) waterBead(-8, 2, 0.5);
          });
          line("M-4 -8 Q0 -6 4 -9", color("#A63A32"), 1.85);
          line("M0 -8 Q-1 -13 2 -18", color("#604128"), 2.6);
          line("M1 -14 L2 -17", color("#B08448"), 1.05);

          if (leaf) {
            const rustle = (0.1 + 0.28 * wind) * Math.sin(tau * 1.15 * t + 0.4);
            at(1, -15, rustle + 0.2 * flutter + (snow ? 0.18 : 0), () => {
              paint(`M0 0 C3 -7 10 -10 17 -7 C15 -1 9 4 0 0 Z`,
              linear(5, -8, 11, 2, [
                [0, "#C0D677"], [0.48, "#85A64D"], [1, "#4D7339"]
              ]), color("#4A632D"), 2);
              line("M2 0 Q8 -4 13 -5", color("#D5E5A1", 0.61), 1.25);
            });
          }
        });
    }

    function crate() {
      at(76, 148 + drive * 1.1 * Math.sin(pulse - 1.05),
        drive * 0.017 * Math.sin(pulse - 1.65), () => {
          c.translate(-76, -148);
          paint(`M35 124 Q34 121 39 117 L51 110 Q55 107 61 108
            L109 113 Q117 114 117 119 L111 139 L97 151 L41 145 Z`,
          linear(41, 108, 47, 145, [
            [0, "#FFD995"], [0.42, "#D99A4A"], [1, "#99582C"]
          ]), color("#84502E"), 3.65);
          paint("M42 122 L54 115 Q58 113 63 114 L109 119 L96 133 L46 128 Z",
            color("#8E572E"), color("#AB6D35"), 1.7);

          apple(95, 114, 0.88, 1.25, "#EC533B", false);
          apple(47, 115, 0.94, 1.1, "#F26243", false);
          apple(71, 110.5, 1.14, 1.75, "#F34E3F", true);

          const board = path(`M36 123 Q38 121 44 122 L92 127 Q97 128 101 125
            L113 116 Q117 114 117 120 L115 138 Q115 143 110 147
            L98 157 Q95 159 88 158 L43 153 Q38 152 37 147 L34 128 Q33 124 36 123 Z`);
          paint(board, linear(45, 122, 68, 155, [
            [0, "#FFDA87"], [0.46, "#EDB756"], [0.83, "#CF8E3A"], [1, "#AF6B32"]
          ]));
          clipped(board, () => {
            paint("M96 128 L119 112 L120 142 L95 161 Z",
              linear(96, 123, 114, 153, [
                [0, "#ECC275"], [0.55, "#C98A41"], [1, "#A56337"]
              ]));
            line("M40 124 Q60 125 89 129 Q95 130 100 127 L112 119",
              color("#FFE6A5", 0.8 - 0.23 * wear), 2.25);
            line("M96 131 L94 147", color("#A76B36", 0.66), 2.1);
            paint(`M58 130 Q64 129 75 131 Q80 132 79 136
              Q78 140 72 139 L59 138 Q54 138 54 134 Q54 131 58 130 Z`,
            linear(63, 130, 63, 140, [[0, "#724026"], [1, "#AA6B36"]]),
            color("#B47A3B"), 1.65);
            line("M58 139 L73 141 Q77 141 79 138", color("#FFD98B", 0.73), 1.7);
          });
          line(board, color("#84502E"), 3.6);
        });
    }

    function headlight(shape, x, y, radius) {
      paint(shape, radial(x - 1, y - 1, radius, night ? [
        [0, "#FFFDED"], [0.42, "#FFF3C5"], [0.78, "#FFD278"], [1, "#DB8543"]
      ] : [
        [0, "#FFF8DF"], [0.42, "#F7E1B4"], [0.78, "#D9B88C"], [1, "#AD8069"]
      ], night ? 1 : 0), color("#834837"), 2.55);
      clipped(shape, () => {
        line(`M${x - 4} ${y} Q${x - 2} ${y - 4} ${x + 3} ${y - 4}`,
          color("#FFFBE8", night ? 0.94 : 0.77, night ? 1 : 0), 1.9);
      });
    }

    function body() {
      const shell = path(`M22 147 Q24 141 33 141 L106 147 Q114 148 120 144
        C137 137 164 143 182 139 C193 135 202 128 211 125
        Q223 121 230 128 Q238 136 237 149 L236 162 Q235 170 226 176
        L211 185 C207 173 197 163 184 162 C165 160 151 172 147 190
        L91 190 C89 178 80 167 67 165 C48 161 31 170 27 188
        Q19 187 19 177 L18 158 Q18 152 22 147 Z`);
      const redEdge = color("#74342B");
      paint(shell, linear(99, 140, 106, 197, [
        [0, wear > 0.6 ? "#F38B58" : "#FF9861"],
        [0.35, "#E96A43"], [0.7, "#CF4E34"], [1, "#A83A30"]
      ]));

      clipped(shell, () => {
        paint(`M188 145 C202 141 225 129 238 132 L243 164 L219 186
          L210 191 C207 177 201 168 195 161 Q191 155 188 145 Z`,
        linear(201, 138, 226, 181, [
          [0, "#F38E59"], [0.55, "#D35D3C"], [1, "#AC4437"]
        ]));
        paint(`M160 139 Q174 142 183 138 L208 124 Q222 119 231 129
          Q236 133 235 138 C225 140 212 147 199 154
          Q192 151 187 145 Z`,
        linear(195, 122, 202, 153, [
          [0, "#FFC494"], [0.46, "#F99C67"], [1, "#E67549"]
        ]));
        line("M181 142 Q193 139 209 129 Q220 124 225 128",
          color("#FFD4A8", shine * 0.81), 2.4);
        line("M197 154 Q212 146 225 141 Q230 138 234 138",
          color("#AB472F", 0.72), 2.2);

        paint(`M20 146 Q25 140 34 142 L107 148 Q113 149 121 144
          L119 152 Q113 157 106 156 L31 150 Q24 150 20 153 Z`,
        linear(57, 143, 56, 155, [
          [0, "#FFB784"], [0.47, "#F28B5D"], [1, "#C35237"]
        ]));
        line("M27 145 Q30 144 35 145 L103 150",
          color("#FFD2A4", shine * (1 - wear * 0.4)), 2);
        line("M32 173 C43 160 61 158 75 164 Q84 168 89 175",
          color("#FFA478", 0.83), 2.35);
        line("M153 171 C163 158 185 154 199 164",
          color("#FFAD7D", 0.82), 2.35);
        line("M94 185 Q119 186 144 185", color("#F48A71", 0.63), 2.25);

        line("M116 146 L116 171 Q116 180 126 181 L144 182 M174 143 Q178 149 178 154",
          color("#A94231", 0.86), 2.25);
        line("M126 149 L137 150", color("#873B2D"), 4.2);
        line("M126 147.6 L137 148.6", color("#FFBE91", 0.9), 2.05);

        paint(`M19 154 Q22 151 27 153 L27 162 Q26 166 21 165 L18 164 Z`,
          linear(18, 153, 28, 166, [[0, "#FC9A79"], [0.46, "#DD5340"], [1, "#A33232"]]),
          color("#983B30"), 2.35);

        paint(`M211 173 Q222 169 232 161 Q236 158 235 163
          Q234 169 226 174 L214 181 Q210 183 208 179 Q206 176 211 173 Z`,
        linear(218, 165, 223, 179, [
          [0, "#EDBE99"], [0.4, "#D39676"], [1, "#9F5F52"]
        ]), color("#884337"), 2.45);
        line("M212 174 Q224 168 232 163", color("#FBD1AE", 0.8), 1.7);

        if (wear > 0.2) {
          line("M96 155 L103 156 M122 176 L128 177 M229 171 L231 169",
            color("#FFBC91", 0.53 * wear), 1.85);
        }
        if (wear > 0.65) {
          line("M97 157 L101 157.7 M131 177.5 L133 178",
            color("#9C4B39", 0.55 * wear), 1.2);
        }
        if (rain) {
          waterBead(99, 161, 0.57);
          waterBead(212, 135, 0.48);
          line("M34 146 L61 148", color("#FFE0BE", 0.61), 1.4);
        }
        if (night) {
          oval(215, 153, 28, 25, radial(214, 153, 25, [
            [0, "#FFE5A4", 0.5], [0.51, "#FFCD83", 0.21], [1, "#FFA35F", 0]
          ], 1));
        }
      });

      headlight(`M204 153 Q208 149 215 148 Q220 147 221 152
        Q223 158 217 161 L211 164 Q205 167 203 160 Q201 156 204 153 Z`, 211, 155, 12);
      headlight(`M225 143 Q228 140 232 140 Q235 141 234 147
        Q233 151 229 153 Q225 154 224 151 Q222 147 225 143 Z`, 229, 146, 8);
      line(shell, redEdge, 4.25);
      line("M20.5 159 L21.4 176 Q21.6 181 24 182",
        color("#F49E7B", 0.65), 1.75);
    }

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";

    onChassis(() => {
      paint(`M39 175 Q54 174 68 176 L199 177 Q210 178 212 186
        L205 196 L82 200 L44 198 Q35 196 39 175 Z`,
      linear(85, 176, 89, 200, [
        [0, "#8A5140"], [0.61, "#513130"], [1, "#69413D"]
      ]), color("#4A2D2C"), 3.8);
      line("M100 195 Q119 196 136 194", color("#B27C62", 0.61), 1.9);
    });

    wheel(57, roll + 0.47);
    wheel(178.5, roll - 0.28);
    damper(100, 179, 88.5, 198);
    damper(138, 179, 149.5, 198);

    onChassis(() => {
      bed();
      cab();
      crate();
      body();
    });

    c.restore();
  }
});
