import fs from 'node:fs';
import os from 'node:os';
import { isIP } from 'node:net';
import { createTcpForwarder } from './network.mjs';

const filename = process.argv[2];
if (!filename) throw new Error('A private deployment state file is required.');
let current, listener, busy = false, stopped = false;
const state = () => JSON.parse(fs.readFileSync(filename, 'utf8'));
async function refresh() {
  if (busy || stopped) return;
  busy = true;
  try {
    const configuration = state();
    const address = configuration.windowsListenAddress;
    const enabled = configuration.windowsForwardEnabled && address;
    const key = enabled ? address + ':' + configuration.port : '';
    if (current === key) return;
    await listener?.close(); listener = undefined; current = '';
    if (!enabled) return;
    if (isIP(address) !== 4 || !Object.values(os.networkInterfaces()).flat().some(value => value?.address === address)) {
      throw new Error('The configured Windows listen address is not assigned to this computer.');
    }
    const next = createTcpForwarder(() => ({ host: state().wslAddress, port: configuration.port }));
    next.server.on('error', error => { process.stderr.write(error.message + '\n'); current = undefined; });
    await new Promise((resolve, reject) => {
      next.server.once('error', reject);
      next.server.listen(configuration.port, address, resolve);
    });
    listener = next; current = key;
    process.stdout.write(JSON.stringify({ listening: key, tls: 'passthrough' }) + '\n');
  } catch (error) { process.stderr.write(error.message + '\n'); }
  finally { busy = false; }
}
const timer = setInterval(() => void refresh(), 2000);
const shutdown = () => { stopped = true; clearInterval(timer); void listener?.close(); };
process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
await refresh();
