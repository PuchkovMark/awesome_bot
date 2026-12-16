import { test, expect, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { fixture, mention, answer } from './helpers/application-response-fixture';
import type { LlmResult } from '../src/llm/types';
const tool = (name: string, args: object): LlmResult => ({
  kind: 'tool_calls',
  text: null,
  usage: answer.usage,
  calls: [{ name, id: name, arguments: JSON.stringify(args) }],
});
test.each([
  ['Мы заедем за бабушкой', 0],
  ['Матвей', 0],
  ['театр Орион Тула', 1],
] as const)(
  'из истории наружу только тема, %s',
  async (query, count) => {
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
      expect(provider).toHaveBeenCalledTimes(count);
    } finally {
      await app.close();
    }
  },
  14000,
);

test.each([true, false])(
  'поиск не передаёт закрытый фрагмент паспорта, прямой вызов %s',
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
        expect.objectContaining({ name: 'web_search', outcome: 'denied' }),
      );
      expect(provider).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
  20000,
);
