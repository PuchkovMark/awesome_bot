#!/usr/bin/env python3
"""Проверка реального ввода PTY c тестовым операторским сокетом."""
import base64
import hashlib
import http.server
import json
import os
from pathlib import Path
import pty
import select
import socketserver
import subprocess
import sys
import runpy
import tempfile
import threading
import time


class Server(socketserver.UnixStreamServer):
    pass


def run(key, decision, reason=None, work=False):
    with tempfile.TemporaryDirectory() as folder:
        path = str(Path(folder) / "test.sock")
        response = []
        shown = threading.Event()
        class Handler(http.server.BaseHTTPRequestHandler):
            def log_message(self, *_):
                pass
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                op = body["operation"]
                card = dict(title="Сброс", target="vk:200001", consequences="История", requestId="test", ticket="1"*32)
                if reason:
                    card["needsReason"] = True
                if op == "operator_shown":
                    shown.set()
                if op == "operator_decide":
                    response.append((body["decision"], body.get("reason")))
                encoded = json.dumps({"ok":True, "value":{"card":None if response else card}}).encode()
                self.send_response(200)
                self.send_header("Content-Length", str(len(encoded)))
                self.end_headers()
                self.wfile.write(encoded)
        server = Server(path, Handler)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        master, slave = pty.openpty()
        file = str(Path(__file__).resolve().parents[1] / "owner-tui.py")
        child = "import os,tty;tty.setraw(0);x=os.read(0,1);os._exit(0 if x==b'q' else 3)"
        script = ("import runpy,sys; run=runpy.run_path(sys.argv[1])['run_terminal']; "
                  "sys.exit(run([sys.executable,'-c',sys.argv[2]],sys.argv[3],work_socket=sys.argv[4] or None))")
        sockets = [str(Path(folder) / "missing.sock"), path] if work else [path, ""]
        proc = subprocess.Popen([sys.executable,"-c",script,file,child,*sockets], stdin=slave, stdout=slave, stderr=slave)
        try:
            assert shown.wait(8), "карточка не показана"
            ready,_,_ = select.select([master], [], [], 3)
            assert ready
            first = os.read(master, 8192)
            if reason:
                assert "Введите причину".encode() in first and "Подтвердить один раз".encode() not in first
                os.write(master,b"\x1b[200~"+reason.encode()+b"\x1b[201~\r")
                assert select.select([master], [], [], 3)[0]
                assert "Подтвердить один раз".encode() in os.read(master,8192)
            else:
                assert "Подтвердить один раз".encode() in first
            os.write(master,key)
            end = time.monotonic()+5
            while not response and time.monotonic()<end:
                time.sleep(.02)
            assert response == [(decision, reason)], response
            time.sleep(.15)
            os.write(master,b"q")
            assert proc.wait(timeout=5)==0
        finally:
            if proc.poll() is None:
                proc.kill()
                proc.wait()
            os.close(master)
            os.close(slave)
            server.shutdown()
            server.server_close()


def verify_file():
    api = runpy.run_path(str(Path(__file__).resolve().parents[1] / "owner-tui.py"))
    receive = api["receive_export"]
    data = ("личная запись" * 6000).encode()
    digest = hashlib.sha256(data).hexdigest()
    fields = dict(ticket="2"*32, requestId="file")
    manifest = dict(hash=digest, size=len(data))
    with tempfile.TemporaryDirectory() as folder:
        directory = Path(folder) / "exports"
        operations = []
        def server(path, op, **args):
            operations.append(op)
            assert args["hash"] == digest
            if op == "operator_ack":
                return {"state":"delivered"}
            offset = args["offset"]
            return {"data":base64.b64encode(data[offset:offset+49152]).decode()}
        receive.__globals__["call"] = server
        final = receive("isolated", fields, manifest, directory)
        assert final.read_bytes() == data and final.stat().st_mode & 0o777 == 0o600
        assert directory.stat().st_mode & 0o777 == 0o700 and operations[-1] == "operator_ack"
        final.unlink()
        def interrupted(path, op, **args):
            if args.get("offset") == 0:
                return server(path, op, **args)
            raise ValueError("stale_request")
        receive.__globals__["call"] = interrupted
        try:
            receive("isolated", fields, manifest, directory)
            raise AssertionError("Прерванная передача признана успешной")
        except ValueError:
            assert not list(directory.iterdir())

        # На Linux до полной проверки у открытого файла нет имени даже при потере процесса.
        child = os.fork()
        if not child:
            def lost(path, op, **args):
                if args.get("offset") == 0:
                    return server(path, op, **args)
                os._exit(71)
            receive.__globals__["call"] = lost
            receive("isolated", fields, manifest, directory)
            os._exit(1)
        assert os.waitstatus_to_exitcode(os.waitpid(child, 0)[1]) == 71
        assert not list(directory.iterdir())


if __name__ == "__main__":
    run(b"1","once")
    run(b"2","cancel")
    run(b"2","cancel",work=True)
    run(b"1","once","Закрытая причина")
    verify_file()
    print("PTY подтвердил обе кнопки. Выгрузка получена с правами 0600, частичный файл удалён.")
