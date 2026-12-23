import { expect, test, vi } from 'vitest';
import type { ChatChoice } from '../src/contracts/index';
import { actionFixture, actionWording, toolCall } from './helpers/application-chat-actions';
import { answer, mention, group, until } from './helpers/application-response-fixture';
import { selectedPoll } from '../src/storage/chat-polls';

const options = ['в пятницу', 'в субботу', 'в воскресенье'];
const title = 'Когда собираемся?';
const question = mention + ' Создай опрос, когда собираемся — ' + options.join(', ');
type Fixture = Awaited<ReturnType<typeof actionFixture>>;
async function open(f: Fixture, extra = '', duration?: string) {
  f.complete.mockResolvedValueOnce(toolCall('open_poll', { title, options, duration }));
  const id = f.submit(question + extra);
  expect((await f.trace(id)).payload.publication.status).toBe('delivered');
  return id;
}
function choice(
  f: Fixture,
  index: number,
  sequence: number,
  user = 41,
  messageId = '901',
): ChatChoice {
  return {
    ...f.scope,
    userId: `vk:${user}` as const,
    messageId,
    purpose: 'poll',
    version: 1,
    index,
    eventId: 'id' + sequence,
    sequence,
  };
}
test('публикация, раздельный счёт, повторы, смена выбора и единственный итог', async () => {
  const f = await actionFixture(['buttons', 'edit']);
  try {
    const id = await open(f);
    expect(f.requests).toMatchObject([
      {
        kind: 'publish',
        target: String(id),
        purpose: 'poll',
        choice: { labels: ['1', '2', '3', 'Завершить опрос'] },
      },
    ]);
    expect(f.requests[0]?.text).toContain('Проголосовали 0.');
    expect(f.requests[0]?.text).not.toContain('UTC');
    await open(f);
    expect(f.requests).toHaveLength(2);
    for (let i = 1; i <= 10; i++) await f.choose(choice(f, i <= 5 ? 1 : i <= 8 ? 2 : 3, i, 40 + i));
    const latest = () => f.requests.at(-1);
    expect(latest()).toMatchObject({ kind: 'edit', target: '901', version: 10 });
    expect(latest()?.text).toContain('5 (50 %) █████░░░░░');
    expect(latest()?.text).toContain('3 (30 %)');
    expect(latest()?.text).toContain('2 (20 %)');
    expect(latest()?.text).toContain('Проголосовали 10.');
    await f.choose(choice(f, 2, 11));
    expect(latest()?.text?.match(/4 \(40 %\)/gu)).toHaveLength(2);
    expect(latest()?.text).toContain('Проголосовали 10.');
    const count = f.requests.length;
    for (const event of [
      choice(f, 1, 1),
      choice(f, 2, 12),
      choice(f, 4, 13, 45),
      choice(f, 0, 14),
      { ...choice(f, 1, 15), generation: 999 },
      { ...choice(f, 1, 16), version: 2 },
      { ...choice(f, 1, 17), purpose: 'pin' as const },
      choice(f, 1, 18, 41, '903'),
    ])
      await f.choose(event);
    expect(f.requests).toHaveLength(count);
    await f.choose(choice(f, 3, 19, 41, '902'));
    expect(latest()?.text).toContain('Проголосовали 1.');
    await f.restart(true);
    expect(selectedPoll(f.storage, f.scope, '901')?.counts).toEqual([4, 4, 2]);
    await Promise.all([f.choose(choice(f, 4, 20)), f.choose(choice(f, 4, 21, 73))]);
    expect(latest()?.text).toContain('Голосование завершено');
    expect(latest()?.choice).toBeUndefined();
    expect(f.requests).toHaveLength(count + 2);
    await f.choose(choice(f, 1, 22));
    expect(f.requests).toHaveLength(count + 2);
    expect(f.complete).toHaveBeenCalledTimes(2);
    expect(f.sends).toHaveLength(0);
  } finally {
    await f.close();
  }
}, 15000);

