import { expect, test } from 'vitest';
import { controlFixture } from './helpers/cabinet-controls';
test.each(['owner', 'local'] as const)(
  '%s · очистка требует подтверждения и сохраняет сообщения после запроса',
  async (view) => {
    const { actor, owner, controls, storage, call, scope, target, db } = await controlFixture();
    const { read } = controls(view);
    const user = view === 'owner' ? owner : actor;
    try {
      const session = 'a'.repeat(43);
      const append = (id: string) =>
        storage.messages.append(scope, {
          chatId: scope.chatId,
          messageId: id,
          authorName: 'Тест',
          role: 'user',
          senderBot: false,
          userId: actor,
          text: id,
          timestamp: Date.now(),
        });
      await append('1');
      const data = await read();
      const cmd = {
        ...target,
        requestId: 'q'.repeat(24),
        expected: data.token,
        action: { kind: 'clearHistory', ...data.history },
      } as const;
      const prep = await call(
        user,
        { ...cmd, operation: view === 'owner' ? 'owner_prepare' : 'local_prepare', ticket: null },
        session,
      );
      if (!prep.ok || !('proof' in prep.value)) throw Error('prepare');
      expect(
        db.prepare('SELECT owner_request,initiator_id FROM history_clear_requests').get(),
      ).toEqual({ owner_request: Number(view === 'owner'), initiator_id: user });
      await append('2');
      const change = {
        ...cmd,
        operation: view === 'owner' ? 'owner_change' : 'local_change',
        ticket: prep.value.proof,
      } as const;
      expect(await call(user, change, 'k'.repeat(43))).toMatchObject({
        value: { result: 'invalid' },
      });
      expect(await call(user, change, session)).toMatchObject({ value: { result: 'done' } });
      expect((await read()).history.count).toBe(1);
    } finally {
      await storage.close();
    }
  },
);
