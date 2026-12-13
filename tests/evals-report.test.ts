import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { writeLocalReport, dialogueSummary } from '../src/evals/report';
import { runScenario, runDialogue } from '../src/evals/runner';
import { scenarios, groupDialogues } from '../src/evals/scenarios';

test('отчёт сохраняет метаданные и каждый повтор, исходный файл защищён от перезаписи', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'awesome-eval-report-'));
  try {
    const output = join(directory, 'report.json');
    const result = await runScenario(scenarios[0]!, {
      async complete() {
        return { kind: 'error', code: 'network', message: 'PRIVATE_PROVIDER_TEXT' };
      },
    });
    const media = {
      draws: 0,
      imageCharges: 0,
      documentCharges: 0,
      conversions: 0,
      photo: false,
      contentMatches: false,
    };
    const source = {
      ...result,
      raw: 'PRIVATE_CONTEXT',
      media: { ...media, answer: 'PRIVATE_REPLY' },
      prompt: { ...result.prompt!, text: 'PRIVATE_PROMPT' },
      criteria: result.criteria.map((criterion) => ({
        ...criterion,
        details: 'PRIVATE_CRITERION',
      })),
    };
    const timestamp = new Date('2026-11-22T09:00:00+03:00');
    await writeLocalReport(output, [source, source], timestamp);
    const contents = await readFile(output, 'utf8');
    const record = { ...result, media, attempt: 1 };
    expect(JSON.parse(contents)).toEqual({
      schemaVersion: 1,
      generatedAt: '2026-11-22T06:00:00.000Z',
      kind: 'local',
      runs: [record, { ...record, attempt: 2 }],
    });
    expect(dialogueSummary(JSON.parse(contents).runs)).toEqual([]);
    expect(result.reason).toBe('network');
    expect(contents).not.toMatch(/PRIVATE_/);
    await expect(writeLocalReport(output, [])).rejects.toMatchObject({ code: 'EEXIST' });
    expect(await readFile(output, 'utf8')).toBe(contents);
    expect(await readdir(directory)).toEqual(['report.json']);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('сводка не смешивает модель и подмену, служебные поля ответа и запроса остаются за пределами JSON', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'dialogue-report-'));
  try {
    const output = join(directory, 'results.json');
    const row = await runDialogue(groupDialogues[0]!);
    const sample = {
      ...row.dialogue!,
      raw: 'PRIVATE_CONTEXT',
      calls: row.dialogue!.calls.map((call) => ({ ...call, details: 'PRIVATE_USAGE' })),
    };
    await writeLocalReport(output, [
      { ...row, dialogue: sample },
      { ...row, dialogue: { ...sample, run: 'application-model' } },
    ]);
    const report = await readFile(output, 'utf8');
    expect(report).not.toMatch(/PRIVATE_|ворот|Пенёк|Максим/);
    expect(JSON.parse(report).dialogues).toMatchObject([
      { run: 'application-mock', examples: 1, calls: 1, cost: null },
      { run: 'application-model', examples: 1, calls: 1, cost: null },
    ]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
