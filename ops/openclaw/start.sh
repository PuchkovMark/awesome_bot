#!/bin/sh
set -eu
umask 077
if [ ! -e "$OPENCLAW_CONFIG_PATH" ]; then
  initial=$(mktemp "$OPENCLAW_STATE_DIR/.initial-config.XXXXXX")
  trap 'rm -f "$initial"' EXIT
  cp /etc/awesome-personal/openclaw.json "$initial"
  # Одновременное открытие TUI не заменяет конфигурацию, уже записанную Gateway.
  ln "$initial" "$OPENCLAW_CONFIG_PATH" 2>/dev/null || test -f "$OPENCLAW_CONFIG_PATH"
  rm -f "$initial"
  trap - EXIT
fi
OPENCODE_API_KEY=$(cat /run/secrets/model_key)
OPENCLAW_GATEWAY_TOKEN=$(cat /run/secrets/gateway_token)
OPENCLAW_DATABASE_DSN=$(node --input-type=module -e '
  import {readFileSync} from "node:fs";
  const password = readFileSync("/run/secrets/pg_runtime_password", "utf8").replace(/\r?\n$/, "");
  if (!password) process.exit(1);
  const url = new URL("postgresql://openclaw_runtime@postgres:5432/openclaw?sslmode=disable");
  url.password = encodeURIComponent(password);
  process.stdout.write(url.href);
')
test -n "$OPENCODE_API_KEY" && test -n "$OPENCLAW_GATEWAY_TOKEN" || {
  echo "Не заданы секреты модели или Gateway" >&2
  exit 1
}
export OPENCODE_API_KEY OPENCLAW_GATEWAY_TOKEN OPENCLAW_DATABASE_DSN
if [ "${1:-}" = gateway ] && ! PGPASSWORD="$(cat /run/secrets/pg_runtime_password)" PGCONNECT_TIMEOUT=5 \
    psql -X -w -h postgres -U openclaw_runtime -d openclaw -Atqc 'SELECT 1' >/dev/null 2>&1; then
  echo 'База OpenClaw недоступна. Проверьте сервис postgres и пароль рабочей роли.' >&2
  exit 1
fi
exec node /app/openclaw.mjs "$@"
