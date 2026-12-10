#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
work=$(mktemp -d "${TMPDIR:-/tmp}/awesome backup,116.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
export DATABASE_PATH="$work/main.sqlite" MESSAGE_RETENTION_DAYS=30 BOT_IMAGE=${BOT_IMAGE:-awesome-bot:116}
node ops/bot/tests/backup.mjs seed "$DATABASE_PATH"
host() { (cd "$work" && node "$root/dist/app/cli.js" backup "$1"); }
host create >/dev/null
ops/bot/backup.sh status
ops/bot/backup.sh verify
# Start the timer's actual command in a transient unit against this test directory.
# No second scheduled timer or running bot is needed.
systemd-run --user --quiet --wait --pipe --collect --unit="awesome-backup-116-${work##*.}" \
  --setenv="DATABASE_PATH=$DATABASE_PATH" --setenv="MESSAGE_RETENTION_DAYS=30" --setenv="BOT_IMAGE=$BOT_IMAGE" \
  "$root/ops/bot/backup.sh" create
host status
ops/bot/backup.sh restore
node ops/bot/tests/backup.mjs check "$DATABASE_PATH"
host verify
systemd-analyze calendar --iterations=1 '*-*-* 03:00:00 UTC' >/dev/null
