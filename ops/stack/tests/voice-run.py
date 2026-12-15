"""Один локальный процесс за раз. Вывод подаётся напрямую в локальное вычисление агрегатов."""
import json
from pathlib import Path
import os
import subprocess
import sys
import time
import wave

root = Path.cwd()
clips = [row['id'] for row in json.loads(Path("corpus.json").read_text())]
directory = root / "inbox"
base_env = dict(PATH="/usr/bin:/bin", HOME=str(root), TMPDIR=str(root), OMP_NUM_THREADS="1", OPENBLAS_NUM_THREADS="1")

def call(server, index, method, params):
    line = dict(jsonrpc="2.0", method=method, params=params)
    if index:
        line["id"] = index
    server.stdin.write(json.dumps(line) + "\n")
    server.stdin.flush()
    while index:
        result = json.loads(server.stdout.readline())
        if result.get("id") == index:
            if result.get("error") or result.get("result", {}).get("isError"):
                raise RuntimeError("MCP refused synthetic input")
            return result["result"]

def usage(process):
    info = Path(f"/proc/{process.pid}/stat").read_text().split()
    cpu = (int(info[13]) + int(info[14])) / os.sysconf("SC_CLK_TCK")
    rss = int(Path(f"/proc/{process.pid}/status").read_text().split("VmHWM:")[1].split()[0])
    return round(cpu * 1000), rss

def run(engine, model):
    server = None
    cpu = 0
    for index, clip in enumerate([clips[0], *clips, 'silence', 'noise']):
        path = directory / (clip + '.wav')
        start = time.monotonic()
        if engine == 'mcp':
            if not server:
                env = dict(base_env, LOCAL_WHISPER_AUTO_DOWNLOAD="false", LOCAL_WHISPER_MODEL=model,
                           LOCAL_WHISPER_THREADS="1", LOCAL_WHISPER_USE_GPU="false", LOCAL_WHISPER_RUNTIME="cpu",
                           LOCAL_WHISPER_ALLOWED_ROOTS=str(directory), LOCAL_WHISPER_MODELS_DIR=str(root),
                           LOCAL_WHISPER_LANGUAGE="ru")
                server = subprocess.Popen(["./local-whisper-mcp"], env=env, stdin=subprocess.PIPE,
                                          stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
                call(server, 1, "initialize", dict(protocolVersion="2025-03-26", capabilities={},
                                                  clientInfo={"name":"voice-test", "version":"1"}))
                call(server, None, "notifications/initialized", {})
            result = call(server, index + 2, "tools/call", dict(name="transcribe", arguments=dict(path=str(path), vad=False)))
            transcript = result['content'][0]['text']
            total, rss = usage(server)
            delta, cpu = total - cpu, total
        else:
            with wave.open(str(path), 'rb') as source:
                pcm = source.readframes(source.getnframes())
            env = dict(base_env, LD_LIBRARY_PATH=str(root / "runtimes/linux-x64"))
            worker = subprocess.Popen(["./recognize", model], env=env, stdin=subprocess.PIPE, stdout=subprocess.PIPE)
            worker.stdin.write(pcm)
            worker.stdin.close()
            rss = 0
            while worker.poll() is None:
                try:
                    rss = max(rss, usage(worker)[1])
                except (FileNotFoundError, IndexError, ProcessLookupError):
                    break
                time.sleep(0.02)
            if worker.wait() != 0:
                raise RuntimeError('direct worker failed')
            delta, transcript = worker.stdout.read().decode().split('\n', 1)
        print(json.dumps(dict(engine=engine,model=model,clip=clip,first=index==0,ms=round((time.monotonic()-start)*1000),
                              cpu=int(delta),rss=rss,text=transcript.strip()), ensure_ascii=False), flush=True)
    if server:
        server.stdin.close()
        server.wait(timeout=20)

if sys.argv[1:] == ['base']:
    run('direct', 'base')
    sys.exit()
for size in ('base', 'small'):
    for variant in ('direct','mcp'):
        run(variant,size)
