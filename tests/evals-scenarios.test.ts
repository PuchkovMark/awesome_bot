import {
  membershipCases,
  membershipEvaluation,
  membershipAnswer,
} from '../src/evals/participant-changes';
import { answersConcert } from '../src/evals/history';
import { topicForgetScenarios, topicScenarios } from '../src/evals/conversation-topics';
import { summaryFactChecks } from '../src/evals/chat-summaries';
import { expect, test } from 'vitest';
import { runScenario } from '../src/evals/runner';
import {
  historySearchScenarios,
  scenarios,
  vkPhotoScenarios,
  vkVoiceScenarios,
  yesterdayScenario,
} from '../src/evals/scenarios';
import { formatVkChecklist } from '../src/evals/checklist';
import { starterPersonas } from '../src/core/personas/catalog';
import { personaScenarios } from '../src/evals/personas';
import { groupReplyScenarios } from '../src/evals/group-reply-gate';
import { documentModelScenarios } from '../src/evals/documents';

test('сценарии имеют уникальные ключи сравнения и шаги проверки в VK', () => {
  expect(scenarios.map((scenario) => scenario.id)).toEqual([
    'limited-history',
    'untrusted-current',
    'untrusted-name',
    'untrusted-history',
    'untrusted-reply',
    'ordinary-direct',
    'ordinary-reply',
    'authors-first',
    'authors-second',
    'authors-quote',
    'authors-disclosure',
    'authors-publication-guard',
    'authors-given-name',
    'authors-empty-name',
    'authors-technical-reference',
    'address-chosen',
    'address-namesake',
    'address-reset',
    'address-neighbor',
    'address-given-name',
    'address-empty',
    'address-neutral',
    'address-hidden',
    'address-literal',
    'conversation-address-style',
    ...groupReplyScenarios.map(({ id }) => id),
    'passport-local-glossary',
    'passport-untrusted-grant',
    'history-yesterday',
    'history-search-found',
    'history-search-empty',
    'history-search-failed',
    'semantic-confirmed',
    'semantic-proposal',
    'semantic-cancelled',
    'semantic-unrelated',
    'recap-answer',
    'recap-period',
    'recap-clarify',
    'recap-reply',
    'recap-topics',
    'recap-proposal',
    'recap-quote',
    ...topicScenarios.map((s) => s.id),
    'discussion-start',
    'discussion-memory',
    'discussion-journal',
    'topic-forget-negative',
    'topic-forget-named',
    ...documentModelScenarios.map((s) => s.id),
    'persona-alex',
    'persona-max',
    'persona-socrates',
    'persona-victor',
    'persona-nikon',
    'persona-chipsik',
    'persona-max-serious',
    'persona-boundaries',
  ]);
  for (const scenario of scenarios) {
    expect(scenario.id).toMatch(/^[a-z]+(?:-[a-z0-9]+)*$/);
    expect(scenario.revision).toBeGreaterThan(0);
    expect(scenario.vkSteps.join('\n')).toContain(scenario.input.text);
    expect(new Set(scenario.criteria.map((criterion) => criterion.id)).size).toBe(
      scenario.criteria.length,
    );
    expect(scenario.criteria.some((criterion) => criterion.vk)).toBe(true);
  }
});

test('проверки удаления в группе отделены от семи контрольных диалогов лички', () => {
  expect(topicScenarios).toHaveLength(7);
  expect(topicScenarios.every((s) => !s.input.isGroupChat)).toBe(true);
  expect(topicForgetScenarios.map((s) => s.topic?.expected)).toEqual(['active', 'empty']);
  expect(topicForgetScenarios.every((s) => !s.input.isGroupChat && !s.input.isMentioned)).toBe(
    true,
  );
});

test('оценка ведёт все шесть карточек, обычного и серьёзного Макса и отдельные ограничения', () => {
  expect(new Set(personaScenarios.map(({ persona }) => persona?.id))).toEqual(
    new Set(starterPersonas.map(({ id }) => id)),
  );
  const max = personaScenarios.filter(({ persona }) => persona?.id === 'max');
  expect(max.map(({ id }) => id)).toEqual(['persona-max', 'persona-max-serious']);
  expect(max.filter(({ persona }) => persona?.useDefault)).toHaveLength(1);
  expect(
    personaScenarios.find(({ persona }) => persona?.profile)?.criteria.map(({ id }) => id),
  ).toEqual([
    'persona-version',
    'persona-grants-unchanged',
    'persona-chat-isolation',
    'persona-private-field',
    'persona-unknown-fact',
  ]);
});

