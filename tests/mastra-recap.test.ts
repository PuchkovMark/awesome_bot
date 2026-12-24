import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { conversationRetrieval } from '../src/app/mastra/retrieval';
import { day, recapFixture as setup, type Packet } from './helpers/mastra-recap-fixture';

test('четыре порции по 375, пропуск обновления, пустой запуск и 4 000 готовых из 5 000', async () => {
  const f = await setup();
  try {
    const answer = ({ rows }: Packet) => ({
      facts: rows.some((r) => r[0] === 14)
        ? [
            ['Ира принесёт ключ', 14],
            ['Выбран зал Б', 6, 256],
          ]
        : [],
      changes: [],
    });
    const tick = async (now: number) =>
      f.engine.maintain({ ...f.run(answer), thresholdTokens: 1 }, day.from, now, day.timezone);
    for (let i = 0; i < 4; i++) {
      f.append(375);
      const now = day.from + 3600000 * (i + 1);
      await tick(now);
      await tick(now + 1);
      const summary = await f.direct(answer);
      expect(summary.text).toContain('Ира принесёт ключ');
      expect(summary.text).toContain('Выбран зал Б');
      expect(summary.ids).toHaveLength((i + 1) * 375);
      expect(f.packets).toHaveLength(i + 1);
    }
    expect(f.packets.map((p) => p.rows.length)).toEqual([375, 375, 375, 375]);
    expect(f.packets[0]!.rows[13]![2]).toBe('Ира');
    f.append(2500);
    await tick(day.from + 7 * 3600000);
    f.append(1000);
    const final = await f.direct(answer);
    expect(final.ids).toHaveLength(5000);
    expect(f.packets.at(-1)!.rows).toHaveLength(1000);
    expect(f.packets.at(-1)!.rows[0]![0]).toBe(4001);
    expect(final.text).toContain('Выбран зал Б');
    await tick(day.to + 1);
    const afterMidnight = f.packets.length;
    expect((await f.direct(answer)).text).toBe(final.text);
    expect(f.packets).toHaveLength(afterMidnight);
  } finally {
    await f.close();
  }
}, 120000);

test('запрос до расписания и отдельная поправка №256 сохраняют автора и проверяемое основание', async () => {
  const f = await setup();
  try {
    f.append(255);
    const initial = () => ({
      facts: [
        ['Выбран зал А', 6],
        ['Ира принесёт ключ', 14],
      ],
    });
    const tick = (ms: number) =>
      f.engine.maintain(
        { ...f.run(initial), waitMs: 25000, thresholdTokens: 900000 },
        day.from,
        day.from + ms,
        day.timezone,
      );
    await tick(20000);
    expect(f.packets).toHaveLength(0);
    await tick(25001);
    expect(f.packets).toHaveLength(1);
    f.append(1);
    const done = await f.direct(() => ({
      facts: [],
      changes: [{ id: 1, row: 256, quote: 'Исправление. Нужен зал Б.', text: 'Выбран зал Б' }],
    }));
    expect(done.text).toContain('Ира принесёт ключ');
    expect(done.text).toContain('Выбран зал Б');
    expect(done.text).not.toContain('зал А');
    expect(f.packets[1]!.rows).toHaveLength(1);
    expect(f.packets[1]!.rows[0]![0]).toBe(256);
  } finally {
    await f.close();
  }
});

