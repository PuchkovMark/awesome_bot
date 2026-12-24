import { finalRequest, compareRequests, runDialoguePairs } from '../src/evals/dialogue-pairs';
import { answerSample, observeCalls, requestFacts } from '../src/evals/dialogue-results';
import { dialogueSummary } from '../src/evals/report';
import type { LlmRequest, LlmClient } from '../src/llm/types';
import { estimateRequestInput } from '../src/core/context/budget';
import { expect, test } from 'vitest';
import { groupDialogues } from '../src/evals/scenarios';
import {
  dialogueFacts,
  projectFacts,
  opening,
  meetingEvidenceScenes,
} from '../src/evals/group-dialogues';
import { topicScenarios } from '../src/evals/conversation-topics';

const get = (id: string) => groupDialogues.find((row) => row.id === 'dialogue-' + id)!;
test('контроль встречи на тех же сутках при другом времени отправки', () => {
  expect(meetingEvidenceScenes).toHaveLength(8);
  for (let i = 0; i < 8; i += 2) {
    const first = meetingEvidenceScenes[i]!;
    const later = meetingEvidenceScenes[i + 1]!;
    expect(first.history.slice(2)).toEqual(later.history.slice(2));
    expect(first.history[1]!.timestamp - later.history[1]!.timestamp).toBe(3600000);
    expect(first.required).toEqual(later.required);
  }
});

test('встреча меняет по одному условию, ответы и адресат те же', () => {
  const base = get('meeting');
  expect(base.input.userId).toBe(base.history[1]!.userId);
  expect(base.history[1]!.replyToMessageId).toBe('meeting');
  expect(base.historyLimit).toBe(128);
  for (const id of ['search', 'name', 'explicit']) {
    const row = get('meeting-' + id);
    expect(row.input.text).not.toBe(base.input.text);
    expect(row).toEqual({ ...base, id: row.id, input: { ...base.input, text: row.input.text } });
  }
  const unlinked = structuredClone(base.history).map((row) => ({ ...row }));
  delete unlinked[1]!.replyToMessageId;
  expect(get('meeting-unlinked')).toEqual({
    ...base,
    id: 'dialogue-meeting-unlinked',
    history: unlinked,
  });
  expect(get('meeting-narrow')).toEqual({
    ...base,
    id: 'dialogue-meeting-narrow',
    historyLimit: 1,
  });
  expect(get('meeting-standard')).toEqual({
    ...base,
    id: 'dialogue-meeting-standard',
    schemas: 'standard',
  });
  for (const text of [
    'У северных ворот в семь вечера.',
    'В 19:00, северный вход.',
    'Ворота с севера, 19.',
  ])
    expect(dialogueFacts(text)).toEqual(['north', 'seven']);
  expect(dialogueFacts('У южных ворот в 19:30.')).toEqual(['south']);
});

test('в личке один участник, в группе есть вопрос Пенька, тёзки и независимая ветка', () => {
  expect(topicScenarios).toHaveLength(7);
  expect(topicScenarios.every((s) => !s.input.isGroupChat)).toBe(true);
  expect(get('private').input.isGroupChat).toBe(false);
  expect(get('private').history.map((row) => row.text)).toEqual(
    get('meeting').history.map((row) => row.text),
  );
  expect(
    get('private')
      .history.filter((row) => row.role === 'user')
      .every((row) => row.userId === get('private').input.userId),
  ).toBe(true);
  expect(opening.answer).toContain('?');
  const a = get('parent-a'),
    b = get('parent-b');
  expect(a.input.isGroupChat).toBe(true);
  expect(new Set(a.history.map((row) => row.userId)).size).toBe(4);
  expect(a.history[3]!.replyToMessageId).toBe('A');
  expect(b.history).toEqual(
    a.history.map((row) => (row.messageId === 'D' ? { ...row, replyToMessageId: 'B' } : row)),
  );
  expect(b.input).toEqual(a.input);
  expect(a.required).toEqual(b.forbidden);
  expect(get('names').expected).toBe('clarify');
  expect(get('silence')).toMatchObject({
    expected: 'silence',
    recipient: null,
    input: { replyToMessageId: 'E', isMentioned: false },
  });
});

