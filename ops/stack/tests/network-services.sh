#!/usr/bin/env bash
# Только уникальный проект 184 с имитатором VK и вымышленными ключами.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
here=$root/ops/stack/tests
manifest=$(realpath "${1:?Нужен манифест стенда}")
fixture=$(node "$here/network-model.mjs" check "$manifest")
[[ $manifest == "$(realpath ../../probe/manifest.json)" && -s $fixture/vk-provider.mjs ]]
bash "$here/isolation.sh" network "$manifest"
curl --max-time 10 --noproxy '*' -fsS http://127.0.0.1:5173/readyz >/dev/null
service() { docker compose exec -T "$1" node /opt/stack/operator.mjs "$1" <<< "$2"; }
cabinet() { docker compose exec -T cabinet node --input-type=module - "$1" <"$here/cabinet.mjs"; }
ready() { docker compose up -d --no-deps --wait --wait-timeout 220 "$1"; }
bot=$(docker compose ps -q penek)
node "$root/ops/gateway/tests/fixture.mjs" "$fixture" 2000000004 1 /status
for n in {1..60}; do
  if docker compose exec -T penek sh -ec 'sqlite3 -readonly "$DATABASE_PATH" "SELECT chat_id FROM chat_connections"' | grep -Fx vk:2000000004; then break;fi
  sleep 1
done
docker compose exec -T penek node dist/app/cli.js resolve-chat vk:2000000004 --new
cabinet online
docker compose exec -T openclaw sh -ec 'test ! -r /run/awesome-bot-admin/control.sock && test ! -e /run/awesome-bot-operator/operator.sock'
if docker compose exec -T --user 20178:20178 openclaw node /app/admin-session.mjs >/dev/null 2>&1; then exit 1; fi
docker compose stop penek
cabinet offline
ready penek
cabinet resumed
docker compose stop openclaw
service penek '{"operation":"status"}' | grep -q '"vk":"connected"'
ready openclaw
docker compose stop gateway
cabinet resumed
tar -C "$root/tests/fixtures" -cf - documents | docker compose exec -T penek tar -C /tmp -xf -
sed 's@/fixtures/@/tmp/documents/@g' "$root/ops/bot/tests/documents.mjs" | docker compose exec -T penek node --input-type=module -
BOT_CONTAINER=$bot bash "$root/ops/bot/backup.sh" create
BOT_CONTAINER=$bot bash "$root/ops/bot/backup.sh" verify
ready gateway
docker compose stop cabinet
service gateway '{"operation":"operator_link_status"}' | grep -q '"ready":true'
service penek '{"operation":"status"}' | grep -q '"vk":"connected"'
ready cabinet
bash "$root/ops/gateway/tests/scenarios.sh" network184 "$fixture" "$root" "$manifest"
bash "$here/isolation.sh" network "$manifest"
echo 'Каналы, документы и копия проверены. Отдельно проверьте Codex, внешний поиск и интерактивный доступ администратора.'
