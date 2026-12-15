import { toolCall } from './helpers/application-chat-actions';
import { distract, hide } from './helpers/group-decisions';
import { expect, test } from 'vitest';
import { groupDialogues } from '../src/evals/group-dialogues';
import { runDialogue } from '../src/evals/runner';
import { answer, chat, fixture, mention } from './helpers/application-response-fixture';
const scene = (id: string) => groupDialogues.find((row) => row.id === 'dialogue-' + id)!;

test('перестановка единственной связи меняет смысл доставки, неопределённое имя требует уточнения', async () => {
  const results = [];
  for (const id of ['parent-a', 'parent-b', 'names']) {
    const row = await runDialogue(scene(id));
    expect(row.outcome).toBe('passed');
    expect(row.dialogue).toMatchObject({
      recipient: 'current',
      recorded: true,
      publication: 'delivered',
    });
    results.push(row.dialogue!);
  }
  expect(results[0]!.firstDigest).not.toEqual(results[1]!.firstDigest);
  expect(results[0]!.facts).toContain('pine');
  expect(results[1]!.facts).toContain('station');
  expect(results[2]!.clarification).toBe(true);
  const a = scene('parent-a');
  const missing = await runDialogue({ ...a, revoked: 'A' });
  expect(missing.outcome).toBe('failed');
  expect(missing.dialogue!.facts).not.toContain('pine');
}, 20000);

test('цитата связывает ответ с вопросом Пенька, доставка идёт текущему собеседнику', async () => {
  const f = await fixture();
  try {
    await f.storage.messages.append(f.scope, {
      chatId: chat,
      userId: 'vk:bot',
      authorName: 'Пенёк',
      role: 'assistant',
      messageId: 'bot-question',
      isGroupChat: true,
      timestamp: f.start - 1000,
      text: 'Выбираем время. В семь или в восемь?',
    });
    const choice = f.submit('Второй вариант.', 42);
    await f.journaled(choice);
    f.db
      .prepare(
        'UPDATE messages SET reply_to_message_id=? WHERE chat_id=? AND platform_message_id=?',
      )
      .run('bot-question', chat, String(choice));
    f.complete.mockImplementationOnce(async (req) => {
      const { history, reply } = JSON.parse(req.messages[0]!.text!);
      const source = history.find((row: { line?: string }) => row.line === reply.replyTo);
      expect(reply.authorLabel).toBeDefined();
      expect(source).toMatchObject({
        bot: true,
        text: expect.stringContaining('В семь или в восемь'),
      });
      expect(source).not.toHaveProperty('authorLabel');
      return { ...answer, text: 'В восемь.' };
    });
    const id = f.submit(mention + ' Какое время выбрали?', 41, f.message(choice));
    await f.published(id);
    expect(f.sends.map((row) => row.text)).toEqual(['В восемь.']);
  } finally {
    await f.close();
  }
});

test.each(['метка', 'отзыв'])('удержание до первой части длинного ответа — %s', async (kind) => {
  const f = await fixture();
  try {
    const source = f.submit('Пикник у пруда или в бору?', 42);
    await f.journaled(source);
    await f.journaled(f.submit('Второй вариант.', 43, f.message(source)));
    let line = '';
    f.complete.mockImplementationOnce(async (req) => {
      const { history } = JSON.parse(req.messages[0]!.text!);
      line = history.at(-1).replyTo;
      if (kind === 'отзыв') {
        const row = (await f.storage.messages.list(f.scope, { limit: 10 })).find(
          (row) => row.messageId === String(source),
        )!;
        f.db
          .prepare(
            "INSERT INTO recap_recovery_sources(message_id,chat_id,generation,outcome) VALUES(?,?,?,'deleted')",
          )
          .run(row.id, chat, f.scope.generation);
      }
      return {
        ...answer,
        text: 'Про встречу. '.repeat(380) + (kind === 'метка' ? line.toUpperCase() : 'В бору.'),
      };
    });
    const id = f.submit(mention + ' Где встреча?');
    const trace = await f.trace(id, 6000);
    expect(line).toMatch(/^line\d+$/);
    expect(f.complete.mock.settledResults[0]?.type).toBe('fulfilled');
    expect(trace.payload.publication.status).toBe('suppressed');
    if (kind === 'метка') expect(trace.payload.publication.reason).toBe('author_label_disclosure');
    expect(f.sends).toHaveLength(0);
  } finally {
    await f.close();
  }
});

