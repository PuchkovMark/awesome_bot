import { appendFile, writeFile } from 'node:fs/promises';
import { test } from 'vitest';
import { createLlmClient } from '../src/llm/client';
import type { LlmClient } from '../src/llm/types';
import { webSearch } from '../src/web-search/search';
import { dialogues } from './fixtures/intent-selection';
import { assessment, intentBudget } from './helpers/intent-selection';
import { fixture, mention, peer } from './helpers/application-response-fixture';

test.runIf(process.env.RUN_INTENT_SELECTION_EVAL === '1')(
  '194. Выбор источников без подсказок модели',
  async () => {
    const reserve = intentBudget(process.env.INTENT_MAX_TOKENS);
    const { INTENT_REPORT: output, LLM_MODEL: model, OPENCODE_API_KEY: apiKey } = process.env;
    if (!output || !model || !apiKey) throw Error('Нужны модель, ключ и новый файл отчёта');
    await writeFile(output, '', { flag: 'wx', mode: 0o600 });
    const live = createLlmClient(
      { provider: 'opencode', apiKey, model },
      { mainConversation: true },
    );
    for (const row of dialogues) {
      let input = 0,
        generated = 0,
        exhausted = false;
      const requests: string[][] = [],
        results: string[] = [],
        external: string[] = [];
      const client: LlmClient = {
        async complete(request) {
          if (exhausted) throw Error('Бюджет исчерпан');
          try {
            reserve(32768 + request.maxOutputTokens);
          } catch (error) {
            exhausted = true;
            throw error;
          }
          requests.push(request.tools?.map((x) => x.name) ?? []);
          for (const m of request.messages) if (m.role === 'tool') results.push(m.text);
          const result = await live.complete(request);
          if (result.kind !== 'error') {
            input += result.usage.input ?? 0;
            generated += result.usage.output ?? 0;
          }
          return result;
        },
      };
      const article = {
        url: row.url ?? 'https://unknown.example/',
        title: row.title ?? '',
        excerpt: row.fact,
      };
      const search = async (q: unknown) => {
        external.push(JSON.stringify(q));
        return row.title ? [article] : [];
      };
      const app = await fixture({
        model,
        modelContextTokens: 32768,
        maintainLease: true,
        threshold: 50,
        modelClients: { client, auxiliaryClient: client },
        documentFetch: async () => new Response(row.file ?? ''),
        webSearch: webSearch({
          serper: search,
          tavily: search,
          read: async (url) => {
            external.push(url);
            return {
              kind: 'ok',
              url,
              type: 'text/html',
              body: Buffer.from('<p>' + row.fact + '</p>'),
            };
          },
        }),
      });
      try {
        app.name(42, row.author ?? 'Настя');
        const id = app.submit(row.context, 42);
        await app.journaled(id);
        app.at(row.question.includes('вчера') ? 86400000 : 5000);
        const started = performance.now();
        const current = app.submit(
          mention + ' ' + row.question,
          41,
          row.group === 'follow' ? app.message(id) : undefined,
          peer,
          false,
          undefined,
          row.file
            ? [
                {
                  type: 'doc',
                  doc: {
                    owner_id: 41,
                    id: 47,
                    title: 'Отчёт.txt',
                    ext: 'txt',
                    url: 'https://docs.vk.ru/47',
                  },
                },
              ]
            : undefined,
        );
        const trace = (await app.trace(current, 95000)).payload;
        const reply = app.sends.filter((m) => m.peer_id === peer).at(-1)?.text ?? '';
        const score = assessment(
          row,
          reply,
          trace.tools.map((t) => t.name),
          external.length,
        );
        await appendFile(
          output,
          JSON.stringify({
            id: row.id,
            model,
            score,
            reply,
            tools: trace.tools,
            requests,
            results,
            external,
            publication: trace.publication.status,
            input,
            generated,
            elapsed: performance.now() - started,
          }) + '\n',
        );
        if (exhausted) throw Error('Бюджет исчерпан');
      } finally {
        await app.close();
      }
    }
  },
  11000000,
);
