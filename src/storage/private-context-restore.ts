import type { Database } from 'better-sqlite3';
import type { ChatId } from '../contracts';
import { BackupFailure } from './database-backup';
import { erasePrivateContext } from './private-contexts';

interface Head {
  chatId: ChatId;
  generation: number;
  active: number;
  highest: number;
  revision: number;
}

const heads =
  'SELECT chat_id AS chatId,generation,active,highest,revision FROM private_context_heads';
const present = (db: Database) =>
  db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='private_context_heads'")
    .get();

// Снимок удостоверяет содержание, но не доказывает, что собеседник оставил разговор.
// Последний выданный номер, выбор и список действующих номеров берём из свежей БД.
export function reconcilePrivateContexts(staged: Database, newer: Database) {
  if (!present(staged)) {
    if (present(newer)) throw new BackupFailure('untrusted_source');
    return;
  }
  if (!staged.inTransaction || !newer.inTransaction || !newer.readonly)
    throw new BackupFailure('untrusted_source');
  const saved = staged.prepare(heads).all() as Head[];
  if (!present(newer)) {
    if (saved.length) throw new BackupFailure('untrusted_source');
    return;
  }
  staged.exec('DELETE FROM private_context_confirmations');
  // Первый личный разговор мог появиться позже снимка у уже известного собеседника.
  const add =
    staged.prepare(`INSERT OR IGNORE INTO private_context_heads(chat_id,generation,active,highest,revision)
  SELECT chat_id,generation,@active,@highest,@revision FROM chat_connections WHERE chat_id=@chatId AND generation=@generation`);
  for (const head of newer.prepare(heads).iterate() as Iterable<Head>) {
    if (add.run(head).changes) saved.push(head);
  }
  const fresh = newer.prepare(heads + ' WHERE chat_id=@chatId AND generation=@generation');
  const current = newer.prepare(
    'SELECT number,title,created_at AS createdAt,revision FROM private_contexts WHERE chat_id=@chatId AND generation=@generation',
  );
  const savedNumbers = staged
    .prepare('SELECT number FROM private_contexts WHERE chat_id=@chatId AND generation=@generation')
    .pluck();
  const update = staged.prepare(
    'UPDATE private_context_heads SET active=@active,highest=@highest,revision=@revision WHERE chat_id=@chatId AND generation=@generation',
  );
  const insert =
    staged.prepare(`INSERT INTO private_contexts(chat_id,generation,number,title,created_at,revision)
   VALUES(@chatId,@generation,@number,@title,@createdAt,@revision)
   ON CONFLICT(chat_id,generation,number) DO UPDATE SET title=excluded.title,revision=excluded.revision`);
  for (const previous of saved) {
    const head = fresh.get(previous) as Head | undefined;
    if (!head || head.highest < previous.highest || head.revision < previous.revision)
      throw new BackupFailure('untrusted_source');
    const entries = current.all(head) as {
      number: number;
      title: string;
      createdAt: number;
      revision: number;
    }[];
    const live = new Set(entries.map((item) => item.number));
    if (!live.has(head.active)) throw new BackupFailure('untrusted_source');
    for (const number of savedNumbers.all(previous) as number[]) {
      if (!live.has(number)) erasePrivateContext(staged, { ...previous, number });
    }
    update.run(head);
    for (const row of entries) insert.run({ ...head, ...row });
  }
  const checkNote = newer.prepare(
    'SELECT 1 FROM private_context_notes WHERE id=@id AND chat_id=@chat_id AND generation=@generation AND number=@number AND text=@text AND through_id=@through_id',
  );
  const remove = staged.prepare('DELETE FROM private_context_notes WHERE id=?');
  for (const row of staged.prepare('SELECT * FROM private_context_notes').all() as { id: number }[])
    if (!checkNote.get(row)) remove.run(row.id);
}

export function restorePrivateReminders(staged: Database, newer: Database) {
  if (!present(staged) || !present(newer)) return;
  const insert =
    staged.prepare(`INSERT OR IGNORE INTO private_context_reminders(reminder_id,chat_id,generation,number)
   SELECT r.id,r.chat_id,r.generation,c.number FROM personal_reminders r JOIN private_contexts c USING(chat_id,generation)
   WHERE r.chat_id=@chat_id AND r.generation=@generation AND r.id=@reminder_id AND c.number=@number`);
  for (const row of newer.prepare('SELECT * FROM private_context_reminders').iterate())
    insert.run(row);
}
