#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
stage=${1:-all}
env_file=${2:-$HOME/.config/awesome-personal/installation.env}
archive=${3:-}
compose=(docker compose --project-directory "$PWD" --env-file "$env_file" -f ops/recovery/compose.openclaw-postgres.yaml)
c() { "${compose[@]}" "$@"; }
gateway=$(c ps --status running -q openclaw)
postgres=$(c ps --status running -q postgres)
if [[ -z $gateway || -z $postgres ]]; then
  echo 'Для проверки запустите выбранную установку OpenClaw и Postgres.' >&2
  exit 1
fi

sql() {
  local database=$1
  shift
  c exec -T postgres sh -ec '
    export PGPASSWORD="$(cat /run/secrets/pg_runtime_password)"
    exec psql -X -h 127.0.0.1 -U openclaw_runtime -Atq -v ON_ERROR_STOP=1 "$@"
  ' sh -d "$database" "$@"
}

test_postgres() {
  c config --quiet
  test "$(sql openclaw -c 'show server_version_num')" = 170012
  test "$(sql openclaw -c 'show server_encoding')" = UTF8
  test "$(sql openclaw -c 'show timezone')" = UTC
  test "$(sql openclaw -c "select count(*) from pg_extension where extname in ('pg_trgm','unaccent')")" = 2
  test "$(sql openclaw -c 'select rolsuper or rolcreatedb or rolcreaterole or rolreplication from pg_roles where rolname=current_user')" = f
  test -z "$(docker port "$postgres")"
  echo 'Postgres: версия, UTC, расширения, права и изоляция проверены.'
}

test_gateway() {
  c exec -T openclaw sh -ec '
    test "$(id -un)" = node
    test ! -e /var/run/docker.sock
    test -z "${VK_TOKEN:-}"
    test "$OPENCLAW_SKIP_CHANNELS" = 1
    for program in git python psql jq; do "$program" --version; done
    openclaw --version | grep -F 2026.12.7
    curl --noproxy "*" -fsS --max-time 8 http://127.0.0.1:18789/readyz | jq -e .ready >/dev/null
    jq -e '\''(.gateway.bind == "loopback") and (.gateway.controlUi.enabled == false)
      and (.browser.enabled == false) and (.tools.elevated.enabled == false) and (.channels == null)
      and (.tools.allow == ["read","write","edit","exec","process"]) and .tools.fs.workspaceOnly
      and (.tools.exec.host == "gateway") and (.tools.exec.mode == "full")
      and (.database.engine == "postgres") and (.memory.search.provider == "none")
      and (.plugins.allow == ["opencode-go"]) and (.skills.allowBundled == [])'\'' "$OPENCLAW_CONFIG_PATH" >/dev/null
  '
  test -z "$(docker port "$gateway")"
  docker inspect "$gateway" | python3 -c '
import json,sys
c=json.load(sys.stdin)[0]
allowed={"/home/node/.openclaw","/workspace","/run/secrets/model_key","/run/secrets/gateway_token","/run/secrets/pg_runtime_password"}
mounts={m["Destination"] for m in c["Mounts"]}
assert {"/home/node/.openclaw","/workspace"} <= mounts <= allowed
assert not c["HostConfig"]["Privileged"] and "ALL" in c["HostConfig"]["CapDrop"]
assert any(option.startswith("no-new-privileges") for option in c["HostConfig"]["SecurityOpt"])'
  local project
  project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$gateway")
  test "$(docker network inspect -f '{{.Internal}}' "${project}_database")" = true
  test "$(docker network inspect -f '{{.Internal}}' "${project}_model")" = false
  echo 'Gateway готов. Права процесса, рабочие инструменты и сети проверены.'
}

dialog_session() {
  local params
  params=$(python3 -c 'import json,sys; print(json.dumps({"sessionKey":sys.argv[1],"limit":30}))' "${HARNESS_TEST_SESSION:-agent:main:main}")
  c exec -T openclaw nice -n 15 openclaw gateway call chat.history --params "$params" --json | python3 -c '
import json,sys
data=json.load(sys.stdin)
if not data.get("sessionId") or not {"user","assistant"} <= {m.get("role") for m in data["messages"]}:
    sys.exit("Откройте выбранную сессию в TUI, задайте вопрос и дождитесь ответа.")
print(data["sessionId"])'
}

# Сравниваем сохранённые сообщения, не выводя переписку владельца.
transcript() {
  sql "$1" -v sid="$session_id" -v ns="$2" <<'SQL'
SELECT DISTINCT ON (message_role) message_role || ':' || md5(concat_ws('|',event_json,encode(event_zstd,'hex')))
  FROM :"ns".transcript_events WHERE session_id=:'sid' AND message_role IN ('user','assistant')
  ORDER BY message_role,seq;
SQL
}

