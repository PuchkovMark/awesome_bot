import { setTimeout as delay } from 'node:timers/promises';
import { expect, test, vi } from 'vitest';
import { messagePhotoDisclosure } from '../src/core/chat-onboarding/introduction-text';
import type { LlmRequest, LlmResult } from '../src/llm/types';
import { answer, fixture, group, peer, until } from './helpers/application-response-fixture';
import { photoAttachment, photoResponse, testPhotoBytes } from './helpers/vk-photos';

const config = { model: 'deepseek-v4.1-flash', threshold: 50 } as const;
type App = Awaited<ReturnType<typeof fixture>>;

function submitPhoto(app: App, text: string, photo: number, destination = peer, cmid?: number) {
  return app.submit(
    text,
    destination === peer ? 42 : destination,
    undefined,
    destination,
    false,
    cmid,
    [photoAttachment(photo)],
  );
}

function question(text: string) {
  return `[club${group}|Пенёк] ${text}`;
}

function imageOf(request: LlmRequest) {
  for (const message of request.messages)
    if (message.role === 'user' && message.image) return message.image;
}

const missingPhotoReply = 'Снимок от меня ускользнул. Пришли его ещё разок?';
function unavailablePhoto(app: App) {
  app.complete.mockImplementation(async (request) => {
    expect(imageOf(request)).toBeUndefined();
    expect(JSON.stringify(request)).toMatch(/фото|снимок/iu);
    return { ...answer, text: missingPhotoReply };
  });
}

function replies(app: App, id: number, destination = peer) {
  return app.sends.filter(
    (message) =>
      message.peer_id === destination && message.reply_message?.conversation_message_id === id,
  );
}

test('медленное чтение и загрузка фото из ответа укладываются в общий срок подготовки', async () => {
  let waited = false;
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    await delay(2_100, undefined, { signal: init?.signal ?? undefined });
    return photoResponse();
  });
  const app = await fixture({
    ...config,
    photoFetch: fetch,
    async beforeVkRequest(method, params) {
      if (
        !waited &&
        method === 'messages.getByConversationMessageId' &&
        String(params.conversation_message_ids).includes(',')
      ) {
        waited = true;
        await delay(750);
      }
    },
  });
  try {
    const source = submitPhoto(app, '', 5);
    await app.journaled(source);
    const id = app.submit(question('Посмотри картинку и найди все слова'), 41, app.message(source));
    const result = await app.trace(id, 10_000);
    expect(waited).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(app.complete).toHaveBeenCalledTimes(1);
    expect(imageOf(app.complete.mock.calls[0]![0])?.base64).toBe(testPhotoBytes[0]);
    expect(result.payload.publication.status).toBe('delivered');
    expect(replies(app, id)).toHaveLength(1);
    expect(replies(app, id)[0]?.text).toBe(answer.text);
  } finally {
    await app.close();
  }
}, 15_000);

