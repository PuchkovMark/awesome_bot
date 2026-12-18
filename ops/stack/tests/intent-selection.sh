#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
cp "$root/ops/stack/tests/intent-selection.mjs" "$work/intent.mjs"
chmod 0444 "$work/intent.mjs"
# Для проверки локальной сборки копируем только результат компиляции, без ключей и рабочего каталога.
if [[ ${1:-} == weather || ${1:-} == local || ${1:-} == memes ]]; then
  [[ -f "$root/dist/weather/open-meteo.js" && -z $(find "$root/dist" -type l -print -quit) ]]
  cp -R "$root/dist" "$work/dist"
  chmod -R a+rX "$work/dist"
fi
if [[ ${1:-} == weather ]]; then
  cp "$root/tests/fixtures/weather.ts" "$work/weather.ts"
  chmod 0444 "$work/weather.ts"
fi
node --input-type=module - "$work/intent.mjs" "${1:-}" "$work" <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const cfg=JSON.parse(readFileSync('compose.yaml'));
assert.match(cfg.name,/^penek182-[a-z0-9]{8}$/);
assert.ok(Object.values(cfg.services).every(s=>s.network_mode==='none'));
assert.equal(Object.values(cfg.services).filter(s=>s.environment.BOT_BACKUP_SCHEDULE==='internal').length,1);
cfg.services.penek.command=['node','--import=/opt/intent.mjs','dist/app/bot-supervisor.js','start'];
cfg.services.penek.volumes.push({type:'bind',source:process.argv[2],target:'/opt/intent.mjs',read_only:true});
const mode=process.argv[3];
if(mode==='weather'||mode==='local'||mode==='memes')
  cfg.services.penek.volumes.push({type:'bind',source:process.argv[4]+'/dist',target:'/opt/awesome-bot-app/dist',read_only:true});
