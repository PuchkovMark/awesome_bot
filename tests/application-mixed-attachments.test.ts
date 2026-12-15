import { expect, test, vi } from 'vitest';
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
test.each(['thumbnail', 'original_document', 'unknown'] as const)(
  'точная форма выбранного фото без подмены — %s',
  async (mode) => {
    const f = await actionFixture(['mixedAttachments']);
    try {
      const source = f.submit('Фото у пруда', 42, undefined, undefined, false, undefined, [
        { type: 'photo', photo: { id: 12, owner_id: 42 } },
      ]);
      await f.journaled(source);
      const format = mode === 'thumbnail' ? 'thumbnail' : 'original_document';
      f.complete
        .mockResolvedValueOnce(
          toolCall('search_attachments', { kind: 'photo', reply: true, purpose: 'send' }),
        )
        .mockImplementationOnce(async (req) => {
          const data = JSON.parse(req.messages.find((m) => m.role === 'tool')?.text ?? '{}');
          return toolCall('send_attachments', { refs: [data.items[0].ref], format });
        });
      f.answers.push({
        status:
          mode === 'unknown' ? 'unknown' : mode === 'original_document' ? 'rejected' : 'confirmed',
        messageId: '901',
      });
      const id = f.submit(
        mention +
          (format === 'thumbnail'
            ? ' Хватит уменьшенного изображения, закинь сюда'
            : ' Пришли мне оригинал документом'),
        41,
        f.message(source),
      );
      await f.trace(id);
      expect(f.requests).toMatchObject([
        {
          target: String(id),
          attachments: [
            { kind: 'photo', position: 1, messageId: String(source), reference: '42:12', format },
          ],
        },
      ]);
      if (mode === 'original_document') {
        expect(f.sends).toHaveLength(1);
        expect(f.sends[0]?.text).toContain('Прислать доступную копию?');
      } else expect(f.sends).toHaveLength(0);
      if (mode === 'unknown') {
        expect(f.db.prepare('SELECT state FROM reply_actions').pluck().get()).toBe('unknown');
        await f.restart(true);
        f.answers.push({ status: 'confirmed', messageId: '901' });
        f.db.prepare('UPDATE reply_actions SET next_check=0').run();
        await vi.waitFor(() => expect(f.requests).toHaveLength(2), { timeout: 8500 });
        expect(f.requests[1]).toEqual({ ...f.requests[0], reconcileOnly: true });
        expect(f.db.prepare('SELECT state,arguments FROM reply_actions').get()).toEqual({
          state: 'confirmed',
          arguments: null,
        });
        expect(
          f.db
            .prepare("SELECT attachment_count FROM messages WHERE platform_message_id='901'")
            .pluck()
            .get(),
        ).toBe(1);
        expect(f.sends).toHaveLength(0);
      }
    } finally {
      await f.close();
    }
  },
  18000,
);

test.each([
  'Покажи, кто кидал этот файл',
  'Дай ссылку на фото',
  'Покажи список фотографий',
  'Скажи, кто написал «пришли фото»',
  'Покажи, кто прислал фото',
])('запрос сведений об источнике не разрешает прикрепить файл — %s', async (question) => {
  const f = await actionFixture(['mixedAttachments']);
  try {
    const source = f.submit('Фото у пруда', 42, undefined, undefined, false, undefined, [
      { type: 'photo', photo: { id: 12, owner_id: 42 } },
    ]);
    await f.journaled(source);
    f.complete
      .mockResolvedValueOnce(toolCall('search_attachments', { kind: 'photo', reply: true }))
      .mockImplementationOnce(async (req) => {
        const data = JSON.parse(req.messages.find((m) => m.role === 'tool')?.text ?? '{}');
        return toolCall('send_attachments', { refs: [data.items[0].ref] });
      });
    const id = f.submit(mention + ' ' + question, 41, f.message(source));
    await f.trace(id);
    const read = f.complete.mock.calls[1]?.[0].messages.find((message) => message.role === 'tool');
    expect(JSON.parse(read?.text ?? '{}')).toMatchObject({
      found: 1,
      items: [{ ref: expect.any(String) }],
    });
    expect(f.requests).toEqual([]);
  } finally {
    await f.close();
  }
});

