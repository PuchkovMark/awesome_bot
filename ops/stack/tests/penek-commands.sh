#!/usr/bin/env bash
# Только изолированный одноразовый проект и синтетический провайдер стенда.
set -euo pipefail
[[ $# == 0 || ( $# == 1 && $1 == --isolated ) ]]
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
mock_service_wording
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const cfg = JSON.parse(readFileSync('compose.yaml'));
assert.match(cfg.name,/^penek182-[a-z0-9]{8}$/);
assert.equal(Object.keys(cfg.services).length,4);
for(const service of Object.values(cfg.services)){
  assert.equal(service.network_mode,'none');
  assert.equal(service.pull_policy,'never');
  assert.ok(service.image.endsWith(':183-lab'));
}
JS
docker compose up -d --wait --wait-timeout 160
bot=$(docker compose ps -q penek)
gateway=$(docker compose ps -q gateway)
ready() { docker exec "$gateway" node dist/gateway/cli.js status | grep -q '"penek":true'; }
sql() { docker exec "$bot" sh -ec 'sqlite3 -readonly -cmd ".timeout 5000" "$DATABASE_PATH" "$1"' sh "$1"; }
emit() { node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" 2000000004 "$@"; }
connected() { [[ -n $(sql 'SELECT state FROM chat_connections') ]]; }
active() { [[ $(sql "SELECT count(*) FROM chat_connections WHERE chat_id='vk:2000000004' AND state='active' AND creator_id='vk:73' AND creator_applied=1") == 1 ]]; }
scheduled() { [[ $(sql "SELECT count(*) FROM birthday_schedules WHERE chat_id='vk:2000000004' AND enabled_at IS NOT NULL AND minute=540") == 1 ]]; }
disabled() { [[ $(sql 'SELECT count(*) FROM birthday_schedules WHERE enabled_at IS NOT NULL') == 0 ]]; }
stack_wait ready
emit 1 /status
stack_wait connected
if [[ $(sql "SELECT state FROM chat_connections WHERE chat_id='vk:2000000004'") != active ]]; then
  docker exec "$bot" node dist/app/cli.js resolve-chat vk:2000000004 --new
fi
stack_wait active
disabled
emit 2 '/поздравления время 09:00'
emit 3 '/поздравления включить'
stack_wait scheduled
emit 4 '/поздравления выключить' '' '' 74
emit 5 '/поздравления'
observed() { [[ $(sql "SELECT count(*) FROM messages WHERE chat_id='vk:2000000004' AND platform_message_id='5' AND role='user'") == 1 ]]; }
stack_wait observed
scheduled
docker compose restart penek
stack_wait ready
stack_wait active
scheduled
emit 6 '/поздравления выключить'
stack_wait disabled
[[ $(sql 'SELECT count(*) FROM birthday_deliveries') == 0 ]]
[[ $(sql 'PRAGMA integrity_check') == ok ]]
[[ -z $(sql 'PRAGMA foreign_key_check') ]]
