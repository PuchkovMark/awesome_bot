import { expect, test } from 'vitest';
import { actionFixture, toolCall } from './helpers/application-chat-actions';
import { mention } from './helpers/application-response-fixture';
const options = ['в пятницу', 'в субботу'];
const title = 'Когда собираемся?';
const question = mention + ' Создай опрос, когда собираемся — ' + options.join(', ');
test.each([
  ['open_poll', question],
  ['open_poll', '[club314|Пенёк] Поставь на голосование, когда собираемся — ' + options.join(', ')],
  ['react_to_message', '[club314|Пенёк] Большое спасибо!'],
  ['react_to_message', '[club314|Пенёк] Спасибо, выручил!'],
] as const)(
  'операция %s в основном каталоге только после запроса схемы — %s',
  async (name, text) => {
    const poll = name === 'open_poll';
    const f = await actionFixture(['buttons', 'edit', 'reaction'], { toolMode: 'code' });
    try {
      f.complete
        .mockResolvedValueOnce(toolCall('find_tools', { query: name }))
        .mockResolvedValueOnce(toolCall(name, poll ? { title, options } : { label: 'Спасибо' }));
      const id = f.submit(text);
      const trace = await f.trace(id);
      expect(trace.payload.publication.status).toBe('delivered');
      const offered = (n: number) =>
        f.complete.mock.calls[n]?.[0].tools?.map((tool) => tool.name) ?? [];
      expect(offered(0)).not.toContain(name);
      expect(offered(1)).toContain(name);
      expect(f.requests).toMatchObject([{ kind: poll ? 'publish' : 'react', target: String(id) }]);
      expect(f.sends).toHaveLength(0);
    } finally {
      await f.close();
    }
  },
);
test('невыданная операция и скрипт не открывают опрос', async () => {
  const f = await actionFixture(['buttons', 'edit'], { toolMode: 'code' });
  try {
    f.complete
      .mockResolvedValueOnce(toolCall('open_poll', { title, options }))
      .mockResolvedValueOnce(toolCall('find_tools', { query: 'open_poll' }))
      .mockResolvedValueOnce(
        toolCall('run_code', {
          code: 'return await callTool("open_poll",' + JSON.stringify({ title, options }) + ')',
        }),
      );
    await f.trace(f.submit(question));
    expect(f.requests).toHaveLength(0);
  } finally {
    await f.close();
  }
});
