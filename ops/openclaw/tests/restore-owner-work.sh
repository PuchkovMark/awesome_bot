#!/usr/bin/env bash
set -euo pipefail
umask 077
[[ $# == 2 && -f "$1" && -s "$2" ]]
env_file=$(realpath -e "$1")
archive=$(realpath -e "$2")
cd "$(dirname "$0")/../../.."
compose=(docker compose --project-directory "$PWD" --env-file "$env_file" -f ops/recovery/compose.openclaw-postgres.yaml -f ops/recovery/compose.owner-work.yaml)
c(){ "${compose[@]}" "$@"; }
temp=$(mktemp -d)
suffix=$(openssl rand -hex 7)
role="check_restore_$suffix"
gateway="gateway_check_$suffix"
work="owner_check_$suffix"
CHECK_PASSWORD=$(openssl rand -hex 30); export CHECK_PASSWORD
created=()
owns_role=0
cleanup(){
  for db in "${created[@]}";do c exec -T postgres dropdb -U postgres --if-exists "$db" >/dev/null;done
  if ((owns_role));then c exec -T postgres dropuser -U postgres "$role" >/dev/null;fi
  rm -rf -- "$temp"
}
trap cleanup EXIT
python3 ops/openclaw/owner-work/bundle.py extract "$archive" "$temp"
c exec -T -e CHECK_PASSWORD postgres psql -Xq -U postgres -v ON_ERROR_STOP=1 -v role="$role" <<'SQL'
\getenv pass CHECK_PASSWORD
CREATE ROLE :"role" LOGIN PASSWORD :'pass';
SQL
owns_role=1
for db in "$gateway" "$work";do c exec -T postgres createdb -U postgres -O "$role" "$db";created+=("$db");done
c exec -T postgres psql -Xq -U postgres -d "$gateway" -v ON_ERROR_STOP=1 -c 'CREATE EXTENSION unaccent; CREATE EXTENSION pg_trgm;'
cid=$(c ps -q postgres)
network=$(docker inspect "$cid" | python3 -c 'import json,sys; n=json.load(sys.stdin)[0]["NetworkSettings"]["Networks"];print(next(x for x in n if x.endswith("_database")))')
image=$(docker inspect --format '{{.Image}}' "$(c ps -q openclaw)")
export PGPASSWORD="$CHECK_PASSWORD" CHECK_DSN="postgresql://$role@postgres:5432/$gateway?sslmode=disable"
docker run --rm -i --network "$network" --cap-drop ALL --security-opt no-new-privileges --entrypoint sh -e PGPASSWORD -e CHECK_DSN "$image" -ec '
  base=$(mktemp -d)
  export OPENCLAW_STATE_DIR="$base/cli" OPENCLAW_CONFIG_PATH="$base/cli/openclaw.json"
  mkdir -p "$OPENCLAW_STATE_DIR"; cat > "$base/archive.tar.gz"
  node /app/openclaw.mjs backup restore "$base/archive.tar.gz" --target "$base/import" --postgres-connection-env CHECK_DSN >/dev/null
  set -- "$base"/import/*/payload/posix
  test "$#" = 1 && test -f "$1/home/node/.openclaw/openclaw.json" && test -d "$1/workspace"

' < "$temp/gateway.tar.gz"
tables=$(c exec -T postgres psql -XAt -U postgres -d "$gateway" -c "SELECT count(*) FROM information_schema.tables WHERE table_type='BASE TABLE' AND table_schema NOT IN ('pg_catalog','information_schema')")
((tables>0))
c exec -T postgres pg_restore -U postgres --role="$role" -d "$work" --no-owner --no-acl --single-transaction --exit-on-error < "$temp/owner.dump"
c exec -T postgres psql -XqAt -U postgres -d "$work" -v ON_ERROR_STOP=1 -c 'SELECT count(*) FROM control.requests; SELECT count(*) FROM control.servers' >/dev/null
echo 'Временные копии обеих БД, конфигурация и рабочая папка восстановлены. Рабочий Gateway остался единственным.'
