import type {
  ActivityKind,
  ActivityPage,
  ActivityQuery,
  ToolActor,
  ToolOutcome,
} from '../contracts/tool-activity';
import type { ConnectionScope, UserId } from '../contracts/index';
import { historyBounds } from './history-retention-store';
import { metricsRetention } from './metrics-retention';
import { readMediaBuckets } from './media-activity-store';

import type { Database } from 'better-sqlite3';
import type { MediaActivity } from '../contracts/media-activity';

export const activityLifetime = 7 * 86_400_000;

export function beginToolActivity(
  db: Database,
  job: number,
  actor: ToolActor,
  operation: string,
  now: number,
) {
  return Number(
    db
      .prepare(
        "INSERT INTO tool_activity(job_id,at,actor,operation,outcome) VALUES(?,?,?,?,'started')",
      )
      .run(job, now, actor, operation).lastInsertRowid,
  );
}

export function finishToolActivity(db: Database, job: number, id: number, outcome: ToolOutcome) {
  db.prepare(
    "UPDATE tool_activity SET outcome=? WHERE job_id=? AND id=? AND outcome='started' AND actor<>'media'",
  ).run(outcome, job, id);
}

export function mediaActivity(
  db: Database,
  job: number,
  event: MediaActivity,
  now: number,
  edit = false,
) {
  db.prepare(
    "INSERT INTO tool_activity(job_id,at,actor,operation,outcome,source) VALUES(?,?,'media',?,?,?)",
  ).run(job, now, event.operation, event.outcome, edit ? 'edit' : (event.source ?? ''));
}

// Повторная доставка того же результата меняет статус, но не создаёт новый заказ.
export function recordDelivery(
  db: Database,
  job: number,
  operation: 'delivered_photo' | 'delivered_slide' | 'delivered_document',
  source: string,
  outcome: MediaActivity['outcome'],
  at: number,
) {
  db.prepare(
    `INSERT INTO tool_activity(job_id,at,actor,operation,outcome,source)
    VALUES(?,?,'media',?,?,?)
    ON CONFLICT DO UPDATE SET at=excluded.at,outcome=excluded.outcome
      WHERE tool_activity.outcome<>'ok' AND excluded.outcome='ok'`,
  ).run(job, at, operation, outcome, source);
}

export function pruneActivity(db: Database, now: number) {
  return db
    .prepare(
      'DELETE FROM tool_activity WHERE id IN (SELECT id FROM tool_activity WHERE at<=? LIMIT 100)',
    )
    .run(now - activityLifetime).changes;
}

// Имена операций поступают из кода инструментов. Фразы собеседников здесь не разбираются.
interface ActivityRow {
  job: number;
  sourceId: number;
  author: UserId | null;
  name: string;
  at: number;
  actor: ToolActor | 'media';
  operation: string;
  source: string;
  outcome: string;
}
function selected(kind: ActivityKind, row: Pick<ActivityRow, 'actor' | 'operation' | 'source'>) {
  const op = row.operation;
  switch (kind) {
    case 'all':
      return true;
    case 'helpers':
      return row.actor === 'helper' || op === 'delegate' || op === 'read_delegation';
    case 'weather':
      return op === 'get_weather';
    case 'documents':
      return [
        'create_file',
        'document_operation',
        'read_document',
        'delivered_document',
        'delivered_slide',
      ].includes(op);
    case 'reminders':
      return op.includes('reminder');
    case 'products':
      return op.startsWith('product_') || row.source === 'product';
    case 'images':
      return (
        op === 'generate_image' ||
        op === 'make_meme' ||
        op.startsWith('image_') ||
        op === 'delivered_photo'
      );
    case 'search':
      return (
        [
          'search',
          'web_search',
          'search_facts',
          'serper',
          'tavily',
          'serper_search',
          'tavily_search',
          'open_web_page',
          'read_web_sources',
          'select_web_evidence',
          'page',
          'extract',
          'tavily_extract',
          'tavily_research',
          'research_create',
          'research_status',
          'product_check',
        ].includes(op) || op.startsWith('product_')
      );
  }
}
const day = 86400000;
const iso = (n: number) => new Date(n).toISOString();

function olderTotals(
  db: Database,
  scope: ConnectionScope,
  query: ActivityQuery,
  until: number,
  now: number,
) {
  if (
    query.view !== 'summary' ||
    query.operation ||
    query.reply ||
    query.user ||
    query.from >= until
  )
    return;
  // Сводки часового пояса UTC нельзя дробить на произвольные периоды.
  const from = Math.max(metricsRetention(now).day, Math.ceil(query.from / day) * day);
  const to = Math.floor(Math.min(query.through + 1, until) / day) * day;
  if (from >= to) return;
  const buckets = readMediaBuckets(db, scope, 'day', from, to - 1);
  const totals = new Map<string, number>();
  for (const r of buckets.rows) {
    if (!selected(query.kind, { actor: 'media', operation: r.operation, source: r.source ?? '' }))
      continue;
    const key = [r.operation, r.source, r.outcome].filter(Boolean).join('/');
    totals.set(key, (totals.get(key) ?? 0) + r.count);
  }
  if (!totals.size) return;
  return {
    from: iso(from),
    until: iso(to),
    note: 'Только имеющиеся суточные итоги UTC по медиа и сети, без имён. Пробелы возможны.',
    totals: [...totals].sort(),
  };
}

