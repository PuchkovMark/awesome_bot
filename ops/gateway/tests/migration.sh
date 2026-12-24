#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
umask 077
test -f dist/gateway/transfer.js || { echo "Для проверки переноса нужна сборка npm run build." >&2; exit 1; }
scratch="$(mktemp -d)"
trap 'find "$scratch" -maxdepth 1 -type f -delete && rmdir "$scratch"' EXIT
source_db="$scratch/source.sqlite"
gateway_db="$scratch/gateway.sqlite"
bundle="$scratch/routes.json"
transfer() {
  node dist/gateway/transfer.js "$1" "$2" "$bundle" "${3:-314}" 73
}
must_refuse() {
  if "$@" >/dev/null 2>&1; then
    echo "Проверка защиты переноса VK не пройдена." >&2
    exit 1
  fi
}
node --input-type=module - "$source_db" <<'NODE'
import Database from 'better-sqlite3';
import { migrate } from './dist/storage/migrate.js';
const db=new Database(process.argv[2]);
migrate(db);
db.exec(`
INSERT INTO poll_checkpoints VALUES('vk','314','0000000123',4);
INSERT INTO vk_private_links (community,peer,epoch,boundary,route_key)
VALUES (314,73,'fixture',1,randomblob(32));
INSERT INTO vk_private_routes(community,peer,cmid,epoch,route,state,accepted_at,issued,parts)
VALUES (314,73,2,'fixture','harness','pending',unixepoch()*1000,1,2);
INSERT INTO vk_private_deliveries VALUES (314,73,2,0,101,1,3),(314,73,2,1,102,1,NULL);
`);
db.close();
NODE
must_refuse transfer export "$source_db" 315
transfer export "$source_db"
transfer import "$gateway_db"
transfer import "$gateway_db"
must_refuse transfer verify "$gateway_db" 315
test -f "$bundle"
mv "$bundle" "$bundle.held"
must_refuse transfer verify "$gateway_db"
mv "$bundle.held" "$bundle"
transfer verify "$gateway_db"
test ! -f "$bundle"
transfer verify "$gateway_db"
transfer verify "$gateway_db"
transfer rollback "$gateway_db"
transfer release "$source_db"
test ! -f "$bundle"
gateway_db="$scratch/second.sqlite"
transfer export "$source_db"
transfer import "$gateway_db"
transfer verify "$gateway_db"
node --input-type=module - "$gateway_db" <<'NODE'
import assert from 'node:assert/strict';
import { openGatewayStore } from './dist/gateway/storage.js';
const store=openGatewayStore(process.argv[2],314);
assert.equal(store.checkpoint.position,'0000000123');
assert.deepEqual(store.db.prepare('SELECT send_id,received FROM vk_private_deliveries ORDER BY part').raw().all(),[[101,3],[102,null]]);
assert.equal(store.db.prepare("SELECT name FROM sqlite_schema WHERE name='messages'").get(),undefined);
assert.throws(()=>openGatewayStore(process.argv[2],314));
store.db.exec('UPDATE gateway_stream SET received=1');
store.close();
NODE
must_refuse transfer verify "$gateway_db"
must_refuse transfer rollback "$gateway_db"
must_refuse transfer release "$source_db"
echo "Переход VK проверен. До события возврат состоялся, после события повторный приём закрыт."
