import { refreshSnapshot } from './cabinet-refresh';
import { questionnaireStatuses } from './questionnaire-status';
import { movementWindow, coverage } from './participant-movements';
import { createHash } from 'node:crypto';
import type { CabinetWatch, CabinetLiveSnapshot } from '../contracts/cabinet-live';
import type { Database } from 'better-sqlite3';
import type { CabinetTarget } from '../contracts/cabinet-bot';
import type {
  MemberChat,
  MemberChatList,
  MemberSection,
  MemberReport,
} from '../contracts/cabinet-participants';
import type { SplitAmounts } from '../contracts/cabinet-reports';
import type { ChatId, UserId } from '../contracts/identifiers';
import type { metricsWindow } from '../core/chat-request-metrics';
import { historyBounds } from './history-retention-store';
import { activityMessages, priorJobs, priorTokens, reportRequests } from './participant-history';
import { messageTimeline, messageChecks } from './participant-message-timeline';
import type { Connection } from './connection';
import type { Storage } from './types';

const connections = new WeakMap<Storage, Connection>();
export function registerCabinetParticipants(storage: Storage, connection: Connection) {
  connections.set(storage, connection);
}

const localGroups = `FROM chat_connections c JOIN chats s USING(chat_id) JOIN bot_admin_grants g ON g.chat_id=c.chat_id AND g.user_id=@actor
 WHERE c.state='active' AND s.enabled=1
 AND NOT EXISTS(SELECT 1 FROM active_admin_denials d WHERE d.chat_id=c.chat_id AND d.user_id=@actor)
 AND NOT EXISTS(SELECT 1 FROM participant_departures d WHERE d.chat_id=c.chat_id AND d.generation=c.generation AND d.user_id=@actor AND (d.returned_at IS NULL OR d.needs_verification=1))
 AND NOT EXISTS(SELECT 1 FROM admin_presence p WHERE p.chat_id=c.chat_id AND p.generation=c.generation AND p.user_id=@actor AND p.present=0)`;

export function memberChats(
  storage: Storage,
  actor: UserId,
  group: (id: ChatId) => boolean,
  after = '',
): MemberChatList {
  const rows = connections.get(storage)!.run((db) => {
    const page: MemberChat[] = [];
    const candidates = db
      .prepare(
        `SELECT c.chat_id AS chatId,c.generation,s.title,
      CASE WHEN max(g.basis='creator') THEN 'creator' ELSE 'admin' END AS role ${localGroups}
      AND c.chat_id>@after GROUP BY c.chat_id ORDER BY c.chat_id`,
      )
      .iterate({ actor, after }) as Iterable<MemberChat>;
    for (const row of candidates) {
      if (group(row.chatId)) page.push(row);
      if (page.length > 50) break;
    }
    return page;
  });
  return { chats: rows.slice(0, 50), next: rows.length > 50 ? rows[49]!.chatId : null };
}

export function personalReminderTarget(storage: Storage, actor: UserId) {
  return connections
    .get(storage)!
    .run(
      (db) =>
        db
          .prepare(
            `SELECT c.chat_id AS chatId,c.generation FROM chat_connections c LEFT JOIN chats s USING(chat_id) WHERE c.chat_id=? AND c.state='active' AND coalesce(s.enabled,1)=1`,
          )
          .get(actor) as CabinetTarget | undefined,
    );
}
export function activeCabinetChat(storage: Storage, target: CabinetTarget): boolean {
  return connections.get(storage)!.run(
    (db) =>
      !!db
        .prepare(
          // Как в списке диалогов, до записи первых настроек активная беседа включена.
          `SELECT 1 FROM chat_connections c LEFT JOIN chats s USING(chat_id)
            WHERE c.chat_id=? AND c.generation=? AND c.state='active' AND coalesce(s.enabled,1)=1`,
        )
        .get(target.chatId, target.generation),
  );
}

