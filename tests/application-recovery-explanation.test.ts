import { expect, test } from 'vitest';
import { answer, fixture, mention, chat } from './helpers/application-response-fixture';

test.each(['complete', 'incomplete', 'empty', 'revoked'] as const)(
  'после двух отказов по длине объяснение — %s',
  async (kind) => {
    const app = await fixture({ modelContextTokens: 32768 });
    try {
      app.complete.mockResolvedValueOnce({ ...answer, text: 'На постере Кварц.' });
      await app.published(app.submit(mention + ' Кто здесь?'));
      const selected = app.sends[0]!;
      const refusal = { kind: 'error', code: 'context_length', message: 'synthetic' } as const;
      app.complete
        .mockResolvedValueOnce(refusal)
        .mockResolvedValueOnce(refusal)
        .mockImplementationOnce(async (r) => {
          if (kind === 'revoked')
            app.db
              .prepare('DELETE FROM messages WHERE chat_id=? AND platform_message_id=?')
              .run(chat, String(selected.conversation_message_id));
          if (kind === 'empty') return { kind, usage: { input: 3, output: 220 } };
          if (kind === 'incomplete') return { kind, text: 'обрыв', usage: answer.usage };
          return {
            ...answer,
            text: r.messages[0]!.text!.includes('Кварц')
              ? 'Про Кварца сейчас не получилось рассказать.'
              : 'Кого ты имеешь в виду?',
          };
        });
      const id = app.submit('Расскажи про его творчество', 41, selected);
      const { payload } = await app.trace(id, 5000);
      expect(payload.resultKind).toBe('context_limit');
      const last = app.complete.mock.lastCall![0];
      expect(last.sessionId).toMatch(/^vk-feedback-/);
      expect(last.maxOutputTokens).toBe(220);
      expect(last.tools).toBeUndefined();
      expect(last.messages[0]?.text).toContain('Кварц');
      expect(last.system).not.toContain('задай один конкретный вопрос');
      expect(JSON.stringify(payload)).not.toContain('Кварц');
      expect(payload.publication.feedback).toBe(kind === 'revoked' ? 'guard' : kind);
      expect(app.complete).toHaveBeenCalledTimes(4);
      if (kind === 'complete') {
        expect(payload.publication.status).toBe('delivered');
        expect(app.sends[1]?.reply_message?.conversation_message_id).toBe(id);
        expect(app.sends[1]?.text).toBe('Про Кварца сейчас не получилось рассказать.');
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
