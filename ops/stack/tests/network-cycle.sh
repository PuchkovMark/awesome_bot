#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
for name in COMPOSE_FILE COMPOSE_PROJECT_NAME DOCKER_HOST DOCKER_CONTEXT;do
  [[ -z ${!name:-} ]] || { echo "Уберите $name из окружения стенда." >&2; exit 2; }
done
exec node "$here/network-cycle.mjs" "$@"
