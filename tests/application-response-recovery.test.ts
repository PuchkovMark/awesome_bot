import { expect, test } from 'vitest';
import { estimateRequestInput } from '../src/core/context/budget';
import { responseRecovery } from '../src/core/agent-loop/response-recovery';
import { noticeTemplate } from '../src/storage/notice-types';
import { publicationDecision } from '../src/core/message-router/publication';
import { lifecycleBackend } from '../src/storage/lifecycle-store';
import { call, calls } from './helpers/delegation-fixture';
import {
  answer,
  chat,
  fixture,
  mention,
  peer,
  until,
} from './helpers/application-response-fixture';
const usage = { input: 100, output: 4096 };
const spent = async ({ maxOutputTokens }: { maxOutputTokens: number }) =>
  ({ kind: 'empty', usage: { ...usage, output: maxOutputTokens } }) as const;
const choose = (args: object) => ({
  kind: 'tool_calls' as const,
  calls: [{ id: 'recovery', name: 'read_recovery', arguments: JSON.stringify(args) }],
  text: null,
  usage: answer.usage,
});
const period = choose({ source: 'history_period', minutes: 40 });
const options = { model: 'deepseek-v4.1-flash', modelContextTokens: 32768 };
test.each([133_352, 900_000])(
  'ожидание DeepSeek по %i мс в первой попытке и при восстановлении',
  async (elapsed) => {
    const f = await fixture({ ...options, modelContextTokens: 1_000_000, maintainLease: true });
    try {
      f.complete
        .mockImplementationOnce(async () => {
          f.at(elapsed);
          return {
            kind: 'empty',
            finishReason: 'length',
            usage: { input: 3981, output: 16_384, reasoningTokens: 16_384 },
          };
        })
        .mockImplementationOnce(async () => {
          f.at(elapsed * 2);
          return answer;
        });
      const { payload } = await f.trace(f.submit('Пенёк, напиши памятку ведущему.'), 10_000);
      expect(f.complete).toHaveBeenCalledTimes(2);
      expect(f.complete.mock.calls.map(([request]) => request.maxOutputTokens)).toEqual([
        384_000, 384_000,
      ]);
      expect(f.sends).toHaveLength(1);
      expect(payload.publication.status).toBe('delivered');
      expect(payload.resultKind).toBe('complete');
      expect(f.sends[0]?.text).toContain(answer.text);
      const times = payload.diagnostics?.attempts.map((a) => a.durationMs);
      expect(times).toHaveLength(2);
      expect(times?.[0]).toBeGreaterThanOrEqual(elapsed);
      expect(times?.[1]).toBeGreaterThanOrEqual(elapsed);
      expect(payload.diagnostics?.modelMs).toBe(times![0]! + times![1]!);
      expect(payload.diagnostics?.attempts[0]).toMatchObject({
        outputTokens: 16_384,
        reasoningTokens: 16_384,
      });
      expect(payload.diagnostics?.attempts[1]?.reasoningTokens).toBeUndefined();
      // Один выбор режима на всю просьбу и две попытки основной модели.
      expect(payload.summary?.attempts).toBe(3);
      expect(payload.summary?.usage.output.knownTokens).toBe(1 + 16_384 + answer.usage.output);
    } finally {
      await f.close();
    }
  },
);

