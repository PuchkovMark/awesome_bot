# Общие фотографии, подмены поставщика и исходный заказ для проверок 234, 235, 239 и 240.
mock_service_wording
# На время проверки подключаем собранные модули Пенька, оставляя прежний образ для возврата.
mkdir "$work/checked"
cp -a "$root/dist" "$work/checked/"
chmod -R a+rX "$work/checked"
printf 'OPENAI_API_KEY=FAKE_IMAGE_234\n' >>"$work/keys/penek"
(cd "$root"; node --input-type=module - "$work/checked/frame.jpg" <<'JS'
import sharp from 'sharp';
let x=42;
const data=Buffer.alloc(1024*1024*3);
for(let i=0;i<data.length;i++){
 x=(Math.imul(x,1664525)+1013904223)>>>0;
 data[i]=x>>>24;
}
const meta=await sharp(data,{raw:{width:1024,height:1024,channels:3}})
.jpeg({quality:100,chromaSubsampling:'4:4:4'}).toFile(process.argv[2]);
if(meta.size<=2*1024*1024||meta.size>5*1024*1024)throw Error('Размер исходного кадра');
JS
)
chmod 0444 "$work/checked/frame.jpg"
cat >>"$fixture/vk-provider.mjs" <<'JS'
Upload.prototype.messagePhoto=async({peer_id,source})=>{
 if(!Buffer.isBuffer(source.value)||source.value.length>2097152||source.value[0]!==255||source.value[1]!==216)
   throw Error('Фото не прошло проверку');
 appendFileSync('/tmp/vk-fixture/photo-sizes',peer_id+' '+source.value.length+'\n');
 if(existsSync('/tmp/vk-fixture/before-upload'))await pause(60000);
 return 'photo-42_322';
};
const realMake=APIRequest.prototype.make;
APIRequest.prototype.make=async function(){
 const result=await realMake.call(this);
 if(this.method==='messages.send'&&this.params.attachment==='photo-42_322'&&existsSync('/tmp/vk-fixture/after-send')){
   appendFileSync('/tmp/vk-fixture/sent','1');
   await pause(60000);
 }
 return result;
};
JS
cat >"$work/checked/wording.mjs" <<'JS'
import assert from 'node:assert/strict';
import {appendFileSync,readFileSync} from 'node:fs';
globalThis.fetch=async (url,init)=>{
 if(String(url)==='https://api.openai.com/v1/images/generations'){
   assert.equal(JSON.parse(init.body).size,'1024x1024');
   appendFileSync('/tmp/images-ordered','1');
   return Response.json({data:[{b64_json:readFileSync('/opt/test-frame.jpg','base64')}],usage:{input_tokens:21,output_tokens:622}});
 }
 assert.equal(String(url),'https://opencode.ai/inference/go/openai/v1/chat/completions');
 const data=JSON.parse(JSON.parse(init.body).messages.at(-1).content);
 let content='Сверимся!\n{{data}}';
 if(/Изображение подготовлено|фотография изменена/u.test(data.purpose)){
   appendFileSync('/tmp/caption-tries','1');
   content='Не получилось нарисовать.';
 }
 return Response.json({id:'lab',model:'test',usage:{prompt_tokens:100,completion_tokens:12},choices:[{finish_reason:'stop',message:{role:'assistant',content}}]});
};
JS
if [[ ${test_memes:-} == yes ]];then cat "$root/ops/stack/tests/meme-provider.mjs" >>"$work/checked/wording.mjs";fi
chmod 0444 "$work/checked/wording.mjs"
cp compose.yaml "$work/previous.json"
python3 - "$work" <<'PY'
from pathlib import Path
import sys,json
p=Path('compose.yaml')
cfg=json.loads(p.read_text())
assert cfg['name'].startswith('penek182-')
assert [k for k,v in cfg['services'].items() if v['environment'].get('BOT_BACKUP_SCHEDULE')=='internal']==['penek']
bot=cfg['services']['penek']
assert bot['network_mode']=='none'
root=Path(sys.argv[1])/'checked'
bot['environment']['VK_IMAGE_GENERATION_ENABLED']='1'
bot['volumes'].append(dict(type='bind',source=str(root/'frame.jpg'),target='/opt/test-frame.jpg',read_only=True))
for mount in bot['volumes']:
 if mount['target']=='/opt/persona-provider.mjs':
  mount['source']=str(root/'wording.mjs')
bot['volumes'].append(dict(type='bind',source=str(root/'dist'),target='/opt/awesome-bot-app/dist',read_only=True))
p.write_text(json.dumps(cfg))
PY
docker compose up -d --wait --wait-timeout 240
[[ $(docker compose ps -q gateway | wc -l) == 1 ]]
bot() { docker compose exec -T penek "$@"; }
sql() { bot sh -ec 'sqlite3 -readonly -cmd ".timeout 3000" "$DATABASE_PATH" "$1"' sh "$1"; }
eq_sql() { [[ $(sql "$1") == "$2" ]]; }
online() { docker compose exec -T gateway node dist/gateway/cli.js status | grep -q '"penek":true'; }
send_event() { node "$root/ops/gateway/tests/fixture.mjs" "$fixture" "$@"; }
count() { [[ $(grep -Fc "$1" "$fixture/answers.jsonl" || :) == "$2" ]]; }
stack_wait online
bot sh -c 'cat >/tmp/disclosure.json' <<'JSON'
{"provider":"OpenCode Go","profileNotice":"Только тестовые профили в этой беседе.","dataPolicy":"Только синтетические данные","storagePolicy":"Удаление после проверки","detailsText":"Тестовый провайдер","detailsUrl":"https://example.test/disclosure/1","ownerContact":"владелец стенда","change":"material"}
JSON
bot node dist/app/cli.js set-disclosure /tmp/disclosure.json
chat=2000000004
docker compose restart penek
stack_wait online
stack_wait eq_sql "SELECT instr(details_text,'OpenAI получает описание')>0 FROM disclosure_versions ORDER BY version DESC LIMIT 1" 1
send_event "$chat" 1 /status
stack_wait eq_sql "SELECT count(*) FROM chat_connections WHERE chat_id='vk:$chat'" 1
if ! eq_sql "SELECT state FROM chat_connections WHERE chat_id='vk:$chat'" active; then
 bot node dist/app/cli.js resolve-chat "vk:$chat" --new
fi
stack_wait eq_sql "SELECT count(*) FROM disclosure_publications WHERE chat_id='vk:$chat' AND state='delivered' AND kind='introduction'" 1
stack_wait eq_sql "SELECT count(*) FROM chat_connections WHERE chat_id='vk:$chat' AND state='active' AND creator_id='vk:73' AND creator_applied=1" 1
sleep 2
idle="SELECT count(*) FROM queue_jobs WHERE state IN ('queued','running')"
uploads() { [[ -s "$fixture/photo-sizes" && $(wc -l <"$fixture/photo-sizes") == "$1" ]]; }
orders() { [[ $(bot sh -c 'wc -c </tmp/images-ordered') == "$1" ]]; }
docker compose stop cabinet
send_event "$chat" 2 '[club42|Пенёк] /нарисуй маяк'
stack_wait count '"attachment":"photo-42_322"' 1
stack_wait eq_sql "$idle" 0
orders 1
uploads 1
echo 'Беседа получила одно фото без подписи.'
