Kaka.define({
  type: "object",
  name: "虹蜜结晶风坊",
  use: "harvest",

  draw(c, env, r, a) {
    const tau = 2 * Math.PI;
    const clamp = value => Math.max(0, Math.min(1, Number.isFinite(value) ? value : 0));
    const fract = value => value - Math.floor(value);
    const grain = index => fract(Math.sin(index * 78.233 + 19.41) * 43758.5453);
    const ease = (from, to, value) => {
      const u = clamp((value - from) / (to - from));
      return u * u * (3 - 2 * u);
    };
    const t = Number.isFinite(r.time) ? r.time : 0;
    const wind = clamp(env.wind);
    const working = r.action === "use";
    const wetTarget = Number(Boolean(env.rain || env.sky === "rain"));
    const snowTarget = Number(Boolean(env.snow || env.sky === "snow"));
    const darkTarget = Number(Boolean(env.night));
    const cloudTarget = Number(Boolean(wetTarget || snowTarget || env.sky === "cloud"));
    const stageWear = r.stage === "worn" ? 0.77 : r.stage === "used" ? 0.36 : 0;
    const wearTarget = stageWear + (1 - stageWear) * clamp(r.wear) * (stageWear ? 0.86 : 0.28);
    const state = a && a.state;
    let mill = state && state.crystalMill;

    if (!mill) {
      mill = {
        time: t,
        angle: 0.51,
        rate: 0.19 + wind * 0.65,
        cam: 0.23,
        clutch: working ? 0.31 : 0,
        wet: wetTarget,
        snow: snowTarget,
        dark: darkTarget,
        cloud: cloudTarget,
        wear: wearTarget
      };
      if (state) state.crystalMill = mill;
    }

    const dt = Math.max(0, Math.min(0.18, t - mill.time));
    mill.time = t;
    const approach = (value, target, seconds) => target + (value - target) * Math.exp(-dt / seconds);
    const oldClutch = mill.clutch;
    mill.clutch = approach(mill.clutch, Number(working), working ? 0.66 : 0.84);
    mill.wet = approach(mill.wet, wetTarget, wetTarget ? 0.55 : 1.5);
    mill.snow = approach(mill.snow, snowTarget, 1.6);
    mill.dark = approach(mill.dark, darkTarget, 0.78);
    mill.cloud = approach(mill.cloud, cloudTarget, 0.85);
    mill.wear = approach(mill.wear, wearTarget, 0.7);

    const wet = mill.wet;
    const snow = mill.snow;
    const dark = mill.dark;
    const wear = mill.wear;
    const gust = 0.72 + 0.19 * Math.sin(t * tau / 7.4) + 0.09 * Math.sin(t * tau / 3.7 + 1.3);
    const demand = (0.14 + wind * (0.64 + gust * 0.59) + mill.clutch * 0.67) *
      (1 - wet * 0.12 - snow * 0.22 - wear * 0.09);
    const inertia = demand > mill.rate ? 0.78 : 1.26;
    const retention = Math.exp(-dt / inertia);
    const turn = demand * dt + (mill.rate - demand) * inertia * (1 - retention);
    mill.rate = demand + (mill.rate - demand) * retention;
    mill.angle = (mill.angle + turn) % tau;
    mill.cam = (mill.cam + turn * (oldClutch + mill.clutch) * 1.35) % tau;

    const angle = state ? mill.angle : fract((0.51 + t * demand) / tau) * tau;
    const cam = state ? mill.cam : fract((0.23 + t * demand * Number(working) * 2.7) / tau) * tau;
    const load = state ? mill.clutch : Number(working);
    const cycle = fract(cam / tau);
    const pressure = 0.5 - 0.5 * Math.cos(cam);
    const press = pressure * 8.2;
    const heatBeat = Math.pow(pressure, 3) * load;
    const daylight = (1 - dark) * (1 - 0.73 * mill.cloud);
    const lantern = 0.94 + 0.035 * Math.sin(t * tau / 5.6) + 0.019 * Math.sin(t * tau / 2.8 + 0.7);
    const kilnLight = 0.76 + 0.12 * load + 0.12 * heatBeat;
    const hx = 103;
    const hy = 103;

    function mix(first, second, amount) {
      const x = parseInt(first.slice(1), 16);
      const y = parseInt(second.slice(1), 16);
      const blend = shift => Math.round(((x >> shift) & 255) * (1 - amount) + ((y >> shift) & 255) * amount);
      return "#" + ((blend(16) << 16) | (blend(8) << 8) | blend(0)).toString(16).padStart(6, "0");
    }

    const colors = new Map();
    function tone(color) {
      if (!colors.has(color)) {
        const overcast = mix(color, "#687d86", mill.cloud * 0.12);
        colors.set(color, mix(overcast, "#2b3052", dark * 0.45));
      }
      return colors.get(color);
    }

    function metal(color) {
      return tone(mix(color, "#63897e", wear * 0.38));
    }

    function enamel(color) {
      return tone(mix(mix(color, "#659085", wear * 0.27), "#173858", wet * 0.27));
    }

    function linear(x1, y1, x2, y2, ...stops) {
      const gradient = c.createLinearGradient(x1, y1, x2, y2);
      stops.forEach((color, index) => gradient.addColorStop(index / (stops.length - 1), color));
      return gradient;
    }

    function radial(x, y, size, ...stops) {
      const gradient = c.createRadialGradient(x, y, 0, x, y, size);
      stops.forEach((color, index) => gradient.addColorStop(index / (stops.length - 1), color));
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

    function line(shape, color, width = 1) {
      paint(shape, null, color, width);
    }

    function oval(x, y, rx, ry, fill, edge, width = 1, rotation = 0) {
      const path = new Path2D();
      path.ellipse(x, y, rx, ry, rotation, 0, tau);
      paint(path, fill, edge, width);
    }

    function saved(draw) {
      c.save();
      try {
        draw();
      } finally {
        c.restore();
      }
    }

    function inside(shape, draw) {
      saved(() => {
        c.clip(typeof shape === "string" ? new Path2D(shape) : shape);
        draw();
      });
    }

    function alpha(amount, draw) {
      if (amount <= 0) return;
      saved(() => {
        c.globalAlpha *= clamp(amount);
        draw();
      });
    }

    function bolt(x, y, size = 1.65) {
      oval(x, y + 0.55, size + 0.25, size, tone("#35263c"));
      oval(x, y, size, size * 0.88,
        linear(x - size, y - size, x + size, y + size, metal("#fce39d"), metal("#ab634e")));
      line(`M${x - size * 0.42} ${y + size * 0.33} l${size * 0.8} ${-size * 0.61}`, tone("#624151"), 0.48);
    }

    const tower = "M72 98 C91 100 133 96 158 100 L169 120 C167 155 173 182 183 203 Q181 212 157 216 C132 222 77 222 61 215 Q53 212 54 204 C63 181 66 139 69 114 Z";
    const footing = "M56 199 C80 205 112 207 139 204 Q165 203 178 196 L185 204 L182 213 C175 220 146 222.7 124 223 L77 222.4 Q59 221.9 51 213 L52 207 Z";
    const roof = "M51 100 C61 101 69 88 75 72 C85 48 98 37 114 32 C125 31 135 34 140 40 C148 50 153 67 164 81 C170 89 178 94 189 92 C186 101 178 108 164 112 C145 117 106 120 79 116 C66 114 56 109 51 100 Z";
    const annex = "M148 143 Q165 126 189 128 Q216 124 228 143 L231 199 Q237 206 233 215 C219 222 178 223 157 216 Q148 213 148 204 L150 173 Z";
    const annexRoof = "M145 144 C154 138 155 127 169 121 C181 115 201 114 214 120 C226 125 227 138 235 142 C230 150 208 155 188 156 Q160 157 145 144 Z";
    const sail = new Path2D("M22 -2 C31 -10 39 -25 56 -28 C67 -31 82 -24 90 -15 Q91 -14 89 -12 C83 -8 86 3 76 13 C64 25 41 21 22 5 Q19 2 22 -2 Z");
    const ink = tone("#3b2941");
    const mortar = tone("#604454");

    function drawChimney() {
      paint("M155 101 C158 84 155 71 157 61 Q166 57 175 58 C174 72 180 84 184 94 Z",
        linear(155, 68, 178, 68, tone("#edb285"), tone("#b47778"), tone("#704662")), ink, 1.8);
      paint("M167 63 Q171 62 175 60 C174 77 181 86 183 94 L174 98 Q169 84 167 63Z", tone("#86586b"));
      line("M158 71 Q163 72 168 69 M157 81 Q163 83 170 79 M160 91 Q166 92 173 88", tone("#875367"), 1.05);
      line("M159 67 Q161 73 160 78 M162 84 L163 89", tone("#fbd39c"), 1.25);
      paint("M151 58 Q152 52 158 52 L173 49 Q179 49 181 54 L178 62 Q164 66 152 63 Z",
        linear(152, 51, 165, 65, enamel("#8ebec1"), enamel("#296678"), enamel("#343c60")), ink, 1.8);
      paint("M154 56 Q162 52 172 51 Q177 51 178 54 Q169 59 154 59 Z", tone("#30334f"));
      line("M152 61 Q163 63 178 58", enamel("#7dafb3"), 1);
      alpha(snow, () => paint("M152 55 Q151 52 156 50 Q161 48 168 48 Q174 45 178 49 Q181 51 179 54 Q175 56 171 53 Q161 57 152 55 Z",
        linear(158, 46, 159, 56, tone("#fcffff"), tone("#a6c6df"))));
      alpha(dark * (1 - 0.65 * snow), () =>
        line("M152 55 Q154 52 159 52 L172 50 Q178 49 180 54",
          linear(152, 51, 181, 55, "#a5c9ee42", "#cce5f5c1", "#8a9bd252"), 1.2));
    }

    function drawTower() {
      paint(tower, linear(57, 139, 178, 171,
        tone("#ac7473"), tone("#ffe2ac"), tone("#f2bd8e"), tone("#ba7a77"), tone("#76506c")), ink, 2.3);
      inside(tower, () => {
        paint("M140 104 Q153 118 147 143 C143 170 156 201 162 217 L192 221 L194 96 Z",
          linear(138, 171, 178, 163, tone("#dfa288"), tone("#79495f"), tone("#603b59")));
        paint("M62 108 C99 127 147 124 178 110 L173 126 C140 137 89 132 62 119 Z", tone("#86506a"));
        line("M66 123 Q113 139 173 119", tone("#e8ad87"), 1.65);
        alpha(0.72, () => {
          oval(91, 156, 30, 40, radial(91, 150, 43, "#fff1ac80", "#ffcf742c", "#ffcf7400"));
          oval(151, 182, 25, 34, radial(155, 185, 36, "#612c712f", "#642b6800"));
        });
        for (let i = 0; i < 67; i++) {
          const x = 56 + grain(i * 3) * 123;
          const y = 122 + grain(i * 3 + 1) * 88;
          const size = 0.26 + grain(i * 3 + 2) * 0.85;
          oval(x, y, size * 1.55, size * 0.6,
            i % 3 === 0 ? "#fff2c855" : "#70354d36", null, 1, -0.27);
        }

        const courses = [
          [72, 132, 11, 6], [69, 143, 9, 7], [65, 187, 12, 7], [65, 197, 11, 5],
          [126, 131, 15, 6], [130, 142, 10, 5], [133, 170, 12, 6], [136, 181, 16, 7],
          [140, 191, 13, 6], [148, 204, 11, 6]
        ];
        courses.forEach(([x, y, w, h], i) => {
          paint(`M${x} ${y + 1} q${w * 0.45} -2 ${w} -1 l-1 ${h - 1} q${-w * 0.55} 2 ${-w + 1} 0Z`,
            tone(i % 2 ? "#bc8280" : "#e3ae8d"));
          line(`M${x + 0.6} ${y + 1} q${w * 0.48} -2 ${w - 1.2} -1`, tone("#ffe1ad"), 0.8);
          line(`M${x + 0.7} ${y + h} q${w * 0.48} 1 ${w - 1.5} -0.6`, "#75455866", 0.8);
        });

        alpha(wear, () => {
          paint("M64 155 Q70 151 73 156 L71 165 L67 168 L65 177 L60 177 Z", tone("#b78078"));
          line("M67 156 L70 160 L67 166 L68 173 M69 163 L74 162 M134 149 L138 153 L136 157 L141 163 M137 155 L143 154", tone("#86535c"), 1);
          line("M69 167 L70 174 M137 157 L142 163", "#ffe4b277", 0.7);
          paint("M67 203 Q76 196 83 201 L86 210 L65 214 Z M132 209 Q141 199 151 199 L157 207 L153 213 Z", "#627e625b");
        });

        alpha(dark * lantern, () => {
          oval(97, 166, 55, 56, radial(97, 166, 54,
            "#ffc177da", "#ffb35977", "#e686432b", "#e6864300"));
          line("M68 145 Q72 143 76 144 M123 158 Q130 156 136 157 M133 170 Q139 169 144 169",
            linear(71, 146, 144, 167, "#ffcf8c91", "#ffd5906f", "#ffc27b16"), 1.3);
        });

        alpha(dark * kilnLight, () => oval(172, 162, 45, 46,
          radial(189, 169, 53, "#ffb45a9a", "#ef925041", "#e8864200")));
      });

      paint(footing, linear(85, 198, 88, 224,
        tone("#c69f9b"), tone("#8a6c84"), tone("#65516e"), tone("#45374f")), ink, 1.9);
      inside(footing, () => {
        paint("M48 209 Q87 220 137 216 Q164 214 185 205 L188 225 L48 225 Z", tone("#53415e"));
        line("M51 208 Q81 219 126 214 Q166 212 185 202", tone("#bc9ba0"), 1.55);
        line("M67 204 L64 212 L66 219 M81 216 L80 223 M91 206 L90 214 M112 216 L112 224 M126 205 L128 213 M148 212 L150 222 M166 202 L169 208 L169 217",
          tone("#4d3c57"), 1.35);
        line("M66 214 L68 219 M91 207 L91 212 M113 217 L114 222 M151 214 L152 219", "#e9b8a356", 0.8);
        alpha(wear, () => {
          for (let i = 0; i < 19; i++) {
            const x = 57 + grain(203 + i) * 112;
            const y = 211 + grain(405 + i) * 10;
            oval(x, y, 0.65 + grain(506 + i) * 1.7, 0.65, tone(i % 3 ? "#718267" : "#95a77b"));
          }
        });
      });

      alpha(daylight, () => line("M64 191 Q66 182 67 174 M69 147 L71 133", "#fff2c7bc", 1.25));
    }

    function drawDoor() {
      const casing = "M70 205 C71 186 71 175 75 164 C78 153 88 144 97 140 C111 144 119 154 122 163 C124 175 123 191 126 205 Q106 214 83 211 Z";
      const door = "M76 204 Q77 192 77 175 Q78 155 97 147 C109 151 115 158 116 167 L119 204 Q98 210 76 204 Z";
      const glass = "M82 178 L82 168 Q83 156 97 151 Q110 156 111 168 L111 177 Q97 184 82 178 Z";

      paint(casing, linear(70, 151, 126, 198,
        tone("#fff1c6"), tone("#d8a47f"), tone("#ae796c"), tone("#6c435a")), mortar, 1.65);
      line("M76 158 L81 161 M84 149 L89 153 M98 141 L98 147 M111 147 L107 153 M120 156 L115 161 M123 174 L117 175 M124 190 L118 191 M71 188 L76 189",
        tone("#94606b"), 0.9);
      paint(door, linear(75, 173, 120, 201,
        tone("#2d344c"), tone("#456068"), tone("#344652"), tone("#28283d")), ink, 1.9);

      inside(door, () => {
        line("M84 177 Q83 188 85 208 M94 180 L94 208 M105 177 Q104 190 106 208 M112 178 L114 205",
          tone("#202d42"), 1.05);
        line("M87 183 Q85 190 88 196 M96 189 Q98 194 96 203 M107 182 Q111 188 109 196 M80 193 L81 202", "#d0a67142", 0.8);
        alpha(wear, () => line("M81 200 L85 201 M96 193 L100 191 M110 197 L114 199", "#edb7809b", 0.85));
      });

      alpha(dark * lantern, () => {
        inside(casing, () => {
          paint(casing, radial(96, 170, 34, "#ffc66abf", "#ed944a64", "#c15d3400"));
          line("M78 177 L79 166 Q83 154 97 149 Q109 153 114 165 L116 179",
            linear(97, 148, 98, 184, "#ffc78386", "#ffd99cc9", "#ffac5b42"), 2.25);
          line("M80 180 Q96 187 114 179", "#ffc979ad", 1.3);
        });
      });

      paint(glass, linear(90, 151, 104, 179,
        mix("#935e67", "#bd633c", dark), mix("#edb06a", "#ffb147", dark),
        mix("#fff2bb", "#fff4c5", dark), mix("#bb775c", "#f6a950", dark)),
        mix(tone("#36283c"), "#a05d42", dark), 1.8);
      inside(glass, () => {
        oval(97, 173, 15, 13, radial(97, 175, 15, "#fff8c9", "#ffd47778", "#ffbd5a00"));
        alpha(dark * lantern, () => {
          oval(97, 170, 16, 17, radial(97, 170, 17,
            "#fff8ce", "#ffe39dbf", "#ffcc6c5e", "#ff9f4100"));
          paint("M84 176 Q89 170 96 170 Q105 169 110 175 Q103 180 96 179 Q89 179 84 176Z",
            linear(94, 168, 94, 180, "#fff9de00", "#fff4c3ce", "#ffd17a38"));
        });
        paint("M84 171 Q87 161 94 157 Q90 168 84 173 Z", "#fff3c578");
        line("M97 149 L97 182 M81 171 Q91 172 97 163 Q104 172 112 170",
          mix(tone("#62424a"), "#985034", dark), 1.35);
        line("M96.2 154 L96.2 176", "#ffdf9c88", 0.65);
        alpha(dark, () => line("M83 175 Q97 181 110 175", "#fff0b5d5", 0.85));
      });

      paint("M77 199 Q96 205 118 198 L120 203 Q99 210 76 204 Z",
        linear(81, 198, 83, 208, metal("#a98368"), metal("#553e51")), ink, 0.9);
      bolt(109, 188, 2.1);
      line("M109 189 Q113 190 112 193", metal("#f1be75"), 1.1);
      paint("M73 209 Q95 215 122 208 L127 212 Q105 219 77 215 Z",
        linear(87, 209, 89, 216, tone("#d0a394"), tone("#725569")), ink, 1.25);
      line("M78 212 Q98 216 121 211", tone("#efc7a1"), 0.82);
    }

    function drawAnnex() {
      paint(annex, linear(149, 161, 235, 197,
        tone("#865e76"), tone("#dea38b"), tone("#a36b7d"), tone("#624766")), ink, 2.1);
      inside(annex, () => {
        paint("M147 145 Q189 162 232 145 L236 158 Q193 173 146 155Z", tone("#65435f"));
        paint("M223 151 L233 148 L240 219 L215 223 Q228 195 223 151Z", tone("#6e4b69"));
        line("M155 157 Q154 181 157 201 M227 157 Q230 177 228 204", tone("#e1a88d"), 1.4);
        line("M150 186 Q174 191 190 185 M153 195 Q169 200 183 194 M221 179 L231 176 M220 190 L234 187",
          tone("#925b70"), 0.9);
        alpha(wear, () => {
          line("M157 167 L163 172 L160 182 M224 173 L220 181 L223 190 M220 182 L215 185", "#573f5c99", 0.85);
          paint("M149 203 Q158 195 170 203 L172 219 L148 218 Z", "#63856169");
        });
        alpha(dark * kilnLight, () => {
          paint(annex, radial(201, 176, 50, "#ffc470d5", "#f5a0588a", "#e7874b35", "#e7874b00"));
          line("M175 161 Q174 174 178 181 M226 164 Q230 178 228 187 M163 193 Q171 196 180 193",
            radial(202, 175, 45, "#ffe1a2", "#ffc881a2", "#f6a65d00"), 1.25);
        });
      });
      paint("M150 202 Q185 217 232 203 L235 210 L231 216 Q197 227 157 216 L149 211 Z",
        linear(183, 202, 185, 222, tone("#c49a98"), tone("#84617e"), tone("#53405f")), ink, 1.6);
      line("M151 207 Q188 220 232 208", tone("#d5aaa3"), 1.2);
      line("M164 211 L164 217 M176 214 L174 220 M218 212 L220 219", tone("#65465f"), 0.9);
    }

    function drawRoof() {
      paint(roof, linear(61, 48, 178, 113,
        enamel("#80c5bc"), enamel("#3b8e9a"), enamel("#1f526d"), enamel("#393b63")), ink, 2.5);

      const rows = [
        [96, 35, 138, 37, 4, 4],
        [87, 45, 144, 47, 5, 5],
        [81, 55, 150, 58, 7, 6],
        [75, 67, 158, 68, 9, 7],
        [69, 79, 169, 81, 11, 8],
        [59, 90, 182, 90, 15, 9],
        [49, 100, 191, 96, 17, 10],
        [47, 112, 194, 105, 16, 10]
      ];
      const tileLight = ["#78b8ae", "#67aca9", "#72b1b5", "#88beb1", "#609ca8"];
      const tileDark = ["#235e75", "#315870", "#32667c", "#286680", "#385975"];
      function point(row, u) {
        return [
          row[0] + (row[2] - row[0]) * u,
          row[1] + (row[3] - row[1]) * u + 4 * row[4] * u * (1 - u)
        ];
      }

      inside(roof, () => {
        for (let j = rows.length - 2; j >= 0; j--) {
          const row = rows[j];
          const next = rows[j + 1];
          const count = row[5];
          for (let i = -1; i <= count; i++) {
            const u = (i + (j % 2) * 0.51) / count;
            const v = u + 1.04 / count;
            const [x0, y0] = point(row, u);
            const [x1, y1] = point(row, v);
            const [x2, y2] = point(next, v - 0.017);
            const [x3, y3] = point(next, u + 0.018);
            const [xm, ym] = point(next, (u + v) / 2);
            const variation = Math.floor(grain(50 + j * 23 + i) * tileLight.length);
            const facet = clamp((u - 0.51) * 1.9);
            const top = enamel(mix(tileLight[variation], "#455d82", facet * 0.77));
            const bottom = enamel(mix(tileDark[variation], "#333457", facet * 0.55));
            paint(`M${x0} ${y0 - 1.4} L${x1} ${y1 - 1.4}
              Q${x2 + 0.8} ${y2 - 5} ${x2} ${y2 - 1}
              Q${xm + 3} ${ym + 3.1} ${xm} ${ym + 2.7}
              Q${xm - 4} ${ym + 3.2} ${x3} ${y3} Z`,
            linear(x0, y0, xm, ym + 3, top, bottom), enamel("#254963"), 0.78);

            line(`M${x3 + 1.2} ${y3 - 0.2} Q${xm - 2} ${ym + 2.3} ${xm + 1.8} ${ym + 1.45}`,
              enamel(mix("#9bd3c4", "#6687a2", facet)), 0.72);
            if (variation === 1 || variation === 4) {
              alpha((0.25 + wet * 0.65 + daylight * 0.17) * (1 - facet * 0.54), () =>
                line(`M${x0 + 3} ${y0 + 2} Q${xm - 2} ${ym - 5} ${xm - 1} ${ym - 2.6}`, "#d8f5dfab", 0.65));
            }
          }
        }

        paint("M117 32 C132 33 138 45 144 61 Q156 94 179 100 L195 84 L194 26 Z",
          linear(119, 56, 178, 100, "#17284600", "#26325766"));
        alpha(wear, () => {
          for (let i = 0; i < 28; i++) {
            const x = 59 + grain(601 + i * 2) * 117;
            const y = 69 + grain(602 + i * 2) * 48;
            const w = 1.2 + grain(670 + i) * 3.3;
            line(`M${x} ${y} q${w * 0.58} 1.7 ${w} 1.25`, i % 3 ? "#a3ad6d92" : "#d6af897e", 0.9);
          }
          line("M80 81 l4 0.4 -1.8 3.3 2.5 1.2 M143 75 l4 2 -0.9 2.6 M158 96 l3 1 1.8 3.3", "#253e59d0", 1);
        });

        alpha(wet * (1 - snow), () => {
          oval(94, 66, 38, 36, radial(97, 68, 40, "#a3e1f068", "#8ad8f31d", "#9bf0f700"));
          for (let i = 0; i < 14; i++) {
            const shift = fract(t * (0.53 + grain(920 + i) * 0.26) + grain(930 + i));
            const x = 61 + 120 * grain(940 + i) + (shift - 0.5) * 7;
            const y = 51 + grain(957 + i) * 61 + 12 * shift;
            alpha(Math.sin(Math.PI * shift) * 0.67, () =>
              line(`M${x} ${y} q-0.45 2 -1.8 ${2.5 + grain(968 + i) * 3}`, "#e3f7ffb8", 0.72));
          }
        });
      });

      const fascia = "M51 100 Q68 107 87 109 C119 112 164 109 189 92 C187 101 174 109 161 113 Q117 122 81 116 Q61 113 51 100 Z";
      paint(fascia, linear(117, 101, 119, 119, enamel("#60a3a4"), enamel("#264c68"), tone("#42324f")), ink, 1.2);
      line("M55 102 Q75 112 105 112 Q158 114 184 97", metal("#dab387"), 1.5);
      line("M58 104 Q75 111 89 111 M137 110 Q164 107 178 101", metal("#ffe0a4"), 0.7);
      line("M55 98 C67 86 69 75 82 56 Q96 35 115 32 Q129 31 139 39",
        enamel("#accac1"), 1.1);
      line("M72 81 C81 59 96 38 115 33 Q129 33 140 40", metal("#c99575"), 1.45);
      line("M88 54 Q101 36 117 33 Q126 33 131 36", metal("#ffe7ac"), 1.05);

      alpha(dark, () => {
        inside(roof, () => {
          paint(roof, radial(98, 36, 96, "#bbd6fd58", "#92bde829", "#84aed900"));
          const ridge = "M51 100 C61 101 69 88 75 72 C85 48 98 37 114 32 C125 31 135 34 140 40 C148 50 153 67 164 81 C170 89 178 94 189 92";
          line(ridge, linear(72, 46, 170, 92, "#c8e3fa94", "#a1c8f1ae", "#94b5e551"), 3.6);
        });
        inside(fascia, () => {
          paint(fascia, radial(117, 146, 58, "#ffc27f5c", "#f5ad6440", "#e68d4500"));
          line("M66 110 Q99 123 140 115 Q160 113 170 108",
            linear(67, 110, 168, 115, "#f8b77419", "#ffcd8e8c", "#ffba6c09"), 2.25);
        });
      });

      alpha(snow, () => {
        const drift = linear(113, 31, 116, 56, tone("#fbffff"), tone("#ddecf4"), tone("#8daeca"));
        paint("M83 53 Q89 43 100 38 Q105 31 113 31 Q124 28 130 34 Q138 36 142 45 Q139 47 135 44 Q132 41 129 43 Q124 48 119 43 Q116 41 111 46 Q108 49 102 46 Q99 45 96 50 Q94 54 89 52 Q85 55 83 53 Z",
          drift, tone("#a2becf"), 0.8);
        line("M91 45 Q104 34 118 34 Q128 33 135 40", mix(tone("#ffffff"), "#d8ebfb", dark * 0.52), 0.95);
        paint("M53 99 Q61 98 65 94 Q71 95 75 101 Q78 103 86 103 Q94 104 99 108 Q94 111 90 109 Q86 108 84 111 Q79 113 75 108 Q73 106 70 107 Q67 109 64 105 Q58 105 53 99Z",
          linear(71, 95, 75, 112, tone("#f4fdff"), tone("#bbd6e7"), tone("#8eacc9")));
        paint("M147 108 Q155 103 162 104 Q169 102 174 99 Q180 100 185 95 Q186 99 182 102 Q180 107 173 105 Q170 110 166 108 Q161 107 157 111 Q152 112 147 108Z",
          linear(168, 99, 168, 112, tone("#f4fbfd"), tone("#a1bed5")));
      });

      paint("M110 35 L112 29 L118 28 L122 34 Q116 36 110 35 Z", metal("#b77a5f"), ink, 1.15);
      paint("M115 30 Q112 25 116 20 Q121 24 118 30 Z",
        linear(114, 21, 120, 27, metal("#fff4b8"), metal("#c3835f")), ink, 1);
      line("M116 22 L116 26", mix(metal("#fff4bc"), "#e7ebf4", dark * 0.61), 0.8);
    }

    function drawAnnexRoof() {
      paint(annexRoof, linear(164, 117, 216, 155,
        enamel("#9dacbb"), enamel("#547b98"), enamel("#58567e"), enamel("#383754")), ink, 2);
      inside(annexRoof, () => {
        for (let i = 0; i < 6; i++) {
          const x = 166 + i * 9;
          const end = 147 + i * 17;
          line(`M${x} 119 Q${x - 5} 135 ${end} 152`, enamel("#3b3b62"), 2.25);
          line(`M${x - 0.7} 120 Q${x - 6} 135 ${end - 0.7} 151`, enamel("#adc4cb"), 0.85);
        }
        line("M151 138 Q181 147 229 133 M151 145 Q180 156 234 141", enamel("#353555"), 1.15);
        alpha(wet, () => {
          oval(184, 128, 38, 25, radial(182, 127, 32, "#b0deff89", "#b0deff00"));
          line("M208 126 Q217 132 219 139 M177 125 L174 132", "#e2f6ffb3", 0.85);
        });
        alpha(dark, () => {
          paint(annexRoof, radial(181, 115, 55, "#a9cef34d", "#91bae522", "#91bae500"));
          line("M145 144 C154 138 155 127 169 121 C181 115 201 114 214 120 C226 125 227 138 235 142",
            linear(153, 133, 234, 142, "#a7caf166", "#c4daf4a4", "#9bb9ec45"), 3.2);
        });
        alpha(dark * kilnLight, () => {
          paint(annexRoof, radial(207, 157, 44, "#ffd184a7", "#ffab6256", "#e8824400"));
          line("M157 150 Q184 160 215 150 Q224 147 230 146",
            linear(156, 150, 231, 148, "#f4a58300", "#ffd08dad", "#ffac6827"), 3.5);
        });
      });
      line("M147 145 Q165 154 188 153 Q219 152 232 143", metal("#d6a581"), 1.65);
      line("M161 126 Q179 116 199 118 Q211 119 218 124", metal("#e8b995"), 1.3);
      alpha(snow, () => {
        paint("M157 132 Q158 126 169 121 Q181 114 192 116 Q199 113 208 118 Q215 118 222 125 Q219 128 215 125 Q211 124 207 128 Q204 129 202 126 Q199 124 195 127 Q191 131 187 127 Q184 126 180 130 Q175 132 173 129 Q170 128 166 131 Q161 137 157 132Z",
          linear(187, 115, 188, 134, tone("#f8feff"), tone("#dfedf6"), tone("#93b3ce")), tone("#9cb7cd"), 0.75);
        line("M163 126 Q177 117 194 118 Q204 116 213 122", mix(tone("#ffffff"), "#d9ecfb", dark * 0.53), 0.8);
        paint("M215 149 Q223 145 228 144 L233 141 Q234 147 226 150 Q223 149 220 152 Q217 153 215 149Z",
          linear(224, 143, 224, 153, tone("#edf8ff"), tone("#9db9d0")));
      });
    }

    function drawMoonEdges() {
      alpha(dark, () => {
        inside(tower, () => {
          line("M69 119 C66 144 66 176 55 204",
            linear(69, 117, 54, 204, "#b8caef91", "#bab6e549", "#a2abdf5b"), 3.4);
          line("M69.4 128 Q67.3 149 65.9 160 M63.3 177 Q60.5 192 56.2 201",
            "#d0ddf66d", 1.05);
        });
        inside(footing, () => line("M55 201 Q53 203 51 213 Q59 221 76 222",
          linear(50, 200, 70, 222, "#bbd5f7a8", "#9eabd96b", "#a2abc900"), 2.8));
        inside(annex, () => {
          line("M228 151 Q229 179 231 199 Q234 205 233 213",
            linear(227, 152, 232, 214, "#bad3f6ad", "#91abd564", "#b6c5e843"), 3.1);
          line("M230 174 L231 193 M231 200 Q233 203 233 206", "#c2d5ef64", 0.95);
        });
      });
    }

    function drawRotorShadow() {
      const solid = new Path2D(tower + " " + roof + " " + annexRoof + " " + annex);
      inside(solid, () => alpha(0.09 + daylight * 0.10, () => {
        const shift = 5 + daylight * 3;
        for (let i = 0; i < 4; i++) {
          saved(() => {
            c.translate(hx + shift, hy + shift + 2);
            c.rotate(angle + i * Math.PI / 2);
            line("M4 0 Q15 -2 32 1", "#221a36", 4.4);
            paint(sail, "#251b39", "#251b39", 2.4);
          });
        }
      }));
    }

    function gear(x, y, radius, teeth, rotation) {
      const wheel = new Path2D();
      const pitch = tau / teeth;
      const offsets = [-0.50, -0.31, -0.23, 0.17, 0.28, 0.50];
      for (let i = 0; i < teeth; i++) {
        const center = rotation + i * pitch;
        for (let k = 0; k < offsets.length; k++) {
          const direction = center + offsets[k] * pitch;
          const reach = k === 2 || k === 3 ? radius : radius - 2;
          const px = x + Math.cos(direction) * reach;
          const py = y + Math.sin(direction) * reach;
          if (i === 0 && k === 0) wheel.moveTo(px, py);
          else wheel.lineTo(px, py);
        }
      }
      wheel.closePath();
      paint(wheel, linear(x - radius, y - radius, x + radius, y + radius,
        metal("#f7d78b"), metal("#c18c63"), metal("#885361"), metal("#4d405b")), ink, 1.25);
      const inner = radius - 3.7;
      oval(x, y, inner, inner, tone("#432e46"), metal("#f2be83"), 0.8);
      for (let i = 0; i < 4; i++) {
        const d = rotation + i * Math.PI / 2;
        const dx = Math.cos(d) * inner;
        const dy = Math.sin(d) * inner;
        line(`M${x} ${y} Q${x + dx * 0.55 - dy * 0.26} ${y + dy * 0.55 + dx * 0.26} ${x + dx} ${y + dy}`,
          metal(i % 2 ? "#cb906a" : "#e8ae70"), 1.8);
      }
      bolt(x, y, 2.1);
    }

    function drawBelt() {
      const px = 155;
      const py = 138;
      const radius = 10.5;
      const normal = Math.atan2(py - hy, px - hx) + Math.PI / 2;
      const nx = Math.cos(normal) * radius;
      const ny = Math.sin(normal) * radius;
      const belt = new Path2D();
      belt.moveTo(hx + nx, hy + ny);
      belt.lineTo(px + nx, py + ny);
      belt.arc(px, py, radius, normal, normal - Math.PI, true);
      belt.lineTo(hx - nx, hy - ny);
      belt.arc(hx, hy, radius, normal - Math.PI, normal - tau, true);
      belt.closePath();

      paint("M87 113 Q82 101 89 91 L102 83 Q111 85 121 100 L120 110 L107 122 Q95 124 87 113Z",
        linear(88, 90, 118, 119, enamel("#90b7b6"), enamel("#456a7a"), enamel("#344259")), ink, 1.65);
      line("M87 103 Q90 91 101 87 Q108 88 114 95", metal("#edbb84"), 1.2);
      paint("M140 126 Q153 121 167 130 L174 143 L168 151 L147 153 L140 144Z",
        linear(142, 126, 172, 149, metal("#c29272"), tone("#654356")), ink, 1.25);
      oval(px, py, 10.4, 10.4, tone("#352c46"), metal("#d5a572"), 1.3);
      line(belt, tone("#2b283d"), 4.9);
      line(belt, tone("#9d6a59"), 2.9);
      saved(() => {
        const stitchLength = tau * radius / 12;
        c.setLineDash([2, stitchLength - 2]);
        c.lineDashOffset = angle * radius;
        line(belt, tone("#f2c388"), 0.84);
      });
      gear(px, py, 9.25, 10, angle);
      bolt(144, 132, 1.3);
      bolt(163, 147, 1.4);
    }

    function drawBracketAndPipe() {
      paint("M161 157 L166 142 L175 143 L185 156 L183 166 L166 171Z",
        linear(163, 145, 185, 165, metal("#d5a071"), tone("#855769"), tone("#59405a")), ink, 1.45);
      paint("M167 156 L171 149 L177 151 L180 159 L175 164 L168 164Z", tone("#4b364f"));
      bolt(166, 166, 1.4);
      bolt(181, 163, 1.4);

      const pipe = "M211 153 L211 144 C211 136 218 136 218 127 Q218 117 208 117 Q200 117 198 124 L198 133";
      line(pipe, ink, 8);
      line(pipe, linear(196, 123, 218, 142, metal("#f0c790"), metal("#b77665"), metal("#765269")), 6);
      line("M208.8 149 L208.8 143 C209 136 216 134 216 126 Q215 119 209 119 Q202 118 200 125",
        metal("#ffe0a5"), 1.1);
      alpha(dark * kilnLight, () => {
        line("M212.5 151 L212.5 144 Q212.5 139 215.5 136",
          linear(213, 151, 216, 135, "#ffc787d6", "#ffc78700"), 2);
        line("M202 119 Q208 115 214 120", "#bcd7f4a3", 1.15);
      });
      paint("M194 128 Q198 126 202 128 L203 134 Q199 137 194 134 Z",
        linear(194, 128, 202, 134, metal("#edbe80"), metal("#9d645d")), ink, 1);
      oval(198.5, 128, 4.4, 1.65, metal("#ddad7c"), ink, 0.75);
      line("M195 132 Q198 133.5 201.5 132", metal("#f3c893"), 0.7);
      alpha(wear, () => line("M213 137 Q216 133 217 129 M195 133 L198 134", "#7db399ac", 1.55));

      gear(173, 152, 8.1, 9, -2 * angle + 0.16);
      oval(173, 152, 4.1, 4.1,
        linear(169, 149, 177, 155, metal("#f6cf85"), metal("#8f5a60")), ink, 0.78);
      const pinX = 173 + 3.6 * Math.sin(cam);
      const pinY = 152 - 3.6 * Math.cos(cam);
      const eyeY = 138.5 + press;
      line(`M${pinX} ${pinY} L199.5 ${eyeY}`, ink, 4.4);
      line(`M${pinX} ${pinY - 0.45} L199.5 ${eyeY - 0.45}`, metal("#d3a47a"), 2.55);
      line(`M${pinX + 2} ${pinY - 1.15} L197.5 ${eyeY - 1.1}`, metal("#fff0ad"), 0.65);
      bolt(pinX, pinY, 1.55);
      paint(`M196.3 ${eyeY - 3} Q199.5 ${eyeY - 4.5} 202.7 ${eyeY - 3} L203.1 154 L196.1 154 Z`,
        linear(196.1, 143, 203, 143, metal("#6d4961"), metal("#f6c78e"), metal("#875b61")), ink, 1);
      bolt(199.5, eyeY, 1.6);
    }

    function crystal(x, y, size, turn, color, shine) {
      saved(() => {
        c.translate(x, y);
        c.rotate(turn);
        c.scale(size, size);
        paint("M-1.3 -4.2 L1.9 -3.2 L3.1 0.3 L0.8 3.6 L-2.4 2.1 L-3.2 -1.1 Z",
          linear(-2.7, -3.7, 2.8, 3.2, mix(color, "#fff6d5", 0.55), color, mix(color, "#653653", 0.64)),
          "#573653b3", 0.64);
        paint("M-1.3 -4.2 L0.6 -1.1 L-0.15 1.15 L-3.2 -1.1 Z", "#fff5c7a1");
        paint("M0.6 -1.1 L3.1 0.3 L0.8 3.6 L-0.15 1.15 Z", "#5c456d42");
        alpha(shine, () => line("M-1.35 -3.5 L0.45 -1.05 L-0.17 0.86", "#ffffe8", 0.49));
      });
    }

    function facetGlint(x, y, size, strength, tint) {
      alpha(strength, () => {
        oval(x, y, size * 2.3, size * 2.3, radial(x, y, size * 2.3, tint, "#ffdb8b29", "#ffdb8b00"));
        paint(`M${x} ${y - size} Q${x + 0.3} ${y - 0.28} ${x + size * 0.82} ${y}
          Q${x + 0.3} ${y + 0.23} ${x} ${y + size}
          Q${x - 0.3} ${y + 0.23} ${x - size * 0.82} ${y}
          Q${x - 0.3} ${y - 0.26} ${x} ${y - size}Z`, "#fff8da");
      });
    }

    function drawHoneyFeed() {
      alpha(load, () => {
        const sway = 1.15 * Math.sin(cam - 0.4);
        const x0 = 210.9;
        const y0 = 150.5;
        const x1 = 221.6 + sway;
        const y1 = 159.7;
        const x2 = 213.7 + sway;
        const y2 = 170.5;
        const x3 = 205.1;
        const y3 = 181.7;
        const stream = `M${x0} ${y0} C${x1} ${y1} ${x2} ${y2} ${x3} ${y3}`;
        const thickness = 2.35 + 1.35 * (0.5 + 0.5 * Math.sin(cam + 0.95));

        alpha(dark * 0.74, () => line(stream,
          linear(210, 151, 205, 182, "#ffa83100", "#ffab4942", "#ffc47886"), thickness + 4.9));
        line(stream, linear(209, 151, 210, 182, "#c66c39a1", "#c86c42c9", "#e48a4cb8"), thickness + 1.5);
        line(stream, linear(210, 151, 205, 181,
          mix("#edac60", "#ffcf82", dark), "#fff0ae", mix("#f1a45a", "#ffcd75", dark)), thickness);

        function sample(u) {
          const v = 1 - u;
          const a0 = v * v * v;
          const a1 = 3 * v * v * u;
          const a2 = 3 * v * u * u;
          const a3 = u * u * u;
          return [x0 * a0 + x1 * a1 + x2 * a2 + x3 * a3, y0 * a0 + y1 * a1 + y2 * a2 + y3 * a3];
        }

        for (let i = 0; i < 2; i++) {
          const u = fract(cycle + i * 0.51 + 0.12);
          const [xa, ya] = sample(u);
          const [xb, yb] = sample(Math.min(1, u + 0.09));
          alpha(Math.sin(Math.PI * u), () =>
            line(`M${xa - 0.45} ${ya} Q${xa + (xb - xa) * 0.5} ${(ya + yb) * 0.5} ${xb - 0.4} ${yb}`,
              "#fffde0", 1.18));
        }
      });
    }

    function drawCrystalKiln() {
      const glass = "M190 151 Q200 146 213 150 C221 153 223 161 223 174 C224 185 220 193 214 197 Q202 201 190 195 C183 191 181 180 182 170 C182 162 184 155 190 151Z";
      const rim = "M188 149 Q201 144 216 149 C224 154 226 162 226 174 C226 189 222 198 215 200 Q201 205 188 198 C182 193 178 184 179 171 C179 159 182 153 188 149Z";
      paint(rim, linear(178, 150, 227, 194,
        metal("#ffdb96"), metal("#bb805f"), metal("#6d4964"), metal("#b88371")), ink, 1.9);
      alpha(dark * kilnLight, () => inside(rim, () => {
        paint(rim, radial(201, 176, 31, "#ffd587ee", "#ffb46ea1", "#ee875620", "#ee875600"));
        line("M184 158 Q179 170 182 181 M219 156 Q225 169 221 182",
          linear(183, 154, 224, 182, "#d9eef37f", "#ffe2a0bf", "#ffc17eac"), 1.6);
      }));
      paint(glass, linear(183, 152, 226, 189,
        tone("#567580"), tone("#35465e"), tone("#42576a"), tone("#242741")), "#382b47", 1.15);

      inside(glass, () => {
        const wave = Math.sin(cam + 0.5) * 2.1 * load;
        const curl = Math.sin(cam - 0.85) * 1.3 * load;
        const heat = 0.73 * load + 0.27 * dark;
        const pool = `M181 ${182 + wave * 0.42} Q192 ${177 - wave} 199 ${181 + curl}
          Q209 ${184 + wave} 225 ${179 - curl} L226 199 L180 201 Z`;
        oval(202, 182, 24, 29, radial(201, 182, 24,
          "#ffb752dc", "#cf755da0", "#c5656938", "#ad567b00"));
        alpha(dark * kilnLight, () => {
          paint(glass, radial(201, 181, 32, "#fff0bdf6", "#ffbd6ebf", "#ee935c64", "#b7626800"));
          oval(204, 171, 25, 24, radial(206, 169, 24, "#ffc37680", "#ea94544c", "#ea945400"));
        });
        paint(pool, linear(203, 180, 205, 200,
          mix(mix("#e19b70", "#ffc263", heat), "#ffda85", dark),
          mix(mix("#a86576", "#ec8a58", heat), "#e89a52", dark),
          mix("#663d67", "#914f57", dark)));
        line(`M184 ${183 + wave * 0.35} Q194 ${179 - 0.72 * wave} 201 ${182 + curl}
          Q210 ${184 + 0.68 * wave} 222 ${180 - curl}`,
        dark > 0 ? linear(183, 182, 223, 183, "#f9ca86b8", "#fff0b3", "#ffd487b4") : "#ffdf9dbb", 1 + 0.5 * dark);
        line("M185 190 Q197 195 217 190 M189 194 Q200 197 209 195", "#f8b37265", 0.7);
        line("M188 161 Q185 167 185 175 M217 163 Q220 175 217 185", "#abc9c96b", 1.2);
        alpha(load, () => {
          const spread = 3 + 5 * ease(0.39, 0.8, cycle);
          const strength = ease(0.34, 0.53, cycle) * (1 - ease(0.62, 0.85, cycle));
          alpha(strength, () => {
            const ripple = `M${200 - spread} 183.8 Q200 187.5 ${200 + spread} 183.6`;
            line(ripple, "#ffb96470", 3.6);
            line(ripple, "#fff0b3dc", 1);
          });
        });
        drawHoneyFeed();

        paint(`M196 150 L204 150 L204 ${169 + press} Q200 ${173 + press} 196 ${169 + press}Z`,
          linear(195, 156, 205, 156, tone("#4b3a55"), metal("#eece92"), metal("#98666d")), "#503952", 1);
        for (let k = 0; k < 4; k++) {
          const y = 153 + k * 3.3 + press * 0.58;
          line(`M196.3 ${y} Q199.7 ${y + 2.2} 203.7 ${y - 0.3}`, metal("#855568"), 1);
          line(`M197 ${y - 0.3} Q200 ${y + 0.9} 203 ${y - 0.5}`, metal("#ffe2a1"), 0.62);
        }
        paint(`M193.4 ${166 + press} Q199.8 ${164 + press} 206.4 ${166 + press} L207 ${170 + press}
          Q200 ${174 + press} 193 ${170 + press}Z`,
          linear(198, 165 + press, 200, 174 + press, metal("#f3c38a"), metal("#a36867"), tone("#5d405a")),
          "#523750", 1.05);
        line(`M194 ${167.3 + press} Q199.8 ${169 + press} 206 ${166.8 + press}`, "#ffd8a5aa", 0.74);
        alpha(dark * (0.55 + 0.45 * heatBeat), () =>
          line(`M194 ${170 + press} Q200 ${172.6 + press} 206 ${170 + press}`, "#ffce88a8", 1.15));

        alpha(heatBeat, () => oval(201, 182, 16, 13,
          radial(200, 182, 16, "#fff8c9eb", "#ffcf736f", "#ff9b4e00")));
        const faceting = ease(0.26, 0.60, cycle);
        const lift = ease(0.61, 0.82, cycle);
        const forming = faceting * (1 - ease(0.75, 0.91, cycle));
        const coreX = 200.2 + 14.4 * lift * load;
        const coreY = 184.4 + load * (8.8 * lift - 2.1 * faceting);
        alpha(1 - 0.78 * load, () => crystal(200.2, 184.4, 1, -0.15 + 0.14 * Math.sin(cam),
          "#efab73", 0.54 + 0.42 * dark));
        alpha(load * forming, () => {
          crystal(coreX, coreY, 0.64 + 0.81 * faceting, -0.37 + lift * 0.92,
            mix("#efab73", "#ffd195", faceting), 0.78 + 0.22 * faceting);
          facetGlint(coreX - 0.8, coreY - 2.7, 2.4, heatBeat * 0.58 + 0.36 * dark, "#ffe4a26b");
        });
        crystal(191.5, 190, 0.69, -0.58, "#a1d4bf", 0.63);
        crystal(208.7, 190, 0.85, 0.51, "#e3a7c6", 0.65);
        const coolFlash = Math.pow(0.5 + 0.5 * Math.sin(t * tau / 4.8 + 0.6), 8);
        facetGlint(190.7, 188.2, 1.7, dark * coolFlash * 0.71, "#bef3d966");
        facetGlint(208.5, 187.9, 1.45, dark * heatBeat * 0.56, "#ffdea273");

        paint("M188 156 Q192 152 196 153 Q191 157 190 167 Q187 171 186 177 Q185 164 188 156Z",
          linear(187, 154, 197, 174, "#f5ffffa6", "#d5f5fa37", "#c3f6ff00"));
        paint("M215 156 Q222 161 220 176 Q220 182 218 184 Q220 171 215 156 Z", "#cbf6fa4e");
        line("M188 187 Q189 192 195 194 M214 192 Q218 189 219 183", "#f7e4c797", 0.8);
        alpha(dark, () => {
          line("M188 157 Q185 164 185 174", "#e0f2f189", 1);
          line("M186 183 Q185 190 194 194 M216 191 Q220 186 220 181",
            linear(186, 184, 221, 186, "#ffdba5ba", "#ffcd7f56", "#fff0bbd0"), 1.25);
        });
        alpha(wet, () => {
          oval(188, 162, 1.15, 2.3, "#b9f1ef8b", "#476f8eaa", 0.4, 0.14);
          oval(219, 175, 0.85, 1.7, "#caeef09d", null, 1, -0.12);
        });
      });

      paint("M187 151 L190 146 Q201 143 213 147 L217 152 Q204 149 187 154Z",
        linear(188, 145, 207, 155, metal("#dbad7a"), metal("#805563")), ink, 1.12);
      line("M190 149 Q203 145 213 149", metal("#ffe2ab"), 1.1);
      bolt(190, 150, 1.15);
      bolt(214, 151, 1.15);
      paint("M184 193 Q201 200 220 191 L221 197 Q213 204 201 204 Q189 204 184 199Z",
        linear(189, 191, 211, 205, metal("#f2c58d"), metal("#be8869"), metal("#774e65")), ink, 1.35);
      line("M187 196 Q202 202 217 195", metal("#ffe1a5"), 1.05);
      alpha(dark * kilnLight, () => {
        line("M190 152 Q205 149 214 152", "#ffd28eaf", 1.15);
        line("M185 194 Q201 201 219 193",
          linear(186, 194, 219, 193, "#ffc08380", "#ffe1a2e3", "#ffd49375"), 1.7);
      });
      bolt(189, 198, 1.1);
      bolt(216, 197, 1.1);

      const tray = "M171 200 Q179 195 188 198 Q200 204 220 199 Q225 197 230 200 L228 207 Q215 217 188 215 Q174 214 169 208Z";
      paint(tray, linear(172, 199, 215, 216, metal("#efa979"), metal("#a16568"), metal("#64415b")), ink, 1.55);
      const trayWell = "M173 202 Q178 198 185 200 Q200 207 226 200 L225 204 Q208 213 187 211 Q178 211 173 205Z";
      paint(trayWell, linear(174, 200, 224, 210, tone("#83536b"), tone("#4c334f"), tone("#70455c")));
      alpha(dark * kilnLight, () => paint(trayWell,
        radial(212, 201, 34, "#ffbd6ebd", "#dd8a5b46", "#df875000")));
      crystal(181.4, 204.2, 0.63, -0.6, "#e7adc4", 0.63);
      crystal(188.7, 204.5, 0.87, -0.29, "#a8dcca", 0.78);
      crystal(194.7, 206.1, 0.81, 0.38, "#ffc388", 0.66);
      crystal(207, 205.9, 0.69, 0.42, "#c3c5ed", 0.58);
      alpha(load, () => {
        const drop = ease(0.75, 1, cycle);
        const visible = ease(0.75, 0.80, cycle) * (1 - ease(0.94, 1, cycle));
        const x = 217 - 15 * drop;
        const y = 196.9 + 10.5 * drop - 3.2 * Math.sin(Math.PI * drop);
        alpha(visible, () => {
          crystal(x, y, 0.95 - 0.13 * drop, drop * 2.5 + 0.35, "#ffd28f", 1);
          facetGlint(x - 1, y - 1.9, 1.6, dark * (1 - drop) * 0.78, "#ffe0a168");
        });
      });

      paint("M170 206 Q181 211 195 212 Q213 212 229 204 L227 209 Q211 217 191 216 Q177 216 170 210Z",
        linear(179, 204, 182, 216, metal("#db9c76"), metal("#a26367"), metal("#69435a")), ink, 0.9);
      line("M173 208 Q188 215 208 212 Q219 210 226 207",
        mix(metal("#ffca99"), "#ffc487", dark * kilnLight * 0.53), 0.94);
      alpha(wear, () => line("M176 210 L181 212 M209 213 L215 212", "#86ac91af", 1.35));
    }

    function drawVane(index) {
      const heading = angle + index * Math.PI / 2;
      const faceLight = 0.5 + 0.5 * Math.cos(heading + 1.05);
      const silk = color => tone(mix(color, "#c1a394", wear * 0.44 + wet * 0.14));
      const litSilk = (color, moonColor, light) =>
        mix(silk(color), mix(moonColor, "#b99c9c", wear * 0.22), dark * light);
      const flex = (0.011 + wind * 0.026) * (1 - snow * 0.74) *
        Math.sin(angle * 2 + gust * 2.8 + index * Math.PI / 2);

      // 以帆的局部坐标采样光源，让经过窗前的帆接住暖光。
      function onVane(x, y) {
        const dx = x - hx;
        const dy = y - hy;
        const u = Math.cos(heading) * dx + Math.sin(heading) * dy - 24;
        const v = -Math.sin(heading) * dx + Math.cos(heading) * dy;
        return [24 + Math.cos(flex) * u + Math.sin(flex) * v, -Math.sin(flex) * u + Math.cos(flex) * v];
      }

      saved(() => {
        c.translate(hx, hy);
        c.rotate(heading);
        paint("M4 -3.7 Q12 -5.1 24 -3.4 L32 0.2 L25 4.7 Q12 3.6 3 5Z",
          linear(10, -5, 10, 5, metal("#f7d49b"), metal("#b9785a"), metal("#68445a")), ink, 1.25);
        bolt(16.1, -0.35, 1.4);

        // 帆尖与外描边始终在轴心半径 95 个逻辑单位以内。
        c.translate(24, 0);
        c.rotate(flex);
        c.translate(-24, 0);
        paint(sail, linear(51, -29, 64, 24,
          litSilk(mix("#ffe9bd", "#f2cba8", (1 - faceLight) * 0.55), "#f4ddc8", 0.46 + 0.24 * faceLight),
          litSilk("#f6c38e", "#dcb694", 0.49),
          litSilk("#e8997b", "#c08f87", 0.34),
          litSilk("#a95772", "#815f83", 0.39)), ink, 2.45);

        inside(sail, () => {
          paint("M21 2 Q31 -17 50 -25 C63 -31 79 -24 90 -15 Q67 -22 57 -18 Q39 -12 21 2Z",
            linear(32, -12, 74, -24, "#f9a77c36", "#fff8d7ad", "#ffe5b261"));
          paint("M23 4 Q40 3 56 6 Q68 8 86 -7 C85 7 71 20 59 21 Q41 21 23 4Z",
            linear(48, -3, 53, 22, "#a8526e00", "#a84b6d4e", "#773c655c"));
          paint("M38 -9 Q51 -22 64 -22 Q77 -22 85 -16 Q68 -17 59 -11 Q47 -5 38 -9 Z",
            linear(41, -17, 82, -13, "#fff3d010", "#fff3c47b", "#ffeac426"));
          line("M31 -6 C39 -15 48 -26 60 -25 C69 -26 81 -21 88 -15 M26 6 Q48 20 65 17 Q77 13 84 3",
            silk("#fff0ca"), 0.96);

          for (let i = 0; i < 12; i++) {
            const x = 32 + i * 4.65;
            const bend = fract(i * 0.39);
            line(`M${x} -28 Q${x - 11 + bend * 3} -6 ${x - 14} 23`, "#87476325", 0.54);
          }
          for (let i = 0; i < 20; i++) {
            const x = 25 + grain(1101 + 2 * i) * 62;
            const y = -25 + grain(1102 + 2 * i) * 46;
            line(`M${x} ${y} l${0.6 + 1.4 * grain(1200 + i)} -0.36`,
              i % 3 ? "#fff4d159" : "#7945605b", 0.57);
          }

          line("M40 -4 Q45 -14 52 -20 M48 -7 Q55 -17 63 -22 M56 -10 Q64 -1 67 8 M45 -5 Q48 3 53 11",
            silk("#b67267"), 0.72);

          paint("M60 3 Q64 -1 71 0 Q70 5 67 8 Q63 10 60 3Z",
            linear(61, 0, 69, 8, silk("#fff4c8"), silk("#e29b7d")), silk("#b77474"), 0.65);
          line("M62 4 L67 4.8 L70 1 M67 4.8 L66 7.3", silk("#c38278"), 0.56);

          saved(() => {
            c.setLineDash([1.05, 1.9]);
            line("M29 5 Q46 16 61 16 Q73 16 80 6 M30 -6 Q43 -24 58 -24 Q73 -25 85 -15",
              silk("#f8dcae"), 0.66);
          });

          alpha(wear, () => {
            paint("M42 4 Q46 2 49 3 L52 9 Q48 12 44 9Z", silk("#dbab93"), "#99667c86", 0.64);
            line("M43.5 5 L45 4.3 M45 8 L46.8 7.4 M48 10 L49.5 9.3", "#fff0cebe", 0.58);
            line("M66 17 L69 15 Q68 18 71 18 M79 -19 L82 -18 L83 -15", "#804f6999", 0.65);
          });

          alpha(wet, () => {
            paint("M49 -20 Q59 -26 71 -21 Q64 -21 60 -18 Q53 -17 49 -20 Z", "#ffece287");
            oval(73, -12, 1.6, 0.86, "#fff8e4af", "#9f696c73", 0.49, -0.36);
            oval(52, 8, 0.96, 0.6, "#fff3df91");
          });

          alpha(dark * lantern, () => {
            const [x, y] = onVane(97, 167);
            paint(sail, radial(x, y, 45, "#ffd28baf", "#ffbd6c61", "#f69c4e28", "#f69c4e00"));
            line(sail, radial(x, y, 34, "#ffe6b5c2", "#ffd08a72", "#ffc07400"), 3.4);
          });
          alpha(dark * kilnLight, () => {
            const [x, y] = onVane(197, 169);
            paint(sail, radial(x, y, 62, "#ffd791d1", "#ffbf6b9a", "#f59c512f", "#f59c5100"));
          });
          alpha(dark, () => {
            const ux = Math.cos(heading + flex);
            const uy = Math.sin(heading + flex);
            const lightX = -0.58 * ux - 0.815 * uy;
            const lightY = 0.58 * uy - 0.815 * ux;
            const upperX = 56 + lightX * 30;
            const upperY = -4 + lightY * 30;
            const lowerX = 56 - lightX * 32;
            const lowerY = -4 - lightY * 32;
            paint(sail, linear(upperX, upperY, lowerX, lowerY, "#c8dffc40", "#c8dffc19", "#c8dffc00"));
            line(sail, linear(upperX, upperY, lowerX, lowerY,
              "#ebf4ffd6", "#cedff8a4", "#a8bce476", "#a6aeda27"), 4.2);
          });
        });

        line("M20 2 C35 3 49 -8 64 -12 Q79 -18 89 -14", silk("#844e5e"), 3.2);
        line("M20 1.2 C35 2 49 -9 64 -13 Q78 -18.5 89 -14.4", metal("#dba874"), 1.8);
        line("M28 1 C47 -3 62 -15 82 -15.7", metal("#ffdfa4"), 0.7);
        alpha(dark, () => {
          const [x, y] = onVane(98, 171);
          line("M28 0.6 C47 -3.4 62 -15.2 82 -15.7",
            radial(x, y, 37, "#ffdc9acd", "#ffc37768", "#ffc37700"), 1.1);
        });
        bolt(27, 1.1, 1.25);
        bolt(57.5, -10.9, 1.15);
        bolt(84, -15.2, 1.03);
      });
    }

    function drawHub() {
      oval(hx, hy + 1.5, 13, 11.9, tone("#34283f"), ink, 1.7);
      oval(hx, hy, 12, 12,
        linear(hx - 9, hy - 11, hx + 8, hy + 12, metal("#f8d18d"), metal("#d79d6c"), metal("#986368"), metal("#60445a")),
        ink, 1.45);
      oval(hx, hy, 7.9, 7.9, enamel("#497d89"), metal("#f1c485"), 0.95);
      for (let i = 0; i < 4; i++) {
        const theta = angle + i * Math.PI / 2 + Math.PI / 4;
        bolt(hx + Math.cos(theta) * 9.75, hy + Math.sin(theta) * 9.75, 1.03);
      }
      saved(() => {
        c.translate(hx, hy);
        c.rotate(angle);
        paint("M0 -6.1 Q3.7 -4.1 5.5 -0.6 Q3.8 3.2 0.4 5.7 Q-3.4 3.9 -5.3 0.3 Q-3.6 -3.6 0 -6.1 Z",
          linear(-4.7, -5, 5.2, 5.6, tone("#d0f3d9"), tone("#72c2b2"), tone("#366780")), ink, 0.9);
        paint("M0 -5.2 L1.2 -0.5 L-4.3 0.2Z", tone("#d9f5d7"));
        paint("M1.2 -0.5 L4.5 -0.7 L0.4 4.8Z", enamel("#397487"));
        line("M-4.1 0.2 L1.2 -0.5 L0 -5.0", "#e8fbd6b8", 0.65);
      });
      line("M93.7 98.2 A10.5 10.5 0 0 1 105.6 92.6", mix(metal("#ffeeb7"), "#dce8f3", dark * 0.63), 0.95);
    }

    saved(() => {
      c.lineJoin = "round";
      c.lineCap = "round";
      c.setLineDash([]);
      c.lineDashOffset = 0;
      drawChimney();
      drawTower();
      drawDoor();
      drawAnnex();
      drawRoof();
      drawAnnexRoof();
      drawMoonEdges();
      drawRotorShadow();
      drawBelt();
      drawBracketAndPipe();
      drawCrystalKiln();
      for (let i = 0; i < 4; i++) drawVane(i);
      drawHub();
    });
  }
});