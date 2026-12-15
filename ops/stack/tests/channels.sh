#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ -s $work/vk-fixture/vk-provider.mjs ]]
docker compose up -d --wait --wait-timeout 160
node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" 2000000004 1 /status
conversation() {
  docker compose exec -T penek sh -ec 'sqlite3 -readonly -cmd ".timeout 3000" "$DATABASE_PATH" "SELECT chat_id FROM chat_connections;"' | grep -Fx vk:2000000004
}
stack_wait conversation
control() {
  docker compose exec -T openclaw curl --noproxy '*' --max-time 6 -fsS --unix-socket /run/awesome-bot-service/service.sock --json "$1" http://localhost/v1/call
}
control '{"operation":"status"}' |grep -q '"vk":"connected"'
control '{"operation":"operator_decide"}' |grep -q '"ok":false'
control '{"operation":"operator_link"}' |grep -q '"ok":false'
stack_service gateway '{"operation":"operator_link_status"}' |grep -q '"linked":false'
stack_service penek '{"operation":"operator_link_status"}' |grep -q '"ok":false'
python3 "$root/ops/openclaw/owner-tui.py" --link-status | grep -q 'Личка обслуживается обычным'
docker compose exec -T openclaw sh -ec '
  test ! -r /run/awesome-bot-admin/control.sock
  test ! -e /run/awesome-bot-operator/operator.sock
  test ! -e /run/gateway-operator/operator.sock
  test ! -w "$OPENCLAW_CONFIG_PATH"
  test ! -e /var/lib/penek/data/main.sqlite
  test ! -e /var/lib/gateway/data/gateway.sqlite
  test -z "${VK_GATEWAY_ACTIONS:-}"
'
docker compose exec -T penek sh -ec '
  test ! -e /var/lib/gateway/data/gateway.sqlite
  test -z "${VK_GATEWAY_ACTIONS:-}"
  test -z "$(sqlite3 -readonly "$DATABASE_PATH" "$1")"
' sh "SELECT name FROM sqlite_master WHERE name IN ('bridge_jobs','bridge_materials','gateway_actions','gateway_private_results')"
docker compose exec -T gateway node --input-type=module - <<'JS'
import Database from 'better-sqlite3';
import { strict as assert } from 'node:assert';
const db = new Database('/var/lib/gateway/data/gateway.sqlite',{readonly:true});
const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").pluck().all();
assert.ok(db.pragma('user_version',{simple:true}) >= 2);
for(const name of ['gateway_actions','gateway_choices','gateway_private_results']) assert.ok(tables.includes(name));
for(const name of ['bridge_jobs','bridge_materials','turns','chat_connections']) assert.ok(!tables.includes(name));
db.close();
JS
if [[ $(docker compose exec -T penek sh -ec 'sqlite3 -readonly "$DATABASE_PATH" "$1"' sh "SELECT state FROM chat_connections WHERE chat_id='vk:2000000004'") != active ]]; then
  docker compose exec -T penek node dist/app/cli.js resolve-chat vk:2000000004 --new
fi
cabinet_test() {
  docker compose exec -T cabinet node --input-type=module - "$1" < "$root/ops/stack/tests/cabinet.mjs"
}
cabinet_test online
node "$root/ops/bot/tests/admin.mjs" "$project" "$(docker compose ps -q openclaw)" "$(docker compose ps -q penek)"
docker compose stop penek
cabinet_test offline
docker compose start penek
stack_wait stack_healthy penek
cabinet_test resumed
docker compose exec -T openclaw sh -ec 'test ! -r /run/awesome-bot-admin/control.sock'
if docker compose exec -T --user 20178:20178 openclaw node /app/admin-session.mjs >/dev/null 2>&1; then exit 1;fi
echo 'Шлюз, штатные команды, оператор, кабинет и отдельный интерактивный сеанс проверены.'

# Последний этап использует тот же одноразовый проект. Вместо процесса бота
# к сокету подключаем его штатный клиент без обращения к модели.
actions=$root/ops/stack/tests/channel-actions.mjs
cp "$actions" "$work/vk-fixture/channel-actions.mjs"
printf '\n(await import("./channel-actions.mjs")).install({APIRequest,rows,answers,pages});\n' >> "$work/vk-fixture/vk-provider.mjs"
node --input-type=module - <<'JS'
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const config = JSON.parse(readFileSync('compose.yaml','utf8'));
assert.match(config.name,/^penek182-[a-z0-9]{8}$/u);
assert.ok(Object.values(config.services).every(service => service.network_mode === 'none'));
const { gateway, penek } = config.services;
gateway.environment.VK_GATEWAY_ACTIONS =
  'buttons,edit,pin,map,mixedAttachments,reaction:2=Спасибо,sticker:42=Да,privateVoice,privatePhoto';
penek.entrypoint = ['sleep','infinity'];
penek.command = [];
penek.healthcheck = { disable:true };
writeFileSync('compose.yaml', JSON.stringify(config));
JS
docker compose stop openclaw
docker compose up -d --no-deps gateway penek
stack_wait stack_healthy gateway
action_check() {
  local service=$1
  shift
  docker compose exec -T "$service" node --input-type=module - "$@" < "$actions"
}
action_check gateway seed
action_check penek loss
target=$(action_check gateway pending)
[[ $target =~ ^[1-9][0-9]+$ ]]
docker compose restart gateway
stack_wait stack_healthy gateway
touch "$work/vk-fixture/visible-188"
docker compose start openclaw
stack_wait stack_healthy openclaw
docker compose stop cabinet
action_check penek recover "$target"
action_check penek changed "$target"
action_check gateway verified
echo 'Проверены права VK, отказ в правке чужого ответа, восстановление редакции и устаревшая кнопка.'
