import { vi, expect, test } from 'vitest';
import type { LlmRequest } from '../../src/llm/types';
import { chatSummaryStore } from '../../src/storage/chat-summary-store';
import { localDay } from '../../src/core/chat-summaries/calendar';
import { summaryEngine } from '../../src/core/chat-summaries/worker';
import { until, chat, answer } from '../helpers/application-response-fixture';
import { fixture } from '../helpers/recap-choice';
import { estimateRequestInput } from '../../src/core/context/budget';
import { catalogReserve } from '../../src/core/context/history-window';
import { tokenBudgetStore } from '../../src/storage/token-budget-store';
import { denseRecapDate, denseRecapFacts, seedDenseRecapDay } from '../helpers/dense-recap-day';

test('пересказ насыщенного дня из 1430 сообщений восстанавливается после обрыва большого фрагмента', async () => {
  const modelContextTokens = 9024;
  const f = await fixture({ modelContextTokens, startAt: denseRecapDate });
  try {
    const count = 1430;
    seedDenseRecapDay(f.db, chat);
    expect(
      f.db
        .prepare(
          "SELECT count(*) FROM messages WHERE chat_id=? AND platform_message_id LIKE 'dense-%' AND text<>'👍'",
        )
        .pluck()
        .get(chat),
    ).toBe(1202);
    let interruptedBatch: string | undefined;
    let recovered = false;
    const facts = [denseRecapFacts[0], 'Ира принесёт ключ от зала Б.', denseRecapFacts[2]];
    f.complete.mockImplementation(async (request) => {
      const input = estimateRequestInput(request);
      expect(input + request.maxOutputTokens).toBeLessThanOrEqual(modelContextTokens);
      const text = request.messages[0]!.text!;
      if (text === interruptedBatch) {
        expect(request.maxOutputTokens).toBe(4096);
        recovered = true;
      } else if (input > 4000) {
        expect(request.maxOutputTokens).toBe(2048);
        if (interruptedBatch === undefined) {
          interruptedBatch = text;
          return { kind: 'incomplete', text: 'Обрыв', usage: { input: 1000, output: 2048 } };
        }
      }
      const found = facts.filter((fact) => text.includes(fact));
      if (text.includes('Ира') && text.includes(denseRecapFacts[1])) found.push(facts[1]!);
      return { ...answer, text: found.join(' ') || 'Обсудили репетицию.' };
    });
    f.submit('[club314|Пенёк] Что обсуждали вчера?');
    await expect
      .poll(() => f.sends.map((row) => row.text), { timeout: 15000 })
      .toEqual([facts.join(' ')]);
    expect(f.choice).toHaveBeenCalledOnce();
    const [choice] = f.choice.mock.calls[0]!;
    // В полном журнале выбор делает основная модель. Сжатие дня не зависит
    // от числа последних строк, попавших вместе с каталогом в малое окно.
    expect(choice.tools?.map((t) => t.name)).toEqual(
      expect.arrayContaining(['find_tools', 'run_code', 'chat_recap']),
    );
    const visible = JSON.parse(choice.messages[0]!.text!);
    expect(visible.earlier?.partial).toBe(true);
    expect(visible.history.at(-1)?.text).toBe(denseRecapFacts[2]);
    expect(visible.current.text).toBe('Что обсуждали вчера?');
    await expect(f.choice.mock.results[0]!.value).resolves.toMatchObject({
      kind: 'tool_calls',
      calls: [{ name: 'chat_recap' }],
    });
    expect(
      estimateRequestInput(choice) + choice.maxOutputTokens + catalogReserve,
    ).toBeLessThanOrEqual(modelContextTokens);
    expect(recovered).toBe(true);
    expect(
      f.db
        .prepare("SELECT source_count FROM chat_summaries WHERE level='day' AND text=?")
        .pluck()
        .get(facts.join(' ')),
    ).toBe(count);
  } finally {
    await f.close();
  }
});

