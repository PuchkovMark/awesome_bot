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

test('личка Пенька получает один TXT с двумя строками, прочтением и набором', async () => {
  const fragment = 'Чай и кофе\nМАЯК-42';
  const events: string[] = [];
  const upload = vi.fn(async (_peer: number, _file: DocumentOutput) => 'doc-314_11');
  const select = vi
    .fn(async () => ({
      ...answer,
      text: JSON.stringify({
        mode: 'package',
        format: 'txt',
        source: 'current',
        begin: 'Чай',
        through: 'МАЯК-42',
      }),
    }))
    .mockResolvedValueOnce({ ...answer, text: '{"mode":"direct"}' });
  const app = await fixture({
    modelContextTokens: 64000,
    taskChoiceClient: { complete: select },
    maintainLease: true,
    documentFetch: vi.fn(),
    uploadDocument: upload,
    beforeVkRequest: async (method) => {
      events.push(method);
    },
  });
  try {
    const first = app.submit('Привет', 41, undefined, 41);
    await vi.waitFor(() => expect(app.sends.length).toBeGreaterThan(0), { timeout: 6000 });
    await app.trace(first, 12000, 41);
    app.sends.length = 0;
    events.length = 0;
    app.at(2000);
    app.complete.mockResolvedValueOnce(
      calls(call('create_file', 'file', { format: 'txt', content: fragment })),
    );
    const id = app.submit(
      'Пенёк, сохрани в TXT следующие две строки дословно.\n' + fragment,
      41,
      undefined,
      41,
    );
    await app.trace(id, 19000, 41);
    expect(events).toContain('messages.markAsRead');
    expect(events).toContain('messages.setActivity');
    expect(upload).toHaveBeenCalledOnce();
    expect(Buffer.from(upload.mock.calls[0]![1].bytes).toString()).toBe(fragment);
    expect(app.sends).toHaveLength(1);
    expect(app.sends[0]).toMatchObject({
      peer_id: 41,
      attachments: [{ type: 'doc', doc: { owner_id: -314, id: 11 } }],
    });
  } finally {
    await app.close();
  }
}, 40000);
