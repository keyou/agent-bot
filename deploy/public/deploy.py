#!/usr/bin/env python3
"""Linux deployment controller. Requires Python 3, Docker and Compose v2; no npm/Node on the host."""
import argparse
import datetime
import fcntl
import hashlib
import json
import os
from pathlib import Path
import platform
import re
import shlex
import shutil
import ssl
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.request
import urllib.parse
from admin_access import prepare_access, verify_access, ssh_users, tunnel_arguments, administrator_origin, configure_gateway_tls, UnixHTTPSConnection


CONFIG_LABEL = 'io.agentbot.configuration'
# Current bundle, two rollback points, and one more successful release before disposal.
RETAINED_RELEASES = 1 + 2 + 1
BUNDLE_FILES = {'manifest.json', 'images.tar', 'configuration.mjs', 'compose.mjs', 'configure.mjs',
                'admin_access.py', 'deploy.py', 'deploy.sh', 'settings.example.json', 'README.md'}


def service_fingerprints(root, configuration):
    fingerprints = {}
    for name, service in configuration['services'].items():
        inputs = json.loads(json.dumps(service))
        inputs.get('labels', {}).pop(CONFIG_LABEL, None)
        if not inputs.get('labels'): inputs.pop('labels', None)
        contents = {}
        for volume in service.get('volumes', []):
            if volume.get('type') != 'bind' or not volume.get('read_only'): continue
            source = Path(volume['source'])
            if not source.is_relative_to(root): raise ValueError('Configuration mount must stay inside the deployment.')
            if source.is_symlink() or source.resolve() != source: raise ValueError('Configuration mounts must not contain symlinks.')
            files = [source] if source.is_file() else sorted(source.rglob('*')) if source.is_dir() else []
            if not source.exists(): raise ValueError('Missing configuration mount: ' + str(source))
            for item in files:
                if item.is_symlink() or not item.resolve().is_relative_to(root): raise ValueError('Configuration mounts must not contain symlinks.')
                if item.is_file(): contents[str(item.relative_to(root))] = hashlib.sha256(item.read_bytes()).hexdigest()
        fingerprints[name] = hashlib.sha256(json.dumps([inputs, contents], sort_keys=True).encode()).hexdigest()
    for name, service in configuration['services'].items():
        network = service.get('network_mode', '')
        if network.startswith('service:'):
            owner = network.split(':', 1)[1]
            fingerprints[name] = hashlib.sha256((fingerprints[name] + fingerprints[owner]).encode()).hexdigest()
    return fingerprints


def run(args, capture=False):
    environment = {key: value for key, value in os.environ.items() if not key.startswith('COMPOSE_')}
    result = subprocess.run(args, check=True, text=True, stdout=subprocess.PIPE if capture else None, env=environment)
    return result.stdout.strip() if capture else None


def write_json(filename, value):
    fd, name = tempfile.mkstemp(prefix=filename.name + '.', suffix='.tmp', dir=filename.parent)
    temporary = Path(name)
    try:
        with os.fdopen(fd, 'w', encoding='utf-8') as stream:
            json.dump(value, stream, indent=2, ensure_ascii=False)
            stream.write('\n')
            stream.flush()
            os.fsync(stream.fileno())
        temporary.replace(filename)
    finally:
        if temporary.exists(): temporary.unlink()


def verify_bundle(bundle):
    required = BUNDLE_FILES
    seen = set()
    for line in (bundle / 'SHA256SUMS').read_text().splitlines():
        match = re.fullmatch(r'([a-f0-9]{64})  ([a-zA-Z0-9._-]+)', line)
        if not match or match[2] not in required or match[2] in seen:
            raise ValueError('Invalid artifact checksum manifest.')
        name = match[2]
        target = bundle / name
        if target.is_symlink() or not target.is_file():
            raise ValueError('Artifact must be a regular file: ' + name)
        digest = hashlib.sha256()
        with target.open('rb') as stream:
            for block in iter(lambda: stream.read(1024 * 1024), b''):
                digest.update(block)
        if digest.hexdigest() != match[1]:
            raise ValueError('Artifact checksum mismatch: ' + name)
        seen.add(name)
    if seen != required:
        raise ValueError('Artifact is incomplete.')
    manifest = json.loads((bundle / 'manifest.json').read_text())
    architecture = {'x86_64': 'amd64', 'aarch64': 'arm64'}.get(platform.machine())
    if manifest.get('version') != 1 or manifest.get('platform') != 'linux/' + str(architecture):
        raise ValueError('Artifact platform does not match this Linux host.')
    if any(set(manifest.get(field, {})) != {'app', 'gateway', 'turn'} for field in ['images', 'configIds']):
        raise ValueError('Artifact must contain all three image identities.')
    for image in [*manifest['images'].values(), *manifest['configIds'].values()]:
        if not re.fullmatch(r'sha256:[a-f0-9]{64}', image):
            raise ValueError('Invalid image identity in manifest.')
    return manifest


