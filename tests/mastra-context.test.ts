import { expect, test, vi } from 'vitest';
import { openMastra } from '../src/app/mastra/runtime';
import { createModelClient } from '../src/app/mastra/model';
import { mastraTools } from '../src/app/mastra/tools';
import { requestCurrent } from '../src/contracts/request-meter';
import { llmConfig, llmRequest, completion } from './helpers/llm-http';
import { authorizationFixture } from './helpers/authorization-fixture';
import { scopeForService } from './helpers/connection-scope';
import { FakeAdapter } from './helpers/fake-adapters';

test('отзыв доступа на этапе подготовки не даёт отправить данные', async () => {
  const runtime = await openMastra();
  const fetch = vi.fn(async () => Response.json(completion()));
  try {
    const model = createModelClient(runtime, llmConfig, 'answer', { fetch, window: 8192 });
    let allowed = true;
    const request = llmRequest({
      system: 'Персона и адресат',
      messages: [{ role: 'user', text: 'Цитата и ветка' }],
      [requestCurrent]: () => allowed,
    });
    const pending = model.complete(request);
    allowed = false;
    expect(await pending).toMatchObject({ code: 'cancelled' });
    expect(fetch).not.toHaveBeenCalled();
    allowed = true;
    expect(
      await model.complete({
        ...request,
        messages: [
          ...request.messages,
          { role: 'assistant', toolCalls: [{ id: 'x', name: 'lookup', arguments: '{}' }] },
          { role: 'tool', callId: 'x', text: 'z'.repeat(8192) },
        ],
      }),
    ).toMatchObject({ code: 'context_length' });
    expect(
      await model.complete({
        ...request,
        messages: [...request.messages, { role: 'tool', callId: 'forged', text: 'secret' }],
      }),
    ).toMatchObject({ code: 'invalid_request' });
    expect(fetch).not.toHaveBeenCalled();
    expect(await model.complete(request)).toMatchObject({ kind: 'complete' });
    expect(fetch).toHaveBeenCalledTimes(1);
  } finally {
    await runtime.shutdown();
  }
}, 30000);

test('выдача инструмента на прошлом шаге не заменяет повторную проверку разрешений', async () => {
  const f = await authorizationFixture();
  try {
    const platform = 'test-a',
      chatId = 'test-a:one',
      userId = 'test-a:actor';
    const adapter = new FakeAdapter(platform);
    const authorization = f.service.context({ scope: scopeForService(f.service, chatId), userId });
    let allowed = true;
    const execute = vi.fn(async () => ({ text: 'ok' }));
    const registry = mastraTools(
      [
        {
          name: 'remember',
          access: 'write',
          description: 'Сохранить',
          parameters: { type: 'object', properties: {} },
          execute,
        },
      ],
      { platform, chatId, userId, isAdmin: false, adapter, authorization },
      () => true,
      async () => allowed,
    );
    const issued = await registry.schemas();
    const call = { id: 'x', name: 'remember', arguments: '{}' };
    expect(await registry.execute(call, [])).toMatchObject({ outcome: 'denied' });
    expect(
      await registry.execute({ ...call, arguments: '{"chatId":"test-a:other"}' }, issued),
    ).toMatchObject({ outcome: 'denied' });
    allowed = false;
    expect(await registry.execute(call, issued)).toMatchObject({ outcome: 'denied' });
    expect(execute).not.toHaveBeenCalled();
    allowed = true;
    expect(await registry.execute(call, issued)).toMatchObject({ outcome: 'success', text: 'ok' });
    expect(execute).toHaveBeenCalledTimes(1);
  } finally {
    await f.close();
  }
});
