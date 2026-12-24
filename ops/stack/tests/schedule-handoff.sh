#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
# Одинаковая граница суток для независимых копий и отмена до первого старта.
npm test -- --maxWorkers=1 --no-cache --testTimeout=30000 tests/backup-schedule.test.ts
# В отдельном контейнере проверяем реальные запуски двух планировщиков и события.
BOT_IMAGE=awesome-bot:183-lab bash ops/bot/tests/backup-runtime.sh all