def release_path(base, name):
    match = re.fullmatch(r'agentbot-public-[0-9]+\.[0-9]+\.[0-9]+(?:-[\w.-]+)?-([0-9]{8}T[0-9]{6}Z)-(amd64|arm64)', name)
    if not match:
        raise ValueError('Invalid managed release name.')
    bundle = base / match[1] / name
    if bundle.resolve() != bundle or not bundle.is_dir():
        raise ValueError('Missing release or symlink in release path: ' + name)
    return bundle


def release_files(bundle):
    # Never recursively delete a release tree. Only remove known, regular artifacts.
    stamp = bundle.parent
    archives = {bundle.name + suffix for suffix in ('.tar.gz', '.tar.gz.sha256')}
    paths = []
    for directory in (stamp, stamp / 'upload'):
        if directory.is_symlink():
            raise ValueError('Unexpected symlink in release: ' + str(directory))
        if not directory.exists(): continue
        for path in directory.iterdir():
            if path == bundle or path == stamp / 'upload': continue
            if path.name not in archives | {'check_preservation.py', 'source-summary.json'}:
                raise ValueError('Unexpected release contents: ' + str(path))
            paths.append(path)
    if {path.name for path in bundle.iterdir()} != BUNDLE_FILES | {'SHA256SUMS'}:
        raise ValueError('Unexpected bundle contents: ' + str(bundle))
    paths.extend(bundle.iterdir())
    for path in paths:
        if path.is_symlink() or not path.is_file():
            raise ValueError('Not a regular release artifact: ' + str(path))
    return paths


def retired_images(retired, kept):
    protected = {value for item in kept for key in ('images', 'configIds') for value in item[key].values()}
    candidates = {item[key]['app'] for item in retired for key in ('images', 'configIds')} - protected
    if not candidates: return []
    dangling = set(run(['docker', 'image', 'ls', '--filter', 'dangling=true', '--quiet', '--no-trunc'], True).splitlines())
    candidates &= dangling
    if not candidates: return []
    containers = run(['docker', 'ps', '--all', '--quiet', '--no-trunc'], True).splitlines()
    if containers:
        used = run(['docker', 'container', 'inspect', '--format', '{{.Image}}', *containers], True)
        candidates.difference_update(used.splitlines())
    return sorted(candidates)


def retain_releases(root, bundle, manifest, project, enable=False):
    ledger = root / 'release-retention.json'
    if not enable and not ledger.exists(): return
    base = bundle.parent.parent
    previous = []
    if ledger.exists():
        state = json.loads(ledger.read_text())
        if state['project'] != project or state['base'] != str(base):
            raise ValueError('Retention belongs to another project or release root.')
        previous = state['releases']
    if previous and previous[0] == manifest['release']:
        print('Retention: same release; skipped cleanup.')
        return
    if (root.is_relative_to(base) or base.is_relative_to(root) or base == Path('/') or
            release_path(base, manifest['release']) != bundle):
        raise ValueError('Use a separate release root with <UTC timestamp>/<bundle> directories.')
    # Only successful deployments enter this ledger. Never infer rollback order from mtimes or release.json.
    names = list(dict.fromkeys([manifest['release'], *previous]))
    bundles = [release_path(base, name) for name in names]
    if len({path.parent for path in bundles}) != len(bundles):
        raise ValueError('Expected one release per timestamp.')
    state = {'project': project, 'base': str(base), 'releases': names}
    # Record the successful up even if inspection or garbage collection later fails.
    write_json(ledger, state)
    expired = bundles[RETAINED_RELEASES:]
    if not expired:
        print('Retention: recorded', len(names), 'releases; none expired.')
        return
    manifests = [manifest]
    for path in bundles[1:]:
        item = verify_bundle(path)
        if item['release'] != path.name:
            raise ValueError('Recorded release does not match its manifest.')
        manifests.append(item)
    files = [file for path in expired for file in release_files(path)]
    entry = Path('/usr/local/bin/agentbot-public')
    if entry.exists():
        target = str(entry.resolve()) if entry.is_symlink() else entry.read_text()
        if any(str(path.parent) in target for path in expired):
            raise ValueError('The management command still references an expired release.')
    images = retired_images(manifests[RETAINED_RELEASES:], manifests[:RETAINED_RELEASES])
    print('Retention: keep', ', '.join(names[:RETAINED_RELEASES]), '| retire', len(expired), 'releases,',
          len(images), 'unused app images and', len(files), 'files.')
    for image in images:
        run(['docker', 'image', 'rm', '--no-prune', image])
    write_json(ledger, {**state, 'releases': names[:RETAINED_RELEASES]})
    for file in files: file.unlink()
    for path in expired:
        path.rmdir()
        upload = path.parent / 'upload'
        if upload.exists(): upload.rmdir()
        path.parent.rmdir()


