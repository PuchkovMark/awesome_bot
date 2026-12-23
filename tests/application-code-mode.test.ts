import { expect, test } from 'vitest';
import { noticeTemplate } from '../src/storage/notice-types';
import { answer, chat, fixture, mention } from './helpers/application-response-fixture';
import type { LlmRequest } from '../src/llm/types';
import { estimateRequestInput } from '../src/core/context/budget';

const chipsik = { area: 'global', kind: 'persona', key: 'chipsik', version: 1 } as const;
function persona(request: LlmRequest) {
  return JSON.parse(request.messages.findLast((message) => message.role === 'user')!.text!).persona;
}

const call = (name: string, id: string, args: unknown) => ({
  id,
  name,
  arguments: JSON.stringify(args),
});
const calls = (...tools: ReturnType<typeof call>[]) => ({
  kind: 'tool_calls' as const,
  text: null,
  usage: { input: 31, output: 7 },
  calls: tools,
});
const output = (request: LlmRequest, id: string) =>
  JSON.parse(request.messages.find((m) => m.role === 'tool' && m.callId === id)?.text ?? 'null');

test('finish после чистого вычисления завершает чтение, после ошибки позволяет поправить код', async () => {
  const app = await fixture({ modelContextTokens: 64000, toolMode: 'code' });
  try {
    app.complete
      .mockResolvedValueOnce(
        calls(call('run_code', 'bad', { code: 'throw Error("private")', finish: true })),
      )
      .mockResolvedValueOnce(
        calls(call('run_code', 'ok', { code: 'return {minutes: 2 * 60}', finish: true })),
      )
      .mockResolvedValueOnce({ ...answer, text: '120 минут.' });
    const trace = await app.trace(app.submit(mention + ' Сколько минут в двух часах?'), 9000);
    const [, retry, final] = app.complete.mock.calls.map(([r]) => r);
    expect(output(retry!, 'bad')).toMatchObject({ error: 'code_failed' });
    expect(retry!.tools?.some((t) => t.name === 'run_code')).toBe(true);
    expect(JSON.parse(final!.messages[0]!.text!).evidence).toContainEqual({ minutes: 120 });
    expect(final!.tools?.map((t) => t.name) ?? []).not.toContain('run_code');
    expect(trace.payload.publication.status).toBe('delivered');
    expect(app.sends).toHaveLength(1);
    expect(app.sends[0]!.text).toBe('120 минут.');
  } finally {
    await app.close();
  }
}, 15000);

