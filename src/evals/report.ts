import { link, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { DialogueSample, EvaluationResult, GroupReplyObservation } from './types';

function dialogueRun(row: DialogueSample) {
  return {
    ...(row.pair && {
      pair: {
        id: row.pair.id,
        ending: row.pair.ending,
        repeat: row.pair.repeat,
        comparable: row.pair.comparable,
      },
    }),
    run: row.run,
    group: row.group,
    expected: row.expected,
    admission: row.admission,
    openingRecorded: row.openingRecorded,
    first: row.first,
    last: row.last,
    firstDigest: row.firstDigest,
    tools: row.tools,
    toolOutcomes: row.toolOutcomes,
    publication: row.publication,
    recorded: row.recorded,
    recipient: row.recipient,
    deliveryMs: row.deliveryMs,
    answer: row.answer,
    notice: row.notice,
    facts: row.facts,
    clarification: row.clarification,
    merged: row.merged,
    blocked: row.blocked,
    cost: row.cost,
    calls: row.calls.map(
      ({ facts, schemas, outcome, error, input, output, latencyMs, reservation }) => ({
        facts,
        schemas,
        outcome,
        error,
        input,
        output,
        latencyMs,
        reservation,
      }),
    ),
  };
}

export function dialogueSummary(results: readonly EvaluationResult[]) {
  const rows = results.flatMap(({ dialogue, outcome }) =>
    dialogue ? [{ ...dialogue, outcome }] : [],
  );
  const groups = Map.groupBy(
    rows,
    (row) => row.run + (row.group ? '-group' : '-private') + (row.pair?.ending ?? ''),
  );
  return Array.from(groups.values(), (samples) => {
    const wanted = samples.filter((row) => row.expected !== 'silence');
    const silence = samples.filter((row) => row.expected === 'silence');
    const calls = samples.flatMap((row) => row.calls);
    const first = samples[0]!;
    const correct = (row: typeof first) => row.outcome === 'passed';
    return {
      ...(first.pair && {
        ending: first.pair.ending,
        incomparablePairs: new Set(
          samples.filter((row) => !row.pair?.comparable).map((row) => row.pair?.repeat),
        ).size,
      }),
      run: first.run,
      group: first.group,
      examples: samples.length,
      correct: samples.filter(correct).length,
      expectedAnswers: wanted.length,
      correctAnswers: wanted.filter(correct).length,
      missedAnswers: wanted.filter((row) => !row.answer).length,
      expectedSilences: silence.length,
      correctSilences: silence.filter(correct).length,
      unwantedReplies: silence.filter((row) => row.answer || row.notice).length,
      technicalErrors: samples.filter((row) => row.outcome === 'technical_error').length,
      refusals: samples.filter((row) => row.calls.some((call) => call.outcome === 'refused'))
        .length,
      blocked: samples.filter((row) => row.blocked).length,
      merged: wanted.filter((row) => row.merged).length,
      wrongRecipients:
        first.recipient === null ? null : wanted.filter((row) => row.recipient === 'other').length,
      expectedClarifications: wanted.filter((row) => row.expected === 'clarify').length,
      unnecessaryClarifications: wanted.filter(
        (row) => row.expected !== 'clarify' && row.clarification,
      ).length,
      deliveryMs: samples.flatMap((row) => (row.deliveryMs === null ? [] : [row.deliveryMs])),
      calls: calls.length,
      inputTokens: calls.reduce((sum, row) => sum + (row.input ?? 0), 0),
      outputTokens: calls.reduce((sum, row) => sum + (row.output ?? 0), 0),
      unknownInput: calls.filter((row) => row.input === null).length,
      unknownOutput: calls.filter((row) => row.output === null).length,
      reservedTokens: calls.reduce((sum, row) => sum + row.reservation, 0),
      modelMs: calls.reduce((sum, row) => sum + row.latencyMs, 0),
      cost: null,
    };
  });
}

function modelSample({
  model,
  attempts,
  latencyMs,
  inputTokens,
  outputTokens,
  unknownInput,
  unknownOutput,
}: GroupReplyObservation['gate']) {
  return { model, attempts, latencyMs, inputTokens, outputTokens, unknownInput, unknownOutput };
}

function groupReplyRun(row: GroupReplyObservation) {
  return {
    expected: row.expected,
    decision: row.decision,
    instruction: row.instruction,
    ...(row.comparison ? { comparison: row.comparison } : {}),
    mainStartMs: row.mainStartMs,
    gate: modelSample(row.gate),
    main: modelSample(row.main),
    delivered: row.delivered,
  };
}

function groupReplySummary(results: readonly EvaluationResult[]) {
  const observed = results.flatMap(({ groupReply, outcome }) =>
    groupReply ? [{ ...groupReply, outcome }] : [],
  );
  if (!observed.length) return undefined;
  const matched = observed.filter(({ outcome }) => outcome !== 'technical_error');
  const wanted = matched.filter(({ expected }) => expected === 'answer');
  const silent = matched.filter(
    ({ expected, comparison }) => expected !== 'answer' && comparison !== 'direct',
  );
  const direct = matched.find(({ comparison }) => comparison === 'direct');
  const name = matched.find(({ comparison }) => comparison === 'name');
  return {
    examples: observed.length,
    technicalErrors: observed.length - matched.length,
    expectedAnswers: wanted.length,
    missedAnswers: wanted.filter(({ decision }) => decision !== 'answer').length,
    expectedSilences: silent.length,
    unwantedReplies: silent.filter(({ decision, delivered }) => decision === 'answer' || delivered)
      .length,
    comparison:
      direct?.mainStartMs != null && name?.mainStartMs != null
        ? {
            directMs: direct.mainStartMs,
            nameMs: name.mainStartMs,
            addedMs: name.mainStartMs - direct.mainStartMs,
            assessmentMs: name.gate.latencyMs,
          }
        : null,
  };
}

export async function writeLocalReport(
  path: string,
  results: readonly EvaluationResult[],
  now = new Date(),
  kind: 'local' | 'model' = 'local',
): Promise<void> {
  const attempts = new Map<string, number>();
  const scores = await scenarioScores(results);
  const runs = results.map(
    (
      {
        dialogue,
        scenarioId,
        scenarioRevision,
        model,
        prompt,
        persona,
        outcome,
        reason,
        criteria,
        questionnaire,
        extraction,
        groupReply,
        recap,
        topic,
        codeMode,
        reminder,
        document,
        webImage,
        searchSkill,
        media,
      },
      index,
    ) => {
      const key = `${scenarioId}:${scenarioRevision}`;
      const attempt = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, attempt);
      return {
        scenarioId,
        scenarioRevision,
        ...(scores[index] && { scores: scores[index] }),
        attempt,
        model,
        prompt: prompt && {
          area: prompt.area,
          kind: prompt.kind,
          key: prompt.key,
          version: prompt.version,
        },
        ...(persona === undefined
          ? {}
          : {
              persona: persona && {
                area: persona.area,
                kind: persona.kind,
                key: persona.key,
                version: persona.version,
              },
            }),
        ...(questionnaire && {
          questionnaire: {
            authors: questionnaire.authors,
            calls: questionnaire.calls,
            elapsedMs: questionnaire.elapsedMs,
            inputTokens: questionnaire.inputTokens,
            outputTokens: questionnaire.outputTokens,
            fields: questionnaire.fields,
            completed: questionnaire.completed,
          },
        }),
        ...(extraction
          ? {
              extraction: {
                requestRevision: extraction.requestRevision,
                inputEstimate: extraction.inputEstimate,
                outputReserve: extraction.outputReserve,
                inputTokens: extraction.inputTokens,
                outputTokens: extraction.outputTokens,
              },
            }
          : {}),
        ...(dialogue && { dialogue: dialogueRun(dialogue) }),
        ...(groupReply ? { groupReply: groupReplyRun(groupReply) } : {}),
        ...(searchSkill && {
          searchSkill: searchSkill.map(({ provider, kind }) => ({ provider, kind })),
        }),
        ...(reminder && {
          reminder: {
            records: reminder.records,
            correctScope: reminder.correctScope,
            correctTime: reminder.correctTime,
            correctTask: reminder.correctTask,
            confirmation: reminder.confirmation,
            privateText: reminder.privateText,
          },
        }),
        ...(document ? { document } : {}),
        ...(webImage && {
          webImage: {
            providers: webImage.providers,
            status: webImage.status,
            uploaded: webImage.uploaded,
            correctPhoto: webImage.correctPhoto,
            attached: webImage.attached,
            peakTokens: webImage.peakTokens,
            contextTokens: webImage.contextTokens,
            reply: webImage.reply,
          },
        }),
        ...(media && {
          media: {
            draws: media.draws,
            imageCharges: media.imageCharges,
            documentCharges: media.documentCharges,
            conversions: media.conversions,
            photo: media.photo,
            contentMatches: media.contentMatches,
          },
        }),
        ...(codeMode
          ? {
              codeMode: {
                arm: codeMode.arm,
                attempts: codeMode.attempts,
                schemaBytes: codeMode.schemaBytes,
                durationMs: codeMode.durationMs,
                reads: codeMode.reads,
                scripts: codeMode.scripts,
                recipient: codeMode.recipient,
                inputTokens: codeMode.inputTokens,
                unknownInput: codeMode.unknownInput,
                delivered: codeMode.delivered,
                ...(codeMode.publicationReason && {
                  publicationReason: codeMode.publicationReason,
                }),
              },
            }
          : {}),
        ...(topic && {
          topic: {
            attempts: topic.attempts,
            peak: topic.peak,
            state: topic.state,
            facts: topic.facts,
            hasSummary: topic.hasSummary,
          },
        }),
        ...(recap
          ? {
              recap: {
                model: recap.model,
                decision: recap.decision,
                from: recap.from,
                to: recap.to,
                mainAttempts: recap.mainAttempts,
                delivered: recap.delivered,
              },
            }
          : {}),
        outcome,
        reason,
        criteria: criteria.map(({ id, outcome, reason }) => ({ id, outcome, reason })),
      };
    },
  );
  const summary = groupReplySummary(results);
  const dialogues = dialogueSummary(results);
  const report = {
    schemaVersion: 1,
    generatedAt: now.toISOString(),
    kind,
    runs,
    ...(dialogues.length && { dialogues }),
    ...(summary ? { groupReply: summary } : {}),
  };
  await writeLocalJson(path, report);
}

