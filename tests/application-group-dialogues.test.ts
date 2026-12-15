import { dialogueSummary } from '../src/evals/report';
import type { LlmClient } from '../src/llm/types';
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
    const row = await runDialogue(scene, { client: reply(scene.reference) });
    expect(row.dialogue).toMatchObject({
      first: expect.arrayContaining(['north', 'seven']),
      recorded: true,
      publication: 'delivered',
      recipient: 'current',
    });
    expect(row.dialogue?.calls).toHaveLength(1);
    expect(row.outcome).toBe('passed');
  },
  20000,
);

test('доставленный неверный ответ не получает балл за полный вход', async () => {
  const row = await runDialogue(meetingEvidenceScenes[1]!, {
    client: reply('Южные ворота, в восемь вечера.'),
  });
  expect(row.dialogue?.first).toEqual(expect.arrayContaining(['north', 'seven']));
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
      first: ['north', 'seven'],
      last: ['north', 'seven'],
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
  let opened = false;
  const wrong = await runDialogue(get('meeting-narrow'), {
    client: {
      async complete(req, ...rest) {
        // Для проверки ошибки адресации намеренно открываем смену получателя.
        // Одно только чтение обсуждения эту схему больше не выдаёт.
        if (opened) return mistaken.complete(req, ...rest);
        expect(req.tools?.map((tool) => tool.name)).not.toContain('respond_to');
        opened = true;
        return {
          kind: 'tool_calls',
          text: null,
          usage: { input: 1, output: 1 },
          calls: [
            {
              name: 'find_tools',
              id: 'open_recipient',
              arguments: JSON.stringify({ query: 'respond_to' }),
            },
          ],
        };
      },
    },
  });
  expect(opened).toBe(true);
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
    first: ['north', 'seven'],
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
    dialogue: { first: ['north', 'seven'], last: ['north', 'seven'], recipient: 'current' },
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
      first: ['north', 'seven'],
      last: ['north', 'seven'],
      recorded: false,
    },
  });
  expect(stopped.dialogue!.calls).toHaveLength(3);
  expect(stopped.dialogue!.calls[0]!.schemas).toContain('run_code');
}, 20000);

test('для архивного диалога видны выданные схемы и отказ вызова вне списка', async () => {
  const row = await runDialogue({ ...get('project-none'), schemas: 'standard' });
  const sample = row.dialogue!;
  expect(sample.calls[0]!.schemas).not.toContain('run_code');
  expect(sample.tools).toEqual(['run_code']);
  expect(sample.toolOutcomes).toEqual(['denied']);
  expect(sample.first).toContain('venus');
  expect(sample.last).toEqual(sample.first);
}, 20000);

test.each(['project-none', 'project-stale', 'project-current', 'project-revoked'])(
  'сверка итога в первом и сокращённом запросах — %s',
  async (id) => {
    const requests: import('../src/llm/types').LlmRequest[] = [];
    const scene = get(id);
    const row = await runDialogue(scene, {
      client: {
        async complete(request) {
          requests.push(request);
          return requests.length === 1
            ? {
                kind: 'tool_calls',
                text: null,
                usage: { input: 1, output: 1 },
                calls: [
                  {
                    id: 't',
                    name: 'run_code',
                    arguments: JSON.stringify({
                      code: 'return await callTool("history_search",{query:"Венере"});',
                      finish: true,
                    }),
                  },
                ],
              }
            : { kind: 'complete', text: scene.reference, usage: { input: 1, output: 1 } };
        },
      },
    });
    expect(row.dialogue?.recipient).toBe('current');
    expect(requests).toHaveLength(2);
    for (const req of requests) {
      expect(req.system).toContain('Карточка может устареть');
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
