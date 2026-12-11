#!/usr/bin/env python3
"""Подготовить каталог оператора и независимый секрет для расширения Compose."""
import argparse
import os
from pathlib import Path
import secrets
import tempfile


def prepare(env_file):
    env_file = env_file.resolve(strict=True)
    text = env_file.read_text()
    entries = dict(line.split("=", 1) for line in text.splitlines()
                   if "=" in line and not line.lstrip().startswith("#"))
    root = Path(entries["HARNESS_DATA_DIR"].strip().strip("'\"")).expanduser()
    if not root.is_absolute():
        raise ValueError("HARNESS_DATA_DIR должен быть абсолютным.")
    private = root / "owner-operator"
    private.mkdir(mode=0o700, exist_ok=True)
    info = private.lstat()
    if private.is_symlink() or info.st_uid != os.getuid() or info.st_mode & 0o077:
        raise ValueError("Нужен закрытый каталог owner-operator владельца установки.")
    additions = {"HARNESS_OWNER_DB_PASSWORD": secrets.token_hex(32),
                 "OWNER_OPERATOR_UID": str(os.getuid()), "OWNER_OPERATOR_GID": str(os.getgid())}
    missing = [f"{k}={v}" for k, v in additions.items() if not entries.get(k)]
    if missing:
        with tempfile.NamedTemporaryFile("w", dir=env_file.parent, delete=False) as f:
            f.write(text.rstrip("\n") + "\n" + "\n".join(missing) + "\n")
            f.flush()
            os.fsync(f.fileno())
        os.replace(f.name, env_file)
    print("Каталог оператора и секрет рабочей БД готовы.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("env_file", type=Path)
    prepare(parser.parse_args().env_file)
