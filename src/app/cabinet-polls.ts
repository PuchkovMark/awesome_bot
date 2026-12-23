import { linkControlResult } from '../storage/cabinet-control-requests';
import type { ControlChange, ControlState } from '../contracts/cabinet-controls';
import type { ChatAction } from '../contracts/actions';
import type { Outcome } from '../storage/cabinet-control-requests';
import type { ControlContext } from './cabinet-controls';
import { closePoll, readPoll, stagePollDeadline } from '../storage/chat-polls';
import { actionsAllowed } from '../storage/action-guards';
import { noticeBackend } from '../storage/notice-store';
import { lifecycleBackend } from '../storage/lifecycle-store';
import {
  startResponse,
  finishResponse,
  responseSlotAvailable,
} from '../storage/response-rate-store';
import { openRequest } from '../core/message-router/chat-polls';
import { localTime } from './cabinet-publications';

export function pollList(
  { db, scope, actor }: ControlContext,
  page?: { closed: boolean; before: number | null },
): ControlState['polls'] {
  const ids = db
    .prepare(
      `SELECT question_id FROM chat_polls WHERE chat_id=@chat AND generation=@generation AND ${page ? 'state=@state AND (@before IS NULL OR question_id<@before) ORDER BY question_id DESC LIMIT 26' : "state IN ('open','closed') ORDER BY state='open' DESC,question_id DESC LIMIT 25"}`,
    )
    .pluck()
    .all({
      chat: scope.chatId,
      generation: scope.generation,
      state: page?.closed ? 'closed' : 'open',
      before: page?.before ?? null,
    }) as number[];
  return ids.flatMap((id) => {
    const p = readPoll(db, scope, id);
    return p
      ? [
          {
            id,
            title: p.title,
            options: [...p.options],
            counts: [...p.counts],
            mine: p.author === actor,
            deadline: p.pendingDeadline ?? p.deadline,
            closed: p.state === 'closed',
            revision: p.revision,
          },
        ]
      : [];
  });
}
export function pollChange(ctx: ControlContext, q: ControlChange): Outcome {
  const { db, scope, actor, options, tx, now } = ctx;
  const a = q.action;
  if (!q.ticket || !actionsAllowed(options.storage, scope)) return 'invalid';
  if (a.kind !== 'poll' && a.kind !== 'pollChange') return 'invalid';
  const control = tx.controlState();
  const deadline = a.at === null ? null : localTime(a.at, control.timezone, now);
  if (deadline === undefined) return q.withResult ? 'invalidTime' : 'invalid';
  if (a.kind === 'pollChange') {
    const poll = readPoll(db, scope, a.id);
    if (!poll || poll.revision !== a.revision || poll.state !== 'open') return 'conflict';
    return (
      deadline === null
        ? closePoll(db, scope, a.id, now, true)
        : stagePollDeadline(db, scope, a.id, actor, deadline, now)
    )
      ? 'done'
      : 'conflict';
  }
  const port = options.adapter?.actions;
  const author = options.adapter?.planAuthor;
  const buttons = ctx.pollMode === 'buttons';
  if (
    !port ||
    !author ||
    ctx.pollMode === 'unavailable' ||
    (!buttons && !a.publicVote) ||
    !options.responseLimit
  )
    return 'unavailable';
  const title = a.title.trim();
  const items = a.options.map((o) => o.trim());
  if (
    !title ||
    [...title].length > 200 ||
    items.length < 2 ||
    items.length > 9 ||
    items.some((o) => !o || [...o].length > 80) ||
    new Set(items.map((o) => o.normalize('NFC').toLowerCase())).size !== items.length ||
    [title, ...items].some((o) => /[\r\n\0]|[@*](?:all|online|здесь|все)/iu.test(o))
  )
    return 'invalid';
  const key = 'cabinet-poll-' + q.requestId;
  const input = { title, options: items, buttons, deadline };
  const layout = openRequest(scope, 0, actor, '', input);
  const request: ChatAction = {
    kind: 'publish',
    id: key,
    purpose: 'poll',
    userId: actor,
    text: layout.text!,
    ...(layout.choice && { choice: layout.choice }),
  };
  if (!responseSlotAvailable(db, scope, options.responseLimit, now)) return 'unavailable';
  startResponse(db, scope, key, now);
  ctx.dispatch(async (allow, signal) => {
    const current = () =>
      allow() &&
      actionsAllowed(options.storage, scope) &&
      (deadline === null || Date.now() < deadline);
    const result = await port
      .perform(scope, request, current, signal)
      .catch(() => ({ status: 'unknown' }) as const);
    return lifecycleBackend(options.storage).transaction(scope, (db) => {
      finishResponse(
        db,
        scope,
        key,
        result.status === 'confirmed'
          ? 'delivered'
          : result.status === 'rejected'
            ? 'failed'
            : 'unknown',
      );
      if (result.status !== 'confirmed') return result.status;
      if (!result.messageId || !request.text) return 'unknown';
      const messageId = result.messageId;
      noticeBackend(options.storage).recordAnswer(
        scope,
        { messageId, userId: author, authorName: '', timestamp: result.timestamp ?? Date.now() },
        request.text,
      );
      const id = db
        .prepare(
          "SELECT id FROM messages WHERE chat_id=? AND platform_message_id=? AND role='assistant'",
        )
        .pluck()
        .get(scope.chatId, messageId);
      if (!id) return 'unknown';
      db.prepare(
        `INSERT INTO chat_polls(question_id,chat_id,generation,control_revision,title,options,buttons,deadline,answer_id,state,displayed,remote_version) VALUES(?,?,?,?,?,?,?,?,?,'open',1,?)`,
      ).run(
        id,
        scope.chatId,
        scope.generation,
        control.responseRevision,
        title,
        JSON.stringify(items),
        Number(buttons),
        deadline,
        id,
        result.version ?? 1,
      );
      db.prepare('INSERT INTO cabinet_polls VALUES(?,?,?)').run(id, q.requestId, actor);
      linkControlResult(db, q.requestId, { kind: 'poll', id: String(id) });
      return 'done';
    });
  });
  return 'working';
}
