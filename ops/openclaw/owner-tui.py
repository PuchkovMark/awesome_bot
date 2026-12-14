#!/usr/bin/env python3
"""Личный терминал OpenClaw с доверенными карточками VK-бота."""
import argparse
import base64
import hashlib
import errno
import fcntl
import http.client
import json
import os
from pathlib import Path
import pty
import re
import select
import signal
import shutil
import socket
import sys
import stat
import subprocess
import tempfile
import termios
import time
import tty
import unicodedata
import uuid


def call(path, operation, **fields):
    if isinstance(path, list):
        try:
            output = subprocess.run(path, input=json.dumps(dict(operation=operation, **fields)),
                                    text=True, timeout=6, check=True, capture_output=True)
            result = json.loads(output.stdout)
        except (subprocess.SubprocessError, json.JSONDecodeError) as error:
            raise OSError("Канал оператора недоступен.") from error
        if not result.get("ok"):
            raise ValueError(result.get("error", "unavailable"))
        return result["value"]
    connection = http.client.HTTPConnection("localhost", timeout=3)
    try:
        connection.sock = socket.socket(socket.AF_UNIX, socket.SOCK_STREAM)
        connection.sock.settimeout(3)
        connection.sock.connect(path)
        connection.request("POST", "/v1/call", json.dumps(dict(operation=operation, **fields)),
                           {"Content-Type": "application/json"})
        result = json.load(connection.getresponse())
        if not result.get("ok"):
            raise ValueError(result.get("error", "unavailable"))
        return result["value"]
    finally:
        connection.close()


def safe(text):
    return "".join(c if c == "\n" or not unicodedata.category(c).startswith("C") else " "
                   for c in str(text)).replace("\n", "\r\n")


def screen(text):
    os.write(sys.stdout.fileno(), ("\033[2J\033[H" + text).encode())


def card_screen(card, reason="", editing=False):
    body = ["VK · решение владельца", card["title"], card["target"], card["consequences"]]
    if card.get("needsReason"):
        body.append("Причина: " + (reason or ""))
        if editing:
            body.append("Введите причину и нажмите Enter.")
    if not editing:
        body.append("[1  Подтвердить один раз]   [2  Отмена]")
    else:
        body.append("[Esc  Отмена]")
    screen("\r\n\r\n".join(safe(line) for line in body))


def receive_export(operator_socket, fields, manifest, directory):
    expected = manifest.get("hash", "")
    size = manifest.get("size")
    if (not re.fullmatch(r"[a-f0-9]{64}", expected) or type(size) is not int or size <= 0
            or not re.fullmatch(r"[a-f0-9]{32}", fields["ticket"])):
        raise ValueError("Некорректное описание выгрузки.")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = directory.lstat()
    if not stat.S_ISDIR(info.st_mode) or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Для выгрузок нужен личный каталог владельца с правами 0700.")
    final = directory / ("vk-data-" + fields["ticket"] + ".json")
    directory_fd = os.open(directory, os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW)
    partial = None
    try:
        try:
            stream = os.fdopen(os.open(".", os.O_RDWR | os.O_TMPFILE, 0o600, dir_fd=directory_fd), "w+b")
            linkable = True
        except OSError as error:
            if error.errno not in (errno.EOPNOTSUPP, errno.EINVAL, errno.EISDIR):
                raise
            stream = tempfile.TemporaryFile(mode="w+b", dir=directory)
            linkable = False
        digest = hashlib.sha256()
        offset = 0
        with stream as output:
            while offset < size:
                value = call(operator_socket, "operator_chunk", **fields, hash=expected, offset=offset)
                block = base64.b64decode(value.get("data", ""), validate=True)
                if not 0 < len(block) <= min(49152, size-offset):
                    raise ValueError("Неполная выгрузка.")
                output.write(block)
                digest.update(block)
                offset += len(block)
            if digest.hexdigest() != expected:
                raise ValueError("Источник выгрузки изменился.")
            output.flush()
            os.fsync(output.fileno())
            if linkable:
                partial = directory / (".ready-" + uuid.uuid4().hex)
                os.link("/proc/self/fd/" + str(output.fileno()), partial.name,
                        dst_dir_fd=directory_fd, follow_symlinks=True)
            else:
                fd, partial = tempfile.mkstemp(dir=directory, prefix=".ready-")
                with os.fdopen(fd, "wb") as ready:
                    output.seek(0)
                    shutil.copyfileobj(output, ready)
                    ready.flush()
                    os.fsync(ready.fileno())
        os.replace(partial, final)
        os.fsync(directory_fd)
        try:
            reply = call(operator_socket, "operator_ack", **fields, hash=expected)
            if reply.get("state") != "delivered":
                raise ValueError("Доставка не подтверждена.")
        except ValueError:
            final.unlink(missing_ok=True)
            raise
        return final
    finally:
        if partial is not None:
            Path(partial).unlink(missing_ok=True)
        os.close(directory_fd)


