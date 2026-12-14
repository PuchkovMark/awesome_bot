#!/usr/bin/env bash
# Подготовка документа и создание штатной копии одновременно в одном Пеньке.
set -euo pipefail
source "$(dirname "$0")/lab.sh"
docker compose up -d --wait --wait-timeout 55 penek
bot=$(docker compose ps -q penek)
test -n "$bot"
initial_backup() {
  BOT_CONTAINER=$bot bash "$root/ops/bot/backup.sh" status | grep -q '"outcome":"status"'
}
stack_wait initial_backup
tar -C "$root/tests/fixtures" -cf - documents | docker compose exec -T penek tar -C /tmp -xf -
sed 's@/fixtures/@/tmp/documents/@g' "$root/ops/bot/tests/documents.mjs" |
  docker compose exec -T penek node --input-type=module - &
document_job=$!
BOT_CONTAINER=$bot bash "$root/ops/bot/backup.sh" create > "$work/backup-report" &
backup_job=$!
wait "$document_job"
wait "$backup_job" || { cat "$work/backup-report" >&2; exit 1; }
node -e 'const result=JSON.parse(require("node:fs").readFileSync(0));if(!result.ok||!["created","already_created_today"].includes(result.outcome)||result.verification.outcome!=="verified")process.exit(1)' < "$work/backup-report"
[[ $(docker compose ps -q | wc -l) == 1 && $(docker compose ps -q penek) == "$bot" ]]
