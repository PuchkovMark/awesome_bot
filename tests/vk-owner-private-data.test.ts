import { expect, test } from 'vitest';
import Database from 'better-sqlite3';
import { penekVkApi } from '../src/channels/vk/private-bridge';
import { ownerFixture } from './helpers/owner-vk-fixture';
import { storageFixture } from './helpers/storage-fixture';

test('одноимённые файлы, три адресата, скрытые цитаты. Технические таблицы не содержат текст, имена и байты', async () => {
  const files = storageFixture();
  const f = await ownerFixture(files.path);
  const db = new Database(files.path, { readonly: true });
  try {
    const first = await f.send('маркерличный', undefined, 81);
    const open = await f.messages.input(f.store.next()!, f.store, f.guard);
    expect(open).toMatchObject({
      text: first.m.text,
      files: [{ name: 'Личный файл.txt', data: Buffer.from('байты 81').toString('base64') }],
    });
    const second = await f.send('Codex, маркерработы', undefined, 82);
    expect(f.submit.mock.calls[0]?.[0]).toMatchObject({
      text: second.m.text,
      files: [{ name: 'Личный файл.txt', data: Buffer.from('байты 82').toString('base64') }],
    });
    const third = await f.send('Пенёк, маркербота', f.sent.at(-1), 83);
    expect(third.result).toBeUndefined();
    expect(f.download).toHaveBeenCalledTimes(2);
    const chosen = await f.send('Пенёк', f.sent.at(-1));
    expect(chosen.result).toMatchObject({
      cmid: third.m.cmid,
      reply: undefined,
      hasReply: false,
      attachments: [{ reference: '73:83' }],
    });
    expect(f.store.hidden(first.m.cmid)).toBe(true);
    expect(f.store.hidden(second.m.cmid)).toBe(true);
    expect(f.store.hidden(third.m.cmid)).toBe(false);
    const api = penekVkApi(f.api, f.store);
    const visible = await api.request(
      'messages.getByConversationMessageId',
      {
        peer_id: 73,
        conversation_message_ids: [first.m.cmid, second.m.cmid, third.m.cmid].join(','),
      },
      f.guard,
    );
    expect(visible).toEqual({
      items: [
        expect.objectContaining({
          conversation_message_id: third.m.cmid,
          reply_message: undefined,
        }),
      ],
    });
    expect(JSON.stringify(visible)).not.toMatch(/маркерличный|маркерработы|Ответ по задаче/u);
    for (const table of [
      'vk_owner_routes',
      'vk_owner_parts',
      'vk_private_routes',
      'vk_private_deliveries',
      'messages',
      'routing_diagnostics',
      'response_traces',
    ]) {
      const data = JSON.stringify(db.prepare('SELECT * FROM ' + table).all());
      expect(data).not.toMatch(/маркер|Личный файл|Кабинет|байты/u);
      for (const id of [81, 82, 83])
        expect(data).not.toContain(Buffer.from('байты ' + id).toString('base64'));
    }
  } finally {
    db.close();
    await f.close();
    files.cleanup();
  }
});
