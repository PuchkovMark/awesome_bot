import assert from 'node:assert/strict';
import { once } from 'node:events';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { runProcess } from './dist/app/cli.js';
import { resolveApplicationChat } from './dist/app/setup.js';
import { createVkApi } from './dist/channels/vk/api.js';
import Database from 'better-sqlite3';

const round = process.argv[2];
const path = process.env.DATABASE_PATH;
const dir = dirname(path);
const marker = (name) => writeFileSync(join(dir, name), '');
const message = {
  peer_id: 73,
  from_id: 73,
  conversation_message_id: 1,
  text: '[club314|Бот] Вопрос 116',
  date: Math.floor(Date.now() / 1000),
  out: 0,
};
const api = createVkApi(314, async (method) => {
  switch (method) {
    case 'users.get':
      return [{ id: 73, first_name: 'Тест' }];
    case 'messages.getByConversationMessageId':
      return { items: [message] };
    case 'messages.getConversationsById':
      return {
        items: [{ peer: { id: 73 }, can_write: { allowed: true }, chat_settings: { state: 'in' } }],
      };
    case 'messages.isMessagesFromGroupAllowed':
      return { is_allowed: 1 };
    case 'messages.getConversationMembers':
      return { items: [{ member_id: -314 }] };
    case 'messages.setActivity':
      return 1;
    default:
      throw Error('Unexpected virtual VK call: ' + method);
  }
});
const transport = {
  async run(listener, signal) {
    const stopped = once(signal, 'abort');
    const checkpoint = listener.openCheckpoint();
    listener.onReady();
    if (round === 'first') {
      assert.equal(checkpoint.position, null);
      await resolveApplicationChat({ databasePath: path, ownerId: 'vk:73' }, 'vk:73', 'new');
      assert.notEqual(
        await listener.onUpdates([{ type: 'message_new', group_id: 314, object: { message } }]),
        false,
      );
      checkpoint.acceptPage('116');
    } else {
      assert.equal(checkpoint.position, '116');
      const db = new Database(path, { readonly: true });
      try {
        assert.equal(
          db
            .prepare("SELECT count(*) FROM messages WHERE chat_id='vk:73' AND role='user'")
            .pluck()
            .get(),
          1,
        );
        assert.equal(
          db.prepare("SELECT timezone FROM chats WHERE chat_id='vk:73'").pluck().get(),
          'UTC',
        );
        assert.ok(
          db
            .prepare("SELECT 1 FROM chat_participants WHERE chat_id='vk:73' AND user_id='vk:116'")
            .get(),
        );
        assert.ok(db.prepare("SELECT 1 FROM queue_jobs WHERE outcome='interrupted'").get());
        marker('reopened');
      } finally {
        db.close();
      }
    }
    await stopped;
  },
};
const result = await runProcess(['start'], {
  dependencies: {
    vk: { api, transport },
    client: {
      async complete(request) {
        const db = new Database(path, { fileMustExist: true });
        try {
          db.prepare("UPDATE chats SET timezone='UTC' WHERE chat_id='vk:73'").run();
          db.prepare(
            "INSERT INTO chat_participants(chat_id,user_id,role,status) VALUES ('vk:73','vk:116','unknown','unknown')",
          ).run();
        } finally {
          db.close();
        }
        marker('active');
        await once(request.signal, 'abort');
        return { kind: 'complete', text: 'Тест', usage: { input: 1, output: 1 } };
      },
    },
  },
});
process.exitCode = result;
