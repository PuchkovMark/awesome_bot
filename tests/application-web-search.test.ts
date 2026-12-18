import { expect, test, vi } from 'vitest';
import { setTimeout as delay } from 'node:timers/promises';
import type { LlmRequest, LlmResult } from '../src/llm/types';
import { webSearch } from '../src/web-search/search';
import { answer, fixture, mention, until } from './helpers/application-response-fixture';
import { photoAttachment, photoResponse, testPhotoBytes } from './helpers/vk-photos';

export function call(name: string, id: string, args: object): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    usage: { input: 5, output: 5 },
    calls: [{ id, name, arguments: JSON.stringify(args) }],
  };
}

function results(request: LlmRequest) {
  if (!request.tools?.length) return JSON.parse(request.messages[0]?.text ?? '{}').evidence?.[0];
  return JSON.parse(
    request.messages.find((message) => message.role === 'tool' && message.callId === 'search')
      ?.text ?? '{}',
  );
}

test('неподтверждённая метка без текста возвращает итоговый ответ персонажу', async () => {
  const search = vi.fn(async () => []);
  const app = await fixture({ webSearch: webSearch({ serper: search }) });
  try {
    await app.storage.versions.select(
      app.scope,
      'persona',
      { area: 'global', kind: 'persona', key: 'chipsik', version: 1 },
      null,
    );
    const explanation = 'Пригодного снимка у меня сейчас нет. Кинь фотографию сюда.';
    app.complete
      .mockResolvedValueOnce({ ...answer, text: 'Источник: [[source:ref_000000000000000000]]' })
      .mockResolvedValueOnce({ ...answer, text: explanation });
    const id = app.submit(mention + ' Найди фото Венеры.');
    const trace = await app.trace(id, 6500);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(app.complete).toHaveBeenCalledTimes(2);
    const final = app.complete.mock.calls[1]![0];
    expect(final.tools).toBeUndefined();
    expect(JSON.stringify(final.messages)).toContain('Чипсик');
    expect(app.sends.at(-1)?.text).toBe(explanation);
    expect(search).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test.each([
  ['Когда открывается музей?', true, 0],
  ['Найди адрес городского музея.', true, 0],
  ['Найди расписание музея и найди адрес второго зала.', true, 1],
  ['Сравни источники про время открытия музея.', true, 1],
  ['Сравни расписание музея по источникам. Дай ссылки.', false, 1],
] as const)(
  'две формулировки поиска в одном обращении «%s»',
  async (question, available, additional) => {
    const item = { url: 'https://museum.example/hours', title: 'Музей', excerpt: 'В 11:00' };
    const primary = vi.fn(async () => (available ? [item] : []));
    const second = vi.fn(async () => [
      item,
      { ...item, title: 'Афиша', url: 'https://agenda.example/museum' },
    ]);
    const app = await fixture({
      webSearch: webSearch({
        serper: primary,
        tavily: second,
        read: async (url) => ({
          kind: 'ok',
          url,
          type: 'text/html',
          body: Buffer.from('<p>Музей открывается в 11:00.</p>'),
        }),
      }),
    });
    try {
      app.complete
        .mockResolvedValueOnce(call('find_tools', 'catalog', { query: 'serper_search' }))
        .mockResolvedValueOnce(call('find_tools', 'details', { query: 'tavily_search' }))
        .mockResolvedValueOnce(
          call('run_code', 'search', {
            finish: true,
            code: [
              'await callTool("serper_search", ' +
                JSON.stringify({
                  kind: question.includes('адрес') ? 'places' : 'facts',
                  query: 'городской музей',
                }) +
                ');',
              'return await callTool("tavily_search", ' +
                JSON.stringify({
                  kind: 'facts',
                  query: 'время открытия музея',
                  independent: !!additional && available,
                }) +
                ');',
            ].join('\n'),
          }),
        )
        .mockImplementationOnce(async (req) => ({
          ...answer,
          text:
            'Открывается в 11:00.' +
            (question.includes('Дай ссылки')
              ? ' ' +
                results(req)
                  .results.map(({ ref }: { ref: string }) => '[[link:' + ref + ']]')
                  .join(' ')
              : ''),
        }));
      const trace = await app.trace(app.submit(mention + ' ' + question), 6500);
      expect(app.sends.at(-1)?.text).toContain('11:00');
      if (question.includes('Дай ссылки')) {
        expect(app.sends.at(-1)?.text).toContain(item.url);
        expect(app.sends.at(-1)?.text).toContain('https://agenda.example/museum');
      }
      expect(primary).toHaveBeenCalledTimes(1);
      expect(second, JSON.stringify(trace.payload.tools)).toHaveBeenCalledTimes(additional);
    } finally {
      await app.close();
    }
  },
);

test('поиск выбирается в обычной беседе и выдаёт источник после перезапуска', async () => {
  const url = 'https://museum.example/hours';
  const search = vi.fn(async () => [{ url, title: 'Музей', excerpt: '' }]);
  const backup = vi.fn();
  const app = await fixture({
    webSearch: webSearch({
      serper: search,
      tavily: backup,
      read: async () => ({
        kind: 'ok',
        url,
        type: 'text/html',
        body: Buffer.from('<p>Музей открывается в 11:00.</p>'),
      }),
    }),
  });
  try {
    app.complete
      .mockImplementationOnce(async (req) => {
        expect(req.tools?.map(({ name }) => name)).toEqual(
          expect.arrayContaining(['find_tools', 'run_code']),
        );
        return call('find_tools', 'catalog', { query: 'web_search' });
      })
      .mockResolvedValueOnce(
        call('run_code', 'search', {
          finish: true,
          code: 'return await callTool("web_search", {kind:"facts",query:"расписание музея"});',
        }),
      )
      .mockImplementationOnce(async (req) => {
        const found = results(req).results[0];
        expect(found.excerpt).toContain('11:00');
        return { ...answer, text: 'Музей откроется в 11:00. [[source:' + found.ref + ']]' };
      });
    const id = app.submit(mention + ' Во сколько завтра откроется музей?');
    await app.trace(id, 6500);
    expect(app.sends.at(-1)?.text).toBe('Музей откроется в 11:00.');
    expect(search).toHaveBeenCalledTimes(1);
    expect(backup).not.toHaveBeenCalled();
    expect(
      app.db
        .prepare(
          'SELECT media_mask AS tag FROM chat_metrics_attempts WHERE chat_id=? AND series=? ORDER BY admitted_at,attempt_key',
        )
        .pluck()
        .all(app.scope.chatId, 'main'),
    ).toEqual([0, 2, 2]);
    expect(
      app.db
        .prepare(
          "SELECT operation,count FROM chat_operation_buckets WHERE grain='day' AND chat_id=? ORDER BY operation",
        )
        .all(app.scope.chatId),
    ).toEqual([
      { operation: 'page', count: 1 },
      { operation: 'search', count: 1 },
      { operation: 'serper', count: 1 },
    ]);
    expect(app.db.prepare('SELECT url FROM web_answer_sources').pluck().all()).toEqual([url]);
    await app.restart(true);
    app.complete
      .mockResolvedValueOnce(call('find_tools', 'sources', { query: 'read_web_sources' }))
      .mockResolvedValueOnce(
        call('run_code', 'search', {
          finish: true,
          code: 'return await callTool("read_web_sources", {});',
        }),
      )
      .mockImplementationOnce(async (req) => ({
        ...answer,
        text: '[[link:' + results(req).results[0].ref + ']]',
      }));
    app.submit(mention + ' Дай источник');
    await until(() => expect(app.sends.at(-1)?.text).toBe(url));
    expect(app.complete).toHaveBeenCalledTimes(6);
    expect(search).toHaveBeenCalledTimes(1);
    app.db
      .prepare('DELETE FROM messages WHERE id IN (SELECT question_id FROM web_answer_sources)')
      .run();
    expect(app.db.prepare('SELECT url FROM web_answer_sources').pluck().all()).toEqual([]);
  } finally {
    await app.close();
  }
});

test('вопрос по переписке читает беседу, а молчаливый режим сохраняет запрос без внешнего поиска', async () => {
  const search = vi.fn(async () => []);
  const app = await fixture({ webSearch: webSearch({ serper: search, tavily: search }) });
  try {
    await app.storage.messages.append(app.scope, {
      chatId: app.scope.chatId,
      userId: 'vk:73',
      authorName: 'Артём',
      role: 'user',
      isGroupChat: true,
      messageId: '112',
      timestamp: app.start - 1000,
      text: 'Встречаемся у маяка.',
    });
    app.complete
      .mockResolvedValueOnce(
        call('run_code', 'history', {
          finish: true,
          code: 'return (await callTool("history_search",{query:"маяка"})).messages[0].text;',
        }),
      )
      .mockResolvedValueOnce({ ...answer, text: 'У маяка.' });
    const trace = await app.trace(app.submit(mention + ' Что здесь писали про встречу?'), 6500);
    expect(trace.payload.tools).toContainEqual(
      expect.objectContaining({ name: 'history_search', outcome: 'success' }),
    );
    expect(app.sends.at(-1)?.text).toBe('У маяка.');
    const calls = app.complete.mock.calls.length;
    await app.storage.chats.update(app.scope, { responseMode: 'silent' });
    await app.journaled(app.submit(mention + ' Найди новости про маяк.'));
    expect(app.complete).toHaveBeenCalledTimes(calls);
    expect(search).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test.each([
  ['ozon', 'Ozon', 'https://ozon.ru/product/wristwatch-12345/'],
  ['wildberries', 'Wildberries', 'https://www.wildberries.ru/catalog/12345/detail.aspx'],
] as const)(
  'модель видит фото, а запрос к %s содержит только видимые признаки товара',
  async (marketplace, title, url) => {
    const search = vi.fn(async () => 'quota' as const);
    const backup = vi.fn(async () => [{ url, title: 'Часы', excerpt: '' }]);
    const app = await fixture({
      model: 'deepseek-v4.1-flash',
      photoFetch: async () => photoResponse(),
      webSearch: webSearch({
        serper: search,
        market: backup,
        read: async () => ({
          kind: 'ok',
          url,
          type: 'text/html',
          body: Buffer.from('<p>Квадратные часы с зелёным ремешком.</p>'),
        }),
      }),
    });
    try {
      app.complete
        .mockImplementationOnce(async (req) => {
          expect(
            req.messages.some(
              (message) => message.role === 'user' && message.image?.base64 === testPhotoBytes[0],
            ),
          ).toBe(true);
          return call('find_tools', 'catalog', { query: 'web_search' });
        })
        .mockResolvedValueOnce(
          call('run_code', 'search', {
            finish: true,
            code:
              'return await callTool("web_search", ' +
              JSON.stringify({
                kind: 'product',
                marketplace,
                query: 'квадратные часы с зелёным ремешком',
              }) +
              ');',
          }),
        )
        .mockImplementationOnce(async (req) => ({
          ...answer,
          text: 'Вот часы с зелёным ремешком. [[material:' + results(req).results[0].ref + ']]',
        }));
      const id = app.submit(
        mention + ' Найди такие часы на ' + title,
        42,
        undefined,
        undefined,
        false,
        undefined,
        [photoAttachment(5)],
      );
      await app.trace(id, 6500);
      expect(
        app.db
          .prepare(
            "SELECT sum(image_requests) AS images,sum(web_requests) AS web FROM chat_metrics_buckets WHERE grain='day' AND chat_id=?",
          )
          .get(app.scope.chatId),
      ).toEqual({ images: 1, web: 1 });
      const tags = app.complete.mock.calls.map(
        ([request], index) =>
          (request.messages.some((m) => m.role === 'user' && m.image) ? 1 : 0) |
          (index > 0 ? 2 : 0),
      );
      expect(
        app.db
          .prepare(
            "SELECT media_mask FROM chat_metrics_attempts WHERE chat_id=? AND series='main' ORDER BY admitted_at,attempt_key",
          )
          .pluck()
          .all(app.scope.chatId),
      ).toEqual(tags);
      const diagnostic = JSON.stringify((await app.trace(id)).payload.media);
      expect(diagnostic).toContain('"operation":"product_check"');
      expect(diagnostic).not.toMatch(/"operation":"(serper|tavily)"/);
      expect(diagnostic).not.toContain(url);
      const input = {
        kind: 'product',
        marketplace,
        page: 1,
        query: 'квадратные часы с зелёным ремешком',
      };
      expect(search).not.toHaveBeenCalled();
      expect(backup).toHaveBeenCalledWith(input, expect.any(AbortSignal));
      expect(app.sends.at(-1)?.text).toContain(url);
    } finally {
      await app.close();
    }
  },
);

test('Code Mode ждёт медленную страницу и открывает конкретный адрес без поисковиков', async () => {
  const url = 'https://museum.example/short';
  const primary = vi.fn();
  const backup = vi.fn();
  const read = vi.fn(async () => {
    await delay(3150);
    return {
      kind: 'ok' as const,
      url: 'https://museum.example/card',
      type: 'text/html',
      body: Buffer.from('<p>Диаметр основания — 42 мм.</p>'),
    };
  });
  const app = await fixture({ webSearch: webSearch({ serper: primary, tavily: backup, read }) });
  try {
    app.complete
      .mockResolvedValueOnce(call('find_tools', 'catalog', { query: 'open_web_page' }))
      .mockResolvedValueOnce(
        call('run_code', 'search', {
          finish: true,
          code: 'return await callTool("open_web_page", {target:"https://museum.example/short",query:"диаметр"});',
        }),
      )
      .mockImplementationOnce(async (request) => {
        const opened = results(request);
        expect(opened.text).toContain('42 мм');
        return { ...answer, text: 'Диаметр — 42 мм. [[source:' + opened.ref + ']]' };
      });
    const id = app.submit(mention + ' Какой диаметр? ' + url);
    await app.trace(id, 6500);
    expect(read).toHaveBeenCalledWith(url, expect.any(Object));
    expect(primary).not.toHaveBeenCalled();
    expect(backup).not.toHaveBeenCalled();
    expect(app.sends.at(-1)?.text).toBe('Диаметр — 42 мм.');
  } finally {
    await app.close();
  }
}, 9000);

test.each([
  ['empty', 'empty', 'empty'],
  ['quota', 'empty', 'partial'],
  ['empty', 'unavailable', 'partial'],
  ['quota', 'unavailable', 'unavailable'],
  ['empty', 'ok', 'ok'],
  ['ok', 'empty', 'ok'],
] as const)('web_search сообщает модели исход %s и %s', async (first, second, status) => {
  const url = 'https://museum.example/venus';
  const issue = (outcome: string) =>
    outcome === 'ok'
      ? [{ url, title: 'Венера', excerpt: '' }]
      : outcome === 'empty'
        ? []
        : ('unavailable' as const);
  const serper = vi.fn(async () => (first === 'quota' ? ('quota' as const) : issue(first)));
  const tavily = vi.fn(async () => issue(second));
  const app = await fixture({
    webSearch: webSearch({
      serper,
      tavily,
      read: async () => ({
        kind: 'ok',
        url,
        type: 'text/html',
        body: Buffer.from('<p>Венера рядом.</p>'),
      }),
    }),
  });
  try {
    app.complete
      .mockResolvedValueOnce(call('find_tools', 'catalog', { query: 'web_search' }))
      .mockResolvedValueOnce(
        call('run_code', 'search', {
          finish: true,
          code: 'const a=await callTool("web_search",{kind:"facts",query:"Венера"}); return a.providers.tavily ? await callTool("web_search",{reserve:a.round}) : a;',
        }),
      )
      .mockImplementationOnce(async (req) => {
        const found = results(req);
        expect(found.status).toBe(status);
        expect(found.providers).toEqual(
          first === 'ok' ? { serper: first } : { serper: first, tavily: second },
        );
        if (status === 'ok')
          expect(found.results[0]).toMatchObject({
            kind: 'facts',
            ref: expect.stringMatching(/^ref_/),
          });
        return { ...answer, text: 'Проверено ' + status };
      });
    const id = app.submit(mention + ' Найди сведения о Венере в интернете');
    await app.trace(id);
    expect(app.sends.at(-1)?.text).toBe('Проверено ' + status);
    expect(serper).toHaveBeenCalledOnce();
    expect(tavily).toHaveBeenCalledTimes(first === 'ok' ? 0 : 1);
  } finally {
    await app.close();
  }
});
