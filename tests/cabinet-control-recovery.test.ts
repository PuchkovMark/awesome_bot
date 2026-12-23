import { test, expect } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
import { createChatQueue } from '../src/core/chat-queue/service';
import { validOutcome, validControls } from '../src/contracts/cabinet-controls';
import { cabinetQuery } from '../src/contracts/cabinet-bot';
test('один результат на сессию и запрос, конфликт редакций и отзыв роли', async () => {
  const { call, storage, target, actor, db } = await controlFixture();
  try {
    const session = 'a'.repeat(43);
    const read = await call(actor, { ...target, operation: 'local_controls' }, session);
    if (!read.ok || !validControls(read.value)) throw Error('read');
    const cmd = {
      ...target,
      operation: 'local_change',
      requestId: 'z'.repeat(32),
      expected: read.value.token,
      ticket: null,
      action: { kind: 'mode', mode: 'silent' },
    } as const;
    expect(cabinetQuery(cmd)).toEqual(cmd);
    expect(cabinetQuery({ ...cmd, action: { kind: 'off' } })).toBeUndefined();
    expect(await call(actor, cmd)).toMatchObject({ ok: false });
    for (let i = 0; i < 2; i++)
      expect(await call(actor, cmd, session)).toMatchObject({ value: { result: 'done' } });
    expect(await call(actor, cmd, 'b'.repeat(43))).toMatchObject({ value: { result: 'invalid' } });
    expect(await call(actor, { ...cmd, requestId: 'b'.repeat(32) }, session)).toMatchObject({
      value: { result: 'conflict' },
    });
    const receipt = { ...target, operation: 'local_receipt', requestId: cmd.requestId } as const;
    expect(await call(actor, receipt, session)).toMatchObject({ value: { result: 'done' } });
    db.prepare('DELETE FROM bot_admin_grants WHERE user_id=?').run(actor);
    expect(await call(actor, receipt, session)).toMatchObject({ ok: false });
  } finally {
    await storage.close();
  }
});

test('срок подтверждения ограничен, после перезапуска начатая отправка не повторяется', async () => {
  let now = 10000;
  const { storage, actor, call, read, target, db } = await controlFixture({ clock: () => now });
  const queue = createChatQueue({
    storage,
    tracing: { messageRetentionDays: 30 },
    handler: async () => 'completed',
  });
  const session = 'a'.repeat(43);
  try {
    const request = {
      ...target,
      requestId: 'a'.repeat(32),
      expected: (await read()).token,
      action: { kind: 'mode', mode: 'silent' },
    } as const;
    const prep = await call(
      actor,
      { ...request, operation: 'local_prepare', ticket: null },
      session,
    );
    if (!prep.ok || !validOutcome(prep.value) || !prep.value.proof) throw Error('prepare failed');
    const change = { ...request, operation: 'local_change', ticket: prep.value.proof } as const;
    now += 300000;
    expect(await call(actor, change, session)).toMatchObject({ value: { result: 'conflict' } });
    expect((await read()).mode).toBe('normal');
    db.prepare(
      "UPDATE cabinet_control_requests SET outcome='working',ticket=NULL WHERE request_id=?",
    ).run(request.requestId);
    await queue.start();
    expect(
      await call(
        actor,
        { ...target, operation: 'local_receipt', requestId: request.requestId },
        session,
      ),
    ).toMatchObject({ value: { result: 'unknown' } });
    expect(await call(actor, change, session)).toMatchObject({ value: { result: 'unknown' } });
    expect((await read()).mode).toBe('normal');
  } finally {
    await queue.stop();
    await storage.close();
  }
});

test('у сверки есть цель без текста, старая форма ответа и привязка к сессии сохраняются', async () => {
  const f = await controlFixture({ massMention: async () => true, responseLimit: 8 });
  try {
    const q = {
      ...f.target,
      requestId: 'm'.repeat(32),
      expected: (await f.read()).token,
      action: { kind: 'reminder', text: 'Встреча', at: '2032-06-01T11:00', draft: null },
      withResult: true,
    } as const;
    const p = await f.call(f.actor, { ...q, operation: 'local_prepare', ticket: null }, f.session);
    if (!p.ok || !validOutcome(p.value) || !p.value.proof) throw Error('prepare');
    const change = { ...q, operation: 'local_change', ticket: p.value.proof } as const;
    expect(cabinetQuery(change)).toEqual(change);
    const saved = await f.call(f.actor, change, f.session);
    expect(saved).toMatchObject({
      value: { result: 'done', target: { kind: 'reminder', id: '1' } },
    });
    const receipt = { ...f.target, operation: 'local_receipt', requestId: q.requestId } as const;
    expect(await f.call(f.actor, { ...receipt, withResult: true }, f.session)).toEqual(saved);
    expect(await f.call(f.actor, receipt, f.session)).toEqual({
      ok: true,
      value: { result: 'done', proof: null },
    });
    expect(await f.call(f.actor, { ...receipt, withResult: true }, 'b'.repeat(43))).toEqual({
      ok: true,
      value: { result: 'invalid', proof: null },
    });
    expect(await f.call(f.actor, change, f.session)).toEqual(saved);
    expect(f.db.prepare('SELECT count(*) FROM group_reminders').pluck().get()).toBe(1);
  } finally {
    await f.storage.close();
  }
});
