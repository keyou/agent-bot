const selector = 'iframe.workspace-visualization';
const connections = new WeakMap();
const snapshots = new Map();
const theme = () => document.documentElement.dataset.workspaceTheme === 'dark' ? 'dark' : 'light';

// Only the sandboxed frame that created a channel can resize itself or save its own controls.
window.addEventListener('message', event => {
  if (event.data !== 'agentbot-visualization' || event.origin !== 'null' || event.ports?.length !== 1 || !event.source) return;
  const frame = Array.from(document.querySelectorAll(selector)).find(item => item.contentWindow === event.source);
  if (!frame) return;
  const port = event.ports[0], key = frame.src;
  connections.get(frame)?.close();
  connections.set(frame,port);
  port.onmessage = ({data}) => {
    if (!frame.isConnected || connections.get(frame) !== port) { port.close(); return; }
    if (Number.isFinite(data?.height)) {
      const height = String(Math.max(48, Math.min(4096, Math.ceil(data.height))));
      if (frame.height !== height) frame.height = height;
    }
    if (typeof data?.state === 'string' && data.state.length <= 16384) {
      try { JSON.parse(data.state); } catch { return; }
      snapshots.delete(key);
      snapshots.set(key,data.state);
      if (snapshots.size > 64) snapshots.delete(snapshots.keys().next().value);
    }
  };
  port.postMessage({theme:theme(), state:snapshots.get(key)});
});

if (typeof MutationObserver === 'function') {
  new MutationObserver(() => {
    for (const frame of document.querySelectorAll(selector)) connections.get(frame)?.postMessage({theme:theme()});
  }).observe(document.documentElement, { attributes:true, attributeFilter:['data-workspace-theme'] });
}
