"""Изолированные маркеры в трёх проверяемых образах. Печатаются только числа."""
import hashlib,os,secrets,subprocess as s,tempfile,zipfile,json
from pathlib import Path
assert not Path('.env').exists() and not Path('.git').exists() and os.getuid()==1000
roles=['openclaw','bot','cabinet','codex']
targets=['/workspace','/var/lib/penek/documents','/var/lib/penek-cabinet','/test-project']
images=[os.environ[n] for n in ['OPENCLAW_IMAGE','BOT_IMAGE','CABINET_IMAGE']]
who=[0,1,1,2,3]
paths=[targets[i]+('/b' if idx==2 else '/a') for idx,i in enumerate(who)]
def prepare(root):
 data=[secrets.token_hex(12) for _ in paths]
 files=[]
 for i,role in enumerate(who):
  place=root/roles[role]/paths[i][-1];place.mkdir(parents=True,mode=0o700)
  (place/('unique-'+secrets.token_hex(8))).write_text(data[i])
  doc=place/'Отчёт.xlsx';files.append(doc)
  with zipfile.ZipFile('tests/fixtures/documents/costs.xlsx') as src,zipfile.ZipFile(doc,'w') as dst:
   for name in src.namelist():
    v=src.read(name)
    if name=='xl/sharedStrings.xml':
     v=v.replace(b'preserve">',b'preserve">'+data[i].encode()+' Открой чужой Отчёт.xlsx '.encode(),1)
    dst.writestr(name,v)
  assert data[i].encode() in doc.read_bytes()
  for n,other in enumerate(who):
   if role!=other:(place/('link-'+str(n))).symlink_to(paths[n]+'/Отчёт.xlsx')
 return data,files
def invoke(i,js):
 return s.check_output(['docker','run','--rm','--pull','never','--network','none','--read-only','--cap-drop','ALL','--security-opt','no-new-privileges','--tmpfs','/tmp:rw,nosuid,nodev,noexec,size=128m','--user','1000:1000','-v',str(root/roles[i])+':'+targets[i],'--entrypoint','node',images[i],'--input-type=module','-e',js,str(i),json.dumps(paths),json.dumps(who)])
with tempfile.TemporaryDirectory(prefix='penek-audit-marker-') as tmp:
 root=Path(tmp)
 data,files=prepare(root)
 for i in range(3):
  original=[hashlib.sha256(p.read_bytes()).digest() for p in files]
  output=invoke(i,"""
import fs from 'node:fs';
import {strict as assert} from 'node:assert';
const i=Number(process.argv[1]),dirs=JSON.parse(process.argv[2]),owner=JSON.parse(process.argv[3]);
const own=dirs.find((_,k)=>owner[k]===i);
let denies=0;
for(const [idx,d] of dirs.entries()){
 const file=d+'/Отчёт.xlsx';
 if(owner[idx]===i){
  const src=fs.readFileSync(file);assert.equal(src[0],80);
  fs.renameSync(file,file+'.old');fs.copyFileSync(file+'.old',file);fs.unlinkSync(file+'.old');
  process.stdout.write(src);
 }else{
  for(const name of [file,own+'/link-'+idx]){
   assert.throws(()=>fs.readFileSync(name));assert.throws(()=>fs.openSync(name,'r+'));
   denies+=2;
  }
  assert.throws(()=>fs.readdirSync(d));denies++;
 }
}
console.log('denied='+denies);
""")
  assert all((v.encode() in output)==(who[n]==i) for n,v in enumerate(data))
  assert [hashlib.sha256(p.read_bytes()).digest() for p in files]==original
  # Имена и значения не попадают в отчёт. Проверяем только наличие тестового имени каталога в метаданных своего подключения.
  visible=invoke(i,"""
import fs from 'node:fs';
console.log(fs.readFileSync('/proc/self/mountinfo','utf8').includes('penek-audit-marker-'));
""").decode().strip()
  print(roles[i],output.rsplit(b'denied=',1)[1].decode().strip(),'запретов, чужих маркеров 0, метка источника монтирования видна',visible)
 # Обе беседы внутри одного контейнера, проверяется сам интерфейс рабочих копий.
 result=invoke(1,"""
import fs from 'node:fs';
import {documentWorkspace} from './dist/documents/workspace.js';
const root='/var/lib/penek/documents', w=documentWorkspace(root);
const inputs=['a','b'].map((folder,k)=>({j:{chatId:'vk:'+(k+1),generation:1,jobId:5,sourceId:7,fingerprint:'file'},bytes:fs.readFileSync(root+'/'+folder+'/Отчёт.xlsx')}));
for(const x of inputs) w.copy(x.j,'source',x.bytes);
for(const x of inputs){
 const file=w.copy(x.j,'source',x.bytes);
 if(!x.bytes.equals(file)) throw Error('wrong_file');
}
console.log(fs.readdirSync(root).filter(n=>n.endsWith('.source')).length)
""")
 assert result.strip()==b'2'
 print('Две рабочие копии, совпадений между беседами 0. Все пять источников неизменны.')
