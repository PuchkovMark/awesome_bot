#!/usr/bin/env bash
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
if [[ ${1:-} == network ]];then
  if [[ -z ${2:-} ]]; then
    echo 'Сетевая политика не проверена. Нужна подготовленная машина и файл имитаторов.' >&2
    exit 3
  fi
  if node -e "process.exit(JSON.parse(require('node:fs').readFileSync(process.argv[1])).version===184?0:1)" "$2";then
    exec node "$here/network-fixtures.mjs" check "$2"
  fi
  echo 'Для прежней схемы проверяются только HTTP и IPv4. Это не приёмка 184.' >&2
  exec node "$here/network.mjs" check "$2"
fi
source "$here/lab.sh"
node "$here/isolation.mjs" config < "$work/active.json"
for role in gateway penek cabinet openclaw; do
  docker compose run --rm --no-deps -T --entrypoint node "$role" --input-type=module - "$role" "$personal" < "$here/isolation.mjs"
done
if [[ ${1:-} == files ]]; then exit;fi
echo 'Сетевая политика не проверена. Выполните отдельную проверку isolation.sh network на подготовленной машине.' >&2
exit 3
