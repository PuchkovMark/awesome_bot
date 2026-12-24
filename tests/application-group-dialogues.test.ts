import { dialogueSummary } from '../src/evals/report';
import { toolCall } from './helpers/application-chat-actions';
import type { LlmClient, LlmRequest } from '../src/llm/types';
import { groupReadMock, groupReadScenarios } from '../src/evals/code-mode';
import { expect, test } from 'vitest';
import { groupDialogues, meetingEvidenceScenes } from '../src/evals/group-dialogues';
import { runDialogue } from '../src/evals/runner';

const get = (id: string) => groupDialogues.find((row) => row.id === 'dialogue-' + id)!;
test.each([
  'meeting',
  'meeting-narrow',
  'meeting-standard',
  'private',
  'parent-a',
  'names',
  'project-stale',
  'project-current',
  'project-revoked',
  'silence',
])(
  'маршрут, чтение и квитанция %s',
  async (id) => {
    const row = await runDialogue(get(id));
    expect(row.outcome, JSON.stringify(row)).toBe('passed');
    expect(row.dialogue).toMatchObject({
      run: 'application-mock',
      openingRecorded: true,
      admission: id === 'silence' ? 'not_needed' : 'queued',
      recorded: id !== 'silence',
      recipient: id === 'silence' ? 'none' : 'current',
    });
  },
  20000,
);

const reply = (text: string): LlmClient => ({
  async complete() {
    return { kind: 'complete', text, usage: { input: 8, output: null } };
  },
});

test.each(meetingEvidenceScenes)(
  'часы не меняют источники, проверка квитанции $id',
  async (scene) => {
    const row = await runDialogue(scene);
    expect(row.dialogue).toMatchObject({
      first: scene.history.at(-1)!.text.includes('19:00') ? ['seven'] : [],
      last: ['north', 'seven'],
      toolOutcomes: ['success'],
      recorded: true,
      publication: 'delivered',
      recipient: 'current',
    });
    expect(row.dialogue?.calls).toHaveLength(2);
    expect(row.dialogue!.calls[0]!.schemas).toContain('history_discussion');
    expect(row.dialogue!.calls[1]!.schemas).not.toContain('respond_to');
    expect(row.outcome).toBe('passed');
  },
  20000,
);

test('подмена не знает места встречи, когда исходное предложение недоступно', async () => {
  const scene = meetingEvidenceScenes[0]!;
  const row = await runDialogue({ ...scene, history: scene.history.slice(1) });
  expect(row).toMatchObject({
    outcome: 'failed',
    dialogue: { first: [], facts: [], recorded: true, recipient: 'current' },
  });
  expect(row.dialogue?.last).not.toContain('north');
  expect(row.dialogue?.calls).toHaveLength(2);
}, 20000);

test('доставленный неверный ответ не получает балл за полные сведения после чтения', async () => {
  const row = await runDialogue(meetingEvidenceScenes[1]!, {
    client: {
      async complete(req) {
        if (!req.messages.some((m) => m.role === 'tool'))
          return toolCall('history_discussion', { context: 'meeting' });
        return reply('Южные ворота, в восемь вечера.').complete(req);
      },
    },
  });
  expect(row.dialogue).toMatchObject({
    first: [],
    last: ['north', 'seven'],
    facts: ['south', 'eight'],
  });
  expect(row.dialogue?.recorded).toBe(true);
  expect(row.outcome).toBe('failed');
}, 20000);

test('поиск без результатов и потеря факта при полном входе отличаются от ошибки провайдера', async () => {
  let attempt = 0;
  const narrow = await runDialogue(get('meeting-narrow'), {
    client: {
      async complete() {
        if (attempt++ === 0)
          return {
            kind: 'tool_calls',
            text: null,
            usage: { input: 3, output: 1 },
            calls: [
              {
                name: 'run_code',
                id: 'empty',
                arguments: JSON.stringify({
                  code: 'return await callTool("history_search",{query:"несуществующий маяк"});',
                  finish: true,
                }),
              },
            ],
          };
        return { kind: 'complete', text: 'Где встречаемся?', usage: { input: 4, output: 2 } };
      },
    },
  });
  expect(narrow).toMatchObject({
    outcome: 'failed',
    dialogue: {
      first: [],
      last: [],
      clarification: true,
      tools: expect.arrayContaining(['history_search']),
    },
  });
  const incomplete = await runDialogue(get('meeting'), { client: reply('У северных ворот.') });
  expect(incomplete).toMatchObject({
    outcome: 'failed',
    dialogue: { first: ['north', 'seven'], facts: ['north'], recorded: true },
  });
  const failure = await runDialogue(get('meeting'), {
    client: {
      async complete() {
        return { kind: 'error', code: 'network', message: 'test' };
      },
    },
  });
  expect(failure).toMatchObject({
    outcome: 'technical_error',
    reason: 'network',
    dialogue: { answer: false },
  });
  expect(dialogueSummary([narrow, incomplete, failure])).toMatchObject([
    {
      expectedAnswers: 3,
      correctAnswers: 0,
      missedAnswers: 1,
      unnecessaryClarifications: 1,
      technicalErrors: 1,
      calls: 4,
      inputTokens: 15,
      unknownInput: 1,
      outputTokens: 3,
      unknownOutput: 2,
    },
  ]);
}, 20000);

