#!/usr/bin/env bash
# Только одноразовая установка lab.sh. Для повторения сначала собрать образы через images.sh.
# В четырёх фазах search-probe.mjs проверяет собранные модули внутри penek
# на подменах и отдельной SQLite. В каждой фазе ожидаем ровно две попытки
# (квота Serper, успех Tavily) и всего один резерв за все перезапуски.
# Через имитатор VK проходят три команды /помощь, две из них с одинаковым ID.
# В журнале ожидаем две публикации. Сеть с реальными площадками здесь не проверяется.
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
printf 'SERPER_API_KEY=FAKE_SERPER_185\nTAVILY_API_KEY=FAKE_TAVILY_185\n' >> "$work/keys/penek"
node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const cfg=JSON.parse(readFileSync('compose.yaml'));
assert.match(cfg.name,/^penek182-[a-z0-9]{8}$/);
const services=Object.values(cfg.services);
assert.equal(services.filter(s=>s.environment.BOT_BACKUP_SCHEDULE==='internal').length,1);
for(const [role,s] of Object.entries(cfg.services)){
  assert.equal(s.network_mode,'none');
  if(role!=='penek')assert.ok(!Object.keys(s.environment).some(key=>/^(WEB_SEARCH_|TAVILY_|SERPER_)/.test(key)));
}
Object.assign(cfg.services.penek.environment,{
  WEB_SEARCH_ENABLED:'1',TAVILY_EXTRACT_ENABLED:'1',
  TAVILY_RESEARCH_DAILY_CREDITS:'110',TAVILY_RESEARCH_CHAT_CREDITS:'110',
});
writeFileSync('compose.yaml',JSON.stringify(cfg));
JS

docker compose up -d --wait --wait-timeout 160
[[ $(docker compose ps -q | wc -l) == 4 ]]
receiver=$(docker compose ps -q gateway)
bot=$(docker compose ps -q penek)
receiver_ready() {
  docker exec "$receiver" node dist/gateway/cli.js status | grep -q '"penek":true'
}
backup_ready() {
  BOT_CONTAINER="$bot" bash "$root/ops/bot/backup.sh" status | grep -q '"outcome":"status"'
}
probe() {
  [[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$bot") == none ]]
  docker exec -i "$bot" node --input-type=module - "$1" < "$root/ops/stack/tests/search-probe.mjs"
}
send_help() { node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" 74 "$1" '/помощь'; }
answered() {
  [[ $(grep -Fc 'Доступные команды' "$work/vk-fixture/answers.jsonl" || :) == "$1" ]]
}

stack_wait receiver_ready
stack_wait backup_ready
probe initial
docker compose stop openclaw cabinet
[[ $(docker compose ps -q | wc -l) == 2 ]]
stack_wait receiver_ready
send_help 21
stack_wait answered 1
probe independent
docker compose restart penek
stack_wait stack_healthy penek
stack_wait receiver_ready
stack_wait backup_ready
probe restarted
docker compose up --no-deps -d --wait --wait-timeout 160 openclaw cabinet
stack_wait receiver_ready
probe recovered
send_help 21
send_help 22
stack_wait answered 2
[[ $(docker compose ps -q | wc -l) == 4 ]]
[[ $receiver == "$(docker compose ps -q gateway)" && $bot == "$(docker compose ps -q penek)" ]]
[[ $(grep -Fc 'groups.getLongPollServer' "$work/vk-fixture/calls.jsonl") == 1 ]]
docker compose logs --no-color > "$work/search-log"
if grep -qE 'FAKE_SERPER_185|FAKE_TAVILY_185|research-probe-185' "$work/search-log"; then exit 1; fi
echo 'Стенд 185. Повтор VK подавлен. После отключения и возврата соседей работает поиск на подменах, повторной оплаты нет.'
