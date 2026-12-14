#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/../../.."
[[ $# == 0 || ${1:-} == --auto ]] || exit 2
# Временный профиль не меняет MCP и историю рабочего владельца.
node node_modules/vitest/vitest.mjs run --maxWorkers=1 tests/owner-command-parity.test.ts tests/owner-operator.test.ts tests/bot-service-mcp.test.ts
exec bash ops/stack/tests/channels.sh