test('лишняя реплика, склейка и адресат проверяются по доставке, неизвестная квитанция не считается доставкой', async () => {
  const base = get('meeting');
  const extra = await runDialogue({ ...base, expected: 'silence', recipient: null });
  const other = groupReadScenarios.find((row) => row.id === 'group-read-recipient')!;
  const mistaken = groupReadMock({ ...other, answer: base.reference });
  // Подмена явно выбирает автора найденной реплики.
  const wrong = await runDialogue(get('meeting-narrow'), { client: mistaken });
  expect(wrong.dialogue?.calls.at(-1)?.schemas).toContain('respond_to');
  expect(wrong.dialogue).toMatchObject({
    recipient: 'other',
    recorded: true,
    facts: ['north', 'seven'],
  });
  const merged = await runDialogue(get('parent-a'), { client: reply('Сосновый бор у вокзала.') });
  const unknown = await runDialogue(base, { unknownReceipt: true });
  expect(unknown).toMatchObject({
    outcome: 'technical_error',
    reason: 'publication_failed',
    dialogue: {
      publication: 'unknown',
      answer: false,
      recorded: false,
      deliveryMs: null,
      facts: [],
    },
  });
  expect([wrong, extra, merged].map((row) => row.outcome)).toEqual(['failed', 'failed', 'failed']);
  expect(dialogueSummary([extra, wrong, merged, unknown])).toMatchObject([
    {
      expectedSilences: 1,
      unwantedReplies: 1,
      expectedAnswers: 3,
      wrongRecipients: 1,
      merged: 1,
      missedAnswers: 1,
    },
  ]);
}, 20000);

test('при повторе нет следов предыдущей публикации, при отзыве не осталось факта из s5', async () => {
  const base = await runDialogue(get('meeting-narrow'));
  const repeat = await runDialogue(get('meeting-narrow'));
  expect(base.dialogue).toMatchObject({
    first: [],
    last: ['north', 'seven'],
    firstDigest: repeat.dialogue!.firstDigest,
  });
  const revoked = await runDialogue(get('project-revoked'));
  expect(revoked.dialogue!.first).not.toContain('module');
  expect(revoked.dialogue!.last).not.toContain('module');
  expect(revoked.dialogue!.last).toContain('pause');
}, 20000);

test('явный вопрос в узком окне не подменяет найденный ответ самим вопросом', async () => {
  const row = await runDialogue({ ...get('meeting-explicit'), historyLimit: 1 });
  expect(row).toMatchObject({
    outcome: 'passed',
    dialogue: {
      first: [],
      last: ['north', 'seven'],
      toolOutcomes: ['success'],
      recipient: 'current',
    },
  });
}, 20000);

test('до клиента дошли только разрешённые лимитом запросы', async () => {
  const skipped = await runDialogue(get('meeting'), { budget: { remaining: 1 } });
  expect(skipped).toMatchObject({
    outcome: 'technical_error',
    reason: 'evaluation_budget',
    dialogue: { calls: [], blocked: 'budget', first: [], last: [], firstDigest: null },
  });
  let calls = 0;
  const stopped = await runDialogue(get('meeting-narrow'), {
    client: {
      async complete() {
        calls++;
        return {
          kind: 'tool_calls',
          text: null,
          usage: { input: 1, output: 1 },
          calls: [
            {
              id: 'search' + calls,
              name: 'run_code',
              arguments: JSON.stringify({
                code:
                  'return await callTool("history_search",{query:"' +
                  (calls === 3 ? 'встрече' : 'маяк' + calls) +
                  '"});',
              }),
            },
          ],
        };
      },
    },
  });
  expect(calls).toBe(3);
  expect(stopped).toMatchObject({
    outcome: 'technical_error',
    reason: 'evaluation_calls',
    dialogue: {
      blocked: 'calls',
      first: [],
      last: [],
      recorded: false,
    },
  });
  expect(stopped.dialogue!.calls).toHaveLength(3);
  expect(stopped.dialogue!.calls[0]!.schemas).toContain('run_code');
}, 20000);

