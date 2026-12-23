#!/usr/bin/env bash
# Подключается тестами. Каждый процесс получает единственный одноразовый проект.
set -euo pipefail
umask 077
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
for key in COMPOSE_PROJECT_NAME COMPOSE_FILE COMPOSE_ENV_FILES DOCKER_CONTEXT DOCKER_HOST BOT_DATA_DIR HARNESS_DATA_DIR CABINET_DATA_DIR PENEK_SETTINGS_FILE OPENCLAW_SETTINGS_FILE CABINET_SETTINGS_FILE GATEWAY_SETTINGS_FILE GATEWAY_CODEX_DIR; do
  if [[ -n ${!key:-} ]]; then echo "Стенд не использует $key." >&2; exit 2; fi
done
if [[ ${1:-} != --isolated ]]; then
  exec env -i PATH="$PATH" HOME="$HOME" PYTHONDONTWRITEBYTECODE=1 bash "$0" --isolated "$@"
fi
shift
export COMPOSE_DISABLE_ENV_FILE=1
lab_manifest=
if [[ ${BASH_SOURCE[0]} == "$0" && ${1:-} == network184 ]];then
  [[ $EUID == 1000 ]] || { echo 'Подготовьте синтетические ключи от пользователя стенда UID 1000.' >&2; exit 2; }
  lab_manifest=$(realpath "${2:?Нужен манифест отдельного стенда}")
  project=$(node "$root/ops/stack/tests/network-model.mjs" project "$lab_manifest")
  work=$PWD/$project
  mkdir -m 700 "$work"
