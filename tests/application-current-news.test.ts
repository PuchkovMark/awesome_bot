import { test, expect, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { fixture, answer } from './helpers/application-response-fixture';
import type { LlmResult } from '../src/llm/types';

const call = (name: string, args: object): LlmResult => ({
  kind: 'tool_calls',
  text: null,
  calls: [{ name, id: name, arguments: JSON.stringify(args) }],
  usage: answer.usage,
});
test.each([true, false])(
  'одна конструкция вопроса, выбор источника моделью, в чате %s',
  async (local) => {
    const search = vi.fn(async () => []);
    const f = await fixture({
      modelContextTokens: 32768,
      webSearch: webSearch({ serper: search }),
    });
    try {
      await f.journaled(f.submit('Встречу перенесли на субботу', 42));
      f.complete.mockImplementationOnce(async (req) => {
        expect(req.tools?.map((t) => t.name)).toEqual(
          expect.arrayContaining(['find_tools', 'chat_recap']),
        );
        return local ? call('chat_recap', {}) : call('find_tools', { query: 'web_search' });
      });
      if (!local)
        f.complete.mockResolvedValueOnce(
          call('run_code', {
            code: 'return await callTool("web_search",{kind:"news",query:"Воронеж",period:"today"});',
            finish: true,
          }),
        );
      f.complete.mockResolvedValue({
        ...answer,
        text: local ? 'Встречу перенесли на субботу.' : 'Подтвердить события пока не смог.',
      });
      const q = f.submit(
        '[club314|Пенёк] Что произошло ' + (local ? 'у нас в чате' : 'в Воронеже') + ' сегодня?',
      );
      const trace = await f.trace(q, 12000);
      expect(trace.payload.publication.status).toBe('delivered');
      expect(search).toHaveBeenCalledTimes(local ? 0 : 1);
      if (!local)
        expect(search.mock.calls[0]?.at(0)).toMatchObject({ kind: 'news', query: 'Воронеж' });
      expect(
        f.db.prepare("SELECT count(*) FROM chat_summaries WHERE level='day'").pluck().get(),
      ).toBe(local ? 1 : 0);
      expect(f.sends.at(-1)?.text).toContain(local ? 'субботу' : 'Подтвердить');
    } finally {
      await f.close();
    }
  },
  20000,
);
