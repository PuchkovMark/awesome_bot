"""Вход через терминал владельца без отправки сообщения в модель."""
import fcntl
import os
from pathlib import Path
import pty
import re
import select
import struct
import subprocess
import sys
import termios
import time

assert re.fullmatch(r'/tmp/penek182-[a-zA-Z0-9]{8}/private-operator-[a-z0-9]{8}/project', os.getcwd())
assert not subprocess.check_output(['docker', 'compose', 'config', '--networks']).strip()
app = Path(__file__).resolve().parents[2] / 'openclaw' / 'owner-tui.py'
master, slave = pty.openpty()
fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 120, 0, 0))
process = subprocess.Popen([sys.executable, '-B', str(app), '--session', 'lab182'],
                           stdin=slave, stdout=slave, stderr=slave, env={**os.environ, 'TERM': 'xterm-256color'})
try:
    deadline = time.monotonic() + 90
    content = b''
    while time.monotonic() < deadline and process.poll() is None:
        if not select.select([master], [], [], .4)[0]:
            continue
        content = content[-65536:] + os.read(master, 65536)
        clean = re.sub(rb'\x1b\[[0-9;?]*[A-Za-z~]', b'', content).lower()
        assert b'fake_owner_' not in clean and b'fake_opencode_' not in clean
        if re.search(rb'\bconnected\b', clean) and (b'idle' in clean or b'gateway connected' in clean):
            break
    else:
        raise AssertionError('Не удалось войти в OpenClaw через PTY.')
    os.write(master, b'\x03')
    time.sleep(.18)
    if process.poll() is None:
        os.write(master, b'\x03')
    process.wait(timeout=15)
    print('Терминал OpenClaw подключился к своему шлюзу.')
finally:
    if process.poll() is None:
        process.terminate()
        process.wait(timeout=10)
    os.close(master)
    os.close(slave)
