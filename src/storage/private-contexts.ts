import { createHash, randomBytes } from 'node:crypto';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, UserId } from '../contracts';
import type { ConversationCommand, ConversationResult } from '../core/context/private-conversation';
import { conversationPageSize } from '../core/context/private-conversation';
import { historyBounds } from './history-retention-store';
import { dimensions } from './private-context-memory';
import { requireInput } from './validation';

const missing = 'Разговор недоступен. Посмотри номера в списке /контексты.';
const notice = (text: string): ConversationResult => ({ kind: 'notice', text });
type Key = Pick<ConnectionScope, 'chatId' | 'generation'> & { number: number };
type Details = {
  title: string;
  messages: number;
  attachments: number;
  reminders: number;
  revision: number;
  last: number;
  note: number;
  latestReminder: number;
  preparedFiles: number;
  preparedAnswers: number;
};
function fingerprint(entry: Details) {
  return createHash('sha256').update(JSON.stringify(entry)).digest('hex');
}
export function details(db: Database, key: Key) {
  return db
    .prepare(
      `SELECT title,revision,
  (SELECT count(*) FROM private_context_messages p JOIN messages m ON m.id=p.message_id WHERE p.chat_id=@chatId AND p.generation=@generation AND p.number=@number AND m.purpose='conversation') AS messages,
  (SELECT coalesce(sum(m.attachment_count),0) FROM private_context_messages p JOIN messages m ON m.id=p.message_id WHERE p.chat_id=@chatId AND p.generation=@generation AND p.number=@number) AS attachments,
  (SELECT coalesce(max(m.id),0) FROM private_context_messages p JOIN messages m ON m.id=p.message_id WHERE p.chat_id=@chatId AND p.generation=@generation AND p.number=@number AND m.purpose='conversation') AS last,
  (SELECT count(*) FROM private_context_reminders p JOIN personal_reminders r ON r.id=p.reminder_id WHERE p.chat_id=@chatId AND p.generation=@generation AND p.number=@number AND r.state IN ('draft','pending')) AS reminders,
  (SELECT coalesce(max(reminder_id),0) FROM private_context_reminders WHERE ${dimensions}) AS latestReminder,
  (SELECT count(*) FROM document_request_files d JOIN queue_jobs j ON j.id=d.job_id
   JOIN private_context_messages p ON p.message_id=j.message_id WHERE p.chat_id=@chatId AND p.generation=@generation AND p.number=@number) AS preparedFiles,
  (SELECT count(*) FROM document_requests r JOIN queue_jobs j ON j.id=r.job_id
   JOIN private_context_messages p ON p.message_id=j.message_id WHERE p.chat_id=@chatId AND p.generation=@generation AND p.number=@number
     AND r.result_text IS NOT NULL) AS preparedAnswers,
  (SELECT coalesce(max(id),0) FROM private_context_notes WHERE ${dimensions}) AS note
  FROM private_contexts WHERE ${dimensions}`,
    )
    .get(key) as Details | undefined;
}

function select(db: Database, key: Key) {
  db.prepare(
    `UPDATE private_context_heads SET active=@number,revision=revision+1,highest=max(highest,@number)
 WHERE chat_id=@chatId AND generation=@generation AND active<>@number`,
  ).run(key);
}

function openEmpty(db: Database, scope: ConnectionScope, now: number, title?: string) {
  const number = db
    .prepare('SELECT highest+1 FROM private_context_heads WHERE chat_id=? AND generation=?')
    .pluck()
    .get(scope.chatId, scope.generation) as number;
  requireInput(Number.isSafeInteger(number));
  const label = title ?? 'Разговор №' + number;
  db.prepare(
    'INSERT INTO private_contexts(chat_id,generation,number,title,created_at) VALUES(?,?,?,?,?)',
  ).run(scope.chatId, scope.generation, number, label, now);
  select(db, { ...scope, number });
  return { kind: 'opened', number, title: label } as const;
}

