import { test, expect, vi } from 'vitest';
import { openMastra } from '../src/app/mastra/runtime';
import { createModelClient } from '../src/app/mastra/model';
import { rememberFacts, memoryStore } from '../src/storage/memory-evidence';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { tokenBudgetStore } from '../src/storage/token-budget-store';
import { completion, llmConfig, toolCall } from './helpers/llm-http';
import {
  answer,
  fixture,
  mention,
  peer,
  standardFixture,
} from './helpers/application-response-fixture';

test.each(['в клуб', 'в школу'])(
  'группа после переноса %s, актуальное решение из памяти и первоначальное из журнала',
  async (place) => {
    const runtime = await openMastra();
    try {
      const original = 'Обмен книгами состоится в библиотеке.';
      const correction = 'Теперь приносите книги ' + place + '.';
      const response = (data: ReturnType<typeof completion>) =>
        Response.json({ ...data, usage: { prompt_tokens: 64, completion_tokens: 9 } });
      const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
        response(completion('Сначала в библиотеке.')),
      );
      fetch
        .mockResolvedValueOnce(response(completion(correction)))
        .mockResolvedValueOnce(
          response(
            completion(null, 'tool_calls', {
              tool_calls: [
                toolCall('read', 'history_search', JSON.stringify({ query: 'книгами', limit: 5 })),
              ],
            }),
          ),
        )
        .mockResolvedValueOnce(new Response(null, { status: 503 }));
      const route = vi.fn(async (_url: string, _init: RequestInit) =>
        response(completion('{"mode":"direct"}')),
      );
      const app = await fixture({
        taskChoiceClient: createModelClient(runtime, llmConfig, 'routing', { fetch: route }),
        model: llmConfig.model,
        toolMode: 'standard',
        modelContextTokens: 32768,
        maintainLease: true,
        modelClients: {
          client: createModelClient(runtime, llmConfig, 'answer', { fetch }),
          auxiliaryClient: createModelClient(runtime, llmConfig, 'helper', { fetch }),
        },
      });
      try {
        const scope = app.scope;
        const life = lifecycleBackend(app.storage);
        const memory = memoryStore(app.storage);
        const append = (text: string, n: number, age: number) =>
          app.storage.messages.append(scope, {
            chatId: scope.chatId,
            userId: 'vk:73',
            messageId: 'seed' + n,
            isGroupChat: true,
            role: 'user',
            authorName: 'Саша',
            text,
            timestamp: app.start - age,
          });
        for (const [i, text] of [original, correction].entries()) {
          const { id } = await append(text, i, (20 - i) * 86400000);
          const previous = memory.read(scope, id)[0]?.id;
          life.transaction(scope, (db) =>
            rememberFacts(
              db,
              scope,
              [
                {
                  text,
                  status: 'confirmed',
                  sources: [{ id, role: 'author' }],
                  ...(previous && { previous }),
                },
              ],
              new Set([id]),
            ),
          );
        }
        for (let i = 0; i < 120; i++)
          await append('Обсуждаем шахматы. '.repeat(25) + i, i + 2, 2000);
        tokenBudgetStore(app.storage).update(scope, true, { total: 250000 }, app.start);
        const send = (question: string) => app.submit('[club314|Пенёк] ' + question);
        const now = await app.trace(send('Куда теперь приносить книги?'), 15000);
        expect(now.payload.publication.status).toBe('delivered');
        expect(app.sends.at(-1)?.text).toContain(correction);
        expect(fetch).toHaveBeenCalledOnce();
        const body = (n: number) => JSON.parse(String(fetch.mock.calls[n]![1].body));
        const current = JSON.parse(body(0).messages.at(-1).content);
        expect(current.remembered).toMatchObject([{ text: correction }]);
        expect(JSON.stringify(current)).not.toContain(original);
        route.mockClear();
        const historyId = send('Куда первоначально приносили книги?');
        const past = await app.trace(historyId, 15000);
        expect(past.payload.publication.status).toBe('delivered');
        expect(fetch).toHaveBeenCalledTimes(4);
        expect(JSON.parse(body(1).messages.at(-1).content).remembered).toBeUndefined();
        expect(body(1).tools.map((t: { function: { name: string } }) => t.function.name)).toContain(
          'history_search',
        );
        for (const n of [2, 3]) {
          const last = body(n).messages.at(-1);
          expect(last).toMatchObject({ role: 'tool', tool_call_id: 'read' });
          expect(last.content).toContain(original);
        }
        expect(past.payload.diagnostics?.attempts.map((a) => a.trace?.effort)).toEqual([
          'max',
          'max',
          'max',
        ]);
        expect(route).toHaveBeenCalledOnce();
        expect(JSON.parse(String(route.mock.calls[0]![1].body)).reasoning_effort).toBe('low');
        expect(past.payload.summary).toMatchObject({
          attemptsPerStep: [1, 2, 1],
          usage: {
            input: { knownTokens: 192, unknownAttempts: 1 },
            output: { knownTokens: 27, unknownAttempts: 1 },
          },
        });
        expect(app.sends.at(-1)?.text).toContain('Сначала в библиотеке.');
        app.replay(historyId, peer);
        await app.journaled(app.submit('Спасибо!'));
        expect(app.sends.filter((row) => row.text.includes('Сначала в библиотеке.'))).toHaveLength(
          1,
        );
      } finally {
        await app.close();
      }
    } finally {
      await runtime.shutdown();
    }
  },
  45000,
);

