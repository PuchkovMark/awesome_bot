import { expect, test } from 'vitest';
import { actionFixture, toolCall } from './helpers/application-chat-actions';
import { mention } from './helpers/application-response-fixture';

test('запрос списка не отправляет файлы, повторная отправка следует показанным номерам после рестарта', async () => {
  const f = await actionFixture(['mixedAttachments']);
  try {
    const source = f.submit('Зал', 42, undefined, undefined, false, undefined, [
      { type: 'doc', doc: { id: 5, owner_id: 42, title: 'Программа', ext: 'pdf' } },
      { type: 'photo', photo: { id: 6, owner_id: 42 } },
      { type: 'video', video: { id: 7, owner_id: 42 } },
    ]);
    await f.journaled(source);
    f.complete
      .mockResolvedValueOnce(toolCall('search_attachments', { caption: 'Зал' }))
      .mockImplementationOnce(async (req) => {
        const data = JSON.parse(req.messages.find((m) => m.role === 'tool')?.text ?? '{}');
        expect(data.found).toBe(3);
        expect(JSON.stringify(data)).not.toContain('42:5');
        return toolCall('show_attachments', {
          refs: data.items.map((item: { ref: string }) => item.ref),
        });
      });
    const first = f.submit(mention + ' Найди материалы про зал');
    expect((await f.trace(first)).payload.publication.status).toBe('delivered');
    expect(f.requests).toEqual([]);
    expect(f.sends[0]?.text).toContain('1. Программа.pdf');
    expect(f.sends[0]?.text).toContain('3. видео');
    const target = f.sends[0]!;
    await f.restart(true);
    f.complete.mockResolvedValueOnce(
      toolCall('send_attachments', { shown: [2, 1, 3], caption: '🌅' }),
    );
    const second = f.submit(mention + ' Пришли фото, PDF и ролик', 41, target);
    expect((await f.trace(second)).payload.publication.status).toBe('delivered');
    expect(f.requests).toMatchObject([
      {
        kind: 'publish',
        text: '🌅',
        target: String(second),
        attachments: [
          { kind: 'photo', messageId: String(source), position: 2, reference: '42:6' },
          { kind: 'doc', position: 1, reference: '42:5' },
          { kind: 'video', position: 3, reference: '42:7' },
        ],
      },
    ]);
    expect(f.sends).toHaveLength(1);
  } finally {
    await f.close();
  }
});