export function erasePrivateContext(db: Database, key: Key) {
  requireInput(db.inTransaction);
  // Сначала находим производные ответы, пока удаление оригиналов не убрало рёбра графа.
  db.exec('CREATE TEMP TABLE private_erasure(id INTEGER PRIMARY KEY)');
  try {
    db.prepare(
      `WITH RECURSIVE affected(id) AS (
     SELECT message_id FROM private_context_messages WHERE ${dimensions}
     UNION SELECT s.answer_id FROM personal_answer_sources s JOIN affected a ON a.id=s.source_id
       JOIN messages m ON m.id=s.answer_id AND m.chat_id=@chatId AND m.role='assistant'
   ) INSERT OR IGNORE INTO private_erasure SELECT id FROM affected`,
    ).run(key);
    db.prepare(
      `INSERT OR IGNORE INTO history_deleted_inputs
     SELECT chat_id,?,platform_message_id FROM messages WHERE id IN (SELECT id FROM private_erasure) AND role='user'`,
    ).run(key.generation);
    db.prepare(
      `DELETE FROM personal_reminders WHERE id IN (SELECT reminder_id FROM private_context_reminders WHERE ${dimensions})`,
    ).run(key);
    db.prepare(
      `DELETE FROM profile_facts WHERE chat_id=? AND source_kind<>'self' AND source_message_id IN
     (SELECT platform_message_id FROM messages WHERE id IN (SELECT id FROM private_erasure))`,
    ).run(key.chatId);
    db.prepare(
      `DELETE FROM conversation_topics WHERE chat_id=? AND generation=? AND
    (last_input IN (SELECT id FROM private_erasure) OR id IN
    (SELECT topic_id FROM topic_messages WHERE message_id IN (SELECT id FROM private_erasure)))`,
    ).run(key.chatId, key.generation);
    const dependentReads = `SELECT r.message_id FROM private_context_reads r
      JOIN json_each(coalesce(json_extract(r.sources,'$.ids'),r.sources)) s ON s.type='integer'
      JOIN private_erasure e ON e.id=s.value`;
    db.prepare(
      `DELETE FROM queue_jobs WHERE chat_id=? AND (message_id IN (SELECT id FROM private_erasure)
    OR message_id IN (${dependentReads})
    OR id IN (SELECT t.job_id FROM response_traces t JOIN json_each(t.payload,'$.context.messageIds') s JOIN private_erasure e ON e.id=s.value))`,
    ).run(key.chatId);
    db.exec(`DELETE FROM private_context_reads WHERE message_id IN (${dependentReads})`);
    db.exec('DELETE FROM messages WHERE id IN (SELECT id FROM private_erasure)');
    db.prepare('DELETE FROM private_contexts WHERE ' + dimensions).run(key);
  } finally {
    db.exec('DROP TABLE temp.private_erasure');
  }
}

export function applyConversationCommand(
  db: Database,
  scope: ConnectionScope,
  id: number,
  actor: UserId,
  action: ConversationCommand,
  now: number,
): ConversationResult {
  requireInput(db.inTransaction && scope.chatId === actor);
  const head = db
    .prepare(
      `SELECT h.active,h.revision FROM private_context_heads h JOIN chats c USING(chat_id)
  JOIN private_context_messages p USING(chat_id,generation) JOIN messages m ON m.id=p.message_id
  WHERE h.chat_id=? AND h.generation=? AND p.message_id=? AND m.user_id=h.chat_id AND m.sender_bot=0
  AND m.purpose='service_notice' AND m.role='user' AND c.enabled=1 AND c.response_mode<>'silent'`,
    )
    .get(scope.chatId, scope.generation, id) as { active: number; revision: number } | undefined;
  requireInput(head);
  db.prepare('DELETE FROM private_context_confirmations WHERE expires_at<=?').run(now);
  switch (action.kind) {
    case 'invalid':
      return notice(action.hint);
    case 'new':
      return openEmpty(db, scope, now, action.title);
    case 'list': {
      const from = (action.page - 1) * conversationPageSize;
      if (!Number.isSafeInteger(from)) return notice('Такой страницы нет. Открой /контексты.');
      const bounds = historyBounds(db, scope.chatId);
      const items = db
        .prepare(
          `SELECT c.title,c.number,h.active,
    max(c.created_at,coalesce(max(m.timestamp),0)) AS activity
    FROM private_contexts c JOIN private_context_heads h USING(chat_id,generation)
    LEFT JOIN private_context_messages p USING(chat_id,generation,number)
    LEFT JOIN personal_visible_messages m ON m.id=p.message_id AND m.purpose='conversation' AND m.id>? AND m.timestamp>?
    WHERE c.chat_id=? AND c.generation=? GROUP BY c.number ORDER BY activity DESC,c.number DESC LIMIT ? OFFSET ?`,
        )
        .all(
          bounds.clearedThrough,
          bounds.expiredThrough,
          scope.chatId,
          scope.generation,
          conversationPageSize + 1,
          from,
        ) as {
        title: string;
        number: number;
        active: number;
        activity: number;
      }[];
      return items.length
        ? {
            kind: 'list',
            items: items.slice(0, conversationPageSize),
            page: action.page,
            more: items.length > conversationPageSize,
          }
        : notice('Такой страницы нет. Открой /контексты.');
    }
    case 'select': {
      const key = { ...scope, number: action.number };
      const title = db
        .prepare('SELECT title FROM private_contexts WHERE ' + dimensions)
        .pluck()
        .get(key);
      if (typeof title !== 'string') return notice(missing);
      select(db, key);
      return { kind: 'opened', number: key.number, title };
    }
    case 'compress':
      return { kind: 'compress', number: head.active, epoch: head.revision, id };
    case 'delete': {
      const key = { ...scope, number: action.number };
      const entry = details(db, key);
      if (!entry) return notice(missing);
      const code = randomBytes(6).toString('hex');
      db.prepare(`INSERT OR REPLACE INTO private_context_confirmations VALUES(?,?,?,?,?,?,?)`).run(
        scope.chatId,
        scope.generation,
        action.number,
        actor,
        code,
        fingerprint(entry),
        now + 300_000,
      );
      const { title, messages, reminders, attachments } = entry;
      return {
        kind: 'confirm',
        code,
        number: action.number,
        title,
        messages,
        reminders,
        attachments,
      };
    }
    case 'confirm': {
      const row = db
        .prepare(
          `DELETE FROM private_context_confirmations WHERE chat_id=? AND generation=? AND author=? AND code=? AND expires_at>? AND expires_at<=? RETURNING number,fingerprint`,
        )
        .get(scope.chatId, scope.generation, actor, action.code, now, now + 300_000) as
        { number: number; fingerprint: string } | undefined;
      if (!row) return notice('Код неверен или истёк. Снова запроси удаление нужного разговора.');
      const key = { ...scope, number: row.number };
      const entry = details(db, key);
      if (!entry || fingerprint(entry) !== row.fingerprint)
        return notice(
          'Состав разговора изменился. Проверь его ещё раз командой /удалить-контекст ' +
            row.number +
            '.',
        );
      const opened = head.active === row.number ? openEmpty(db, scope, now).number : undefined;
      erasePrivateContext(db, key);
      return {
        kind: 'deleted',
        number: row.number,
        reminders: entry.reminders,
        ...(opened && { opened }),
      };
    }
  }
}

