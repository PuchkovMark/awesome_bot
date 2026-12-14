#!/usr/bin/env bash
# Для каждой роли отдельный холодный пуск. Три соседа работают до её
# появления, во время следующей остановки и после восстановления связи.
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ -s $work/vk-fixture/vk-provider.mjs ]]
roles=(gateway penek openclaw cabinet)
turn=0
cabinet_ready() {
  docker compose exec -T cabinet node -e '
    fetch("http://127.0.0.1:5174/readyz").then(r=>process.exit(r.status===Number(process.argv[1]) ? 0 : 1))' "$1"
}
vk_connected() {
  docker compose exec -T gateway node dist/gateway/cli.js status |grep -Fq "\"penek\":$1"
}
private_ready() {
  stack_service gateway '{"operation":"operator_link_status"}' | grep -Fq "\"ready\":$1"
}
reply_received() {
  [[ $(grep -Fc 'Доступные команды' "$work/vk-fixture/answers.jsonl") == "$turn" ]]
}
message() {
  turn=$((turn+1))
  node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" 74 "$turn" '/помощь'
  stack_wait reply_received
}
stamp() {
  docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$(docker compose ps -q "$1")"
}
test_remaining() {
  local excluded=$1
  [[ $(docker compose ps -q |wc -l) == 3 ]]
  for role in "${neighbors[@]}"; do
    stack_healthy "$role"
    [[ $(stamp "$role") == "${before[$role]}" ]]
  done
  if [[ $excluded != cabinet ]]; then
    if [[ $excluded == penek ]]; then stack_wait cabinet_ready 503; else stack_wait cabinet_ready 200; fi
  fi
  if [[ $excluded == gateway ]]; then
    docker compose exec -T openclaw curl --noproxy '*' --max-time 6 -fsS \
      --unix-socket /run/awesome-bot-service/service.sock --json '{"operation":"status"}' \
      http://localhost/v1/call |grep -Fq '"state":"running"'
  elif [[ $excluded == penek ]]; then
    stack_wait vk_connected false
    stack_wait private_ready true
  else
    if [[ $excluded == openclaw ]];then stack_wait private_ready false; fi
    stack_wait vk_connected true
    message
  fi
}
test_recovered() {
  [[ $(docker compose ps -q |wc -l) == 4 ]]
  for role in "${neighbors[@]}"; do
    [[ $(stamp "$role") == "${before[$role]}" ]]
  done
  stack_wait cabinet_ready 200
  stack_wait vk_connected true
  stack_wait private_ready true
  message
}
declare -A before
for delayed in "${roles[@]}"; do
  echo "Задерживаем запуск $delayed."
  neighbors=()
  for role in "${roles[@]}"; do
    if [[ $role != "$delayed" ]];then neighbors+=("$role");fi
  done
  docker compose up -d --wait --wait-timeout 220 "${neighbors[@]}"
  for role in "${neighbors[@]}";do before[$role]=$(stamp "$role");done
  test_remaining "$delayed"
  if [[ $delayed == penek ]]; then python3 -B "$root/ops/stack/tests/terminal.py"; fi
  docker compose up -d --wait --wait-timeout 220
  test_recovered
  docker compose stop "$delayed"
  test_remaining "$delayed"
  docker compose start "$delayed"
  stack_wait stack_healthy "$delayed"
  test_recovered
  docker compose down
  echo "Подтверждено восстановление $delayed без перезапуска трёх соседей."
done
