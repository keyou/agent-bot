import type { IncomingMessage } from 'node:http';
import { expect, test } from 'vitest';
import { RecoveryAdmission } from '../../src/cloud/RecoveryAdmission.js';
import { clientAddress } from '../../src/cloud/ClientAddress.js';
import { HttpError, RateLimiter } from '../../src/cloud/HttpSecurity.js';
import { IpAllowList } from '../../src/utils/IpAllowList.js';
import { reconnectDelay, retryAfterMs } from '../../src/protocol/RetryPolicy.js';
import { CloudServer } from '../../src/cloud/CloudServer.js';
import { WebSocket } from 'ws';
import { once } from 'node:events';
import { createServer, type AddressInfo } from 'node:net';

test('admission caps both bursts and concurrent handshakes; releases are idempotent', () => {
  let now = 0; const gate = new RecoveryAdmission(20, 20, 2, () => now);
  const first = gate.acquire(), second = gate.acquire();
  expect(() => gate.acquire()).toThrow(HttpError);
  first(); first(); const third = gate.acquire();
  expect(() => gate.acquire()).toThrow(HttpError);
  second(); third();
  for (let i = 0; i < 17; i++) gate.acquire()();
  expect(() => gate.acquire()).toThrow(expect.objectContaining({status:503,retryAfterMs:1000}));
  now = 50; gate.acquire()(); expect(() => gate.acquire()).toThrow();
  now = 10_000; for (let i = 0; i < 20; i++) gate.acquire()();
  expect(() => gate.acquire()).toThrow();
});

test('5000 recovering clients remain rate bounded and eventually connect with jittered retries', () => {
  let now = 0, seed = 123456789;
  const random = () => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return seed / 2 ** 32; };
  const gate = new RecoveryAdmission(20, 20, 32, () => now);
  const clients = Array.from({length:5000}, () => ({at:reconnectDelay(0, 0, random), failures:1}));
  const accepted = new Map<number, number>(); let completed = 0;
  while (clients.length) {
    clients.sort((a,b) => a.at-b.at); const client = clients.shift()!; now = client.at;
    try { gate.acquire()(); completed++; const second = Math.floor(now/1000); accepted.set(second, (accepted.get(second) ?? 0)+1); }
    catch (error) { client.at += reconnectDelay(client.failures++, (error as HttpError).retryAfterMs, random); clients.push(client); }
    if (now > 600_000) throw new Error('Clients failed to converge.');
  }
  expect(completed).toBe(5000); expect(Math.max(...accepted.values())).toBeLessThanOrEqual(40);
  expect(now).toBeGreaterThan(240_000); expect(now).toBeLessThan(300_000);
  const late = Array.from({length:1000}, () => reconnectDelay(50, 60_000, random));
  expect(new Set(late).size).toBeGreaterThan(900);
  expect(Math.min(...late)).toBeGreaterThanOrEqual(75_000); expect(Math.max(...late)).toBeLessThanOrEqual(90_000);
});

test('Retry-After supports seconds, HTTP dates, invalid values and rate-window deadlines', () => {
  expect(retryAfterMs('12')).toBe(12_000); expect(retryAfterMs('invalid')).toBe(0);
  expect(retryAfterMs('Thu, 01 Jan 1970 00:01:00 GMT', 10_000)).toBe(50_000);
  expect(retryAfterMs('999999999999')).toBe(86_400_000);
  const limiter = new RateLimiter(); limiter.consume('ip', 1, 60_000, 0);
  expect(() => limiter.consume('ip', 1, 60_000, 10_000)).toThrow(expect.objectContaining({status:429,retryAfterMs:50_000}));
});

test('only explicitly trusted proxy peers may supply a single valid client address', () => {
  const trusted = new IpAllowList(['127.0.0.1','::1']);
  const request = (peer: string, header?: string | string[]) => ({socket:{remoteAddress:peer},headers:{'x-agentbot-client-ip':header}} as unknown as IncomingMessage);
  expect(clientAddress(request('::ffff:127.0.0.1','::ffff:203.0.113.5'), trusted)).toBe('203.0.113.5');
  expect(clientAddress(request('203.0.113.7','127.0.0.1'), trusted)).toBe('203.0.113.7');
  expect(clientAddress(request('127.0.0.1','203.0.113.7'), new IpAllowList([]))).toBe('127.0.0.1');
  for (const value of [undefined, 'garbage', '203.0.113.5, 127.0.0.1', ['203.0.113.5']]) {
    expect(() => clientAddress(request('127.0.0.1', value), trusted)).toThrow();
  }
});

test('HTTP recovery returns bounded overload responses while health remains available; socket admission releases on close', async () => {
  const probe = createServer(); await new Promise<void>(resolve => probe.listen(0,'127.0.0.1',resolve));
  const port = (probe.address() as AddressInfo).port; await new Promise<void>(resolve => probe.close(() => resolve()));
  const origin = 'http://127.0.0.1:'+port, headers = {};
  const cloud = new CloudServer({origin,host:'127.0.0.1',port,sqlitePath:':memory:',development:true,accounts:{enabled:true,registration:'open'},
    recovery:{requestsPerSecond:1,requestBurst:5,maxConcurrentHandshakes:1}});
  await cloud.start();
  const sockets: WebSocket[] = [];
  const socket = () => { const ws = new WebSocket(origin.replace('http:','ws:')+'/device/connect',{headers:{'x-agentbot-client-nonce':'x'.repeat(43)}}); sockets.push(ws); return ws; };
  try {
    const responses = await Promise.all(Array.from({length:100}, () => fetch(origin+'/auth/session',{headers})));
    expect(responses.filter(r => r.status === 200).length).toBeLessThanOrEqual(6);
    for (const response of responses.filter(r => r.status !== 200)) {expect(response.status).toBe(503); expect(response.headers.get('retry-after')).toBe('1');}
    await Promise.all(responses.map(response => response.arrayBuffer()));
    expect((await fetch(origin+'/healthz',{headers})).status).toBe(200);
    const first = socket(); await once(first,'message');
    const rejected = socket(); rejected.on('error', () => {});
    const [, response] = await once(rejected,'unexpected-response');
    expect(response.statusCode).toBe(503); expect(response.headers['retry-after']).toBe('1'); response.resume(); rejected.terminate();
    const closed = once(first,'close'); first.close(); await closed;
    const next = socket(); expect(JSON.parse(String((await once(next,'message'))[0])).type).toBe('challenge');
  } finally { for (const ws of sockets) ws.terminate(); await cloud.close(); }
});
