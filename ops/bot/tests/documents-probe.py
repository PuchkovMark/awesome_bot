"""Синтетическая проверка. Монтируется поверх обработчика только во временном стенде."""
import fcntl
import os
import resource
import socket
import sys
import time


def denied(action):
    try:
        action()
    except PermissionError:
        return
    raise AssertionError("Защита пропустила запрещённую операцию")


if sys.stdin.buffer.read() == b"wait":
    time.sleep(60)
    raise AssertionError("Ожидалась отмена")

assert os.getuid() != 0
assert not set(os.environ).difference({"HOME", "TMPDIR", "TZ", "LANG", "SAL_USE_VCLPLUGIN", "MALLOC_ARENA_MAX", "LC_CTYPE"})
assert os.getcwd() == os.environ["HOME"] == os.environ["TMPDIR"]
assert resource.getrlimit(resource.RLIMIT_CPU) == (60, 60)
assert resource.getrlimit(resource.RLIMIT_DATA) == (512 * 1024**2,) * 2
assert resource.getrlimit(resource.RLIMIT_FSIZE) == (128 * 1024**2,) * 2
assert resource.getrlimit(resource.RLIMIT_NOFILE) == (128, 128)
assert resource.getrlimit(resource.RLIMIT_CORE) == (0, 0)
assert len(os.sched_getaffinity(0)) == 1
for fd in range(3, 128):
    try:
        os.fstat(fd)
    except OSError:
        continue
    raise AssertionError("Лишний дескриптор")
with open("mine", "w") as output:
    output.write("только эта задача")
assert open("mine").read() == "только эта задача"
for name in [
    "/tmp/sibling",
    "/tmp/fixture.sqlite",
    "/proc/1/environ",
    "/proc/self/environ",
    "/opt/documents/reader.jar",
    "/opt/awesome-bot-app/package.json",
]:
    denied(lambda: open(name))
denied(lambda: open("/tmp/sibling", "w"))
denied(lambda: os.chmod("/tmp/sibling", 0o777))
denied(lambda: os.listdir("/tmp"))
denied(lambda: os.kill(os.getppid(), 0))
denied(lambda: fcntl.fcntl(1, fcntl.F_SETOWN, os.getppid()))
denied(lambda: os.setsid())
denied(lambda: os.fork())
for domain in (socket.AF_INET, socket.AF_INET6, socket.AF_UNIX):
    denied(lambda: socket.socket(domain))
print("isolated")
