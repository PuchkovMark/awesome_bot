#!/usr/bin/env bash
# Только тестовые тома, локальные образы, фиктивные ключи и полностью выключенная сеть.
set -euo pipefail
[[ $# == 0 || ( $# == 1 && $1 == --isolated ) ]]
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
node --input-type=module - "$root/ops/stack/tests/243-mastra.mjs" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const cfg=JSON.parse(readFileSync('compose.yaml'));
assert.match(cfg.name,/^penek182-[a-z0-9]{8}$/);
assert.equal(Object.keys(cfg.services).length,4);
assert.ok(Object.values(cfg.services).every(s=>s.network_mode==='none'&&s.image.endsWith(':183-lab')&&s.pull_policy==='never'));
assert.equal(Object.values(cfg.services).filter(s=>s.environment.BOT_BACKUP_SCHEDULE==='internal').length,1);
const bot=cfg.services.penek;
bot.environment.MODEL_CONTEXT_TOKENS='65536';
bot.environment.SUMMARY_INTERVAL_MS='3600000';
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
answered() { [[ $(grep -Fc 'Итог 243.' "$work/vk-fixture/answers.jsonl" || :) == "$1" ]]; }
completed() { [[ $(sql "SELECT count(*) FROM queue_jobs WHERE state='terminal' AND outcome='completed'") == "$1" ]]; }
connected() { [[ -n $(sql 'SELECT state FROM chat_connections') ]]; }
admin_ready() { [[ $(sql "SELECT count(*) FROM chat_connections WHERE chat_id='vk:2000000004' AND state='active' AND creator_id='vk:73' AND creator_applied=1") == 1 ]]; }
diagnose() {
  echo "Проверка остановилась на строке ${BASH_LINENO[0]}." >&2
  docker exec "$bot" sh -c 'if test -e /tmp/check-recap; then cat /tmp/check-recap; fi' || :
  sql 'SELECT state FROM chat_connections; SELECT state,outcome FROM queue_jobs; SELECT step,count(*) FROM mastra_recap_workflows GROUP BY step; SELECT phase,purpose,model,calls,cache_hits,incomplete FROM recap_usage; SELECT level,source_count,recap_format,text IS NOT NULL FROM chat_summaries' || :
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
# Изолированный демон. В окно помещается ровно одна полная строка и прежние заметки.
write_sql() { docker exec -i "$bot" sh -ec 'sqlite3 -bail -cmd ".timeout 5000" -cmd "PRAGMA foreign_keys=ON" "$DATABASE_PATH"'; }
write_sql <<'SQL'
BEGIN IMMEDIATE;
WITH parts(i) AS (VALUES(1),(2),(3))
INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
 SELECT 'vk:2000000004',CAST(90000+i AS TEXT),'vk:73','Миша','user',
 'Часть '||i||'. '||printf('%040000d',i),unixepoch('now','-1 day')*1000+i FROM parts;
COMMIT;
SQL
question='[club42|Пенёк] Что было вчера?'
docker compose stop cabinet openclaw
emit 2 "$question"
waiting_for_last() { docker exec "$bot" test -e /tmp/part243.pending; }
stack_wait waiting_for_last
[[ $(sql "SELECT count(*) FROM mastra_recap_workflows WHERE step='saved'") -ge 2 ]]
[[ $(sql "SELECT count(*) FROM mastra_recap_workflows WHERE step='pending'") == 1 ]]
# Отзываем именно основание ожидающего ответа, затем разрешаем подмене завершить запрос.
write_sql <<'SQL'
INSERT INTO recap_source_exclusions(message_id,chat_id,generation)
 SELECT m.id,m.chat_id,c.generation FROM messages m JOIN chat_connections c USING(chat_id)
 WHERE m.chat_id='vk:2000000004' AND m.platform_message_id='90003';
SQL
docker exec "$bot" touch /tmp/part243.release
late_receipt() { docker exec "$bot" grep -qx 'late' /tmp/check-recap; }
stack_wait late_receipt
docker compose restart penek
stack_wait stack_healthy penek
stack_wait ready
emit 3 "$question"
stack_wait answered 1
docker compose start openclaw cabinet
stack_wait stack_healthy openclaw
stack_wait stack_healthy cabinet
[[ $(sql 'SELECT count(*) FROM conversation_topics') == 0 ]]
[[ $(sql 'SELECT count(*) FROM memory_facts WHERE current=1') == 2 ]]
[[ $(sql 'PRAGMA quick_check') == ok ]]
[[ -z $(sql 'PRAGMA foreign_key_check') ]]
for part in 1 2 3; do
  [[ $(docker exec "$bot" grep -cx "part$part" /tmp/check-recap) == 1 ]]
done
if docker exec "$bot" grep -qx unexpected /tmp/check-recap; then exit 1; fi
if grep -Fq 'ОТОЗВАНО243' "$work/vk-fixture/answers.jsonl"; then exit 1; fi
[[ $(docker compose ps -q | wc -l) == 4 ]]
echo 'Первые две части использованы повторно. Запоздалый результат третьей не опубликован.'