class Deployment:
    def __init__(self, bundle, root, manifest):
        self.bundle, self.root, self.manifest = bundle, root, manifest
        self.images = {}

    def load_images(self):
        version = run(['docker', 'version', '--format', '{{.Server.Version}}'], True)
        if int(version.split('.')[0]) < 26:
            raise ValueError('Docker Engine 26+ is required.')
        available = set(run(['docker', 'image', 'ls', '--no-trunc', '--quiet'], True).splitlines())
        if any(not ({self.manifest['images'][key], self.manifest['configIds'][key]} & available) for key in self.manifest['images']):
            run(['docker', 'load', '-i', str(self.bundle / 'images.tar')])
            available = set(run(['docker', 'image', 'ls', '--no-trunc', '--quiet'], True).splitlines())
        for key in self.manifest['images']:
            identities = [self.manifest['images'][key], self.manifest['configIds'][key]]
            identity = next((item for item in identities if item in available), None)
            if identity is None: raise ValueError('Archive image not available: ' + key)
            details = json.loads(run(['docker', 'image', 'inspect', identity], True))[0]
            if details['Id'] != identity or details['Os'] + '/' + details['Architecture'] != self.manifest['platform']:
                raise ValueError('Loaded image failed identity/platform verification.')
            self.images[key] = identity

    def configure(self, operation, network=None, capture=False):
        args = ['docker', 'run', '--rm', '--user', '0:0', '--network', network or 'none', '--read-only',
                '--cap-drop', 'ALL', '--cap-add', 'CHOWN', '--cap-add', 'FOWNER', '--cap-add', 'DAC_OVERRIDE',
                '--security-opt', 'no-new-privileges:true', '--pids-limit', '64', '--memory', '192m',
                '--tmpfs', '/tmp:rw,noexec,nosuid,size=32m',
                '--mount', 'type=bind,src=' + str(self.bundle) + ',dst=/app/deployment,readonly',
                '--mount', 'type=bind,src=' + str(self.root) + ',dst=/deployment',
                '--entrypoint', 'node', self.images['app'], '/app/deployment/configure.mjs', operation, str(self.root), json.dumps(self.images)]
        return run(args, capture)

    def compose(self, *args, capture=False):
        return run(['docker', 'compose', '--project-directory', str(self.root), '-f', str(self.root / 'generated/compose.json'), *args], capture)

    def fingerprint_services(self):
        filename = self.root / 'generated/compose.json'
        configuration = json.loads(filename.read_text())
        fingerprints = service_fingerprints(self.root, configuration)
        for name, value in fingerprints.items():
            configuration['services'][name].setdefault('labels', {})[CONFIG_LABEL] = value
        write_json(filename, configuration)
        return fingerprints

    def repair_shared_networks(self):
        # Restarting a namespace owner can strand otherwise healthy dependents in its old namespace.
        ids = self.compose('ps', '-a', '-q', capture=True).splitlines()
        containers = json.loads(run(['docker', 'inspect', *ids], True)) if ids else []
        services = {item['Config']['Labels']['com.docker.compose.service']: item for item in containers}
        configuration = json.loads((self.root / 'generated/compose.json').read_text())
        def namespace(name):
            state = services[name]['State']
            if not state['Running'] or state['Pid'] <= 0: raise ValueError('Network dependency is not running: ' + name)
            return os.stat('/proc/' + str(state['Pid']) + '/ns/net').st_ino
        affected = []
        for name, service in configuration['services'].items():
            network = service.get('network_mode', '')
            if network.startswith('service:') and namespace(name) != namespace(network.split(':', 1)[1]):
                affected.append(name)
        if affected:
            print('Restoring shared network attachment: ' + ', '.join(affected))
            self.compose('up', '-d', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '120', *affected)
        return affected

    def validate_gateway(self, settings):
        common = ['docker', 'run', '--rm', '--network', 'none', '--read-only', '--cap-drop', 'ALL',
             '--tmpfs', '/data:rw,noexec,nosuid,size=16m', '--tmpfs', '/config:rw,noexec,nosuid,size=16m',
             '--mount', 'type=bind,src=' + str(self.root / 'generated') + ',dst=/etc/caddy,readonly',
             '--mount', 'type=bind,src=' + str(self.root / 'tls') + ',dst=/run/tls,readonly', self.images['gateway'], 'caddy']
        configuration = json.loads(run([*common, 'adapt', '--config', '/etc/caddy/Caddyfile'], capture=True))
        write_json(self.root / 'generated/caddy.json', configure_gateway_tls(configuration, settings))
        run([*common, 'validate', '--config', '/etc/caddy/caddy.json'], capture=True)

    def export_ca(self):
        source = self.root / 'data/gateway/caddy/pki/authorities/local/root.crt'
        if not source.is_file():
            raise ValueError('Administrator CA is not ready.')
        shutil.copyfile(source, self.root / 'exports/admin-root.crt')
        os.chmod(self.root / 'exports/admin-root.crt', 0o644)

    def check(self, settings):
        self.export_ca()
        admin_context = ssl.create_default_context(cafile=str(self.root / 'exports/admin-root.crt'))
        public_context = admin_context if settings['tls']['mode'] == 'internal' else ssl.create_default_context()
        class NoRedirect(urllib.request.HTTPRedirectHandler):
            def redirect_request(self, *args):
                return None
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPSHandler(context=public_context), NoRedirect())
        for origin in [settings['origin'], *settings.get('additionalOrigins', [])]:
            url = origin + '/healthz'
            with opener.open(url, timeout=10) as response:
                if response.status != 200 or json.loads(response.read(8192)).get('status') != 'ready':
                    raise ValueError('Health check failed: ' + url)
            print('Verified HTTPS: ' + url)
        directory = verify_access(self.root, settings, require_socket=True)
        connection = UnixHTTPSConnection(directory / 'admin.sock', settings['admin']['port'], admin_context,
                                         hostname=urllib.parse.urlsplit(administrator_origin(settings)).hostname)
        try:
            connection.request('GET', '/healthz')
            response = connection.getresponse()
            if response.status != 200 or json.loads(response.read(8192)) != {'status': 'ready', 'service': 'admin'}:
                raise ValueError('Administrator HTTPS health check failed.')
        finally: connection.close()
        fd, temporary = tempfile.mkstemp(dir=directory, prefix='.admin-ca-')
        try:
            with os.fdopen(fd, 'wb') as stream:
                stream.write((self.root / 'exports/admin-root.crt').read_bytes())
                os.fchown(stream.fileno(), 0, directory.stat().st_gid)
                os.fchmod(stream.fileno(), 0o440)
                stream.flush()
                os.fsync(stream.fileno())
            os.replace(temporary, directory / 'admin-root.crt')
        finally:
            if os.path.exists(temporary): os.unlink(temporary)
        print('Verified administrator HTTPS over Unix socket: ' + str(directory / 'admin.sock'))

    def backup(self):
        self.configure('backup')
        stamp = datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%S%fZ')
        archive = self.root / 'backups' / ('agentbot-' + stamp + '.tar.gz')
        with tarfile.open(archive, 'x:gz') as tar:
            for relative in ['settings.json', 'release.json', 'generated', 'secrets', 'tls', 'exports', 'data/gateway', 'data/gateway-config', 'backups/cloud.sqlite', 'backups/cloud.sqlite.invitations.key', 'backups/admin.sqlite']:
                source = self.root / relative
                if source.exists():
                    tar.add(source, arcname=relative, recursive=True)
        os.chmod(archive, 0o600)
        print('Protected backup: ' + str(archive))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('command', choices=['init', 'validate', 'render', 'up', 'check', 'status', 'logs', 'down', 'backup', 'apply-policy', 'tunnel'])
    parser.add_argument('--directory', default='/opt/agentbot')
    parser.add_argument('--config', help='Initial settings JSON (init only)')
    parser.add_argument('--origin')
    parser.add_argument('--additional-origin', action='append', help='Additional public HTTPS origin (repeatable, init only)')
    parser.add_argument('--admin-email')
    parser.add_argument('--admin-port', type=int, default=9444)
    parser.add_argument('--admin-origin', help='HTTPS origin used by the browser to reach the SSH tunnel')
    parser.add_argument('--admin-bind-address', help='Client SSH tunnel bind address; default 127.0.0.1')
    parser.add_argument('--admin-ssh-user', action='append', help='Existing SSH user allowed to access the admin socket; repeat for multiple users (init only)')
    parser.add_argument('--project', default='agentbot-public')
    parser.add_argument('--tls', choices=['acme', 'provided', 'internal'], default='acme')
    parser.add_argument('--acme-email')
    parser.add_argument('--turn-public-address')
    parser.add_argument('--turn-relay-address')
    parser.add_argument('--ssh-target', help='SSH user@host for the printed tunnel command')
    parser.add_argument('--ssh-port', type=int, default=22)
    parser.add_argument('--service', choices=['gateway', 'cloud', 'admin', 'turn'])
    parser.add_argument('--tail', type=int, default=100)
    parser.add_argument('--allow-origin-change', action='store_true', help='Allow retiring public addresses after planning device connectivity')
    parser.add_argument('--retain-releases', action='store_true', help='Keep two rollback releases and defer cleanup for one more successful deployment')
    args = parser.parse_args()
    if args.retain_releases and args.command != 'up':
        parser.error('--retain-releases requires up')
    if args.additional_origin and (args.command != 'init' or args.config):
        parser.error('Use --additional-origin with init --origin, or edit additionalOrigins in the JSON configuration.')
    if sys.platform != 'linux' or os.geteuid() != 0:
        parser.error('Run on the Linux Docker host with sudo/root.')
    os.umask(0o077)
    bundle = Path(__file__).resolve().parent
    original_root = Path(args.directory).absolute()
    root = original_root.resolve()
    if original_root != root or str(root) in ['/', '/etc', '/usr', '/var', '/home', '/root', '/opt'] or any(c in str(root) + str(bundle) for c in '\n\r,$'):
        parser.error('Use a dedicated absolute deployment directory without symlinks, newlines, commas or $.')
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    os.chmod(root, 0o700)
    with (root / '.deploy.lock').open('a') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        manifest = verify_bundle(bundle)
        deployment = Deployment(bundle, root, manifest)
        filename = root / 'settings.json'
        if args.command == 'init':
            if filename.exists():
                raise ValueError('Deployment already initialized. Edit settings.json and use validate/up.')
            if args.config:
                settings = json.loads(Path(args.config).read_text())
            else:
                if not args.origin or not args.admin_email:
                    parser.error('init requires --origin and --admin-email, or --config.')
                settings = {'origin': args.origin, 'project': args.project, 'tls': {'mode': args.tls}, 'admin': {'email': args.admin_email, 'port': args.admin_port}}
                if args.additional_origin: settings['additionalOrigins'] = args.additional_origin
                if args.admin_origin: settings['admin']['origin'] = args.admin_origin
                if args.admin_bind_address: settings['admin']['tunnelBindAddress'] = args.admin_bind_address
                if args.acme_email:
                    settings['tls']['email'] = args.acme_email
                if args.turn_public_address or args.turn_relay_address:
                    settings['webrtc'] = {'turn': {'mode': 'embedded', 'publicAddress': args.turn_public_address, 'relayAddress': args.turn_relay_address}}
            if args.admin_ssh_user:
                settings.setdefault('admin', {})['sshUsers'] = args.admin_ssh_user
            elif not args.config and os.environ.get('SUDO_USER') not in [None, '', 'root']:
                settings['admin']['sshUsers'] = [os.environ['SUDO_USER']]
            write_json(filename, settings)
        if not filename.is_file() or filename.is_symlink():
            raise ValueError('Run init before using this deployment directory.')
        settings = json.loads(filename.read_text())
        if args.command == 'tunnel':
            directory = verify_access(root, settings)
            print(' '.join(map(shlex.quote, tunnel_arguments(settings, args.ssh_target, args.ssh_port))))
            print('Open ' + administrator_origin(settings) + ' after securely trusting ' + str(directory / 'admin-root.crt') + ' on the client.')
            return
        if args.command in ['status', 'logs', 'down']:
            if args.command == 'status': deployment.compose('ps')
            elif args.command == 'down': deployment.compose('down', '--timeout', '30')
            else:
                if not 1 <= args.tail <= 10000: parser.error('--tail must be 1..10000')
                deployment.compose('logs', '--tail', str(args.tail), *([args.service] if args.service else []))
            return
        try:
            deployment.load_images()
            validated = json.loads(deployment.configure('validate', capture=True))
            settings = validated['settings']
            ssh_users(settings)
        except Exception:
            if args.command == 'init': filename.unlink()
            raise
        if args.command == 'validate':
            print('Configuration valid: ' + settings['project'] + ' (' + ', '.join(validated['services']) + ')')
            return
        previous = json.loads((root / 'release.json').read_text()) if (root / 'release.json').exists() else None
        if previous and previous['project'] != settings['project']:
            raise ValueError('Project identity cannot change within a deployment directory.')
        if previous and not args.allow_origin_change and args.command in ('up', 'render'):
            removed = {previous['origin'], *previous.get('additionalOrigins', [])} - {settings['origin'], *settings['additionalOrigins']}
            if removed:
                raise ValueError('Origin changed. Retain a known address for devices or plan device set-server and use --allow-origin-change.')
        if args.command == 'backup': deployment.backup(); return
        if args.command == 'check': deployment.check(settings); return
        if args.command == 'apply-policy':
            gateway = deployment.compose('ps', '-q', 'gateway', capture=True)
            if not gateway: raise ValueError('Start the deployment before applying policy.')
            deployment.configure('policy', network='container:' + gateway)
            return
        if args.command == 'up' and (previous or (root / 'data/cloud/cloud.sqlite').exists() or (root / 'data/admin/admin.sqlite').exists()):
            deployment.backup()
        deployment.configure('render')
        settings = json.loads(filename.read_text())
        deployment.validate_gateway(settings)
        prepare_access(root, settings)
        deployment.fingerprint_services()
        deployment.compose('config', '--quiet')
        if args.command in ['init', 'render']:
            print('Ready. Review settings.json, then run up. Administrator uses a private Unix socket; no TCP port is published.')
            return
        deployment.configure('bootstrap')
        # Compose compares image/config identities. Fingerprints include mounted settings and the shared network owner.
        deployment.compose('up', '-d', '--remove-orphans', '--wait', '--wait-timeout', '120')
        deployment.repair_shared_networks()
        write_json(root / 'release.json', {**manifest, 'project': settings['project'], 'origin': settings['origin'],
                                           'additionalOrigins': settings.get('additionalOrigins', [])})
        deadline = time.monotonic() + 90
        while True:
            try:
                deployment.check(settings)
                break
            except (OSError, ValueError) as error:
                if time.monotonic() >= deadline:
                    raise RuntimeError('Containers started, but HTTPS verification failed. Inspect gateway logs; check ACME validation, certificate trust and inbound 443. ' + str(error)) from error
                time.sleep(3)
        print('Deployment healthy. Bootstrap credentials remain in exports/admin-bootstrap.json; never publish this file.')
        try:
            retain_releases(root, bundle, manifest, settings['project'], args.retain_releases)
        except (OSError, ValueError, KeyError, TypeError, subprocess.CalledProcessError) as error:
            print('Deployment healthy; retention incomplete: ' + str(error), file=sys.stderr)
        print('Use tunnel --ssh-target user@host for the private administrator URL.')


if __name__ == '__main__':
    try:
        main()
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError) as error:
        print('Deployment failed: ' + str(error), file=sys.stderr)
        sys.exit(1)
