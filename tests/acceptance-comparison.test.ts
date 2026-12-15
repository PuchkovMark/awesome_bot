import { writeFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { byteRequestInput } from '../src/core/context/budget';
import { deepSeekModel } from '../src/llm/deepseek-input';
import { prepareRequest } from '../src/llm/validation';
import type { LlmRequest, LlmResult } from '../src/llm/types';
import { cohort, cohortHash, pilot, revisions } from './fixtures/external-acceptance';
import type { Dialogue } from './fixtures/intent-selection';
import { observe, revision, shareDictionary } from './helpers/acceptance-comparison';
import { answer } from './helpers/application-response-fixture';

function action(id: string, name: string, args: object): LlmResult {
  return {
    kind: 'tool_calls',
    text: null,
    calls: [{ name, id, arguments: JSON.stringify(args) }],
    usage: answer.usage,
  };
}

// Сценарные действия нужны только для оценки длины цепочек. Живой клиент их не видит.
function scripted(row: Dialogue) {
  const plan: LlmResult[] = [];
  if (row.group === 'uncertain' || (row.group === 'file' && !row.file))
    plan.push(action('question', 'find_tools', { query: row.question }));
  else if (row.title || row.author || row.file) {
    const name = row.file ? 'read_document' : row.title ? 'web_search' : 'history_search';
    const args = row.file
      ? {}
      : row.title
        ? { kind: 'news', query: 'Афиша ' + row.title }
        : { query: 'ссылка' };
    plan.push(
      action('question', 'find_tools', { query: row.question }),
      action('exact', 'find_tools', { query: name }),
      action('read', 'run_code', {
        finish: true,
        code: 'return await callTool("' + name + '",' + JSON.stringify(args) + ');',
      }),
    );
  }
  return () => plan.shift() ?? answer;
}

test('196. После сдвига часов доступны и вчерашняя реплика, и ответ на неё', async () => {
  const row = cohort(revisions.after, 'full').find((r) => r.id === 'chat-4')!;
  const requests: LlmRequest[] = [];
  const client = {
    async complete(request: LlmRequest) {
      requests.push(request);
      return answer;
    },
  };
  const observation = await observe(row, { client, auxiliaryClient: client });
  expect(requests).toHaveLength(1);
  expect(JSON.stringify(requests)).not.toContain(row.id);
  expect(observation.parts).toMatchObject([{ rightPeer: true, reply: true }]);
  expect(observation.publication).toBe('delivered');
});

const output = process.env.INTENT_PREVIEW_OUT;
test.runIf(!!output)(
  '196. Обе версии получают один набор вымышленных входов без внешних вызовов',
  async () => {
    const rev = revision();
    const limited = process.env.INTENT_PREVIEW_ONLY === 'sample';
    const sample = cohort(rev, 'full').filter(
      (row) => !limited || row.id.endsWith('-1') || pilot.includes(row.id),
    );
    const { factory, restore } = await shareDictionary();
    try {
      const rows = [];
      for (const row of sample) {
        const count = factory(),
          next = scripted(row);
        const requests: {
          input: number;
          wireBytes: number;
          byteReserve: number;
          outputLimit: number;
        }[] = [];
        const client = {
          async complete(request: LlmRequest) {
            const { text, media } = count(request);
            requests.push({
              input: text + media,
              byteReserve: byteRequestInput(request),
              wireBytes: Buffer.byteLength(prepareRequest(request, deepSeekModel, true).body),
              outputLimit: request.maxOutputTokens,
            });
            return next();
          },
        };
        const observed = await observe(row, { client, auxiliaryClient: client });
        expect(requests.length, row.id).toBeGreaterThan(0);
        rows.push({
          id: row.id,
          requests,
          tools: observed.tools.map((x) => x.name + '/' + x.outcome),
          searches: observed.searches.length,
          pages: observed.pages.length,
          documents: observed.documents,
          publication: observed.publication,
          parts: observed.parts.length,
        });
      }
      writeFileSync(
        output!,
        JSON.stringify({
          revision: rev,
          cohortHash,
          client: 'scripted',
          model: deepSeekModel,
          paidRequests: 0,
          rows,
        }) + '\n',
        { flag: 'wx', mode: 0o600 },
      );
      if (limited) return;
      expect(rows).toHaveLength(100);
      // Сравниваем доступность 30 статей, а не тождественность маршрутов бота.
      // До 194 «Что произошло сегодня в Воронеже?» уходит в сводку чата.
      const articles = sample.filter((row) => row.title).map((row) => row.id);
      expect(articles).toHaveLength(30);
      const bypassed = rows
        .filter((r) => articles.includes(r.id) && (!r.pages || !r.searches))
        .map((r) => r.id);
      expect(bypassed).toEqual(rev === revisions.before ? ['public-11'] : []);
      const summaries = rows.filter(
        (r) => r.parts === 2 && r.requests.length === 1 && r.requests[0]!.outputLimit === 512,
      );
      expect(summaries.map((r) => r.id)).toEqual(
        rev === revisions.before ? ['chat-20', 'public-11'] : [],
      );
      expect(rows.filter((r) => r.documents)).toHaveLength(5);
    } finally {
      restore();
    }
  },
  700000,
);
