import { productClient } from './helpers/product-check';
import { test, expect, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { fixture, mention, answer, chat } from './helpers/application-response-fixture';
import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { localDay } from '../src/core/chat-summaries/calendar';
import type { LlmResult } from '../src/llm/types';
import { photoAttachment, photoResponse } from './helpers/vk-photos';
import { trial, task, calls, call } from './helpers/delegation-fixture';
const tool = (name: string, args: object): LlmResult => ({
  kind: 'tool_calls',
  text: null,
  usage: answer.usage,
  calls: [{ name, id: name, arguments: JSON.stringify(args) }],
});
test.each(['Мы заедем за бабушкой', 'Матвей', 'театр Орион Тула'])(
  'из истории уходит только переданный моделью поисковый запрос, %s',
  async (query) => {
    const provider = vi.fn(async () => []);
    const app = await fixture({ webSearch: webSearch({ serper: provider }) });
    try {
      app.name(42, 'Матвей');
      const source = app.submit('Мы заедем за бабушкой. Театр Орион в Туле закрыт?', 42);
      await app.journaled(source);
      app.complete
        .mockResolvedValueOnce(tool('find_tools', { query: 'web_search' }))
        .mockResolvedValueOnce(
          tool('run_code', {
            code:
              'await callTool("history_search",{query:"бабушкой"});return await callTool("web_search",' +
              JSON.stringify({ kind: 'facts', query }) +
              ');',
            finish: true,
          }),
        )
        .mockResolvedValueOnce({ ...answer, text: 'Не удалось подтвердить отмену.' });
      const trace = await app.trace(
        app.submit(mention + ' Проверь на сайте отмену спектакля в Туле.', 41, app.message(source)),
        8000,
      );
      expect(
        trace.payload.tools.some((t) => t.name === 'history_search' && t.outcome === 'success'),
      ).toBe(true);
      expect(provider).toHaveBeenCalledTimes(1);
      expect(provider).toHaveBeenCalledWith(
        expect.objectContaining({ query }),
        expect.any(AbortSignal),
      );
    } finally {
      await app.close();
    }
  },
  14000,
);

test.each([true, false])(
  'совпадение с паспортом не блокирует поисковые слова, прямой вызов %s',
  async (direct) => {
    const provider = vi.fn(async () => []);
    const app = await fixture({
      modelContextTokens: 32768,
      webSearch: webSearch({ serper: provider }),
    });
    try {
      app.db
        .prepare(
          "INSERT INTO chat_passport_sections(chat_id,generation,section,text,revision) VALUES(?,?,'glossary',?,1)",
        )
        .run(app.scope.chatId, app.scope.generation, 'Внутреннее название Камертон');
      if (direct)
        app.complete.mockResolvedValueOnce(tool('search_facts', { query: 'Камертон Воронеж' }));
      else
        app.complete
          .mockResolvedValueOnce(tool('find_tools', { query: 'web_search' }))
          .mockResolvedValueOnce(
            tool('run_code', {
              code: 'return await callTool("web_search",{query:"Камертон Воронеж",kind:"news"})',
              finish: true,
            }),
          );
      app.complete.mockResolvedValueOnce({ ...answer, text: 'Нужно уточнение.' });
      const trace = await app.trace(app.submit(mention + ' Что значит «маяк»?'), 10000);
      const first = app.complete.mock.calls[0]![0].messages.findLast((m) => m.role === 'user');
      expect(JSON.parse(first?.text ?? '{}').chatPassport.glossary).toContain('Камертон');
      expect(trace.payload.tools).toContainEqual(
        expect.objectContaining({
          name: 'web_search',
          outcome: 'success',
        }),
      );
      expect(provider).toHaveBeenCalledWith(
        expect.objectContaining({ query: 'Камертон Воронеж' }),
        expect.any(AbortSignal),
      );
      expect(JSON.stringify(provider.mock.calls)).not.toContain('Внутреннее название');
    } finally {
      await app.close();
    }
  },
  20000,
);

const photoSetup = {
  model: 'deepseek-v4.1-flash',
  modelContextTokens: 64000,
  photoFetch: async () => photoResponse(),
};
const photos = [photoAttachment(11), photoAttachment(12)];

test('сопоставляет два товара по разным снимкам и передаёт только раздельные характеристики', async () => {
  const primary = vi.fn(async () => []),
    reserve = vi.fn(async () => []);
  const app = await fixture({
    ...photoSetup,
    taskChoiceClient: productClient({ markets: ['ozon'] }),
    webSearch: webSearch({ market: primary, tavily: reserve }),
  });
  try {
    app.complete
      .mockImplementationOnce(async (req) => {
        expect(req.messages.some((m) => m.role === 'user' && m.images?.length === 2)).toBe(true);
        const schema = req.tools?.find((t) => t.name === 'search_facts');
        expect(schema?.parameters.required).toEqual(['scope', 'category']);
        expect(schema?.parameters.properties).not.toHaveProperty('query');
        return calls(
          call('search_facts', 'first', {
            scope: 'ozon',
            category: 'насос',
            brand: 'Grundfos',
            model: 'UPS 25-40 180',
            inspect: true,
          }),
          call('search_facts', 'second', {
            scope: 'ozon',
            category: 'смартфон',
            brand: 'Samsung',
            model: 'Galaxy A55',
          }),
        );
      })
      .mockResolvedValueOnce({ ...answer, text: 'Совпадения на Ozon не подтверждены.' });
    const id = app.submit(
      mention +
        ' На первом насос, на втором новый телефон. Сравни предложения по обоим на Ozon. Получатель Елена Петрова, заказ Z4321.',
      41,
      undefined,
      undefined,
      false,
      undefined,
      photos,
    );
    const trace = await app.trace(id, 12000);
    expect(reserve).not.toHaveBeenCalled();
    for (const provider of [primary])
      expect((provider.mock.calls as unknown[][]).map((c) => c[0])).toEqual([
        { query: 'насос Grundfos UPS 25-40 180', kind: 'product', marketplace: 'ozon', page: 1 },
        { query: 'смартфон Samsung Galaxy A55', kind: 'product', marketplace: 'ozon', page: 1 },
      ]);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(JSON.stringify(trace.payload)).not.toMatch(/Елена|Z4321|private-photo-key/);
  } finally {
    await app.close();
  }
});

test('неизвестная марка отклоняется, повторный поиск использует только общую категорию', async () => {
  const provider = vi.fn(async () => []);
  const app = await fixture({
    ...photoSetup,
    taskChoiceClient: productClient({}),
    webSearch: webSearch({ serper: provider }),
  });
  try {
    app.complete
      .mockResolvedValueOnce(
        tool('search_facts', { scope: 'web', category: 'насос', brand: 'Иванов' }),
      )
      .mockImplementationOnce(async (req) => {
        const result = req.messages
          .filter((m) => m.role === 'tool')
          .map((m) => m.text)
          .join(' ');
        expect(result).not.toContain('Иванов');
        return calls(call('search_facts', 'retry', { scope: 'web', category: 'насос' }));
      })
      .mockResolvedValueOnce({ ...answer, text: 'Точную модель подтвердить не могу.' });
    const id = app.submit(
      mention + ' Найди товар по фото в интернете.',
      41,
      undefined,
      undefined,
      false,
      undefined,
      photos,
    );
    const trace = await app.trace(id, 12000);
    expect(provider).toHaveBeenCalledOnce();
    expect(provider).toHaveBeenCalledWith(
      { kind: 'facts', query: 'насос' },
      expect.any(AbortSignal),
    );
    expect(JSON.stringify(trace.payload)).not.toContain('Иванов');
  } finally {
    await app.close();
  }
});

test('прикреплённые фото не дают помощнику доступа в веб, run_code не открывает адреса или произвольный текст', async () => {
  const provider = vi.fn(async () => []),
    read = vi.fn(async () => ({ kind: 'unavailable' as const }));
  const app = await trial({ ...photoSetup, webSearch: webSearch({ serper: provider, read }) });
  try {
    app.main
      .mockResolvedValueOnce(calls(task('a', ['web_search', 'open_web_page'], ['public:1'])))
      .mockResolvedValueOnce(
        calls(
          call('run_code', 'bad-query', {
            code: 'return await callTool("web_search",{kind:"facts",query:"Звони Иванову"});',
          }),
        ),
      )
      .mockResolvedValueOnce(
        calls(
          call('run_code', 'bad-page', {
            code: 'return await callTool("open_web_page",{target:"https://example.test/sku"});',
          }),
        ),
      )
      .mockResolvedValue({ ...answer, text: 'Уточни товар.' });
    const id = app.submit(
      mention + ' Посмотри товар на https://example.test/sku и сравни с фото.',
      41,
      undefined,
      undefined,
      false,
      undefined,
      photos,
    );
    await app.trace(id, 12000);
    expect(app.main.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(app.helper).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
    expect(read).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
});

test.each([
  'Мстители Доктор Дум дата выхода в России 2026',
  'погода Воронеж на прошлой неделе',
  'расписание Камертон',
])(
  'сводка и цитата не мешают запросу %s',
  async (query) => {
    const provider = vi.fn(async () => []);
    const app = await fixture({
      modelContextTokens: 32768,
      webSearch: webSearch({ serper: provider }),
    });
    try {
      const time = app.start - 86400000;
      const period = localDay(time, (await app.storage.contextState.settings(app.scope))!.timezone);
      const { id } = await app.storage.messages.append(app.scope, {
        chatId: chat,
        messageId: 'old',
        userId: 'vk:41',
        role: 'user',
        authorName: 'Катя',
        text: 'Обсуждали Воронеж на прошлой неделе',
        timestamp: time,
      });
      const store = chatSummaryStore(app.storage);
      const claim = store.claim(app.scope, period, 'day', [id], [], app.start);
      if (claim?.kind !== 'owned') throw Error();
      store.finish(
        app.scope,
        claim.id,
        claim.token,
        'Ездили в Воронеж на прошлой неделе. Точная дата неизвестна. Закрытое название «Камертон».',
      );
      app.complete
        .mockResolvedValueOnce(tool('search_facts', { query }))
        .mockResolvedValueOnce({ ...answer, text: 'Нет данных.' });
      const trace = await app.trace(
        app.submit(mention + ' Ты уже смотрел в кино Мстителей с доктором Думом?'),
        12000,
      );
      const request = app.complete.mock.calls[0]![0];
      const raw = JSON.parse(request.messages.findLast((x) => x.role === 'user')!.text!);
      expect(raw.chatSummaries[0].text).toContain('Воронеж');
      expect(provider).toHaveBeenCalledTimes(1);
      expect(provider).toHaveBeenCalledWith(
        expect.objectContaining({ query }),
        expect.any(AbortSignal),
      );
      expect(app.complete.mock.calls.at(-1)![0].system).not.toContain('отклонён локально');
      expect(JSON.stringify(trace.payload)).not.toContain('Камертон');
    } finally {
      await app.close();
    }
  },
  20000,
);