def run_terminal(command, operator_socket, export_directory=None, work_socket=None):
    primary_socket = operator_socket
    if export_directory is None:
        export_directory = Path.home() / ".local/share/awesome-bot/exports"
    stdin = sys.stdin.fileno()
    if not os.isatty(stdin) or not os.isatty(sys.stdout.fileno()):
        raise ValueError("Нужен интерактивный SSH-терминал.")
    original = termios.tcgetattr(stdin)
    child, master = pty.fork()
    if not child:
        os.execvp(command[0], command)
    def resize(*_):
        size = fcntl.ioctl(stdin, termios.TIOCGWINSZ, bytes(8))
        fcntl.ioctl(master, termios.TIOCSWINSZ, size)
    previous = signal.signal(signal.SIGWINCH, resize)
    def disconnected(signum, _):
        raise SystemExit(128 + signum)
    on_disconnect = {sig:signal.signal(sig, disconnected) for sig in (signal.SIGHUP, signal.SIGTERM)}
    active = None
    reason_bytes = bytearray()
    editing = False
    next_poll = 0
    displaying = False
    def dismiss():
        nonlocal active, editing, displaying
        active = None
        displaying = False
        editing = False
        reason_bytes.clear()
        os.write(sys.stdout.fileno(), b"\033[2J\033[H")
        os.kill(child, signal.SIGWINCH)
    try:
        resize()
        tty.setraw(stdin)
        while True:
            if not displaying and time.monotonic() >= next_poll:
                next_poll = time.monotonic() + 1
                try:
                    card = None
                    candidates = [operator_socket] if active else [primary_socket, work_socket]
                    for candidate in candidates:
                        if not candidate:
                            continue
                        try:
                            card = call(candidate, "operator_next").get("card")
                        except (OSError, ValueError, http.client.HTTPException):
                            continue
                        if card:
                            operator_socket = candidate
                            break
                    if active and (not card or card["ticket"] != active["ticket"]):
                        dismiss()
                    if card and not active:
                        termios.tcflush(stdin, termios.TCIFLUSH)
                        fields = dict(requestId=card["requestId"], ticket=card["ticket"])
                        active = card
                        if card.get("kind") in ("receipt", "audit", "export"):
                            result = call(operator_socket, "operator_shown", **fields)
                            content = result.get("text", card["consequences"])
                            if card.get("kind") == "export":
                                file = receive_export(operator_socket, fields, result, export_directory)
                                content = "Файл сохранён: " + str(file)
                            screen(safe(card["title"]) + "\r\n" + safe(card["target"]) + "\r\n\r\n" +
                                   safe(content) + "\r\n\r\n[Enter  Вернуться в диалог]")
                            if card.get("kind") != "export":
                                call(operator_socket, "operator_ack", **fields)
                            displaying = True
                        else:
                            card_screen(card, editing=bool(card.get("needsReason")))
                            call(operator_socket, "operator_shown", **fields)
                        editing = bool(card.get("needsReason"))
                except (OSError, ValueError, http.client.HTTPException):
                    if active:
                        dismiss()
            readers, _, _ = select.select([stdin, master], [], [], 0.2)
            if master in readers:
                try:
                    data = os.read(master, 32768)
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    break
                if not data:
                    break
                if not active:
                    os.write(sys.stdout.fileno(), data)
            if stdin not in readers:
                continue
            data = os.read(stdin, 8192)
            if not data:
                break
            if not active:
                os.write(master, data)
                continue
            if displaying:
                if data in (b"\r", b"\n", b"\x1b"):
                    dismiss()
                continue
            if editing and data != b"\x1b":
                # Данные буфера обмена и Enter могут прийти одним чтением PTY.
                data = data.replace(b"\x1b[200~", b"").replace(b"\x1b[201~", b"")
                for byte in data:
                    if byte in (10, 13):
                        if reason_bytes.decode("utf-8", "replace").strip():
                            editing = False
                            break
                    elif byte in (8, 127):
                        reason_bytes[:] = reason_bytes.decode("utf-8", "ignore")[:-1].encode()
                    elif byte >= 32 and len(reason_bytes) < 4096:
                        reason_bytes.append(byte)
                card_screen(active, reason_bytes.decode("utf-8", "replace"), editing)
                continue
            if data not in (b"1", b"2", b"\x1b"):
                continue
            try:
                decision = "once" if data == b"1" else "cancel"
                fields = dict(requestId=active["requestId"], ticket=active["ticket"], decision=decision)
                if active.get("needsReason") and decision == "once":
                    fields["reason"] = reason_bytes.decode("utf-8").strip()
                result = call(operator_socket, "operator_decide", **fields)
                if result.get("allowed") is False:
                    screen(safe(result["text"]) + "\r\n\r\n[Enter  Вернуться в диалог]")
                    displaying = True
                    continue
            except (OSError, ValueError, http.client.HTTPException):
                pass  # Следующий опрос восстанавливает карточку по её сохранённому решению.
            dismiss()
            next_poll = 0
    finally:
        termios.tcsetattr(stdin, termios.TCSANOW, original)
        signal.signal(signal.SIGWINCH, previous)
        for sig, handler in on_disconnect.items():
            signal.signal(sig, handler)
        os.close(master)
        _, status = os.waitpid(child, 0)
    return os.waitstatus_to_exitcode(status)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--socket", default=os.environ.get("VK_BOT_OPERATOR_SOCKET"))
    parser.add_argument("--gateway-socket", default=os.environ.get("VK_GATEWAY_OPERATOR_SOCKET"))
    parser.add_argument("--env-file")
    parser.add_argument("--work-socket", help="Канал ownerwork только для проверки прежней установки")
    parser.add_argument("--session")
    mode = parser.add_mutually_exclusive_group()
    for flag in ("link", "unlink", "link-status"):
        mode.add_argument("--" + flag, action="store_true")
    args = parser.parse_args()
    compose = ["docker", "compose"]
    if args.env_file:
        compose += ["--env-file", args.env_file]
    def operator(service):
        return compose + ["exec", "-T", service, "node", "/opt/stack/operator.mjs", service]
    if args.link or args.unlink or args.link_status:
        operation = "operator_link" if args.link else "operator_unlink" if args.unlink else "operator_link_status"
        result = call(args.gateway_socket or operator("gateway"), operation)
        if args.link:
            print("Отправьте в личку своего сообщества в течение 10 минут одно сообщение с кодом")
            print(result["code"])
        else:
            print("Личка привязана." if result["linked"] else "Личка обслуживается обычным VK-ботом.")
            print("Мост готов." if result["ready"] else "Мост отключён.")
        return 0
    command = compose + ["exec", "openclaw", "openclaw", "tui"]
    if args.session:
        command += ["--session", args.session]
    work_socket = args.work_socket
    return run_terminal(command, args.socket or operator("penek"), work_socket=work_socket)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, http.client.HTTPException):
        sys.exit("Операция не подтверждена. Проверьте доступность нужного сервиса.")
