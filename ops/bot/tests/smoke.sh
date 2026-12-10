#!/usr/bin/env bash
set -euo pipefail
umask 077
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
bot_image=${BOT_IMAGE:-awesome-bot:116}
work=$(mktemp -d)
worker_pid=
cleanup() {
  if [[ -n "$worker_pid" ]]; then kill "$worker_pid" 2>/dev/null || true; wait "$worker_pid" 2>/dev/null || true; fi
  rm -rf -- "$work"
}
trap cleanup EXIT
isolated=(--rm --network none --read-only --tmpfs /tmp:rw,nosuid,nodev,size=128m --cap-drop ALL --security-opt no-new-privileges --user "$(id -u):$(id -g)")

case ${1:-} in
  image)
    docker run "${isolated[@]}" --entrypoint node "$bot_image" --input-type=module -e '
      import assert from "node:assert/strict";
      import { existsSync } from "node:fs";
      import Database from "better-sqlite3";
      import sharp from "sharp";
      assert.notEqual(process.getuid(), 0);
      assert.equal(existsSync(".env"), false);
      const db = new Database(":memory:");
      assert.equal(db.prepare("SELECT 42").pluck().get(), 42);
      db.close();
      await sharp({ create: { width: 1, height: 1, channels: 3, background: "black" } }).png().toBuffer();'
    mkdir -p "$work/context/src" "$work/result"
    cp ops/bot/Dockerfile.dockerignore "$work/context/Dockerfile.dockerignore"
    printf 'FROM scratch\nCOPY . /\n' > "$work/context/Dockerfile"
    touch "$work/context/.env" "$work/context/src/.env" "$work/context/main.sqlite-wal" "$work/context/src/sentinel.ts"
    docker build --quiet --output "type=local,dest=$work/result" "$work/context" >/dev/null
    test -f "$work/result/src/sentinel.ts"
    test ! -e "$work/result/.env" && test ! -e "$work/result/src/.env" && test ! -e "$work/result/main.sqlite-wal"
    ;;
  sqlite)
    test -f "${BOT_SOURCE_DB:?Set BOT_SOURCE_DB to an existing SQLite file}"
    snapshot_mode=snapshot
    if [[ ${BOT_QUIESCED_SOURCE:-0} = 1 ]]; then
      command -v fuser >/dev/null
      if fuser -s "$BOT_SOURCE_DB" "$BOT_SOURCE_DB-journal" "$BOT_SOURCE_DB-wal" 2>/dev/null; then
        echo 'Исходная база открыта. Используйте онлайн-копирование.' >&2; exit 1
      fi
      snapshot_mode=quiesced-snapshot
    fi
    node ops/bot/tests/sqlite.mjs "$snapshot_mode" "$BOT_SOURCE_DB" "$work/snapshot.sqlite"
    docker run "${isolated[@]}" --mount "type=bind,src=$work,dst=/check" \
      --mount "type=bind,src=$root/ops/bot/tests/sqlite.mjs,dst=/opt/awesome-bot-app/check-sqlite.mjs,readonly" \
      --entrypoint node "$bot_image" check-sqlite.mjs verify /check
    ;;
  documents)
    systemd-socket-activate --listen="$work/worker.sock" "$(command -v node)" "$root/dist/documents/worker-service.js" >"$work/worker.log" 2>&1 &
    worker_pid=$!
    for i in {1..50}; do [[ -S "$work/worker.sock" ]] && break; sleep 0.1; done
    docker run "${isolated[@]}" --mount "type=bind,src=$work,dst=/worker,readonly" \
      --mount "type=bind,src=$root/tests/fixtures/documents/lecture.docx,dst=/fixture.docx,readonly" \
      --mount "type=bind,src=$root/ops/bot/tests/documents.mjs,dst=/opt/awesome-bot-app/check-documents.mjs,readonly" \
      --entrypoint node "$bot_image" check-documents.mjs
    ;;
  compose) bash ops/bot/tests/compose.sh ;;
  backup) bash ops/bot/tests/backup.sh ;;
  *) echo "Usage: $0 image|sqlite|documents|compose|backup" >&2; exit 2 ;;
esac
