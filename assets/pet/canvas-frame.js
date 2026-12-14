// Only this opaque-origin frame creates workers. Model code never runs in a document.
(() => {
  const host = document.getElementById('renderer').textContent;
  window.addEventListener('message', event => {
    const port = event.ports[0];
    if (event.source !== parent || !port || typeof event.data !== 'string') return;
    const url = URL.createObjectURL(new Blob([host, '\n', event.data], { type: 'text/javascript' }));
    let worker;
    const stop = () => {
      worker?.terminate();
      URL.revokeObjectURL(url);
      port.close();
    };
    const failed = result => {
      port.postMessage({ result });
      stop();
    };
    try {
      worker = new Worker(url);
      worker.onerror = () => failed('failed');
      worker.onmessageerror = () => failed('failed');
      worker.onmessage = ({ data }) => {
        if (data?.bitmap instanceof ImageBitmap) {
          const { bitmap, intent } = data;
          port.postMessage({ bitmap, intent }, [bitmap]);
        } else failed(data?.result || 'failed');
      };
      port.onmessage = ({ data }) => {
        if (data === null) stop();
        else worker.postMessage(data);
      };
    } catch {
      failed('unsupported');
    }
  });
})();
