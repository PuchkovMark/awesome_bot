import Database from 'better-sqlite3';
import { expect, test } from 'vitest';
import { openConnection } from '../src/storage/connection';
import { migrate, verifyMigrationHistory } from '../src/storage/migrate';
import { migrations } from '../src/storage/migrations/index';
import { storageFixture } from './helpers/storage-fixture';

const insert =
  "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES ('vk:1','1','vk:2','Имя','user','старый',0)";

test('версия 154 сохраняет прежние допуски анкеты и все ссылки на факты при повторном открытии', () => {
  const files = storageFixture();
  let db = new Database(files.path);
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 153));
    db.exec(`
      INSERT INTO chat_connections(chat_id,generation,revision,state)
        VALUES('vk:2000000043',1,0,'active'),('vk:41',2,0,'active');
      INSERT INTO chats(chat_id,enabled,response_mode,created_at,timezone)
        SELECT chat_id,1,'normal',0,'UTC' FROM chat_connections;
      INSERT INTO chat_participants(chat_id,user_id,role,status,last_seen_at)
        VALUES('vk:2000000043','vk:41','member','present',1),
          ('vk:2000000043','vk:2000000043','member','present',1),('vk:41','vk:41','member','present',1);
      INSERT INTO participant_profiles(chat_id,user_id,created_at,updated_at)
        SELECT chat_id,user_id,0,1 FROM chat_participants;
      INSERT INTO profile_facts(id,chat_id,user_id,field_key,value,source_kind,source_user_id,
        reliability,visibility,created_at,updated_at,generation,source_at,event_key,questionnaire_public_attempt)
      VALUES
        (11,'vk:2000000043','vk:41','questionnaire:a','Го','self','vk:41','confirmed','chat',1,1,1,1,'questionnaire:a','a'),
        (13,'vk:2000000043','vk:41','questionnaire:b','Скрыто','self','vk:41','confirmed','bot',1,1,1,1,'questionnaire:b',NULL),
        (15,'vk:41','vk:41','questionnaire:c','Личное','self','vk:41','confirmed','bot',1,1,2,1,'questionnaire:c',NULL),
        (17,'vk:2000000043','vk:2000000043','questionnaire:d','Прежнее','self','vk:2000000043','confirmed','chat',1,1,1,1,'questionnaire:d',NULL);
      INSERT INTO profile_command_lists VALUES(1,'vk:41',2,'vk:2000000043',1,1);
      INSERT INTO profile_command_positions VALUES(1,1,11,13,'bot');
      INSERT INTO profile_fact_rejections VALUES(13,2);
      INSERT INTO questionnaire_progress(chat_id,generation,user_id,attempt,presentation,template,state)
        VALUES('vk:2000000043',1,'vk:41','a','shown','{}','completed');
      INSERT INTO questionnaire_answer_facts VALUES('vk:2000000043',1,'vk:41','a','old',1,1,'Хобби','questionnaire:a',11);
      INSERT INTO submitted_questionnaire_fields VALUES(13);
      INSERT INTO legacy_member_fields VALUES(15);
    `);
    const access = "UPDATE profile_facts SET questionnaire_public_attempt='d' WHERE id=17";
    expect(() => db.exec(access)).toThrow(/CHECK/);
    const contents = () => ({
      history: db
        .prepare('SELECT * FROM schema_migrations WHERE version<=153 ORDER BY version')
        .all(),
      objects: db
        .prepare("SELECT name FROM sqlite_schema WHERE type IN ('trigger','index') ORDER BY name")
        .all(),
      facts: db.prepare('SELECT * FROM profile_facts ORDER BY id').all(),
      positions: db.prepare('SELECT * FROM profile_command_positions').all(),
      rejected: db.prepare('SELECT * FROM profile_fact_rejections').all(),
      answers: db.prepare('SELECT * FROM questionnaire_answer_facts').all(),
      submitted: db.prepare('SELECT * FROM submitted_questionnaire_fields').all(),
      legacy: db.prepare('SELECT * FROM legacy_member_fields').all(),
    });
    const before = contents();
    const through154 = migrations.slice(0, 154);
    for (let i = 0; i < 2; i++) {
      db.close();
      db = new Database(files.path);
      db.pragma('foreign_keys=ON');
      migrate(db, through154);
      expect(verifyMigrationHistory(db, through154)).toBe(154);
      expect(contents()).toEqual(before);
      expect(db.pragma('integrity_check', { simple: true })).toBe('ok');
      expect(db.pragma('foreign_key_check')).toEqual([]);
    }
    migrate(db);
    expect(verifyMigrationHistory(db, migrations)).toBe(migrations.length);
    expect(contents()).toMatchObject({
      ...before,
      objects: expect.arrayContaining(before.objects),
    });
    db.exec(access);
    for (const change of [
      "field_key='name'",
      "source_kind='admin'",
      "change_kind='visibility'",
      "visibility='bot'",
    ])
      expect(() => db.exec('UPDATE profile_facts SET ' + change + ' WHERE id=17')).toThrow(/CHECK/);
  } finally {
    if (db.open) db.close();
    files.cleanup();
  }
});

