import type { Database } from 'better-sqlite3';
import type { ChatId } from '../contracts';
import { documentWorkspace, type DocumentJob } from '../documents/workspace';
import type { Connection } from './connection';
import { historySourcesVisible } from './history-retention-store';
import { requireInput } from './validation';

const connections = new WeakMap<object, Connection>();
const workspaces = new WeakMap<object, ReturnType<typeof documentWorkspace>>();

export function registerDocumentBackend(storage: object, connection: Connection) {
  connections.set(storage, connection);
}

export function workspaceFor(storage: object) {
  return workspaces.get(storage);
}

export function documentSourceVisible(
  db: Database,
  chatId: ChatId,
  source: number,
  message: number,
) {
  return historySourcesVisible(db, chatId, source === message ? [source] : [source, message]);
}

function liveJobs(db: Database) {
  const jobs = db
    .prepare(
      `SELECT j.chat_id AS chatId,j.generation,j.id AS jobId,r.source_id AS sourceId,
      j.message_id AS message,r.fingerprint
    FROM document_requests r JOIN queue_jobs j ON j.id=r.job_id
    JOIN chat_connections c ON c.chat_id=j.chat_id AND c.generation=j.generation
    WHERE c.state='active' AND r.expires_at>? AND r.receipt IS NULL
    AND (j.state<>'terminal' OR (j.outcome='completed' AND r.result_text IS NOT NULL))`,
    )
    .all(Date.now()) as (DocumentJob & { chatId: ChatId; message: number })[];
  return jobs.filter((job) => documentSourceVisible(db, job.chatId, job.sourceId, job.message));
}

/** Временные триггеры учитывают каскадное удаление, отзыв и подтверждение доставки.
 * Сверка запускается после фиксации транзакции, в том числе при восстановлении. */
export function attachDocumentWorkspace(storage: object, directory: string) {
  const connection = connections.get(storage);
  requireInput(connection && !workspaces.has(storage));
  const workspace = documentWorkspace(directory);
  let pending = false;
  function sweep() {
    pending = false;
    if (workspaces.get(storage) !== workspace) return;
    try {
      workspace.reconcile(connection!.run(liveJobs));
    } catch {
      // После сбоя повторим уборку по таймеру. Каждая выдача независимо проверяет право.
    }
  }
  try {
    workspace.reconcile(connection.run(liveJobs));
    connection.run((db) => {
      db.function('notify_document_cleanup', () => {
        if (!pending) queueMicrotask(sweep);
        pending = true;
        return null;
      });
      db.exec(`CREATE TEMP TRIGGER cleanup_documents AFTER DELETE ON document_requests
        BEGIN SELECT notify_document_cleanup(); END;
      CREATE TEMP TRIGGER delivered_documents AFTER UPDATE OF receipt ON document_requests
        WHEN NEW.receipt IS NOT NULL BEGIN SELECT notify_document_cleanup(); END;`);
    });
    workspaces.set(storage, workspace);
  } catch (error) {
    workspace.close();
    throw error;
  }
  const timer = setInterval(sweep, 60_000);
  timer.unref();
  return () => {
    if (workspaces.get(storage) !== workspace) return;
    clearInterval(timer);
    sweep();
    workspaces.delete(storage);
    workspace.close();
  };
}
