#!/usr/bin/env bash
set -euo pipefail
umask 077
# Запускать только в новой выгрузке git archive. Запросы модели остаются на loopback.
test -d ops/openclaw/tests && test ! -e .env && test ! -e .git
dir=$(mktemp -d /tmp/penek-port-XXXXXXXX)
pg=
container=
cleanup(){
  if [[ -n $container ]]; then docker rm -f "$container" >/dev/null || true; fi
  if [[ -n $pg ]]; then docker rm -f "$pg" >/dev/null || true; fi
  rm -rf -- "$dir"
}
trap cleanup EXIT
export POSTGRES_PASSWORD=$(openssl rand -hex 26)
pgimage=$(sed -n 's/^pgimage=//p' ops/openclaw/migration/port.sh)
test -n "$pgimage" && [[ "$pgimage" == postgres:17.*@sha256:* ]]
pg=$(docker run --pull never -d --rm --network none --tmpfs /var/lib/postgresql/data:size=1024m -e POSTGRES_PASSWORD "$pgimage")
for i in {1..70}; do
  if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -q; then break; fi
  sleep 1
done
sql(){ docker exec -i -u postgres "$pg" psql -XqAt -v ON_ERROR_STOP=1 -d "$1"; }
sql postgres <<'SQL'
CREATE ROLE openclaw_runtime LOGIN;
CREATE DATABASE openclaw OWNER openclaw_runtime;
SQL
sql openclaw <<'SQL'
CREATE EXTENSION unaccent; CREATE EXTENSION pg_trgm;
SQL
OPENCLAW_DATABASE_DSN=$(sed -n 's/^export OPENCLAW_DATABASE_DSN="\(.*\)"$/\1/p' ops/openclaw/migration/port.sh)
test -n "$OPENCLAW_DATABASE_DSN"
export OPENCLAW_DATABASE_DSN
export OPENCODE_API_KEY=synthetic OPENCLAW_GATEWAY_TOKEN=$(openssl rand -hex 32)
profile=$dir/sqlite
node ops/openclaw/prepare-config.mjs "$profile" --fresh --bot --private
# В старом профиле нет маркера инициализации новой SQLite.
unlink "$profile/state/.first-start"
install -d -m 2750 "$dir/service"
printf 'брусника-179-%s\n' "$(openssl rand -hex 5)" > "$profile/workspace/check-115.txt"
python3 - "$profile/state/openclaw.json" <<'PY'
import json,sys
p=sys.argv[1]
cfg=json.load(open(p))
cfg['database']=json.load(open('ops/openclaw/openclaw-postgres.json'))['database']
cfg['models']={'mode':'replace','providers':{'synthetic':{'baseUrl':'http://127.0.0.1:18093/v1','api':'openai-completions','apiKey':'localonly','models':[{'id':'probe-179','name':'Synthetic','contextWindow':128000,'maxTokens':4096}]}}}
cfg['agents']['defaults']['model']['primary']='synthetic/probe-179'
json.dump(cfg,open(p,'w'))
PY
old=${OPENCLAW_PORT_IMAGE:-awesome-personal-openclaw:2026.12.7}
args=(--pull never --network "container:$pg" --security-opt=no-new-privileges:true --cap-drop=ALL
 -e OPENCLAW_DATABASE_DSN -e OPENCODE_API_KEY -e OPENCLAW_GATEWAY_TOKEN -e LLM_MODEL=synthetic
 -e OPENCLAW_STATE_DIR=/home/node/.openclaw -e OPENCLAW_CONFIG_PATH=/home/node/.openclaw/openclaw.json
 -e OPENCLAW_SKIP_CHANNELS=1 -e OPENCLAW_DISABLE_BONJOUR=1 -e AWESOME_BOT_SERVICE=1 -e AWESOME_VK_PRIVATE_BRIDGE=1
 -v "$profile/state:/home/node/.openclaw" -v "$profile/workspace:/workspace" -v "$dir/service:/run/awesome-bot-service:ro"
 -v "$PWD/ops/openclaw/tests/vk-provider.mjs:/opt/provider.mjs:ro")
