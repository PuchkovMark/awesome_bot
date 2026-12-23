import {
  bindPrivateWork,
  inPrivateScope,
  installPrivateContextScope,
} from '../src/storage/private-context-scope';
import { activityLimits } from '../src/storage/chat-activity-limits';
import type { ConnectionScope } from '../src/contracts/index';
import Database from 'better-sqlite3';
import { test, expect } from 'vitest';
import { migrate, verifyMigrationHistory } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import {
  readActivity,
  beginToolActivity,
  finishToolActivity,
  mediaActivity,
  recordDelivery,
  pruneActivity,
  activityLifetime,
} from '../src/storage/tool-activity';

function seeded() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys=ON');
  migrate(db, migrations.slice(0, 129));
  db.exec(`INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('test:room',1,0,'active');
 INSERT INTO chats(chat_id,enabled,created_at,response_mode,timezone) VALUES('test:room',1,1,'normal','UTC');
 INSERT INTO chat_restrictions(revision,chat_id,generation,user_id,kind,started_at,outcome) VALUES('mute','test:room',1,'test:42','mute',1,'confirmed');
 INSERT INTO restriction_attempts VALUES('mute','stamp');
 INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES ('test:room','22','test:42','Тёма','user','секрет',500);
 INSERT INTO queue_jobs(id,chat_id,generation,message_id,received_at,expires_at,state,outcome) VALUES (1,'test:room',1,1,500,9000,'terminal','completed');
 INSERT INTO response_traces(job_id,chat_id,generation,message_id,started_at,finished_at,expires_at,outcome,payload) VALUES(1,'test:room',1,1,501,900,999999999,'completed','{}')`);
  migrate(db);
  return db;
}
test('129 → 130, сохранение мута, перезапуск, истечение семи суток и каскад', () => {
  const db = seeded();
  try {
    expect(verifyMigrationHistory(db, migrations)).toBe(migrations.at(-1)!.version);
    expect(db.prepare('SELECT count(*) FROM restriction_attempts').pluck().get()).toBe(1);
    const id = beginToolActivity(db, 1, 'main', 'delegate', 502);
    beginToolActivity(db, 1, 'helper', 'calculate', 503);
    finishToolActivity(db, 1, id, 'success');
    finishToolActivity(db, 1, id, 'failed');
    mediaActivity(
      db,
      1,
      { operation: 'image_attempt', outcome: 'started', source: 'answer' },
      504,
      true,
    );
    const restored = new Database(db.serialize());
    try {
      restored.pragma('foreign_keys=ON');
      migrate(restored);
      const rows = restored
        .prepare('SELECT actor,operation,outcome,source FROM tool_activity ORDER BY id')
        .all();
      expect(rows).toMatchObject([
        { actor: 'main', outcome: 'success' },
        { actor: 'helper', outcome: 'started' },
        { source: 'edit' },
      ]);
      expect(pruneActivity(restored, 502 + activityLifetime)).toBe(1);
      expect(restored.prepare('SELECT count(*) FROM tool_activity').pluck().get()).toBe(2);
      restored.exec('DELETE FROM messages');
      expect(restored.prepare('SELECT count(*) FROM tool_activity').pluck().get()).toBe(0);
      expect(restored.pragma('foreign_key_check')).toEqual([]);
    } finally {
      restored.close();
    }
  } finally {
    db.close();
  }
});

