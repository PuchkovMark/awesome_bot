#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
case "$1" in
  all) mode=gateway ;;
  restore) mode=restore ;;
  *) echo "Укажите all или restore." >&2; exit 2 ;;
esac
# Единственный Compose-проект на прогон. lab.sh создаёт чистые тома, подменяет VK
# и провайдера модели и не подключает сеть ни к одному контейнеру.
bash "$root/ops/stack/tests/lab.sh" "$mode"
