#!/usr/bin/env bash
# Запросы в публичную сеть только с искусственным описанием, без VK и авторизации.
set -euo pipefail
if [[ $# != 1 || $1 != --public ]]; then
  echo "Внешняя проверка отключена. Для запроса по четырём площадкам нужен флаг --public." >&2
  exit 2
fi
docker run --rm --pull never -i --cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp:rw,nosuid,nodev,noexec,size=128m,mode=1777 --memory=352m --pids-limit 96 -u 1000:1000 --entrypoint sh awesome-bot:183-lab -es <<'SH'
dir=$(mktemp -d /tmp/penek-search-XXXXXX)
(cd "$dir"; exec /usr/local/bin/penek-search)  &
pid=$!
trap 'kill -TERM "$pid" || true' EXIT
node --input-type=module <<'JS'
import {setTimeout} from 'node:timers/promises';
const base='http://127.0.0.1:8888/';
for(let i=0;i<6;i++){
 if(await fetch(base+'healthz',{signal:AbortSignal.timeout(3000)}).then(r=>r.ok).catch(()=>false))break;
 await setTimeout(1000);
}
for (const site of ['ozon.ru','wildberries.ru','market.yandex.ru','avito.ru']){
 const body=new URLSearchParams({q:'site:'+site+' Samsung Galaxy A56 8/256',format:'json',language:'ru-RU',pageno:'1'});
 const r=await fetch(base+'search',{method:'POST',body,signal:AbortSignal.timeout(11000)});
 const j=await r.json();
 const relevant=j.results.filter(x=>[site,'www.'+site].includes(new URL(x.url).hostname));
 console.log(JSON.stringify({site,http:r.status,total:j.results.length,domain:relevant.length,engines:[...new Set(relevant.map(i=>i.engine))],failed:j.unresponsive_engines?.map(([name])=>name)}));
}
const {webSearch}=await import('./dist/web-search/search.js');
const {searxng}=await import('./dist/web-search/marketplaces/searxng.js');
const {publicResources}=await import('./dist/web-search/public-resource.js');
const {marketplaces}=await import('./dist/web-search/types.js');
for(const marketplace of marketplaces) {
 const counts={};
 const read=publicResources();
 const session=webSearch({market:searxng(),read:async (url,...args)=>{
   const resp=await read(url,...args); const key=new URL(url).hostname+' '+resp.kind;
   counts[key]=(counts[key]||0)+1; return resp;
 }})(AbortSignal.timeout(15000),()=>true);
 const result=await session.search({kind:'product',query:'Samsung Galaxy A56 8/256',marketplace});
 const product=result.round?.product; const found=result.round?.found??[];
 console.log(JSON.stringify({marketplace,status:result.status,states:product?.pages.map(x=>x.state),candidates:product?.candidates.length,mentions:product?.mentions.length,found:found.length,price:found.filter(x=>x.offer?.price).length,reads:counts}));
}
JS
SH
