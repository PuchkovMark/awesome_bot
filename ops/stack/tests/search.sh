#!/usr/bin/env bash
# Только одноразовая установка lab.sh. Для повторения сначала собрать образы через images.sh.
# В четырёх фазах search-probe.mjs проверяет собранные модули внутри penek
# на подменах и отдельной SQLite. В каждой фазе ожидаем ровно две попытки
# (квота Serper, успех Tavily) и всего один резерв за все перезапуски.
# Отдельно проверяем восстановление показа и согласия (186), нулевую фоновую
# активность, одну новость и потерю квитанции после отправки (193).
# Через имитатор VK проходят три команды /помощь, две из них с одинаковым ID.
# В журнале ожидаем две публикации. Сеть с реальными площадками здесь не проверяется.
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
printf 'SERPER_API_KEY=FAKE_SERPER_185\nTAVILY_API_KEY=FAKE_TAVILY_185\n' >> "$work/keys/penek"
cp "$root/ops/stack/tests/search-news.mjs" "$work/news.mjs"
chmod 0444 "$work/news.mjs"
node --input-type=module - "$work/news.mjs" <<'JS'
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
cfg.services.penek.command=['node','--import=/opt/news.mjs','dist/app/bot-supervisor.js','start'];
cfg.services.penek.volumes.push({ type:'bind',source:process.argv[2],target:'/opt/news.mjs',read_only:true });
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

send_news() { node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" 2000000006 "$@"; }
sql_news() { docker exec "$bot" sh -ec 'sqlite3 -readonly "$DATABASE_PATH" "$1"' sh "$1"; }
connected_news() { [[ -n $(sql_news "SELECT state FROM chat_connections WHERE chat_id='vk:2000000006'") ]]; }
news_ready() { grep -q 'news-receipt-lost' "$work/vk-fixture/calls.jsonl"; }
news_counts() {
  local expected=$1
  for name in news page evidence; do
    [[ $(docker exec "$bot" sh -c 'grep -cFx "$1" /var/lib/penek/data/news-193.log || true' sh "$name") == "$expected" ]]
  done
  [[ $(docker exec "$bot" sh -c 'grep -cFx model /var/lib/penek/data/news-193.log || true') == "$((expected*3))" ]]
  [[ $(grep -Fc 'Ромашка-193' "$work/vk-fixture/answers.jsonl" || :) == "$expected" ]]
  ! docker exec "$bot" grep -qx unexpected /var/lib/penek/data/news-193.log
}
diagnose_news() {
  docker exec "$bot" cat /var/lib/penek/data/news-193.log || :
  sql_news 'SELECT state FROM chat_connections;SELECT enabled,response_mode FROM chats;SELECT state,outcome FROM queue_jobs' || :
  tail -c 640 "$work/vk-fixture/answers.jsonl" || :
}
trap diagnose_news ERR
stack_wait receiver_ready
stack_wait backup_ready
probe initial
docker exec -i "$bot" node --input-type=module - < "$root/ops/stack/tests/shown-probe.mjs"
docker exec "$bot" node --input-type=module -e '
import { weatherDisclosure, webSearchDisclosure, speechDisclosure, messagePhotoDisclosure, messageDocumentDisclosure } from "./dist/core/chat-onboarding/introduction-text.js";
import { writeFileSync } from "node:fs";
writeFileSync("/tmp/news-disclosure.json",JSON.stringify({provider:"OpenCode Go",dataPolicy:"Только вымышленные сообщения",storagePolicy:"Удаление после проверки",detailsText:[weatherDisclosure,webSearchDisclosure,speechDisclosure,messagePhotoDisclosure,messageDocumentDisclosure].join("\n\n"),detailsUrl:"https://example.test/disclosure/1",ownerContact:"тестовый контакт владельца",change:"material"}),{flag:"wx"});
'
docker exec "$bot" node dist/app/cli.js set-disclosure /tmp/news-disclosure.json
docker exec "$bot" touch /var/lib/penek/data/news-193.log
send_news 1 /status
stack_wait connected_news
if [[ $(sql_news "SELECT state FROM chat_connections WHERE chat_id='vk:2000000006'") != active ]]; then
  docker exec "$bot" node dist/app/cli.js resolve-chat vk:2000000006 --new
fi
sleep 6
news_counts 0
docker compose stop openclaw cabinet
[[ $(docker compose ps -q | wc -l) == 2 ]]
stack_wait receiver_ready
send_help 21
stack_wait answered 1
probe independent
news_counts 0
question='[club42|Пенёк] Что нового в Воронеже сегодня?'
send_news 2 "$question"
for i in $(seq 1 50); do if news_ready; then break; fi; sleep 1; done
news_ready
sleep 2
news_counts 1
grep -F 'Ромашка-193' "$work/vk-fixture/answers.jsonl" | grep -Fq 'https://press.example/platform'
# Здесь проверяем восстановление поиска без смены получателей данных.
notice=$(sql_news 'SELECT max(version) FROM disclosure_versions')
docker compose restart penek
stack_wait stack_healthy penek
stack_wait receiver_ready
stack_wait backup_ready
[[ $(sql_news 'SELECT max(version) FROM disclosure_versions') == "$notice" ]]
probe restarted
docker compose up --no-deps -d --wait --wait-timeout 160 openclaw cabinet
stack_wait receiver_ready
probe recovered
send_news 2 "$question"
send_help 21
send_help 22
stack_wait answered 2
news_counts 1
[[ $(grep -Fc 'news-receipt-lost' "$work/vk-fixture/calls.jsonl") == 1 ]]
echo 'Проверка 193. До вопроса вызовов нет. Одна статья, одна публикация со ссылкой, потеря квитанции и повтор события без повторного поиска.'
[[ $(docker compose ps -q | wc -l) == 4 ]]
[[ $receiver == "$(docker compose ps -q gateway)" && $bot == "$(docker compose ps -q penek)" ]]
[[ $(grep -Fc 'groups.getLongPollServer' "$work/vk-fixture/calls.jsonl") == 1 ]]
docker compose logs --no-color > "$work/search-log"
if grep -qE 'FAKE_SERPER_185|FAKE_TAVILY_185|research-probe-185' "$work/search-log"; then exit 1; fi
echo 'Стенд 185. Повтор VK подавлен. После отключения и возврата соседей работает поиск на подменах, повторной оплаты нет.'
