#!/usr/bin/env bash
# В первом параметре только временный каталог wheel-пакетов, подготовленный для этого опыта.
set -euo pipefail
root=$(cd "$(dirname "$0")/../../.." && pwd)
deps=$(realpath "${1:?Нужен отдельный каталог пакетов для стенда 185}")
[[ $deps == /tmp/* && -d "$deps/ru_marketplace_mcp-3.0.2.dist-info" && ! -e "$deps/.env" ]]
cd "$root"
node --input-type=module -e '
 import {questions} from "./tests/fixtures/search-mcp/marketplace-experiment.ts";
 for(const {sample} of questions()) console.log(JSON.stringify(sample))' |
  timeout 28 bwrap --unshare-all --new-session --die-with-parent --cap-drop ALL --clearenv \
    --ro-bind /usr /usr --symlink usr/lib /lib --symlink usr/lib64 /lib64 \
    --proc /proc --dev /dev --tmpfs /tmp --chdir /tmp --setenv HOME /tmp \
    --ro-bind "$deps" /deps --ro-bind "$root/ops/stack/tests/search-mcp-market.py" /trial.py \
    --setenv MARKETPLACE_SOURCES ozon,wildberries,yandex_market \
    /usr/bin/python3 -IB /trial.py 2>/dev/null
