#!/usr/bin/env bash
# Compose не поддерживает источники environment для secrets при read_only: true.
set -euo pipefail
umask 077
[[ $# == 1 ]] || { echo 'prepare-secrets.sh ФАЙЛ_УСТАНОВКИ' >&2; exit 2; }
cd "$(dirname "$0")/../.."
docker compose --project-directory "$PWD" --env-file "$1" -f ops/recovery/compose.yaml config --environment | python3 -c '
from pathlib import Path
import os, sys, tempfile
env=dict(line.rstrip("\n").split("=",1) for line in sys.stdin if line.startswith(("HARNESS_DATA_DIR=","HARNESS_GATEWAY_TOKEN=","OPENCODE_API_KEY=")))
root=Path(env["HARNESS_DATA_DIR"])/"secrets"
if not root.is_absolute() or root.is_symlink() or not all(env.get(k) for k in ["HARNESS_GATEWAY_TOKEN","OPENCODE_API_KEY"]):
    sys.exit("Проверьте каталог и секреты личной установки.")
root.mkdir(exist_ok=True,mode=0o700)
root.chmod(0o700)
for key,name in [("HARNESS_GATEWAY_TOKEN","gateway_token"),("OPENCODE_API_KEY","model_key")]:
    with tempfile.NamedTemporaryFile(dir=root,delete=False) as tmp:
        tmp.write(env[key].encode())
    os.replace(tmp.name,root/name)
'
