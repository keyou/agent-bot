"""Real SSH tunnel fixture, used only inside the isolated Docker test host."""
import os
from pathlib import Path
import pwd
import shlex
import socket
import subprocess
import tempfile
import time


class SshTunnel:
    def __init__(self, command, username='operator', port=14422):
        self.directory = Path(tempfile.mkdtemp(prefix='agentbot-ssh-test-', dir='/var/lib'))
        os.chmod(self.directory, 0o755)
        self.processes, self.logs = [], []
        try:
            for key in ['client', 'host']:
                subprocess.run(['ssh-keygen', '-q', '-t', 'ed25519', '-N', '', '-f', str(self.directory / key)], check=True)
            (self.directory / 'authorized_keys').write_bytes((self.directory / 'client.pub').read_bytes())
            os.chmod(self.directory / 'authorized_keys', 0o644)
            host_key = ' '.join((self.directory / 'host.pub').read_text().split()[:2])
            (self.directory / 'known_hosts').write_text('[127.0.0.1]:' + str(port) + ' ' + host_key + '\n')
            config = ['ListenAddress 127.0.0.1', 'Port ' + str(port), 'HostKey ' + str(self.directory / 'host'),
                      'AuthorizedKeysFile ' + str(self.directory / 'authorized_keys'), 'PidFile ' + str(self.directory / 'sshd.pid'),
                      'AllowUsers ' + username, 'PasswordAuthentication no', 'KbdInteractiveAuthentication no',
                      'PermitRootLogin no', 'PubkeyAuthentication yes', 'StrictModes yes',
                      'AllowTcpForwarding local', 'AllowStreamLocalForwarding local', 'AllowAgentForwarding no']
            (self.directory / 'sshd.conf').write_text('\n'.join(config) + '\n')
            self.start(['/usr/sbin/sshd', '-D', '-e', '-f', str(self.directory / 'sshd.conf')], 'sshd')
            self.wait_port(port)
            args = shlex.split(command)
            args[1:1] = ['-F', '/dev/null', '-i', str(self.directory / 'client'), '-o', 'IdentitiesOnly=yes', '-o', 'BatchMode=yes',
                         '-o', 'UserKnownHostsFile=' + str(self.directory / 'known_hosts'), '-o', 'StrictHostKeyChecking=yes']
            self.start(args, 'ssh')
            self.wait_port(int(args[args.index('-L') + 1].split(':')[1]))
        except BaseException:
            self.close()
            raise

    def start(self, args, name):
        log = (self.directory / (name + '.log')).open('w')
        self.logs.append(log)
        self.processes.append(subprocess.Popen(args, stdout=log, stderr=log))

    def wait_port(self, port):
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline:
            if any(process.poll() is not None for process in self.processes): break
            try:
                with socket.create_connection(('127.0.0.1', port), timeout=1): return
            except OSError: time.sleep(0.1)
        raise RuntimeError('SSH fixture did not start; inspect ' + str(self.directory))

    def close(self):
        for process in reversed(self.processes):
            if process.poll() is None:
                process.terminate()
                try: process.wait(timeout=5)
                except subprocess.TimeoutExpired: process.kill(); process.wait()
        for log in self.logs: log.close()


def as_user(username):
    user = pwd.getpwnam(username)
    def change_identity():
        os.initgroups(username, user.pw_gid)
        os.setgid(user.pw_gid)
        os.setuid(user.pw_uid)
    return change_identity
