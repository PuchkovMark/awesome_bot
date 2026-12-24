import { test, expect, vi } from 'vitest';
import { answer, fixture, until } from './helpers/application-response-fixture';
test('в личке контексты перечисляются для отправителя', async () => {
  const complete = vi.fn(async () => ({
    ...answer,
    text: JSON.stringify({ action: 'contexts', evidence: 'мои разговоры' }),
  }));
  const app = await fixture({ commandChoiceClient: { complete } });
  try {
    app.submit('покажи все мои разговоры', 41, undefined, 41);
    await until(() =>
      expect(
        app.sends.some((row) => row.peer_id === 41 && /контекст|разговор/iu.test(row.text)),
      ).toBe(true),
    );
    expect(app.complete).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test.each([
  ['contextNew', false, 'Открыт разговор №2', 2],
  ['contextNew', true, 'Не могу подтвердить исходное', 2],
  ['contextCompress', false, 'пока нет новых сообщений для сжатия', 1],
] as const)(
  'в личке %s требует квитанции в своём разговоре, смена контекста — %s',
  async (action, switchContext, expected, active) => {
    const transcript =
      action === 'contextNew' ? 'заведи ещё одну личную тему' : 'сожми мой разговор';
    const complete = vi.fn(async () => ({
      ...answer,
      text: JSON.stringify({ action, evidence: transcript }),
    }));
    const app = await fixture({
      commandChoiceClient: { complete },
      voice: { fetch: async () => new Response('OggS') },
      maintainLease: true,
    });
    try {
      const count = () =>
        app.db.prepare("SELECT count(*) FROM private_contexts WHERE chat_id='vk:41'").pluck().get();
      app.submit('', 41, undefined, 41, false, undefined, [
        {
          type: 'audio_message',
          audio_message: {
            id: 22,
            owner_id: 41,
            duration: 2,
            link_ogg: 'https://voice.userapi.com/test.ogg',
            transcript_state: 'done',
            transcript,
          },
        },
      ]);
      await until(() => expect(app.sends.at(-1)?.text).toContain('Подтверждаю'));
      expect(count()).toBe(1);
      const prompt = app.message(app.sends.at(-1)!.conversation_message_id, 41);
      if (switchContext) {
        app.at(3000);
        app.submit('/новый-контекст', 41, undefined, 41);
        await until(() => expect(app.sends.at(-1)?.text).toContain('Открыт разговор №2'));
      }
      app.at(6000);
      app.submit('Подтверждаю', 41, prompt, 41);
      await until(() => expect(app.sends.at(-1)?.text).toContain(expected));
      expect(count()).toBe(active);
      expect(
        app.db
          .prepare("SELECT active FROM private_context_heads WHERE chat_id='vk:41'")
          .pluck()
          .get(),
      ).toBe(active);
      expect(app.sends.every((row) => row.peer_id === 41)).toBe(true);
      expect(complete).toHaveBeenCalledOnce();
      expect(app.complete).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
);