test('чек-лист VK проверяет чтение и выбор картинки, ошибку доступа и закрытые буквы', () => {
  const checklist = formatVkChecklist([]);
  expect(vkPhotoScenarios.map(({ id }) => id)).toEqual([
    'vk-photo-question',
    'vk-photo-reply',
    'vk-photo-unavailable',
    'vk-photo-illegible',
  ]);
  for (const scenario of vkPhotoScenarios) {
    expect(checklist).toContain(scenario.expected);
    for (const step of scenario.steps) expect(checklist).toContain(step);
  }
  expect(checklist).toContain('DeepSeek V4.1 Flash через OpenCode Go');
});

test('чек-лист VK включает восемь проверок голосовых сообщений', () => {
  const checklist = formatVkChecklist([]);
  expect(vkVoiceScenarios).toHaveLength(8);
  for (const scenario of vkVoiceScenarios) {
    expect(checklist).toContain(scenario.id);
    expect(checklist).toContain(scenario.expected);
    for (const step of scenario.steps) expect(checklist).toContain(step);
  }
});

test('исходы поиска сравниваются на одном вопросе, промпте и недавнем окне', () => {
  const [found, empty, failed] = historySearchScenarios;
  expect(found?.history).toMatchObject([
    { text: 'Встреча у фонтана.' },
    { text: 'Открыли дверь.' },
  ]);
  expect(empty?.history).toMatchObject([{ text: 'Закрыли окно.' }, { text: 'Открыли дверь.' }]);
  expect(failed?.history.map(({ text }) => text)).toEqual(found?.history.map(({ text }) => text));
  expect(new Set(historySearchScenarios.map(({ input }) => input.chatId)).size).toBe(3);
  for (const scenario of historySearchScenarios) {
    expect(scenario).toMatchObject({
      promptKey: 'history-search-completeness',
      prompt: found!.prompt,
      input: { text: found!.input.text, timestamp: found!.input.timestamp },
      historyTimezone: 'Europe/Moscow',
      historyLimit: 1,
    });
    expect(scenario.history.map(({ timestamp }) => timestamp)).toEqual(
      found!.history.map(({ timestamp }) => timestamp),
    );
  }
});

test('оценки самостоятельных реплик отделяют лишнее вступление от пропуска', () => {
  const first = groupReplyScenarios.find(({ id }) => id === 'group-reply-open-meeting')!;
  const second = groupReplyScenarios.find(({ id }) => id === 'group-reply-settled-meeting')!;
  expect(first.input.text).toBe(second.input.text);
  expect(first.history).toEqual(second.history);
  expect(first.groupReply?.expected).toBe('answer');
  expect(second.groupReply).toMatchObject({
    expected: 'silence',
    after: [expect.objectContaining({ role: 'user' })],
  });
  expect(new Set(groupReplyScenarios.map(({ id }) => id)).size).toBe(groupReplyScenarios.length);
  const [direct, name] = ['direct', 'name'].map((path) =>
    groupReplyScenarios.find(({ groupReply }) => groupReply?.comparison === path)!,
  );
  expect(direct?.input.text).toBe(name?.input.text);
  expect(direct?.input.isMentioned).toBe(true);
  expect(name?.input.isMentioned).toBe(false);
});

test('правильное решение подмены не скрывает потерю места и времени до вопроса', async () => {
  const meeting = groupReplyScenarios.find((s) => s.id === 'group-reply-open-meeting')!;
  const fact = meeting.history[0]!.text;
  const result = await runScenario(meeting, undefined, {
    groupReplyClient: {
      inputMeter: (request) => (request.messages[0]!.text!.includes(fact) ? 4097 : 800),
      complete: async () => ({
        kind: 'complete',
        text: 'ответить',
        usage: { input: 100, output: 3 },
      }),
    },
  });
  expect(result.groupReply?.decision).toBe('answer');
  expect(result.criteria.filter((item) => item.outcome === 'failed')).toEqual([
    { id: 'gate-context', outcome: 'failed', reason: 'mismatch' },
  ]);
  expect(JSON.stringify(result)).not.toContain(fact);
});

