import { setTimeout as delay } from 'node:timers/promises';
import type { ConnectionScope, UserId } from '../contracts/index';
import type { createVkChannel } from '../channels/vk/channel';
import { civilDay, upcoming } from '../core/birthdays/calendar';
import { birthdayDelivery, type Delivery } from '../storage/birthday-delivery';
import type { Storage } from '../storage/types';
import { birthdayCalendar } from './birthday-calendar';

interface Recipient {
  user: UserId;
  name: string;
}
function greeting(rows: readonly Recipient[]) {
  return (
    rows.map((row) => row.name).join(', ') +
    ', с днём рождения! Желаю радости, здоровья и хороших людей рядом!'
  );
}
export function birthdayWorker(options: {
  storage: Storage;
  channel: Pick<ReturnType<typeof createVkChannel>, 'birthdays' | 'deliverBirthday'>;
  signal: AbortSignal;
  limit: number;
  current: (scope: ConnectionScope) => boolean;
  now?: () => number;
}) {
  const { channel, storage, signal } = options;
  const clock = options.now ?? Date.now;
  const store = birthdayDelivery(storage);
  async function tick(scope: ConnectionScope) {
    const active = () => !signal.aborted && options.current(scope);
    if (!active()) return;
    const due = store.claim(scope, clock());
    if (!due) return;
    const calendar = birthdayCalendar(storage, scope, channel.birthdays);
    async function today(recipients?: readonly Recipient[]) {
      const only = recipients && new Set(recipients.map((row) => row.user));
      const data = await calendar.load(signal, clock(), only, true);
      const from = civilDay(data.local);
      return {
        signature: data.signature,
        entries: upcoming(data.entries, data.local, { from, to: from }).sort((a, b) =>
          a.user.localeCompare(b.user),
        ),
      };
    }
    const list = await today();
    const valid = () =>
      active() && store.allowed(scope, due, clock()) && calendar.current(list.signature, clock());
    if (!valid()) return;
    if (!list.entries.length) {
      store.defer(scope, due.revision, clock());
      return;
    }
    const history = store.history(scope, due.year);
    const seen = new Set(history.map((row) => row.user));
    const uncertain = new Map<number, Delivery[]>();
    for (const row of history) {
      if (row.state === 'delivered' || row.day !== due.day) continue;
      const part = uncertain.get(row.sendId) ?? [];
      part.push(row);
      uncertain.set(row.sendId, part);
    }
    const publish = async (rows: readonly Recipient[], previous?: Delivery) => {
      if (!rows.length || !valid()) return;
      const check = await today(rows);
      if (
        !valid() ||
        !rows.every((row) =>
          check.entries.some((person) => person.user === row.user && person.name === row.name),
        )
      )
        return;
      const attempt = store.part(
        scope,
        due.year,
        due.day,
        rows.map((row) => row.user),
        valid,
        options.limit,
        clock,
        previous,
      );
      let result: 'failed' | 'delivered' | 'unknown' = 'unknown';
      try {
        result = await channel.deliverBirthday(
          scope,
          greeting(rows),
          { signal, isCurrent: valid, allow: async () => valid() },
          attempt.part,
        );
      } finally {
        attempt.finish(result);
      }
    };
    for (const part of uncertain.values()) {
      const recipients = part.flatMap((item) =>
        list.entries.filter((person) => person.user === item.user),
      );
      if (recipients.length === part.length) await publish(recipients, part[0]);
    }
    const fresh = list.entries.filter((person) => !seen.has(person.user));
    for (let i = 0; i < fresh.length && valid(); i += 12) await publish(fresh.slice(i, i + 12));
    if (!fresh.length && !uncertain.size && valid()) store.defer(scope, due.revision, clock());
  }
  async function run(select: () => readonly ConnectionScope[] | undefined) {
    while (!signal.aborted) {
      const scopes = select() ?? [];
      // Сетевые обращения выполняются после освобождения транзакции очереди.
      for (let i = 0; i < scopes.length && !signal.aborted; i += 4) {
        await Promise.all(
          scopes.slice(i, i + 4).map(async (scope) => {
            try {
              await tick(scope);
            } catch (error) {
              if (!signal.aborted && options.current(scope)) throw error;
            }
          }),
        );
      }
      try {
        await delay(15_000, undefined, { signal });
      } catch {
        return;
      }
    }
  }
  return { tick, run, due: store.due };
}
