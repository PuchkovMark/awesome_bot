#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
fixture=$work/vk-fixture
probe=$root/ops/stack/tests/chat-actions.mjs
cp "$probe" "$fixture/chat-actions.mjs"
# У специально созданной тестовой группы нет закреплений. Если VK не прислал
# это поле, шлюз обязан отказать в правке до подтверждения статуса.
cat >>"$fixture/chat-actions.mjs" <<'JS'
if (import.meta.url.startsWith('file:///tmp/vk-fixture/')) {
  const {APIRequest}=await import('file:///opt/awesome-bot-app/node_modules/vk-io/lib/index.mjs');
  const upload=globalThis.fetch;
  globalThis.fetch=async(input,init)=>{
    if(String(input)==='https://pu.vk.ru/fixture'){
      const file=(await new Request(input,init).formData()).get('file');
      if(file?.name!=='document.txt')throw Error('wrong document');
      const bytes=Buffer.from(await file.arrayBuffer());
      for(const n of [1,2,3,4,5,6]){
        const path=directory+'attempt-'+n;
        if(existsSync(path))continue;
        writeFileSync(path,bytes,{flag:'wx'});
        if(n<6&&!existsSync(directory+'document-outage'))return Response.json({error:n%2?'no_file':'no_file_no_tmp_dir'});
        return upload(input,init);
      }
      throw Error('extra upload');
    }
    return upload(input,init);
  };
  const send=APIRequest.prototype.make;
  APIRequest.prototype.make=async function(){
    const reply=await send.call(this);
    if(this.method==='messages.getConversationsById')reply.response.items[0].chat_settings.pinned_messages_count=0;
    // VK присылает message_edit и на правку самого Пенька. Первая отметка
    // доходит через Long Poll раньше подтверждения той же правки.
    if(this.method==='messages.edit' && Number(this.params.peer_id)===2000000004){
      const object={peer_id:Number(this.params.peer_id),conversation_message_id:Number(this.params.cmid)};
      appendFileSync(directory+'pages.jsonl',JSON.stringify([{type:'message_edit',group_id:42,object}])+'\n');
      if(String(this.params.message).includes('1 из 4'))await pause(1700);
    }
    return reply;
  };
}
JS
chmod 0444 "$fixture/chat-actions.mjs"
if [[ ${1:-} == local ]]; then
  [[ -f "$root/dist/channels/vk/document-upload.js" && -z $(find "$root/dist" -type l -print -quit) ]]
  for role in gateway penek; do
    cp -R "$root/dist" "$work/dist-$role"
    chmod -R a+rX "$work/dist-$role"
  done
fi
node --input-type=module - "$fixture/chat-actions.mjs" "$root/ops/stack/tests/long-tasks.mjs" "${1:-}" "$work" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const cfg=JSON.parse(readFileSync('compose.yaml'));
assert.match(cfg.name,/^penek182-[a-z0-9]{8}$/);
assert.ok(Object.values(cfg.services).every(s=>s.network_mode==='none'&&s.image.endsWith(':183-lab')&&s.pull_policy==='never'));
assert.equal(Object.values(cfg.services).filter(s=>s.environment.BOT_BACKUP_SCHEDULE==='internal').length,1);
cfg.services.gateway.environment.VK_GATEWAY_ACTIONS='buttons,edit,mixedAttachments,pin';
cfg.services.gateway.environment.NODE_OPTIONS='--import=/tmp/vk-fixture/chat-actions.mjs';
cfg.services.penek.command=['node','--import=/opt/long-tasks.mjs','dist/app/bot-supervisor.js','start'];
cfg.services.penek.volumes.push({type:'bind',source:process.argv[3],target:'/opt/long-tasks.mjs',read_only:true});
if(process.argv[4]==='local')
  for(const role of ['gateway','penek'])
    cfg.services[role].volumes.push({type:'bind',source:process.argv[5]+'/dist-'+role,target:'/opt/awesome-bot-app/dist',read_only:true});
