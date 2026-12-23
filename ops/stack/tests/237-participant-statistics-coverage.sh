#!/usr/bin/env bash
# Изолированный кандидат поверх совместимого образа без миграции 131.
set -euo pipefail
if [[ ${1:-} == --isolated ]]; then set -- --isolated gateway; fi
source "$(dirname "$0")/lab.sh"
[[ $project =~ ^penek182-[a-z0-9]{8}$ && -z $(docker compose config --networks) ]]
[[ -f "$root/dist/storage/migrations/131-participant-recheck.js" && -z $(find "$root/dist" -type l -print -quit) ]]
fixture=$work/vk-fixture
mock_service_wording
cp compose.yaml "$work/previous.json"
cp -a "$root/dist" "$work/checked"
chmod -R a+rX "$work/checked"
# Номера из старой истории не должны попасть в поток входящих.
cat >>"$fixture/vk-provider.mjs" <<'JS'
const initialRequest=APIRequest.prototype.make;
APIRequest.prototype.make=async function(){
 const peer=Number(this.params.peer_id);
 if(this.method!=='messages.getByConversationMessageId'||![2000000004,2000000005].includes(peer))
   return initialRequest.call(this);
 const ids=String(this.params.conversation_message_ids).split(',').map(Number);
 if(!ids.every(id=>id>=7000&&id<=7202))return initialRequest.call(this);
 if(ids.length>100||new Set(ids).size!==ids.length)throw Error('Неверный размер страницы.');
 const base='/tmp/vk-fixture/';
 const date=Number(readFileSync(base+'time','utf8'));
 appendFileSync(base+'batches',JSON.stringify({at:Date.now(),peer,ids})+'\n');
 if(peer===2000000004 && ids[0]===7100 && !existsSync(base+'resume')){
   appendFileSync(base+'held','held');
   await pause(60000);
 }
 const items=ids.filter(id=>id!==7202).map(id=>({id,conversation_message_id:id,peer_id:peer,from_id:74,
   date,text:'закрытая строка',out:0,deleted:id===7201?1:0}));
 return {response:list(items)};
};
JS
bot() { docker compose exec -T penek "$@"; }
sql() { bot sh -ec 'sqlite3 -readonly -cmd ".timeout 5000" "$DATABASE_PATH" "$1"' sh "$1"; }
write_fixture() { bot sh -ec 'sqlite3 -cmd ".timeout 5000" -cmd "PRAGMA foreign_keys=ON" "$DATABASE_PATH" "$1"' sh "$1"; }
expect_sql() { [[ $(sql "$1") == "$2" ]]; }
online() { docker compose exec -T gateway node dist/gateway/cli.js status | grep -q '"penek":true'; }
send() { node "$root/ops/gateway/tests/fixture.mjs" "$fixture" "$@"; }
docker compose up -d --wait --wait-timeout 240
stack_wait online
expect_sql "SELECT count(*) FROM sqlite_master WHERE name='participant_history_rechecks'" 0
bot sh -c 'cat >/tmp/disclosure.json' <<'JSON'
{"provider":"OpenCode Go","dataPolicy":"Синтетические данные","storagePolicy":"Удаление после проверки","detailsText":"Учебный стенд","detailsUrl":"https://example.test/disclosure/1","ownerContact":"владелец стенда","change":"material"}
JSON
bot node dist/app/cli.js set-disclosure /tmp/disclosure.json
for peer in 2000000004 2000000005; do
 send "$peer" 1 /status
 stack_wait expect_sql "SELECT count(*) FROM chat_connections WHERE chat_id='vk:$peer'" 1
 if ! expect_sql "SELECT state FROM chat_connections WHERE chat_id='vk:$peer'" active; then
   bot node dist/app/cli.js resolve-chat "vk:$peer" --new
 fi
 stack_wait expect_sql "SELECT count(*) FROM participant_activity_collection WHERE chat_id='vk:$peer'" 1