test.each(['неверный номер', 'ссылка на первый', 'верный номер'])(
  'действие ограничено показанным выбором участника — %s',
  async (mode) => {
    const f = await actionFixture(['mixedAttachments']);
    try {
      for (const [id, caption] of [
        [6, 'Зал справа'],
        [5, 'Зал слева'],
      ] as const) {
        const source = f.submit(caption, 42, undefined, undefined, false, undefined, [
          { type: 'photo', photo: { id, owner_id: 42 } },
        ]);
        await f.journaled(source);
      }
      f.complete
        .mockResolvedValueOnce(toolCall('search_attachments', { caption: 'Зал' }))
        .mockImplementationOnce(async (req) => {
          const data = JSON.parse(req.messages.find((m) => m.role === 'tool')?.text ?? '{}');
          return toolCall('show_attachments', {
            refs: data.items.map((item: { ref: string }) => item.ref),
          });
        });
      const first = f.submit(mention + ' Найди фото зала');
      await f.trace(first);
      const target = f.sends.at(-1)!;
      expect(target.text).toMatch(/1\. фото .*Зал слева\n2\. фото .*Зал справа/u);
      if (mode === 'ссылка на первый') {
        f.complete
          .mockResolvedValueOnce(toolCall('search_attachments', { caption: 'слева' }))
          .mockImplementationOnce(async (req) => {
            const data = JSON.parse(req.messages.find((m) => m.role === 'tool')?.text ?? '{}');
            expect(data.found).toBe(1);
            return toolCall('send_attachments', { refs: [data.items[0].ref] });
          });
      } else {
        f.complete.mockResolvedValueOnce(
          toolCall('send_attachments', { shown: [mode === 'верный номер' ? 2 : 1] }),
        );
      }
      const second = f.submit(mention + ' Пришли второе фото', 41, target);
      await f.trace(second);
      if (mode === 'верный номер') {
        expect(f.requests).toMatchObject([
          { attachments: [{ kind: 'photo', position: 1, reference: '42:6' }] },
        ]);
      } else {
        expect(f.sends.at(-1)?.text).toContain('Уточни');
        expect(f.requests).toEqual([]);
      }
    } finally {
      await f.close();
    }
  },
  20000,
);

test.each(['свой источник', 'подмена источника', 'нет точной цели'])(
  'ссылка для отправки сверяется с целью реплики — %s',
  async (scenario) => {
    const f = await actionFixture(['mixedAttachments']);
    try {
      const attach = (title: string, id: number) =>
        f.submit(title, 42, undefined, undefined, false, undefined, [
          { type: 'doc', doc: { id, owner_id: 42, title, ext: 'pdf' } },
        ]);
      const first = attach('Бланк 15', 15);
      await f.journaled(first);
      const second = attach('Бланк 16', 16);
      await f.journaled(second);
      const caption = scenario === 'нет точной цели' ? 'Бланк' : 'Бланк 15';
      f.complete
        .mockResolvedValueOnce(toolCall('search_attachments', { caption, purpose: 'send' }))
        .mockImplementationOnce(async (req) => {
          const data = JSON.parse(req.messages.find((m) => m.role === 'tool')?.text ?? '{}');
          expect(data.found).toBe(scenario === 'нет точной цели' ? 2 : 1);
          return toolCall('send_attachments', { refs: [data.items[0].ref] });
        });
      const parent =
        scenario === 'нет точной цели'
          ? undefined
          : f.message(scenario === 'свой источник' ? first : second);
      const id = f.submit('[club314|Пенёк] Пришли сам файл, бланк 15', 41, parent);
      await f.trace(id);
      if (scenario === 'свой источник') {
        expect(f.requests).toMatchObject([
          {
            kind: 'publish',
            target: String(id),
            attachments: [{ kind: 'doc', messageId: String(first), reference: '42:15' }],
          },
        ]);
      } else {
        expect(f.requests).toEqual([]);
        expect(f.sends.at(-1)?.text).toContain('Уточни');
      }
    } finally {
      await f.close();
    }
  },
);