const scope = { chatId: 'test:room', generation: 1 } as unknown as ConnectionScope;
const query = { view: 'summary', kind: 'all', offset: 0, from: 500, through: 990 } as const;
test('один заказ, два помощника, три чтения, два раунда поиска и три обращения к сервисам', () => {
  const db = seeded();
  try {
    db.exec('UPDATE tool_activity_start SET started_at=1');
    for (const actor of ['main', 'main', 'helper', 'helper', 'helper'] as const) {
      const id = beginToolActivity(
        db,
        1,
        actor,
        actor === 'main' ? 'delegate' : 'history_read',
        600,
      );
      finishToolActivity(db, 1, id, 'success');
    }
    for (const operation of ['search', 'serper', 'tavily', 'page', 'search', 'serper'] as const)
      mediaActivity(db, 1, { operation, outcome: operation === 'search' ? 'started' : 'ok' }, 601);
    const read = (arg: Parameters<typeof readActivity>[4] = query) =>
      readActivity(db, scope, true, 2, arg, 991);
    const all = read();
    expect(all.data).toMatchObject({ requests: 1, calls: 5 });
    expect(all.data.totals).toEqual(
      expect.arrayContaining([
        ['main/delegate/success', 2],
        ['helper/history_read/success', 3],
        ['media/search/started', 2],
        ['media/serper/ok', 2],
        ['media/tavily/ok', 1],
      ]),
    );
    expect(read({ ...query, user: 'test:43' }).data).toMatchObject({ requests: 0, calls: 0 });
    expect(read({ ...query, reply: '22' }).data).toMatchObject({ requests: 1, calls: 5 });
    expect(read({ ...query, reply: '222' }).data).toMatchObject({ requests: 0, calls: 0 });
    const page = read({ ...query, view: 'events' });
    expect(page.data.next).toBe(8);
    expect(page.subjects).toEqual(['test:42']);
    expect(JSON.stringify(page.data)).not.toMatch(/секрет|test:42/);
    expect(read({ ...query, view: 'events', offset: 8 }).data.events).toHaveLength(3);
    expect(readActivity(db, scope, true, 1, query, 991).data.calls).toBe(0);
    expect(readActivity(db, { ...scope, generation: 2 }, true, 2, query, 991).data.calls).toBe(0);
    expect(
      readActivity(db, { ...scope, chatId: 'test:other' }, true, 2, query, 991).data.totals,
    ).toEqual([]);
    db.exec("UPDATE queue_jobs SET group_reply_assessment='initiative'");
    expect(read().data.requests).toBe(0);
    expect(read({ ...query, view: 'events' }).subjects).toHaveLength(0);
    expect(readActivity(db, scope, true, 2, query, activityLifetime + 992).data).toMatchObject({
      partial: true,
      from: null,
    });
  } finally {
    db.close();
  }
});
test('квоты автора, группы, временные резервы, исключение документов и UTC исследования', () => {
  const db = seeded();
  try {
    const now = 2 * 86400000 + 100;
    const view = () => activityLimits(db, scope, 'test:42', true, now, 400);
    const quota = db.prepare(
      "INSERT INTO image_generation_attempts(chat_id,generation,user_id,ordinal,held_at,attempted_at,state) VALUES ('test:room',1,?,?,?,?,'attempted')",
    );
    for (let i = 0; i < 30; i++)
      quota.run(i < 10 ? 'test:42' : 'test:56', i, now - 500 + i, now - 500 + i);
    db.prepare(
      "INSERT INTO document_processing_quota(job_id,chat_id,generation,user_id,held_until) VALUES(1,'test:room',1,'test:42',?)",
    ).run(now + 500);
    db.prepare(
      'INSERT INTO search_research_charges(generation,attempted_at,reserved,spent,settled_at) VALUES(1,?,110,NULL,NULL),(1,?,110,30,?),(1,?,110,5,?)',
    ).run(now - 900, now - 900, now - 900, now, now);
    const result = view();
    expect(result.images).toMatchObject({
      available: 0,
      author: { used: 10 },
      chat: { used: 30 },
      oneAvailableAt: new Date(now + 86400000 - 500).toISOString(),
    });
    expect(result.documents).toMatchObject({ available: 9, chat: { remaining: 29 } });
    expect(result.research).toMatchObject({ used: 115, remaining: 285 });
    expect(result.search.dailyRequestLimit).toBeNull();
    db.exec("INSERT INTO document_quota_exceptions VALUES('test:room',1)");
    expect(view().documents).toEqual({ dailyQuota: false });
    expect(activityLimits(db, scope, 'test:42', true, now + 86400000).images.available).toBe(10);
    expect(db.prepare('SELECT count(*) FROM image_generation_attempts').pluck().get()).toBe(30);
  } finally {
    db.close();
  }
});

test('два тёзки, правка, неясный результат, потеря квитанции и повтор доставки', () => {
  const db = seeded();
  try {
    db.exec(`UPDATE tool_activity_start SET started_at=1;
    INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES ('test:room','23','test:43','Тёма','user','не публиковать',550);
    INSERT INTO queue_jobs(id,chat_id,generation,message_id,received_at,expires_at,state,outcome) VALUES (2,'test:room',1,2,550,9000,'terminal','completed');
    INSERT INTO response_traces(job_id,chat_id,generation,message_id,started_at,finished_at,expires_at,outcome,payload) VALUES(2,'test:room',1,2,551,910,999999999,'completed','{}')`);
    for (const job of [1, 2]) {
      mediaActivity(db, job, { operation: 'image_order', outcome: 'ok' }, 599 + job);
      mediaActivity(
        db,
        job,
        { operation: 'image_attempt', outcome: 'started' },
        610 + job,
        job === 1,
      );
      mediaActivity(
        db,
        job,
        { operation: 'image_result', outcome: job === 1 ? 'unknown' : 'ready' },
        620 + job,
      );
    }
    const images = { ...query, kind: 'images' } as const;
    const read = () => readActivity(db, scope, true, 3, images, 991).data;
    recordDelivery(db, 2, 'delivered_photo', 'generated', 'unknown', 701);
    expect(read().totals).toContainEqual(['media/delivered_photo/generated/unknown', 1]);
    recordDelivery(db, 2, 'delivered_photo', 'generated', 'ok', 702);
    recordDelivery(db, 2, 'delivered_photo', 'generated', 'ok', 703);
    expect(read()).toMatchObject({ requests: 2, calls: 0 });
    expect(read().totals).toEqual(
      expect.arrayContaining([
        ['media/image_attempt/edit/started', 1],
        ['media/image_result/unknown', 1],
        ['media/image_result/ready', 1],
        ['media/delivered_photo/generated/ok', 1],
      ]),
    );
    expect(JSON.stringify(read())).not.toContain('generated/unknown');
    const people = readActivity(db, scope, true, 3, { ...images, view: 'events' }, 991);
    expect(people.data.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ number: '42', name: 'Тёма' }),
        expect.objectContaining({ number: '43', name: 'Тёма' }),
      ]),
    );
    expect(JSON.stringify(people)).not.toMatch(/секрет|не публиковать/u);
    expect(
      readActivity(db, scope, true, 3, { ...images, user: 'test:43' }, 991).data.requests,
    ).toBe(1);
    db.exec('DELETE FROM messages WHERE id=2');
    expect(read().requests).toBe(1);
    expect(JSON.stringify(read())).not.toContain('delivered_photo');
  } finally {
    db.close();
  }
});
test('короткая диагностика и отдельные полные сутки UTC без имён', () => {
  const db = seeded();
  try {
    const day = 86400000;
    db.exec(`UPDATE tool_activity_start SET started_at=1;
    INSERT OR IGNORE INTO chat_metrics_collection VALUES('test:room',1,1);
    UPDATE chat_operation_collection SET started_at=1;
    INSERT INTO chat_operation_buckets VALUES('test:room',1,'day',86400000,'search','','started',4,0,0);`);
    const now = 4 * day;
    const earlier = { ...query, kind: 'search', from: day - 1000, through: day * 2 + 500 } as const;
    const report = readActivity(db, scope, true, 2, earlier, now, now, 1).data;
    expect(report).toMatchObject({
      from: null,
      partial: true,
      older: {
        from: new Date(day).toISOString(),
        until: new Date(day * 2).toISOString(),
        totals: [['search/started', 4]],
      },
    });
    expect(report.requests).toBeUndefined();
    for (const filter of [{ from: day + 1 }, { user: 'test:42' as const }, { reply: '22' }])
      expect(
        readActivity(db, scope, true, 2, { ...earlier, ...filter }, now, now, 1).data.older,
      ).toBeUndefined();
    expect(readActivity(db, scope, false, 2, earlier, now, now, 1).data.older).toBeUndefined();
  } finally {
    db.close();
  }
});

