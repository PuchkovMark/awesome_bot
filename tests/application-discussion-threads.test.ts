import { expect, test } from 'vitest';
import { stationDiscussion as station } from '../src/evals/discussion-threads';
import { estimateRequestInput } from '../src/core/context/budget';
import { answer, chat, fixture, mention } from './helpers/application-response-fixture';
const useTool = (name: string, args: object) => ({
  kind: 'tool_calls' as const,
  text: null,
  usage: answer.usage,
  calls: [{ name, id: name, arguments: JSON.stringify(args) }],
});
type App = Awaited<ReturnType<typeof fixture>>;

function chooseStation(f: App) {
  f.complete.mockResolvedValueOnce(
    useTool('history_discussion', { subject: 'построить плавучую станцию' }),
  );
}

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
  await put('unrelated', 'Проект плавучей станции. ' + station.unrelated);
  return { place, idea, limit };
}
function hideSources(f: App, ids: number[]) {
  f.db
    .prepare(
      "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES ('test',?,?,'vk:a','hide',0)",
    )
    .run(chat, f.scope.generation);
  const hide = f.db.prepare("INSERT INTO personal_hidden_messages VALUES (?,'test',1)");
  for (const id of ids) hide.run(id);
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
      chooseStation(f);
      f.complete
        .mockResolvedValueOnce(useTool('run_code', { code: code + 'return b;', finish: true }))
        .mockResolvedValueOnce({ ...answer, text: final });
      const q = f.submit(mention + ' ' + station.later, 43);
      await f.trace(q, 12000);
      const reqs = f.complete.mock.calls.map(([r]) => r);
      expect(reqs[0]?.tools?.map((t) => t.name)).toContain('history_discussion');
      expect(JSON.stringify(reqs[0]?.messages)).not.toContain(station.place);
      expect(JSON.stringify(reqs[1]?.messages)).toContain(station.place);
      for (const req of reqs.slice(1))
        expect(req.tools?.some((tool) => tool.name === 'respond_to')).not.toBe(true);
      expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(q);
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

test.each(['finish', 'overflow', 'revoked'])(
  'использованные строки при возврате только числа — %s',
  async (mode) => {
    const f = await fixture({ modelContextTokens: 32768 });
    try {
      const ids = await seed(f, false);
      switchSubject(f);
      chooseStation(f);
      f.complete.mockResolvedValueOnce(
        useTool('run_code', {
          code: code + 'return b.messages.length;',
          finish: mode !== 'overflow',
        }),
      );
      if (mode === 'overflow')
        f.complete.mockResolvedValueOnce({ kind: 'error', code: 'context_length', message: '' });
      f.complete.mockImplementationOnce(async () => {
        if (mode === 'revoked') hideSources(f, [ids.limit]);
        return { ...answer, text: 'Венера, 55 км, нужна защита от кислоты.' };
      });
      await f.trace(f.submit(mention + ' ' + station.later, 43), 15000);
      const req = f.complete.mock.calls.at(-1)![0];
      const data = JSON.parse(req.messages[0]!.text!);
      expect(data.evidence[0].messages.map((m: { text: string }) => m.text)).toEqual([
        station.idea,
        station.place,
        station.constraint,
      ]);
      expect(data.evidence).toContain(3);
      expect(req.tools?.some((tool) => tool.name === 'respond_to')).not.toBe(true);
      expect(estimateRequestInput(req) + req.maxOutputTokens).toBeLessThanOrEqual(32768);
      expect(f.sends.some((m) => m.text.includes('кислоты'))).toBe(mode !== 'revoked');
    } finally {
      await f.close();
    }
  },
);

test.each([true, false])('явная передача итога проекта, компактный ответ %s', async (compact) => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    const target = f.submit('Предлагаю начать проект маяка.', 42);
    await f.journaled(target);
    const text = 'Маяк пока только предложили.';
    f.complete
      .mockResolvedValueOnce(useTool('history_discussion', { subject: 'маяк' }))
      .mockResolvedValueOnce(useTool('find_tools', { query: 'respond_to' }))
      .mockResolvedValueOnce(
        useTool('run_code', {
          code: 'return (await callTool("history_search",{query:"Предлагаю начать"})).messages[0];',
          finish: compact,
        }),
      )
      .mockImplementationOnce(async (req) => {
        const ref = JSON.stringify(req.messages).match(/ref_[0-9a-f]{18}/u)?.[0];
        return useTool('respond_to', { kind: 'message', ref, text });
      });
    const q = f.submit(mention + ' Передай автору предложения, чем закончился проект маяка.', 43);
    await f.trace(q, 12000);
    const requests = f.complete.mock.calls.map(([req]) => req);
    expect(requests).toHaveLength(4);
    expect(requests[0]?.tools?.map((t) => t.name)).toContain('history_discussion');
    expect(requests[1]?.tools?.map((t) => t.name)).not.toContain('respond_to');
    expect(requests[3]?.tools?.map((t) => t.name)).toContain('respond_to');
    expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(target);
    expect(f.sends.at(-1)?.text).toBe(text);
  } finally {
    await f.close();
  }
});

