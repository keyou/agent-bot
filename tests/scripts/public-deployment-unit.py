"""Linux-only deployment security tests; no Docker access or running service required."""
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import platform
import tempfile
import tarfile
import sys
import socket
from types import SimpleNamespace
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'deploy/public'))
import admin_access
spec = importlib.util.spec_from_file_location('deployment', Path(__file__).resolve().parents[2] / 'deploy/public/deploy.py')
deployment = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deployment)


class DeploymentTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='agentbot-bundle-test-')
        self.root = Path(self.temporary.name)
        self.manifest = {'version': 1, 'platform': 'linux/' + {'x86_64': 'amd64', 'aarch64': 'arm64'}[platform.machine()],
                         'images': {key: 'sha256:' + str(n).zfill(64) for n, key in enumerate(['app', 'gateway', 'turn'], 1)},
                         'configIds': {key: 'sha256:' + str(n).zfill(64) for n, key in enumerate(['app', 'gateway', 'turn'], 4)}}
        for name in ['images.tar', 'configuration.mjs', 'compose.mjs', 'configure.mjs', 'admin_access.py', 'deploy.py', 'deploy.sh', 'settings.example.json', 'README.md']:
            (self.root / name).write_text('test fixture')
        self.checksums()

    def tearDown(self): self.temporary.cleanup()

    def checksums(self):
        (self.root / 'manifest.json').write_text(json.dumps(self.manifest))
        (self.root / 'SHA256SUMS').write_text(''.join(hashlib.sha256(p.read_bytes()).hexdigest() + '  ' + p.name + '\n' for p in sorted(self.root.iterdir()) if p.name != 'SHA256SUMS'))

    def test_complete_bundle(self): self.assertEqual(deployment.verify_bundle(self.root), self.manifest)

    def make_releases(self):
        root = self.root / 'service'
        root.mkdir()
        bundles = []
        for i in range(6):
            stamp = f'2026122{i}T120000Z'
            name = f'agentbot-public-0.1.29-alpha.{i}-{stamp}-amd64'
            bundle = self.root / 'releases' / stamp / name
            bundle.mkdir(parents=True)
            self.manifest['release'] = name
            self.manifest['configIds']['app'] = 'sha256:' + str(i + 10).zfill(64)
            for filename in deployment.BUNDLE_FILES - {'manifest.json'}:
                (bundle / filename).write_text('fixture')
            (bundle / 'manifest.json').write_text(json.dumps(self.manifest))
            (bundle / 'SHA256SUMS').write_text(''.join(
                hashlib.sha256(p.read_bytes()).hexdigest() + '  ' + p.name + '\n' for p in bundle.iterdir()))
            bundles.append(bundle)
        return root, bundles

    def test_retention_is_opt_in_and_tracks_success_order_including_rollback(self):
        root, (a, b, c, d, e, untracked) = self.make_releases()
        upload = b.parent / 'upload'
        upload.mkdir()
        archive = upload / (b.name + '.tar.gz')
        archive.touch()
        def accept(path, enable=False):
            deployment.retain_releases(root, path, deployment.verify_bundle(path), 'test', enable)
        accept(a)
        self.assertFalse((root / 'release-retention.json').exists())
        accept(a, True)
        accept(b)
        accept(b)
        accept(a)
        accept(c)
        accept(d)
        accept(d)
        self.assertTrue(archive.exists())
        self.assertTrue(b.exists())
        old_id = deployment.verify_bundle(b)['configIds']['app']
        shared = deployment.verify_bundle(c)['images']['app']
        with patch.object(deployment, 'run', side_effect=[old_id + '\n' + shared, '', None]) as run:
            accept(e)
            run.assert_called_with(['docker', 'image', 'rm', '--no-prune', old_id])
        self.assertFalse(b.parent.exists())
        for path in [e, d, c, a, untracked]: self.assertTrue(path.exists())
        self.assertEqual(json.loads((root / 'release-retention.json').read_text())['releases'], [e.name, d.name, c.name, a.name])

    def test_retention_blocks_unexpected_files_symlinks_and_invalid_rollback(self):
        root, (a, b, c, d, e, _) = self.make_releases()
        def rotate():
            deployment.write_json(root / 'release-retention.json', {
                'project': 'test', 'base': str(a.parent.parent), 'releases': [d.name, c.name, b.name, a.name]})
            deployment.retain_releases(root, e, deployment.verify_bundle(e), 'test')
        extra = a / 'unknown.sqlite'
        extra.touch()
        with self.assertRaisesRegex(ValueError, 'Unexpected bundle'): rotate()
        extra.unlink()
        (a.parent / 'upload').symlink_to(root)
        with self.assertRaisesRegex(ValueError, 'symlink'): rotate()
        (a.parent / 'upload').unlink()
        (c / 'images.tar').write_text('damaged')
        with self.assertRaisesRegex(ValueError, 'checksum mismatch'): rotate()
        self.assertTrue(a.exists())
        self.assertEqual(len(json.loads((root / 'release-retention.json').read_text())['releases']), 5)

    def test_retired_images_excludes_tagged_used_and_unrelated_images(self):
        manifest = self.manifest
        used = manifest['configIds']['app']
        with patch.object(deployment, 'run', side_effect=[used + '\nunrelated', 'stopped-container', used]):
            self.assertEqual(deployment.retired_images([manifest], []), [])
        with patch.object(deployment, 'run') as run:
            self.assertEqual(deployment.retired_images([manifest], [manifest]), [])
            run.assert_not_called()

    def test_backup_includes_invitation_key_with_database(self):
        backups = self.root / 'backups'
        backups.mkdir()
        for name in ['cloud.sqlite', 'cloud.sqlite.invitations.key', 'admin.sqlite']:
            (backups / name).write_text('isolated-' + name)
        instance = deployment.Deployment(self.root, self.root, self.manifest)
        with patch.object(instance, 'configure') as configure:
            instance.backup()
        configure.assert_called_once_with('backup')
        archive_path, = backups.glob('agentbot-*.tar.gz')
        with tarfile.open(archive_path) as archive:
            for name in ['cloud.sqlite', 'cloud.sqlite.invitations.key', 'admin.sqlite']:
                self.assertEqual(archive.extractfile('backups/' + name).read(), ('isolated-' + name).encode())
        self.assertEqual(archive_path.stat().st_mode & 0o777, 0o600)

    def test_tampering_and_missing_files(self):
        (self.root / 'configure.mjs').write_text('modified')
        with self.assertRaisesRegex(ValueError, 'checksum mismatch'): deployment.verify_bundle(self.root)
        (self.root / 'configure.mjs').unlink()
        with self.assertRaisesRegex(ValueError, 'regular file'): deployment.verify_bundle(self.root)

    def test_path_traversal_and_duplicates(self):
        checksums = self.root / 'SHA256SUMS'
        original = checksums.read_text()
        checksums.write_text(original + 'a' * 64 + '  ../outside\n')
        with self.assertRaisesRegex(ValueError, 'checksum manifest'): deployment.verify_bundle(self.root)
        checksums.write_text(original + original.splitlines()[0] + '\n')
        with self.assertRaisesRegex(ValueError, 'checksum manifest'): deployment.verify_bundle(self.root)

    def test_symlink(self):
        (self.root / 'configure.mjs').unlink()
        (self.root / 'configure.mjs').symlink_to(self.root / 'compose.mjs')
        with self.assertRaisesRegex(ValueError, 'regular file'): deployment.verify_bundle(self.root)

    def test_platform_and_mutable_identity(self):
        self.manifest['platform'] = 'windows/amd64'
        self.checksums()
        with self.assertRaisesRegex(ValueError, 'platform'): deployment.verify_bundle(self.root)
        self.manifest['platform'] = 'linux/' + {'x86_64': 'amd64', 'aarch64': 'arm64'}[platform.machine()]
        self.manifest['images']['app'] = 'image:latest'
        self.checksums()
        with self.assertRaisesRegex(ValueError, 'identity'): deployment.verify_bundle(self.root)

    def test_private_atomic_json(self):
        target = self.root / 'state.json'
        deployment.write_json(target, {'a': 1})
        deployment.write_json(target, {'a': 2})
        self.assertEqual(json.loads(target.read_text()), {'a': 2})
        self.assertEqual(target.stat().st_mode & 0o777, 0o600)
        self.assertEqual(list(self.root.glob('*.tmp')), [])

    def test_engine_and_image_store_identity(self):
        for store in ['images', 'configIds']:
            ids = self.manifest[store]
            def run(args, capture=False):
                if args[1] == 'version': return '26.1.3'
                if args[1:3] == ['image', 'ls']: return '\n'.join(ids.values())
                if args[1:3] == ['image', 'inspect']:
                    system, architecture = self.manifest['platform'].split('/')
                    return json.dumps([{'Id': args[3], 'Os': system, 'Architecture': architecture}])
                self.fail('Unexpected docker mutation: ' + str(args))
            instance = deployment.Deployment(self.root, self.root, self.manifest)
            with patch.object(deployment, 'run', run): instance.load_images()
            self.assertEqual(instance.images, ids)
        with patch.object(deployment, 'run', return_value='25.0.5'):
            with self.assertRaisesRegex(ValueError, '26'): instance.load_images()


class FingerprintTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='agentbot-update-test-')
        self.root = Path(self.temporary.name)
        self.configuration = {'services': {}}
        for name in ['gateway', 'cloud', 'admin', 'turn']:
            (self.root / (name + '.config')).write_text(name)
            self.configuration['services'][name] = {'image': 'app' if name in ['cloud', 'admin'] else name,
                'volumes': [{'type': 'bind', 'source': str(self.root / (name + '.config')), 'read_only': True}]}
        for name in ['cloud', 'admin']: self.configuration['services'][name]['network_mode'] = 'service:gateway'

    def tearDown(self): self.temporary.cleanup()

    def fingerprints(self): return deployment.service_fingerprints(self.root, self.configuration)

    def test_noop_and_runtime_data_do_not_restart_services(self):
        (self.root / 'database').write_text('before')
        self.configuration['services']['cloud']['volumes'].append({'type': 'bind', 'source': str(self.root / 'database'), 'read_only': False})
        before = self.fingerprints()
        (self.root / 'database').write_text('after')
        for name in before:
            (self.root / (name + '.config')).write_text(name)
            self.configuration['services'][name]['labels'] = {deployment.CONFIG_LABEL: before[name]}
        self.assertEqual(before, self.fingerprints())

    def test_application_image_and_cloud_config_have_precise_scope(self):
        before = self.fingerprints()
        for name in ['cloud', 'admin']: self.configuration['services'][name]['image'] = 'new-app'
        after = self.fingerprints()
        self.assertEqual({key for key in before if before[key] != after[key]}, {'cloud', 'admin'})
        (self.root / 'cloud.config').write_text('new limits')
        configured = self.fingerprints()
        self.assertEqual({key for key in after if after[key] != configured[key]}, {'cloud'})

    def test_gateway_cascades_to_namespace_dependents_but_not_turn(self):
        before = self.fingerprints()
        (self.root / 'gateway.config').write_text('new gateway')
        after = self.fingerprints()
        self.assertEqual({key for key in before if before[key] != after[key]}, {'gateway', 'cloud', 'admin'})

    def test_secret_content_and_empty_directory_symlink(self):
        secrets = self.root / 'secrets'; secrets.mkdir(); (secrets / 'key').write_text('old')
        self.configuration['services']['cloud']['volumes'].append({'type': 'bind', 'source': str(secrets), 'read_only': True})
        before = self.fingerprints(); (secrets / 'key').write_text('rotated')
        self.assertNotEqual(before['cloud'], self.fingerprints()['cloud'])
        empty = self.root / 'empty'; empty.mkdir()
        (secrets / 'link').symlink_to(empty, target_is_directory=True)
        with self.assertRaisesRegex(ValueError, 'symlinks'): self.fingerprints()
        self.configuration['services']['cloud']['volumes'][-1]['source'] = str(secrets / 'link')
        with self.assertRaisesRegex(ValueError, 'symlinks'): self.fingerprints()

    def test_owner_restart_repairs_only_stranded_network_dependents(self):
        (self.root / 'generated').mkdir(); (self.root / 'generated/compose.json').write_text(json.dumps(self.configuration))
        containers = [{'Config': {'Labels': {'com.docker.compose.service': name}}, 'State': {'Running': True, 'Pid': i}}
                      for i, name in enumerate(['gateway', 'cloud', 'admin', 'turn'], 1)]
        instance = deployment.Deployment(self.root, self.root, {})
        namespaces = {'/proc/1/ns/net': 10, '/proc/2/ns/net': 20, '/proc/3/ns/net': 20, '/proc/4/ns/net': 30}
        with patch.object(instance, 'compose', return_value='one\ntwo') as compose, patch.object(deployment, 'run', return_value=json.dumps(containers)), \
             patch.object(deployment.os, 'stat', side_effect=lambda p: SimpleNamespace(st_ino=namespaces[p])):
            self.assertEqual(instance.repair_shared_networks(), ['cloud', 'admin'])
            self.assertEqual(compose.call_args.args, ('up', '-d', '--no-deps', '--force-recreate', '--wait', '--wait-timeout', '120', 'cloud', 'admin'))
            namespaces['/proc/2/ns/net'] = namespaces['/proc/3/ns/net'] = 10
            compose.reset_mock(); self.assertEqual(instance.repair_shared_networks(), [])
            compose.assert_called_once_with('ps', '-a', '-q', capture=True)


class AccessTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix='agentbot-socket-test-')
        self.root = Path(self.temporary.name)
        self.settings = {'project': 'test-project', 'admin': {'port': 9444, 'sshUsers': ['root']}}
        self.directory_patch = patch.object(admin_access, 'ACCESS_DIRECTORY', self.root / 'access')
        self.directory_patch.start()
        self.group = None
        def lookup(name):
            if self.group is None: raise KeyError(name)
            return self.group
        def execute(args, **kwargs):
            if args[0] == 'groupadd': self.group = SimpleNamespace(gr_gid=42420, gr_mem=[])
            elif args[0] == 'gpasswd': self.group.gr_mem = args[2].split(',') if args[2] else []
            else: self.fail('Unexpected command: ' + str(args))
        self.group_patch, self.command_patch = patch.object(admin_access.grp, 'getgrnam', lookup), patch.object(admin_access.subprocess, 'run', execute)
        self.group_patch.start()
        self.command_patch.start()

    def tearDown(self):
        self.command_patch.stop()
        self.group_patch.stop()
        self.directory_patch.stop()
        self.temporary.cleanup()

    def test_private_socket_and_repeated_preparation(self):
        previous = os.umask(0o077)
        try: directory = admin_access.prepare_access(self.root, self.settings)
        finally: os.umask(previous)
        self.assertEqual(directory.parent.stat().st_mode & 0o777, 0o755)
        with socket.socket(socket.AF_UNIX) as listener:
            listener.bind(str(directory / 'admin.sock'))
            os.chmod(directory / 'admin.sock', 0o660)
            self.assertEqual(admin_access.verify_access(self.root, self.settings, True), directory)
            self.assertEqual(admin_access.prepare_access(self.root, self.settings), directory)
            os.chmod(directory / 'admin.sock', 0o666)
            with self.assertRaisesRegex(ValueError, 'socket permissions'): admin_access.verify_access(self.root, self.settings, True)

    def test_directory_collision_symlink_and_membership_fail_closed(self):
        directory = admin_access.prepare_access(self.root, self.settings)
        with self.assertRaisesRegex(ValueError, 'another deployment'): admin_access.prepare_access(self.root / 'different', self.settings)
        self.group.gr_mem.append('nobody')
        with self.assertRaisesRegex(ValueError, 'access settings'): admin_access.verify_access(self.root, self.settings)
        admin_access.prepare_access(self.root, self.settings)
        self.assertEqual(self.group.gr_mem, ['root'])
        (directory / 'admin.sock').symlink_to(directory / '.deployment.json')
        with self.assertRaisesRegex(ValueError, 'socket permissions'): admin_access.verify_access(self.root, self.settings, True)

    def test_unmanaged_group_is_not_adopted(self):
        self.group = SimpleNamespace(gr_gid=42420, gr_mem=['nobody'])
        with self.assertRaisesRegex(ValueError, 'unmanaged administrator group'): admin_access.prepare_access(self.root, self.settings)

    def test_tunnel_is_explicit_local_forward_to_socket(self):
        args = admin_access.tunnel_arguments(self.settings, 'root@server.example.com', 2222)
        self.assertIn('127.0.0.1:9444:' + str(self.root / 'access/test-project/admin.sock'), args)
        self.assertNotIn('-g', args)
        for target in ['-oProxyCommand=command', 'root@server;command', 'root@server\ncommand', 'nobody@server.example.com']:
            with self.assertRaises(ValueError): admin_access.tunnel_arguments(self.settings, target)
        for project in ['../escape', '/tmp/socket', 'test\nproject']:
            with self.assertRaises(ValueError): admin_access.socket_directory(project)

    def test_lan_tunnel_and_certificate_selection_are_listener_scoped(self):
        self.settings['admin'].update(origin='https://192.168.1.8:9444', tunnelBindAddress='0.0.0.0')
        args = admin_access.tunnel_arguments(self.settings, 'root@server.example.com')
        self.assertIn('0.0.0.0:9444:' + str(self.root / 'access/test-project/admin.sock'), args)
        public = {'listen': [':443'], 'tls_connection_policies': [{'default_sni': '203.0.113.10'}]}
        private = {'listen': ['unix//run/agentbot-admin/admin.sock|0660'], 'tls_connection_policies': [{'default_sni': '203.0.113.10'}, {}]}
        config = {'apps': {'http': {'servers': {'public': public, 'admin': private}}}}
        admin_access.configure_gateway_tls(config, self.settings)
        self.assertEqual(public['tls_connection_policies'][0]['default_sni'], '203.0.113.10')
        self.assertTrue(all(policy['default_sni'] == '192.168.1.8' for policy in private['tls_connection_policies']))
        del config['apps']['http']['servers']['admin']
        with self.assertRaisesRegex(ValueError, 'private administrator TLS'): admin_access.configure_gateway_tls(config, self.settings)


if __name__ == '__main__': unittest.main()