test.each([
  'общая база',
  'напоминания 80',
  'напоминания 81',
  'документы 80',
  'документы 81',
  'документы 82',
])('слияние историй SQLite сохраняет вложение и квитанцию, исходная схема — %s', (history) => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 79));
    db.exec(insert);
    db.exec(`
      INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:1',1,0,'active');
      INSERT INTO queue_jobs(id,chat_id,generation,message_id,received_at,expires_at,state)
        VALUES (1,'vk:1',1,1,0,1000,'queued');
      INSERT INTO document_requests(job_id,source_id,fingerprint,result_text,filename,result_bytes,send_id,attachment,attempted_at,receipt,expires_at)
        VALUES (1,1,'source','Готов конспект.','summary.txt',x'3132',5,'doc-9_10',3,'11',1000);
    `);
    if (history.startsWith('документы')) {
      const version = Number(history.slice(-2));
      const branch = migrations
        .slice(81, version + 2)
        .map((m) => ({ ...m, version: m.version - 2 }));
      migrate(db, [...migrations.slice(0, 79), ...branch]);
      expect(verifyMigrationHistory(db, migrations)).toBe(version);
    } else if (history.startsWith('напоминания')) {
      migrate(db, migrations.slice(0, Number(history.slice(-2))));
      db.exec(
        "INSERT INTO group_reminders(chat_id,generation,author_id,origin_at,origin_event,state,send_id,text) VALUES ('vk:1',1,'vk:2',0,'event','draft',1,'встреча')",
      );
    }
    migrate(db);
    migrate(db);
    expect(verifyMigrationHistory(db, migrations)).toBe(migrations.length);
    expect(db.prepare('SELECT text FROM group_reminders').pluck().all()).toEqual(
      history.startsWith('напоминания') ? ['встреча'] : [],
    );
    expect(db.pragma('foreign_key_check')).toEqual([]);
    expect(db.prepare('SELECT * FROM document_request_files').get()).toEqual({
      job_id: 1,
      ordinal: 0,
      filename: 'summary.txt',
      bytes: Buffer.from('12'),
      attachment: 'doc-9_10',
    });
    expect(db.prepare('SELECT send_id,attempted_at,receipt FROM document_requests').get()).toEqual({
      send_id: 5,
      attempted_at: 3,
      receipt: '11',
    });
    db.prepare('DELETE FROM document_requests').run();
    expect(db.prepare('SELECT * FROM document_request_files').all()).toEqual([]);
  } finally {
    db.close();
  }
});

