import { expect, test } from 'vitest';
import { fixture, chat, ownerId, until } from './helpers/application-response-fixture';
import type { ServiceHandler } from '../src/contracts/bot-service';

async function setup() {
  let call: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
  const app = await fixture({
    bindService(fn) {
      call = fn;
      return () => {};
    },
  });
  return { app, call };
}
async function nextCard(call: ServiceHandler) {
  const next = await call({ operation: 'operator_next' });
  expect(next).toMatchObject({ ok: true, value: { card: { ticket: expect.any(String) } } });
  const { ticket, requestId } = (next as { value: { card: { ticket: string; requestId: string } } })
    .value.card;
  return { ticket, requestId };
}

test('выдача и снятие прав одинаковы в обоих каналах, причина отзыва доступна только терминалу', async () => {
  const { app, call } = await setup();
  try {
    app.setMembers([73, 41, 57]);
    const target = { chatId: chat, generation: app.scope.generation };
    const userId = 'vk:41';
    const bases = (id: string) =>
      app.db
        .prepare('SELECT basis FROM bot_admin_grants WHERE chat_id=? AND user_id=? ORDER BY basis')
        .pluck()
        .all(chat, id);
    app.submit(`/назначить-админа ${chat}@${target.generation} ${userId}`, 73, undefined, 73);
    await until(() => expect(bases(userId)).toContain('explicit'));
    expect(
      await call({ operation: 'remove_admin', ...target, userId, requestId: 'remove' }),
    ).toMatchObject({ ok: true, value: { allowed: true } });
    expect(bases(userId)).toEqual([]);
    expect(
      await call({ operation: 'grant_admin', ...target, userId, requestId: 'grant' }),
    ).toMatchObject({
      ok: true,
      value: { allowed: true, text: expect.stringContaining('назначение выдано') },
    });
    expect(bases(userId)).toEqual(['explicit']);
    await app.storage.authorization.transaction(app.scope, (tx) =>
      tx.grant({ userId: 'vk:57', basis: 'creator', grantedAt: 1, grantedBy: null }),
    );
    const revoke = {
      operation: 'prepare_admin_revoke',
      ...target,
      userId: 'vk:57',
      requestId: 'revoke',
    } as const;
    expect(await call(revoke)).toMatchObject({ value: { state: 'pending' } });
    const claim = await nextCard(call);
    await call({ ...claim, operation: 'operator_shown' });
    const reason = 'закрытая тестовая причина';
    expect(
      await call({ ...claim, operation: 'operator_decide', decision: 'once', reason }),
    ).toMatchObject({ value: { allowed: true } });
    expect(bases('vk:57')).toEqual([]);
    expect(JSON.stringify(await call(revoke))).not.toContain(reason);
    expect(
      await call({ operation: 'admin_audit', ...target, userId: 'vk:57', requestId: 'audit' }),
    ).toMatchObject({ value: { state: 'pending' } });
    const audit = await nextCard(call);
    expect(await call({ ...audit, operation: 'operator_shown' })).toMatchObject({
      value: { text: expect.stringContaining(reason) },
    });
    await call({ ...audit, operation: 'operator_ack' });
    expect(await call({ operation: 'owner_request_status', key: 'audit' })).toMatchObject({
      value: { state: 'delivered' },
    });
    expect(
      await call({
        operation: 'restore_admin_rights',
        ...target,
        userId: 'vk:57',
        requestId: 'restore',
      }),
    ).toMatchObject({ value: { allowed: true } });
    expect(JSON.stringify(app.sends)).not.toContain(reason);
  } finally {
    await app.close();
  }
});

test('восстановление сохраняет источник и принимает одну квитанцию в терминале', async () => {
  const { app, call } = await setup();
  try {
    app.setMembers([73, 41]);
    const target = { chatId: chat, generation: app.scope.generation };
    app.db.prepare('DELETE FROM bot_admin_grants WHERE chat_id=?').run(chat);
    expect(await call({ operation: 'missing_admins' })).toMatchObject({ ok: true });
    const req = {
      operation: 'recover_admin',
      ...target,
      userId: 'vk:41',
      requestId: 'recover',
    } as const;
    const first = await call(req);
    expect(first).toMatchObject({
      ok: true,
      value: { operationId: expect.any(Number), delivery: 'pending_delivery' },
    });
    const id = (first as { value: { operationId: number } }).value.operationId;
    expect(await call(req)).toEqual(first);
    await call({ operation: 'retry_recovery', operationId: id, requestId: 'retry' });
    const receipt = await nextCard(call);
    await call({ ...receipt, operation: 'operator_shown' });
    await call({ ...receipt, operation: 'operator_ack' });
    expect(
      app.db
        .prepare(
          'SELECT source,state,receipt FROM admin_recovery_operations WHERE owner_id=? AND id=?',
        )
        .get(ownerId, id),
    ).toMatchObject({ source: 'tui', state: 'delivered', receipt: expect.any(String) });
    expect(
      await call({ operation: 'retry_recovery', operationId: id, requestId: 'again' }),
    ).toMatchObject({ value: { delivery: 'delivered' } });
  } finally {
    await app.close();
  }
});
