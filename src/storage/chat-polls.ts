import { createHash } from 'node:crypto';
import { updatePublishedText } from './published-text';
import type { Database } from 'better-sqlite3';
import type { ActionResult, ChatAction, ConnectionScope, UserId } from '../contracts/index';
import { historySourcesVisible } from './history-retention-store';
import { readChatControl } from './chat-control-store';
import { lifecycleBackend } from './lifecycle-store';
import { readMessage } from './messages';
import type { Storage } from './types';

export interface PollDefinition {
  readonly title: string;
  readonly options: readonly string[];
  readonly buttons: boolean;
  readonly deadline: number | null;
}
export interface ChatPoll extends PollDefinition {
  readonly id: number;
  readonly author: UserId;
  readonly question: string;
  readonly messageId: string | null;
  readonly prompt: string | null;
  readonly promptId: number | null;
  readonly consentId: number | null;
  readonly consentUntil: number | null;
  readonly answerId: number | null;
  readonly state: 'consent' | 'opening' | 'open' | 'closed' | 'cancelled';
  readonly revision: number;
  readonly displayed: number;
  readonly remoteVersion: number;
  readonly failed: number | null;
  readonly pending: ChatAction | null;
  readonly pendingDeadline: number | null;
  readonly nextCheck: number | null;
  readonly counts: readonly number[];
  readonly backup: boolean;
  readonly control: number;
}
type StoredPoll = Omit<ChatPoll, 'counts' | 'buttons' | 'options' | 'pending' | 'backup'> & {
  buttons: number;
  options: string;
  pending: string | null;
  backup: number;
};
export function pollSources(poll: ChatPoll) {
  return [...new Set([poll.id, poll.promptId, poll.consentId, poll.answerId])].filter(
    (id): id is number => id !== null,
  );
}
export function readPoll(db: Database, scope: ConnectionScope, id: number): ChatPoll | undefined {
  const row = db
    .prepare(
      `SELECT p.question_id AS id,coalesce(c.author_id,q.user_id) AS author,q.platform_message_id AS question,p.state,
    p.title,p.options,p.buttons,p.deadline,p.pending_deadline AS pendingDeadline,p.revision,p.displayed,p.remote_version AS remoteVersion,
    p.failed_revision AS failed,p.control_revision AS control,p.backup,p.pending,p.next_check AS nextCheck,
    a.platform_message_id AS messageId,r.platform_message_id AS prompt,p.prompt_id AS promptId,
    p.consent_id AS consentId,p.consent_until AS consentUntil,p.answer_id AS answerId
    FROM chat_polls p JOIN messages q ON q.id=p.question_id LEFT JOIN cabinet_polls c ON c.publication=p.question_id LEFT JOIN messages a ON a.id=p.answer_id
    LEFT JOIN messages r ON r.id=p.prompt_id
    WHERE p.chat_id=? AND p.generation=? AND p.question_id=?`,
    )
    .get(scope.chatId, scope.generation, id) as StoredPoll | undefined;
  if (!row) return;
  const options = JSON.parse(row.options) as string[];
  const counts = options.map(() => 0);
  const poll: ChatPoll = {
    ...row,
    options,
    buttons: !!row.buttons,
    backup: !!row.backup,
    pending: row.pending ? JSON.parse(row.pending) : null,
    counts,
  };
  if (!historySourcesVisible(db, scope.chatId, pollSources(poll))) return;
  for (const { option, n } of db
    .prepare('SELECT option,count(*) AS n FROM chat_poll_votes WHERE poll=? GROUP BY option')
    .all(id) as { option: number; n: number }[])
    counts[option - 1] = n;
  return poll;
}

export function pollByMessage(db: Database, scope: ConnectionScope, receipt: string) {
  const id = db
    .prepare(
      `SELECT p.question_id FROM chat_polls p JOIN messages m ON m.id IN (p.answer_id,p.prompt_id)
    WHERE p.chat_id=? AND p.generation=? AND m.platform_message_id=?`,
    )
    .pluck()
    .get(scope.chatId, scope.generation, receipt) as number | undefined;
  return id ? readPoll(db, scope, id) : undefined;
}

