import { test, expect, vi } from 'vitest';
import type { DocumentOutput } from '../src/contracts/message-document';
import type { LlmRequest } from '../src/llm/types';
import { fixture, mention, answer, peer } from './helpers/application-response-fixture';
import { calls, call } from './helpers/delegation-fixture';

const edge = 'я'.repeat(2112);
const plan = { mode: 'plan', plan: { title: 'Итоги', stages: ['Сверить', 'Проверить'] } };
test.each(['current', 'reply'] as const)(
  'выбор по середине длинного источника %s через VK и очередь',
  async (source) => {
    const choice = { mode: 'package', format: 'txt', source, begin: 'Чай', through: 'Кофе' };
    const select = vi
      .fn(async (_request: LlmRequest) => ({ ...answer, text: JSON.stringify(choice) }))
      .mockResolvedValueOnce({ ...answer, text: JSON.stringify(plan) });
    const upload = vi.fn(async (_peer: number, _file: DocumentOutput) => 'doc-314_11');
    const app = await fixture({
      modelContextTokens: 64000,
      taskChoiceClient: { complete: select },
      maintainLease: true,
      limit: 24,
      documentFetch: vi.fn(),
      uploadDocument: upload,
    });
    try {
      const fragment = 'Чай\n\n  Кофе';
      for (const [index, instruction] of [
        'Составь и проверь план',
        'Сохрани в TXT только следующие две строки',
      ].entries()) {
        const original = edge + ' ' + instruction + '\n' + fragment + '\n' + edge;
        const parent = source === 'reply' ? app.submit(original, 41, undefined, peer) : undefined;
        if (parent !== undefined) await app.journaled(parent);
        const control = source === 'reply' ? 'Выполни просьбу из середины сообщения' : original;
        if (index === 0)
          app.complete
            .mockResolvedValueOnce({ ...answer, text: 'Первая часть' })
            .mockResolvedValueOnce({ ...answer, text: 'Итог' });
        else
          app.complete.mockResolvedValueOnce(
            calls(call('create_file', 'file', { format: 'txt', content: fragment })),
          );
        const id = app.submit(
          mention + ' ' + control,
          41,
          parent === undefined ? undefined : app.message(parent, peer),
          peer,
        );
        await app.trace(id, 19000, peer);
        const given = JSON.parse(select.mock.calls[index]![0].messages[0]!.text!);
        expect(given[source]).toContain(original);
        if (index === 0) {
          expect(app.sends[0]!.text).toContain('Сверить');
          expect(upload).not.toHaveBeenCalled();
        } else {
          expect(upload).toHaveBeenCalledOnce();
          expect(Buffer.from(upload.mock.calls[0]![1].bytes).toString()).toBe(fragment);
        }
      }
      expect(select).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
    }
  },
  45000,
);
