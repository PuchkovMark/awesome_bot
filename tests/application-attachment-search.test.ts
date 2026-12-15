import { expect, test } from 'vitest';
import { parseVkAttachments } from '../src/channels/vk/normalize';
import { searchAttachments, verifyAttachments } from '../src/storage/message-attachments';
import { searchStorage } from './helpers/search-storage';
import { scopeFor } from './helpers/connection-scope';

test('имя документа и ссылки на фото и видео исключают закрытые адреса, пути и ключи', () => {
  const secret = { url: 'https://secret.test/photo', access_key: 'private' };
  expect(
    parseVkAttachments([
      { type: 'doc', doc: { owner_id: 7, id: 2, title: 'Программа', ext: 'PDF', ...secret } },
      { type: 'photo', photo: { owner_id: -73, id: 3, ...secret } },
      { type: 'video', video: { owner_id: 7, id: 4, ...secret } },
      { type: 'doc', doc: { title: '/private/file' } },
      { type: 'doc', doc: { title: 'https://secret.test/photo' } },
      { type: 'video', video: { id: 4, ...secret } },
    ]),
  ).toEqual([
    { kind: 'doc', name: 'Программа.pdf', reference: '7:2' },
    { kind: 'photo', reference: '-73:3' },
    { kind: 'video', reference: '7:4' },
    { kind: 'doc' },
    { kind: 'doc' },
    { kind: 'video' },
  ]);
});

test('все условия сочетаются в одном снимке. Скрытые источники не попадают в счёт', async () => {
  const f = await searchStorage();
  try {
    const other = scopeFor(f.storage, 'vk:other');
    const append = async (messageId: string, authorName: string, text: string, scope = f.scope) =>
      (
        await f.storage.messages.append(scope, {
          chatId: scope.chatId,
          userId: authorName === 'Аня' ? 'vk:a' : 'vk:b',
          messageId,
          authorName,
          text,
          role: 'user',
          senderBot: false,
          isGroupChat: true,
          timestamp: Date.UTC(2026, 11, Number(messageId)),
          attachmentCount: 4,
          attachmentMetadata: [
            { kind: 'doc', name: 'Программа.PDF', position: 1, reference: '7:2' },
            { kind: 'photo', position: 3, reference: '7:3' },
            { kind: 'video', position: 4, reference: '7:4' },
          ],
        })
      ).id;
    await append('1', 'Аня', 'Зал');
    const id = await append('2', 'Аня', 'Зал');
    const cutoffId = await append('3', 'Анна', '');
    await append('2', 'Аня', 'Зал', other);
    await append('4', 'Аня', 'Зал');
    await f.reopen();
    const options = {
      cutoffId,
      authorName: 'аня',
      from: Date.UTC(2026, 11, 2),
      to: Date.UTC(2026, 11, 4),
    };
    const docs = searchAttachments(f.storage, f.scope, {
      ...options,
      filename: 'грамма.pdf',
      caption: 'зАЛ',
    });
    expect(docs).toMatchObject({
      found: 1,
      rows: [{ id, kind: 'doc', name: 'Программа.PDF', author: 'Аня', position: 1 }],
    });
    expect(
      searchAttachments(f.storage, f.scope, { ...options, kind: 'photo', author: 'vk:a' }).found,
    ).toBe(1);
    expect(
      searchAttachments(f.storage, f.scope, { cutoffId, kind: 'doc', filename: 'Программа' }).found,
    ).toBe(3);
    expect(
      searchAttachments(f.storage, f.scope, { cutoffId, kind: 'video', caption: 'Зал' }).found,
    ).toBe(2);
    expect(
      searchAttachments(f.storage, f.scope, { cutoffId, reply: '3' }).rows.map((x) => x.position),
    ).toEqual([1, 3, 4]);
    expect(verifyAttachments(f.storage, f.scope, docs.rows)).toBe(true);
    expect(verifyAttachments(f.storage, scopeFor(f.storage, 'vk:other'), docs.rows)).toBe(false);
    f.transact((db) => db.prepare('DELETE FROM messages WHERE id=?').run(id));
    expect(searchAttachments(f.storage, f.scope, options).found).toBe(0);
    expect(verifyAttachments(f.storage, f.scope, docs.rows)).toBe(false);
    expect(
      f.transact((db) =>
        db.prepare('SELECT 1 FROM message_attachments WHERE message_id=?').get(id),
      ),
    ).toBeUndefined();
  } finally {
    await f.close();
  }
});
