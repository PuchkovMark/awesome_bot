import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { createLlmClient } from '../src/llm/client';
import { deepSeekModel } from '../src/llm/deepseek-input';
import { opencodeGoEndpoint } from '../src/llm/opencode';
import type { LlmClient, LlmRequest } from '../src/llm/types';
import { prepareRequest } from '../src/llm/validation';
import { revisions } from './fixtures/external-acceptance';
import { budget, initialize, type Permission } from './helpers/acceptance-budget';

const request: LlmRequest = {
  sessionId: 'example',
  system: 'Тест',
  messages: [{ role: 'user', text: 'Привет' }],
  maxOutputTokens: 40,
};
const counter = () => ({ text: 1, media: 0, format: 'plain' as const });
const input = Buffer.byteLength(prepareRequest(request, deepSeekModel, true).body) + 256;
const permission: Permission = {
  approved: true,
  model: deepSeekModel,
  series: 'full',
  meter: 'a'.repeat(64),
  input,
  output: 40,
  inputPrice: 1,
  outputPrice: 2,
  money: input + 80,
};
const dirs: string[] = [];
function path() {
  const dir = mkdtempSync(join(tmpdir(), 'acceptance-budget-'));
  dirs.push(dir);
  return join(dir, 'test.sqlite');
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
test('196. Нет согласия, неизвестна цена или изменился измеритель — нет допуска', () => {
  const file = path();
  expect(() => initialize(file, { ...permission, approved: false })).toThrow(/разрешения/u);
  expect(() => initialize(file, { ...permission, inputPrice: 0 })).toThrow(/цена/u);
  expect(() => initialize(file, { ...permission, outputPrice: NaN })).toThrow(/цена/u);
  expect(() => initialize(file, { ...permission, series: 'pilot', input: 52001 })).toThrow(
    /52 000/u,
  );
  expect(() => budget(file, permission, revisions.after)).toThrow();
  initialize(file, permission);
  expect(() => initialize(file, permission)).toThrow();
  expect(() => budget(file, { ...permission, meter: 'b'.repeat(64) }, revisions.after)).toThrow(
    /бюджет/u,
  );
  expect(() => budget(file, { ...permission, input: input + 1 }, revisions.after)).toThrow(
    /бюджет/u,
  );
});
test.each([{ input: input - 1 }, { output: 39 }, { money: input + 79 }])(
  '196. Остановка до первого вызова по пределу %o',
  async (limits) => {
    const file = path(),
      p = { ...permission, ...limits };
    initialize(file, p);
    const b = budget(file, p, revisions.after);
    const complete = vi.fn<LlmClient['complete']>();
    try {
      await expect(
        b.guard({ complete }, counter, 'chat-1', 'main').complete(request),
      ).rejects.toThrow(/остаток/u);
      expect(complete).not.toHaveBeenCalled();
    } finally {
      b.close();
    }
  },
);
test('196. Клиент OpenCode на подмене отправляет один запрос точно в пределах. Обе версии делят остаток', async () => {
  const file = path();
  initialize(file, permission);
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    expect(url).toBe(opencodeGoEndpoint);
    expect(JSON.parse(String(init.body))).toMatchObject({ model: deepSeekModel, max_tokens: 40 });
    return Response.json({
      choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Ответ' } }],
      usage: { prompt_tokens: 7, completion_tokens: 3 },
    });
  });
  const client = createLlmClient(
    { provider: 'opencode', apiKey: 'synthetic', model: deepSeekModel },
    { mainConversation: true, fetch: mock },
  );
  const b = budget(file, permission, revisions.before);
  try {
    await expect(
      b.guard(client, counter, 'chat-1', 'auxiliary').complete(request),
    ).resolves.toMatchObject({ kind: 'complete' });
    expect(b.balance()).toMatchObject({ input: 7, output: 3, upperNanoUSD: 13, unconfirmed: 0 });
  } finally {
    b.close();
  }
  const other = budget(file, permission, revisions.after);
  try {
    await expect(other.guard(client, counter, 'chat-1', 'main').complete(request)).rejects.toThrow(
      /остаток/u,
    );
    expect(mock).toHaveBeenCalledTimes(1);
  } finally {
    other.close();
  }
});
const roomy = {
  ...permission,
  series: 'pilot' as const,
  input: 52000,
  output: 8192,
  money: 100000,
};
test.each(['error', 'missing', 'overspent', 'crash'] as const)(
  '196. Сбой %s сохраняет резерв или факт превышения и запрещает повторы',
  async (fail) => {
    const file = path();
    initialize(file, roomy);
    const b = budget(file, roomy, revisions.after);
    const complete = vi.fn<LlmClient['complete']>(async () => {
      if (fail === 'crash') throw Error('timeout');
      if (fail === 'error') return { kind: 'error', code: 'timeout', message: 'Тест' };
      return {
        kind: 'complete',
        text: 'Ответ',
        usage: { input: fail === 'missing' ? null : input + 1, output: 2 },
      };
    });
    try {
      const client = b.guard({ complete }, counter, 'chat-1', 'main');
      await expect(client.complete(request)).rejects.toThrow();
      await expect(client.complete(request)).rejects.toThrow();
      expect(b.balance()).toMatchObject({
        calls: 1,
        input: fail === 'overspent' ? input + 1 : input,
        unconfirmed: 1,
      });
      expect(complete).toHaveBeenCalledTimes(1);
    } finally {
      b.close();
    }
    expect(() => budget(file, roomy, revisions.after)).toThrow(/остановлена/u);
  },
);
test('196. Общий журнал блокирует параллельные обращения и повтор после квитанции', async () => {
  const file = path();
  initialize(file, roomy);
  const b = budget(file, roomy, revisions.after),
    other = budget(file, roomy, revisions.after);
  const complete = vi.fn<LlmClient['complete']>(async () => ({
    kind: 'complete',
    text: 'Ок',
    usage: { input: 7, output: 3 },
  }));
  try {
    const client = b.guard({ complete }, counter, 'chat-1', 'main');
    const first = client.complete(request);
    await expect(
      other.guard({ complete }, counter, 'public-7', 'auxiliary').complete(request),
    ).rejects.toThrow(/остановлена/u);
    await first;
    await expect(client.complete(request)).rejects.toThrow(/Повтор/u);
    expect(complete).toHaveBeenCalledTimes(1);
  } finally {
    b.close();
    other.close();
  }
});
test('196. Проба не допускает чужой пример, другой код или подмену общего лимита', async () => {
  const file = path();
  initialize(file, roomy);
  expect(() => budget(file, roomy, revisions.before)).toThrow(/Проба/u);
  const b = budget(file, roomy, revisions.after);
  const complete = vi.fn<LlmClient['complete']>();
  try {
    await expect(
      b.guard({ complete }, counter, 'chat-2', 'main').complete(request),
    ).rejects.toThrow(/вне серии/u);
    expect(complete).not.toHaveBeenCalled();
  } finally {
    b.close();
  }
});

test('196. Для пяти диалогов выход ограничен и повтор начала после перезапуска невозможен', async () => {
  const file = path();
  initialize(file, roomy);
  const b = budget(file, roomy, revisions.after);
  b.start();
  const complete = vi.fn<LlmClient['complete']>(async () => ({
    kind: 'complete',
    text: 'Ок',
    usage: { input: 7, output: 3 },
  }));
  try {
    await b
      .guard({ complete }, counter, 'chat-1', 'main')
      .complete({ ...request, maxOutputTokens: 4096 });
    expect(complete.mock.calls[0]?.[0].maxOutputTokens).toBe(2048);
    expect(b.balance().upperNanoUSD).toBeNull();
  } finally {
    b.close();
  }
  const next = budget(file, roomy, revisions.after);
  try {
    expect(() => next.start()).toThrow(/Повтор/u);
  } finally {
    next.close();
  }
});