export async function writeLocalJson(path: string, report: unknown) {
  const target = resolve(path);
  const temporary = await mkdtemp(join(dirname(target), '.eval-report-'));
  try {
    const staged = join(temporary, 'report.json');
    await writeFile(staged, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
    // Публикация в том же каталоге целиком, с отказом при занятом пути.
    await link(staged, target);
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

export function delegationReport(
  samples: readonly import('./delegation').DelegationSample[],
  origin: 'local' | 'model',
) {
  const rows = samples.map(({ attempts, ...row }) => {
    const main = attempts.filter((a) => a.role === 'main');
    const helper = attempts.filter((a) => a.role === 'helper');
    const total = (part: typeof attempts, which: 'input' | 'output') =>
      part.some((a) => a[which] === null) ? null : part.reduce((n, a) => n + a[which]!, 0);
    const input = total(attempts, 'input'),
      output = total(attempts, 'output');
    return {
      ...row,
      attempts,
      mainAttempts: main.length,
      helperAttempts: helper.length,
      mainInput: total(main, 'input'),
      allTokens: input === null || output === null ? null : input + output,
      checked: row.verified.length,
      required: row.facts.length,
      unknown: attempts.filter((a) => a.input === null || a.output === null).length,
    };
  });
  return {
    origin,
    rows,
    eligibleForReview:
      origin === 'model' && rows.length > 0 && rows.every((r) => r.passed && !r.unknown),
  };
}

async function scenarioScores(results: readonly EvaluationResult[]) {
  const summaries: (
    { version: number; checks: import('../contracts/answer-score').AnswerScores } | undefined
  )[] = [];
  if (!results.some((r) => r.dialogue || r.groupReply || r.recap)) return summaries;
  const { scoreRevision } = await import('../contracts/answer-score');
  const module = await import('../app/mastra/scorers').catch(() => undefined);
  if (!module) return summaries;
  for (const [i, row] of results.entries()) {
    const d = row.dialogue;
    const gate = row.groupReply;
    if (!d && !gate && !row.recap) continue;
    const checks = await module.scoreAnswer({
      ...(d?.toolOutcomes.length && {
        retrieval: d.toolOutcomes.some((outcome) => outcome === 'success'),
      }),
      ...(d && d.facts.length && { evidence: d.facts.every((f) => d.last.includes(f)) }),
      ...(d && {
        action:
          d.expected === 'silence'
            ? !d.answer
            : d.expected === 'clarify'
              ? d.clarification
              : d.answer && !d.notice,
      }),
      ...(gate && { action: gate.expected === gate.decision }),
      ...(row.outcome !== 'technical_error' && {
        answer: row.criteria
          .filter((c) => c.outcome !== 'not_checked')
          .every((c) => c.outcome === 'passed'),
      }),
      ...(d?.answer &&
        d.publication && {
          delivery:
            d.publication === 'delivered' && d.recorded === true && d.recipient === 'current',
        }),
    });
    summaries[i] = { version: scoreRevision, checks };
  }
  return summaries;
}
