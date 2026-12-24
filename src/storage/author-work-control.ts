import { releasableParts } from '../core/agent-loop/long-task';
import {
  discardAuthorWork,
  interruptAuthorStage,
  preparedAuthorFile,
  visibleAuthorRecap,
  recapDispatchStarted,
} from './long-task-queue';
import type { Database } from 'better-sqlite3';
import type { ConnectionScope, PlatformMessageId, UserId } from '../contracts';
import { lifecycleBackend } from './lifecycle-store';
import { longTaskStore, type LongTask } from './long-task-store';
import { privateNumber } from './private-context-scope';
import { historySourcesVisible } from './history-retention-store';

function refreshPlan(db: Database, id: number) {
  // Начатая правка остаётся привязанной к исходной редакции до её сверки.
  db.prepare(
    `UPDATE long_tasks SET revision=revision+1 WHERE job_id=?
    AND plan_message IS NOT NULL AND static=0 AND pending_revision IS NULL`,
  ).run(id);
}

export const authorPauseMs = 60 * 60 * 1000;

interface Candidate {
  id: number;
  source: number;
  request: PlatformMessageId;
  planned: number;
  recap: number;
  recapParts: number;
  paused: number | null;
  finishing: number;
  reminded: number;
  fileUntil: number | null;
  sending: number;
  received: number;
  stage: number | null;
  running: number;
  helpers: number;
  useful: number;
}

export type AuthorWork = Candidate & { task?: LongTask };

