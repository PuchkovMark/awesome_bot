import { expect, test } from 'vitest';
import { answer, fixture, mention } from './helpers/application-response-fixture';

function batch(name: string, args: object, count: number, prefix = 'op') {
  return {
    kind: 'tool_calls' as const,
    text: null,
    usage: answer.usage,
    calls: Array.from({ length: count }, (_, i) => ({
      id: prefix + i,
      name,
      arguments: JSON.stringify(args),
    })),
  };
}

test.each(['ordinary', 'overflow', 'provider', 'second', 'cached'] as const)(
  'каталог и чтение после сокращения — %s',
  async (kind) => {
    const app = await fixture({ modelContextTokens: 32768 });
    try {
      app.complete.mockResolvedValueOnce({
        ...answer,
        text: 'На постере Кварц. Он играет электронику.',
      });
      await app.published(app.submit(mention + ' Кто на афише?'));
      const poster = app.sends[0]!;
      const catalog = batch(
        'find_tools',
        { query: 'history_search' },
        kind === 'ordinary' ? 1 : 40,
      );
      const repeated = kind === 'second' || kind === 'cached';
      app.complete
        .mockResolvedValueOnce(
          kind === 'provider'
            ? { kind: 'error', code: 'context_length', message: 'synthetic' }
            : catalog,
        )
        .mockResolvedValueOnce(
          repeated
            ? kind === 'cached'
              ? catalog
              : batch('find_tools', { query: 'history_search' }, 40, 'next')
            : batch(
                'run_code',
                { code: 'return await callTool("history_search",{query:"Кварц"})' },
                1,
                'read',
              ),
        )
        .mockResolvedValueOnce({ ...answer, text: 'Кварц играет электронику.' });
      const id = app.submit('Расскажи про его творчество', 41, poster);
      const { payload } = await app.trace(id, 5000);
      expect(payload.contextRecovery === true).toBe(kind !== 'ordinary');
      expect(payload.contextRecoveryCause).toBe(
        kind === 'ordinary' ? undefined : kind === 'provider' ? 'provider' : 'tool',
      );
      expect(payload.resultKind).toBe('complete');
      expect(payload.publication).toMatchObject({ status: 'delivered', reaction: 'answer' });
      const final = app.complete.mock.lastCall![0];
      expect(final.sessionId).not.toMatch(/^vk-feedback-/);
      if (kind !== 'provider')
        expect(payload.tools[0]?.outcome).toBe(kind === 'ordinary' ? 'success' : 'failed');
      if (repeated) {
        // Повтор каталога с прежним или новым id не даёт новых данных.
        // Модель может завершить работу по уже доступной ветке без инструментов.
        expect(final.tools).toBeUndefined();
        expect(payload.tools.filter((t) => t.name === 'find_tools')).toHaveLength(1);
      } else {
        expect(final.messages.some((m) => m.role === 'tool' && m.text.includes('Кварц'))).toBe(
          true,
        );
      }
      expect(JSON.parse(final.messages[0]!.text!).reply.text).toContain('Кварц');
      expect(app.sends[1]?.reply_message?.conversation_message_id).toBe(id);
      expect(app.sends[1]?.text).toBe('Кварц играет электронику.');
      expect(app.complete).toHaveBeenCalledTimes(4);
      expect(app.sends).toHaveLength(2);
    } finally {
      await app.close();
    }
  },
  10000,
);

import { estimateRequestInput, byteRequestInput } from '../src/core/context/budget';
import { requestMeter } from '../src/contracts/request-meter';
test('на основной модели результат каталога проходит, даже когда побайтовый расчёт его отсекает', async () => {
  const app = await fixture({ modelContextTokens: 32768, model: 'deepseek-v4.1-flash' });
  try {
    app.complete
      .mockResolvedValueOnce(batch('find_tools', { query: 'history_search' }, 18))
      .mockResolvedValueOnce(answer);
    const id = app.submit(mention + ' Что у нас в истории?');
    const { payload } = await app.trace(id, 7000);
    const request = app.complete.mock.lastCall![0];
    expect(request[requestMeter]).toBeDefined();
    expect(request.messages.filter((m) => m.role === 'tool')).toHaveLength(18);
    expect(estimateRequestInput(request) + request.maxOutputTokens).toBeLessThanOrEqual(32768);
    expect(byteRequestInput(request) + request.maxOutputTokens).toBeGreaterThan(32768);
    expect(payload.contextRecovery).toBeUndefined();
    expect(payload.publication.status).toBe('delivered');
  } finally {
    await app.close();
  }
}, 14000);
