import { createScorer } from '@mastra/core/evals';
import {
  answerChecks,
  scoreRevision,
  type AnswerCheck,
  type AnswerScores,
  type AnswerSignals,
} from '../../contracts/answer-score';
import type { SafeLogger } from '../../logger/types';
import type { TracePayload } from '../../storage/trace-types';

// Только обезличенные признаки. Текст сообщений, аргументы, ссылки и объекты клиента в SDK не передаются.
const scorers = new Map(
  answerChecks.map((name) => [
    name,
    createScorer<undefined, boolean>({
      id: 'penek-' + name + '-v' + scoreRevision,
      description: 'Проверка этапа ответа Пенька по наблюдаемому результату.',
    }).generateScore(({ run }) => (run.output === true ? 1 : 0)),
  ]),
);

async function runCheck(name: AnswerCheck, value: boolean) {
  const result = await scorers.get(name)!.run({ output: value });
  return result.score;
}
export async function scoreAnswer(
  signals: AnswerSignals,
  check: typeof runCheck = runCheck,
): Promise<AnswerScores> {
  const scores: AnswerScores = {};
  for (const name of answerChecks) {
    const value = signals[name];
    if (typeof value !== 'boolean') continue;
    try {
      const score = await check(name, value);
      scores[name] = score === 0 || score === 1 ? score : null;
    } catch {
      scores[name] = null;
    }
  }
  return scores;
}

// На реальной переписке оцениваем только наблюдаемые события. Семантику проверяют размеченные сценарии.
export async function measureReply(trace: TracePayload, logger: Pick<SafeLogger, 'event'>) {
  const { publication, tools, diagnostics } = trace;
  const attempt = diagnostics?.attempts.findLast((a) => a.trace?.role === 'answer');
  if (
    !attempt?.trace ||
    publication.status === 'pending_checks' ||
    publication.status === 'allowed'
  )
    return;
  const search = tools.filter((t) => t.name.startsWith('history_'));
  const actions = tools.filter(
    (t) => !t.name.startsWith('history_') && t.name !== 'find_tools' && t.name !== 'run_code',
  );
  const scores = await scoreAnswer({
    ...(search.length && { retrieval: search.some((t) => t.outcome === 'success') }),
    ...(actions.length && { action: actions.every((t) => t.outcome === 'success') }),
    ...(trace.resultKind !== null && { answer: trace.resultKind === 'complete' }),
    ...(publication.reaction === 'answer' &&
      publication.status !== 'suppressed' && { delivery: publication.status === 'delivered' }),
  });
  for (const name of answerChecks) {
    const score = scores[name];
    if (score !== undefined)
      logger.event(
        {
          event: 'answer_score',
          version: scoreRevision,
          traceId: attempt.trace.traceId,
          check: name,
          score,
        },
        'info',
      );
  }
}