export function selectedPoll(storage: Storage, scope: ConnectionScope, reply?: string) {
  return lifecycleBackend(storage).transaction(scope, (db) => {
    if (reply) {
      const poll = pollByMessage(db, scope, reply);
      return poll?.messageId === reply ? poll : undefined;
    }
    const rows = db
      .prepare(
        "SELECT question_id FROM chat_polls WHERE chat_id=? AND generation=? AND state='open' LIMIT 2",
      )
      .pluck()
      .all(scope.chatId, scope.generation) as number[];
    return rows.length === 1 ? readPoll(db, scope, rows[0]!) : undefined;
  });
}

function active(db: Database, scope: ConnectionScope, poll: ChatPoll, now: number) {
  const state = readChatControl(db, scope.chatId);
  return (
    state.enabled &&
    state.mode !== 'silent' &&
    (state.pausedUntil ?? 0) <= now &&
    state.responseRevision === poll.control
  );
}

export function reservePoll(
  db: Database,
  scope: ConnectionScope,
  id: number,
  definition: PollDefinition,
  initial: { prompt: string } | { request: ChatAction },
  now = Date.now(),
) {
  const prompt = 'prompt' in initial ? initial.prompt : null;
  if (
    !historySourcesVisible(db, scope.chatId, [id]) ||
    (definition.deadline !== null && definition.deadline <= now)
  )
    return false;
  return (
    db
      .prepare(
        `INSERT OR IGNORE INTO chat_polls
    (question_id,chat_id,generation,control_revision,title,options,buttons,deadline,state,consent_until,prompt_id,
     pending,attempt_revision,next_check)
    SELECT q.id,q.chat_id,@generation,@control,@title,@options,@buttons,@deadline,@state,@until,p.id,@pending,@attempt,@next
    FROM messages q LEFT JOIN messages p ON p.chat_id=q.chat_id AND p.platform_message_id=@prompt AND p.role='assistant'
    WHERE q.id=@id AND q.chat_id=@chatId AND q.role='user' AND q.purpose='conversation'
      AND (@prompt IS NULL OR p.id IS NOT NULL)`,
      )
      .run({
        ...scope,
        id,
        title: definition.title,
        options: JSON.stringify(definition.options),
        buttons: Number(definition.buttons),
        deadline: definition.deadline,
        control: readChatControl(db, scope.chatId).responseRevision,
        state: prompt ? 'consent' : 'opening',
        until: prompt ? now + 600_000 : null,
        prompt,
        pending: 'request' in initial ? JSON.stringify(initial.request) : null,
        attempt: prompt ? null : 1,
        next: prompt ? null : now + 30_000,
      }).changes === 1
  );
}

export function answerPollConsent(
  db: Database,
  scope: ConnectionScope,
  poll: ChatPoll,
  inputId: number,
  request: ChatAction | null,
  now = Date.now(),
) {
  const input = readMessage(db, scope.chatId, inputId);
  if (
    !input ||
    input.userId !== poll.author ||
    input.replyToMessageId !== poll.prompt ||
    input.text.trim().toLowerCase() !== (request ? 'да' : 'нет') ||
    !active(db, scope, poll, now) ||
    !historySourcesVisible(db, scope.chatId, pollSources(poll))
  )
    return false;
  return (
    db
      .prepare(
        `UPDATE chat_polls SET consent_id=?,state=?,pending=?,attempt_revision=1,next_check=?
    WHERE question_id=? AND chat_id=? AND generation=? AND state='consent'
    AND consent_until>? AND (deadline IS NULL OR deadline>?)`,
      )
      .run(
        inputId,
        request ? 'opening' : 'cancelled',
        request ? JSON.stringify(request) : null,
        now + 30_000,
        poll.id,
        scope.chatId,
        scope.generation,
        now,
        now,
      ).changes === 1
  );
}

