#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lab.sh"
install -d "$deployment/ops/stack" "$deployment/ops/openclaw/migration"
cp "$root"/ops/stack/{volumes,openclaw-backup}.py ops/stack/
cp "$root"/ops/openclaw/{backup,prepare-secrets}.sh ops/openclaw/
cp "$root"/ops/openclaw/migration/{volume-profile,layout,recovery}.py ops/openclaw/migration/
bash ops/openclaw/prepare-secrets.sh "$work/keys/openclaw" "$work/derived"
cmp "$work/keys/openclaw" "$work/derived"
# Единственный набор параметров. Здесь нет входных данных кабинета, бота и шлюза.
printf 'COMPOSE_PROJECT_NAME=%s\nOPENCLAW_SETTINGS_FILE=%s\nLLM_MODEL=synthetic\n' "$project" "$work/derived" > "$config"
python3 -B - "$root" "$work" <<'PY'
import sys,runpy
from pathlib import Path
root,work=map(Path,sys.argv[1:])
sandbox=runpy.run_path(str(root/'ops/openclaw/tests/storage-layout.py'))
from recovery import create
sandbox['base'](work/'profile')
(work/'profile/workspace/private.txt').write_text('личные данные 182')
create(work/'profile',work/'archive.tar.gz')
PY
bash ops/openclaw/backup.sh "$config" restore "$work/archive.tar.gz"
if bash ops/openclaw/backup.sh "$config" restore "$work/archive.tar.gz" >/dev/null 2>&1; then exit 1; fi
since=$(date -u +%s.%N)
archive=$(bash ops/openclaw/backup.sh "$config" create "$work/snapshots")
events=$(docker events --since "$since" --until "$(date -u +%s.%N)" --filter type=container \
  --filter "label=com.docker.compose.project=$project" --filter event=stop --filter event=start \
  --format '{{index .Actor.Attributes "com.docker.compose.service"}} {{.Action}}')
[[ -z $events ]] # Состояние остановленного профиля и соседей не менялось.
python3 -B - "$archive" <<'PY'
import tarfile,sys
with tarfile.open(sys.argv[1]) as archive:
    assert archive.extractfile('workspace/private.txt').read().decode()=='личные данные 182'
PY
echo 'Проверены восстановление, запрет замены, копия личного профиля и раздельные реквизиты.'
