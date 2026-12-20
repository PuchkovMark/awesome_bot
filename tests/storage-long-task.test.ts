import { taskRouting } from '../src/storage/task-routing';
import { controlTask } from '../src/storage/task-control';
import type { UserId } from '../src/contracts';
import { expect, test } from 'vitest';
import { openStorage } from '../src/storage';
import { scopeFor } from './helpers/connection-scope';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { longTaskStore, taskProgress, reserveProgressReply } from '../src/storage/long-task-store';
import { documentRequestStore } from '../src/storage/document-request-store';
import {
  maintainLongTasks,
  consumeLongClarification,
  linkTaskReply,
} from '../src/storage/long-task-queue';
import { lifetimeMs, planText, assembleTask } from '../src/core/agent-loop/long-task';
import { storageFixture } from './helpers/storage-fixture';
import { showPlan } from '../src/app/long-task-progress';

const plan = { title: 'Стоимость', stages: ['Перечень', 'Итог'] };
const now = Date.now();
async function setup() {
  const files = storageFixture();
  const storage = await openStorage(files.path);
  const scope = scopeFor(storage, 'vk:2000000069');
  const life = lifecycleBackend(storage);
  const tx = <T>(fn: Parameters<typeof life.transaction<T>>[1]) => life.transaction(scope, fn);
  const message = (
    id: string,
    user = 'vk:25',
    chat = 'vk:2000000069',
    parent: string | null = null,
  ) =>
    tx((db) =>
      Number(
        db
          .prepare(
            `INSERT INTO messages(chat_id,platform_message_id,user_id,role,author_name,timestamp,text,reply_to_message_id)
 VALUES(?,?,?,'user','А',?,'Данные',?)`,
          )
          .run(chat, id, user, now, parent).lastInsertRowid,
      ),
    );
  const add = (source: number) =>
    tx((db) =>
      Number(
        db
          .prepare(
            "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,owner,route_group) VALUES(?,?,?,?,?,'running','test',1)",
          )
          .run(scope.chatId, scope.generation, source, now, now + 30000).lastInsertRowid,
      ),
    );
  const source = message('1');
  const id = add(source);
  const store = longTaskStore(storage, scope, id);
  const created = store.create(plan, [source], 1, 1, 6, now)!;
  expect(store.beginPlan(created.revision, 'operation', 6, false, now)).toBe(true);
  const shown = store.receipt(
    1,
    'operation',
    { status: 'confirmed', messageId: '888', version: 1 },
    now,
  )!;
  return {
    files,
    storage,
    scope,
    source,
    id,
    tx,
    message,
    add,
    store,
    shown,
    close: async () => {
      await storage.close();
      files.cleanup();
    },
  };
}
test('статус ограничен автором, номером плана или просьбы и сроком. Повтор не продлевает работу', async () => {
  const f = await setup();
  try {
    const select = (reply?: string) => taskProgress(f.storage, f.scope, 'vk:25', reply, now);
    const first = select();
    expect(first).toEqual({ completed: 0, total: 2, state: 'active', delayed: 0 });
    expect(taskProgress(f.storage, f.scope, 'vk:26', undefined, now)).toBeUndefined();
    expect(select('888')).toEqual(first);
    expect(select('1')).toEqual(first);
    expect(select('2')).toBeUndefined();
    const other = f.add(f.message('2'));
    const store = longTaskStore(f.storage, f.scope, other);
    store.create(plan, [], 1, 1, 6, now);
    expect(store.beginPlan(1, 'other-op', 6, false, now)).toBe(true);
    store.receipt(1, 'other-op', { status: 'confirmed', messageId: '889', version: 1 }, now);
    expect(select()).toBe('multiple');
    expect(store.save(1, 'Секретный раздел', [], 1, now)).toBeDefined();
    expect(select('889')).toEqual({ completed: 1, total: 2, state: 'active', delayed: 0 });
    expect(select('888')).toEqual(first);
    expect(reserveProgressReply(f.storage, f.scope, '101', 3, now)).toBe(true);
    expect(reserveProgressReply(f.storage, f.scope, '101', 6, now)).toBe(false);
    expect(reserveProgressReply(f.storage, f.scope, '102', 3, now)).toBe(false);
    f.tx((db) => {
      db.prepare(
        "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES('test',?,?,'vk:25','e',?)",
      ).run(f.scope.chatId, f.scope.generation, now);
      db.prepare("INSERT INTO personal_hidden_messages VALUES(?,'test',0)").run(f.source);
    });
    expect(select('888')).toBeUndefined();
    expect(taskProgress(f.storage, f.scope, 'vk:25', undefined, now + lifetimeMs)).toBeUndefined();
  } finally {
    await f.close();
  }
});

