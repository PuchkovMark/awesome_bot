import { modelSteps } from './turns';
import { serviceInput } from '../auxiliary-input-meter';
import { requestDispatch } from '../../contracts/request-meter';
import { randomBytes } from 'node:crypto';
import { modelEffort, type ModelRole } from '../../contracts/model-profile';
import { privateTrace } from './observability';
import { Agent } from '@mastra/core/agent';
import { RequestContext } from '@mastra/core/request-context';
import type { LanguageModel, MastraModelConfig } from '@mastra/core/llm';
import type { Mastra } from '@mastra/core/mastra';
import { deepSeekWindow } from '../../core/context/model-window';
import { prepareLlmCall } from '../../llm/client';
import { deepSeekModel } from '../../llm/deepseek-input';
import { llmFailure } from '../../llm/errors';
import type { LlmClient, LlmClientOptions, LlmConfig, LlmResult } from '../../llm/types';
import { contextProcessor, stepContext } from './context';

type Provider = Exclude<Extract<MastraModelConfig, { specificationVersion: 'v2' }>, LanguageModel>;
type Generation = Awaited<ReturnType<Provider['doGenerate']>>;
type ModelOptions = Pick<LlmClientOptions, 'fetch' | 'timeoutMs' | 'maxResponseBytes'> & {
  readonly window?: number;
};

function generation(result: LlmResult): Generation {
  const usage = result.kind === 'error' ? undefined : result.usage;
  const inputTokens = usage?.input ?? undefined;
  const outputTokens = usage?.output ?? undefined;
  const content: Generation['content'] = [];
  if ('text' in result && result.text) content.push({ type: 'text', text: result.text });
  if (result.kind === 'tool_calls') {
    for (const call of result.calls)
      content.push({
        type: 'tool-call',
        toolCallId: call.id,
        toolName: call.name,
        input: call.arguments,
      });
  }
  const finishReason =
    result.kind === 'error'
      ? 'error'
      : result.kind === 'refused'
        ? 'content-filter'
        : result.kind === 'tool_calls'
          ? 'tool-calls'
          : result.kind === 'incomplete' ||
              (result.kind === 'empty' && result.finishReason === 'length')
            ? 'length'
            : 'stop';
  return {
    content,
    finishReason,
    warnings: [],
    usage: {
      inputTokens,
      outputTokens,
      ...(usage?.cachedInputTokens !== undefined && { cachedInputTokens: usage.cachedInputTokens }),
      ...(usage?.reasoningTokens !== undefined && { reasoningTokens: usage.reasoningTokens }),
      totalTokens:
        inputTokens === undefined || outputTokens === undefined
          ? undefined
          : inputTokens + outputTokens,
    },
  };
}

export function modelAgent() {
  return new Agent({
    id: 'penek',
    name: 'Пенёк',
    instructions: '',
    inputProcessors: [contextProcessor],
    model: ({ requestContext }) => {
      const provider = requestContext.get<'provider', Provider>('provider');
      if (!provider) throw new Error('Нет разрешённого вызова');
      return provider;
    },
  });
}

export function createModelClient(
  mastra: Mastra,
  config: LlmConfig,
  role: ModelRole,
  options: ModelOptions = {},
): LlmClient {
  if (config.model !== deepSeekModel || !Object.hasOwn(modelEffort, role))
    throw new TypeError('Неизвестный профиль DeepSeek.');
  const effort = modelEffort[role];
  const { window = deepSeekWindow.window, ...settings } = options;
  const limit = Math.min(window, deepSeekWindow.window);
  const prepare = prepareLlmCall(config, { ...settings, effort });
  const agent = mastra.getAgent('penek');
  return {
    runSteps: modelSteps(mastra),
    confirmsDispatch: true,
    ...(effort === 'low' && { inputMeter: serviceInput }),
    async complete(request) {
      if (request.signal?.aborted) return llmFailure('cancelled');
      const confirm = request[requestDispatch];
      const { maxOutputTokens: reserved, signal } = request;
      let context: ReturnType<typeof stepContext>;
      try {
        context = stepContext(request, effort, limit, prepare);
      } catch {
        return llmFailure('invalid_request');
      }
      // SDK может запрашивать модель несколько раз. Только одна попытка владеет
      // допуском, исходными вложениями, точными строками аргументов и квитанцией.
      let attempt: Promise<LlmResult> | undefined;
      let refused = false;
      const provider: Provider = {
        specificationVersion: 'v2',
        provider: 'opencode',
        modelId: deepSeekModel,
        supportedUrls: {},
        async doGenerate({ abortSignal, maxOutputTokens }) {
          const send = context.authorizedCall();
          if (refused || !send) return generation(llmFailure(context.failure()));
          if (maxOutputTokens !== reserved || abortSignal?.aborted)
            return generation(llmFailure(abortSignal?.aborted ? 'cancelled' : 'invalid_request'));
          if (!attempt) {
            try {
              confirm?.();
            } catch {
              refused = true;
              return generation(llmFailure('cancelled'));
            }
            attempt = send();
          }
          return generation(await attempt);
        },
        doStream() {
          throw new TypeError('Потоковый режим отключён.');
        },
      };
      const trace = { traceId: randomBytes(16).toString('hex'), role, effort };
      const requestContext = new RequestContext();
      requestContext.set('provider', provider);
      requestContext.set('role', role);
      requestContext.set('authorize', context.authorize);
      try {
        await agent.generate(context.messages, {
          instructions: request.system,
          requestContext,
          maxSteps: 1,
          tracingOptions: { ...privateTrace, traceId: trace.traceId, metadata: { role } },
          maxProcessorRetries: 0,
          modelSettings: { maxOutputTokens: request.maxOutputTokens, maxRetries: 0 },
          ...(signal && { abortSignal: signal }),
        });
      } catch {
        // При сбое после отправки квитанция остаётся у исполнителя.
        if (!attempt)
          return llmFailure(
            refused || !context.authorizedCall() ? context.failure() : 'invalid_request',
          );
      }
      if (!attempt)
        return llmFailure(
          refused || !context.authorizedCall() ? context.failure() : 'invalid_response',
        );
      return Object.freeze({ ...(await attempt), trace });
    },
  };
}
