#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
test -f node_modules/vitest/vitest.mjs
image=$(docker build --quiet --target document-tests -f ops/bot/Dockerfile .)
mounts=()
for file in src tests node_modules package.json tsconfig.json; do
  mounts+=(--mount "type=bind,src=$root/$file,dst=/opt/awesome-bot-app/$file,readonly")
done
docker run --pull never --rm --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --user 1000:1000 --memory=1g --pids-limit=128 --cpus=2 \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,mode=1777,size=128m \
  "${mounts[@]}" -e HOME=/tmp -e TEST_DOCUMENT_READER=1 -e TEST_DOCUMENT_CONVERTER=1 \
  "$image" node node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-cache \
  tests/document-workspace.test.ts tests/document-worker-isolation.test.ts \
  tests/document-reader.test.ts tests/document-converter.test.ts tests/document-editing.test.ts \
  tests/application-vk-documents.test.ts tests/application-vk-presentations.test.ts \
  tests/application-file-creation.test.ts