test('текущая просьба видна до плана и важнее остановленной, ответ выбирает строго одну работу', async () => {
  const f = await setup();
  try {
    const select = (reply?: string, at = now) =>
      taskProgress(f.storage, f.scope, 'vk:25', reply, at);
    f.store.pause(1, 'blocked', undefined, now);
    const id = f.add(f.message('2'));
    f.tx((db) => {
      db.prepare("UPDATE queue_jobs SET state='queued',owner=NULL").run();
      db.prepare("UPDATE queue_jobs SET route_kind='mention' WHERE id=?").run(id);
    });
    expect(select()).toBe('queued');
    expect(select('888')).toMatchObject({ state: 'blocked' });
    expect(select('1')).toEqual(select('888'));
    expect(select('3')).toBeUndefined();
    expect(select('2', now + 30000)).toBeUndefined();
    expect(select(undefined, now + 30000)).toEqual(select('888'));
    f.tx((db) =>
      db.prepare("UPDATE queue_jobs SET state='running',owner='test' WHERE id=?").run(id),
    );
    expect(select(undefined, now + 60000)).toBe('running');
    expect(taskProgress(f.storage, f.scope, 'vk:26', '2', now)).toBeUndefined();
    const current = longTaskStore(f.storage, f.scope, id);
    expect(current.create(plan, [], 1, 1, 6, now)).toBeDefined();
    expect(current.beginPlan(1, 'new', 6, false, now)).toBe(true);
    expect(select()).toBe('publishing');
    current.receipt(1, 'new', { status: 'unknown' }, now);
    expect(select('2')).toBe('unconfirmed');
    current.receipt(1, 'new', { status: 'confirmed', messageId: '889', version: 1 }, now);
    expect(select()).toEqual({ completed: 0, total: 2, state: 'active', delayed: 0 });
    expect(select('2')).toEqual(select('889'));
    expect(select('888')).toMatchObject({ state: 'blocked' });
    current.pause(1, 'input', 'Какая дата?', now);
    expect(select()).toEqual({ completed: 0, total: 2, state: 'input', delayed: 0 });
  } finally {
    await f.close();
  }
});

test('до плана учитываются лишь доступные просьбы автора из текущего чата', async () => {
  const f = await setup();
  try {
    const request = f.message('3', 'vk:26');
    const id = f.add(request);
    const read = () => taskProgress(f.storage, f.scope, 'vk:26', undefined, now);
    expect(read()).toBeUndefined();
    f.tx((db) => db.prepare("UPDATE queue_jobs SET route_kind='reply' WHERE id=?").run(id));
    expect(read()).toBe('running');
    const neighbor = scopeFor(f.storage, 'vk:2000000070');
    expect(taskProgress(f.storage, neighbor, 'vk:26', undefined, now)).toBeUndefined();
    f.tx((db) => {
      db.prepare(
        "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES('hidden',?,?,'vk:26','e',?)",
      ).run(f.scope.chatId, f.scope.generation, now);
      db.prepare("INSERT INTO personal_hidden_messages VALUES(?,'hidden',0)").run(request);
    });
    expect(read()).toBeUndefined();
  } finally {
    await f.close();
  }
});

