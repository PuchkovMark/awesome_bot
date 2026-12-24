import { expect, test, vi } from 'vitest';
import type { LlmClient } from '../src/llm/types';
import { chat, fixture, answer, until } from './helpers/application-response-fixture';
import { recapInstruction } from '../src/core/chat-summaries/context';

const startAt = Date.UTC(2026, 11, 10, 12);
const label = 'Пятница вместо четверга.';
const question = '[club314|Пенёк] Что было вчера?';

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
test('201. Общий маршрут и выбор периода учитываются один раз, DeepSeek видит весь вход и не вызывается при повторе', async () => {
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
      expect.objectContaining({ phase: 'period', calls: 6, input_tokens: 165, output_tokens: 30 }),
    );
    expect(metrics).toContainEqual(
      expect.objectContaining({ phase: 'cached', calls: 0, cache_hits: 2 }),
    );
    expect(JSON.stringify(metrics)).not.toContain(label);
  } finally {
    await f.close();
  }
});
test('201. Подготовка фонового итога переживает перезапуск без повторного вызова и повторного списания', async () => {
  const c = clients();
  const f = await fixture({ ...c.options, summaryIntervalMs: 55 });
  try {
    await seed(f);
    await until(() =>
      expect(
        f.db
          .prepare("SELECT count(*) FROM chat_summaries WHERE level='rolling' AND text IS NOT NULL")
          .pluck()
          .get(),
      ).toBe(1),
    );
    expect(c.recap).toHaveBeenCalledTimes(1);
    expect(c.main).not.toHaveBeenCalled();
    expect(f.sends).toEqual([]);
    expect(
      f.db.prepare("SELECT purpose,model,phase,calls FROM recap_usage WHERE phase='prepare'").get(),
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
});
test('201. Сбой DeepSeek не вызывает передачу истории запасному клиенту', async () => {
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
});