else
  work=$(mktemp -d /tmp/penek182-XXXXXXXX)
  project=${work##*/}
  project=${project,,}
  [[ $project =~ ^penek182-[a-z0-9]{8}$ ]]
fi
personal=private-operator-${project##*-}
deployment=$work/$personal/project
install -d -m 700 "$deployment" "$work/keys" "$work/vk-fixture"
config=$deployment/.env
template=$root/compose.yaml
cleanup_stack() {
  local status=$?
  trap - EXIT
  if [[ -f "$deployment/compose.yaml" && -s $config ]]; then
    cd "$deployment"
    if ((status)); then docker compose --env-file "$config" ps -a >&2 || true;fi
    docker compose --env-file "$config" down --volumes --timeout 20 >/dev/null 2>&1 || status=1
  fi
  python3 -c 'import shutil,sys;shutil.rmtree(sys.argv[1])' "$work"
  exit "$status"
}
if [[ -z $lab_manifest ]]; then trap cleanup_stack EXIT; fi
trap 'exit 130' INT
trap 'exit 143' TERM
cd "$deployment"
unset COMPOSE_DISABLE_ENV_FILE
printf 'VK_TOKEN=FAKE_VK_182_TOKEN\n' > "$work/keys/gateway"
printf 'LLM_SESSION_SECRET=SECRET_TEST_182_SESSION\nOPENCODE_API_KEY=FAKE_OPENCODE_182_PENEK\n' > "$work/keys/penek"
printf 'HARNESS_GATEWAY_TOKEN=FAKE_OWNER_182_TOKEN_abcdefghijklmnopqrstuvwxyz\nOPENCODE_API_KEY=FAKE_OPENCODE_182_OPENCLAW\n' > "$work/keys/openclaw"
printf 'VK_MINI_APP_SECRET=FAKE_MINI_182_TOKEN\n' > "$work/keys/cabinet"
printf 'Искусственный промпт 182. Ответы только на стенде.\n' > "$work/keys/prompt"
cat > "$config" <<ENV
COMPOSE_PROJECT_NAME=$project
GATEWAY_SETTINGS_FILE=$work/keys/gateway
PENEK_SETTINGS_FILE=$work/keys/penek
CABINET_SETTINGS_FILE=$work/keys/cabinet
OPENCLAW_SETTINGS_FILE=$work/keys/openclaw
PENEK_PROMPT_FILE=$work/keys/prompt
BOT_OWNER_ID=vk:73
VK_GROUP_ID=42
VK_ID_CLIENT_ID=7302
VK_MINI_APP_ID=7301
LLM_MODEL=deepseek-v4.1-flash
LLM_AUX_MODEL=claude-haiku-5-5
MODEL_CONTEXT_TOKENS=64000
WEB_ORIGIN=http://localhost:5173
WEB_MINI_ORIGIN=https://mini.invalid
ENV
cp "$template" "$work/source.yaml"
docker compose -f "$work/source.yaml" --env-file "$config" --project-directory "$deployment" config --format json > "$work/active.json"
if [[ ${1:-} == gateway || ${1:-} == restore || -n $lab_manifest ]]; then
  node "$root/ops/openclaw/prepare-config.mjs" "$work/synthetic" --fresh --bot --private
fi
python3 - "$work" "$root" "$project" <<'PY'

import json,sys,pathlib,shutil
work=pathlib.Path(sys.argv[1])
root=pathlib.Path(sys.argv[2])
cfg=json.loads((work/'active.json').read_text())
assert cfg['name']==sys.argv[3] and set(cfg['services'])=={'gateway','penek','openclaw','cabinet'}
assert all(pathlib.Path(s['file']).parent==work/'keys' for s in cfg['secrets'].values())
assert all('external' not in s and s['name'].startswith(cfg['name']+'_') for s in cfg['volumes'].values())
for name,svc in cfg['services'].items():
    admission,=[m for m in svc['volumes'] if m['type']!='volume']
    assert admission['type']=='bind' and admission['target']=='/run/stack-admission.json' and admission['read_only']
    assert admission['source']=='/run/penek-network/'+cfg['name']+'/'+name+'.json'
    assert not admission.get('bind',{}).get('create_host_path')
    permit=work/(name+'.json')
    permit.write_text(json.dumps(dict(version=1,project=cfg['name'],prefix=svc['environment']['STACK_NETWORK_PREFIX'],
        role=name,boot=pathlib.Path('/proc/sys/kernel/random/boot_id').read_text().strip()),separators=(',',':'))+'\n')
    permit.chmod(0o444)
    admission['source']=str(permit)
    svc.pop('networks')
    svc.pop('ports',None)
    svc['network_mode']='none'
    svc['restart']='no'
    svc['healthcheck']['interval']='5s'
    svc.pop('build')
    service='bot' if name=='penek' else name
    svc['image']='awesome-'+service+':183-lab'
    svc['pull_policy']='never'
    if name=='openclaw' and (work/'synthetic').exists():
        live=work/'synthetic/live'
        profile=live/'openclaw.json'
        cfg_open=json.loads(profile.read_text())
        cfg_open['models']={'mode':'replace','providers':{'synthetic':{'baseUrl':'http://127.0.0.1:18093/v1','api':'openai-completions','apiKey':'localonly','models':[{'id':'probe-179','name':'Synthetic','contextWindow':128000,'maxTokens':4096}]}}}
        cfg_open['agents']['defaults']['model']['primary']='synthetic/probe-179'
        profile.write_text(json.dumps(cfg_open))
        shutil.copyfile(root/'ops/openclaw/tests/vk-provider.mjs',work/'provider.mjs')
        svc['volumes']=[m for m in svc['volumes'] if m['target']!='/run/awesome-owner-live']
        svc['volumes'].append(dict(type='bind',source=str(live),target='/run/awesome-owner-live',read_only=True))
        svc['volumes'].append(dict(type='bind',source=str(work/'provider.mjs'),target='/opt/provider.mjs',read_only=True))
        svc['command']=['sh','-ec','echo брусника-179-12345abcde > /workspace/check-115.txt; node /opt/provider.mjs & exec node /app/openclaw.mjs gateway --bind loopback --port 18789']
    if name=='gateway':
        mock=root/'ops/gateway/tests/vk-provider.mjs'
        if mock.exists():
            shutil.copyfile(mock,work/'vk-fixture/vk-provider.mjs')
            target='/tmp/vk-fixture'
            svc['volumes'].append(dict(type='bind',source=str(work/'vk-fixture'),target=target,read_only=False))
            svc['environment']['NODE_OPTIONS']='--import='+target+'/vk-provider.mjs'
cfg.pop('networks',None)
pathlib.Path('compose.yaml').write_text(json.dumps(cfg))
PY
if [[ -n $lab_manifest ]]; then
  node "$root/ops/stack/tests/network-model.mjs" setup "$lab_manifest" "$work"
  echo "Подготовлен проект без запуска. Каталог $deployment"
  exit
fi
[[ $(docker compose config --services | sort | paste -sd ' ') == 'cabinet gateway openclaw penek' ]]
stack_wait() {
  local limit=$((SECONDS+180))
  until "$@" >/dev/null 2>&1; do
    if ((SECONDS>=limit)); then echo "Истекло время ожидания ${1:-процесса}." >&2; return 1; fi
    sleep 2
  done
}
stack_healthy() {
  local service=$1 container
  container=$(docker compose ps -q "$service")
  [[ -n $container && $(docker inspect -f '{{.State.Health.Status}}' "$container") == healthy ]]
}
stack_service() {
  docker compose exec -T "$1" node /opt/stack/operator.mjs "$1" <<< "$2"
}

# Служебные ответы Пенька включают короткое вступление модели.
# Точные сведения вставляет сам Пенёк. Сеть контейнеров остаётся отключённой.
mock_service_wording() {
  node --input-type=module - "$root/ops/stack/tests/persona-provider.mjs" <<'JS'
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
const config=JSON.parse(readFileSync('compose.yaml'));
assert.match(config.name,/^penek182-[a-z0-9]{8}$/);
const bot=config.services.penek;
assert.equal(bot.network_mode,'none');
bot.command=['node','--import=/opt/persona-provider.mjs','dist/app/bot-supervisor.js','start'];
bot.volumes.push({type:'bind',source:process.argv[2],target:'/opt/persona-provider.mjs',read_only:true});
writeFileSync('compose.yaml',JSON.stringify(config));
JS
}
if [[ ${BASH_SOURCE[0]} == "$0" ]]; then
  mode=${1:-}
  [[ $mode == gateway || $mode == restore ]] || { echo 'Укажите gateway или restore.' >&2; exit 2; }
  [[ -s $work/vk-fixture/vk-provider.mjs && -s $root/ops/gateway/tests/scenarios.sh ]]
  mock_service_wording
  docker compose up -d --wait --wait-timeout 160
  bash "$root/ops/gateway/tests/scenarios.sh" "$mode" "$work/vk-fixture" "$root"
fi
