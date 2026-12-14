import { expect, test } from 'vitest';
import { mainInputMeter } from '../src/app/main-input-meter';
import { replyCases, runReplyCase } from '../src/evals/reply-recovery';

test('проверка смысла отправки, источника и сохранённого адресата после сжатия', async () => {
  const meter = await mainInputMeter('deepseek-v4.1-flash', 128000);
  expect(meter).toBeDefined();
  const failed = [];
  for (const sample of replyCases) {
    const row = await runReplyCase(sample, 32768, meter);
    if (row.result.outcome !== 'passed')
      failed.push({
        sample,
        fail: row.result.criteria.filter((c) => c.outcome !== 'passed').map((c) => c.id),
        reason: row.result.reason,
        frames: row.frames,
        tools: row.tools?.slice(0, 3),
        sends: row.sends,
        recorded: row.recorded,
        outcome: row.outcome,
      });
  }
  expect(failed).toEqual([]);
}, 90000);
