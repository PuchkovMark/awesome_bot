# Вызывается из smoke.sh с временными каталогами и своим проектом Compose.
prepare_fixture() {
  export HARNESS_TEST_CONFIG="$test_root/config.json"
  python3 - "$HARNESS_TEST_CONFIG" <<'PY'
import json,sys
from pathlib import Path
cfg=json.loads(Path("ops/openclaw/openclaw.json").read_text())
cfg["agents"]["defaults"]["model"]["primary"]="fixture/fixture-model"
cfg["models"]={"providers":{"fixture":{
    "api":"openai-completions", "baseUrl":"http://provider:8080/v1", "apiKey":"local-test",
    "models":[{"id":"fixture-model","name":"Fixture","contextWindow":65536,"maxTokens":4096}]
}}}
Path(sys.argv[1]).write_text(json.dumps(cfg))
PY
  chmod 644 "$HARNESS_TEST_CONFIG"
  compose+=(-f ops/openclaw/tests/compose.test.yaml)
}

turn() {
  "${compose[@]}" exec -T openclaw openclaw agent --session-key agent:main:criteria-115 \
    --message "$1" --thinking off --timeout 120 --json >"$test_root/last-turn.json"
  if ! grep -F -- "$2" "$test_root/last-turn.json" >/dev/null; then
    python3 -c 'import json,sys; print(json.load(sys.stdin)["result"]["payloads"])' < "$test_root/last-turn.json" >&2
    return 1
  fi
}

first_dialog() {
  "${compose[@]}" up -d --build --wait --wait-timeout 240
  marker="H115-$(node -p 'require("node:crypto").randomBytes(8).toString("hex")')"
  turn "Запиши результаты четырёх утилит и метку $marker, затем прочитай файл." "Файл проверен. $marker"
  "${compose[@]}" exec -T openclaw sh -ec '
    f=$OPENCLAW_CONFIG_PATH
    jq ".agents.defaults.timeoutSeconds = 211" "$f" > "$f.tmp"
    chmod 600 "$f.tmp" && mv "$f.tmp" "$f"
  '
  local schema
  schema=$(sql "select quote_ident(schemaname) from pg_tables where tablename='transcript_events' and schemaname like 'openclaw_agent_%'")
  test "$(sql "select exists(select 1 from $schema.transcript_events where event_json::text like '%$marker%')")" = t
  local tool
  for tool in 'git version' 'Python 3' 'psql (PostgreSQL)' 'jq-' "$marker"; do
    grep -F "$tool" "$HARNESS_DATA_DIR/workspace/probe.txt" >/dev/null
  done
  file_hash=$(sha256sum < "$HARNESS_DATA_DIR/workspace/probe.txt")
  "${compose[@]}" exec -T openclaw openclaw doctor --non-interactive >"$test_root/doctor.txt"
  grep -F 'namespace=openclaw_state_' "$test_root/doctor.txt" >/dev/null
  grep -F 'namespace=openclaw_agent_' "$test_root/doctor.txt" >/dev/null
}

check_continuity() {
  turn 'Какая метка была в предыдущем сообщении?' "Метка из предыдущего сообщения $marker"
  test "$file_hash" = "$(sha256sum < "$HARNESS_DATA_DIR/workspace/probe.txt")"
  "${compose[@]}" exec -T openclaw jq -e '.agents.defaults.timeoutSeconds == 211 and .agents.defaults.model.primary == "fixture/fixture-model"' /home/node/.openclaw/openclaw.json >/dev/null
}

test_dialog() {
  first_dialog
  local service
  for service in openclaw postgres; do
    "${compose[@]}" up -d --no-deps --wait --wait-timeout 240 --force-recreate "$service"
    check_continuity
  done
  "${compose[@]}" down
  "${compose[@]}" up -d --build --wait --wait-timeout 240
  check_continuity
  "${compose[@]}" exec -T openclaw openclaw --version | grep -F 2026.12.7
  test "$(sql 'show server_version_num')" = 170012
}

test_restore() {
  first_dialog
  export COMPOSE_FILE="$PWD/compose.yaml:$PWD/ops/openclaw/tests/compose.test.yaml"
  export COMPOSE_PROJECT_NAME="$project"
  local backup=("$PWD/ops/openclaw/backup.sh" /dev/null) archive old_hash gateway started
  archive=$("${backup[@]}" create "$test_root/backups")
  python3 - "$archive" <<'PY'
import os, sys, tarfile
keys = [os.environ[name].encode() for name in (
    "OPENCODE_API_KEY", "HARNESS_GATEWAY_TOKEN", "HARNESS_PG_ADMIN_PASSWORD", "HARNESS_PG_RUNTIME_PASSWORD"
)]
with tarfile.open(sys.argv[1], "r:gz") as archive:
    for entry in archive:
        if entry.isfile():
            content = archive.extractfile(entry).read()
            if any(key in content for key in keys):
                sys.exit("В архив попало исходное значение секрета установки.")
PY
  old_hash=$(sha256sum < "$archive")
  gateway=$("${compose[@]}" ps -q openclaw)
  started=$(docker inspect -f '{{.State.StartedAt}}' "$gateway")
  # Лимит хостового процесса обрывает запись архива после остановки Gateway.
  if (ulimit -c 0; ulimit -f 16; "${backup[@]}" create "$test_root/backups") > >(cat >&2) 2>&1; then
    echo 'Прерванная запись архива должна завершиться ошибкой.' >&2
    return 1
  fi
  test "$(find "$test_root/backups" -type f | wc -l)" = 1
  test "$old_hash" = "$(sha256sum < "$archive")"
  test "$started" != "$(docker inspect -f '{{.State.StartedAt}}' "$gateway")"
  check_continuity
  "${compose[@]}" stop openclaw
  "${backup[@]}" create "$test_root/stopped" >/dev/null
  test -z "$("${compose[@]}" ps --status running -q openclaw)"
  "${compose[@]}" down
  source_data=$HARNESS_DATA_DIR
  export COMPOSE_PROJECT_NAME="$project-restored"
  export HARNESS_DATA_DIR="$source_data/restored"
  export HARNESS_PG_RUNTIME_PASSWORD="restored-runtime-$project" HARNESS_GATEWAY_TOKEN="restored-gateway-$project"
  compose=(docker compose --env-file /dev/null)
  mkdir -p "$HARNESS_DATA_DIR/workspace"
  head -c 64 "$archive" > "$test_root/damaged.tar.gz"
  if "${backup[@]}" restore "$test_root/damaged.tar.gz"; then
    echo 'Повреждённый архив принят' >&2; return 1
  fi
  "${backup[@]}" restore "$archive"
  check_continuity
  if "${backup[@]}" restore "$archive"; then echo 'Занятая установка перезаписана' >&2; return 1; fi
  test "$old_hash" = "$(sha256sum < "$archive")"
}
