import { test, expect } from 'vitest';
import { recallCases, recallSummary, type RecallResult } from '../src/evals/discussion-recall';
import { runDialogue } from '../src/evals/runner';

test('30 новых разговоров без карточки и цитаты, отдельная проверка маршрута', async () => {
  const rows: RecallResult[] = [];
  for (const { scene, key } of recallCases) {
    expect(scene.topic).toBe('none');
    expect(scene.input.replyToMessageId).toBeUndefined();
    let first: string[] | undefined;
    const result = await runDialogue(scene, {
      client: {
        async complete(request) {
          const data = JSON.parse(request.messages[0]!.text!);
          first ??= [...(data.topicEvidence?.statements ?? []), ...(data.history ?? [])].map(
            (r) => r.text,
          );
          return { kind: 'complete', text: 'Проверка доставки.', usage: { input: 0, output: 0 } };
        },
      },
    });
    rows.push({
      id: scene.id,
      full: key.sources.every((s) => first?.includes(s)),
      mixed: first?.some((t) => t.startsWith('Кафе «')) ?? false,
      run: result.dialogue,
    });
  }
  const summary = recallSummary(rows);
  expect(summary).toMatchObject({
    total: 30,
    delivered: 30,
    wrongRecipient: 0,
    correct: 0,
    full: 0,
  });
  const one = rows[0]!;
  const bad = { ...one, correct: true, run: { ...one.run!, recipient: 'other' as const } };
  expect(recallSummary([bad])).toMatchObject({ total: 30, wrongRecipient: 1, correct: 0 });
  expect(recallSummary([])).toMatchObject({ total: 30, correct: 0 });
}, 180000);