test.each(['ответ', 'повтор', 'отзыв'])(
  'после find_tools конфликт действий отклоняется целиком, следующий выбор — %s',
  async (mode) => {
    const app = await fixture({ modelContextTokens: 32768 });
    try {
      const mixed = calls(
        call('run_code', 'script', { code: 'return "PRIVATE"' }),
        call('respond_topic', 'turn', {
          answer: 'PRIVATE https://example.test/secret',
          changes: [{ key: 'игра', value: 'шахматы' }],
          title: 'Шахматы',
        }),
      );
      app.complete
        .mockResolvedValueOnce(calls(call('find_tools', 'schema', { query: 'history_search' })))
        .mockResolvedValueOnce(mixed)
        .mockImplementationOnce(async () => {
          if (mode === 'отзыв')
            await app.storage.chats.update(app.scope, { responseMode: 'silent' });
          return mode === 'повтор'
            ? mixed
            : calls(
                call('respond_topic', 'turn', {
                  answer: 'Начинаем партию.',
                  changes: [{ key: 'игра', value: 'шахматы' }],
                  title: 'Шахматы',
                }),
              );
        });
      const { payload } = await app.trace(app.submit(mention + ' Продолжи игру.'));
      expect(app.complete).toHaveBeenCalledTimes(3);
      const retry = app.complete.mock.calls[2]![0];
      expect(retry.system).toContain('только один инструмент');
      expect(retry.messages.at(-1)).toMatchObject({ role: 'tool', callId: 'schema' });
      expect(JSON.stringify(retry)).not.toContain('PRIVATE');
      expect(JSON.stringify(payload)).not.toContain('PRIVATE');
      expect(payload.diagnostics?.attempts.map((a) => a.step)).toEqual([1, 2, 3]);
      expect(payload.tools.map((t) => t.name)).toEqual(
        mode === 'ответ' ? ['find_tools', 'respond_topic'] : ['find_tools'],
      );
      expect(payload.summary).toMatchObject({
        steps: 4, // Выбор режима и три шага основной модели.
        attempts: 4,
        mixedToolCalls: true,
        usage: { input: { knownTokens: 94 }, output: { knownTokens: 22 } },
      });
      expect(
        app.db
          .prepare(
            "SELECT input_tokens, output_tokens FROM token_budget_attempts WHERE purpose='direct' ORDER BY rowid",
          )
          .all(),
      ).toEqual([
        { input_tokens: 1, output_tokens: 1 },
        ...Array(3).fill({ input_tokens: 31, output_tokens: 7 }),
      ]);
      if (mode === 'отзыв') {
        expect(app.sends).toHaveLength(0);
        expect(payload.publication.status).toBe('suppressed');
      } else if (mode === 'повтор') {
        expect(payload.resultKind).toBe('error');
        expect(payload.summary).toMatchObject({ errorCode: 'mixed_tool_calls' });
        expect(payload.publication).toMatchObject({ status: 'delivered', reaction: 'notice' });
        expect(app.sends.map((s) => s.text)).toEqual([noticeTemplate('mixed_tool_calls')]);
      } else {
        expect(payload.resultKind).toBe('complete');
        expect(app.sends.map((s) => s.text)).toEqual(['Начинаем партию.']);
      }
    } finally {
      await app.close();
    }
  },
);

test('модель получает поле с ошибкой и повторяет разрешённый поиск по выданной схеме', async () => {
  const app = await fixture({ modelContextTokens: 32768 });
  try {
    await app.journaled(app.submit('Синий фонарь на причале.', 73));
    app.complete
      .mockResolvedValueOnce(calls(call('find_tools', 'schema', { query: 'history_search' })))
      .mockResolvedValueOnce(
        calls(
          call('run_code', 'invalid', {
            code: 'await callTool("history_search", {query: "маяк"}); return await callTool("history_search", {query: 5});',
            finish: true,
          }),
        ),
      )
      .mockResolvedValueOnce(
        calls(
          call('run_code', 'corrected', {
            code: 'return await callTool("history_search", {query: "фонарь"});',
            finish: true,
          }),
        ),
      )
      .mockResolvedValueOnce(answer);
    const job = app.submit(mention + ' Найди в истории фразу про фонарь.');
    const trace = await app.trace(job);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(app.complete).toHaveBeenCalledTimes(4);
    const [, schema, retry, final] = app.complete.mock.calls.map(([request]) => request);
    expect(output(schema!, 'schema').tools[0].parameters.properties.query.type).toBe('string');
    expect(output(retry!, 'invalid')).toMatchObject({
      error: 'invalid_arguments',
      operation: 'history_search',
      fields: ['query'],
    });
    expect(retry!.tools?.some((tool) => tool.name === 'run_code')).toBe(true);
    expect(JSON.parse(final!.messages[0]!.text!).evidence).toContainEqual(
      expect.objectContaining({
        messages: expect.arrayContaining([
          expect.objectContaining({ text: 'Синий фонарь на причале.' }),
        ]),
      }),
    );
    expect(app.sends.at(-1)?.text).toBe(answer.text);
  } finally {
    await app.close();
  }
});