test('передаёт выбранное фото при обращении по имени и упоминанию и предпочитает фото самого вопроса', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url) =>
    photoResponse(String(url).includes('/6.png') ? 1 : 0),
  );
  const assess = vi.fn(async (request: LlmRequest): Promise<LlmResult> => {
    const data = JSON.parse(request.messages[0]!.text!);
    return {
      ...answer,
      text: data.исходная.текст === 'Пенёк, что здесь?' ? 'ответить' : 'промолчать',
    };
  });
  const app = await fixture({
    ...config,
    photoFetch: fetch,
    groupReplyClient: { complete: assess },
  });
  try {
    const first = submitPhoto(app, '', 5);
    const second = submitPhoto(app, '', 6);
    await app.journaled(second);
    expect(fetch).not.toHaveBeenCalled();

    const byName = app.submit('Пенёк, что здесь?', 41, app.message(first));
    await app.trace(byName);
    const byMention = app.submit(question('Что здесь?'), 41, app.message(second));
    await app.trace(byMention);
    const ownName = submitPhoto(app, 'Пенёк, что здесь?', 5);
    await app.trace(ownName);
    const ownMention = submitPhoto(app, question('Что здесь?'), 6);
    await app.trace(ownMention);
    const priority = app.submit(
      question('Что здесь?'),
      41,
      app.message(first),
      peer,
      false,
      undefined,
      [photoAttachment(6), { type: 'doc' }],
    );
    await app.trace(priority);
    for (const [id, route] of [
      [byName, 'name'],
      [byMention, 'mention'],
      [ownName, 'name'],
      [ownMention, 'mention'],
      [priority, 'mention'],
    ] as const) {
      expect((await app.trace(id)).payload).toMatchObject({
        route: { kind: route },
        publication: { status: 'delivered' },
      });
      expect(replies(app, id)).toHaveLength(1);
    }
    expect(app.complete.mock.calls.map(([request]) => imageOf(request)?.base64)).toEqual(
      [0, 1, 0, 1, 1].map((index) => testPhotoBytes[index]),
    );
    expect(
      app.db
        .prepare(
          "SELECT sum(image_requests) FROM chat_metrics_buckets WHERE grain='day' AND chat_id=?",
        )
        .pluck()
        .get(app.scope.chatId),
    ).toBe(5);
    for (const [id, source] of [
      [byMention, 'reply'],
      [ownMention, 'message'],
    ] as const)
      expect((await app.trace(id)).payload.media).toContainEqual({
        operation: 'photo_model',
        outcome: 'started',
        source,
      });
    expect(fetch).toHaveBeenCalledTimes(5);
    expect(assess).toHaveBeenCalledTimes(2);
    for (const [request] of assess.mock.calls) {
      expect(imageOf(request)).toBeUndefined();
      const data = JSON.parse(request.messages[0]!.text!);
      expect(data.цитата).toBeNull();
    }
    const sqlite = app.db.serialize().toString('utf8');
    for (const secret of ['private-photo-key', 'private-access-key', ...testPhotoBytes])
      expect(sqlite).not.toContain(secret);
  } finally {
    await app.close();
  }
});

test('в личке работают оба варианта без имени и после доставленного уведомления', async () => {
  const destination = 51;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => photoResponse());
  const app = await fixture({
    ...config,
    photoFetch: fetch,
    profileNotice: 'Тестовая версия уведомления о профиле.',
  });
  try {
    app.submit('Привет', destination, undefined, destination);
    await until(() =>
      expect(
        app.sends.some(
          (row) => row.peer_id === destination && row.text.includes(messagePhotoDisclosure),
        ),
      ).toBe(true),
    );
    const own = submitPhoto(app, 'Что на фото?', 5, destination);
    await app.trace(own, 1800, destination);
    const replied = app.submit(
      'Что на фото?',
      destination,
      app.message(own, destination),
      destination,
    );
    for (const id of [own, replied]) {
      expect((await app.trace(id, 1800, destination)).payload).toMatchObject({
        route: { kind: 'direct_message' },
        publication: { status: 'delivered' },
      });
      expect(replies(app, id, destination)).toHaveLength(1);
    }
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(app.complete.mock.calls.filter(([request]) => imageOf(request))).toHaveLength(2);
  } finally {
    await app.close();
  }
});

test('имя в цитате, обращение к автору, чужой текст и режимы паузы не запускают загрузку', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => photoResponse());
  const app = await fixture({ ...config, photoFetch: fetch });
  try {
    const photo = submitPhoto(app, '«Пенёк, что здесь?»', 5);
    const text = app.submit('Запись без фото', 42);
    const unaddressed = [
      app.submit('Ира, что здесь?', 41, app.message(photo)),
      app.submit('Ира спросила «Пенёк, что здесь?»', 41, app.message(photo)),
      app.submit('Пенёк, что здесь?', 41, app.message(text)),
      app.submit('Пенёк, что здесь?', 41, app.message(photo), peer, true),
      app.submit('Пенёк, [id42|Ира], что здесь?', 41, app.message(photo)),
    ];
    await app.journaled(unaddressed.at(-1)!);
    await app.storage.chats.update(app.scope, { responseMode: 'silent' });
    const silent = submitPhoto(app, question('Что здесь?'), 5);
    await app.journaled(silent);
    await app.storage.chats.update(app.scope, { enabled: false });
    const disabled = submitPhoto(app, question('Что здесь?'), 5);
    await app.emptyPoll();
    expect(
      app.db
        .prepare('SELECT 1 FROM messages WHERE chat_id=? AND platform_message_id=?')
        .get(app.scope.chatId, String(disabled)),
    ).toBeUndefined();
    expect(fetch).not.toHaveBeenCalled();
    expect(app.sends).toHaveLength(0);
  } finally {
    await app.close();
  }
});

