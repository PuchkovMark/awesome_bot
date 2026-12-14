#!/usr/bin/env bash
# Только новый тестовый проект. Нет рабочих томов, сокетов и ключей.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
stage=${1:-all}
case $stage in inspect|profiles|backup|restore|port|upgrade|all) ;; *)exit 2;; esac
if [[ $stage == backup || $stage == restore ]]; then
  PYTHONDONTWRITEBYTECODE=1 python3 ops/openclaw/tests/sqlite-recovery.py
  exec bash ops/stack/tests/profile.sh
fi
export PYTHONDONTWRITEBYTECODE=1
export COMPOSE_PROJECT_NAME="sqlite-lab-$(openssl rand -hex 6)"
export HARNESS_DATA_DIR=$(mktemp -d)
export OPENCODE_API_KEY=offline HARNESS_GATEWAY_TOKEN=$(openssl rand -hex 32) LLM_MODEL=deepseek-v4.1-flash
unset COMPOSE_FILE HARNESS_OWNER_DB_PASSWORD HARNESS_PG_RUNTIME_PASSWORD HARNESS_PG_ADMIN_PASSWORD BOT_SERVICE_DIR
base=$HARNESS_DATA_DIR
ops=ops/openclaw
envfile="$base/lab.env"
printf 'HARNESS_DATA_DIR=%s\n' "$base" > "$envfile"
cat > "$base/offline.yaml" <<'YAML'
services:
  openclaw:
    restart: "no"
    networks: !reset []
    network_mode: none
YAML
c(){ docker compose --project-directory "$PWD" --env-file "$envfile" -f ops/recovery/compose.yaml -f "$base/offline.yaml" "$@"; }
finish(){
  local rc=$?
  trap - EXIT
  c down --timeout 30 >/dev/null 2>&1 || rc=1
  python3 -c 'import sys,shutil;shutil.rmtree(sys.argv[1])' "$base"
  exit "$rc"
}
trap finish EXIT
if [[ $stage == inspect || $stage == all ]];then
  python3 "$ops/tests/storage-layout.py"
  [[ $stage != inspect ]]||exit 0
fi
if [[ $stage == port || $stage == all ]];then
  python3 "$ops/tests/sqlite-compare.py"
  if [[ -n ${SQLITE_LAB_ARCHIVE:-} ]];then
    "$ops/migration/port.sh" "$SQLITE_LAB_ARCHIVE" "$base/ported"
    python3 "$ops/migration/layout.py" "$base/ported" sqlite
  elif [[ $stage == port ]];then
    echo 'Для полного прогона укажите SQLITE_LAB_ARCHIVE со старой копией.' >&2
    exit 2
  fi
  [[ $stage != port ]]||exit 0
fi
test "$(c config --services)" = openclaw
node --test "$ops/tests/sqlite-config.mjs"
node "$ops/prepare-config.mjs" "$base/sqlite" --fresh
"ops/recovery/prepare-secrets.sh" "$envfile"
c up --no-build --wait --wait-timeout 110 -d openclaw
c exec -T openclaw sh -ec 'test ! -e /run/secrets/pg_runtime_password; test ! -w "$OPENCLAW_CONFIG_PATH"; test ! -S /run/docker.sock; test ! -S /run/awesome-bot-service/service.sock; printf "Проверка" > /workspace/test'
c stop openclaw
python3 "$ops/migration/layout.py" "$base/sqlite" sqlite
if [[ $stage == profiles ]];then exit 0;fi
python3 "$ops/tests/sqlite-recovery.py"
archive=$("ops/recovery/backup-sqlite.sh" "$envfile" create "$base/backups")
mv "$base/sqlite" "$base/original"
"ops/recovery/backup-sqlite.sh" "$envfile" restore "$archive"
if "ops/recovery/backup-sqlite.sh" "$envfile" restore "$archive" 2>/dev/null;then exit 1;fi
cmp "$base/sqlite/workspace/test" "$base/original/workspace/test"
c up --no-build --wait --wait-timeout 110 --force-recreate -d openclaw
c exec -T openclaw sh -ec 'test "$(cat /workspace/test)" = Проверка; test ! -e /run/secrets/pg_admin_password; openclaw sessions --json >/dev/null'
echo 'Проверено восстановление SQLite без PostgreSQL'