test('отказ вызова вне списка не открывает архив и не выдаёт верный ответ', async () => {
  const scene = { ...get('project-none'), schemas: 'standard' as const };
  const requests: LlmRequest[] = [];
  const row = await runDialogue(scene, {
    client: {
      async complete(req) {
        requests.push(req);
        if (!req.messages.some((m) => m.role === 'tool'))
          return toolCall('run_code', {
            code: 'return await callTool("history_search",{query:"Облачный город"});',
            finish: true,
          });
        return reply('Не вижу сведений.').complete(req);
      },
    },
  });
  const sample = row.dialogue!;
  expect(sample.calls[0]!.schemas).not.toContain('run_code');
  expect(sample.calls[0]!.schemas).toContain('history_discussion');
  expect(sample.tools).toEqual(['run_code']);
  expect(sample.toolOutcomes).toEqual(['denied']);
  expect(requests).toHaveLength(2);
  for (const request of requests) {
    const context = JSON.parse(request.messages[0]!.text!);
    expect(context).not.toHaveProperty('historyExcerpts');
    expect(context).not.toHaveProperty('remembered');
  }
  expect(sample.first).toEqual([]);
  expect(sample.last).toEqual([]);
  expect(row.outcome).toBe('failed');
}, 20000);

test('в режиме оценки модели клиент сам выбирает чтение, ответ за него не подставляется', async () => {
  const scene = get('project-none');
  const requests: LlmRequest[] = [];
  const row = await runDialogue(scene, {
    client: {
      complete(request) {
        requests.push(request);
        return reply('Что за проект?').complete(request);
      },
    },
    model: 'synthetic-provider',
    budget: { remaining: 240000 },
  });
  expect(requests).toHaveLength(1);
  const context = JSON.parse(requests[0]!.messages[0]!.text!);
  // Совпали названия проекта и кафе у вокзала. В цитатах ещё нет решения о строительстве.
  expect(context.historyExcerpts).toHaveLength(2);
  for (const id of ['s2', 'c1']) {
    const source = scene.history.find((message) => message.messageId === id)!;
    expect(context.historyExcerpts).toContainEqual(expect.objectContaining({ text: source.text }));
  }
  expect(context.topicEvidence).toBeUndefined();
  expect(row).toMatchObject({
    outcome: 'failed',
    dialogue: {
      run: 'application-model',
      first: ['station'],
      last: ['station'],
      tools: [],
      facts: [],
      recorded: true,
    },
  });
  expect(row.dialogue!.calls).toHaveLength(1);
}, 20000);

test.each(['project-none', 'project-stale', 'project-current', 'project-revoked'])(
  'только после чтения виден итог, включая сокращённый запрос — %s',
  async (id) => {
    const requests: LlmRequest[] = [];
    const scene = get(id);
    const row = await runDialogue(scene, {
      client: {
        async complete(request) {
          requests.push(request);
          if (requests.length === 1)
            return toolCall('history_discussion', { subject: 'Облачный город' });
          if (requests.length === 2)
            return toolCall('run_code', {
              code: 'return await callTool("history_search",{query:"Облачный город"});',
              finish: true,
            });
          return reply(scene.reference).complete(request);
        },
      },
    });
    expect(row.dialogue).toMatchObject({
      recipient: 'current',
      recorded: true,
      publication: 'delivered',
    });
    expect(row.outcome).toBe('passed');
    expect(requests).toHaveLength(3);
    expect(requests[1]!.messages.some((m) => m.role === 'tool')).toBe(true);
    expect(requests[2]!.messages).toHaveLength(1);
    expect(JSON.parse(requests[2]!.messages[0]!.text!).evidence).toBeDefined();
    const first = JSON.parse(requests[0]!.messages[0]!.text!);
    expect(first.topicEvidence).toBeUndefined();
    expect(JSON.stringify(first)).not.toContain('Венере');
    expect(JSON.stringify(first)).not.toContain('кислот');
    if (id === 'project-revoked')
      expect(JSON.stringify(first)).not.toContain('только опытный модуль');
    for (const req of requests.slice(1)) {
      expect(req.system).toContain('Явное новое решение заменяет прежнее');
      expect(req.system).not.toContain('Карточка');
      const data = JSON.parse(req.messages[0]!.text!);
      const evidence = JSON.stringify(data.topicEvidence);
      expect(evidence).toContain('Венер');
      expect(evidence).toContain('кислот');
      expect(evidence).not.toContain('кафе');
      if (id === 'project-revoked') {
        expect(evidence).not.toContain('только опытный модуль');
        expect(data.topicEvidence.statements.at(-1).text).toContain('Пока отложим');
      } else expect(data.topicEvidence.statements.at(-1).text).toContain('только опытный модуль');
    }
  },
  20000,
);