test('миграция 73 сохраняет старый счётчик и оставляет тип старых вложений неизвестным', () => {
  const db = new Database(':memory:');
  try {
    migrate(db, migrations.slice(0, 72));
    db.exec(
      insert +
        '; UPDATE messages SET attachment_count=1; ' +
        insert.replace("'1','vk:2'", "'2','vk:2'"),
    );
    migrate(db);
    expect(db.prepare('SELECT attachment_count FROM messages ORDER BY id').pluck().all()).toEqual([
      1,
      null,
    ]);
    expect(db.prepare('SELECT * FROM message_photos').all()).toEqual([]);
    expect(db.prepare('SELECT * FROM message_voice_recordings').all()).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

test.each([58, 59])(
  'миграция 60 сохраняет старое задание схемы %s и не считает готовую часть отказом',
  (version) => {
    const db = new Database(':memory:');
    try {
      db.pragma('foreign_keys=ON');
      migrate(db, migrations.slice(0, version));
      db.exec(`INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:41',1,0,'active');
      INSERT INTO personal_reminders(id,chat_id,generation,origin_at,text,due_at,timezone,next_at,state)
        VALUES (12,'vk:41',1,0,'взять билет',60000,'UTC',60000,'pending');
      INSERT INTO personal_reminder_inputs VALUES ('vk:41',1,'5','vk:41',1,12);
      INSERT INTO personal_reminder_parts(reminder_id,stage,part,send_id,text)
        VALUES (12,'confirmation',0,8,'Назначено');`);
      const history = db.prepare('SELECT * FROM schema_migrations WHERE version<=?');
      const previous = history.all(version);
      migrate(db);
      expect(history.all(version)).toEqual(previous);
      expect(
        db.prepare('SELECT id,due_at,text,schedule_key,hint_claimed FROM personal_reminders').get(),
      ).toEqual({
        id: 12,
        due_at: 60000,
        text: 'взять билет',
        schedule_key: null,
        hint_claimed: 0,
      });
      expect(
        db.prepare('SELECT send_id,state,definite_failure FROM personal_reminder_parts').get(),
      ).toEqual({
        send_id: 8,
        state: 'ready',
        definite_failure: 0,
      });
      expect(
        db.prepare('SELECT reminder_id,repeated_request FROM personal_reminder_inputs').get(),
      ).toEqual({
        reminder_id: 12,
        repeated_request: 0,
      });
      expect(db.pragma('foreign_key_check')).toEqual([]);
    } finally {
      db.close();
    }
  },
);

test('миграция 13 сохраняет поколения и связывает отметки с конкретным чатом и поколением', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 12));
    db.exec(
      "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:1',1,0,'active'),('vk:2',2,0,'uncertain')",
    );
    const history = db.prepare('SELECT * FROM schema_migrations').all();
    const connections = db
      .prepare(
        "SELECT *,NULL AS pause_reason,0 AS erased_author_number,state='active' AS established FROM chat_connections",
      )
      .all();
    migrate(db);
    expect(db.prepare('SELECT * FROM schema_migrations WHERE version<=12').all()).toEqual(history);
    expect(db.prepare('SELECT * FROM chat_connections').all()).toEqual(connections);
    const add = db.prepare('INSERT INTO connection_membership_signals VALUES (?,?,?)');
    add.run('vk:1', 1, '8');
    add.run('vk:2', 2, '8');
    expect(() => add.run('vk:1', 2, '9')).toThrow();
    db.prepare('DELETE FROM chat_connections WHERE chat_id=?').run('vk:1');
    expect(db.prepare('SELECT * FROM connection_membership_signals').all()).toEqual([
      { chat_id: 'vk:2', generation: 2, signal_key: '8' },
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

test('переход первой схемы ко второй, история и повторный запуск', () => {
  const fixture = storageFixture();
  let db = new Database(fixture.path);
  try {
    migrate(db, migrations.slice(0, 1));
    db.exec(insert);
    db.exec(
      "INSERT INTO chats(chat_id,response_mode,timezone,enabled,created_at) VALUES ('vk:1','mention','Europe/Moscow',0,0)",
    );
    db.close();
    db = new Database(fixture.path);
    migrate(db);
    expect(
      db.prepare('SELECT rowid FROM messages_fts WHERE messages_fts MATCH ?').all('старый'),
    ).toHaveLength(1);
    expect(db.prepare('SELECT enabled FROM chats').get()).toEqual({ enabled: 0 });
    const before = db.prepare('SELECT * FROM schema_migrations').all();
    migrate(db);
    expect(db.prepare('SELECT * FROM schema_migrations').all()).toEqual(before);
    expect(db.prepare('PRAGMA index_info(messages_chat_time)').all()).toMatchObject([
      { name: 'chat_id' },
      { name: 'timestamp' },
      { name: 'id' },
    ]);
  } finally {
    db.close();
    fixture.cleanup();
  }
});
for (const sql of [
  `UPDATE schema_migrations SET version = ${migrations.length + 1} WHERE version = ${migrations.length}`,
  'DELETE FROM schema_migrations WHERE version = 1',
  "UPDATE schema_migrations SET name = 'changed' WHERE version = 1",
  "UPDATE schema_migrations SET checksum = 'changed' WHERE version = 1",
]) {
  test(`отказ для изменённой истории: ${sql}`, () => {
    const db = new Database(':memory:');
    try {
      migrate(db);
      db.exec(insert);
      db.exec(sql);
      const before = db.serialize();
      expect(() => migrate(db)).toThrow('schema_incompatible');
      expect(db.serialize()).toEqual(before);
    } finally {
      db.close();
    }
  });
}
test.each(['legacy', 'sqliteXlegacy'])('посторонняя БД с таблицей %s не меняется', (table) => {
  const db = new Database(':memory:');
  try {
    db.exec(`CREATE TABLE ${table}(secret TEXT)`);
    const before = db.serialize();
    expect(() => migrate(db)).toThrow('schema_incompatible');
    expect(db.serialize()).toEqual(before);
  } finally {
    db.close();
  }
});
test('откат всего недостающего набора и сохранность предыдущей схемы', () => {
  const db = new Database(':memory:');
  try {
    migrate(db, migrations.slice(0, 1));
    db.exec(insert);
    const before = db.serialize();
    expect(() =>
      migrate(db, [
        ...migrations,
        {
          version: migrations.length + 1,
          name: 'broken',
          sql: 'CREATE TABLE partial(x); SECRET SQL;',
        },
      ]),
    ).toThrow('migration_failed');
    expect(db.serialize()).toEqual(before);
    expect(db.prepare('SELECT text FROM messages').get()).toEqual({ text: 'старый' });
  } finally {
    db.close();
  }
});
test('первичная ошибка также откатывает метаданные', () => {
  const db = new Database(':memory:');
  try {
    expect(() =>
      migrate(db, [{ version: 1, name: 'broken', sql: 'CREATE TABLE partial(x); BROKEN' }]),
    ).toThrow('migration_failed');
    expect(db.prepare('SELECT name FROM sqlite_schema').all()).toEqual([]);
  } finally {
    db.close();
  }
});
test('недоступный FTS-модуль: отказ миграции и закрытие соединения', async () => {
  let reference: Database.Database | undefined;
  await expect(
    openConnection(':memory:', (db) => {
      reference = db;
      migrate(db, [
        { version: 1, name: 'missing-fts', sql: 'CREATE VIRTUAL TABLE f USING missing_fts5(text)' },
      ]);
    }),
  ).rejects.toMatchObject({ code: 'migration_failed' });
  expect(reference?.open).toBe(false);
});

test('миграция готовых анкет сохраняет старые квитанции и отдельные решения о представлении', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 49));
    db.exec(
      "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES('vk:group',1,1,'active')",
    );
    for (const [i, access] of ['open', 'closed', null].entries()) {
      const user = 'vk:' + i,
        attempt = 'form-' + i;
      db.prepare(
        "INSERT INTO questionnaire_progress(chat_id,generation,user_id,attempt,presentation,template,state) VALUES('vk:group',1,?,?,?,'{}','completed')",
      ).run(user, attempt, attempt);
      db.prepare("INSERT INTO questionnaire_access VALUES('vk:group',1,?,?,?,?,?,?,?)").run(
        user,
        attempt,
        100 + i,
        200 + i,
        1000,
        access,
        access ? 300 + i : null,
      );
      db.prepare("INSERT INTO questionnaire_presentations VALUES('vk:group',1,?,?,?,?,?,?)").run(
        user,
        attempt,
        400 + i,
        i < 2 ? 500 + i : null,
        ['delivered', 'declined', 'waiting'][i],
        i === 0 ? 2 : 0,
      );
    }
    migrate(db);
    expect(
      db
        .prepare(
          'SELECT response_message_id,legacy_access_prompt_id FROM questionnaire_progress ORDER BY user_id',
        )
        .raw()
        .all(),
    ).toEqual([
      [100, 200],
      [101, 201],
      [102, 202],
    ]);
    expect(
      db
        .prepare('SELECT state,confirmed_parts FROM questionnaire_presentations ORDER BY user_id')
        .raw()
        .all(),
    ).toEqual([
      ['delivered', 2],
      ['declined', 0],
      ['waiting', 0],
    ]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

test('обновление закрывает старые редакторы вопросов и правил, сохраняя подтверждение очистки', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 53));
    db.exec(
      "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES('vk:41',1,1,'active')",
    );
    const log = db.prepare(
      "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES('vk:41',?,'vk:-314','','assistant','Служебный ответ',1)",
    );
    for (const id of ['1', '2', '3', '4']) log.run(id);
    db.exec(`INSERT INTO questionnaire_editor_prompts VALUES('vk:41',1,'1',1,'vk:73',1);
      INSERT INTO chat_passport_prompts VALUES('vk:41',1,'2',2,'rules','vk:73','edit',1,900000),
      ('vk:41',1,'3',3,'rules','vk:73','clear',1,900000),('vk:41',1,'4',4,'topic','vk:73','edit',1,900000)`);
    migrate(db, migrations.slice(0, 54));
    expect(
      db.prepare('SELECT actor_id FROM questionnaire_editor_prompts').pluck().get(),
    ).toBeNull();
    expect(
      db.prepare('SELECT action FROM chat_passport_prompts ORDER BY message_id').pluck().all(),
    ).toEqual([null, 'clear', 'edit']);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

test('миграция 056 закрывает автоматическую правку четырёх разделов и сохраняет явные приглашения', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 55));
    db.exec(
      "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES('vk:41',1,1,'active')",
    );
    const log = db.prepare(
      "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES('vk:41',?,'vk:-314','','assistant','Просмотр раздела',1)",
    );
    const prompt = db.prepare(
      "INSERT INTO chat_passport_prompts VALUES('vk:41',1,?,?,?,'vk:73',?,1,900000)",
    );
    const sectionText = db.prepare(
      "INSERT INTO chat_passport_sections VALUES('vk:41',1,?,'Текст раздела',1)",
    );
    for (const section of ['rules', 'traditions', 'events', 'topic', 'glossary']) {
      sectionText.run(section);
      for (const action of ['edit', 'clear']) {
        const receipt = section + action;
        prompt.run(receipt, log.run(receipt).lastInsertRowid, section, action);
      }
    }
    migrate(db);
    expect(
      db
        .prepare(
          'SELECT receipt FROM chat_passport_prompts WHERE actor_id IS NULL ORDER BY receipt',
        )
        .pluck()
        .all(),
    ).toEqual(['eventsedit', 'glossaryedit', 'topicedit', 'traditionsedit']);
    expect(
      db
        .prepare(
          "SELECT count(*) FROM chat_passport_prompts WHERE actor_id='vk:73' AND revision=1 AND expires_at=900000 AND (action='clear' OR (section='rules' AND action='edit'))",
        )
        .pluck()
        .get(),
    ).toBe(6);
    expect(
      db
        .prepare(
          "SELECT count(*) FROM chat_passport_sections WHERE revision=1 AND text='Текст раздела'",
        )
        .pluck()
        .get(),
    ).toBe(5);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

test('миграция 058 переносит только открытые споры и привязывает отметки к поколению', () => {
  const files = storageFixture();
  let db = new Database(files.path);
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 57));
    db.exec(`INSERT INTO chat_connections(chat_id,generation,revision,state)
      VALUES ('vk:1',1,1,'active'),('vk:2',2,1,'active');
      INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at,confirmed_at,cutoff_id)
      VALUES ('a','vk:1',1,'vk:11','1',0,1,2),('b','vk:2',2,'vk:12','2',0,1,3);
      INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
      VALUES ('vk:1','5','vk:3','','user','спор',0),('vk:1','6','vk:11','','user','удалено',0),
             ('vk:2','5','vk:3','','user','спор',0),('vk:1','7','vk:3','','user','видно',0);
      INSERT INTO personal_hidden_messages VALUES (1,'a',1),(2,'a',0),(3,'b',1);
      INSERT INTO history_deleted_inputs VALUES ('vk:1',1,'6');`);
    const visible = () => db.prepare('SELECT id FROM personal_visible_messages').pluck().all();
    expect(visible()).toEqual([4]);
    migrate(db);
    const cases = () =>
      db.prepare('SELECT * FROM personal_dispute_cases ORDER BY code').raw().all();
    expect(cases()).toEqual([
      ['a', '5', 'legacy_open'],
      ['b', '5', 'legacy_open'],
    ]);
    expect(visible()).toEqual([4]);
    expect(db.prepare('SELECT * FROM personal_dispute_reports').all()).toEqual([]);
    const receive = db.prepare('INSERT INTO personal_dispute_reports VALUES(?,8,?,?)');
    receive.run('vk:11', 'a', '5');
    expect(() => receive.run('vk:11', 'b', '5')).toThrow();
    receive.run('vk:12', 'b', '5');
    db.exec('DELETE FROM messages WHERE id IN (1,2)');
    db.close();
    db = new Database(files.path);
    db.pragma('foreign_keys=ON');
    migrate(db);
    expect(cases()).toHaveLength(2);
    expect(db.prepare('SELECT platform_message_id FROM history_deleted_inputs').pluck().get()).toBe(
      '6',
    );
    db.prepare('DELETE FROM chat_connections WHERE chat_id=?').run('vk:1');
    expect(cases()).toEqual([['b', '5', 'legacy_open']]);
    expect(db.prepare('SELECT code FROM personal_dispute_reports').pluck().all()).toEqual(['b']);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
    files.cleanup();
  }
});

