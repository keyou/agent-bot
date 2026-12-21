#!/usr/bin/env python3
"""Opt-in Linux Docker acceptance: python3 tests/scripts/public-deployment-smoke.py BUNDLE_DIRECTORY.
Requires a disposable host with sshd, groupadd/gpasswd and an operator SSH user
(see docker26.Dockerfile). Uses its own data, project and ports.
"""
import base64
import hashlib
import hmac
import http.client
import importlib.util
import json
import os
from pathlib import Path
import secrets
import socket
import ssl
import struct
import subprocess
import sys
import tarfile
import tempfile
import time
import urllib.parse

spec = importlib.util.spec_from_file_location('ssh_fixture', Path(__file__).with_name('ssh-socket-fixture.py'))
ssh_fixture = importlib.util.module_from_spec(spec)
spec.loader.exec_module(ssh_fixture)


def main():
    bundle = Path(sys.argv[1]).resolve()
    root = Path(tempfile.mkdtemp(prefix='agentbot-public-smoke-'))
    project = 'agentbot-smoke-' + secrets.token_hex(4)
    public_port, admin_port, turn_port = 18443, 18444, 13479
    for port in [public_port, admin_port, turn_port]:
        with socket.socket() as probe: probe.bind(('0.0.0.0', port))
    admin_host = os.environ.get('AGENTBOT_SMOKE_ADMIN_HOST', 'localhost')
    origin, admin = 'https://127.0.0.1:' + str(public_port), 'https://' + admin_host + ':' + str(admin_port)
    command = ['sh', str(bundle / 'deploy.sh')]
    def deploy(operation, *args, expect=0):
        result = subprocess.run([*command, operation, '--directory', str(root), *args], text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
        if result.returncode != expect:
            print(result.stdout)
            raise AssertionError('Deployment command failed: ' + operation)
        return result.stdout
    settings = { 'project': project, 'origin': origin, 'tls': { 'mode': 'internal' }, 'admin': { 'email': 'test-admin@example.com', 'port': admin_port, 'origin': admin, 'tunnelBindAddress': '0.0.0.0' if admin_host != 'localhost' else '127.0.0.1', 'sshUsers': ['operator'] },
                 'webrtc': { 'turn': { 'mode': 'embedded', 'port': turn_port, 'publicAddress': '127.0.0.1', 'relayAddress': '127.0.0.1', 'minPort': 19460, 'maxPort': 19469 } } }
    initial = root / 'initial.json'
    initial.write_text(json.dumps(settings))
    print('Isolated acceptance directory: ' + str(root), flush=True)
    started, tunnel = False, None
    try:
        assert 'Ready.' in deploy('init', '--config', str(initial))
        assert 'Configuration valid' in deploy('validate')
        print('PASS init + validation + Caddy config', flush=True)
        started = True
        assert 'Deployment healthy' in deploy('up')
        def identities():
            containers = json.loads(subprocess.check_output(['docker', 'inspect', *[project + '-' + key + '-1' for key in ['gateway', 'cloud', 'admin', 'turn']]], text=True))
            return {item['Config']['Labels']['com.docker.compose.service']: (item['Id'], item['State']['StartedAt']) for item in containers}
        original = identities()
        assert 'Deployment healthy' in deploy('up')
        assert identities() == original, 'No-op deployment must retain every container and start time'
        settings_file = root / 'settings.json'
        current = json.loads(settings_file.read_text()); current['recovery']['handshakesPerSecond'] += 1
        settings_file.write_text(json.dumps(current))
        assert 'Deployment healthy' in deploy('up')
        configured = identities()
        assert {key for key in original if original[key] != configured[key]} == {'cloud'}, 'Cloud-only settings must only restart Cloud'
        # An immutable application image change exercises Compose reconciliation with the same controller fingerprints.
        sys.path.insert(0, str(bundle))
        spec = importlib.util.spec_from_file_location('smoke_deployment', bundle / 'deploy.py')
        controller = importlib.util.module_from_spec(spec); spec.loader.exec_module(controller)
        app = json.loads(subprocess.check_output(['docker', 'inspect', project + '-cloud-1'], text=True))[0]['Image']
        build = root / 'test-image'; build.mkdir()
        tag = project + '-app:changed'
        base_tag = project + '-app:base'
        subprocess.run(['docker', 'tag', app, base_tag], check=True)
        (build / 'Dockerfile').write_text('FROM ' + base_tag + '\nLABEL io.agentbot.smoke=changed\n')
        subprocess.run(['docker', 'build', '--network=none', '-t', tag, str(build)], check=True, stdout=subprocess.DEVNULL)
        changed_image = json.loads(subprocess.check_output(['docker', 'image', 'inspect', tag], text=True))[0]['Id']
        compose_file = root / 'generated/compose.json'; composition = json.loads(compose_file.read_text())
        for key in ['cloud', 'admin']: composition['services'][key]['image'] = changed_image
        compose_file.write_text(json.dumps(composition))
        instance = controller.Deployment(bundle, root, json.loads((bundle / 'manifest.json').read_text()))
        instance.fingerprint_services(); instance.compose('up', '-d', '--wait', '--wait-timeout', '120')
        updated = identities()
        assert {key for key in configured if configured[key] != updated[key]} == {'cloud', 'admin'}, 'Application image must preserve gateway and TURN'
        assert 'Deployment healthy' in deploy('up')
        restored = identities()
        assert all(restored[key] == original[key] for key in ['gateway', 'turn'])
        subprocess.run(['docker', 'image', 'rm', tag], check=True, stdout=subprocess.DEVNULL)
        print('PASS no-op preserves all containers; cloud-only config and app-only image update exact services', flush=True)
        socket_path = Path('/var/lib/agentbot-access') / project / 'admin.sock'
        with socket.socket() as probe: assert probe.connect_ex(('127.0.0.1', admin_port)) != 0
        denied = 'import socket\ns = socket.socket(socket.AF_UNIX)\ntry:\n s.connect(' + repr(str(socket_path)) + ')\nexcept PermissionError:\n raise SystemExit(0)\nraise SystemExit(1)'
        assert subprocess.run([sys.executable, '-c', denied], preexec_fn=ssh_fixture.as_user('nobody')).returncode == 0
        private_files = 'import os; assert not os.access(' + repr(str(root / 'secrets/admin-private.pem')) + ', os.R_OK); assert not os.access(' + repr(str(root / 'exports/admin-bootstrap.json')) + ', os.R_OK)'
        assert subprocess.run([sys.executable, '-c', private_files], preexec_fn=ssh_fixture.as_user('operator')).returncode == 0
        public_access = 'import os; assert os.access(' + repr(str(socket_path.parent / 'admin-root.crt')) + ', os.R_OK); assert not os.access(' + repr(str(socket_path.parent)) + ', os.W_OK)'
        assert subprocess.run([sys.executable, '-c', public_access], preexec_fn=ssh_fixture.as_user('operator')).returncode == 0
        instructions = deploy('tunnel', '--ssh-target', 'operator@127.0.0.1', '--ssh-port', '14422')
        tunnel = ssh_fixture.SshTunnel(instructions.splitlines()[0])
        print('PASS real SSH tunnel + no administrator TCP listener + unauthorized socket access denied', flush=True)
        context = ssl.create_default_context(cafile=str(root / 'exports/admin-root.crt'))
        def request(base, path, body=None, headers=None):
            url = urllib.parse.urlsplit(base)
            connection = http.client.HTTPSConnection(url.hostname, url.port, context=context, timeout=10)
            data = None if body is None else json.dumps(body).encode()
            request_headers = ({'Origin': base, 'Content-Type': 'application/json'} if body is not None else {}) | (headers or {})
            try:
                connection.request('GET' if body is None else 'POST', path, body=data, headers=request_headers)
                response = connection.getresponse()
                raw = response.read()
                headers = dict(response.getheaders())
                if response.headers.get_all('Set-Cookie'): headers['Set-Cookie'] = response.headers.get_all('Set-Cookie')[0]
                return response.status, headers, json.loads(raw) if raw and 'application/json' in response.getheader('Content-Type', '') else raw
            finally: connection.close()
        assert request(origin, '/healthz')[0] == 200
        assert request(admin, '/healthz')[0] == 200
        assert request(origin, '/api/manage/users')[0] == 401
        assert request(admin, '/api/manage/users')[0] == 401
        assert request(origin, '/healthz', headers={'Host': 'localhost:' + str(admin_port)})[0] == 421
        bootstrap = json.loads((root / 'exports/admin-bootstrap.json').read_text())
        uri = urllib.parse.parse_qs(urllib.parse.urlsplit(bootstrap['totpUri']).query)
        counter = int(time.time()) // int(uri.get('period', ['30'])[0])
        raw = hmac.new(base64.b32decode(uri['secret'][0] + '=' * (-len(uri['secret'][0]) % 8)), struct.pack('>Q', counter), hashlib.sha1).digest()
        offset = raw[-1] & 15
        code = str((struct.unpack('>I', raw[offset:offset + 4])[0] & 0x7fffffff) % 1000000).zfill(6)
        credentials = { 'email': bootstrap['email'], 'password': bootstrap['password'], 'code': code }
        assert request(admin, '/api/login', credentials, {'Origin': origin})[0] == 403
        status, headers, _ = request(admin, '/api/login', credentials)
        assert status == 200
        cookie = headers['Set-Cookie'].split(';')[0]
        assert all(flag in headers['Set-Cookie'] for flag in ['Secure', 'HttpOnly', 'SameSite=Strict'])
        session = request(admin, '/api/session', headers={'Cookie': cookie})[2]
        auth = {'Cookie': cookie, 'X-AgentBot-CSRF': session['csrf']}
        assert request(admin, '/api/manage/policy', {}, {'Cookie': cookie})[0] == 403
        account = { 'email': 'smoke-' + secrets.token_hex(4) + '@qq.com', 'password': secrets.token_urlsafe(32) }
        assert request(origin, '/auth/accounts/register', account)[0] == 400
        status, _, invite = request(admin, '/api/manage/invitations', {'days': 1}, auth)
        assert status == 200
        status, user_headers, _ = request(origin, '/auth/accounts/register', {**account, 'invitation': invite['code']})
        assert status == 200
        assert request(origin, '/api/manage/users', headers={'Cookie': user_headers['Set-Cookie'].split(';')[0]})[0] == 404
        assert request(origin, '/auth/accounts/login', account)[0] == 200
        assert request(origin, '/auth/accounts/register', {**account, 'email': 'other@qq.com', 'invitation': invite['code']})[0] == 400
        print('PASS trusted HTTPS + MFA + CSRF + signed management + invitation + email login', flush=True)
        assert request(admin, '/api/manage/policy', {'registration': 'closed', 'invitations': False, 'maintenance': True}, auth)[0] == 200
        deploy('apply-policy')
        assert request(admin, '/api/manage/status', headers=auth)[2]['policy'] == {'registration': 'open', 'invitations': True, 'maintenance': True}
        assert request(admin, '/api/manage/policy', {'registration': 'open', 'invitations': True, 'maintenance': False}, auth)[0] == 200
        preserved = {name: hashlib.sha256((root / name).read_bytes()).hexdigest() for name in ['secrets/admin-private.pem', 'secrets/admin-encryption-key', 'exports/admin-bootstrap.json', 'exports/admin-root.crt']}
        subprocess.run(['docker', 'update', '--restart=no', project + '-gateway-1'], check=True, stdout=subprocess.DEVNULL)
        subprocess.run(['docker', 'kill', project + '-gateway-1'], check=True, stdout=subprocess.DEVNULL)
        assert socket_path.exists(), 'SIGKILL should leave a stale Unix socket to exercise recovery'
        assert 'Deployment healthy' in deploy('up')
        assert all(hashlib.sha256((root / name).read_bytes()).hexdigest() == digest for name, digest in preserved.items())
        assert request(origin, '/auth/accounts/login', account)[0] == 200
        assert request(admin, '/api/manage/status', headers=auth)[0] == 200
        deploy('backup')
        archives = sorted((root / 'backups').glob('*.tar.gz'))
        assert len(archives) >= 2
        with tarfile.open(archives[-1]) as archive:
            assert {'backups/cloud.sqlite', 'backups/admin.sqlite', 'secrets/admin-private.pem', 'settings.json'}.issubset(archive.getnames())
        for name in ['exports/admin-bootstrap.json', 'secrets/admin-private.pem', 'data/cloud/cloud.sqlite']:
            assert (root / name).stat().st_mode & 0o777 == 0o600
        assert settings['admin']['tunnelBindAddress'] + ':18444:' + str(socket_path) in deploy('tunnel', '--ssh-target', 'operator@203.0.113.10')
        manifest = json.loads((bundle / 'manifest.json').read_text())
        containers = json.loads(subprocess.check_output(['docker', 'inspect', project + '-gateway-1', project + '-cloud-1', project + '-admin-1', project + '-turn-1'], text=True))
        assert set(containers[0]['HostConfig']['PortBindings']) == {'18443/tcp'}
        for container in containers:
            assert container['State']['Health']['Status'] == 'healthy'
            assert not container['State']['OOMKilled']
        assert containers[1]['Image'] in [manifest['images']['app'], manifest['configIds']['app']]
        ip = next(iter(containers[0]['NetworkSettings']['Networks'].values()))['IPAddress']
        for port in [admin_port, 8791, 8790]:
            with socket.socket() as probe:
                probe.settimeout(1)
                assert probe.connect_ex((ip, port)) != 0, 'Administrator must not listen on the container network'
        assert request(origin, '/healthz', headers={'Host': 'localhost:' + str(admin_port)})[0] == 421
        settings = json.loads((root / 'settings.json').read_text())
        settings['project'] = 'another-project'
        (root / 'settings.json').write_text(json.dumps(settings))
        assert 'Project identity cannot change' in deploy('render', expect=1)
        settings['project'] = project
        settings['origin'] = 'https://' + ('127.0.0.3' if admin_host != '127.0.0.3' else '127.0.0.4') + ':' + str(public_port)
        (root / 'settings.json').write_text(json.dumps(settings))
        assert 'Origin changed' in deploy('render', expect=1)
        settings['origin'] = origin
        (root / 'settings.json').write_text(json.dumps(settings))
        print('PASS repeated deployment + retained accounts/keys/sessions + policy + backup + tunnel + health + change guards', flush=True)
    finally:
        if tunnel: tunnel.close()
        if started:
            result = subprocess.run([*command, 'down', '--directory', str(root)], stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
            if result.returncode: print(result.stdout)
        print('Stopped isolated stack; private test artifacts retained at ' + str(root), flush=True)


if __name__ == '__main__': main()