test.each(['текст', 'повтор', 'отзыв'] as const)(
  'после восьми вычислений Пенёк может закончить работу — %s',
  async (mode) => {
    const text = 'Памятка ведущему. ' + 'Проверьте состав команд. '.repeat(120) + '\nМАЯК-42';
    const uploads: string[] = [];
    const f = await fixture({
      ...options,
      modelContextTokens: 1_000_000,
      toolMode: 'code',
      documentFetch: async () => new Response(''),
      documentConverter: async () => ({ kind: 'unavailable' }),
      uploadDocument: async (_destination, file) => {
        uploads.push(Buffer.from(file.bytes).toString());
        return 'doc-314_63';
      },
    });
    try {
      let turn = 0;
      f.complete.mockImplementation(async () => {
        turn++;
        if (turn === 10)
          return { ...answer, text: mode === 'текст' ? 'МАЯК-42' : 'Посчитал восемь.' };
        if (turn > 10) throw Error('повтор');
        if (turn === 9) {
          if (mode === 'текст')
            return { kind: 'incomplete', text: text.slice(0, -4), usage: answer.usage };
          if (mode === 'отзыв') await f.storage.chats.update(f.scope, { responseMode: 'silent' });
        }
        return {
          kind: 'tool_calls',
          text: null,
          usage: answer.usage,
          calls: [
            {
              name: 'run_code',
              id: 'count-' + turn,
              arguments: JSON.stringify({ code: 'return ' + (turn === 9 ? 1 : turn) }),
            },
          ],
        };
      });
      const id = f.submit('Пенёк, напиши памятку ведущему.');
      const { payload } = await f.trace(id, 12_000);
      expect(f.complete).toHaveBeenCalledTimes(mode === 'отзыв' ? 9 : 10);
      const requests = f.complete.mock.calls.map(([request]) => request);
      expect(requests[0]!.maxOutputTokens).toBe(384_000);
      expect(requests[5]!.maxOutputTokens).toBe(384_000);
      expect(requests[8]!.tools?.some((t) => t.name === 'run_code')).toBe(true);
      expect(requests[5]!.system).not.toContain('Последний шаг');
      if (mode !== 'отзыв') expect(requests[9]!.tools).toBeUndefined();
      expect(requests[5]!.system).toContain('сервис сам подготовит вложение');
      expect(requests[5]!.system).not.toContain('Шаг 3 из 6');
      expect(uploads).toEqual(mode === 'текст' ? [text] : []);
      if (mode === 'отзыв') {
        expect(f.sends).toHaveLength(0);
        expect(payload.publication.status).toBe('suppressed');
      } else {
        expect(payload.tools).toHaveLength(8);
        expect(payload.resultKind).toBe('complete');
        expect(payload.publication.status).toBe('delivered');
        expect(f.sends).toHaveLength(1);
        expect(f.sends[0]?.text).toContain(
          mode === 'текст' ? 'Памятка ведущему.' : 'Посчитал восемь.',
        );
      }
    } finally {
      await f.close();
    }
  },
  18_000,
);

test.each([41, peer])(
  'восемь зависимых чтений, затем один итог для %i',
  async (destination) => {
    const f = await fixture({ ...options, modelContextTokens: 1_000_000, toolMode: 'code' });
    try {
      const group = destination === peer;
      if (!group) {
        f.submit('/контексты', 41, undefined, 41);
        await until(() => expect(f.sends.length).toBe(1));
      }
      const before = f.sends.length;
      const scope = group ? f.scope : lifecycleBackend(f.storage).current('vk:41');
      for (let i = 0; i < 8; i++)
        await f.storage.messages.append(scope, {
          chatId: scope.chatId,
          userId: 'vk:41',
          authorName: 'Аня',
          role: 'user',
          messageId: 'clue-' + i,
          timestamp: f.start + 1000,
          isGroupChat: group,
          text: 'Ящик' + i + ' ведёт к ' + (i + 1),
        });
      f.at(2000);
      f.complete.mockImplementation(async (request) => {
        const last = request.messages.at(-1);
        const total = last?.role === 'tool' ? Number(last.text) : 0;
        if (total === 8) return { ...answer, text: 'Итого восемь.' };
        if (!Number.isInteger(total) || total > 8) throw Error('нет результата вычисления');
        return calls(
          ...(total === 0 ? [call('find_tools', 'schema', { query: 'history_search' })] : []),
          call('run_code', 'sum-' + total, {
            code:
              'const r=await callTool("history_search",{query:"Ящик' +
              total +
              '"}); return Number(r.messages[0].text.split(" ").at(-1));',
          }),
        );
      });
      const id = f.submit(
        (group ? mention : '') + ' Пройди по подсказкам с нуля.',
        41,
        undefined,
        destination,
      );
      await until(() => expect(f.complete.mock.calls.length).toBeGreaterThan(0));
      const { payload } = await f.trace(id, 12_000, destination);
      const sums = f.complete.mock.calls.slice(1).map(([r]) => r.messages.at(-1)?.text);
      expect(sums).toEqual(['1', '2', '3', '4', '5', '6', '7', '8']);
      expect(f.complete).toHaveBeenCalledTimes(9);
      expect(payload.tools).toHaveLength(17);
      expect(payload.tools?.filter((t) => t.name === 'history_search')).toHaveLength(8);
      expect(payload.tools?.filter((t) => t.name === 'run_code')).toHaveLength(8);
      expect(payload.publication.status).toBe('delivered');
      expect(f.sends.slice(before).map((m) => m.text)).toEqual(['Итого восемь.']);
    } finally {
      await f.close();
    }
  },
  18_000,
);