test.each(['edit', 'deleted', 'hidden', 'other', 'unknown'] as const)(
  'событие до квитанции плана, вариант %s',
  async (event) => {
    const f = await setup();
    const unexpected = async (): Promise<never> => {
      throw Error('unexpected');
    };
    try {
      const messageId = f.message('888', 'vk:-314', f.scope.chatId, event === 'other' ? '2' : '1');
      f.tx((db) => db.prepare("UPDATE messages SET role='assistant' WHERE id=?").run(messageId));
      const saved = f.store.save(1, 'Сохранённый раздел.', [], 1, now)!;
      const updated = await showPlan(
        f.storage,
        {
          platform: 'vk',
          capabilities: unexpected,
          start: unexpected,
          send: unexpected,
          sendTyping: unexpected,
          getUserName: unexpected,
          planAuthor: 'vk:-314',
          planCapability: () => 'edit',
          actions: {
            async perform(scope, action) {
              expect(action).toMatchObject({
                purpose: 'plan',
                kind: 'edit',
                target: '888',
                version: 1,
              });
              if (event === 'hidden')
                f.tx((db) => {
                  db.prepare(
                    "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES('test',?,?,'vk:25','e',?)",
                  ).run(scope.chatId, scope.generation, now);
                  db.prepare("INSERT INTO personal_hidden_messages VALUES(?,'test',0)").run(
                    messageId,
                  );
                });
              lifecycleBackend(f.storage).recovery.observeRecapChange(
                scope.chatId,
                '888',
                event === 'deleted',
                () => true,
              );
              expect(
                f.tx((db) =>
                  db.prepare('SELECT 1 FROM context_visible_messages WHERE id=?').get(messageId),
                ),
              ).toBeUndefined();
              return event === 'unknown'
                ? { status: 'unknown' }
                : { status: 'confirmed', messageId: '888', version: 2 };
            },
          },
        },
        {
          scope: f.scope,
          jobId: f.id,
          signal: new AbortController().signal,
        },
        saved,
        6,
        () => true,
      );
      const ok = event === 'edit';
      expect(updated).toMatchObject({ version: ok ? 2 : 1, shown: ok ? 2 : 1, fixed: ok ? 0 : 1 });
      expect(
        f.tx((db) => db.prepare('SELECT text FROM messages WHERE id=?').pluck().get(messageId)),
      ).toBe(ok ? planText(saved) : 'Данные');
      expect(
        f.tx((db) =>
          db
            .prepare('SELECT count(*) FROM context_visible_messages WHERE id=?')
            .pluck()
            .get(messageId),
        ),
      ).toBe(ok ? 1 : 0);
    } finally {
      await f.close();
    }
  },
);
test('задание со старым allowed_steps продолжается после 16 шагов и перезапуска без повтора', async () => {
  const f = await setup();
  let restarted;
  try {
    f.tx((db) => db.prepare('UPDATE long_tasks SET attempts=34 WHERE job_id=?').run(f.id));
    expect(f.store.save(1, 'Первый результат', [], 33, now)?.steps).toBe(34);
    await f.storage.close();
    restarted = await openStorage(f.files.path);
    const scope = scopeFor(restarted, 'vk:2000000069');
    const store = longTaskStore(restarted, scope, f.id);
    expect(taskProgress(restarted, scope, 'vk:25', '1', now)).toMatchObject({
      state: 'active',
      completed: 1,
    });
    expect(store.read(now)).toMatchObject({ allowed: 6, steps: 34, attempts: 34, completed: 1 });
    expect(store.save(1, 'Повтор', [], 1, now)).toBeUndefined();
    const ready = store.save(2, 'Итог', [], 1, now)!;
    expect(ready.state).toBe('ready');
    expect(ready.sections).toEqual(['Первый результат', 'Итог']);
  } finally {
    if (restarted) await restarted.close();
    else await f.storage.close();
    f.files.cleanup();
  }
});
test('раздел и версия меняются вместе, защита от повтора и чужой записи, очистка только одной работы', async () => {
  const f = await setup();
  try {
    const other = longTaskStore(f.storage, f.scope, f.add(f.message('2')));
    expect(other.create(plan, [], 1, 1, 6, now)).toBeDefined();
    expect(f.store.save(1, 'Чужое', [f.message('3', 'vk:25', 'vk:other')], 1, now)).toBeUndefined();
    expect(f.store.save(1, 'Количество 12', [], 1, now)?.completed).toBe(1);
    expect(f.store.save(1, 'Старая версия', [], 1, now)).toBeUndefined();
    const result = f.store.save(2, 'Всего 36', [], 1, now)!;
    expect(assembleTask(result)).toContain('Количество 12');
    expect(assembleTask(result)).toContain('Всего 36');
    expect(other.read()?.sections).toHaveLength(0);
    f.store.settle('sent');
    expect(f.store.exists()).toBe(false);
    expect(other.exists()).toBe(true);
    expect(f.tx((db) => db.prepare('SELECT count(*) FROM long_task_sections').pluck().get())).toBe(
      0,
    );
  } finally {
    await f.close();
  }
});
test('возобновляет только автор ответом на подтверждённый план. Срок не продлевается от чтения', async () => {
  const f = await setup();
  try {
    const paused = f.store.pause(1, 'input', 'Какой вариант?', now)!;
    expect(planText(paused)).toContain('Какой вариант?');
    for (const [id, user, parent, allowed] of [
      ['2', 'vk:26', '888', false],
      ['3', 'vk:25', '111', false],
      ['4', 'vk:25', '888', true],
    ] as const) {
      const message = f.message(id, user, f.scope.chatId, parent);
      expect(f.tx((db) => consumeLongClarification(db, f.scope, message, now + 10))).toBe(allowed);
    }
    expect(f.store.read()!.clarification).toBe('Данные');
    expect(f.store.read(now + lifetimeMs - 1)?.expires).toBe(now + lifetimeMs);
    expect(f.store.read(now + lifetimeMs)).toBeUndefined();
    f.tx((db) => maintainLongTasks(db, now + lifetimeMs));
    expect(f.store.exists()).toBe(false);
  } finally {
    await f.close();
  }
});
test('при восстановлении бюджета пробуждение без платного вызова и без сдвига начала паузы', async () => {
  const f = await setup();
  try {
    f.store.pause(1, 'quota', undefined, now);
    f.tx((db) =>
      db.prepare("UPDATE queue_jobs SET state='queued',owner=NULL WHERE id=?").run(f.id),
    );
    f.tx((db) => maintainLongTasks(db, now + 59999));
    expect(f.store.read()?.state).toBe('quota');
    f.tx((db) => maintainLongTasks(db, now + 60000));
    const task = f.store.read()!;
    expect(task.state).toBe('active');
    expect(f.store.pause(task.revision, 'quota', undefined, now + 60001)?.expires).toBe(
      now + lifetimeMs,
    );
    f.tx((db) => db.prepare("UPDATE messages SET text='Исправление' WHERE id=?").run(f.source));
    expect(f.store.exists()).toBe(false);
  } finally {
    await f.close();
  }
});
test('новая граница истории удаляет черновик сразу, без ожидания физической очистки старой реплики', async () => {
  const f = await setup();
  try {
    expect(f.store.save(1, 'Не публиковать', [], 1)).toBeDefined();
    f.tx((db) =>
      db
        .prepare(
          'INSERT INTO history_retention_boundaries(chat_id,generation,cleared_through) VALUES(?,?,?) ON CONFLICT(chat_id,generation) DO UPDATE SET cleared_through=excluded.cleared_through',
        )
        .run(f.scope.chatId, f.scope.generation, f.source),
    );
    expect(f.store.exists()).toBe(false);
    expect(f.tx((db) => db.prepare('SELECT count(*) FROM long_task_sections').pluck().get())).toBe(
      0,
    );
  } finally {
    await f.close();
  }
});
test('физическое удаление одного из нескольких источников немедленно убирает разделы и план', async () => {
  const f = await setup();
  try {
    const more = f.message('6');
    expect(f.store.save(1, 'Из двух источников', [more], 1)).toBeDefined();
    f.tx((db) => db.prepare('DELETE FROM messages WHERE id=?').run(more));
    expect(f.store.exists()).toBe(false);
    expect(f.tx((db) => db.prepare('SELECT count(*) FROM long_task_sections').pluck().get())).toBe(
      0,
    );
    expect(f.tx((db) => db.pragma('foreign_key_check'))).toEqual([]);
  } finally {
    await f.close();
  }
});

