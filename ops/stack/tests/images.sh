#!/usr/bin/env bash
# У образов отдельные контексты. Источники испытания — только файлы проекта,
# вымышленный комплект и контрольные файлы вне разрешённых путей.
set -euo pipefail
if (( $# == 0 )); then
  here=$(cd "$(dirname "$0")" && pwd)
  for mask in 022 077; do
    bash "$here/images.sh" "$mask"
    bash "$here/acceptance.sh" clean
  done
  exit 0
fi
source "$(dirname "$0")/lab.sh"
case "$1" in 022|077) mask=$1 ;; --existing) mask=022 ;; *) exit 2 ;; esac
context=$work/context
mkdir "$context"
python3 - "$root" "$context" "$mask" <<'PY'
from pathlib import Path
import os,shutil,sys,subprocess
mask=int(sys.argv[3],8)
os.umask(mask)
root,context=map(Path,sys.argv[1:3])
files=subprocess.check_output(['git','ls-files','-co','--exclude-standard','-z','--','src','web/src','backend/src','backend/vite.config.ts',
    'services','workers','scripts/build-esm.mjs','web/index.html','web/tsconfig.json','web/vite.config.ts',
    'ops/openclaw/mcp','ops/openclaw/private-bridge','ops/openclaw/openclaw.json','ops/openclaw/verify-config.mjs',
    'ops/openclaw/admin-session.mjs','ops/openclaw/prepare-config.mjs','ops/stack/runtime',
    'tsconfig.json','tsconfig.build.json','package.json','package-lock.json'],cwd=root).decode().split('\0')
for name in files:
    if not name:continue
    src=root/name
    if src.is_symlink() or not src.is_file() or '.env' in src.name or '.sqlite' in src.name:continue
    dst=context/name
    dst.parent.mkdir(exist_ok=True,parents=True)
    shutil.copyfile(src,dst)
for index,folder in enumerate(('', 'src', 'src/gateway', 'web/src', 'backend/src',
        'ops/stack/runtime','ops/openclaw/mcp','ops/openclaw/private-bridge','workers/document-reader/src')):
    for n,name in enumerate(('.env','.env.private','.env.local.ts','stand.key','stand.pem','stand.sqlite',
            'stand.sqlite-wal','stand.sqlite-shm','stand.sqlite-journal','tmp.db','private.txt')):
        (context/folder/name).write_text(f'FAKE_BUILD_182_PRIVATE_{index}_{n}')
for name in ('src','ops/stack/runtime','ops/stack/runtime/start.mjs','package.json'):
    path=context/name
    assert (path.stat().st_mode & 0o777)==((0o777 if path.is_dir() else 0o666)&~mask)
