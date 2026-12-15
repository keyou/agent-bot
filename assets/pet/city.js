(() => {
  // The survey is permanent. Scrollable UI contributes stepping stones and live
  // perches, never the position of a mountain, a stream or a planted seed.
  const { min, max, cos, sin, PI } = Math;
  class City {
    constructor(map, el, viewportHeight) {
      this.map = map;
      const w = window.innerWidth,
        h = viewportHeight;
      const top = min(92, h * 0.22),
        height = max(1, h - top - min(h * 0.17, 104));
      this.width = w;
      this.height = height;
      this.unit = min(1.15, w / 430, height / 410);
      this.point = ([x, y]) => ({ x: (w * x) / 1000, y: top + (height * y) / 1000 });
      this.mountain = {
        el,
        ...this.point(map.peak),
        w: (w * map.width) / 1000,
        h: (height * map.height) / 1000,
        path: map.trail.map(this.point),
        mirror: map.peak[0] < 500,
        name: map.name,
      };
      this.plots = map.plots.map(({ kind, point }) => ({ kind, ...this.point(point) }));
    }
    ground(art) {
      const { map, width, height, unit, point } = this,
        c = art.c;
      const { night, cover, warm } = art.light;
      const hue = map.hue + (night ? 244 - map.hue : 0) * 0.6;
      for (const [i, line] of map.ridges.entries()) {
        const pts = line.flatMap((p) => {
          const { x, y } = point(p);
          return [x, y];
        });
        const tone = 'hsla(' + (hue - i * 24) + ',' + (58 - cover * 31) + '%,' + (art.dark ? 67 : 39) + '%,';
        const top = point([0, 255 + i * 135]).y;
        const fill = c.createLinearGradient(0, top, 0, top + height * 0.49);
        fill.addColorStop(0, tone + '.23)');
        fill.addColorStop(1, tone + '0)');
        art.poly(fill, ...pts, width, top + height, 0, top + height);
        art.line(warm > 0.25 ? '#ffb07870' : tone + '.25)', 1, ...pts);
      }
      const river = map.stream.map(point);
      c.save();
      c.beginPath();
      c.moveTo(river[0].x, river[0].y);
      for (let i = 1; i < river.length - 1; i++) {
        const a = river[i],
          b = river[i + 1];
        c.quadraticCurveTo(a.x, a.y, (a.x + b.x) / 2, (a.y + b.y) / 2);
      }
      const flow = c.createLinearGradient(0, river[0].y, 0, river.at(-1).y);
      flow.addColorStop(0, '#419cb900');
      flow.addColorStop(0.48, warm > 0.25 ? '#ffae78' : night ? '#9694ef' : art.dark ? '#4bbec9' : '#478fc1');
      flow.addColorStop(1, '#669de100');
      c.strokeStyle = flow;
      for (const [size, alpha] of [
        [27, 0.09],
        [18, 0.18],
        [12, 0.13],
      ]) {
        c.save();
        c.lineWidth = size * unit;
        c.globalAlpha *= alpha;
        c.stroke();
        c.restore();
      }
      c.setLineDash([1, 12, 5, 21]);
      c.lineDashOffset = -art.t * 4;
      c.lineWidth = 1.4;
      c.stroke();
      c.restore();
      for (const [u, v, size] of map.woods) {
        const { x, y } = point([u, v]);
        art.pine(x, y, unit * size, 0.5);
      }
    }
    static plot(art, plot, growth, unit, days) {
      const { kind, x, y } = plot;
      art.at(x, y, unit, 0.98, () => {
        art.oval(0, 0, 29, 6, '#25474b48');
        art.oval(0, -3, 27, 6, art.ice > 18 ? '#daeff8' : '#69ae80');
        art.oval(-3, -5, 21, 3.5, '#a7ce86');
        art.at(0, -4, growth, 1, () => {
          if (kind === 'build') {
            art.poly('#ffe0a1', -17, 0, -17, -20, 0, -32, 17, -20, 17, 0);
            art.poly('#c48359', 2, 0, 2, -7, 10, -7, 10, 0);
            art.line('#9f6255', 6, 10, -26, 10, -35);
            art.poly('#dd7153', -23, -16, -1, -37, 23, -16, 17, -16, -1, -28, -18, -16);
            art.line(art.ice > 10 ? '#e4f6fc' : '#ffb16a', 2, -22, -17, -1, -37, 22, -17);
            art.poly('#814b43', 3, 0, 3, -13, 11, -13, 11, 0);
            art.oval(-8, -10, 5.2, 5.2, '#c77a52');
            art.oval(-8, -10, 4, 4, art.s.night ? '#ffe575' : '#ade4e2');
            art.line('#ab7752', 1, -8, -14, -8, -6);
            if (art.s.night) art.oval(-8, -10, 12, 12, '#ffd14a38');
          } else if (kind === 'magic') {
            art.oval(0, -18, 26, 26, '#b698ff26');
            for (const i of [-1, 1, 0]) {
              const u = i * 12,
                v = i ? 18 : 34;
              art.poly('#9b89ef', u - 6, -6, u + i * 5, -v, u + 6, -7, u, -1);
              art.poly('#92f3ff', u - 6, -6, u + i * 5, -v, u, -1);
              art.line('#ffebac', 1.5, u + i * 5, -v - 3, u + i * 5, -v - 8);
            }
          } else if (kind === 'plant') {
            art.oval(0, 0, 12, 3, '#92623f');
            art.line('#753d2e', 7, 0, 0, 0, -31);
            art.line('#e4a563', 2, -1, 0, -1, -29);
            art.line('#844631', 3, -9, -22, 0, -10, 13, -25);
            for (const [xx, yy, color] of [
              [-11, -25, '#55b971'],
              [11, -28, '#79c857'],
              [-2, -39, '#9bd552'],
            ]) {
              art.oval(xx, yy, 14.5, 13, '#317456');
              art.oval(xx, yy - 2, 13, 10.5, color);
              art.oval(xx - 5, yy - 7, 4.5, 2, '#d4ef85');
            }
            if (days >= 3)
              for (const [xx, yy] of [
                [-12, -23],
                [6, -29],
                [-4, -36],
                [11, -20],
              ])
                art.oval(xx, yy, 3.4, 3.4, '#ffdfc1');
          } else {
            for (let i = -3; i <= 3; i++) {
              const u = i * 6, tall = plot.tall && kind === 'flowers';
              const v = kind === 'grass' ? 5 + 5 * cos(i * 3) :
                (tall ? (i % 2 ? 10 : 33) : 16) + 5 * cos(i * 2);
              art.line('#579363', 2, u, -1, u + i, -v);
              art.poly('#a3d970', u, -3, u - 6, -10, u + 1, -8);
              if (kind === 'grass' || i % 2) continue;
              if (tall) {
                art.poly('#6dbb66', u, -12, u + 7, -20, u + 6, -14);
                art.poly('#a2d957', u, -16, u - 7, -23, u - 6, -17);
              }
              const radius = tall ? 4 : 3, petal = tall ? 3.3 : 2.3;
              for (let n = 0; n < 5; n++) {
                const angle = n * PI * 0.4;
                art.oval(u + i + cos(angle) * radius, -v + sin(angle) * radius, petal, petal, i === 0 ? '#ffe09d' : '#ff92a3');
              }
              art.oval(u + i, -v, 2, 2, '#fff4ce');
            }
          }
        });
      });
    }
    draw(art, local, enabled, work, progress, front) {
      this.days = local.tree;
      if (enabled && art.s.showRoutes) {
        const trail = this.plots.filter(
          (plot) =>
            plot.kind === local.next?.kind ||
            (plot.kind === 'plant' ? this.days : local.works?.some((w) => w.kind === plot.kind)),
        );
        if (trail.length) {
          const foot = this.mountain.path[0],
            c = art.c;
          c.save();
          c.strokeStyle = art.dark ? '#ffd79c73' : '#a873436e';
          c.lineWidth = 1.6;
          c.setLineDash([2, 6]);
          c.beginPath();
          c.moveTo(foot.x, foot.y);
          let last = foot;
          trail.sort((a, b) => a.x - b.x);
          for (const p of this.mountain.mirror ? trail : trail.reverse()) {
            const mid = (last.y + p.y) / 2;
            c.bezierCurveTo(last.x, mid, p.x, mid, p.x, p.y);
            last = p;
          }
          c.stroke();
          c.restore();
        }
      }
      for (const plot of this.plots) {
        if (['plant', 'grass', 'flowers'].includes(plot.kind) && window.AgentBotPetStage.coveredByPanel(
          art.panels, plot.x, plot.y - 25 * this.unit, 60 * this.unit, 64 * this.unit,
        )) continue;
        if (plot.kind === work && progress > 0)
          City.plot(front, plot, progress * (plot.kind === 'plant' ? 0.82 : 1), this.unit, this.days);
        else if (enabled && plot.kind === local.next?.kind) {
          art.at(plot.x, plot.y, this.unit, 0.9, () => {
            art.oval(0, 0, 16, 4, '#d8a85c61');
            art.line('#996e4b', 3, 0, -2, 0, -21);
            art.poly('#ffc861', 1, -22, 15, -18, 1, -13);
          });
        }
      }
    }
  }
  window.AgentBotCity = City;
})();
