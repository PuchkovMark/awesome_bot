#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
env_file=${1:-$HOME/.config/awesome-personal/installation.env}
compose=(docker compose --project-directory "$PWD" --env-file "$env_file" -f ops/recovery/compose.openclaw-postgres.yaml -f ops/recovery/compose.owner-work.yaml)
if [[ -n ${OWNER_WORK_TEST_OVERLAY:-} ]]; then compose+=(-f "$OWNER_WORK_TEST_OVERLAY");fi
c(){ "${compose[@]}" "$@"; }
suffix=$(openssl rand -hex 6)
first=owner_check_$suffix
second=owner_check_${suffix}a
temp=$(mktemp -d)
created=()
cleanup(){
  for db in "${created[@]}";do c exec -T postgres dropdb -U postgres --if-exists "$db" >/dev/null;done
  rm -rf -- "$temp"
}
trap cleanup EXIT
roles=$(c exec -T postgres psql -X -At -U postgres -d postgres -c "SELECT has_database_privilege('openclaw_runtime','owner_work','connect'), has_database_privilege('owner_work','openclaw','connect')")
[[ $roles == 'f|f' ]]
check_denied(){
  c exec -T -w /app/awesome-owner-work "$1" node --input-type=module - "$2" "$3" "$4" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import pg from 'pg';
const [user, secret, database] = process.argv.slice(2);
const client = new pg.Client({host:'postgres', database, user, password:readFileSync('/run/secrets/'+secret,'utf8').trim()});
try {
  await assert.rejects(client.connect(), {code:'42501'});
} finally {
  await client.end();
}
JS
}
check_denied openclaw openclaw_runtime pg_runtime_password owner_work
check_denied owner-work owner_work owner_db_password openclaw
for db in "$first" "$second";do
  c exec -T postgres createdb -U postgres -O owner_work "$db";created+=("$db");
done
c exec -T postgres pg_dump -U postgres -d owner_work -n control --schema-only -Fc --no-owner --no-acl > "$temp/schema"
# Для теста нужны только служебные таблицы, без данных рабочей установки.
c exec -T postgres pg_restore -U postgres -d "$first" --role=owner_work --no-owner --no-acl --exit-on-error < "$temp/schema"
c exec -T postgres psql -X -q -U postgres -d "$first" -c 'CREATE SCHEMA work AUTHORIZATION owner_work'
run(){ c run --rm --no-deps -T -e OWNER_DB_NAME="$1" --entrypoint node owner-work --input-type=module - "$2" < ops/openclaw/tests/owner-work.mjs; }
run "$first" --new
c exec -T postgres pg_dump -U postgres -d "$first" -n work -n control -Fc --no-owner --no-acl > "$temp/data"
c exec -T postgres pg_restore -U postgres -d "$second" --role=owner_work --no-owner --no-acl --single-transaction --exit-on-error < "$temp/data"
if [[ ${OWNER_WORK_TEST_RECREATE_RUNNER:-0} == 1 ]]; then
  c up -d --no-deps --no-build --force-recreate --wait owner-runner
fi
run "$second" --restored
