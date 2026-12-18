import { expect, test } from 'vitest';
import { noticeTemplate } from '../src/storage/notice-types';
import { answer, fixture, mention, chat } from './helpers/application-response-fixture';

test.each(['normal', 'active', 'revoked', 'no_reply'] as const)(
  'после двух отказов по длине уведомление не требует вызова модели, %s',
  async (kind) => {
    const app = await fixture({ modelContextTokens: 32768, active: kind !== 'normal' });
    try {
      app.complete.mockResolvedValueOnce({ ...answer, text: 'На постере Кварц.' });
      await app.published(app.submit(mention + ' Кто здесь?'));
      const selected = app.sends[0]!;
      const refusal = { kind: 'error', code: 'context_length', message: 'synthetic' } as const;
      let id = 0;
      app.complete.mockResolvedValueOnce(refusal).mockImplementationOnce(async () => {
        if (kind === 'revoked')
          app.db
            .prepare('DELETE FROM messages WHERE chat_id=? AND platform_message_id=?')
            .run(chat, String(selected.conversation_message_id));
        if (kind === 'no_reply') app.hideVkMessage(id);
        return refusal;
      });
      id = app.submit('Расскажи про его творчество', 41, selected);
      const { payload } = await app.trace(id, 5000);
      expect(payload.resultKind).toBe(kind === 'revoked' ? 'cancelled' : 'context_limit');
      expect(payload.publication.feedback).toBeUndefined();
      expect(JSON.stringify(payload)).not.toContain('Кварц');
      expect(app.complete).toHaveBeenCalledTimes(3);
      expect(app.complete.mock.calls.some(([r]) => r.sessionId.startsWith('vk-feedback-'))).toBe(
        false,
      );
      if (kind === 'normal' || kind === 'active') {
        expect(payload.publication).toMatchObject({ status: 'delivered', reaction: 'notice' });
        expect(app.sends).toHaveLength(2);
        expect(app.sends[1]?.reply_message?.conversation_message_id).toBe(id);
        expect(app.sends[1]?.text).toBe(noticeTemplate('context_limit'));
      } else {
        expect(payload.publication.status).toBe('suppressed');
        expect(app.sends).toHaveLength(1);
      }
    } finally {
      await app.close();
    }
  },
  10000,
);

test.each(['refused', 'empty', 'error'] as const)(
  'на прямое обращение после чтения и отказа %s приходит только готовое уведомление',
  async (kind) => {
    const app = await fixture({ active: true, modelContextTokens: 32768 });
    try {
      app.complete
        .mockResolvedValueOnce({
          kind: 'tool_calls',
          text: null,
          calls: [
            {
              id: 'read',
              name: 'run_code',
              arguments: JSON.stringify({ code: 'return "ЗАКРЫТАЯ_ВЫДЕРЖКА"' }),
            },
          ],
          usage: answer.usage,
        })
        .mockResolvedValueOnce(
          kind === 'error'
            ? { kind, code: 'network', message: 'ВНУТРЕННЯЯ_ОШИБКА' }
            : { kind, usage: answer.usage },
        );
      const id = app.submit(mention + ' Проверь расчёт.');
      const { payload } = await app.trace(id, 5000);
      expect(payload.tools).toContainEqual(
        expect.objectContaining({ name: 'run_code', outcome: 'success' }),
      );
      expect(payload.publication).toMatchObject({ status: 'delivered', reaction: 'notice' });
      expect(app.complete).toHaveBeenCalledTimes(2);
      expect(
        app.complete.mock.calls[1]![0].messages.some(
          (m) => m.role === 'tool' && m.text.includes('ЗАКРЫТАЯ_ВЫДЕРЖКА'),
        ),
      ).toBe(true);
      expect(app.sends.map((s) => s.text)).toEqual([noticeTemplate(kind)]);
      expect(app.sends[0]?.reply_message?.conversation_message_id).toBe(id);
      expect(app.slots()).toBe(1);
      expect(app.notices()).toBe(1);
      expect(JSON.stringify(payload)).not.toMatch(/ЗАКРЫТАЯ_ВЫДЕРЖКА|ВНУТРЕННЯЯ_ОШИБКА/);
    } finally {
      await app.close();
    }
  },
  10000,
);

test('занятое за время работы исходящее место блокирует и готовое уведомление', async () => {
  const app = await fixture({ active: true, limit: 1 });
  try {
    app.complete.mockImplementationOnce(async () => {
      app.seedSlots(1);
      return { kind: 'empty', usage: answer.usage };
    });
    const { payload } = await app.trace(app.submit(mention), 5000);
    expect(payload.publication).toMatchObject({ status: 'suppressed', reason: 'response_rate' });
    expect(app.complete).toHaveBeenCalledOnce();
    expect(app.sends).toHaveLength(0);
    expect(app.slots()).toBe(1);
    expect(app.notices()).toBe(0);
  } finally {
    await app.close();
  }
});

test('личка при обрыве без законченной фразы не выдаёт черновик', async () => {
  const app = await fixture({ modelContextTokens: 32768 });
  try {
    app.complete.mockResolvedValue({
      kind: 'incomplete',
      text: 'НЕЗАКОНЧЕННЫЙ_ЧЕРНОВИК',
      usage: answer.usage,
    });
    const id = app.submit('Помоги с задачей', 41, undefined, 41);
    await app.published(id);
    const { payload } = await app.trace(id, 5000, 41);
    expect(payload.publication).toMatchObject({ status: 'delivered', reaction: 'notice' });
    expect(app.complete).toHaveBeenCalledTimes(2);
    expect(app.sends.filter((s) => s.peer_id === 41).map((s) => s.text)).toEqual([
      noticeTemplate('incomplete'),
    ]);
    expect(JSON.stringify(payload)).not.toContain('НЕЗАКОНЧЕННЫЙ_ЧЕРНОВИК');
  } finally {
    await app.close();
  }
}, 10000);