test('доставку можно отложить на сутки от первого отказа без лишних копий разделов', async () => {
  const f = await setup();
  try {
    const first = Date.now();
    f.store.save(1, 'Данные.', [], 1, first);
    f.store.save(2, 'Вывод.', [], 1, first);
    const terminal = () =>
      f.tx((db) =>
        db
          .prepare(
            "UPDATE queue_jobs SET state='terminal',outcome='completed',owner=NULL WHERE id=?",
          )
          .run(f.id),
      );
    terminal();
    const file = documentRequestStore(f.storage, f.scope, f.id);
    expect(
      file.beginAnswer(f.source, 'answer:' + 'a'.repeat(64), {
        sourceIds: [f.source],
        longTask: true,
      }),
    ).toBe(true);
    file.result('Отчёт.', [{ name: 'document.txt', bytes: Buffer.from('Данные. Вывод.') }]);
    const initial = file.publication().part.sendId;
    const snapshot = () =>
      f.tx((db) =>
        db
          .prepare(
            'SELECT t.wake_at,t.expires_at,d.expires_at AS fileExpires,d.send_id FROM long_tasks t JOIN document_requests d USING(job_id) WHERE t.job_id=?',
          )
          .get(f.id),
      );
    for (const [offset, next] of [
      [0, 5],
      [5, 60],
      [65, 300],
      [6000, 7200],
      [22000, 43200],
      [81000, 82800],
    ] as const) {
      terminal();
      const at = first + offset * 1000;
      expect(f.store.deferUpload(at)).toBe('scheduled');
      f.store.settle('retry', at);
      expect(f.store.read(at)?.sections).toEqual([]);
      expect(snapshot()).toEqual({
        wake_at: first + next * 1000,
        expires_at: first + lifetimeMs,
        fileExpires: first + lifetimeMs,
        send_id: initial,
      });
    }
    terminal();
    expect(f.store.deferUpload(first + 82800000)).toBe('exhausted');
    expect(f.store.read(first + lifetimeMs - 1)?.state).toBe('ready');
    expect(f.store.read(first + lifetimeMs)).toBeUndefined();
    f.tx((db) => maintainLongTasks(db, first + lifetimeMs));
    expect(file.read()).toBeUndefined();
    expect(f.store.exists()).toBe(false);
  } finally {
    await f.close();
  }
});

