import { group, pi, ink, mat, box, cylinder, ring, contact, decal, label, tex } from './parts.js';
import { createKaka } from './kaka.js';

export function studio(root) {
  const kit = group(root, 0, 0.22, 0);
  kit.rotation.y = -0.375;
  const blue = mat(0x0041d3, 0.32, 0.13),
    slate = mat(0x182739, 0.41, 0.32);
  const porcelain = mat(0xf5f7ff, 0.37),
    silver = mat(0xc1cddd, 0.31, 0.47);
  const gold = mat(0xff7828, 0.38, 0.04);
  box(kit, silver, 0, -2.112, 0, 5.11, 0.413, 3.345, 0.177);
  box(kit, slate, 0, -2.244, 0, 5.064, 0.14, 3.254, 0.07);
  box(kit, porcelain, 0, -1.956, 0, 5.069, 0.17, 3.328, 0.082);
  box(kit, slate, 0, -1.883, 0, 4.833, 0.058, 3.088, 0.023);
  const pad = group(kit);
  function key(parent, x, z, w, d, top, material, legend, color = '#33455a', fs = 0.311) {
    const k = group(parent, x, top, z);
    const depth = top + 1.89;
    box(k, material, 0, -depth / 2, 0, w, depth, d, 0.102);
    box(k, material, 0, -0.017, 0, w - 0.084, 0.13, d - 0.084, 0.061);
    if (legend) {
      const tag = label(k, legend, 0, 0.049, 0, w * 0.79, fs, color, 550);
      tag.rotation.x = -pi / 2;
    }
    return k;
  }
  key(pad, 0, -0.271, 2.746, 1.722, -1.36, mat(0xadcdfc, 0.33, 0.04));
  const icon = tex(1024, 200, (c) => {
    c.font = '550 120px "Segoe UI",sans-serif';
    c.fillStyle = '#ffffff';
    c.fillText('Enter', 246, 145);
    c.lineWidth = 20;
    c.lineJoin = 'round';
    c.lineCap = 'round';
    c.strokeStyle = '#ffffff';
    c.beginPath();
    c.moveTo(774, 52);
    c.lineTo(774, 125);
    c.lineTo(635, 125);
    c.moveTo(675, 85);
    c.lineTo(635, 125);
    c.lineTo(675, 165);
    c.stroke();
  });
  const keys = [
    key(kit, -1.912, 0.106, 0.932, 0.881, -1.562, porcelain, '{ }'),
    key(kit, 1.912, 0.106, 0.932, 0.881, -1.562, porcelain, '#'),
    key(kit, -1.912, -0.913, 0.932, 1.043, -1.56, gold, 'esc', '#3b1c08', 0.25),
    key(kit, -1.912, 1.09, 0.932, 0.842, -1.59, porcelain, 'ctrl', '#52617b', 0.25),
    key(kit, -0.91, 1.09, 0.914, 0.842, -1.588, porcelain, '/'),
    key(kit, 0.02, 1.09, 0.852, 0.842, -1.588, porcelain, '< >', '#52617b', 0.24),
    key(kit, 1.424, 1.09, 1.897, 0.842, -1.59, blue, ''),
  ];
  const enter = decal(keys[6], 0, 0.05, 0, 1.76, 0.344, icon);
  enter.rotation.x = -pi / 2;
  box(kit, slate, 0, -1.707, -1.357, 2.708, 0.262, 0.239, 0.074);
  const lights = [];
  for (let i = 0; i < 17; i++) {
    const light = box(kit, ink(0x53f3df), -0.94 + i * 0.117, -1.574, -1.36, 0.066, 0.012, 0.057, 0.004);
    lights.push(light);
  }
  const dial = group(kit, 1.91, -1.535, -0.899);
  cylinder(dial, slate, 0, -0.118, 0, 0.441, 0.33);
  cylinder(dial, silver, 0, 0.096, 0, 0.393, 0.33);
  const brim = ring(dial, slate, 0, 0.014, 0, 0.378, 0.015);
  brim.rotation.x = pi / 2;
  cylinder(dial, porcelain, 0, 0.258, 0, 0.372, 0.03);
  box(dial, slate, 0, 0.276, 0.25, 0.03, 0.01, 0.175, 0.004);
  for (let j = 0; j < 44; j++) {
    const theta = (2 * pi * j) / 44;
    const knurl = box(dial, silver, 0.39 * Math.cos(theta), 0.104, 0.39 * Math.sin(theta), 0.013, 0.276, 0.021, 0);
    knurl.rotation.y = -theta;
  }
  label(kit, 'K A K A      /      0 1', -1.5, -2.092, 1.679, 1.58, 0.112, '#3c495b', 600);
  const led = box(kit, ink(0x1175ff), 1.99, -2.095, 1.675, 0.348, 0.03, 0.02, 0.008);
  const bot = createKaka(pad);
  bot.root.position.set(0, 0.04, -0.186);
  const ground = tex(960, 720, (c, w, h) => {
    for (const [blur, offset, color] of [
      [53, 26, '#33436655'],
      [24, 12, '#14294566'],
      [7, 6, '#14233b66'],
    ]) {
      c.filter = 'blur(' + blur + 'px)';
      c.fillStyle = color;
      c.beginPath();
      c.roundRect(w / 2 - 297 + offset, h / 2 - 183 - offset * 1.2, 594, 374, 32);
      c.fill();
    }
  });
  const floor = decal(kit, 0, -2.32, 0, 8, 6, ground);
  floor.rotation.x = -pi / 2;
  contact(pad, 0, -1.309, -0.02, 2.1, 1.4, 0.69);
  return {
    up: 0.395,
    height: 6.28,
    width: 6.98,
    action(t, g, a) {
      const hit = Math.exp(-Math.pow(((t % 5.3) - 3.52) / 0.18, 2));
      keys[6].position.y = -1.59 - 0.095 * hit;
      bot.root.position.y = 0.045 - 0.035 * hit;
      dial.rotation.y = 0.42 * Math.sin(t * 0.9);
      led.material.color.setRGB(0.025, 0.24 + 0.21 * Math.cos(t * 2.52), 1);
      keys[4].position.y = -1.59 - 0.067 * Math.max(0, Math.sin(t * 3.44)) ** 8;
      lights.forEach((m, i) => m.material.color.setRGB(0.01, 0.31 + 0.62 * Math.sin(i * 0.24 + t * 2.7) ** 4, 1));
      bot.animate(t, g, a);
    },
  };
}
