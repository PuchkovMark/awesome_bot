#!/usr/bin/env bash
set -euo pipefail
umask 077
case ${1:-} in create|status|verify|restore) action=$1 ;; *) echo "Usage: $0 create|status|verify|restore" >&2; exit 2 ;; esac
: "${BOT_IMAGE:?Set BOT_IMAGE}" "${DATABASE_PATH:?Set DATABASE_PATH}" "${MESSAGE_RETENTION_DAYS:?Set MESSAGE_RETENTION_DAYS}"
test -f "$DATABASE_PATH"
data_dir=$(realpath -e -- "$(dirname -- "$DATABASE_PATH")")
database="$data_dir/$(basename -- "$DATABASE_PATH")"
if [[ $data_dir = / || -L $database ]]; then echo 'Проверьте путь к файлу SQLite.' >&2; exit 1; fi
# Docker parses --mount as CSV, including when the path contains commas or quotes.
csv_dir=${data_dir//\"/\"\"}
exec docker run --rm --pull=never --network none --read-only --tmpfs /tmp:rw,nosuid,nodev \
  --user "$(stat -c '%u:%g' -- "$database")" --cap-drop ALL --security-opt no-new-privileges \
  --mount "type=bind,\"src=$csv_dir\",\"dst=/var/lib/penek/data\"" \
  --env "DATABASE_PATH=/var/lib/penek/data/$(basename -- "$database")" --env "MESSAGE_RETENTION_DAYS=$MESSAGE_RETENTION_DAYS" \
  "$BOT_IMAGE" backup "$action"