test('не возобновляет по обрезанному резерву, учитывает отдельный вызов завершения и только свою работу', async () => {
  const f = await setup();
  try {
    f.tx((db) => {
      const insert = db.prepare(
        `INSERT INTO token_budget_attempts VALUES(?,?,?,?, 'direct',?,?,?,?)`,
      );
      const add = (key: string, input: number, output: number, spent: number) =>
        insert.run(f.scope.chatId, f.scope.generation, key, now, input, output, input, spent);
      add('job:' + f.id + ':stage:1', 28272, 384000, 6000);
      add('job:' + f.id + ':stage:2', 30000, 6175, 6175);
      add('job:' + f.id + '0:other:1', 900000, 800000, 500000);
      add('other', 980651, 0, 0);
      db.prepare('UPDATE long_tasks SET needed=36175 WHERE job_id=?').run(f.id);
    });
    f.store.pause(1, 'quota', undefined, now);
    f.tx((db) => {
      db.prepare("UPDATE queue_jobs SET state='queued',owner=NULL WHERE id=?").run(f.id);
      // Из 2 500 000 осталось ровно 48 902. Раньше это давало ложное пробуждение.
      maintainLongTasks(db, now + 60000);
      expect(db.prepare('SELECT needed FROM long_tasks').pluck().get()).toBe(412272 + 36175);
    });
    expect(f.store.read()?.state).toBe('quota');
    f.tx((db) => {
      db.prepare(
        "UPDATE token_budget_attempts SET input_tokens=617281 WHERE attempt_key='other'",
      ).run();
      maintainLongTasks(db, now + 120000);
    });
    expect(f.store.read()?.state).toBe('quota');
    f.tx((db) => {
      db.prepare(
        "UPDATE token_budget_attempts SET input_tokens=581106 WHERE attempt_key='other'",
      ).run();
      maintainLongTasks(db, now + 180000);
    });
    expect(f.store.read()?.state).toBe('active');
    expect(f.store.read()?.expires).toBe(now + lifetimeMs);
  } finally {
    await f.close();
  }
});

