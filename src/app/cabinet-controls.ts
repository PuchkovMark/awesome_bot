import { cancelReminder } from './cabinet-reminders';
import { randomUUID } from 'node:crypto';
import { moderationChange } from './cabinet-moderation';
import { restrictions } from '../storage/chat-restrictions';
import { pinDecision, pinView, inspectPin, type PinInspection } from './cabinet-pins';
import { pollChange, pollList } from './cabinet-polls';
import { people, assignment } from './cabinet-members';
import { drafts, schedule } from './cabinet-publications';
import { memory, historySnapshot } from './cabinet-memory';
import { editors } from './cabinet-editors';
import { questionnaireStore } from '../storage/questionnaire-store';
import { chatPassportStore } from '../storage/chat-passport-store';
import type { Database } from 'better-sqlite3';
import {
  preparingControl,
  ownerControl,
  type ControlState,
  type ControlsQuery,
  type ControlChange,
} from '../contracts/cabinet-controls';
import type { CabinetResult } from '../contracts/cabinet-bot';
import type { ConnectionScope, UserId } from '../contracts/index';
import { applyChatControl } from '../core/chat-control/service';
import { canonicalTimezone } from '../core/chat-onboarding/timezone';
import { starterPersonas } from '../core/personas/catalog';
import {
  controlBinding,
  controlHash,
  controlRequest,
  controlResult,
  type Outcome,
} from '../storage/cabinet-control-requests';
import { activeCabinetChat, localChat } from '../storage/cabinet-participants';
import { lifecycleBackend } from '../storage/lifecycle-store';
import type { ScopedAuthorizationTransaction } from '../storage/scoped-types';
import type { cabinetOperations } from './cabinet-bot';

type Options = Parameters<typeof cabinetOperations>[0];
type Delivery = (allow: () => boolean, signal: AbortSignal) => Promise<Outcome>;
export interface ControlContext {
  binding: string | undefined;
  connectionRevision: number | undefined;
  initialAdmins: readonly (string | null)[];
  ensureSettings: () => void;
  muteAllowed: boolean;
  inspect: PinInspection;
  lookup: string | undefined;
  dispatch: (delivery: Delivery) => void;
  pollMode: ControlState['pollMode'];
  db: Database;
  scope: ConnectionScope;
  actor: UserId;
  tx: ScopedAuthorizationTransaction;
  now: number;
  options: Options;
  roster: import('../contracts/adapter').HumanMembership | undefined;
  names: ReadonlyMap<UserId, string> | undefined;
  massMention: boolean | undefined;
  showPeople: boolean;
}
function token({ db, scope, actor, binding, connectionRevision }: ControlContext) {
  const version = db
    .prepare('SELECT revision FROM cabinet_control_versions WHERE chat_id=? AND generation=?')
    .pluck()
    .get(scope.chatId, scope.generation);
  // В том же поколении возможны пауза и восстановление без изменения настроек.
  const revision = connectionRevision === undefined ? version : [connectionRevision, version];
  return controlHash([scope.chatId, scope.generation, actor, binding, revision]);
}
function readControls(
  ctx: ControlContext,
  explanation: string | null,
  polls?: { closed: boolean; before: number | null },
): ControlState {
  const {
    mode,
    timezone,
    greetingEnabledAt,
    invitationEnabledAt,
    quietHours,
    pausedUntil,
    autonomousDisabled,
  } = ctx.tx.controlState();
  return {
    moderation: !!ctx.options.moderate,
    restrictions: ctx.showPeople
      ? restrictions(ctx.db, ctx.scope, ctx.now).map(
          ({ user, kind, start, until, revision, outcome }) => ({
            user,
            kind,
            start,
            until,
            revision,
            outcome,
          }),
        )
      : [],
    pin: pinView(ctx, ctx.lookup),
    pollMode: ctx.pollMode,
    polls: pollList(ctx, polls),
    people: ctx.showPeople ? people(ctx) : [],
    complete: ctx.roster?.complete ?? false,
    drafts: drafts(ctx),
    history: historySnapshot(ctx),
    ...editors(ctx),
    token: token(ctx),
    mode,
    timezone,
    greeting: greetingEnabledAt !== null,
    invitation: invitationEnabledAt !== null,
    quietHours,
    pausedUntil,
    autonomousDisabled,
    persona: ctx.tx.controlPersona(),
    personas: starterPersonas.map(({ id, name }) => ({ id, name })),
    explanation,
  };
}
function change(ctx: ControlContext, q: ControlChange): Outcome {
  const { tx, now } = ctx;
  const a = q.action;
  if (a.kind === 'cancelReminder') return 'invalid';
  if (a.kind === 'passport') {
    if (ownerControl(q.operation) && q.expected !== token(ctx)) return 'conflict';
    if (preparingControl(q)) return 'prepared';
    if (a.value === null && !q.ticket) return 'invalid';
    return chatPassportStore(ctx.options.storage).editSection(
      ctx.scope,
      a.section,
      a.revision,
      a.value,
    )
      ? 'done'
      : 'conflict';
  }
  if (q.expected !== token(ctx)) return 'conflict';
  if (a.kind === 'kick' || a.kind === 'ban' || a.kind === 'mute' || a.kind === 'lift')
    return moderationChange(ctx, q);
  if (a.kind === 'pin') return pinDecision(ctx, q);
  if (a.kind === 'reminder' && q.withResult) return schedule(ctx, q);
  if (a.kind === 'clearHistory') return memory(ctx, q);
  if (preparingControl(q)) return 'prepared';
  switch (a.kind) {
    case 'poll':
    case 'pollChange':
      return pollChange(ctx, q);
    case 'grant':
    case 'remove':
      return q.ticket ? assignment(ctx, a.user, a.kind === 'grant') : 'invalid';
    case 'reminder':
      return schedule(ctx, q);
    case 'questions':
      return questionnaireStore(ctx.options.storage).editQuestions(
        ctx.scope,
        a.lines,
        !!q.ticket,
        now,
      )
        ? 'done'
        : 'invalid';
    case 'welcome': {
      const value = a.value;
      if (
        value !== null &&
        (!value.trim() || value.length > 3500 || !value.isWellFormed() || value.includes('\0'))
      )
        return 'invalid';
      return tx.saveGreeting(value, now) ? 'done' : 'conflict';
    }
    case 'timezone': {
      const zone = canonicalTimezone(a.value);
      if (!zone) return 'invalid';
      ctx.ensureSettings();
      tx.updateTimezone(zone);
      return 'done';
    }
    case 'persona':
      return starterPersonas.some((p) => p.id === a.value) &&
        tx.setControlPersona(a.value).status === 'selected'
        ? 'done'
        : 'invalid';
    case 'quietHours':
      if (
        a.hours &&
        (a.hours.start >= 1440 || a.hours.end >= 1440 || a.hours.start === a.hours.end)
      )
        return 'invalid';
      break;
    case 'disableAutonomous':
      if (!q.ticket) return 'invalid';
      break;
  }
  const result = applyChatControl(tx, a, now);
  return result.status === 'applied' ? 'done' : 'invalid';
}

