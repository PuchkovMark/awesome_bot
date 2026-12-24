import { test, expect, vi } from 'vitest';
import { webSearch } from '../src/web-search/search';
import { dialogues } from './fixtures/intent-selection';
import { fixture, mention, answer } from './helpers/application-response-fixture';

test.each(dialogues.filter((item) => item.group === 'chat' && !!item.author))(
  '186. Поиск автора с заданным выбором модели. $question',
  async (item) => {
    const provider = vi.fn(async () => []);
    const page = vi.fn(async () => ({ kind: 'denied' as const }));
    const app = await fixture({
      modelContextTokens: 32768,
      maintainLease: true,
      webSearch: webSearch({ serper: provider, tavily: provider, read: page }),
    });
    try {
      app.name(42, item.author!);
      const id = app.submit(item.context, 42);
      await app.journaled(id);
      app.at(item.question.includes('вчера') ? 86400000 : 5000);
      app.complete
        .mockResolvedValueOnce({
          kind: 'tool_calls',
          text: null,
          usage: answer.usage,
          calls: [
            {
              name: 'run_code',
              id: 'author',
              arguments: JSON.stringify({
                code:
                  'return await callTool("history_search",' +
                  JSON.stringify({ query: item.fact }) +
                  ');',
                finish: true,
              }),
            },
          ],
        })
        .mockResolvedValueOnce({ ...answer, text: 'Ссылка была в переписке.' });
      const trace = await app.trace(app.submit(mention + ' ' + item.question), 13000);
      expect(trace.payload.tools).toContainEqual(
        expect.objectContaining({ name: 'history_search', outcome: 'success' }),
      );
      const messages = app.complete.mock.calls[1]?.[0].messages;
      const evidence = JSON.stringify(
        JSON.parse(messages?.find((m) => m.role === 'user')?.text ?? '{}').evidence ?? [],
      );
      expect(evidence).toContain(item.context);
      expect(evidence).toContain(item.author!);
      expect(evidence).toContain(new Date(Math.floor(app.start / 1000) * 1000).toISOString());
      expect(trace.payload.publication.status).toBe('delivered');
      expect(provider).not.toHaveBeenCalled();
      expect(page).not.toHaveBeenCalled();
    } finally {
      await app.close();
    }
  },
  22000,
);

test('186. Сто обычных сообщений, 80 участников и 10 дублей остаются без основного хода, ответа и веб-поиска', async () => {
  const provider = vi.fn(async () => []);
  const app = await fixture({ webSearch: webSearch({ serper: provider }) });
  try {
    const sent = app.sends.length;
    const ids: number[] = [];
    for (let i = 0; i < 100; i++) {
      const id = app.submit('На очереди афиша, место и новости №' + (i + 1), 1000 + (i % 80));
      ids.push(id);
      if (i % 10 === 9) {
        await app.journaled(id);
        app.replay(id);
      }
    }
    await vi.waitFor(
      () =>
        expect(
          app.db
            .prepare(
              "SELECT COUNT(*),count(distinct user_id) FROM messages WHERE role='user' AND text LIKE 'На очереди%'",
            )
            .raw()
            .get(),
        ).toEqual([100, 80]),
      { timeout: 20000 },
    );
    expect(new Set(ids).size).toBe(100);
    expect(app.db.prepare('SELECT count(*) FROM queue_jobs').pluck().get()).toBe(0);
    expect(app.callsWithoutProfileUpdates()).toHaveLength(0);
    expect(app.sends).toHaveLength(sent);
    expect(provider).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
}, 40000);
