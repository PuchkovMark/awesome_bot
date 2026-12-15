import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { expect, test, vi } from 'vitest';
import { storageFixture } from './helpers/storage-fixture';
const url = new URL('../ops/openclaw/private-bridge/jobs.mjs', import.meta.url);
const job = () => ({
  epoch: randomUUID(),
  peer: 73,
  owner: 73,
  community: 314,
  cmid: 25,
  acceptedAt: Date.now(),
  remainingMs: 600000,
  kind: 'message',
  text: 'Подготовь презентацию',
});

test('старые ходы не попадают в реестр. Выбор привязан к вопросу и переживает перезапуск', async () => {
  const { jobRegistry } = await import(url.href);
  const files = storageFixture();
  let db = new DatabaseSync(files.path);
  try {
    db.exec(
      "CREATE TABLE turns(id TEXT PRIMARY KEY,run TEXT,reply TEXT,created INTEGER NOT NULL); INSERT INTO turns VALUES('terminal',NULL,'личное',1)",
    );
    let elapsed = 0;
    let jobs = jobRegistry(db, {}, () => elapsed);
    const a = job(),
      b = job(),
      c = { ...a, cmid: 26 };
    expect(jobs.list(a)).toHaveLength(0);
    expect(() => jobs.register({ ...a, owner: 74 })).toThrow();
    expect(() => jobs.register({ ...a, peer: 2000000041, owner: 2000000041 })).toThrow();
    jobs.register(a, 'job', true);
    jobs.question(a, 50);
    jobs.register(b, 'job', true);
    jobs.question(b, 51);
    jobs.register(c, 'job', true);
    jobs.question(c, 52);
    expect(jobs.list(a)).toHaveLength(2);
    expect(jobs.list(b)).toHaveLength(1);
    const decision = { id: 'event', messageId: 50, index: 3, version: 1 };
    expect(jobs.choose(b, decision)).toBe(false);
    db.close();
    db = new DatabaseSync(files.path);
    jobs = jobRegistry(db, {}, () => elapsed);
    expect(jobs.choose(a, decision)).toBe(true);
    expect(jobs.choose(a, decision)).toBe(false);
    expect(jobs.get(a)).toMatchObject({ state: 'queued', answer: 3 });
    expect(jobs.get(c)).toMatchObject({ state: 'waiting', answer: null });
    elapsed = 600000;
    expect(jobs.choose(a, { ...decision, id: 'new', messageId: 52 })).toBe(false);
    expect(jobs.get(c).state).toBe('expired');
    expect(jobs.get(a).deadline).toBeLessThanOrEqual(a.acceptedAt + 600000);
    expect(db.prepare('SELECT reply FROM turns').get()?.reply).toBe('личное');
  } finally {
    db.close();
    files.cleanup();
  }
});
test('отмена очереди и адресное подтверждение остановки отличаются от неизвестного результата', async () => {
  const { jobRegistry } = await import(url.href);
  const db = new DatabaseSync(':memory:');
  try {
    const cancelRun = vi.fn(async ({ runId }: { runId: string }) => ({
      runId,
      status: 'cancelled',
    }));
    const jobs = jobRegistry(db, { cancelRun });
    const item = job();
    jobs.register(item);
    await expect(jobs.cancel(item)).resolves.toContain('до начала');
    expect(jobs.claim(item)).toBe(false);
    const running = { ...item, cmid: 32 };
    jobs.register(running);
    expect(jobs.claim(running)).toBe(true);
    jobs.started(running, 'active');
    await expect(jobs.cancel(item, 33)).resolves.toContain('Нет такого');
    expect(cancelRun).not.toHaveBeenCalled();
    await expect(jobs.cancel(item, 32)).resolves.toContain('остановлено');
    expect(cancelRun).toHaveBeenCalledWith({ runId: 'active' });
    const pending = { ...item, cmid: 33 };
    jobs.register(pending);
    jobs.claim(pending);
    jobs.started(pending, 'new');
    cancelRun.mockResolvedValueOnce({ runId: 'other', status: 'cancelled' });
    await expect(jobs.cancel(item, 33)).resolves.toContain('неизвестен');
    expect(jobs.get(pending).state).toBe('stopping');
    expect(jobs.ready(pending, { text: 'готово', files: [{ name: 'скрытое имя' }] })).toBe(true);
    expect(jobs.status(item)).toContain('файлы готовы (1), доставка не подтверждена');
    expect(jobs.status(item)).not.toContain('скрытое имя');
    await expect(jobs.cancel(item, 33)).resolves.toContain('завершена');
  } finally {
    db.close();
  }
});