test.each(['Рассуди слова Артёма', 'Что писал Артём?'])(
  'поиск автора и ветки первым скриптом: %s',
  async (question) => {
    const app = await fixture({
      modelContextTokens: 32768,
      greetings: { members: [41, 42, 73, 74] },
    });
    try {
      await app.storage.versions.select(app.scope, 'persona', chipsik, null);
      for (const [messageId, userId, authorName, text, replyToMessageId] of [
        ['root', 'vk:73', 'Артём Лесной', 'Маяк у ворот.', undefined],
        ['other', 'vk:74', 'Маша Полевая', 'Маяк незнакомого автора.', undefined],
        ['reply', 'vk:73', 'Артём Лесной', 'Договорились в шесть.', 'root'],
      ] as const)
        await app.storage.messages.append(app.scope, {
          chatId: chat,
          role: 'user',
          isGroupChat: true,
          timestamp: app.start - 1000,
          userId,
          authorName,
          text,
          messageId,
          ...(replyToMessageId && { replyToMessageId }),
        });

      app.complete
        .mockImplementationOnce(async (request) => {
          expect(request.tools?.find((t) => t.name === 'run_code')?.description).toContain(
            'history_read',
          );
          return calls(
            call('run_code', 'facts', {
              finish: true,
              code: `const person = (await callTool("participant_search", {query: "Артёма"})).participants[0];
            const history = await callTool("history_search", {
              author: person.ref, query: "Маяк", from: ${JSON.stringify(new Date(app.start - 2000).toISOString())}
            });
            const branch = await callTool("history_read", {ref: history.messages[0].ref, replies: 1});
            return {history: history.messages.map(m => m.text), branch: branch.messages.map(m => m.text)};`,
            }),
          );
        })
        .mockImplementationOnce(async (request) => {
          expect(request.tools).toBeUndefined();
          const initial = persona(app.complete.mock.calls[0]![0]);
          expect(initial).toMatchObject({ kind: 'untrusted_persona', name: 'Чипсик' });
          expect(persona(request)).toEqual(initial);
          expect(request.system).not.toContain('[[photo:');
          expect(estimateRequestInput(request) + request.maxOutputTokens).toBeLessThanOrEqual(
            16000,
          );
          expect(JSON.parse(request.messages[0]?.text ?? '{}').evidence[0]).toEqual({
            history: ['Маяк у ворот.'],
            branch: ['Маяк у ворот.', 'Договорились в шесть.'],
          });
          return answer;
        });
      const id = app.submit(mention + ' ' + question);
      const trace = await app.trace(id, 6500);
      expect(trace.payload.publication).toMatchObject({ rowId: 'complete', status: 'delivered' });
      expect(trace.payload.tools.map((t) => t.name)).toEqual([
        'participant_search',
        'history_search',
        'history_read',
        'run_code',
      ]);
      expect(app.complete).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  },
);

test.each([false, true])(
  'справка по профилю и финальный текст после переполнения выдачи, смена роли=%s',
  async (changed) => {
    const app = await fixture();
    try {
      await app.storage.versions.select(app.scope, 'persona', chipsik, null);
      app.complete
        .mockImplementationOnce(async () => {
          if (changed)
            await app.storage.versions.select(
              app.scope,
              'persona',
              { ...chipsik, key: 'max' },
              chipsik,
            );
          return calls(call('find_tools', 'catalog', { query: 'command_help' }));
        })
        .mockResolvedValueOnce(
          calls(
            ...Array.from({ length: 6 }, (_, index) =>
              call('run_code', 'large-' + index, {
                code: 'const guide = await callTool("command_help", {topic:"профиль"}); return {guide, filler:"Ж".repeat(3000)};',
              }),
            ),
          ),
        )
        .mockImplementationOnce(async (request) => {
          expect(request.tools).toBeUndefined();
          expect(request.messages).toHaveLength(1);
          expect(persona(request)).toEqual(persona(app.complete.mock.calls[0]![0]));
          expect(persona(request).name).toBe('Чипсик');
          expect(request.messages[0]?.text).toContain('получить в личке');
          return { ...answer, text: 'Введи /профиль, список придёт в личку.' };
        });
      const id = app.submit(mention + ' Хочу посмотреть, что ты обо мне записал.');
      const trace = await app.trace(id, 4500);
      expect(
        trace.payload,
        JSON.stringify({
          tools: trace.payload.tools,
          responses: app.complete.mock.calls.map(([r]) =>
            r.messages.filter((m) => m.role === 'tool').map((m) => m.text.slice(0, 280)),
          ),
        }),
      ).toMatchObject({
        resultKind: 'complete',
        contextRecovery: true,
        publication: { rowId: 'complete', status: changed ? 'suppressed' : 'delivered' },
      });
      expect(app.complete).toHaveBeenCalledTimes(3);
      if (changed) expect(app.sends).toHaveLength(0);
      else expect(app.sends.at(-1)?.text).toBe('Введи /профиль, список придёт в личку.');
      expect(app.sends.some((send) => send.text === noticeTemplate('context_limit'))).toBe(false);
    } finally {
      await app.close();
    }
  },
);

test.each([false, true])(
  'отзыв источника отменяет ответ и уведомление независимо от видимости вопроса (удалён=%s)',
  async (deleted) => {
    const app = await fixture();
    try {
      const source = await app.storage.messages.append(app.scope, {
        chatId: chat,
        userId: 'vk:73',
        role: 'user',
        authorName: 'Артём',
        isGroupChat: true,
        messageId: 'private-fact',
        timestamp: app.start - 1000,
        text: 'У ворот маяк.',
      });
      let id = 0;
      app.complete
        .mockResolvedValueOnce(calls(call('find_tools', 'catalog', { query: 'history_search' })))
        .mockResolvedValueOnce(
          calls(
            call('run_code', 'fact', {
              code: 'return (await callTool("history_search", {query:"маяк"})).messages[0].text;',
            }),
          ),
        )
        .mockImplementationOnce(async (request) => {
          expect(output(request, 'fact')).toBe('У ворот маяк.');
          return calls(
            ...Array.from({ length: 6 }, (_, index) =>
              call('run_code', 'large-' + index, {
                code: 'return "Ж".repeat(3000);',
              }),
            ),
          );
        })
        .mockImplementationOnce(async () => {
          app.db.prepare('DELETE FROM messages WHERE id=?').run(source.id);
          if (deleted) app.hideVkMessage(id);
          return { ...answer, text: 'У ворот маяк.' };
        });
      id = app.submit(mention + ' Найди сообщение в истории.');
      const { payload } = await app.trace(id, 5500);
      expect(
        payload,
        JSON.stringify({
          result: payload.resultKind,
          pub: payload.publication,
          tools: payload.tools,
          input: app.complete.mock.calls.map(([r]) => r.tools?.map((t) => t.name) ?? []),
        }),
      ).toMatchObject({
        contextRecovery: true,
        resultKind: 'cancelled',
        publication: { status: 'suppressed' },
      });
      expect(app.sends.filter((send) => send.text === 'У ворот маяк.')).toHaveLength(0);
      expect(
        app.sends.filter((send) => send.text === noticeTemplate('context_limit')),
      ).toHaveLength(0);
      expect(app.sends).toHaveLength(0);
      expect(app.complete).toHaveBeenCalledTimes(4);
    } finally {
      await app.close();
    }
  },
  15_000,
);

test('смешанная просьба сохраняет штатный ответ по теме после компактного поиска', async () => {
  const f = await fixture();
  try {
    f.complete
      .mockImplementationOnce(async (req) => {
        expect(req.tools?.map((t) => t.name)).toEqual(
          expect.arrayContaining(['run_code', 'respond_topic']),
        );
        return calls(
          call('run_code', 'read', {
            code: 'return await callTool("history_search",{query:"партия"})',
          }),
        );
      })
      .mockImplementationOnce(async (req) => {
        expect(req.tools?.some((t) => t.name === 'respond_topic')).toBe(true);
        return calls(
          call('respond_topic', 'turn', {
            answer: 'Начинаем партию.',
            changes: [{ key: 'игра', value: 'шахматы' }],
            title: 'Шахматы',
          }),
        );
      });
    const id = f.submit(mention + ' Найди упоминание о партии и продолжи нашу игру.');
    expect((await f.trace(id)).payload.publication.status).toBe('delivered');
    expect(f.sends.at(-1)?.text).toBe('Начинаем партию.');
  } finally {
    await f.close();
  }
});

test('первый скрипт не открывает невыданную операцию, другой чат или отправку', async () => {
  const f = await fixture();
  try {
    f.complete
      .mockResolvedValueOnce(
        calls(
          call('run_code', 'denials', {
            code: `return [
     await callTool("history_period",{}),await callTool("history_search",{chatId:"vk:1"}),
     await callTool("respond_to",{kind:"participant",ref:"current",text:"скрытая отправка"})];`,
          }),
        ),
      )
      .mockImplementationOnce(async (req) => {
        expect(output(req, 'denials')).toEqual(
          Array.from({ length: 3 }, () => ({ error: 'tool_denied' })),
        );
        return answer;
      });
    const id = f.submit(mention + ' Какие новости?');
    await f.published(id);
    expect(f.sends.map((s) => s.text)).toEqual([answer.text]);
  } finally {
    await f.close();
  }
});

test.each(['finish', 'recovery'])(
  'после %s тёзки различимы в истории и в выдаче чтения',
  async (mode) => {
    const app = await fixture({ modelContextTokens: 32768 });
    try {
      for (let i = 0; i < 6; i++) {
        await app.storage.messages.append(app.scope, {
          chatId: chat,
          messageId: 'sasha' + i,
          userId: i % 2 ? 'vk:73' : 'vk:74',
          authorName: 'Саша',
          role: 'user',
          isGroupChat: true,
          timestamp: app.start - 100 + i,
          text: 'Пикник ' + i,
          ...(i === 5 && { replyToMessageId: 'sasha4' }),
        });
      }
      const search = calls(
        call('run_code', 'read', {
          code: 'return (await callTool("history_search",{query:"Пикник",limit:6})).messages;',
          finish: mode === 'finish',
        }),
      );
      app.complete.mockResolvedValueOnce(search);
      if (mode === 'recovery')
        app.complete.mockResolvedValueOnce({
          kind: 'error',
          code: 'context_length',
          message: 'provider context',
        });
      const job = app.submit(mention + ' Что писал Саша?');
      const trace = await app.trace(job, 6500);
      expect(trace.payload.publication.status).toBe('delivered');
      const request = app.complete.mock.calls[0]![0];
      const help = request.tools?.find((tool) => tool.name === 'run_code')?.description;
      expect(help).toContain('видимой ветки');
      expect(help).toContain('только ref из поиска');
      const first = JSON.parse(request.messages[0]!.text!);
      const latest = app.complete.mock.lastCall![0];
      const final = JSON.parse(latest.messages[0]!.text!);
      const labels = (rows: { text: string; authorLabel?: string }[]) =>
        rows.filter((r) => r.text.startsWith('Пикник')).map((r) => r.authorLabel);
      const authors = labels(first.history);
      expect(authors).toHaveLength(6);
      expect(new Set(authors).size).toBe(2);
      expect(authors.every(Boolean)).toBe(true);
      expect(labels(final.history)).toEqual(authors);
      expect(labels(final.evidence[0])).toEqual([...authors].reverse());
      expect(final.evidence[0][0].replyTo).toBe(final.evidence[0][1].ref);
      expect(final.history.at(-1).replyTo).toBe(final.history.at(-2).line);
      expect(estimateRequestInput(latest) + latest.maxOutputTokens).toBeLessThanOrEqual(32768);
    } finally {
      await app.close();
    }
  },
);

test.each([
  ['finish', true],
  ['finish', false],
  ['recovery', true],
  ['recovery', false],
] as const)('состав запроса после %s, скрипт вернул строки %s', async (mode, rows) => {
  const app = await fixture({ modelContextTokens: 32768 });
  try {
    await app.journaled(app.submit('У беседки горит зелёный фонарь.', 73));
    const query =
      'const page=await callTool("history_search",{query:"фонарь"});return page.messages' +
      (rows ? '' : '.length') +
      ';';
    app.complete.mockResolvedValueOnce(
      calls(call('run_code', 'lookup', { code: query, finish: mode === 'finish' })),
    );
    if (mode === 'recovery')
      app.complete.mockResolvedValueOnce({
        kind: 'error',
        code: 'context_length',
        message: 'overflow',
      });
    app.complete.mockResolvedValueOnce(answer);
    const trace = await app.trace(app.submit(mention + ' Какой свет у беседки?'));
    const requests = app.complete.mock.calls.map(([r]) => r);
    const full = requests[0]!,
      final = requests.at(-1)!;
    const before = JSON.parse(full.messages[0]!.text!),
      after = JSON.parse(final.messages[0]!.text!);
    expect(full.tools?.some((t) => t.name === 'run_code')).toBe(true);
    expect(after.current).toEqual(before.current);
    expect(after.persona).toEqual(before.persona);
    expect(final.messages).toHaveLength(1);
    expect(estimateRequestInput(final) + final.maxOutputTokens).toBeLessThanOrEqual(32768);
    expect(trace.payload.contextRecovery === true).toBe(mode === 'recovery');
    if (rows) expect(after.evidence[0][0].text).toContain('зелёный');
    else {
      expect(after.evidence).toContain(1);
      expect(after.evidence[0].messages[0].text).toContain('зелёный');
    }
    expect(trace.payload.publication.status).toBe('delivered');
  } finally {
    await app.close();
  }
});
test.each(['ошибка', 'совпадение'] as const)(
  'серия чистых вычислений в беседе — %s',
  async (mode) => {
    const app = await fixture({ modelContextTokens: 64000, toolMode: 'code' });
    try {
      for (let i = 0; i < 3; i++) {
        const code =
          mode === 'ошибка'
            ? 'throw Error("PRIVATE ' + i + '")'
            : 'const n = ' + i + '; return {minutes:120, rounds:3}';
        app.complete.mockResolvedValueOnce(calls(call('run_code', 'try-' + i, { code })));
      }
      app.complete.mockResolvedValueOnce(answer);
      const id = app.submit(mention + ' Сколько времени есть на три раунда?');
      const trace = await app.trace(id, 10000);
      const [, first, warned, final] = app.complete.mock.calls.map(([r]) => r);
      expect(first!.system).not.toContain('Смени способ');
      expect(warned!.system).toContain('Смени способ');
      expect(warned!.tools?.some((t) => t.name === 'run_code')).toBe(true);
      expect(final!.tools).toBeUndefined();
      expect(final!.system).toContain('только подтверждённое');
      const outputs = final!.messages.filter((m) => m.role === 'tool');
      expect(outputs).toHaveLength(3);
      expect(outputs.map((m) => JSON.parse(m.text))).toEqual(
        Array(3).fill(mode === 'ошибка' ? { error: 'code_failed' } : { minutes: 120, rounds: 3 }),
      );
      expect(app.complete).toHaveBeenCalledTimes(4);
      expect(trace.payload.publication.status).toBe('delivered');
      expect(app.sends).toHaveLength(1);
    } finally {
      await app.close();
    }
  },
  16000,
);

test('чтение внутри скрипта сбрасывает серию даже при совпадении всех чисел', async () => {
  const app = await fixture({ modelContextTokens: 64000, toolMode: 'code' });
  try {
    for (const [i, code] of [
      'return 5',
      'return 3+2',
      'await callTool("history_search", {query:"площадь"}); return 5',
      'return 4+1',
      'return 5+1',
    ].entries())
      app.complete.mockResolvedValueOnce(calls(call('run_code', 'r' + i, { code })));
    app.complete.mockResolvedValueOnce(answer);
    expect(
      (await app.trace(app.submit(mention + ' сверь данные и посчитай'), 12000)).payload.publication
        .status,
    ).toBe('delivered');
    const requests = app.complete.mock.calls.map(([r]) => r);
    expect(requests[2]!.system).toContain('Смени способ');
    for (const req of requests.slice(3)) {
      expect(req.system).not.toContain('Смени способ');
      expect(req.tools?.some((t) => t.name === 'run_code')).toBe(true);
    }
    expect(output(requests[3]!, 'r2')).toBe(5);
    expect(output(requests[5]!, 'r4')).toBe(6);
  } finally {
    await app.close();
  }
}, 18000);
