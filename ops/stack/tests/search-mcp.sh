#!/usr/bin/env bash
# Одноразовая проверка. У процесса нет рабочей БД, сетевого интерфейса, ключей или томов приложения.
set -euo pipefail
image=${1:-awesome-bot:183-lab}
docker run --rm --pull=never --network=none --read-only --cap-drop=ALL --security-opt=no-new-privileges \
  --tmpfs=/tmp:rw,noexec,nosuid,nodev,size=8m --pids-limit=48 --memory=320m --user=node \
  --entrypoint=/bin/sh -i "$image" -eu <<'SH'
python3 --version
node -e 'console.log("Node",process.version,"SDK",require("node:fs").existsSync("node_modules/@modelcontextprotocol/sdk/package.json"))'
test ! -S /var/run/docker.sock
test ! -e /run/secrets
test ! -e /run/user/1000
test -z "$(ls /sys/class/net | grep -vx lo)"
mkdir -p /tmp/fixture /tmp/private
printf 'stub' >/tmp/fixture/public
printf 'synthetic' >/tmp/private/penek.sqlite
printf 'synthetic' >/tmp/private/owner.pdf
export TAVILY_API_KEY=FAKE_MARKER
env -i /usr/local/bin/node --permission --allow-fs-read=/tmp/fixture --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {spawnSync} from 'node:child_process';
assert.equal(process.getuid(),1000);
assert.equal(process.env.TAVILY_API_KEY,undefined);
assert.equal(readFileSync('/tmp/fixture/public','utf8'),'stub');
for(const file of ['/tmp/private/penek.sqlite','/tmp/private/owner.pdf','/proc/1/environ',
 '/run/awesome-bot-admin','/run/awesome-cabinet-bot','/run/gateway-penek','/var/run/docker.sock']){
  assert.throws(()=>readFileSync(file),{code:'ERR_ACCESS_DENIED'});
}
assert.throws(()=>writeFileSync('/tmp/private/test','stub'),{code:'ERR_ACCESS_DENIED'});
assert.throws(()=>spawnSync('/bin/true'),{code:'ERR_ACCESS_DENIED'});
assert.equal(process.permission.has('net'),false);
assert.equal(process.permission.has('addons'),false);
console.log('search-mcp: synthetic read ok, sensitive reads, write, child, environment, direct network denied');
JS
SH