done
bot sh -ec 'sqlite3 -cmd ".timeout 5000" "$DATABASE_PATH" ".backup $DATABASE_PATH.before237"'
docker compose stop penek
sed '/^check_running_cancel()/,$d' "$root/ops/gateway/tests/scenarios.sh" >"$work/private.sh"
cat >>"$work/private.sh" <<'SUB'
bind_owner 20
send 73 21 'Прочитай check-115.txt, назови контрольное слово. Запрос 21.'
SUB
bash "$work/private.sh" gateway "$fixture" "$root"
stack_wait grep -q 'брусника-179-' "$fixture/answers.jsonl"
echo 'Личка доступна при остановке Пенька.'
python3 - "$work" <<'PY'
import pathlib,sys,json
path=pathlib.Path('compose.yaml')
cfg=json.loads(path.read_text())
assert cfg['name'].startswith('penek182-') and all(s['network_mode']=='none' for s in cfg['services'].values())
assert [k for k,s in cfg['services'].items() if s['environment'].get('BOT_BACKUP_SCHEDULE')=='internal']==['penek']
cfg['services']['penek']['volumes'].append(dict(type='bind',source=sys.argv[1]+'/checked',target='/opt/awesome-bot-app/dist',read_only=True))
path.write_text(json.dumps(cfg))
PY
docker compose up -d --no-deps --force-recreate --wait --wait-timeout 180 penek
stack_wait online
resume_groups() {
 for peer in 2000000004 2000000005; do
   if expect_sql "SELECT state FROM chat_connections WHERE chat_id='vk:$peer'" uncertain; then
     bot node dist/app/cli.js resolve-chat "vk:$peer" --continue
   fi
   stack_wait expect_sql "SELECT state FROM chat_connections WHERE chat_id='vk:$peer'" active
 done
}
resume_groups
docker compose stop cabinet
stamp=$(date +%s)
echo "$stamp" >"$fixture/time"
seed() {
 local peer=$1 last=$2
 write_fixture "BEGIN IMMEDIATE;
 UPDATE chats SET enabled=1,created_at=$stamp*1000 WHERE chat_id='vk:$peer';
 WITH RECURSIVE seq(n) AS (VALUES(7000) UNION ALL SELECT n+1 FROM seq WHERE n<$last)
 INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp,sender_bot)
 SELECT 'vk:$peer',CAST(n AS TEXT),'vk:74','Иван','user','закрытая строка',$stamp*1000,0 FROM seq;
 INSERT INTO connection_source_boundaries SELECT chat_id,generation,40,
 (SELECT max(id) FROM messages WHERE chat_id='vk:$peer'),0,0,0 FROM chat_connections WHERE chat_id='vk:$peer'
 ON CONFLICT(chat_id) DO UPDATE SET revision=excluded.revision,message_floor=excluded.message_floor;
 COMMIT;"
}
checked() {
 sql "SELECT count(*) FROM participant_history_receipts r JOIN connection_source_boundaries b USING(chat_id,generation)
 JOIN messages m ON m.id=r.message_id WHERE b.chat_id='vk:$1' AND r.boundary_revision=b.revision AND cast(m.platform_message_id AS INTEGER) BETWEEN 7000 AND 7202"
}
matches() { [[ $(checked "$1") == "$2" ]]; }
seed 2000000004 7202
stack_wait test -s "$fixture/held"
matches 2000000004 100
docker compose stop -t 3 gateway
matches 2000000004 100
docker compose start cabinet
docker compose stop openclaw
touch "$fixture/resume"
docker compose start gateway
stack_wait online
resume_groups
seed 2000000005 7002
stack_wait matches 2000000005 3
stack_wait matches 2000000004 201
expect_sql "SELECT count(*) FROM participant_history_missing WHERE chat_id='vk:2000000004' AND reason='unavailable'" 1
expect_sql "SELECT count(*) FROM participant_history_missing WHERE chat_id='vk:2000000004' AND reason='excluded'" 1
echo 'Сверка продолжилась после разрыва, результаты двух бесед разделены.'
write_fixture "UPDATE connection_source_boundaries SET revision=revision+1 WHERE chat_id='vk:2000000005'"
stack_wait matches 2000000005 3
matches 2000000004 201
gen=$(sql "SELECT generation FROM chat_connections WHERE chat_id='vk:2000000005'")
write_fixture "UPDATE chat_connections SET state='uncertain',pause_reason='startup' WHERE chat_id='vk:2000000005'"
bot node dist/app/cli.js resolve-chat vk:2000000005 --new
[[ $(sql "SELECT generation FROM chat_connections WHERE chat_id='vk:2000000005'") != "$gen" ]]
expect_sql "SELECT count(*) FROM participant_history_receipts WHERE chat_id='vk:2000000005'" 0
matches 2000000004 201
python3 - "$fixture/batches" <<'PY'
import json,sys
rows=[json.loads(s) for s in open(sys.argv[1])]
assert all(len(r['ids'])<=100 for r in rows)
assert all(b['at']-a['at']>=2000 for a,b in zip(rows,rows[1:]))
assert sum(r['peer']==2000000005 for r in rows)>=2
print('Проверены интервалы между',len(rows),'порциями')
PY
docker compose stop penek
cp "$work/previous.json" compose.yaml
docker compose run --rm --no-deps -T --entrypoint sh penek -ec '
 test -s "$DATABASE_PATH.before237"
 sqlite3 "$DATABASE_PATH" ".restore $DATABASE_PATH.before237"'
docker compose start openclaw
docker compose up -d --no-deps --force-recreate --wait --wait-timeout 180 penek
stack_wait online
expect_sql "SELECT count(*) FROM sqlite_master WHERE name='participant_history_rechecks'" 0
expect_sql "PRAGMA integrity_check" ok
stack_wait stack_healthy openclaw
[[ $(docker compose ps -q | wc -l) == 4 && $(docker compose ps -q gateway | wc -l) == 1 ]]
echo 'Проверен возврат на прежнюю версию и снимок до миграции.'
