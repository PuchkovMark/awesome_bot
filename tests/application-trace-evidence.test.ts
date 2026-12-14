import { expect, test } from 'vitest';
import { replyObserver } from '../src/core/response-tracing/reply-observer';
import { operationList } from '../src/contracts/reply-diagnostics';
import { answer, fixture, mention } from './helpers/application-response-fixture';

test.each(['список', 'число', 'пусто', 'повтор'])(
  'показ источников и родительский скрипт — %s',
  async (kind) => {
    const app = await fixture({ modelContextTokens: 32768 });
    try {
      await app.journaled(app.submit('Синий фонарь на причале. SECRET_SOURCE', 73));
      const search =
        'await callTool("history_search",{query:"' +
        (kind === 'пусто' || kind === 'повтор' ? 'пустыня' : 'фонарь') +
        '"})';
      const call = (name: string, args: unknown) =>
        ({
          kind: 'tool_calls',
          text: null,
          usage: answer.usage,
          calls: [{ id: 'SECRET_ID_' + name, name, arguments: JSON.stringify(args) }],
        }) as const;
      app.complete
        .mockResolvedValueOnce(call('find_tools', { query: 'history_search' }))
        .mockResolvedValueOnce(
          call('run_code', {
            code:
              'const page=' +
              search +
              ';' +
              (kind === 'повтор' ? search + ';' : '') +
              'return ' +
              (kind === 'число' ? 'page.found' : 'page') +
              ';',
            finish: true,
          }),
        )
        .mockResolvedValueOnce(answer);
      const trace = await app.trace(
        app.submit(mention + ' Найди фразу в истории. SECRET_IN'),
        9000,
      );
      const d = trace.payload.diagnostics!;
      expect(d.parts).toBe(1);
      expect(d.attempts).toHaveLength(3);
      expect(operationList(d.attempts[0]!.available)).toContain('history_search');
      expect(operationList(d.attempts[0]!.issued)).toContain('run_code');
      expect(operationList(d.attempts[1]!.opened)).toContain('history_search');
      const reads = d.calls.filter((c) => c.name === 'history_search');
      const parent = d.calls.find((c) => c.name === 'run_code')!;
      const hasPage = kind === 'список' || kind === 'число';
      expect(reads[0]).toMatchObject({
        attempt: 2,
        parent: parent.ordinal,
        found: Number(hasPage),
        shown: Number(hasPage),
      });
      expect(reads.at(-1)?.repeat).toBe(kind === 'повтор' ? 1 : 0);
      expect(reads[0]?.returnedAs).toBe(
        kind === 'число' ? 'number' : kind === 'список' ? 'references' : 'empty',
      );
      expect(reads.at(-1)?.sameInput).toBe(kind === 'повтор');
      if (hasPage) expect(reads[0]?.returned).toBe(Number(kind === 'список'));
      expect(d.attempts[2]).toMatchObject({ phase: 'finish', retained: Number(hasPage) });
      expect(JSON.stringify(d)).not.toMatch(/SECRET|фонарь|пустыня|ref_|[А-Яа-я]/u);
    } finally {
      await app.close();
    }
  },
  15000,
);

test('одинаковые условия и новые источники различаются без сохранения значений', async () => {
  const observer = replyObserver(1, null);
  observer.excluded(['create_reminder'], 'restricted');
  observer.excluded(['history_read'], 'noRoom');
  await observer.client({ complete: async () => answer }).complete({
    sessionId: 'session',
    system: '',
    maxOutputTokens: 100,
    messages: [
      {
        role: 'user',
        text: JSON.stringify({
          kind: 'untrusted_chat_data',
          conversationTopics: [{}],
          topicEvidence: { statements: [{}] },
        }),
      },
    ],
  });
  const parent = observer.begin('run_code');
  for (const [args, id] of [
    ['{"query":"SECRET","limit":5}', 91],
    ['{"limit":5,"query":"SECRET"}', 91],
    ['{"limit":5,"query":"NEW_SECRET"}', 97],
  ] as const)
    observer.nested(
      'history_search',
      {
        text: JSON.stringify({ found: 1, shown: 1, messages: [{ ref: 'ref_abcdef1234' }] }),
        outcome: 'success',
        sourceIds: [id],
      },
      args,
    );
  observer.end(parent, 'run_code', { text: 'SECRET', outcome: 'success' });
  const d = observer.finish(false);
  expect(d.attempts[0]?.memory).toBe('checked_card');
  expect(operationList(d.attempts[0]!.noRoom!)).toEqual(['history_read']);
  expect(operationList(d.attempts[0]!.restricted!)).toEqual(['create_reminder']);
  expect(
    d.calls
      .filter((c) => c.parent === parent)
      .map((c) => [c.sameInput, c.newSources, c.returnedAs]),
  ).toEqual([
    [false, 1, 'untracked'],
    [true, 0, 'untracked'],
    [false, 1, 'untracked'],
  ]);
  expect(JSON.stringify(d)).not.toMatch(/SECRET|abcdef|query/);
});
