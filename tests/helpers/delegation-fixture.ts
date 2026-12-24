import { vi } from 'vitest';
import { serviceInput } from '../../src/app/auxiliary-input-meter';
import type { LlmRequest, LlmResult, LlmToolCall } from '../../src/llm/types';
import { createDelegation, type DelegationHost } from '../../src/core/agent-loop/delegation';
import { tokenBudgetStore } from '../../src/storage/token-budget-store';
import { fixture, answer } from './application-response-fixture';

// Искусственное малое окно без адаптивных инструментов.
export const limitedWindow = {
  window: 72192,
  maxOutput: 8192,
  fallback: { window: 72192, maxOutput: 8192 },
  measure: (request: LlmRequest) => ({ input: serviceInput(request), method: 'bytes' as const }),
};
export const call = (name: string, id: string, args: unknown): LlmToolCall => ({
  name,
  id,
  arguments: JSON.stringify(args),
});
export const task = (
  id: string,
  tools: string[] = [],
  sources: string[] = ['current'],
  goal = id,
) => call('delegate', id, { goal, tools, sources });
export const calls = (...items: LlmToolCall[]): LlmResult => ({
  kind: 'tool_calls',
  calls: items,
  text: null,
  usage: { input: 20, output: 5 },
});
export const result = (
  text: string,
  citations: string[] = ['current'],
  extra: object = {},
): LlmResult => ({
  ...answer,
  text: JSON.stringify({ answer: text, citations, gaps: [], ...extra }),
});
export const feedback = (request: LlmRequest) =>
  request.messages.flatMap((message) =>
    message.role === 'tool' ? [JSON.parse(message.text)] : [],
  );
export const read = (request: LlmRequest) =>
  feedback(request).map((record) => ({ ...record, data: record.text && JSON.parse(record.text) }));

export function helperFixture(changes: Partial<DelegationHost> = {}) {
  const controller = new AbortController();
  const attempt = vi.fn<DelegationHost['attempt']>(async () => result('Готово'));
  const tool = vi.fn<DelegationHost['read']>(async () => undefined);
  const host: DelegationHost = {
    sessionId: 'test',
    maxOutputTokens: 4096,
    profile: limitedWindow,
    retry: { retryServerErrors: true, maxAttemptsPerStep: 2, retryDelayMs: 1 },
    signal: controller.signal,
    resolve: (ref) =>
      ref === 'current' ? { ref, text: 'ж'.repeat(700), messageIds: [7] } : undefined,
    visible: () => true,
    allowedTools: () =>
      ['history_search', 'history_read', 'read_document'].map((name) => ({
        name,
        access: 'read',
        description: name,
        parameters: { type: 'object', properties: { query: { type: 'string' } } },
      })),
    takeHelperStep: () => true,
    attempt,
    read: tool,
    ...changes,
  };
  return { attempt, tool, controller, execute: createDelegation(host) };
}

export async function trial(options: Parameters<typeof fixture>[0] = {}) {
  type Complete = (r: LlmRequest) => Promise<LlmResult>;
  const main = vi.fn<Complete>(async () => answer);
  const helper = vi.fn<Complete>(async () => result('Готово'));
  const app = await fixture({
    modelContextTokens: 50000,
    delegation: 'trial',
    modelClients: {
      client: { complete: main },
      auxiliaryClient: { complete: helper },
    },
    ...options,
  });
  tokenBudgetStore(app.storage).update(app.scope, true, { total: 1_500_000 }, app.start);
  return { ...app, main, helper };
}

export const testDocument = {
  type: 'doc',
  doc: { id: 54, owner_id: 41, ext: 'txt', title: 'Программа.txt', url: 'https://docs.vk.ru/54' },
};