test('пересказ 10 000 сообщений сохраняет факты из начала, середины и конца, затем использует кеш', async () => {
  const f = await fixture();
  try {
    tokenBudgetStore(f.storage).update(f.scope, true, { total: 5_000_000 }, f.start);
    const insert = f.db.prepare(
      "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES(?,?,'vk:41','Ира','user',?,?)",
    );
    const facts = ['Предложили зал Б', 'Согласовали зал Б', 'Позже бронь зала отменили'];
    f.db.transaction(() => {
      for (let i = 1; i <= 10000; i++)
        insert.run(
          chat,
          'load-' + i,
          i === 1
            ? facts[0]
            : i === 5010
              ? facts[1]
              : i === 10000
                ? facts[2]
                : i % 20 === 0
                  ? 'Подготовка продолжается'
                  : '👍',
          f.start - 86_400_000 + i,
        );
    })();
    const store = chatSummaryStore(f.storage, 'recap');
    const timezone = (await f.storage.contextState.settings(f.scope))!.timezone;
    const day = localDay(f.start - 86_400_000, timezone);
    const ids = store.chronologicalIds(f.scope, day, store.bounds(f.scope).cutoff!);
    expect(ids).toHaveLength(10000);
    const first = store.claim(f.scope, day, 'fragment', ids.slice(0, 250), [], f.start);
    if (first?.kind !== 'owned') throw Error('Ожидалась готовая к сжатию часть');
    store.finish(f.scope, first.id, first.token, facts[0]!);
    const other = await f.connectGroup(2000000777);
    await f.storage.messages.append(other, {
      chatId: other.chatId,
      role: 'user',
      userId: 'vk:41',
      authorName: 'Ира',
      text: 'Чужая тайна',
      timestamp: f.start - 86_400_000,
      messageId: 'neighbor',
    });
    let maximum = 0;
    f.complete.mockImplementation(async (request) => {
      const data = request.messages[0]!.text!;
      expect(data).not.toMatch(/👍|Чужая тайна/u);
      if (JSON.parse(data).rows) expect(data).not.toContain(facts[0]);
      maximum = Math.max(maximum, estimateRequestInput(request));
      const found = facts.filter((fact) => data.includes(fact));
      return { ...answer, text: found.length ? found.join('. ') : 'Подготовка продолжается' };
    });
    const ask = () => f.submit('[club314|Пенёк] Что было вчера?');
    ask();
    await expect
      .poll(() => f.sends.some((row) => facts.every((fact) => row.text.includes(fact))), {
        timeout: 15000,
        interval: 50,
      })
      .toBe(true);
    expect(maximum).toBeLessThanOrEqual(8000);
    const calls = f.complete.mock.calls.length;
    expect(calls).toBeGreaterThanOrEqual(40);
    const final = store.entries(f.scope, day, 'day', ids.at(-1)!)[0]!;
    expect(store.sources(f.scope, final.id)).toEqual(ids);
    expect(f.sends.at(-1)?.text).toBe(facts.join('. '));
    const usage = f.db
      .prepare(
        `SELECT count(*) AS calls,sum(input_tokens) AS input,
      sum(output_tokens) AS output FROM token_budget_attempts WHERE chat_id=? AND generation=?`,
      )
      .get(chat, f.scope.generation);
    // Основная модель отдельно выбирает пересказ, затем идут чтения и сжатие.
    expect(f.choice).toHaveBeenCalledTimes(1);
    expect(usage).toEqual({ calls: calls + 1, input: calls + 1, output: calls + 1 });
    if (process.env.RECAP_LOAD_REPORT) {
      const { writeFileSync } = await import('node:fs');
      writeFileSync(
        process.env.RECAP_LOAD_REPORT,
        JSON.stringify({
          modelContextTokens: 16000,
          inputLimit: 8000,
          maxInput: maximum,
          messages: ids.length,
          cached: 250,
          calls,
          usage,
          delivered: true,
        }),
        { flag: 'wx' },
      );
    }
    const again = ask();
    await until(() =>
      expect(
        f.sends.some(
          (row) =>
            row.reply_message?.conversation_message_id === again &&
            facts.every((fact) => row.text.includes(fact)),
        ),
      ).toBe(true),
    );
    expect(f.complete.mock.calls.length).toBe(calls);
  } finally {
    await f.close();
  }
});

test('после закрытия 9999 сообщений позднее уточнение читает только одну новую реплику и обновляет неделю', async () => {
  const f = await fixture();
  try {
    const store = chatSummaryStore(f.storage);
    const read = vi.spyOn(store, 'messages');
    const engine = summaryEngine(store, 250);
    const day = localDay(f.start - 86400000, 'UTC');
    const add = f.db.prepare(
      "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES(?,?,'vk:41','Ира','user',?,?)",
    );
    f.db.transaction(() => {
      for (let i = 1; i < 10000; i++)
        add.run(
          chat,
          'late-' + i,
          i === 1 ? 'Зал Б' : i === 5000 ? 'Принесу ключ' : '👍',
          day.from + i,
        );
    })();
    const facts = ['Зал Б', 'Принесу ключ', 'Встреча 28 ноября'];
    let calls = 0;
    const run = () => ({
      scope: f.scope,
      cutoff: store.bounds(f.scope).cutoff!,
      current: () => true,
      compression: {
        signal: new AbortController().signal,
        sessionId: 'synthetic',
        inputLimit: 3500,
        outputLimit: 512,
        async invoke(request: LlmRequest) {
          calls++;
          const data = request.messages[0]!.text!;
          return { ...answer, text: facts.filter((fact) => data.includes(fact)).join('. ') };
        },
      },
    });
    await engine.maintain(run(), day.from, day.to, 'UTC');
    expect(read.mock.calls.map((call) => call[1].length)).toEqual([...Array(39).fill(250), 249]);
    const previous = run().cutoff;
    add.run(chat, 'late-10000', facts[2], day.from + 10000);
    read.mockClear();
    await engine.maintain(run(), day.from, day.to, 'UTC');
    expect(read.mock.calls.map((call) => call[1].length)).toEqual([1]);
    const latest = store.entries(f.scope, day, 'day', run().cutoff)[0]!;
    expect(latest.count).toBe(10000);
    expect(facts.every((fact) => latest.text.includes(fact))).toBe(true);
    expect(store.entries(f.scope, day, 'day', previous)[0]?.count).toBe(9999);
    const week = { from: localDay(day.to, 'UTC', -7).from, to: day.to, timezone: 'UTC' };
    expect(store.entries(f.scope, week, 'rolling', run().cutoff)[0]?.text).toContain('28 ноября');
    read.mockClear();
    const before = calls;
    await engine.maintain(run(), day.from, day.to, 'UTC');
    expect(read).not.toHaveBeenCalled();
    expect(calls).toBe(before);
  } finally {
    await f.close();
  }
});
