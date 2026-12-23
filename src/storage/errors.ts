export type StorageErrorCode =
  | 'queue_owned'
  | 'queue_lost_ownership'
  | 'invalid_input'
  | 'limit_exceeded'
  | 'unavailable'
  | 'schema_incompatible'
  | 'stale_scope'
  | 'uncertain_connection'
  | 'migration_failed'
  | 'operation_failed'
  | 'closed';

export type StorageFailure = 'busy' | 'locked' | 'corrupt' | 'io';

export class StorageError extends Error {
  readonly code: StorageErrorCode;
  readonly failure?: StorageFailure;
  constructor(code: StorageErrorCode, failure?: StorageFailure) {
    super(`Storage: ${code}`);
    this.name = 'StorageError';
    this.code = code;
    if (failure) this.failure = failure;
  }
}

export function safeError(error: unknown, fallback: StorageErrorCode): StorageError {
  return error instanceof StorageError ? error : new StorageError(fallback);
}
