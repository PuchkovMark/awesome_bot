import { expect, test, vi } from 'vitest';
import { measureModelCall } from '../src/core/model-measurement';
import { openMastra } from '../src/app/mastra/runtime';
import { createModelClient } from '../src/app/mastra/model';
import { replyObserver } from '../src/core/response-tracing/reply-observer';
import { normalizeResponse } from '../src/llm/opencode';
import { safeEvent } from '../src/logger/sanitize';
import { initialTrace } from '../src/storage/trace-store';
import { validateTrace } from '../src/storage/trace-validation';
import { completion, llmConfig, llmRequest } from './helpers/llm-http';

const cost = {
  prompt_tokens: 47,
  completion_tokens: 12,
  prompt_tokens_details: { cached_tokens: 20 },
  completion_tokens_details: { reasoning_tokens: 8 },
};

test('локальный журнал и диагностика связываются с одной квитанцией без текста', async () => {
  const event = vi.fn();
  const runtime = await openMastra({ event });
  const receipt = {
    ...completion('private-answer', 'stop', { reasoning_content: 'private-thought' }),
    usage: cost,
  };
  const fetch = vi.fn(async () => Response.json(receipt));
  const observer = replyObserver(0, null);
  try {
    const client = createModelClient(runtime, llmConfig, 'answer', { fetch });
    const result = await observer
      .client(client)
      .complete(llmRequest({ system: 'private-instruction' }));
    expect(result).toMatchObject({
      kind: 'complete',
      usage: { input: 47, output: 12, reasoningTokens: 8, cachedInputTokens: 20 },
    });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    await runtime.shutdown();
  }
  const diagnostics = observer.finish(false);
  const attempt = diagnostics.attempts[0]!;
  expect(attempt).toMatchObject({
    trace: { role: 'answer', effort: 'max' },
    inputTokens: 47,
    outputTokens: 12,
    cachedInputTokens: 20,
    reasoningTokens: 8,
  });
  expect(event).toHaveBeenCalledTimes(1);
  const entry = event.mock.calls[0]![0];
  expect(entry).toMatchObject({ ...attempt.trace, event: 'model_span' });
  expect(safeEvent({ ...entry, body: { text: 'private-error' } })).toEqual(entry);
  expect(safeEvent({ ...entry, role: 'hack' })).toBeUndefined();
  expect(safeEvent({ ...entry, effort: 'low' })).toBeUndefined();
  expect(JSON.stringify([diagnostics, event.mock.calls])).not.toContain('private-');
  const trace = { ...initialTrace(), diagnostics };
  expect(() => validateTrace(trace)).not.toThrow();
  for (const change of [
    { cachedInputTokens: 50 },
    { reasoningTokens: 15 },
    { trace: { ...attempt.trace, effort: 'low' } },
    { trace: { ...attempt.trace, input: 'private' } },
  ]) {
    expect(() =>
      validateTrace({
        ...trace,
        diagnostics: { ...diagnostics, attempts: [{ ...attempt, ...change }] },
      }),
    ).toThrow();
  }
}, 30000);

test('неполная квитанция не превращается в ноль, части расхода не прибавляются к итогу', () => {
  const result = normalizeResponse({
    ...completion(),
    usage: { ...cost, prompt_tokens: undefined, completion_tokens: 5 },
  });
  expect(result).toMatchObject({ kind: 'complete', usage: { input: null, output: 5 } });
  if (result.kind === 'error') throw new Error();
  expect(result.usage).not.toHaveProperty('cachedInputTokens');
  expect(result.usage).not.toHaveProperty('reasoningTokens');
});

test('отказ локального журнала не вызывает модель повторно', async () => {
  const event = vi.fn(() => {
    throw new Error('private-error');
  });
  const runtime = await openMastra({ event });
  const fetch = vi.fn(async () => Response.json(completion()));
  try {
    const model = createModelClient(runtime, llmConfig, 'recap', { fetch });
    expect(await model.complete(llmRequest())).toMatchObject({ kind: 'complete' });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    await runtime.shutdown();
  }
  expect(event).toHaveBeenCalledTimes(1);
}, 30000);

test('потеря права в Mastra освобождает резерв до транспорта, сетевая попытка учитывается ровно один раз', async () => {
  const runtime = await openMastra();
  const calls: string[] = [];
  const meter = {
    sent: () => {
      calls.push('sent');
    },
    failed: () => {
      calls.push('failed');
    },
    cancelBeforeSend: () => {
      calls.push('release');
    },
  };
  try {
    const client = replyObserver(0, null).client(
      createModelClient(runtime, llmConfig, 'helper', {
        fetch: async () => {
          calls.push('fetch');
          return new Response(null, { status: 503 });
        },
      }),
    );
    let available = true;
    const pending = measureModelCall(meter, client, llmRequest(), undefined, {
      current: () => available,
    });
    available = false;
    expect(await pending).toMatchObject({ kind: 'error', code: 'cancelled' });
    expect(calls).toEqual(['release']);
    expect(await measureModelCall(meter, client, llmRequest())).toMatchObject({ kind: 'error' });
    expect(calls).toEqual(['release', 'sent', 'fetch', 'failed']);
  } finally {
    await runtime.shutdown();
  }
});

test('при потере владения или отказе учёта снимается резерв до отправки пересказа', async () => {
  const runtime = await openMastra();
  const fetch = vi.fn(async () => Response.json(completion()));
  const release = vi.fn();
  const rollback = vi.fn();
  const sent = vi.fn(() => {
    throw new Error('учёт недоступен');
  });
  const meter = { cancelBeforeSend: release, sent };
  try {
    const client = createModelClient(runtime, llmConfig, 'recap', { fetch });
    const attempt = (onSend: () => void | (() => void)) =>
      measureModelCall(meter, client, llmRequest(), undefined, { onSend });
    expect(
      await attempt(() => {
        throw new Error('отозвано');
      }),
    ).toMatchObject({
      kind: 'error',
      code: 'cancelled',
    });
    expect(sent).not.toHaveBeenCalled();
    expect(await attempt(() => rollback)).toMatchObject({ kind: 'error', code: 'cancelled' });
    expect(rollback).toHaveBeenCalledOnce();
    expect(sent).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledTimes(2);
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    await runtime.shutdown();
  }
}, 30000);