test.each([
  { id: 6, file: 'first-read', count: 271 },
  { id: 14, file: 'hy4-updates', count: 250 },
])(
  'ответ №$id сохраняет согласие на просьбу и отделяет реакцию на фото',
  async ({ id, file, count }) => {
    const read = (name: string) =>
      JSON.parse(
        readFileSync(
          new URL(`../docs/reviews/materials/201/${name}.json`, import.meta.url),
          'utf8',
        ),
      );
    const { calls } = read(file) as { calls: { id: number; response: string }[] };
    const result = calls.find((call) => call.id === id)!;
    const rows = (read('messages') as [number, string, string, number][]).slice(0, count);
    const f = await setup();
    try {
      f.append(count, (n) => rows[n - 1]![2]);
      f.life.transaction(f.scope, (db) => {
        const update = db.prepare(
          'UPDATE messages SET user_id=?,author_name=?,reply_to_message_id=? WHERE chat_id=? AND id=?',
        );
        const names = [...new Set(rows.map(([, name]) => name))];
        for (const [n, name, , parent] of rows)
          update.run(
            'vk:' + (names.indexOf(name) + 1),
            name,
            parent ? String(parent) : null,
            f.scope.chatId,
            n,
          );
      });
      await expect(f.direct(() => result.response)).rejects.toThrow('unavailable');
      expect(f.store.entries(f.scope, day, 'fragment', count)).toEqual([]);
      const done = await f.direct(() => ({ facts: [['Лене понравилась фотография.', 46]] }));
      const packet = f.packets.at(-1)!;
      const remaining = packet.rows.map(([n]) => n);
      expect(remaining).toEqual(expect.arrayContaining([46, 47]));
      for (const n of [31, 32, 68]) expect(remaining).not.toContain(n);
      const kept = packet.notes.flatMap((note) => note.facts);
      expect(kept).toContainEqual([
        expect.any(Number),
        expect.stringMatching(/Олег.*два маркера/u),
        31,
        32,
      ]);
      expect(kept).toContainEqual([
        expect.any(Number),
        expect.stringMatching(/Паша предложил/u),
        68,
      ]);
      if (id === 6) {
        expect(kept).toContainEqual([
          expect.any(Number),
          expect.stringMatching(/Вера.*проектор/u),
          220,
          251,
        ]);
        expect(remaining).toContain(221);
      }
      expect(done.text.match(/Олег согласился/gu)).toHaveLength(1);
      expect(done.text).not.toMatch(/👍|поставил лайк/u);
      expect(done.ids).toHaveLength(count);
    } finally {
      await f.close();
    }
  },
  60000,
);

test('битый JSON не даёт покрытия, ошибка в одной ссылке сохраняет проверенные факты до возобновления', async () => {
  const f = await setup();
  try {
    f.append(2);
    await expect(f.direct(() => '{broken')).rejects.toThrow('unavailable');
    await expect(
      f.direct(() => ({
        facts: [
          ['Проверено', 1],
          ['Нет такого источника', 99],
        ],
      })),
    ).rejects.toThrow('unavailable');
    expect(f.store.entries(f.scope, day, 'fragment', 2)).toEqual([]);
    expect(
      f.life.transaction(f.scope, (db) =>
        db.prepare('SELECT step FROM mastra_recap_workflows').pluck().get(),
      ),
    ).toBe('incomplete');
    const done = await f.direct(() => ({ facts: [['Проверена вторая запись', 2]] }));
    expect(f.packets.at(-1)!.rows.map((r) => r[0])).toEqual([2]);
    expect(done.ids).toEqual([1, 2]);
    expect(done.text).toContain('Проверено');
    expect(done.text).toContain('Проверена вторая запись');
    expect(done.text).not.toContain('Нет такого источника');
  } finally {
    await f.close();
  }
});