export function localChat(
  storage: Storage,
  actor: UserId,
  target: CabinetTarget,
): MemberChat | undefined {
  return connections.get(storage)!.run(
    (db) =>
      db
        .prepare(
          `SELECT c.chat_id AS chatId,c.generation,s.title,
      CASE WHEN max(g.basis='creator') THEN 'creator' ELSE 'admin' END AS role ${localGroups}
      AND c.chat_id=@chatId AND c.generation=@generation GROUP BY c.chat_id`,
        )
        .get({ actor, chatId: target.chatId, generation: target.generation }) as
        MemberChat | undefined,
  );
}

/** Только число уже видимых сообщений, включая подтверждённую историю и границы удаления. */
export function messagesToday(storage: Storage, target: CabinetTarget, now: number): number {
  return connections.get(storage)!.run((db) => {
    const { clearedThrough, expiredThrough } = historyBounds(db, target.chatId, now);
    return db
      .prepare(`WITH ${activityMessages} SELECT count(*) FROM activity_messages`)
      .pluck()
      .get({
        chatId: target.chatId,
        generation: target.generation,
        cleared: clearedThrough,
        expired: Math.max(expiredThrough, now - (now % 86_400_000) - 1),
        through: now,
      }) as number;
  });
}

const fingerprint = (value: unknown) =>
  createHash('sha256').update(JSON.stringify(value)).digest('base64url');

export function cabinetSnapshot(
  storage: Storage,
  actor: UserId,
  query: CabinetWatch,
  group: (id: ChatId) => boolean,
  now: number,
): CabinetLiveSnapshot | null {
  return connections.get(storage)!.run((db) => {
    const target = query.chatId !== undefined;
    const local = query.view === 'local';
    const restriction = target ? ' AND c.chat_id=@chatId AND c.generation=@generation' : '';
    const scope = local
      ? `SELECT c.chat_id,c.generation,CASE WHEN max(g.basis='creator') THEN 'creator' ELSE 'admin' END role
         ${localGroups} ${restriction} GROUP BY c.chat_id`
      : `SELECT c.chat_id,c.generation,NULL AS role FROM chat_connections c WHERE c.chat_id GLOB 'vk:[0-9]*' ${restriction}`;
    const rows = db
      .prepare(
        `WITH visible AS (${scope})
      SELECT v.chat_id AS chatId,x.generation,x.role,c.revision,c.state,c.pause_reason,s.title,s.enabled,s.response_mode,
        v.journal,v.roster,v.usage,v.media,v.reports,v.diagnostics,v.budget FROM visible x
      JOIN cabinet_live_versions v USING(chat_id) JOIN chat_connections c USING(chat_id,generation) LEFT JOIN chats s USING(chat_id)
      ORDER BY v.chat_id`,
      )
      .all({ actor, chatId: query.chatId ?? '', generation: query.generation ?? 0 }) as {
      chatId: ChatId;
      generation: number;
      role: string | null;
      revision: number;
      state: string;
      pause_reason: string | null;
      title: string | null;
      enabled: number | null;
      response_mode: string | null;
      journal: number;
      roster: number;
      usage: number;
      media: number;
      reports: number;
      diagnostics: number;
      budget: number;
    }[];
    const visible = local ? rows.filter((row) => group(row.chatId)) : rows;
    if (query.topic === 'mine' && query.guard) {
      const schedule = visible.filter(
        (row) => group(row.chatId) && row.state === 'active' && row.enabled !== 0,
      );
      const personal = group(actor) ? undefined : personalReminderTarget(storage, actor);
      return refreshSnapshot(db, query.topic, schedule, group, now, query.view, personal);
    }
    if (query.topic) return refreshSnapshot(db, query.topic, visible, group, now, query.view);
    const changes: CabinetLiveSnapshot['changes'] = {};
    const hour = Math.floor(now / 3_600_000),
      day = Math.floor(hour / 24);
    const settings = (r: (typeof rows)[number]) => [
      r.chatId,
      r.generation,
      r.role,
      r.revision,
      r.state,
      r.pause_reason,
      r.title,
      r.enabled,
      r.response_mode,
    ];
    if (!target) {
      const accessible = new Set(
        visible
          .filter((r) => group(r.chatId) && r.state === 'active' && r.enabled !== 0)
          .map((r) => r.chatId + '/' + r.generation),
      );
      if (!local || accessible.size) {
        const authored = db
          .prepare(
            `SELECT chat_id AS chatId,generation,id,state,due_at,expires_at,draft FROM group_reminders WHERE author_id=? ORDER BY id`,
          )
          .all(actor) as (CabinetTarget & { id: number })[];
        const personal = db
          .prepare(
            `SELECT r.generation,r.id,r.state,r.due_at,r.expires_at,r.draft, (SELECT p.state FROM personal_reminder_parts p WHERE p.reminder_id=r.id AND p.stage='delivery' AND p.state!='ready' LIMIT 1) AS delivery FROM verified_reminders r JOIN chat_connections c USING(chat_id,generation) LEFT JOIN chats s USING(chat_id) WHERE r.chat_id=? AND c.state='active' AND coalesce(s.enabled,1)=1 ORDER BY r.id`,
          )
          .all(actor);
        changes.mine = fingerprint([
          personal,
          authored.filter((r) => accessible.has(r.chatId + '/' + r.generation)),
        ]);
      }
      changes.list = fingerprint([
        day,
        visible.map((r) => [settings(r), group(r.chatId) ? r.journal : 0, local ? 0 : r.media]),
      ]);
    } else {
      const r = visible[0];
      if (!r) return null;
      const drafts = group(r.chatId)
        ? db
            .prepare(
              `SELECT id,expires_at,draft FROM group_reminders WHERE chat_id=? AND generation=? AND author_id=? AND personal_reply IS NULL AND state='draft' ORDER BY id`,
            )
            .all(r.chatId, r.generation, actor)
        : [];
      changes.settings = fingerprint([
        drafts,
        settings(r),
        group(r.chatId)
          ? db
              .prepare(
                'SELECT revision,activity FROM cabinet_control_versions WHERE chat_id=? AND generation=?',
              )
              .get(r.chatId, r.generation)
          : 0,
      ]);
      changes.messages = fingerprint([hour, r.journal]);
      changes.movements = fingerprint([hour, r.roster]);
      changes.participants = fingerprint([day, r.journal, r.roster, r.usage]);
      changes.reports = fingerprint([hour, r.reports, r.media]);
      if (!local) {
        changes.diagnostics = fingerprint([hour, r.diagnostics]);
        changes.budget = fingerprint([day, r.budget]);
      }
    }
    return { changes, cursor: fingerprint([query.view, query.chatId, query.generation, changes]) };
  });
}

