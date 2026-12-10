#!/usr/bin/env python3
"""Проверка реального ввода PTY c тестовым операторским сокетом."""
import http.server
import json
import os
from pathlib import Path
import pty
import select
import socketserver
import subprocess
import sys
import tempfile
import threading
import time


class Server(socketserver.UnixStreamServer):
    pass


def run(key, decision):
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
                if op == "operator_shown":
                    shown.set()
                if op == "operator_decide":
                    response.append(body["decision"])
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
        script = "import runpy,sys;sys.exit(runpy.run_path(sys.argv[1])['run_terminal']([sys.executable,'-c',sys.argv[2]],sys.argv[3]))"
        proc = subprocess.Popen([sys.executable,"-c",script,file,child,path], stdin=slave, stdout=slave, stderr=slave)
        try:
            assert shown.wait(8), "карточка не показана"
            ready,_,_ = select.select([master], [], [], 3)
            assert ready and "Подтвердить один раз".encode() in os.read(master, 8192)
            os.write(master,key)
            end = time.monotonic()+5
            while not response and time.monotonic()<end:
                time.sleep(.02)
            assert response == [decision], response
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


if __name__ == "__main__":
    run(b"1","once")
    run(b"2","cancel")
    print("Обе карточки PTY обработаны локально.")
