#!/usr/bin/env bash
# Одноразовый проект без внешней сети. Все события и документы синтетические.
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
docker compose up -d --wait --wait-timeout 160
[[ $(docker compose ps -q | wc -l) == 4 ]]
ready203() {
  docker compose exec -T gateway node dist/gateway/cli.js status | grep -q '"penek":true'
}
send203() { node "$root/ops/gateway/tests/fixture.mjs" "$work/vk-fixture" 74 "$1" '/помощь'; }
answered203() { [[ $(grep -Fc 'Доступные команды' "$work/vk-fixture/answers.jsonl" || :) == "$1" ]]; }
probe203() {
  [[ $(docker inspect -f '{{.HostConfig.NetworkMode}}' "$(docker compose ps -q penek)") == none ]]
  docker compose exec -T penek node --input-type=module - < "$root/ops/stack/tests/attachments.mjs"
}
stack_wait ready203
probe203
send203 21
stack_wait answered203 1
docker compose stop openclaw cabinet
[[ $(docker compose ps -q | wc -l) == 2 ]]
stack_wait ready203
probe203
send203 22
stack_wait answered203 2
docker compose stop gateway
# Модельный порт видит отказ источника. Другие процессы Пенька живы.
stack_wait stack_healthy penek
docker compose up -d --no-deps --wait --wait-timeout 160 gateway openclaw cabinet
stack_wait ready203
send203 22
send203 23
stack_wait answered203 3
probe203
[[ $(docker compose ps -q gateway | wc -l) == 1 ]]
[[ $(docker compose ps -q | wc -l) == 4 ]]
! docker compose logs --no-color | grep -Eq 'private-attachment-203|FAKE_VK_182_TOKEN'
echo 'Стенд 203. Серия по номерам, изоляция бесед, допуск после обновления, повтор события без дубля, восстановление шлюза.'
