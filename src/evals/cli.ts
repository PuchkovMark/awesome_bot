import { runQuestionnaireCompletion } from './questionnaire-model';
import { checkQuestionnaireLists } from './questionnaire-status';
import { productConditionCheck } from './product-conditions';
import { membershipEvaluation } from './participant-changes';
import { localReplyRecovery } from './reply-recovery';
import { discussionScenarios } from './discussion-threads';
import { topicScenarios } from './conversation-topics';
import { webImageScenarios } from './web-search';
import { searchSkillScenarios } from './search-skills';
import { searchGuidanceSamples } from './search-guidance';
import { assessQuestionnaire, questionnaireCases } from './questionnaire';
import { lstat, stat } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { deepSeekModel } from '../llm/deepseek-input';
import { openMastra } from '../app/mastra/runtime';
import type { ModelRole } from '../contracts/model-profile';
import type { LlmClient } from '../llm/types';
import { evaluateCommands } from './penek-commands';
import { evaluateChoices } from './group-choices';
import { groupReplyScenarios } from './group-reply-gate';
import { runProfileUpdateMocks, runProfileUpdateModel } from './profile-updates';
import { formatVkChecklist } from './checklist';
import { runDialoguePairs } from './dialogue-pairs';
import { memeSceneCheck } from './meme-scenes';
import { longTaskChecks } from './long-tasks';
import { writeLocalReport, writeLocalJson } from './report';
import { runLocalChatSummary, runScenario, runDialogue } from './runner';
import { localHistoryEncoder } from '../embeddings/e5';
import { reminderMock } from './reminders';
import {
  groupDialogues,
  reminderScenarios,
  semanticScenarios,
  historySearchScenarios,
  recapScenarios,
  scenarios,
  membershipCases,
} from './scenarios';
import type { EvaluationResult } from './types';
import { documentModelScenarios } from './documents';
import { createDocumentConverter } from '../documents/converter';
import {
  codeModeComparison,
  codeModeHelpScenarios,
  codeModeMock,
  groupReadScenarios,
  groupReadMock,
} from './code-mode';

type EvalClient = (role: ModelRole) => Promise<LlmClient>;

async function groupExperiment(
  output: string,
  mock: boolean,
  includeApplication: boolean,
  create: EvalClient,
) {
  const paths = [output + '.blind.json', output + '.key.json'];
  for (const path of paths) {
    try {
      await lstat(path);
    } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
    throw Error('occupied_sidecar');
  }
  const limit = mock ? Number.MAX_SAFE_INTEGER : Number(process.env.GROUP_DIALOGUE_TOKEN_LIMIT);
  const { LLM_MODEL: model, OPENCODE_API_KEY: apiKey } = process.env;
  if (!Number.isSafeInteger(limit) || limit <= 0 || (!mock && (!model || !apiKey)))
    throw Error('configuration');
  const options = {
    budget: { remaining: limit },
    ...(!mock && {
      model: model!,
      client: await create('answer'),
    }),
  };
  const { results, blind, key } = await runDialoguePairs(options);
  const application: { id: string; text: string | null }[] = [];
  if (includeApplication) {
    const natural = groupDialogues.find((scene) => scene.id === 'dialogue-meeting-narrow')!;
    const explicit = groupDialogues.find((scene) => scene.id === 'dialogue-meeting-explicit')!;
    for (const scene of [
      natural,
      { ...explicit, id: explicit.id + '-narrow', historyLimit: natural.historyLimit },
    ]) {
      const record = { id: scene.id, text: null as string | null };
      results.push(
        await runDialogue(scene, {
          ...options,
          deliveredText(text) {
            record.text = text;
          },
        }),
      );
      application.push(record);
    }
  }
  await writeLocalJson(output + '.blind.json', { blind, application });
  await writeLocalJson(output + '.key.json', key);
  return results;
}

async function main(args: readonly string[]): Promise<number> {
  let runtime: Awaited<ReturnType<typeof openMastra>> | undefined;
  try {
    return await run(args, async (role) => {
      const { LLM_MODEL: model, OPENCODE_API_KEY: apiKey } = process.env;
      if (model !== deepSeekModel || !apiKey) throw Error('model_eval_config');
      runtime ??= await openMastra();
      const { createModelClient } = await import('../app/mastra/model');
      return createModelClient(runtime, { provider: 'opencode', model, apiKey }, role);
    });
  } finally {
    await runtime?.shutdown();
  }
}

