import assert from 'node:assert/strict';
import { openStorage } from '../../../dist/storage/storage.js';
import { lifecycleBackend } from '../../../dist/storage/lifecycle-store.js';
import Database from 'better-sqlite3';

const [action, path] = process.argv.slice(2);
const chat = 'vk:116';
if (action === 'seed') {
  const storage = await openStorage(path);
  try {
    const life = lifecycleBackend(storage);
    const scope = life.apply(life.begin(chat), { confidence: 'confirmed', bot: 'present' }).scope;
    await storage.messages.append(scope, {
      chatId: chat,
      messageId: '1',
      userId: 'vk:42',
      authorName: '',
      role: 'user',
      text: 'проверка',
      timestamp: Date.now(),
    });
  } finally {
    await storage.close();
  }
} else {
  const db = new Database(path, { fileMustExist: true });
  try {
    assert.equal(
      db
        .prepare("SELECT count(*) FROM messages WHERE chat_id=? AND platform_message_id='1'")
        .pluck()
        .get(chat),
      1,
    );
    assert.equal(db.pragma('quick_check', { simple: true }), 'ok');
  } finally {
    db.close();
  }
}