test('миграция 64 сохраняет готовый текст, источники и захват незавершённой сводки', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 63));
    db.exec(
      "INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:1',1,0,'active')",
    );
    db.exec(insert);
    db.exec(`INSERT INTO chat_summaries(id,chat_id,generation,level,timezone,starts_at,ends_at,fingerprint,last_id,source_count,text,claim,claimed_until) VALUES
      (1,'vk:1',1,'fragment','UTC',0,100,'a',1,1,'Готовый текст',NULL,0),
      (2,'vk:1',1,'day','UTC',0,100,'b',1,1,NULL,'owner',500);
      INSERT INTO chat_summary_sources VALUES (1,1),(2,1);
      INSERT INTO chat_summary_parts VALUES (2,1);`);
    migrate(db);
    expect(
      db
        .prepare('SELECT text,claim,claimed_until,retry_after FROM chat_summaries ORDER BY id')
        .raw()
        .all(),
    ).toEqual([
      ['Готовый текст', null, 0, 0],
      [null, 'owner', 500, 0],
    ]);
    expect(
      db.prepare('SELECT * FROM chat_summary_sources ORDER BY summary_id').raw().all(),
    ).toEqual([
      [1, 1],
      [2, 1],
    ]);
    expect(db.prepare('SELECT * FROM chat_summary_parts').raw().all()).toEqual([[2, 1]]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

test('переход с 070 сохраняет готовый итог и доставленный вопрос о периоде', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 70));
    db.exec(`INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:1',1,0,'active');
    INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES
    ('vk:1','1','vk:2','Ира','user','Решили встретиться',100),('vk:1','2','vk:2','Ира','user','Перескажи',200),('vk:1','3','vk:3','Пенёк','assistant','За какой период?',201);
    INSERT INTO chat_summaries(id,chat_id,generation,level,timezone,starts_at,ends_at,fingerprint,last_id,source_count,text)
    VALUES(1,'vk:1',1,'day','UTC',0,200,'old',1,1,'Встреча согласована');
    INSERT INTO chat_summary_sources VALUES(1,1);
    INSERT INTO recap_clarifications(chat_id,generation,receipt,user_id,message_id,root_id,source_id,known_from)
    VALUES('vk:1',1,'3','vk:2',3,2,2,0);`);
    migrate(db);
    expect(db.prepare('SELECT text,recap_job_id FROM chat_summaries').raw().get()).toEqual([
      'Встреча согласована',
      null,
    ]);
    expect(
      db.prepare('SELECT root_id,receipt,known_from FROM recap_clarifications').raw().get(),
    ).toEqual([2, '3', 0]);
    expect(db.prepare('SELECT count(*) FROM recap_requests').pluck().get()).toBe(0);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

