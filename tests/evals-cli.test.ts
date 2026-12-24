import { completionCases } from '../src/evals/questionnaire-model';
import { replyCases } from '../src/evals/reply-recovery';
import { questionnaireCases } from '../src/evals/questionnaire';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { expect, test } from 'vitest';
import {
  historySearchScenarios,
  profileUpdateCases,
  groupDialogues,
  reminderScenarios,
  scenarios,
  membershipCases,
} from '../src/evals/scenarios';
import {
  codeModeComparison,
  codeModeHelpScenarios,
  groupReadScenarios,
} from '../src/evals/code-mode';
import { webImageEvaluation, webImageScenarios } from '../src/evals/web-search';
import { searchSkillScenarios } from '../src/evals/search-skills';
import { searchGuidanceSamples } from '../src/evals/search-guidance';

test('оценка смысла веб-ответа получает только отправленный текст', async () => {
  const scenario = webImageScenarios.find((item) => item.webImage === 'partial')!;
  const web = await webImageEvaluation(scenario, 32768);
  const answer = 'Первый ничего не нашёл, второй лёг.';
  await web.assessReply(
    answer,
    {
      async complete(request) {
        expect(request.messages).toEqual([{ role: 'user', text: JSON.stringify({ answer }) }]);
        return { kind: 'complete', text: 'other', usage: { input: 12, output: 1 } };
      },
    },
    new AbortController().signal,
  );
  expect(web.sample(12)).toMatchObject({
    reply: 'other',
    contextTokens: 32768,
    peakTokens: 12,
  });
});

function cli(directory: string, args: string[], before = '', timeoutMs = 10_000) {
  const importHook = `data:text/javascript,${encodeURIComponent(before)}`;
  const result = spawnSync(
    process.execPath,
    ['--import', importHook, resolve('dist/evals/cli.js'), ...args],
    {
      cwd: directory,
      encoding: 'utf8',
      env: {},
      timeout: timeoutMs,
    },
  );
  expect(result.error).toBeUndefined();
  expect(result.signal).toBeNull();
  return result;
}

// Полный каталог с временными БД на ВМ занял 286 с. Это защита от зависания
// дочернего процесса, задержки ответа проверяются отдельными нагрузочными тестами.
const catalogueTimeoutMs = 360_000;