export function discardPrivateInput(db: Database, id: number) {
  // При неизвестном оригинале в активной теме остаётся только служебная отметка.
  db.prepare(
    "UPDATE messages SET text='Уточнение личного разговора',purpose='service_notice',reply_to_message_id=NULL,attachment_count=0 WHERE id=?",
  ).run(id);
  db.prepare('DELETE FROM message_photos WHERE message_id=?').run(id);
  db.prepare('DELETE FROM message_documents WHERE message_id=?').run(id);
  db.prepare('DELETE FROM message_voice_recordings WHERE message_id=?').run(id);
}
// Служебный вопрос отправляется вне истории разговора. Его квитанция
// допускает продолжение лишь в том разговоре, который уже открыт.
export function isPrivateCommandReply(
  db: Database,
  scope: ConnectionScope,
  input: number,
  receipt: string,
  now: number,
) {
  const bounds = historyBounds(db, scope.chatId);
  return !!db
    .prepare(
      `SELECT 1 FROM command_requests r
    JOIN personal_visible_messages m ON m.id=r.source
    JOIN private_context_messages p ON p.message_id=m.id AND p.generation=r.generation
    JOIN private_context_heads h ON h.chat_id=p.chat_id AND h.generation=p.generation
    WHERE r.generation=? AND r.receipt=? AND r.consumed IS NULL AND r.expires>?
    AND r.conversation=h.active AND p.number=h.active
    AND m.chat_id=? AND m.user_id=m.chat_id AND m.sender_bot=0 AND m.role='user'
    AND m.id<? AND m.id>? AND m.timestamp>?`,
    )
    .get(
      scope.generation,
      receipt,
      now,
      scope.chatId,
      input,
      bounds.clearedThrough,
      bounds.expiredThrough,
    );
}

export function switchPrivateReply(
  db: Database,
  scope: ConnectionScope,
  id: number,
  original: string,
  author: UserId | undefined,
) {
  const bounds = historyBounds(db, scope.chatId);
  const target = db
    .prepare(
      `SELECT p.number FROM personal_visible_messages m JOIN private_context_messages p ON p.message_id=m.id
  WHERE m.chat_id=? AND p.generation=? AND m.platform_message_id=? AND m.user_id=? AND m.id<? AND m.id>? AND m.timestamp>? AND m.purpose='conversation'
  AND (m.role='assistant' OR m.user_id=m.chat_id)`,
    )
    .pluck()
    .get(
      scope.chatId,
      scope.generation,
      original,
      author ?? null,
      id,
      bounds.clearedThrough,
      bounds.expiredThrough,
    );
  if (typeof target !== 'number') return false;
  select(db, { ...scope, number: target });
  db.prepare(
    'UPDATE private_context_messages SET number=? WHERE message_id=? AND chat_id=? AND generation=?',
  ).run(target, id, scope.chatId, scope.generation);
  return true;
}