export function readActivity(
  db: Database,
  scope: ConnectionScope,
  group: boolean,
  cutoff: number,
  query: ActivityQuery,
  now: number,
  at = now,
  retentionDays = 7,
): ActivityPage {
  const history = historyBounds(db, scope.chatId, at);
  const first = db
    .prepare(
      'SELECT max(s.started_at,c.created_at) FROM tool_activity_start s JOIN chats c ON c.chat_id=?',
    )
    .pluck()
    .get(scope.chatId) as number | undefined;
  const lifetime = Math.min(activityLifetime, retentionDays * day);
  const floor = Math.max(at - lifetime + 1, history.expiredThrough + 1, first ?? at);
  const from = Math.max(query.from, floor);
  const partial = query.from < floor || history.clearedThrough > 0;
  const older =
    group && !history.clearedThrough ? olderTotals(db, scope, query, floor, now) : undefined;
  // В SQLite CROSS JOIN с условием фиксирует порядок. Идём от задач конкретного
  // подключения к сообщению по первичному ключу, не сканируем переписку для каждой задачи.
  const rows = db
    .prepare(
      `
 SELECT e.job_id AS job,m.id AS sourceId, CASE WHEN q.initiative_cause IS NULL AND q.group_reply_assessment IS NOT 'initiative' THEN m.user_id END AS author,
 m.author_name AS name,e.at,e.actor,e.operation,e.source,e.outcome
 FROM response_traces t JOIN queue_jobs q ON q.id=t.job_id
 CROSS JOIN context_visible_messages m ON m.chat_id=t.chat_id AND m.id=t.message_id
 CROSS JOIN tool_activity e ON e.job_id=t.job_id
 WHERE t.chat_id=@chat AND t.generation=@generation AND t.expires_at>@now
 AND m.id>@cleared AND m.id<@cutoff AND m.timestamp>@expired
 AND m.role='user' AND m.purpose='conversation'
 AND (@author IS NULL OR (q.initiative_cause IS NULL AND q.group_reply_assessment IS NOT 'initiative' AND m.user_id=@author))
 AND (@reply IS NULL OR m.platform_message_id=@reply)
 AND (@operation IS NULL OR e.operation=@operation)
 AND e.at BETWEEN @from AND @through
 ORDER BY e.at DESC,e.id DESC`,
    )
    .iterate({
      chat: scope.chatId,
      generation: scope.generation,
      now,
      cutoff,
      from: Math.max(from, now - lifetime + 1),
      through: query.through,
      cleared: history.clearedThrough,
      expired:
        now === at ? history.expiredThrough : historyBounds(db, scope.chatId, now).expiredThrough,
      author: query.user ?? null,
      reply: query.reply ?? null,
      operation: query.operation ?? null,
    }) as Iterable<ActivityRow>;
  // Статус ответа нужен только для показанных событий. Тело трассы в выдачу не попадает.
  const receipt =
    query.view === 'events'
      ? db
          .prepare(
            "SELECT json_extract(payload,'$.publication.status') FROM response_traces WHERE job_id=? AND chat_id=? AND generation=?",
          )
          .pluck()
      : undefined;
  const events: Record<string, unknown>[] = [];
  const sources = new Set<number>(),
    subjects = new Set<UserId>(),
    requests = new Set<number>();
  const totals = new Map<string, number>();
  let calls = 0,
    seen = 0,
    unfinished = false;
  for (const row of rows) {
    if (!selected(query.kind, row)) continue;
    if (row.author) requests.add(row.job);
    if (row.actor !== 'media') {
      calls++;
      if (row.outcome === 'started') unfinished = true;
    }
    if (query.view === 'events') {
      if (seen++ < query.offset) continue;
      if (events.length === 8) break;
      const publication = receipt?.get(row.job, scope.chatId, scope.generation);
      const number = row.author?.split(':').at(-1);
      if (row.author) subjects.add(row.author);
      sources.add(row.sourceId);
      events.push({
        at: iso(row.at),
        by: row.actor,
        action: row.operation,
        result: row.outcome,
        ...(row.source && { source: row.source }),
        ...(row.author
          ? {
              name: Array.from(row.name.replace(/\s+/gu, ' ')).slice(0, 48).join(''),
              ...(number && /^\d{1,20}$/u.test(number) && { number }),
            }
          : { automatic: true }),
        ...(typeof publication === 'string' && { reply: publication }),
      });
    } else {
      const key = [row.actor, row.operation, row.source, row.outcome].filter(Boolean).join('/');
      totals.set(key, (totals.get(key) ?? 0) + 1);
    }
  }
  const window = {
    from: from > query.through ? null : iso(from),
    through: iso(query.through),
    ...(partial && { partial: true }),
    ...(unfinished && { unconfirmed: true }),
  };
  const data =
    query.view === 'events'
      ? {
          ...window,
          events,
          ...(seen > query.offset + events.length && { next: query.offset + events.length }),
        }
      : {
          ...window,
          ...(from <= query.through && { requests: requests.size, calls }),
          totals: [...totals].sort(),
          ...(older && { older }),
        };
  return { data, sources: [...sources], subjects: [...subjects] };
}
