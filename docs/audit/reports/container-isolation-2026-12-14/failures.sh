#!/usr/bin/env bash
# Дополнительная часть к изолированному стенду 178. Запускать из выгрузки git archive.
set -euo pipefail
test ! -e .env && test ! -e .git && test "$(id -u)" = 1000
test -f ops/bot/tests/isolation.sh
test "$(grep -c '^up bot$' ops/bot/tests/isolation.sh)" = 1
script=$(mktemp ops/bot/tests/audit-178-XXXXXX)
trap 'unlink "$script"' EXIT
# Оставляем штатные проверки конфигурации и подмены, меняем лишь порядок действий.
sed '/^up bot$/,$d' ops/bot/tests/isolation.sh > "$script"
cat >> "$script" <<'AUDIT'
ms(){ date +%s%3N; }
measure(){
  local title=$1 t=$(ms)
  shift
  "$@"
  echo "$title: $(( $(ms) - t )) ms"
}
personal() {
 docker exec "$openclaw" sh -ec 'printf "свой" >/workspace/oc-check; test "$(cat /workspace/oc-check)" = свой && test ! -e /var/lib/penek/data && test ! -e /run/docker.sock && test ! -r /run/awesome-bot-admin/control.sock'
}
ordinary_status() {
 docker exec "$openclaw" node -e '
 const request=require("node:http").request({socketPath:"/run/awesome-bot-service/service.sock",path:"/v1/call",method:"POST",signal:AbortSignal.timeout(4500)},res=>{
 let r="";res.on("data",c=>r+=c);res.on("end",()=>{const obj=JSON.parse(r);if(!obj.ok||obj.value.vk!=="connected")process.exitCode=1})});
 request.on("error",()=>process.exitCode=1);
 request.end(JSON.stringify({operation:"status"}));'
}
visible_receivers(){
 if [[ $(docker inspect --format '{{.State.Running}}' "$bot") == false ]]; then echo 0; return;fi
 docker exec "$bot" node -e '
 const fs=require("node:fs");console.log(fs.readdirSync("/proc").filter(d=>/^[0-9]+$/.test(d)).filter(p=>{
 try {return fs.readFileSync("/proc/"+p+"/cmdline","utf8").split("\x00").some(s=>s.endsWith("/dist/app/cli.js"))}catch{return false}}).length)'
}
start_bot(){ up bot;bot=$(id_for bot);wait_for receiver; }
start_web(){ up cabinet;cabinet=$(id_for cabinet);wait_for site "$1"; }
start_oc(){ up openclaw;openclaw=$(id_for openclaw);wait_for gateway; }
measure "Пенёк один" start_bot
measure "Пенёк и кабинет без OpenClaw" start_web 200
[[ $(visible_receivers) == 1 ]]
docker stop -t 30 "$bot" >/dev/null
measure "Кабинет без Пенька, статус данных 503" wait_for site 503
measure "OpenClaw и кабинет без Пенька" start_oc
personal
if ordinary_status; then echo 'Управление не должно работать'; exit 1;fi
docker stop -t 15 "$cabinet" >/dev/null
measure "Пенёк и OpenClaw без кабинета" start_bot
measure "Вывод статуса из OpenClaw" ordinary_status
measure "Возврат кабинета" start_web 200
three
initial=$(receiver)
stampb=$(stamp "$bot")
stampo=$(stamp "$openclaw")
stampc=$(stamp "$cabinet")
check_mounts(){ for role in bot cabinet openclaw;do probe "${!role}" "$role";done; }
check_mounts
echo 'Обычный сеанс до входа в терминал'
personal
# Пока работает реальная административная консоль, отдельный обычный процесс проверяет свои права.
node ops/bot/tests/admin.mjs "$project" "$openclaw" "$bot" &
admin_job=$!
n=0
while kill -0 "$admin_job" 2>/dev/null;do
  if docker top "$openclaw" -eo pid,comm | grep -q 'script';then
    personal
    docker exec "$cabinet" sh -ec 'test ! -e /run/awesome-bot-admin;test ! -e /workspace'
    n=$((n+1))
  fi
  sleep 0.18
