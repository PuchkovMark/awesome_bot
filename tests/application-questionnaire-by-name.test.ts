import { test, expect } from 'vitest';
import { fixture, answer, peer, until } from './helpers/application-response-fixture';
import { selectParticipant } from '../src/app/participant-selection';
import { participantRegistryStore } from '../src/storage/participant-registry';
test('учесть падеж, полное имя, ё, тёзку за пределами первой страницы и неполный состав', () => {
  const rows = [
    { user: 'vk:41', name: 'Илларион Мудрый' },
    { user: 'vk:42', name: 'Алёна Сомова' },
  ] as const;
  expect(selectParticipant(rows, true, 'Иллариона')).toBe('vk:41');
  expect(selectParticipant(rows, true, 'Иллариона Мудрого')).toBe('vk:41');
  expect(selectParticipant(rows, true, 'Алены')).toBe('vk:42');
  expect(selectParticipant(rows, false, 'Илларион')).toBeUndefined();
  expect(
    selectParticipant([...rows, { user: 'vk:51', name: 'Илларион Другой' }], true, 'Иллариона'),
  ).toBeUndefined();
  expect(selectParticipant(rows, true, 'Иллариона', 'vk:42')).toBeUndefined();
  expect(selectParticipant(rows, false, undefined, 'vk:42')).toBe('vk:42');
});
test.each([41, 3_000_000_042])(
  'по имени и упоминанию отправляется одна и та же анкета автора %i',
  async (author) => {
    let argument = 'иллариона';
    const app = await fixture({
      greetings: { members: [author, 42] },
      threshold: 40,
      commandChoiceClient: {
        complete: async () => ({
          ...answer,
          text: JSON.stringify({
            action: 'questionnaireView',
            argument,
            evidence: 'покажи анкету',
          }),
        }),
      },
    });
    try {
      app.name(author, 'Илларион', 'Мудрый');
      const values = Array.from(
        { length: 16 },
        (_, i) => 'Позиция ' + String(i + 1).padStart(2, '0'),
      );
      const id = app.submit(values.map((v, i) => i + 1 + '. ' + v).join('\n'), author);
      await app.journaled(id);
      await until(() =>
        expect(participantRegistryStore(app.storage).publicMembers(app.scope, 1e9).complete).toBe(
          true,
        ),
      );
      app.at(2000);
      await app.published(app.submit('Пенёк, сохрани эту анкету', 42, app.message(id)));
      app.at(5000);
      async function view(text: string) {
        const start = app.sends.length;
        const request = app.submit(text, 42);
        await until(() =>
          expect(
            app.sends
              .slice(start)
              .map((m) => m.text)
              .join('\n'),
          ).toContain(values[15]!),
        );
        const result = app.sends.slice(start);
        expect(result).toHaveLength(1);
        expect(result[0]?.reply_message?.conversation_message_id).toBe(request);
        return result[0]!.text;
      }
      const explicit = await view('/анкета показать @id' + author);
      app.at(7000);
      expect(await view(`/анкета показать [id${author}|Илларион]`)).toBe(explicit);
      app.at(9000);
      const natural = await view('[club314|Пенёк] покажи анкету иллариона');
      expect(natural).toBe(explicit);
      expect(natural.match(/Позиция \d+/gu)).toEqual(values);
      app.at(13_000);
      argument = '@id' + author;
      expect(await view('[club314|Пенёк] покажи анкету ' + argument)).toBe(explicit);
      expect(app.sends.every((sent) => sent.peer_id === peer)).toBe(true);
    } finally {
      await app.close();
    }
  },
);