test('продолжение снимает только безопасную паузу автора до истечения суток', async () => {
  const f = await setup();
  try {
    const call = (author: UserId, nowAt = now + 1) =>
      controlTask(f.storage, f.scope, author, '888', false, nowAt);
    f.store.pause(f.shown.revision, 'blocked', undefined, now);
    f.tx((db) =>
      db.prepare("UPDATE queue_jobs SET state='queued',owner=NULL WHERE id=?").run(f.id),
    );
    expect(call('vk:26').jobId).toBeUndefined();
    expect(call('vk:25', now + lifetimeMs).jobId).toBeUndefined();
    f.tx((db) => db.prepare('UPDATE long_tasks SET pending_calls=1 WHERE job_id=?').run(f.id));
    expect(call('vk:25').jobId).toBeUndefined();
    f.tx((db) =>
      db.prepare("UPDATE long_tasks SET pending_calls=0,state='input' WHERE job_id=?").run(f.id),
    );
    expect(call('vk:25').jobId).toBeUndefined();
    f.tx((db) =>
      db.prepare("UPDATE long_tasks SET state='quota',needed=9000000000 WHERE job_id=?").run(f.id),
    );
    expect(call('vk:25').jobId).toBeUndefined();
    f.tx((db) => db.prepare('UPDATE long_tasks SET needed=1 WHERE job_id=?').run(f.id));
    expect(call('vk:25', now + lifetimeMs - 1).jobId).toBe(f.id);
    expect(f.store.read(now + 2)).toMatchObject({ state: 'active', expires: now + lifetimeMs });
    expect(call('vk:25').jobId).toBeUndefined();
  } finally {
    await f.close();
  }
});
test('управление требует однозначного выбора и не повторяет неизвестную доставку', async () => {
  const f = await setup();
  try {
    const act = (reply?: string) => controlTask(f.storage, f.scope, 'vk:25', reply, true, now);
    const other = f.add(f.message('2'));
    const store = longTaskStore(f.storage, f.scope, other);
    store.create(plan, [], 1, 1, 6, now);
    expect(act().jobId).toBeUndefined();
    expect(act('888').jobId).toBe(f.id);
    expect(store.read(now)?.state).toBe('active');
    store.settle('unknown', now);
    expect(act('2').jobId).toBeUndefined();
    expect(store.exists()).toBe(true);
  } finally {
    await f.close();
  }
});

