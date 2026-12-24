"""Проверка меток во всех слоях docker image save, включая удалённые файлы."""
import gzip
import sys
import tarfile

marker = b'FAKE_BUILD_182_PRIVATE'
layers = 0
with tarfile.open(fileobj=sys.stdin.buffer, mode='r|*') as archive:
    for entry in archive:
        if not entry.isfile():
            continue
        stream = archive.extractfile(entry)
        if stream.peek(2)[:2] == b'\x1f\x8b':
            stream = gzip.GzipFile(fileobj=stream)
        if stream.peek(4)[:4] == b'\x28\xb5\x2f\xfd':
            sys.exit('Необходима проверка слоя zstd.')
        if stream.peek(262)[257:262] == b'ustar':
            layers += 1
        tail = b''
        while chunk := stream.read(1024 * 1024):
            data = tail + chunk
            if marker in data:
                sys.exit('Контрольная метка попала в образ.')
            tail = data[-len(marker):]
if not layers:
    sys.exit('Нет проверенных слоёв.')
