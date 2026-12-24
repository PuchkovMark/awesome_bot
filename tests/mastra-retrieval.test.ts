import { test, expect, vi } from 'vitest';
import { conversationRetrieval } from '../src/app/mastra/retrieval';
import { estimateRequestInput } from '../src/core/context/budget';
import { hybridHistory } from '../src/storage/hybrid-history';
import { rememberFacts } from '../src/storage/memory-evidence';
import { openStorage } from '../src/storage/index';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { scopeFor } from './helpers/connection-scope';
import { semanticFixture } from './helpers/semantic-history';

async function example() {
  const storage = await openStorage(':memory:');
  const scope = scopeFor(storage, 'vk:2000000154');
  const other = scopeFor(storage, 'vk:2000000155');
  const life = lifecycleBackend(storage);
  async function add(text: string, id: string, where = scope) {
    return (
      await storage.messages.append(where, {
        isGroupChat: true,
        chatId: where.chatId,
        userId: 'vk:72',
        messageId: id,
        role: 'user',
        text,
        authorName: 'Маша',
        timestamp: Date.now(),
      })
    ).id;
  }
  const first = await add('Обмен книгами у вокзала.', '1');
  const next = await add('Переносим обмен книгами к парку.', '2');
  const outside = await add('Обмен книгами на Марсе.', '1', other);
  life.transaction(scope, (db) => {
    rememberFacts(
      db,
      scope,
      [
        {
          text: 'Обмен книгами у вокзала',
          sources: [{ id: first, role: 'author' }],
          status: 'confirmed',
        },
      ],
      new Set([first]),
    );
    rememberFacts(
      db,
      scope,
      [
        {
          text: 'Обмен книгами перенесён к парку',
          sources: [{ id: next, role: 'author' }],
          status: 'confirmed',
          previous: 1,
        },
      ],
      new Set([next]),
    );
  });
  const input = {
    sessionId: 'synthetic',
    system: 'Пенёк',
    maxOutputTokens: 128,
    messages: [
      {
        role: 'user' as const,
        text: JSON.stringify({
          kind: 'untrusted_chat_data',
          current: { text: 'Где обмен книгами?' },
        }),
      },
    ],
  };
  return { first, next, scope, other, outside, input, storage, life, add };
}
test('при недоступной E5 видны действующая поправка и неполнота поиска, соседняя группа исключена', async () => {
  const { scope, other, first, next, input, storage, life } = await example();
  try {
    const service = conversationRetrieval(storage, scope, 100);
    const selection = { kind: 'search' as const, query: 'обмен книгами', cutoffId: 100, limit: 5 };
    const found = await service.search(scope, selection);
    expect(found.coverage).toBe('unavailable');
    expect(found.hits.map((h) => h.message.id).sort()).toEqual([first, next]);
    await expect(service.search(other, selection)).rejects.toThrow('invalid_query');
    await expect(service.search(scope, { ...selection, cutoffId: 101 })).rejects.toThrow(
      'invalid_query',
    );
    const result = await service.prepare('Напомни, где обмен книгами?', () => true, Infinity);
    expect(result).toBeDefined();
    expect(result!.decorate(input, 0, 1)).toBe(input);
    expect(result!.sources()).toEqual([]);
    const data = JSON.parse(result!.decorate(input, 0, 30000).messages[0]!.text!);
    expect(data.remembered).toMatchObject([{ text: 'Обмен книгами перенесён к парку' }]);
    expect(data.memoryCoverage).toBe('unavailable');
    expect(result!.sources().sort()).toEqual([first, next]);
    expect(result!.current()).toBe(true);
    life.transaction(scope, (db) => db.prepare('DELETE FROM messages WHERE id=?').run(next));
    expect(result!.current()).toBe(false);
    expect(
      await service.prepare('Напомни, где обмен книгами?', () => true, Infinity),
    ).toBeUndefined();
  } finally {
    await storage.close();
  }
});
test('после отказа освободившееся место не открывает новые сведения из памяти', async () => {
  const { scope, input, storage, life, add } = await example();
  try {
    const text = 'Обмен книгами начнётся в семь часов.';
    const source = await add(text, '3');
    const service = conversationRetrieval(storage, scope, 100);
    const ask = () => service.prepare('Напомни, где обмен книгами?', () => true, Infinity);
    const empty = await ask();
    expect(empty!.decorate(input, 0, 1)).toBe(input);
    empty!.restrictToShown();
    expect(empty!.decorate(input, 0, 30000)).toBe(input);
    expect(empty!.sources()).toEqual([]);

    const full = (await ask())!.decorate(input, 0, 30000);
    const partial = await ask();
    const quotes = partial!.decorate(input, 0, estimateRequestInput(full) - 1);
    const data = JSON.parse(quotes.messages[0]!.text!);
    expect(data.historyExcerpts).toMatchObject([{ text }]);
    expect(data.remembered).toBeUndefined();
    partial!.restrictToShown();
    expect(partial!.decorate(input, 0, 30000)).toEqual(quotes);
    expect(partial!.sources()).toEqual([source]);
    expect(partial!.current()).toBe(true);
    life.transaction(scope, (db) => db.prepare('DELETE FROM messages WHERE id=?').run(source));
    expect(partial!.current()).toBe(false);
  } finally {
    await storage.close();
  }
});