if(mode==='weather'){
  cfg.services.penek.environment.WEB_SEARCH_ENABLED='1';
  cfg.services.penek.volumes.push({type:'bind',source:process.argv[4]+'/weather.ts',target:'/opt/weather.ts',read_only:true});
}
writeFileSync('compose.yaml',JSON.stringify(cfg));
JS
docker compose up -d --wait --wait-timeout 160
bot=$(docker compose ps -q penek)
receiver=$(docker compose ps -q gateway)
ready() { docker exec "$receiver" node dist/gateway/cli.js status | grep -q '"penek":true'; }
sql() { docker exec "$bot" sh -ec 'sqlite3 -cmd ".timeout 2500" -readonly "$DATABASE_PATH" "$1"' sh "$1"; }
cli() { docker exec "$bot" node dist/app/cli.js "$@"; }
send_event() { node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" 2000000004 "$@"; }
connected() { [[ -n $(sql 'SELECT state FROM chat_connections') ]]; }
known() { [[ $(sql "SELECT count(*) FROM messages WHERE text LIKE '%Журавль-194%'") != 0 ]]; }
answered() { [[ $(grep -Fc 'Подтверждено по журналу' "$work/vk-fixture/answers.jsonl" || :) == "$1" ]]; }
question() {
  local author=73
  local text='Что отмечено в записи о светофоре'
  # Владелец уже исчерпал три обращения в минуту. Продолжает второй участник.
  if (( $1 >= 6 )); then author=74; fi
  if (( $1 % 2 == 0 )); then text='На ком у нас светофор'; fi
  send_event "$1" "[club42|Пенёк] $text, проверка $1?" '' '' "$author"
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
if [[ ${1:-} == weather ]]; then
  docker compose restart penek
  stack_wait stack_healthy penek
  stack_wait ready
  # После перезапуска нужен входящий сигнал для повторной проверки прав на отправку.
  send_event 2 /status
  informed() { grep -q 'Обновились условия работы Пенька' "$work/vk-fixture/answers.jsonl"; }
  stack_wait informed
  node --input-type=module - "$work/vk-fixture/answers.jsonl" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const rows = readFileSync(process.argv[2], 'utf8').trim().split('\n').map(line => JSON.parse(line));
for (const title of ['Пенёк подключён к беседе.', 'Обновились условия работы Пенька.']) {
  const sent = rows.filter(row => row.peer_id === 2000000004 && row.text.startsWith(title));
  assert.equal(sent.length, 1);
  const [row] = sent;
  assert.ok(!row.attachment && !row.attachments?.length);
  assert.ok(row.text.length < 280 && row.text.includes('через внешние сервисы'));
  assert.doesNotMatch(row.text, /https?:|Open-Meteo|OpenCode|OpenAI|Тестовые подробности/);
}
JS
  docker exec "$bot" touch /tmp/intent-weather
  weather_answers() { [[ $(grep -Fc 'Ощущается как −13,8' "$work/vk-fixture/answers.jsonl" || :) == "$1" ]]; }
  docker compose stop cabinet
  send_event 3 '[club42|Пенёк] Как одеться сегодня в Воронеже?'
  stack_wait weather_answers 1
  docker compose stop openclaw
  send_event 4 '[club42|Пенёк] А что по ощущениям?'
  stack_wait weather_answers 2
  [[ $(grep -Fc 'https://open-meteo.com/' "$work/vk-fixture/answers.jsonl") == 2 ]]
  docker exec "$bot" touch /tmp/intent-outage
  send_event 5 '[club42|Пенёк] А в Туле?'
  outage() { grep -q 'Тула. Прогноз недоступен' "$work/vk-fixture/answers.jsonl"; }
  stack_wait outage
  docker exec "$bot" rm /tmp/intent-weather /tmp/intent-outage
  docker compose stop -t 3 gateway
  docker compose start gateway
  stack_wait stack_healthy gateway
  stack_wait ready
  send_event 5 '[club42|Пенёк] А в Туле?'
  send_event 6 'За светофор отвечает Журавль-194'
  stack_wait known
  # Установление создателя при первой сверке меняет ревизию подключения.
  # Проверяем запрос после подтверждения прав, не полагаясь на скорость машины.
  permissions_ready() { [[ $(sql "SELECT count(*) FROM chat_connections WHERE chat_id='vk:2000000004' AND state='active' AND creator_id='vk:73' AND creator_applied=1") == 1 ]]; }
  stack_wait permissions_ready
  question 7
  stack_wait answered 1
  weather_answers 2
  [[ $(grep -Fc 'Тула. Прогноз недоступен' "$work/vk-fixture/answers.jsonl") == 1 ]]
  [[ $(docker exec "$bot" grep -cx get_weather /tmp/intent-check) == 3 ]]
  [[ $(docker exec "$bot" grep -cx forecast /tmp/intent-check) == 2 ]]
  [[ $(docker compose ps -q gateway) == "$receiver" ]]
  if docker exec "$bot" grep -qx unexpected /tmp/intent-check; then exit 1; fi
  echo 'Три чтения погоды, два запроса с учётом отказа. История после возврата шлюза без дублей.'
  exit 0
fi
if [[ ${1:-} == memes ]]; then
  docker exec "$bot" touch /tmp/intent-meme
  # До отправки наблюдаем только имитатор VK. Проверка БД не должна
  # конкурировать с транзакциями подготовки и публикации в том же процессе.
  confirmed_meme() {
    [[ $(grep -Fc 'photo-42_322' "$work/vk-fixture/answers.jsonl" || :) == "$1" ]] || return 1
    [[ $(sql "SELECT count(*) FROM web_photo_publications WHERE receipt IS NOT NULL") == "$1" ]]
  }
  joke() { send_event "$1" '[club42|Пенёк] Сделай мем про переносы встречи'; }
  docker compose stop cabinet
  joke 2
  stack_wait confirmed_meme 1
  docker compose start cabinet
  stack_wait stack_healthy cabinet
  docker compose stop openclaw
  # Повторяем исходное событие вместе с датой, как при повторной доставке.
  node --input-type=module - "$work/vk-fixture/pages.jsonl" <<'JS'
import { appendFileSync, readFileSync } from 'node:fs';
const file = process.argv[2];
const replay = readFileSync(file, 'utf8').trim().split('\n').find(line =>
  JSON.parse(line).some(update => update.object.message.conversation_message_id === 2));
if (!replay) throw Error('Нет исходного события для повтора');
appendFileSync(file, replay + '\n');
JS
  joke 3
  stack_wait confirmed_meme 2
  [[ $(sql "SELECT count(DISTINCT meme_scene) FROM web_photo_publications WHERE receipt IS NOT NULL") == 2 ]]
  [[ $(docker exec "$bot" grep -cx make_meme /tmp/intent-check) == 2 ]]
  [[ $(docker compose ps -q gateway) == "$receiver" ]]
  node --input-type=module - "$work/vk-fixture/answers.jsonl" <<'JS'
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const rows=readFileSync(process.argv[2],'utf8').trim().split('\n').map(s=>JSON.parse(s))
  .filter(r=>[2,3].includes(r.reply_message?.conversation_message_id));
assert.deepEqual(rows.map(r=>r.attachment),['photo-42_322','photo-42_322']);
assert.ok(rows.every(r=>r.peer_id===2000000004 && r.text===''));
assert.equal(new Set(rows.map(r=>r.random_id)).size,2);
JS
  echo 'Доставлены два фото без дублей и подписей при остановке кабинета и OpenClaw.'
  exit 0
fi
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
if docker exec "$bot" grep -qx unexpected /tmp/intent-check; then exit 1; fi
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

# Сценарная модель выбирает паузу. Проверяем действие в БД и доставку, а не понимание модели.
send_event 8 '/режим активный'
active() { [[ $(sql 'SELECT response_mode FROM chats') == active ]]; }
stack_wait active
docker exec "$bot" touch /tmp/intent-pause
request_pause() { send_event 9 '[club42|Пенёк] Дай нам пока поговорить самим' '' '' 74; }
before=$(date +%s%3N)
request_pause
confirmed() { grep -q 'на паузе' "$work/vk-fixture/answers.jsonl"; }
stack_wait confirmed
pause_state() { sql "SELECT paused_until,next_participant_pause FROM chat_controls WHERE chat_id='vk:2000000004'"; }
saved=$(pause_state)
IFS='|' read -r until_time next_time <<< "$saved"
(( until_time >= before + 900000 && until_time <= $(date +%s%3N) + 900000 ))
(( next_time == until_time + 900000 ))
[[ $(docker exec "$bot" grep -cx pause_initiative /tmp/intent-check) == 1 ]]
if docker exec "$bot" grep -qx unexpected /tmp/intent-check; then exit 1; fi
docker compose restart penek
stack_wait stack_healthy penek
stack_wait ready
# /tmp находится в tmpfs и создаётся заново. После запуска модель вызываться не должна.
docker exec "$bot" touch /tmp/intent-check
# После восстановления позиции шлюза проверка доставки в группу может ещё идти.
# Служебное событие позволяет её повторить. Проверяем команду после фактического допуска.
started=$(docker inspect -f '{{.State.StartedAt}}' "$bot")
delivery_ready() {
  docker logs --since "$started" "$bot" 2>&1 | grep -F '"reason":"delivery_allowed"' >/dev/null
}
send_event 10 '/status'
stack_wait delivery_ready
request_pause
send_event 11 '/помолчи'
received() { [[ $(sql "SELECT count(*) FROM chat_control_commands WHERE chat_id='vk:2000000004' AND message_id IN (9,11)") == 2 ]]; }
stack_wait received
[[ $(pause_state) == "$saved" ]]
[[ $(sql 'SELECT count(*) FROM queue_jobs') == 6 ]]
docker exec "$bot" sh -ec 'test ! -s /tmp/intent-check'
echo 'Адресованная просьба включила паузу на 15 минут. Перезапуск, дубль и /помолчи сохранили оба срока.'
