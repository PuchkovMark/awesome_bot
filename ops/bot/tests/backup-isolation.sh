#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
image=${BOT_IMAGE:?Set BOT_IMAGE}
options=(--rm --pull never --read-only --network none --user 1000:1000 --cap-drop ALL
  --security-opt no-new-privileges --entrypoint sh
  --tmpfs /tmp:rw,noexec,nosuid,nodev,mode=1777,size=64m
  --tmpfs /var/lib/penek/data:rw,noexec,nosuid,nodev,uid=1000,gid=1000,mode=0700,size=32m)
test -s ops/bot/tests/backup-probe.mjs
docker run "${options[@]}" -e VK_TOKEN=synthetic -e OPENCODE_API_KEY=synthetic \
  --mount "type=bind,src=$PWD/ops/bot/tests/backup-probe.mjs,dst=/opt/awesome-bot-app/dist/app/backup-worker.js,readonly" \
  --tmpfs /var/lib/penek/documents:rw,uid=1000 --tmpfs /workspace:rw,uid=1000 --tmpfs /cabinet:rw,uid=1000 \
  "$image" -ec '
    touch /tmp/sibling /var/lib/penek/documents/only.xlsx /workspace/marker /cabinet/marker
    cd "$(mktemp -d /tmp/penek-backup-XXXXXX)"
    /usr/local/bin/penek-backup status isolated.sqlite 30 2>probe.log || { cat probe.log; exit 1; }'
docker run "${options[@]}" --tmpfs /opt/awesome-bot-app:ro,noexec --workdir /tmp "$image" -ec '
  cd "$(mktemp -d /tmp/penek-backup-XXXXXX)"
  if /usr/local/bin/penek-backup create isolated.sqlite 30; then exit 1; else test "$?" = 125; fi
  test ! -e /var/lib/penek/data/isolated.sqlite'
docker run "${options[@]}" --tmpfs /opt/awesome-bot-app/node_modules:ro,noexec "$image" -ec '
  cd "$(mktemp -d /tmp/penek-backup-XXXXXX)"
  if /usr/local/bin/penek-backup create ../forbidden.sqlite 30; then exit 1; else test "$?" = 125; fi'
echo 'Проверены ограничения файлов, окружения, процессов и сети исполнителя.'

for mode in isolated faults; do
  docker run "${options[@]}" --tmpfs /var/lib/penek/documents:rw,uid=1000 \
    --tmpfs /workspace:rw,uid=1000 --tmpfs /cabinet:rw,uid=1000 \
    --mount "type=bind,src=$PWD/ops/bot/tests/backup.mjs,dst=/opt/awesome-bot-app/ops/bot/tests/backup.mjs,readonly" \
    --mount "type=bind,src=$PWD/tests/fixtures/documents/costs.xlsx,dst=/fixture.xlsx,readonly" \
    -e BACKUP_STAND=synthetic -e DATABASE_PATH=/var/lib/penek/data/isolated.sqlite \
    -e VK_TOKEN=synthetic-key-181 "$image" -ec '
      echo only-in-workspace-181 >/var/lib/penek/documents/only.xlsx
      echo only-in-openclaw-181 >/workspace/file
      echo only-in-cabinet-181 >/cabinet/file
      node ops/bot/tests/backup.mjs "$1"' sh "$mode"
done
