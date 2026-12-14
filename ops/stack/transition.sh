#!/usr/bin/env bash
# Одноразовая операция доверенного оператора. Службы и таймер ОС не изменяет.
set -euo pipefail
umask 077
[[ $# == 5 && $5 == --timer-disabled && $4 =~ ^(prepare|activate|rollback)$ ]] || {
  echo 'transition.sh НОВЫЙ_ENV СТАРЫЙ_ПРОЕКТ КАТАЛОГ_ПЕРЕХОДА prepare|activate|rollback --timer-disabled' >&2
  exit 2
}
file=$(realpath -e "$1")
work=$(realpath -m "$3")
cd "$(dirname "$0")/../.."
exec python3 -B ops/stack/transition.py "$file" "$2" "$work" "$4"
