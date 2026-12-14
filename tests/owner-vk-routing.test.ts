import { expect, test, vi } from 'vitest';
import { storageFixture } from './helpers/storage-fixture';
import { ownerFixture } from './helpers/owner-vk-fixture';

test('после перезапуска прежняя квитанция не запускает повтор. Два обработчика не получают один ход', async () => {
  const files = storageFixture();
  let f = await ownerFixture(files.path);
  try {
    const m = f.incoming('Codex, скрытый запрос');
    await f.router.route(m);
    await f.drain();
    expect(f.submit).toHaveBeenCalledTimes(1);
    const before = f.store.owner.get(m.cmid)!;
    expect(before.step).toBe('done');
    const pending = { ...before, step: 'codex' } as const;
    expect(f.store.owner.save(pending, before)).toBe(true);
    expect(f.store.owner.save({ ...pending, step: 'issued' }, pending)).toBe(true);
    expect(f.store.owner.save({ ...pending, step: 'issued' }, pending)).toBe(false);
    await f.close();
    f = await ownerFixture(files.path);
    f.router.resume();
    await f.router.route(m);
    await f.drain();
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.sent).toHaveLength(0);
    expect(f.store.owner.get(m.cmid)?.step).toBe('done');
  } finally {
    await f.close();
    files.cleanup();
  }
});

test('остановка после выдачи, пока нет квитанции, вызывает одно уведомление без новой команды', async () => {
  const files = storageFixture();
  let f = await ownerFixture(files.path);
  const pending = Promise.withResolvers<{ kind: 'unconfirmed' }>();
  f.submit.mockReturnValueOnce(pending.promise);
  try {
    const m = f.incoming('Кодекс, начало работы');
    await f.router.route(m);
    await vi.waitFor(() => expect(f.store.owner.get(m.cmid)?.step).toBe('issued'));
    await f.close();
    f = await ownerFixture(files.path);
    f.router.resume();
    await f.drain();
    await f.router.route(m);
    expect(f.submit).not.toHaveBeenCalled();
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]?.text).toContain('Не удалось подтвердить результат');
  } finally {
    pending.resolve({ kind: 'unconfirmed' });
    await f.close();
    files.cleanup();
  }
});