test.each(['обычное чтение', 'переполнение выдачи', 'переполнение у модели'])(
  'после завершения чтения или переполнения остаются выдержки без предыдущих скриптов, %s',
  async (mode) => {
    const f = await fixture({ modelContextTokens: 32768 });
    try {
      const ids = await seed(f, false);
      switchSubject(f);
      const text = 'На Венере, 55 км. Нужна защита от кислоты. Пока только предложение.';
      chooseStation(f);
      for (let i = 2; i <= 5; i++) {
        if (i === 5 && mode === 'переполнение у модели') {
          f.complete.mockResolvedValueOnce({ kind: 'error', code: 'context_length', message: '' });
          break;
        }
        const read = useTool('run_code', {
          code: code.replace('replies:5', 'replies:' + i) + 'return b.messages.length;',
          finish: i === 5,
        });
        if (i === 5 && mode === 'переполнение выдачи') {
          read.calls = Array.from({ length: 6 }, (_, j) => ({
            id: 'large' + j,
            name: 'run_code',
            arguments: JSON.stringify({ code: code + 'return "Ж".repeat(' + (3500 + j) + ');' }),
          }));
        }
        read.calls[0]!.id = 'read' + i;
        f.complete.mockResolvedValueOnce(read);
      }
      f.complete.mockResolvedValueOnce({ ...answer, text });
      const q = f.submit(mention + ' ' + station.later, 43);
      await f.trace(q, 15000);
      const reqs = f.complete.mock.calls.map(([r]) => r);
      expect(reqs).toHaveLength(6);
      expect(reqs[4]?.tools?.map((t) => t.name)).toContain('run_code');
      const last = reqs.at(-1)!;
      if (mode === 'обычное чтение') expect(last.tools ?? []).toEqual([]);
      else expect(last.tools?.map((t) => t.name)).toContain('run_code');
      expect(last.messages.map((row) => row.role)).toEqual(['user']);
      const evidence = JSON.stringify(JSON.parse(last.messages[0]!.text!).evidence);
      for (const detail of [station.place, station.idea, station.constraint])
        expect(evidence).toContain(detail);
      expect(evidence).not.toContain(station.unrelated);
      expect(estimateRequestInput(last) + last.maxOutputTokens).toBeLessThanOrEqual(32768);
      expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(q);
      expect(f.sends.at(-1)?.text).toBe(text);
      expect(
        f.db.prepare('SELECT DISTINCT source_id FROM personal_answer_sources').pluck().all(),
      ).toEqual(expect.arrayContaining(Object.values(ids)));
    } finally {
      await f.close();
    }
  },
);

test.each([true, false])('до вопроса отозвано ограничение, доступна идея %s', async (withIdea) => {
  const f = await fixture({ modelContextTokens: 32768 });
  try {
    const ids = await seed(f, false);
    const neighbor = await f.connectGroup(2000000888);
    const foreign = 'Построили плавучую станцию на Сатурне.';
    const other = await f.storage.messages.append(neighbor, {
      chatId: neighbor.chatId,
      userId: 'vk:41',
      authorName: 'Аня',
      role: 'user',
      messageId: 'proposal',
      timestamp: f.start - 1000,
      text: foreign,
    });
    hideSources(f, withIdea ? [ids.limit] : Object.values(ids));
    switchSubject(f);
    const text = withIdea
      ? 'Предложили Венеру на высоте 55 км. Ограничения и итога в доступной ветке нет.'
      : 'Вижу только упоминание. Где хотели строить и что решили, установить не могу.';
    f.complete
      .mockResolvedValueOnce(
        useTool('run_code', {
          code: 'const h=await callTool("history_search",{query:"плавучую"});if(!h.messages.length)return await callTool("history_search",{query:"плавучей"});return await callTool("history_read",{ref:h.messages[0].ref,parents:2,replies:5});',
          finish: true,
        }),
      )
      .mockResolvedValueOnce({ ...answer, text });
    const q = f.submit(mention + ' ' + station.later, 43);
    await f.trace(q, 15000);
    const last = f.complete.mock.calls.at(-1)![0];
    const evidence = JSON.stringify(JSON.parse(last.messages[0]!.text!).evidence);
    expect(evidence.includes(station.idea)).toBe(withIdea);
    expect(evidence.includes(station.place)).toBe(withIdea);
    if (!withIdea) expect(evidence).toContain(station.unrelated);
    for (const [req] of f.complete.mock.calls) {
      expect(JSON.stringify(req.messages)).not.toContain(station.constraint);
      expect(JSON.stringify(req.messages)).not.toContain(foreign);
    }
    const dependencies = f.db
      .prepare('SELECT DISTINCT source_id FROM personal_answer_sources')
      .pluck()
      .all();
    expect(dependencies).not.toContain(ids.limit);
    expect(dependencies).not.toContain(other.id);
    expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(q);
    expect(f.sends.at(-1)?.text).toBe(text);
  } finally {
    await f.close();
  }
});
