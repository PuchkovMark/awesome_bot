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
archive=local-whisper-mcp-1.2.0-linux-x64.tar.gz
cd "$assets"
sha256sum -c --status <<'SUMS'
7e143e986ce8d76510df5272ecee206bf8e259a77bb9074369767482b16021b3  local-whisper-mcp-1.2.0-linux-x64.tar.gz
cd702189cb5e608c8bc487f4b151db593c4455925b37cc06ef76b44861911db1  whisper.tar.gz
60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe  ggml-base.bin
1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b  ggml-small.bin
4b728cb782e535c3042df35a7f29c08a720e72ceb3ad681d5bc786db4011fadd  irina.onnx
f525573fbc96f2f8c07cb4a1299496bd1aee3b807c81a27f408a6a282310491f  irina.onnx.json
0d709a0bed1a43f24cd2c420878c63afea4580671b6949ad19ed124572f3bc3d  ffmpeg
SUMS
cd "$work"
tar xf "$assets/whisper.tar.gz"
tar xf "$assets/$archive"
ln -s "$assets"/{ffmpeg,ggml-base.bin,ggml-small.bin,irina.onnx,irina.onnx.json} .
for library in runtimes/linux-x64/libggml*.so; do ln -s "$(basename "$library")" "$library.0"; done
ln -s libwhisper.so runtimes/linux-x64/libwhisper.so.1
gcc -Wall -Wextra -Werror -O2 -DMODEL_DIR='"./"' -Iwhisper.cpp-1.8.5/include -Iwhisper.cpp-1.8.5/ggml/include \
  "$root/workers/speech/recognize.c" -o recognize -Lruntimes/linux-x64 -Wl,-rpath-link,runtimes/linux-x64 -lwhisper
(cd "$root" && node --input-type=module -e "import {corpus} from './tests/fixtures/voice/benchmark.ts';console.log(JSON.stringify(corpus))") > corpus.json
test -d "$assets/deps/piper_tts"
env -i PATH=/usr/bin:/bin HOME="$work" PYTHONPATH="$assets/deps" OMP_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
  nice -n 15 timeout 180 python3 -B "$root/ops/stack/tests/voice-synthesis.py" <corpus.json >&2
env -i PATH=/usr/bin:/bin HOME="$work" nice -n 15 timeout 2700 python3 -B "$root/ops/stack/tests/voice-run.py" "${@:2}" \
  | node "$root/ops/stack/tests/voice-summary.mjs"
env -i PATH="$PATH" HOME="$work" nice -n 15 timeout 120 node "$root/ops/stack/tests/voice-latency.mjs"
