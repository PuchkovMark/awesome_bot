import { expect, test } from 'vitest';
import { fixture, peer } from './helpers/application-response-fixture';
import { supervisorFixture, socketCall } from './helpers/bot-service';
import type { ServiceHandler } from '../src/contracts/bot-service';

test('сброс принимает одно решение на операторском сокете для показанной версии', async () => {
  let handle: ServiceHandler = () => ({ ok: false, error: 'unavailable' });
  const app = await fixture({
    bindService(fn) {
      handle = fn;
      return () => {};
    },
  });
  const sockets = await supervisorFixture(1500, true);
  const privateCall = (body: unknown) => socketCall(sockets.operatorPath, body);
  try {
    await sockets.attach(handle);
    for (const decision of ['cancel', 'stale', 'expire', 'once'] as const) {
      const scope = await app.connectGroup(
        peer + 1 + ['cancel', 'stale', 'expire', 'once'].indexOf(decision),
      );
      app.db
        .prepare(
          "UPDATE chat_connections SET state='uncertain',pause_reason='startup' WHERE chat_id=?",
        )
        .run(scope.chatId);
      const list = await sockets.call({ operation: 'paused_chats' });
      const selected = (
        list.value as { chats: { chatId: string; revision: number; generation: number }[] }
      ).chats.find((c) => c.chatId === scope.chatId)!;
      const req = {
        operation: 'prepare_chat_reset',
        requestId: decision,
        chatId: scope.chatId,
        generation: scope.generation,
        revision: selected.revision,
      };
      expect(await sockets.call(req)).toMatchObject({ ok: true, value: { state: 'pending' } });
      const { card } = (await privateCall({ operation: 'operator_next' })).value as {
        card: { ticket: string; requestId: string; target: string };
      };
      expect(card.target).toContain(scope.chatId);
      const claim = { requestId: decision, ticket: card.ticket };
      const apply = {
        ...claim,
        operation: 'operator_decide',
        decision: decision === 'cancel' ? 'cancel' : 'once',
      };
      expect(await sockets.call(apply)).toMatchObject({ error: 'invalid_request' });
      expect(await privateCall(apply)).toMatchObject({ error: 'stale_request' });
      expect(await privateCall({ ...claim, operation: 'operator_shown' })).toMatchObject({
        ok: true,
        value: { state: 'shown' },
      });
      const stored = app.db
        .prepare('SELECT expires_at FROM owner_command_requests WHERE request_key=?')
        .pluck()
        .get(decision);
      await privateCall({ ...claim, operation: 'operator_shown' });
      expect(
        app.db
          .prepare('SELECT expires_at FROM owner_command_requests WHERE request_key=?')
          .pluck()
          .get(decision),
      ).toBe(stored);
      if (decision === 'stale')
        app.db
          .prepare('UPDATE chat_connections SET revision=revision+1 WHERE chat_id=?')
          .run(scope.chatId);
      if (decision === 'expire')
        app.db
          .prepare('UPDATE owner_command_requests SET expires_at=1 WHERE request_key=?')
          .run(decision);
      const [first, repeat] = await Promise.all([privateCall(apply), privateCall(apply)]);
      expect(repeat).toEqual(first);
      if (decision === 'once' || decision === 'cancel') {
        expect(first).toMatchObject({
          ok: true,
          value: { state: decision === 'once' ? 'confirmed' : 'cancelled' },
        });
        expect(await sockets.call({ operation: 'owner_request_status', key: decision })).toEqual(
          first,
        );
      } else expect(first).toMatchObject({ error: 'stale_request' });
      const generation = app.db
        .prepare('SELECT generation FROM chat_connections WHERE chat_id=?')
        .pluck()
        .get(scope.chatId);
      expect(generation === scope.generation).toBe(decision !== 'once');
    }
  } finally {
    await sockets.close();
    await app.close();
  }
});