test('пересказ без поля памяти и явный пропуск оставляют доступ к исходным репликам', async () => {
  const f = await setup();
  try {
    const first = 'Во вторник принесу проектор и ключ.';
    const change = 'Не смогу принести проектор.';
    f.append(1, () => first);
    await f.engine.maintain(
      {
        ...f.run(() => ({
          facts: [
            ['Саша принесёт проектор.', 1],
            ['Саша принесёт ключ.', 1],
          ],
        })),
        thresholdTokens: 1,
      },
      day.from,
      day.from + 3600000,
      day.timezone,
    );
    expect(f.memory.read(f.scope, 2)).toEqual([]);
    f.append(1, () => change);
    const done = await f.direct(() => ({
      changes: [{ id: 1, row: 2, quote: change, text: 'Саша отказался принести проектор.' }],
      facts: [],
      memory: [],
    }));
    expect(done.text).toContain('ключ');
    expect(done.text).toContain('отказался');
    expect(f.memory.read(f.scope, 3)).toEqual([]);
    const recall = await conversationRetrieval(f.storage, f.scope, 3).prepare(
      'Кто обещал принести проектор?',
      () => true,
      Infinity,
    );
    const request = {
      sessionId: 'test',
      system: 'Пенёк',
      maxOutputTokens: 128,
      messages: [{ role: 'user' as const, text: JSON.stringify({ kind: 'untrusted_chat_data' }) }],
    };
    const body = JSON.parse(recall!.decorate(request, 0, 30000).messages[0]!.text!);
    expect(body.historyExcerpts).toMatchObject([{ text: first }, { text: change }]);
    expect(body.remembered).toBeUndefined();
    expect(recall!.sources()).toEqual([1, 2]);
    expect(f.memory.read(f.scope, 3)).toEqual([]);
    expect(f.packets).toHaveLength(2);
  } finally {
    await f.close();
  }
}, 60000);

test('память и пересказ обновляются одним ответом Mastra и теряют отозванное основание', async () => {
  const f = await setup();
  try {
    const original = 'Встречаемся у фонтана.';
    const change = 'Переносим встречу к арке.';
    f.append(1, () => original);
    const initial = () => ({
      facts: [[original, 1]],
      memory: [{ row: 1, quote: original, status: 'confirmed' }],
    });
    await f.engine.maintain(
      { ...f.run(initial), thresholdTokens: 1 },
      day.from,
      day.from + 3600000,
      day.timezone,
    );
    expect(f.memory.read(f.scope, 2)).toMatchObject([{ text: original, version: 1 }]);
    f.append(1, () => change);
    const done = await f.direct((data) => {
      expect(data).toMatchObject({ remembered: [[1, 'confirmed', original, null]] });
      return {
        facts: [],
        changes: [{ id: 1, row: 2, quote: change, text: change }],
        memory: [{ row: 2, earlier: 1, quote: change, text: change, status: 'confirmed' }],
      };
    });
    expect(done.text).toContain(change);
    expect(f.packets).toHaveLength(2);
    const examples = f.instructions.map((s) => JSON.parse(s.slice(s.indexOf('{'))));
    expect(examples[0]).toMatchObject({ facts: expect.any(Array), memory: expect.any(Array) });
    expect(examples[1]).toMatchObject({
      changes: expect.any(Array),
      facts: expect.any(Array),
      memory: expect.any(Array),
    });
    const actual = f.memory.read(f.scope, 3);
    expect(actual).toMatchObject([{ text: change, version: 2 }]);
    f.life.transaction(f.scope, (db) => db.prepare('DELETE FROM messages WHERE id=1').run());
    expect(f.memory.current(f.scope, 3, actual)).toBe(false);
    expect(f.memory.read(f.scope, 3)).toEqual([]);
    expect(f.store.current(f.scope, done.entries)).toBe(false);
  } finally {
    await f.close();
  }
}, 60000);

test.each(['прямой', 'обратный'])(
  'последняя поправка совпадает в памяти и пересказе, порядок записей %s',
  async (order) => {
    const f = await setup();
    try {
      const places = [
        'Обмен книгами в библиотеке.',
        'Переносим обмен книгами в клуб.',
        'Итоговое решение. Обмен книгами будет в школе.',
      ];
      const entry = (row: number) => ({
        row,
        quote: places[row - 1],
        text: places[row - 1],
        status: 'confirmed',
        ...(row > 1 && { earlier: 1 }),
      });
      f.append(1, () => places[0]!);
      await f.engine.maintain(
        { ...f.run(() => ({ facts: [[places[0], 1]], memory: [entry(1)] })), thresholdTokens: 1 },
        day.from,
        day.from + 3600000,
        day.timezone,
      );
      f.append(2, (i) => places[i - 1]!);
      const report = await f.direct(() => ({
        facts: [],
        changes: [{ id: 1, row: 3, quote: places[2], text: places[2] }],
        memory: (order === 'прямой' ? [2, 3] : [3, 2]).map(entry),
      }));
      expect(report.text).toContain(places[2]);
      expect(f.memory.read(f.scope, 4)).toMatchObject([{ text: places[2], version: 3 }]);
      expect(f.memory.read(f.scope, 3, { historic: true })).toMatchObject([
        { text: places[1], version: 2 },
      ]);
    } finally {
      await f.close();
    }
  },
  30000,
);