done
wait "$admin_job"
[[ $(stamp "$bot") == "$stampb" && $(visible_receivers) == 1 && $(receiver) != "$initial" ]]
echo "Параллельных проверок при работе консоли $n"
personal;wait_for site 200
initial=$(receiver)
# Контроль в момент начала настоящей обработки и непрерывное наблюдение за сервисами.
prepare_docs(){
 docker exec "$bot" node /opt/awesome-bot-app/check-documents.mjs &
 job=$!
 java=0; python=0
 for i in {1..60};do
  if docker top "$bot" -eo pid,ppid,comm|grep -q 'java';then java=1;return;fi
  sleep 0.08
 done
 echo 'Нет наблюдения процесса чтения' >&2; exit 1
}
until_docs_end(){
 while kill -0 "$job" 2>/dev/null;do
  if docker top "$bot" -eo pid,ppid,comm|grep -q 'python';then python=1;fi
  sleep 0.20
 done
 wait "$job"
 echo "Дочерние процессы java=$java python=$python"
}
start_events=$(date -u +%FT%T.%NZ)
prepare_docs
docker pause "$openclaw" >/dev/null
measure "Группа и личка при зависшем OpenClaw" vk_messages 1781
measure "Кабинет при зависшем OpenClaw" site 200
until_docs_end
docker unpause "$openclaw" >/dev/null
wait_for gateway; ordinary_status;three
[[ $(stamp "$openclaw") == "$stampo" && $(stamp "$bot") == "$stampb" && $(stamp "$cabinet") == "$stampc" ]]
end_events=$(date -u +%FT%T.%NZ)
echo "Новых контейнеров проекта за интервал обработки $(docker events --since "$start_events" --until "$end_events" --filter 'type=container' --filter 'event=create' --filter "label=com.docker.compose.project=$project" --format '{{.Action}}'|wc -l)"
docker pause "$cabinet" >/dev/null
measure "Группа и личка при зависшем кабинете" vk_messages 1782
personal;ordinary_status;gateway
docker unpause "$cabinet" >/dev/null;wait_for site 200
docker stop -t 20 "$cabinet" >/dev/null
measure "Статус при остановленном кабинете" ordinary_status
personal;gateway
[[ $(stamp "$bot") == "$stampb" && $(stamp "$openclaw") == "$stampo" ]]
start_web 200; stampc=$(stamp "$cabinet")
docker pause "$bot" >/dev/null
measure "Кабинет при зависшем приёмнике, данные 503" wait_for site 503
measure "Личный файл при зависшем приёмнике" personal
if ordinary_status;then exit 1;fi
docker unpause "$bot" >/dev/null; wait_for site 200
[[ $(receiver) == "$initial" ]]
docker stop -t 30 "$bot" >/dev/null
[[ $(visible_receivers) == 0 ]]
measure "Кабинет с остановленным приёмником, данные 503" wait_for site 503
gateway;personal
if ordinary_status; then exit 1;fi
measure "Возврат Пенька" start_bot
wait_for site 200
[[ $(stamp "$cabinet") == "$stampc" && $(stamp "$openclaw") == "$stampo" && $(visible_receivers) == 1 ]]
initial=$(receiver)
prepare_docs
docker stop -t 35 "$openclaw" >/dev/null
measure "Группа и личка при остановленном OpenClaw" vk_messages 1783
site 200;until_docs_end
[[ $(receiver) == "$initial" && $(stamp "$cabinet") == "$stampc" ]]
# Docker сам поднимет Пенька после аварийного завершения при выключенном Gateway.
sleep 11
t=$(ms)
docker exec "$bot" node --input-type=module -e '
 import {readFileSync} from "node:fs";
 const pid=Number(readFileSync("/tmp/isolated-receiver.pid"));
 if(pid<=1||!readFileSync("/proc/"+pid+"/cmdline","utf8").includes("/dist/app/cli.js"))throw Error();
 process.kill(pid,"SIGKILL");'
sleep 2;wait_for receiver;wait_for site 200
[[ $(receiver) != "$initial" && $(visible_receivers) == 1 && $(stamp "$cabinet") == "$stampc" ]]
[[ $(docker inspect -f '{{.RestartCount}}' "$bot") == 1 && $(docker inspect -f '{{.State.Status}}' "$openclaw") == exited ]]
echo "Возврат при отключённом Gateway, один рестарт и один приёмник $(( $(ms) - t )) ms"
measure "Возврат OpenClaw" start_oc
personal;ordinary_status;check_mounts;three
echo 'Завершено'
AUDIT
bash "$script" mounts