writeFileSync('compose.yaml',JSON.stringify(cfg));
JS
docker compose up -d --wait --wait-timeout 160
bot=$(docker compose ps -q penek)
receiver=$(docker compose ps -q gateway)
ready() { docker exec "$receiver" node dist/gateway/cli.js status | grep -q '"penek":true'; }
sql() { docker exec "$bot" sh -ec 'sqlite3 -readonly -cmd ".timeout 3000" "$DATABASE_PATH" "$1"' sh "$1"; }
cli() { docker exec "$bot" node dist/app/cli.js "$@"; }
send_event() { node "$root/ops/gateway/tests/fixture.mjs" "$fixture" "$@"; }
connected() { [[ -n $(sql "SELECT state FROM chat_connections WHERE chat_id='vk:$1'") ]]; }
diagnose() {
  docker exec "$bot" tail -c 1800 /tmp/long-test || :
  sql 'SELECT chat_id,state FROM chat_connections;SELECT state,outcome FROM queue_jobs;SELECT state,revision,completed,steps,attempts,shown_revision FROM long_tasks' || :
  tail -c 1800 "$fixture/answers.jsonl" || :
  tail -12 "$fixture/calls.jsonl" || :
}
trap diagnose ERR
await_state() {
  local limit=$((SECONDS+${3:-40}))
  until [[ $(sql "$1") == "$2" ]]; do
    if ((SECONDS>=limit)); then echo "$1 != $2";return 1;fi
    sleep 1
  done
}
stack_wait ready
peers=(2000000004 74)
if [[ ${1:-} == document-* ]]; then peers+=(2000000005); fi
for peer in "${peers[@]}"; do
  send_event "$peer" 1 /status
  stack_wait connected "$peer"
  if [[ $(sql "SELECT state FROM chat_connections WHERE chat_id='vk:$peer'") != active ]]; then cli resolve-chat "vk:$peer" --new; fi
done
await_state "SELECT count(*) FROM chat_introductions WHERE chat_id='vk:2000000004' AND state='delivered' AND kind='introduction'" 1
# Дожидаемся первой сверки прав, чтобы смена ревизии не отменяла начатый план.
await_state "SELECT count(*) FROM chat_connections WHERE chat_id='vk:2000000004' AND state='active' AND creator_id='vk:73' AND creator_applied=1" 1
if [[ ${1:-} == document-* ]]; then
  private_ready() {
    stack_service gateway '{"operation":"operator_link_status"}' | grep -Fq "\"ready\":$1"
  }
  stack_wait private_ready true
  await_state "SELECT count(*) FROM chat_connections WHERE chat_id='vk:2000000005' AND state='active' AND creator_id='vk:73' AND creator_applied=1" 1
  touch "$fixture/document-outage"
  docker exec "$bot" touch /tmp/check-document-outage
  send_event 2000000004 2 '[club42|Пенёк] Смета в TXT'
  # Событие поступает в процессе подготовки первого раздела, после создания плана.
  stack_wait docker exec "$bot" test -f /tmp/document-started
  case "$1" in
    document-stop) docker compose stop -t 4 openclaw ;;
    document-disconnect) docker compose kill -s SIGKILL openclaw ;;
    document-timeout)
      docker compose pause openclaw
      trap 'rc=$?; docker compose unpause openclaw >/dev/null 2>&1 || :; cleanup_stack "$rc"' EXIT ;;
    *) exit 2 ;;
  esac
  # При паузе сокет остаётся открыт. Ждём, пока сам шлюз зафиксирует пропуск пульса.
  stack_wait private_ready false
  send_event 2000000005 3 '/помощь'
  docker exec "$bot" touch /tmp/document-release
  delivered() {
    grep -q 'doc-42_321' "$fixture/answers.jsonl" &&
      grep -q 'Доступные команды' "$fixture/answers.jsonl"
  }
  stack_wait delivered
  if [[ $1 == document-timeout ]]; then
    docker compose unpause openclaw
    trap cleanup_stack EXIT
  else
    docker compose start openclaw
  fi
  stack_wait stack_healthy openclaw
  stack_wait private_ready true
  stack_wait ready
  await_state "SELECT count(*) FROM long_tasks" 0
  test -s "$fixture/attempt-1"
  test ! -e "$fixture/attempt-2"
  for i in 1 2 3 4; do grep -Fq "Раздел стенда $i проверен." "$fixture/attempt-1"; done
  node --input-type=module - "$fixture" <<'JS'
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const rows=name=>readFileSync(process.argv[2]+'/'+name+'.jsonl','utf8').trim().split('\n').map(s=>JSON.parse(s));
const answers=rows('answers');
assert.deepEqual(answers.filter(m=>m.attachment==='doc-42_321').map(m=>[m.peer_id,m.reply_message?.conversation_message_id]),[[2000000004,2]]);
assert.deepEqual(answers.filter(m=>m.text.includes('Доступные команды')).map(m=>m.peer_id),[2000000005]);
assert.equal(rows('calls').filter(m=>m.method==='docs.save').length,1);
JS
  echo "При отказе $1 документ выдан один раз, соседняя беседа получила справку."
  exit 0
