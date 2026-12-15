import { expect, test } from 'vitest';
import { actionFixture, toolCall } from './helpers/application-chat-actions';
import { group, mention } from './helpers/application-response-fixture';
const thanks = '[club314|Пенёк] Спасибо большое!';
const mark = toolCall('react_to_message', { label: 'Спасибо' });

test('сводка содержит только число, снять можно только собственную реакцию с точной цели', async () => {
  const f = await actionFixture(['reaction']);
  try {
    const old = f.submit('Реплика соседа', 42);
    await f.journaled(old);
    f.complete.mockResolvedValueOnce(mark);
    const first = f.submit(thanks);
    await f.trace(first);
    f.answers.push({ status: 'confirmed', reactions: 8 });
    f.complete.mockResolvedValueOnce(toolCall('reaction_count'));
    await f.trace(f.submit(mention + ' Сколько реакций?', 41, f.message(first)));
    expect(JSON.stringify(f.complete.mock.calls.at(-1)![0].messages)).toContain('total');
    f.complete.mockResolvedValueOnce(toolCall('remove_reaction'));
    await f.trace(f.submit(mention + ' Сними свою реакцию', 41, f.message(old)));
    expect(f.requests.filter((r) => r.reaction === 0)).toHaveLength(0);
    f.complete.mockResolvedValueOnce(toolCall('remove_reaction'));
    await f.trace(f.submit(mention + ' Давай тут без твоего лайка', 41, f.message(first)));
    expect(f.requests).toMatchObject([
      { kind: 'react', reaction: 2, target: String(first) },
      { kind: 'inspect', target: String(first) },
      { kind: 'react', reaction: 0, target: String(first) },
    ]);
  } finally {
    await f.close();
  }
});
test('один подтверждённый стикер без текста, собственная копия не считается запросом', async () => {
  const f = await actionFixture(['sticker']);
  try {
    f.complete.mockResolvedValueOnce(toolCall('reply_sticker', { label: 'Ёлка' }));
    const id = f.submit('[club314|Пенёк] Спасибо, выручил!');
    await f.trace(id);
    f.submit('', -group, undefined, undefined, false, 901, [{ type: 'sticker' }]);
    await f.journaled(f.submit('проверка', 42));
    expect(f.sends).toHaveLength(0);
    expect(f.requests).toMatchObject([{ kind: 'sticker', sticker: 42, target: String(id) }]);
    expect(f.db.prepare('SELECT operation,receipt,state FROM reply_actions').all()).toEqual([
      { operation: 'sticker', receipt: '901', state: 'confirmed' },
    ]);
    expect(f.complete).toHaveBeenCalledOnce();
  } finally {
    await f.close();
  }
});
test.each(['нет в списке', 'подмена', 'покупка', 'скрыт'])(
  'неподтверждённая форма отклоняется — %s',
  async (reason) => {
    const f = await actionFixture(['reaction', 'sticker']);
    try {
      if (reason === 'скрыт') f.reactionChoices.length = 0;
      f.complete.mockResolvedValueOnce(
        reason === 'покупка'
          ? toolCall('reply_sticker', { label: 'Ёлка', buy: true })
          : reason === 'подмена'
            ? toolCall('react_to_message', { label: 'Спасибо', target: '43' })
            : reason === 'скрыт'
              ? mark
              : toolCall('react_to_message', { label: 'Ракета' }),
      );
      await f.trace(f.submit(thanks));
      expect(f.requests).toEqual([]);
    } finally {
      await f.close();
    }
  },
);
test.each(['rejected', 'unknown'] as const)(
  'различаем отказ и неизвестный исход — %s',
  async (status) => {
    const f = await actionFixture(['reaction']);
    try {
      f.complete.mockResolvedValueOnce(mark);
      f.answers.push({ status });
      const id = f.submit('[club314|Пенёк] Спасибо, выручил!');
      await f.trace(id);
      expect(f.db.prepare('SELECT state FROM reply_actions').pluck().get()).toBe(status);
      expect(f.sends).toHaveLength(status === 'rejected' ? 1 : 0);
      if (status === 'unknown') {
        await f.restart(true);
        f.replay(id);
        await f.journaled(f.submit('Контрольная запись'));
        expect(f.requests.filter((item) => !item.reconcileOnly)).toHaveLength(1);
        expect(f.sends).toHaveLength(0);
      }
    } finally {
      await f.close();
    }
  },
);