function tokenCounts(
  db: Database,
  scope: CabinetTarget & { cleared: number; expired: number },
  ids: string,
  from: number,
  through: number,
) {
  const totals = new Map<
    string,
    { input: bigint; output: bigint; unknownInput: bigint; unknownOutput: bigint; attempts: bigint }
  >();
  const rows = db
    .prepare(
      `WITH ${activityMessages},${priorJobs},${priorTokens}
 SELECT participant_id AS user,input_tokens AS input,output_tokens AS output,'model' AS source FROM chat_metrics_attempts
 WHERE chat_id=@chatId AND generation=@generation AND participant_id IN (SELECT value FROM json_each(@ids)) AND admitted_at BETWEEN @from AND @through
 UNION ALL SELECT participant_id,input_tokens,output_tokens,'generator' FROM chat_generator_tokens
 WHERE chat_id=@chatId AND generation=@generation AND participant_id IN (SELECT value FROM json_each(@ids)) AND at BETWEEN @from AND @through
 UNION ALL SELECT user_id,input_tokens,output_tokens,source FROM prior_tokens
 WHERE user_id IN (SELECT value FROM json_each(@ids)) AND at BETWEEN @from AND @through`,
    )
    .safeIntegers()
    .iterate({
      ...scope,
      ids,
      from,
      through,
    }) as Iterable<{ user: string; source: string; input: bigint | null; output: bigint | null }>;
  for (const r of rows) {
    const key = r.user + '/' + r.source;
    const t = totals.get(key) ?? {
      input: 0n,
      output: 0n,
      unknownInput: 0n,
      unknownOutput: 0n,
      attempts: 0n,
    };
    t.attempts++;
    if (r.input === null) t.unknownInput++;
    else t.input += r.input;
    if (r.output === null) t.unknownOutput++;
    else t.output += r.output;
    totals.set(key, t);
  }
  return (user: UserId, kind: 'model' | 'generator', available: boolean): SplitAmounts | null => {
    const t = totals.get(user + '/' + kind);
    if (!t && !available) return null;
    return {
      attempts: String(t?.attempts ?? 0),
      input: String(t?.input ?? 0),
      output: String(t?.output ?? 0),
      unknownInput: String(t?.unknownInput ?? 0),
      unknownOutput: String(t?.unknownOutput ?? 0),
    };
  };
}

