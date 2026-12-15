import { test, expect, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { fixture, answer } from './helpers/application-response-fixture';
import type { LlmResult } from '../src/llm/types';

const call = (name: string, args: object, id = name): LlmResult => ({
  kind: 'tool_calls',
  text: null,
  calls: [{ name, id, arguments: JSON.stringify(args) }],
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

test('вторая новость после перезапуска ведёт к показанной строке, хотя порядок поиска другой', async () => {
  const items = [
    {
      url: 'https://press.example/bridge',
      title: 'Открытие моста',
      excerpt: 'Открыто движение по мосту.',
    },
    {
      url: 'https://press.example/show',
      title: 'Выставка книг',
      excerpt: 'Выставка открылась в музее.',
    },
  ];
  const search = vi.fn(async () => items);
  const read = vi.fn(async (url: string) => ({
    kind: 'ok' as const,
    url,
    type: 'text/html',
    body: Buffer.from('<p>' + items.find((row) => row.url === url)!.excerpt + '</p>'),
  }));
  const app = await fixture({
    modelContextTokens: 32768,
    webSearch: webSearch({ serper: search, read }),
  });
  try {
    app.complete
      .mockResolvedValueOnce(call('find_tools', { query: 'web_search' }))
      .mockResolvedValueOnce(
        call('run_code', {
          code: 'return await callTool("web_search",{kind:"news",query:"Воронеж события",period:"today"})',
          finish: true,
        }),
      )
      .mockImplementationOnce(async (req) => {
        const data = JSON.parse(req.messages[0]!.text!);
        const found =
          data.evidence?.[0] ??
          JSON.parse(req.messages.find((m) => m.role === 'tool' && m.callId === 'run_code')!.text!);
        const a = found.results.find((s: { title: string }) => s.title === 'Открытие моста');
        const b = found.results.find((s: { title: string }) => s.title === 'Выставка книг');
        return {
          ...answer,
          text:
            '1. Выставка книг [[source:' + b.ref + ']]\n2. Открытие моста [[source:' + a.ref + ']]',
        };
      });
    const q = app.submit('[club314|Пенёк] Что нового в Воронеже сегодня?');
    await app.trace(q, 12000);
    expect(app.sends.at(-1)?.text).toContain('2. Открытие моста https://press.example/bridge');
    expect(app.db.prepare('SELECT COUNT(*) FROM shown_selections').pluck().get()).toBe(1);
    search.mockResolvedValue([]);
    read.mockClear();
    await app.restart(true);
    app.complete
      .mockResolvedValueOnce(call('find_tools', { query: 'read_selection' }))
      .mockResolvedValueOnce(call('find_tools', { query: 'open_web_page' }, 'open'))
      .mockResolvedValueOnce(
        call('run_code', {
          code: 'const r=await callTool("read_selection",{position:2});return await callTool("open_web_page",{target:r.items[0].ref})',
          finish: true,
        }),
      )
      .mockResolvedValueOnce({ ...answer, text: 'Открыто движение по мосту.' });
    const next = await app.trace(
      app.submit('[club314|Пенёк] А подробнее про вторую новость?'),
      12000,
    );
    expect(search).toHaveBeenCalledOnce();
    expect(
      read.mock.calls.map(([url]) => url),
      JSON.stringify(next.payload.tools),
    ).toEqual([items[0]!.url]);
    expect(app.sends.at(-1)?.text).toContain('по мосту');
  } finally {
    await app.close();
  }
}, 30000);