// Проверка в том же контексте, что и запрос автора. Ссылка на закрытую
// работу не превращается в разрешение менять соседнюю.
export function authorWork(
  storage: object,
  scope: ConnectionScope,
  author: UserId,
  before = Number.MAX_SAFE_INTEGER,
) {
  const tx = <T>(fn: (db: Database) => T) => lifecycleBackend(storage).transaction(scope, fn);
  const list = (reply?: PlatformMessageId, now = Date.now()): AuthorWork[] =>
    tx((db) => {
      const links = reply
        ? (db
            .prepare(
              `SELECT l.job_id AS job, a.id AS answer, m.id AS request
      FROM context_visible_messages a JOIN context_visible_messages m
      ON m.chat_id=a.chat_id AND m.platform_message_id=a.reply_to_message_id
      JOIN author_work_links l ON l.message_id=m.id
      WHERE a.chat_id=? AND a.platform_message_id=? AND a.role='assistant' AND m.role='user' AND m.user_id=?`,
            )
            .get(scope.chatId, reply, author) as
            { job: number; answer: number; request: number } | undefined)
        : undefined;
      const linked =
        links && historySourcesVisible(db, scope.chatId, [links.answer, links.request], now)
          ? links.job
          : null;
      const rows = db
        .prepare(
          `SELECT j.id,m.id AS source,m.platform_message_id AS request,t.job_id IS NOT NULL AS planned,
        p.until_at AS paused,coalesce(p.finishing,0) AS finishing,coalesce(p.reminded,0) AS reminded,
        j.received_at AS received,t.stage_started AS stage,j.state='running' AS running,
        d.expires_at AS fileUntil,rr.job_id IS NOT NULL AS recap,
        (SELECT count(*) FROM recap_request_notes n WHERE n.job_id=j.id) AS recapParts,
        (d.attempted_at IS NOT NULL OR d.receipt IS NOT NULL OR ${recapDispatchStarted}
           OR (j.state='terminal' AND d.job_id IS NULL AND rr.job_id IS NULL)) AS sending,
        coalesce(json_array_length(r.payload,'$.diagnostics.delegation'),0) AS helpers,
        (SELECT count(*) FROM json_each(r.payload,'$.diagnostics.delegation') h WHERE json_extract(h.value,'$.state')='complete') AS useful
      FROM queue_jobs j JOIN context_visible_messages m ON m.id=j.message_id AND m.chat_id=j.chat_id
      LEFT JOIN response_traces r ON r.job_id=j.id
      LEFT JOIN long_tasks t ON t.job_id=j.id LEFT JOIN author_work_pauses p ON p.job_id=j.id
      LEFT JOIN document_requests d ON d.job_id=j.id LEFT JOIN recap_requests rr ON rr.job_id=j.id
      WHERE j.chat_id=@chat AND j.generation=@generation AND j.id<@before AND m.user_id=@author
        AND m.role='user' AND m.purpose='conversation' AND (p.until_at IS NULL OR p.until_at>@now)
        AND (j.state IN ('running','queued') OR (j.state='terminal' AND j.outcome='completed' AND (t.state='ready' OR (t.job_id IS NULL AND (${preparedAuthorFile} OR ${visibleAuthorRecap})))))
        AND (@reply IS NULL OR j.id=@linked OR t.plan_message=@reply OR m.platform_message_id=@reply)
        AND NOT EXISTS(SELECT 1 FROM author_work_checks WHERE reply_job=j.id)
        AND ((t.job_id IS NOT NULL AND t.author=@author AND t.context_number IS @context AND t.expires_at>@now)
          OR (t.job_id IS NULL AND j.route_kind IS NOT NULL AND j.route_kind<>'initiative'
            AND ((d.job_id IS NULL AND (j.state='running' OR j.expires_at>@now OR p.job_id IS NOT NULL)) OR
                 (d.expires_at>@now AND ${preparedAuthorFile})) AND NOT EXISTS(SELECT 1 FROM image_generation_requests WHERE job_id=j.id)
            AND rr.job_id IS NULL)
          OR (t.job_id IS NULL AND rr.job_id IS NOT NULL AND j.route_kind IS NOT NULL AND j.route_kind<>'initiative'
            AND ${visibleAuthorRecap}))
      ORDER BY j.id`,
        )
        .all({
          chat: scope.chatId,
          generation: scope.generation,
          before,
          author,
          now,
          reply: reply ?? null,
          linked,
          context: privateNumber(db, scope),
        }) as Candidate[];
      const found: AuthorWork[] = [];
      for (const row of rows) {
        if (!historySourcesVisible(db, scope.chatId, [row.source], now)) continue;
        if (!row.planned) found.push(row);
        else {
          const task = longTaskStore(storage, scope, row.id).read(now);
          if (task) found.push({ ...row, task });
        }
      }
      return found;
    });
  const get = (id: number, now: number) => list(undefined, now).find((row) => row.id === id);
  return {
    list,
    pause(id: number, now = Date.now(), finishing = false) {
      return tx((db) => {
        const row = get(id, now);
        if (!row || row.sending || row.task?.state === 'unknown') return;
        const until = Math.min(
          now + authorPauseMs,
          row.task?.expires ?? Infinity,
          row.fileUntil ?? Infinity,
          row.paused ?? Infinity,
        );
        db.prepare(
          `INSERT INTO author_work_pauses(job_id,until_at,finishing) VALUES(?,?,?)
         ON CONFLICT(job_id) DO UPDATE SET finishing=excluded.finishing`,
        ).run(id, until, Number(finishing));
        db.prepare(
          'UPDATE token_work_reports SET paused_at=coalesce(paused_at,?) WHERE job_id=?',
        ).run(now, id);
        if (row.recap) db.prepare('UPDATE recap_requests SET publishing=0 WHERE job_id=?').run(id);
        interruptAuthorStage(db, id);
        db.prepare(
          "UPDATE queue_jobs SET state='queued',owner=NULL,outcome=NULL,expires_at=max(expires_at,?) WHERE id=?",
        ).run(until, id);
        db.prepare('UPDATE response_traces SET finished_at=NULL,outcome=NULL WHERE job_id=?').run(
          id,
        );
        if (!row.paused) refreshPlan(db, id);
        return until;
      });
    },
    resume(id: number, now = Date.now()) {
      return tx((db) => {
        const row = get(id, now);
        if (!row?.paused || row.sending) return false;
        db.prepare('DELETE FROM author_work_pauses WHERE job_id=?').run(id);
        refreshPlan(db, id);
        // Если ответ пришёл перед самой границей часа, дать очереди время на старт.
        if (!row.task && !row.fileUntil)
          db.prepare('UPDATE queue_jobs SET expires_at=max(expires_at,?) WHERE id=?').run(
            now + 60000,
            id,
          );
        return true;
      });
    },
    deliver(id: number, parts: number[], now = Date.now()) {
      return tx((db) => {
        const row = get(id, now);
        if (
          !row?.task ||
          !row.finishing ||
          !row.paused ||
          row.sending ||
          row.task.pending !== null ||
          !parts.length
        )
          return false;
        const ready = releasableParts(row.task);
        if (!parts.every((n) => ready.includes(n)) || new Set(parts).size !== parts.length)
          return false;
        db.prepare(
          "DELETE FROM document_requests WHERE job_id=? AND fingerprint LIKE 'answer:%' AND attempted_at IS NULL AND receipt IS NULL",
        ).run(id);
        db.prepare(
          "UPDATE long_tasks SET state='ready',release_parts=?,revision=revision+1,question=NULL,retry=0,wake_at=0 WHERE job_id=?",
        ).run(JSON.stringify(parts), id);
        db.prepare('DELETE FROM author_work_pauses WHERE job_id=?').run(id);
        return true;
      });
    },
    remind(id: number, now = Date.now()) {
      return tx(
        (db) =>
          !!get(id, now)?.paused &&
          db
            .prepare('UPDATE author_work_pauses SET reminded=1 WHERE job_id=? AND reminded=0')
            .run(id).changes === 1,
      );
    },
    remove(id: number, now = Date.now()) {
      return tx((db) => {
        const row = get(id, now);
        if (!row || row.sending || row.task?.state === 'unknown') return false;
        discardAuthorWork(db, id, now);
        return true;
      });
    },
    link(id: number, messageId: number, now = Date.now()) {
      return tx(
        (db) =>
          !!get(id, now) &&
          db
            .prepare(
              `INSERT OR IGNORE INTO author_work_links(message_id,job_id)
        SELECT id,? FROM context_visible_messages WHERE id=? AND chat_id=? AND user_id=? AND role='user'`,
            )
            .run(id, messageId, scope.chatId, author).changes === 1,
      );
    },
  };
}
