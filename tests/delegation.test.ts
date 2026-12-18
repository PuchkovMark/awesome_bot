import { expect, test, vi } from 'vitest';
import { createDelegation, type DelegationHost } from '../src/core/agent-loop/delegation';
import { delegateFeedback, finalRequestReserve } from '../src/core/chat-queue/delegated-attempts';
import { byteRequestInput, estimateRequestInput } from '../src/core/context/budget';
import type { LlmRequest, LlmResult } from '../src/llm/types';

const prompt = (goal: string, sources: string[] = [], tools: string[] = [], id = goal) => ({
  name: 'delegate',
  id,
  arguments: JSON.stringify({ goal, sources, tools }),
});
const done = (answer: string, citations: string[] = []): LlmResult => ({
  kind: 'complete',
  text: JSON.stringify({ answer, citations, gaps: [] }),
  usage: { input: 1, output: 1 },
});
const tool = (name: string, access: 'read' | 'write') => ({
  name,
  access,
  description: name,
  parameters: { type: 'object' as const },
});
function fixture(changes: Partial<DelegationHost> = {}) {
  const controller = new AbortController();
  const attempt = vi.fn<DelegationHost['attempt']>(async () => done('готово'));
  const read = vi.fn<DelegationHost['read']>(async () => undefined);
  const host: DelegationHost = {
    sessionId: 'opaque',
    maxOutputTokens: 1024,
    retry: { retryServerErrors: true, retryDelayMs: 1, maxAttemptsPerStep: 2 },
    signal: controller.signal,
    resolve: (ref) => (ref === 'a' ? { ref, text: 'факт А', messageIds: [17] } : undefined),
    visible: () => true,
    allowedTools: () => [tool('lookup', 'read'), tool('mutate', 'write'), tool('delegate', 'read')],
    takeHelperStep: () => true,
    attempt,
    read,
    ...changes,
  };
  return { execute: createDelegation(host), attempt, read, controller };
}
test('независимые вызовы сохраняют свои результаты, повтор не создаёт попытку', async () => {
  for (const first of [0, 1]) {
    const resolvers: ((result: LlmResult) => void)[] = [];
    const f = fixture();
    f.attempt.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        }),
    );
    const calls = [prompt('первый', ['a']), prompt('второй')];
    const promises = calls.map((c) => f.execute(c));
    const duplicate = f.execute(calls[0]!);
    await Promise.resolve();
    expect(f.attempt).toHaveBeenCalledTimes(2);
    resolvers[first]!(done(String(first)));
    resolvers[1 - first]!(done(String(1 - first)));
    expect(await Promise.all(promises)).toMatchObject([
      { answer: '0', messageIds: [17] },
      { answer: '1', messageIds: [] },
    ]);
    expect(await duplicate).toMatchObject({ answer: '0' });
    expect(await f.execute(prompt('третий'))).toMatchObject({ status: 'limit' });
    expect(f.attempt.mock.calls[1]![0].messages[0]!.text).not.toContain('факт А');
  }
});
test('последовательная подзадача наследует зависимости первого вывода', async () => {
  const f = fixture();
  f.attempt
    .mockResolvedValueOnce(done('извлечённый факт', ['a']))
    .mockResolvedValueOnce(done('сравнение', ['delegate:one']));
  await f.execute(prompt('выбери', ['a'], [], 'one'));
  const result = await f.execute(prompt('сравни', ['delegate:one']));
  expect(result).toMatchObject({ status: 'complete', messageIds: [17] });
  expect(f.attempt.mock.calls[1]![0].messages[0]!.text).toContain('извлечённый факт');
});
test('границы 2560/640 включают весь запрос, недоступное основание не запускает модель', async () => {
  const probe = fixture();
  await probe.execute(prompt('a'));
  const base = probe.attempt.mock.calls[0]![0];
  const n = 2560 - estimateRequestInput(base) + 1;
  const f = fixture();
  await f.execute(prompt('a'.repeat(n), [], [], 'a'));
  expect(estimateRequestInput(f.attempt.mock.calls[0]![0])).toBe(2560);
  expect(f.attempt.mock.calls[0]![0].maxOutputTokens).toBe(640);
  expect(await f.execute(prompt('a'.repeat(n + 1), [], [], 'b'))).toMatchObject({
    status: 'limit',
  });
  expect(f.attempt).toHaveBeenCalledTimes(1);
  for (const call of [
    prompt('a', ['другой чат']),
    prompt('a', [], ['delegate']),
    prompt('a', [], ['mutate']),
    { ...prompt('a'), arguments: '{"goal":"а","sources":[],"tools":[],"role":"owner"}' },
  ]) {
    const denied = fixture();
    expect(await denied.execute(call)).toMatchObject({ status: 'unavailable' });
    expect(denied.attempt).not.toHaveBeenCalled();
  }
});
test('чтение повторно проверяет права, источники и размер результата', async () => {
  const f = fixture();
  f.attempt
    .mockResolvedValueOnce({
      kind: 'tool_calls',
      calls: [{ name: 'lookup', id: 'r', arguments: '{}' }],
      text: null,
      usage: { input: 0, output: 1 },
    })
    .mockResolvedValueOnce(done('ответ', ['b']));
  f.read.mockResolvedValue({ ref: 'b', text: 'данные', messageIds: [21] });
  const result = await f.execute(prompt('читай', [], ['lookup']));
  expect(result).toMatchObject({ messageIds: [21], citations: ['b'] });
  expect(f.attempt.mock.calls[1]![0].messages.at(-1)).toMatchObject({ role: 'tool', callId: 'r' });
  const denied = fixture();
  denied.attempt.mockResolvedValueOnce({
    kind: 'tool_calls',
    calls: [{ name: 'mutate', id: 'x', arguments: '{}' }],
    text: null,
    usage: { input: 1, output: 1 },
  });
  expect(await denied.execute(prompt('читай', [], ['lookup']))).toMatchObject({
    status: 'unavailable',
  });
  expect(denied.read).not.toHaveBeenCalled();
  const forged = fixture();
  forged.attempt.mockResolvedValueOnce(done('якобы', ['unknown']));
  expect(await forged.execute(prompt('проверь'))).toMatchObject({
    status: 'incomplete',
    answer: '',
  });
});
test('отмена завершает ветвь даже при зависшем клиенте, исчезновение источника скрывает поздний ответ', async () => {
  const f = fixture();
  f.attempt.mockImplementation(() => new Promise(() => {}));
  const result = f.execute(prompt('долго'));
  await Promise.resolve();
  f.controller.abort();
  expect(await result).toMatchObject({ status: 'cancelled' });
  let visible = true;
  const stale = fixture({ visible: () => visible });
  stale.attempt.mockImplementation(async () => {
    visible = false;
    return done('секрет', ['a']);
  });
  expect(await stale.execute(prompt('факт', ['a']))).toMatchObject({
    status: 'cancelled',
    answer: '',
  });
});
const serverError = { kind: 'error', code: 'server', message: 'synthetic' } as const;

