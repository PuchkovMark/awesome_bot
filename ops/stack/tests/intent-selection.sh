#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
cp "$root/ops/stack/tests/intent-selection.mjs" "$work/intent.mjs"
chmod 0444 "$work/intent.mjs"
node --input-type=module - "$work/intent.mjs" <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const cfg=JSON.parse(readFileSync('compose.yaml'));
assert.match(cfg.name,/^penek182-[a-z0-9]{8}$/);
assert.ok(Object.values(cfg.services).every(s=>s.network_mode==='none'));
assert.equal(Object.values(cfg.services).filter(s=>s.environment.BOT_BACKUP_SCHEDULE==='internal').length,1);
cfg.services.penek.command=['node','--import=/opt/intent.mjs','dist/app/bot-supervisor.js','start'];
cfg.services.penek.volumes.push({type:'bind',source:process.argv[2],target:'/opt/intent.mjs',read_only:true});
writeFileSync('compose.yaml',JSON.stringify(cfg));
JS
docker compose up -d --wait --wait-timeout 160
bot=$(docker compose ps -q penek)
receiver=$(docker compose ps -q gateway)
ready() { docker exec "$receiver" node dist/gateway/cli.js status | grep -q '"penek":true'; }
sql() { docker exec "$bot" sh -ec 'sqlite3 -readonly "$DATABASE_PATH" "$1"' sh "$1"; }
cli() { docker exec "$bot" node dist/app/cli.js "$@"; }
send_event() { node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" 2000000004 "$@"; }
connected() { [[ -n $(sql 'SELECT state FROM chat_connections') ]]; }
known() { [[ $(sql "SELECT count(*) FROM messages WHERE text LIKE '%Журавль-194%'") != 0 ]]; }
answered() { [[ $(grep -Fc 'Подтверждено по журналу' "$work/vk-fixture/answers.jsonl" || :) == "$1" ]]; }
question() {
  local author=73
  # Владелец уже исчерпал три обращения в минуту. Продолжает второй участник.
  if (( $1 >= 6 )); then author=74; fi
  send_event "$1" "[club42|Пенёк] Что отмечено в записи о светофоре, проверка $1?" '' '' "$author"
}
diagnose() {
  docker exec "$bot" cat /tmp/intent-check || :
  sql 'SELECT state FROM chat_connections;SELECT enabled,response_mode FROM chats;SELECT state,outcome FROM queue_jobs' || :
  cli onboarding-status vk:2000000004 || :
  tail -c 1300 "$work/vk-fixture/answers.jsonl" || :
}
trap diagnose ERR
stack_wait ready
docker exec -i "$bot" sh -c 'cat >/tmp/disclosure.json' <<'JSON'
{"provider":"OpenCode Go","dataPolicy":"только вымышленные сообщения","storagePolicy":"удаление после проверки","detailsText":"Тестовые подробности раскрытия","detailsUrl":"https://example.test/disclosure/1","ownerContact":"тестовый контакт владельца","change":"material"}
JSON
cli set-disclosure /tmp/disclosure.json
send_event 1 /status
stack_wait connected
if [[ $(sql 'SELECT state FROM chat_connections') != active ]]; then cli resolve-chat vk:2000000004 --new; fi
sleep 6
send_event 2 'За светофор отвечает Журавль-194'
stack_wait known
sleep 2
docker compose stop cabinet
question 3
stack_wait answered 1
docker compose start cabinet
stack_wait stack_healthy cabinet
docker compose stop openclaw
question 4
stack_wait answered 2
docker compose start openclaw
stack_wait stack_healthy openclaw
question 4
question 5
stack_wait answered 3
[[ $(docker compose ps -q | wc -l) == 4 && $(docker compose ps -q penek) == "$bot" ]]
[[ $(docker exec "$bot" grep -cx history /tmp/intent-check) == 3 ]]
[[ $(docker exec "$bot" grep -cx evidence /tmp/intent-check) == 3 ]]
[[ $(grep -Fc 'groups.getLongPollServer' "$work/vk-fixture/calls.jsonl") == 1 ]]
# Шлюз исчезает после чтения истории, пока модель готовит ответ. Нет повторного исполнения.
docker exec "$bot" touch /tmp/intent-delay
question 6
delay_entered() { docker exec "$bot" grep -qx waiting /tmp/intent-check; }
stack_wait delay_entered
docker compose stop -t 3 gateway
docker exec "$bot" rm /tmp/intent-delay
sleep 2
docker compose start gateway
stack_wait stack_healthy gateway
stack_wait ready
question 6
question 7
settled() { [[ $(sql "SELECT count(*) FROM queue_jobs WHERE state='terminal'") == 5 ]]; }
stack_wait settled
[[ $(docker exec "$bot" grep -cx history /tmp/intent-check) == 5 ]]
[[ $(docker exec "$bot" grep -cx evidence /tmp/intent-check) == 5 ]]
[[ $(docker compose ps -q gateway) == "$receiver" ]]
! docker exec "$bot" grep -qx unexpected /tmp/intent-check
node --input-type=module - "$work/vk-fixture/answers.jsonl" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const rows=readFileSync(process.argv[2],'utf8').trim().split('\n').map(line=>JSON.parse(line)).filter(r=>r.text.includes('Подтверждено по журналу'));
assert.ok(rows.length===4||rows.length===5);
assert.equal(new Set(rows.map(r=>r.random_id)).size,rows.length);
assert.ok(rows.every(r=>r.peer_id===2000000004));
console.log('Проверено ответов из журнала',rows.length);
JS
echo 'Локальная история работает без кабинета и без OpenClaw. После возврата шлюза повторного исполнения нет.'
