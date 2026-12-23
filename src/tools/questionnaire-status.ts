import { createHash } from 'node:crypto';
import type { UserId } from '../contracts/identifiers';
import type { PublicRoster } from './participants';

export type FormStates = ReadonlyMap<UserId, 'filled' | 'empty' | 'unknown'>;

export function formPage(
  view: PublicRoster,
  states: FormStates,
  args: Record<string, unknown>,
  anchor?: UserId,
) {
  const all = view.members
    .filter((p) => p.present)
    .map((p) => ({ ...p, status: states.get(p.user) ?? 'unknown' }))
    .sort((a, b) => a.name.localeCompare(b.name, 'ru') || a.user.localeCompare(b.user));
  const mode = args.forms;
  const filled = all.filter((p) => p.status === 'filled').length;
  const empty = all.filter((p) => p.status === 'empty').length;
  const unknown = all.length - filled - empty;
  const incomplete =
    !view.complete ||
    unknown > 0 ||
    view.members.some((p) => !p.present && states.get(p.user) === 'unknown');
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        mode,
        incomplete,
        all.map((p) => [p.user, p.participationRevision, p.name, p.status]),
      ]),
    )
    .digest('hex')
    .slice(0, 16);
  const cursor = typeof args.cursor === 'string' ? args.cursor : '';
  const [key, index] = cursor.split('.');
  const changed = !!cursor && key !== fingerprint;
  const start = !changed && index && /^\d{1,6}$/.test(index) ? Number(index) : 0;
  const query = String(args.query ?? '')
    .trim()
    .toLocaleLowerCase('ru');
  const filtered =
    mode === 'person'
      ? all.filter((p) =>
          args.ref ? anchor === p.user : query && p.name.toLocaleLowerCase('ru').includes(query),
        )
      : all.filter((p) => p.status === mode);
  const clarify = mode === 'person' && filtered.length !== 1;
  const page = clarify ? [] : filtered.slice(start, start + Math.min(Number(args.limit ?? 10), 10));
  const end = start + page.length;
  return {
    text: JSON.stringify({
      ...(mode !== 'person' && { filled, empty, unknown }),
      incomplete,
      ...(changed && { changed: 'Состав или анкеты изменились. Начни обновлённый список заново.' }),
      ...(clarify && { clarify: 'Попроси упомянуть участника либо ответить на его сообщение.' }),
      ...(mode !== 'counts' && {
        total: filtered.length,
        participants: page.map((p) => ({ name: p.name, status: p.status })),
        next: !clarify && end < filtered.length ? fingerprint + '.' + end : null,
      }),
    }),
    subjectIds: page.map((p) => p.user),
    sourceIds: page.flatMap((p) => p.sourceIds),
    fingerprint,
  };
}