test.each([
  { retryServerErrors: false, maxAttemptsPerStep: 2, attempts: 1, status: 'unavailable' },
  { retryServerErrors: true, maxAttemptsPerStep: 1, attempts: 1, status: 'limit' },
  { retryServerErrors: true, maxAttemptsPerStep: 2, attempts: 2, status: 'limit' },
])('серверная ошибка даёт $status после $attempts попыток', async (policy) => {
  const { retryServerErrors, maxAttemptsPerStep, attempts, status } = policy;
  const step = vi.fn(() => true);
  const f = fixture({
    takeHelperStep: step,
    retry: { retryServerErrors, maxAttemptsPerStep, retryDelayMs: 1 },
  });
  f.attempt.mockResolvedValue(serverError);
  expect(await f.execute(prompt('проверь', ['a']))).toMatchObject({ status });
  expect(f.attempt).toHaveBeenCalledTimes(attempts);
  expect(step).toHaveBeenCalledTimes(1);
});

test.each(['source', 'signal'] as const)('отзыв в паузе повтора: %s', async (reason) => {
  let visible = true;
  const f = fixture({
    visible: () => visible,
    retry: { retryServerErrors: true, maxAttemptsPerStep: 2, retryDelayMs: 20 },
  });
  const errored = Promise.withResolvers<void>();
  f.attempt.mockImplementation(async () => {
    errored.resolve();
    return serverError;
  });
  const result = f.execute(prompt('проверь', ['a']));
  await errored.promise;
  await Promise.resolve();
  if (reason === 'source') visible = false;
  else f.controller.abort();
  expect(await result).toMatchObject({ status: 'cancelled' });
  expect(f.attempt).toHaveBeenCalledTimes(1);
});
test('резерв покрывает сериализованный ответ ветви и не раскрывает технические ID', () => {
  const base: LlmRequest = {
    system: 'test',
    messages: [{ role: 'user', text: 'вопрос' }],
    sessionId: 'opaque',
    maxOutputTokens: 1024,
  };
  for (const answer of ['факт', '\\'.repeat(8000)]) {
    const msg = delegateFeedback('a', {
      status: 'complete',
      answer,
      citations: [],
      gaps: [],
      messageIds: [17],
    });
    expect(msg.text).not.toContain('messageIds');
    expect(finalRequestReserve(base, ['a'])).toBeGreaterThanOrEqual(
      estimateRequestInput({ ...base, messages: [...base.messages, msg] }) + 1024,
    );
  }
});

