import * as T from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { studio } from './studio.js';
import { orbit } from './orbit.js';

function makeScene(dark, env) {
  const scene = new T.Scene(),
    root = new T.Group();
  scene.add(root);
  scene.environment = env;
  scene.environmentIntensity = dark ? 0.41 : 0.67;
  root.position.y = dark ? 0.023 : 0.36;
  const content = dark ? orbit(root) : studio(root);
  scene.add(new T.HemisphereLight(dark ? 0x85c3ff : 0xffffff, dark ? 0x233955 : 0xc4d5ef, dark ? 0.84 : 1.12));
  function sun(x, y, z, color, power) {
    const light = new T.DirectionalLight(color, power);
    light.position.set(x, y, z);
    scene.add(light);
    return light;
  }
  const main = sun(-4.8, 7, 5, dark ? 0x92d4ff : 0xffefda, dark ? 2.05 : 2.3);
  main.castShadow = true;
  main.shadow.mapSize.set(1024, 1024);
  Object.assign(main.shadow.camera, { left: -4.35, right: 4.35, top: 4.35, bottom: -4.35, near: 0.3, far: 25 });
  main.shadow.normalBias = 0.011;
  main.shadow.bias = -0.00018;
  sun(4, 1.4, 3, dark ? 0x7693ff : 0xcee7ff, dark ? 1.1 : 0.82);
  sun(3.8, 4.8, -4, dark ? 0x52e4ff : 0xc0e5ff, dark ? 7.4 : 2.31);
  if (dark) sun(-4, -0.5, -2, 0x4392ff, 4.24);
  return { scene, ...content };
}

function releaseScene(scene) {
  const resources = new Set();
  scene.traverse((node) => {
    if (node.geometry) resources.add(node.geometry);
    if (node.shadow) resources.add(node.shadow);
    for (const material of [node.material].flat()) {
      if (!material) continue;
      resources.add(material);
      if (material.map) resources.add(material.map);
    }
  });
  for (const resource of resources) resource.dispose();
}

export function mountKaka(stage) {
  const canvas = document.createElement('canvas');
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  const camera = new T.PerspectiveCamera(26, 1, 0.1, 80);
  const events = new AbortController();
  const options = { signal: events.signal };
  const gaze = { x: 0, y: 0 },
    target = { x: 0, y: 0 };
  const attention = { password: 0 };
  let env,
    item,
    frame,
    last = 0,
    time = 0,
    dark;
  let visible = false;
  const resize = new ResizeObserver(size);
  const themes = new MutationObserver(select);
  const viewport = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    resume();
  });

  function dispose() {
    if (events.signal.aborted) return;
    events.abort();
    resize.disconnect();
    themes.disconnect();
    viewport.disconnect();
    cancelAnimationFrame(frame);
    canvas.remove();
    if (item) releaseScene(item.scene);
    env?.dispose();
    renderer.dispose();
  }

  function select() {
    const night = document.documentElement.dataset.workspaceTheme === 'dark';
    if (dark === night) return;
    dark = night;
    if (item) releaseScene(item.scene);
    item = makeScene(dark, env.texture);
    time = dark ? 1.27 : 0.34;
    last = 0;
    size();
  }

  function size() {
    const w = stage.clientWidth,
      h = stage.clientHeight;
    if (!w || !h) return;
    const ratio = Math.min(2, Math.max(1.5, window.devicePixelRatio), 2048 / Math.max(w, h));
    renderer.setSize(Math.round(w * ratio), Math.round(h * ratio), false);
    camera.aspect = w / h;
    const dist = Math.max(item.height, item.width / camera.aspect) / 2 / Math.tan((camera.fov * Math.PI) / 360);
    camera.position.set(0, dist * Math.sin(item.up), dist * Math.cos(item.up));
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    draw(0);
  }

  function draw(dt) {
    time += dt;
    const ease = 1 - Math.exp(-dt * 5);
    gaze.x += (target.x - gaze.x) * ease;
    gaze.y += (target.y - gaze.y) * ease;
    const sensitive = document.activeElement?.matches('#password, #recovery-code') ? 1 : 0;
    attention.password += (sensitive - attention.password) * (dt ? 1 - Math.exp(-dt * 15) : 1);
    item.action(time, gaze, attention);
    renderer.render(item.scene, camera);
  }
  function animate(timestamp) {
    if (timestamp - last >= 1000 / 30 - 1) {
      draw(last ? Math.min(0.09, (timestamp - last) / 1000) : 0.016);
      last = timestamp;
    }
    frame = requestAnimationFrame(animate);
  }
  function resume() {
    cancelAnimationFrame(frame);
    last = 0;
    if (visible && !document.hidden) frame = requestAnimationFrame(animate);
  }

  try {
    renderer.toneMapping = T.NeutralToneMapping;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = T.PCFSoftShadowMap;
    const gen = new T.PMREMGenerator(renderer),
      room = new RoomEnvironment();
    try {
      env = gen.fromScene(room, 0.04);
    } finally {
      gen.dispose();
      room.dispose();
    }
    select();
    stage.append(canvas);
    resize.observe(stage);
    viewport.observe(stage);
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-workspace-theme'] });
    document.addEventListener('visibilitychange', resume, options);
    window.addEventListener(
      'pointermove',
      (e) => {
        if (e.pointerType !== 'mouse') return;
        const r = stage.getBoundingClientRect();
        if (!r.width || !r.height) return;
        target.x = T.MathUtils.clamp(((e.clientX - r.left) / r.width) * 2 - 1, -1, 1);
        target.y = T.MathUtils.clamp(((e.clientY - r.top) / r.height) * 2 - 1, -1, 1);
      },
      options
    );
    document.addEventListener(
      'pointerleave',
      () => {
        target.x = 0;
        target.y = 0;
      },
      options
    );
    canvas.addEventListener('webglcontextlost', dispose, options);
    return dispose;
  } catch (err) {
    dispose();
    throw err;
  }
}
