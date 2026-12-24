// Page-local timings only. Never retain events, task identifiers, or DOM nodes.
const samples = [];
const now = () => window.performance.now();
const elapsed = (start, end = now()) => Math.max(0, Math.round(end - start));
const eventTime = (stamp, fallback) => stamp > 0 && stamp <= fallback ? stamp : fallback;
let visibility = 0, lastShown;
document.addEventListener('visibilitychange', () => { visibility++; lastShown = undefined; });
function record(sample) {
  if (samples.length === 64) samples.shift();
  samples.push(sample);
}
window.agentBotPerformance = {
  recent(kind) { return samples.filter(row => !kind || row.kind === kind).map(row => ({...row})); },
};

// A task queued from rAF runs after the browser's rendering opportunity.
// This is a paint estimate, not the time at which the network request resolved.
function afterFrame(callback) {
  window.requestAnimationFrame(() => setTimeout(callback, 0));
}

export function measureSwitch(nav, signal, previousTurns, loadingOlder) {
  if (document.hidden || !window.performance?.now) return;
  const epoch = visibility, begin = now(), input = eventTime(nav.inputTime, begin);
  const sample = {
    kind:'switch', at:Date.now(), source:nav.initial ? 'initial' : nav.history ? 'history' : nav.position ? 'search' : 'task',
    dwellMs:lastShown === undefined ? undefined : elapsed(lastShown, input),
    previousTurns, loadingOlder, inputDelayMs:elapsed(input, begin),
  };
  let requested, headers, received, done = false;
  const first = () => {
    if (done || epoch !== visibility || sample.firstPaintMs !== undefined) return;
    lastShown = now();
    sample.firstPaintMs = elapsed(input, lastShown);
  };
  const finish = result => {
    if (done) return;
    done = true;
    signal.removeEventListener('abort', cancel);
    if (epoch !== visibility || document.hidden) return;
    sample.result = result;
    sample.totalMs = elapsed(input);
    record(sample);
  };
  const cancel = () => finish('cancelled');
  signal.addEventListener('abort', cancel, {once:true});
  return {
    request(cached) {
      requested = now();
      sample.cached = cached;
      sample.beforeRequestMs = elapsed(begin, requested);
      if (cached) afterFrame(first);
    },
    headers() { headers = now(); },
    response(data) {
      received = now();
      sample.requestMs = elapsed(requested, received);
      if (headers !== undefined) {
        sample.waitHeadersMs = elapsed(requested, headers);
        sample.bodyMs = elapsed(headers, received);
      }
      if (Number.isFinite(data.serverMs)) sample.serverMs = data.serverMs;
      sample.turns = data.turns?.length;
    },
    complete(success, visible) {
      if (!success || !visible) return finish(success ? 'not-visible' : 'failed');
      sample.renderMs = elapsed(received);
      afterFrame(() => { first(); finish('ok'); });
    },
  };
}

export function measureResize(panel, stamp) {
  if (document.hidden || !window.performance?.now) return;
  const epoch = visibility, start = eventTime(stamp, now());
  const sample = {kind:'resize', at:Date.now(), panel, frames:0, over33:0, over50:0,
    maxFrameMs:0, maxInputWaitMs:0, maxApplyMs:0};
  let frameStart, sum = 0;
  // Sample only frames that actually applied a pointer update. Waiting with
  // the button held still must not count as a slow frame.
  const boundary = () => {
    const gap = now() - frameStart;
    sum += gap;
    sample.frames++;
    if (gap > 1000 / 30) sample.over33++;
    if (gap > 50) sample.over50++;
    sample.maxFrameMs = Math.max(sample.maxFrameMs, Math.round(gap));
  };
  return {
    frame(inputTime) {
      frameStart = now();
      sample.maxInputWaitMs = Math.max(sample.maxInputWaitMs, elapsed(eventTime(inputTime, frameStart), frameStart));
      window.requestAnimationFrame(boundary);
    },
    applied() { sample.maxApplyMs = Math.max(sample.maxApplyMs, elapsed(frameStart)); },
    end(released, time) {
      const end = eventTime(time, now());
      afterFrame(() => {
        if (epoch !== visibility || document.hidden || !sample.frames) return;
        sample.result = released ? 'ok' : 'cancelled';
        sample.durationMs = elapsed(start, end);
        sample.releaseMs = elapsed(end);
        sample.avgFrameMs = Math.round(sum / sample.frames);
        record(sample);
      });
    },
  };
}
