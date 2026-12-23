import { test, expect, vi } from 'vitest';
import { scopeFor } from './helpers/connection-scope';
import { initialTrace } from '../src/storage/trace-store';
import { createTraceDiagnostics } from '../src/core/response-tracing/diagnostics';
import { controlFixture } from './helpers/cabinet-controls';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
test('управление доступно только по действующему местному назначению', async () => {
  const { storage, call, actor, target, db, owner } = await controlFixture();
  try {
    const q = { ...target, operation: 'local_controls' } as const;
    expect(cabinetQuery({ ...q, actor })).toBeUndefined();
    expect(cabinetQuery(q)).toEqual(q);
    expect(await call(actor, q)).toMatchObject({ ok: true, value: { mode: 'normal' } });
    for (const who of [owner, 'vk:82'] as const)
      expect(await call(who, q)).toEqual({ ok: false, error: 'forbidden' });
    for (const bad of [
      { ...q, generation: 2 },
      { ...q, chatId: 'vk:2000000002' as const },
    ])
      expect(await call(actor, bad)).toEqual({ ok: false, error: 'forbidden' });
    db.prepare('DELETE FROM bot_admin_grants WHERE user_id=?').run(actor);
    expect(await call(actor, q)).toEqual({ ok: false, error: 'forbidden' });
  } finally {
    await storage.close();
  }
});

test('отзыв во время загрузки участников закрывает одну беседу, другая остаётся доступна', async () => {
  const started = Promise.withResolvers<void>(),
    resume = Promise.withResolvers<void>();
  const memberNames = vi.fn(async () => new Map());
  const { storage, call, actor, target, db, owner } = await controlFixture({
    memberNames,
    controlMembers: async () => {
      started.resolve();
      await resume.promise;
      return { complete: true, people: 1, members: [{ userId: 'vk:45', role: 'admin' }] };
    },
  });
  try {
    const other = scopeFor(storage, 'vk:2000000002');
    await storage.chats.create(other, { responseMode: 'active', enabled: true, createdAt: 1 });
    const grant = db.prepare(
      'INSERT INTO bot_admin_grants(chat_id,user_id,basis,granted_at) VALUES(?,?,?,1)',
    );
    grant.run(other.chatId, actor, 'inviter');
    grant.run(other.chatId, owner, 'creator');
    const here = { operation: 'local_controls', ...target } as const;
    const there = { ...here, chatId: other.chatId, generation: other.generation };
    expect(await call('vk:45', here)).toEqual({ ok: false, error: 'forbidden' });
    const waiting = call(actor, { ...here, panel: 'people' });
    await started.promise;
    db.prepare('DELETE FROM bot_admin_grants WHERE chat_id=? AND user_id=?').run(
      target.chatId,
      actor,
    );
    resume.resolve();
    expect(await waiting).toEqual({ ok: false, error: 'forbidden' });
    expect(memberNames).not.toHaveBeenCalled();
    for (const id of [actor, owner])
      expect(await call(id, there)).toMatchObject({ ok: true, value: { mode: 'active' } });
    await storage.chats.update(other, { enabled: false });
    expect(await call(actor, there)).toEqual({ ok: false, error: 'forbidden' });
  } finally {
    resume.resolve();
    await storage.close();
  }
});

test('кабинет показывает администратору только ту же краткую сводку, что и в личке', async () => {
  const {
    storage,
    authorization,
    read,
    db,
    actor,
    scope,
    controls: access,
  } = await controlFixture();
  try {
    const now = Date.now(),
      chat = scope.chatId;
    const input = await storage.messages.append(scope, {
      chatId: chat,
      messageId: '91',
      role: 'user',
      userId: 'vk:55',
      authorName: 'скрытое имя',
      text: 'скрытая реплика',
      timestamp: now - 500,
    });
    db.prepare(
      "INSERT INTO queue_jobs(id,chat_id,generation,message_id,received_at,expires_at,state,outcome) VALUES(1,?,?,?,?,?,'terminal','completed')",
    ).run(chat, scope.generation, input.id, now - 500, now + 60000);
    const trace = initialTrace({ kind: 'mention', mode: 'normal', isGroupChat: true });
    db.prepare('INSERT INTO response_traces VALUES(?,?,?,?,?,?,?,?,?)').run(
      1,
      chat,
      scope.generation,
      input.id,
      now - 500,
      now - 200,
      now + 60000,
      'completed',
      JSON.stringify({
        ...trace,
        model: { name: 'скрытая модель', invoked: 'yes' },
        publication: {
          ...trace.publication,
          rowId: 'complete',
          reaction: 'answer',
          status: 'delivered',
        },
      }),
    );
    const summary = await createTraceDiagnostics({ storage, authorization }).explain(
      authorization.context({ scope, userId: actor, kind: 'chat' }),
    );
    if (!summary.allowed || !summary.value) throw Error('missing summary');
    const controls = await read();
    expect(controls.explanation).toBe(summary.value.text);
    const overview = await access('owner').read();
    expect(overview.explanation).toBe(summary.value.text);
    expect(JSON.stringify(overview)).not.toContain('скрыт');
    expect(JSON.stringify(controls)).not.toContain('скрыт');
  } finally {
    await storage.close();
  }
});
