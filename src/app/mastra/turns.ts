import type { Mastra } from '@mastra/core/mastra';
import { RequestContext } from '@mastra/core/request-context';
import { createStep, createWorkflow } from '@mastra/core/workflows';
import { z } from 'zod';
import type { RunModelSteps } from '../../llm/types';
import { privateTrace } from './observability';

// Поручение, тексты, результаты инструментов и попытки принадлежат захвату
// очереди. Между шагами SDK передаёт только позицию и признак завершения.
const position = z.strictObject({ index: z.number().int().nonnegative(), done: z.boolean() });
type Advance = (index: number) => Promise<boolean>;

export function turnsWorkflow() {
  const turn = createStep({
    id: 'prepare-call-and-handle-result',
    inputSchema: position,
    outputSchema: position,
    async execute({ inputData, requestContext }) {
      const advance = requestContext?.get<'advance', Advance>('advance');
      if (!advance || inputData.done) throw new Error('invalid_step');
      const done = await advance(inputData.index);
      return { index: inputData.index + 1, done };
    },
  });
  return createWorkflow({
    id: 'turns',
    inputSchema: position,
    outputSchema: position,
    options: { shouldPersistSnapshot: () => false },
    retryConfig: { attempts: 0, delay: 0 },
  })
    .dountil(turn, async ({ inputData }) => inputData.done)
    .commit();
}

export function modelSteps(runtime: Mastra): RunModelSteps {
  const workflow = runtime.getWorkflow('turns');
  return async function run<T extends object>(step: () => Promise<T | undefined>) {
    const requestContext = new RequestContext();
    let result: T | undefined;
    let next = 0;
    let failure: { error: unknown } | undefined;
    const advance: Advance = async (index) => {
      if (index !== next || result || failure) throw new Error('invalid_step');
      next++;
      try {
        result = await step();
      } catch (error) {
        failure = { error };
      }
      return result !== undefined || failure !== undefined;
    };
    requestContext.set('advance', advance);
    const run = await workflow.createRun({
      shouldPersistSnapshot: () => false,
      disableScorers: true,
    });
    const execution = await run.start({
      inputData: { index: 0, done: false },
      requestContext,
      tracingOptions: privateTrace,
    });
    if (failure) throw failure.error;
    if (execution.status !== 'success' || !result) throw new Error('step_interrupted');
    return result;
  };
}