export function memberReport(
  storage: Storage,
  actor: UserId,
  scope: CabinetTarget,
  local: boolean,
  window: ReturnType<typeof metricsWindow>,
  after = '',
  section?: MemberSection,
  observedAt = window.through,
  selection: { focus?: UserId; names?: ReadonlyMap<UserId, string>; missing?: UserId[] } = {},
): MemberReport | null {
  const { focus } = selection;
  const directory = section?.section === 'activity' ? section.directory : undefined;
  return connections.get(storage)!.run((db) =>
    db.transaction(() => {
      const { chatId, generation } = scope;
      const target = { chatId, generation };
      if (
        local &&
        !db
          .prepare(
            'SELECT 1 ' +
              localGroups +
              ' AND c.chat_id=@chatId AND c.generation=@generation LIMIT 1',
          )
          .get({ ...target, actor })
      )
        return null;
      const { meta, gaps, movements, started, retention, totals } = movementWindow(
        db,
        target,
        window,
        observedAt,
      );
      if (!meta) return null;
      const { from, through, period, granularity } = window;
      const bounds = historyBounds(db, chatId, observedAt);
      const sources = { ...target, cleared: bounds.clearedThrough, expired: bounds.expiredThrough };
      const historical =
        section && section.section !== 'activity'
          ? null
          : (db
              .prepare(
                `WITH ${activityMessages},${priorJobs},${priorTokens}
        SELECT (SELECT min(timestamp) FROM activity_messages) AS oldest,
               (SELECT count(*) FROM activity_messages WHERE timestamp>=@from) AS confirmed,
               (SELECT min(at) FROM prior_jobs) AS requests,(SELECT min(at) FROM prior_tokens) AS tokens,
               EXISTS(SELECT 1 FROM prior_jobs WHERE at BETWEEN @from AND @through) AS hasRequests,
               EXISTS(SELECT 1 FROM prior_tokens WHERE at BETWEEN @from AND @through) AS hasTokens`,
              )
              .get({ ...sources, from, through }) as {
              oldest: number | null;
              confirmed: number;
              requests: number | null;
              tokens: number | null;
              hasRequests: number;
              hasTokens: number;
            } | null);
      const oldest = historical?.oldest ?? null;
      const messageStart = Math.max(
        meta.clearedAt ?? (bounds.clearedThrough > 0 ? (oldest ?? meta.start) : 0),
        bounds.expiredThrough + 1,
        Math.min(oldest ?? meta.start, meta.start),
        retention,
      );
      const journalGaps = gaps.filter((g) => g.kind !== 'roster');
      const reportCoverage = (start: number) => coverage(start, from, through, journalGaps);
      let messageCoverage = reportCoverage(messageStart);
      if (messageCoverage === 'complete' && from < meta.start) messageCoverage = 'partial';
      const withMovement = !section || section.section === 'movements';
      const { total, coverage: movementCoverage } = totals(withMovement);
      const points = (withMovement ? window.points : []).map((at, i) => {
        const end = (window.points[i + 1] ?? through + 1) - 1;
        const n = movements(Math.max(at, retention), end, false);
        let state = coverage(started, at, end, gaps);
        if (state === 'none' && n.joined + n.departed > 0) state = 'partial';
        return {
          at,
          coverage: state,
          joined: state === 'none' ? null : n.joined,
          departed: state === 'none' ? null : n.departed,
        };
      });
      const intervals = withMovement
        ? (db
            .prepare(
              `SELECT earliest AS "from",latest AS through,count(*) FILTER(WHERE change='joined') AS joined,count(*) FILTER(WHERE change='absent') AS departed
   FROM participant_movements WHERE chat_id=? AND generation=? AND exact=0 AND latest>=? AND earliest<=? GROUP BY earliest,latest ORDER BY earliest,latest`,
            )
            .all(
              chatId,
              generation,
              Math.max(from, retention),
              through,
            ) as MemberReport['intervals'])
        : [];
      const earliestKnownMovement = withMovement
        ? (db
            .prepare(
              'SELECT min(earliest) FROM participant_movements WHERE chat_id=? AND generation=? AND latest>=? AND latest<=?',
            )
            .pluck()
            .get(chatId, generation, retention, through) as number | null)
        : null;
      const personalCoverage = reportCoverage(started);
      const historicCoverage = (present?: number) =>
        personalCoverage === 'none' && present ? 'partial' : personalCoverage;
      const requestCoverage = historicCoverage(historical?.hasRequests);
      const tokenCoverage = historicCoverage(historical?.hasTokens);
      const result: MemberReport = {
        period,
        from,
        through,
        granularity,
        people: meta.snapshotAt == null ? null : meta.people,
        snapshotAt: meta.snapshotAt,
        rosterComplete: !!meta.complete,
        coverage: {
          movements: movementCoverage,
          messages: messageCoverage,
          requests: requestCoverage,
          tokens: tokenCoverage,
        },
        starts: {
          movements: started,
          messages: messageStart,
          requests: Math.max(retention, Math.min(started, historical?.requests ?? started)),
          tokens: Math.max(retention, Math.min(started, historical?.tokens ?? started)),
        },
        total: movementCoverage === 'none' ? null : total,
        points,
        intervals,
        earliestKnownMovement,
        members: [],
        next: null,
      };
      if (section?.section === 'movements') return result;
      const { checks, incomplete } = messageChecks(db, sources, window);
      result.messageChecks = checks;
      if (section?.section === 'messages') {
        result.messageTimeline = messageTimeline(db, sources, window, incomplete, (at, end) =>
          coverage(
            Math.max(started, bounds.expiredThrough + 1, meta.clearedAt ?? 0),
            at,
            end,
            journalGaps,
          ),
        );
        result.coverage.messages = result.messageTimeline.total.coverage;
        checks.confirmed = result.messageTimeline.total.count;
        return result;
      }
      if (incomplete.size && (messageCoverage !== 'none' || historical?.confirmed))
        messageCoverage = 'partial';
      result.coverage.messages = messageCoverage;
      checks.confirmed =
        historical?.confirmed || (incomplete.size || messageCoverage === 'none' ? null : 0);
      const page = section?.section === 'activity' ? section : undefined;
      const roster = `SELECT p.user_id AS user FROM chat_participants p WHERE p.chat_id=@chatId AND p.status IN ('present','unknown') AND p.user_id>@after AND (@focus IS NULL OR p.user_id=@focus)
   AND NOT EXISTS(SELECT 1 FROM personal_deletions d WHERE d.chat_id=p.chat_id AND d.generation=@generation AND d.user_id=p.user_id AND d.confirmed_at IS NOT NULL)
   AND NOT EXISTS(SELECT 1 FROM participant_departures d WHERE d.chat_id=p.chat_id AND d.generation=@generation AND d.user_id=p.user_id AND (d.returned_at IS NULL OR d.needs_verification=1))`;
      let order = 'user ASC';
      if (page) {
        const column = { messages: 'messages', requests: 'requests', lastMessage: 'lastMessage' }[
          page.sort
        ];
        order = column + (page.direction === 'asc' ? ' ASC' : ' DESC') + ' NULLS LAST, user ASC';
        result.totalMembers = db
          .prepare('SELECT count(*) FROM (' + roster + ')')
          .pluck()
          .get({ ...target, after, focus: focus ?? null }) as number;
      }
      const named = db
        .prepare(
          `WITH roster AS (${roster} ${page ? '' : 'ORDER BY user LIMIT 51'}),${activityMessages},${priorJobs},${reportRequests},
   visible AS MATERIALIZED (SELECT m.* FROM activity_messages m JOIN roster p ON p.user=m.user_id),
   activity AS (SELECT user_id,count(*) FILTER(WHERE timestamp>=@from) AS messages,max(timestamp) AS lastMessage FROM visible GROUP BY user_id),
   names AS (SELECT user_id,author_name,row_number() OVER(PARTITION BY user_id ORDER BY timestamp DESC,id DESC) AS rank FROM visible WHERE author_name IS NOT NULL),
   requests AS (SELECT user_id,count(*) AS n FROM report_requests WHERE at BETWEEN @from AND @through GROUP BY user_id)
   SELECT p.user,n.author_name AS name,
    coalesce(a.messages,0) AS messages,a.lastMessage,coalesce(r.n,0) AS requests
    FROM roster p LEFT JOIN activity a ON a.user_id=p.user LEFT JOIN requests r ON r.user_id=p.user
    LEFT JOIN names n ON n.user_id=p.user AND n.rank=1
    ORDER BY ${order} LIMIT @limit OFFSET @offset`,
        )
        .all({
          ...sources,
          after,
          focus: focus ?? null,
          limit: directory ? -1 : (page?.limit ?? 51),
          offset: directory ? 0 : (page?.offset ?? 0),
          from: Math.max(from, retention),
          through,
        }) as {
        user: UserId;
        name: string | null;
        lastMessage: number | null;
        messages: number;
        requests: number;
      }[];
      const forms = directory ? questionnaireStatuses(db, scope, observedAt) : null;
      let rows = named.slice(0, 50);
      if (directory && page && forms) {
        const totals = { all: 0, filled: 0, empty: 0, unknown: 0 };
        const normalize = (text: string) => text.toLowerCase().replaceAll('ё', 'е').trim();
        const search = normalize(directory.search);
        for (const row of named) {
          row.name ??= selection.names?.get(row.user) ?? null;
          if (!row.name && search && !/^(?:id|vk:)?[0-9]+$/.test(search))
            selection.missing?.push(row.user);
        }
        result.missingNames = named.some((row) => !row.name);
        const matching = named.filter((row) => {
          const form = forms.get(row.user) ?? 'unknown';
          totals.all++;
          totals[form]++;
          if (
            search &&
            !normalize(row.name ?? '').includes(search) &&
            !row.user.includes(search.replace(/^id/, ''))
          )
            return false;
          return directory.form === 'all' || directory.form === form;
        });
        result.forms = totals;
        result.totalMembers = matching.length;
        rows = matching.slice(page.offset, page.offset + page.limit);
      }
      const tokens = tokenCounts(
        db,
        sources,
        JSON.stringify(rows.map((r) => r.user)),
        Math.max(from, retention),
        through,
      );
      result.members = rows.map((row) => ({
        ...row,
        ...(forms && { form: forms.get(row.user) ?? 'unknown' }),
        messages:
          row.messages || (messageCoverage !== 'none' && !incomplete.size) ? row.messages : null,
        requests: row.requests || requestCoverage !== 'none' ? row.requests : null,
        model: tokens(row.user, 'model', tokenCoverage !== 'none'),
        generator: tokens(row.user, 'generator', tokenCoverage !== 'none'),
      }));
      if (!page && named.length > 50) result.next = rows[49]!.user;
      return result;
    })(),
  );
}
