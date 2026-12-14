#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
case ${1:-} in
  clean)
    bash "$0" run 1
    bash "$0" run 2
    exit ;;
  all)
    for test in images legacy initialization loss profile channels transition documents;do bash "$root/ops/stack/tests/$test.sh";done
    bash "$root/ops/stack/tests/legacy.sh" recovery
    bash "$0" clean
    bash "$root/ops/stack/tests/delayed.sh"
    bash "$root/ops/gateway/tests/acceptance.sh" all
    bash "$root/ops/gateway/tests/acceptance.sh" restore
    bash "$root/ops/stack/tests/isolation.sh" files
    BOT_IMAGE=awesome-bot:183-lab bash "$root/ops/bot/tests/backup-runtime.sh" all
    bash "$root/ops/stack/tests/backup-live.sh"
    bash "$root/ops/stack/tests/isolation.sh" network "${2:-}"
    exit ;;
  run|--isolated) ;;
  *) echo 'Укажите clean или all.' >&2;exit 2 ;;
esac
source "$root/ops/stack/tests/lab.sh"
[[ -s $work/vk-fixture/vk-provider.mjs ]]
roles=(penek cabinet gateway openclaw)
stamp() {
  local id
  id=$(docker compose ps -q "$1")
  docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$id"
}
all_ready() {
  for role in "${roles[@]}";do stack_wait stack_healthy "$role";done
}
docker compose config --services
docker compose up -d
all_ready
docker compose ps
test "$(docker compose ps -q | wc -l)" = 4
declare -A before
for role in "${roles[@]}";do
  before[$role]=$(stamp "$role")
  docker compose exec -T "$role" sh -ec 'test -s /var/lib/stack-init/installation.json && echo verified >/var/lib/stack-init/check'
done
docker compose up -d
for role in "${roles[@]}";do [[ $(stamp "$role") == "${before[$role]}" ]];done
for selected in "${roles[@]}"; do
  timeout 1 docker compose logs -f "$selected" >"$work/log" || [[ $? == 124 ]]
  if grep -qE 'FAKE_|SECRET_TEST_182|Искусственный промпт' "$work/log"; then exit 1;fi
  docker compose restart "$selected"
  for role in "${roles[@]}"; do
    if [[ $role == "$selected" ]]; then continue;fi
    [[ $(stamp "$role") == "${before[$role]}" ]]
  done
  after=$(stamp "$selected")
  [[ $after != "${before[$selected]}" ]]
  before[$selected]=$after
  stack_wait stack_healthy "$selected"
done
docker compose down
docker compose up -d
all_ready
for role in "${roles[@]}";do
  docker compose exec -T "$role" sh -ec 'test "$(cat /var/lib/stack-init/check)" = verified'
done
stack_service penek '{"operation":"status"}' | grep -q '"vk":"connected"'
stack_service gateway '{"operation":"operator_link_status"}' | grep -q '"ready":true'
echo "Установка $2 проверена после повторного запуска, перезапусков, остановки и восстановления."
