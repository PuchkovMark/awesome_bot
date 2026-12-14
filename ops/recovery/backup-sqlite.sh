#!/usr/bin/env bash
# Основной профиль. Прежний комплект обслуживается явно через backup-postgres.sh.
set -euo pipefail
umask 077
[[ $# == 3 && ( $2 == create || $2 == restore ) ]] || { echo 'backup.sh ENV create КАТАЛОГ | ENV restore АРХИВ' >&2; exit 2; }
env_file=$(realpath -e "$1")
action=$2
target=$(realpath -m "$3")
cd "$(dirname "$0")/../.."
compose=(docker compose --project-directory "$PWD" --env-file "$env_file" -f ops/recovery/compose.yaml)
root=$("${compose[@]}" config --format json | python3 -c '
import json,sys
from pathlib import Path
print(next(Path(m["source"]).parent for m in json.load(sys.stdin)["services"]["openclaw"]["volumes"] if m["target"]=="/workspace"))
')
[[ -d $(dirname "$root") && ! -L $root && $target != "$root" && $target != "$root/"* ]] || { echo 'Проверьте каталог.' >&2; exit 1; }
exec 9< "$(dirname "$root")"
flock -n 9 || { echo 'Операция уже выполняется.' >&2; exit 1; }
tool=ops/openclaw/migration/recovery.py
gateway=$("${compose[@]}" ps --status running -q openclaw)
if [[ $action == restore ]];then
  [[ ! -e $root && -z $gateway ]] || { echo 'Нужна пустая остановленная установка.' >&2; exit 1; }
  gzip -t "$target"
  python3 "$tool" restore "$target" "$root"
  exit
fi
[[ -f "$root/live/layout.json" ]] || { echo 'Нет установки SQLite. Для старой копии используйте backup-postgres.sh.' >&2; exit 1; }
mkdir -p -- "$target"
stage=$(mktemp -d "$target/.snapshot.XXXXXXXX")
resume=
cleanup(){
  local code=$?
  trap - EXIT
  if [[ -n $resume ]]; then docker start "$resume" >/dev/null || code=1; fi
  python3 -c 'import sys,shutil;shutil.rmtree(sys.argv[1])' "$stage"
  exit "$code"
}
trap cleanup EXIT
if [[ -n $gateway ]];then
  [[ $(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/workspace"}}{{.Source}}{{end}}{{end}}' "$gateway") == "$root/workspace" ]] || { echo 'Другой рабочий профиль.' >&2; exit 1; }
  resume=$gateway
  docker stop -t 65 "$gateway" >/dev/null
fi
python3 "$tool" create "$root" "$stage/archive.tar.gz"
gzip -t "$stage/archive.tar.gz"
python3 "$tool" restore "$stage/archive.tar.gz" "$stage/check"
archive="$target/sqlite-$(date -u +%Y%m%dT%H%M%SZ)-${stage##*.}.tar.gz"
ln "$stage/archive.tar.gz" "$archive"
echo "$archive"
