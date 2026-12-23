import type { CabinetTarget } from './cabinet-bot';
import type { ChatId, UserId } from './identifiers';
import { bool, integer, list, nullable, oneOf, record, text } from './cabinet-controls';

type View = 'owner' | 'local';
export type ReminderQuery =
  | { operation: 'my_reminders'; view: View }
  | ({ operation: 'group_reminders'; view: View } & CabinetTarget);
export const readsReminders = oneOf('my_reminders', 'group_reminders');
const positive = (v: unknown): v is number => integer(v) && v > 0;
const chat = (v: unknown): v is ChatId =>
  text(v) && /^vk:[1-9]\d{0,15}$/.test(v) && Number.isSafeInteger(Number(v.slice(3)));
const author = (v: unknown): v is UserId => chat(v) && Number(v.slice(3)) < 2_000_000_000;
const date = (v: unknown): v is number => integer(v) && v < 8640000000000000;
const personal = record({ operation: oneOf('my_reminders'), view: oneOf('local', 'owner') });
const common = record({
  operation: oneOf('group_reminders'),
  view: oneOf('local', 'owner'),
  chatId: chat,
  generation: positive,
});
export function reminderQuery(v: unknown): v is ReminderQuery {
  return personal(v) || common(v);
}
export const reminderKind = oneOf('private', 'reply', 'group');
const row = record({
  kind: reminderKind,
  id: positive,
  chatId: chat,
  generation: positive,
  title: nullable(text),
  author,
  name: nullable(text),
  mine: bool,
  state: oneOf('draft', 'pending', 'sending', 'unknown', 'delivered', 'cancelled', 'missed'),
  dueAt: nullable(date),
  expiresAt: nullable(date),
  timezone: nullable(text),
  text: nullable(text),
  version: (v: unknown): v is string => text(v) && /^[A-Za-z0-9_-]{43}$/.test(v),
});
type Validated<G> = G extends (v: unknown) => v is infer T ? T : never;
export type CabinetReminder = Validated<typeof row>;
const schedule = record({ items: list(row) });
export type CabinetSchedule = Validated<typeof schedule>;
export function validSchedule(q: ReminderQuery, v: unknown): v is CabinetSchedule {
  return (
    schedule(v) &&
    v.items.every((item) => {
      if (
        q.operation === 'group_reminders' &&
        (item.kind !== 'group' || item.chatId !== q.chatId || item.generation !== q.generation)
      )
        return false;
      if ((q.operation === 'my_reminders' || item.state === 'draft') && !item.mine) return false;
      if (
        item.kind === 'private'
          ? item.chatId !== item.author
          : Number(item.chatId.slice(3)) < 2_000_000_000
      )
        return false;
      if (item.state === 'draft') return item.expiresAt !== null && item.dueAt === null;
      if (item.state === 'cancelled' && item.dueAt === null) return item.text === null;
      if (item.dueAt === null || item.timezone === null) return false;
      try {
        new Intl.DateTimeFormat('ru', { timeZone: item.timezone });
      } catch {
        return false;
      }
      return item.state === 'pending'
        ? !!item.text
        : item.state === 'sending' || item.text === null;
    })
  );
}
