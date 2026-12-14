// One design, one instance, one canvas. The browser grants no Workspace credentials.
(() => {
  const size = 256;
  let canvas, ctx, render, lastTime;
  function paint(type, env, r) {
    if (!render || r.time < lastTime) render = Kaka.create(type, ctx);
    lastTime = r.time;
    ctx.reset();
    ctx.scale(canvas.width / size, canvas.height / size);
    const intent = render(env, r);
    if (canvas.width !== size || canvas.height !== size) throw Error('canvas resized');
    return intent;
  }
  function check(type, frames) {
    let clipped = 0;
    for (const { env, r } of frames) {
      paint(type, env, r);
      const rgba = ctx.getImageData(0, 0, size, size).data;
      let painted = 0, edge = 0;
      for (let i = 0; i < size * size; i++) {
        if (rgba[4 * i + 3] < 120) continue;
        painted++;
        if (i < size || i >= size * (size - 1) || i % size === 0 || i % size === size - 1) edge++;
      }
      if (painted < 12) return 'empty';
      // A lone rain drop or spark hitting the edge needn't trigger a revision.
      if (edge >= 3) clipped++;
    }
    return clipped > frames.length / 5 ? 'clipped' : 'ok';
  }
  self.onmessage = ({ data }) => {
    const { type, frames, env, r } = data;
    try {
      if (!canvas) {
        if (typeof OffscreenCanvas === 'undefined') return self.postMessage({ result: 'unsupported' });
        canvas = new OffscreenCanvas(size, size);
        ctx = canvas.getContext('2d', { willReadFrequently: !!frames });
        if (!ctx || !ctx.reset) return self.postMessage({ result: 'unsupported' });
        if (Kaka.designs.size !== 1 || typeof Kaka.designs.get(type)?.draw !== 'function') throw Error('registration');
      }
      if (frames) return self.postMessage({ result: check(type, frames) });
      const intent = paint(type, env, r);
      const bitmap = canvas.transferToImageBitmap();
      self.postMessage({ bitmap, intent }, [bitmap]);
    } catch {
      self.postMessage({ result: 'failed' });
    }
  };
})();
