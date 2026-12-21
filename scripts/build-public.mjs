import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { GATEWAY_IMAGE, TURN_IMAGE } from '../deploy/public/configuration.mjs';

const { values } = parseArgs({ options: { output: { type: 'string' }, platform: { type: 'string', default: 'linux/amd64' },
  wsl: { type: 'string', default: 'AgentBot-Docker' }, tag: { type: 'string' }, help: { type: 'boolean' } } });
if (values.help) {
  console.log('node scripts/build-public.mjs [--output directory] [--platform linux/amd64|linux/arm64] [--wsl distro] [--tag image:tag]'); process.exit(0);
}
if (!['linux/amd64', 'linux/arm64'].includes(values.platform)) throw new Error('Unsupported target platform.');
const repository = fileURLToPath(new URL('../', import.meta.url));
const version = JSON.parse(fs.readFileSync(path.join(repository, 'package.json'), 'utf8')).version;
const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
const release = 'agentbot-public-' + version + '-' + stamp + '-' + values.platform.split('/')[1];
const destination = path.resolve(values.output ?? path.join(repository, '.tmp', 'public-builds'));
const bundle = path.join(destination, release);
fs.mkdirSync(destination, { recursive: true }); fs.mkdirSync(bundle);
function run(executable, args, capture = false, trim = true) {
  const result = spawnSync(executable, args, { cwd: repository, windowsHide: true, encoding: 'utf8', stdio: capture ? 'pipe' : 'inherit', maxBuffer: 8 * 1024 * 1024 });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(executable + ' failed (' + result.status + ')' + (capture ? ': ' + result.stderr : ''));
  return trim ? result.stdout?.trim() : result.stdout;
}
const windows = process.platform === 'win32';
const linuxPath = value => windows ? run('wsl.exe', ['-d', values.wsl, '-u', 'root', '--exec', 'wslpath', '-a', '-u', value.replaceAll('\\', '/')], true) : value;
const docker = (args, capture = false) => windows ? run('wsl.exe', ['-d', values.wsl, '-u', 'root', '--exec', 'docker', ...args], capture) : run('docker', args, capture);
const reference = values.tag ?? 'agentbot-cloud:' + version + '-' + stamp.toLowerCase();
if (!/^[a-z0-9][a-z0-9./:_-]+$/.test(reference) || !reference.includes(':')) throw new Error('Expected a tagged image reference.');
console.log('Building ' + reference + ' for ' + values.platform);
docker(['build', '--platform', values.platform, '-t', reference, '-f', linuxPath(path.join(repository, 'Dockerfile')), linuxPath(repository)]);
const references = { app: reference, gateway: GATEWAY_IMAGE, turn: TURN_IMAGE }, images = {}, layers = {};
for (const [key, name] of Object.entries(references)) {
  if (key !== 'app') docker(['pull', '--platform', values.platform, name]);
  const info = JSON.parse(docker(['image', 'inspect', name], true))[0];
  if (info.Os + '/' + info.Architecture !== values.platform) throw new Error('Image platform mismatch: ' + name);
  images[key] = info.Id;
  layers[key] = info.RootFS.Layers;
}
docker(['save', '-o', linuxPath(path.join(bundle, 'images.tar')), ...Object.values(images)]);
// Docker's classic and containerd stores use different immutable image identities.
const archiveTar = path.join(bundle, 'images.tar'), tar = windows ? 'tar.exe' : 'tar';
const entries = JSON.parse(run(tar, ['-xOf', archiveTar, 'manifest.json'], true)), configIds = {};
const archived = entries.map(entry => {
  if (!/^[a-zA-Z0-9/._-]+$/.test(entry.Config) || entry.Config.split('/').includes('..')) throw new Error('Invalid image archive config path.');
  const content = run(tar, ['-xOf', archiveTar, entry.Config], true, false);
  return { config: JSON.parse(content), digest: 'sha256:' + createHash('sha256').update(content).digest('hex') };
});
for (const [key, expected] of Object.entries(layers)) {
  const candidates = archived.filter(entry => entry.config.os + '/' + entry.config.architecture === values.platform && JSON.stringify(entry.config.rootfs?.diff_ids) === JSON.stringify(expected));
  if (candidates.length !== 1) throw new Error('Cannot establish immutable archive identity for ' + key);
  configIds[key] = candidates[0].digest;
}
for (const name of ['configuration.mjs', 'compose.mjs', 'configure.mjs', 'admin_access.py', 'deploy.py', 'deploy.sh', 'settings.example.json']) {
  fs.copyFileSync(path.join(repository, 'deploy', 'public', name), path.join(bundle, name));
}
fs.copyFileSync(path.join(repository, 'docs', 'public-deployment.md'), path.join(bundle, 'README.md'));
const manifest = { version: 1, release, applicationVersion: version, createdAt: new Date().toISOString(), platform: values.platform,
  source: { commit: run('git', ['rev-parse', 'HEAD'], true), dirty: !!run('git', ['status', '--porcelain'], true) }, images, configIds, references };
fs.writeFileSync(path.join(bundle, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
const hashes = [];
for (const name of fs.readdirSync(bundle).sort()) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(path.join(bundle, name))) hash.update(chunk);
  hashes.push(hash.digest('hex') + '  ' + name);
}
fs.writeFileSync(path.join(bundle, 'SHA256SUMS'), hashes.join('\n') + '\n');
const archive = path.join(destination, release + '.tar.gz');
run(windows ? 'tar.exe' : 'tar', ['-czf', archive, '-C', destination, release]);
const hash = createHash('sha256'); for await (const chunk of fs.createReadStream(archive)) hash.update(chunk);
fs.writeFileSync(archive + '.sha256', hash.digest('hex') + '  ' + path.basename(archive) + '\n');
console.log(JSON.stringify({ archive, checksum: archive + '.sha256', bundle, images, source: manifest.source }, null, 2));
