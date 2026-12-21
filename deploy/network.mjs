import net from 'node:net';

export function deploymentOrigin(value, port) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.pathname !== '/' || url.search || url.hash
    || Number(url.port || 443) !== port) throw new Error('The public origin must be an HTTPS origin using the deployment port, without a path or credentials.');
  return url.origin;
}

/** Opaque TCP forwarding: TLS, Host, Origin and cookies are unchanged. */
export function createTcpForwarder(target) {
  const sockets = new Set();
  const server = net.createServer(client => {
    let endpoint;
    try { endpoint = target(); } catch { client.destroy(); return; }
    if (net.isIP(endpoint.host) !== 4 || !Number.isInteger(endpoint.port) || endpoint.port < 1 || endpoint.port > 65535) {
      client.destroy(); return;
    }
    const upstream = net.createConnection(endpoint);
    sockets.add(client); sockets.add(upstream);
    const close = () => { client.destroy(); upstream.destroy(); sockets.delete(client); sockets.delete(upstream); };
    client.on('error', close); upstream.on('error', close);
    client.on('close', close); upstream.on('close', close);
    client.setTimeout(300_000, close); upstream.setTimeout(10_000, close);
    upstream.once('connect', () => upstream.setTimeout(300_000));
    client.setKeepAlive(true, 30_000); upstream.setKeepAlive(true, 30_000);
    client.pipe(upstream); upstream.pipe(client);
  });
  server.maxConnections = 256;
  return { server, close: async () => {
    for (const socket of sockets) socket.destroy();
    if (server.listening) await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  } };
}
