#!/usr/bin/env bash
# Все каталоги создаются заново. У стенда нет сетевого доступа и связи с реальным таймером.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
mode=${1:-all}
image=${BOT_IMAGE:-awesome-bot:181-lab}
[[ $mode == all || $mode == transition ]] || exit 2
for variable in BOT_DATA_DIR BOT_ENV_FILE BOT_CONTAINER BOT_SOURCE_DB COMPOSE_FILE DATABASE_PATH; do
  if [[ -n ${!variable:-} ]]; then echo "Уберите $variable перед проверкой стенда." >&2; exit 2; fi
done
[[ $(id -u) == 1000 && $(id -g) == 1000 ]]
docker image inspect "$image" >/dev/null
if [[ $mode == all ]]; then BOT_IMAGE="$image" bash ops/bot/tests/backup-isolation.sh; fi
work=$(mktemp -d /tmp/penek-181-XXXXXXXX)
install -d -m 0700 "$work/data" "$work/gap"
cid=
close() {
  if [[ -n $cid ]]; then
    docker stop -t 15 "$cid" >/dev/null
    docker rm "$cid" >/dev/null
    cid=
  fi
}
cleanup() {
  if [[ -n $cid && $? != 0 ]]; then docker logs "$cid" >&2; fi
  close
  rm -rf -- "$work"
}
trap cleanup EXIT
call() { BOT_CONTAINER="$cid" bash ops/bot/backup.sh "$1"; }
fails() {
  local result
  if result=$(call "$1"); then echo "Неожиданный успех операции $1" >&2; exit 1; fi
  jq -e --arg reason "$2" '(.ok==false and .outcome==$reason)' <<< "$result" >/dev/null
}
start() {
  local directory=$1 result=
  schedule=$2
  cid=$(docker run -d --pull never --network none --user 1000:1000 --read-only --cap-drop ALL \
    --security-opt no-new-privileges --entrypoint sh \
    --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=128m \
    --tmpfs /run/awesome-bot-service:rw,noexec,nosuid,nodev,uid=1000,gid=1000,mode=0750 \
    --mount "type=bind,src=$directory,dst=/var/lib/penek/data" \
    --mount "type=bind,src=$PWD/ops/bot/tests/backup.mjs,dst=/opt/awesome-bot-app/ops/bot/tests/backup.mjs,readonly" \
    --mount "type=bind,src=$PWD/tests/fixtures/service-child.mjs,dst=/opt/awesome-bot-app/dist/app/cli.js,readonly" \
    --mount "type=bind,src=$PWD/tests/fixtures/documents/costs.xlsx,dst=/fixture.xlsx,readonly" \
    -e BACKUP_STAND=synthetic -e BOT_BACKUP_SCHEDULE="$schedule" \
    -e DATABASE_PATH=/var/lib/penek/data/isolated.sqlite -e MESSAGE_RETENTION_DAYS=30 \
    "$image" -ec 'if [ ! -e "$DATABASE_PATH" ]; then node ops/bot/tests/backup.mjs old; fi
      exec node dist/app/bot-supervisor.js start')
  for _ in {1..30}; do
    if result=$(call status); then break; fi
    [[ $(docker inspect --format '{{.State.Running}}' "$cid") == true ]] || break
    sleep 0.25
  done
  jq -e '.ok and .outcome=="status" and .attempt.outcome!="running"' <<<"$result" >/dev/null
}
timer=on
# Макет внешнего таймера запускается только при явной передаче расписания наружу.
tick() { [[ $timer == on && $schedule == external ]] && call create; }
start "$work/data" external
call status | jq -e '.ageMs>=259200000' >/dev/null
tick | jq -e '.outcome=="created" and .verification.outcome=="verified"' >/dev/null
timer=off
before=$(call status)
inode=$(stat -c %i "$work/data/backups/latest.sqlite")
close
start "$work/data" internal
if tick; then exit 1; fi
call status | jq -e --argjson previous "$before" \
  '.latestAt==$previous.latestAt and .attempt==$previous.attempt and .history==$previous.history and (.history | length)>0' >/dev/null
[[ $(stat -c %i "$work/data/backups/latest.sqlite") == "$inode" ]]
since=$(date -u +%s.%N)
if result=$(docker exec --user 1000:1000 "$cid" node dist/app/backup-operator.js restore); then exit 1; fi
jq -e '.outcome=="operator_denied"' <<<"$result" >/dev/null
fails restore backup_busy
call verify | jq -e '.outcome=="verified"' >/dev/null
call stop | jq -e '.outcome=="stopped"' >/dev/null
docker exec --user 1000:1000 "$cid" sh -ec '
  cd "$(mktemp -d /tmp/penek-backup-XXXXXX)"
  if /usr/local/bin/penek-backup restore isolated.sqlite 30; then exit 1; else test "$?" = 125; fi'
call restore | jq -e '.outcome=="restored" and .reviewRequired' >/dev/null
fails start review_required
call status | jq -e '(.reviewRequired==false and .attempt.outcome=="restored")' >/dev/null
call start | jq -e '.outcome=="started"' >/dev/null
call create | jq -e '.outcome=="already_created_today"' >/dev/null
docker exec "$cid" node ops/bot/tests/backup.mjs check
events=$(docker events --since "$since" --until "$(date -u +%s.%N)" --filter type=container \
  --filter event=create --filter "image=$image" --format '{{.Actor.ID}}')
[[ -z $events && $(docker inspect -f '{{.RestartCount}}' "$cid") == 0 ]]
close
start "$work/data" external
timer=on
tick | jq -e '.outcome=="already_created_today"' >/dev/null
[[ $(stat -c %i "$work/data/backups/latest.sqlite") == "$inode" ]]
close
timer=off
start "$work/gap" internal
call status | jq -e '.ageMs<86400000 and .attempt.outcome=="created"' >/dev/null
docker exec "$cid" node ops/bot/tests/backup.mjs check
echo 'Переход, возврат, пропуск трёх суток, полномочия и восстановление проверены. Дополнительных контейнеров при обслуживании 0.'
