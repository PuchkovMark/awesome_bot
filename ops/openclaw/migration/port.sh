#!/usr/bin/env bash
# Вход — проверенная копия прежней установки. Сеть и тома работающего сервера не подключаются.
set -euo pipefail
umask 077
[[ $# == 2 ]] || { echo 'port.sh АРХИВ НОВАЯ_ПАПКА'; exit 2; }
archive=$(realpath -e "$1")
out=$(realpath -m "$2")
root=$(cd "$(dirname "$0")/.." && pwd)
image=${OPENCLAW_PORT_IMAGE:-awesome-personal-openclaw:2026.12.7}
pgimage=postgres:17.12-bookworm@sha256:1eff563f6c868b9b433566e9f3cf6e5c79fbd3b95bf70ec7277d376cdbfc50d7
mkdir -m 700 -- "$out"
[[ ! -L $out && $(id -u) == 1000 ]] || { echo 'Нужен владелец томов с UID 1000.' >&2; exit 1; }
touch "$out/.incomplete"
mkdir "$out"/{state,workspace,live}
scratch=$(mktemp -d "$out/.port.XXXXXXXX")
pg=
cleanup(){
  local code=$?
  trap - EXIT
  if [[ -n $pg ]]; then docker container stop -t 5 "$pg" >/dev/null || code=1; fi
  if ((code==0));then
    python3 -c 'import shutil,sys;shutil.rmtree(sys.argv[1])' "$scratch"
    unlink "$out/.incomplete"
  else
    echo "Перенос прерван. Исходная копия сохранена. Закрытая диагностика в $scratch" >&2
  fi
  exit "$code"
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
gzip -t "$archive"
if [[ $(python3 "$root/owner-work/bundle.py" detect "$archive" .) == owner ]];then
 python3 "$root/owner-work/bundle.py" extract "$archive" "$scratch"
else
 cp -- "$archive" "$scratch/gateway.tar.gz"
fi
export POSTGRES_PASSWORD=$(openssl rand -hex 28)
pg=$(docker run --pull never -d --rm --network none --tmpfs /var/lib/postgresql/data:size=1024m -e POSTGRES_PASSWORD "$pgimage")
for i in {1..90};do
 if docker exec "$pg" pg_isready -h 127.0.0.1 -U postgres -q;then break;fi
 sleep 1
done
sql(){ docker exec -i -u postgres "$pg" psql -XqAt -v ON_ERROR_STOP=1 -d "$1"; }
sql postgres <<'SQL'
CREATE ROLE openclaw_runtime LOGIN;
CREATE DATABASE openclaw OWNER openclaw_runtime;
CREATE ROLE owner_work LOGIN;
CREATE DATABASE owner_work OWNER owner_work;
SQL
sql openclaw <<'SQL'
CREATE EXTENSION unaccent; CREATE EXTENSION pg_trgm;
SQL
if [[ -e $scratch/owner.dump ]];then
 docker exec -i -u postgres "$pg" pg_restore -U postgres --role=owner_work -d owner_work --no-owner --no-acl --single-transaction --exit-on-error < "$scratch/owner.dump"
 test "$(sql owner_work <<'SQL'
SELECT (SELECT count(*) FROM pg_class WHERE relnamespace='work'::regnamespace) + (SELECT count(*) FROM control.servers) + (SELECT count(*) FROM control.requests WHERE state IN ('pending','shown'));
SQL
 )" = 0 || { echo 'Есть рабочие данные. Согласуйте отключение с владельцем.' >&2; exit 1; }
fi
export OPENCLAW_DATABASE_DSN="postgresql://openclaw_runtime@127.0.0.1:5432/openclaw?sslmode=disable"
export LLM_MODEL=${LLM_MODEL:-deepseek-v4.1-flash}
export OPENCLAW_GATEWAY_TOKEN=$(openssl rand -hex 32)
export OPENCODE_API_KEY=offline
run=(docker run -i --rm --pull=never --network "container:$pg" --security-opt=no-new-privileges --cap-drop=ALL
 -v "$scratch:/stage" -v "$out/state:/home/node/.openclaw" -v "$out/workspace:/workspace"
 -e OPENCLAW_DATABASE_DSN -e LLM_MODEL -e OPENCLAW_GATEWAY_TOKEN -e OPENCODE_API_KEY
 -e OPENCLAW_STATE_DIR=/home/node/.openclaw -e OPENCLAW_CONFIG_PATH=/home/node/.openclaw/openclaw.json
 --entrypoint sh "$image" -ec)
echo 'Проверка восстановления старого архива'
"${run[@]}" '
 mkdir -m 700 /stage/cli
 OPENCLAW_STATE_DIR=/stage/cli OPENCLAW_CONFIG_PATH=/stage/cli/openclaw.json node /app/openclaw.mjs backup restore /stage/gateway.tar.gz --target /stage/import --postgres-connection-env OPENCLAW_DATABASE_DSN
 set -- /stage/import/*/payload/posix
 test "$#" = 1 && test -s "$1/home/node/.openclaw/openclaw.json" && test -d "$1/workspace"
 cp -a "$1/workspace/." /workspace/

' >"$scratch/restore.log" 2>&1
# В квитанции OpenClaw записан inode. Перемещаем восстановленный каталог целиком.
set -- "$scratch"/import/*/payload/posix/home/node/.openclaw
python3 -c 'import os,sys; os.rename(sys.argv[1],sys.argv[2])' "$1" "$out/state"
if [[ -s $scratch/openclaw.json ]];then cp "$scratch/openclaw.json" "$out/state/openclaw.json";fi
echo 'Сверка перед переносом'
python3 "$root/migration/compare.py" postgres "$out/state" "$pg" > "$scratch/before"
echo 'Проверка условий перехода на SQLite'
"${run[@]}" 'node /app/openclaw.mjs database port --to sqlite --dry-run' >"$scratch/check.log" 2>&1
echo 'Штатный перенос в SQLite'
"${run[@]}" 'node /app/openclaw.mjs database port --to sqlite' >"$scratch/port.log" 2>&1
python3 "$root/migration/compare.py" sqlite "$out/state" > "$scratch/after"
cmp "$scratch/before" "$scratch/after"
cp "$scratch/after" "$out/verified.json"
python3 -c 'import sys,json; obj=json.load(open(sys.argv[1])); print("Проверено сессий и событий:",sum(a["sessions"] for a in obj),sum(a["events"] for a in obj))' "$out/verified.json"
