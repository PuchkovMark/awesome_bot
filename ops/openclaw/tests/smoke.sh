#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
file=${1:-.env}
c(){ docker compose --env-file "$file" -f compose.yaml "$@"; }
test "$(c config --services | sort | paste -sd " ")" = "cabinet gateway openclaw penek"
id=$(c ps --status running -q openclaw)
test -n "$id"
docker inspect "$id" | python3 -c '
import json,sys
obj=json.load(sys.stdin)[0]
assert obj["State"]["Health"]["Status"]=="healthy"
assert not obj["HostConfig"]["Privileged"] and obj["HostConfig"]["ReadonlyRootfs"]
assert not any("PGPASSWORD=" in v or "OPENCLAW_DATABASE_DSN=" in v or "AWESOME_OWNER_WORK=" in v for v in obj["Config"]["Env"])
mounts={m["Destination"]:m for m in obj["Mounts"]}
assert not mounts["/run/awesome-owner-live"]["RW"]
assert not any("docker.sock" in m or "pg_runtime" in m for m in mounts)
'
c exec -T openclaw sh -ec '
  test ! -w "$OPENCLAW_CONFIG_PATH" && test ! -f /run/secrets/pg_runtime_password
  node /app/verify-config.mjs
  openclaw sessions --json >/dev/null
'
echo 'Gateway готов. Конфигурация защищена. Хранилище SQLite доступно.'
