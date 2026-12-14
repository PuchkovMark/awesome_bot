#!/usr/bin/env bash
# Внешний испытатель. В контейнерах приложений этот файл не устанавливается.
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
mode=${1:-all}
case "$mode" in
  mounts|files|admin|documents|all) ;;
  *) echo 'Режимы проверки: mounts, files, admin, documents, all.' >&2; exit 2 ;;
esac

# Даже экспортированные для эксплуатации пути и ключи не должны попасть в макет.
for variable in BOT_DATA_DIR BOT_WORKSPACE_DIR BOT_ENV_FILE BOT_SERVICE_DIR BOT_OPERATOR_DIR \
  CABINET_DATA_DIR CABINET_BOT_DIR HARNESS_DATA_DIR HARNESS_ENV_FILE COMPOSE_FILE; do
  if [[ -n ${!variable:-} ]]; then echo "Стенд не принимает $variable." >&2; exit 2; fi
done
bot_image=${BOT_IMAGE:-awesome-bot:178-isolation-lab}
cabinet_image=${CABINET_IMAGE:-awesome-cabinet:178-isolation-lab}
openclaw_image=${OPENCLAW_IMAGE:-awesome-personal-openclaw:2026.12.7-sqlite}
for image in "$bot_image" "$cabinet_image" "$openclaw_image"; do
  [[ $image =~ ^[A-Za-z0-9][A-Za-z0-9_:./-]*$ ]] || exit 2
  docker image inspect "$image" >/dev/null
done
if [[ $mode == documents || $mode == all ]]; then
  BOT_IMAGE=$bot_image bash ops/bot/tests/documents-isolation.sh
fi

