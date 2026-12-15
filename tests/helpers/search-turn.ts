import { expect } from 'vitest';
import type { LlmRequest, LlmResult } from '../../src/llm/types';
import { answer, mention, peer, type fixture } from './application-response-fixture';

function call(name: string, id: string, args: object): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    usage: { input: 5, output: 5 },
    calls: [{ name, id, arguments: JSON.stringify(args) }],
  };
}
function evidence(request: LlmRequest) {
  if (request.messages.length === 1 && request.messages[0]?.role === 'user')
    return JSON.parse(request.messages[0]?.text ?? '{}').evidence?.[0];
  return JSON.parse(
    request.messages.find((m) => m.role === 'tool' && m.callId === 'result')?.text ?? '{}',
  );
}
type App = Awaited<ReturnType<typeof fixture>>;
export async function searchTurn(
  app: App,
  question: string,
  name: string,
  args: object,
  render: (data: ReturnType<typeof evidence>) => string,
  destination = peer,
  parent?: App['sends'][number],
) {
  const initial = app.sends.length;
  let actual: ReturnType<typeof evidence>;
  app.complete
    .mockResolvedValueOnce(call('find_tools', 'catalog', { query: name }))
    .mockResolvedValueOnce(
      call('run_code', 'result', {
        finish: true,
        code: 'return await callTool("' + name + '", ' + JSON.stringify(args) + ');',
      }),
    )
    .mockImplementationOnce(async (req) => {
      actual = evidence(req);
      return { ...answer, text: render(actual) };
    });
  const id = app.submit(
    (destination === peer ? (question.startsWith('/') ? '[club314|Пенёк] ' : mention + ' ') : '') +
      question,
    41,
    parent,
    destination,
  );
  const trace = await app.trace(id, 10000, destination);
  expect(
    trace.payload.publication.status,
    JSON.stringify({ tools: trace.payload.tools, actual }),
  ).toBe('delivered');
  expect(app.sends.length).toBeGreaterThan(initial);
  return { sent: app.sends.at(-1)!, actual, id };
}
