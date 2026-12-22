import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { rasterizeAppIcon } from './build-app-icons.mjs';

const sourceUrl = new URL('../assets/pet/workspace-pet-rig.js', import.meta.url);
const outputUrl = new URL('../assets/kaka.svg', import.meta.url);
export const kakaPose = Object.freeze({
  act: 'idle', clock: 0, beat: 0, eye: 1, lamp: '#13eef6', light: .3,
  lookX: 0, lookY: 0, tilt: 0, squash: 0, lean: 0, stride: 0, step: 0, air: 0,
});
const number = value => String(Number(value.toFixed(5)));
const escape = value => String(value).replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
const attributes = values => Object.entries(values).map(([key, value]) => key + '="' + escape(value) + '"').join(' ');

// Record the rig's shape helpers as SVG, retaining its geometry and paint order.
class VectorContext {
  matrix = [1, 0, 0, 1, 0, 0];
  globalAlpha = 1;
  stack = [];
  gradients = [];
  shapes = [];
  save() { this.stack.push({ matrix: [...this.matrix], alpha: this.globalAlpha }); }
  restore() {
    const state = this.stack.pop();
    if (!state) throw new Error('Unbalanced rig restore.');
    this.matrix = state.matrix; this.globalAlpha = state.alpha;
  }
  transform(right) {
    const [a, b, c, d, e, f] = this.matrix, [g, h, i, j, k, l] = right;
    this.matrix = [a*g+c*h, b*g+d*h, a*i+c*j, b*i+d*j, a*k+c*l+e, b*k+d*l+f];
  }
  translate(x, y) { this.transform([1, 0, 0, 1, x, y]); }
  scale(x, y) { this.transform([x, 0, 0, y, 0, 0]); }
  rotate(angle) { const c = Math.cos(angle), s = Math.sin(angle); this.transform([c, s, -s, c, 0, 0]); }
  gradient(type, geometry) {
    const gradient = { id: 'kaka-gradient-' + (this.gradients.length + 1), type, geometry, stops: [],
      addColorStop(offset, color) { this.stops.push({ offset, color }); } };
    this.gradients.push(gradient);
    return gradient;
  }
  createLinearGradient(x1, y1, x2, y2) { return this.gradient('linearGradient', { x1, y1, x2, y2 }); }
  createRadialGradient(fx, fy, innerRadius, cx, cy, r) {
    if (innerRadius !== 0) throw new Error('The idle rig expects point-origin radial gradients.');
    return this.gradient('radialGradient', { cx, cy, r, fx, fy });
  }
  shape(tag, geometry, fill, stroke, width = 1) {
    const paint = value => typeof value === 'object' ? 'url(#' + value.id + ')' : value;
    const style = { fill: fill ? paint(fill) : 'none' };
    if (stroke) { style.stroke = paint(stroke); style['stroke-width'] = number(width); }
    if (this.globalAlpha !== 1) style.opacity = number(this.globalAlpha);
    if (this.matrix.some((value, i) => value !== [1, 0, 0, 1, 0, 0][i])) style.transform = 'matrix(' + this.matrix.map(number).join(' ') + ')';
    this.shapes.push('    <' + tag + ' ' + attributes({ ...geometry, ...style }) + '/>');
  }
  definitions() {
    return this.gradients.map(gradient => {
      const stops = gradient.stops.map(({ offset, color }) => {
        const alpha = /^#[0-9a-f]{8}$/iu.test(color);
        return '      <stop ' + attributes({ offset: number(offset), 'stop-color': alpha ? color.slice(0, 7) : color,
          ...(alpha ? { 'stop-opacity': number(parseInt(color.slice(7), 16) / 255) } : {}) }) + '/>';
      });
      return '    <' + gradient.type + ' ' + attributes({ id: gradient.id, gradientUnits: 'userSpaceOnUse', ...gradient.geometry }) + '>\n' +
        stops.join('\n') + '\n    </' + gradient.type + '>';
    }).join('\n');
  }
}

export function createKakaSvg() {
  const source = fs.readFileSync(sourceUrl, 'utf8'), window = {};
  runInNewContext(source, { window }, { filename: fileURLToPath(sourceUrl), timeout: 1000 });
  const context = new VectorContext();
  const rig = new window.AgentBotPetRig({ getContext: () => context });
  rig.dot = (x, y, rx, ry, fill, stroke, width = 1) => context.shape('ellipse', { cx: number(x), cy: number(y), rx: number(rx), ry: number(ry) }, fill, stroke, width);
  rig.box = (x, y, w, h, radius, fill, stroke, width = 1) => context.shape('rect', {
    x: number(x), y: number(y), width: number(w), height: number(h), rx: number(Math.min(radius, w/2, h/2)),
  }, fill, stroke, width);
  rig.path = (points, stroke, width, fill) => {
    const commands = points.map((point, index) => (index === 0 ? 'M' : point.length === 2 ? 'L' : point.length === 4 ? 'Q' : 'C') + point.map(number).join(' '));
    context.shape('path', { d: commands.join(' ') }, fill, stroke, width);
  };
  rig.body(kakaPose);
  const body = context.shapes.splice(0).join('\n');
  rig.head(kakaPose);
  if (context.stack.length) throw new Error('Unbalanced rig save.');
  const hash = createHash('sha256').update(source).digest('hex');
  return '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200" viewBox="0 0 200 200" role="img" aria-labelledby="kaka-title kaka-description" stroke-linecap="round" stroke-linejoin="round" color-interpolation="sRGB" style="color-scheme: only light">\n' +
    '  <title id="kaka-title">咔咔</title>\n' +
    '  <desc id="kaka-description">AgentBot 咔咔默认站姿，青色耳机灯、终端与代码符号眼睛，透明背景。</desc>\n' +
    '  <!-- Export: node scripts/export-kaka-svg.mjs\n' +
    '       Source: assets/pet/workspace-pet-rig.js\n' +
    '       SHA-256: ' + hash + ' -->\n' +
    '  <defs>\n' + context.definitions() + '\n  </defs>\n' +
    '  <g id="kaka-body">\n' + body + '\n  </g>\n' +
    '  <g id="kaka-head">\n' + context.shapes.join('\n') + '\n  </g>\n</svg>\n';
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const svg = createKakaSvg();
  fs.writeFileSync(outputUrl, svg);
  fs.writeFileSync(new URL('../site/assets/kaka.svg', import.meta.url), svg);
  await rasterizeAppIcon(Buffer.from(svg), 512).toFile(fileURLToPath(new URL('../site/assets/agent-bot-logo.png', import.meta.url)));
  console.log('Exported ' + fileURLToPath(outputUrl));
}