test('в личке DeepSeek может отвечать дольше десяти минут, в диагностике только время и признаки', async () => {
  const f = await fixture({ ...options, maintainLease: true });
  try {
    f.complete.mockImplementationOnce(async () => {
      f.at(900_000);
      return answer;
    });
    const question = 'Личный вопрос о поездке на выходных';
    const id = f.submit(question, 41, undefined, 41);
    await until(() => expect(f.complete).toHaveBeenCalledOnce());
    const { payload } = await f.trace(id, 10_000, 41);
    expect(payload.publication.status).toBe('delivered');
    expect(payload.diagnostics?.modelMs).toBeGreaterThanOrEqual(900_000);
    expect(payload.diagnostics?.attempts[0]?.durationMs).toBe(payload.diagnostics?.modelMs);
    expect(JSON.stringify(payload.diagnostics)).not.toContain(question);
  } finally {
    await f.close();
  }
});

test('сетевая ошибка после долгого ожидания учитывается без повторной отправки', async () => {
  const f = await fixture({ ...options, maintainLease: true });
  try {
    f.complete.mockImplementationOnce(async () => {
      f.at(900_000);
      return { kind: 'error', code: 'network', message: '' };
    });
    const { payload } = await f.trace(f.submit(mention), 10_000);
    expect(f.complete).toHaveBeenCalledOnce();
    expect(payload.resultKind).toBe('error');
    expect(payload.diagnostics?.modelMs).toBeGreaterThanOrEqual(900_000);
    expect(payload.diagnostics?.attempts[0]?.durationMs).toBe(payload.diagnostics?.modelMs);
    expect(f.sends.map((s) => s.text)).toEqual([
      'Не удалось получить ответ модели. Попробуйте позже.',
    ]);
  } finally {
    await f.close();
  }
});

