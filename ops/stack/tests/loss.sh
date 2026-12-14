#!/usr/bin/env bash
# Имитируем пустой том поверх правильного назначения только в одноразовом процессе.
# Исходные данные не удаляем и не меняем.
set -euo pipefail
source "$(dirname "$0")/lab.sh"
docker compose up -d --wait --wait-timeout 65 gateway penek cabinet
docker compose stop gateway penek cabinet
reject_empty() {
  local service=$1 target=$2 status=0 blank
  blank=$(mktemp -d "$work/empty.XXXXXXXX")
  docker compose run -T --rm --no-deps -v "$blank:$target" "$service" node -e 'process.exit(27)' > "$work/refusal" 2>&1 || status=$?
  [[ $status == 1 ]]
  grep -F "$service — проверьте комплект данных" "$work/refusal" >/dev/null
  [[ -z $(ls -A "$blank") ]]
}
for service in gateway penek cabinet; do reject_empty "$service" /var/lib/stack-init;done
reject_empty penek /var/lib/penek/data
reject_empty penek /var/lib/penek/documents
reject_empty gateway /var/lib/gateway/data
reject_empty cabinet /var/lib/penek-cabinet
docker compose up -d --wait --wait-timeout 65 gateway penek cabinet
stack_service penek '{"operation":"status"}' |grep -q '"state":"running"'
echo 'Потеря служебной отметки и каждого проверенного тома остановила запуск. Исходные комплекты сохранены.'
