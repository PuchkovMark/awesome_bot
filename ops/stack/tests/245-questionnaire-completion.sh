#!/usr/bin/env bash
# Вся переписка, ключи и ответы модели вымышлены. У контейнеров нет сети.
set -euo pipefail
if [[ ${1:-} == --isolated ]]; then set -- --isolated gateway; fi
source "$(dirname "$0")/lab.sh"
trap 'echo "Ошибка стенда в строке $LINENO" >&2' ERR
[[ $project =~ ^penek182-[a-z0-9]{8}$ && -z $(docker compose config --networks) ]]
fixture=$work/vk-fixture
[[ -s $fixture/vk-provider.mjs && -f $root/dist/core/questionnaire/intent.js ]]
[[ -z $(find "$root/dist" -type l -print -quit) ]]
mock_service_wording
mkdir "$work/checked"
cp -a "$root/dist" "$work/checked/"
cat >"$work/checked/wording.mjs" <<'JS'
import {existsSync,writeFileSync} from 'node:fs';
import {setTimeout as pause} from 'node:timers/promises';
import assert from 'node:assert/strict';
globalThis.fetch=async(url,init)=>{
  assert.equal(String(url),'https://opencode.ai/inference/go/openai/v1/chat/completions');
  const {messages}=JSON.parse(init.body);
  const prompt=messages[0].content;
  let data;
  try { data=JSON.parse(messages.at(-1).content); } catch { data={}; }
  let content='Сверимся!\n{{data}}';
  if(Array.isArray(data.questions)&&typeof data.answer==='string'){
    const first=data.answer.includes('Ира');
    if(prompt.includes('Определи цель автора')){
      content=JSON.stringify({intent:data.answer.includes('моя где')?'view_self':'answers'});
    } else {
      if(first){
        writeFileSync('/tmp/extraction','1');
        for(let i=0;i<900&&existsSync('/tmp/hold');i++) await pause(100);
      }
      content=JSON.stringify(Object.fromEntries(data.questions.map(({position})=>[position,position===2?(first?'Ира':'Саша'):null])));
    }
  }else if(data.submission){
    assert.equal(data.submission.recorded,1);
    assert.ok(!JSON.stringify(data).match(/Ира|Саша|vk:7[34]/u));
    content='Частично сохранил {{data}} поле.';
  }
  return Response.json({id:'lab',model:'test',usage:{prompt_tokens:100,completion_tokens:12},choices:[{finish_reason:'stop',message:{role:'assistant',content}}]});
};
JS
# Измеряем рабочий вызов в одноразовой копии шлюза, сохраняя таймаут.
python3 - "$work/checked" <<'PY'
from pathlib import Path
import sys,json
root=Path(sys.argv[1])
path=root/'dist/gateway/peers.js'
src=path.read_text()
line="const status = await peer.call('pulse', options.status(), 1400);"
assert src.count(line)==1
path.write_text("import {appendFileSync} from 'node:fs';\n"+src.replace(line,
 "const start245=performance.now();"+line+"appendFileSync('/tmp/vk-fixture/pulse',String(performance.now()-start245)+'\\n');"))
p=Path('compose.yaml')
cfg=json.loads(p.read_text())
services=cfg['services']
assert [k for k,v in services.items() if v['environment'].get('BOT_BACKUP_SCHEDULE')=='internal']==['penek']
assert all(v['network_mode']=='none' for v in services.values())
for role in ['penek','gateway']:
 svc=services[role]
 for mount in svc['volumes']:
  if mount['target']=='/opt/persona-provider.mjs':mount['source']=str(root/'wording.mjs')
 svc['volumes'].append(dict(type='bind',source=str(root/'dist'),target='/opt/awesome-bot-app/dist',read_only=True))
p.write_text(json.dumps(cfg))
PY
chmod -R a+rX "$work/checked"
docker compose up -d --wait --wait-timeout 240
[[ $(docker compose ps -q gateway | wc -l) == 1 ]]
bot() { docker compose exec -T penek "$@"; }
sql() { bot sh -ec 'sqlite3 -readonly -cmd ".timeout 3000" "$DATABASE_PATH" "$1"' sh "$1"; }
eq_sql() { [[ $(sql "$1") == "$2" ]]; }
online() { docker compose exec -T gateway node dist/gateway/cli.js status | grep -q '"penek":true'; }
send_event() { node "$root/ops/gateway/tests/fixture.mjs" "$fixture" "$@"; }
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
sleep 2
forms="SELECT count(*) FROM questionnaire_progress WHERE chat_id='vk:$chat'"
facts="SELECT count(*) FROM questionnaire_answer_facts WHERE chat_id='vk:$chat'"
idle="SELECT count(*) FROM queue_jobs WHERE state IN ('queued','running')"
echo 'Проверка двух открытий и вопроса о просмотре'
send_event "$chat" 2 /анкета
send_event "$chat" 3 /анкета '' '' 74
stack_wait eq_sql "$forms AND state='active'" 2
send_event "$chat" 200004 '[club42|Пенёк] а моя где'
stack_wait count 'Чтобы посмотреть свои ответы' 1
eq_sql "$forms AND state='active'" 2
eq_sql "$facts" 0
echo 'Проверка связи при задержке обработки'
bot touch /tmp/hold
send_event "$chat" 200005 '[club42|Пенёк] меня зовут Ира'
stack_wait bot test -f /tmp/extraction
send_event "$chat" 200006 '[club42|Пенёк] меня зовут Саша' '' '' 74
stack_wait eq_sql "$forms AND state='processing'" 2
sleep 3
online
eq_sql "$facts" 0
bot rm /tmp/hold
stack_wait eq_sql "$forms AND state='completed'" 2
stack_wait eq_sql "$idle" 0
eq_sql "$facts" 2
eq_sql "SELECT count(*) FROM questionnaire_answer_facts a JOIN profile_facts f ON f.id=a.fact_id
 WHERE a.position=2 AND ((a.user_id='vk:73' AND f.value='Ира') OR (a.user_id='vk:74' AND f.value='Саша'))" 2
count 'Пенёк недоступен' 0
python3 - "$fixture/pulse" <<'PY'
import math,statistics,sys
data=sorted(map(float,open(sys.argv[1])))
assert len(data)>=3 and max(data)<1400
print('pulse ms',len(data),statistics.median(data),data[math.ceil(.95*len(data))-1],max(data))
PY
echo 'Проверка остановки, повтора страницы и возврата'
docker compose stop -t 10 penek
send_event "$chat" 200007 'Обычная фраза'
send_event "$chat" 200008 '[club42|Пенёк] /анкета удалить'
stack_wait count 'Пенёк недоступен' 1
send_event "$chat" 200008 '[club42|Пенёк] /анкета удалить'
send_event 74 9 '/помощь'
stack_wait count 'Пенёк недоступен' 2
docker compose up -d --no-deps --wait --wait-timeout 150 penek
stack_wait online
send_event "$chat" 200010 'Контроль доступности' '' '' 74
stack_wait eq_sql "SELECT count(*) FROM disclosure_publications WHERE chat_id='vk:$chat' AND state='delivered' AND kind='update'" 1
send_event "$chat" 200011 '/анкета показать' '' '' 74
stack_wait count 'Саша' 1
eq_sql "$facts" 2
eq_sql "SELECT count(*) FROM messages WHERE chat_id='vk:$chat' AND platform_message_id IN ('200007','200008') AND role='user'" 0
count 'Пенёк недоступен' 2
count 'Удалить вашу анкету' 0
echo 'После возврата доступны оба ответа. Пропущенное удаление не запущено.'