test('малое окно доступно сразу, остаток квоты проверяется и после обрыва', async () => {
  const f = await fixture(options);
  try {
    await f.trace(f.submit(mention + ' напиши подробный рассказ про май', 41), 10000);
    const req = f.complete.mock.calls[0]![0];
    expect(req.maxOutputTokens).toBeGreaterThan(4096);
    expect(estimateRequestInput(req) + req.maxOutputTokens).toBe(32768);
    let remaining = 4321 + estimateRequestInput(req);
    const policy = responseRecovery({
      question: 'подробно',
      remaining: () => remaining,
      outputLimit: 384000,
      inputLimit: 30000,
      window: 32768,
    });
    expect(policy.reserve(req).maxOutputTokens).toBe(4321);
    remaining -= 100;
    await policy.next(
      { outcome: { kind: 'incomplete', partialText: 'Начали.' }, usage },
      req,
      new AbortController().signal,
      true,
    );
    expect(policy.reserve(req).maxOutputTokens).toBe(4221);
  } finally {
    await f.close();
  }
});
test('два обрыва, один ответ, совпадающие части не дублируются', async () => {
  const f = await fixture(options);
  try {
    f.complete
      .mockResolvedValueOnce({ kind: 'incomplete', text: 'Первая часть. Вторая нача', usage })
      .mockResolvedValueOnce({ kind: 'incomplete', text: 'Вторая началась. Затем пришла', usage })
      .mockResolvedValueOnce({ ...answer, text: 'Затем пришла весна.' });
    const tr = await f.trace(f.submit(mention + ' напиши рассказ', 41), 10000);
    expect(f.sends.map((m) => m.text)).toEqual([
      'Первая часть. Вторая началась. Затем пришла весна.',
    ]);
    expect(f.complete).toHaveBeenCalledTimes(3);
    expect(tr.payload.summary).toMatchObject({
      attempts: 4, // Выбор режима и три фрагмента ответа.
      responseRecovery: { stop: 'length', outcome: 'recovered' },
    });
    for (const [req] of f.complete.mock.calls.slice(1)) expect(req.tools).toBeUndefined();
  } finally {
    await f.close();
  }
});
test.each(['length', 'spent'] as const)(
  'чтение нужных 40 минут, последняя порция, причина %s',
  async (stop) => {
    const f = await fixture(options);
    try {
      const insert = f.db.prepare(
        "INSERT INTO messages(chat_id,platform_message_id,user_id,author_name,role,text,timestamp) VALUES (?,?,'vk:57','Олег','user',?,?)",
      );
      insert.run(chat, 'before', 'Недоступный_выбор', f.start - 41 * 60000);
      insert.run(chat, 'clue', 'Игра называлась Речные огни.', f.start - 38 * 60000);
      for (let i = 0; i < 62; i++)
        insert.run(chat, 'x' + i, 'Разговор о шашках. '.repeat(24), f.start - 1000);
      f.complete
        .mockImplementationOnce(async (request) =>
          stop === 'length' ? { kind: 'empty', usage, finishReason: 'length' } : spent(request),
        )
        .mockResolvedValueOnce(period)
        .mockImplementation(async (req) => {
          const material = req.messages.at(-1)!.text!;
          return {
            ...answer,
            text: material.includes('Речные огни') ? 'Речные огни' : 'Только шашки',
          };
        });
      const tr = await f.trace(
        f.submit(mention + ' Найди за последние 40 минут, что за игра?', 41),
        12000,
      );
      expect(f.sends.map((m) => m.text)).toEqual(['Речные огни']);
      expect(tr.payload.summary?.responseRecovery).toMatchObject({ stop, outcome: 'recovered' });
      expect(tr.payload.tools.some((t) => t.name === 'history_period')).toBe(true);
      expect(f.complete.mock.calls[1]![0].tools?.map((t) => t.name)).toEqual(['read_recovery']);
      const reads = f.complete.mock.calls.slice(2);
      expect(reads.length).toBeGreaterThan(1);
      for (const [req] of reads) {
        expect(req.tools).toBeUndefined();
        expect(estimateRequestInput(req) + req.maxOutputTokens).toBeLessThanOrEqual(32768);
        expect(JSON.stringify(req.messages)).not.toContain('Недоступный_выбор');
      }
    } finally {
      await f.close();
    }
  },
);
test('при поиске в документе последняя строка больше одного окна от начала', async () => {
  const f = await fixture({
    ...options,
    documentFetch: async () => new Response('обычная строка\n'.repeat(1700) + 'Метка КЕДР'),
  });
  try {
    f.complete
      .mockImplementationOnce(spent)
      .mockResolvedValueOnce(choose({ source: 'read_document' }))
      .mockImplementation(async (req) => ({
        ...answer,
        text: req.messages.at(-1)!.text?.includes('КЕДР') ? 'КЕДР' : 'пока пусто',
      }));
    const id = f.submit(mention + ' Какая метка в файле?', 41, undefined, peer, false, undefined, [
      {
        type: 'doc',
        doc: { owner_id: 41, id: 9, ext: 'txt', title: '1.txt', url: 'https://docs.vk.ru/9' },
      },
    ]);
    await f.trace(id, 15000);
    expect(f.sends.map((m) => m.text)).toEqual(['КЕДР']);
    expect(f.complete.mock.calls.length).toBeGreaterThanOrEqual(3);
  } finally {
    await f.close();
  }
});
test.each(['empty', 'refused', 'rate_limit'] as const)('нет повторов при %s', async (kind) => {
  const f = await fixture();
  try {
    f.complete.mockResolvedValue(
      kind === 'rate_limit'
        ? { kind: 'error', code: kind, message: 'x' }
        : { kind, usage: answer.usage },
    );
    await f.trace(f.submit(mention + ' что нового?', 41), 10000);
    expect(f.complete).toHaveBeenCalledOnce();
    expect(f.sends[0]?.text).toBe(noticeTemplate(kind));
  } finally {
    await f.close();
  }
});
test('без продвижения прекращает работу, отдаёт только законченную фразу', async () => {
  const f = await fixture(options);
  try {
    f.complete.mockResolvedValue({ kind: 'incomplete', text: 'Начало. Остат', usage });
    await f.trace(f.submit(mention + ' как дела?', 41), 10000);
    expect(f.complete).toHaveBeenCalledTimes(2);
    expect(f.sends[0]?.text).toContain('Начало.');
    expect(f.sends[0]?.text).not.toContain('Остат');
  } finally {
    await f.close();
  }
});
test.each([
  'empty',
  'refused',
  'incomplete',
  'tools_not_supported',
  'queue_full',
  'step_limit',
  'deadline_exceeded',
  'attempt_limit',
  'rate_limit',
  'llm_wait_timeout',
  'llm_provider_paused',
  'missing_system_prompt',
  'static_budget_too_small',
] as const)('уведомление %s в личке и группе при прямой просьбе', (kind) => {
  for (const group of [true, false]) {
    const route = {
      kind: group ? ('mention' as const) : ('direct_message' as const),
      mode: 'normal' as const,
      isGroupChat: group,
    };
    expect(publicationDecision(route, { enabled: true, responseMode: 'normal' }, { kind })).toEqual(
      { kind: 'notice', template: kind },
    );
    expect(
      publicationDecision(
        { ...route, mode: 'active' },
        { enabled: true, responseMode: 'active' },
        { kind },
      ),
    ).toEqual(
      ['queue_full', 'missing_system_prompt'].includes(kind)
        ? { kind: 'silence' }
        : { kind: 'notice', template: kind },
    );
  }
});

