import { writeFileSync } from 'node:fs';
import { expect, test, vi } from 'vitest';
import type { LlmClient, LlmRequest } from '../src/llm/types';
import { dialogues } from './fixtures/intent-selection';
import { observe, shareDictionary } from './helpers/acceptance-comparison';
import { answer } from './helpers/application-response-fixture';

const output = process.env.NATURAL_COST_OUT;
// Различия на первом шаге. Отсчёт для каждой схемы получается удалением ровно её из запроса.
test.runIf(!!output)(
  '195. Состав первого запроса без генерации текста',
  async () => {
    const ids = [
      'chat-1',
      'chat-12',
      'file-1',
      'file-2',
      'follow-1',
      'mixed-1',
      'public-1',
      'uncertain-1',
      'talk-1',
    ];
    const { factory, restore } = await shareDictionary();
    const fetch = vi.fn(async () => {
      throw Error('Сеть отключена');
    });
    vi.stubGlobal('fetch', fetch);
    try {
      const rows = [];
      for (const id of ids) {
        const count = factory();
        let first: LlmRequest | undefined;
        const client: LlmClient = {
          async complete(request) {
            first ??= request;
            return answer;
          },
        };
        await observe(
          dialogues.find((row) => row.id === id)!,
          { client, auxiliaryClient: client },
        );
        if (!first) throw Error('Нет запроса');
        const { tools, ...rest } = first;
        const input = count(first).text;
        const system = input - count({ ...first, system: '.' }).text;
        const messages = input - count({ ...first, messages: [{ role: 'user', text: '.' }] }).text;
        const individual = (tools ?? []).map((t) => {
          const others = tools!.filter((item) => t !== item);
          return {
            name: t.name,
            tokens: input - count(others.length ? { ...rest, tools: others } : rest).text,
          };
        });
        rows.push({ id, input, system, messages, schemas: input - count(rest).text, individual });
      }
      expect(fetch).not.toHaveBeenCalled();
      writeFileSync(output!, JSON.stringify(rows) + '\n', { flag: 'wx', mode: 0o600 });
    } finally {
      vi.unstubAllGlobals();
      restore();
    }
  },
  120000,
);
