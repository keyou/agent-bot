(() => {
  const { sin, cos, PI, min, max } = Math;
  const tau = PI * 2;
  class Landscape {
    static icon({ night, sky }) {
      const light = night
        ? '<path fill="#ffe5a0" d="M17 2a10 10 0 1 0 8 15C15 18 11 10 17 2"/><path fill="#f7c059" d="m21 4 1 3 3 1-3 1-1 3-1-3-3-1 3-1z"/>'
        : '<circle cx="13" cy="13" r="6" fill="#ffbd4f"/><path stroke="#e69c30" stroke-width="2" stroke-linecap="round" d="M13 2v2m0 18v2M2 13h2m18 0h2M5 5l1.6 1.6M21 5l-1.6 1.6M5 21l1.6-1.6M21 21l-1.6-1.6"/>';
      const cloud = !sky || sky === 'sun' ? ''
        : '<path fill="#c9e4f5" stroke="#719bba" d="M10 20c-5 0-5-7 0-7 0-7 11-8 12 0 6 0 6 7 1 7Z"/>';
      const drops = sky === 'rain' ? 'M11 22l-1 3m6-3-1 3m6-3-1 3'
        : sky === 'snow' ? 'M10 24h.1m5 0h.1m5 0h.1'
        : sky === 'fog' ? 'M9 23h14' : '';
      return '<svg aria-hidden="true" viewBox="0 0 28 28">' + light + cloud +
        (drops ? '<path stroke="#60adf2" stroke-width="2.4" stroke-linecap="round" d="' + drops + '"/>' : '') + '</svg>';
    }
    constructor(c, s, t) {
      this.c = c;
      this.s = s;
      this.t = t;
      this.labels = [];
      this.dark = document.documentElement.dataset.workspaceTheme === 'dark';
      this.ice = s.weather?.snow || 0;
      c.lineCap = c.lineJoin = 'round';
    }
    at(x, y, scale, alpha, draw) {
      const c = this.c;
      c.save();
      c.translate(x, y);
      c.scale(scale, scale);
      c.globalAlpha *= alpha;
      draw();
      c.restore();
    }
    poly(fill, ...points) {
      const c = this.c;
      c.beginPath();
      for (let i = 0; i < points.length; i += 2) c.lineTo(points[i], points[i + 1]);
      c.closePath();
      c.fillStyle = fill;
      c.fill();
    }
    line(color, width, ...pts) {
      const c = this.c;
      c.beginPath();
      for (let i = 0; i < pts.length; i += 2) c.lineTo(pts[i], pts[i + 1]);
      c.lineWidth = width;
      c.strokeStyle = color;
      c.stroke();
    }
    oval(x, y, w, h, color) {
      const c = this.c;
      c.beginPath();
      c.ellipse(x, y, w, h, 0, 0, tau);
      c.fillStyle = color;
      c.fill();
    }
    label(x, y, text, hue) {
      const c = this.c;
      c.save();
      c.font = '600 12px system-ui, sans-serif';
      const w = c.measureText(text).width + 30;
      x = max(w / 2 + 4, min(window.innerWidth - w / 2 - 4, x));
      const slot = [0, -27, 27, -54, 54]
        .map((delta) => y + delta)
        .find(
          (yy) =>
            yy > 55 &&
            yy < window.innerHeight - 11 &&
            this.labels.every((r) => Math.abs(yy - r.y) > 24 || Math.abs(x - r.x) > (r.w + w) / 2 + 5),
        );
      if (slot === undefined) {
        c.restore();
        return;
      }
      y = slot;
      this.labels.push({ x, y, w });
      c.beginPath();
      c.roundRect(x - w / 2, y - 11, w, 22, 11);
      c.fillStyle = this.dark ? '#15252df5' : '#fcfffaf2';
      c.fill();
      c.lineWidth = 1;
      c.strokeStyle = hue + '99';
      c.stroke();
      this.oval(x - w / 2 + 11, y, 3, 3, hue);
      c.fillStyle = this.dark ? '#e9fbf7' : '#184246';
      c.textBaseline = 'middle';
      c.fillText(text, x - w / 2 + 19, y);
      c.restore();
    }
    pine(x, y, size, a = 1) {
      this.at(x, y, size / 48, a, () => {
        this.oval(0, 0, 16, 2.5, '#21455265');
        this.line('#a47452', 3, 0, -17, 0, 0);
        for (let k = 0; k < 3; k++) {
          const w = 15 - k * 3,
            b = -6 - k * 10;
          this.poly(['#246563', '#267c72', '#369283'][k], 0, b - 23, w, b, 0, b - 2, -w, b);
          this.poly(['#409a81', '#5ab596', '#91cb9d'][k], 0, b - 23, 0, b - 2, -w, b);
          if (this.ice > 8)
            this.poly(
              '#dffaff',
              0,
              b - 23,
              w * 0.56,
              b - 10,
              2,
              b - 13,
              -1,
              b - 10,
              -3,
              b - 13,
              -w * 0.6,
              b - 9,
            );
        }
      });
    }
    peak(m) {
      const { x, y, w, h, path } = m,
        c = this.c;
      c.save();
      if (m.busy) c.globalAlpha *= 0.26;
      else if (m.name) c.globalAlpha *= 0.72;
      this.at(x, y, 1, 1, () => {
        if (m.mirror) c.scale(-1, 1);
        const fill = c.createLinearGradient(0, 0, 0, h);
        const ridge = this.light?.warm > 0.25 ? '#eb9f94'
          : this.light?.cover >= 0.5 ? this.light.tint : this.s.night ? '#888cd2' : '#79bed2';
        fill.addColorStop(0, ridge + 'b8');
        fill.addColorStop(1, '#277b750a');
        this.poly(
          fill,
          -w * 0.71,
          h,
          -w * 0.52,
          h * 0.6,
          -w * 0.44,
          h * 0.61,
          -w * 0.27,
          h * 0.35,
          -w * 0.21,
          h * 0.37,
          0,
          0,
          w * 0.34,
          h * 0.49,
          w * 0.34,
          h,
        );
        this.poly(
          '#274c6645',
          0,
          0,
          -w * 0.043,
          h * 0.41,
          w * 0.11,
          h * 0.74,
          w * 0.34,
          h * 0.93,
          w * 0.34,
          h * 0.49,
        );
        this.poly('#86ccc624', -w * 0.62, h * 0.98, -w * 0.27, h * 0.35, -w * 0.32, h * 0.78);
        this.poly(
          '#e8faffba',
          0,
          0,
          w * 0.124,
          h * 0.18,
          w * 0.05,
          h * 0.125,
          w * 0.025,
          h * 0.18,
          -w * 0.038,
          h * 0.13,
          -w * 0.142,
          h * 0.25,
        );
        this.line('#f4ead3', 1.6, 0, 1, 0, -24);
        this.poly('#ff855f', 1, -24, 18, -20, 12, -16, 18, -12, 1, -13);
        for (let i = 0; i < 4; i++)
          this.pine(
            -w * 0.14 + i * w * 0.096,
            h * (0.96 + sin(i * 2) * 0.033),
            w * (0.16 + (i % 2) * 0.11),
            0.84,
          );
      });
      c.save();
      c.setLineDash([3, 5]);
      this.line(this.dark ? '#ffe1a6bd' : '#876248bb', 1.8, ...path.flatMap((p) => [p.x, p.y]));
      c.restore();
      for (let i = 0; i < path.length; i += 2) this.oval(path[i].x, path[i].y, 2.7, 2.7, '#f7c77b');
      c.restore();
    }
    forest(area, trees) {
      const { bottom, right, top, width } = area;
      if (width < 84) return;
      const x = right - min(42, max(32, width * 0.19));
      const last = trees.filter((r) => r.top > top + 44).slice(0, 20);
      const ground = last.length
        ? last.map((r) => r.bottom)
        : Array.from({ length: 5 }, (_, i) => bottom - 28 - i * 22);
      const c = this.c;
      c.save();
      c.beginPath();
      c.rect(area.left, top, width, area.height);
      c.clip();
      for (const [i, y] of ground.entries()) {
        if (i % 2 && last.length > 11) continue;
        this.pine(x + sin(i * 4) * min(16, width * 0.065), y, 27 + 10 * (i % 3), width < 175 ? 0.54 : 0.82);
        if (i % 3 === 0) this.pine(x - 20, y + 4, 20, 0.7);
      }
      c.restore();
    }
    water(lake) {
      const { left, top, width, height } = lake,
        c = this.c;
      const y = top + height;
      c.save();
      c.beginPath();
      c.roundRect(left, top, width, height, 18);
      c.clip();
      const blue = c.createLinearGradient(0, top, 0, y);
      blue.addColorStop(0, this.light.warm > 0.25 ? '#ffa2614a' : this.light.tint + '44');
      blue.addColorStop(1, this.light.night ? '#5551b956' : '#4187cf49');
      c.fillStyle = blue;
      c.fillRect(left, top, width, height);
      for (let i = 0; i < width / 12; i++) {
        const x = left + ((i * 71) % width) + 4 * sin(this.t * 0.3 + i),
          yy = top + ((i * 39) % height);
        this.line('#98e8ef55', 1, x, yy, x + 4 + 3 * (i % 5), yy);
      }
      c.restore();
      for (const side of [-1, 1]) {
        this.at(side < 0 ? left + 8 : lake.right - 8, top + 2, 1, 1, () => {
          for (let i = -1; i <= 1; i++) {
            this.line('#7bb08c', 1.7, 0, 5, i * 6, -17 + i * 5);
            this.line('#ddaf64', 3.8, i * 6, -16 + i * 5, i * 7, -22 + i * 5);
          }
          this.oval(3, 5, 11, 2.5, '#56a78a');
        });
      }
    }
    bed(bed) {
      const dry = bed.stage === 'dry',
        wilt = bed.stage === 'wilt';
      this.poly('#754631', -19, -10, 19, -10, 15, 0, -15, 0);
      this.poly('#bb7740', -16, -7, 16, -7, 14, -2, -14, -2);
      this.oval(0, -10, 19, 5.5, this.ice > 20 ? '#e2f1fc' : '#ffc37b');
      this.oval(0, -10, 16, 4, dry ? '#bd8151' : '#69392a');
      for (const x of [-11, 4, 12]) this.oval(x, -10 + (x % 3), 1.5, 0.8, '#d9995c');
      if (bed.stage === 'empty') return;
      const color = wilt ? '#b5965c' : dry ? '#a4b33f' : '#64c859';
      const h = wilt ? 7 : 13 + 10 * min(1, bed.drinks / bed.days);
      const fruit = bed.stage === 'ripe' || bed.stage === 'ripening';
      const tomato = bed.crop === 'tomato';
      if (tomato && !wilt) this.line('#9a633d', 2, 2, -10, 2, -34);
      for (const x of tomato || fruit ? [0] : [-7, 7]) {
        const top = -10 - h + (x < 0 ? 4 : 0);
        this.line('#34754d', 2, x, -10, x, top);
        for (const side of [-1, 1]) {
          const y = top + (side < 0 ? 5 : 0),
            tip = y + (wilt ? 6 : -4);
          this.poly('#2b8154', x, y + 5, x + 2 * side, y - 1, x + 10 * side, tip, x + 7 * side, y + 5);
          this.poly(color, x, y + 3, x + side, y - 2, x + 10 * side, tip, x + 6 * side, y + 1);
          if (tomato && fruit)
            this.oval(x + 5 * side, y + 8, 4, 4, bed.stage === 'ripe' ? '#ff5145' : '#ffc348');
        }
        if (fruit && !tomato) {
          const pumpkin = bed.crop === 'pumpkin';
          this.oval(x, -14, pumpkin ? 10 : 7, 7, pumpkin ? '#db621c' : '#e2385b');
          this.oval(x - 1, -15, 4.5, 6, pumpkin ? '#ffa936' : '#ff6781');
          this.oval(x - 3, -17, 1.8, 1.4, '#fff2c8');
        }
      }
      if (dry) {
        this.poly('#35a8db', 11, -33, 8, -27, 14, -27);
        this.oval(11, -27, 3, 3, '#35a8db');
      }
    }
    draw({ forest, lake, mountain }, trees) {
      if (forest && mountain?.el !== forest.el) this.forest(forest, trees);
      if (lake) this.water(lake);
    }
    // Use the companion's local clock, never the browser's clock or animation time.
    static lighting({ sky = 'sun', weather = {}, night = weather.night ?? false, storm = weather.storm }) {
      const minutes = (time, fallback) => {
        if (!time) return fallback;
        const [h, m] = time.split(':').map(Number);
        return h * 60 + m;
      };
      const now = minutes(weather.clock?.time, night ? 0 : 750);
      const rise = minutes(weather.sunrise, 360), set = minutes(weather.sunset, 1140);
      const since = (end, start) => (end - start + 1440) % 1440;
      const span = (night ? since(rise, set) : since(set, rise)) || 1440;
      let elapsed = since(now, night ? set : rise);
      // A polar day or night can lack both events. Keep the reported daylight state.
      const polar = weather.source && weather.source !== 'simulated' && !weather.sunrise && !weather.sunset;
      if (elapsed > span) elapsed = 1440 - elapsed < elapsed - span ? 0 : span;
      const progress = polar ? 0.5 : elapsed / span;
      const edge = polar ? 90 : min(elapsed, span - elapsed);
      const dusk = night ? progress < 0.5 : progress >= 0.5;
      const overcast = sky === 'cloud' && weather.clouds === 'overcast';
      storm = sky === 'rain' && !!storm;
      const cover = sky === 'sun' ? (weather.clouds === 'few' ? 0.2 : 0)
        : sky === 'cloud' && !overcast ? 0.54 : sky === 'fog' ? 0.8 * (weather.fogDensity ?? 1) : 1;
      const warm = max(0, 1 - edge / 75) * (1 - cover);
      const disc = min(1, edge / (night ? 40 : 12)) * (1 - cover);
      const tint = storm ? '#696aaf' : sky === 'snow' ? '#91ccef' : sky === 'fog' ? '#a6bbca'
        : night ? '#6561c4' : cover >= 0.5 ? '#719ab8' : '#4aaade';
      return { progress, night, dusk, warm, disc, cover, tint, storm, sky };
    }
    sky(width, height) {
      const light = this.light = Landscape.lighting(this.s);
      const { progress, night, dusk, warm, disc, cover, tint, storm, sky } = light;
      const c = this.c;
      const scale = min(1.18, max(0.68, width / 760), height / 430);
      const horizon = height * 0.38;
      const zenith = min(horizon * 0.75, max(96, height * 0.13));
      const x = width * (0.09 + 0.82 * progress);
      const y = horizon - (horizon - zenith) * sin(PI * progress);
      const extent = horizon * 1.46;
      const skyFill = c.createLinearGradient(0, 0, 0, extent);
      skyFill.addColorStop(0, tint + (night || storm ? '76' : '47'));
      skyFill.addColorStop(0.57, tint + '29');
      skyFill.addColorStop(1, tint + '00');
      c.fillStyle = skyFill;
      c.fillRect(0, 0, width, extent);
      if (warm) {
        const side = dusk ? width * 0.91 : width * 0.09;
        const r = max(width * 0.65, horizon);
        const sunset = c.createRadialGradient(side, horizon, 0, side, horizon, r);
        sunset.addColorStop(0, dusk ? '#ff8745ee' : '#ffba6ae6');
        sunset.addColorStop(0.45, dusk ? '#e95d995c' : '#ff968256');
        sunset.addColorStop(1, '#c584d100');
        this.at(0, 0, 1, warm, () => {
          c.translate(side, horizon);
          c.scale(1, horizon * 0.96 / r);
          c.translate(-side, -horizon);
          this.oval(side, horizon, r, r, sunset);
        });
      }
      if (night && disc > 0.1) {
        this.at(0, 0, 1, disc, () => {
          const color = this.dark ? '#fff3c7' : '#60569d';
          for (let i = 1; i <= min(55, width / 22); i++) {
            const sx = (i * 0.618 % 1) * width;
            const sy = (0.17 + (0.5 + sin(i * 79) * 0.5) * 0.71) * horizon;
            const size = 1.6 + 0.55 * sin(this.t * 0.38 + i);
            if (i % 4) this.oval(sx, sy, 1, 1, color);
            else {
              this.line(color, 1.2, sx - size, sy, sx + size, sy);
              this.line(color, 1.2, sx, sy - size * 1.45, sx, sy + size * 1.45);
            }
          }
        });
      }
      if (disc > 0) this.at(x, y, scale, disc, () => this.luminary(light));
      if (cover) {
        const fog = sky === 'fog';
        const shade = fog ? '#b0c8db' : storm ? '#62628c' : night ? '#9291c9'
          : sky === 'snow' ? '#b7d9ef' : '#8fb1ce';
        const count = Math.ceil((fog ? 0.8 : cover) * min(9, width / 165 + 1));
        for (let i = 0; i < count; i++) {
          const dx = 8 * sin(i * 6.1 + this.t * 0.045);
          const cx = width * ((i + 0.5 + 0.22 * sin(i * 83)) / count) + dx;
          const cy = horizon * (fog ? 0.88 + i * 0.14 : 0.43 + 0.2 * cos(i * 15));
          this.at(cx, cy, scale * (1.2 + 0.45 * cos(i * 34)), fog ? cover * 0.68 : 0.33 + 0.27 * cover, () => {
            if (fog) c.scale(2.8, 0.5);
            this.cloud(shade);
          });
        }
        if (sky === 'cloud' && disc > 0)
          this.at(x + 17 * scale, y + 12 * scale, scale * 0.67, 0.94, () => this.cloud(shade));
      }
    }
    cloud(shade) {
      const c = this.c;
      const fill = c.createLinearGradient(0, -22, 0, 13);
      fill.addColorStop(0, this.dark ? '#d4e8fc' : shade);
      fill.addColorStop(0.65, shade);
      fill.addColorStop(1, shade + '00');
      c.beginPath();
      c.moveTo(-62, 9);
      c.quadraticCurveTo(-50, 0, -35, 1);
      c.bezierCurveTo(-32, -10, -22, -13, -14, -9);
      c.bezierCurveTo(-6, -30, 20, -27, 24, -6);
      c.quadraticCurveTo(40, -9, 44, 4);
      c.quadraticCurveTo(59, 4, 66, 10);
      c.quadraticCurveTo(-5, 17, -62, 9);
      c.fillStyle = fill;
      c.fill();
    }
    luminary({ night, warm, cover }) {
      const c = this.c;
      const color = night ? '#b4c7ff' : warm > 0.2 ? '#ff9956' : '#ffc857';
      const glow = c.createRadialGradient(0, 0, 6, 0, 0, 81);
      glow.addColorStop(0, color + 'ac');
      glow.addColorStop(0.45, color + '3a');
      glow.addColorStop(1, color + '00');
      this.oval(0, 0, 81, 81, glow);
      if (night) {
        c.beginPath();
        c.arc(0, 0, 18, -0.42, PI * 1.41);
        c.bezierCurveTo(-13, 0, 6, 10, 16.4, -7.3);
        c.fillStyle = this.dark ? '#fff2c2' : '#7666b7';
        c.fill();
      } else {
        const sun = c.createLinearGradient(0, -16, 0, 16);
        sun.addColorStop(0, this.dark ? '#ffefae' : '#ffbc35');
        sun.addColorStop(1, warm > 0.2 ? '#ff7845' : '#ffa32e');
        this.oval(0, 0, 16, 16, sun);
        if (cover < 0.5) for (let i = 0; i < 12; i++) {
          const angle = (i * PI) / 6;
          this.line('#ffb84e', 1.8, 21 * sin(angle), 21 * cos(angle), 25 * sin(angle), 25 * cos(angle));
        }
      }
    }
    rainbow(box) {
      if (!box) return;
      const c = this.c;
      this.at(box.left + box.width * 0.52, box.top, min(1, box.width / 400), 0.45, () => {
        for (const [i, color] of ['#ef876e', '#ffd278', '#9ada8d', '#66caf1', '#b69aeb'].entries()) {
          c.beginPath();
          c.arc(0, 0, 84 - i * 4, PI, tau);
          c.lineWidth = 4;
          c.strokeStyle = color;
          c.stroke();
        }
      });
    }
    snowman({ x, y }, progress, size) {
      const c = this.c;
      this.at(x, y, 1, 1, () => {
        this.oval(0, 0, 19, 3, '#70b1ce77');
        if (size < 0.5) this.oval(0, 0, 28 * (1 - size), 4, '#84cbebad');
        c.scale(0.46 + size * 0.54, 0.12 + 0.88 * size);
        const ball = (x, y, r) => {
          const g = c.createLinearGradient(x, y - r, x + r * 0.56, y + r);
          g.addColorStop(0, '#ffffff');
          g.addColorStop(1, '#94cde7');
          this.oval(x, y, r, r, g);
        };
        const r = 4 + 10 * min(1, progress * 2.2);
        ball(min(0, (progress - 0.44) * 38), -r, r);
        if (progress < 0.45) return;
        const lift = min(1, (progress - 0.45) * 3);
        ball(-17 + 17 * lift, -9 - 24 * lift, 10);
        if (progress < 0.79) return;
        this.line('#96533a', 1.8, -10, -17, -21, -25);
        this.line('#96533a', 1.8, 10, -17, 21, -24);
        for (const i of [-1, 1]) this.oval(3 * i, -35, 1.4, 1.6, '#284456');
        this.poly('#ef8634', 0, -34, -9, -31, 0, -31);
        if (progress < 0.92) return;
        this.line('#e94751', 4, -8, -25, 8, -25, 10, -14);
        this.line('#295577', 5, -9, -41, 9, -41);
        this.oval(0, -45, 7, 6, '#336e8b');
        this.oval(0, -51, 3, 3, '#f37a5c');
        for (const y of [-17, -10]) this.oval(0, y, 1.7, 1.7, '#416789');
      });
    }
  }
  window.AgentBotLandscape = Landscape;
})();