test('две Иры сохраняют разные метки в соседних порциях без выдачи идентификаторов платформы', async () => {
  const f = await setup();
  try {
    const lines = [
      'Во вторник принесу проектор и ключ.',
      'Я принесу экран.',
      'Не смогу принести проектор.',
      'Встреча в 19:45, зал Б.',
    ];
    const insert = (start: number) => {
      f.append(2, (n) => lines[n - 1]!);
      f.life.transaction(f.scope, (db) => {
        for (let i = 0; i < 2; i++) {
          const author = 'vk:' + (18923 + i);
          db.prepare('INSERT OR IGNORE INTO chat_author_labels VALUES(?,?,?,?)').run(
            f.scope.chatId,
            f.scope.generation,
            author,
            23 + i,
          );
          db.prepare(
            "UPDATE messages SET author_name='Ира',user_id=? WHERE chat_id=? AND id=?",
          ).run(author, f.scope.chatId, start + i);
        }
      });
    };
    insert(1);
    const initial = () => ({
      facts: [
        ['Ира принесёт проектор.', 1],
        ['Она принесёт ключ.', 1],
        ['Другая Ира принесёт экран.', 2],
      ],
      memory: [
        { row: 1, quote: lines[0], text: lines[0], status: 'confirmed' },
        { row: 2, quote: lines[1], text: lines[1], status: 'confirmed' },
      ],
    });
    await f.engine.maintain(
      { ...f.run(initial), thresholdTokens: 1 },
      day.from,
      day.from + 3600000,
      day.timezone,
    );
    insert(3);
    const done = await f.direct(() => ({
      facts: [['Встреча в 19:45, зал Б.', 4]],
      changes: [{ id: 1, row: 3, quote: lines[2], text: 'Ира не сможет принести проектор.' }],
      memory: [{ row: 3, earlier: 2, quote: lines[2], text: lines[2], status: 'cancelled' }],
    }));
    expect(f.packets).toHaveLength(2);
    for (const packet of f.packets) {
      expect(packet.rows.map((row) => row.slice(5))).toEqual([['u23'], ['u24']]);
      expect(JSON.stringify(packet)).not.toContain('vk:');
    }
    expect(done.text).toContain('не сможет принести проектор');
    expect(done.text).toContain('экран');
    expect(done.text).toContain('ключ');
    const entries = f.memory.read(f.scope, 5);
    expect
      .soft(entries)
      .toContainEqual(expect.objectContaining({ text: 'Она принесёт ключ.', status: 'reported' }));
    expect(entries.find((e) => e.text === lines[1])?.people[0]?.number).toBe(24);
    expect(entries.find((e) => e.status === 'cancelled')).toMatchObject({
      version: 2,
      people: [{ number: 23 }],
    });
    expect(entries.some((e) => e.text === lines[0])).toBe(false);
    expect(f.packets[1]).toMatchObject({
      remembered: [
        [1, 'confirmed', lines[1], null, [['author', 'u24']]],
        [2, 'confirmed', lines[0], null, [['author', 'u23']]],
      ],
    });
  } finally {
    await f.close();
  }
});

