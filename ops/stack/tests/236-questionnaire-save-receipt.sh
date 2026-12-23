#!/usr/bin/env bash
# Только одноразовые данные. Локальная проверка с установленным ранее образом для отката.
set -euo pipefail
if [[ ${1:-} == --isolated ]]; then set -- --isolated gateway; fi
source "$(dirname "$0")/lab.sh"
[[ $project =~ ^penek182-[a-z0-9]{8}$ && -z $(docker compose config --networks) ]]
[[ -s "$work/vk-fixture/vk-provider.mjs" && -f "$root/dist/app/submitted-questionnaire.js" ]]
[[ -z $(find "$root/dist" -type l -print -quit) ]]
fixture=$work/vk-fixture
mock_service_wording
# На время проверки подключаем собранные модули Пенька, оставляя прежний образ для возврата.
mkdir "$work/checked"
cp -a "$root/dist" "$work/checked/"
chmod -R a+rX "$work/checked"
cat >"$work/checked/wording.mjs" <<'JS'
import assert from 'node:assert/strict';
import {existsSync,writeFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
globalThis.fetch = async (url,init)=>{
  assert.equal(String(url),'https://opencode.ai/inference/go/openai/v1/chat/completions');
  const data=JSON.parse(JSON.parse(init.body).messages.at(-1).content);
  const record=data.submission;
  let content='Сверимся!\n{{data}}';
  if(record){
    assert.doesNotMatch(JSON.stringify(data),/Лариса|Кострома|vk:7[34]/u);
    if(record.outcome==='duplicate')content='Повторно ничего не записал.';
    else if(record.outcome==='denied')content='Нет доступа к записи.';
    else{
      assert.equal(record.outcome,'saved');
      assert.equal(record.recorded,2);
      if(existsSync('/tmp/wait-before-wording')){
        writeFileSync('/tmp/after-write','done');
        for(let i=0;i<900&&existsSync('/tmp/wait-before-wording');i++)await pause(100);
      }
      content='Сохранил {{data}} поля анкеты.';
    }
  }
  return Response.json({id:'lab',model:'test',usage:{prompt_tokens:100,completion_tokens:12},choices:[{finish_reason:'stop',message:{role:'assistant',content}}]});
};
JS
chmod 0444 "$work/checked/wording.mjs"
cp compose.yaml "$work/previous.json"
python3 - "$work" <<'PY'
from pathlib import Path
import sys,json
p=Path('compose.yaml')
cfg=json.loads(p.read_text())
assert cfg['name'].startswith('penek182-')
assert [k for k,v in cfg['services'].items() if v['environment'].get('BOT_BACKUP_SCHEDULE')=='internal']==['penek']
bot=cfg['services']['penek']
assert bot['network_mode']=='none'
root=Path(sys.argv[1])/'checked'
for mount in bot['volumes']:
 if mount['target']=='/opt/persona-provider.mjs':
  mount['source']=str(root/'wording.mjs')
bot['volumes'].append(dict(type='bind',source=str(root/'dist'),target='/opt/awesome-bot-app/dist',read_only=True))
p.write_text(json.dumps(cfg))
PY
docker compose up -d --wait --wait-timeout 240
[[ $(docker compose ps -q gateway | wc -l) == 1 ]]
bot() { docker compose exec -T penek "$@"; }
sql() { bot sh -ec 'sqlite3 -readonly -cmd ".timeout 3000" "$DATABASE_PATH" "$1"' sh "$1"; }
eq_sql() { [[ $(sql "$1") == "$2" ]]; }
online() { docker compose exec -T gateway node dist/gateway/cli.js status | grep -q '"penek":true'; }
send_event() { node "$root/ops/gateway/tests/fixture.mjs" "$fixture" "$@"; }
form() {
 node --input-type=module - "$fixture" "$1" "$2" "$3" <<'JS'
import {appendFileSync,readFileSync} from 'node:fs';
const [path,n,user,answer]=process.argv.slice(2);
const id=Number(n), peer_id=2000000004;
const file=path+'/pages.jsonl';
const original=answer && readFileSync(file,'utf8').trim().split('\n').flatMap(JSON.parse)
  .map(e=>e.object.message).find(m=>m.peer_id===peer_id && m.conversation_message_id===Number(answer));
if(answer&&!original)throw Error('Нет исходника');
const message={id,peer_id,from_id:Number(user),date:Math.floor(Date.now()/1000),out:0,
  conversation_message_id:id,text:answer?'/сохранить-анкету':'Имя: Лариса\nГород (только боту): Кострома',
  ...(answer&&{reply_message:original})};
appendFileSync(file,JSON.stringify([{type:'message_new',group_id:42,object:{message}}])+'\n');
JS
}
count() { [[ $(grep -Fc "$1" "$fixture/answers.jsonl" || :) == "$2" ]]; }
stack_wait online
bot sh -c 'cat >/tmp/disclosure.json' <<'JSON'
{"provider":"OpenCode Go","profileNotice":"Только тестовые профили в этой беседе.","dataPolicy":"Только синтетические данные","storagePolicy":"Удаление после проверки","detailsText":"Тестовый провайдер","detailsUrl":"https://example.test/disclosure/1","ownerContact":"владелец стенда","change":"material"}
JSON
bot node dist/app/cli.js set-disclosure /tmp/disclosure.json
chat=2000000004
send_event "$chat" 1 /status
stack_wait eq_sql "SELECT count(*) FROM chat_connections WHERE chat_id='vk:$chat'" 1
if ! eq_sql "SELECT state FROM chat_connections WHERE chat_id='vk:$chat'" active; then
 bot node dist/app/cli.js resolve-chat "vk:$chat" --new
fi
stack_wait eq_sql "SELECT count(*) FROM disclosure_publications WHERE chat_id='vk:$chat' AND state='delivered' AND kind='introduction'" 1
stack_wait eq_sql "SELECT count(*) FROM chat_connections WHERE chat_id='vk:$chat' AND state='active' AND creator_id='vk:73' AND creator_applied=1" 1
sleep 2
fields="SELECT count(*) FROM profile_facts WHERE chat_id='vk:$chat' AND source_kind='self' AND change_kind='set'"
idle="SELECT count(*) FROM queue_jobs WHERE state IN ('queued','running')"
docker compose stop cabinet
form 2 74 ''
form 3 74 2
stack_wait count 'Сохранил 2 поля анкеты' 1
stack_wait eq_sql "$fields AND user_id='vk:74' AND source_message_id='2'" 2
stack_wait eq_sql "$idle" 0
form 4 74 2
stack_wait count 'Повторно ничего не записал' 1
stack_wait eq_sql "$idle" 0
eq_sql "$fields" 2
docker compose start cabinet
docker compose stop openclaw
bot touch /tmp/wait-before-wording
form 5 73 ''
form 6 73 5
stack_wait bot test -f /tmp/after-write
eq_sql "$fields AND source_message_id='5'" 2
# Изменяем только согласие искусственного участника в одноразовой базе Пенька.
bot sh -ec 'sqlite3 -cmd ".timeout 4000" "$DATABASE_PATH" "$1"' sh \
  "INSERT INTO personal_profile_choices(chat_id,generation,user_id,disabled_at) SELECT chat_id,generation,'vk:73',unixepoch()*1000 FROM chat_connections WHERE chat_id='vk:$chat'"
bot rm /tmp/wait-before-wording /tmp/after-write
stack_wait eq_sql "$idle" 0
count 'Сохранил 2 поля анкеты' 1
echo 'Отзыв доступа остановил публикацию.'
docker compose start openclaw
bot touch /tmp/wait-before-wording
form 7 74 ''
form 8 74 7
stack_wait bot test -f /tmp/after-write
eq_sql "$fields AND source_message_id='7'" 2
docker compose stop -t 3 penek
docker compose restart gateway
stack_wait stack_healthy openclaw
# Владелец привязывает только тестовую личку и запрашивает контрольное слово.
sed '/^check_running_cancel()/,$d' "$root/ops/gateway/tests/scenarios.sh" >"$work/private.sh"
cat >>"$work/private.sh" <<'SUB'
bind_owner 30
send 73 31 'Прочитай check-115.txt, назови контрольное слово. Запрос 31.'
SUB
bash "$work/private.sh" gateway "$fixture" "$root"
stack_wait count 'брусника-179-' 1
docker compose up -d --no-deps --force-recreate --wait --wait-timeout 150 penek
stack_wait online
stack_wait eq_sql "$idle" 0
eq_sql "$fields AND source_message_id='7'" 2
# При возобновлении первым сообщением может быть объявление обновления условий.
send_event "$chat" 9 'Контроль доступности' '' '' 74
stack_wait eq_sql "SELECT count(*) FROM disclosure_publications WHERE chat_id='vk:$chat' AND state='delivered' AND kind='update'" 1
form 10 74 7
# При новой редакции согласия оригинал до уведомления недоступен для новой записи.
stack_wait count 'Нет доступа к записи' 1
count 'Повторно ничего не записал' 1
stack_wait eq_sql "$idle" 0
eq_sql "$fields" 6
count 'Сохранил 2 поля анкеты' 1
if grep -Eq 'Кострома|Лариса' "$fixture/answers.jsonl"; then echo "В ответ попало поле анкеты." >&2; exit 1; fi
echo 'Прерывание после записи не дало повторной записи или выдачи.'
docker compose stop penek
cp "$work/previous.json" compose.yaml
docker compose up -d --no-deps --force-recreate --wait --wait-timeout 150 penek
stack_wait online
eq_sql "$fields" 6
send_event 74 40 /помощь
stack_wait count 'Доступные команды' 1
eq_sql "$fields" 6
count 'Сохранил 2 поля анкеты' 1
[[ $(docker compose ps -q | wc -l) == 4 ]]
echo 'Предыдущая версия читает ту же БД. Четыре сервиса восстановлены.'
