import type { Database } from 'better-sqlite3';
import type { ConnectionScope } from '../contracts/index';
import { decisionReader } from './context-reader';
import { historyBounds } from './history-retention-store';
function bounds(db: Database, scope: ConnectionScope, cutoff: number) {
  const b = historyBounds(db, scope.chatId);
  return [scope.chatId, b.clearedThrough, b.expiredThrough, cutoff] as const;
}
/** Только адресный вопрос о встрече. Реплики с ответами отбираются до отсечки вопроса. */
export function meetingEvidence(db: Database, scope: ConnectionScope, cutoff: number) {
  // Сначала берём совпадения FTS. Повторное соединение найденных строк
  // с тем же представлением заставляло SQLite повторять поиск на каждой строке чата.
  const seeds = db
    .prepare(
      `SELECT m.id FROM messages_fts CROSS JOIN context_visible_messages m ON m.id=messages_fts.rowid
      WHERE messages_fts MATCH 'встреч* OR сбор OR собираемся' AND m.chat_id=? AND m.id>? AND m.timestamp>?
       AND m.id<? AND m.purpose='conversation' ORDER BY messages_fts.rowid DESC LIMIT 5`,
    )
    .pluck()
    .all(...bounds(db, scope, cutoff)) as number[];
  return journalEvidence(db, scope, cutoff, seeds);
}

/** Объединяем опоры по журналу. У соседних списков нет общей нумерации. */
export function journalEvidence(
  db: Database,
  scope: ConnectionScope,
  cutoff: number,
  seeds: readonly number[],
  revision = 0,
) {
  return mergeBranches(decisionReader(db, scope, cutoff), seeds, revision);
}

export function mergeBranches(
  reader: ReturnType<typeof decisionReader>,
  seeds: readonly number[],
  revision = 0,
) {
  type Row = NonNullable<ReturnType<typeof reader.get>> & { branch?: number };
  const groups = new Map<number, number>();
  const pool = new Map<number, Row>();
  const roots = new Set<number>();
  const anchors = [...new Set(seeds)];
  let incomplete = anchors.length > 4;
  for (const id of anchors.slice(0, 4)) {
    const branch = reader.branch(id);
    if (!branch) {
      incomplete = true;
      continue;
    }
    incomplete ||= branch.incomplete;
    roots.add(branch.root);
    if (!groups.has(branch.root)) groups.set(branch.root, groups.size + 1);
    for (const row of branch.rows) pool.set(row.id, { ...row, branch: groups.get(branch.root)! });
  }
  const all = [...pool.values()].sort((a, b) => a.id - b.id);
  // Начало и привязка выбора важнее середины длинной ветки.
  const keep = new Set([...roots, ...anchors.filter((id) => pool.has(id)).slice(0, 4)]);
  for (const row of [...all].reverse()) {
    if (keep.size >= 8) break;
    keep.add(row.id);
  }
  const rows = all.filter((r) => keep.has(r.id));
  if (groups.size === 1) for (const row of rows) delete row.branch;
  return {
    revision,
    incomplete:
      incomplete ||
      all.length > rows.length ||
      rows.some(
        (r) =>
          r.truncated ||
          (r.parentRef && !rows.some((p) => p.id < r.id && p.localRef === r.parentRef)),
      ),
    rows,
  };
}