PY
for role in gateway penek openclaw cabinet; do
  tag=$role
  [[ $role != penek ]] || tag=bot
  image=awesome-$tag:183-lab
  if [[ ${1:-} != --existing ]]; then
    # Экспорт именно того контекста, который разрешён перед любой стадией COPY.
    probe="$context/services/$role/Inputs"
    printf 'FROM scratch\nCOPY . /\n' >"$probe"
    cp "$context/services/$role/Dockerfile.dockerignore" "$probe.dockerignore"
    docker build --no-cache -f "$probe" --output "type=local,dest=$work/input-$role" "$context"
    test -s "$work/input-$role/ops/stack/runtime/start.mjs"
    if grep -arFq FAKE_BUILD_182_PRIVATE "$work/input-$role"; then exit 1; else [[ $? == 1 ]]; fi
    rm "$probe" "$probe.dockerignore"
    docker build --no-cache -f "$context/services/$role/Dockerfile" -t "$image" "$context" > "$work/build-$role" 2>&1 || {
      tail -15 "$work/build-$role" >&2;exit 1;
    }
  fi
  docker image save "$image" | python3 "$root/ops/stack/tests/image-layers.py"
  docker image inspect --format '{{.Id}} {{.Size}} {{.Config.User}}' "$image"
  docker image inspect "$image" > "$work/meta"
  docker image history --no-trunc "$image" >> "$work/meta"
  if grep -qE 'FAKE_BUILD_182_PRIVATE|FAKE_VK_182_TOKEN|FAKE_OPENCODE_182|SECRET_TEST_182_SESSION|FAKE_OWNER_182_TOKEN|FAKE_MINI_182_TOKEN' "$work/meta"; then exit 1;fi
  docker run --read-only --network none --rm --pull never --cap-drop ALL --security-opt no-new-privileges \
    --entrypoint node "$image" --input-type=module -e '
      import assert from "node:assert/strict";
      import {existsSync,readFileSync,readdirSync} from "node:fs";
      assert.equal(process.getuid(),1000);
      const files=["installation","network-admission","operator","settings","start"].map(x=>x+".mjs");
      assert.deepEqual(readdirSync("/opt/stack").sort(),files);
      for(const file of files)assert.ok(readFileSync("/opt/stack/"+file).length);
      for(const f of [".env","private.txt","src/.env","src/stand.sqlite","/run/secrets/settings"])assert.ok(!existsSync(f));
      const role=process.argv[1];
      assert.equal(existsSync("dist/app/cli.js"),role==="penek");
      assert.equal(existsSync("dist/gateway/cli.js"),role==="gateway");
      assert.equal(existsSync("cabinet-api/cli.js"),role==="cabinet");
      assert.equal(existsSync("/app/openclaw.mjs"),role==="openclaw");
      if(role==="penek")assert.ok(readFileSync("dist/group-skills/web-search/SKILL.md").length);
      if(role==="penek")
        for(const file of ["document-worker","penek-backup","penek-admin-shell"])
          assert.ok(existsSync("/usr/local/bin/"+file));
    ' "$role"
  case $role in
    gateway) key=VK_TOKEN ;;
    penek|openclaw) key=OPENCODE_API_KEY ;;
    cabinet) key=VK_MINI_APP_SECRET ;;
  esac
  mv "$work/keys/$role" "$work/protected"
  touch "$work/keys/$role"
  if docker compose run -T --no-deps --rm "$role" > "$work/log" 2>&1;then exit 1;fi
  grep -F "$role — проверьте $key" "$work/log"
  if grep -Eq 'SECRET_TEST_182|FAKE_|Искусственный промпт' "$work/log";then exit 1;fi
  mv "$work/protected" "$work/keys/$role"
done
# Стартует настоящий entrypoint. Эксклюзивная транзакция в новой БД
# временно блокирует проверку, затем штатная схема подтверждается.
docker compose run --rm -T --no-deps gateway node --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as pause} from 'node:timers/promises';
const db=new DatabaseSync(process.env.DATABASE_PATH);
db.exec('CREATE TABLE gateway_stream(id INTEGER,community INTEGER);BEGIN EXCLUSIVE;INSERT INTO gateway_stream VALUES(1,42)');
const phase=()=>JSON.parse(readFileSync('/var/lib/stack-init/installation.json','utf8')).phase;
await pause(1500);
assert.equal(phase(),'preparing');
db.exec('COMMIT');
db.close();
for(let i=0;i<40 && phase()!=='ready';i++)await pause(250);
assert.equal(phase(),'ready');
JS
# Повреждённый файл прерывает запуск с ошибкой даже при чистом завершении дочернего процесса.
status=0
docker compose run --rm -T --no-deps cabinet node --input-type=module - >"$work/rejected" 2>&1 <<'JS' || status=$?
import {writeFileSync} from 'node:fs';
process.on('SIGTERM',()=>process.exit(0));
writeFileSync(process.env.WEB_AUTH_DATABASE_PATH,'invalid sqlite data');
setTimeout(()=>process.exit(92),10000);
JS
[[ $status == 1 ]]
grep -F 'cabinet — ошибка проверки нового хранилища' "$work/rejected"
bash "$root/ops/stack/tests/isolation.sh" files
