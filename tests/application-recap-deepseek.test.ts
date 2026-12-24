import { expect, test, vi } from 'vitest';
import { applicationSuite } from './helpers/application-suite';
import type { LlmClient } from '../src/llm/types';
import { chat, answer, until } from './helpers/application-response-fixture';
import { recapInstruction } from '../src/core/chat-summaries/context';
import { memoryStore } from '../src/storage/memory-evidence';

const startAt = Date.UTC(2026, 11, 10, 12);
const label = 'Пятница вместо четверга.';
const question = '[club314|Пенёк] Что было вчера?';

const fixture = applicationSuite();

// Один сценарий включает запуск, до трёх обращений или перезапуск и остановку.
// Отдельные пределы ожидания trace, until и фоновой обработки не меняются.
const scenarioTimeout = 20_000;

function clients() {
  const auxiliary = vi.fn<LlmClient['complete']>(async () => answer);
  const main = vi.fn<LlmClient['complete']>(async (request) =>
    request.tools?.some((t) => t.name === 'chat_recap')
      ? {
          kind: 'tool_calls',
          text: null,
          calls: [{ id: 'period', name: 'chat_recap', arguments: '{}' }],
          usage: { input: 54, output: 9 },
        }
      : answer,
  );
  const recap = vi.fn<LlmClient['complete']>(async () => ({
    kind: 'complete',
    text: JSON.stringify({ text: label, facts: [[label, 1]] }),
    usage: { input: 120, output: 35, reasoningTokens: 6 },
  }));
  return {
    main,
    auxiliary,
    recap,
    options: {
      startAt,
      model: 'deepseek-v4.1-flash',
      modelContextTokens: 128000,
      modelClients: {
        client: { complete: main },
        auxiliaryClient: { complete: auxiliary },
        recapClient: { complete: recap },
      },
    },
  };
}
async function seed(f: Awaited<ReturnType<typeof fixture>>) {
  await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
  await f.storage.messages.append(f.scope, {
    chatId: chat,
    messageId: 'private-local-line',
    userId: 'vk:41',
    role: 'user',
    authorName: 'Ира',
    text: label + ' пояснение'.repeat(1150),
    timestamp: f.start - 86400000,
  });
}
test(
  '201. Общий маршрут и выбор периода учитываются один раз, DeepSeek видит весь вход и не вызывается при повторе',
  async () => {
    const c = clients();
    const f = await fixture({ ...c.options, summaryIntervalMs: 999999999 });
    try {
      await seed(f);
      const first = f.submit(question);
      await f.trace(first);
      expect(c.recap).toHaveBeenCalledTimes(1);
      const request = c.recap.mock.calls[0]![0];
      expect(request.system.startsWith(recapInstruction)).toBe(true);
      expect(request.system).toContain('memory');
      expect(request).not.toHaveProperty('reasoningEffort');
      expect(c.main.mock.calls.every(([r]) => !('reasoningEffort' in r))).toBe(true);
      expect(request.maxOutputTokens).toBeGreaterThan(2048);
      expect(request.messages[0]!.text).toContain(' пояснение'.repeat(1150));
      expect(request.messages[0]!.text).not.toContain('private-local-line');
      expect(request.messages[0]!.text).not.toContain(question);
      expect(f.sends.some((row) => row.text.includes(label))).toBe(true);
      const second = f.submit(question);
      await f.trace(second);
      await f.trace(f.submit(question));
      expect(c.recap).toHaveBeenCalledTimes(1);
      expect(
        c.main.mock.calls.filter(([r]) => r.tools?.some((t) => t.name === 'chat_recap')),
      ).toHaveLength(3);
      expect(c.auxiliary).not.toHaveBeenCalled();
      const metrics = f.db.prepare('SELECT * FROM recap_usage ORDER BY phase').all();
      expect(metrics).toContainEqual(
        expect.objectContaining({
          phase: 'recap',
          method: 'bytes',
          model: 'deepseek-v4.1-flash',
          calls: 1,
          input_tokens: 120,
          output_tokens: 35,
          reasoning_tokens: 6,
          incomplete: 0,
        }),
      );
      expect(metrics).toContainEqual(
        expect.objectContaining({
          phase: 'period',
          calls: 6,
          input_tokens: 165,
          output_tokens: 30,
        }),
      );
      expect(metrics).toContainEqual(
        expect.objectContaining({ phase: 'cached', calls: 0, cache_hits: 2 }),
      );
      expect(JSON.stringify(metrics)).not.toContain(label);
    } finally {
      await f.close();
    }
  },
  scenarioTimeout,
);
test(
  '201. Подготовка фонового итога переживает перезапуск без повторного вызова и повторного списания',
  async () => {
    const c = clients();
    const f = await fixture({ ...c.options, summaryIntervalMs: 55 });
    try {
      await seed(f);
      await until(() =>
        expect(
          f.db
            .prepare(
              "SELECT count(*) FROM chat_summaries WHERE level='rolling' AND text IS NOT NULL",
            )
            .pluck()
            .get(),
        ).toBe(1),
      );
      expect(c.recap).toHaveBeenCalledTimes(1);
      expect(c.main).not.toHaveBeenCalled();
      expect(f.sends).toEqual([]);
      expect(
        f.db
          .prepare("SELECT purpose,model,phase,calls FROM recap_usage WHERE phase='prepare'")
          .get(),
      ).toMatchObject({ purpose: 'summary', model: 'deepseek-v4.1-flash', calls: 1 });
      await f.restart(true);
      await f.trace(f.submit(question));
      expect(c.recap).toHaveBeenCalledTimes(1);
      expect(f.sends.some((row) => row.text.includes(label))).toBe(true);
      expect(
        f.db
          .prepare("SELECT count(*) FROM token_budget_attempts WHERE purpose='summary'")
          .pluck()
          .get(),
      ).toBe(1);
    } finally {
      await f.close();
    }
  },
  scenarioTimeout,
);
test(
  '201. Сбой DeepSeek не вызывает передачу истории запасному клиенту',
  async () => {
    const c = clients();
    c.recap.mockResolvedValue({ kind: 'error', code: 'network', message: 'test' });
    const f = await fixture({ ...c.options, summaryIntervalMs: 999999999 });
    try {
      await seed(f);
      await f.trace(f.submit(question));
      expect(c.recap).toHaveBeenCalledTimes(1);
      expect(c.auxiliary).not.toHaveBeenCalled();
      expect(
        f.db
          .prepare("SELECT sum(incomplete) FROM recap_usage WHERE model='deepseek-v4.1-flash'")
          .pluck()
          .get(),
      ).toBe(1);
      expect(
        f.db.prepare('SELECT count(*) FROM chat_summaries WHERE text IS NOT NULL').pluck().get(),
      ).toBe(0);
    } finally {
      await f.close();
    }
  },
  scenarioTimeout,
);

