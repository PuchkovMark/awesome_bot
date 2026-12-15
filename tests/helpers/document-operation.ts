import type { DocumentOrder } from '../../src/contracts/document-operation';
import type { LlmResult } from '../../src/llm/types';
import type { fixture } from './application-response-fixture';

export function selectDocument(app: Awaited<ReturnType<typeof fixture>>, order: DocumentOrder) {
  const call = (name: string, args: unknown): LlmResult => ({
    kind: 'tool_calls',
    calls: [{ id: name, name, arguments: JSON.stringify(args) }],
    text: null,
    usage: { input: 10, output: 5 },
  });
  app.complete
    .mockResolvedValueOnce(call('find_tools', { query: 'document_operation' }))
    .mockResolvedValueOnce(call('document_operation', order));
}
