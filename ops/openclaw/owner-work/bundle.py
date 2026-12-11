#!/usr/bin/env python3
"""Собрать или проверить полный архив, извлекая только четыре известных файла."""
import hashlib
import json
from pathlib import Path
import shutil
import sys
import tarfile

names = ("gateway.tar.gz", "owner.dump", "openclaw.json")


def digest(path):
    with path.open("rb") as stream:
        result = hashlib.sha256()
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            result.update(chunk)
        return result.hexdigest()


def bundle(action, archive, directory):
    manifest = directory / "manifest.json"
    if action == "create":
        manifest.write_text(json.dumps({"format": "awesome-owner-work-v1",
                                      "sha256": {n: digest(directory / n) for n in names}}))
        with tarfile.open(archive, "w:gz", compresslevel=1) as out:
            for n in ("manifest.json", *names):
                out.add(directory / n, arcname=n, recursive=False)
        return
    with tarfile.open(archive, "r:*") as source:
        first = source.next()
        if not first or first.name != "manifest.json":
            if action == "detect":
                print("legacy")
                return
            raise ValueError("Неизвестный формат")
        if not first.isfile() or first.size > 4096:
            raise ValueError("Некорректное описание архива")
        meta = json.load(source.extractfile(first))
        if meta.get("format") != "awesome-owner-work-v1" or set(meta["sha256"]) != set(names):
            raise ValueError("Неизвестный формат")
        if action == "detect":
            print("owner")
            return
        seen = set()
        for part in source:
            if part is first:
                continue
            n = part.name
            if n not in names or n in seen or not part.isfile():
                raise ValueError("Лишний файл в архиве")
            seen.add(n)
            with (directory / n).open("xb") as out:
                shutil.copyfileobj(source.extractfile(part), out)
            if digest(directory / n) != meta["sha256"][n]:
                raise ValueError("Нарушена контрольная сумма " + n)
        if seen != set(names):
            raise ValueError("Архив неполный")


if __name__ == "__main__":
    bundle(sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]))