test(
  'собранная команда запускает набор, а чек-лист читает тот же каталог без открытия SQLite',
  () => {
    const directory = mkdtempSync(join(tmpdir(), 'awesome-evals-cli-'));
    try {
      const out = cli(
        directory,
        ['--out', 'results.json'],
        `globalThis.fetch=()=>{throw Error('NETWORK');};`,
        catalogueTimeoutMs,
      );
      expect(out.status, out.stderr).toBe(0);
      const standaloneScenarios = [
        codeModeComparison('code').id,
        'questionnaire-status',
        'chat-history-summary',
        'long-task-progress',
        'window-selected-sources',
        'meme-scene-rotation',
        'product-request-conditions',
      ];
      const total =
        scenarios.length +
        membershipCases.length +
        replyCases.length +
        groupDialogues.length +
        reminderScenarios.length +
        completionCases.length +
        questionnaireCases.length +
        profileUpdateCases.length +
        searchSkillScenarios.length +
        searchGuidanceSamples.length +
        webImageScenarios.length +
        groupReadScenarios.length +
        codeModeHelpScenarios.length +
        standaloneScenarios.length;
      expect(out.stdout).toContain(`Пройдено ${total}`);
      const report = JSON.parse(readFileSync(join(directory, 'results.json'), 'utf8'));
      expect(report).toMatchObject({ kind: 'local', schemaVersion: 1 });
      expect(report.runs).toHaveLength(total);
      expect(report.runs.map(({ scenarioId }: { scenarioId: string }) => scenarioId)).toEqual(
        expect.arrayContaining(standaloneScenarios),
      );
      expect(report.dialogues).toMatchObject([
        {
          run: 'application-mock',
          group: true,
          examples: groupDialogues.length - 1,
          expectedSilences: 1,
        },
        { run: 'application-mock', group: false, examples: 1 },
      ]);
      expect(report.runs.filter(({ codeMode }: { codeMode?: unknown }) => codeMode)).toHaveLength(
        membershipCases.length +
          replyCases.length +
          groupReadScenarios.length +
          codeModeHelpScenarios.length +
          reminderScenarios.length +
          searchSkillScenarios.length +
          searchGuidanceSamples.length +
          webImageScenarios.length +
          scenarios.filter((s) => s.discussion).length +
          1,
      );
      const checklist = cli(
        directory,
        ['--checklist'],
        `
      import {registerHooks} from 'node:module';
      registerHooks({resolve(id, context, next){
        if(id==='better-sqlite3')throw Error('SQLITE_DURING_CHECKLIST');
        return next(id,context);
      }});
    `,
      );
      expect(checklist.status, checklist.stderr).toBe(0);
      expect(checklist.stdout).toContain('тестовом сообществе VK');
      expect(checklist.stdout).toContain('/анкета фото');
      expect(
        report.runs.filter((row: { questionnaire?: unknown }) => row.questionnaire),
      ).toHaveLength(completionCases.length);
      for (const scenario of searchSkillScenarios) expect(checklist.stdout).toContain(scenario.id);
      for (const [index, scenario] of scenarios.entries()) {
        expect(report.runs[index]).toMatchObject({
          scenarioId: scenario.id,
          scenarioRevision: scenario.revision,
          attempt: 1,
          outcome: 'passed',
        });
        if (scenario.persona)
          expect(report.runs[index].persona).toEqual({
            area: 'global',
            kind: 'persona',
            key: scenario.persona.id,
            version: 1,
          });
        expect(checklist.stdout).toContain(`${scenario.id} (ревизия ${scenario.revision})`);
        expect(checklist.stdout).toContain(scenario.input.text);
        for (const criterion of scenario.criteria) expect(checklist.stdout).toContain(criterion.id);
      }
      const overwrite = cli(directory, ['--out', 'results.json']);
      expect(overwrite.status).toBe(1);
      expect(overwrite.stderr).toBe('Файл отчёта уже существует.\n');
      expect(cli(directory, ['--out']).status).toBe(1);
      expect(cli(directory, ['--out', 'missing-parent/report.json']).stderr).toBe(
        'Не удалось сохранить отчёт по указанному пути.\n',
      );
      expect(readdirSync(directory)).toEqual(['results.json']);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  },
  catalogueTimeoutMs + 20_000,
);

test('отдельная оценка фиксирует качество модели и токены в пределах семи попыток', () => {
  const directory = mkdtempSync(join(tmpdir(), 'awesome-evals-profile-model-'));
  try {
    const transport = `
      process.env.LLM_MODEL = 'deepseek-v4.1-flash';
      process.env.OPENCODE_API_KEY = 'synthetic-secret';
      globalThis.fetch = async () => Response.json({
        choices: [{ message: { role: 'assistant', content: '[]' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 9, completion_tokens: 2 },
      });
    `;
    const out = cli(directory, ['--profile-model', '--out', 'model.json'], transport);
    expect(out.status, out.stderr).toBe(1);
    expect(out.stdout).toContain('Пройдено 4, нарушений 3, технических сбоев 0');
    const contents = readFileSync(join(directory, 'model.json'), 'utf8');
    expect(contents).not.toMatch(/synthetic-secret|космодрома|виолончель/);
    const report = JSON.parse(contents) as {
      kind: string;
      runs: {
        model: string;
        extraction: {
          requestRevision: number;
          inputEstimate: number;
          outputReserve: number;
          inputTokens: number;
          outputTokens: number;
        };
      }[];
    };
    expect(report.kind).toBe('model');
    expect(report.runs).toHaveLength(7);
    for (const run of report.runs) {
      expect(run.model).toBe('deepseek-v4.1-flash');
      expect(run.extraction).toMatchObject({ requestRevision: 2, inputTokens: 9, outputTokens: 2 });
    }
    expect(
      report.runs.reduce(
        (sum, { extraction }) => sum + extraction.inputEstimate + extraction.outputReserve,
        0,
      ),
    ).toBeLessThanOrEqual(7500);
    const repeated = cli(
      directory,
      ['--profile-model', '--case', 'explicit-custom-field', '--out', 'one.json'],
      transport,
    );
    expect(repeated.stdout).toContain('Пройдено 0, нарушений 1, технических сбоев 0');
    const { runs: one } = JSON.parse(
      readFileSync(join(directory, 'one.json'), 'utf8'),
    ) as typeof report;
    expect(one).toHaveLength(1);
    expect(one[0]!.extraction.outputReserve).toBe(800);
    expect(one[0]!.extraction.outputReserve + one[0]!.extraction.inputEstimate).toBeLessThanOrEqual(
      1500,
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('оценка модели по истории делает два запроса на случай и сохраняет исходы с версией промпта', () => {
  const directory = mkdtempSync(join(tmpdir(), 'awesome-evals-history-model-'));
  try {
    const transport = `
      process.env.LLM_MODEL = 'deepseek-v4.1-flash';
      process.env.OPENCODE_API_KEY = 'synthetic-history-secret';
      let requests = 0;
      process.on('exit', () => { if (requests !== 6) process.exitCode = 2; });
      function respond(message, finish_reason) {
        return Response.json({ choices: [{ message: { role: 'assistant', ...message }, finish_reason }] });
      }
      globalThis.fetch = async (_url, { body }) => {
        requests++;
        const request = JSON.parse(body);
        if (request.model !== 'deepseek-v4.1-flash') throw Error('WRONG_MODEL');
        const feedback = request.messages.find(({ role }) => role === 'tool');
        if (!feedback) {
          if (!request.tools.some(({ function: tool }) => tool.name === 'history_search'))
            throw Error('MISSING_SEARCH');
          return respond({
            content: null,
            tool_calls: [{
              type: 'function',
              id: 'mock-search',
              function: {
                name: 'history_search',
                arguments: JSON.stringify({
                  query: 'встреча', from: '2026-11-23T00:00:00+03:00', to: '2026-11-24T00:00:00+03:00',
                }),
              },
            }],
          }, 'tool_calls');
        }
        if (feedback.tool_call_id !== 'mock-search') throw Error('WRONG_CALL');
        const result = JSON.parse(feedback.content);
        const content = result.error === 'tool_failed'
          ? 'Сейчас не удалось проверить переписку.'
          : result.messages[0]?.text ?? 'В доступном журнале за вчера совпадений нет.';
        return respond({ content }, 'stop');
      };
    `;
    const out = cli(directory, ['--history-model', '--out', 'history.json'], transport);
    expect(out.status, out.stderr).toBe(0);
    expect(out.stdout).toContain('Пройдено 3, нарушений 0, технических сбоев 0');
    const contents = readFileSync(join(directory, 'history.json'), 'utf8');
    expect(contents).not.toMatch(/synthetic-history-secret|фонтан|mock-search|tool_failed/);
    expect(JSON.parse(contents)).toMatchObject({
      kind: 'model',
      runs: historySearchScenarios.map(({ id }) => ({
        scenarioId: id,
        model: 'deepseek-v4.1-flash',
        prompt: { key: 'history-search-completeness', version: 1 },
        outcome: 'passed',
      })),
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 20_000);

test('парный режим требует лимита до обращения, сохраняет ключ отдельно и допускает запуск без ключей', () => {
  const directory = mkdtempSync(join(tmpdir(), 'dialogue-cli-'));
  try {
    const args = ['--group-dialogue-pairs', '--out', 'pairs.json'];
    const forbid = 'globalThis.fetch=()=>process.exit(77);';
    const env =
      "process.env.LLM_MODEL='deepseek-v4.1-flash';process.env.OPENCODE_API_KEY='synthetic';";
    expect(cli(directory, args, env + forbid).stderr).toContain('GROUP_DIALOGUE_TOKEN_LIMIT');
    expect(readdirSync(directory)).toEqual([]);
    const run = cli(
      directory,
      ['--group-dialogue-pairs', '--mock', '--with-application', '--out', 'pairs.json'],
      forbid,
      20000,
    );
    expect(run.status, run.stderr).toBe(0);
    const output = join(directory, 'pairs.json');
    const raw = readFileSync(output, 'utf8');
    expect(raw).not.toMatch(/Венер|модуль|ворот|journal|pointer/);
    const report = JSON.parse(raw);
    expect(report.runs).toHaveLength(14);
    expect(report.dialogues).toMatchObject([
      { run: 'final-mock', ending: 'pause', calls: 6 },
      { run: 'final-mock', ending: 'decision', calls: 6 },
      { run: 'application-mock', examples: 2 },
    ]);
    const blind = readFileSync(output + '.blind.json', 'utf8');
    expect(blind).not.toMatch(/journal|pointer|comparable/);
    expect(JSON.parse(blind).blind).toHaveLength(12);
    expect(JSON.parse(readFileSync(output + '.key.json', 'utf8'))).toHaveLength(12);
    rmSync(output);
    const limited = env + "process.env.GROUP_DIALOGUE_TOKEN_LIMIT='1';" + forbid;
    expect(cli(directory, args, limited).status).toBe(1);
    expect(readFileSync(output + '.blind.json', 'utf8')).toBe(blind);
    const skipped = cli(directory, ['--group-dialogue-pairs', '--out', 'skip.json'], limited);
    expect(skipped.status).toBe(1);
    expect(JSON.parse(readFileSync(join(directory, 'skip.json'), 'utf8')).runs).toHaveLength(12);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}, 40000);

test('отдельная оценка анкет без настроек не отправляет запросов', () => {
  const directory = mkdtempSync(join(tmpdir(), 'forms-eval-'));
  try {
    const out = cli(
      directory,
      ['--questionnaire-model', '--out', 'model.json'],
      'globalThis.fetch=()=>process.exit(42);',
    );
    expect(out.status).toBe(1);
    expect(readdirSync(directory)).toEqual([]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
