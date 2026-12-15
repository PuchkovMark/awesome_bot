#!/usr/bin/env bash
# Только прежняя политика этой установки. Данные и получатель VK не заменяются.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
here=$root/ops/stack/tests
manifest=$(realpath "${1:?Нужен манифест стенда}")
[[ $manifest == "$(realpath ../../probe/manifest.json)" ]]
node "$here/network-model.mjs" check "$manifest" >/dev/null
project=$(node "$here/network-model.mjs" project "$manifest")
operator=/usr/local/lib/penek-network/network/operator.mjs
[[ -f /etc/penek-network/$project.json.previous ]]
archive() { BOT_CONTAINER=$(docker compose ps -q penek) bash "$root/ops/bot/backup.sh" "$1"; }
witness() {
  for role in penek cabinet gateway openclaw;do
    docker compose ps -q "$role"
    docker compose exec -T "$role" node -e 'const fs=require("node:fs"); console.log(require("node:crypto").createHash("sha256").update(fs.readFileSync("/var/lib/stack-init/installation.json")).digest("hex"))'
  done
  docker compose exec -T gateway node --input-type=module - <<'JS'
import {createHash} from 'node:crypto';
import Database from 'better-sqlite3';
const db=new Database(process.env.DATABASE_PATH,{readonly:true});
const digest=createHash('sha256');
for(const table of ['vk_private_routes','vk_private_deliveries','gateway_actions'])
  digest.update(JSON.stringify(db.prepare('SELECT * FROM '+table).all()));
console.log(digest.digest('hex'));
db.close();
JS
  nft --stateless list table inet penek184_control |sha256sum
}
archive verify
bash "$here/isolation.sh" network "$manifest"
before=$(witness)
if ! /usr/bin/node "$operator" rollback "$project" ||
   ! /usr/bin/node "$operator" verify "$project";then
  docker compose stop
  echo 'Защита не подтверждена, стендовые роли остановлены.' >&2
  exit 1
fi
archive verify
[[ $(witness) == "$before" ]]
bash "$here/isolation.sh" network "$manifest"
echo 'Проверены прежняя защита, контейнеры, история маршрутов, чужая контрольная таблица и копия.'