test('повтор выбора при восстановлении ветки не меняет утверждённый режим', async () => {
  const f = await setup();
  try {
    const id = f.add(f.message('201'));
    const expected = { mode: 'package', format: 'txt', source: 'current' } as const;
    const r = taskRouting(f.storage, f.scope, id);
    expect(r.remember(expected, now)).toBe(true);
    expect(r.remember({ mode: 'direct' }, now + 1)).toBe(false);
    f.tx((db) => db.prepare("UPDATE queue_jobs SET state='queued',owner=NULL WHERE id=?").run(id));
    expect(r.read()).toBeUndefined();
    f.tx((db) =>
      db.prepare("UPDATE queue_jobs SET state='running',owner='second' WHERE id=?").run(id),
    );
    expect(taskRouting(f.storage, f.scope, id).read()).toEqual(expected);
    f.tx((db) =>
      db
        .prepare("UPDATE queue_jobs SET state='terminal',owner=NULL,outcome='completed' WHERE id=?")
        .run(id),
    );
    expect(
      f.tx((db) => db.prepare('SELECT count(*) FROM task_choices WHERE job_id=?').pluck().get(id)),
    ).toBe(0);
  } finally {
    await f.close();
  }
});

test('автор может уточнить два условия, а вопрос о ходе и чужая реплика не меняют разделы', async () => {
  const f = await setup();
  try {
    f.tx((db) => db.prepare('UPDATE long_tasks SET managed=1 WHERE job_id=?').run(f.id));
    const owner = taskRouting(f.storage, f.scope, f.id);
    const reply = (id: string, user: string, text: string, target = '888') => {
      const message = f.message(id, user, f.scope.chatId, target);
      const job = f.add(message);
      f.tx((db) => {
        db.prepare('UPDATE messages SET text=? WHERE id=?').run(text, message);
        linkTaskReply(db, f.scope, job, now);
        linkTaskReply(db, f.scope, job, now);
      });
      return taskRouting(f.storage, f.scope, job);
    };
    expect(reply('11', 'vk:26', 'В другом городе').edit()).toBeUndefined();
    expect(owner.held()).toBe(false);
    const started = f.store.save(f.shown.revision, 'Независимый список', [f.source], 1, now)!;
    const q = reply('12', 'vk:25', 'Сколько готово?');
    expect(owner.held()).toBe(true);
    expect(q.resolve(f.id, started.revision, { mode: 'status' }, now)).toBe(true);
    expect(owner.held()).toBe(false);
    expect(f.store.read(now)?.revision).toBe(started.revision);
    const first = reply('13', 'vk:25', 'В среду', '1');
    expect(first.resolve(f.id, started.revision, { mode: 'update', plan, redo: [2] }, now)).toBe(
      true,
    );
    const second = reply('14', 'vk:25', 'В городе');
    expect(second.resolve(f.id, started.revision, { mode: 'update', plan, redo: [1] }, now)).toBe(
      false,
    );
    expect(owner.held()).toBe(true);
    expect(
      second.resolve(f.id, started.revision + 1, { mode: 'update', plan, redo: [2] }, now),
    ).toBe(true);
    expect(f.store.read(now)).toMatchObject({
      sections: ['Независимый список'],
      clarification: 'В среду\nВ городе',
      revision: started.revision + 2,
    });
    expect(f.store.save(started.revision, 'Устаревший итог', [f.source], 1, now)).toBeUndefined();
    expect(owner.held()).toBe(false);
  } finally {
    await f.close();
  }
});

