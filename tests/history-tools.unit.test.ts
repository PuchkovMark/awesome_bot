import { readingReferences } from '../src/tools/reading-references';
import { formatHybrid } from '../src/tools/history-hybrid';
import { createHistoryFormatter } from '../src/core/context/format';
import { expect, test, vi } from 'vitest';
import { historyTools } from '../src/tools/history';
import type { ContextRecord } from '../src/storage/context-types';
import type { HistorySelection } from '../src/storage/context-reader';
import { createToolRegistry } from '../src/tools/registry';
import { messageInputCost } from '../src/core/context/budget';
import { createContextAuthority } from '../src/core/authorization/context';
import type { ConnectionScope } from '../src/contracts/index';
import { FakeAdapter } from './helpers/fake-adapters';

const scope = { chatId: 'test-a:room', generation: 1 } as unknown as ConnectionScope;
const callId = 'вызов';
const cost = (text: string) =>
  messageInputCost(Buffer.byteLength(JSON.stringify({ role: 'tool', callId, text })));
function fixture(
  texts: string[],
  found = texts.length,
  references?: ReturnType<typeof readingReferences<number>>,
) {
  const userId = 'test-a:actor';
  const rows: ContextRecord[] = texts.map((text, i) => ({
    chatId: scope.chatId,
    id: texts.length - i,
    messageId: String(i),
    userId,
    role: 'user',
    authorName: 'Я',
    timestamp: 100,
    purpose: 'conversation',
    text,
    truncated: false,
  }));
  const read = vi.fn((_scope: ConnectionScope, q: HistorySelection) => ({
    found,
    rows: rows.slice(0, q.limit),
    countsCurrent: () => true,
  }));
  const principal = createContextAuthority(userId).create({ scope, userId });
  const registry = createToolRegistry(
    historyTools({
      principal,
      ...(references && { references, thread: () => rows }),
      group: true,
      timezone: 'UTC',
      cutoffId: 99,
      author: (ref) => (ref === 'current' ? { author: userId } : undefined),
      read,
    }),
    {
      chatId: scope.chatId,
      platform: 'test-a',
      userId,
      isAdmin: false,
      adapter: new FakeAdapter('test-a'),
      authorization: principal,
    },
    () => true,
  );
  return {
    rows,
    read,
    async call(
      args: Record<string, unknown> = {},
      name = 'history_search',
      fits?: (text: string) => boolean,
    ) {
      return registry.execute(
        { name, id: callId, arguments: JSON.stringify(args) },
        await registry.schemas(),
        false,
        fits,
      );
    },
  };
}

test('полный сериализованный ответ ограничен ровно 2048 единицами', async () => {
  const baseline = await fixture(['a']).call();
  const length = 1 + 2048 - cost(baseline.text);
  const exact = await fixture(['a'.repeat(length)]).call();
  expect(cost(exact.text)).toBe(2048);
  expect(JSON.parse(exact.text).messages[0].truncated).toBeUndefined();
  const over = await fixture(['a'.repeat(length + 1)]).call();
  expect(JSON.parse(over.text).messages[0].truncated).toBe(true);
  expect(cost(over.text)).toBeLessThanOrEqual(2048);
  const small = await fixture(['Маяк "🌊"'.repeat(250)]).call(
    {},
    'history_search',
    (text) => cost(text) <= 760,
  );
  expect(cost(small.text)).toBeLessThanOrEqual(760);
  expect(JSON.parse(small.text)).toMatchObject({
    found: 1,
    shown: 1,
    messages: [{ truncated: true }],
  });
  expect(small.sourceIds).toEqual([1]);
});
test('метаданные сохраняют полный счётчик, действуют лимит и сортировка', async () => {
  const f = fixture(['последнее', 'первое'], 7);
  for (const limit of [undefined, 1, 10000]) {
    const result = await f.call({ limit });
    expect(f.read.mock.lastCall?.[1].limit).toBe(limit === 1 ? 1 : 40);
    expect(JSON.parse(result.text).messages[0].text).toBe('последнее');
  }
  const dates = { from: '1970-01-01T00:00:00Z', to: '1970-01-02T03:00:00+03:00' };
  const period = await f.call(dates, 'history_period');
  expect(JSON.parse(period.text).messages.map((m: { text: string }) => m.text)).toEqual([
    'первое',
    'последнее',
  ]);
  expect(f.read.mock.lastCall?.[1]).toMatchObject({ from: 0, to: 86400000 });
  const metadata = await f.call({}, 'history_search', (text) => JSON.parse(text).shown === 0);
  expect(JSON.parse(metadata.text)).toMatchObject({ found: 7, shown: 0 });
  expect(metadata.sourceIds).toEqual([]);
  expect((await f.call({}, 'history_search', () => false)).budgetExhausted).toBe(true);
  expect(JSON.parse((await fixture([]).call()).text)).toMatchObject({ found: 0, shown: 0 });
});
test('валидация дат, области и автора происходит до чтения', async () => {
  const f = fixture([]);
  const to = '2026-02-28T23:59:00Z';
  for (const from of ['2026-02-01T00:00:00', '2026-02-30T00:00:00Z', to, '2026-03-01T00:00:00Z']) {
    expect((await f.call({ from, to }, 'history_period')).outcome).toBe('failed');
  }
  expect((await f.call({ to }, 'history_period')).outcome).toBe('denied');
  expect((await f.call({ chatId: 'test-a:other' })).outcome).toBe('denied');
  expect(JSON.parse((await f.call({ author: 'Саша' })).text).clarify).toBeTruthy();
  expect(f.read).not.toHaveBeenCalled();
});