export async function cabinetControls(
  options: Options,
  actor: UserId,
  query: ControlsQuery,
  session: string | undefined,
  signal: AbortSignal | undefined,
  explain: (scope: ConnectionScope) => Promise<string | null>,
): Promise<CabinetResult> {
  const { storage } = options;
  const owner = ownerControl(query.operation);
  const binding = controlBinding(session, owner ? 'owner' : 'local');
  if (
    'requestId' in query &&
    ('action' in query
      ? query.action.kind === 'cancelReminder'
      : query.chatId === actor && !options.group(query.chatId))
  ) {
    return cancelReminder(options, actor, query, binding, signal);
  }
  const allowed = () => {
    if (signal?.aborted || !options.group(query.chatId)) return false;
    if (!owner) return !!localChat(storage, actor, query);
    return (
      actor === options.ownerId &&
      !!binding &&
      options.authorization.checkInstallationOwner(
        actor,
        'requestId' in query ? 'cabinet.controls.manage' : 'service.chats.read',
      ).allowed &&
      activeCabinetChat(storage, query)
    );
  };
  if (!allowed()) return { ok: false, error: 'forbidden' };
  const life = lifecycleBackend(storage);
  const pinned = life.current(query.chatId, true);
  const scope = life.current(query.chatId);
  const showPeople = !('requestId' in query) && query.panel === 'people';
  const action = 'action' in query ? query.action : undefined;
  const stop = AbortSignal.any([AbortSignal.timeout(3000), ...(signal ? [signal] : [])]);
  const roster =
    showPeople ||
    action?.kind === 'grant' ||
    action?.kind === 'kick' ||
    action?.kind === 'ban' ||
    action?.kind === 'mute'
      ? await options.controlMembers?.(pinned, stop).catch(() => undefined)
      : undefined;
  if (!allowed()) return { ok: false, error: 'forbidden' };
  const names =
    showPeople && roster?.complete
      ? await options.memberNames?.(roster.members.map((m) => m.userId)).catch(() => undefined)
      : undefined;
  if (!allowed()) return { ok: false, error: 'forbidden' };
  const muteAllowed =
    action?.kind === 'mute' &&
    (await options
      .moderate?.(
        pinned,
        { kind: 'check', user: action.user, id: randomUUID() },
        () => !!allowed(),
        stop,
      )
      .catch(() => undefined)) === 'confirmed';
  if (!allowed()) return { ok: false, error: 'forbidden' };
  const massMention =
    action?.kind === 'reminder' &&
    (await options.massMention?.(scope.chatId, stop, () => !!allowed()).catch(() => undefined));
  if (!allowed()) return { ok: false, error: 'forbidden' };
  const events = !('requestId' in query) && query.panel === 'events';
  const lookup = events ? query.lookup : action?.kind === 'pin' ? action.target : undefined;
  const inspect =
    events || action?.kind === 'pin'
      ? await inspectPin(options.adapter?.actions, pinned, actor, lookup, () => !!allowed(), stop)
      : undefined;
  if (!allowed()) return { ok: false, error: 'forbidden' };
  const cap =
    events || (!('requestId' in query) && query.panel === 'polls') || action?.kind === 'poll'
      ? await options.adapter
          ?.capabilities({ chatId: scope.chatId, userId: actor })
          .catch(() => undefined)
      : undefined;
  const pollMode: ControlState['pollMode'] =
    !options.adapter?.actions || cap?.support.edit !== 'supported'
      ? 'unavailable'
      : cap.support.buttons === 'supported' && options.adapter.onAction
        ? 'buttons'
        : 'public';
  if (!allowed()) return { ok: false, error: 'forbidden' };
  const explanation = !('requestId' in query) ? await explain(scope) : null;
  if (!allowed()) return { ok: false, error: 'forbidden' };
  let delivery: Delivery | undefined;
  const dispatch = (work: Delivery) => {
    delivery = work;
  };
  const result = await storage.authorization.transaction(scope, (tx) =>
    life.transaction(scope, (db): CabinetResult => {
      if (!allowed()) return { ok: false, error: 'forbidden' };
      const connection = life.assertScope(db, pinned);
      // До первого сообщения права создателя и пригласившего ещё не перенесены в назначения.
      const initialized = !!tx.settings();
      const now = (options.clock ?? Date.now)();
      const ctx = {
        initialAdmins: initialized ? [] : [connection.creatorId, connection.inviterId],
        ensureSettings() {
          if (!initialized) tx.updateControlSettings({ responseMode: 'normal' }, now);
        },
        binding,
        connectionRevision: owner ? connection.revision : undefined,
        muteAllowed,
        inspect,
        lookup,
        pollMode,
        dispatch,
        showPeople,
        roster,
        names,
        massMention,
        options,
        db,
        tx,
        scope,
        actor,
        now,
      };
      if (!('requestId' in query))
        return { ok: true, value: readControls(ctx, explanation, query.polls) };
      if (!binding || !options.execution) return { ok: false, error: 'forbidden' };
      options.execution.requireOwnership();
      const value = controlRequest(
        db,
        actor,
        binding,
        query,
        ctx.now,
        (q) => change(ctx, q),
        (q) => change(ctx, q),
      );
      options.execution.requireOwnership();
      return { ok: true, value };
    }),
  );
  if (!delivery || !('action' in query) || preparingControl(query)) return result;
  const current = () => {
    try {
      options.execution!.requireOwnership();
      return (
        !!allowed() &&
        life.transaction(
          pinned,
          (db) =>
            !!db
              .prepare(
                "SELECT 1 FROM cabinet_control_requests WHERE request_id=? AND outcome='working'",
              )
              .get(query.requestId),
        )
      );
    } catch {
      return false;
    }
  };
  const outcome = await delivery(current, signal ?? AbortSignal.timeout(10000)).catch(
    () => 'unknown' as const,
  );
  const value = life.transaction(scope, (db) => {
    options.execution!.requireOwnership();
    db.prepare(
      "UPDATE cabinet_control_requests SET outcome=? WHERE request_id=? AND outcome='working'",
    ).run(outcome, query.requestId);
    return controlResult(db, query, outcome);
  });
  return allowed() ? { ok: true, value } : { ok: false, error: 'forbidden' };
}
