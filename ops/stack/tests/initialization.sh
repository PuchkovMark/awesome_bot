#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
node --test ops/stack/tests/initialization.mjs ops/openclaw/tests/sqlite-config.mjs
PYTHONDONTWRITEBYTECODE=1 python3 ops/openclaw/tests/storage-layout.py