test('короткий бюджет гибридной выдачи оставляет позднюю отмену и отмечает пропущенные ответы', () => {
  const row = (id: number, text: string): ContextRecord => ({
    id,
    chatId: scope.chatId,
    messageId: 'p' + id,
    userId: 'test-a:actor',
    authorName: 'Я',
    role: 'user',
    timestamp: id,
    purpose: 'conversation',
    text,
    truncated: false,
  });
  const hits = [
    {
      message: row(1, 'Предлагаю встретиться'),
      replies: [row(3, 'Отмена'), row(2, 'Договорились')],
      replyCount: 2,
    },
  ];
  const result = formatHybrid(
    { hits, found: 1, coverage: 'partial', current: () => true },
    createHistoryFormatter(true, 'UTC'),
    2,
    null,
    null,
    (text) => cost(text) <= 2048,
  );
  expect(JSON.parse(result.text)).toMatchObject({
    found: 1,
    shown: 1,
    incompleteReplies: true,
    coverage: 'partial',
    messages: [{ ref: 'm1' }, { replyTo: 'm1', text: 'Отмена' }],
  });
  expect(result.sourceIds).toEqual([1, 3]);
  const long = [{ message: row(5, '🌊'.repeat(10000)), replies: [], replyCount: 0 }];
  const clipped = formatHybrid(
    { hits: long, found: 1, coverage: 'unavailable', current: () => true },
    createHistoryFormatter(true, 'UTC'),
    40,
    null,
    null,
    (text) => cost(text) <= 500,
  );
  expect(cost(clipped.text)).toBeLessThanOrEqual(500);
  expect(JSON.parse(clipped.text).messages[0].truncated).toBe(true);
});

test('поиск и гибридная выдача сохраняют авторов вместе со ссылками и отсеивают скрытые цели', async () => {
  const refs = readingReferences<number>();
  const f = fixture(['Выбираю второй', 'Пикник', 'Запись без номера'], 3, refs);
  const [reply, parent, legacy] = f.rows;
  f.rows[0] = {
    ...reply!,
    authorNumber: 1,
    authorName: 'Саша',
    replyToMessageId: parent!.messageId,
  };
  f.rows[1] = { ...parent!, authorNumber: 2, authorName: 'Саша' };
  const partial = await f.call({}, 'history_search', (text) => JSON.parse(text).shown < 2);
  expect(JSON.parse(partial.text).messages[0]).not.toHaveProperty('replyTo');
  expect(refs.resolve(refs.preview(parent!.id))).toBeUndefined();
  expect(refs.issued()).toHaveLength(1);
  const full = await f.call();
  const { messages } = JSON.parse(full.text);
  expect(messages[0]).toMatchObject({ authorLabel: 'u1', replyTo: messages[1].ref });
  expect(messages[1]).toMatchObject({ authorLabel: 'u2' });
  expect(messages[2]).not.toHaveProperty('authorLabel');
  expect(refs.resolve(messages[1].ref)).toBe(parent!.id);
  expect(full.sourceIds).toEqual([reply!.id, parent!.id, legacy!.id]);
  const hybrid = formatHybrid(
    {
      found: 1,
      coverage: 'complete',
      current: () => true,
      hits: [{ message: f.rows[1]!, replies: [f.rows[0]!], replyCount: 1 }],
    },
    createHistoryFormatter(true, 'UTC'),
    2,
    null,
    null,
    (text) => cost(text) <= 2048,
    refs.issue,
  );
  expect(JSON.parse(hybrid.text).messages).toMatchObject([
    { authorLabel: 'u2', ref: messages[1].ref },
    { authorLabel: 'u1', replyTo: messages[1].ref },
  ]);
  expect(cost(hybrid.text)).toBeLessThanOrEqual(2048);
});

test('чтение от середины сохраняет исходную реплику и учитывает полноту и связи', async () => {
  const refs = readingReferences<number>(),
    f = fixture(['станция', 'там', 'место'], 3, refs);
  const ref = refs.issue(3);
  f.rows[0] = { ...f.rows[0]!, replyToMessageId: '1' };
  f.rows[1] = { ...f.rows[1]!, replyToMessageId: '2' };
  const result = await f.call({ ref, parents: 2 }, 'history_read');
  const data = JSON.parse(result.text);
  expect(data.origin).toBe(ref);
  expect(data.incomplete).toBe(false);
  expect(data.messages[0].replyTo).toBe(data.messages[1].ref);
  expect(data.messages[1].replyTo).toBe(data.messages[2].ref);
  expect(result.current?.()).toBe(true);
  f.rows[1] = { ...f.rows[1]!, replyToMessageId: 'hidden' };
  expect(result.current?.()).toBe(false);
  const limited = JSON.parse(
    (await f.call({ ref, parents: 2 }, 'history_read', (text) => JSON.parse(text).shown <= 1)).text,
  );
  expect(limited).toMatchObject({ origin: ref, incomplete: true, shown: 1 });
  expect(limited.messages[0].replyTo).toBeUndefined();
});
