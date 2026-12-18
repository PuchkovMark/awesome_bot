#!/usr/bin/env bash
# Отдельная четверка контейнеров, искусственные владельцы, локальные имитаторы VK и модели.
set -euo pipefail
source "$(dirname "$0")/lab.sh" "$@" gateway
[[ $(docker compose config --networks) == '' ]]
fixture=$work/vk-fixture
cat >"$work/private-model.mjs" <<'JS'
import assert from 'node:assert/strict';
globalThis.fetch = async (url, init) => {
  assert.equal(String(url), 'https://opencode.ai/inference/go/openai/v1/chat/completions');
  const { messages } = JSON.parse(String(init.body));
  const input = JSON.stringify(messages);
  assert.ok(input.includes('Озеро197'));
  assert.ok(!input.includes('ЧужаяТема197'));
  const content=input.includes('Сожми личный разговор') ? 'Озеро197 в субботу' : 'Договорились про озеро.';
  return Response.json({
    usage: { prompt_tokens: 100, completion_tokens: 12 },
    choices: [{finish_reason:'stop', message:{role:'assistant', content}}]
  });
};
JS
chmod 0444 "$work/private-model.mjs"
node --input-type=module - "$work/private-model.mjs" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const cfg=JSON.parse(readFileSync('compose.yaml'));
assert.match(cfg.name,/^penek182-[a-z0-9]{8}$/);
const services=Object.values(cfg.services);
assert.ok(services.every(s=>s.network_mode==='none'&&s.image.endsWith(':183-lab')&&s.pull_policy==='never'));
assert.equal(services.filter(s=>s.environment.BOT_BACKUP_SCHEDULE==='internal').length,1);
assert.deepEqual(services.filter(s=>s.environment.NODE_OPTIONS?.includes('vk-provider.mjs')),[cfg.services.gateway]);
const {penek}=cfg.services;
// На стенде оператор назначает единственную копию на момент после создания двух разговоров.
// Внутреннее расписание вернём вместе с первоначальным окном.
penek.environment.BOT_BACKUP_SCHEDULE='external';
penek.command=['node','--import=/opt/private-model.mjs','dist/app/bot-supervisor.js','start'];
penek.volumes.push({type:'bind',source:process.argv[2],target:'/opt/private-model.mjs',read_only:true});
assert.equal(penek.environment.MODEL_CONTEXT_TOKENS,'64000');
penek.environment.MODEL_CONTEXT_TOKENS='128000';
writeFileSync('compose.yaml',JSON.stringify(cfg));
JS
docker compose up -d --wait --wait-timeout 160
send_event() { node "$root/ops/gateway/tests/fixture.mjs" "$fixture" "$@"; }
sql() { docker compose exec -T penek sh -ec 'sqlite3 -readonly -cmd ".timeout 5000" "$DATABASE_PATH" "$1"' sh "$1"; }
backup() { BOT_CONTAINER=$(docker compose ps -q penek) bash "$root/ops/bot/backup.sh" "$1"; }
operator() { stack_service gateway "{\"operation\":\"$1\"}"; }
ready() { docker compose exec -T gateway node dist/gateway/cli.js status | grep -q '"penek":true'; }
owner_ready() { operator operator_link_status | grep -q '"ready":true'; }
linked() { operator operator_link_status | grep -q '"linked":true'; }
answered() { grep -Fq -- "$1" "$fixture/answers.jsonl"; }
state_is() { [[ $(sql "$1") == "$2" ]]; }
wait_state() {
  local limit=$((SECONDS+45))
  until state_is "$1" "$2";do
    if ((SECONDS>=limit));then echo "Ошибка проверки $1" >&2;return 1;fi
    sleep 1
  done
}
diagnose() {
  docker compose logs --tail 8 gateway penek >&2 || :
  tail -c 1800 "$fixture/answers.jsonl" >&2 || :
  sql 'SELECT chat_id,state FROM chat_connections; SELECT * FROM private_context_heads; SELECT state,outcome FROM queue_jobs' >&2 || :
}
trap diagnose ERR
stack_wait ready
stack_wait owner_ready
for role in openclaw gateway; do
  docker compose exec -T "$role" sh -ec 'test ! -r /var/lib/penek/data/main.sqlite'
