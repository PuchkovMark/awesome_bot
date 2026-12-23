import { randomUUID } from 'node:crypto';
import type { ActionResult, ChatAction, ActionPort } from '../contracts/actions';
import {
  preparingControl,
  type ControlState,
  type ControlChange,
} from '../contracts/cabinet-controls';
import type { ControlContext } from './cabinet-controls';
import type { Outcome } from '../storage/cabinet-control-requests';
import {
  consumePin,
  finishPin,
  pinChange,
  pinMessage,
  readPinRequest,
} from '../storage/pin-requests';
import { lifecycleBackend } from '../storage/lifecycle-store';
import { actionsAllowed } from '../storage/action-guards';
import type { ConnectionScope, UserId } from '../contracts/index';
export async function inspectPin(
  port: ActionPort | undefined,
  scope: ConnectionScope,
  actor: UserId,
  target: string | undefined,
  current: () => boolean,
  signal: AbortSignal,
) {
  if (!port) return;
  return port
    .perform(
      scope,
      {
        kind: 'inspect',
        purpose: 'pin',
        id: randomUUID(),
        userId: actor,
        ...(target && { target }),
      },
      current,
      signal,
    )
    .catch(() => undefined);
}
function source(ctx: ControlContext, number: string) {
  const item = pinMessage(ctx.db, ctx.scope, number);
  if (!item || !actionsAllowed(ctx.options.storage, ctx.scope, [item.id])) return;
  return { number, author: item.authorName || item.userId, at: item.timestamp, hash: item.hash };
}
export function pinView(ctx: ControlContext, lookup?: string): ControlState['pin'] {
  const { db, scope, inspect } = ctx;
  const known = inspect?.status === 'confirmed' && inspect.pinned !== undefined;
  const current = inspect?.pinned ?? null;
  const number = lookup ?? current;
  const message = known && number ? source(ctx, number) : undefined;
  const prompts = db
    .prepare(
      `SELECT m.platform_message_id FROM pin_requests p JOIN messages m ON p.prompt_id=m.id WHERE p.chat_id=? AND p.generation=? AND p.state='pending' AND expires_at>? LIMIT 50`,
    )
    .pluck()
    .all(scope.chatId, scope.generation, ctx.now) as string[];
  const requests = prompts.flatMap((prompt) => {
    const r = readPinRequest(db, scope, prompt);
    if (!r?.current) return [];
    const item = source(ctx, r.target.messageId);
    return item ? [{ prompt, source: item, until: r.until, remove: r.operation === 'unpin' }] : [];
  });
  return {
    known,
    current,
    canPin: known && !!inspect?.canPin,
    requests,
    preview:
      message && message.hash === (lookup ? inspect?.targetHash : inspect?.previousHash)
        ? message
        : null,
  };
}
export function pinDecision(ctx: ControlContext, q: ControlChange): Outcome {
  const { scope, actor, db, options, inspect } = ctx;
  const a = q.action;
  if (a.kind !== 'pin') return 'invalid';
  const existing = a.prompt ? readPinRequest(db, scope, a.prompt) : undefined;
  if (
    a.prompt &&
    (!existing?.current ||
      existing.state !== 'pending' ||
      existing.target.messageId !== a.target ||
      existing.target.hash !== a.hash)
  )
    return 'conflict';
  if (a.decision === 'decline') {
    if (!existing) return 'invalid';
    if (preparingControl(q)) return 'prepared';
    return q.ticket && consumePin(db, scope, existing, actor, 'declined') ? 'done' : 'conflict';
  }
  const manual = a.decision === 'manual';
  const port = options.adapter?.actions;
  const item = pinMessage(db, scope, a.target);
  if (
    !item ||
    !port ||
    item.hash !== a.hash ||
    !actionsAllowed(options.storage, scope, [item.id]) ||
    inspect?.status !== 'confirmed' ||
    inspect.targetHash !== a.hash ||
    inspect.pinned !== a.previous ||
    manual !== (a.target === a.previous) ||
    (!manual && !inspect.canPin)
  )
    return 'conflict';
  if (
    existing &&
    ((existing.operation === 'unpin') !== manual ||
      (existing.previous?.messageId ?? null) !== a.previous ||
      existing.previous?.hash !== inspect.previousHash)
  )
    return 'conflict';
  const args = [
    q.requestId,
    scope.chatId,
    scope.generation,
    item.id,
    item.hash,
    a.previous,
    inspect.previousHash ?? null,
    Number(manual),
  ];
  if (preparingControl(q)) {
    db.prepare('INSERT INTO cabinet_pins VALUES(?,?,?,?,?,?,?,?)').run(...args);
    return 'prepared';
  }
  if (
    !q.ticket ||
    !db
      .prepare(
        'SELECT 1 FROM cabinet_pins WHERE request_id=? AND chat_id=? AND generation=? AND target_id=? AND target_hash=? AND previous_id IS ? AND previous_hash IS ? AND manual=?',
      )
      .get(...args)
  )
    return 'conflict';
  if (existing && !consumePin(db, scope, existing, actor, 'confirming')) return 'conflict';
  if (manual) {
    if (existing)
      db.prepare(
        "DELETE FROM pin_requests WHERE prompt_id=? AND operation='unpin' AND state='confirming'",
      ).run(existing.promptId);
    return 'manual';
  }
  const request: ChatAction = existing
    ? pinChange(scope, existing, actor)
    : {
        id: 'cabinet-pin-' + q.requestId,
        purpose: 'pin',
        kind: 'pin',
        userId: actor,
        target: a.target,
        targetHash: a.hash,
        previous: a.previous,
        ...(inspect.previousHash && { previousHash: inspect.previousHash }),
      };
  ctx.dispatch(async (allow, signal) => {
    const life = lifecycleBackend(options.storage);
    const result: ActionResult = await port
      .perform(
        scope,
        request,
        () =>
          allow() &&
          actionsAllowed(options.storage, scope, [item.id]) &&
          life.transaction(
            scope,
            (d) =>
              pinMessage(d, scope, a.target)?.hash === a.hash &&
              (!existing || readPinRequest(d, scope, existing.prompt)?.current === true),
          ),
        signal,
      )
      .catch(() => ({ status: 'unknown' }) as const);
    if (existing)
      life.transaction(scope, (d) => finishPin(d, scope, existing.promptId, result.status));
    return result.status === 'confirmed' ? 'done' : result.status;
  });
  return 'working';
}
export type PinInspection = ActionResult | undefined;