test('Оформление опроса, счёта и итога сохраняет кнопки и точный текст при сверке', async () => {
  const personaReplies = actionWording();
  const f = await actionFixture(['edit', 'buttons'], { personaReplies });
  try {
    await open(f);
    expect(f.requests[0]?.text).toContain('Сверимся!\nГолосование Пенька.');
    f.answers.push({ status: 'unknown' });
    await f.choose(choice(f, 2, 1));
    const edit = f.requests[1]!;
    expect(edit.text).toContain('Сверимся!\nГолосование Пенька.');
    expect(edit.text).toContain('Проголосовали 1.');
    expect(edit.choice).toEqual(f.requests[0]?.choice);
    const saved = f.db.prepare('SELECT pending FROM chat_polls').pluck().get() as string;
    expect(JSON.parse(saved)).toEqual(edit);
    expect(personaReplies.mock.calls.filter(([input]) => input.kind === 'action')).toHaveLength(2);
    f.db.prepare('UPDATE chat_polls SET next_check=0').run();
    await f.restart(true);
    await vi.waitFor(() => expect(f.requests).toHaveLength(3), { timeout: 10000 });
    expect(f.requests[2]).toEqual({ ...edit, reconcileOnly: true });
    expect(personaReplies.mock.calls.filter(([input]) => input.kind === 'action')).toHaveLength(2);
    await f.choose(choice(f, 4, 2));
    const final = f.requests.at(-1)!;
    expect(final.text).toContain('Сверимся!\nГолосование завершено.');
    expect(final.choice).toBeUndefined();
    expect(
      f.db.prepare("SELECT text FROM messages WHERE platform_message_id='901'").pluck().get(),
    ).toBe(final.text);
  } finally {
    await f.close();
  }
}, 18000);

