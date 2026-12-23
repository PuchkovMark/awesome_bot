import { passportSections } from './chat-passport';
import type { CabinetQuery, CabinetTarget } from './cabinet-bot';

type Guard<T> = (value: unknown) => value is T;
type Checked<G> = G extends Guard<infer T> ? T : never;
export function record<S extends Record<string, Guard<unknown>>>(
  shape: S,
): Guard<{ [K in keyof S]: Checked<S[K]> }> {
  const fields = Object.entries(shape);
  return (value): value is { [K in keyof S]: Checked<S[K]> } =>
    !!value &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === fields.length &&
    fields.every(
      ([key, valid]) => Object.hasOwn(value, key) && valid((value as Record<string, unknown>)[key]),
    );
}
export function oneOf<const T extends readonly string[]>(...values: T): Guard<T[number]> {
  return (v): v is T[number] => typeof v === 'string' && values.includes(v);
}
export const bool = (v: unknown): v is boolean => typeof v === 'boolean';
export const text = (v: unknown): v is string => typeof v === 'string';
export const integer = (v: unknown): v is number => Number.isSafeInteger(v) && Number(v) >= 0;
export const nullable =
  <T>(check: Guard<T>): Guard<T | null> =>
  (v): v is T | null =>
    v === null || check(v);
export const list =
  <T>(check: Guard<T>): Guard<T[]> =>
  (v): v is T[] =>
    Array.isArray(v) && v.every(check);
const mode = oneOf('normal', 'silent', 'active');
const user = (v: unknown): v is import('./identifiers').UserId =>
  text(v) && /^vk:[1-9][0-9]{0,9}$/.test(v) && Number(v.slice(3)) < 2000000000;
const pinSource = record({ number: text, author: text, at: integer, hash: text });
const state = record({
  pin: record({
    known: bool,
    canPin: bool,
    current: nullable(text),
    preview: nullable(pinSource),
    requests: list(record({ prompt: text, source: pinSource, remove: bool, until: integer })),
  }),
  polls: list(
    record({
      id: integer,
      title: text,
      options: list(text),
      counts: list(integer),
      mine: bool,
      deadline: nullable(integer),
      closed: bool,
      revision: integer,
    }),
  ),
  pollMode: oneOf('buttons', 'public', 'unavailable'),
  moderation: bool,
  restrictions: list(
    record({
      revision: text,
      user,
      kind: oneOf('mute', 'ban'),
      start: integer,
      until: nullable(integer),
      outcome: oneOf('pending', 'confirmed', 'rejected', 'unknown'),
    }),
  ),
  people: list(
    record({
      user,
      name: nullable(text),
      bot: oneOf('explicit', 'protected', 'none', 'revoked'),
      role: oneOf('creator', 'admin', 'member', 'unknown'),
      present: bool,
      canAssign: bool,
      kickable: bool,
      mutable: bool,
    }),
  ),
  complete: bool,
  drafts: list(record({ id: integer, text, token: text })),
  history: record({ count: integer, through: integer }),
  token: text,
  mode,
  persona: nullable(text),
  personas: list(record({ id: text, name: text })),
  explanation: nullable(text),
  timezone: text,
  welcomeText: nullable(text),
  legacyGreeting: bool,
  questions: list(text),
  passport: list(
    record({ section: oneOf(...passportSections), revision: integer, text: nullable(text) }),
  ),
  greeting: bool,
  invitation: bool,
  quietHours: nullable(record({ start: integer, end: integer })),
  pausedUntil: nullable(integer),
  autonomousDisabled: bool,
});
export type ControlState = Checked<typeof state>;
export function validControls(value: unknown): value is ControlState {
  if (!state(value)) return false;
  const { timezone, passport, token, quietHours, polls, restrictions } = value;
  try {
    new Intl.DateTimeFormat('ru', { timeZone: timezone });
  } catch {
    return false;
  }
  return (
    /^[a-zA-Z0-9_-]{43}$/.test(token) &&
    passport.length === passportSections.length &&
    new Set(passport.map((s) => s.section)).size === passportSections.length &&
    (!quietHours ||
      (quietHours.start < 1440 && quietHours.end < 1440 && quietHours.start !== quietHours.end)) &&
    polls.every(
      (p) => p.options.length === p.counts.length && p.options.length >= 2 && p.options.length <= 9,
    ) &&
    restrictions.every((r) => r.until === null || (r.until > r.start && r.until < 8640000000000000))
  );
}

