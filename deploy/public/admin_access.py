"""Host permissions and TLS-over-Unix-socket transport for SSH-only administration."""
import grp
import hashlib
import http.client
import ipaddress
import json
import os
from pathlib import Path
import pwd
import re
import socket
import stat
import subprocess
import urllib.parse

ACCESS_DIRECTORY = Path('/var/lib/agentbot-access')


def socket_directory(project):
    if not isinstance(project, str) or not re.fullmatch(r'[a-z][a-z0-9-]{2,40}', project):
        raise ValueError('Invalid deployment project.')
    return ACCESS_DIRECTORY / project


def group_name(project):
    socket_directory(project)
    return 'ab-admin-' + hashlib.sha256(project.encode()).hexdigest()[:12]


def ssh_users(settings):
    users = settings['admin'].get('sshUsers', [])
    if not isinstance(users, list) or len(users) > 16 or any(not isinstance(user, str) or not re.fullmatch(r'[a-z_][a-z0-9_-]{0,31}', user) for user in users) or len(set(users)) != len(users):
        raise ValueError('admin.sshUsers must be distinct local SSH usernames.')
    for user in users:
        try: pwd.getpwnam(user)
        except KeyError as error: raise ValueError('SSH user does not exist: ' + user) from error
    return users


def root_directory(directory, mode):
    if directory.parent.resolve() != directory.parent:
        raise ValueError('Socket directory ancestors must not be symlinks.')
    parent = directory.parent.stat()
    if parent.st_uid != 0 or parent.st_mode & 0o022:
        raise ValueError('Socket directory parent must be root-owned and not writable by others.')
    directory.mkdir(mode=mode, exist_ok=True)
    details = directory.lstat()
    if not stat.S_ISDIR(details.st_mode) or details.st_uid != 0 or details.st_mode & 0o022:
        raise ValueError('Socket directory must be a root-owned directory, not a symlink.')


def read_marker(directory, root):
    marker = directory / '.deployment.json'
    details = marker.lstat()
    if not stat.S_ISREG(details.st_mode) or details.st_uid != 0 or stat.S_IMODE(details.st_mode) != 0o600:
        raise ValueError('Invalid socket directory ownership marker.')
    value = json.loads(marker.read_text())
    if value != {'directory': str(root), 'group': group_name(directory.name)}:
        raise ValueError('Socket directory belongs to another deployment. Use a different project.')


def prepare_access(root, settings):
    users = ssh_users(settings)
    directory, name = socket_directory(settings['project']), group_name(settings['project'])
    root_directory(ACCESS_DIRECTORY, 0o755)
    os.chmod(ACCESS_DIRECTORY, 0o755)
    root_directory(directory, 0o2700)
    marker = directory / '.deployment.json'
    if not marker.exists():
        if list(directory.iterdir()): raise ValueError('Refusing to adopt an unmanaged socket directory.')
        try: grp.getgrnam(name)
        except KeyError: pass
        else: raise ValueError('Refusing to adopt an existing unmanaged administrator group.')
        descriptor = os.open(marker, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
        with os.fdopen(descriptor, 'w') as stream:
            json.dump({'directory': str(root), 'group': name}, stream)
            stream.flush()
            os.fsync(stream.fileno())
    read_marker(directory, root)
    try: group = grp.getgrnam(name)
    except KeyError:
        subprocess.run(['groupadd', '--system', name], check=True)
        group = grp.getgrnam(name)
    if group.gr_gid == 0: raise ValueError('Administrator socket requires its own unprivileged group.')
    if set(group.gr_mem) != set(users): subprocess.run(['gpasswd', '--members', ','.join(users), name], check=True)
    os.chown(directory, 0, group.gr_gid)
    os.chmod(directory, 0o2750)
    return directory


def verify_access(root, settings, require_socket=False):
    directory = socket_directory(settings['project'])
    if directory.resolve() != directory: raise ValueError('Socket directory must not be a symlink.')
    read_marker(directory, root)
    group = grp.getgrnam(group_name(settings['project']))
    if group.gr_gid == 0 or set(group.gr_mem) != set(ssh_users(settings)):
        raise ValueError('SSH access settings changed. Run up to apply the configured users.')
    details = directory.lstat()
    if not stat.S_ISDIR(details.st_mode) or details.st_uid != 0 or details.st_gid != group.gr_gid or stat.S_IMODE(details.st_mode) != 0o2750:
        raise ValueError('Administrator socket directory permissions are invalid.')
    if require_socket:
        details = (directory / 'admin.sock').lstat()
        if not stat.S_ISSOCK(details.st_mode) or details.st_uid != 0 or details.st_gid != group.gr_gid or stat.S_IMODE(details.st_mode) != 0o660:
            raise ValueError('Administrator socket permissions are invalid.')
    return directory


def administrator_origin(settings):
    return settings['admin'].get('origin', 'https://localhost:' + str(settings['admin'].get('port', 9444)))


def configure_gateway_tls(configuration, settings):
    hostname = urllib.parse.urlsplit(administrator_origin(settings)).hostname
    servers = configuration['apps']['http']['servers'].values()
    private = [server for server in servers if server.get('listen') == ['unix//run/agentbot-admin/admin.sock|0660']]
    if len(private) != 1 or not private[0].get('tls_connection_policies'):
        raise ValueError('Expected exactly one private administrator TLS listener.')
    # Browsers omit SNI for literal IPs. Keep each listener's certificate selection independent.
    for policy in private[0]['tls_connection_policies']:
        policy['default_sni'] = hostname
    return configuration


def tunnel_arguments(settings, target, port=22):
    match = re.fullmatch(r'([a-z_][a-z0-9_-]{0,31})@([A-Za-z0-9][A-Za-z0-9.-]*|\[[0-9a-fA-F:]+\])', target or '')
    if not match or not 1 <= port <= 65535:
        raise ValueError('tunnel requires --ssh-target user@host and a valid --ssh-port.')
    if match[1] != 'root' and match[1] not in settings['admin'].get('sshUsers', []):
        raise ValueError('SSH user is not in admin.sshUsers. Configure the user and run up first.')
    local_port = settings['admin'].get('port', 9444)
    if not isinstance(local_port, int) or not 1024 <= local_port <= 65535: raise ValueError('Invalid local administrator port.')
    address = ipaddress.ip_address(settings['admin'].get('tunnelBindAddress', '127.0.0.1'))
    bind = '[' + str(address) + ']' if address.version == 6 else str(address)
    return ['ssh', '-N', '-o', 'ExitOnForwardFailure=yes', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=3',
            '-p', str(port), '-L', bind + ':' + str(local_port) + ':' + str(socket_directory(settings['project']) / 'admin.sock'), target]


class UnixHTTPSConnection(http.client.HTTPSConnection):
    def __init__(self, filename, port, context, timeout=10, hostname='localhost'):
        super().__init__(hostname, port=port, context=context, timeout=timeout)
        self.filename = filename

    def connect(self):
        connection = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        connection.settimeout(self.timeout)
        try:
            connection.connect(str(self.filename))
            self.sock = self._context.wrap_socket(connection, server_hostname=self.host)
        except BaseException:
            connection.close()
            raise