test('старая версия уведомления не допускает передачу фото', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => photoResponse());
  const app = await fixture({ ...config, photoFetch: fetch });
  unavailablePhoto(app);
  try {
    app.db.prepare("UPDATE disclosure_publications SET text='Предыдущее уведомление'").run();
    const id = submitPhoto(app, question('Что здесь?'), 5);
    const trace = await app.trace(id);
    expect(trace.payload).toMatchObject({
      preparationFailure: 'photo_not_disclosed',
      model: { invoked: 'yes' },
      publication: { status: 'delivered' },
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(app.complete).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
});

test('восстанавливает тип старого одиночного вложения только из выбранной записи VK', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => photoResponse());
  const app = await fixture({ ...config, photoFetch: fetch });
  try {
    const photo = submitPhoto(app, '', 5);
    await app.journaled(photo);
    app.db
      .prepare(
        'DELETE FROM message_photos WHERE chat_id=? AND message_id=(SELECT id FROM messages WHERE chat_id=? AND platform_message_id=?)',
      )
      .run(app.scope.chatId, app.scope.chatId, String(photo));
    const id = app.submit(question('Что на старом фото?'), 41, app.message(photo));
    await app.trace(id);
    expect(replies(app, id)[0]?.text).toBe(answer.text);
    expect(app.complete.mock.calls.map(([request]) => imageOf(request)?.base64)).toEqual([
      testPhotoBytes[0],
    ]);
  } finally {
    await app.close();
  }
});

test('отозванное фото в момент публикации заменяет описание сообщением об ошибке', async () => {
  const app = await fixture({ ...config, photoFetch: async () => photoResponse() });
  const response = Promise.withResolvers<LlmResult>();
  unavailablePhoto(app);
  try {
    const parent = submitPhoto(app, '', 5);
    await app.journaled(parent);
    app.complete.mockImplementationOnce(() => response.promise);
    const id = app.submit(question('Что здесь?'), 41, app.message(parent));
    await until(() => expect(app.complete).toHaveBeenCalledOnce());
    app.hideVkMessage(parent);
    response.resolve(answer);
    await app.trace(id);
    expect(replies(app, id).map(({ text }) => text)).toEqual([missingPhotoReply]);
  } finally {
    response.resolve(answer);
    await app.close();
  }
});

test('при недоступном родителе на входе подтверждённая ссылка позволяет сообщить об ошибке', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => photoResponse());
  const app = await fixture({ ...config, photoFetch: fetch });
  unavailablePhoto(app);
  try {
    const first = submitPhoto(app, '', 5);
    const available = submitPhoto(app, '', 6);
    await app.journaled(available);
    const parent = app.message(first);
    app.hideVkMessage(first);
    const id = app.submit(question('Что было на картинке?'), 41, parent);
    expect((await app.trace(id)).payload).toMatchObject({
      preparationFailure: 'photo_unavailable',
      model: { invoked: 'yes' },
      publication: { status: 'delivered' },
    });
    expect(replies(app, id).map(({ text }) => text)).toEqual([missingPhotoReply]);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test('одинаковые локальные номера фото в соседних беседах изолированы', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async (url) =>
    photoResponse(String(url).includes('/6.png') ? 1 : 0),
  );
  const app = await fixture({ ...config, photoFetch: fetch });
  try {
    const other = peer + 1;
    await app.connectGroup(other);
    const parent = submitPhoto(app, '', 5, peer, 71);
    const neighbor = app.submit('', 42, undefined, other, false, 71, [photoAttachment(6)]);
    await app.journaled(parent);
    await until(() =>
      expect(
        app.db
          .prepare("SELECT 1 FROM messages WHERE chat_id=? AND platform_message_id='71'")
          .get(`vk:${other}`),
      ).toBeDefined(),
    );
    const first = app.submit(question('Что здесь?'), 41, app.message(parent));
    await app.trace(first);
    const second = app.submit(question('Что здесь?'), 41, app.message(neighbor, other), other);
    expect((await app.trace(second, 1800, other)).payload.publication.status).toBe('delivered');
    expect(app.complete.mock.calls.map(([request]) => imageOf(request)?.base64)).toEqual(
      testPhotoBytes,
    );
  } finally {
    await app.close();
  }
});

