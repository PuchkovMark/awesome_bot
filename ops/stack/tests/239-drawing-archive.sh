#!/usr/bin/env bash
# Только одноразовые данные. Локальная проверка с установленным ранее образом для отката.
set -euo pipefail
if [[ ${1:-} == --isolated ]]; then set -- --isolated gateway; fi
source "$(dirname "$0")/lab.sh"
[[ $project =~ ^penek182-[a-z0-9]{8}$ && -z $(docker compose config --networks) ]]
[[ -s "$work/vk-fixture/vk-provider.mjs" && -f "$root/dist/images/fit-jpeg.js" ]]
[[ -z $(find "$root/dist" -type l -print -quit) ]]
fixture=$work/vk-fixture
[[ -s "$root/dist/storage/drawing-archive.js" && -s "$root/dist/storage/questionnaire-picture.js" ]]
docker compose up -d --wait --wait-timeout 240
docker compose stop penek gateway
docker compose run --rm --no-deps -T --entrypoint sh penek -ec '
 test "$(sqlite3 "$DATABASE_PATH" "SELECT count(*) FROM sqlite_master WHERE name=\"drawing_archive\"")" = 0
 sqlite3 -cmd ".timeout 5000" "$DATABASE_PATH" ".backup $DATABASE_PATH.before239"'
source "$root/ops/stack/tests/drawing-fixture.sh"
write_fixture() { bot sh -ec 'sqlite3 -cmd ".timeout 5000" -cmd "PRAGMA foreign_keys=ON" "$DATABASE_PATH" "$1"' sh "$1"; }
work_count="SELECT count(*) FROM drawing_archive WHERE chat_id='vk:$chat' AND user_id='vk:73' AND delivery='delivered'"
eq_sql "$work_count" 1
eq_sql "SELECT count(*) FROM drawing_publications WHERE original=1 AND position=1" 1
eq_sql "SELECT length(photo) FROM drawing_archive" "$(awk '{print $2}' "$fixture/photo-sizes")"
write_fixture "INSERT INTO questionnaire_progress(chat_id,generation,user_id,attempt,presentation,template,state,answers)
 SELECT chat_id,generation,'vk:73','one','test','{}','completed','[]' FROM chat_connections WHERE chat_id='vk:$chat' AND state='active'"
reply=$(sql "SELECT m.platform_message_id FROM drawing_publications p JOIN messages m ON p.answer_id=m.id")
[[ $reply =~ ^[0-9]+$ ]]
node "$root/ops/stack/tests/drawing-reply.mjs" "$fixture" "$chat" "$reply"
stack_wait count '/анкета фото подтвердить ' 1
confirm() { grep -oE '/анкета фото подтвердить [0-9a-f]{16}' "$fixture/answers.jsonl" | tail -1; }
pictures="SELECT count(*) FROM questionnaire_pictures WHERE image IS NOT NULL"
eq_sql "$pictures" 0
send_event "$chat" 200004 "$(confirm)"
stack_wait eq_sql "$pictures" 1
stack_wait eq_sql "$idle" 0
echo 'В отсутствие кабинета сохранена выбранная работа.'
docker compose start cabinet
sed '/^check_running_cancel()/,$d' "$root/ops/gateway/tests/scenarios.sh" >"$work/private.sh"
echo 'bind_owner 30' >>"$work/private.sh"
bash "$work/private.sh" gateway "$fixture" "$root"
docker compose stop openclaw
sleep 3
send_event "$chat" 200005 '/анкета показать'
stack_wait count '"attachment":"photo-42_322"' 2
stack_wait eq_sql "$idle" 0
orders 1
uploads 2
send_event 73 31 'Пенёк, привет'
stack_wait eq_sql "SELECT count(*) FROM disclosure_publications WHERE chat_id='vk:73' AND state='delivered'" 1
sleep 2
touch "$fixture/after-send"
send_event 73 32 'Пенёк, /нарисуй лодку'
stack_wait test -s "$fixture/sent"
docker compose stop -t 2 gateway
rm "$fixture/after-send"
docker compose start gateway
stack_wait online
stack_wait eq_sql "$idle" 0
orders 2
uploads 3
eq_sql "$work_count" 1
eq_sql "SELECT count(*) FROM drawing_archive WHERE chat_id='vk:73' AND user_id='vk:73'" 1
if eq_sql "SELECT state FROM chat_connections WHERE chat_id='vk:$chat'" uncertain;then
 bot node dist/app/cli.js resolve-chat "vk:$chat" --continue
fi
send_event "$chat" 200006 '/анкета фото снять'
stack_wait count '/анкета фото подтвердить ' 2
send_event "$chat" 200007 "$(confirm)"
stack_wait eq_sql "$pictures" 0
stack_wait eq_sql "$idle" 0
eq_sql "$work_count" 1
orders 2
count '"attachment":"photo-42_322"' 3
echo 'После восстановления шлюза вторая отправка отсутствует. Снятие картинки не удалило работу.'
docker compose start openclaw
stack_wait stack_healthy openclaw
docker compose stop penek
source "$root/ops/stack/tests/drawing-owner-route.sh"
cp "$work/previous.json" compose.yaml
docker compose run --rm --no-deps -T --entrypoint sh penek -ec '
 test -s "$DATABASE_PATH.before239"
 sqlite3 "$DATABASE_PATH" ".restore $DATABASE_PATH.before239"'
docker compose up -d --no-deps --force-recreate --wait --wait-timeout 180 penek
stack_wait online
eq_sql "SELECT count(*) FROM sqlite_master WHERE name IN ('questionnaire_pictures','drawing_archive')" 0
[[ $(docker compose ps -q | wc -l) == 4 ]]
echo 'Снимок до миграций доступен предыдущей версии.'