test.each(['empty', 'clue', 'failure'] as const)(
  'ограниченное чтение после явного выбора, поиск %s',
  async (mode) => {
    const policy = responseRecovery({
      question: 'Что за игра за 40 минут?',
      remaining: () => 80000,
      outputLimit: 4096,
      inputLimit: 20000,
      sources: async () => ['history_period'],
      read: async () => {
        if (mode === 'failure') throw Error();
        return {
          source: 'последние 40 минут',
          lines: mode === 'empty' ? [] : ['Вчера играли с маяками.'],
          more: false,
        };
      },
    });
    const choice = await policy.next(
      { outcome: { kind: 'empty' }, usage },
      {
        system: 'ответь',
        messages: [{ role: 'user', text: 'вопрос' }],
        maxOutputTokens: 4096,
        sessionId: 'test',
      },
      new AbortController().signal,
      true,
    );
    if (!choice || !('request' in choice)) throw Error('not offered');
    const next = await policy.next(
      { outcome: { kind: 'tools_not_supported' }, usage },
      choice.request,
      new AbortController().signal,
      true,
      period.calls,
    );
    if (mode === 'clue') {
      expect(next && 'request' in next && next.request.messages[0]?.text).toContain(
        'играли с маяками',
      );
      return;
    }
    expect(next).toMatchObject({
      finish: {
        kind: 'complete',
        text: expect.stringContaining(mode === 'failure' ? 'Не смог прочитать' : '40 минут'),
      },
    });
  },
);
test('источник отозван в ходе второго вызова, ответ по нему не отправлен', async () => {
  const f = await fixture(options);
  try {
    const a = f.submit('Играли в Тайное созвездие', 42);
    await f.journaled(a);
    f.complete
      .mockImplementationOnce(spent)
      .mockResolvedValueOnce(period)
      .mockImplementationOnce(async () => {
        f.db
          .prepare(
            "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES ('t',?,?,'vk:42','hide',0)",
          )
          .run(chat, f.scope.generation);
        f.db
          .prepare(
            "INSERT INTO personal_hidden_messages SELECT id,'t',1 FROM messages WHERE chat_id=? AND platform_message_id=?",
          )
          .run(chat, String(a));
        return { ...answer, text: 'Тайное созвездие' };
      });
    await f.trace(f.submit(mention + ' Какая игра за последние 40 минут?', 41), 10000);
    expect(f.complete).toHaveBeenCalledTimes(3);
    expect(f.sends.map((m) => m.text).join('')).not.toContain('Тайное созвездие');
  } finally {
    await f.close();
  }
});
test('после пустого выхода без подтверждения провайдера в личке остаётся тот же вопрос', async () => {
  const f = await fixture(options);
  try {
    f.submit('/персонаж', 41, undefined, 41);
    await until(() =>
      expect(f.sends.some((m) => m.peer_id === 41 && m.text.includes('Текущий персонаж'))).toBe(
        true,
      ),
    );
    f.complete.mockImplementationOnce(spent);
    await f.trace(f.submit('Сколько пирогов?', 41, undefined, 41), 10000, 41);
    expect(f.complete).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(f.complete.mock.calls[1]![0].messages)).toContain('Сколько пирогов?');
    expect(f.sends.at(-1)?.text).toBe(answer.text);
  } finally {
    await f.close();
  }
});

test('срок в вопросе и даже слово «подробно» не открывают историю при обрыве', async () => {
  const f = await fixture(options);
  try {
    f.complete.mockImplementationOnce(spent).mockResolvedValueOnce(answer);
    const tr = await f.trace(
      f.submit(mention + ' Объясни подробно, как приготовить ужин за последние 40 минут?', 41),
      12000,
    );
    expect(tr.payload.tools.some((t) => t.name === 'history_period')).toBe(false);
    expect(f.complete).toHaveBeenCalledTimes(2);
    for (const [request] of f.complete.mock.calls) {
      expect(estimateRequestInput(request) + request.maxOutputTokens).toBe(32768);
    }
    expect(f.sends.at(-1)?.text).toBe(answer.text);
  } finally {
    await f.close();
  }
});

test.each([
  { source: 'read_document' },
  { source: 'history_period', minutes: -1 },
  { source: 'history_period', minutes: 1, chatId: 'other' },
])('восстановление отклоняет чужую схему или параметры %o', async (args) => {
  const f = await fixture(options);
  try {
    f.complete.mockImplementationOnce(spent).mockResolvedValueOnce(choose(args));
    const tr = await f.trace(f.submit(mention + ' А что было?', 41), 10000);
    expect(
      tr.payload.tools.some((t) => t.name === 'history_period' || t.name === 'read_document'),
    ).toBe(false);
    expect(f.complete).toHaveBeenCalledTimes(2);
  } finally {
    await f.close();
  }
});