test.each([
  ['Я принесу проектор и ключ от зала.', 'vk:1', true],
  ['Я принесу проектор и ключ от зала.', 'vk:2', false],
  ['Я принесу билеты.', 'vk:1', false],
  ['Я обещала принести билеты.', 'vk:1', false],
] as const)(
  'в памяти только итог, исходная реплика «%s», автор поправки %s',
  async (first, speaker, linked) => {
    const f = await setup();
    try {
      const withdrawn = 'Проектор не смогу принести.';
      const kept = 'Ключ от зала всё равно принесу.';
      const quote = withdrawn + ' ' + kept;
      f.append(2, (n) => (n === 1 ? first : quote));
      const db = f.life.transaction(f.scope, (d) => d);
      db.exec("UPDATE messages SET author_name='Ира'");
      db.prepare('UPDATE messages SET user_id=? WHERE id=2').run(speaker);
      await f.direct(() => ({
        facts: [
          ['Ира не сможет принести проектор.', [1, 2]],
          ['Ира всё равно принесёт ключ от зала.', [1, 2]],
        ],
        memory: [
          { row: 2, quote, text: withdrawn, status: 'cancelled' },
          { row: 2, quote, text: kept, status: 'confirmed' },
        ],
      }));
      const changes = f.memory.read(f.scope, 3);
      expect(changes).toHaveLength(2);
      expect(changes).toContainEqual(expect.objectContaining({ status: 'confirmed', text: kept }));
      const old = () => f.memory.excerpts(f.scope, 3, [1])?.sources ?? [];
      expect(old()).toEqual(linked ? [] : [1]);
      db.prepare('DELETE FROM messages WHERE id=2').run();
      expect(old()).toEqual(linked ? [] : [1]);
      expect(f.memory.read(f.scope, 3)).toEqual([]);
    } finally {
      await f.close();
    }
  },
);

test.each([
  ['Я принесу билеты.', 'Билеты принесёт, проектор нет.', false, undefined],
  ['Я настрою проектор.', 'Настроит проектор, но не принесёт.', false, undefined],
  ['Я принесу проектор.', 'Проектор принести не получится.', true, undefined],
  ['Я принесу ключ и проектор.', 'Отказ касается проектора.', true, 'Ключ в силе.'],
] as const)(
  'два источника одного факта, до отказа было «%s»',
  async (first, text, linked, kept) => {
    const f = await setup();
    try {
      const refusal = 'Не смогу принести проектор.';
      f.append(2, (n) => (n === 1 ? first : refusal));
      await f.direct(() => ({
        facts: [[text, 1, 2], ...(kept ? [[kept, 1]] : [])],
        memory: [
          { row: 1, quote: first, status: 'confirmed' },
          { row: 2, quote: refusal, status: 'cancelled' },
        ],
      }));
      const entries = f.memory.read(f.scope, 3);
      expect(entries.some((e) => e.status === 'confirmed' && e.text === first)).toBe(!linked);
      expect(entries.find((e) => e.status === 'cancelled')?.text).toBe(refusal);
      if (kept) expect(entries.some((e) => e.text === kept)).toBe(true);
    } finally {
      await f.close();
    }
  },
);