test('При смене голоса во время оформления не публикуется прежний счёт', async () => {
  const personaReplies = actionWording();
  const f = await actionFixture(['edit', 'buttons'], { personaReplies });
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  try {
    await open(f);
    personaReplies.mockImplementationOnce(async (input) => {
      started.resolve();
      await release.promise;
      return {
        origin: 'model',
        chatId: input.chatId,
        version: null,
        current: () => true,
        text: 'Запоздалый результат!\n' + input.text,
      };
    });
    const first = f.choose(choice(f, 1, 1));
    await Promise.race([started.promise, first]);
    await f.choose(choice(f, 2, 2));
    release.resolve();
    await first;
    expect(f.requests).toHaveLength(2);
    expect(f.requests[1]?.text).toContain('Сверимся!\n');
    expect(f.requests[1]?.text).toContain('2. в субботу — 1 (100 %)');
    expect(f.db.prepare('SELECT pending FROM chat_polls').pluck().get()).toBeNull();
  } finally {
    release.resolve();
    await f.close();
  }
});
test('открытые номера требуют согласия инициатора и прямого ответа. Голоса считаются до оформления счёта', async () => {
  const f = await actionFixture(['edit']);
  try {
    await open(f);
    expect(f.requests).toEqual([]);
    const prompt = f.sends[0]!;
    expect(prompt.text).toContain('виден всей беседе');
    await f.journaled(f.submit('Да', 42, prompt));
    expect(f.requests).toHaveLength(0);
    await f.journaled(f.submit('Да', 41, prompt));
    await until(() => expect(f.requests).toHaveLength(1));
    expect(f.requests[0]?.choice).toBeUndefined();
    const text = f.requests[0]!.text!;
    const target = f.message(f.submit(text, -group, undefined, undefined, false, 901));
    await f.journaled(f.submit('2', 42));
    expect(f.requests).toHaveLength(1);
    const vote = f.submit('2', 42, target);
    await f.journaled(vote);
    await until(() => expect(f.requests).toHaveLength(2));
    expect(f.requests[1]?.text).toContain('1 (100 %)');
    expect(f.complete).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});
test('по просьбе администратора VK опрос закрывается. После отказа правки итог отправлен отдельно', async () => {
  const f = await actionFixture(['buttons', 'edit'], {
    vkAdmins: [42],
    greetings: { members: [41, 42] },
  });
  try {
    await open(f);
    f.answers.push({ status: 'rejected' });
    await f.choose(choice(f, 4, 1, 42));
    expect(f.requests.map((r) => r.kind)).toEqual(['publish', 'edit', 'publish']);
    expect(f.requests[2]?.text).toContain('Голосование завершено');
    await f.choose(choice(f, 4, 2));
    expect(f.requests).toHaveLength(3);
  } finally {
    await f.close();
  }
});
test('закрытие текстом проверяет роль и адресует правку исходному опросу', async () => {
  const f = await actionFixture(['buttons', 'edit']);
  try {
    await open(f);
    f.complete.mockResolvedValueOnce(toolCall('close_poll'));
    await f.published(f.submit(mention + ' Закрой опрос', 42));
    expect(f.sends[0]?.text).toContain('администратор');
    expect(f.requests).toHaveLength(1);
    f.complete
      .mockResolvedValueOnce(toolCall('read_poll'))
      .mockResolvedValueOnce(toolCall('close_poll'));
    expect(
      (await f.trace(f.submit(mention + ' Подведи итог и больше не принимай голоса', 41))).payload
        .publication.status,
    ).toBe('delivered');
    expect(f.requests[1]).toMatchObject({ kind: 'edit', target: '901', version: 1 });
    expect(f.requests[1]?.text).toContain('Голосование завершено');
  } finally {
    await f.close();
  }
});
test.each([
  'Придумай варианты',
  'Создай вопрос для обсуждения',
  'Подготовь штатный опрос VK',
  'Может, устроить опрос?',
  'Не создавай опрос',
])('придуманный моделью вопрос не публикуется даже при совпадении вариантов — %s', async (text) => {
  const f = await actionFixture(['edit', 'buttons']);
  try {
    f.complete.mockResolvedValueOnce(toolCall('open_poll', { title, options }));
    await f.published(f.submit(mention + ' ' + text + ' ' + options.join(', ')));
    expect(f.requests).toHaveLength(0);
    expect(f.db.prepare('SELECT * FROM chat_polls').all()).toEqual([]);
  } finally {
    await f.close();
  }
});

test.each([
  ['Готовы встретиться через час?', undefined, null],
  ['Закрой через час.', 'час', 3600000],
  ['Для голосов оставь две минуты.', 'две минуты', 120000],
  ['Встретимся через два часа? Закрой опрос через 10 минут.', '10 минут', 600000],
  ['Вариант «закрой через час» был шуткой.', undefined, null],
  ['Вариант «закрой через час» был шуткой.', 'час', 'unknown'],
  ['Закрой через 15 минут.', '5 минут', 'unknown'],
  ['Оставь без срока.', undefined, null],
  ['Закрой завтра утром.', 'завтра утром', 'unknown'],
] as const)('таймер только по отдельной просьбе — %s', async (extra, duration, delta) => {
  const f = await actionFixture(['buttons', 'edit']);
  try {
    await open(f, '. ' + extra, duration);
    if (delta === 'unknown') {
      expect(f.requests).toEqual([]);
      expect(f.sends[0]?.text).toContain('Уточни срок');
      return;
    }
    expect(f.requests).toHaveLength(1);
    expect(f.db.prepare('SELECT deadline FROM chat_polls').pluck().get()).toBe(
      delta === null ? null : f.start + delta,
    );
    if (delta === null) expect(f.requests[0]?.text).not.toContain('Завершение');
    else expect(f.requests[0]?.text).toContain('Завершение');
  } finally {
    await f.close();
  }
});

test('таймер действующего опроса устанавливает только автор, выбор сверяет обновлённую кнопку', async () => {
  const f = await actionFixture(['buttons', 'edit'], {
    vkAdmins: [42],
    greetings: { members: [41, 42] },
  });
  try {
    await open(f);
    const set = async (user: number) => {
      f.complete
        .mockResolvedValueOnce(toolCall('read_poll'))
        .mockResolvedValueOnce(toolCall('close_poll', { duration: 'час' }));
      return (await f.trace(f.submit(mention + ' Закрой опрос через час', user))).payload
        .publication.status;
    };
    expect(await set(42)).toBe('delivered');
    expect(f.requests).toHaveLength(1);
    expect(f.sends[0]?.text).toContain('автор');
    expect(await set(41)).toBe('delivered');
    const at = f.start + 3_600_000;
    expect(f.requests[1]).toMatchObject({
      kind: 'edit',
      target: '901',
      choice: { version: 2, expiresAt: at },
    });
    expect(f.requests[1]?.text).toContain('Завершение');
    expect(f.requests[1]?.text).not.toContain('завершено');
    await f.restart(true);
    const get = () => f.db.prepare('SELECT deadline,state FROM chat_polls').get();
    expect(get()).toMatchObject({ deadline: at, state: 'open' });
    await f.choose(choice(f, 1, 1));
    expect(f.requests).toHaveLength(2);
    await f.choose({ ...choice(f, 1, 2), version: 2 });
    expect(f.requests[2]?.text).toContain('Проголосовали 1');
    f.at(3_600_001);
    await f.choose({ ...choice(f, 2, 3), version: 2 });
    expect(f.db.prepare('SELECT option FROM chat_poll_votes').pluck().get()).toBe(1);
  } finally {
    await f.close();
  }
}, 15000);

test('отказ изменить срок не закрывает опрос и не включает таймер', async () => {
  const f = await actionFixture(['buttons', 'edit']);
  try {
    await open(f);
    f.answers.push({ status: 'rejected' });
    f.complete.mockResolvedValueOnce(toolCall('close_poll', { duration: 'час' }));
    const target = f.message(
      f.submit(f.requests[0]!.text!, -group, undefined, undefined, false, 901),
    );
    await f.trace(f.submit(mention + ' Закрой через час', 41, target));
    expect(f.requests).toHaveLength(2);
    expect(f.sends[0]?.text).toContain('Срок установить не удалось');
    expect(f.db.prepare('SELECT deadline,state,pending FROM chat_polls').get()).toEqual({
      deadline: null,
      state: 'open',
      pending: null,
    });
  } finally {
    await f.close();
  }
});

test('отзыв контекста до открытия прерывает опрос без публикации или повтора при возврате', async () => {
  const f = await actionFixture(['buttons', 'edit']);
  try {
    const source = f.submit('Встречаемся на выходных', 42);
    await f.journaled(source);
    f.complete.mockImplementationOnce(async () => {
      f.db
        .prepare('DELETE FROM messages WHERE chat_id=? AND platform_message_id=?')
        .run(f.scope.chatId, String(source));
      return toolCall('open_poll', { title, options });
    });
    const id = f.submit(question, 41, f.message(source));
    expect((await f.trace(id)).payload.resultKind).toBe('cancelled');
    await until(() => {
      expect(f.db.prepare('SELECT state,outcome FROM queue_jobs').all()).toEqual([
        { state: 'terminal', outcome: 'interrupted' },
      ]);
    });
    expect(f.requests).toHaveLength(0);
    expect(f.sends).toHaveLength(0);
    await f.restart(true);
    expect(f.db.prepare('SELECT count(*) FROM chat_polls').pluck().get()).toBe(0);
    await open(f);
    expect(f.requests).toHaveLength(1);
    expect(f.db.prepare('SELECT state FROM chat_polls').all()).toEqual([{ state: 'open' }]);
  } finally {
    await f.close();
  }
});

test.each([
  'Как лучше сформулировать такой опрос?',
  'Не создавай опрос.',
  'Если я попрошу запустить голосование, как оно будет выглядеть?',
])('обсуждение с готовыми вариантами допускает текст без публикации — %s', async (intro) => {
  const f = await actionFixture(['buttons', 'edit']);
  try {
    f.complete.mockResolvedValueOnce(answer);
    await f.trace(f.submit('[club314|Пенёк] ' + intro + ' ' + title + ' ' + options.join(', ')));
    expect(f.complete.mock.calls[0]?.[0].tools?.map((t) => t.name)).toContain('open_poll');
    expect(f.sends).toHaveLength(1);
    expect(f.requests).toEqual([]);
  } finally {
    await f.close();
  }
});

test.each([
  'Когда собираемся? «в пятницу, в субботу, в воскресенье»',
  'Когда собираемся? в пятницу, в воскресенье, в субботу',
  'В документе написано «открой опрос, когда собираемся — в пятницу, в субботу, в воскресенье»',
])('вызов с вариантами из цитаты или в ином порядке отклоняется — %s', async (text) => {
  const f = await actionFixture(['buttons', 'edit']);
  try {
    f.complete.mockResolvedValueOnce(toolCall('open_poll', { title, options }));
    await f.trace(f.submit('[club314|Пенёк] ' + text));
    expect(f.requests).toEqual([]);
    expect(f.db.prepare('SELECT count(*) FROM chat_polls').pluck().get()).toBe(0);
  } finally {
    await f.close();
  }
});

test.each(['Создай опрос', 'Поставь на голосование'])(
  'одинаковые варианты без отдельного заголовка — %s',
  async (intro) => {
    const f = await actionFixture(['buttons', 'edit']);
    try {
      f.complete.mockResolvedValueOnce(
        toolCall('open_poll', { title: 'Пятница или суббота?', options: ['пятница', 'суббота'] }),
      );
      await f.trace(f.submit('[club314|Пенёк] ' + intro + ', пятница или суббота?'));
      expect(f.requests).toMatchObject([{ kind: 'publish', purpose: 'poll' }]);
      expect(f.requests[0]?.text).toContain('Пятница или суббота?');
      expect(f.sends).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

test('версия цели сменилась, пока модель готовила закрытие опроса', async () => {
  const f = await actionFixture(['buttons', 'edit']);
  try {
    await open(f);
    f.complete.mockImplementationOnce(async () => {
      f.db.prepare('UPDATE chat_polls SET revision=revision+1').run();
      return toolCall('close_poll');
    });
    await f.trace(f.submit(mention + ' Закрой опрос'));
    expect(f.requests.map((request) => request.kind)).toEqual(['publish']);
    expect(f.db.prepare('SELECT state FROM chat_polls').pluck().get()).toBe('open');
  } finally {
    await f.close();
  }
});
