import { expect, test, vi } from 'vitest';
import { fixture, answer, mention, until } from './helpers/application-response-fixture';
import { ordinaryPrivate, publicPair } from './fixtures/natural-requests';
import { webSearch } from '../src/web-search/search';
import { toolCall } from './helpers/application-chat-actions';

test('Обычная фраза в личке получает полный разрешённый выбор независимо от слов', async () => {
  const app = await fixture({ modelContextTokens: 32768, limit: 30, threshold: 30 });
  try {
    for (const [i, text] of ordinaryPrivate.entries()) {
      app.at(1000 + i * 12000);
      const prior = app.callsWithoutProfileUpdates().length;
      app.submit(text, 41, undefined, 41);
      await until(() =>
        expect(app.callsWithoutProfileUpdates().length, text).toBeGreaterThan(prior),
      );
      const tools = app.callsWithoutProfileUpdates()[prior]![0].tools ?? [];
      const guide = tools.find((t) => t.name === 'find_tools')?.description;
      expect(guide, text).toContain('command_help');
      expect(guide, text).not.toMatch(
        /participant_list|create_group_reminder|pause_initiative|open_poll/u,
      );
      await until(() =>
        expect(app.sends.filter((m) => m.text === answer.text)).toHaveLength(i + 1),
      );
    }
    const prior = app.callsWithoutProfileUpdates().length;
    app.submit('/помощь', 41, undefined, 41);
    await until(() => expect(app.sends.at(-1)?.text).toContain('/помощь'));
    expect(app.callsWithoutProfileUpdates().length).toBe(prior);
  } finally {
    await app.close();
  }
});
test.each([true, false])(
  'Свободный запрос каталогу и несколько имён не открывают веб, группа=%s',
  async (group) => {
    const search = vi.fn(async () => []);
    const app = await fixture({
      modelContextTokens: 48000,
      webSearch: webSearch({ serper: search, tavily: search }),
    });
    try {
      for (const [i, text] of publicPair.entries()) {
        app.at(1000 + i * 18000);
        const n = app.complete.mock.calls.length;
        app.complete
          .mockResolvedValueOnce(
            toolCall('find_tools', {
              query: i === 1 ? 'web_search serper_search open_web_page' : text,
            }),
          )
          .mockResolvedValueOnce(
            toolCall('run_code', {
              code: 'return await callTool("web_search",{kind:"facts",query:"выставка"});',
              finish: true,
            }),
          )
          .mockResolvedValueOnce({ ...answer, text: 'Только беседа ' + i });
        const id = app.submit(
          group ? mention + ' ' + text : text,
          41,
          undefined,
          group ? undefined : 41,
        );
        if (group) await app.trace(id, 15000);
        else
          await vi.waitFor(() => expect(app.sends.at(-1)?.text).toContain('Только беседа ' + i), {
            timeout: 4800,
          });
        const guide = app.complete.mock.calls[n]![0].tools?.find(
          (t) => t.name === 'find_tools',
        )?.description;
        expect(guide).toContain('web_search');
        const info = app.complete.mock.calls[n + 1]![0].messages.findLast(
          (m) => m.role === 'tool',
        )!.text;
        expect(JSON.parse(info!)).toMatchObject({
          tools: [],
          catalog: expect.stringContaining('web_search'),
          next: expect.stringContaining('одно точное имя'),
        });
        const last = app.complete.mock.calls[n + 2]![0];
        expect(last.tools?.some((tool) => tool.name === 'respond_topic')).not.toBe(true);
        expect(app.db.prepare('SELECT count(*) FROM conversation_topics').pluck().get()).toBe(0);
        expect(search).not.toHaveBeenCalled();
      }
    } finally {
      await app.close();
    }
  },
);
