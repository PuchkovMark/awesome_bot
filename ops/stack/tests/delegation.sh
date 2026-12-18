#!/usr/bin/env bash
set -euo pipefail
[[ $# == 0 || ( $# == 1 && $1 == --isolated ) ]]
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
cp "$root/ops/stack/tests/delegation.mjs" "$work/delegation.mjs"
chmod 0444 "$work/delegation.mjs"
node --input-type=module - "$work/delegation.mjs" <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const cfg=JSON.parse(readFileSync('compose.yaml'));
assert.match(cfg.name,/^penek182-[a-z0-9]{8}$/);
assert.ok(Object.values(cfg.services).every(s=>s.network_mode==='none' && s.pull_policy==='never'));
assert.equal(Object.values(cfg.services).filter(s=>s.environment.BOT_BACKUP_SCHEDULE==='internal').length,1);
const bot=cfg.services.penek;
bot.environment.LLM_DELEGATION_MODE='trial';
bot.environment.LLM_DELEGATION_MODEL='hy4-flash';
bot.environment.LLM_RECAP_MODEL='claude-haiku-5-5';
bot.command=['node','--import=/opt/delegation.mjs','dist/app/bot-supervisor.js','start'];
bot.volumes.push({type:'bind',source:process.argv[2],target:'/opt/delegation.mjs',read_only:true});
writeFileSync('compose.yaml',JSON.stringify(cfg));
JS
docker compose up -d --wait --wait-timeout 160
bot=$(docker compose ps -q penek)
receiver=$(docker compose ps -q gateway)
docker compose images
ready() { docker exec "$receiver" node dist/gateway/cli.js status | grep -q '"penek":true'; }
sql() { docker exec "$bot" sh -ec 'sqlite3 -readonly -cmd ".timeout 5000" "$DATABASE_PATH" "$1"' sh "$1"; }
cli() { docker exec "$bot" node dist/app/cli.js "$@"; }
send_event() { node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" 2000000004 "$@"; }
connected() { [[ -n $(sql 'SELECT state FROM chat_connections') ]]; }
answered() { [[ $(grep -Fc 'Проверка 198.' "$work/vk-fixture/answers.jsonl" || :) == "$1" ]]; }
wait_answer() {
  local deadline=$((SECONDS+90))
  until answered "$1"; do
    if ((SECONDS>=deadline)) || docker exec "$bot" grep -qx unexpected /tmp/delegation-check 2>/dev/null; then return 1; fi
    sleep 2
  done
}
question() { send_event "$1" "[club42|Пенёк] Прочитай прикреплённый документ, проверка $1." '' file "${2:-73}"; }
replay() {
  node --input-type=module - "$work/vk-fixture/pages.jsonl" "$1" <<'JS'
import { appendFileSync, readFileSync } from 'node:fs';
const file = process.argv[2];
const row=readFileSync(file,'utf8').trim().split('\n').find(line =>
  JSON.parse(line).some(update=>update.object.message.conversation_message_id===Number(process.argv[3])));
if (!row) throw Error('Нет события для повтора');
appendFileSync(file,row+'\n');
JS
}
diagnose() {
  docker exec "$bot" cat /tmp/delegation-check || :
  sql 'SELECT state FROM chat_connections;SELECT enabled,response_mode FROM chats;SELECT state,outcome FROM queue_jobs' || :
  cli onboarding-status vk:2000000004 || :
}
trap diagnose ERR
stack_wait ready
[[ $(sql 'SELECT count(*) FROM delegation_operations') == 0 ]]
# Те же условия, что используются при старте после смены модели. Иначе
# штатное обновление уведомления закроет приём контрольного вопроса.
docker exec -i "$bot" node --input-type=module <<'JS'
import { writeFileSync } from 'node:fs';
import { messageDocumentDisclosure, speechDisclosure, messagePhotoDisclosure } from './dist/core/chat-onboarding/introduction-text.js';
writeFileSync('/tmp/disclosure.json',JSON.stringify({
  provider:'OpenCode Go',dataPolicy:'только вымышленные сообщения',storagePolicy:'удаление после проверки',
  detailsText:[messageDocumentDisclosure,speechDisclosure,messagePhotoDisclosure].join('\n\n'),
  detailsUrl:'https://example.test/disclosure/1',ownerContact:'тестовый контакт владельца',change:'material'
}));
JS
cli set-disclosure /tmp/disclosure.json
send_event 1 /status
stack_wait connected
if [[ $(sql 'SELECT state FROM chat_connections') != active ]]; then cli resolve-chat vk:2000000004 --new; fi
# Первая сверка создателя меняет ревизию доступа и отменяет ранее начатую работу.
administration_ready() {
  [[ $(sql "SELECT count(*) FROM chat_connections WHERE chat_id='vk:2000000004' AND state='active' AND creator_id='vk:73' AND creator_applied=1") == 1 ]]
}
stack_wait administration_ready
disclosure_ready() {
  [[ $(sql "SELECT count(*) FROM disclosure_publications WHERE chat_id='vk:2000000004' AND state='delivered' AND kind IN ('introduction','update') AND version=(SELECT max(version) FROM disclosure_versions)") == 1 ]]
}
stack_wait disclosure_ready
docker compose stop cabinet
question 2
wait_answer 1
docker compose start cabinet
stack_wait stack_healthy cabinet
docker compose stop openclaw
replay 2
question 3
wait_answer 2
docker compose start openclaw
stack_wait stack_healthy openclaw
[[ $(docker compose ps -q | wc -l) == 4 && $(docker compose ps -q penek) == "$bot" ]]
[[ $(docker exec "$bot" grep -cx verified /tmp/delegation-check) == 2 ]]
[[ $(grep -Fc 'groups.getLongPollServer' "$work/vk-fixture/calls.jsonl") == 1 ]]
# Шлюз остановлен после чтения. При повторе события не оплачивать ветвь ещё раз.
docker exec "$bot" touch /tmp/delegation-delay
question 4 74
delay_entered() { docker exec "$bot" grep -qx waiting /tmp/delegation-check; }
stack_wait delay_entered
docker compose stop -t 3 gateway
docker exec "$bot" rm /tmp/delegation-delay
sleep 2
docker compose start gateway
stack_wait stack_healthy gateway
stack_wait ready
replay 4
question 5 74
settled() { [[ $(sql "SELECT count(*) FROM queue_jobs WHERE state='terminal'") == 4 ]]; }
stack_wait settled
[[ $(docker exec "$bot" grep -cx cancelled /tmp/delegation-check || :) -le 1 ]]
[[ $(docker exec "$bot" grep -cx verified /tmp/delegation-check) -ge 3 ]]
for marker in delegate read_document evidence; do
  [[ $(docker exec "$bot" grep -cx "$marker" /tmp/delegation-check) == 4 ]]
done
[[ $(docker exec "$bot" grep -cx hy4-flash /tmp/delegation-check) == 8 ]]
[[ $(docker compose ps -q gateway) == "$receiver" ]]
if docker exec "$bot" grep -qx unexpected /tmp/delegation-check; then exit 1; fi
node --input-type=module - "$work/vk-fixture/answers.jsonl" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const answers=readFileSync(process.argv[2],'utf8').trim().split('\n').map(line=>JSON.parse(line));
assert.ok(answers.every(r=>!r.text.includes('document-fixture')));
const rows=answers.filter(r=>[2,3,4,5].includes(r.reply_message?.conversation_message_id));
const replies=rows.map(r=>r.reply_message?.conversation_message_id);
const success='Проверка 198. Документ прочитан через шлюз.';
assert.ok([2,3,5].every(id=>rows.some(r=>r.reply_message.conversation_message_id===id && r.text===success)));
assert.ok(rows.every(r=>r.text===success ||
  (r.reply_message.conversation_message_id===4 && r.text==='Не удалось подтвердить доступ к документу.')));
assert.equal(new Set(replies).size,rows.length);
assert.equal(new Set(rows.map(r=>r.random_id)).size,rows.length);
assert.ok(rows.every(r=>r.peer_id===2000000004));
JS
# Возвращаем только модель помощников. Не меняем очередь, получателя или модель сводок.
node --input-type=module <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const config=JSON.parse(readFileSync('compose.yaml'));
assert.match(config.name,/^penek182-[a-z0-9]{8}$/);
assert.ok(Object.values(config.services).every(s=>s.network_mode==='none' && s.pull_policy==='never'));
const env=config.services.penek.environment;
assert.equal(env.LLM_RECAP_MODEL,'claude-haiku-5-5');
assert.equal(env.LLM_DELEGATION_MODEL,'hy4-flash');
env.LLM_DELEGATION_MODEL='claude-haiku-5-5';
writeFileSync('compose.yaml',JSON.stringify(config));
JS
generation=$(sql "SELECT generation FROM chat_connections WHERE chat_id='vk:2000000004'")
docker compose up -d --wait --wait-timeout 160 --no-deps penek
bot=$(docker compose ps -q penek)
stack_wait ready
[[ $(docker compose ps -q gateway) == "$receiver" ]]
stack_wait settled
# После запуска сверяется прежнее подключение. Дождаться проверки по
# повтору события и подтверждения шлюзом, прежде чем давать новое поручение.
replay 2
caught_up() {
  local cursor
  cursor=$(docker exec "$receiver" node --input-type=module -e '
    import Database from "better-sqlite3";
    const db = new Database(process.env.DATABASE_PATH, { readonly: true });
    console.log(db.prepare("SELECT position FROM gateway_stream").pluck().get());
    db.close();')
  [[ $cursor == "$(wc -l < "$work/vk-fixture/pages.jsonl")" ]]
}
stack_wait caught_up
stack_wait administration_ready
stack_wait disclosure_ready
[[ $(sql "SELECT generation FROM chat_connections WHERE chat_id='vk:2000000004'") == "$generation" ]]
[[ $(sql "SELECT count(*) FROM queue_jobs") == 4 ]]
question 6 73
rollback_done() { [[ $(sql "SELECT count(*) FROM queue_jobs WHERE state='terminal'") == 5 ]]; }
stack_wait rollback_done
[[ $(docker exec "$bot" grep -cx claude-haiku-5-5 /tmp/delegation-check) == 2 ]]
[[ $(docker exec "$bot" grep -cx verified /tmp/delegation-check) == 1 ]]
node --input-type=module - "$work/vk-fixture/answers.jsonl" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const rows=readFileSync(process.argv[2],'utf8').trim().split('\n').map(line=>JSON.parse(line));
for (const id of [2,6]) {
  const replies=rows.filter(r=>r.reply_message?.conversation_message_id===id);
  assert.equal(replies.length,1);
  assert.equal(replies[0].text,'Проверка 198. Документ прочитан через шлюз.');
}
JS
echo 'Проверены обе модели, чтение документа, остановки соседей и возврат без повторного запуска.'