test('предыдущий раздел доступен лишь при замене, включая длинный хвост, и не считается готовым', async () => {
  const f = await setup();
  try {
    const { readTaskSection, stageInstruction, correctTaskSection } =
      await import('../src/app/long-task-tools');
    f.tx((db) => db.prepare('UPDATE long_tasks SET managed=1 WHERE job_id=?').run(f.id));
    const old = 'А'.repeat(4096) + 'Старый итог';
    const first = f.store.save(f.shown.revision, old, [f.source], 1, now)!;
    const ready = f.store.save(first.revision, 'Прежняя сверка', [f.source], 1, now)!;
    const reply = f.add(f.message('11', 'vk:25', f.scope.chatId, '888'));
    f.tx((db) => linkTaskReply(db, f.scope, reply, now));
    const routing = taskRouting(f.storage, f.scope, reply);
    const replacement = { title: 'Новая смета', stages: ['Заказы', 'Сверка'] };
    expect(
      routing.resolve(
        f.id,
        ready.revision,
        { mode: 'update', plan: replacement, redo: [1, 2] },
        now,
      ),
    ).toBe(true);
    const editing = longTaskStore(f.storage, f.scope, f.id).read(now)!;
    expect(editing).toMatchObject({
      completed: 0,
      sections: [],
      state: 'active',
      previousSection: old,
      plan: replacement,
    });
    expect(assembleTask(editing)).toBeUndefined();
    expect(planText(editing)).not.toContain('✅');
    expect(stageInstruction(editing, 64000).data.previous).toMatchObject({
      number: 1,
      partial: true,
    });
    expect(JSON.parse(readTaskSection(editing, '{"number":1,"offset":4096}')!)).toMatchObject({
      excerpt: 'Старый итог',
      previous: true,
    });
    expect(readTaskSection(editing, '{"number":2}')).toBeUndefined();
    expect(
      correctTaskSection(editing, '{"number":2,"before":"Прежняя","after":"Новая"}'),
    ).toBeUndefined();
    expect(f.store.save(ready.revision, 'Опоздавший ответ', [f.source], 1, now)).toBeUndefined();
    const next = f.store.save(editing.revision, 'Три заказа', [f.source], 1, now)!;
    expect(next.previousSection).toBe('Прежняя сверка');
    expect(next.sections).toEqual(['Три заказа']);
    const final = f.store.save(next.revision, 'Ровно три', [f.source], 1, now)!;
    expect(final.previousSection).toBeUndefined();
    expect(assembleTask(final)).toBe('Новая смета\n\nЗаказы\nТри заказа\n\nСверка\nРовно три');
    expect(
      f.tx((db) =>
        db.prepare('SELECT count(*) FROM long_task_sections WHERE revision=0').pluck().get(),
      ),
    ).toBe(0);
  } finally {
    await f.close();
  }
});

test.each(['correct', 'switch'] as const)(
  'finalOnly и изменение расчёта исключают устаревший итог — %s',
  async (mode) => {
    const f = await setup();
    try {
      const initial = { ...plan, format: 'txt' as const, finalOnly: true };
      f.tx((db) =>
        db
          .prepare('UPDATE long_tasks SET managed=1,plan=? WHERE job_id=?')
          .run(JSON.stringify(initial), f.id),
      );
      const first = f.store.save(f.shown.revision, 'Черновик', [f.source], 1, now)!;
      expect(assembleTask(first)).toBeUndefined();
      const ready = f.store.save(first.revision, 'Старый итог', [f.source], 1, now)!;
      expect(assembleTask(ready)).toBe('Старый итог');
      const reply = f.add(f.message('11', 'vk:25', f.scope.chatId, '888'));
      f.tx((db) => linkTaskReply(db, f.scope, reply, now));
      const routing = taskRouting(f.storage, f.scope, reply);
      const change = mode === 'switch';
      expect(
        routing.resolve(
          f.id,
          ready.revision,
          {
            mode: 'update',
            plan: change ? { ...initial, finalOnly: false } : plan,
            redo: [change ? 2 : 1],
          },
          now,
        ),
      ).toBe(true);
      const editing = longTaskStore(f.storage, f.scope, f.id).read(now)!;
      expect(editing.completed).toBe(0);
      expect(editing.plan.finalOnly).toBe(!change);
      expect(assembleTask(editing)).toBeUndefined();
      const next = f.store.save(editing.revision, 'Уточнённая сумма', [f.source], 1, now)!;
      expect(assembleTask(next)).toBeUndefined();
      const done = f.store.save(next.revision, 'Новый итог', [f.source], 1, now)!;
      expect(assembleTask(done)).toBe(
        change ? 'Стоимость\n\nПеречень\nУточнённая сумма\n\nИтог\nНовый итог' : 'Новый итог',
      );
    } finally {
      await f.close();
    }
  },
);