test(
  '243. После пустого ответа Observer фон повторяет порцию один раз и сохраняет оба решения автора',
  async () => {
    const c = clients();
    const withdrawn = 'Проектор не смогу принести.';
    const kept = 'Ключ от зала всё равно принесу.';
    const quote = withdrawn + ' ' + kept;
    const f = await fixture({ ...c.options, summaryIntervalMs: 250 });
    try {
      const read = () => memoryStore(f.storage).read(f.scope, 1000);
      c.recap
        .mockResolvedValueOnce({
          kind: 'empty',
          finishReason: 'length',
          usage: { input: 1003, output: 8192 },
        })
        .mockImplementationOnce(async () => {
          expect(read()).toEqual([]);
          return {
            kind: 'complete',
            usage: { input: 1003, output: 8350 },
            text: JSON.stringify({
              facts: [
                [withdrawn, 1],
                [kept, 1],
              ],
              memory: ['cancelled', 'confirmed'].map((status) => ({ row: 1, quote, status })),
            }),
          };
        });
      await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
      await f.storage.messages.append(f.scope, {
        chatId: chat,
        messageId: 'promise-change',
        userId: 'vk:41',
        authorName: 'Ира',
        isGroupChat: true,
        role: 'user',
        text: quote,
        timestamp: f.start - 86400000,
      });
      await vi.waitFor(() => expect(read()).toHaveLength(2), { timeout: 12000 });
      const [first, retry] = c.recap.mock.calls;
      expect(first![0].maxOutputTokens).toBe(8192);
      expect(retry![0].maxOutputTokens).toBeGreaterThan(8192);
      expect(retry![0].messages).toEqual(first![0].messages);
      expect(read()).toMatchObject([
        { text: kept, status: 'confirmed', evidence: quote },
        { text: withdrawn, status: 'cancelled', evidence: quote },
      ]);
      expect(
        f.db
          .prepare("SELECT calls,retries,output_tokens FROM recap_usage WHERE phase='prepare'")
          .get(),
      ).toEqual({ calls: 2, retries: 1, output_tokens: 16542 });
      await f.restart(true);
      expect(read()).toHaveLength(2);
      expect(c.recap).toHaveBeenCalledTimes(2);
      expect(f.sends).toEqual([]);
    } finally {
      await f.close();
    }
  },
  scenarioTimeout,
);