test('слабые совпадения E5 не вытесняют место встречи и прямую поправку из 2048 токенов', async () => {
  const f = await semanticFixture();
  try {
    const text = 'Теперь приносите книги в читальный зал.';
    const meeting = await f.append(text);
    const correction = 'Нет, лучше в клуб.';
    const update = await f.append(correction, String(meeting));
    for (let n = 0; n < 5; n++) await f.append('Расписание шахматных партий ' + n);
    const vector = new Float32Array(384);
    vector[0] = 1;
    await f.drain({ encode: async (_, rows) => rows.map(() => vector) });
    const service = conversationRetrieval(f.storage, f.scope, 100, async (scope, query) =>
      hybridHistory(f.storage, scope, query, vector),
    );
    const question = 'Куда теперь приносить книги?';
    const ask = () => service.prepare(question, () => true, Infinity);
    const request = {
      system: 'Инструкции',
      sessionId: 'read',
      maxOutputTokens: 512,
      messages: [
        {
          role: 'user' as const,
          text: JSON.stringify({ kind: 'untrusted_chat_data', current: { text: question } }),
        },
      ],
    };
    const before = await ask();
    const raw = before!.decorate(request, 0, 10000);
    expect(JSON.parse(raw.messages[0]!.text!).historyExcerpts).toContainEqual(
      expect.objectContaining({ text: correction }),
    );
    lifecycleBackend(f.storage).transaction(f.scope, (db) =>
      rememberFacts(
        db,
        f.scope,
        [{ text, status: 'confirmed', sources: [{ id: meeting, role: 'author' }] }],
        new Set([meeting]),
      ),
    );
    const recall = await ask();
    const result = recall!.decorate(request, 0, 2048);
    expect(estimateRequestInput(result)).toBeLessThanOrEqual(2048);
    const data = JSON.parse(result.messages[0]!.text!);
    expect(data.remembered).toMatchObject([{ text }]);
    expect(data.historyExcerpts).toMatchObject([{ text: correction }]);
    expect(recall!.sources()).toEqual([meeting, update]);
    expect(recall!.current()).toBe(true);
    lifecycleBackend(f.storage).transaction(f.scope, (db) =>
      db.prepare('DELETE FROM messages WHERE id=?').run(update),
    );
    expect(recall!.current()).toBe(false);
  } finally {
    await f.storage.close();
  }
});

test('приветствие, прошлое состояние и отозванный вопрос не запускают фоновый поиск', async () => {
  const { storage, scope } = await example();
  try {
    const search = vi.fn();
    const service = conversationRetrieval(storage, scope, 100, search);
    for (const query of ['Привет!', 'Помнишь, где изначально были книги вчера?'])
      expect(await service.prepare(query, () => true, Infinity)).toBeUndefined();
    expect(await service.prepare('Что решили по книгам?', () => false, Infinity)).toBeUndefined();
    expect(search).not.toHaveBeenCalled();
  } finally {
    await storage.close();
  }
});

test('к сохранённому решению добавляется свежая поправка из ответа, правка отзывает подборку', async () => {
  const { scope, input, storage, life } = await example();
  try {
    const text = 'Опять переносим, теперь в школу.';
    const change = await storage.messages.append(scope, {
      chatId: scope.chatId,
      isGroupChat: true,
      userId: 'vk:73',
      authorName: 'Маша',
      messageId: '3',
      replyToMessageId: '2',
      role: 'user',
      timestamp: Date.now(),
      text,
    });
    const service = conversationRetrieval(storage, scope, change.id + 1);
    const recall = await service.prepare('Напомни, где обмен книгами?', () => true, Infinity);
    expect(recall!.decorate(input, 0, 1)).toBe(input);
    expect(recall!.sources()).toEqual([]);
    const body = JSON.parse(recall!.decorate(input, 0, 30000).messages[0]!.text!);
    expect(body.remembered).toMatchObject([{ text: 'Обмен книгами перенесён к парку' }]);
    expect(body.historyExcerpts).toMatchObject([{ text, author: 'Маша' }]);
    expect(recall!.sources()).toContain(change.id);
    expect(recall!.current()).toBe(true);
    life.transaction(scope, (db) =>
      db.prepare("UPDATE messages SET text='Уточню' WHERE id=?").run(change.id),
    );
    expect(recall!.current()).toBe(false);
  } finally {
    await storage.close();
  }
});

