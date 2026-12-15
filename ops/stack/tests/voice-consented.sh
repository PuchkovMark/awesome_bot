#!/usr/bin/env bash
# Отдельный стенд с отключённой сетью. Разрешение на Test Bot здесь не действует.
set -euo pipefail
umask 077
ulimit -c 0
if [[ $# != 2 || ${VOICE_CONSENT_APPROVED:-} != 1 ]]; then
  echo 'Нужны отдельное согласие, каталог зависимостей и разрешённый набор.' >&2
  exit 2
fi
if [[ $(uname -m) != x86_64 || $(ls -1 /sys/class/net) != lo ]]; then
  echo 'Нужен изолированный Linux x86_64 без сетевых интерфейсов, кроме lo.' >&2
  exit 2
fi
root=$(cd "$(dirname "$0")/../../.." && pwd -P)
assets=$(cd "$1" && pwd -P)
cases=$2
work=$(mktemp -d /dev/shm/voice-196-XXXXXXXX)
binaries=$(mktemp -d /tmp/voice-196-XXXXXXXX)
trap 'rm -rf -- "$work" "$binaries"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
# /dev/shm часто смонтирован с noexec. Код и веса находятся отдельно от записей.
(
  work=$binaries
  source "$root/ops/stack/tests/voice-assets.sh"
)
cd "$work"
ln -s "$binaries"/{local-whisper-mcp,recognize,runtimes,ffmpeg,ggml-base.bin,ggml-small.bin} .
node_path=$(command -v node)
if ! env -i PATH=/usr/bin:/bin HOME="$work" TMPDIR="$work" VOICE_CONSENT_APPROVED=1 \
  nice -n 15 python3 -I -B "$root/ops/stack/tests/voice-consented.py" "$cases" "$node_path" 2>/dev/null; then
  echo 'Измерение остановлено. Проверьте согласие, срок, набор и изоляцию.' >&2
  exit 1
fi
