#!/usr/bin/env bash
# Поднимается только копия прежнего состава. Внешние службы и сеть не используются.
set -euo pipefail
source "$(dirname "$0")/lab.sh"
mode=${1:-baseline}
[[ $mode == baseline || $mode == recovery || $mode == transition ]] || exit 2
legacy="$work/previous"
previous="$project-prior"
install -d -m 700 "$legacy"/{penek,documents,cabinet,openclaw} "$legacy/openclaw/secrets"
cat > "$legacy/previous.env" <<ENV
COMPOSE_PROJECT_NAME=$previous
BOT_IMAGE=awesome-bot:183-lab
BOT_ENV_FILE=$legacy/penek.env
BOT_DATA_DIR=$legacy/penek
BOT_WORKSPACE_DIR=$legacy/documents
BOT_DATABASE_NAME=previous.sqlite
BOT_UID=1000
BOT_GID=1000
BOT_OWNER_ID=vk:73
OPENCLAW_IMAGE=awesome-openclaw:183-lab
CABINET_IMAGE=awesome-cabinet:183-lab
CABINET_DATA_DIR=$legacy/cabinet
HARNESS_DATA_DIR=$legacy/openclaw
LLM_MODEL=synthetic
ENV
printf 'BOT_OWNER_ID=vk:73\nVK_GROUP_ID=42\nMESSAGE_RETENTION_DAYS=30\nBOT_BACKUP_SCHEDULE=external\n' > "$legacy/penek.env"
printf 'synthetic' > "$legacy/openclaw/secrets/model_key"
printf 'no-real-token' > "$legacy/openclaw/secrets/gateway_token"
cat > "$legacy/offline.yaml" <<'YAML'
x-prior: &prior
  networks: !reset []
  network_mode: none
  restart: "no"
  entrypoint: ["/bin/sh"]
  command: ["-c", "exit 0"]
services:
  bot:
    <<: *prior
    command: ["-c", "exec sleep 180"]
  openclaw:
    <<: *prior
  cabinet:
    <<: *prior
    ports: !reset []
YAML
compose=(docker compose --project-directory "$root" --env-file "$legacy/previous.env")
old=("${compose[@]}" -f "$root/ops/recovery/compose.yaml" -f "$root/ops/recovery/compose.bot.yaml" -f "$root/ops/recovery/compose.cabinet.yaml" -f "$legacy/offline.yaml")
cleanup_legacy() {
  local status=$?
  "${old[@]}" down --timeout 4 --volumes >/dev/null 2>&1 || status=1
  (exit "$status") || cleanup_stack
  cleanup_stack
}
trap cleanup_legacy EXIT
test "$("${old[@]}" config --services|sort|paste -sd ' ')" = 'bot cabinet openclaw'
"${old[@]}" config --format json | python3 -c '
import json,sys
from pathlib import Path
profile=json.load(sys.stdin)
assert profile["name"]==sys.argv[2]
for s in profile["services"].values():
    assert s["network_mode"]=="none" and not s.get("ports")
    assert all(Path(v["source"]).is_relative_to(sys.argv[1]) for v in s["volumes"])
' "$legacy" "$previous"
node "$root/ops/openclaw/prepare-config.mjs" "$legacy/openclaw/sqlite" --fresh --bot --private
python3 - "$legacy" <<'PY'
from pathlib import Path
import os,sys,sqlite3,json
root=Path(sys.argv[1])
db=root/'cabinet/auth.sqlite'
with sqlite3.connect(db) as connection:
    connection.executescript("""
      CREATE TABLE sessions(hash TEXT PRIMARY KEY,user_id TEXT NOT NULL,kind TEXT NOT NULL,expires_at INTEGER NOT NULL);
      CREATE TABLE attempts(state TEXT PRIMARY KEY,browser TEXT NOT NULL,verifier TEXT NOT NULL,expires_at INTEGER NOT NULL);
      CREATE TABLE launches(proof TEXT PRIMARY KEY,expires_at INTEGER NOT NULL);
      INSERT INTO sessions VALUES('confirmed','vk:73','browser',4102444800000);
      PRAGMA application_id=0x41574231;
      PRAGMA user_version=1;
    """)
