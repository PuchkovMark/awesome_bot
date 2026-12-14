#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
mode=${1:-all}
case "$mode" in mounts|files|admin|documents|all) ;; *) exit 2;; esac
if [[ $mode == mounts || $mode == files || $mode == all ]]; then
  bash ops/stack/tests/isolation.sh files
fi
if [[ $mode == admin || $mode == all ]];then bash ops/stack/tests/channels.sh;fi
if [[ $mode == documents || $mode == all ]];then
  BOT_IMAGE=awesome-bot:183-lab bash ops/bot/tests/documents-isolation.sh
  bash ops/stack/tests/documents.sh
fi