fi
docker compose stop cabinet
send_event 2000000004 2 '[club42|Пенёк] Подготовь смету'
await_state "SELECT count(*) FROM messages WHERE chat_id='vk:2000000004' AND text LIKE '%Раздел стенда 4 проверен.%'" 1
await_state "SELECT count(*) FROM messages WHERE chat_id='vk:2000000004' AND role='assistant' AND text LIKE '%Смета стенда · 4 из 4%' AND timestamp%1000=0" 1
# Опоздавшее событие после завершения не даёт права на новую публикацию.
node --input-type=module - "$fixture" <<'JS'
import {appendFileSync,readFileSync} from 'node:fs';
const dir=process.argv[2];
const plan=readFileSync(dir+'/answers.jsonl','utf8').trim().split('\n').map(JSON.parse)
  .find(m=>m.peer_id===2000000004 && m.text.includes('Смета стенда · '));
const object={peer_id:plan.peer_id,conversation_message_id:plan.conversation_message_id};
appendFileSync(dir+'/pages.jsonl',JSON.stringify([{type:'message_edit',group_id:42,object}])+'\n');
JS
await_state "SELECT count(*) FROM recap_recovery_sources r JOIN messages m ON m.id=r.message_id WHERE m.chat_id='vk:2000000004' AND m.role='assistant' AND m.text LIKE '%Смета стенда · %' AND r.outcome='mismatch'" 1
docker compose start cabinet
stack_wait stack_healthy cabinet
docker compose stop openclaw
send_event 74 2 'Подготовь смету'
await_state "SELECT count(*) FROM messages WHERE chat_id='vk:74' AND text LIKE '%Раздел стенда 4 проверен.%'" 1
await_state 'SELECT count(*) FROM long_tasks' 0
await_state 'SELECT count(*) FROM long_task_sections' 0
docker compose restart gateway
stack_wait ready
node --input-type=module - "$fixture" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const rows=name=>readFileSync(process.argv[2]+'/'+name,'utf8').trim().split('\n').map(x=>JSON.parse(x));
for(const peer of [2000000004,74]){
 const [plan,final,...extra]=rows('answers.jsonl').filter(r=>r.peer_id===peer&&r.text.includes('Смета стенда'));
 assert.equal(extra.length,0);
 assert.match(plan.text,/4 из 4/);
 assert.match(final.text,/Раздел стенда 1[\s\S]*Раздел стенда 2[\s\S]*Раздел стенда 3[\s\S]*Раздел стенда 4/);
 const versions=rows('edits').filter(r=>Number(r.peer_id)===peer);
 assert.deepEqual(versions.map(r=>Number(r.cmid)),Array(4).fill(plan.conversation_message_id));
 assert.deepEqual(versions.map(r=>Number(r.message.match(/(\d) из 4/)[1])),[1,2,3,4]);
 assert.deepEqual(versions.map(r=>r.message.split('✅').length-1),[1,2,3,4]);
 if(peer===74)assert.equal(final.reply_message,undefined);
 else for(const m of [plan,final])assert.equal(m.reply_message?.conversation_message_id,2);
}
JS
echo '199. Два плана, восемь правок, два итога, черновики очищены.'

