import { resolve } from 'node:path';
import { expect, test, vi } from 'vitest';
import { localHistoryEncoder } from '../../src/embeddings/e5';
import type { LlmClient, LlmRequest } from '../../src/llm/types';
import { memoryStore } from '../../src/storage/memory-evidence';
import { semanticHistoryStore } from '../../src/storage/semantic-history-store';
import { tokenBudgetStore } from '../../src/storage/token-budget-store';
import { answer, fixture, peer } from '../helpers/application-response-fixture';
import type { Packet } from '../helpers/mastra-recap-fixture';

const count = 10_000;
const first = 'Я принесу проектор и удлинитель.';
const second = 'Я распечатаю афиши.';
const extra = 'В перерыве сыграли три партии.';
const receipt = { input: 120, output: 35 };

function line(n: number) {
  if (n === 1) return first;
  if (n === count) return second;
  if (n === count / 2) return extra;
  return n % 2 ? 'Выставка, стенд ' + n : 'Турнир, партия ' + n;
}

function seedDay(app: Awaited<ReturnType<typeof fixture>>) {
  const { db, scope } = app;
  app.name(41, 'Ира');
  app.name(42, 'Ира');
  const insert =
    db.prepare(`INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
  VALUES(?,?,?,?,'user',?,?)`);
  db.transaction(() => {
    for (let i = 1; i <= count; i++) {
      const author = i === 1 ? 41 : i === count ? 42 : 43 + (i % 118);
      insert.run(
        scope.chatId,
        'day-' + i,
        'vk:' + author,
        author < 43 ? 'Ира' : 'Участник ' + author,
        line(i),
        app.start - 86400000 + i * 1000,
      );
    }
  })();
  const authors = db
    .prepare("SELECT count(DISTINCT user_id) FROM messages WHERE chat_id=? AND role='user'")
    .pluck()
    .get(scope.chatId);
  expect(authors).toBe(120);
  return authors;
}

function packet(request: LlmRequest): {
  current: { text: string };
  remembered?: { text: string }[];
} {
  const message = request.messages.findLast((m) => m.role === 'user');
  return JSON.parse(message!.text!);
}

const reply: LlmClient['complete'] = async (request) => {
  const { current, remembered } = packet(request);
  if (current.text.includes('Что я обещала?')) {
    const fact = remembered?.[0]?.text;
    return { ...answer, text: fact ? 'Твои слова — «' + fact + '»' : 'Не вижу обещания.' };
  }
  if (
    request.tools?.some((tool) => tool.name === 'chat_recap') &&
    current.text.includes('Что было вчера?')
  )
    return {
      kind: 'tool_calls',
      text: null,
      calls: [{ id: 'period', name: 'chat_recap', arguments: '{}' }],
      usage: answer.usage,
    };
  return { ...answer, text: 'Слышу тебя.' };
};