test('принятый до перезапуска вопрос сохраняет фото, повтор VK даёт одну доставку', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => photoResponse());
  const app = await fixture({ ...config, photoFetch: fetch });
  const preceding = Promise.withResolvers<LlmResult>();
  try {
    const parent = submitPhoto(app, '', 5);
    await app.journaled(parent);
    app.complete.mockImplementationOnce(() => preceding.promise);
    app.submit(question('Обычный вопрос без фото'));
    await until(() => expect(app.complete).toHaveBeenCalledOnce());
    const id = app.submit(question('Что здесь?'), 41, app.message(parent));
    await until(() =>
      expect(
        app.db
          .prepare(
            'SELECT j.state FROM queue_jobs j JOIN messages m ON m.id=j.message_id WHERE m.chat_id=? AND m.platform_message_id=?',
          )
          .get(app.scope.chatId, String(id)),
      ).toEqual({ state: 'queued' }),
    );
    expect(fetch).not.toHaveBeenCalled();
    await app.restart(true);
    preceding.resolve(answer);
    app.replay(id);
    await app.trace(id);
    expect(replies(app, id).map(({ text }) => text)).toEqual([answer.text]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(app.complete.mock.calls.filter(([request]) => imageOf(request))).toHaveLength(1);
  } finally {
    preceding.resolve(answer);
    await app.close();
  }
});

test('смена доступности до повтора отменяет вторую отправку модели', async () => {
  const app = await fixture({ ...config, photoFetch: async () => photoResponse() });
  unavailablePhoto(app);
  try {
    const parent = submitPhoto(app, '', 5);
    await app.journaled(parent);
    app.complete.mockImplementationOnce(async () => {
      app.hideVkMessage(parent);
      return { kind: 'error', code: 'server', message: 'Сбой' };
    });
    const id = app.submit(question('Что здесь?'), 41, app.message(parent));
    expect((await app.trace(id, 2500)).payload).toMatchObject({
      preparationFailure: 'photo_unavailable',
      summary: { attempts: 1 },
    });
    expect(app.complete.mock.calls.filter(([request]) => imageOf(request))).toHaveLength(1);
    expect(replies(app, id).map(({ text }) => text)).toEqual([missingPhotoReply]);
  } finally {
    await app.close();
  }
});

test('после инструмента основная модель снова получает фото с резервом, загрузка остаётся одна', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => photoResponse());
  const app = await fixture({ ...config, photoFetch: fetch });
  try {
    await app.journaled(app.submit('Запись о маяке.'));
    app.complete.mockResolvedValueOnce({
      kind: 'tool_calls',
      calls: [{ id: 'one', name: 'history_search', arguments: '{"query":"маяке","limit":1}' }],
      text: null,
      usage: { input: 101, output: 1 },
    });
    const id = submitPhoto(app, question('Что здесь?'), 5);
    expect((await app.trace(id)).payload).toMatchObject({
      summary: { attempts: 2, usage: { input: { knownTokens: 102 } } },
      publication: { status: 'delivered' },
    });
    expect(fetch).toHaveBeenCalledOnce();
    const [first, second] = app.complete.mock.calls.map(([request]) => request);
    expect(first && imageOf(first)).toMatchObject({ base64: testPhotoBytes[0] });
    expect(second && imageOf(second)).toMatchObject({ base64: testPhotoBytes[0] });
    expect(second?.messages.some(({ role }) => role === 'tool')).toBe(true);
  } finally {
    await app.close();
  }
});

