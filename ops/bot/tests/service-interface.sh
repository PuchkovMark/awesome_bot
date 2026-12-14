#!/usr/bin/env bash
set -euo pipefail
case ${1:-isolated} in
  isolated|gateway) exec bash "$(dirname "$0")/../../stack/tests/channels.sh" ;;
  *) echo 'Укажите isolated или gateway.' >&2;exit 2 ;;
esac
