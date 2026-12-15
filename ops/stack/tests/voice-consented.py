"""Подготовить приватную копию PCM, следить за отзывом и публиковать лишь агрегаты."""
from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import random
import re
import signal
import stat
import struct
import subprocess
import sys
import time
import wave

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[2]
MANIFEST = "approval.json"


def require(condition):
    if not condition:
        raise ValueError("invalid input")


def regular(path, limit):
    info = path.lstat()
    require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_uid == os.getuid())
    require(info.st_mode & 0o077 == 0 and 0 < info.st_size <= limit)
    with os.fdopen(os.open(path, os.O_RDONLY | os.O_NOFOLLOW), "rb") as source:
        require(os.fstat(source.fileno()) == info)
        data = source.read(limit + 1)
    require(len(data) == info.st_size)
    return data


def deadline(approval):
    require(approval["purpose"] == "196" and approval["consent"] is True)
    until = datetime.strptime(approval["until"], "%Y-%m-%dT%H:%M:%SZ").replace(tzinfo=timezone.utc)
    require(until.timestamp() > time.time())
    return until.timestamp()


def write_wave(path, data):
    with wave.open(str(path), 'wb') as dest:
        dest.setparams((1, 2, 16000, 0, 'NONE', ''))
        dest.writeframes(data)


def prepare(directory):
    require(directory.is_absolute() and directory.resolve() == directory)
    require(directory != ROOT and ROOT not in directory.parents and directory not in ROOT.parents)
    info = directory.stat()
    require(stat.S_ISDIR(info.st_mode) and info.st_uid == os.getuid() and info.st_mode & 0o077 == 0)
    raw = regular(directory / MANIFEST, 1024 * 1024)
    approval = json.loads(raw)
    until = deadline(approval)
    rows = approval["cases"]
    require(isinstance(rows, list) and 1 <= len(rows) <= 100)
    require(len({row["id"] for row in rows}) == len({row["sha256"] for row in rows}) == len(rows))
    inbox = Path("inbox")
    inbox.mkdir(mode=0o700)
    corpus = []
    snapshots = {}
    for row in rows:
        key = row["id"]
        require(row["consent"] is True and re.fullmatch(r"clip-[0-9]{3}", key))
        require(isinstance(row["text"], str) and row["text"].strip() and len(row["text"]) <= 5000)
        tags = ("dates", "numbers", "names", "negation")
        for tag in tags:
            values = row[tag]
            require(isinstance(values, list) and len(set(values)) == len(values))
            require(all(isinstance(x, str) and x.strip() and x.casefold() in row["text"].casefold() for x in values))
        clip = directory / (key + ".wav")
        audio = regular(clip, 4 * 1024 * 1024)
        require(sha256(audio).hexdigest() == row["sha256"])
        snapshots[clip] = clip.lstat()
        with wave.open(BytesIO(audio), 'rb') as source:
            require(source.getparams()[:3] == (1, 2, 16000))
            frames = source.getnframes()
            require(1600 <= frames <= 120 * 16000)
            data = source.readframes(frames)
            require(len(data) == 2 * frames)
        write_wave(inbox / clip.name, data)
        corpus.append(dict(id=key, seconds=frames/16000, text=row["text"], **{k:row[k] for k in tags}))
    Path("corpus.json").write_text(json.dumps(corpus), encoding="utf8")
    rng = random.Random(196)
    write_wave(inbox / "silence.wav", bytes(160000))
    write_wave(inbox / "noise.wav", b''.join(struct.pack('<h', rng.randint(-4000, 4000)) for _ in range(80000)))

    def current():
        require(time.time() < until and regular(directory / MANIFEST, 1024 * 1024) == raw)
        require(all(path.lstat() == previous for path, previous in snapshots.items()))
    return current


def isolated():
    require(os.environ.get("VOICE_CONSENT_APPROVED") == "1")
    require([path.name for path in Path("/sys/class/net").iterdir()] == ["lo"])


def main():
    isolated()
    current = prepare(Path(sys.argv[1]))
    current()
    procs = []
    end = time.monotonic() + 2700
    try:
        runner = subprocess.Popen([sys.executable, "-I", "-B", HERE / "voice-run.py"], stdout=subprocess.PIPE,
                                  stderr=subprocess.DEVNULL, start_new_session=True)
        procs.append(runner)
        summary = subprocess.Popen([sys.argv[2], HERE / "voice-summary.mjs", "--consented"], stdin=runner.stdout,
                                   stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, start_new_session=True)
        procs.append(summary)
        runner.stdout.close()
        while any(proc.poll() is None for proc in procs):
            isolated()
            current()
            require(time.monotonic() < end)
            time.sleep(0.25)
        current()
        require(all(proc.returncode == 0 for proc in procs))
        aggregates = summary.stdout.read(8193)
        require(len(aggregates) <= 8192 and len(aggregates.splitlines()) == 4)
        sys.stdout.buffer.write(aggregates)
    finally:
        for proc in procs:
            if proc.poll() is not None:
                continue
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait()


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    main()