container=$(docker run -d "${args[@]}" "$old" sh -c 'node /opt/provider.mjs & exec node /app/openclaw.mjs gateway --bind loopback --port 18789')
for n in {1..95};do
  if docker exec "$container" curl -fsS http://127.0.0.1:18789/readyz >/dev/null 2>&1;then break;fi
  if [[ $(docker inspect -f '{{.State.Running}}' "$container") != true || $n == 95 ]]; then echo 'Gateway не запустился.' >&2;exit 1; fi
  sleep 1
done
VK_PRIVATE_GATEWAY_ACCEPTANCE_SOCKET="$dir/service/bridge.sock" VK_PRIVATE_GATEWAY_DELAY_TEST=0 \
 node node_modules/vitest/vitest.mjs run tests/vk-private-gateway-acceptance.test.ts --maxWorkers=1 -t 'установленный Gateway'
docker logs "$container" 2>&1 | grep -Fx actual_read
docker stop -t 60 "$container" >/dev/null
python3 ops/openclaw/migration/compare.py postgres "$profile/state" "$pg" >"$dir/before"
docker run --rm "${args[@]}" "$old" sh -ec 'node /app/openclaw.mjs backup create --verify --output /tmp/installation.tar.gz >/dev/null;cat /tmp/installation.tar.gz' >"$dir/fake.tar.gz" 2>"$dir/diagnostic"
gzip -t "$dir/fake.tar.gz"
echo "Проверен вымышленный архив PostgreSQL"
export SQLITE_LAB_ARCHIVE=$dir/fake.tar.gz
bash ops/openclaw/tests/sqlite-lab.sh all
bash ops/openclaw/migration/port.sh "$dir/fake.tar.gz" "$dir/output"
cmp "$dir/before" "$dir/output/verified.json"
node ops/openclaw/prepare-config.mjs "$dir/output" --bot --private
python3 ops/openclaw/migration/check-private.py "$profile" "$dir/output"
cmp "$profile/workspace/check-115.txt" "$dir/output/workspace/check-115.txt"
# Восстановим именно перенесённую историю в ещё один пустой каталог.
python3 ops/openclaw/migration/recovery.py create "$dir/output" "$dir/sqlite.tar.gz"
python3 ops/openclaw/migration/recovery.py restore "$dir/sqlite.tar.gz" "$dir/recovered"
python3 ops/openclaw/migration/compare.py sqlite "$dir/recovered/state" >"$dir/after"
cmp "$dir/before" "$dir/after"
cmp "$profile/workspace/check-115.txt" "$dir/recovered/workspace/check-115.txt"
printf 'контроль нового обращения\n' >"$dir/recovered/workspace/new.txt"
if python3 ops/openclaw/migration/recovery.py restore "$dir/sqlite.tar.gz" "$dir/recovered" 2>/dev/null; then exit 1; fi
grep -qx 'контроль нового обращения' "$dir/recovered/workspace/new.txt"
echo 'Восстановлена копия с перенесённой историей. Повтор поверх новых данных отклонён.'
python3 - "$dir" <<'PY'
import json,sys,sqlite3
from pathlib import Path
d=Path(sys.argv[1])
s=json.load(open(d/'before'))
print('Совпали сессии, события, поиск и файл',[(x["sessions"],x["events"],x["indexed"]) for x in s])
def receipts(k):
 p=d/k/'state/vk-private-delivery.sqlite'
 assert p.is_file()
 with sqlite3.connect(p.as_uri()+'?mode=ro',uri=True) as db:
  return db.execute('select * from turns order by id').fetchall()
assert receipts('sqlite')==receipts('output')==receipts('recovered')
print('Совпали квитанции',len(receipts('output')))
PY
docker start "$container" >/dev/null
for i in {1..105};do
  if docker exec "$container" curl -fsS http://127.0.0.1:18789/readyz >/dev/null 2>&1;then break;fi
  sleep 1
done
docker exec "$container" curl -fsS http://127.0.0.1:18789/readyz >/dev/null
docker stop -t 60 "$container" >/dev/null
python3 ops/openclaw/migration/compare.py postgres "$profile/state" "$pg" >"$dir/reopened"
cmp "$dir/before" "$dir/reopened"
echo 'Первичный стенд PostgreSQL снова запущен и сверен.'
