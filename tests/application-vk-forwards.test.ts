import { photoAttachment, photoResponse, testPhotoBytes } from './helpers/vk-photos';
import { test, expect } from 'vitest';
import { answer, fixture, peer, mention, chat } from './helpers/application-response-fixture';
test('вложенная команда не выполняется, в подборке сохраняются только проверенные номера', async () => {
  const f = await fixture();
  try {
    const id = f.submit('Наш оригинал', 42);
    await f.journaled(id);
    const source = f.message(id);
    const q = f.submit('Держите', 41, undefined, peer, [
      source,
      source,
      { ...source, peer_id: peer + 1 },
      { ...source, from_id: 62 },
      { ...source, date: source.date - 5 },
      { text: mention + ' /выключить' },
    ]);
    await f.journaled(q);
    expect(f.complete).not.toHaveBeenCalled();
    const row = f.db
      .prepare('SELECT forwarded_sources FROM messages WHERE chat_id=? AND platform_message_id=?')
      .pluck()
      .get(chat, String(q));
    const root = f.db
      .prepare('SELECT id FROM messages WHERE chat_id=? AND platform_message_id=?')
      .pluck()
      .get(chat, String(id));
    expect(JSON.parse(String(row))).toEqual([root, null]);
  } finally {
    await f.close();
  }
});

test.each([1, 2, 7, 9])(
  'в модель попадают все выбранные оригиналы в порядке пересылки, число %i',
  async (count) => {
    const f = await fixture({ modelContextTokens: 32768 });
    try {
      const messages = [];
      for (let i = 0; i < count; i++) {
        const id = f.submit('Подсказка_' + i, 42 + (i % 2));
        await f.journaled(id);
        messages.push(f.message(id));
      }
      f.db
        .prepare(
          `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<320)
 INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) SELECT ?,'noise-'||i,'vk:57','Света','user','Совсем другая игра',? FROM n`,
        )
        .run(chat, f.start);
      await f.restart(true);
      const q = f.submit(mention + ' Что за игра?', 41, undefined, peer, [
        ...messages,
        messages[0],
      ]);
      await f.trace(q, 10000);
      const req = f.complete.mock.calls[0]![0];
      const data = JSON.parse(req.messages.at(-1)!.text!);
      expect(data.forwarded.incomplete).toBe(false);
      expect(data.forwarded.messages.map((m: { text: string }) => m.text)).toEqual(
        messages.map((m) => m.text),
      );
      expect(data.forwarded.messages[0].authorLabel).not.toBe(data.current.authorLabel);
      expect(f.sends.map((m) => m.text)).toEqual([answer.text]);
    } finally {
      await f.close();
    }
  },
);

test.each([
  [0, 'Крепость'],
  [1, 'Башня'],
] as const)('фото и текст из отдельных исходников, вариант %i', async (index, word) => {
  const f = await fixture({
    modelContextTokens: 32768,
    model: 'deepseek-v4.1-flash',
    photoFetch: async () => photoResponse(index),
    documentFetch: async () => new Response('Важный объект — ' + word),
  });
  try {
    const a = f.submit('Сравни знак и описание', 43);
    const b = f.submit('', 42, undefined, peer, false, undefined, [photoAttachment(5)]);
    const c = f.submit('Инструкция', 41, undefined, peer, false, undefined, [
      {
        type: 'doc',
        doc: { owner_id: 41, id: 9, ext: 'txt', title: '1.txt', url: 'https://docs.vk.ru/9' },
      },
    ]);
    await f.journaled(c);
    await f.trace(
      f.submit(mention + ' Что за игра?', 41, undefined, peer, [
        f.message(a),
        f.message(b),
        f.message(c),
      ]),
      14000,
    );
    const latest = f.complete.mock.calls.at(-1)![0].messages.at(-1)!;
    expect(latest.role === 'user' && latest.image?.base64).toBe(testPhotoBytes[index]);
    const data = JSON.parse(latest.text!);
    expect(f.sends.at(-1)?.text).toBe(answer.text);
    expect(data.forwarded.messages[1].image).toBe(true);
    expect(data.forwarded.messages[2].documents).toEqual(['Важный объект — ' + word]);
    expect(data.history.some((m: { text: string }) => m.text === 'Инструкция')).toBe(false);
    expect(data.forwarded.incomplete).toBe(false);
  } finally {
    await f.close();
  }
});
test('голос и скрытый оригинал учитываются раздельно', async () => {
  const f = await fixture({
    modelContextTokens: 32768,
    voice: {
      client: {
        async transcribe() {
          throw Error('уже есть текст');
        },
        async synthesize() {
          throw Error('не нужно озвучивать');
        },
      },
      fetch: async () => new Response(''),
    },
  });
  try {
    const a = f.submit('СПРЯТАННАЯ_РЕПЛИКА', 42);
    const b = f.submit('', 41, undefined, peer, false, undefined, [
      {
        type: 'audio_message',
        audio_message: {
          id: 22,
          owner_id: 41,
          duration: 2,
          transcript_state: 'done',
          transcript: 'У флага две полосы.',
          link_ogg: 'https://voice.userapi.com/22.ogg',
        },
      },
    ]);
    await f.journaled(b);
    f.db
      .prepare(
        "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES ('t',?,?,'vk:42','hide',0)",
      )
      .run(chat, f.scope.generation);
    f.db
      .prepare(
        "INSERT INTO personal_hidden_messages SELECT id,'t',1 FROM messages WHERE chat_id=? AND platform_message_id=?",
      )
      .run(chat, String(a));
    await f.trace(
      f.submit(mention + ' Признаки игры?', 43, undefined, peer, [f.message(a), f.message(b)]),
      11000,
    );
    const text = f.complete.mock.calls.at(-1)![0].messages.at(-1)!.text!;
    expect(text).not.toContain('СПРЯТАННАЯ_РЕПЛИКА');
    const data = JSON.parse(text);
    expect(data.forwarded).toMatchObject({
      incomplete: true,
      messages: [{ transcript: 'У флага две полосы.' }],
    });
    expect(data.forwarded.messages[0].authorLabel).not.toBe(data.current.authorLabel);
  } finally {
    await f.close();
  }
});
