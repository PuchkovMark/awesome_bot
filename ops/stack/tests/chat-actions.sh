#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
fixture=$work/vk-fixture
probe=$root/ops/stack/tests/chat-actions.mjs
cp "$probe" "$fixture/chat-actions.mjs"
chmod 0444 "$fixture/chat-actions.mjs"
node --input-type=module - "$fixture/chat-actions.mjs" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const cfg=JSON.parse(readFileSync('compose.yaml'));
assert.match(cfg.name,/^penek182-[a-z0-9]{8}$/);
assert.ok(Object.values(cfg.services).every(s=>s.network_mode==='none'&&s.image.endsWith(':183-lab')&&s.pull_policy==='never'));
assert.equal(Object.values(cfg.services).filter(s=>s.environment.BOT_BACKUP_SCHEDULE==='internal').length,1);
cfg.services.gateway.environment.VK_GATEWAY_ACTIONS='buttons,edit,mixedAttachments,pin';
cfg.services.gateway.environment.NODE_OPTIONS='--import=/tmp/vk-fixture/chat-actions.mjs';
cfg.services.penek.command=['node','--import=/opt/chat-actions.mjs','dist/app/bot-supervisor.js','start'];
cfg.services.penek.volumes.push({type:'bind',source:process.argv[2],target:'/opt/chat-actions.mjs',read_only:true});
writeFileSync('compose.yaml',JSON.stringify(cfg));
JS
docker compose up -d --wait --wait-timeout 160
bot=$(docker compose ps -q penek)
receiver=$(docker compose ps -q gateway)
ready() { docker exec "$receiver" node dist/gateway/cli.js status | grep -q '"penek":true'; }
sql() { docker exec "$bot" sh -ec 'sqlite3 -readonly -cmd ".timeout 3000" "$DATABASE_PATH" "$1"' sh "$1"; }
cli() { docker exec "$bot" node dist/app/cli.js "$@"; }
send_event() { node "$probe" "$fixture" "$@"; }
connected() { [[ -n $(sql "SELECT state FROM chat_connections WHERE chat_id='vk:$1'") ]]; }
diagnose() {
  docker exec "$bot" tail -c 1800 /tmp/chat-actions.log || :
  sql 'SELECT chat_id,state FROM chat_connections;SELECT state,outcome FROM queue_jobs;SELECT chat_id,state,revision,displayed,pending FROM chat_polls' || :
  tail -c 1800 "$fixture/answers.jsonl" || :
  tail -12 "$fixture/calls.jsonl" || :
}
trap diagnose ERR
await_state() {
  local limit=$((SECONDS+40))
  until [[ $(sql "$1") == "$2" ]]; do
    if ((SECONDS>=limit)); then echo "$1 != $2";return 1;fi
    sleep 1
  done
}
stack_wait ready
docker exec -i "$bot" sh -c 'cat >/tmp/disclosure.json' <<'JSON'
{"provider":"OpenCode Go","dataPolicy":"только вымышленные сообщения","storagePolicy":"удаление после проверки","detailsText":"Тестовые подробности раскрытия","detailsUrl":"https://example.test/disclosure/1","ownerContact":"тестовый контакт владельца","change":"material"}
JSON
cli set-disclosure /tmp/disclosure.json
a=2000000004
b=2000000005
for peer in "$a" "$b"; do
  send_event "$peer" 1 /status
  stack_wait connected "$peer"
  if [[ $(sql "SELECT state FROM chat_connections WHERE chat_id='vk:$peer'") != active ]]; then cli resolve-chat "vk:$peer" --new; fi
done
sleep 6
docker compose stop cabinet
send_event "$a" 2 '[club42|Пенёк] Создай опрос, когда собираемся — в пятницу, в субботу'
await_state "SELECT state FROM chat_polls WHERE chat_id='vk:$a'" open
echo 'Голосование открыто'
send_event "$a" 3 click 1 74
await_state 'SELECT displayed FROM chat_polls' 2
echo 'Принят голос и подтверждена правка'
docker compose start cabinet
stack_wait stack_healthy cabinet
docker compose stop -t 3 openclaw
send_event "$b" 2 '[club42|Пенёк] Создай опрос, когда собираемся — в пятницу, в субботу'
await_state "SELECT state FROM chat_polls WHERE chat_id='vk:$b'" open
send_event "$b" 30 'Запись-187'
await_state "SELECT count(*) FROM message_attachments WHERE chat_id='vk:$b' AND kind='video'" 1
send_event "$a" 3 click 1 74
send_event "$b" 4 click 2 74
send_event 74 31 click 2 74
send_event 74 32 /помощь '' 74
private_answer() { grep -q '"peer_id":74.*Доступные команды' "$fixture/answers.jsonl"; }
stack_wait private_answer
[[ $(sql 'SELECT count(*) FROM chat_poll_votes') == 1 && $(wc -l <"$fixture/edits") == 1 ]]
echo 'Чужие кнопки и дубль отклонены'
touch "$fixture/reject"
send_event "$a" 5 click 2 74
await_state "SELECT failed_revision FROM chat_polls WHERE chat_id='vk:$a'" 3
rm "$fixture/reject"
[[ $(sql 'SELECT option FROM chat_poll_votes') == 2 ]]
echo 'Смена голоса не потеряна при отказе VK'
docker compose start openclaw
touch "$fixture/hold"
send_event "$a" 6 click 1 73
stack_wait test -e "$fixture/waiting"
docker compose stop -t 1 gateway
rm "$fixture/hold"
await_state "SELECT pending IS NOT NULL FROM chat_polls WHERE chat_id='vk:$a'" 1
docker compose start gateway
stack_wait stack_healthy gateway
stack_wait ready
send_event "$a" 6 click 1 73
sleep 2
[[ $(sql 'SELECT count(*) FROM chat_poll_votes') == 2 && $(wc -l <"$fixture/edits") == 3 ]]
stack_wait stack_healthy openclaw
echo 'Шлюз потерял квитанцию, повторного вызова правки нет'
[[ $(docker compose ps -q | wc -l) == 4 ]]
[[ $(docker compose ps -q penek) == "$bot" && $(docker compose ps -q gateway) == "$receiver" ]]
# Образ шлюза содержит только CLI. Загружаем модуль проверки отдельно.
tar -C "$root" -cf - src/gateway/choices.ts src/channels/vk/{normalize,rate-limit}.ts src/contracts/voice-message.ts |
  docker exec -i "$receiver" tar -C /tmp -xf -
