import { expect, test, vi } from 'vitest';
import { fixture } from './helpers/recap-choice';
import { answer, chat } from './helpers/application-response-fixture';
import { vkPollPages } from './helpers/vk-poll-pages';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { chatSummaryStore } from '../src/storage/chat-summary-store';
import { localDay } from '../src/core/chat-summaries/calendar';

type App = Awaited<ReturnType<typeof fixture>>;
const question = '[club314|Пенёк] Что обсуждали вчера?';
const facts = ['Предложили поездку.', 'Согласовали поездку.', 'Позже поездку отменили.'];
async function source(f: App, id: string, text: string, timestamp: number) {
  return f.storage.messages.append(f.scope, {
    chatId: chat,
    role: 'user',
    authorName: 'Таня',
    userId: 'vk:42',
    text,
    timestamp,
    messageId: id,
  });
}
test('длинный пересказ уступает очередь, восстанавливается с той же просьбой и учитывает запоздалую реплику по времени', async () => {
  const commands: unknown[] = [];
  const f = await fixture({
    commandChoiceClient: {
      async complete({ messages }) {
        commands.push(JSON.parse(messages[0]!.text!));
        return { ...answer, text: '{"action":"pass"}' };
      },
    },
    summaryFragmentSize: 1,
    summaryIntervalMs: 999999999,
    transport: vkPollPages().transport,
    stopTimeoutMs: 1200,
  });
  const gate = Promise.withResolvers<void>();
  const entered = Promise.withResolvers<void>();
  let restart = false;
  try {
    const t = f.start - 86400000;
    const day = localDay(t, 'UTC');
    await f.storage.chats.update(f.scope, { timezone: 'UTC' });
    tokenBudgetStore(f.storage).update(f.scope, true, { total: 2_000_000 }, f.start);
    const cached = await source(f, 'first', facts[0]!, t);
    const store = chatSummaryStore(f.storage, 'recap');
    const claim = store.claim(f.scope, day, 'fragment', [cached.id], [], f.start);
    if (claim?.kind !== 'owned') throw Error('Ожидался захват');
    store.finish(f.scope, claim.id, claim.token, facts[0]!);
    const filler = ' Подробности.'.repeat(160);
    await source(f, 'last', facts[2]!, t + 1000);
    for (let i = 1; i < 15; i++)
      await source(f, String(1000 + i), 'Ход подготовки ' + i + filler, t + i);
    await source(f, 'middle', facts[1]!, t + 16);
    const rowsRead: string[] = [];
    let ordinary = 0;
    f.complete.mockImplementation(async (req) => {
      if (req.tools?.length) {
        ordinary++;
        return { ...answer, text: 'Отвечаю на другой вопрос.' };
      }
      const data = JSON.parse(req.messages[0]!.text!) as {
        rows?: [string, string, string][];
        notes?: string[];
      };
      if (data.notes)
        return {
          ...answer,
          text: data.notes.filter((x) => facts.includes(x)).join(' ') || 'Подготовка.',
        };
      const line = data.rows![0]![2];
      if (rowsRead.length === 2 && !restart) {
        entered.resolve();
        await gate.promise;
      }
      rowsRead.push(line);
      return { ...answer, text: facts.includes(line) ? line : 'Подготовка.' };
    });
    const id = f.submit(question);
    await vi.waitFor(() => entered.promise, {
      timeout: 12000,
      message: 'Не дождались чтения следующего блока перед остановкой',
    });
    const other = f.submit('[club314|Пенёк] Другой вопрос', 73);
    await f.journaled(other);
    await source(f, 'late', 'ПОСЛЕ ПРОСЬБЫ', t + 200);
    restart = true;
    const restarting = f.restart();
    gate.resolve();
    await restarting;
    await expect
      .poll(() => f.sends.map((x) => x.text), { timeout: 12000 })
      .toContain(facts.join(' '));
    const sent = f.sends.map((x) => x.text);
    expect(sent.indexOf('Отвечаю на другой вопрос.')).toBeLessThan(sent.indexOf(facts.join(' ')));
    expect(ordinary).toBe(1);
    expect(commands).toEqual([{ request: 'Что обсуждали вчера?' }, { request: 'Другой вопрос' }]);
    expect(
      f.sends
        .filter((x) => x.text === facts.join(' '))
        .map((x) => x.reply_message?.conversation_message_id),
    ).toEqual([id]);
    expect(sent.filter((x) => x === 'собираю, минутку')).toHaveLength(0);
    expect(rowsRead).not.toContain(facts[0]);
    expect(rowsRead).not.toContain('ПОСЛЕ ПРОСЬБЫ');
    expect(f.db.prepare('SELECT count(*) FROM recap_requests').pluck().get()).toBe(0);
    expect(
      f.db
        .prepare("SELECT source_count FROM chat_summaries WHERE level='day' AND text=?")
        .pluck()
        .get(facts.join(' ')),
    ).toBe(17);
  } finally {
    gate.resolve();
    await f.close();
  }
}, 45000);