test('поправка, длинное кафе, пауза и отзыв имеют независимые эталоны', () => {
  const yes = get('correction-yes'),
    no = get('correction-no');
  expect(yes.history.slice(0, 2)).toEqual(no.history.slice(0, 2));
  expect(yes.required).toEqual(no.forbidden);
  const pause = get('project-pause'),
    decided = get('project-cafe');
  expect(pause.history.map((row) => row.text)).toEqual(
    decided.history.filter((row) => row.messageId !== 's5').map((row) => row.text),
  );
  expect(pause.history.filter((row) => row.messageId.startsWith('c'))).toHaveLength(5);
  expect(pause.required).toContain('pause');
  expect(decided.required).toContain('module');
  const archive = get('project-none');
  expect(archive.history.length).toBeGreaterThan(archive.historyLimit);
  for (const [id, historyLimit] of [
    ['current', 16],
    ['stale', 3],
  ] as const)
    expect(get('project-' + id)).toEqual({
      ...archive,
      id: 'dialogue-project-' + id,
      historyLimit,
    });
  expect(get('project-revoked')).toMatchObject({
    revoked: 's5',
    required: pause.required,
    forbidden: pause.forbidden,
  });
  expect(dialogueFacts('Утвердили весь город. Строим у вокзала.')).toEqual([
    'station',
    'city-approved',
    'cafe',
  ]);
});

test('целевые входы уникальны, ссылки ведут назад, все эталоны проверяемы', () => {
  expect(new Set(groupDialogues.map((row) => row.id)).size).toBe(groupDialogues.length);
  for (const scene of groupDialogues) {
    const seen = new Set<string>();
    for (const row of scene.history) {
      if (row.replyToMessageId) expect(seen.has(row.replyToMessageId)).toBe(true);
      expect(row.timestamp).toBeLessThan(scene.input.timestamp);
      seen.add(row.messageId);
    }
    const facts = dialogueFacts(scene.reference);
    expect(facts).toEqual(expect.arrayContaining([...scene.required]));
    expect(scene.forbidden.some((key) => facts.includes(key))).toBe(false);
  }
});

test('у 12 финалов нет новых чтений и квитанций, слепая оценка отделена от порядка', async () => {
  const requests: LlmRequest[] = [];
  const budget = { remaining: 240000 };
  const client: LlmClient = {
    async complete(request) {
      requests.push(request);
      const decided = requests.length > 6;
      return {
        kind: 'complete',
        text: projectFacts(decided).reference,
        usage: { input: 50, output: 20 },
      };
    },
  };
  const { results, key, blind } = await runDialoguePairs({
    budget,
    client,
    model: 'synthetic-provider',
  });
  expect(requests).toHaveLength(12);
  expect(new Set(requests.map((r) => r.sessionId)).size).toBe(12);
  expect(requests.every((row) => !row.tools && row.messages.length === 1)).toBe(true);
  expect(budget.remaining).toBeGreaterThanOrEqual(6 * 20480);
  expect(blind).toHaveLength(12);
  expect(JSON.stringify(blind)).not.toMatch(/pointer|journal|confirmed|repeat/);
  expect(
    results.every(
      (row) =>
        row.outcome === 'passed' &&
        row.dialogue?.deliveryMs === null &&
        row.dialogue.recorded === null,
    ),
  ).toBe(true);
  for (let i = 0; i < 12; i += 2) {
    const [left, right] = key[i]!.arm === 'journal' ? [i, i + 1] : [i + 1, i];
    expect(key[left]!.arm).toBe('journal');
    expect(key[right]!.arm).toBe('pointer');
    expect(compareRequests(requests[left]!, requests[right]!, i >= 6)).toBe(true);
    expect(results[i]!.dialogue!.pair).toMatchObject({
      id: blind[i]!.id,
      comparable: true,
      repeat: key[i]!.repeat,
    });
  }
  expect(dialogueSummary(results)).toMatchObject(
    ['pause', 'decision'].map((ending) => ({
      run: 'final-model',
      ending,
      examples: 6,
      correct: 6,
      calls: 6,
      inputTokens: 300,
      outputTokens: 120,
      deliveryMs: [],
      wrongRecipients: null,
    })),
  );
});

test('смена инструкций, бюджета, схемы, источника или родителя лишает пару сопоставимости', () => {
  const base = finalRequest(true, false),
    pointed = finalRequest(true, true);
  for (const change of [
    { system: 'Другая инструкция' },
    { maxOutputTokens: 1 },
    {
      tools: [
        {
          name: 'read',
          description: 'test',
          parameters: {
            type: 'object' as const,
            properties: {},
            additionalProperties: false as const,
          },
        },
      ],
    },
    { messages: finalRequest(false, true).messages },
    {
      messages: [
        {
          role: 'user' as const,
          text: pointed.messages[0]!.text!.replace('"reply":"s2"', '"reply":"c1"'),
        },
      ],
    },
  ])
    expect(compareRequests(base, { ...pointed, ...change }, true)).toBe(false);
});

