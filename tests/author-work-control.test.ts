import { workControls } from '../src/app/author-work-control';
import { assembleTask, releasableParts } from '../src/core/agent-loop/long-task';
import { expect, test } from 'vitest';
import { openStorage } from '../src/storage';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { longTaskStore } from '../src/storage/long-task-store';
import { maintainLongTasks } from '../src/storage/long-task-queue';
import { authorWork } from '../src/storage/author-work-control';
import { scopeFor } from './helpers/connection-scope';
import { storageFixture } from './helpers/storage-fixture';

const now = Date.now();
async function fixture() {
  const files = storageFixture();
  let storage = await openStorage(files.path);
  let scope = scopeFor(storage, 'vk:2000000069');
  await storage.chats.create(scope, { enabled: true, responseMode: 'normal', createdAt: now });
  const author = 'vk:25';
  const create = (id: string, plan = true) => {
    const job = lifecycleBackend(storage).transaction(scope, (db) => {
      const m = db
        .prepare(
          "INSERT INTO messages(chat_id,platform_message_id,user_id,role,author_name,timestamp,text) VALUES(?,?,?,'user','А',?,'Игра')",
        )
        .run(scope.chatId, id, author, now);
      return Number(
        db
          .prepare(
            "INSERT INTO queue_jobs(chat_id,generation,message_id,received_at,expires_at,state,owner,route_group,route_kind) VALUES(?,?,?,?,?,'running','test',1,'mention')",
          )
          .run(scope.chatId, scope.generation, m.lastInsertRowid, now, now + 60000).lastInsertRowid,
      );
    });
    if (plan) {
      const s = longTaskStore(storage, scope, job);
      expect(
        s.create({ title: 'Турнир', stages: ['Столы', 'Зал'] }, [], 1, 1, 6, now, false, true),
      ).toBeDefined();
      s.beginPlan(1, 'op' + id, 6, false, now);
      s.receipt(1, 'op' + id, { status: 'confirmed', messageId: '8' + id, version: 1 }, now);
      expect(s.save(1, 'Стол 1', [], 1, now)).toBeDefined();
    }
    return job;
  };
  return {
    create,
    controls: (reply?: string) =>
      workControls(
        storage,
        {
          scope,
          jobId: 900,
          messageId: 500,
          signal: new AbortController().signal,
          isCurrent: () => true,
        },
        author,
        reply,
      ),
    mine: () => authorWork(storage, scope, author),
    other: () => authorWork(storage, scope, 'vk:26'),
    store: (id: number) => longTaskStore(storage, scope, id),
    clean: (at: number) =>
      lifecycleBackend(storage).transaction(scope, (db) => maintainLongTasks(db, at)),
    restart: async () => {
      await storage.close();
      storage = await openStorage(files.path);
      scope = scopeFor(storage, 'vk:2000000069');
    },
    close: async () => {
      await storage.close();
      files.cleanup();
    },
  };
}

test.each([true, false])(
  'после паузы на час нельзя вернуть работу, план опубликован %s',
  async (planned) => {
    const f = await fixture();
    try {
      const id = f.create('1', planned);
      expect(f.other().pause(id, now)).toBeUndefined();
      expect(f.mine().pause(id, now)).toBe(now + 3600000);
      await f.restart();
      expect(f.mine().pause(id, now + 60000)).toBe(now + 3600000);
      expect(f.mine().list(undefined, now + 3599000)).toHaveLength(1);
      expect(f.mine().resume(id, now + 3600000)).toBe(false);
      f.clean(now + 3600000);
      expect(f.mine().list(undefined, now + 3600000)).toEqual([]);
      expect(f.store(id).exists()).toBe(false);
    } finally {
      await f.close();
    }
  },
);
test('возобновление, удаление и одно напоминание привязаны к автору и работе', async () => {
  const f = await fixture();
  try {
    const a = f.create('1'),
      b = f.create('2');
    f.mine().pause(a, now);
    expect(f.other().remove(a, now)).toBe(false);
    expect(f.mine().remind(a, now)).toBe(true);
    expect(f.mine().remind(a, now + 1)).toBe(false);
    expect(f.mine().resume(a, now + 3599000)).toBe(true);
    expect(f.store(a).read()?.sections).toEqual(['Стол 1']);
    expect(f.mine().remove(a, now + 3599001)).toBe(true);
    expect(f.store(a).exists()).toBe(false);
    expect(f.store(b).exists()).toBe(true);
  } finally {
    await f.close();
  }
});

test('завершение требует выбора и выдаёт только выбранные готовые разделы', async () => {
  const f = await fixture();
  try {
    const id = f.create('1');
    const ask = f.controls().answer({ mode: 'control', action: 'finish' });
    expect(ask).toContain('Что из готового выдать');
    expect(f.mine().list()[0]?.finishing).toBe(1);
    expect(f.mine().deliver(id, [2])).toBe(false);
    const snapshot = f.store(id).read()!;
    expect(
      releasableParts({ ...snapshot, plan: { ...snapshot.plan, finalOnly: true, format: 'txt' } }),
    ).toEqual([]);
    expect(assembleTask(snapshot)).toBeUndefined();
    f.controls().answer({ mode: 'control', action: 'deliver', sections: [1] });
    const result = assembleTask(f.store(id).read()!);
    expect(result).toContain('Стол 1');
    expect(result).toContain('Пропущено по выбору автора — Зал');
    expect(f.mine().list()[0]?.paused).toBeNull();
  } finally {
    await f.close();
  }
});

test('замена только остановленного плана, подтверждённое массовое удаление и чужая ссылка', async () => {
  const f = await fixture();
  try {
    const first = f.create('1'),
      second = f.create('2');
    f.controls('81').answer({ mode: 'control', action: 'pause' });
    expect(f.controls('81').reminder()).toContain('удаления');
    expect(f.controls('81').reminder()).toBeUndefined();
    expect(f.controls('1234').answer({ mode: 'control', action: 'cancel' })).toContain(
      'нет подходящей',
    );
    expect(f.controls().answer({ mode: 'control', action: 'cancel' })).toContain('нужный план');
    f.controls().replace();
    expect(f.store(first).exists()).toBe(false);
    expect(f.store(second).exists()).toBe(true);
    f.create('3');
    expect(
      f
        .controls()
        .answer({ mode: 'control', action: 'clear', request: 'Сотри все мои незаконченные планы' }),
    ).toContain('— 2');
    expect(f.mine().list()).toEqual([]);
  } finally {
    await f.close();
  }
});
