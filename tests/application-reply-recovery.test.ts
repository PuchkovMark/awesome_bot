import { expect, test } from 'vitest';
import { answer, chat, fixture, mention } from './helpers/application-response-fixture';

test.each(['visible', 'hidden', 'revoked', 'finish'] as const)(
  'при сжатии прямая связь важнее новой темы — %s',
  async (state) => {
    const app = await fixture({ modelContextTokens: 32768 });
    try {
      app.complete.mockResolvedValueOnce({ ...answer, text: 'Да, это он.' });
      const origin = app.submit(mention + ' На афише Кварц?');
      await app.published(origin);
      const parent = app.sends[0]!;
      for (let i = 0; i < 10; i++)
        await app.storage.messages.append(app.scope, {
          chatId: chat,
          isGroupChat: true,
          userId: 'vk:42',
          authorName: 'Лена',
          timestamp: app.start,
          role: 'user',
          text: 'Новый артист Янтарь. ' + 'тема '.repeat(200),
          messageId: 'extra' + i,
        });
      const drop = () =>
        app.db
          .prepare('DELETE FROM messages WHERE chat_id=? AND platform_message_id=?')
          .run(chat, String(origin));
      if (state === 'hidden') drop();
      app.complete
        .mockResolvedValueOnce(
          state === 'finish'
            ? {
                kind: 'tool_calls',
                text: null,
                usage: answer.usage,
                calls: [
                  {
                    id: 'read',
                    name: 'run_code',
                    arguments: JSON.stringify({
                      code: 'return await callTool("history_search",{query:"Янтарь"})',
                      finish: true,
                    }),
                  },
                ],
              }
            : { kind: 'error', code: 'context_length', message: 'synthetic' },
        )
        .mockImplementationOnce(async (request) => {
          if (state === 'revoked') drop();
          return {
            ...answer,
            text: request.messages[0]?.text?.includes('Кварц')
              ? 'Кварц играет электронику.'
              : 'Об артисте с какой афиши?',
          };
        });
      const id = app.submit('Расскажи про его творчество.', 41, parent);
      const trace = await app.trace(id, 5500);
      const inputs = app.complete.mock.calls.map(([r]) => r.messages[0]?.text);
      expect(inputs[1]).not.toContain('Кварц');
      expect(inputs[1]).toContain('Янтарь');
      expect(inputs[2]?.includes('Кварц')).toBe(state !== 'hidden');
      if (state === 'finish') {
        expect(trace.payload.contextRecovery).toBeUndefined();
        expect(app.complete.mock.calls[2]?.[0].messages[0]?.text).toContain('replyAncestor');
      }
      if (state === 'revoked')
        expect(app.sends.map((s) => s.text)).not.toContain('Кварц играет электронику.');
      else {
        expect(trace.payload.publication.status).toBe('delivered');
        expect(app.sends[1]?.text).toBe(
          state !== 'hidden' ? 'Кварц играет электронику.' : 'Об артисте с какой афиши?',
        );
      }
    } finally {
      await app.close();
    }
  },
  11000,
);