test('120 переносит ссылки без повторной обработки, проверяет чат, изменение и каскад', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 119));
    db.exec(`
      INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES ('vk:1',1,0,'active'),('vk:2',2,0,'active');
      INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES
        ('vk:1','1','vk:2','','user','чай',1),('vk:1','2','vk:2','','user','кофе',2),('vk:2','3','vk:3','','user','вода',3),('vk:1','4','vk:2','','user','сок',4);
      INSERT INTO message_photos VALUES(1,'vk:1',1,'[]',1);
      INSERT INTO personal_answer_sources(answer_id,source_id) VALUES(2,1);`);
    const schema = () =>
      db
        .prepare(
          "SELECT name,sql FROM sqlite_schema WHERE sql IS NOT NULL AND type IN('table','trigger','index') ORDER BY name",
        )
        .all() as { name: string; sql: string }[];
    const before = schema();
    expect(() =>
      migrate(db, [
        ...migrations.slice(0, 120),
        { version: 121, name: 'failure', sql: 'SELECT * FROM missing_table' },
      ]),
    ).toThrow('migration_failed');
    expect(schema()).toEqual(before);
    expect(db.prepare('SELECT * FROM personal_answer_sources').get()).toEqual({
      answer_id: 2,
      source_id: 1,
    });
    // Проверяем неизменность несвязанных таблиц на конкретном шаге 120.
    // Последующие миграции намеренно добавляют столбцы в другие таблицы.
    migrate(db, migrations.slice(0, 120));
    const after = new Map(schema().map((r) => [r.name, r.sql]));
    for (const { name, sql } of before)
      expect(
        after
          .get(name)
          ?.replaceAll('REFERENCES message_references(', 'REFERENCES messages(')
          .replace(/\s+/g, ' '),
        name,
      ).toEqual(sql.replace(/\s+/g, ' '));
    expect(db.pragma('foreign_keys', { simple: true })).toBe(1);
    expect(db.prepare('SELECT id FROM message_references ORDER BY id').pluck().all()).toEqual([
      1, 2,
    ]);
    expect(db.prepare('SELECT * FROM message_photos').raw().all()).toEqual([
      [1, 'vk:1', 1, '[]', 1],
    ]);
    expect(() => db.exec("INSERT INTO message_photos VALUES(3,'vk:1',1,'[]',0)")).toThrow(
      'FOREIGN KEY',
    );
    expect(() => db.exec('UPDATE personal_answer_sources SET source_id=999')).toThrow(
      'FOREIGN KEY',
    );
    db.exec('UPDATE personal_answer_sources SET source_id=4;DELETE FROM messages WHERE id=1');
    expect(db.prepare('SELECT count(*) FROM message_photos').pluck().get()).toBe(0);
    expect(db.prepare('SELECT source_id FROM personal_answer_sources').pluck().get()).toBe(4);
    db.exec('DELETE FROM messages WHERE id=4');
    expect(db.prepare('SELECT * FROM personal_answer_sources').all()).toEqual([]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});