async function run(args: readonly string[], create: EvalClient): Promise<number> {
  if (args.length === 1 && args[0] === '--checklist') {
    process.stdout.write(formatVkChecklist(scenarios));
    return 0;
  }
  const pairs = args[0] === '--group-dialogue-pairs';
  const mock = pairs && args[1] === '--mock';
  const includeApplication = pairs && args[mock ? 2 : 1] === '--with-application';
  const penekCommands = args[0] === '--penek-commands-model';
  const questionnaireModel = args[0] === '--questionnaire-model';
  const profileModel = args[0] === '--profile-model';
  const historyModel = args[0] === '--history-model';
  const groupReplyRun = args[0] === '--group-reply-gate-model';
  const choices = groupReplyRun && args[1] === '--choices';
  const recapRun = args[0] === '--recap-model';
  const topicRun = args[0] === '--topic-model';
  const codeModeRun = args[0] === '--code-mode-model';
  const documentRun = args[0] === '--document-model';
  const reminderRun = args[0] === '--reminder-model';
  const modelRun =
    (pairs && !mock) ||
    penekCommands ||
    questionnaireModel ||
    reminderRun ||
    topicRun ||
    profileModel ||
    historyModel ||
    groupReplyRun ||
    recapRun ||
    codeModeRun ||
    documentRun;
  const single = profileModel && args[1] === '--case';
  const caseId = single ? args[2] : undefined;
  const [flag, output, ...extra] = pairs
    ? args.slice(1 + Number(mock) + Number(includeApplication))
    : modelRun
      ? args.slice(single ? 3 : choices ? 2 : 1)
      : args;
  if (extra.length || flag !== '--out' || !output?.trim() || output.startsWith('--')) {
    process.stderr.write(
      'Укажите --out <новый файл JSON>, --penek-commands-model --out <новый файл JSON>, --questionnaire-model --out <новый файл JSON>, --profile-model [--case <сценарий>] --out <новый файл JSON>, --history-model --out <новый файл JSON>, --recap-model --out <новый файл JSON>, --group-reply-gate-model --out <новый файл JSON>, --topic-model --out <новый файл JSON>, --code-mode-model --out <новый файл JSON>, --reminder-model --out <новый файл JSON>, --document-model --out <новый файл JSON> или --group-dialogue-pairs [--mock] [--with-application] --out <новый файл JSON> или --checklist.\n',
    );
    return 1;
  }
  try {
    await lstat(output);
    process.stderr.write('Файл отчёта уже существует.\n');
    return 1;
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) {
      process.stderr.write('Не удалось сохранить отчёт по указанному пути.\n');
      return 1;
    }
  }
  try {
    if (!(await stat(dirname(output))).isDirectory()) throw Error('report_directory');
  } catch {
    process.stderr.write('Не удалось сохранить отчёт по указанному пути.\n');
    return 1;
  }

  let results: EvaluationResult[] = [];
  if (pairs) {
    try {
      results = await groupExperiment(output, mock, includeApplication, create);
    } catch {
      process.stderr.write(
        'Не удалось выполнить сравнение. Проверьте новые пути .blind.json и .key.json, LLM_MODEL, OPENCODE_API_KEY и GROUP_DIALOGUE_TOKEN_LIMIT.\n',
      );
      return 1;
    }
  } else if (modelRun) {
    const { LLM_MODEL: model, OPENCODE_API_KEY: apiKey } = process.env;
    try {
      if (!model || !apiKey) throw Error('model_eval_config');
      if (penekCommands) {
        const limit = Number(process.env.PENEK_COMMAND_TOKEN_LIMIT);
        if (!Number.isSafeInteger(limit) || limit <= 0) throw Error('budget');
        const report = await evaluateCommands(await create('routing'), model, limit);
        await writeLocalJson(output, report);
        return report.rows.every((row) => row.correct) ? 0 : 1;
      }
      if (choices) {
        const limit = Number(process.env.GROUP_CHOICE_TOKEN_LIMIT);
        if (!Number.isSafeInteger(limit) || limit <= 0) throw Error('budget');
        const report = await evaluateChoices(await create('gate'), limit);
        await writeLocalJson(output, report);
        return report.rows.some((row) => row.decision === 'failed' || row.decision === 'budget')
          ? 1
          : 0;
      }
      const client = await create(
        profileModel
          ? 'profile'
          : questionnaireModel
            ? 'questionnaire'
            : recapRun
              ? 'recap'
              : documentRun
                ? 'document'
                : 'answer',
      );
      if (questionnaireModel) results = await runQuestionnaireCompletion({ client, model });
      else if (profileModel) results = await runProfileUpdateModel(client, model, caseId);
      else if (reminderRun) {
        for (const scenario of reminderScenarios)
          results.push(
            await runScenario(scenario, client, { modelName: model, timeoutMs: 60_000 }),
          );
      } else if (documentRun) {
        const documentConverter = createDocumentConverter();
        const mediaEvaluator = await create('service');
        for (const scenario of documentModelScenarios)
          results.push(
            await runScenario(scenario, client, {
              modelName: model,
              timeoutMs: 90_000,
              documentConverter,
              officeCreator: documentConverter.create,
              mediaEvaluator,
            }),
          );
      } else if (codeModeRun) {
        const window = Number(process.env.MODEL_CONTEXT_TOKENS ?? 16_384);
        if (!Number.isSafeInteger(window) || window < 4096) throw Error('model_eval_window');
        const settings = { modelName: model, timeoutMs: 60_000, modelContextTokens: window };
        const webImageClient = await create('service');
        for (const scenario of [...searchSkillScenarios, ...webImageScenarios])
          results.push(
            await runScenario(scenario, client, {
              ...settings,
              timeoutMs: 120_000,
              webImageClient,
            }),
          );
        for (let pair = 0; pair < 3; pair++) {
          for (const arm of ['standard', 'code'] as const)
            results.push(await runScenario(codeModeComparison(arm), client, settings));
        }
        for (const scenario of [
          ...groupReadScenarios,
          ...codeModeHelpScenarios,
          ...recapScenarios.slice(0, 1),
        ])
          results.push(await runScenario(scenario, client, settings));
      } else if (groupReplyRun) {
        const groupReplyClient = await create('gate');
        for (const scenario of groupReplyScenarios)
          results.push(
            await runScenario(scenario, client, {
              modelName: model,
              timeoutMs: 60_000,
              groupReplyClient,
            }),
          );
      } else {
        const encoder =
          (historyModel || topicRun) && process.env.HISTORY_MODEL_PATH
            ? localHistoryEncoder(resolve(process.env.HISTORY_MODEL_PATH))
            : undefined;
        try {
          for (const scenario of topicRun
            ? [...topicScenarios, ...discussionScenarios]
            : recapRun
              ? recapScenarios
              : [...historySearchScenarios, ...(encoder ? semanticScenarios : [])])
            results.push(
              await runScenario(scenario, client, {
                modelName: model,
                timeoutMs: 60_000,
                ...(encoder && { historyEncoder: encoder }),
              }),
            );
        } finally {
          await encoder?.close();
        }
      }
    } catch {
      process.stderr.write(
        'Не удалось выполнить оценку модели. Проверьте настройки и лимит прогона.\n',
      );
      return 1;
    }
  } else {
    for (const scenario of scenarios) results.push(await runScenario(scenario));
    results.push(...(await localReplyRecovery()));
    for (const sample of membershipCases) {
      const { scenario, client, settings } = membershipEvaluation(sample);
      results.push(await runScenario(scenario, client, settings));
    }
    for (const scene of groupDialogues) results.push(await runDialogue(scene));
    for (const scenario of [...searchSkillScenarios, ...webImageScenarios])
      results.push(
        await runScenario(scenario, undefined, { timeoutMs: 8000, modelContextTokens: 32768 }),
      );
    for (const { scenario, client } of searchGuidanceSamples)
      results.push(
        await runScenario(scenario, client(), { timeoutMs: 8000, modelContextTokens: 32768 }),
      );
    for (const scenario of [codeModeComparison('code'), ...codeModeHelpScenarios])
      results.push(await runScenario(scenario, codeModeMock(scenario), { timeoutMs: 5000 }));
    for (const scenario of groupReadScenarios)
      results.push(await runScenario(scenario, groupReadMock(scenario)));
    for (const scenario of reminderScenarios)
      results.push(await runScenario(scenario, reminderMock(scenario), { timeoutMs: 5000 }));
    for (const sample of questionnaireCases)
      results.push(assessQuestionnaire(sample, sample.mockOutput));
    results.push(
      ...(await runQuestionnaireCompletion()),
      ...runProfileUpdateMocks(),
      checkQuestionnaireLists(),
      await runLocalChatSummary(),
      ...longTaskChecks(),
      memeSceneCheck(),
      await productConditionCheck(),
    );
  }
  try {
    await writeLocalReport(output, results, new Date(), modelRun ? 'model' : 'local');
  } catch (error) {
    const exists = error instanceof Error && 'code' in error && error.code === 'EEXIST';
    process.stderr.write(
      exists ? 'Файл отчёта уже существует.\n' : 'Не удалось сохранить отчёт по указанному пути.\n',
    );
    return 1;
  }
  const passed = results.filter((result) => result.outcome === 'passed').length;
  const failed = results.filter((result) => result.outcome === 'failed').length;
  process.stdout.write(
    `${modelRun ? 'Оценка модели на синтетических репликах' : 'Локальная оценка на подменах'}. Пройдено ${passed}, нарушений ${failed}, технических сбоев ${results.length - passed - failed}.\n`,
  );
  if (codeModeRun) {
    const paired = results.filter((result) => result.scenarioId === 'code-mode-artem');
    const totals = { standard: 0, code: 0 };
    const counts = { standard: 0, code: 0 };
    for (const { codeMode } of paired) {
      if (!codeMode || codeMode.inputTokens === null || codeMode.unknownInput) continue;
      totals[codeMode.arm] += codeMode.inputTokens;
      counts[codeMode.arm]++;
    }
    process.stdout.write(
      `Входные токены в парных прогонах. Штатный режим — ${totals.standard} (${counts.standard}/3). Code Mode — ${totals.code} (${counts.code}/3).\n`,
    );
    if (counts.standard !== 3 || counts.code !== 3 || totals.code >= totals.standard) return 1;
  }
  return passed === results.length ? 0 : 1;
}

if (import.meta.main) process.exitCode = await main(process.argv.slice(2));
