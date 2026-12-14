#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
work=$(mktemp -d)
name="awesome-116-check-${work##*.}"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  rm -rf -- "$work"
}
trap cleanup EXIT
export BOT_IMAGE=${BOT_IMAGE:-awesome-bot:116}
export BOT_DATA_DIR="$work/data" BOT_WORKSPACE_DIR="$work/documents" BOT_DATABASE_NAME=main.sqlite BOT_ENV_FILE="$work/bot.env"
BOT_UID=$(id -u); BOT_GID=$(id -g); export BOT_UID BOT_GID
mkdir -m700 "$BOT_DATA_DIR" "$BOT_WORKSPACE_DIR"
cat > "$BOT_ENV_FILE" <<'ENV'
VK_TOKEN=synthetic-vk
VK_GROUP_ID=314
BOT_OWNER_ID=vk:73
OPENCODE_API_KEY=synthetic-model-key
LLM_MODEL=synthetic
MODEL_CONTEXT_TOKENS=16000
MESSAGE_RETENTION_DAYS=30
LLM_SESSION_SECRET=synthetic-session
ENV
printf '%s\n' 'Ты отвечаешь на синтетический вопрос.' > "$BOT_DATA_DIR/prompt.txt"
cat > "$work/offline.yaml" <<'YAML'
services:
  bot:
    networks: !reset []
    network_mode: none
YAML
harness=(docker compose --project-directory "$PWD" --env-file "${HARNESS_ENV_FILE:-/dev/null}" -f ops/recovery/compose.yaml)
bot=("${harness[@]}" -f ops/recovery/compose.bot.yaml -f "$work/offline.yaml")
"${harness[@]}" config --quiet
"${bot[@]}" config --quiet
gateway=$("${harness[@]}" ps -q openclaw)
test -n "$gateway"
docker inspect "$gateway" | node --input-type=module -e '
  import fs from "node:fs"; import {resolve,sep} from "node:path"; import assert from "node:assert/strict";
  const [gateway]=JSON.parse(fs.readFileSync(0,"utf8"));
  const privatePaths=[process.env.BOT_DATA_DIR,process.env.BOT_ENV_FILE,process.env.BOT_SOURCE_DB].filter(Boolean).map(p=>fs.realpathSync(p));
  for (const mount of gateway.Mounts) {
    const src=resolve(mount.Source);
    assert.ok(privatePaths.every(p=>p!==src && !p.startsWith(src+sep)), "OpenClaw sees a bot file");
    assert.ok(!mount.Destination.endsWith("/docker.sock"));
  }'
docker exec "$gateway" sh -ec 'test ! -e "$1" && test ! -e /run/awesome-bot-documents/worker.sock && test -z "${VK_TOKEN+x}" && test -z "${LLM_SESSION_SECRET+x}"' sh "$BOT_DATA_DIR"
"${bot[@]}" run --no-deps --rm -T bot init-prompt "/var/lib/penek/data/prompt.txt" >/dev/null
for round in first second; do
  "${bot[@]}" run --no-deps -d --name "$name" --entrypoint node \
    --volume "$root/ops/bot/tests/lifecycle.mjs:/opt/awesome-bot-app/check-lifecycle.mjs:ro" bot check-lifecycle.mjs "$round" >/dev/null
  marker=active
  if [[ $round = second ]]; then marker=reopened; fi
  for i in {1..180}; do
    [[ -e "$BOT_DATA_DIR/$marker" ]] && break
    [[ $(docker inspect -f '{{.State.Running}}' "$name") = true ]] || break
    sleep 0.25
  done
  if [[ ! -f "$BOT_DATA_DIR/$marker" ]]; then docker logs "$name" >&2; exit 1; fi
  docker stop -t 30 "$name" >/dev/null
  test "$(docker inspect -f '{{.State.ExitCode}}' "$name")" = 0
  docker rm "$name" >/dev/null
done
test "$gateway" = "$("${harness[@]}" ps -q openclaw)"
if [[ -n ${BOT_HISTORY_MODEL_DIR:-} ]]; then
  docker run --rm --network none --read-only --tmpfs /tmp --cpus=1 \
    --mount "type=bind,src=$BOT_HISTORY_MODEL_DIR,dst=/model,readonly" --entrypoint node "$BOT_IMAGE" --input-type=module -e '
      import assert from "node:assert/strict"; import {localHistoryEncoder} from "./dist/embeddings/e5.js";
      const model=localHistoryEncoder("/model");
      try {
        const [q]=await model.encode("query",["поезд в Москву"]);
        const [train,food]=await model.encode("passage",["поезд отправляется в Москву","салат из свежих овощей"]);
        const score=v=>q.reduce((sum,x,i)=>sum+x*v[i],0);
        assert.ok(score(train)>score(food));
      } finally {await model.close();}'
fi
printf '%s\n' 'SIGTERM, повторное открытие базы и позиция VK проверены.'
