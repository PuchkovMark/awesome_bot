#!/usr/bin/env bash
# Только предварительно подготовленный набор для Linux x86_64. Нет ключей и сетевой загрузки.
set -euo pipefail
umask 077
if [[ $# != 1 && $# != 2 ]]; then
  echo 'Укажите каталог проверяемых весов и зависимостей и, при повторном замере, base.' >&2
  exit 2
fi
[[ ${2:-base} == base && $(uname -m) == x86_64 ]] || exit 2
root=$(cd "$(dirname "$0")/../../.." && pwd)
assets=$(cd "$1" && pwd)
work=$(mktemp -d "${TMPDIR:-/tmp}/voice-192-XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
source "$root/ops/stack/tests/voice-assets.sh"
(cd "$root" && node --input-type=module -e "import {corpus} from './tests/fixtures/voice/benchmark.ts';console.log(JSON.stringify(corpus))") > corpus.json
test -d "$assets/deps/piper_tts"
env -i PATH=/usr/bin:/bin HOME="$work" PYTHONPATH="$assets/deps" OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
  nice -n 15 timeout 180 python3 -B "$root/ops/stack/tests/voice-synthesis.py" <corpus.json >&2
env -i PATH=/usr/bin:/bin HOME="$work" nice -n 15 timeout 2700 python3 -B "$root/ops/stack/tests/voice-run.py" "${@:2}" \
  | node "$root/ops/stack/tests/voice-summary.mjs"
env -i PATH="$PATH" HOME="$work" nice -n 15 timeout 120 node "$root/ops/stack/tests/voice-latency.mjs"
