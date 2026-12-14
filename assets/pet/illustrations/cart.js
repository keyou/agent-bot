Kaka.define({
  type: "object",
  name: "丰收货车",
  use: "harvest",

  draw(c, env, r, a) {
    env = env || {};
    r = r || {};

    const tau = Math.PI * 2;
    const sin = Math.sin;
    const cos = Math.cos;
    const finite = (x, fallback = 0) => Number.isFinite(x) ? x : fallback;
    const unit = x => Math.max(0, Math.min(1, x));
    const mix = (x, y, u) => x + (y - x) * u;
    const fract = x => x - Math.floor(x);
    const ease = (lo, hi, x) => {
      const u = unit((x - lo) / (hi - lo));
      return u * u * (3 - 2 * u);
    };
    const grain = i => fract(sin(i * 127.1 + 34.23) * 43758.5453);
    const time = finite(r.time);
    const running = r.action === "use";
    const rain = !!env.rain || env.sky === "rain";
    const snowy = !!env.snow || env.sky === "snow";
    const dark = !!env.night;
    const wind = unit(finite(env.wind));
    const phase = unit(finite(r.phase));
    const stageWear = r.stage === "worn" ? .68 + .31 * phase :
      r.stage === "used" ? .29 + .28 * phase : .02 + .13 * phase;
    const wear = Math.max(stageWear, unit(finite(r.wear)));
    const distance = finite(env.kakaDistance,
      Math.hypot(finite(env.kakaDx, Infinity), finite(env.kakaDy, Infinity)));
    const visitor = !!env.hover || (!!env.kakaPresent && distance < 86);

    let speed = Number(running);
    let wheelPhase = running ? fract(time * 1.13) : .12;
    let roadPhase = running ? fract(time * 1.37) : 0;
    let wet = Number(rain);
    let snow = Number(snowy);
    let night = Number(dark);
    let thrust = 0;
    let greetingAge = visitor ? fract(time * .27) * 3.7 : 4;

    if (a && a.state) {
      const state = a.state.harvestPickup || (a.state.harvestPickup = {
        time, speed, wheelPhase, roadPhase, wet, snow, night,
        visitor: false,
        greetingAge: 4
      });
      const dt = Math.max(0, Math.min(.075, finite(a.dt, time - state.time)));
      const follow = (value, target, rate) => mix(value, target, 1 - Math.exp(-rate * dt));
      speed = follow(state.speed, speed, running ? 4.6 : 5.7);
      thrust = Number(running) - speed;
      wheelPhase = fract(state.wheelPhase + dt * speed * 1.16);
      roadPhase = fract(state.roadPhase + dt * speed * 1.39);
      wet = follow(state.wet, wet, rain ? 3.1 : .84);
      snow = follow(state.snow, snow, snowy ? 1.36 : .79);
      night = follow(state.night, night, 3.4);
      greetingAge = visitor && !state.visitor ? 0 : Math.min(4, state.greetingAge + dt);
      Object.assign(state, { time, speed, wheelPhase, roadPhase, wet, snow, night, visitor, greetingAge });
    }

    const sun = (env.sun || env.sky === "sun" || !env.sky ? 1 : .66) *
      (1 - .42 * night) * (1 - .30 * wet);
    const road = roadPhase * tau;
    const rearBump = ((1 + sin(road - 1.28)) * .5) ** 3;
    const frontBump = ((1 + sin(road + 1.06)) * .5) ** 3;
    const roadForce = 1 + .26 * wet + .16 * wear;
    const bob = speed * (1.15 - 2.6 * (rearBump + frontBump)) * roadForce;
    const pitch = .042 * speed * (rearBump - frontBump) * roadForce - .03 * thrust;
    const drift = .84 * speed * sin(road - .54);
    const rearSquash = speed * (.012 + .060 * rearBump);
    const frontSquash = speed * (.011 + .068 * frontBump);
    const cargoLean = speed * (.74 * sin(road - 1.68) + .26 * sin(road * 2 - .6));
    const leafBreeze = (.17 + .83 * wind) * (1 - .33 * snow) *
      (.70 * sin(time * 2.7) + .30 * sin(time * 5.1 + 1.2));
    const salute = ease(.02, .29, greetingAge) * (1 - ease(.91, 1.38, greetingAge));

    function tone(first, last, u) {
      const x = parseInt(first.slice(1), 16);
      const y = parseInt(last.slice(1), 16);
      const channel = n => Math.round(mix((x >> n) & 255, (y >> n) & 255, unit(u)));
      return `rgb(${channel(16)},${channel(8)},${channel(0)})`;
    }

    function linear(x, y, xx, yy, stops) {
      const g = c.createLinearGradient(x, y, xx, yy);
      for (const [offset, color] of stops) g.addColorStop(offset, color);
      return g;
    }

    function radial(x, y, start, xx, yy, end, stops) {
      const g = c.createRadialGradient(x, y, start, xx, yy, end);
      for (const [offset, color] of stops) g.addColorStop(offset, color);
      return g;
    }

    function shape(path, fill, stroke, width = 1) {
      const p = typeof path === "string" ? new Path2D(path) : path;
      if (fill) {
        c.fillStyle = fill;
        c.fill(p);
      }
      if (stroke) {
        c.strokeStyle = stroke;
        c.lineWidth = width;
        c.stroke(p);
      }
    }

    function line(path, ink, width = 1) {
      shape(path, null, ink, width);
    }

    function oval(x, y, rx, ry, fill, stroke, width = 1, angle = 0) {
      const p = new Path2D();
      p.ellipse(x, y, rx, ry, angle, 0, tau);
      shape(p, fill, stroke, width);
    }

    function local(x, y, angle, draw, sx = 1, sy = sx) {
      c.save();
      c.translate(x, y);
      c.rotate(angle);
      c.scale(sx, sy);
      draw();
      c.restore();
    }

    function clip(path, draw) {
      c.save();
      c.clip(typeof path === "string" ? new Path2D(path) : path);
      draw();
      c.restore();
    }

    function opacity(value, draw) {
      c.save();
      c.globalAlpha *= unit(value);
      draw();
      c.restore();
    }

    function rivet(x, y, size = 1, pale = "#c3c7ab") {
      oval(x, y, size + .28, size + .25, "#46363a");
      oval(x - .14, y - .22, size * .69, size * .64, pale);
      line(`M${x - size * .45} ${y + .23} l${size * .86} -.34`, "#68706a", .41);
    }

    const side = new Path2D(
      "M23 135 Q25 125 36 123 L89 124 Q106 128 124 125 L155 122 " +
      "Q173 118 189 123 L211 131 Q223 133 226 144 L229 161 Q229 172 218 181 " +
      "L212 188 C209 171 201 161 187 161 C171 160 158 172 155 191 " +
      "Q126 195 91 191 C89 173 77 161 60 161 C44 161 33 172 30 188 " +
      "Q20 186 19 173 L18 149 Q18 139 23 135 Z"
    );
    const hood = new Path2D(
      "M151 126 Q160 119 177 114 L195 107 Q203 104 214 109 L229 115 " +
      "Q239 119 240 128 L226 142 Q217 146 209 141 Q201 135 189 133 L161 131 Q154 131 151 126 Z"
    );
    const grilleFace = new Path2D(
      "M209 142 Q212 135 224 130 L233 125 Q239 123 241 131 L241 151 " +
      "Q242 160 235 166 L220 180 Q215 185 211 181 Q211 170 207 160 Q205 150 209 142 Z"
    );
    const roof = new Path2D(
      "M92 80 C94 71 102 63 113 60 Q124 57 140 57 Q153 50 162 49 " +
      "Q174 48 180 58 L182 64 Q182 68 177 66 Q172 60 164 63 L149 72 " +
      "C141 76 121 73 109 76 Q102 77 97 82 Q93 84 92 80 Z"
    );
    const sideGlass = new Path2D(
      "M99 118 L102 90 Q104 81 114 80 L138 77 Q143 77 146 83 L164 116 " +
      "Q166 121 160 122 Q133 125 104 123 Q98 123 99 118 Z"
    );
    const frontGlass = new Path2D(
      "M149 77 Q156 70 170 64 Q175 63 178 69 L195 102 Q196 105 192 107 " +
      "L175 117 Q172 119 170 115 Z"
    );
    const bedWall = new Path2D(
      "M22 123 Q33 116 55 116 Q76 116 97 119 Q103 119 102 124 L99 144 " +
      "Q98 151 92 153 Q58 156 32 156 Q24 155 22 147 L20 130 Q19 126 22 123 Z"
    );

    function wheel(x, y, size, spin, squash, far) {
      local(x, y, 0, () => {
        const tyre = new Path2D(
          "M0 -28 C13 -28.5 24 -20 27 -8 C29.1 1 27.8 13 21.5 20.5 " +
          "C16 26.5 9 28 0 28 C-9.4 28 -17.2 25.6 -22.5 19 " +
          "C-29 11.2 -29.2 .8 -26.8 -8.5 C-23.6 -20.7 -13 -28.2 0 -28 Z"
        );
        shape("M-24 -17 C-17 -28 -4 -32 8 -31 Q23 -31 29 -18 " +
          "C37 -5 33 12 25 20 Q20 25 10 27 L0 25 Z",
        linear(-5, -31, 21, 25, [[0, "#535950"], [.43, "#36393d"], [1, "#201e28"]]),
        "#24212a", 1.28);
        shape(tyre, radial(-11, -16, .8, 1, 2, 35, [
          [0, tone("#6c766c", "#505365", .67 * night + .24 * wet)],
          [.43, "#444950"], [.76, "#2e303a"], [1, "#24212b"]
        ]), "#24212b", 1.22);
        clip(tyre, () => {
          for (let i = 0; i < 18; i++) {
            const angle = spin + i * tau / 18;
            local(0, 0, angle, () => {
              shape("M22.4 -3.2 L25.9 -4.6 L29.6 -3.2 L29.7 .1 L25.5 1.4 L22.1 -.08 Z",
                "#262630");
              opacity(.24 + .76 * (.5 - .5 * sin(angle)), () => {
                shape("M23.1 -.92 L25.9 -2.55 L29 -1.35 L28.7 .44 L25.9 1.55 L23.16 .74 Z",
                  tone("#66706a", "#44515e", .45 * night + .37 * wet));
                line("M23.6 -.9 L26 -2 L28.45 -1.2", "#c2d0b897", .46 + .19 * wet);
              });
              if (!far) {
                opacity(wear * (.28 + .49 * grain(41 + i)), () => {
                  line("M24.7 1.6 l2.15 .54 M25.8 2.8 l1.6 .49", "#af8868", .68);
                });
                opacity(snow * (.23 + .58 * grain(76 + i)), () => {
                  line("M25.15 -1.6 q1.45 .34 2.88 1.1", "#dbe9dc", 1.24);
                });
              }
            });
          }
        });
        oval(0, 0, 22.75, 22.75, null, "#20232b", 1.29);
        line("M-21 -6 Q-17 -18 -5 -21.1 M-20 9 Q-17 17 -10 19.4", "#a8b5a180", .92);
        line("M5 21 Q15 19.9 20 12.3", "#a58a7b6c", .78);
        opacity(wet * .75, () => {
          line("M-20 -7 Q-16 -16 -10 -19 M-20.5 8 L-19.2 11", "#c2e0d3", .9);
        });
        oval(0, 0, 16.9, 17.2, linear(-11, -17, 8, 17, [
          [0, "#e4ddbc"], [.25, "#a7af96"], [.51, "#5c6765"], [.80, "#adb39d"], [1, "#67686b"]
        ]), "#26252d", 1.14);
        oval(0, 0, 14.05, 14.3, linear(-7, -13, 5, 14, [
          [0, "#293838"], [.57, "#3e5552"], [1, "#5b6e67"]
        ]), "#ede0b78c", .67);
        local(0, 0, spin, () => {
          for (let i = 0; i < 5; i++) {
            local(0, 0, i * tau / 5, () => {
              shape("M4 2.35 Q6 -.1 7.5 -3.65 Q10.7 -4 13.2 -1.7 " +
                "Q14.9 .35 12.1 2.4 Q8.7 4.2 4 2.35 Z",
              linear(0, -4, 4, 5, [[0, "#ece3c5"], [.44, "#b9b99e"], [1, "#738279"]]),
              "#344544", .59);
              line("M7.7 -2.7 Q10.6 -2.95 12.3 -1.32", "#fff2c499", .53);
            });
          }
          oval(0, 0, 6.15, 6.2, "#798779", "#343538", .79);
          oval(0, 0, 4.6, 4.72, linear(-3, -4, 2, 5, [
            [0, "#ffd09a"], [.50, "#c57550"], [1, "#74433e"]
          ]), "#4c3c3c", .67);
          shape("M-2.9 .7 C-3 -1.2 -.5 -2.8 2.8 -2.55 Q2.5 1.5 -1.7 2.45 Z", "#ebc28d");
          line("M-2.05 1.5 L1.52 -1.54", "#925f45", .63);
          oval(13.1, 7.2, .89, .73, "#303939");
        });
      }, size * .906, size * (1 - squash));
    }

    function suspension(x, wheelY, front) {
      const dx = x - 126;
      const dy = (front ? 165 : 164) - 167;
      const ax = 126 + drift + dx * cos(pitch) - dy * sin(pitch);
      const ay = 167 + bob + dx * sin(pitch) + dy * cos(pitch);
      const bx = x + (front ? 4 : -5);
      const length = Math.hypot(bx - ax, wheelY - ay);
      local(ax, ay, Math.atan2(wheelY - ay, bx - ax) - Math.PI / 2, () => {
        line(`M0 -1 L0 ${length}`, "#25262e", 7);
        line(`M-.5 1 L-.5 ${length - 2}`, "#9eafa4", 2.1);
        for (let i = 0; i < 6; i++) {
          const y = 2.4 + i * (length - 7) / 6;
          line(`M-3.6 ${y + 1.2} Q.2 ${y + 2.5} 3.5 ${y}`, "#353339", 2.57);
          line(`M-3.6 ${y + .65} Q.2 ${y + 1.95} 3.5 ${y - .55}`, "#c89467", 1.34);
        }
        rivet(0, .75, 1.28);
      });
    }

    function frame() {
      shape("M29 174 L202 164 L220 171 Q216 183 205 192 L159 196 L63 198 Q41 198 30 191 Z",
        linear(0, 163, 0, 200, [[0, "#503a36"], [.55, "#262830"], [1, "#38363a"]]), "#32262d", 1.32);
      shape("M26 188 Q29 166 45 160 Q62 153 77 164 Q88 172 93 189 L83 198 L32 198 Z " +
        "M152 192 C155 172 165 158 184 157 C200 156 211 169 215 187 L205 193 L184 197 Z",
      "#26252e");
      line("M33 182 Q43 163 60 162 Q73 163 82 175 M159 182 Q166 163 185 161 Q202 162 210 180",
        "#896f61", 1.07);
      shape("M19 162 Q24 160 31 163 L32 173 Q27 178 20 176 Q15 173 16.5 166 Z",
        linear(18, 162, 28, 176, [[0, "#bebfa4"], [.57, "#758076"], [1, "#43434a"]]),
        "#453b40", 1.11);
      line("M18.6 165 L26 165.3", "#e6dabc", .93);
    }

    function bedInterior() {
      shape("M24 124 L41 110 Q46 104 54 103 L99 103 Q106 105 108 109 L107 128 " +
        "L94 142 L30 143 Z",
      linear(0, 101, 0, 144, [[0, "#c19465"], [.22, "#a3704d"], [.52, "#795541"], [1, "#453638"]]),
      "#623f35", 1.25);
      shape("M30 124 L46 112 Q49 109 56 109 L100 108 L104 113 L96 130 L39 137 Z",
        linear(0, 106, 0, 134, [[0, "#63725a"], [.44, "#4e594b"], [1, "#373e37"]]), "#674c3a", .97);
      line("M44 110 Q68 104 99 107 M34 122 L45 113 M45 133 Q59 127 73 129",
        "#e7b884bd", 1.04);
      line("M42 125 Q62 118 78 120 M52 129 Q74 121 94 121", "#9a9569", .61);
    }

    function glass(p, front) {
      shape(p, linear(111, 68, 132, 126, [
        [0, tone("#b9decd", "#546f7c", night)],
        [.39, tone("#79a7a8", "#355465", night)],
        [.73, tone("#496f7b", "#303e50", night)],
        [1, tone("#394b56", "#3b3946", night)]
      ]), "#414347", 2.4);
      clip(p, () => {
        if (front) {
          shape("M151 103 Q167 97 180 99 Q189 98 199 93 L202 110 L175 124 L159 116 Z", "#293d498f");
          shape("M160 110 Q167 105 175 106 L181 112 L171 117 Z", "#bca084b0");
          line("M169 106 Q175 101 181 104", "#293843", 1.72);
        } else {
          shape("M101 121 Q100 110 112 107 Q120 102 125 104 Q129 106 129 117 L142 121 L141 128 Z",
            linear(112, 102, 124, 125, [[0, "#cca477"], [.57, "#966d57"], [1, "#57464a"]]));
          line("M112 107 Q118 104 123 107 L125 117", "#edc78e9c", .93);
          shape("M144 121 L148 111 L169 110 L174 129 Z", "#3e4449");
          oval(150, 108.5, 6.8, 3.12, null, "#293b40", 1.82, -.56);
          line("M149 109 L152 117", "#c1a98d9d", 1.26);
          oval(137.7, 116.5, 2.8, 3.6, "#806852", "#544d43", .52, -.3);
          line("M136.8 113.9 l2 -.65", "#cca884", .57);
        }
        opacity(.44 + .46 * sun, () => {
          shape(front ?
            "M151 73 L165 66 Q164 89 177 118 L171 123 Q159 100 151 73 Z " +
            "M170 63 L175 64 Q176 83 190 109 L186 113 Q176 93 170 63 Z" :
            "M99 77 L124 74 Q117 89 97 112 L94 98 Z " +
            "M130 74 L140 75 Q130 89 101 121 L96 121 Q118 97 130 74 Z",
          linear(113, 75, 168, 119, [[0, "#f0ffdd88"], [.51, "#dcfae348"], [1, "#f9e6ba0b"]]));
          line(front ? "M157 75 Q163 70 172 68 M190 101 l1.7 2.8" :
            "M105 96 L106 87 Q112 83 120 83 M132 81 L139 80",
          "#e9f8d4b7", .81);
        });
        opacity(night * .78, () => {
          const x = front ? 175 : 143;
          const y = front ? 111 : 119;
          oval(x, y, 29, 21, radial(x, y, 1, x, y, 27, [
            [0, "#ffc7859d"], [.47, "#ffb36b48"], [1, "#ffb36b00"]
          ]));
          if (!front) oval(146, 115.8, 1.24, .79, "#ffd596");
        });

        const sweep = fract(time * .61);
        const swing = ease(.07, .32, sweep) * (1 - ease(.36, .66, sweep));
        const wiperAngle = -2.96 + 1.29 * swing * ease(.07, .58, wet);
        if (wet > .005) {
          for (let i = 0; i < 22; i++) {
            const x = (front ? 150 : 99) + (front ? 47 : 66) * grain(120 + i * 3);
            const y = (front ? 67 : 79) + (front ? 52 : 47) *
              fract(grain(123 + i * 7) + (i % 4 === 0 ? time * .12 : 0));
            const dir = Math.atan2(y - 111, x - 183);
            const reach = Math.hypot(y - 111, x - 183);
            const washed = front && reach > 5 && reach < 33 && dir > -3.04 &&
              dir < -2.96 + 1.29 * ease(.07, .32, sweep);
            const fade = washed ? .05 + .72 * ease(.48, .97, sweep) : .86;
            const size = .35 + .62 * grain(97 + i * 31);
            opacity(wet * fade, () => {
              oval(x, y, size * .76, size * 1.32, "#2640508d", null, 1, -.39);
              line(`M${x - size * .44} ${y - size * .61} l${size * .43} ${-size * .40}`,
                "#ecffefc1", .5);
            });
          }
        }
        if (front) {
          local(183, 111, wiperAngle, () => {
            line("M1 0 L14 -1.3 L23 1.08", "#2b343c", 1.39);
            line("M10 .83 Q20 1.27 28 2.3", "#252c30", 2.02);
            line("M10 .31 Q20 .88 28 1.95", "#acbcb0ad", .55);
          });
          oval(183, 111, 1.8, 1.36, "#38454a", "#8e9f99", .58);
        }
        opacity(snow * .77, () => {
          line(front ? "M152 77 Q162 68 174 66 M187 90 l5.8 11" :
            "M103 98 L103.5 90 Q105 85 111 84 M113 82 Q124 80 133 80",
          "#dcece2", 1.35);
        });
      });
      if (!front) {
        line("M116 80 L115.4 122", "#43504b", 2.72);
        line("M115.21 83 L114.72 121", "#a1af99", .62);
      }
    }

    function cab() {
      shape("M90 126 L96 85 Q98 72 106 67 Q115 60 142 61 L159 54 Q170 51 178 60 " +
        "L198 99 Q203 107 197 111 L175 127 Q158 134 111 133 Z",
      linear(103, 62, 173, 135, [
        [0, tone("#fff0c8", "#d0cec6", night)],
        [.52, tone("#daccac", "#9eaaa9", night)], [1, "#938973"]
      ]), "#5a4b43", 1.75);
      shape("M92 124 Q113 128 141 125 L171 121 L176 127 Q137 140 91 131 Z",
        "#8d493b", "#71413a", 1);
      glass(sideGlass, false);
      glass(frontGlass, true);
      line("M146 76 L168 115 M174 119 L195 107", "#f4e7bfba", 1.26);

      shape(roof, linear(117, 49, 125, 83, [
        [0, tone("#fff7dc", "#d3d5d3", night)],
        [.43, tone("#f4e5c1", "#b1b8b6", night)],
        [.72, tone("#d9c49d", "#939e9e", night)], [1, "#a68c77"]
      ]), "#69554c", 1.55);
      clip(roof, () => {
        shape("M93 75 Q106 66 132 65 Q147 64 160 55 Q172 51 180 61 L185 54 L163 46 L106 57 Z",
          "#ffffe86c");
        opacity(.66 * sun + .25 * wet, () => {
          line("M99 71 Q110 63 133 63 Q149 62 162 53 Q169 51 174 55", "#fffde7", 1.18);
          line("M153 62 Q165 54 173 58", "#ffffedab", .67);
        });
        for (let i = 0; i < 22; i++) {
          const x = 94 + 86 * grain(i + 869);
          const y = 51 + 30 * grain(i + 902);
          opacity(.24 + .33 * wear, () => {
            line(`M${x} ${y} l${1 + 3 * grain(i + 920)} -.47`,
              i % 2 ? "#a19780" : "#fffbe3", .47);
          });
        }
        opacity(wet * .66, () => {
          line("M99 74 Q111 67 129 67 M140 65 Q146 63 152 60 M159 59 Q169 54 175 59",
            "#eafaf0", .76);
        });
      });
      line("M94 81 Q102 73 118 73 Q139 74 148 70 L163 62 Q173 58 179 64", "#937761", 1.07);
      line("M103 75 Q115 71 132 72", "#fff2d1a1", .77);
      opacity(snow, () => {
        shape("M94 74 Q96 69 101 66 Q101 63 108 62 Q111 59 117 59 Q120 55 126 57 " +
          "Q132 55 138 56 L146 53 Q151 48 157 49 Q162 45 170 48 Q176 48 179 54 " +
          "Q182 57 179 60 Q175 60 172 56 Q168 55 165 56 Q160 55 153 60 Q147 64 141 63 " +
          "Q134 66 129 64 Q123 66 118 65 Q111 66 107 69 Q102 69 98 75 Q95 78 94 74 Z",
        linear(125, 48, 128, 75, [[0, "#fafff5"], [.53, "#e5eee6"], [1, "#b1cecc"]]),
        "#8fa6a39f", .66);
        line("M102 66 Q106 63 111 63 M151 53 Q156 50 161 51 M168 50 Q173 50 176 54",
          "#ffffffda", .95);
      });
    }

    function paint() {
      const patina = .66 * wear + .25 * night;
      shape(side, linear(71, 120, 75, 195, [
        [0, tone("#ffb479", "#c68569", patina)],
        [.24, tone("#ed7d4d", "#ae6653", patina)],
        [.56, tone("#c64c43", "#a45248", .70 * wear)],
        [.83, tone("#9a383d", "#743d42", patina)],
        [1, "#65353c"]
      ]), "#62383b", 1.8);
      clip(side, () => {
        shape("M20 137 Q44 128 69 130 Q111 136 174 124 Q190 124 211 133 L211 143 " +
          "Q191 138 157 140 Q103 149 64 143 Q34 138 18 146 Z",
        linear(114, 127, 114, 147, [[0, "#ffd193ae"], [.54, "#ffa86e60"], [1, "#ffc18000"]]));
        shape("M17 153 Q53 146 92 154 Q147 158 212 147 L220 156 Q184 171 123 167 " +
          "Q71 161 18 173 Z", linear(88, 151, 89, 171, [
          [0, "#762b3724"], [.54, "#702b3c4f"], [1, "#722b3b06"]
        ]));
        shape("M18 180 Q41 175 67 183 Q127 200 176 177 L215 171 L217 197 L17 205 Z", "#5c353d61");
        opacity(.34 + .56 * sun, () => {
          line("M102 135 Q125 137 149 131 M106 183 Q126 185 146 180", "#ffc28dab", 1.04);
        });
        for (let i = 0; i < 49; i++) {
          const x = 23 + 189 * grain(i + 6);
          const y = 127 + 67 * grain(i + 81) ** .72;
          opacity((.14 + .27 * wear) * grain(i + 177), () => {
            line(`M${x} ${y} l${.58 + grain(i + 136) * 3.5} ${grain(i + 16) * .85 - .49}`,
              i % 3 ? "#ffd694" : "#753d40", .46 + grain(i + 42) * .45);
          });
        }
        for (let i = 0; i < 28; i++) {
          const x = 20 + 194 * grain(i + 322);
          const y = 161 + 33 * grain(i + 354) ** .66;
          const s = .36 + grain(i + 401) * 1.45;
          opacity(ease(.21, .94, wear) * (.29 + .53 * grain(i + 428)) * (1 - .53 * snow), () => {
            oval(x, y, s, .58 * s, tone("#b58762", "#653f35", wet), null, 1, -.27);
          });
        }
        opacity(wet, () => {
          line("M102 138 Q124 141 149 135 Q163 134 176 129 M115 173 l15 .35 M145 172 l9 -1.5",
            "#cbeae39f", 1.21);
          for (let i = 0; i < 11; i++) {
            const x = 92 + 110 * grain(274 + i * 6);
            const y = 130 + 43 * fract(grain(351 + i * 13) + (i % 3 ? 0 : time * .17));
            line(`M${x} ${y} q-.25 1.2 -.63 ${1.58 + grain(390 + i) * 2.55}`,
              "#693e4e65", .8);
            line(`M${x - .35} ${y} l-.41 1.26`, "#f1fce49f", .53);
          }
        });
      });

      shape("M101 135 Q126 138 158 131 Q163 131 164 136 L158 154 Q149 164 146 182 " +
        "Q123 187 105 183 Q100 181 99 172 L96 143 Q96 137 101 135 Z",
      null, "#793e3d", 1.12);
      line("M101 137 Q125 140 155 133 M99 148 L101 172 Q102 180 106 181 Q129 184 145 180",
        "#ffb47e94", .71);
      shape("M124 143 Q131 139 139 140 Q143 141 141 144 Q136 148 127 148 Q122 146 124 143 Z", "#783e3d");
      shape("M125 143 Q131 141 138 141 Q142 141 140 143 Q134 146 126 146 Z",
        linear(0, 140, 0, 147, [[0, "#e7ddbd"], [.52, "#b5b09a"], [1, "#70716b"]]), "#6e5548", .55);
      rivet(126.5, 144.4, .63);
      shape("M124 158 Q132 150 139 154 Q138 163 128 166 Q124 165 124 158 Z", "#a95847", "#e3ad7d8a", .62);
      shape("M127 163 Q126 156 136 154 Q136 160 127 163 Z", "#ecd5a6");
      line("M127.9 161.8 L133.9 156.2", "#a7664c", .61);
      opacity(ease(.26, .81, wear), () => {
        line("M102 178 l2.3 1.9 l5.7 .88 M148 171 l-2.13 4.1 M107 147 l-4.25 2.25 " +
          "M148 178 l-2.2 3.7 M28 156 l-3 4.2", "#edbe8eaa", .89);
        line("M104 180 l4.9 .9 M145 177 l-1.28 2.38 M106 148 l-2.61 1.29", "#683e41", .76);
      });

      shape("M20 145 Q22 142 26 144 L27 150 Q26 156 21 155 Q19 152 20 145 Z",
        "#553737", "#4c3338", .77);
      shape("M21.1 146 Q23 144.5 25 146 L25.1 150 Q24.5 153.4 21.8 152.4 Z",
        linear(21, 144, 24, 154, [
          [0, tone("#fcbc87", "#ffd3a2", night)], [.36, "#e97753"], [1, "#93443d"]
        ]));
      line("M21.8 146.9 l2.13 -.36", "#ffded992", .57);
    }

    function lamp(x, y, size) {
      local(x, y, -.26, () => {
        oval(.61, .68, 8.65, 8.05, "#56393a", "#3c3032", .88);
        oval(0, 0, 7.5, 7.14, linear(-4, -7, 4, 7, [
          [0, "#fff2cc"], [.28, "#c1c5a6"], [.65, "#7c857a"], [1, "#b98f6f"]
        ]), "#64574f", .71);
        oval(-.17, 0, 5.96, 5.75, radial(-1.8, -2.5, .3, .3, .6, 7.2, [
          [0, "#fffde2"], [.38, tone("#f4e8b1", "#ffe298", night)],
          [.72, tone("#c4be90", "#f6b65e", night)], [1, tone("#897e66", "#b96b44", night)]
        ]), "#78705b", .62);
        for (let i = -2; i <= 2; i++) {
          line(`M${i * 1.58} -3.55 Q${i * 1.54 - .49} -.18 ${i * 1.64 - .28} 3.5`,
            i % 2 ? "#95826987" : "#fffce2a8", .47);
        }
        line("M-4 -2.05 Q-2.45 -4.55 .25 -4.39", "#fffde8d0", .81);
      }, size * .88, size);
    }

    function frontEnd() {
      shape(hood, linear(177, 105, 203, 142, [
        [0, tone("#ffc891", "#d29475", .61 * wear + .29 * night)],
        [.33, tone("#f99e69", "#b97860", .62 * wear + .26 * night)],
        [.63, tone("#ed7e54", "#ac6656", .55 * wear + .32 * night)],
        [1, "#ac5347"]
      ]), "#854b41", 1.32);
      clip(hood, () => {
        shape("M160 123 Q178 120 196 111 Q212 109 224 118 L232 123 Q213 119 201 120 Q185 125 181 131 Z",
          "#ffe0ae64");
        line("M158 126 Q176 121 201 112 Q213 111 232 120", "#ffdfb5bb", .91);
        line("M174 130 Q185 124 196 123 Q206 121 215 124", "#a4514385", .88);
        line("M186 129 Q195 127 204 127 M191 131 L202 130", "#894b4186", .74);
        opacity(wet * .89, () => {
          line("M163 124 Q178 119 185 117 M196 113 Q211 110 225 116", "#edf9ed", .88);
          line("M182 126 Q194 123 208 122", "#ffe7cc9b", 1.39);
          for (let i = 0; i < 8; i++) {
            const x = 171 + 60 * grain(i + 496);
            const y = 111 + 21 * grain(i + 205);
            oval(x, y, .77 + grain(i + 332) * .7, .45, "#905a5896", "#fff3cf9e", .37, -.37);
          }
        });
      });
      opacity(snow * .95, () => {
        shape("M179 118 Q184 114 189 113 Q193 109 198 109 Q203 106 209 108 Q215 108 220 111 " +
          "Q225 111 228 114 Q229 117 224 117 L217 116 Q212 114 209 116 Q205 114 200 117 " +
          "Q193 116 188 119 Q184 118 180 120 Z",
        linear(198, 107, 201, 122, [[0, "#f8fff3"], [1, "#bed7cf"]]), "#a5b3aa9d", .57);
        line("M188 114 Q195 111 201 112 M205 110 Q211 109 216 112", "#ffffffdf", .85);
      });

      shape(grilleFace, linear(211, 131, 236, 170, [
        [0, tone("#cc6751", "#9f6455", .60 * wear + .27 * night)],
        [.49, "#a44d43"], [.79, "#7f3e40"], [1, "#62373d"]
      ]), "#58343a", 1.47);
      clip(grilleFace, () => {
        line("M210 142 Q217 134 230 130 Q238 126 240 132", "#ffcb94ad", 1.06);
        opacity(night * .87, () => {
          oval(224.5, 141.5, 24, 22, radial(224, 141.5, 2, 224, 141.5, 24, [
            [0, "#ffc87f9d"], [.56, "#ffb86a48"], [1, "#ffb86a00"]
          ]));
        });
      });
      shape("M212 156 Q222 152 235 144 Q237 143 237 147 L236 153 Q235 158 230 161 " +
        "L216 170 Q212 172 211 166 L210.5 161 Q210 158 212 156 Z",
      linear(211, 151, 235, 168, [[0, "#30313a"], [.54, "#433d3e"], [1, "#26242e"]]),
      "#b47e62", .94);
      line("M214 158 Q225 153 234 148 M214 161 Q225 156 234 151 " +
        "M215 164 Q224 160 233 154 M216 167 Q225 162 231 158", "#a49e94", 1);
      line("M217 157 L218 166 M226 152 L227 161", "#343139", .69);
      lamp(232.9, 136.7, .78);
      lamp(216.5, 145.35, 1.04);

      shape("M210 173 Q214 172 219 171 L235 158 Q241 155 243 157.5 Q245 160 242 163 " +
        "L223 180 Q217 184 212 183 Q207 181 207.5 177 Q207.5 174 210 173 Z",
      linear(211, 168, 226, 184, [
        [0, "#e9e1c3"], [.27, "#acb6a6"], [.53, "#78867d"], [.80, "#5d6766"], [1, "#42484e"]
      ]), "#464044", 1.18);
      line("M209.5 175 Q214 175 218 173 L238.6 158.65", "#f5eace", .93);
      line("M214 181 Q219 180 222 177 L234 167", "#c5d0ba91", .67);
      rivet(215.3, 177.9, 1.1);
      rivet(239, 161.1, .85);
      shape("M222 174 Q225 172 227 173 L228 176 Q228 180 224 181 " +
        "Q221 181 220.7 178.2 Q220.3 176 222 174 Z " +
        "M223 176.4 Q222 178.2 223.8 178.7 Q225.9 178.5 225.9 176.7 Q225 175.1 223 176.4 Z",
      "#506260", "#3e3b40", .64);
      line("M222 175.6 Q224 173.7 226 174.1", "#c5c9ad", .68);
    }

    function cabbage() {
      local(77.8 - .48 * cargoLean, 97.9 + .42 * cargoLean,
        -.10 - .071 * cargoLean + .052 * leafBreeze, () => {
        const head = new Path2D(
          "M-22 5 Q-27 -3 -21 -9 Q-21 -13 -17 -15 Q-20 -21 -13 -22 " +
          "Q-10 -26 -6 -24 Q-1 -29 4 -26 Q8 -28 13 -23 Q18 -24 20 -18 " +
          "Q26 -19 26 -13 Q30 -8 25 -4 Q30 3 25 8 Q27 14 20 16 " +
          "Q14 22 4 21 Q-8 23 -15 17 Q-23 15 -22 5 Z"
        );
        shape(head, radial(-8, -18, 2, 4, 2, 32, [
          [0, tone("#d0df8d", "#9eb18a", night)],
          [.42, tone("#8cbb70", "#698f72", night)],
          [.73, "#59815b"], [1, "#334e4a"]
        ]), "#425b48", 1.19);
        clip(head, () => {
          shape("M-25 -6 Q-19 -13 -15 -10 Q-14 -17 -8 -17 Q-5 -12 -5 -9 Q0 -5 0 2 " +
            "Q-3 11 5 20 Q-15 24 -24 10 Z",
          linear(-20, -16, -3, 19, [[0, "#a9c37e"], [.43, "#729a68"], [1, "#3f6957"]]),
          "#496c51", .82);
          shape("M6 20 Q12 10 9 3 Q12 -5 15 -8 Q16 -14 22 -14 Q28 -10 24 -5 " +
            "Q30 1 25 9 Q28 16 17 19 Z",
          linear(23, -16, 11, 20, [[0, "#a1ba80"], [.42, "#77a079"], [1, "#446f5d"]]),
          "#4b725c", .78);
          shape("M-17 -14 Q-20 -18 -15 -21 Q-13 -23 -10 -21 Q-8 -26 -3 -24 " +
            "Q3 -27 8 -23 Q14 -24 16 -19 Q19 -19 19 -15 Q15 -14 15 -10 " +
            "Q9 -8 9 -2 Q5 10 3 16 Q0 8 -5 4 Q-8 -4 -12 -5 Q-17 -9 -17 -14 Z",
          linear(-10, -24, 5, 16, [
            [0, tone("#dce69b", "#b1c38e", night)], [.39, "#a9c976"], [.72, "#7ea768"], [1, "#547e59"]
          ]), "#648a5e", .87);
          shape("M-13 -14 Q-5 -20 0 -17 Q6 -21 11 -15 Q7 -12 7 -8 " +
            "Q2 -3 3 9 Q-2 4 -4 -2 Q-12 -6 -13 -14 Z",
          linear(-7, -18, 6, 9, [[0, "#d6db83"], [.55, "#b7ce7f"], [1, "#8db06d"]]),
          "#8aaa67", .73);
          shape("M-23 1 Q-16 -2 -9 6 Q-2 10 2 17 Q7 9 14 7 Q21 3 27 6 " +
            "Q26 16 18 19 Q7 26 -6 22 Q-19 21 -23 11 Z",
          linear(-16, 2, 10, 23, [[0, "#9eb47e"], [.45, "#719a76"], [1, "#426b58"]]),
          "#4d765c", .79);
          line("M3 17 Q2 1 -3 -12 M2 6 Q-4 -.5 -10 -2 M.3 -.8 Q5 -5 8 -11 " +
            "M-2.5 -7 Q-7 -10 -10 -13 M3.1 20 Q-8 13 -18 7 M-7 13 Q-14 14 -18 12 " +
            "M4 20 Q11 11 22 10 M12 14 Q16 15 20 15 M-12 7 Q-15 -1 -21 -4 " +
            "M16 7 Q21 -.8 23 -6",
          "#d5dea1a3", 1.05);
          line("M-16 -16 Q-14 -21 -10 -20 M-7 -22 Q-3 -25 0 -23 M10 -21 Q14 -22 16 -18 " +
            "M-20 4 Q-16 4 -14 6 M17 8 Q22 6 24 7",
          "#edf0b18b", .83);
          for (let i = 0; i < 25; i++) {
            const x = -23 + 48 * grain(i + 892);
            const y = -25 + 43 * grain(i + 941);
            line(`M${x} ${y} q.36 -1.4 1.72 -.89`, i % 3 ? "#e2ebae45" : "#547a5762", .62);
          }
          opacity(wet * .8, () => {
            for (const [x, y, s] of [[-14, -15, 1.16], [-5, -19, .81], [9, -16, 1.38],
              [17, -.5, 1.33], [-13, 9, 1.35], [11, 11, .93]]) {
              oval(x, y, s, s * .69, "#446d667e", "#dff2c9a2", .42, -.41);
              oval(x - .35, y - .32, s * .29, .28, "#f9ffe3d0");
            }
          });
          opacity(snow * .7, () => {
            line("M-15 -20 q3 -1.4 5 -.6 M-6 -23 q2 -.92 4.5 -.41 M8 -24 q2.8 0 3.53 1.6 " +
              "M17 -17 q2.6 -1.1 3.58 .4", "#ecefdb", 1.54);
          });
        });
      });
    }

    function pumpkin() {
      local(46.2 - .45 * cargoLean, 105.2 + .38 * cargoLean, .033 * cargoLean - .04, () => {
        const rind = new Path2D(
          "M-22 -2 C-23 -10 -17 -16 -10 -16 Q-6 -20 .2 -16.9 Q5 -19.6 11 -16 " +
          "C18 -16.6 24 -9 24 -.2 C24 9 19 15 9 16.6 Q2 20 -6.5 17.4 " +
          "C-16 17.8 -22 12 -23 4 Q-23.7 .5 -22 -2 Z"
        );
        const base = radial(-9, -13, .65, 1, 7, 29, [
          [0, tone("#ffdd83", "#ddb87d", night)],
          [.37, tone("#efa547", "#bd853f", night)],
          [.73, "#cb6934"], [1, "#873e31"]
        ]);
        shape(rind, base, "#8b4c34", 1.31);
        clip(rind, () => {
          shape("M-11 -17 C-21 -14 -24 -5 -22 5 C-21 12 -16 17 -10 17 " +
            "Q-16 10 -15 1 Q-16 -11 -7 -17 Z",
          linear(-16, -17, -14, 17, [[0, "#ffce76"], [.54, "#e08a38"], [1, "#a75131"]]));
          shape("M11 -17 Q22 -16 24 -5 Q27 8 17 14 Q13 17 7 16 " +
            "Q16 9 17 0 Q17 -10 11 -17 Z",
          linear(10, -16, 19, 16, [[0, "#f9bb65"], [.5, "#d77b37"], [1, "#9d4933"]]));
          shape("M-5 -18 C-13 -15 -17 -9 -17 .5 C-17 11 -12 18 -5 18 " +
            "Q-9 8 -8 -.3 Q-8 -11 -1 -17 Z",
          linear(-13, -17, -8, 18, [[0, "#ffda84"], [.49, "#eda044"], [.83, "#c06735"], [1, "#9d4a32"]]));
          shape("M5 -17 Q14 -15 16 -.6 Q17 12 8 17 L1 20 Q9 10 8 -.3 Q9 -10 5 -17 Z",
          linear(8, -17, 10, 19, [[0, "#ffca72"], [.43, "#e9943f"], [.83, "#bc5e32"], [1, "#984730"]]));
          shape("M.4 -17 C-6 -16 -10 -9 -10 .7 C-10 11 -6 18 .5 19 " +
            "Q10 20 11 4 Q13 -9 5 -16 Q3 -18 .4 -17 Z",
          radial(-4, -11, .9, 1, 8, 24, [
            [0, tone("#ffe38e", "#edc27b", night)], [.41, "#f5aa48"], [.78, "#d77533"], [1, "#a45134"]
          ]));
          line("M-8 -15 Q-17 -8 -16.5 4 Q-15.5 13 -11 16 M1 -16 Q-10 -13 -9.4 1 " +
            "Q-8.8 12 -5.1 16.9 M7.4 -14 Q13 -8 11.6 3 Q11.1 13 6.7 17 " +
            "M14.2 -13 Q20 -6 19 3 Q18 11 14.4 14.2",
          "#a8532e9e", .79);
          opacity(.41 + .53 * sun, () => {
            line("M-19.8 -3 Q-18.7 -10 -14.2 -12.3 M-14.3 -4 Q-12.2 -12.2 -7.7 -13.8 " +
              "M-6.6 -2.4 Q-5 -11.3 -1.12 -13.2 M10.5 -10.5 Q13 -9 14 -4.4",
            "#fff1a7a4", 1.05);
          });
          for (let i = 0; i < 28; i++) {
            const x = -22 + 46 * grain(i + 527);
            const y = -14 + 32 * grain(i + 613);
            const s = .27 + .48 * grain(i + 321);
            oval(x, y, s, s * .64, i % 3 ? "#f8d58169" : "#a6533566", null, 1, .36);
          }
        });
        shape("M-5 -16.9 Q-1 -19 4 -17.7 Q7 -16.6 10 -15.4 Q4 -14.1 -.5 -14.7 Z", "#946839b8");
        shape("M-2 -16.8 Q.4 -21 -1.4 -25.7 Q2.2 -28 5.4 -25.6 Q4.8 -22.2 4.8 -19.6 " +
          "L7 -17 Q3.1 -15.5 -2 -16.8 Z",
        linear(-2, -26, 6, -16, [[0, "#d3be83"], [.45, "#9a955f"], [1, "#5f724f"]]),
        "#66704b", .87);
        line("M.65 -25.2 Q2 -21.2 .1 -17.4 M3.2 -24.6 Q2.8 -20.5 4 -17.6", "#e6cb8ead", .66);
        oval(2.2, -25.69, 2.6, .88, "#cdc39a", "#9b9b70", .49, -.14);
        line("M4.5 -20.15 Q10 -23.55 13.15 -22.82 Q16.2 -22.35 15.35 -19.88 " +
          "Q14.3 -17.65 12.82 -19.35", "#758658", 1.14);
        opacity(wet * .69, () => {
          line("M-14.7 -8.5 Q-13.7 -11.55 -10.8 -12.6 M-5.2 -8.25 Q-4 -10.5 -2.17 -11.9",
            "#fff3c8", .88);
          oval(-11.8, -7.6, .96, .54, "#fff6caab", null, 1, -.51);
          oval(5.8, -9.7, .68, .56, "#fff5c293");
        });
      });
    }

    function carrot(x, y, angle, size, offset) {
      local(x, y, angle, () => {
        shape("M-4.9 -2.5 C-7.7 -.9 -7.6 4.4 -5.75 8.7 Q-3.9 14 -1.65 20.4 " +
          "Q-.53 24 .85 26.9 Q2.1 24.75 2.64 21.2 Q3.4 16.1 5.3 10.15 " +
          "C7 4.75 8.2 -.2 4.75 -2.45 Q.9 -4 -4.9 -2.5 Z",
        linear(-6, -3, 7, 17, [
          [0, tone("#ffcc7f", "#d3a071", night)], [.34, "#f5a050"], [.69, "#d96537"], [1, "#a43f2e"]
        ]), "#994c31", .93);
        line("M-4.4 .6 Q-6.4 4.2 -3.8 10.1 M-3.15 11.5 l1.3 3.35",
          "#ffdc96ad", .8);
        line("M-5.3 5.4 q1.7 .8 3.42 .41 M2.8 8.7 l2.1 -.61 M-3.5 12.2 l2.2 .44 " +
          "M1.92 14.97 l1.81 -.73 M-.85 19.1 l1.6 .2", "#a55535bb", .63);
        local(.4, -.85, .099 * leafBreeze + .095 * cargoLean + offset, () => {
          shape("M-.7 1.1 Q-2.8 -5.3 -6.5 -7.1 Q-9.3 -7.9 -10.6 -11 Q-8.4 -11.1 -7 -10.1 " +
            "Q-10.1 -13.5 -8.9 -15 Q-5.6 -14.7 -4.5 -10.8 Q-5.5 -16.2 -2.8 -18.35 " +
            "Q-.9 -17.6 -1.65 -13 Q.6 -19.8 3.4 -20.1 Q4.8 -17.2 2.1 -11.7 " +
            "Q6.5 -17.9 8.45 -16.1 Q9.55 -14.5 5.45 -10.15 Q10.4 -13 11.3 -10.75 " +
            "Q10.1 -7.7 5.3 -6.1 Q2.5 -4.2 1.55 .9 Z",
          linear(-4, -19, 4, 2, [
            [0, tone("#b7cf7d", "#8ba87b", night)], [.48, "#739a5e"], [1, "#486a4d"]
          ]), "#526f4f", .74);
          line("M.25 .4 Q.5 -8.2 2.85 -16.7 M.15 -4.4 Q-3.7 -8.8 -6.5 -10.55 " +
            "M.67 -5.53 Q4.24 -9.15 8.45 -10.16 M.71 -5.98 Q-.98 -11.99 -2.78 -15.7",
          "#dde6a196", .63);
        });
      }, size);
    }

    function load() {
      // The heavy squash settles low in the bed while the tied carrot tops flex above the rail.
      oval(64, 122, 36, 8, "#2c362f80", null, 1, -.05);
      cabbage();
      local(29, 115.1, -.19 + .05 * cargoLean, () => {
        shape("M-8 -3 C-9 -10 1 -13 7 -9 Q14 -5 10 3 Q8 9 2 10 " +
          "Q0 13 -3 13 Q-1 10 -2 8 Q-9 5 -8 -3 Z",
        linear(-5, -12, 6, 10, [
          [0, "#c28186"], [.30, "#a16879"], [.55, "#e5c9b3"], [.80, "#f4dfb9"], [1, "#b0a589"]
        ]), "#815e65", .76);
        line("M-6 -2 Q-6 -6 -1 -7 M-6 2 Q-5 5 -2 6", "#ffe7bfbb", .78);
        shape("M-1 -10 Q-4 -16 -1 -19 Q2 -17 1 -13 Q4 -19 7 -17 Q7 -12 2 -10 Z",
          "#83925f", "#627b56", .64);
      });
      pumpkin();
      local(79.5 + .40 * cargoLean, 112 + .56 * cargoLean, .08 * cargoLean, () => {
        carrot(9.8, -5.2, .52, .96, -.14);
        carrot(-1.5, -4.1, .37, .9, -.22);
        carrot(3.05, -.1, .65, 1.02, .09);
        line("M-4.75 1.2 Q3 4.8 11.7 .43", "#724b37", 2.05);
        line("M-4.75 .7 Q3 4.12 11.7 -.07", "#dcc18f", 1.07);
        line("M4.1 2.1 Q6.3 5.95 9.45 6.9 M4.1 2.1 Q3.5 5.33 4.6 7.05", "#d6ad78", .8);
        oval(4.15, 2.25, 1.43, 1.16, "#d1ac77", "#8f6948", .59);
      });
    }

    function woodwork() {
      shape(bedWall, linear(42, 116, 48, 156, [
        [0, tone("#edbd86", "#b49677", .48 * wear + .36 * night)],
        [.25, tone("#c48c5b", "#9d785d", .61 * wear + .30 * night)],
        [.45, "#9a6348"],
        [.52, tone("#c49668", "#9d805f", .6 * wear + .21 * night)],
        [.79, "#9f6a4e"], [1, "#72483b"]
      ]), "#624136", 1.54);
      clip(bedWall, () => {
        shape("M21 124 Q45 116 74 120 Q87 120 102 122 L102 127 Q86 124 70 125 " +
          "Q38 123 21 132 Z", "#f3c98f70");
        shape("M22 135 Q56 129 102 133 L102 138 Q58 134 22 142 Z", "#65453b47");
        line("M20 137 Q46 131 69 133 Q85 133 102 135", "#69483c", 1.57);
        line("M22 138 Q46 132.75 69 134 Q87 134 100 136", "#e3b88895", .88);
        line("M23 146 Q34 142 45 144 Q57 146 68 143 Q80 141 98 143 M31 151 Q55 147 71 149 " +
          "Q87 149 96 146 M25 130 Q43 125 55 128 Q66 130 81 127 Q89 126 96 128",
        "#6c483a88", .81);
        line("M24 143 Q34 139 44 141 M55 149 Q69 147 78 149 M34 127 Q42 125 47 126",
          "#f2c994aa", .66);
        shape("M67 143 Q71 139 78 139.8 Q81 140.8 77 144 Q71 147 67 145 Z",
          "#986045", "#75503d", .61);
        line("M68.9 143.6 Q72.38 141.12 76.56 141.62 Q76.37 143.7 72.9 143.05",
          "#553e367d", .62);
        for (let i = 0; i < 29; i++) {
          const x = 22 + 76 * grain(687 + i * 3);
          const y = 120 + 34 * grain(712 + i * 7);
          opacity(.44 + .43 * wear, () => {
            line(`M${x} ${y} q${2 + 2 * grain(i + 747)} -.9 ${4 + 6 * grain(i + 763)} -.46`,
              i % 3 ? "#edc08d78" : "#5a423681", .45 + .19 * grain(i + 32));
          });
        }
        opacity(wet * .85, () => {
          line("M23 127 Q36 121 50 122 M56 123 Q73 122 87 124 M28 140 Q36 137 44 137",
            "#eaf2d1a2", .9);
          line("M27 128 L28 135 M64 126 L64.3 132 M92 128 L91.4 132", "#493a354c", .77);
        });
        opacity(ease(.32, .86, wear), () => {
          line("M20 128 l3.4 4.35 M33 153 l8 -1.18 M86 146 l8.3 -2.28 " +
            "M84 129 l3.4 -.38 M57 136 l6.5 -.43", "#e6bb90", .91);
          line("M35 153.8 l5.75 -.99 M87 146.8 l4.54 -1.28", "#624943", .68);
        });
      });

      shape("M22 123 Q43 113.8 69 117 Q89 117.5 101 120 L101.5 123.6 " +
        "Q84 121.4 68 121 Q45 118.75 22 127 Z",
      linear(40, 115, 40, 128, [
        [0, tone("#f3ca94", "#c1a583", .6 * wear + .22 * night)],
        [.48, "#d3a16f"], [1, "#9a654a"]
      ]), "#866044", .91);
      line("M23 124 Q45 115.8 66 118.45 Q85 118.2 97 121", "#ffe0a8a5", .92);

      for (const [x, y, tilt] of [[28.7, 139.1, -.12], [93.5, 137.5, .10]]) {
        local(x, y, tilt, () => {
          shape("M-2.7 -15 L2.35 -15.6 Q3.26 -14.1 3.0 -11 L2.67 11.8 " +
            "Q.54 14.8 -2.6 12.55 Z",
          linear(-3, -15, 3, 12, [[0, "#a5ac88"], [.25, "#7f9782"], [.65, "#4f6d64"], [1, "#405250"]]),
          "#4e493d", .83);
          line("M-1.83 -14.45 L-1.55 10.6", "#c9d0a5a6", .65);
          rivet(.35, -10.85, .91);
          rivet(.26, 8.11, .92);
          opacity(wear * .71, () => {
            line("M-1.89 1.35 l1.4 .29 M1.41 10.8 l.89 -.68", "#cb9d6d", .87);
          });
        });
      }
      opacity(snow * .99, () => {
        shape("M22.2 123.12 Q26.5 120.67 31.1 120.17 Q34.7 118.44 39 118.64 " +
          "Q44.1 116.23 48 117.43 Q52.58 116.2 55.94 117.55 Q59.93 117 62.55 118.17 " +
          "L58.33 119.74 Q47.38 118.09 38.8 120.43 Q31.2 120.45 23 124.75 Z " +
          "M82 118.55 Q87 117.8 91.7 118.45 Q97.4 118.05 101.28 120.35 L100.56 122.32 Q92.4 120.28 82 120 Z",
        linear(46, 116, 46, 125, [[0, "#fbfff1"], [1, "#bcd5c9"]]), "#a9bcb0aa", .55);
      });

      // A folded canvas picking apron hangs from two buckled straps outside the bed.
      local(46.8, 147.7, -.13 + .016 * cargoLean, () => {
        shape("M-12 -3.6 Q.77 -7.5 14.3 -4.1 L13.8 7.2 Q6.01 12.2 -8.1 10.21 Z", "#5f3b365d");
        shape("M-12.8 -6.45 Q-3.1 -9.3 9.55 -6.36 Q13.05 -5.72 12.2 -.75 " +
          "L11.38 5.1 Q8.8 8.7 -5 8.43 Q-10.6 8.5 -12.15 4.95 Z",
        linear(-7, -8, 6, 9, [
          [0, "#d7c9a1"], [.36, "#b8a780"], [.65, "#988869"], [1, "#645c51"]
        ]), "#6e5a47", .82);
        line("M-12 -5.3 Q-5 -2 10 -4.7 M-10.8 2.15 Q-3.8 5.56 10 2.44",
          "#e5d1a99f", .66);
        oval(-9.6, -1.39, 2.02, 4.47, "#aa9978", "#76664e", .64, -.27);
        line("M-10.3 1 Q-12.29 -1.95 -10.05 -3.53 Q-7.34 -1.39 -9.6 .13", "#d6c49d", .57);
        for (let i = 0; i < 10; i++) {
          const x = -7.2 + i * 1.88;
          line(`M${x} -1.3 l.65 .68`, "#e1cca193", .48);
          line(`M${x - .37} 5.85 l.75 -.34`, "#6c604f96", .46);
        }
        for (const x of [-4.65, 6.6]) {
          shape(`M${x - 1.32} -9.5 q2 -.65 2.8 .05 l-.12 16 q-1.74 .88 -2.74 .25 Z`,
            "#725543", "#59463d", .58);
          line(`M${x - .67} -8.8 L${x - .51} 6.1`, "#bd9875", .59);
          shape(`M${x - 1.65} -3.09 h3.35 v2.61 h-3.35 Z`, null, "#cac0a1", .66);
          line(`M${x} -3 L${x} -.8`, "#c1b69c", .44);
        }
        local(7.15, 5.8, -.13 * leafBreeze - .06 * cargoLean, () => {
          shape("M-1.15 -.2 L1.43 -.7 L1.93 4.65 L-.93 5.88 Z", "#7f604b", "#614b3e", .48);
          oval(.52, 3.41, .34, .29, "#4e3d35");
        });
      });
    }

    function fender(x, y, size) {
      local(x, y, 0, () => {
        const arch = new Path2D(
          "M-34 -5 C-33 -21 -21 -36 -5 -37 C13 -40 28 -28 33 -10 " +
          "L28 -5 C24 -22 13 -32 -3 -31 C-17 -31 -26 -20 -28 -6 Q-31 -3 -34 -5 Z"
        );
        shape(arch, linear(-12, -38, 6, -3, [
          [0, tone("#bfc7a5", "#8f9b92", .55 * wear + .30 * night)],
          [.24, "#899f8d"], [.49, "#657e75"], [.76, "#526762"], [1, "#39454b"]
        ]), "#3f3b3e", 1.1);
        clip(arch, () => {
          line("M-32 -9 C-26 -29 -15 -36 -3 -36 C9 -37 19 -31 24 -25", "#ede4bdbd", 1.08);
          line("M-27 -10 C-24 -23 -14 -32 -3 -32 C13 -33 24 -22 28 -9", "#344a476f", 1.22);
          opacity(wet * .86, () => {
            line("M-25 -24 Q-15 -34 -5 -34 M3 -35 Q12 -35 19 -29", "#f0f8e0", .94);
          });
          opacity(ease(.26, .86, wear), () => {
            line("M-28 -16 l2.65 -3.12 M-15 -33 l4.05 -.9 M25 -22 l2.29 3.61", "#c4ad82", 1.07);
            oval(-27, -14, 1.2, .64, "#805d4b");
            oval(28, -16, 1.66, .69, "#a69570", null, 1, .72);
          });
        });
        rivet(-24.8, -22.5, .83);
        rivet(-3, -34.3, .88);
        rivet(23.2, -23.8, .87);
        opacity(snow * .94, () => {
          shape("M-25 -26 Q-22 -30 -18 -31 Q-16 -34 -11 -35 Q-8 -39 -3 -38 " +
            "Q3 -40 7 -37 Q13 -37 17 -34 Q20 -33 20.5 -30 Q19 -29 16 -30.5 " +
            "Q11 -34 7 -33 Q2 -36 -3 -34 Q-8 -35 -12 -32 Q-16 -32 -19 -29 " +
            "Q-21 -29 -22.5 -26.5 Z", "#e0ede3", "#adc3bab0", .54);
        });
      }, size);
    }

    function step() {
      shape("M92 187 Q121 191 149 185 L156 188 L151 196 Q131 201 92 199 Q86 198 86 194 Z",
        linear(107, 185, 110, 201, [
          [0, "#a5b0a1"], [.34, "#78897d"], [.59, "#475458"], [1, "#4f4b4e"]
        ]), "#453a40", 1.12);
      line("M91 192 Q122 194 151 188", "#e0d0ada2", .86);
      for (let i = 0; i < 10; i++) {
        const x = 94 + i * 5.62;
        const y = 190.4 + 1.45 * sin(i * .39) - i * .17;
        line(`M${x} ${y + .2} l2.3 -1.55`, "#324548", 1.08);
        line(`M${x + .28} ${y + .41} l2.3 -1.55`, "#cdd2b8", .54);
      }
    }

    function signal() {
      shape("M158 124 Q162 120 166 122 L169 126 L166 131 Q161 132 158 129 Z",
        "#8b5548", "#6c4140", .82);
      shape("M160 124.2 Q162.8 122.5 165.25 123.65 L166.3 127.8 Q163 129.8 160.2 128.6 Z",
        "#4b5e57");
      if (salute > .002) {
        local(163.3, 127.2, .26 + .93 * salute + .055 * leafBreeze * salute, () => {
          const reach = salute * 19.3;
          line(`M0 0 Q.85 ${-reach * .44} .26 ${-reach * .89}`, "#466052", 2.31);
          if (reach > 3) {
            shape(`M.35 ${-reach * .35} Q-4.45 ${-reach * .62} -3 ${-reach * .9} ` +
              `Q-.49 ${-reach * 1.07} 3.3 ${-reach} Q4.4 ${-reach * .62} .35 ${-reach * .35} Z`,
            linear(-4, 0, 4, 0, [[0, "#668674"], [.52, "#cfce9e"], [1, "#87a487"]]), "#476054", .71);
            shape(`M.4 ${-reach * .48} Q-2.72 ${-reach * .70} -.87 ${-reach * .86} ` +
              `L2.12 ${-reach * .9} Q2.53 ${-reach * .64} .4 ${-reach * .48} Z`,
            tone("#d8914d", "#ffda93", night));
            line(`M.57 ${-reach * .53} L1.12 ${-reach * .83}`, "#fff2b8b6", .64);
          }
        });
      }
      rivet(163.1, 127.8, 1.14);
    }

    c.save();
    c.lineJoin = "round";
    c.lineCap = "round";

    const spin = wheelPhase * tau;
    wheel(74, 182.5 - .42 * speed * rearBump, .79, spin, rearSquash * .60, true);
    wheel(218, 181.3 - .65 * speed * frontBump, .77, spin + .63, frontSquash * .56, true);

    c.save();
    c.translate(126 + drift, 167 + bob);
    c.rotate(pitch);
    c.translate(-126, -167);
    frame();
    bedInterior();
    cab();
    paint();
    frontEnd();
    load();
    woodwork();
    fender(59.6, 194.2, 1.01);
    fender(186, 193.6, 1);
    step();
    signal();
    c.restore();

    const rearY = 223.37 - 28 * (1 - rearSquash);
    const frontY = 223.37 - 28 * 1.014 * (1 - frontSquash);
    suspension(59, rearY, false);
    suspension(186.5, frontY, true);
    wheel(59, rearY, 1, spin - .45, rearSquash, false);
    wheel(186.5, frontY, 1.014, spin + .13, frontSquash, false);

    c.restore();
  }
});
