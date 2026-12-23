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
 test "$(sqlite3 "$DATABASE_PATH" "SELECT count(*) FROM sqlite_master WHERE name=\"model_cost_details\"")" = 0
 sqlite3 -cmd ".timeout 5000" "$DATABASE_PATH" ".backup $DATABASE_PATH.before200"'
test_memes=yes
source "$root/ops/stack/tests/drawing-fixture.sh"
write_fixture() { bot sh -ec 'sqlite3 -cmd ".timeout 5000" -cmd "PRAGMA foreign_keys=ON" "$DATABASE_PATH" "$1"' sh "$1"; }
[[ -f "$root/dist/storage/migrations/134-token-breakdown.js" ]]
drawn="SELECT count(*) FROM drawing_archive"
eq_sql "$drawn" 1
send_event "$chat" 3 '[club42|Пенёк] сделай мем о переносе встречи на пятницу'
stack_wait uploads 2
stack_wait count '"attachment":"photo-42_322"' 2
stack_wait eq_sql "$idle" 0
eq_sql "SELECT count(*) FROM web_photo_publications WHERE meme_scene='meeting_clock' AND receipt IS NOT NULL" 1
orders 1
echo 'Беседа получила два кадра, пока кабинет не работал.'
docker compose start cabinet
stack_wait stack_healthy cabinet
write_fixture "INSERT OR IGNORE INTO bot_admin_grants(chat_id,user_id,basis,granted_at,granted_by) VALUES ('vk:2000000004','vk:74','explicit',unixepoch()*1000,'vk:73');"
sed '/^async function launch/,$d' "$root/ops/stack/tests/cabinet-controls.mjs" > "$work/check.mjs"
cat "$root/ops/stack/tests/token-breakdown.mjs" >>"$work/check.mjs"
check_report() { docker compose exec -T cabinet node --input-type=module - "$1" <"$work/check.mjs"; }
check_report allowed
write_fixture "DELETE FROM bot_admin_grants WHERE chat_id='vk:2000000004' AND user_id='vk:74'"
check_report revoked
echo 'Суммы владельца и администратора совпадают. После отзыва доступ закрыт.'
sed '/^check_running_cancel()/,$d' "$root/ops/gateway/tests/scenarios.sh" >"$work/private.sh"
echo 'bind_owner 30' >>"$work/private.sh"
bash "$work/private.sh" gateway "$fixture" "$root"
docker compose stop openclaw
send_event 73 31 'Пенёк, привет'
stack_wait eq_sql "SELECT count(*) FROM disclosure_publications WHERE chat_id='vk:73' AND state='delivered'" 1
stack_wait eq_sql "$idle" 0
uploads 2
touch "$fixture/after-send"
send_event 73 32 'Пенёк, сделай мем о переносе встречи на пятницу'
stack_wait test -s "$fixture/sent"
docker compose stop -t 2 gateway
rm "$fixture/after-send"
docker compose start gateway
stack_wait online
stack_wait eq_sql "$idle" 0
orders 1
uploads 3
eq_sql "$drawn" 1
count '"attachment":"photo-42_322"' 3
eq_sql "SELECT count(*) FROM web_photo_publications p
  JOIN token_work_reports w USING(job_id) JOIN response_traces t USING(job_id)
  WHERE w.chat_id='vk:73' AND w.sends=1 AND p.meme_scene='meeting_clock'
    AND w.result=json_extract(t.payload,'$.publication.status')
    AND ((w.result='unknown' AND p.receipt IS NULL) OR (w.result='delivered' AND p.receipt IS NOT NULL))" 1
python3 - "$fixture/answers.jsonl" <<'PY'
import sys,json
a=[r for r in map(json.loads,open(sys.argv[1])) if r.get('attachment')=='photo-42_322']
assert [r['peer_id'] for r in a]==[2000000004,2000000004,73] and a[-1]['text'].startswith('[Пенёк]')
PY
docker compose start openclaw
stack_wait stack_healthy openclaw
docker compose stop penek
source "$root/ops/stack/tests/drawing-owner-route.sh"
cp "$work/previous.json" compose.yaml
docker compose run --rm --no-deps -T --entrypoint sh penek -ec '
 test -s "$DATABASE_PATH.before200"
 sqlite3 "$DATABASE_PATH" ".restore $DATABASE_PATH.before200"'
docker compose up -d --no-deps --force-recreate --wait --wait-timeout 180 penek
stack_wait online
eq_sql "SELECT count(*) FROM sqlite_master WHERE name='model_cost_details'" 0
[[ $(docker compose ps -q | wc -l) == 4 ]]
echo 'Шлюз и четыре сервиса восстановлены. Откат проверен на снимке.'
