import { existsSync, statSync, truncateSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { runBackup } from '../src/app/database-backup';
import { backupWindow, retryBackupMs } from '../src/app/backup-schedule';
import { backupPaths, openControl } from '../src/storage/backup-control';
import { openStorage } from '../src/storage';
import { storageFixture } from './helpers/storage-fixture';

const day = 86_400_000;
const due = Date.UTC(2026, 11, 14, 3);
const files: ReturnType<typeof storageFixture>[] = [];
afterEach(() => {
  for (const disk of files.splice(0)) disk.cleanup();
});

async function fixture() {
  const disk = storageFixture();
  files.push(disk);
  const config = { databasePath: disk.path, messageRetentionDays: 30 };
  await (await openStorage(disk.path)).close();
  const latest = join(disk.directory, 'backups', 'latest.sqlite');
  const schedule = (at: number) => runBackup(config, 'create', { now: () => at, scheduled: true });
  return { disk, config, latest, schedule };
}

test('первый срок в 03:00 UTC, повтор после перезапуска и пропуски объединяются', async () => {
  const { config, schedule, latest } = await fixture();
  expect(await schedule(due - 1)).toMatchObject({ outcome: 'not_due', nextAt: due, attempt: null });
  expect(existsSync(latest)).toBe(false);
  expect(await schedule(due)).toMatchObject({
    ok: true,
    outcome: 'created',
    latestAt: due,
    nextAt: due + day,
  });
  const first = statSync(latest).ino;
  expect(await schedule(due + 1)).toMatchObject({ outcome: 'not_due', closedThrough: due });
  expect(statSync(latest).ino).toBe(first);
  const later = due + 3 * day - 1;
  expect(await schedule(later)).toMatchObject({
    outcome: 'created',
    latestAt: later,
    closedThrough: due + 3 * day,
  });
  const second = statSync(latest).ino;
  expect(second).not.toBe(first);
  expect(await runBackup(config, 'create', { now: () => due })).toMatchObject({
    ok: false,
    outcome: 'clock_regression',
  });
  for (const now of [later + 1, due + day, due + 2 * day, due + 3 * day + 1]) {
    expect(await schedule(now)).toMatchObject({ outcome: 'not_due', nextAt: due + 4 * day });
    expect(statSync(latest).ino).toBe(second);
  }
});

test('ручной и прежний снимок до 03:00 заменяет автоматический, испорченный перепроверяется', async () => {
  const { config, latest, schedule } = await fixture();
  expect(await runBackup(config, 'create', { now: () => due - 1000 })).toMatchObject({
    outcome: 'created',
  });
  const control = openControl(backupPaths(config.databasePath));
  try {
    delete control.state.schedule;
    control.persist();
  } finally {
    control.close();
  }
  expect(await schedule(due)).toMatchObject({
    outcome: 'not_due',
    latestAt: due - 1000,
    closedThrough: due,
  });
  truncateSync(latest, 0);
  expect(await schedule(due + 1)).toMatchObject({ outcome: 'created', latestAt: due + 1 });
});

test.each(['copied', 'before_publish'])(
  'сбой проверки на этапе %s не закрывает срок и не повреждает пригодную копию',
  async (stage) => {
    const { config, latest, schedule } = await fixture();
    await schedule(due);
    const ino = statSync(latest).ino;
    const time = due + day;
    const result = await runBackup(config, 'create', {
      scheduled: true,
      now: () => time,
      checkpoint(phase) {
        if (phase === stage) truncateSync(backupPaths(config.databasePath).incoming, 1);
      },
    });
    expect(result).toMatchObject({
      ok: false,
      latestAt: due,
      ageMs: day,
      closedThrough: due,
      nextAt: time + retryBackupMs,
    });
    expect(await schedule(time + 1)).toMatchObject({
      outcome: 'not_due',
      nextAt: time + retryBackupMs,
    });
    expect(statSync(latest).ino).toBe(ino);
    expect(await schedule(time + retryBackupMs)).toMatchObject({ ok: true, outcome: 'created' });
  },
);

test('отсутствующая SQLite не создаётся исполнителем', async () => {
  const disk = storageFixture();
  files.push(disk);
  expect(
    await runBackup({ databasePath: disk.path, messageRetentionDays: 30 }, 'create', {
      scheduled: true,
    }),
  ).toEqual({
    ok: false,
    outcome: 'database_missing',
  });
  expect(existsSync(disk.path)).toBe(false);
});

test('истечение срока при остановленном боте не требует живой БД', async () => {
  const { disk, latest, schedule } = await fixture();
  expect(await schedule(due)).toMatchObject({ outcome: 'created' });
  unlinkSync(disk.path);
  expect(await schedule(due + 30 * day)).toMatchObject({
    outcome: 'database_missing',
    latestAt: null,
  });
  expect(existsSync(latest)).toBe(false);
  expect(existsSync(disk.path)).toBe(false);
});

test('часы, переведённые вперёд и затем назад, не оставляют бесконечное ожидание повтора', () => {
  expect(
    backupWindow(due + day, { first: due, closedThrough: due, retryAt: due + 3 * day }, due).create,
  ).toBe(true);
});

test.each(['передача', 'отмена до первого запуска'] as const)(
  'единый срок внешнего и внутреннего расписаний при смене исполнителя — %s',
  async (mode) => {
    const { config, schedule, latest } = await fixture();
    const publications: number[] = [];
    const external = (at: number) =>
      runBackup(config, 'create', {
        now: () => at,
        checkpoint: async (stage) => {
          if (stage === 'after_publish') publications.push(at);
        },
      });
    // Последний внешний запуск закончен до передачи. При отмене новый
    // исполнитель ни разу не получает доступа к прежнему каталогу.
    expect(await external(due - 1)).toMatchObject({ outcome: 'created', closedThrough: due });
    const original = statSync(latest).ino;
    if (mode === 'передача') {
      expect(await schedule(due)).toMatchObject({
        outcome: 'not_due',
        closedThrough: due,
        nextAt: due + day,
      });
      expect(await schedule(due + day - 1)).toMatchObject({ outcome: 'not_due' });
      expect(statSync(latest).ino).toBe(original);
      expect(await schedule(due + day)).toMatchObject({
        outcome: 'created',
        closedThrough: due + day,
      });
      expect(await external(due + day + 1)).toMatchObject({ outcome: 'already_created_today' });
      expect(publications).toEqual([due - 1]);
    } else {
      expect(await external(due)).toMatchObject({ outcome: 'already_created_today' });
      expect(statSync(latest).ino).toBe(original);
      expect(await external(due + day)).toMatchObject({
        outcome: 'created',
        closedThrough: due + day,
      });
      expect(publications).toEqual([due - 1, due + day]);
    }
    const second = statSync(latest).ino;
    expect(second).not.toBe(original);
    expect(await external(due + day + 2)).toMatchObject({ outcome: 'already_created_today' });
    expect(statSync(latest).ino).toBe(second);
  },
);
