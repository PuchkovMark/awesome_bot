#!/usr/bin/env bash
set -euo pipefail
umask 077
if [[ $# != 3 || ( $2 != create && $2 != restore ) ]]; then
  echo "Использование: $0 ФАЙЛ_ОКРУЖЕНИЯ create КАТАЛОГ | ФАЙЛ_ОКРУЖЕНИЯ restore АРХИВ" >&2
  exit 2
fi
env_file=$(realpath -e "$1")
action=$2
destination=$(realpath -m "$3")
cd "$(dirname "$0")/../.."
compose=(docker compose --project-directory "$PWD" --env-file "$env_file" -f ops/recovery/compose.openclaw-postgres.yaml)
config_path() {
  "${compose[@]}" config --format json | python3 -c '
import json, sys
mounts = json.load(sys.stdin)["services"][sys.argv[1]]["volumes"]
print(next(m["source"] for m in mounts if m["target"] == sys.argv[2]))
' "$@"
}
workspace=$(realpath -e "$(config_path openclaw /workspace)")
exec 9< "$workspace"
flock -n 9 || { echo 'Для этой установки уже выполняется операция с копией.' >&2; exit 1; }
run=("${compose[@]}" run --rm --no-deps -T)
if [[ ${AWESOME_RESTORE_BUNDLE_ID:-} =~ ^[0-9a-f]{64}$ ]]; then run+=(-e "AWESOME_RESTORE_BUNDLE_ID=$AWESOME_RESTORE_BUNDLE_ID"); fi
run+=(openclaw)
if [[ $action == create ]]; then
  pgdata=$(realpath -m "$(config_path postgres /var/lib/postgresql/data)")
  for root in "$workspace" "$pgdata"; do
    if [[ $destination == "$root" || $destination == "$root/"* ]]; then
      echo 'Выберите каталог резервных копий вне рабочей папки и PGDATA.' >&2; exit 1
    fi
  done
  mkdir -p "$destination"
  partial=$(mktemp "$destination/.openclaw-backup.XXXXXXXX")
  running=$("${compose[@]}" ps --status running --services)
  resume=0
  stop_pg=0
  finish() {
    local status=$?
    trap - EXIT
    rm -f -- "$partial"
    if (( resume )); then "${compose[@]}" up -d --no-recreate --no-deps --wait openclaw >&2 || status=1; fi
    if (( stop_pg )); then "${compose[@]}" stop postgres >&2 || status=1; fi
    exit "$status"
  }
  trap finish EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  if grep -qx openclaw <<<"$running"; then resume=1; "${compose[@]}" stop openclaw >&2; fi
  if ! grep -qx postgres <<<"$running"; then stop_pg=1; fi
  "${compose[@]}" up -d --no-recreate --wait postgres >&2
  "${run[@]}" sh -ec '
    test -s "$OPENCLAW_CONFIG_PATH" || { echo "В установке ещё нет состояния" >&2; exit 1; }
    umask 077
    openclaw backup create --verify --output /tmp/installation.tar.gz >&2
    cat /tmp/installation.tar.gz
  ' > "$partial"
  gzip -t -- "$partial"
  archive="$destination/openclaw-$(date -u +%Y%m%dT%H%M%SZ)-${partial##*.}.tar.gz"
  ln -- "$partial" "$archive"
  echo "$archive"
else
  test -s "$destination" || { echo 'Архив пуст или отсутствует.' >&2; exit 1; }
  running=$("${compose[@]}" ps --status running --services)
  if grep -qx openclaw <<<"$running" || [[ -n $(find "$workspace" -mindepth 1 -maxdepth 1 -print -quit) ]]; then
    echo 'Восстановление требует остановленного Gateway и пустой рабочей папки новой установки.' >&2; exit 1
  fi
  "${compose[@]}" up -d --wait postgres
  namespaces=$("${compose[@]}" exec -T postgres psql -X -U postgres -d openclaw -Atqc \
    "SELECT (SELECT count(*) FROM pg_namespace WHERE nspname NOT IN ('public','information_schema') AND nspname NOT LIKE 'pg\\_%')
          + (SELECT count(*) FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','v','m','S','f'))")
  [[ $namespaces == 0 ]] || { echo 'В целевой БД уже есть пользовательские схемы или данные.' >&2; exit 1; }
  "${run[@]}" sh -ec '
    umask 077
    state=$OPENCLAW_STATE_DIR
    # Официальный образ заполняет даже новый том пустой директорией workspace.
    test -z "$(find "$state" -mindepth 1 ! \( -path "$state/workspace" -type d \) \
      ! \( -path "$state/.restore-in-progress" -type f \) -print -quit)" || {
      echo "Для восстановления нужен пустой том состояния." >&2; exit 1
    }
    touch "$state/.restore-in-progress"
    scratch=$(mktemp -d)
    export OPENCLAW_STATE_DIR="$scratch/cli" OPENCLAW_CONFIG_PATH="$scratch/cli/openclaw.json"
    mkdir "$OPENCLAW_STATE_DIR"
    cat > "$scratch/archive.tar.gz"
    openclaw backup restore "$scratch/archive.tar.gz" --target "$scratch/import" --postgres-connection-env OPENCLAW_DATABASE_DSN
    set -- "$scratch"/import/*/payload/posix
    test "$#" = 1 && test -f "$1/home/node/.openclaw/openclaw.json" && test -d "$1/workspace" || {
      echo "В архиве нет состояния и рабочей папки этой сборки." >&2; exit 1
    }
    cp -a "$1/workspace/." /workspace/
    cp -a "$1/home/node/.openclaw/." "$state/"
    if [ -n "${AWESOME_RESTORE_BUNDLE_ID:-}" ]; then
      printf "%s\n" "$AWESOME_RESTORE_BUNDLE_ID" > "$state/.owner-restore-pending"
    else
      rm "$state/.restore-in-progress"
    fi
  ' < "$destination"
  if [[ ${AWESOME_BACKUP_DEFER_START:-0} != 1 ]]; then "${compose[@]}" up -d --wait openclaw; fi
fi
