Kaka.define({
  name: "田间帐篷",
  type: "object",
  use: "harvest",

  draw(c, env, r, a) {
    const clamp = x => Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : 0;
    const lerp = (x, y, u) => x + (y - x) * u;
    const smooth = (lo, hi, x) => {
      const u = clamp((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };

    const time = Number.isFinite(r.time) ? r.time : 0;
    const cycle = ((time % 8) + 8) % 8 / 8;
    const beat = cycle * Math.PI * 2;
    const night = !!env.night;
    const snow = !!env.snow || env.sky === "snow";
    const rain = !!env.rain || env.sky === "rain";
    const wind = clamp(env.wind);
    const phase = Math.max(clamp(r.phase), clamp(r.wear));
    const wear = r.stage === "worn" ? 0.72 + phase * 0.28
      : r.stage === "used" ? 0.24 + phase * 0.32
        : 0.06 + clamp(r.wear) * 0.08;

    const target = r.action === "use" ? 1 : 0;
    let activity = target;
    if (a && a.state) {
      const last = a.state.fieldTent;
      if (last && last.stage === r.stage) {
        const dt = time - last.time;
        if (dt > 0 && dt < 0.2) {
          activity = lerp(last.activity, target, 1 - Math.exp(-dt * (target ? 7 : 9)));
        } else if (dt === 0 && last.target === target) {
          activity = last.activity;
        }
      }
      a.state.fieldTent = { time, stage: r.stage, activity, target };
    }

    const sailWind = (0.22 + 0.78 * wind) * (snow ? 0.44 : 1);
    const gust = 0.68 * Math.sin(2 * beat - 0.55) + 0.32 * Math.sin(3 * beat + 0.9);
    const ridgeX = 92 + gust * sailWind * 1.7;
    const ridgeY = 57 + (snow ? 2.4 : 0) + Math.sin(2 * beat) * sailWind * 0.9;
    const rearY = 41 + (snow ? 1.7 : 0);
    const eave = 3.2 * sailWind * Math.sin(2 * beat - 1.1);
    const lift = clamp(0.13 + activity * (rain ? 0.64 : 0.77)
      + sailWind * (0.035 + activity * 0.085) * gust);
    const lampPower = lerp(night ? 0.29 : 0.055, 0.98, smooth(0.19, 0.83, activity))
      * (0.975 + 0.025 * Math.sin(3 * beat - 0.8));

    function mix(first, second, amount) {
      const from = parseInt(first.slice(1), 16);
      const to = parseInt(second.slice(1), 16);
      const u = clamp(amount);
      const red = Math.round(lerp(from >> 16, to >> 16, u));
      const green = Math.round(lerp((from >> 8) & 255, (to >> 8) & 255, u));
      const blue = Math.round(lerp(from & 255, to & 255, u));
      return `rgb(${red}, ${green}, ${blue})`;
    }

    function tone(hex) {
      if (night) return mix(hex, "#513844", rain ? 0.43 : 0.35);
      if (rain) return mix(hex, "#826158", 0.16);
      if (env.sky === "cloud") return mix(hex, "#aa9084", 0.10);
      return hex;
    }

    function linear(x0, y0, x1, y1, colors) {
      const gradient = c.createLinearGradient(x0, y0, x1, y1);
      colors.forEach((color, i) => gradient.addColorStop(i / (colors.length - 1), color));
      return gradient;
    }

    function paint(shape, fill, stroke, width = 2.4) {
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

    function line(shape, stroke, width) {
      paint(shape, null, stroke, width);
    }

    function oval(x, y, rx, ry, fill, stroke, width = 2, rotation = 0) {
      const path = new Path2D();
      path.ellipse(x, y, rx, ry, rotation, 0, Math.PI * 2);
      paint(path, fill, stroke, width);
    }

    function clipped(path, draw) {
      c.save();
      c.clip(path);
      draw();
      c.restore();
    }

    function alpha(opacity, draw) {
      c.save();
      c.globalAlpha *= clamp(opacity);
      draw();
      c.restore();
    }

    const canvasEdge = tone("#693528");
    const bindingEdge = tone("#78452e");
    const bagEdge = tone("#474d34");

    c.save();
    c.lineCap = "round";
    c.lineJoin = "round";
    c.setLineDash([]);

    paint(`
      M 34 185
      C 65 185 116 198 151 200
      L 222 170
      Q 231 174 229 183
      C 226 190 175 212 154 220
      C 147 224 135 222 123 221
      L 44 208
      Q 29 205 30 198
      Q 29 190 34 185 Z`,
    linear(79, 185, 103, 222, ["#92634d", "#71483e", "#4c3034"].map(tone)),
    tone("#4d2d2b"), 4.5);
    line("M 153 217 C 176 210 207 196 222 186", tone("#bb846c"), 1.65);

    paint(`
      M 30 193
      C 43 157 69 88 ${ridgeX - 5} ${ridgeY + 5}
      Q ${ridgeX} ${ridgeY - 3} ${ridgeX + 8} ${ridgeY + 6}
      C 121 91 143 153 155 204
      Q 158 213 149 215
      C 119 219 73 207 39 203
      Q 28 202 30 193 Z`,
    linear(50, 94, 136, 213, ["#ffcf82", "#efaa58", "#d98141", "#a95435"].map(tone)),
    canvasEdge, 4.2);
    line("M 38 199 C 62 201 106 213 143 213", tone("#f3aa64"), 1.8);

    const liner = new Path2D(`
      M ${ridgeX - 5} ${ridgeY + 22}
      C ${ridgeX + 1} ${ridgeY + 14} ${ridgeX + 10} ${ridgeY + 18} 108 87
      C 120 108 132 151 141 190
      Q 145 204 137 209
      C 115 213 72 204 48 197
      Q 42 195 46 187
      C 57 155 75 99 ${ridgeX - 5} ${ridgeY + 22} Z`);
    const opening = new Path2D(`
      M ${ridgeX} ${ridgeY + 27}
      Q ${ridgeX + 7} ${ridgeY + 20} 105 89
      C 117 113 128 152 136 190
      Q 140 200 132 204
      C 108 207 72 200 52 193
      Q 48 192 52 183
      C 62 151 79 100 ${ridgeX} ${ridgeY + 27} Z`);

    paint(liner, linear(64, 111, 127, 207, ["#ffe0a2", "#e7a35d", "#ad623c"].map(tone)),
      bindingEdge, 2.5);
    paint(opening, linear(60, 95, 128, 201, [tone("#77483e"), "#492d30", "#31232a"]));

    const lanternAngle = sailWind * (0.048 + activity * 0.105) * Math.sin(2 * beat - 1.55);
    const lanternX = 100.5 - 23 * Math.sin(lanternAngle);
    const lanternY = 107 + 23 * Math.cos(lanternAngle);

    clipped(opening, () => {
      paint(`
        M 91 74
        C 107 97 113 140 115 168
        Q 130 171 147 186
        L 149 214 L 44 208 L 47 183
        Q 76 167 115 168
        C 110 132 105 99 91 74 Z`,
      linear(96, 149, 95, 205, ["#402932", "#62423c", "#805345"]));

      const roomLight = c.createRadialGradient(lanternX, lanternY, 1, lanternX, lanternY + 10, 74);
      roomLight.addColorStop(0, `rgba(255, 191, 99, ${0.62 * lampPower})`);
      roomLight.addColorStop(0.46, `rgba(250, 147, 64, ${0.33 * lampPower})`);
      roomLight.addColorStop(1, "rgba(233, 114, 56, 0)");
      c.fillStyle = roomLight;
      c.fillRect(40, 73, 107, 139);

      oval(94, 190, 38, 11, "rgba(44, 27, 31, 0.42)", null, 2, -0.24);

      const loft = activity * (0.65 + 0.65 * Math.sin(2 * beat - 2.1));
      paint(`
        M 62 180
        C 71 174 83 168 93 161
        C 102 154 118 157 124 164
        Q 129 170 122 177
        C 114 184 110 191 102 198
        C 92 207 66 201 58 193
        Q 53 186 62 180 Z`,
      linear(76, 164, 98, 203, ["#c6c78b", "#99a368", "#727e50", "#50583c"].map(tone)),
      bagEdge, 2.6);
      paint(`
        M 88 173
        Q 92 163 104 160
        C 114 157 125 162 122 169
        C 119 176 105 180 95 177
        Q 89 177 88 173 Z`,
      linear(102, 159, 109, 178, ["#fff0bc", "#e7d5a5", "#b6aa7c"].map(tone)),
      tone("#72704b"), 1.8);
      paint(`
        M 60 185
        C 68 179 76 176 88 ${171 - loft}
        C 93 ${168 - loft} 98 ${176 - loft} 107 175
        Q 112 175 116 173
        C 114 179 105 188 100 193
        C 90 200 69 196 61 191
        Q 57 189 60 185 Z`,
      linear(72, 171, 104, 197, ["#d7d798", "#a9b575", "#85945c"].map(tone)),
      tone("#656e48"), 1.8);
      line("M 69 182 C 77 188 91 191 104 188", tone("#707f50"), 1.7);
      line("M 64 191 C 73 197 88 198 96 195", tone("#c2cb92"), 1.55);
      alpha(lampPower * 0.62, () => {
        line(`M 77 176 Q 83 173 89 ${172 - loft} Q 93 ${171 - loft} 97 174`,
          "#fff0b6", 1.7);
      });

      line("M 98 82 Q 103 95 100.5 107", tone("#744d38"), 2.1);
      const halo = c.createRadialGradient(lanternX, lanternY, 2, lanternX, lanternY, 31);
      halo.addColorStop(0, `rgba(255, 210, 116, ${0.48 * lampPower})`);
      halo.addColorStop(1, "rgba(255, 145, 61, 0)");
      c.fillStyle = halo;
      c.fillRect(60, 90, 78, 77);

      c.save();
      c.translate(100.5, 107);
      c.rotate(lanternAngle);
      line("M 0 0 C -4 4 -4 10 0 13 C 4 11 5 6 2 5", tone("#a1744d"), 2);
      paint("M -6 16 Q 0 12 6 16 L 8 28 Q 6 34 0 34 Q -6 34 -8 28 Z",
        linear(-5, 18, 6, 32, [
          mix("#c18850", "#fffaad", lampPower),
          mix("#ad6340", "#ffcb62", lampPower),
          mix("#7a473b", "#e08037", lampPower)
        ]), "#5c382c", 2.1);
      paint("M -7 18 Q -7 15 -4 14 L 4 14 Q 7 15 7 18 Q 0 20 -7 18 Z",
        tone("#b08057"), "#634131", 1.65);
      paint("M -8 29 Q 0 32 8 29 L 7 33 Q 0 36 -7 33 Z",
        tone("#97704c"), "#593b30", 1.7);
      alpha(0.34 + lampPower * 0.56, () => {
        line("M -3.6 21 Q -5 24 -4 27", "#fff4c1", 1.45);
      });
      c.restore();
    });
    line(opening, tone("#704332"), 2.25);
    alpha(0.26 + 0.46 * lampPower, () => {
      line("M 53 191 C 69 197 86 199 100 201", "#ffdb94", 1.7);
    });

    const roof = new Path2D(`
      M 32 190
      C 41 165 64 103 ${ridgeX - 8} ${ridgeY + 9}
      Q ${ridgeX - 4} ${ridgeY} ${ridgeX + 3} ${ridgeY - 3}
      C ${ridgeX + 26} ${ridgeY - 11} 143 ${rearY + 3} 165 ${rearY}
      Q 173 ${rearY - 1} 178 ${rearY + 6}
      C 195 68 208 124 229 170
      Q 234 180 226 183
      C 208 188 178 ${202 + eave} 154 211
      Q 148 213 147 204
      C 139 168 122 116 ${ridgeX + 10} ${ridgeY + 17}
      Q ${ridgeX + 3} ${ridgeY + 5} ${ridgeX - 1} ${ridgeY + 12}
      C 76 87 57 143 38 190
      Q 34 197 32 190 Z`);

    paint(roof, linear(87, 48, 207, 188,
      ["#ffcc81", "#f6a653", "#e47d3e", "#b05235"].map(tone)), canvasEdge, 4.5);

    clipped(roof, () => {
      const diffuse = c.createRadialGradient(119, 53, 5, 119, 53, 121);
      diffuse.addColorStop(0, tone("#ffe0a3"));
      diffuse.addColorStop(1, "rgba(255, 195, 113, 0)");
      alpha(night ? 0.27 : 0.40, () => {
        c.fillStyle = diffuse;
        c.fillRect(29, 36, 205, 178);
      });

      paint(`
        M 156 ${rearY + 4}
        C 172 68 180 117 214 174
        Q 220 181 231 180 L 239 159
        C 209 132 201 66 177 ${rearY + 4} Z`,
      linear(155, 62, 219, 165, [
        "rgba(143, 61, 45, 0)", "rgba(132, 51, 40, 0.12)", "rgba(98, 47, 45, 0.29)"
      ]));
      paint(`
        M ${ridgeX + 8} ${ridgeY + 1}
        C 121 69 141 ${124 + eave} 164 196
        C 151 ${165 + eave} 126 117 ${ridgeX + 5} ${ridgeY + 12} Z`,
      linear(111, 57, 157, 196, [
        "rgba(255, 226, 169, 0.55)", "rgba(255, 196, 132, 0.22)", "rgba(255, 188, 119, 0)"
      ]));
      paint(`
        M 145 194
        C 164 ${197 + eave} 208 177 230 174
        L 238 196 L 145 220 Z`,
      linear(187, 178, 194, 209, [
        "rgba(165, 63, 40, 0)", "rgba(128, 45, 36, 0.24)", "rgba(104, 42, 35, 0.47)"
      ]));

      alpha(0.63, () => {
        line(`M 35 187 C 49 151 72 90 ${ridgeX - 4} ${ridgeY + 10}`, tone("#ffda91"), 1.95);
        line(`M ${ridgeX + 8} ${ridgeY - 1}
          C 117 ${ridgeY - 5} 144 ${rearY + 7} 163 ${rearY + 3}`,
        tone("#ffe3a7"), 2.5);
        line(`M 154 205 C 177 ${197 + eave} 209 182 226 177`,
          tone("#ffb27b"), 1.9);
        line(`M 178 ${rearY + 10} C 194 78 209 127 224 164`,
          tone("#f7b087"), 1.85);
      });
      alpha(0.47, () => {
        line(`M 200 186 C 197 177 191 ${172 + eave} 186 168`, tone("#a7583d"), 1.9);
        line(`M 201 182 Q 197 ${173 + eave} 191 170`, tone("#f8ad70"), 1.5);
      });

      const patchY = 142 + eave * 0.36;
      c.save();
      c.translate(174, patchY);
      c.rotate(-0.34);
      paint(`
        M -13 -9 Q -13 -13 -8 -13 L 8 -11
        Q 13 -10 14 -5 L 14 8
        Q 13 12 9 12 L -8 10
        Q -12 10 -13 6 Z`,
      linear(-12, -13, 13, 13, [
        tone("#fac381"), mix("#f3a363", "#d39473", wear), tone("#c77952")
      ]), tone("#9e5238"), 2.05);
      line("M -9 5 L -9 -8 Q -9 -9 -7 -9 L 6 -8", tone("#ffda9e"), 1.35);
      line("M -11 -5 L -7 -4 M 8 6 L 11 7", tone("#a7654b"), 1.65);
      if (wear > 0.3) {
        alpha(smooth(0.3, 0.72, wear), () => {
          line("M 6 -12 L 7 -8 M 9 -11 L 10 -7 M -6 8 L -5 11", tone("#ffdaa8"), 1.55);
        });
      }
      c.restore();

      alpha(wear * 0.56, () => {
        line("M 164 199 Q 170 196 176 195 M 216 179 L 221 177",
          tone("#f7bc89"), 2.05);
      });

      if (rain) {
        const tracks = [
          [119, 70, 27, 56, 0.12],
          [141, 60, 30, 67, 0.51],
          [164, 66, 28, 64, 0.73],
          [185, 93, 25, 62, 0.27],
          [144, 115, 21, 57, 0.87],
          [191, 143, 25, 37, 0.37]
        ];
        tracks.forEach(([x, y, dx, dy, offset], i) => {
          const u = (cycle * (i % 2 ? 4 : 3) + offset) % 1;
          const slide = u * u * 0.36 + u * 0.64;
          const opacity = smooth(0, 0.15, u) * (1 - smooth(0.77, 1, u));
          alpha(opacity * (night ? 0.66 : 0.88), () => {
            c.save();
            c.translate(x + dx * slide, y + dy * slide);
            c.rotate(-0.43);
            paint("M 0 -4.5 Q 3.5 -0.5 3 2 Q 2.8 4.8 0 4.8 Q -3 4.6 -2.8 2 Q -2.7 -0.8 0 -4.5 Z",
              linear(0, -4, 0, 5, ["#ffead080", "#b9d8cc8c", "#fcf1c9ba"]),
              "#884f4466", 1.1);
            line("M -0.9 0.3 Q -1.6 1.5 -1 2.3", "#fff7de", 0.95);
            c.restore();
          });
        });
      }
    });

    if (snow) {
      const snowEdge = night ? "#786676" : "#b6a6a2";
      paint(`
        M ${ridgeX - 7} ${ridgeY + 2}
        C ${ridgeX + 4} ${ridgeY - 11} 127 ${rearY - 4} 151 ${rearY - 5}
        Q 173 ${rearY - 8} 182 ${rearY + 10}
        C 186 ${rearY + 17} 181 ${rearY + 21} 175 ${rearY + 18}
        C 169 ${rearY + 14} 165 ${rearY + 21} 157 ${rearY + 19}
        C 148 ${rearY + 17} 146 ${rearY + 23} 136 ${rearY + 21}
        C 125 ${rearY + 18} 115 ${rearY + 30} 104 ${rearY + 26}
        Q 100 ${rearY + 24} 94 ${rearY + 27}
        Q 85 ${rearY + 29} ${ridgeX - 7} ${ridgeY + 2} Z`,
      linear(129, 36, 137, 70, night
        ? ["#efe4e0", "#d8ccd0", "#b0a2af"]
        : ["#fffdf0", "#f6eee7", "#d9cacf"]), snowEdge, 2.7);
      line(`M 99 ${ridgeY - 3} C 117 ${rearY + 3} 149 ${rearY - 3} 163 ${rearY - 1}`,
        night ? "#f7e9e3" : "#fffefa", 2.0);
    }

    const guyLeft = `M 44 162 Q ${26 + gust * 3 * sailWind} 188 19 212`;
    const guyRight = `M 221 160 Q ${231 + gust * 2.8 * sailWind} 178 235 197`;
    line(guyLeft, tone("#684b36"), 3.35);
    line(guyRight, tone("#684b36"), 3.35);
    line(guyLeft, tone("#e1bb7c"), 1.4);
    line(guyRight, tone("#e1bb7c"), 1.4);
    oval(44, 162, 4, 3.4, tone("#eaad62"), canvasEdge, 1.9, -0.95);
    oval(221, 160, 4.8, 3.1, tone("#eaad62"), canvasEdge, 1.9, 0.82);
    oval(221.5, 160.3, 1.55, 1.35, tone("#745143"));

    function peg(x, y, angle) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      paint("M -2 -2 L 2 -2 L 1.8 7 Q 1 10 0 10 Q -1 10 -1.8 7 Z",
        linear(-2, 0, 2, 0, ["#d3a476", "#a06d50", "#764c3c"].map(tone)),
        tone("#624438"), 1.75);
      paint("M -4 -3 Q 0 -4.6 4 -3 L 3 -0.5 Q 0 1.5 -3 0 Z",
        tone("#e1a15d"), tone("#754c37"), 1.8);
      line("M -2.2 -2.6 L 1.1 -2.9", tone("#ffda96"), 1.15);
      c.restore();
    }

    peg(19, 212, -0.35);
    peg(235, 197, 0.35);

    const hingeL = ridgeX - 6;
    const hingeR = ridgeX + 11;
    const hingeY = ridgeY + 20;
    const flutter = (1.1 + 2.6 * activity) * sailWind * Math.sin(3 * beat - 0.65);
    const leftX = lerp(63, 44, lift) + 1.8 * sailWind * gust;
    const leftY = lerp(145, 98, lift) + flutter;
    const rightX = lerp(121, 109, lift) + sailWind * Math.sin(2 * beat - 1.3);
    const rightY = lerp(139, 91, lift) + flutter * 0.46;
    const hemL = lerp(leftX, rightX, 0.28);
    const hemR = lerp(leftX, rightX, 0.72);

    const footX = 57;
    const footY = 135;
    const cordX = Math.min(leftX - 3, 54) - 1.7 * (1 - activity);
    const cordY = (leftY + footY) * 0.5 + (1 - activity) * 7.5;
    const tether = `M ${leftX} ${leftY + 1} Q ${cordX} ${cordY} ${footX} ${footY}`;
    oval(footX, footY, 3.7, 3.1, tone("#b87a50"), bindingEdge, 1.7, -0.8);
    line(tether, tone("#77492f"), 2.65);
    line(tether, tone("#f1c587"), 1.15);
    oval(0.09 * leftX + 0.42 * cordX + 0.49 * footX,
      0.09 * (leftY + 1) + 0.42 * cordY + 0.49 * footY,
      2.3, 3.5, tone("#d6a066"), tone("#75452f"), 1.45, -0.28);

    const awning = new Path2D(`
      M ${hingeL} ${hingeY}
      Q ${ridgeX + 1} ${ridgeY + 13} ${hingeR} ${hingeY + 3}
      C ${hingeR + 6} ${hingeY + 10} ${rightX + 4} ${rightY - 13} ${rightX + 2} ${rightY - 5}
      Q ${rightX + 3} ${rightY + 2} ${rightX - 4} ${rightY + 4}
      C ${hemR} ${rightY + 7 + flutter * 0.24} ${hemL} ${leftY + 6} ${leftX + 1} ${leftY + 3}
      Q ${leftX - 6} ${leftY + 2} ${leftX - 3} ${leftY - 4}
      C ${leftX + 7} ${leftY - 16} ${hingeL - 8} ${hingeY + 10} ${hingeL} ${hingeY} Z`);

    paint(awning, linear(hingeL, hingeY, rightX - 3, (leftY + rightY) / 2 + 4,
      ["#ffd68d", "#f6ad5f", "#da7940"].map(tone)), canvasEdge, 3.35);

    clipped(awning, () => {
      paint(`
        M ${hingeL + 3} ${hingeY + 3}
        C ${hingeL - 1} ${hingeY + 12} ${leftX + 10} ${leftY - 12} ${leftX + 7} ${leftY - 4}
        Q ${leftX + 13} ${leftY - 5} ${leftX + 18} ${leftY - 7}
        C ${hemL + 9} ${leftY - 17} ${hingeL + 6} ${hingeY + 14} ${hingeL + 3} ${hingeY + 3} Z`,
      linear(hingeL, hingeY, leftX + 9, leftY, ["#ffe3a777", "#ffe3a711"]));
      paint(`
        M ${leftX - 4} ${leftY - 1}
        C ${hemL} ${leftY + 1} ${hemR} ${rightY + 1} ${rightX + 1} ${rightY - 3}
        L ${rightX + 6} ${rightY + 9}
        L ${leftX - 7} ${leftY + 12} Z`,
      linear(leftX, leftY - 2, leftX + 1, leftY + 6,
        [tone("#e49657"), tone("#b45f39"), tone("#955039")]));
      line(`M ${leftX + 1} ${leftY - 1}
        C ${hemL} ${leftY + 1} ${hemR} ${rightY + 1} ${rightX - 2} ${rightY - 2}`,
      tone("#ffd49a"), 1.7);
      if (rain) {
        line(`M ${hemR - 5} ${lerp(leftY, rightY, 0.7) - 4}
          Q ${hemR} ${rightY - 3} ${hemR + 4} ${rightY - 4}`,
        "#fff0c591", 1.8);
      }
    });
    oval(leftX, leftY, 2.15, 1.75, tone("#efbf80"), tone("#7f4a31"), 1.2);

    c.save();
    c.translate(46, 207);
    c.rotate(-0.29);
    paint(`
      M -24 1
      C -23 -5 -12 -8 0 -8
      C 12 -8 24 -4 24 2
      C 25 9 12 13 -1 13
      C -12 13 -24 8 -24 1 Z`,
    linear(-9, -7, 9, 12, ["#f8df9f", "#e2ba73", "#ad783f"].map(tone)),
    tone("#72502f"), 2.9);
    line("M -20 2 C -18 8 -4 11 8 9 Q 16 8 21 5", tone("#f4d394"), 1.45);
    paint(`
      M -13 1
      Q -13 -6 -10 -13
      C -7 -19 4 -20 10 -15
      Q 14 -12 15 -5
      L 16 0
      C 14 6 -9 8 -13 1 Z`,
    linear(-9, -16, 12, 6, ["#fff0b4", "#e9c780", "#be8e4e"].map(tone)),
    tone("#805733"), 2.25);
    paint(`
      M -13 -3
      C -8 2 9 2 15 -4
      L 16 0
      C 12 7 -9 8 -13 1 Z`,
    linear(-10, -3, 13, 4, ["#a7794c", "#805436"].map(tone)),
    tone("#8a5c39"), 1.15);
    line("M -9 -12 C -6 -16 2 -17 6 -15", tone("#fff2bb"), 1.65);
    c.restore();

    c.restore();
  }
});
