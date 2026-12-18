import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createAgentLoop } from '../src/core/agent-loop/service';
import { delegateDescription } from '../src/core/agent-loop/delegation';
import { writeLocalJson } from '../src/evals/report';
import { auxiliaryInputMeter } from '../src/app/auxiliary-input-meter';
import type { HelperWindow } from '../src/core/agent-loop/delegation-context';
import {
  delegateFeedback,
  delegationDetails,
  type DelegateResult,
  type Material,
} from '../src/core/agent-loop/delegation-result';
import { estimateRequestInput } from '../src/core/context/budget';
import { loadHy4Counter } from '../src/llm/hy4-input';
import { prepareRequest } from '../src/llm/validation';
import type { LlmRequest } from '../src/llm/types';
import { calculate } from '../src/tools/calculation';
import { answer } from './helpers/application-response-fixture';
import { call, calls, helperFixture, result, task } from './helpers/delegation-fixture';

const facts = [
  'Марк заказал 4 билета к 22.12.2026.',
  'Сначала цена за билет 100 руб.',
  'Лев против однодневного тарифа. Возврат обсуждается.',
  'Поправка. Новая цена за билет 125 руб.',
];
const padding = 'x0'.repeat(18_000);
const pages = facts.map((fact, i) => (i === 3 ? padding + ' ' + fact : fact + ' ' + padding));
const correction = {
  operation: 'multiply',
  left: { ref: 'read:p3', quote: '125 руб.', value: '125', unit: 'руб' },
  right: { ref: 'read:p0', quote: '4 билета', value: '4', unit: 'билета' },
} as const;
const schemas = ['read_document', 'calculate'].map((name) => ({
  name,
  description: name,
  access: 'read' as const,
  parameters: { type: 'object' as const },
}));
function exercise(profile: HelperWindow, early: boolean) {
  const opened: number[] = [];
  const sent: number[][] = [];
  const client = helperFixture({
    profile,
    unlimited: true,
    readers: (_, originals) => ({
      allowedTools: () => schemas,
      async read(request, _signal, fits) {
        const args = JSON.parse(request.arguments);
        let text;
        if (request.name === 'read_document') {
          const page = pages[args.page];
          if (!page) return;
          opened.push(args.page);
          text = page;
        } else {
          const computed = calculate(args, originals);
          if (!computed) return;
          text = JSON.stringify(computed);
        }
        if (!fits(text)) return 'limit';
        return { ref: 'read:' + request.id, text, messageIds: [17] };
      },
    }),
  });
  const counters = new Map<number, number>();
  const observations: string[] = [];
  client.attempt.mockImplementation(async (request, _ids, step, compacting) => {
    if (compacting) {
      const data: { materials: { ref: string; text: string }[] } = JSON.parse(
        request.messages[0]!.text!,
      );
      const indices = data.materials.map(({ ref }) => Number(ref.at(-1)));
      sent.push(indices);
      return {
        ...answer,
        text: JSON.stringify({
          evidence: data.materials.map(({ ref, text }) => ({
            ref,
            quote: facts.find((fact) => text.includes(fact)),
          })),
          question: 'Стоимость с учётом последнего изменения?',
        }),
      };
    }
    const index = counters.get(step.branch) ?? 0;
    counters.set(step.branch, index + 1);
    const actions = early
      ? [0, 1, 'compact', 2, 3, 'compact', 'calculate']
      : [0, 1, 2, 3, 'calculate'];
    const action = actions[index];
    if (typeof action === 'number')
      return calls(call('read_document', 'p' + action, { page: action }));
    if (action === 'compact') return calls(call('compact_context', 'reduce' + index, {}));
    const shown = JSON.stringify(request.messages);
    if (action === 'calculate') {
      observations.push(shown);
      if (!facts.every((fact) => shown.includes(fact))) return result('Потеряно основание', []);
      return calls(call('calculate', 'total', correction));
    }
    if (!shown.includes('500.00')) return result('Нужна сверка', []);
    return result(
      'Итого 500.00 руб. Вопрос о возврате открыт.',
      ['read:p0', 'read:p3', 'read:total'],
      {
        evidence: [{ ref: 'read:p3', quote: facts.at(-1) }],
        corrections: [facts.at(-1)],
      },
    );
  });
  return { client, opened, sent, observations };
}