const commands = [
  record({
    kind: oneOf('cancelReminder'),
    source: oneOf('private', 'reply', 'group'),
    id: integer,
  }),
  record({ kind: oneOf('kick'), user, at: nullable(text) }),
  record({ kind: oneOf('ban'), user, at: nullable(text) }),
  record({ kind: oneOf('mute'), user, at: nullable(text) }),
  record({ kind: oneOf('lift'), user, revision: text }),
  record({
    kind: oneOf('pin'),
    target: text,
    hash: text,
    previous: nullable(text),
    prompt: nullable(text),
    decision: oneOf('pin', 'manual', 'decline'),
  }),
  record({
    kind: oneOf('poll'),
    title: text,
    options: list(text),
    at: nullable(text),
    publicVote: bool,
  }),
  record({ kind: oneOf('pollChange'), id: integer, revision: integer, at: nullable(text) }),
  record({ kind: oneOf('grant', 'remove'), user }),
  record({
    kind: oneOf('reminder'),
    text,
    at: text,
    draft: nullable(record({ id: integer, token: text })),
  }),
  record({ kind: oneOf('clearHistory'), count: integer, through: integer }),
  record({ kind: oneOf('forget'), title: text }),
  record({ kind: oneOf('welcome'), value: nullable(text) }),
  record({ kind: oneOf('questions'), lines: list(text) }),
  record({
    kind: oneOf('passport'),
    section: oneOf(...passportSections),
    revision: integer,
    value: nullable(text),
  }),
  record({ kind: oneOf('mode'), mode }),
  record({ kind: oneOf('quietHours'), hours: nullable(record({ start: integer, end: integer })) }),
  record({ kind: oneOf('persona', 'timezone'), value: text }),
  record({ kind: oneOf('pause', 'disableAutonomous') }),
  record({ kind: oneOf('extend'), minutes: integer }),
  record({ kind: oneOf('greeting', 'invitation'), enabled: bool }),
];
export type ControlAction = Checked<(typeof commands)[number]>;
const action = (v: unknown): v is ControlAction => commands.some((check) => check(v));
const key = (v: unknown): v is string => text(v) && /^[a-zA-Z0-9_-]{16,48}$/.test(v);
export const controlWrite = oneOf('local_change', 'local_prepare', 'owner_change', 'owner_prepare');
export const controlRead = oneOf('local_controls', 'owner_controls');
export const controlReceipt = oneOf('local_receipt', 'owner_receipt');
export const ownerControl = oneOf(
  'owner_controls',
  'owner_change',
  'owner_prepare',
  'owner_receipt',
);
const change = record({
  operation: controlWrite,
  chatId: text,
  generation: integer,
  requestId: key,
  expected: key,
  action,
  ticket: nullable(key),
});
export type ControlChange = CabinetTarget & Checked<typeof change> & { withResult?: true };
export function preparingControl(q: ControlChange) {
  return q.operation === 'local_prepare' || q.operation === 'owner_prepare';
}
export type ControlStatus = CabinetTarget & {
  operation: Checked<typeof controlReceipt>;
  withResult?: true;
  requestId: string;
};
export type ControlsQuery =
  | (CabinetTarget & {
      operation: Checked<typeof controlRead>;
      panel?: 'people' | 'events' | 'polls';
      polls?: { closed: boolean; before: number | null };
      lookup?: string;
    })
  | ControlStatus
  | ControlChange;
export function isControlsQuery(query: CabinetQuery): query is ControlsQuery {
  return (
    controlRead(query.operation) || controlWrite(query.operation) || controlReceipt(query.operation)
  );
}
export function controlQuery(
  target: CabinetTarget,
  v: Record<string, unknown>,
): ControlsQuery | undefined {
  if (v.withResult === true) {
    const { withResult, ...original } = v;
    const q = controlQuery(target, original);
    if (q && 'requestId' in q) return { ...q, withResult };
    return;
  }
  if (change(v)) return { ...v, ...target };
  const { operation, panel, lookup } = v;
  const count = Object.keys(v).length;
  if (controlReceipt(operation) && count === 4 && key(v.requestId))
    return { ...target, operation, requestId: v.requestId };
  if (!controlRead(operation)) return;
  if (count === 3) return { ...target, operation };
  if (
    count === 5 &&
    panel === 'polls' &&
    record({ closed: bool, before: nullable(integer) })(v.polls)
  )
    return { ...target, operation, panel, polls: v.polls };
  if (count === 4 && (panel === 'people' || panel === 'events'))
    return { ...target, operation, panel };
  if (
    count === 5 &&
    panel === 'events' &&
    typeof lookup === 'string' &&
    /^[1-9][0-9]{0,9}$/.test(lookup)
  )
    return { ...target, operation, panel, lookup };
}
const basicOutcome = record({
  result: oneOf(
    'sending',
    'deliveryUnknown',
    'topicMissing',
    'tooLong',
    'quota',
    'silent',
    'invalidTime',
    'noMention',
    'checkMention',
    'rateLimited',
    'finished',
    'banFailed',
    'banUnknown',
    'manual',
    'prepared',
    'done',
    'conflict',
    'invalid',
    'unavailable',
    'working',
    'absent',
    'unknown',
    'rejected',
  ),
  proof: nullable(key),
});
const operationResult = record({
  kind: oneOf('reminder', 'poll', 'restriction'),
  id: (id: unknown): id is string => text(id) && /^[a-zA-Z0-9-]{1,48}$/.test(id),
});
export type OperationResult = Checked<typeof operationResult>;
const completed = record({
  result: oneOf('done'),
  proof: (v: unknown): v is null => v === null,
  target: operationResult,
});
export type ControlOutcome = Checked<typeof basicOutcome> | Checked<typeof completed>;
export function validOutcome(v: unknown): v is ControlOutcome {
  return basicOutcome(v) || completed(v);
}
