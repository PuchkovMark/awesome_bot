#!/usr/bin/env bash
# Только OpenClaw. Явные вход и выход исключают чтение окружения других приложений.
set -euo pipefail
umask 077
[[ $# == 2 ]] || { echo 'prepare-secrets.sh ИСХОДНЫЙ_ФАЙЛ OPENCLAW_SETTINGS_FILE' >&2; exit 2; }
python3 - "$1" "$2" <<'PY'
from pathlib import Path
import os, sys, tempfile
src=Path(sys.argv[1])
dst=Path(sys.argv[2])
if src.is_symlink() or not src.is_file() or src.stat().st_mode&0o077 or src.stat().st_uid!=os.getuid():
    sys.exit("Нужен собственный закрытый файл входных параметров OpenClaw.")
if not dst.is_absolute() or dst.resolve()!=dst or src.resolve()==dst or not dst.parent.is_dir():
    sys.exit("Укажите отдельный абсолютный путь в подготовленном каталоге.")
keys={'OPENCODE_API_KEY','HARNESS_GATEWAY_TOKEN'}
values={}
for line in src.read_text().splitlines():
    key,eq,value=line.partition('=')
    if eq and key in keys:
        if key in values or not value or '\0' in value: sys.exit('Проверьте '+key)
        values[key]=value
if values.keys()!=keys:
    sys.exit("Нужны OPENCODE_API_KEY и HARNESS_GATEWAY_TOKEN.")
with tempfile.NamedTemporaryFile(dir=dst.parent,delete=False) as tmp:
    for key,value in sorted(values.items()):tmp.write((key+'='+value+'\n').encode())
try:
    os.link(tmp.name,dst)
finally:
    os.unlink(tmp.name)
PY
