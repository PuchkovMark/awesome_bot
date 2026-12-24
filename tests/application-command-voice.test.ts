import { expect, test, vi } from 'vitest';
import { fixture, until, answer, peer } from './helpers/application-response-fixture';
import { chatControlStore } from '../src/storage/chat-control-store';
import { readQuietInterval } from '../src/core/agent-loop/command-choice';

test('интервал проверяется по словам автора', () => {
  expect(readQuietInterval('с 23 до 8')).toEqual({ start: 1380, end: 480 });
  expect(readQuietInterval('23:10–08:15')).toEqual({ start: 1390, end: 495 });
  expect(readQuietInterval('с одиннадцати вечера до восьми утра')).toEqual({
    start: 1380,
    end: 480,
  });
  expect(readQuietInterval('на одиннадцать вечера', 480)).toEqual({ start: 1380, end: 480 });
  expect(readQuietInterval('на восемь утра', 480)).toBeUndefined();
  for (const invalid of [
    'с 9 до 9',
    'с 24 до 8',
    'до 18',
    '11:70-07:00',
    'на одиннадцать вечера',
    'с пяти до шести',
    'с 22 до 7 или до 9',
  ])
    expect(readQuietInterval(invalid)).toBeUndefined();
});
test.each([
  ['поставь тихие часы', 'с 23 до 8'],
  ['поставь тихие часы', 'с одиннадцати вечера до восьми утра'],
  ['передвинь тихие часы', 'на одиннадцать вечера'],
] as const)(
  'голосовая просьба «%s %s» ожидает текстового ответа автора',
  async (evidence, argument) => {
    const text = 'Пенёк ' + evidence + ' ' + argument;
    const complete = vi.fn(async () => ({
      ...answer,
      text: JSON.stringify({ action: 'quietSet', evidence, argument }),
    }));
    const app = await fixture({
      commandChoiceClient: { complete },
      voice: { fetch: async () => new Response('OggS') },
    });
    try {
      await app.storage.authorization.transaction(app.scope, (tx) =>
        tx.grant({ userId: 'vk:41', basis: 'explicit', grantedAt: app.start, grantedBy: 'vk:73' }),
      );
      const state = () => chatControlStore(app.storage).read(app.scope).quietHours;
      if (argument.startsWith('на ')) {
        app.submit('/тихие-часы 22:00–08:00', 41);
        await until(() => expect(state()).toEqual({ start: 1320, end: 480 }));
        app.at(3000);
      }
      const previous = state();
      const recording = [
        {
          type: 'audio_message',
          audio_message: {
            id: 22,
            owner_id: 41,
            duration: 2,
            link_ogg: 'https://voice.userapi.com/example.ogg',
            transcript_state: 'done',
            transcript: text,
          },
        },
      ];
      app.submit('[club314|Пенёк]', 41, undefined, peer, false, undefined, recording);
      await until(() => expect(app.sends.at(-1)?.text).toContain('23:00–08:00'));
      expect(state()).toEqual(previous);
      const parent = app.message(app.sends.at(-1)!.conversation_message_id);
      const reply = app.submit('Подтверждаю', 41, parent);
      await until(() => expect(state()).toEqual({ start: 1380, end: 480 }));
      app.replay(reply);
      await until(() =>
        expect(app.sends.filter((s) => s.text.includes('23:00–08:00'))).toHaveLength(2),
      );
      expect(complete).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  },
);
