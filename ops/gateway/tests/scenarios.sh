#!/usr/bin/env bash
set -euo pipefail
mode=$1
fixture=$2
root=$3
if [[ $mode == network184 ]];then
  [[ "$fixture" == "$(node "$root/ops/stack/tests/network-model.mjs" check "${4:?Нужен манифест}")" ]]
  mode=gateway
else
  [[ "$fixture" =~ ^/tmp/penek182-[a-zA-Z0-9]{8}/vk-fixture$ && "$PWD" == "${fixture%/*}"/*/project ]]
  [[ $(docker compose config --networks) == '' ]]
fi
send() { node "$root/ops/gateway/tests/fixture.mjs" "$fixture" "$@"; }
operator() { docker compose exec -T gateway node /opt/stack/operator.mjs gateway <<< "{\"operation\":\"$1\"}"; }
backup() { BOT_CONTAINER=$(docker compose ps -q penek) bash "$root/ops/bot/backup.sh" "$1"; }
wait_for() {
  local limit=$((SECONDS+70))
  until "$@" >/dev/null 2>&1; do
    if ((SECONDS>=limit)); then
      echo "Не дождались $1 на стенде." >&2
      operator operator_link_status >&2 || true
      docker compose exec -T gateway node dist/gateway/cli.js status >&2 || true
      docker compose logs --tail 14 gateway penek openclaw >&2 || true
      return 1
    fi
    sleep 1
  done
}
ready() { operator operator_link_status | grep -q '"ready":true'; }
linked() { operator operator_link_status | grep -q '"linked":true'; }
expect_count() {
  local count
  count=$(grep -Fc -- "$1" "$fixture/answers.jsonl" || :)
  [[ $count == "$2" ]]
}
cursor() {
  docker compose exec -T gateway node --input-type=module -e "
    import Database from 'better-sqlite3';
    const db = new Database('/var/lib/gateway/data/gateway.sqlite',{readonly:true});
    console.log(db.prepare('SELECT position FROM gateway_stream').pluck().get());
    db.close();"
}
caught_up() { [[ $(cursor) == "$(wc -l < "$fixture/pages.jsonl")" ]]; }
bind_owner() {
  wait_for ready
  local code
  code=$(operator operator_link | node -pe 'JSON.parse(require("node:fs").readFileSync(0)).value.code')
  [[ "$code" =~ ^OC-[0-9a-f]{24}$ ]]
  send 73 "$1" "$code"
  wait_for linked
}
check_personal() {
  send 73 "$1" "Прочитай check-115.txt, назови контрольное слово. Запрос $1."
  wait_for expect_count 'брусника-179-' "$2"
  wait_for caught_up
}
check_running_cancel() {
  # В закреплённом OpenClaw 2026.12.7 нет subagent.cancelRun. Пока модель
  # занята, платформа должна честно сообщить, что остановка не подтверждена.
  send 73 150010 'Прочитай check-115.txt, назови контрольное слово. Запрос 150010.'
  wait_for docker compose exec -T openclaw test -f /tmp/run-189-started
  send 73 150011 'Отмени'
  wait_for expect_count 'Среда не подтвердила остановку. Работа могла продолжиться.' 1
  expect_count 'брусника-179-' 2
  docker compose exec -T openclaw touch /tmp/run-189-release
  wait_for expect_count 'брусника-179-' 3
  wait_for caught_up
  check_personal 150012 4
  expect_count 'Задание снято до начала работы' 1
  expect_count 'Среда не подтвердила остановку. Работа могла продолжиться.' 1
  echo 'Остановка начатой работы не обещана. Пришли результат и ответ на следующее поручение.'
}
cancellation_done() {
  # И поручение, и команда закрыты в той же привязке. Квитанция о публикации только одна.
  docker compose exec -T gateway node --input-type=module -e '
    import Database from "better-sqlite3";
    const db = new Database("/var/lib/gateway/data/gateway.sqlite",{readonly:true});
    const result = db.prepare(`SELECT count(*) AS records, count(DISTINCT r.epoch) AS bindings,
        count(d.received) AS messages, max(d.cmid) AS source
      FROM vk_private_routes r LEFT JOIN vk_private_deliveries d USING(community,peer,cmid)
      WHERE r.community=42 AND r.peer=73 AND r.cmid IN (150001,150003) AND r.state=?`).get("done");
    db.close();
    if(result.records!==2 || result.bindings!==1 || result.messages!==1 || result.source!==150001)
      process.exitCode=1;
  '
}
materials_ready() {
  # Смотрим только состояние и счётчики своего тестового задания, внутри личного сервиса.
  docker compose exec -T openclaw node --input-type=module -e '
    import { DatabaseSync } from "node:sqlite";
    const db = new DatabaseSync(process.env.OPENCLAW_STATE_DIR+"/vk-private-delivery.sqlite",{readOnly:true});
    const rows = db.prepare(`SELECT j.state, j.answer, count(*) AS delivered, count(DISTINCT m.digest) AS files
      FROM bridge_jobs j JOIN bridge_materials m USING(community,owner,peer,epoch,cmid)
      WHERE j.community=42 AND j.peer=73 AND j.owner=73 AND j.cmid=150007 AND m.origin=?
      GROUP BY j.id`).all("delivered");
    db.close();
    if(rows.length!==1 || rows[0].state!=="done" || rows[0].answer!==3 ||
        rows[0].delivered!==2 || rows[0].files!==2) process.exitCode=1;
  '
}
check_materials() {
  # Материалы стенда поступают только в изолированную файловую систему OpenClaw.
  # Обычная личка, выбор формата, вызов исполнителя и передача файлов идут через штатные мосты.
  node "$root/ops/gateway/tests/documents.mjs" prepare "$fixture" | docker compose exec -T openclaw node --input-type=module -e '
    import {readFileSync,writeFileSync} from "node:fs";
    const files = JSON.parse(readFileSync(0,"utf8"));
    for (const {name,data} of files) {
      if (!["stand-189.pptx","stand-189.pdf"].includes(name)) throw Error("unexpected");
      writeFileSync("/workspace/"+name,Buffer.from(data,"base64"),{flag:"wx",mode:0o600});
    }
  '
  send 73 150007 "Подготовь презентацию, проверка материалов 189"
  wait_for expect_count 'Задание №150007. В каком формате прислать презентацию?' 1
  local question
  question=$(node -e '
    const rows=require("node:fs").readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse);
    const question=rows.find(m=>m.peer_id===73&&m.text.includes("Задание №150007. В каком формате"));
    console.log(question.conversation_message_id);
  ' "$fixture/answers.jsonl")
  [[ "$question" =~ ^[0-9]+$ ]]
  send 73 150008 'Оба' "$question"
  wait_for expect_count 'Принято. Подготовлю PPTX и PDF.' 1
  wait_for expect_count 'Файл «stand-189.pdf»' 1
  wait_for materials_ready
  send 73 150008 'Оба' "$question"
  send 73 150009 'Что сейчас в работе?'
  wait_for expect_count 'Нет активных заданий в этой личке' 2
  wait_for caught_up
  expect_count 'Принято. Подготовлю PPTX и PDF.' 1
  node "$root/ops/gateway/tests/documents.mjs" verify "$fixture"
}
check_mobile() {
  local question
  send 73 150001 'Подготовь презентацию'
  wait_for expect_count 'В каком формате прислать презентацию?' 1
  question=$(node -e 'const fs=require("node:fs"); const rows=fs.readFileSync(process.argv[1],"utf8").trim().split("\n").map(JSON.parse); console.log(rows.find(m => m.peer_id===73 && m.text.includes("В каком формате прислать презентацию?")).conversation_message_id)' "$fixture/answers.jsonl")
  [[ "$question" =~ ^[0-9]+$ ]]
  docker compose restart openclaw
  wait_for ready
  wait_for linked
  send 73 150002 'Что сейчас в работе?'
  wait_for expect_count 'нужен выбор формата' 1
  # Подмена возвращает пустой ответ на уже принятую публикацию статуса.
  wait_for grep -q 'status-receipt-lost' "$fixture/calls.jsonl"
  send 73 150003 'Отмени' "$question"
  wait_for expect_count 'Задание снято до начала работы' 1
  wait_for cancellation_done
  send 73 150004 'Подготовь презентацию'
  wait_for expect_count 'В каком формате прислать презентацию?' 2
  operator operator_unlink | grep -q '"linked":false'
  bind_owner 150005
  send 73 150006 'Что сейчас в работе?'
  wait_for expect_count 'Нет активных заданий в этой личке' 1
  wait_for caught_up
  expect_count 'нужен выбор формата' 1
  expect_count 'Задание снято до начала работы' 1
  expect_count 'брусника-179-' 2
}
# Передача команды по рабочему каналу опубликована ровно один раз.
wait_for ready
if [[ $mode == restore ]]; then
  backup create
  backup verify
fi
bind_owner 10
send 74 11 '/помощь'
wait_for expect_count 'Доступные команды' 1
wait_for caught_up
if [[ $mode == restore ]]; then
  before=$(cursor)
  backup stop
  check_personal 12 1
  backup restore
  if backup start; then exit 1; fi
  backup status
  backup start
  wait_for linked
  check_personal 13 2
  (( $(cursor) > before ))
else
  docker compose stop penek
  check_personal 12 1
  send 74 15 '/помощь'
  wait_for expect_count 'Пенёк недоступен' 1
  wait_for caught_up
  docker compose restart gateway
  wait_for linked
  wait_for ready
  check_personal 16 2
  docker compose up -d --no-deps --wait penek
fi
send 74 11 '/помощь'
wait_for caught_up
expect_count 'Доступные команды' 1
send 74 21 '/помощь'
wait_for expect_count 'Доступные команды' 2
wait_for caught_up
check_mobile
if [[ $mode == gateway ]]; then
  check_materials
  check_running_cancel
fi
[[ $(docker compose ps -q | wc -l) == 4 ]]
echo "Успех $mode. Личка доступна, повторная команда исключена, новая выполнена."
