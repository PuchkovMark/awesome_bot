#!/usr/bin/env bash
set -euo pipefail
exec bash "$(dirname "$0")/legacy.sh" transition
