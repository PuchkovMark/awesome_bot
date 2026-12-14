#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
config=${HARNESS_ENV_FILE:-/dev/null}
oc=(docker compose --project-directory "$PWD" --env-file "$config" -f ops/recovery/compose.yaml)
container=$("${oc[@]}" ps -q openclaw)
[[ -n $container ]] || { echo 'Нужен уже запущенный OpenClaw.' >&2; exit 1; }
shared=$(docker inspect --format '{{range .Mounts}}{{if eq .Destination "/run/awesome-bot-service"}}{{.Source}}{{end}}{{end}}' "$container")
[[ -d $shared && -S "$shared/service.sock" ]] || { echo 'Нужен действующий служебный сокет VK.' >&2; exit 1; }
route(){ docker exec -i "$container" node --input-type=module - "$1" "$2" < ops/bot/tests/owner-route.mjs; }
if [[ ${1:-} == restore ]]; then
  route restore "/run/awesome-bot-service/${2:?Укажите имя каталога check118 из запуска}"
  exit
fi
automatic=0
if [[ ${1:-} == --auto ]]; then automatic=1; shift; fi
[[ $# == 0 ]] || exit 2
priv=$(mktemp -d /tmp/vk118.XXXXXX)
share=$(mktemp -d "$shared/check118.XXXXXX")
inside="/run/awesome-bot-service/${share##*/}"
revision="acceptance118-$(git rev-parse --short=12 HEAD)"
session="agent:main:vk-118-${priv##*.}"
child=''
switched=0
cleanup(){
  if (( switched )); then route restore "$inside" || { echo "Требуется восстановление маршрута: $0 restore ${share##*/}" >&2; return 1; }; fi
  if [[ -n $child ]] && kill -0 "$child" 2>/dev/null; then kill -TERM -- "-$child" 2>/dev/null || true; wait "$child" 2>/dev/null || true; fi
  rm -rf -- "$share" "$priv"
}
trap cleanup EXIT
trap 'exit 130' INT HUP TERM
chmod 2750 "$share"
install -m 640 ops/openclaw/mcp/{server,tools}.mjs "$share/"
ln -s /app/node_modules "$share/node_modules"
export OWNER_ACCEPTANCE_PRIVATE=$priv OWNER_ACCEPTANCE_PUBLIC=$share OWNER_ACCEPTANCE_REVISION=$revision
setsid node node_modules/vitest/vitest.mjs run --maxWorkers=1 tests/owner-gateway-acceptance.test.ts >"$priv/fixture.log" 2>&1 &
child=$!
wait_file(){
  local file=$1 limit=$2 end=$((SECONDS+$2))
  while [[ ! -e $file ]] && (( SECONDS<end )); do
    if ! kill -0 "$child" 2>/dev/null; then tail -25 "$priv/fixture.log" >&2; return 1; fi
    sleep .3
  done
  [[ -e $file ]]
}
wait_file "$priv/ready.json" 90
status(){ curl --noproxy '*' -fsS --max-time 5 --unix-socket "$1" --json '{"operation":"status"}' http://localhost/v1/call; }
instance=$(jq -er .instance "$priv/ready.json")
for sock in "$priv/operator.sock" "$share/acceptance.sock"; do
  status "$sock" | jq -e --arg id "$instance" --arg v "$revision" '.value.instance==$id and .value.version==$v' >/dev/null
done
production=$(status "$shared/service.sock" | jq -er .value.instance)
[[ $instance != "$production" ]]
switched=1
route apply "$inside"
since=$(date -u +%Y-%m-%dT%H:%M:%SZ)
ask(){ docker exec "$container" openclaw agent --agent main --session-key "$session" --timeout 120 --thinking off --json --message "$1" >"$2"; }
for attempt in 1 2 3; do
  ask 'Вызови только vkbot__status. Напечатай ровно полученные instance и version.' "$priv/status.json" || true
  if jq -er --arg id "$instance" --arg v "$revision" '[..|objects|.text? // empty]|any(contains($id) and contains($v))' "$priv/status.json" >/dev/null 2>&1; then break; fi
  [[ $attempt != 3 ]] || { echo 'Gateway не подтвердил изолированный экземпляр.' >&2; exit 1; }
  sleep 2
done
selection=$(jq -cer '{chatId,generation}' "$priv/ready.json")
ask "Это приёмка изолированного экземпляра $instance. Вызови через vkbot для цели $selection сначала prepare_admin_revoke с userId vk:57 и requestId check118-revoke, затем personal_export с requestId check118-export. Решение владелец примет в SSH. Верни статусы двух запросов." "$priv/actions.json"
for key in check118-revoke check118-export; do
  curl --noproxy '*' -fsS --unix-socket "$share/acceptance.sock" --json "$(jq -cn --arg key "$key" '{operation:"owner_request_status",$key}')" http://localhost/v1/call |
    jq -e '.value.state=="pending"' >/dev/null
done
route restore "$inside"; switched=0
status "$shared/service.sock" | jq -e --arg id "$production" '.value.instance==$id' >/dev/null
touch "$priv/restored"
printf 'Рабочий маршрут восстановлен. Откройте сессию владельца:\npython3 ops/openclaw/owner-tui.py --socket %q --session %q\n' "$priv/operator.sock" "$session"
if ((automatic)); then
  python3 - "$priv" <<'AUTO'
from pathlib import Path
import runpy,sys,uuid
private=Path(sys.argv[1])
api=runpy.run_path('ops/openclaw/owner-tui.py')
sock=str(private/'operator.sock')
for _ in range(2):
    card=api['call'](sock,'operator_next')['card']
    if not card: sys.exit('Отсутствует ожидаемая тестовая карточка.')
    fields={k:card[k] for k in ('requestId','ticket')}
    info=api['call'](sock,'operator_shown',**fields)
    if card.get('kind')=='export':
        api['receive_export'](sock,fields,info,private/'exports')
    else:
        value=api['call'](sock,'operator_decide',**fields,decision='once',reason='check118-'+str(uuid.uuid4()))
        if not value.get('allowed'): sys.exit('Бот отклонил тестовый отзыв.')
AUTO
fi
wait_file "$priv/finished" 2400
wait "$child"; child=''
# Читаем только сессию этой проверки. Ни один фрагмент проверяемого текста не печатается.
sid=$(jq -er '..|objects|.agentMeta?.sessionId? // empty' "$priv/actions.json" | head -1)
[[ $sid =~ ^[a-zA-Z0-9_-]+$ ]]
params=$(jq -cn --arg k "$session" '{sessionKey:$k,limit:100}')
docker exec "$container" openclaw gateway call chat.history --params "$params" --json >"$priv/session.jsonl"
jq -e --arg sid "$sid" '.sessionId==$sid and (.messages|length)>0' "$priv/session.jsonl" >/dev/null
docker logs --since "$since" "$container" >"$priv/gateway.log" 2>&1
python3 - "$priv" "$share" <<'PY'
import json,sys
from pathlib import Path
work,shared=map(Path,sys.argv[1:])
markers=json.loads((work/'private-markers.json').read_text())
targets=[work / n for n in ('status.json','actions.json','session.jsonl','gateway.log','fixture.log')]
targets.extend(p for p in shared.iterdir() if not p.is_symlink() and p.is_file())
for file in targets:
    content=file.read_text(errors='replace')
    if any(marker in content or json.dumps(marker,ensure_ascii=True)[1:-1] in content for marker in markers):
        sys.exit('Закрытая метка обнаружена в '+file.name)
PY
echo 'Приёмка прошла. Квитанции VK 3/3, выгрузка получена, закрытые метки остались в личном канале.'