test('тот же автор в двух группах и двух личных контекстах видит только события выбранной области', () => {
  const db = seeded();
  try {
    installPrivateContextScope(db);
    db.exec(`UPDATE tool_activity_start SET started_at=1;
     INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('test:other',2,0,'active'),('test:42',3,0,'active');
     INSERT INTO chats(chat_id,enabled,created_at,response_mode,timezone) VALUES ('test:other',1,1,'normal','UTC'),('test:42',1,1,'normal','UTC');
     INSERT INTO private_context_heads(chat_id,generation,active,highest) VALUES('test:42',3,1,2);
     INSERT INTO private_contexts(chat_id,generation,number,title,created_at) VALUES('test:42',3,1,'Один',1),('test:42',3,2,'Два',1);`);
    const other: ConnectionScope = { ...scope, chatId: 'test:other', generation: 2 };
    const personal: ConnectionScope = { ...scope, chatId: 'test:42', generation: 3 };
    const insert = (id: number, origin: ConnectionScope, op: string) => {
      const { chatId, generation } = origin;
      db.prepare(
        "INSERT INTO messages(id,chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES (?,?,?,'test:42','Тёма','user','закрытый текст',500)",
      ).run(id, chatId, String(20 + id));
      db.prepare(
        "INSERT INTO queue_jobs(id,chat_id,generation,message_id,received_at,expires_at,state,outcome) VALUES (?,?,?,?,500,9000,'terminal','completed')",
      ).run(id, chatId, generation, id);
      db.prepare(
        "INSERT INTO response_traces(job_id,chat_id,generation,message_id,started_at,finished_at,expires_at,outcome,payload) VALUES(?,?,?,?,501,900,999999999,'completed','{}')",
      ).run(id, chatId, generation, id);
      finishToolActivity(db, id, beginToolActivity(db, id, 'main', op, 600), 'success');
    };
    finishToolActivity(db, 1, beginToolActivity(db, 1, 'main', 'get_weather', 600), 'success');
    insert(2, other, 'product_search');
    insert(3, personal, 'list_my_reminders');
    insert(4, personal, 'create_file');
    db.exec("INSERT INTO private_context_messages VALUES(3,'test:42',3,1),(4,'test:42',3,2)");
    const names = (target: ConnectionScope) =>
      inPrivateScope(
        db,
        target,
        () => readActivity(db, target, target.generation !== 3, 8, query, 900).data.totals,
      );
    expect(names(scope)).toEqual([['main/get_weather/success', 1]]);
    expect(names(other)).toEqual([['main/product_search/success', 1]]);
    bindPrivateWork(db, personal, 3);
    expect(names(personal)).toEqual([['main/list_my_reminders/success', 1]]);
    db.exec('UPDATE private_context_heads SET active=2');
    expect(names(personal)).toEqual([['main/list_my_reminders/success', 1]]);
    const next = { ...personal };
    bindPrivateWork(db, next, 4);
    expect(names(next)).toEqual([['main/create_file/success', 1]]);
    db.exec("DELETE FROM private_contexts WHERE chat_id='test:42' AND number=1");
    expect(names(personal)).toEqual([]);
    expect(names(scope)).toEqual([['main/get_weather/success', 1]]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