db.chmod(0o600)
personal=root/'openclaw/sqlite'
state=personal/'state'
(state/'.first-start').unlink()
(state/'state').mkdir()
(state/'client').mkdir()
shared=state/'state/openclaw.sqlite'
with sqlite3.connect(shared) as connection:
    connection.executescript("CREATE TABLE agent_databases(agent_id TEXT);CREATE TABLE schema_meta(meta_key TEXT PRIMARY KEY,created_at INTEGER);INSERT INTO schema_meta VALUES('primary',31)")
info=shared.stat()
with sqlite3.connect(state/'client/credentials.sqlite') as connection:
    connection.execute('CREATE TABLE client_credential_migration(version INTEGER,phase TEXT,source_store TEXT)')
    connection.execute("INSERT INTO client_credential_migration VALUES(1,'complete',?)",(json.dumps({'sharedFile':{'path':'./state/openclaw.sqlite','dev':str(info.st_dev),'ino':str(info.st_ino)}}),))
(personal/'workspace/private.txt').write_text('Личный документ')
(root/'documents/penek.txt').write_text('Материал Пенька')
(root/'documents/заметка-shm').write_text('Обычный файл')
PY
docker run --rm -i --pull never --read-only --network none --cap-drop ALL --security-opt no-new-privileges --tmpfs /tmp \
  --user 1000:1000 -v "$legacy/penek:/store" --entrypoint node awesome-bot:183-lab --input-type=module - <<'JS'
import Database from 'better-sqlite3';
import {migrate} from './dist/storage/migrate.js';
import {runBackup} from './dist/app/database-backup.js';
import assert from 'node:assert/strict';
process.umask(0o077);
const databasePath='/store/previous.sqlite';
const db=new Database(databasePath);
migrate(db);
db.exec(`
INSERT INTO poll_checkpoints VALUES('vk','42','12',7);
INSERT INTO chats (chat_id,title,timezone,enabled,created_at,response_mode) VALUES ('vk:2000000004','Контроль','UTC',1,unixepoch()*1000,'normal');
INSERT INTO chat_connections(chat_id,generation,revision,state,creator_id,creator_applied,established) VALUES('vk:2000000004',7,2,'active','vk:73',1,1);
INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES('vk:2000000004','vk:cmid:9','vk:74','Стенд','user','Нить разговора',unixepoch()*1000);
INSERT INTO vk_private_links(community,peer,epoch,boundary,route_key) VALUES(42,73,'prior',1,randomblob(32));
INSERT INTO vk_private_routes(community,peer,cmid,epoch,route,state,accepted_at,issued,parts)
VALUES(42,73,9,'prior','harness','pending',unixepoch()*1000,1,1);
INSERT INTO vk_private_deliveries VALUES(42,73,9,0,31,1,8);
`);
db.close();
const result=await runBackup({databasePath,messageRetentionDays:30},'create');
assert.ok(result.ok,result.outcome);
assert.equal(result.verification.outcome,'verified');
assert.ok(Number.isSafeInteger(result.closedThrough));
JS
test -s "$legacy/penek/backups/latest.sqlite"
test -f "$legacy/openclaw/sqlite/workspace/private.txt"
test -s "$legacy/cabinet/auth.sqlite"
"${old[@]}" up -d --pull never --no-build >/dev/null
if [[ $mode == transition ]];then
  install -d ops/stack ops/openclaw/migration
  cp "$root"/ops/stack/{volumes.py,copy.mjs,transition.sh,transition.py,openclaw-backup.py} ops/stack/
  cp "$root"/ops/openclaw/migration/{recovery,volume-profile,layout}.py ops/openclaw/migration/
  transition=(bash ops/stack/transition.sh "$config" "$previous" "$work/hand-off")
  if "${transition[@]}" prepare --timer-disabled 2>/dev/null;then exit 1;fi
fi
"${old[@]}" stop -t 4 >/dev/null
if [[ $mode == recovery ]]; then
  "${compose[@]}" -f "$root/ops/recovery/compose.openclaw-postgres.yaml" -f "$root/ops/recovery/compose.owner-work.yaml" config --services |sort|paste -sd ' ' | grep -Fx 'openclaw owner-config owner-db-init owner-runner owner-work postgres'
  python3 -B "$root/ops/openclaw/tests/sqlite-recovery.py"
