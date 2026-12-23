#!/usr/bin/env bash
# Оба сценария выполняются с одними и теми же тестовыми изображениями.
set -euo pipefail
exec bash "$(dirname "$0")/234-large-drawing-result.sh" "$@"
