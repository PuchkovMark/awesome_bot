import type { Socket } from 'node:net';
import { startBackupOperator, type OperatorAction } from './backup-operator';
import { retryAt } from './backup-schedule';
import {
  backupTimeoutMs,
  type RunBackupWorker,
  type BackupReply,
  type WorkerAction,
} from './backup-worker';

export interface SupervisorBackup {
  readonly enabled: boolean;
  readonly worker: RunBackupWorker;
  readonly pendingReview: () => boolean;
  readonly listen?: typeof startBackupOperator;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly pollMs?: number;
}
export interface BackupProcess {
  stopped(): boolean;
  control(operation: 'stop' | 'start', signal: AbortSignal): Promise<BackupReply>;
}

const busy = { ok: false, outcome: 'backup_busy' };
const unavailable = { ok: false, outcome: 'backup_unavailable' };

/** Владеет только процессом обслуживания. Жизненный цикл получателя VK
 * и его готовность при обычном копировании не меняются. */
export async function superviseBackups(options: SupervisorBackup, bot: BackupProcess) {
  const now = options.now ?? Date.now;
  const stop = new AbortController();
  let review = options.pendingReview();
  let next = now();
  let observed = next;
  let active: Promise<BackupReply> | undefined;
  let timer: NodeJS.Timeout | undefined;

  function arm() {
    clearTimeout(timer);
    if (!options.enabled || stop.signal.aborted || review || active) return;
    const delay = Math.min(options.pollMs ?? 30_000, Math.max(1, next - now()));
    timer = setTimeout(() => {
      const scheduled = poll();
      if (scheduled === undefined) arm();
      else
        scheduled.catch(() => {
          active = undefined;
          next = retryAt(now(), unavailable.outcome);
          arm();
        });
    }, delay);
    timer.unref();
  }

  async function execute(action: WorkerAction, peer?: Socket): Promise<BackupReply> {
    const timeout = AbortSignal.timeout(options.timeoutMs ?? backupTimeoutMs);
    const signal = AbortSignal.any([stop.signal, timeout]);
    try {
      const reply = await options.worker(action, signal, peer);
      if (timeout.aborted) return { ok: false, outcome: 'backup_timeout' };
      if (stop.signal.aborted) return unavailable;
      if (action === 'status' && reply.ok && !reply.reviewRequired) review = false;
      if (reply.reviewRequired) review = true;
      return reply;
    } catch {
      return unavailable;
    }
  }

  function run(action: WorkerAction, peer?: Socket): Promise<BackupReply> {
    if (stop.signal.aborted) return Promise.resolve(unavailable);
    if (active || (action === 'restore' && !bot.stopped())) return Promise.resolve(busy);
    if (review && action !== 'status' && action !== 'restore')
      return Promise.resolve({ ok: false, outcome: 'review_required' });
    // Не оставляем промежутка между проверкой отсутствия писателя и блокировкой старта.
    if (action === 'restore') review = true;
    active = execute(action, peer).then((reply) => {
      if (action === 'schedule' || action === 'create')
        next = reply.nextAt ?? retryAt(now(), reply.outcome);
      if (action === 'status' && !review && next < now()) next = now();
      active = undefined;
      arm();
      return reply;
    });
    return active;
  }

  function operator(action: OperatorAction, peer?: Socket) {
    if (action === 'start' && review)
      return Promise.resolve({ ok: false, outcome: 'review_required' });
    if (action === 'stop' || action === 'start') return bot.control(action, stop.signal);
    return run(action, peer);
  }

  function poll() {
    const at = now();
    if (at < observed) next = at;
    observed = at;
    if (!options.enabled || review || active || at < next || stop.signal.aborted) return;
    return run('schedule');
  }

  const closeOperator = await (options.listen ?? startBackupOperator)(operator);
  arm();
  return {
    poll,
    blocked: () => review,
    async close() {
      clearTimeout(timer);
      stop.abort();
      await Promise.all([closeOperator(), active]);
    },
  };
}