fi
if [[ $mode == transition ]];then
  if "${transition[@]}" prepare 2>/dev/null; then exit 1; fi
  if bash ops/stack/transition.sh "$config" "$project" "$work/hand-off" prepare --timer-disabled 2>/dev/null; then exit 1; fi
  # Оборвать тестовую копию оператора после записи профиля до фиксации шага.
  sed -i '/backup(config,.*handoff=/a\                raise SystemExit(82)' ops/stack/transition.py
  result=0
  "${transition[@]}" prepare --timer-disabled || result=$?
  [[ $result == 82 ]]
  cp "$root/ops/stack/transition.py" ops/stack/
  "${transition[@]}" prepare --timer-disabled
  "${transition[@]}" prepare --timer-disabled
  # Меняем только одноразовую копию оператора. Имитируем потерю процесса
  # между атомарной сменой состояния тома и записью хода в общий журнал.
  for point in verify openclaw cabinet penek gateway; do
    cp "$root/ops/stack/transition.py" ops/stack/
    if [[ $point == verify ]]; then
      sed -i "/transfer('verify')/a\        raise SystemExit(83)" ops/stack/transition.py
    else
      sed -i "/check(control(role,'release')=='open')/a\            if role=='$point': raise SystemExit(83)" ops/stack/transition.py
    fi
    result=0
    "${transition[@]}" activate --timer-disabled || result=$?
    [[ $result == 83 ]]
  done
  cp "$root/ops/stack/transition.py" ops/stack/
  "${transition[@]}" activate --timer-disabled
  "${transition[@]}" activate --timer-disabled
  check_copy() {
    local role=$1 path=$2 query=$3 expected=$4
    local volume="${project}_$role-data" image=$role
    if [[ $role == penek ]]; then image=bot; fi
    docker run --rm --pull never --network none --user 1000:1000 --read-only --security-opt no-new-privileges \
     --cap-drop ALL --entrypoint node -v "$volume:/profile" "awesome-$image:183-lab" --input-type=module -e '
      import {DatabaseSync} from "node:sqlite";
      import assert from "node:assert/strict";
      const db=new DatabaseSync("/profile/"+process.argv[1],{readOnly:true});
      assert.equal(String(Object.values(db.prepare(process.argv[2]).get())[0]),process.argv[3]);db.close();' "$path" "$query" "$expected"
  }
  check_copy gateway gateway.sqlite "SELECT position FROM gateway_stream WHERE ready=1" 12
  check_copy gateway gateway.sqlite "SELECT received FROM vk_private_deliveries WHERE cmid=9" 8
  check_copy cabinet auth.sqlite "SELECT user_id FROM sessions WHERE hash='confirmed'" vk:73
  check_copy penek main.sqlite "SELECT generation FROM chat_connections WHERE chat_id='vk:2000000004' AND creator_id='vk:73'" 7
  check_copy penek main.sqlite "SELECT text FROM messages WHERE chat_id='vk:2000000004'" 'Нить разговора'
  check_copy penek .awesome-bot-maintenance/state.sqlite "SELECT json_extract(state,'$.verification.outcome') FROM backup_control" verified
  original_deadline=$(python3 - "$legacy/penek/.awesome-bot-maintenance/state.sqlite" <<'PYTHON'
import sqlite3,sys
with sqlite3.connect('file:'+sys.argv[1]+'?mode=ro',uri=True) as db:
    print(db.execute("SELECT json_extract(state,'$.schedule.closedThrough') FROM backup_control").fetchone()[0])
PYTHON
)
  [[ $original_deadline =~ ^[0-9]+$ ]]
  check_copy penek .awesome-bot-maintenance/state.sqlite "SELECT json_extract(state,'$.schedule.closedThrough') FROM backup_control" "$original_deadline"
  check_document() {
    local role=$1 path=$2 image=$3 expected=$4
    [[ $(docker run --rm --pull never --network none --user 1000:1000 --read-only --security-opt no-new-privileges \
      --cap-drop ALL --entrypoint cat -v "${project}_$role:/profile:ro" "awesome-$image:183-lab" "/profile/$path") == "$expected" ]]
  }
  check_document penek-documents penek.txt bot 'Материал Пенька'
  check_document penek-documents заметка-shm bot 'Обычный файл'
  check_document openclaw-workspace private.txt openclaw 'Личный документ'
  "${transition[@]}" rollback --timer-disabled
  python3 - "$legacy/penek/previous.sqlite" <<'PY'
import sqlite3,sys
with sqlite3.connect(sys.argv[1]) as db:
    assert db.execute('SELECT token FROM queue_lease').fetchone()==(None,)
    assert db.execute('SELECT epoch FROM vk_private_links').fetchone()==('prior',)
PY
fi
echo "Прежний комплект и этап $mode проверены на выделенных данных."