# Актуальную схему хранит SQLite-якорь. После восстановления её имя меняется.
read_anchor='import sqlite3, sys
with sqlite3.connect("file:" + sys.argv[1] + "?mode=ro", uri=True) as db:
    print(db.execute("SELECT schema FROM openclaw_engine_anchor").fetchone()[0])'

test_dialog() {
  session_id=$(dialog_session)
  local live_schema
  live_schema=$(c exec -T openclaw python -c "$read_anchor" /home/node/.openclaw/agents/main/agent/openclaw-agent.sqlite)
  history=$(transcript openclaw "$live_schema")
  grep -q '^user:' <<< "$history" && grep -q '^assistant:' <<< "$history" || {
    echo 'Контрольный диалог отсутствует в Postgres.' >&2; return 1
  }
  c exec -T openclaw sh -ec '
    for value in "git version" "Python 3" "psql (PostgreSQL)" "jq-"; do
      grep -F "$value" /workspace/check-115.txt >/dev/null
    done
  '
  echo 'Gateway открыл сессию. В Postgres есть вопрос и ответ, в рабочей папке есть результаты четырёх команд.'
}

test_restore() {
  if [[ -z $archive ]]; then
    local workspace
    workspace=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/workspace"}}{{.Source}}{{end}}{{end}}' "$gateway")
    archive=$(python3 -c 'from pathlib import Path; import sys
p=sorted((Path(sys.argv[1]).parent/"backups").glob("openclaw-*.tar.gz"))
if p: print(p[-1])' "$workspace")
  fi
  [[ -f $archive ]] || { echo 'Укажите проверенный архив третьим аргументом.' >&2; return 1; }
  if [[ -z ${session_id:-} ]]; then test_dialog; fi
  local target restored_schemas
  target="openclaw_check_$(python3 -c 'import secrets; print(secrets.token_hex(8))')"
  c exec -T postgres createdb -U postgres -O openclaw_runtime "$target"
  # Удаляем только успешно созданную этой проверкой временную БД.
  scratch_database=$target
  trap 'c exec -T postgres dropdb -U postgres --force "$scratch_database"' EXIT
  trap 'exit 130' INT
  trap 'exit 143' TERM
  c exec -T postgres psql -X -U postgres -d "$target" -v ON_ERROR_STOP=1 -qc 'CREATE EXTENSION unaccent; CREATE EXTENSION pg_trgm'
  restored_schemas=$(c exec -T openclaw nice -n 15 ionice -c 3 sh -ec '
    umask 077
    read_anchor=$2
    scratch=$(mktemp -d)
    trap '\''rm -rf -- "$scratch"'\'' EXIT
    live_config=$OPENCLAW_CONFIG_PATH
    export OPENCLAW_STATE_DIR="$scratch/cli" OPENCLAW_CONFIG_PATH="$scratch/cli/openclaw.json"
    export RESTORE_CHECK_DSN="postgresql://openclaw_runtime@postgres:5432/$1?sslmode=disable"
    mkdir "$OPENCLAW_STATE_DIR"
    cat > "$scratch/archive.tar.gz"
    head -c 64 "$scratch/archive.tar.gz" > "$scratch/truncated.tar.gz"
    if openclaw backup verify "$scratch/truncated.tar.gz" >/dev/null 2>&1; then exit 1; fi
    openclaw backup restore "$scratch/archive.tar.gz" --target "$scratch/restored" --postgres-connection-env RESTORE_CHECK_DSN >/dev/null
    set -- "$scratch"/restored/*/payload/posix
    test "$#" = 1
    cmp "$1/workspace/check-115.txt" /workspace/check-115.txt
    config_fields="[.database.engine, .gateway.bind, .agents.defaults.model.primary]"
    test "$(jq -c "$config_fields" "$live_config")" = "$(jq -c "$config_fields" "$1/home/node/.openclaw/openclaw.json")"
    python -c "$read_anchor" "$1/home/node/.openclaw/state/openclaw.sqlite"
    python -c "$read_anchor" "$1/home/node/.openclaw/agents/main/agent/openclaw-agent.sqlite"
  ' sh "$target" "$read_anchor" < "$archive")
  local state_schema agent_schema
  { read -r state_schema; read -r agent_schema; } <<< "$restored_schemas"
  if [[ $history != "$(transcript "$target" "$agent_schema")" ]]; then
    echo 'В архиве нет тех же контрольных реплик выбранной сессии.' >&2; return 1
  fi
  test "$(sql "$target" -v ns="$state_schema" <<< "SELECT to_regclass(format('%I.session_state_heads', :'ns')) IS NOT NULL;")" = t
  echo 'Архив восстановлен во временную БД действующего Postgres. Совпали сообщения и байты файла.'
}

case "$stage" in
  postgres) test_postgres ;;
  gateway) test_gateway ;;
  dialog) test_dialog ;;
  restore) test_restore ;;
  all) test_postgres; test_gateway; test_dialog; test_restore ;;
  *) echo "Проверки: postgres, gateway, dialog, restore, all" >&2; exit 2 ;;
esac
