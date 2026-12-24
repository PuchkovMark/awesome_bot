import { resolve } from 'node:path';
import { test, expect, vi } from 'vitest';
import { localHistoryEncoder } from '../../src/embeddings/e5';
import { estimateRequestInput } from '../../src/core/context/budget';
import { memoryStore } from '../../src/storage/memory-evidence';
import { semanticHistoryStore } from '../../src/storage/semantic-history-store';
import { tokenBudgetStore } from '../../src/storage/token-budget-store';
import type { LlmClient, LlmRequest } from '../../src/llm/types';
import { checkNameReplay, nameQuestions } from '../helpers/name-questions';
import { answer, fixture, peer } from '../helpers/application-response-fixture';

function packet(request: LlmRequest) {
  const message = request.messages.findLast((m) => m.role === 'user');
  return JSON.parse(message!.text!);
}

test.skipIf(process.env.RUN_HISTORY_E5 !== '1')(
  'тёзки, соседняя беседа и личка во время свёртки памяти и индексации большой группы',
  async () => {
    const encoder = localHistoryEncoder(
      resolve(process.env.HISTORY_MODEL_PATH || '.awesome-models/e5'),
    );
    const first = 'Я принесу проектор и удлинитель.';
    const second = 'Я распечатаю афиши.';
    const place = 'Сбор книг будет в читальном зале.';
    const neighbor = peer + 1;
    const controls = [
      {
        destination: neighbor,
        question: 'Что я обещала соседям?',
        response: 'Здесь не вижу обещания.',
      },
      {
        destination: 41,
        question: 'Что я обещала тебе лично?',
        response: 'В личке не вижу обещания.',
      },
    ];
    const release = Promise.withResolvers<void>();
    const main = vi.fn<LlmClient['complete']>(async (request) => {
      const data = packet(request);
      const control = controls.find((row) => data.current.text.includes(row.question));
      if (control) return { ...answer, text: control.response };
      const note = data.remembered?.[0]?.text;
      if (note === first) return { ...answer, text: 'Ты обещала принести проектор и удлинитель.' };
      if (note === second) return { ...answer, text: 'Ты обещала распечатать афиши.' };
      return { ...answer, text: 'В читальном зале.' };
    });
    const background = vi.fn<LlmClient['complete']>(async (request) => {
      const data = packet(request);
      if (typeof data.observations === 'string') {
        await release.promise;
        return { ...answer, text: JSON.stringify({ keep: [1, 2] }) };
      }
      const rows: [number, string, string, string][] = data.rows;
      return {
        ...answer,
        text: JSON.stringify({
          facts: rows.map(([row, , , quote]) => [quote, row]),
          memory: rows.map(([row, , , quote]) => ({ row, quote, status: 'confirmed' })),
        }),
      };
    });
    const app = await fixture({
      active: true,
      startAt: Date.UTC(2026, 11, 10, 12),
      model: 'deepseek-v4.1-flash',
      modelContextTokens: 32768,
      summaryIntervalMs: 350,
      toolMode: 'code',
      historyEncoder: encoder,
      modelClients: {
        client: { complete: main },
        auxiliaryClient: { complete: main },
        recapClient: { complete: background },
      },
    });
    try {
      const { storage, scope, db } = app;
      await app.connectGroup(neighbor);
      app.sends.length = 0;
      const vectors = () =>
        Number(
          db
            .prepare('SELECT count(*) FROM semantic_history_items WHERE vector IS NOT NULL')
            .pluck()
            .get(),
        );
      const memory = memoryStore(storage);
      const wait = { timeout: 30000, interval: 50 };
      await storage.chats.update(scope, { timezone: 'Europe/Moscow' });
      tokenBudgetStore(storage).update(scope, true, { total: 500000 }, app.start);
      app.name(41, 'Ира');
      app.name(42, 'Ира');
      for (let n = 0; n < 24; n++) {
        await storage.messages.append(scope, {
          chatId: scope.chatId,
          userId: `vk:${41 + n}`,
          messageId: 'plan-' + n,
          isGroupChat: true,
          authorName: n < 2 ? 'Ира' : 'Автор ' + n,
          role: 'user',
          text: n === 0 ? first : n === 1 ? second : 'Я подготовлю стенд ' + n + '.',
          timestamp: app.start - 86400000 + n,
        });
      }
      await vi.waitFor(() => expect(background).toHaveBeenCalledTimes(2), wait);
      expect(packet(background.mock.calls[1]![0]).observations).toContain(first);
      expect(memory.read(scope, 999)).toHaveLength(24);
      expect(memory.focus(scope, 999)).toEqual([]);
      db.prepare(
        `WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<10000)
     INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp)
     SELECT ?,'day-'||i,'vk:'||(i%118+43),'Участник '||(i%118+43),'user',
     CASE WHEN i%2=0 THEN 'Турнир, партия '||i ELSE 'Выставка, стенд '||i END,?-(10001-i)*2000 FROM n`,
      ).run(scope.chatId, app.start);
      semanticHistoryStore(storage).prepare(scope, true);
      // Вопрос застаёт непрерывный разговор. За две минуты уже написали больше 32 сообщений.
      expect(
        db
          .prepare('SELECT count(*) FROM messages WHERE chat_id=? AND timestamp>?')
          .pluck()
          .get(scope.chatId, app.start - 120000),
      ).toBeGreaterThan(32);
      await storage.messages.append(scope, {
        chatId: scope.chatId,
        userId: 'vk:51',
        messageId: 'books',
        isGroupChat: true,
        authorName: 'Саша',
        role: 'user',
        text: place,
        timestamp: app.start - 1000,
      });
      expect(
        db
          .prepare("SELECT count(DISTINCT user_id) FROM messages WHERE chat_id=? AND role='user'")
          .pluck()
          .get(scope.chatId),
      ).toBe(120);
      const initial = vectors();
      const timings: number[] = [];
      app.assess.mockResolvedValue({ ...answer, text: 'ответить' });
      const send = async (text: string, from: number, beforeDelivery?: () => Promise<void>) => {
        const start = performance.now();
        const id = app.submit(text, from);
        app.replay(id);
        await beforeDelivery?.();
        const trace = await app.trace(id, 30000);
        timings.push(Math.round(performance.now() - start));
        expect(trace.payload.publication.status).toBe('delivered');
        return packet(main.mock.calls.at(-1)![0]);
      };
      for (const [from, text] of [
        [41, first],
        [42, second],
      ] as const) {
        const data = await send('[club314|Пенёк] Что я обещала?', from);
        expect(main.mock.calls.at(-1)![0].system).toContain('Ты участник беседы');
        expect(data.remembered).toMatchObject([{ text }]);
        expect(data.current.authorLabel).toMatch(/^u\d+$/u);
        expect(data.current.authorLabel).toBe(data.remembered[0].people[0].label);
      }
      expect(memory.focus(scope, 20000)).toEqual([]);
      await vi.waitFor(() => expect(vectors()).toBeGreaterThan(initial), wait);
      // Один и тот же автор обращается из двух других чатов, пока Reflector ещё занят.
      const pending = controls.map(({ destination, question, response }) => {
        const start = performance.now();
        const text = destination === neighbor ? '[club314|Пенёк] ' + question : question;
        const id = app.submit(text, 41, undefined, destination);
        app.replay(id, destination);
        return { destination, question, response, id, start };
      });
      const controlMs = await Promise.all(
        pending.map(async ({ destination, question, response, id, start }) => {
          const trace = await app.trace(id, 30000, destination);
          const ms = Math.round(performance.now() - start);
          expect(trace.payload.publication.status).toBe('delivered');
          const calls = main.mock.calls.filter(([q]) => packet(q).current.text.includes(question));
          expect(calls).toHaveLength(1);
          const input = JSON.stringify(calls[0]![0].messages);
          expect(input).not.toMatch(/проектор|афиши|читальном зале|турнир|выставка/iu);
          expect(app.sends.filter((s) => s.peer_id === destination).map((s) => s.text)).toEqual([
            response,
          ]);
          return ms;
        }),
      );
      expect(memory.focus(scope, 20000)).toEqual([]);
      const initiative = await send('А куда нам нести книги?', 54, async () => {
        await vi.waitFor(
          () =>
            expect(
              db
                .prepare("SELECT state FROM group_reply_assessments WHERE kind='initiative'")
                .pluck()
                .get(),
            ).toBe('waiting'),
          wait,
        );
        expect(app.assess).not.toHaveBeenCalled();
        release.resolve();
      });
      expect(app.assess).toHaveBeenCalledTimes(1);
      expect(JSON.stringify(initiative)).toContain(place);
      expect(initiative).not.toHaveProperty('remembered');
      const spontaneous = main.mock.calls.at(-1)![0];
      expect(initiative.current.text).toContain('А куда нам нести книги?');
      // Учитываем и два токена, уже потраченных на решение об ответе.
      expect(estimateRequestInput(spontaneous) + spontaneous.maxOutputTokens).toBeLessThanOrEqual(
        9998,
      );
      expect(main).toHaveBeenCalledTimes(5);
      expect(app.sends).toHaveLength(5);
      const group = app.sends.filter((s) => s.peer_id === peer);
      expect(group.map((s) => s.text)).toEqual([
        'Ты обещала принести проектор и удлинитель.',
        'Ты обещала распечатать афиши.',
        'В читальном зале.',
      ]);
      await vi.waitFor(() => expect(memory.focus(scope, 20000)).toHaveLength(2), wait);
      expect(background).toHaveBeenCalledTimes(2);
      console.log(
        JSON.stringify({
          participants: 120,
          messages: 10000,
          before: initial,
          after: vectors(),
          delivered: group.length,
          neighborMs: controlMs[0],
          privateMs: controlMs[1],
          elapsedMs: timings,
        }),
      );
    } finally {
      release.resolve();
      await app.close();
      await encoder.close();
    }
  },
  120000,
);

test('шесть обращений по имени с повторами в одной беседе VK', async () => {
  const app = await fixture();
  try {
    for (const [i, question] of nameQuestions.entries()) await checkNameReplay(app, question, i);
    expect(app.sends).toHaveLength(nameQuestions.length);
  } finally {
    await app.close();
  }
});
