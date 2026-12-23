# Migration and recovery checks

Use [the storage requirements](../../../../docs/specs/storage.md#миграции-и-хранение) and [the approved architecture](../../../../docs/architecture.md). Identify the affected service first. Work on a disposable database, without production files, environment secrets or external calls.

## Пенёк migration history

1. Read the actual [registry](../../../../src/storage/migrations/index.ts), [runner](../../../../src/storage/migrate.ts) and related migrations. Compare with the intended base and any work in progress. Check unique consecutive versions, registered order, imports and the SQL actually produced. A change to an imported string can change a historical checksum even when the numbered file is untouched. Check the built release when packaging changes.
2. Preserve released SQL, names and checksums. Add a new migration for a new schema change. Resolve competing proposed numbers against current history before implementation. Do not mechanically renumber an applied branch. Inspect [the historical document and reminder merge](../../../../docs/decisions.md#2026-12-07--объединены-истории-миграций-документов-и-напоминаний) and its [tests](../../../../tests/storage-migrations.test.ts) when reviewing the special 80–82 path. It is a narrow compatibility case.
3. Check that the owning connection enables and verifies foreign keys before migration. Preserve the immediate transaction around history validation, metadata and all pending migrations. Reject gaps, unsupported future history, unexpected names, altered checksums and foreign nonempty databases without changing prior data.
4. For a [table rebuild](https://www.sqlite.org/lang_altertable.html), compare old and new columns, mapping, defaults, nulls, key uniqueness, constraints, indexes, triggers, views, FTS data and delete behavior. Exercise a real old row for each materially different source, including optional references. Check failure on incompatible input. Keep external calls out of the transaction. Measure lock time and space for large rewrites before making performance claims.

## Evidence to collect for the affected change

Identify the source of the old database. A prefix of today's registry exercises upgrade logic, but both sides may share a changed historical migration. For release compatibility, use an independently built earlier release with synthetic data or a trusted fixture from that release. If unavailable, name the gap. For pending codes, signatures and receipts, verify the upgraded application accepts or safely invalidates them as specified. Preserving bytes alone does not establish that an operation can still complete.

| Fixture | Observable proof |
| --- | --- |
| Fresh database and second open | Expected schema, history, derived structures and application reads. No repeated job, row, notification or grant. |
| Supported previous version with populated tables | Migrate using the existing runner. Compare keys, contents, counts, permissions, references and required transformations, including pending operations. Check both source and target behavior. |
| Two pending changes, last one fails | Inject failure only into a test copy of the migration list. Compare schema, data and history with the pre-open state. Reopen successfully, then repeat. Cover first-open failure when the runner changes. |
| Incompatible or foreign file | Safe refusal, intact original objects and history, released handles. Ensure diagnostics reveal no SQL, secrets or private paths. |
| Deletion or revocation after upgrade | Exercise normal application behavior and inspect derived tables, cascades, FTS and stale permissions. Include reconnect and cleanup where relevant. |
| Snapshot with later revocations or newer state | Follow the project's [backup contract](../../../../docs/specs/storage.md#бэкап), [verification](../../../../src/storage/database-backup.ts) and [reconciliation](../../../../src/storage/database-restore.ts). Check age, installation, integrity and failed restore. Verify a restored service does not resurrect forbidden data or repeat an accepted action. |

For every relevant migrated or staged fixture, check [integrity](https://www.sqlite.org/pragma.html#pragma_integrity_check) returns `ok` and [foreign key check](https://www.sqlite.org/pragma.html#pragma_foreign_key_check) returns no rows. Check business invariants separately. Use a real temporary file for file identity, reopen, interruption, lock and backup claims. A transaction rollback before commit and recovery after a committed upgrade are separate tests. Preserve in-container maintenance and a single backup schedule. Do not assume an older binary can read a newer database.

## Focused checks by owner

When drafting an implementation plan, identify existing tests and specify missing cases. During authorized execution or a requested test run, choose the applicable groups below. For a static assessment, report missing evidence and suggested checks without running them, editing files or changing approved plans.

- **Пенёк** — `npm test -- --maxWorkers=1 storage-migrations storage-connection storage-fts`. For changed retention or deletion, add `lifecycle-cleanup-coverage` and the affected feature tests.
- **Backup and restore** — `npm test -- --maxWorkers=1 storage-database-backup storage-database-restore`. For changes to the backup path consider the existing `npm run test:queue-load -- tests/load/database-backup-rehearsal.test.ts`.
- **VK Gateway** — `npm test -- --maxWorkers=1 gateway-storage gateway-migration gateway-receipts`. Check the actual `user_version` upgrade, wrong community, missing store with an existing lock, competing opener, pending receipts and recovery. Its history is distinct from the bot registry.
- **Cabinet** — `npm test -- --maxWorkers=1 web-session-store web-server`. Check rejection of foreign files, atomic one-time state and revocation across reopen. Use synthetic users only.

For a changed service boundary, select the matching [architecture audit scenarios](../../../../docs/audit/prompts/container-isolation-audit-prompt.md) on an isolated stand. For a broad shared schema change follow the [full project test policy](../../../../docs/project.md#проверка-и-документация).