test('исчезновение источника во время загрузки закрывает допуск к модели', async () => {
  const blob = Promise.withResolvers<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>(() => blob.promise);
  const app = await fixture({ ...config, photoFetch: fetch });
  unavailablePhoto(app);
  try {
    const parent = submitPhoto(app, '', 5);
    await app.journaled(parent);
    const id = app.submit(question('Что здесь?'), 41, app.message(parent));
    await until(() => expect(fetch).toHaveBeenCalledOnce());
    app.hideVkMessage(parent);
    blob.resolve(photoResponse());
    await app.trace(id);
    expect(app.complete).toHaveBeenCalledOnce();
    expect(replies(app, id).map(({ text }) => text)).toEqual([missingPhotoReply]);
  } finally {
    blob.resolve(photoResponse());
    await app.close();
  }
});

function albumOf(request: LlmRequest) {
  return request.messages.flatMap((message) =>
    message.role === 'user' && message.images ? [message.images] : [],
  )[0];
}

test.each([2, 9])(
  'передаёт %i фото одним вопросом, сохраняет пропуски, порядок и повтор',
  async (count) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async (input) => {
      const id = Number(new URL(String(input)).pathname.slice(1, -4));
      return id === 3 ? new Response('недоступно', { status: 403 }) : photoResponse(id % 2);
    });
    const app = await fixture({ ...config, modelContextTokens: 64000, photoFetch: fetch });
    try {
      const source = Array.from({ length: count }, (_, index) => (index === 6 ? 2 : index + 1));
      const id = app.submit(
        question('Сопоставь ракурсы, где читается маркировка?'),
        41,
        undefined,
        peer,
        false,
        undefined,
        source.map((id) => photoAttachment(id)),
      );
      const trace = await app.trace(id, 8000);
      const request = app.complete.mock.calls[0]![0];
      expect(request.system).toContain('номера фото');
      expect(albumOf(request)?.map((image) => image?.base64)).toEqual(
        source.map((id) => (id === 3 ? undefined : testPhotoBytes[id % 2])),
      );
      expect(imageOf(request)).toBeUndefined();
      expect(JSON.stringify(request)).not.toContain('private-photo-key');
      expect(fetch).toHaveBeenCalledTimes(new Set(source).size);
      expect(trace.payload.publication.status).toBe('delivered');
      expect(replies(app, id)).toHaveLength(1);
      expect(JSON.stringify(trace.payload)).not.toContain(testPhotoBytes[0]);
      app.replay(id);
      await app.emptyPoll();
      expect(replies(app, id)).toHaveLength(1);
    } finally {
      await app.close();
    }
  },
);

test.each([peer, 51])(
  'ответ на серию доступен только после новых условий, чат %i',
  async (destination) => {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => photoResponse());
    const app = await fixture({
      ...config,
      photoFetch: fetch,
      modelContextTokens: 64000,
      profileNotice: 'Тестовая версия уведомления.',
    });
    try {
      if (destination !== peer) {
        const greeting = app.submit('Привет', destination, undefined, destination);
        await until(() =>
          expect(
            app.sends.some(
              (row) => row.peer_id === destination && row.text.includes(messagePhotoDisclosure),
            ),
          ).toBe(true),
        );
        await app.trace(greeting, 8000, destination);
      }
      const author = destination === peer ? 42 : destination;
      const query = destination === peer ? question('Что на фото 2?') : 'Что на фото 2?';
      const original = app.submit(query, author, undefined, destination, false, undefined, [
        photoAttachment(1),
        photoAttachment(2),
      ]);
      await app.trace(original, 8000, destination);
      const id = app.submit(query, author, app.message(original, destination), destination);
      await app.trace(id, 8000, destination);
      expect(app.complete.mock.calls.filter(([req]) => albumOf(req))).toHaveLength(2);
      expect(fetch).toHaveBeenCalledTimes(4);
      app.db
        .prepare("UPDATE disclosure_publications SET text='Прежнее уведомление об одном снимке'")
        .run();
      const blocked = app.submit(query, author, app.message(original, destination), destination);
      await app.trace(blocked, 8000, destination);
      expect(fetch).toHaveBeenCalledTimes(4);
      expect(app.complete.mock.calls.filter(([req]) => albumOf(req))).toHaveLength(2);
    } finally {
      await app.close();
    }
  },
);

