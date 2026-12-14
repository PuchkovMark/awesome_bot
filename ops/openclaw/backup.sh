#!/usr/bin/env bash
set -euo pipefail
[[ $# == 3 && ( $2 == create || $2 == restore ) ]] || { echo 'backup.sh ENV create КАТАЛОГ | ENV restore АРХИВ' >&2; exit 2; }
file=$(realpath -e "$1")
target=$(realpath -m "$3")
cd "$(dirname "$0")/../.."
exec python3 -B ops/stack/openclaw-backup.py "$file" "$2" "$target"