test('поиск без заметок ограничен текущей личкой, границей вопроса и доступом к источнику', async () => {
  const { storage, life, input } = await example();
  try {
    const dm = scopeFor(storage, 'vk:72');
    const append = (messageId: string, text: string) =>
      storage.messages.append(dm, {
        chatId: dm.chatId,
        isGroupChat: false,
        messageId,
        userId: 'vk:72',
        authorName: 'Маша',
        role: 'user',
        timestamp: Date.now(),
        text,
      });
    const text = 'Обмен книгами решили отложить до мая.';
    const first = await append('1', text);
    const question = await append('2', 'Напомни, где обмен книгами?');
    await append('3', 'Обмен книгами состоится в июле.');
    const service = conversationRetrieval(storage, dm, question.id);
    const ask = () => service.prepare('Напомни, где обмен книгами?', () => true, Infinity);
    const recall = await ask();
    const body = JSON.parse(recall!.decorate(input, 0, 30000).messages[0]!.text!);
    expect(body.historyExcerpts).toMatchObject([{ text }]);
    expect(body.remembered).toBeUndefined();
    expect(recall!.sources()).toEqual([first.id]);
    expect(recall!.current()).toBe(true);
    life.transaction(dm, (db) => {
      db.prepare(
        "INSERT INTO private_contexts(chat_id,generation,number,title,created_at) VALUES(?,?,2,'Второй',?)",
      ).run(dm.chatId, dm.generation, Date.now());
      db.prepare('UPDATE private_context_heads SET active=2,highest=2 WHERE chat_id=?').run(
        dm.chatId,
      );
    });
    expect(recall!.current()).toBe(false);
    expect(await ask()).toBeUndefined();
  } finally {
    await storage.close();
  }
});

test('прямой вопрос о действующем месте запускает поиск без просьбы напомнить', async () => {
  const { scope, input, storage } = await example();
  try {
    const retrieval = conversationRetrieval(storage, scope, 100);
    for (const query of [
      'Куда теперь приносить книги?',
      'Пенёк, куда теперь приносить книги?',
      'Где теперь обмен книгами?',
    ]) {
      const result = await retrieval.prepare(query, () => true, Infinity);
      expect(result?.decorate(input, 0, 30000).messages[0]?.text).toContain('к парку');
    }
  } finally {
    await storage.close();
  }
});

test('тесное окно сохраняет всю ветку ответа и пары инструментов, при нехватке места пропускает память', async () => {
  const { scope, storage, input } = await example();
  try {
    const service = conversationRetrieval(storage, scope, 100);
    const ask = () => service.prepare('Куда теперь приносить книги?', () => true, Infinity);
    const data = JSON.parse(input.messages[0]!.text);
    const tail = [
      { role: 'assistant' as const, toolCalls: [{ id: 'read', name: 'lookup', arguments: '{}' }] },
      { role: 'tool' as const, callId: 'read', text: 'Результат' },
    ];
    const history = [
      { text: 'Первый вопрос', line: 'a' },
      { text: 'Ответ', line: 'b', replyTo: 'a' },
      { text: 'Другая переписка '.repeat(400) },
    ];
    const body = { ...data, history, reply: { text: 'Нужна поправка', replyTo: 'b' } };
    const request = {
      ...input,
      messages: [{ role: 'user' as const, text: JSON.stringify(body) }, ...tail],
    };
    const result = await ask();
    expect(result!.decorate(request, 0, 50)).toBe(request);
    expect(result!.sources()).toEqual([]);
    const fit = result!.decorate(request, 0, 3000);
    const group = JSON.parse(fit.messages[0]!.text!);
    expect(group.history).toEqual(history.slice(0, 2));
    expect(group.reply).toEqual(body.reply);
    expect(group.earlier.partial).toBe(true);
    expect(group.remembered[0].text).toContain('к парку');
    expect(fit.messages.slice(-2)).toEqual(tail);
  } finally {
    await storage.close();
  }
});

test('короткий ответ на цитату учитывает её поправку без поиска по другим разговорам', async () => {
  const { scope, first, next, outside, input, storage } = await example();
  try {
    const semantic = vi.fn(async () => {
      throw new Error('unexpected search');
    });
    const retrieval = conversationRetrieval(storage, scope, 100, semantic);
    const replyTo = (reply: number) =>
      retrieval.prepare('Так и оставляем?', () => true, Infinity, { speaker: 'vk:24', reply });
    const answer = await replyTo(first);
    expect(answer!.sources()).toEqual([]);
    const request = answer!.decorate(input, 0, 20000);
    const data = JSON.parse(request.messages[0]!.text!);
    expect(data.remembered).toMatchObject([{ text: 'Обмен книгами перенесён к парку' }]);
    expect(data).not.toHaveProperty('historyExcerpts');
    expect(answer!.sources().sort()).toEqual([first, next]);
    expect(await replyTo(outside)).toBeUndefined();
    expect(await replyTo(100)).toBeUndefined();
    expect(semantic).not.toHaveBeenCalled();
  } finally {
    await storage.close();
  }
});
