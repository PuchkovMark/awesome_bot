import { expect, test } from 'vitest';
import { estimateRequestInput } from '../src/core/context/budget';
import { responseRecovery } from '../src/core/agent-loop/response-recovery';
import { noticeTemplate } from '../src/storage/notice-types';
import { publicationDecision } from '../src/core/message-router/publication';
import {
  answer,
  chat,
  fixture,
  mention,
  peer,
  until,
} from './helpers/application-response-fixture';
const usage = { input: 100, output: 4096 };
const spent = { kind: 'empty', usage } as const;
const options = { model: 'deepseek-v4.1-flash', modelContextTokens: 32768 };
test('запрос подробного ответа увеличивает резерв только в пределах окна и остатка', async () => {
  const f = await fixture(options);
  try {
    await f.trace(f.submit(mention + ' напиши подробный рассказ про май', 41), 10000);
    const req = f.complete.mock.calls[0]![0];
    expect(req.maxOutputTokens).toBeGreaterThan(4096);
    expect(estimateRequestInput(req) + req.maxOutputTokens).toBeLessThanOrEqual(32768);
    const policy = responseRecovery({
      question: 'подробно',
      remaining: () => 4321 + estimateRequestInput(req),
      outputLimit: 8192,
      inputLimit: 30000,
    });
    expect(policy.reserve({ ...req, maxOutputTokens: 4096 }).maxOutputTokens).toBe(4321);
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
    expect(tr.payload.summary).toMatchObject({
      attempts: 3,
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
        .mockResolvedValueOnce({ ...spent, ...(stop === 'length' && { finishReason: 'length' }) })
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
      const reads = f.complete.mock.calls.slice(1);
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
    f.complete.mockResolvedValueOnce(spent).mockImplementation(async (req) => ({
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
] as const)('уведомление %s в личке и группе, молчание при active', (kind) => {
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
    ).toEqual({ kind: 'silence' });
  }
});

test.each(['empty', 'clue', 'failure'] as const)(
  'остаётся время только на отправку, поиск %s',
  async (mode) => {
    const policy = responseRecovery({
      question: 'Что за игра за 40 минут?',
      remaining: () => 80000,
      outputLimit: 4096,
      inputLimit: 20000,
      read: async () => {
        if (mode === 'failure') throw Error();
        return {
          source: 'последние 40 минут',
          lines: mode === 'empty' ? [] : ['Вчера играли с маяками.'],
          more: false,
        };
      },
    });
    const next = await policy.next(
      { outcome: { kind: 'empty' }, usage },
      {
        system: 'ответь',
        messages: [{ role: 'user', text: 'вопрос' }],
        maxOutputTokens: 4096,
        sessionId: 'test',
      },
      new AbortController().signal,
      false,
    );
    expect(next).toMatchObject({
      finish: {
        kind: 'complete',
        text: expect.stringContaining(
          mode === 'failure'
            ? 'Не смог прочитать'
            : mode === 'empty'
              ? '40 минут'
              : 'играли с маяками',
        ),
      },
    });
  },
);
test('источник отозван в ходе второго вызова, ответ по нему не отправлен', async () => {
  const f = await fixture(options);
  try {
    const a = f.submit('Играли в Тайное созвездие', 42);
    await f.journaled(a);
    f.complete.mockResolvedValueOnce(spent).mockImplementationOnce(async () => {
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
    expect(f.complete).toHaveBeenCalledTimes(2);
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
    f.complete.mockResolvedValueOnce(spent);
    await f.trace(f.submit('Сколько пирогов?', 41, undefined, 41), 10000, 41);
    expect(f.complete).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(f.complete.mock.calls[1]![0].messages)).toContain('Сколько пирогов?');
    expect(f.sends.at(-1)?.text).toBe(answer.text);
  } finally {
    await f.close();
  }
});