/** Одинаковое задание и права. Путь выбирает сценарий, итог зависит от фактических чтений. */
async function answerDocument(client?: ReturnType<typeof exercise>['client']) {
  const results: DelegateResult[] = [];
  const originals = new Map<string, Material>();
  const requests: LlmRequest[] = [];
  const loop = createAgentLoop(
    {
      async complete(request) {
        const index = requests.length;
        requests.push(request);
        if (client && !index)
          return calls(...['a', 'b'].map((id) => task(id, ['read_document', 'calculate'], [])));
        if (!client && index < pages.length)
          return calls(call('read_document', 'p' + index, { page: index }));
        const seen = JSON.stringify(request.messages);
        if (!client && index === pages.length && facts.every((fact) => seen.includes(fact)))
          return calls(call('calculate', 'total', correction));
        const verified = seen.includes('500.00') && seen.includes('125 руб.');
        return { ...answer, text: verified ? 'Итого 500 руб.' : 'Не удалось сверить цену.' };
      },
    },
    {},
    undefined,
    undefined,
    {
      schemas: async () => [...schemas, delegateDescription],
      helperSteps: () => client?.attempt.mock.calls.length ?? 0,
      stepLimit: () => Infinity,
      current: () => true,
      beginBatch() {},
      trace: () => [],
      sourceIds: () => [17],
      labels: () => [],
      async execute(call) {
        if (call.name === 'delegate' && client) {
          const value = await client.execute(call);
          results.push(value);
          return delegateFeedback(call.id, value).text;
        }
        const args = JSON.parse(call.arguments);
        if (call.name === 'calculate') return JSON.stringify(calculate(args, originals));
        const item = { ref: 'read:' + call.id, text: pages[args.page]!, messageIds: [17] };
        originals.set(item.ref, item);
        return JSON.stringify(item);
      },
    },
  );
  const final = await loop.run({
    system: 'Проверь смету.',
    messages: [{ role: 'user', text: 'Посчитай итог с учётом поправки.' }],
    maxOutputTokens: 4096,
    sessionId: 'synthetic',
  });
  const helpers = client?.attempt.mock.calls.map(([request]) => request) ?? [];
  const receipts =
    client?.attempt.mock.settledResults.map((r) =>
      r.type === 'fulfilled' ? r.value : undefined,
    ) ?? [];
  expect(receipts).toHaveLength(helpers.length);
  expect(receipts.every((r) => r && 'usage' in r)).toBe(true);
  const attempts = [...requests, ...helpers];
  const stats = {
    parent: requests.length,
    helpers: helpers.length,
    elapsedMs: final.summary.durationMs,
    estimated: attempts.reduce((sum, r) => sum + estimateRequestInput(r), 0),
    reserved: attempts.reduce((sum, r) => sum + r.maxOutputTokens, 0),
    input:
      (final.summary.usage.input.knownTokens ?? 0) +
      receipts.reduce((sum, r) => sum + (r && 'usage' in r ? (r.usage.input ?? 0) : 0), 0),
    output:
      (final.summary.usage.output.knownTokens ?? 0) +
      receipts.reduce((sum, r) => sum + (r && 'usage' in r ? (r.usage.output ?? 0) : 0), 0),
  };
  expect(requests).toHaveLength(client ? 2 : 6);
  if (client) expect(JSON.stringify(requests)).not.toContain(padding);
  else expect(originals.size).toBe(4);
  return { final, results, stats };
}

