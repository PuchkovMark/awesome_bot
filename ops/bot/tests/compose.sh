#!/usr/bin/env bash
set -euo pipefail
exec bash "$(dirname "$0")/../../stack/tests/acceptance.sh" clean