test('перезапуск во время сверки длинного пересказа подтверждает один документ по сохранённой квитанции', async () => {
  let text = '';
  const f = await fixture({
    documentFetch: vi.fn(),
    documentConverter: async () => ({ kind: 'unavailable' }),
    uploadDocument: async (_peer, file) => {
      text = Buffer.from(file.bytes).toString();
      return 'doc-314_89';
    },
    transport: vkPollPages().transport,
    stopTimeoutMs: 1200,
    summaryIntervalMs: 999999999,
  });
  const result = 'Начало. ' + 'Обсуждали дорогу. '.repeat(150) + 'Закончено.';
  const hold = f.holdReceipt((text) => text.includes('Начало.'));
  try {
    await source(f, 'old', 'Обсуждали дорогу.', f.start - 86400000);
    f.complete.mockResolvedValue({ ...answer, text: result });
    const id = f.submit(question);
    await vi.waitFor(() => hold.entered, {
      timeout: 12000,
      message: 'Не дождались сверки вложения при первом запуске',
    });
    expect(f.db.prepare('SELECT receipt FROM document_requests').pluck().get()).toBeTruthy();
    await f.restart(false, [], { retainReceipt: true });
    hold.release();
    await vi.waitFor(
      () => expect(f.db.prepare('SELECT count(*) FROM recap_requests').pluck().get()).toBe(0),
      { timeout: 6000 },
    );
    const parts = f.sends.filter((x) => x.text !== 'собираю, минутку');
    expect(parts).toHaveLength(1);
    expect(text).toBe(result);
    expect(parts[0]?.reply_message?.conversation_message_id).toBe(id);
    expect(f.complete).toHaveBeenCalledOnce();
  } finally {
    hold.release();
    await f.close();
  }
}, 45000);

test('после потери квитанции VK исход сверяется по ключу без повторной отправки', async () => {
  const f = await fixture({ summaryIntervalMs: 999999999 });
  const text = 'Встреча назначена на субботу.';
  try {
    await source(f, 'old', 'Решили встретиться в субботу.', f.start - 86400000);
    f.complete.mockResolvedValue({ ...answer, text });
    let sends = 0;
    f.failSend((message) =>
      message === text && sends++ === 0 ? 'unknownAfterDelivery' : undefined,
    );
    const id = f.submit(question);
    await vi.waitFor(
      () =>
        expect(
          f.db
            .prepare("SELECT count(*) FROM messages WHERE role='assistant' AND text=?")
            .pluck()
            .get(text),
        ).toBe(1),
      { timeout: 6000 },
    );
    expect(f.sends.filter((x) => x.text === text)).toHaveLength(1);
    expect(sends).toBe(1);
    expect(f.sends.at(-1)?.reply_message?.conversation_message_id).toBe(id);
    expect((await f.trace(id, 6000)).payload.publication.status).toBe('delivered');
    expect(f.complete).toHaveBeenCalledOnce();
  } finally {
    await f.close();
  }
}, 30000);
