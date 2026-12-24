import type { Database } from 'better-sqlite3';

function restoreRetiredSources(staged: Database, newer: Database) {
  const exists = "SELECT 1 FROM sqlite_schema WHERE name='memory_retired_sources'";
  if (!staged.prepare(exists).get()) return;
  // В исходной БД могла быть предыдущая операция восстановления.
  const carried = newer.prepare(exists).get()
    ? 'UNION SELECT message_id FROM memory_retired_sources'
    : '';
  const retired = newer.prepare(`
    SELECT m.id,m.chat_id,m.platform_message_id,c.generation,coalesce(p.number,0) AS conversation
    FROM (SELECT latest AS id FROM memory_facts WHERE current=0 ${carried}) s
    JOIN messages m ON m.id=s.id JOIN chat_connections c ON c.chat_id=m.chat_id
    LEFT JOIN private_context_messages p ON p.message_id=m.id`);
  // При наличии записи в снимке достаточно её прежней версии. Даже если
  // одно из обещаний отменено, другие факты той же реплики остаются доступны.
  const retire = staged.prepare(`
    INSERT OR IGNORE INTO memory_retired_sources(message_id)
    SELECT m.id FROM messages m JOIN chat_connections c ON c.chat_id=m.chat_id
    LEFT JOIN private_context_messages p ON p.message_id=m.id
    WHERE m.id=@id AND m.chat_id=@chat_id AND m.platform_message_id=@platform_message_id
      AND c.generation=@generation AND coalesce(p.number,0)=@conversation
      AND NOT EXISTS(SELECT 1 FROM memory_sources WHERE message_id=m.id)`);
  for (const row of retired.iterate()) retire.run(row);
}

function reconcileFacts(staged: Database, newer: Database) {
  const state = newer
    .prepare(
      'SELECT current FROM memory_facts WHERE chat_id=@chat_id AND generation=@generation AND conversation=@conversation AND fingerprint=@fingerprint',
    )
    .pluck();
  const supersede = staged.prepare('UPDATE memory_facts SET current=0 WHERE id=? AND current=1');
  const sources = staged.prepare<
    [number],
    { id: number }
  >(`SELECT DISTINCT m.id,m.chat_id,m.platform_message_id,m.user_id,
      m.author_name,m.timestamp,m.text,m.reply_to_message_id FROM memory_sources s
    JOIN messages m ON m.id=s.message_id WHERE s.fact=?`);
  const unchanged = newer.prepare(`SELECT 1 FROM personal_visible_messages
    WHERE id=@id AND chat_id=@chat_id AND platform_message_id=@platform_message_id
      AND user_id=@user_id AND author_name=@author_name AND timestamp=@timestamp
      AND text=@text AND reply_to_message_id IS @reply_to_message_id
      AND role='user' AND purpose='conversation' AND sender_bot IS NOT 1`);
  const mismatches = new Set<number>();
  const remove = staged.prepare('DELETE FROM memory_facts WHERE id=?');
  const query = staged.prepare<[number], { id: number; current: number }>(
    'SELECT id,chat_id,generation,conversation,fingerprint,current FROM memory_facts WHERE id>? ORDER BY id LIMIT 256',
  );
  let after = 0;
  for (;;) {
    const batch = query.all(after);
    if (!batch.length) break;
    for (const row of batch) {
      after = row.id;
      const current = state.get(row);
      if (current === row.current) continue;
      // Связь с прежней версией исключает старое обещание из свободных цитат.
      // Содержимое поправки, сделанной после снимка, в архив не переносим.
      if (current === 0) {
        supersede.run(row.id);
        continue;
      }
      // Проверяем каждую реплику до удаления ссылок на исходные сообщения.
      for (const source of sources.all(row.id)) {
        if (!unchanged.get(source)) mismatches.add(source.id);
      }
      remove.run(row.id);
    }
  }
  // Триггер на расхождение удаляет и соседние факты с общим источником.
  // Откладываем его до завершения проверки всех ссылок снимка.
  if (mismatches.size)
    staged
      .prepare(
        `INSERT OR IGNORE INTO recap_recovery_sources
      (message_id,chat_id,generation,outcome)
      SELECT m.id,m.chat_id,c.generation,'mismatch'
      FROM json_each(?) j JOIN messages m ON m.id=j.value JOIN chat_connections c USING(chat_id)`,
      )
      .run(JSON.stringify([...mismatches]));
}

function restoreReflectionCursor(staged: Database, newer: Database) {
  // Снимок мог быть сделан после наблюдения, но до отправки на свёртку.
  // Не повторяем уже оплаченную работу. Ограничиваем отметку записями снимка,
  // иначе следующий AUTOINCREMENT может оказаться меньше неё.
  const reflections = "SELECT 1 FROM sqlite_schema WHERE name='memory_reflections'";
  if (!staged.prepare(reflections).get() || !newer.prepare(reflections).get()) return;
  const sent = newer.prepare(
    'SELECT chat_id,generation,conversation,through_id FROM memory_reflections WHERE position=0',
  );
  const advance = staged.prepare(`
    INSERT INTO memory_reflections(chat_id,generation,conversation,position,through_id)
    SELECT chat_id,generation,conversation,0,max(id) FROM memory_facts
    WHERE chat_id=@chat_id AND generation=@generation AND conversation=@conversation
      AND current=1 AND id<=@through_id
    GROUP BY chat_id,generation,conversation
    ON CONFLICT(chat_id,generation,conversation,position) DO UPDATE
    SET through_id=max(through_id,excluded.through_id)`);
  for (const row of sent.iterate()) advance.run(row);
}

export function restoreMemory(staged: Database, newer: Database) {
  const table = "SELECT 1 FROM sqlite_schema WHERE name='memory_facts'";
  if (!staged.prepare(table).get()) return;
  if (!newer.prepare(table).get()) {
    staged.exec('DELETE FROM memory_facts');
    return;
  }
  reconcileFacts(staged, newer);
  restoreRetiredSources(staged, newer);
  restoreReflectionCursor(staged, newer);
}
