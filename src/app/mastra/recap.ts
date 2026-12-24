import { createStep, createWorkflow } from '@mastra/core/workflows';
import { RequestContext } from '@mastra/core/request-context';
import type { Mastra } from '@mastra/core/mastra';
import { z } from 'zod';
import { SummaryFailure } from '../../core/chat-summaries/compress';
import type { SummaryRun } from '../../core/chat-summaries/worker';
import type { RecapNote } from '../../core/chat-summaries/context';
import { recapWorkflows } from '../../storage/mastra-workflows';
import { privateTrace } from './observability';

// В события и снимки SDK не передаются тексты, токены владения или идентификаторы людей.
const reference = z.strictObject({ part: z.number().int().positive() });
type RunPort = {
  leased(): boolean;
  compose(): Promise<boolean>;
  saved(): boolean;
};
const check = createStep({
  id: 'authorize-part',
  inputSchema: reference,
  outputSchema: reference,
  async execute({ inputData, requestContext }) {
    if (!requestContext?.get<'part', RunPort>('part')?.leased()) throw new Error('stale_part');
    return inputData;
  },
});
const compose = createStep({
  id: 'summarize-part',
  inputSchema: reference,
  outputSchema: reference,
  async execute({ inputData, requestContext }) {
    if (!(await requestContext?.get<'part', RunPort>('part')?.compose()))
      throw new Error('incomplete_part');
    return inputData;
  },
});
const verify = createStep({
  id: 'verify-checkpoint',
  inputSchema: reference,
  outputSchema: reference,
  async execute({ inputData, requestContext }) {
    if (!requestContext?.get<'part', RunPort>('part')?.saved()) throw new Error('stale_checkpoint');
    return inputData;
  },
});

export function recapWorkflow() {
  return createWorkflow({
    id: 'recap',
    inputSchema: reference,
    outputSchema: reference,
    options: { shouldPersistSnapshot: () => false },
    retryConfig: { attempts: 0, delay: 0 },
  })
    .then(check)
    .then(compose)
    .then(verify)
    .commit();
}

export function recapExecutor(
  runtime: Mastra,
  storage: object,
): NonNullable<SummaryRun['processPart']> {
  const workflow = runtime.getWorkflow('recap');
  const checkpoints = recapWorkflows(storage);
  return async (scope, claim, current, produce) => {
    let note: RecapNote | undefined;
    let failure: unknown;
    let started = false;
    const port: RunPort = {
      leased: () => current() && checkpoints.owned(scope, claim.id, claim.token, Date.now()),
      async compose() {
        if (started || !this.leased()) return false;
        started = true;
        try {
          note = await produce();
          return true;
        } catch (error) {
          failure = error;
          return false;
        }
      },
      saved: () =>
        !!note && note.entry.id === claim.id && checkpoints.saved(scope, claim.id, note.ids.length),
    };
    const requestContext = new RequestContext();
    requestContext.set('part', port);
    const run = await workflow.createRun({
      shouldPersistSnapshot: () => false,
      disableScorers: true,
    });
    const result = await run.start({
      inputData: { part: claim.id },
      requestContext,
      tracingOptions: privateTrace,
    });
    if (failure !== undefined) throw failure;
    if (result.status !== 'success' || !note || !port.saved())
      throw new SummaryFailure('cancelled');
    return note;
  };
}
