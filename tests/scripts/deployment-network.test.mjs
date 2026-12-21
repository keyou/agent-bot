import { afterEach, expect, test } from 'vitest';
import net from 'node:net';
import { once } from 'node:events';
import { createTcpForwarder, deploymentOrigin } from '../../deploy/network.mjs';

const cleanup = [];
afterEach(async () => { for (const close of cleanup.splice(0).reverse()) await close(); });
test('accepts exact HTTPS origins and rejects URL components or mismatched ports', () => {
  expect(deploymentOrigin('https://10.1.2.3:9443/', 9443)).toBe('https://10.1.2.3:9443');
  expect(deploymentOrigin('https://workspace.example.com', 443)).toBe('https://workspace.example.com');
  for (const value of ['http://10.1.2.3:9443', 'https://u:p@10.1.2.3:9443', 'https://10.1.2.3:9443/path',
    'https://10.1.2.3:9443/?a=b', 'https://10.1.2.3:9443/#x', 'https://10.1.2.3:443']) {
    expect(() => deploymentOrigin(value, 9443)).toThrow();
  }
});
test('forwards opaque binary traffic and closes active connections on shutdown', async () => {
  const sockets = new Set();
  const echo = net.createServer(socket => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); socket.pipe(socket); });
  echo.listen(0, '127.0.0.1'); await once(echo, 'listening');
  cleanup.push(async () => { for (const socket of sockets) socket.destroy(); await new Promise(resolve => echo.close(resolve)); });
  const bridge = createTcpForwarder(() => ({ host: '127.0.0.1', port: echo.address().port }));
  cleanup.push(bridge.close); bridge.server.listen(0, '127.0.0.1'); await once(bridge.server, 'listening');
  const client = net.connect(bridge.server.address().port, '127.0.0.1');
  cleanup.push(() => client.destroy()); await once(client, 'connect');
  const sent = Buffer.from([22, 3, 3, 0, 5, 0, 255, 128, 1, 0]);
  const received = once(client, 'data'); client.write(sent);
  expect((await received)[0]).toEqual(sent);
  const closed = once(client, 'close'); await bridge.close(); await closed;
});
