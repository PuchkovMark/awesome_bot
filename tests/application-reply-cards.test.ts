import { expect, test, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import * as searchTools from '../src/tools/web-search';
import { recordShownSelection, type ShownItem } from '../src/storage/shown-selections';
import type { ChatChoice } from '../src/contracts/index';
import { actionFixture, actionWording, toolCall } from './helpers/application-chat-actions';
import { mention, answer } from './helpers/application-response-fixture';

type Fixture = Awaited<ReturnType<typeof actionFixture>>;
const places: ShownItem[] = [
  {
    kind: 'place',
    itemId: 'first',
    position: 1,
    name: 'Берёзка',
    address: 'Садовая, 1',
    latitude: 48.1,
    longitude: 52.1,
    url: 'https://example.org/a',
  },
  {
    kind: 'place',
    itemId: 'next',
    position: 2,
    name: 'Берёзка',
    address: 'Лесная, 3',
    latitude: 48.2,
    longitude: 52.2,
    url: 'https://example.org/b',
  },
];
async function seed(f: Fixture, user = 41, items = places) {
  f.complete.mockResolvedValueOnce({
    ...answer,
    text: items.map((x) => x.position + '. ' + x.name + ' ' + x.address).join('\n'),
  });
  const question = f.submit(mention + ' Покажи кафе.', user);
  await f.trace(question);
  const parent = f.sends.at(-1)!;
  const id = Number(
    f.db
      .prepare('SELECT id FROM messages WHERE platform_message_id=?')
      .pluck()
      .get(String(question)),
  );
  recordShownSelection(f.db, f.scope, String(parent.conversation_message_id), id, items);
  return parent;
}
async function show(f: Fixture, user = 41, items = places) {
  const parent = await seed(f, user, items);
  f.complete.mockResolvedValueOnce(toolCall('show_place_cards'));
  const id = f.submit(mention + ' Покажи карточки мест.', user, parent);
  const trace = await f.trace(id);
  expect(trace.payload.publication.status).toBe('delivered');
  return id;
}
const choice = (f: Fixture, index = 4, user = 41, messageId = '901'): ChatChoice => ({
  ...f.scope,
  purpose: 'card',
  version: 1,
  index,
  eventId: 'event-' + user,
  sequence: 2,
  userId: `vk:${user}` as const,
  messageId,
});

test('Карточки и ответ по кнопке получают персонажа один раз, точка и адрес сохраняются', async () => {
  const personaReplies = actionWording();
  const f = await actionFixture(['buttons', 'map'], { choices: true, personaReplies });
  try {
    await show(f);
    expect(f.requests[0]?.text).toContain('Сверимся!\n');
    await f.choose(choice(f));
    await f.choose(choice(f));
    expect(f.requests).toHaveLength(2);
    const point = f.requests[1]!;
    expect(point.text).toContain('Сверимся!\n');
    expect(point).toMatchObject({ target: '901', latitude: 48.2, longitude: 52.2 });
    expect(
      f.db.prepare("SELECT text FROM messages WHERE platform_message_id='902'").pluck().get(),
    ).toBe(point.text);
    expect(personaReplies.mock.calls.at(-1)?.[0]).toMatchObject({ kind: 'action', key: point.id });
  } finally {
    await f.close();
  }
});

test.each([true, false])(
  'Список с персонажем сохраняет текст без кнопок, отказ кнопок %s',
  async (fallback) => {
    const personaReplies = actionWording();
    const f = await actionFixture(fallback ? ['buttons'] : [], { choices: true, personaReplies });
    try {
      if (fallback) f.answers.push({ status: 'rejected' });
      await show(f);
      const text = f.sends.at(-1)!.text;
      expect(text).toContain('Сверимся!\n');
      expect(f.db.prepare('SELECT buttons FROM reply_cards').pluck().get()).toBe(0);
      expect(personaReplies.mock.calls.filter(([input]) => input.kind === 'action')).toHaveLength(
        1,
      );
      if (fallback) expect(text).toBe(f.requests[0]?.text);
    } finally {
      await f.close();
    }
  },
);
test('одноимённые филиалы и две параллельные подборки. Проверяем автора, позицию и повтор', async () => {
  const f = await actionFixture(['buttons', 'map'], { choices: true });
  try {
    const id = await show(f);
    await show(
      f,
      42,
      places.map((p) => ({ ...p, name: 'Ёлка', longitude: 62.4 })),
    );
    expect(f.requests).toMatchObject([
      {
        kind: 'publish',
        target: String(id),
        purpose: 'card',
        choice: {
          userId: 'vk:41',
          labels: ['1. Подробнее', '1. На карте', '2. Подробнее', '2. На карте'],
        },
      },
      { choice: { userId: 'vk:42' } },
    ]);
    expect(f.requests[0]?.text).toContain('2. Берёзка — Лесная, 3');
    await f.choose(choice(f, 4, 42));
    await f.choose(choice(f, 6));
    await f.choose({ ...choice(f), version: 2 });
    await f.choose({ ...choice(f), purpose: 'pin' });
    await f.choose({ ...choice(f), generation: 55 });
    expect(f.requests).toHaveLength(2);
    await Promise.all([f.choose(choice(f)), f.choose(choice(f))]);
    await f.choose(choice(f, 3));
    expect(f.requests.slice(2)).toMatchObject([{ target: '901', latitude: 48.2, longitude: 52.2 }]);
    expect(f.requests[2]?.text).toContain('Лесная, 3');
    await f.choose(choice(f, 3, 42, '902'));
    expect(f.requests[3]?.text).toContain('Ёлка');
    expect(f.requests[3]?.latitude).toBeUndefined();
  } finally {
    await f.close();
  }
});
test.each([true, false])(
  'нумерация совпадает с коротким ответом «вторая», кнопки=%s',
  async (buttons) => {
    const f = await actionFixture(buttons ? ['buttons'] : [], {
      choices: true,
      threshold: 12,
      limit: 12,
    });
    try {
      await show(f);
      expect(f.db.prepare('SELECT COUNT(*) FROM group_choices').pluck().get()).toBe(1);
      const list = buttons ? f.requests[0]!.text : f.sends.at(-1)!.text;
      expect(list).toContain('2. Берёзка — Лесная, 3');
      await f.journaled(f.submit('2', 42));
      f.assess.mockResolvedValueOnce({ ...answer, text: 'ответить' });
      f.complete.mockResolvedValueOnce({ ...answer, text: 'Ошибочно первая.' });
      const id = f.submit('вторая');
      await f.trace(id);
      expect(f.sends.at(-1)?.text).toContain('Лесная, 3');
      expect(f.sends.at(-1)?.text).not.toContain('Садовая');
      await f.choose(choice(f));
      expect(f.requests).toHaveLength(buttons ? 1 : 0);
    } finally {
      await f.close();
    }
  },
);
test.each([
  'обычная',
  'перефразировка',
  'ошибка отправки',
  'без карты',
  'без координат',
  'нет адреса',
  'человек',
  'другой список',
  'подмена позиции',
  'скрытая точка',
])('точка только для видимого публичного филиала — %s', async (scenario) => {
  const f = await actionFixture(scenario === 'без карты' ? [] : ['map']);
  try {
    const items = places.map((p) => {
      if (scenario === 'без координат') {
        const copy = { ...p };
        Reflect.deleteProperty(copy, 'latitude');
        return copy;
      }
      if (scenario === 'нет адреса') return { ...p, address: '' };
      if (scenario === 'человек') return { ...p, sourceId: 1 };
      if (scenario === 'скрытая точка') return { ...p, kind: 'attachment' as const };
      return p;
    });
    const parent = await seed(f, 41, items);
    if (scenario === 'другой список') await seed(f, 41);
    if (scenario === 'ошибка отправки') f.answers.push({ status: 'rejected' });
    f.complete.mockResolvedValueOnce(
      toolCall('choose_place', { position: scenario === 'подмена позиции' ? 1 : 2, view: 'map' }),
    );
    const id = f.submit(
      mention +
        (scenario === 'перефразировка'
          ? ' Где находится второй вариант? Скинь координаты.'
          : ' Покажи второе кафе на карте.'),
      41,
      scenario === 'другой список' ? undefined : parent,
    );
    await f.trace(id);
    if (['обычная', 'перефразировка', 'ошибка отправки'].includes(scenario)) {
      expect(f.requests).toMatchObject([
        { kind: 'publish', purpose: 'reply', target: String(id), latitude: 48.2, longitude: 52.2 },
      ]);
      expect(f.requests[0]?.text).toContain('Лесная, 3');
    } else expect(f.requests).toHaveLength(0);
    if (['без координат', 'без карты', 'ошибка отправки'].includes(scenario))
      expect(f.sends.at(-1)?.text).toContain('Лесная, 3');
  } finally {
    await f.close();
  }
});
test.each(['пауза', 'удаление', 'перезапуск', 'недоставлено'])(
  'прежняя кнопка и %s',
  async (scenario) => {
    const f = await actionFixture(['buttons', 'map'], { choices: true });
    try {
      if (scenario === 'недоставлено') f.answers.push({ status: 'rejected' });
      await show(f);
      if (scenario === 'пауза')
        f.db.prepare("UPDATE chats SET response_mode='silent' WHERE chat_id=?").run(f.scope.chatId);
      if (scenario === 'удаление') f.db.prepare('DELETE FROM shown_selections').run();
      if (scenario === 'перезапуск') await f.restart(true);
      await f.choose(choice(f));
      expect(f.requests).toHaveLength(scenario === 'перезапуск' ? 2 : 1);
    } finally {
      await f.close();
    }
  },
);

test('карточки из текущей выдачи закрепляют видимый порядок до перестановки результатов', async () => {
  const f = await actionFixture(['buttons', 'map'], {
    toolMode: 'code',
    webSearch: webSearch({ serper: async () => [] }),
  });
  const original = searchTools.webTools;
  const current = places.map((item) => ({ ...item, itemId: 'ref_' + item.itemId }));
  const provider = vi
    .spyOn(searchTools, 'webTools')
    .mockImplementation((options) => Object.assign(original(options), { places: () => current }));
  try {
    f.complete
      .mockResolvedValueOnce(toolCall('find_tools', { query: 'show_place_cards' }))
      .mockResolvedValueOnce(toolCall('show_place_cards', { refs: ['ref_next', 'ref_first'] }));
    const id = f.submit(mention + ' Куда пойдём вечером? Покажи карточки кафе.');
    await f.trace(id);
    expect(f.requests[0]?.text).toContain('1. Берёзка — Лесная, 3');
    current.reverse();
    await f.choose(choice(f, 2));
    expect(f.requests[1]).toMatchObject({ kind: 'publish', latitude: 48.2, longitude: 52.2 });
  } finally {
    provider.mockRestore();
    await f.close();
  }
});