test('до загрузки десяти фото просит выбрать до девяти без передачи части серии', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const app = await fixture({ ...config, photoFetch: fetch });
  try {
    const id = app.submit(
      question('Сравни все фото.'),
      41,
      undefined,
      peer,
      false,
      undefined,
      Array.from({ length: 10 }, (_, index) => photoAttachment(index + 1)),
    );
    await app.trace(id, 8000);
    expect(fetch).not.toHaveBeenCalled();
    expect(app.complete.mock.calls.some(([req]) => albumOf(req) || imageOf(req))).toBe(false);
    expect(
      replies(app, id)
        .map((row) => row.text)
        .join(' '),
    ).toContain('до 9');
  } finally {
    await app.close();
  }
});

test.each(['источник удалён', 'фото №2 закрыто', 'нет копий фото №2'])(
  'старое описание серии не уходит в чат, когда %s',
  async (mode) => {
    const app = await fixture({
      ...config,
      modelContextTokens: 64000,
      photoFetch: async (input) => photoResponse(String(input).includes('/6.png') ? 1 : 0),
    });
    const result = Promise.withResolvers<LlmResult>();
    try {
      const second = photoAttachment(6);
      const source = app.submit('', 42, undefined, peer, false, undefined, [
        photoAttachment(5),
        second,
      ]);
      await app.journaled(source);
      app.complete.mockImplementationOnce(() => result.promise);
      const id = app.submit(question('Что на втором снимке?'), 42, app.message(source));
      await until(() => expect(app.complete).toHaveBeenCalledOnce());
      expect(albumOf(app.complete.mock.calls[0]![0])?.map((image) => image?.base64)).toEqual(
        testPhotoBytes,
      );
      if (mode === 'фото №2 закрыто') Object.assign(second.photo, { can_view: 0 });
      else if (mode === 'нет копий фото №2') second.photo.sizes.length = 0;
      else app.hideVkMessage(source);
      result.resolve({ ...answer, text: 'Скрытая маркировка.' });
      await app.trace(id, 8000);
      expect(JSON.stringify(replies(app, id))).not.toContain('Скрытая маркировка.');
    } finally {
      result.resolve(answer);
      await app.close();
    }
  },
);

test('после отзыва самого вопроса ни описание, ни ошибка не публикуются', async () => {
  const app = await fixture({ ...config, photoFetch: async () => photoResponse() });
  const response = Promise.withResolvers<LlmResult>();
  try {
    app.complete.mockImplementationOnce(() => response.promise);
    const id = submitPhoto(app, question('Что здесь?'), 5);
    await until(() => expect(app.complete).toHaveBeenCalledOnce());
    app.hideVkMessage(id);
    response.resolve(answer);
    expect((await app.trace(id)).payload.publication.status).toBe('suppressed');
    expect(replies(app, id)).toHaveLength(0);
  } finally {
    response.resolve(answer);
    await app.close();
  }
});

test('замена поколения во время загрузки отменяет вызов и доставку по прежнему фото', async () => {
  const blob = Promise.withResolvers<Response>();
  const fetch = vi.fn<typeof globalThis.fetch>(() => blob.promise);
  const app = await fixture({ ...config, photoFetch: fetch });
  try {
    const id = submitPhoto(app, question('Что здесь?'), 5);
    await until(() => expect(fetch).toHaveBeenCalledOnce());
    app.membership('chat_kick_user', 73, -group);
    app.membership('chat_invite_user', 73, -group);
    await until(() => {
      const connection = app.db
        .prepare('SELECT state,generation FROM chat_connections WHERE chat_id=?')
        .get(app.scope.chatId);
      expect(connection).toMatchObject({ state: 'uncertain' });
      expect(connection).not.toMatchObject({ generation: app.scope.generation });
    });
    blob.resolve(photoResponse());
    await app.connectGroup(peer);
    app.replay(id);
    await app.emptyPoll();
    expect(app.complete).not.toHaveBeenCalled();
    expect(replies(app, id)).toHaveLength(0);
    expect(
      app.db
        .prepare('SELECT count(*) FROM message_photos WHERE generation=?')
        .pluck()
        .get(app.scope.generation),
    ).toBe(0);
  } finally {
    blob.resolve(photoResponse());
    await app.close();
  }
});