test(
  '243. Фон принимает договорённости всех 80 авторов одной порцией и отдельно учитывает свёртку',
  async () => {
    const c = clients();
    const lines = Array.from({ length: 80 }, (_, i) => 'Я подготовлю стенд ' + (i + 1) + '.');
    const usage = { input: 123, output: 44 };
    c.recap
      .mockResolvedValueOnce({
        kind: 'complete',
        usage,
        text: JSON.stringify({
          text: 'Участники распределили подготовку стендов.',
          facts: lines.map((line, i) => [line, i + 1]),
          memory: lines.map((quote, i) => ({ row: i + 1, status: 'confirmed', quote })),
        }),
      })
      .mockResolvedValue({
        kind: 'complete',
        usage,
        text: JSON.stringify({ keep: [1, 2] }),
      });
    const f = await fixture({ ...c.options, summaryIntervalMs: 250 });
    try {
      await f.storage.chats.update(f.scope, { timezone: 'Europe/Moscow' });
      for (const [i, text] of lines.entries()) {
        await f.storage.messages.append(f.scope, {
          chatId: chat,
          messageId: 'participant-' + i,
          userId: `vk:${100 + i}`,
          isGroupChat: true,
          role: 'user',
          authorName: i === 0 || i === 79 ? 'Ира' : 'Участник ' + i,
          text,
          timestamp: f.start - 86400000 + i,
        });
      }
      await vi.waitFor(
        () => {
          expect(
            f.db.prepare('SELECT count(*) FROM memory_facts WHERE current=1').pluck().get(),
          ).toBe(80);
          expect(
            f.db
              .prepare('SELECT through_id FROM memory_reflections WHERE position=0')
              .pluck()
              .get(),
          ).toBe(80);
        },
        { interval: 50, timeout: 12000 },
      );
      expect(c.recap).toHaveBeenCalledTimes(3);
      expect(c.recap.mock.calls[0]![0].messages[0]!.text).toContain(lines[79]);
      for (const [request] of c.recap.mock.calls.slice(1)) {
        expect(request.system).toContain('Сожми наблюдения');
        expect(request.messages[0]!.text).not.toMatch(/vk:|participant-/);
      }
      expect(c.main).not.toHaveBeenCalled();
      expect(c.auxiliary).not.toHaveBeenCalled();
      expect(f.sends).toEqual([]);
      expect(
        f.db
          .prepare(
            'SELECT phase,sum(calls) calls, sum(input_tokens) tokens FROM recap_usage GROUP BY phase ORDER BY phase',
          )
          .all(),
      ).toEqual([
        { phase: 'merge', calls: 2, tokens: 246 },
        { phase: 'prepare', calls: 1, tokens: 123 },
      ]);
    } finally {
      await f.close();
    }
  },
  scenarioTimeout,
);
