#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 3 ]] || { echo 'Использование: backup.sh ФАЙЛ_ОКРУЖЕНИЯ create КАТАЛОГ | restore АРХИВ' >&2; exit 2; }
env_file=$(realpath -e "$1")
action=$2
dest=$(realpath -m "$3")
bot_env=${AWESOME_BACKUP_BOT_ENV:-}
if [[ -n $bot_env ]]; then bot_env=$(realpath -e "$bot_env"); fi
cd "$(dirname "$0")/../.."
core=ops/openclaw/backup-core.sh
bundle=ops/openclaw/owner-work/bundle.py
if ! grep -Eq '^HARNESS_OWNER_DB_PASSWORD=.+' "$env_file"; then
  if [[ $action == restore && $(python3 "$bundle" detect "$dest" .) == owner ]]; then
    echo 'Для этого архива сначала подготовьте рабочую БД через enable-owner-work.py.' >&2; exit 1
  fi
  exec "$core" "$env_file" "$action" "$dest"
fi
compose=(docker compose --project-directory "$PWD" --env-file "$env_file")
if [[ -n $bot_env ]]; then compose+=(--env-file "$bot_env"); fi
compose+=(-f ops/recovery/compose.openclaw-postgres.yaml)
if [[ -n $bot_env ]]; then
  compose+=(-f ops/recovery/compose.bot.yaml -f ops/recovery/compose.bot.service.yaml -f ops/recovery/compose.bot.operator.yaml)
fi
compose+=(-f ops/recovery/compose.owner-work.yaml)
c(){ "${compose[@]}" "$@"; }
temp=$(mktemp -d)
partial=
resume_gateway=0
resume_owner=0
stop_pg=0
finish(){
  local status=$?
  trap - EXIT
  if ((resume_owner)); then c up -d --no-deps --no-recreate owner-work >&2 || status=1; fi
  if ((resume_gateway)); then c up -d --no-deps --no-recreate --wait openclaw >&2 || status=1; fi
  if ((stop_pg)); then c stop postgres >&2 || status=1; fi
  [[ -z $partial ]] || rm -f -- "$partial"
  rm -rf -- "$temp"
  exit "$status"
}
trap finish EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
exec 8< "$env_file"
flock -n 8 || { echo 'Рабочая копия уже занята.' >&2; exit 1; }
running=$(c ps --services --status running)
if [[ $action == create ]]; then
  data_dir=$(c config --format json | python3 -c 'import sys,json;from pathlib import Path; print(next(Path(v["source"]).parent for v in json.load(sys.stdin)["services"]["postgres"]["volumes"] if v["target"]=="/var/lib/postgresql/data"))')
  for d in "$data_dir/workspace" "$data_dir/postgres" "$data_dir/owner-operator"; do
    [[ $dest != "$d" && $dest != "$d/"* ]] || { echo 'Архив должен находиться вне рабочих каталогов.' >&2; exit 1; }
  done
  if grep -qx openclaw <<<"$running"; then resume_gateway=1; c stop openclaw >&2; fi
  if grep -qx owner-work <<<"$running"; then resume_owner=1; c stop owner-work >&2; fi
  if ! grep -qx postgres <<<"$running"; then stop_pg=1; c up -d --wait postgres >&2; fi
  gateway=$("$core" "$env_file" create "$temp")
  mv -- "$gateway" "$temp/gateway.tar.gz"
  c exec -T postgres pg_dump -U postgres -d owner_work -Fc --no-owner --no-acl --schema=work --schema=control > "$temp/owner.dump"
  c exec -T postgres pg_restore -l < "$temp/owner.dump" >/dev/null
  c run --rm -T --no-deps --entrypoint cat owner-config /run/awesome-owner-config/openclaw.json > "$temp/openclaw.json"
  mkdir -p -- "$dest"
  partial=$(mktemp "$dest/.awesome-installation.XXXXXXXX")
  python3 "$bundle" create "$partial" "$temp"
  mkdir "$temp/verify"; python3 "$bundle" extract "$partial" "$temp/verify"
  archive="$dest/openclaw-$(date -u +%Y%m%dT%H%M%SZ)-${partial##*.}.tar.gz"
  ln "$partial" "$archive"
  echo "$archive"
elif [[ $action == restore ]]; then
  kind=$(python3 "$bundle" detect "$dest" "$temp")
  source_archive=$dest
  if [[ $kind == owner ]]; then python3 "$bundle" extract "$dest" "$temp";source_archive="$temp/gateway.tar.gz";fi
  if grep -Eq '^(openclaw|owner-work)$' <<<"$running"; then echo 'Восстановление требует остановленной пустой установки.' >&2;exit 1;fi
  c up -d --wait postgres >&2
  c run --rm --no-deps -T owner-db-init >&2
  populated=$(c exec -T postgres psql -X -Atq -U postgres -d owner_work -c "SELECT (SELECT count(*) FROM pg_class WHERE relnamespace='work'::regnamespace) + (SELECT count(*) FROM control.servers) + (SELECT count(*) FROM control.requests)")
  bundle_id=$(sha256sum -- "$dest" | cut -d " " -f 1)
  pending=$(c run --rm --no-deps -T --entrypoint sh owner-config -ec 'p=/home/node/.openclaw; if test -f "$p/.restore-in-progress" && test -f "$p/.owner-restore-pending"; then cat "$p/.owner-restore-pending"; fi')
  [[ -z $pending || $pending == "$bundle_id" ]] || { echo 'Начат импорт другого архива.' >&2;exit 1; }
  [[ $populated == 0 || $pending == "$bundle_id" ]] || { echo 'В рабочей БД уже есть данные.' >&2;exit 1; }
  if [[ -z $pending ]]; then
    AWESOME_BACKUP_DEFER_START=1 AWESOME_RESTORE_BUNDLE_ID="$bundle_id" "$core" "$env_file" restore "$source_archive"
  fi
  c run --rm --no-deps -T --entrypoint sh owner-work -ec 'touch /run/awesome-owner-operator/.restore-in-progress'
  if [[ $kind == owner ]]; then
    c exec -T postgres pg_restore -U postgres --role=owner_work -d owner_work --exit-on-error --single-transaction --no-acl --no-owner --clean --if-exists < "$temp/owner.dump"
    c run --rm --no-deps -T --entrypoint sh owner-config -ec 'umask 077; cat > /run/awesome-owner-config/restore.new && mv /run/awesome-owner-config/restore.new /run/awesome-owner-config/openclaw.json' < "$temp/openclaw.json"
  fi
  c run --rm --no-deps -T --entrypoint sh owner-config -ec 'p=/home/node/.openclaw; rm -f "$p/.restore-in-progress" "$p/.owner-restore-pending"'
  c run --rm --no-deps -T --entrypoint sh owner-work -ec 'rm -f /run/awesome-owner-operator/.restore-in-progress'
  c up -d --wait openclaw
else
  echo 'Доступны create и restore.' >&2;exit 2
fi