# Восстановление сервера загрузки после двух отказов. Время внутри контейнеров настоящее.
send_event 2000000004 3 '[club42|Пенёк] Смета в TXT'
await_state "SELECT count(*) FROM long_tasks WHERE retry=2 AND state='ready' AND shown_revision=revision AND static=0" 1
await_state "SELECT count(*) FROM document_request_files WHERE attachment IS NULL" 1
await_state "SELECT count(*) FROM messages WHERE role='assistant' AND text LIKE '%VK пока не принял файл%'" 1
await_state 'SELECT count(*) FROM long_task_sections' 4
docker compose restart gateway
stack_wait ready
await_state 'SELECT count(*) FROM long_tasks' 0 85
await_state 'SELECT count(*) FROM document_request_files' 0
await_state 'SELECT count(*) FROM long_task_sections' 0
for i in 2 3 4 5 6; do cmp "$fixture/attempt-1" "$fixture/attempt-$i"; done
for i in 1 2 3 4; do grep -Fq "Раздел стенда $i проверен." "$fixture/attempt-6"; done
test "$(docker exec "$bot" sh -c 'wc -l </tmp/long-test')" -eq 15
node --input-type=module - "$fixture" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const rows=name=>readFileSync(process.argv[2]+'/'+name,'utf8').trim().split('\n').map(x=>JSON.parse(x));
const [plan,final,...extra]=rows('answers.jsonl').filter(r=>r.peer_id===2000000004&&r.reply_message?.conversation_message_id===3);
assert.equal(extra.length,0);
assert.equal(final.attachment,'doc-42_321');
const edits=rows('edits').filter(e=>Number(e.peer_id)===2000000004&&Number(e.cmid)===plan.conversation_message_id);
assert.deepEqual(edits.map(e=>e.message.split('✅').length-1),[1,2,3,4,4,4]);
assert.match(edits[4].message,/VK пока не принял файл/);
assert.equal(edits[5].message,edits[3].message);
assert.equal(plan.text,edits[5].message);
assert.equal(rows('calls.jsonl').filter(e=>e.method==='docs.save').length,1);
JS
echo '197 и 199. Пять отказов передачи, перезапуск шлюза, один TXT. План обновлён, повторной генерации нет.'

# До обновления образов этот сценарий требует собранный локальный код.
if [[ ${1:-} == local ]]; then
  for peer in 74 2000000004; do
    prefix=''
    if [[ $peer == 2000000004 ]]; then prefix='[club42|Пенёк] '; fi
    docker exec "$bot" sh -ec 'rm -f /tmp/author-work-started /tmp/author-work-release'
    send_event "$peer" 11 "${prefix}Смета с задержкой"
    held_stage() { docker exec "$bot" test -f /tmp/author-work-started; }
    stack_wait held_stage
    send_event "$peer" 12 "${prefix}Давай пока притормозим"
    await_state 'SELECT count(*) FROM author_work_pauses p JOIN long_tasks t USING(job_id) WHERE t.completed=1' 1 20
    await_state "SELECT count(*) FROM messages WHERE chat_id='vk:$peer' AND role='assistant' AND text LIKE '%Поставил работу на паузу%'" 1 20
    docker exec "$bot" touch /tmp/author-work-release
    await_state 'SELECT count(*) FROM long_tasks WHERE pending_calls=0 AND completed=1' 1
    await_state 'SELECT count(*) FROM long_task_sections' 1
    send_event "$peer" 13 "${prefix}Погнали дальше"
    await_state "SELECT count(*) FROM messages WHERE chat_id='vk:$peer' AND role='assistant' AND text LIKE '%Проверенный результат 1.%Проверенный результат 2.%Проверенный результат 4.%'" 1
    await_state 'SELECT count(*) FROM long_tasks' 0
    await_state 'SELECT count(*) FROM author_work_pauses' 0
    await_state "SELECT count(*) FROM messages WHERE text LIKE '%Опоздавшая версия этапа%'" 0
  done
  echo '241. В личке и группе подтверждена пауза до возврата модели, по одному результату после продолжения.'

  # Отказ самого Пенька не переводит управление заданием в соседний сервис.
  docker compose start cabinet openclaw
  stack_wait stack_healthy cabinet
  stack_wait stack_healthy openclaw
  docker compose stop penek
  docker compose exec -T cabinet node --input-type=module - offline < "$root/ops/stack/tests/cabinet.mjs"
  stack_service gateway '{"operation":"operator_link_status"}' | grep -q '"linked":false'
  docker compose exec -T openclaw curl --noproxy '*' --max-time 7 -fsS -o /dev/null http://127.0.0.1:18789/readyz
  docker compose start penek
  stack_wait stack_healthy penek
  stack_wait ready
  await_state 'SELECT count(*) FROM long_tasks' 0
  await_state "SELECT count(*) FROM messages WHERE role='assistant' AND text LIKE '%Проверенный результат 4.%'" 2
  echo '241. Шлюз и OpenClaw доступны при остановке Пенька, кабинет не принял изменение. После запуска дублей нет.'
fi