export interface PollVote {
  userId: UserId;
  index: number;
  sequence: number;
  eventId: string;
  inputId?: number;
}

/** Вызывается внутри одной транзакции чтения опроса и приёма события. */
export function acceptVote(
  db: Database,
  scope: ConnectionScope,
  id: number,
  vote: PollVote,
  now = Date.now(),
) {
  const poll = readPoll(db, scope, id);
  const { index, sequence, eventId, userId, inputId } = vote;
  if (
    !poll ||
    poll.state !== 'open' ||
    !active(db, scope, poll, now) ||
    (poll.deadline !== null && poll.deadline <= now) ||
    (poll.pendingDeadline !== null && poll.pendingDeadline <= now) ||
    !Number.isSafeInteger(index) ||
    index < 1 ||
    index > poll.options.length ||
    !eventId ||
    eventId.length > 250 ||
    !Number.isSafeInteger(sequence) ||
    sequence < 1 ||
    poll.buttons !== (inputId === undefined)
  )
    return false;
  if (inputId !== undefined) {
    const input = readMessage(db, scope.chatId, inputId);
    if (
      input?.userId !== userId ||
      input.replyToMessageId !== poll.messageId ||
      input.role !== 'user' ||
      input.text.trim() !== String(index) ||
      input.attachmentCount
    )
      return false;
  }
  const previous = db
    .prepare('SELECT option,sequence FROM chat_poll_votes WHERE poll=? AND voter=?')
    .get(id, userId) as { option: number; sequence: number } | undefined;
  if (previous && previous.sequence >= sequence) return false;
  if (
    !db.prepare('INSERT OR IGNORE INTO chat_poll_events(poll,event) VALUES(?,?)').run(
      id,
      createHash('sha256')
        .update(JSON.stringify([scope.generation, id, eventId]))
        .digest('hex'),
    ).changes
  )
    return false;
  db.prepare(
    `INSERT INTO chat_poll_votes(poll,voter,option,sequence,input_id) VALUES(?,?,?,?,?)
    ON CONFLICT(poll,voter) DO UPDATE SET option=excluded.option,sequence=excluded.sequence,input_id=excluded.input_id`,
  ).run(id, userId, index, sequence, inputId ?? null);
  if (previous?.option === index) return false;
  db.prepare('UPDATE chat_polls SET revision=revision+1 WHERE question_id=?').run(id);
  return true;
}

export function closePoll(
  db: Database,
  scope: ConnectionScope,
  id: number,
  now = Date.now(),
  requested = false,
) {
  const poll = readPoll(db, scope, id);
  if (
    !poll ||
    poll.state !== 'open' ||
    (!requested && (poll.deadline === null || poll.deadline > now)) ||
    (requested && !active(db, scope, poll, now))
  )
    return false;
  return (
    db
      .prepare(
        "UPDATE chat_polls SET state='closed',revision=revision+1 WHERE question_id=? AND state='open'",
      )
      .run(id).changes === 1
  );
}

/** Переход из бессрочного голосования. Срок вступает в силу после квитанции правки. */
export function stagePollDeadline(
  db: Database,
  scope: ConnectionScope,
  id: number,
  author: UserId,
  at: number,
  now = Date.now(),
) {
  const poll = readPoll(db, scope, id);
  if (
    !poll ||
    poll.author !== author ||
    !active(db, scope, poll, now) ||
    !Number.isSafeInteger(at) ||
    at <= now
  )
    return false;
  return (
    db
      .prepare(
        "UPDATE chat_polls SET pending_deadline=?,revision=revision+1 WHERE question_id=? AND state='open' AND deadline IS NULL AND pending IS NULL AND pending_deadline IS NULL",
      )
      .run(at, id).changes === 1
  );
}

