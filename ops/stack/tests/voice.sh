#!/usr/bin/env bash
set -euo pipefail
source "$(dirname "$0")/lab.sh"
# Код пробы и тестовая SQLite живут в tmpfs одноразового приложения без сети.
docker compose run --rm --no-deps -T --entrypoint sh penek -ec '
  umask 077
  cat > /tmp/voice-probe.mjs
  exec env -i PATH="$PATH" HOME=/tmp node /tmp/voice-probe.mjs
' < "$root/ops/stack/tests/voice-probe.mjs"
