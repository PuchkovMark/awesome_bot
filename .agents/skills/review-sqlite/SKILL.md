---
name: review-sqlite
description: Assess SQLite and better-sqlite3 in awesome_bot during design, implementation or review. Use for queries, indexes, schema changes, migration histories, transactions, persistent state, backup and restore. Also handles a standalone read-only database audit. Skip presentation changes that only consume an unchanged API.
---

# SQLite and migration review

Apply the checks relevant to the current [workflow stage](../../../AGENTS.md#цикл-фичи-и-скиллы). A standalone assessment is read-only for project files and existing data. Use generated rows, in-memory databases or disposable file fixtures. Do not open the working database through an auto-migrating initializer. Do not run writes, repairs, restores, maintenance or schema changes on a live installation as part of review.

## Identify the owner first

Start with [service isolation](../../../docs/architecture.md#границы-доступа), [storage](../../../docs/specs/storage.md) and the affected contract. Trace the caller through the owning repository to the actual connection. Check runtime, driver, transaction boundaries and settings on that path. A generic SQLite recommendation is a hypothesis to measure.

| Owner | Inspect | Design constraint |
| --- | --- | --- |
| Пенёк | [connection](../../../src/storage/connection.ts), [migration runner](../../../src/storage/migrate.ts), [registry](../../../src/storage/migrations/index.ts) | Ordered SQL and recorded names and checksums. Opening the store can upgrade it. |
| VK Gateway | [startup and lock](../../../src/gateway/storage.ts), [schema](../../../src/gateway/migrations.ts), [receipt state](../../../docs/specs/storage.md#состояние-vk-gateway) | Separate file, version check, community binding, readiness, checkpoint and delivery receipts. |
| Cabinet | [web auth store](../../../backend/src/web-auth-store.ts) | Its own application ID and schema version. Test session expiry, revocation and one-time attempts independently. |

Keep private stores separated. For OpenClaw or another service, establish its actual contract before using assumptions about Пенёк. Do not join service databases or recommend one migration runner for all three by default.

When a change affects volume ownership, container recreation, service isolation or in-container backup scheduling, use [review-docker](../review-docker/SKILL.md) for those boundaries. Keep a query-only assessment scoped to the store.

## Scope a standalone audit

For a broad assessment, inventory actual openers, writers, migration entry points and readers before selecting examples. Trace a high-volume read and a state-changing operation end to end, then include a populated upgrade and a restore path where supported. Pay attention to new work that crosses services or changes consent. Use code and existing evidence for a static request. Identify owners and query families left unexamined. For a narrow question, stay on the affected path.

## Choose the relevant checks

- For **schema, migrations, backup, restore or a full audit**, read [the migration and recovery guide](references/migrations.md). Recheck current version numbers in the working tree, including parallel feature branches.
- For **reads**, establish what a row counts, which actors can see it and the uniqueness and time boundaries. Check chat, generation, platform and any user, topic or consent scope through joins, subqueries, aggregates and pagination. Compare same-named people, missing metadata, zero, partial coverage and filtered totals. Do not expose excluded data through counts or stale caches.
- For **writes**, bind values, allowlist dynamic identifiers and sort expressions, and check affected row counts. Inspect constraints, cascades and trigger side effects. Couple related writes in a short synchronous transaction and test interruption. Keep network and model calls out of [better-sqlite3 transactions](https://github.com/WiseLibs/better-sqlite3/blob/master/docs/api.md). A Promise wrapper does not make the driver nonblocking. Validate busy handling, retries, deduplication and the unknown-result path at the caller.
- For **performance**, reproduce a real query with representative synthetic data and bound values. Compare [EXPLAIN QUERY PLAN](https://www.sqlite.org/eqp.html), rows visited where measurable, timings under the same conditions, data distribution and write cost. Check repeated reads per row, temporary sorts, join multiplication and whether pagination bounds actual work. A scan alone does not prove a defect. For lock or [WAL](https://www.sqlite.org/wal.html) claims use a temporary file and independent connections. Do not change durability settings as a generic optimization.
- For **durable bot behavior**, use [develop-bots](../develop-bots/SKILL.md) when delivery, command semantics or routing also change. Include restart, stale generation, a revoked actor and one logical effect across retries. Check retention, deletion, derived data and recovery as applicable.

## Make the evidence usable

At task time state the visible outcome and data that must survive or disappear. In a plan identify owner, compatibility, atomicity and recovery. In implementation planning name actual tests and fixtures. During implementation and review use focused tests such as `npm test -- --maxWorkers=1 storage-connection storage-scoped storage-authorization` plus affected callers. Choose [broader checks](../../../docs/project.md#проверка-и-документация) for shared schemas or load-sensitive paths. Avoid changing a query or index solely because a guide recommends it.

For a requested assessment, report in Russian. Separate verified protections, defects, risks, specification differences and untested paths. For each finding give severity, path or migration, triggering data, expected and observed result, impact, suggested fix and a regression test. Include the actual database owner, fixture and versions, commands, results and limits. Distinguish static inspection, in-memory tests, on-disk tests and deployment evidence. Skip unrelated checks and do not claim a full audit from a passing test subset.
