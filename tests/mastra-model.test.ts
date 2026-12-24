import { expect, test, vi } from 'vitest';
import { createLlmClient } from '../src/llm/client';
import { llmUserAgent, opencodeGoEndpoint } from '../src/llm/opencode';
import { createModelClient } from '../src/app/mastra/model';
import { openMastra } from '../src/app/mastra/runtime';
import { serviceInput } from '../src/app/auxiliary-input-meter';
import { completion, llmConfig, llmRequest, toolCall } from './helpers/llm-http';

test.each([
  ['answer', 'max'],
  ['helper', 'low'],
  ['recap', 'low'],
  ['gate', 'low'],
] as const)(
  '%s сохраняет %s при продолжении и не повторяет вызов инструмента',
  async (role, effort) => {
    const mastra = await openMastra();
    const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json(completion()));
    const tools = [
      { name: 'lookup', description: 'Поиск', parameters: { type: 'object', properties: {} } },
    ] as const;
    fetch.mockResolvedValueOnce(
      Response.json(
        completion(null, 'tool_calls', {
          tool_calls: [toolCall('a', 'lookup', '{}')],
          reasoning_content: 'private-reasoning',
        }),
      ),
    );
    try {
      const model = createModelClient(mastra, llmConfig, role, { fetch });
      const input = llmRequest({ tools });
      const result = await model.complete(input);
      expect(result.kind).toBe('tool_calls');
      if (result.kind !== 'tool_calls') throw Error();
      expect(JSON.stringify(result)).not.toContain('private-reasoning');
      const next = await model.complete({
        ...input,
        messages: [
          ...input.messages,
          { role: 'assistant', toolCalls: result.calls },
          { role: 'tool', callId: 'a', text: 'Итог поиска' },
        ],
      });
      expect(next).toMatchObject({ kind: 'complete', text: ' Ответ\n' });
      expect(fetch).toHaveBeenCalledTimes(2);
      for (const [url, init] of fetch.mock.calls) {
        expect(url).toBe(opencodeGoEndpoint);
        expect(init).toMatchObject({
          method: 'POST',
          redirect: 'error',
          headers: {
            'x-opencode-session': input.sessionId,
            'User-Agent': llmUserAgent,
            Authorization: 'Bearer synthetic-key',
          },
        });
        expect(JSON.parse(String(init.body))).toMatchObject({
          model: llmConfig.model,
          thinking: { type: 'enabled' },
          reasoning_effort: effort,
          max_tokens: input.maxOutputTokens,
          tools: [{ type: 'function', function: tools[0] }],
        });
        expect(String(init.body)).not.toContain('private-reasoning');
      }
      expect(JSON.parse(String(fetch.mock.calls[1]![1].body)).messages.slice(-2)).toEqual([
        { role: 'assistant', content: null, tool_calls: [toolCall('a', 'lookup', '{}')] },
        { role: 'tool', tool_call_id: 'a', content: 'Итог поиска' },
      ]);
    } finally {
      await mastra.shutdown();
    }
  },
  30000,
);

test('ошибка или отмена не запускает запасной запрос, граница учитывает выход', async () => {
  const mastra = await openMastra();
  const fetch = vi.fn(async () => new Response('synthetic-error', { status: 400 }));
  const input = llmRequest();
  const window = serviceInput(input) + input.maxOutputTokens;
  try {
    const helper = createModelClient(mastra, llmConfig, 'helper', { fetch, window });
    expect(await helper.complete({ ...input, signal: AbortSignal.abort() })).toMatchObject({
      code: 'cancelled',
    });
    expect(
      await helper.complete({ ...input, maxOutputTokens: input.maxOutputTokens + 1 }),
    ).toMatchObject({ code: 'context_length' });
    const invalid = { ...input, reasoningEffort: 'none' };
    expect(await helper.complete(invalid)).toMatchObject({
      code: 'invalid_request',
    });
    expect(fetch).not.toHaveBeenCalled();
    expect(await helper.complete(input)).toMatchObject({ code: 'http' });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(() => createLlmClient(llmConfig, { mainConversation: true, effort: 'low' })).toThrow();
  } finally {
    await mastra.shutdown();
  }
}, 30000);

test('параллельные обращения в Mastra не смешивают области и отмену', async () => {
  const mastra = await openMastra();
  const first = Promise.withResolvers<void>();
  const stop = new AbortController();
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const headers = new Headers(init.headers);
    const session = headers.get('x-opencode-session');
    const body = JSON.parse(String(init.body));
    if (session === 'group') {
      first.resolve();
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('private-error')), {
          once: true,
        });
      });
    }
    return Response.json(completion(body.messages[1].content));
  });
  try {
    const main = createModelClient(mastra, llmConfig, 'answer', { fetch });
    const helper = createModelClient(mastra, llmConfig, 'helper', { fetch });
    const group = helper.complete(llmRequest({ sessionId: 'group', signal: stop.signal }));
    await first.promise;
    const user = { role: 'user' as const, text: 'Личное сообщение' };
    const dm = main.complete(llmRequest({ sessionId: 'direct', messages: [user] }));
    user.text = 'Изменение во время подготовки';
    stop.abort(new Error('personal'));
    expect(await group).toMatchObject({ code: 'cancelled' });
    expect(await dm).toMatchObject({ kind: 'complete', text: 'Личное сообщение' });
    expect(
      fetch.mock.calls.map(([, init]) => JSON.parse(String(init.body)).reasoning_effort),
    ).toEqual(['low', 'max']);
  } finally {
    stop.abort();
    await mastra.shutdown();
  }
}, 30000);