done
docker compose exec -T penek sh -ec 'test ! -r /var/lib/gateway/data/gateway.sqlite; test -z "${VK_TOKEN:-}"'
stack_service penek '{"operation":"operator_link_status"}' |grep -q '"ok":false'
docker compose exec -T penek sh -ec 'cat > /tmp/disclosure.json; node dist/app/cli.js set-disclosure /tmp/disclosure.json' <<'JSON'
{"provider":"OpenCode Go","dataPolicy":"history","storagePolicy":"fixture","detailsUrl":"https://example.test/details","detailsText":"Синтетические подробности","ownerContact":"Тестовый владелец","change":"material"}
JSON
code=$(operator operator_link | node -pe 'JSON.parse(require("node:fs").readFileSync(0)).value.code')
[[ "$code" =~ ^OC-[0-9a-f]{24}$ ]]
send_event 73 150001 "$code"
stack_wait linked
send_event 73 150002 'Пенёк, /помощь'
stack_wait answered 'Доступные команды'
send_event 73 150003 'Пенёк, /новый-контекст ЧужаяТема197'
stack_wait answered 'ЧужаяТема197'
send_event 73 150004 'Пенёк, /контексты'
stack_wait answered 'Пенёк, /контекст 2'
docker compose stop cabinet
send_event 74 21 /помощь
wait_state "SELECT count(*) FROM chats WHERE chat_id='vk:74'" 1
send_event 74 22 '/новый-контекст Суббота197'
stack_wait answered '№2 «Суббота197»'
send_event 74 23 'В субботу идём на Озеро197, выходим в восемь утра. Взять воду и еду для пикника.'
stack_wait answered 'Договорились про озеро.'
send_event 74 24 /сжать
stack_wait answered 'Сжал разговор №2'
send_event 74 25 '/Напомни мне через 1 час взять рюкзак'
wait_state "SELECT count(*) FROM private_context_reminders WHERE chat_id='vk:74' AND number=2" 1
docker compose start cabinet
stack_wait stack_healthy cabinet
docker compose stop -t 3 openclaw
send_event 74 26 '/контекст 1'
stack_wait answered 'Открыт разговор №1'
backup create | tee "$work/created.json" | grep -q '"outcome":"created"'
backup verify | tee "$work/verified.json" | grep -q '"admitted":2'
send_event 74 27 '/удалить-контекст 2'
stack_wait answered '/подтвердить-удаление-контекста '
confirm=$(node -e '
 const answers=require("node:fs").readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse);
 const row=answers.find(m=>m.peer_id===74 && m.text.includes("/подтвердить-удаление-контекста "));
 process.stdout.write(row.text.split("\n").at(-1));
' "$fixture/answers.jsonl")
[[ "$confirm" =~ ^/подтвердить-удаление-контекста\ [a-f0-9]{12}$ ]]
send_event 74 28 "$confirm"
stack_wait answered 'Разговор №2 удалён'
active="SELECT active||'/'||highest FROM private_context_heads WHERE chat_id='vk:74'"
charge="SELECT sum(input_tokens+output_tokens) FROM token_budget_attempts WHERE chat_id='vk:74'"
wait_state "$active" '1/2'
paid=$(sql "$charge")
[[ $paid =~ ^[1-9][0-9]*$ ]]
docker compose start openclaw
stack_wait stack_healthy openclaw
docker compose stop gateway
docker compose start gateway
stack_wait stack_healthy gateway
stack_wait ready
stack_wait linked
send_event 74 22 '/новый-контекст Суббота197'
send_event 74 29 '/контексты'
stack_wait answered '1 · Разговор №1'
wait_state "$active" '1/2'
backup stop
backup restore
if backup start; then exit 1;fi
backup status
backup start
stack_wait ready
check_saved() {
  wait_state "$active" '1/2'
  wait_state "$charge" "$paid"
  wait_state "SELECT count(*) FROM private_contexts WHERE chat_id='vk:74' AND number=2" 0
  wait_state "SELECT count(*) FROM private_context_notes WHERE chat_id='vk:74'" 0
  wait_state "SELECT count(*) FROM messages WHERE chat_id='vk:74' AND text LIKE '%Озеро197%'" 0
  wait_state "SELECT count(*) FROM personal_reminders WHERE chat_id='vk:74' AND state IN ('pending','draft')" 0
  wait_state "SELECT active FROM private_context_heads WHERE chat_id='vk:73'" 2
}
check_saved
docker compose stop penek
node --input-type=module - <<'JS'
import {readFileSync,writeFileSync} from 'node:fs';
const cfg=JSON.parse(readFileSync('compose.yaml'));
cfg.services.penek.environment.MODEL_CONTEXT_TOKENS='64000';
cfg.services.penek.environment.BOT_BACKUP_SCHEDULE='internal';
writeFileSync('compose.yaml',JSON.stringify(cfg));
JS
docker compose up -d --no-deps --wait --wait-timeout 160 penek
stack_wait ready
check_saved
send_event 74 30 /новый-контекст
stack_wait answered 'Открыт разговор №3'
[[ $(docker compose ps -q | wc -l) == 4 ]]
echo 'Проверены роли, номера личных разговоров, удаление, восстановление и расход при возврате прежнего окна.'
