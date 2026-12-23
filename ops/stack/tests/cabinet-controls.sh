#!/usr/bin/env bash
# Только одноразовый проект. Авторизация, имена, события и ключи вымышлены.
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
node --input-type=module - "$root/ops/stack/tests/chat-actions.mjs" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const config=JSON.parse(readFileSync('compose.yaml'));
assert.match(config.name,/^penek182-[a-z0-9]{8}$/);
assert.ok(Object.values(config.services).every(s=>s.network_mode==='none'&&s.image.endsWith(':183-lab')&&s.pull_policy==='never'));
config.services.penek.command=['node','--import=/opt/chat-actions.mjs','dist/app/bot-supervisor.js','start'];
config.services.penek.volumes.push({type:'bind',source:process.argv[2],target:'/opt/chat-actions.mjs',read_only:true});
writeFileSync('compose.yaml',JSON.stringify(config));
JS
fixture=$work/vk-fixture
mv "$fixture/vk-provider.mjs" "$fixture/base-provider.mjs"
cp "$root/ops/stack/tests/cabinet-vk.mjs" "$fixture/vk-provider.mjs"
chmod 0444 "$fixture/vk-provider.mjs"
docker compose up -d --wait --wait-timeout 160 gateway penek cabinet
ready() { docker compose exec -T gateway node dist/gateway/cli.js status | grep -q '"penek":true'; }
stack_wait ready
docker compose exec -T penek sh -ec 'cat >/tmp/disclosure.json; node dist/app/cli.js set-disclosure /tmp/disclosure.json' <<'JSON'
{"provider":"OpenCode Go","dataPolicy":"только вымышленные сообщения","storagePolicy":"удаление после проверки","detailsText":"Тестовые подробности раскрытия","detailsUrl":"https://example.test/disclosure/1","ownerContact":"тестовый контакт владельца","change":"material"}
JSON
sql() { docker compose exec -T penek sh -ec 'sqlite3 -cmd ".timeout 5000" "$DATABASE_PATH" "$1"' sh "$1"; }
connected() { [[ -n $(sql "SELECT state FROM chat_connections WHERE chat_id='vk:$1'") ]]; }
for peer in 2000000004 2000000005; do
  node "$root/ops/stack/tests/chat-actions.mjs" "$work/vk-fixture" "$peer" 1 /status '' 76
  stack_wait connected "$peer"
  if [[ $(sql "SELECT state FROM chat_connections WHERE chat_id='vk:$peer'") != active ]]; then
    docker compose exec -T penek node dist/app/cli.js resolve-chat "vk:$peer" --new
  fi
done
sql "INSERT OR IGNORE INTO bot_admin_grants(chat_id,user_id,basis,granted_at,granted_by)
 VALUES ('vk:2000000004','vk:74','explicit',unixepoch()*1000,'vk:73');"
check_controls(){
  docker compose exec -T cabinet node --input-type=module - "$1" <"$root/ops/stack/tests/cabinet-controls.mjs"
}
check_controls connected
disclosed(){ [[ $(sql "SELECT count(*) FROM disclosure_publications WHERE state='delivered'") -ge 2 ]]; }
stack_wait disclosed
check_controls mute
docker compose stop cabinet
sleep 2
for number in 4 5 6;do
  node "$root/ops/stack/tests/chat-actions.mjs" "$fixture" 2000000004 "$number" '/анкета' '' 75
done
deleted(){ [[ $(grep -c '^delete ' "$fixture/actions") == 3 && $(grep -c 'пытался написать' "$fixture/answers.jsonl") == 1 ]]; }
stack_wait deleted
docker compose start cabinet
stack_wait stack_healthy cabinet
check_controls ban
sleep 2
node --input-type=module - "$fixture" <<'JS'
import {appendFileSync,writeFileSync} from 'node:fs'
const folder=process.argv[2]
const date=Math.floor(Date.now()/1000)
writeFileSync(folder+'/joined',String(date))
const message={peer_id:2000000004,conversation_message_id:7,id:7,from_id:75,date,text:'',out:0,action:{type:'chat_invite_user_by_link',member_id:75}}
appendFileSync(folder+'/pages.jsonl',JSON.stringify([{type:'message_new',group_id:42,object:{message}}])+'\n')
JS
banned(){ [[ $(grep -c '^kick' "$fixture/actions") == 2 && $(grep -c 'снова исключён' "$fixture/answers.jsonl") == 1 ]]; }
stack_wait banned
docker compose stop gateway
check_controls lift
check_controls offline
docker compose start gateway
stack_wait ready
docker compose restart cabinet
stack_wait stack_healthy cabinet
check_controls restored
docker compose stop cabinet
# Приближаем срок только в БД одноразового Пенька.
sql "UPDATE group_reminders SET due_at=unixepoch()*1000 WHERE state='pending' AND author_id='vk:74';"
delivered(){ [[ $(sql "SELECT count(*) FROM group_reminders WHERE state='delivered' AND author_id='vk:74' AND text IS NULL") == 1 ]]; }
stack_wait delivered
docker compose start cabinet
stack_wait stack_healthy cabinet
check_controls delivered
delivered
[[ $(grep -c 'Встреча у входа' "$fixture/answers.jsonl") == 1 ]]
! grep -q 'Отменить встречу' "$fixture/answers.jsonl"
sql "VACUUM INTO '/tmp/242-copy.sqlite';"
docker compose exec -T penek sh -ec 'test "$(sqlite3 -readonly /tmp/242-copy.sqlite "PRAGMA integrity_check")" = ok && test "$(sqlite3 -readonly /tmp/242-copy.sqlite "SELECT count(*) FROM group_reminders WHERE text IS NULL")" = 2'
sql "DELETE FROM bot_admin_grants WHERE user_id='vk:74' AND chat_id='vk:2000000004';"
check_controls revoked
[[ $(sql "SELECT count(*) FROM bot_admin_grants WHERE user_id='vk:73'") == 0 ]]
docker compose stop penek
check_controls logout
