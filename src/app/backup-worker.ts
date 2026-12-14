import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { readdirSync, writeSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Socket } from 'node:net';
import { traceConfig } from '../core/response-tracing/config';
import type { BackupAction, BackupConfig } from './database-backup';

export type WorkerAction = BackupAction | 'schedule';
export interface BackupReply {
  readonly ok: boolean;
  readonly outcome: string;
  readonly nextAt?: number;
  readonly reviewRequired?: boolean;
}
export type RunBackupWorker = (
  action: WorkerAction,
  signal: AbortSignal,
  peer?: Socket,
) => Promise<BackupReply>;
export const backupLauncher = '/usr/local/bin/penek-backup';
const root = '/var/lib/penek/data';
const actions: readonly WorkerAction[] = ['create', 'verify', 'status', 'restore', 'schedule'];
export const backupTimeoutMs = 15 * 60_000;
const unavailable = { ok: false, outcome: 'backup_unavailable' };

function configuration(name: string, retention: string): BackupConfig {
  if (!name || name.startsWith('.') || basename(name) !== name || name.includes('\0'))
    throw Error('invalid_backup_database');
  const { messageRetentionDays } = traceConfig({ messageRetentionDays: Number(retention) });
  return { databasePath: join(root, name), messageRetentionDays };
}

export function configuredBackup(env: NodeJS.ProcessEnv) {
  const database = env.DATABASE_PATH ?? '';
  if (dirname(database) !== root) throw Error('invalid_backup_database');
  return configuration(basename(database), env.MESSAGE_RETENTION_DAYS ?? '');
}

export function backupWorker(config: BackupConfig): RunBackupWorker {
  return async (action, signal, peer) => {
    if (signal.aborted || dirname(config.databasePath) !== root || !actions.includes(action))
      return unavailable;
    let directory: string | undefined;
    try {
      directory = await mkdtemp('/tmp/penek-backup-');
      if (signal.aborted) return unavailable;
      const cwd = directory;
      return await new Promise<BackupReply>((resolve) => {
        const child = spawn(
          backupLauncher,
          [action, basename(config.databasePath), String(config.messageRetentionDays)],
          {
            cwd,
            env: {},
            // C-обёртка повторно проверяет полномочия на восстановление и
            // закрывает этот дескриптор до старта исполнителя SQLite.
            stdio: ['ignore', 'pipe', 'ignore', action === 'restore' && peer ? peer : 'ignore'],
            signal,
            killSignal: 'SIGKILL',
          },
        );
        let text = '';
        let failed = false;
        child.on('error', () => {
          failed = true;
        });
        child.stdout?.setEncoding('utf8');
        child.stdout?.on('error', () => {
          failed = true;
        });
        child.stdout?.on('data', (chunk: string) => {
          if (failed) return;
          if (text.length + chunk.length > 16_384) {
            failed = true;
            child.kill('SIGKILL');
          } else text += chunk;
        });
        child.once('close', (code) => {
          if (!failed && code === 0) {
            try {
              const reply = JSON.parse(text) as BackupReply;
              if (typeof reply.ok === 'boolean' && typeof reply.outcome === 'string') {
                resolve(reply);
                return;
              }
            } catch {
              /* Нарушенный ответ не подтверждает создание снимка. */
            }
          }
          resolve(
            code === 125 ? { ok: false, outcome: 'backup_protection_unavailable' } : unavailable,
          );
        });
      });
    } catch {
      return unavailable;
    } finally {
      if (directory) await rm(directory, { recursive: true, force: true });
    }
  };
}

function denied(probe: () => unknown, code: string) {
  try {
    probe();
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === code;
  }
  return false;
}

// Дочерний процесс не читает .env и не получает ключи супервизора.
// Проверка защиты идёт до загрузки модулей хранилища и открытия SQLite.
if (import.meta.main) {
  try {
    const [action, name, retention] = process.argv.slice(2) as [WorkerAction, string, string];
    if (
      process.argv.length !== 5 ||
      !actions.includes(action) ||
      process.env.SQLITE_TMPDIR !== process.cwd() ||
      !/^\/tmp\/penek-backup-[A-Za-z0-9]{6}$/u.test(process.cwd())
    )
      throw Error('invalid_backup_worker');
    if (
      !denied(() => readdirSync('/tmp'), 'EACCES') ||
      !denied(() => process.kill(process.ppid, 0), 'EPERM')
    )
      throw Error('missing_backup_protection');
    const config = configuration(name, retention);
    const { runBackup } = await import('./database-backup');
    const result =
      action === 'schedule'
        ? await runBackup(config, 'create', { scheduled: true })
        : await runBackup(config, action, { operator: true });
    writeSync(1, JSON.stringify(result));
  } catch {
    writeSync(1, JSON.stringify(unavailable));
    process.exitCode = 1;
  }
}
