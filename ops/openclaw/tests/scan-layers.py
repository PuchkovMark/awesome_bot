"""Проверка тестового маркера в конфигурации Docker и файлах слоёв."""
import gzip
import os
import sys
import tarfile

marker = os.environ["OPENCODE_API_KEY"].encode()
with tarfile.open(fileobj=sys.stdin.buffer, mode="r|*") as image:
    for member in image:
        if not member.isfile():
            continue
        with image.extractfile(member) as stream:
            data = gzip.GzipFile(fileobj=stream) if stream.peek(2)[:2] == b"\x1f\x8b" else stream
            tail = b""
            while chunk := data.read(1024 * 1024):
                if marker in tail + chunk:
                    sys.exit("Тестовый ключ найден в образе")
                tail = chunk[-(len(marker) - 1):]