test('122 добавляет срок хранения формулировок, изолирует поколения и сохраняет прежние сообщения', () => {
  const db = new Database(':memory:');
  try {
    db.pragma('foreign_keys=ON');
    migrate(db, migrations.slice(0, 121));
    db.exec(`
      INSERT INTO chat_connections(chat_id,generation,revision,state) VALUES
        ('vk:1',1,0,'active'),('vk:2',2,0,'active');
      INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES
        ('vk:2','1','vk:2','','user','До перехода',1);
    `);
    expect(() =>
      migrate(db, [
        ...migrations.slice(0, 122),
        { version: 123, name: 'failure', sql: 'SELECT * FROM missing_table' },
      ]),
    ).toThrow('migration_failed');
    expect(
      db.prepare("SELECT name FROM sqlite_schema WHERE name='persona_wordings'").get(),
    ).toBeUndefined();
    migrate(db);
    migrate(db);
    expect(db.prepare('SELECT text FROM messages').pluck().all()).toEqual(['До перехода']);
    expect(
      db.prepare("SELECT name FROM sqlite_schema WHERE name='disclosure_publications'").get(),
    ).toBeUndefined();
    expect(db.prepare('SELECT wording_version FROM speech_jobs').all()).toEqual([]);
    const write = db.prepare(
      "INSERT INTO persona_wordings VALUES(?,?,'operation',9000,'Точное время {{data}}')",
    );
    expect(() => write.run('vk:1', 2)).toThrow('FOREIGN KEY');
    write.run('vk:1', 1);
    write.run('vk:2', 2);
    db.exec("DELETE FROM chat_connections WHERE chat_id='vk:1'");
    expect(db.prepare('SELECT generation FROM persona_wordings').pluck().all()).toEqual([2]);
    expect(db.pragma('foreign_key_check')).toEqual([]);
  } finally {
    db.close();
  }
});
