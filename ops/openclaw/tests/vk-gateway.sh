#!/usr/bin/env bash
# Реальный Gateway. VK и поставщик модели заменены локальными ответами.
set -euo pipefail
umask 077
cd "$(dirname "$0")/../../.."
image=${OPENCLAW_IMAGE:-awesome-personal-openclaw:2026.12.7-sqlite}
test "$(id -u)" = 1000 || { echo 'Для одноразового профиля нужен UID 1000, как у node в образе.' >&2; exit 2; }
dir=$(mktemp -d /tmp/penek-vk-179-XXXXXXXX)
container=
cleanup(){
  if [[ -n $container ]]; then docker rm -f "$container" >/dev/null; fi
  rm -rf -- "$dir"
}
trap cleanup EXIT
node ops/openclaw/prepare-config.mjs "$dir/sqlite" --fresh --bot --private
install -d -m 2750 "$dir/service"
printf 'брусника-179-%s\n' "$(openssl rand -hex 5)" > "$dir/sqlite/workspace/check-115.txt"
printf 'local-unconnected' > "$dir/model_key"
openssl rand -hex 20 > "$dir/gateway_token"
python3 - "$dir/sqlite/live/openclaw.json" <<'PY'
import json,sys
p=sys.argv[1];cfg=json.load(open(p))
cfg['models']={'mode':'replace','providers':{'synthetic':{'baseUrl':'http://127.0.0.1:18093/v1','api':'openai-completions','apiKey':'localonly','models':[{'id':'probe-179','name':'Synthetic','contextWindow':128000,'maxTokens':4096}]}}}
cfg['agents']['defaults']['model']['primary']='synthetic/probe-179'
json.dump(cfg,open(p,'w'))
PY
install -m 600 ops/openclaw/tests/vk-provider.mjs "$dir/provider.mjs"
container=$(docker run -d --pull never --network none --read-only --tmpfs /tmp:rw,nosuid,nodev,size=256m,mode=1777 --security-opt=no-new-privileges:true --cap-drop=ALL --memory=1800m \
 -e AWESOME_VK_PRIVATE_BRIDGE=1 -e AWESOME_BOT_SERVICE=1 -e OPENCLAW_STATE_DIR=/home/node/.openclaw -e OPENCLAW_CONFIG_PATH=/run/awesome-owner-live/openclaw.json -e OPENCLAW_DISABLE_BONJOUR=1 -e OPENCLAW_SKIP_CHANNELS=1 -e LLM_MODEL=synthetic \
 -v "$dir/sqlite/state:/home/node/.openclaw" -v "$dir/sqlite/live:/run/awesome-owner-live:ro" -v "$dir/sqlite/workspace:/workspace" -v "$dir/service:/run/awesome-bot-service:ro" -v "$dir/model_key:/run/secrets/model_key:ro" -v "$dir/gateway_token:/run/secrets/gateway_token:ro" -v "$dir/provider.mjs:/opt/provider.mjs:ro" \
 "$image" sh -c 'node /opt/provider.mjs & exec openclaw gateway --bind loopback --port 18789')
for n in {1..65};do
  if docker exec "$container" curl -fsS http://127.0.0.1:18789/readyz >/dev/null 2>&1;then break;fi
  if [[ $(docker inspect -f '{{.State.Running}}' "$container") != true || $n == 65 ]]; then echo 'Gateway не запустился.' >&2; exit 1; fi
  sleep 1
done
VK_PRIVATE_GATEWAY_ACCEPTANCE_SOCKET="$dir/service/bridge.sock" VK_PRIVATE_GATEWAY_DELAY_TEST=0 \
  node node_modules/vitest/vitest.mjs run tests/vk-private-gateway-acceptance.test.ts --maxWorkers=1 -t 'установленный Gateway'
docker logs "$container" 2>&1 | grep -Fx actual_read
