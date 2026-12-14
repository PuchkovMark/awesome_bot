#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
harness_env=${HARNESS_ENV_FILE:-/dev/null}
if [[ ${1:-} == gateway ]]; then
  target='Test Bot'
  if [[ -n ${BOT_CHECK_CHAT_ID:-} ]]; then
    [[ $BOT_CHECK_CHAT_ID =~ ^vk:[1-9][0-9]{0,15}$ ]] || { echo 'Неверный ID контрольной беседы.' >&2; exit 2; }
    target=$BOT_CHECK_CHAT_ID
  fi
  docker compose --project-directory "$PWD" --env-file "$harness_env" -f ops/recovery/compose.yaml exec -T openclaw openclaw agent \
    --agent main --session-id "vk-service-check-$(date +%s)" --timeout 180 --json \
    --message "Прочитай через инструменты vkbot статус VK-бота, список групп и служебные уведомления. Для группы $target покажи расход за сутки. Используй только инструменты чтения vkbot. Верни ID запуска и данные для сверки."
  exit
fi
[[ ${1:-} == isolated ]] || { echo 'Usage: service-interface.sh isolated|gateway' >&2; exit 2; }
work=$(mktemp -d)
harness_env="$work/isolated.env"
printf 'HARNESS_DATA_DIR=%s/unused\nLLM_MODEL=synthetic\n' "$work" > "$harness_env"
project="vk117-${work##*.}"
project=${project,,}
export BOT_IMAGE=${BOT_IMAGE:-awesome-bot:117-local} BOT_DATA_DIR="$work/data" BOT_WORKSPACE_DIR="$work/documents" BOT_DATABASE_NAME=isolated.sqlite BOT_ENV_FILE="$work/test.env"
export MESSAGE_RETENTION_DAYS=30
export BOT_SERVICE_DIR="$work/socket" BOT_SERVICE_GID="$(id -g)" BOT_UID="$(id -u)" BOT_GID="$(id -g)"
install -d -m 700 "$BOT_DATA_DIR" "$BOT_WORKSPACE_DIR"
install -d -m 2750 "$BOT_SERVICE_DIR"
printf "MESSAGE_RETENTION_DAYS=30\n" > "$BOT_ENV_FILE"
root=$PWD
cat > "$work/offline.yaml" <<YAML
services:
  bot:
    networks: !reset []
    network_mode: none
    volumes:
      - "$root/ops/bot/tests/service-child.mjs:/opt/awesome-bot-app/dist/app/cli.js:ro"
YAML
compose=(docker compose --project-directory "$PWD" --env-file "$harness_env" -p "$project" -f ops/recovery/compose.yaml -f ops/recovery/compose.bot.yaml -f ops/recovery/compose.bot.service.yaml -f "$work/offline.yaml")
cleanup(){ "${compose[@]}" down --timeout 5 >/dev/null 2>&1 || true; rm -rf -- "$work"; }
trap cleanup EXIT
"${compose[@]}" config --quiet
"${compose[@]}" up --no-build --no-deps -d bot >/dev/null
id=$("${compose[@]}" ps -q bot)
wait_ready(){
  local end_at=$((SECONDS+50))
  while (( SECONDS < end_at )); do
    if result=$(curl --noproxy '*' --max-time 2 -fsS --unix-socket "$BOT_SERVICE_DIR/service.sock" --json '{"operation":"status"}' http://localhost/v1/call 2>/dev/null) && jq -e --arg before "${1:-}" '.value.vk=="connected" and .value.instance != $before' <<<"$result" >/dev/null; then return; fi
    sleep 0.25
  done
  return 1
}
wait_ready
first=$(jq -r '.value.instance' <<<"$result")
for i in {1..50}; do
  notices=$(curl --noproxy '*' -fsS --unix-socket "$BOT_SERVICE_DIR/service.sock" --json '{"operation":"owner_notices"}' http://localhost/v1/call)
  if jq -e '.value.notices|any(.kind=="chat_suspended" and .delivery=="delivered")' <<<"$notices" >/dev/null; then break; fi
  sleep .2
done
jq -e '.value.notices|any(.kind=="chat_suspended" and .delivery=="delivered")' <<<"$notices" >/dev/null
test "$(stat -c %a "$BOT_SERVICE_DIR/service.sock")" = 660
# Отдельный UID имеет только групповой доступ к сокету. Запускается обычный клиент curl.
client=(docker run --rm --network none --cap-drop ALL --security-opt=no-new-privileges --user 31001:31001 --group-add "$BOT_SERVICE_GID" --entrypoint curl)
image=${HARNESS_IMAGE:-awesome-personal-openclaw:2026.12.7}
query=(--noproxy '*' --max-time 3 -fsS --unix-socket /run/awesome-bot-service/service.sock --json '{"operation":"status"}' http://localhost/v1/call)
"${client[@]}" --mount "type=bind,src=$BOT_SERVICE_DIR,dst=/run/awesome-bot-service,readonly" "$image" "${query[@]}" | jq -e '.value.vk=="connected"' >/dev/null
if "${client[@]}" "$image" "${query[@]}" >/dev/null 2>&1; then exit 1; fi
curl --noproxy '*' -fsS --unix-socket "$BOT_SERVICE_DIR/service.sock" --json "$(jq -nc --arg id "$first" '{operation:"restart",instance:$id}')" http://localhost/v1/call | jq -e '.value.state=="restarting"' >/dev/null
wait_ready "$first"
test "$(docker inspect -f '{{.RestartCount}}' "$id")" = 0
test "$first" != "$(jq -r '.value.instance' <<<"$result")"
"${compose[@]}" stop bot >/dev/null
sleep 2
test "$(docker inspect -f '{{.State.Status}}' "$id")" = exited
test ! -S "$BOT_SERVICE_DIR/service.sock"
"${compose[@]}" config --format json | jq -e '.services.openclaw as $h | ($h.volumes[]|select(.target=="/run/awesome-bot-service")|.read_only) and ([$h.volumes[].target]|all(.!="/var/run/docker.sock" and .!="/run/docker.sock" and .!=env.BOT_DATA_DIR)) and ($h.environment | has("VK_TOKEN") | not)' >/dev/null
echo 'Смена экземпляра, права отдельного UID, изоляция тома и операторская остановка подтверждены.'