export function stagePollUpdate(
  db: Database,
  scope: ConnectionScope,
  poll: ChatPoll,
  request: ChatAction,
  now = Date.now(),
) {
  if (!historySourcesVisible(db, scope.chatId, pollSources(poll))) return false;
  return (
    db
      .prepare(
        `UPDATE chat_polls SET pending=?,attempt_revision=revision,next_check=?
    WHERE question_id=? AND chat_id=? AND generation=? AND state IN ('open','closed')
      AND revision=? AND pending IS NULL AND displayed<revision AND failed_revision IS NOT revision`,
      )
      .run(
        JSON.stringify(request),
        now + 30_000,
        poll.id,
        scope.chatId,
        scope.generation,
        poll.revision,
      ).changes === 1
  );
}

/** Новые голоса могут прийти, пока модель оформляет счёт. Если ревизия
 * сменилась, снимаем только прежнюю попытку до обращения к каналу. */
export function preparePollText(
  db: Database,
  scope: ConnectionScope,
  poll: ChatPoll,
  request: ChatAction,
  text: string | undefined,
) {
  const match = [poll.id, scope.chatId, scope.generation, JSON.stringify(request)] as const;
  if (
    text &&
    db
      .prepare(
        `UPDATE chat_polls SET pending=?,next_check=?
      WHERE question_id=? AND chat_id=? AND generation=? AND pending=? AND revision=attempt_revision`,
      )
      .run(JSON.stringify({ ...request, text }), Date.now() + 30_000, ...match).changes === 1
  )
    return true;
  db.prepare(
    `UPDATE chat_polls SET pending=NULL,next_check=NULL,failed_revision=attempt_revision,
      state=CASE WHEN state='opening' THEN 'cancelled' ELSE state END
      WHERE question_id=? AND chat_id=? AND generation=? AND pending=?`,
  ).run(...match);
  return false;
}

/** Успех можно применить только к конкретной ожидаемой попытке. */
export function settlePoll(
  db: Database,
  scope: ConnectionScope,
  id: number,
  request: ChatAction,
  result: ActionResult,
  now = Date.now(),
) {
  const poll = readPoll(db, scope, id);
  if (!poll || poll.pending?.id !== request.id || result.status === 'unknown') return false;
  const backup = poll.state === 'closed' && request.kind === 'publish';
  if (result.status === 'rejected') {
    const fallback = poll.state === 'closed' && !backup && request.kind === 'edit';
    db.prepare(
      `UPDATE chat_polls SET pending=NULL,pending_deadline=NULL,next_check=NULL,failed_revision=CASE WHEN ? THEN NULL ELSE attempt_revision END,
      backup=CASE WHEN ? THEN 1 ELSE backup END,
      state=CASE WHEN state='opening' THEN 'cancelled' ELSE state END WHERE question_id=?`,
    ).run(Number(fallback), Number(fallback), id);
    return true;
  }
  const messageId = result.messageId;
  if (!messageId) return false;
  if (request.kind === 'edit') {
    if (messageId !== poll.messageId || result.version !== poll.remoteVersion + 1) return false;
    updatePublishedText(db, scope, poll.answerId!, request.text!);
  } else {
    const answer = db
      .prepare(
        `SELECT id FROM personal_visible_messages WHERE chat_id=? AND platform_message_id=?
      AND role='assistant' AND purpose='conversation' AND text=? AND reply_to_message_id=?`,
      )
      .pluck()
      .get(scope.chatId, messageId, request.text, request.target) as number | undefined;
    if (!answer) return false;
    db.prepare(
      backup
        ? 'UPDATE chat_polls SET result_id=? WHERE question_id=?'
        : "UPDATE chat_polls SET answer_id=?,state='open' WHERE question_id=?",
    ).run(answer, id);
  }
  db.prepare(
    `UPDATE chat_polls SET displayed=attempt_revision,pending=NULL,next_check=NULL,
    deadline=coalesce(pending_deadline,deadline),pending_deadline=NULL,remote_version=?,failed_revision=NULL WHERE question_id=?`,
  ).run(result.version ?? 1, id);
  if (poll.state === 'opening' && poll.deadline !== null && poll.deadline <= now)
    closePoll(db, scope, id, now);
  return true;
}
