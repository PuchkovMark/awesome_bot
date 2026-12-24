import { test, expect } from 'vitest';
import { fixture, answer, until } from './helpers/application-response-fixture';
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
test('по имени отправляется анкета автора в том же порядке, что по упоминанию', async () => {
  const app = await fixture({
    greetings: { members: [41, 42] },
    threshold: 40,
    commandChoiceClient: {
      complete: async () => ({
        ...answer,
        text: JSON.stringify({
          action: 'questionnaireView',
          argument: 'иллариона',
          evidence: 'покажи анкету',
        }),
      }),
    },
  });
  try {
    app.name(41, 'Илларион', 'Мудрый');
    const values = Array.from(
      { length: 16 },
      (_, i) => 'Позиция ' + String(i + 1).padStart(2, '0'),
    );
    const id = app.submit(values.map((v, i) => i + 1 + '. ' + v).join('\n'), 41);
    await app.journaled(id);
    await until(() =>
      expect(participantRegistryStore(app.storage).publicMembers(app.scope, 1e9).complete).toBe(
        true,
      ),
    );
    app.at(2000);
    await app.published(app.submit('/сохранить-анкету', 42, app.message(id)));
    app.at(5000);
    async function view(text: string) {
      const start = app.sends.length;
      app.submit(text, 42);
      await until(() =>
        expect(
          app.sends
            .slice(start)
            .map((m) => m.text)
            .join('\n'),
        ).toContain(values[15]!),
      );
      return app.sends.slice(start).find((m) => m.text.includes(values[15]!))!.text;
    }
    const explicit = await view('/анкета показать @id41');
    app.at(9000);
    const natural = await view('[club314|Пенёк] покажи анкету иллариона');
    expect(natural).toBe(explicit);
    expect(natural.match(/Позиция \d+/gu)).toEqual(values);
  } finally {
    await app.close();
  }
});