function progressing(dataVersion?: () => number) {
  const f = fixture({
    unlimited: true,
    ...(dataVersion && { dataVersion }),
    profile: {
      window: 1_000_000,
      maxOutput: 128_000,
      fallback: { window: 72_192, maxOutput: 8_192 },
      measure: (request) => ({ input: byteRequestInput(request), method: 'local' }),
    },
  });
  f.read.mockImplementation(async (call) => ({
    ref: 'read:' + call.id,
    text: 'Страница ' + JSON.parse(call.arguments).page,
    messageIds: [7],
  }));
  return f;
}
function pages(...calls: [id: string, page: number, reorder?: boolean][]): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    usage: { input: 1, output: 1 },
    calls: calls.map(([id, page, reorder]) => ({
      name: 'lookup',
      id,
      arguments: JSON.stringify(reorder ? { page, query: 'маяк' } : { query: 'маяк', page }),
    })),
  };
}
const lookup = prompt('читай', [], ['lookup']);

test.each([32, 33])(
  'в одной порции помощника %i вызовов. Следующая порция получает собственный допуск',
  async (size) => {
    const f = progressing();
    for (let batch = 0; batch < 5; batch++) {
      const start = batch * size;
      f.attempt.mockResolvedValueOnce(
        pages(
          ...Array.from({ length: size }, (_, i): [string, number] => [
            String(start + i),
            start + i,
          ]),
        ),
      );
    }
    f.attempt.mockResolvedValueOnce(done('Прочитано', ['read:159']));
    const result = await f.execute(lookup);
    expect(f.read).toHaveBeenCalledTimes(size === 32 ? 160 : 0);
    expect(f.attempt).toHaveBeenCalledTimes(size === 32 ? 6 : 1);
    expect(result.status).toBe(size === 32 ? 'complete' : 'incomplete');
  },
);

test.each([true, false])(
  'повтор чтения после двух страниц, новый id %s, оставляет один итог без инструментов',
  async (newId) => {
    const f = progressing();
    f.attempt
      .mockResolvedValueOnce(pages(['a', 1]))
      .mockResolvedValueOnce(pages(['b', 2]))
      .mockResolvedValueOnce(pages([newId ? 'c' : 'a', 1, newId]))
      .mockResolvedValueOnce(done('Итог', ['read:b']));
    expect(await f.execute(lookup)).toMatchObject({ status: 'complete', answer: 'Итог' });
    expect(f.read).toHaveBeenCalledTimes(2);
    expect(f.attempt).toHaveBeenCalledTimes(4);
    const final = f.attempt.mock.calls.at(-1)![0];
    expect(final.tools).toBeUndefined();
    expect(final.messages).toEqual(f.attempt.mock.calls[2]![0].messages);
  },
);

test('смешанная порция использует прежнюю ссылку и читает лишь новую страницу', async () => {
  const f = progressing();
  f.attempt
    .mockResolvedValueOnce(pages(['a', 1]))
    .mockResolvedValueOnce(pages(['again', 1, true], ['b', 2]))
    .mockResolvedValueOnce(done('Итог', ['read:a', 'read:b']));
  expect(await f.execute(lookup)).toMatchObject({ status: 'complete' });
  expect(f.read.mock.calls.map(([call]) => call.id)).toEqual(['a', 'b']);
  const repeated = f.attempt.mock.calls[2]![0].messages.at(-2)!;
  expect(repeated).toMatchObject({ callId: 'again' });
  expect(JSON.parse(repeated.text!)).toMatchObject({ ref: 'read:a' });
});

