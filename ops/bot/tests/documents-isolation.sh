#!/usr/bin/env bash
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
image=${BOT_IMAGE:?Set BOT_IMAGE}
isolated=(--pull never --rm --network none --read-only --cap-drop ALL --security-opt no-new-privileges
  --tmpfs /tmp:rw,nosuid,nodev,noexec,mode=1777,size=128m --user 1000:1000 --entrypoint node)

docker run "${isolated[@]}" -e VK_TOKEN=synthetic-fixture \
  --mount "type=bind,src=$root/ops/bot/tests/documents-probe.py,dst=/opt/documents/converter.py,readonly" \
  "$image" --input-type=module -e '
  import assert from "node:assert/strict";
  import { writeFileSync, readdirSync } from "node:fs";
  import { requestWorker } from "./dist/documents/local-worker.js";
  writeFileSync("/tmp/fixture.sqlite", "synthetic");
  writeFileSync("/tmp/sibling", "synthetic");
  const run = (bytes, controls) => requestWorker("convert", "", Buffer.from(bytes), controls);
  const options = {signal: AbortSignal.timeout(5000), timeMs: 5000};
  const check = await run("probe", options);
  assert.equal(check.status, "ok");
  assert.equal(check.output.toString().trim(), "isolated");
  const controller = new AbortController();
  const cancellation = await run("wait", {
    ...options, signal:controller.signal, start:() => {setTimeout(() => controller.abort(), 100); return true;}
  });
  assert.equal(cancellation.status, "cancelled");
  assert.equal((await run("wait",{...options, timeMs:100})).status, "timeout");
  assert.equal((await run("wait",{...options, start:() => "quota_exhausted"})).status, "quota_exhausted");
  assert.deepEqual(readdirSync("/tmp").filter(name => name.startsWith("penek-document-")), []);
  console.log("Профиль, сеть, межпроцессный доступ, лимиты, отмена и очистка проверены.");'

# При отсутствии обязательной части разрешающего профиля Landlock обработчик
# останавливается до получения данных и допуска к квоте.
docker run "${isolated[@]}" --tmpfs /opt/documents:ro,noexec "$image" --input-type=module -e '
  import assert from "node:assert/strict";
  import { requestWorker } from "./dist/documents/local-worker.js";
  let started = false;
  for (const kind of ["read", "convert"]) {
    const check = await requestWorker(kind, "", Buffer.from("fixture"), {
      signal:AbortSignal.timeout(5000), timeMs:5000, start:() => { started = true; return true; }
    });
    assert.equal(check.status, "unavailable");
    assert.equal(started, false);
  }
  console.log("При неполном профиле обе операции отклонены без расхода квоты.");'
