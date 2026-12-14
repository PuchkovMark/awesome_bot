#!/usr/bin/env bash
# Внешний оператор. Новых контейнеров и подключений каталогов не создаёт.
set -euo pipefail
if [[ $# != 1 || ! $1 =~ ^(create|status|verify|restore|stop|start)$ ]]; then
  echo "Использование: $0 create|status|verify|restore|stop|start" >&2
  exit 2
fi
operator=(env -i /usr/local/bin/node /opt/awesome-bot-app/dist/app/backup-operator.js "$1")
if [[ -n ${BOT_CONTAINER:-} ]]; then
  [[ $BOT_CONTAINER =~ ^[A-Za-z0-9][A-Za-z0-9_.-]*$ ]] || exit 2
  exec docker exec --user 20181:20181 "$BOT_CONTAINER" "${operator[@]}"
fi
cd "$(dirname "$0")/../.."
exec docker compose exec -T --user 20181:20181 penek "${operator[@]}"
