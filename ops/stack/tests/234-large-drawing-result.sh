#!/usr/bin/env bash
# Только одноразовые данные. Локальная проверка с установленным ранее образом для отката.
set -euo pipefail
if [[ ${1:-} == --isolated ]]; then set -- --isolated gateway; fi
source "$(dirname "$0")/lab.sh"
[[ $project =~ ^penek182-[a-z0-9]{8}$ && -z $(docker compose config --networks) ]]
[[ -s "$work/vk-fixture/vk-provider.mjs" && -f "$root/dist/images/fit-jpeg.js" ]]
[[ -z $(find "$root/dist" -type l -print -quit) ]]
fixture=$work/vk-fixture
source "$root/ops/stack/tests/drawing-fixture.sh"
docker compose start cabinet
sed '/^check_running_cancel()/,$d' "$root/ops/gateway/tests/scenarios.sh" >"$work/private.sh"
echo 'bind_owner 30' >>"$work/private.sh"
bash "$work/private.sh" gateway "$fixture" "$root"
docker compose stop openclaw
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
uploads 2
python3 - "$fixture/answers.jsonl" <<'PY'
import sys,json
rows=[json.loads(s) for s in open(sys.argv[1])]
assert [(r['peer_id'],r['text']) for r in rows if r.get('attachment')=='photo-42_322']==[(2000000004,''),(73,'[Пенёк]')]
assert not any('Не получилось нарисовать' in r['text'] for r in rows)
PY
echo 'В личке сохранилась метка, после обрыва повторной выдачи нет.'
if eq_sql "SELECT state FROM chat_connections WHERE chat_id='vk:$chat'" uncertain;then
 bot node dist/app/cli.js resolve-chat "vk:$chat" --continue
fi
touch "$fixture/before-upload"
send_event "$chat" 3 '[club42|Пенёк] /нарисуй горы'
stack_wait uploads 3
docker compose stop -t 2 gateway
rm "$fixture/before-upload"
docker compose start gateway
stack_wait online
stack_wait eq_sql "$idle" 0
orders 3
[[ $(bot sh -c 'wc -c </tmp/caption-tries') == 3 ]]
count '"attachment":"photo-42_322"' 2
eq_sql "SELECT count(*) FROM image_generation_attempts WHERE attempted_at IS NOT NULL" 3
cat "$fixture/photo-sizes"
docker compose start openclaw
stack_wait stack_healthy openclaw
docker compose stop penek
send_event 73 33 'Прочитай check-115.txt, назови контрольное слово. Запрос 33.'
stack_wait count 'брусника-179-' 1
cp "$work/previous.json" compose.yaml
docker compose up -d --no-deps --force-recreate --wait --wait-timeout 180 penek
stack_wait online
eq_sql "SELECT count(*) FROM image_generation_attempts WHERE attempted_at IS NOT NULL" 3
count '"attachment":"photo-42_322"' 2
[[ $(docker compose ps -q | wc -l) == 4 ]]
echo 'Предыдущая версия прочла базу. Сервисы восстановлены.'
