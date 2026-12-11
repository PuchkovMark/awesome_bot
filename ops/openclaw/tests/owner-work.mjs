import assert from 'node:assert/strict';
import {workPool,ownerDatabase} from '/app/awesome-owner-work/database.mjs';
import {reviewedCatalog} from '/app/awesome-owner-work/catalog.mjs';
import {rpc} from '/app/awesome-owner-work/http.mjs';
if(!/^owner_check_[a-f0-9]+$/u.test(process.env.OWNER_DB_NAME??''))throw Error('test_database_required');
const pool=workPool(),catalog=reviewedCatalog();
const runner=(op,d,a)=>rpc({socketPath:'/run/awesome-owner-runner/runner.sock'},'/v1/call',{operation:op,...a,fingerprint:d.fingerprint});
const db=ownerDatabase(pool,catalog,runner);
async function decide(id,decision) {
  const {card}=await db.operator('operator_next',{});
  assert.equal(card.requestId,id);
  const fields={requestId:id,ticket:card.ticket};
  await assert.rejects(db.operator('operator_decide',{...fields,decision}));
  await db.operator('operator_shown',fields);
  const result=await db.operator('operator_decide',{...fields,decision});
  assert.deepEqual(await db.operator('operator_decide',{...fields,decision}),result);
  return result;
}
try {
  if(process.argv.includes('--restored')){
    assert.deepEqual((await db.call('work_rows',{table:'расходы'})).map(r=>r.статья),['бумага']);
    assert.equal((await db.call('mcp_catalog',{}))[0].connected,true);
    const result=await db.call('mcp_call',{server:'utc-clock',tool:'utc_now',arguments:{}});
    assert.match(result.content[0].text,/^\d{4}-/u);console.log('Восстановлены запись, версия, права и ответ проверенного MCP.');
  }else{
    const create={action:'create_table',table:'расходы',columns:{статья:'text',сумма:'number'}};
    const propose=(requestId,change)=>db.call('work_propose',{requestId,change});
    assert.deepEqual(await db.call('work_tables',{}),[]);
    assert.equal((await propose('refuse',create)).state,'pending');
    assert.equal((await decide('refuse','cancel')).state,'cancelled');
    assert.deepEqual(await db.call('work_tables',{}),[]);
    await propose('create',create);
    assert.equal((await decide('create','once')).state,'applied');
    assert.equal((await propose('create',create)).state,'applied');
    await assert.rejects(propose('create',{...create,table:'другая'}));
    await propose('alter',{action:'add_columns',table:'расходы',columns:{дата:'date'}});
    assert.equal((await decide('alter','once')).state,'applied');
    assert.deepEqual((await db.call('work_schema',{table:'расходы'})).map(c=>c.name),['id','статья','сумма','дата']);
    const insert={action:'insert',table:'расходы',values:{статья:'бумага',сумма:15}};
    await propose('insert',insert);assert.equal((await decide('insert','once')).state,'applied');
    await propose('change',{action:'update',table:'расходы',id:1,values:{сумма:22}});
    assert.equal((await decide('change','once')).state,'applied');
    await propose('old',{action:'delete',table:'расходы',id:1});
    await pool.query('UPDATE work.расходы SET сумма=23 WHERE id=1');
    assert.equal((await decide('old','once')).state,'stale');
    assert.equal((await db.call('work_rows',{table:'расходы'}))[0].сумма,'23');
    await propose('second',insert);await decide('second','once');
    await propose('remove',{action:'delete',table:'расходы',id:2});
    assert.equal((await decide('remove','once')).state,'applied');
    await assert.rejects(db.call('mcp_tools',{server:'utc-clock'}));
    await db.call('mcp_connect',{requestId:'no',server:'utc-clock'});
    const {card}=await db.operator('operator_next',{});assert.equal(JSON.parse(card.consequences).sha256,catalog.get('utc-clock').sha256);
    assert.equal((await decide('no','cancel')).state,'cancelled');
    await assert.rejects(db.call('mcp_call',{server:'utc-clock',tool:'utc_now',arguments:{}}));
    await db.call('mcp_connect',{requestId:'yes',server:'utc-clock'});
    assert.equal((await decide('yes','once')).state,'applied');
    const tools=await db.call('mcp_tools',{server:'utc-clock'});assert.deepEqual(tools.map(t=>t.name),['utc_now']);
    await assert.rejects(db.call('mcp_call',{server:'utc-clock',tool:'another',arguments:{}}));
    assert.match((await db.call('mcp_call',{server:'utc-clock',tool:'utc_now',arguments:{}})).content[0].text,/^\d{4}-/u);
    const changed=new Map(catalog);changed.set('utc-clock',{...catalog.get('utc-clock'),fingerprint:'another_revision'});
    assert.equal((await ownerDatabase(pool,changed,runner).call('mcp_catalog',{}))[0].connected,false);
    console.log('Подтверждение и отказ, схема, строки, повтор, устаревание и подключение реального stdio MCP проверены.');
  }
}finally{await pool.end();}
