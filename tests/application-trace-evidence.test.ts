import { expect, test } from 'vitest';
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
      if (hasPage) expect(reads[0]?.returned).toBe(Number(kind === 'список'));
      expect(d.attempts[2]).toMatchObject({ phase: 'finish', retained: Number(kind === 'список') });
      expect(JSON.stringify(d)).not.toMatch(/SECRET|фонарь|пустыня|ref_|[А-Яа-я]/u);
    } finally {
      await app.close();
    }
  },
  15000,
);
