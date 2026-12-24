#!/usr/bin/env bash
# Для каждого отказа свой изолированный проект и единственная выдача документа.
set -euo pipefail
for fault in stop disconnect timeout; do
  bash "$(dirname "$0")/long-tasks.sh" "document-$fault"
done
