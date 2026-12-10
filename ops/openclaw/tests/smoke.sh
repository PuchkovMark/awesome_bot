#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
stage=${1:?Укажите проверку}
project="harness115-$(date +%s)-$$"
test_root=$(mktemp -d)
export HARNESS_DATA_DIR="$test_root/data"
export HARNESS_PG_ADMIN_PASSWORD="test-admin-$project"
export HARNESS_PG_RUNTIME_PASSWORD="test-runtime-$project"
pg_image=postgres:17.12-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7
compose=(docker compose --env-file /dev/null --project-name "$project" -f compose.yaml)
mkdir -p "$HARNESS_DATA_DIR"
cleanup() {
  "${compose[@]}" down --volumes --remove-orphans >/dev/null
  docker run --rm --network none -v "$test_root:/smoke" --entrypoint sh "$pg_image" -c 'rm -rf /smoke/data'
  rm -rf "$test_root"
}
trap cleanup EXIT
sql() {
  "${compose[@]}" exec -T postgres sh -ec '
    export PGPASSWORD="$(cat /run/secrets/pg_runtime_password)"
    exec psql -X -h 127.0.0.1 -U openclaw_runtime -d openclaw -Atq -v ON_ERROR_STOP=1 -c "$1"
  ' sh "$1"
}
test_postgres() {
  "${compose[@]}" config --quiet
  "${compose[@]}" up -d --wait postgres
  test "$(sql 'show server_version_num')" = 170012
  test "$(sql 'show server_encoding')" = UTF8
  test "$(sql "select count(*) from pg_extension where extname in ('pg_trgm','unaccent')")" = 2
  test "$(sql "select rolsuper or rolcreatedb or rolcreaterole or rolreplication from pg_roles where rolname=current_user")" = f
  sql 'create schema probe; create table probe.item(id int); insert into probe.item values (115)'
  # Прерывание подготовки после создания БД. Повтор должен вернуть нужные права и сохранить запись.
  "${compose[@]}" exec -T -u postgres postgres psql -X -d openclaw -c 'revoke create on database openclaw from openclaw_runtime'
  "${compose[@]}" exec -T -u postgres postgres /docker-entrypoint-initdb.d/10-openclaw.sh
  sql 'create schema retry_probe'
  "${compose[@]}" up -d --wait --force-recreate postgres
  test "$(sql 'select id from probe.item')" = 115
  test -z "$(docker port "$("${compose[@]}" ps -q postgres)")"
}
case "$stage" in
  postgres) test_postgres ;;
  *) echo "Неизвестная проверка: $stage" >&2; exit 2 ;;
esac
