import fs from 'node:fs';
import http from 'node:http';
import YAML from 'yaml';
const config = YAML.parse(fs.readFileSync('/run/secrets/admin.yaml', 'utf8'));
const request = http.get({ host: '127.0.0.1', port: config.port, path: '/healthz', headers: { Host: new URL(config.origin).host }, timeout: 3000 }, response => { response.resume(); if (response.statusCode !== 200) process.exitCode = 1; });
request.on('timeout', () => request.destroy()); request.on('error', () => { process.exitCode = 1; });
