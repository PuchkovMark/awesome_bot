#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
stage=${1:?Укажите проверку}
if [[ $stage == all ]]; then
  for part in postgres gateway dialog restore; do bash "$0" "$part"; done
  exit
fi
project="harness115-$(date +%s)-$$"
test_root=$(mktemp -d)
export HARNESS_DATA_DIR="$test_root/data"
export HARNESS_PG_ADMIN_PASSWORD="test-admin-$project"
export HARNESS_PG_RUNTIME_PASSWORD="test-runtime-$project"
export HARNESS_GATEWAY_TOKEN="test-gateway-$project"
export OPENCODE_API_KEY="test-model-$project"
export LLM_MODEL=deepseek-v4.1-flash
pg_image=postgres:17.12-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7
compose=(docker compose --env-file /dev/null --project-name "$project" -f compose.yaml)
mkdir -p "$HARNESS_DATA_DIR/workspace"
cleanup() {
  "${compose[@]}" down --volumes --remove-orphans >/dev/null
  if [[ -n ${source_data:-} ]]; then
    HARNESS_DATA_DIR="$source_data" docker compose --env-file /dev/null -p "$project" \
      -f compose.yaml -f ops/openclaw/tests/compose.test.yaml down --volumes --remove-orphans >/dev/null
  fi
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
test_gateway() {
  "${compose[@]}" up -d --build --wait --wait-timeout 240
  local gateway
  gateway=$("${compose[@]}" ps -q openclaw)
  docker exec "$gateway" sh -ec '
    test "$(id -un)" = node
    test ! -e /var/run/docker.sock
    test -z "${VK_TOKEN:-}"
    test "$OPENCLAW_SKIP_CHANNELS" = 1
    for program in git python psql jq; do "$program" --version; done
    openclaw --version | grep -F 2026.12.7
    openclaw tui --help >/dev/null
    jq -e '\''(.gateway.bind == "loopback") and (.gateway.controlUi.enabled == false)
      and (.browser.enabled == false) and (.tools.elevated.enabled == false) and (.channels == null)
      and (.tools.allow == ["read","write","edit","exec","process"]) and .tools.fs.workspaceOnly
      and (.tools.exec.host == "gateway") and (.tools.exec.mode == "full")
      and (.plugins.allow == ["opencode-go"]) and (.skills.allowBundled == [])'\'' "$OPENCLAW_CONFIG_PATH"
    openclaw health --json >/dev/null
  '
  test -z "$(docker port "$gateway")"
  docker inspect "$gateway" | python3 -c '
import json,sys
c=json.load(sys.stdin)[0]
allowed={"/home/node/.openclaw","/workspace","/run/secrets/model_key","/run/secrets/gateway_token","/run/secrets/pg_runtime_password"}
mounts = {m["Destination"] for m in c["Mounts"]}
assert {"/home/node/.openclaw","/workspace"} <= mounts <= allowed
assert not c["HostConfig"]["Privileged"] and "ALL" in c["HostConfig"]["CapDrop"]
assert any(option.startswith("no-new-privileges") for option in c["HostConfig"]["SecurityOpt"])'
  test "$(docker network inspect -f '{{.Internal}}' "${project}_database")" = true
  test "$(docker network inspect -f '{{.Internal}}' "${project}_model")" = false
  "${compose[@]}" stop openclaw postgres
  if "${compose[@]}" run --rm -T --no-deps openclaw openclaw gateway >"$test_root/unavailable" 2>&1; then
    echo 'Gateway запустился с отключённой БД' >&2; return 1
  fi
  grep -F 'База OpenClaw недоступна' "$test_root/unavailable" >/dev/null
  "${compose[@]}" up -d --wait --wait-timeout 240
  if rg --hidden -F -l "$OPENCODE_API_KEY" . --glob '!.git' --glob '!node_modules' --glob '!dist' >/dev/null ||
      "${compose[@]}" logs --no-color | grep -F "$OPENCODE_API_KEY" >/dev/null; then
    echo 'Тестовый ключ попал в репозиторий или журнал' >&2; return 1
  fi
  # Docker save отдаёт слои образа. Одновременно проверяем историю и конфигурацию образа.
  docker image save awesome-personal-openclaw:2026.12.7 |
    python3 "$(dirname "$0")/scan-layers.py"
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
source "$(dirname "$0")/dialog.sh"
case "$stage" in
  postgres) test_postgres ;;
  gateway) test_gateway ;;
  dialog) prepare_fixture; test_dialog ;;
  restore) prepare_fixture; test_restore ;;
  *) echo "Неизвестная проверка: $stage" >&2; exit 2 ;;
esac
