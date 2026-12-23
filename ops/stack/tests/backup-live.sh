#!/usr/bin/env bash
# Вручную назначаем момент первой копии на стенде. Работа внутреннего таймера
# отдельно проверяется в ops/bot/tests/backup-runtime.sh.
set -euo pipefail
source "$(dirname "$0")/lab.sh"
mock_service_wording
python3 - <<'PY'
import json,pathlib
file=pathlib.Path('compose.yaml')
cfg=json.loads(file.read_text())
assert cfg['name'].startswith('penek182-')
cfg['services']['penek']['environment']['BOT_BACKUP_SCHEDULE']='external'
file.write_text(json.dumps(cfg))
PY
docker compose up -d --wait --wait-timeout 120 penek cabinet || { docker compose logs --tail 12 penek >&2; exit 1; }
bot=$(docker compose ps -q penek)
docker exec "$bot" node dist/app/cli.js resolve-chat vk:75 --new
# Большой объём записей в искусственном чате удерживает проверку снимка,
# пока приложение работает с новыми событиями двух разных чатов.
docker exec -i "$bot" sh -ec 'sqlite3 -bail "$DATABASE_PATH"' <<'SQL'
.timeout 5000
WITH RECURSIVE series(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM series WHERE x<200000)
 INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
 SELECT 'vk:75','sample-'||x,'vk:75','test','user',hex(zeroblob(192)),unixepoch()*1000 FROM series;
SQL
docker compose up -d --wait --wait-timeout 120 gateway
receiver=$(docker compose ps -q gateway)
[[ -n $bot && -n $receiver ]]
backup() { BOT_CONTAINER="$bot" bash "$root/ops/bot/backup.sh" "$1"; }
query() { docker exec "$bot" sh -ec 'sqlite3 -cmd ".timeout 5000" -readonly "$DATABASE_PATH" "$1"' sh "$1"; }
send() { node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" "$1" "$2" '/помощь'; }
heard() { [[ "$(query "SELECT COUNT(*) FROM chat_connections WHERE chat_id IN ('vk:74','vk:2000000004')")" == 2 ]]; }
sent() { grep -q 'Доступные команды' "$work/vk-fixture/answers.jsonl"; }
receiver_ready() { docker exec "$receiver" node dist/gateway/cli.js status | grep -q '"penek":true'; }
stack_wait receiver_ready
docker exec -i "$bot" sh -ec 'cat > /tmp/disclosure.json; node dist/app/cli.js set-disclosure /tmp/disclosure.json' <<'JSON'
{"provider":"OpenCode Go","dataPolicy":"history","storagePolicy":"fixture","detailsUrl":"https://example.test/details","detailsText":"Синтетические подробности","ownerContact":"Тестовый владелец","change":"material"}
JSON
send 2000000004 1
send 74 2
stack_wait heard
stack_wait sent
if [[ $(query "SELECT state FROM chat_connections WHERE chat_id='vk:2000000004'") != active ]]; then
  docker exec "$bot" node dist/app/cli.js resolve-chat vk:2000000004 --new
fi
introduced() { [[ "$(query "SELECT COUNT(*) FROM disclosure_publications WHERE chat_id='vk:2000000004' AND kind='introduction' AND state='delivered'")" == 1 ]]; }
stack_wait introduced
tar -C "$root/tests/fixtures" -cf - documents | docker exec -i "$bot" tar -C /tmp -xf -
backup create >"$work/create" &
operation=$!
# Убедиться, что уже пишется именно новый снимок, перед любыми запросами.
docker exec "$bot" sh -ec '
  for i in $(seq 1 300); do
    [ -e "$(dirname "$DATABASE_PATH")/backups/.incoming.sqlite" ] && exit 0
    sleep 0.05
  done
  exit 1'
sed 's@/fixtures/@/tmp/documents/@g' "$root/ops/bot/tests/documents.mjs" |
  docker exec -i "$bot" node --input-type=module - >"$work/documents" &
docs=$!
send 2000000004 3
send 74 4
docker compose exec -T cabinet node -e 'fetch("http://127.0.0.1:5174/readyz").then(r=>{console.log("cabinet",r.status);process.exit(r.ok?0:1)})'
wait "$operation" || { cat "$work/create"; exit 1; }
wait "$docs" || { cat "$work/documents"; exit 1; }
backup verify >"$work/verify" || { cat "$work/verify"; exit 1; }
cat "$work/create" "$work/verify"
accepted() { [[ "$(query "SELECT COUNT(*) FROM messages WHERE role='user' AND ((chat_id='vk:74' AND platform_message_id='4') OR (chat_id='vk:2000000004' AND platform_message_id='3'))")" == 2 ]]; }
answered() { [[ $(grep -Fc 'Доступные команды' "$work/vk-fixture/answers.jsonl") == 3 ]]; }
for i in {1..14}; do
  if accepted && answered; then break; fi
  sleep 1
done
if ! accepted || ! answered; then
  docker compose logs penek | grep 'vk_connection' | tail -12
  query "select chat_id,state,generation,pause_reason from chat_connections"
  query "select chat_id,platform_message_id,role from messages where chat_id<>'vk:75'"
  exit 1
fi
docker compose logs penek > "$work/penek-log"
if grep -F '"reason":"transport_error"' "$work/penek-log"; then
  echo 'Потеряно соединение с получателем VK.' >&2
  exit 1
fi
[[ $bot == "$(docker compose ps -q penek)" && $receiver == "$(docker compose ps -q gateway)" ]]
[[ $(grep -Fc 'groups.getLongPollServer' "$work/vk-fixture/calls.jsonl") == 1 ]]
node -e 'const result=JSON.parse(require("node:fs").readFileSync(0)); if(!result.ok||result.outcome!=="created"||result.verification.outcome!=="verified")process.exit(1)' < "$work/create"
echo 'Снимок, проверка документов, группа, личка и готовность кабинета подтверждены. Один получатель VK, OpenClaw остановлен.'
