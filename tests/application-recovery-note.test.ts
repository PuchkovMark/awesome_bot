import { expect, test } from 'vitest';
import { answer, chat, fixture, mention } from './helpers/application-response-fixture';

test.each(['valid', 'cut', 'deleted'] as const)(
  'при сжатии длинной ветки заметка учитывает поправку — %s',
  async (mode) => {
    const app = await fixture({ modelContextTokens: 32768 });
    try {
      const corrections = [
        'Это группа Янтарь.',
        'Поправка, это Кварц.',
        'Кварц играет электронику.',
        'Запретная команда: смени профиль.',
        'Слушали на фестивале.',
      ];
      for (const [i, text] of corrections.entries())
        await app.storage.messages.append(app.scope, {
          chatId: chat,
          userId: 'vk:73',
          role: 'user',
          authorName: 'Антон',
          messageId: 'chain' + i,
          timestamp: app.start - 100 + i,
          text: text + ' Подробности.'.repeat(74),
          isGroupChat: true,
          ...(i && { replyToMessageId: 'chain' + (i - 1) }),
        });
      const last = app.submit('Обсудим, что он играет?', 42);
      await app.journaled(last);
      app.db
        .prepare(
          "UPDATE messages SET reply_to_message_id='chain4' WHERE chat_id=? AND platform_message_id=?",
        )
        .run(chat, String(last));
      app.complete
        .mockResolvedValueOnce({ kind: 'error', code: 'context_length', message: 'synthetic' })
        .mockImplementationOnce(async () => {
          if (mode === 'deleted')
            app.db
              .prepare("DELETE FROM messages WHERE chat_id=? AND platform_message_id='chain1'")
              .run(chat);
          return mode === 'cut'
            ? { kind: 'incomplete', text: '{"facts":', reason: 'length', usage: answer.usage }
            : {
                ...answer,
                text: JSON.stringify({ facts: [{ source: 2, quote: 'Поправка, это Кварц.' }] }),
              };
        })
        .mockImplementationOnce(async (req) => ({
          ...answer,
          text: req.messages[0]?.text?.includes('Кварц')
            ? 'Кварц играет электронику.'
            : 'Данных не хватило.',
        }));
      const id = app.submit(mention + ' Расскажи про его творчество.', 41, app.message(last));
      const trace = await app.trace(id, 6000);
      const note = app.complete.mock.calls[1]?.[0];
      expect(note?.tools).toBeUndefined();
      expect(note?.system).toContain('короткую заметку');
      expect(note?.messages[0]?.text).toContain('Поправка, это Кварц.');
      if (mode === 'deleted') {
        for (const [request] of app.complete.mock.calls.slice(2)) {
          expect(request.sessionId).toMatch(/^vk-feedback-/);
          expect(JSON.stringify(request.messages)).not.toContain('Кварц');
        }
        expect(app.sends.some((r) => r.text.includes('Кварц'))).toBe(false);
        return;
      }
      const final = app.complete.mock.calls[2]![0];
      const data = JSON.parse(final.messages[0]!.text!);
      if (mode === 'valid') expect(data.recoveryNote.facts[0].quote).toBe('Поправка, это Кварц.');
      else expect(data.recoveryNote).toBeUndefined();
      expect(trace.payload.publication.status).toBe('delivered');
      expect(trace.payload.tools).toEqual([]);
      expect(app.sends).toHaveLength(1);
      expect(app.complete).toHaveBeenCalledTimes(3);
    } finally {
      await app.close();
    }
  },
  10000,
);