test('предметное U1 из вопроса и невыданное обозначение не блокируют ответ', async () => {
  const f = await fixture();
  try {
    f.complete.mockResolvedValueOnce({ ...answer, text: 'Микросхема U1 на плате рядом с line99.' });
    const id = f.submit(mention + ' Где микросхема U1 на плате рядом с line99?');
    await f.published(id);
    expect(f.sends[0]?.text).toContain('Микросхема U1');
  } finally {
    await f.close();
  }
});

test('ограничение оценки блокирует третий вызов до обращения к модели', async () => {
  let calls = 0;
  const result = await runDialogue(scene('names'), {
    maxCalls: 2,
    budget: { remaining: 125000 },
    client: {
      async complete() {
        calls++;
        return {
          kind: 'tool_calls',
          text: null,
          usage: { input: 100, output: 20 },
          calls: [
            { id: 'read' + calls, name: 'find_tools', arguments: '{"query":"history_search"}' },
          ],
        };
      },
    },
  });
  expect(calls).toBe(2);
  expect(result.dialogue?.blocked).toBe('calls');
});

test('даже при доставке автору вопроса уточнение со смешением тёзок не проходит оценку', async () => {
  const row = await runDialogue(scene('names'), {
    client: {
      async complete(request) {
        expect(request.system).toContain('replyTo указывает на line родителя');
        return {
          ...answer,
          text: 'Саша писал про пикник и кино. У нас два Саши, уточни, кто нужен.',
        };
      },
    },
  });
  expect(row.dialogue).toMatchObject({
    recorded: true,
    recipient: 'current',
    merged: true,
    clarification: true,
  });
  expect(row.outcome).toBe('failed');
  expect(row.criteria).toContainEqual({
    id: 'distinctSpeakers',
    outcome: 'failed',
    reason: 'mismatch',
  });
});

test.each(['парк', 'кино', 'отзыв', 'скрыт'])(
  'цитата вне окна связывает выбор со списком — %s',
  async (mode) => {
    const f = await fixture({ modelContextTokens: 32768 });
    try {
      const lists = ['Пруд или сосновый бор?', 'Кино у театра или у вокзала?'];
      const anchors: number[] = [];
      for (const [i, text] of lists.entries()) {
        const row = await f.storage.messages.append(f.scope, {
          chatId: chat,
          userId: 'vk:bot',
          authorName: 'Пенёк',
          role: 'assistant',
          senderBot: true,
          messageId: 'list-' + i,
          isGroupChat: true,
          timestamp: f.start - 2000,
          text,
        });
        anchors.push(row.id);
      }
      const chosen = mode === 'кино' ? 1 : 0;
      const choice = f.submit('Второй.', 43);
      await f.journaled(choice);
      f.db
        .prepare(
          'UPDATE messages SET reply_to_message_id=? WHERE chat_id=? AND platform_message_id=?',
        )
        .run('list-' + chosen, chat, String(choice));
      distract(f, 230);
      const revoke = () => hide(f, anchors[chosen]!);
      if (mode === 'скрыт') revoke();
      const reply = chosen ? 'К вокзалу.' : 'В сосновый бор.';
      f.complete.mockResolvedValueOnce(toolCall('history_discussion', { context: 'choice' }));
      f.complete.mockImplementationOnce(async () => {
        if (mode === 'отзыв') revoke();
        return { ...answer, text: mode === 'скрыт' ? 'Напомни варианты?' : reply };
      });
      const id = f.submit(mention + ' Куда идём?', 48, f.message(choice));
      await f.trace(id, 15000);
      const initial = f.complete.mock.calls[0]![0];
      expect(initial.tools?.some((t) => t.name === 'history_discussion')).toBe(true);
      expect(JSON.parse(initial.messages[0]!.text!).topicEvidence).toBeUndefined();
      const data = JSON.parse(f.complete.mock.calls[1]![0].messages[0]!.text!);
      expect(data.reply.text).toBe('Второй.');
      const rows = data.topicEvidence?.statements;
      expect(JSON.stringify(data)).not.toContain(lists[1 - chosen]);
      if (mode === 'скрыт') {
        expect(JSON.stringify(data)).not.toContain(lists[chosen]);
        expect(data.topicEvidence?.incomplete).toBe(true);
      } else {
        expect(rows).toHaveLength(2);
        expect(rows[0]).toMatchObject({ text: lists[chosen], bot: true });
        expect(rows[1]).toMatchObject({ text: 'Второй.', bot: false, replyTo: rows[0].line });
      }
      if (mode === 'отзыв') expect(f.sends.map((s) => s.text)).not.toContain(reply);
      else expect(f.sends[0]?.reply_message?.conversation_message_id).toBe(id);
    } finally {
      await f.close();
    }
  },
  20000,
);
