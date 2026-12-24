#!/usr/bin/env bash
# Только тестовые тома, локальные образы, фиктивные ключи и полностью выключенная сеть.
set -euo pipefail
[[ $# == 0 || ( $# == 1 && $1 == --isolated ) ]]
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
node --input-type=module - "$root/ops/stack/tests/recap.mjs" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const cfg=JSON.parse(readFileSync('compose.yaml'));
assert.match(cfg.name,/^penek182-[a-z0-9]{8}$/);
assert.equal(Object.keys(cfg.services).length,4);
assert.ok(Object.values(cfg.services).every(s=>s.network_mode==='none'&&s.image.endsWith(':183-lab')&&s.pull_policy==='never'));
assert.equal(Object.values(cfg.services).filter(s=>s.environment.BOT_BACKUP_SCHEDULE==='internal').length,1);
const bot=cfg.services.penek;
bot.environment.LLM_RECAP_MODEL='deepseek-v4.1-flash';
bot.command=['node','--import=/opt/recap.mjs','dist/app/bot-supervisor.js','start'];
bot.volumes.push({type:'bind',source:process.argv[2],target:'/opt/recap.mjs',read_only:true});
writeFileSync('compose.yaml',JSON.stringify(cfg));
JS
docker compose up -d --wait --wait-timeout 160
bot=$(docker compose ps -q penek)
gateway=$(docker compose ps -q gateway)
ready() { docker exec "$gateway" node dist/gateway/cli.js status | grep -q '"penek":true'; }
sql() { docker exec "$bot" sh -ec 'sqlite3 -readonly -cmd ".timeout 5000" "$DATABASE_PATH" "$1"' sh "$1"; }
cli() { docker exec "$bot" node dist/app/cli.js "$@"; }
emit() { node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" 2000000004 "$@"; }
answered() { [[ $(grep -Fc 'Проверка 201.' "$work/vk-fixture/answers.jsonl" || :) == "$1" ]]; }
cache_hits() { sql "SELECT coalesce(sum(cache_hits),0) FROM recap_usage WHERE phase='cached' AND purpose='direct'"; }
# Шлюз можно выключить только после сверки квитанции. До неё повтор публикации
# после сбоя заново читает готовый пересказ и меняет счётчик попаданий в кэш.
completed() {
  [[ $(sql "SELECT count(*) FROM queue_jobs WHERE state='terminal' AND outcome='completed'
    AND NOT EXISTS(SELECT 1 FROM recap_requests)") == "$1" ]]
}
connected() { [[ -n $(sql 'SELECT state FROM chat_connections') ]]; }
admin_ready() { [[ $(sql "SELECT count(*) FROM chat_connections WHERE chat_id='vk:2000000004' AND state='active' AND creator_id='vk:73' AND creator_applied=1") == 1 ]]; }
diagnose() {
  echo "Проверка остановилась на строке ${BASH_LINENO[0]}." >&2
  docker exec "$bot" sh -c 'if test -e /tmp/check-recap; then cat /tmp/check-recap; fi' || :
  sql 'SELECT state FROM chat_connections; SELECT state,outcome FROM queue_jobs; SELECT phase,purpose,model,calls,cache_hits,incomplete FROM recap_usage; SELECT level,source_count,recap_format,text IS NOT NULL FROM chat_summaries' || :
}
trap diagnose ERR
stack_wait ready
[[ $(sql 'SELECT count(*) FROM recap_usage') == 0 ]]
emit 1 /status
stack_wait connected
if [[ $(sql 'SELECT state FROM chat_connections') != active ]]; then cli resolve-chat vk:2000000004 --new; fi
stack_wait admin_ready
introduced() { [[ $(sql "SELECT count(*) FROM chat_introductions WHERE chat_id='vk:2000000004' AND state='delivered' AND kind='introduction'") == 1 ]]; }
stack_wait introduced
# Тестовые события прошлого дня не попадают в реальную сеть.
docker exec -i "$bot" sh -c 'sqlite3 -bail -cmd ".timeout 5000" "$DATABASE_PATH"' <<'SQL'
BEGIN IMMEDIATE;
INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
 VALUES('vk:2000000004','90001','vk:73','Миша','user','Перенесли встречу в зал Б.',unixepoch('now','-1 day')*1000);
COMMIT;
SQL
question='[club42|Пенёк] Что было вчера?'
docker compose stop cabinet
emit 2 "$question"
stack_wait answered 1
stack_wait completed 1
# Если первая просьба уступала очередь, при продолжении она уже могла
# прочитать свою готовую часть. Каждая следующая добавляет ровно одно чтение.
initial_hits=$(cache_hits)
[[ $initial_hits =~ ^[0-9]+$ ]]
[[ $(docker exec "$bot" grep -cx summary /tmp/check-recap) == 1 ]]
docker compose start cabinet
stack_wait stack_healthy cabinet
docker compose stop openclaw
emit 3 "$question"
stack_wait answered 2
stack_wait completed 2
docker compose start openclaw
stack_wait stack_healthy openclaw
[[ $(cache_hits) == $((initial_hits + 1)) ]]
[[ $(grep -Fc 'groups.getLongPollServer' "$work/vk-fixture/calls.jsonl") == 1 ]]
docker compose stop gateway
[[ $(docker compose ps -q penek) == "$bot" ]]
docker compose start gateway
stack_wait ready
emit 3 "$question"
emit 4 "$question"
stack_wait answered 3
stack_wait completed 3
[[ $(docker exec "$bot" grep -cx summary /tmp/check-recap) == 1 ]]
[[ $(docker exec "$bot" grep -cx command /tmp/check-recap) == 3 ]]
[[ $(docker exec "$bot" grep -cx period /tmp/check-recap) == 3 ]]
[[ $(cache_hits) == $((initial_hits + 2)) ]]
[[ $(sql "SELECT sum(calls) FROM recap_usage WHERE model='deepseek-v4.1-flash' AND phase='recap'") == 1 ]]
[[ $(docker compose ps -q | wc -l) == 4 ]]
if docker exec "$bot" grep -qx unexpected /tmp/check-recap; then exit 1; fi
node --input-type=module - "$work/vk-fixture/answers.jsonl" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const answers = readFileSync(process.argv[2], 'utf8').trim().split('\n').map(line => JSON.parse(line));
const targets = answers.filter(a => a.text.includes('Проверка 201.'))
  .map(a => [a.peer_id, a.reply_message?.conversation_message_id]);
assert.deepEqual(targets, [2, 3, 4].map(id => [2000000004, id]));
JS
echo 'Три обращения к одному периоду, один вызов пересказчика DeepSeek low. Шлюз восстановлен без повторной публикации.'