docker exec -i "$receiver" node --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {registerHooks} from 'node:module';
registerHooks({resolve(name,context,next){
  return next(name.startsWith('.') && !name.endsWith('.ts') ? name+'.ts' : name, context);
}});
const {readButton}=await import('/tmp/src/gateway/choices.ts');
const live=new Database(process.env.DATABASE_PATH,{readonly:true});
await live.backup('/tmp/authority.sqlite');
live.close();
const db=new Database('/tmp/authority.sqlite');
const row=db.prepare("SELECT a.peer,a.cmid,a.generation,c.token FROM gateway_choices c JOIN gateway_actions a ON c.action=a.key WHERE a.peer=2000000005 AND a.state='confirmed' AND c.ordinal=1").get();
assert.ok(row);
const event={type:'message_event',group_id:42,object:{peer_id:row.peer,user_id:74,conversation_message_id:row.cmid,payload:{key:row.token},event_id:'retired'}};
const read=generation=>readButton(db,42,{check:()=>({generation,verified:true,allowed:true})},event);
assert.equal(read(row.generation+1),undefined);
assert.equal(read(row.generation).index,1);
assert.equal(read(row.generation),undefined);
db.close();
console.log('Проверены поколение кнопки и повтор');
JS
docker exec -i "$bot" node --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import Database from 'better-sqlite3';
import {readPoll,acceptVote} from './dist/storage/chat-polls.js';
import {pinMessage,recordPinRequest,readPinRequest,consumePin,finishPin} from './dist/storage/pin-requests.js';
import {revokeArchivedActions} from './dist/storage/restore-actions.js';
const live=new Database(process.env.DATABASE_PATH,{readonly:true});
await live.backup('/tmp/archived.sqlite');
const db=new Database('/tmp/archived.sqlite');
assert.deepEqual(db.prepare("SELECT chat_id,reference FROM message_attachments WHERE kind='video'").all(),[{chat_id:'vk:2000000005',reference:'74:187'}]);
const scope=db.prepare("SELECT chat_id AS chatId,generation FROM chat_polls WHERE chat_id='vk:2000000005'").get();
const id=db.prepare('SELECT question_id FROM chat_polls WHERE chat_id=?').pluck().get(scope.chatId);
const poll=readPoll(db,scope,id);
assert.deepEqual(poll.counts,[0,0]);
const vote={eventId:'expiry',sequence:100,userId:'vk:74',index:1};
const now=Date.now();
db.prepare('UPDATE chat_polls SET deadline=? WHERE question_id=?').run(now,id);
assert.equal(acceptVote(db,scope,id,vote,now),false);
assert.equal(acceptVote(db,scope,id,vote,now-1),true);
recordPinRequest(db,scope,{question:id,target:pinMessage(db,scope,poll.question),operation:'pin',previous:null,until:now+60000,buttons:true},poll.messageId);
const pin=readPinRequest(db,scope,poll.messageId);
assert.equal(consumePin(db,scope,pin,'vk:73','confirming'),true);
finishPin(db,scope,pin.promptId,'unknown');
assert.equal(consumePin(db,scope,pin,'vk:73','confirming'),false);
db.transaction(()=>revokeArchivedActions(db,live))();
for(const table of ['chat_polls','chat_poll_votes','pin_requests'])assert.equal(db.prepare('SELECT count(*) FROM '+table).pluck().get(),0);
assert.deepEqual(db.pragma('foreign_key_check'),[]);
db.close();
live.close();
console.log('На снимке проверены срок, неопределённый закреп и отзыв прав при восстановлении');
JS
[[ $(wc -l <"$fixture/edits") == 3 ]]
if grep -E '"peer_id":74,.*(собираемся|в пятницу|keyboard|attachment)' "$fixture/answers.jsonl"; then exit 1; fi
# Сверка после тайм-аута читает ту же правку, не отправляя её снова.
# Первый обычный вход после переподключения подтверждает доступность группы.
send_event "$a" 55 /status '' 74
await_state "SELECT displayed FROM chat_polls WHERE chat_id='vk:$a' AND pending IS NULL" 4
[[ $(wc -l <"$fixture/edits") == 3 ]]
echo 'После восстановления шлюза подтверждена та же правка'