test.skipIf(process.env.RUN_HISTORY_E5 !== '1')(
  'прямые ответы во время индексации и фонового пересказа, готовый день после перезапуска',
  async ({ onTestFinished }) => {
    const encoder = localHistoryEncoder(
      resolve(process.env.HISTORY_MODEL_PATH || '.awesome-models/e5'),
    );
    onTestFinished(() => encoder.close());
    const resume = Promise.withResolvers<void>();
    const seen: string[] = [];
    const recap = vi.fn<LlmClient['complete']>(async (request) => {
      const { rows }: Packet = JSON.parse(request.messages[0]!.text!);
      // Удерживаем первую порцию, пока три независимых обращения проходят до доставки.
      if (!seen.length) await resume.promise;
      seen.push(...rows.map((r) => r[3]));
      const selected = rows.filter((r) => r[3] === first || r[3] === second || r[3] === extra);
      const facts = selected.map(([row, , , quote]) => [quote, row]);
      const memory = selected
        .filter((r) => r[3] !== extra)
        .map(([row, , , quote]) => ({ row, quote, status: 'confirmed' }));
      return {
        ...answer,
        text: JSON.stringify({
          facts,
          memory,
          ...(!facts.length && { text: 'Обсуждали подготовку.' }),
        }),
        usage: receipt,
      };
    });
    const main = vi.fn<LlmClient['complete']>(reply);
    const app = await fixture({
      startAt: Date.UTC(2026, 11, 10, 12),
      model: 'deepseek-v4.1-flash',
      modelContextTokens: 128000,
      toolMode: 'code',
      summaryIntervalMs: 350,
      historyEncoder: encoder,
      modelClients: {
        client: { complete: main },
        auxiliaryClient: { complete: main },
        recapClient: { complete: recap },
      },
    });
    try {
      const { scope, storage, db } = app;
      const neighbor = peer + 1;
      await app.connectGroup(neighbor);
      app.sends.length = 0;
      await storage.chats.update(scope, { timezone: 'Europe/Moscow' });
      const authors = seedDay(app);
      semanticHistoryStore(storage).prepare(scope, true);
      const vectors = db
        .prepare(
          'SELECT count(vector) FROM semantic_history_items WHERE chat_id=? AND generation=?',
        )
        .pluck();
      const indexed = () => Number(vectors.get(scope.chatId, scope.generation));
      const wait = { interval: 50, timeout: 30000 };
      const budget = () => tokenBudgetStore(storage).read(scope, true, app.start).summary!;
      await vi.waitFor(() => expect(recap).toHaveBeenCalledOnce(), wait);
      const before = indexed();
      const reserved = budget().reserved;
      expect(reserved).toBeGreaterThan(0n);
      const request = async (destination: number, text: string, from = 41) => {
        const start = performance.now();
        const id = app.submit(
          (destination === 41 ? '' : '[club314|Пенёк] ') + text,
          from,
          undefined,
          destination,
        );
        app.replay(id, destination);
        const trace = await app.trace(id, 30000, destination);
        expect(trace.payload.publication.status).toBe('delivered');
        return Math.round(performance.now() - start);
      };
      const rooms = [peer, neighbor, 41];
      // Индекс должен продвинуться именно во время ожидания квитанции VK.
      const held = app.holdReceipt((text) => text === 'Слышу тебя.');
      const overlap = async () => {
        try {
          await held.entered;
          const atSend = indexed();
          await vi.waitFor(() => expect(indexed()).toBeGreaterThan(atSend), wait);
          return { atSend, during: indexed() };
        } finally {
          held.release();
        }
      };
      const [progress, elapsedMs] = await Promise.all([
        overlap(),
        Promise.all(rooms.map((destination) => request(destination, 'Ты меня слышишь?'))),
      ]);
      expect(main).toHaveBeenCalledTimes(3);
      for (const destination of rooms)
        expect(app.sends.filter((s) => s.peer_id === destination).map((s) => s.text)).toEqual([
          'Слышу тебя.',
        ]);
      expect(seen).toHaveLength(0);
      expect(budget().reserved).toBe(reserved);
      resume.resolve();
      const completed = db
        .prepare(
          `SELECT source_count FROM chat_summaries WHERE chat_id=? AND generation=? AND level='rolling' AND text IS NOT NULL`,
        )
        .pluck();
      await vi.waitFor(
        () => expect(completed.get(scope.chatId, scope.generation)).toBe(count),
        wait,
      );
      expect(seen).toHaveLength(count);
      expect(seen.findIndex((s, i) => s !== line(i + 1))).toBe(-1);
      const calls = recap.mock.calls.length;
      expect(calls).toBeGreaterThan(1);
      const confirmed = calls * (receipt.input + receipt.output);
      const settled = { confirmed: BigInt(confirmed), reserved: 0n };
      expect(budget()).toMatchObject(settled);
      await app.restart(true, [neighbor, 41]);
      const saved = memoryStore(storage).read(scope, Number.MAX_SAFE_INTEGER);
      expect(saved.map((f) => f.text).sort()).toEqual([first, second].sort());
      for (const fact of saved) {
        expect(await storage.messages.get(scope, fact.latest)).toMatchObject({
          text: fact.text,
          userId: fact.text === first ? 'vk:41' : 'vk:42',
        });
      }
      const recalledMs: number[] = [];
      for (const [author, expected] of [
        [41, first],
        [42, second],
      ] as const) {
        recalledMs.push(await request(peer, 'Что я обещала?', author));
        expect(packet(main.mock.calls.at(-1)![0]).remembered).toMatchObject([{ text: expected }]);
        expect(app.sends.at(-1)).toMatchObject({
          peer_id: peer,
          text: 'Твои слова — «' + expected + '»',
        });
      }
      for (const destination of [neighbor, 41]) {
        await request(destination, 'Что я обещала?');
        const input = JSON.stringify(main.mock.calls.at(-1)![0].messages);
        expect(input).not.toMatch(/проектор|афиши|три партии/iu);
        expect(app.sends.at(-1)).toMatchObject({ peer_id: destination, text: 'Не вижу обещания.' });
      }
      const cachedMs = await request(peer, 'Что было вчера?');
      expect(recap).toHaveBeenCalledTimes(calls);
      expect(app.sends).toHaveLength(8);
      const summary = app.sends.at(-1)!;
      expect(summary.peer_id).toBe(peer);
      for (const fact of [first, extra, second]) expect(summary.text.split(fact)).toHaveLength(2);
      expect(
        db
          .prepare(
            `SELECT sum(cache_hits) FROM recap_usage WHERE chat_id=? AND generation=? AND purpose='direct'`,
          )
          .pluck()
          .get(scope.chatId, scope.generation),
      ).toBe(1);
      expect(
        db
          .prepare(
            `SELECT sum(calls) calls,sum(input_tokens+output_tokens) tokens,sum(incomplete) incomplete
          FROM recap_usage WHERE chat_id=? AND generation=? AND purpose='summary'`,
          )
          .get(scope.chatId, scope.generation),
      ).toEqual({ calls, tokens: confirmed, incomplete: 0 });
      expect(budget()).toMatchObject(settled);
      console.log(
        JSON.stringify({
          messages: count,
          authors,
          before,
          ...progress,
          elapsedMs,
          calls,
          confirmed,
          recalledMs,
          cachedMs,
          remembered: saved.length,
        }),
      );
    } finally {
      resume.resolve();
      await app.close();
    }
  },
);
