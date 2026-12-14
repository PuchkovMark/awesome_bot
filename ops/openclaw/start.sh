#!/bin/sh
set -eu
umask 077
if [ "${1:-}" = gateway ]; then
  node /app/verify-config.mjs
fi
OPENCODE_API_KEY=$(cat /run/secrets/model_key)
OPENCLAW_GATEWAY_TOKEN=$(cat /run/secrets/gateway_token)
test -n "$OPENCODE_API_KEY" && test -n "$OPENCLAW_GATEWAY_TOKEN" || {
  echo 'Не заданы секреты установки OpenClaw.' >&2
  exit 1
}
export OPENCODE_API_KEY OPENCLAW_GATEWAY_TOKEN
exec node /app/openclaw.mjs "$@"
