import type { Database } from 'better-sqlite3';

/** Синтетические заявки за текущие сутки, без вмешательства в счётчики модели. */
export function documentUsage(
  app: { db: Database; start: number },
  peer: number,
  count: number,
  exempt = false,
) {
  const chat = 'vk:' + peer;
  const generation = app.db
    .prepare('SELECT generation FROM chat_connections WHERE chat_id=?')
    .pluck()
    .get(chat);
  if (typeof generation !== 'number') throw Error('missing_chat');
  app.db.transaction(() => {
    const insert = app.db.prepare('INSERT INTO document_processing_quota VALUES (?,?,?,?,?,?)');
    for (let i = 0; i < count; i++)
      insert.run(-1 - i, chat, generation, 'vk:' + (41 + Math.floor(i / 10)), app.start, app.start);
    if (exempt)
      app.db
        .prepare('INSERT INTO document_quota_exceptions(chat_id,generation) VALUES(?,?)')
        .run(chat, generation);
  })();
}