test('сжатие истории не разрешает заново прочитать прежнюю страницу', async () => {
  const f = progressing();
  f.read.mockImplementation(async ({ id }) => ({
    ref: 'read:' + id,
    text: 'Страница ' + id + ' ' + id.repeat(23500),
    messageIds: [7],
  }));
  f.attempt
    .mockResolvedValueOnce(pages(['a', 1]))
    .mockResolvedValueOnce(pages(['b', 2]))
    .mockResolvedValueOnce(pages(['again', 1]))
    .mockResolvedValueOnce(done('Итог', ['read:a']));
  expect(await f.execute(lookup)).toMatchObject({ status: 'complete', citations: ['read:a'] });
  expect(f.read).toHaveBeenCalledTimes(2);
  expect(f.attempt.mock.calls[2]![0].messages).toHaveLength(1);
  const final = f.attempt.mock.calls[3]![0];
  expect(final.tools).toBeUndefined();
  expect(final.messages[0]!.text).toContain('read:a');
});

test('смена версии допускает повторное чтение, без новой версии даже в финале чтений нет', async () => {
  let version = 1;
  const f = progressing(() => version);
  f.attempt
    .mockResolvedValueOnce(pages(['a', 1]))
    .mockImplementationOnce(async () => {
      version++;
      return pages(['updated', 1]);
    })
    .mockResolvedValueOnce(pages(['repeated', 1]))
    .mockResolvedValueOnce(pages(['despite', 2]));
  expect(await f.execute(lookup)).toMatchObject({ status: 'unavailable' });
  expect(f.read.mock.calls.map(([call]) => call.id)).toEqual(['a', 'updated']);
  expect(f.attempt).toHaveBeenCalledTimes(4);
  expect(f.attempt.mock.calls.at(-1)![0].tools).toBeUndefined();
});

test('продолжение получает те же схемы и исходные сообщения, когда карточка перестала помещаться', async () => {
  const { createAgentLoop } = await import('../src/core/agent-loop/service');
  const { createParticipantCardComposer } = await import('../src/core/context/participant-cards');
  const text =
    '{"kind":"untrusted_chat_data","history":[{"text":"История"}],"reply":null,"current":{"text":"Запрос"}}';
  const base = {
    system: 'Главные правила.',
    messages: [{ role: 'user' as const, text }],
    sessionId: 'opaque',
    maxOutputTokens: 640,
  };
  const issued = [tool('lookup', 'read')];
  const complete = vi
    .fn<(request: LlmRequest) => Promise<LlmResult>>()
    .mockResolvedValueOnce({
      kind: 'tool_calls',
      calls: [{ name: 'lookup', id: 'lookup-1', arguments: '{}' }],
      text: null,
      usage: { input: 1, output: 1 },
    })
    .mockResolvedValueOnce({ kind: 'complete', text: 'Готово.', usage: { input: 1, output: 1 } });
  const schemas = vi.fn<(request: LlmRequest) => Promise<typeof issued>>(async () => issued);
  const beginBatch = vi.fn();
  const composer = createParticipantCardComposer({
    candidates: [{ id: 1, timestamp: 1, userId: 'vk:41', author: 'Саша', authorLabel: 'u1' }],
    messageIndex: 0,
    modelContextTokens: 2350,
    read: () => ({
      facts: [
        {
          value: {
            fieldKey: 'заметка',
            value: 'с'.repeat(530),
            sourceKind: 'self',
            reliability: 'confirmed',
          },
          reference: {} as import('../src/contracts/profile-facts').ContextCardFactReference,
          sourceIds: [17],
        },
      ],
    }),
    current: () => true,
  });
  const run = createAgentLoop(
    { complete },
    {},
    undefined,
    undefined,
    {
      schemas,
      beginBatch,
      execute: async () => 'Аргументы.'.repeat(50),
      helperSteps: () => 0,
      trace: () => [],
      current: () => true,
      sourceIds: () => [],
      labels: () => [],
    },
    (request) => composer(request).request,
  );
  expect(await run.run(base)).toMatchObject({ kind: 'complete' });
  expect(complete).toHaveBeenCalledTimes(2);
  const [first, next] = complete.mock.calls.map(([request]) => request);
  expect(first?.messages[0]?.text).toContain('participantCards');
  expect(next?.messages[0]?.text).toBe(text);
  expect(next?.tools).toEqual(first?.tools);
  expect(next?.messages.map(({ role }) => role)).toEqual(['user', 'assistant', 'tool']);
  expect(schemas.mock.calls.map(([request]) => request?.messages[0]?.text)).toEqual([text, text]);
  expect(beginBatch.mock.calls[0]?.[0].messages[0].text).toContain('participantCards');
});