test('более 128 тысяч токенов, две ветви с четырьмя чтениями, поправка меняет расчёт', async () => {
  const counter = await loadHy4Counter();
  expect(counter).toBeDefined();
  const request: LlmRequest = {
    system: 'Проверь смету.',
    messages: [{ role: 'user', text: pages.join('\n') }],
    sessionId: 'synthetic',
    maxOutputTokens: 65536,
  };
  const tokens = counter!(prepareRequest(request, 'hy4-flash').body);
  expect(tokens).toBeGreaterThan(128_000);
  const originals = new Map(
    pages.map((text, i) => ['read:p' + i, { ref: 'read:p' + i, text, messageIds: [17] }]),
  );
  expect(calculate(correction, originals)?.value).toBe('500.00');
  const direct = await answerDocument();
  expect(direct.final).toMatchObject({ kind: 'complete', text: 'Итого 500 руб.' });
  const report = [{ variant: 'direct', ...direct.stats, compactions: 0, checked: true }];
  const scenarios = [
    { profile: auxiliaryInputMeter('claude-haiku-5-5'), early: false },
    { profile: auxiliaryInputMeter('hy4-flash'), early: false },
    { profile: { ...auxiliaryInputMeter('hy4-flash'), maxInput: 125000 }, early: true },
  ];
  for (const { profile, early } of scenarios) {
    const { client, opened, sent, observations } = exercise(profile, early);
    const { results, final, stats } = await answerDocument(client);
    report.push({
      variant: early ? 'hy4-compact' : (profile.model ?? 'haiku'),
      ...stats,
      compactions: sent.length,
      checked: !!profile.model,
    });
    if (!profile.model) {
      // Контроль 198 с запасной оценкой Haiku останавливается на третьем чтении.
      expect(opened.sort()).toEqual([0, 0, 1, 1, 2, 2]);
      expect(results.map((r) => r.status)).toEqual(['limit', 'limit']);
      expect(final).toMatchObject({ kind: 'complete', text: 'Не удалось сверить цену.' });
      continue;
    }
    expect(opened.sort()).toEqual([0, 0, 1, 1, 2, 2, 3, 3]);
    expect(final).toMatchObject({ kind: 'complete', text: 'Итого 500 руб.' });
    expect(sent).toEqual(
      early
        ? [
            [0, 1],
            [0, 1],
            [2, 3],
            [2, 3],
          ]
        : [],
    );
    for (const [r] of client.attempt.mock.calls) {
      expect(estimateRequestInput(r)).toBeLessThanOrEqual(profile.maxInput ?? 64000);
      const calls = r.messages.flatMap((m) =>
        m.role === 'assistant' ? (m.toolCalls?.map((c) => c.id) ?? []) : [],
      );
      expect(r.messages.flatMap((m) => (m.role === 'tool' ? [m.callId] : []))).toEqual(calls);
    }
    for (const observed of observations) {
      expect(facts.every((fact) => observed.includes(fact))).toBe(true);
      if (early) {
        expect(observed).toContain('Стоимость с учётом последнего изменения?');
        expect(observed).toContain('completed');
        expect(observed).not.toContain(padding);
      }
    }
    for (const [index, response] of results.entries()) {
      expect(response.status).toBe('complete');
      expect(response.answer).toContain('500.00 руб.');
      const brief = delegateFeedback('id' + index, response);
      expect(brief.text).toContain('125 руб.');
      expect(brief.text).not.toContain(padding);
      const details = delegationDetails(() => true);
      details.save('id' + index, response);
      expect(
        details.read(JSON.parse(brief.text).details, 'read:p3', padding.length)?.text,
      ).toContain('125 руб.');
    }
    expect(opened).toHaveLength(8);
  }
  if (process.env.DELEGATION_HY4_LOCAL_RESULTS)
    await writeLocalJson(
      join(process.env.DELEGATION_HY4_LOCAL_RESULTS, 'long-document.json'),
      report,
    );
}, 30_000);
