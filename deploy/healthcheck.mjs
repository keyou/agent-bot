import http from 'node:http';
import { loadCloudConfiguration } from '../dist/cloud/CloudConfiguration.js';
const settings = loadCloudConfiguration(process.env.AGENT_BOT_CLOUD_SETTINGS || '/run/secrets/cloud.yaml');
const request = http.get({ hostname: '127.0.0.1', port: settings.port, path: '/healthz', headers: { Host: new URL(settings.origin).host }, timeout: 4000 }, response => {
  response.resume();
  response.on('end', () => { process.exitCode = response.statusCode === 200 ? 0 : 1; });
});
request.on('timeout', () => request.destroy(new Error('Health check timed out.')));
request.on('error', () => { process.exitCode = 1; });