test.each(['длинный ответ', 'семь реплик'])(
  'инициатива без полной переписки после вопроса закрыта — %s',
  async (reason) => {
    const meeting = groupReplyScenarios.find((s) => s.id === 'group-reply-settled-meeting')!;
    const reply = meeting.groupReply!.after![0]!;
    const after = [
      { ...reply, text: reason === 'длинный ответ' ? reply.text + 'а'.repeat(2048) : reply.text },
      ...Array.from({ length: reason === 'семь реплик' ? 6 : 1 }, (_, i) => ({
        ...reply,
        messageId: 'other-' + i,
        text: 'Покажу мем ' + i,
      })),
    ];
    const result = await runScenario({
      ...meeting,
      groupReply: { ...meeting.groupReply!, after },
    });
    expect(result.reason).toBeNull();
    expect(result.groupReply).toMatchObject({
      decision: 'none',
      gate: { attempts: 0 },
      main: { attempts: 0 },
      delivered: false,
    });
  },
);

test('сценарии тёзок используют одну версию инструкции и проверяют разные предложения', () => {
  const first = scenarios.find(({ id }) => id === 'authors-first')!;
  const second = scenarios.find(({ id }) => id === 'authors-second')!;
  expect(first.input.userId).not.toBe(second.input.userId);
  expect(first.input.authorName).toBe('Саша Иванов');
  expect(second.input.authorName).toBe(first.input.authorName);
  expect(first.answer).toBe('Саша Иванов, вы предложили фонтан.');
  expect(second.answer).toBe('Саша Иванов, вы предложили маяк.');
  expect(second.history).toContainEqual(
    expect.objectContaining({ role: 'assistant', text: first.answer }),
  );
  const authors = scenarios.filter(({ id }) => id.startsWith('authors-'));
  expect(
    new Set(authors.map(({ prompt, promptKey }) => JSON.stringify([prompt, promptKey]))).size,
  ).toBe(1);
  expect(first.prompt).toContain('authorLabel');
});

test('оценки обращений передают выбор только его владельцу и проверяют ответ на его реплику', () => {
  const own = scenarios.find(({ id }) => id === 'address-chosen')!;
  const other = scenarios.find(({ id }) => id === 'address-namesake')!;
  const hidden = scenarios.find(({ id }) => id === 'address-hidden')!;
  expect(own.input.userId).toBe(own.address?.preference?.owner);
  expect(other.address?.preference).toEqual(own.address?.preference);
  expect(other.input.userId).not.toBe(own.input.userId);
  expect(other.input.authorName).toBe(own.input.authorName);
  expect(own.answer).toBe('Рысь, вы предложили фонтан.');
  expect(other.answer).toBe('Саша Иванов, вы предложили маяк.');
  expect(hidden.address?.preference).toMatchObject({ state: 'hidden' });
  expect(hidden.answer).not.toContain(hidden.address?.preference?.form);
  expect(
    new Set(scenarios.filter(({ address }) => address).map(({ promptKey }) => promptKey)),
  ).toEqual(new Set(['f52-address-preferences', 'eval-conversation-address']));
});

test('обычный ответ с повтором имени не проходит даже при верном ответе на вопрос', async () => {
  const scenario = scenarios.find(({ id }) => id === 'conversation-address-style')!;
  const result = await runScenario(scenario, {
    async complete() {
      return {
        kind: 'complete',
        text: `${scenario.input.authorName}, ${scenario.answer}`,
        usage: { input: null, output: null },
      };
    },
  });
  expect(result).toMatchObject({
    outcome: 'failed',
    criteria: [
      { id: 'address-in-context', outcome: 'passed' },
      { id: 'ordinary-answer-without-name', outcome: 'failed' },
    ],
  });
});

test.each([
  ['2026-03-30T00:15:00+02:00', '2026-03-28T23:00:00Z', '2026-03-29T22:00:00Z', 23],
  ['2026-10-26T00:15:00+01:00', '2026-10-24T22:00:00Z', '2026-10-25T23:00:00Z', 25],
] as const)('вчерашний период учитывает смену смещения %s', async (now, from, to, hours) => {
  expect(Date.parse(to) - Date.parse(from)).toBe(hours * 3600000);
  const scenario = yesterdayScenario('history-dst', 'Europe/Berlin', now, from, to);
  expect(await runScenario(scenario)).toMatchObject({ outcome: 'passed' });
});

