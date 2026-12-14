import { expect, test } from 'vitest';
import { stationDiscussion as station } from '../src/evals/discussion-threads';
import { estimateRequestInput } from '../src/core/context/budget';
import { answer, chat, fixture, mention } from './helpers/application-response-fixture';
const useTool = (name: string, args: object) => ({
  kind: 'tool_calls' as const,
  text: null,
  usage: answer.usage,
  calls: [{ name, id: 'step', arguments: JSON.stringify(args) }],
});
type App = Awaited<ReturnType<typeof fixture>>;
function switchSubject(f: App) {
  f.db
    .prepare(
      `WITH RECURSIVE series(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM series WHERE i<320)
 INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
 SELECT ?,'turn-'||i,'vk:66','Саша','user','Другая тема о парке '||i,? FROM series`,
    )
    .run(chat, f.start);
}
async function seed(f: App, agreement: boolean) {
  const put = async (messageId: string, text: string, replyToMessageId?: string, bot = false) =>
    (
      await f.storage.messages.append(f.scope, {
        chatId: chat,
        messageId,
        userId: bot ? 'vk:-314' : 'vk:41',
        authorName: bot ? 'Пенёк' : 'Аня',
        role: bot ? 'assistant' : 'user',
        isGroupChat: true,
        timestamp: f.start - 1000,
        text,
        ...(replyToMessageId && { replyToMessageId }),
      })
    ).id;
  const place = await put('location', station.place, undefined, true);
  const idea = await put('proposal', station.idea, 'location');
  const limit = await put('constraint', station.constraint, 'proposal', true);
  if (agreement) await put('agreed', 'Решили отложить станцию до марта.', 'constraint');
  await put('unrelated', station.unrelated);
  return { place, idea, limit };
}
const code = `const h=await callTool('history_search',{query:'плавучую'});const b=await callTool('history_read',{ref:h.messages[0].ref,parents:2,replies:5});`;
test.each([true, false])(
  'после перезапуска без темы, есть договорённость %s',
  async (agreement) => {
    const f = await fixture({ modelContextTokens: 32768 });
    try {
      const ids = await seed(f, agreement);
      switchSubject(f);
      await f.restart(true);
      const final =
        'Венера, 55 км. Защита от кислоты. ' +
        (agreement ? 'Отложили до марта.' : 'Пока только предложение.');
      f.complete
        .mockResolvedValueOnce(useTool('run_code', { code: code + 'return b;', finish: true }))
        .mockResolvedValueOnce({ ...answer, text: final });
      const q = f.submit(mention + ' ' + station.later, 43);
      await f.trace(q, 12000);
      const reqs = f.complete.mock.calls.map(([r]) => r);
      expect(JSON.stringify(reqs[0]?.messages)).not.toContain(station.place);
      const last = reqs.at(-1)!;
      const text = JSON.stringify(last.messages);
      for (const target of [station.place, station.idea, station.constraint])
        expect(text).toContain(target);
      expect(text.includes('до марта')).toBe(agreement);
      expect(text).not.toContain(station.unrelated);
      expect(estimateRequestInput(last) + last.maxOutputTokens).toBeLessThanOrEqual(32768);
      expect(f.sends.at(-1)?.text).toBe(final);
      expect(
        f.db.prepare('SELECT DISTINCT source_id FROM personal_answer_sources').pluck().all(),
      ).toEqual(expect.arrayContaining(Object.values(ids)));
    } finally {
      await f.close();
    }
  },
);
test('после перезапуска второй участник может прочитать сохранённую тему без цитаты', async () => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    f.complete.mockResolvedValueOnce(
      useTool('respond_topic', {
        title: 'Плавучая станция',
        answer: station.constraint,
        changes: [
          { key: 'место', value: 'Венера, 55 км' },
          { key: 'ограничение', value: 'защита от капель кислоты', speaker: 'bot' },
        ],
      }),
    );
    await f.trace(f.submit(mention + ' ' + station.place + ' ' + station.idea));
    switchSubject(f);
    await f.restart(true);
    f.complete.mockResolvedValueOnce(useTool('read_topic', { topic: 1 })).mockResolvedValueOnce({
      ...answer,
      text: 'Предложили Венеру, 55 км, нужна защита от кислоты.',
    });
    await f.trace(f.submit(mention + ' ' + station.later, 43), 10000);
    const req = f.complete.mock.calls.at(-1)![0];
    expect(JSON.stringify(req.messages)).toContain('защита от капель кислоты');
    expect(f.sends.at(-1)?.text).toContain('55 км');
  } finally {
    await f.close();
  }
});
