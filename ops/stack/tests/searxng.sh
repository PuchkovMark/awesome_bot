#!/usr/bin/env bash
# Один одноразовый проект, сеть none, штатный launcher и заведомо вымышленные ответы.
set -euo pipefail
[[ $# == 0 || ( $# == 1 && $1 == --isolated ) ]]
source "$(dirname "$0")/lab.sh"
[[ $(docker compose config --networks) == '' ]]
python3 - "$root" "$work" <<'PY'
import json,sys
from pathlib import Path
root,work=map(Path,sys.argv[1:])
cfg=json.loads(Path('compose.yaml').read_text())
assert len(cfg['services']) == 4
assert all(s['network_mode']=='none' and s['pull_policy']=='never' for s in cfg['services'].values())
assert sum(s['environment'].get('BOT_BACKUP_SCHEDULE')=='internal' for s in cfg['services'].values())==1
svc=cfg['services']['penek']
svc['environment']['WEB_SEARCH_ENABLED']='1'
svc['environment']['PENEK_FIXTURE_MARKER']='SEARCH_MUST_NOT_SEE'
# Проверяем запреты непосредственно в ограниченном процессе. Фиктивный
# обработчик получает обычные запросы после проверок формы в server.py.
probe="""
from pathlib import Path
import socket
import errno
assert 'PENEK_FIXTURE_MARKER' not in os.environ
for file in ['/run/secrets/settings', '/proc/1/environ', '/proc/self/environ',
             '/opt/awesome-bot-app/package.json', '/var/lib/penek/data', '/var/lib/penek/documents']:
    try:
        os.open(file,os.O_RDONLY)
    except PermissionError:
        pass
    else:
        raise AssertionError(file)
try:
    socket.socket(socket.AF_UNIX).connect('/run/gateway-penek/events.sock')
except PermissionError:
    pass
else:
    raise AssertionError('socket')
Path('guard-ok').write_text(str(os.getpid()))
from flask import request
def fake_results():
    assert request.form['q']=='site:ozon.ru demo-search-204'
    return {'results':[{'url':'https://www.ozon.ru/product/primer-77889911/','title':'Galaxy A56'},
                       {'url':'https://www.avito.ru/demo','title':'Другой магазин'}]}
app.view_functions['search']=fake_results
"""
path=work/'search-fixture.py'
path.write_text((root/'workers/searxng/server.py').read_text().replace('server = make_server(',probe+'\nserver = make_server('))
path.chmod(0o444)
svc['volumes'].append(dict(type='bind',source=str(path),target='/opt/searxng/server.py',read_only=True))
Path('compose.yaml').write_text(json.dumps(cfg))
PY
docker compose up -d --wait --wait-timeout 160
[[ $(docker compose ps -q |wc -l) == 4 ]]
bot=$(docker compose ps -q penek)
receiver=$(docker compose ps -q gateway)
[[ -z $(docker port "$bot") ]]
worker() { docker exec "$bot" sh -ec 'cat /tmp/penek-search-*/guard-ok'; }
ready() {
  docker exec "$bot" node -e "fetch('http://127.0.0.1:8888/healthz',{signal:AbortSignal.timeout(1500)}).then(async r=>{if(!r.ok||await r.text()!=='OK')process.exit(1)}).catch(()=>process.exit(1))"
}
stack_wait ready
pid=$(worker)
[[ $pid =~ ^[1-9][0-9]*$ ]]
docker exec -i "$bot" node --input-type=module <<'JS'
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {searxng} from './dist/web-search/marketplaces/searxng.js';
const ports=readFileSync('/proc/net/tcp','utf8').split('\n').filter(s=>s.includes(':22B8 ')&&s.includes(' 0A '));
assert.equal(ports.length,1);
assert.match(ports[0],/0100007F:22B8/);
const result=await searxng()({query:'demo-search-204',marketplace:'ozon',page:1},AbortSignal.timeout(5000));
assert.equal(result.items.length,1);
assert.match(result.items[0].url,/www\.ozon\.ru\//);
assert.equal((await fetch('http://127.0.0.1:8888/config')).status,404);
const body=new URLSearchParams({format:'json',q:'site:example.com demo',language:'ru-RU',pageno:'1'});
assert.equal((await fetch('http://127.0.0.1:8888/search',{method:'POST',body})).status,400);
JS
docker exec "$bot" sh -ec 'kill -KILL "$1"' sh "$pid"
changed(){ [[ $(worker) != "$pid" ]] && ready; }
stack_wait changed
stack_healthy penek
[[ $(docker compose ps -q gateway) == "$receiver" ]]
docker compose restart penek
stack_wait stack_healthy penek
stack_wait ready
[[ $(docker compose ps -q gateway) == "$receiver" ]]
if docker compose logs penek 2>&1 |grep -F 'demo-search-204'; then exit 1;fi
echo 'SearXNG доступен локально. После сбоя восстановлен, журнал чист, файлы и сокеты закрыты.'