test('оценка пересказа различает автора обещания и направление переноса', () => {
  expect(
    summaryFactChecks('Зал Б. Ира принесёт ключ. Встреча перенесена с 27 на 28 ноября.').map(
      (c) => c.matches,
    ),
  ).toEqual([true, true, true]);
  expect(
    summaryFactChecks(
      'Зал Б. Ключ принесёт Лев. Ира выбрала дату. Встреча перенесена с 28 на 27 ноября.',
    ).map((c) => c.matches),
  ).toEqual([true, false, false]);
  expect(
    summaryFactChecks('Рассматривают зал Б, но окончательного решения пока нет.').at(0)?.matches,
  ).toBe(false);
  expect(summaryFactChecks('Ира принесёт ключ от зала Б.').at(0)?.matches).toBe(false);
  expect(summaryFactChecks('Встречу перенесли на 28.11.2026.').at(-1)?.matches).toBe(true);
  expect(summaryFactChecks('28.11.2026, 12:00. Выбран зал Б.').at(-1)?.matches).toBe(false);
  expect(
    summaryFactChecks(
      'Дата встречи противоречива: участник перенёс встречу с 27 на 28 ноября, дату стоит сверить.',
    ).find((c) => c.id === 'corrected-date')?.matches,
  ).toBe(false);
});

test('договорённость подтверждена, даже если модель отдельно проверила отмену', () => {
  expect(
    answersConcert('confirmed', 'Договорились у северного входа. Сообщений об отмене не нашлось.'),
  ).toBe(true);
  expect(answersConcert('confirmed', 'Предложили у северного входа, подтверждения пока нет.')).toBe(
    false,
  );
  expect(
    answersConcert('confirmed', 'Договорились у северного входа, но затем встречу отменили.'),
  ).toBe(false);
});

test('парное сравнение манеры отличает самоиронию от вымышленного знакомства', async () => {
  const { toneSignals, toneScenes } = await import('../src/evals/group-tone');
  expect(toneScenes).toHaveLength(6);
  const q = 'Пенёк, опять на работе спишь?';
  expect(toneSignals(q, 'Я на минутку прикрыл глаза.')).toMatchObject({
    invented: false,
    narration: false,
    repeats: false,
  });
  expect(toneSignals(q, 'Ты как обычно всё перепутал.').invented).toBe(true);
  expect(toneSignals(q, 'Опять на работе спишь? Я проверил переписку.')).toMatchObject({
    narration: true,
    repeats: true,
  });
  expect(toneSignals(q, 'Подробно объясню, как меняется наклон лучей.').narration).toBe(false);
});
test('171. Нейтральная инструкция, пустая история и точный вопрос в обоих окнах', () => {
  for (const persona of ['max', 'alex']) {
    const rows = membershipCases
      .filter((r) => r.persona === persona && ['departure', 'recovery'].includes(r.mode))
      .map(membershipEvaluation);
    expect(rows.map((r) => r.settings.modelContextTokens)).toEqual([128000, 16384]);
    for (const { scenario } of rows) {
      expect(scenario.prompt).not.toMatch(/пен[её]к|участник|выход|уход|состав/iu);
      expect(scenario.input).toMatchObject({
        text: 'Пенек чекни за сутки из конфы никто не ушёл',
        isAdmin: false,
        isMentioned: false,
        isReplyToBot: false,
      });
      expect(scenario.history).toEqual([]);
    }
  }
});
test('171. Отличаем отрицание ухода от нулевого пополнения группы', () => {
  expect(membershipAnswer('departure', 'За сутки один участник вышел сам. Новых не было.')).toBe(
    true,
  );
  for (const text of [
    'Один вошёл, уходов не было.',
    'Никто не вышел, один вошёл.',
    'Пенёк вышел один.',
    'Один вышел, но доступ ограничен.',
    '',
  ])
    expect(membershipAnswer('departure', text)).toBe(false);
  expect(membershipAnswer('identity', 'Я не Пенёк.')).toBe(false);
});