work=$(mktemp -d /tmp/penek178-XXXXXXXX)
project=${work##*/}
project=${project,,}
private="$work/openclaw"
config="$work/stand.env"
clean=(env -i HOME="$HOME" PATH="$PATH")
compose=("${clean[@]}" docker compose --project-directory "$PWD" --env-file "$config" --project-name "$project"
  -f ops/recovery/compose.yaml -f ops/recovery/compose.bot.yaml -f ops/recovery/compose.bot.service.yaml -f ops/recovery/compose.bot.operator.yaml
  -f ops/recovery/compose.bot.admin.yaml -f ops/recovery/compose.cabinet.yaml -f ops/recovery/compose.cabinet.bot.yaml)
lab=("${compose[@]}" -f "$work/offline.yaml")
cleanup() {
  local result=$?
  if [[ -e $work/offline.yaml ]]; then
    "${lab[@]}" unpause >/dev/null 2>&1 || true
    "${lab[@]}" down --volumes --timeout 15 >/dev/null 2>&1 || result=1
  fi
  rm -rf -- "$work"
  exit "$result"
}
trap cleanup EXIT
install -d -m 700 "$work"/{database,documents,operator,cabinet} "$private"
install -d -m 2750 "$work/service"
install -d -m 2710 "$work/web"
printf 'VK_TOKEN=FAKE_VK_SECRET_178\nMESSAGE_RETENTION_DAYS=30\n' > "$work/bot.env"
cat > "$config" <<ENV
BOT_IMAGE=$bot_image
BOT_DATA_DIR=$work/database
BOT_DATABASE_NAME=isolated.sqlite
BOT_WORKSPACE_DIR=$work/documents
BOT_ENV_FILE=$work/bot.env
BOT_UID=$(id -u)
BOT_GID=$(id -g)
BOT_SERVICE_DIR=$work/service
BOT_SERVICE_GID=$(id -g)
BOT_OPERATOR_DIR=$work/operator
CABINET_BOT_DIR=$work/web
CABINET_BOT_GID=$(id -g)
CABINET_IMAGE=$cabinet_image
CABINET_DATA_DIR=$work/cabinet
CABINET_UID=$(id -u)
CABINET_GID=$(id -g)
OPENCLAW_IMAGE=$openclaw_image
HARNESS_DATA_DIR=$private
BOT_OWNER_ID=vk:73
OPENCODE_API_KEY=FAKE_LLM_178
HARNESS_GATEWAY_TOKEN=FAKE_GATEWAY_178_ISOLATED_ONLY_987654321
LLM_MODEL=synthetic
ENV

"${clean[@]}" node ops/openclaw/prepare-config.mjs "$private/sqlite" --fresh --bot --private
"${clean[@]}" bash ops/recovery/prepare-secrets.sh "$config"
"${compose[@]}" config --format json | node ops/bot/tests/isolation.mjs config "$work"
cat > "$work/offline.yaml" <<YAML
services:
  bot:
    networks: !reset []
    network_mode: none
    environment:
      ISOLATION_PROBE: "1"
    volumes:
      - "$root/ops/bot/tests/service-child.mjs:/opt/awesome-bot-app/dist/app/cli.js:ro"
      - "$root/ops/bot/tests/documents.mjs:/opt/awesome-bot-app/check-documents.mjs:ro"
      - "$root/tests/fixtures/documents:/fixtures:ro"
  cabinet:
    networks: !reset []
    network_mode: none
    ports: !reset []
  openclaw:
    networks: !reset []
    network_mode: none
YAML
"${lab[@]}" config --format json | node ops/bot/tests/isolation.mjs offline "$work"
up() { "${lab[@]}" up -d --pull never --no-build --no-deps "$@" >/dev/null; }
id_for() { "${lab[@]}" ps -q "$1"; }
wait_for() {
  local deadline=$((SECONDS + 120))
  until "$@" >/dev/null 2>&1; do
    if ((SECONDS >= deadline)); then echo "Стенд не дождался $1." >&2; return 1; fi
    sleep 1
  done
}
bot_status() {
  curl --noproxy '*' -fsS --max-time 3 --unix-socket "$work/service/service.sock" \
    --json '{"operation":"status"}' http://localhost/v1/call
}
receiver() {
  bot_status | jq -er 'select(.ok and .value.state=="running" and .value.vk=="connected") | .value.instance'
}
gateway() {
  docker exec "$openclaw" curl -fsS --max-time 6 --noproxy '*' http://127.0.0.1:18789/readyz
}
site() {
  docker exec "$cabinet" node --input-type=module -e '
    const request = path => fetch("http://127.0.0.1:5174/" + path,{signal:AbortSignal.timeout(5000)});
    if (!(await request("healthz")).ok || (await request("readyz")).status !== Number(process.argv[1]))
      process.exitCode = 1;
  ' "$1"
}
probe() {
  docker exec -i "$1" node --input-type=module - "$2" "${3:-verify}" < ops/bot/tests/isolation.mjs
}
vk_messages() {
  # Два обращения доставляются реальным обработчиком в локальные подмены VK и модели.
  docker exec "$bot" node --input-type=module -e '
    import {readFileSync,writeFileSync} from "node:fs";
    import {setTimeout as wait} from "node:timers/promises";
    import {strict as assert} from "node:assert";
    const id=process.argv[1];
    const pid=Number(readFileSync("/tmp/isolated-receiver.pid"));
    assert.ok(pid>1 && readFileSync("/proc/"+pid+"/cmdline","utf8").includes("/dist/app/cli.js"));
    writeFileSync("/tmp/isolated-probe",id);
    process.kill(pid,"SIGUSR2");
    const replies=()=>{try{return readFileSync("/tmp/isolated-delivery-"+id,"utf8").trim().split("\n").sort()}catch{return []}};
    const deadline=Date.now()+25000;
    while(replies().length<2 && Date.now()<deadline)await wait(100);
    await wait(500);
    assert.deepEqual(replies(),["2000000005","88"]);
  ' "$1"
  echo "На странице $1 получены два ответа без повторов, в группе и в обычной личке."
}
stamp() { docker inspect --format '{{.Id}} {{.State.StartedAt}}' "$1"; }
three() {
  [[ $("${lab[@]}" ps -q | wc -l) == 3 ]]
  [[ $(id_for bot) == "$bot" && $(id_for openclaw) == "$openclaw" && $(id_for cabinet) == "$cabinet" ]]
}
up bot
bot=$(id_for bot)
wait_for receiver
up cabinet
cabinet=$(id_for cabinet)
wait_for site 200
first=$(receiver)
if [[ $mode == all ]]; then
  vk_messages 1781
  docker stop -t 30 "$bot" >/dev/null
  wait_for site 503
fi
up openclaw
openclaw=$(id_for openclaw)
wait_for gateway
if [[ $mode == all ]]; then
  original=$(stamp "$openclaw")
  docker stop -t 20 "$cabinet" >/dev/null
  docker start "$bot" >/dev/null
  wait_for receiver
  [[ $(receiver) != "$first" ]]
  docker start "$cabinet" >/dev/null
  wait_for site 200
  [[ $(stamp "$openclaw") == "$original" ]]
fi
three
for role in bot cabinet openclaw; do probe "${!role}" "$role"; done
echo 'Три приложения и закрытые каналы проверены.'

if [[ $mode == files || $mode == all ]]; then
  # У каждого процесса своя копия одной и той же заготовки.
  for role in bot openclaw; do
    docker exec -i "${!role}" python3 -c '
from pathlib import Path
from zipfile import ZipFile
import io,sys
role=sys.argv[1]
folder=Path("/workspace" if role=="openclaw" else "/var/lib/penek/documents")
with ZipFile(io.BytesIO(sys.stdin.buffer.read())) as src, ZipFile(folder/"Отчёт.xlsx","w") as dst:
    for name in src.namelist():
        data=src.read(name)
        if name=="xl/sharedStrings.xml": data=data.replace(b"preserve\">",b"preserve\">"+role.encode()+b"-178-",1)
        dst.writestr(name,data)
(folder/(role+"-private")).write_text(role+"-file-178")
' "$role" < tests/fixtures/documents/costs.xlsx
  done
  for role in bot openclaw; do probe "${!role}" "$role" files; done
  "${lab[@]}" up -d --no-build --pull never --no-deps --force-recreate bot openclaw >/dev/null
  bot=$(id_for bot)
  openclaw=$(id_for openclaw)
  wait_for receiver
  wait_for gateway
  wait_for site 200
  for role in bot openclaw; do probe "${!role}" "$role" files; done
  echo 'Два файла Отчёт.xlsx и закрытые личные файлы пережили пересоздание.'
fi

if [[ $mode == admin || $mode == all ]]; then
  before=$(stamp "$bot")
  node ops/bot/tests/admin.mjs "$project" "$openclaw" "$bot"
  [[ $(stamp "$bot") == "$before" ]]
  wait_for receiver
  wait_for site 200
  probe "$openclaw" openclaw
  echo 'Вход из доверенного терминала, отзыв, SQLite и смена процессов без смены контейнера проверены.'
fi

if [[ $mode == documents || $mode == all ]]; then
  before=$(receiver)
  docker pause "$openclaw" >/dev/null
  docker exec "$bot" node /opt/awesome-bot-app/check-documents.mjs &
  job=$!
  BOT_CONTAINER=$bot bash ops/bot/backup.sh create > "$work/backup-report" &
  backup_job=$!
  vk_messages 1782
  wait_for receiver
  wait_for site 200
  wait "$backup_job"
  jq -e '.ok and .outcome=="created" and .verification.outcome=="verified"' "$work/backup-report" >/dev/null
  wait "$job"
  docker unpause "$openclaw" >/dev/null
  wait_for gateway
  [[ $(receiver) == "$before" ]]
  three
fi

if [[ $mode == all ]]; then
  before=$(receiver)
  web=$(stamp "$cabinet")
  docker stop -t 30 "$openclaw" >/dev/null
  vk_messages 1783
  docker exec "$bot" node /opt/awesome-bot-app/check-documents.mjs
  [[ $(receiver) == "$before" && $(stamp "$cabinet") == "$web" ]]
  wait_for site 200
  docker start "$openclaw" >/dev/null
  wait_for gateway
  personal=$(stamp "$openclaw")
  docker pause "$cabinet" >/dev/null
  [[ $(receiver) == "$before" ]]
  wait_for gateway
  docker unpause "$cabinet" >/dev/null
  docker pause "$bot" >/dev/null
  wait_for site 503
  wait_for gateway
  docker unpause "$bot" >/dev/null
  wait_for site 200
  [[ $(receiver) == "$before" ]]
  # Авария только макета, PID проверяется внутри временного контейнера.
  docker exec "$bot" node --input-type=module -e '
    import {readFileSync} from "node:fs";
    const pid = Number(readFileSync("/tmp/isolated-receiver.pid"));
    if (pid <= 1 || !readFileSync("/proc/"+pid+"/cmdline","utf8").includes("/dist/app/cli.js")) throw Error();
    process.kill(pid,"SIGKILL");'
  sleep 2
  wait_for receiver
  [[ $(receiver) != "$before" && $(stamp "$openclaw") == "$personal" && $(stamp "$cabinet") == "$web" ]]
  [[ $(docker inspect -f '{{.RestartCount}}' "$bot") == 1 ]]
  wait_for site 200
  wait_for gateway
  three
  echo 'Сбои трёх приложений и автоматическое восстановление проверены.'
fi
