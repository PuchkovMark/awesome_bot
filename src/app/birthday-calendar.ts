import type { ConnectionScope, UserId } from '../contracts/index';
import type { ReadBirthdays } from '../contracts/adapter';
import { civilDay, civilDate, localDay, upcoming, period } from '../core/birthdays/calendar';
import { resolveBirthday, displayBirthday, type Birthday } from '../core/birthdays/sources';
import { birthdaySources } from '../storage/birthday-sources';
import { participantRegistryStore } from '../storage/participant-registry';
import { chatControlStore } from '../storage/chat-control-store';
import { lifecycleBackend } from '../storage/lifecycle-store';
import type { Storage } from '../storage/types';
import { selectParticipant } from './participant-selection';

export const calendarActions = new Set([
  'nearestBirthdays',
  'nextAfterToday',
  'birthdayPeriod',
  'birthdaysToday',
  'myBirthday',
  'memberBirthday',
]);
export function publicNames(storage: Storage, scope: ConnectionScope) {
  const roster = participantRegistryStore(storage).publicMembers(scope, Number.MAX_SAFE_INTEGER);
  const forms = lifecycleBackend(storage).transaction(
    scope,
    (db) =>
      db
        .prepare(
          `SELECT user_id,form FROM address_preferences a WHERE chat_id=? AND generation=? AND visibility='chat' AND form IS NOT NULL
 AND NOT EXISTS(SELECT 1 FROM connection_source_boundaries b WHERE b.chat_id=a.chat_id AND b.input_floor>=a.form_message_id)`,
        )
        .all(scope.chatId, scope.generation) as { user_id: UserId; form: string }[],
  );
  const names = new Map(forms.map((row) => [row.user_id, row.form]));
  return {
    complete: roster.complete,
    rows: roster.rows
      .filter((row) => row.status === 'present')
      .map((row) => ({ ...row, address: names.get(row.user) })),
  };
}
export function safeName(name: string | null, user: UserId) {
  const text = name
    ?.replace(/[^\p{L}\p{M} .'-]/gu, '')
    .replace(/\s+/gu, ' ')
    .trim()
    .slice(0, 60);
  return text || 'Участник ' + user;
}
export function birthdayCalendar(
  storage: Storage,
  scope: ConnectionScope,
  read: ReadBirthdays | undefined,
) {
  function snapshot(now: number) {
    const local = localDay(now, chatControlStore(storage).read(scope).timezone);
    const roster = publicNames(storage, scope);
    const candidates = birthdaySources(storage).roster(scope);
    const pending = lifecycleBackend(storage).transaction(
      scope,
      (db) =>
        !!db
          .prepare('SELECT 1 FROM profile_update_waiting WHERE chat_id=? AND generation=? LIMIT 1')
          .get(scope.chatId, scope.generation),
    );
    const people = roster.rows
      .flatMap((row) => {
        const entry = candidates.get(row.user);
        return entry
          ? [{ ...row, ...entry, label: safeName(row.address ?? row.name, row.user) }]
          : [];
      })
      .sort((a, b) => a.user.localeCompare(b.user));
    // Номер реплики меняется даже при неизменном имени. Учитываем саму подпись,
    // основания даты и ревизию участия, чтобы разговор не прерывал расчёт.
    const signature = JSON.stringify([
      civilDay(local),
      people.map(({ user, participationRevision, label, dates, origins, override, skip }) => [
        user,
        participationRevision,
        label,
        dates,
        origins,
        override,
        skip,
      ]),
      roster.complete,
    ]);
    return { people, complete: roster.complete, pending, local, signature };
  }
  async function load(
    signal: AbortSignal,
    now: number,
    only?: UserId | ReadonlySet<UserId>,
    greetings = false,
  ) {
    const state = snapshot(now);
    const people = state.people.filter(
      (p) =>
        (!only || (typeof only === 'string' ? p.user === only : only.has(p.user))) &&
        (!greetings || !p.skip),
    );
    const users = people.filter((p) => !p.override).map((p) => p.user);
    let incomplete = !state.complete || state.pending;
    const vk = new Map<UserId, Birthday | null>();
    for (let i = 0; i < users.length; i += 100) {
      signal.throwIfAborted();
      const batch = users.slice(i, i + 100);
      if (!read) {
        incomplete = true;
        break;
      }
      try {
        const rows = await read(scope, batch, signal);
        for (const user of batch) {
          const date = rows.get(user);
          if (date === undefined) incomplete = true;
          else vk.set(user, date);
        }
      } catch {
        signal.throwIfAborted();
        incomplete = true;
      }
    }
    const entries = people.flatMap((person) => {
      const remote = vk.get(person.user);
      const date = resolveBirthday(
        remote ? [...person.dates, remote] : person.dates,
        person.override,
      );
      const origins = person.override
        ? ['ваше уточнение в этой беседе']
        : [...new Set([...person.origins, ...(remote ? ['профиль VK'] : [])])];
      return date
        ? [{ user: person.user, name: person.label, date, origins, skip: person.skip }]
        : [];
    });
    return { entries, local: state.local, incomplete, signature: state.signature };
  }
  async function answer(
    signal: AbortSignal,
    now: number,
    action: string,
    author: UserId,
    argument?: string,
    mentions: readonly UserId[] = [],
  ) {
    const state = snapshot(now);
    const simple = (text: string) => ({ text, signature: state.signature });
    let only: UserId | undefined;
    if (action === 'myBirthday') only = author;
    if (action === 'memberBirthday') {
      only =
        mentions.length <= 1
          ? selectParticipant(
              state.people,
              state.complete,
              mentions[0] ? undefined : argument,
              mentions[0],
            )
          : undefined;
      if (!only)
        return simple('Уточните участника упоминанием. Если дата скрыта, показать её не смогу.');
    }
    const today = civilDay(state.local);
    const window =
      action === 'birthdayPeriod'
        ? period(state.local, argument ?? '')
        : action === 'nextAfterToday'
          ? { from: today + 1 }
          : action === 'birthdaysToday'
            ? { from: today, to: today }
            : undefined;
    if (action === 'birthdayPeriod' && !window)
      return simple('Уточните период, например «с 30 декабря по 1 января» или «на 7 дней».');
    const data = await load(signal, now, only);
    const entries = upcoming(data.entries, data.local, window);
    const lines = entries.map(
      (row) =>
        row.name +
        ' — ' +
        displayBirthday(civilDate(row.when)) +
        (row.when === today ? ' (сегодня)' : ''),
    );
    const own = action === 'myBirthday' ? data.entries[0] : undefined;
    const text = own
      ? 'Ваш день рождения — ' +
        displayBirthday(own.date) +
        '. Основание — ' +
        own.origins.join(', ') +
        '. ' +
        (own.skip ? 'Вы отказались от поздравлений.' : 'Вы разрешили поздравления.')
      : only && !entries.length
        ? 'Нет доступной однозначной даты. Её может уточнить сам участник.'
        : !data.entries.length
          ? 'У меня пока нет доступных дат. Можешь написать, например, «Мой день рождения 12 мая».'
          : !lines.length
            ? 'В этот период я не нашёл именинников.'
            : lines.join('\n');
    return simple(
      text + (data.incomplete ? '\nОтвет по доступным данным. Не всё удалось проверить.' : ''),
    );
  }
  return {
    load,
    answer,
    current: (signature: string, now: number) => snapshot(now).signature === signature,
  };
}