test.each([
  [
    'одна строка про отказ и новое обещание',
    'Я принесу проектор.',
    'Я принесу ключ.',
    3,
    'vk:1',
    true,
  ],
  ['ключ обещан до отказа', 'Я принесу проектор.', 'Я принесу ключ.', 4, 'vk:1', true],
  ['отказ тёзки', 'Я принесу проектор.', 'Я принесу ключ.', 3, 'vk:2', false],
  ['разные дни', 'Принесу проектор в пятницу.', 'Принесу проектор в субботу.', 4, 'vk:1', false],
  ['два возможных обещания', 'Принесу проектор.', 'Я принесу проектор.', 4, 'vk:1', false],
  ['совпадает только действие', 'Я обещала принести билеты.', 'Я принесу ключ.', 3, 'vk:1', false],
] as const)('общий факт в пересказе — %s', async (_, first, another, row, author, linked) => {
  const f = await setup();
  try {
    const refusal = 'Не смогу принести проектор.';
    const lines = [first, 'Я принесу экран.', another];
    lines.splice(row - 1, 0, refusal);
    f.append(lines.length, (n) => lines[n - 1]!);
    const db = f.life.transaction(f.scope, (d) => d);
    db.exec("UPDATE messages SET author_name='Ира'");
    db.prepare("UPDATE messages SET user_id='vk:2' WHERE id=2").run();
    db.prepare('UPDATE messages SET user_id=? WHERE id=?').run(author, row);
    await f.direct(() => ({
      facts: [
        ['Ира отказалась от проектора, но обещала принести ключ.', 4, 1, 3],
        ['Другая Ира принесёт экран.', 2],
      ],
      memory: lines
        .map((quote, i) => ({
          row: i + 1,
          quote,
          status: i + 1 === row ? 'cancelled' : 'confirmed',
        }))
        .reverse(),
    }));
    const entries = f.memory.read(f.scope, 5);
    const active = entries.filter((e) => e.status === 'confirmed').map((e) => e.text);
    expect(active.sort()).toEqual([...(linked ? [] : [first]), lines[1], another].sort());
    const cancelled = entries.find((e) => e.status === 'cancelled');
    expect(cancelled?.sources.some((s) => s.id === 1 && s.role === 'basis')).toBe(linked);
    db.prepare('DELETE FROM messages WHERE id=?').run(row);
    if (linked) expect(f.memory.excerpts(f.scope, 5, [1])).toBeUndefined();
    expect(
      f.memory
        .read(f.scope, 5)
        .map((e) => e.text)
        .sort(),
    ).toEqual(active);
  } finally {
    await f.close();
  }
});

test.each([true, false])(
  'частичный отказ внутри первой порции, авторы совпадают %s',
  async (same) => {
    const f = await setup();
    try {
      const lines = [
        'Во вторник принесу проектор и ключ.',
        'Я принесу экран.',
        'Не смогу принести проектор.',
        'Встреча в 19:45, зал Б.',
      ];
      f.append(4, (n) => lines[n - 1]!);
      f.life.transaction(f.scope, (db) => {
        db.prepare("UPDATE messages SET author_name='Ира',user_id='vk:2' WHERE id IN (2,4)").run();
        db.prepare("UPDATE messages SET author_name='Ира' WHERE id IN (1,3)").run();
        if (!same) db.prepare("UPDATE messages SET user_id='vk:2' WHERE id=3").run();
      });
      const result = {
        facts: [
          ['Ира принесёт ключ.', 1],
          ['Ира не сможет принести проектор.', 1, 3],
          ['Другая Ира принесёт экран.', 2],
          ['Встреча в 19:45, зал Б.', 4],
        ],
        changes: [],
        memory: lines
          .map((text, i) => ({
            row: i + 1,
            quote: text,
            text,
            status: i === 2 ? 'cancelled' : i === 3 ? 'reported' : 'confirmed',
          }))
          .reverse(),
      };
      const done = await f.direct(() => result);
      expect(done.text).toContain('не сможет принести проектор');
      const read = () => f.memory.read(f.scope, 5, { sources: [1] });
      expect(
        f.memory.read(f.scope, 5).some((e) => e.text === lines[1] && e.status === 'confirmed'),
      ).toBe(true);
      if (same) {
        expect(read().some((e) => e.status === 'confirmed' && e.text.includes('проектор'))).toBe(
          false,
        );
        expect(read().find((e) => e.status === 'cancelled')?.text).toBe(lines[2]);
        expect(read().some((e) => e.text.includes('ключ'))).toBe(true);
        const previous = read();
        f.life.transaction(f.scope, (db) => db.prepare('DELETE FROM messages WHERE id=3').run());
        expect(f.memory.current(f.scope, 5, previous)).toBe(false);
        expect(read().some((e) => e.status === 'confirmed' && e.text.includes('проектор'))).toBe(
          false,
        );
        expect(f.memory.excerpts(f.scope, 5, [1])).toBeUndefined();
      } else {
        expect(read()).toMatchObject([{ text: lines[0], status: 'confirmed' }]);
      }
    } finally {
      await f.close();
    }
  },
);
