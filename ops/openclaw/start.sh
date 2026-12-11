#!/bin/sh
set -eu
umask 077
if [ -e "$OPENCLAW_STATE_DIR/.restore-in-progress" ]; then
  echo 'Восстановление установки не завершено. Проверьте том состояния и рабочую папку.' >&2
  exit 1
fi
if [ ! -e "$OPENCLAW_CONFIG_PATH" ]; then
  initial=$(mktemp "$OPENCLAW_STATE_DIR/.initial-config.XXXXXX")
  trap 'rm -f "$initial"' EXIT
  cp /etc/awesome-personal/openclaw.json "$initial"
  # Одновременное открытие TUI не заменяет конфигурацию, уже записанную Gateway.
  ln "$initial" "$OPENCLAW_CONFIG_PATH" 2>/dev/null || test -f "$OPENCLAW_CONFIG_PATH"
  rm -f "$initial"
  trap - EXIT
fi
if [ "${1:-}" = gateway ] && [ "${AWESOME_OWNER_WORK:-}" != 1 ]; then
  node /app/awesome-bot-mcp/configure.mjs
  node /app/awesome-bot-mcp/configure-bridge.mjs
fi
OPENCODE_API_KEY=$(cat /run/secrets/model_key)
OPENCLAW_GATEWAY_TOKEN=$(cat /run/secrets/gateway_token)
PGPASSWORD=$(cat /run/secrets/pg_runtime_password)
# OpenClaw сохраняет параметры запуска агента в его истории. В DSN оставляем только адрес.
OPENCLAW_DATABASE_DSN='postgresql://openclaw_runtime@postgres:5432/openclaw?sslmode=disable'
test -n "$PGPASSWORD" && test -n "$OPENCODE_API_KEY" && test -n "$OPENCLAW_GATEWAY_TOKEN" || {
  echo 'Не заданы секреты установки OpenClaw.' >&2
  exit 1
}
export OPENCODE_API_KEY OPENCLAW_GATEWAY_TOKEN OPENCLAW_DATABASE_DSN PGPASSWORD
if [ "${1:-}" = gateway ] && ! PGCONNECT_TIMEOUT=5 \
    psql -X -w -h postgres -U openclaw_runtime -d openclaw -Atqc 'SELECT 1' >/dev/null 2>&1; then
  echo 'База OpenClaw недоступна. Проверьте сервис postgres и пароль рабочей роли.' >&2
  exit 1
fi
exec node /app/openclaw.mjs "$@"