async function earlierPlans(app: Awaited<ReturnType<typeof standardFixture>>) {
  const lines = [
    'Во вторник принесу проектор и ключ.',
    'Я принесу экран.',
    'Не смогу принести проектор.',
    'Встреча в 19:45, зал Б.',
  ];
  const { scope, storage } = app;
  for (let i = 0; i < 124; i++) {
    await storage.messages.append(scope, {
      chatId: scope.chatId,
      userId: i % 2 ? 'vk:73' : 'vk:74',
      messageId: 'prior-' + i,
      isGroupChat: true,
      role: 'user',
      authorName: 'Ира',
      text: lines[i] ?? 'Обсуждение шахматного турнира ' + i,
      timestamp: app.start - (i < 4 ? 19 * 86400000 : 2000) + i,
    });
  }
  expect(memoryStore(storage).read(scope, 125)).toEqual([]);
  return lines.slice(0, 3);
}

test('без заметок Пенёк читает обещание, отказ и сообщение тёзки из журнала', async () => {
  const app = await standardFixture({
    modelContextTokens: 32768,
    historyEncoder: {
      async encode() {
        throw new Error('history_model_unavailable');
      },
    },
  });
  try {
    const { scope, storage } = app;
    const lines = await earlierPlans(app);
    const text = 'Одна Ира принесёт ключ, но отказалась от проектора. Другая принесёт экран.';
    app.complete
      .mockResolvedValueOnce({
        kind: 'tool_calls',
        text: null,
        calls: [
          {
            id: 'lookup',
            name: 'history_search',
            arguments: JSON.stringify({ mode: 'hybrid', query: 'ключ проектор экран', limit: 5 }),
          },
        ],
        usage: { input: 31, output: 8 },
      })
      .mockResolvedValueOnce({ ...answer, text });
    const trace = await app.trace(app.submit(mention + 'Напомни, что принесут обе Иры?'), 15000);
    expect(trace.payload.publication.status).toBe('delivered');
    const [first, second] = app.complete.mock.calls.map(([r]) => r);
    expect(JSON.stringify(first!.messages)).not.toContain(lines[0]);
    const tool = second!.messages.at(-1)!;
    expect(tool).toMatchObject({ role: 'tool', callId: 'lookup' });
    expect(JSON.parse(tool.text!)).toMatchObject({ coverage: 'unavailable', found: 3 });
    const visible: { text: string; authorLabel: string; ref: string }[] = JSON.parse(
      tool.text!,
    ).messages;
    const byLine = lines.map((line) => visible.find((m) => m.text === line));
    for (const item of byLine) {
      expect(item?.ref).toBeTruthy();
      expect(item?.authorLabel).toMatch(/^u\d+$/u);
    }
    expect(byLine[0]?.authorLabel).toBe(byLine[2]?.authorLabel);
    expect(byLine[0]?.authorLabel).not.toBe(byLine[1]?.authorLabel);
    expect(app.sends.at(-1)?.text).toBe(text);
    expect(memoryStore(storage).read(scope, 1000)).toEqual([]);
  } finally {
    await app.close();
  }
}, 30000);

test('прямой вопрос без заметок получает реплики из давнего разговора уже в первом запросе модели', async () => {
  const app = await standardFixture({ modelContextTokens: 32768 });
  try {
    const { scope, storage } = app;
    const lines = await earlierPlans(app);
    const text = 'Одна Ира отказалась от проектора, другая принесёт экран.';
    app.complete.mockResolvedValueOnce({ ...answer, text });
    const event = app.submit(mention + 'Кто обещал принести проектор и экран?');
    const trace = await app.trace(event, 15000);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(app.complete).toHaveBeenCalledOnce();
    const request = app.complete.mock.calls[0]![0];
    const body = JSON.parse(request.messages.at(-1)!.text!);
    expect(body.historyExcerpts).toMatchObject(
      lines.map((line) => ({ text: line, author: 'Ира' })),
    );
    const [first, second, third] = body.historyExcerpts;
    expect(first.label).toMatch(/^u\d+$/u);
    expect(second.label).not.toBe(first.label);
    expect(third.label).toBe(first.label);
    expect(JSON.stringify(body.historyExcerpts)).not.toContain('vk:');
    expect(body.remembered).toBeUndefined();
    expect(app.sends.at(-1)?.text).toBe(text);
    expect(memoryStore(storage).read(scope, 1000)).toEqual([]);
  } finally {
    await app.close();
  }
}, 30000);