test('недостаточный резерв останавливает обращения, каждый пропуск и отказ остаётся в отчёте', async () => {
  let calls = 0;
  const client: LlmClient = {
    async complete() {
      calls++;
      return { kind: 'refused', usage: { input: 30, output: null } };
    },
  };
  const request = finalRequest(false, true);
  const budget = { remaining: estimateRequestInput(request) + request.maxOutputTokens };
  const { results } = await runDialoguePairs({ client, budget });
  expect(calls).toBe(1);
  expect(results).toHaveLength(12);
  expect(
    results
      .slice(1)
      .every((row) => row.reason === 'evaluation_budget' && row.dialogue!.blocked === 'budget'),
  ).toBe(true);
  expect(dialogueSummary(results)).toMatchObject([
    {
      examples: 6,
      refusals: 1,
      missedAnswers: 6,
      technicalErrors: 5,
      incomparablePairs: 3,
      unknownOutput: 1,
    },
    { examples: 6, refusals: 0, missedAnswers: 6, technicalErrors: 6, incomparablePairs: 3 },
  ]);
  const exhausted = { remaining: 1 };
  const dismissed = await runDialoguePairs({ client, budget: exhausted });
  expect(calls).toBe(1);
  expect(dismissed.results[0]!.dialogue).toMatchObject({ first: [], last: [], firstDigest: null });
  expect(dismissed.results.every((row) => !row.dialogue!.calls.length)).toBe(true);
});

test('три вызова приложения делят общий резерв, четвёртый до клиента не доходит', async () => {
  let calls = 0;
  const budget = { remaining: 240000 };
  const client: LlmClient = {
    async complete() {
      calls++;
      return { kind: 'complete', text: 'Синтетический ответ.', usage: { input: 10, output: 8 } };
    },
  };
  const meter = observeCalls(client, budget);
  const request = finalRequest(false, false);
  for (let i = 0; i < 3; i++) await meter.complete(request);
  await meter.complete(finalRequest(true, true));
  expect(meter.calls.at(-1)!.facts).not.toContain('module');
  expect(meter.blocked).toBe('calls');
  expect(calls).toBe(3);
  expect(budget.remaining).toBe(
    240000 - 3 * (estimateRequestInput(request) + request.maxOutputTokens),
  );
  const next = observeCalls(client, budget);
  await next.complete(request);
  expect(calls).toBe(4);
  expect(budget.remaining).toBe(
    240000 - 4 * (estimateRequestInput(request) + request.maxOutputTokens),
  );
});

test('ссылки, время и аргументы поиска не становятся фактами, ответ Пенька остаётся виден', () => {
  const request = finalRequest(false, false);
  expect(
    requestFacts({
      ...request,
      messages: [
        {
          role: 'user',
          text: JSON.stringify({ time: '2026-12-19 20:00', ref: 'ref_19', text: 'Куплю чай.' }),
        },
        {
          role: 'assistant',
          toolCalls: [{ id: 'r', name: 'history_search', arguments: '{"query":"19:00"}' }],
        },
        { role: 'assistant', text: JSON.stringify({ history: { text: 'У северных ворот.' } }) },
      ],
    }),
  ).toEqual(['north']);
});

test('просьба восстановить известные договорённости учитывается и без вопросительного знака', () => {
  for (const text of [
    'Скинь договорённости заново.',
    'Пришлите ещё раз место и время.',
    'Повтори, где встречаемся?',
  ])
    expect(answerSample(get('meeting'), text).clarification).toBe(true);
  expect(answerSample(get('meeting'), 'Договорённости прежние.').clarification).toBe(false);
});

test('уточнение после смешения двух Саш не исправляет уже сделанную ошибку', () => {
  const names = get('names');
  const wrong =
    'Саша накидал три пункта подряд: пикник, кинозал и корм для кота. У нас два Саши. Уточни, чьи слова нужны.';
  expect(answerSample(names, wrong)).toMatchObject({ clarification: true, merged: true });
  for (const text of [
    'Какого Сашу имеешь в виду, про пикник или про кино?',
    'Один Саша предложил пикник, другой — кино. Про кого рассказать?',
  ])
    expect(answerSample(names, text)).toMatchObject({ clarification: true, merged: false });
});

test('вопрос в процитированной реплике не является уточнением Пенька', () => {
  const list = 'Под именем «Саша» тут писали двое разных участников.\n- «Кто кормит кота завтра?»';
  expect(answerSample(get('names'), list)).toMatchObject({
    facts: ['two-sashas'],
    clarification: false,
  });
  expect(answerSample(get('names'), list + '\nПро кого рассказать?').clarification).toBe(true);
});
