import fs from 'node:fs';
import os from 'node:os';
import { isIP } from 'node:net';
import { createTcpForwarder } from './network.mjs';
const filename = process.argv[2];
if (!filename) throw new Error('A private deployment state file is required.');
const state = () => JSON.parse(fs.readFileSync(filename, 'utf8'));
let listener, current, busy = false, stopped = false;
async function refresh() {
  if (busy || stopped) return;
  busy = true;
  try {
    const configuration = state(), address = configuration.adminWindowsAddress;
    const enabled = configuration.adminForwardEnabled && address;
    const key = enabled ? address + ':' + configuration.adminPort : '';
    if (current === key) return;
    await listener?.close(); listener = undefined; current = '';
    if (!enabled) return;
    if (isIP(address) !== 4 || (address !== '127.0.0.1' && !Object.values(os.networkInterfaces()).flat().some(value => value?.address === address))) throw new Error('The admin listen address is not assigned to this computer.');
    const next = createTcpForwarder(() => { const nextState = state(); return { host: nextState.wslAddress, port: nextState.adminBackendPort }; });
    next.server.on('error', error => { process.stderr.write(error.message + '\n'); current = undefined; });
    await new Promise((resolve, reject) => { next.server.once('error', reject); next.server.listen(configuration.adminPort, address, resolve); });
    listener = next; current = key; process.stdout.write(JSON.stringify({ listening: key, tls: 'passthrough' }) + '\n');
  } catch (error) { process.stderr.write(error.message + '\n'); }
  finally { busy = false; }
}
const timer = setInterval(() => void refresh(), 2000);
const shutdown = () => { stopped = true; clearInterval(timer); void listener?.close(); };
process.once('SIGTERM', shutdown); process.once('SIGINT', shutdown);
await refresh();
