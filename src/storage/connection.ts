import type { Database } from 'better-sqlite3';
import { safeError, StorageError, type StorageFailure } from './errors';
import { databasePath } from './validation';

function sqliteFailure(code: unknown, inTransaction: boolean): StorageFailure | undefined {
  if (typeof code !== 'string') return;
  if (code === 'SQLITE_BUSY' || code === 'SQLITE_BUSY_TIMEOUT')
    return inTransaction ? 'locked' : 'busy';
  if (code.startsWith('SQLITE_LOCKED') || code.startsWith('SQLITE_BUSY_')) return 'locked';
  if (code.startsWith('SQLITE_CORRUPT') || code === 'SQLITE_NOTADB') return 'corrupt';
  if (code.startsWith('SQLITE_IOERR')) return 'io';
}

/** Внутренний доступ; наружу через index.ts не экспортируется. */
export interface Connection {
  run<T>(operation: (database: Database) => T): T;
  close(): void;
}
export async function openConnection(
  path: string,
  initialize?: (database: Database) => void,
): Promise<Connection> {
  databasePath(path);
  let database: Database | undefined;
  try {
    const { default: Driver } = await import('better-sqlite3');
    database = new Driver(path);
    database.pragma('foreign_keys = ON');
    if (database.pragma('foreign_keys', { simple: true }) !== 1)
      throw new StorageError('unavailable');
    initialize?.(database);
    const opened = database;
    return {
      run<T>(operation: (database: Database) => T): T {
        if (!opened.open) throw new StorageError('closed');
        try {
          return operation(opened);
        } catch (error) {
          // better-sqlite3 откатывает внешнюю транзакцию при ошибке COMMIT.
          // Занятость внутри незакрытой транзакции не допускает нового запуска.
          if (error instanceof Driver.SqliteError && opened.open)
            throw new StorageError(
              'operation_failed',
              sqliteFailure(
                Object.getOwnPropertyDescriptor(error, 'code')?.value,
                opened.inTransaction,
              ),
            );
          throw safeError(error, 'operation_failed');
        }
      },
      close() {
        if (opened.open) {
          try {
            opened.close();
          } catch {
            throw new StorageError('operation_failed');
          }
        }
      },
    };
  } catch (error) {
    if (database?.open) {
      try {
        database.close();
      } catch {
        /* Сохраняем безопасную первичную ошибку. */
      }
    }
    throw safeError(error, 'unavailable');
  }
}
